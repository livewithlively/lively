// #6704 — 끊긴 컴퓨터를 중앙이 이어받을 때 바깥 동작이 두 번 나가지 않게 하는 관문.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sandboxEnv } from "../testlib/os-sandbox.mjs";
import { after, before, outward, shellWritesOut, tracked, outSteps } from "./effect-gate.mjs";

const ID = "box-me-0123abcd";
test("바깥에 쓰는 셸 명령만 가린다. 모르는 명령은 쓴다고 본다", () => {
  const local = ["ls -la", "cat a | grep b | wc -l", "cd demo && git add -A && git commit -m x", "git status; git diff", "git pull", "npm test", "npm run build", "pnpm install",
    "echo hi >> note.txt", "FOO=1 node --test x.js", "curl https://a.b/c", "curl -s -X GET https://a.b", "cargo build --release", "go test ./...", "make", "sleep 5", "for f in a b; do cat $f; done",
    "find . -name '*.ts'", "sed -i '' s/a/b/ x", "D=$(date +%F); echo $D", "tsc -p .",
    "npm test 2>&1 | tail -5", 'git commit -m "fix: push; send"', "cat <<EOF > x\nhello; curl -d x\nEOF", "make &> log",
    "git -C demo status", "git -c user.name=x commit -m y", "git --no-pager log -3", "# it's a note\nls", "npm test # don't push", "echo it\\'s fine", "ls \\\n -la", "git worktree add ../x", "git stash push -m x"];
  const out = ["git push origin main", "cd demo && git push", "gh pr create --title x", "curl -X POST https://a.b", "curl -d x=1 https://a.b", "curl -sXDELETE https://a.b", "curl --json '{}' https://a.b", "wget --post-data=x https://a.b",
    "ssh host ls", "aws s3 cp a s3://b", "npm publish", "npm run deploy", "npx wrangler deploy", "node send.js", "python3 mail.py", "./deploy.sh", "psql -c 'delete from t'", "docker push x", "kubectl apply -f a", "ls && terraform apply",
    "find . -name x -exec curl -d @{} u ;", "cat x | xargs -n1 curl", "bash -c 'git push'", "make deploy", "go run ./cmd/send", "echo $(gh issue close 1)", "slack-cli send hi", "python3 - <<E\nprint(1)\nE", 'X="$(curl -d a u)"; echo $X',
    "git -C demo push", "git -c k=v push", "git --git-dir=.git --work-tree . push", "# it's done\ngit push", "git \\\n push", "git p origin", "git submodule foreach 'git push'", "git rebase --exec 'git push' main", "echo 'open && git push", '"git" push', "echo a#b; git push"];
  for (const c of local) assert.equal(shellWritesOut(c), false, c);
  for (const c of out) assert.equal(shellWritesOut(c), true, c);
});
test("도구 이름으로 읽기와 쓰기를 가르고, 같은 동작이면 지문이 같다", () => {
  const of = (tool_name, tool_input) => outward({ tool_name, tool_input });
  for (const t of ["Read", "Edit", "Write", "WebFetch", "Task", "mcp__lively__knowledge_get", "mcp__slack__slack_read_channel", "mcp__x__search_issues", "mcp__pw__browser_snapshot", "mcp__gh__getIssue", "mcp__n__notion-get-comments"]) assert.equal(of(t, {}), null, t);
  for (const t of ["mcp__slack__slack_send_message", "mcp__lively__github_create_issue", "mcp__x__do_it", "SomethingNew", "mcp__n__notion-create-view", "mcp__l__project_status_set", "mcp__x__post_status", "mcp__gh__createReadToken"]) assert.ok(of(t, {}), t);
  assert.equal(of("mcp__s__send", { a: 1, b: { c: 2, d: 3 } }).digest, of("mcp__s__send", { b: { d: 3, c: 2 }, a: 1 }).digest);
  assert.notEqual(of("mcp__s__send", { a: 1 }).digest, of("mcp__s__send", { a: 2 }).digest);
  assert.equal(of("Bash", { command: "git push", description: "올리기" }).digest, of("Bash", { command: "git push", description: "다시", timeout: 5 }).digest, "설명과 시간은 동작이 아니다");
  assert.equal(of("shell", { command: ["git", "push"] }).digest, of("Bash", { command: "git push" }).digest);
});
test("명령의 이름은 인자가 달라도 같다. 이어 쓴 명령은 바깥에 쓰는 것을 모두 본다", () => {
  const kinds = { "git push": ["git push"], "cd a && git -C x push -u origin a && gh -R o/r pr create": ["git push", "gh pr"], "gh pr create --title x; gh pr merge 1": ["gh pr"], "curl -s -d a u; sleep 9": ["curl"], "FOO=1 ./bin/deploy.sh prod": ["deploy.sh"], "npm --prefix web run deploy": ["npm run"],
    "kubectl -n prod apply -f a": ["kubectl apply"], "aws --profile x s3 cp a b": ["aws s3"], "echo 'open && git push": ["shell"], "ls -la": [] };
  for (const [c, want] of Object.entries(kinds)) assert.deepEqual(outSteps(c), want, c);
  assert.deepEqual(outward({ tool_name: "Bash", tool_input: { command: "git push" } }).kinds, ["git push"]); assert.deepEqual(outward({ tool_name: "mcp__slack__send_message", tool_input: { text: "a" } }).kinds, ["send_message"]);
});
test("이어받을 대상인 세션만 본다", (t) => {
  const lively = mkdtempSync(join(tmpdir(), "gate-")); t.after(() => rmSync(lively, { recursive: true, force: true }));
  assert.equal(tracked({ LIVELY_SESSION_ID: ID }, lively), ""); assert.equal(tracked({ LIVELY_EFFECTS: "1" }, lively), ""); assert.equal(tracked({ LIVELY_SESSION_ID: "../x", LIVELY_EFFECTS: "1" }, lively), "");
  assert.equal(tracked({ LIVELY_SESSION_ID: ID, LIVELY_EFFECTS: "1" }, lively), ID);
  mkdirSync(join(lively, "exec")); const rec = (o) => writeFileSync(join(lively, "exec", ID + ".json"), JSON.stringify(o));
  rec({ attempt: "a", leaseUntil: null }); assert.equal(tracked({ LIVELY_SESSION_ID: ID }, lively), ""); rec({ attempt: "a", leaseUntil: 5 }); assert.equal(tracked({ LIVELY_SESSION_ID: ID }, lively), ID);
});

