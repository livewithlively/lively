#!/usr/bin/env node
// @lively-test exclusive — 훅의 보고 요청은 1.2초에 끊긴다 · 가짜 게이트웨이가 그 안에 받아야 한다(혼자 돈다, scripts/test-runner-schedule.mjs).
// 턴 끝을 막은 훅의 «이어 간다» 보고 (#5964, stop-hold.mjs) — 훅을 실제 프로세스로 띄우고 가짜 게이트웨이가 받은 요청으로 단언한다.
//
//  왜: work-flag 는 Stop 마다 idle 을 보낸다. 같은 Stop 에서 다른 훅이 막으면(decision:block) AI 는 이어 가는데 데스크톱 앱은 그 idle 을
//   «작업을 마쳤어요» 로 띄웠다(원준 2026-12-06). 막은 훅이 게이트웨이에 {state:"busy", hold:true} 를 보내야 게이트웨이가 그 idle 을 버린다.
//
//   G1 기록 게이트가 막으면 → POST …/active {state:busy, hold:true} · 토큰 · 세션 머리 · 막기 출력은 그대로
//   G2 기록 게이트가 안 막으면(이미 기록함) → 보고 없음
//   G3 라이블리가 띄운 세션(box-)이 아니면 → 막기는 그대로 · 보고 없음(남의 세션 이름으로 보내지 않는다)
//   R1 조직 Stop 훅이 막으면(run-custom) → hold 보고
//   R2 조직 Stop 훅이 안 막으면 → 보고 없음
//   R3 이미 이어 간 턴(stop_hook_active)이면 → 막기도 보고도 없음
//   U1 토큰이 없으면 보내지 않는다 · 게이트웨이가 늦으면 1.2초에 끊고 false
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import http from "node:http";
import { offlineLivelyEnv } from "../testlib/os-sandbox.mjs";
import { reportStopHold } from "./stop-hold.mjs";

const HERE = join(fileURLToPath(import.meta.url), "..");
const GATE = join(HERE, "stop-writeback-gate.mjs");
const RUNNER = join(HERE, "run-custom.mjs");
const SANDBOX = mkdtempSync(join(tmpdir(), "stop-hold-test-"));
const HOME = join(SANDBOX, "home");
const TMP = join(SANDBOX, "tmp");
const FLAG_DIR = join(TMP, "lively-hooks");
mkdirSync(join(HOME, ".lively"), { recursive: true });
mkdirSync(FLAG_DIR, { recursive: true });

let pass = 0, fail = 0;
const ok = (name) => { pass++; console.log(`ok  ${name}`); };
const bad = (name, why) => { fail++; console.error(`FAIL ${name} — ${why}`); };

//  가짜 게이트웨이 — 조직 훅 목록(GET)을 주고, 받은 POST 를 남긴다.
let reqs = [];
let orgHooks = [];
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    reqs.push({ method: req.method, path: req.url, body, auth: req.headers.authorization || "", session: req.headers["x-lively-session"] || "" });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(req.method === "GET" && req.url.startsWith("/api/ui/org/runner/hooks") ? JSON.stringify({ hooks: orgHooks }) : "{}");
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const GW = `http://127.0.0.1:${server.address().port}`;
const BOX = "box-test-hold0001";

const ENV = {
  ...process.env, ...offlineLivelyEnv(), HOME, LIVELY_HOME: HOME, USERPROFILE: HOME, TMPDIR: TMP, TMP, TEMP: TMP,
  LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox",
  LIVELY_OFF: "", LIVELY_HOOKS_OFF: "", LIVELY_MODE: "", LIVELY_READONLY: "", LIVELY_INCOGNITO: "", LIVELY_HARNESS: "",
  LIVELY_HOOK_LIST_TTL_MS: "0",   // 세션별 목록 재사용을 끈다 — 시험마다 게이트웨이의 목록을 새로 받는다
  LIVELY_TOKEN: "test-token", LIVELY_GATEWAY_URL: GW, LIVELY_SESSION_ID: BOX,
};

function runProc(file, args, input, env = {}) {
  reqs = [];
  //  러너는 받아 둔 조직 훅 목록을 잠시 다시 쓴다 — 시험마다 게이트웨이에서 새로 받게 지운다.
  rmSync(join(HOME, ".lively", "custom-hooks-Stop.json"), { force: true });
  return new Promise((resolve) => {
    let out = "";
    const cp = spawn(process.execPath, [file, ...args], { env: { ...ENV, ...env }, stdio: ["pipe", "pipe", "ignore"] });
    cp.stdout.on("data", (c) => { out += c; });
    cp.stdin.write(JSON.stringify(input)); cp.stdin.end();
    cp.on("close", () => setImmediate(() => resolve({ out, reqs: reqs.slice() })));
    cp.on("error", () => resolve({ out, reqs: reqs.slice() }));
  });
}
const holds = (r) => r.reqs.filter((x) => x.method === "POST" && x.path === `/api/ui/terminal/sessions/${BOX}/active`);
const blocked = (out) => out.split("\n").some((l) => { try { return JSON.parse(l).decision === "block"; } catch { return false; } });

