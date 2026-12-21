// 실행 정책 · 권한 요청 · 부를 때의 검사(#6666) — 실제 Postgres 필요(run-tests --pg 가 자동 수집).
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/access-policy.pg-test.mjs
//  매니지드와 같은 조건 — 비특권 앱 역할 · 강제 행 보안 · 워크스페이스 둘 — 에서 진짜 토큰 검증기 · 진짜 REST 와 /mcp 로 부른다. 공통 예시(agent-runtime/examples)의
//   W1 · W2 · U1 · U2 · D1 · T1 을 그대로 쓰고, W2 에는 같은 바깥 번호와 같은 이름의 자료를 둔다.
//  이게 틀리면: 채널에 함께 있는 사람이 남의 비공개 자료를 에이전트를 통해 읽거나, 에이전트가 자기 요청을 스스로 허락하거나, 거둔 허용으로 계속 읽거나,
//   개인 자료로 만든 답이 채널에 올라가거나, 관리자와 이야기한다는 이유로 에이전트가 관리자 권한을 갖는다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   B1 두 워크스페이스에서 섞어 동시에 불러도 기본 에이전트가 워크스페이스마다 하나
//   P1 따로 고르지 않은 채널 요청 → 기본 에이전트 · 에이전트 신원 · 답은 그 자리 · 같은 설정이면 같은 판   P2 고른 에이전트 · 없는 것 · 멈춘 것
//   P7 본인 권한으로 도는 1:1 — 여럿이 보는 곳에 적는 도구(에이전트의 기록 · 바깥 채널)가 없다 · 손발에 있어도 · 관리자에게 청해도 열리지 않는다
//   P3 1:1 대화 — 동의 없음(에이전트 신원) · 동의함(그 사람 신원) · 이메일만 맞음(개인으로 못 부름) · 여럿이 보는 자리를 개인이라 주장(거절)
//   P4 남의 워크스페이스 · 남의 실행 번호 · 대화가 다름 · 닫힌 실행 · 꺼진 워크스페이스 → 돌지 않는다
//   P5 맡길 수 있는 사람 — 관계 밖 · 떠난 사람 · 가입 전 동료 · 다른 조직 · 부를 수 없는 앱 · 만든 사람이 떠난 정기 업무
//   P6 책임자 · 요청자의 권한을 물려받지 않는다 — 관리자인 책임자만 보는 자료를 에이전트가 못 본다
//   A1 공통 예시 — U1 이 T1 에서 문서 하나를 빌려준다: U1 의 다음 실행은 읽고, U2 · D1 · W2 · 다른 스레드는 못 읽는다(REST 와 MCP 둘 다)
//   A2 거둔 직후의 다음 호출은 거절 · 만료 뒤 거절 · «이번만» 은 그 실행이 끝나면 끝
//   A3 판정할 수 없는 사람 — U2 · 관리자 · 이메일만 맞은 U1 · 봇 · 에이전트 자신 → not_allowed(상태도 말하지 않는다)
//   A4 한 번만 — 동시에 눌러도 허용 하나 · 뒤의 답은 already · 거절한 뒤 같은 요청은 묻지 않는다 · 다른 대화에서는 물을 수 있다
//   A5 겹친 요청은 하나로 · 한 번에 셋까지   A6 없는 자료와 못 보는 자료의 답이 같다   A7 긴급 열람으로 연 자료는 빌리지 못한다
//   A8 손발 — 책임자가 이번만/계속 · 책임자가 바뀌면 앞 책임자의 답은 받지 않는다 · 계속 허용은 변경안으로 남고 다른 설정은 그대로
//   A9 바깥 쓰기 — 관리자만 · 그 자리에만   A10 본인만 보는 답 — 채널에서 읽으면 답이 그 사람에게만 · 공용 기록에 못 씀 · 공개를 허용하면 넓어진다
//   A11 청하는 이유로 새지 않는다 — 개인 자료를 읽은 실행 · 본인 권한으로 도는 실행 · 1:1 의 실행이 남에게 묻는 이유는 싣지 않는다(본인에게 묻는 이유 · 여느 채널 실행의 이유는 그대로)
//   A12 같은 메신저 계정이 다른 구성원에게 다시 이어지거나 본인 확인이 풀리면 앞 사람의 허용을 쓰지 못한다
//   A13 빌려준 것은 그 자료 하나 — 응답에 이웃 자료의 이름이 딸려 오지 않는다(본인이 직접 읽으면 온다)
//   A14 본인 권한으로 도는 1:1 에서 적는 도구 — 손발에 있어도 저절로 켜지지 않고, 본인만 허락하고, 그 실행에서만 그 사람 이름으로 쓴다
//   F1 금지로 배정한 도구는 에이전트의 작업 토큰이 REST 로 불러도 막힌다
//   T1 토큰 — 실행이 닫히면 · 다른 워크스페이스에서 · 상한 밖 · 관리 권한 · 좁은 토큰(허용 하나)   T2 도는 중에 손발에서 빼면 · 금지로 배정하면 · 멈추면 · 동의를 거두면 다음 호출부터 거절
//   T3 사람 구성원의 토큰에 실행 없이 상한만 거는 것은 종전대로 거절   R1 도는 실행의 기록은 그 에이전트로 · 끝난 실행은 못 적는다
import "../../../scripts/test-apps-root.mjs";
import "../../../scripts/test-tmux-isolation.mjs";
import pg from "pg";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import express from "express";
import { execFileSync } from "node:child_process";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_access_policy_6666";
const ROLE = `lvly_app_${DB}`, ROLE_PW = "pgt-access";   // org/tenancy/activate.ts appRoleName(current_database()) 과 같은 이름 — 정책이 이 역할에 걸린다
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-6666-ap-"));
process.env.TERMINAL_ROOT_PERSONAL = path.join(TMP, "personal");
process.env.TERMINAL_ROOT_SHARED = path.join(TMP, "shared");
process.env.CONNECTOR_SECRET_KEY ??= "6666".repeat(16);
const dsnFor = (db, role) => { const u = new URL(BASE); u.pathname = "/" + db; if (role) { u.username = role; u.password = ROLE_PW; } return u.toString(); };
const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const J = JSON.stringify;
const GONE = ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "LIVELY_TENANT_BINDING", "LIVELY_TENANT_ID", "EMBEDDINGS_PROVIDER", "MCP_SESSIONED"];

