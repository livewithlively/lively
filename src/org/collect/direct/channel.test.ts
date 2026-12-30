// 통로(#5999) — **진짜 프로세스 대역**(가짜 claude · 가짜 codex)을 띄워 본다. 실제 하네스 · 실제 로그인은 쓰지 않는다.
//
//  엣지 표
//   ── H 통로(두 하네스 모두) ──
//   H1 답이 거꾸로 와도 제 물음의 답을 받는다      H2 하네스가 묻는 요청에 한 번씩 거절로 답한다(답해야 그 호출이 끝난다)      H3 도중에 죽음 → 기다리던 호출이 전부 harness-gone
//   H4 응답 없음 → 그 호출만 timeout · 늦게 온 답은 다음 호출의 답이 되지 않는다      H5 2MB 답이 한글 가운데서 잘린 조각으로 와도 글자 그대로      H6 실행 파일 없음
//   H7 닫으면 하네스와 그 자식이 남지 않는다 · TERM 을 무시해도 · 두 번 닫아도      H8 모르는 모양의 답 → channel-changed
//   ── A 앱 ──
//   A1 Claude — 붙는 중이면 기다린다 · 상한까지 안 붙으면 pending · 목록에 없으면 missing · 다시 로그인      A2 Codex — id 로 맞춘다(이름이 Gmail 인 다른 앱은 아니다 · 도구의 주인도 id 로) · 못 부르는 앱      A3 로그인 없음 · API 키 로그인      A4 여는 단계의 마감
//   ── R 오류 → 사유(표) · 결과 꼴 ── R1 · R2 · R3 가리기
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { bins, DECOY, goneSoon, KINDS, readLog, tmp, type Kind } from "./__fixtures__/fake-harness.js";
import { ClaudeChannel } from "./channel-claude.js";
import { CodexChannel } from "./channel-codex.js";
import { callResultOf, ChannelError, classifyError, hookResponse, maskError, type HarnessChannel } from "./channel.js";
import { harnessEnv } from "./channel-proc.js";

let pass = 0;
const t = async (name: string, fn: () => unknown): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };
const TOKEN = DECOY.claude, GPT = DECOY.gpt;
let seq = 0;
/** 통로 하나를 가짜 하네스로 열어 쓰고 닫는다. */
async function withChannel<T>(kind: Kind, fake: Record<string, unknown>, fn: (ch: HarnessChannel, log: () => Array<Record<string, any>>) => Promise<T>, o: { appsWaitMs?: number; deadline?: number } = {}): Promise<T> {
  const home = path.join(tmp, `h${++seq}`), logFile = path.join(tmp, `log${seq}`);
  fs.mkdirSync(home);
  process.env.FAKE = JSON.stringify(fake);
  process.env.FAKE_LOG = logFile;
  const ch = new (kind === "claude" ? ClaudeChannel : CodexChannel)({ bin: path.join(bins, kind), home, cwd: home, secrets: [TOKEN], openMs: 15_000, deadline: Date.now() + 60_000, ...o });
  try { return await fn(ch, () => readLog(logFile)); } finally { await ch.close(); }
}
const codeOf = async (p: Promise<unknown>): Promise<string> => { try { await p; return "ok"; } catch (e) { return e instanceof ChannelError ? e.code : String(e); } };
const call = (ch: HarnessChannel, args: Record<string, unknown> = {}, ms = 15_000) => ch.call("gmail", "read_email", args, ms);
/** 통로를 열고 앱 목록까지 본다(러너와 같은 차례 — ChatGPT 는 목록에서 본 도구만 부른다). */
const ready = async (ch: HarnessChannel): Promise<void> => { await ch.open(); if (ch instanceof CodexChannel) await ch.apps(["gmail"]); };

