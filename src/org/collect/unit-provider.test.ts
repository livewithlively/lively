// 수집 단위 표의 **제공자 축** (#5999 · 설계 #4930 §5) — 판정은 순수로, 저장 배선은 가짜 저장으로(실제 Postgres 없이).
//  «누가 어느 제공자(claude · chatgpt)의 계정으로 이 단위를 볼 수 있는가» 가 담당 고르기 · 맡은 단위 · 확인 대기 · 링크 시도에서 갈리는지 본다.
//  SQL 이 지키는 사실(목록이 seen_via 를 덧붙이나 바꾸나 · «전부» 빼기 · 시도 칸의 실제 값 · 옛 꼴 INSERT 의 기본값)은
//  collect-unit.pg-test.mjs 의 N 행 · collect-links.pg-test.mjs 의 T12 가 실제 Postgres 로 본다.
//
//  가짜 저장은 이 모듈들이 내는 문장만 안다(모르는 문장은 던진다). 두 가지를 **문장에서 읽는다**: ① 확인 대기 읽기는 문장이 제공자 조건
//  (seen_via @> …)을 실었을 때만 그 인자로 거른다 — 조건을 빼면 다른 제공자로 본 단위의 대기가 실제로 딸려 온다 ② 링크 시도는 문장이
//  이름 붙인 칸을 올린다 — 칸을 잘못 고르면 다른 제공자의 시도 수가 실제로 오른다.
//
//  엣지 표(사양 → 시나리오)
//   ── T 담당 고르기(순수) ──
//   T1 seen_via 가 없는 줄(옛 줄) · ['claude'] 줄은 종전과 같은 담당 · 같은 모양(provider 칸 없음)      T2 chatgpt 로만 본 줄 — 관문이 닫혀 있으면 후보가 아니다 · 열리면 담당
//   T3 두 제공자로 본 사람 — Claude 가 끊겨도 chatgpt 로 그 사람이 모은다 · 반대도 · 둘 다 끊기면 모두 끊김      T4 사람 순서가 먼저 · 그 안에서 claude 먼저
//   T5 ai=false 줄은 seen_via 가 무엇이든 후보가 아니다 · 빈 seen_via 도      T6 관문에 걸린 쌍뿐이면 «모을 사람 없음» 이지 «모두 끊김» 이 아니다
//   T7 알림은 Claude 쌍의 끊김만 — chatgpt 쌍의 끊김으로 Claude 알림을 내지 않는다      T8 읽은 위치는 담당 쌍의 판만(같은 사람의 다른 제공자 판은 거절)
//   T9 «나만» 단위는 주인의 쌍만
//   ── S 저장 배선 ──
//   S1 chatgpt 로 본 줄이 없으면 스위치를 읽지 않는다(문장이 하나도 늘지 않는다)      S2 스위치 NULL · 거짓 · 읽기 실패 → 후보 아님 · 참 → 담당
//   S3 스위치는 받은 연결로 읽는다(풀을 쓰지 않는다)      S4 맡은 단위 · 때가 된 단위는 그 제공자로 맡은 것만
//   S5 seen_via 칸이 없는 행은 claude · 모르는 값은 버린다
//   ── L 목록 기록 ──
//   L1 제공자를 생략하면 claude 로 적는다 · chatgpt 를 주면 chatgpt 로      L2 모르는 제공자는 400(쓰기 0)      L3 «전부» 빼기는 제공자를 가리지 않는다
//   ── P 확인 대기 ──
//   P1 Claude 판 — 스위치 · 건강을 읽지 않는다 · Claude 로 본 단위의 대기만      P2 ChatGPT 판 — 스위치가 꺼져 있으면 0(대기를 읽지도 않는다)
//   P3 ChatGPT 판 — chatgpt 로 본 단위의 대기만 · 그 제공자의 건강이 끊긴 앱은 빠진다(Claude 건강은 보지 않는다)
//   P4 주기 판 고르기 — 제공자마다 · ChatGPT 는 계획과 같은 관문
//   ── K 링크 시도 ──
//   K1 Claude 판의 실패는 tries 만 올린다 · ChatGPT 판의 실패는 chatgpt_tries 만      K2 새 줄의 시도 1 도 그 제공자의 칸에
//   K3 실을 링크 고르기 — 쉬기 · 상한을 그 제공자의 칸으로 · 제공자를 인자로
//   ── D 스키마 ──
//   D1 새 칸 셋은 ADD COLUMN IF NOT EXISTS 이고 NOT NULL 칸에는 기본값이 있다(옛 코드의 INSERT 가 그대로 선다)
//   D2 새 칸을 모르는 INSERT(토큰 수집기 · 이관)는 지금도 칸을 적지 않는다 — 기본값 {claude} 에 기댄다
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { itemsPool } from "../../db/client.js";
import { dueAssignments, listAssignedUnits, loadUnits, planUnits, recordUnitListing } from "./unit-store.js";
import { pendingProofs, proofDueMembers } from "./unit-proof.js";
import { pendingLinksFor, recordLinks, storeLinkedReads } from "./link-store.js";
import {
  ANY_CONNECTOR, assigneeProvider, canAdvanceCursor, healthIndex, noticeTargets, planUnit,
  type PlanCandidate, type PlanHealth, type PlanUnit, type UnitPlan,
} from "./unit-plan.js";
import type { CollectProvider } from "./run-provider.js";
import { initV6CollectUnit } from "../../v6/schema/collect-unit.js";
import { initV6CollectTrigger } from "../../v6/schema/collect-trigger.js";

