// 하네스 배정(#6666) — 규칙이 실제 배포 · 화면 · 세션 문구 · 도구에 닿는가. 실제 Postgres 필요(run-tests --pg 가 자동 수집).
//    npm run build && ITEMS_DATABASE_URL=... node src/org/store/harness-rules.pg-test.mjs
//  이게 틀리면: 금지한 스킬이 구성원 컴퓨터에 계속 깔리거나, 한 사람에게 켠 것이 모두에게 가거나, 화면은 «꺼짐» 인데 실제로는 배포되거나,
//   사람이 개인으로 켠 스킬이 여럿이 쓰는 에이전트에 섞이거나, 규칙을 하나도 안 쓴 워크스페이스의 배포가 달라진다.
//
//  사양 엣지 표(행 = 확인 하나 이상)
//   H0 규칙 없음 → 종전 배포 그대로(대상 지정 · 개인 켬 · 개인 끔 · 익명) · 표가 없는 롤 창도 같다
//   H1 스킬 — 모두 금지 · 한 사람 켬 · 팀 켬 · 필수(개인 끔을 이김) — 실제 배포와 내 화면과 관리 화면이 같은 답을 낸다
//   H2 금지 · 필수인 것은 본인이 못 바꾼다(409) · 기본값은 바꾼다   H3 훅 — 같은 규칙 · 짝훅은 못 끈다
//   H4 시작 문구 — 한 사람에게 끄면 그 사람의 세션 문구에서만 빠진다 · 관리자만 배정한다   H5 도구 — 사람에게 금지하면 도구 목록에서 빠지고 불러도 막힌다 · 화면(REST)은 그대로
//   H6 없는 자산 · 없는 대상 · 에이전트가 가질 수 없는 도구 · 사람에게 도구 켜기 · 잠긴 스킬 → 거절하고 적지 않는다
//   H7 실행에 실리는 자산 — 채널: 모두의 것과 에이전트의 것(개인으로 켠 것 X) · 다른 조직 사람이 보거나 구성원이 맡기지 않은 일: 에이전트의 것만 · 1:1: 합치되 한 번씩 · 이름이 같아도 id 가 다르면 둘 다 · 한쪽의 금지가 이긴다 · 다른 에이전트의 것 X
//   H8 규칙을 지우면 종전으로 돌아간다 · 감사가 남는다 · 다른 워크스페이스의 규칙은 닿지 않는다(표의 격리 — access-policy.pg-test 가 잰다)
import "../../../scripts/test-apps-root.mjs";
import "../../../scripts/test-tmux-isolation.mjs";
import pg from "pg";
import http from "node:http";
import express from "express";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_harness_rules_6666";
const dsnFor = (db) => { const u = new URL(BASE); u.pathname = "/" + db; return u.toString(); };
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
process.env.ITEMS_DATABASE_URL = dsnFor(DB);
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "EMBEDDINGS_PROVIDER", "MCP_SESSIONED"]) delete process.env[k];
const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
const { upsertMember } = await import(`${D}/org/store/members.js`);
const { mintToken } = await import(`${D}/org/store/tokens.js`);
const { upsertOrgHarnessAsset, listEnabledAssets, setAssetPref, getOrgHarnessAsset } = await import(`${D}/org/store/harness-assets.js`);
const { upsertOrgHook, listEnabledHooks } = await import(`${D}/org/store/hooks.js`);
const { listHarnessRules } = await import(`${D}/org/store/harness-rules.js`);
const { previewMemberContext } = await import(`${D}/org/delivery/publish.js`);
const { runAssetsOf, runSkillsOf, agentAssets } = await import(`${D}/v6/record/run-assets.js`);
const { setAgentRecordEnabled } = await import(`${D}/v6/record/enabled.js`);
const { ensureDefaultAgent } = await import(`${D}/v6/record/default-agent.js`);
const { registry, buildToolCandidates } = await import(`${D}/capabilities/index.js`);
const { setToolCandidates } = await import(`${D}/mcp/mcp-surface.js`);
const { lockedSkillIds } = await import(`${D}/org/delivery/connect-skills.js`);
const { BearerVerifier } = await import(`${D}/auth/bearer.js`);
const { bearerWithResourceMetadata } = await import(`${D}/auth/http-auth.js`);
const { registerWebUi } = await import(`${D}/web.js`);
const { registerMcpTransport } = await import(`${D}/boot/mcp-transport.js`);
const record = await import(`${D}/v6/record/index.js`);
setToolCandidates(buildToolCandidates());

