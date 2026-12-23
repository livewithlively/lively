import { strict as assert } from "node:assert";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadAppPackage } from "./loader.js";

async function stage(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "app-load-"));
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    await mkdir(path.dirname(abs), { recursive: true });
    await writeFile(abs, body);
  }
  return dir;
}
const MANIFEST = (extra: Record<string, unknown> = {}) => JSON.stringify({ id: "hello", title: "T", version: "1.0.0", harness: { plugin: "./" }, ...extra });

test("lively-app.json 없으면 400", async () => {
  const d = await stage({ "readme.md": "x" });
  await assert.rejects(() => loadAppPackage(d), /lively-app\.json 이 없/);
  await rm(d, { recursive: true });
});

test("스킬 트리 → harness_asset(skill) item + content_hash", async () => {
  const d = await stage({ "lively-app.json": MANIFEST(), "skills/greet/SKILL.md": "# greet\nhi" });
  const loaded = await loadAppPackage(d);
  assert.match(loaded.contentHash, /^[0-9a-f]{64}$/);
  const ha = loaded.items.find((i) => i.comp.kind === "harness_asset");
  assert.ok(ha, "harness_asset 있어야");
  assert.equal(ha!.comp.orig_name, "greet");
  assert.match(ha!.comp.ref, /^app-[0-9a-f]{10}-greet$/);
  assert.deepEqual((ha!.payload as Record<string, unknown>).kind, "skill");
  assert.equal((ha!.payload as Record<string, unknown>).harness, "all");   // #1884 — 앱 자산은 하네스를 가리지 않는다
  assert.ok(String((ha!.payload as Record<string, unknown>).body).includes("# greet"));
});

test("agents/commands 파일 레이아웃 → subagent/command", async () => {
  const d = await stage({ "lively-app.json": MANIFEST(), "agents/rev.md": "a", "commands/do.md": "c" });
  const loaded = await loadAppPackage(d);
  const kinds = loaded.items.filter((i) => i.comp.kind === "harness_asset").map((i) => (i.payload as Record<string, unknown>).kind).sort();
  assert.deepEqual(kinds, ["command", "subagent"]);
});

test("ui.pages → ui_page item(저널만, payload null) + entry HTML 은 uiAssets 로 보존", async () => {
  // PR5 — loader 가 이제 entry 파일을 읽어 uiAssets 에 담는다. 파일이 없으면 로드 실패(선언한 UI 는 실려야 한다).
  const d = await stage({
    "lively-app.json": MANIFEST({ ui: { pages: [{ key: "main", title: "M", entry: "ui/i.html" }] } }),
    "ui/i.html": "<!doctype html><title>M</title><body>hi</body>",
  });
  const loaded = await loadAppPackage(d);
  const ui = loaded.items.find((i) => i.comp.kind === "ui_page");
  assert.ok(ui); assert.equal(ui!.payload, null);          // component 는 저널만(payload null) — 종전 계약 유지
  assert.equal(loaded.uiAssets.length, 1);                  // entry HTML 은 uiAssets 로
  assert.equal(loaded.uiAssets[0].page_key, "main");
  assert.equal(loaded.uiAssets[0].kind, "page");
  assert.match(loaded.uiAssets[0].html, /hi<\/body>/);
  await rm(d, { recursive: true });
});

test("ui.pages entry 파일이 없으면 로드 실패(선언한 UI 는 실려야 한다)", async () => {
  const d = await stage({ "lively-app.json": MANIFEST({ ui: { pages: [{ key: "main", title: "M", entry: "ui/missing.html" }] } }) });
  await assert.rejects(() => loadAppPackage(d), /ui entry 파일이 없습니다/);
  await rm(d, { recursive: true });
});

test("ui entry 경로탈출 거부", async () => {
  const d = await stage({ "lively-app.json": MANIFEST({ ui: { pages: [{ key: "main", title: "M", entry: "../evil.html" }] } }) });
  await assert.rejects(() => loadAppPackage(d), /패키지 밖/);
  await rm(d, { recursive: true });
});