const T0 = Date.UTC(2026, 11, 13, 0, 0, 0), H = 3600_000;
const iso = (ms: number): string => new Date(ms).toISOString();

// ── 가짜 저장 ────────────────────────────────────────────────────────────────
const sqls: Array<[string, unknown[]]> = [];
let switchRow: Record<string, unknown> | Error = { collect_chatgpt_enabled: null };
let healthRows: Array<Record<string, unknown>> = [];
let unitRows: Array<Record<string, unknown>> = [];
let proofRows: Array<{ unit_id: number; member_id: string; app: string; connector: string | null; seen_via: string[]; requested_ms: number }> = [];
const links = new Map<string, Record<string, number>>();   // ref → 시도 칸들
let poolReads = 0;

async function fakeQuery(sqlIn: unknown, p: unknown[] = []): Promise<{ rows: Array<Record<string, unknown>>; rowCount: number }> {
  const sql = String(sqlIn).replace(/\s+/g, " ").trim();
  sqls.push([sql, p]);
  const done = (rows: Array<Record<string, unknown>> = []) => ({ rows, rowCount: rows.length });
  if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return done();
  if (sql === "SELECT collect_chatgpt_enabled FROM org_runtime_config WHERE id=1") {
    if (switchRow instanceof Error) throw switchRow;
    return done([switchRow]);
  }
  if (sql.startsWith("SELECT member_id, connector, state, reason, since, retry_at, notified_at FROM collect_assignee_state")) {
    return done(healthRows.filter((h) => (p[0] as string[]).includes(String(h.member_id))));
  }
  //  (#5999 · 2026-12-14) 구성원이 끈 «AI 계정으로 모으기» — 이 파일의 장면에는 끈 사람이 없다(그 집행은 unit-member-off.test.ts 가 본다).
  if (sql.startsWith("SELECT member_id, app, ai_off FROM member_connect_pref")) return done();
  if (sql.startsWith("SELECT u.id, u.app")) {
    const scope = typeof p[0] === "string" ? [p[0]] : null;
    return done(unitRows.filter((u) => !scope || (u.members as Array<{ member_id: string }>).some((m) => scope.includes(m.member_id))));
  }
  if (sql.startsWith("SELECT parent_id, ref FROM collect_unit WHERE parent_id")) return done();
  // ── 목록 기록 ──
  if (sql.startsWith("SELECT email FROM org_member") || sql.startsWith("SELECT ref, kind FROM collect_unit WHERE app=$1")) return done();
  if (sql.startsWith("INSERT INTO collect_unit(")) return done([{ id: 900, created: true }]);
  if (sql.startsWith("INSERT INTO collect_unit_member(")) return done([{ joined: true }]);
  if (sql.startsWith("SELECT u.id FROM collect_unit u JOIN collect_unit_member m") || sql.startsWith("DELETE FROM collect_unit_member m USING")
    || sql.startsWith("UPDATE collect_unit_member m SET seen_via") || sql.startsWith("SELECT DISTINCT source_id FROM collect_unit_source")) return done();
  // ── 확인 대기 — 제공자 조건은 문장이 실었을 때만 건다(머리말 ①) ──
  const proofOf = (provArg: unknown, cond: string) => proofRows.filter((r) => !sql.includes(cond) || r.seen_via.includes(String(provArg)));
  if (sql.startsWith("SELECT p.unit_id, u.app, u.instance, u.ref, u.kind")) {
    return done(proofOf(p[4], "sv.seen_via @> ARRAY[$5::text]").filter((r) => r.member_id === p[0]).slice(0, Number(p[2]))
      .map((r) => ({ unit_id: r.unit_id, app: r.app, instance: "T1", ref: `C${r.unit_id}`, kind: "private_channel", connector: r.connector, newest_ts: [] })));
  }
  if (sql.startsWith("SELECT p.member_id, count(*)::int AS units")) {
    const by = new Map<string, { member_id: string; units: number; oldest_ms: number }>();
    for (const r of proofOf(p[1], "sv.seen_via @> ARRAY[$2::text]")) {
      const g = by.get(r.member_id) ?? { member_id: r.member_id, units: 0, oldest_ms: r.requested_ms };
      g.units++; g.oldest_ms = Math.min(g.oldest_ms, r.requested_ms); by.set(r.member_id, g);
    }
    return done([...by.values()]);
  }
  // ── 링크 — 올리는 칸은 문장이 이름 붙인 칸이다(머리말 ②) ──
  const bump = /^UPDATE collect_link SET (\w+) = \1 \+ 1, (\w+) = now\(\) WHERE app = 'notion' AND ref = \$1/.exec(sql);
  if (bump) {
    const row = links.get(String(p[0])) ?? {};
    row[bump[1]] = (row[bump[1]] ?? 0) + 1;
    links.set(String(p[0]), row);
    return done();
  }
  const ins = /^INSERT INTO collect_link\(app, ref, kind, url, channel, thread, from_unit_id, member_id, state, read_at, target_unit_id, (\w+), (\w+)\)/.exec(sql);
  if (ins) { links.set(String(p[1]), { [ins[1]]: p[10] ? 1 : 0 }); return done(); }
  if (sql.startsWith("DELETE FROM collect_link WHERE last_seen_at")) return done();
  if (sql === "SELECT visibility_axes FROM org_runtime_config WHERE id=1") return done();
  if (sql.startsWith("SELECT id, app, ref, kind, channel, thread FROM (")) return done();
  throw new Error(`가짜 저장이 모르는 문장: ${sql.slice(0, 160)}`);
}
(itemsPool as unknown as { query: unknown }).query = async (s: unknown, p?: unknown[]) => { poolReads++; return fakeQuery(s, p); };
(itemsPool as unknown as { connect: unknown }).connect = async () => ({ query: fakeQuery, release: () => undefined });
const fakeQ = { query: fakeQuery } as unknown as Parameters<typeof loadUnits>[0];
const said = (from: number, head: string): Array<[string, unknown[]]> => sqls.slice(from).filter(([s]) => s.startsWith(head));

