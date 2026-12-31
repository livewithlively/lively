// 실행 세션 DB 소속 기반 자동 프로젝트 생성 E2E — 가짜 게이트웨이 + 실제 훅 프로세스.
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { offlineLivelyEnv } from "../testlib/os-sandbox.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.join(here, "examples", "project-auto-bind.org-hook.mjs");
let pass = 0;
const ok = (name) => { pass++; console.log(`ok  ${name}`); };

async function bodyOf(req) {
  let text = "";
  for await (const chunk of req) text += chunk;
  try { return JSON.parse(text || "{}"); } catch { return {}; }
}

async function startGateway() {
  const states = new Map();
  const revisions = new Map();
  const hits = [];
  const deleted = [];
  const failBindOnce = new Set();
  const refuseProjects = new Set();   // 이 프로젝트로의 바인딩은 403(공개범위 밖)
  let nextProject = 100;
  const create = { bindInline: false, hang: false };   // 새 게이트웨이 = 만들면서 붙인다 · hang = 응답을 돌려주지 않는다
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://test");
    const session = String(req.headers["x-lively-session"] || "");
    const body = await bodyOf(req);
    hits.push({ method: req.method, path: url.pathname, session, body, content: url.searchParams.get("content"), room: url.searchParams.get("room") });
    res.setHeader("content-type", "application/json");

    const context = /^\/api\/ui\/execution-sessions\/([^/]+)\/project-context$/.exec(url.pathname);
    if (req.method === "GET" && context) {
      const sid = decodeURIComponent(context[1]);
      const projectId = states.get(sid) ?? null;
      const revision = revisions.get(sid) ?? (projectId == null ? 0 : 1);
      res.writeHead(200); res.end(JSON.stringify({ found: revisions.has(sid) || projectId != null, project_id: projectId, revision })); return;
    }
    if (req.method === "POST" && url.pathname === "/api/ui/v6/projects") {
      const id = nextProject++;
      if (create.bindInline) { states.set(session, id); revisions.set(session, (revisions.get(session) ?? 0) + 1); }
      if (create.hang) return;
      if (create.bindInline) { res.writeHead(200); res.end(JSON.stringify({ project: { id }, bound: true })); return; }
      res.writeHead(200); res.end(JSON.stringify({ project: { id } })); return;
    }
    const bind = /^\/api\/ui\/terminal\/sessions\/([^/]+)\/project$/.exec(url.pathname);
    if (req.method === "POST" && bind) {
      const sid = decodeURIComponent(bind[1]);
      if (failBindOnce.delete(sid)) { res.writeHead(500); res.end("{}"); return; }
      if (refuseProjects.has(Number(body.projectId))) { res.writeHead(403); res.end(JSON.stringify({ error: "공개범위 밖" })); return; }
      states.set(sid, Number(body.projectId));
      revisions.set(sid, (revisions.get(sid) ?? 0) + 1);
      res.writeHead(200); res.end(JSON.stringify({ ok: true })); return;
    }
    const del = /^\/api\/ui\/v6\/projects\/(\d+)\/delete$/.exec(url.pathname);
    if (req.method === "POST" && del) {
      deleted.push(Number(del[1]));
      res.writeHead(200); res.end(JSON.stringify({ ok: true })); return;
    }
    res.writeHead(404); res.end("{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, base: `http://127.0.0.1:${server.address().port}`, states, revisions, hits, deleted, failBindOnce, refuseProjects, create };
}

async function runHook(cwd, base, env, prompt = "이 작업을 실제 코드로 구현하고 테스트까지 완료해줘", input = {}) {
  const child = spawn(process.execPath, [HOOK], {
    cwd,
    env: { ...process.env, ...offlineLivelyEnv(), LIVELY_TOKEN: "test-token", LIVELY_GATEWAY_URL: base, LIVELY_HOME: cwd,
      LIVELY_SESSION_ID: "", CODEX_THREAD_ID: "", CODEX_SESSION_ID: "", CLAUDE_SESSION_ID: "", ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.end(JSON.stringify({ cwd, prompt, ...input }));
  let out = ""; child.stdout.on("data", (chunk) => { out += chunk; });
  const code = await new Promise((resolve) => child.on("exit", resolve));
  assert.equal(code, 0, `훅은 항상 exit 0 — 실제 ${code}`);
  return out;
}

const flagPath = (sid, revision = 0) => path.join(os.tmpdir(), "lively-hooks", `${sid}.${revision}.projauto`);

async function main() {
  const gw = await startGateway();
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "lively-autobind-"));
  const sids = [];
  const sid = (suffix) => { const id = `box-e2e-${process.pid}-${suffix}`; sids.push(id); return id; };
  try {
    {
      const s = sid("create");
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s });
      assert.match(out, /프로젝트 #100/);
      assert.equal(gw.states.get(s), 100);
      const calls = gw.hits.filter((h) => h.session === s);
      assert.deepEqual(calls.map((h) => `${h.method} ${h.path}`), [
        `GET /api/ui/execution-sessions/${s}/project-context`,
        "POST /api/ui/v6/projects",
        `POST /api/ui/terminal/sessions/${s}/project`,
      ]);
      assert.ok(String(calls[1].body.description).includes("첫 지시(원문)"));
      ok("미연결 관리 세션 → 프로젝트 생성·DB 바인딩");
    }
    {
      const s = sid("bound"); gw.states.set(s, 77);
      const before = gw.hits.length;
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s });
      assert.equal(out, "");
      assert.equal(gw.hits.length - before, 1);
      //  #6793 — 붙었나만 본다: 본문(AGENTS.md)을 청하지 않는다. 청하면 서버가 매 지시마다 AGENTS.md 를 다시 맞추고 읽어 보낸다(매니지드 0.99초).
      assert.equal(gw.hits[gw.hits.length - 1].content, "0", "프로젝트 문맥을 본문까지 청했다");
      ok("이미 연결된 세션 → 생성 없음 · 문맥은 본문 없이(content=0) 묻는다");
    }
    {
      // 본문까지 받아 project-agents-inject 와 나눌 때는 그 훅이 전달할 수 있는 길이로 묻는다.
      const turn = path.join(root, "turn.json");
      for (const [harness, room] of [["", "8300"], ["claude", "8300"], ["cursor", "8300"], ["codex", "24576"]]) {
        const s = sid(`room-${harness || "none"}`); gw.states.set(s, 77);
        const ask = async () => { await runHook(root, gw.base, { LIVELY_SESSION_ID: s, LIVELY_HARNESS: harness, LIVELY_HOOK_TURN_FILE: turn }); const h = gw.hits.at(-1); return [h.room, h.content]; };
        assert.deepEqual(await ask(), [room, null], harness);
        assert.deepEqual(await ask(), [null, "0"], "본문을 싣는 훅이 없으면 다음 지시부터 본문을 청하지 않는다");
      }
      ok("본문을 나눠 쓸 때는 하네스가 전달할 수 있는 길이를 함께 알린다");
    }
    {
      const cwd = path.join(root, "marker"); await fsp.mkdir(path.join(cwd, ".lively"), { recursive: true });
      await fsp.writeFile(path.join(cwd, ".lively", "project.json"), JSON.stringify({ kind: "session", project_id: 999 }));
      const s = sid("marker");
      const out = await runHook(cwd, gw.base, { LIVELY_SESSION_ID: s });
      assert.match(out, /프로젝트 #101/);
      assert.equal(gw.states.get(s), 101);
      assert.deepEqual((await fsp.readdir(cwd)).sort(), [".lively"]);
      ok("cwd의 구 session marker를 무시하고 DB만 판정");
    }
    {
      const native = `thread-${process.pid}-codex`;
      const execution = `codex-${native}`; sids.push(execution);
      const out = await runHook(root, gw.base, { LIVELY_HARNESS: "codex" }, undefined, { session_id: native });
      assert.match(out, /프로젝트 #102/);
      assert.equal(gw.states.get(execution), 102);
      assert.ok(gw.hits.filter((h) => h.session === execution).length >= 3);
      ok("외부 Codex stdin session_id → codex-* 실행 ID로 생성·바인딩");
    }
    {
      const s = sid("retry"); gw.failBindOnce.add(s);
      const out1 = await runHook(root, gw.base, { LIVELY_SESSION_ID: s });
      assert.equal(out1, "");
      assert.deepEqual(gw.deleted.slice(-1), [103]);
      assert.equal(fs.existsSync(flagPath(s)), false, "실패 플래그는 되돌려 다음 턴 재시도");
      const out2 = await runHook(root, gw.base, { LIVELY_SESSION_ID: s });
      assert.match(out2, /프로젝트 #104/);
      assert.equal(gw.states.get(s), 104);
      ok("바인딩 실패 → 생성 프로젝트 보상 삭제·다음 턴 재시도");
    }
    {
      const s = sid("detach");
      const first = await runHook(root, gw.base, { LIVELY_SESSION_ID: s });
      assert.match(first, /프로젝트 #105/);
      assert.equal(gw.revisions.get(s), 1);
      gw.states.set(s, null); gw.revisions.set(s, 2);
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s });
      assert.match(out, /프로젝트 #106/);
      assert.equal(gw.states.get(s), 106);
      assert.equal(gw.revisions.get(s), 3);
      ok("detach 뒤 새 revision → 이전 single-flight 플래그와 무관하게 다시 자동 생성");
    }
    {
      // 짧은 지시도 만든다(2026-08-25 상민님 지적): 종전 12자 게이트는 짧은 말만 오가는 세션을 **영영 미연결**로 남겼다.
      //  귀속은 기본값이고, 짧은 제목은 정련이 고친다.
      const s = sid("short");
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s }, "계속");
      assert.match(out, /프로젝트 #\d+/);
      assert.ok(Number(gw.states.get(s)) > 0, "짧은 지시로도 바인딩된다");
      ok("짧은 지시 → 그래도 생성·바인딩(제목은 정련이 고친다)");
    }
    {
      // 슬래시·뱅·주입물은 여전히 미룬다 — 사람의 지시가 아니다. 플래그를 안 써야 다음 프롬프트에 다시 본다.
      const s = sid("slash");
      const before = gw.hits.length;
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s }, "/status");
      assert.equal(out, ""); assert.equal(gw.hits.length, before);
      assert.equal(fs.existsSync(flagPath(s)), false, "플래그를 소모하면 다음 실질 지시에서 못 만든다");
      const out2 = await runHook(root, gw.base, { LIVELY_SESSION_ID: s }, "이제 진짜 지시를 준다");
      assert.match(out2, /프로젝트 #\d+/, "미룬 뒤 다음 프롬프트에서 만든다");
      ok("슬래시 커맨드 → 미룸(플래그 미소모) · 다음 실질 지시에서 생성");
    }
    {
      // 하네스 미지정(외부 Claude Code) + stdin session_id → claude-* 실행 ID 로 생성·바인딩(러너 규약: 미지정=claude).
      const native = `thread-${process.pid}-claude`;
      const execution = `claude-${native}`; sids.push(execution);
      const out = await runHook(root, gw.base, {}, undefined, { session_id: native });
      // ⚠ id 를 박지 않는다 — 앞 행이 몇 개를 만들었는지에 따라 번호가 밀린다(행을 더할 때마다 깨지는 자리였다).
      assert.match(out, /프로젝트 #\d+/);
      assert.ok(Number(gw.states.get(execution)) > 0, "그 실행 ID 로 바인딩됐다");
      ok("하네스 미지정 + stdin session_id → claude-* 실행 ID로 생성·바인딩");
    }
    // ── #1979 항목4 — **위탁(task) 세션은 프로젝트를 만들지 않는다.** ────────────────────────────
    //  🔴 이 가드가 없어서 실제로 났던 일(프로덕션 실측 2026-08-25~27): 위탁 워커(spawnTaskSession)는 자기
    //   LIVELY_SESSION_ID 를 제대로 실어 **정상 세션으로** 뜨는데, 그 세션의 첫 프롬프트가 **서버가 조립한
    //   시스템 프롬프트**라 이 훅이 사람의 첫 지시로 오인했다. 배치 1회 = 프로젝트 1개:
    //     #2019 «이 사람이 방금 라이블리에 올린 파일 목록입니다…» · #2123 «도메인맵 미분류 매핑»
    //     #2152 «내 컴퓨터 자료 증류 배치»  ← 10분 주기 증류 크론만으로 하루 100건대
    //  단언은 **부작용**으로 한다: 게이트웨이 요청이 한 건도 없어야 한다(문구 대조가 아니라 관측 가능한 효과).
    {
      const s = sid("task-ws");
      const before = gw.hits.length;
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s, LIVELY_TASK_WS: "/tmp/lively-task-ws-e2e" });
      assert.equal(out, "", "위탁 세션엔 아무것도 주입하지 않는다");
      assert.equal(gw.hits.length - before, 0, "위탁 세션은 게이트웨이를 **한 번도** 부르지 않는다(조회조차 안 한다)");
      assert.equal(gw.states.get(s), undefined, "위탁 세션에 프로젝트가 붙으면 안 된다");
      ok("★위탁 세션(LIVELY_TASK_WS) → 프로젝트 생성 0 · 게이트웨이 요청 0");
    }
    // 대조군 — 같은 조건에서 표식만 빼면 **종전대로 생성된다**. 이게 없으면 위 단언이 vacuous 하다
    //  (훅이 다른 이유로 죽어도 '요청 0건'은 참이 되므로).
    {
      const s = sid("task-ws-control");
      const before = gw.hits.length;
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s });
      assert.match(out, /프로젝트 #\d+/, "대조군은 종전대로 프로젝트를 만든다");
      assert.ok(gw.hits.length - before >= 3, "대조군은 조회·생성·바인딩을 실제로 부른다");
      assert.ok(Number(gw.states.get(s)) > 0);
      ok("대조군(표식 없음) — 종전대로 생성·바인딩(가드가 일반 세션을 안 건드린다)");
    }
    // 경계 — 빈 값·공백은 표식이 아니다. env 를 ""로 지우는 배선(runHook 의 기본값)이 실수로 가드를 켜면
    //  **모든 세션이 프로젝트를 잃는다**. 그 자리를 못박는다.
    for (const [label, val] of [["빈 문자열", ""], ["공백만", "   "]]) {
      const s = sid(`task-ws-empty-${val.length}`);
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s, LIVELY_TASK_WS: val });
      assert.match(out, /프로젝트 #\d+/, `LIVELY_TASK_WS=${label} 은 표식이 아니다 — 종전대로 생성돼야 한다`);
      ok(`경계 — LIVELY_TASK_WS ${label} 은 위탁 표식이 아니다`);
    }
    // 이미 프로젝트에 바인딩된 위탁(delegate_run 등)은 **종전에도** 아무 일도 안 했다 — 가드가 그 동작을
    //  바꾸지 않는지 본다(의도된 바인딩을 깨지 않는다는 근거).
    {
      const s = sid("task-ws-bound"); gw.states.set(s, 88);
      const before = gw.hits.length;
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s, LIVELY_TASK_WS: "/tmp/lively-task-ws-e2e" });
      assert.equal(out, "");
      assert.equal(gw.states.get(s), 88, "이미 붙은 소속은 그대로다");
      assert.equal(gw.hits.length - before, 0);
      ok("명시 바인딩된 위탁 — 소속 유지, 아무 변화 없음");
    }
    // ── 비대화형 Claude Code(`claude -p` · Agent SDK)는 프로젝트를 만들지 않는다. ─────────────────
    //  크론·SessionEnd 훅이 띄우는 `claude -p` 는 LIVELY_SESSION_KIND 를 달고 오지 않아 사람 세션으로 떨어졌고,
    //  그 첫 프롬프트(스크립트가 조립한 지시문)로 실행 1회마다 프로젝트 1개가 생겼다
    //  (실측 2026-08-30~09-29 한 조직: 자동 생성 2,510건 중 1,467건이 이 경로).
    //  Claude Code 는 비대화형 실행에 CLAUDE_CODE_ENTRYPOINT=sdk-cli(SDK 는 sdk-ts·sdk-py)를 싣는다.
    for (const ep of ["sdk-cli", "sdk-ts", "sdk-py"]) {
      const s = sid(`headless-${ep}`);
      const before = gw.hits.length;
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s, CLAUDE_CODE_ENTRYPOINT: ep });
      assert.equal(out, "");
      assert.equal(gw.hits.length - before, 0, `${ep} 세션은 게이트웨이를 부르지 않는다`);
      assert.equal(gw.states.get(s), undefined);
      ok(`★비대화형(CLAUDE_CODE_ENTRYPOINT=${ep}) → 프로젝트 생성 0 · 게이트웨이 요청 0`);
    }
    // 부모 사람 세션의 kind=human 을 상속한 자식 `claude -p` 도 비대화형이다 — entrypoint 가 kind 보다 먼저다.
    {
      const s = sid("headless-inherit-human");
      const before = gw.hits.length;
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s, LIVELY_SESSION_KIND: "human", CLAUDE_CODE_ENTRYPOINT: "sdk-cli" });
      assert.equal(out, "");
      assert.equal(gw.hits.length - before, 0);
      ok("kind=human 을 상속한 비대화형 자식 → 그래도 생성 0");
    }
    // 대조군 — 대화형 entrypoint(cli·IDE·데스크톱)는 종전대로 만든다.
    for (const ep of ["cli", "claude-vscode", "claude-desktop"]) {
      const s = sid(`interactive-${ep}`);
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s, CLAUDE_CODE_ENTRYPOINT: ep });
      assert.match(out, /프로젝트 #\d+/, `${ep} 는 대화형 — 종전대로 생성돼야 한다`);
      assert.ok(Number(gw.states.get(s)) > 0);
      ok(`대조군 — 대화형(CLAUDE_CODE_ENTRYPOINT=${ep}) → 종전대로 생성·바인딩`);
    }

    // ── `lively run <프로젝트#>` 로 연 세션은 새 프로젝트를 만들지 않고 그 프로젝트에 붙는다 ──────────────
    //  신고(2026-11-30): `lively run 12345` 로 열어도 세션이 12345 가 아니라 첫 지시로 만든 임시 프로젝트에 붙는다.
    //   work.mjs 는 그 프로젝트 폴더에서 하네스를 띄울 뿐 DB 소속을 쓰지 않았고, 이 훅은 DB 소속만 봐서 «미연결» 로 판정했다.
    //  단언은 부작용으로 한다 — 프로젝트 생성 요청(POST /api/ui/v6/projects)이 **없어야** 하고 소속이 그 번호여야 한다.
    const created = (s) => gw.hits.filter((h) => h.session === s && h.method === "POST" && h.path === "/api/ui/v6/projects").length;
    {
      const native = `thread-${process.pid}-run`;
      const execution = `claude-${native}`; sids.push(execution);
      const out = await runHook(root, gw.base, { LIVELY_RUN_PROJECT: "4242" }, undefined, { session_id: native });
      assert.equal(gw.states.get(execution), 4242, "lively run 이 고른 프로젝트에 붙는다");
      assert.equal(created(execution), 0, "임시 프로젝트를 만들지 않는다");
      assert.match(out, /프로젝트 #4242/);
      assert.deepEqual(gw.hits.filter((h) => h.session === execution).map((h) => `${h.method} ${h.path}`), [
        `GET /api/ui/execution-sessions/${execution}/project-context`,
        `POST /api/ui/terminal/sessions/${execution}/project`,
      ]);
      // 다음 턴 — 이미 붙었으니 조회 한 번으로 끝난다.
      const before = gw.hits.length;
      assert.equal(await runHook(root, gw.base, { LIVELY_RUN_PROJECT: "4242" }, undefined, { session_id: native }), "");
      assert.equal(gw.hits.length - before, 1);
      ok("★lively run <프로젝트#> 세션 → 새 프로젝트 0 · 그 프로젝트에 바인딩");
    }
    {
      // 첫 입력이 슬래시 커맨드여도 붙인다 — 붙일 프로젝트가 정해져 있어 제목 재료(사람의 지시)를 기다릴 까닭이 없다.
      const s = sid("run-slash");
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s, LIVELY_RUN_PROJECT: "4243" }, "/status");
      assert.equal(gw.states.get(s), 4243);
      assert.equal(created(s), 0);
      assert.match(out, /프로젝트 #4243/);
      ok("lively run 세션의 첫 입력이 슬래시 커맨드 → 그래도 그 프로젝트에 바인딩");
    }
    {
      // 사람이 일부러 뗀 세션(소속 행은 있고 프로젝트만 없다)을 env 로 다시 끌어오지 않는다 — 종전 경로(새 프로젝트).
      const s = sid("run-detached"); gw.states.set(s, null); gw.revisions.set(s, 2);
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s, LIVELY_RUN_PROJECT: "4244" });
      assert.notEqual(gw.states.get(s), 4244, "뗀 세션을 lively run 의 프로젝트로 되돌리지 않는다");
      assert.equal(created(s), 1);
      assert.match(out, /프로젝트 #\d+/);
      ok("lively run 세션을 사람이 뗀 뒤 → 그 프로젝트로 되돌리지 않고 종전대로 새 프로젝트");
    }
    {
      // 서버가 거절(403)하면 종전 경로로 — 그리고 같은 거절을 매 턴 되묻지 않는다(표식).
      const s = sid("run-refused"); gw.refuseProjects.add(4245);
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s, LIVELY_RUN_PROJECT: "4245" });
      assert.equal(created(s), 1, "거절되면 종전대로 새 프로젝트를 만든다");
      assert.ok(Number(gw.states.get(s)) > 0 && gw.states.get(s) !== 4245);
      assert.match(out, /프로젝트 #\d+/);
      assert.equal(fs.existsSync(path.join(os.tmpdir(), "lively-hooks", `${s}.runbind-refused`)), true);
      ok("lively run 의 프로젝트에 못 붙임(403) → 종전대로 새 프로젝트 · 거절 표식");
    }
    {
      // 못 닿았으면(5xx) 이번 턴엔 아무것도 만들지 않는다 — 다음 프롬프트에 다시 붙인다.
      const s = sid("run-retry"); gw.failBindOnce.add(s);
      const out1 = await runHook(root, gw.base, { LIVELY_SESSION_ID: s, LIVELY_RUN_PROJECT: "4246" });
      assert.equal(out1, "");
      assert.equal(created(s), 0, "장애 때 임시 프로젝트로 빠지지 않는다");
      assert.equal(gw.states.get(s), undefined);
      const out2 = await runHook(root, gw.base, { LIVELY_SESSION_ID: s, LIVELY_RUN_PROJECT: "4246" });
      assert.equal(gw.states.get(s), 4246);
      assert.equal(created(s), 0);
      assert.match(out2, /프로젝트 #4246/);
      ok("lively run 바인딩이 장애(5xx)로 실패 → 생성 0 · 다음 턴에 그 프로젝트에 바인딩");
    }
    // 경계 — 숫자가 아닌 값·0·빈 값은 프로젝트 번호가 아니다. 종전대로 만든다(값을 지우는 배선이 실수로 분기를 켜지 않게).
    for (const [label, val] of [["빈 문자열", ""], ["0", "0"], ["숫자 아님", "abc"], ["음수", "-3"], ["경로", "12/../3"]]) {
      const s = sid(`run-junk-${label.length}-${val.length}`);
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s, LIVELY_RUN_PROJECT: val });
      assert.equal(created(s), 1, `LIVELY_RUN_PROJECT=${label} 은 프로젝트 번호가 아니다 — 종전대로 생성`);
      assert.match(out, /프로젝트 #\d+/);
      ok(`경계 — LIVELY_RUN_PROJECT ${label} → 종전대로 생성·바인딩`);
    }
    // 위탁·비대화형 세션은 lively run 표식이 상속돼도 붙이지 않는다(그 가드가 먼저다).
    {
      const s = sid("run-headless");
      const before = gw.hits.length;
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: s, LIVELY_RUN_PROJECT: "4247", CLAUDE_CODE_ENTRYPOINT: "sdk-cli" });
      assert.equal(out, ""); assert.equal(gw.hits.length - before, 0);
      ok("lively run 세션이 띄운 비대화형 자식 → 바인딩 0 · 게이트웨이 요청 0");
    }
    // ── 이어진 대화 · 만들면서 붙이기 · 주입 프롬프트 ──────────────────────────────────────────
    {
      const native = `thread-${process.pid}-fork`, execution = `claude-${native}`, parent = `claude-thread-${process.pid}-parent`;
      sids.push(execution, parent); gw.states.set(parent, 515);
      const out = await runHook(root, gw.base, {}, "계속해", { session_id: native, lively_parent_session: parent });
      assert.equal(gw.states.get(execution), 515, "원래 대화의 프로젝트를 잇는다");
      assert.equal(created(execution), 0);
      assert.match(out, /프로젝트 #515/);
      ok("★갈라진 대화 → 새 프로젝트 0 · 원래 대화의 프로젝트에 바인딩");
    }
    {
      const native = `thread-${process.pid}-orphan-fork`, execution = `claude-${native}`; sids.push(execution);
      await runHook(root, gw.base, {}, undefined, { session_id: native, lively_parent_session: `claude-thread-${process.pid}-nowhere` });
      assert.equal(created(execution), 1);
      ok("원래 대화가 미연결 → 종전대로 새 프로젝트");
    }
    {
      const s = sid("fork-detached"); gw.states.set(s, null); gw.revisions.set(s, 2); gw.states.set("claude-p2", 516);
      await runHook(root, gw.base, { LIVELY_SESSION_ID: s }, undefined, { lively_parent_session: "claude-p2" });
      assert.notEqual(gw.states.get(s), 516);
      ok("사람이 뗀 세션 → 원래 대화의 프로젝트로 되돌리지 않는다");
    }
    {
      const s = sid("injected"); const before = gw.hits.length;
      assert.equal(await runHook(root, gw.base, { LIVELY_SESSION_ID: s }, "Your claude.ai usage limit has reset. Continue", { lively_prompt_injected: true }), "");
      assert.equal(gw.hits.length, before);
      assert.equal(fs.existsSync(flagPath(s)), false);
      ok("하네스가 넣은 글 → 미룸(플래그 미소모)");
    }
    {
      gw.create.bindInline = true;
      const s = sid("inline");
      assert.match(await runHook(root, gw.base, { LIVELY_SESSION_ID: s }), /프로젝트 #\d+/);
      assert.equal(gw.hits.filter((h) => h.session === s && h.path.endsWith("/project")).length, 0, "이미 붙었으면 다시 붙이지 않는다");
      ok("게이트웨이가 만들면서 붙임 → 붙이기 요청 0");
      gw.create.hang = true;
      const t = sid("hang"), started = Date.now();
      const out = await runHook(root, gw.base, { LIVELY_SESSION_ID: t, LIVELY_HOOK_TIMEOUT_MS: "5000" });
      assert.ok(Date.now() - started < 5000, "러너가 끊기 전에 스스로 끝난다");
      assert.match(out, new RegExp(`프로젝트 #${gw.states.get(t)}`));
      gw.create.hang = false;
      assert.equal(await runHook(root, gw.base, { LIVELY_SESSION_ID: t }), "");
      assert.equal(created(t), 1, "응답을 못 받아도 두 번 만들지 않는다");
      ok("★만들기 응답이 늦어 끊김 → 붙은 프로젝트를 되물어 알리고, 다음 턴에 또 만들지 않는다");
      gw.create.bindInline = false;
    }
    console.log(`\n${pass} passed`);
  } finally {
    gw.server.close();
    for (const s of sids) for (let rev = 0; rev < 5; rev++) await fsp.rm(flagPath(s, rev), { force: true }).catch(() => {});
    for (const s of sids) await fsp.rm(path.join(os.tmpdir(), "lively-hooks", `${s}.runbind-refused`), { force: true }).catch(() => {});
    await fsp.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}

await main();
