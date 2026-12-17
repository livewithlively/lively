// ═══════════════════════════════════════════════════════════════════════════
// 기록 범위 (#5016) — «이 세션을 연 폴더에서 라이블리를 켤까» 를 정하는 **단 한 곳**.
// ═══════════════════════════════════════════════════════════════════════════
//
// 왜 (#5016, 알파컷 요청 2026-10-26): 훅·MCP 가 사용자 범위로 깔려 있어 **어느 폴더에서 켠 AI 든** 라이블리가 붙었다.
//  팀원이 개인 폴더에서 한 말이 첫 지시 프로젝트·지식·대화 기록으로 팀 워크스페이스에 올라갔다. 그래서 범위를 두고,
//  범위 밖에서 켠 세션은 인코그니토와 똑같이 둔다.
//  방식은 **조직(관리자)이 정한다**(2026-11-11 — 처음엔 컴퓨터마다 골랐다): «작업 폴더에서만(기본 꺼짐 · 허용 목록) | 어디서나(기본 켜짐 ·
//  제외 목록)». 구성원은 컴퓨터마다 **목록만** 덮어쓴다(자기 줄 더하기·빼기, 조직 줄 끄기·켜기). 서버가 유효 값을 계산해 내려준다
//  (src/org/store/record-scope.ts) — 이 파일은 그 값으로 판정만 한다.
//
// 누가 쓰나 — 판정이 갈리면 «도구는 있는데 훅은 꺼진» 반쪽 세션이 생기므로 전부 이 파일을 쓴다:
//   훅: session-preload(설정 받기·알림) · run-custom · work-flag · stop-writeback-gate · sync-harness-assets
//   MCP 프록시: `lively mcp`(lively-mcp-gateway.mjs) · `lively mcp-local` — ../hooks/record-scope.mjs 로 찾아온다
//   CLI: `lively work-root` · `lively scope` · 설치기(user-install 의 사본 시드) · 플러그인 헤더 도우미
//  설치 자리는 ~/.lively/hooks/record-scope.mjs 하나다(키트 HOOK_SCRIPTS). 프록시(~/.lively/lib/)는 상대경로로 온다.
//
// 판정(위에서부터 처음 맞는 것):
//   ① 라이블리가 띄운 세션 — 켬. 웹·노드가 띄운 것(LIVELY_SESSION_ID — 폴더는 게이트웨이가 골랐다)과 사람이 `lively run` 으로
//      띄운 것(LIVELY_RUN=1 — 라이블리로 켜겠다고 고른 것, 상민님 2026-10-26). 모드(읽기만·인코그니토)는 띄울 때 정한 대로 간다.
//   ② 이 컴퓨터 설정 사본이 아직 없다 — 켬(종전 동작). 아래 «설정 사본» 참고.
//   ③ «어디서나» 방식 — 세션 폴더가 제외 폴더와 같거나 그 아래가 아니면 켬. 제외 폴더 안이어도 ④ 표식이 있으면 켬. 아니면 끔(excluded).
//      제외 목록 = 유효 제외 목록(조직 줄 중 이 컴퓨터가 끈 것 빼고 ∪ 이 컴퓨터 줄).
//   ④ 세션 폴더나 그 위에 라이블리 프로젝트 표식(.lively/project.json — project_id 가 든 것)이 있다 — 켬.
//      `lively work` 의 ~/lively/projects/<번호> · 노드가 받은 공유폴더 ~/workspace/project/<번호> · `lively project init` 한 폴더.
//   ⑤ 세션 폴더가 작업 폴더와 같거나 그 아래 — 켬. 목록 = 유효 허용 목록 ∪ ~/.lively/work-roots(설치 시드·손 편집 — 이 컴퓨터가 끈
//      조직 줄은 뺀다) ∪ env.
//   ⑥ 그 밖 — 끔(outside).
//
// 설정 사본: ~/.lively/record-scope.json — 이 컴퓨터 **유효 값**의 로컬 사본(정본은 서버 — 조직 org_runtime_config.record_scope_policy·work_roots
//   + 이 컴퓨터 오버라이드 org_member.local_scope_pref[machine_id]). 모양: {scope, work_roots, exclude_roots, off_roots, org, updated_at, synced_at, pending}.
//   설치기·세션 시작 훅(session-preload)이 서버와 맞추고(syncScopeSettings), 나머지는 이 파일만 읽는다(네트워크 0).
//   ⚠ 사본이 **없으면**(설치 시드가 오프라인이었음 · 구 게이트웨이 · 테스트) 종전 동작이다. 서버 기본값이 «작업 폴더에서만» 이라
//    한 번이라도 받아 오면 그때부터 판정이 걸린다 — 받기 전에 전부 끄면 오프라인 한 번에 라이블리가 영영 안 붙는 세션이 생기고,
//    그걸 되살릴 길(이 파일)을 받는 것도 그 세션이다.
//   ⚠ 사본이 **깨졌으면**(읽히지만 모양이 틀림) «작업 폴더에서만» 으로 본다 — 한 번 받은 적이 있다는 뜻이라 닫는 쪽이 맞고,
//    다음 세션 시작이 서버 값으로 덮는다.
//   바꾼 것은 먼저 pending 에 합치고(같은 경로를 넣었다 빼면 서로 지운다) 그 묶음을 서버에 올린다 — 올리기 성공분만 pending 에서 걷는다.
//   pending: add·remove(허용 목록) · exclude_add·exclude_remove(제외 목록). 옛 키트가 남긴 scope 는 올리기만 하고 판정엔 안 쓴다(서버가 버린다).
//
// 세션 폴더(sessionDirOf): «AI 를 켠 자리» 다. 세션 중에 AI 가 cd 해도 바뀌지 않아야 판정이 흔들리지 않는다.
//   LIVELY_SESSION_DIR(어댑터가 실음) > CLAUDE_PROJECT_DIR(클로드가 훅·MCP 에 싣는 시작 폴더) > 훅 입력 cwd > 프로세스 cwd.
//
// 이 파일은 네트워크를 직접 부르지 않는다 — 서버 왕복은 호출자가 넘긴 send(HostEffects fetch)로만 한다(kit R5).
import { readFileSync, writeFileSync, mkdirSync, existsSync, realpathSync, renameSync, unlinkSync, readdirSync, statSync, utimesSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve, dirname, sep, delimiter, isAbsolute } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { isAbsWinNodeExe } from "./stdio-launch.mjs";

export const SCOPES = ["work_folders", "anywhere"];
export const DEFAULT_SCOPE = "work_folders";
export const SETTINGS_FILE = "record-scope.json";
const LEGACY_ROOTS_FILE = "work-roots";
const WIN = process.platform === "win32";
const SID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
// 작업 폴더 경로 한 줄·한 컴퓨터 목록의 상한 — 서버(src/org/store/members.ts MAX_WORK_ROOT_LEN · MAX_WORK_ROOTS)와 같은 값이어야
//  한다(record-scope.test.mjs 가 두 파일을 읽어 맞춰 본다).
export const MAX_ROOT_LEN = 1000;
export const MAX_ROOTS = 200;
// 프로젝트 표식을 찾아 올라가는 깊이 — kit/cli/repo-worktree-core.mjs findProjectMarkerUp 과 같은 계약(40).
const MARKER_DEPTH = 40;

/** ~/.lively 자리. 훅마다 HOME 계산이 조금씩 달라(LIVELY_HOME 을 보는 것·안 보는 것) 호출자가 넘기는 게 정본이다. */
export const livelyDirOf = (env = process.env) => join(env.LIVELY_HOME || homedir(), ".lively");

/** 세션 폴더 — 위 머리말의 우선순위. harness 는 훅 인자(--harness) 또는 LIVELY_HARNESS(없으면 claude). */
export function sessionDirOf({ env = process.env, input = null, cwd = process.cwd(), harness = "" } = {}) {
  const pick = (v) => String(v ?? "").trim();
  const h = (pick(harness) || pick(env.LIVELY_HARNESS) || "claude").toLowerCase();
  if (pick(env.LIVELY_SESSION_DIR)) return pick(env.LIVELY_SESSION_DIR);
  //  클로드가 아닌 하네스가 클로드 세션 안에서 떴으면 CLAUDE_PROJECT_DIR 는 부모의 것이다 — 클로드일 때만 먼저 본다.
  if (h === "claude" && pick(env.CLAUDE_PROJECT_DIR)) return pick(env.CLAUDE_PROJECT_DIR);
  if (input && typeof input === "object" && pick(input.cwd)) return pick(input.cwd);
  if (h === "cursor" && pick(env.CURSOR_PROJECT_DIR)) return pick(env.CURSOR_PROJECT_DIR);
  return pick(cwd);
}

// ── 경로 ─────────────────────────────────────────────────────────────────────
/** `~`·`~/…` 를 홈으로 편다 — 조직이 사람마다 다른 홈에 같은 한 줄(~/alphacut)을 줄 수 있게. */
export function expandHome(p, home) {
  const s = String(p ?? "").trim();
  if (s === "~") return home;
  if (s.startsWith("~/") || s.startsWith("~\\")) return join(home, s.slice(2));
  return s;
}
/** 등록할 수 있는 꼴인가 — 절대경로 또는 `~` 로 시작(그 컴퓨터 홈 기준). 상대경로는 훅·프록시의 cwd 에 묶여 뜻이 흔들린다. */
export function isRootForm(p) {
  const s = String(p ?? "").trim();
  return s === "~" || s.startsWith("~/") || s.startsWith("~\\") || s.startsWith("/") || /^[A-Za-z]:[\\/]/.test(s) || s.startsWith("\\\\");
}
const strip = (p) => (p.length > 1 && (p.endsWith("/") || p.endsWith("\\")) && !/^[A-Za-z]:[\\/]$/.test(p) ? p.slice(0, -1) : p);
/** 비교용 정규화 — 절대경로·끝 구분자 제거·윈도우는 대소문자 무시. */
export function normPath(p) {
  const r = strip(resolve(String(p)));
  return WIN ? r.toLowerCase() : r;
}
/** dir 가 root 와 같거나 그 아래인가 — 경계는 구분자(/a/alpha 가 /a/alphacut 을 품지 않는다). */
export function underRoot(dir, root) {
  const c = normPath(dir), r = normPath(root);
  return c === r || c.startsWith(r.endsWith(sep) ? r : r + sep);
}
const real = (p) => { try { return realpathSync(p); } catch { return null; } };

/** 세션 폴더나 그 위의 라이블리 프로젝트 표식(.lively/project.json). 홈의 .lively 는 키트 자리라 표식으로 안 본다.
 *  표식은 project_id 가 든 JSON 이어야 인정한다(repo-worktree-core 와 같은 계약) — 아니면 계속 위로 간다. */