let pass = 0;
const t = async (name: string, fn: () => Promise<void> | void): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };

// ── 순수 판정의 재료 ──
const cand = (member_id: string, priority: number, o: Partial<PlanCandidate> = {}): PlanCandidate => ({ member_id, priority, added_at: 1, verified: true, ...o });
const punit = (candidates: PlanCandidate[], o: Partial<PlanUnit> = {}): PlanUnit => ({
  id: 1, route: "member_ai", state: "active", connector: "Slack", collector: null, candidates, visibility: "viewers", owner: null, ...o,
});
const broke = (member_id: string, provider: CollectProvider, connector = ANY_CONNECTOR, state: PlanHealth["state"] = "login_broken"): PlanHealth => ({
  member_id, provider, connector, state, since: T0 - H, retry_at: null, notified_at: null,
});
const plan = (u: PlanUnit, rows: PlanHealth[] = [], providers: CollectProvider[] = []): UnitPlan => planUnit(u, healthIndex(rows), { now: T0, providers });
const BOTH: CollectProvider[] = ["claude", "chatgpt"];

// ═══ T 담당 고르기(순수) ═══

await t("T1 seen_via 가 없는 줄(옛 줄)과 ['claude'] 줄은 종전과 같은 담당 · 같은 모양이다(provider 칸이 없다) — 관문이 열려 있어도", () => {
  for (const providers of [[], ["chatgpt"]] as CollectProvider[][]) {
    for (const seen of [undefined, ["claude"]] as Array<CollectProvider[] | undefined>) {
      const cs = [cand("a", 10, seen ? { seen_via: seen } : {}), cand("b", 20, seen ? { seen_via: seen } : {})];
      //  아래 세 기대값은 이 축이 생기기 전 코드(6fadadda6)의 planUnit 이 같은 입력에 낸 값이다.
      assert.equal(JSON.stringify(plan(punit(cs), [], providers)), `{"unit_id":1,"assignee":{"kind":"member","member_id":"a","rank":1},"reason":"ok","skipped":[]}`);
      assert.equal(JSON.stringify(plan(punit(cs), [broke("a", "claude")], providers)),
        `{"unit_id":1,"assignee":{"kind":"member","member_id":"b","rank":2},"reason":"ok","skipped":[{"member_id":"a","state":"login_broken","connector":"*"}]}`);
      assert.equal(JSON.stringify(plan(punit(cs), [broke("a", "claude"), broke("b", "claude", "slack", "connector_missing")], providers)),
        `{"unit_id":1,"assignee":null,"reason":"all_unhealthy","skipped":[{"member_id":"a","state":"login_broken","connector":"*"},{"member_id":"b","state":"connector_missing","connector":"slack"}]}`);
    }
  }
});

await t("T2 chatgpt 로만 본 줄 — 관문이 닫혀 있으면 후보가 아니다 · 열리면 그 사람이 chatgpt 로 담당이다", () => {
  const u = punit([cand("a", 10, { seen_via: ["chatgpt"] })]);
  const off = plan(u);
  assert.equal(off.assignee, null);
  assert.deepEqual(off.skipped, [{ member_id: "a", state: "gated", connector: "Slack", provider: "chatgpt" }]);
  const on = plan(u, [], ["chatgpt"]);
  assert.deepEqual(on.assignee, { kind: "member", member_id: "a", rank: 1, provider: "chatgpt" });
  //  Claude 줄이 끊겨 있어도 이 사람은 Claude 후보가 아니었다 — chatgpt 담당에 닿지 않는다.
  assert.deepEqual(plan(u, [broke("a", "claude")], ["chatgpt"]).assignee, on.assignee);
});

