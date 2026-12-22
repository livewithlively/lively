import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { setImmediate as tick } from "node:timers/promises";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { bindVerifiedClaudeProfile, memberAiEnv, memberHomes } from "./member-ai.js";
import { memberAiJobs, pcAiJobs, validPcAction, deviceAuthUrl } from "./pc-ai.js";
import { codexAccountIdentity, fileIdentitySource } from "./ai-account-identity.js";
import { codexAuthParserSource } from "../org/credentials/codex-auth.js";

const id = "a".repeat(32);
const request = { id, ai: "claude", action: "login" };

test("shared PC identity uses the requested member profile and only returns the provider identity", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lvly-pc-identity-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = memberHomes("member-a", root).codexHome;
  fs.mkdirSync(home, { recursive: true });
  const file = path.join(home, "auth.json");
  const claims = Buffer.from(JSON.stringify({ email: "member-a@example.test" })).toString("base64url");
  const accountId = "ec9b8bc0-9057-4492-beb4-5f2069696f4e";
  fs.writeFileSync(file, JSON.stringify({ tokens: { access_token: "private-token", id_token: `a.${claims}.b`, account_id: accountId } }));
  let storage: string | undefined, reportedHome = home;
  let account: { type: string; email?: string } = { type: "chatgpt", email: "member-a@example.test" };
  const server = {
    initialize: async () => ({ codexHome: reportedHome }), accountStorage: async () => storage,
    readAccount: async () => ({ account, workspaceRouting: { chatgptAccountId: accountId } }), close() {},
  };
  const jobs = memberAiJobs(() => ["codex"], async () => ({ logins: {} }), async () => true, undefined, root,
    (ai, env, memberProfile) => {
      assert.equal(ai, "codex");
      assert.equal(memberProfile, true);
      assert.equal(env.CODEX_HOME, home);
      return codexAccountIdentity(server, env.CODEX_HOME);
    });
  const get = (member: string) => jobs.handle({ action: "identity", ai: "codex", member });
  assert.deepEqual(await get("member-a"), { identity: null }, "an auth file does not prove which store is active");
  storage = "keyring";
  assert.deepEqual(await get("member-a"), { identity: null }, "a stale auth file must not represent the keyring account");
  storage = "file";
  reportedHome = root;
  assert.deepEqual(await get("member-a"), { identity: null }, "reject a CLI using a different profile");
  reportedHome = home;
  assert.deepEqual(await get("member-a"), { identity: "member-a@example.test" });
  assert.deepEqual(await get("member-b"), { identity: null });

  const source = fileIdentitySource(codexAuthParserSource()) + '\nprocess.stdout.write(JSON.stringify(fileAccountIdentity("codex", process.argv[1], require("node:fs"))));';
  const result = spawnSync(process.execPath, ["-e", source, file], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '"member-a@example.test"');

  account = { type: "chatgpt", email: "unrelated@example.test" };
  assert.deepEqual(await get("member-a"), { identity: null }, "the active identity must match the member's regular credential file");
  fs.writeFileSync(file, JSON.stringify({ tokens: { access_token: "private-token", account_id: accountId } }));
  account = { type: "chatgpt" };
  assert.deepEqual(await get("member-a"), { identity: accountId });
  account = { type: "apiKey" };
  assert.deepEqual(await get("member-a"), { identity: null });

  fs.symlinkSync(path.dirname(home), path.dirname(memberHomes("member-b", root).codexHome), "junction");
  assert.deepEqual(await get("member-b"), { identity: null }, "never follow a linked profile ancestor");
  if (process.platform !== "win32") {
    const linkedAuth = path.join(root, "outside-auth.json");
    fs.renameSync(file, linkedAuth);
    fs.symlinkSync(linkedAuth, file);
    account = { type: "chatgpt" };
    assert.deepEqual(await get("member-a"), { identity: null }, "never follow a linked credential file");
  }
});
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

