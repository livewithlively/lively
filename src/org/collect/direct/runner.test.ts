// 일감 · 로그인 · 출력 · 묶은 프로그램(#5999) — 묶은 파일을 가짜 하네스로 처음부터 끝까지 돌린다. 토큰은 미끼 글자다: 출력 · 오류 · env · 명령줄
//  어디에도 없어야 하고, 하네스의 로그인 파일에만 있어야 한다. 통로는 channel.test, 읽는 순서는 read-order.test 가 본다.
//
//  엣지 표
//   ── J 일감 · 로그인 · 출력 ──
//   J1 일감 왕복 · 경계(시간 상한) · 거절(모르는 앱 · 빈 단위 · 메일함 없음 · 깨진 글)      J2 로그인 — 갱신 토큰은 적지 않는다 · 감싼 꼴 · 만료(정확히 지금 = 만료) · 없음      J3 출력 읽기 — 남의 줄 · 깨진 줄 · 잘린 끝 · 수가 다름 · 빈 출력
//   ── M 묶은 프로그램(dist/collect-runner.mjs) ──
//   M1 Claude 끝까지 — 출력 → 저장 단계의 셈 · 토큰 없음 · 임시 홈 없음 · 프로세스 없음      M2 ChatGPT 끝까지      M3 하네스가 도중에 죽음 → 요약은 나온다 · 앞의 원문은 남는다
//   M4 일감 · 로그인 없음 → 하네스를 띄우지 않는다      M5 SIGTERM → canceled 요약 · 남는 것 없음      M6 하네스가 토큰을 되비춰도 출력에 없다      M7 연결 안 된 앱 → 호출 0건 · 사유
//   M8 받는 쪽이 안 읽음 → 다음 호출을 미루고, 신호 뒤 스스로 끝남      M9 줄이 안 나가도 마감 뒤에는 끝남
//   M10 출력 상한 → 완전한 앞 원문과 미완료 요약만 · 개행을 포함한 바이트 경계      M11 필수 목록을 한 번도 못 읽음 → 실패 요약
//   M13 단독 상한 초과 → 앞 원문과 실패한 도구·구간만 · 확인 대기 응답도 검사      M14 주 읽기 0건 → 실패 · 검증된 빈 검색 → 성공      M15 다음 단위 계속
//   M13c 지메일 첫 검색의 커넥터 상한 → 예약 공간에 실패한 계획 구간과 종료 요약
//   M16 첫 주 읽기 성공 뒤 다음 쪽이나 보조 검색이 막힘 → 성공한 주 읽기를 센다
//   M17–M21 목록 — 잘못된 단독 응답은 실패 · 검증된 빈 목록은 성공 · 정상과 오류가 섞이면 저장 단계의 구조·쪽 연결 판정을 따른다
//   (판의 시간 상한은 read-order.test E7 · E8 이 가짜 시계로 본다)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gmailQuery, harvestListing, harvestUnits, type CollectPlan, type PlannedUnit } from "../collect-plan.js";
import { readChatgptCaptures } from "../chatgpt-parse.js";
import { readCapture } from "../connector-parse.js";
import { bins, DECOY, goneSoon, readLog, tmp, type Kind } from "./__fixtures__/fake-harness.js";
import { captureLine, directJob, readDirectJob, readDirectOutput, summaryLine, type SummaryLine } from "./job.js";
import { loginFileOf } from "./login.js";
import { OUTPUT_RESERVE_BYTES, runDirect } from "./runner.js";

let pass = 0;
const t = async (name: string, fn: () => unknown): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };
const TOKEN = DECOY.claude, REFRESH = DECOY.claudeRefresh, GPT = DECOY.gpt, GPTID = DECOY.gptId, GPTREF = DECOY.gptRefresh;
let seq = 0;