let n = 0;
//  기록 게이트가 막을 세션(라이블리 작업 · 파일 작업함 · 기록 없음)
const gateSession = ({ wrote = false } = {}) => {
  const id = `g${++n}`;
  writeFileSync(join(FLAG_DIR, `${id}.lively`), "");
  writeFileSync(join(FLAG_DIR, `${id}.worked`), "");
  if (wrote) writeFileSync(join(FLAG_DIR, `${id}.writeback`), "");
  return { session_id: id, hook_event_name: "Stop", stop_hook_active: false, cwd: TMP };
};

try {
  {
    const r = await runProc(GATE, [], gateSession());
    const h = holds(r);
    let body = null; try { body = JSON.parse(h[0]?.body || "null"); } catch { /* */ }
    blocked(r.out) && h.length === 1 && body?.state === "busy" && body?.hold === true && h[0].auth === "Bearer test-token" && h[0].session === BOX
      ? ok("G1 기록 게이트가 막으면 «이어 간다»(busy·hold) 를 보낸다 — 막기 출력은 그대로")
      : bad("G1 게이트 hold", `block=${blocked(r.out)} reqs=${JSON.stringify(r.reqs)}`);
  }
  {
    const r = await runProc(GATE, [], gateSession({ wrote: true }));
    !blocked(r.out) && holds(r).length === 0 ? ok("G2 안 막으면 보고 없음") : bad("G2", `out=${r.out} reqs=${JSON.stringify(r.reqs)}`);
  }
  {
    const r = await runProc(GATE, [], gateSession(), { LIVELY_SESSION_ID: "" });
    blocked(r.out) && r.reqs.length === 0 ? ok("G3 box 세션이 아니면 막기는 그대로 · 보고 없음") : bad("G3", `out=${r.out} reqs=${JSON.stringify(r.reqs)}`);
  }

  const hook = (id, src) => ({ id, event: "Stop", matcher: null, timeout_sec: 5, source_code: src, content_hash: createHash("sha256").update(src).digest("hex") });
  const blockSrc = 'process.stdout.write(JSON.stringify({decision:"block",reason:"경로로 다시"}) + "\\n");\n';
  {
    orgHooks = [hook("r1-block", blockSrc)];
    const r = await runProc(RUNNER, ["Stop"], { session_id: "r1", hook_event_name: "Stop", stop_hook_active: false });
    const h = holds(r);
    let body = null; try { body = JSON.parse(h[0]?.body || "null"); } catch { /* */ }
    blocked(r.out) && h.length === 1 && body?.hold === true
      ? ok("R1 조직 Stop 훅이 막으면 러너가 «이어 간다» 를 보낸다")
      : bad("R1 러너 hold", `out=${r.out} reqs=${JSON.stringify(r.reqs.map((x) => [x.method, x.path]))}`);
  }
  {
    orgHooks = [hook("r2-quiet", "// 아무 말 없음\n")];
    const r = await runProc(RUNNER, ["Stop"], { session_id: "r2", hook_event_name: "Stop", stop_hook_active: false });
    !blocked(r.out) && holds(r).length === 0 ? ok("R2 안 막으면 보고 없음") : bad("R2", `out=${r.out} reqs=${JSON.stringify(r.reqs.map((x) => [x.method, x.path]))}`);
  }
  {
    orgHooks = [hook("r3-block", blockSrc)];
    const r = await runProc(RUNNER, ["Stop"], { session_id: "r3", hook_event_name: "Stop", stop_hook_active: true });
    !blocked(r.out) && holds(r).length === 0 ? ok("R3 이미 이어 간 턴이면 막기도 보고도 없음") : bad("R3", `out=${r.out} reqs=${JSON.stringify(r.reqs.map((x) => [x.method, x.path]))}`);
  }
  {
    //  U1 — 순수 호출: 토큰이 없으면 보내지 않는다 · 늦는 게이트웨이는 끊는다
    let called = 0;
    const none = await reportStopHold({ env: { LIVELY_SESSION_ID: BOX }, home: join(SANDBOX, "nobody"), fetchImpl: async () => { called++; return { ok: true }; } });
    const t0 = Date.now();
    const slow = await reportStopHold({
      env: { LIVELY_SESSION_ID: BOX, LIVELY_TOKEN: "t", LIVELY_GATEWAY_URL: "http://gw" }, home: join(SANDBOX, "nobody"), timeoutMs: 100,
      fetchImpl: (_u, o) => new Promise((_res, rej) => o.signal.addEventListener("abort", () => rej(new Error("aborted")))),
    });
    none === false && called === 0 && slow === false && Date.now() - t0 < 1000
      ? ok("U1 토큰 없으면 안 보낸다 · 늦으면 끊고 false(턴을 붙잡지 않는다)")
      : bad("U1", `none=${none} called=${called} slow=${slow} ms=${Date.now() - t0}`);
  }
} finally {
  server.close();
  rmSync(SANDBOX, { recursive: true, force: true });
}
console.log(`stop-hold: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
