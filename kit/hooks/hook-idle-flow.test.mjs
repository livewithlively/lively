#!/usr/bin/env node
// 시드 훅들이 «할 일 없음» 을 제대로 남기고 · 할 일이 생기면 곧바로 도는지(#6793) — 가짜 게이트웨이 + 진짜 러너 + 진짜 훅 본문.
//  «돌았나» 는 본문 맨 앞에 붙인 흔적 한 줄로, «무엇을 했나» 는 게이트웨이가 받은 요청으로 본다(훅 안쪽 상태는 보지 않는다).
//  흔적 줄이 붙어도 네 판(도구 · 지시 · 턴 끝 · 세션 시작)은 같은 본문이라 실제처럼 쉬는 표를 함께 쓴다.
//  실행: node scripts/run-tests.mjs hook-idle-flow
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sandboxEnv } from "../testlib/os-sandbox.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const RUNNER = process.env.RUN_CUSTOM_TEST_RUNNER || path.join(here, "run-custom.mjs");
const EXAMPLES = process.env.HOOK_TEST_EXAMPLES || path.join(here, "examples");   // 고치기 전 본문으로 돌려 빨간불을 먼저 보려는 자리
let pass = 0; const ok = (n) => { pass++; console.log(`ok  ${n}`); };
//  막는 훅(PreToolUse) — 기본 훅에는 늘 막는 것이 없어 본문을 여기 둔다. Write 면 막는다.
const INLINE = { "deny-write": `let d = ""; process.stdin.on("data", (c) => { d += c; }); process.stdin.on("end", () => { if (JSON.parse(d).tool_name === "Write") process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "막음" } })); });\n` };