// ═══ H ═══
await t("H1 거꾸로 온 답도 제 물음에 간다 · 다른 줄(알림 · JSON 이 아닌 줄)은 건너뛴다", async () => {
  for (const k of KINDS) await withChannel(k, { reverse: 3 }, async (ch, log) => {
    await ready(ch);
    const r = await Promise.all(["가", "나", "다"].map((q) => call(ch, { q })));
    assert.deepEqual(r.map((x) => JSON.parse(x.ok ? (typeof x.response === "string" ? x.response : (x.response as Array<{ text: string }>)[0].text) : "null").echo), ["가", "나", "다"], k);
    assert.equal(log().filter((l) => l.call).length, 3, "배선 — 가짜 하네스에 세 번 닿았다");
    assert.equal(log().find((l) => l.user), undefined, "사용자 말을 보내지 않는다(모델이 돌지 않는다)");
    if (k === "claude") assert.ok(log().filter((l) => "nfm" in l).every((l) => l.nfm === true), "큰 결과를 줄이지 말라는 표시");
    else assert.ok(log().some((l) => l.thread === "th-1" && l.server === "codex_apps"));
  });
});
await t("H2 하네스가 묻는 요청마다 한 번 거절로 답한다 — 답을 받은 하네스가 그 호출을 끝낸다", async () => {
  for (const k of KINDS) await withChannel(k, { ask: true }, async (ch, log) => {
    await ready(ch);
    assert.deepEqual([(await call(ch)).ok, (await call(ch)).ok], [true, true], k);
    const a = log().filter((l) => l.answered).map((l) => l.answered);
    assert.equal(a.length, 2);
    if (k === "claude") assert.deepEqual(a.map((x) => [x.response.request_id, x.response.response?.action ?? x.response.subtype]), [["q1", "decline"], ["q2", "error"]]);
    else assert.deepEqual(a.map((x) => [x.id, x.result?.action ?? x.error.message]), [["q1", "decline"], ["q2", "declined"]]);
  });
});
await t("H3 도중에 죽으면 기다리던 호출도 그 뒤 호출도 곧바로 harness-gone", async () => {
  for (const k of KINDS) await withChannel(k, { dieAt: 2, silentAt: 1 }, async (ch) => {
    await ready(ch);
    const r = await Promise.all([call(ch), call(ch)]);
    assert.deepEqual([...r, await call(ch)].map((x) => (x.ok ? "ok" : x.code)), ["harness-gone", "harness-gone", "harness-gone"], k);
  });
});
await t("H4 응답이 없으면 그 호출만 timeout · 늦게 온 답이 다음 호출의 답이 되지 않는다", async () => {
  const second = { message: "두 번째 응답" };
  for (const k of KINDS) await withChannel(k, { silentAt: 1, lateOnNext: true, tools: { read_email: second } }, async (ch) => {
    await ready(ch);
    const a = await call(ch, {}, 60);
    const b = await call(ch);
    assert.equal(a.ok ? "ok" : a.code, "timeout", k);
    const text = JSON.stringify(second);
    assert.deepEqual(b, { ok: true, response: k === "codex" ? text : [{ type: "text", text }] }, k);
  });
});
await t("H5 큰 답(한글 70만 자 · 2MB)이 글자 가운데서 잘린 조각으로 와도 그대로다", async () => {
  for (const k of KINDS) await withChannel(k, { big: 700_000 }, async (ch) => {
    await ready(ch);
    const r = await call(ch);
    const s = r.ok ? (typeof r.response === "string" ? r.response : (r.response as Array<{ text: string }>)[0].text) : "";
    assert.equal(JSON.parse(s).text === "한".repeat(700_000), true, k);
  });
});
await t("H6 실행 파일이 없으면 harness-missing · 뜨자마자 죽으면 harness-gone · 로그인하라며 죽으면 login", async () => {
  for (const C of [ClaudeChannel, CodexChannel]) {
    const ch = new C({ bin: path.join(bins, "없음"), home: tmp, cwd: tmp, secrets: [], deadline: Date.now() + 60_000 });
    assert.equal(await codeOf(ch.open()), "harness-missing");
    await ch.close();
    const dead = new C({ bin: "/usr/bin/false", home: tmp, cwd: tmp, secrets: [], deadline: Date.now() + 60_000 });
    assert.equal(await codeOf(dead.open()), "harness-gone");
    await dead.close();
  }
  for (const k of KINDS) assert.equal(await withChannel(k, { exitNow: true, stderr: "Not logged in · Please run /login" }, (ch) => codeOf(ch.open())), "login", k);
});
await t("H7 닫으면 하네스도 그 자식도 남지 않는다 — TERM 을 무시하는 하네스도 · 두 번 닫아도", async () => {
  for (const k of KINDS) for (const stubborn of [false, true]) {
    const s = await withChannel(k, { kid: true, stubborn }, async (ch, log) => { await ch.open(); return log()[0]; });
    assert.ok(s.start > 0 && s.kid > 0, "배선 — 프로세스 둘이 떴다");
    assert.deepEqual([await goneSoon(s.start), await goneSoon(s.kid)], [true, true], `${k} stubborn=${stubborn}`);
  }
  await withChannel("claude", {}, async (ch) => { await ch.open(); await ch.close(); await ch.close(); });
});
await t("H8 모르는 모양의 답 → channel-changed · Codex 의 «그런 메서드 없음» 도 같다", async () => {
  for (const k of KINDS) await withChannel(k, { tools: { read_email: [{ raw: { answer: 1 } }, { raw: null }] } }, async (ch) => {
    await ready(ch);
    for (let i = 0; i < 2; i++) { const r = await call(ch); assert.equal(r.ok ? "ok" : r.code, "channel-changed", k); }
  });
  const refused = (fail: string, code: number) => withChannel("codex", { tools: { read_email: { fail, code } } }, async (ch) => { await ready(ch); const r = await call(ch); return r.ok ? "ok" : r.code; });
  assert.equal(await refused("Method not found", -32601), "channel-changed");
  //  codex 0.180.0 의 답 — 없는 메서드도 인자의 모양이 다른 것도 -32600 이다. 스레드가 없다는 답도 같은 번호라 글로 가른다.
  assert.equal(await refused("Invalid request: unknown variant `mcpServer/tool/call`, expected one of `initialize`, `thread/start`", -32600), "channel-changed");
  assert.equal(await refused("Invalid request: missing field `tool`", -32600), "channel-changed");
  assert.equal(await refused("thread not found: 01a2c0b9-5178-7862-acad-ff69acd878ac", -32600), "other");
  assert.equal(await refused("Invalid request: bad query", -32600), "other");   // 도구 서버가 낸 오류 — 판을 멈추지 않는다
});

