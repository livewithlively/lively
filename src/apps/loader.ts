// 앱 패키지 로더 — 스테이지 디렉터리 → {manifest, content_hash, DeployItem[]} (#1780, design D2/D4).
//  builtin(코드 내장 디렉터리)·git clone·tar 업로드 모두 **추출 후 같은 스테이지 디렉터리**로 수렴하므로 로더는 하나다.
//  로더는 매니페스트 선언(planDeclaredComponents) + 플러그인 트리 FS 스캔(harness_asset)을 결합해 전개 계획을 완성한다.
//
// payload 계약(deploy 실행기가 kind 별로 해석):
//  - harness_asset: { kind:'skill'|'subagent'|'command', harness:'claude', body, label }  ← 실전개(스토어 upsert)
//  - cron:          { schedule, run }                                                       ← 실전개
//  - mcp_server:    <매니페스트 tools.mcp_servers[] 항목>                                    ← 실전개
//  - tool:          <매니페스트 tools.http_tools[] 항목>                                     ← 실전개
//  - host:          null                                                                     ← 실전개(url_allowlist 병합)
//  - ui_page/ui_widget/section/data_table: null                                              ← 저널만(surfaces 는 manifest 에서 읽음, DDL 은 부팅자식)
import { readdir, readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { HttpError } from "../http-error.js";
import { parseAppManifest, assertInstallableManifest, appAssetId, webRootOf, type LivelyAppManifest, isPackageRelPath } from "./manifest.js";
import { planDeclaredComponents, type AppComponentRef } from "./install-plan.js";
import { assertAppMcpToolsInstallable } from "./app-mcp-decl.js";
import { hashAppPackage } from "./package-hash.js";
import { APP_OWN_RUN_TOOLS, toolAllowed } from "./grant.js";
import { AI_INSTRUCTIONS_MAX_BYTES, instructionsText } from "./app-job-instructions.js";
import type { DeployItem } from "./install.js";

export interface LoadedUiAsset { page_key: string; kind: "page" | "widget"; title: string; entry: string; html: string }
export interface LoadedRuntimeAsset { entry: string; code: Buffer; code_hash: string }

export interface LoadedApp {
  manifest: LivelyAppManifest;
  contentHash: string;
  items: DeployItem[];
  uiAssets: LoadedUiAsset[];   // #1780 PR5 — ui.pages/widgets entry HTML(설치 시 보존 대상). 없으면 [].
  runtimeAsset: LoadedRuntimeAsset | null; // Stage B — 임시 stage가 사라져도 실행할 정확한 단일 ESM 번들.
}

// 하네스 자산 종류 → 디스크 레이아웃(Claude 플러그인 트리 규약).
const ASSET_DIRS: Array<{ dir: string; kind: "skill" | "subagent" | "command"; layout: "dir" | "file" }> = [
  { dir: "skills", kind: "skill", layout: "dir" },    // skills/<slug>/SKILL.md
  { dir: "agents", kind: "subagent", layout: "file" }, // agents/<slug>.md
  { dir: "commands", kind: "command", layout: "file" }, // commands/<slug>.md
];

/** 스테이지 디렉터리를 읽어 설치 계획을 완성한다. 결정론적(FS 읽기). */
export async function loadAppPackage(stageDir: string, opts: { builtin?: boolean } = {}): Promise<LoadedApp> {
  const root = path.resolve(stageDir);
  const manifestPath = path.join(root, "lively-app.json");
  let manifest: LivelyAppManifest;
  try {
    manifest = parseAppManifest(JSON.parse(await readFile(manifestPath, "utf8")));
    assertInstallableManifest(manifest); // 설치 경로에서만 — 재파싱(grant)은 버전 불문(롤백 안전)
    //  #5050 앱이 선언한 MCP 도구 — 뜻 검사(모르는 칸 · 실행기 · 이름 · 입력 스키마)도 설치 · 판 저장 경로에서만(재파싱은 틀린 항목만 건너뛴다).
    await assertAppMcpToolsInstallable(manifest);
  } catch (e) {
    if ((e as { code?: string }).code === "ENOENT") throw new HttpError(400, "lively-app.json 이 없습니다");
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, `lively-app.json 파싱 오류: ${(e as Error).message}`);
  }

  const contentHash = (await hashAppPackage(root, opts)).hash;

  // runtime.entry 는 실행 시점이 아니라 설치 시점에 패키지 안의 실제 파일로 확정한다.
  // 스테이지가 사라진 뒤에야 "파일 없음"을 발견하면 active 앱이 실행 불능이 되므로 앞에서 거부한다.
  const runtimeAsset = await readRuntimeEntry(manifest, root);
  //  #5082 작업별 지시 파일(ai.instructions)도 같은 까닭으로 여기서 확정한다 — 작업을 띄울 때 «파일 없음» 을 처음 알면 그 작업이 실패로 끝난다.
  await checkAiInstructions(manifest, root);
  checkAiMcpOnly(manifest);
  checkAiTools(manifest);

  // 1) 매니페스트 선언 component(ui·host·section·data·cron·mcp_server·tool).
  const declared = planDeclaredComponents(manifest);
  const items: DeployItem[] = declared.map((comp) => ({ comp, payload: payloadForDeclared(manifest, comp, runtimeAsset, contentHash) }));

  // 2) 플러그인 트리 harness_asset 스캔(skills·agents·commands).
  const pluginRel = manifest.harness?.plugin ?? "./";
  const pluginRoot = path.resolve(root, pluginRel);
  if (!pluginRoot.startsWith(root)) throw new HttpError(400, "harness.plugin 경로가 패키지 밖을 가리킵니다");
  for (const asset of await scanHarnessAssets(manifest, pluginRoot)) items.push(asset);

  // 3) UI entry HTML 보존 — ui.pages/widgets 의 entry 파일을 읽어 담는다(소스 무관 서빙 대비, PR5).
  await checkWebRoot(manifest, root);
  const uiAssets = await readUiAssets(manifest, root);

  return { manifest, contentHash, items, uiAssets, runtimeAsset };
}

