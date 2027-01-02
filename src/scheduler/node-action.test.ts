// 노드 작업(#6097 2차) — 게이트웨이 쪽 순수 판정. 사양의 엣지 표(C·M·F·B·N·J·T·A·R·X·D)를 행마다 하나 이상.
//  DB 쪽(유니크 인덱스 · 기본 켬 한 번 · 손잡이 권한 · 크론 토글)은 node-action.pg-test.mjs.
import { strict as assert } from "node:assert";
import test from "node:test";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { nodeSupportsAction, actionCap } from "../node/protocol.js";
import { matchNode, nodeActionFeedback, ACTION_PROFILE, type SchedulableNode } from "../node/task-store.js";
import { buildCronFeedbackUpdate, buildCronNodeActionUpdate } from "./cron-task-feedback.js";
import { nodeActionNotice } from "./node-action-notify.js";
import { evictJobId } from "./node-action-defaults.js";
import { parseEvictThresholds, artifactReadAllowed } from "./node-action-jobs.js";
import { evictRunnerParams } from "./actions/node-action.js";
import { extractResult } from "../node/tasks.js";
import { defaultThresholdsBytes, defaultThresholdsGb } from "../node/node-storage-view.js";

const CAPS = ["runAction", actionCap("storage.evict", 1)];

// ── C nodeSupportsAction ────────────────────────────────────────────────────
test("[C1] caps null · 빈 → false", () => {
  assert.equal(nodeSupportsAction(null, "storage.evict"), false);
  assert.equal(nodeSupportsAction([], "storage.evict"), false);
});
test("[C2] 작업 능력만(runAction 없음) → false", () => assert.equal(nodeSupportsAction([actionCap("storage.evict", 1)], "storage.evict"), false));
test("[C3] runAction + action:storage.evict@1 → true", () => assert.equal(nodeSupportsAction(CAPS, "storage.evict"), true));
test("[C4] 노드가 @2 만 안다(게이트웨이는 1) → false", () => assert.equal(nodeSupportsAction(["runAction", "action:storage.evict@2"], "storage.evict"), false));
test("[C5] 다른 작업 키 → false", () => assert.equal(nodeSupportsAction(CAPS, "storage.report"), false));

// ── M matchNode 노드 작업 분기 ──────────────────────────────────────────────
const node = (over: Partial<SchedulableNode>): SchedulableNode => ({
  id: "n1", kind: "member", hasDocker: false, res: null, capacity: 1, running: 1, harnesses: ["claude"], caps: CAPS, ...over,
});
const actionTask = (pref: string) => ({
  need_cpu: null, need_ram_mb: null, need_disk_mb: null, needs_docker: false, node_pref: pref, harness: "action",
  exec_profile: ACTION_PROFILE, flags: { action: "storage.evict" },
});
test("[M1] 지정 노드 · 능력 있음 · 슬롯 만석 · 하네스 목록에 action 없음 → 그 노드", () => {
  assert.equal(matchNode(actionTask("n1"), [node({})])?.id, "n1");
});
test("[M2] 지정 노드가 중앙 → null", () => assert.equal(matchNode(actionTask("central"), [node({ id: "central", central: true })]), null));
test("[M3] 지정 노드 능력 없음 → null", () => assert.equal(matchNode(actionTask("n1"), [node({ caps: ["runWork"] })]), null));
test("[M4] 다른 노드만 능력 있음 → null", () => assert.equal(matchNode(actionTask("n1"), [node({ caps: [] }), node({ id: "n2" })]), null));
test("[M5] 하네스 위탁(회귀) — 슬롯 만석 → null · 하네스 없음 → null · 자리 있으면 그 노드", () => {
  const free = (over: Partial<SchedulableNode>): SchedulableNode => node({ caps: [...CAPS, "runWork"], ...over });
  const t = { need_cpu: null, need_ram_mb: null, need_disk_mb: null, needs_docker: false, node_pref: null, harness: "claude" };
  assert.equal(matchNode(t, [free({ running: 1, capacity: 1 })]), null);
  assert.equal(matchNode({ ...t, harness: "codex" }, [free({ running: 0 })]), null);
  assert.equal(matchNode(t, [free({ running: 0 })])?.id, "n1");
});

