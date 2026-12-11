// 기록만 남은 대화를 원래 컴퓨터에서 이어 열기 — 판정 (#6089). 사양 spec.md 엣지 표 A(S1~S8) · B(D1~D15) · C(M1~M8).
//
// 이 표가 지키는 것: [이어서 대화하기]가 **그 대화가 있던 자리**에서 그 대화를 잇거나, 못 하면 이유를 말하고 멈춘다.
//  종전엔 원본이 노드면 중앙에 대화 없는 새 세션을 말없이 만들었다(상민님 신고 2026-12-11 — 원본은 그때 맥미니 터미널에서 돌고 있었다).
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { archivedResumeStart, archivedResumeDecide, pickProbeTargets, type NodeFacts, type ProbeAnswer } from "./archived-resume.js";

const ok: ProbeAnswer = { present: true, running: null, coord: { rootKey: "shared", subpath: "project/5954" }, dirExists: true };
const node = (o: Partial<NodeFacts> = {}): NodeFacts => ({
  id: "macmini", name: "맥미니", known: true, open: true, self: false, online: true, probeable: true, probe: ok, ...o,
});
const decide = (nodes: NodeFacts[], o: Partial<{ scope: "origin" | "mine"; harness: string; canNewSession: boolean }> = {}) =>
  archivedResumeDecide({ scope: o.scope ?? "origin", harness: o.harness ?? "claude", convId: "69def989-8dcb-44f6-9679-862edf214ad6",
    cwd: "/Users/lively/workspace/project/5954", canNewSession: o.canNewSession ?? true, nodes });
const refusal = (p: ReturnType<typeof decide>, status: number, what: string) => {
  assert.equal(p.kind, "refuse", `${what} — 열면 안 된다`);
  if (p.kind === "refuse") assert.equal(p.status, status, `${what} — 상태 코드`);
  return p;
};

// ── 표 A — 노드에 묻기 전 ──────────────────────────────────────────────────────
const start = (o: Partial<Parameters<typeof archivedResumeStart>[0]> = {}) =>
  archivedResumeStart({ nodeId: "", cwd: "/work/shared/project/1", underShared: true, newSession: false, canNewSession: true, ...o });

test("S1 · S2 · S8 — 대화 없는 새 세션은 명시로 청했을 때만, 프로젝트 폴더가 있어야", () => {
  assert.deepEqual(start({ newSession: true }), { kind: "newSession" }, "S1");
  const s2 = start({ newSession: true, canNewSession: false });
  assert.equal(s2.kind, "refuse", "S2 폴더가 없으면 만들 자리가 없다");
  if (s2.kind === "refuse") assert.equal(s2.canNewSession, false, "S2 화면에 새 세션 단추를 다시 내밀지 않는다");
  assert.deepEqual(start({ newSession: true, nodeId: "", underShared: true }), { kind: "newSession" }, "S8 명시가 이긴다");
});

test("S3 — 중앙 기록 · 공유 루트 아래면 종전 그대로 중앙에서 잇는다", () => {
  assert.deepEqual(start(), { kind: "central" });
});

test("S4 · S5 — 중앙 기록인데 공유 루트 밖이면 내 노드들에, 노드 기록이면 그 노드에 묻는다", () => {
  assert.deepEqual(start({ cwd: "/Users/lively/workspace/project/5954", underShared: false }), { kind: "probe", scope: "mine" }, "S4");
  //  S5 — 노드 기록은 폴더 글자가 중앙 공유 루트와 겹쳐 보여도 중앙에서 열지 않는다(그 대화 파일은 그 노드에 있다)
  assert.deepEqual(start({ nodeId: "macmini", underShared: true }), { kind: "probe", scope: "origin" }, "S5");
  assert.deepEqual(start({ nodeId: "macmini", underShared: false, cwd: "/Users/x/p" }), { kind: "probe", scope: "origin" }, "S5'");
});

