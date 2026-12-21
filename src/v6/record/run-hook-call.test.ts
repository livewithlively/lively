// 실행에 실린 훅을 부르는 얇은 실행기(#6666) — 진짜 node 로 띄워 잰다. DB 없음.
//  이게 틀리면: 위험을 막으려고 배정한 훅이 에이전트의 실행에서만 어긋난 이름을 받아 지나치거나, 막으라고 답하고도 막지 못한다. 또는 끝나지 않는 훅 하나가 일을 세운다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   N1  이름 앞의 «lively:» 는 skill · subagent_type · agent_type 에서만 떨어진다 · 명령 글과 도구 이름은 그대로 · 붙지 않은 이름도 그대로
//   N2  읽지 못하는 입력(JSON 아님 · 빈 입력) · tool_input 없음 → 그대로 넘긴다
//   N3  막으라고 답하고 오류로 끝난 훅 → 답이 살고 0 으로 끝난다(사람의 러너와 같다)
//   N4  2 로 끝난 훅 → 2 와 까닭을 그대로 넘긴다(하네스의 «막기»)
//   N5  끝나지 않는 훅 → 정한 초에 끊고 그때까지의 답은 살린다
//   N6  입력을 읽지 않고 끝나는 훅 · 출력을 쥔 자식을 남기는 훅 → 매달리지 않는다
//   N9  큰 답(2MB)은 잘리지 않는다 · 끝없이 찍는 훅은 시간보다 먼저 상한에서 끊긴다
//   N7  훅이 받는 환경 — 끊기는 때 · 하네스 이름
//   N8  PATH 에 node 가 없어도 돈다 · 훅 파일이 없으면 까닭을 남기고 막지 않는다
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { HOOK_CALL_FILE, HOOK_CALL_SOURCE, hookCommand } from "./run-hook-call.js";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lvly-hook-call-")); fs.mkdirSync(path.join(DIR, "hooks")); fs.writeFileSync(path.join(DIR, "hooks", HOOK_CALL_FILE), HOOK_CALL_SOURCE);
after(() => { fs.rmSync(DIR, { recursive: true, force: true }); });
/** 하네스가 부르듯 셸로 부른다. */
async function call(id: string, source: string | null, input: string, o: { seconds?: number; env?: Record<string, string> } = {}): Promise<{ code: number | null; out: string; err: string; ms: number }> {
  if (source !== null) fs.writeFileSync(path.join(DIR, "hooks", `${id}.mjs`), source);
  const from = Date.now(), p = spawn("/bin/sh", ["-c", hookCommand(id, o.seconds ?? 10)], { env: { PATH: process.env.PATH ?? "", CLAUDE_CONFIG_DIR: DIR, LVLY_NODE: process.execPath, ...o.env }, stdio: ["pipe", "pipe", "pipe"] });
  const out: Buffer[] = [], err: Buffer[] = []; p.stdout.on("data", (d) => { out.push(d); }); p.stderr.on("data", (d) => { err.push(d); }); p.stdin.on("error", () => { /* 먼저 끝났다 */ }); p.stdin.end(input);
  const code = await new Promise<number | null>((ok) => p.on("close", ok)); return { code, out: Buffer.concat(out).toString("utf8"), err: Buffer.concat(err).toString("utf8"), ms: Date.now() - from };
}
const ECHO = `let s = ""; for await (const c of process.stdin) s += c; process.stdout.write(s);`;
const DENY = JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "안 된다" } });