export function findProjectMarker(dir, home) {
  let d = resolve(String(dir));
  const h = home ? normPath(home) : null;
  for (let i = 0; i < MARKER_DEPTH; i++) {
    if (!(h && normPath(d) === h)) {
      const f = join(d, ".lively", "project.json");
      if (existsSync(f)) {
        try {
          const j = JSON.parse(readFileSync(f, "utf8"));
          const id = j && typeof j === "object" ? j.project_id : null;
          if ((typeof id === "number" && id > 0) || (typeof id === "string" && id.trim())) return f;
        } catch { /* 깨진 표식 — 표식으로 안 보고 위로 */ }
      }
    }
    const up = dirname(d);
    if (up === d) break;
    d = up;
  }
  return null;
}

// ── 설정 사본(~/.lively/record-scope.json) ───────────────────────────────────
const isScope = (v) => SCOPES.includes(v);
function cleanRoots(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const v of list) {
    const s = String(v ?? "").trim();
    if (s && s.length <= MAX_ROOT_LEN && !out.includes(s)) out.push(s);
  }
  return out.slice(0, MAX_ROOTS);
}
const PENDING_LISTS = ["add", "remove", "exclude_add", "exclude_remove"];
const cleanOrg = (o) => (o && typeof o === "object" && !Array.isArray(o) ? { work_roots: cleanRoots(o.work_roots), exclude_roots: cleanRoots(o.exclude_roots) } : { work_roots: [], exclude_roots: [] });
function cleanPending(p) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return null;
  const out = {};
  if (isScope(p.scope)) out.scope = p.scope;
  for (const k of PENDING_LISTS) { const v = cleanRoots(p[k]); if (v.length) out[k] = v; }
  return Object.keys(out).length ? out : null;
}

/** 사본의 상태 — 없음(missing) · 깨짐(corrupt — 읽히지만 모양이 틀림) · 정상(ok). */
export function scopeFileState(lively) {
  let raw;
  try { raw = readFileSync(join(lively, SETTINGS_FILE), "utf8"); }
  catch (e) { return { state: e && e.code === "ENOENT" ? "missing" : "corrupt", file: null }; }
  try {
    const j = JSON.parse(raw);
    if (!j || typeof j !== "object" || Array.isArray(j) || !isScope(j.scope)) return { state: "corrupt", file: null };
    return { state: "ok", file: { scope: j.scope, work_roots: cleanRoots(j.work_roots), exclude_roots: cleanRoots(j.exclude_roots),
      off_roots: cleanRoots(j.off_roots), org: cleanOrg(j.org), updated_at: typeof j.updated_at === "string" ? j.updated_at : "",
      synced_at: typeof j.synced_at === "string" ? j.synced_at : "", pending: cleanPending(j.pending) } };
  } catch { return { state: "corrupt", file: null }; }
}

/** 파일 그대로(서버 상태 + pending). 없거나 깨졌으면 null. */
export const readScopeFile = (lively) => scopeFileState(lively).file;

/** 같은 폴더인지 견줄 열쇠 — `~/x` 와 그 절대경로를 같은 것으로 본다. */
export const rootKey = (p, home) => normPath(expandHome(p, home));

/** 판정에 쓰는 값 — 서버 상태 위에 아직 못 올린 변경(pending)을 얹는다.
 *  사본이 없으면 null(= 종전 동작), 깨졌으면 «작업 폴더에서만 · 빈 목록»(머리말 참고).
 *  방식(scope)은 서버가 준 조직 값 그대로다 — pending 의 scope(옛 키트가 남긴 것)는 판정에 쓰지 않는다. */
export function effectiveSettings(lively) {
  const st = scopeFileState(lively);
  if (st.state === "missing") return null;
  if (st.state === "corrupt") return { scope: DEFAULT_SCOPE, work_roots: [], exclude_roots: [], off_roots: [], org: cleanOrg(null),
    updated_at: "", synced_at: "", pending: null, corrupt: true };
  const f = st.file;
  const home = dirname(lively);
  const p = f.pending || {};
  const same = (a) => (b) => rootKey(a, home) === rootKey(b, home);
  const apply = (base, add = [], remove = []) => [...base, ...add]
    .filter((x, i, a) => !remove.some(same(x)) && a.findIndex(same(x)) === i);
  //  끈 조직 줄 = 서버가 말한 것 + 아직 못 올린 빼기 − 아직 못 올린 더하기(다시 켬). ~/.lively/work-roots 파일 줄을 거르는 데 쓴다.
  const off = apply(f.off_roots, p.remove, p.add);
  return { scope: f.scope, work_roots: apply(f.work_roots, p.add, p.remove), exclude_roots: apply(f.exclude_roots, p.exclude_add, p.exclude_remove),
    off_roots: off, org: f.org, updated_at: f.updated_at, synced_at: f.synced_at, pending: f.pending };
}

export function writeScopeFile(lively, data) {
  mkdirSync(lively, { recursive: true });
  const body = { scope: isScope(data.scope) ? data.scope : DEFAULT_SCOPE, work_roots: cleanRoots(data.work_roots),
    exclude_roots: cleanRoots(data.exclude_roots), off_roots: cleanRoots(data.off_roots), org: cleanOrg(data.org),
    updated_at: data.updated_at || "", synced_at: data.synced_at || "", ...(cleanPending(data.pending) ? { pending: cleanPending(data.pending) } : {}) };
  // 쓰는 도중에 다른 훅이 읽어도 반쪽 JSON 을 보지 않게 — 같은 폴더의 임시 파일에 쓰고 이름을 바꾼다.
  const tmp = join(lively, `.${SETTINGS_FILE}.${process.pid}.${Date.now()}.tmp`);
  writeFileSync(tmp, JSON.stringify(body, null, 2) + "\n", { mode: 0o600 });
  try { renameRetrying(tmp, join(lively, SETTINGS_FILE)); }
  catch (e) { try { unlinkSync(tmp); } catch { /* 이미 없다 */ } throw e; }   // 이름이 매번 달라 남기면 아무도 안 치운다
  return body;
}

// 윈도우의 rename 은 대상을 다른 프로세스가 **그 순간** 열고 있으면 EPERM · EACCES · EBUSY 로 실패한다 — 이 사본을 주기적으로 읽는
//  MCP 프록시(lively-mcp-gateway · mcp-local 의 범위 감시, 기본 2초)·다른 훅, 막 쓴 임시 파일을 훑는 백신이 그 «남» 이다.
//  읽기는 금방 끝나므로 짧게 다시 하면 된다(합 약 1초). 그래도 안 되면 던진다 — 직접 덮어쓰기로 물러서지 않는다: 반쪽 사본은
//  «깨짐 = 작업 폴더에서만 · 빈 목록» 으로 읽혀 그 순간의 세션이 범위를 잃는다. POSIX 의 rename 은 대상이 열려 있어도 되고,
//  거기서 나는 EACCES 는 권한 문제라 기다려도 안 풀린다 — 다시 하지 않는다.
//  실측(2026-12-12, CI windows run 49023346345): record-scope.test P2 가 세션 중간에 사본을 바꾸는 순간 100ms 감시가 읽던 판과 겹쳐 EPERM.
export const RENAME_RETRY_MS = [10, 20, 40, 80, 160, 320, 400];
const sleepSync = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* 못 자면 바로 다시 */ } };
/** renameSync + 윈도우의 «잠깐 열려 있음» 실패만 다시 하기. rename · win · sleep 은 시험이 바꿔 끼우는 자리다. */
export function renameRetrying(from, to, { rename = renameSync, win = WIN, sleep = sleepSync } = {}) {
  for (let i = 0; ; i++) {
    try { rename(from, to); return; }
    catch (e) {
      if (!win || i >= RENAME_RETRY_MS.length || !["EPERM", "EACCES", "EBUSY"].includes(e && e.code)) throw e;
      sleep(RENAME_RETRY_MS[i]);
    }
  }
}

/** 서버 응답 하나를 사본으로 굳힌다. pending 은 호출자가 정한다. */
export function recordServerState(lively, pref, pending = null) {
  //  옛 게이트웨이는 제외 목록·끈 줄·조직 목록을 안 준다 — 없으면 빈 목록이다(옛 판엔 그런 것이 없다).
  return writeScopeFile(lively, { scope: pref.scope, work_roots: pref.work_roots, exclude_roots: pref.exclude_roots, off_roots: pref.off_roots,
    org: pref.org, updated_at: pref.updated_at || "", synced_at: new Date().toISOString(), pending });
}

/** 못 올린 변경을 합친다 — 같은 경로를 넣었다 뺐으면 서로 지운다(목록마다 따로). 파일이 없으면 기본값 위에 만든다. */
export function addPending(lively, { add = [], remove = [], exclude_add = [], exclude_remove = [] } = {}) {
  const f = readScopeFile(lively) || { scope: DEFAULT_SCOPE, work_roots: [], exclude_roots: [], off_roots: [], org: null, updated_at: "", synced_at: "", pending: null };
  return writeScopeFile(lively, { ...f, pending: mergePending(f.pending, { add, remove, exclude_add, exclude_remove }, dirname(lively)) });
}
function mergePending(base, { add = [], remove = [], exclude_add = [], exclude_remove = [] }, home) {
  const p = { ...(base || {}) };
  const same = (a) => (b) => rootKey(a, home) === rootKey(b, home);
  const put = (inKey, outKey, list) => {
    for (const a of list) { p[outKey] = (p[outKey] || []).filter((x) => !same(a)(x)); if (!(p[inKey] || []).some(same(a))) p[inKey] = [...(p[inKey] || []), a]; }
  };
  put("add", "remove", add); put("remove", "add", remove);
  put("exclude_add", "exclude_remove", exclude_add); put("exclude_remove", "exclude_add", exclude_remove);
  return cleanPending(p);
}
/** 올리기에 성공한 묶음(posted)을 지금 pending 에서 걷는다 — 그 사이 새로 쌓인 것(다른 프로세스의 CLI)은 남는다. */
function withoutPosted(current, posted, home) {
  if (!current) return null;
  if (!posted) return current;
  const same = (a, b) => rootKey(a, home) === rootKey(b, home);
  const out = { ...current };
  if (posted.scope && out.scope === posted.scope) delete out.scope;
  for (const k of PENDING_LISTS) if (out[k]) out[k] = out[k].filter((x) => !(posted[k] || []).some((y) => same(x, y)));
  return cleanPending(out);
}

