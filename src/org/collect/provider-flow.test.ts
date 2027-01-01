// 수집 실행의 **제공자 흐름** (#5999 · 설계 #4930 §5 · §6) — 가짜 저장으로(실제 Postgres 없이 · 실제 codex 없이).
//  «수집 실행 한 판이 어느 제공자(claude · chatgpt)의 것인가» 가 계획 → 저장 단계 → 건강 판정 → 커넥터 기록까지 흐르는지 본다.
//  SQL 판정(ON CONFLICT · 트랜잭션)은 collect-unit.pg-test.mjs · member-ai-connectors.pg-test.mjs 가 실제 Postgres 로 본다.
//
//  가짜 저장은 이 모듈들이 내는 문장만 안다(모르는 문장은 던진다 — 조용히 빈 답을 주면 시험이 거짓으로 초록이 된다). 두 가지를
//  **문장에서 읽는다**: ① 건강 칸의 키는 문장이 넘긴 (member_id, connector) 글자 그대로다 — 제공자를 키에 싣지 않으면 두 제공자의
//  줄이 실제로 겹친다 ② 건강 목록 읽기는 문장이 고른 칸만 돌려준다 — reason 을 고르지 않으면 실제로 비어 온다.
//
//  엣지 표(사양 → 시나리오)
//   ── B 옛 값 대조(제공자 축이 생기기 전 코드에서 뽑은 값 — 제공자를 생략한 Claude 실행은 바이트 단위로 같아야 한다) ──
//   B1 로그인 끊김 → '*' 칸 · 멈춘 단위의 볼 사람에게 알림 · 알림 표시      B2 no-connector → 요청한 앱 칸(소문자)
//   B3 정상 끝 → '*' 되살림 · 끊긴 적 없는 칸은 안 만듦 · 빠진 앱 칸          B4 같은 실행을 다시 넘겨도 쓰기 0 · 옛 실행은 나중 결과를 못 덮음
//   B5 담당 판정(끊김 → 건너뜀 · 다음 후보) · 단위 보기의 후보 건강            B6 markAssigneeHealthy — 기본은 '*' · 앱을 주면 그 칸
//   B7 계획 → 저장 단계 계획(옛 줄)                                           B8 실행 기록의 계획 칸은 받은 계획 그대로
//   B9 Claude 실행의 요약 → 커넥터 기록(provider claude)
//   ── P 계획의 제공자 ──
//   P1 칸이 없으면(옛 줄 · 계획 없음) claude · 저장 단계 계획에도 칸이 안 생긴다       P2 있으면 그대로 왕복한다(계획 → 실행 기록 → 다시 읽기 → 저장 단계 계획)
//   P3 claude 는 칸을 적지 않는다(받은 계획 그대로 · 다른 제공자가 적힌 계획을 claude 로 다시 적으면 칸을 뗀다)
//   P4 모르는 값은 claude 로 접지 않고 거절한다(빈 글자 · 대소문자 다른 값 · 숫자 · 모르는 이름 · 깨진 계획)
//   P5 실행 기록에서 읽기 — 행 없음 · 계획 없음 → claude · 읽기 실패 → null
//   P6 저장 단계는 다른 제공자의 판을 넣지 않고 실패로 닫는다(저장을 한 줄도 부르지 않는다)
//   P7 수집 실행 띄우기 — ChatGPT 출시 스위치, 지원하는 실행과 앱만 허용(자리 · 폴더를 만들기 전) · 매니지드에서도 문을 연다(#6533)
//   ── K 건강 칸의 키 ──
//   K1 claude 키는 종전 키(connectorKey) 그대로        K2 chatgpt 는 «chatgpt:<앱>» · 로그인 전체는 «chatgpt:*»
//   K3 parseHealthKey 가 둘을 되돌린다 — 앱 이름 안의 «:» 도      K4 제공자 앞머리로 시작하는 Claude 이름은 ChatGPT 줄과 겹치지 않는다
//   K5 모르는 앞머리는 Claude 줄의 이름이다
//   ── H 두 제공자의 건강은 서로를 바꾸지 않는다(같은 구성원 · 같은 앱) ──
//   H1 chatgpt 끊김 → chatgpt 줄만 · Claude 담당 판정 · 후보 건강 그대로 · Claude 알림 없음
//   H2 Claude 정상 끝은 chatgpt 끊김을 되살리지 않는다        H3 chatgpt 정상 끝은 Claude 끊김을 되살리지 않는다
//   H4 markAssigneeHealthy 에 제공자를 주면 그 줄만            H5 모르는 제공자의 결과는 아무 줄도 안 바꾼다
//   H6 chatgpt 판의 끊김은 아직 안 알린 Claude 끊김 알림을 대신 띄우지 않는다
//   H7 (#6533) ChatGPT 로만 볼 수 있는 단위의 끊김 → 그 사람에게 ChatGPT 의 말로 한 번 · chatgpt 줄에 «알렸다» · 같은 끊김은 다시 안 알림 · 다시 로그인한 뒤 또 끊기면 알림
//   H8 (#6533) 앱 연결이 끊긴 것은 ChatGPT 의 앱 설정으로 안내한다 · 중복 막기 키는 Claude 와 다르다 · Claude 판의 끊김은 그 단위의 알림을 만들지 않는다
//   ── R 사유 ──
//   R1 건강 목록이 사유(reason)와 제공자를 돌려준다      R2 사유가 NULL 인 옛 줄도 읽힌다
//   ── S 커넥터 기록 ──
//   S1 chatgpt 판의 요약으로는 어느 줄도 적지 않는다(Claude 모양의 요약이어도)      S2 건너뜀은 판정 함수에 있다 · claude 는 종전대로
//   ── W 배선(소스에서 못박는다 — 자리 · 폴더가 필요한 길) ──
//   W1 지켜보기: 기억한 제공자를 건강 · 커넥터 기록에 넘긴다      W2 상태 읽기: 제공자를 못 정하면 둘 다 건드리지 않는다
//   W3 건강 반영에 제공자를 싣는다 · 계획에 제공자를 적는다
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { itemsPool } from "../../db/client.js";
import { listUnitsFor, loadUnits, markAssigneeHealthy, planUnits, recordCollectOutcome } from "./unit-store.js";
import { INGEST_PROVIDER_UNSUPPORTED, ingestRun, toIngestPlan } from "./run-ingest.js";
import { recordRunEnd, recordRunStart, runProviderOf } from "./run-log.js";
import { collectSummaryScan, recordFromCollectSummary } from "../store/member-ai-connectors.js";
import { collectProviderOf, planProviderOf, planWithProvider } from "./run-provider.js";
import { ANY_CONNECTOR, connectorKey, healthKey, healthRowOf, parseHealthKey } from "./unit-plan.js";
import { startCollectRun } from "../../terminal/collect-run.js";

// ── 가짜 저장 ────────────────────────────────────────────────────────────────
type HRow = {
  member_id: string; connector: string; state: string; reason: string | null; since: Date; retry_at: Date | null;
  fails: number; last_run_id: string | null; notified_at: Date | null; updated_at: Date;
};
const health: HRow[] = [];
/** 쓰기 문장마다 (이름, 인자) — 옛 값 대조의 재료. 인자는 JSON 으로 굳힌다(시각은 ISO). */
const writes: Array<[string, unknown[]]> = [];
const runPlans = new Map<string, { member: string; plan: unknown }>();
let unitRows: Array<Record<string, unknown>> = [];
let runReadFails = false;
let chatgptEnabled = false;
const frozen = (p: unknown[]): unknown[] => JSON.parse(JSON.stringify(p)) as unknown[];
const hOf = (member: unknown, connector: unknown): HRow | undefined => health.find((h) => h.member_id === member && h.connector === connector);