test("★ N1 훅은 배정된 이름을 받는다 — 앞에 붙은 lively: 는 이름 칸에서만 떨어진다", async () => {
  const seen = async (j: unknown): Promise<unknown> => JSON.parse((await call("echo", ECHO, JSON.stringify(j))).out);
  assert.deepEqual(await seen({ tool_name: "Skill", tool_input: { skill: "lively:refund-check", args: "lively:x" } }), { tool_name: "Skill", tool_input: { skill: "refund-check", args: "lively:x" } });
  assert.deepEqual(await seen({ tool_name: "Agent", agent_type: "lively:lead", tool_input: { subagent_type: "lively:reviewer", prompt: "lively:y" } }), { tool_name: "Agent", agent_type: "lead", tool_input: { subagent_type: "reviewer", prompt: "lively:y" } });
  for (const same of [{ tool_name: "Bash", tool_input: { command: "echo lively:z" } }, { tool_name: "Skill", tool_input: { skill: "plain" } }, { tool_name: "Skill", tool_input: { skill: "other:lively:x" } }, { tool_name: "lively:odd", tool_input: { skill: 3 } }]) assert.deepEqual(await seen(same), same);
});
test("N2 읽지 못하는 입력은 그대로 넘긴다", async () => { for (const raw of ["", "JSON 이 아니다", "[1,2]", JSON.stringify({ hook_event_name: "Stop" }), JSON.stringify({ tool_input: null })]) assert.equal((await call("echo", ECHO, raw)).out, raw); });
test("★ N3 막으라고 답하고 죽은 훅도 막는다 — 사람의 러너처럼 답을 살린다", async () => {
  for (const tail of ["process.exitCode = 1;", "throw new Error('뒷정리 실패');"]) { const r = await call("crash", `process.stdout.write(${JSON.stringify(DENY)}); ${tail}`, "{}"); assert.deepEqual([r.code, r.out], [0, DENY], tail); }
});
test("★ N4 2 로 끝난 훅은 하네스의 «막기» 다 — 까닭과 함께 그대로 넘긴다", async () => { const r = await call("two", `process.stderr.write("그 명령은 안 된다"); process.exitCode = 2;`, "{}"); assert.deepEqual([r.code, r.err], [2, "그 명령은 안 된다"]); });
test("★ N5 끝나지 않는 훅은 정한 초에 끊고, 그때까지의 답은 살린다", async () => {
  const r = await call("hang", `process.on("SIGTERM", () => {}); process.stdout.write(${JSON.stringify(DENY)}); setInterval(() => {}, 1000);`, "{}", { seconds: 1 });
  assert.deepEqual([r.code, r.out], [0, DENY]); assert.ok(r.ms >= 1000 && r.ms < 9000, `${r.ms}ms`);
});
test("★ N6 입력을 읽지 않거나 자식을 남기는 훅에 매달리지 않는다", async () => {
  const r = await call("deaf", `process.stdout.write("끝"); process.exit(0);`, JSON.stringify({ tool_input: { content: "x".repeat(3_000_000) } })); assert.deepEqual([r.code, r.out], [0, "끝"]);
  const g = await call("parent", `import { spawn } from "node:child_process"; spawn(process.execPath, ["-e", "setTimeout(() => {}, 15000)"], { stdio: ["ignore", "inherit", "inherit"], detached: true }).unref(); process.stdout.write("답"); process.exitCode = 0;`, "{}", { seconds: 12 });
  assert.equal(g.out, "답"); assert.ok(g.ms < 9000, `${g.ms}ms — 자식이 끝나기를 기다렸다`);
});
test("N7 훅이 받는 환경 — 끊기는 때와 하네스 이름", async () => { const r = await call("env", `process.stdout.write([process.env.LIVELY_HOOK_TIMEOUT_MS, process.env.LIVELY_HARNESS, process.env.KEEP].join())`, "{}", { seconds: 7, env: { KEEP: "그대로" } }); assert.equal(r.out, "7000,claude,그대로"); });
test("★ N8 PATH 에 node 가 없어도 돈다 · 훅 파일이 없으면 까닭을 남기고 막지 않는다", async () => {
  assert.equal((await call("echo", ECHO, "{}", { env: { PATH: "/nonexistent" } })).out, "{}");
  const r = await call("missing", null, "{}"); assert.deepEqual([r.code, r.out], [0, ""]); assert.match(r.err, /missing\.mjs/);
});
test("★ N9 큰 답은 잘리지 않고, 끝없이 찍는 훅은 상한에서 끊긴다", async () => {
  const r = await call("big", `process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "가".repeat(700000) } }));`, "{}");
  assert.equal(JSON.parse(r.out).hookSpecificOutput.permissionDecision, "deny"); assert.equal(JSON.parse(r.out).hookSpecificOutput.permissionDecisionReason.length, 700000);
  const f = await call("flood", `const x = "y".repeat(1 << 20); const go = () => { while (process.stdout.write(x)); process.stdout.once("drain", go); }; go();`, "{}", { seconds: 60 });
  assert.equal(f.code, 0); assert.ok(f.ms < 20000 && f.out.length < 8_000_000, `${f.ms}ms · ${f.out.length}자`);
});
