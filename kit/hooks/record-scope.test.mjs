#!/usr/bin/env node
// 기록 범위(#5016) — 사양 엣지 표(행마다 단언 하나) · 실행: node kit/hooks/record-scope.test.mjs (exit 0=통과)
//  사양: «작업 폴더에서만» 인 컴퓨터에서 작업 폴더 밖에서 켠 AI 세션엔 라이블리가 아무것도 하지 않는다(인코그니토와 같다).
//  «어디서나» 면 제외 폴더 안에서 켠 세션만 그렇다. 방식은 조직이 정하고(서버 사본의 scope), 이 컴퓨터는 목록만 바꾼다.
//  작업 폴더 = 라이블리가 띄운 세션 · 라이블리 프로젝트 표식(.lively/project.json) 아래 · 등록한 폴더 아래.
//  설정 정본은 서버(컴퓨터별), 판정은 로컬 사본으로. 사본이 아직 없으면 종전 동작(어디서나).
//  단언은 문구가 아니라 부작용으로 — 사본 파일 · 가짜 게이트웨이 요청 로그 · 출력 JSON 칸 · 표식 파일.
//  네트워크 없음(가짜 send · 127.0.0.1 가짜 게이트웨이) · 실 홈 무접촉(sandboxEnv).
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, symlinkSync, utimesSync, statSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import * as rs from "./record-scope.mjs";
import { sandboxEnv } from "../testlib/os-sandbox.mjs";

let pass = 0, fail = 0;
const check = (n, cond, why = "") => { if (cond) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n}${why ? " — " + why : ""}`); } };
const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "..", "cli");
const WIN = process.platform === "win32";

// 샌드박스 — 홈(그 아래 .lively)과 작업 폴더들.
function sandbox() {
  const root = mkdtempSync(join(tmpdir(), "rscope-"));
  const home = join(root, "home");
  const lively = join(home, ".lively");
  const tmp = join(root, "tmp");
  mkdirSync(lively, { recursive: true }); mkdirSync(tmp, { recursive: true });
  return { root, home, lively, tmp, mk: (...p) => { const d = join(root, ...p); mkdirSync(d, { recursive: true }); return d; } };
}
const setScope = (lively, scope, roots = [], pending, more = {}) => rs.writeScopeFile(lively, { scope, work_roots: roots, updated_at: "t", synced_at: "t", pending, ...more });
const decide = (sb, dir, env = {}) => rs.decideRecordScope({ env, dir, lively: sb.lively });
// 자식 프로세스 env — 신원 env 를 비우고(sandboxEnv) 홈·tmp 를 샌드박스로. 세션 폴더는 CLAUDE_PROJECT_DIR 로 준다.
//  ⚠ sandboxEnv 는 호스트 효과를 deny 로 둔다 — 그대로면 훅의 네트워크가 통째로 막혀 «범위 밖이라 요청 0» 이 무의미하게
//   통과한다(첫 실행에서 대조군 H8 이 잡았다). sandbox 모드는 루프백 스텁만 허용한다(다른 훅 테스트와 같은 규약).
const childEnv = (sb, dir, extra = {}) => ({ ...process.env, ...sandboxEnv({ home: sb.home, tmp: sb.tmp }), LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox",
  LIVELY_HOME: sb.home, CLAUDE_PROJECT_DIR: dir, LIVELY_SESSION_DIR: "", LIVELY_HARNESS: "", LIVELY_WORK_ROOTS: "", ...extra });
//  셸이 싣는 세션 id(kit/cli/lively.mjs shellSession) — CLI 를 띄우는 시험은 이 칸들을 비운다. 코덱스·클로드 안에서 시험을 돌리면
//   그 세션의 값이 상속돼 «세션을 모르면 …» 행이 그 자리에서만 다른 갈래를 탄다(CLAUDE_CODE_SESSION_ID 는 행마다 비워 왔다).
const NO_SHELL_SESSION = { CODEX_SESSION_ID: "", CODEX_THREAD_ID: "" };

// ══ 판정 표 ═════════════════════════════════════════════════════════════════
{
  const sb = sandbox(); const out = sb.mk("personal", "diary");
  setScope(sb.lively, "work_folders");
  check("R1 라이블리가 띄운 세션은 작업 폴더 밖이어도 켬", decide(sb, out, { LIVELY_SESSION_ID: "box-1" }).inScope);
  check("R1b `lively run` 으로 띄운 세션(LIVELY_RUN=1)도 작업 폴더 밖이어도 켬", decide(sb, out, { LIVELY_RUN: "1" }).inScope);
  check("R1c LIVELY_RUN 이 1 이 아니면 해당하지 않는다(끔)", !decide(sb, out, { LIVELY_RUN: "0" }).inScope && !decide(sb, out, { LIVELY_RUN: "" }).inScope);
}
{
  const sb = sandbox(); const out = sb.mk("anywhere-dir");
  check("R2 설정 사본이 없으면 종전 동작(켬)", decide(sb, out).inScope);
  //  깨진 사본은 «한 번 받은 적이 있다» 는 뜻 — 닫는 쪽(작업 폴더에서만)으로 보고 다음 세션 시작이 서버 값으로 덮는다.
  writeFileSync(join(sb.lively, rs.SETTINGS_FILE), "{ 깨진 json");
  check("R2b-1 사본이 깨졌으면 «작업 폴더에서만» 으로 본다(끔)", !decide(sb, out).inScope);
  writeFileSync(join(sb.lively, rs.SETTINGS_FILE), JSON.stringify({ scope: "everywhere", work_roots: [] }));
  check("R2b-2 모르는 scope 값도 «작업 폴더에서만»(끔)", !decide(sb, out).inScope);
  const proj = sb.mk("anywhere-dir", "p"); mkdirSync(join(proj, ".lively"), { recursive: true }); writeFileSync(join(proj, ".lively", "project.json"), JSON.stringify({ project_id: 7 }));
  check("R2b-3 깨진 사본이어도 라이블리 프로젝트 폴더는 켬", decide(sb, proj).inScope);
}
{
  const sb = sandbox(); const out = sb.mk("x");
  setScope(sb.lively, "anywhere");
  check("R3 «어디서나» 면 켬", decide(sb, out).inScope);
}
{
  const sb = sandbox(); const proj = sb.mk("lively", "projects", "42"); const deep = sb.mk("lively", "projects", "42", "docs", "a");
  mkdirSync(join(proj, ".lively"), { recursive: true }); writeFileSync(join(proj, ".lively", "project.json"), JSON.stringify({ project_id: 42 }));
  setScope(sb.lively, "work_folders");
  check("R4 위 폴더에 라이블리 프로젝트 표식이 있으면 켬", decide(sb, deep).inScope);
  const bare = sb.mk("bare", "x"); mkdirSync(join(sb.root, "bare", ".lively"), { recursive: true }); writeFileSync(join(sb.root, "bare", ".lively", "project.json"), "{}");
  check("R4b project_id 없는 표식은 표식이 아니다(끔 — repo-worktree-core 와 같은 계약)", !decide(sb, bare).inScope);
}
{
  const sb = sandbox(); writeFileSync(join(sb.lively, "project.json"), JSON.stringify({ project_id: 1 }));   // 홈/.lively/project.json — 키트 자리
  const inHome = join(sb.home, "notes"); mkdirSync(inHome, { recursive: true });
  setScope(sb.lively, "work_folders");
  check("R5 홈의 .lively(키트 자리)는 프로젝트 표식으로 안 본다(끔)", !decide(sb, inHome).inScope);
}
{
  const sb = sandbox(); const root = sb.mk("work", "alphacut"); const sub = sb.mk("work", "alphacut", "api", "src");
  setScope(sb.lively, "work_folders", [root]);
  check("R6a 등록 폴더 그 자체는 켬", decide(sb, root).inScope);
  check("R6b 등록 폴더 아래는 켬", decide(sb, sub).inScope);
  setScope(sb.lively, "work_folders", [root + "/"]);
  check("R6c 끝 구분자가 붙은 등록도 같은 폴더(켬)", decide(sb, sub).inScope);
}
{
  const sb = sandbox(); const alpha = sb.mk("a", "alpha"); const sibling = sb.mk("a", "alphacut");
  setScope(sb.lively, "work_folders", [alpha]);
  check("R7 이름 앞부분만 같은 옆 폴더는 끔", !decide(sb, sibling).inScope);
}
{
  const sb = sandbox(); const x = join(sb.home, "x", "deep"); mkdirSync(x, { recursive: true });
  setScope(sb.lively, "work_folders", ["~/x"]);
  check("R8 `~/x` 등록은 그 컴퓨터 홈 아래 x 로 편다(켬)", decide(sb, x).inScope);
}
{
  const sb = sandbox(); const a = sb.mk("legacy"); const b = sb.mk("from-env");
  writeFileSync(join(sb.lively, "work-roots"), `# 헤더\n\n${a}\n`);
  setScope(sb.lively, "work_folders");
  check("R9a ~/.lively/work-roots 파일 줄도 작업 폴더(켬)", decide(sb, a).inScope);
  check("R9b env LIVELY_WORK_ROOTS 도 작업 폴더(켬)", decide(sb, b, { LIVELY_WORK_ROOTS: b }).inScope);
  check("R9c env 가 없으면 그 폴더는 끔", !decide(sb, b).inScope);
}
{
  const sb = sandbox(); const added = sb.mk("added"); const removed = sb.mk("removed");
  setScope(sb.lively, "work_folders", [removed], { add: [added], remove: [removed] });
  check("R10a 아직 못 올린 추가는 판정에 바로 반영(켬)", decide(sb, added).inScope);
  check("R10b 아직 못 올린 삭제는 판정에 바로 반영(끔)", !decide(sb, removed).inScope);
}
if (!WIN) {
  const sb = sandbox(); const realRoot = sb.mk("real", "work"); const link = join(sb.root, "link-work");
  symlinkSync(realRoot, link);
  setScope(sb.lively, "work_folders", [realRoot]);
  check("R11 등록 폴더를 가리키는 심링크로 연 세션도 켬", decide(sb, link).inScope);
}
{
  const sb = sandbox(); const out = sb.mk("elsewhere");
  setScope(sb.lively, "work_folders", [sb.mk("work")]);
  check("R12 아무 데도 안 걸리면 끔", !decide(sb, out).inScope);
  check("R13 세션 폴더를 모르면(빈 값) 끔", !decide(sb, "").inScope);
}
{
  //  상대경로 줄은 판정하는 쪽의 cwd 에 묶여 뜻이 흔들린다 — 버린다(cwd 가 그 이름의 폴더 바로 위여도 안 켜진다).
  const sb = sandbox(); const parent = sb.mk("rel"); const target = sb.mk("rel", "work");
  setScope(sb.lively, "work_folders", ["work", ".", ".."]);
  const prev = process.cwd(); process.chdir(parent);
  try { check("R14 상대경로로 적힌 작업 폴더는 버린다(끔)", !decide(sb, target).inScope); }
  finally { process.chdir(prev); }
}

// ══ «어디서나» 방식 — 제외 목록 ═══════════════════════════════════════════════
{
  const sb = sandbox(); const ex = sb.mk("personal"); const deep = sb.mk("personal", "diary", "2026"); const other = sb.mk("company", "repo");
  const sib = sb.mk("personal-notes");
  setScope(sb.lively, "anywhere", [], null, { exclude_roots: [ex] });
  const d = decide(sb, deep);
  check("X1 제외 폴더 아래는 끔 — 이유 excluded · 품은 제외 폴더", !d.inScope && d.reason === "excluded" && d.root === ex, JSON.stringify(d));
  check("X2 제외 폴더 그 자체도 끔", !decide(sb, ex).inScope);
  check("X3 제외 목록에 없는 폴더는 켬(이유 anywhere)", decide(sb, other).inScope && decide(sb, other).reason === "anywhere");
  check("X4 이름 앞부분만 같은 옆 폴더는 켬", decide(sb, sib).inScope);
  const proj = sb.mk("personal", "lp"); mkdirSync(join(proj, ".lively"), { recursive: true }); writeFileSync(join(proj, ".lively", "project.json"), JSON.stringify({ project_id: 9 }));
  const pd = decide(sb, join(proj));
  check("X5 제외 폴더 안이어도 라이블리 프로젝트 폴더는 켬", pd.inScope && pd.reason === "project", JSON.stringify(pd));
  check("X6 라이블리가 띄운 세션은 제외 폴더 안이어도 켬", decide(sb, deep, { LIVELY_SESSION_ID: "box-1" }).inScope);
  check("X7 «어디서나» 에선 허용 목록을 판정에 안 쓴다(제외 폴더 안의 작업 폴더도 끔)", (() => {
    setScope(sb.lively, "anywhere", [deep], null, { exclude_roots: [ex] }); return !decide(sb, deep).inScope; })());
  check("X8 «작업 폴더에서만» 에선 제외 목록을 판정에 안 쓴다(목록 밖은 끔 · 목록 안은 켬)", (() => {
    setScope(sb.lively, "work_folders", [other], null, { exclude_roots: [other] }); return decide(sb, other).inScope && !decide(sb, deep).inScope; })());
}
{
  const sb = sandbox(); const a = sb.mk("a"); const b = sb.mk("b");
  setScope(sb.lively, "anywhere", [], { exclude_add: [a], exclude_remove: [b] }, { exclude_roots: [b] });
  check("X9 아직 못 올린 제외 추가·제외 빼기는 판정에 바로 반영", !decide(sb, a).inScope && decide(sb, b).inScope);
  const x = join(sb.home, "secret", "in"); mkdirSync(x, { recursive: true });
  setScope(sb.lively, "anywhere", [], null, { exclude_roots: ["~/secret"] });
  check("X10 `~/secret` 제외는 그 컴퓨터 홈 아래 secret 로 편다(끔)", !decide(sb, x).inScope);
}
{
  //  조직 작업 폴더는 설치 때 ~/.lively/work-roots 파일로도 깔린다 — 이 컴퓨터에서 끈 조직 줄은 그 파일에 남아 있어도 안 켠다.
  const sb = sandbox(); const company = join(sb.home, "company"); mkdirSync(company, { recursive: true });
  writeFileSync(join(sb.lively, "work-roots"), "# 헤더\n~/company\n");
  setScope(sb.lively, "work_folders", [], null, { off_roots: ["~/company"], org: { work_roots: ["~/company"], exclude_roots: [] } });
  check("O1 이 컴퓨터에서 끈 조직 줄은 work-roots 파일에 있어도 끔", !decide(sb, company).inScope);
  setScope(sb.lively, "work_folders", [], { add: ["~/company"] }, { off_roots: ["~/company"], org: { work_roots: ["~/company"], exclude_roots: [] } });
  check("O2 끈 조직 줄을 다시 켜는 못 올린 변경은 바로 반영(켬)", decide(sb, company).inScope);
  setScope(sb.lively, "work_folders", [], { remove: ["~/company"] });
  check("O3 못 올린 빼기도 work-roots 파일 줄을 끈다", !decide(sb, company).inScope);
}

// ══ 세션 폴더 우선순위 ═══════════════════════════════════════════════════════
{
  const env = { CLAUDE_PROJECT_DIR: "/c", CURSOR_PROJECT_DIR: "/u" };
  check("S1 어댑터가 실은 LIVELY_SESSION_DIR 가 먼저", rs.sessionDirOf({ env: { ...env, LIVELY_SESSION_DIR: "/s" }, input: { cwd: "/i" }, cwd: "/p" }) === "/s");
  check("S2 클로드는 시작 폴더(CLAUDE_PROJECT_DIR)가 훅 입력 cwd 보다 먼저", rs.sessionDirOf({ env, input: { cwd: "/i" }, cwd: "/p" }) === "/c");
  check("S3 코덱스는 부모 클로드의 CLAUDE_PROJECT_DIR 를 안 본다", rs.sessionDirOf({ env, input: { cwd: "/i" }, cwd: "/p", harness: "codex" }) === "/i");
  check("S4 커서는 입력 cwd 가 없으면 CURSOR_PROJECT_DIR", rs.sessionDirOf({ env, input: {}, cwd: "/p", harness: "cursor" }) === "/u");
  check("S5 아무것도 없으면 프로세스 cwd", rs.sessionDirOf({ env: {}, input: null, cwd: "/p", harness: "codex" }) === "/p");
}