async function fakeQuery(sqlIn: unknown, p: unknown[] = []): Promise<{ rows: Array<Record<string, unknown>>; rowCount: number }> {
  const sql = String(sqlIn).replace(/\s+/g, " ").trim();
  const done = (rows: Array<Record<string, unknown>> = []) => ({ rows, rowCount: rows.length });
  if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return done();
  if (sql.startsWith("SELECT id, enabled, status FROM org_app WHERE")) return done([{id:"connect",enabled:true,status:"active"}]);
  // ── collect_assignee_state ──
  if (sql.startsWith("SELECT state, fails, last_run_id, updated_at FROM collect_assignee_state WHERE member_id=$1 AND connector=$2")) {
    const h = hOf(p[0], p[1]);
    return done(h ? [{ state: h.state, fails: h.fails, last_run_id: h.last_run_id, updated_at: h.updated_at }] : []);
  }
  if (sql.startsWith("UPDATE collect_assignee_state SET state='ok'")) {
    writes.push(["health.ok", frozen(p)]);
    const h = hOf(p[0], p[1]);
    if (h) Object.assign(h, { since: h.state !== "ok" ? p[2] : h.since, state: "ok", reason: null, fails: 0, retry_at: null, notified_at: null, last_run_id: p[3], updated_at: p[2] });
    return done();
  }
  if (sql.startsWith("INSERT INTO collect_assignee_state(")) {
    writes.push(["health.set", frozen(p)]);
    const [member_id, connector, state, reason, at, retry_at, fails, last_run_id] = p as [string, string, string, string | null, Date, Date, number, string | null];
    const h = hOf(member_id, connector);
    if (!h) health.push({ member_id, connector, state, reason, since: at, retry_at, fails, last_run_id, notified_at: null, updated_at: at });
    else Object.assign(h, { since: h.state === state ? h.since : at, notified_at: h.state === state ? h.notified_at : null, state, reason, retry_at, fails, last_run_id, updated_at: at });
    return done();
  }
  if (sql.startsWith("UPDATE collect_assignee_state SET notified_at")) {
    writes.push(["health.notified", frozen(p)]);
    const h = hOf(p[0], p[1]);
    if (h) h.notified_at = new Date(Math.max((p[2] as Date).getTime(), h.since.getTime()));
    return done();
  }
  const list = /^SELECT (.+) FROM collect_assignee_state WHERE member_id = ANY\(\$1::text\[\]\)$/.exec(sql);
  if (list) {
    //  문장이 고른 칸만 준다(머리말 ②).
    const cols = list[1].split(",").map((c) => c.trim());
    return done(health.filter((h) => (p[0] as string[]).includes(h.member_id))
      .map((h) => Object.fromEntries(cols.map((c) => [c, (h as unknown as Record<string, unknown>)[c]]))));
  }
  //  (#5999 · 2026-12-14) 구성원이 끈 «AI 계정으로 모으기» — 이 파일의 장면에는 끈 사람이 없다(그 집행은 unit-member-off.test.ts 가 본다).
  if (sql.startsWith("SELECT member_id, app, ai_off FROM member_connect_pref")) return done();
  // ── collect_unit ──
  if (sql.startsWith("SELECT u.id, u.app")) {
    const scope = Array.isArray(p[0]) ? p[0] as string[] : typeof p[0] === "string" ? [p[0]] : null;
    return done(unitRows.filter((u) => !scope || (u.members as Array<{ member_id: string }>).some((m) => scope.includes(m.member_id))));
  }
  if (sql.startsWith("SELECT count(*)::int AS n FROM collect_unit u")) return done([{ n: 0 }]);
  if (sql === "SELECT visibility_axes FROM org_runtime_config WHERE id=1") return done();
  // ── collect_run ──
  if (sql.startsWith("INSERT INTO collect_run(run_id, member_id, started_at, apps, model")) {
    writes.push(["run.start", frozen(p)]);
    runPlans.set(String(p[0]), { member: String(p[1]), plan: p[8] == null ? null : JSON.parse(String(p[8])) });
    return done();
  }
  if (sql.startsWith("INSERT INTO collect_run(run_id, member_id, started_at, apps, cap_mb")) {
    writes.push(["run.end", frozen(p)]);
    return done([{ outcome: p[8] }]);
  }
  if (sql.startsWith("DELETE FROM collect_run WHERE started_at <")) return done();
  if (sql === "SELECT plan->>'provider' AS provider FROM collect_run WHERE run_id = $1 AND member_id = $2") {
    if (runReadFails) throw new Error("가짜 저장: 실행 기록 읽기 실패");
    const r = runPlans.get(String(p[0]));
    if (!r || r.member !== p[1]) return done();
    //  ->> 의 뜻 그대로 — 계획이 없거나 칸이 없거나 JSON null 이면 NULL, 글자는 글자 그대로, 그 밖은 JSON 글.
    const v = (r.plan as { provider?: unknown } | null)?.provider;
    return done([{ provider: v === undefined || v === null ? null : typeof v === "string" ? v : JSON.stringify(v) }]);
  }
  if (sql.startsWith("SELECT id, source, enabled, status FROM org_app WHERE")) return done();   // 앱 등록 행이 없으면 가져오기는 켜져 있다
  if (sql === "SELECT allow_member_ai_connectors FROM org_runtime_config WHERE id=1") return done([{ allow_member_ai_connectors: true }]);
  if (sql === "SELECT collect_chatgpt_enabled FROM org_runtime_config WHERE id=1") return done([{ collect_chatgpt_enabled: chatgptEnabled }]);
  // ── member_ai_connector(_scan) ──
  if (sql.startsWith("SELECT scanned_at FROM member_ai_connector_scan")) return done();
  if (sql.startsWith("INSERT INTO member_ai_connector_scan(")) { writes.push(["aiconn.scan", frozen(p)]); return done(); }
  if (sql.startsWith("INSERT INTO member_ai_connector(")) { writes.push(["aiconn.app", frozen(p)]); return done(); }
  if (sql.startsWith("UPDATE member_ai_connector SET status='removed'")) { writes.push(["aiconn.removed", frozen(p)]); return done(); }
  if (sql.startsWith("SELECT s.member_id") || sql.startsWith("SELECT c.member_id")) return done();
  throw new Error(`가짜 저장이 모르는 문장: ${sql.slice(0, 160)}`);
}
(itemsPool as unknown as { query: unknown }).query = fakeQuery;
(itemsPool as unknown as { connect: unknown }).connect = async () => ({ query: fakeQuery, release: () => undefined });
const fakeQ = { query: fakeQuery } as unknown as Parameters<typeof loadUnits>[0];

let pass = 0;
const t = async (name: string, fn: () => Promise<void>): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };
const T0 = Date.UTC(2026, 9, 16, 0, 0, 0), H = 3600_000;
const iso = (ms: number): string => new Date(ms).toISOString();
/** 이 구간에 낸 쓰기만. */
const since = (n: number): Array<[string, unknown[]]> => writes.slice(n);