function world(t, answer) {
  const lively = mkdtempSync(join(tmpdir(), "gate-")); t.after(() => rmSync(lively, { recursive: true, force: true }));
  const sent = [], o = { env: { LIVELY_SESSION_ID: ID, LIVELY_EFFECTS: "1" }, lively, pause: async () => {}, post: async (b) => { sent.push(b); return answer(b, sent.length); } };
  const bash = (command, id = "t" + sent.length) => ({ tool_name: "Bash", tool_input: { command }, tool_use_id: id });
  return { sent, o, bash, lively };
}
test("바깥 동작은 부르기 전에 적고, 적지 못하면 부르지 않는다. 읽기와 파일 수정은 연결과 무관하다", async (t) => {
  let up = true; const w = world(t, () => (up ? { go: true } : null));
  assert.equal(await before(w.bash("git push", "c1"), w.o), null); assert.deepEqual([w.sent[0].phase, w.sent[0].call, w.sent[0].label, w.sent[0].checked], ["begin", "c1", "git push", false]);
  await after(w.bash("git push", "c1"), w.o); assert.deepEqual([w.sent[1].phase, w.sent[1].call], ["end", "c1"]);
  // 백그라운드로 띄운 명령은 막 시작했고, 하위 에이전트가 한 일은 본 대화가 아직 모른다. 끝났다고 알리지 않는다(#6706).
  const later = w.bash("git push", "c8"), n = w.sent.length; await after({ ...later, tool_input: { ...later.tool_input, run_in_background: true } }, w.o); await after({ ...later, agent_id: "a1" }, w.o); assert.equal(w.sent.length, n);
  // 도는 사이 사람의 말이 와서 하네스가 백그라운드로 옮긴 명령도 같다. 이때는 결과에만 표시가 있다.
  await after({ ...later, tool_response: { stdout: "", backgroundTaskId: "b1", backgroundedToDeliverMessage: true } }, w.o); assert.equal(w.sent.length, n);
  up = false; assert.match((await before(w.bash("git push"), w.o)).deny, /연결이 끊겨/); assert.equal(w.sent.length, 5, "잠깐 끊긴 것일 수 있어 몇 번 더 물어본다");
  assert.equal(await before(w.bash("ls"), w.o), null); assert.equal(await before({ tool_name: "Edit", tool_input: {} }, w.o), null); assert.equal(w.sent.length, 5);
  assert.equal(await before(w.bash("git push"), { ...w.o, env: { LIVELY_SESSION_ID: ID } }), null, "대상이 아닌 세션은 막지 않는다");
});
test("이어받은 뒤 같은 동작은 한 번 세우고, 다른 도구로 확인한 다음에만 지나간다", async (t) => {
  const w = world(t, (b) => (b.checked ? { go: true } : { go: false, done: false, label: "git push", at: Date.now() }));
  assert.match((await before(w.bash("git push"), w.o)).deny, /끝났는지 알 수 없습니다/);
  assert.match((await before(w.bash("git push"), w.o)).deny, /알 수 없습니다/, "확인하지 않고 곧바로 다시 부르면 또 세운다"); assert.equal(w.sent.at(-1).checked, false);
  assert.equal(await before(w.bash("git log origin/main -1"), w.o), null);
  assert.equal(await before(w.bash("git push"), w.o), null); assert.equal(w.sent.at(-1).checked, true); assert.equal(existsSync(join(w.lively, "exec", ID + ".held")), false);
  const d = world(t, () => ({ go: false, done: true, label: "x", at: Date.now() })); assert.match((await before(d.bash("git push"), d.o)).deny, /이미 실행했습니다/);
  const m = world(t, () => ({ go: false, moved: true })); assert.match((await before(m.bash("git push"), m.o)).deny, /다른 컴퓨터에서 이어지고/); assert.equal(existsSync(join(m.lively, "exec", ID + ".held")), false);
});

