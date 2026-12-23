// 노드 지정 잡(#6097) — 신원 규칙 · 손잡이 · 울릴 때 판정. 사양의 엣지 표(A~E)를 행마다 하나씩.
//  ★ 개인 노드 = 주인 전용 · 공유 노드 = 게이트웨이 자동화와 같은 수준(상민님 2026-12-11).
import { strict as assert } from "node:assert";
import test from "node:test";
import { nodePinTarget, pinSaveVerdict, pinHandleAllowed, pinFireVerdict, ENABLED_BY_DEFAULT, type PinNode } from "./node-pin.js";
import { pinNodeLive, PIN_ONLINE_WINDOW_MS } from "./node-pin-store.js";

const personal: PinNode = { id: "pc-o", owner_member: "o", shared: false, enabled: true };
const shared: PinNode = { id: "mini", owner_member: "o", shared: true, enabled: true };
const HS = ["claude", "codex", "shell"] as const;

// ── A nodePinTarget ─────────────────────────────────────────────────────────
test("[A1] agent_headless + node → 그 노드", () => assert.equal(nodePinTarget("agent_headless", { node: "n1" }), "n1"));
test("[A2] node_action + 공백 둘린 node → 공백 뗀 노드", () => assert.equal(nodePinTarget("node_action", { node: " n1 " }), "n1"));
test("[A3] 증류 잡의 node 칸은 대상이 아니다", () => assert.equal(nodePinTarget("distill_sources_headless", { node: "n1" }), null));
test("[A4] central 은 노드 판정 대상이 아니다", () => assert.equal(nodePinTarget("agent_headless", { node: "central" }), null));
test("[A5] 빈 값 · 공백 · 없음 → null", () => {
  assert.equal(nodePinTarget("agent_headless", { node: "" }), null);
  assert.equal(nodePinTarget("agent_headless", { node: "   " }), null);
  assert.equal(nodePinTarget("agent_headless", {}), null);
  assert.equal(nodePinTarget("agent_headless", null), null);
});
test("[A6] 문자열이 아닌 node → null", () => assert.equal(nodePinTarget("agent_headless", { node: 7 }), null));
test("[A7] action 없음 → null", () => assert.equal(nodePinTarget(null, { node: "n1" }), null));

// ── B pinSaveVerdict ────────────────────────────────────────────────────────
const save = (over: Partial<Parameters<typeof pinSaveVerdict>[0]>) => pinSaveVerdict({
  node: personal, actor: "o", params: { prompt: "p", node: personal.id, harness: "claude" },
  enabledAfter: true, enabling: true, existingEnabledBy: null, harness: "claude", harnesses: HS, hasLease: false, ...over,
});
const okParams = (v: ReturnType<typeof pinSaveVerdict>) => { assert.equal(v.ok, true, JSON.stringify(v)); return (v as { params: Record<string, unknown> }).params; };
const status = (v: ReturnType<typeof pinSaveVerdict>) => (v.ok ? 200 : v.status);

