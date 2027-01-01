// 시험 전용 — 실행 정책 시험의 준비(#6666). access-policy(정책 · 권한 요청 · 부를 때의 검사)와 confirm-tools(본인 확인)가 함께 쓴다.
//  매니지드와 같은 조건을 만든다: 비특권 앱 역할 · 강제 행 보안 · 워크스페이스 둘. 진짜 토큰 검증기 · 진짜 REST 와 /mcp 로 부른다. 사람과 자리는 공통 예시(agent-runtime/examples)의 것이다.
import "../../../scripts/test-apps-root.mjs";
import "../../../scripts/test-tmux-isolation.mjs";
import pg from "pg";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import express from "express";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
export const J = JSON.stringify;

/** 선택 앱을 켠 웍스의 도구와 승인을 검증할 때만 설치한다. */
export async function enableBuilder(chk) {
  const { appIsOn } = await import(`${D}/apps/builtin-servers.js`);
  const { seedBuiltinApps } = await import(`${D}/apps/seed.js`);
  chk("새 웍스는 앱빌더가 꺼져 있다", !(await appIsOn("builder")));
  await seedBuiltinApps(undefined, undefined, { only: ["builder"] });
  chk("앱빌더를 선택하면 설치되고 켜진다", await appIsOn("builder"));
}

/** 시험 하나를 돌린다 — 이름마다 제 데이터베이스를 만들고, 끝나면 지운다. 시작할 때 W1 의 기본 에이전트는 손발을 하나하나 고른 상태다(like_member 꺼짐 · 책임자 sp). */
export async function policyWorld(name, body, { withBuiltinTools = false, older = null } = {}) {
  const BASE = process.env.ITEMS_DATABASE_URL;
  if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
  const DB = `lively_pgt_${name}_6666`;
  const ROLE = `lvly_app_${DB}`, ROLE_PW = "pgt-access";   // org/tenancy/activate.ts appRoleName(current_database()) 과 같은 이름 — 정책이 이 역할에 걸린다
  const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-6666-ap-"));
  process.env.TERMINAL_ROOT_PERSONAL = path.join(TMP, "personal");
  process.env.TERMINAL_ROOT_SHARED = path.join(TMP, "shared");
  process.env.CONNECTOR_SECRET_KEY ??= "6666".repeat(16);
  const dsnFor = (db, role) => { const u = new URL(BASE); u.pathname = "/" + db; if (role) { u.username = role; u.password = ROLE_PW; } return u.toString(); };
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
    /** 부팅 때와 같이 표를 만들고 고친다. */
    const upgrade = async (build = D) => {
      execFileSync(process.execPath, ["--input-type=module", "-e", `
        const { initAllSchemas } = await import(${J(`${build}/boot/schemas.js`)}); await initAllSchemas({ quiet: true });
        const { ensureTenantPolicies } = await import(${J(`${build}/org/tenancy/activate.js`)}); await ensureTenantPolicies();
        process.exit(0);`], { env: childEnv, stdio: ["ignore", "ignore", "inherit"], timeout: 300_000 });
      await own.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}`);
      await own.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE}`);
      await own.query(`GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${ROLE}`);
    };
    //  older — 새 판이 구판의 표를 만난 때. 구판 빌드(PGT_PREVIOUS_DIST)가 있으면 그것으로 만들고, 없으면 새 표에서 뒤에 더한 것을 떼는 문장(older)을 돌린다.
    const before = older && process.env.PGT_PREVIOUS_DIST;
    await upgrade(before ? pathToFileURL(before).href : D);
    if (older && !before) for (const text of older) await own.query(text);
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
    if (withBuiltinTools) await (await import(`${D}/apps/builtin-tools.js`)).joinAppTools();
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
    //  앞부분은 손발을 하나하나 고른 에이전트의 규칙을 잰다 — 그래서 셋 다 구성원의 기본 도구를 끈다. 켠 상태는 L 묶음이 재고, 아무것도 정하지 않은 에이전트가 켬인 것은 plain 과 W2 에서 본다(#6818).
    await define(W1, { key: "liv", sponsor_member: "sp", like_member: false });
    await define(W1, { key: "closed", name: "좁은 에이전트", sponsor_member: "sp", charter_md: "몇 사람의 일", like_member: false, requesters: [{ kind: "member", id: "u1" }] });
    await define(W1, { key: "open-out", name: "바깥도 받는 에이전트", sponsor_member: "sp", charter_md: "답한다", like_member: false, requesters: [{ kind: "all" }, { kind: "external" }] });
    await define(W1, { key: "plain", name: "손대지 않은 에이전트", sponsor_member: "sp", charter_md: "맡은 일을 한다" });
    //  에이전트의 구성원 역할 — 운영에서는 만들 때 «구성원» 역할이 붙는다. 이 시험은 워크스페이스 둘을 한 DB 에 두는데, 구성원 줄은 신원 전역 자리에 있고
    //   역할을 적는 문장(members.upsertMember)은 지금 워크스페이스의 줄만 고쳐서 비어 있다. 손으로 준다(역할이 있어야 하네스 설정을 본다).
    await own.query(`UPDATE org_member SET role = 'member', grants = '{}'::jsonb WHERE kind = 'agent'`);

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
    const rest = async (tok, method, p, body, ws = W1, session) => {
      const res = await fetch(`${at}${p}`, { method, headers: { authorization: `Bearer ${tok}`, "x-t": ws === W2 ? "2" : "1", ...(session ? { "x-lively-session": session } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? J(body) : undefined });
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
    /** 그 토큰으로 도구 하나를 부른다 — 되었나 · 글 · JSON. */
    const callIt = async (tok, name, args) => { const x = (await mcp(tok, "tools/call", { name, arguments: args })).result, text = x?.content?.[0]?.text ?? ""; let json = null; try { json = JSON.parse(text); } catch { /* 글 */ } return { ok: !!x && !x.isError, text, json }; };

    await body({ D1, P, T1, U1, U1_MATCHED, U2, U3_COLLEAGUE, U4_EXTERNAL, W1, W2, access, ask, at, attempt, callIt, chk, decide, define, ensureDefaultAgent, inW, itemsPool, lively, mcp, mintToken, open, own, reads, record, requestAccess, rest, sameAudience, scopes, setAgentRecordEnabled, setHarnessRule, setPersonalUse, sql, token, upgrade, upsertMember, verifyDbToken });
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
}
