// 같은 홈·폴더에서 실행한 두 대화의 훅·꺼짐·오래된 캐시를 분리한다. 통신은 이 프로세스의 루프백뿐이다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ENV, HOME, PRE_PAYLOAD, RUNNER, SANDBOX, sha256 } from "../testlib/run-custom-harness.mjs";

const seed = (event, id, required = false) => {
  const source = 'process.stdout.write(' + JSON.stringify(id) + ');';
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
  if (failure === "invalid-content") hook.content_hash = "invalid";
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ scope: failure === "past" ? { ...entry.scope, revision: "old" } : { ...entry.scope, skills: off ? [] : [entry.label, "../bad"] }, hooks: off ? [] : [hook] }));
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const local = "http://127.0.0.1:" + server.address().port;
const person = (sessionId, label, isolated) => {
  const token = randomUUID();
  const scope = { sessionId, skillDir: join(HOME, "skills"), runId: "session:" + sessionId, revision: "rev-" + label, requiredEvents: ["PreToolUse"], requiredHooks: [label] };
  sessions.set(sessionId, { token, scope, label });
  const env = { ...ENV, LIVELY_GATEWAY_URL: local, LIVELY_SESSION_ID: sessionId, LIVELY_SESSION_KIND: "human" };
  delete env.LIVELY_ASSET_SCOPE;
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
  for (const harness of ["claude", "codex"]) {
    const [a, b] = await Promise.all([run(one, harness), run(two, harness)]);
    assert.ok(a.includes("alpha") && !a.includes("beta"), "첫 대화가 선택한 훅만 돌았다");
    assert.ok(b.includes("beta") && !b.includes("alpha"), "격리된 자격은 두 번째 대화에만 적용한다");
    const init = await run(one, harness, "SessionStart");
    assert.equal(init.includes("alpha/SKILL.md"), harness === "codex");
    assert.ok(!init.includes("bad"));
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
    assert.equal(readFileSync(shared, "utf8"), old);
    assert.ok(seen.some(([id, h]) => id === one.LIVELY_SESSION_ID && h === harness));
    console.log("ok  " + harness + " 같은 홈·두 자격·재조회·통신 실패·설정 판·필수 검사·공용 파일 보존");
  }
} finally {
  await new Promise(resolve => server.close(resolve));
  rmSync(SANDBOX, { recursive: true, force: true });
}
