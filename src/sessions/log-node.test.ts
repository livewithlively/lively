// #6706 — 격리 실행 안의 훅이 이름 없이 올린 기록을 어느 컴퓨터의 것으로 볼 것인가
import { test } from "node:test";
import assert from "node:assert/strict";
import { logNodeOf } from "./log-node.js";

type Look = NonNullable<Parameters<typeof logNodeOf>[1]>;
const HERE = "guest-a", ME = "kim", BOX = "box-1", TALK = "talk";
/** logs는 "이름|대화"로 기록이 있는 자리. row는 요청을 보낸 세션의 행. */
const world = (o: { row?: { owner?: string; node_id?: string | null; claude_session_id?: string | null }; mapped?: string; logs?: string[]; purged?: string[] } = {}) => {
  const asked: string[] = [];
  const look = {
    state: async (id: string) => { asked.push("state"); return id === BOX && o.row ? { owner: ME, node_id: HERE, claude_session_id: TALK, ...o.row } : undefined; },
    mapped: async () => o.mapped ?? null,
    has: async (node: string, id: string) => (o.logs ?? []).includes(`${node}|${id}`),
    purged: async (node: string, id: string) => (o.purged ?? []).includes(`${node}|${id}`),
  } as unknown as Look;
  return { asked, at: (x: { said?: string; guest?: string; id?: string; parent?: string } = {}) => logNodeOf({ said: "", guest: HERE, owner: ME, box: BOX, id: TALK, ...x }, look) };
};

test("다른 이름을 말했거나 격리 실행에서 온 것이 아니면 말한 그대로다", async () => {
  const w = world({ row: {} });
  assert.equal(await w.at({ said: "pc" }), "pc"); assert.equal(await w.at({ guest: undefined }), "");
  assert.deepEqual(w.asked, []);
});
test("그 세션의 대화는 앞서 빈 이름으로 쌓인 기록이 있어도 그 격리 실행의 것이다", async () => {
  assert.equal(await world({ row: {} }).at(), HERE);
  assert.equal(await world({ row: {}, logs: ["|talk"] }).at(), HERE);
  assert.equal(await world({ row: { claude_session_id: null }, mapped: TALK, logs: ["|talk"] }).at(), HERE);
  assert.equal(await world({ row: {} }).at({ id: "sub", parent: TALK }), HERE);
});
test("다른 컴퓨터로 옮겨 간 대화의 늦은 기록은 받지 않는다", async () => {
  for (const node_id of [null, "pc", "guest-b"]) {
    const w = world({ row: { node_id }, logs: ["|talk"] });
    assert.equal(await w.at(), null); assert.equal(await w.at({ id: "sub", parent: TALK }), null);
    assert.equal(await w.at({ said: HERE }), null, "제 이름을 말해도 같다");
  }
});
test("그 세션의 것인지 모르는 대화는 기록이 있는 자리를 따른다", async () => {
  // 서브에이전트의 자리를 물을 때는 부모를 말하지 않는다. 물을 때와 올릴 때가 다르면 기록이 거기서 멈춘다.
  for (const [logs, want] of [[[], HERE], [["|sub"], ""], [[`${HERE}|sub`], HERE], [[`${HERE}|sub`, "|sub"], HERE], [["|talk", "|sub"], ""]] as const) {
    const w = world({ row: {}, logs: [...logs] }); assert.deepEqual([await w.at({ id: "sub" }), await w.at({ id: "sub", parent: TALK })], [want, want], logs.join());
  }
  // 격리 실행 안에서 중앙의 대화를 받아 온다(lively resume).
  assert.equal(await world({ row: {}, logs: ["|other"] }).at({ id: "other" }), "");
  assert.equal(await world({ row: {}, logs: ["|other"] }).at({ id: "other", said: HERE }), HERE);
  assert.equal(await world({ row: {} }).at({ id: "new" }), HERE);
  assert.equal(await world().at(), HERE);
  assert.equal(await world({ row: { owner: "lee", node_id: null }, logs: ["|talk"] }).at(), "");
});
test("완전 삭제한 대화를 새 이름으로 되살리지 않는다", async () => {
  for (const said of ["", HERE]) { const w = world({ row: {}, purged: ["|talk"] }); assert.deepEqual([await w.at({ said }), await w.at({ said, id: "sub", parent: TALK })], [null, null]); }
  assert.equal(await world({ purged: ["|old"] }).at({ id: "old" }), null);
});
