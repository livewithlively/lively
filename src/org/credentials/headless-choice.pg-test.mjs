// 자동 실행 업무의 AI 고르기 · 한도 · 팀 계정 바꾸기(#6657)의 DB 쪽. 순수 판정은 headless-choice.test.ts · headless-connect.test.ts.
//  실제 Postgres 필요(run-tests --pg 가 자동 수집).   npm run build && ITEMS_DATABASE_URL=... node src/org/credentials/headless-choice.pg-test.mjs
//
//  이게 틀리면: 고른 AI 가 저장되지 않거나 다른 화면 설정을 지우고, 계정을 바꿨는데 한도에 묶인 채 멈춰 있고, 남이 팀 계정을 바꾸고,
//   화면에서 팀 계정을 바꿔도 예약 작업은 옛 계정으로 돈다.
//
//   D1 설정 저장 — 준 칸만 바뀌고 같은 행의 다른 설정이 남는다
//   D2 한도 — 하네스별 마지막 실행으로 읽는다 · 맥락 잡과 위탁의 한도를 섞지 않는다 · 재연결하면 풀린다 · 중앙 로그인을 다시 하면 풀린다
//   D3 접수 — 한도에 걸린 AI 를 명시한 일은 큐에 넣지 않고 풀림 시각을 말한다
//   D4 고르기 — 한도면 다른 AI · 넘어가기를 끄면 그대로
//   D5 화면 한 벌 — 관리자는 일부 작업의 계정까지, 구성원은 팀 계정만
//   D6 팀 계정 바꾸기 — 토큰 관리자만 · 정리 작업의 계정은 비우고 일반 에이전트 예약과 증류기 계정은 그대로
import "../../../scripts/test-apps-root.mjs";
import assert from "node:assert/strict";
import pg from "pg";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_headless_choice_6657";
process.env.CONNECTOR_SECRET_KEY ??= "pgt-only-key-not-for-prod-0123456789abcdef";
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
{ const u = new URL(BASE); u.pathname = "/" + DB; process.env.ITEMS_DATABASE_URL = u.toString(); }
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "EMBEDDINGS_PROVIDER", "MCP_SESSIONED"]) delete process.env[k];

const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
const { upsertMember } = await import(`${D}/org/store/members.js`);
const { setMemberSecret } = await import(`${D}/org/credentials/member-secret-store.js`);
const choice = await import(`${D}/org/credentials/headless-choice.js`);
const connect = await import(`${D}/org/credentials/headless-connect.js`);
const { resolveSandboxHarness } = await import(`${D}/node/headless-harness.js`);
const { enqueueHeadlessTask } = await import(`${D}/scheduler/actions/_headless.js`);

let pass = 0;
const t = async (name, fn) => { try { await fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; } pass++; console.log(`ok  ${name}`); };
const one = async (sql, args = []) => (await itemsPool.query(sql, args)).rows[0];
const CLAUDE = "sk-ant-oat01-" + "Qq7_-".repeat(18) + "endAA";
const LIMIT = "You've hit your weekly limit · resets " + new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(Date.now() + 3 * 864e5) + ", 9am (UTC)";
const ran = (requester, harness, status, summary, ago, profile = "context") => itemsPool.query(
  `INSERT INTO org_task(requester, prompt, harness, status, result, finished_at, exec_profile) VALUES ($1,'x',$2,$3,$4::jsonb, now() - $5::interval, $6)`,
  [requester, harness, status, JSON.stringify({ summary }), ago, profile]);

