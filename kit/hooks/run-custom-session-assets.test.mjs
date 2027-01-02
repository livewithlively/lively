// 같은 홈·폴더에서 실행한 두 대화의 훅·꺼짐·오래된 캐시를 분리한다. 통신은 이 프로세스의 루프백뿐이다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ENV, HOME, PRE_PAYLOAD, RUNNER, SANDBOX, sha256 } from "../testlib/run-custom-harness.mjs";

const ends = join(SANDBOX, "ends.log"); // 턴이나 대화가 끝날 때 돈 훅의 이름. 그 이벤트의 출력은 하네스가 읽지 않아 파일로 센다
const seed = (event, id, required = false) => {
  const source = event === "PreToolUse" ? "process.exitCode = 0;"
    : event === "Stop" || event === "SessionEnd" ? 'await (await import("node:fs/promises")).appendFile(' + JSON.stringify(ends) + ', ' + JSON.stringify(event + " " + id + "\n") + ');'
    : 'process.stdout.write(' + JSON.stringify(id) + ');';
  return { id, event, content_hash: sha256(source), source_code: source, timeout_sec: 5, required };
};
const shared = join(HOME, ".lively", "custom-hooks-UserPromptSubmit.json");
const old = JSON.stringify({ at: Date.now(), hooks: [seed("UserPromptSubmit", "old-shared")], relay: [] });
writeFileSync(shared, old);
const sessions = new Map();
const seen = [];
let failure = "", off = false;
const server = createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const query = url.searchParams;
  const id = req.headers["x-lively-session"];
  const entry = sessions.get(id);
  if (url.pathname !== "/api/ui/org/runner/hooks" || !entry || req.headers.authorization !== "Bearer " + entry.token
    || query.get("run_id") !== entry.scope.runId || query.get("revision") !== entry.scope.revision || failure === "offline") {
    res.writeHead(403); res.end(); return;
  }
  const event = query.get("event");
  seen.push([id, query.get("harness"), event]);
  const hook = seed(event, entry.label, event === "PreToolUse");
  // 해당하지 않는 도구면 무결성 검사까지 도달하면 안 된다. 일치할 때는 아래 두 조건을 모두 검사한다.
  if (failure === "matcher" || failure === "invalid-content") {
    hook.matcher = failure === "matcher" ? "^Read$" : "^Write$";
    hook.content_hash = "invalid";
  }
  if (failure === "bad-matcher") hook.matcher = "[";
  if (failure === "unmarked") hook.required = false;
  if (failure === "other") hook.id = "other";
  if (failure === "wrong-event") hook.event = "SessionStart";
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ scope: failure === "past" ? { ...entry.scope, revision: "old" } : { ...entry.scope, skills: off ? [] : [entry.label, "../bad"] }, hooks: off || entry.off ? [] : [hook] }));
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const local = "http://127.0.0.1:" + server.address().port;
const person = (sessionId, label, isolated) => {
  const token = randomUUID();
  const scope = { sessionId, skillDir: join(HOME, "skills"), runId: "session:" + sessionId, revision: "rev-" + label, requiredEvents: ["PreToolUse"], requiredHooks: [label] };
  if (isolated) {
    scope.requiredEvents.push("Stop");
    scope.requiredHooks.push("finish");
    scope.requiredByEvent = { PreToolUse: [label], Stop: ["finish"] };
  }
  sessions.set(sessionId, { token, scope, label });
  const env = { ...ENV, LIVELY_GATEWAY_URL: local, LIVELY_SESSION_ID: sessionId, LIVELY_SESSION_KIND: "human" };
  delete env.LIVELY_ASSET_SCOPE;
  delete env.LIVELY_SESSION_ASSET_FILE;
  if (isolated) {
    const dir = join(HOME, ".lively", "session-tokens");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, sessionId + ".json"), JSON.stringify({ assetScope: scope, hook: token }), { mode: 0o600 });
    delete env.LIVELY_TOKEN;
  } else {
    env.LIVELY_ASSET_SCOPE = JSON.stringify(scope);
    env.LIVELY_TOKEN = token;
  }
  return env;
};
const run = (env, harness, event = "UserPromptSubmit") => new Promise((resolve, reject) => {
  const child = execFile(process.execPath, [RUNNER, event, "--harness", harness],
    { env, cwd: SANDBOX, timeout: 30000 }, (err, stdout) => err ? reject(err) : resolve(stdout.trim()));
  child.stdin.end(JSON.stringify(event === "PreToolUse" ? PRE_PAYLOAD : { session_id: "same", prompt: "안녕" }));
});
try {
  const one = person("box-one-12345678", "alpha", false);
  const two = person("box-one-abcdef12", "beta", true);
  const mixed = person("box-one-2345abc1", "first", false);
  const remote = sessions.get(mixed.LIVELY_SESSION_ID).scope;
  remote.requiredEvents.push("Stop");
  remote.requiredHooks.push("second", "finish");
  // 구판 자격에 이벤트별 필수 목록이 없어도, 새 서버에서 받은 목록으로 누락을 확인한다.
  mixed.LIVELY_ASSET_SCOPE = JSON.stringify(remote);
  remote.requiredByEvent = { PreToolUse: ["first", "second"], Stop: ["finish"] };
  const current = { ...mixed, LIVELY_ASSET_SCOPE: JSON.stringify(remote) };
  for (const harness of ["claude", "codex"]) {
    const [a, b] = await Promise.all([run(one, harness), run(two, harness)]);
    assert.ok(a.includes("alpha") && !a.includes("beta"), "첫 대화가 선택한 훅만 돌았다");
    assert.ok(b.includes("beta") && !b.includes("alpha"), "격리된 자격은 두 번째 대화에만 적용한다");
    const init = await run(one, harness, "SessionStart");
    const context = harness === "codex" ? JSON.parse(init).hookSpecificOutput.additionalContext : init;
    if (harness === "codex") assert.ok(context.split("\n").includes(join(HOME, "skills", "alpha", "SKILL.md")));
    else assert.ok(!context.includes("SKILL.md"));
    assert.ok(!context.includes("bad"));
    off = true;
    assert.equal(await run(one, harness, "SessionStart"), "");
    assert.equal(await run(one, harness), "");
    off = false;
    for (const state of ["offline", "past"]) {
      failure = state;
      assert.equal(await run(two, harness), "", "연결 실패·오래된 판에서 공통 캐시를 쓰지 않는다");
      const blocked = JSON.parse(await run(one, harness, "PreToolUse"));
      assert.equal(blocked.hookSpecificOutput.permissionDecision, "deny");
    }
    failure = "invalid-content";
    const failed = JSON.parse(await run(one, harness, "PreToolUse"));
    assert.equal(failed.hookSpecificOutput.permissionDecision, "deny");
    failure = "";
    // 한 이벤트뿐인 이전 판과 여러 이벤트가 있는 새 판. 다른 이벤트의 훅은 이 응답에 없다.
    const isBlocked = async env => {
      const output = await run(env, harness, "PreToolUse");
      return !!output && JSON.parse(output).hookSpecificOutput?.permissionDecision === "deny";
    };
    const missed = [];
    for (const env of [one, two]) {
      const which = env === one ? "구판" : "신판";
      if (await isBlocked(env)) missed.push(which + " 정상 응답");
      failure = "matcher";
      if (await isBlocked(env)) missed.push(which + " 도구 불일치");
      failure = "";
      off = true;
      if (!await isBlocked(env)) missed.push(which + " 빈 목록");
      off = false;
    }
    if (!await isBlocked(mixed)) missed.push("구판 자격과 새 서버에서 필수 훅 일부 누락");
    if (!await isBlocked(current)) missed.push("같은 이벤트의 필수 훅 일부 누락");
    for (const state of ["unmarked", "other", "wrong-event", "bad-matcher"]) {
      failure = state;
      if (!await isBlocked(two)) missed.push(state);
    }
    failure = "";
    const missing = { ...two, LIVELY_SESSION_ID: "box-one-acbd0123", LIVELY_SESSION_ASSET_FILE: "1" };
    if (!await isBlocked(missing)) missed.push("격리 자격 파일 없음");
    if ((await run(missing, harness)).includes("old-shared")) missed.push("격리 세션에 공용 캐시 노출");
    delete missing.LIVELY_SESSION_ASSET_FILE;
    if (!(await run(missing, harness)).includes("old-shared")) missed.push("일반 세션 공용 목록");
    const file = join(HOME, ".lively", "session-tokens", two.LIVELY_SESSION_ID + ".json");
    const saved = readFileSync(file);
    try {
      writeFileSync(file, "{");
      if (!await isBlocked(two)) missed.push("읽을 수 없는 자격");
      if ((await run(two, harness)).includes("old-shared")) missed.push("손상된 자격에 공용 캐시 노출");
      writeFileSync(file, JSON.stringify({ hook: randomUUID() }));
      if (!await isBlocked({ ...two, LIVELY_SESSION_ASSET_FILE: "1" })) missed.push("실행 범위 누락");
      if (!(await run(two, harness)).includes("old-shared")) missed.push("구형 자격만 있는 세션");
    } finally { writeFileSync(file, saved); }
    assert.deepEqual(missed, [], "필수 훅과 자격 파일 " + harness);
    // 같은 홈의 두 대화 중 하나만 훅을 바꾸거나 껐다. 턴이 끝날 때와 대화가 닫힐 때 바꾼 대화만 달라지고, 다른 대화는 쓰던 훅을 그대로 돌린다.
    const kept = person("box-one-3333" + harness.length + "abc", "kept", false), moved = person("box-one-4444" + harness.length + "abc", "before", false);
    const ended = async () => {
      rmSync(ends, { force: true });
      for (const event of ["Stop", "SessionEnd"]) await Promise.all([run(kept, harness, event), run(moved, harness, event)]);
      return readFileSync(ends, "utf8").trim().split("\n").sort();
    };
    const both = name => ["SessionEnd " + name, "SessionEnd kept", "Stop " + name, "Stop kept"].sort();
    assert.deepEqual(await ended(), both("before"), harness + " 바꾸기 전");
    const change = sessions.get(moved.LIVELY_SESSION_ID);
    change.label = "after";
    assert.deepEqual(await ended(), both("after"), harness + " 하나만 바꾼 뒤");
    change.off = true;
    assert.deepEqual(await ended(), ["SessionEnd kept", "Stop kept"], harness + " 하나만 끈 뒤");
    assert.equal(readFileSync(shared, "utf8"), old);
    assert.ok(seen.some(([id, h]) => id === one.LIVELY_SESSION_ID && h === harness));
    console.log("ok  " + harness + " 같은 홈·두 자격·재조회·통신 실패·설정 판·필수 검사·공용 파일 보존·한쪽만 바꾼 뒤의 종료 훅");
  }
} finally {
  await new Promise(resolve => server.close(resolve));
  rmSync(SANDBOX, { recursive: true, force: true });
}
