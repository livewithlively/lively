// 에이전트 신원(#5827 1단계 · 대표 결정 2026-12-02) — 에이전트는 자기 신원(구성원 종류 agent)으로 일한다. 실제 Postgres 필요(run-tests --pg 가 자동 수집).
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/agent-identity.pg-test.mjs
//
//  이게 틀리면: 에이전트가 책임자 · 요청자의 권한을 빌리거나(관리자 권한 포함), 요청 관계 밖 사람이 에이전트를 시키거나 이름을 빌려 기록하거나,
//   멈춘 에이전트의 손발이 계속 돌거나, 노출 경고가 원래 못 보는 자료를 0 으로 세거나, 롤 창에 에이전트 실행이 끊긴다.
//
//  사양 엣지 표(design/agent-identity-phase1.md §6 · §8 — 행 = 확인 하나 이상)
//   I1 만들기 반영 → 구성원(agent-<key> · kind agent · role member · 이름) · agent.member_id
//   I2 같은 id 의 사람이 이미 있음 → agent-<key>-2 · 사람은 그대로
//   I3 구성원 없는 옛 에이전트를 실행 → 구성원이 생긴다 · 두 번째는 그대로(멱등)
//   N1 구성원 없는 에이전트를 동시에 넷이 보장 → 모두 같은 구성원 · 그 구성원은 활성(진 쪽이 이긴 쪽 구성원을 끄지 않는다)
//   N5 이어진 구성원 행이 없어짐 → 다음 보장이 같은 id 로 다시 만든다 · 관리자 역할을 받아 있음 → 이름 바꾸기가 서고 역할은 구성원으로 내린다
//   I4 · S10 물러남 · 멈춤 → 구성원 inactive → 그 토큰 거절 · 되살리면 active → 토큰 통과
//   I5 이어진 구성원 — 관리자 역할 · 종류 바꾸기 · 지우기 · 사람용 토큰 발급 거절
//   S11 팀의 access_role(admin)로 들어온 관리 권한 — 사람에게는 실리고(배선) 에이전트 작업 토큰에서는 빠진다(scope · 권한 — 하네스 설정은 보기만 남는다)
//   T1 에이전트 작업 토큰(작업 행 · 실제 배선 mintMcpToken) — appId 없음 · 상한 있음 · 신원 = 에이전트 구성원 · 작업 허락 통과(멈추면 409)
//   T2 사람 구성원 토큰에 상한 — 발급 거절 · 앱이 지워진 상한 토큰 행은 검증 거절
//   T3 상한 밖 도구는 403 · 안 도구는 통과
//   T4 상한 토큰으로 기록 도구(깨어날 때 받는 글) — 살아 있는 작업이면 c.agent = 그 에이전트(앱 동의 없이) · 작업이 없으면 거절
//   R1 앱이 부름 · 부를 수 있는 앱이 아님 → 받지 않는다
//   R2 앱이 부름 · 사람이 관계 밖 → 받지 않는다
//   R3 팀으로 준 관계 · 그 팀원 → 받음(신원 = 에이전트 구성원) · 책임자는 늘 받음
//   S1 요청 관계에 팀이 있으면 팀 편집이 권한 편집이다(anyTeamGrant)
//   Q1 기록(목적 · 믿음)을 팀 대상으로 열어도 팀 편집이 권한 편집이다(R4 F5) · 팀 인원 · 워크스페이스 인원은 사람만 센다(R4 F6)
//   Q2 에이전트가 주인인 members 목적은 그 에이전트가 본다(대상에 없어도) · 대상 밖 사람은 못 본다(R4 F2)
//   Q3 에이전트가 만든 프로젝트는 열린 채로(초대제를 달라고 해도) · 사람은 그대로(R4 F3)
//   Q4 책임자가 화면에서 열면 구성원 없는 에이전트의 구성원을 만든다 · 다른 사람이 열면 만들지 않는다(R4 F4)
//   Q5 노출 — 에이전트가 팀원인 비공개 프로젝트를 센다 · 책임자가 바뀌는 변경안 카드에도 노출(R4 F8 · F1)
//   S2 피드백 — 관계 밖 사람 거절 · 팀원 · 책임자 받음
//   N7 관계를 좁힌 뒤 실행 — 관계 밖이 된 사람의 미전달 피드백은 싣지 않는다 · 책임자 것은 싣는다
//   S4 앱 토큰(박히지 않음)의 기록 신원 — 구성원 연결과 관계없이 앱만으로 기록 담당을 정하지 않는다
//   N2 앱 토큰(박힘 — 배포 전 · 롤 창 · 옛 슬롯이 접수한 작업)의 기록 신원 — 구성원이 이어진 뒤에도 그 에이전트로 적는다 · 다른 앱에 묶인 에이전트는 거절
//   S9 책임자 · 요청 member 에 에이전트 구성원 — 거절
//   E1 에이전트만 팀 X · 요청 모두 → 지식 1 · 사람 = 팀 X 밖 사람 · 바로 받는 사람도 같다
//   E3 요청 = 팀 X(미리 보기) → 바로 받는 사람 = 책임자뿐 · 열린 자리 셈은 그대로
//   E2 지식 축을 끄면 지식은 세지 않는다
//   C1 요청 관계를 바꾸는 변경안 카드 — 요청 관계 문구 · 책임자가 열면 노출 한 줄(다른 사람에게는 없다)
//   F4 에이전트가 쓴 members 기록의 기본 대상 = 에이전트 구성원 + 책임자
//   F2 에이전트 실행은 이어받지 않는다(resume_run_id → 409 resume_not_resumable)
//   F3 책임자는 에이전트 실행을 본다(요청자가 에이전트 구성원이어도) · 다른 사람은 404
//   F10 이름 맵 — agents=1 이면 에이전트 구성원(kind agent) · 기본은 사람만
//   W1 롤 창 — member_id 칸이 없으면 신원 없이 돌리지 않고 잠시 뒤 다시 하게 한다 · 만들기는 선다
//   W2 롤 창 — requesters 칸이 없으면 만들기가 그 칸 없이 선다
import "../../../scripts/test-apps-root.mjs";
import "../../../scripts/test-tmux-isolation.mjs";
import pg from "pg";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import express from "express";
import { fileURLToPath } from "node:url";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_agent_identity_5827";
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-5827-ident-"));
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
const { upsertMember, getMember, removeMember } = await import(`${D}/org/store/members.js`);
const { mintToken, verifyDbToken } = await import(`${D}/org/store/tokens.js`);
const { BearerVerifier } = await import(`${D}/auth/bearer.js`);
const { registerWebUi } = await import(`${D}/web.js`);
const { buildToolCandidates } = await import(`${D}/capabilities/index.js`);
const { setToolCandidates } = await import(`${D}/mcp/mcp-surface.js`);
const { setAgentRecordEnabled } = await import(`${D}/v6/record/enabled.js`);
const { workBrief } = await import(`${D}/v6/record/work-brief.js`), { resolvePolicy } = await import(`${D}/v6/record/policy.js`), { currentWorkspaceId } = await import(`${D}/agent-runtime/ports.js`);
let runSeq = 0;
/** 그 에이전트가 이 부탁을 받나 — 실행 신원 또는 까닭. 부탁을 안 주면 그 에이전트 자신의 정해 둔 업무다. */
const runAs = async (key, by = null) => {
  const requester = by ? { actor: { system: "lively", externalId: by.who, kind: "person", memberId: by.who, standing: "member", assurance: "matched" }, trigger: "app_call", createdBy: null, appId: by.app } : { actor: { system: "lively", externalId: `agent:${key}`, kind: "automation", memberId: null, standing: "unknown", assurance: "none" }, trigger: "schedule", createdBy: null, appId: null };
  const r = await resolvePolicy({ workspaceId: currentWorkspaceId(), conversationId: null, runId: `pgt-${++runSeq}`, requester, agentKey: key, audience: { scope: "group", placeKey: by ? `lively:app:${by.app}` : `lively:work:${key}`, memberId: null, hasExternal: false }, mode: by ? "shared" : "autonomous" });
  return r.ok ? { memberId: r.policy.identity.memberId } : { refused: r.code, message: r.message };
};
const briefText = async (key) => (await workBrief({ agentKey: key, routine: null, trigger: "schedule", wokenBy: null })).brief;
const { ensureAgentMember } = await import(`${D}/v6/record/agent-member.js`);
const { anyTeamGrant } = await import(`${D}/v6/team-store.js`);
const { setVisAxes } = await import(`${D}/v6/visibility-axes.js`);
const { listDashMembers } = await import(`${D}/activity/store.js`);
const { recordCtxOf } = await import(`${D}/capabilities/record-identity.js`);
const { requireAppTool } = await import(`${D}/apps/principal.js`);
const { liveAgentJobDeps } = await import(`${D}/agent-jobs/live.js`);
const { seedBuiltinApps } = await import(`${D}/apps/seed.js`);
const { setBuiltinAppsRootForTest } = await import(`${D}/apps/builtin-root.js`);
const record = await import(`${D}/v6/record/index.js`);
setToolCandidates(buildToolCandidates());

