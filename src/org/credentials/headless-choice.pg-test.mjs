// 자료 정리의 AI 고르기 · 한도 · 맡을 사람 정하기(#6657 · #6830)의 DB 쪽. 순수 판정은 headless-choice.test.ts · headless-connect.test.ts.
//  실제 Postgres 필요(run-tests --pg 가 자동 수집).   npm run build && ITEMS_DATABASE_URL=... node src/org/credentials/headless-choice.pg-test.mjs
//
//  이게 틀리면: 고른 AI 가 저장되지 않거나 다른 화면 설정을 지우고, 계정을 바꿨는데 한도에 묶인 채 멈춰 있고, 남이 맡을 사람을 바꾸고,
//   화면에서 맡을 사람을 바꿔도 예약 작업은 옛 사람의 이름으로 돈다. «내 계정» 의 차례를 바꿨는데 자료 정리는 예전에 고른 AI 로 돈다.
//
//   D1 설정 저장 — 준 칸만 바뀌고 같은 행의 다른 설정이 남는다
//   D2 한도 — 하네스별 마지막 실행으로 읽는다 · 맥락 잡과 위탁의 한도를 섞지 않는다 · 재연결하면 풀린다 · 중앙 로그인을 다시 하면 풀린다
//   D3 접수 — 한도에 걸린 AI 를 명시한 일은 큐에 넣지 않고 풀림 시각을 말한다
//   D4 고르기 — 한도면 다른 AI · 넘어가기를 끄면 그대로
//   D5 화면 한 벌 — 관리자는 일부 작업만 맡은 사람까지, 구성원은 맡은 사람의 이름만
//   D6 맡을 사람 바꾸기 — 토큰 관리자만 · 정리 작업에 적힌 사람은 비우고 일반 에이전트 예약과 증류기에 적힌 사람은 그대로
//   D7 기본 AI — «내 계정» 의 차례에서 온다(#6830)
//   D8 맡을 사람에게 돌 계정이 있나 — 중앙 로그인 · 워크스페이스의 로그인도 센다. API 키는 세지 않는다(#6830)
//   D9 이어서 쓸 워크스페이스 계정 — 실제로 돌 수 있는 것만 센다. 매니지드와 직접 설치한 곳이 다르다(#6830)
//   D10 자료 정리용 로그인을 따로 해야 하는 곳 — 중앙 로그인을 이 일에 쓰지 않는 곳에서만, 그것이 없어 멈춰 있을 때만 말한다(#6830)
import "../../../scripts/test-apps-root.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { fakeRelay } from "../../terminal/test-relay.mjs";

const BASE = process.env.ITEMS_DATABASE_URL;
if (!BASE) { console.error("ITEMS_DATABASE_URL(슈퍼유저 DSN)이 필요합니다"); process.exit(2); }
const DB = "lively_pgt_headless_choice_6657";
process.env.CONNECTOR_SECRET_KEY ??= "pgt-only-key-not-for-prod-0123456789abcdef";
const su = new pg.Client({ connectionString: BASE }); await su.connect();
await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await su.query(`CREATE DATABASE ${DB}`);
{ const u = new URL(BASE); u.pathname = "/" + DB; process.env.ITEMS_DATABASE_URL = u.toString(); }
for (const k of ["LIVELY_APP_DDL_DATABASE_URL", "LIVELY_OWNER_DATABASE_URL", "LIVELY_APP_DB_ROLE", "LIVELY_APP_TABLE_FUSE", "EMBEDDINGS_PROVIDER", "MCP_SESSIONED"]) delete process.env[k];
const relay = fakeRelay();
// 이 시험이 사용자의 실제 프로필에 기대지 않게 한다.
process.env.LIVELY_PROFILES_ROOT = path.join(process.env.LIVELY_MEMBER_HOME_BASE,"profiles");