await t("T3 두 제공자로 본 사람 — Claude 가 끊겨도 chatgpt 로 그 사람이 모은다 · chatgpt 가 끊겨도 Claude 로 · 둘 다 끊기면 모두 끊김", () => {
  const u = punit([cand("a", 10, { seen_via: BOTH })]);
  const viaChatgpt = plan(u, [broke("a", "claude")], ["chatgpt"]);
  assert.deepEqual(viaChatgpt.assignee, { kind: "member", member_id: "a", rank: 1, provider: "chatgpt" });
  assert.deepEqual(viaChatgpt.skipped, [{ member_id: "a", state: "login_broken", connector: "*" }]);
  const viaClaude = plan(u, [broke("a", "chatgpt")], ["chatgpt"]);
  assert.deepEqual(viaClaude.assignee, { kind: "member", member_id: "a", rank: 1 });
  assert.equal(assigneeProvider(viaClaude.assignee as { provider?: CollectProvider }), "claude");
  const none = plan(u, [broke("a", "claude"), broke("a", "chatgpt", "slack", "connector_missing")], ["chatgpt"]);
  assert.equal(none.reason, "all_unhealthy");
  assert.deepEqual(none.skipped, [
    { member_id: "a", state: "login_broken", connector: "*" },
    { member_id: "a", state: "connector_missing", connector: "slack", provider: "chatgpt" },
  ]);
  //  관문이 닫혀 있으면 Claude 가 끊긴 순간 그 사람은 못 모은다(chatgpt 쌍은 건너뛴다) — 다음 사람에게 넘어간다.
  const next = plan(punit([cand("a", 10, { seen_via: BOTH }), cand("b", 20)]), [broke("a", "claude")]);
  assert.deepEqual(next.assignee, { kind: "member", member_id: "b", rank: 2 });
});

await t("T4 사람 순서가 먼저다 · 같은 사람 안에서는 claude 먼저", () => {
  const cs = [cand("a", 10, { seen_via: ["chatgpt", "claude"] }), cand("b", 20)];
  assert.deepEqual(plan(punit(cs), [], ["chatgpt"]).assignee, { kind: "member", member_id: "a", rank: 1 });   // 적힌 순서와 무관하게 claude 먼저
  //  1순위의 Claude 가 끊기면 2순위의 Claude 보다 1순위의 chatgpt 가 먼저다.
  assert.deepEqual(plan(punit(cs), [broke("a", "claude")], ["chatgpt"]).assignee, { kind: "member", member_id: "a", rank: 1, provider: "chatgpt" });
});

await t("T5 ai=false 줄은 seen_via 가 무엇이든 후보가 아니다 · 본 제공자가 없는 줄(빈 seen_via)도", () => {
  for (const c of [cand("a", 10, { ai: false, seen_via: BOTH }), cand("a", 10, { ai: false }), cand("a", 10, { seen_via: [] })]) {
    const p = plan(punit([c]), [], ["chatgpt"]);
    assert.equal(p.assignee, null); assert.equal(p.reason, "no_viewer"); assert.deepEqual(p.skipped, []);
  }
});

await t("T6 관문에 걸린 쌍뿐이면 «모을 사람 없음» 이다 — «모두 끊김» 이 아니다(고칠 수 있는 끊김이 없다)", () => {
  assert.equal(plan(punit([cand("a", 10, { seen_via: ["chatgpt"] }), cand("b", 20, { seen_via: ["chatgpt"] })])).reason, "no_viewer");
  assert.equal(plan(punit([cand("a", 10, { seen_via: ["chatgpt"] }), cand("b", 20)]), [broke("b", "claude")]).reason, "all_unhealthy");
});

await t("T7 알림은 Claude 쌍의 끊김만 고른다 — chatgpt 쌍의 끊김으로 «Claude 에 다시 로그인» 을 내지 않는다", () => {
  const rows = [broke("a", "chatgpt"), broke("b", "claude")];
  const idx = healthIndex(rows);
  const stalled = planUnit(punit([cand("a", 10, { seen_via: ["chatgpt"] }), cand("b", 20)]), idx, { now: T0, providers: ["chatgpt"] });
  assert.equal(stalled.reason, "all_unhealthy");
  assert.deepEqual(noticeTargets([stalled], idx), [{ member_id: "b", kind: "login", connector: "*", unit_ids: [1] }]);
  const onlyChatgpt = planUnit(punit([cand("a", 10, { seen_via: ["chatgpt"] })]), idx, { now: T0, providers: ["chatgpt"] });
  assert.equal(onlyChatgpt.reason, "all_unhealthy");
  assert.deepEqual(noticeTargets([onlyChatgpt], idx), []);
});

await t("T8 읽은 위치는 담당 쌍의 판만 옮긴다 — 같은 사람의 다른 제공자 판은 담당이 아니다", () => {
  const viaChatgpt = plan(punit([cand("a", 10, { seen_via: BOTH })]), [broke("a", "claude")], ["chatgpt"]);
  assert.equal(canAdvanceCursor(viaChatgpt, { member: "a", provider: "chatgpt" }), true);
  assert.equal(canAdvanceCursor(viaChatgpt, { member: "a" }), false);                     // 제공자를 비우면 claude
  assert.equal(canAdvanceCursor(viaChatgpt, { member: "a", provider: "claude" }), false);
  const viaClaude = plan(punit([cand("a", 10, { seen_via: BOTH })]), [], ["chatgpt"]);
  assert.equal(canAdvanceCursor(viaClaude, { member: "a" }), true);
  assert.equal(canAdvanceCursor(viaClaude, { member: "a", provider: "chatgpt" }), false);
});

