import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { itemsPool, withTx } from "../db/client.js";
import { lockAgentChange, requireHandoffReclaim } from "../agent-runtime/session-ledger.js";
import { sendToNode } from "../terminal/deliver-prompt.js";
import { acceptPrompt } from "./session-state.js";
import { enqueuePrompt, retryOutbox } from "./session-outbox.js";

const id = "box-alice-11111111";
const conflict = { status: 409 };
function fixture(t: TestContext) {
  const state = {
    pending: false, ended: false, busy: false, supported: true, agent: "next" as string | null,
    wait: async () => {}, checks: 0, writes: 0, locks: new Set<string>(),
  };
  t.mock.method(itemsPool, "connect", async () => {
    let key: string | undefined;
    return {
      release() { if (key) state.locks.delete(key); },
      async query(sql: string, args: string[] = []) {
        const result = (row?: object) => ({ rows: row ? [row] : [], rowCount: row ? 1 : 0 });
        if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return result();
        if (/pg_try_advisory_xact_lock/.test(sql)) {
          if (state.locks.has(args[0])) return result({ acquired: false });
          state.locks.add(key = args[0]);
          return result({ acquired: true });
        }
        if (/pg_advisory_xact_lock/.test(sql)) {
          if (!/supported/.test(sql)) return result();
          state.locks.add(key = args[0]);
          await state.wait();
          return result({ supported: state.supported });
        }
        if (/FROM session_entry/.test(sql)) return result();
        if (/FROM session_run_segment/.test(sql)) return result(state.busy ? { busy: true } : undefined);
        if (/FROM org_session_assets/.test(sql)) {
          if (/AS "agentKey"/.test(sql)) return result({ memberId: "alice", ended: state.ended, agentKey: state.agent,
            applied: state.pending ? { agentHandoff: { from: "liv" } } : {} });
          state.checks++;
          return result(state.pending ? { pending: true } : undefined);
        }
        if (/org_session_outbox/.test(sql)) state.writes++;
        throw new Error("예상하지 않은 쿼리 " + sql);
      },
    };
  });
  return state;
}

test("담당이 바뀌는 동안 기다린 입력은 새 판에서 대기를 재확인해 중앙·재시도·직접 전송을 모두 막는다", async t => {
  const state = fixture(t);
  const opts = { harnessKey: "claude", createdStamp: "terminal" };
  for (const submit of [
    () => enqueuePrompt(id, "요청"),
    () => retryOutbox(id, 17),
    () => sendToNode("fixture", id, "요청", opts),
    () => sendToNode("fixture", id, "첫 요청", { ...opts, firstPromptTrustOk: true }),
  ]) {
    state.pending = false;
    state.wait = async () => { state.pending = true; };
    await assert.rejects(async () => { await submit(); }, conflict);
    assert.equal(state.locks.size, 0);
  }
  assert.equal(state.writes, 0);
  assert.equal(state.checks, 4);
});

test("노드에 직접 보내는 동안 같은 세션의 담당 변경과 보관을 거절하며 다른 세션은 독립적이다", async t => {
  const state = fixture(t);
  const canChange = (session: string) => withTx(db => lockAgentChange(db, session, "alice"));
  await acceptPrompt(id, async () => {
    assert.equal(await canChange(id), false);
    assert.equal(await canChange("box-alice-22222222"), true);
    await assert.rejects(requireHandoffReclaim(id, "alice", "next"), conflict);
  });
  assert.equal(await canChange(id), true);
  assert.equal(state.locks.size, 0);
  state.supported = false;
  assert.equal(await acceptPrompt(id, async () => "이전 실행기"), "이전 실행기");
  assert.equal(state.checks, 1);
});

test("담당 전환에 따른 보관은 현재 소유자·담당·미완료 인계가 모두 맞고 처리할 요청이 없을 때만 된다", async t => {
  const state = fixture(t);
  const archive = (agent: unknown, owner = "alice") => requireHandoffReclaim(id, owner, agent);
  await assert.rejects(archive("next"), conflict);
  state.pending = true;
  for (const agent of ["", "old", undefined, ["next"]]) await assert.rejects(archive(agent), conflict);
  await assert.rejects(archive("next", "bob"), conflict);
  state.busy = true;
  await assert.rejects(archive("next"), { status: 409, body: { code: "agent_busy" } });
  state.busy = false;
  await archive("next");
  state.agent = null;
  await archive("");
  state.ended = true;
  await assert.rejects(archive(""), conflict);
});

test("담당을 바꾸지 않고 설정만 적용하는 재개는 본인의 살아 있는 대화에 처리할 요청이 없을 때만 된다", async t => {
  const state = fixture(t);
  const restart = (owner = "alice") => requireHandoffReclaim(id, owner, undefined, true);
  await restart();
  await assert.rejects(restart("bob"), conflict);
  state.busy = true;
  await assert.rejects(restart(), { status: 409, body: { code: "agent_busy" } });
  state.busy = false;
  state.ended = true;
  await assert.rejects(restart(), conflict);
});

test("답하지 않는 컴퓨터로 말이 몰려도 그 컴퓨터는 연결을 둘까지만 쥐고 다른 컴퓨터로 가는 말은 막히지 않는다", async t => {
  const state = fixture(t);
  const held = new Set<() => void>();
  let most = 0;
  state.wait = () => new Promise<void>(end => {
    const answer = () => { held.delete(answer); end(); };
    held.add(answer);
    most = Math.max(most, held.size);
  });
  const settle = () => new Promise(end => setTimeout(end, 20));
  let n = 0;
  const send = (node: string) => sendToNode(node, "box-alice-" + String(++n).padStart(8, "0"), "요청", { harnessKey: "claude", createdStamp: "terminal" })
    .then(() => "보냄", (e: Error) => e.message);
  const sent = Array.from({ length: 5 }, () => send("stuck"));
  await settle();
  assert.equal(held.size, 2, "한 컴퓨터가 둘보다 많이 쥔다");
  const first = [...held];
  sent.push(send("well"));
  await settle();
  assert.equal(held.size, 3, "다른 컴퓨터로 가는 말이 멈춘 컴퓨터를 기다린다");
  [...held].find(answer => !first.includes(answer))!();
  assert.equal(await sent[5], "node-offline", "연결된 노드가 없는 시험이라 보내기는 실패로 끝난다");
  for (let i = 0; i < 6; i++) sent.push(send("n" + i), send("n" + i));
  await settle();
  assert.equal(held.size, 8, "모두 합친 상한");
  for (let i = 0; i < 40 && held.size; i++) { [...held].forEach(answer => answer()); await settle(); }
  assert.deepEqual(new Set(await Promise.all(sent)), new Set(["node-offline"]), "차례를 기다린 말도 모두 나아간다");
  assert.equal(most, 8);
  assert.equal(state.locks.size, 0);
});