/** ~/.lively/work-roots(설치 시드·손 편집) 줄 목록. 주석·빈 줄 제외. */
export function legacyRoots(lively) {
  try {
    return readFileSync(join(lively, LEGACY_ROOTS_FILE), "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  } catch { return []; }
}

/** 작업 폴더 목록(펼친 절대경로) — 유효 허용 목록 ∪ work-roots 파일 ∪ LIVELY_WORK_ROOTS. 상대경로 줄은 버린다.
 *  work-roots 파일은 설치 때 깔린 조직 목록의 사본이기도 하다 — 이 컴퓨터가 끈 조직 줄(off_roots)은 파일에 남아 있어도 뺀다. */
export function workRootsOf(lively, settings, env = process.env) {
  const home = dirname(lively);
  const off = (settings?.off_roots || []).map((r) => rootKey(r, home));
  const list = [...(settings?.work_roots || []), ...legacyRoots(lively).filter((r) => !off.includes(rootKey(r, home)))];
  //  env 는 PATH 와 같은 꼴(POSIX `:` · 윈도우 `;`) — 윈도우 경로의 `C:` 를 자르지 않게 플랫폼 구분자만 쓴다.
  const e = String(env.LIVELY_WORK_ROOTS || "").trim();
  if (e) list.push(...e.split(delimiter).map((s) => s.trim()).filter(Boolean));
  const out = [];
  for (const r of list) {
    const x = expandHome(r, home);
    if (!isAbsolute(x)) continue;
    if (!out.some((y) => normPath(y) === normPath(x))) out.push(resolve(x));
  }
  return out;
}

/** 제외 폴더 목록(펼친 절대경로) — 유효 제외 목록만(«어디서나» 방식에서 쓴다). 상대경로 줄은 버린다. */
export function excludeRootsOf(lively, settings) {
  const home = dirname(lively);
  const out = [];
  for (const r of settings?.exclude_roots || []) {
    const x = expandHome(r, home);
    if (!isAbsolute(x)) continue;
    if (!out.some((y) => normPath(y) === normPath(x))) out.push(resolve(x));
  }
  return out;
}

/** dir 를 품는 작업 폴더(없으면 null). 심링크로 들어온 경로도 실제 경로로 한 번 더 본다. */
export function matchWorkRoot(dir, roots) {
  const cands = [dir, real(dir)].filter(Boolean);
  for (const r of roots) {
    const rs = [r, real(r)].filter(Boolean);
    if (cands.some((c) => rs.some((x) => underRoot(c, x)))) return r;
  }
  return null;
}

// ── 판정 ─────────────────────────────────────────────────────────────────────
/**
 * @returns {{ inScope: boolean, reason: "spawned"|"unsynced"|"anywhere"|"project"|"work_root"|"outside"|"excluded", dir: string, scope?: string, root?: string }}
 *  root — project: 표식이 있는 폴더 · work_root: 품은 작업 폴더 · excluded: 품은 제외 폴더.
 */
export function decideRecordScope({ env = process.env, dir = "", lively = livelyDirOf(env) } = {}) {
  if (String(env.LIVELY_SESSION_ID || "").trim() || String(env.LIVELY_RUN || "").trim() === "1") return { inScope: true, reason: "spawned", dir };
  const s = effectiveSettings(lively);
  if (!s) return { inScope: true, reason: "unsynced", dir };
  if (s.scope === "anywhere") {
    const ex = dir ? matchWorkRoot(dir, excludeRootsOf(lively, s)) : null;
    if (!ex) return { inScope: true, reason: "anywhere", dir, scope: s.scope };
    //  제외 폴더 안이어도 라이블리 프로젝트 폴더는 켠다 — 표식은 «여기는 라이블리로 일한다» 를 사람이 고른 것이다(작업 폴더에서만 방식과 같다).
    const marker = findProjectMarker(dir, dirname(lively));
    if (marker) return { inScope: true, reason: "project", dir, scope: s.scope, root: dirname(dirname(marker)) };
    return { inScope: false, reason: "excluded", dir, scope: s.scope, root: ex };
  }
  if (dir) {
    const marker = findProjectMarker(dir, dirname(lively));
    if (marker) return { inScope: true, reason: "project", dir, scope: s.scope, root: dirname(dirname(marker)) };
    const root = matchWorkRoot(dir, workRootsOf(lively, s, env));
    if (root) return { inScope: true, reason: "work_root", dir, scope: s.scope, root };
  }
  return { inScope: false, reason: "outside", dir, scope: s.scope };
}

/** 훅·프록시용 한 줄 — 판정만 필요할 때. 판정 자체가 터지면(예상 밖 파일 상태) 종전 동작으로 둔다. */
//  «이 세션만 끔»(아래 «이 세션만 끄기» 절)이 먼저다 — 훅 입력에 세션 id 가 실려 올 때만 본다. 폴더 판정과 달리 세션에 붙은 값이라
//  세션 id 를 모르는 호출자(MCP 프록시 — 프로세스가 뜰 때의 세션만 안다)는 보지 않는다. 그 세션의 도구 호출은 러너(run-custom)가 막는다.
export function inScopeNow({ env = process.env, input = null, cwd = process.cwd(), harness = "", lively = livelyDirOf(env) } = {}) {
  try {
    const dir = sessionDirOf({ env, input, cwd, harness });
    const route = workspaceRoute({ env, input, dir, harness });
    const sid = hookSessionId(input) || localSid(env, harness);
    if (route && (!route.inScope || sessionOff(sid, env.LIVELY_SESSION_ID ? lively : machineDir(env)) || envMode(env) === "incognito")) return { ...route, inScope: false, reason: "session_off" };
    if (route) return route;
    if (sessionOff(hookSessionId(input), lively)) return { inScope: false, reason: "session_off", dir };
    return decideRecordScope({ env, dir, lively });
  } catch { return { inScope: true, reason: "error", dir: "" }; }
}

// ── 이 컴퓨터 id ─────────────────────────────────────────────────────────────
//  sync-harness-assets.mjs machineId() 와 같은 파일·같은 규칙이다(먼저 뜬 쪽이 만든다).
export function machineIdOf(lively, { create = true } = {}) {
  const p = join(lively, "machine-id");
  try { const cur = readFileSync(p, "utf8").trim(); if (/^[a-f0-9-]{8,64}$/i.test(cur)) return cur; } catch { /* 없음 */ }
  if (!create) return "";
  try { mkdirSync(lively, { recursive: true }); const id = randomUUID(); writeFileSync(p, id + "\n", { mode: 0o600 }); return id; }
  catch { return ""; }
}

// ── 서버와 맞추기(설치기 · 세션 시작 훅 · CLI) ────────────────────────────────
//  보내는 것: 회원 토큰 + 이 컴퓨터 id + (pending 이 있으면) 바꾼 값. **세션 id·폴더·대화는 보내지 않는다** —
//  작업 폴더 밖 세션도 이 조회는 하므로(안 하면 웹에서 새로 등록한 폴더를 그 폴더의 세션이 영영 모른다) 신원 헤더를 싣지 않는다.
//  제외 목록·끈 줄·조직 목록은 옛 게이트웨이가 안 준다 — 있으면 배열이어야 하고, 없으면 빈 것으로 본다.
const validPref = (j) => !!j && typeof j === "object" && isScope(j.scope) && Array.isArray(j.work_roots)
  && ["exclude_roots", "off_roots"].every((k) => j[k] === undefined || Array.isArray(j[k]));
const newer = (a, b) => { const x = Date.parse(a || ""), y = Date.parse(b || ""); return Number.isFinite(x) && Number.isFinite(y) && x > y; };

async function call(send, url, { method = "GET", body, token, timeoutMs }) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await send(url, { method, signal: ctl.signal,
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!res.ok) return { ok: false, status: res.status };
    return { ok: true, body: await res.json() };
  } catch { return { ok: false, status: 0 }; }
  finally { clearTimeout(t); }
}

/** 지금 쌓인 pending 을 한 번에 올린다. 성공하면 서버 답을 사본으로 굳히고, 올린 몫만 pending 에서 걷는다(그 사이 쌓인 건 남는다). */
async function pushPending({ lively, base, token, send, machineId, timeoutMs }) {
  const posted = readScopeFile(lively)?.pending || null;
  if (!posted) return { ok: true, pushed: false };
  const r = await call(send, `${base}/api/ui/me/local-scope`, { method: "POST", token, timeoutMs,
    body: { machine_id: machineId, ...(posted.scope ? { scope: posted.scope } : {}),
      ...Object.fromEntries(PENDING_LISTS.filter((k) => posted[k]).map((k) => [k, posted[k]])) } });
  if (!r.ok || !validPref(r.body?.preference)) return { ok: false, pushed: false, status: r.status };
  const now = readScopeFile(lively);
  recordServerState(lively, r.body.preference, withoutPosted(now?.pending || null, posted, dirname(lively)));
  return { ok: true, pushed: true };
}

/** 이 컴퓨터 설정을 서버에 올리고(pending) 받는다. 실패는 조용히 — 사본은 그대로 둔다. */
export async function syncScopeSettings({ lively, gw, token, send, pullOnly = false, machineId = machineIdOf(lively), timeoutMs = 1500 }) {
  if (!gw || !token || !machineId || typeof send !== "function") return { ok: false };
  const base = String(gw).replace(/\/+$/, "");
  if (!pullOnly) await pushPending({ lively, base, token, send, machineId, timeoutMs });
  const g = await call(send, `${base}/api/ui/me/local-scope?machine_id=${encodeURIComponent(machineId)}`, { token, timeoutMs });
  if (!g.ok || !validPref(g.body?.preference)) return { ok: false, status: g.status };
  //  받는 사이에 CLI 가 더 새 값을 서버에서 받아 굳혔으면(응답이 그보다 옛것) 덮지 않는다. pending 은 쓰기 직전 것을 그대로 둔다.
  const now = readScopeFile(lively);
  if (!(now && newer(now.updated_at, g.body.preference.updated_at))) recordServerState(lively, g.body.preference, now?.pending || null);
  return { ok: true, kit_version: typeof g.body.kit_version === "string" ? g.body.kit_version : null };
}

/** CLI 의 한 번 바꾸기 — 먼저 pending 에 합치고(나중 변경이 이긴다) 그 묶음을 올린다. 못 닿으면 묶음은 그대로 남는다
 *  (다음 세션 시작·다음 CLI 가 올린다). 판정은 어느 쪽이든 곧바로 새 값을 본다. 방식(scope)은 여기서 못 바꾼다 — 조직이 정한다. */
export async function changeScopeSettings({ lively, gw, token, send, machineId = machineIdOf(lively), add = [], remove = [], exclude_add = [], exclude_remove = [], timeoutMs = 2500 }) {
  addPending(lively, { add, remove, exclude_add, exclude_remove });
  if (gw && token && machineId && typeof send === "function") {
    const r = await pushPending({ lively, base: String(gw).replace(/\/+$/, ""), token, send, machineId, timeoutMs });
    if (r.ok && r.pushed) return { synced: true, settings: readScopeFile(lively) };
  }
  return { synced: false, settings: readScopeFile(lively) };
}

// ── 작업 폴더 등록 명령 ──────────────────────────────────────────────────────
//  배치 실행이 막힌 윈도우 PC 에선 `lively`(=lively.cmd)가 «액세스가 거부되었습니다» 로 못 뜨지만 키트 전용 node.exe 는 뜬다
//  (2026-11-05, 배치 실행 차단 PC). 그래서 node 절대경로를 알면 심을 거치지 않고 node 로 lively.mjs 를 부르는 명령을 준다 —
//  판정은 MCP 등록과 같은 stdio-launch.mjs isAbsWinNodeExe 다(/lively-connect 본문 setup/user-install.mjs connectCommandFiles 도 같은 기준).
//  ⚠ kit/cli/lively.mjs workRootAddCommand 와 같은 규칙이다 — CLI 는 이 파일을 정적 import 하지 않는다(부트스트랩이 CLI 만 새로
//   받으면 옛 훅 폴더와 짝이 안 맞는다). 세 곳이 같은 값을 내는지 kit/cli/install-scope-notice.test.mjs 가 한 표로 잰다.
const fwdSlash = (p) => String(p).replace(/\\/g, "/");
/** 등록 명령 한 줄. dir 은 작은따옴표로 감싸 붙이고, 작은따옴표·제어문자가 든 이름이면 빼고 낸다(그 폴더에서 실행하는 꼴). */
export function workRootAddCommand(opts = {}) { return cliLine(`work-root add${dirArg(opts.dir)}`, opts); }
/** 끄기 명령 한 줄 — 등록 명령의 짝(같은 꼴 · 같은 따옴표 규칙). `/lively-disconnect` 가 부르는 것. */
export function workRootRemoveCommand(opts = {}) { return cliLine(`work-root remove${dirArg(opts.dir)}`, opts); }
/** 라이블리 없이 다시 여는 명령 한 줄 — 목록으로 끌 수 없는 자리(라이블리 프로젝트 폴더 등)에서 가리킨다. */
export function runIncognitoCommand({ harness = "claude", ...opts } = {}) {
  const h = String(harness || "claude").toLowerCase();
  return cliLine(`run --incognito${h && h !== "claude" && /^[a-z]+$/.test(h) ? ` --harness ${h}` : ""}`, opts);
}
const dirArg = (dir) => { const d = String(dir || ""); return d && !/['\u0000-\u001f\u007f]/.test(d) ? ` '${d}'` : ""; };
function cliLine(tail, { win = WIN, nodeExe = process.execPath, cliPath = join(livelyDirOf(), "lib", "lively.mjs") } = {}) {
  const n = String(nodeExe || "");
  if (win && isAbsWinNodeExe(n)) return `& "${fwdSlash(n)}" "${fwdSlash(cliPath)}" ${tail}`;
  return `lively ${tail}`;
}
//  `& ` 는 PowerShell 의 호출 연산자라 Git Bash·cmd 에선 문법 오류다 — 하네스가 어느 셸로 돌릴지 몰라 둘 다 말한다.
const PS_NOTE = "PowerShell 이면 그대로, 다른 셸이면 맨 앞 «& » 를 빼고";
const isDirect = (cmd) => cmd.startsWith("& ");
/** MCP 프록시가 범위 밖 도구 호출에 돌려주는 «셸로 등록하는 법» 한 구절 — 위 등록 명령 그대로. */
export function workRootAddVia(opts = {}) {
  const cmd = workRootAddCommand(opts);
  return isDirect(cmd) ? `셸의 \`${cmd}\`(${PS_NOTE})` : `셸의 \`${cmd}\``;
}

// ── 범위 밖 알림 ─────────────────────────────────────────────────────────────
/** 이 하네스에서 «여기 연결» 을 부르는 말 — 클로드 슬래시 커맨드 · 코덱스 스킬 · 그 밖은 CLI(addCmd).
 *  코덱스는 `$lively-connect`(스킬)다 — 0.170 에서 커스텀 프롬프트(`/prompts:…`)가 빠졌고 스킬은 옛 판에도 있다(2026-11-18 실측,
 *  setup/user-install.mjs connectCommandFiles 머리말). 플러그인만 깐 클로드(키트 없음)엔 커맨드도 CLI 도 없다 — 웹 화면을 가리킨다. */
export function connectHint(harness = "claude", { plugin = false, addCmd = workRootAddCommand() } = {}) {
  const h = String(harness || "claude").toLowerCase();
  if (plugin) return "웹 «내 스킬·훅 ▸ 내 컴퓨터별 연결»에서 이 폴더를 등록";
  if (h === "claude" || h === "codex") return `${modeHint(h)} on`;
  return `\`${addCmd}\``;
}

// 안내문에 그대로 넣어도 되는 폴더 이름인가 — 따옴표·백틱·달러·제어문자가 든 이름은 AI 가 읽는 지시문과
//  셸 명령을 흐트러뜨릴 수 있어(압축을 푼 폴더처럼 이름을 남이 정한 경우) 넣지 않는다.
//  역슬래시는 받는다(윈도 경로 구분자) — 명령은 작은따옴표로 감싸 bash·Git Bash·PowerShell 이 글자 그대로 받는다.
//  곡선 따옴표(U+2018~U+201F)도 넣지 않는다 — PowerShell 은 그것도 따옴표로 읽어 작은따옴표 감싸기가 풀린다.
const safeDir = (d) => !!d && /^[^\u0000-\u001f\u007f"'`$\u2018-\u201f]+$/.test(d) && d.length <= MAX_ROOT_LEN;

/** 범위 밖 세션 시작 알림 — 사람에게 한 줄(systemMessage) + AI 에게 안내(additionalContext).
 *  reason·root 는 판정(decideRecordScope) 그대로 — excluded(«어디서나» 방식의 제외 폴더)면 무엇을 빼야 켜지는지(root)를 말한다.
 *  win·nodeExe·lively 는 등록 명령의 꼴을 정한다(workRootAddCommand) — 시험만 바꿔 넣는다. */
export function outsideNotice({ dir = "", reason = "outside", root = "", harness = "claude", plugin = false, win = WIN, nodeExe = process.execPath, lively = livelyDirOf() } = {}) {
  const add = (d = "") => workRootAddCommand({ win, nodeExe, cliPath: join(lively, "lib", "lively.mjs"), dir: d });
  const hint = connectHint(harness, { plugin, addCmd: add() });
  const excluded = reason === "excluded";
  const why = excluded ? "제외 폴더라 꺼져 있습니다" : "작업 폴더가 아니라 꺼져 있습니다";
  const user = plugin ? `[라이블리] ${why} · 여기서 쓰려면 ${hint}하세요` : `[라이블리] ${why} · 여기서 쓰려면 ${hint}`;
  const where = safeDir(dir) ? `이 세션을 연 폴더(\`${dir}\`)는` : "이 세션을 연 폴더는";
  const shellNote = isDirect(add()) ? `(${PS_NOTE} 실행한다. 배치 실행이 막힌 PC 에서도 되도록 \`lively\` 대신 node 로 바로 부르는 꼴이다)` : "";
  //  켠 뒤 이 세션에 무엇이 붙나 — 맥락·기록은 훅이 다음 메시지부터 붙인다(늦은 맥락 주입 — 아래 «세션 중간 연결»). 라이블리 도구는
  //   MCP 프록시가 목록을 다시 받으라고 알려(tools/list_changed) 붙는데, 코덱스는 세션 중 도구 목록 갱신을 아직 지원하지 않는다
  //   (mcp_tool_list_changed — codex-rs features/src/lib.rs @rust-v0.172.0 · @rust-v0.177.4 모두 UnderDevelopment · 기본 꺼짐).
  //   범위 밖으로 시작한 세션은 도구 목록이 비어 있으니(프록시가 0개로 세웠다) 코덱스에선 도구가 새 세션부터다. 클로드 문구는 그대로다.
  const joinsNow = String(harness || "claude").toLowerCase() === "codex"
    ? "이 세션은 맥락·기록이 다음 메시지부터 붙지만 라이블리 도구는 새 세션부터 보인다(코덱스가 세션 중 도구 목록 갱신을 아직 지원하지 않는다 — 도구가 필요하면 사람에게 새 세션을 열라고 안내하라)"
    : "이 세션도 다음 메시지부터 연결된다";
  if (excluded) {
    //  켜려면 품은 제외 폴더(root)를 목록에서 빼야 한다 — 그 아래 전부가 켜지므로 사람이 그걸 알고 고르게 한다.
    const exDir = safeDir(root) ? root : "";
    const run = exDir ? `\`${add(exDir)}\`` : `\`${add()}\``;
    const whereEx = exDir ? `이 컴퓨터의 라이블리 제외 폴더(\`${exDir}\`) 안이라` : "이 컴퓨터의 라이블리 제외 폴더 안이라";
    const how = plugin
      ? `사람이 이 폴더에서 라이블리를 쓰고 싶다고 하면 웹 «내 스킬·훅 ▸ 내 컴퓨터별 연결»에서 그 제외 폴더를 이 컴퓨터에서 끄라고 안내하라 — 다음 세션부터 연결된다.`
      : `사람이 이 폴더에서 라이블리를 쓰고 싶다고 하면 ${hint} 를 안내하거나, 사람의 요청에 따라 셸에서 ${run} 를 실행하라${shellNote} — 그 제외 폴더가 이 컴퓨터의 제외 목록에서 빠져 그 아래 전부가 연결되고, ${joinsNow}. 그 아래 전부가 켜진다는 것을 사람에게 먼저 말하라.`;
    const ai = [
      "## 라이블리 꺼짐 — 제외 폴더 (#5016)",
      `${where} ${whereEx} 라이블리가 꺼져 있다 — 회사 맥락 주입·기록·대화 업로드·라이블리 도구가 이 세션엔 없다.`,
      "다른 곳(예: ~/.codex/AGENTS.md · ~/.config/opencode/AGENTS.md)에 라이블리 블록이 남아 있어도 그 규칙(기록하라 등)은 이 세션에 적용하지 마라.",
      how,
      "사람이 요청하지 않았는데 제외 목록을 바꾸지 마라.",
    ].join("\n");
    return { user, ai };
  }
  const run = safeDir(dir) ? `\`${add(dir)}\`` : `이 폴더에서 \`${add()}\``;
  const how = plugin
    ? `사람이 이 폴더에서 라이블리를 쓰고 싶다고 하면 웹 «내 스킬·훅 ▸ 내 컴퓨터별 연결»에서 이 컴퓨터의 작업 폴더에 등록하라고 안내하라 — 다음 세션부터 연결된다.`
    : `사람이 이 폴더에서 라이블리를 쓰고 싶다고 하면 ${hint} 를 안내하거나, 사람의 요청에 따라 셸에서 ${run} 를 실행하라${shellNote} — 이 폴더가 작업 폴더로 등록되고 ${joinsNow}.`;
  const ai = [
    "## 라이블리 꺼짐 — 작업 폴더 밖 (#5016)",
    `${where} 이 컴퓨터의 라이블리 작업 폴더가 아니어서 라이블리가 꺼져 있다 — 회사 맥락 주입·기록·대화 업로드·라이블리 도구가 이 세션엔 없다.`,
    "다른 곳(예: ~/.codex/AGENTS.md · ~/.config/opencode/AGENTS.md)에 라이블리 블록이 남아 있어도 그 규칙(기록하라 등)은 이 세션에 적용하지 마라.",
    how,
    "사람이 요청하지 않았는데 등록하지 마라.",
  ].join("\n");
  return { user, ai };
}

// ── 범위 안 알림(켜짐) ───────────────────────────────────────────────────────
//  꺼짐 알림의 짝이다(상민님 2026-11-18): 라이블리가 켜진 세션도 시작할 때 «켜져 있다» 와 «끄는 법» 을 한 줄로 보인다 —
//  사람이 «내가 정한 범위 안에서 돈다» 를 매 세션 눈으로 확인하고, 끄는 손잡이를 찾아다니지 않게 한다.
//  기본 스위치는 **이 세션만 끄기**다(상민님 2026-11-18): 스위치를 누른 그 대화만 끄고, 이후 세션까지 기억시키는 건 원하는 사람만 따로
//   고른다(`lively off --remember` — 그 폴더와 그 아래 전부). 세션 id 를 아는 하네스(클로드·코덱스)는 어느 자리에서든 이 스위치를 가리킨다.
//  세션 id 를 모르는 자리(그 밖의 하네스 · 플러그인)는 종전대로 폴더 손잡이를 가리키고, 그 손잡이는 이유마다 다르다(판정 reason 그대로):
//   anywhere · work_root — 목록으로 끈다(/lively-disconnect = `lively work-root remove`). work_root 인데 세션 폴더가 등록 폴더의
//     **아래**면 그 등록 폴더(root)를 빼야 꺼진다(그 아래 전부가 꺼진다 — 사람이 알고 고르게 한다).
//   project · unsynced — 목록으로는 못 끈다(프로젝트 표식은 제외해도 켜지고, 설정 사본이 없으면 목록 자체가 없다) →
//     라이블리 없이 다시 여는 명령(`lively run --incognito`)을 가리킨다. 플러그인만 깐 자리엔 그 명령이 없어 켜짐만 말한다.
//  say — 사람에게 한 줄을 그리지 않는 화면(클로드 데스크톱 앱 Code 탭 — 훅은 돌지만 systemMessage 가 안 보인다, 2026-11-18 화면 실측)에서
//   AI 가 첫 답 끝에 그 한 줄을 대신 말하게 하는 지시문. 붙일지는 부르는 쪽(session-preload)이 화면을 보고 정한다.
//   spawned — 알림 없음(null). 사람이 라이블리로 켜겠다고 고른 세션이고(웹·노드·`lively run`) 폴더 손잡이도 없다.
/** 이 하네스에서 «여기 끄기» 를 부르는 말 — connectHint 의 짝. */
export function disconnectHint(harness = "claude", { plugin = false, removeCmd = workRootRemoveCommand() } = {}) {
  const h = String(harness || "claude").toLowerCase();
  if (plugin) return "웹 «내 스킬·훅 ▸ 내 컴퓨터별 연결»에서 이 폴더를 빼거나 제외";
  if (h === "claude" || h === "codex") return `${modeHint(h)} off`;
  return `\`${removeCmd}\``;
}

/** 이 하네스의 스위치 이름 — 켜기·끄기·읽기전용을 한 손잡이로 다룬다(상민님 2026-11-25): `/lively-mode on | off | readonly [기억]`.
 *  클로드는 슬래시 커맨드, 코덱스는 스킬(`$lively-mode`)이다. 종전 /lively-connect · /lively-disconnect 는 같은 일을 하는 별칭으로 남는다
 *  (이미 나간 안내가 가리킨다) — 알림은 이 손잡이 하나만 가리킨다. */
export function modeHint(harness = "claude") {
  return String(harness || "claude").toLowerCase() === "codex" ? "$lively-mode" : "/lively-mode";
}

/** 범위 안 세션 시작 알림 — 사람에게 한 줄(user) + AI 에게 짧은 안내(ai). 알릴 것이 없으면 null.
 *  ai 는 회사 맥락 **앞**에 붙는다 — 하네스가 긴 훅 출력을 앞 2,000자 미리보기로 자르므로(#4503) 짧게 쓴다. */
export function insideNotice({ dir = "", reason = "", root = "", sid = "", mode = "normal", modeFixed = false, harness = "claude", plugin = false, win = WIN, nodeExe = process.execPath, lively = livelyDirOf() } = {}) {
  if (!["anywhere", "work_root", "project", "unsynced"].includes(reason)) return null;
  const cli = { win, nodeExe, cliPath: join(lively, "lib", "lively.mjs") };
  const remove = (d = "") => workRootRemoveCommand({ ...cli, dir: d });
  const h = String(harness || "claude").toLowerCase();
  const head = "## 라이블리 켜짐 — 이 세션은 연결돼 있다";
  const on = "회사 맥락 주입·기록·대화 업로드·라이블리 도구가 이 세션에서 동작한다.";
  const ask = "사람이 요청하지 않았는데 끄지 마라.";
  const done = (user, lines) => ({ user, ai: lines.join("\n"),
    say: `이 화면은 켜짐 알림을 사람에게 따로 보여 주지 않는다. 사람에게 처음 답할 때 답 맨 끝에 한 줄로 «${user}» 를 덧붙여라 — 이 대화에서 한 번만.` });
  const sameDir = (a, b) => normPath(a) === normPath(b) || (!!real(a) && !!real(b) && normPath(real(a)) === normPath(real(b)));
  //  이 세션만 끄기(기본 스위치) — 세션 id 를 아는 하네스(클로드·코덱스 키트 설치)는 어느 자리에서든 듣는다(프로젝트 폴더 · 홈 · 설정 미수신 포함).
  //   끄는 명령은 세션 id 를 실어 그대로 준다. 셸도 이 세션을 안다(클로드 CLAUDE_CODE_SESSION_ID · 코덱스 CODEX_SESSION_ID — 코덱스는
  //   셸 명령마다 싣는다, kit/cli/lively.mjs shellSession) — 그래도 id 를 실어 주는 것은 한쪽 하네스 셸에서 다른 쪽을 띄워 env 가
  //   둘 다 있는 자리에서도 이 세션을 틀림없이 가리키기 위해서다.
  if (!plugin && (h === "claude" || h === "codex") && SID_RE.test(String(sid || ""))) {
    const hint = disconnectHint(h);
    const off = cliLine(`off --session ${sid}`, cli);
    const where = reason === "project" ? (safeDir(root) ? `이 세션을 연 폴더는 라이블리 프로젝트 폴더(\`${root}\`)라` : "이 세션을 연 폴더는 라이블리 프로젝트 폴더라")
      : reason === "unsynced" ? "이 컴퓨터는 기록 범위 설정을 아직 받지 못해(종전 동작)"
      : reason === "anywhere" ? "이 컴퓨터는 «어디서나» 방식(조직 설정)이라"
      : safeDir(root) ? `이 세션을 연 폴더가 이 컴퓨터의 라이블리 작업 폴더(\`${root}\`) 안이라` : "이 세션을 연 폴더가 이 컴퓨터의 라이블리 작업 폴더 안이라";
    //  지금 모드와 바꾸는 손잡이를 한 줄에 싣는다(상민님 2026-11-25 — 아래 «세션 모드» 절). 손잡이는 /lively-mode 하나다: on · off · readonly.
    //   읽기전용으로 **연** 세션(modeFixed — 띄울 때 env 로 정함)은 여기서 on 으로 못 바꾼다 — 안 듣는 손잡이를 가리키지 않는다.
    const mh = modeHint(h);
    const sw = (verb) => cliLine(`${verb} --session ${sid}`, cli);
    const ps = isDirect(off) ? `(${PS_NOTE})` : "";
    const ask2 = "사람이 요청하지 않았는데 바꾸지 마라.";
    if (mode === "readonly") {
      const roHead = "## 라이블리 읽기전용 — 이 세션은 읽기만 한다";
      const roState = "회사 맥락 주입·읽는 도구는 동작하고, 기록·대화 업로드·쓰는 라이블리 도구는 멈춰 있다. 라이블리 규칙(기록하라 등)을 적용하지 마라.";
      if (modeFixed) return done(`[라이블리] 읽기전용으로 연 세션입니다(기록 안 함) · 끄려면 ${mh} off`, [roHead, `읽기전용으로 연 세션이다 — ${roState}`,
        `여기서 on(일반)으로는 못 바꾼다(새 세션에서 연다). 사람이 끄고 싶다고 하면 ${mh} off 를 안내하거나, 사람의 요청에 따라 셸에서 \`${off}\` 를 실행하라${ps}.`, ask2]);
      return done(`[라이블리] 읽기전용입니다(readonly · 기록 안 함) · 바꾸려면 ${mh} on | off`, [roHead, `사람이 이 세션을 읽기전용으로 바꿔 두었다 — ${roState}`,
        `사람이 바꾸고 싶다고 하면 ${mh} 를 안내하거나, 사람의 요청에 따라 셸에서 실행하라${ps} — 다시 켜기 \`${sw("on")}\`(읽기전용 동안의 대화도 대화 기록에 올라간다는 것을 먼저 말하라) · 끄기 \`${off}\`.`, ask2]);
    }
    return done(`[라이블리] 켜져 있습니다(on) · 바꾸려면 ${mh} off | readonly`, [head, `${where} 라이블리가 켜져 있다 — ${on}`,
      `사람이 연결 상태를 묻거나 바꾸고 싶다고 하면 ${mh} 를 안내하거나, 사람의 요청에 따라 셸에서 실행하라${ps} — 끄기 \`${off}\`(이 세션만: 기록·업로드가 멈추고 라이블리 도구가 막힌다) · 읽기전용 \`${sw("readonly")}\`(읽기만: 기록·업로드가 멈추고 쓰는 도구가 막힌다). 바꾼 뒤로는 라이블리 규칙(기록하라 등)을 적용하지 마라. 이후 세션에도 적용하는 법은 그 명령의 결과가 알려 준다.`,
      ask2]);
  }
  if (reason === "project" || reason === "unsynced") {
    const why = reason === "project"
      ? (safeDir(root) ? `이 세션을 연 폴더는 라이블리 프로젝트 폴더(\`${root}\`)라` : "이 세션을 연 폴더는 라이블리 프로젝트 폴더라")
      : "이 컴퓨터는 기록 범위 설정을 아직 받지 못해(종전 동작)";
    const label = reason === "project" ? "[라이블리] 켜져 있습니다(라이블리 프로젝트 폴더)" : "[라이블리] 켜져 있습니다";
    if (plugin) return done(label, [head, `${why} 라이블리가 켜져 있다 — ${on}`, ask]);
    const run = runIncognitoCommand({ ...cli, harness: h });
    return done(`${label} · 라이블리 없이 열려면 ${isDirect(run) ? `\`${run}\`` : run}`, [head, `${why} 라이블리가 켜져 있다 — ${on}`,
      `이 폴더는 목록으로 끌 수 없다. 사람이 연결 상태를 묻거나 라이블리 없이 일하고 싶다고 하면, 이 세션을 닫고 셸에서 \`${run}\` 로 다시 열라고 안내하라${isDirect(run) ? `(${PS_NOTE})` : ""}.`]);
  }
  const hint = disconnectHint(h, { plugin, removeCmd: remove() });
  const user = plugin ? `[라이블리] 켜져 있습니다 · 여기서 끄려면 ${hint}하세요` : `[라이블리] 켜져 있습니다 · 여기서 끄려면 ${hint}`;
  //  등록 폴더의 아래에서 켠 세션 — 이 폴더만은 못 끈다. 품은 등록 폴더를 빼야 하고 그 아래 전부가 꺼진다.
  //   같은 폴더인지는 실제 경로로도 본다(심링크 · /var ↔ /private/var) — 판정(matchWorkRoot)과 같은 기준이라 같은 자리에 «그 아래 전부» 를 붙이지 않는다.
  //   세션 폴더는 따로 짚는다 — «여기 끄기» 커맨드가 말하는 «세션을 연 폴더» 가 품은 작업 폴더로 읽히지 않게(그 폴더를 빼는 건 사람이 고른 뒤다).
  const parent = reason === "work_root" && safeDir(root) && dir && !sameDir(dir, root) ? root : "";
  const here = safeDir(dir) ? `이 세션을 연 폴더(\`${dir}\`)가` : "이 세션을 연 폴더가";
  const why = reason === "anywhere" ? `이 컴퓨터는 «어디서나» 방식(조직 설정)이고 ${here} 제외 폴더가 아니라서`
    : safeDir(root) && parent ? `${here} 이 컴퓨터의 라이블리 작업 폴더(\`${root}\`) 아래라`
    : `${here} 이 컴퓨터의 라이블리 작업 폴더라`;
  const target = parent || (safeDir(dir) ? dir : "");
  const run = target ? `\`${remove(target)}\`` : `이 폴더에서 \`${remove()}\``;
  const shellNote = isDirect(remove()) ? `(${PS_NOTE})` : "";
  const how = plugin
    ? "사람이 연결 상태를 묻거나 여기서 끄고 싶다고 하면 웹 «내 스킬·훅 ▸ 내 컴퓨터별 연결»에서 이 폴더를 빼거나 제외하라고 안내하라 — 다음 세션부터 꺼진다."
    : `사람이 연결 상태를 묻거나 여기서 끄고 싶다고 하면 ${hint} 를 안내하거나, 사람의 요청에 따라 셸에서 ${run} 를 실행하라${shellNote} — `
      + (parent ? `이 폴더만은 못 끄고 작업 폴더 \`${parent}\` 를 목록에서 빼야 한다 — 그 아래 전부가 꺼진다는 것을 사람에게 먼저 말하고 고르게 하라. ` : "")
      + "끄면 이 세션도 그때부터 기록·업로드·도구가 멈추니 그 뒤로는 라이블리 규칙(기록하라 등)을 적용하지 마라.";
  return done(user, [head, `${why} 라이블리가 켜져 있다 — ${on}`, how, ask]);
}

// ── 이 세션만 끄기 ───────────────────────────────────────────────────────────
//  스위치의 기본이다(상민님 2026-11-18): «여기 끄기» 는 그 대화만 끈다. 표식 파일 하나(~/.lively/session-off/<세션 id>).
//   ⚠ tmp 가 아니라 ~/.lively 아래다 — 표식은 셸의 CLI(`lively off`)가 쓰고 훅이 읽는데, 하네스가 셸 도구에 다른 TMPDIR 을 줄 수 있어
//    (샌드박스 셸) tmp 에 두면 쓴 자리와 읽는 자리가 갈린다. 홈은 둘이 같다(기록 범위 사본 record-scope.json 과 같은 전제).
//  누가 보나 — 세션 id 를 훅 입력으로 받는 쪽 전부(inScopeNow 에 input 을 넘기는 훅: run-custom · work-flag · stop-writeback-gate · 시작 훅).
//   MCP 프록시는 보지 않는다: 프록시는 하네스가 뜰 때의 세션 id 만 env 로 알고 /clear 뒤에도 그 값이 그대로다(클로드 2.1.327 실측 — 훅·셸의
//   CLAUDE_CODE_SESSION_ID 는 새 값으로 바뀌는데 프록시 프로세스는 옛 값). 프록시가 그 값으로 판정하면 새 대화가 켜졌는데 도구만 꺼진 반쪽이 된다.
//   그래서 꺼 둔 세션의 라이블리 도구 호출은 러너(run-custom PreToolUse)가 막는다 — 훅은 언제나 지금 세션 id 를 받는다.
//  /clear 로 새 대화를 열면 세션 id 가 바뀌어 다시 켜진 채로 시작한다(시작 알림이 다시 뜬다). 이어 열기(resume)는 같은 id 라 꺼진 채다.
const OFF_DIR = "session-off";
//  끝난 세션의 표식은 걷는다 — 단 기준은 «세운 때» 가 아니라 **마지막으로 그 세션이 표식을 읽은 때**다(읽을 때 시각을 갱신한다).
//   세운 때로 걷으면 오래 이어 쓰는 세션의 표식이 사라져, 꺼 둔 대화가 경고 없이 다시 올라간다(격리 리뷰 2026-11-18).
const OFF_KEEP_MS = 90 * 24 * 3600 * 1000;   // 석 달 동안 한 번도 안 쓰인 세션
const OFF_TOUCH_MS = 24 * 3600 * 1000;       // 시각 갱신은 하루에 한 번이면 충분하다(훅마다 쓰지 않는다)
const offMarker = (sid, lively) => join(lively, OFF_DIR, String(sid));
/** 훅 입력의 세션 id(클로드·코덱스 session_id · 어댑터 sessionId). 없으면 빈 문자열. */
export const hookSessionId = (input) => (input && typeof input === "object" ? String(input.session_id || input.sessionId || "") : "");
export const isSessionId = (sid) => SID_RE.test(String(sid || ""));
const backfillMarker = (sid, lively) => join(lively, "session-backfill", sid);

// A historic Codex rollout has no Lively launch mode. Only a new, normal session can opt its history in.
export function allowSessionBackfill(sid, lively = livelyDirOf()) {
  if (!isSessionId(sid)) return;
  const file = backfillMarker(sid, lively);
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, "", { flag: "wx", mode: 0o600 });
  } catch { /* Missing confirmation keeps historical uploads off. */ }
}