test("세운 다음 사람이 다시 말하면 확인한 것으로 본다. 같은 도구로 시작한 다른 동작은 한 번 보여 주기만 한다", async (t) => {
  const w = world(t, (b) => (b.checked ? { go: true } : { go: false, done: false, label: "send", at: Date.now() })), send = (turn) => ({ tool_name: "mcp__s__send", tool_input: { a: 1 }, tool_use_id: "s" + w.sent.length, prompt_id: turn });
  assert.match((await before(send("p1"), w.o)).deny, /알 수 없습니다/); assert.match((await before(send("p1"), w.o)).deny, /알 수 없습니다/); assert.equal(await before(send("p2"), w.o), null, "사람이 그래도 하라고 했다");
  const k = world(t, () => ({ go: false, alike: [{ label: "send", done: false, at: Date.now() }, { label: "send", done: true, at: Date.now() }] })), r = await before(k.bash("curl -d x u"), k.o);
  assert.match(r.deny, /같은 도구로 시작한 동작이 있습니다\.\n- send \(.*끝났는지 모름\)\n- send \(.*끝남\)/); assert.deepEqual(k.sent[0].kinds, ["curl"]); assert.equal(existsSync(join(k.lively, "exec", ID + ".held")), false, "다시 부르면 지나간다");
});

test("하네스가 훅을 끊기 전에 답한다. 남은 때가 모자라면 덜 되풀이하고 막는다(#6706)", async (t) => {
  for (const [left, tries] of [[60_000, 3], [4_000, 2], [100, 1]]) { const w = world(t, () => null), r = await before(w.bash("git push"), { ...w.o, by: Date.now() + left }); assert.match(r.deny, /보류했습니다/); assert.equal(w.sent.length, tries, left + "ms"); }
});

test("승인 창에서 멈춰 있던 동작은 막지 않고 까닭을 붙여 사람에게 다시 묻는다", async (t) => {
  const w = world(t, () => ({ go: true, ask: { at: Date.now() } })), r = await before(w.bash("git push"), w.o);
  assert.equal(r.deny, undefined); assert.match(r.ask, /승인을 기다리던 동작/); assert.equal(existsSync(join(w.lively, "exec", ID + ".held")), false);
});

