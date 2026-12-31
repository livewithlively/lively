// 본인이 끈 «내 AI 계정으로 모으기» 의 **집행** — 담당 판정(unit-plan)과 저장 배선(unit-store.planUnits) (#5999 · 윤상민 2026-12-14).
//  판정은 순수로, 배선은 가짜 저장으로(실제 Postgres 없이). 실제 칸 · 실제 문장은 capabilities/connect-route-off.pg-test.mjs 가 본다.
//  실행: npm run build && node dist/org/collect/unit-member-off.test.js
//
//  가짜 저장은 담당 판정이 내는 문장만 안다(모르는 문장은 던진다) — 그래서 «문장이 몇 번 나갔나» 를 그대로 센다.
//
//  엣지 표(입력 조합 → 기대)
//   ── A 담당 고르기(순수 planUnit) ──
//   A1 끈 줄 없음(off_via 없음 · 빈 배열)                         → 종전과 글자 하나 같은 계획
//   A2 1순위가 claude 를 끔 · 2순위 건강                           → 2순위가 담당 · 건너뜀에 member_off(끊김이 아니다)
//   A3 끈 사람뿐(로그인까지 끊겨 있어도)                            → 담당 없음 · no_viewer · 끊김 알림 대상 없음
//   A4 claude 만 끄고 chatgpt 는 켜 둔 사람(둘 다로 봄 · 관문 열림)   → 그 사람이 chatgpt 로 담당
//   A5 «나만» 단위의 주인이 끔 · 다른 건강한 후보가 있어도           → 담당 없음 · no_viewer(남의 계정으로 대신 모으지 않는다)
//   A6 끈 사람 + 다른 사람은 로그인 끊김                            → all_unhealthy · 알림은 끊긴 사람에게만(끈 사람에게 가지 않는다)
//   A7 수집기 경로 · 건강한 수집기                                 → 수집기가 담당(끈 설정 · 못 읽음과 무관)
//   A8 수집기가 끊겨 구성원 후보로 넘어온 단위 · 1순위가 끔          → 2순위가 담당
//   A9 설정을 못 읽음(prefUnread)                                 → 구성원 쌍을 모두 건너뜀(pref_unknown) · no_viewer · 알림 없음
//   A10 다른 제공자를 끈 줄(chatgpt 만 끔)                         → claude 담당은 그대로
//   ── S 저장 배선(planUnits) ──
//   S1 AI 후보가 하나도 없으면 설정을 읽지 않는다 · 있으면 정확히 한 번(끈 줄이 없어도)
//   S2 설정은 받은 연결로 읽는다(풀을 쓰지 않는다)
//   S3 구글에서 claude 를 끈 사람 — gmail 단위에서만 건너뛴다 · 같은 사람의 slack 단위는 그대로(다른 앱은 영향 없음)
//   S4 단위의 connector 가 비어 있어도(앱 키만) · 이름이 적혀 있어도(«Gmail») 맞는다
//   S5 끈 줄이 없으면 계획이 종전과 같다(off_via 칸을 싣지 않는다)
//   S6 설정 읽기 실패 → 구성원 계정으로 모으지 않는다(담당 없음 · pref_unknown) — tools_off 와 반대 방향
//   S7 맡은 단위 · 때가 된 단위에서 빠진다 — 주기 틱이 그 사람의 판을 띄우지 않는다 · 다시 켜면 돌아온다
//   S8 비활성 구성원 · ai=false 인 줄만 있는 단위는 설정을 읽게 하지 않는다
//   ── G 수집 실행의 문(terminal/collect-run refuseMemberOff — 사람이 띄우든 주기 틱이 띄우든 지나는 문) ──
//   G1 끈 앱의 목록 실행 · 그 앱을 정한 수집 실행        → 409 + 한국어 사유(무엇을 껐는지 · 대신 켜지 말라 · 켜는 도구)
//   G2 끄지 않은 앱 · 다른 사람 · 다른 제공자로만 끈 사람  → 지난다
//   G3 앱을 정하지 않은 수집 실행 · 점검 판              → 지난다 · 설정을 읽지도 않는다(끈 앱의 단위는 담당 판정이 뺀다)
//   G4 설정 읽기 실패                                  → 503(띄우지 않는다) — «끈 것 없음» 으로 접지 않는다
//   G5 배선 — 수집 실행 띄우기가 자리를 잡기 **전에** 이 문을 지난다 · 확인 읽기 대기 둘이 본인 끔 조건을 싣는다
//   ── D 스키마 ──
//   D1 새 칸은 ADD COLUMN IF NOT EXISTS · NOT NULL 에 상수 기본값(표를 다시 쓰지 않는다 · 옛 코드의 INSERT 가 그대로 선다)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { itemsPool } from "../../db/client.js";
import { dueAssignments, listAssignedUnits, loadUnits, planUnits } from "./unit-store.js";
import {
  ANY_CONNECTOR, healthIndex, noticeTargets, planUnit,
  type PlanCandidate, type PlanHealth, type PlanOpts, type PlanUnit, type UnitPlan,
} from "./unit-plan.js";
import type { CollectProvider } from "./run-provider.js";
import { refuseMemberOff } from "../../terminal/collect-run.js";