const RUNTIME_MAX_BYTES = 8 * 1024 * 1024; // v2.1 worker entry 는 의존성을 포함한 단일 ESM 번들이다.

async function readRuntimeEntry(m: LivelyAppManifest, root: string): Promise<LoadedRuntimeAsset | null> {
  if (!m.runtime) return null;
  const abs = path.resolve(root, m.runtime.entry);
  if (abs !== root && !abs.startsWith(root + path.sep)) {
    throw new HttpError(400, `runtime entry 가 패키지 밖을 가리킵니다: ${m.runtime.entry}`);
  }
  let st;
  try { st = await stat(abs); } catch { throw new HttpError(400, `runtime entry 파일이 없습니다: ${m.runtime.entry}`); }
  if (!st.isFile()) throw new HttpError(400, `runtime entry 가 파일이 아닙니다: ${m.runtime.entry}`);
  if (st.size > RUNTIME_MAX_BYTES) {
    throw new HttpError(400, `runtime entry 가 너무 큽니다(${m.runtime.entry}, ${st.size}B > ${RUNTIME_MAX_BYTES}B)`);
  }
  const code = await readFile(abs);
  return { entry: m.runtime.entry, code, code_hash: createHash("sha256").update(code).digest("hex") };
}

/**
 * #5082 작업별 지시 파일 — 선언한 작업 이름(ai.jobs)만 · 묶음 안 상대 경로만 · 패키지 안의 파일 · 상한 이하 · 비지 않은 UTF-8 글.
 *  뜻은 여기(설치 · 판 저장)서만 본다 — parseAppManifest 는 모양만 본다(저장된 매니페스트를 다시 읽는 자리를 막지 않게 · manifest.ts aiSchema 머리말).
 */
async function checkAiInstructions(m: LivelyAppManifest, root: string): Promise<void> {
  const names = new Set((m.ai?.jobs ?? []).map((j) => j.name));
  for (const [job, rel] of Object.entries(m.ai?.instructions ?? {})) {
    const where = `ai.instructions.${job}`;
    if (!names.has(job)) throw new HttpError(400, `매니페스트 오류 [${where}]: ai.jobs 에 선언한 작업 이름이 아닙니다`);
    if (rel.length > 512 || !isPackageRelPath(rel)) throw new HttpError(400, `매니페스트 오류 [${where}]: 앱 묶음 안 상대 경로여야 합니다(예: ai/${job}.md)`);
    const abs = path.resolve(root, rel);
    if (!abs.startsWith(root + path.sep)) throw new HttpError(400, `${where} 가 패키지 밖을 가리킵니다: ${rel}`);
    let st;
    try { st = await stat(abs); } catch { throw new HttpError(400, `${where} 의 지시 파일이 없습니다: ${rel}`); }
    if (!st.isFile()) throw new HttpError(400, `${where} 가 파일이 아닙니다: ${rel}`);
    if (st.size > AI_INSTRUCTIONS_MAX_BYTES) throw new HttpError(400, `${where} 의 지시 파일이 너무 큽니다(${rel}, ${st.size}B > ${AI_INSTRUCTIONS_MAX_BYTES}B)`);
    const text = instructionsText(await readFile(abs));
    if (text === null) throw new HttpError(400, `${where} 의 지시 파일이 UTF-8 글(NUL 없이)이 아닙니다: ${rel}`);
    //  빈 지시는 «지시를 실었다» 가 아니다 — 비어도 선언이 있으면 작업 폴더 지시를 안 읽는 쪽으로 돌지만 단발엔 아무것도 안 실려 두 길이 갈린다(격리 리뷰 N1).
    if (!text.trim()) throw new HttpError(400, `${where} 의 지시 파일이 비어 있습니다: ${rel}`);
  }
}