const D = new URL("../../../dist", import.meta.url).href.replace(/\/$/, "");
const { initAllSchemas } = await import(`${D}/boot/schemas.js`);
await initAllSchemas({ quiet: true });
const { itemsPool } = await import(`${D}/db/client.js`);
const { upsertMember } = await import(`${D}/org/store/members.js`);
const { setMemberSecret, deleteMemberSecret } = await import(`${D}/org/credentials/member-secret-store.js`);
const choice = await import(`${D}/org/credentials/headless-choice.js`);
const connect = await import(`${D}/org/credentials/headless-connect.js`);
const { resolveSandboxHarness, resolveHeadlessHarness } = await import(`${D}/node/headless-harness.js`);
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

  await t("D5 화면 한 벌 — 지금 쓰는 AI · 맡은 사람 · 관리자에게만 일부 작업만 맡은 사람", async () => {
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

  await t("D6 맡을 사람 바꾸기 — 토큰 관리자만 · 정리 작업만 비운다", async () => {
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

  const accounts = await import(`${D}/ai-accounts/store.js`), login = (id, provider = "anthropic") => ({ kind: "login", provider, id });
  await t("D7 기본 AI — «내 계정» 의 차례를 정했으면 기본 로그인 가운데 앞선 것. 정하지 않았으면 예전에 고른 것", async () => {
    await upsertMember({ id: "cat", display_name: "CAT", kind: "human", scopes: [] }, "test"); await choice.saveHeadlessPref("cat", { default: "claude", fallback: false });
    const now = () => choice.getHeadlessPref("cat"), put = (a, set) => accounts.putAccount(itemsPool, a, set), OWN = "own-codex-00000000000000c1";
    //  이름만 붙인 것 · 승격한 것 · 남의 계정 · 워크스페이스에만 등록한 것은 차례가 아니다.
    await put(login("cat", "openai"), { owner: "cat", name: "회사", workspaceSort: 0 }); await put(login("ann", "openai"), { owner: "ann", mineSort: 0 }); await put(login("shared-claude-000000c1"), { workspaceSort: 1 });
    assert.deepEqual(await now(), { default: "claude", fallback: false }, "S1 · S6");
    await put(login(OWN, "openai"), { owner: "cat", mineSort: 0 }); assert.equal((await now()).default, "claude", "S4 더한 계정에만 차례가 적혀 있다");
    await put(login("cat"), { owner: "cat", mineSort: 1 }); await put(login("cat", "openai"), { mineSort: 2 }); assert.equal((await now()).default, "claude", "S3 더한 계정이 맨 앞이어도 그다음의 기본 로그인이다");
    await put(login("cat"), { mineSort: 3 }); assert.deepEqual(await now(), { default: "codex", fallback: false }, "S2 차례가 예전에 고른 것보다 앞선다 · 다른 칸은 그대로다");
    await itemsPool.query(`ALTER TABLE org_ai_account RENAME TO org_ai_account_later`);
    try { assert.deepEqual(await now(), { default: "claude", fallback: false }, "S5 배포하는 동안(표가 아직 없다)"); } finally { await itemsPool.query(`ALTER TABLE org_ai_account_later RENAME TO org_ai_account`); }
    assert.deepEqual(await choice.getHeadlessPref(""), { default: null, fallback: true });
    await itemsPool.query(`DELETE FROM org_ai_account`);
  });

  await t("D7' 차례를 바꾸면 자료 정리의 AI 도 바뀐다", async () => {
    await itemsPool.query(`DELETE FROM org_task`); assert.equal(await resolveSandboxHarness("ann"), "claude");
    await accounts.orderMine(itemsPool, "ann", [login("ann", "openai"), login("ann")]); assert.equal(await resolveSandboxHarness("ann"), "codex");
    assert.equal((await connect.headlessAccountViewFor({ memberId: "ann", isAdmin: true, basis: "token" })).mine.default, "codex");
    await itemsPool.query(`DELETE FROM org_ai_account`);
  });

  await t("D8 맡을 사람에게 돌 계정이 있나 — 중앙의 ChatGPT 로그인도, 워크스페이스의 로그인도 된다. 워크스페이스의 API 키는 아니다", async () => {
    await upsertMember({ id: "dan", display_name: "DAN", kind: "human", scopes: ["admin"] }, "test"); relay.on();
    const take = async () => { const r = await connect.replaceRunnerFromScreen({ memberId: "dan", actor: "dan", basis: "token" }); return r.ok ? "ok" : `${r.status} ${r.error}`; }, runner = async () => (await one(`SELECT context_job_policy->>'runner_member' AS r FROM org_runtime_config WHERE id=1`)).r, NONE = /^409 .*Claude 나 ChatGPT 에 로그인해 주세요/;
    try {
      assert.match(await take(), NONE, "C4 아무것도 없다");
      await setMemberSecret("gateway", "anthropic_api_key", "", { secret: "sk-test", label: null, meta: {} }, "test"); await accounts.putAccount(itemsPool, { kind: "key", provider: "anthropic", id: "workspace" }, { workspaceSort: 0 });
      assert.match(await take(), NONE, "C3 API 키만 있다"); assert.equal(await runner(), "bob", "거절이면 그대로다");
      await accounts.putAccount(itemsPool, login("shared-claude-000000c2"), { workspaceSort: 1 }); assert.equal(await take(), "ok", "C2 워크스페이스에 로그인 계정이 있다"); assert.equal(await runner(), "dan");
      await itemsPool.query(`DELETE FROM org_ai_account`); assert.match(await take(), NONE);
      const seat = (await import(`${D}/terminal/terminal-isolation.js`)).osUsername("dan"); relay.put(seat, ".codex/auth.json", "{}"); assert.equal(await take(), "ok", "C1 중앙에 ChatGPT 로그인만 있다");
      await itemsPool.query(`UPDATE org_runtime_config SET context_job_session_login = false`); assert.match(await take(), NONE, "중앙 로그인을 이 일에 쓰지 않기로 한 워크스페이스");
      await itemsPool.query(`UPDATE org_runtime_config SET context_job_session_login = true`); relay.broken(true); assert.match(await take(), NONE, "확인하지 못한 것을 «있다» 로 세지 않는다");
    } finally { relay.off(); }
  });

  await t("D9 이어서 쓸 워크스페이스 계정 — 맡기 · 화면이 같은 것을 본다. 직접 설치한 곳에서는 남의 로그인 · 다른 AI 의 것을 세지 않는다", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "op-")), sock = path.join(dir, "op.sock"), op = net.createServer(), NONE = /^409 /, OWN = { claude: "own-claude-00000000000000d1", codex: "own-codex-00000000000000d2" };
    await new Promise((ok) => op.listen(sock, ok)); await itemsPool.query(`DELETE FROM org_ai_account`); await itemsPool.query(`DELETE FROM org_task`);
    await upsertMember({ id: "eve", display_name: "EVE", kind: "human", scopes: ["admin"] }, "test"); await upsertMember({ id: "fay", display_name: "FAY", kind: "human", scopes: [] }, "test");
    const managed = (on) => { process.env.LIVELY_TASK_OP_SOCK = on ? sock : path.join(dir, "none"); }, put = (a, owner) => accounts.putAccount(itemsPool, a, { owner, workspaceSort: 0 }), clear = () => itemsPool.query(`DELETE FROM org_ai_account`);
    const take = async () => { const r = await connect.replaceRunnerFromScreen({ memberId: "eve", actor: "eve", basis: "token" }); return r.ok ? "ok" : `${r.status} ${r.error}`; };
    const view = (id, isAdmin = true) => connect.headlessAccountViewFor({ memberId: id, isAdmin, basis: isAdmin ? "token" : "member" }), spares = async (id) => (await view(id)).mine.spares;
    relay.on();
    try {
      await put(login("bob"), "bob");   // 남(bob)이 승격한 Claude
      managed(false); assert.match(await take(), NONE, "P3 ★ 직접 설치 — 남의 로그인은 그 주인의 컴퓨터로만 간다. 이것만 있으면 맡아도 돌지 못한다"); assert.deepEqual(await spares("eve"), [], "P3 화면도 같다");
      managed(true); assert.deepEqual(await spares("eve"), ["login:anthropic:bob"], "P1 매니지드는 쓴다"); assert.equal(await take(), "ok", "P1");
      const team = (await view("eve")).team.find((x) => x.member === "eve"); assert.deepEqual(team.spares, ["login:anthropic:bob"], "담당의 줄에도 싣는다");
      const plain = await view("fay", false); assert.deepEqual([plain.mine.spares, plain.team], [[], [{ name: "EVE", is_me: false, partial: false, key: "claude" }]], "구성원에게는 싣지 않는다 — 워크스페이스 계정은 이름만 보인다");
      await clear(); await put({ kind: "key", provider: "anthropic", id: "workspace" }, null); assert.deepEqual(await spares("eve"), [], "P2 API 키는 이 일에 쓰지 않는다");
      managed(false); await clear(); await put(login(OWN.claude), "eve"); assert.deepEqual(await spares("eve"), [`login:anthropic:${OWN.claude}`], "P4 자기가 더해 승격한 것"); assert.equal(await take(), "ok", "P4");
      await clear(); await put(login("shared-claude-000000d3"), null); assert.deepEqual([await spares("eve"), await spares("fay")], [["login:anthropic:shared-claude-000000d3"], []], "P5 · P6 주인 없는 로그인은 관리자의 컴퓨터로만 간다");
      await clear(); await put(login(OWN.codex, "openai"), "eve"); const GPT = [`login:openai:${OWN.codex}`], ai = async (context) => resolveHeadlessHarness("eve", null, context);
      assert.deepEqual(await spares("eve"), GPT, "P7 로그인이 하나도 없으면 AI 를 가리지 않는다"); assert.equal(await take(), "ok", "P7");
      assert.deepEqual([await ai(true), await ai(false)], ["codex", "claude"], "P7 ★ 정리 업무를 그 계정의 AI 로 낸다 — Claude 로 내면 계정이 있는데도 영영 이어지지 않는다. 사람이 시킨 위탁은 종전대로다");
      await setMemberSecret("member:eve", "claude_setup_token", "", { secret: CLAUDE, label: null, meta: {} }, "test"); assert.deepEqual(await spares("eve"), [], "P8 ★ Claude 로 도는 사람에게 ChatGPT 는 이어 갈 계정이 아니다 — 같은 AI 안에서만 잇는다"); assert.equal(await ai(true), "claude");
      managed(true); assert.deepEqual(await spares("eve"), GPT, "P8 매니지드는 AI 가 달라도 넘어간다"); managed(false); await deleteMemberSecret("member:eve", "claude_setup_token", "");
      await setMemberSecret("member:eve", "codex_auth_json", "", { secret: "{}", label: null, meta: {} }, "test"); assert.deepEqual(await spares("eve"), GPT, "ChatGPT 로 도는 사람에게는 이어 갈 계정이다"); await deleteMemberSecret("member:eve", "codex_auth_json", "");
      const rest = (a) => accounts.setBlock(a, { limitedUntil: Date.now() + 36e5, refusedAt: null }), FIRST = login(OWN.claude), NEXT = login(OWN.codex, "openai"); await clear(); await put(FIRST, "eve"); await accounts.putAccount(itemsPool, NEXT, { owner: "eve", workspaceSort: 1 });
      assert.deepEqual(await spares("eve"), [`login:anthropic:${OWN.claude}`, ...GPT], "P10 ★ 로그인이 하나도 없으면 두 AI 의 것을 모두 차례대로 센다"); assert.equal(await ai(true), "claude");
      await rest(FIRST); assert.equal(await ai(true), "codex", "P10 ★ 앞의 계정이 쉬는 중이면 쉬지 않는 계정의 AI 로 낸다"); await rest(NEXT); assert.equal(await ai(true), "claude", "P11 모두 쉬면 앞의 것"); for (const a of [FIRST, NEXT]) await accounts.setBlock(a, null);
      await setMemberSecret("member:eve", "codex_auth_json", "", { secret: "{}", label: null, meta: {} }, "test");
      await clear(); await put(login("eve", "openai"), "eve"); for (const on of [false, true]) { managed(on); assert.deepEqual(await spares("eve"), [], "지금 쓰는 그 로그인을 승격한 것은 이어 갈 다른 계정이 아니다"); }
      await itemsPool.query(`ALTER TABLE org_ai_account RENAME TO org_ai_account_later`);
      try { assert.deepEqual(await spares("eve"), [], "P9 배포하는 동안(표가 아직 없다)"); } finally { await itemsPool.query(`ALTER TABLE org_ai_account_later RENAME TO org_ai_account`); }
    } finally { delete process.env.LIVELY_TASK_OP_SOCK; await new Promise((ok) => op.close(ok)); fs.rmSync(dir, { recursive: true, force: true }); relay.off(); }
  });

  await t("D10 자료 정리용 로그인 — 중앙 로그인을 이 일에 쓰지 않는 곳에서만, 그것이 없어 멈춰 있을 때만", async () => {
    const allow = (on) => itemsPool.query(`UPDATE org_runtime_config SET context_job_session_login = $1`, [on]), own = async (id = "gil") => (await connect.headlessStatusFor({ memberId: id, isAdmin: true })).separate_login;
    const seat = (await import(`${D}/terminal/terminal-isolation.js`)).osUsername("gil"), clear = () => itemsPool.query(`DELETE FROM org_task`), NEED = { state: "none", needed: true };
    await itemsPool.query(`DELETE FROM org_ai_account`); await clear(); await upsertMember({ id: "gil", display_name: "GIL", kind: "human", scopes: ["admin"] }, "test"); await itemsPool.query(`UPDATE org_runtime_config SET context_job_policy = '{"runner_member":"gil"}'`);
    relay.on(); relay.put(seat, ".codex/auth.json", "{}");
    try {
      assert.equal(await own(), null, "T1 중앙 로그인으로 도는 곳(기본)");
      await allow(false); assert.deepEqual(await own(), NEED, "T2 ★ 중앙에 로그인해 두었어도 이 일에는 쓰지 않는다"); assert.deepEqual(await own("fay"), { state: "none", needed: false }, "T5 내 이름으로 도는 일이 없다");
      await ran("gil", "claude", "done", "끝", "1 hour", null); assert.deepEqual(await own(), NEED, "★ 사람이 시킨 위탁이 잘 돈 것은 자료 정리가 도는 증거가 아니다");
      await ran("gil", "claude", "done", "끝", "1 hour"); assert.deepEqual(await own(), { state: "none", needed: false }, "다른 계정으로 이미 잘 돌고 있다");
      const refused = (ago) => itemsPool.query(`INSERT INTO org_task(requester, prompt, harness, status, result, finished_at, exec_profile) VALUES ('gil','x','claude','failed','{"auth_failure":{"label":"401"}}', now() - $1::interval, 'context')`, [ago]);
      await refused("30 minutes"); assert.deepEqual(await own(), NEED, "그 뒤에 로그인 탓에 멈췄다");
      await setMemberSecret("member:gil", "claude_setup_token", "", { secret: CLAUDE, label: null, meta: {} }, "test"); assert.equal(await own(), null, "T4 따로 로그인했다");
      await refused("-1 minute"); assert.deepEqual(await own(), { state: "expired", needed: true }, "T3 ★ 따로 한 로그인이 거절됐다");
      await clear(); await deleteMemberSecret("member:gil", "claude_setup_token", ""); await allow(true); assert.equal(await own(), null);
      relay.off();
      process.env.LIVELY_MEMBER_ISOLATION = "off";
      process.env.LIVELY_MULTIPROFILE = "1";
      const { recentAiAccounts }=await import(`${D}/terminal/profiles.js`);
      const scopes=async()=>Object.fromEntries((await recentAiAccounts({userId:"gil",email:"",scopes:[],projects:[]}))
        .filter(a=>a.key==="claude" || a.key==="codex").map(a=>[a.key,a.scope]));
      if (process.platform==="darwin") {
        // 비격리 맥의 Claude는 OS 사용자 단위 키체인을 쓴다. 프로필을 켜도 개인 로그인이 아니다.
        assert.deepEqual(await scopes(),{claude:"shared",codex:"shared"});
        assert.deepEqual(await connect.sessionLoginsOf("gil"),{claude:false,codex:false});
        assert.deepEqual(await own(), NEED, "T11 맥 공유 키체인을 구성원의 개인 로그인으로 보지 않는다");
      } else {
        assert.deepEqual(await scopes(),{claude:"profile",codex:"shared"});
        assert.deepEqual(await own(), { state: "none", needed: false }, "T11 ★ Claude 만 구성원마다 로그인이 나뉘는 서버 — «내 계정» 의 Claude 에 로그인하면 되므로 따로 하라고 먼저 말하지 않는다");
      }
      process.env.LIVELY_MULTIPROFILE = "0";
      assert.deepEqual(await scopes(),{claude:"shared",codex:"shared"});
      assert.deepEqual(await connect.sessionLoginsOf("gil"),{claude:false,codex:false});
      assert.deepEqual(await own(), NEED, "T10 ★ 로그인을 모두가 함께 쓰는 서버 — 거기 로그인은 이 사람의 것이 아니다");
    } finally { relay.off(); delete process.env.LIVELY_MEMBER_ISOLATION; delete process.env.LIVELY_MULTIPROFILE; await allow(true); }
  });
  console.log(`headless-choice pg: ${pass} 통과`);
} finally {
  await itemsPool.end().catch(() => {}); relay.end();
  await su.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`).catch(() => {});
  await su.end();
}
