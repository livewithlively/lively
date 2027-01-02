#!/usr/bin/env node
// @lively-test exclusive — 훅의 보고 요청은 1.2초에 끊긴다 · 가짜 게이트웨이가 그 안에 받아야 한다(혼자 돈다, scripts/test-runner-schedule.mjs).
// work-flag 세션 라이프사이클 보고 유닛테스트 (#1059) — 훅을 실제 프로세스로 띄우고, 스텁 게이트웨이가 받은
//  HTTP POST(부작용)로 단언한다. 로그 문자열이 아니라 **무엇이 어디로 나갔나**를 본다.
//   - SessionEnd(reason=prompt_input_exit·logout) → POST …/exited (정상종료 표시 → 복원목록 '종료됨' 구분)
//   - SessionEnd(reason=clear 등)               → POST 없음 (세션이 이어지므로 종료 아님)
//   - SessionStart                              → POST …/claude-uuid (정밀복원 매핑 — 편집·MCP 없는 대화도 잡히게)
//  실행: node kit/hooks/work-flag-lifecycle.test.mjs  (npm test 체인에 포함)
//  오프라인: 게이트웨이는 127.0.0.1 인프로세스 스텁. 실제 ~/.lively·/tmp 무접촉(샌드박스 HOME/TMPDIR).
//  ⚠ 인프로세스 스텁이 응답하려면 이벤트루프가 돌아야 하므로 훅은 **비동기 spawn**으로 띄운다(execFileSync 는 루프를 막아 못 받음).
import { mkdtempSync, rmSync, mkdirSync, existsSync, writeFileSync, appendFileSync, readdirSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sandboxEnv } from "../testlib/os-sandbox.mjs";   // HOME/TMPDIR 만으론 윈도우 격리가 안 된다(#1510)
import http from "node:http";

const HOOK = join(fileURLToPath(import.meta.url), "..", "work-flag.mjs");
const SANDBOX = mkdtempSync(join(tmpdir(), "wfl-test-"));
const HOME = join(SANDBOX, "home");
const TMP = join(SANDBOX, "tmp");
mkdirSync(join(HOME, ".lively"), { recursive: true });
mkdirSync(TMP, { recursive: true });

let pass = 0, fail = 0;
const ok = (name) => { pass++; console.log(`ok  ${name}`); };
const bad = (name, why) => { fail++; console.error(`FAIL ${name} — ${why}`); };

// 스텁 게이트웨이 — 받은 POST 를 기록. 각 요청의 (method, path, body) 를 남긴다.
let reqs = [];
let nextStatus = 200;   // 다음 응답 상태코드(실패 재시도 검증용 — 1회 쓰고 200 으로 복귀)
let nextMappingReply;
let holdBackgroundReport;
let slowMs = 0;         // 답이 이만큼 늦는다(먼 서버)
let slowMapping = 0;    // 대화 번호 보고의 답만 늦는다
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    reqs.push({ method: req.method, path: req.url, body, reportId: req.headers["x-lively-session-report"], session: req.headers["x-lively-session"], auth: req.headers.authorization });
    res.writeHead(nextStatus, { "content-type": "application/json" });
    nextStatus = 200;                       // 1회성 — 다음 요청은 정상
    if (holdBackgroundReport && req.url.endsWith("/active") && JSON.parse(body).bg === 1) {
      const hold = holdBackgroundReport;
      holdBackgroundReport = null;
      hold(() => res.end("{}"));
    } else if (req.url.endsWith("/claude-uuid")) {
      const reply = JSON.stringify(nextMappingReply ?? { ok: true });
      nextMappingReply = undefined;
      setTimeout(() => res.end(reply), slowMapping);
    } else if (slowMs) { const x = reqs.at(-1); setTimeout(() => { x.heard = !res.destroyed; res.end("{}"); }, slowMs); }
    else res.end("{}");
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const PORT = server.address().port;
const GW = `http://127.0.0.1:${PORT}`;

const BOX = "box-test-abcd1234";
let n = 0;
// 훅을 실제 프로세스로 실행하고(비동기), 스텁이 받은 요청 배열을 돌려준다.
function runHook(input, env = {}, resetRequests = true) {
  if (resetRequests) reqs = [];
  return new Promise((resolve) => {
    const cp = spawn(process.execPath, [HOOK], {
      env: {
        ...process.env, ...sandboxEnv({ home: HOME, tmp: TMP }),
        // 이 시험의 임시 포트로만 보고를 받는다. 외부 전송 등 다른 호스트 효과는 계속 막는다.
        LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox",
        LIVELY_OFF: "", LIVELY_HOOKS_OFF: "", LIVELY_MODE: "", LIVELY_READONLY: "", LIVELY_INCOGNITO: "",
        LIVELY_TOKEN: "test-token", LIVELY_GATEWAY_URL: GW,
        LIVELY_SESSION_ID: BOX, LIVELY_SESSION_ATTEMPT: "", LIVELY_SESSION_REPORT_ID: "",
        //  #6123 — 시험을 띄운 자리의 신호를 물려받지 않는다: 사람 세션(kind=human) 안의 `claude -p` 에서 이 시험을 돌리면 훅이
        //   «안쪽 실행» 으로 보고 보고를 끊어 시험 전부가 빨개진다(nested-run.mjs). 그 판정은 E23 이 env 를 직접 줘서 잰다.
        LIVELY_SESSION_KIND: "", LIVELY_HARNESS: "claude", CLAUDE_CODE_ENTRYPOINT: "", CLAUDE_CODE_SESSION_ATTENDED: "",
        ...env,
      },
      stdio: ["pipe", "ignore", "ignore"],
    });
    cp.stdin.write(JSON.stringify(input)); cp.stdin.end();
    cp.on("close", () => setImmediate(() => resolve(reqs.slice())));
    cp.on("error", () => resolve(reqs.slice()));
  });
}

// ── E1: SessionEnd(prompt_input_exit) → POST …/exited, /claude-uuid 미호출 ──
{
  const r = await runHook({ session_id: `u${++n}`, hook_event_name: "SessionEnd", reason: "prompt_input_exit" });
  const exited = r.filter((x) => x.method === "POST" && x.path === `/api/ui/terminal/sessions/${BOX}/exited`);
  const uuidCalls = r.filter((x) => x.path.endsWith("/claude-uuid"));
  if (exited.length === 1 && uuidCalls.length === 0) {
    let reason = null; try { reason = JSON.parse(exited[0].body).reason; } catch { /* */ }
    reason === "prompt_input_exit" ? ok("E1 SessionEnd(/exit) → POST /exited {reason}") : bad("E1 reason", `body=${exited[0].body}`);
  } else bad("E1 SessionEnd(/exit) → /exited", `exited=${exited.length} uuid=${uuidCalls.length} all=${JSON.stringify(r.map((x) => x.path))}`);
}

// ── E2: SessionEnd(logout) → POST …/exited ──
{
  const reportId = "01234567".repeat(4);
  const r = await runHook({ session_id: `u${++n}`, hook_event_name: "SessionEnd", reason: "logout" }, { LIVELY_SESSION_REPORT_ID: reportId });
  r.some((x) => x.method === "POST" && x.path === `/api/ui/terminal/sessions/${BOX}/exited` && x.reportId === reportId)
    ? ok("E2 SessionEnd(logout) → POST /exited") : bad("E2 logout", `paths=${JSON.stringify(r.map((x) => x.path))}`);
}

// ── E3: SessionEnd(clear) → POST 없음 (세션이 이어지므로 종료 아님) ──
{
  const r = await runHook({ session_id: `u${++n}`, hook_event_name: "SessionEnd", reason: "clear" });
  r.length === 0 ? ok("E3 SessionEnd(clear) → POST 0건") : bad("E3 clear", `예상 0건, 실제=${JSON.stringify(r.map((x) => x.path))}`);
}

// ── E4: SessionStart → POST …/claude-uuid {uuid:session_id}, /exited 미호출 (정밀복원 매핑, 회귀락) ──
{
  const sid = `s${++n}-uuid`;
  const r = await runHook({ session_id: sid, hook_event_name: "SessionStart", source: "startup" });
  const uuid = r.filter((x) => x.method === "POST" && x.path === `/api/ui/terminal/sessions/${BOX}/claude-uuid`);
  const exitedCalls = r.filter((x) => x.path.endsWith("/exited"));
  if (uuid.length === 1 && exitedCalls.length === 0) {
    let u = null; try { u = JSON.parse(uuid[0].body).uuid; } catch { /* */ }
    u === sid ? ok("E4 SessionStart → POST /claude-uuid {uuid}") : bad("E4 uuid", `body=${uuid[0].body}`);
  } else bad("E4 SessionStart → /claude-uuid", `uuid=${uuid.length} exited=${exitedCalls.length} all=${JSON.stringify(r.map((x) => x.path))}`);
}

// ── E4b(#1746): SessionStart 에 transcript_path 가 오면 그 경로도 함께 보고한다(대화창이 하네스 무관하게 파일을 찾는 근거) · 없으면 안 싣는다 ──
{
  const sid = `s${++n}-uuid`;
  const tp = "/tmp/x/.claude/projects/-tmp-work/" + sid + ".jsonl";
  const r = await runHook({ session_id: sid, hook_event_name: "SessionStart", source: "startup", transcript_path: tp });
  const uuid = r.filter((x) => x.method === "POST" && x.path === `/api/ui/terminal/sessions/${BOX}/claude-uuid`);
  let body = null; try { body = JSON.parse(uuid[0]?.body || "null"); } catch { /* */ }
  (uuid.length === 1 && body && body.uuid === sid && body.transcript_path === tp)
    ? ok("E4b SessionStart(transcript_path) → POST /claude-uuid {uuid, transcript_path}")
    : bad("E4b transcript_path 동반 보고", `calls=${uuid.length} body=${uuid[0]?.body}`);
  // 없으면 필드 자체가 없다(구 하네스·경로 미제공) — 서버가 규약으로 폴백한다.
  const sid2 = `s${++n}-uuid`;
  const r2 = await runHook({ session_id: sid2, hook_event_name: "SessionStart", source: "startup" });
  const u2 = r2.filter((x) => x.path.endsWith("/claude-uuid"));
  let b2 = null; try { b2 = JSON.parse(u2[0]?.body || "null"); } catch { /* */ }
  (u2.length === 1 && b2 && !("transcript_path" in b2)) ? ok("E4b 경로 없으면 transcript_path 필드 없음") : bad("E4b 경로 없음", `body=${u2[0]?.body}`);
}

// ── E5: SessionEnd(prompt_input_exit) 이지만 box-id 없음 → POST 없음(비-box 세션 fail-open) ──
{
  const r = await runHook({ session_id: `u${++n}`, hook_event_name: "SessionEnd", reason: "prompt_input_exit" }, { LIVELY_SESSION_ID: "" });
  r.length === 0 ? ok("E5 box-id 없음 → POST 0건") : bad("E5 no-box", `실제=${JSON.stringify(r.map((x) => x.path))}`);
}

// ── E6: 토큰 없음 → POST 없음(스톨 없이 fail-open) ──
{
  const r = await runHook({ session_id: `u${++n}`, hook_event_name: "SessionEnd", reason: "prompt_input_exit" }, { LIVELY_TOKEN: "" });
  // 토큰이 env 에도 없고 HOME/.lively/token 도 없으니 미전송.
  r.length === 0 ? ok("E6 토큰 없음 → POST 0건") : bad("E6 no-token", `실제=${JSON.stringify(r.map((x) => x.path))}`);
}

// ── E7: 같은 box + 같은 UUID 를 두 번 → 두 번째는 보고 없음(dedup 유지 — 핫패스에서 매번 fetch 하면 툴 사용이 느려진다) ──
{
  const sid = `dup${++n}`;
  const first = await runHook({ session_id: sid, hook_event_name: "SessionStart", source: "startup" });
  const second = await runHook({ session_id: sid, hook_event_name: "SessionStart", source: "startup" });
  const cnt = (r) => r.filter((x) => x.path.endsWith("/claude-uuid")).length;
  cnt(first) === 1 && cnt(second) === 0
    ? ok("E7 같은 (box,UUID) 는 1회만 보고")
    : bad("E7 dedup", `1차=${cnt(first)} 2차=${cnt(second)}`);
}

