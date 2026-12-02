// 다리 → 에이전트(#5827 2단계 · 대표 결정 2026-12-02) — 실제 Postgres 필요(run-tests --pg 가 자동 수집).
//    npm run build && ITEMS_DATABASE_URL=... node src/org/bridge/agent-bridge.pg-test.mjs
//  소켓 · 이벤트 판정은 slack-bridge.pg-test 가 잰다. 여기는 «판정을 지난 글» 부터 — 가짜 받는 쪽(갈고리)과 가짜 슬랙(Web API)으로 잰다.
//  이 시험 자리에는 작업 컨테이너가 없어 에이전트 실행의 접수 끝은 501 이다 — 그 앞의 판정(누가 · 관계 · 바깥 사람 · 실행 행)을 잰다.
//
//  이게 틀리면: 관계 밖 사람이 슬랙에서 에이전트를 시키거나, 바깥 사람의 글이 켜지 않은 경로로 들어오거나, 답이 두 번 가거나 안 가거나,
//   에이전트가 쓰기 범위 밖 채널에 쓰거나, 노출 경고가 슬랙 채널의 바깥 사람을 0 으로 센다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   G1 다리 설정 — 에이전트 경로를 받아 적는다 · 보기에 실린다 · 바깥 사람 경로는 경고 · 없는 에이전트 · 없는 리듬은 400 · [] 면 지운다
//   G2 넘기기 — 관계 안 구성원: 에이전트 실행(부른 자리 bridge · 요청자 = 그 사람 · 출처 slack-bridge · 지시에 스레드의 앞 글) → 작업 자리 없음 → 실패로 남김
//   G3 넘기기 — 관계 밖 구성원: 403 not_requester 로 거름 · 직접 부른 사람에게 안내 · 실행 행 없음
//   G4 넘기기 — 구성원으로 못 맞춘 사람 · 바깥 사람 요청을 켜지 않은 경로: 거름 · 실행 행 없음
//   G5 넘기기 — 바깥 사람 요청을 켠 경로: 요청자 = 에이전트 구성원
//   G6 넘기기 — 멈춘 에이전트: 거름 · 안내
//   R1 답 — 끝난 실행(done)은 결과 글 · 실패한 실행은 실패 한 줄 · 도는 실행은 아직 · 한 번만(두 번째 훑기는 0) · 보내기 실패는 reply_error
//   W1 쓰기 — 쓰기 범위 안 채널: 다리의 봇으로 보낸다 · 밖: 403 · 사람 토큰: 403 · 멈춘 에이전트: 403
//   V1 보기 · 노출 — 에이전트 보기에 경로 · 쓰기 범위 · 다리 · 노출 경고에 슬랙 채널의 라이블리 밖 사람 수 · 바로 받는 사람에 채널의 구성원
import "../../../scripts/test-apps-root.mjs";
import "../../../scripts/test-tmux-isolation.mjs";
import pg from "pg";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_agent_bridge_5827";
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-5827-ab-"));
process.env.TERMINAL_ROOT_PERSONAL = path.join(TMP, "personal");
process.env.TERMINAL_ROOT_SHARED = path.join(TMP, "shared");
process.env.CONNECTOR_SECRET_KEY ??= "pgt-only-key-not-for-prod-0123456789abcdef";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "EMBEDDINGS_PROVIDER", "MCP_SESSIONED"]) delete process.env[k];

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
const { upsertMember } = await import(`${D}/org/store/members.js`);
const { buildToolCandidates } = await import(`${D}/capabilities/index.js`);
const { setToolCandidates } = await import(`${D}/mcp/mcp-surface.js`);
const { setAgentRecordEnabled } = await import(`${D}/v6/record/enabled.js`);
const { seedBuiltinApps } = await import(`${D}/apps/seed.js`);
const { setBuiltinAppsRootForTest } = await import(`${D}/apps/builtin-root.js`);
const { setMemberSecret, GATEWAY_OWNER } = await import(`${D}/org/credentials/member-secret-store.js`);
const { setSlackApiForTest } = await import(`${D}/org/bridge/slack/api.js`);
const store = await import(`${D}/org/bridge/store.js`);
const { newReceiver, setReceiver, deleteReceiver } = await import(`${D}/org/bridge/core.js`);
const { agentRoutesOf, forwardToAgent, sweepAllReplies, stopAgentReplySweeper } = await import(`${D}/org/bridge/agent.js`);
const { bridgeCapabilities } = await import(`${D}/capabilities/bridge.js`);
const record = await import(`${D}/v6/record/index.js`);
setToolCandidates(buildToolCandidates());