test("runtime worker entry 는 설치할 단일 ESM 번들로 실제 존재해야 한다", async () => {
  const ok = await stage({
    "lively-app.json": MANIFEST({ runtime: { entry: "dist/worker.mjs", placement: "any" } }),
    "dist/worker.mjs": "export default {};",
  });
  const loaded = await loadAppPackage(ok);
  assert.equal(loaded.manifest.runtime?.entry, "dist/worker.mjs");
  assert.equal(loaded.runtimeAsset?.entry, "dist/worker.mjs");
  assert.equal(loaded.runtimeAsset?.code.toString("utf8"), "export default {};");
  assert.match(loaded.runtimeAsset?.code_hash ?? "", /^[0-9a-f]{64}$/);
  const runtime = loaded.items.find((i) => i.comp.kind === "runtime_worker");
  assert.equal(runtime?.comp.ref, "dist/worker.mjs");
  assert.equal((runtime?.payload as { package_hash?: string }).package_hash, loaded.contentHash);
  await rm(ok, { recursive: true });

  const missing = await stage({ "lively-app.json": MANIFEST({ runtime: { entry: "dist/missing.mjs" } }) });
  await assert.rejects(() => loadAppPackage(missing), /runtime entry 파일이 없습니다/);
  await rm(missing, { recursive: true });
});

test("jobs → cron item(payload=schedule+run)", async () => {
  const d = await stage({ "lively-app.json": MANIFEST({ jobs: [{ key: "agg", schedule: "0 * * * *", run: { kind: "headless", prompt: "x" } }] }) });
  const loaded = await loadAppPackage(d);
  const cron = loaded.items.find((i) => i.comp.kind === "cron");
  assert.equal((cron!.payload as Record<string, unknown>).schedule, "0 * * * *");
  await rm(d, { recursive: true });
});

test("mcp_server payload = 매니페스트 항목(name 으로 매칭)", async () => {
  const d = await stage({ "lively-app.json": MANIFEST({ tools: { mcp_servers: [{ name: "srv", url: "https://x" }] } }) });
  const loaded = await loadAppPackage(d);
  const srv = loaded.items.find((i) => i.comp.kind === "mcp_server");
  assert.equal((srv!.payload as Record<string, unknown>).url, "https://x");
  await rm(d, { recursive: true });
});

test("plugin 경로 패키지 밖 → 거부(경로 탈출)", async () => {
  const d = await stage({ "lively-app.json": MANIFEST({ harness: { plugin: "../.." } }) });
  await assert.rejects(() => loadAppPackage(d), /패키지 밖/);
  await rm(d, { recursive: true });
});

test("스킬 트리 심링크 → content_hash 단계에서 거부(R2-3)", async () => {
  const d = await stage({ "lively-app.json": MANIFEST(), "skills/greet/SKILL.md": "x", "real.txt": "y" });
  await symlink(path.join(d, "real.txt"), path.join(d, "link.txt"));
  await assert.rejects(() => loadAppPackage(d), /심링크/);
  await rm(d, { recursive: true });
});

// ── #5082 작업별 앱 지시 파일 — 설치 · 판 저장 때 확정(엣지 표 L1~L4) ──
const AI = (file: string) => ({ ai: { jobs: [{ name: "answer" }], instructions: { answer: file } } });

test("L4 ai.instructions 파일이 묶음 안에 있고 상한 이하 UTF-8 이면 통과", async () => {
  const d = await stage({ "lively-app.json": MANIFEST(AI("ai/answer.md")), "ai/answer.md": "정책 표를 조회해 답한다\n" });
  const loaded = await loadAppPackage(d);
  assert.deepEqual(loaded.manifest.ai?.instructions, { answer: "ai/answer.md" });
  await rm(d, { recursive: true });
});

test("L1 ai.instructions 파일이 없으면 · 폴더면 로드 실패(작업을 띄울 때에야 알지 않게)", async () => {
  const d = await stage({ "lively-app.json": MANIFEST(AI("ai/missing.md")) });
  await assert.rejects(() => loadAppPackage(d), /ai\.instructions\.answer 의 지시 파일이 없습니다/);
  await rm(d, { recursive: true });
  const d2 = await stage({ "lively-app.json": MANIFEST(AI("ai")), "ai/x.md": "x" });
  await assert.rejects(() => loadAppPackage(d2), /ai\.instructions\.answer 가 파일이 아닙니다/);
  await rm(d2, { recursive: true });
});