// ── E8: 같은 UUID + **다른 box-id** → 다시 보고한다 (복원 시나리오 — 이번 수정의 핵심) ──
//  복원(restore)은 같은 대화(UUID)를 새 box 로 이어받는다. dedup 키가 UUID 만이면 여기서 보고가 스킵돼
//  새 세션에 매핑이 안 붙고 → 그 세션을 다시 복원할 때 정밀 복원이 안 되고 후보 picker 로 떨어진다
//  (2026-07-28 실측 신고: 정밀 복원이 딱 한 번만 됨). 그래서 box 가 다르면 반드시 다시 보고해야 한다.
{
  const sid = `resumed${++n}`;
  const BOX2 = "box-test-99990000";
  const first = await runHook({ session_id: sid, hook_event_name: "SessionStart", source: "startup" });
  const afterRestore = await runHook({ session_id: sid, hook_event_name: "SessionStart", source: "resume" }, { LIVELY_SESSION_ID: BOX2 });
  const to = (r, box) => r.filter((x) => x.method === "POST" && x.path === `/api/ui/terminal/sessions/${box}/claude-uuid`);
  if (to(first, BOX).length === 1 && to(afterRestore, BOX2).length === 1) {
    let u = null; try { u = JSON.parse(to(afterRestore, BOX2)[0].body).uuid; } catch { /* */ }
    u === sid ? ok("E8 같은 UUID·새 box → 새 box 에 다시 보고(복원 매핑 승계)") : bad("E8 uuid", `body=${to(afterRestore, BOX2)[0].body}`);
  } else bad("E8 새 box 재보고", `1차(${BOX})=${to(first, BOX).length} 복원후(${BOX2})=${to(afterRestore, BOX2).length} all=${JSON.stringify(afterRestore.map((x) => x.path))}`);
}

// ── E9: PostToolUse → **활동 보고**(/active). 회수(F)가 이 시각을 본다 ─────────────────
// 종전엔 게이트웨이가 5분마다 pane 제목 스피너를 훔쳐보는 게 유일한 활동 관측이라, tick 사이에 짧게 끝나는
//  작업을 놓쳐 **도는 세션이 회수될 수 있었다**. 훅은 툴 사용마다 실제로 실행되므로 추측이 아니다.
{
  const r = await runHook({ session_id: `act${++n}`, hook_event_name: "PostToolUse", tool_name: "Edit" });
  const act = r.filter((x) => x.method === "POST" && x.path === `/api/ui/terminal/sessions/${BOX}/active`);
  act.length === 1 ? ok("E9 PostToolUse → POST /active(활동 보고)") : bad("E9 /active", `실제=${JSON.stringify(r.map((x) => x.path))}`);
}

// ── E10: 60초 스로틀 — 같은 세션의 다음 툴 사용은 보고하지 않는다(핫패스 부담) ──
{
  rmSync(join(TMP, "lively-hooks"), { recursive: true, force: true });   // 앞 케이스의 스로틀 플래그와 격리
  //  ⚠ 스로틀은 **box 단위**(`<boxId>.active`)다 — 세션(sid)이 달라도 같은 box 면 공유된다. 그게 의도다.
  const r1 = await runHook({ session_id: `thr${++n}`, hook_event_name: "PostToolUse", tool_name: "Edit" });
  const r2 = await runHook({ session_id: `thr${n}`, hook_event_name: "PostToolUse", tool_name: "Write" });
  const cnt = (r) => r.filter((x) => x.path.endsWith("/active")).length;
  cnt(r1) === 1 && cnt(r2) === 0 ? ok("E10 활동 보고는 60초 스로틀(연속 툴에 매번 안 쏜다)")
    : bad("E10 스로틀", `1차=${cnt(r1)} 2차=${cnt(r2)}`);
}

// ── E11: SessionStart 는 활동이 아니다 — /active 를 보내지 않는다(UUID 매핑만) ──
{
  rmSync(join(TMP, "lively-hooks"), { recursive: true, force: true });   // 스로틀 플래그 초기화
  const r = await runHook({ session_id: `st${++n}`, hook_event_name: "SessionStart", source: "startup" });
  const act = r.filter((x) => x.path.endsWith("/active"));
  const uuid = r.filter((x) => x.path.endsWith("/claude-uuid"));
  act.length === 0 && uuid.length === 1 ? ok("E11 SessionStart → UUID 만 보고(활동 보고 아님)")
    : bad("E11 SessionStart", `active=${act.length} uuid=${uuid.length}`);
}

// ── E12: UUID 보고가 **실패하면 재시도 가능**해야 한다 ──────────────────────────────
// 종전엔 성공·실패 무관하게 완료 플래그를 먼저 써서, 세션 시작 순간 게이트웨이가 잠깐 다운이면
//  **그 세션이 영구 무매핑**이 됐다(복원이 늘 후보 picker 로 떨어진다).
{
  rmSync(join(TMP, "lively-hooks"), { recursive: true, force: true });
  const sid = `retry${++n}`;
  nextStatus = 503;                                   // 1차 보고는 실패
  const r1 = await runHook({ session_id: sid, hook_event_name: "SessionStart", source: "startup" });
  const flagDir = join(TMP, "lively-hooks");
  const mapped = `${BOX}.${sid}.claude.mapped`;
  const doneAfterFail = existsSync(join(flagDir, mapped));
  // 쿨다운(60초)만 남아야 한다 — 완료 플래그가 있으면 영구 포기다.
  rmSync(join(flagDir, `${mapped}.try`), { force: true });   // 쿨다운 지난 상황을 흉내
  const r2 = await runHook({ session_id: sid, hook_event_name: "SessionStart", source: "resume" });
  const tried = (r) => r.filter((x) => x.path.endsWith("/claude-uuid")).length;
  if (!doneAfterFail && tried(r1) === 1 && tried(r2) === 1 && existsSync(join(flagDir, mapped))) {
    ok("E12 보고 실패는 영구 포기가 아니다 — 다음 기회에 재시도하고 성공하면 완료 표시");
  } else bad("E12 재시도", `실패후완료=${doneAfterFail} 1차=${tried(r1)} 2차=${tried(r2)} 최종완료=${existsSync(join(flagDir, mapped))}`);
}

// ── E12d(#6827): 뜰 때의 보고를 놓친 세션은 첫 말에서 다시 알린다 ────────────────────────
// 격리 실행의 세션은 서버가 행을 적기 전에 떠서 첫 보고가 404를 받는다. 종전엔 1분 동안 다시 알리지 않아, 그 사이 꺼진 세션은 어느 대화였는지 몰라
//  다시 열지 못했다. 도구를 쓸 때마다 묻지는 않는다. 다시 알릴 때는 더 기다린다 — 먼 서버는 1.2초 안에 연결하지 못해, 1분마다 1.2초씩 버리기만 했다.
{
  rmSync(join(TMP, "lively-hooks"), { recursive: true, force: true });
  const sid = `first${++n}`, flag = join(TMP, "lively-hooks", `${BOX}.${sid}.claude.mapped`);
  const uuids = async (event, extra = {}) => (await runHook({ session_id: sid, hook_event_name: event, ...extra })).filter((x) => x.path.endsWith("/claude-uuid")).length;
  nextStatus = 404;
  const born = await uuids("SessionStart", { source: "startup" }), tool = await uuids("PostToolUse", { tool_name: "Bash", tool_input: {} });
  const said = await uuids("UserPromptSubmit", { prompt: "해 줘" }), known = existsSync(flag), more = await uuids("UserPromptSubmit", { prompt: "하나 더" });
  JSON.stringify([born, tool, said, known, more]) === "[1,0,1,true,0]"
    ? ok("E12d ★ 뜰 때의 보고를 놓치면 첫 말에서 다시 알리고, 알렸으면 그만둔다") : bad("E12d 첫 말의 재보고", JSON.stringify({ born, tool, said, known, more }));

  const far = `far${++n}`, farFlag = join(TMP, "lively-hooks", `${BOX}.${far}.claude.mapped`);
  slowMapping = 1_600;
  await runHook({ session_id: far, hook_event_name: "SessionStart", source: "startup" });
  const missed = !existsSync(farFlag), old = new Date(Date.now() - 61_000);
  utimesSync(`${farFlag}.try`, old, old);              // 1분이 지났다
  await runHook({ session_id: far, hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: {} });
  slowMapping = 0;
  missed && existsSync(farFlag) ? ok("E12e ★ 먼 서버에는 다시 알릴 때 더 기다려 전한다") : bad("E12e 먼 서버", JSON.stringify({ missed, mapped: existsSync(farFlag) }));

  const word = `word${++n}`, wordFlag = join(TMP, "lively-hooks", `${BOX}.${word}.claude.mapped`);
  slowMapping = 1_600;
  await runHook({ session_id: word, hook_event_name: "SessionStart", source: "startup" });
  const none = !existsSync(wordFlag);
  await runHook({ session_id: word, hook_event_name: "UserPromptSubmit", prompt: "해 줘" });
  slowMapping = 0;
  none && existsSync(wordFlag) ? ok("E12f ★ 먼 서버에도 첫 말에서 전한다 — 첫 턴에 꺼져도 어느 대화였는지 안다") : bad("E12f 먼 서버의 첫 말", JSON.stringify({ none, mapped: existsSync(wordFlag) }));
}

// ══ #1221 실행 단계 보고 — 화면 스크래핑을 대체하는 주신호. 훅이 '무엇을' 보내는지가 계약의 전부다 ══════
const fresh = () => rmSync(join(TMP, "lively-hooks"), { recursive: true, force: true });   // 상태·스로틀 플래그 초기화
const states = (r) => r.filter((x) => x.method === "POST" && x.path === `/api/ui/terminal/sessions/${BOX}/active`)
  .map((x) => { try { return JSON.parse(x.body).state; } catch { return null; } });

// A copied Claude hook can run first on the same Codex event. Its rejection must leave the native hook free to report.
{
  fresh();
  const sid = `codex-mapping${++n}`;
  const flagDir = join(TMP, "lively-hooks");
  const codexFlag = join(flagDir, `${BOX}.${sid}.codex.mapped`);
  const start = { session_id: sid, hook_event_name: "SessionStart", source: "startup", transcript_path: `/tmp/.codex/sessions/rollout-${sid}.jsonl` };
  const codex = { LIVELY_HARNESS: "codex" };
  const reports = (requests) => requests.filter((x) => x.path.endsWith("/claude-uuid")).map((x) => JSON.parse(x.body).harness);

  nextMappingReply = { ok: false, ignored: "foreign-harness" };
  const ignored = reports(await runHook(start, { LIVELY_HARNESS: "claude" }));
  const confirmedForeign = readdirSync(flagDir).some((name) => name.endsWith(".mapped"));
  const cooling = reports(await runHook(start, { LIVELY_HARNESS: "claude" }));
  const native = reports(await runHook(start, codex));
  const confirmedNative = existsSync(codexFlag);
  const done = reports(await runHook(start, codex));
  if (ignored.join() === "claude" && !confirmedForeign && cooling.length === 0 && native.join() === "codex" && confirmedNative && done.length === 0) {
    ok("E12b 다른 하네스의 미적용 응답은 완료가 아니며 본 코덱스는 즉시 보고한다");
  } else bad("E12b 복사된 훅과 본 훅", JSON.stringify({ ignored, confirmedForeign, cooling, native, confirmedNative, done }));

  fresh();
  mkdirSync(flagDir, { recursive: true });
  writeFileSync(join(flagDir, `${BOX}.${sid}.mapped`), "");
  writeFileSync(join(flagDir, `${BOX}.${sid}.mapped.try`), "");
  const repair = reports(await runHook(start, codex));
  const repaired = reports(await runHook(start, codex));
  repair.join() === "codex" && existsSync(codexFlag) && repaired.length === 0
    ? ok("E12c 예전 완료 표식이 있는 세션도 수정 후 한 번 다시 보고한다")
    : bad("E12c 예전 표식 복구", JSON.stringify({ repair, repaired }));
}