test("shared status and actions reuse only the verified personal Claude directory", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "member-ai-"));
  const gateway = process.env.LIVELY_GATEWAY_URL;
  t.after(() => {
    if (gateway === undefined) delete process.env.LIVELY_GATEWAY_URL;
    else process.env.LIVELY_GATEWAY_URL = gateway;
    fs.rmSync(root, { recursive: true, force: true });
  });
  process.env.LIVELY_GATEWAY_URL = "https://one.example";
  const member = "a-b";
  const fresh = memberHomes(member, root);
  const legacy = path.join(root, member, "claude");
  fs.mkdirSync(legacy, { recursive: true });
  // A directory alone is ambiguous: "a.b" also used to map to "a-b".
  assert.deepEqual(memberHomes(member, root), fresh);
  assert.throws(() => bindVerifiedClaudeProfile("a.b", root));
  bindVerifiedClaudeProfile(member, root);
  assert.deepEqual(memberHomes(member, root), { ...fresh, claudeRoot: legacy });
  assert.notEqual(memberHomes("a.b", root).claudeRoot, legacy);
  process.env.LIVELY_GATEWAY_URL = "https://two.example";
  assert.notEqual(memberHomes(member, root).claudeRoot, legacy);
  assert.throws(() => bindVerifiedClaudeProfile(member, root), { code: "EEXIST" });
  process.env.LIVELY_GATEWAY_URL = "https://one.example";

  let connected = true;
  const shared = memberAiJobs(() => ["claude"], async (_keys, env) =>
    ({ logins: { claude: env.CLAUDE_CONFIG_DIR === legacy && connected } }),
    async () => false, (_ai, action, env) => {
      assert.equal(env!.CLAUDE_CONFIG_DIR, legacy);
      assert.equal(env!.CODEX_HOME, fresh.codexHome);
      connected = action === "login";
      const f = fixture();
      queueMicrotask(() => f.child.emit("close", 0));
      return f.child as unknown as ChildProcessWithoutNullStreams;
    }, root);
  t.after(shared.discard);
  const status = () => shared.handle({ member, action: "status" });
  assert.deepEqual(await status(), { claude: true });
  for (const action of ["logout", "login"]) {
    const job = { member, ai: "claude", action, id: (action === "login" ? "a" : "b").repeat(32) };
    assert.deepEqual(shared.handle(job), { state: "running" });
    await tick();
    assert.deepEqual(shared.handle({ ...job, action: "poll" }), { state: "done" });
    assert.deepEqual(await status(), { claude: action === "login" });
    assert.equal(memberHomes(member, root).claudeRoot, legacy);
  }
  // A newer profile wins even if empty or signed out.
  fs.mkdirSync(fresh.claudeRoot, { recursive: true });
  assert.deepEqual(memberHomes(member, root), fresh);

  // A valid binding stops working when its parent is replaced with a link.
  const other = memberHomes("alice", root);
  const parent = path.join(root, "alice");
  const target = path.join(root, "other");
  fs.mkdirSync(path.join(parent, "claude"), { recursive: true });
  bindVerifiedClaudeProfile("alice", root);
  assert.equal(memberHomes("alice", root).claudeRoot, path.join(parent, "claude"));
  fs.renameSync(parent, target);
  fs.symlinkSync(target, parent, "junction");
  assert.throws(() => bindVerifiedClaudeProfile("alice", root), /no eligible/);
  assert.deepEqual(memberHomes("alice", root), other);
});

test("(#6707) 자리가 뜨기 전에 취소해도 뒤늦게 뜬 자리를 치운다. 같은 AI 로 다시 시작했으면 그 자리는 두어야 한다", async () => {
  const child = () => Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), pid: undefined, exitCode: null, signalCode: null, kill() { this.killed = true; return true; }, killed: false }) as unknown as ChildProcessWithoutNullStreams & { killed: boolean };
  const seats: { ok: (c: ChildProcessWithoutNullStreams) => void; no: (e: Error) => void }[] = [], released: string[] = [];
  const jobs = pcAiJobs(async () => true, () => new Promise((ok, no) => { seats.push({ ok, no }); }), (ai) => { released.push(ai); });
  jobs.handle(request); jobs.handle({ ...request, action: "cancel" }); assert.deepEqual(released, ["claude"]);
  const late = child(); seats[0]!.ok(late); await tick(); await tick(); assert.equal(late.killed, true); assert.deepEqual(released, ["claude", "claude"], "뒤늦게 뜬 자리가 남아 게스트가 쉬지 못한다");
  const second = { ...request, id: "b".repeat(32) }; jobs.handle(second); jobs.handle({ ...second, action: "cancel" }); released.length = 0;
  jobs.handle({ ...request, id: "c".repeat(32) }); seats[1]!.no(new Error("자리를 만들지 못했다")); await tick(); await tick(); assert.deepEqual(released, [], "다시 시작한 로그인의 자리를 치운다");
});