const T0 = Date.UTC(2026, 11, 14, 0, 0, 0), H = 3600_000;
const iso = (ms: number): string => new Date(ms).toISOString();

let pass = 0;
const t = async (name: string, fn: () => Promise<void> | void): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };

// ── 순수 판정의 재료 ──
const cand = (member_id: string, priority: number, o: Partial<PlanCandidate> = {}): PlanCandidate => ({ member_id, priority, added_at: 1, verified: true, ...o });
const punit = (candidates: PlanCandidate[], o: Partial<PlanUnit> = {}): PlanUnit => ({
  id: 1, route: "member_ai", state: "active", connector: "Gmail", collector: null, candidates, visibility: "viewers", owner: null, ...o,
});
const broke = (member_id: string, provider: CollectProvider = "claude", connector = ANY_CONNECTOR): PlanHealth => ({
  member_id, provider, connector, state: "login_broken", since: T0 - H, retry_at: null, notified_at: null,
});
const plan = (u: PlanUnit, rows: PlanHealth[] = [], o: Partial<PlanOpts> = {}): UnitPlan => planUnit(u, healthIndex(rows), { now: T0, ...o });

// ═══ A 담당 고르기(순수) ═══

await t("A1 끈 줄이 없으면(칸 없음 · 빈 배열) 계획이 종전과 글자 하나 다르지 않다", () => {
  const base = plan(punit([cand("a", 10), cand("b", 20)]));
  assert.equal(JSON.stringify(base), JSON.stringify({ unit_id: 1, assignee: { kind: "member", member_id: "a", rank: 1 }, reason: "ok", skipped: [] }));
  assert.equal(JSON.stringify(plan(punit([cand("a", 10, { off_via: [] }), cand("b", 20, { off_via: [] })]))), JSON.stringify(base));
});

await t("A2 ★ 1순위가 claude 를 껐다 → 그 쌍을 건너뛰고 2순위가 모은다 — 건너뜀은 member_off(끊김이 아니다)", () => {
  const p = plan(punit([cand("a", 10, { off_via: ["claude"] }), cand("b", 20)]));
  assert.deepEqual(p.assignee, { kind: "member", member_id: "b", rank: 2 });
  assert.equal(p.reason, "ok");
  assert.deepEqual(p.skipped, [{ member_id: "a", state: "member_off", connector: "Gmail" }]);
});