// ── E13: 턴 시작(UserPromptSubmit) → busy ──────────────────────────────────────────
// 종전엔 '지금 작업 중'을 게이트웨이가 pane 제목의 브라유 스피너 글리프로 추측했다(UI 가 바뀌면 조용히 깨지고,
//  코덱스처럼 스피너를 안 그리는 하네스는 영영 안 잡힌다). 사용자가 프롬프트를 넣은 이 순간이 진짜 턴 시작이다.
{
  fresh();
  const r = await runHook({ session_id: `ph${++n}`, hook_event_name: "UserPromptSubmit", prompt_text: "안녕" });
  const s = states(r);
  s.length === 1 && s[0] === "busy" ? ok("E13 UserPromptSubmit → state=busy(턴 시작)") : bad("E13 busy", `실제=${JSON.stringify(s)}`);
}

// #6933 — 자리 이동 뒤 같은 입력의 뒤늦은 종료 신호를 구분한다. 예약 정보는 보내지 않는다.
{
  const submit = (attempt) => {
    fresh();
    return runHook({ session_id: `ph${++n}`, hook_event_name: "UserPromptSubmit", turn_id: "turn-01", prompt: "다시 처리해" },
      { LIVELY_SESSION_ATTEMPT: attempt, LIVELY_SEAT_RESERVATION: "not-for-reports" });
  };
  const reports = (rows) => rows.filter(r => /\/(active|last-prompt)$/.test(r.path)).map(r => JSON.parse(r.body));
  const moved = await submit("take-02"), pair = reports(moved);
  pair.length === 2 && pair.every(r => r.attempt_ref === "take-02") && !JSON.stringify(moved).includes("not-for-reports")
    ? ok("E13a 이동 뒤에는 공개 시도 번호만 두 보고에 싣는다") : bad("E13a 시도 번호", "단계와 입력 보고를 확인해 주세요");
  pair.length===2 && pair.every(r=>r.request_ref && r.input_ref===r.request_ref && r.request_ref.length===64) &&
    !JSON.stringify(moved).includes("turn-01")
      ? ok("E13a 같은 턴의 두 보고에는 원래 번호 대신 같은 요청 참조를 넣는다")
      : bad("E13a 요청별 독립 처리", "단계와 요청의 연결 번호가 다르거나 없습니다");
  fresh();
  const once = reports(await runHook({session_id:`ph${++n}`,hook_event_name:"UserPromptSubmit",turn_id:"one",
    prompt:"질문\n\n[이번 요청에만 적용할 답변 방식]\n비공개 형식"}));
  once.length===2 && once.some(r=>r.prompt==="질문" && /^[a-f0-9]{64}$/.test(r.response_ref)) &&
    !JSON.stringify(once).includes("비공개 형식") && !pair.some(r=>r.response_ref)
      ? ok("E13a 일회 답변 방식의 원문은 최근 입력으로 보고하지 않는다")
      : bad("E13a 요청 문구", "일회 문구를 원문으로 보내거나 적용 사실을 빠뜨렸습니다");
  const scheduledSession=`ph${++n}`,ref="schedule.06767b66-5802-4909-8afc-c651b3b2d1fb";
  fresh();
  const start = reports(await runHook({session_id:scheduledSession,hook_event_name:"UserPromptSubmit",prompt:`[예약 요청 ${ref}] 예약한 일`}));
  const end = reports(await runHook({session_id:scheduledSession,hook_event_name:"Stop"}));
  start.length===2 && end.length===1 && [...start,...end].every(r=>r.request_ref===ref && r.input_ref===ref)
    ? ok("E13a 본문이 같은 예약 작업도 해당 요청에만 처리 결과를 연결한다")
    : bad("E13a 예약 전달", "예약 보고가 원래 요청을 가리키지 않았습니다");
  !JSON.stringify([...start,...end]).includes("예약한 일") && start.every(r=>!r.prompt)
    ? ok("E13a 예약 지시와 역할 문구를 사용자 최근 입력으로 다시 보내지 않는다")
    : bad("E13a 예약 지시", "예약 전문은 실행 번호로 연결해야 합니다");
  const late=reports(await runHook({session_id:scheduledSession,hook_event_name:"Notification",notification_type:"idle_prompt"}));
  !late.some(r=>r.request_ref===ref) ? ok("E13a 끝난 예약의 요청 번호는 다음 단계에 붙이지 않는다")
    : bad("E13a 예약 마감","이미 끝난 요청으로 보고했습니다");
  const old = reports(await submit(""));
  old.length === 2 && old.every(r => !("attempt_ref" in r))
    ? ok("E13a 구판과 이동 전에는 시도 번호 없이 보고한다") : bad("E13a 구판", "구판 보고에 번호를 넣었습니다");
}

// ── E13b(#2197): UserPromptSubmit 은 **방금 친 말**도 함께 보고한다 — 사이드바 세션 행 둘째 줄의 정본 ──────
// /active 와 나란히 POST …/last-prompt {prompt}. claude 원조 이름은 prompt, 구 어댑터는 prompt_text — 둘 다 받는다.
//  빈 프롬프트는 안 보낸다(빈 줄을 정본으로 덮으면 잘 서 있던 줄이 사라진다). 다른 이벤트는 프롬프트가 아니다.
{
  const lp = (r) => r.filter((x) => x.method === "POST" && x.path === `/api/ui/terminal/sessions/${BOX}/last-prompt`)
    .map((x) => { try { return JSON.parse(x.body).prompt; } catch { return null; } });
  fresh();
  const r1 = await runHook({ session_id: `ph${++n}`, hook_event_name: "UserPromptSubmit", prompt: "  사이드바  고쳐 줘\n지금 " });
  const a = lp(r1);
  a.length === 1 && a[0] === "사이드바 고쳐 줘 지금" ? ok("E13b UserPromptSubmit → POST /last-prompt {prompt}(공백 접힘)") : bad("E13b prompt", `실제=${JSON.stringify(a)}`);
  states(r1).length === 1 ? ok("E13b /active 보고는 그대로 함께 간다") : bad("E13b active", `실제=${JSON.stringify(states(r1))}`);
  fresh();
  const r2 = await runHook({ session_id: `ph${++n}`, hook_event_name: "UserPromptSubmit", prompt_text: "옛 이름" });
  lp(r2)[0] === "옛 이름" ? ok("E13b prompt_text(구 어댑터 이름)도 받는다") : bad("E13b prompt_text", `실제=${JSON.stringify(lp(r2))}`);
  fresh();
  const r3 = await runHook({ session_id: `ph${++n}`, hook_event_name: "UserPromptSubmit", prompt: "   " });
  lp(r3).length === 0 ? ok("E13b 빈 프롬프트는 보내지 않는다") : bad("E13b empty", `실제=${JSON.stringify(lp(r3))}`);
  fresh();
  const r4 = await runHook({ session_id: `ph${++n}`, hook_event_name: "Stop", prompt: "x" });
  lp(r4).length === 0 ? ok("E13b 다른 이벤트에선 보내지 않는다(UserPromptSubmit 만)") : bad("E13b other-event", `실제=${JSON.stringify(lp(r4))}`);
  //  #5048 — 읽기전용·인코그니토(신·구 env)는 친 말을 보내지 않는다(서버에 저장되는 줄). 단계 보고(/active)는 내용이 없어 그대로 간다.
  for (const env of [{ LIVELY_MODE: "readonly" }, { LIVELY_MODE: "incognito" }, { LIVELY_MODE: " ReadOnly " }, { LIVELY_READONLY: "1" }, { LIVELY_INCOGNITO: "1" }]) {
    fresh();
    const r = await runHook({ session_id: `ph${++n}`, hook_event_name: "UserPromptSubmit", prompt: "기밀 지시" }, env);
    lp(r).length === 0 ? ok(`E13b ${JSON.stringify(env)} → /last-prompt 안 보냄`) : bad("E13b readonly", `${JSON.stringify(env)} 실제=${JSON.stringify(lp(r))}`);
    states(r).length === 1 ? ok(`E13b ${JSON.stringify(env)} → /active 는 그대로`) : bad("E13b readonly active", `${JSON.stringify(env)} 실제=${JSON.stringify(states(r))}`);
  }
  fresh();
  //  #6706 — 그 단계 보고에 quiet 를 싣는다. 세션 안에서 바꾼 읽기전용은 이 컴퓨터만 알아, 싣지 않으면 중앙이 이어받으려고 대화를 둔다. 도중에 바꾸면 같은 단계라도 다시 알린다.
  const quietOf = (r) => r.filter((x) => x.path.endsWith("/active")).map((x) => JSON.parse(x.body).quiet), qs = `ph${++n}`, ask = (more) => runHook({ session_id: qs, hook_event_name: "UserPromptSubmit", prompt: "x" }, more);
  const q = [quietOf(await ask({})), quietOf(await ask({ LIVELY_MODE: "readonly" })), quietOf(await ask({ LIVELY_MODE: "readonly" })), quietOf(await ask({}))];
  JSON.stringify(q) === JSON.stringify([[null], [true], [], [null]].map((x) => x.map((v) => v ?? undefined))) ? ok("E13b 읽기전용이면 단계 보고에 quiet 를 싣고, 바뀌면 바로 알린다") : bad("E13b quiet", JSON.stringify(q));
  const r5 = await runHook({ session_id: `ph${++n}`, hook_event_name: "UserPromptSubmit", prompt: "평소 지시" }, { LIVELY_MODE: "normal" });
  lp(r5)[0] === "평소 지시" ? ok("E13b 대조 — LIVELY_MODE=normal 은 종전대로 보낸다") : bad("E13b normal", `실제=${JSON.stringify(lp(r5))}`);
}

// ── E14: 턴 종료(Stop) → idle. **전이는 스로틀에 막히면 안 된다** ─────────────────────
// 같은 상태의 반복만 60초 스로틀 대상이다. 전이(busy→idle)가 막히면 끝난 세션이 계속 '작업 중'으로 보이고,
//  회수(F)도 그 세션을 영원히 보호한다 — 스로틀이 정보를 삼키는 가장 위험한 지점이라 여기서 못박는다.
{
  fresh();
  const r1 = await runHook({ session_id: `ph${++n}`, hook_event_name: "PostToolUse", tool_name: "Edit" });
  const r2 = await runHook({ session_id: `ph${n}`, hook_event_name: "Stop", stop_hook_active: false });
  const s1 = states(r1), s2 = states(r2);
  s1[0] === "busy" && s2.length === 1 && s2[0] === "idle"
    ? ok("E14 Stop → state=idle(턴 종료). 상태 전이는 60초 스로틀을 뚫는다")
    : bad("E14 전이", `busy=${JSON.stringify(s1)} idle=${JSON.stringify(s2)}`);
}

// ── E14b(#5964): 다른 훅이 막아 이어 간 턴의 끝(stop_hook_active)은 **같은 idle 이어도** 다시 보낸다 ────────────────
//  막힌 첫 Stop 이 idle 을 보냈고 게이트웨이는 그걸 «이어 간다» 로 버린다. 이어 간 말에 도구가 없으면 사이 busy 가 없어, 스로틀이
//   두 번째 idle 을 삼키면 그 턴의 «작업 끝» 이 영영 안 나간다. 이어 간 턴이 아닌 같은 idle 반복은 종전대로 스로틀한다(대조).
{
  fresh();
  await runHook({ session_id: `ph${++n}`, hook_event_name: "PostToolUse", tool_name: "Edit" });
  const r1 = await runHook({ session_id: `ph${n}`, hook_event_name: "Stop", stop_hook_active: false });
  const r2 = await runHook({ session_id: `ph${n}`, hook_event_name: "Stop", stop_hook_active: true });
  const r3 = await runHook({ session_id: `ph${n}`, hook_event_name: "Stop", stop_hook_active: false });
  const s1 = states(r1), s2 = states(r2), s3 = states(r3);
  s1[0] === "idle" && s2.length === 1 && s2[0] === "idle" && s3.length === 0
    ? ok("E14b 이어 간 턴의 끝(stop_hook_active)은 스로틀을 뚫는다 · 그 밖의 같은 idle 은 스로틀")
    : bad("E14b 이어 간 턴 끝", `첫=${JSON.stringify(s1)} 이어간=${JSON.stringify(s2)} 반복=${JSON.stringify(s3)}`);
}