test("[B1] 노드 없음 → 400", () => assert.equal(status(save({ node: null })), 400));
test("[B1b] (#6707) 격리 실행에는 예약 작업을 걸 수 없고, 걸려 있던 것은 돌리지 않고 까닭을 말한다", () => {
  const guest: PinNode = { ...personal, id: "guest-1", guest: true };
  const v = save({ node: guest }); assert.equal(status(v), 400); assert.match(v.ok ? "" : v.message, /격리 실행/);
  const f = pinFireVerdict({ action: "agent_headless", node: guest, online: true, runOnce: false, requester: "o", enabledBy: "o", harness: "claude", harnesses: HS, hasLease: true });
  assert.equal(f.kind, "error"); assert.match("reason" in f ? f.reason : "", /격리 실행/);
});
test("[B2] 하네스 빈 값 → 400", () => assert.equal(status(save({ harness: "" })), 400));
test("[B3] 노드가 선언하지 않은 하네스 → 400", () => assert.equal(status(save({ harness: "grok" })), 400));
test("★ [B4] 개인 노드 · 주인 아닌 사람 → 403", () => assert.equal(status(save({ actor: "x" })), 403));
test("[B5] 개인 노드 · 주인 · 의뢰자 비움 · 신규 켬 → requester=주인 · enabled_by=주인", () => {
  const p = okParams(save({}));
  assert.equal(p.requester, "o"); assert.equal(p.enabled_by, "o");
});
test("[B6] 개인 노드 · 주인이 남을 의뢰자로 → 400", () => {
  assert.equal(status(save({ params: { node: personal.id, harness: "claude", requester: "x" } })), 400);
});
test("★ [B7] enabled_by 주입은 버린다 — 서버가 켠 사람으로 다시 쓴다", () => {
  const p = okParams(save({ params: { node: personal.id, harness: "claude", enabled_by: "x" } }));
  assert.equal(p.enabled_by, "o");
});
test("[B8] 공유 노드 · 남 · 의뢰자 비움 · 리스 있음 → requester=저장한 사람", () => {
  const p = okParams(save({ node: shared, actor: "x", params: { node: shared.id, harness: "claude" }, hasLease: true }));
  assert.equal(p.requester, "x"); assert.equal(p.enabled_by, "x");
});
test("★ [B9] 공유 노드 · 남이 의뢰자=주인으로 저장 → 통과하되 enabled_by 는 저장한 사람(전이 때 꺼지게)", () => {
  const p = okParams(save({ node: shared, actor: "x", params: { node: shared.id, harness: "claude", requester: "o" }, hasLease: false }));
  assert.equal(p.requester, "o"); assert.equal(p.enabled_by, "x");
});
test("[B10] 공유 노드 · 남 · 리스 없음 → 400", () => {
  assert.equal(status(save({ node: shared, actor: "x", params: { node: shared.id, harness: "claude" }, hasLease: false })), 400);
});
test("[B11] 공유 노드 · 주인 · codex · 리스 없음 → 통과(주인 예외)", () => {
  const p = okParams(save({ node: shared, actor: "o", params: { node: shared.id, harness: "codex" }, harness: "codex", hasLease: false }));
  assert.equal(p.requester, "o");
});
test("[B12] 켜는 저장이 아니면 기존 enabled_by 를 지킨다", () => {
  const p = okParams(save({ enabling: false, existingEnabledBy: "y" }));
  assert.equal(p.enabled_by, "y");
});
test("[B13] 신규로 꺼서 저장 · 기존 없음 → enabled_by 없음", () => {
  const p = okParams(save({ enabledAfter: false, enabling: false, existingEnabledBy: null, params: { node: personal.id, harness: "claude", enabled_by: "x" } }));
  assert.equal("enabled_by" in p, false);
});
test("[B14] 신원 빈 값 → 403", () => assert.equal(status(save({ actor: "" })), 403));

// ── C pinHandleAllowed ──────────────────────────────────────────────────────
const handle = (node: PinNode | null, action: string, actor: string, admin: boolean, kind: "narrow" | "widen", requester = "r") =>
  pinHandleAllowed({ node, action, actor, admin, requester, kind });

test("[C1] 개인 노드 · 넓히기 = 주인만", () => {
  assert.equal(handle(personal, "agent_headless", "o", false, "widen"), true);
  assert.equal(handle(personal, "agent_headless", "a", true, "widen"), false);
  assert.equal(handle(personal, "agent_headless", "r", false, "widen"), false);
});
test("[C2] 개인 노드 · 좁히기 = 주인 ∪ 관리자 ∪ 의뢰자", () => {
  assert.equal(handle(personal, "agent_headless", "o", false, "narrow"), true);
  assert.equal(handle(personal, "agent_headless", "a", true, "narrow"), true);
  assert.equal(handle(personal, "agent_headless", "r", false, "narrow"), true);
  assert.equal(handle(personal, "agent_headless", "z", false, "narrow"), false);
});
test("[C3] 공유 노드 · LLM 잡 = 종전대로 누구나", () => assert.equal(handle(shared, "agent_headless", "z", false, "widen"), true));
test("★ [C4] 공유 노드 · 노드 작업 = 주인 ∪ 관리자", () => {
  assert.equal(handle(shared, "node_action", "z", false, "widen"), false);
  assert.equal(handle(shared, "node_action", "a", true, "widen"), true);
  assert.equal(handle(shared, "node_action", "o", false, "widen"), true);
});
test("[C5] 노드가 지워짐 · 좁히기 = 관리자 ∪ 의뢰자", () => {
  assert.equal(handle(null, "agent_headless", "a", true, "narrow"), true);
  assert.equal(handle(null, "agent_headless", "r", false, "narrow"), true);
  assert.equal(handle(null, "agent_headless", "z", false, "narrow"), false);
});
test("[C6] 노드가 지워짐 · 넓히기 = 막음", () => assert.equal(handle(null, "agent_headless", "a", true, "widen"), false));
test("[C7] 신원 빈 값 → 막음", () => assert.equal(handle(personal, "agent_headless", "", true, "narrow"), false));