// ═══ A ═══
const appsOf = async (kind: Kind, fake: Record<string, unknown>, want: string[], o = {}) => withChannel(kind, fake, async (ch) => { await ch.open(); return Object.fromEntries([...await ch.apps(want)].map(([k, v]) => [k, [v.status, [...v.readTools], [...v.tools]]])); }, o);
await t("A1 Claude 커넥터 — 붙는 중이면 기다린다 · 읽기 표시가 있는 도구만 · 상한까지 안 붙으면 pending · 목록에 없으면 missing", async () => {
  const S = "claude.ai Slack";
  assert.deepEqual(await appsOf("claude", { status: [[], [[S, "pending"]], [[S, "connected", ["slack_read_channel", "slack_send_message!"]]]] }, ["slack"]), { slack: ["connected", ["slack_read_channel"], ["slack_read_channel", "slack_send_message"]] });
  assert.deepEqual((await appsOf("claude", { status: [[[S, "pending"]]] }, ["slack"], { appsWaitMs: 700 })).slack[0], "pending");
  const r = await appsOf("claude", { status: [[["claude.ai Notion", "needs-auth"], ["Slack", "connected"], ["claude.ai Gmail", "disabled"]]] }, ["slack", "notion", "gmail"]);
  assert.deepEqual([r.slack[0], r.notion[0], r.gmail[0]], ["missing", "needs-auth", "failed"], "이름이 같은 다른 MCP 서버(Slack)는 커넥터가 아니다");
  for (const twin of ["claude_ai_Slack", "claude.ai_Slack", S]) {
    assert.deepEqual(await appsOf("claude", { status: [[[S, "connected", ["slack_read_channel"]], [twin, "connected", ["slack_read_channel"]]]] }, ["slack"]), { slack: ["failed", [], []] }, `같은 이름으로 줄어드는 서버가 둘: ${twin}`);
  }
});
await t("A4 여는 단계도 판의 마감 안에서만 — 앱이 안 붙거나 답이 없어도 남은 시간까지만 기다린다 · 마감이 지났으면 묻지도 않는다", async () => {
  const pend = { status: [[["claude.ai Slack", "pending"]]] };
  const t0 = Date.now();
  const r = await withChannel("claude", pend, async (ch) => { await ch.open(); return codeOf(ch.apps(["slack"])); }, { deadline: Date.now() + 1500 });
  assert.ok(Date.now() - t0 < 6000 && ["ok", "deadline"].includes(r), `${r} ${Date.now() - t0}ms`);
  for (const k of KINDS) {
    assert.equal(await withChannel(k, {}, (ch) => codeOf(ch.open()), { deadline: Date.now() - 1 }), "deadline", k);
    assert.equal(await withChannel(k, { mute: true }, (ch) => codeOf(ch.open()), { deadline: Date.now() + 700 }), "deadline", k);
  }
});
await t("A2 ChatGPT 앱 — id 로 맞춘다 · 못 부르는 앱은 failed · 다른 앱의 도구는 세지 않는다", async () => {
  assert.deepEqual(await appsOf("codex", {}, ["gmail"]), { gmail: ["connected", ["get_profile", "search_emails", "read_email"], ["get_profile", "search_emails", "read_email", "send_email"]] });
  assert.equal((await appsOf("codex", { apps: [{ id: "asdk_app_fake", runtimeName: "Gmail", callable: true }, { id: "constructor", callable: true }, { id: "asdk_app_69a1d78e929881919bba0dbda1f6436d", runtimeName: "Gmail", callable: true }] }, ["gmail"])).gmail[0], "missing", "모르는 id · 슬랙의 id");
  assert.equal((await appsOf("codex", { apps: [{ id: "connector_2128aebfecb84f64a069897515042a44", enabled: true, callable: false }] }, ["gmail"])).gmail[0], "failed");
  //  도구의 주인도 id(_meta.connector_id)로 — 이름 앞머리만 «gmail.» 인 남의 도구 · _meta 없는 도구는 모르는 도구다. 짧은 이름이 겹치면 둘 다 뺀다.
  assert.deepEqual(await appsOf("codex", { listed: ["other.read_email", "no_meta.search_emails", "get_profile", "mail2.get_profile", "search_emails"] }, ["gmail"]), { gmail: ["connected", ["search_emails"], ["search_emails"]] });
  await withChannel("codex", { listed: ["other.read_email"] }, async (ch, log) => {
    await ready(ch);
    const r = await call(ch);
    assert.deepEqual([r.ok ? "ok" : r.code, log().filter((l) => l.call).length], ["tool-missing", 0]);
  });
});
await t("A3 ChatGPT — 로그인이 없거나 ChatGPT 계정 로그인이 아니면 login", async () => {
  for (const account of [null, { type: "apiKey" }]) assert.equal(await withChannel("codex", { account }, (ch) => codeOf(ch.open())), "login");
});

