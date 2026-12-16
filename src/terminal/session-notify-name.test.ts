import { test } from "node:test";
import assert from "node:assert/strict";
import { bannerFor, streamEvent } from "../../kit/client-core/notify.mjs";
import { pushAlertOf } from "../../kit/client-core/push.mjs";
import { phaseNotifyName } from "./session-notify-name.js";

const id = "box-owner-0123abcd", owner = "owner", nodeId = "mac";
const info = { label: id, nodeId, title: "작업 중" };
const current = { id, owner, label: id, title: "한도 집행 확인 | 6049", node: { id: nodeId } };
const unused = (): never => assert.fail("불필요한 조회");
const read = { nodeSessionsFor: unused, hostOwnedCentralSessions: unused, tmux: unused };

test("기기 세션 완료 시 화면의 최신 작업 제목을 배너와 푸시에 쓰고 이동 주소는 유지한다", async () => {
  const name = await phaseNotifyName(id, owner, info, { ...read, nodeSessionsFor: () => [current] });
  const event = streamEvent({ type: "session", id, name, prev: "busy", phase: "idle" }, null);
  assert.ok(event);
  assert.equal(bannerFor(event, "darwin").body, current.title);
  const push = pushAlertOf(event);
  assert.equal(push?.apple.body, current.title);
  assert.equal(push?.target, "#/s/" + id);
});

test("직접 지은 이름과 중앙에 저장된 이름은 작업 제목에 우선한다", async () => {
  assert.equal(await phaseNotifyName(id, owner, { ...info, label: "갑" }, read), "갑");
  assert.equal(await phaseNotifyName(id, owner, { ...info, savedLabel: "저장한 이름" }, read), "저장한 이름");
});

test("같은 주인과 기기의 세션을 못 찾으면 보고 때의 제목만 쓴다", async () => {
  const rows = [{ ...current, owner: "other" }, { ...current, node: { id: "other" } }, { ...current, id: "other" }];
  const source = { ...read, nodeSessionsFor: () => rows };
  assert.equal(await phaseNotifyName(id, owner, info, source), info.title);
  const name = await phaseNotifyName(id, owner, { label: id, nodeId }, source);
  const event = streamEvent({ type: "session", id, name, prev: "busy", phase: "waiting" }, null);
  assert.equal(event?.name, "이름 없는 세션");
});

test("중앙은 호스트의 제목을 쓰고, 호스트가 없을 때만 터미널을 한 번 읽는다", async () => {
  const central = { label: null };
  assert.equal(await phaseNotifyName(id, owner, central, { ...read, hostOwnedCentralSessions: () => [current] }), current.title);
  const local = { ...read, hostOwnedCentralSessions: () => null };
  let calls = 0;
  const name = await phaseNotifyName(id, owner, central, { ...local, tmux: async args => {
    calls++;
    assert.ok(args.includes(id));
    return id + "\tcodex\t✳ 작업 제목\n";
  } });
  assert.equal(calls, 1);
  assert.equal(name, "작업 제목");
  assert.equal(await phaseNotifyName(id, owner, central, { ...local, tmux: async () => { throw Error("종료"); } }), "");
});