let pass = 0, fail = 0;
process.on("unhandledRejection", (e) => { console.error(`FAIL 처리되지 않은 거절 — ${e?.message ?? e}`); process.exit(1); });
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : JSON.stringify(why ?? "")}`); } };
const attempt = async (fn) => { try { return { out: await fn() }; } catch (e) { return { threw: true, status: e?.status, code: e?.code ?? e?.body?.code, msg: String(e?.message ?? e) }; } };
const sql = async (text, params = []) => (await itemsPool.query(text, params)).rows;
const sha = (t) => crypto.createHash("sha256").update(t).digest("hex");
const OWNER = "ai-owner", SPONSOR = "ai-sponsor", OTHER = "ai-other", MATE = "ai-mate";
let server;

try {
  const scopes = ["items", "context", "memory"], adminScopes = [...scopes, "admin", "runtime"];
  //  사람은 로그인 신원이 있는 구성원이다(사람 수를 세는 한 벌 — WORKSPACE_PERSON_SQL). 노출 경고의 «워크스페이스 사람» 이 이 셋 + 관리자다.
  const login = (id) => [{ system: "lvly_account", external_id: id }];
  await upsertMember({ id: OWNER, display_name: "관리자", state: "active", scopes: adminScopes, identities: login(OWNER) }, "pgt");
  for (const [id, name] of [[SPONSOR, "책임자"], [OTHER, "다른 사람"], [MATE, "팀원"]]) await upsertMember({ id, display_name: name, state: "active", identities: login(id) }, "pgt");
  const FIX = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-5827-ident-builtin-"));
  fs.cpSync(path.join(REPO, "apps", "builtin", "agent-record"), path.join(FIX, "agent-record"), { recursive: true });
  setBuiltinAppsRootForTest(FIX);
  await setAgentRecordEnabled(true, "pgt", "pgt");
  await seedBuiltinApps(undefined, undefined, { only: ["agent-record"] });
  const web = { surface: "web", member: OWNER, admin: true };
  const define = (o) => record.call("agent_define", web, { sponsor_member: SPONSOR, charter_md: "시험", reason: "시험", apply: true, ...o });
  const memberRow = async (id) => (await sql(`SELECT id, kind, state, display_name, to_jsonb(m)->>'role' AS role FROM org_member m WHERE id = $1`, [id]))[0] ?? null;
  const linkOf = async (key) => (await sql(`SELECT member_id FROM agent WHERE key = $1`, [key]))[0]?.member_id ?? null;

  // ── I1 · I2 · I3 ──
  await define({ key: "id-a", name: "에이전트 가" });
  const a = { link: await linkOf("id-a"), m: await memberRow("agent-id-a") };
  chk("I1 만들기 반영 → 구성원 agent-<key>(종류 agent · 역할 구성원 · 이름 · 활성) · agent.member_id",
    a.link === "agent-id-a" && a.m?.kind === "agent" && a.m.role === "member" && a.m.state === "active" && a.m.display_name === "에이전트 가", a);
  await upsertMember({ id: "agent-id-b", display_name: "사람 b", state: "active" }, "pgt");
  await define({ key: "id-b", name: "에이전트 나" });
  const b = { link: await linkOf("id-b"), human: await memberRow("agent-id-b"), agent: await memberRow("agent-id-b-2") };
  chk("I2 같은 id 의 사람이 이미 있으면 agent-<key>-2 · 사람은 그대로", b.link === "agent-id-b-2" && b.human.kind === "human" && b.agent?.kind === "agent", b);
  await define({ key: "id-c", name: "에이전트 다" });
  await sql(`UPDATE agent SET member_id = NULL WHERE key = 'id-c'`);
  await sql(`DELETE FROM org_member WHERE id = 'agent-id-c'`);
  const c1 = await runAs("id-c"), c2 = await runAs("id-c");
  chk("I3 구성원 없는 옛 에이전트를 실행하면 구성원이 생긴다 · 두 번째는 같은 구성원(멱등)",
    c1.memberId === "agent-id-c" && c2.memberId === "agent-id-c" && (await linkOf("id-c")) === "agent-id-c" && (await memberRow("agent-id-c"))?.kind === "agent", { c1: c1.memberId, c2: c2.memberId });

  // ── N1 동시 보장 ──
  await define({ key: "id-n1", name: "동시" });
  await sql(`UPDATE agent SET member_id = NULL WHERE key = 'id-n1'`);
  await sql(`DELETE FROM org_member WHERE id = 'agent-id-n1'`);
  const n1a = (await sql(`SELECT id, key, name, stage FROM agent WHERE key = 'id-n1'`))[0];
  //  경쟁 창을 넓힌다 — 그 구성원의 넣기를 0.3초 늦춰, 넷 모두 «없음» 을 보고 같은 id 를 만들게 한다(늦추지 않으면 앞 호출이 먼저 넣어 경쟁이 거의 안 난다).
  await sql(`CREATE OR REPLACE FUNCTION pgt_slow_member() RETURNS trigger AS $f$ BEGIN PERFORM pg_sleep(0.3); RETURN NEW; END $f$ LANGUAGE plpgsql`);
  await sql(`CREATE TRIGGER pgt_slow_member BEFORE INSERT ON org_member FOR EACH ROW WHEN (NEW.id = 'agent-id-n1') EXECUTE FUNCTION pgt_slow_member()`);
  const n1 = await Promise.all([1, 2, 3, 4].map(() => ensureAgentMember(n1a)));
  await sql(`DROP TRIGGER pgt_slow_member ON org_member`);
  const n1m = await memberRow("agent-id-n1");
  chk("N1 동시에 넷이 보장 → 모두 같은 구성원 · 그 구성원은 활성(진 쪽이 이긴 쪽 구성원을 끄지 않는다)",
    new Set(n1).size === 1 && n1[0] === (await linkOf("id-n1")) && (await memberRow(n1[0]))?.state === "active", { n1, state: (await memberRow(n1[0]))?.state, n1m: n1m?.state });

  // ── N5 이어진 구성원이 없어짐 · 관리자 역할을 받아 있음 ──
  await sql(`DELETE FROM org_member WHERE id = 'agent-id-c'`);
  const n5 = await attempt(() => runAs("id-c"));
  const n5m = await memberRow("agent-id-c");
  await sql(`UPDATE org_member SET role = 'admin' WHERE id = 'agent-id-c'`);
  const n5r = await attempt(() => define({ key: "id-c", name: "에이전트 다(새 이름)" }));
  const n5m2 = await memberRow("agent-id-c");
  chk("N5 이어진 구성원 행이 없어지면 다음 보장이 같은 id 로 다시 만든다(활성 · 종류 agent) · 관리자 역할을 받아 있으면 이름 바꾸기가 서고 역할은 구성원으로",
    n5.out?.memberId === "agent-id-c" && n5m?.kind === "agent" && n5m?.state === "active" && !n5r.threw && n5m2?.role === "member" && n5m2?.display_name === "에이전트 다(새 이름)",
    { n5: n5.out?.memberId ?? n5, n5m, n5r: n5r.threw ? n5r.msg : "ok", role: n5m2?.role, name: n5m2?.display_name });

  // ── I4 · S10 · T1(토큰) ──
  const agentTok = (await mintToken({ userId: "agent-id-a", memberId: "agent-id-a", scopes, followMemberScopes: true, toolCeiling: ["agent_brief"], label: "agent-job:0" }, "pgt")).token;
  const v0 = await verifyDbToken(agentTok);
  await define({ key: "id-a", stage: "paused" });
  const vPaused = await verifyDbToken(agentTok), mPaused = await memberRow("agent-id-a");
  await define({ key: "id-a", stage: "working" });
  const vBack = await verifyDbToken(agentTok);
  await define({ key: "id-a", stage: "retired" });
  const vRetired = await verifyDbToken(agentTok);
  await define({ key: "id-a", stage: "working" });
  chk("T1 에이전트 작업 토큰 — appId 없음 · 상한 있음 · 신원 = 에이전트 구성원",
    v0?.userId === "agent-id-a" && v0.appId === null && JSON.stringify(v0.toolCeiling) === '["agent_brief"]', v0);
  chk("I4 · S10 멈춤 · 물러남이면 구성원이 꺼져 토큰이 바로 거절된다 · 되살리면 다시 통과",
    mPaused?.state === "inactive" && vPaused === null && vBack?.userId === "agent-id-a" && vRetired === null && (await verifyDbToken(agentTok))?.userId === "agent-id-a",
    { mPaused: mPaused?.state, vPaused, vBack: vBack?.userId, vRetired });

  // ── I5 이어진 구성원 지키기 ──
  const i5 = {
    admin: await attempt(() => upsertMember({ id: "agent-id-a", role: "admin" }, "pgt")),
    kind: await attempt(() => upsertMember({ id: "agent-id-a", kind: "human" }, "pgt")),
    remove: await attempt(() => removeMember("agent-id-a", "pgt")),
    token: await attempt(() => mintToken({ userId: "agent-id-a", memberId: "agent-id-a", scopes, label: "device-cli" }, "pgt")),
  };
  const aNow = await memberRow("agent-id-a");
  chk("I5 이어진 구성원 — 관리자 역할 · 종류 바꾸기 · 지우기 · 사람용 토큰 발급 모두 거절 · 구성원은 그대로",
    i5.admin.threw && /관리자/.test(i5.admin.msg) && i5.kind.threw && /종류/.test(i5.kind.msg) && i5.remove.threw && i5.token.threw && /작업 토큰/.test(i5.token.msg)
      && aNow?.kind === "agent" && aNow.role === "member", { i5, aNow });

  // ── T2 사람 구성원에 상한 ──
  const t2mint = await attempt(() => mintToken({ userId: SPONSOR, memberId: SPONSOR, scopes, toolCeiling: ["agent_brief"], label: "x" }, "pgt"));
  const appTok = (await mintToken({ userId: SPONSOR, memberId: SPONSOR, scopes, appId: "agent-record", toolCeiling: ["agent_brief"], label: "app:agent-record" }, "pgt")).token;
  await sql(`UPDATE auth_token SET app_id = NULL WHERE token_hash = $1`, [sha(appTok)]);
  chk("T2 사람 구성원 토큰에 상한 — 발급 거절 · 앱이 지워진 상한 토큰 행은 검증 거절", t2mint.threw && (await verifyDbToken(appTok)) === null, t2mint);

  // ── T3 상한 ──
  const t3 = { out: await attempt(() => requireAppTool(v0, "knowledge_save")), in: await attempt(() => requireAppTool(v0, "agent_brief")) };
  chk("T3 상한 밖 도구 403 · 안 도구 통과", t3.out.threw && t3.out.status === 403 && !t3.in.threw, t3);

  // ── S1 · R1 · R2 · R3 · S2 요청 관계 ──
  //  Q1 — 기록의 팀 대상만 있어도 팀 권한(아래 S1 이 «전에는 없었다» 를 보므로 넣었다 뺀다).
  const q1Before = await anyTeamGrant();
  await sql(`INSERT INTO record_audience(record_kind, record_id, subject_kind, subject_id) VALUES ('goal', 999999, 'team', '1')`);
  const q1With = await anyTeamGrant();
  await sql(`DELETE FROM record_audience WHERE record_id = 999999`);
  const s1Before = await anyTeamGrant();
  const tx = (await sql(`INSERT INTO team(key, name) VALUES ('tx', '팀 X') RETURNING id::text AS id`))[0].id;
  await sql(`INSERT INTO team_member(team_id, member_id) VALUES ($1::int, $2)`, [tx, MATE]);
  await define({ key: "id-r", name: "요청 관계", requesters: [{ kind: "team", id: tx }, { kind: "app", id: "agent-record" }] });
  chk("S1 요청 관계에 팀이 있으면 팀 편집이 권한 편집이다(전에는 아니었다)", s1Before === false && (await anyTeamGrant()) === true, { s1Before });
  const { listTeams } = await import(`${D}/v6/team-store.js`);
  const { countWorkspaceMembers, memberCounts } = await import(`${D}/org/tenancy/registry.js`);
  await sql(`INSERT INTO team_member(team_id, member_id) VALUES ($1::int, 'agent-id-a')`, [tx]);
  const txRow = (await listTeams()).find((t) => String(t.id) === String(tx));
  await sql(`DELETE FROM team_member WHERE team_id = $1::int AND member_id = 'agent-id-a'`, [tx]);
  const WS = "11111111-2222-3333-4444-555555555555";
  for (const m of [MATE, "agent-id-a"]) await sql(`INSERT INTO gw_workspace_member(workspace_id, member_id) VALUES ($1::uuid, $2)`, [WS, m]);
  const wsN = await countWorkspaceMembers(WS), wsMap = await memberCounts([WS]);
  chk("Q1 기록을 팀 대상으로 열어도 팀 권한(R4 F5) · 팀 인원 · 워크스페이스 인원은 사람만 센다(R4 F6)",
    q1Before === false && q1With === true && txRow?.member_count === 1 && wsN === 1 && wsMap.get(WS) === 1, { q1Before, q1With, count: txRow?.member_count, wsN, ws: [...wsMap] });
  const r = {
    app: await runAs("id-r", { app: "other-app", who: MATE }), person: await runAs("id-r", { app: "agent-record", who: OTHER }), mate: await runAs("id-r", { app: "agent-record", who: MATE }), sponsor: await runAs("id-r", { app: "agent-record", who: SPONSOR }),
  };
  chk("R1 부를 수 있는 앱이 아니면 받지 않는다", r.app.refused === "not_allowed" && /부를 수 있는 앱이 아닙니다/.test(r.app.message), r.app);
  chk("R2 사람이 관계 밖이면 받지 않는다", r.person.refused === "not_allowed" && /맡길 수 있는 사람이 아닙니다/.test(r.person.message), r.person);
  chk("R3 팀으로 준 관계의 팀원 · 책임자는 받는다 — 실행 신원은 에이전트 구성원", r.mate.memberId === "agent-id-r" && r.sponsor.memberId === "agent-id-r", { mate: r.mate, sponsor: r.sponsor });
  const s2 = {
    other: await attempt(() => record.call("feedback_add", { surface: "web", member: OTHER }, { agent: "id-r", body_md: "이렇게 해" })),
    mate: await attempt(() => record.call("feedback_add", { surface: "web", member: MATE }, { agent: "id-r", body_md: "보고를 짧게" })),
    sponsor: await attempt(() => record.call("feedback_add", { surface: "web", member: SPONSOR }, { agent: "id-r", body_md: "숫자 먼저" })),
  };
  chk("S2 피드백 — 관계 밖 사람 거절(forbidden) · 팀원 · 책임자는 남긴다", s2.other.code === "forbidden" && !s2.mate.threw && !s2.sponsor.threw, s2);

  // ── N7 관계를 좁힌 뒤 실행 ──
  await define({ key: "id-r", requesters: [{ kind: "member", id: OTHER }, { kind: "app", id: "agent-record" }] });
  const n7 = await briefText("id-r");
  await define({ key: "id-r", requesters: [{ kind: "team", id: tx }, { kind: "app", id: "agent-record" }] });
  const n7b = await briefText("id-r");
  chk("N7 관계를 좁힌 뒤 — 관계 밖이 된 사람의 미전달 피드백은 싣지 않는다 · 책임자 것은 싣는다 · 다시 넓히면 실린다",
    !n7.text.includes("보고를 짧게") && n7.text.includes("숫자 먼저") && n7.feedbackIds.length === 1 && n7b.text.includes("보고를 짧게") && n7b.feedbackIds.length === 2,
    { ids: n7.feedbackIds, again: n7b.feedbackIds });

  // ── S9 ──
  const s9 = {
    sponsor: await attempt(() => define({ key: "id-s9", name: "책임자가 에이전트", sponsor_member: "agent-id-a" })),
    req: await attempt(() => define({ key: "id-s9b", name: "요청이 에이전트", requesters: [{ kind: "member", id: "agent-id-a" }] })),
  };
  chk("S9 책임자 · 요청 member 에 에이전트 구성원 — 거절", s9.sponsor.code === "invalid" && s9.req.code === "invalid" && !(await linkOf("id-s9")) && !(await linkOf("id-s9b")), s9);

  // ── S4 앱 토큰의 기록 신원 ──
  await define({ key: "id-s4", name: "앱의 새 에이전트" });
  await sql(`UPDATE agent SET app_id = 's4-app' WHERE key = 'id-s4'`);
  await define({ key: "id-s4-old", name: "앱의 옛 에이전트" });
  await sql(`UPDATE agent SET app_id = 's4-old-app', member_id = NULL WHERE key = 'id-s4-old'`);
  const appUser = (appId) => ({ userId: OTHER, email: "", scopes, appId, projects: ["*"] });
  const deps = { sessionAllowed: async () => false };
  const s4 = { linked: await recordCtxOf(appUser("s4-app"), { source: "mcp" }, {}, deps), old: await recordCtxOf(appUser("s4-old-app"), { source: "mcp" }, {}, deps) };
  chk("S4 박히지 않은 앱 토큰 — 구성원 연결과 관계없이 앱만으로 기록 담당을 정하지 않는다", s4.linked.agent === null && s4.old.agent === null, { linked: s4.linked.agent, old: s4.old.agent });

  // ── N2 박힌 앱 토큰 작업 — 구성원이 이어진 뒤에도 ──
  const N2_HASH = "ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12";
  await sql(`INSERT INTO org_agent_job(status, requester, account_kind, cwd, prompt, timeout_sec, record_agent, app_id, mcp_token_hash)
    VALUES ('running', $1, 'api_key', '/work/apps/s4-app', 'p', 600, 'id-s4', 's4-app', $2)`, [SPONSOR, N2_HASH]);
  const stampedUser = (appId) => ({ ...appUser(appId), tokenHashPrefix: N2_HASH.slice(0, 16) });
  //  옛 담당 앱은 부팅의 이전 절차가 요청 목록으로 옮긴다. 판정은 그 목록과 구성원 신원만 본다(#6933).
  const { migrateAgentRequesters } = await import(D + "/v6/schema/record.js");
  const from = async (app) => { await sql(`UPDATE agent SET app_id = $1, requesters = NULL WHERE key = 'id-s4'`, [app]); await migrateAgentRequesters(itemsPool); };
  await from("s4-app");
  const n2 = await attempt(() => recordCtxOf(stampedUser("s4-app"), { source: "mcp" }, {}, deps));
  await from("s4-moved");
  const n2moved = await attempt(() => recordCtxOf(stampedUser("s4-app"), { source: "mcp" }, {}, deps));
  await from("s4-app");
  chk("N2 박힌 앱 토큰 작업(배포 전 · 롤 창 · 옛 슬롯) — 구성원이 이어진 뒤에도 그 에이전트로 적는다 · 그 에이전트가 다른 앱의 요청만 받게 됐으면 거절",
    !!(await linkOf("id-s4")) && n2.out?.agent === "id-s4" && n2moved.code === "forbidden", { n2: n2.out?.agent ?? n2, moved: n2moved });

  // ── S11 팀으로 들어온 관리 권한 ──
  const tadm = (await sql(`INSERT INTO team(key, name) VALUES ('tadm', '관리 팀') RETURNING id::text AS id`))[0].id;
  await sql(`UPDATE team SET access_role = 'admin' WHERE id = $1::int`, [tadm]);
  for (const m of ["agent-id-a", MATE]) await sql(`INSERT INTO team_member(team_id, member_id) VALUES ($1::int, $2)`, [tadm, m]);
  const mateTok = (await mintToken({ userId: MATE, memberId: MATE, scopes, followMemberScopes: true, label: "device-cli" }, "pgt")).token;
  const vMate = await verifyDbToken(mateTok), vAgent = await verifyDbToken(agentTok);
  chk("S11 팀의 관리 역할 — 사람 토큰에는 실리고(배선) 에이전트 작업 토큰에서는 admin · runtime scope 와 위험 권한이 빠진다. 하네스 설정은 구성원처럼 보기까지만이다(#6818)",
    vMate?.grants?.admin != null && vAgent && !vAgent.scopes.includes("admin") && !vAgent.scopes.includes("runtime")
      && !["admin", "secrets"].some((k) => vAgent.grants?.[k] != null) && [undefined, null, "read"].includes(vAgent.grants?.harness),
    { mate: vMate?.grants, agent: { scopes: vAgent?.scopes, grants: vAgent?.grants } });
  await sql(`DELETE FROM team_member WHERE team_id = $1::int`, [tadm]);

  // ── 진짜 Express ──
  const app = express(); app.use(express.json());
  registerWebUi(app, new BearerVerifier());
  server = http.createServer(app); await new Promise((res) => server.listen(0, "127.0.0.1", res));
  const port = server.address().port;
  const call = async (method, p, tok, body, { webUi = true } = {}) => {
    const headers = { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(webUi ? { "x-lively-client": "web-ui" } : {}), ...(body ? { "content-type": "application/json" } : {}) };
    const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* JSON 아님 */ }
    return { status: res.status, json, text: text.slice(0, 300) };
  };
  const mintLogin = async (m, sc = scopes) => (await mintToken({ userId: m, memberId: m, scopes: sc, label: "device-cli" }, "pgt")).token;
  const loginS = await mintLogin(SPONSOR), loginX = await mintLogin(OTHER);

  // ── T4 · T1(실제 배선) — 작업 행 · 작업 토큰 ──
  const jobRow = (await sql(`INSERT INTO org_agent_job(status, requester, account_kind, cwd, prompt, timeout_sec, record_agent)
    VALUES ('running', $1, 'api_key', '/work/apps/agent-record', 'p', 600, 'id-a') RETURNING id`, [SPONSOR]))[0];
  const jobs = await liveAgentJobDeps();
  const job = { id: Number(jobRow.id), timeout_sec: 600, app_id: "agent-record", account_kind: "api_key", account_member: null, requester: SPONSOR, homeless: true };
  const minted = await jobs.mintMcpToken(job, { toolCeiling: ["agent_brief", "knowledge_search"] });
  await sql(`UPDATE org_agent_job SET mcp_token_hash = $2 WHERE id = $1`, [job.id, minted.tokenHash]);
  const vJob = await verifyDbToken(minted.token);
  const allowed = await attempt(() => jobs.assertJobAllowed(job));
  const brief = await call("GET", "/api/ui/record/agents/id-a/brief", minted.token, null, { webUi: false });
  chk("T1 실제 배선 — 에이전트가 박힌 작업의 토큰은 에이전트 구성원 · appId 없음 · 상한(그 작업의 것) · 작업 허락 통과(앱 동의를 보지 않는다)",
    vJob?.userId === "agent-id-a" && vJob.appId === null && JSON.stringify(vJob.toolCeiling) === '["agent_brief","knowledge_search"]' && !allowed.threw, { vJob, allowed });
  chk("T4 상한 토큰으로 기록 도구 — 살아 있는 작업이면 그 에이전트로 읽는다(앱 동의 없이)", brief.status === 200 && brief.json?.agent?.key === "id-a", [brief.status, brief.text]);
  await sql(`UPDATE org_agent_job SET status = 'done' WHERE id = $1`, [job.id]);
  const briefDone = await call("GET", "/api/ui/record/agents/id-a/brief", minted.token, null, { webUi: false });
  await define({ key: "id-a", stage: "paused" });
  const pausedJob = await attempt(() => jobs.assertJobAllowed(job));
  await define({ key: "id-a", stage: "working" });
  chk("T4 작업이 끝난 토큰은 에이전트로 적지 못한다(403) · 멈춘 에이전트의 작업은 작업 허락에서 409",
    briefDone.status === 403 && pausedJob.threw && pausedJob.status === 409, { briefDone: [briefDone.status, briefDone.text], pausedJob });

  //  #6667 — 구독으로 도는 에이전트 작업은 실행 계정의 지정이 바뀌면 멈춘다. 구성원이 아직 이어지지 않은 에이전트('id-none')의 작업도 같다(앱 동의 갈래로 빠지지 않는다).
  const onSeat = async (key) => { const r = (await sql(`INSERT INTO org_agent_job(status, requester, account_kind, account_member, cwd, prompt, timeout_sec, record_agent) VALUES ('running', $1, 'subscription', $1, '/work/apps/agent-record', 'p', 600, $2) RETURNING id`, [SPONSOR, key]))[0];
    return attempt(() => jobs.assertJobAllowed({ ...job, id: Number(r.id), account_kind: "subscription", account_member: SPONSOR })); };
  const moved = [await onSeat("id-a"), await onSeat("id-none")];
  chk("T5 할당 · 승격하지 않은 구독으로 도는 에이전트 작업은 멈춘다 — 구성원이 이어지지 않은 에이전트도", moved.every((x) => x.threw && x.status === 409 && /할당이나 승격이 해제돼/.test(x.msg)), moved);

  // ── F3 · F2 실행 보기 · 이어받기 ──
  const runRow = (await sql(`INSERT INTO org_app_ai_run(status, app_id, requester, requester_kind, kind, account_kind, executor, prompt, label, record_agent, job_name, source)
    VALUES ('done', 'agent-record', 'agent-id-a', 'member', 'agent', 'api_key', 'job', 'p', '가 · 아침', 'id-a', 'daily', 'schedule') RETURNING id`))[0];
  const f3 = { sponsor: await call("GET", `/api/ui/ai-runs/${runRow.id}`, loginS), other: await call("GET", `/api/ui/ai-runs/${runRow.id}`, loginX) };
  chk("F3 책임자는 에이전트 실행을 본다(요청자가 에이전트 구성원이어도) · 다른 사람은 404", f3.sponsor.status === 200 && f3.other.status === 404,
    { sponsor: [f3.sponsor.status, f3.sponsor.text], other: f3.other.status });
  const mine = (await sql(`INSERT INTO org_app_ai_run(status, app_id, requester, requester_kind, kind, account_kind, executor, prompt, label, record_agent, result)
    VALUES ('done', 'agent-record', $1, 'member', 'agent', 'api_key', 'proxy', 'p', '가 · 요청', 'id-a', '{"text":"답"}'::jsonb) RETURNING id`, [SPONSOR]))[0];
  const grant = await call("POST", "/api/ui/apps/agent-record/grant", loginS, {});
  const f2 = await call("POST", "/api/ui/ai-runs", loginS, { app_id: "agent-record", resume_run_id: Number(mine.id), prompt: "이어서" });
  chk("F2 에이전트 실행은 이어받지 않는다 — resume_run_id 만 보내도 409 resume_not_resumable", grant.status === 200 && f2.status === 409 && f2.json?.code === "resume_not_resumable",
    { grant: grant.status, f2: [f2.status, f2.text] });

  // ── F4 에이전트가 쓴 members 기록의 대상 ──
  const asAgent = { surface: "mcp", member: "agent-id-a", agent: "id-a", agent_job_id: job.id };
  await record.call("metric_define", web, { key: "id_churn", label: "이탈", unit: "%", concept_md: "시험", def: { kind: "numeric", measured_by: "member", how_md: "센다", grain: "week" } });
  const goal = await record.call("goal_propose", asAgent, { statement: "가격을 올려도 이탈이 늘지 않는다", criteria_md: "이탈이 그대로다", owner: { agent: "id-a" }, expectation: "learning", visibility: "members",
    measures: [{ metric: "id_churn", role: "primary", proxy_rationale_md: "시험", baseline: 1, target: 1, direction: "down", due_on: "2027-12-31" }], reason: "시험" });
  const aud = (await sql(`SELECT subject_id FROM record_audience WHERE record_kind = 'goal' AND record_id = $1 ORDER BY subject_id`, [goal.goal_id])).map((x) => x.subject_id);
  chk("F4 에이전트가 쓴 members 기록의 기본 대상 = 에이전트 구성원 + 책임자", JSON.stringify(aud) === JSON.stringify(["agent-id-a", SPONSOR].sort()), { goal, aud });

  // ── Q2 · Q3 · Q4 ──
  const aId = (await sql(`SELECT id FROM agent WHERE key = 'id-a'`))[0].id;
  const gid = (await sql(`INSERT INTO goal(agent_id, sponsor_member, statement, criteria_md, status, visibility, proposed_by, agreed_at)
    VALUES ($1, $2, '고객 이탈을 줄인다', '이탈률이 준다', 'active', 'members', $2, now()) RETURNING id`, [aId, SPONSOR]).catch((e) => [{ id: null, err: String(e) }]))[0];
  if (gid.id) await sql(`INSERT INTO record_audience(record_kind, record_id, subject_kind, subject_id) VALUES ('goal', $1, 'member', $2)`, [gid.id, SPONSOR]);
  const asA = { surface: "mcp", member: "agent-id-a", agent: "id-a" };
  const q2 = { agent: await attempt(() => record.call("goal_get", asA, { id: gid.id })), other: await attempt(() => record.call("goal_get", { surface: "mcp", member: OTHER }, { id: gid.id })),
    brief: await attempt(() => record.call("agent_brief", asA, { agent: "id-a" })) };
  chk("Q2 에이전트가 주인인 members 목적은 그 에이전트가 본다(대상에 없어도) · 대상 밖 사람은 못 본다 · 브리프에도 실린다",
    !!gid.id && !q2.agent.threw && q2.other.threw && JSON.stringify(q2.brief.out ?? {}).includes("고객 이탈을 줄인다"),
    { gid, agent: q2.agent.threw ? q2.agent.msg : "ok", other: q2.other.threw ? q2.other.code : "보임", brief: q2.brief.threw ? q2.brief.msg : "ok" });
  const { createProject } = await import(`${D}/v6/project-store.js`);
  const pa = await createProject({ name: "에이전트가 만든 일", invite_only: true }, { actor: "agent-id-a", source: "mcp" }).catch((e) => ({ err: String(e) }));
  const ph = await createProject({ name: "사람이 만든 일", invite_only: true }, { actor: SPONSOR, source: "web" }).catch((e) => ({ err: String(e) }));
  const invOf = async (row) => (row?.id ? (await sql(`SELECT to_jsonb(p)->>'invite_only' AS v FROM project p WHERE id = $1`, [row.id]))[0]?.v : "없음");
  const q3 = { agent: await invOf(pa.row ?? pa), human: await invOf(ph.row ?? ph) };
  chk("Q3 에이전트가 만든 프로젝트는 열린 채로(초대제를 달라고 해도) · 사람은 그대로", q3.agent === "false" && q3.human === "true", { q3, pa, ph });
  await define({ key: "id-q4", name: "옛 에이전트" });
  await sql(`UPDATE agent SET member_id = NULL WHERE key = 'id-q4'`);
  await sql(`DELETE FROM org_member WHERE id = 'agent-id-q4'`);
  const q4other = await record.call("agent_overview", { surface: "web", member: OTHER }, { agent: "id-q4" });
  const q4linkOther = await linkOf("id-q4");
  const q4 = await record.call("agent_overview", { surface: "web", member: SPONSOR }, { agent: "id-q4" });
  chk("Q4 책임자가 화면에서 열면 구성원 없는 에이전트의 구성원을 만든다(권한 요약이 선다) · 다른 사람이 열면 만들지 않는다",
    !q4other.spec?.identity && !q4linkOther && q4.spec?.identity?.member_id === "agent-id-q4" && (await linkOf("id-q4")) === "agent-id-q4",
    { other: q4other.spec?.identity ?? null, linkOther: q4linkOther, sponsor: q4.spec?.identity ?? null });

  // ── E1 · E3 · E2 노출 경고 ──
  await setVisAxes({ knowledge: true });
  await define({ key: "id-e", name: "노출" });
  await sql(`INSERT INTO team_member(team_id, member_id) VALUES ($1::int, 'agent-id-e')`, [tx]);
  await sql(`INSERT INTO knowledge(name, title, body_md, visibility) VALUES ('k-secret', '팀 X 의 비밀', '본문', 'members')`);
  await sql(`INSERT INTO knowledge_member(name, subject_kind, member_id) VALUES ('k-secret', 'team', $1)`, [tx]);
  const people = (await import(`${D}/v6/record/exposure.js`));
  const everyone = await people.workspacePeople();
  const outside = everyone.filter((p) => p !== MATE);
  const e1 = await record.call("agent_exposure", { surface: "web", member: SPONSOR }, { agent: "id-e" });
  chk("E1 에이전트만 팀 X · 요청 모두 — 지식 1건 · 사람 = 팀 X 밖 사람 · 바로 받는 사람도 같다",
    e1.ready && e1.exposure.knowledge.count === 1 && e1.exposure.people === outside.length && e1.exposure.direct_people === outside.length && outside.length >= 3,
    { exp: e1.exposure, everyone, outside });
  const e3 = await record.call("agent_exposure", { surface: "web", member: SPONSOR }, { agent: "id-e", requesters: JSON.stringify([{ kind: "team", id: tx }]) });
  chk("E3 요청 = 팀 X(미리 보기) — 바로 받는 사람은 책임자뿐(팀 X 밖) · 열린 자리 셈은 그대로", e3.exposure.direct_people === 1 && e3.exposure.people === outside.length, e3.exposure);
  const prop = await call("POST", "/api/ui/record/agents/define", loginX, { key: "id-e", reason: "팀 X 만 맡기자", requesters: [{ kind: "team", id: tx }] });
  const cardS = await call("GET", `/api/ui/record/changes/${prop.json?.change_request_id}`, loginS), cardX = await call("GET", `/api/ui/record/changes/${prop.json?.change_request_id}`, loginX);
  chk("C1 요청 관계를 바꾸는 변경안 카드 — «요청 모두 → 팀 «팀 X»» · 책임자가 열면 노출 한 줄(바로 1명 · 열린 자리 셈) · 다른 사람에게는 싣지 않는다",
    prop.json?.status === "proposed" && cardS.status === 200
      && cardS.json?.effect === `에이전트를 고친다 — 요청 모두 → 팀 «팀 X» · 노출: 원래 못 보는 자료를 요청해 바로 받을 수 있는 사람 1명 · 에이전트가 쓴 기록 · 지식으로 볼 수 있는 사람 ${outside.length}명`
      && cardS.json?.detail?.exposure?.direct_people === 1 && cardX.json?.effect === "에이전트를 고친다 — 요청 모두 → 팀 «팀 X»" && cardX.json?.detail?.exposure === undefined,
    { prop: [prop.status, prop.json?.status], s: cardS.json?.effect, x: cardX.json?.effect });
  //  Q5 — 에이전트가 팀원인 비공개(초대제) 프로젝트 · 책임자가 바뀌는 변경안 카드
  const pp = await createProject({ name: "비공개 일", invite_only: true }, { actor: SPONSOR, source: "web" });
  const ppId = (pp.row ?? pp).id;
  await sql(`INSERT INTO project_member(project_id, member_id) VALUES ($1, 'agent-id-e')`, [ppId]);
  await setVisAxes({ project: true });
  const q5 = await record.call("agent_exposure", { surface: "web", member: SPONSOR }, { agent: "id-e" });
  await setVisAxes({ project: false });
  const propS = await call("POST", "/api/ui/record/agents/define", loginX, { key: "id-e", reason: "책임자를 바꾸자", sponsor_member: OTHER });
  const cardSp = await call("GET", `/api/ui/record/changes/${propS.json?.change_request_id}`, loginS);
  chk("Q5 노출 — 에이전트가 팀원인 비공개 프로젝트를 센다 · 책임자가 바뀌는 변경안 카드에도 노출",
    q5.exposure.projects === 1 && cardSp.status === 200 && cardSp.json?.detail?.exposure != null && /노출:/.test(cardSp.json?.effect ?? ""),
    { projects: q5.exposure.projects, card: [cardSp.status, cardSp.json?.effect] });
  const eOther = await attempt(() => record.call("agent_exposure", { surface: "web", member: OTHER }, { agent: "id-e" }));
  await setVisAxes({ knowledge: false });
  const e2 = await record.call("agent_exposure", { surface: "web", member: SPONSOR }, { agent: "id-e" });
  chk("E2 지식 축을 끄면 지식은 세지 않는다 · 책임자 · 관리자가 아니면 볼 수 없다",
    e2.exposure.knowledge.count === 0 && e2.exposure.axes_off.includes("knowledge") && e2.exposure.people === 0 && eOther.code === "forbidden", { e2: e2.exposure, eOther });

  // ── F10 이름 맵 ──
  const names = { plain: await listDashMembers(), withAgents: await listDashMembers({ agents: true }) };
  chk("F10 이름 맵 — 기본은 사람만 · agents=1 이면 에이전트 구성원(kind agent)도",
    !names.plain.some((m) => m.id === "agent-id-a") && names.withAgents.some((m) => m.id === "agent-id-a" && m.kind === "agent" && m.display_name === "에이전트 가"), names.withAgents.map((m) => m.id));
  //  새로 맡길 수 있는 상대만 고르게 하는 값이다 — 멈추거나 물러난 에이전트의 이름은 지난 기록에 필요해 계속 싣는다.
  const listed = async () => (await listDashMembers({ agents: true })).find((m) => m.id === "agent-id-a");
  const stages = {};
  for (const stage of ["paused", "retired", "working"]) { await define({ key: "id-a", stage }); stages[stage] = await listed(); }
  chk("F10a 이름 맵 — 멈춤 · 물러남이면 active 가 false · 되살리면 true · 이름은 계속 싣고 사람에게는 붙이지 않는다",
    stages.paused?.active === false && stages.retired?.active === false && stages.working?.active === true && stages.retired?.display_name === "에이전트 가"
      && names.withAgents.filter((m) => m.kind !== "agent").every((m) => !("active" in m)), stages);

  // ── W2 · W1 롤 창 ──
  await sql(`ALTER TABLE agent RENAME COLUMN requesters TO requesters_gone`);
  record.resetRecordColTypes();
  const w2 = await attempt(() => define({ key: "id-w2", name: "칸 없음" }));
  const w2narrow = await attempt(() => define({ key: "id-w2n", name: "좁힌 관계", requesters: [{ kind: "member", id: SPONSOR }] }));
  await sql(`ALTER TABLE agent RENAME COLUMN requesters_gone TO requesters`);
  record.resetRecordColTypes();
  const w2row = (await sql(`SELECT requesters FROM agent WHERE key = 'id-w2'`))[0];
  chk("W2 requesters 칸이 없어도 «모두» 인 만들기는 선다(그 칸 없이 — null = 모두) · 좁힌 관계는 말없이 넓히지 않고 실패",
    !w2.threw && w2row && w2row.requesters === null && w2narrow.threw && !(await sql(`SELECT 1 FROM agent WHERE key = 'id-w2n'`)).length, { w2, w2row, w2narrow });
  await define({ key: "id-w1", name: "옛 앱" });
  await sql(`UPDATE agent SET app_id = 'w1-app' WHERE key = 'id-w1'`);
  await sql(`ALTER TABLE agent RENAME COLUMN member_id TO member_id_gone`);
  record.resetRecordColTypes();
  const w1 = {
    run: await runAs("id-w1"),
    create: await attempt(() => define({ key: "id-w1b", name: "칸 없음 둘" })),
  };
  await sql(`ALTER TABLE agent RENAME COLUMN member_id_gone TO member_id`);
  record.resetRecordColTypes();
  chk("W1 배포 중 member_id 칸이 없으면 신원 없이 돌리지 않는다(잠시 뒤 다시 — 정기 업무는 같은 차례를 다시 부른다) · 만들기는 선다", w1.run.refused === "policy_unavailable" && !w1.create.threw, w1);
} catch (e) {
  fail++;
  console.error("FAIL 예외 —", e?.stack || e);
} finally {
  await new Promise((r) => (server ? server.close(() => r()) : r()));
  await itemsPool.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