await t("A3 ★ 끈 사람뿐이면 담당이 없고 «모을 수 있는 사람이 없다» 다 — 그 사람 로그인이 끊겨 있어도 끊김 알림이 가지 않는다", () => {
  for (const rows of [[], [broke("a")], [broke("a", "claude", "Gmail")]] as PlanHealth[][]) {
    const p = plan(punit([cand("a", 10, { off_via: ["claude"] })]), rows);
    assert.equal(p.assignee, null);
    assert.equal(p.reason, "no_viewer", "★ all_unhealthy 면 «다시 로그인» 알림이 나간다 — 그 사람은 고칠 것이 없다(모으지 않기로 했다)");
    assert.deepEqual(p.skipped, [{ member_id: "a", state: "member_off", connector: "Gmail" }]);
    assert.deepEqual(noticeTargets([p], healthIndex(rows)), []);
  }
});

await t("A4 claude 만 끄고 chatgpt 는 켜 둔 사람(둘 다로 봄 · 관문 열림) → 그 사람이 chatgpt 로 모은다", () => {
  const u = punit([cand("a", 10, { seen_via: ["claude", "chatgpt"], off_via: ["claude"] })]);
  const open = plan(u, [], { providers: ["chatgpt"] });
  assert.deepEqual(open.assignee, { kind: "member", member_id: "a", rank: 1, provider: "chatgpt" });
  assert.deepEqual(open.skipped, [{ member_id: "a", state: "member_off", connector: "Gmail" }]);
  //  관문이 닫혀 있으면 chatgpt 쌍은 gated — 둘 다 건강 때문이 아니라 no_viewer 다.
  const shut = plan(u);
  assert.equal(shut.assignee, null);
  assert.equal(shut.reason, "no_viewer");
  assert.deepEqual(shut.skipped.map((s) => `${s.provider ?? "claude"}:${s.state}`), ["claude:member_off", "chatgpt:gated"]);
  //  반대 — chatgpt 만 끈 사람은 claude 로 그대로 모은다.
  assert.deepEqual(plan(punit([cand("a", 10, { seen_via: ["claude", "chatgpt"], off_via: ["chatgpt"] })]), [], { providers: ["chatgpt"] }).assignee, { kind: "member", member_id: "a", rank: 1 });
});

await t("A5 ★ «나만» 단위의 주인이 껐다 → 담당 없음 · no_viewer — 건강한 다른 후보가 있어도 남의 계정으로 대신 모으지 않는다", () => {
  const p = plan(punit([cand("a", 10, { off_via: ["claude"] }), cand("b", 20)], { visibility: "me", owner: "a" }));
  assert.equal(p.assignee, null);
  assert.equal(p.reason, "no_viewer");
  assert.deepEqual(p.skipped, [{ member_id: "a", state: "member_off", connector: "Gmail" }]);
});

await t("A6 끈 사람 + 로그인이 끊긴 다른 사람 → all_unhealthy · 알림은 끊긴 사람에게만", () => {
  const rows = [broke("b")];
  const p = plan(punit([cand("a", 10, { off_via: ["claude"] }), cand("b", 20)]), rows);
  assert.equal(p.assignee, null);
  assert.equal(p.reason, "all_unhealthy");
  assert.deepEqual(p.skipped.map((s) => `${s.member_id}:${s.state}`), ["a:member_off", "b:login_broken"]);
  assert.deepEqual(noticeTargets([p], healthIndex(rows)).map((n) => `${n.member_id}:${n.kind}`), ["b:login"], "★ 끈 사람(a)에게 «다시 로그인» 을 보내지 않는다");
});

await t("A7 수집기 경로 · 건강한 수집기 → 수집기가 담당이다(끈 설정 · 못 읽음과 무관)", () => {
  const u = punit([cand("a", 10, { off_via: ["claude"] })], { route: "lively_collector", collectors: [{ id: 7, enabled: true, broken: false }] });
  for (const o of [{}, { prefUnread: true }] as Array<Partial<PlanOpts>>) {
    assert.deepEqual(plan(u, [], o), { unit_id: 1, assignee: { kind: "collector", collector_id: 7 }, reason: "ok", skipped: [] });
  }
});