test("S6 · S7 — 대화를 연 폴더가 기록에 없으면 어디서도 열지 않는다", () => {
  const s6 = start({ nodeId: "macmini", cwd: null, underShared: false });
  assert.equal(s6.kind, "refuse", "S6");
  if (s6.kind === "refuse") assert.equal(s6.canNewSession, true, "S6 새 세션은 고를 수 있다");
  assert.equal(start({ cwd: null, underShared: true }).kind, "refuse", "S7 «공유 루트 아래» 가 참이어도 폴더가 없으면 중앙에서도 안 연다");
});

// ── 표 B — 기록이 적힌 그 노드(origin) ─────────────────────────────────────────
test("D13 — 다 갖췄으면 그 노드의 원래 폴더 좌표로 연다", () => {
  assert.deepEqual(decide([node()]), { kind: "node", nodeId: "macmini", nodeName: "맥미니", coord: { rootKey: "shared", subpath: "project/5954" } });
});

test("D1 · D2 · D3 — 등록 안 됨 · 게이트웨이 자신 · 남의 컴퓨터면 열지 않는다", () => {
  //  D1' — 409 다. 404 는 라우트 앞단의 «세션 기록이 없습니다» 와 겹쳐 화면이 둘을 못 가른다.
  refusal(decide([node({ known: false })]), 409, "D1 등록 안 됨");
  refusal(decide([]), 409, "D1' 사실이 비었음");
  refusal(decide([node({ self: true })]), 409, "D2 게이트웨이 자신");
  refusal(decide([node({ open: false })]), 403, "D3 본인 것도 공유도 아님");
});

test("D4 — 꺼져 있으면 열지 않고 그 컴퓨터를 알려 준다", () => {
  const r = refusal(decide([node({ online: false, probeable: false, probe: undefined })]), 409, "D4");
  assert.deepEqual(r.node, { id: "macmini", name: "맥미니" }, "D4 어느 컴퓨터인지 싣는다(화면이 이름을 말한다)");
  assert.equal(r.canNewSession, true, "D4 새 세션은 고를 수 있다");
});

test("D5 · D6 · D7 · D14 — claude 아님 · 옛 판 · 물었는데 실패 · 답이 비었음", () => {
  refusal(decide([node()], { harness: "codex" }), 409, "D5 claude 아님");
  refusal(decide([node({ probeable: false, probe: undefined })]), 409, "D6 옛 판");
  refusal(decide([node({ probe: { error: "응답 시간이 지났습니다" } })]), 502, "D7 실패");
  refusal(decide([node({ probe: undefined })]), 502, "D14 답이 비었음");
});

test("D8 — 지금 그 대화를 쥔 프로세스가 있으면 파일·폴더·좌표가 다 있어도 열지 않는다(같은 대화를 두 곳에서 잇지 않는다)", () => {
  const r = refusal(decide([node({ probe: { ...ok, running: { pid: 32996 } } })]), 409, "D8");
  assert.match(r.message, /32996/, "D8 어느 프로세스인지 말한다");
});

test("D9 · D10 · D11 · D12 — 파일 없음 · 파일 존재 모름 · 폴더 없음 · 좌표 없음", () => {
  refusal(decide([node({ probe: { ...ok, present: false } })]), 409, "D9 파일 없음");
  refusal(decide([node({ probe: { ...ok, present: null } })]), 409, "D10 모르면 «있다» 로 치지 않는다");
  refusal(decide([node({ probe: { ...ok, dirExists: false } })]), 409, "D11 폴더 없음");
  const r = refusal(decide([node({ probe: { ...ok, coord: null } })]), 409, "D12 라이블리 루트 밖");
  assert.match(r.message, /claude --resume 69def989-8dcb-44f6-9679-862edf214ad6/, "D12 그 컴퓨터에서 직접 잇는 명령을 알려 준다");
});