// ── E15: 승인 대기(Notification) → waiting. 신·구 페이로드 형식 둘 다 ──────────────────
// notification_type 은 비교적 최근 Claude Code 만 준다 — 구버전은 message 문구뿐이다. 한쪽만 보면 그 버전에서
//  '확인 필요'가 통째로 사라진다(가장 행동을 요하는 상태다).
{
  fresh();
  const r1 = await runHook({ session_id: `ph${++n}`, hook_event_name: "Notification", notification_type: "permission_prompt", message: "Claude needs your permission to use Bash" });
  fresh();
  const r2 = await runHook({ session_id: `ph${++n}`, hook_event_name: "Notification", message: "Claude needs your permission to use Bash" });
  const s1 = states(r1), s2 = states(r2);
  s1[0] === "waiting" && s2[0] === "waiting"
    ? ok("E15 Notification(권한 요청) → state=waiting (신형 notification_type·구형 message 모두)")
    : bad("E15 waiting", `신형=${JSON.stringify(s1)} 구형=${JSON.stringify(s2)}`);
}

// ── E16: 상태와 무관한 알림은 보고하지 않는다 ─────────────────────────────────────
// Notification 에 matcher 를 안 걸었으므로(구 빌드에서 엔트리가 통째로 안 걸리는 걸 피하려고) auth_success 같은
//  알림도 훅을 깨운다. 그걸 상태로 오역하면 로그인 성공이 '확인 필요'가 된다.
{
  fresh();
  const r = await runHook({ session_id: `ph${++n}`, hook_event_name: "Notification", notification_type: "auth_success", message: "Login successful" });
  states(r).length === 0 ? ok("E16 상태와 무관한 알림(auth_success)은 보고 안 함") : bad("E16 무관 알림", `실제=${JSON.stringify(states(r))}`);
}

// ── E17: 같은 상태의 반복은 스로틀 — 다른 이벤트라도 마찬가지 ────────────────────────
// UserPromptSubmit(busy) 직후의 PostToolUse(busy)는 같은 사실의 반복이다. 이걸 안 막으면 툴 하나 쓸 때마다
//  게이트웨이 왕복이 붙는다(핫패스).
{
  fresh();
  const r1 = await runHook({ session_id: `ph${++n}`, hook_event_name: "UserPromptSubmit", prompt_text: "x" });
  const r2 = await runHook({ session_id: `ph${n}`, hook_event_name: "PostToolUse", tool_name: "Edit" });
  states(r1).length === 1 && states(r2).length === 0
    ? ok("E17 같은 상태(busy)의 반복은 이벤트가 달라도 60초 스로틀")
    : bad("E17 동일상태 스로틀", `1차=${JSON.stringify(states(r1))} 2차=${JSON.stringify(states(r2))}`);
}

// ── E18(#4588): 턴 끝(Stop)엔 **이 대화가 띄우고 아직 안 끝난 백그라운드 작업 수**(bg)를 함께 보낸다 ──────────
// 사이드바 점이 화면의 «… · 1 shell still running» 만 보고 몇 시간씩 «작업 중» 으로 깜빡였다(대화가 띄운 작업은 전부 끝났는데).
//  bg 는 대화 기록(transcript_path)으로 센다(bg-jobs.mjs). 못 세면 보내지 않는다(=서버는 종전대로 화면을 믿는다).
{
  const bodies = (r) => r.filter((x) => x.method === "POST" && x.path === `/api/ui/terminal/sessions/${BOX}/active`)
    .map((x) => { try { return JSON.parse(x.body); } catch { return null; } });
  const conv = join(SANDBOX, "conv.jsonl");
  const res = (text) => JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: text }] } }) + "\n";
  const done = (id) => JSON.stringify({ type: "queue-operation", content: `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n</task-notification>` }) + "\n";
  writeFileSync(conv, res("Command running in background with ID: b1. Output …") + done("b1"));
  fresh();
  const sid = `bg${++n}`;
  const r1 = await runHook({ session_id: sid, hook_event_name: "Stop", stop_hook_active: false, transcript_path: conv });
  const b1 = bodies(r1);
  b1.length === 1 && b1[0].state === "idle" && b1[0].bg === 0
    ? ok("E18 Stop → {state:idle, bg:0} — 띄운 작업이 전부 끝났다") : bad("E18 bg=0", `실제=${JSON.stringify(b1)}`);
  //  작업 수만 바뀐 idle 은 60초 스로틀을 뚫는다(같은 idle 이라도 새 사실이다).
  appendFileSync(conv, res("Monitor started (task m1, timeout 3000000ms). You will be notified on each event."));
  const r2 = await runHook({ session_id: sid, hook_event_name: "Stop", stop_hook_active: false, transcript_path: conv });
  const b2 = bodies(r2);
  b2.length === 1 && b2[0].bg === 1 ? ok("E18 작업 수가 바뀐 idle 은 스로틀에 안 걸린다(bg=1)") : bad("E18 스로틀", `실제=${JSON.stringify(b2)}`);
  const r3 = await runHook({ session_id: sid, hook_event_name: "Stop", stop_hook_active: false, transcript_path: conv });
  bodies(r3).length === 0 ? ok("E18 같은 idle·같은 수의 반복은 스로틀") : bad("E18 반복", `실제=${JSON.stringify(bodies(r3))}`);
  //  ★ 입력창이 오래 놀면 오는 idle_prompt 도 idle 보고다 — 여기서 bg 를 안 실으면 Stop 의 bg=0 을 덮어 점이 되살아난다(격리 리뷰).
  fresh();
  const r8 = await runHook({ session_id: sid, hook_event_name: "Notification", notification_type: "idle_prompt", message: "Claude is waiting for your input", transcript_path: conv });
  const b8 = bodies(r8);
  b8.length === 1 && b8[0].state === "idle" && b8[0].bg === 1 ? ok("E18 idle_prompt 알림도 bg 를 센다") : bad("E18 idle_prompt", `실제=${JSON.stringify(b8)}`);
  //  #6706 — 남은 것이 전부터 띄워 둔 셸뿐일 때만 waits:false 를 싣는다. 기다리는 작업이 있으면 싣지 않는다(위의 Monitor).
  const server = join(SANDBOX, "server.output"), kept = join(SANDBOX, "kept.jsonl"), said = (t) => JSON.stringify({ type: "user", message: { role: "user", content: t } }) + "\n";
  writeFileSync(server, ""); writeFileSync(kept, res(`Command running in background with ID: dev1. Output is being written to: ${join(SANDBOX, "gone.output")}. …`));
  fresh();
  const s2 = `bg${++n}`, w1 = bodies(await runHook({ session_id: s2, hook_event_name: "Stop", stop_hook_active: false, transcript_path: kept }));
  appendFileSync(kept, said("다음 일을 해 줘"));
  const w2 = bodies(await runHook({ session_id: s2, hook_event_name: "Stop", stop_hook_active: false, transcript_path: kept }));
  w1.length === 1 && w1[0].bg === 1 && !("waits" in w1[0]) && w2.length === 1 && w2[0].bg === 1 && w2[0].waits === false && !("waits" in b2[0])
    ? ok("E18 띄워 둔 셸만 남으면 waits:false 를 싣고, 수가 같아도 스로틀에 안 걸린다") : bad("E18 waits", JSON.stringify([w1, w2, b2]));
  //  못 세면 bg 를 안 싣는다 — 경로 없음 · 없는 파일 · claude 아닌 하네스 · idle 아닌 보고
  fresh();
  const r4 = await runHook({ session_id: `bg${++n}`, hook_event_name: "Stop", stop_hook_active: false });
  fresh();
  const r5 = await runHook({ session_id: `bg${++n}`, hook_event_name: "Stop", stop_hook_active: false, transcript_path: join(SANDBOX, "nope.jsonl") });
  fresh();
  const r6 = await runHook({ session_id: `bg${++n}`, hook_event_name: "Stop", stop_hook_active: false, transcript_path: conv }, { LIVELY_HARNESS: "codex" });
  fresh();
  const r7 = await runHook({ session_id: `bg${++n}`, hook_event_name: "UserPromptSubmit", prompt: "x", transcript_path: conv });
  const noBg = [r4, r5, r6, r7].map((r) => bodies(r));
  noBg.every((b) => b.length === 1 && !("bg" in b[0]))
    ? ok("E18 못 세면 bg 를 싣지 않는다(경로 없음 · 없는 파일 · codex · 도는 턴)") : bad("E18 noBg", `실제=${JSON.stringify(noBg)}`);
}

// ── E19(#4695 T5): 턴 끝 보고엔 **예약 깨움·반복 예약**도 함께 싣는다(wake=다음 깨움 epoch초 · 0=없음/지남 · cron=열린 예약 수) ──────
//  하네스 종료 규칙은 이 둘이 있으면 «완료» 로 보지 않는다(끄면 깨움이 영영 안 온다). 셈을 못 믿으면(결과 없는 예약 호출) 싣지 않는다 —
//  서버는 예약 칸이 없는 claude 보고를 «모른다» 로 읽어 끄지 않는다.
{
  const bodies = (r) => r.filter((x) => x.method === "POST" && x.path === `/api/ui/terminal/sessions/${BOX}/active`)
    .map((x) => { try { return JSON.parse(x.body); } catch { return null; } });
  const conv = join(SANDBOX, "conv-sched.jsonl");
  const now = Date.now();
  const wakeLines = (id, sf) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "ScheduleWakeup", input: { delaySeconds: 1200, prompt: "/loop x" } }] } }) + "\n"
    + JSON.stringify({ type: "user", timestamp: new Date(now).toISOString(), message: { content: [{ type: "tool_result", tool_use_id: id, content: "Next wakeup scheduled for 09:00:00 (in 1200s)." }] }, toolUseResult: { scheduledFor: sf } }) + "\n";
  writeFileSync(conv, wakeLines("tw1", now + 1_200_000));
  fresh();
  const sid = `sc${++n}`;
  const b1 = bodies(await runHook({ session_id: sid, hook_event_name: "Stop", stop_hook_active: false, transcript_path: conv }));
  b1.length === 1 && b1[0].state === "idle" && b1[0].bg === 0 && b1[0].wake === Math.floor((now + 1_200_000) / 1000) && b1[0].cron === 0
    ? ok("E19 Stop → {state:idle, bg:0, wake:<깨움 epoch초>, cron:0}") : bad("E19 wake", `실제=${JSON.stringify(b1)}`);
  //  깨움이 바뀐 idle 은 스로틀을 뚫는다 · 이미 지난 깨움은 0 으로 싣는다(받는 쪽이 «기다림» 으로 읽지 않게)
  appendFileSync(conv, wakeLines("tw2", now - 60_000));
  const b2 = bodies(await runHook({ session_id: sid, hook_event_name: "Stop", stop_hook_active: false, transcript_path: conv }));
  b2.length === 1 && b2[0].wake === 0 && b2[0].cron === 0
    ? ok("E19 깨움이 바뀐 idle 은 스로틀에 안 걸린다 · 지난 깨움은 wake=0") : bad("E19 지난 깨움", `실제=${JSON.stringify(b2)}`);
  //  결과를 못 받은 예약 호출이 남으면 예약 칸을 싣지 않는다(bg 는 그대로 싣는다)
  appendFileSync(conv, JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "tw3", name: "ScheduleWakeup", input: { delaySeconds: 60 } }] } }) + "\n");
  fresh();
  const b3 = bodies(await runHook({ session_id: `sc${++n}`, hook_event_name: "Stop", stop_hook_active: false, transcript_path: conv }));
  b3.length === 1 && b3[0].bg === 0 && !("wake" in b3[0]) && !("cron" in b3[0])
    ? ok("E19 예약 셈을 못 믿으면 wake·cron 을 싣지 않는다(bg 는 싣는다)") : bad("E19 sched 모름", `실제=${JSON.stringify(b3)}`);
  //  codex 는 예약 도구가 없다 — 싣지 않는다
  writeFileSync(conv, wakeLines("tw1", now + 1_200_000));
  fresh();
  const b4 = bodies(await runHook({ session_id: `sc${++n}`, hook_event_name: "Stop", stop_hook_active: false, transcript_path: conv }, { LIVELY_HARNESS: "codex" }));
  b4.length === 1 && !("wake" in b4[0]) && !("cron" in b4[0])
    ? ok("E19 claude 가 아니면 예약 칸이 없다") : bad("E19 codex", `실제=${JSON.stringify(b4)}`);
}