try {
  for (const id of ["ann", "bob"]) await upsertMember({ id, display_name: id.toUpperCase(), kind: "human", scopes: id === "ann" ? ["admin"] : [] }, "test");

  await t("D1 설정 저장 — 준 칸만 · 같은 행의 다른 설정은 남는다", async () => {
    await itemsPool.query(`INSERT INTO member_shell_pref(member_id, prefs) VALUES ('ann', '{"other":{"a":1}}')`);
    assert.deepEqual(await choice.getHeadlessPref("ann"), { default: null, fallback: true });
    assert.deepEqual(await choice.saveHeadlessPref("ann", { default: "codex" }), { default: "codex", fallback: true });
    assert.deepEqual(await choice.saveHeadlessPref("ann", { fallback: false }), { default: "codex", fallback: false });
    assert.deepEqual((await one(`SELECT prefs->'other' AS o FROM member_shell_pref WHERE member_id='ann'`)).o, { a: 1 });
    assert.deepEqual(await choice.getHeadlessPref("bob"), { default: null, fallback: true }, "남의 설정은 그대로");
    await choice.saveHeadlessPref("ann", { default: "claude", fallback: true });
  });

  await t("D1' 이 칸은 화면 설정 저장(전체 · 일부)으로 쓰이지 않는다", async () => {
    const shell = await import(`${D}/v6/shell-pref-store.js`);
    const cell = async () => (await one(`SELECT prefs->'~headless' AS c FROM member_shell_pref WHERE member_id='ann'`)).c;
    const before = await cell(); assert.ok(before);
    const bad = { "~headless": { default: "codex", fallback: false, login_claude: "2099-01-01T00:00:00Z" } };
    for (const save of [shell.patchShellPrefs, shell.setShellPrefs]) { await save("ann", bad).catch(() => {}); assert.deepEqual(await cell(), before, save.name); }
  });

  await setMemberSecret("member:ann", "claude_setup_token", "", { secret: CLAUDE, label: null, meta: {} }, "test");
  await setMemberSecret("member:ann", "codex_auth_json", "", { secret: "{}", label: null, meta: {} }, "test");
  await itemsPool.query(`UPDATE member_secret SET updated_at = now() - interval '2 days'`);

  await t("D2 한도 — 하네스별 · 부류별로 읽는다", async () => {
    await ran("ann", "claude", "failed", LIMIT, "2 hours");
    await ran("ann", "codex", "done", "ok", "1 hour");
    const c = await choice.readLimits("ann", true);
    assert.equal(c.claude.hold, true); assert.equal(c.claude.limit.exact, true); assert.equal(c.codex.limit, null); assert.ok(c.codex.okAt);
    assert.equal((await choice.readLimits("ann", false)).claude.limit, null, "맥락 잡의 한도를 위탁에 씌우지 않는다");
    assert.ok((await choice.readLimits("ann", null)).claude.limit);
    assert.equal((await choice.readLimits("bob", true)).claude.limit, null);
  });

  await t("D3 접수 — AI 를 명시한 일은 바꾸지 않고 쉰다(큐에 행 없음 · 풀림 시각)", async () => {
    const before = (await one(`SELECT count(*)::int AS n FROM org_task`)).n;
    const r = await enqueueHeadlessTask({ prompt: "p", requester: "ann", jobId: "j", harness: "claude", execProfile: "context" });
    assert.equal(r.status, "ok"); assert.match(r.summary.skipped, /한도/); assert.ok(Date.parse(r.summary.hold_until) > Date.now());
    assert.equal((await one(`SELECT count(*)::int AS n FROM org_task`)).n, before);
  });

  await t("D4 고르기 — 한도면 다른 AI · 넘어가기를 끄면 그대로", async () => {
    assert.equal(await resolveSandboxHarness("ann"), "codex");
    await choice.saveHeadlessPref("ann", { fallback: false });
    assert.equal(await resolveSandboxHarness("ann"), "claude");
    await choice.saveHeadlessPref("ann", { default: "codex" });
    assert.equal(await resolveSandboxHarness("ann"), "codex");
    await choice.saveHeadlessPref("ann", { default: "claude", fallback: true });
  });

  await t("D4' 두 AI 가 모두 한도 — 코덱스의 한도도 알아보고 쉬고, 한 시간 뒤에 다시 낸다", async () => {
    //  실측(2026-12-24): 클로드의 주간 한도로 코덱스로 넘어갔는데 코덱스도 한도였다. 그 문장을 못 읽어 10분마다 다시 냈다
    const { extractResult } = await import(`${D}/node/tasks.js`), message = "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Dec 27th, 2026 5:26 AM.";
    const stream = [{ type: "thread.started" }, { type: "turn.started" }, { type: "error", message }, { type: "turn.failed", error: { message } }, { type: "lvly_task_end", exit_status: "1" }].map((x) => JSON.stringify(x)).join("\n");
    await ran("ann", "codex", "failed", extractResult(stream, "codex"), "10 minutes");
    const l = (await choice.readLimits("ann", true)).codex; assert.deepEqual([l.hold, l.limit?.exact], [true, false], "시간대가 없어 풀리는 때는 말하지 않는다");
    const rows = async () => (await one(`SELECT count(*)::int AS n FROM org_task`)).n, before = await rows();
    const r = await enqueueHeadlessTask({ prompt: "p", requester: "ann", jobId: "j", harness: await resolveSandboxHarness("ann"), execProfile: "context" });
    assert.match(r.summary.skipped ?? "", /한도/); assert.equal(await rows(), before, "새 배치를 내지 않는다");
    await itemsPool.query(`UPDATE org_task SET finished_at = now() - interval '61 minutes' WHERE requester = 'ann' AND harness = 'codex' AND status = 'failed'`);
    assert.equal((await choice.readLimits("ann", true)).codex.hold, false); assert.equal(await resolveSandboxHarness("ann"), "codex");
    await itemsPool.query(`DELETE FROM org_task WHERE requester = 'ann' AND harness = 'codex' AND status = 'failed'`);
  });

  await itemsPool.query(`INSERT INTO org_cron(id, label, action, params, interval_sec, enabled) VALUES
    ('t-distill','d','distill_sources_headless','{"requester":"bob","max":3}',600,true), ('t-agent','a','agent_headless','{"requester":"bob"}',600,true)
    ON CONFLICT (tenant_id, id) DO NOTHING`);
  await itemsPool.query(`INSERT INTO org_distiller(key, label, enabled, requester) VALUES ('t-lane','l',true,'bob')`);

  await t("D5 화면 한 벌 — 지금 쓰는 AI · 팀 계정 · 관리자에게만 일부 작업의 계정", async () => {
    await (await import(`${D}/org/store/runtime-config.js`)).updateRuntimeConfig({ context_job_policy: { runner_member: "ann" } }, "test", "test");
    const a = await connect.headlessAccountViewFor({ memberId: "ann", isAdmin: true, basis: "token" });
    assert.equal(a.mine.ai.claude.state, "limit"); assert.ok(a.mine.ai.claude.until); assert.equal(a.mine.using, "codex"); assert.equal(a.mine.default, "claude");
    assert.deepEqual(a.team.map((x) => [x.member, x.key, x.state, x.partial]), [["ann", "codex", "ok", false], ["bob", null, "none", true]]);
    assert.equal(a.can_change_runner, true);
    const b = await connect.headlessAccountViewFor({ memberId: "bob", isAdmin: false, basis: "member" });
    //  ann 은 지금 한도에 걸려 codex 로 돈다 — 구성원에게는 그 사실이 어느 칸으로도 새지 않는다(기본 AI 만).
    assert.deepEqual(b.team, [{ name: "ANN", is_me: false, partial: false, key: "claude" }]);
    assert.equal(b.can_change_runner, false); assert.equal(b.mine.using, null);
  });

  await t("D2' 재연결 · 중앙 로그인 다시 하기 → 한도가 풀린다", async () => {
    await itemsPool.query(`UPDATE member_secret SET updated_at = now() WHERE kind='claude_setup_token'`);
    assert.equal((await choice.readLimits("ann", true)).claude.limit, null);
    await itemsPool.query(`UPDATE member_secret SET updated_at = now() - interval '2 days'`);
    assert.ok((await choice.readLimits("ann", true)).claude.limit);
    await choice.noteCentralLogin("ann", "claude");
    assert.equal((await choice.readLimits("ann", true)).claude.limit, null);
    assert.deepEqual(await choice.getHeadlessPref("ann"), { default: "claude", fallback: true }, "로그인 기록이 설정을 지우지 않는다");
  });

  await t("D6 팀 계정 바꾸기 — 토큰 관리자만 · 정리 작업만 비운다", async () => {
    const runner = async () => (await one(`SELECT context_job_policy->>'runner_member' AS r FROM org_runtime_config WHERE id=1`)).r;
    for (const basis of ["member", "none"]) assert.equal((await connect.replaceRunnerFromScreen({ memberId: "bob", actor: "bob", basis })).status, 403);
    assert.equal((await connect.replaceRunnerFromScreen({ memberId: "bob", actor: "bob", basis: "token" })).status, 409, "자격 없는 계정으로는 안 된다");
    assert.equal(await runner(), "ann");
    await setMemberSecret("member:bob", "claude_setup_token", "", { secret: CLAUDE, label: null, meta: {} }, "test");
    assert.equal((await connect.replaceRunnerFromScreen({ memberId: "bob", actor: "bob", basis: "token" })).ok, true);
    assert.equal(await runner(), "bob");
    assert.deepEqual((await one(`SELECT params FROM org_cron WHERE id='t-distill'`)).params, { max: 3 });
    assert.equal((await one(`SELECT params->>'requester' AS r FROM org_cron WHERE id='t-agent'`)).r, "bob");
    assert.equal((await one(`SELECT requester AS r FROM org_distiller WHERE key='t-lane'`)).r, "bob");
  });
  console.log(`headless-choice pg: ${pass} 통과`);
} finally {
  await itemsPool.end().catch(() => {});
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end();
}
