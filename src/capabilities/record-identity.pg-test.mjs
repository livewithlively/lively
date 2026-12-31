// 에이전트 기록(#5827)의 호출 신원 — «어느 표면에서 · 어느 에이전트로» 판정이 실제 표(토큰 · 붙은 앱 · 작업) 위에서 맞는가. 실제 Postgres 필요.
//  CI 의 services:postgres 잡에서(run-tests --pg 가 자동 수집), 또는 로컬에서 수동 실행:
//    npm run build && ITEMS_DATABASE_URL=... node src/capabilities/record-identity.pg-test.mjs
//
//  왜 이 계층인가: 판정이 토큰 행의 이름표 · 세션에 붙은 앱의 행 · 작업 행의 토큰 지문을 읽는다. 목으로는 «지문 앞자리로 찾은 토큰이 사람의 로그인 토큰인가» 를 볼 수 없다.
//
//  사양 엣지 표(행마다 단언)
//   사람의 화면인가(isHumanSurface)
//    H1 웹 로그인(쿠키) 세션의 REST → 사람
//    H2 MCP 는 어떤 자격이어도 사람이 아니다
//    H3 토큰 + 화면 표식 없음 → 아니다(스크립트 · AI 가 REST 를 직접 부른 꼴)
//    H4 화면 표식 + 사람이 자기 컴퓨터를 연결해 받은 로그인 토큰(device-cli) → 사람(데스크톱 앱)
//    H5 화면 표식 + 세션 토큰(session-mcp:…) → 아니다(AI 가 쥐는 자격)
//    H6 화면 표식 + 로그인 토큰이어도 앱 · OAuth · 도구 상한 · 앱 서버 자격이면 아니다
//    H7 남의 로그인 토큰 지문을 실은 주체 → 아니다
//    H8 회수된 로그인 토큰 → 아니다
//   에이전트(recordCtxOf)
//    A1 앱 토큰 → 그 앱에 묶인 에이전트 · 작업 토큰이면 작업 번호
//    A2 에이전트가 묶이지 않은 앱의 토큰 → 에이전트 없음
//    A3 세션에 «이 구성원이» 붙인 앱 → 그 에이전트 · 남이 붙인 앱 · 뗀 앱 · 들어갈 수 없는 세션 → 없음(세션 좌표도 버린다)
//    A4 사람의 화면에서는 세션 머리글이 있어도 에이전트로 부르지 않는다
//    A5 물러난 에이전트는 잡히지 않는다
//   능력을 거쳐(REST 어댑터가 부르는 꼴 그대로)
//    E1 세션의 AI(구성원 토큰 · MCP)가 변경안을 승인하려 한다 → 403 human_only · 변경안은 그대로 대기
//    E2 같은 구성원이 화면(쿠키 세션)에서 승인 → 반영
//    E3 데스크톱 앱(로그인 토큰 + 화면 표식)에서 승인 → 반영
//    E4 같은 로그인 토큰이라도 화면 표식이 없으면(스크립트) → 403
//    E5 REST 입력 — 경로의 번호는 수로 읽히고, 정의에 없는 이름은 400
//    E7 웍스 공통 원칙은 관리자의 화면과 바로 확정을 켠 관리자의 세션에서만 내린다 · 관리자가 아닌 사람과 앱은 못 내린다
import pg from "pg";
import { oldRecords } from "../v6/record/testdata/old-records.mjs";
import { createHash } from "node:crypto";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_record_identity_5827";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
process.env.ITEMS_DATABASE_URL = dsnFor(DB);

const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
const { upsertMember } = await import(`${D}/org/store/members.js`);
const { mintToken, revokeToken } = await import(`${D}/org/store/tokens.js`);
const { isHumanSurface, recordCtxOf } = await import(`${D}/capabilities/record-identity.js`);
const { recordCapabilities } = await import(`${D}/capabilities/record.js`);
const { call } = await import(`${D}/v6/record/index.js`);
const { setAgentRecordEnabled } = await import(`${D}/v6/record/enabled.js`);
await setAgentRecordEnabled(true, "pgt", "pgt");   // 에이전트 기록은 워크스페이스마다 켠다(기본 꺼짐). 능력의 핸들러를 곧장 부르는 확인이 있어 켜 둔다 — 꺼진 쪽은 record-switch.pg-test.mjs.