test("L2·L3 ai.instructions 파일이 64KiB 를 넘거나 UTF-8 이 아니거나 NUL 이 있으면 로드 실패", async () => {
  const big = await stage({ "lively-app.json": MANIFEST(AI("ai/a.md")), "ai/a.md": "a".repeat(64 * 1024 + 1) });
  await assert.rejects(() => loadAppPackage(big), /너무 큽니다/);
  await rm(big, { recursive: true });
  const bin = await stage({ "lively-app.json": MANIFEST(AI("ai/a.md")) });
  await mkdir(path.join(bin, "ai"), { recursive: true });
  await writeFile(path.join(bin, "ai", "a.md"), Buffer.from([0xff, 0xfe, 0x00, 0x01]));
  await assert.rejects(() => loadAppPackage(bin), /UTF-8 글\(NUL 없이\)이 아닙니다/);
  await rm(bin, { recursive: true });
  const nul = await stage({ "lively-app.json": MANIFEST(AI("ai/a.md")) });
  await mkdir(path.join(nul, "ai"), { recursive: true });
  await writeFile(path.join(nul, "ai", "a.md"), Buffer.from([0x61, 0x00, 0x62, 0x00]));
  await assert.rejects(() => loadAppPackage(nul), /NUL 없이/, "NUL 이 든 글은 설치 · 판 저장에서 거절(작업 행 글 칸이 못 담는다)");
  await rm(nul, { recursive: true });
});

test("L5 ai.instructions 지시 파일이 비었거나 빈칸뿐이면 로드 실패(«지시를 실었다» 가 아니다 · 격리 리뷰 N1)", async () => {
  for (const body of ["", "  \n\t \n"]) {
    const d = await stage({ "lively-app.json": MANIFEST(AI("ai/a.md")), "ai/a.md": body });
    await assert.rejects(() => loadAppPackage(d), /비어 있습니다/, JSON.stringify(body));
    await rm(d, { recursive: true });
  }
});

test("L6 ai.instructions 의 뜻 — 선언한 작업 이름만 · 묶음 안 상대 경로만(모양만 보는 parseAppManifest 대신 설치 · 판 저장이 본다 · 격리 리뷰 N4)", async () => {
  const other = await stage({ "lively-app.json": MANIFEST({ ai: { jobs: [{ name: "answer" }], instructions: { other: "ai/a.md" } } }), "ai/a.md": "x" });
  await assert.rejects(() => loadAppPackage(other), /ai\.instructions\.other.*ai\.jobs 에 선언한 작업 이름이 아닙니다/);
  await rm(other, { recursive: true });
  const nojobs = await stage({ "lively-app.json": MANIFEST({ ai: { instructions: { answer: "ai/a.md" } } }), "ai/a.md": "x" });
  await assert.rejects(() => loadAppPackage(nojobs), /ai\.jobs 에 선언한 작업 이름이 아닙니다/, "작업 선언 없이 지시만 두면 거절");
  await rm(nojobs, { recursive: true });
  for (const bad of ["/etc/passwd", "../x.md", "ai/../../x.md", "ai//x.md", "./ai/x.md", "ai/.", "a\\b.md", "ai/x\n.md", "ai/x\u0000.md", "", `ai/${"a".repeat(510)}.md`]) {
    const d = await stage({ "lively-app.json": MANIFEST(AI(bad)), "ai/x.md": "x" });
    await assert.rejects(() => loadAppPackage(d), /ai\.instructions\.answer.*상대 경로/, JSON.stringify(bad));
    await rm(d, { recursive: true });
  }
});

test("L1b ai.instructions 가 링크로 묶음 밖 파일을 가리키면 거절(묶음 안 링크는 패키지 해시 단계가 모두 거절한다)", async () => {
  const outside = await stage({ "secret.txt": "묶음 밖 글" });
  const d = await stage({ "lively-app.json": MANIFEST(AI("ai/answer.md")) });
  await mkdir(path.join(d, "ai"), { recursive: true });
  await symlink(path.join(outside, "secret.txt"), path.join(d, "ai", "answer.md"));
  await assert.rejects(() => loadAppPackage(d), /심링크/);
  await rm(d, { recursive: true });
  await rm(outside, { recursive: true });
});