const unit = (id: number, app: string, connector: string, ref: string, members: string[]): Record<string, unknown> => ({
  id, app, instance: "T1", ref, kind: "channel", name: `#u${id}`, parent_id: null, route: "member_ai", collector_id: null, connector,
  state: "active", cursor: {}, read_at: null, read_by: null, last_item_at: null, interval_sec: null, description: null, meta: {},
  visibility: "viewers", owner_member: null, next_at: null, interval_auto: true, sched: {},
  created_at: iso(T0 - 24 * H), updated_at: iso(T0 - 24 * H), updated_by: null,
  members: members.map((m, i) => ({ member_id: m, priority: 100 + i, via: "listing", added_at: iso(T0 - 24 * H), seen_at: iso(T0 - 24 * H), verified_at: iso(T0 - 24 * H), ai: true, inactive: false })),
  readers: [],
});
unitRows = [unit(1, "slack", "Slack", "C0000000001", ["m1"]), unit(2, "notion", "Notion", "11111111-1111-1111-1111-111111111111", ["m2"]),
  unit(3, "slack", "Slack", "C0000000003", ["m3", "m4"])];

const notices: Array<Record<string, unknown>> = [];
const notify = async (i: Record<string, unknown>): Promise<{ ok: boolean }> => { notices.push(i); return { ok: true }; };
const EXPIRED = "API Error: 401 OAuth token has expired. Please obtain a new token";
const OK_EXIT = { error: null, code: 0 };

// ═══ B 옛 값 대조 — 아래 기대값은 제공자 축이 생기기 전 코드(origin/main 64fab1284)에서 이 시험을 돌려 얻은 값이다. 고치지 않는다 ═══

await t("B1 로그인 끊김 → '*' 칸 하나 · 멈춘 단위의 볼 사람에게 알림 · 알림 표시도 '*' 칸", async () => {
  const n = writes.length;
  const r = await recordCollectOutcome({
    member: "m1", runId: "cr-b1", exit: { error: "claude exit 1", code: 1 }, summary: { stderrTail: EXPIRED }, requested: ["Slack"],
    at: iso(T0), notify: notify as never, now: T0 + 1000,
  });
  assert.equal(JSON.stringify(r), `{"changes":[{"connector":"*","state":"login_broken","reason":"토큰 만료(expired)"}],"notified":1}`);
  assert.equal(JSON.stringify(since(n)), JSON.stringify([
    ["health.set", ["m1", "*", "login_broken", "토큰 만료(expired)", iso(T0), iso(T0 + H), 1, "cr-b1"]],
    ["health.notified", ["m1", "*", iso(T0 + 1000)]],
  ]));
  assert.deepEqual(notices.map((x) => [x.memberId, x.dedupe_key, x.title]), [["m1", "collect-unit:login", "Claude 로그인이 끊겨 수집이 멈췄어요"]]);
});

await t("B2 no-connector → 요청한 앱마다 그 앱 칸(소문자) · 로그인 칸은 안 건드린다", async () => {
  const n = writes.length;
  const r = await recordCollectOutcome({
    member: "m2", runId: "cr-b2", exit: { error: "no-connector", code: 1 }, summary: null, requested: ["Slack", "Google Drive"],
    at: iso(T0), notify: notify as never, now: T0 + 1000,
  });
  assert.equal(r.notified, 0);
  assert.equal(JSON.stringify(since(n)), JSON.stringify([
    ["health.set", ["m2", "slack", "connector_missing", "no-connector", iso(T0), iso(T0 + H), 1, "cr-b2"]],
    ["health.set", ["m2", "google drive", "connector_missing", "no-connector", iso(T0), iso(T0 + H), 1, "cr-b2"]],
  ]));
});

await t("B3 정상 끝 → '*' 되살림 · 끊긴 적 없는 칸(slack)은 안 만든다 · 빠진 앱은 그 앱 칸", async () => {
  const n = writes.length;
  const r = await recordCollectOutcome({
    member: "m1", runId: "cr-b3", exit: OK_EXIT, summary: { result: { subtype: "success", text: "done" }, allowed: ["Slack"], missing: ["Notion"] },
    at: iso(T0 + 2 * H), notify: notify as never, now: T0 + 2 * H + 1000,
  });
  assert.equal(JSON.stringify(r), `{"changes":[{"connector":"*","state":"ok","reason":null},{"connector":"Slack","state":"ok","reason":null},{"connector":"Notion","state":"connector_missing","reason":"missing"}],"notified":0}`);
  assert.equal(JSON.stringify(since(n)), JSON.stringify([
    ["health.ok", ["m1", "*", iso(T0 + 2 * H), "cr-b3"]],
    ["health.set", ["m1", "notion", "connector_missing", "missing", iso(T0 + 2 * H), iso(T0 + 3 * H), 1, "cr-b3"]],
  ]));
});

await t("B4 같은 실행을 다시 넘겨도 쓰기 0 · 더 옛 실행은 나중 결과를 덮지 못한다", async () => {
  const n = writes.length;
  await recordCollectOutcome({
    member: "m1", runId: "cr-b3", exit: OK_EXIT, summary: { result: { subtype: "success", text: "done" }, allowed: ["Slack"], missing: ["Notion"] },
    at: iso(T0 + 2 * H), notify: notify as never, now: T0 + 2 * H + 2000,
  });
  await recordCollectOutcome({
    member: "m1", runId: "cr-b4-old", exit: { error: "claude exit 1", code: 1 }, summary: { stderrTail: EXPIRED }, requested: ["Slack"],
    at: iso(T0 + H), notify: notify as never, now: T0 + 2 * H + 3000,
  });
  assert.deepEqual(since(n), []);
});

await t("B5 담당 판정 — 끊긴 1순위는 건너뛰고 다음 후보 · 단위 보기의 후보 건강", async () => {
  await recordCollectOutcome({
    member: "m3", runId: "cr-b5", exit: { error: "claude exit 1", code: 1 }, summary: { stderrTail: EXPIRED }, requested: ["Slack"],
    at: iso(T0), notify: notify as never, now: T0 + 1000,
  });
  const { plans } = await planUnits(await loadUnits(fakeQ), fakeQ, T0 + 10 * 60_000);
  assert.equal(JSON.stringify([...plans.values()]), JSON.stringify([
    { unit_id: 1, assignee: { kind: "member", member_id: "m1", rank: 1 }, reason: "ok", skipped: [] },
    { unit_id: 2, assignee: { kind: "member", member_id: "m2", rank: 1 }, reason: "ok", skipped: [] },
    { unit_id: 3, assignee: { kind: "member", member_id: "m4", rank: 2 }, reason: "ok", skipped: [{ member_id: "m3", state: "login_broken", connector: "*" }] },
  ]));
  const v = await listUnitsFor({ member: "m4", isAdmin: false });
  const cands = (v.units[0] as { candidates: Array<Record<string, unknown>> }).candidates.map((c) => [c.member_id, c.health, c.retry_at]);
  assert.equal(JSON.stringify(cands), JSON.stringify([["m3", "login_broken", iso(T0 + H)], ["m4", "ok", null]]));
});

await t("B6 markAssigneeHealthy — 기본은 로그인 전체('*') · 앱을 주면 그 앱 칸(소문자)", async () => {
  const n = writes.length;
  await markAssigneeHealthy("m3");
  await markAssigneeHealthy("m2", "Slack");
  await markAssigneeHealthy("m2", "Figma");   // 끊긴 적 없는 칸 — 만들지 않는다
  assert.deepEqual(since(n).map(([k, p]) => [k, p[0], p[1], p[3]]), [["health.ok", "m3", "*", null], ["health.ok", "m2", "slack", null]]);
});

