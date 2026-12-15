// D1~D4·P1~P4: CI와 같은, 스키마 초기화를 마친 일회용 PostgreSQL에서 실행한다.
// 홈의 로그인 상태와 시계만 대역이다. 대상 판정·실제 알림 관문·저장·트랜잭션을 함께 본다.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const dist = new URL("../../../dist/", import.meta.url);
const { clearTenantResolver, itemsPool, installTenantResolver } = await import(new URL("db/client.js", dist));
const { SINGLE_TENANT_ID } = await import(new URL("db/tenant-column.js", dist));
const { currentTenant, withTenant } = await import(new URL("org/tenant-context.js", dist));
const { notifyMember } = await import(new URL("apps/notify.js", dist));
const { seedBuiltinApps } = await import(new URL("apps/seed.js", dist));
const { setMemberAiRoute } = await import(new URL("org/store/connect-pref.js", dist));
const { reliantMembers, sweepLoginExpiry } = await import(new URL("org/credentials/login-expiry.js", dist));

const tag = `expiry-${randomUUID().slice(0, 8)}`;
const [a, b, other, off, bot] = ["a", "b", "other", "off", "bot"].map((suffix) => `${tag}-${suffix}`);
const ids = [a, b, other, off, bot];
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-15T03:00:00.000Z");
const END = NOW + 7 * DAY;
const declared = { assigned: true, stopped: false };
const stopped = { assigned: false, stopped: true };
const activeLogin = (endsAt = END) => ({ endsAt, accessUntil: NOW - 1, renewable: true, timeLimit: false });
const q = (sql, args) => itemsPool.query(sql, args);
const notices = async (id) => (await q(
  `SELECT tenant_id, member_id, href, dedupe_key FROM org_app_notification
    WHERE member_id=$1 AND dedupe_key LIKE 'ai-login-ends:%' ORDER BY created_at`, [id])).rows;
const stages = async (id) => (await notices(id)).map((n) => Number(n.dedupe_key.split(":").at(-1)));
const reset = async () => {
  await q("DELETE FROM org_app_notification WHERE member_id=ANY($1) AND dedupe_key LIKE 'ai-login-ends:%'", [ids]);
  await q("DELETE FROM member_ai_login_notice WHERE member_id=ANY($1)", [ids]);
};
const fixtureTargets = async (now = NOW) => {
  const members = await reliantMembers(now);
  return new Map([...members].filter(([id]) => ids.includes(id)));
};
const sweep = ({ at = NOW, targets = new Map([[a, declared]]), read = async () => activeLogin(), send } = {}) =>
  sweepLoginExpiry({ now: () => at, reliant: async () => targets, read, ...(send ? { send } : {}) });
const unit = async (ref, members, { app = "slack", state = "active", route = "member_ai", provider = "claude" } = {}) => {
  const r = await q(
    `INSERT INTO collect_unit(app, instance, ref, kind, route, state, connector, visibility)
     VALUES($1,$2,$3,'public_channel',$4,$5,'Slack','all') RETURNING id`, [app, tag, ref, route, state]);
  for (const [rank, id] of members.entries()) {
    await q(`INSERT INTO collect_unit_member(unit_id, member_id, priority, verified_at, seen_via)
             VALUES($1,$2,$3,now(),ARRAY[$4])`, [r.rows[0].id, id, rank, provider]);
  }
  return r.rows[0].id;
};
const health = (id, state, connector = "*") => q(
  `INSERT INTO collect_assignee_state(member_id, connector, state, retry_at) VALUES($1,$2,$3,$4)
   ON CONFLICT (tenant_id, member_id, connector) DO UPDATE SET state=EXCLUDED.state, retry_at=EXCLUDED.retry_at`,
  [id, connector, state, new Date(END + DAY)]);
const clearHealth = () => q("DELETE FROM collect_assignee_state WHERE member_id=ANY($1)", [ids]);
const cfg = { schedule: process.env.LIVELY_COLLECT_SCHEDULE };
delete process.env.LIVELY_COLLECT_SCHEDULE;