/**
 * 작업별 «라이블리 MCP 만»(ai.mcp_only) — 선언한 작업 이름(ai.jobs)만. 오타 난 이름은 어느 작업에도 걸리지 않아 그 작업이 내장 도구를 연 채
 *  돈다(앱은 막았다고 믿는다) — 설치 · 판 저장에서 거절한다. 모양은 parseAppManifest 가, 뜻은 여기서만 본다(checkAiInstructions 와 같다).
 */
function checkAiMcpOnly(m: LivelyAppManifest): void {
  const list = m.ai?.mcp_only;
  if (!list) return;
  const names = new Set((m.ai?.jobs ?? []).map((j) => j.name));
  for (const job of list) {
    if (!names.has(job)) throw new HttpError(400, `매니페스트 오류 [ai.mcp_only]: ai.jobs 에 선언한 작업 이름이 아닙니다: ${job}`);
  }
}

/**
 * ai.tools 의 뜻 — 키는 선언한 작업 이름, 도구는 글롭이 아닌 정확한 이름이고 앱이 요청하는 도구(permissions.tools — 앱 서버 · AI 실행 등이
 *  저절로 더한 것 포함 — 와 ext_tools, 동의가 받는 범위와 같다 · grant.resolveGrant)에 맞아야 한다. 글롭이 생각보다 넓게 열리지 않게 하고
 *  (허용 목록은 좁히는 장치다), 요청하지 않은 도구 이름의 오타를 잡는다. 요청이 글롭(knowledge_*)이면 그 안의 오타 · 대소문자 차이는 못 잡는다 —
 *  그 도구가 목록에서 빠질 뿐이다(닫힌 쪽). 판정은 대소문자까지 정확히 본다(principal.appToolAllowed).
 *  동의 없이 갖는 도구(grant.ts APP_OWN_RUN_TOOLS)는 요청하지 않아도 적는다.
 *  모양은 parseAppManifest 가 보고, 뜻은 설치 · 판 저장 때만 본다(저장된 매니페스트를 다시 읽는 자리를 막지 않게 — ai.mcp_only 와 같다).
 */
function checkAiTools(m: LivelyAppManifest): void {
  const map = m.ai?.tools;
  if (!map) return;
  const names = new Set((m.ai?.jobs ?? []).map((j) => j.name));
  const declared = [...(m.permissions?.tools ?? []), ...(m.permissions?.ext_tools ?? [])];
  for (const [job, tools] of Object.entries(map)) {
    if (!names.has(job)) throw new HttpError(400, `매니페스트 오류 [ai.tools]: ai.jobs 에 선언한 작업 이름이 아닙니다: ${job}`);
    for (const t of tools) {
      if (!/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(t)) throw new HttpError(400, `매니페스트 오류 [ai.tools.${job}]: 도구 이름은 글롭 없이 정확히 적습니다: ${t}`);
      if (!APP_OWN_RUN_TOOLS.has(t) && !toolAllowed(declared, t)) throw new HttpError(400, `매니페스트 오류 [ai.tools.${job}]: permissions.tools · ext_tools 에 없는 도구입니다(앱이 동의를 받을 수 없다): ${t}`);
    }
  }
}

const UI_MAX_BYTES = 2 * 1024 * 1024; // entry HTML 상한(자체완결 HTML 가정 — 초과는 거부).

/**
 * #4481 여러 파일 앱의 화면 폴더(web.root) — 패키지 안의 폴더여야 하고, 화면 entry 는 전부 그 폴더 안이어야 한다(앱 주소가 그 폴더를 맨 앞(/)으로 낸다).
 *  없으면(v1 앱) 아무것도 안 본다.
 */
async function checkWebRoot(m: LivelyAppManifest, root: string): Promise<void> {
  if (m.web?.root === undefined) return;
  const rel = webRootOf(m);
  if (rel === null) throw new HttpError(400, `매니페스트 오류 [web.root]: 패키지 안의 상대 폴더여야 합니다(예: "dist" · 맨 위면 ".") — 받은 값: ${m.web.root}`);
  const abs = path.resolve(root, rel);
  let st;
  try { st = await stat(abs); } catch { throw new HttpError(400, `web.root 폴더가 없습니다: ${m.web.root} — 빌드한 뒤(예: npm run build) 저장하세요`); }
  if (!st.isDirectory()) throw new HttpError(400, `web.root 가 폴더가 아닙니다: ${m.web.root}`);
  for (const e of [...m.ui.pages, ...m.ui.widgets]) {
    const ea = path.resolve(root, e.entry);
    if (abs !== root && !ea.startsWith(abs + path.sep)) throw new HttpError(400, `화면 entry '${e.entry}' 가 web.root('${m.web.root}') 밖에 있습니다 — entry 는 그 폴더 안이어야 합니다`);
  }
}

