// 팀 랜딩 온보딩(#6584) 끝단 — 실제 Postgres 필요(run-tests --pg 가 자동 수집).
//    npm run build && ITEMS_DATABASE_URL=... node src/capabilities/team-onboarding.pg-test.mjs
//  진짜 기록 서비스(에이전트 만들기 · 바로 확정) · 진짜 다리 저장(넘길 앱 없는 다리) · 진짜 금고 · 진짜 진행 기록으로 돈다.
//   갈아 끼우는 것은 둘뿐이다 — 계정 서버의 표시(setTeamOnboardingFlagForTest)와 슬랙 Web API(가짜 서버).
//
//  이게 틀리면: 표시가 없는 워크스페이스에 에이전트 스위치 · 에이전트 · 다리가 생기거나, 온보딩 도구가 조직 설정 «관리자 세션의 바로 확정» 을
//   켠 것처럼 다른 변경까지 확정되거나, 만든 에이전트가 슬랙의 바깥 사람 글을 받지 못하거나, 인사가 두 번 올라가거나, 끝난 뒤에 다시 돈다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   T0  표시 없음 → 도구 403 · DB 그대로(스위치 꺼짐 · 에이전트 0 · 다리 0 · 진행 기록 없음) · 슬랙 호출 0
//   T0b 표시 없음 → 슬랙 다리 토큰 받기 403(탭을 읽지 않는다 · 금고 0행) · 한눈 보기 on:false
//   T1  표시 켬 · 관리자 아님 → 403 · DB 그대로
//   T2  표시 켬 · 관리자 · 토큰 없음 → 스위치 done · 에이전트 done · 다리 failed · 인사 pending
//       에이전트: 손발 지식 읽기 · 요청 관계 모두+바깥 사람 · 책임자 = 부른 관리자 · 변경안은 확정(그 관리자가 · 온보딩 도구라고 적힘)
//       ★ 조직 설정 «관리자 세션의 바로 확정» 은 여전히 꺼져 있다
//   T2b 좁은 길 — 온보딩 표시가 실려도 기존 에이전트 고치기는 바로 확정되지 않는다 · 표시가 없으면 새 에이전트도 바로 확정되지 않는다
//   T3  토큰 둘 받기(진짜 문 · 진짜 금고) → 조직 금고의 slack_bridge_app:team · slack_bridge_bot:team · 응답에 값 없음 · 감사 기록
//   T4  워크스페이스 API 키 없음 → 다리 done(넘길 앱 없음 · 에이전트만 · 경로 둘 · 바깥 사람) · 인사 failed · 슬랙에 글 0
//   T5  API 키 등록 뒤 → 인사 done(한 번) · done:true · 끝 표시 · 감사 기록 · 한눈 보기 done
//   T6  끝난 뒤 → 도구 409 · 토큰 받기 409 · 슬랙에 글은 여전히 하나
//   T7  만든 에이전트는 다리에서 온 글을 받는다 — 바깥 사람(external)도 · 구성원도(실행 짓기가 거절하지 않는다)
//   T8  진행 기록의 인사 자리 — 한 번만 잡힌다 · 놓으면 다시 잡힌다 · 꼭대기 칸을 덮어도 자리는 남는다
import "../../scripts/test-apps-root.mjs";
import "../../scripts/test-tmux-isolation.mjs";
import pg from "pg";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { fileURLToPath } from "node:url";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_team_onboarding_6584";
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-6584-to-"));
process.env.TERMINAL_ROOT_PERSONAL = path.join(TMP, "personal");
process.env.TERMINAL_ROOT_SHARED = path.join(TMP, "shared");
process.env.CONNECTOR_SECRET_KEY ??= "pgt-only-key-not-for-prod-0123456789abcdef";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "EMBEDDINGS_PROVIDER", "MCP_SESSIONED", "LIVELY_TENANT_HEADER_SECRET"]) delete process.env[k];

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
const { upsertMember } = await import(`${D}/org/store/members.js`);
const { buildToolCandidates } = await import(`${D}/capabilities/index.js`);
const { setToolCandidates } = await import(`${D}/mcp/mcp-surface.js`);
const { agentRecordEnabled, recordSessionApplyEnabled, setAgentRecordEnabled } = await import(`${D}/v6/record/enabled.js`);
const { setBuiltinAppsRootForTest } = await import(`${D}/apps/builtin-root.js`);
const { setMemberSecret, GATEWAY_OWNER } = await import(`${D}/org/credentials/member-secret-store.js`);
const { setSlackApiForTest } = await import(`${D}/org/bridge/slack/api.js`);
const { stopAllBridges } = await import(`${D}/org/bridge/manager.js`);
const { agentRoutesOf } = await import(`${D}/org/bridge/agent.js`);
const bridgeStore = await import(`${D}/org/bridge/store.js`);
const { setTeamOnboardingFlagForTest } = await import(`${D}/org/team-onboarding/flag.js`);
const stateMod = await import(`${D}/org/team-onboarding/state.js`);
const { teamOnboardingCapabilities } = await import(`${D}/capabilities/team-onboarding.js`);
const { makeBrowserCaptureCapability, REAL_DEPS } = await import(`${D}/capabilities/browser-capture.js`);
const { resolvePolicy } = await import(`${D}/v6/record/policy.js`), { currentWorkspaceId } = await import(`${D}/agent-runtime/ports.js`);
const record = await import(`${D}/v6/record/index.js`);
setToolCandidates(buildToolCandidates());