// ── ai.mcp_only — 라이블리 MCP 만 쓰는 작업(사양 S1 · S3) — 선언한 작업 이름인지는 설치 · 판 저장(적재) 때 본다 ──
//  이게 틀리면: 오타가 조용히 무시돼 그 작업이 내장 도구(셸 · 파일 · 웹)를 연 채 돈다.
const MCP_ONLY = (mcpOnly: unknown) => MANIFEST({ ai: { jobs: [{ name: "answer" }, { name: "lookup" }], mcp_only: mcpOnly } });
const is400 = (e: unknown): boolean => (e as { status?: unknown }).status === 400;
const mcpOnlyOfLoaded = (m: unknown): unknown => (m as { ai?: { mcp_only?: unknown } }).ai?.mcp_only;

test("mcp_only S1 ai.jobs 에 선언한 이름만이면 적재된다 · 선언이 그대로 실린다(작업을 접수할 때 읽는 값)", async () => {
  for (const names of [["answer"], ["lookup", "answer"]]) {
    const d = await stage({ "lively-app.json": MCP_ONLY(names) });
    const loaded = await loadAppPackage(d);
    assert.deepEqual(mcpOnlyOfLoaded(loaded.manifest), names);
    await rm(d, { recursive: true });
  }
});

test("mcp_only S1 선언 안 된 이름이 하나라도 있으면 400 — 오타 · 작업 선언 없음 · 크론 작업 키(ai.jobs 가 아니다)", async () => {
  const cases: Array<[string, string]> = [
    ["선언한 이름 사이의 오타 하나", MCP_ONLY(["answer", "answr"])],
    ["선언 안 한 이름 하나뿐", MCP_ONLY(["summarize"])],
    ["ai.jobs 없이 mcp_only 만", MANIFEST({ ai: { mcp_only: ["answer"] } })],
    ["크론 작업 키는 ai.jobs 의 작업 이름이 아니다", MANIFEST({
      jobs: [{ key: "agg", schedule: "0 * * * *", run: { kind: "headless", prompt: "x" } }],
      ai: { jobs: [{ name: "answer" }], mcp_only: ["agg"] },
    })],
  ];
  for (const [what, manifest] of cases) {
    const d = await stage({ "lively-app.json": manifest });
    await assert.rejects(() => loadAppPackage(d), is400, what);
    await rm(d, { recursive: true });
  }
});

test("mcp_only S3 없거나 빈 목록이면 종전대로 적재된다", async () => {
  for (const ai of [{ jobs: [{ name: "answer" }] }, { jobs: [{ name: "answer" }], mcp_only: [] }]) {
    const d = await stage({ "lively-app.json": MANIFEST({ ai }) });
    const loaded = await loadAppPackage(d);
    assert.deepEqual(mcpOnlyOfLoaded(loaded.manifest) ?? [], [], JSON.stringify(ai));
    await rm(d, { recursive: true });
  }
});