const OLD_PLAN = {
  mode: "collect", planned_at: 1792108800, trigger: "schedule",
  units: [{ id: 1, app: "slack", instance: "T1", ref: "C0000000001", kind: "channel", connector: "Slack", since: "1792100000.000100", search: "public" }],
  links: [{ id: 9, app: "notion", ref: "11111111-1111-1111-1111-111111111111", kind: "page" }],
};

await t("B7 실행 기록의 옛 계획 → 저장 단계 계획", async () => {
  assert.equal(JSON.stringify(toIngestPlan("collect", OLD_PLAN)),
    `{"mode":"collect","units":[{"id":1,"app":"slack","instance":"T1","ref":"C0000000001","kind":"channel","connector":"Slack","since":"1792100000.000100","proof":false,"search":"public"}],"planned_at":1792108800,"links":[{"id":9,"app":"notion","ref":"11111111-1111-1111-1111-111111111111","kind":"page"}]}`);
  assert.equal(JSON.stringify(toIngestPlan("listing", { mode: "listing", app: "slack" })), `{"mode":"listing","app":"slack"}`);
  assert.equal(toIngestPlan("probe", {}), null);
});

await t("B8 실행 기록의 계획 칸은 받은 계획 그대로다(시작 · 끝)", async () => {
  const n = writes.length;
  await recordRunStart({ runId: "cr-b8", member: "m1", apps: ["Slack"], model: "haiku", capMb: 1024, requestMb: 640, startedAt: new Date(T0), mode: "collect", plan: OLD_PLAN, deadlineAt: new Date(T0 + H), now: T0 });
  await recordRunStart({ runId: "cr-b8p", member: "m1", apps: ["Slack"], model: "haiku", capMb: 1024, requestMb: 640, startedAt: new Date(T0), mode: "probe", plan: null, now: T0 });
  await recordRunEnd({ runId: "cr-b8", member: "m1", exit: { ...OK_EXIT, endedAt: iso(T0 + 60_000) }, summary: { apps: ["Slack"], result: { subtype: "success" } }, by: "runner", startedAt: new Date(T0), mode: "collect", plan: OLD_PLAN, now: T0 + 61_000 });
  const w = since(n);
  assert.deepEqual(w.map(([k]) => k), ["run.start", "run.start", "run.end"]);
  assert.equal(w[0][1][8], JSON.stringify(OLD_PLAN));
  assert.equal(w[1][1][8], null);
  assert.equal(w[2][1][7], JSON.stringify(OLD_PLAN));
});

await t("B9 Claude 실행의 요약 → 커넥터 기록(provider claude · «claude.ai » 만 · 목록 밖은 removed)", async () => {
  const n = writes.length;
  await recordFromCollectSummary("m1", { claude: { version: "2.1.301" }, servers: [{ name: "claude.ai Slack", status: "connected" }, { name: "lively", status: "connected" }] }, OK_EXIT, T0);
  assert.equal(JSON.stringify(since(n)), JSON.stringify([
    ["aiconn.scan", ["m1", "claude", iso(T0), "collect", true, null, 1]],
    ["aiconn.app", ["m1", "claude", "Slack", "connected", "collect", iso(T0)]],
    ["aiconn.removed", ["m1", "claude", "collect", iso(T0), ["Slack"]]],
  ]));
});

// ═══ P 계획의 제공자 ═══════════════════════════════════════════════════════════

await t("P1 계획에 칸이 없으면(옛 줄 · 계획 없음) claude — 저장 단계 계획에도 칸이 생기지 않는다", async () => {
  assert.equal(planProviderOf(OLD_PLAN), "claude");
  assert.equal(planProviderOf(null), "claude");
  assert.equal(planProviderOf(undefined), "claude");
  assert.equal(planProviderOf({ ...OLD_PLAN, provider: null }), "claude");
  const tp = toIngestPlan("collect", OLD_PLAN);
  assert.ok(tp && !("provider" in tp));
  assert.equal(planProviderOf(tp), "claude");
});

await t("P2 칸이 있으면 그대로 왕복한다 — 계획 → 실행 기록 → 다시 읽기 → 저장 단계 계획", async () => {
  const plan = planWithProvider(OLD_PLAN, "chatgpt");
  assert.equal(plan.provider, "chatgpt");
  assert.deepEqual({ ...plan, provider: undefined }, { ...OLD_PLAN, provider: undefined });   // 다른 칸은 그대로
  await recordRunStart({ runId: "cr-p2", member: "m1", apps: ["Slack"], model: "haiku", capMb: 1024, requestMb: 640, startedAt: new Date(T0), mode: "collect", plan, now: T0 });
  assert.equal(JSON.parse(String(writes.at(-1)![1][8])).provider, "chatgpt");
  assert.equal(await runProviderOf("cr-p2", "m1"), "chatgpt");
  const tp = toIngestPlan("collect", runPlans.get("cr-p2")!.plan);
  assert.equal(tp?.provider, "chatgpt");
  assert.equal(tp?.units?.length, 1);
  assert.equal(toIngestPlan("listing", planWithProvider({ mode: "listing" as const, app: "slack" }, "chatgpt"))?.provider, "chatgpt");
  //  명시한 claude 도 claude 다 — 저장 단계 계획에는 칸을 싣지 않는다(Claude 계획의 모양은 하나다).
  assert.equal(JSON.stringify(toIngestPlan("listing", { mode: "listing", app: "slack", provider: "claude" })), `{"mode":"listing","app":"slack"}`);
});

await t("P3 claude 는 칸을 적지 않는다 — 받은 계획 그대로 · 다른 제공자가 적힌 계획은 칸을 뗀다", async () => {
  assert.equal(planWithProvider(OLD_PLAN, "claude"), OLD_PLAN);   // 같은 객체 — 글자 하나 다르지 않다
  const back = planWithProvider(planWithProvider(OLD_PLAN, "chatgpt"), "claude");
  assert.equal(JSON.stringify(back), JSON.stringify(OLD_PLAN));
  assert.ok(!("provider" in back));
});

await t("P4 모르는 값은 claude 로 접지 않고 거절한다", async () => {
  for (const v of ["", "gemini", "Claude", "CHATGPT", " chatgpt", "codex", 5, true, {}, ["chatgpt"]]) {
    assert.equal(collectProviderOf(v), null, JSON.stringify(v));
    assert.equal(planProviderOf({ mode: "collect", provider: v }), null, JSON.stringify(v));
    assert.equal(toIngestPlan("collect", { ...OLD_PLAN, provider: v }), null, JSON.stringify(v));
    assert.equal(toIngestPlan("listing", { mode: "listing", app: "slack", provider: v }), null, JSON.stringify(v));
  }
  for (const broken of ["chatgpt", ["x"], 7]) assert.equal(planProviderOf(broken), null, JSON.stringify(broken));
  await recordRunStart({ runId: "cr-p4", member: "m1", apps: [], model: null, capMb: null, requestMb: null, startedAt: new Date(T0), mode: "collect", plan: { ...OLD_PLAN, provider: "gemini" }, now: T0 });
  assert.equal(await runProviderOf("cr-p4", "m1"), null);
  await recordRunStart({ runId: "cr-p4n", member: "m1", apps: [], model: null, capMb: null, requestMb: null, startedAt: new Date(T0), mode: "collect", plan: { ...OLD_PLAN, provider: 5 }, now: T0 });
  assert.equal(await runProviderOf("cr-p4n", "m1"), null);
});