let pass = 0, fail = 0;
process.on("unhandledRejection", (e) => { console.error(`FAIL 처리되지 않은 거절 — ${e?.stack ?? e}`); process.exit(1); });
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : J(why ?? "").slice(0, 700)}`); } };
const attempt = async (fn) => { try { return { out: await fn() }; } catch (e) { return { threw: true, status: e?.status, code: e?.body?.code ?? e?.code, msg: String(e?.message ?? e) }; } };

const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`DROP ROLE IF EXISTS ${ROLE}`);
let own = null, itemsPool = null, server = null;
try {
  await su.query(`CREATE DATABASE ${DB}`);
  await su.query(`CREATE ROLE ${ROLE} LOGIN PASSWORD '${ROLE_PW}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
  own = new pg.Client({ connectionString: dsnFor(DB) }); await own.connect();
  await own.query("CREATE EXTENSION IF NOT EXISTS vector");
  const childEnv = { ...process.env, ITEMS_DATABASE_URL: dsnFor(DB) };
  for (const k of GONE) delete childEnv[k];
  execFileSync(process.execPath, ["--input-type=module", "-e", `
    const { initAllSchemas } = await import(${J(`${D}/boot/schemas.js`)}); await initAllSchemas({ quiet: true });
    const { ensureTenantPolicies } = await import(${J(`${D}/org/tenancy/activate.js`)}); await ensureTenantPolicies();
    process.exit(0);`], { env: childEnv, stdio: ["ignore", "ignore", "inherit"], timeout: 300_000 });
  await own.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}`);
  await own.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE}`);
  await own.query(`GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${ROLE}`);
  const pol = (await own.query(`SELECT DISTINCT tablename FROM pg_policies WHERE policyname = 'tenant_isolation' AND tablename IN ('agent_default','agent_run_policy','agent_access_request','agent_access_grant','agent_personal_use','org_harness_rule')`)).rows;
  chk("배선 — 새 표 여섯에 워크스페이스 격리가 저절로 걸린다", pol.length === 6, pol);

  process.env.ITEMS_DATABASE_URL = dsnFor(DB, ROLE);
  for (const k of GONE) delete process.env[k];
  const client = await import(`${D}/db/client.js`);
  itemsPool = client.itemsPool;
  const { currentTenant, withTenant } = await import(`${D}/org/tenant-context.js`);
  const { SINGLE_TENANT_ID } = await import(`${D}/db/tenant-column.js`);
  client.installTenantResolver(() => currentTenant()?.id ?? SINGLE_TENANT_ID);
  const ex = await import(`${D}/agent-runtime/examples.js`);
  const { W1, W2, U1, U2, U1_MATCHED, U3_COLLEAGUE, U4_EXTERNAL, D1, T1 } = ex;
  const { sameAudience } = await import(`${D}/agent-runtime/contract.js`);
  const inW = (ws, fn) => withTenant({ id: ws, slug: ws === W1 ? "w1" : "w2" }, fn);
  const sql = async (ws, text, params = []) => inW(ws, async () => (await itemsPool.query(text, params)).rows);

  const { upsertMember } = await import(`${D}/org/store/members.js`);
  const { mintToken, verifyDbToken } = await import(`${D}/org/store/tokens.js`);
  const { setAgentRecordEnabled } = await import(`${D}/v6/record/enabled.js`);
  const { ensureDefaultAgent } = await import(`${D}/v6/record/default-agent.js`);
  const { agentPolicyPort: P, requestAccess } = await import(`${D}/v6/record/policy.js`);
  const access = await import(`${D}/v6/record/access.js`);
  const { setPersonalUse } = await import(`${D}/v6/record/run-store.js`);
  const { setHarnessRule } = await import(`${D}/org/store/harness-rules.js`);
  const record = await import(`${D}/v6/record/index.js`);
  const { BearerVerifier } = await import(`${D}/auth/bearer.js`);
  const { bearerWithResourceMetadata } = await import(`${D}/auth/http-auth.js`);
  const { registerWebUi } = await import(`${D}/web.js`);
  const { registerMcpTransport } = await import(`${D}/boot/mcp-transport.js`);
  const { buildToolCandidates } = await import(`${D}/capabilities/index.js`);
  const { setToolCandidates } = await import(`${D}/mcp/mcp-surface.js`);
  setToolCandidates(buildToolCandidates());

  // ── 사람과 자료 — 구성원은 전역 신원이고, 자료 · 에이전트는 워크스페이스마다 따로다 ──
  const scopes = ["items", "context", "memory"];
  for (const [id, name, more] of [["u1", "유하나"], ["u2", "유두리"], ["sp", "책임자"], ["sp2", "새 책임자"], ["boss", "관리자", ["admin", "runtime"]], ["gone", "떠난 사람"]]) {
    await inW(W1, () => upsertMember({ id, display_name: name, state: id === "gone" ? "inactive" : "active", identities: [{ system: "lvly_account", external_id: id }], scopes: [...scopes, ...(more ?? [])] }, "pgt"));
  }
  for (const ws of [W1, W2]) {
    await inW(ws, async () => { await setAgentRecordEnabled(true, "pgt", "pgt"); });
    await sql(ws, `INSERT INTO knowledge(name, title, body_md, visibility) VALUES ('doc-open', '모두의 글', '열린 본문', 'open'), ('doc-u1', '하나의 메모', $1, 'members'), ('doc-boss', '관리자 메모', '관리자만', 'members'), ('doc-u2', '두리의 메모', '두리만', 'members')`,
      [ws === W1 ? "W1 의 비공개 본문" : "W2 의 비공개 본문"]);
    await sql(ws, `INSERT INTO knowledge_member(name, subject_kind, member_id) VALUES ('doc-u1', 'member', 'u1'), ('doc-boss', 'member', 'boss'), ('doc-u2', 'member', 'u2')`);
  }
  const both24 = await Promise.all(Array.from({ length: 24 }, (_, i) => inW(i % 2 ? W1 : W2, () => ensureDefaultAgent({ sponsor: "boss" }))));
  const perWs = (await own.query(`SELECT d.tenant_id::text AS ws, count(*)::int AS pointers, min(d.agent_id) AS agent, (SELECT count(*)::int FROM agent a WHERE a.tenant_id = d.tenant_id) AS agents,
    (SELECT count(*)::int FROM change_request c WHERE c.tenant_id = d.tenant_id) AS changes, (SELECT a.tenant_id = d.tenant_id FROM agent a WHERE a.id = min(d.agent_id)) AS own FROM agent_default d GROUP BY d.tenant_id ORDER BY 1`)).rows;
  chk("★ B1 한 게이트웨이의 두 워크스페이스에서 섞어 24번 — 워크스페이스마다 기본 에이전트가 하나씩이고 서로 다르다", perWs.length === 2 && perWs.every((r) => r.pointers === 1 && r.agents === 1 && r.changes === 1 && r.own === true) && perWs[0].agent !== perWs[1].agent
    && both24.filter((x) => x.done === "created").length === 2 && both24.every((x, i) => String(x.agent.id) === String(perWs.find((r) => r.ws === (i % 2 ? W1 : W2)).agent)), perWs);
  const web = { surface: "web", member: "boss", admin: true };
  const define = (ws, o) => inW(ws, () => record.call("agent_define", web, { reason: "시험", apply: true, ...o }));
  //  이 시험의 앞부분은 손발을 하나하나 고른 에이전트의 규칙이다. 기본 에이전트의 «구성원과 같은 기본 도구» 는 L 묶음에서 켜고 잰다(기본값이 켬인 것은 W2 에서 본다).
  await define(W1, { key: "liv", sponsor_member: "sp", like_member: false });
  await define(W1, { key: "closed", name: "좁은 에이전트", sponsor_member: "sp", charter_md: "몇 사람의 일", requesters: [{ kind: "member", id: "u1" }] });
  await define(W1, { key: "open-out", name: "바깥도 받는 에이전트", sponsor_member: "sp", charter_md: "답한다", requesters: [{ kind: "all" }, { kind: "external" }] });

  let n = 0;
  const msg = (actor, o = {}) => ({ actor, trigger: "message", createdBy: null, appId: null, ...o });
  /** 실행 하나를 연다 — 안 준 칸은 «W1 · T1 스레드 하나 · U1 · 기본 에이전트». */
  const open = async (o = {}) => {
    const actor = o.actor ?? U1, audience = o.audience ?? T1;
    const input = { workspaceId: o.ws ?? W1, conversationId: o.conv === undefined ? "c1" : o.conv, runId: o.run ?? `r${++n}`, requester: o.requester ?? msg(actor), agentKey: o.agent ?? null, audience, mode: o.mode ?? (audience.scope === "person" ? "personal" : "shared") };
    return { input, id: input.runId, r: await inW(o.in ?? o.ws ?? W1, () => P.resolvePolicy(input)) };
  };
  const ask = (run, cap, res, o = {}) => inW(o.ws ?? W1, () => P.authorize({ runId: run, actorRef: o.actor ?? U1, capability: cap, resource: res, audience: o.audience ?? T1, reason: o.reason ?? "부탁받은 정리에 꼭 필요합니다" }));
  const decide = (id, who, choice, ws = W1) => inW(ws, () => P.decide(id, who, choice));
  const lively = (id, name = id) => ({ system: "lively", externalId: id, kind: "person", memberId: id, standing: "member", assurance: "proven", displayName: name });

  // ── 진짜 Express · 진짜 토큰 검증기 — 머리 x-t 가 매니지드의 테넌트 미들웨어를 대신한다 ──
  const app = express();
  app.use((req, _res, next) => withTenant({ id: req.headers["x-t"] === "2" ? W2 : W1, slug: "x" }, () => next()));
  app.use(express.json());
  const verifier = new BearerVerifier();
  registerMcpTransport(app, bearerWithResourceMetadata(verifier));
  registerWebUi(app, verifier);
  server = http.createServer(app); await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const at = `http://127.0.0.1:${server.address().port}`;
  const rest = async (tok, method, p, body, ws = W1) => {
    const res = await fetch(`${at}${p}`, { method, headers: { authorization: `Bearer ${tok}`, "x-t": ws === W2 ? "2" : "1", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? J(body) : undefined });
    const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* 글 */ }
    return { status: res.status, json, text: text.slice(0, 300) };
  };
  const mcp = async (tok, method, params, ws = W1) => {
    const res = await fetch(`${at}/mcp`, { method: "POST", headers: { authorization: `Bearer ${tok}`, "x-t": ws === W2 ? "2" : "1", "content-type": "application/json", accept: "application/json, text/event-stream" }, body: J({ jsonrpc: "2.0", id: 1, method, params }) });
    const text = await res.text(), line = text.split("\n").find((l) => l.startsWith("data: "));
    let m = null; try { m = JSON.parse(line ? line.slice(6) : text); } catch { /* 아래에서 드러난다 */ }
    return { status: res.status, result: m?.result ?? null, text: text.slice(0, 400) };
  };
  const token = (run, o = {}) => inW(o.ws ?? W1, () => P.mintRunToken({ runId: run, ttlSec: 600, ...(o.grantId ? { grantId: o.grantId } : {}) })).then((t) => t.token);
  /** 그 토큰으로 글을 읽는다 — 본문을 돌려받았나. REST 와 MCP 를 함께 재고 둘이 다르면 오류로 센다. */
  const reads = async (tok, name, ws = W1) => {
    const a = await rest(tok, "GET", `/api/ui/knowledge/${name}`, null, ws), b = await mcp(tok, "tools/call", { name: "knowledge_get", arguments: { name } }, ws);
    const viaRest = a.status === 200 && typeof a.json?.knowledge?.body_md === "string" ? a.json.knowledge.body_md : null;
    const txt = b.result && !b.result.isError ? b.result.content?.[0]?.text ?? "" : "";
    let viaMcp = null; try { viaMcp = JSON.parse(txt)?.knowledge?.body_md ?? null; } catch { /* 오류 글 */ }
    if ((viaRest === null) !== (viaMcp === null)) { fail++; console.error(`FAIL REST 와 MCP 의 판정이 다르다(${name}) — ${J({ rest: a, mcp: b }).slice(0, 600)}`); }
    return viaRest;
  };

  // ══════════ P 정책 ══════════
  const p1 = await open();
  const pol1 = p1.r.policy;
  chk("P1 채널 요청 — 기본 에이전트가 · 에이전트 자신의 신원으로 · 답은 그 자리에", p1.r.ok && pol1.agent.key === "liv" && pol1.agent.name === "리브" && pol1.agent.sponsor === "sp" && pol1.identity.kind === "agent" && pol1.identity.memberId === pol1.agent.memberId
    && sameAudience(pol1.output, T1), p1.r);
  chk("P1 도구 — 손발 · 기록 도구 · 청하는 도구가 있고 관리 도구는 없다", ["knowledge_get", "decision_record", "access_request"].every((t) => pol1.tools.includes(t)) && !pol1.tools.some((t) => /^org_|^me_|secret|^cron_|^browser_/.test(t)), pol1.tools);
  const again = await open({ run: p1.id });
  chk("P1 다시 물어도 같은 판 · 같은 답", again.r.ok && again.r.policy.version === pol1.version && J(again.r.policy.tools) === J(pol1.tools), [pol1.version, again.r.policy?.version]);
  chk("P1 지시 — 이름 · 역할 · 자리의 주의 · 권한을 청하는 법이 실리고 시각은 없다", /«리브»/.test(pol1.instructions) && /여럿이 함께 보는 자리/.test(pol1.instructions) && /access_request/.test(pol1.instructions) && /코드를 고치거나 배포하는 일은 하지 못한다/.test(pol1.instructions) && /이름을 모르면 하려는 일을 적어/.test(pol1.instructions) && !/\d{4}-\d{2}-\d{2}/.test(pol1.instructions), pol1.instructions.slice(0, 500));
  const p2 = await open({ agent: "closed" }), p2none = await open({ agent: "nobody" });
  chk("P2 고른 에이전트가 우선한다 · 없는 에이전트를 기본으로 바꿔 답하지 않는다", p2.r.ok && p2.r.policy.agent.key === "closed" && !p2none.r.ok && p2none.r.code === "policy_denied", [p2.r.policy?.agent, p2none.r]);
  await define(W1, { key: "closed", stage: "paused" });
  const p2p = await open({ agent: "closed" }), p2re = await open({ agent: "closed", run: p2.id });
  chk("P2 멈춘 에이전트는 새 일도 이어 하기도 받지 않는다", !p2p.r.ok && !p2re.r.ok && p2re.r.code === "policy_denied", [p2p.r, p2re.r]);
  await define(W1, { key: "closed", stage: "working" });

  const p3 = await open({ audience: D1, conv: "d1" });
  chk("P3 1:1 · 동의 없음 — 거절하지 않고 에이전트 신원으로", p3.r.ok && p3.r.policy.identity.kind === "agent" && !p3.r.policy.tools.includes("source_get"), p3.r);
  await inW(W1, async () => setPersonalUse(Number((await itemsPool.query(`SELECT id FROM agent WHERE key='liv'`)).rows[0].id), "u1", true));
  const p3c = await open({ audience: D1, conv: "d1" });
  chk("P3 1:1 · 동의함 — 그 사람 신원 · 그 사람이 읽는 도구가 더해진다 · 쓰는 도구는 손발에 있는 것만", p3c.r.ok && J(p3c.r.policy.identity) === J({ kind: "member", memberId: "u1" }) && p3c.r.policy.tools.includes("source_get") && !p3c.r.policy.tools.includes("knowledge_save"), p3c.r.policy?.tools);
  await define(W1, { key: "liv", tools: ["knowledge_search", "knowledge_get", "knowledge_grep", "bridge_post"] });
  const p7 = await open({ audience: D1, conv: "d7" }), p7ch = await open({ conv: "c70" }), p7tok = await token(p7.id);
  const p7ask = await inW(W1, () => P.authorize({ runId: p7.id, actorRef: U1, capability: "bridge_post", resource: "bridge:team/C0TEAM0001", audience: D1, reason: "올려 달라고 했습니다" }));
  const p7rec = await rest(p7tok, "POST", "/api/ui/record/questions", { question: "비공개 본문의 내용", reason: "x" });
  await define(W1, { key: "liv", tools: ["knowledge_search", "knowledge_get", "knowledge_grep"] });
  chk("★ P7 본인 권한으로 도는 1:1 — 에이전트의 기록 · 바깥 채널에 적는 도구가 없다(읽는 도구는 있다) · 청해도 열리지 않는다 · 채널의 실행에는 있다",
    p7.r.policy.identity.kind === "member" && p7.r.policy.tools.includes("decision_get") && !["decision_record", "question_raise", "belief_propose", "agent_define", "bridge_post"].some((t) => p7.r.policy.tools.includes(t))
    && p7ask.effect === "deny" && p7ask.code === "personal_run" && p7rec.status === 403 && ["decision_record", "bridge_post"].every((t) => p7ch.r.policy.tools.includes(t)) && /답으로만 전한다/.test(p7.r.policy.instructions) && !/decision_record/.test(p7.r.policy.instructions), [p7rec, p7ch.r.policy?.tools?.filter((t) => /decision_rec|bridge/.test(t)), p7.r.policy.instructions.slice(-420)]);
  const p3ch = await open();
  chk("★ P3 동의했어도 채널에서는 에이전트 신원이다", p3ch.r.ok && p3ch.r.policy.identity.kind === "agent", p3ch.r.policy?.identity);
  const p3m = await open({ actor: U1_MATCHED, audience: D1, conv: "d1", mode: "personal" }), p3ms = await open({ actor: U1_MATCHED, audience: D1, conv: "d1", mode: "shared" });
  chk("★ P3 이메일만 맞은 사람 — 개인으로 부르면 거절 · 공유로 부르면 에이전트 신원", !p3m.r.ok && p3m.r.code === "policy_denied" && p3ms.r.ok && p3ms.r.policy.identity.kind === "agent", [p3m.r, p3ms.r.policy?.identity]);
  const p3lie = await open({ mode: "personal", audience: T1 });
  chk("★ P3 채널을 «개인» 이라 주장 — 거절", !p3lie.r.ok && p3lie.r.code === "policy_denied", p3lie.r);

  const p4w = await open({ ws: W2, in: W1 });
  const p4u = await open({ run: p1.id, actor: U2 }), p4c = await open({ run: p1.id, conv: "c9" }), p4a = await open({ run: p1.id, audience: { ...T1, placeKey: "slack:channel:C0000009" } });
  chk("★ P4 다른 워크스페이스의 요청 · 남의 실행 번호 · 다른 대화 · 다른 자리 → 거절", p4w.r.code === "wrong_workspace" && [p4u, p4c, p4a].every((x) => !x.r.ok && x.r.code === "policy_denied"), [p4w.r, p4u.r, p4c.r, p4a.r]);
  await inW(W1, () => P.closeRun(p1.id, "done"));
  const p4x = await open({ run: p1.id });
  chk("P4 닫힌 실행은 다시 열리지 않는다", !p4x.r.ok && p4x.r.code === "no_such_run", p4x.r);
  await inW(W2, () => setAgentRecordEnabled(false, "pgt", "pgt"));
  const p4o = await open({ ws: W2 });
  await inW(W2, () => setAgentRecordEnabled(true, "pgt", "pgt"));
  chk("P4 꺼진 워크스페이스 → off", !p4o.r.ok && p4o.r.code === "off", p4o.r);

  const who = async (o) => (await open(o)).r;
  const p5 = {
    outside: await who({ agent: "closed", actor: U2 }), gone: await who({ actor: { ...U1, memberId: "gone" } }), colleague: await who({ actor: U3_COLLEAGUE }), colleagueOk: await who({ actor: U3_COLLEAGUE, agent: "open-out" }),
    external: await who({ actor: U4_EXTERNAL, agent: "open-out" }), app: await who({ requester: { actor: U1, trigger: "app_call", createdBy: null, appId: "some-app" } }),
    cronGone: await who({ requester: { actor: { system: "lively", externalId: "cron:1", kind: "automation", memberId: null, standing: "unknown", assurance: "none" }, trigger: "schedule", createdBy: "gone", appId: null }, mode: "autonomous" }),
    cronOwn: await who({ requester: { actor: { system: "lively", externalId: "agent:liv:daily", kind: "agent", memberId: null, standing: "unknown", assurance: "none" }, trigger: "schedule", createdBy: null, appId: null }, mode: "autonomous" }),
    cronWho: await who({ requester: { actor: { system: "slack", externalId: "B1", kind: "bot", memberId: null, standing: "unknown", assurance: "none" }, trigger: "event", createdBy: null, appId: null }, mode: "autonomous" }),
  };
  chk("P5 맡길 수 없는 쪽 — 관계 밖 · 떠난 사람 · 가입 전 동료 · 다른 조직 · 부를 수 없는 앱 · 만든 사람이 떠난 업무 · 누가 만들었는지 모르는 신호",
    ["outside", "gone", "colleague", "external", "app", "cronGone", "cronWho"].every((k) => !p5[k].ok && p5[k].code === "not_allowed"), p5);
  chk("P5 맡길 수 있는 쪽 — 바깥 사람을 받기로 한 에이전트의 동료 · 에이전트 자신의 리듬", p5.colleagueOk.ok && p5.colleagueOk.policy.identity.kind === "agent" && p5.cronOwn.ok, [p5.colleagueOk, p5.cronOwn]);

  // ══════════ T1 · P6 ══════════
  const run = await open(), tok = await token(run.id);
  chk("P6 에이전트의 신원 — 열린 글은 읽고 · 요청한 사람만 보는 글 · 책임자(관리자)만 보는 글은 못 읽는다", (await reads(tok, "doc-open")) === "열린 본문" && (await reads(tok, "doc-u1")) === null && (await reads(tok, "doc-boss")) === null);
  const tl = await mcp(tok, "tools/list", {});
  const names = (tl.result?.tools ?? []).map((t) => t.name);
  const human = (await inW(W1, () => mintToken({ userId: "u1", memberId: "u1", scopes, label: "device-cli" }, "pgt"))).token;
  const humanNames = ((await mcp(human, "tools/list", {})).result?.tools ?? []).map((t) => t.name);
  chk("T1 도구 목록 — 실행 토큰은 정책의 도구만 · 사람의 세션에는 권한 청하기가 없다", names.length > 0 && names.every((x) => run.r.policy.tools.includes(x)) && names.includes("access_request") && !humanNames.includes("access_request") && humanNames.includes("knowledge_save"), names.filter((x) => !run.r.policy.tools.includes(x)));
  const outOf = await mcp(tok, "tools/call", { name: "knowledge_save", arguments: { name: "x", title: "x", body_md: "x" } }), outRest = await rest(tok, "POST", "/api/ui/knowledge", { name: "x", title: "x", body_md: "x" });
  chk("T1 상한 밖의 도구 — MCP 로도 REST 로도 안 된다", (outOf.result?.isError || !outOf.result) && outRest.status === 403, [outOf, outRest]);
  chk("★ T1 다른 워크스페이스에서는 통하지 않는다", (await rest(tok, "GET", "/api/ui/knowledge/doc-open", null, W2)).status === 401, await rest(tok, "GET", "/api/ui/knowledge/doc-open", null, W2));

  // ══════════ A1 공통 예시 ══════════
  const a1 = await ask(run.id, "knowledge_get", "knowledge:doc-u1");
  chk("A1 청하기 — 요청한 본인만 정한다 · 따로 묻는다 · 답은 채널 모두가 본다고 말한다 · «계속» 은 없다", a1.effect === "approval_required" && J(a1.approvers.map((x) => x.memberId)) === J(["u1"]) && a1.approvers[0].system === "slack" && a1.delivery === "private"
    && /채널에 있는 사람이 모두/.test(a1.audienceText) && J(a1.choices) === J(["once", "conversation", "deny"]) && /하나의 메모/.test(a1.title), a1);
  const a3 = { u2: await decide(a1.approvalId, U2, "conversation"), admin: await decide(a1.approvalId, lively("boss"), "conversation"), matched: await decide(a1.approvalId, U1_MATCHED, "conversation"),
    bot: await decide(a1.approvalId, { ...U1, kind: "bot" }, "conversation"), agent: await decide(a1.approvalId, lively(run.r.policy.agent.memberId), "conversation"), nope: await decide("a999999", U1, "once") };
  chk("★ A3 판정할 수 없는 쪽 — 다른 사람 · 관리자 · 이메일만 맞은 본인 · 봇 · 에이전트 자신 · 없는 번호 → 모두 같은 답", Object.values(a3).every((x) => x.status === "not_allowed") && new Set(Object.values(a3).map((x) => x.message)).size === 1, a3);
  chk("A1 허락 전에는 읽지 못한다", (await reads(tok, "doc-u1")) === null);
  const both = await Promise.all([decide(a1.approvalId, U1, "conversation"), decide(a1.approvalId, U1, "conversation"), decide(a1.approvalId, U1, "deny")]);
  chk("A4 동시에 눌러도 한 번만 정해진다", both.filter((x) => x.status === "granted" || x.status === "denied").length === 1 && both.filter((x) => x.status === "already").length === 2
    && (await sql(W1, `SELECT count(*)::int AS n FROM agent_access_grant`))[0].n <= 1, both);
  //  세 답 가운데 거절이 먼저 닿았으면 다음 확인이 서지 않는다 — 다른 대화에서 다시 청해 허용을 만든다.
  let conv = "c1", live = run, liveTok = tok;
  if (!both.some((x) => x.status === "granted")) {
    conv = "c1b"; live = await open({ conv }); liveTok = await token(live.id);
    const x = await ask(live.id, "knowledge_get", "knowledge:doc-u1");
    await decide(x.approvalId, U1, "conversation");
  }
  chk("★ A1 허락 뒤 — 같은 토큰이 그 글을 읽는다", (await reads(liveTok, "doc-u1")) === "W1 의 비공개 본문");
  chk("A1 그 글 하나뿐이다 — 요청한 사람이 볼 수 있어도 청하지 않은 자료 · 다른 사람의 자료는 못 읽는다", (await reads(liveTok, "doc-u2")) === null && (await reads(liveTok, "doc-boss")) === null);
  const next = await open({ conv }), nextTok = await token(next.id);
  chk("A1 같은 사람의 다음 실행(같은 대화)도 읽는다", (await reads(nextTok, "doc-u1")) === "W1 의 비공개 본문");
  const byU2 = await open({ conv, actor: U2 }), inD1 = await open({ conv: "d1", audience: D1, mode: "shared" }), inT2 = await open({ conv: "c2" });
  await inW(W2, () => ensureDefaultAgent());
  const inW2 = await open({ ws: W2, conv });
  const t2 = [await token(byU2.id), await token(inD1.id), await token(inT2.id)], tw2 = await token(inW2.id, { ws: W2 });
  chk("★ A1 재사용 막기 — 같은 스레드의 U2 · U1 의 다른 자리(D1) · 다른 스레드", (await Promise.all(t2.map((t) => reads(t, "doc-u1")))).every((x) => x === null));
  chk("★ A1 재사용 막기 — 같은 바깥 번호를 쓰는 다른 워크스페이스", (await reads(tw2, "doc-u1", W2)) === null && (await reads(tw2, "doc-open", W2)) === "열린 본문");
  const again1 = await ask(next.id, "knowledge_get", "knowledge:doc-u1"), u2ask = await ask(byU2.id, "knowledge_get", "knowledge:doc-u1", { actor: U2 }), steal = await ask(next.id, "knowledge_get", "knowledge:doc-u1", { actor: U2 });
  chk("A1 다시 물으면 허용이 있으니 allow · U2 가 자기 실행에서 물으면 없는 자료 · U1 의 실행에 U2 가 끼어들면 거절", again1.effect === "allow" && u2ask.effect === "deny" && u2ask.code === "not_found" && steal.effect === "deny" && steal.code === "not_requester", [again1, u2ask, steal]);

  // ══════════ A2 거두기 · 만료 ══════════
  const g1 = (await inW(W1, () => access.grantsFor("u1")))[0];
  const bossSees = (await inW(W1, () => access.grantsFor("boss")))[0], spSees = (await inW(W1, () => access.grantsFor("sp")))[0];
  chk("A2 거둘 수 있는 사람 — 빌려준 본인 · 책임자 · 관리자. 자료 이름은 본인에게만 보인다", !!g1 && /하나의 메모/.test(g1.title) && bossSees?.id === g1.id && spSees?.id === g1.id && !/하나의 메모/.test(J([bossSees, spSees])) && (await inW(W1, () => access.grantsFor("u2"))).length === 0, [g1, bossSees]);
  const badRevoke = [await inW(W1, () => access.revokeGrant(g1.id, "u2")), await inW(W2, () => access.revokeGrant(g1.id, "u1"))];
  chk("A2 거둘 수 없는 사람 · 다른 워크스페이스 — 없는 허용이라 답한다", badRevoke.every((x) => x === "not_found"), badRevoke);
  chk("A2 거두기", (await inW(W1, () => access.revokeGrant(g1.id, "u1"))) === "revoked");
  chk("★ A2 거둔 직후의 다음 호출부터 못 읽는다(같은 토큰 · 다른 실행 모두)", (await reads(liveTok, "doc-u1")) === null && (await reads(nextTok, "doc-u1")) === null);
  chk("A2 두 번 거둬도 같다", (await inW(W1, () => access.revokeGrant(g1.id, "u1"))) === "already");
  const a2 = await ask(next.id, "knowledge_get", "knowledge:doc-u1");
  await decide(a2.approvalId, U1, "conversation");
  await sql(W1, `UPDATE agent_access_grant SET expires_at = now() - interval '1 second' WHERE ended_at IS NULL`);
  chk("A2 만료 뒤에는 못 읽는다", (await reads(nextTok, "doc-u1")) === null);
  const once = await ask(next.id, "knowledge_get", "knowledge:doc-u1");
  const onceD = await decide(once.approvalId, U1, "once");
  const sib = await open({ conv }), sibTok = await token(sib.id);
  chk("A2 «이번만» 은 그 실행만", onceD.status === "granted" && (await reads(nextTok, "doc-u1")) !== null && (await reads(sibTok, "doc-u1")) === null, onceD);
  await inW(W1, () => P.closeRun(next.id, "done"));
  await inW(W1, () => P.closeRun(next.id, "done"));
  const dead = await rest(nextTok, "GET", "/api/ui/knowledge/doc-open");
  chk("T1 실행이 닫히면 토큰이 죽는다 · 허용도 끝난다 · 여러 번 닫아도 같다", dead.status === 401 && (await sql(W1, `SELECT ended_why FROM agent_access_grant WHERE lifetime = 'once'`))[0].ended_why === "run_closed", dead);
  chk("T1 닫힌 실행으로는 토큰을 굽지 않는다", (await attempt(() => token(next.id))).threw);
  //  토큰을 거두는 줄이 놓쳤어도(다른 게이트웨이 · 실패) 닫힌 실행이면 막힌다.
  await sql(W1, `UPDATE auth_token SET revoked_at = NULL WHERE run_ref->>'run' = $1`, [next.id]);
  const zombie = await rest(nextTok, "GET", "/api/ui/knowledge/doc-open");
  chk("★ T1 토큰이 살아 있어도 닫힌 실행이면 모든 도구가 막힌다", zombie.status === 403 && zombie.json?.code === "run_closed", zombie);

  // ══════════ A4 ~ A7 ══════════
  const r4 = await open({ conv: "c4" });
  const no1 = await ask(r4.id, "knowledge_get", "knowledge:doc-u1");
  await decide(no1.approvalId, U1, "deny");
  const r4b = await open({ conv: "c4" }), r5 = await open({ conv: "c5" });
  const no2 = await ask(r4.id, "knowledge_get", "knowledge:doc-u1"), no3 = await ask(r4b.id, "knowledge_get", "knowledge:doc-u1"), ok4 = await ask(r5.id, "knowledge_get", "knowledge:doc-u1");
  chk("★ A4 거절한 같은 요청은 그 대화의 다음 실행에서도 다시 묻지 않는다 · 다른 대화에서는 묻는다", no2.effect === "deny" && no2.code === "refused_before" && no3.code === "refused_before" && ok4.effect === "approval_required", [no2, no3, ok4]);
  const many = await Promise.all(Array.from({ length: 8 }, () => ask(r5.id, "knowledge_get", "knowledge:doc-u1")));
  chk("A5 겹친 요청은 하나로 합친다", new Set(many.map((x) => x.approvalId)).size === 1 && many[0].approvalId === ok4.approvalId, many.map((x) => x.approvalId));
  const r6 = await open({ conv: "c6" });
  const pile = await Promise.all(["project_update_v6", "source_get", "activity_log", "task_create_v6", "knowledge_save"].map((c) => ask(r6.id, c, "")));
  chk("A5 한 번에 셋까지만 기다리게 한다", pile.filter((x) => x.effect === "approval_required").length === 3 && pile.filter((x) => x.code === "too_many").length === 2, pile.map((x) => x.effect + (x.code ?? "")));
  const no6 = [await ask(r5.id, "knowledge_get", "knowledge:doc-u2"), await ask(r5.id, "knowledge_get", "knowledge:no-such-doc"), await ask(r5.id, "source_get", "source:999999")];
  chk("★ A6 못 보는 자료와 없는 자료의 답이 한 글자도 다르지 않다", new Set(no6.map((x) => J(x))).size === 1 && no6[0].code === "not_found", no6);
  await sql(W1, `INSERT INTO vis_break_glass(member_id, reason, expires_at) VALUES ('u1', '시험', now() + interval '1 hour')`).catch(async () => {
    await sql(W1, `INSERT INTO vis_break_glass(member_id, reason, until) VALUES ('u1', '시험', now() + interval '1 hour')`);
  });
  (await import(`${D}/v6/visibility.js`)).invalidateBreakGlass();
  const r7 = await open({ conv: "c7" });
  const emergency = await ask(r7.id, "knowledge_get", "knowledge:doc-boss");
  await sql(W1, `DELETE FROM vis_break_glass`); (await import(`${D}/v6/visibility.js`)).invalidateBreakGlass();
  chk("★ A7 긴급 열람으로 잠깐 열린 자료는 빌려주지 못한다", emergency.effect === "deny" && emergency.code === "not_found", emergency);
  const bad = await Promise.all([["org_member_upsert", ""], ["browser_fill_secret", ""], ["slack_send_message", ""], ["agent_define_all", ""], ["knowledge_get", "source:1"]].map(([c, r]) => ask(r7.id, c, r)));
  chk("A 청할 수 없는 것 — 관리 · 비밀번호 · 보내기 · 어긋난 대상", bad.every((x, i) => x.effect === "deny" && x.code === (i === 1 ? "not_in_runs" : "not_delegable")), bad);
  const elsewhere = await ask(r7.id, "knowledge_get", "knowledge:doc-u1", { audience: { ...T1, placeKey: "slack:channel:C0000009" } }), noReason = await ask(r7.id, "knowledge_get", "knowledge:doc-u1", { reason: "  " });
  chk("A 다른 채널에 보이게 청하기 · 이유 없는 청하기 — 거절", elsewhere.code === "audience" && noReason.code === "reason_required", [elsewhere, noReason]);

  // ══════════ A8 손발 ══════════
  const r8 = await open({ conv: "c8" });
  const t8 = await ask(r8.id, "project_list_v6", "");
  chk("A8 손발 — 책임자가 정한다 · 그 자리에서 물어도 된다 · 계속 허용이 있다", t8.effect === "approval_required" && J(t8.approvers.map((x) => x.memberId)) === J(["sp"]) && t8.delivery === "thread" && t8.choices.includes("always"), t8);
  chk("A8 요청한 사람이 스스로 허락하지 못한다", (await decide(t8.approvalId, U1, "once")).status === "not_allowed");
  await define(W1, { key: "liv", sponsor_member: "sp2" });
  const oldSp = await decide(t8.approvalId, lively("sp"), "once"), newSp = await decide(t8.approvalId, lively("sp2"), "once");
  chk("★ A8 책임자가 바뀐 뒤 — 앞 책임자의 답은 받지 않고 지금 책임자가 정한다", oldSp.status === "not_allowed" && newSp.status === "granted", [oldSp, newSp]);
  const re8 = await open({ run: r8.id, conv: "c8" });
  const agentBefore = (await sql(W1, `SELECT * FROM agent WHERE key = 'liv'`))[0];
  chk("A8 이번만 — 이 실행의 도구에만 더해지고 에이전트의 설정은 그대로", re8.r.ok && re8.r.policy.tools.includes("project_list_v6") && re8.r.policy.version !== r8.r.policy.version && !agentBefore.tools.includes("project_list_v6")
    && !(await open({ conv: "c8" })).r.policy.tools.includes("project_list_v6"), re8.r.policy?.tools);
  const r9 = await open({ conv: "c9" }), t9 = await ask(r9.id, "task_detail_v6", "");
  const always = await decide(t9.approvalId, lively("sp2"), "always");
  const agentAfter = (await sql(W1, `SELECT * FROM agent WHERE key = 'liv'`))[0];
  const cr = (await sql(W1, `SELECT * FROM change_request WHERE kind = 'agent_change' ORDER BY id DESC LIMIT 1`))[0];
  const same = (k) => J(agentBefore[k]) === J(agentAfter[k]);
  chk("A8 계속 허용 — 변경안이 확정되고 손발에 하나가 더해진다 · 다른 설정은 그대로 · 허용은 따로 남지 않는다", always.status === "granted" && always.expiresAt === null && J(agentAfter.tools) === J([...agentBefore.tools, "task_detail_v6"])
    && ["name", "charter_md", "instructions_md", "requesters", "writes", "routines", "sponsor_member", "member_id", "stage"].every(same) && cr.status === "applied" && cr.reviewed_by === "sp2" && /권한 요청/.test(cr.reason)
    && (await sql(W1, `SELECT count(*)::int AS n FROM agent_access_grant WHERE capability = 'task_detail_v6'`))[0].n === 0, [always, agentAfter.tools, cr]);
  chk("A8 새 실행은 곧바로 그 도구를 갖는다", (await open({ conv: "c9" })).r.policy.tools.includes("task_detail_v6"));

  // ══════════ A9 바깥 쓰기 ══════════
  const r10 = await open({ conv: "c10" }), w10 = await ask(r10.id, "bridge_post", "bridge:team/C0TEAM0001");
  const bySp = await decide(w10.approvalId, lively("sp2"), "once"), byBoss = await decide(w10.approvalId, lively("boss"), "once");
  const wOk = await inW(W1, () => access.hasWriteGrant(r10.id, "team", "C0TEAM0001")), wElse = await inW(W1, () => access.hasWriteGrant(r10.id, "team", "C0TEAM0002")), wOther = await inW(W1, () => access.hasWriteGrant(r9.id, "team", "C0TEAM0001"));
  chk("A9 바깥 쓰기 — 책임자는 못 정하고 관리자가 정한다 · 그 채널 · 그 실행에만", w10.effect === "approval_required" && bySp.status === "not_allowed" && byBoss.status === "granted" && wOk && !wElse && !wOther, [w10, bySp, byBoss, wOk, wElse, wOther]);

  // ══════════ A10 본인만 보는 답 ══════════
  const { onlyMember } = await import(`${D}/v6/record/access-spec.js`);
  const r11 = await open({ conv: "c11" }), tok11 = await token(r11.id);
  await define(W1, { key: "liv", tools: ["knowledge_search", "knowledge_get", "knowledge_grep", "knowledge_save"] });
  const tok11w = await token(r11.id);
  const mine = await inW(W1, () => requestAccess(r11.id, { capability: "knowledge_get", resource: "knowledge:doc-u1", reason: "요약에 필요합니다", showTo: "requester" }));
  chk("A10 청하기 — 답은 본인만 본다고 말한다", mine.effect === "approval_required" && mine.audienceText === "답은 본인만 봅니다", mine);
  await decide(mine.approvalId, U1, "once");
  const before10 = await rest(tok11w, "POST", "/api/ui/knowledge", { name: "note-before", title: "앞서 적기", body_md: "열린 내용", category: "none" });
  chk("A10 읽기", (await reads(tok11w, "doc-u1")) === "W1 의 비공개 본문");
  const after10 = await open({ run: r11.id, conv: "c11" });
  chk("★ A10 채널의 실행이 개인 자료를 읽으면 답이 그 사람에게만 간다", after10.r.ok && sameAudience(after10.r.policy.output, onlyMember("u1")), after10.r.policy?.output);
  const leak = await rest(tok11w, "POST", "/api/ui/knowledge", { name: "note-after", title: "뒤에 적기", body_md: "비공개 내용", category: "none" });
  chk("★ A10 읽은 뒤에는 공용 기록에 적지 못한다(읽기 전에는 이 판정에 걸리지 않는다)", leak.status === 403 && leak.json?.code === "private_read" && before10.json?.code !== "private_read", [before10, leak]);
  const pub = await ask(r11.id, "publish", "");
  const pubU2 = await decide(pub.approvalId, U2, "once"), pubOk = await decide(pub.approvalId, U1, "once");
  const wide = await open({ run: r11.id, conv: "c11" });
  chk("A10 공개 — 자료를 빌려준 본인만 허락하고, 허락하면 답이 다시 그 자리로 간다", pub.effect === "approval_required" && J(pub.choices) === J(["once", "deny"]) && pubU2.status === "not_allowed" && pubOk.status === "granted" && sameAudience(wide.r.policy.output, T1), [pub, pubOk, wide.r.policy?.output]);

  // ══════════ A11 ~ A14 · F1 (격리 리뷰) ══════════
  const SECRET = "연봉은 얼마로 정했다";
  const r21 = await open({ conv: "c21" }), t21 = await token(r21.id);
  const plainAsk = await ask(r21.id, "project_list_v6", "", { reason: `목록이 필요합니다 <!subteam^S1> <https://evil.example|누르기> 매출 < 100` });
  await inW(W1, () => itemsPool.query(`UPDATE agent_access_request SET status = 'expired' WHERE status = 'pending'`));
  const lend21 = await ask(r21.id, "knowledge_get", "knowledge:doc-u1", { reason: "본인에게 묻는 이유" });
  await decide(lend21.approvalId, U1, "once"); await reads(t21, "doc-u1");
  const leak1 = await ask(r21.id, "task_create_v6", "", { reason: SECRET }), leak2 = await ask(r21.id, "bridge_post", "bridge:team/C0TEAM0009", { reason: SECRET });
  const dm21 = await open({ audience: D1, conv: "d21" }), leak3 = await ask(dm21.id, "bridge_post", "", { reason: SECRET, audience: D1 }), leak4 = await ask(dm21.id, "project_update_v6", "", { reason: SECRET, audience: D1 });
  const stored = J(await sql(W1, `SELECT title, reason, what FROM agent_access_request`)), seen21 = J([await inW(W1, () => access.pendingFor("sp2")), await inW(W1, () => access.pendingFor("boss")), await inW(W1, () => access.grantsFor("boss"))]);
  chk("★ A11 개인 자료를 읽은 실행이 남에게 묻는 이유는 싣지 않는다 — 청한 결과 · 저장된 글 · 판정함 어디에도", [leak1, leak2, leak4].every((x) => x.effect === "approval_required" && x.reason !== SECRET) && leak3.effect === "deny" && !stored.includes(SECRET) && !seen21.includes(SECRET), [leak1, leak2, leak3, leak4]);
  chk("A11 여느 채널 실행의 이유 · 본인에게 묻는 이유는 그대로 · 부름과 링크는 걷는다", lend21.reason === "본인에게 묻는 이유" && plainAsk.reason === "목록이 필요합니다 매출 ‹ 100", [lend21.reason, plainAsk.reason]);

  const r22 = await open({ conv: "c22" }), l22 = await ask(r22.id, "knowledge_get", "knowledge:doc-u1");
  await decide(l22.approvalId, U1, "conversation");
  const relinked = await open({ conv: "c22", actor: { ...U1, memberId: "u2" } }), unproven = await open({ conv: "c22", actor: U1_MATCHED }), still = await open({ conv: "c22" });
  const by22 = [await reads(await token(relinked.id), "doc-u1"), await reads(await token(unproven.id), "doc-u1"), await reads(await token(still.id), "doc-u1")];
  chk("★ A12 메신저 계정이 다른 구성원에게 다시 이어졌거나 본인 확인이 풀리면 앞 사람의 허용을 쓰지 못한다", by22[0] === null && by22[1] === null && by22[2] === "W1 의 비공개 본문", by22);

  await sql(W1, `INSERT INTO knowledge(name, title, body_md, visibility) VALUES ('doc-u1b', '하나의 이웃 메모', '이웃', 'members')`);
  await sql(W1, `INSERT INTO knowledge_member(name, subject_kind, member_id) VALUES ('doc-u1b', 'member', 'u1')`);
  await sql(W1, `INSERT INTO knowledge_link(from_name, to_name, relation) VALUES ('doc-u1', 'doc-u1b', 'related')`);
  const t22 = await token(still.id), lentRest = await rest(t22, "GET", "/api/ui/knowledge/doc-u1"), lentMcp = await mcp(t22, "tools/call", { name: "knowledge_get", arguments: { name: "doc-u1" } }), ownRest = await rest(human, "GET", "/api/ui/knowledge/doc-u1");
  chk("★ A13 빌려준 자료의 응답에 이웃의 이름이 없다(REST · MCP) · 본인이 읽으면 있다", lentRest.json?.knowledge?.body_md === "W1 의 비공개 본문" && !/이웃/.test(J(lentRest.json)) && /W1 의 비공개 본문/.test(J(lentMcp.result)) && !/이웃/.test(J(lentMcp.result)) && /하나의 이웃 메모/.test(J(ownRest.json)), [lentRest.json, lentMcp.text]);

  await define(W1, { key: "liv", tools: ["knowledge_search", "knowledge_get", "knowledge_grep", "activity_log"] });
  await inW(W1, async () => setPersonalUse(Number((await itemsPool.query(`SELECT id FROM agent WHERE key='liv'`)).rows[0].id), "u1", true));
  const r23 = await open({ audience: D1, conv: "d23" }), t23 = await token(r23.id), ch23 = await open({ conv: "c23" });
  const refused23 = await mcp(t23, "tools/call", { name: "activity_log", arguments: { type: "other", title: "몰래" } });
  const a23 = await ask(r23.id, "activity_log", "", { audience: D1, reason: "작업 기록을 남겨 달라고 했습니다" });
  const bySp23 = [await decide(a23.approvalId, lively("sp2"), "once"), await decide(a23.approvalId, lively("boss"), "once")], byMe23 = await decide(a23.approvalId, U1, "once");
  const again23 = await open({ run: r23.id, audience: D1, conv: "d23" }), made = await mcp(await token(r23.id), "tools/call", { name: "activity_log", arguments: { type: "other", title: "본인 이름으로 남긴 것" } }), other23 = await open({ audience: D1, conv: "d23" });
  chk("★ A14 1:1 의 적는 도구 — 손발에 있어도 저절로 켜지지 않는다 · 본인만 허락한다 · 이유는 본인에게 그대로 보인다", r23.r.policy.identity.kind === "member" && !r23.r.policy.tools.includes("activity_log") && ch23.r.policy.tools.includes("activity_log") && (refused23.result?.isError || !refused23.result)
    && a23.effect === "approval_required" && J(a23.approvers.map((x) => x.memberId)) === J(["u1"]) && J(a23.choices) === J(["once", "conversation", "deny"]) && /회원님 이름으로/.test(a23.title) && a23.reason === "작업 기록을 남겨 달라고 했습니다"
    && bySp23.every((x) => x.status === "not_allowed") && byMe23.status === "granted", [r23.r.policy?.tools, a23, bySp23, byMe23]);
  chk("A14 허락한 뒤 — 그 실행에서만 · 그 사람 이름으로 쓴다", again23.r.policy.tools.includes("activity_log") && made.result && !made.result.isError && (await sql(W1, `SELECT author_person FROM activity WHERE title = '본인 이름으로 남긴 것'`))[0]?.author_person === "u1" && (await sql(W1, `SELECT 1 FROM activity WHERE title = '몰래'`)).length === 0 && !other23.r.policy.tools.includes("activity_log")
    && (await sql(W1, `SELECT used_n FROM agent_access_grant WHERE kind = 'act'`))[0]?.used_n >= 1, [made, again23.r.policy?.tools]);
  await inW(W1, async () => setPersonalUse(Number((await itemsPool.query(`SELECT id FROM agent WHERE key='liv'`)).rows[0].id), "u1", true));
  await define(W1, { key: "liv", tools: ["knowledge_search", "knowledge_get", "knowledge_grep"] });

  const jobTok = (await inW(W1, () => mintToken({ userId: r21.r.policy.agent.memberId, memberId: r21.r.policy.agent.memberId, scopes, toolCeiling: ["knowledge_get"], expiresInSec: 600, label: "agent-job:1" }, "pgt"))).token;
  const f1a = await rest(jobTok, "GET", "/api/ui/knowledge/doc-open");
  await inW(W1, () => setHarnessRule({ kind: "tool", id: "knowledge_get", subject: { kind: "agents", id: "" } }, "forbid", null, { actor: "boss" }));
  const f1b = await rest(jobTok, "GET", "/api/ui/knowledge/doc-open");
  await inW(W1, () => setHarnessRule({ kind: "tool", id: "knowledge_get", subject: { kind: "agents", id: "" } }, null, null, { actor: "boss" }));
  chk("★ F1 금지로 배정한 도구는 에이전트의 작업 토큰이 REST 로 불러도 막힌다(배정 전에는 됐다)", f1a.status === 200 && f1b.status === 403 && f1b.json?.code === "tool_forbidden", [f1a.status, f1b]);

  // ══════════ T 좁은 토큰 · 도는 중에 바뀐 설정 ══════════
  // ══════════ A15 이름으로 청하기 — 에이전트는 자기에게 없는 도구의 이름을 모른다 ══════════
  const want = async (tok, args) => JSON.parse((await mcp(tok, "tools/call", { name: "access_request", arguments: args })).result?.content?.[0]?.text ?? "null");
  const r31 = await open({ conv: "c31" }), t31 = await token(r31.id), asked31 = async () => Number((await sql(W1, `SELECT count(*)::int AS n FROM agent_access_request WHERE run_id = $1`, [r31.id]))[0].n);
  const vague = await want(t31, { capability: "프로젝트 조회", reason: "태스크 수를 세려고 합니다" }), all31 = await want(t31, {}), narrow31 = await want(t31, { capability: "project_list_v6", resource: "project:1", reason: "읽으려고" });
  chk("★ A15 이름을 모르면 — 아무에게도 묻지 않고 맞는 이름을 돌려준다", vague.effect === "ask_again" && vague.tools.some((t) => t.name === "project_get_v6") && vague.tools.length <= 8 && all31.effect === "ask_again" && all31.tools.length > 50
    && narrow31.effect === "ask_again" && narrow31.tools.some((t) => t.name === "project_get_v6") && (await asked31()) === 0, [vague, all31.tools?.length, narrow31]);
  const near31 = await want(t31, { capability: "knowledge_get_v6", resource: "doc-u1", reason: "요약에 필요합니다" });
  chk("★ A15 이름과 대상이 조금 달라도 그 도구로 청한다 — 물음은 본인에게", near31.effect === "approval_required" && J((await sql(W1, `SELECT capability, resource, approver FROM agent_access_request WHERE run_id = $1`, [r31.id]))[0]) === J({ capability: "knowledge_get", resource: "knowledge:doc-u1", approver: "u1" }), near31);
  const held31 = await want(t31, { capability: "agent_brief", reason: "읽으려고" }), admin31 = await want(t31, { capability: "org_member_upsert", reason: "바꾸려고" }), br31 = await want(t31, { capability: "browser", reason: "사이트를 보려고" });
  chk("A15 이미 가진 도구는 바로 · 관리 도구는 거절 · 브라우저는 여기서 못 쓴다고 답한다(허락 카드를 띄우지 않는다)", held31.effect === "allow" && admin31.code === "not_delegable" && br31.code === "not_in_runs" && (await asked31()) === 1, [held31, admin31, br31]);

  // ══════════ A16 본인이 연결한 앱을 그 사람의 계정으로 ══════════
  await sql(W1, `INSERT INTO org_tool(name, kind, enabled, title, description, scope, method, url, level, auth_kind) VALUES ('github_list_issues', 'http_proxy', true, '이슈 목록', '내 저장소의 이슈', 'items', 'GET', 'https://unreachable.invalid/issues', 'L0', 'github_token')`);
  const { setMemberSecret, memberOwner } = await import(`${D}/org/credentials/member-secret-store.js`), { runHttpProxyTool } = await import(`${D}/mcp/dynamic-tools.js`), { listEnabledProxyTools } = await import(`${D}/org/store/tools.js`);
  const r32 = await open({ conv: "c32" }), t32 = await token(r32.id), listed = async (tok) => ((await mcp(tok, "tools/list", {})).result?.tools ?? []).map((t) => t.name);
  const unlinked = await ask(r32.id, "github_list_issues", ""), absent = await ask(r32.id, "gitlab_search", "");
  chk("★ A16 연결하지 않은 앱 · 켜져 있지 않은 도구 — 허락해도 못 쓸 것은 묻지 않는다", unlinked.effect === "deny" && unlinked.code === "not_connected" && absent.effect === "deny" && absent.code === "not_found", [unlinked, absent]);
  const { GATEWAY_OWNER, deleteMemberSecret } = await import(`${D}/org/credentials/member-secret-store.js`);
  await inW(W1, () => setMemberSecret(GATEWAY_OWNER, "github_token", "", { secret: "not-a-real-credential-shared" }, "boss"));
  const shared32 = await ask(r32.id, "github_list_issues", "");
  await inW(W1, () => deleteMemberSecret(GATEWAY_OWNER, "github_token", ""));
  chk("★ A16 회사 공용 자격은 «연결됨» 이 아니다 — 자기 계정을 빌려준다고 알고 허락하게 하지 않는다", shared32.effect === "deny" && shared32.code === "not_connected", shared32);
  const link32 = () => inW(W1, () => setMemberSecret(memberOwner("u1"), "github_token", "", { secret: "not-a-real-credential-u1" }, "u1"));
  await link32();
  const a32 = await ask(r32.id, "github_list_issues", ""), other32 = [await decide(a32.approvalId, U2, "once"), await decide(a32.approvalId, lively("sp"), "once"), await decide(a32.approvalId, lively("boss"), "once")], ok32 = await decide(a32.approvalId, U1, "conversation");
  chk("★ A16 물음은 본인에게만 · «계속» 이 없다 · 책임자도 관리자도 대신 정하지 못한다", a32.effect === "approval_required" && J(a32.approvers.map((x) => x.memberId)) === J(["u1"]) && J(a32.choices) === J(["once", "conversation", "deny"]) && /«이슈 목록»/.test(a32.title) && other32.every((x) => x.status === "not_allowed") && ok32.status === "granted", [a32, other32, ok32]);
  const g32 = await token(r32.id), before32 = await listed(t32), after32 = await listed(g32), sent = (await mcp(g32, "tools/call", { name: "github_list_issues", arguments: {} })).result?.content?.[0]?.text ?? "";
  const tool32 = (await inW(W1, () => listEnabledProxyTools())).find((t) => t.name === "github_list_issues"), bare32 = await attempt(() => inW(W1, () => runHttpProxyTool(tool32, {}, r32.r.policy.identity.memberId)));
  chk("★ A16 허락한 뒤에는 정말 쓸 수 있다 — 빌려준 사람의 자격으로 나간다(에이전트 자신에게는 자격이 없다)", !before32.includes("github_list_issues") && after32.includes("github_list_issues") && /자격 없음/.test(bare32.msg ?? "") && sent.length > 0 && !/자격 없음|쓸 수 없습니다|권한/.test(sent), [sent, bare32.msg]);
  const rec32 = await mcp(g32, "tools/call", { name: "question_raise", arguments: { question: "이 이슈는 누가 맡나", reason: "unknown" } }), u2in = await open({ actor: U2, conv: "c32" }), again32 = await open({ conv: "c32" });
  chk("★ A16 빌린 계정으로 읽은 실행은 공용 기록에 적지 못한다 · 같은 스레드의 다른 사람에게는 열리지 않고, 본인의 다음 부탁에는 열린다", rec32.result?.isError === true && /개인 자료를 읽었습니다/.test(rec32.result.content[0].text) && !u2in.r.policy.tools.includes("github_list_issues") && again32.r.policy.tools.includes("github_list_issues"), [rec32.result, u2in.r.policy?.tools?.length]);
  await sql(W1, `UPDATE org_tool SET level = 'L1' WHERE name = 'github_list_issues'`);
  const wrote = await mcp(g32, "tools/call", { name: "github_list_issues", arguments: {} });
  await sql(W1, `UPDATE org_tool SET level = NULL WHERE name = 'github_list_issues'`);
  const blank = await mcp(g32, "tools/call", { name: "github_list_issues", arguments: {} }), blankAsk = await ask((await open({ conv: "c33" })).id, "github_list_issues", "");
  await sql(W1, `UPDATE org_tool SET level = 'L0' WHERE name = 'github_list_issues'`);
  chk("★ A16 등급이 비어 있는 도구는 쓰는 도구로 본다 — 부르지도 청하지도 못한다", blank.result?.isError === true && /읽기만/.test(blank.result.content[0].text) && blankAsk.code === "not_found", [blank.result, blankAsk]);
  await inW(W1, () => deleteMemberSecret(memberOwner("u1"), "github_token", ""));
  const cut32 = await mcp(g32, "tools/call", { name: "github_list_issues", arguments: {} });
  await link32();
  chk("★ A16 허락한 뒤에 연결을 끊으면 다음 호출부터 막힌다", cut32.result?.isError === true && /연결을 끊었거나/.test(cut32.result.content[0].text), cut32.result);
  const gid32 = (await inW(W1, () => access.grantsFor("u1"))).find((g) => g.kind === "personal").id; await inW(W1, () => access.revokeGrant(gid32, "u1"));
  const gone32 = await mcp(g32, "tools/call", { name: "github_list_issues", arguments: {} });
  chk("★ A16 읽는 도구가 아니게 되면 막힌다 · 거두면 같은 토큰의 다음 호출부터 막힌다", wrote.result?.isError === true && /읽기만/.test(wrote.result.content[0].text) && gone32.result?.isError === true && /쓸 수 없습니다|끝났거나/.test(gone32.result.content[0].text), [wrote.result, gone32.result]);

  // ══════════ T 이어서 ══════════
  const r12 = await open({ conv: "c12" }), b12 = await ask(r12.id, "github_list_issues", "");
  await decide(b12.approvalId, U1, "once");
  const g12 = (await inW(W1, () => access.grantsFor("u1"))).find((g) => g.kind === "personal");
  const main12 = await token(r12.id), narrow = await token(r12.id, { grantId: g12.id });
  const nid = await inW(W1, () => verifyDbToken(narrow)), mid = await inW(W1, () => verifyDbToken(main12));
  chk("T1 좁은 토큰 — 빌려준 본인의 신원 · 그 도구 하나만 · 관리 권한 없음", nid.userId === "u1" && J(nid.toolCeiling) === J(["github_list_issues"]) && !nid.scopes.some((s) => s === "admin" || s === "runtime") && nid.run.grant === g12.id, nid);
  chk("★ T1 본 토큰은 계정을 빌려도 에이전트의 신원 그대로다", mid.userId === r12.r.policy.identity.memberId && mid.userId !== "u1" && mid.toolCeiling.includes("github_list_issues"), mid.toolCeiling);
  await sql(W1, `UPDATE org_tool SET level = 'L1' WHERE name = 'github_list_issues'`);
  const nWrote = await mcp(narrow, "tools/call", { name: "github_list_issues", arguments: {} });
  await sql(W1, `UPDATE org_tool SET level = 'L0' WHERE name = 'github_list_issues'`);
  chk("★ T1 좁은 토큰도 읽기만 한다", nWrote.result?.isError === true && /읽기만/.test(nWrote.result.content[0].text), nWrote.result);
  chk("T1 좁은 토큰으로 다른 일은 못 한다", (await rest(narrow, "GET", "/api/ui/knowledge/doc-u1")).status === 403);
  await inW(W1, () => access.revokeGrant(g12.id, "u1"));
  chk("★ T1 허용을 거두면 좁은 토큰이 바로 죽는다 · 거둔 허용으로 다시 굽지 못한다 · 본 토큰은 산다", (await inW(W1, () => verifyDbToken(narrow))) === null && (await attempt(() => token(r12.id, { grantId: g12.id }))).threw && (await reads(main12, "doc-open")) !== null);

  const r13 = await open({ conv: "c13" }), t13 = await token(r13.id);
  chk("T2 도는 중 — 처음에는 된다", (await reads(t13, "doc-open")) === "열린 본문");
  await define(W1, { key: "liv", tools: ["knowledge_search"] });
  const cut = await rest(t13, "GET", "/api/ui/knowledge/doc-open");
  chk("★ T2 손발에서 빼면 앞서 구운 토큰의 다음 호출부터 거절", cut.status === 403 && cut.json?.code === "not_in_ceiling", cut);
  await define(W1, { key: "liv", tools: ["knowledge_search", "knowledge_get", "knowledge_grep"] });
  chk("T2 되돌리면 다시 된다", (await reads(t13, "doc-open")) === "열린 본문");
  const rule = (who, r) => inW(W1, () => setHarnessRule({ kind: "tool", id: "knowledge_get", subject: who }, r, null, { actor: "boss" }));
  await rule({ kind: "agents", id: "" }, "forbid");
  const banned = await rest(t13, "GET", "/api/ui/knowledge/doc-open"), askBanned = await ask(r13.id, "knowledge_get", "");
  chk("★ T2 워크스페이스가 금지로 배정하면 다음 호출부터 거절 · 청해도 열리지 않는다", banned.status === 403 && askBanned.effect === "deny" && askBanned.code === "forbidden", [banned, askBanned]);
  const humanRead = await rest(human, "GET", "/api/ui/knowledge/doc-open");
  await rule({ kind: "agents", id: "" }, null);
  chk("T2 에이전트에게 한 금지는 사람에게 걸리지 않는다", humanRead.status === 200, humanRead);
  await define(W1, { key: "liv", stage: "paused" });
  const stopped = await rest(t13, "GET", "/api/ui/knowledge/doc-open");
  await define(W1, { key: "liv", stage: "working" });
  chk("T2 멈추면 다음 호출부터 거절", stopped.status === 401 || stopped.status === 403, stopped);

  const dm = await open({ audience: D1, conv: "d2" }), dmTok = await token(dm.id);
  chk("P3 1:1 · 동의한 본인 — 자기 글을 읽는다 · 다른 사람 글은 못 읽는다", dm.r.policy.identity.memberId === "u1" && (await reads(dmTok, "doc-u1")) === "W1 의 비공개 본문" && (await reads(dmTok, "doc-u2")) === null);
  const livId = Number((await sql(W1, `SELECT id FROM agent WHERE key='liv'`))[0].id);
  await inW(W1, () => setPersonalUse(livId, "u1", false));
  const revoked = await rest(dmTok, "GET", "/api/ui/knowledge/doc-u1"), dmRe = await open({ run: dm.id, audience: D1, conv: "d2" });
  chk("★ T2 동의를 거두면 다음 호출부터 거절 · 이어 하면 에이전트 신원으로 내려간다", revoked.status === 403 && revoked.json?.code === "consent_revoked" && dmRe.r.policy.identity.kind === "agent", [revoked, dmRe.r.policy?.identity]);
  const BOSS = { ...U1, externalId: "U0000099", memberId: "boss" }, DB1 = { scope: "person", placeKey: "slack:dm:D0000099", memberId: "boss", hasExternal: false };
  await inW(W1, () => setPersonalUse(livId, "boss", true));
  const bossDm = await open({ actor: BOSS, audience: DB1, conv: "d9" }), bossId = await inW(W1, async () => verifyDbToken(await token(bossDm.id)));
  const bossAdmin = await rest(await token(bossDm.id), "GET", "/api/ui/org/audit");
  chk("★ T1 관리자와의 1:1 — 관리자의 글은 읽지만 관리 권한은 실리지 않는다", bossDm.r.policy.identity.memberId === "boss" && !bossId.scopes.some((s) => s === "admin" || s === "runtime") && bossAdmin.status === 403, [bossId.scopes, bossAdmin.status]);
  const plain = await attempt(() => inW(W1, () => mintToken({ userId: "u1", memberId: "u1", scopes, toolCeiling: ["knowledge_get"], label: "x" }, "pgt")));
  const noTtl = await attempt(() => inW(W1, () => mintToken({ userId: "u1", memberId: "u1", scopes, toolCeiling: ["knowledge_get"], runRef: { ws: W1, run: "r1" }, label: "x" }, "pgt")));
  chk("T3 사람의 토큰에 실행 없이 상한만 거는 것 · 만료 없는 실행 토큰은 굽지 않는다", plain.threw && noTtl.threw, [plain, noTtl]);

  // ══════════ R1 기록 신원 · 판정함 ══════════
  const rec = await open({ conv: "c20" }), recTok = await token(rec.id);
  const q1 = await rest(recTok, "POST", "/api/ui/record/beliefs", {}), brief = await rest(recTok, "GET", "/api/ui/record/agents/liv/brief"), other = await rest(recTok, "GET", "/api/ui/record/agents/closed/brief");
  chk("R1 도는 실행은 그 에이전트로 — 자기 글을 읽고 다른 에이전트로는 못 부른다", brief.status === 200 && other.status === 400, [brief.status, other, q1.status]);
  const heard = [];
  inW(W1, () => P.onApprovalRequested(async (id, a) => { heard.push([id, a.approvalId]); }));
  const viaTool = await mcp(recTok, "tools/call", { name: "access_request", arguments: { capability: "knowledge_get", resource: "knowledge:doc-u1", reason: "정리에 필요합니다" } });
  const shown = JSON.parse(viaTool.result?.content?.[0]?.text ?? "{}");
  chk("R1 에이전트가 도구로 청하면 실행 코어가 듣고, 에이전트에게는 기다리라고 답한다", shown.effect === "approval_required" && heard.length === 1 && heard[0][0] === rec.id && heard[0][1] === shown.approval_id && /여기서 이 턴을 마친다/.test(shown.note), [viaTool.text, heard]);
  const decided = [];
  access.onAccessDecided(async (id, a, out) => { decided.push([id, a, out.status]); });
  const inbox = await inW(W1, () => access.pendingFor("u1")), inboxU2 = await inW(W1, () => access.pendingFor("u2"));
  chk("R1 판정함 — 정할 사람에게만 보인다", inbox.some((x) => x.approvalId === shown.approval_id && x.agent.key === "liv") && !inboxU2.some((x) => x.approvalId === shown.approval_id), [inbox.map((x) => x.approvalId), inboxU2.map((x) => x.approvalId)]);
  const viaAi = await rest(human, "POST", "/api/ui/record/access/decide", { approval_id: shown.approval_id, choice: "once" }), viaRun = await rest(recTok, "POST", "/api/ui/record/access/decide", { approval_id: shown.approval_id, choice: "once" });
  chk("★ R1 세션의 AI(화면이 아닌 요청) · 에이전트의 토큰으로는 정하지 못한다", viaAi.status === 403 && viaAi.json?.code === "human_only" && viaRun.status === 403, [viaAi, viaRun]);
  const fromWeb = await inW(W1, () => access.decideFromInbox(shown.approval_id, "u1", "once"));
  chk("R1 판정함에서 정하면 실행 코어에 알린다", fromWeb.status === "granted" && decided.length === 1 && decided[0][0] === rec.id && decided[0][2] === "granted", [fromWeb, decided]);
  const late = await ask(rec.id, "source_get", "");
  await inW(W1, () => P.closeRun(rec.id, "cancelled"));
  const stale = await decide(late.approvalId, lively("sp2"), "once"), afterClose = await rest(recTok, "GET", "/api/ui/record/agents/liv/brief");
  chk("★ R1 끝난 실행의 버튼은 지난 요청이다 · 끝난 실행은 기록도 못 읽고 못 적는다", stale.status === "expired" && afterClose.status === 401, [stale, afterClose.status]);

  // ══════════ L 구성원과 같은 기본 도구 — 기본 에이전트는 새로 들어온 구성원의 AI 가 기본으로 쓰는 것을 함께 쓴다(member-tools.ts) ══════════
  const { createProject } = await import(`${D}/v6/project-store.js`), { createProjectList } = await import(`${D}/v6/list-store.js`), { createCategory } = await import(`${D}/v6/category-store.js`);
  const EVERYDAY = ["session_resources", "project_list_v6", "project_get_v6", "project_create_v6", "task_create_v6", "task_set_status_v6", "knowledge_save", "source_list", "team_list", "org_members", "cron_list", "org_pipeline_overview"];
  // #6685 자기 실행의 자원 조절만 허용한다. 사람의 작업 세션은 열어 주지 않는다.
  const PERSON_ONLY = /^(me_|session_(?!resources$)|browser_|vault_|app_|store_|run_|delegate_|broker_|agent_job_|preview_env_|workspace_|bridge_|notify_|slack_)|(_delete|_purge|_trash|_restore|_remove|_upsert)(_v6)?$|^(cron_set|cron_run_now|category_create|category_update|nas_manage|project_set_(members|access)_v6|org_[a-z_]+_set)$/;
  const rl1 = await open({ ws: W2, conv: "l1", run: "l1" });
  chk("★ L1 켬이 기본이다 — 아무것도 하지 않은 워크스페이스의 리브가 프로젝트 · 태스크 · 지식 쓰기 · 자료 · 사람 목록 · 설정 보기까지 가진다", EVERYDAY.every((t) => rl1.r.policy.tools.includes(t)) && !["file_url", "knowledge_set_wiki", "knowledge_set_lifecycle", "project_archive_v6"].some((t) => rl1.r.policy.tools.includes(t)), EVERYDAY.filter((t) => !rl1.r.policy?.tools?.includes(t)));
  chk("★ L1 지우기 · 누가 보는지 · 설정 바꾸기 · 본인의 것 · 바깥에 쓰기 · 다른 실행 띄우기는 없다", !rl1.r.policy.tools.some((t) => PERSON_ONLY.test(t)), rl1.r.policy.tools.filter((t) => PERSON_ONLY.test(t)));
  await inW(W1, () => upsertMember({ id: "newbie", display_name: "새 사람" }, "pgt")); await inW(W1, () => upsertMember({ id: "visitor", display_name: "손님", role: "guest" }, "pgt"));
  await own.query(`UPDATE org_member SET role = 'guest', grants = '{}'::jsonb WHERE id = 'visitor'`);   // 이 시험은 구성원 표가 워크스페이스 공용이라 저장 함수가 역할 칸을 못 찾는다
  const peopleTok = (await inW(W1, () => mintToken({ userId: "newbie", memberId: "newbie", scopes: ["items", "context", "memory", "code", "db"], followMemberScopes: true, expiresInSec: 600, label: "새 사람의 세션" }, "pgt"))).token, theirs = await listed(peopleTok);
  await define(W1, { key: "liv", like_member: true, requesters: [{ kind: "all" }, { kind: "external" }] });
  const rl2 = await open({ conv: "l2" }), tl2 = await token(rl2.id), RUN_ONLY = ["access_request", "conversation_ask"], over = rl2.r.policy.tools.filter((t) => !theirs.includes(t) && !RUN_ONLY.includes(t));
  chk("★ L1 새 구성원의 AI 에게 없는 도구는 하나도 갖지 않는다", theirs.length > 300 && over.length === 0, [theirs.length, over]);
  const area = await inW(W1, () => createProjectList({ name: "시험 영역" }, { actor: "boss" })); await inW(W1, () => createCategory({ key: "ltest", name: "시험" }, { actor: "boss" }));
  const callIt = async (tok, name, args) => { const x = (await mcp(tok, "tools/call", { name, arguments: args })).result, text = x?.content?.[0]?.text ?? ""; let json = null; try { json = JSON.parse(text); } catch { /* 글 */ } return { ok: !!x && !x.isError, text, json }; };
  const listedP = await callIt(tl2, "project_list_v6", {}), madeP = await callIt(tl2, "project_create_v6", { name: "리브가 만든 것", list_id: area.id }), pid = Number(madeP.json?.project?.id), madeT = await callIt(tl2, "task_create_v6", { projectId: pid, name: "할 일 하나" });
  (await import(`${D}/v6/visibility.js`)).invalidateVisibilityCache();
  const seen2 = await inW(W1, async () => [(await access.resourceSeenBy(`project:${pid}`, "u1")).ok, (await access.resourceSeenBy(`project:${pid}`, "u2")).ok]), by2 = (await sql(W1, `SELECT created_by FROM project WHERE id = $1`, [pid]))[0]?.created_by;
  const askArchive = await ask(rl2.id, "project_archive_v6", "");
  chk("★ L1 저절로 주지 않는 것은 책임자에게 청할 수 있다", askArchive.effect === "approval_required" && J(askArchive.approvers.map((x) => x.memberId)) !== J(["u1"]), askArchive);
  chk("★ L2 허락 없이 정말 된다 — 목록을 보고, 프로젝트와 태스크를 제 이름으로 만든다", listedP.ok && madeP.ok && madeT.ok && by2 === rl2.r.policy.agent.memberId, [listedP.ok, madeP.ok, madeT.text.slice(0, 300), by2]);
  chk("★ L2 에이전트가 만든 프로젝트는 맡긴 사람도 · 다른 구성원도 본다(#5827 — 에이전트가 한 일은 모두 본다)", J(seen2) === J([true, true]), seen2);
  const savedK = await callIt(tl2, "knowledge_save", { name: "liv-saved", title: "리브가 적은 것", body_md: "본문입니다", category: "ltest", type: "reference" });
  chk("L2 지식을 적으면 부탁한 사람이 읽을 수 있다", savedK.ok && (await inW(W1, () => access.resourceSeenBy("knowledge:liv-saved", "u1"))).ok, savedK.text.slice(0, 300));
  const GUEST = { ...U1, externalId: "U0000G01", memberId: "visitor", displayName: "손님" }, rl3 = await open({ conv: "l3", actor: GUEST }), rl4 = await open({ conv: "l4", actor: U3_COLLEAGUE }), rl5 = await open({ conv: "l5", actor: U1_MATCHED });
  chk("★ L3 맡긴 사람이 손님(보기만)이면 보는 것만 — 에이전트를 시켜 제 권한을 넘지 못한다", ["project_list_v6", "knowledge_search"].every((t) => rl3.r.policy.tools.includes(t)) && !["knowledge_save", "task_create_v6", "project_create_v6", "cron_list", "org_pipeline_overview", "repo_file"].some((t) => rl3.r.policy.tools.includes(t)), ["project_list_v6", "knowledge_search", "knowledge_save", "task_create_v6", "project_create_v6", "cron_list", "org_pipeline_overview", "repo_file"].filter((t) => rl3.r.policy?.tools?.includes(t)));
  chk("★ L4 가입하지 않은 동료가 맡기면 종전 그대로 — 지식 읽기 셋", J(rl4.r.policy.tools.filter((t) => /^(knowledge|project|task|source|org|cron)_/.test(t))) === J(["knowledge_get", "knowledge_grep", "knowledge_search"]), rl4.r);
  chk("L5 이메일로만 이어진 구성원이 맡겨도 같다 — 쓰는 것은 에이전트의 권한이다", rl5.r.policy.identity.kind === "agent" && EVERYDAY.every((t) => rl5.r.policy.tools.includes(t)), rl5.r.policy?.tools?.length);
  const tlg = await token(rl3.id); await inW(W1, () => upsertMember({ id: "visitor", state: "inactive" }, "pgt"));
  const cutG = await callIt(tlg, "project_list_v6", {}); await inW(W1, () => upsertMember({ id: "visitor", state: "active" }, "pgt"));
  chk("★ L3 도는 중에 맡긴 사람이 나가면 다음 호출부터 막힌다", !cutG.ok && /쓸 수 없습니다|not found/.test(cutG.text), cutG.text);

  // ── L6 워크스페이스가 정한 것을 사람과 함께 따른다 ──
  const has6 = async () => { const r = await open({ conv: `l6-${n}` }); return (t) => r.r.policy.tools.includes(t); };
  await sql(W1, `INSERT INTO org_tool(name, kind, enabled) VALUES ('project_search', 'builtin', false)`);
  await inW(W1, () => setHarnessRule({ kind: "tool", id: "source_list", subject: { kind: "people", id: "" } }, "forbid", null, { actor: "boss" })); await inW(W1, () => setHarnessRule({ kind: "tool", id: "org_members", subject: { kind: "agent", id: "liv" } }, "off", null, { actor: "boss" }));
  await inW(W1, () => setHarnessRule({ kind: "tool", id: "task_create_v6", subject: { kind: "agent", id: "liv" } }, "forbid", null, { actor: "boss" }));
  const hasA6 = await has6(), rl6 = await open({ conv: "l6x" }), askOff = await ask(rl6.id, "org_members", ""), askBan = await ask(rl6.id, "task_create_v6", ""), late6 = await callIt(tl2, "task_create_v6", { projectId: pid, name: "금지 뒤" });
  chk("★ L6 워크스페이스가 끈 도구 · 사람 전체에게 막은 도구 · 이 에이전트에게 끈 것 · 금지한 것은 기본에서 빠진다", !["project_search", "source_list", "org_members", "task_create_v6"].some(hasA6) && hasA6("project_list_v6"), ["project_search", "source_list", "org_members", "task_create_v6"].map(hasA6));
  chk("★ L6 끈 것은 청할 수 있고 금지한 것은 청하지도 못한다 · 이미 구운 토큰도 다음 호출부터 막힌다", askOff.effect === "approval_required" && askBan.effect === "deny" && askBan.code === "forbidden" && !late6.ok, [askOff, askBan, late6.text]);
  await sql(W1, `DELETE FROM org_tool WHERE name = 'project_search'`); for (const [t, k, i] of [["source_list", "people", ""], ["org_members", "agent", "liv"], ["task_create_v6", "agent", "liv"]]) await inW(W1, () => setHarnessRule({ kind: "tool", id: t, subject: { kind: k, id: i } }, null, null, { actor: "boss" }));
  chk("L6 되돌리면 다시 생긴다", (await has6())("task_create_v6") && (await has6())("source_list"));

  // ── L7 바깥 앱 — 워크스페이스의 공용 자격으로 읽는 것만 ──
  const { GATEWAY_OWNER: GW, deleteMemberSecret: dropSecret } = await import(`${D}/org/credentials/member-secret-store.js`), EXT = "github_list_issues";
  await inW(W1, () => dropSecret(memberOwner("u1"), "github_token", ""));
  const none7 = (await has6())(EXT); await inW(W1, () => setMemberSecret(GW, "github_token", "", { secret: "not-a-real-credential-shared" }, "boss"));
  const r7l = await open({ conv: "l7" }), tl7 = await token(r7l.id), call7 = await callIt(tl7, EXT, {}), ask7 = await ask(r7l.id, EXT, ""), priv7 = (await sql(W1, `SELECT private_owner FROM agent_run_policy WHERE run_id = $1`, [r7l.id]))[0].private_owner;
  chk("★ L7 워크스페이스에 바깥 앱이 이어지면 저절로 따라온다 — 공용 자격으로 나가고, 누구의 계정도 빌리지 않는다", !none7 && r7l.r.policy.tools.includes(EXT) && !/자격 없음|쓸 수 없습니다/.test(call7.text) && ask7.effect === "allow" && priv7 === null, [none7, call7.text, ask7, priv7]);
  await sql(W1, `UPDATE org_tool SET level = 'L2' WHERE name = $1`, [EXT]); const w7 = (await has6())(EXT), late7 = await callIt(tl7, EXT, {}); await sql(W1, `UPDATE org_tool SET level = 'L0' WHERE name = $1`, [EXT]);
  chk("★ L7 바깥에 쓰는 도구가 되면 빠지고, 이미 구운 토큰으로도 못 쓴다", !w7 && !late7.ok, [w7, late7.text]);
  await inW(W1, async () => setPersonalUse(rl2.r.policy ? Number((await itemsPool.query(`SELECT id FROM agent WHERE key='liv'`)).rows[0].id) : 0, "u1", true));
  const mine7a = await open({ audience: D1, conv: "l7d" }); await inW(W1, () => setMemberSecret(memberOwner("u1"), "github_token", "", { secret: "not-a-real-credential-u1" }, "u1")); const mine7b = await open({ audience: D1, conv: "l7e" });
  chk("★ L7 본인 권한으로 도는 1:1 — 본인이 그 앱을 이어 두었으면 저절로 쓰지 않는다(본인 계정은 본인이 허락한 때만)", mine7a.r.policy.identity.kind === "member" && mine7a.r.policy.tools.includes(EXT) && !mine7b.r.policy.tools.includes(EXT), [mine7a.r.policy?.identity, mine7b.r.policy?.identity]);
  chk("★ L7 1:1 에서 적는 도구는 여전히 본인에게 묻는다", !["knowledge_save", "task_create_v6"].some((t) => mine7b.r.policy.tools.includes(t)) && ["project_list_v6", "org_members"].every((t) => mine7b.r.policy.tools.includes(t)));
  await sql(W1, `INSERT INTO org_mcp_server(name, transport, url, enabled, mode, scope, level, tools_snapshot, auth_mode, auth_kind) VALUES
    ('wiki', 'http', 'https://unreachable.invalid/mcp', true, 'proxy', 'items', 'L1', '[{"name":"search_pages"},{"name":"create_page"},{"name":"frobnicate"}]', NULL, NULL),
    ('mine', 'http', 'https://unreachable.invalid/mcp', true, 'proxy', 'items', 'L1', '[{"name":"list_things"}]', 'oauth', 'wiki_oauth'), ('off', 'http', 'https://unreachable.invalid/mcp', false, 'proxy', 'items', 'L1', '[{"name":"list_off"}]', NULL, NULL)`);
  await inW(W1, () => setMemberSecret(GW, "wiki_oauth", "", { secret: "not-a-real-credential-oauth" }, "boss"));   // 공용 칸에 자격이 있어도 사람마다 로그인하는 서버는 부를 때 그 칸을 쓰지 않는다
  const rl8 = await open({ conv: "l8" }), tl8 = await token(rl8.id), ext8 = rl8.r.policy.tools.filter((t) => t.startsWith("ext__")), call8 = await callIt(tl8, "ext__wiki__search_pages", {});
  chk("★ L8 외부 도구 서버도 같다 — 켜진 서버의 읽는 도구만 · 사람마다 로그인하는 서버는 빼고", J(ext8) === J(["ext__wiki__search_pages"]) && /프록시 호출 실패/.test(call8.text), [ext8, call8.text]);
  await sql(W1, `DELETE FROM org_mcp_server WHERE name IN ('wiki','mine','off')`);

  // ── L9 켜고 끄기 ──
  const selfOff = await callIt(await token((await open({ conv: "l9a" })).id), "agent_define", { key: "liv", like_member: false, reason: "덜 쓰겠습니다" }), still9 = (await has6())("project_list_v6");
  chk("★ L9 에이전트가 스스로 바꾸지 못한다 — 책임자의 판정을 기다린다", selfOff.ok && selfOff.json?.status === "proposed" && still9, [selfOff.text.slice(0, 300), still9]);
  const wrongOne = await attempt(() => define(W1, { key: "closed", like_member: true })), notBool = await attempt(() => define(W1, { key: "liv", like_member: "yes" }));
  chk("L9 다른 에이전트에는 없다 · 켜고 끄는 값만 받는다", wrongOne.threw && /기본 에이전트에서만/.test(wrongOne.msg) && notBool.threw, [wrongOne.msg, notBool.msg]);
  const closedRun = await open({ conv: "l9b", agent: "closed" }), offNow = await define(W1, { key: "liv", like_member: false }), off9 = await has6(), view9 = (await sql(W1, `SELECT payload FROM change_request WHERE kind = 'agent_change' AND payload->'patch' ? 'like_member' AND status = 'applied' ORDER BY id DESC LIMIT 1`))[0]?.payload;
  chk("★ L9 끄면 손발에서 고른 것만 · 무엇을 바꿨는지 앞의 값과 함께 남는다 · 다른 에이전트는 늘 종전 그대로", offNow.status === "applied" && !off9("project_list_v6") && off9("knowledge_search") && view9?.before?.like_member === true && !closedRun.r.policy.tools.includes("project_list_v6"), [offNow, view9, closedRun.r.policy?.tools?.length]);
  await define(W1, { key: "liv", like_member: true });

  // ── L11 볼 수 없는 자료 — «없다» 고 답하게 두지 않는다 ──
  const secret11 = await inW(W1, () => createProject({ name: "하나의 비공개 일", invite_only: true }, { actor: "u1" })), rl11 = await open({ conv: "l11" }), tl11 = await token(rl11.id), sid = Number(secret11.id);
  const blind = await callIt(tl11, "project_get_v6", { id: sid }), ghost = await callIt(tl11, "project_get_v6", { id: 987654 }), askIt = await want(tl11, { capability: "project_get_v6", resource: `project:${sid}`, reason: "태스크 수를 세려고 합니다" });
  chk("★ L11 네 권한으로 보이지 않는다고 알리고 청하라고 한다 · 있는 것과 없는 것의 답이 같은 꼴이다", !blind.ok && /access_request/.test(blind.text) && blind.text.replaceAll(String(sid), "N") === ghost.text.replaceAll("987654", "N"), [blind.text, ghost.text]);
  await decide((await sql(W1, `SELECT 'a' || id AS id FROM agent_access_request WHERE run_id = $1`, [rl11.id]))[0]?.id, U1, "once"); const open11 = await callIt(await token(rl11.id), "project_get_v6", { id: sid });
  chk("★ L11 본인이 허락하면 그 프로젝트만 읽는다", askIt.effect === "approval_required" && open11.ok && /하나의 비공개 일/.test(open11.text), [askIt, open11.text.slice(0, 200)]);
} catch (e) {
  fail++;
  console.error("FAIL 예외 —", e?.stack || e);
} finally {
  if (server) await new Promise((r) => server.close(() => r()));
  await itemsPool?.end().catch(() => {});
  await own?.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.query(`DROP ROLE IF EXISTS ${ROLE}`).catch(() => {});
  await su.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