let pass = 0, fail = 0, server = null;
process.on("unhandledRejection", (e) => { console.error(`FAIL 처리되지 않은 거절 — ${e?.stack ?? e}`); process.exit(1); });
const J = JSON.stringify;
const chk = (n, c, why) => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${typeof why === "string" ? why : J(why ?? "").slice(0, 700)}`); } };
const attempt = async (fn) => { try { return { out: await fn() }; } catch (e) { return { threw: true, status: e?.status, code: e?.body?.code ?? e?.code, msg: String(e?.message ?? e) }; } };
const sql = async (t, p = []) => (await itemsPool.query(t, p)).rows;
const BOSS = "hr-boss", ANA = "hr-ana", BEN = "hr-ben";
const scopes = ["items", "context", "memory"];
const boss = { userId: BOSS, email: "", scopes: [...scopes, "admin", "runtime"], projects: ["*"], tokenSource: "session" };
const op = { userId: ANA, email: "", scopes: [...scopes, "runtime"], projects: ["*"], tokenSource: "session" };
const cap = (n) => registry.get(n);
const as = (id) => ({ userId: id, email: "", scopes, projects: ["*"], tokenSource: "session" });
const set = (kind, id, sk, sid, rule, who = boss) => cap("org_harness_rule_set").handler({ asset_kind: kind, asset_id: id, subject_kind: sk, subject_id: sid, rule }, who, { source: "web" });

try {
  for (const [id, more] of [[BOSS, ["admin", "runtime"]], [ANA], [BEN]]) await upsertMember({ id, display_name: id, state: "active", identities: [{ system: "lvly_account", external_id: id }], scopes: [...scopes, ...(more ?? [])] }, "pgt");
  const team = (await sql(`INSERT INTO team(key, name) VALUES ('hr-team', '분석') RETURNING id`))[0].id;
  await sql(`INSERT INTO team_member(team_id, member_id) VALUES ($1, $2)`, [team, BEN]);
  await setAgentRecordEnabled(true, "pgt", "pgt");
  const liv = (await ensureDefaultAgent({ sponsor: BOSS })).agent;
  await record.call("agent_define", { surface: "web", member: BOSS, admin: true }, { key: "ops", name: "운영", sponsor_member: BOSS, charter_md: "운영", reason: "시험", apply: true });
  const skill = (id, o = {}) => upsertOrgHarnessAsset({ id, kind: "skill", label: o.label ?? id, description: "설명", body: `본문 ${id}`, enabled: true, ...o });
  await skill("hr-all"); await skill("hr-ana-only", { target_members: [ANA] }); await skill("hr-twin-a", { label: "같은 이름" }); await skill("hr-twin-b", { label: "같은 이름" });
  await skill("hr-owned"); await sql(`UPDATE org_harness_asset SET agent_key = 'ops' WHERE id = 'hr-owned'`);
  await upsertOrgHook({ id: "hr-hook", event: "Stop", harness: "all", source_code: "//", enabled: true }); await upsertOrgHook({ id: "hr-guard", event: "PreToolUse", harness: "all", source_code: "//", enabled: true });
  await skill("hr-risky", { paired_hook_id: "hr-guard" });
  await setAssetPref("harness_asset", "hr-ana-only", BEN, true); await setAssetPref("harness_asset", "hr-twin-b", ANA, false);
  await sql(`INSERT INTO knowledge(name, title, body_md, injection) VALUES ('hr-tone', '말투', 'HR_TONE_BODY 존댓말로 답한다', 'always')`);

  const mine = async (id) => (await listEnabledAssets("claude", undefined, id)).map((a) => a.id).filter((x) => x.startsWith("hr-")).sort();
  const hooks = async (id) => (await listEnabledHooks("claude", id)).map((h) => h.id).filter((x) => x.startsWith("hr-")).sort();
  /** 실제 배포 · 내 화면 · 관리 화면이 그 사람에 대해 같은 답을 내나. */
  const agree = async (id) => {
    const real = await mine(id), view = (await cap("me_assets_get").handler({}, as(id), {})).skills.filter((s) => s.id.startsWith("hr-") && s.effective).map((s) => s.id).sort();
    const admin = [];
    for (const a of ["hr-all", "hr-ana-only", "hr-twin-a", "hr-twin-b", "hr-risky"]) if ((await cap("org_asset_members").handler({ target_kind: "harness_asset", ref_id: a }, boss, {})).members.find((m) => m.id === id)?.effective) admin.push(a);
    return { ok: J(real) === J(view) && J(real) === J(admin.sort()), real, view, admin };
  };

  // ── H0 ──
  const h0 = { ana: await mine(ANA), ben: await mine(BEN), anon: await mine(null) };
  chk("H0 규칙 없음 — 대상 지정 · 개인 켬 · 개인 끔 · 익명이 종전 그대로", J(h0) === J({ ana: ["hr-all", "hr-ana-only", "hr-risky", "hr-twin-a"], ben: ["hr-all", "hr-ana-only", "hr-risky", "hr-twin-a", "hr-twin-b"], anon: ["hr-all", "hr-risky", "hr-twin-a", "hr-twin-b"] }), h0);
  await sql(`ALTER TABLE org_harness_rule RENAME TO org_harness_rule_hidden`);
  const roll = await attempt(async () => ({ ana: await mine(ANA), hooks: await hooks(ANA), ctx: (await previewMemberContext("조직", ANA)).includes("HR_TONE_BODY") }));
  await sql(`ALTER TABLE org_harness_rule_hidden RENAME TO org_harness_rule`);
  chk("H0 표가 아직 없는 롤 창도 종전 그대로", !roll.threw && J(roll.out.ana) === J(h0.ana) && roll.out.ctx === true, roll);
  const a0 = [await agree(ANA), await agree(BEN)];
  chk("H0 실제 배포 · 내 화면 · 관리 화면이 같다", a0.every((x) => x.ok), a0);

  // ── H1 ──
  await set("skill", "hr-all", "all", "", "forbid");
  await set("skill", "hr-all", "member", ANA, "on");
  await set("skill", "hr-twin-a", "all", "", "off"); await set("skill", "hr-twin-a", "team", String(team), "on");
  await set("skill", "hr-twin-b", "people", "", "require");
  const h1 = { ana: await mine(ANA), ben: await mine(BEN) };
  chk("★ H1 모두 금지는 한 사람 켬으로 풀리지 않는다 · 팀에 켠 것은 그 팀만 · 필수는 개인 끔을 이긴다", J(h1) === J({ ana: ["hr-ana-only", "hr-risky", "hr-twin-b"], ben: ["hr-ana-only", "hr-risky", "hr-twin-a", "hr-twin-b"] }), h1);
  const a1 = [await agree(ANA), await agree(BEN)];
  chk("★ H1 규칙이 있어도 실제 배포 · 내 화면 · 관리 화면이 같다", a1.every((x) => x.ok), a1);

  // ── H2 ──
  const pref = (who, id, state) => attempt(() => cap("me_asset_pref_set").handler({ target_kind: "harness_asset", ref_id: id, state }, as(who), {}));
  const h2 = [await pref(ANA, "hr-all", true), await pref(ANA, "hr-twin-b", false), await pref(ANA, "hr-twin-a", true)];
  chk("H2 금지 · 필수는 본인이 못 바꾸고(409) 기본 끔은 켤 수 있다", h2[0].status === 409 && h2[1].status === 409 && !h2[2].threw && (await mine(ANA)).includes("hr-twin-a"), h2);
  const undo = await attempt(() => cap("me_asset_pref_set").handler({ target_kind: "harness_asset", ref_id: "hr-twin-b", clear: true }, as(ANA), {}));
  const left = (await sql(`SELECT count(*)::int AS n FROM org_asset_pref WHERE ref_id = 'hr-twin-b' AND member_id = $1`, [ANA]))[0].n;
  await setAssetPref("harness_asset", "hr-twin-b", ANA, false);
  chk("H2 잠긴 뒤에도 옛 선택을 지울 수 있다", !undo.threw && left === 0, [undo, left]);
  const view = (await cap("me_assets_get").handler({}, as(ANA), {})).skills;
  chk("H2 내 화면 — 못 바꾸는 것은 잠김과 까닭을 말한다", view.find((s) => s.id === "hr-all").locked === true && view.find((s) => s.id === "hr-all").policy === "forbid" && view.find((s) => s.id === "hr-twin-b").policy === "require" && !view.find((s) => s.id === "hr-twin-a").locked);

  // ── H3 ──
  await set("hook", "hr-hook", "member", BEN, "forbid");
  const pairOff = await attempt(() => set("hook", "hr-guard", "all", "", "forbid"));
  chk("H3 훅 — 그 사람에게만 빠진다 · 스킬의 짝훅은 끄지 못한다", J(await hooks(ANA)) === J(["hr-guard", "hr-hook"]) && J(await hooks(BEN)) === J(["hr-guard"]) && pairOff.status === 400, [await hooks(ANA), await hooks(BEN), pairOff]);

  // ── H4 ──
  const byOp = await attempt(() => set("opening", "hr-tone", "member", BEN, "off", op));
  await set("opening", "hr-tone", "member", BEN, "off");
  const ctx = async (id) => (await previewMemberContext("조직", id)).includes("HR_TONE_BODY");
  chk("H4 시작 문구 — 관리자만 배정하고 · 그 사람의 세션에서만 빠진다", byOp.status === 403 && (await ctx(ANA)) === true && (await ctx(BEN)) === false && (await ctx(undefined)) === true, byOp);

  // ── H5 ──
  const app = express(); app.use(express.json());
  const verifier = new BearerVerifier();
  registerMcpTransport(app, bearerWithResourceMetadata(verifier)); registerWebUi(app, verifier);
  server = http.createServer(app); await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const at = `http://127.0.0.1:${server.address().port}`;
  const mcp = async (tok, method, params) => {
    const text = await (await fetch(`${at}/mcp`, { method: "POST", headers: { authorization: `Bearer ${tok}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: J({ jsonrpc: "2.0", id: 1, method, params }) })).text();
    const line = text.split("\n").find((l) => l.startsWith("data: "));
    return JSON.parse(line ? line.slice(6) : text);
  };
  const tok = async (id) => (await mintToken({ userId: id, memberId: id, scopes, label: "device-cli" }, "pgt")).token;
  const [tAna, tBen] = [await tok(ANA), await tok(BEN)];
  await set("tool", "category_list", "member", BEN, "forbid");
  const names = async (t) => (await mcp(t, "tools/list", {})).result.tools.map((x) => x.name);
  const called = await mcp(tBen, "tools/call", { name: "category_list", arguments: {} });
  chk("H5 도구 — 그 사람의 목록에서만 빠지고 불러도 안 된다", (await names(tAna)).includes("category_list") && !(await names(tBen)).includes("category_list") && (called.error || called.result?.isError), called);
  const { requireMcpTool } = await import(`${D}/apps/principal.js`);
  const direct = await attempt(() => requireMcpTool(as(BEN), "category_list")), other = await attempt(() => requireMcpTool(as(ANA), "category_list"));
  chk("H5 경계 — 목록에 남아 있던 세션이 불러도 막힌다", direct.status === 403 && direct.code === "tool_forbidden" && !other.threw, [direct, other]);
  chk("H5 사람이 화면에서 보는 것은 그대로", (await fetch(`${at}/api/ui/categories`, { headers: { authorization: `Bearer ${tBen}` } })).status === 200);

  // ── H6 ──
  const before = (await listHarnessRules()).length, locked = [...lockedSkillIds()][0];
  const h6 = {
    noAsset: await attempt(() => set("skill", "hr-nope", "all", "", "forbid")), noKind: await attempt(() => set("command", "hr-all", "all", "", "forbid")), noMember: await attempt(() => set("skill", "hr-all", "member", "nobody", "forbid")),
    noAgent: await attempt(() => set("skill", "hr-all", "agent", "nobody", "on")), wideId: await attempt(() => set("skill", "hr-all", "all", "x", "forbid")), adminTool: await attempt(() => set("tool", "org_member_upsert", "agent", "ops", "on")),
    toolPeople: await attempt(() => set("tool", "category_list", "people", "", "on")), badRule: await attempt(() => set("skill", "hr-all", "all", "", "maybe")), ...(locked ? { locked: await attempt(() => set("skill", locked, "all", "", "forbid")) } : {}),
  };
  chk("H6 받을 수 없는 배정 — 모두 거절하고 아무것도 적지 않는다", Object.values(h6).every((x) => x.threw && x.status >= 400 && x.status < 500) && (await listHarnessRules()).length === before, h6);

  // ── H7 ──
  for (const x of await listHarnessRules()) await set(x.asset_kind, x.asset_id, x.subject_kind, x.subject_id, null);
  const ids = async (agent, member) => (await runAssetsOf(agent, member)).filter((a) => /^hr-/.test(a.id)).map((a) => `${a.kind}:${a.id}`);
  const L = liv.key, O = "ops", EVERYONE = ["hook:hr-guard", "hook:hr-hook", "opening:hr-tone", "skill:hr-all", "skill:hr-risky", "skill:hr-twin-a", "skill:hr-twin-b"];
  const inChannel = await ids(L, null), dm = await ids(L, ANA), ops = await ids(O, null);
  chk("★ H7 채널의 에이전트 — 모두에게 가는 것만. 한 사람에게만 가는 것 · 개인으로 켠 것 · 다른 에이전트의 것은 섞이지 않는다", J(inChannel.sort()) === J(EVERYONE), inChannel);
  chk("H7 1:1 — 그 사람의 것이 더해지고 같은 자산은 한 번 · 이름이 같은 둘은 둘 다", dm.includes("skill:hr-ana-only") && new Set(dm).size === dm.length && dm.includes("skill:hr-twin-a") && dm.includes("skill:hr-twin-b"), dm);
  chk("★ H7 기본 에이전트가 아니어도 같다 — 구성원 모두가 받는 것과 제 것(#6818)", J(ops.sort()) === J([...EVERYONE, "skill:hr-owned"].sort()), ops);
  //  코덱스는 훅을 부르지 못한다. 모두의 기본값으로 온 훅은 빼고 돌지만, 누군가 짚어 켠 훅(must)이 있으면 실행을 멈춘다 — 1:1 이면 그 사람을 짚어 켠 것도.
  const musts = async (agent, member) => (await runAssetsOf(agent, member)).filter((a) => a.kind === "hook" && /^hr-/.test(a.id) && a.must).map((a) => a.id).sort(), hookTo = (target_members) => upsertOrgHook({ id: "hr-hook", event: "Stop", harness: "all", source_code: "//", enabled: true, target_members }), must = { none: await musts(L, ANA) };
  await set("hook", "hr-hook", "member", ANA, "on"); must.rule = [await musts(L, ANA), await musts(L, null), await musts(L, BEN)]; await set("hook", "hr-hook", "member", ANA, null);
  await hookTo([ANA]); must.target = [await musts(L, ANA), await musts(L, null), await musts(L, BEN)]; await hookTo(null);
  await setAssetPref("org_hook", "hr-guard", ANA, true); must.pref = [await musts(L, ANA), await musts(L, null), await musts(L, BEN)]; await sql(`DELETE FROM org_asset_pref WHERE member_id = $1 AND target_kind = 'org_hook'`, [ANA]);
  chk("★ H7 그 사람에게만 가게 한 훅 · 그 사람에게 배정한 훅 · 본인이 켠 훅은 그 사람과의 1:1 에서 꼭 돌아야 하는 것이다 — 모두의 기본값은 아니다", J(must) === J({ none: [], rule: [["hr-hook"], [], []], target: [["hr-hook"], [], []], pref: [["hr-guard"], [], []] }), must);
  const idsFar = async (agent) => (await runAssetsOf(agent, null, false)).filter((a) => /^hr-/.test(a.id)).map((a) => `${a.kind}:${a.id}`), far = await idsFar(O); await set("skill", "hr-twin-a", "people", "", "on"); await set("skill", "hr-twin-b", "agent", "ops", "on"); const far2 = await idsFar(O); await set("skill", "hr-twin-a", "people", "", null); await set("skill", "hr-twin-b", "agent", "ops", null);
  chk("★ H7 구성원과 같은 기본값을 쓰지 않는 자리 — 제 것과 이 에이전트에게 배정한 것만이다 · 사람에게 켠 배정을 따르지 않는다", J(far) === J(["skill:hr-owned"]) && J(far2.sort()) === J(["skill:hr-owned", "skill:hr-twin-b"]), [far, far2]);
  await set("skill", "hr-twin-a", "member", ANA, "forbid"); await set("skill", "hr-all", "agent", liv.key, "forbid"); await set("skill", "hr-all", "agent", "ops", "on"); await set("skill", "hr-ana-only", "agent", "ops", "on"); await set("skill", "hr-twin-a", "agent", "ops", "off"); await set("opening", "hr-tone", "agent", "ops", "forbid");
  const dm2 = await ids(L, ANA), ops2 = await ids(O, null);
  chk("★ H7 충돌 — 사람에게 금지된 것 · 에이전트에게 금지된 것 모두 1:1 에 실리지 않는다", !dm2.includes("skill:hr-twin-a") && !dm2.includes("skill:hr-all") && dm2.includes("skill:hr-twin-b"), dm2);
  chk("★ H7 에이전트마다 더하고 뺀다 — 몇 사람만 받는 것을 배정하면 실리고 · 끄거나 금지하면 그 에이전트에게서만 빠진다", J(ops2.sort()) === J(["hook:hr-guard", "hook:hr-hook", "skill:hr-all", "skill:hr-ana-only", "skill:hr-owned", "skill:hr-risky", "skill:hr-twin-b"]), ops2);
  await set("skill", "hr-ana-only", "agent", "ops", null); await set("opening", "hr-tone", "agent", "ops", null);
  await set("skill", "hr-owned", "all", "", "on");
  const leaked = await ids(L, null);
  await set("skill", "hr-owned", "all", "", null);
  chk("★ H7 다른 에이전트의 스킬은 «모두» 에 켠 배정으로도 실리지 않는다", !leaked.includes("skill:hr-owned"), leaked);
  const v = (await runAssetsOf(O, null)).find((a) => a.id === "hr-all");
  //  글로 실리는 스킬 — 대화 세션의 맥락 글과 실행 지시가 함께 쓴다.
  const { agentMemorySkillsMd, agentSkillOf } = await import(`${D}/v6/record/session-agent.js`);
  const md = await agentMemorySkillsMd("ops", BOSS, { where: "run" }), livMd = await agentMemorySkillsMd(liv.key, BOSS, { where: "run" });
  await set("skill", "hr-risky", "agent", "ops", "on"); await set("skill", "hr-owned", "agent", "ops", "forbid");
  const md2 = await agentMemorySkillsMd("ops", BOSS, { where: "run" });
  const read1 = [await agentSkillOf("ops", "hr-all"), await agentSkillOf("ops", "hr-owned"), await agentSkillOf("ops", "hr-twin-a"), await agentSkillOf("ops", "hr-risky")].map((x) => x?.id ?? null);
  await set("skill", "hr-risky", "agent", "ops", null); await set("skill", "hr-owned", "agent", "ops", null);
  chk("★ H7 배정한 스킬의 절차가 지시에 실린다 · 금지하면 주인이어도 빠진다 · 짝훅이 있는 스킬은 글로 싣지 않는다 · 모두에게 가는 스킬은 글로 싣지 않는다",
    /본문 hr-all/.test(md) && /본문 hr-owned/.test(md) && !/본문 hr-twin-a/.test(md) && /본문 hr-all/.test(md2) && !/hr-owned/.test(md2) && !/hr-risky/.test(md2) && !/본문 hr-/.test(livMd) && J(read1) === J(["hr-all", null, null, null]), [md, md2, read1]);
  chk("H7 판 — 자산을 고치면 실리는 판이 바뀐다", v.version === String((await getOrgHarnessAsset("hr-all")).version) && await (async () => { await skill("hr-all", { body: "고친 본문" }); return (await runAssetsOf(O, null)).find((a) => a.id === "hr-all").version !== v.version; })());

  // ── H7b 파일로 까는 실행 ──
  const TRAPS = { "hr-person": "person_only", "hr-person2": "person_only", "hr-codex": "other_harness", "hr-blank": "empty" };
  await skill("hr-person", { frontmatter: { "disable-model-invocation": true } }); await skill("hr-person2", { frontmatter: { "disable-model-invocation": "true" } }); await skill("hr-codex", { harness: "codex" });
  await skill("hr-blank"); await sql(`UPDATE org_harness_asset SET body = '  ' WHERE id = 'hr-blank'`);
  for (const id of [...Object.keys(TRAPS), "hr-risky"]) await set("skill", id, "agent", "ops", "on");
  await set("hook", "hr-guard", "agent", "ops", "require");
  const skillIds = async (computer) => (await runSkillsOf(O, null, computer)).map((x) => x.id).filter((id) => /^hr-/.test(id)).sort(), files = await skillIds(false), withPc = await skillIds(true), shown = Object.fromEntries((await agentAssets(O)).assets.filter((a) => /^hr-/.test(a.id)).map((a) => [a.id, a]));
  chk("★ H7b 깔리는 스킬 — 사람만 부르는 것 · 다른 하네스 · 빈 본문은 배정해도 빠진다 · 짝훅이 있는 것은 훅이 도는(컴퓨터를 쓰는) 실행에만 깔린다", J(files) === J(["hr-all", "hr-owned", "hr-twin-b"]) && J(withPc) === J(["hr-all", "hr-owned", "hr-risky", "hr-twin-b"]), [files, withPc]);
  await set("hook", "hr-guard", "agent", "ops", null); await sql(`INSERT INTO org_harness_rule(asset_kind, asset_id, subject_kind, subject_id, rule) VALUES ('hook', 'hr-guard', 'agent', 'ops', 'off')`); const alone = (await agentAssets(O)).assets.find((a) => a.id === "hr-risky"), gone = await skillIds(true); await sql(`DELETE FROM org_harness_rule WHERE asset_id = 'hr-guard' AND subject_id = 'ops'`); await set("hook", "hr-guard", "agent", "ops", "require");
  chk("★ H7b 짝훅을 받지 않는 에이전트에는 그 스킬이 어느 실행에도 깔리지 않고, 화면이 까닭을 말한다", alone.on === true && alone.not_carried === "paired_hook" && !gone.includes("hr-risky"), [alone, gone]);
  chk("★ H7b 설정 화면 — 배정했지만 실리지 않는 것은 까닭을 함께 준다 · 실리는 훅과 그 훅이 지키는 스킬에는 까닭이 없다", Object.entries(TRAPS).every(([id, why]) => shown[id]?.on === true && shown[id].not_carried === why)
    && shown["hr-all"].on === true && shown["hr-all"].not_carried === null && shown["hr-guard"].on === true && shown["hr-guard"].not_carried === null && shown["hr-risky"].on === true && shown["hr-risky"].not_carried === null && shown["hr-tone"].not_carried === null, shown);
  const named = await agentMemorySkillsMd("ops", BOSS, { where: "run", installed: new Set(files) }), none = await agentMemorySkillsMd("ops", BOSS, { where: "run", installed: new Set() });
  chk("★ H7b 지시에는 어느 것이 이 에이전트의 스킬인지만 적는다 — 본문은 파일이 싣는다 · 깔리지 않은 것은 이름도 적지 않는다", /hr-all/.test(named) && /hr-owned/.test(named) && !/본문 hr-/.test(named) && !Object.keys(TRAPS).some((id) => named.includes(id)) && !/스킬/.test(none), [named, none]);
  const { agentPolicyPort: P } = await import(`${D}/v6/record/policy.js`), { currentWorkspaceId } = await import(`${D}/agent-runtime/ports.js`), X = await import(`${D}/agent-runtime/examples.js`);
  const resolve = (runId) => P.resolvePolicy({ workspaceId: currentWorkspaceId(), conversationId: "hr-c", runId, agentKey: "ops", audience: X.T1, mode: "shared",
    requester: { actor: { system: "slack", externalId: "UHR1", kind: "person", memberId: ANA, standing: "member", assurance: "proven", displayName: "아나" }, trigger: "message", createdBy: null, appId: null } });
  const p1 = await resolve("hr-r1"), sk1 = p1.ok ? (await P.runSkills("hr-r1")).map((x) => x.id).filter((id) => /^hr-/.test(id)).sort() : null;
  await skill("hr-all", { body: "본문 hr-all 고침" });
  const p2 = await resolve("hr-r2");
  chk("★ H7b 실행 정책 — 본문을 두 번 싣지 않는다 · 깔 스킬과 지시의 이름이 같다 · 본문만 고쳐도 판이 바뀐다", p1.ok && p2.ok && /스킬 도구로 먼저 연다: [^\n]*hr-all/.test(p1.policy.instructions) && !/본문 hr-/.test(p1.policy.instructions) && J(sk1) === J(withPc)
    && p1.policy.instructions === p2.policy.instructions && p1.policy.version !== p2.policy.version, [p1, sk1]);
  for (const id of Object.keys(TRAPS)) await set("skill", id, "agent", "ops", null);
  await set("hook", "hr-guard", "agent", "ops", null); await set("skill", "hr-twin-a", "agent", "ops", null);
  //  다른 조직 사람이 보는 대화 · 누가 썼는지 모르는 봇의 글이 깨운 일 — 넓히기 전 그대로 제 것과 배정한 것만. 기본 에이전트는 전부터 어디서나 함께 받았다.
  const BOT = { actor: { system: "slack", externalId: "BHR", kind: "automation", memberId: null, standing: "unknown", assurance: "none" }, trigger: "event", createdBy: ANA, appId: null }, WHO = { actor: { system: "slack", externalId: "UHR1", kind: "person", memberId: ANA, standing: "member", assurance: "proven", displayName: "아나" }, trigger: "message", createdBy: null, appId: null };
  const outer = async (runId, agentKey, requester, hasExternal) => { const auto = requester.trigger === "event", r = await P.resolvePolicy({ workspaceId: currentWorkspaceId(), conversationId: auto ? null : runId, runId, agentKey, requester, audience: { ...X.T1, hasExternal }, mode: auto ? "autonomous" : "shared" });
    return r.ok ? { tone: /HR_TONE_BODY/.test(r.policy.instructions), assets: r.policy.assets.filter((a) => /^hr-/.test(a.id)).map((a) => a.id).sort(), skills: (await P.runSkills(runId)).map((x) => x.id).filter((id) => /^hr-/.test(id)).sort() } : r; };
  const ext = await outer("hr-ext", "ops", WHO, true), bot = await outer("hr-bot", "ops", BOT, false), inside = await outer("hr-in", "ops", WHO, false), livExt = await outer("hr-ext-liv", liv.key, WHO, true);
  chk("★ H7b 다른 조직 사람이 보거나 구성원이 맡기지 않은 일에는 워크스페이스의 시작 문구 · 스킬 · 훅이 새로 실리지 않는다 — 제 것과 배정한 것만", [ext, bot].every((x) => x.tone === false && J(x.assets) === J(["hr-all", "hr-owned"]) && J(x.skills) === J(["hr-all", "hr-owned"])) && inside.tone === true && inside.assets.includes("hr-hook"), [ext, bot, inside]);
  chk("★ H7b 기본 에이전트는 전과 같이 어디서나 함께 받는다", livExt.tone === true && livExt.assets.includes("hr-hook"), livExt);
  const outsideKit=await P.runKit("hr-ext-liv",{harness:"claude",hooks:true});
  chk("★ H7b 기본 담당에게 배정해도 외부 대화에서는 훅과 짝스킬을 실행하지 않는다",
    livExt.assets.includes("hr-guard") && livExt.assets.includes("hr-risky") && J(livExt.skills)===J(["hr-twin-a","hr-twin-b"]) &&
    outsideKit.hooks===null && outsideKit.files.length===0,{livExt,outsideKit});
  await sql(`DELETE FROM org_harness_asset WHERE id = ANY($1)`, [Object.keys(TRAPS).filter((id) => id !== "hr-risky")]);

  // ── H7c 정기 업무 · 지금 깨우기 — 등록된 에이전트가 맡은 일로 도는 길. 사람 없이 돌아도 구성원의 세션과 같은 것을 받는다(#6818). 제 손발만 쓰는 에이전트(like_member 꺼짐)에는 배정한 도구만 는다 ──
  let workSeq = 0; const OPENING = /이 워크스페이스에서 일하는 법/, itself = (k) => ({ system: "lively", externalId: `agent:${k}`, kind: "automation", memberId: null, standing: "unknown", assurance: "none" });
  const plan = async (k, requester = { actor: itself(k), trigger: "schedule", createdBy: null, appId: null }) => { const r = await P.resolvePolicy({ workspaceId: currentWorkspaceId(), conversationId: null, runId: `hr-work-${++workSeq}`, agentKey: k, requester, audience: { scope: "group", placeKey: `lively:work:${k}`, memberId: null, hasExternal: false }, mode: "autonomous" }); return r.ok ? r.policy : { instructions: "", tools: [], refused: r }; };
  const opsDefine = (o) => record.call("agent_define", { surface: "web", member: BOSS, admin: true }, { key: "ops", reason: "시험", apply: true, ...o });
  const full = await plan("ops"), livPlan = await plan(liv.key);
  chk("★ H7c 배정이 없어도 모두에게 가는 시작 문구와 구성원의 기본 도구를 받는다 — 기본 에이전트와 같다", [full, livPlan].every((p) => OPENING.test(p.instructions) && /HR_TONE_BODY/.test(p.instructions)) && J([...full.tools].sort()) === J([...livPlan.tools].sort()) && full.tools.length > 200, [full.refused, full.tools.length, livPlan.tools.length, full.tools.filter((t) => !livPlan.tools.includes(t)), livPlan.tools.filter((t) => !full.tools.includes(t))]);
  await opsDefine({ like_member: false }); await set("opening", "hr-tone", "agent", "ops", "off");
  const bare = await plan("ops");
  chk("★ H7c 구성원의 기본 도구를 끈 에이전트 — 고른 것과 늘 켜진 것만 갖는다 · 시작 문구는 배정으로 끈다", bare.tools.length > 0 && !/HR_TONE_BODY/.test(bare.instructions) && !bare.tools.includes("project_list_v6"), [bare.refused, bare.instructions.slice(-300), bare.tools.length]);
  //  에이전트는 구성원의 AI 가 쓰는 도구를 함께 쓴다 — 정해 둔 업무는 다, 구성원이 깨우면 그 사람만큼, 누가 썼는지 모르는 글이 깨우면 없다.
  const FOLLOWS = ["project_list_v6", "task_create_v6", "knowledge_save", "org_members"], person = (id) => ({ system: "lively", externalId: id, kind: "person", memberId: id, standing: "member", assurance: "proven" });
  const byAna = await plan(liv.key, { actor: person(ANA), trigger: "manual", createdBy: null, appId: null }), byBot = await plan(liv.key, { actor: { system: "slack", externalId: "B1", kind: "automation", memberId: null, standing: "unknown", assurance: "none" }, trigger: "event", createdBy: ANA, appId: null });
  chk("★ H7d 정기 업무 · 지금 깨우기도 같다 — 구성원과 같은 기본 도구를 받는다 · 완전히 지우기와 바깥 채널에 쓰기는 없다 · 누가 썼는지 모르는 봇 글이 깨운 일에는 기본 도구가 없다", [full, livPlan, byAna].every((p) => FOLLOWS.every((t) => p.tools.includes(t)) && !p.tools.some((t) => /_purge(_v6)?$|^bridge_post$/.test(t))) && byBot.tools.length > 0 && FOLLOWS.every((t) => !byBot.tools.includes(t)), [byBot.refused, [livPlan, byAna, byBot].map((p) => FOLLOWS.filter((t) => p.tools.includes(t))), [livPlan, byAna].map((p) => p.tools.filter((t) => /_purge(_v6)?$|^bridge_post$/.test(t)))]);
  await set("opening", "hr-tone", "agent", "ops", "require"); await set("tool", "project_list_v6", "agent", "ops", "on");
  //  배정할 때는 거절되는 것들 — 배정한 뒤에 관리 도구가 됐거나 사라진 경우를 표에 바로 적어 만든다.
  await sql(`INSERT INTO org_harness_rule(asset_kind, asset_id, subject_kind, subject_id, rule) SELECT 'tool', t, 'agent', 'ops', 'on' FROM unnest(ARRAY['org_member_upsert','project_delete_v6','run_say','no_such_tool']) t`);
  const given = await plan("ops"), other2 = await plan(liv.key), more = given.tools.filter((t) => !bare.tools.includes(t));
  chk("★ H7c 배정하면 정기 업무 · 지금 깨우기에도 실린다 — 시작 문구는 지시에, 도구는 상한에. 가질 수 없는 도구 · 없는 도구는 배정돼 있어도 실리지 않고, 다른 에이전트에는 섞이지 않는다", /HR_TONE_BODY/.test(given.instructions) && J(more) === J(["project_list_v6"]) && J([...other2.tools].sort()) === J([...livPlan.tools].sort()), [more, given.instructions.slice(-400)]);
  await sql(`DELETE FROM org_harness_rule WHERE asset_id IN ('org_member_upsert','project_delete_v6','run_say','no_such_tool')`);
  await set("opening", "hr-tone", "agents", "", "forbid"); await set("tool", "project_list_v6", "agents", "", "forbid");
  const barred = await plan("ops"), livBarred = await plan(liv.key);
  chk("★ H7c 넓게 건 금지가 좁은 «필수» 보다 앞선다", !/HR_TONE_BODY/.test(barred.instructions) && J([...barred.tools].sort()) === J([...bare.tools].sort()), barred.tools.filter((t) => !bare.tools.includes(t)));
  chk("★ H7d 에이전트 전체에 건 금지는 구성원과 같은 기본 도구보다도 앞선다", !livBarred.tools.includes("project_list_v6") && livBarred.tools.includes("task_create_v6"));
  await sql(`ALTER TABLE org_harness_rule RENAME COLUMN rule TO rule_x`);
  const broken = await plan("ops");
  await sql(`ALTER TABLE org_harness_rule RENAME COLUMN rule_x TO rule`);
  chk("★ H7c 배정을 읽지 못하면 넓은 도구로 돌지 않는다 — 배정 없이 좁게 돌거나, 잠시 뒤 다시 하도록 미룬다", broken.refused ? broken.refused.code === "policy_unavailable" : broken.tools.every((t) => bare.tools.includes(t)), broken.refused ?? broken.tools);

  //  에이전트는 사람에게 기본으로 적용되는 것을 따른다 — 워크스페이스에 나중에 더해진 것도 그대로 따라온다.
  await set("opening", "hr-tone", "agents", "", null); await set("tool", "project_list_v6", "agents", "", null);
  const LIVE = liv.key, got = async (who) => (await runAssetsOf(who, null)).map((a) => a.id);
  await skill("hr-new", {}); const fresh7 = await got(LIVE), other7 = await got("ops");
  await set("skill", "hr-new", "people", "", "off"); const quiet7 = await got(LIVE), row7 = (await agentAssets(LIVE)).assets.find((a) => a.id === "hr-new");
  await set("skill", "hr-new", "agent", liv.key, "on"); const own7 = await got(LIVE), otherQuiet7 = await got("ops"); await set("skill", "hr-new", "agent", liv.key, null); await set("skill", "hr-new", "people", "", null);
  chk("★ H7e 사람 모두에게 새로 켜진 스킬은 에이전트에게도 저절로 실리고 · 사람 전체에게 끄면 함께 꺼지고 · 따로 적으면 그 에이전트에게만 그것이 이긴다", fresh7.includes("hr-new") && other7.includes("hr-new") && !quiet7.includes("hr-new") && !otherQuiet7.includes("hr-new") && row7?.on === false && row7?.rule === "off" && row7?.own_rule === null && own7.includes("hr-new"), [fresh7.includes("hr-new"), other7.includes("hr-new"), quiet7.includes("hr-new"), row7, own7.includes("hr-new")]);
  await sql(`DELETE FROM org_harness_asset WHERE id = 'hr-new'`);

  // ── H8 ──
  for (const x of await listHarnessRules()) await set(x.asset_kind, x.asset_id, x.subject_kind, x.subject_id, null);
  const audits = Number((await sql(`SELECT count(*)::int AS n FROM org_content_audit WHERE entity = 'org_harness_rule' AND actor = $1`, [BOSS]))[0].n);
  chk("H8 규칙을 지우면 종전 배포로 돌아간다(ANA 가 켠 것은 그 사람의 선택으로 남는다) · 배정마다 감사가 남는다", J(await mine(BEN)) === J(h0.ben) && J(await mine(null)) === J(h0.anon) && audits >= 20, [await mine(BEN), audits]);
} catch (e) {
  fail++;
  console.error("FAIL 예외 —", e?.stack || e);
} finally {
  if (server) await new Promise((r) => server.close(() => r()));
  await itemsPool.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end().catch(() => {});
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