await t("A8 수집기가 끊겨 구성원 후보로 넘어온 단위 — 끈 1순위는 건너뛰고 2순위가 이어 모은다", () => {
  const u = punit([cand("a", 10, { off_via: ["claude"] }), cand("b", 20)], { route: "lively_collector", collectors: [{ id: 7, enabled: true, broken: true }] });
  const p = plan(u);
  assert.deepEqual(p.assignee, { kind: "member", member_id: "b", rank: 2 });
  assert.deepEqual(p.skipped, [{ member_id: "a", state: "member_off", connector: "Gmail" }]);
});

await t("A9 ★ 끈 설정을 못 읽었다(prefUnread) → 구성원 쌍을 하나도 세우지 않는다 — 모으지 않는 쪽 · 끊김 알림도 없다", () => {
  const u = punit([cand("a", 10), cand("b", 20, { seen_via: ["claude", "chatgpt"] })]);
  const rows = [broke("a")];
  const p = plan(u, rows, { prefUnread: true, providers: ["chatgpt"] });
  assert.equal(p.assignee, null);
  assert.equal(p.reason, "no_viewer");
  assert.deepEqual(p.skipped.map((s) => `${s.member_id}:${s.provider ?? "claude"}:${s.state}`), ["a:claude:pref_unknown", "b:claude:pref_unknown", "b:chatgpt:pref_unknown"],
    "★ member_off 로 적지 않는다 — 끄지 않은 사람에게 «본인이 껐다» 고 말하게 된다");
  assert.deepEqual(noticeTargets([p], healthIndex(rows)), []);
  //  대조 — 읽었으면(prefUnread 없음) 같은 입력에서 b 가 모은다.
  assert.deepEqual(plan(u, rows).assignee, { kind: "member", member_id: "b", rank: 2 });
});

await t("A10 다른 제공자를 끈 줄(chatgpt 만 끔 · claude 로만 본 단위)은 담당을 바꾸지 않는다", () => {
  assert.deepEqual(plan(punit([cand("a", 10, { off_via: ["chatgpt"] })])).assignee, { kind: "member", member_id: "a", rank: 1 });
});

// ── 가짜 저장 ────────────────────────────────────────────────────────────────
const sqls: Array<[string, unknown[]]> = [];
let unitRows: Array<Record<string, unknown>> = [];
let prefRows: Array<{ member_id: string; app: string; ai_off: string[] }> | Error = [];
let healthRows: Array<Record<string, unknown>> = [];
let poolReads = 0;
const PREF = "SELECT member_id, app, ai_off FROM member_connect_pref";

async function fakeQuery(sqlIn: unknown, p: unknown[] = []): Promise<{ rows: Array<Record<string, unknown>>; rowCount: number }> {
  const sql = String(sqlIn).replace(/\s+/g, " ").trim();
  sqls.push([sql, p]);
  const done = (rows: Array<Record<string, unknown>> = []) => ({ rows, rowCount: rows.length });
  if (sql.startsWith("SELECT member_id, connector, state, reason, since, retry_at, notified_at FROM collect_assignee_state")) {
    return done(healthRows.filter((h) => (p[0] as string[]).includes(String(h.member_id))));
  }
  if (sql.startsWith(PREF)) {
    if (prefRows instanceof Error) throw prefRows;
    //  문장이 «끈 것이 있는 줄만» 을 실었을 때만 그렇게 거른다(조건을 빼면 빈 줄이 딸려 온다 — 판정이 빈 줄을 견디는지도 본다).
    const onlyOff = sql.includes("cardinality(ai_off) > 0");
    return done(prefRows.filter((r) => (p[0] as string[]).includes(r.member_id) && (!onlyOff || r.ai_off.length > 0)));
  }
  if (sql.startsWith("SELECT u.id, u.app")) {
    const scope = typeof p[0] === "string" ? [p[0]] : null;
    return done(unitRows.filter((u) => !scope || (u.members as Array<{ member_id: string }>).some((m) => scope.includes(m.member_id))));
  }
  if (sql.startsWith("SELECT parent_id, ref FROM collect_unit WHERE parent_id")) return done();
  throw new Error(`가짜 저장이 모르는 문장: ${sql.slice(0, 160)}`);
}
(itemsPool as unknown as { query: unknown }).query = async (s: unknown, p?: unknown[]) => { poolReads++; return fakeQuery(s, p); };
const fakeQ = { query: fakeQuery } as unknown as Parameters<typeof loadUnits>[0];
const said = (from: number, head: string): Array<[string, unknown[]]> => sqls.slice(from).filter(([s]) => s.startsWith(head));