// ── E20(#4821 ②): API 오류로 끝난 턴(StopFailure)도 턴 종료 — Stop 과 같은 idle 보고 ─────────────────────────────
// Claude Code 는 API 오류(사용 한도·없는 모델 …)로 턴이 끝나면 Stop 대신 StopFailure 만 띄운다(2.1.301 실측: error=model_not_found ·
//  last_assistant_message · prompt_id). 이게 «턴 종료» 로 안 읽히면 턴 시작의 busy 만 남아 «작업 중» 으로 10분 서 있다가 «모름» 이 되고,
//  한도로 막힌 턴이 하네스 안에서 자동 이어감을 기다리는 동안 하네스 종료 규칙이 그 대기를 못 본다(옛 회수 시계가 걷는다).
//   🔴 StopFailure 를 무시하면 — busy 다음 아무 보고도 안 나간다(이번 틈 그대로).
//   🔴 오류 종류로 거르면 — 한도 오류만 고치고 다른 오류로 끝난 턴은 여전히 «작업 중» 으로 남는다(턴이 끝난 것은 같다).
{
  const bodies = (r) => r.filter((x) => x.method === "POST" && x.path === `/api/ui/terminal/sessions/${BOX}/active`)
    .map((x) => { try { return JSON.parse(x.body); } catch { return null; } });
  const conv = join(SANDBOX, "conv-sf.jsonl");
  writeFileSync(conv, JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: "ok" }] } }) + "\n");
  fresh();
  const sid = `sf${++n}`;
  const r0 = await runHook({ session_id: sid, hook_event_name: "UserPromptSubmit", prompt: "긴 작업 해 줘", transcript_path: conv });
  const r1 = await runHook({ session_id: sid, hook_event_name: "StopFailure", error: "rate_limit", error_details: "usage_limit_reached",
    last_assistant_message: "You've hit your session limit · resets 4:10pm (Asia/Seoul)", transcript_path: conv });
  const b0 = bodies(r0), b1 = bodies(r1);
  b0.length === 1 && b0[0].state === "busy" && b1.length === 1 && b1[0].state === "idle" && b1[0].bg === 0 && b1[0].wake === 0 && b1[0].cron === 0
    ? ok("E20 busy 뒤 StopFailure(rate_limit) → {state:idle, bg:0, wake:0, cron:0} — Stop 과 같은 턴 끝 보고(전이는 스로틀을 뚫는다)")
    : bad("E20 rate_limit", `busy=${JSON.stringify(b0)} idle=${JSON.stringify(b1)}`);
  const r2 = await runHook({ session_id: sid, hook_event_name: "StopFailure", error: "rate_limit", transcript_path: conv });
  bodies(r2).length === 0 ? ok("E20 같은 idle 의 반복은 60초 스로틀(Stop 과 같다)") : bad("E20 스로틀", `실제=${JSON.stringify(bodies(r2))}`);
  for (const ev of [{ error: "model_not_found" }, { error: "unknown" }, {}]) {
    fresh();
    const s2 = `sf${++n}`;
    await runHook({ session_id: s2, hook_event_name: "UserPromptSubmit", prompt: "x" });
    const b = bodies(await runHook({ session_id: s2, hook_event_name: "StopFailure", ...ev }));
    b.length === 1 && b[0].state === "idle"
      ? ok(`E20 오류 종류와 무관하게 턴 종료(${JSON.stringify(ev)})`) : bad("E20 오류 종류", `${JSON.stringify(ev)} → ${JSON.stringify(b)}`);
  }
  fresh();
  const s3 = `sf${++n}`;
  await runHook({ session_id: s3, hook_event_name: "UserPromptSubmit", prompt: "x" });
  const b3 = bodies(await runHook({ session_id: s3, hook_event_name: "Stop", stop_hook_active: false }));
  b3.length === 1 && b3[0].state === "idle" ? ok("E20 Stop 은 그대로 idle(회귀)") : bad("E20 Stop 회귀", `실제=${JSON.stringify(b3)}`);
}

// ── E21(#6123): 보고마다 **자기 하네스를 밝힌다** — 박스 안에서 띄운 다른 하네스(Claude 박스 안의 `codex exec`)도 박스의 env 를
//  물려받아 같은 보고를 보내므로, 게이트웨이가 박스 하네스와 대 보고 가르려면 보고가 제 하네스를 말해야 한다(src/sessions/nested-harness.ts).
//  관측: 스텁 게이트웨이가 받은 본문의 harness — 표시 없는 훅은 claude · LIVELY_HARNESS=codex 로 뜬 훅은 codex. 세 보고 모두.
{
  const posted = (r, tail) => r.filter((x) => x.method === "POST" && x.path === `/api/ui/terminal/sessions/${BOX}/${tail}`)
    .map((x) => { try { return JSON.parse(x.body); } catch { return null; } });
  fresh();
  const s1 = `h${++n}-uuid`;
  const ua = posted(await runHook({ session_id: s1, hook_event_name: "SessionStart", source: "startup" }), "claude-uuid");
  ua.length === 1 && ua[0] && ua[0].uuid === s1 && ua[0].harness === "claude"
    ? ok("E21 Claude 훅(하네스 표시 없음) → /claude-uuid 에 harness=claude") : bad("E21 claude /claude-uuid", JSON.stringify(ua));
  fresh();
  const s2 = `h${++n}-uuid`;
  const ub = posted(await runHook({ session_id: s2, hook_event_name: "SessionStart", source: "startup" }, { LIVELY_HARNESS: "codex" }), "claude-uuid");
  ub.length === 1 && ub[0] && ub[0].uuid === s2 && ub[0].harness === "codex"
    ? ok("E21 Codex 훅 → /claude-uuid 에 harness=codex") : bad("E21 codex /claude-uuid", JSON.stringify(ub));
  fresh();
  const rc = await runHook({ session_id: `h${++n}`, hook_event_name: "UserPromptSubmit", prompt: "echo hi 하고 whoami 불러" }, { LIVELY_HARNESS: "codex" });
  const act = posted(rc, "active"), lp = posted(rc, "last-prompt");
  act.length >= 1 && act.every((x) => x && x.harness === "codex")
    ? ok("E21 Codex 훅 → /active 에 harness=codex") : bad("E21 codex /active", JSON.stringify(act));
  lp.length === 1 && lp[0] && lp[0].harness === "codex"
    ? ok("E21 Codex 훅 → /last-prompt 에 harness=codex") : bad("E21 codex /last-prompt", JSON.stringify(lp));
}

// ── E22(#6123): 안쪽 하네스의 보고가 바깥 하네스의 같은 단계 보고를 **삼키지 않는다** ──
//  스로틀 파일은 박스당 하나다. 박스 안 Codex 의 턴 끝(idle)이 «보냈다» 를 적은 직후(60초 안) 박스 Claude 의 턴이 idle 로 끝나면,
//  하네스를 안 가르는 스로틀은 그 idle 을 «같은 보고의 반복» 으로 버린다 — 게이트웨이는 Codex 의 idle 을 버리므로(다른 하네스)
//  박스가 «작업 중» 에 남는다. 관측: Claude Stop 직후 스텁이 받은 /active 본문(harness=claude · state=idle) 1건.
{
  const actives = (r) => r.filter((x) => x.method === "POST" && x.path === `/api/ui/terminal/sessions/${BOX}/active`)
    .map((x) => { try { return JSON.parse(x.body); } catch { return null; } });
  fresh();
  const outer = `o${++n}`, inner = `i${++n}`;
  await runHook({ session_id: outer, hook_event_name: "UserPromptSubmit", prompt: "모든 태스크 진행" });          // 바깥 Claude 턴 시작(busy)
  await runHook({ session_id: inner, hook_event_name: "Stop", stop_hook_active: false }, { LIVELY_HARNESS: "codex" });   // 안쪽 Codex 턴 끝(idle)
  const got = actives(await runHook({ session_id: outer, hook_event_name: "Stop", stop_hook_active: false }));            // 바깥 Claude 턴 끝(idle)
  got.length === 1 && got[0] && got[0].state === "idle" && got[0].harness === "claude"
    ? ok("E22 안쪽 Codex 의 idle 뒤에도 바깥 Claude 의 idle 이 나간다") : bad("E22 바깥 idle 삼켜짐", JSON.stringify(got));
}

// ── E23(#6123): 사람 세션 안에서 띄운 **안쪽 실행**(`claude -p`)은 박스 이름으로 아무것도 보고하지 않는다 ──
//  같은 하네스의 중첩이라 게이트웨이의 하네스 비교로는 못 가린다 — 훅이 스스로 비켜선다(kit/hooks/nested-run.mjs).
//  관측: 스텁이 받은 박스 경로 POST(/claude-uuid · /active · /last-prompt) 0건. 대조군: 같은 env 에 대화형 진입점(cli)이면 셋 다 나간다.
{
  const boxPosts = (r) => r.filter((x) => x.method === "POST" && x.path.startsWith(`/api/ui/terminal/sessions/${BOX}/`)).map((x) => x.path.slice(`/api/ui/terminal/sessions/${BOX}`.length));
  const human = { LIVELY_SESSION_KIND: "human" };
  fresh();
  const inner = [
    ...await runHook({ session_id: `n${++n}-uuid`, hook_event_name: "SessionStart", source: "startup" }, { ...human, CLAUDE_CODE_ENTRYPOINT: "sdk-cli", CLAUDE_CODE_SESSION_ATTENDED: "0" }),
    ...await runHook({ session_id: `n${n}-uuid`, hook_event_name: "UserPromptSubmit", prompt: "echo hi 하고 whoami" }, { ...human, CLAUDE_CODE_ENTRYPOINT: "sdk-cli", CLAUDE_CODE_SESSION_ATTENDED: "0" }),
  ];
  boxPosts(inner).length === 0 ? ok("E23 사람 세션 안의 `claude -p` → 박스 보고 0건") : bad("E23 안쪽 실행이 박스로 보고", JSON.stringify(boxPosts(inner)));
  fresh();
  const outer = [
    ...await runHook({ session_id: `n${++n}-uuid`, hook_event_name: "SessionStart", source: "startup" }, { ...human, CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ATTENDED: "1" }),
    ...await runHook({ session_id: `n${n}-uuid`, hook_event_name: "UserPromptSubmit", prompt: "모든 태스크 진행하자" }, { ...human, CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ATTENDED: "1" }),
  ];
  const got = boxPosts(outer);
  ["/claude-uuid", "/active", "/last-prompt"].every((p) => got.includes(p))
    ? ok("E23 대조 — 같은 사람 세션의 본 Claude(cli)는 세 보고 모두 나간다") : bad("E23 대조", JSON.stringify(got));
}