await t("P5 실행 기록에서 읽기 — 행 없음 · 계획 없음(점검) · 칸 없음 → claude · 읽기 실패 → null(claude 로 접지 않는다)", async () => {
  assert.equal(await runProviderOf("cr-없는-실행", "m1"), "claude");
  assert.equal(await runProviderOf("cr-b8p", "m1"), "claude");   // B8 의 점검 판(계획 NULL)
  assert.equal(await runProviderOf("cr-b8", "m1"), "claude");    // B8 의 옛 계획
  runReadFails = true;
  try { assert.equal(await runProviderOf("cr-p2", "m1"), null); } finally { runReadFails = false; }
});

await t("P6 저장 단계는 다른 제공자의 판을 넣지 않고 실패로 닫는다 — 저장을 한 줄도 부르지 않는다", async () => {
  const n = writes.length;
  //  (#6533) 슬랙은 ChatGPT 로도 모은다 — 풀 줄 모르는 앱의 예는 노션이다.
  const notionPlan = { ...OLD_PLAN, units: [{ id: 2, app: "notion", instance: "", ref: "11111111-1111-1111-1111-111111111111", kind: "page", connector: "Notion", since: null }] };
  for (const plan of [toIngestPlan("collect", planWithProvider(notionPlan, "chatgpt"))!, toIngestPlan("listing", { mode: "listing", app: "notion", provider: "chatgpt" })!]) {
    //  가짜 저장은 저장 단계의 문장을 모른다 — 넣으려 들면 던지고, 그 문장이 error 에 실려 아래 단언이 깨진다.
    const r = await ingestRun({ member: "m1", plan, files: [], runId: "cr-p6" });
    assert.deepEqual([r.state, r.error, r.mode], ["failed", INGEST_PROVIDER_UNSUPPORTED, plan.mode]);
  }
  assert.deepEqual(since(n), []);
});

await t("P7 수집 실행은 출시 스위치와 지원하는 종류·앱을 자리 잡기 전에 확인한다", async () => {
  const user = { userId: "m1", email: "", scopes: ["memory"], projects: [] } as unknown as Parameters<typeof startCollectRun>[0];
  await assert.rejects(startCollectRun(user, { mode: "listing", app: "gmail", provider: "chatgpt" }), (e: { status?: number }) => e.status === 404);
  chatgptEnabled = true;
  try {
    await assert.rejects(startCollectRun(user, { mode: "probe", provider: "chatgpt" }), (e: { status?: number; message?: string }) => e.status === 400 && /목록이나 수집/.test(String(e.message)));
    await assert.rejects(startCollectRun(user, { mode: "listing", app: "notion", provider: "chatgpt" }), (e: { status?: number }) => e.status === 400);
    const prior = process.env.LIVELY_SESSION_ENSURE;
    process.env.LIVELY_SESSION_ENSURE = "qa-hosted-fixture";
    try {
      //  (#6533) 사양이 바뀌었다 — 종전엔 매니지드에서 403(«매니지드 직접 수집에는 …»)으로 거절했다(윤상민 2026-12-17 «매니지드에서 되게해»).
      //   이제 실행 자리 판정에서 막지 않고 구성원 확인(가짜 저장이 모르는 members 조회)까지 간다.
      await assert.rejects(startCollectRun(user, { mode: "listing", app: "gmail", provider: "chatgpt" }),
        (e: { status?: number; message?: string }) => e.status !== 403 && /가짜 저장이 모르는 문장: SELECT id, kind/.test(String(e.message)));
    } finally {
      if (prior === undefined) delete process.env.LIVELY_SESSION_ENSURE;
      else process.env.LIVELY_SESSION_ENSURE = prior;
    }
  } finally { chatgptEnabled = false; }
  await assert.rejects(startCollectRun(user, { mode: "probe", provider: "gemini" as never }), (e: { status?: number; message?: string }) => e.status === 400 && /claude · chatgpt/.test(String(e.message)));
});

// ═══ K 건강 칸의 키 ═════════════════════════════════════════════════════════════

await t("K1 claude 키는 종전 키(connectorKey) 그대로다 — 이미 적힌 줄을 그대로 읽는다", async () => {
  for (const name of ["*", "Slack", "slack", "Google Drive", "  Notion  ", "Microsoft 365", "Foo:Bar", "a:b:c", "", "gemini:x", ":x"]) {
    assert.equal(healthKey("claude", name), connectorKey(name), name);
  }
  assert.equal(healthKey("claude", ANY_CONNECTOR), "*");
  assert.equal(healthKey("claude", null), "");
});

await t("K2 chatgpt 는 «chatgpt:<앱>» · 로그인 전체는 «chatgpt:*»(앱 키는 Claude 와 같은 규칙 — 소문자 · 앞뒤 공백 뗌)", async () => {
  assert.equal(healthKey("chatgpt", "Slack"), "chatgpt:slack");
  assert.equal(healthKey("chatgpt", "  Google Drive "), "chatgpt:google drive");
  assert.equal(healthKey("chatgpt", ANY_CONNECTOR), "chatgpt:*");
});

await t("K3 parseHealthKey 가 둘을 되돌린다 — 앱 이름 안의 «:» 도 깨지지 않는다", async () => {
  for (const provider of ["claude", "chatgpt"] as const) {
    for (const name of ["*", "Slack", "Google Drive", "Foo:Bar", "a:b:c", "x:", ":x", "", "chatgpt:slack", "claude:slack", "claude:chatgpt:*", "Chatgpt:*"]) {
      assert.deepEqual(parseHealthKey(healthKey(provider, name)), { provider, connector: connectorKey(name) }, `${provider} «${name}»`);
    }
  }
  assert.deepEqual(parseHealthKey("chatgpt:a:b"), { provider: "chatgpt", connector: "a:b" });
  assert.deepEqual(parseHealthKey("slack"), { provider: "claude", connector: "slack" });
  assert.deepEqual(parseHealthKey("*"), { provider: "claude", connector: "*" });
  assert.deepEqual(parseHealthKey("chatgpt:*"), { provider: "chatgpt", connector: "*" });
});

await t("K4 제공자 앞머리로 시작하는 Claude 커넥터 이름은 ChatGPT 줄과 겹치지 않는다", async () => {
  //  커넥터 이름은 단위에 적힌 글자다(본인 신고가 정할 수 있다) — «chatgpt:*» 라는 이름의 Claude 줄이 ChatGPT 로그인 줄로 읽히면 안 된다.
  assert.notEqual(healthKey("claude", "chatgpt:*"), healthKey("chatgpt", "*"));
  assert.notEqual(healthKey("claude", "ChatGPT:Slack"), healthKey("chatgpt", "Slack"));
  assert.notEqual(healthKey("claude", "claude:slack"), healthKey("claude", "slack"));
  const all = new Set<string>();
  const names = ["*", "slack", "chatgpt:*", "chatgpt:slack", "claude:slack", "claude:chatgpt:slack", "claude:*"];
  for (const provider of ["claude", "chatgpt"] as const) for (const name of names) all.add(healthKey(provider, name));
  assert.equal(all.size, names.length * 2);   // 서로 다른 (제공자, 이름)은 서로 다른 키다
});

