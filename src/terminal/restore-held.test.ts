// 복원이 «그 대화를 쥔 프로세스가 살아 있나» 를 묻는다 (#6163, restore-held.ts) — 값으로 잰다.
//  사양(엣지 표):
//   H1 ★쥔 프로세스가 있다(tmux 가 갈려 판은 안 보이는데 하네스는 살아 있다)  → {pid, box} — 라우트는 새로 띄우지 않는다
//   H2 쥔 프로세스가 없다                                              → null(종전대로 --resume)
//   H3 그 컴퓨터가 못 재는 하네스(셸·grok …) · 대화 id 없음             → null · 묻지도 않는다
//   H4 그 노드가 convProbe 를 모른다(옛 번들)                          → null · 묻지도 않는다
//   H5 물음이 실패(무응답·오류)                                        → null(모르면 막지 않는다 — 복원이 막다른 길이 되지 않게)
//   H6 답의 꼴 — pid 가 숫자가 아니면 없음 · 박스 id 가 꼴이 아니면 버린다
//   H7 묻는 봉투 — 폴더 없이(cwd "") 그 대화 id·하네스·주인으로 묻는다
//   M1 말 — 그 세션 자신(또는 모름)이면 tmux 갈림을 짚고, 다른 세션이면 그 세션을 짚는다 · 둘 다 [강제로 되살리기]를 안내
//   W1 배선 — 노드 복원은 gone 확인 뒤 · 새로 띄우기(relayNodeOp create) 전에 이 판정을 지나고, force 면 묻지 않는다
import { strict as assert } from "node:assert";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { conversationHolderOnNode, heldRestoreMessage } from "./restore-held.js";

const CONV = "082485b4-a51c-459e-bf33-b1f9421029f5";
const BOX = "box-sangmin-yoon-27d1d2bf";
function node(answer: unknown, opts: { supports?: boolean; throws?: boolean } = {}) {
  const calls: Array<{ op: string; args: Record<string, unknown> }> = [];
  return {
    calls,
    supports: () => opts.supports !== false,
    rpc: async (_n: string, op: string, args: Record<string, unknown>) => {
      calls.push({ op, args });
      if (opts.throws) throw new Error("timeout");
      return answer;
    },
  };
}
const ask = (n: ReturnType<typeof node>, o: Partial<{ harness: string; convId: string }> = {}) =>
  conversationHolderOnNode({ nodeId: "laibeulliui-macmini", owner: "sangmin-yoon", harness: o.harness ?? "claude", convId: o.convId ?? CONV, supports: n.supports, rpc: n.rpc });

test("H1 ★쥔 프로세스가 살아 있으면 그 pid·세션을 돌려준다", async () => {
  const n = node({ present: null, running: { pid: 28197, box: BOX } });
  assert.deepEqual(await ask(n), { pid: 28197, box: BOX });
});
test("H2 쥔 프로세스가 없으면 null", async () => {
  assert.equal(await ask(node({ present: true, running: null })), null);
});
test("H3 못 재는 하네스 · 대화 id 없음 → null · 묻지도 않는다", async () => {
  for (const harness of ["shell", "grok", "antigravity"]) {
    const n = node({ running: { pid: 1 } });
    assert.equal(await ask(n, { harness }), null, harness);
    assert.equal(n.calls.length, 0, harness);
  }
  const n = node({ running: { pid: 1 } });
  assert.equal(await ask(n, { convId: "" }), null);
  assert.equal(n.calls.length, 0);
  for (const harness of ["codex", "cursor"]) assert.deepEqual(await ask(node({ running: { pid: 77 } }), { harness }), { pid: 77 }, harness);
});
test("H4 convProbe 를 모르는 노드(옛 번들) → null · 묻지 않는다", async () => {
  const n = node({ running: { pid: 1 } }, { supports: false });
  assert.equal(await ask(n), null);
  assert.equal(n.calls.length, 0);
});
test("H5 물음이 실패하면 null(막지 않는다)", async () => {
  assert.equal(await ask(node(null, { throws: true })), null);
  assert.equal(await ask(node(null)), null);
});
test("H6 답의 꼴 — pid 가 숫자가 아니면 없음 · 박스 id 가 꼴이 아니면 버린다", async () => {
  assert.equal(await ask(node({ running: { pid: "x" } })), null);
  assert.equal(await ask(node({ running: { pid: 0 } })), null);
  assert.deepEqual(await ask(node({ running: { pid: 5, box: "box-../../etc" } })), { pid: 5 });
  assert.deepEqual(await ask(node({ running: { pid: 5, name: "claude" } })), { pid: 5, name: "claude" });
});
test("H7 묻는 봉투 — 폴더 없이 대화 id·하네스·주인으로", async () => {
  const n = node({ running: null });
  await ask(n);
  assert.deepEqual(n.calls, [{ op: "convProbe", args: { user: { userId: "sangmin-yoon" }, harness: "claude", convId: CONV, cwd: "" } }]);
});
test("M1 말 — 그 세션 자신이면 tmux 갈림을 짚고, 다른 세션이면 그 세션을 짚는다", () => {
  const self = heldRestoreMessage(BOX, { pid: 28197, box: BOX });
  assert.match(self, /먼저 끝낸 뒤/); assert.match(self, /같은 대화가 두 곳에서 돕니다/);
  assert.match(self, /프로세스 28197/); assert.match(self, /tmux 서버가 둘로 갈렸을 수/); assert.match(self, /강제로 되살리기/);
  const none = heldRestoreMessage(BOX, { pid: 28197 });
  assert.match(none, /tmux 서버가 둘로 갈렸을 수/);
  const other = heldRestoreMessage(BOX, { pid: 42991, box: "box-sangmin-yoon-dfb89e43" });
  assert.match(other, /다른 세션\(box-sangmin-yoon-dfb89e43\)의 프로세스 42991/); assert.doesNotMatch(other, /갈렸을/); assert.match(other, /강제로 되살리기/);
});
test("W1 배선 — 노드 복원은 gone 확인 뒤 · 새로 띄우기 전에 이 판정을 지나고, force 면 묻지 않는다", () => {
  const routes = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src/terminal/routes.ts"), "utf8");
  const iGone = routes.indexOf("const gone = await nodeRpc<boolean>(nodeId, \"gone\", { id })");
  const iHeld = routes.indexOf("const holder = await conversationHolderOnNode({");
  const iCreate = routes.indexOf("relayNodeOp<SessionInfo>(nodeId, op, { user: relayUser, input: { ...created, invites: [], hostProfile }, invites })");
  assert.ok(iGone > 0 && iHeld > iGone && iCreate > iHeld, JSON.stringify({ iGone, iHeld, iCreate }));
  //  담당을 바꾸는 중인 대화만 예외다(#6933) — 옛 담당의 프로세스가 살아 있으면 강제로도 겹쳐 띄우지 않는다.
  const asks = "if (mappedNodeId && (history.pending || !force)) {";
  const block = routes.slice(routes.lastIndexOf(asks, iHeld), iCreate);
  assert.ok(block.startsWith(asks) && routes.lastIndexOf("const force = req.query.force === \"1\" || req.query.force === \"true\";", iGone) > 0, "force 면 묻지 않는다");
  assert.match(block, /throw new HttpError\(409, heldRestoreMessage\(id, holder\), \{ body: \{ canForce: true, heldBy: holder \} \}\)/);
});
