// D1~D4·P1~P4: CI와 같은, 스키마 초기화를 마친 일회용 PostgreSQL에서 실행한다.
// 홈의 로그인 상태와 시계만 대역이다. 대상 판정·실제 알림 관문·저장·트랜잭션을 함께 본다.
import "../../../scripts/test-apps-root.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const dist = new URL("../../../dist/", import.meta.url);
const { clearTenantResolver, itemsPool, installTenantResolver } = await import(new URL("db/client.js", dist));
const { SINGLE_TENANT_ID } = await import(new URL("db/tenant-column.js", dist));
const { currentTenant, withTenant } = await import(new URL("org/tenant-context.js", dist));
const { notifyMember } = await import(new URL("apps/notify.js", dist));
const { seedBuiltinApps } = await import(new URL("apps/seed.js", dist));
const { unfreezeExecTopology } = await import(new URL("exec-topology.js", dist));
const { logger } = await import(new URL("log.js", dist));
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
     VALUES($1,$2,$3,$4,$5,$6,$7,'all') RETURNING id`,
    [app, tag, ref, app === "notion" ? "page" : "public_channel", route, state, app === "notion" ? "Notion" : "Slack"]);
  for (const [rank, id] of members.entries()) {
    await q(`INSERT INTO collect_unit_member(unit_id, member_id, priority, verified_at, seen_via)
             VALUES($1,$2,$3,now(),ARRAY[$4])`, [r.rows[0].id, id, rank, provider]);
  }
  return r.rows[0].id;
};
const health = (id, state, connector = "*", since = NOW - HOUR) => q(
  `INSERT INTO collect_assignee_state(member_id, connector, state, retry_at, since) VALUES($1,$2,$3,$4,$5)
   ON CONFLICT (tenant_id, member_id, connector) DO UPDATE SET state=EXCLUDED.state, retry_at=EXCLUDED.retry_at`,
  [id, connector, state, new Date(END + DAY), new Date(since)]);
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

  let mainUnit;
  await t("D1 지원하는 활성 단위의 Claude 현재 담당만", async () => {
    mainUnit = await unit("C5999001", [a, b]);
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
    const blocked = new Map([[a, { ...stopped, stoppedUnits: { [mainUnit]: NOW - HOUR } }]]);
    assert.deepEqual(await fixtureTargets(), blocked);
    // 같은 장애를 재시도해도 실패 시작 시각은 유지된다.
    await q("UPDATE collect_assignee_state SET updated_at=$2 WHERE member_id=$1", [a, new Date(NOW)]);
    assert.deepEqual(await fixtureTargets(), blocked);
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

  await t("R1 날짜 없는 명시 종료는 같은 수집 중단에서 한 번만 알림", async () => {
    await reset();
    const work = { ...stopped, stoppedUnits: { 1: NOW - HOUR } };
    const unknown = async () => ({ ...activeLogin(null), accessUntil: END, timeLimit: true });
    const known = async () => ({ ...activeLogin(), accessUntil: END, timeLimit: true });
    const run = (at, state, read = unknown) => sweep({ at, targets: new Map([[a, state]]), read });
    assert.equal((await run(NOW, stopped)).sent, 0, "기한과 중단을 구분할 근거가 둘 다 없으면 건너뜀");
    assert.equal((await run(NOW + 6 * HOUR, work)).sent, 1);
    assert.equal((await run(NOW + 12 * HOUR, work)).sent, 0);
    assert.equal((await run(NOW + 18 * HOUR, work, known)).sent, 0, "같은 중단 중 뒤늦게 날짜가 생김");
    assert.deepEqual(await stages(a), [3]);
    assert.equal((await notices(a))[0].href, "#/connect/_ai?login=claude&why=ended");
    const next = { ...stopped, stoppedUnits: { 1: NOW + DAY } };
    assert.equal((await run(NOW + 30 * HOUR, next)).sent, 1, "다른 중단은 한 번 더 알림");
    assert.deepEqual(await stages(a), [3, 3]);
  });

  await t("R1 날짜를 먼저 본 종료도 같은 중단 중 날짜가 없어지면 알리지 않는다", async () => {
    await reset();
    const targets = new Map([[a, { ...stopped, stoppedUnits: { 1: NOW - HOUR } }]]);
    const expired = (endsAt) => ({ ...activeLogin(endsAt), accessUntil: END, timeLimit: true });
    assert.equal((await sweep({ targets, read: async () => expired(END) })).sent, 1);
    assert.equal((await sweep({ at: NOW + 6 * HOUR, targets, read: async () => expired(null) })).sent, 0);
    assert.deepEqual(await stages(a), [3]);
  });

  // 단위별 중단 시각을 실제 수집 계획에서 읽는다. 홈의 로그인 관측만 대역이다.
  const withTwoUnits = async (test) => {
    await reset();
    const first = await unit("C5999010", [other]);
    const second = await unit("a5999000-0000-0000-0000-000000000002", [other], { app: "notion" });
    const run = async (at, login) => {
      const work = (await fixtureTargets(at)).get(other);
      assert.ok(work?.stopped, "실제로 대체자가 없는 로그인 중단 단위가 남아 있어야 한다");
      return sweep({ at, targets: new Map([[other, work]]), read: async () => login });
    };
    try { await test(first, run); }
    finally {
      await q("DELETE FROM collect_unit WHERE id=ANY($1)", [[first, second]]);
      await q("DELETE FROM collect_assignee_state WHERE member_id=$1", [other]);
    }
  };

  await t("RR1 처음 멈춘 단위가 빠져도 계속 멈춘 단위가 남으면 같은 명시 종료", () => withTwoUnits(async (first, run) => {
    await health(other, "login_broken", "slack", NOW - 2 * HOUR);
    await health(other, "login_broken", "notion", NOW - HOUR);
    const expired = { ...activeLogin(null), timeLimit: true };
    assert.equal((await run(NOW, expired)).sent, 1);
    await q("UPDATE collect_unit SET state='excluded' WHERE id=$1", [first]);
    assert.equal((await run(NOW + 6 * HOUR, expired)).sent, 0);
    assert.deepEqual(await stages(other), [3]);
    await q("DELETE FROM collect_assignee_state WHERE member_id=$1 AND connector='notion'", [other]);
    await health(other, "login_broken", "notion", NOW + 8 * HOUR);
    assert.equal((await run(NOW + 12 * HOUR, expired)).sent, 1, "같은 단위라도 복구 뒤 새로 멈췄으면 새 사건");
    assert.deepEqual(await stages(other), [3, 3]);
  }));

  await t("RR2 기한 A의 중단 단위가 남아 있어도 새 로그인 B의 종료를 한 번 알림", () => withTwoUnits(async (_first, run) => {
    await health(other, "login_broken", "slack", NOW - HOUR);
    const endB = NOW + 2 * DAY;
    assert.equal((await run(NOW, { ...activeLogin(NOW), timeLimit: true })).sent, 1);
    assert.equal((await run(NOW + 6 * HOUR, { ...activeLogin(null), timeLimit: true })).sent, 0);
    assert.equal((await run(NOW + 12 * HOUR, activeLogin(endB))).sent, 1, "나머지 단위는 새 로그인 B로 모으는 중");
    await health(other, "login_broken", "notion", endB);
    const expiredB = { ...activeLogin(endB), timeLimit: true };
    assert.equal((await run(endB, expiredB)).sent, 1);
    assert.equal((await run(endB + 6 * HOUR, expiredB)).sent, 0);
    const ended = (await notices(other)).filter((n) => n.dedupe_key.endsWith(":3"));
    assert.deepEqual(ended.map((n) => n.dedupe_key), [NOW, endB].map((at) =>
      `ai-login-ends:claude:${new Date(at).toISOString()}:3`));
  }));

  await t("RR2 기한 모르는 A의 단위가 남아 있어도 이미 끝난 새 로그인 B를 알림", () => withTwoUnits(async (_first, run) => {
    await health(other, "login_broken", "slack", NOW - HOUR);
    const expired = (endsAt) => ({ ...activeLogin(endsAt), timeLimit: true });
    assert.equal((await run(NOW, expired(null))).sent, 1);
    const endB = NOW + DAY;
    await health(other, "login_broken", "notion", endB);
    assert.equal((await run(endB, expired(null))).sent, 0, "기한 없는 관측으로는 이어지는 중단을 반복해서 알리지 않음");
    assert.equal((await run(endB + 6 * HOUR, expired(endB))).sent, 1, "새 중단이 있으면 옛 날짜 없는 알림을 새 기한에 연결하지 않음");
    assert.equal((await run(endB + 12 * HOUR, expired(endB))).sent, 0);
    assert.deepEqual(await stages(other), [3, 3]);
  }));

  await t("RR2 자격을 읽지 못한 점검에서도 관측한 새 중단을 옛 로그인과 섞지 않음", () => withTwoUnits(async (_first, run) => {
    await health(other, "login_broken", "slack", NOW - HOUR);
    assert.equal((await run(NOW, { ...activeLogin(null), timeLimit: true })).sent, 1);
    const endB = NOW + DAY;
    await health(other, "login_broken", "notion", endB);
    assert.equal((await run(endB, null)).sent, 0, "자격을 읽지 못하면 보내지 않음");
    await q("DELETE FROM collect_assignee_state WHERE member_id=$1 AND connector='notion'", [other]);
    const expiredB = { ...activeLogin(endB), timeLimit: true };
    assert.equal((await run(endB + 6 * HOUR, expiredB)).sent, 1, "새 중단이 빠져도 이미 본 변경은 남아 있음");
    assert.equal((await run(endB + 12 * HOUR, expiredB)).sent, 0);
    assert.deepEqual(await stages(other), [3, 3]);
  }));

  await t("RR2 유효한 로그인을 관측한 뒤 기한 없는 옛 종료를 새 날짜에 연결하지 않음", async () => {
    await reset();
    const targets = new Map([[a, { assigned: true, stopped: true, stoppedUnits: { 1: NOW - HOUR } }]]);
    const endB = NOW + 20 * DAY;
    const expired = (endsAt) => ({ ...activeLogin(endsAt), timeLimit: true });
    assert.equal((await sweep({ targets, read: async () => expired(null) })).sent, 1);
    assert.equal((await sweep({ at: NOW + 6 * HOUR, targets, read: async () => activeLogin(endB) })).sent, 0);
    assert.equal((await sweep({ at: endB, targets, read: async () => expired(endB) })).sent, 1);
    assert.deepEqual(await stages(a), [3, 3]);
  });

  await t("RR2 옛 장부의 중단 키는 날짜 없는 실제 발송을 확인한 경우에만 새 기한과 연결", async () => {
    const since = NOW - HOUR;
    const targets = new Map([[a, { ...stopped, stoppedUnits: { 1: since } }]]);
    const stopKey = `stopped:${since}`;
    const seed = (history) => q(
      `INSERT INTO member_ai_login_notice(member_id, provider, looked_at, sent_stages)
       VALUES($1,'claude',$2,$3)`, [a, new Date(NOW - 6 * HOUR), history]);
    const ended = (endsAt) => ({ ...activeLogin(endsAt), timeLimit: true });
    await reset();
    await seed({ [stopKey]: 3, [new Date(NOW).toISOString()]: 3 });
    assert.equal((await sweep({ targets, read: async () => ended(null) })).sent, 0);
    assert.equal((await sweep({ at: NOW + 6 * HOUR, targets, read: async () => ended(END) })).sent, 1);
    assert.deepEqual(await stages(a), [3]);

    await reset();
    await seed({ [stopKey]: 3 });
    const old = await notifyMember({ appId: "ai-session", memberId: a, title: "시험 알림", dedupe_key: `ai-login-ends:claude:${stopKey}:3` });
    assert.ok(old.ok && "notification" in old);
    assert.equal((await sweep({ targets, read: async () => ended(END) })).sent, 0);
    assert.deepEqual(await stages(a), [3]);
  });

  await t("R2 실제 구성원 중계 오류 횟수를 자격 없음과 구분한다", async () => {
    await reset();
    const root = mkdtempSync(path.join(tmpdir(), "expiry-pg-relay-"));
    const relay = path.join(root, "relay.cjs");
    const clue = "RELAY_FIXTURE_VALUE";
    writeFileSync(relay, `#!${process.execPath}