let pass = 0, fail = 0;
process.on("unhandledRejection", (e) => { console.error(`FAIL 처리되지 않은 거절 — ${e?.message ?? e}`); process.exit(1); });
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : JSON.stringify(why ?? "")}`); } };
const attempt = async (fn) => { try { return { out: await fn() }; } catch (e) { return { threw: true, status: e?.status, code: e?.code ?? e?.body?.code, msg: String(e?.message ?? e) }; } };
const sql = async (text, params = []) => (await itemsPool.query(text, params)).rows;
const OWNER = "ab-owner", SPONSOR = "ab-sponsor", MATE = "ab-mate", OTHER = "ab-other";
const BOT_TOK = "xoxb-pgt-bot-0001", APP_TOK = "xapp-1-pgt-app-0001";

// ── 가짜 슬랙(Web API) ──
const calls = [];
const MEMBERS = { C0ROUTE01: ["U_MATE", "U_OUT1", "U_OUT2"], C0WRITE01: ["U_SPONSOR", "U_OUT1"] };
const slack = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => { raw += c; });
  req.on("end", () => {
    const method = (req.url ?? "").replace(/^\/api\//, "");
    const token = String(req.headers.authorization ?? "").replace(/^Bearer /, "");
    let body = {};
    if (String(req.headers["content-type"] ?? "").includes("json")) { try { body = JSON.parse(raw || "{}"); } catch { body = {}; } } else body = Object.fromEntries(new URLSearchParams(raw));
    calls.push({ method, token, body });
    const out = (j) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(j)); };
    if (token !== BOT_TOK) return out({ ok: false, error: "invalid_auth" });
    if (method === "chat.postMessage") return out({ ok: true, channel: body.channel, ts: "77.7" });
    if (method === "conversations.members") return out({ ok: true, members: MEMBERS[body.channel] ?? [] });
    return out({ ok: false, error: "unknown_method" });
  });
});
await new Promise((ok) => slack.listen(0, "127.0.0.1", ok));
setSlackApiForTest({ base: `http://127.0.0.1:${slack.address().port}/api`, fetch: (u, i) => fetch(u, i) });