type M = { id: string; ai?: boolean; inactive?: boolean };
const unit = (id: number, app: string, members: M[], o: Record<string, unknown> = {}): Record<string, unknown> => ({
  id, app, instance: "T1", ref: `R${id}`, kind: app === "gmail" ? "mailbox" : "channel", name: `u${id}`, parent_id: null, route: "member_ai", collector_id: null,
  connector: null, state: "active", cursor: {}, read_at: null, read_by: null, last_item_at: null, interval_sec: null, description: null, meta: {},
  visibility: "viewers", owner_member: null, next_at: null, interval_auto: true, sched: {},
  created_at: iso(T0 - 24 * H), updated_at: iso(T0 - 24 * H), updated_by: null,
  members: members.map((m, i) => ({
    member_id: m.id, priority: 100 + i, via: "listing", added_at: iso(T0 - 24 * H), seen_at: iso(T0 - 24 * H), verified_at: iso(T0 - 24 * H),
    ai: m.ai !== false, inactive: m.inactive === true,
  })),
  readers: [], ...o,
});
const plansOf = async (): Promise<Map<number, UnitPlan>> => (await planUnits(await loadUnits(fakeQ), fakeQ, T0)).plans;

// ═══ S 저장 배선 ═══

await t("S1 AI 후보가 없으면 끈 설정을 읽지 않는다 · 있으면 정확히 한 번(끈 줄이 하나도 없어도)", async () => {
  prefRows = [];
  unitRows = [];
  let n = sqls.length;
  await plansOf();
  assert.equal(said(n, PREF).length, 0, "단위가 없으면 읽지 않는다");
  unitRows = [unit(1, "gmail", [{ id: "a" }, { id: "b" }]), unit(2, "slack", [{ id: "a" }]), unit(3, "notion", [{ id: "c" }])];
  n = sqls.length;
  await plansOf();
  const q = said(n, PREF);
  assert.equal(q.length, 1, "★ 끈 줄이 없는 워크스페이스에서 늘어나는 문장은 하나다(단위 · 구성원 수와 무관)");
  assert.deepEqual([...(q[0][1][0] as string[])].sort(), ["a", "b", "c"]);
});

await t("S2 설정은 받은 연결로 읽는다 — 단위 행을 잡은 트랜잭션 안에서 풀의 연결을 하나 더 집지 않는다", async () => {
  prefRows = [{ member_id: "a", app: "google", ai_off: ["claude"] }];
  unitRows = [unit(1, "gmail", [{ id: "a" }])];
  const units = await loadUnits(fakeQ);
  const before = poolReads;
  await planUnits(units, fakeQ, T0);
  assert.equal(poolReads, before);
});

await t("S3 ★ 구글에서 claude 를 끈 사람 — gmail 단위에서만 건너뛴다 · 같은 사람의 slack 단위 · 다른 사람은 그대로", async () => {
  prefRows = [{ member_id: "a", app: "google", ai_off: ["claude"] }];
  unitRows = [unit(1, "gmail", [{ id: "a" }, { id: "b" }]), unit(2, "slack", [{ id: "a" }, { id: "b" }]), unit(3, "gmail", [{ id: "b" }, { id: "a" }])];
  const plans = await plansOf();
  assert.deepEqual(plans.get(1)!.assignee, { kind: "member", member_id: "b", rank: 2 }, "gmail — a 를 건너뛰고 b");
  assert.deepEqual(plans.get(1)!.skipped, [{ member_id: "a", state: "member_off", connector: "Gmail" }]);
  assert.deepEqual(plans.get(2)!.assignee, { kind: "member", member_id: "a", rank: 1 }, "★ slack 은 끄지 않았다 — 그대로 a 가 모은다");
  assert.deepEqual(plans.get(2)!.skipped, []);
  assert.deepEqual(plans.get(3)!.assignee, { kind: "member", member_id: "b", rank: 1 }, "b 는 끄지 않았다");
});