await t("T9 «나만» 단위는 주인의 쌍만 — 주인이 chatgpt 로만 봤고 관문이 닫혀 있으면 남이 대신 모으지 않는다", () => {
  const u = punit([cand("a", 10, { seen_via: ["chatgpt"] }), cand("b", 20)], { visibility: "me", owner: "a" });
  assert.equal(plan(u).assignee, null);
  assert.deepEqual(plan(u, [], ["chatgpt"]).assignee, { kind: "member", member_id: "a", rank: 1, provider: "chatgpt" });
});

// ═══ S 저장 배선 ═══

const unit = (id: number, members: Array<{ id: string; ai?: boolean; seen_via?: unknown }>, o: Record<string, unknown> = {}): Record<string, unknown> => ({
  id, app: "slack", instance: "T1", ref: `C${id}`, kind: "channel", name: `#u${id}`, parent_id: null, route: "member_ai", collector_id: null, connector: "Slack",
  state: "active", cursor: {}, read_at: null, read_by: null, last_item_at: null, interval_sec: null, description: null, meta: {},
  visibility: "viewers", owner_member: null, next_at: null, interval_auto: true, sched: {},
  created_at: iso(T0 - 24 * H), updated_at: iso(T0 - 24 * H), updated_by: null,
  members: members.map((m, i) => ({
    member_id: m.id, priority: 100 + i, via: "listing", added_at: iso(T0 - 24 * H), seen_at: iso(T0 - 24 * H), verified_at: iso(T0 - 24 * H),
    ai: m.ai !== false, inactive: false, ...("seen_via" in m ? { seen_via: m.seen_via } : {}),
  })),
  readers: [], ...o,
});
const plansOf = async (): Promise<Map<number, UnitPlan>> => (await planUnits(await loadUnits(fakeQ), fakeQ, T0)).plans;
const SWITCH = "SELECT collect_chatgpt_enabled";

await t("S1 chatgpt 로 본 줄이 없으면 스위치를 읽지 않는다 — 옛 꼴 행(칸 없음) · {claude} 행 · ai=false 인 chatgpt 행 모두", async () => {
  switchRow = { collect_chatgpt_enabled: true };
  unitRows = [unit(1, [{ id: "m1" }]), unit(2, [{ id: "m1", seen_via: ["claude"] }]), unit(3, [{ id: "m2", ai: false, seen_via: ["chatgpt"] }, { id: "m1" }])];
  const n = sqls.length;
  const plans = await plansOf();
  assert.equal(said(n, SWITCH).length, 0);
  assert.equal(JSON.stringify([...plans.values()]), JSON.stringify([1, 2, 3].map((id) =>
    ({ unit_id: id, assignee: { kind: "member", member_id: "m1", rank: 1 }, reason: "ok", skipped: [] }))));
});

await t("S2 chatgpt 로 본 줄 — 스위치가 NULL · 거짓 · 읽기 실패면 후보가 아니다 · 참이면 담당이다", async () => {
  unitRows = [unit(1, [{ id: "m1", seen_via: ["chatgpt"] }])];
  for (const row of [{ collect_chatgpt_enabled: null }, { collect_chatgpt_enabled: false }, {}, new Error("가짜 저장: 설정 읽기 실패")]) {
    switchRow = row;
    const n = sqls.length;
    const p = (await plansOf()).get(1)!;
    assert.equal(said(n, SWITCH).length, 1);
    assert.equal(p.assignee, null);
    assert.deepEqual(p.skipped, [{ member_id: "m1", state: "gated", connector: "Slack", provider: "chatgpt" }]);
  }
  switchRow = { collect_chatgpt_enabled: true };
  assert.deepEqual((await plansOf()).get(1)!.assignee, { kind: "member", member_id: "m1", rank: 1, provider: "chatgpt" });
});

await t("S3 스위치는 받은 연결로 읽는다 — 단위 행을 잡은 트랜잭션 안에서 풀의 연결을 하나 더 집지 않는다", async () => {
  switchRow = { collect_chatgpt_enabled: true };
  unitRows = [unit(1, [{ id: "m1", seen_via: ["chatgpt"] }])];
  const units = await loadUnits(fakeQ);
  const before = poolReads;
  await planUnits(units, fakeQ, T0);
  assert.equal(poolReads, before);
});