export function sessionBackfillAllowed(sid, lively = livelyDirOf()) {
  return isSessionId(sid) && existsSync(backfillMarker(sid, lively));
}

export function revokeSessionBackfill(sid, lively = livelyDirOf()) {
  if (!isSessionId(sid)) return;
  try { unlinkSync(backfillMarker(sid, lively)); } catch { /* No confirmation to revoke. */ }
}

export function markSessionOff(sid, lively = livelyDirOf()) {
  if (!isSessionId(sid)) return false;
  try {
    const dir = join(lively, OFF_DIR);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const f of readdirSync(dir)) { try { if (Date.now() - statSync(join(dir, f)).mtimeMs > OFF_KEEP_MS) unlinkSync(join(dir, f)); } catch { /* 경합 */ } }
    writeFileSync(offMarker(sid, lively), new Date().toISOString() + "\n");
    revokeSessionBackfill(sid, lively);
    return true;
  } catch { return false; }
}
export function sessionOff(sid, lively = livelyDirOf()) {
  if (!isSessionId(sid)) return false;
  const f = offMarker(sid, lively);
  try {
    const st = statSync(f);
    if (Date.now() - st.mtimeMs > OFF_TOUCH_MS) { try { const now = new Date(); utimesSync(f, now, now); } catch { /* 읽기 전용 홈 — 판정은 그대로 */ } }
    return true;
  } catch { return false; }
}
export function clearSessionOff(sid, lively = livelyDirOf()) {
  if (!isSessionId(sid)) return false;
  try { unlinkSync(offMarker(sid, lively)); return true; } catch { return false; }
}