require("fs").readFileSync(0);
const owner = process.argv[2];
if (owner === ${JSON.stringify(`box_${a}`)}) {
  process.stderr.write(${JSON.stringify(clue)});
  process.exit(7);
}
process.stdout.write(owner === ${JSON.stringify(`box_${b}`)} ? ${JSON.stringify(JSON.stringify(activeLogin()))} : "null");
`, { mode: 0o700 });
    const previousExec = process.env.LIVELY_MEMBER_EXEC;
    const previousIsolation = process.env.LIVELY_MEMBER_ISOLATION;
    const warn = logger.warn;
    const logged = [];
    process.env.LIVELY_MEMBER_EXEC = relay;
    process.env.LIVELY_MEMBER_ISOLATION = "on";
    unfreezeExecTopology();
    logger.warn = (...args) => { logged.push(args); };
    try {
      const result = await sweepLoginExpiry({
        now: () => NOW, reliant: async () => new Map([[a, declared], [b, declared], [other, declared]]),
      });
      assert.deepEqual(result, { reliant: 3, looked: 3, sent: 1, failed: 1 });
      assert.equal(logged.length, 1);
      assert.ok(!JSON.stringify(logged).includes(clue), "중계 오류 원문은 출력하지 않는다");
      assert.deepEqual(await stages(b), [1]);
      assert.deepEqual(await stages(a), []);
      assert.deepEqual(await stages(other), []);
    } finally {
      logger.warn = warn;
      if (previousExec === undefined) delete process.env.LIVELY_MEMBER_EXEC;
      else process.env.LIVELY_MEMBER_EXEC = previousExec;
      if (previousIsolation === undefined) delete process.env.LIVELY_MEMBER_ISOLATION;
      else process.env.LIVELY_MEMBER_ISOLATION = previousIsolation;
      unfreezeExecTopology();
      rmSync(root, { recursive: true, force: true });
    }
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

  await t("R3 기한 A→B→A에서 이력 삭제와 상관없이 단계마다 한 번", async () => {
    await reset();
    const endB = END + 1_000;
    const at = (time, endsAt, work = declared) =>
      sweep({ at: time, targets: new Map([[a, work]]), read: async () => activeLogin(endsAt) });
    assert.equal((await at(NOW, END)).sent, 1);
    // 알림 이력이 먼저 사라져도 발송 장부가 그 단계를 기억해야 한다.
    await q("DELETE FROM org_app_notification WHERE member_id=$1", [a]);
    assert.equal((await at(NOW + 6 * HOUR, endB)).sent, 1);
    assert.equal((await at(NOW + 12 * HOUR, END)).sent, 0);
    assert.equal((await at(END - DAY, END)).sent, 1);
    assert.equal((await at(END - DAY + 6 * HOUR, endB)).sent, 1);
    assert.equal((await at(END - DAY + 12 * HOUR, END)).sent, 0);
    const stopA = { ...stopped, stoppedUnits: { 1: END } };
    const stopB = { ...stopped, stoppedUnits: { 1: END + 6 * HOUR } };
    assert.equal((await at(END, END, stopA)).sent, 1);
    assert.equal((await at(END + 6 * HOUR, endB, stopB)).sent, 1);
    assert.equal((await at(END + 12 * HOUR, END, stopA)).sent, 0);
    assert.deepEqual(await stages(a), [1, 2, 2, 3, 3]);
  });

  await t("R3 기존 단일 장부에 있던 단계도 기한이 바뀌었다가 돌아올 때 유지", async () => {
    await reset();
    await q(`INSERT INTO member_ai_login_notice(member_id, provider, looked_at, ends_at, stage)
             VALUES($1,'claude',$2,$3,1)`, [a, new Date(NOW - 6 * HOUR), new Date(END)]);
    assert.equal((await sweep({ read: async () => activeLogin(END - 1_000) })).sent, 1);
    assert.equal((await sweep({ at: NOW + 6 * HOUR })).sent, 0);
    assert.deepEqual(await stages(a), [1]);
  });

  await t("R3 예전 장부에서 다른 기한이 최신이어도 이미 전달한 단계는 복원", async () => {
    await reset();
    const key = `ai-login-ends:claude:${new Date(END).toISOString()}:2`;
    const oldAlert = await notifyMember({ appId: "ai-session", memberId: a, title: "시험 알림", dedupe_key: key });
    assert.ok(oldAlert.ok && "notification" in oldAlert);
    await q(`INSERT INTO member_ai_login_notice(member_id, provider, looked_at, ends_at, stage)
             VALUES($1,'claude',$2,$3,1)`, [a, new Date(NOW - 6 * HOUR), new Date(END + DAY)]);
    assert.equal((await sweep()).sent, 0, "다른 기한으로 바뀌기 전에 1일 안내까지 전달한 날짜다");
    await q("DELETE FROM org_app_notification WHERE member_id=$1", [a]);
    assert.equal((await sweep({ at: END - DAY })).sent, 0, "옛 이력이 삭제돼도 새 발송 장부에서 복원한 단계가 남음");
    assert.deepEqual(await stages(a), []);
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
    const { rows: [ledger] } = await q("SELECT sent_stages FROM member_ai_login_notice WHERE member_id=$1", [a]);
    assert.deepEqual(ledger.sent_stages, { [new Date(END).toISOString()]: 1 });
    assert.equal((await sweep({ at: END - DAY + 12 * HOUR })).sent, 1);
    assert.equal((await sweep({ at: END - DAY + 18 * HOUR })).sent, 0);
    assert.deepEqual(await stages(a), [1, 2]);

    await reset();
    const targets = new Map([[a, { ...stopped, stoppedUnits: { 1: NOW - HOUR } }]]);
    const read = async () => ({ ...activeLogin(null), timeLimit: true });
    assert.equal((await sweep({ targets, read, send: failAfterInsert })).failed, 1);
    assert.equal(inserted, 2, "날짜 없는 종료도 실제 삽입 뒤 롤백했다");
    assert.deepEqual(await stages(a), []);
    assert.equal((await sweep({ at: NOW + 6 * HOUR, targets, read })).sent, 1, "롤백한 종료 사건은 다시 발송한다");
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