// ══ 사본 쓰기 — 윈도우 rename 이 «남이 잠깐 열고 있음» 으로 실패하면 짧게 다시 한다 ══════════════════
//  실측(2026-12-12 CI windows run 49023346345): 아래 P2 의 setScope 가 100ms 감시로 사본을 읽던 프록시와 겹쳐 EPERM 으로 시험이 죽었다.
//  윈도우를 이 기계에서 못 띄우므로 rename 자리를 바꿔 끼워 잰다(renameRetrying 의 rename · win · sleep).
{
  const failing = (codes) => { const seen = []; return { seen, rename: () => { seen.push("try"); const c = codes.shift(); if (c) { const e = new Error(c); e.code = c; throw e; } } }; };
  const slept = [];
  const a = failing(["EPERM", "EBUSY", "EACCES"]);
  let threw = null; try { rs.renameRetrying("x", "y", { rename: a.rename, win: true, sleep: (ms) => slept.push(ms) }); } catch (e) { threw = e; }
  check("W1 윈도우: EPERM · EBUSY · EACCES 가 잠깐 나면 다시 해서 성공한다(네 번째에 성공 · 10·20·40ms 쉼)", !threw && a.seen.length === 4 && slept.join() === "10,20,40", JSON.stringify({ threw: threw?.code, tries: a.seen.length, slept }));
  const b = failing(Array(20).fill("EPERM"));
  threw = null; try { rs.renameRetrying("x", "y", { rename: b.rename, win: true, sleep: () => {} }); } catch (e) { threw = e; }
  check("W2 윈도우: 끝내 안 풀리면 정해진 횟수 뒤에 그 오류를 던진다(무한히 안 기다린다)", threw?.code === "EPERM" && b.seen.length === rs.RENAME_RETRY_MS.length + 1, JSON.stringify({ threw: threw?.code, tries: b.seen.length }));
  const c = failing(["EPERM"]);
  threw = null; try { rs.renameRetrying("x", "y", { rename: c.rename, win: false, sleep: () => {} }); } catch (e) { threw = e; }
  check("W3 윈도우 밖: 다시 하지 않는다(POSIX 의 EACCES·EPERM 은 권한 문제라 기다려도 안 풀린다)", threw?.code === "EPERM" && c.seen.length === 1, JSON.stringify({ threw: threw?.code, tries: c.seen.length }));
  const d = failing(["ENOENT"]);
  threw = null; try { rs.renameRetrying("x", "y", { rename: d.rename, win: true, sleep: () => {} }); } catch (e) { threw = e; }
  check("W4 윈도우: 잠깐의 잠김이 아닌 오류(ENOENT)는 바로 던진다", threw?.code === "ENOENT" && d.seen.length === 1, JSON.stringify({ threw: threw?.code, tries: d.seen.length }));
  //  끝내 못 바꾸면 임시 파일을 치운다 — 이름이 매번 달라(pid · 시각) 남기면 아무도 안 치운다. 대상 자리를 비지 않은 폴더로 막아 rename 을 실패시킨다.
  const sb = sandbox();
  mkdirSync(join(sb.lively, rs.SETTINGS_FILE, "blocker"), { recursive: true });
  threw = null; try { setScope(sb.lively, "work_folders"); } catch (e) { threw = e; }
  const left = readdirSync(sb.lively).filter((n) => n.endsWith(".tmp"));
  check("W5 사본을 끝내 못 바꾸면 던지고 임시 파일은 남기지 않는다", !!threw && left.length === 0, JSON.stringify({ threw: threw?.code, left }));
}

// ══ 설정 사본 · 서버 맞추기(가짜 send) ═══════════════════════════════════════
function fakeServer(state) {
  const calls = [];
  const send = async (url, opts) => {
    calls.push({ url, method: opts.method || "GET", headers: opts.headers, body: opts.body ? JSON.parse(opts.body) : null });
    if (state.down) throw new Error("ECONNREFUSED");
    if (state.status && state.status !== 200) return { ok: false, status: state.status, json: async () => ({}) };
    if ((opts.method || "GET") === "POST") {
      const b = JSON.parse(opts.body);
      const apply = (list, add = [], remove = []) => { let r = [...list]; for (const a of add) if (!r.includes(a)) r.push(a); return r.filter((x) => !remove.includes(x)); };
      //  진짜 서버처럼 scope 는 버린다 — 방식은 조직 값이다.
      state.pref = { scope: state.pref.scope, work_roots: apply(state.pref.work_roots, b.add, b.remove),
        exclude_roots: apply(state.pref.exclude_roots || [], b.exclude_add, b.exclude_remove), updated_at: "srv" };
      return { ok: true, status: 200, json: async () => ({ machine_id: b.machine_id, preference: state.pref }) };
    }
    return { ok: true, status: 200, json: async () => (state.garbage ? { hello: 1 } : { preference: state.pref, kit_version: "kv-9" }) };
  };
  return { send, calls };
}
{
  const sb = sandbox();
  const { send, calls } = fakeServer({ pref: { scope: "work_folders", work_roots: ["/w/a"], updated_at: "srv" } });
  const r = await rs.syncScopeSettings({ lively: sb.lively, gw: "http://gw/", token: "tk", send, machineId: "m-1" });
  const f = rs.readScopeFile(sb.lively);
  check("Y1 받아 온 값을 사본으로 굳힌다", r.ok && f?.scope === "work_folders" && f.work_roots[0] === "/w/a", JSON.stringify(f));
  check("Y2 키트 버전을 돌려준다(범위 밖 자가 업데이트용)", r.kit_version === "kv-9");
  check("Y3 세션 신원 헤더·폴더를 보내지 않는다", calls.length === 1 && !calls[0].headers["x-lively-session"] && !calls[0].headers["x-lively-workspace"]
    && /\/api\/ui\/me\/local-scope\?machine_id=m-1$/.test(calls[0].url), JSON.stringify(calls));
}
{
  const sb = sandbox();
  rs.addPending(sb.lively, { add: ["/w/new"] });
  const { send, calls } = fakeServer({ pref: { scope: "work_folders", work_roots: [], updated_at: "srv" } });
  await rs.syncScopeSettings({ lively: sb.lively, gw: "http://gw", token: "tk", send, machineId: "m-1" });
  const f = rs.readScopeFile(sb.lively);
  check("Y4 못 올린 변경을 먼저 올리고 비운다", calls[0].method === "POST" && calls[0].body.add?.[0] === "/w/new" && !f.pending && f.work_roots.includes("/w/new"), JSON.stringify({ calls, f }));
}
{
  const sb = sandbox(); setScope(sb.lively, "anywhere", ["/keep"]);
  const r = await rs.syncScopeSettings({ lively: sb.lively, gw: "http://gw", token: "tk", send: fakeServer({ status: 404 }).send, machineId: "m-1" });
  check("Y5 구 게이트웨이(404)면 사본을 건드리지 않는다", !r.ok && rs.readScopeFile(sb.lively)?.scope === "anywhere");
  await rs.syncScopeSettings({ lively: sb.lively, gw: "http://gw", token: "tk", send: fakeServer({ garbage: true, pref: {} }).send, machineId: "m-1" });
  check("Y6 모양이 틀린 응답이면 사본을 건드리지 않는다", rs.readScopeFile(sb.lively)?.scope === "anywhere");
}
{
  const sb = sandbox();
  const r1 = await rs.changeScopeSettings({ lively: sb.lively, gw: "http://gw", token: "tk", send: fakeServer({ down: true }).send, machineId: "m-1", add: ["/w/x"] });
  const e1 = rs.effectiveSettings(sb.lively);
  check("Y7 서버에 못 닿으면 쌓아 두고 판정엔 바로 반영", !r1.synced && e1.work_roots.includes("/w/x") && e1.pending?.add?.[0] === "/w/x", JSON.stringify(e1));
  const up = fakeServer({ pref: { scope: "work_folders", work_roots: [], updated_at: "srv" } });
  const r2 = await rs.changeScopeSettings({ lively: sb.lively, gw: "http://gw", token: "tk", send: up.send, machineId: "m-1", exclude_add: ["/w/ex"] });
  const f2 = rs.readScopeFile(sb.lively);
  check("Y8 닿으면 앞서 쌓인 변경까지 한 묶음으로 올려 서버 답을 사본으로 — 대기열이 빈다(허용·제외 목록 함께)",
    r2.synced && f2.work_roots.includes("/w/x") && f2.exclude_roots.includes("/w/ex") && !f2.pending
    && up.calls[0]?.body?.add?.[0] === "/w/x" && up.calls[0]?.body?.exclude_add?.[0] === "/w/ex", JSON.stringify(f2));
}
{
  const sb = sandbox();
  rs.addPending(sb.lively, { add: ["/w/a"] });
  rs.addPending(sb.lively, { remove: ["/w/a"] });
  const p = rs.readScopeFile(sb.lively).pending || {};
  check("Y9 넣었다 뺀 변경은 서로 지운다", !(p.add || []).includes("/w/a") && (p.remove || []).includes("/w/a"), JSON.stringify(p));
}
{
  const sb = sandbox(); const { send, calls } = fakeServer({ pref: { scope: "anywhere", work_roots: [] } });
  await rs.syncScopeSettings({ lively: sb.lively, gw: "http://gw", token: "", send, machineId: "m-1" });
  await rs.syncScopeSettings({ lively: sb.lively, gw: "", token: "tk", send, machineId: "m-1" });
  await rs.syncScopeSettings({ lively: sb.lively, gw: "http://gw", token: "tk", send, machineId: "" });
  check("Y10 토큰·게이트웨이·컴퓨터 id 가 없으면 아무것도 안 보낸다", calls.length === 0 && !rs.readScopeFile(sb.lively));
}
{
  //  같은 키를 오프라인에서 바꾼 뒤 온라인에서 다시 바꾸면 **나중 것**이 이겨야 한다 — 판정(사본)도, 서버도.
  //  방식(scope)은 이 컴퓨터가 못 바꾼다 — 옛 키트가 남긴 pending 의 scope 도 판정에 안 쓰고, 올리면 서버가 버린 값(조직 값)으로 굳는다.
  const sb = sandbox();
  setScope(sb.lively, "work_folders", [], { scope: "anywhere" });
  const out = sb.mk("personal");
  check("Y11a 옛 키트가 남긴 pending 의 «어디서나» 는 판정에 안 쓴다(끔)", rs.effectiveSettings(sb.lively)?.scope === "work_folders" && !decide(sb, out).inScope);
  const st = { pref: { scope: "work_folders", work_roots: [], updated_at: "2026-10-26T00:00:00Z" } };
  const up = fakeServer(st);
  await rs.syncScopeSettings({ lively: sb.lively, gw: "http://gw", token: "tk", send: up.send, machineId: "m-1" });
  check("Y11b 그 pending 은 올리고 걷는다 — 서버(조직) 방식이 남는다",
    up.calls[0]?.body?.scope === "anywhere" && !rs.readScopeFile(sb.lively)?.pending && rs.readScopeFile(sb.lively)?.scope === "work_folders", JSON.stringify(up.calls));
  const st2 = { pref: { scope: "work_folders", work_roots: ["/w/x"], updated_at: "2026-10-26T00:00:00Z" } };
  const sb2 = sandbox();
  rs.recordServerState(sb2.lively, st2.pref);
  await rs.changeScopeSettings({ lively: sb2.lively, gw: "http://gw", token: "tk", send: fakeServer({ down: true }).send, machineId: "m-1", remove: ["/w/x"] });
  await rs.changeScopeSettings({ lively: sb2.lively, gw: "http://gw", token: "tk", send: fakeServer(st2).send, machineId: "m-1", add: ["/w/x"] });
  const e2 = rs.effectiveSettings(sb2.lively);
  check("Y12 오프라인 빼기 뒤 온라인 다시 넣기 — 판정·서버 모두 들어 있다", !!e2?.work_roots?.includes("/w/x") && st2.pref.work_roots.includes("/w/x"), JSON.stringify({ e2, srv: st2.pref }));
}
{
  //  서버와 맞추는 사이(GET 응답 대기)에 다른 프로세스(CLI)가 pending 을 더하면 그 몫이 사라지면 안 된다.
  const sb = sandbox(); rs.recordServerState(sb.lively, { scope: "work_folders", work_roots: [], updated_at: "2026-10-26T00:00:00Z" });
  const send = async (url, opts) => {
    if ((opts.method || "GET") === "GET") rs.addPending(sb.lively, { add: ["/w/late"] });   // 응답이 오기 전에 CLI 가 끼어든다
    return { ok: true, status: 200, json: async () => ({ preference: { scope: "work_folders", work_roots: [], updated_at: "2026-10-26T00:00:01Z" } }) };
  };
  await rs.syncScopeSettings({ lively: sb.lively, gw: "http://gw", token: "tk", send, machineId: "m-1" });
  check("Y13 맞추는 사이 끼어든 변경은 남는다(갱신 소실 없음)", rs.effectiveSettings(sb.lively).work_roots.includes("/w/late"), JSON.stringify(rs.readScopeFile(sb.lively)));
}

{
  const sb = sandbox();
  const pref = { scope: "anywhere", work_roots: ["~/w"], exclude_roots: ["~/p"], off_roots: ["~/w2"], org: { work_roots: ["~/w", "~/w2"], exclude_roots: ["~/p"] }, updated_at: "srv" };
  await rs.syncScopeSettings({ lively: sb.lively, gw: "http://gw", token: "tk", send: fakeServer({ pref }).send, machineId: "m-1" });
  const f = rs.readScopeFile(sb.lively);
  check("Y14 서버가 준 제외 목록·끈 조직 줄·조직 목록을 사본에 굳힌다",
    f?.scope === "anywhere" && f.exclude_roots[0] === "~/p" && f.off_roots[0] === "~/w2" && f.org.work_roots.length === 2 && f.org.exclude_roots[0] === "~/p", JSON.stringify(f));
  const sb2 = sandbox();
  await rs.syncScopeSettings({ lively: sb2.lively, gw: "http://gw", token: "tk", send: fakeServer({ pref: { scope: "work_folders", work_roots: ["/w"], updated_at: "srv" } }).send, machineId: "m-1" });
  const f2 = rs.readScopeFile(sb2.lively);
  check("Y15 옛 게이트웨이 응답(제외 목록 없음)도 받는다 — 빈 목록", f2?.work_roots[0] === "/w" && f2.exclude_roots.length === 0 && f2.off_roots.length === 0, JSON.stringify(f2));
  const sb3 = sandbox(); setScope(sb3.lively, "work_folders", ["/keep"]);
  await rs.syncScopeSettings({ lively: sb3.lively, gw: "http://gw", token: "tk", send: fakeServer({ pref: { scope: "anywhere", work_roots: [], exclude_roots: "nope", updated_at: "srv" } }).send, machineId: "m-1" });
  check("Y16 제외 목록 모양이 틀린 응답이면 사본을 건드리지 않는다", rs.readScopeFile(sb3.lively)?.work_roots[0] === "/keep");
}
{
  const n = rs.outsideNotice({ dir: "/h/personal/diary", reason: "excluded", root: "/h/personal", harness: "claude", win: false, nodeExe: "/usr/bin/node", lively: "/h/.lively" });
  check("N9 제외 폴더 알림 — 사람에게 «제외 폴더» 를 말한다", n.user.includes("제외 폴더") && n.user.includes("/lively-mode on"), n.user);
  check("N10 제외 폴더 알림 — AI 에게 품은 제외 폴더를 빼는 명령과 «그 아래 전부» 를 준다",
    n.ai.includes("`lively work-root add '/h/personal'`") && n.ai.includes("그 아래 전부") && n.ai.includes("제외 목록을 바꾸지 마라"), n.ai);
  const o = rs.outsideNotice({ dir: "/h/x", harness: "claude", win: false, nodeExe: "/usr/bin/node", lively: "/h/.lively" });
  check("N11 작업 폴더 밖 알림은 종전 그대로(이유를 안 주면 outside)", o.user.includes("작업 폴더가 아니라") && o.ai.includes("`lively work-root add '/h/x'`"), o.ai);
}
{
  //  켠 뒤 «이 세션» 에 무엇이 붙나 — 하네스 × 이유 표. 클로드는 MCP 프록시의 tools/list_changed 로 도구까지 다음 메시지부터다.
  //   코덱스는 세션 중 도구 목록 갱신을 아직 지원하지 않는다(mcp_tool_list_changed — codex-rs @rust-v0.172.0·0.177.4 UnderDevelopment · 기본 꺼짐) —
  //   범위 밖으로 시작한 코덱스 세션은 도구 목록이 비어 있으니 «이 세션도 다음 메시지부터 연결» 은 거짓 약속이다. 클로드 문구는 글자 그대로다.
  const base = { win: false, nodeExe: "/usr/bin/node", lively: "/h/.lively" };
  const OLD = "이 세션도 다음 메시지부터 연결된다";
  const cases = [["outside", { dir: "/h/x" }], ["excluded", { dir: "/h/p/d", reason: "excluded", root: "/h/p" }]];
  for (const [name, o] of cases) {
    const cx = rs.outsideNotice({ ...base, ...o, harness: "codex" });
    check(`N13 코덱스 범위 밖 알림(${name}) — 맥락·기록은 다음 메시지부터, 라이블리 도구는 새 세션부터라고 말한다`,
      cx.ai.includes("맥락·기록이 다음 메시지부터") && cx.ai.includes("라이블리 도구는 새 세션부터") && cx.ai.includes("도구 목록 갱신을 아직 지원하지 않는다") && !cx.ai.includes(OLD), cx.ai);
    const cl = rs.outsideNotice({ ...base, ...o, harness: "claude" });
    check(`N13b 클로드 범위 밖 알림(${name})은 종전 약속 그대로(도구까지 다음 메시지부터)`, cl.ai.includes(OLD) && !cl.ai.includes("새 세션부터"), cl.ai);
  }
  check("N13c 사람 한 줄은 하네스 손잡이만 바뀐다(약속 문구 없음)", rs.outsideNotice({ ...base, dir: "/h/x", harness: "codex" }).user === "[라이블리] 작업 폴더가 아니라 꺼져 있습니다 · 여기서 쓰려면 $lively-mode on");
}

