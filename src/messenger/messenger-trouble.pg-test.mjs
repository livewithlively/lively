// 메신저 대화 — 느리고 고장 나는 메신저에서도 답은 하나(#6668). 실제 Postgres 필요(run-tests --pg 가 자동 수집). 준비와 조건은 test-world.mjs.
//    npm run build && ITEMS_DATABASE_URL=... node src/messenger/messenger-trouble.pg-test.mjs
//  이게 틀리면: 슬랙이 잠깐 느리거나 게이트웨이가 다시 뜰 때 답이 사라지거나 둘이 된다.
//  표
//   R1 속도 제한 · 답 없음(하고도 못 들음) · 답 없음(하지 않음) — 답은 하나   R2 보이다 죽은 프로세스를 정비가 잇는다   R3 사건이 두 번 · 늦게 와도 한 번
//   R4 실행 코어의 사건이 receive 의 답보다 먼저 와도 자리를 찾는다   R5 놓친 사건을 정비가 채운다
import { flowTest, J, sleep, until } from "./test-world.mjs";

await flowTest("mt", async ({ chk, slack, rt, engine, port, owner, T1, W1, connectRuntime, sweepMessenger, withTenant, dm, waitReq, quiet, done, ask }) => {
  connectRuntime(rt);
  // ── R 느리고 고장 나는 슬랙 ──
  { const run = async (name, setup, text) => { const { root, id } = await ask(name); await quiet(); setup(); await rt.emit(T1, id, "completed", done(text)); await until(() => slack.texts("C1", root).includes(text) && slack.sessions.get(`C1|${root}`) === "active", 20_000); await quiet(); return slack.texts("C1", root); };
    const [a, b, c] = await Promise.all([run("속도 제한", () => slack.fault("chat.postMessage", "limited", 1), "속도 제한 뒤의 답"), (async () => { await sleep(2500); return run("하고도 못 들음", () => slack.fault("chat.postMessage", "lost", 1), "올라갔지만 못 들은 답"); })(), (async () => { await sleep(6000); return run("하지 않음", () => slack.fault("chat.postMessage", "down", 1), "올라가지 않아 다시 올린 답"); })()]);
    chk("R1 속도 제한(429) — 기다렸다 한 번", J(a) === J(["속도 제한 뒤의 답"]), a); chk("R1 올리고도 답을 못 들었으면 찾아보고 다시 올리지 않는다", J(b) === J(["올라갔지만 못 들은 답"]), b); chk("R1 올라가지 않았으면 다시 올린다", J(c) === J(["올라가지 않아 다시 올린 답"]), c); }
  { const { root, id } = await ask("보이다 죽음"); await rt.emit(T1, id, "text_delta", { offset: 0, text: "절반까지 보였습니다. " }); await until(() => slack.visible("C1", root).length === 1); await quiet();
    //  죽은 프로세스를 흉내 낸다 — 답은 적혔는데 그리는 고리 · 타이머가 사라지고, 자리는 죽은 쪽이 쥐고 있다.
    await owner(`UPDATE org_messenger_run SET lease_until = now() + interval '1 hour', lease_by = 'dead' WHERE run_id = $1 AND tenant_id = $2`, [id, W1]);
    await rt.emit(T1, id, "completed", done("절반까지 보였습니다. 나머지도 보입니다.")); await quiet(); engine.stopMessengerTimersForTest();
    const stuck = slack.texts("C1", root).join(""); await owner(`UPDATE org_messenger_run SET lease_until = now() - interval '1 second' WHERE run_id = $1`, [id]);
    await withTenant(T1, () => sweepMessenger()); await until(() => slack.texts("C1", root).join("").endsWith("나머지도 보입니다.")); await quiet();
    chk("R2 보이다 죽은 답을 정비가 이어서 마저 보인다(겹치지 않게)", !stuck.includes("나머지") && J(slack.texts("C1", root)) === J(["절반까지 보였습니다. 나머지도 보입니다."]), slack.texts("C1", root)); }
  { const { root, id } = await ask("사건이 겹침"); const e = await rt.emit(T1, id, "completed", done("한 번만 보이는 답")); const target = rt.runs.get(`${W1}|${id}`).target;
    await withTenant(T1, async () => { await port.deliver(target, e); await port.deliver(target, { ...e, seq: 9, kind: "failed", payload: { code: "x", message: "늦은 실패", retryable: false } }); await port.deliver(target, { ...e, seq: 10, kind: "text_delta", payload: { offset: 0, text: "늦은 조각" } }); });
    await until(() => slack.texts("C1", root).includes("한 번만 보이는 답")); await quiet(); chk("R3 같은 사건이 또 와도 · 끝난 뒤 늦게 와도 답은 하나", J(slack.texts("C1", root)) === J(["한 번만 보이는 답"]), slack.texts("C1", root)); }
  { const root = slack.newTs(), n = rt.of(T1).length;
    rt.next.push(async (req, k) => { const out = rt.open(req, k); await rt.emit(T1, out.runId, "accepted", { ahead: 0, agent: null, sourceEventId: req.eventId, requester: req.actorRef }); await rt.emit(T1, out.runId, "completed", done("번개 같은 답")); return out; });
    await dm("U0000001", "빨리", { ts: root }); await waitReq(n + 1); await until(() => slack.texts("D0000001", root).includes("번개 같은 답")); await quiet();
    chk("R4 사건이 접수 답보다 먼저 와도 부른 글의 스레드에 답한다", J(slack.texts("D0000001", root)) === J(["번개 같은 답"]), slack.texts("D0000001")); }
  { const { root, id } = await ask("놓친 사건"); await rt.emit(T1, id, "completed", done("정비가 찾아온 답"), { silent: true }); await owner(`UPDATE org_messenger_run SET updated_at = now() - interval '5 minutes' WHERE run_id = $1`, [id]);
    await withTenant(T1, () => sweepMessenger()); await until(() => slack.texts("C1", root).includes("정비가 찾아온 답")); await quiet(); chk("R5 전해지지 않은 사건을 정비가 실행 코어에 물어 채운다", J(slack.texts("C1", root)) === J(["정비가 찾아온 답"])); }
});
