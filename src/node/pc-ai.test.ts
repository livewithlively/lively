import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { setImmediate as tick } from "node:timers/promises";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { memberAiEnv, memberHomes } from "./member-ai.js";
import { memberAiJobs, pcAiJobs, validPcAction, deviceAuthUrl } from "./pc-ai.js";

const id = "a".repeat(32);
const request = { id, ai: "claude", action: "login" };
function fixture(ok = true) {
  let killed = 0;
  const checks: string[] = [];
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null, signalCode: null, kill() { killed++; },
  });
  const jobs = pcAiJobs(async (ai, action) => { checks.push(ai + "/" + action); return ok; },
    () => child as unknown as ChildProcessWithoutNullStreams);
  return { ...jobs, child, checks, killed: () => killed };
}

test("only the active provider gets one paste and verified success", async () => {
  const f = fixture();
  assert.equal(f.handle(request).state, "running");
  f.child.stderr.write("https://claude.ai/oauth/authorize\nPaste code here:");
  assert.equal(f.handle({ ...request, action: "poll" }).paste, true);
  assert.equal(f.handle({ ...request, ai: "codex", action: "cancel" }).state, "expired");
  assert.equal(f.handle({ ...request, id: "b".repeat(32) }).state, "busy");
  assert.equal(f.handle({ ...request, action: "logout" }).state, "failed");
  for (const code of ["first", "duplicate"]) f.handle({ ...request, action: "submit", code });
  assert.equal(String(f.child.stdin.read()), "first\n");
  f.child.emit("close", 0);
  assert.equal(f.handle(request).state, "running");
  await tick();
  assert.deepEqual(f.handle(request), { state: "done" });
  assert.deepEqual(f.checks, ["claude/login"]);
});

test("device code and login expire on disconnect, late exit cannot report success", async () => {
  const f = fixture();
  const req = { ...request, ai: "codex" };
  f.handle(req);
  f.child.stdout.write("https://auth.openai.com/codex/device\nABCD-");
  f.child.stdout.write("1234\n");
  assert.equal(f.handle(req).code, "ABCD-1234");
  f.discard();
  f.child.emit("close", 0);
  await tick();
  assert.equal(f.killed(), 1);
  assert.deepEqual(f.checks, []);
  assert.deepEqual(f.handle({ ...req, action: "poll" }), { state: "expired" });
});

test("a successful exit alone never changes install, login or logout to done", async () => {
  for (const action of ["install", "login", "logout"]) {
    const f = fixture(false);
    f.handle({ ...request, action });
    f.child.emit("close", 0);
    await tick();
    assert.deepEqual(f.handle({ ...request, action: "poll" }), { state: "failed" });
    assert.deepEqual(f.checks, ["claude/" + action]);
  }
});

test("only known actions and provider URLs are accepted", () => {
  assert.equal(validPcAction({ ...request, action: "other" }), false);
  assert.equal(validPcAction({ ...request, ai: "unknown" }), false);
  assert.equal(validPcAction({ ...request, action: "submit", code: "a\nb" }), false);
  assert.equal(deviceAuthUrl("claude", "https://auth.openai.com/"), undefined);
  assert.equal(deviceAuthUrl("codex", "https://unrelated.invalid/"), undefined);
});

test("a cancelled verification cannot publish after the next job", async () => {
  const output: string[] = [];
  const first = fixture(), second = fixture();
  let resume = () => {};
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const jobs = pcAiJobs(async (_ai, action, current) => {
    if (action === "login") await gate;
    if (current()) output.push(action);
    return true;
  }, (_ai, action) => (action === "login" ? first : second).child as unknown as ChildProcessWithoutNullStreams);
  jobs.handle(request);
  first.child.emit("close", 0);
  jobs.handle({ ...request, action: "cancel" });
  jobs.handle({ ...request, action: "logout", id: "b".repeat(32) });
  second.child.emit("close", 0);
  await tick();
  resume();
  await tick();
  assert.deepEqual(output, ["logout"]);
});


test("shared profile operations do not expose the owner's login or cross member boundaries", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "member-ai-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const alice = memberHomes("a.b", root), bob = memberHomes("a-b", root);
  assert.notEqual(alice.claudeRoot, bob.claudeRoot);
  assert.notEqual(alice.codexHome, bob.codexHome);
  assert.ok(memberHomes("../a", root).claudeRoot.startsWith(root + path.sep));
  assert.deepEqual(memberAiEnv(alice, { OPENAI_API_KEY: "test", CLAUDE_CODE_OAUTH_TOKEN: "test", LIVELY_TOKEN: "test" }),
    { CLAUDE_CONFIG_DIR: alice.claudeRoot, CODEX_HOME: alice.codexHome });
  const installed: string[] = [];
  const state = new Map<string, boolean>();
  const shared = memberAiJobs(() => installed, async (keys, env) =>
    ({ logins: Object.fromEntries(keys.map(k => [k, state.get(env.CODEX_HOME + k) ?? false])) }),
    async ai => { installed.push(ai); return true; }, (ai, action, env) => {
      const f = fixture();
      if (action !== "install") state.set(env!.CODEX_HOME + ai, action === "login");
      queueMicrotask(() => f.child.emit("close", 0));
      return f.child as unknown as ChildProcessWithoutNullStreams;
    }, root);
  t.after(shared.discard);
  let counter = 0;
  const status = (member: string) => shared.handle({ member, action: "status" }) as Promise<Record<string, boolean>>;
  for (const ai of ["claude", "codex"]) {
    for (const [member, action] of [["a.b", "install"], ["a.b", "login"], ["a-b", "login"], ["a.b", "logout"]]) {
      const job = { id: String(++counter).padStart(32, "0"), ai, action, member };
      assert.deepEqual(shared.handle(job), { state: "running" });
      await tick();
      assert.deepEqual(shared.handle({ ...job, action: "poll", member: "other" }), { state: "expired" });
      assert.deepEqual(shared.handle({ ...job, action: "poll" }), { state: "done" });
      assert.equal((await status(member!))[ai], action === "login");
    }
    assert.equal((await status("a-b"))[ai], true);
    assert.equal((await status("a.b"))[ai], false);
  }
});