// ═══ R ═══
await t("R1 오류 글 → 사유", () => {
  for (const [text, code] of [
    ["Invalid API key · Please run /login", "login"], ["OAuth token has been revoked", "login"], ["Your access token could not be refreshed because your refresh token was already used", "login"],
    ["execution_failed: ratelimited", "quota"], ["HTTP status: 429. Retryable: yes", "quota"], ["Too Many Requests", "quota"],
    ["MCP server \"claude.ai Slack\" requires authentication — send mcp_authenticate and retry mcp_call", "app-auth"], ["execution_failed: invalid_auth", "app-auth"], ["HTTP status: 401", "app-auth"],
    ["Unknown tool: gmail.read_email", "tool-missing"], ["Tool mcp__x__y not found", "tool-missing"], ["MCP error -32602: Invalid arguments for tool", "bad-args"], ["request timed out", "timeout"],
    ["Gmail API request failed. HTTP status: 404. Retryable: no.", "other"], ["execution_failed: thread_not_found", "other"], ["", "other"], ["주문 4290 건", "other"],
  ] as const) assert.equal(classifyError(text), code, text);
});
await t("R2 결과 → 종전 훅의 꼴 — 글이 JSON 이면 글 · 아니면 구조 · 둘 다 아니면 글 그대로 · 글 여러 조각 · 그림 조각은 뺀다 · 모양이 다르면 실패", () => {
  const txt = (...x: string[]) => x.map((text) => ({ type: "text", text }));
  assert.deepEqual(hookResponse({ content: txt('{"a":1}'), structuredContent: { b: 2 } }), txt('{"a":1}'));
  assert.equal(hookResponse({ content: txt("Action completed."), structuredContent: { b: 2 } }), '{"b":2}');
  assert.equal(hookResponse({ content: [], structuredContent: {} }), "{}");
  assert.deepEqual(hookResponse({ content: txt("Error: x") }), txt("Error: x"));
  assert.deepEqual(hookResponse({ content: [...txt("가"), { type: "image", data: "…" }, ...txt("나")] }), txt("가\n나"));
  assert.deepEqual(hookResponse({ content: '{"a":1}' }), txt('{"a":1}'));
  for (const bad of [undefined, null, "글", [], {}, { content: 3 }]) { const r = callResultOf(bad, []); assert.equal(r.ok ? "ok" : r.code, "channel-changed", JSON.stringify(bad)); }
  //  오류 표시가 없는 글 — 첫머리가 오류 문구일 때만 한도다(남이 메일 · 대화에 쓴 «429» 로 판이 멈추지 않게).
  for (const [text, quota] of [["Error: ratelimited", true], ["execution_failed: ratelimited", true], ["MCP error -32000: rate limit", true], ["HTTP status: 429", true], ["어제 429 가 났어요", false],
    ["Re: rate limit 문의", false], ["429", false], ["errors went up, too many requests", false], ["", false]] as const) {
    const r = callResultOf({ content: txt(text) }, []);
    assert.equal(r.ok ? "ok" : r.code, quota ? "quota" : "ok", text);
  }
  const e = callResultOf({ content: [], structuredContent: { error: "HTTP status: 429" }, isError: true }, []);
  assert.equal(e.ok ? "ok" : e.code, "quota", "글 없이 구조로만 온 오류");
});
await t("R3 오류 글 가리기 — 빌린 토큰 · 토큰 모양 · 메일 주소 · 길이", () => {
  const s = maskError(`boom ${TOKEN} ${GPT} my-odd-secret kim@example.com ${"a".repeat(41)} thread_not_found 1787193938.792269`, ["my-odd-secret"]);
  for (const bad of [TOKEN, GPT, "my-odd-secret", "kim@", "a".repeat(41)]) assert.ok(!s.includes(bad), bad);
  assert.match(s, /thread_not_found 1787193938\.792269/, "판정에 쓰는 글은 남는다");
  assert.equal(maskError("가 ".repeat(900)).length, 500);
});
await t("R4 물려주는 환경 — 토큰 · 다른 로그인을 가리키는 값은 없고 나머지는 그대로", () => {
  const e = harnessEnv("/h", { PATH: "/bin", HTTPS_PROXY: "http://p", CLAUDE_CODE_OAUTH_TOKEN: "x", CLAUDE_CONFIG_DIR: "x", CLAUDECODE: "1", ANTHROPIC_API_KEY: "x", OPENAI_API_KEY: "x", CODEX_HOME: "x", LIVELY_SESSION_ID: "x", GH_TOKEN: "x", CREDENTIALS_DIRECTORY: "/c", HOME: "/원래" });
  assert.deepEqual(e, { PATH: "/bin", HTTPS_PROXY: "http://p", HOME: "/h", LIVELY_OFF: "1", LIVELY_HOOKS_OFF: "1" });
});

console.log(`\ncollect-channel: ${pass} passed`);