// ── F nodeActionFeedback ────────────────────────────────────────────────────
test("[F1] 결과 줄 → outcome · ok · 수치", () => {
  const f = nodeActionFeedback(JSON.stringify({ type: "result", v: 1, ok: true, outcome: "done", freed_bytes: 5e9, shortfall_bytes: 0, need_bytes: 3e9, cached: true }));
  assert.deepEqual(f, { outcome: "done", ok: true, need_bytes: 3e9, freed_bytes: 5e9, shortfall_bytes: 0, cached: true });
});
test("[F2] 경로 문자열 칸은 싣지 않는다", () => {
  const f = nodeActionFeedback(JSON.stringify({ type: "result", ok: true, outcome: "done", worktree: "/Users/x/p", freed_bytes: "/etc" }));
  assert.equal(JSON.stringify(f).includes("/"), false, JSON.stringify(f));
});
test("[F3] JSON 아님 · type≠result · 문자열 아님 → null", () => {
  assert.equal(nodeActionFeedback("Error: boom"), null);
  assert.equal(nodeActionFeedback(JSON.stringify({ type: "progress" })), null);
  assert.equal(nodeActionFeedback(undefined), null);
});
test("[F4] outcome 40자 넘음 → 40자", () => {
  assert.equal((nodeActionFeedback(JSON.stringify({ type: "result", outcome: "x".repeat(99) }))?.outcome as string).length, 40);
});

