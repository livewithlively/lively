#!/usr/bin/env node
// 시작 글에서 기본 에이전트의 역할을 빼는 것은 담당의 글이 첫 요청에 따로 가는 대화뿐인가(#6933) — 가짜 게이트웨이 + 실제 훅 프로세스.
//  어느 대화가 그런지는 서버가 정한다(session_context 를 함께 준다 — src/v6/record/role-once.pg-test.mjs). 여기서는 훅이 언제 묻고 무엇을 싣는지만 본다.
//   R1 라이블리가 띄운 세션 → 하네스를 밝히고 묻는다 · 받은 session_context 를 싣는다 · 캐시(context.md)에는 전문을 둔다
//   R2 서버가 session_context 를 주지 않음(옛 서버 · 담당의 글이 가지 않는 대화) → 전문을 싣는다
//   R3 사람이 연 셸 → 하네스를 밝히지 않는다 · 전문을 싣는다
//   R4 세션 안에서 띄운 비대화 실행 → 담당의 글을 받지 않으므로 밝히지 않는다 · 전문을 싣는다
//   R5 코덱스도 R1 과 같다
//  실행: node kit/hooks/session-preload-role.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sandboxEnv } from "../testlib/os-sandbox.mjs";

const HOOK = process.env.PRELOAD_TEST_HOOK || path.join(path.dirname(fileURLToPath(import.meta.url)), "session-preload.mjs");
const FULL = "# 회사 컨텍스트\n## 에이전트 — 리브\n기본 역할 전문\n## 규칙\n공통 규칙", BASE = "# 회사 컨텍스트\n## 규칙\n공통 규칙";
let pass = 0; const ok = (n) => { pass++; console.log(`ok  ${n}`); };

const hits = []; let withRole = true;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  res.setHeader("content-type", "application/json");
  if (u.pathname !== "/api/ui/org/preview") { res.statusCode = 404; return void res.end("{}"); }
  hits.push({ query: u.search, session: req.headers["x-lively-session"] ?? null });
  res.end(JSON.stringify({ context: FULL, ...(withRole && u.searchParams.get("harness") ? { session_context: BASE } : {}) }));
});
//  시험용 호스트 효과(sandbox)는 루프백 포트 32768 이상만 연다 — 포트를 직접 고른다(record-scope.test.mjs 와 같은 까닭).
for (let i = 0; ; i++) {
  const port = 40000 + Math.floor(Math.random() * 20000);
  if (await new Promise((r) => { server.once("error", () => r(false)); server.listen(port, "127.0.0.1", () => r(true)); })) break;
  if (i > 50) throw new Error("가짜 게이트웨이 포트를 잡지 못했습니다");
}

const roots = [];
async function begin(env = {}, input = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "preload-role-")), home = path.join(root, "home"), tmp = path.join(root, "tmp");
  roots.push(root); fs.mkdirSync(path.join(home, ".lively"), { recursive: true }); fs.mkdirSync(tmp);
  const from = hits.length;
  const child = spawn(process.execPath, [HOOK], { cwd: home, stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, ...sandboxEnv({ home, tmp }),
    LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox", LIVELY_TOKEN: "t", LIVELY_GATEWAY_URL: `http://127.0.0.1:${server.address().port}`, LIVELY_HARNESS: "", ...env } });
  let out = ""; child.stdout.on("data", (c) => { out += c; });
  child.stdin.end(JSON.stringify({ session_id: "3f1b2c4d-0000-4000-8000-000000000001", hook_event_name: "SessionStart", source: "startup", ...input }));
  assert.equal(await new Promise((r) => child.on("close", r)), 0);
  let cached = ""; try { cached = fs.readFileSync(path.join(home, ".lively", "context.md"), "utf8"); } catch { /* 없다 */ }
  return { out, cached, asked: hits.slice(from) };
}
const own = { LIVELY_SESSION_ID: "box-test-aabbccdd", LIVELY_SESSION_KIND: "human" };
const hasRole = (t) => t.includes("기본 역할 전문"), hasRules = (t) => t.includes("공통 규칙");

try {
  let r = await begin(own);
  assert.deepEqual(r.asked, [{ query: "?harness=claude", session: own.LIVELY_SESSION_ID }]);
  assert.ok(!hasRole(r.out) && hasRules(r.out), r.out);
  assert.ok(hasRole(r.cached) && hasRules(r.cached), "캐시에는 전문을 둔다 — 오프라인으로 연 셸이 읽는다");
  ok("R1 라이블리가 띄운 세션은 역할을 뺀 글을 싣고 캐시에는 전문을 둔다");

  withRole = false; r = await begin(own); withRole = true;
  assert.ok(hasRole(r.out) && hasRules(r.out), r.out);
  ok("R2 서버가 따로 주지 않으면 전문을 싣는다");

  r = await begin({ LIVELY_RUN: "1" });
  assert.deepEqual(r.asked.map((h) => h.query), [""]);
  assert.ok(hasRole(r.out), r.out);
  ok("R3 사람이 연 셸은 전문을 싣는다");

  r = await begin({ ...own, CLAUDE_CODE_ENTRYPOINT: "sdk-cli" });
  assert.deepEqual(r.asked.map((h) => h.query), [""]);
  assert.ok(hasRole(r.out), r.out);
  ok("R4 세션 안에서 띄운 비대화 실행은 전문을 싣는다");

  r = await begin({ ...own, LIVELY_HARNESS: "codex" });
  assert.deepEqual(r.asked.map((h) => h.query), ["?harness=codex"]);
  assert.ok(!hasRole(r.out) && hasRules(r.out), r.out);
  ok("R5 코덱스도 같다");
  console.log(`\n${pass} passed`);
} finally {
  await new Promise((r) => server.close(r));
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
}
