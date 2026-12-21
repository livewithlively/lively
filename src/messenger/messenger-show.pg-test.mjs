// 메신저 대화 — 보이기: 진행 · 답 · 추가 지시 · 선택 · 승인 · 중단 · 고장(#6668). 실제 Postgres 필요(run-tests --pg 가 자동 수집). 준비와 조건은 test-world.mjs.
//    npm run build && ITEMS_DATABASE_URL=... node src/messenger/messenger-show.pg-test.mjs
//  이게 틀리면: 답이 사라지거나 둘이 되고 · 남이 내 승인을 누르고 · 멈추지 않은 일을 멈췄다고 말하고 · 남이 보면 안 되는 답과 질문이 채널에 남는다.
//  표
//   F1 진행 → 답: 스레드에 답 하나 · 처리 중 표시가 풀림 · 표에 사람의 말과 답이 남지 않는다   F2 기능이 없는 슬랙 — 진행 글과 [중단] 단추로 대체
//   F3 추가 지시 — 부르지 않은 답글도 도는 일에   F4 그사이 끝났으면 새 요청으로   F5 불리기 전 스레드의 앞 글 · 남의 답글은 자료로
//   C1 선택 — 맡긴 사람만 · 한 번만 · 남은 누름은 지난 항목   C2 승인 — 본인 DM 으로만 묻고, 대화에는 내용이 없다 · 남의 누름은 거절 · 기한 지난 것은 거절   C3 번호 답
//   S1 중단 — 확인 전에는 «중단하고 있어요» · 두 번 눌러도 하나 · 끝난 뒤에는 «없어요»   S2 멈출 자격이 없으면 일은 계속되고 답이 온다
//   R1 속도 제한 · 답 없음(하고도 못 들음) · 답 없음(하지 않음) — 답은 하나   R2 보이다 죽은 프로세스를 정비가 잇는다   R3 사건이 두 번 · 늦게 와도 한 번
//   R4 실행 코어의 사건이 receive 의 답보다 먼저 와도 자리를 찾는다   R5 놓친 사건을 정비가 채운다
//   V1 좁은 답은 본인에게만   V2 개인 자료가 실린 질문도 본인에게만 · 답은 원래 대화로
import { flowTest, J, sleep, until } from "./test-world.mjs";