// ── B 크론 되먹임 ───────────────────────────────────────────────────────────
test("[B1] 노드 작업 수치 → last_summary.node_action 덧대기 · 같은 순서 가드 · 상태 낱말은 안 건드림", () => {
  const u = buildCronNodeActionUpdate({ jobId: "j", taskId: 9, nodeAction: { outcome: "done", freed_bytes: 1 } });
  assert.deepEqual(JSON.parse(String(u.params[1])), { node_action: { outcome: "done", freed_bytes: 1 } });
  assert.equal(u.params[2], 9);
  assert.match(u.sql.replace(/\s+/g, " "), /task_id'\)::bigint <= \$3/);
  assert.doesNotMatch(u.sql, /last_status/);
});
test("[B2] 위탁 되먹임(회귀) → node_action 키 없음", () => {
  const u = buildCronFeedbackUpdate({ jobId: "j", taskId: 1, ok: false, error: "x" });
  assert.equal("node_action" in JSON.parse(String(u.params[2])), false);
});

// ── N 알림 ──────────────────────────────────────────────────────────────────
const notice = (over: Partial<Parameters<typeof nodeActionNotice>[0]>) => nodeActionNotice({
  nodeId: "pc", nodeName: "내 맥", action: "storage.evict", ok: false, reason: null, feedback: null, ...over,
});
test("[N1] kit_outdated → 알림 · dedupe kit_outdated", () => assert.equal(notice({ reason: "kit_outdated" })?.dedupe_key, "node-action:pc:kit_outdated"));
test("[N2] disk_full → 알림 · dedupe disk_full", () => assert.equal(notice({ reason: "disk_full" })?.dedupe_key, "node-action:pc:disk_full"));
test("[N3] 그 밖 실패 → 알림 · dedupe failed", () => assert.equal(notice({ reason: null, feedback: { outcome: "activity_unknown" } })?.dedupe_key, "node-action:pc:failed"));
test("[N4] 성공 · 모자람 > 0 · done → 알림 · dedupe shortfall", () => {
  assert.equal(notice({ ok: true, feedback: { outcome: "done", freed_bytes: 1e9, shortfall_bytes: 2e9 } })?.dedupe_key, "node-action:pc:shortfall");
});
test("[N5] 성공 · 모자람 0 → null", () => assert.equal(notice({ ok: true, feedback: { outcome: "done", shortfall_bytes: 0 } }), null));
test("[N6] 넉넉해 건너뜀 → null", () => assert.equal(notice({ ok: true, feedback: { outcome: "no_pressure" } }), null));
test("[N7] 저장 공간 보기 실패 → null", () => assert.equal(notice({ action: "storage.report", reason: "spawn_error" }), null));

// ── J 잡 id ─────────────────────────────────────────────────────────────────
const CRON_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;   // capabilities/cron.ts ID_RE 와 같은 규칙
test("[J1] 단순 id → nodeact-<id>-storage-evict", () => assert.equal(evictJobId("laibeulliui-macmini"), "nodeact-laibeulliui-macmini-storage-evict"));
test("[J2] 대문자 · 점 → 크론 id 규칙 · 원래 id 와 다르면 해시", () => {
  const a = evictJobId("MacBook.local");
  assert.match(a, CRON_ID_RE);
  assert.notEqual(a, evictJobId("macbook-local"), "대문자·점을 바꾼 것과 원래 소문자 id 가 같은 잡을 가리키면 안 된다");
});
test("[J3] 아주 긴 id 둘(앞 33자 같음) → 64자 이하 · 서로 다름", () => {
  const a = evictJobId("x".repeat(60) + "a"), b = evictJobId("x".repeat(60) + "b");
  assert.match(a, CRON_ID_RE); assert.match(b, CRON_ID_RE);
  assert.notEqual(a, b);
});

// ── T 기준 파싱 ─────────────────────────────────────────────────────────────
test("[T1] 정상 기준 → set", () => {
  assert.deepEqual(parseEvictThresholds({ pressure_free_gb: 15, target_free_gb: "30", idle_days: 7 }), { ok: true, set: { pressure_free_gb: 15, target_free_gb: 30, idle_days: 7 }, clear: [] });
});
test("[T2] 범위 밖 → 거절", () => {
  assert.equal(parseEvictThresholds({ pressure_free_gb: 0 }).ok, false);
  assert.equal(parseEvictThresholds({ idle_days: 400 }).ok, false);
  assert.equal(parseEvictThresholds({ target_free_gb: "abc" }).ok, false);
});
test("[T3] 목표 < 시작 → 거절", () => assert.equal(parseEvictThresholds({ pressure_free_gb: 30, target_free_gb: 10 }).ok, false));
test("[T4] null · \"\" → clear", () => {
  assert.deepEqual(parseEvictThresholds({ pressure_free_gb: null, target_free_gb: "" }), { ok: true, set: {}, clear: ["pressure_free_gb", "target_free_gb"] });
});
test("[T5] 키 없음 → set·clear 비어 있음", () => assert.deepEqual(parseEvictThresholds({}), { ok: true, set: {}, clear: [] }));

// ── A 상세 읽기 ─────────────────────────────────────────────────────────────
const personal = { owner_member: "o", shared: false };
const sharedN = { owner_member: "o", shared: true };
test("[A1] 개인 · 주인 · plan → 허용", () => assert.equal(artifactReadAllowed({ node: personal, actor: "o", admin: false, name: "plan" }), true));
test("[A2] 개인 · 관리자 · plan/evicted → 거절", () => {
  assert.equal(artifactReadAllowed({ node: personal, actor: "adm", admin: true, name: "plan" }), false);
  assert.equal(artifactReadAllowed({ node: personal, actor: "adm", admin: true, name: "evicted" }), false);
});
test("[A3] 개인 · 관리자 · report(수치) → 허용", () => assert.equal(artifactReadAllowed({ node: personal, actor: "adm", admin: true, name: "report" }), true));
test("[A4] 공유 · 관리자 · plan → 허용 · 남(관리자 아님) → 거절", () => {
  assert.equal(artifactReadAllowed({ node: sharedN, actor: "adm", admin: true, name: "plan" }), true);
  assert.equal(artifactReadAllowed({ node: sharedN, actor: "x", admin: false, name: "plan" }), false);
});
test("[A5] actor 빈 값 → 거절", () => assert.equal(artifactReadAllowed({ node: personal, actor: "", admin: true, name: "report" }), false));

// ── R 러너 params ───────────────────────────────────────────────────────────
test("[R1] 잡 params → v:1 · auto · 숫자 기준만 · node·requester 없음", () => {
  assert.deepEqual(evictRunnerParams({ node: "pc", action_key: "storage.evict", requester: "o", enabled_by: "default", pressure_free_gb: 15, idle_days: 5 }),
    { v: 1, mode: "auto", pressure_free_gb: 15, idle_days: 5 });
});
test("[R2] 음수 · 문자열 기준 → 버린다", () => {
  assert.deepEqual(evictRunnerParams({ pressure_free_gb: -1, target_free_gb: "40", idle_days: Number.NaN }), { v: 1, mode: "auto" });
});

// ── X 결과 추출(노드 작업) ──────────────────────────────────────────────────
const L = (o: object) => JSON.stringify(o);
test("[X1] 여러 줄 · 마지막 result → 그 줄", () => {
  const s = [L({ type: "progress", phase: "start" }), L({ type: "result", outcome: "done", freed_bytes: 1 })].join("\n") + "\n";
  assert.deepEqual(JSON.parse(extractResult(s, "action")), { type: "result", outcome: "done", freed_bytes: 1 });
});
test("[X2] 끝 줄이 잘림 → 앞의 result", () => {
  const s = [L({ type: "result", outcome: "done" }), '{"type":"progr'].join("\n");
  assert.equal(JSON.parse(extractResult(s, "action")).outcome, "done");
});
test("[X3] result 없음 → 마지막 줄", () => assert.equal(extractResult([L({ type: "progress" }), "boom"].join("\n"), "action"), "boom"));
test("[X4] 빈 스트림 → \"\"", () => assert.equal(extractResult("", "action"), ""));

// ── D 화면 기본 기준 = 러너 기본 기준 ───────────────────────────────────────
test("[D1] 화면의 기본 기준 식 = 노드 러너의 식(10GB · 100GB · 1TB · 모름)", async () => {
  //  dist/scheduler → 레포 루트의 kit 러너(정본). 둘이 갈라지면 화면이 말한 기준과 실제가 달라진다.
  const kit = await import(pathToFileURL(path.resolve(import.meta.dirname, "../../kit/cli/node-action-core.mjs")).href);
  for (const total of [10e9, 100e9, 1000e9, null, 0]) {
    const a = defaultThresholdsBytes(total);
    const b = kit.defaultThresholds(total);
    assert.deepEqual({ p: a.pressureFreeBytes, t: a.targetFreeBytes }, { p: b.pressureFreeBytes, t: b.targetFreeBytes }, `total=${total}`);
  }
});

//  I15(#6183) — 화면 기본값의 쉬는 기간은 고정 «3일» 이 아니다: 정해 두지 않으면 남은 공간으로(kit idleDaysFor).
//   화면이 말하는 심각 선(critical_free_gb)이 kit 이 6시간으로 넘어가는 선과 같아야 한다.
test("I15 화면 기본값 — idle_days null · 심각 선 = 시작 기준의 절반(kit idleDaysFor 와 같은 선)", async () => {
  const kit = await import(pathToFileURL(path.resolve(import.meta.dirname, "../../kit/cli/node-action-core.mjs")).href);
  for (const total of [245e9, 50e9, 2000e9]) {
    const v = defaultThresholdsGb(total);
    assert.equal(v.idle_days, null);
    const p = kit.defaultThresholds(total).pressureFreeBytes;
    assert.equal(v.critical_free_gb, Math.round(p / 2 / 1e9 * 10) / 10);
    assert.equal(kit.idleDaysFor(p / 2 - 1, p), 0.25);
    assert.equal(kit.idleDaysFor(p / 2, p), 1);
  }
});
