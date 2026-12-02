// 대화 세션 = 에이전트(#5827 4단계 · 대표 결정 2026-12-02) — 실제 Postgres 필요(run-tests --pg 가 자동 수집).
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/session-agent.pg-test.mjs
//  이게 틀리면: 일을 맡길 수 없는 사람이 세션을 그 에이전트로 바꿔 그 에이전트 이름으로 기록하거나, 붙였는데 기록 · 기억이 사람 것으로 적히거나,
//   멈춘 에이전트 · 좁힌 관계로도 계속 그 이름으로 적히거나, 붙인 뒤 긴 대화가 요약되면 에이전트의 역할을 잊거나, 그 에이전트만의 스킬이 모든 구성원
//   컴퓨터에 깔리거나, 시드 훅을 에이전트 것으로 돌려 모든 사람에게서 빼거나, 자율 실행이 자기 기억 · 스킬을 모른다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   A1 붙이기 — 관계 안 사람 · 실행 세션: 붙음 · 맥락 글(역할 · 방식 · 관계 안 사람의 피드백만 · 볼 수 있는 기억만 · 그 에이전트의 스킬) · 맥락 리비전 +1
//   A2 붙이기 거절 — 관계 밖 403 not_requester · 멈춘 에이전트 409 · 없는 에이전트 404 · 앱 토큰 · 작업 토큰 403 · 들어갈 수 없는 세션 403 · 스위치 꺼짐 404
//   A3 한 세션 · 한 사람에 하나 — 다시 붙이면 앞의 것을 뗀다 · 떼면 기본 에이전트 · 다른 사람이 붙인 것은 내 것이 아니다
//   A4 기록 신원 — 붙인 세션의 기록 도구는 그 에이전트 · 다른 에이전트를 고르면 거절 · 관계가 좁혀지면 · 멈추면 사람의 기록 · 붙이지 않은 세션은 사람
//   A5 지식 주인 — 붙인 세션에서 새로 만든 지식은 그 에이전트가 주인 · 고칠 때는 그대로 · 붙이지 않은 세션은 주인 없음 · 에이전트 작업 토큰은 그 에이전트
//   A6 맥락 재주입 — 프로젝트 맥락(훅이 읽는 것) 끝에 붙은 에이전트의 글 · 떼면 빠진다 · 관계 밖이 되면 빠진다
//   A7 자율 실행 지시 — 그 에이전트의 기억 · 스킬 절이 실린다(에이전트 구성원이 볼 수 있는 기억만)
//   A8 자산 · 훅 주인 — 주인을 적은 스킬은 구성원 컴퓨터 목록에서 빠지고 걷으면 돌아온다 · 없는 에이전트 400 · 시드 훅은 409 · 주인 훅도 빠진다
//   A9 보기 — 에이전트 한눈에 보기의 붙은 세션 수
import "../../../scripts/test-apps-root.mjs";
import "../../../scripts/test-tmux-isolation.mjs";
import pg from "pg";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_session_agent_5827";
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-5827-sa-"));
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
const { sessionAgentCapabilities } = await import(`${D}/capabilities/session-agent.js`);
const { recordCtxOf } = await import(`${D}/capabilities/record-identity.js`);
const { knowledgeSave } = await import(`${D}/capabilities/knowledge/authoring.js`);
const { planAgentRun } = await import(`${D}/v6/record/agent-run.js`);
const { harnessAssetsCapabilities } = await import(`${D}/capabilities/delivery/harness-assets.js`);
const { hooksCapabilities } = await import(`${D}/capabilities/delivery/hooks.js`);
const { listEnabledAssets } = await import(`${D}/org/store/harness-assets.js`);
const { listEnabledHooks } = await import(`${D}/org/store/hooks.js`);
const { seedHookIds } = await import(`${D}/org/delivery/seed-hook-lock.js`);
const es = await import(`${D}/v6/execution-session-store.js`);
const { sessionAgentSection } = await import(`${D}/v6/record/session-agent.js`);
const record = await import(`${D}/v6/record/index.js`);
setToolCandidates(buildToolCandidates());