await t("K5 모르는 앞머리는 Claude 줄의 이름이다(지어내지 않는다)", async () => {
  assert.deepEqual(parseHealthKey("gemini:slack"), { provider: "claude", connector: "gemini:slack" });
  assert.deepEqual(parseHealthKey("CHATGPT:slack"), { provider: "claude", connector: "CHATGPT:slack" });
  assert.deepEqual(parseHealthKey(""), { provider: "claude", connector: "" });
});

// ═══ H 두 제공자의 건강은 서로를 바꾸지 않는다 — 같은 구성원(m5) · 같은 앱(Slack) ═══════════════════════════

unitRows.push(unit(5, "slack", "Slack", "C0000000005", ["m5"]), unit(6, "slack", "Slack", "C0000000006", ["m6"]));
const planOf = async (unitId: number, now: number) => (await planUnits(await loadUnits(fakeQ), fakeQ, now)).plans.get(unitId)!;
const rowsOf = (member: string): string[] => health.filter((h) => h.member_id === member).map((h) => `${h.connector}=${h.state}/${h.fails}`).sort();
const candOf = async (member: string): Promise<unknown[]> => {
  const v = await listUnitsFor({ member, isAdmin: false });
  return (v.units[0] as { candidates: Array<Record<string, unknown>> }).candidates.map((c) => [c.member_id, c.health]);
};

await t("H1 chatgpt 판의 끊김 → chatgpt 줄만 선다 · Claude 담당 판정 · 후보 건강은 그대로 · Claude 알림 없음", async () => {
  const n = writes.length, sent = notices.length;
  const a = await recordCollectOutcome({
    member: "m5", runId: "cr-h1a", provider: "chatgpt", exit: { error: "codex exit 1", code: 1 }, summary: { stderrTail: EXPIRED }, requested: ["Slack"],
    at: iso(T0), notify: notify as never, now: T0 + 1000,
  });
  const b = await recordCollectOutcome({
    member: "m5", runId: "cr-h1b", provider: "chatgpt", exit: { error: "no-connector", code: 1 }, summary: null, requested: ["Slack"],
    at: iso(T0 + 1000), notify: notify as never, now: T0 + 2000,
  });
  assert.deepEqual([a.changes.length, a.notified, b.changes.length, b.notified], [1, 0, 1, 0]);
  assert.equal(JSON.stringify(since(n)), JSON.stringify([
    ["health.set", ["m5", "chatgpt:*", "login_broken", "토큰 만료(expired)", iso(T0), iso(T0 + H), 1, "cr-h1a"]],
    ["health.set", ["m5", "chatgpt:slack", "connector_missing", "no-connector", iso(T0 + 1000), iso(T0 + 1000 + H), 1, "cr-h1b"]],
  ]));
  assert.deepEqual(rowsOf("m5"), ["chatgpt:*=login_broken/1", "chatgpt:slack=connector_missing/1"]);
  assert.equal(JSON.stringify(await planOf(5, T0 + 60_000)), JSON.stringify({ unit_id: 5, assignee: { kind: "member", member_id: "m5", rank: 1 }, reason: "ok", skipped: [] }));
  assert.deepEqual(await candOf("m5"), [["m5", "ok"]]);
  assert.equal(notices.length, sent);
});

await t("H2 Claude 판의 정상 끝은 chatgpt 끊김을 되살리지 않는다(반대 방향)", async () => {
  const n = writes.length;
  await recordCollectOutcome({
    member: "m5", runId: "cr-h2", exit: OK_EXIT, summary: { result: { subtype: "success", text: "done" }, allowed: ["Slack"], missing: [] },
    at: iso(T0 + 2 * H), notify: notify as never, now: T0 + 2 * H,
  });
  assert.deepEqual(since(n), []);   // Claude 줄은 끊긴 적이 없다 — 만들지도 않는다
  assert.deepEqual(rowsOf("m5"), ["chatgpt:*=login_broken/1", "chatgpt:slack=connector_missing/1"]);
});

await t("H3 chatgpt 판의 정상 끝은 chatgpt 줄만 되살린다 — Claude 끊김은 그대로다", async () => {
  await recordCollectOutcome({
    member: "m5", runId: "cr-h3a", exit: { error: "claude exit 1", code: 1 }, summary: { stderrTail: EXPIRED }, requested: ["Slack"],
    at: iso(T0 + 3 * H), notify: notify as never, now: T0 + 3 * H,
  });
  const n = writes.length;
  await recordCollectOutcome({
    member: "m5", runId: "cr-h3b", provider: "chatgpt", exit: OK_EXIT, summary: { result: { subtype: "success", text: "done" }, allowed: ["Slack"], missing: [] },
    at: iso(T0 + 4 * H), notify: notify as never, now: T0 + 4 * H,
  });
  assert.equal(JSON.stringify(since(n)), JSON.stringify([
    ["health.ok", ["m5", "chatgpt:*", iso(T0 + 4 * H), "cr-h3b"]],
    ["health.ok", ["m5", "chatgpt:slack", iso(T0 + 4 * H), "cr-h3b"]],
  ]));
  assert.deepEqual(rowsOf("m5"), ["*=login_broken/1", "chatgpt:*=ok/0", "chatgpt:slack=ok/0"]);
  const p = await planOf(5, T0 + 3 * H + 60_000);   // Claude 끊김의 다시 해 볼 시각(1시간 뒤) 전
  assert.deepEqual([p.assignee, p.reason, p.skipped], [null, "all_unhealthy", [{ member_id: "m5", state: "login_broken", connector: "*" }]]);
  assert.deepEqual(await candOf("m5"), [["m5", "login_broken"]]);
});

await t("H4 markAssigneeHealthy 에 제공자를 주면 그 제공자의 줄만 되살린다", async () => {
  await recordCollectOutcome({
    member: "m5", runId: "cr-h4", provider: "chatgpt", exit: { error: "codex exit 1", code: 1 }, summary: { stderrTail: EXPIRED }, requested: ["Slack"],
    at: iso(T0 + 5 * H), notify: notify as never, now: T0 + 5 * H,
  });
  assert.deepEqual(rowsOf("m5"), ["*=login_broken/1", "chatgpt:*=login_broken/1", "chatgpt:slack=ok/0"]);
  const n = writes.length;
  await markAssigneeHealthy("m5", ANY_CONNECTOR, "chatgpt");
  assert.deepEqual(since(n).map(([k, p]) => [k, p[0], p[1]]), [["health.ok", "m5", "chatgpt:*"]]);
  assert.deepEqual(rowsOf("m5"), ["*=login_broken/1", "chatgpt:*=ok/0", "chatgpt:slack=ok/0"]);
});

await t("H5 모르는 제공자의 결과는 아무 줄도 바꾸지 않는다(claude 로 접지 않는다)", async () => {
  const n = writes.length;
  for (const provider of ["gemini", "", "Claude"]) {
    const r = await recordCollectOutcome({
      member: "m5", runId: `cr-h5-${provider}`, provider: provider as never, exit: OK_EXIT, summary: { result: { subtype: "success", text: "done" }, allowed: ["Slack"], missing: [] },
      at: iso(T0 + 6 * H), notify: notify as never, now: T0 + 6 * H,
    });
    assert.deepEqual(r, { changes: [], notified: 0 });
  }
  assert.deepEqual(since(n), []);
  assert.deepEqual(rowsOf("m5"), ["*=login_broken/1", "chatgpt:*=ok/0", "chatgpt:slack=ok/0"]);
});