// ── D pinFireVerdict ────────────────────────────────────────────────────────
const fire = (over: Partial<Parameters<typeof pinFireVerdict>[0]>) => pinFireVerdict({
  action: "agent_headless", node: personal, online: true, runOnce: false,
  requester: "o", enabledBy: "o", harness: "claude", harnesses: HS, hasLease: false, ...over,
});
test("[D1] 노드 없음 → error", () => assert.equal(fire({ node: null }).kind, "error"));
test("[D2] 노드 꺼짐 → error", () => assert.equal(fire({ node: { ...personal, enabled: false } }).kind, "error"));
test("[D3] 의뢰자 빈 값 → error", () => assert.equal(fire({ requester: "" }).kind, "error"));
test("[D4] 개인 노드 · 의뢰자 ≠ 주인 → error", () => assert.equal(fire({ requester: "x" }).kind, "error"));
test("[D5] 개인 노드 · LLM 잡 · 주인이 켜지 않음 → error", () => assert.equal(fire({ enabledBy: "x" }).kind, "error"));
test("[D6] 개인 노드 · 노드 작업 · 기본 켬(default) → run", () => {
  assert.equal(fire({ action: "node_action", enabledBy: ENABLED_BY_DEFAULT, harnesses: null }).kind, "run");
});
test("[D7] 개인 노드 · LLM 잡 · default 는 통하지 않는다 → error", () => assert.equal(fire({ enabledBy: ENABLED_BY_DEFAULT }).kind, "error"));
test("[D8] 공유 노드 · LLM 잡 · 남은 리스 필요 · 주인은 예외", () => {
  assert.equal(fire({ node: shared, requester: "x", enabledBy: "x", hasLease: false }).kind, "error");
  assert.equal(fire({ node: shared, requester: "o", enabledBy: "x", hasLease: false }).kind, "run");
});
test("[D9] 공유 노드 · 노드 작업 · 리스를 안 본다 → run", () => {
  assert.equal(fire({ node: shared, action: "node_action", requester: "x", enabledBy: "x", hasLease: false, harnesses: null }).kind, "run");
});
test("[D10] 하네스가 노드 선언에 없으면 error · harnesses=null 이면 검사 안 함", () => {
  assert.equal(fire({ harness: "grok" }).kind, "error");
  assert.equal(fire({ harness: "grok", harnesses: null }).kind, "run");
});
test("[D11] 오프라인 · 주기 잡 → skip · 1회성 → defer", () => {
  assert.equal(fire({ online: false }).kind, "skip");
  assert.equal(fire({ online: false, runOnce: true }).kind, "defer");
});
test("★ [D12] 영구 불가가 오프라인보다 먼저다 — 오프라인 + 의뢰자 없음 → error", () => {
  assert.equal(fire({ online: false, requester: "" }).kind, "error");
});
test("[D13] 다 맞고 온라인 → run · requester 그대로", () => {
  const v = fire({});
  assert.equal(v.kind, "run");
  assert.equal((v as { requester: string }).requester, "o");
});

// ── E pinNodeLive ───────────────────────────────────────────────────────────
const NOW = Date.parse("2026-12-11T12:00:00Z");
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const off = () => false;
test("[E1] 이 프로세스 연결 있음 → true", () => assert.equal(pinNodeLive({ id: "n", last_seen: null }, NOW, () => true), true));
test("[E2] 연결 없음 · last_seen 10초 전 → true(다른 색 프로세스에 붙어 있을 수 있다)", () => assert.equal(pinNodeLive({ id: "n", last_seen: at(10_000) }, NOW, off), true));
test("[E3] 경계 — 정확히 창 끝 → true", () => assert.equal(pinNodeLive({ id: "n", last_seen: at(PIN_ONLINE_WINDOW_MS) }, NOW, off), true));
test("[E4] 경계 — 창 끝 + 1ms → false", () => assert.equal(pinNodeLive({ id: "n", last_seen: at(PIN_ONLINE_WINDOW_MS + 1) }, NOW, off), false));
test("[E5] 연결 없음 · last_seen 없음 → false", () => assert.equal(pinNodeLive({ id: "n", last_seen: null }, NOW, off), false));
test("[E6] 노드 null → false", () => assert.equal(pinNodeLive(null, NOW, off), false));