// ── E24(#6123): Codex 박스 안의 `codex exec` — **첫 훅에 대화 파일이 아직 없어도** 훅을 띄운 부모가 `codex exec` 면 박스로 보고하지 않는다 ──
//  같은 하네스라 게이트웨이의 하네스 비교로는 못 가리고(대화 파일 경로도 codex), 대화 파일이 없으니 머리로도 못 가린다 — 계보가 마지막 신호다.
//  실 codex 대신 argv 가 [codex, exec, --json] 인 부모(bash `exec -a codex` 로 이름을 바꾼 node 가 선적재로 훅을 자식으로 띄운다)를 세운다 —
//  훅은 진짜 계보(리눅스 /proc · 맥 ps)를 읽는다(맥미니 실측 2026-12-12: codex 훅의 부모 = `codex exec …`).
//  관측: 스텁이 받은 박스 경로 POST 0건. 대조: 부모가 본 TUI(argv [codex] — 하위 명령 없음)면 같은 페이로드에 세 보고가 나간다.
if (process.platform !== "win32") {
  const boxPosts = (r) => r.filter((x) => x.method === "POST" && x.path.startsWith(`/api/ui/terminal/sessions/${BOX}/`)).map((x) => x.path.slice(`/api/ui/terminal/sessions/${BOX}`.length));
  const runHookUnder = (codexArgs, input, env) => {
    reqs = [];
    const dir = mkdtempSync(join(SANDBOX, "fakecodex-"));
    const parent = join(dir, "parent.cjs");
    const inFile = join(dir, "in.json");
    writeFileSync(inFile, JSON.stringify(input));
    writeFileSync(parent, "const { spawnSync } = require('node:child_process'); const fs = require('node:fs');\n"
      + "const env = { ...process.env }; delete env.NODE_OPTIONS;\n"
      + "const r = spawnSync(process.execPath, [process.env.WF_HOOK], { input: fs.readFileSync(process.env.WF_IN), stdio: ['pipe', 'ignore', 'ignore'], env });\n"
      + "process.exit(r.status === null ? 1 : r.status);\n");
    return new Promise((resolve) => {
      const cp = spawn("bash", ["-c", 'exec -a codex "$0" "$@"', process.execPath, ...codexArgs], {
        env: {
          ...process.env, ...sandboxEnv({ home: HOME, tmp: TMP }),
          LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox", LIVELY_SESSION_ATTEMPT: "",
          LIVELY_OFF: "", LIVELY_HOOKS_OFF: "", LIVELY_MODE: "", LIVELY_READONLY: "", LIVELY_INCOGNITO: "",
          LIVELY_TOKEN: "test-token", LIVELY_GATEWAY_URL: GW, LIVELY_SESSION_ID: BOX,
          CLAUDE_CODE_ENTRYPOINT: "", CLAUDE_CODE_SESSION_ATTENDED: "",
          ...env,
          NODE_OPTIONS: `--require ${parent}`, WF_HOOK: HOOK, WF_IN: inFile,
        },
        stdio: ["ignore", "ignore", "ignore"],
      });
      cp.on("close", () => setImmediate(() => resolve(reqs.slice())));
      cp.on("error", () => resolve(reqs.slice()));
    });
  };
  const cx = { LIVELY_HARNESS: "codex", LIVELY_SESSION_KIND: "human" };
  const first = (sid) => ({ session_id: sid, hook_event_name: "SessionStart", source: "startup", transcript_path: join(SANDBOX, `rollout-아직없음-${sid}.jsonl`) });
  const prompt = (sid) => ({ session_id: sid, hook_event_name: "UserPromptSubmit", prompt: "echo hi", transcript_path: join(SANDBOX, `rollout-아직없음-${sid}.jsonl`) });
  fresh();
  const si = `cx${++n}-01a26887-ba44-7793-ae1a-65d07b858ae5`;
  const inner = [...await runHookUnder(["exec", "--json"], first(si), cx), ...await runHookUnder(["exec", "--json"], prompt(si), cx)];
  boxPosts(inner).length === 0 ? ok("E24 ★Codex 박스 안의 `codex exec` 첫 훅(대화 파일 없음) → 부모 계보로 가려 박스 보고 0건")
    : bad("E24 안쪽 codex exec 가 박스로 보고", JSON.stringify(boxPosts(inner)));
  fresh();
  const so = `cx${++n}-01a26887-ba44-7793-ae1a-65d07b858ae6`;
  const outer = [...await runHookUnder([], first(so), cx), ...await runHookUnder([], prompt(so), cx)];
  const got = boxPosts(outer);
  ["/claude-uuid", "/active", "/last-prompt"].every((p) => got.includes(p))
    ? ok("E24 대조 — 부모가 본 Codex TUI(하위 명령 없음)면 같은 첫 훅에 세 보고가 나간다") : bad("E24 대조", JSON.stringify(got));
}

// ── E25(#6014): 코덱스 승인 요청 — 검토 에이전트가 답하는 턴이면 «일하는 중», 사람에게 가는 턴이면 «확인 필요» ──
//  codex 는 PermissionRequest 훅을 먼저 부르고 그 다음에 답할 쪽을 고른다. 판정 재료는 대화 기록의 마지막 turn_context 다.
//  관측: 스텁 게이트웨이가 받은 /active 본문의 state. 행마다 박스 id 를 따로 준다(같은 상태 60초 스로틀에 안 걸리게).
{
  const turn = (approval_policy, approvals_reviewer) =>
    JSON.stringify({ timestamp: "2026-12-14T08:00:00.000Z", ordinal: 1, type: "turn_context", payload: { turn_id: "t1", approval_policy, approvals_reviewer } }) + "\n";
  const say = (text) => JSON.stringify({ type: "response_item", payload: { type: "message", content: [{ type: "output_text", text }] } }) + "\n";
  const granular = { granular: { sandbox_approval: true, rules: true } };
  let row = 0;
  const sent = async (body, { harness = "codex", event = "PermissionRequest", path } = {}) => {
    const file = join(SANDBOX, `rollout-e25-${++row}.jsonl`);
    if (body !== null) writeFileSync(file, body);
    const r = await runHook({ session_id: `ap${++n}`, hook_event_name: event, tool_name: "Bash", transcript_path: path === undefined ? file : path },
      { LIVELY_HARNESS: harness, LIVELY_SESSION_ID: `box-e25-${row}` });
    const posts = r.filter((x) => x.method === "POST" && x.path === `/api/ui/terminal/sessions/box-e25-${row}/active`);
    let state = null; try { state = JSON.parse(posts[0]?.body || "null")?.state ?? null; } catch { /* */ }
    return posts.length === 1 ? state : `posts=${posts.length}`;
  };
  const want = async (name, expected, body, opts) => {
    const got = await sent(body, opts);
    got === expected ? ok(`E25 ${name} → ${expected}`) : bad(`E25 ${name}`, `예상 ${expected}, 실제 ${got}`);
  };

  await want("A1 on-request + auto_review", "busy", turn("on-request", "auto_review"));
  await want("A2 옛 이름 guardian_subagent", "busy", turn("on-request", "guardian_subagent"));
  await want("A3 granular + auto_review", "busy", turn(granular, "auto_review"));
  await want("U1 사람이 검토(user)", "waiting", turn("on-request", "user"));
  await want("U2 untrusted 는 검토기로 안 간다", "waiting", turn("untrusted", "auto_review"));
  await want("U3 마지막 턴이 user 로 바뀜", "waiting", turn("on-request", "auto_review") + say("...") + turn("on-request", "user"));
  await want("U4 마지막 턴이 auto_review 로 바뀜", "busy", turn("on-request", "user") + say("...") + turn("on-request", "auto_review"));
  await want("F1 대화 기록 경로 없음(null)", "waiting", null, { path: null });
  await want("F2 대화 기록 파일 없음", "waiting", null);
  await want("F3 turn_context 없이 말 속에 그 글자만", "waiting", say('"type":"turn_context","approvals_reviewer":"auto_review"'));
  //  B — 긴 턴: turn_context 가 읽기 조각(256KB)보다 한참 앞에 있다.
  const filler = (bytes) => say("가".repeat(1000)).repeat(Math.ceil(bytes / 3100));
  await want("B1 turn_context 가 1MB 앞", "busy", turn("on-request", "auto_review") + filler(1024 * 1024));
  //  B2 — turn_context 줄 자체가 조각 경계를 가로지른다: 줄 뒤에 꼭 (256KB - 40)바이트를 둔다.
  const line = turn("on-request", "auto_review"), tail = 256 * 1024 - 40;
  const pad = (bytes) => say("x".repeat(bytes - Buffer.byteLength(say(""))));
  await want("B2 turn_context 줄이 조각 경계에 걸침", "busy", filler(8192) + line + pad(tail));
  await want("B2' 한 줄이 조각보다 긺", "busy", line + say("y".repeat(700 * 1024)));
  await want("B3 마지막 줄이 쓰는 중(반쪽)", "busy", line + '{"type":"turn_context","payload":{"approval_pol');
  await want("H1 opencode 의 승인 요청은 진짜 물음", "waiting", line, { harness: "opencode" });
  await want("E1 턴 끝은 종전대로", "idle", line, { event: "Stop" });
}

// ── E26(#6254): 사람이 보던 대화를 **백그라운드로 옮겨 이어 간** Claude 작업은 박스의 본 AI 다 — 새 대화 id 를 박스로 보고하고 옛 대화를 밝힌다 ──
//  신고(상민님 2026-12-15): 작업의 훅이 «사람이 안 보는 실행» 표식(attended 0)을 달고 돌아 #6123 판정이 보고를 전부 막았다 → 박스가 옛 대화 id 에
//   묶이고 새 대화가 사이드바에 한 줄 더 섰다. 증거 둘(새 파일 derived-from → 옛 · 옛 파일 끝 continued-in → 새)이 맞물리면 보고가 나간다.
//  관측: 스텁이 받은 박스 경로 POST 와 /claude-uuid 본문 · 플래그 파일.
//   B1 옮겨 이어 간 작업 → /claude-uuid 1회 {uuid: 새, transcript_path, harness: claude, continues: 옛} · 단계 · 마지막 말도 박스로 · .mapped 생김
//   B2 대화형 본 AI(옮김 없음) → /claude-uuid 본문에 continues 가 없다(종전 모양)
//   B3 셸이 띄운 하위 실행(derived-from subprocess · attended 0) → 박스 보고 0건(종전)
{
  const boxPosts = (r) => r.filter((x) => x.method === "POST" && x.path.startsWith(`/api/ui/terminal/sessions/${BOX}/`)).map((x) => x.path.slice(`/api/ui/terminal/sessions/${BOX}`.length));
  const uuidBody = (r) => { const u = r.filter((x) => x.method === "POST" && x.path === `/api/ui/terminal/sessions/${BOX}/claude-uuid`); try { return u.length === 1 ? JSON.parse(u[0].body) : { count: u.length }; } catch { return { bad: u[0].body }; } };
  const OLD = "145b8751-3d97-4d48-bc5f-bab1842bf895", NEW = "4f2fcdfc-8800-4b2b-a7f9-5756ecdf4978", MAIN = "7aa741cc-6f88-468d-bb14-04a17918c2a4";
  const proj = join(SANDBOX, "home", ".claude", "projects", "-Users-lively-workspace-project-5999");
  mkdirSync(proj, { recursive: true });
  const jl = (o) => JSON.stringify(o) + "\n";
  writeFileSync(join(proj, `${OLD}.jsonl`), jl({ type: "user", message: { role: "user", content: "현황 정리해줘" } })
    + jl({ type: "cost-state" }) + jl({ type: "continued-in", timestamp: "2026-12-15T01:25:01.205Z", sessionId: OLD, continuedInSessionId: NEW }));
  writeFileSync(join(proj, `${NEW}.jsonl`), jl({ type: "ai-title", aiTitle: "외부앱 연결 현황", sessionId: NEW })
    + jl({ type: "derived-from", v: 1, sessionId: NEW, sessions: [{ type: "claude_code_session", id: OLD, via: "compact" }, { type: "claude_code_session", id: OLD, via: "fork" }] })
    + jl({ type: "system", subtype: "compact_boundary", content: "Conversation compacted" }));
  writeFileSync(join(proj, `${MAIN}.jsonl`), jl({ type: "user", message: { role: "user", content: "평소 대화" } }));
  const bg = { LIVELY_SESSION_KIND: "human", CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ATTENDED: "0" };

  fresh();
  const tp = join(proj, `${NEW}.jsonl`);
  const r1 = [
    ...await runHook({ session_id: NEW, hook_event_name: "SessionStart", source: "startup", transcript_path: tp }, bg),
    ...await runHook({ session_id: NEW, hook_event_name: "UserPromptSubmit", prompt: "챗지피티 로그인했어", transcript_path: tp }, bg),
  ];
  const b1 = uuidBody(r1), got = boxPosts(r1);
  const mapped = existsSync(join(TMP, "lively-hooks", `${BOX}.${NEW}.claude.mapped`));
  (b1.uuid === NEW && b1.continues === OLD && b1.harness === "claude" && b1.transcript_path === tp && mapped && ["/active", "/last-prompt"].every((p) => got.includes(p)))
    ? ok("E26 B1 ★옮겨 이어 간 작업 → /claude-uuid {uuid: 새, continues: 옛} · 단계 · 마지막 말도 박스로 · .mapped")
    : bad("E26 B1 옮겨 이어 간 작업의 보고", JSON.stringify({ b1, got, mapped }));

  fresh();
  const r2 = await runHook({ session_id: MAIN, hook_event_name: "SessionStart", source: "startup", transcript_path: join(proj, `${MAIN}.jsonl`) },
    { LIVELY_SESSION_KIND: "human", CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_SESSION_ATTENDED: "1" });
  const b2 = uuidBody(r2);
  (b2.uuid === MAIN && !("continues" in b2)) ? ok("E26 B2 대화형 본 AI → continues 없이 종전 모양") : bad("E26 B2 종전 모양", JSON.stringify(b2));

  fresh();
  const SUB = "0338859a-1111-4222-8333-444455556666";
  writeFileSync(join(proj, `${SUB}.jsonl`), jl({ type: "derived-from", v: 1, sessionId: SUB, sessions: [{ type: "claude_code_session", id: OLD, via: "subprocess" }] }));
  const r3 = [
    ...await runHook({ session_id: SUB, hook_event_name: "SessionStart", source: "startup", transcript_path: join(proj, `${SUB}.jsonl`) }, bg),
    ...await runHook({ session_id: SUB, hook_event_name: "UserPromptSubmit", prompt: "echo hi", transcript_path: join(proj, `${SUB}.jsonl`) }, bg),
  ];
  boxPosts(r3).length === 0 ? ok("E26 B3 셸이 띄운 하위 실행(subprocess · attended 0) → 박스 보고 0건(종전)") : bad("E26 B3 하위 실행이 박스로 보고", JSON.stringify(boxPosts(r3)));
}