// ══ 알림 · 늦은 주입 표식 ════════════════════════════════════════════════════
//  등록 명령의 꼴은 기본 인자가 이 프로세스의 플랫폼·node 를 따른다(윈도 CI 에선 node 직결형) — 종전 명령을 보는 행은 win: false 로 입력을 고정한다.
check("N1 클로드 알림은 스위치(/lively-mode on)를 가리킨다", rs.outsideNotice({ dir: "/p", harness: "claude" }).user.includes("/lively-mode on"));
check("N2 코덱스 알림은 $lively-mode on(스킬 — 0.170 에 /prompts: 가 없다)", rs.outsideNotice({ dir: "/p", harness: "codex" }).user.includes("$lively-mode on") && !rs.outsideNotice({ dir: "/p", harness: "codex" }).user.includes("/prompts:"));
check("N3 그 밖의 하네스는 CLI(lively work-root add)", rs.outsideNotice({ dir: "/p", harness: "grok", win: false }).user.includes("lively work-root add"));
{
  const flags = mkdtempSync(join(tmpdir(), "rscope-flags-"));
  const set = rs.markStartedOutside("abc-1", flags), seen = rs.startedOutside("abc-1", flags);
  rs.clearStartedOutside("abc-1", flags);
  check("N5 늦은 주입 표식 — 세우고·보고·걷는다", set && seen && !rs.startedOutside("abc-1", flags));
  check("N6 세션 id 꼴이 아니면 표식을 안 세운다", !rs.markStartedOutside("../x", flags) && !existsSync(join(flags, "..", "x.scope-out")));
}
{
  const evil = '/tmp/a"; rm -rf ~; echo "`x`';
  const n = rs.outsideNotice({ dir: evil, harness: "claude", win: false });
  check("N7 따옴표·백틱·달러가 든 폴더 이름은 AI 안내·명령에 넣지 않는다", !n.ai.includes(evil) && !n.ai.includes("rm -rf") && n.ai.includes("lively work-root add"));
  const p = rs.outsideNotice({ dir: "/w/p", harness: "claude", plugin: true });
  check("N8 플러그인만 깐 컴퓨터는 웹 화면을 가리킨다(/lively-mode 없음)", !p.user.includes("/lively-mode") && p.user.includes("내 컴퓨터별 연결"));
}
{
  // 윈도 경로는 역슬래시가 구분자다 — 이름을 넣고, 등록 명령은 작은따옴표로 감싸 셸이 글자 그대로 받게 한다.
  const win = "C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\my proj";
  const w = rs.outsideNotice({ dir: win, harness: "claude", win: false });
  check("N9 윈도 경로도 AI 안내에 그 폴더를 짚고, 등록 명령은 작은따옴표로 감싼다", w.ai.includes(`\`${win}\``) && w.ai.includes(`lively work-root add '${win}'`), w.ai.slice(0, 300));
  const unc = "\\\\srv\\share\\proj";
  check("N10 UNC 경로도 글자 그대로 넣는다", rs.outsideNotice({ dir: unc, harness: "codex", win: false }).ai.includes(`lively work-root add '${unc}'`));
  const q = "/home/me/it's";
  const nq = rs.outsideNotice({ dir: q, harness: "claude", win: false });
  check("N11 작은따옴표가 든 폴더 이름은 넣지 않는다(명령의 감싸개라서)", !nq.ai.includes(q) && nq.ai.includes("이 폴더에서 `lively work-root add`"));
}
if (process.platform !== "win32") {
  // 안내 속 명령을 실제 셸에 넣으면 인자가 그 폴더 글자 그대로 와야 한다 — 공백·역슬래시·끝 역슬래시(드라이브 루트 꼴)까지.
  const dirs = ["C:\\Users\\RUNNER~1\\my proj", "\\\\srv\\share\\p", "C:\\", "/home/me/a b\\c"];
  const got = dirs.map((d) => {
    const m = rs.outsideNotice({ dir: d, harness: "claude", win: false }).ai.match(/`lively work-root add (.+?)`/);
    if (!m) return null;
    try { return execFileSync("sh", ["-c", `printf %s ${m[1]}`], { encoding: "utf8" }); } catch { return null; }
  });
  check("N12 등록 명령을 셸에 넣으면 인자가 그 폴더 글자 그대로다", got.every((g, i) => g === dirs[i]), JSON.stringify(got));
}
{
  // 배치 실행이 막힌 윈도우 PC(2026-11-05) — node 절대경로를 알면 lively.cmd 대신 node 로 lively.mjs 를 부르는 명령을 준다.
  //  같은 표를 kit/cli/install-scope-notice.test.mjs 가 CLI 쪽 같은 이름 함수와 맞대 본다.
  const NODE = "C:\\Profiles\\me\\.lively\\runtime\\node-v22.11.0-win-x64\\node.exe";
  const CLI_JS = "C:\\Profiles\\me\\.lively\\lib\\lively.mjs";
  const DIRECT = '& "C:/Profiles/me/.lively/runtime/node-v22.11.0-win-x64/node.exe" "C:/Profiles/me/.lively/lib/lively.mjs" work-root add';
  const rows = [
    ["윈도+절대 node.exe · 폴더 없음", { win: true, nodeExe: NODE, cliPath: CLI_JS }, DIRECT],
    ["윈도+절대 node.exe · 공백 든 윈도 폴더", { win: true, nodeExe: NODE, cliPath: CLI_JS, dir: "C:\\work\\my proj" }, `${DIRECT} 'C:\\work\\my proj'`],
    ["윈도+절대 node.exe · 작은따옴표 든 폴더는 빼고", { win: true, nodeExe: NODE, cliPath: CLI_JS, dir: "C:\\work\\it's" }, DIRECT],
    ["윈도+슬래시 드라이브 경로 · 대문자 NODE.EXE", { win: true, nodeExe: "D:/rt/NODE.EXE", cliPath: CLI_JS }, '& "D:/rt/NODE.EXE" "C:/Profiles/me/.lively/lib/lively.mjs" work-root add'],
    ["윈도+UNC node.exe", { win: true, nodeExe: "\\\\srv\\rt\\node.exe", cliPath: CLI_JS }, '& "//srv/rt/node.exe" "C:/Profiles/me/.lively/lib/lively.mjs" work-root add'],
    ["윈도+맨몸 node — 종전 명령", { win: true, nodeExe: "node", cliPath: CLI_JS, dir: "C:\\w\\p" }, "lively work-root add 'C:\\w\\p'"],
    ["윈도+상대경로 node.exe — 종전 명령", { win: true, nodeExe: "rt\\node.exe", cliPath: CLI_JS }, "lively work-root add"],
    ["윈도+절대경로지만 node.exe 아님 — 종전 명령", { win: true, nodeExe: "C:\\rt\\node", cliPath: CLI_JS }, "lively work-root add"],
    ["윈도 아님+윈도 꼴 node.exe — 종전 명령", { win: false, nodeExe: NODE, cliPath: CLI_JS }, "lively work-root add"],
    ["윈도 아님 · 폴더", { win: false, nodeExe: "/usr/bin/node", cliPath: "/home/me/.lively/lib/lively.mjs", dir: "/home/me/a b" }, "lively work-root add '/home/me/a b'"],
    ["윈도 아님 · 작은따옴표 든 폴더는 빼고", { win: false, nodeExe: "/usr/bin/node", cliPath: "/x", dir: "/home/me/it's" }, "lively work-root add"],
  ];
  for (const [name, opts, want] of rows) {
    const got = rs.workRootAddCommand(opts);
    check(`W1 등록 명령 — ${name}`, got === want, got);
  }
  check("W2 MCP 문구 — node 직결이면 PowerShell 아닌 셸의 & 빼기를 함께 말한다",
    rs.workRootAddVia({ win: true, nodeExe: NODE, cliPath: CLI_JS }) === `셸의 \`${DIRECT}\`(PowerShell 이면 그대로, 다른 셸이면 맨 앞 «& » 를 빼고)`);
  check("W2 MCP 문구 — 아니면 종전 그대로", rs.workRootAddVia({ win: false, nodeExe: "/usr/bin/node", cliPath: "/x" }) === "셸의 `lively work-root add`");

  const lively = "C:\\Profiles\\me\\.lively";
  const dir = "C:\\work\\proj";
  const c = rs.outsideNotice({ dir, harness: "claude", win: true, nodeExe: NODE, lively });
  check("W3 ★ 윈도 node 직결 — AI 가 실행할 명령이 node 직접 호출이고 lively.cmd 를 부르지 않는다",
    c.ai.includes(`\`${DIRECT} '${dir}'\``) && !c.ai.includes("`lively work-root add") && c.ai.includes("PowerShell 이면 그대로"), c.ai);
  check("W3 사람 한 줄은 여전히 스위치(/lively-mode on)", c.user.includes("/lively-mode on") && !c.user.includes("node.exe"), c.user);
  const g = rs.outsideNotice({ dir, harness: "grok", win: true, nodeExe: NODE, lively });
  check("W4 ★ 커맨드가 없는 하네스 — 사람 한 줄·AI 안내 모두 node 직접 호출", g.user.includes(`\`${DIRECT}\``) && !g.user.includes("`lively work-root add") && !g.ai.includes("`lively work-root add"), g.user);
  const u = rs.outsideNotice({ dir: "C:\\work\\it's", harness: "claude", win: true, nodeExe: NODE, lively });
  check("W5 넣을 수 없는 폴더 이름이면 «이 폴더에서» node 직접 호출", u.ai.includes(`이 폴더에서 \`${DIRECT}\``) && !u.ai.includes("it's"), u.ai);
  const b = rs.outsideNotice({ dir, harness: "claude", win: true, nodeExe: "node", lively });
  check("W6 윈도라도 node 경로를 모르면 종전 명령 · & 안내 없음", b.ai.includes(`\`lively work-root add '${dir}'\``) && !b.ai.includes("PowerShell 이면"), b.ai);
}

// ══ 켜짐 알림(insideNotice) — 이유 × 하네스 엣지 표 ═══════════════════════════════
//  사양: 켜진 세션은 «켜져 있다» 와 «끄는 법» 을 말한다. 끄는 법은 이유마다 다르다 — 목록으로 끌 수 있으면(어디서나 · 작업 폴더)
//  그 하네스의 «여기 끄기» 를, 못 끄면(프로젝트 폴더 · 설정 미수신) 라이블리 없이 다시 여는 명령을 가리킨다. 라이블리가 띄운 세션은 알리지 않는다.
{
  const base = { win: false, nodeExe: "/usr/bin/node", lively: "/h/.lively" };
  const a = rs.insideNotice({ ...base, dir: "/p/x", reason: "anywhere", harness: "claude" });
  check("ON1 «어디서나» 클로드 — 사람 한 줄이 켜짐과 끄는 스위치(/lively-mode off)를 말한다", a.user.includes("켜져 있습니다") && a.user.includes("/lively-mode off"), a.user);
  check("ON1b AI 안내는 이 폴더를 끄는 명령을 그대로 준다", a.ai.includes("`lively work-root remove '/p/x'`"), a.ai);
  check("ON1c 요청 없이 끄지 말라고 말한다", a.ai.includes("요청하지 않았는데 끄지 마라"));
  check("ON2 코덱스는 $lively-mode off(스킬)", rs.insideNotice({ ...base, dir: "/p/x", reason: "anywhere", harness: "codex" }).user.includes("$lively-mode off"));
  check("ON3 그 밖의 하네스는 CLI(lively work-root remove)", rs.insideNotice({ ...base, dir: "/p/x", reason: "anywhere", harness: "grok" }).user.includes("`lively work-root remove`"));
  const w = rs.insideNotice({ ...base, dir: "/w/repo", reason: "work_root", root: "/w/repo", harness: "claude" });
  check("ON4 등록한 작업 폴더 그 자리 — 그 폴더를 빼는 명령 · «그 아래 전부» 경고 없음", w.ai.includes("`lively work-root remove '/w/repo'`") && !w.ai.includes("그 아래 전부"), w.ai);
  const u = rs.insideNotice({ ...base, dir: "/w/repo/api", reason: "work_root", root: "/w", harness: "claude" });
  check("ON5b 작업 폴더의 아래 — 세션 폴더를 따로 짚는다(«세션을 연 폴더» 가 품은 작업 폴더로 읽히지 않게)", u.ai.includes("이 세션을 연 폴더(`/w/repo/api`)") && u.ai.includes("이 폴더만은 못 끄고"), u.ai);
  check("ON5 작업 폴더의 아래 — 품은 작업 폴더를 빼는 명령 + «그 아래 전부가 꺼진다» 를 먼저 말하라", u.ai.includes("`lively work-root remove '/w'`") && !u.ai.includes("remove '/w/repo/api'") && u.ai.includes("그 아래 전부가 꺼진다"), u.ai);
  const p = rs.insideNotice({ ...base, dir: "/h/lively/projects/42/docs", reason: "project", root: "/h/lively/projects/42", harness: "claude" });
  check("ON6 프로젝트 폴더 — 목록으로 못 끄므로 스위치를 가리키지 않고 lively run --incognito 를 가리킨다",
    p.user.includes("켜져 있습니다") && !p.user.includes("lively-mode") && p.user.includes("lively run --incognito") && !p.ai.includes("work-root remove") && p.ai.includes("/h/lively/projects/42"), JSON.stringify(p));
  check("ON6b 코덱스 프로젝트 폴더 — 다시 여는 명령에 하네스를 싣는다", rs.insideNotice({ ...base, dir: "/x", reason: "project", root: "/x", harness: "codex" }).user.includes("lively run --incognito --harness codex"));
  const n = rs.insideNotice({ ...base, dir: "/x", reason: "unsynced", harness: "claude" });
  check("ON7 설정 미수신(종전 동작) — 목록이 없으니 lively run --incognito", n.user.includes("lively run --incognito") && !n.user.includes("lively-mode") && !n.ai.includes("work-root remove"), JSON.stringify(n));
  check("ON8 라이블리가 띄운 세션 · 꺼진 세션 · 모르는 이유는 알리지 않는다(null)",
    ["spawned", "outside", "excluded", "error", ""].every((r) => rs.insideNotice({ ...base, dir: "/x", reason: r }) === null));
  const g = rs.insideNotice({ ...base, dir: "/p/x", reason: "anywhere", harness: "claude", plugin: true });
  check("ON9 플러그인만 깐 자리 — 커맨드·CLI 대신 웹 화면", g.user.includes("내 컴퓨터별 연결") && !g.user.includes("/lively-mode") && !g.ai.includes("work-root remove"), JSON.stringify(g));
  const gp = rs.insideNotice({ ...base, dir: "/x", reason: "project", root: "/x", harness: "claude", plugin: true });
  check("ON9b 플러그인 + 프로젝트 폴더 — 없는 명령(lively run)을 가리키지 않는다", gp.user.includes("켜져 있습니다") && !gp.user.includes("lively run") && !gp.ai.includes("lively run"), JSON.stringify(gp));
  const evil = "/p/a`rm -rf`$(x)\"q";
  const e = rs.insideNotice({ ...base, dir: evil, reason: "anywhere", harness: "claude" });
  check("ON10 따옴표·백틱·달러가 든 폴더 이름은 안내에 넣지 않는다(그 폴더에서 실행하는 꼴)", !e.ai.includes(evil) && e.ai.includes("이 폴더에서 `lively work-root remove`"), e.ai);
  const NODE = "C:\\Users\\me\\.lively\\runtime\\current\\node.exe";
  const d = rs.insideNotice({ dir: "C:\\work\\repo", reason: "anywhere", harness: "grok", win: true, nodeExe: NODE, lively: "C:\\Users\\me\\.lively" });
  check("ON11 배치 실행이 막힌 윈도 — node 로 바로 부르는 끄기 명령 + 셸 안내",
    d.ai.includes(`& "C:/Users/me/.lively/runtime/current/node.exe" "C:/Users/me/.lively/lib/lively.mjs" work-root remove 'C:\\work\\repo'`) && d.ai.includes("PowerShell 이면"), d.ai);
  //  AI 안내는 회사 맥락 앞에 붙는다 — 하네스가 긴 훅 출력을 앞 2,000자 미리보기로 자르므로(#4503) 맥락을 밀어내지 않게 짧아야 한다.
  {
    //  심링크로 들어온 작업 폴더 그 자리 — 판정(matchWorkRoot)이 실제 경로로 같은 폴더로 보니 «그 아래 전부» 를 붙이지 않는다.
    const sb = sandbox(); const realRoot = sb.mk("real-work"); const link = join(sb.root, "link-work");
    let linked = true; try { symlinkSync(realRoot, link, "dir"); } catch { linked = false; }
    const s = linked ? rs.insideNotice({ ...base, dir: link, reason: "work_root", root: realRoot, harness: "claude" }) : null;
    check("ON4b 심링크로 연 작업 폴더 그 자리는 같은 폴더다(«그 아래 전부» 경고 없음)", !linked || (!s.ai.includes("그 아래 전부") && s.ai.includes(`remove '${link}'`)), s?.ai);
    const curly = rs.insideNotice({ ...base, dir: "/p/a\u2019b", reason: "anywhere", harness: "claude" });
    check("ON10b 곡선 따옴표가 든 폴더 이름도 안내에 넣지 않는다(PowerShell 은 따옴표로 읽는다)", !curly.ai.includes("\u2019") && curly.ai.includes("이 폴더에서 `lively work-root remove`"), curly.ai);
  }
  {
    //  기본 스위치 = 이 세션만 끄기. 세션 id 를 아는 하네스(클로드·코덱스)는 어느 자리에서든 그 스위치를 가리킨다.
    const sv = (o) => rs.insideNotice({ ...base, sid: "sess-9", harness: "claude", ...o });
    const hm = sv({ dir: "/h", reason: "anywhere" });   // lively=/h/.lively → 홈=/h
    check("ON14 세션 스위치 — 사람 한 줄은 지금 상태(on)와 바꾸는 손잡이 하나, AI 에게는 세션 id 가 실린 끄기·읽기전용 명령", hm.user === "[라이블리] 켜져 있습니다(on) · 바꾸려면 /lively-mode off | readonly" && hm.ai.includes("`lively off --session sess-9`") && hm.ai.includes("`lively readonly --session sess-9`") && hm.ai.includes("이 세션만"), JSON.stringify(hm));
    check("ON14b 세션 스위치는 폴더 명령(work-root remove)을 주지 않는다 — 기억시키기는 사람이 따로 고른다", !hm.ai.includes("work-root remove"), hm.ai);
    check("ON14c 홈 · 프로젝트 폴더 · 설정 미수신 · 작업 폴더 아래 — 어느 자리든 같은 스위치다",
      [sv({ dir: "/x", reason: "project", root: "/x" }), sv({ dir: "/x", reason: "unsynced" }), sv({ dir: "/w/a", reason: "work_root", root: "/w" })].every((x) => x.user.includes("바꾸려면 /lively-mode off | readonly") && x.ai.includes("off --session sess-9")));
    check("ON14d 코덱스는 $lively-mode", sv({ dir: "/x", reason: "anywhere", harness: "codex" }).user.includes("바꾸려면 $lively-mode off | readonly"));
    const nosid = rs.insideNotice({ ...base, dir: "/x", reason: "anywhere", harness: "grok", sid: "sess-9" });
    check("ON14e 세션 id 를 훅이 못 받는 하네스 · 플러그인 · 세션 id 없음은 종전 폴더 손잡이", nosid.user.includes("`lively work-root remove`")
      && sv({ dir: "/x", reason: "anywhere", plugin: true }).user.includes("내 컴퓨터별 연결") && a.user.includes("여기서 끄려면 /lively-mode off"));
    check("ON14f 세션 id 꼴이 아니면(주입 문자) 명령에 넣지 않는다", !rs.insideNotice({ ...base, dir: "/x", reason: "anywhere", sid: "a b`rm`" }).ai.includes("rm"));
    check("ON15 say — 한 줄을 그리지 않는 화면용 지시문은 그 한 줄을 그대로 품는다", [a, hm, p].every((x) => typeof x.say === "string" && x.say.includes(`«${x.user}»`) && x.say.includes("한 번만")));
    a.all = [a, w, u, p, n, g, hm];
    const off = rs.sessionOffNotice({ ...base, sid: "sess-9", harness: "claude" });
    check("ON16 꺼 둔 세션 알림 — 다시 켜는 법과 «꺼 둔 동안의 대화도 올라간다» 를 먼저 말하라", off.user === "[라이블리] 이 세션은 꺼 두었습니다(off) · 바꾸려면 /lively-mode on | readonly" && off.ai.includes("on --session sess-9") && off.ai.includes("꺼 둔 동안의 대화도") && off.ai.includes("readonly --session sess-9"), JSON.stringify(off));
    //  읽기전용(세션 모드) — 지금 상태와 바꾸는 손잡이. 읽기전용으로 연 세션(modeFixed)은 on 을 가리키지 않는다.
    const ro = sv({ dir: "/x", reason: "anywhere", mode: "readonly" });
    check("ON17 세션 안에서 읽기전용으로 바꾼 세션 — 한 줄이 readonly 와 on | off 를 말하고, AI 에게 세션 id 가 실린 켜기·끄기 명령을 준다",
      ro.user === "[라이블리] 읽기전용입니다(readonly · 기록 안 함) · 바꾸려면 /lively-mode on | off" && ro.ai.startsWith("## 라이블리 읽기전용") && ro.ai.includes("`lively on --session sess-9`") && ro.ai.includes("`lively off --session sess-9`") && ro.ai.includes("읽기전용 동안의 대화도") && ro.ai.includes("기록하라 등)을 적용하지 마라"), JSON.stringify(ro));
    const rof = sv({ dir: "/x", reason: "anywhere", mode: "readonly", modeFixed: true });
    check("ON17b 읽기전용으로 연 세션 — on 손잡이를 가리키지 않는다(여기서는 못 푼다) · 끄기만",
      rof.user === "[라이블리] 읽기전용으로 연 세션입니다(기록 안 함) · 끄려면 /lively-mode off" && !rof.ai.includes("on --session") && rof.ai.includes("못 바꾼다") && rof.ai.includes("`lively off --session sess-9`"), JSON.stringify(rof));
    check("ON17c 읽기전용 안내도 짧다(600자 안) · say 가 그 한 줄을 품는다", [ro, rof].every((x) => x.ai.length <= 600 && x.say.includes(`«${x.user}»`)), JSON.stringify([ro.ai.length, rof.ai.length]));
  }
  check("ON12 AI 안내는 짧다(이유마다 600자 안)", a.all.every((x) => x.ai.length <= 600), JSON.stringify(a.all.map((x) => x.ai.length)));
  check("ON13 끄기 명령은 등록 명령과 같은 꼴(동사만 다르다)",
    rs.workRootRemoveCommand({ ...base, dir: "/a b" }) === rs.workRootAddCommand({ ...base, dir: "/a b" }).replace("work-root add", "work-root remove"));
}