let pass = 0, fail = 0;
process.on("unhandledRejection", (e) => { console.error(`FAIL 처리되지 않은 거절 — ${e?.message ?? e}`); process.exit(1); });
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : JSON.stringify(why ?? "")}`); } };
const attempt = async (fn) => { try { return { out: await fn() }; } catch (e) { return { threw: true, status: e?.status, code: e?.code ?? e?.body?.code, msg: String(e?.message ?? e) }; } };
const sql = async (text, params = []) => (await itemsPool.query(text, params)).rows;
const one = async (text, params = []) => (await sql(text, params))[0];
const OWNER = "to-owner", MATE = "to-mate";
//  가짜 토큰은 조각으로 잇는다(키 모양 리터럴을 저장소에 남기지 않는다).
const FILL = "abcdefghijklmnopqrstuvwxyz012345";
const APP_TOK = ["xapp", "1", "A0PGTAPP001", "7000000000001", FILL + FILL].join("-");
const BOT_TOK = ["xoxb", "7000000000001", "7000000000002", FILL.slice(0, 24)].join("-");
const CH = "C0TEAM0001";

// ── 가짜 슬랙(Web API) ──
const calls = [];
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
    if (method === "apps.connections.open") return out({ ok: false, error: "pgt_no_socket" });   // 소켓은 열지 않는다(다리 저장만 잰다)
    if (token !== BOT_TOK) return out({ ok: false, error: "invalid_auth" });
    if (method === "auth.test") return out({ ok: true, user_id: "U0BOT00001", bot_id: "B0BOT0001", team_id: "T0PGT0001", team: "pgt" });
    if (method === "chat.postMessage") return out({ ok: true, channel: body.channel, ts: "1766026800.000100" });
    if (method === "conversations.history") return out({ ok: true, messages: [] });
    return out({ ok: false, error: "unknown_method" });
  });
});
await new Promise((ok) => slack.listen(0, "127.0.0.1", ok));
setSlackApiForTest({ base: `http://127.0.0.1:${slack.address().port}/api`, fetch: (u, i) => fetch(u, i) });
const posts = () => calls.filter((c) => c.method === "chat.postMessage");

let flag = false;
setTeamOnboardingFlagForTest(async () => flag);

