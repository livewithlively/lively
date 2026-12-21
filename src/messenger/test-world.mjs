// 시험 전용 — 메신저 대화 흐름 시험의 준비(#6668). 매니지드와 같은 조건을 만든다: 비특권 앱 역할 · 강제 행 보안 · 워크스페이스 둘이 같은 다리 id · 같은 슬랙 팀 · 같은 사람 번호.
//  실행 코어는 가짜(규약의 모양 그대로 · 요청마다 inboundError 로 형식을 잰다), 슬랙도 가짜다(fake-slack.mjs). 진짜 슬랙에서 확인한 것이 아니다.
import "../../scripts/test-apps-root.mjs";
import pg from "pg";
import http from "node:http";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { FakeSlack } from "./fake-slack.mjs";

const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const J = JSON.stringify;
export { J };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const until = async (cond, ms = 12_000) => { const end = Date.now() + ms; for (;;) { if (await cond()) return true; if (Date.now() > end) return false; await sleep(15); } };

/** 시험 하나를 돌린다 — 이름마다 제 데이터베이스를 만들고 끝나면 지운다. */
export async function flowTest(name, body) {
  const BASE = process.env.ITEMS_DATABASE_URL;
  if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
  const DB = `lively_pgt_${name}_6668`, ROLE = `lvly_app_${DB}`, ROLE_PW = "pgt-messenger";
  const dsnFor = (db, role) => { const u = new URL(BASE); u.pathname = "/" + db; if (role) { u.username = role; u.password = ROLE_PW; } return u.toString(); };
  let pass = 0, fail = 0;
  const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : J(why)}`); } };
  process.on("unhandledRejection", (e) => { console.error(`FAIL 처리되지 않은 거절 — ${e?.stack ?? e}`); process.exit(1); });

  const su = new pg.Client({ connectionString: BASE }); await su.connect();
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); await su.query(`DROP ROLE IF EXISTS ${ROLE}`);
  let dbc = null, itemsPool = null, server = null, mgr = null;
  const slack = new FakeSlack();
  try {
  await su.query(`CREATE DATABASE ${DB}`);
  await su.query(`CREATE ROLE ${ROLE} LOGIN PASSWORD '${ROLE_PW}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
  dbc = new pg.Client({ connectionString: dsnFor(DB) }); await dbc.connect();
  const env = { ...process.env, ITEMS_DATABASE_URL: dsnFor(DB) };
  for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "LIVELY_TENANT_BINDING", "LIVELY_TENANT_ID", "EMBEDDINGS_PROVIDER"]) { delete env[k]; delete process.env[k]; }
  await dbc.query("CREATE EXTENSION IF NOT EXISTS vector").catch(() => {});
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    const { initAllSchemas } = await import(${J(`${D}/boot/schemas.js`)}); await initAllSchemas({ quiet: true });
    const { ensureTenantPolicies } = await import(${J(`${D}/org/tenancy/activate.js`)}); await ensureTenantPolicies(); process.exit(0);`], { env, stdio: ["ignore", "ignore", "inherit"], timeout: 300_000 });
  await dbc.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}; GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE}; GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${ROLE}`);
  const owner = async (sql, p = []) => (await dbc.query(sql, p)).rows;
  //  매니지드는 구성원 행이 워크스페이스마다 따로다 — 새로 쓰는 행도 지금 워크스페이스의 것이 되게 기본값을 그 배포와 같게 둔다.
  await owner(`ALTER TABLE org_member ALTER COLUMN tenant_id SET DEFAULT COALESCE(NULLIF(current_setting('app.tenant_id', true), ''), '00000000-0000-0000-0000-000000000000')::uuid`);

  process.env.ITEMS_DATABASE_URL = dsnFor(DB, ROLE); process.env.CONNECTOR_SECRET_KEY = "6668".repeat(16); process.env.LIVELY_TENANT_HEADER_SECRET = "relay-shared-secret";
  const client = await import(`${D}/db/client.js`); itemsPool = client.itemsPool;
  const { currentTenant, withTenant } = await import(`${D}/org/tenant-context.js`);
  const { SINGLE_TENANT_ID } = await import(`${D}/db/tenant-column.js`);
  client.installTenantResolver(() => currentTenant()?.id ?? SINGLE_TENANT_ID);
  const { W1, W2 } = await import(`${D}/agent-runtime/examples.js`);
  const { inboundError, workError } = await import(`${D}/agent-runtime/contract.js`);
  const { currentWorkspaceId } = await import(`${D}/agent-runtime/ports.js`);
  const T1 = { id: W1, slug: "w1" }, T2 = { id: W2, slug: "w2" };
  const { setMemberSecret, GATEWAY_OWNER } = await import(`${D}/org/credentials/member-secret-store.js`);
  mgr = await import(`${D}/org/bridge/manager.js`);
  const bridges = await import(`${D}/org/bridge/store.js`);
  const { signRelay } = await import(`${D}/org/bridge/slack/http-plan.js`);
  const { bridgeWebhookRouter } = await import(`${D}/org/bridge/webhook/route.js`);
  const engine = await import(`${D}/messenger/engine.js`);
  const { connectRuntime, messengerPorts, sweepMessenger } = await import(`${D}/messenger/index.js`);
  const { clearSlackMessengerCaches } = await import(`${D}/messenger/slack/adapter.js`);
  const { clearSlackInstallations } = await import(`${D}/messenger/slack/installation.js`);
  const express = (await import("express")).default;
  const port = messengerPorts[0];

  // ── 가짜 슬랙 · 시험 입구 ──
  const tok = (...p) => p.join("-");
  const BOT = tok("xoxb", "1", "liv"), BOT_B = tok("xoxb", "2", "second"), BOT_W2 = tok("xoxb", "3", "w2"), SIGN = "signing-secret-1", SIGN_W2 = "signing-secret-2";
  slack.bots = { [BOT]: { user_id: "UBOT", bot_id: "BBOT", team_id: "T1" }, [BOT_B]: { user_id: "UBOT2", bot_id: "BBOT2", team_id: "T1" }, [BOT_W2]: { user_id: "UBOT", bot_id: "BBOT", team_id: "T1" } };
  slack.channels = { C1: { is_private: false }, C2: { is_private: true }, C3: { is_private: false, is_ext_shared: true }, C9: { is_private: false } };
  slack.people = {
    U0000001: { profile: { display_name: "유하나" } }, U0000002: { profile: { display_name: "유두리" } }, U0000003: { profile: { display_name: "유세찬", email: "three@nowhere.example" } },
    U0000004: { is_restricted: true, profile: { display_name: "바깥 손님" } }, U0000005: { profile: { display_name: "이메일만", email: "five@corp.example" }, is_email_confirmed: true },
  };
  await slack.start();
  //  시험은 진짜 슬랙에 닿지 않는다 — 다리의 바깥과 슬랙 호출의 기본값을 모두 가짜로 바꾼다.
  (await import(`${D}/org/bridge/slack/api.js`)).setSlackApiForTest({ base: slack.base, fetch: (u, i) => fetch(u, i), timeoutMs: 700 });
  const jobs = [];
  mgr.setBridgeDepsForTest({
    api: { base: slack.base, fetch: (u, i) => fetch(u, i), timeoutMs: 700 }, allowSocketUrl: () => true, readSecret: mgr.readSecretOf, now: () => Date.now(), holder: "pgt",
    startJob: async (input) => { jobs.push({ ws: currentTenant()?.slug, input }); return { id: jobs.length }; },
  });
  const app = express();
  app.use((req, _res, next) => { const t = { w1: T1, w2: T2 }[String(req.headers["x-test-ws"])]; if (t) withTenant(t, () => next()); else next(); });
  app.use("/hooks/bridge", bridgeWebhookRouter());
  const { photoRoute, agentPhoto } = await import(`${D}/messenger/slack/profile.js`);
  app.get(photoRoute, agentPhoto);
  server = http.createServer(app); await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const URL0 = `http://127.0.0.1:${server.address().port}/hooks/bridge`;
  let evN = 0;
  const signed = (raw, secret, ts = Math.floor(Date.now() / 1000)) => ({ "x-slack-request-timestamp": String(ts), "x-slack-signature": `v0=${crypto.createHmac("sha256", secret).update(`v0:${ts}:${raw}`).digest("hex")}` });
  /** 슬랙이 보낸 것처럼 — 이벤트(JSON) */
  const event = async (ev, o = {}) => {
    const raw = J({ type: "event_callback", team_id: o.team ?? "T1", api_app_id: o.app ?? "A1", event_id: o.id ?? `Ev${++evN}`, event: ev });
    const at = Date.now();
    const r = await fetch(`${URL0}/${o.bridge ?? "liv"}`, { method: "POST", body: raw, headers: { "content-type": "application/json", "x-test-ws": o.ws ?? "w1", ...(o.headers ?? signed(raw, o.secret ?? (o.ws === "w2" ? SIGN_W2 : SIGN))) } });
    return { status: r.status, text: await r.text(), ms: Date.now() - at };
  };
  const mention = (user, text, o = {}) => event({ type: "app_mention", channel: o.channel ?? "C1", user, ts: o.ts ?? slack.newTs(), ...(o.root ? { thread_ts: o.root } : {}), text: `<@UBOT> ${text}` }, o);
  const reply = (user, text, root, o = {}) => event({ type: "message", channel: o.channel ?? "C1", channel_type: "channel", user, ts: o.ts ?? slack.newTs(), thread_ts: root, text }, o);
  const dm = (user, text, o = {}) => event({ type: "message", channel: `D${user.slice(1)}`, channel_type: "im", user, ts: o.ts ?? slack.newTs(), ...(o.root ? { thread_ts: o.root } : {}), text }, o);
  /** 단추를 누른 것처럼(form 본문) */
  const press = async (user, m, el, o = {}) => {
    const p = { type: "block_actions", api_app_id: "A1", trigger_id: `tr${++evN}`, team: { id: "T1" }, user: { id: user }, channel: { id: m.channel }, container: { type: "message", message_ts: o.ts ?? m.ts, channel_id: m.channel }, message: { ts: o.ts ?? m.ts, thread_ts: m.thread }, actions: [{ action_id: el.action_id, value: o.value ?? el.value }], ...(o.state ? { state: o.state } : {}) };
    const raw = `payload=${encodeURIComponent(J(p))}`;
    const r = await fetch(`${URL0}/${o.bridge ?? "liv"}`, { method: "POST", body: raw, headers: { "content-type": "application/x-www-form-urlencoded", "x-test-ws": o.ws ?? "w1", ...signed(raw, o.ws === "w2" ? SIGN_W2 : SIGN) } });
    return { status: r.status, text: await r.text() };
  };

  // ── 가짜 실행 코어 ──
  class FakeRuntime {
    constructor() { this.requests = []; this.runs = new Map(); this.events = new Map(); this.seen = new Map(); this.n = {}; this.next = []; this.bad = []; this.works = []; this.nextWork = []; }
    of(t) { return this.requests.filter((r) => r.workspaceId === t.id); }
    async receive(req) {
      const err = inboundError(req) ?? (req.workspaceId !== currentWorkspaceId() ? "워크스페이스가 다르다" : null);
      if (err) this.bad.push(err);
      const k = `${req.workspaceId}|${req.installationId}|${req.eventId}`;
      if (this.seen.has(k)) return { status: "duplicate", conversationId: "c1", runId: this.seen.get(k) };
      this.requests.push(structuredClone(req));
      const special = this.next.shift();
      const out = special ? await special(req, k) : this.answer(req, k);
      return out;
    }
    open(req, k) {
      const id = `r${this.n[req.workspaceId] = (this.n[req.workspaceId] ?? 0) + 1}`;
      this.runs.set(`${req.workspaceId}|${id}`, { id, req, open: true, target: { workspaceId: req.workspaceId, installationId: req.installationId, conversationKey: req.conversationKey } });
      this.seen.set(k, id);
      return { status: "accepted", conversationId: "c1", runId: id, ahead: 0 };
    }
    /** 업무 — 답할 대화(reply)를 대화의 요청과 같은 자리로 연다. */
    async startWork(req) {
      const err = workError(req) ?? (req.workspaceId !== currentWorkspaceId() ? "워크스페이스가 다르다" : null);
      if (err) this.bad.push(err);
      const k = `${req.workspaceId}|${req.reply?.installationId}|${req.eventId}`;
      if (this.seen.has(k)) return { status: "duplicate", conversationId: "c1", runId: this.seen.get(k) };
      this.works.push(structuredClone(req));
      const special = this.nextWork.shift();
      return special ? await special(req, k) : this.open({ ...req, installationId: req.reply.installationId, conversationKey: req.reply.conversationKey }, k);
    }
    answer(req, k) {
      if (req.kind === "message") return this.open(req, k);
      const run = this.runs.get(`${req.workspaceId}|${req.targetRunId}`);
      if (!run?.open) return { status: "stale", conversationId: "c1", runId: req.targetRunId ?? null, message: "이미 끝난 작업입니다" };
      this.seen.set(k, run.id);
      return req.kind === "followup" ? { status: "delivered", conversationId: "c1", runId: run.id, how: "live" } : { status: "recorded", conversationId: "c1", runId: run.id };
    }
    /** 사건을 만들어 보낸다 — 워크스페이스 문맥 안에서(실행 코어가 그렇게 부른다). */
    async emit(t, runId, kind, payload, o = {}) {
      const key = `${t.id}|${runId}`, list = this.events.get(key) ?? []; this.events.set(key, list);
      const e = { v: 1, workspaceId: t.id, conversationId: "c1", runId, seq: list.length + 1, kind, payload, at: new Date().toISOString() };
      list.push(e);
      const run = this.runs.get(key); if (["completed", "failed", "cancelled"].includes(kind) && run) run.open = false;
      if (o.silent) return e;
      await withTenant(t, () => port.deliver(o.target ?? run.target, e));
      return e;
    }
    async eventsSince(runId, seq) { return (this.events.get(`${currentWorkspaceId()}|${runId}`) ?? []).filter((e) => e.seq > seq); }
    async openRun() { return null; }
    async availability() { return { available: true, code: "ready", message: "", fix: null, until: null }; }
  }
  const rt = new FakeRuntime();
  const done = (text, visibleTo = { scope: "channel", placeKey: "slack:channel:C1", memberId: null, hasExternal: false }) => ({ text, files: [], visibleTo });
  const last = (t = T1) => rt.of(t).at(-1);
  const waitReq = async (n, t = T1) => { await until(() => rt.of(t).length >= n, 4000); await engine.settleMessengerForTest(); return rt.of(t).length; };
  const quiet = async () => { await sleep(60); await engine.settleMessengerForTest(); };

  // ── 준비: 워크스페이스 둘 · 같은 슬랙 사람이 서로 다른 구성원 ──
  //  구성원 행은 매니지드처럼 워크스페이스마다 따로 둔다(getMember 가 지금 워크스페이스의 행만 보는지 함께 잰다). primary 에도 같은 사람 번호를 둔다 — 문맥을 잃으면 그 행을 집는다.
  for (const [t, id, name, email, ext] of [[W1, "u1", "유하나", "", "U0000001"], [W1, "u2", "유두리", "", "U0000002"], [W1, "u5", "이메일만", "five@corp.example", null], [W2, "w2u1", "둘째 회사 하나", "", "U0000001"], [SINGLE_TENANT_ID, "primary1", "본점 사람", "", "U0000001"]]) {
    await owner(`INSERT INTO org_member(tenant_id, id, kind, display_name, email, state, scopes) VALUES($1,$2,'human',$3,$4,'active','["memory"]'::jsonb)`, [t, id, name, email]);
    await owner(`INSERT INTO person(tenant_id, id, display_name) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, [t, id, name]);
    if (ext) await owner(`INSERT INTO person_identity(tenant_id, person_id, system, external_id, state) VALUES($1,$2,'slack',$3,'confirmed')`, [t, id, ext]);
  }
  const ON = { enabled: true, colleagues: false, thread_replies: "requester" };
  //  금고의 조직 칸은 이 시험(셀프호스트 등록부 모드)에서 박스에 하나라, 워크스페이스마다 칸 이름을 달리한다. 다리 id 는 일부러 같게 둔다.
  const row = (id, o = {}, t = T1) => ({
    id, transport: "slack_http", app_id: "", route: "", enabled: true, app_token_ref: null, bot_token_ref: { owner: GATEWAY_OWNER, kind: "slack_bridge_bot", scope_key: `${t.slug}-${id}` }, webhook: null,
    slack_app: { mode: "direct", app_id: "A1", team_id: "T1", bot_user_id: "UBOT", bot_id: "BBOT", signing_secret_ref: { owner: GATEWAY_OWNER, kind: "slack_signing", scope_key: `${t.slug}-${id}` } },
    conversation: { ...ON }, events: ["message", "app_mention", "block_actions"], places: [], bot_events: false, bot_ids: [], run_as: null, run_as_human: false, agent_only: true, react: null, note: null, ...o,
  });
  const put = async (t, id, token, sign, o = {}) => withTenant(t, async () => {
    await setMemberSecret(GATEWAY_OWNER, "slack_bridge_bot", `${t.slug}-${id}`, { secret: token, meta: {} }, "pgt");
    await setMemberSecret(GATEWAY_OWNER, "slack_signing", `${t.slug}-${id}`, { secret: sign, meta: {} }, "pgt");
    await bridges.upsertBridge(row(id, o, t), "pgt"); clearSlackInstallations();
  });
  const conv = async (o, t = T1) => { await withTenant(t, () => bridges.upsertBridge(row("liv", { ...o }, t), "pgt")); clearSlackInstallations(); };
  await put(T1, "liv", BOT, SIGN); await put(T1, "liv2", BOT_B, SIGN, { slack_app: { ...row("liv2").slack_app, bot_user_id: "UBOT2", bot_id: "BBOT2" } });
  await put(T2, "liv", BOT_W2, SIGN_W2);
  await put(T1, "relayed", BOT, SIGN, { slack_app: { ...row("relayed").slack_app, mode: "relay", signing_secret_ref: null } });

  const ask = async (text, o = {}) => { const n = rt.of(T1).length, root = slack.newTs(); await mention("U0000001", text, { ts: root, ...o }); await waitReq(n + 1); return { root, id: `r${rt.n[W1]}`, n: n + 1 }; };
  const U1 = { system: "slack", externalId: "U0000001", kind: "person", memberId: "u1", standing: "member", assurance: "proven" };
  const U2 = { ...U1, externalId: "U0000002", memberId: "u2" };
  const choice = (o = {}) => ({ waitId: "w1", question: "어느 주로 할까요?", options: [{ id: "this", label: "이번 주" }, { id: "next", label: "다음 주" }], multiple: false, allowText: false, answerers: [U1], answerBy: null, visibleTo: { scope: "channel", placeKey: "slack:channel:C1", memberId: null, hasExternal: false }, ...o });
    await body({
      chk, slack, rt, engine, mgr, bridges, jobs, port, owner, T1, T2, W1, W2, ON, U1, U2, BOT, BOT_B, BOT_W2, SIGN, SIGN_W2, URL0, connectRuntime, sweepMessenger, clearSlackMessengerCaches, withTenant, signRelay,
      signed, event, mention, reply, dm, press, last, waitReq, quiet, conv, done, ask, choice, row,
    });
    chk("모든 요청이 공통 규약의 형식을 지켰다", rt.bad.length === 0, rt.bad);
    chk("봇 토큰이 표 · 기록에 남지 않는다", !J(await owner(`SELECT (SELECT json_agg(r) FROM org_messenger_run r) a, (SELECT json_agg(p) FROM org_messenger_prompt p) b, (SELECT json_agg(b) FROM org_slack_bridge b) c`)).includes("xoxb-"));
  } catch (e) { fail++; console.error(`FAIL (예외) ${e?.stack ?? e}`); }
  finally {
    try { mgr?.stopAllBridges(); mgr?.setBridgeDepsForTest(null); } catch { /* 정리 */ }
    (await import(`${D}/messenger/engine.js`)).stopMessengerTimersForTest();
    await new Promise((ok) => (server ? server.close(ok) : ok())); await slack.stop().catch(() => {});
    await itemsPool?.end().catch(() => {}); await dbc?.end().catch(() => {});
    await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {}); await su.query(`DROP ROLE IF EXISTS ${ROLE}`).catch(() => {}); await su.end();
  }
  console.log(`\n${pass} ok · ${fail} fail`);
  process.exit(fail ? 1 : 0);
}