let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : JSON.stringify(why)}`); } };
const prefixOf = (token) => createHash("sha256").update(token).digest("hex").slice(0, 12);
const attempt = async (fn) => { try { return { out: await fn() }; } catch (e) { return { threw: true, status: e?.status, code: e?.code ?? e?.body?.code, msg: String(e?.message ?? e) }; } };

const OWNER = "rid-owner", GROWTH = "rid-growth", OTHER = "rid-other";
const WEB = { source: "web", client: "web-ui" };

try {
  await upsertMember({ id: OWNER, display_name: "책임자", state: "active", scopes: ["items", "context", "memory", "admin"] }, "pgt");
  await upsertMember({ id: GROWTH, display_name: "그로스", state: "active", scopes: ["items", "context", "memory"] }, "pgt");
  await upsertMember({ id: OTHER, display_name: "다른 사람", state: "active", scopes: ["items", "context", "memory"] }, "pgt");
  const mint = async (member, label) => (await mintToken({ userId: member, memberId: member, scopes: ["items", "context", "memory"], label }, "pgt")).token;
  const login = await mint(GROWTH, "device-cli");
  const sessionTok = await mint(GROWTH, "session-mcp:box-rid-1");
  const otherLogin = await mint(OTHER, "device-cli");
  const revoked = await mint(GROWTH, "device-cli");
  await revokeToken(createHash("sha256").update(revoked).digest("hex"), "pgt", "pgt");

  const cookie = (member, scopes = ["items", "context", "memory"]) => ({ userId: member, email: "", scopes, projects: ["*"], tokenSource: "session" });
  const dbUser = (member, token, extra = {}) => ({ userId: member, email: "", scopes: ["items", "context", "memory"], projects: ["*"], tokenSource: "db", tokenHashPrefix: prefixOf(token), ...extra });

  // ── 사람의 화면인가 ──
  chk("H1 웹 로그인(쿠키) 세션의 REST 는 사람의 화면이다", await isHumanSurface(cookie(GROWTH), { source: "web" }) === true);
  chk("H2 MCP 는 쿠키 세션 꼴의 주체여도 사람의 화면이 아니다", await isHumanSurface(cookie(GROWTH), { source: "mcp" }) === false);
  chk("H3 로그인 토큰이어도 화면 표식이 없으면 사람의 화면이 아니다", await isHumanSurface(dbUser(GROWTH, login), { source: "web" }) === false);
  chk("H4 화면 표식 + 자기 컴퓨터의 로그인 토큰(device-cli)은 사람의 화면이다(데스크톱 앱)", await isHumanSurface(dbUser(GROWTH, login), WEB) === true);
  //  매니지드의 데스크톱 앱은 관제의 클라우드 로그인 토큰(이름표 «라이블리 데스크톱»)을 쓴다 — 2026-12-01 데스크톱 앱에서 누른 판정이 거절된 실측.
  const cloudLogin = await mint(GROWTH, "라이블리 데스크톱");
  chk("H4b 화면 표식 + 매니지드 데스크톱 앱의 로그인 토큰(«라이블리 데스크톱»)도 사람의 화면이다 · 표식이 없으면 아니다",
    await isHumanSurface(dbUser(GROWTH, cloudLogin), WEB) === true && await isHumanSurface(dbUser(GROWTH, cloudLogin), { source: "web" }) === false);
  const look = await mint(GROWTH, "라이블리 데스크톱 ");
  chk("H4b 이름표가 비슷하기만 한 토큰(끝에 빈칸)은 사람의 화면이 아니다", await isHumanSurface(dbUser(GROWTH, look), WEB) === false);
  chk("H5 화면 표식이 있어도 세션 토큰(session-mcp:…)은 사람의 화면이 아니다", await isHumanSurface(dbUser(GROWTH, sessionTok), WEB) === false);
  const h6 = [];
  for (const extra of [{ appId: "some-app" }, { oauthClientId: "c1" }, { toolCeiling: ["agent_brief"] }, { appServer: true }, { appAddress: "pub" }]) h6.push(await isHumanSurface(dbUser(GROWTH, login, extra), WEB));
  chk("H6 로그인 토큰 + 화면 표식이어도 앱 · OAuth · 도구 상한 · 앱 서버 · 앱 주소 자격은 사람의 화면이 아니다", h6.every((x) => x === false), h6);
  const indirect=[
    [{appCallId:1}], [{appJobId:1}], [{entrustedBy:OWNER}],
    [{sessionCredential:{workspaceId:"indirect",sessionId:"box-rid-mine",purpose:"mcp"}}],
    [{},{source:"app-server"}], [{},{nested:true}], [{},{batch:true}],
  ];
  let approved=0;
  for (const [extra,ctx] of indirect) {
    if (await isHumanSurface(dbUser(GROWTH,login,extra),{...WEB,...ctx})) approved++;
    if (await isHumanSurface({...cookie(GROWTH),...extra},{...WEB,...ctx})) approved++;
  }
  chk("H6a 앱의 대리 호출·작업·대화 자격과 일괄·안쪽 실행은 사람의 화면에서 승인한 요청이 아니다",approved===0,approved);
  chk("H7 남의 로그인 토큰 지문을 실은 주체는 사람의 화면이 아니다", await isHumanSurface(dbUser(GROWTH, otherLogin), WEB) === false);
  chk("H8 회수된 로그인 토큰은 사람의 화면이 아니다", await isHumanSurface(dbUser(GROWTH, revoked), WEB) === false);

  // ── 에이전트 ──
  const admin = { surface: "web", member: OWNER, admin: true };
  //  #5827 1단계 — «돌리는 앱» 입력은 없어졌고, 새 에이전트는 자기 구성원(신원)을 갖는다. 아래 A1~A8 은 앱 · 세션으로 에이전트를 고르는 옛 갈래를 잰다 —
  //   그 갈래는 구성원이 이어지지 않은 에이전트(1단계 전의 자료)만 고른다. 그래서 만든 뒤 앱을 잇고 구성원 연결을 걷어 옛 자료로 심는다.
  //   요청 목록이 없던 옛 행의 담당 앱은 부팅의 이전 절차가 요청 목록으로 옮긴다(#6933 — 신원 판정은 그 목록과 구성원만 본다).
  const { migrateAgentRequesters } = await import(`${D}/v6/schema/record.js`);
  const legacy = async (keys, app) => { await itemsPool.query(`UPDATE agent SET app_id = $2, member_id = NULL, requesters = NULL WHERE key = ANY($1::text[])`, [keys, app]); await migrateAgentRequesters(itemsPool); };
  await call("agent_define", admin, { key: "rid-conv", name: "전환 담당", sponsor_member: GROWTH, charter_md: "유료 전환을 책임진다", reason: "시험", apply: true });
  await call("agent_define", admin, { key: "rid-old", name: "물러난 담당", sponsor_member: GROWTH, charter_md: "시험", reason: "시험", apply: true });
  await call("agent_define", admin, { key: "rid-old", stage: "retired", reason: "물러남", apply: true });
  await legacy(["rid-conv"], "rid-app-conv"); await legacy(["rid-old"], "rid-app-old");
  //  #5827 한 앱이 에이전트 여럿을 돌린다(대표 결정 2026-12-01) — 같은 앱에 둘째 에이전트를 묶어도 된다. 누구의 실행인지는 실행에 박힌 에이전트가 가른다(아래 A6~A8).
  const multiA = await attempt(() => call("agent_define", admin, { key: "rid-multi-a", name: "여럿 가", sponsor_member: GROWTH, charter_md: "시험", reason: "시험", apply: true }));
  const multiB = await attempt(() => call("agent_define", admin, { key: "rid-multi-b", name: "여럿 나", sponsor_member: GROWTH, charter_md: "시험", reason: "시험", apply: true }));
  await legacy(["rid-multi-a", "rid-multi-b"], "rid-app-multi");
  chk("S8 한 앱에 에이전트 둘을 묶는다 — 둘 다 만들어진다(종전 «에이전트 하나에 앱 하나» 409 가 없다)", !multiA.threw && !multiB.threw && multiA.out.status === "applied" && multiB.out.status === "applied", [multiA, multiB]);

  const allow = { sessionAllowed: async () => true }, deny = { sessionAllowed: async () => false };
  const jobTok = await mint(GROWTH, "app:rid-app-conv");
  const jobHash = createHash("sha256").update(jobTok).digest("hex");
  const job = (await itemsPool.query(
    `INSERT INTO org_agent_job(requester, cwd, prompt, timeout_sec, status, app_id, mcp_token_hash) VALUES ($1, '/tmp', '시험', 600, 'running', 'rid-app-conv', $2) RETURNING id`, [GROWTH, jobHash])).rows[0];
  const a1 = await attempt(() => recordCtxOf(dbUser(GROWTH, jobTok, { appId: "rid-app-conv", toolCeiling: ["agent_brief"] }), { source: "mcp" }, {}, deny));
  chk("A1 담당이 없는 앱 작업은 묶인 에이전트가 하나여도 그 신원으로 쓰지 못한다", a1.threw && a1.code === "forbidden" && !!job.id, a1);
  const a2 = await recordCtxOf(dbUser(GROWTH, login, { appId: "rid-app-none" }), { source: "mcp" }, {}, deny);
  chk("A2 에이전트가 묶이지 않은 앱의 토큰 → 에이전트 없음", a2.agent === null && a2.agent_job_id === null, a2);

  const attach = (session, app, member) => itemsPool.query(`INSERT INTO org_session_app(session_id, app_id, member_id, attached_at) VALUES ($1, $2, $3, now())`, [session, app, member]);
  await attach("box-rid-mine", "rid-app-conv", GROWTH);
  await attach("box-rid-theirs", "rid-app-conv", OTHER);
  await attach("box-rid-off", "rid-app-conv", GROWTH);
  await itemsPool.query(`UPDATE org_session_app SET detached_at = now() WHERE session_id = 'box-rid-off'`);
  await attach("box-rid-old", "rid-app-old", GROWTH);
  const mcp = (session) => ({ source: "mcp", session });
  const a3a = await recordCtxOf(dbUser(GROWTH, sessionTok), mcp("box-rid-mine"), {}, allow);
  const a3b = await recordCtxOf(dbUser(GROWTH, sessionTok), mcp("box-rid-theirs"), {}, allow);
  const a3c = await recordCtxOf(dbUser(GROWTH, sessionTok), mcp("box-rid-off"), {}, allow);
  const a3d = await recordCtxOf(dbUser(GROWTH, sessionTok), mcp("box-rid-mine"), {}, deny);
  chk("A3 세션에 붙인 앱으로 기록 신원을 고르지 않는다", a3a.agent === a3b.agent && a3a.agent !== "rid-conv" && a3a.session_id === "box-rid-mine", a3a);
  chk("A3 남이 붙인 앱은 신원에 영향을 주지 않는다", a3b.agent === a3c.agent && a3b.agent !== "rid-conv", a3b);
  chk("A3 뗀 앱은 신원에 영향을 주지 않는다", a3c.agent === a3a.agent && a3c.agent !== "rid-conv", a3c);
  chk("A3 들어갈 수 없는 세션 → 에이전트도 세션 좌표도 없다", a3d.agent === null && a3d.session_id === null, a3d);
  const { currentWorkspaceId } = await import(`${D}/agent-runtime/ports.js`);
  const bound = (workspaceId=currentWorkspaceId()) => dbUser(GROWTH, sessionTok, {
    sessionCredential: {workspaceId,sessionId:"box-rid-mine",purpose:"mcp"},
  });
  const here = await recordCtxOf(bound(), mcp("box-rid-mine"), {}, allow);
  const crossed = await attempt(() => recordCtxOf(bound(), mcp("box-rid-theirs"), {}, allow));
  const otherWs = await attempt(() => recordCtxOf(bound("other-rid"), mcp("box-rid-mine"), {}, allow));
  chk("A3a 세션 자격으로 원래 대화의 담당만 사용한다", here.session_id==="box-rid-mine" && here.agent===a3a.agent);
  chk("A3b 두 대화에 모두 참여해도 다른 대화나 다른 웍스의 자격으로 기록할 수 없다",
    crossed.code==="forbidden" && otherWs.code==="forbidden");
  const { dutyAsker } = await import(`${D}/v6/record/self-duty.js`);
  const hook=bound();
  hook.sessionCredential.purpose="hook";
  const hooked=await recordCtxOf(hook,mcp("box-rid-mine"),{},allow);
  chk("A3e 같은 대화의 훅에서 담당 안내를 읽어도 예약 요청자 본인으로 승인하지 않는다",
    hooked.agent===here.agent && hooked.asker===null && dutyAsker(hooked)===null);
  const imposters=[];
  const indirectActors=[...indirect, [{appAddress:"pub"}], [{appServer:true}], [{oauthClientId:"client"}],
    [{tokenSource:"surface"}], [{toolCeiling:["agent_duties"]}]];
  for(const [n,[extra,ctx]] of indirectActors.entries()){
    const request=await attempt(()=>recordCtxOf(dbUser(GROWTH,login,extra),{...mcp("box-rid-mine"),...ctx}, {}, allow));
    if(request.out && (request.out.asker || request.out.steered_by || dutyAsker(request.out))) imposters.push(n);
  }
  chk("A3c 대리 호출·작업 자격은 대화 상대가 예약 계정 지정을 부탁한 것으로 보지 않는다",imposters.length===0,imposters);
  chk("A3d 직접 연 대화와 화면만 예약 요청자 본인을 확인한다",dutyAsker(here)===GROWTH
    && dutyAsker(await recordCtxOf(cookie(GROWTH),WEB,{},deny))===GROWTH);
  const a4 = await recordCtxOf(cookie(GROWTH), { source: "web", session: "box-rid-mine" }, {}, allow);
  chk("A4 사람의 화면에서는 세션 머리글이 있어도 에이전트로 부르지 않는다", a4.surface === "web" && a4.agent === null, a4);
  const a5 = await recordCtxOf(dbUser(GROWTH, sessionTok), mcp("box-rid-old"), {}, allow);
  chk("A5 물러난 에이전트는 잡히지 않는다", a5.agent === a3a.agent && a5.agent !== "rid-old", a5);

  // ── #5827 한 앱 · 여러 에이전트 — 실행에 박힌 에이전트(org_agent_job.record_agent)가 신원이다 ──
  const multiJob = async (recordAgent) => {
    const tok = await mint(GROWTH, "app:rid-app-multi");
    const hash = createHash("sha256").update(tok).digest("hex");
    const row = (await itemsPool.query(
      `INSERT INTO org_agent_job(requester, cwd, prompt, timeout_sec, status, app_id, mcp_token_hash, record_agent) VALUES ($1, '/tmp', '시험', 600, 'running', 'rid-app-multi', $2, $3) RETURNING id`,
      [GROWTH, hash, recordAgent])).rows[0];
    return { tok, id: Number(row.id) };
  };
  const mu = (tok) => dbUser(GROWTH, tok, { appId: "rid-app-multi", toolCeiling: ["agent_brief"] });
  const j0 = await multiJob(null);
  const a6 = await attempt(() => recordCtxOf(mu(j0.tok), { source: "mcp" }, {}, deny));
  const a6b = await attempt(() => recordCtxOf(mu(j0.tok), { source: "mcp" }, { askedAgent: "rid-multi-b" }, deny));
  chk("A6 에이전트가 박히지 않은 앱 토큰 · 앱에 에이전트 둘 → 입력(agent)으로 골라도 에이전트로 적지 못한다(forbidden — 결정권이 큰 다른 에이전트로 적는 길을 막는다)",
    a6.threw && a6.code === "forbidden" && /담당/.test(a6.msg) && a6b.threw && a6b.code === "forbidden", [a6, a6b]);
  const ja = await multiJob("rid-multi-a");
  const a7 = await recordCtxOf(mu(ja.tok), { source: "mcp" }, {}, deny);
  chk("A7 실행에 박힌 에이전트가 신원이다 — 입력이 없어도 · 작업 번호도 실린다", a7.agent === "rid-multi-a" && a7.agent_job_id === ja.id, a7);
  const a7b = await attempt(() => recordCtxOf(mu(ja.tok), { source: "mcp" }, { askedAgent: "rid-multi-b" }, deny));
  chk("A7 박힌 실행이 같은 앱의 다른 에이전트로 적으려 하면 거절(invalid) — 입력으로 신원을 바꾸지 못한다", a7b.threw && a7b.code === "invalid" && /rid-multi-a/.test(a7b.msg), a7b);
  const a7c = await recordCtxOf(mu(ja.tok), { source: "mcp" }, { askedAgent: "rid-multi-a" }, deny);
  chk("A7 같은 에이전트를 입력으로 주면 그대로 받는다", a7c.agent === "rid-multi-a", a7c);
  const jx = await multiJob("rid-conv");
  const a8 = await attempt(() => recordCtxOf(mu(jx.tok), { source: "mcp" }, {}, deny));
  chk("A8 박힌 에이전트가 그 앱의 요청을 받지 않는다 → 거절(forbidden) — 에이전트 없이 적지 않는다", a8.threw && a8.code === "forbidden" && /rid-conv/.test(a8.msg), a8);
  //  #6933 — 예전 담당 앱(agent.app_id)이 아니라 구성원 신원과 요청 목록으로 판정한다.
  const of = async (key) => (await itemsPool.query(`SELECT member_id, app_id FROM agent WHERE key = $1`, [key])).rows[0];
  const linked = await of("rid-multi-a"), unread = await of("rid-multi-b");
  chk("A9 구성원이 없던 옛 에이전트는 그 작업이 처음 기록할 때 구성원 신원을 갖는다 · 예전 값은 지우지 않는다", !!linked.member_id && linked.app_id === "rid-app-multi" && unread.member_id === null, [linked, unread]);
  await call("agent_define", admin, { key: "rid-new", name: "새 담당", sponsor_member: GROWTH, charter_md: "시험", reason: "시험", apply: true, stage: "working" });
  const receives = (reqs) => itemsPool.query(`UPDATE agent SET requesters = $1::jsonb WHERE key = 'rid-new'`, [JSON.stringify(reqs)]);   // 앱은 여기 설치하지 않아 정의 도구로는 고르지 못한다
  await receives([{ kind: "app", id: "rid-app-multi" }]);
  const jn = await multiJob("rid-new"), ask = () => attempt(() => recordCtxOf(mu(jn.tok), { source: "mcp" }, {}, deny));
  const fresh = await ask();
  chk("A10 예전 담당 앱이 없는 새 에이전트도 앱의 요청을 받기로 했으면 그 작업의 신원이다", fresh.out?.agent === "rid-new" && (await of("rid-new")).app_id === null, fresh);
  await call("agent_define", admin, { key: "rid-new", stage: "paused", reason: "멈춤", apply: true });
  const halted = await ask();
  await call("agent_define", admin, { key: "rid-new", stage: "working", reason: "다시 일함", apply: true });
  await receives([{ kind: "all" }]);
  await itemsPool.query(`UPDATE agent SET app_id = 'rid-app-multi' WHERE key = 'rid-new'`);
  const cut = await ask();
  chk("A11 멈춘 에이전트와 그 앱의 요청을 더 받지 않는 에이전트로는 적지 못한다 — 예전 담당 앱 값이 남아 있어도 같다", halted.code === "forbidden" && cut.code === "forbidden", [halted, cut]);

  // ── 능력을 거쳐 ──
  const cap = (name) => recordCapabilities.find((c) => c.name === name);
  //  세션에서 낸 믿음의 후보 — 새로 내는 도구는 없어졌고, 옛 판에서 낸 것이 판정을 기다린다.
  const proposed = await oldRecords((text, params) => itemsPool.query(text, params)).belief(await recordCtxOf(dbUser(GROWTH, sessionTok), { source: "mcp" }, {}, deny),
    { slot: { question: "가격을 올리면 전환이 떨어지나", kind: "causal" }, claim: "10% 인상까지는 전환이 유지된다", confidence: 0.5, origin: "agent_inference", reason: "시험",
      evidence: [{ kind: "rationale", stance: "support", body: "지난 분기 인상 때 전환이 유지됐다" }] });
  const waits = await cap("change_get").handler({ id: proposed.change_request_id }, dbUser(GROWTH, sessionTok), { source: "mcp" });
  chk("세션에서 낸 믿음의 후보는 변경안으로 대기하고 관리자가 판정한다", waits.status === "proposed" && waits.judge === "role:admin" && waits.proposed_by === GROWTH, waits);
  const crId = proposed.change_request_id;
  const statusOf = async () => (await itemsPool.query(`SELECT status FROM change_request WHERE id=$1`, [crId])).rows[0].status;
  //  판정 주체는 관리자(에이전트와 무관한 변경안) — 관리자 권한을 가진 구성원으로 본다.
  await upsertMember({ id: GROWTH, display_name: "그로스", state: "active", scopes: ["items", "context", "memory", "admin"] }, "pgt");
  const adminScopes = ["items", "context", "memory", "admin"];
  const e1 = await attempt(() => cap("change_review").handler({ id: crId, action: "approve" }, { ...dbUser(GROWTH, sessionTok), scopes: adminScopes }, { source: "mcp" }));
  chk("E1 세션의 AI 가 구성원의 토큰으로 변경안을 승인하려 한다 → 403 human_only · 변경안은 그대로 대기", e1.threw && e1.status === 403 && e1.code === "human_only" && await statusOf() === "proposed", e1);
  const e4 = await attempt(() => cap("change_review").handler({ id: crId, action: "approve" }, { ...dbUser(GROWTH, login), scopes: adminScopes }, { source: "web" }));
  chk("E4 로그인 토큰이라도 화면 표식이 없는 REST(스크립트)는 승인하지 못한다 → 403", e4.threw && e4.status === 403 && await statusOf() === "proposed", e4);
  const e3 = await attempt(() => cap("change_review").handler({ id: crId, action: "approve", note: "데스크톱 앱에서 승인" }, { ...dbUser(GROWTH, login), scopes: adminScopes }, WEB));
  chk("E3 데스크톱 앱(로그인 토큰 + 화면 표식)에서 승인 → 반영", !e3.threw && e3.out.status === "applied" && await statusOf() === "applied", e3);
  const p2 = await cap("question_raise").handler({ question: "연간 결제 할인율은 누가 정하나요?", ask_whom: GROWTH }, dbUser(GROWTH, sessionTok), { source: "mcp" });
  const e2 = await attempt(() => cap("question_answer").handler({ id: p2.question_id, claim: "영업 책임자가 정한다", confidence: 0.9 }, cookie(GROWTH, adminScopes), { source: "web" }));
  chk("E2 화면(쿠키 세션)에서 질문에 답한다 → 옛 화면이 보낸 답도 질문에 남는다", !e2.threw && e2.out.status === "answered"
    && (await itemsPool.query(`SELECT answer_md, answered_by FROM open_question WHERE id=$1`, [p2.question_id])).rows[0]?.answer_md === "영업 책임자가 정한다", e2);
  const e2b = await attempt(() => cap("question_answer").handler({ id: p2.question_id, answer: "다시" }, dbUser(GROWTH, sessionTok), { source: "mcp" }));
  chk("E2 세션에서는 질문에 답하지 못한다(사람이 화면에서만) → 403", e2b.threw && e2b.status === 403, e2b);

  const parse = cap("change_review").expose.rest[0].parse;
  const parsed = parse({ params: { id: String(crId) }, body: { action: "approve", note: "n" }, query: {} });
  chk("E5 REST 입력 — 경로의 번호는 수로 읽힌다", parsed.id === crId && parsed.action === "approve", parsed);
  const e5 = await attempt(async () => parse({ params: { id: String(crId) }, body: { action: "approve", hold: true }, query: {} }));
  chk("E5 REST 입력 — 정의에 없는 이름은 400 이고 문구가 그 이름과 받는 입력을 말한다", e5.threw && e5.status === 400 && /hold/.test(e5.msg) && /action/.test(e5.msg), e5);
  const getParse = cap("decision_list").expose.rest[0].parse;
  const gp = getParse({ params: {}, query: { goal_id: "7", limit: "5", q: "가격" }, body: {} });
  chk("E5 REST 입력 — GET 의 수 입력은 글자에서 수로 읽힌다", gp.goal_id === 7 && gp.limit === 5 && gp.q === "가격", gp);

  // 조직이 관리자의 대화에서 바로 확정을 켰어도 관리자와 같은 이름으로 동작하는 앱에 그 권한을 주지 않는다.
  const {setRecordSessionApply}=await import(`${D}/v6/record/enabled.js`);
  //  웍스 공통 원칙을 내리는 도구도 같은 규칙이다 — 화면의 관리자, 또는 바로 확정을 켠 관리자의 세션만 내린다.
  const shared=(await itemsPool.query(`INSERT INTO principle(statement,rationale_md,status,valid_from,created_by) VALUES
    ('공통 하나','시험','active',now(),$1),('공통 둘','시험','active',now(),$1) RETURNING id`,[OWNER])).rows.map(row=>Number(row.id));
  const retire=(id,user,ctx)=>attempt(()=>cap("principle_retire").handler({id,note:"지금은 쓰지 않는다"},user,ctx)), session={...dbUser(GROWTH,sessionTok),scopes:adminScopes};
  const early=await retire(shared[0],session,{source:"mcp"}), member=await retire(shared[0],cookie(OTHER),{source:"web"}), screen=await retire(shared[0],cookie(GROWTH,adminScopes),{source:"web"});
  await setRecordSessionApply(true,GROWTH,"pgt");
  const proxied=await retire(shared[1],{...session,appServer:true},{source:"mcp"}), direct=await retire(shared[1],session,{source:"mcp"});
  const after=(await itemsPool.query(`SELECT status,statement FROM principle WHERE id=ANY($1) ORDER BY id`,[shared])).rows;
  chk("E7 웍스 공통 원칙은 관리자가 화면에서 내린다 · 관리자가 아니면 거절 · 관리자의 세션은 바로 확정을 켠 뒤에만 내린다 · 앱이 대신 부르면 거절 · 글은 남는다",
    early.code==="human_only" && member.threw && member.status===403 && screen.out?.status==="applied" && proxied.threw && proxied.status===403 && direct.out?.status==="applied"
      && after.every(row=>row.status==="retired") && after[0]?.statement==="공통 하나",{early,member,screen,proxied,direct,after});
  const createAsAdmin=(key,extra={})=>attempt(()=>cap("agent_define").handler({
    key,name:"승인 검사",sponsor_member:GROWTH,charter_md:"본인 요청만 확인합니다.",reason:"승인 경로 시험",apply:true,
  },{...dbUser(GROWTH,sessionTok),scopes:adminScopes,...extra},{source:"mcp"}));
  const directApproval=await createAsAdmin("rid-direct");
  chk("E6 바로 확정을 켜면 관리자가 자기 대화에서 직접 낸 변경은 승인된다",
    directApproval.out?.status==="applied" && directApproval.out?.confirmed_via==="session",directApproval.status);
  const rejected=[];
  for(const [n,identity] of [{appServer:true},{entrustedBy:OWNER},{oauthClientId:"other"},{sessionCredential:hook.sessionCredential}].entries()){
    const request=await createAsAdmin("rid-indirect-"+n,identity);
    if(request.status!==403) rejected.push(n);
  }
  chk("E6 관리자 명의의 앱·대리·외부·훅 요청은 바로 확정되지 않고 담당을 만들지 않는다",
    !rejected.length && !(await itemsPool.query("SELECT 1 FROM agent WHERE key LIKE 'rid-indirect-%'")).rowCount,rejected);
  await setRecordSessionApply(false,GROWTH,"pgt");
} catch (e) {
  fail++;
  console.error("FAIL 예외 —", e?.stack || e);
} finally {
  await itemsPool.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