// ui.pages/widgets 의 entry 파일을 읽는다. entry 는 패키지 밖을 가리킬 수 없고(경로탈출 거부), 파일이어야 하며 상한 이하.
async function readUiAssets(m: LivelyAppManifest, root: string): Promise<LoadedUiAsset[]> {
  const out: LoadedUiAsset[] = [];
  const specs: Array<{ key: string; kind: "page" | "widget"; title: string; entry: string }> = [
    ...m.ui.pages.map((p) => ({ key: p.key, kind: "page" as const, title: p.title, entry: p.entry })),
    ...m.ui.widgets.map((w) => ({ key: w.key, kind: "widget" as const, title: w.title, entry: w.entry })),
  ];
  for (const spec of specs) {
    const abs = path.resolve(root, spec.entry);
    if (abs !== root && !abs.startsWith(root + path.sep)) throw new HttpError(400, `ui entry 가 패키지 밖을 가리킵니다: ${spec.entry}`);
    let st;
    try { st = await stat(abs); } catch { throw new HttpError(400, `ui entry 파일이 없습니다: ${spec.entry}`); }
    if (!st.isFile()) throw new HttpError(400, `ui entry 가 파일이 아닙니다: ${spec.entry}`);
    if (st.size > UI_MAX_BYTES) throw new HttpError(400, `ui entry 가 너무 큽니다(${spec.entry}, ${st.size}B > ${UI_MAX_BYTES}B)`);
    out.push({ page_key: spec.key, kind: spec.kind, title: spec.title, entry: spec.entry, html: await readFile(abs, "utf8") });
  }
  return out;
}

// 선언 component 의 payload — 실전개 kind 는 매니페스트 조각, 저널 kind 는 null.
function payloadForDeclared(m: LivelyAppManifest, comp: AppComponentRef, runtime: LoadedRuntimeAsset | null, packageHash: string): unknown {
  if (comp.kind === "runtime_worker") return runtime ? { ...runtime, package_hash: packageHash } : null;
  if (comp.kind === "cron") {
    const job = m.jobs.find((j) => j.key === comp.orig_name);
    return job ? { schedule: job.schedule, run: job.run } : null;
  }
  if (comp.kind === "mcp_server") return m.tools.mcp_servers.find((s) => (s as { name?: string }).name === comp.orig_name) ?? null;
  if (comp.kind === "tool") return m.tools.http_tools.find((t) => (t as { name?: string }).name === comp.orig_name) ?? null;
  return null; // host / ui_page / ui_widget / section / data_table
}

async function scanHarnessAssets(m: LivelyAppManifest, pluginRoot: string): Promise<DeployItem[]> {
  const out: DeployItem[] = [];
  for (const spec of ASSET_DIRS) {
    const base = path.join(pluginRoot, spec.dir);
    let entries: string[];
    try { entries = await readdir(base); } catch { continue; } // 없으면 스킵
    for (const name of entries) {
      let slug: string; let body: string;
      if (spec.layout === "dir") {
        const skillMd = path.join(base, name, "SKILL.md");
        try { const s = await stat(skillMd); if (!s.isFile()) continue; } catch { continue; }
        slug = name; body = await readFile(skillMd, "utf8");
      } else {
        if (!name.endsWith(".md")) continue;
        slug = name.slice(0, -3); body = await readFile(path.join(base, name), "utf8");
      }
      out.push({
        comp: { kind: "harness_asset", ref: appAssetId(m.id, slug), orig_name: slug },
        // harness: "all" — 앱이 싣는 스킬·서브에이전트·커맨드는 **하네스를 가리지 않는다**(#1884).
        //  종전엔 "claude" 로 못 박혀 codex·opencode 세션엔 앱 자산이 한 개도 안 깔렸다. 배치·본문 변환은
        //  하네스 표(kit/hooks/harness-registry.mjs assets[kind])가 이미 하네스마다 알고 있고
        //  (codex: agents/*.toml·prompts/*.md), 조직이 직접 심는 시드 자산도 이미 전부 "all" 이다
        //  (src/org/delivery/default-content.ts). 배달은 listEnabledAssets 의 `harness=$1 OR harness='all'`.
        payload: { kind: spec.kind, harness: "all", body, label: slug },
      });
    }
  }
  // 같은 ref 가 두 번 나오면(예: skills/x 와 commands/x 가 같은 slug) 거부 — 물질화 충돌.
  const seen = new Set<string>();
  for (const it of out) {
    if (seen.has(it.comp.ref)) throw new HttpError(400, `하네스 자산 id 충돌: ${it.comp.orig_name}`);
    seen.add(it.comp.ref);
  }
  return out;
}