await t("S4 맡은 단위 · 때가 된 단위는 그 제공자로 맡은 것만 — Claude 판은 chatgpt 로 맡은 단위를 싣지 않는다(반대도)", async () => {
  switchRow = { collect_chatgpt_enabled: true };
  unitRows = [unit(1, [{ id: "m1" }]), unit(2, [{ id: "m1", seen_via: ["chatgpt"] }]), unit(3, [{ id: "m1", seen_via: ["claude", "chatgpt"] }])];
  const ids = async (provider?: CollectProvider) => (await listAssignedUnits("m1", { now: T0, ...(provider ? { provider } : {}) })).map((u) => u.id);
  assert.deepEqual(await ids(), [1, 3]);
  assert.deepEqual(await ids("claude"), [1, 3]);
  assert.deepEqual(await ids("chatgpt"), [2]);
  assert.deepEqual((await dueAssignments(T0)).map((d) => d.unit_id), [1, 3]);
  assert.deepEqual((await dueAssignments(T0, "chatgpt")).map((d) => [d.member, d.unit_id]), [["m1", 2]]);
  //  Claude 로그인이 끊기면 둘 다로 본 단위는 chatgpt 판으로 넘어간다 · Claude 로만 본 단위는 아무 판에도 안 실린다.
  healthRows = [{ member_id: "m1", connector: "*", state: "login_broken", reason: null, since: new Date(T0 - H), retry_at: null, notified_at: null }];
  assert.deepEqual(await ids(), []);
  assert.deepEqual(await ids("chatgpt"), [2, 3]);
  healthRows = [];
});

await t("S5 seen_via 칸이 없는 행은 claude 로 본 줄이다 · 모르는 값은 버린다", async () => {
  unitRows = [unit(1, [{ id: "m1" }, { id: "m2", seen_via: ["chatgpt", "gemini", 7] }, { id: "m3", seen_via: [] }])];
  const [u] = await loadUnits(fakeQ);
  assert.deepEqual(u.members.map((m) => m.seen_via), [["claude"], ["chatgpt"], []]);
});

// ═══ L 목록 기록 ═══

const MEMBER_INS = "INSERT INTO collect_unit_member(unit_id, member_id, priority, via, verified_at, seen_via)";
const listingIn = (o: Record<string, unknown> = {}) => ({ member: "m1", app: "slack", instance: "T1", items: [{ ref: "C900", kind: "channel" }], verified: true, ...o });

await t("L1 제공자를 생략하면 claude 로 적는다 · chatgpt 를 주면 chatgpt 로 — 있던 줄에는 덧붙이고 ai=false 줄의 기본값은 바꾼다", async () => {
  for (const [given, want] of [[undefined, "claude"], [null, "claude"], ["claude", "claude"], ["chatgpt", "chatgpt"]] as const) {
    const n = sqls.length;
    await recordUnitListing(listingIn(given === undefined ? {} : { provider: given }) as never);
    const ins = said(n, MEMBER_INS);
    assert.equal(ins.length, 1, `제공자 ${String(given)}`);
    assert.deepEqual(ins[0][1], [900, "m1", true, want]);
    //  덧붙이기 · 바꾸기 · 그대로 — 세 갈래가 다 문장에 있다(실제 값은 collect-unit.pg-test.mjs N2 가 본다).
    assert.ok(ins[0][0].includes("WHEN NOT collect_unit_member.ai AND collect_unit_member.seen_via = ARRAY['claude'] THEN EXCLUDED.seen_via"));
    assert.ok(ins[0][0].includes("WHEN collect_unit_member.seen_via @> EXCLUDED.seen_via THEN collect_unit_member.seen_via"));
    assert.ok(ins[0][0].includes("ELSE collect_unit_member.seen_via || EXCLUDED.seen_via END"));
  }
});

await t("L2 모르는 제공자는 400 — claude 로 접어 적지 않는다(쓰기 0)", async () => {
  for (const bad of ["gemini", "", "Claude", 7]) {
    const n = sqls.length;
    await assert.rejects(recordUnitListing(listingIn({ provider: bad }) as never), (e: { status?: number }) => e.status === 400);
    assert.equal(sqls.length, n);
  }
});

await t("L3 «전부» 빼기는 제공자를 가리지 않는다 — 목록에 없는 줄은 다른 제공자로 본 줄이어도 지운다(그 제공자만 떼고 남기지 않는다)", async () => {
  for (const provider of ["claude", "chatgpt"] as const) {
    const n = sqls.length;
    await recordUnitListing(listingIn({ provider, complete: true }) as never);
    const del = said(n, "DELETE FROM collect_unit_member m USING");
    assert.equal(del.length, 1);
    //  지우는 문장은 이 축이 생기기 전과 같다 — seen_via 조건이 없고, 인자에도 제공자가 없다.
    assert.ok(!del[0][0].includes("seen_via"), del[0][0]);
    assert.deepEqual(del[0][1], ["m1", "slack", "T1", ["C900"]]);
    assert.ok(del[0][0].includes("m.via IN ('listing', 'split')") && del[0][0].includes("NOT (u.ref = ANY($4::text[]))"));
    //  «그 제공자만 떼는» 문장은 없다 — 떼고 남기면 빠진 사람이 다른 제공자의 줄로 확인된 구성원에 남는다.
    assert.equal(said(n, "UPDATE collect_unit_member").length, 0);
  }
});

// ═══ P 확인 대기 ═══