// ── E27(#6302): codex 기록 fork 와 단계 보고 ─────────────────────────────────────────────────────
//  codex 는 자식(fork)이 끝나도 쉬고 있는 부모를 깨우지 않는다(0.172.0 completion.rs — 결과를 trigger_turn:false 로 큐에만). 그래서
//  ① 부모 턴 끝(Stop)에 «기록 fork 진행 중» 표시가 있으면 bg 로 싣고(서버가 «완료»로 끄지 않게) ② 자식이 끝났고(SubagentStop) 부모의
//  마지막 턴이 닫혀 있으면 idle 을 다시 보낸다(자식의 툴콜이 올려 둔 «작업 중»을 내린다). 페이로드 모양은 0.172.0 실측 그대로다.
{
  const bodies = (r) => r.filter((x) => x.method === "POST" && x.path === `/api/ui/terminal/sessions/${BOX}/active`)
    .map((x) => { try { return JSON.parse(x.body); } catch { return null; } });
  const cdx = { LIVELY_HARNESS: "codex" };
  const flagDir = join(TMP, "lively-hooks");
  //  부모 대화 파일 — 첫 줄 session_meta(대화형 TUI) + 턴 표지. closed=true 면 마지막이 task_complete.
  const parentRollout = (closed) => {
    const p = join(SANDBOX, `parent-${++n}.jsonl`);
    const L = (o) => JSON.stringify(o) + "\n";
    writeFileSync(p, L({ type: "session_meta", payload: { id: "p", originator: "codex-tui", cli_version: "0.172.0", source: "cli" } })
      + L({ type: "event_msg", payload: { type: "task_started", turn_id: "t1" } })
      + (closed ? L({ type: "event_msg", payload: { type: "task_complete", turn_id: "t1" } }) : ""));
    return p;
  };
  {
    const sid = `cx${++n}`;
    const marker = join(HOME, ".lively", "session-backfill", sid);
    const start = { session_id: sid, hook_event_name: "SessionStart" };
    await runHook({ ...start, source: "startup" }, { ...cdx, LIVELY_MODE: "readonly" });
    const privateStart = existsSync(marker);
    await runHook({ ...start, source: "resume" }, cdx);
    const privateResume = existsSync(marker);
    await runHook({ ...start, source: "startup" }, cdx);
    const normal = existsSync(marker);
    await runHook({ ...start, source: "resume" }, { ...cdx, LIVELY_MODE: "incognito", LIVELY_OFF: "1" });
    !privateStart && !privateResume && normal && !existsSync(marker)
      ? ok("E27 기록 공개 모드가 확인된 새 코덱스 대화만 백필할 수 있다")
      : bad("E27 기록 모드", `privateStart=${privateStart} privateResume=${privateResume} normal=${normal}`);
  }
  {
    fresh();
    const sid = `cx${++n}`;
    mkdirSync(flagDir, { recursive: true });
    writeFileSync(join(flagDir, `${sid}.writeback-pending.%2froot%2frecord_1`), "");
    const r = await runHook({ session_id: sid, hook_event_name: "Stop", stop_hook_active: false, transcript_path: parentRollout(true) }, cdx);
    const b = bodies(r);
    b.length === 1 && b[0].state === "idle" && b[0].bg === 1
      ? ok("E27a codex 턴 끝(Stop) · 기록 fork 진행 중 표시 1개 → {state:idle, bg:1}(#6302)") : bad("E27a codex bg", `실제=${JSON.stringify(b)}`);
    fresh();
    const r2 = await runHook({ session_id: `cx${++n}`, hook_event_name: "Stop", stop_hook_active: false, transcript_path: parentRollout(true) }, cdx);
    const b2 = bodies(r2);
    b2.length === 1 && b2[0].state === "idle" && !("bg" in b2[0])
      ? ok("E27b codex 턴 끝 · 표시 없음 → bg 를 싣지 않는다(종전 — 다른 작업은 모른다)") : bad("E27b codex no bg", `실제=${JSON.stringify(b2)}`);
  }
  {
    fresh();
    const sid = `cx${++n}`;
    const child = join(SANDBOX, `child-${n}.jsonl`);
    writeFileSync(child, JSON.stringify({ type: "session_meta", payload: { id: "c", agent_path: "/root/record_1", source: { subagent: { thread_spawn: { agent_path: "/root/record_1" } } } } }) + "\n");
    mkdirSync(flagDir, { recursive: true });
    writeFileSync(join(flagDir, `${sid}.writeback-pending.%2froot%2frecord_1`), "");
    //  자식의 툴콜이 박스를 «작업 중»으로 올린 뒤(부모 턴은 이미 닫혔다) 자식이 끝난다.
    const busy = await runHook({ session_id: sid, agent_id: "019c-child", agent_type: "default", hook_event_name: "PostToolUse", tool_name: "mcp__lively__activity_log", tool_input: {}, transcript_path: child }, cdx);
    const r = await runHook({ session_id: sid, hook_event_name: "SubagentStop", agent_id: "019c-child", agent_type: "default", stop_hook_active: false,
      transcript_path: parentRollout(true), agent_transcript_path: child, last_assistant_message: "activity 1" }, cdx);
    const b = bodies(r);
    bodies(busy).some((x) => x?.state === "busy") && b.length === 1 && b[0].state === "idle" && !("bg" in b[0])
      && !readdirSync(flagDir).some((f) => f.startsWith(`${sid}.writeback-pending.`))
      ? ok("E27c codex 자식 종료(SubagentStop) · 부모 턴 닫힘 → 표시를 걷고 idle(bg 없음)을 다시 보낸다(«작업 중» 고착 방지)") : bad("E27c codex SubagentStop idle", `busy=${JSON.stringify(bodies(busy))} 실제=${JSON.stringify(b)}`);
  }
  {
    fresh();
    const sid = `cx${++n}`;
    const open = await runHook({ session_id: sid, hook_event_name: "SubagentStop", agent_id: "019c-child", stop_hook_active: false, transcript_path: parentRollout(false) }, cdx);
    const unk = await runHook({ session_id: `cx${++n}`, hook_event_name: "SubagentStop", agent_id: "019c-child", stop_hook_active: false, transcript_path: join(SANDBOX, "none.jsonl") }, cdx);
    const cl = await runHook({ session_id: `cx${++n}`, hook_event_name: "SubagentStop", agent_id: "a1", agent_type: "fork", stop_hook_active: false, transcript_path: parentRollout(true) });
    bodies(open).length === 0 && bodies(unk).length === 0 && bodies(cl).length === 0
      ? ok("E27d 부모 턴이 열려 있거나(부모 Stop 이 낸다)·모르거나·claude(메인이 알림으로 깨어난다) → SubagentStop 은 보고하지 않는다")
      : bad("E27d SubagentStop 무보고", `open=${JSON.stringify(bodies(open))} unknown=${JSON.stringify(bodies(unk))} claude=${JSON.stringify(bodies(cl))}`);
  }
  {
    fresh();
    const sid = `cx${++n}`;
    mkdirSync(flagDir, { recursive: true });
    writeFileSync(join(flagDir, `${sid}.writeback-pending.%2froot%2frecord_2`), "");   // 아직 도는 다른 기록 fork
    const r = await runHook({ session_id: sid, hook_event_name: "SubagentStop", agent_id: "019c-x", stop_hook_active: false, transcript_path: parentRollout(true) }, cdx);
    const b = bodies(r);
    b.length === 1 && b[0].state === "idle" && b[0].bg === 1
      ? ok("E27e 다른 기록 fork 가 아직 돌면 idle 에 그 수(bg:1)를 싣는다") : bad("E27e 남은 fork", `실제=${JSON.stringify(b)}`);
  }
  {
    fresh();
    const sid = `cx${++n}`;
    const child = join(SANDBOX, `child-${n}.jsonl`);
    const parent = parentRollout(false);
    writeFileSync(child, JSON.stringify({ type: "session_meta", payload: { agent_path: "/root/record_1" } }) + "\n");
    await runHook({ session_id: sid, hook_event_name: "SubagentStop", agent_id: "019c-child",
      transcript_path: parent, agent_transcript_path: child }, cdx);
    await runHook({ session_id: sid, hook_event_name: "PostToolUse", tool_name: "collaborationspawn_agent",
      tool_input: { task_name: "record_1", fork_turns: "all" }, tool_response: '{"task_name":"/root/record_1"}', transcript_path: parent }, cdx);
    !readdirSync(flagDir).some((f) => f.includes(`${sid}.writeback-`))
      ? ok("E27f 코덱스 자식이 띄우기 훅보다 먼저 끝나도 진행 중 표시가 남지 않는다") : bad("E27f 완료 후 표시", "완료하거나 진행 중인 자식 표시가 남음");
  }
  {
    fresh();
    const sid = `cx${++n}`;
    const parent = parentRollout(false); // Stop was dispatched, but Codex has yet to append task_complete.
    const child = join(SANDBOX, `child-${n}.jsonl`);
    writeFileSync(child, JSON.stringify({ type: "session_meta", payload: { agent_path: "/root/record_1" } }) + "\n");
    mkdirSync(flagDir, { recursive: true });
    writeFileSync(join(flagDir, `${sid}.writeback-pending.%2froot%2frecord_1`), "");
    const held = new Promise((resolve) => { holdBackgroundReport = resolve; });
    const stopping = runHook({ session_id: sid, hook_event_name: "Stop", transcript_path: parent }, cdx);
    const release = await Promise.race([held, stopping.then(() => null)]);
    if (release) {
      await runHook({ session_id: sid, hook_event_name: "SubagentStop", agent_id: "019c-child",
        transcript_path: parent, agent_transcript_path: child }, cdx, false);
      release();
      const phases = bodies(await stopping);
      phases.length >= 2 && phases[0].bg === 1 && phases.at(-1).state === "idle" && !("bg" in phases.at(-1))
        ? ok("E27g 부모 Stop 보고와 자식 종료가 겹쳐도 마지막 보고에 진행 표시가 없다") : bad("E27g 경합 보고", JSON.stringify(phases));
    } else bad("E27g 경합 보고", "부모의 진행 보고가 도착하지 않음");
    holdBackgroundReport = null;
  }
}

