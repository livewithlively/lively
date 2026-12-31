// 기본 에이전트 «리브»(#6666) — 실제 Postgres 필요(run-tests --pg 가 자동 수집).
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/default-agent.pg-test.mjs
//  이게 틀리면: 한 워크스페이스에 기본 에이전트가 둘 생겨 같은 글에 둘이 답하거나, 사람이 만든 에이전트가 기본으로 바뀌어 그 역할 · 권한 · 기록이 섞이거나,
//   이름을 바꾼 것만으로 기본이 바뀌거나, 스위치를 끈 워크스페이스에 에이전트가 생긴다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   D0  스위치가 꺼짐 → 아무것도 만들지 않는다 · 정비도 같다
//   D1  켜졌는데 책임질 관리자가 없음 → 만들지 않는다(no_sponsor) · 관리자가 생기면 다음 부름이 만든다
//   D2  첫 부름 → 에이전트 하나(이름 리브 · 책임자는 관리자 · 요청은 구성원 모두) · 변경안과 판이 남는다 · 에이전트 구성원이 생긴다 · 바깥 사람 · 바깥 쓰기 · 다리는 켜지 않는다
//   D3  되풀이 5번 → 그대로 하나
//   D4  아직 없는 워크스페이스에 동시에 24번 → 에이전트 · 표시 · 변경안 · 구성원이 하나씩
//   D5  사람이 key 'liv' 를 쓰고 있음 → 그 에이전트는 한 글자도 바뀌지 않고 기본은 다른 key 로 생긴다
//   D6  이름이 같은 «리브» · 리듬과 쓰기 범위가 있는 운영 에이전트가 있음 → 둘 다 그대로
//   D7  팀 온보딩이 만든 에이전트 → 새로 만들지 않고 그것이 기본이 된다 · 손발 · 요청 관계 · 신원 그대로
//   D8  key 가 team-agent 이지만 사람이 화면에서 만든 것 → 기본으로 쓰지 않는다 · 그대로 둔다
//   D9  기본 에이전트의 이름을 바꿔도 기본이다 · 같은 이름을 새로 만들어도 기본이 아니다 · 목록에서 맨 앞 · default 표시는 하나
//   D10 물러나게 하기 → 낼 때 409 · 앞서 낸 변경안을 나중에 확정해도 409 · 멈춤은 된다 · 멈춰도 새로 만들지 않는다
//   D11 표가 아직 없는 롤 창 → 만들지 않고(not_installed) 고아 에이전트도 남지 않는다 · 표가 서면 만든다
//   D12 만들다 실패(표시를 적는 줄이 깨짐) → 에이전트 · 변경안도 남지 않는다
//   D13 스위치를 켜는 창구 → 켠 관리자가 책임자인 기본 에이전트가 선다 · 정비를 또 돌려도 하나
//   D14 세션에 붙인 에이전트가 없으면 session_agent 가 기본 에이전트를 말한다 · 그래도 default:true
//   D17 책임자를 부르는 쪽이 주지 않음 → 물러나지 않은 에이전트를 가장 많이 맡은 관리자 → 기능을 켠 관리자 → 첫 관리자(여럿이 쓰는 회사 계정이 이름 차례로 앞에 서도 뽑히지 않는다)
//   D18 셀프호스트에서 사람이 워크스페이스를 만든다(workspace_create) → 그 워크스페이스에 리브가 서고 책임자는 만든 사람이다 · 다른 워크스페이스에는 생기지 않는다(매니지드의 새 워크스페이스는 agent-everywhere.pg-test)
//   D16 사람이 온보딩의 확정 문구를 판정 메모로 적음 → 거절 · 그 에이전트는 기본이 되지 않는다
//   D19 관리자가 기본 담당을 다른 에이전트로 바꿈 → 그 에이전트가 기본이 되고 리더는 종전 담당으로 남는다 · 새로 만들지 않는다 · 사진은 자기 것 · 종전 담당은 물러날 수 있고 새 담당은 못 물러난다
//   D20 화면이 낡음 · 멈춤 · 없는 key → 바뀌지 않는다 · 관리자가 아니거나 에이전트의 실행이면 거절
//   D15 셀프호스트의 둘째 워크스페이스 → 들어오지 않은 박스 관리자가 아니라 그 워크스페이스의 소유자(부른 사람이 구성원이면 그 사람)가 책임자다 · 아무도 없으면 만들지 않는다
import "../../../scripts/test-apps-root.mjs";
import "../../../scripts/test-tmux-isolation.mjs";
import pg from "pg";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_default_agent_6666";
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-6666-da-"));
process.env.TERMINAL_ROOT_PERSONAL = path.join(TMP, "personal");
process.env.TERMINAL_ROOT_SHARED = path.join(TMP, "shared");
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
const { setBuiltinAppsRootForTest } = await import(`${D}/apps/builtin-root.js`);
const { switchAgentRecord } = await import(`${D}/capabilities/record-switch.js`);
const { sessionAgentCapabilities } = await import(`${D}/capabilities/session-agent.js`);
const { ensureDefaultAgent, readDefaultAgent, sweepDefaultAgent, DEFAULT_AGENT_REVIEWER } = await import(`${D}/v6/record/default-agent.js`);
const { ensureAgentMember } = await import(`${D}/v6/record/agent-member.js`);
const { agentAvatar } = await import(`${D}/v6/record/agent-avatar.js`);
const { raster } = await import(`${D}/messenger/slack/profile.js`);
const face = fs.readFileSync(path.join(REPO, "public/media/liv-avatar.webp"));
const photo = async key => one(`SELECT m.avatar, m.version FROM org_member m JOIN agent a ON m.id=a.member_id WHERE a.key=$1`, [key]);
const hasFace = async key => raster((await photo(key))?.avatar)?.bytes.equals(face);
const record = await import(`${D}/v6/record/index.js`);
setToolCandidates(buildToolCandidates());