const HEALTH = "SELECT member_id, connector, state, reason";
const PROOFS = "SELECT p.unit_id, u.app";
proofRows = [
  { unit_id: 11, member_id: "m1", app: "slack", connector: "Slack", seen_via: ["claude"], requested_ms: T0 - 3 * H },
  { unit_id: 12, member_id: "m1", app: "slack", connector: "Slack", seen_via: ["chatgpt"], requested_ms: T0 - 2 * H },
  { unit_id: 13, member_id: "m1", app: "notion", connector: null, seen_via: ["claude", "chatgpt"], requested_ms: T0 - H },
  { unit_id: 14, member_id: "m2", app: "slack", connector: "Slack", seen_via: ["chatgpt"], requested_ms: T0 - H },
];

await t("P1 Claude 판 — 스위치도 건강도 읽지 않는다 · Claude 로 본 단위의 대기만 싣는다", async () => {
  switchRow = { collect_chatgpt_enabled: false };
  healthRows = [{ member_id: "m1", connector: "*", state: "login_broken", reason: null, since: new Date(T0 - H), retry_at: null, notified_at: null }];
  for (const opts of [{}, { provider: "claude" as const }]) {
    const n = sqls.length;
    assert.deepEqual((await pendingProofs("m1", 10, opts)).map((x) => x.unit_id), [11, 13]);   // Claude 로그인이 끊겨 있어도 종전대로 싣는다
    assert.equal(said(n, SWITCH).length + said(n, HEALTH).length, 0);
    assert.deepEqual(said(n, PROOFS)[0][1].slice(2), [10, null, "claude"]);                    // 상한은 받은 값 그대로
  }
  healthRows = [];
});

await t("P2 ChatGPT 판 — 스위치가 꺼져 있으면 0 이다(대기를 읽지도 않는다)", async () => {
  for (const row of [{ collect_chatgpt_enabled: null }, { collect_chatgpt_enabled: false }, new Error("가짜 저장: 설정 읽기 실패")]) {
    switchRow = row;
    const n = sqls.length;
    assert.deepEqual(await pendingProofs("m1", 10, { provider: "chatgpt" }), []);
    assert.equal(said(n, PROOFS).length, 0);
  }
});

await t("P3 ChatGPT 판 — chatgpt 로 본 단위의 대기만 · 그 제공자의 건강이 끊긴 앱은 빠진다(Claude 건강은 보지 않는다)", async () => {
  switchRow = { collect_chatgpt_enabled: true };
  const row = (connector: string, state = "connector_missing") => ({ member_id: "m1", connector, state, reason: null, since: new Date(T0 - H), retry_at: null, notified_at: null });
  const ids = async () => (await pendingProofs("m1", 10, { provider: "chatgpt", now: T0 })).map((x) => x.unit_id);
  healthRows = [];
  assert.deepEqual(await ids(), [12, 13]);
  healthRows = [row("*", "login_broken"), row("slack")];        // Claude 줄 — chatgpt 판에 닿지 않는다
  assert.deepEqual(await ids(), [12, 13]);
  healthRows = [row("chatgpt:slack")];                           // 그 앱만 끊김 — 노션 단위는 남는다(커넥터 이름이 빈 단위는 앱의 이름으로)
  assert.deepEqual(await ids(), [13]);
  healthRows = [row("chatgpt:notion")];
  assert.deepEqual(await ids(), [12]);
  healthRows = [row("chatgpt:*", "login_broken")];               // 로그인 전체
  assert.deepEqual(await ids(), []);
  healthRows = [{ ...row("chatgpt:*", "login_broken"), retry_at: new Date(T0 - 1) }];   // 다시 해 볼 때가 지났다 — 담당 고르기와 같은 규칙
  assert.deepEqual(await ids(), [12, 13]);
  healthRows = [];
});

await t("P4 주기 판 고르기 — 제공자마다 · ChatGPT 는 계획과 같은 관문(스위치 · 건강)을 지난 사람만", async () => {
  switchRow = { collect_chatgpt_enabled: false };
  const n = sqls.length;
  assert.deepEqual(await proofDueMembers(), [{ member: "m1", units: 2, oldest_ms: T0 - 3 * H }]);
  assert.equal(said(n, SWITCH).length, 0);
  assert.deepEqual(await proofDueMembers(500, "chatgpt"), []);
  switchRow = { collect_chatgpt_enabled: true };
  assert.deepEqual(await proofDueMembers(500, "chatgpt"), [{ member: "m1", units: 2, oldest_ms: T0 - 2 * H }, { member: "m2", units: 1, oldest_ms: T0 - H }]);
  healthRows = [{ member_id: "m2", connector: "chatgpt:*", state: "login_broken", reason: null, since: new Date(T0 - H), retry_at: null, notified_at: null }];
  assert.deepEqual((await proofDueMembers(500, "chatgpt")).map((m) => m.member), ["m1"]);
  healthRows = [];
});

// ═══ K 링크 시도 ═══

const failed = (ref: string) => [{ ok: false, items: [], app: "notion", ref, instance: "", kind: "page", link: { app: "notion", ref } }] as never;