/** 꺼 둔 세션이 다시 시작할 때(이어 열기 · 압축 뒤)의 알림 — 사람에게 한 줄 + AI 안내. 다시 켜는 명령은 세션 id 를 실어 그대로 준다. */
export function sessionOffNotice({ sid = "", harness = "claude", win = WIN, nodeExe = process.execPath, lively = livelyDirOf() } = {}) {
  const h = String(harness || "claude").toLowerCase();
  const hint = connectHint(h, { addCmd: cliLine("on", { win, nodeExe, cliPath: join(lively, "lib", "lively.mjs") }) });
  const onCmd = cliLine(`on --session ${isSessionId(sid) ? sid : "<세션 id>"}`, { win, nodeExe, cliPath: join(lively, "lib", "lively.mjs") });
  const mh = modeHint(h);
  const roCmd = cliLine(`readonly --session ${isSessionId(sid) ? sid : "<세션 id>"}`, { win, nodeExe, cliPath: join(lively, "lib", "lively.mjs") });
  const user = h === "claude" || h === "codex" ? `[라이블리] 이 세션은 꺼 두었습니다(off) · 바꾸려면 ${mh} on | readonly` : `[라이블리] 이 세션은 꺼 두었습니다 · 다시 켜려면 ${hint}`;
  return { user, ai: [
    "## 라이블리 꺼짐 — 이 세션만",
    "사람이 이 세션에서 라이블리를 꺼 두었다 — 회사 맥락 주입·기록·대화 업로드가 없고 라이블리 도구 호출은 막힌다.",
    "다른 곳(예: ~/.codex/AGENTS.md)에 라이블리 블록이 남아 있어도 그 규칙(기록하라 등)은 이 세션에 적용하지 마라.",
    `사람이 다시 켜고 싶다고 하면 ${hint} 를 안내하거나, 사람의 요청에 따라 셸에서 \`${onCmd}\` 를 실행하라 — 다시 켜면 꺼 둔 동안의 대화도 대화 기록에 올라간다는 것을 먼저 말하라. 읽기만 하게 하려면 \`${roCmd}\`(기록·업로드 없이 회사 맥락과 읽는 도구만 돌아온다).`,
    "사람이 요청하지 않았는데 켜지 마라.",
  ].join("\n") };
}
/** 꺼 둔 세션에서 라이블리 도구를 부르면 러너가 돌려주는 말. */
export function sessionOffToolText(harness = "claude") {
  return `이 세션은 라이블리를 꺼 두었습니다 — 라이블리 도구를 쓰지 않습니다. 사람이 다시 켜 달라고 하면 ${connectHint(String(harness || "claude").toLowerCase())} 를 안내하세요.`;
}