let receiver = null;
try {
  for (const [id, name, admin] of [[OWNER, "관리자", true], [SPONSOR, "책임자"], [MATE, "팀원"], [OTHER, "다른 사람"]]) {
    await upsertMember({ id, display_name: name, state: "active", identities: [{ system: "lvly_account", external_id: id }], ...(admin ? { scopes: ["items", "context", "memory", "admin", "runtime"] } : {}) }, "pgt");
  }
  for (const [m, u] of [[MATE, "U_MATE"], [OTHER, "U_OTHER"], [SPONSOR, "U_SPONSOR"]]) {
    await sql(`INSERT INTO person_identity(person_id, system, external_id, origin, state) VALUES ($1, 'slack', $2, 'manual', 'confirmed')`, [m, u]);
  }
  const FIX = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-5827-ab-builtin-"));
  fs.cpSync(path.join(REPO, "apps", "builtin", "agent-record"), path.join(FIX, "agent-record"), { recursive: true });
  setBuiltinAppsRootForTest(FIX);
  await setAgentRecordEnabled(true, "pgt", "pgt");
  await seedBuiltinApps(undefined, undefined, { only: ["agent-record"] });
  await setMemberSecret(GATEWAY_OWNER, "anthropic_api_key", "", { secret: "sk-ant-pgt-not-real" }, "pgt");
  await setMemberSecret(GATEWAY_OWNER, "slack_bridge_app", "ab", { secret: APP_TOK }, "pgt");
  await setMemberSecret(GATEWAY_OWNER, "slack_bridge_bot", "ab", { secret: BOT_TOK }, "pgt");
  const web = { surface: "web", member: OWNER, admin: true };
  const define = (o) => record.call("agent_define", web, { sponsor_member: SPONSOR, charter_md: "시험", reason: "시험", apply: true, ...o });
  await define({ key: "ab-main", name: "가온", requesters: [{ kind: "member", id: MATE }], routines: [{ key: "scrum", title: "스크럼", cron: "15 10 * * 1-5", task_md: "어제 한 일을 정리한다" }] });
  await define({ key: "ab-ext", name: "바깥 창구" });
  const admin = { userId: OWNER, email: "", scopes: ["items", "context", "memory", "admin", "runtime"], projects: ["*"] };
  const cap = (n) => bridgeCapabilities.find((c) => c.name === n);

  // ── G1 다리 설정 ──
  const baseBridge = { id: "ab", transport: "slack_socket", app_id: "agent-record", route: "/bridge", enabled: false, app_token_ref: "slack_bridge_app:ab", bot_token_ref: "slack_bridge_bot:ab" };
  const routes = [
    { agent: "ab-main", match: { on: "mention", places: ["C0ROUTE01"] } },
    { agent: "ab-main", match: { on: "message", places: ["C0ROUTE01"], from_bot: true, top_level: true, text_has: "스크럼" }, routine: "scrum" },
    { agent: "ab-ext", match: { on: "dm" }, external: true },
  ];
  const g1 = await cap("org_bridge_set").handler({ ...baseBridge, agent_routes: routes }, admin);
  const g1bad = {
    agent: await attempt(() => cap("org_bridge_set").handler({ id: "ab", agent_routes: [{ agent: "ab-none", match: { on: "dm" } }] }, admin)),
    routine: await attempt(() => cap("org_bridge_set").handler({ id: "ab", agent_routes: [{ agent: "ab-ext", match: { on: "dm" }, routine: "nope" }] }, admin)),
  };
  chk("G1 에이전트 경로를 받아 적고 보기에 싣는다 · 바깥 사람 경로는 경고 · 없는 에이전트 · 리듬은 400(경로는 그대로)",
    g1.bridge.agent_routes?.length === 3 && g1.bridge.agent_routes[1].routine === "scrum" && g1.bridge.agent_routes[2].external === true
      && g1.warnings.some((w) => /바깥 사람 요청을 켰습니다/.test(w)) && g1bad.agent.status === 400 && g1bad.routine.status === 400 && (await agentRoutesOf("ab")).length === 3,
    { routes: g1.bridge.agent_routes, warnings: g1.warnings, g1bad });
  await sql(`UPDATE org_slack_bridge SET enabled = true WHERE id = 'ab'`);   // 쓰기 도구는 켜진 다리만(소켓은 붙이지 않는다 — 맞추기를 부르지 않는다)

  // ── 가짜 받는 쪽 ──
  const notices = [], posts = [];
  let postFails = false, threadReads = 0;
  const hooks = {
    transport: "slack_socket", jobSource: "slack-bridge", identitySystem: () => "slack", jobBody: () => ({}), jobLabel: () => "x",
    notice: async (_r, _i, text) => { notices.push(text); }, forwarded: async () => {},
    threadContext: async () => { threadReads++; return ["- 이: 스레드의 앞 글"]; },
    postReply: async (_r, channel, thread, text) => { if (postFails) throw new Error("not_in_channel"); posts.push({ channel, thread, text }); },
  };
  const deps = { startJob: async () => { throw new Error("앱 작업은 이 시험에서 시작하지 않는다"); }, readSecret: async () => null, now: () => Date.now(), holder: "pgt" };
  receiver = newReceiver(await store.getBridge("ab"), hooks, deps);
  setReceiver(receiver);
  const [rMention, , rDm] = await agentRoutesOf("ab");
  const place = (o = {}) => ({ on: "mention", channel: "C0ROUTE01", ts: "40.1", thread_ts: "39.9", in_thread: true, text: "오늘 할 일?", from_bot: false, top_level: false, sender: "U_MATE", ...o });
  let n = 0;
  const fwd = async (route, actor, p = place(), explicit = true) => {
    const key = `e:${++n}`;
    await store.claimBridgeEvent("ab", key, "events_api");
    const item = { verdict: { forward: true, reason: null, type: "app_mention", key, alt_key: null, actor, explicit }, kind: "events_api", meta: {}, receivedAt: Date.now(), claimed: true };
    await forwardToAgent(receiver, item, p, route);
    return (await sql(`SELECT outcome FROM org_slack_bridge_event WHERE bridge_id = 'ab' AND event_key = $1`, [key]))[0]?.outcome ?? null;
  };
  const runRows = async () => sql(`SELECT id, requester, record_agent, source, status, prompt, error FROM org_app_ai_run ORDER BY id`);

  // ── G2 · G3 · G4 · G5 · G6 넘기기 ──
  const g2 = await fwd(rMention, { kind: "member", external_id: "U_MATE", type: null });
  const runs2 = await runRows();
  chk("G2 관계 안 구성원 — 에이전트 실행(요청자 = 그 사람 · 출처 slack-bridge · 앞 글을 실음) · 작업 자리 없음(501)은 실패로 남김",
    runs2.length === 1 && runs2[0].requester === MATE && runs2[0].record_agent === "ab-main" && runs2[0].source === "slack-bridge" && /스레드의 앞 글/.test(runs2[0].prompt)
      && runs2[0].status === "failed" && /^failed:/.test(g2 ?? ""), { g2, runs2 });
  const g3 = await fwd(rMention, { kind: "member", external_id: "U_OTHER", type: null });
  chk("G3 관계 밖 구성원 — not_requester 로 거름 · 직접 부른 사람에게 안내 · 실행 행 없음",
    /^filtered:.*not_requester/.test(g3 ?? "") && notices.some((t) => /일을 맡길 수 있는 사람이 아니에요/.test(t)) && (await runRows()).length === 1, { g3, notices });
  const g4 = await fwd(rMention, { kind: "member", external_id: "U_NOBODY", type: null });
  const g4bot = await fwd(rMention, { kind: "bot", external_id: "B1", type: null });
  chk("G4 구성원으로 못 맞춘 사람 · 봇 — 바깥 사람 요청을 켜지 않은 경로는 거름 · 실행 행 없음",
    /^filtered:/.test(g4 ?? "") && /^filtered:/.test(g4bot ?? "") && (await runRows()).length === 1, { g4, g4bot });
  const g5 = await fwd(rDm, { kind: "member", external_id: "U_NOBODY", type: null }, place({ on: "dm", channel: "D0DMDMDM1", in_thread: false }));
  const runs5 = await runRows();
  const extMember = (await sql(`SELECT member_id FROM agent WHERE key = 'ab-ext'`))[0]?.member_id;
  chk("G5 바깥 사람 요청을 켠 경로 — 요청자 = 에이전트 구성원 · 지시에 «구성원이 아닌 사람»",
    runs5.length === 2 && !!extMember && runs5[1].requester === extMember && runs5[1].record_agent === "ab-ext" && /구성원이 아닌 사람/.test(runs5[1].prompt), { g5, last: runs5[1], extMember });
  await define({ key: "ab-ext", stage: "paused" });
  const before6 = notices.length, reads6 = threadReads;
  const g6 = await fwd(rDm, { kind: "member", external_id: "U_MATE", type: null }, place({ on: "dm", channel: "D0DMDMDM1" }));
  await define({ key: "ab-ext", stage: "working" });
  chk("G6 멈춘 에이전트 — 거름 · 안내 · 스레드를 읽지 않는다(슬랙을 부르지 않는다)",
    /^filtered:.*멈춤/.test(g6 ?? "") && notices.slice(before6).some((t) => /멈춰 있어요/.test(t)) && (await runRows()).length === 2 && threadReads === reads6, { g6, reads: threadReads - reads6 });

  // ── R1 답 보내기 ──
  const run = async (status, extra = {}) => (await sql(
    `INSERT INTO org_app_ai_run(status, app_id, requester, requester_kind, kind, account_kind, executor, prompt, label, record_agent, result, error)
     VALUES ($1, 'agent-record', $2, 'member', 'agent', 'api_key', 'job', 'p', 'x', 'ab-main', $3::jsonb, $4) RETURNING id`,
    [status, MATE, JSON.stringify(extra.result ?? null), extra.error ?? null]))[0].id;
  const at = async (id, thread) => sql(`INSERT INTO org_bridge_agent_run(run_id, bridge_id, agent_key, event_key, channel, thread_ts) VALUES ($1, 'ab', 'ab-main', 'k', 'C0ROUTE01', $2)`, [id, thread]);
  const done = await run("done", { result: { text: "오늘은 회고가 있어요" } }), bad = await run("failed", { error: "키가 없습니다" }), busy = await run("running");
  await at(done, "50.1"); await at(bad, "50.2"); await at(busy, "50.3");
  const sent1 = await sweepAllReplies(), sent2 = await sweepAllReplies();
  const replied = await sql(`SELECT run_id, replied_at IS NOT NULL AS r FROM org_bridge_agent_run ORDER BY run_id`);
  postFails = true;
  const broken = await run("done", { result: { text: "보내지 못할 답" } });
  await at(broken, "50.4");
  await sweepAllReplies();
  postFails = false;
  const brokenRow = (await sql(`SELECT replied_at IS NOT NULL AS r, reply_error FROM org_bridge_agent_run WHERE run_id = $1`, [broken]))[0];
  chk("R1 끝난 실행은 결과 글 · 실패는 실패 한 줄 · 도는 실행은 아직 · 한 번만 · 보내기 실패는 reply_error(다시 보내지 않는다)",
    sent1 === 2 && sent2 === 0 && posts.length === 2 && posts.some((p) => p.thread === "50.1" && p.text === "오늘은 회고가 있어요")
      && posts.some((p) => p.thread === "50.2" && /답을 준비하지 못했어요 — 키가 없습니다/.test(p.text))
      && replied.find((x) => Number(x.run_id) === Number(busy))?.r === false && brokenRow.r === true && /not_in_channel/.test(brokenRow.reply_error ?? ""),
    { sent1, sent2, posts, replied, brokenRow });

  // ── W1 바깥 앱에 쓰기 ──
  await define({ key: "ab-main", writes: [{ bridge: "ab", places: ["C0WRITE01"] }] });
  const mainMember = (await sql(`SELECT member_id FROM agent WHERE key = 'ab-main'`))[0]?.member_id;
  const agentUser = { userId: mainMember, email: "", scopes: ["memory"], projects: ["*"], toolCeiling: ["bridge_post"] };
  const post = cap("bridge_post");
  const calls0 = calls.length;
  const w = {
    ok: await attempt(() => post.handler({ bridge: "ab", channel: "C0WRITE01", text: "공지입니다" }, agentUser)),
    outside: await attempt(() => post.handler({ bridge: "ab", channel: "C0ROUTE01", text: "몰래" }, agentUser)),
    human: await attempt(() => post.handler({ bridge: "ab", channel: "C0WRITE01", text: "사람" }, { userId: MATE, email: "", scopes: ["memory"], projects: ["*"] })),
  };
  await define({ key: "ab-main", stage: "paused" });
  w.paused = await attempt(() => post.handler({ bridge: "ab", channel: "C0WRITE01", text: "멈춤" }, agentUser));
  await define({ key: "ab-main", stage: "working" });
  const sentCalls = calls.slice(calls0).filter((c) => c.method === "chat.postMessage");
  chk("W1 쓰기 범위 안 채널은 다리의 봇으로 보낸다 · 밖 · 사람 토큰 · 멈춘 에이전트는 403",
    w.ok.out?.ok === true && sentCalls.length === 1 && sentCalls[0].token === BOT_TOK && sentCalls[0].body.channel === "C0WRITE01"
      && w.outside.status === 403 && /C0WRITE01/.test(w.outside.msg) && w.human.status === 403 && w.paused.status === 403, { w, sentCalls });

  // ── V1 보기 · 노출 ──
  const ov = await record.call("agent_overview", { surface: "web", member: SPONSOR }, { agent: "ab-main" });
  const ex = await record.call("agent_exposure", { surface: "web", member: SPONSOR }, { agent: "ab-main" });
  chk("V1 보기에 경로 · 쓰기 범위 · 다리 · 노출 경고에 슬랙 채널의 라이블리 밖 사람(겹침 없이 2명) · 바로 받는 사람에 채널의 구성원",
    ov.spec.routes.length === 2 && JSON.stringify(ov.spec.writes) === '[{"bridge":"ab","places":["C0WRITE01"]}]' && ov.spec.bridges.some((b) => b.id === "ab")
      && ex.exposure.slack.outside === 2 && ex.exposure.slack.anywhere === false && ex.audience === 2 && ex.exposure.slack.channels.length === 1,
    { routes: ov.spec.routes.length, writes: ov.spec.writes, slack: ex.exposure.slack, audience: ex.audience });

  // ── G1' 경로 지우기 ──
  await cap("org_bridge_set").handler({ id: "ab", agent_routes: [] }, admin);
  chk("G1' agent_routes [] 면 경로를 지운다", (await agentRoutesOf("ab")).length === 0);
} catch (e) {
  fail++;
  console.error("FAIL 예외 —", e?.stack || e);
} finally {
  stopAgentReplySweeper();
  if (receiver) deleteReceiver(receiver);
  await new Promise((r) => slack.close(() => r()));
  await itemsPool.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