await flowTest("ms", async ({ chk, slack, rt, engine, port, owner, T1, W1, U2, BOT, connectRuntime, sweepMessenger, clearSlackMessengerCaches, withTenant, event, mention, reply, dm, press, last, waitReq, quiet, done, ask, choice }) => {
  connectRuntime(rt);
  // ── F 진행과 답 ──
  { const n = rt.of(T1).length, root = slack.newTs(); await mention("U0000001", "회의록 정리", { ts: root }); await waitReq(n + 1);
    const id = [...rt.runs.values()].filter((x) => x.target.conversationKey.endsWith(root)).at(-1).id;
    await until(() => slack.sessions.get(`C1|${root}`) === "processing");
    chk("F1 접수하면 곧바로 처리 중 표시 · 답 글은 아직 없다", slack.sessions.get(`C1|${root}`) === "processing" && slack.visible("C1", root).length === 0);
    const set = slack.calls.find((c) => c.method === "agents.sessions.setStatus" && c.body.thread_ts === root); chk("F1 표시에 제목과 맡긴 사람을 싣는다", set.body.title === "회의록 정리" && set.body.initiator_user_id === "U0000001", set.body);
    await rt.emit(T1, id, "accepted", { ahead: 0, agent: null, sourceEventId: null, requester: last().actorRef });
    await rt.emit(T1, id, "text_delta", { offset: 0, text: "회의록 세 건을 읽었습니다. " }); await until(() => slack.visible("C1", root).length === 1);
    chk("F1 부분 답 — 스레드에 이어 쓰는 글", slack.visible("C1", root)[0]?.streaming === true);
    //  추가 지시 — 부르지 않은 답글
    await reply("U0000001", "금요일 것만", root); await waitReq(n + 2);
    chk("F3 맡긴 사람의 답글은 부르지 않아도 도는 일에 전한다 · 받았다는 표시", last().kind === "followup" && last().targetRunId === id && last().payload.text === "금요일 것만" && slack.reactions.length === 1, last());
    await reply("U0000002", "저는 반대요", root); await quiet(); chk("F5 남의 답글은 요청이 되지 않는다", rt.of(T1).length === n + 2);
    await rt.emit(T1, id, "completed", done("회의록 세 건을 읽었습니다. 금요일 회의는 한 건입니다."));
    await until(() => slack.sessions.get(`C1|${root}`) === "active"); await quiet();
    chk("F1 답 — 글 하나에 전문 · 표시가 풀린다", J(slack.texts("C1", root)) === J(["회의록 세 건을 읽었습니다. 금요일 회의는 한 건입니다."]) && slack.sessions.get(`C1|${root}`) === "active" && !slack.visible("C1", root)[0].streaming, slack.texts("C1", root));
    const kept = J(await owner(`SELECT (SELECT json_agg(r) FROM org_messenger_run r WHERE run_id=$1 AND tenant_id=$2) runs, (SELECT json_agg(i) FROM org_messenger_inbox i WHERE root=$3 OR ts=$3) inbox`, [id, W1, root]));
    chk("F1 끝난 뒤 표에 사람의 말도 답도 남지 않는다", !kept.includes("회의") && !kept.includes("금요일 것만"), kept.slice(0, 400));
    await mention("U0000001", "이어서 요약", { root }); await waitReq(n + 3);
    chk("F5 그사이 남이 쓴 글은 다음 요청에 자료로 실린다(누가 썼는지와 함께)", J(last().payload.context.map((l) => [l.who, l.standing, l.text])) === J([["유두리", "member", "저는 반대요"]]), last().payload);
    rt.runs.get(`${W1}|r${rt.n[W1]}`).open = false;   // 끝났는데 우리는 아직 모른다
    await reply("U0000001", "하나 더", root); await waitReq(n + 5);
    chk("F4 그사이 끝난 일에 보탠 말은 새 요청으로 잇는다", rt.of(T1).at(-2).kind === "followup" && last().kind === "message" && last().payload.text === "하나 더" && last().eventId.endsWith(":new"), last());
  }
  { const root = slack.human("C1", "U0000002", "견적은 300만 원입니다"); slack.human("C1", "U0000004", "저희는 250만 원까지 됩니다", root);
    const n = rt.of(T1).length; await mention("U0000001", "이 견적 정리해 줘", { root }); await waitReq(n + 1);
    chk("F5 불리기 전 스레드의 앞 글 — 쓴 사람의 종류를 붙여 싣는다", J(last().payload.context.map((l) => [l.who, l.standing, l.text])) === J([["유두리", "member", "견적은 300만 원입니다"], ["바깥 손님", "external", "저희는 250만 원까지 됩니다"]]), last().payload.context); }
  { slack.bots[BOT].features = { session: "feature_disabled", stream: "feature_disabled" };
    const n = rt.of(T1).length, root = slack.newTs(); await mention("U0000001", "대체 표시", { ts: root }); await waitReq(n + 1); const id = `r${rt.n[W1]}`;
    await until(() => slack.visible("C1", root).length === 1); const note = slack.visible("C1", root)[0];
    chk("F2 처리 중 표시가 없는 슬랙 — 진행 글과 [중단] 단추", note?.text === "요청을 확인하고 있어요." && slack.buttons(note).length === 1 && slack.buttons(note)[0].text.text === "중단", note);
    await rt.emit(T1, id, "text_delta", { offset: 0, text: "대체 표시로 쓰는 답입니다. " }); await until(() => slack.visible("C1", root).length === 2);
    await press("U0000001", note, slack.buttons(note)[0]); await waitReq(n + 2); chk("F2 우리 [중단] 단추 → 그 실행의 중단 요청", last().kind === "cancel" && last().targetRunId === id, last());
    await rt.emit(T1, id, "completed", done("대체 표시로 쓰는 답입니다. 끝.")); await until(() => J(slack.texts("C1", root)) === J(["대체 표시로 쓰는 답입니다. 끝."])); await quiet();
    chk("F2 끝나면 답 하나만 남고 진행 글 · 단추는 사라진다", J(slack.texts("C1", root)) === J(["대체 표시로 쓰는 답입니다. 끝."]), slack.texts("C1", root));
    const tries = slack.calls.filter((c) => c.method === "agents.sessions.setStatus" && c.body.thread_ts === root).length; chk("F2 없는 기능을 거듭 부르지 않는다", tries === 1, tries);
    slack.bots[BOT].features = {}; clearSlackMessengerCaches(); }

  // ── C 선택과 승인 ──
  { const { root, id, n } = await ask("일정 잡아 줘");
    await rt.emit(T1, id, "choice_required", choice()); await until(() => slack.visible("C1", root).some((m) => slack.buttons(m).length === 2)); await quiet();
    const q = slack.visible("C1", root).find((m) => slack.buttons(m).length === 2), [b1, b2] = slack.buttons(q);
    chk("C1 물음 — 단추와 번호가 함께 · 기다리는 표시", q.text.includes("1. 이번 주") && slack.sessions.get(`C1|${root}`) === "suspended", q);
    chk("C1 단추에는 무엇을 고르는지 싣지 않는다", !J(q.blocks).includes("this") && !J(q.blocks).includes(id));
    await press("U0000002", q, b1); await quiet(); chk("C1 맡기지 않은 사람의 누름 — 실행 코어에 넘기지 않고 본인에게만 알린다", rt.of(T1).length === n && slack.whispers.at(-1)?.user === "U0000002" && slack.whispers.at(-1).text.includes("아니에요"), slack.whispers.at(-1));
    await press("U0000001", q, b2, { ts: "1.1" }); await quiet(); chk("C1 다른 글에 옮겨 붙은 단추는 받지 않는다", rt.of(T1).length === n);
    await press("U0000001", q, { ...b1, value: "A".repeat(32) }); await quiet(); chk("C1 지어낸 단추 값은 지난 항목", rt.of(T1).length === n);
    await Promise.all([press("U0000001", q, b2), press("U0000001", q, b2), press("U0000001", q, b1)]); await waitReq(n + 1); await quiet();
    const got = rt.of(T1).slice(n); chk("C1 여러 번 눌러도 답은 하나", got.length === 1 && got[0].kind === "choice" && got[0].payload.waitId === "w1" && J(got[0].payload.optionIds).length > 2 && got[0].targetRunId === id, got.map((x) => x.payload));
    await rt.emit(T1, id, "progress", { stage: "resuming", text: "" }); await until(() => slack.buttons(slack.msgs.find((m) => m.ts === q.ts)).length === 0);
    chk("C1 답한 물음은 단추를 거두고 답을 적는다", slack.msgs.find((m) => m.ts === q.ts).text.includes("답: **"), slack.msgs.find((m) => m.ts === q.ts).text);
    await press("U0000001", q, b1); await quiet(); chk("C1 답한 뒤의 누름은 넘기지 않는다", rt.of(T1).length === n + 1 && slack.whispers.at(-1).text.includes("이미 답한"));
    await rt.emit(T1, id, "choice_required", choice({ waitId: "w2", question: "몇 시?" })); await until(() => slack.visible("C1", root).some((m) => slack.buttons(m).length === 2)); await quiet();
    await reply("U0000001", "2번", root); await waitReq(n + 2); chk("C3 번호 답", last().kind === "choice" && J(last().payload) === J({ waitId: "w2", optionIds: ["next"] }), last());
    await rt.emit(T1, id, "choice_required", choice({ waitId: "w3", question: "어디서?" })); await until(() => slack.visible("C1", root).some((m) => slack.buttons(m).length === 2)); await quiet();
    const old = slack.visible("C1", root).find((m) => slack.buttons(m).length === 2), ob = slack.buttons(old)[0]; await rt.emit(T1, id, "completed", done("정했습니다.")); await until(() => slack.texts("C1", root).includes("정했습니다.")); await quiet();
    await press("U0000001", old, ob); await quiet(); chk("C1 끝난 실행의 단추는 지난 항목 — 단추도 거둔다", rt.of(T1).length === n + 2 && slack.buttons(slack.msgs.find((m) => m.ts === old.ts)).length === 0, slack.msgs.find((m) => m.ts === old.ts)?.text);
  }
  { const { root, id, n } = await ask("연봉 표 봐 줘");
    const appr = (o = {}) => ({ waitId: "w1", approvalId: "ap1", title: "유두리님의 개인 자료 읽기", reason: "연봉 비교에 필요합니다", resource: "연봉 표 2026", audienceText: "이 채널의 모두", choices: ["once", "deny"], approvers: [U2], answerBy: null, delivery: "private", ...o });
    await rt.emit(T1, id, "approval_required", appr()); await until(() => slack.visible("D0000002").length === 1); await quiet();
    const card = slack.visible("D0000002")[0]; chk("C2 개인 자료 승인은 그 사람의 DM 으로만 — 대화에는 내용이 없다", card.text.includes("연봉 표 2026") && slack.buttons(card).length === 2 && !slack.texts("C1", root).join().includes("연봉 표 2026"), slack.texts("C1", root));
    const [yes, no] = slack.buttons(card);
    await reply("U0000002", "이번만 허용", root); await quiet(); chk("C2 채널에 쓴 말로는 개인 자료를 승인하지 않는다", rt.of(T1).length === n);
    await press("U0000001", card, yes); await quiet(); chk("C2 맡긴 사람이라도 승인할 사람이 아니면 거절", rt.of(T1).length === n);
    rt.next.push(async () => ({ status: "refused", code: "not_allowed", message: "승인 권한이 바뀌었습니다" })); await press("U0000002", card, yes); await waitReq(n + 1); await quiet();
    chk("C2 최종 판정이 거절이면 물음은 열린 채 · 까닭은 그 사람에게만", slack.buttons(slack.msgs.find((m) => m.ts === card.ts)).length === 2 && slack.visible("D0000002").at(-1).text === "승인 권한이 바뀌었습니다", slack.texts("D0000002"));
    await press("U0000002", card, no); await waitReq(n + 2); chk("C2 승인자의 답 — 승인 번호와 고른 값 · 확인된 신원", last().kind === "approval" && J(last().payload) === J({ waitId: "w1", approvalId: "ap1", choice: "deny" }) && last().actorRef.memberId === "u2" && last().actorRef.assurance === "proven" && last().audience.memberId === "u2", last());
    await rt.emit(T1, id, "approval_required", appr({ waitId: "w2", approvalId: "ap2", delivery: "thread", answerBy: new Date(Date.now() + 900).toISOString() })); await until(() => slack.visible("C1", root).some((m) => slack.buttons(m).length === 2)); await quiet();
    const t = slack.visible("C1", root).find((m) => slack.buttons(m).length === 2); chk("C2 스레드에서 묻는 승인은 승인할 사람을 부른다", J(t.blocks).includes("<@U0000002>")); await sleep(950);
    await press("U0000002", t, slack.buttons(t)[0]); await quiet(); chk("C2 기한이 지난 승인은 넘기지 않는다", rt.of(T1).length === n + 2 && slack.whispers.at(-1).text.includes("지난 항목"), slack.whispers.at(-1));
    await withTenant(T1, () => sweepMessenger()); await until(() => slack.buttons(slack.msgs.find((m) => m.ts === t.ts)).length === 0); chk("C2 기한이 지난 물음은 정비가 단추를 거둔다", slack.buttons(slack.msgs.find((m) => m.ts === t.ts)).length === 0);
  }

  // ── S 중단 ──
  const nativeStop = (user, root) => event({ type: "agent_session_stopped", channel: "C1", user, thread_ts: root, event_ts: slack.newTs(), streaming_message_ts: slack.pressStop("C1", root) });
  { const { root, id, n } = await ask("오래 걸리는 일");
    await rt.emit(T1, id, "text_delta", { offset: 0, text: "첫 결과를 적고 있습니다. " }); await until(() => slack.visible("C1", root).length === 1);
    await nativeStop("U0000001", root); await waitReq(n + 1); chk("S1 슬랙의 중단 단추 → 그 실행의 중단 요청", last().kind === "cancel" && last().targetRunId === id && last().actorRef.memberId === "u1", last());
    await until(() => slack.texts("C1", root).includes("중단하고 있어요.")); await sleep(300);
    chk("S1 멈춘 것이 확인되기 전에는 «중단했다» 고 말하지 않는다", !slack.texts("C1", root).some((x) => x.includes("중단했어요")) && slack.texts("C1", root).includes("중단하고 있어요."), slack.texts("C1", root));
    await nativeStop("U0000001", root); await reply("U0000001", "중단", root); await waitReq(n + 3); await quiet();
    await rt.emit(T1, id, "cancelled", { by: "requester", message: "" }); await until(() => slack.texts("C1", root).includes("작업을 중단했어요.") && slack.sessions.get(`C1|${root}`) === "active"); await quiet();
    chk("S1 여러 번 눌러도 «중단했어요» 는 한 번 · 표시가 풀린다", slack.texts("C1", root).filter((x) => x.includes("중단했어요")).length === 1 && !slack.texts("C1", root).includes("중단하고 있어요.") && slack.sessions.get(`C1|${root}`) === "active" && !slack.visible("C1", root).some((m) => m.streaming), slack.texts("C1", root));
    const m = rt.of(T1).length; await nativeStop("U0000001", root); await until(() => slack.whispers.at(-1).text.includes("없어요")); chk("S1 끝난 뒤의 중단은 넘기지 않고 알린다", rt.of(T1).length === m && slack.whispers.at(-1).text === "지금 하고 있는 일이 없어요.", slack.whispers.at(-1)); }
  { const { root, id, n } = await ask("남이 멈추려는 일"); await rt.emit(T1, id, "text_delta", { offset: 0, text: "앞부분을 쓰고 있습니다. " }); await until(() => slack.visible("C1", root).length === 1);
    rt.next.push(async () => ({ status: "refused", code: "not_requester", message: "맡긴 사람만 멈출 수 있습니다" })); await nativeStop("U0000002", root); await waitReq(n + 1); await quiet();
    chk("S2 멈출 자격이 없으면 본인에게만 알린다", slack.whispers.at(-1).user === "U0000002" && slack.whispers.at(-1).text === "맡긴 사람만 멈출 수 있습니다" && !slack.texts("C1", root).some((x) => x.includes("중단")));
    await rt.emit(T1, id, "text_delta", { offset: 14, text: "뒷부분도 이어서 씁니다." }); await rt.emit(T1, id, "completed", done("앞부분을 쓰고 있습니다. 뒷부분도 이어서 씁니다. 끝.")); await until(() => slack.sessions.get(`C1|${root}`) === "active" && slack.texts("C1", root).join("").endsWith("끝.")); await quiet();
    chk("S2 슬랙이 멈춘 글이 있어도 답은 온전히 온다", slack.texts("C1", root).join("") === "앞부분을 쓰고 있습니다. 뒷부분도 이어서 씁니다. 끝.", slack.texts("C1", root)); }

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

  // ── V 좁은 답 ──
  { const { root, id } = await ask("내 자료로 정리"); await rt.emit(T1, id, "text_delta", { offset: 0, text: "개인 메모를 읽었습니다. " }); await until(() => slack.visible("C1", root).length === 1);
    await rt.emit(T1, id, "completed", done("개인 메모를 읽었습니다. 연봉은 비밀입니다.", { scope: "person", placeKey: "member:u1", memberId: "u1", hasExternal: false })); await until(() => slack.texts("C1", root).some((x) => x.includes("본인에게")) && slack.sessions.get(`C1|${root}`) === "active"); await quiet();
    chk("V1 본인만 볼 답 — 채널의 부분 답을 걷고 본인 DM 으로만", slack.texts("C1", root).length === 1 && !slack.texts("C1", root).join().includes("개인 메모") && slack.texts("D0000001").includes("개인 메모를 읽었습니다. 연봉은 비밀입니다."), slack.texts("C1", root)); }

  { const { root, id, n } = await ask("개인 자료를 읽고 되묻는 일"); await rt.emit(T1, id, "choice_required", { ...choice({ question: "연봉 5천만 원 표를 쓸까요?" }), visibleTo: { scope: "person", placeKey: "member:u1", memberId: "u1", hasExternal: false } });
    await until(() => slack.texts("D0000001").some((x) => x.includes("연봉 5천만")) && slack.texts("C1", root).length === 1); await quiet();
    const card = slack.visible("D0000001").find((m) => m.text.includes("연봉 5천만")); chk("V2 개인 자료가 실린 질문은 본인 DM 으로만 — 대화에는 «따로 물었다» 까지", slack.buttons(card).length === 2 && !slack.texts("C1", root).join().includes("연봉") && slack.texts("C1", root)[0].includes("본인에게 따로"), slack.texts("C1", root));
    await press("U0000001", card, slack.buttons(card)[0]); await waitReq(n + 1); chk("V2 DM 에서 누른 답도 그 실행의 원래 대화로 넘긴다", last().kind === "choice" && last().conversationKey === `slack:thread:C1:${root}` && last().audience.scope === "person", last()); await rt.emit(T1, id, "completed", done("끝")); await quiet(); }
});