await t("H6 chatgpt 판의 끊김은 아직 안 알린 Claude 끊김의 알림을 대신 띄우지 않는다", async () => {
  //  m6 의 Claude 로그인이 끊겼고 알림은 못 나갔다(알림 층이 거절) — «이번 끊김에 알렸다» 가 안 적힌 채다.
  const refused = async (): Promise<{ ok: boolean; denial: string }> => ({ ok: false, denial: "시험: 거절" });
  const c = await recordCollectOutcome({
    member: "m6", runId: "cr-h6a", exit: { error: "claude exit 1", code: 1 }, summary: { stderrTail: EXPIRED }, requested: ["Slack"],
    at: iso(T0), notify: refused as never, now: T0 + 1000,
  });
  assert.equal(c.notified, 0);
  const n = writes.length, sent = notices.length;
  const g = await recordCollectOutcome({
    member: "m6", runId: "cr-h6b", provider: "chatgpt", exit: { error: "no-connector", code: 1 }, summary: null, requested: ["Slack"],
    at: iso(T0 + 2000), notify: notify as never, now: T0 + 3000,
  });
  assert.equal(g.notified, 0);
  assert.equal(notices.length, sent);
  assert.deepEqual(since(n).map(([k, p]) => [k, p[1]]), [["health.set", "chatgpt:slack"]]);   // «알렸다» 표시도 없다
  //  같은 자리에서 Claude 판의 결과는 종전대로 알린다(대조).
  const again = await recordCollectOutcome({
    member: "m6", runId: "cr-h6c", exit: { error: "no-connector", code: 1 }, summary: null, requested: ["Slack"],
    at: iso(T0 + 4000), notify: notify as never, now: T0 + 5000,
  });
  assert.equal(again.notified, 1);
  assert.equal(notices.at(-1)?.memberId, "m6");
});

// ═══ R 사유 ════════════════════════════════════════════════════════════════════

await t("R1 건강 목록이 사유(reason)와 제공자를 돌려준다 — 키는 (제공자, 앱)으로 풀려 온다", async () => {
  const { idx } = await planUnits(await loadUnits(fakeQ), fakeQ, T0 + 6 * H);
  const claude = healthRowOf(idx, "m6", "claude", ANY_CONNECTOR);
  assert.deepEqual([claude?.provider, claude?.connector, claude?.state, claude?.reason], ["claude", "*", "login_broken", "토큰 만료(expired)"]);
  const gpt = healthRowOf(idx, "m6", "chatgpt", "Slack");
  assert.deepEqual([gpt?.provider, gpt?.connector, gpt?.state, gpt?.reason], ["chatgpt", "slack", "connector_missing", "no-connector"]);
  //  같은 사람 · 같은 앱이어도 제공자가 다르면 다른 줄이다.
  assert.equal(healthRowOf(idx, "m6", "claude", "Slack")?.reason, "no-connector");
  assert.notEqual(healthRowOf(idx, "m6", "claude", "Slack"), gpt);
  assert.equal(healthRowOf(idx, "m5", "chatgpt", "Notion"), undefined);
});

await t("R2 사유가 NULL 인 옛 줄도 읽힌다(정상으로 돌아온 줄 · 사유 없이 적힌 줄) — 판정은 그대로다", async () => {
  health.push({ member_id: "m7", connector: "notion", state: "connector_missing", reason: null, since: new Date(T0), retry_at: new Date(T0 + 24 * H), fails: 2, last_run_id: null, notified_at: null, updated_at: new Date(T0) });
  unitRows.push(unit(7, "notion", "Notion", "77777777-7777-7777-7777-777777777777", ["m7"]));
  const { idx, plans } = await planUnits(await loadUnits(fakeQ), fakeQ, T0 + 6 * H);
  const row = healthRowOf(idx, "m7", "claude", "Notion");
  assert.deepEqual([row?.provider, row?.state, row?.reason, row?.retry_at], ["claude", "connector_missing", null, T0 + 24 * H]);
  assert.equal(plans.get(7)?.reason, "all_unhealthy");
  const revived = healthRowOf(idx, "m5", "chatgpt", ANY_CONNECTOR);   // H4 가 되살린 줄 — 사유가 NULL 로 지워졌다
  assert.deepEqual([revived?.state, revived?.reason], ["ok", null]);
});

// ═══ S 커넥터 기록 ═══════════════════════════════════════════════════════════════

await t("S1 chatgpt 판의 요약으로는 어느 줄도 적지 않는다 — Claude 모양의 요약이어도 Claude 줄을 덮지 않는다", async () => {
  const n = writes.length;
  //  Claude 판이었다면: 첫째는 «claude.ai 커넥터 0개» 실패가 확인 줄에 적히고, 둘째는 Slack 줄을 적고 나머지를 removed 로 내린다(B9).
  await recordFromCollectSummary("m1", { claude: { version: "2.1.301" }, servers: [{ name: "lively", status: "connected" }] }, OK_EXIT, T0 + 2 * H, "chatgpt");
  await recordFromCollectSummary("m1", { claude: { version: "2.1.301" }, servers: [{ name: "claude.ai Notion", status: "connected" }] }, OK_EXIT, T0 + 2 * H, "chatgpt");
  await recordFromCollectSummary("m1", { provider: "chatgpt", codex: { version: "0.172.0" }, servers: [{ name: "Slack", status: "connected" }] }, OK_EXIT, T0 + 2 * H, "chatgpt");
  await recordFromCollectSummary("m1", null, { error: "no-connector" }, T0 + 2 * H, "chatgpt");
  assert.deepEqual(since(n), []);
});

await t("S2 건너뜀은 판정 함수에 있다(chatgpt → skip) · claude 는 생략해도 명시해도 종전 판정 그대로", async () => {
  const sum = { claude: { version: "2.1.301" }, servers: [{ name: "claude.ai Slack", status: "connected" }] };
  assert.deepEqual(collectSummaryScan(sum, OK_EXIT, "chatgpt"), { skip: true });
  assert.deepEqual(collectSummaryScan({ codex: { version: "0.172.0" } }, OK_EXIT, "chatgpt"), { skip: true });
  assert.deepEqual(collectSummaryScan(sum, OK_EXIT, "claude"), collectSummaryScan(sum, OK_EXIT));
  assert.deepEqual(collectSummaryScan(sum, OK_EXIT), { skip: false, servers: sum.servers, error: null });
});

// ═══ W 배선 — 자리 · 폴더가 필요한 길은 소스에서 못박는다(claude-ai-connectors-wiring 과 같은 방식) ═══════════════

const srcOf = (rel: string): string => readFileSync(new URL(`../../../src/${rel}`, import.meta.url), "utf8");
const slice = (s: string, from: string, to: string): string => {
  const i = s.indexOf(from);
  assert.ok(i >= 0, `못 찾았다: ${from}`);
  const j = s.indexOf(to, i + from.length);
  return s.slice(i, j < 0 ? undefined : j);
};
const RUN = srcOf("terminal/collect-run.ts");

await t("W1 지켜보기 — 띄울 때 기억한 제공자를 건강 반영과 커넥터 기록에 넘긴다", async () => {
  const fn = slice(RUN, "async function pollOnce(", "\n/** 끝난 실행의 뒷정리");
  assert.ok(fn.includes("noteOutcome(rec.user, rec.runId, st.exit, st.summary, rec.provider);"));
  assert.ok(fn.includes("recordFromCollectSummary(rec.owner, st.summary, st.exit, collectRunStartedAt(rec.runId), rec.provider);"));
});