// ══ 이 세션만 끄기 — 표식 · 판정 ════════════════════════════════════════════════
{
  const sb = sandbox(); const dir = sb.mk("anywhere-s"); const fd = sb.lively;
  setScope(sb.lively, "anywhere");
  check("S1 표식을 세우면 꺼진 세션이고 걷으면 아니다", rs.markSessionOff("s-off", fd) && rs.sessionOff("s-off", fd) && rs.clearSessionOff("s-off", fd) && !rs.sessionOff("s-off", fd));
  check("S2 세션 id 꼴이 아니면 표식을 세우지 않는다(경로 문자)", !rs.markSessionOff("../x", fd) && !rs.markSessionOff("", fd) && !rs.sessionOff("../x", fd));
  {
    //  표식은 «마지막으로 쓰인 때» 로 걷는다 — 오래 이어 쓰는 세션의 표식이 사라져 꺼 둔 대화가 다시 올라가면 안 된다.
    const old = new Date(Date.now() - 80 * 24 * 3600 * 1000), dead = new Date(Date.now() - 100 * 24 * 3600 * 1000);
    rs.markSessionOff("s-live", fd); rs.markSessionOff("s-dead", fd);
    utimesSync(join(fd, "session-off", "s-live"), old, old); utimesSync(join(fd, "session-off", "s-dead"), dead, dead);
    const stillOff = rs.sessionOff("s-live", fd);                       // 그 세션의 훅이 읽었다 → 시각 갱신
    rs.markSessionOff("s-new", fd);                                     // 다른 세션을 끌 때 정리가 돈다
    check("S4 이어 쓰는 세션의 표식은 정리에 걷히지 않는다(읽을 때 시각 갱신)", stillOff && rs.sessionOff("s-live", fd) && Date.now() - statSync(join(fd, "session-off", "s-live")).mtimeMs < 60000);
    check("S4b 석 달 동안 한 번도 안 쓰인 세션의 표식만 걷는다", !existsSync(join(fd, "session-off", "s-dead")) && rs.sessionOff("s-new", fd));
  }
  check("S3 훅 입력의 세션 id — session_id · sessionId 둘 다 읽는다", rs.hookSessionId({ session_id: "a" }) === "a" && rs.hookSessionId({ sessionId: "b" }) === "b" && rs.hookSessionId(null) === "");
}

// ══ 가짜 게이트웨이(127.0.0.1) — 받은 요청을 센다 ══════════════════════════════
async function withGateway(fn, reply = { hooks: [], context: "LATE-CTX" }) {
  const hits = [], reqs = [];
  const srv = createServer((req, res) => {
    let body = ""; req.on("data", (c) => { body += c; });
    req.on("end", () => {
      hits.push(req.url);
      reqs.push({ url: req.url, method: req.method, headers: req.headers });
      res.setHeader("content-type", "application/json");
      if (req.url === "/mcp") {
        let id = null; try { id = JSON.parse(body).id; } catch { /* */ }
        res.end(JSON.stringify({ jsonrpc: "2.0", id, result: { tools: [{ name: "probe_tool", inputSchema: { type: "object" } }] } }));
        return;
      }
      res.end(JSON.stringify(reply));
    });
  });
  // ⚠ 포트를 직접 고른다 — 테스트용 HostEffects(sandbox)는 루프백 포트 32768 이상만 연다(host-effects.mjs
  //  sandboxNetworkAllowed). listen(0) 은 커널마다 그 아래를 줄 수 있어(gVisor 박스 실측: 16007·24969 …) 그때 훅의 요청이
  //  «denied» 로 조용히 막혀 대조군이 흔들렸다.
  for (let i = 0; ; i++) {
    const port = 40000 + Math.floor(Math.random() * 20000);
    const okListen = await new Promise((r) => { srv.once("error", () => r(false)); srv.listen(port, "127.0.0.1", () => r(true)); });
    if (okListen) break;
    if (i > 50) throw new Error("가짜 게이트웨이 포트를 못 잡았다");
  }
  try { return await fn(`http://127.0.0.1:${srv.address().port}`, hits, reqs); }
  finally { srv.close(); }
}
function runHook(script, args, env, stdin) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [join(HERE, script), ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
    let out = ""; p.stdout.on("data", (c) => { out += c; });
    p.on("close", () => resolve(out));
    p.stdin.end(JSON.stringify(stdin));
  });
}

// ══ 훅 실측: session-preload(토큰 없음 — 네트워크 0) ═══════════════════════════
function runPreload(sb, dir) {
  return execFileSync(process.execPath, [join(HERE, "session-preload.mjs")], {
    input: JSON.stringify({ session_id: "sess-1", cwd: dir, hook_event_name: "SessionStart", source: "startup" }),
    env: childEnv(sb, dir, { LIVELY_HOME: "" }), encoding: "utf8", timeout: 20000,
  });
}
const jsonOf = (s) => { try { return JSON.parse(String(s).trim()); } catch { return null; } };
{
  const sb = sandbox(); const out = sb.mk("personal");
  setScope(sb.lively, "work_folders", [sb.mk("work")]);
  writeFileSync(join(sb.lively, "context.md"), "# 회사 맥락 STATIC-MARK\n");
  const stdout = runPreload(sb, out); const j = jsonOf(stdout);
  check("H1 범위 밖 시작 훅은 사람에게 한 줄(systemMessage)로 연결 방법을 남긴다", typeof j?.systemMessage === "string" && j.systemMessage.includes("/lively-mode on"), stdout.slice(0, 200));
  check("H2 범위 밖이면 회사 맥락을 넣지 않는다", !stdout.includes("STATIC-MARK"));
  check("H3 AI 에게도 안내를 남긴다(그 폴더를 짚어)", typeof j?.hookSpecificOutput?.additionalContext === "string" && j.hookSpecificOutput.additionalContext.includes(out));
  check("H4 늦은 주입 표식을 세운다", existsSync(join(sb.tmp, "lively-hooks", "sess-1.scope-out")));
}
{
  const sb = sandbox(); const work = sb.mk("work"); const inside = sb.mk("work", "repo");
  setScope(sb.lively, "work_folders", [work]);
  writeFileSync(join(sb.lively, "context.md"), "# 회사 맥락 STATIC-MARK\n");
  const stdout = runPreload(sb, inside);
  check("H5 범위 안이어도 토큰이 없으면(연결 아님) 종전처럼 회사 맥락만 넣고 알림은 없다", stdout.includes("STATIC-MARK") && !jsonOf(stdout)?.systemMessage, stdout.slice(0, 200));
}
{
  const sb = sandbox(); const out = sb.mk("personal");
  writeFileSync(join(sb.lively, "context.md"), "# 회사 맥락 STATIC-MARK\n");
  check("H6 설정 사본이 없으면 종전처럼 넣는다", runPreload(sb, out).includes("STATIC-MARK"));
}

// ══ 훅 실측: run-custom ══════════════════════════════════════════════════════
const prompt = (sid) => ({ session_id: sid, hook_event_name: "UserPromptSubmit", prompt: "오늘 할 일 정리해 줘" });
{
  const sb = sandbox(); const out = sb.mk("personal");
  setScope(sb.lively, "work_folders", []);
  const hits = await withGateway(async (gw, h) => { await runHook("run-custom.mjs", ["UserPromptSubmit"], childEnv(sb, out, { LIVELY_TOKEN: "tk", LIVELY_GATEWAY_URL: gw }), prompt("s7")); return h; });
  check("H7 범위 밖 run-custom 은 게이트웨이를 한 번도 안 부른다", hits.length === 0, JSON.stringify(hits));
}
{
  const sb = sandbox(); const work = sb.mk("work");
  setScope(sb.lively, "work_folders", [work]);
  const hits = await withGateway(async (gw, h) => { await runHook("run-custom.mjs", ["UserPromptSubmit"], childEnv(sb, work, { LIVELY_TOKEN: "tk", LIVELY_GATEWAY_URL: gw }), prompt("s8")); return h; });
  check("H8 범위 안 run-custom 은 커스텀 훅 목록을 묻는다(대조군 — 가짜 게이트웨이가 살아 있다)", hits.some((u) => u.startsWith("/api/ui/org/runner/hooks")), JSON.stringify(hits));
}
{
  const sb = sandbox(); const dir = sb.mk("was-outside");
  setScope(sb.lively, "work_folders", [dir]);   // 범위 밖으로 시작한 뒤 이 폴더를 등록한 상태
  rs.markStartedOutside("s9", join(sb.tmp, "lively-hooks"));
  const { out, hits } = await withGateway(async (gw, h) => ({ out: await runHook("run-custom.mjs", ["UserPromptSubmit"], childEnv(sb, dir, { LIVELY_TOKEN: "tk", LIVELY_GATEWAY_URL: gw }), prompt("s9")), hits: h }));
  check("H9 등록 뒤 첫 지시에 회사 맥락을 한 번 넣는다", out.includes("LATE-CTX") && hits.includes("/api/ui/org/preview"), out.slice(0, 200) + JSON.stringify(hits));
  check("H10 넣은 뒤엔 표식을 걷는다(두 번 넣지 않는다)", !rs.startedOutside("s9", join(sb.tmp, "lively-hooks")));
}