// ═══ J ═══
const BOX = "me@example.com", CH = "C0AAAAAAA1", MID = "18f0a1b2c3d4e5f6";
const SLACK: PlannedUnit = { id: 1, app: "slack", instance: "T0", ref: CH, kind: "channel", connector: "Slack", since: "1787000000.000000", until: "1787604800.000000" };
const GMAIL: PlannedUnit = { id: 2, app: "gmail", instance: "default", ref: BOX, kind: "mailbox", connector: "Gmail", since: "1790900000", until: "1790986400" };
const planOf = (units: PlannedUnit[], provider?: "chatgpt"): CollectPlan => ({ mode: "collect", units, planned_at: 1792144800, ...(provider ? { provider } : {}) });
await t("J1 일감 — 만들어 읽으면 같다 · 시간 상한의 경계 · 읽을 수 없는 일감은 만들 때도 읽을 때도 거절", () => {
  const j = directJob({ plan: planOf([GMAIL], "chatgpt"), mailbox: " Me@Example.com ", timeoutSec: 900 });
  assert.deepEqual(readDirectJob(JSON.stringify(j)), j);
  assert.deepEqual([j.mailbox, j.timeoutSec], [BOX, 900]);
  const sec = (timeoutSec?: number | null) => directJob({ plan: planOf([SLACK]), timeoutSec }).timeoutSec;
  assert.deepEqual([sec(), sec(null), sec(0), sec(NaN), sec(29), sec(30), sec(3600), sec(3601)], [600, 600, 600, 600, 30, 30, 3600, 3600]);
  for (const [label, plan, mailbox] of [["메일함 없음", planOf([GMAIL]), null], ["메일함이 주소가 아님", planOf([GMAIL]), "나"], ["빈 단위", planOf([]), BOX], ["ChatGPT 노션", planOf([{ ...SLACK, app: "notion", ref: "abcdef01-2345-6789-abcd-ef0123456789", kind: "page", connector: "Notion" }], "chatgpt"), BOX], ["모르는 앱", { mode: "listing", app: "jira" }, BOX],
    ["앱 없음", { mode: "listing" }, BOX], ["모르는 제공자", { ...planOf([SLACK]), provider: "gemini" }, BOX], ["단위 주소가 이상함", planOf([{ ...SLACK, ref: "x y" }]), BOX], ["점검 판", { mode: "probe" }, BOX]] as Array<[string, CollectPlan, string | null]>) {
    assert.throws(() => directJob({ plan, mailbox }), label);
    assert.throws(() => readDirectJob(JSON.stringify({ v: 1, plan, mailbox, timeoutSec: 60 })), label);
  }
  for (const bad of ["", "{", "null", "[]", "{}", JSON.stringify({ ...j, v: 2 })]) assert.throws(() => readDirectJob(bad), bad);
  //  (#6533) ChatGPT 의 슬랙 판은 메일함 주소가 없어도 된다.
  assert.equal(directJob({ plan: planOf([SLACK], "chatgpt"), mailbox: null }).plan.provider, "chatgpt");
});
const CLAUDE_LOGIN = { accessToken: TOKEN, refreshToken: REFRESH, expiresAt: 4102444800000, scopes: ["user:inference"], subscriptionType: "max", rateLimitTier: "x" };
const GPT_LOGIN = { auth_mode: "chatgpt", OPENAI_API_KEY: "sk-DECOYkey", tokens: { id_token: GPTID, access_token: GPT, refresh_token: GPTREF, account_id: "acc" }, last_refresh: "2020-01-01T00:00:00Z" };
await t("J2 로그인 파일 — 갱신 토큰 · API 키는 안 적는다 · 감싼 꼴도 속만도 · 만료는 정확히 지금부터 · 토큰이 없으면 null", () => {
  const now = Date.parse("2026-12-15T00:00:00Z");
  const a = loginFileOf("claude", { claudeAiOauth: CLAUDE_LOGIN }, now)!;
  assert.deepEqual(a, loginFileOf("claude", CLAUDE_LOGIN, now));
  assert.deepEqual([a.path, JSON.parse(a.text).claudeAiOauth.accessToken, a.text.includes(REFRESH), a.expired], [".claude/.credentials.json", TOKEN, false, false]);
  assert.deepEqual([now - 1, now, now + 1].map((expiresAt) => loginFileOf("claude", { accessToken: "x", expiresAt }, now)!.expired), [true, true, false]);
  const g = loginFileOf("chatgpt", GPT_LOGIN, now)!;
  assert.deepEqual([g.path, JSON.parse(g.text)], [".codex/auth.json", { auth_mode: "chatgpt", OPENAI_API_KEY: null, tokens: { id_token: GPTID, access_token: GPT, refresh_token: "", account_id: "acc" }, last_refresh: "2026-12-15T00:00:00.000Z" }]);
  for (const bad of [null, [], "x", {}, { claudeAiOauth: {} }, { tokens: { access_token: "x" } }, { accessToken: "" }]) for (const p of ["claude", "chatgpt"] as const) assert.equal(loginFileOf(p, bad, now), null, JSON.stringify(bad));
  assert.equal(loginFileOf("chatgpt", CLAUDE_LOGIN, now), null, "다른 제공자의 로그인");
});
await t("J3 출력 읽기 — 남의 줄 · 깨진 줄은 건너뛴다 · 요약이 없거나 수가 다르면 잘린 것", () => {
  const cap = (n: number) => captureLine({ tool_name: `t${n}`, tool_input: {}, tool_response: `줄\n바꿈 ${n}` });
  const sum = (captures: number) => summaryLine({ provider: "claude", done: true, code: null, apps: [], calls: 2, retried: 0, failed: 0, failures: {}, captures, ms: 1 });
  const end = '{"type":"lvly_task_end","code":0}';
  const ok = readDirectOutput(["경고: 남의 줄", cap(1), '{"type":"other","kind":"capture"}', cap(2), sum(2), end].join("\n"));
  assert.deepEqual([ok.files.map((f) => f.tool_name), ok.summary?.done, ok.truncated], [["t1", "t2"], true, false]);
  assert.ok(!cap(1).includes("\n"), "한 줄이다");
  const cut = readDirectOutput([cap(1), cap(2).slice(0, 30)].join("\n"));
  assert.deepEqual([cut.files.length, cut.summary, cut.truncated], [1, null, true]);
  assert.equal(readDirectOutput([cap(1), cap(2).slice(0, 40), sum(2), end].join("\n")).truncated, true, "가운데 줄이 깨졌다");
  assert.deepEqual(readDirectOutput(""), { files: [], summary: null, truncated: true });
  assert.equal(readDirectOutput(sum(0)).truncated, false, "원문 0건으로 끝까지 간 판");
});