try {
  await upsertMember({ id: OWNER, display_name: "관리자", state: "active", identities: [{ system: "lvly_account", external_id: OWNER }], scopes: ["items", "context", "memory", "admin", "runtime"] }, "pgt");
  await upsertMember({ id: MATE, display_name: "팀원", state: "active", identities: [{ system: "lvly_account", external_id: MATE }] }, "pgt");
  const FIX = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-6584-builtin-"));
  for (const app of ["agent-record", "agile"]) fs.cpSync(path.join(REPO, "apps", "builtin", app), path.join(FIX, app), { recursive: true });
  setBuiltinAppsRootForTest(FIX);

  const admin = { userId: OWNER, email: "", scopes: ["items", "context", "memory", "admin", "runtime"], projects: ["*"] };
  const mate = { userId: MATE, email: "", scopes: ["items", "context", "memory"], projects: ["*"] };
  const run = teamOnboardingCapabilities.find((c) => c.name === "org_team_onboarding_run");
  const view = teamOnboardingCapabilities.find((c) => c.name === "me_team_onboarding");
  const ctx = { source: "mcp", session: "s-pgt" };
  const INPUT = { channel: CH, external_ack: true };
  const st = (o) => (o.steps ?? []).map((s) => `${s.step}:${s.status}`).join(" ");
  //  토큰 받기 — 브라우저 탭만 가짜(페이지가 준 값) · 문과 금고는 진짜.
  const evals = [];
  const capture = (page) => makeBrowserCaptureCapability({ ...REAL_DEPS, evalInTab: async () => { evals.push(1); return { value: page }; } });
  const untouched = async () => ({
    record: await agentRecordEnabled(),
    agents: Number((await one(`SELECT count(*)::int AS n FROM agent`)).n),
    bridges: Number((await one(`SELECT count(*)::int AS n FROM org_slack_bridge`)).n),
    state: (await one(`SELECT team_onboarding FROM org_runtime_config WHERE id = 1`))?.team_onboarding ?? null,
    secrets: Number((await one(`SELECT count(*)::int AS n FROM member_secret WHERE kind LIKE 'slack_bridge_%'`)).n),
    changes: Number((await one(`SELECT count(*)::int AS n FROM change_request`)).n),
    slack: calls.length,
  });
  const CLEAN = { record: false, agents: 0, bridges: 0, state: null, secrets: 0, changes: 0, slack: 0 };

  await setAgentRecordEnabled(false, OWNER, "pgt");   // 에이전트를 꺼 둔 워크스페이스에서 시작한다(기본은 켜짐 — 리브가 이미 있는 곳의 온보딩은 T7b)

  // ── T0 표시 없음 ──
  const t0 = await attempt(() => run.handler(INPUT, admin, ctx));
  chk("T0 표시 없음 — 관리자가 불러도 403(team_onboarding_off)", t0.threw && t0.status === 403 && t0.code === "team_onboarding_off", t0);
  chk("T0 표시 없음 — DB 그대로(스위치 · 에이전트 · 다리 · 진행 기록 · 변경안) · 슬랙 호출 0", JSON.stringify(await untouched()) === JSON.stringify(CLEAN), await untouched());
  for (const [target, tok] of [["slack_bridge_app", APP_TOK], ["slack_bridge_bot", BOT_TOK]]) {
    const r = await attempt(() => capture({ host: "api.slack.com", protocol: "https:", values: [tok] }).handler({ target }, admin, ctx));
    chk(`T0b 표시 없음 — ${target} 받기 403 · 탭을 읽지 않는다 · 금고 0행`, r.threw && r.status === 403 && r.code === "team_onboarding_off" && evals.length === 0 && (await untouched()).secrets === 0, { r, evals: evals.length });
  }
  chk("T0b 표시 없음 — 한눈 보기는 on:false 뿐", JSON.stringify(await view.handler({}, admin, ctx)) === JSON.stringify({ on: false }));

  // ── T1 표시 켬 · 관리자 아님 ──
  flag = true;
  const t1 = await attempt(() => run.handler(INPUT, mate, ctx));
  chk("T1 관리자 아님 — 403(not_admin) · DB 그대로", t1.threw && t1.status === 403 && t1.code === "not_admin" && JSON.stringify(await untouched()) === JSON.stringify(CLEAN), { t1, db: await untouched() });
  const t1c = await attempt(() => capture({ host: "api.slack.com", protocol: "https:", values: [BOT_TOK] }).handler({ target: "slack_bridge_bot" }, mate, ctx));
  chk("T1 관리자 아님 — 토큰 받기 403 · 탭을 읽지 않는다", t1c.threw && t1c.status === 403 && t1c.code === "not_admin" && evals.length === 0, t1c);

  // ── T2 관리자 · 토큰 없음 ──
  const t2 = await run.handler(INPUT, admin, ctx);
  chk("T2 토큰 없음 — 스위치 done · 에이전트 done · 다리 failed · 인사 pending", st(t2) === "agent_record:done agent:done bridge:failed greeting:pending" && t2.done === false, t2);
  chk("T2 다리 실패 까닭이 토큰 저장 길을 알려 준다", /금고 칸/.test(t2.steps[2].reason ?? "") && /browser_capture_secret/.test(t2.steps[2].reason ?? ""), t2.steps[2]);
  chk("T2 에이전트 스위치가 켜졌다", (await agentRecordEnabled()) === true);
  const ag = await one(`SELECT * FROM agent WHERE key = 'team-agent'`);
  const { agentGuidance } = await import(`${D}/v6/record/guidance-memory.js`);
  const { TEAM_AGENT_INSTRUCTIONS } = await import(`${D}/org/team-onboarding/plan.js`);
  const guidance = await sql(`SELECT body_md,pinned,archived,personal_member FROM knowledge_agent_memory
    WHERE owner_agent=$1 AND origin='instruction' AND origin_ref=$1`, [ag?.id]);
  chk("T2 기본 팀 에이전트 — 손발은 지식 읽기 · 요청 관계는 모두와 바깥 사람 · 책임자는 부른 관리자",
    !!ag && JSON.stringify(ag.tools) === JSON.stringify(["knowledge_search", "knowledge_get", "knowledge_grep"])
      && JSON.stringify(ag.requesters) === JSON.stringify([{ kind: "all" }, { kind: "external" }]) && ag.sponsor_member === OWNER && ag.name === "리브"
      && (ag.writes == null || ag.writes.length === 0), ag);
  chk("T2 승인한 지침이 담당의 업무 기억 한 건과 구판에 일치하고 원래 지식 검색 절차를 유지한다",
    !!ag && ag.instructions_md === TEAM_AGENT_INSTRUCTIONS && guidance.length === 1 && guidance[0].pinned && !guidance[0].archived
      && guidance[0].personal_member === "" && guidance[0].body_md === TEAM_AGENT_INSTRUCTIONS
      && TEAM_AGENT_INSTRUCTIONS.includes("knowledge_search") && await agentGuidance(ag) === TEAM_AGENT_INSTRUCTIONS);
  const {agentContextMd}=await import(`${D}/v6/record/session-agent.js`);
  const oneGuidance=md=>md.split(TEAM_AGENT_INSTRUCTIONS).length===2 && md.match(/^## 일하는 방식\r?$/gm)?.length===1;
  chk("T2 일반 대화에 승인 지침과 제목을 한 번만 전달한다",oneGuidance(await agentContextMd(ag.key,OWNER)));
  chk("T2 에이전트는 하나뿐", Number((await one(`SELECT count(*)::int AS n FROM agent`)).n) === 1);
  const def = await one(`SELECT d.source, a.key FROM agent_default d JOIN agent a ON a.id = d.agent_id`);
  chk("★ T2 온보딩이 만든 에이전트가 워크스페이스의 기본 에이전트다(기본 에이전트가 따로 또 생기지 않는다)", def?.key === "team-agent" && def.source === "onboarding", def);
  const cr = await one(`SELECT * FROM change_request WHERE kind = 'agent_change' ORDER BY id DESC LIMIT 1`);
  chk("T2 변경안은 확정됐고 누가 · 어떤 길로 확정했는지 남는다", cr?.status === "applied" && cr.reviewed_by === OWNER && cr.proposed_by === OWNER && /팀 랜딩 온보딩/.test(cr.decision_note ?? ""), cr);
  chk("★ T2 조직 설정 «관리자 세션의 바로 확정» 은 여전히 꺼져 있다", (await recordSessionApplyEnabled()) === false);
  chk("T2 다리는 아직 없다 · 슬랙에 글 0", Number((await one(`SELECT count(*)::int AS n FROM org_slack_bridge`)).n) === 0 && posts().length === 0);

  // ── T2b 좁은 길 ──
  const sessionCtx = { surface: "mcp", member: OWNER, admin: true, agent: null };
  const patchWithMark = await attempt(() => record.call("agent_define", { ...sessionCtx, team_onboarding: true }, { key: "team-agent", tools: ["knowledge_search", "knowledge_save"], reason: "손발 넓히기", apply: true }));
  chk("★ T2b 온보딩 표시가 실려도 기존 에이전트 고치기는 바로 확정되지 않는다", patchWithMark.threw && patchWithMark.code === "human_only", patchWithMark);
  chk("T2b 그 시도로 에이전트의 손발이 바뀌지 않았다", JSON.stringify((await one(`SELECT tools FROM agent WHERE key = 'team-agent'`)).tools) === JSON.stringify(["knowledge_search", "knowledge_get", "knowledge_grep"]));
  const createNoMark = await attempt(() => record.call("agent_define", sessionCtx, { key: "second", name: "둘째", sponsor_member: OWNER, charter_md: "시험", reason: "시험", apply: true }));
  chk("★ T2b 온보딩 표시가 없으면 새 에이전트도 세션에서 바로 확정되지 않는다(종전 그대로)", createNoMark.threw && createNoMark.code === "human_only" && Number((await one(`SELECT count(*)::int AS n FROM agent`)).n) === 1, createNoMark);
  const otherWithMark = await attempt(() => record.call("right_propose", { ...sessionCtx, team_onboarding: true }, { agent: "team-agent", area: "goal", tier: "sole", basis_md: "시험", reason: "시험", apply: true }));
  chk("★ T2b 온보딩 표시가 실려도 다른 종류의 변경(결정권)은 바로 확정되지 않는다", otherWithMark.threw && otherWithMark.code === "human_only", otherWithMark);

  const openOther = await attempt(() => record.call("agent_define", { ...sessionCtx, team_onboarding: true }, { key: "team-agent", requesters: [{ kind: "external" }], reason: "모두를 빼고 바깥만", apply: true }));
  chk("★ T2b 온보딩 표시가 실려도 있던 요청 관계를 빼는 변경은 바로 확정되지 않는다", openOther.threw && openOther.code === "human_only", openOther);

  // ── T3 토큰 둘 받기 ──
  for (const [target, tok, kind] of [["slack_bridge_app", APP_TOK, "slack_bridge_app"], ["slack_bridge_bot", BOT_TOK, "slack_bridge_bot"]]) {
    const out = await capture({ host: "api.slack.com", protocol: "https:", values: [`Token\n${tok}\nCopy`] }).handler({ target }, admin, ctx);
    const row = await one(`SELECT owner, kind, scope_key, updated_by, (secret_enc IS NOT NULL) AS has FROM member_secret WHERE kind = $1`, [kind]);
    chk(`T3 ${target} — 조직 금고의 ${kind}:team 칸으로 · 응답에 값 없음`,
      out.saved === true && out.vault === "org" && out.scope_key === "team" && !JSON.stringify(out).includes(tok)
        && row?.owner === GATEWAY_OWNER && row.scope_key === "team" && row.has === true && row.updated_by === OWNER, { out, row });
  }
  const tokAudit = await sql(`SELECT entity_key, actor, after::text AS after FROM org_content_audit WHERE entity = 'org_team_onboarding' AND entity_key LIKE 'token:%' ORDER BY id`);
  chk("T3 토큰 저장이 감사 기록에 남는다(누가 · 어느 칸) · 값은 없다",
    tokAudit.length === 2 && tokAudit.every((a) => a.actor === OWNER) && !tokAudit.some((a) => a.after.includes(APP_TOK) || a.after.includes(BOT_TOK)), tokAudit);
  const wrong = await attempt(() => capture({ host: "api.slack.com", protocol: "https:", values: [BOT_TOK] }).handler({ target: "slack_bridge_app" }, admin, ctx));
  chk("T3 꼴 검사 — 앱 수준 토큰 칸에 봇 토큰은 받지 않는다", wrong.threw && wrong.status === 404 && !wrong.msg.includes(BOT_TOK), wrong);

  // ── T4 API 키 없음 ──
  const t4 = await run.handler(INPUT, admin, ctx);
  chk("T4 API 키 없음 — 끝난 걸음은 건너뛰고 · 다리 done · 인사 failed", st(t4) === "agent_record:skipped agent:skipped bridge:done greeting:failed" && t4.done === false, t4);
  chk("T4 인사 실패 까닭 = 답할 실행 계정이 없다 · 슬랙에 글 0", /워크스페이스 API 키/.test(t4.steps[3].reason ?? "") && /org_credential_set/.test(t4.steps[3].reason ?? "") && posts().length === 0, t4.steps[3]);
  const br = await bridgeStore.getBridge("team");
  const routes = await agentRoutesOf("team");
  chk("T4 다리 — 소켓 모드 · 에이전트만 · 넘길 앱 없음(빈 글) · 켜짐", !!br && br.transport === "slack_socket" && br.agent_only === true && br.app_id === "" && br.route === "" && br.enabled === true && br.run_as === null, br);
  chk("T4 다리 경로 — 기본 팀 에이전트로 가는 멘션과 DM · 바깥 사람 요청 켬",
    routes.length === 2 && routes.every((r) => r.agent_key === "team-agent" && r.external === true && r.enabled) && routes.map((r) => r.match.on).sort().join() === "dm,mention", routes);
  chk("T4 바깥 사람 경고가 결과에 실린다", (t4.steps[2].warnings ?? []).some((w) => /바깥 사람 요청을 켰습니다/.test(w)), t4.steps[2]);
  chk("T4 인사 자리를 잡지 않았다 · 끝 표시 없음", (await stateMod.readTeamOnboarding()).greeting === null && (await stateMod.readTeamOnboarding()).done_at === null);

  // ── T5 API 키 등록 뒤 ──
  await setMemberSecret(GATEWAY_OWNER, "anthropic_api_key", "", { secret: "sk-ant-pgt-not-real" }, "pgt");
  const t5 = await run.handler({ ...INPUT, examples: ["지난주 배포 회고를 요약해 줘", "환불 정책이 어디 있는지 찾아 줘", "신규 입점사 응대 순서를 알려 줘"] }, admin, ctx);
  chk("T5 인사 done · done:true", st(t5) === "agent_record:skipped agent:skipped bridge:skipped greeting:done" && t5.done === true, t5);
  const p = posts();
  chk("T5 슬랙에 인사 한 번 — 고른 채널 · 봇 토큰 · 자기소개와 세 줄",
    p.length === 1 && p[0].body.channel === CH && p[0].token === BOT_TOK && /^안녕하세요, 오늘부터 함께 일하게 된 AI 팀원 리브예요/.test(p[0].body.text)
      && p[0].body.text.includes("<@U0BOT00001>") && p[0].body.text.split("\n").filter((l) => l.startsWith("• ")).length === 3 && p[0].body.text.includes("• 환불 정책이 어디 있는지 찾아 줘"), p);
  const s5 = await stateMod.readTeamOnboarding();
  chk("T5 끝 표시 — 언제 · 누가 · 인사의 ts", !!s5.done_at && s5.done_by === OWNER && s5.greeting?.ts === "1766026800.000100" && s5.greeting.channel === CH && Object.keys(s5.steps).length === 4, s5);
  const runAudit = await sql(`SELECT actor, source, after::text AS after FROM org_content_audit WHERE entity = 'org_team_onboarding' AND entity_key = '1' ORDER BY id`);
  chk("T5 감사 기록 — 한 일이 있던 호출마다 한 줄(누가 · 무엇을) · 토큰 없음",
    runAudit.length === 3 && runAudit.every((a) => a.actor === OWNER) && /"done_at"/.test(runAudit[2].after) && /org_team_onboarding_run/.test(runAudit[2].after)
      && !runAudit.some((a) => a.after.includes(BOT_TOK) || a.after.includes(APP_TOK)), runAudit);
  const v5 = await view.handler({}, admin, ctx);
  chk("T5 한눈 보기 — 끝남 · 다시 부를 수 없음", v5.on === true && v5.done === true && v5.can_run === false && v5.greeting?.posted === true, v5);

  // ── T6 끝난 뒤 ──
  const t6 = await attempt(() => run.handler(INPUT, admin, ctx));
  chk("T6 끝난 뒤 — 도구 409(already_done) · 슬랙에 글은 여전히 하나", t6.threw && t6.status === 409 && t6.code === "already_done" && posts().length === 1, t6);
  const evalsBefore = evals.length;
  const t6c = await attempt(() => capture({ host: "api.slack.com", protocol: "https:", values: [BOT_TOK] }).handler({ target: "slack_bridge_bot" }, admin, ctx));
  chk("T6 끝난 뒤 — 토큰 받기 409 · 탭을 읽지 않는다", t6c.threw && t6c.status === 409 && evals.length === evalsBefore, t6c);
  flag = false;
  const t6off = await attempt(() => run.handler(INPUT, admin, ctx));
  chk("T6 표시가 꺼지면 끝난 워크스페이스도 403 이 먼저다", t6off.threw && t6off.status === 403 && t6off.code === "team_onboarding_off", t6off);
  flag = true;

  // ── T7 만든 에이전트는 다리에서 온 글을 받는다 ──
  const asked = (actor) => resolvePolicy({ workspaceId: currentWorkspaceId(), conversationId: "t7", runId: `t7-${actor.externalId}`, agentKey: "team-agent", mode: "shared", audience: { scope: "channel", placeKey: "slack:channel:C1", memberId: null, hasExternal: false }, requester: { actor: { system: "slack", kind: "person", ...actor }, trigger: "message", createdBy: null, appId: null } });
  const ext = await asked({ externalId: "U_NEW", memberId: null, standing: "colleague", assurance: "none" }), KNOW = ["knowledge_search", "knowledge_get", "knowledge_grep"];
  chk("T7 같은 슬랙의 가입하지 않은 사람 — 받는다 · 손발은 지식 읽기", ext.ok === true && ext.policy.agent.key === "team-agent" && KNOW.every((t) => ext.policy.tools.includes(t)), ext.ok ? ext.policy.tools : ext);
  const mem = await asked({ externalId: "U_MATE", memberId: MATE, standing: "member", assurance: "matched" });
  chk("T7 구성원의 글 — 받는다", mem.ok === true && mem.policy.agent.key === "team-agent", mem);
  chk("T7 구성원과 같은 슬랙의 승인된 외부 요청에 동일한 팀 지침을 전달한다",
    [mem,ext].every(r => r.ok && oneGuidance(r.policy.instructions)));

  // ── T7b 이미 기본 에이전트가 있던 워크스페이스에서 온보딩(#6666) ──
  await sql(`TRUNCATE agent_default, agent_access_grant, agent_access_request, agent_run_policy, agent_personal_use, state_release, change_request, agent CASCADE`);
  await sql(`DELETE FROM org_slack_bridge`); await sql(`DELETE FROM org_member WHERE kind = 'agent'`);
  await sql(`UPDATE org_runtime_config SET team_onboarding = NULL WHERE id = 1`);
  const { ensureDefaultAgent } = await import(`${D}/v6/record/default-agent.js`);
  await ensureDefaultAgent({ sponsor: OWNER });
  const livBefore = await one(`SELECT * FROM agent WHERE key = 'liv'`);
  const original = await agentGuidance(livBefore);
  const t7b = await run.handler(INPUT, admin, ctx);
  const livAfter = await one(`SELECT * FROM agent WHERE key = 'liv'`);
  chk("T7b 기존 담당의 업무 기억을 온보딩 지침으로 덮어쓰지 않는다", await agentGuidance(livAfter) === original);
  chk("T7b 기본 에이전트가 있던 워크스페이스 — 온보딩이 끝까지 돈다", st(t7b) === "agent_record:done agent:done bridge:done greeting:done" && t7b.agent?.key === "liv", t7b);
  chk("★ T7b 에이전트는 여전히 하나 · 바깥 사람 요청만 더해졌고 손발 · 역할 · 신원은 그대로", Number((await one(`SELECT count(*)::int AS n FROM agent`)).n) === 1
    && JSON.stringify(livAfter.requesters) === JSON.stringify([{ kind: "all" }, { kind: "external" }]) && JSON.stringify(livAfter.tools) === JSON.stringify(livBefore.tools)
    && livAfter.charter_md === livBefore.charter_md && livAfter.member_id === livBefore.member_id && livAfter.sponsor_member === livBefore.sponsor_member, livAfter);
  chk("★ T7b 다리의 경로가 그 기본 에이전트로 간다", (await agentRoutesOf("team")).every((r) => r.agent_key === "liv" && r.external === true) && (await agentRoutesOf("team")).length === 2, await agentRoutesOf("team"));

  // ── T8 진행 기록의 인사 자리(진짜 SQL) ──
  await itemsPool.query(`UPDATE org_runtime_config SET team_onboarding = '{"steps":{"agent":"t"},"agent_key":"team-agent"}'::jsonb WHERE id = 1`);
  const c1 = await stateMod.claimGreeting({ channel: CH, by: OWNER, at: "2026-12-18T03:00:00.000Z" });
  const c2 = await stateMod.claimGreeting({ channel: "C0OTHER001", by: MATE, at: "2026-12-18T03:00:01.000Z" });
  let s8 = await stateMod.readTeamOnboarding();
  chk("T8 인사 자리는 한 번만 잡힌다 — 둘째는 못 잡고 첫 자리가 그대로다", c1 === true && c2 === false && s8.greeting?.channel === CH && s8.greeting.by === OWNER && s8.greeting.ts === null, { c1, c2, s8 });
  await stateMod.patchTeamOnboarding({ bridge_id: "team" });
  await stateMod.markTeamOnboardingStep("bridge", "2026-12-18T03:00:02.000Z");
  s8 = await stateMod.readTeamOnboarding();
  chk("T8 꼭대기 칸 · 걸음을 적어도 잡은 자리와 앞 걸음은 남는다", s8.greeting?.channel === CH && s8.steps.agent === "t" && s8.steps.bridge === "2026-12-18T03:00:02.000Z" && s8.bridge_id === "team" && s8.agent_key === "team-agent", s8);
  await stateMod.setGreetingTs("9.9");
  chk("T8 올라간 인사의 ts 가 자리에 적힌다", (await stateMod.readTeamOnboarding()).greeting?.ts === "9.9");
  await stateMod.releaseGreeting();
  const c3 = await stateMod.claimGreeting({ channel: "C0OTHER001", by: MATE, at: "2026-12-18T03:00:03.000Z" });
  s8 = await stateMod.readTeamOnboarding();
  chk("T8 자리를 놓으면 다시 잡힌다 · 다른 칸은 그대로", c3 === true && s8.greeting?.channel === "C0OTHER001" && s8.steps.bridge != null && s8.bridge_id === "team", s8);
} catch (e) {
  fail++;
  console.error("FAIL 예외 —", e?.stack || e);
} finally {
  setTeamOnboardingFlagForTest(null);
  setSlackApiForTest(null);
  try { stopAllBridges(); } catch { /* 떠 있는 다리가 없다 */ }
  await new Promise((r) => slack.close(() => r()));
  await itemsPool.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