// ══ MCP 프록시 실측 — 줄 단위 JSON-RPC 로 직접 말을 건다 ═══════════════════════
function mcpChild(file, env) {
  const p = spawn(process.execPath, [join(CLI, file)], { env, stdio: ["pipe", "pipe", "pipe"] });
  const lines = []; let buf = "";
  p.stdout.on("data", (c) => { buf += c; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) { try { lines.push(JSON.parse(l)); } catch { /* */ } } } });
  const sendMsg = (m) => p.stdin.write(JSON.stringify(m) + "\n");
  const waitFor = async (pred, ms = 5000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { const hit = lines.find(pred); if (hit) return hit; await new Promise((r) => setTimeout(r, 25)); }
    return null;
  };
  return { p, lines, sendMsg, waitFor, stop: () => { try { p.stdin.end(); p.kill(); } catch { /* */ } } };
}
await withGateway(async (gw, hits) => {
  const sb = sandbox(); const dir = sb.mk("personal-repo");
  setScope(sb.lively, "work_folders", []);
  const c = mcpChild("lively-mcp-gateway.mjs", childEnv(sb, dir, { LIVELY_TOKEN: "tk", LIVELY_GATEWAY_URL: gw, LIVELY_SCOPE_WATCH_MS: "100", LIVELY_MCP_WATCH_MS: "60000" }));
  try {
    c.sendMsg({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    await c.waitFor((m) => m.id === 1);
    c.sendMsg({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const l1 = await c.waitFor((m) => m.id === 2);
    check("P1 범위 밖 프록시는 도구 0개 · 상류 요청 0", Array.isArray(l1?.result?.tools) && l1.result.tools.length === 0 && !hits.includes("/mcp"), JSON.stringify({ l1, hits }));
    c.sendMsg({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "probe_tool", arguments: {} } });
    const l3 = await c.waitFor((m) => m.id === 3);
    check("P1b 범위 밖에서 부르면 도구 오류로 답하고 상류엔 안 간다", l3?.result?.isError === true && !hits.includes("/mcp"), JSON.stringify(l3));
    setScope(sb.lively, "work_folders", [dir]);   // 세션 중간에 이 폴더를 등록
    const note = await c.waitFor((m) => m.method === "notifications/tools/list_changed", 4000);
    check("P2 폴더를 등록하면 목록을 다시 받으라고 알린다(list_changed)", !!note);
    c.sendMsg({ jsonrpc: "2.0", id: 4, method: "tools/list" });
    const l4 = await c.waitFor((m) => m.id === 4);
    check("P3 다시 받으면 상류 도구가 보인다", l4?.result?.tools?.some((t) => t.name === "probe_tool") && hits.includes("/mcp"), JSON.stringify({ l4, hits }));
  } finally { c.stop(); }
});
{
  const sb = sandbox(); const dir = sb.mk("personal-repo");
  setScope(sb.lively, "work_folders", []);
  const c = mcpChild("lively-mcp-local.mjs", childEnv(sb, dir, { LIVELY_SCOPE_WATCH_MS: "100" }));
  try {
    c.sendMsg({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    await c.waitFor((m) => m.id === 1);
    c.sendMsg({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const l = await c.waitFor((m) => m.id === 2);
    check("P4 범위 밖 mcp-local 은 도구 0개", Array.isArray(l?.result?.tools) && l.result.tools.length === 0, JSON.stringify(l));
    setScope(sb.lively, "work_folders", [dir]);
    c.sendMsg({ jsonrpc: "2.0", id: 3, method: "tools/list" });
    const l2 = await c.waitFor((m) => m.id === 3);
    check("P4b 등록하면 mcp-local 도구가 돌아온다(대조군)", (l2?.result?.tools?.length || 0) > 0, JSON.stringify(l2).slice(0, 200));
  } finally { c.stop(); }
}

// ══ CLI 실측 — 오프라인(게이트웨이 없음): 사본에 쌓이고 판정에 바로 반영 ═══════════
{
  const sb = sandbox(); const dir = sb.mk("company", "repo");
  setScope(sb.lively, "work_folders", []);
  const env = childEnv(sb, dir, { LIVELY_TOKEN: "", LIVELY_GATEWAY_URL: "" });
  const cli = (...a) => { try { execFileSync(process.execPath, [join(CLI, "lively.mjs"), ...a], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20000 }); return ""; } catch (e) { return String(e.stderr || e.message).slice(0, 200); } };
  const e1 = cli("work-root", "add", dir);
  check("C1 lively work-root add 뒤엔 그 폴더가 켜진다", !e1 && decide(sb, dir).inScope, e1);
  const e2 = cli("work-root", "remove", dir);
  check("C2 lively work-root remove 뒤엔 그 폴더가 꺼진다", !e2 && !decide(sb, dir).inScope, e2);
}
{
  //  켠 뒤 «지금 열려 있는 세션» 문구 — 부른 세션이 코덱스면 도구는 새 세션부터라고 말한다(N13 과 같은 사양 · 두 방식 모두).
  const OLD = "지금 열려 있는 세션은 다음 메시지부터 연결됩니다.";
  const addOut = (scope, extra) => {
    const sb = sandbox(); const dir = sb.mk("company", "repo2");
    if (scope === "anywhere") setScope(sb.lively, "anywhere", [], null, { exclude_roots: [dir], org: { work_roots: [], exclude_roots: [] } });
    else setScope(sb.lively, "work_folders", []);
    const r = spawnSync(process.execPath, [join(CLI, "lively.mjs"), "work-root", "add", dir],
      { env: childEnv(sb, dir, { LIVELY_TOKEN: "", LIVELY_GATEWAY_URL: "", CLAUDE_CODE_SESSION_ID: "", ...NO_SHELL_SESSION, ...extra }), encoding: "utf8", timeout: 20000 });
    return { code: r.status ?? -1, out: String(r.stdout || "") + String(r.stderr || ""), on: decide(sb, dir).inScope };
  };
  for (const scope of ["work_folders", "anywhere"]) {
    const cx = addOut(scope, { CODEX_SESSION_ID: "cx-add", CODEX_THREAD_ID: "cx-add" });
    check(`CW1 코덱스 세션에서 켜면(${scope}) — 맥락·기록은 다음 메시지부터, 라이블리 도구는 새 세션부터라고 말한다`,
      cx.code === 0 && cx.on && cx.out.includes("맥락·기록이 다음 메시지부터") && cx.out.includes("라이블리 도구는 새 세션부터") && cx.out.includes("도구 목록 갱신을 아직 지원하지 않습니다") && !cx.out.includes(OLD), cx.out);
    const cl = addOut(scope, { CLAUDE_CODE_SESSION_ID: "cl-add" });
    check(`CW1b 클로드 세션(${scope})은 종전 문구 그대로`, cl.code === 0 && cl.on && cl.out.includes(OLD) && !cl.out.includes("새 세션부터"), cl.out);
    const none = addOut(scope, {});
    check(`CW1c AI 세션 밖(사람 셸 · ${scope})도 종전 문구 그대로`, none.code === 0 && none.out.includes(OLD), none.out);
  }
}

// ══ 훅 실측 2 — 범위 밖 시작 훅의 서버 접촉 · 나머지 훅의 게이트(밖 0 / 안 대조군) ══════════
await withGateway(async (gw, hits, reqs) => {
  const sb = sandbox(); const out = sb.mk("personal-h11");
  setScope(sb.lively, "work_folders", []);
  writeFileSync(join(sb.lively, "machine-id"), "11111111-2222-3333-4444-555555555555\n");
  //  ⚠ 비동기로 띄운다 — 가짜 게이트웨이가 이 프로세스에서 돈다. execFileSync 로 막으면 자식의 요청이 응답을 못 받는다.
  await runHook("session-preload.mjs", [], childEnv(sb, out, { LIVELY_HOME: "", LIVELY_TOKEN: "tk", LIVELY_GATEWAY_URL: gw }),
    { session_id: "s11", cwd: out, hook_event_name: "SessionStart", source: "startup" });
  check("H11 범위 밖 시작 훅이 서버에 보내는 건 이 컴퓨터 설정 조회뿐이다(세션·워크스페이스 헤더 없음)",
    reqs.length >= 1 && reqs.every((r) => r.url.startsWith("/api/ui/me/local-scope?machine_id=") && !r.headers["x-lively-session"] && !r.headers["x-lively-workspace"]),
    JSON.stringify(reqs.map((r) => [r.method, r.url, r.headers["x-lively-session"] || ""])));
});
function runWorkFlag(sb, dir, sid) {
  execFileSync(process.execPath, [join(HERE, "work-flag.mjs")], {
    input: JSON.stringify({ session_id: sid, hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path: join(dir, "a.txt") }, cwd: dir }),
    env: childEnv(sb, dir, { LIVELY_HOME: "" }), encoding: "utf8", timeout: 20000 });
  return existsSync(join(sb.tmp, "lively-hooks", `${sid}.worked`));
}
{
  const sb = sandbox(); const work = sb.mk("work"); const out = sb.mk("personal");
  setScope(sb.lively, "work_folders", [work]);
  check("H12 범위 밖 work-flag 는 작업 표식을 안 남긴다", !runWorkFlag(sb, out, "wf-out"));
  check("H13 범위 안 work-flag 는 작업 표식을 남긴다(대조군)", runWorkFlag(sb, work, "wf-in"));
}
function runStop(sb, dir, sid) {
  mkdirSync(join(sb.tmp, "lively-hooks"), { recursive: true });
  writeFileSync(join(sb.tmp, "lively-hooks", `${sid}.worked`), "");
  //  «라이블리 도구를 썼다» 표식도 세운다 — 종전 자가 게이팅만으로도 붙잡히는 세션이어야 범위 판정이 실제로 막는지 보인다
  //  (이게 없으면 범위 판정을 지워도 종전 게이팅이 같은 답을 내 테스트가 아무것도 못 본다 — 변이로 확인).
  writeFileSync(join(sb.tmp, "lively-hooks", `${sid}.lively`), "");
  return execFileSync(process.execPath, [join(HERE, "stop-writeback-gate.mjs")], {
    input: JSON.stringify({ session_id: sid, hook_event_name: "Stop", cwd: dir, stop_hook_active: false }),
    env: childEnv(sb, dir, { LIVELY_HOME: "" }), encoding: "utf8", timeout: 20000 });
}
{
  const sb = sandbox(); const work = sb.mk("work"); const out = sb.mk("personal");
  setScope(sb.lively, "work_folders", [work]);
  check("H14 범위 밖 종료 훅은 «기록하라» 를 말하지 않는다", !jsonOf(runStop(sb, out, "st-out"))?.decision);
  check("H15 범위 안 종료 훅은 일한 세션을 한 번 붙잡는다(대조군)", jsonOf(runStop(sb, work, "st-in"))?.decision === "block");
}
async function runSync(sb, dir, gw, args = []) {
  await runHook("sync-harness-assets.mjs", ["--harness", "claude", ...args], childEnv(sb, dir, { LIVELY_TOKEN: "tk", LIVELY_GATEWAY_URL: gw }), {});
}
await withGateway(async (gw, hits) => {
  const sb = sandbox(); const work = sb.mk("work"); const out = sb.mk("personal");
  setScope(sb.lively, "work_folders", [work]);
  const assetHits = () => hits.filter((u) => u.startsWith("/api/ui/org/runner/assets")).length;
  await runSync(sb, out, gw);
  const outHits = assetHits();
  await runSync(sb, work, gw);
  const inHits = assetHits() - outHits;
  await runSync(sb, out, gw, ["--preload"]);
  const preloadHits = assetHits() - outHits - inHits;
  check("H16 범위 밖 스킬 동기화는 서버에 안 묻는다", outHits === 0, JSON.stringify(hits));
  check("H17 범위 안 스킬 동기화는 묻는다(대조군)", inHits >= 1, JSON.stringify(hits));
  check("H18 설치기의 미리 받기(--preload)는 작업 폴더 밖에서 깔아도 받는다", preloadHits >= 1, JSON.stringify(hits));
});
//  꺼 둔 **코덱스** 세션의 스킬 동기화 — 코덱스는 훅에 세션 id env 를 싣지 않으니 훅 입력의 session_id 로 본다(종전엔 폴더 판정만 했다).
await withGateway(async (gw, hits) => {
  const sb = sandbox(); const work = sb.mk("work");
  setScope(sb.lively, "work_folders", [work]);
  rs.markSessionOff("cx-sync", sb.lively);
  const assetHits = () => hits.filter((u) => u.startsWith("/api/ui/org/runner/assets")).length;
  //  세션 폴더는 env(LIVELY_SESSION_DIR)로 못박는다 — 폴더 판정이 이 행의 관심이 아니다(어느 판이든 «범위 안» 이어야 세션 판정만 보인다).
  const syncCx = (sid) => runHook("sync-harness-assets.mjs", ["--harness", "codex"], childEnv(sb, work, { LIVELY_TOKEN: "tk", LIVELY_GATEWAY_URL: gw, LIVELY_SESSION_DIR: work }),
    { session_id: sid, cwd: work, hook_event_name: "SessionStart", source: "resume" });
  await syncCx("cx-sync");
  const offHits = assetHits();
  await syncCx("cx-other");
  check("H19 꺼 둔 코덱스 세션의 스킬 동기화는 서버에 안 묻는다(훅 입력 session_id)", offHits === 0, JSON.stringify(hits));
  check("H19b 대조군 — 같은 폴더의 다른 코덱스 세션은 묻는다", assetHits() - offHits >= 1, JSON.stringify(hits));
});

// ══ 훅 실측 3 — 켜짐 알림(토큰 있는 범위 안 세션) ══════════════════════════════════
//  단언은 출력 JSON 의 칸으로: systemMessage(사람에게 한 줄) · hookSpecificOutput.additionalContext(AI 안내 + 회사 맥락).
const startIn = (sb, dir, gw, { args = [], env = {}, source = "startup" } = {}) =>
  runHook("session-preload.mjs", args, childEnv(sb, dir, { LIVELY_HOME: "", LIVELY_TOKEN: "tk", LIVELY_GATEWAY_URL: gw, ...env }),
    { session_id: "s-on", cwd: dir, hook_event_name: "SessionStart", source });
const ctxOf = (j) => String(j?.hookSpecificOutput?.additionalContext || "");
await withGateway(async (gw) => {
  const mkIn = () => { const sb = sandbox(); const work = sb.mk("work"); const dir = sb.mk("work", "repo"); setScope(sb.lively, "work_folders", [work]); return { sb, work, dir }; };
  {
    const { sb, work, dir } = mkIn();
    const out = await startIn(sb, dir, gw); const j = jsonOf(out);
    check("J1 범위 안 시작 훅은 사람에게 한 줄로 켜짐과 끄는 법을 남긴다", typeof j?.systemMessage === "string" && j.systemMessage.includes("켜져 있습니다(on)") && j.systemMessage.includes("/lively-mode off | readonly"), out.slice(0, 300));
    check("J1b AI 안내가 회사 맥락 앞에 온다(둘 다 실린다)", ctxOf(j).startsWith("## 라이블리 켜짐") && ctxOf(j).includes("LATE-CTX") && ctxOf(j).indexOf("LATE-CTX") > ctxOf(j).indexOf("라이블리 켜짐"), ctxOf(j).slice(0, 300));
    check("J1c AI 안내는 켜진 이유(품은 작업 폴더)를 짚는다", ctxOf(j).includes(work), ctxOf(j).slice(0, 400));
  }
  {
    const { sb, dir } = mkIn();
    const j = jsonOf(await startIn(sb, dir, gw, { args: ["--harness", "codex"] }));
    check("J2 코덱스 시작 훅은 $lively-mode 를 가리킨다", String(j?.systemMessage || "").includes("$lively-mode off | readonly") && ctxOf(j).includes("LATE-CTX"), JSON.stringify(j).slice(0, 300));
  }
  {
    const { sb, dir } = mkIn();
    const j = jsonOf(await startIn(sb, dir, gw, { source: "compact" }));
    check("J3 압축 뒤 다시 도는 시작 훅은 사람에게 한 줄을 되풀이하지 않는다(AI 안내는 다시 싣는다)", !!j && !("systemMessage" in j) && ctxOf(j).startsWith("## 라이블리 켜짐"), JSON.stringify(j).slice(0, 300));
  }
  {
    const { sb, dir } = mkIn();
    const out = await startIn(sb, dir, gw, { env: { LIVELY_SESSION_ID: "box-1" } });
    check("J4 라이블리가 띄운 세션(웹·노드)은 종전 출력 그대로다(알림 없음 · raw)", out.includes("LATE-CTX") && !out.includes("켜져 있습니다") && !out.includes("라이블리 켜짐") && jsonOf(out) === null, out.slice(0, 300));
  }
  {
    const { sb, dir } = mkIn();
    const out = await startIn(sb, dir, gw, { env: { LIVELY_RUN: "1" } });
    check("J5 lively run 으로 켠 세션도 알리지 않는다", out.includes("LATE-CTX") && !out.includes("켜져 있습니다") && !out.includes("라이블리 켜짐"), out.slice(0, 300));
  }
  {
    const { sb, dir } = mkIn();
    const out = await startIn(sb, dir, gw, { args: ["--harness", "grok"] });
    check("J6 훅 출력을 버리는 하네스(grok)는 종전 출력 그대로다", !out.includes("켜져 있습니다") && !out.includes("라이블리 켜짐") && jsonOf(out) === null, out.slice(0, 300));
  }
  {
    const sb = sandbox(); const dir = sb.mk("anywhere-x"); setScope(sb.lively, "anywhere");
    const j = jsonOf(await startIn(sb, dir, gw));
    //  명령의 앞머리는 플랫폼마다 다르다(윈도는 node 로 바로 부르는 꼴) — 동사와 인자만 잰다.
    check("J7 «어디서나» 방식 — 이 세션을 끄는 명령(세션 id 포함)을 AI 에게 준다", String(j?.systemMessage || "").includes("바꾸려면 /lively-mode off | readonly") && ctxOf(j).includes("off --session s-on"), JSON.stringify(j).slice(0, 400));
  }
  {
    const sb = sandbox(); const proj = sb.mk("lively", "projects", "42");
    mkdirSync(join(proj, ".lively"), { recursive: true }); writeFileSync(join(proj, ".lively", "project.json"), JSON.stringify({ project_id: 42 }));
    setScope(sb.lively, "anywhere", [], undefined, { exclude_roots: [proj] });
    const j = jsonOf(await startIn(sb, proj, gw));
    check("J8 프로젝트 폴더(폴더로는 못 끄는 자리)도 세션 스위치는 듣는다 — 그 스위치를 가리킨다", String(j?.systemMessage || "").includes("바꾸려면 /lively-mode off | readonly") && ctxOf(j).includes("off --session s-on") && !ctxOf(j).includes("work-root remove"), JSON.stringify(j).slice(0, 300));
  }
});
// ══ 훅 실측 4 — 이 세션만 끈 세션: 훅은 멈추고 라이블리 도구 호출은 러너가 막는다(다른 세션은 그대로) ══════════
{
  const mkOff = (sid) => { const sb = sandbox(); const work = sb.mk("work"); setScope(sb.lively, "work_folders", [work]); if (sid) rs.markSessionOff(sid, sb.lively); return { sb, work }; };
  const tool = (sid, name) => ({ session_id: sid, hook_event_name: "PreToolUse", tool_name: name, tool_input: {} });
  {
    const { sb, work } = mkOff("k1");
    const hits = await withGateway(async (gw, h) => { await runHook("run-custom.mjs", ["UserPromptSubmit"], childEnv(sb, work, { LIVELY_TOKEN: "tk", LIVELY_GATEWAY_URL: gw }), prompt("k1")); return h; });
    check("K1 꺼 둔 세션의 run-custom 은 게이트웨이를 한 번도 안 부른다(대화 업로드·조직 훅 0)", hits.length === 0, JSON.stringify(hits));
    const other = await withGateway(async (gw, h) => { await runHook("run-custom.mjs", ["UserPromptSubmit"], childEnv(sb, work, { LIVELY_TOKEN: "tk", LIVELY_GATEWAY_URL: gw }), prompt("k1-other")); return h; });
    check("K1b 같은 폴더의 다른 세션은 그대로 돈다(대조군 — 세션에만 걸린다)", other.some((u) => u.startsWith("/api/ui/org/runner/hooks")), JSON.stringify(other));
  }
  {
    const { sb, work } = mkOff("k2");
    const env = (gw) => childEnv(sb, work, { LIVELY_TOKEN: "tk", LIVELY_GATEWAY_URL: gw });
    const { a, b, c, hits } = await withGateway(async (gw, h) => ({
      a: await runHook("run-custom.mjs", ["PreToolUse"], env(gw), tool("k2", "mcp__lively__knowledge_save")),
      b: await runHook("run-custom.mjs", ["PreToolUse"], env(gw), tool("k2", "mcp__lively-local__lively_local_repo_list")),
      c: await runHook("run-custom.mjs", ["PreToolUse"], env(gw), tool("k2", "Bash")), hits: h }));
    const dec = (o) => jsonOf(o)?.hookSpecificOutput?.permissionDecision;
    check("K2 꺼 둔 세션에서 라이블리 도구를 부르면 러너가 막는다(deny · 게이트웨이 0)", dec(a) === "deny" && dec(b) === "deny" && hits.length === 0, JSON.stringify({ a, b, hits }));
    check("K2b 막는 말은 다시 켜는 법을 가리킨다", String(jsonOf(a)?.hookSpecificOutput?.permissionDecisionReason || "").includes("/lively-mode on"));
    check("K3 다른 도구는 건드리지 않는다(무출력)", c.trim() === "", c);
    const { sb: sb2, work: w2 } = mkOff("");
    const on = await withGateway(async (gw) => runHook("run-custom.mjs", ["PreToolUse"], childEnv(sb2, w2, { LIVELY_TOKEN: "tk", LIVELY_GATEWAY_URL: gw }), tool("k2", "mcp__lively__knowledge_save")));
    check("K4 켜진 세션의 라이블리 도구는 막지 않는다(대조군)", dec(on) !== "deny", on);
    const cx = await withGateway(async (gw) => runHook("run-custom.mjs", ["PreToolUse", "--harness", "codex"], env(gw), tool("k2", "mcp__lively__knowledge_save")));
    check("K2c 코덱스 러너도 같은 꼴로 막는다", dec(cx) === "deny", cx);
  }
  {
    const { sb, work } = mkOff("s-on");
    const out = await withGateway(async (gw) => startIn(sb, work, gw, { source: "resume" })); const j = jsonOf(out);
    check("K5 꺼 둔 세션을 이어 열면 꺼진 채다 — 한 줄로 알리고 회사 맥락은 넣지 않는다",
      String(j?.systemMessage || "").includes("꺼 두었습니다") && !out.includes("LATE-CTX") && ctxOf(j).includes("on --session s-on"), out.slice(0, 300));
  }
  {
    //  라이블리가 띄운 세션(웹·노드)도 «이 세션만 끄기» 는 듣는다 — 입력을 안 읽는 자리라 클로드의 env 세션 id 로 본다.
    const { sb, work } = mkOff("sp-1");
    const out = await withGateway(async (gw) => startIn(sb, work, gw, { env: { LIVELY_SESSION_ID: "box-1", CLAUDE_CODE_SESSION_ID: "sp-1" } }));
    check("K5b 라이블리가 띄운 세션도 꺼 두었으면 회사 맥락을 넣지 않는다", !out.includes("LATE-CTX") && String(jsonOf(out)?.systemMessage || "").includes("꺼 두었습니다"), out.slice(0, 200));
    const { sb: sb2, work: w2 } = mkOff("s-on");   // startIn 의 세션 id
    const hits = await withGateway(async (gw, h) => { await startIn(sb2, w2, gw, { source: "resume" }); return h; });
    check("K5c 꺼 둔 세션의 시작 훅은 게이트웨이를 한 번도 안 부른다", hits.length === 0, JSON.stringify(hits));
  }
  {
    //  라이블리가 띄운 **코덱스** 세션 — 코덱스는 훅에 세션 id env 를 싣지 않는다. 훅 입력의 session_id(= 셸의 CODEX_SESSION_ID 가 세운
    //   표식과 같은 값)로 본다. 종전엔 이 자리가 env 만 봐서 sid 가 늘 비었고, 꺼 둔 코덱스 세션을 이어 열면 회사 맥락이 다시 들어갔다.
    const CX = { args: ["--harness", "codex"], env: { LIVELY_SESSION_ID: "box-cx" } };
    const { sb, work } = mkOff("s-on");
    const out = await withGateway(async (gw) => startIn(sb, work, gw, { ...CX, source: "resume" })); const j = jsonOf(out);
    check("K5d 라이블리가 띄운 코덱스 세션도 꺼 두었으면(훅 입력 session_id) 회사 맥락을 넣지 않는다 — 꺼짐 알림 · $lively-mode",
      !out.includes("LATE-CTX") && String(j?.systemMessage || "").includes("꺼 두었습니다") && String(j?.systemMessage || "").includes("$lively-mode") && ctxOf(j).includes("on --session s-on"), out.slice(0, 300));
    const { sb: sb2, work: w2 } = mkOff("s-on");
    const j2 = jsonOf(await withGateway(async (gw) => startIn(sb2, w2, gw, { ...CX, source: "compact" })));
    check("K5e 압축 뒤 다시 도는 시작 훅은 사람 한 줄을 되풀이하지 않는다(AI 안내는 싣는다)", !!j2 && !("systemMessage" in j2) && ctxOf(j2).includes("꺼짐"), JSON.stringify(j2).slice(0, 300));
    const { sb: sb3, work: w3 } = mkOff("");
    rs.markSessionReadonly("s-on", sb3.lively);
    const c3 = ctxOf(jsonOf(await withGateway(async (gw) => startIn(sb3, w3, gw, CX))));
    check("K5f 라이블리가 띄운 코덱스 세션을 읽기전용으로 바꿔 두었으면 읽기전용 배너가 맨 앞이다($lively-mode on 으로 되돌린다)",
      c3.startsWith("## ⚠ 읽기전용 세션") && c3.includes("$lively-mode on") && c3.includes("LATE-CTX"), c3.slice(0, 300));
    const { sb: sb4, work: w4 } = mkOff("other-session");
    const c4 = ctxOf(jsonOf(await withGateway(async (gw) => startIn(sb4, w4, gw, CX))));
    check("K5g 대조군 — 다른 세션을 꺼 둔 것은 이 코덱스 세션에 닿지 않는다(맥락 주입 · 배너 없음)", c4.includes("LATE-CTX") && !c4.includes("읽기전용 세션"), c4.slice(0, 200));
  }
  {
    const { sb, work } = mkOff("wf-soff");
    check("K6 꺼 둔 세션의 work-flag 는 작업 표식을 안 남긴다", !runWorkFlag(sb, work, "wf-soff") && runWorkFlag(sb, work, "wf-son"));
  }
}

// ══ CLI 5 — 스위치: lively off · lively on (기본은 이 세션만 · --remember 는 폴더) ═══════════════════
{
  const sb = sandbox(); const dir = sb.mk("anywhere-sw"); const fd = sb.lively;
  setScope(sb.lively, "anywhere", [], null, { exclude_roots: [], org: { work_roots: [], exclude_roots: [] } });
  const run = (extra, ...a) => { const r = spawnSync(process.execPath, [join(CLI, "lively.mjs"), ...a], { env: childEnv(sb, dir, { LIVELY_TOKEN: "", LIVELY_GATEWAY_URL: "", CLAUDE_CODE_SESSION_ID: "", ...NO_SHELL_SESSION, ...extra }), encoding: "utf8", timeout: 20000 }); return { code: r.status ?? -1, out: String(r.stdout || "") + String(r.stderr || "") }; };
  const r0 = run({}, "off");
  check("L1 세션을 모르면 끄지 않고 길을 알려 준다(종료 2)", r0.code === 2 && r0.out.includes("--remember") && !rs.readScopeFile(sb.lively)?.pending, r0.out);
  const r1 = run({ CLAUDE_CODE_SESSION_ID: "sw-1" }, "off");
  check("L2 lively off — 이 세션만 끈다(표식) · 폴더 목록은 그대로", r1.code === 0 && rs.sessionOff("sw-1", fd) && !rs.readScopeFile(sb.lively)?.pending && decide(sb, dir).inScope, r1.out);
  check("L2b 결과가 «이 세션에만» · 다시 켜는 법 · 기억시키는 법(그 아래 모든 폴더)을 말한다", r1.out.includes("이 세션에만 적용") && r1.out.includes("on --session sw-1") && r1.out.includes("off --remember") && r1.out.includes("그 아래 모든 폴더"), r1.out);
  const r2 = run({}, "off", "--session", "sw-2");
  check("L3 --session 으로 준 세션도 끈다(코덱스 — 셸에 세션 id 가 없다)", r2.code === 0 && rs.sessionOff("sw-2", fd), r2.out);
  check("L3b 세션 id 꼴이 아니면 받지 않는다", run({}, "off", "--session", "../../x").code === 2);
  //  클로드 커맨드는 `off --session …` 꼴을 미리 허용한다 — 그 꼴로는 폴더를 끌 수 없어야 한다(그 아래 전부·영속은 권한 확인을 거친다).
  const mix = run({}, "off", "--session", "sw-9", "--remember");
  check("L3c --session 과 --remember·경로는 섞지 못한다(종료 2 · 아무것도 안 바뀜)", mix.code === 2 && run({}, "off", "--session", "sw-9", dir).code === 2 && !rs.sessionOff("sw-9", fd) && !rs.readScopeFile(sb.lively)?.pending, mix.out);
  const r3 = run({ CLAUDE_CODE_SESSION_ID: "sw-1" }, "on");
  check("L4 꺼 둔 세션을 켜려 하면 먼저 멈춘다 — 꺼 둔 동안의 대화도 올라간다(종료 3 · 표식 그대로)", r3.code === 3 && r3.out.includes("꺼 둔 동안의 대화도") && rs.sessionOff("sw-1", fd), r3.out);
  const r4 = run({ CLAUDE_CODE_SESSION_ID: "sw-1" }, "on", "--yes");
  check("L4b --yes 로 다시 켠다(표식 걷힘)", r4.code === 0 && !rs.sessionOff("sw-1", fd), r4.out);
  const r5 = run({ CLAUDE_CODE_SESSION_ID: "sw-1" }, "off", "--remember");
  const p5 = rs.readScopeFile(sb.lively)?.pending || {};
  check("L5 --remember 는 폴더를 끈다(제외 목록 · 세션 표식 아님)", r5.code === 0 && (p5.exclude_add || []).includes(dir) && !rs.sessionOff("sw-1", fd) && !decide(sb, dir).inScope, JSON.stringify({ p5, out: r5.out }));
  const r6 = run({}, "off", "--remember", sb.home);
  check("L6 기억시킬 때는 홈도 받는다 — 거의 모든 폴더가 꺼진다는 것을 알린다", r6.code === 0 && ((rs.readScopeFile(sb.lively)?.pending || {}).exclude_add || []).includes(sb.home) && r6.out.includes("거의 모든 폴더"), r6.out);
}
// ══ CLI 5b — 코덱스 셸의 «이 세션» (kit/cli/lively.mjs shellSession) ═════════════════════════════════════════
//  사양: 코덱스는 셸 명령마다 CODEX_SESSION_ID(뿌리 세션 id)·CODEX_THREAD_ID(그 스레드)를 싣는다(codex-rs core/src/exec_env.rs @rust-v0.172.0).
//   훅은 훅 입력의 session_id(= 뿌리 세션 id)로 세션을 가르므로 CLI 도 그 값으로 표식을 세워야 같은 세션이 꺼진다.
//   표: ① 뿌리 스레드 셸(둘이 같음) → 그 id ② 서브에이전트 셸(둘이 다름) → CODEX_SESSION_ID ③ CODEX_SESSION_ID 없는 옛 판 → CODEX_THREAD_ID
//   ④ 클로드·코덱스 env 가 둘 다(상속) → stamp(LIVELY_HARNESS) 없으면 클로드 · codex 면 코덱스(repo-worktree-core sessionKey 와 같은 순서)
//   ⑤ 결과 문구의 손잡이는 그 하네스 것($lively-mode) ⑥ 켜기(on)도 같은 세션 — 꺼 둔 동안 확인 · --yes
{
  const sb = sandbox(); const dir = sb.mk("anywhere-cx"); const fd = sb.lively;
  setScope(sb.lively, "anywhere", [], null, { exclude_roots: [], org: { work_roots: [], exclude_roots: [] } });
  const run = (extra, ...a) => { const r = spawnSync(process.execPath, [join(CLI, "lively.mjs"), ...a], { env: childEnv(sb, dir, { LIVELY_TOKEN: "", LIVELY_GATEWAY_URL: "", CLAUDE_CODE_SESSION_ID: "", ...NO_SHELL_SESSION, ...extra }), encoding: "utf8", timeout: 20000 }); return { code: r.status ?? -1, out: String(r.stdout || "") + String(r.stderr || "") }; };
  const x1 = run({ CODEX_SESSION_ID: "cx-root", CODEX_THREAD_ID: "cx-root" }, "off");
  check("CX1 코덱스 셸 — --session 없이 이 세션을 끈다(셸의 CODEX_SESSION_ID = 훅 입력 session_id)", x1.code === 0 && rs.sessionOff("cx-root", fd) && !rs.readScopeFile(sb.lively)?.pending, x1.out);
  check("CX1b 결과 문구는 코덱스 손잡이($lively-mode)를 가리킨다", x1.out.includes("$lively-mode on") && !x1.out.includes("/lively-mode") && x1.out.includes("on --session cx-root"), x1.out);
  const x2 = run({ CODEX_SESSION_ID: "cx-root2", CODEX_THREAD_ID: "cx-child2" }, "off");
  check("CX2 서브에이전트 셸 — 스레드 id 가 아니라 뿌리 세션 id(훅이 보는 값)에 표식을 세운다", x2.code === 0 && rs.sessionOff("cx-root2", fd) && !rs.sessionOff("cx-child2", fd), x2.out);
  const x3 = run({ CODEX_THREAD_ID: "cx-old" }, "off");
  check("CX3 CODEX_SESSION_ID 가 없는 옛 코덱스 — CODEX_THREAD_ID 로 끈다", x3.code === 0 && rs.sessionOff("cx-old", fd), x3.out);
  const x4 = run({ CLAUDE_CODE_SESSION_ID: "cl-mix", CODEX_SESSION_ID: "cx-mix" }, "off");
  check("CX4 클로드·코덱스 env 가 둘 다면(상속) stamp 없을 때 클로드 것 — 종전 그대로", x4.code === 0 && rs.sessionOff("cl-mix", fd) && !rs.sessionOff("cx-mix", fd), x4.out);
  const x5 = run({ CLAUDE_CODE_SESSION_ID: "cl-mix2", CODEX_SESSION_ID: "cx-mix2", LIVELY_HARNESS: "codex" }, "off");
  check("CX5 띄운 하네스가 코덱스(LIVELY_HARNESS=codex)면 코덱스 것 — 상속된 클로드 id 를 끄지 않는다", x5.code === 0 && rs.sessionOff("cx-mix2", fd) && !rs.sessionOff("cl-mix2", fd), x5.out);
  const x6 = run({ CODEX_SESSION_ID: "cx-root" }, "on");
  check("CX6 코덱스 세션 다시 켜기 — 꺼 둔 동안의 대화도 올라간다고 먼저 멈춘다(종료 3 · 표식 그대로)", x6.code === 3 && x6.out.includes("꺼 둔 동안의 대화도") && rs.sessionOff("cx-root", fd), x6.out);
  const x7 = run({ CODEX_SESSION_ID: "cx-root" }, "on", "--yes");
  check("CX6b --yes 로 다시 켠다(표식 걷힘 · 폴더 목록 그대로)", x7.code === 0 && !rs.sessionOff("cx-root", fd) && !rs.readScopeFile(sb.lively)?.pending, x7.out);
  check("CX7 세션 id 꼴이 아닌 env 는 받지 않는다(종료 2 · 표식 없음)", run({ CODEX_SESSION_ID: "../x" }, "off").code === 2 && !existsSync(join(fd, "session-off", "..", "x")));
}

await withGateway(async (gw) => {
  //  사람에게 한 줄을 그리지 않는 화면(클로드 데스크톱 앱 — 진입점 claude-desktop 계열)에서는 AI 가 첫 답에 대신 말하게 한다.
  const mk = () => { const sb = sandbox(); const work = sb.mk("work"); setScope(sb.lively, "work_folders", [work]); return { sb, work }; };
  const said = async (env, opt = {}) => { const { sb, work } = mk(); return ctxOf(jsonOf(await startIn(sb, work, gw, { env, ...opt }))).includes("이 대화에서 한 번만"); };
  check("J11 데스크톱 앱(진입점 claude-desktop · local-agent)에서는 AI 에게 «첫 답 끝에 한 줄» 을 시킨다", (await said({ CLAUDE_CODE_ENTRYPOINT: "claude-desktop" })) && (await said({ CLAUDE_CODE_ENTRYPOINT: "local-agent" })));
  check("J11b 터미널(cli)은 화면이 그리므로 시키지 않는다", !(await said({ CLAUDE_CODE_ENTRYPOINT: "cli" })));
  check("J11c 진입점을 모르거나 재지 않은 화면(VS Code 확장)은 종전대로 시키지 않는다", !(await said({ CLAUDE_CODE_ENTRYPOINT: "" })) && !(await said({ CLAUDE_CODE_ENTRYPOINT: "claude-vscode" })));
  check("J11d 사람 없이 도는 실행(sdk-cli · 무인)은 시키지 않는다", !(await said({ CLAUDE_CODE_ENTRYPOINT: "sdk-cli" })) && !(await said({ CLAUDE_CODE_ENTRYPOINT: "claude-desktop", CLAUDE_CODE_SESSION_ATTENDED: "0" })));
  check("J11e 압축 뒤 다시 도는 시작 훅은 되풀이시키지 않는다", !(await said({ CLAUDE_CODE_ENTRYPOINT: "claude-desktop" }, { source: "compact" })));
  check("J11f 코덱스는 진입점 env 와 무관하다(시키지 않는다)", !(await said({ CLAUDE_CODE_ENTRYPOINT: "claude-desktop" }, { args: ["--harness", "codex"] })));
});
await withGateway(async (gw) => {
  const sb = sandbox(); const work = sb.mk("work"); setScope(sb.lively, "work_folders", [work]);
  const c = ctxOf(jsonOf(await startIn(sb, work, gw, { env: { LIVELY_MODE: "readonly" } })));
  check("J10 읽기전용 배너는 맨 앞을 지키고 켜짐 안내는 그 뒤 · 회사 맥락 앞이다",
    c.startsWith("## ⚠ 읽기전용 세션") && c.indexOf("## 라이블리 읽기전용") > 0 && c.indexOf("## 라이블리 읽기전용") < c.indexOf("LATE-CTX"), c.slice(0, 200));
});
await withGateway(async (gw) => {
  const sb = sandbox(); const work = sb.mk("work"); setScope(sb.lively, "work_folders", [work]);
  const j = jsonOf(await startIn(sb, work, gw));
  check("J9 세션 맥락 주입을 끈 조직 — 사람에게 한 줄은 남기고 AI 안내·맥락은 넣지 않는다", String(j?.systemMessage || "").includes("켜져 있습니다") && ctxOf(j) === "", JSON.stringify(j).slice(0, 300));
}, { hooks: { session_preload: false }, context: "LATE-CTX" });

// ══ 어댑터 — 세션 폴더를 훅에 LIVELY_SESSION_DIR 로 넘기나(스텁 훅이 받은 env 로 잰다) ════════
function adapterSandbox() {
  const sb = sandbox(); const hooks = join(sb.lively, "hooks"); const cap = join(sb.root, "cap.log");
  mkdirSync(hooks, { recursive: true });
  for (const f of ["session-preload.mjs", "sync-harness-assets.mjs", "run-custom.mjs", "work-flag.mjs", "stop-writeback-gate.mjs"]) {
    writeFileSync(join(hooks, f), `import { appendFileSync } from "node:fs";\n`
      + `appendFileSync(${JSON.stringify(cap)}, JSON.stringify({ f: ${JSON.stringify(f)}, dir: process.env.LIVELY_SESSION_DIR || "" }) + "\\n");\n`
      + `process.stdin.resume(); process.stdin.on("end", () => process.exit(0)); setTimeout(() => process.exit(0), 2000);\n`);
  }
  const seen = () => { try { return readFileSync(cap, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  return { sb, seen };
}
import { readFileSync } from "node:fs";
for (const [name, file, event, payload] of [
  ["A1 안티그래비티", "antigravity-adapter.mjs", "PreInvocation", (d) => ({ conversationId: "c1", invocationNum: 0, workspacePaths: [d] })],
  ["A2 그록", "grok-adapter.mjs", "SessionStart", (d) => ({ sessionId: "g1", cwd: d, source: "startup" })],
  ["A3 커서(작업 공간 첫 폴더가 이벤트 cwd 보다 먼저)", "cursor-adapter.mjs", "sessionStart", (d) => ({ session_id: "u1", workspace_roots: [d], cwd: "/elsewhere" })],
]) {
  const { sb, seen } = adapterSandbox(); const dir = sb.mk("ws", "repo");
  try {
    execFileSync(process.execPath, [join(HERE, file), event], { input: JSON.stringify(payload(dir)), env: childEnv(sb, dir, { CLAUDE_PROJECT_DIR: "" }), encoding: "utf8", timeout: 30000 });
  } catch { /* 어댑터는 fail-open 이다 — 결과는 스텁 기록으로 잰다 */ }
  const pre = seen().find((x) => x.f === "session-preload.mjs");
  check(`${name} 어댑터가 시작 훅에 세션 폴더를 넘긴다`, pre?.dir === dir, JSON.stringify(seen()));
}

// ══ 설치·제거 — 조직 목록의 ~ 줄 · «여기 연결» 커맨드 꼴 · 사용자 파일 보존 · 제거 대칭 ══════════
import { pathToFileURL } from "node:url";
const SETUP = join(HERE, "..", "setup");
function inChild(sb, code) {
  const out = execFileSync(process.execPath, ["--input-type=module", "-e",
    `const ui = await import(${JSON.stringify(pathToFileURL(join(SETUP, "user-install.mjs")).href)});\n`
    + `const un = await import(${JSON.stringify(pathToFileURL(join(SETUP, "user-uninstall.mjs")).href)});\n${code}`],
  { env: childEnv(sb, sb.home, { LIVELY_HOME: sb.home }), encoding: "utf8", timeout: 30000, cwd: sb.root });
  return JSON.parse(out.trim().split("\n").pop());
}
{
  const sb = sandbox(); const x = join(sb.home, "x", "deep"); mkdirSync(x, { recursive: true });
  inChild(sb, `ui.seedWorkRoots(["~/x", "/abs/y"]); console.log("{}");`);
  const lines = readFileSync(join(sb.lively, "work-roots"), "utf8").split("\n").map((l) => l.trim());
  setScope(sb.lively, "work_folders");
  check("I1 조직 목록의 `~/x` 줄은 펴지 않고 그대로 두어 그 컴퓨터 홈 아래 x 가 켜진다",
    lines.includes("~/x") && !lines.some((l) => l.includes("/~/")) && decide(sb, x).inScope, JSON.stringify(lines));
}
{
  const sb = sandbox();
  const r = inChild(sb, `console.log(JSON.stringify(Object.fromEntries(["claude","codex","cursor","frontmatter"].map((f) => [f, ui.connectCommandFiles({ format: f, shim: "/h/.lively/bin/lively", win: false })]))));`);
  const c = r.claude[0].text, x = r.codex[0].text, u = r.cursor[0].text;
  const once = (t) => t.split("$ARGUMENTS").length - 1 === 1;
  check("I2a 클로드 커맨드 — frontmatter·미리 허용·자리표시 한 번", c.startsWith("---\n") && c.includes("allowed-tools: Bash(lively on), ") && !c.includes("on:*") && once(c));
  const dc = r.claude.find((f) => f.id === "lively-disconnect").text;
  {
    //  스위치 하나(/lively-mode)의 미리 허용 — 닫는 쪽(off · readonly)과 상태 보기, 맨 `on` 까지. 꺼 둔 동안의 대화를 올리는 `--yes` 와
    //   그 아래 전부·영속인 `--remember`, 세션을 지목해 켜는 `on --session` 은 권한 확인을 거친다(미리 허용하지 않는다).
    const md = r.claude.find((f) => f.id === "lively-mode")?.text || "";
    const line = (md.split("\n").find((l) => l.startsWith("allowed-tools:")) || "").slice("allowed-tools:".length);
    const allowed = line.split(",").map((x) => x.trim()).filter(Boolean).sort();
    const want = ["mode", "on", "off", "off --session:*", "readonly", "readonly --session:*"].flatMap((t) => [`Bash(lively ${t})`, `Bash(/h/.lively/bin/lively ${t})`]).sort();
    check("I2m /lively-mode 의 미리 허용은 정확히 이 열두 꼴이다(--yes · --remember · on --session 없음)", JSON.stringify(allowed) === JSON.stringify(want) && !/--yes|--remember|on --session/.test(line), line);
    check("I2m2 본문은 세 상태의 명령과 «기억» 을 말한다 · 윈도·다른 하네스 꼴엔 미리 허용이 없다", ["`lively on`", "`lively off`", "`lively readonly`", "`lively mode`", "--remember", "$ARGUMENTS"].every((x) => md.includes(x))
      && ["codex", "cursor", "frontmatter"].every((f) => !(r[f].find((x) => x.id === "lively-mode")?.text || "x allowed-tools").includes("allowed-tools")), md.slice(0, 300));
  }
  check("I2a2 끄기 커맨드의 미리 허용은 «이 세션만» 까지다(off · off --session — --remember 는 권한 확인을 거친다)", dc.includes("Bash(lively off), Bash(lively off --session:*)") && !dc.includes("Bash(lively off:*)"), dc.slice(0, 300));
  check("I2b 코덱스 프롬프트 — frontmatter 없음(프롬프트로 새지 않게)·자리표시 한 번", !x.startsWith("---") && once(x));
  check("I2c 커서 커맨드 — 첫 줄이 제목", u.split("\n")[0] === r.cursor[0].text.split("\n")[0] && !u.startsWith("---") && u.split("\n")[0].includes("라이블리를 켭니다"));
}
{
  //  코덱스 0.170 은 커스텀 프롬프트가 없고(`/prompts:…` = Unrecognized command) 스킬이 `$이름` 으로 불린다 — 스킬 폴더 꼴로 깐다.
  const sb = sandbox();
  const r = inChild(sb, `console.log(JSON.stringify(ui.connectCommandFiles({ format: "skill", shim: "/h/.lively/bin/lively", win: false })));`);
  const d = r.find((f) => f.id === "lively-disconnect");
  check("I2d 코덱스 스킬 — <id>/SKILL.md · name 이 폴더 이름과 같다 · 끄기 명령 · 표식",
    d?.file === join("lively-disconnect", "SKILL.md") && d.text.startsWith('---\nname: "lively-disconnect"\ndescription: ') && !d.text.includes("$ARGUMENTS") && d.text.includes("lively off --remember") && d.text.includes("lively-managed: record-scope"), JSON.stringify(d));
  check("I2e 스킬 설명은 사람이 시켰을 때만 쓰라고 말한다(모델이 스스로 켜고 끄지 않게)", r.every((f) => /description: ".*사람이 요청했을 때만/.test(f.text)));
}
{
  const sb = sandbox(); const dir = join(sb.root, "skills"); mkdirSync(join(dir, "lively-disconnect"), { recursive: true });
  writeFileSync(join(dir, "lively-disconnect", "SKILL.md"), "내가 만든 스킬\n");
  const r = inChild(sb, `
    const { existsSync, readFileSync } = await import("node:fs");
    const d = ${JSON.stringify(dir)};
    ui.writeConnectCommands(d, "skill", "Codex");
    const afterWrite = { connect: existsSync(d + "/lively-connect/SKILL.md"), user: readFileSync(d + "/lively-disconnect/SKILL.md", "utf8") };
    un.removeConnectCommands(d, "Codex", { skill: true });
    console.log(JSON.stringify({ afterWrite, afterRemove: { connectDir: existsSync(d + "/lively-connect"), user: existsSync(d + "/lively-disconnect/SKILL.md") } }));`);
  check("I3c 스킬 설치 — 우리 스킬을 깔고 같은 이름의 사용자 스킬은 안 덮는다", r.afterWrite.connect && r.afterWrite.user === "내가 만든 스킬\n", JSON.stringify(r));
  check("I3d 스킬 제거 — 우리 스킬은 폴더째 걷고 사용자 스킬은 남긴다", !r.afterRemove.connectDir && r.afterRemove.user, JSON.stringify(r));
}
{
  const sb = sandbox(); const dir = join(sb.root, "cmds"); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "lively-disconnect.md"), "내가 만든 커맨드\n");
  const r = inChild(sb, `
    const { existsSync, readFileSync } = await import("node:fs");
    const d = ${JSON.stringify(dir)};
    ui.writeConnectCommands(d, "claude", "Claude");
    const afterWrite = { connect: existsSync(d + "/lively-connect.md"), user: readFileSync(d + "/lively-disconnect.md", "utf8") };
    un.removeConnectCommands(d, "Claude");
    console.log(JSON.stringify({ afterWrite, afterRemove: { connect: existsSync(d + "/lively-connect.md"), user: existsSync(d + "/lively-disconnect.md") } }));`);
  check("I3a 설치는 우리 커맨드를 깔고 같은 이름의 사용자 파일은 안 덮는다", r.afterWrite.connect && r.afterWrite.user === "내가 만든 커맨드\n", JSON.stringify(r));
  check("I3b 제거는 우리 표식이 있는 파일만 지운다", !r.afterRemove.connect && r.afterRemove.user, JSON.stringify(r));
}
{
  const mark = (f) => (readFileSync(join(SETUP, f), "utf8").match(/CONNECT_MARK = "([^"]+)"/) || [])[1];
  check("I4 설치·제거기의 커맨드 표식이 같은 글자다", !!mark("user-install.mjs") && mark("user-install.mjs") === mark("user-uninstall.mjs"));
}
{
  const kit = readFileSync(join(HERE, "record-scope.mjs"), "utf8"), srv = readFileSync(join(HERE, "..", "..", "src", "org", "store", "record-scope.ts"), "utf8");
  const num = (s, re) => Number((s.match(re) || [])[1]);
  check("K1 작업 폴더 상한(개수·길이)이 서버와 같다",
    num(kit, /MAX_ROOTS = (\d+)/) === num(srv, /MAX_WORK_ROOTS = (\d+)/) && num(kit, /MAX_ROOT_LEN = (\d+)/) === num(srv, /MAX_WORK_ROOT_LEN = (\d+)/) && num(kit, /MAX_ROOTS = (\d+)/) > 0);
}

// ══ CLI 2 — lively scope · 루트 통째 등록 거절 ═════════════════════════════════
{
  const sb = sandbox(); const dir = sb.mk("company");
  setScope(sb.lively, "work_folders", []);
  const env = childEnv(sb, dir, { LIVELY_TOKEN: "", LIVELY_GATEWAY_URL: "" });
  const run = (...a) => { try { execFileSync(process.execPath, [join(CLI, "lively.mjs"), ...a], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20000 }); return 0; } catch (e) { return e.status ?? -1; } };
  const c3 = run("scope", "anywhere");
  check("C3 ★ lively scope anywhere 는 거절한다(종료 2) — 방식은 조직이 정한다 · 사본도 판정도 그대로",
    c3 === 2 && rs.effectiveSettings(sb.lively)?.scope === "work_folders" && !rs.readScopeFile(sb.lively)?.pending && !decide(sb, dir).inScope, String(c3));
  const code = run("work-root", "add", "/");
  check("C4 / 를 통째로 등록하려 하면 거절한다(종료 2 · 목록 그대로)", code === 2 && !rs.effectiveSettings(sb.lively).work_roots.includes("/"), String(code));
}

// ══ CLI 4 — 방식에 맞춘 켜기·끄기(work-root add|remove) · 조직 줄 ═════════════════
{
  const sb = sandbox(); const ex = sb.mk("personal"); const dir = sb.mk("personal", "diary"); const other = sb.mk("company");
  setScope(sb.lively, "anywhere", [], null, { exclude_roots: [ex], org: { work_roots: [], exclude_roots: [] } });
  const env = childEnv(sb, other, { LIVELY_TOKEN: "", LIVELY_GATEWAY_URL: "" });
  //  CLI 의 안내(say)는 stderr 로 나간다 — 둘 다 모아 본다.
  const run = (...a) => { const r = spawnSync(process.execPath, [join(CLI, "lively.mjs"), ...a], { env, encoding: "utf8", timeout: 20000 }); return { code: r.status ?? -1, out: String(r.stdout || "") + String(r.stderr || "") }; };
  const r1 = run("work-root", "add", dir);
  check("C6 «어디서나» — 제외 폴더 아래에서 켜기는 바꾸지 않고 품은 제외 폴더를 알려 준다",
    r1.code === 0 && r1.out.includes(ex) && !rs.readScopeFile(sb.lively)?.pending && !decide(sb, dir).inScope, r1.out);
  const r2 = run("work-root", "add", ex);
  const p2 = rs.readScopeFile(sb.lively)?.pending || {};
  check("C7 «어디서나» — 제외 폴더 그 자체를 켜면 제외 목록에서 뺀다(오프라인 → pending · 판정 즉시 켬)",
    r2.code === 0 && (p2.exclude_remove || []).includes(ex) && decide(sb, dir).inScope, JSON.stringify({ p2, out: r2.out }));
  const r3 = run("work-root", "remove", other);
  const p3 = rs.readScopeFile(sb.lively)?.pending || {};
  check("C8 «어디서나» — 끄기는 제외 목록에 넣는다(판정 즉시 끔)", r3.code === 0 && (p3.exclude_add || []).includes(other) && !decide(sb, other).inScope, JSON.stringify(p3));
  const r9 = run("work-root", "remove", sb.home);
  check("C9 «어디서나» — 홈을 통째로 제외하는 것도 받는다(기억시키는 건 사람이 고른 것) · 거의 모든 폴더가 꺼진다고 알린다", r9.code === 0 && r9.out.includes("거의 모든 폴더") && !decide(sb, other).inScope, r9.out);
}
{
  //  조직 줄은 서버가 원래 글자로 견준다 — 이 컴퓨터에서 편 경로가 아니라 `~/company` 그대로 보내야 «이 컴퓨터에서 끔» 이 된다.
  const sb = sandbox(); const company = join(sb.home, "company"); mkdirSync(company, { recursive: true });
  writeFileSync(join(sb.lively, "work-roots"), "# 헤더\n~/company\n");
  setScope(sb.lively, "work_folders", ["~/company"], null, { org: { work_roots: ["~/company"], exclude_roots: [] } });
  const env = childEnv(sb, company, { LIVELY_TOKEN: "", LIVELY_GATEWAY_URL: "" });
  //  CLI 의 안내(say)는 stderr 로 나간다 — 둘 다 모아 본다.
  const run = (...a) => { const r = spawnSync(process.execPath, [join(CLI, "lively.mjs"), ...a], { env, encoding: "utf8", timeout: 20000 }); return { code: r.status ?? -1, out: String(r.stdout || "") + String(r.stderr || "") }; };
  const r = run("work-root", "remove", company);
  const p = rs.readScopeFile(sb.lively)?.pending || {};
  check("C10 조직 작업 폴더 끄기 — 원래 글자(~/company)를 보내고, 설치 파일 줄이 있어도 끔",
    r.code === 0 && (p.remove || []).includes("~/company") && !decide(sb, company).inScope && r.out.includes("조직"), JSON.stringify({ p, out: r.out }));
  const r2 = run("work-root", "add", company);
  check("C11 다시 켜기 — 판정 즉시 켬", r2.code === 0 && decide(sb, company).inScope, r2.out);
}

// ══ CLI 3 — `lively run` 이 띄운 하네스가 LIVELY_RUN=1 을 받는다(가짜 claude 가 받은 env 로 잰다) ═════════
if (!WIN) {
  //  가짜 하네스는 샌드박스 tmp 안에 둔다 — 테스트용 HostEffects(sandbox)는 샌드박스 홈·tmp 안의 실행 파일만 띄운다(lively.mjs has()).
  const sb = sandbox(); const dir = sb.mk("personal-run"); const bin = join(sb.tmp, "bin"); mkdirSync(bin, { recursive: true }); const got = join(sb.root, "run-env.txt");
  writeFileSync(join(bin, "claude"), `#!/bin/sh\nprintf '%s' "$LIVELY_RUN" > ${JSON.stringify(got)}\n`, { mode: 0o755 });
  try {
    execFileSync(process.execPath, [join(CLI, "lively.mjs"), "run", "--normal", "--harness", "claude"], {
      env: { ...childEnv(sb, dir, { LIVELY_TOKEN: "", LIVELY_GATEWAY_URL: "" }), PATH: `${bin}:${process.env.PATH}` }, cwd: dir,
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 20000 });
  } catch { /* 하네스 종료 코드는 관심 밖 — 받은 env 로 잰다 */ }
  let v = null; try { v = readFileSync(got, "utf8"); } catch { /* 안 불림 */ }
  check("C5 lively run 이 띄운 하네스는 LIVELY_RUN=1 을 받는다(라이블리가 띄운 세션)", v === "1", String(v));
}

// ══ 세션 모드 — 세션 안에서 읽기전용으로 바꾸기(상민님 2026-11-25) ═══════════════════════════════════
//  손잡이는 /lively-mode 하나(on · off · readonly). off 는 «이 세션만 끄기» 그 자체이고, readonly 는 표식 session-mode/<id> 다.
{
  const sb = sandbox(); const fd = sb.lively;
  check("M1 envMode — 띄울 때 정한 모드(LIVELY_MODE · 옛 불리언 · LIVELY_OFF)",
    rs.envMode({}) === "normal" && rs.envMode({ LIVELY_MODE: " ReadOnly " }) === "readonly" && rs.envMode({ LIVELY_READONLY: "1" }) === "readonly"
    && rs.envMode({ LIVELY_MODE: "incognito" }) === "incognito" && rs.envMode({ LIVELY_OFF: "1" }) === "incognito" && rs.envMode({ LIVELY_INCOGNITO: "1", LIVELY_MODE: "readonly" }) === "incognito"
    && rs.envMode({ LIVELY_MODE: "잡값" }) === "normal");
  check("M2 읽기전용 표식 — 세우고 · 읽고 · 걷는다(세션 id 꼴이 아니면 안 받는다)",
    !rs.sessionReadonly("m-1", fd) && rs.markSessionReadonly("m-1", fd) && rs.sessionReadonly("m-1", fd) && !rs.sessionReadonly("m-2", fd)
    && !rs.markSessionReadonly("../x", fd) && rs.clearSessionReadonly("m-1", fd) && !rs.sessionReadonly("m-1", fd));
  rs.markSessionReadonly("m-ro", fd); rs.markSessionOff("m-off", fd); rs.markSessionReadonly("m-both", fd); rs.markSessionOff("m-both", fd);
  const now = (sid, env = {}) => rs.sessionModeNow({ env, sid, lively: fd });
  check("M3 sessionModeNow — 띄울 때 모드와 표식 중 더 닫힌 쪽 · 어디서 정했는지(from)",
    JSON.stringify([now("m-none"), now("m-ro"), now("m-off"), now("m-both")]) === JSON.stringify([{ mode: "normal", from: "" }, { mode: "readonly", from: "mark" }, { mode: "incognito", from: "mark" }, { mode: "incognito", from: "mark" }]),
    JSON.stringify([now("m-none"), now("m-ro"), now("m-off"), now("m-both")]));
  check("M3b 읽기전용으로 연 세션은 표식이 있어도 «연 때 정한 것» 이다(프록시·게이트웨이가 막는 종전 경로) · 꺼 둔 표식은 그보다 닫힌다",
    now("m-ro", { LIVELY_MODE: "readonly" }).from === "env" && now("m-none", { LIVELY_MODE: "readonly" }).mode === "readonly" && now("m-off", { LIVELY_MODE: "readonly" }).mode === "incognito"
    && now("m-ro", { LIVELY_OFF: "1" }).mode === "incognito");
  check("M3c 훅 입력의 세션 id 로도 읽는다", rs.sessionModeNow({ env: {}, input: { session_id: "m-ro" }, lively: fd }).mode === "readonly" && rs.sessionModeNow({ env: {}, input: null, lively: fd }).mode === "normal");
  check("M4 스위치 이름 — 클로드 /lively-mode · 코덱스 $lively-mode", rs.modeHint("claude") === "/lively-mode" && rs.modeHint("codex") === "$lively-mode" && rs.connectHint("claude") === "/lively-mode on" && rs.disconnectHint("codex") === "$lively-mode off");
}
{
  //  러너 — 세션 안에서 읽기전용으로 바꾼 세션의 «쓰는 라이블리 도구» 를 막는다. 무엇이 쓰는 도구인지는 게이트웨이가 정한다:
  //   읽기전용 헤더로 받은 tools/list 에 있는 도구(가짜 게이트웨이는 probe_tool 하나)만 통과한다.
  const mk = (sid) => { const sb = sandbox(); const work = sb.mk("work"); setScope(sb.lively, "work_folders", [work]); if (sid) rs.markSessionReadonly(sid, sb.lively); return { sb, work }; };
  const tool = (sid, name) => ({ session_id: sid, hook_event_name: "PreToolUse", tool_name: name, tool_input: {} });
  const dec = (o) => jsonOf(o)?.hookSpecificOutput?.permissionDecision;
  const why = (o) => String(jsonOf(o)?.hookSpecificOutput?.permissionDecisionReason || "");
  {
    const { sb, work } = mk("r1");
    const env = (gw, extra = {}) => childEnv(sb, work, { LIVELY_TOKEN: "tk", LIVELY_GATEWAY_URL: gw, ...extra });
    const { w, r, l, b, reqs } = await withGateway(async (gw, h, q) => ({
      w: await runHook("run-custom.mjs", ["PreToolUse"], env(gw), tool("r1", "mcp__lively__knowledge_save")),
      r: await runHook("run-custom.mjs", ["PreToolUse"], env(gw), tool("r1", "mcp__lively__probe_tool")),
      l: await runHook("run-custom.mjs", ["PreToolUse"], env(gw), tool("r1", "mcp__lively-local__lively_local_repo_list")),
      b: await runHook("run-custom.mjs", ["PreToolUse"], env(gw), tool("r1", "Bash")), reqs: q }));
    check("R1 읽기전용으로 바꾼 세션 — 쓰는 라이블리 도구는 막는다(deny · 도구 이름과 되돌리는 손잡이를 말한다)", dec(w) === "deny" && why(w).includes("읽기전용") && why(w).includes("knowledge_save") && why(w).includes("/lively-mode on"), w);
    check("R1b 읽는 라이블리 도구 · 로컬 조작 도구 · 그 밖의 도구는 막지 않는다", dec(r) !== "deny" && dec(l) !== "deny" && dec(b) !== "deny", JSON.stringify({ r, l, b }));
    const mcp = reqs.filter((x) => x.url === "/mcp");
    check("R1c 판정 목록은 게이트웨이에 읽기전용 헤더로 한 번만 묻는다(그 뒤는 사본)", mcp.length === 1 && mcp[0].headers["x-lively-mode"] === "readonly" && mcp[0].headers.authorization === "Bearer tk", JSON.stringify(mcp.map((x) => x.headers["x-lively-mode"])));
    //  코덱스의 세션 폴더는 훅 입력의 cwd 다(CLAUDE_PROJECT_DIR 를 안 본다) — 안 실으면 시험을 돌린 자리로 판정이 샌다.
    const cx = await withGateway(async (gw) => runHook("run-custom.mjs", ["PreToolUse", "--harness", "codex"], env(gw), { ...tool("r1", "mcp__lively__knowledge_save"), cwd: work }));
    check("R1d 코덱스도 같은 꼴로 막고 $lively-mode 를 가리킨다", dec(cx) === "deny" && why(cx).includes("$lively-mode on"), cx);
    const other = await withGateway(async (gw) => runHook("run-custom.mjs", ["PreToolUse"], env(gw), tool("r1-other", "mcp__lively__knowledge_save")));
    check("R1e 같은 폴더의 다른 세션은 막지 않는다(대조군 — 세션에만 걸린다)", dec(other) !== "deny", other);
    const opened = await withGateway(async (gw, h) => { const o = await runHook("run-custom.mjs", ["PreToolUse"], env(gw, { LIVELY_MODE: "readonly" }), tool("r1", "mcp__lively__knowledge_save")); return { o, mcp: h.filter((u) => u === "/mcp").length }; });
    check("R1f 읽기전용으로 연 세션은 러너가 판정하지 않는다(프록시·게이트웨이가 막는 종전 경로 — 목록 조회 0)", dec(opened.o) !== "deny" && opened.mcp === 0, JSON.stringify(opened));
  }
  {
    const { sb, work } = mk("r2");
    const o = await runHook("run-custom.mjs", ["PreToolUse"], childEnv(sb, work, { LIVELY_TOKEN: "tk", LIVELY_GATEWAY_URL: "http://127.0.0.1:1" }), tool("r2", "mcp__lively__probe_tool"));
    check("R2 판정 목록을 못 받았고 사본도 없으면 닫는 쪽으로 막는다(이유를 말한다)", dec(o) === "deny" && why(o).includes("확인하지 못해"), o);
  }
  {
    //  조직 훅(자식 프로세스)은 env 로 연 읽기전용과 같은 신호(LIVELY_MODE=readonly)를 본다 — 대화 업로드 같은 훅이 종전 판정 그대로 비켜선다.
    const src = `process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "MODE=" + (process.env.LIVELY_MODE || "none") + "/" + (process.env.LIVELY_READONLY || "0") } }));`;
    const reply = { hooks: [{ id: "h-mode", name: "h-mode", event: "UserPromptSubmit", enabled: true, source_code: src, content_hash: createHash("sha256").update(src).digest("hex"), timeout_sec: 10 }], context: "LATE-CTX" };
    const { sb, work } = mk("r3");
    const env = (gw) => childEnv(sb, work, { LIVELY_TOKEN: "tk", LIVELY_GATEWAY_URL: gw });
    const ro = await withGateway(async (gw) => runHook("run-custom.mjs", ["UserPromptSubmit"], env(gw), prompt("r3")), reply);
    const on = await withGateway(async (gw) => runHook("run-custom.mjs", ["UserPromptSubmit"], env(gw), prompt("r3-other")), reply);
    check("R3 읽기전용으로 바꾼 세션의 조직 훅은 LIVELY_MODE=readonly 를 본다 · 다른 세션은 아니다(대조군)", ro.includes("MODE=readonly/1") && on.includes("MODE=none/0"), JSON.stringify({ ro: ro.slice(0, 200), on: on.slice(0, 200) }));
  }
  await withGateway(async (gw) => {
    //  시작 훅 — 읽기전용으로 바꿔 둔 세션을 이어 열면 읽기전용 배너(맨 앞)와 지금 상태 한 줄이 뜬다.
    const { sb, work } = mk("s-ro");
    const j = jsonOf(await runHook("session-preload.mjs", [], childEnv(sb, work, { LIVELY_TOKEN: "tk", LIVELY_GATEWAY_URL: gw, LIVELY_HOME: "" }), { session_id: "s-ro", cwd: work, hook_event_name: "SessionStart", source: "resume" }));
    const c = ctxOf(j);
    check("R4 읽기전용으로 바꿔 둔 세션을 이어 열면 — 한 줄이 readonly 와 on | off 를, 맥락 맨 앞은 읽기전용 배너(부르면 막힌다)",
      String(j?.systemMessage || "") === "[라이블리] 읽기전용입니다(readonly · 기록 안 함) · 바꾸려면 /lively-mode on | off" && c.startsWith("## ⚠ 읽기전용 세션") && c.includes("부르면 거절됩니다") && c.includes("/lively-mode on") && c.indexOf("## 라이블리 읽기전용") < c.indexOf("LATE-CTX"), JSON.stringify(j).slice(0, 400));
    const { sb: sb2, work: w2 } = mk("");
    const j2 = jsonOf(await runHook("session-preload.mjs", [], childEnv(sb2, w2, { LIVELY_TOKEN: "tk", LIVELY_GATEWAY_URL: gw, LIVELY_HOME: "", LIVELY_MODE: "readonly" }), { session_id: "s-env", cwd: w2, hook_event_name: "SessionStart", source: "startup" }));
    check("R4b 읽기전용으로 연 세션 — 한 줄이 on 을 가리키지 않는다 · 배너는 종전 문구(tools/list 에 없음)",
      String(j2?.systemMessage || "") === "[라이블리] 읽기전용으로 연 세션입니다(기록 안 함) · 끄려면 /lively-mode off" && ctxOf(j2).includes("tools/list 에 없음"), JSON.stringify(j2).slice(0, 300));
  });
  {
    //  친 말 보고(last-prompt)는 읽기전용에서 안 보낸다 — 서버는 이 세션의 모드를 모르므로 훅이 유일한 문이다.
    const { sb, work } = mk("r5");
    const send = async (sid) => withGateway(async (gw, h) => { await runHook("work-flag.mjs", [], childEnv(sb, work, { LIVELY_TOKEN: "tk", LIVELY_GATEWAY_URL: gw, LIVELY_HOME: "", LIVELY_SESSION_ID: "box-r5" }), { ...prompt(sid), cwd: work }); return h.slice(); });
    const ro = await send("r5"), on = await send("r5-other");
    check("R5 읽기전용으로 바꾼 세션은 친 말(last-prompt)을 보내지 않는다 · 다른 세션은 보낸다(대조군)", !ro.some((u) => u.includes("/last-prompt")) && on.some((u) => u.includes("/last-prompt")), JSON.stringify({ ro, on }));
  }
}

// ══ CLI 6 — 스위치의 셋째 상태: lively readonly (이 세션만 · on 으로 되돌린다) ═════════════════════════
{
  const sb = sandbox(); const dir = sb.mk("work-ro"); const fd = sb.lively;
  setScope(sb.lively, "work_folders", [dir]);
  const run = (extra, ...a) => { const r = spawnSync(process.execPath, [join(CLI, "lively.mjs"), ...a], { env: childEnv(sb, dir, { LIVELY_TOKEN: "", LIVELY_GATEWAY_URL: "", CLAUDE_CODE_SESSION_ID: "", ...NO_SHELL_SESSION, ...extra }), encoding: "utf8", timeout: 20000 }); return { code: r.status ?? -1, out: String(r.stdout || "") + String(r.stderr || "") }; };
  const S = { CLAUDE_CODE_SESSION_ID: "ro-1" };
  check("P1 세션을 모르면 바꾸지 않는다(종료 2)", run({}, "readonly").code === 2 && !rs.sessionReadonly("ro-1", fd));
  const p2 = run(S, "readonly");
  check("P2 lively readonly — 이 세션을 읽기전용으로(표식) · 결과가 무엇이 멈추는지와 되돌리는 법을 말한다",
    p2.code === 0 && rs.sessionReadonly("ro-1", fd) && !rs.sessionOff("ro-1", fd) && p2.out.includes("읽기전용으로 바꿨습니다") && p2.out.includes("쓰는 도구") && p2.out.includes("on --session ro-1") && p2.out.includes("이 세션에만 적용"), p2.out);
  check("P2b 두 번 불러도 같다(이미 읽기전용)", run(S, "readonly").code === 0 && rs.sessionReadonly("ro-1", fd));
  check("P2c --session 으로 준 세션도 바꾼다(코덱스) · 세션 id 꼴이 아니면 안 받는다", run({}, "readonly", "--session", "ro-2").code === 0 && rs.sessionReadonly("ro-2", fd) && run({}, "readonly", "--session", "../x").code === 2);
  const p3 = run(S, "readonly", "--remember");
  check("P3 읽기전용은 기억시킬 수 없다(종료 2 · 폴더 목록 그대로)", p3.code === 2 && p3.out.includes("기억시킬 수 없습니다") && run(S, "readonly", dir).code === 2 && !rs.readScopeFile(sb.lively)?.pending, p3.out);
  const st = run(S, "mode");
  check("P4 lively mode(인자 없음)는 이 세션의 지금 상태도 말한다", st.code === 0 && st.out.includes("이 세션") && st.out.includes("readonly") && st.out.includes("이 세션 안에서 바꿈") && run({}, "mode", "--session", "ro-2").out.includes("readonly"), st.out);
  const dm = run(S, "mode", "readonly", "--session", "ro-1");
  check("P4b lively mode <모드> --session 은 받지 않는다 — 기본 모드를 조용히 바꾸지 않는다(종료 2 · ~/.lively/mode 없음)", dm.code === 2 && dm.out.includes("lively on | off | readonly") && !existsSync(join(fd, "mode")), dm.out);
  const p5 = run(S, "on");
  check("P5 읽기전용 세션을 켜려 하면 먼저 멈춘다 — 읽기전용 동안의 대화도 올라간다(종료 3 · 표식 그대로)", p5.code === 3 && p5.out.includes("읽기전용 동안의 대화도") && rs.sessionReadonly("ro-1", fd), p5.out);
  const p6 = run(S, "on", "--yes");
  check("P5b --yes 로 다시 켠다(표식 걷힘 · 폴더 목록 그대로)", p6.code === 0 && !rs.sessionReadonly("ro-1", fd) && !rs.readScopeFile(sb.lively)?.pending && run(S, "mode").out.includes("on(켜짐)"), p6.out);
  run(S, "readonly"); const p7 = run(S, "off");
  check("P6 읽기전용 → off — 상태는 하나만 남는다(꺼짐 표식만)", p7.code === 0 && rs.sessionOff("ro-1", fd) && !rs.sessionReadonly("ro-1", fd), p7.out);
  const p8 = run(S, "readonly");
  check("P6b off → 읽기전용 — 확인 없이 올린다(대화 업로드는 여전히 없다) · 꺼짐 표식은 걷힌다", p8.code === 0 && rs.sessionReadonly("ro-1", fd) && !rs.sessionOff("ro-1", fd), p8.out);
  const p9 = run({ CLAUDE_CODE_SESSION_ID: "ro-env", LIVELY_MODE: "readonly" }, "on");
  check("P7 읽기전용으로 연 세션은 세션 안에서 on 으로 못 바꾼다(종료 2 · 폴더 등록으로 새지 않는다)", p9.code === 2 && p9.out.includes("읽기전용으로 열었습니다") && !rs.readScopeFile(sb.lively)?.pending, p9.out);
  check("P7b 읽기전용으로 연 세션에 readonly 는 «이미» 다(표식을 세우지 않는다)", run({ CLAUDE_CODE_SESSION_ID: "ro-env", LIVELY_MODE: "readonly" }, "readonly").code === 0 && !rs.sessionReadonly("ro-env", fd));
  const out = sb.mk("personal-ro");
  const p10 = spawnSync(process.execPath, [join(CLI, "lively.mjs"), "readonly"], { env: childEnv(sb, out, { LIVELY_TOKEN: "", LIVELY_GATEWAY_URL: "", CLAUDE_CODE_SESSION_ID: "ro-out" }), encoding: "utf8", timeout: 20000 });
  check("P8 꺼져 있는 폴더(작업 폴더 밖)에서는 읽기전용으로 못 바꾼다 — 먼저 폴더를 켜야 한다", p10.status === 2 && !rs.sessionReadonly("ro-out", fd), String(p10.stdout) + String(p10.stderr));
  //  코덱스 셸 — 같은 레일을 CODEX_SESSION_ID 로(CLI 5b 머리말).
  const CX = { CODEX_SESSION_ID: "cx-ro", CODEX_THREAD_ID: "cx-ro-thread" };
  const p11 = run(CX, "readonly");
  check("P9 코덱스 셸 — --session 없이 이 세션을 읽기전용으로(뿌리 세션 id 에 표식) · 손잡이는 $lively-mode",
    p11.code === 0 && rs.sessionReadonly("cx-ro", fd) && !rs.sessionReadonly("cx-ro-thread", fd) && p11.out.includes("$lively-mode on") && !p11.out.includes("/lively-mode"), p11.out);
  const p12 = run(CX, "mode");
  check("P9b lively mode(인자 없음)가 코덱스 세션의 지금 상태를 말한다", p12.code === 0 && p12.out.includes("이 세션") && p12.out.includes("readonly") && p12.out.includes("$lively-mode on | off | readonly"), p12.out);
  check("P9c 클로드 세션의 상태 문구는 종전 그대로(/lively-mode)", run(S, "mode").out.includes("(AI 세션 안에서는 /lively-mode on | off | readonly)"));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