// ═══ M ═══ 묶은 프로그램을 node 로
const BUNDLE = fileURLToPath(new URL("../../../collect-runner.mjs", import.meta.url));
async function runBundle(o: { job?: unknown; login?: unknown; kind: Kind; fake: Record<string, unknown>; killAfterCall?: number }) {
  const dir = path.join(tmp, `run${++seq}`), work = path.join(dir, "work"), creds = path.join(dir, "creds"), log = path.join(dir, "log");
  for (const d of [dir, work, creds]) fs.mkdirSync(d);
  fs.copyFileSync(BUNDLE, path.join(dir, "run.mjs"));
  if (o.job !== undefined) fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify(o.job));
  if (o.login !== undefined) fs.writeFileSync(path.join(creds, "login"), JSON.stringify(o.login));
  const c = spawn(process.execPath, [path.join(dir, "run.mjs")], { cwd: work, stdio: ["ignore", "pipe", "pipe"], env: {
    PATH: process.env.PATH, HOME: "/nonexistent", CREDENTIALS_DIRECTORY: creds, LVLY_HARNESS_BIN: path.join(bins, o.kind), FAKE: JSON.stringify(o.fake), FAKE_LOG: log, CLAUDE_CODE_OAUTH_TOKEN: TOKEN, OPENAI_API_KEY: GPT } });
  let out = "", err = "";
  c.stdout.setEncoding("utf8").on("data", (d) => { out += d; });
  c.stderr.setEncoding("utf8").on("data", (d) => { err += d; });
  if (o.killAfterCall) void (async () => { while (readLog(log).filter((l) => l.call).length < o.killAfterCall!) await new Promise((ok) => setTimeout(ok, 30)); c.kill("SIGTERM"); })();
  const code = await new Promise<number | null>((ok) => c.on("close", ok));
  const L = readLog(log);
  for (const s of [TOKEN, REFRESH, GPT, GPTID, GPTREF, "sk-DECOYkey"]) assert.ok(!out.includes(s) && !err.includes(s), `토큰이 출력에 있다: ${s.slice(0, 12)}`);
  assert.deepEqual(fs.readdirSync(work), [], "임시 홈이 남지 않는다");
  for (const s of L.filter((l) => l.start)) {
    assert.equal(await goneSoon(s.start), true, "하네스가 남지 않는다");
    for (const x of [TOKEN, REFRESH, GPT, GPTID, GPTREF]) assert.ok(!JSON.stringify([s.argv, s.env]).includes(x), "토큰이 env · 명령줄에 있다");
  }
  return { out, err, code, log: L, start: L.find((l) => l.start), calls: L.filter((l) => l.call), read: readDirectOutput(`${out}{"type":"lvly_task_end"}\n`) };
}
const slackPage = { messages: `Channel: #g (${CH})\n\n=== Message from Kim <kim@example.com> (U0AAAAAAA1) at x ===\nMessage TS: 1787193938.792269\n한글 본문\n`, pagination_info: "There are no more messages available.\n" };
const CLAUDE_FAKE = { kid: true, status: [[["claude.ai Slack", "pending"]], [["claude.ai Slack", "connected", ["slack_read_channel", "slack_read_thread"]]]], tools: { slack_read_channel: slackPage } };
const short = (s: SummaryLine | null) => [s?.provider, s?.done, s?.code, s?.calls, s?.captures];
await t("M1 묶은 프로그램 · Claude — 끝까지 가고, 그 출력이 저장 단계의 셈에서 «다 읽음» 이 된다", async () => {
  const r = await runBundle({ kind: "claude", job: directJob({ plan: planOf([SLACK]) }), login: { claudeAiOauth: CLAUDE_LOGIN }, fake: CLAUDE_FAKE });
  assert.deepEqual([r.code, r.err, ...short(r.read.summary), r.read.truncated], [0, "", "claude", true, null, 1, 1, false]);
  assert.deepEqual(r.calls.map((c) => [c.call, c.args]), [["mcp__claude_ai_Slack__slack_read_channel", { channel_id: CH, oldest: SLACK.since, latest: SLACK.until, limit: 100 }]]);
  const h = harvestUnits(r.read.files.map((f) => readCapture(f)!), [SLACK], { plannedAt: 1792144800 }).byUnit.get(1)!;
  assert.deepEqual([h.complete, h.nextCursor, h.items[0].body], [true, { ts: SLACK.until }, "한글 본문"]);
  const oauth = JSON.parse(r.start!.login).claudeAiOauth;
  assert.deepEqual([oauth.accessToken, "refreshToken" in oauth, r.start!.env.HOME.startsWith("/nonexistent")], [TOKEN, false, false], "배선 — 로그인은 임시 홈의 파일로 갔다");
  assert.equal(await goneSoon(r.start!.kid), true, "하네스의 자식도 없다");
});
const gptMail = { id: MID, thread_id: MID, label_ids: [], snippet: "요약", internal_date: "1790989200000", payload: { mime_type: "text/plain", filename: "", headers: [{ name: "Subject", value: "제목" }], body: { content: "메일 본문", attachment_id: null }, parts: null } };
await t("M2 묶은 프로그램 · ChatGPT 지메일 — 주소 · 검색 · 본문 · 다 읽음", async () => {
  const r = await runBundle({ kind: "codex", job: directJob({ plan: planOf([GMAIL], "chatgpt"), mailbox: BOX }), login: GPT_LOGIN, fake: { tools: { get_profile: { email: BOX }, search_emails: { emails: [{ id: MID, thread_id: MID }], next_page_token: null }, read_email: gptMail } } });
  assert.deepEqual([r.code, r.err, ...short(r.read.summary)], [0, "", "chatgpt", true, null, 3, 3]);
  assert.deepEqual(r.calls.map((c) => [c.call, c.args]), [["gmail.get_profile", {}], ["gmail.search_emails", { query: gmailQuery(GMAIL), max_results: 50 }], ["gmail.read_email", { message_id: MID }]]);
  const h = harvestUnits(readChatgptCaptures(r.read.files), [GMAIL], { plannedAt: 1792144800 }).byUnit.get(2)!;
  assert.deepEqual([h.complete, h.items[0].body], [true, "메일 본문"]);
  assert.deepEqual([JSON.parse(r.start!.login).tokens.access_token, JSON.parse(r.start!.login).tokens.refresh_token], [GPT, ""]);
});
await t("M2b 묶은 프로그램 · ChatGPT 슬랙(#6533) — 슬랙 앱의 id 로 도구를 찾아 읽고 «다 읽음» 이 된다 · 같은 이름을 쓰는 남의 앱에는 닿지 않는다", async () => {
  const SLACK_APP = "asdk_app_69a1d78e929881919bba0dbda1f6436d";
  const run = (o: Record<string, unknown>) => runBundle({ kind: "codex", job: directJob({ plan: planOf([SLACK], "chatgpt") }), login: GPT_LOGIN,
    fake: { apps: [{ id: SLACK_APP, runtimeName: "Slack", enabled: true, callable: true }], owners: { slack: SLACK_APP }, listed: ["slack.slack_read_channel", "slack.slack_read_thread", "slack.slack_send_message!"], tools: { slack_read_channel: slackPage }, ...o } });
  const r = await run({});
  assert.deepEqual([r.code, r.err, ...short(r.read.summary)], [0, "", "chatgpt", true, null, 1, 1]);
  assert.deepEqual(r.calls.map((c) => [c.call, c.args]), [["slack.slack_read_channel", { channel_id: CH, oldest: SLACK.since, latest: SLACK.until, limit: 100 }]]);
  const h = harvestUnits(readChatgptCaptures(r.read.files), [SLACK], { plannedAt: 1792144800 }).byUnit.get(1)!;
  assert.deepEqual([h.complete, h.nextCursor, h.items[0].body, h.items[0].fields?.via], [true, { ts: SLACK.until }, "한글 본문", "chatgpt_connector"]);
  const other = await run({ owners: { slack: "connector_other" } });
  assert.deepEqual([other.calls.length, ...short(other.read.summary)], [0, "chatgpt", false, "tool-missing", 0, 1]);
  const off = await run({ apps: [] });
  assert.deepEqual([off.calls.length, off.read.summary?.done, off.read.summary?.code], [0, false, "app-missing"]);
});
await t("M3 하네스가 둘째 호출에서 죽으면 요약에 사유가 남고 앞의 원문은 남는다", async () => {
  const r = await runBundle({ kind: "claude", job: directJob({ plan: planOf([SLACK, { ...SLACK, id: 3, ref: "C0BBBBBBB2" }]) }), login: CLAUDE_LOGIN, fake: { ...CLAUDE_FAKE, dieAt: 2 } });
  assert.deepEqual([r.code, ...short(r.read.summary), r.read.truncated, r.read.files.map((f) => f.failed ?? false)], [0, "claude", false, "harness-gone", 2, 2, false, [false, true]]);
});
await t("M4 일감이 없거나 · 로그인이 없거나 깨졌거나 · 만료됐으면 하네스를 띄우지 않는다", async () => {
  const job = directJob({ plan: planOf([SLACK]) });
  for (const [label, o, code] of [["일감 없음", { login: CLAUDE_LOGIN }, "bad-job"], ["로그인 없음", { job }, "bad-login"], ["로그인이 빔", { job, login: {} }, "bad-login"], ["만료", { job, login: { ...CLAUDE_LOGIN, expiresAt: 1 } }, "login"]] as const) {
    const r = await runBundle({ kind: "claude", fake: CLAUDE_FAKE, ...o });
    assert.deepEqual([r.code, r.read.summary?.code, r.read.summary?.done, r.log.length], [0, code, false, 0], label);
  }
});
await t("M5 SIGTERM — 기다리던 호출을 버리고 canceled 요약을 낸다", async () => {
  const r = await runBundle({ kind: "claude", job: directJob({ plan: planOf([SLACK]) }), login: CLAUDE_LOGIN, fake: { ...CLAUDE_FAKE, silentAt: 1, stubborn: true }, killAfterCall: 1 });
  assert.deepEqual([r.code, ...short(r.read.summary)], [0, "claude", false, "canceled", 1, 0]);
});
await t("M6 하네스의 토큰과 오류 원문을 내지 않는다", async () => {
  const diagnostic = "vendor-private-diagnostic @@TOKEN kim@example.com";
  const units = [CH, "C0BBBBBBB2", "C0CCCCCCC3", "C0DDDDDDD4"].map((ref, id) => ({ ...SLACK, ref, id: id + 1 }));
  const r = await runBundle({ kind: "claude", job: directJob({ plan: planOf(units) }), login: CLAUDE_LOGIN,
    fake: { ...CLAUDE_FAKE, stderr: diagnostic, tools: { slack_read_channel: [
      { fail: diagnostic }, { raw: { content: [{ type: "text", text: "Error: " + diagnostic }] } },
      { error: diagnostic }, { ...slackPage, messages: slackPage.messages + "@@TOKEN" },
    ] } } });
  assert.ok(!(r.out + r.err).includes("vendor-private-diagnostic"), "오류 원문이 출력에 섞이면 안 된다");
  assert.deepEqual(r.read.files.map((f) => f.error ?? null), ["other", "other", "other", null]);
  assert.ok(JSON.stringify(r.read.files[3]).includes("<token>"), "배선 — 결과에 되비친 자리가 있었다");
});
await t("M7 수집 계획에서 연결이 끊긴 앱은 도구를 부르지 않고 그 앱의 사유를 남긴다", async () => {
  const r = await runBundle({ kind: "claude", job: directJob({ plan: planOf([SLACK]) }), login: CLAUDE_LOGIN, fake: { ...CLAUDE_FAKE, status: [[["claude.ai Slack", "needs-auth"]]] } });
  assert.deepEqual([...short(r.read.summary), r.read.summary?.apps, r.calls.length], ["claude", false, "app-auth", 0, 0, [{ app: "slack", status: "needs-auth", code: "app-auth" }], 0]);
});
await t("M8 받는 쪽이 출력을 안 읽어도 스스로 끝난다 — 멈추라는 신호 뒤 정한 시간 안에 · 하네스도 임시 홈도 안 남는다", async () => {
  const dir = path.join(tmp, "stuck"), log = path.join(dir, "log");
  for (const d of [dir, path.join(dir, "work"), path.join(dir, "creds")]) fs.mkdirSync(d);
  fs.copyFileSync(BUNDLE, path.join(dir, "run.mjs"));
  fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify(directJob({ plan: planOf([SLACK, { ...SLACK, id: 3, ref: "C0BBBBBBB2" }]) })));
  fs.writeFileSync(path.join(dir, "creds", "login"), JSON.stringify(CLAUDE_LOGIN));
  const c = spawn(process.execPath, [path.join(dir, "run.mjs")], { cwd: path.join(dir, "work"), stdio: ["ignore", "pipe", "ignore"], env: { PATH: process.env.PATH, CREDENTIALS_DIRECTORY: path.join(dir, "creds"),
    LVLY_HARNESS_BIN: path.join(bins, "claude"), FAKE: JSON.stringify({ ...CLAUDE_FAKE, big: 700_000 }), FAKE_LOG: log } });
  const done = new Promise<number | null>((ok) => c.on("exit", ok));   // stdout 에 듣개를 달지 않는다 — 관이 차면 러너의 쓰기가 멈춘다
  while (readLog(log).filter((l) => l.call).length < 1) await new Promise((ok) => setTimeout(ok, 30));
  await new Promise((ok) => setTimeout(ok, 1500));
  assert.equal(readLog(log).filter((l) => l.call).length, 1, "앞 원문이 나가기 전에는 둘째 호출을 하지 않는다");
  const t0 = Date.now();
  c.kill("SIGTERM");
  assert.equal(await done, 1);
  assert.ok(Date.now() - t0 < 12_000, `${Date.now() - t0}ms`);
  assert.deepEqual([await goneSoon(readLog(log).find((l) => l.start)!.start), fs.readdirSync(path.join(dir, "work"))], [true, []]);
  c.stdout!.destroy();
});
await t("M9 신호가 없어도 판의 마감 뒤에는 끝난다 — 줄이 하나도 안 나가도", async () => {
  const cwd = fs.mkdtempSync(path.join(tmp, "dl-"));
  process.env.FAKE = JSON.stringify(CLAUDE_FAKE);
  process.env.FAKE_LOG = path.join(cwd, "..", `dl-log${++seq}`);
  const t0 = Date.now();
  const s = await runDirect({ job: JSON.stringify(directJob({ plan: planOf([SLACK, { ...SLACK, id: 3, ref: "C0BBBBBBB2" }]) })), login: JSON.stringify(CLAUDE_LOGIN), cwd, bin: path.join(bins, "claude"),
    write: () => new Promise(() => undefined), tune: { runMs: 2500, flushMinMs: 200 } });
  assert.deepEqual([s.done, s.code, s.calls, s.captures], [false, "deadline", 1, 1]);
  assert.ok(Date.now() - t0 < 8000);
});
await t("M10 작은 출력 상한에서도 앞 원문과 마지막 미완료 요약을 온전히 읽는다", async () => {
  const cwd = fs.mkdtempSync(path.join(tmp, "budget-"));
  const log = path.join(cwd, "..", "budget-log");
  const units = [SLACK, { ...SLACK, id: 2, ref: "C0BBBBBBB2" }, { ...SLACK, id: 3, ref: "C0CCCCCCC3" }, { ...SLACK, id: 4, ref: "C0DDDDDDD4" }];
  process.env.FAKE_LOG = log;
  process.env.FAKE = JSON.stringify({ ...CLAUDE_FAKE, tools: { slack_read_channel: [
    slackPage, { ...slackPage, messages: "둘째 본문 📬" }, { ...slackPage, messages: "한".repeat(480) }, slackPage,
  ] } });
  const limit = 4096;
  const tune = { outputMaxBytes: limit, runMs: 10_000 };
  let out = "";
  const summary = await runDirect({
    job: JSON.stringify(directJob({ plan: planOf(units) })), login: JSON.stringify(CLAUDE_LOGIN), cwd, bin: path.join(bins, "claude"), tune,
    write: async (line) => { out += line + "\n"; },
  });
  const end = '{"type":"lvly_task_end","exit_status":"0","result":"success"}\n';
  const stream = Buffer.from(out + end, "utf8");
  assert.ok(stream.length <= limit, "끝 표시와 개행까지 실행 자리의 상한 안에 들어가야 한다");
  const lines = out.split("\n");
  assert.equal(lines.pop(), "");
  assert.deepEqual(lines.map((line) => JSON.parse(line).kind), ["capture", "capture", "summary"]);
  const read = readDirectOutput(stream.subarray(0, limit).toString("utf8"));
  assert.deepEqual([short(summary), read.summary, read.truncated], [["claude", false, "output-limit", 3, 2], summary, false]);
  assert.deepEqual(read.files.map((f) => f.tool_input), units.slice(0, 2).map((u) => ({ channel_id: u.ref, oldest: u.since, latest: u.until, limit: 100 })));
  assert.equal(JSON.parse(readCapture(read.files[1])!.text).messages, "둘째 본문 📬");
  assert.deepEqual(readLog(log).filter((l) => l.call).map((l) => l.args.channel_id), units.slice(0, 3).map((u) => u.ref));
});
await t("M10b 원문 한 줄은 UTF-8 개행까지 정확히 들어갈 때만 낸다", async () => {
  const cwd = fs.mkdtempSync(path.join(tmp, "budget-edge-"));
  process.env.FAKE_LOG = path.join(cwd, "..", "budget-edge-log");
  process.env.FAKE = JSON.stringify(CLAUDE_FAKE);
  const line = captureLine({
    tool_name: "mcp__claude_ai_Slack__slack_read_channel",
    tool_input: { channel_id: CH, oldest: SLACK.since, latest: SLACK.until, limit: 100 },
    tool_response: [{ type: "text", text: JSON.stringify(slackPage) }],
  });
  const fit = OUTPUT_RESERVE_BYTES + Buffer.byteLength(line + "\n", "utf8");
  for (const [limit, fits] of [[fit, true], [fit - 1, false]] as const) {
    const tune = { outputMaxBytes: limit, runMs: 10_000 };
    const stdout: string[] = [];
    await runDirect({
      job: JSON.stringify(directJob({ plan: planOf([SLACK]) })), login: JSON.stringify(CLAUDE_LOGIN), cwd, bin: path.join(bins, "claude"), tune,
      write: async (s) => { stdout.push(s); },
    });
    const read = readDirectOutput(stdout.join("\n") + "\n");
    assert.deepEqual([read.files.length, read.summary?.captures, read.summary?.done, read.truncated], [1, 1, fits, false], String(limit));
    assert.equal(read.summary?.calls, 1);
    if (fits) assert.equal(stdout[0], line);
    else assert.deepEqual([read.files[0].error, read.files[0].tool_response], ["output-limit", undefined]);
  }
});
await t("M11 필수 목록 도구가 막히거나 없어서 한 번도 못 읽으면 실패 요약을 낸다", async () => {
  for (const [app, name, tools, response, code, calls] of [
    ["slack", "Slack", ["slack_list_user_channels!"], {}, "blocked", 0],
    ["slack", "Slack", ["slack_list_user_channels"], { slack_list_user_channels: { fail: "Unknown tool" } }, "tool-missing", 1],
    ["notion", "Notion", ["notion-fetch"], {}, "tool-missing", 0],
    ["gmail", "Gmail", ["get_thread"], {}, "tool-missing", 0],
  ] as const) {
    const r = await runBundle({ kind: "claude", job: directJob({ plan: { mode: "listing", app }, mailbox: BOX }), login: CLAUDE_LOGIN,
      fake: { status: [[["claude.ai " + name, "connected", tools]]], tools: response } });
    assert.deepEqual([r.code, r.read.summary?.done, r.read.summary?.code, r.read.summary?.apps[0]?.code, r.calls.length], [0, false, code, code, calls], app);
    assert.equal(r.read.files.filter((f) => !f.failed).length, 0);
  }
  const g = await runBundle({ kind: "codex", job: directJob({ plan: { mode: "listing", app: "gmail", provider: "chatgpt" }, mailbox: BOX }),
    login: GPT_LOGIN, fake: { listed: ["search_emails"] } });
  assert.deepEqual([g.code, ...short(g.read.summary), g.calls.length], [0, "chatgpt", false, "tool-missing", 0, 1, 0]);
});
await t("M12 노션 목록의 일부 갈래를 읽으면 읽은 갈래의 원문을 남긴다", async () => {
  const tool = "notion-list-shared-pages";
  const r = await runBundle({ kind: "claude", job: directJob({ plan: { mode: "listing", app: "notion" } }), login: CLAUDE_LOGIN,
    fake: { status: [[["claude.ai Notion", "connected", [tool]]]], tools: { [tool]: { results: [] } } } });
  assert.deepEqual([r.code, ...short(r.read.summary)], [0, "claude", true, null, 1, 3]);
  assert.deepEqual(r.read.files.filter((f) => !f.failed).map((f) => f.tool_name), ["mcp__claude_ai_Notion__" + tool]);
});
await t("M13 24 MiB를 넘는 응답은 앞 원문과 기존 파서가 읽을 작은 실패 표식을 남긴다", async () => {
  const limit = 24 * 1024 * 1024;
  const cursor = "긴-페이지-값".repeat(700);
  const first = { ...slackPage, pagination_info: 'There are more messages available. To view the next page, use cursor: `' + cursor + '`' };
  const r = await runBundle({ kind: "claude", job: directJob({ plan: planOf([SLACK]) }), login: CLAUDE_LOGIN,
    fake: { ...CLAUDE_FAKE, big: Math.floor(limit / 3) + 1, bigAt: 2, tools: { slack_read_channel: first } } });
  assert.equal(r.calls[1]?.args.cursor, cursor, "배선 — 두 번째 호출에 긴 페이지 값이 들어갔다");
  const end = '{"type":"lvly_task_end","exit_status":"0","result":"success"}\n';
  assert.ok(Buffer.byteLength(r.out + end, "utf8") <= limit);
  assert.deepEqual([r.code, r.err, ...short(r.read.summary), r.read.truncated], [0, "", "claude", false, "output-limit", 2, 2, false]);
  assert.deepEqual([r.read.summary?.failed, r.read.summary?.failures], [1, { "output-limit": 1 }]);
  assert.equal(r.read.files[0].failed, undefined);
  const failure = r.read.files[1];
  assert.deepEqual(failure, { tool_name: "mcp__claude_ai_Slack__slack_read_channel",
    tool_input: { channel_id: CH, oldest: SLACK.since, latest: SLACK.until }, failed: true, error: "output-limit" });
  assert.deepEqual(readCapture(failure), { connector: "Slack", tool: "slack_read_channel", input: failure.tool_input, text: "", json: null, error: "output-limit" });
});
await t("M13b 주소 확인 전의 지메일 응답이 단독 상한을 넘으면 조회 구간만 남긴다", async () => {
  const cwd = fs.mkdtempSync(path.join(tmp, "held-budget-"));
  const log = path.join(cwd, "..", "held-budget-log");
  process.env.FAKE_LOG = log;
  process.env.FAKE = JSON.stringify({ status: [[["claude.ai Gmail", "connected", ["search_threads"]]]], big: 2000 });
  const limit = 4096;
  let out = "";
  await runDirect({ job: JSON.stringify(directJob({ plan: planOf([GMAIL]), mailbox: BOX })), login: JSON.stringify(CLAUDE_LOGIN),
    cwd, bin: path.join(bins, "claude"), tune: { outputMaxBytes: limit },
    write: async (line) => { out += line + "\n"; } });
  assert.deepEqual(readLog(log).filter((l) => l.call).map((l) => l.args), [{ query: gmailQuery(GMAIL), pageSize: 50 }]);
  assert.ok(Buffer.byteLength(out, "utf8") <= limit);
  const read = readDirectOutput(out);
  assert.deepEqual([...short(read.summary), read.truncated], ["claude", false, "output-limit", 1, 1, false]);
  assert.deepEqual(read.files, [{ tool_name: "mcp__claude_ai_Gmail__search_threads",
    tool_input: { query: gmailQuery(GMAIL) }, failed: true, error: "output-limit" }]);
});
await t("M13c 지메일 첫 검색이 커넥터 상한을 넘으면 앞 원문과 실패한 구간만 남기고 종료한다", async () => {
  const cwd = fs.mkdtempSync(path.join(tmp, "connector-budget-"));
  const log = path.join(cwd, "..", "connector-budget-log");
  const query = gmailQuery(GMAIL);
  const units = [SLACK, GMAIL, { ...SLACK, id: 3, ref: "C0BBBBBBB2" }];
  const notice = "Error: result (90,000 characters) exceeds maximum allowed tokens. Output has been saved to /fixture/hidden.txt.";
  const prefix = captureLine({ tool_name: "mcp__claude_ai_Slack__slack_read_channel",
    tool_input: { channel_id: CH, oldest: SLACK.since, latest: SLACK.until, limit: 100 },
    tool_response: [{ type: "text", text: JSON.stringify(slackPage) }] });
  const limit = OUTPUT_RESERVE_BYTES + Buffer.byteLength(prefix + "\n", "utf8");
  process.env.FAKE_LOG = log;
  process.env.FAKE = JSON.stringify({
    status: [[["claude.ai Slack", "connected", ["slack_read_channel"]], ["claude.ai Gmail", "connected", ["search_threads"]]]],
    tools: { slack_read_channel: slackPage, search_threads: { raw: { content: [{ type: "text", text: notice }] } } },
  });
  const lines: string[] = [];
  await runDirect({ job: JSON.stringify(directJob({ plan: planOf(units), mailbox: BOX })), login: JSON.stringify(CLAUDE_LOGIN),
    cwd, bin: path.join(bins, "claude"), tune: { outputMaxBytes: limit }, write: async (line) => { lines.push(line); } });
  const stdout = lines.join("\n") + "\n";
  const read = readDirectOutput(stdout);
  assert.deepEqual(readLog(log).filter((l) => l.call).map((l) => l.call),
    ["mcp__claude_ai_Slack__slack_read_channel", "mcp__claude_ai_Gmail__search_threads"]);
  assert.equal(lines[0], prefix);
  assert.ok(Buffer.byteLength(stdout, "utf8") <= limit);
  assert.deepEqual([...short(read.summary), read.summary?.failures, read.truncated],
    ["claude", false, "output-limit", 2, 2, { "output-limit": 1 }, false]);
  assert.deepEqual(read.files[1], { tool_name: "mcp__claude_ai_Gmail__search_threads",
    tool_input: { query }, failed: true, error: "output-limit" });
  assert.equal(lines.length, 3);
});
await t("M14 메일함 주소만 읽은 수집은 실패하고 검증된 빈 검색은 성공한다", async () => {
  const job = directJob({ plan: planOf([GMAIL], "chatgpt"), mailbox: BOX });
  const run = (listed: string[], search: unknown) => runBundle({ kind: "codex", job, login: GPT_LOGIN,
    fake: { listed, tools: { get_profile: { email: BOX }, search_emails: search } } });
  const missing = await run(["get_profile"], undefined);
  assert.deepEqual([missing.calls.map((c) => c.call), ...short(missing.read.summary)],
    [["gmail.get_profile"], "chatgpt", false, "tool-missing", 1, 2]);
  const malformed = await run(["get_profile", "search_emails"], { unexpected: [] });
  assert.deepEqual([malformed.calls.length, ...short(malformed.read.summary)], [2, "chatgpt", false, "other", 2, 2]);
  const empty = await run(["get_profile", "search_emails"], { emails: [], next_page_token: null });
  assert.deepEqual([empty.calls.length, ...short(empty.read.summary)], [2, "chatgpt", true, null, 2, 2]);
  const h = harvestUnits(readChatgptCaptures(empty.read.files), [GMAIL], { plannedAt: 1792144800 }).byUnit.get(2)!;
  assert.deepEqual([h.items.length, h.complete, h.nextCursor], [0, true, { after: 1790986400 }]);
});
await t("M15 앞 채널의 주 읽기가 실패해도 다음 채널의 검증된 빈 구간을 읽는다", async () => {
  const other = { ...SLACK, id: 3, ref: "C0BBBBBBB2" };
  const empty = { ...slackPage, messages: "Channel: #quiet (" + other.ref + ")\n" };
  const r = await runBundle({ kind: "claude", job: directJob({ plan: planOf([SLACK, other]) }), login: CLAUDE_LOGIN,
    fake: { ...CLAUDE_FAKE, tools: { slack_read_channel: [{ fail: "Unknown tool" }, empty] } } });
  assert.deepEqual([r.calls.map((c) => c.args.channel_id), ...short(r.read.summary)], [[CH, other.ref], "claude", true, null, 2, 2]);
  const h = harvestUnits([readCapture(r.read.files[1])!], [other], { plannedAt: 1792144800 }).byUnit.get(3)!;
  assert.deepEqual([h.items.length, h.complete, h.nextCursor], [0, true, { ts: other.until }]);
});
await t("M16 다음 쪽이나 보조 검색에서 앱이 멈춰도 확인한 첫 주 읽기를 센다", async () => {
  const next = { ...slackPage, pagination_info: 'There are more messages available. To view the next page, use cursor: `p2`' };
  const denied = { fail: "Unauthorized" };
  for (const [unit, read, second] of [
    [SLACK, [next, denied], "slack_read_channel"],
    [{ ...SLACK, search: "public" }, slackPage, "slack_search_public"],
  ] as const) {
    const r = await runBundle({ kind: "claude", job: directJob({ plan: planOf([unit]) }), login: CLAUDE_LOGIN,
      fake: { status: [[["claude.ai Slack", "connected", ["slack_read_channel", "slack_search_public"]]]],
        tools: { slack_read_channel: read, slack_search_public: denied } } });
    assert.deepEqual(r.calls.map((c) => c.call), ["mcp__claude_ai_Slack__slack_read_channel", "mcp__claude_ai_Slack__" + second]);
    assert.deepEqual(short(r.read.summary), ["claude", true, "app-auth", 2, 2]);
  }
});