await t("K1 Claude 판의 실패는 tries 만 올린다 · ChatGPT 판의 실패는 chatgpt_tries 만 — 3번이면 그 제공자에서만 상한이다", async () => {
  const REF = "11111111-1111-1111-1111-111111111111";
  links.clear();
  for (let i = 0; i < 3; i++) await storeLinkedReads("m1", failed(REF), "chatgpt");
  assert.deepEqual(links.get(REF), { chatgpt_tries: 3 });
  await storeLinkedReads("m1", failed(REF));
  await storeLinkedReads("m1", failed(REF), "claude");
  assert.deepEqual(links.get(REF), { chatgpt_tries: 3, tries: 2 });
});

await t("K2 새로 적는 줄의 시도 1 도 그 제공자의 칸에 적는다", async () => {
  links.clear();
  const l = (ref: string) => [{ app: "notion", ref, kind: "page", url: `https://www.notion.so/${ref}` }] as never;
  const u = { id: 1, app: "slack", ref: "C1" };
  await recordLinks("m1", u, l("a"), { tried: new Set(["notion\u0001a"]) });
  await recordLinks("m1", u, l("b"), { tried: new Set(["notion\u0001b"]), provider: "chatgpt" });
  await recordLinks("m1", u, l("c"), { provider: "chatgpt" });
  assert.deepEqual([links.get("a"), links.get("b"), links.get("c")], [{ tries: 1 }, { chatgpt_tries: 1 }, { chatgpt_tries: 0 }]);
});

await t("K3 실을 링크 고르기 — 쉬기 · 상한은 그 제공자의 칸으로 센다 · 제공자를 인자로 넘긴다", async () => {
  const PICK = "SELECT id, app, ref, kind, channel, thread FROM (";
  for (const [provider, cols, other] of [[undefined, "l2.tries >= $3 OR l2.tried_at >=", "chatgpt_tries"], ["chatgpt", "l2.chatgpt_tries >= $3 OR l2.chatgpt_tried_at >=", "l2.tries"]] as const) {
    const n = sqls.length;
    await (provider ? pendingLinksFor("m1", ["slack", "notion"], 5, provider) : pendingLinksFor("m1", ["slack", "notion"], 5));
    const [[sql, params]] = said(n, PICK);
    assert.ok(sql.includes(cols) && !sql.includes(other), String(provider));
    assert.equal(params[6], provider ?? "claude");
    //  슬랙은 그 제공자로 본 채널 줄만 · 노션의 «그 제공자로 본 노션 단위» 조건은 Claude 에 걸리지 않는다.
    assert.ok(sql.includes("m.member_id = $1 AND m.seen_via @> ARRAY[$7::text] WHERE u.app = 'slack'"));
    assert.ok(sql.includes("AND ($7::text = 'claude' OR EXISTS ("));
  }
});

// ═══ D 스키마 ═══

const ddl: string[] = [];
const ddlPool = { query: async (s: unknown) => { ddl.push(String(s)); if (String(s).includes("embedding_config")) throw new Error("가짜 저장: 설정 없음"); return { rows: [], rowCount: 0 }; } };
await initV6CollectUnit(ddlPool as never);
await initV6CollectTrigger(ddlPool as never).catch(() => undefined);
const DDL = ddl.join("\n");

await t("D1 새 칸 셋은 ADD COLUMN IF NOT EXISTS 이고 · NOT NULL 칸에는 기본값이 있다(이 칸을 모르는 옛 코드의 INSERT 가 그대로 선다)", () => {
  assert.ok(DDL.includes("ALTER TABLE collect_unit_member ADD COLUMN IF NOT EXISTS seen_via TEXT[] NOT NULL DEFAULT '{claude}';"));
  assert.ok(DDL.includes("ALTER TABLE collect_link ADD COLUMN IF NOT EXISTS chatgpt_tries INT NOT NULL DEFAULT 0;"));
  assert.ok(DDL.includes("ALTER TABLE collect_link ADD COLUMN IF NOT EXISTS chatgpt_tried_at TIMESTAMPTZ;"));
  //  이 PR 이 더한 칸 가운데 기본값 없는 NOT NULL 은 없다 · 있던 칸의 뜻 · 키는 건드리지 않는다(DROP · ALTER TYPE 없음).
  for (const line of DDL.split("\n").filter((l) => /seen_via|chatgpt_tri/.test(l) && /ADD COLUMN/.test(l))) {
    assert.ok(!/NOT NULL/.test(line) || /DEFAULT/.test(line), line);
  }
  assert.ok(!/DROP COLUMN|ALTER COLUMN|DROP CONSTRAINT collect_(unit_member_pkey|link)/.test(DDL));
});

await t("D2 새 칸을 적지 않는 INSERT(토큰 수집기의 ai=false 줄 · 메일함 이관)는 지금도 칸을 적지 않는다 — 기본값 {claude} 에 기댄다", () => {
  const readers = readFileSync(new URL("../../../src/org/collect/unit-readers.ts", import.meta.url), "utf8");
  const store = readFileSync(new URL("../../../src/org/collect/unit-store.ts", import.meta.url), "utf8");
  assert.ok(readers.includes("INSERT INTO collect_unit_member(unit_id, member_id, priority, via, verified_at, ai)"));
  assert.ok(store.includes("INSERT INTO collect_unit_member(unit_id, member_id, priority, via, verified_at) VALUES($1,$2,10,'migrate',now())"));
});

console.log(`unit-provider: ${pass} passed`);