await t("W2 상태 읽기 — 제공자는 기억한 값 · 없으면 실행 기록에서 읽고, 못 정하면 건강도 커넥터 기록도 건드리지 않는다", async () => {
  const fn = slice(RUN, "export async function readCollectRun(", "\n/**\n * #4744 이 게이트웨이 안에서");
  assert.ok(fn.includes("const provider = await providerOfRun(runId, user, rec);"));
  assert.ok(fn.includes("if (provider) noteOutcome(user, runId, st.exit, st.summary, provider);"));
  assert.ok(fn.includes("if (provider) await recordFromCollectSummary(ownerOf(user), st.summary, st.exit, started, provider);"));
  assert.ok(!/\n\s+noteOutcome\(user, runId, st\.exit, st\.summary\);/.test(fn), "제공자 없이 건강을 반영하는 줄이 남았다");
  const p = slice(RUN, "async function providerOfRun(", "\n}\n");
  assert.ok(p.includes("if (rec) return rec.provider;"));
  assert.ok(p.includes("m.runProviderOf(runId, memberOf(user))"));
  assert.ok(!/summary/.test(p), "제공자를 그 사람 홈의 요약에서 읽는다");
});

await t("W3 건강 반영에 제공자를 싣고 · 계획에 제공자를 적는다(실행 기록의 계획이 정본)", async () => {
  const note = slice(RUN, "function noteOutcome(", "\n}\n");
  assert.match(note, /m\.recordCollectOutcome\(\{ member, runId, exit: [^\n]*, summary: sum, at, provider \}\)/);
  const held = slice(RUN, "async function startCollectRunHeld(", "\n/**\n * 실행 종류 → 지시");
  assert.ok(held.includes("const plan = planned.plan ? planWithProvider(planned.plan, provider) : null;"));
  assert.match(held, /goneStrikes: 0, mode, plan, provider,/);
  assert.match(held, /mode, plan, deadlineAt: new Date\(rec\.deadline\),/);
});

// ═══ H7 · H8 ChatGPT 쌍의 알림(#6533) ═══════════════════════════════════════════════

const viaChatgpt = (id: number, member: string): Record<string, unknown> => {
  const u = unit(id, "slack", "Slack", `C00000000${id}`, [member]);
  return { ...u, members: (u.members as Array<Record<string, unknown>>).map((m) => ({ ...m, seen_via: ["chatgpt"] })) };
};
await t("H7 ChatGPT 로만 볼 수 있는 단위의 로그인 끊김 — ChatGPT 의 말로 한 번 알리고, 다시 로그인한 뒤 또 끊기면 다시 알린다", async () => {
  chatgptEnabled = true; unitRows.push(viaChatgpt(81, "m81"));
  try {
    const broke = (runId: string, ms: number) => recordCollectOutcome({
      member: "m81", runId, provider: "chatgpt", exit: { error: "codex exit 1", code: 1 }, summary: { stderrTail: "Not logged in" }, requested: ["Slack"],
      at: iso(T0 + ms), notify: notify as never, now: T0 + ms + 1000,
    });
    const sent = notices.length, n = writes.length;
    assert.equal((await broke("cr-h7a", 0)).notified, 1);
    const got = notices.at(-1)!;
    assert.deepEqual([notices.length - sent, got.memberId, got.title, got.dedupe_key], [1, "m81", "ChatGPT 로그인이 끊겨 수집이 멈췄어요", "collect-unit:chatgpt:login"]);
    assert.match(String(got.body), /#u81 .*내 AI 계정에서 ChatGPT 에 다시 로그인해 주세요/); assert.doesNotMatch(String(got.body), /Claude/);
    assert.deepEqual(since(n).map(([k, p]) => [k, p[1]]), [["health.set", "chatgpt:*"], ["health.notified", "chatgpt:*"]]);
    assert.equal((await broke("cr-h7b", 2 * H)).notified, 0, "같은 끊김을 또 알렸다");
    await markAssigneeHealthy("m81", ANY_CONNECTOR, "chatgpt");
    const later = Date.now() - T0 + H;   // 되살린 시각(지금)보다 뒤의 판이어야 반영된다
    assert.equal((await broke("cr-h7c", later)).notified, 1, "다시 로그인한 뒤의 새 끊김을 알리지 않았다");
  } finally { chatgptEnabled = false; unitRows.pop(); }
});
await t("★ H7b 구독을 쓸 수 없어 멈춘 수집 — 제공자마다 그 이름으로 구독이라고 알린다(#6830)", async () => {
  chatgptEnabled = true; unitRows.push(viaChatgpt(83, "m83"), unit(84, "slack", "Slack", "C0000000084", ["m84"]));
  try {
    for (const [member, provider, ai, said] of [["m83", "chatgpt", "ChatGPT", "To use Codex with your ChatGPT plan, upgrade to Plus: https://chatgpt.com/explore/plus."],
      ["m84", "claude", "Claude", "Your organization has disabled Claude subscription access for Claude Code · Use an Anthropic API key instead, or ask your admin to enable access"]] as const) {
      const r = await recordCollectOutcome({ member, runId: `cr-h7b-${provider}`, provider, exit: { error: `${provider} exit 1`, code: 1 }, summary: { result: { subtype: "success", text: said } }, requested: ["Slack"], at: iso(T0 + 5 * H), notify: notify as never, now: T0 + 5 * H + 1000 });
      assert.deepEqual([r.changes[0]!.state, r.notified], ["login_broken", 1], provider); const got = notices.at(-1)!;
      assert.deepEqual([got.memberId, got.title, got.dedupe_key], [member, `${ai} 구독을 쓸 수 없어 수집이 멈췄어요`, `collect-unit:${provider}:plan`]);
      assert.match(String(got.body), new RegExp(`내 ${ai} 구독을 쓸 수 없어요.*결제.*고친 뒤에는`)); assert.doesNotMatch(String(got.body), /로그인이 끊/);
    }
  } finally { chatgptEnabled = false; unitRows.pop(); unitRows.pop(); }
});

await t("H8 ChatGPT 에서 앱 연결이 끊긴 것 — ChatGPT 의 앱 설정으로 안내한다 · Claude 판의 끊김은 이 단위의 알림을 만들지 않는다", async () => {
  chatgptEnabled = true; unitRows.push(viaChatgpt(82, "m82"));
  try {
    const run = (provider: "claude" | "chatgpt", runId: string, ms: number) => recordCollectOutcome({
      member: "m82", runId, provider, exit: { error: "no-connector", code: 1 }, summary: null, requested: ["Slack"], at: iso(T0 + ms), notify: notify as never, now: T0 + ms + 1000,
    });
    assert.equal((await run("claude", "cr-h8a", 0)).notified, 0);
    assert.equal((await run("chatgpt", "cr-h8b", 1000)).notified, 1);
    const got = notices.at(-1)!;
    assert.deepEqual([got.title, got.dedupe_key], ["ChatGPT 에서 Slack 연결이 필요해요", "collect-unit:chatgpt:connector:slack"]);
    assert.match(String(got.body), /ChatGPT 의 앱 설정에서 Slack 를 다시 연결/); assert.doesNotMatch(String(got.body), /claude/i);
  } finally { chatgptEnabled = false; unitRows.pop(); }
});

console.log(`provider-flow: ${pass} passed`);