test("설치된 러너로 끝까지: 부르기 전에 세션 자격으로 적고, 막히면 하네스에 거절을 돌려준다", async (t) => {
  const { createServer } = await import("node:http"), { spawn } = await import("node:child_process"), { fileURLToPath } = await import("node:url");
  const home = mkdtempSync(join(tmpdir(), "gate-run-")), seen = []; mkdirSync(join(home, ".lively", "exec"), { recursive: true });
  writeFileSync(join(home, ".lively", "exec", ID + ".json"), JSON.stringify({ attempt: "a", leaseUntil: Date.now() + 60_000 }));
  let answer = { go: true }, org = null;
  const srv = createServer((q, r) => { let b = ""; q.on("data", (d) => (b += d)).on("end", () => { if (q.url.endsWith("/effect")) { seen.push({ url: q.url, auth: q.headers.authorization, session: q.headers["x-lively-session"], body: JSON.parse(b) }); r.setHeader("content-type", "application/json"); r.end(JSON.stringify(answer)); } else if (org && q.url.includes("/org/runner/hooks")) { r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ hooks: [org], relay_decisions: ["deny"] })); } else { r.statusCode = 404; r.end("{}"); } }); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r)); t.after(() => { srv.close(); rmSync(home, { recursive: true, force: true }); });
  const run = (event, input, more = {}) => new Promise((ok) => {
    const c = spawn(process.execPath, [fileURLToPath(new URL("./run-custom.mjs", import.meta.url)), event], { env: { PATH: process.env.PATH, ...sandboxEnv({ home, tmp: home }), LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox", LIVELY_SESSION_ID: ID, LIVELY_TOKEN: "tok-1", LIVELY_GATEWAY_URL: `http://127.0.0.1:${srv.address().port}`, ...more } });
    let out = ""; c.stdout.on("data", (d) => (out += d)); c.on("close", () => ok(out.trim())); c.stdin.end(JSON.stringify({ hook_event_name: event, cwd: home, ...input }));
  });
  const push = { tool_name: "Bash", tool_input: { command: "git push" }, tool_use_id: "u1" };
  assert.equal(await run("PreToolUse", push), ""); assert.deepEqual(seen.map((x) => [x.url, x.auth, x.session, x.body.phase, x.body.call]), [[`/api/ui/terminal/sessions/${ID}/effect`, "Bearer tok-1", ID, "begin", "u1"]]);
  await run("PostToolUse", push); assert.equal(seen.at(-1).body.phase, "end"); await run("PreToolUse", { ...push, tool_input: { command: "ls" } }); assert.equal(seen.length, 2);
  // 읽기전용 세션은 명령의 글을 싣지 않고 그렇다고 알린다. 중앙은 적지 않되, 이어받은 뒤라면 끊기기 전에 한 일의 되풀이는 막는다.
  for (const env of [{ LIVELY_MODE: "readonly" }, { LIVELY_READONLY: "1" }]) { seen.length = 0; await run("PreToolUse", push, env); await run("PostToolUse", push, env); const [b, e] = seen.map((x) => x.body); assert.deepEqual([b.phase, b.quiet, b.label, /^[0-9a-f]{64}$/.test(b.digest), e.phase], ["begin", true, "", true, "end"]); assert.ok(!JSON.stringify([b.label, e]).includes("git"), "명령의 글이 나갔다"); }
  answer = { go: false, done: false, label: "git push", at: Date.now() };
  const d = JSON.parse(await run("PreToolUse", push)).hookSpecificOutput; assert.equal(d.permissionDecision, "deny"); assert.match(d.permissionDecisionReason, /알 수 없습니다/);
  answer = { go: true, ask: { at: Date.now() } };
  const k = JSON.parse(await run("PreToolUse", push)).hookSpecificOutput; assert.equal(k.permissionDecision, "ask"); assert.match(k.permissionDecisionReason, /승인을 기다리던/);
  assert.equal(await run("PreToolUse", push, { LIVELY_HARNESS: "codex" }), "", "코덱스는 ask 를 받지 않는다");
  // 조직 훅은 다시 묻는 동작도 본다. 더 엄한 결정이 이긴다.
  const hook = (d) => { const source_code = `process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "${d}", permissionDecisionReason: "조직 규칙" } }))`;
    rmSync(join(home, ".lively", "hook-list-cache"), { recursive: true, force: true }); org = { id: "org-1", event: "PreToolUse", matcher: "", sort: 1, source_code, content_hash: createHash("sha256").update(source_code).digest("hex") }; };
  hook("deny"); const o = JSON.parse(await run("PreToolUse", push)).hookSpecificOutput; assert.deepEqual([o.permissionDecision, o.permissionDecisionReason], ["deny", "조직 규칙"]);
  hook("allow"); assert.equal(JSON.parse(await run("PreToolUse", push)).hookSpecificOutput.permissionDecision, "ask");
});