await t("S4 단위의 connector 가 비어 있어도(앱 키만) · 이름이 적혀 있어도 맞는다 — 앱 키 대응은 한 곳", async () => {
  prefRows = [{ member_id: "a", app: "google", ai_off: ["claude"] }];
  unitRows = [unit(1, "gmail", [{ id: "a" }]), unit(2, "gmail", [{ id: "a" }], { connector: "Gmail" }), unit(3, "gmail", [{ id: "a" }], { connector: " gmail " })];
  const plans = await plansOf();
  for (const id of [1, 2, 3]) {
    assert.equal(plans.get(id)!.assignee, null, `단위 ${id}`);
    assert.equal(plans.get(id)!.reason, "no_viewer");
  }
});

await t("S5 끈 줄이 없으면 계획이 종전과 같다 — 빈 줄(ai_off = {})이 딸려 와도", async () => {
  unitRows = [unit(1, "gmail", [{ id: "a" }, { id: "b" }]), unit(2, "slack", [{ id: "a" }])];
  const want = JSON.stringify([{ unit_id: 1, assignee: { kind: "member", member_id: "a", rank: 1 }, reason: "ok", skipped: [] },
    { unit_id: 2, assignee: { kind: "member", member_id: "a", rank: 1 }, reason: "ok", skipped: [] }]);
  for (const rows of [[], [{ member_id: "a", app: "google", ai_off: [] }], [{ member_id: "a", app: "github", ai_off: ["claude"] }]] as Array<typeof prefRows>) {
    prefRows = rows;
    assert.equal(JSON.stringify([...(await plansOf()).values()]), want);
  }
});

await t("S6 ★ 설정 읽기 실패 → 구성원 계정으로 모으지 않는다(pref_unknown · no_viewer) — «끈 것 없음» 으로 접지 않는다", async () => {
  prefRows = new Error("가짜 저장: 설정 읽기 실패");
  unitRows = [unit(1, "gmail", [{ id: "a" }]), unit(2, "slack", [{ id: "b" }])];
  const plans = await plansOf();
  for (const id of [1, 2]) {
    assert.equal(plans.get(id)!.assignee, null, `단위 ${id} — 못 읽은 사이에 누구 계정으로도 모으지 않는다`);
    assert.equal(plans.get(id)!.reason, "no_viewer");
    assert.deepEqual(plans.get(id)!.skipped.map((s) => s.state), ["pref_unknown"]);
  }
  assert.deepEqual(await listAssignedUnits("a", { now: T0 }), []);
  assert.deepEqual(await dueAssignments(T0), []);
  prefRows = [];
  assert.deepEqual((await plansOf()).get(1)!.assignee, { kind: "member", member_id: "a", rank: 1 }, "다시 읽히면 그대로 이어 모은다");
});

await t("S7 ★ 맡은 단위 · 때가 된 단위에서 빠진다(주기 틱이 그 사람의 판을 띄우지 않는다) · 다시 켜면 돌아온다", async () => {
  unitRows = [unit(1, "gmail", [{ id: "a" }]), unit(2, "slack", [{ id: "a" }])];
  const ids = async () => (await listAssignedUnits("a", { now: T0 })).map((u) => u.id).sort();
  const due = async () => (await dueAssignments(T0)).map((d) => `${d.member}:${d.unit_id}`).sort();
  prefRows = [];
  assert.deepEqual(await ids(), [1, 2]);
  assert.deepEqual(await due(), ["a:1", "a:2"]);
  prefRows = [{ member_id: "a", app: "google", ai_off: ["claude"] }];
  assert.deepEqual(await ids(), [2], "★ gmail 단위는 맡지 않는다");
  assert.deepEqual(await due(), ["a:2"]);
  prefRows = [];
  assert.deepEqual(await ids(), [1, 2], "다시 켜면 이어서 맡는다(읽은 위치 · 단위는 그대로였다)");
});

