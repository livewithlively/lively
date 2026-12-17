// 세션 고치기 갈 길 · 기록만 바꾸기 관문(#4632) — 이게 틀리면: 다른 컴퓨터에서 뜬 세션 · 쉬는 세션의 이름 바꾸기가 500 으로 조용히 실패하고
//  (앱빌더가 박은 «"회의록" 앱 제작» 이 안 남아 AI 가 지은 「회의록 기획카드」 가 남는다), 실행 중인 세션의 초대가 기록만 바뀌어 다시 켜질 때 되돌아가고,
//  남의 세션 · 이어진 옛 행의 이름이 기록에 적힌다.
import { strict as assert } from "node:assert";
import test from "node:test";
import { cleanEditLabel, sessionEditPath, storedLabelRefusal } from "./session-edit-path.js";

const p = (o: Partial<Parameters<typeof sessionEditPath>[0]> = {}) =>
  sessionEditPath({ nodeId: "", rowNode: "", nodeOnline: false, labelOnly: true, centralGone: null, ...o });

test("R1 되찾은 좌표의 노드가 켜져 있으면 노드로 — 종전 그대로", () => {
  assert.equal(p({ nodeId: "n1", rowNode: "n1", nodeOnline: true }), "node");
  assert.equal(p({ nodeId: "n1", rowNode: "n1", nodeOnline: true, labelOnly: false }), "node");
});
test("R2 기록의 노드가 꺼져 있고 이름만 바꾸면 기록에 적는다", () => {
  assert.equal(p({ nodeId: "n2", rowNode: "n2" }), "stored");
});
test("R3 노드가 꺼져 있어도 초대가 섞였으면 노드로 — 기록만으로 초대를 바꾸지 않는다", () => {
  assert.equal(p({ nodeId: "n2", rowNode: "n2", labelOnly: false }), "node");
});
test("R8 화면이 준 좌표가 기록의 좌표와 다르면(낡은 · 엉뚱한 좌표) 꺼져 있어도 기록으로 새지 않는다 — 노드(종전)", () => {
  assert.equal(p({ nodeId: "n9", rowNode: "n2" }), "node");
  assert.equal(p({ nodeId: "n9", rowNode: "" }), "node");
});
test("R9 켜진 노드가 그 세션이 끝났다고 확답하면(gone=true) 이름만은 기록에 — 노드는 끝난 세션의 주인을 못 읽어 거절한다", () => {
  assert.equal(p({ nodeId: "n1", rowNode: "n1", nodeOnline: true, nodeGone: true }), "stored");
});
test("R10 켜진 노드에서 살아 있거나(false) 못 물었으면(null) 노드로 · 기록의 좌표와 다르면 끝났어도 노드로", () => {
  assert.equal(p({ nodeId: "n1", rowNode: "n1", nodeOnline: true, nodeGone: false }), "node");
  assert.equal(p({ nodeId: "n1", rowNode: "n1", nodeOnline: true, nodeGone: null }), "node");
  assert.equal(p({ nodeId: "n9", rowNode: "n1", nodeOnline: true, nodeGone: true }), "node");
});
test("R11 회수된 노드 세션 초대는 기록의 노드가 종료를 확답했을 때만 기록에 저장한다 (#6444)", () => {
  const invite = { nodeId: "mini", rowNode: "mini", nodeOnline: true, labelOnly: false };
  assert.equal(p({ ...invite, nodeGone: true }), "stored");
  assert.equal(p({ ...invite, nodeGone: false }), "node");
  assert.equal(p({ ...invite, nodeGone: null }), "node");
  assert.equal(p({ ...invite, nodeId: "other", nodeGone: true }), "node");
  assert.equal(p({ ...invite, rowNode: "", nodeGone: true }), "node");
  assert.equal(p({ ...invite, nodeOnline: false, nodeGone: true }), "node");
});
test("R4 좌표가 없고 중앙 tmux 가 확답으로 없으면(쉬는 세션) 이름만은 기록에", () => {
  assert.equal(p({ centralGone: true }), "stored");
});
test("R5 좌표가 없고 중앙에서 살아 있으면 중앙 — 종전 그대로", () => {
  assert.equal(p({ centralGone: false }), "central");
});
test("R6 살아 있는지 모르면(null) 살아 있다고 본다 — 중앙", () => {
  assert.equal(p({ centralGone: null }), "central");
});
test("R7 중앙 세션 초대도 종료 확답이 있어야 기록만 고친다", () => {
  assert.equal(p({ centralGone: true, labelOnly: false }), "stored");
  assert.equal(p({ centralGone: false, labelOnly: false }), "central");
  assert.equal(p({ centralGone: null, labelOnly: false }), "central");
});

const row = (o: Record<string, unknown> = {}) => ({ owner: "wonjoon", invites: [], superseded_by: null, ...o }) as { owner: string; invites: string[]; superseded_by?: string | null };
test("G1 주인 · 이어지지 않은 행 · 이름 있음 = 막지 않는다", () => {
  assert.equal(storedLabelRefusal(row(), "wonjoon", '"회의록" 앱 제작', false), null);
});
test("G2 초대받은 사람은 중단된 세션의 이름을 바꿀 수 있다", () => {
  assert.equal(storedLabelRefusal(row({ invites: ["sangmin"] }), "sangmin", "새 이름", false), null);
});
test("G2b 초대받지 않은 사람은 403", () => {
  assert.equal(storedLabelRefusal(row(), "sangmin", "x", false)?.status, 403);
  assert.equal(storedLabelRefusal(row({ owner: "" }), "", "x", false)?.status, 403, "빈 신원은 빈 주인과 같아도 주인이 아니다");
});
test("G3 기록이 없으면 404 · 못 읽었으면 503(없는 게 아니다)", () => {
  assert.equal(storedLabelRefusal(undefined, "wonjoon", "x", false)?.status, 404);
  assert.equal(storedLabelRefusal(undefined, "wonjoon", "x", true)?.status, 503);
});
test("G4 다른 세션으로 이어진 옛 행은 409", () => {
  assert.equal(storedLabelRefusal(row({ superseded_by: "box-new" }), "wonjoon", "x", false)?.status, 409);
});
test("G5 다듬으니 빈 이름은 400 · 다듬기는 탭 · 줄바꿈 → 공백 · 80자", () => {
  assert.equal(storedLabelRefusal(row(), "wonjoon", cleanEditLabel(" \n\t "), false)?.status, 400);
  assert.equal(cleanEditLabel(' "회의록"\t앱\n제작 '), '"회의록" 앱 제작');
  assert.equal(cleanEditLabel("가".repeat(100)).length, 80);
  assert.equal(cleanEditLabel(undefined), "");
});