let pass = 0, fail = 0;
process.on("unhandledRejection", (e) => { console.error(`FAIL 처리되지 않은 거절 — ${e?.message ?? e}`); process.exit(1); });
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : JSON.stringify(why ?? "")}`); } };
const attempt = async (fn) => { try { return { out: await fn() }; } catch (e) { return { threw: true, status: e?.status, code: e?.code ?? e?.body?.code, msg: String(e?.message ?? e) }; } };
const sql = async (text, params = []) => (await itemsPool.query(text, params)).rows;
const OWNER = "sa-owner", SPONSOR = "sa-sponsor", MATE = "sa-mate", OTHER = "sa-other";
const scopes = ["items", "context", "memory"];
const human = (id) => ({ userId: id, email: "", scopes, projects: ["*"] });
const admin = { userId: OWNER, email: "", scopes: [...scopes, "admin", "runtime"], projects: ["*"] };
const cap = (n) => [...sessionAgentCapabilities, ...harnessAssetsCapabilities, ...hooksCapabilities].find((c) => c.name === n);

try {
  for (const [id, name, adm] of [[OWNER, "관리자", true], [SPONSOR, "책임자"], [MATE, "팀원"], [OTHER, "다른 사람"]]) {
    await upsertMember({ id, display_name: name, state: "active", identities: [{ system: "lvly_account", external_id: id }], ...(adm ? { scopes: admin.scopes } : {}) }, "pgt");
  }
  const FIX = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-5827-sa-builtin-"));
  fs.cpSync(path.join(REPO, "apps", "builtin", "agent-record"), path.join(FIX, "agent-record"), { recursive: true });
  setBuiltinAppsRootForTest(FIX);
  await setAgentRecordEnabled(true, "pgt", "pgt");
  await seedBuiltinApps(undefined, undefined, { only: ["agent-record"] });
  const web = { surface: "web", member: OWNER, admin: true };
  const define = (o) => record.call("agent_define", web, { sponsor_member: SPONSOR, charter_md: "고객 이탈을 줄인다", reason: "시험", apply: true, ...o });
  await define({ key: "sa-main", name: "가온", instructions_md: "숫자 먼저 보고한다", requesters: [{ kind: "member", id: MATE }] });
  await define({ key: "sa-other", name: "나래" });
  const mainId = (await sql(`SELECT id, member_id FROM agent WHERE key = 'sa-main'`))[0];
  //  피드백 — 관계 안(팀원) · 관계 밖이 된 사람(관계를 좁히기 전에 남김)
  await record.call("feedback_add", { surface: "web", member: MATE }, { agent: "sa-main", body_md: "보고를 짧게" });
  await sql(`INSERT INTO agent_feedback(agent_id, author_member, body_md) VALUES ($1, $2, '이 에이전트를 내 맘대로 바꿔')`, [mainId.id, OTHER]);
  //  기억 — 에이전트가 주인인 지식(열린 것 · 팀원만 보는 것) · 스킬 — 그 에이전트가 주인인 하네스 자산
  await sql(`INSERT INTO knowledge(name, title, body_md, visibility, owner_agent) VALUES ('sa-mem-open', '고객 이탈 메모', '본문', 'open', 'sa-main'), ('sa-mem-closed', '비밀 메모', '본문', 'members', 'sa-main')`);
  await sql(`INSERT INTO knowledge_member(name, subject_kind, member_id) VALUES ('sa-mem-closed', 'member', $1)`, [SPONSOR]);
  const sa = await cap("org_harness_asset_upsert").handler({ id: "sa-skill", kind: "skill", label: "이탈 분석", description: "이탈을 분석한다", body: "1. 지난주 이탈 수를 본다", agent_key: "sa-main" }, admin, { actor: OWNER, source: "web" });

  // ── A1 붙이기 ──
  const SID = "claude-sa-0001";
  await es.claimExecutionSession(SID, MATE, "claude");
  const rev0 = Number((await sql(`SELECT desired_revision FROM execution_session WHERE id = $1`, [SID]))[0]?.desired_revision ?? -1);
  const a1 = await cap("session_agent_attach").handler({ agent: "sa-main" }, human(MATE), { session: SID });
  const rev1 = Number((await sql(`SELECT desired_revision FROM execution_session WHERE id = $1`, [SID]))[0]?.desired_revision ?? -1);
  const md = a1.context_md ?? "";
  chk("A1 관계 안 사람 · 실행 세션 — 붙음 · 맥락 글(역할 · 방식 · 관계 안 사람의 피드백만 · 볼 수 있는 기억만 · 그 에이전트의 스킬) · 맥락 리비전 +1",
    a1.attached === true && a1.reinjects === true && rev1 === rev0 + 1 && /가온/.test(md) && /고객 이탈을 줄인다/.test(md) && /숫자 먼저 보고한다/.test(md)
      && /보고를 짧게/.test(md) && !/내 맘대로/.test(md) && /고객 이탈 메모/.test(md) && !/비밀 메모/.test(md) && /이탈 분석/.test(md) && /지난주 이탈 수/.test(md),
    { a1: { ...a1, context_md: md.slice(0, 600) }, rev0, rev1, asset: sa?.asset?.agent_key });

  // ── A2 거절 ──
  await es.claimExecutionSession("claude-sa-0002", OTHER, "claude");
  const a2 = {
    other: await attempt(() => cap("session_agent_attach").handler({ agent: "sa-main" }, human(OTHER), { session: "claude-sa-0002" })),
    none: await attempt(() => cap("session_agent_attach").handler({ agent: "sa-none" }, human(MATE), { session: SID })),
    app: await attempt(() => cap("session_agent_attach").handler({ agent: "sa-main" }, { ...human(MATE), appId: "agent-record" }, { session: SID })),
    job: await attempt(() => cap("session_agent_attach").handler({ agent: "sa-main" }, { ...human(mainId.member_id), toolCeiling: ["agent_brief"] }, { session: SID })),
    notMine: await attempt(() => cap("session_agent_attach").handler({ agent: "sa-main" }, human(MATE), { session: "claude-sa-0002" })),
  };
  await define({ key: "sa-main", stage: "paused" });
  a2.paused = await attempt(() => cap("session_agent_attach").handler({ agent: "sa-main" }, human(MATE), { session: SID }));
  await define({ key: "sa-main", stage: "working" });
  await setAgentRecordEnabled(false, "pgt", "pgt");
  a2.off = await attempt(() => cap("session_agent").handler({}, human(MATE), { session: SID }));
  await setAgentRecordEnabled(true, "pgt", "pgt");
  chk("A2 붙이기 거절 — 관계 밖 403 · 없는 에이전트 404 · 앱 토큰 · 작업 토큰 403 · 들어갈 수 없는 세션 403 · 멈춘 에이전트 409 · 스위치 꺼짐 404",
    a2.other.status === 403 && a2.other.code === "not_requester" && a2.none.status === 404 && a2.app.status === 403 && a2.job.status === 403
      && a2.notMine.status === 403 && a2.paused.status === 409 && a2.off.status === 404, a2);

  // ── A4 기록 신원 ──
  const deps = { sessionAllowed: async () => true };
  const ctxOf = (member, session, asked) => recordCtxOf(human(member), { source: "mcp", session }, asked ? { askedAgent: asked } : {}, deps);
  const a4 = { attached: await ctxOf(MATE, SID), plain: await ctxOf(MATE, "claude-sa-none"), asked: await attempt(() => ctxOf(MATE, SID, "sa-other")) };
  await define({ key: "sa-main", requesters: [{ kind: "member", id: SPONSOR }] });
  a4.narrowed = await ctxOf(MATE, SID);
  a4.section = await sessionAgentSection(SID, MATE);
  await define({ key: "sa-main", requesters: [{ kind: "member", id: MATE }] });
  await define({ key: "sa-main", stage: "paused" });
  a4.paused = await ctxOf(MATE, SID);
  await define({ key: "sa-main", stage: "working" });
  chk("A4 기록 신원 — 붙인 세션은 그 에이전트(member 는 그 사람) · 다른 에이전트를 고르면 거절 · 관계가 좁혀지거나 멈추면 사람의 기록(맥락 절도 빠진다) · 붙이지 않은 세션은 사람",
    a4.attached.agent === "sa-main" && a4.attached.member === MATE && a4.plain.agent === null && a4.asked.threw && a4.narrowed.agent === null && a4.section === "" && a4.paused.agent === null,
    { attached: a4.attached.agent, plain: a4.plain.agent, asked: a4.asked, narrowed: a4.narrowed.agent, section: a4.section.slice(0, 60), paused: a4.paused.agent });

  // ── A5 지식 주인 ──
  await sql(`INSERT INTO category(key, name) VALUES ('sa-cat', '시험 분류')`);
  const save = (name, user, session, extra = {}) => attempt(() => knowledgeSave.handler({ name, title: name, body_md: "새 지식 본문이다.", category: "sa-cat", type: "reference", ...extra }, user, { actor: user.userId, source: "mcp", viewer: user.userId, ...(session ? { session } : {}) }));
  const ownerOf = async (name) => (await sql(`SELECT owner_agent FROM knowledge WHERE name = $1`, [name]))[0]?.owner_agent ?? null;
  const k1 = await save("sa-k-attached", human(MATE), SID);
  const k2 = await save("sa-k-plain", human(MATE), "claude-sa-none");
  await sql(`UPDATE knowledge SET owner_agent = NULL WHERE name = 'sa-k-plain'`);
  const k3 = await save("sa-k-attached", human(MATE), SID, { body_md: "고친 본문이다." });
  const jobUser = { ...human(mainId.member_id), toolCeiling: ["knowledge_save"] };
  const k4 = await save("sa-k-job", jobUser, null);
  await sql(`UPDATE knowledge SET owner_agent = 'sa-other' WHERE name = 'sa-k-attached'`);
  const k5 = await save("sa-k-attached", human(MATE), SID, { body_md: "또 고친 본문이다." });
  chk("A5 지식 주인 — 붙인 세션에서 새로 만든 지식은 그 에이전트가 주인 · 붙이지 않은 세션은 주인 없음 · 에이전트 작업 토큰은 그 에이전트 · 고칠 때는 그대로",
    !k1.threw && !k2.threw && !k3.threw && !k4.threw && !k5.threw && (await ownerOf("sa-k-plain")) === null && (await ownerOf("sa-k-job")) === "sa-main" && (await ownerOf("sa-k-attached")) === "sa-other",
    { k1, k2: k2.threw ? k2 : "ok", k4: k4.threw ? k4 : "ok", plain: await ownerOf("sa-k-plain"), job: await ownerOf("sa-k-job"), attached: await ownerOf("sa-k-attached") });
  const k6 = await save("sa-k-attached2", human(MATE), SID);
  //  주인 없는 옛 지식을 붙인 세션에서 고쳐도 주인이 생기지 않는다(새로 만든 지식에만).
  await save("sa-k-old", human(MATE), "claude-sa-none");
  await sql(`UPDATE knowledge SET owner_agent = NULL WHERE name = 'sa-k-old'`);
  const k7 = await save("sa-k-old", human(MATE), SID, { body_md: "붙인 세션에서 고친 본문이다." });
  chk("A5' 붙인 세션의 새 지식 주인 · 주인 없는 옛 지식을 고쳐도 주인이 생기지 않는다",
    !k6.threw && (await ownerOf("sa-k-attached2")) === "sa-main" && !k7.threw && (await ownerOf("sa-k-old")) === null, { k6, k7, owner: await ownerOf("sa-k-attached2"), old: await ownerOf("sa-k-old") });

  // ── A6 맥락 재주입(훅이 읽는 프로젝트 맥락 끝) ──
  const { sessionProjectContext } = await import(`${D}/terminal/session-project-routes.js`);
  const pid = (await sql(`INSERT INTO project(level, name, status, created_by) VALUES('project','세션 에이전트 시험','active',$1) RETURNING id`, [MATE]))[0].id;
  await sql(`UPDATE project SET folder = 'project/' || id WHERE id = $1`, [pid]);
  fs.mkdirSync(path.join(process.env.TERMINAL_ROOT_SHARED, "project", String(pid)), { recursive: true });
  await es.setExecutionSessionProject({ id: SID, owner: MATE, harness: "claude", projectId: pid });
  const ctx1 = await attempt(() => sessionProjectContext({ userId: MATE }, SID, -1, undefined, true));
  await cap("session_agent_detach").handler({}, human(MATE), { session: SID });
  const ctx2 = await attempt(() => sessionProjectContext({ userId: MATE }, SID, -1, undefined, true));
  chk("A6 프로젝트 맥락(훅이 읽는 것) 끝에 붙은 에이전트의 글 · 떼면 빠진다",
    !ctx1.threw && /이 세션은 에이전트 «가온»/.test(ctx1.out?.content ?? "") && !ctx2.threw && !/이 세션은 에이전트/.test(ctx2.out?.content ?? ""),
    { ctx1: ctx1.threw ? ctx1 : (ctx1.out?.content ?? "").slice(-300), ctx2: ctx2.threw ? ctx2 : "ok" });

  // ── A3 하나만 · 떼기 ──
  await cap("session_agent_attach").handler({ agent: "sa-main" }, human(MATE), { session: SID });
  await define({ key: "sa-other", requesters: [{ kind: "member", id: MATE }] });
  await cap("session_agent_attach").handler({ agent: "sa-other" }, human(MATE), { session: SID });
  const live = await sql(`SELECT agent_key FROM org_session_agent WHERE session_id = $1 AND member_id = $2 AND detached_at IS NULL`, [SID, MATE]);
  const now = await cap("session_agent").handler({}, human(MATE), { session: SID });
  await cap("session_agent_detach").handler({}, human(MATE), { session: SID });
  const after = await cap("session_agent").handler({}, human(MATE), { session: SID });
  chk("A3 한 세션 · 한 사람에 하나 — 다시 붙이면 앞의 것을 뗀다 · 떼면 기본 에이전트",
    live.length === 1 && live[0].agent_key === "sa-other" && now.agent?.key === "sa-other" && after.default === true && after.agent === null, { live, now: now.agent, after });

  // ── A7 자율 실행 지시 ──
  const plan = await planAgentRun("sa-main", { trigger: "now" });
  chk("A7 자율 실행 지시에 그 에이전트의 기억(에이전트가 볼 수 있는 것) · 스킬",
    /내 기억/.test(plan.instructions) && /고객 이탈 메모/.test(plan.instructions) && !/비밀 메모/.test(plan.instructions) && /지난주 이탈 수/.test(plan.instructions),
    plan.instructions.slice(-500));

  // ── A8 자산 · 훅 주인 ──
  const ids = async () => (await listEnabledAssets("claude", undefined, MATE)).map((a) => a.id);
  const before8 = await ids();
  await cap("org_harness_asset_upsert").handler({ id: "sa-skill", agent_key: null }, admin, { actor: OWNER, source: "web" });
  const cleared = await ids();
  const bad = await attempt(() => cap("org_harness_asset_upsert").handler({ id: "sa-skill", agent_key: "sa-none" }, admin, { actor: OWNER, source: "web" }));
  const seed = seedHookIds()[0];
  const seedTry = seed ? await attempt(() => cap("org_hook_upsert").handler({ id: seed, agent_key: "sa-main" }, admin, { actor: OWNER, source: "web" })) : { threw: true, status: 409 };
  await cap("org_hook_upsert").handler({ id: "sa-hook", event: "UserPromptSubmit", source_code: "process.exit(0)", label: "에이전트 훅", agent_key: "sa-main" }, admin, { actor: OWNER, source: "web" });
  const hooks = (await listEnabledHooks("claude", MATE)).map((h) => h.id);
  chk("A8 주인을 적은 스킬은 구성원 컴퓨터 목록에서 빠지고 걷으면 돌아온다 · 없는 에이전트 400 · 시드 훅은 409 · 주인 훅도 빠진다",
    !before8.includes("sa-skill") && cleared.includes("sa-skill") && bad.status === 400 && seedTry.status === 409 && !hooks.includes("sa-hook"),
    { before8: before8.includes("sa-skill"), cleared: cleared.includes("sa-skill"), bad, seed, seedTry, hookListed: hooks.includes("sa-hook") });

  // ── A9 보기 ──
  await cap("session_agent_attach").handler({ agent: "sa-main" }, human(MATE), { session: SID });
  const ov = await record.call("agent_overview", { surface: "web", member: SPONSOR }, { agent: "sa-main" });
  chk("A9 에이전트 한눈에 보기의 붙은 세션 수", ov.spec?.sessions === 1, ov.spec?.sessions);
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