// ── 세션 모드(세션 안에서 바꾸기) ─────────────────────────────────────────────
//  모드(일반 · 읽기전용 · 인코그니토)는 종전엔 세션을 **띄울 때만** 정했다(`lively run --readonly` · 웹 새 세션 폼 → env LIVELY_MODE →
//  MCP 프록시가 x-lively-mode 로 실어 게이트웨이가 강제). 세션 안에서 바꾸는 길은 «이 세션만 끄기» 와 같은 레일이다(상민님 2026-11-25):
//  셸의 CLI(`lively on | off | readonly --session <id>`)가 표식을 쓰고, 세션 id 를 받는 훅이 읽는다.
//   · 인코그니토 = «이 세션만 끄기» 그 자체다(표식 session-off/<id> — 훅이 멈추고 라이블리 도구가 막힌다). 표식도 손잡이도 따로 두지 않는다
//     (상민님 2026-11-25 «disconnect 상태랑 동일한가»): 세션 안의 손잡이는 /lively-mode 하나이고 상태는 셋이다 — on(일반) · readonly · off(= 종전 끄기).
//     **열 때** 인코그니토(`lively run --incognito`)는 남는다 — 처음부터 아무것도 안 올라가고 게이트웨이가 도구를 0개로 내린다(세션 중 끄기는 끄기 전 대화가 이미 올라가 있다).
//   · 읽기전용 = 표식 session-mode/<id>(내용 `readonly`). 훅은 env 로 연 읽기전용과 똑같이 군다(대화 업로드·친 말 보고·기록 넛지 없음 —
//     러너가 조직 훅에 LIVELY_MODE=readonly 를 실어 준다). 쓰는 라이블리 도구는 러너(run-custom PreToolUse)가 막는다 — 무엇이 «쓰는 도구» 인지는
//     게이트웨이가 정한다(읽기전용 헤더로 받은 tools/list 에 없는 도구 = 막을 도구. 서버의 isReadOnlyBlocked 와 같은 집합).
//  ⚠ 세션 안에서는 **더 닫는 쪽과 되돌리기만** 된다. 읽기전용·인코그니토로 **연** 세션을 일반으로 푸는 것은 안 한다 —
//   env 로 연 모드는 MCP 프록시가 헤더로 싣고(프록시는 하네스가 뜰 때의 세션 id 만 안다 — «이 세션만 끄기» 머리말), 웹·노드가 연 세션은
//   서버가 세션 상태(org_session_state.read_only)로도 닫아 둔다. 그 둘을 표식 하나로 열면 /clear 뒤에 «훅은 읽기전용인데 도구는 쓰는» 반쪽이 난다.
//  /clear 로 새 대화를 열면 세션 id 가 바뀌어 연 때의 모드로 돌아간다(시작 알림이 지금 모드를 다시 말한다). 이어 열기(resume)는 같은 id 라 그대로다.
const MODE_DIR = "session-mode";
const modeMarker = (sid, lively) => join(lively, MODE_DIR, String(sid));
/** 세션을 띄울 때 정한 모드(env) — 인코그니토는 훅을 통째로 끄는 LIVELY_OFF 로도 온다. */
export function envMode(env = process.env) {
  const m = String(env.LIVELY_MODE || "").trim().toLowerCase();
  if (m === "incognito" || env.LIVELY_INCOGNITO === "1" || env.LIVELY_OFF === "1" || env.LIVELY_HOOKS_OFF === "1") return "incognito";
  if (m === "readonly" || env.LIVELY_READONLY === "1") return "readonly";
  return "normal";
}
export function markSessionReadonly(sid, lively = livelyDirOf()) {
  if (!isSessionId(sid)) return false;
  try {
    const dir = join(lively, MODE_DIR);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const f of readdirSync(dir)) { try { if (Date.now() - statSync(join(dir, f)).mtimeMs > OFF_KEEP_MS) unlinkSync(join(dir, f)); } catch { /* 경합 */ } }
    writeFileSync(modeMarker(sid, lively), "readonly\n");
    revokeSessionBackfill(sid, lively);
    return true;
  } catch { return false; }
}
/** 세션 안에서 읽기전용으로 바꿔 둔 세션인가. 표식 정리 기준은 «이 세션만 끄기» 와 같다(마지막으로 읽힌 때 · 석 달). */
export function sessionReadonly(sid, lively = livelyDirOf()) {
  if (!isSessionId(sid)) return false;
  const f = modeMarker(sid, lively);
  try {
    const st = statSync(f);
    //  내용이 모르는 값이어도 닫는 쪽으로 읽는다 — 표식이 있다는 것은 사람이 이 세션을 닫아 두었다는 뜻이다.
    if (Date.now() - st.mtimeMs > OFF_TOUCH_MS) { try { const now = new Date(); utimesSync(f, now, now); } catch { /* 읽기 전용 홈 — 판정은 그대로 */ } }
    return true;
  } catch { return false; }
}
export function clearSessionReadonly(sid, lively = livelyDirOf()) {
  if (!isSessionId(sid)) return false;
  try { unlinkSync(modeMarker(sid, lively)); return true; } catch { return false; }
}
/** 세션 안에서 바꿔 둔 모드(표식) — "incognito"(= 이 세션만 끄기) | "readonly" | ""(바꾼 적 없음). */
export function sessionModeMark(sid, lively = livelyDirOf()) {
  return sessionOff(sid, lively) ? "incognito" : sessionReadonly(sid, lively) ? "readonly" : "";
}
/** 지금 이 세션의 모드 — 띄울 때 정한 것(env)과 세션 안에서 바꾼 것(표식) 중 더 닫힌 쪽. sid 를 안 주면 훅 입력에서 읽는다.
 *  @returns {{ mode: "normal"|"readonly"|"incognito", from: "env"|"mark"|"" }} from — 그 모드를 정한 자리(일반이면 ""). */