test("D15 — 새 세션을 둘 자리가 없으면 모든 거절이 새 세션 단추를 내밀지 않는다", () => {
  const cases: NodeFacts[][] = [[], [node({ known: false })], [node({ online: false, probe: undefined })], [node({ probeable: false, probe: undefined })],
    [node({ probe: { error: "x" } })], [node({ probe: { ...ok, running: { pid: 1 } } })], [node({ probe: { ...ok, present: false } })]];
  for (const nodes of cases) {
    const p = decide(nodes, { canNewSession: false });
    assert.equal(p.kind, "refuse");
    if (p.kind === "refuse") assert.equal(p.canNewSession, false, JSON.stringify(nodes.map((n) => n.probe)));
  }
});

// ── 표 C — 기록에 컴퓨터가 없다(mine) ─────────────────────────────────────────
const mine = (nodes: NodeFacts[], o: Partial<{ harness: string }> = {}) => decide(nodes, { scope: "mine", ...o });

test("M3 · M7 — 그 대화 파일을 가진 한 곳을 고른다(다른 노드가 실패해도)", () => {
  const air = node({ id: "air", name: "에어", probe: { ...ok, present: false } });
  assert.equal((mine([air, node()]) as { nodeId?: string }).nodeId, "macmini", "M3");
  const broken = node({ id: "air", name: "에어", probe: { error: "연결이 끊겼습니다" } });
  assert.equal((mine([broken, node()]) as { nodeId?: string }).nodeId, "macmini", "M7");
});

test("M1 · M2 — 물을 노드가 없거나, 아무 데도 없으면 열지 않는다", () => {
  refusal(mine([node({ online: false, probeable: false, probe: undefined }), node({ id: "x", open: false, probe: undefined }),
    node({ id: "y", probeable: false, probe: undefined }), node({ id: "z", self: true, probe: undefined })]), 409, "M1");
  refusal(mine([]), 409, "M1' 노드가 하나도 없음");
  refusal(mine([node({ probe: { ...ok, present: false } }), node({ id: "air", probe: { ...ok, present: null } })]), 409, "M2");
});

test("M4 — 두 곳에 있으면 추측하지 않는다", () => {
  const r = refusal(mine([node(), node({ id: "air", name: "에어" })]), 409, "M4");
  assert.match(r.message, /맥미니/); assert.match(r.message, /에어/);
});

test("M5 · M6 — 한 곳에 있는데 열려 있거나, claude 가 아니면 열지 않는다", () => {
  refusal(mine([node({ probe: { ...ok, running: { pid: 7 } } })]), 409, "M5");
  refusal(mine([node()], { harness: "cursor" }), 409, "M6");
});

test("M9 — 켜져 있는 내 컴퓨터가 이전 판뿐이면 «내 컴퓨터가 없다» 가 아니라 다시 시작하라고 말한다", () => {
  const r = refusal(mine([node({ probeable: false, probe: undefined })]), 409, "M9");
  assert.match(r.message, /맥미니/, "어느 컴퓨터인지 말한다");
  assert.match(r.message, /다시 시작/, "할 일을 말한다");
  assert.doesNotMatch(r.message, /켜져 있는 내 컴퓨터도 없어/, "거짓 «없다» 를 말하지 않는다");
});

// ── 표 T — 기록에 컴퓨터가 없을 때 물을 노드 고르기(격리 리뷰 지적: 상한을 먼저 걸면 내 컴퓨터를 안 묻는다) ─────
const facts = (id: string, o: Partial<NodeFacts & { own: boolean }> = {}): NodeFacts & { own: boolean } => ({ ...node({ id, name: id, probe: undefined }), own: false, ...o });

test("T1 — 남의 노드가 앞을 다 채워도 거르고 나서 상한을 건다 — 맨 뒤의 내 노드를 묻는다", () => {
  const others = Array.from({ length: 10 }, (_, i) => facts(`other-${i}`, { open: false }));
  assert.deepEqual(pickProbeTargets([...others, facts("macmini", { own: true })], 8), ["macmini"]);
});