// ── E27h: 코덱스는 하위 에이전트에도 입력 훅과 턴 번호를 준다(agent_id 가 붙는다). 부모의 요청 하나로 보고해야 이력에 끝나지 않은 요청이 남지 않는다(#6933) ──
{
  fresh();
  const cdx = { LIVELY_HARNESS: "codex" }, sid = `cx${++n}`, parent = join(SANDBOX, `parent-${++n}.jsonl`);
  const L = (o) => JSON.stringify(o) + "\n";
  writeFileSync(parent, L({ type: "session_meta", payload: { id: "p", originator: "codex-tui", cli_version: "0.172.0", source: "cli" } }) + L({ type: "event_msg", payload: { type: "task_started", turn_id: "t1" } }));
  const say = (r, path) => r.filter((x) => x.path.endsWith(path)).map((x) => JSON.parse(x.body));
  const hook = (event, o = {}) => runHook({ session_id: sid, hook_event_name: event, transcript_path: parent, ...o }, cdx);
  const child = { agent_id: "019c-child", agent_type: "default", turn_id: "t-child" };
  const mine = say(await hook("UserPromptSubmit", { turn_id: "t1", prompt: "조사해 줘" }), "/last-prompt")[0];
  const asked = await hook("UserPromptSubmit", { ...child, prompt: "하위 에이전트에게 준 지시" });
  say(asked, "/last-prompt").length === 0
    ? ok("E27h 코덱스 하위 에이전트의 지시는 사람이 친 말이나 새 요청으로 보고하지 않는다") : bad("E27h 하위 에이전트 지시", JSON.stringify(say(asked, "/last-prompt")));
  const wait = say(await hook("PermissionRequest", child), "/active")[0];
  wait?.state === "waiting" && wait.request_ref === mine.request_ref
    ? ok("E27i 하위 에이전트의 승인 대기는 부모의 요청 번호로 알린다") : bad("E27i 하위 에이전트 승인", JSON.stringify({ wait, mine }));
  await hook("Stop", { turn_id: "t1" });
  appendFileSync(parent, L({ type: "event_msg", payload: { type: "task_complete", turn_id: "t1" } }));
  const after = say(await hook("PostToolUse", { ...child, tool_name: "mcp__lively__activity_log", tool_input: {} }), "/active")[0];
  const end = say(await hook("SubagentStop", { ...child, stop_hook_active: false }), "/active").at(-1);
  after?.request_ref !== mine.request_ref && end?.state === "idle" && end.request_ref === mine.request_ref
    ? ok("E27j 부모가 끝난 뒤 하위 에이전트가 일해도 부모 요청을 다시 열지 않고, 다 끝나면 부모 요청을 마감한다") : bad("E27j 하위 에이전트 종료", JSON.stringify({ after, end, mine }));
}

// ── E27k: 답하던 턴에 예약문이 끼어들면 예약 번호와 그 턴의 번호를 함께 알린다. 예약 번호만 보내면 먼저 받은 요청이 끝난 것을 서버가 모른다(#6933) ──
{
  fresh();
  const ref = "schedule.16767b66-5802-4909-8afc-c651b3b2d1fb", sid = `cx${++n}`;
  const say = (r, path) => r.filter((x) => x.path.endsWith(path)).map((x) => JSON.parse(x.body));
  const hook = (event, o = {}) => runHook({ session_id: sid, hook_event_name: event, turn_id: "t1", ...o }, { LIVELY_HARNESS: "codex" });
  const mine = say(await hook("UserPromptSubmit", { prompt: "하던 일" }), "/last-prompt")[0];
  await hook("UserPromptSubmit", { prompt: `[예약 요청 ${ref}] 예약한 일` });
  const end = say(await hook("Stop"), "/active").at(-1);
  end?.request_ref === ref && end.turn_ref === mine.request_ref && !mine.turn_ref
    ? ok("E27k 예약문이 끼어든 턴의 끝은 앞서 받은 요청의 번호도 함께 알린다") : bad("E27k 끼어든 예약", JSON.stringify({ end, mine }));
}

// ── E28: 먼 서버라도 턴의 끝은 전한다. 턴의 시작과 도구 사이는 사람이 기다리는 길이라 짧게 끊는다(#6706) ──
{
  const heard = async (event, extra = {}) => { const r = await runHook({ session_id: `u${++n}`, hook_event_name: event, ...extra }), x = r.find((y) => y.path.endsWith("/active")); await new Promise((z) => setTimeout(z, slowMs)); return x ? !!x.heard : null; };
  slowMs = 2_000;
  const start = await heard("UserPromptSubmit", { prompt: "해 줘" }), end = await heard("Stop");
  slowMs = 0;
  end === true && start === false ? ok("E28 답이 2초 늦어도 턴의 끝은 보고된다") : bad("E28 먼 서버", JSON.stringify({ start, end }));
}

// ── E29: 사람이 자기 컴퓨터에서 직접 연 대화(세션 번호 없음)는 하네스의 대화 번호로 알린다. 서버는 첫 보고에서 접수하고 그 뒤의 요청을 이력에 적는다(#6933) ──
{
  const LIVELY = join(HOME, ".lively"), POSTS = (r) => r.map((x) => x.path.replace("/api/ui/terminal/sessions/", "")), said = (r, path) => r.filter((x) => x.path.endsWith(path)).map((x) => JSON.parse(x.body));
  const talk = (harness = "claude", more = {}) => {
    const sid = randomUUID(), id = `${harness}-${sid}`;
    return { sid, id, hook: (event, o = {}, env = {}) => runHook({ session_id: sid, hook_event_name: event, ...o }, { LIVELY_SESSION_ID: "", LIVELY_HARNESS: harness, CLAUDE_CODE_ENTRYPOINT: "cli", ...more, ...env }) };
  };
  const check = (name, okay, why) => okay ? ok(`E29 ${name}`) : bad(`E29 ${name}`, JSON.stringify(why));
  fresh();
  const a = talk(), opened = await a.hook("SessionStart", { source: "startup" });
  const asked = await a.hook("UserPromptSubmit", { prompt: "남에게 보이지 않을 부탁" }), body = said(asked, "/last-prompt")[0];
  check("요청 하나를 그 대화의 번호로 한 번 알리고 쓴 글은 보내지 않는다", POSTS(asked).join() === `${a.id}/last-prompt` && asked[0].session === a.id && asked[0].auth === "Bearer test-token"
    && body.input_ref && body.harness === "claude" && !body.cut && !asked[0].body.includes("부탁"), asked);
  check("대화를 연 것만으로는 아무것도 보내지 않는다", opened.length === 0, opened);
  const tool = await a.hook("PostToolUse", { tool_name: "Bash", tool_input: {} }), wait = await a.hook("Notification", { notification_type: "permission_prompt" }), end = await a.hook("Stop");
  check("확인 대기와 끝을 알리고 같은 단계는 되풀이하지 않는다", tool.length === 0 && said(wait, "/active")[0]?.state === "waiting" && said(end, "/active")[0]?.state === "idle"
    && [...wait, ...end].every((x) => x.session === a.id && x.path.endsWith("/active")), { tool, wait, end });
  check("답변을 마친 대화를 닫는 것은 알리지 않는다", (await a.hook("SessionEnd", { reason: "prompt_input_exit" })).length === 0 && (await a.hook("SessionStart", { source: "resume" })).length === 0);

  await a.hook("UserPromptSubmit", { prompt: "다시" });
  const left = await a.hook("SessionEnd", { reason: "clear" }), after = await a.hook("SessionStart", { source: "resume" });
  check("하던 중에 끝내면 까닭과 상관없이 한 번 알린다", POSTS(left).join() === `${a.id}/exited` && left[0].session === a.id && after.length === 0, { left, after });
  await a.hook("UserPromptSubmit", { prompt: "또" });
  const packed = await a.hook("SessionStart", { source: "compact" }), again = await a.hook("SessionStart", { source: "resume" });
  check("끝을 알리지 못한 채 새로 떴으면 그때 알린다. 압축은 하던 일이 이어지므로 아니다", packed.length === 0 && POSTS(again).join() === `${a.id}/exited` && said(again, "/exited")[0].reason === "resume", { packed, again });

  const log = join(SANDBOX, `local-${++n}.jsonl`), line = (type, text, o = {}) => JSON.stringify({ type, message: { role: type, content: [{ type: "text", text }] }, ...o }) + "\n";
  const cut = async (...rows) => { writeFileSync(log, rows.join("")); return said(await a.hook("UserPromptSubmit", { prompt: "이어서", transcript_path: log }), "/last-prompt")[0]?.cut === true; };
  const HALT = line("user", "[Request interrupted by user]");
  const cuts = [await cut(line("user", "하던 일"), HALT), await cut(HALT, line("user", "<command-name>/model</command-name>")), await cut(HALT, line("user", "하위 지시", { isSidechain: true })), await cut(HALT, line("user", "새 부탁"), line("assistant", "하는 중")), await cut(line("user", "하던 일"))];
  check("답변을 멈춘 바로 뒤에 보낸 말만 멈춘 뒤의 말이라고 알린다", cuts.join() === "true,true,true,false,false", cuts);
  writeFileSync(log, HALT); fresh(); await a.hook("UserPromptSubmit", { prompt: "부탁" });
  const rest = said(await a.hook("Notification", { notification_type: "idle_prompt", transcript_path: log }), "/active")[0];
  check("멈춘 채 쉬고 있다는 것도 알린다", rest?.state === "idle" && rest.cut === true, rest);
  fresh();
  const woke = await a.hook("UserPromptSubmit", { prompt: "<task-notification>끝난 작업</task-notification>" });
  check("하네스의 알림은 새 요청이 아니라 단계로만 알린다", POSTS(woke).join() === `${a.id}/active` && !woke[0].body.includes("끝난 작업"), woke);

  const turn = async (t, env = {}) => { fresh(); const r = []; for (const [e, o] of [["SessionStart", { source: "startup" }], ["UserPromptSubmit", { prompt: "부탁" }], ["PostToolUse", { tool_name: "Bash", tool_input: {} }], ["Notification", { notification_type: "permission_prompt" }], ["Stop", {}], ["UserPromptSubmit", { prompt: "부탁" }], ["SessionEnd", { reason: "logout" }]]) r.push(...await t.hook(e, o, env)); return POSTS(r); };
  const loud = await turn(talk()), quiet = {};
  for (const [name, env] of Object.entries({ "읽기 전용": { LIVELY_MODE: "readonly" }, 비공개: { LIVELY_MODE: "incognito" }, "claude -p": { CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }, "사람이 없는 실행": { CLAUDE_CODE_SESSION_ATTENDED: "0" }, "라이블리 끄기": { LIVELY_OFF: "1" } })) quiet[name] = await turn(talk(), env);
  for (const [name, dir] of [["꺼 둔 대화", "session-off"], ["읽기 전용으로 바꾼 대화", "session-mode"]]) {
    const t = talk(); mkdirSync(join(LIVELY, dir), { recursive: true }); writeFileSync(join(LIVELY, dir, t.sid), "readonly"); quiet[name] = await turn(t);
  }
  for (const h of ["grok", "antigravity", "opencode"]) quiet[h] = await turn(talk(h));
  check("꺼 두었거나 기록하지 않는 대화, 스크립트가 띄운 실행, 대화 번호를 확인할 수 없는 하네스는 아무것도 보내지 않는다", loud.length === 5 && Object.values(quiet).every((r) => r.length === 0), { loud, quiet });

  fresh();
  const cx = talk("codex"), c1 = said(await cx.hook("UserPromptSubmit", { turn_id: "t1", prompt: "부탁" }), "/last-prompt")[0], c2 = await cx.hook("Stop", { turn_id: "t1" }), cu = await talk("cursor").hook("UserPromptSubmit", { prompt: "부탁" });
  check("코덱스와 커서도 제 대화 번호로 알리고 코덱스는 턴 번호를 싣는다", c1?.request_ref && c1.harness === "codex" && c2[0]?.session === cx.id && said(c2, "/active")[0].request_ref === c1.request_ref && /^cursor-/.test(cu[0]?.session), { c1, c2, cu });
  writeFileSync(join(LIVELY, "token"), "file-token\n"); fresh();
  const own = await talk().hook("UserPromptSubmit", { prompt: "부탁" }); rmSync(join(LIVELY, "token"));
  check("사람이 연 셸의 자격은 이 컴퓨터에 로그인한 것이 먼저다", own[0]?.auth === "Bearer file-token", own);

  slowMs = 6_000; fresh();
  const slow = talk(), from = Date.now(); await slow.hook("UserPromptSubmit", { prompt: "부탁" }); const took = Date.now() - from; slowMs = 0;
  check("서버가 답하지 않아도 입력을 오래 붙잡지 않는다", took < 3_500, took);
}

server.close();
rmSync(SANDBOX, { recursive: true, force: true });
console.log(`work-flag-lifecycle tests: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`);
if (fail) process.exit(1);