export function sessionModeNow({ env = process.env, input = null, sid = "", lively = livelyDirOf(env) } = {}) {
  try {
    const e = envMode(env);
    if (env.LIVELY_MACHINE_HOME && !env.LIVELY_SESSION_ID) lively = machineDir(env);
    if (e === "incognito") return { mode: e, from: "env" };
    const m = sessionModeMark(sid || hookSessionId(input), lively);
    if (m === "incognito") return { mode: m, from: "mark" };
    if (e === "readonly") return { mode: e, from: "env" };
    return m ? { mode: m, from: "mark" } : { mode: "normal", from: "" };
  } catch { return { mode: envMode(env), from: "env" }; }
}
/** 세션 안에서 읽기전용으로 바꾼 세션이 쓰는 라이블리 도구를 부르면 러너가 돌려주는 말. */
export function readonlyToolText(tool = "", harness = "claude") {
  return `이 세션은 읽기전용 모드입니다 — 라이블리에 쓰는 도구${tool ? `(${tool})` : ""}는 막혀 있습니다. 읽는 도구는 그대로 쓸 수 있습니다. 사람이 다시 켜 달라고 하면 ${modeHint(harness)} on 을 안내하세요.`;
}
/** 읽기전용에서 쓸 수 있는 도구 목록을 못 받았을 때(게이트웨이 미도달 · 사본 없음) — 닫는 쪽으로 막고 이유를 말한다. */
export function readonlyUnknownToolText(harness = "claude") {
  return `이 세션은 읽기전용 모드인데, 어느 라이블리 도구가 읽기 전용인지 게이트웨이에서 확인하지 못해 이 호출을 막았습니다. 잠시 뒤 다시 시도하거나, 사람이 원하면 ${modeHint(harness)} on 으로 바꾸세요.`;
}

// ── 세션 중간 연결(늦은 맥락 주입) ───────────────────────────────────────────
//  범위 밖으로 시작한 세션은 시작 훅이 회사 맥락을 안 넣었다. 그 세션에서 폴더를 등록하면 도구는 프록시가 바로 살리지만
//  맥락은 넣을 자리가 없다 — 그래서 시작 훅이 표식을 남기고, 다음 지시 때 run-custom 이 그 표식을 보고 한 번 넣는다.
//  ⚠ 세션 id 를 시작 훅 입력에서 받는 하네스(클로드·코덱스)만 된다 — 어댑터 하네스는 시작 훅을 빈 입력으로 불러 id 가 없다(다음 세션부터).
export const hookFlagDir = () => join(tmpdir(), "lively-hooks");   // work-flag·stop-writeback-gate 와 같은 per-user tmp
const lateMarker = (sid, flagDir) => join(flagDir, `${sid}.scope-out`);
export function markStartedOutside(sid, flagDir = hookFlagDir()) {
  if (!SID_RE.test(String(sid || ""))) return false;
  try { mkdirSync(flagDir, { recursive: true, mode: 0o700 }); writeFileSync(lateMarker(sid, flagDir), new Date().toISOString() + "\n"); return true; }
  catch { return false; }
}
export function startedOutside(sid, flagDir = hookFlagDir()) {
  return SID_RE.test(String(sid || "")) && existsSync(lateMarker(sid, flagDir));
}
export function clearStartedOutside(sid, flagDir = hookFlagDir()) {
  if (!SID_RE.test(String(sid || ""))) return;
  try { unlinkSync(lateMarker(sid, flagDir)); } catch { /* 없음 */ }
}

// 한 사용자의 PC에만 두는 연결 목록. 첫 설치의 파일 위치와 실행 중인 세션은 그대로 둔다.
// 저장소의 project.json, 마지막으로 연 앱 화면, 목록 순서는 연결 선택에 관여하지 않는다.
export const machineDir = (env = process.env) => join(env.LIVELY_MACHINE_HOME || env.LIVELY_HOME || homedir(), ".lively");
const registryPath = (root) => join(root, "workspace-links", "index.json");
const localRead = (file) => {
  try { return readFileSync(file, "utf8").trim(); }
  catch (e) { if (e.code === "ENOENT") return ""; throw e; }
};
const localSave = (file, value) => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + "." + randomUUID();
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
  renameRetrying(tmp, file);
};
export function linkDir(root, id) {
  if (!/^[a-f0-9]{24}$/.test(id)) throw new Error("잘못된 워크스페이스 식별자입니다.");
  return join(root, "workspace-links", id, ".lively");
}
export function workspaceLinks(root = machineDir()) {
  const file = registryPath(root);
  if (!existsSync(file)) return null;
  const data = JSON.parse(localRead(file));
  if (!Array.isArray(data.links) || data.links.filter(x => x.original).length > 1 || !data.account)
    throw new Error("워크스페이스 목록을 읽을 수 없습니다.");
  return data.links.map(({ id, name, gateway, original, active }) => {
    const dir = linkDir(root, id);
    const slug = new URL(gateway).hostname.split(".")[0];
    return { id, name: name || slug, gateway, slug, original: !!original, active: active === true,
      account: data.account, lively: original ? root : dir };
  });
}
export function saveWorkspaceLinks(root, account, links) {
  localSave(registryPath(root), { account, links: links.map(({ id, name, gateway, original, active }) =>
    ({ id, name, gateway, original, active })) });
}

