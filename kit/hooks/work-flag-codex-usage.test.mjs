#!/usr/bin/env node
// @lively-test exclusive — 훅의 보고 요청은 1.2초에 끊긴다 · 가짜 게이트웨이가 그 안에 받아야 한다(혼자 돈다, scripts/test-runner-schedule.mjs).
// 코덱스 턴 끝 사용량 보고의 **배선** 사양테스트(#6302) — work-flag 를 실제 프로세스로 띄우고, 루프백 스텁 게이트웨이가 받은
//  POST(부작용)로 단언한다. 무엇이 어디로 몇 번 나갔나를 본다(로그 문구 아님).
//   W1 코덱스 Stop(대화 기록에 한도 있음)          → POST /api/ui/terminal/usage 1건 · 본문 = 상태줄과 같은 꼴 + harness:"codex"
//   W2 Claude Stop(같은 대화 기록)                 → /usage 0건 — Claude 의 사용량은 상태줄 입구 몫이다(/active 는 나간다 — 배선 단언)
//   W3 사람 박스 안의 `codex exec` Stop           → /usage 0건 — 안쪽 실행은 박스 이름으로 사용량을 보내지 않는다(nested-run.mjs)
//   W4 코덱스 UserPromptSubmit(같은 대화 기록)     → /usage 0건 — 턴 끝에서만 보낸다
//   C1 Claude 상태줄(usage-report.mjs 직접 실행)  → /usage 1건 · 본문 {rate_limits} 그대로(harness 없음 — 종전 본문)
//  실행: node kit/hooks/work-flag-codex-usage.test.mjs  (npm test 체인에 포함). 실 ~/.lively·/tmp 무접촉(샌드박스 HOME/TMPDIR).
//  ⚠ 인프로세스 스텁이 응답하려면 이벤트루프가 돌아야 하므로 훅은 **비동기 spawn** 으로 띄운다(work-flag-lifecycle.test.mjs 와 같은 이유).
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import http from "node:http";
import { sandboxEnv } from "../testlib/os-sandbox.mjs";   // HOME/TMPDIR 만으론 윈도우 격리가 안 된다(#1510) · 라이블리 신원 env 를 비운다

const HOOKS = join(fileURLToPath(import.meta.url), "..");
const WORK_FLAG = join(HOOKS, "work-flag.mjs");
const USAGE_REPORT = join(HOOKS, "usage-report.mjs");
const SANDBOX = mkdtempSync(join(tmpdir(), "wf-codex-usage-"));
const HOME = join(SANDBOX, "home");
const TMP = join(SANDBOX, "tmp");
mkdirSync(join(HOME, ".lively"), { recursive: true });
mkdirSync(TMP, { recursive: true });

let pass = 0, fail = 0;
const ok = (name) => { pass++; console.log(`ok  ${name}`); };
const bad = (name, why) => { fail++; console.error(`FAIL ${name} — ${why}`); };

// 스텁 게이트웨이 — 받은 요청의 (method, path, authorization, body) 를 남긴다.
let reqs = [];
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    reqs.push({ method: req.method, path: req.url, auth: String(req.headers.authorization || ""), body });
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const GW = `http://127.0.0.1:${server.address().port}`;
const BOX = "box-test-abcd1234";

function run(script, input, env = {}, args = []) {
  reqs = [];
  return new Promise((resolve) => {
    const cp = spawn(process.execPath, [script, ...args], {
      env: {
        ...process.env, ...sandboxEnv({ home: HOME, tmp: TMP }),
        //  루프백 스텁만 허용하는 시험 판(HostEffects sandbox) — 직접 `node <이 파일>` 로 돌려도 같은 판이 되게 여기서 세운다.
        LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox",
        LIVELY_OFF: "", LIVELY_HOOKS_OFF: "", LIVELY_MODE: "", LIVELY_READONLY: "", LIVELY_INCOGNITO: "",
        LIVELY_TOKEN: "test-token", LIVELY_GATEWAY_URL: GW, LIVELY_SESSION_ID: BOX,
        LIVELY_SESSION_KIND: "human", CLAUDE_CODE_ENTRYPOINT: "", CLAUDE_CODE_SESSION_ATTENDED: "",
        ...env,
      },
      stdio: ["pipe", "ignore", "ignore"],
    });
    cp.stdin.write(JSON.stringify(input)); cp.stdin.end();
    cp.on("close", () => setImmediate(() => resolve(reqs.slice())));
    cp.on("error", () => resolve(reqs.slice()));
  });
}
//  시험마다 스로틀 상태를 지운다 — 앞 시험이 같은 값을 보냈다는 기록 때문에 «0건» 이 스로틀로 성립하면 그 시험은 아무것도 안 본다.
const fresh = () => { rmSync(join(HOME, ".lively", "usage-state"), { recursive: true, force: true }); rmSync(join(TMP, "lively-hooks"), { recursive: true, force: true }); };
const usagePosts = (r) => r.filter((x) => x.method === "POST" && x.path === "/api/ui/terminal/usage");

// 대화 기록 픽스처 — codex-cli 0.172.0 의 실제 줄 모양(첫 줄 session_meta · token_count 의 rate_limits). 지금 시각 기준 신선한 값.
const NOW = Date.now();
const TS = new Date(NOW - 30_000).toISOString();
const R5H = Math.floor(NOW / 1000) + 3600;
const R7D = Math.floor(NOW / 1000) + 5 * 86400;
const meta = (originator, source) => JSON.stringify({ timestamp: TS, type: "session_meta", payload: { id: "01a2781b-313c-72f3-99bd-9459d2d6b103", originator, source, cli_version: "0.172.0" } });
const tokenCount = JSON.stringify({ timestamp: TS, ordinal: 9, type: "event_msg", payload: { type: "token_count",
  info: { total_token_usage: { input_tokens: 900 } },
  rate_limits: { limit_id: "codex", limit_name: null,
    primary: { used_percent: 12.0, window_minutes: 300, resets_at: R5H },
    secondary: { used_percent: 20.0, window_minutes: 10080, resets_at: R7D },
    credits: { has_credits: true, unlimited: false, balance: null }, individual_limit: null, spend_control_reached: null, plan_type: "unknown", rate_limit_reached_type: null } } });