test("T2 · T3 — 내 노드가 먼저 · 물을 수 있는 노드가 상한보다 많으면 상한까지만", () => {
  const list = [facts("shared-1"), facts("shared-2"), facts("mine-1", { own: true }), facts("shared-3"), facts("mine-2", { own: true })];
  assert.deepEqual(pickProbeTargets(list, 3), ["mine-1", "mine-2", "shared-1"], "T2·T3 내 것 둘(원래 순서) 다음에 공유 하나");
  assert.equal(pickProbeTargets(list, 10).length, 5, "상한이 넉넉하면 전부");
});

test("T4 · T5 — 꺼짐 · 자신 · 이전 판 · 등록 안 됨 · 남의 것은 고르지 않는다 · 상한 0 이면 아무것도", () => {
  const bad = [facts("off", { online: false }), facts("self", { self: true }), facts("old", { probeable: false }),
    facts("gone", { known: false }), facts("theirs", { open: false })];
  assert.deepEqual(pickProbeTargets(bad, 8), [], "T4");
  assert.deepEqual(pickProbeTargets([facts("macmini", { own: true })], 0), [], "T5");
});

test("M8 — 남의 노드(열 수 없는 노드)의 «있다» 는 고르지 않는다", () => {
  refusal(mine([node({ open: false })]), 409, "M8 열 수 없는 노드뿐");
  assert.equal((mine([node({ id: "other", open: false }), node()]) as { nodeId?: string }).nodeId, "macmini", "M8' 열 수 있는 쪽만 본다");
});

// ── 배선 — 라우트가 이 판정을 실제로 쓰고, 대화 없는 새 세션을 말없이 만들지 않는다 ───────────
test("배선 — /resume 은 판정을 거치고, 대화 없는 새 세션은 newSession 갈래에서만 만든다", () => {
  const src = fs.readFileSync(new URL("./session-log-routes.js", import.meta.url).pathname.replace("/dist/", "/src/").replace(/\.js$/, ".ts"), "utf8");
  const at = src.indexOf('app.post("/api/ui/v6/sessions/:id/resume"');
  assert.ok(at > 0, "라우트를 찾는다");
  const route = src.slice(at, src.indexOf("app.get(\"/api/ui/v6/sessions/:id/footprint\"", at));
  assert.match(route, /archivedResumeStart\(/, "묻기 전 판정을 거친다");
  assert.match(route, /archivedResumeDecide\(/, "물은 뒤 판정을 거친다");
  const fallbackAt = route.indexOf("새 세션(원본 기반)");
  const guardAt = route.lastIndexOf('start.kind === "newSession"', fallbackAt);
  assert.ok(fallbackAt > 0 && guardAt > 0 && fallbackAt - guardAt < 400, "«새 세션(원본 기반)» 은 newSession 갈래 안에서만 만든다");
  assert.match(route, /launchSession\([\s\S]*resume: sessionId[\s\S]*nodeId: plan\.nodeId/, "그 노드에 그 대화를 --resume 으로 띄운다");
  //  W1 — 격리 리뷰 반영: 물을 노드는 pickProbeTargets 로 거른 뒤에 고르고(상한을 먼저 걸지 않는다), 대화마다 한 줄로 세운다.
  assert.match(route, /pickProbeTargets\(base, RESUME_PROBE_MAX_NODES\)/, "W1 거르고 나서 상한");
  assert.doesNotMatch(route, /liveNodes\(\)[^\n]*\.slice\(/, "W1 켜진 노드 목록을 거르기 전에 자르지 않는다");
  assert.match(route, /resumeSerial\.run\(key,/, "W1 같은 대화의 이어 열기는 한 줄로 선다");
  assert.match(route, /catch \(e\) \{[\s\S]{0,600}canNewSession, node: \{ id: plan\.nodeId/, "W1 띄우기 실패에도 새 세션 선택지를 싣는다");
});