const choiceFile = (root, kind, key) => join(root, "workspace-links", kind,
  createHash("sha256").update(key).digest("hex") + ".json");
const folderKey = (dir) => normPath(real(dir) || resolve(dir));
const folderChoice = (root, account, dir) => choiceFile(root, "folders", account + "\n" + dir);
export function rememberWorkspace(root, dir, id) {
  if (!isAbsolute(dir)) throw new Error("기억할 폴더를 선택해 주세요.");
  const account = workspaceLinks(root)?.[0]?.account;
  if (!account) throw new Error("먼저 워크스페이스를 연결해 주세요.");
  const file = folderChoice(root, account, folderKey(dir));
  if (id) localSave(file, { id });
  else if (existsSync(file)) unlinkSync(file);
}
function remembered(root, account, dir) {
  if (!dir) return "";
  for (let p = folderKey(dir); ; p = dirname(p)) {
    const file = folderChoice(root, account, p);
    if (existsSync(file)) {
      const { id } = JSON.parse(localRead(file));
      if (!id) throw new Error("폴더 선택을 확인할 수 없습니다.");
      return id;
    }
    if (dirname(p) === p) return "";
  }
}
export function workspaceByName(links, query) {
  const q = String(query || "").trim().toLowerCase();
  const matches = links.filter(x => x.active && [x.name, x.slug, x.gateway, x.id].some(k => k.toLowerCase() === q));
  return matches.length === 1 ? matches[0] : null;
}
function allowedHere(link, dir, home) {
  const settings = effectiveSettings(link.lively);
  if (!settings || settings.corrupt) return null;
  if (!dir) return false;
  const roots = settings.scope === "anywhere" ? settings.exclude_roots : settings.work_roots;
  const paths = roots.map(p => expandHome(p, home)).filter(isAbsolute);
  const hit = paths.some(p => underRoot(folderKey(dir), folderKey(p)));
  return settings.scope === "anywhere" ? !hit : hit;
}

function localSid(env, harness = "") {
  const codex = env.CODEX_THREAD_ID || env.CODEX_SESSION_ID;
  const claude = env.CLAUDE_CODE_SESSION_ID || env.CLAUDE_SESSION_ID;
  return ((harness || env.LIVELY_HARNESS) === "codex" ? codex || claude : claude || codex) || "";
}

// 단일 연결 시절 이미 이 키트가 확인한 세션만 이관한다. 경로만으로 옛 대화의 소속을 추측하지 않는다.
function launchedProject(env, lively, dir) {
  return env.LIVELY_RUN === "1" && /^\d+$/.test(env.LIVELY_RUN_PROJECT || "") &&
    folderKey(dir) === folderKey(join(dirname(lively), "lively", "projects", env.LIVELY_RUN_PROJECT));
}
export function noteSingleSession(root, sid, dir, gateway, reason, env = process.env) {
  if (!gateway || !isSessionId(sid) || workspaceLinks(root)) return;
  const file = choiceFile(root, "sessions", sid);
  if (!existsSync(file)) localSave(file, { gateway, dir: folderKey(dir), project: reason === "project" || (reason === "spawned" && launchedProject(env, root, dir)) });
}
// null = 기존 단일 설치. 그 밖에는 실패도 명시적 꺼짐이다. 처음 정한 대상은 세션 ID별로
// 한 번만 저장한다. 미선택으로 시작한 대화를 나중에 다른 곳에 소급해서 올리지 않는다.
export function workspaceRoute({ env = process.env, input = null, harness = "", cwd = process.cwd(),
  root = machineDir(env), dir = sessionDirOf({ env, input, cwd, harness }),
  sid = hookSessionId(input) || localSid(env, harness),
  requested = env.LIVELY_WORKSPACE || "", start = false, preview = false, plan = false } = {}) {
  const off = (reason, choices = [], link = null) => ({ inScope: false, reason, choices, link, dir });
  try {
    const links = workspaceLinks(root);
    if (!links) return null;
    const active = links.filter(l => l.active);
    const ready = l => l && l.active && localRead(join(l.lively, "gateway-url")).replace(/\/+$/, "") === l.gateway
      && !!localRead(join(l.lively, "token"));
    const on = l => ready(l) ? { inScope: true, reason: "workspace", link: l, dir, choices: [] } : off("unavailable", [], l);
    if (env.LIVELY_SESSION_ID) {
      const l = env.LIVELY_LINK_KEY ? links.find(x => x.id === env.LIVELY_LINK_KEY) : links.find(x => x.original);
      if (!l || (env.LIVELY_GATEWAY_URL && env.LIVELY_GATEWAY_URL.replace(/\/+$/, "") !== l.gateway)) return off("unavailable");
      return on(l);
    }
    const file = isSessionId(sid) ? choiceFile(root, "sessions", String(sid)) : "";
    if (file && !plan && !start && !preview && existsSync(file + ".pending")) return off("checking");
    if (file && existsSync(file)) {
      const saved = JSON.parse(localRead(file));
      if (saved.gateway && !saved.id) {
        const original = links.find(l => l.original && l.gateway === saved.gateway);
        if (!original) return off("unavailable");
        saved.id = original.id;
      }
      if (saved.id) {
        const link = links.find(l => l.id === saved.id);
        if (requested && workspaceByName(active, requested)?.id !== saved.id) return off("fixed", [], link);
        if (!ready(link)) return off("unavailable", [], link);
        if (plan) return { sync: [link], file };
        if (saved.dir && !saved.project && !allowedHere(link, saved.dir, dirname(root))) return off("unavailable", [], link);
        return on(link);
      }
      if (!preview) return off("unselected", active);
    }
    if (!file && !preview) return off("unknown_session", active);
    if (file && !start && !preview) return off("unselected", active);
    const pin = requested ? "" : remembered(root, links[0]?.account, dir);
    if (pin === "off") return off("folder_off");
    const selected = requested ? workspaceByName(active, requested) : pin ? links.find(l => l.id === pin) : null;
    // 시작 시에만 확인한다. 명시한 곳이 없으면 모든 연결의 최신 허용 범위가 필요하다.
    if (plan) {
      const sync = requested || pin ? [selected] : active;
      return sync.length && sync.every(ready) ? { sync, file } : off("unavailable", active, selected);
    }
    // work.mjs가 이 연결의 전용 프로젝트 폴더에서 실제로 실행한 세션만 인정한다.
    const project = !!(selected && requested === selected.id && launchedProject(env, selected.lively, dir));
    const permissions = active.map(l => ({ l, allowed: allowedHere(l, dir, dirname(root)) }));
    const choices = permissions.filter(p => p.allowed).map(p => p.l);
    let result;
    if (requested || pin) {
      result = selected && (project || choices.includes(selected)) ? on(selected) : off("unavailable", choices, selected);
    } else if (permissions.some(p => p.allowed === null)) result = off("unknown_settings", choices);
    else if (choices.length === 1) result = on(choices[0]);
    else result = off(choices.length ? "ambiguous" : "outside", choices);
    if (start && file && !preview) {
      if (input?.source === "resume" || input?.source === "compact") result = off("unselected", choices);
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      try { writeFileSync(file, JSON.stringify({ id: result.inScope ? result.link.id : null, dir: folderKey(dir), project }), { mode: 0o600, flag: "wx" }); }
      catch (e) {
        if (e.code !== "EEXIST") throw e;
        return workspaceRoute({ env, input, root, dir, sid, requested, start: true });
      }
    }
    return result;
  } catch { return off("unknown_settings"); }
}
// 후보가 여럿이면 경로·세션 정보가 없는 설정 조회만 병렬로 보낸다.
// 확인이 끝나기 전에는 같은 세션의 도구도 사용할 수 없다. 웹 세션은 시작한 서버가 이미 정해져 있다.
export async function prepareWorkspace({ send, ...options }) {
  const plan = workspaceRoute({ ...options, plan: true });
  if (!plan?.sync) return plan;
  const { file, sync } = plan;
  const pending = options.start && file ? file + ".pending" : "";
  const failed = { inScope: false, reason: "unknown_settings", choices: [] };
  try {
    if (pending) localSave(pending, {});
    const results = await Promise.all(sync.map(async link => {
      const token = localRead(join(link.lively, "token"));
      return syncScopeSettings({ lively: link.lively, token, gw: link.gateway, send, pullOnly: true });
    }));
    const now = workspaceRoute({ ...options, plan: true });
    if (!results.every(r => r.ok) || !now?.sync || now.sync.length !== sync.length ||
        !now.sync.every((link, i) => link.gateway === sync[i].gateway && link.id === sync[i].id)) {
      if (pending && !existsSync(file)) localSave(file, { id: null });
      return failed;
    }
    const result = workspaceRoute(options);
    if (pending && existsSync(pending)) unlinkSync(pending);
    return result || failed;
  } catch { return failed; }
}

export function workspaceNotice(route, harness, mode = "normal") {
  const hint = modeHint(harness);
  const name = route.link?.name;
  if (route.inScope && mode !== "incognito")
    return "[라이블리] " + (mode === "readonly" ? "읽기전용 · «" + name + "» · 기록하지 않음" : "켜짐 · «" + name + "»에 기록") + " · " + hint;
  const labels = route.choices.map(l => "«" + l.name + "»").join("·");
  const message = route.reason === "folder_off" ? "이 폴더에서 기록하지 않음" : name ? "«" + name + "»" : route.reason === "unknown_settings" ? "연결 설정을 확인해 주세요"
    : labels ? labels + " 중 선택" : "작업 폴더 설정을 확인해 주세요";
  return "[라이블리] 꺼짐 · " + message + " · " + hint + " on";
}


// 공통 파일과 세션 환경에서 주소와 자격을 각각 따로 고르지 않는다.
export function workspaceCreds(route, kind, env = process.env) {
  if (!route?.inScope) return { gw: "", token: "" };
  const { lively, gateway } = route.link;
  const sid = env.LIVELY_SESSION_ID;
  let token = "";
  if (sid) {
    if (!isSessionId(sid)) return { gw: "", token: "" };
    const file = join(lively, "session-tokens", sid + ".json");
    const fresh = JSON.parse(localRead(file) || "{}");
    token = fresh[kind] || (kind === "mcp" ? env.LIVELY_MCP_TOKEN : env.LIVELY_TOKEN);
  } else token = localRead(join(lively, "token"));
  return { gw: gateway, token: typeof token === "string" ? token.trim() : "" };
}