let failures = 0;
const t = async (name, fn) => {
  try { await fn(); console.log(`ok ${name}`); }
  catch (error) { failures++; console.error(`실패 ${name}`, error); }
};

try {
  await seedBuiltinApps(undefined, undefined, { only: ["ai-session"] });
  for (const id of ids) {
    await q("INSERT INTO org_member(id, email, display_name, state, kind) VALUES($1,$2,$1,$3,$4)",
      [id, `${id}@example.test`, id === off ? "inactive" : "active", id === bot ? "agent" : "human"]);
  }

  await t("D1 지원하는 활성 단위의 Claude 현재 담당만", async () => {
    await unit("C5999001", [a, b]);
    await unit("C5999002", [other], { state: "candidate" });
    await unit("C5999003", [other], { app: "linear" });
    await unit("C5999004", [other], { provider: "chatgpt" });
    await unit("bad-ref", [other]);
    const collectorUnit = await unit("C5999005", [other], { route: "lively_collector" });
    const c = await q(`INSERT INTO org_collector(key, preset_key, instance_key, enabled) VALUES($1,'slack',$1,true) RETURNING id`, [tag]);
    await q("INSERT INTO collect_unit_reader(unit_id, collector_id, priority, verified_at) VALUES($1,$2,10,now())",
      [collectorUnit, c.rows[0].id]);
    await q(`INSERT INTO org_task(requester, prompt, harness, exec_profile, node_id, status, finished_at)
             VALUES($1,'fixture','claude','context','central','done',$2)`, [other, new Date(NOW - HOUR)]);
    assert.deepEqual(await fixtureTargets(), new Map([[a, declared]]));
    await setMemberAiRoute(a, "slack", "claude", false);
    assert.deepEqual(await fixtureTargets(), new Map([[b, declared]]));
    await q("DELETE FROM member_connect_pref WHERE member_id=$1", [a]);
  });

  await t("D2 대체자가 없고 로그인 때문에 모으지 못할 때 첫 Claude 후보에게만", async () => {
    await health(a, "login_broken");
    assert.deepEqual(await fixtureTargets(), new Map([[b, declared]]));
    await health(b, "login_broken");
    assert.deepEqual(await fixtureTargets(), new Map([[a, stopped]]));
    const r = await sweep({ at: END, targets: await fixtureTargets(END), read: async () => activeLogin() });
    assert.equal(r.sent, 1);
    assert.deepEqual(await stages(a), [3]);
    assert.deepEqual(await stages(b), []);
    await clearHealth();
    await health(a, "quota");
    await health(b, "connector_missing", "slack");
    assert.deepEqual(await fixtureTargets(), new Map());
    await clearHealth();
  });

  await t("D3 수집 정책이나 정기 수집이 꺼진 워크스페이스에서는 조회하지 않음", async () => {
    const { rows: [cfgRow] } = await q("SELECT allow_member_ai_connectors FROM org_runtime_config WHERE id=1");
    assert.ok(cfgRow, "시험용 워크스페이스 설정이 필요합니다");
    try {
      await q("UPDATE org_runtime_config SET allow_member_ai_connectors=false WHERE id=1");
      assert.deepEqual(await fixtureTargets(), new Map());
    } finally {
      await q("UPDATE org_runtime_config SET allow_member_ai_connectors=$1 WHERE id=1", [cfgRow.allow_member_ai_connectors]);
    }
    process.env.LIVELY_COLLECT_SCHEDULE = "off";
    try { assert.deepEqual(await fixtureTargets(), new Map()); }
    finally { delete process.env.LIVELY_COLLECT_SCHEDULE; }
  });

  await t("P1 단계별 한 번, 주기에 지난 단계는 보충하지 않음", async () => {
    await reset();
    assert.equal((await sweep()).sent, 1);
    assert.equal((await sweep({ at: NOW + 3 * HOUR - 1 })).looked, 0);
    assert.equal((await sweep({ at: NOW + 3 * HOUR })).looked, 1);
    assert.equal((await sweep({ at: END - DAY })).sent, 1);
    assert.equal((await sweep({ at: END, targets: new Map([[a, stopped]]) })).sent, 1);
    assert.equal((await sweep({ at: END + DAY, targets: new Map([[a, stopped]]) })).sent, 0);
    assert.deepEqual(await stages(a), [1, 2, 3]);
    assert.ok((await notices(a)).every((n) => n.member_id === a && n.href.startsWith("#/connect/_ai?login=claude&why=")));
    await reset();
    await sweep({ at: END - DAY });
    assert.deepEqual(await stages(a), [2]);
    await reset();
    await sweep({
      at: END - DAY, targets: new Map([[a, stopped]]),
      read: async () => ({ ...activeLogin(), accessUntil: 0, timeLimit: true }),
    });
    await sweep({ at: END - DAY + 6 * HOUR });
    assert.deepEqual(await stages(a), [3], "종료를 알린 같은 로그인의 앞 단계는 다시 보내지 않는다");
  });

  await t("D4 대상 없음, 미확인 날짜, 비활성·사람 아님, 읽기 오류와 회복", async () => {
    await reset();
    let reads = 0;
    const read = async (id) => {
      reads++;
      if (id === a) throw new Error("fixture read failure");
      return id === b ? activeLogin() : null;
    };
    assert.deepEqual(await sweep({ targets: new Map(), read }), { reliant: 0, looked: 0, sent: 0, failed: 0 });
    assert.equal(reads, 0);
    const targets = new Map(ids.map((id) => [id, declared]));
    assert.deepEqual(await sweep({ targets, read }), { reliant: 5, looked: 3, sent: 1, failed: 1 });
    assert.equal(reads, 3);
    assert.deepEqual(await stages(b), [1]);
    assert.deepEqual(await stages(a), []);
    assert.deepEqual(await stages(other), []);
    assert.equal((await sweep({ at: NOW + 6 * HOUR })).sent, 1, "다음 점검에서 읽기가 회복되면 보낸다");
    assert.equal((await sweep({ at: NOW + 6 * HOUR, targets: new Map([[other, declared]]) })).sent, 1);
    await sweep({ at: NOW + 12 * HOUR, read: async () => null });
    assert.equal((await sweep({ at: NOW + 18 * HOUR })).sent, 0, "날짜를 한 번 못 읽어도 같은 로그인 단계는 유지한다");
    assert.deepEqual(await stages(a), [1]);
  });

  await t("P2 1초 차이인 새 로그인도 이전 단계와 별도로 알림", async () => {
    await reset();
    await sweep();
    const changed = END + 1_000;
    await sweep({ at: NOW + 6 * HOUR, read: async () => activeLogin(changed) });
    assert.deepEqual(await stages(a), [1, 1]);
    const keys = (await notices(a)).map((n) => n.dedupe_key);
    assert.equal(new Set(keys).size, 2);
  });

  await t("P2 재로그인 뒤 이전에 시작한 조회가 늦게 끝나도 이전 알림은 저장되지 않음", async () => {
    await reset();
    const { promise: entered, resolve: inRead } = Promise.withResolvers();
    const { promise: hold, resolve: unblock } = Promise.withResolvers();
    const old = sweep({ read: async () => { inRead(); await hold; return activeLogin(); } });
    try {
      const won = await Promise.race([entered.then(() => true), old.then(() => false)]);
      assert.equal(won, true);
      assert.equal((await sweep({ at: NOW + 6 * HOUR, read: async () => activeLogin(END + 1_000) })).sent, 1);
    } finally {
      unblock();
      assert.equal((await old).sent, 0);
    }
    assert.deepEqual(await stages(a), [1]);
    assert.ok((await notices(a))[0].dedupe_key.endsWith(`${new Date(END + 1_000).toISOString()}:1`));
  });

  await t("P3 게이트웨이 동시 점검에서 파일 읽기·알림 저장 한 번", async () => {
    await reset();
    let reads = 0;
    const read = async () => { reads++; await delay(75); return activeLogin(); };
    const two = await Promise.all([sweep({ read }), sweep({ read })]);
    assert.equal(reads, 1);
    assert.equal(two[0].sent + two[1].sent, 1);
    assert.deepEqual(await stages(a), [1]);
  });

  await t("P3 저장 직전 거절과 저장 직후 오류를 재시도해도 단계별 한 번", async () => {
    await reset();
    await sweep();
    const denied = await sweep({ at: END - DAY, send: async () => ({ ok: false, denial: "notify-app-inactive" }) });
    assert.equal(denied.failed, 1);
    let inserted = 0;
    const failAfterInsert = (notice, commit) => notifyMember(notice, (insert) => commit(async (client) => {
      await insert(client);
      inserted++;
      throw new Error("fixture rollback after notification insert");
    }));
    const aborted = await sweep({ at: END - DAY + 6 * HOUR, send: failAfterInsert });
    assert.equal(aborted.failed, 1);
    assert.equal(inserted, 1, "실제 이력 저장까지 도달했다");
    assert.deepEqual(await stages(a), [1]);
    const { rows: [ledger] } = await q("SELECT stage FROM member_ai_login_notice WHERE member_id=$1", [a]);
    assert.equal(ledger.stage, 1);
    assert.equal((await sweep({ at: END - DAY + 12 * HOUR })).sent, 1);
    assert.equal((await sweep({ at: END - DAY + 18 * HOUR })).sent, 0);
    assert.deepEqual(await stages(a), [1, 2]);
  });

  await t("P3 커밋 직후 응답을 잃어도 다음 점검에서 중복 저장하지 않음", async () => {
    await reset();
    const lost = await sweep({ send: async (notice, commit) => {
      await notifyMember(notice, commit);
      throw new Error("fixture failure after commit");
    } });
    assert.equal(lost.failed, 1);
    assert.deepEqual(await stages(a), [1], "실제 커밋까지 도달했다");
    assert.equal((await sweep({ at: NOW + 6 * HOUR })).sent, 0);
    assert.deepEqual(await stages(a), [1]);
  });

  await t("P4 같은 구성원이 두 워크스페이스에서 따로 한 번씩 알림", async () => {
    await reset();
    const tenant = { id: randomUUID(), slug: tag };
    installTenantResolver(() => currentTenant()?.id ?? SINGLE_TENANT_ID);
    try {
      assert.equal((await sweep()).sent, 1);
      const read = async () => activeLogin(END - 1_000);
      assert.equal((await withTenant(tenant, () => sweep({ read }))).sent, 1);
      assert.equal((await withTenant(tenant, () => sweep({ at: NOW + 6 * HOUR, read }))).sent, 0);
      const rows = await notices(a);
      assert.deepEqual(rows.map((n) => n.tenant_id).sort(), [SINGLE_TENANT_ID, tenant.id].sort());
    } finally { clearTenantResolver(); }
  });
} finally {
  if (cfg.schedule === undefined) delete process.env.LIVELY_COLLECT_SCHEDULE;
  else process.env.LIVELY_COLLECT_SCHEDULE = cfg.schedule;
  try {
    await reset();
    await q("DELETE FROM collect_unit WHERE instance=$1", [tag]);
    await q("DELETE FROM org_collector WHERE key=$1", [tag]);
    await clearHealth();
    await q("DELETE FROM member_connect_pref WHERE member_id=ANY($1)", [ids]);
    await q("DELETE FROM org_task WHERE requester=$1", [other]);
    await q("DELETE FROM org_member WHERE id=ANY($1)", [ids]);
  } finally { await itemsPool.end(); }
}
process.exitCode = failures ? 1 : 0;