// ── ai.tools — 작업별 라이블리 도구 허용 목록의 뜻(도구 허용 목록 사양 T2 · T3 · T4) — 설치 · 판 저장(적재) 때 본다 ──
//  (a) 키는 ai.jobs[].name 에 선언된 작업 이름 · (b) 도구 이름은 글롭이 아닌 정확한 이름(글자 · 숫자 · _ . -, 128자 이내)
//  · (c) 앱이 요청하는 도구(permissions.tools · ext_tools — 글롭 포함 · ai_runs · web.server 가 더하는 도구 포함)에 맞아야 한다.
//  이게 틀리면: 오타 · 글롭 · 요청하지 않은 도구가 조용히 저장돼 그 작업의 에이전트가 쓸 수 있는 도구가 0 이 되거나(아무도 모른 채),
//  다른 작업 이름의 목록이 걸리지 않아 그 작업이 앱 동의 전체(store_sql 등)를 쥔 채 돈다.
const TOOLS = (tools: unknown, o: { permissions?: Record<string, unknown>; jobs?: unknown[]; web?: unknown; cron?: unknown[] } = {}) => MANIFEST({
  permissions: o.permissions ?? { tools: ["store_sql", "knowledge_search", "knowledge_get"] },
  ai: { jobs: o.jobs ?? [{ name: "answer" }, { name: "lookup" }], tools },
  ...(o.web === undefined ? {} : { web: o.web }),
  ...(o.cron === undefined ? {} : { jobs: o.cron }),
});
const toolsOfLoaded = (m: unknown): unknown => (m as { ai?: { tools?: unknown } }).ai?.tools;
/** 적재가 되면 실린 ai.tools 를 돌려준다(안 되면 그 오류를 그대로 던진다 — 통과해야 할 경우가 왜 막혔는지 보이게). */
async function loadTools(manifest: string): Promise<unknown> {
  const d = await stage({ "lively-app.json": manifest });
  try { return toolsOfLoaded((await loadAppPackage(d)).manifest); } finally { await rm(d, { recursive: true }); }
}
async function rejects400(manifest: string, what: string): Promise<void> {
  const d = await stage({ "lively-app.json": manifest });
  try { await assert.rejects(() => loadAppPackage(d), is400, what); } finally { await rm(d, { recursive: true }); }
}

test("T2 통과 — 선언한 작업 이름 · 요청한 도구의 정확한 이름이면 적재되고 목록이 그대로 실린다(작업 여럿)", async () => {
  const tools = { answer: ["store_sql", "knowledge_search"], lookup: ["knowledge_get"] };
  assert.deepEqual(await loadTools(TOOLS(tools)), tools);
});

test("동의 없이 갖는 도구는 permissions.tools 에 없어도 작업의 목록에 적는다 (#6705)", async () => {
  const tools = { answer: ["knowledge_search", "session_resources"] };
  assert.deepEqual(await loadTools(TOOLS(tools)), tools);
  await rejects400(TOOLS({ answer: ["session_move"] }), "자리를 옮기는 도구는 여전히 요청해야 한다");
});

test("T2(a) 키가 ai.jobs 에 선언한 작업 이름이 아니면 400 — 오타 · 작업 선언 없음 · 크론 작업 키", async () => {
  await rejects400(TOOLS({ answer: ["store_sql"], answr: ["store_sql"] }), "선언한 이름 사이의 오타 하나");
  await rejects400(TOOLS({ summarize: ["store_sql"] }), "선언 안 한 이름 하나뿐");
  await rejects400(MANIFEST({ permissions: { tools: ["store_sql"] }, ai: { tools: { answer: ["store_sql"] } } }), "ai.jobs 없이 tools 만");
  await rejects400(TOOLS({ agg: ["store_sql"] }, { cron: [{ key: "agg", schedule: "0 * * * *", run: { kind: "headless", prompt: "x" } }] }),
    "크론 작업 키는 ai.jobs 의 작업 이름이 아니다");
});

test("T2(b) 글롭은 400 — 요청한 도구에 같은 글롭이 있어도(정확한 이름만 받는다)", async () => {
  await rejects400(TOOLS({ answer: ["knowledge_*"] }, { permissions: { tools: ["knowledge_*"] } }), "knowledge_*");
  await rejects400(TOOLS({ answer: ["*"] }, { permissions: { tools: ["*"] } }), "*");
  await rejects400(TOOLS({ answer: ["store_sql", "store_*"] }, { permissions: { tools: ["store_*"] } }), "정확한 이름 사이의 글롭 하나");
});