await t("S8 비활성 구성원 · ai=false 인 줄만 있는 단위는 설정을 읽게 하지 않는다", async () => {
  prefRows = [];
  unitRows = [unit(1, "gmail", [{ id: "a", ai: false }, { id: "b", inactive: true }])];
  const n = sqls.length;
  await plansOf();
  assert.equal(said(n, PREF).length, 0);
});

// ═══ G 수집 실행의 문 ═══

const refuse = async (member: string, input: Parameters<typeof refuseMemberOff>[1], provider: CollectProvider = "claude"): Promise<{ status: number; message: string }> => {
  try { await refuseMemberOff(member, input, provider, fakeQ); return { status: 200, message: "" }; }
  catch (e) { return { status: (e as { status?: number }).status ?? -1, message: String((e as Error).message) }; }
};

await t("G1 ★ 끈 앱의 목록 실행 · 그 앱을 정한 수집 실행은 409 — 사유가 한국어로(무엇을 · 대신 켜지 말라 · 켜는 도구)", async () => {
  prefRows = [{ member_id: "a", app: "google", ai_off: ["claude"] }];
  for (const mode of ["listing", "collect"] as const) {
    const r = await refuse("a", { mode, app: "gmail" });
    assert.equal(r.status, 409, `${mode} — 꺼 둔 사람의 계정으로 그 앱의 판이 뜬다`);
    assert.ok(/Claude/.test(r.message) && /Gmail/.test(r.message) && /꺼 두었습니다/.test(r.message) && /대신 켜지 말고/.test(r.message) && /me_connect_route_set/.test(r.message), r.message);
  }
  assert.equal((await refuse("a", { mode: "listing", app: " Gmail " })).status, 409, "앱 키의 공백 · 대소문자를 접는다");
});

await t("G2 끄지 않은 앱 · 다른 사람 · 다른 제공자로만 끈 사람은 지난다", async () => {
  prefRows = [{ member_id: "a", app: "google", ai_off: ["claude"] }, { member_id: "c", app: "google", ai_off: ["chatgpt"] }];
  assert.equal((await refuse("a", { mode: "listing", app: "slack" })).status, 200, "★ 끈 것은 구글 하나다");
  assert.equal((await refuse("a", { mode: "collect", app: "notion" })).status, 200);
  assert.equal((await refuse("b", { mode: "listing", app: "gmail" })).status, 200, "다른 사람");
  assert.equal((await refuse("c", { mode: "listing", app: "gmail" })).status, 200, "★ ChatGPT 길만 끈 사람의 Claude 판은 지난다");
});

await t("G3 앱을 정하지 않은 수집 실행 · 점검 판은 지난다 — 설정을 읽지도 않는다", async () => {
  prefRows = [{ member_id: "a", app: "google", ai_off: ["claude"] }];
  const n = sqls.length;
  assert.equal((await refuse("a", { mode: "collect" })).status, 200);
  assert.equal((await refuse("a", { mode: "probe", app: "gmail" })).status, 200);
  assert.equal((await refuse("a", {})).status, 200);
  assert.equal(said(n, PREF).length, 0);
});

await t("G4 ★ 설정 읽기 실패 → 503(띄우지 않는다) — «끈 것 없음» 으로 접지 않는다", async () => {
  prefRows = new Error("가짜 저장: 설정 읽기 실패");
  const r = await refuse("b", { mode: "listing", app: "gmail" });
  assert.equal(r.status, 503);
  assert.ok(/읽지 못해 수집 실행을 띄우지 않았습니다/.test(r.message), r.message);
  prefRows = [];
});