async function world(name, fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `idle-flow-${name}-`));
  const proj = path.join(root, "proj"), tmp = path.join(root, "tmp"), home = path.join(root, "home"), log = path.join(root, "ran");
  for (const d of [proj, tmp, home, path.join(proj, "docs"), path.join(proj, ".lively")]) fs.mkdirSync(d, { recursive: true });
  const w = { root, proj, tmp, home, hits: [], files: new Map(), hooks: [], recall: { status: "gone" }, listDelay: 0, condPut: true, context: { found: true, changed: false, project_id: 7, revision: 3, applied_revision: 3, sync: "both", folder_abs_path: proj, naming_open: false } };
  const src = (file) => `import { appendFileSync as __ran } from "node:fs"; __ran(${JSON.stringify(log)}, ${JSON.stringify(file + "\n")});\n` + (INLINE[file] ?? fs.readFileSync(path.join(EXAMPLES, `${file}.org-hook.mjs`), "utf8").replace(/^#!.*\n/, "").replace(w.cut ?? /^(?!)/, ""));
  w.hook = (id, file, event, sort = 0) => { const s = src(file); w.hooks.push({ id, event, matcher: null, timeout_sec: 15, sort, seed: true, source_code: s, content_hash: createHash("sha256").update(s).digest("hex") }); };
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x"); const chunks = [];
    req.on("data", (c) => chunks.push(c)); req.on("end", () => {
      const body = Buffer.concat(chunks); const json = (o, st = 200) => { res.writeHead(st, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
      w.hits.push(`${req.method} ${u.pathname}${u.search}`);
      if (u.pathname === "/api/ui/org/runner/hooks") { const list = { hooks: w.hooks.filter((h) => h.event === u.searchParams.get("event")), concurrent: true, runtime: null }; return void setTimeout(() => json(list), w.listDelay); }
      if (u.pathname.endsWith("/project-context")) return json(w.context);
      if (u.pathname.endsWith("/shared/manifest")) { const files = [...w.files].map(([p, f]) => ({ path: p, size: f.size, mtime: f.mtime })); return json({ files, newest: Math.max(0, ...files.map((f) => f.mtime)), truncated: false, cond_put: w.condPut }); }
      if (u.pathname.endsWith("/file") && req.method === "PUT") { const f = { size: body.length, mtime: Date.now() - 5 }; w.files.set(u.searchParams.get("path"), f); return json({ ok: true, ...f }); }
      if (u.pathname.endsWith("/recall/result")) return json(w.recall);
      return json({}, 404);
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  /** 러너를 한 번 부른다 → { ran: 돈 훅 본문들, hits: 그동안의 요청, out }. */
  w.fire = async (event, extra = {}, env = {}) => {
    //  걷기가 느렸던 폴더는 도구 판이 5초 쉰다(project-push 의 종전 규칙) — 바쁜 검사 머신에서 그 규칙이 끼어들지 않게 지운다.
    const sd = path.join(tmp, "lively-hooks");
    for (const f of fs.existsSync(sd) ? fs.readdirSync(sd).filter((x) => /^push-.*\.state$/.test(x)) : []) {
      const st = JSON.parse(fs.readFileSync(path.join(sd, f), "utf8")); fs.writeFileSync(path.join(sd, f), JSON.stringify({ ...st, walk_ms: 0 }));
    }
    fs.rmSync(log, { force: true }); const from = w.hits.length;
    const child = spawn(process.execPath, [RUNNER, event], { cwd: proj, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...sandboxEnv({ home, tmp }), LIVELY_HOST_EFFECTS_TEST_MODE: "sandbox",
      LIVELY_HOME: home, LIVELY_TOKEN: "t", LIVELY_GATEWAY_URL: base, LIVELY_SESSION_ID: "box-flow", LIVELY_NODE_ID: "n1", LIVELY_HARNESS: "", LIVELY_OFF: "", LIVELY_HOOKS_OFF: "",
      LIVELY_MODE: "", LIVELY_SESSION_KIND: "human", LIVELY_RUN_NESTED: "", CLAUDE_CODE_ENTRYPOINT: "cli", LIVELY_RUN_PROJECT: "", LVLY_TENANT_SLUG: "", LVLY_STORAGE_LOCALITY: "", LIVELY_HOOK_LIST_TTL_MS: "", LIVELY_HOOK_EVENT_BUDGET_MS: "", ...env } });
    let out = ""; child.stdout.on("data", (b) => { out += b; }); child.stderr.resume();
    child.stdin.end(JSON.stringify({ session_id: "conv-1", cwd: proj, hook_event_name: event, ...extra }));
    assert.equal(await new Promise((r) => child.on("close", r)), 0, "러너는 세션을 막지 않는다");
    let ran = []; try { ran = fs.readFileSync(log, "utf8").trim().split("\n"); } catch { /* 아무 훅도 안 돌았다 */ }
    return { ran, out, hits: w.hits.slice(from).filter((h) => !h.includes("/org/runner/")), asked: w.hits.slice(from).filter((h) => h.includes("/org/runner/hooks")).length };
  };
  w.tool = (env) => w.fire("PostToolUse", { tool_name: "Bash", tool_input: { command: "ls" } }, env);
  w.say = (prompt = "안녕하세요 반갑습니다") => w.fire("UserPromptSubmit", { prompt });
  try { await fn(w); } finally { await new Promise((r) => srv.close(r)); fs.rmSync(root, { recursive: true, force: true }); }
}
const puts = (r) => r.hits.filter((h) => h.startsWith("PUT ")).length;
const pushHooks = (w) => { w.hook("project-push-tool", "project-push", "PostToolUse", 20); w.hook("project-push-turn", "project-push", "UserPromptSubmit", 20); w.hook("project-push", "project-push", "Stop"); };

const cases = [
  world("push", async (w) => {
    pushHooks(w); const doc = path.join(w.proj, "docs", "a.md"); fs.writeFileSync(doc, "one");
    let r = await w.tool(); assert.equal(puts(r), 1, `새 문서를 올리지 않았다 ${r.hits}`);
    ok("C0 배선 — 새 문서가 있으면 도구 판이 올린다");
    r = await w.tool(); assert.deepEqual([r.ran, r.hits], [[], []]);
    ok("C1 올리고 나서 그대로면 다음 도구 판은 뜨지도 묻지도 않는다");
    r = await w.say(); assert.deepEqual([r.ran, r.hits], [[], []]);
    ok("C2 그대로면 지시 판도 뜨지 않는다");
    r = await w.fire("Stop", { last_assistant_message: "끝" }); assert.ok(r.ran.length === 1 && r.hits.some((h) => h.includes("/shared/manifest")), JSON.stringify(r));
    ok("C3 턴 끝 판은 그대로여도 매번 서버와 대조한다");
    fs.writeFileSync(doc, "two"); r = await w.say(); assert.equal(puts(r), 1);
    ok("C4 턴 사이에 고친 문서는 지시 판이 올린다");
    const old = new Date(Date.now() - 86400_000); fs.writeFileSync(doc, "six"); fs.utimesSync(doc, old, old);
    r = await w.tool(); assert.ok(r.ran.length === 1 && r.hits.length > 0, `옛 시각을 단 파일로 바뀐 것을 못 봤다 ${JSON.stringify(r)}`);
    ok("C5 옛 시각을 단 파일로 바뀌어도 서버와 대조한다");
    r = await w.tool(); fs.writeFileSync(path.join(w.proj, "docs", "b.md"), "new"); r = await w.tool(); assert.equal(puts(r), 1);
    ok("C6 쉬는 동안 새 문서가 생기면 다음 도구 판이 올린다");
    fs.mkdirSync(path.join(w.proj, "docs", "sub")); r = await w.tool(); fs.writeFileSync(path.join(w.proj, "docs", "sub", "c.md"), "deep"); r = await w.tool(); assert.equal(puts(r), 1);
    ok("C7 새로 만든 하위 폴더의 문서도 놓치지 않는다");
  }),
  world("big", async (w) => {
    pushHooks(w); w.condPut = false;   // 뒤에서 올리는 별도 프로세스를 띄우지 않게 — 이 시험은 «지시 판이 도나» 만 본다
    fs.writeFileSync(path.join(w.proj, "big.bin"), Buffer.alloc(30 * 1024 * 1024));
    await w.tool(); let r = await w.tool(); assert.deepEqual(r.ran, [], "도구 판은 큰 파일 때문에 매번 돌지 않는다");
    r = await w.say(); assert.equal(r.ran.length, 1);
    ok("C8 큰 파일이 남아 있으면 도구 판은 쉬어도 지시 판은 돈다");
  }),
  world("none", async (w) => {
    pushHooks(w); w.context = { found: true, changed: false, project_id: 0, revision: 0, applied_revision: 0 };
    let r = await w.tool(); assert.equal(r.hits.length, 1); r = await w.tool(); assert.deepEqual([r.ran, r.hits], [[], []]);
    ok("C9 올릴 자리가 없는 세션은 도구마다 묻지 않는다");
  }),
  world("colocated", async (w) => {
    const env = { LVLY_STORAGE_LOCALITY: "colocated" };
    pushHooks(w); w.hook("project-pull-tool", "project-pull-turn", "PostToolUse"); w.hook("project-pull-turn", "project-pull-turn", "UserPromptSubmit", 5); w.hook("project-pull", "project-pull", "SessionStart");
    fs.writeFileSync(path.join(w.proj, "docs", "a.md"), "one");
    for (const [event, extra] of [["SessionStart", { source: "startup" }], ["UserPromptSubmit", { prompt: "안녕하세요 반갑습니다" }], ["PostToolUse", { tool_name: "Bash", tool_input: { command: "ls" } }], ["Stop", { last_assistant_message: "끝" }]]) {
      const r = await w.fire(event, extra, env); assert.deepEqual([r.ran, r.hits], [[], []], event);
    }
    ok("C10 저장소가 같은 세션에서는 동기화 훅이 첫 번째부터 한 번도 뜨지 않는다");
    const r = await w.tool(); assert.equal(r.ran.length, 2); assert.equal(puts(r), 1);
    ok("C10b 그 값이 없으면 종전대로 돌아 새 문서를 올린다");
  }),
  world("oldrunner", async (w) => {   // 머리말 표시를 모르는 옛 러너 — 본문이 남기는 쉬는 표로 쉰다
    w.cut = /^\/\/ lively-hook-idle-env:.*\n/m; const env = { LVLY_STORAGE_LOCALITY: "colocated" };
    pushHooks(w); w.hook("project-pull-tool", "project-pull-turn", "PostToolUse");
    let r = await w.tool(env); assert.equal(r.ran.length, 2); r = await w.tool(env); assert.deepEqual([r.ran, r.hits], [[], []]);
    r = await w.tool(); assert.equal(r.ran.length, 2);
    ok("C10c 표시를 모르는 러너에서는 처음 한 번만 뜬다 · 그 값이 바뀌면 다시 돈다");
  }),
  world("pull", async (w) => {
    w.hook("project-pull-turn", "project-pull-turn", "UserPromptSubmit", 5); w.hook("project-pull-tool", "project-pull-turn", "PostToolUse");
    let r = await w.say(); assert.ok(r.hits.some((h) => h.includes("/shared/manifest")));
    r = await w.tool(); assert.deepEqual([r.ran, r.hits], [[], []]);
    ok("C11 지시 판이 방금 다 받았으면 첫 도구 호출은 또 받지 않는다");
    r = await w.say(); assert.ok(r.hits.some((h) => h.includes("/shared/manifest")));
    ok("C12 지시 판은 쉬지 않고 매번 서버에 묻는다");
  }),
  world("recall", async (w) => {
    w.hook("knowledge-recall-deliver", "knowledge-recall", "PostToolUse", 10); w.hook("knowledge-recall-stop", "knowledge-recall", "Stop", 10);
    let r = await w.tool(); assert.equal(r.ran.length, 1); r = await w.tool(); assert.deepEqual([r.ran, r.hits], [[], []]);
    r = await w.fire("Stop"); assert.deepEqual([r.ran, r.hits], [[], []]);
    ok("D1 기다리는 지식이 없으면 도구 판도 턴 끝 판도 뜨지 않는다");
    const pend = () => fs.writeFileSync(path.join(w.tmp, "lively-hooks", "conv-1.recall-pending"), JSON.stringify({ id: 5, at: Date.now() }));
    pend(); w.recall = { status: "done", entries: [{ name: "k-one", title: "하나", snippet: "s" }] };
    r = await w.tool(); assert.ok(r.out.includes("k-one"), r.out);
    ok("D2 기다리는 지식이 생기면 바로 다음 도구 호출에 들어간다");
    await w.tool(); r = await w.tool(); assert.deepEqual(r.ran, []); pend(); w.recall = { status: "done", entries: [{ name: "k-two", title: "둘", snippet: "s" }] };
    r = await w.fire("Stop"); assert.ok(r.out.includes("k-two"), r.out);
    ok("D3 쉬던 중에 새로 생긴 지식은 턴 끝 판이 넣는다");
  }),
  world("compact-guide", async (w) => {
    w.hook("project-agents-inject", "project-agents-inject", "UserPromptSubmit", 10);
    w.context = { ...w.context, changed: true, content: "프로젝트 안내", run_guide: { revision: "1", body: "웍스 공통 안내" } };
    const prompt = async () => (await w.say()).out.includes("웍스 공통 안내");
    assert.ok(await prompt());
    assert.ok(!await prompt());
    await w.fire("PreCompact", { agent_id: "child" });
    await w.fire("PreCompact", {}, { LIVELY_SESSION_ID: "box-other" });
    await w.fire("PreCompact", {}, { LVLY_TENANT_SLUG: "other" });
    await w.fire("PostCompact", { agent_id: "child" });
    await w.fire("PostCompact", {}, { LIVELY_SESSION_ID: "box-other" });
    await w.fire("PostCompact", {}, { LVLY_TENANT_SLUG: "other" });
    assert.ok(!await prompt(), "다른 대화나 하위 작업의 압축은 영향을 주지 않는다");
    await w.fire("PreCompact");
    assert.ok(!await prompt(), "Claude Code 는 요약을 만드는 동안에도 앞선 대화를 쓴다");
    await w.fire("PostCompact");
    for (const [input, env] of [[{ agent_id: "child" }], [{ agentId: "child" }], [{}, { LIVELY_RUN_NESTED: "1" }]]) {
      const child = await w.fire("UserPromptSubmit", { prompt: "자식의 지시", ...input }, env);
      assert.doesNotMatch(child.out, /웍스 공통 안내|프로젝트 안내/, "하위 작업이 부모가 받을 안내를 먼저 읽지 않는다");
    }
    assert.ok(await prompt(), "압축으로 사라진 안내를 다음 입력에 복구한다");
    assert.ok(!await prompt());
    await w.fire("SessionStart", { source: "resume" });
    assert.ok(!await prompt(), "단순 재개에서는 반복하지 않는다");
    await w.fire("SessionStart", { source: "compact" });
    assert.ok(await prompt());
    ok("압축 뒤 첫 지시에서만 같은 판의 안내를 다시 싣는다");
    // 끝났다고 알리지 않는 하네스(Cursor)가 있어 다른 하네스는 시작할 때도 표시한다.
    for (const harness of ["cursor", "codex"]) {
      const env = { LIVELY_HARNESS: harness };
      const again = async () => (await w.fire("UserPromptSubmit", { prompt: "이어서 진행해 줘" }, env)).out.includes("웍스 공통 안내");
      assert.ok(!await again());
      await w.fire("PreCompact", {}, env);
      assert.ok(await again(), harness);
    }
    ok("요약을 시작할 때 다시 싣도록 표시하는 것은 Claude Code 가 아닌 하네스뿐이다");
    for (const source of ["clear", "startup"]) {
      await w.fire("SessionStart", { source });
      const r = await w.say();
      assert.ok(r.out.includes("웍스 공통 안내"), `${source} 뒤의 새 대화에는 앞서 받은 안내가 없다`);
      assert.ok(r.hits.some((h) => h.includes("/project-context?") && h.includes("&refresh=1")), r.hits.join("\n"));
      const next = await w.say();
      assert.ok(!next.out.includes("웍스 공통 안내") && !next.hits.some((h) => h.includes("refresh=1")), next.hits.join("\n"));
    }
    ok("같은 세션에서 대화를 비우거나 하네스를 새로 띄우면 안내를 다시 싣고, 앞서 받은 글이 없다고 서버에 알린다");
    await w.fire("PostCompact");
    w.context = null;
    assert.equal((await w.say()).out.trim(), "", "게이트웨이 응답이 없으면 해제를 단정하지 않는다");
    w.context = { found: true, project_id: null, changed: true, revision: 4, applied_revision: 4,
      agent_context: "자료 정리 담당", run_guide: { revision: "2", body: "" } };
    const detached = (await w.say()).out;
    assert.match(detached, /프로젝트 #7 에서 떼어/);
    assert.match(detached, /안내문을 해제/);
    assert.match(detached, /자료 정리 담당/);
    await w.fire("PostCompact");
    w.context = { ...w.context, revision: 5, applied_revision: 5, agent_context: undefined };
    const released = (await w.say()).out;
    assert.match(released, /담당 에이전트가 해제/);
    assert.doesNotMatch(released, /안내문을 해제|프로젝트 #7/);
    w.context.changed = false;
    assert.doesNotMatch((await w.say()).out, /해제|프로젝트 #7/);
    ok("압축이 취소돼도 앞서 적용한 프로젝트·안내문·담당의 해제를 한 번씩 알린다");
  }),
  world("turn", async (w) => {
    w.hook("project-auto-bind", "project-auto-bind", "UserPromptSubmit"); w.hook("project-pull-turn", "project-pull-turn", "UserPromptSubmit", 5); w.hook("project-agents-inject", "project-agents-inject", "UserPromptSubmit", 10);
    w.context = { ...w.context, changed: true, content: "규칙-하나" };
    const ctx = (r) => r.hits.filter((h) => h.includes("/project-context?")).length;
    let r = await w.say(); assert.equal(r.ran.length, 3); assert.equal(ctx(r), 1, r.hits.join("\n")); assert.ok(r.out.includes("규칙-하나"));
    ok("E1 한 지시에서 프로젝트 정보는 한 번만 묻고 규칙은 그대로 실린다");
    w.context = { ...w.context, revision: 4, content: "규칙-둘" }; r = await w.say(); assert.ok(r.out.includes("규칙-둘") && !r.out.includes("규칙-하나"), r.out); assert.equal(ctx(r), 1);
    ok("E2 다음 지시는 지난 지시의 답을 쓰지 않는다");
    const turn = () => fs.readdirSync(path.join(w.tmp, "lively-hooks")).filter((f) => f.startsWith("turn-"));
    assert.deepEqual(turn(), []); ok("E3 끝나면 나눠 쓴 답을 지운다");
    r = await w.say("/help"); assert.equal(r.ran.length, 3); assert.equal(ctx(r), 2);
    ok("E4 첫 훅이 묻지 않은 지시에선 뒤 훅들이 직접 묻는다");
    await w.fire("PostCompact");
    r = await w.say();
    assert.equal(ctx(r), 1, r.hits.join("\n"));
    assert.match(r.hits.find(h => h.includes("/project-context?")), /knownRevision=-1.*&refresh=1/);
    assert.match(r.out, /규칙-둘/);
    ok("압축 직후에는 자동 귀속 훅이 새 본문을 한 번만 받아 주입 훅과 나눈다");
  }),
  world("first-start", async (w) => {
    w.hook("project-agents-inject", "project-agents-inject", "UserPromptSubmit", 10);
    w.context = { ...w.context, changed: true, content: "프로젝트 안내", run_guide: { revision: "1", body: "웍스 공통 안내" } };
    await w.fire("SessionStart", { source: "startup" });
    const r = await w.say();
    assert.ok(r.out.includes("웍스 공통 안내") && !r.hits.some((h) => h.includes("refresh=1")), r.hits.join("\n"));
    ok("처음 연 세션의 첫 지시는 되풀이로 표시하지 않는다");
  }),
  world("no-inject", async (w) => {   // 규칙 싣기(project-agents-inject)를 끈 조직 — 본문 revision 을 적는 훅이 없다
    w.hook("project-auto-bind", "project-auto-bind", "UserPromptSubmit"); w.hook("project-pull-turn", "project-pull-turn", "UserPromptSubmit", 5);
    const asks = (r) => r.hits.filter((h) => h.includes("/project-context?")); await w.say();
    let r = await w.say(); assert.equal(asks(r).length, 1, r.hits.join("\n")); assert.ok(asks(r)[0].includes("content=0"), asks(r)[0]);
    ok("E5 규칙을 싣는 훅이 없으면 두 번째 지시부터 본문을 청하지 않고, 답은 그대로 나눠 쓴다");
    const refreshHooks = () => {
      const dir = path.join(w.home, ".lively", "hook-list-cache");
      for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f));
    };
    w.hook("project-agents-inject", "project-agents-inject", "UserPromptSubmit", 10); w.context = { ...w.context, changed: true, content: "규칙-늦게" };
    refreshHooks();
    r = await w.say(); assert.ok(r.out.includes("규칙-늦게"), r.out);
    ok("E6 그 훅이 나중에 켜지면 본문 없는 답을 쓰지 않고 직접 물어 싣는다");
    const injection = w.hooks.pop(); refreshHooks();
    await w.fire("PostCompact");
    w.context = { ...w.context, content: "압축 후 규칙", run_guide: { revision: "3", body: "압축 후 지침" } };
    r = await w.say();
    assert.equal(asks(r).length, 1);
    assert.doesNotMatch(asks(r)[0], /content=0/);
    await w.fire("SessionStart", { source: "compact" });
    r = await w.say();
    assert.equal(asks(r).length, 1);
    assert.match(asks(r)[0], /content=0/, "주입 훅을 껐으면 압축 이후에도 본문을 한 번만 요청한다");
    w.hooks.push(injection); refreshHooks();
    r = await w.say();
    assert.equal(asks(r).length, 2, r.hits.join("\n"));
    assert.match(asks(r)[0], /content=0/);
    assert.doesNotMatch(asks(r)[1], /content=0/);
    assert.match(r.out, /압축 후 규칙/);
    assert.match(r.out, /압축 후 지침/);
    assert.doesNotMatch((await w.say()).out, /압축 후 지침/);
    ok("E7 주입을 끈 동안 압축하면 본문을 한 번만 요청하고, 주입을 다시 켜면 그때 한 번 전달한다");
  }),
  world("list", async (w) => {
    w.hook("knowledge-recall-stop", "knowledge-recall", "Stop"); w.hook("g", "deny-write", "PreToolUse"); const env = { LIVELY_HOOK_LIST_TTL_MS: "1" };
    await w.fire("Stop", {}, env); w.hooks = w.hooks.filter((h) => h.event !== "Stop"); w.hook("late", "connect-turn-guard", "Stop"); fs.mkdirSync(path.join(w.proj, "liv"));
    const liv = { cwd: path.join(w.proj, "liv") };
    let r = await w.fire("Stop", liv, env); assert.deepEqual([r.ran, r.asked], [[], 1]); r = await w.fire("Stop", liv, env); assert.deepEqual(r.ran, ["connect-turn-guard"]);
    ok("F1 재사용 시간이 지나면 저장본으로 먼저 돌고 새로 받은 목록은 다음부터 쓴다");
    const write = { tool_name: "Write", tool_input: { file_path: "/x/a.test.ts", content: "x" } };
    w.hooks = w.hooks.filter((h) => h.event !== "PreToolUse"); await w.fire("PreToolUse", write, env); w.hook("g", "deny-write", "PreToolUse");
    r = await w.fire("PreToolUse", write, env); assert.ok(r.out.includes('"deny"'), r.out);
    ok("F2 막는 훅은 새로 넣은 것이 첫 호출부터 막는다");
    const dir = path.join(w.home, ".lively", "hook-list-cache");
    for (const f of fs.readdirSync(dir)) if (f.startsWith("Stop-")) { const p = path.join(dir, f), j = JSON.parse(fs.readFileSync(p, "utf8")); j.at = Date.now() - 61 * 60_000; j.hooks = []; fs.writeFileSync(p, JSON.stringify(j)); }
    r = await w.fire("Stop", liv, env); assert.deepEqual(r.ran, ["connect-turn-guard"]);
    ok("F3 한 시간이 넘은 저장본은 쓰지 않고 먼저 받는다");
  }),
];
const rs = await Promise.allSettled(cases);

// F4는 다른 시나리오가 돌리는 자식 프로세스와 경쟁하지 않게 마지막에 확인한다.
// 실제 받기 상한 3초와 서버 응답 지연 2.2초를 유지한다.
const slowList = world("slow-list", async (w) => {
  w.hook("connect-turn-guard", "connect-turn-guard", "Stop");
  fs.mkdirSync(path.join(w.proj, "liv"));
  const env = { LIVELY_HOOK_LIST_TTL_MS: "1" }, liv = { cwd: path.join(w.proj, "liv") };
  const first = await w.fire("Stop", liv, env);
  assert.deepEqual(first.ran, ["connect-turn-guard"]);
  w.hooks = [];
  w.listDelay = 2200;
  const refresh = await w.fire("Stop", liv, env);
  assert.equal(refresh.asked, 1, "저장본을 쓰는 동안 새 목록을 요청해야 한다");
  const dir = path.join(w.home, ".lively", "hook-list-cache");
  const files = fs.readdirSync(dir).filter(name => name.startsWith("Stop-"));
  assert.equal(files.length, 1);
  const cached = JSON.parse(fs.readFileSync(path.join(dir, files[0]), "utf8"));
  assert.deepEqual(cached.hooks, [], "늦게 도착한 빈 목록을 저장한 뒤 종료해야 한다");
  const next = await w.fire("Stop", liv, env);
  assert.deepEqual(next.ran, []);
  ok("F4 목록 응답이 느려도 끈 훅은 다음 실행부터 돌지 않는다");
});
rs.push(...await Promise.allSettled([slowList]));
for (const r of rs) if (r.status === "rejected") console.error("FAIL", r.reason && r.reason.stack || r.reason);
const failed = rs.filter((r) => r.status === "rejected").length;
console.log(`hook-idle-flow tests: ${pass} passed${failed ? `, ${failed} worlds FAILED` : ""}`);
process.exit(failed ? 1 : 0);