test("T2(b) 이름 꼴 — 글자 · 숫자 · _ . - 만, 128자 이내(경계: 128 통과 · 129 는 요청 글롭에 맞아도 400)", async () => {
  //  요청 글롭 a* · x* 는 이 이름들에 모두 맞는다 — (c) 가 아니라 (b) 만 갈리게.
  const perm = { tools: ["a*", "x*"] };
  assert.deepEqual(await loadTools(TOOLS({ answer: ["a.b-c_1", "x" + "y".repeat(127), "aB9"] }, { permissions: perm })),
    { answer: ["a.b-c_1", "x" + "y".repeat(127), "aB9"] }, "허용 글자(대문자 · 숫자 포함) · 128자(경계-최대)");
  await rejects400(TOOLS({ answer: ["x" + "y".repeat(128)] }, { permissions: perm }), "129자(경계-위)");
  for (const bad of ["a b", "a/b", "a:b", "a\nb", "a\u0000b", "a,b", ""]) {
    await rejects400(TOOLS({ answer: [bad] }, { permissions: perm }), `이름 꼴 밖: ${JSON.stringify(bad)}`);
  }
});

test("T2(c) 앱이 요청하는 도구에 맞지 않으면 400(오타로 본다) · 요청 글롭에 맞으면 통과", async () => {
  await rejects400(TOOLS({ answer: ["db_query"] }), "요청하지 않은 도구");
  await rejects400(TOOLS({ answer: ["store_sql", "store_sqll"] }), "요청한 도구 사이의 오타 하나");
  await rejects400(TOOLS({ answer: ["knowledgesearch"] }, { permissions: { tools: ["knowledge_*"] } }), "요청 글롭에 맞지 않는 이름");
  assert.deepEqual(await loadTools(TOOLS({ answer: ["knowledge_search", "knowledge_get"] }, { permissions: { tools: ["knowledge_*"] } })),
    { answer: ["knowledge_search", "knowledge_get"] }, "요청 글롭(knowledge_*)에 맞는 정확한 이름");
});

test("T2(c) ai_runs: true · web.server 가 저절로 더하는 도구도 요청한 도구다 — 선언이 없으면 같은 이름이 400", async () => {
  assert.deepEqual(await loadTools(TOOLS({ answer: ["app_ai_run_get", "app_ai_runs"] }, { permissions: { ai_runs: true } })),
    { answer: ["app_ai_run_get", "app_ai_runs"] }, "ai_runs: true 가 더한 도구");
  assert.deepEqual(await loadTools(TOOLS({ answer: ["app_job_start", "app_job_get"] }, { permissions: { tools: [] }, web: { server: {} } })),
    { answer: ["app_job_start", "app_job_get"] }, "web.server 가 더한 도구");
  await rejects400(TOOLS({ answer: ["app_ai_run_get"] }, { permissions: { tools: [] } }), "ai_runs 없이 AI 실행 도구");
  await rejects400(TOOLS({ answer: ["app_job_start"] }, { permissions: { tools: [] } }), "서버 없이 작업 도구");
});

test("T2(c) ext_tools 로 요청한 프록시 도구도 요청한 도구다(동의가 받는 범위와 같다) — 어느 쪽에도 없으면 400", async () => {
  assert.deepEqual(await loadTools(TOOLS({ answer: ["knowledge_get", "ext__slack__send"] }, { permissions: { tools: ["knowledge_get"], ext_tools: ["ext__slack__*"] } })),
    { answer: ["knowledge_get", "ext__slack__send"] }, "ext_tools 글롭(ext__slack__*)에 맞는 정확한 이름");
  await rejects400(TOOLS({ answer: ["ext__notion__read"] }, { permissions: { tools: ["knowledge_get"], ext_tools: ["ext__slack__*"] } }), "ext_tools 글롭에 맞지 않는 프록시 도구");
});

test("T3·T4 빈 배열(도구 0) · ai.tools 없음 · 일부 작업만 목록 — 종전처럼 적재된다", async () => {
  assert.deepEqual(await loadTools(TOOLS({ answer: [] })), { answer: [] }, "빈 배열도 뜻이 있다 — 그대로 실린다");
  const d = await stage({ "lively-app.json": MANIFEST({ ai: { jobs: [{ name: "answer" }] } }) });
  const loaded = await loadAppPackage(d);
  assert.ok(loaded.manifest, "ai.tools 가 없는 앱은 종전대로 적재");
  await rm(d, { recursive: true });
  assert.deepEqual(await loadTools(TOOLS({ lookup: ["knowledge_get"] })), { lookup: ["knowledge_get"] }, "목록이 없는 작업(answer)이 있어도 된다");
});