await t("G5 배선 — 수집 실행 띄우기가 자리를 잡기 전에 이 문을 지난다 · 확인 읽기 대기 둘이 본인 끔 조건을 싣는다", () => {
  const run = readFileSync(new URL("../../../src/terminal/collect-run.ts", import.meta.url), "utf8");
  //  문은 한 벌이다(collectAccess) — 실제 실행과 미리보기가 같이 지난다(#6933).
  const gate = run.slice(run.indexOf("async function collectAccess("), run.indexOf("function availableSlot("));
  const iPolicy = gate.indexOf("await memberAiConnectorsPolicy()"), iRefuse = gate.indexOf("await refuseMemberOff(memberOf(user), input, provider);");
  assert.ok(iPolicy > 0 && iRefuse > iPolicy, "워크스페이스 정책이 먼저다(막은 곳은 403 — 본인 설정을 읽기 전에)");
  for (const [name, from, to] of [["실행", "export async function startCollectRun(", "export async function previewCollectPlan("], ["미리보기", "export async function previewCollectPlan(", "export async function refuseMemberOff("]]) {
    const body = run.slice(run.indexOf(from), run.indexOf(to)), iGate = body.indexOf("await collectAccess(user, input)"), iSlot = body.indexOf("availableSlot(");
    assert.ok(iGate > 0 && iSlot > iGate, `★ ${name} — 문을 지나지 않거나, 자리를 잡은 뒤에 지난다(거절된 판이 자리를 쥔다)`);
    assert.equal(body.includes("starting.add("), name === "실행", "자리는 실제로 띄울 때만 잡는다");
  }
  //  주기 틱도 같은 문이다 — 틱은 startCollectRun 으로 띄운다.
  const sched = readFileSync(new URL("../../../src/org/collect/collect-schedule.ts", import.meta.url), "utf8");
  assert.ok(sched.includes('await startCollectRun(memberUser(member), { mode: "collect", dueOnly: true, trigger: "schedule", provider, ...(app ? { app } : {}) })'));
  const proofSrc = readFileSync(new URL("../../../src/org/collect/unit-proof.ts", import.meta.url), "utf8");
  assert.equal((proofSrc.match(/AND \$\{notMemberOffSql\("\$[0-9]"\)\}/g) ?? []).length, 2, "★ 확인 대기 고르기(계획 · 주기 판) 둘 다 본인 끔 조건을 싣는다");
  assert.ok(proofSrc.includes('const notMemberOffSql = (provider: string) => `NOT ${aiOffExistsSql("p.member_id", "u.app", provider)}`;'));
});

// ═══ D 스키마 ═══

await t("D1 새 칸은 ADD COLUMN IF NOT EXISTS · NOT NULL 에 상수 기본값 — 표를 다시 쓰지 않고 옛 코드의 INSERT 가 그대로 선다", () => {
  const src = readFileSync(new URL("../../../src/org/schema/connectors-ingest.ts", import.meta.url), "utf8");
  assert.match(src, /ALTER TABLE member_connect_pref ADD COLUMN IF NOT EXISTS ai_off TEXT\[\] NOT NULL DEFAULT '\{\}';/);
  //  옛 코드(롤 도중의 게이트웨이)는 tools_off 만 적는다 — 그 INSERT 가 새 칸 없이도 서려면 기본값이 있어야 한다.
  const pref = readFileSync(new URL("../../../src/org/store/connect-pref.ts", import.meta.url), "utf8");
  assert.ok(pref.includes("INSERT INTO member_connect_pref(member_id, app, tools_off, updated_at)"), "tools_off 쓰기는 새 칸을 적지 않는다(기본값에 기댄다)");
  const fw = readFileSync(new URL("../../../src/db/firewall.ts", import.meta.url), "utf8");
  assert.ok(/"member_connect_pref",/.test(fw), "누가 무엇을 껐는지는 자유 조회에서 막혀 있다");
});

console.log(`unit-member-off: ${pass} passed`);