let pass = 0, fail = 0;
process.on("unhandledRejection", (e) => { console.error(`FAIL 처리되지 않은 거절 — ${e?.message ?? e}`); process.exit(1); });
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : JSON.stringify(why ?? "")}`); } };
const attempt = async (fn) => { try { return { out: await fn() }; } catch (e) { return { threw: true, status: e?.status, code: e?.code ?? e?.body?.code, msg: String(e?.message ?? e) }; } };
const sql = async (text, params = []) => (await itemsPool.query(text, params)).rows;
const one = async (text, params = []) => (await sql(text, params))[0];
const n = async (text, params = []) => Number((await one(text, params)).n);
const counts = async () => ({
  agents: await n(`SELECT count(*)::int AS n FROM agent`), pointers: await n(`SELECT count(*)::int AS n FROM agent_default`),
  changes: await n(`SELECT count(*)::int AS n FROM change_request`), releases: await n(`SELECT count(*)::int AS n FROM state_release`),
  members: await n(`SELECT count(*)::int AS n FROM org_member WHERE kind = 'agent'`),
});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** 기록을 비운다 — 시험마다 «아직 기본 에이전트가 없는 워크스페이스» 에서 시작한다. */
const wipe = async () => {
  await sql(`TRUNCATE agent_default, agent_access_grant, agent_access_request, agent_run_policy, agent_personal_use, state_release, change_request, agent CASCADE`);
  await sql(`DELETE FROM org_member WHERE kind = 'agent'`);
};
const ADMIN = "da-admin", MATE = "da-mate";
const scopes = ["items", "context", "memory"];
const web = { surface: "web", member: ADMIN, admin: true };
const define = (o) => record.call("agent_define", web, { sponsor_member: ADMIN, charter_md: "맡은 일", reason: "시험", apply: true, ...o });
const row = (key) => one(`SELECT * FROM agent WHERE key = $1`, [key]);

try {
  await upsertMember({ id: MATE, display_name: "팀원", state: "active", identities: [{ system: "lvly_account", external_id: MATE }], scopes }, "pgt");
  const FIX = fs.mkdtempSync(path.join(os.tmpdir(), "pgt-6666-builtin-"));
  for (const app of ["agent-record", "agile"]) fs.cpSync(path.join(REPO, "apps", "builtin", app), path.join(FIX, app), { recursive: true });
  setBuiltinAppsRootForTest(FIX);

  // ── D0 ──
  await setAgentRecordEnabled(false, "pgt", "pgt");   // 기본은 켜짐이다 — 관리자가 끈 워크스페이스
  const d0 = await ensureDefaultAgent();
  const d0s = await sweepDefaultAgent();
  chk("D0 스위치가 꺼짐 — 만들지 않는다(정비도)", d0.agent === null && d0.why === "off" && d0s.why === "off" && same(await counts(), { agents: 0, pointers: 0, changes: 0, releases: 0, members: 0 }), { d0, d0s });

  // ── D1 ──
  await setAgentRecordEnabled(true, "pgt", "pgt");
  const d1 = await ensureDefaultAgent({ sponsor: MATE });
  chk("D1 관리자가 없음 — 만들지 않는다(관리자가 아닌 사람을 책임자로 세우지 않는다)", d1.agent === null && d1.why === "no_sponsor" && (await counts()).agents === 0 && (await counts()).changes === 0, d1);
  await upsertMember({ id: ADMIN, display_name: "관리자", state: "active", identities: [{ system: "lvly_account", external_id: ADMIN }], scopes: [...scopes, "admin", "runtime"] }, "pgt");

  // ── D2 ──
  const d2 = await ensureDefaultAgent();
  const liv = await row(d2.agent?.key);
  const cr = await one(`SELECT * FROM change_request ORDER BY id DESC LIMIT 1`);
  chk("D2 첫 부름 — 이름 리브 · 책임자는 관리자 · 일하는 중 · 요청은 구성원 모두 · 손발은 지식 읽기",
    d2.done === "created" && liv?.name === "리브" && liv.sponsor_member === ADMIN && liv.stage === "working" && same(liv.requesters, [{ kind: "all" }])
      && same(liv.tools, ["knowledge_search", "knowledge_get", "knowledge_grep"]), liv);
  chk("D2 켜지 않는 것 — 바깥 사람 요청 · 바깥 쓰기 · 리듬 · 메신저 다리", !liv.requesters.some((r) => r.kind === "external") && !(liv.writes ?? []).length && !(liv.routines ?? []).length
    && (await n(`SELECT count(*)::int AS n FROM org_slack_bridge`)) === 0 && (await n(`SELECT count(*)::int AS n FROM org_cron WHERE id LIKE 'agent:%'`)) === 0);
  chk("D2 기록 — 변경안이 확정되고 판이 하나 오른다 · 누가 정했는지 남는다", cr?.kind === "agent_change" && cr.status === "applied" && cr.proposed_by === "system" && cr.reviewed_by === DEFAULT_AGENT_REVIEWER
    && Number(cr.target_id) === Number(liv.id) && (await counts()).releases === 1, cr);
  const member = await one(`SELECT id, kind, state, display_name, scopes, to_jsonb(m)->>'role' AS role FROM org_member m WHERE id = $1`, [liv.member_id]);
  chk("D2 에이전트 구성원 — 사람도 관리자도 아닌 자기 신원", member?.kind === "agent" && member.state === "active" && member.display_name === "리브" && !member.scopes.includes("admin") && member.role !== "admin", member);

  // ── D3 ──
  chk("D2 기본 리브의 슬랙 사진이 홈페이지 원본과 같다", await hasFace(liv.key));
  await sql("UPDATE org_member SET avatar=$1 WHERE id=$2", [agentAvatar(liv.key), liv.member_id]);
  await sweepDefaultAgent();
  chk("D3 예전 자동 생성 사진을 교체한다", await hasFace(liv.key));
  const v = (await photo(liv.key)).version;
  await sweepDefaultAgent();
  chk("D3 같은 사진으로 다시 쓰지 않는다", (await photo(liv.key)).version === v);
  const chosen = agentAvatar("manual");
  await sql("UPDATE org_member SET avatar=$1 WHERE id=$2", [chosen, liv.member_id]);
  await sweepDefaultAgent();
  chk("D3 개인이 고른 사진은 그대로 둔다", (await photo(liv.key)).avatar === chosen);
  await sql("UPDATE org_member SET avatar=NULL, avatar_char='L' WHERE id=$1", [liv.member_id]);
  await sweepDefaultAgent();
  chk("D3 직접 지정한 이니셜은 유지한다", (await photo(liv.key)).avatar === null);
  await sql("UPDATE org_member SET avatar_char=NULL WHERE id=$1", [liv.member_id]);
  await sweepDefaultAgent();
  chk("D3 기존 기본 에이전트의 빈 사진도 채운다", await hasFace(liv.key));
  const before3 = await counts();
  for (let i = 0; i < 5; i++) await ensureDefaultAgent();
  chk("D3 되풀이 — 그대로 하나", same(await counts(), before3) && (await readDefaultAgent()).key === liv.key, await counts());

  // ── D4 ──
  await wipe();
  const many = await Promise.all(Array.from({ length: 24 }, () => attempt(() => ensureDefaultAgent())));
  const c4 = await counts();
  chk("D4 동시에 24번 — 에이전트 · 표시 · 변경안 · 판 · 구성원이 하나씩", same(c4, { agents: 1, pointers: 1, changes: 1, releases: 1, members: 1 }), c4);
  chk("D4 모두 같은 에이전트를 받는다 · 만든 것은 한 번", !many.some((r) => r.threw) && new Set(many.map((r) => r.out.agent.id)).size === 1 && many.filter((r) => r.out.done === "created").length === 1, many.filter((r) => r.threw).slice(0, 2));

  // ── D5 · D6 ──
  await wipe();
  await define({ key: "liv", name: "우리 리브", instructions_md: "내가 정한 방식", tools: ["knowledge_get"], requesters: [{ kind: "member", id: MATE }] });
  await define({ key: "helper", name: "리브" });
  await define({ key: "ops-daily", name: "운영 담당", stage: "working", instructions_md: "매일 숫자를 잰다", routines: [{ key: "daily", title: "매일 측정", cron: "0 9 * * 1-5", task_md: "잰다" }], tools: ["project_list_v6"] });
  await record.call("feedback_add", { surface: "web", member: ADMIN }, { agent: "ops-daily", body_md: "계속 이렇게" });
  const snap = async () => ({ agents: await sql(`SELECT * FROM agent WHERE key IN ('liv','helper','ops-daily') ORDER BY id`), members: await sql(`SELECT id, kind, display_name, state, scopes, version FROM org_member WHERE id IN (SELECT member_id FROM agent WHERE key IN ('liv','helper','ops-daily')) ORDER BY id`),
    crons: await sql(`SELECT id, cron_expr, enabled, params, version FROM org_cron WHERE id LIKE 'agent:%' ORDER BY id`), feedback: await sql(`SELECT * FROM agent_feedback ORDER BY id`) });
  const before5 = await snap();
  const d5 = await ensureDefaultAgent();
  chk("D5 이름과 식별자가 겹쳐도 기본 에이전트만 홈페이지 사진을 쓴다", await hasFace("liv-default") && (await photo("liv")).avatar === agentAvatar("liv") && (await photo("helper")).avatar === agentAvatar("helper"));
  chk("D5 사람이 쓰는 key — 기본은 다른 key 로 생긴다", d5.done === "created" && d5.agent.key === "liv-default" && d5.agent.name === "리브", d5);
  chk("★ D5 · D6 사람이 만든 에이전트(같은 key 후보 · 같은 이름 · 리듬이 있는 운영 에이전트)는 정의 · 신원 · 리듬 · 피드백이 그대로다", same(await snap(), before5), { before: before5.agents.length });

  // ── D7 ──
  await wipe();
  await record.call("agent_define", { surface: "mcp", member: ADMIN, admin: true, team_onboarding: true }, { key: "team-agent", name: "리브", sponsor_member: ADMIN, charter_md: "팀에 답한다", tools: ["knowledge_search"],
    requesters: [{ kind: "all" }, { kind: "external" }], reason: "온보딩", apply: true });
  await ensureAgentMember(await row("team-agent"));
  const before7 = { a: await row("team-agent"), c: await counts() };
  const d7 = await ensureDefaultAgent();
  chk("D7 온보딩에서 만든 에이전트도 기본으로 지정되는 즉시 사진이 바뀐다", await hasFace("team-agent"));
  chk("D7 팀 온보딩이 만든 에이전트 — 새로 만들지 않고 기본이 된다", d7.done === "adopted" && d7.agent.key === "team-agent" && d7.agent.source === "onboarding", d7);
  chk("D7 그 에이전트의 손발 · 요청 관계 · 신원 · 기록은 그대로", same(await row("team-agent"), before7.a) && same(await counts(), { ...before7.c, pointers: 1 }), await counts());

  // ── D8 ──
  await wipe();
  await define({ key: "team-agent", name: "리브" });
  const before8 = await row("team-agent");
  const d8 = await ensureDefaultAgent();
  chk("★ D8 key 와 이름이 같아도 사람이 만든 것이면 기본으로 쓰지 않는다", d8.done === "created" && d8.agent.key === "liv" && same(await row("team-agent"), before8), d8);

  // ── D9 ──
  await define({ key: "liv", name: "하루" });
  await define({ key: "liv-2", name: "리브" });
  const d9 = await ensureDefaultAgent();
  chk("D9 이름을 바꿔도 기본이다 · 같은 이름을 새로 만들어도 기본이 아니다", d9.done === "kept" && d9.agent.key === "liv" && d9.agent.name === "하루", d9);
  const list = (await record.call("agent_list", web, {})).agents;
  chk("D9 목록 — 기본이 맨 앞 · 표시는 하나", list[0].key === "liv" && list[0].default === true && list.filter((a) => a.default).length === 1 && list.length === 3, list.map((a) => [a.key, a.default]));
  chk("D9 한눈에 보기도 기본인지 말한다", (await record.call("agent_overview", web, { agent: "liv" })).agent.default === true && (await record.call("agent_overview", web, { agent: "liv-2" })).agent.default === false);

  // ── D10 ──
  const bye = await attempt(() => define({ key: "liv", stage: "retired" }));
  chk("D10 물러나게 하기 — 거절", bye.threw && bye.status === 409 && (await row("liv")).stage === "working", bye);
  const other = await define({ key: "liv-2", stage: "retired" });
  chk("D10 다른 에이전트는 종전대로 물러난다", other.status === "applied" && (await row("liv-2")).stage === "retired", other);
  const old = await one(`INSERT INTO change_request(kind, target_kind, target_id, payload, reason, proposed_by, proposed_via, agent_id) VALUES ('agent_change', 'agent', $1, $2, '앞서 냄', $3, 'human', $1) RETURNING id`,
    [(await row("liv")).id, JSON.stringify({ agent_id: Number((await row("liv")).id), patch: { stage: "retired" } }), MATE]);
  const late = await attempt(() => record.call("change_review", web, { id: Number(old.id), action: "approve" }));
  chk("D10 앞서 낸 변경안을 나중에 확정해도 거절", late.threw && late.status === 409 && (await row("liv")).stage === "working", late);
  await define({ key: "liv", stage: "paused" });
  const paused = await ensureDefaultAgent();
  chk("D10 멈춤은 된다 · 멈춰도 새로 만들지 않는다", (await row("liv")).stage === "paused" && paused.done === "kept" && paused.agent.stage === "paused" && (await counts()).pointers === 1, paused);

  // ── D11 · D12 ──
  await wipe();
  await sql(`ALTER TABLE agent_default RENAME TO agent_default_hidden`);
  const d11 = await attempt(() => ensureDefaultAgent());
  chk("D11 표가 아직 없음 — 만들지 않고 고아도 남기지 않는다", !d11.threw && d11.out.agent === null && d11.out.why === "not_installed" && (await n(`SELECT count(*)::int AS n FROM agent`)) === 0 && (await n(`SELECT count(*)::int AS n FROM change_request`)) === 0, d11);
  const listNoTable = await attempt(() => record.call("agent_list", web, {}));
  chk("D11 표가 아직 없어도 목록은 읽힌다", !listNoTable.threw && Array.isArray(listNoTable.out.agents), listNoTable);
  await sql(`ALTER TABLE agent_default_hidden RENAME TO agent_default`);
  await sql(`ALTER TABLE agent_default ADD CONSTRAINT pgt_broken CHECK (set_by <> 'system')`);
  const d12 = await attempt(() => ensureDefaultAgent());
  chk("D12 만들다 실패 — 에이전트 · 변경안 · 구성원이 남지 않는다", d12.threw && same(await counts(), { agents: 0, pointers: 0, changes: 0, releases: 0, members: 0 }), { d12, c: await counts() });
  await sql(`ALTER TABLE agent_default DROP CONSTRAINT pgt_broken`);
  chk("D12 고치면 만든다", (await ensureDefaultAgent()).done === "created");

  // ── D13 ──
  await wipe();
  await setAgentRecordEnabled(false, "pgt", "pgt");
  const LATER = "da-later";
  await upsertMember({ id: LATER, display_name: "나중 관리자", state: "active", identities: [{ system: "lvly_account", external_id: LATER }], scopes: [...scopes, "admin"] }, "pgt");
  await switchAgentRecord(true, LATER, "pgt", {});
  const d13 = await readDefaultAgent();
  await sweepDefaultAgent();
  chk("D13 스위치를 켜는 창구 — 켠 관리자가 책임자인 기본 에이전트가 선다 · 정비를 또 돌려도 하나", d13?.sponsor === LATER && same(await counts(), { agents: 1, pointers: 1, changes: 1, releases: 1, members: 1 }), { d13, c: await counts() });
  await wipe();
  await setAgentRecordEnabled(false, "pgt", "pgt");
  await switchAgentRecord(true, LATER, "pgt", {}, { withoutDefaultAgent: true });
  chk("D13 온보딩이 켜는 길 — 여기서는 세우지 않는다(다음 걸음이 만든다)", (await counts()).agents === 0);

  // ── D14 ──
  await ensureDefaultAgent();
  const es = await import(`${D}/v6/execution-session-store.js`);
  const sid = "claude-da-0001";
  await es.claimExecutionSession(sid, MATE, "claude");
  const view = await attempt(() => sessionAgentCapabilities.find((c) => c.name === "session_agent").handler({}, { userId: MATE, email: "", scopes, projects: ["*"] }, { source: "mcp", session: sid }));
  chk("D14 붙인 에이전트가 없으면 기본 에이전트를 말한다", !view.threw && view.out.default === true && view.out.agent?.name === "리브" && view.out.agent.key === (await readDefaultAgent()).key, view);

  // ── D16 온보딩의 생성 증거를 사람이 만들 수 없다 ──
  await wipe();
  const { ONBOARDING_CREATE_NOTE } = await import(`${D}/v6/record/service.js`);
  const pend = await record.call("agent_define", { surface: "web", member: MATE }, { key: "team-agent", name: "사람이 만든 것", sponsor_member: ADMIN, charter_md: "일", reason: "시험" });
  const forged = await attempt(() => record.call("change_review", web, { id: pend.change_request_id, action: "approve", note: ONBOARDING_CREATE_NOTE }));
  await record.call("change_review", web, { id: pend.change_request_id, action: "approve", note: "좋습니다" });
  const d16 = await ensureDefaultAgent();
  chk("★ D16 사람의 판정 메모로는 온보딩의 문구를 적지 못한다 — 사람이 만든 team-agent 는 기본이 되지 않는다", forged.threw === true && d16.done === "created" && d16.agent.key !== "team-agent", { forged, d16 });

  // ── D17 책임자 — 권한 요청이 갈 사람이라 «첫 관리자» 가 아니라 실제로 맡고 있는 사람이다 ──
  const SHARED = "aa-shared";   // 이름 차례로 맨 앞에 서는, 여럿이 쓰는 회사 계정
  await upsertMember({ id: SHARED, display_name: "회사 계정", state: "active", identities: [{ system: "lvly_account", external_id: SHARED }], scopes: [...scopes, "admin"] }, "pgt");
  await wipe();
  await sql(`DELETE FROM org_content_audit WHERE entity = 'org_runtime_config'`);
  const nobodyYet = await ensureDefaultAgent();
  await wipe();
  await setAgentRecordEnabled(false, LATER, "pgt"); await setAgentRecordEnabled(true, LATER, "pgt");
  const whoTurnedOn = await ensureDefaultAgent();
  await wipe();
  await define({ key: "ops-a", name: "운영 가" }); await define({ key: "ops-b", name: "운영 나" }); await define({ key: "ops-c", name: "운영 다", sponsor_member: LATER });
  const whoRuns = await ensureDefaultAgent();
  await wipe();
  await define({ key: "ops-a", name: "운영 가" });
  const asked = await ensureDefaultAgent({ sponsor: LATER });
  chk("★ D17 책임자 — 에이전트를 가장 많이 맡은 관리자 · 없으면 기능을 켠 관리자 · 그것도 모르면 첫 관리자 · 부른 관리자가 있으면 그 사람",
    whoRuns.agent.sponsor === ADMIN && whoTurnedOn.agent.sponsor === LATER && nobodyYet.agent.sponsor === SHARED && asked.agent.sponsor === LATER, { whoRuns, whoTurnedOn, nobodyYet, asked });

  // ── D19 · D20 관리자가 기본 담당을 바꾼다 ──
  await wipe();
  await sql(`TRUNCATE agent_memory_leadership`);
  const { defaultAgentSettings, setDefaultAgent } = await import(`${D}/v6/record/default-agent-choice.js`);
  const { leaderSettings } = await import(`${D}/v6/record/memory-review.js`);
  const first = (await ensureDefaultAgent()).agent.key;
  await define({ key: "survey", name: "조사 담당", requesters: [{ kind: "member", id: MATE }] });
  await define({ key: "resting", name: "쉬는 담당", stage: "paused" });
  const own = (await photo("survey")).avatar, before19 = await counts();
  const stale = await attempt(() => setDefaultAgent(ADMIN, { agent: "survey", was: "survey" }));
  const resting = await attempt(() => setDefaultAgent(ADMIN, { agent: "resting", was: first })), nobodySuch = await attempt(() => setDefaultAgent(ADMIN, { agent: "nobody", was: first }));
  chk("D20 화면이 낡았으면 409 · 멈춘 에이전트와 없는 key 는 400 · 기본은 그대로", stale.status === 409 && resting.status === 400 && nobodySuch.status === 400 && (await readDefaultAgent()).key === first,
    { stale, resting, nobodySuch });
  const tool = (await import(`${D}/capabilities/index.js`)).registry.get("agent_default");
  const as = (over, ctx = { source: "web" }) => attempt(() => tool.handler({ agent: "survey", was: first }, { userId: ADMIN, email: "", scopes: [...scopes, "admin", "runtime"], projects: ["*"], ...over }, ctx));
  const refused = [await as({ userId: MATE, scopes }), await as({ run: { run: "r1" } }), await as({}, { source: "mcp" })];
  chk("★ D20 구성원 · 에이전트의 실행 · AI 의 도구 호출은 기본 담당을 바꾸지 못한다", refused.every((r) => r.threw && r.status === 403) && (await readDefaultAgent()).key === first, refused);
  // 담당을 저장한 대화 둘(열 때의 담당 · 직접 고른 담당)과 저장하지 않은 대화 하나.
  for (const id of ["rev-open", "rev-held", "rev-fixed"]) await sql(`INSERT INTO execution_session(id,owner,harness,desired_revision) VALUES ($1,$2,'claude',1)`, [id, MATE]);
  await sql(`INSERT INTO org_session_assets(session_id,member_id,run_id,revision,harness,selection,applied,agent_key) VALUES ('rev-held',$1,'session:rev-held','1','claude','{}','{}',$2)`, [MATE, first]);
  await sql(`INSERT INTO org_session_agent(session_id,agent_key,member_id) VALUES ('rev-fixed',$1,$2)`, [first, MATE]);
  const revisions = async () => Object.fromEntries((await sql(`SELECT id,desired_revision::int AS n FROM execution_session WHERE id LIKE 'rev-%' ORDER BY id DESC`)).map((r) => [r.id.slice(4), r.n]));
  const turned = await setDefaultAgent(ADMIN, { agent: "survey", was: first }), told = await revisions();
  const now19 = await readDefaultAgent();
  chk("D19 고른 에이전트가 기본이 된다 · 고를 수 있는 것은 활동 중인 에이전트", turned.agent === "survey" && now19.key === "survey" && now19.source === "chosen"
    && same(turned.agents.map((a) => [a.key, a.everyone]).sort(), [[first, true], ["survey", false]].sort()), { turned, now19 });
  const kept = await leaderSettings();
  chk("★ D19 기억을 검토하는 리더는 따라 바뀌지 않고, 책임자가 다른 담당의 업무 결과까지 저절로 열리지 않는다", kept.leader === first && kept.version === 1 && kept.results === "sponsor", kept);
  chk("D19 바뀐 담당의 글은 담당을 저장하지 않은 대화에만 다시 보낸다", same(told, { open: 2, held: 1, fixed: 1 }), told);
  const { markAgentContextChanged } = await import(`${D}/v6/record/context-revision.js`), { itemsPool: db19 } = await import(`${D}/db/client.js`);
  await markAgentContextChanged(db19, first); const firstChanged = await revisions(); await markAgentContextChanged(db19, "survey"); const surveyChanged = await revisions();
  chk("D19 담당의 글을 고치면 그 담당이 맡고 있는 대화에 보낸다", same(firstChanged, { open: 2, held: 2, fixed: 2 }) && same(surveyChanged, { open: 3, held: 2, fixed: 2 }), { firstChanged, surveyChanged });
  await sql(`DELETE FROM execution_session WHERE id LIKE 'rev-%'`); await sql(`DELETE FROM org_session_assets WHERE session_id LIKE 'rev-%'`); await sql(`DELETE FROM org_session_agent WHERE session_id LIKE 'rev-%'`);
  await sweepDefaultAgent();
  chk("D19 정비를 돌려도 새로 만들거나 되돌리지 않는다 · 고른 에이전트는 자기 사진을 쓴다", same(await counts(), before19) && (await defaultAgentSettings()).agent === "survey" && (await photo("survey")).avatar === own
    && !(await hasFace("survey")), await counts());
  chk("D19 누가 바꿨는지 남는다", (await one(`SELECT actor, before->>'agent' AS was, after->>'agent' AS now FROM org_content_audit WHERE entity = 'agent_default' ORDER BY id DESC LIMIT 1`)).was === first
    && (await one(`SELECT set_by FROM agent_default`)).set_by === ADMIN);
  const keptNow = await attempt(() => define({ key: "survey", stage: "retired" })), leaves = await define({ key: first, stage: "retired" });
  chk("D19 종전 담당은 물러날 수 있고 지금 기본 담당은 물러나지 못한다", keptNow.status === 409 && leaves.status === "applied" && (await readDefaultAgent()).key === "survey", { keptNow, leaves });
  await setDefaultAgent(ADMIN, { agent: "survey", was: "survey" });
  chk("D19 같은 것을 다시 고르면 아무것도 바뀌지 않는다", (await n(`SELECT count(*)::int AS n FROM org_content_audit WHERE entity = 'agent_default'`)) === 1);

  // ── D15 셀프호스트의 둘째 워크스페이스 — 구성원 표는 박스 전체의 것이다. 그 워크스페이스에 들어오지 않은 박스 관리자를 책임자로 세우지 않는다 ──
  const { withTenant } = await import(`${D}/org/tenant-context.js`);
  const WS2 = "00000000-0000-4000-8000-000000000152";
  const OWNER = "da-owner";
  await upsertMember({ id: OWNER, display_name: "둘째의 주인", state: "active", identities: [{ system: "lvly_account", external_id: OWNER }], scopes }, "pgt");
  const modeBefore = process.env.LIVELY_TENANCY_MODE;
  process.env.LIVELY_TENANCY_MODE = "registry";
  try {
    const in2 = (o) => withTenant({ id: WS2, slug: "second" }, () => ensureDefaultAgent(o));
    await wipe();
    const nobody = await in2({ sponsor: ADMIN });
    await sql(`INSERT INTO gw_workspace_member(workspace_id, member_id, role) VALUES ($1, $2, 'member'), ($1, $3, 'owner')`, [WS2, MATE, OWNER]);
    const byAdmin = await in2({ sponsor: ADMIN });
    chk("★ D15 둘째 워크스페이스 — 구성원이 없으면 만들지 않고 · 들어오지 않은 박스 관리자가 불러도 그 워크스페이스의 소유자가 책임자다", nobody.agent === null && nobody.why === "no_sponsor" && byAdmin.done === "created" && byAdmin.agent.sponsor === OWNER, { nobody, byAdmin });
    await wipe();
    const byMate = await in2({ sponsor: MATE });
    chk("D15 부른 사람이 그 워크스페이스의 구성원이면 그 사람이 책임자다", byMate.agent?.sponsor === MATE, byMate);

    // ── D18 사람이 워크스페이스를 만든다 ──
    await wipe();
    const { registry } = await import(`${D}/capabilities/index.js`), { installTenantResolver, clearTenantResolver } = await import(`${D}/db/client.js`), { currentTenant } = await import(`${D}/org/tenant-context.js`);
    installTenantResolver(() => currentTenant()?.id ?? null);
    const made = await registry.get("workspace_create").handler({ name: "새 팀", kind: "team" }, { userId: MATE, email: "", scopes, projects: ["*"] }, { source: "web" });
    clearTenantResolver();
    const born = await sql(`SELECT a.name, a.sponsor_member, a.tenant_id = w.id AS here FROM agent a JOIN agent_default d ON d.agent_id = a.id, gw_workspace w WHERE w.slug = $1`, [made.workspace.slug]);
    chk("★ D18 사람이 만든 워크스페이스에는 리브가 처음부터 있다 — 책임자는 박스 관리자가 아니라 만든 사람이고, 다른 워크스페이스에는 생기지 않는다", born.length === 1 && born[0].name === "리브" && born[0].sponsor_member === MATE && born[0].here === true, born);
  } finally {
    if (modeBefore === undefined) delete process.env.LIVELY_TENANCY_MODE; else process.env.LIVELY_TENANCY_MODE = modeBefore;
  }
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