async function runListingBundle(app: "slack" | "notion", response: unknown) {
  const [name, tool] = app === "slack" ? ["Slack", "slack_list_user_channels"] : ["Notion", "notion-list-pages"];
  const r = await runBundle({ kind: "claude", job: directJob({ plan: { mode: "listing", app } }), login: CLAUDE_LOGIN,
    fake: { status: [[["claude.ai " + name, "connected", [tool]]]], tools: { [tool]: response } } });
  const caps = r.read.files.map((f) => readCapture(f)!).filter((c) => c.error == null);
  return { ...r, listing: harvestListing(caps, app) };
}
const slackListRow = "### #general\n- **ID:** " + CH + "\n- **Type:** Public Channel\n";
await t("M17 슬랙 목록 응답에 읽을 수 있는 채널 행이 없으면 실패 요약을 낸다", async () => {
  const r = await runListingBundle("slack", { result: "### #general\n- **Type:** Public Channel\n" });
  assert.deepEqual([r.listing.calls, r.listing.unparsed, r.listing.units.length], [1, 1, 0]);
  assert.deepEqual([r.code, ...short(r.read.summary), r.read.truncated], [0, "claude", false, "other", 1, 1, false]);
});
await t("M18 노션 목록의 결과 배열을 한 갈래도 읽지 못하면 실패 요약을 낸다", async () => {
  const r = await runListingBundle("notion", { pages: [] });
  assert.deepEqual([r.listing.calls, r.listing.unparsed, r.listing.units.length], [3, 3, 0]);
  assert.deepEqual([r.code, ...short(r.read.summary), r.read.truncated], [0, "claude", false, "other", 3, 3, false]);
});
await t("M19 저장 파서가 검증한 빈 목록은 성공 요약을 낸다", async () => {
  const slack = await runListingBundle("slack", { result: slackListRow + "- **Archived:** Yes\n" });
  const notion = await runListingBundle("notion", { results: [] });
  for (const r of [slack, notion]) {
    assert.deepEqual([r.listing.unparsed, r.listing.units.length, r.read.summary?.done, r.read.summary?.code], [0, 0, true, null]);
  }
});
await t("M20 슬랙의 다음 쪽이 잘못됐거나 호출에 실패하면 첫 쪽은 남고 목록 전체는 미완료다", async () => {
  const first = { result: slackListRow + 'Pagination: More results available. Use cursor: "next"' };
  for (const [second, unparsed] of [[{ result: "채널 행 없는 응답" }, 1], [{ fail: "Unknown tool" }, 0]] as const) {
    const r = await runListingBundle("slack", [first, second]);
    assert.deepEqual(r.calls.map((c) => c.args.cursor), [undefined, "next"]);
    assert.deepEqual([r.listing.units.map((u) => u.ref), r.listing.complete, r.listing.unparsed], [[CH], false, unparsed]);
    assert.deepEqual([r.code, ...short(r.read.summary)], [0, "claude", true, null, 2, 2]);
  }
});
await t("M21 노션은 정상 행이 있으면 사용하고, 빈 배열과 잘못된 응답만 섞인 경우 실패한다", async () => {
  const bad = { results: null };
  const id = "abcdef01-2345-6789-abcd-ef0123456789";
  for (const [results, refs, done] of [[[], [], false], [[{ id, type: "page" }], [id], true]] as const) {
    const r = await runListingBundle("notion", [bad, { results }, bad]);
    assert.deepEqual(r.calls.map((c) => c.args.source), ["shared", "private", "recent"]);
    assert.deepEqual([r.listing.units.map((u) => u.ref), r.listing.complete, r.listing.unparsed], [refs, false, 2]);
    assert.deepEqual([r.code, ...short(r.read.summary)], [0, "claude", done, done ? null : "other", 3, 3]);
  }
});
console.log(`\ncollect-runner: ${pass} passed`);