const done = JSON.stringify({ timestamp: TS, type: "event_msg", payload: { type: "task_complete" } });
const writeRollout = (name, originator, source) => { const p = join(SANDBOX, name); writeFileSync(p, [meta(originator, source), tokenCount, done].join("\n") + "\n"); return p; };
const TUI = writeRollout("rollout-2026-12-15T08-00-00-01a2781b-313c-72f3-99bd-9459d2d6b103.jsonl", "codex-tui", "cli");
const EXEC = writeRollout("rollout-2026-12-15T08-00-01-01a2781b-313c-72f3-99bd-9459d2d6b104.jsonl", "codex_exec", "exec");
const WANT = { five_hour: { used_percentage: 12, resets_at: R5H }, seven_day: { used_percentage: 20, resets_at: R7D } };
const stop = (sid, transcript_path) => ({ session_id: sid, hook_event_name: "Stop", stop_hook_active: false, turn_id: "t1", transcript_path });

// ── W1: 코덱스 Stop → /usage 1건(본문 매핑 · harness=codex · 그 세션의 토큰) ──
{
  fresh();
  const r = await run(WORK_FLAG, stop("01a2781b-313c-72f3-99bd-9459d2d6b103", TUI), { LIVELY_HARNESS: "codex" });
  const u = usagePosts(r);
  let body = null; try { body = JSON.parse(u[0]?.body ?? "null"); } catch { /* 아래에서 실패로 */ }
  (u.length === 1 && u[0].auth === "Bearer test-token" && JSON.stringify(body) === JSON.stringify({ rate_limits: WANT, harness: "codex" }))
    ? ok("W1 코덱스 Stop → POST /api/ui/terminal/usage 1건 {rate_limits:{five_hour,seven_day}, harness:'codex'}")
    : bad("W1 코덱스 Stop 사용량 보고", `usage=${u.length} body=${u[0]?.body} 전체=${JSON.stringify(r.map((x) => x.path))}`);
}

// ── W2: Claude Stop(같은 대화 기록) → /usage 0건 · 대조로 /active 는 나간다(훅이 돌았고 스텁이 받는다는 배선 단언) ──
{
  fresh();
  const r = await run(WORK_FLAG, stop("3f1b2c4d-0000-4000-8000-000000000002", TUI), { LIVELY_HARNESS: "" });
  const active = r.filter((x) => x.path === `/api/ui/terminal/sessions/${BOX}/active`);
  (usagePosts(r).length === 0 && active.length === 1)
    ? ok("W2 Claude Stop → /usage 0건(사용량은 상태줄 입구 몫) · /active 는 나감")
    : bad("W2 Claude Stop", `usage=${usagePosts(r).length} active=${active.length} 전체=${JSON.stringify(r.map((x) => x.path))}`);
}

// ── W3: 사람 박스 안의 `codex exec`(대화 기록 첫 줄이 exec 라고 말한다) Stop → /usage 0건 ──
{
  fresh();
  const r = await run(WORK_FLAG, stop("01a2781b-313c-72f3-99bd-9459d2d6b104", EXEC), { LIVELY_HARNESS: "codex", LIVELY_SESSION_KIND: "human" });
  usagePosts(r).length === 0
    ? ok("W3 사람 박스 안의 `codex exec` Stop → /usage 0건(박스 이름으로 사용량을 보내지 않는다)")
    : bad("W3 안쪽 실행이 사용량을 보냄", JSON.stringify(usagePosts(r)));
}

// ── W4: 코덱스 UserPromptSubmit(같은 대화 기록) → /usage 0건 · /active(busy) 는 나간다 ──
{
  fresh();
  const r = await run(WORK_FLAG, { session_id: "01a2781b-313c-72f3-99bd-9459d2d6b103", hook_event_name: "UserPromptSubmit", prompt: "다음 단계 진행", transcript_path: TUI },
    { LIVELY_HARNESS: "codex" });
  const active = r.filter((x) => x.path === `/api/ui/terminal/sessions/${BOX}/active`);
  (usagePosts(r).length === 0 && active.length === 1)
    ? ok("W4 코덱스 UserPromptSubmit → /usage 0건(턴 끝에서만) · /active 는 나감")
    : bad("W4 턴 시작에 사용량 보고", `usage=${usagePosts(r).length} active=${active.length}`);
}

// ── C1: Claude 상태줄 입구 — 본문이 종전 그대로 {rate_limits}(harness 없음) ──
{
  fresh();
  const rl = { five_hour: { used_percentage: 23.5, resets_at: 1000 }, seven_day: { used_percentage: 41.2, resets_at: 2000 } };
  const r = await run(USAGE_REPORT, { session_id: "3f1b2c4d-0000-4000-8000-000000000003", rate_limits: rl });
  const u = usagePosts(r);
  (u.length === 1 && u[0].body === JSON.stringify({ rate_limits: rl }))
    ? ok("C1 Claude 상태줄 → /usage 1건 · 본문 {rate_limits} 그대로(harness 없음)")
    : bad("C1 Claude 상태줄 본문", `usage=${u.length} body=${u[0]?.body}`);
}

server.close();
rmSync(SANDBOX, { recursive: true, force: true });
console.log(`work-flag codex usage tests: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`);
if (fail) process.exit(1);
