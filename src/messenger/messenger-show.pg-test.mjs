// 메신저 대화 — 보이기: 진행 · 답 · 추가 지시 · 선택 · 승인 · 중단 · 좁은 답(#6668). 실제 Postgres 필요(run-tests --pg 가 자동 수집). 준비와 조건은 test-world.mjs.
//    npm run build && ITEMS_DATABASE_URL=... node src/messenger/messenger-show.pg-test.mjs
//  이게 틀리면: 답이 사라지거나 둘이 되고 · 남이 내 승인을 누르고 · 멈추지 않은 일을 멈췄다고 말하고 · 남이 보면 안 되는 답과 질문이 채널에 남는다.
//  표
//   F1 진행 → 답: 스레드에 답 하나 · 처리 중 표시가 풀림 · 표에 사람의 말과 답이 남지 않는다   F2 기능이 없는 슬랙 — 진행 글과 [중단] 단추로 대체
//   F3 추가 지시 — 부르지 않은 답글도 도는 일에   F4 그사이 끝났으면 새 요청으로   F5 불리기 전 스레드의 앞 글 · 남의 답글은 자료로
//   C1 선택 — 맡긴 사람만 · 한 번만 · 남은 누름은 지난 항목   C2 승인 — 본인 DM 으로만 묻고, 대화에는 내용이 없다 · 남의 누름은 거절 · 기한 지난 것은 거절   C3 번호 답
//   C4 승인할 사람이 부탁한 본인 — 어디를 볼지 말하고, 카드에는 부탁한 글로 가는 줄   B1 굵은 글씨 뒤에 조사가 붙은 답
//   C5 본인 확인 카드(지우기) — 제 단추 글자 · 이름은 글자 그대로 · 단추로만 받는다
//   A1 답이 여럿이면(도는 중에 말을 보탰다) 답마다 글이 따로 — 조각으로 오든 한꺼번에 오든
//   S3 글로 멈추거나 말을 보탠 뒤의 끝 글은 그 글 아래에   S1 중단 — 확인 전에는 «중단하고 있어요» · 두 번 눌러도 하나 · 끝난 뒤에는 «없어요»   S2 멈출 자격이 없으면 일은 계속되고 답이 온다
//   V1 좁은 답은 본인에게만   V2 개인 자료가 실린 질문도 본인에게만 · 답은 원래 대화로
import { flowTest, J, sleep, until } from "./test-world.mjs";

await flowTest("ms", async ({ chk, slack, rt, owner, T1, W1, U1, U2, BOT, connectRuntime, sweepMessenger, clearSlackMessengerCaches, withTenant, event, mention, reply, dm, press, last, waitReq, quiet, done, ask, choice }) => {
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
    const token = (await owner("SELECT token FROM org_messenger_prompt WHERE tenant_id=$1 AND run_id=$2 AND wait_id=$3", [W1, id, "w1"]))[0]?.token;
    const opaque = typeof token === "string" && /^[A-Za-z0-9_-]{20,64}$/.test(token);
    // 무작위 값에는 짧은 실행·선택지 ID가 우연히 섞일 수 있다. 두 단추가 저장된 값을 쓰는지 확인하고 그 값만 검사에서 뺀다.
    const publicBlocks = J(q.blocks, (key, value) => key === "value" && opaque && value === token ? "" : value);
    chk("C1 단추에는 무엇을 고르는지 싣지 않는다", opaque && b1.value === token && b2.value === token
      && J([b1.action_id, b2.action_id]) === J(["lvm:pick:0", "lvm:pick:1"])
      && ["this", "next", id].every((key) => !publicBlocks.includes(key)));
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

  { const { root, id } = await ask("프로젝트 봐 줘");
    const appr = (o = {}) => ({ waitId: "w1", approvalId: "ap1", title: "프로젝트 «개편»을 읽으려고 합니다", reason: "태스크 수를 세려면 필요합니다", resource: "project:77", audienceText: "이 채널의 모두", choices: ["once", "deny"], approvers: [U1], answerBy: null, delivery: "private", ...o });
    await rt.emit(T1, id, "approval_required", appr()); await until(() => slack.visible("D0000001").some((m) => m.text.includes("«개편»")) && slack.texts("C1", root).length === 1); await quiet();
    const card = slack.visible("D0000001").find((m) => m.text.includes("«개편»"));
    chk("C4 부탁한 본인이 승인할 일이면 «담당자» 가 아니라 1:1 을 보라고 말한다", slack.texts("C1", root)[0].includes("1:1 대화로") && !slack.texts("C1", root)[0].includes("담당자") && !slack.texts("C1", root)[0].includes("개편"), slack.texts("C1", root));
    chk("C4 카드 — 대상은 사람이 읽는 말 · 부탁한 글로 가는 줄", card.text.includes("**대상**: 프로젝트 #77") && card.text.includes(`**부탁한 글**: [열기](https://t.slack.com/archives/C1/p${root.replace(".", "")})`), card.text);
    await rt.emit(T1, id, "completed", done("다섯 개입니다.")); await until(() => slack.texts("C1", root).includes("다섯 개입니다.")); await quiet();
    slack.bots[BOT].features = { link: "message_not_found" }; const b = await ask("하나 더 봐 줘"); await rt.emit(T1, b.id, "approval_required", appr({ title: "프로젝트 «둘째»를 읽으려고 합니다", resource: "*" })); await until(() => slack.visible("D0000001").some((m) => m.text.includes("«둘째»"))); await quiet();
    const c2 = slack.visible("D0000001").find((m) => m.text.includes("«둘째»")); chk("C4 주소를 못 얻어도 카드는 간다 · 가릴 것 없는 대상은 줄을 두지 않는다", slack.buttons(c2).length === 2 && !c2.text.includes("부탁한 글") && !c2.text.includes("**대상**"), c2.text);
    slack.bots[BOT].features = {}; await rt.emit(T1, b.id, "completed", done("끝")); await quiet(); }

  { const root = slack.newTs(), n = rt.of(T1).length; await dm("U0000001", "분기 회고 지워 줘", { ts: root }); await waitReq(n + 1); const id = `r${rt.n[W1]}`, at = () => slack.visible("D0000001", root);
    await rt.emit(T1, id, "approval_required", { waitId: "w1", approvalId: "ap-del", title: "지식 «분기*회고* _초안_»를 지울까요?", reason: "", resource: "*", audienceText: "", choices: ["once", "deny"], approvers: [U1], answerBy: null, delivery: "thread", labels: { once: "지우기", deny: "취소" }, detail: "휴지통에서 되살릴 수 있어요.", confirm: true });
    await until(() => at().some((m) => slack.buttons(m).length === 2)); await quiet(); const card = at().find((m) => slack.buttons(m).length === 2), b = slack.buttons(card);
    chk("C5 확인 카드 — 이름은 글자 그대로 · 제목 아래 한 줄 · 빈 칸은 줄이 없다 · 지우기가 빨강", card.text === "**지식 «분기\\*회고\\* \\_초안\\_»를 지울까요?\u2060**\n\n휴지통에서 되살릴 수 있어요." && J(b.map((x) => [x.text.text, x.style])) === J([["지우기", "danger"], ["취소", null]]), [card.text, b.map((x) => [x.text.text, x.style])]);
    const before = slack.calls.length; await dm("U0000001", "지우기", { root }); await quiet(); await sleep(100); const told = J(slack.calls.slice(before)).includes("카드의 단추를 눌러 주세요");
    chk("C5 «지우기» 라고 쓴 글은 허락이 아니다 — 단추를 누르라고 말한다", rt.of(T1).length === n + 1 && told, [rt.of(T1).length, n + 1, told]);
    await press("U0000001", card, b[0]); await waitReq(n + 2); chk("C5 단추를 누르면 허락이 간다", last().kind === "approval" && J(last().payload) === J({ waitId: "w1", approvalId: "ap-del", choice: "once" }), last());
    await until(() => at().some((m) => m.text.includes("답: **지우기**"))); await rt.emit(T1, id, "completed", done("지웠어요.", { scope: "person", placeKey: "member:u1", memberId: "u1", hasExternal: false })); await until(() => slack.texts("D0000001", root).includes("지웠어요.")); await quiet(); }

  // ── B 굵은 글씨 ──
  { const { root, id } = await ask("누구세요"); const text = "저는 기본 에이전트 **리브(Liv)**이고, 정확도는 **30%**로 봅니다. 파일은 **`a.ts`**를 고칩니다.";
    const cut = text.indexOf("(Liv)*") + 6;   // 닫는 별표 둘 사이에서 끊긴 조각
    await rt.emit(T1, id, "text_delta", { offset: 0, text: text.slice(0, cut) }); await until(() => slack.visible("C1", root).length === 1); await sleep(20);
    chk("B1 별표 가운데서 끊긴 조각은 별표를 빼고 보인다", slack.texts("C1", root)[0] === "저는 기본 에이전트 **리브(Liv)", slack.texts("C1", root));
    await rt.emit(T1, id, "text_delta", { offset: cut, text: text.slice(cut, 40) }); await until(() => slack.texts("C1", root)[0].includes("이고, 정확도")); chk("B1 그 뒤의 조각도 이어서 보인다 — 화면이 멈추지 않는다", slack.texts("C1", root)[0].startsWith("저는 기본 에이전트 **리브(Liv)\u2060**이고, 정확도"), slack.texts("C1", root));
    await rt.emit(T1, id, "completed", done(text)); await until(() => slack.sessions.get(`C1|${root}`) === "active"); await quiet();
    const m = slack.visible("C1", root), edits = slack.calls.filter((c) => c.method === "chat.update" && c.body.ts === m[0].ts).length;
    chk("B1 닫는 별표 앞의 문장 부호 뒤에 보이지 않는 글자를 끼운다 — 이어 쓰던 글을 고쳐 쓰지 않고", m.length === 1 && m[0].text === text.replace("(Liv)**", "(Liv)\u2060**").replace("30%**", "30%\u2060**").replace("`a.ts`**", "`a.ts`\u2060**") && edits === 0, [m.map((x) => x.text), edits]); }

  // ── A 답 여럿 ──
  { const one = "네 문장으로 정리한 첫 답입니다. 표는 **세 개(3)**입니다.", two = "바꿨어요. 한 문장으로 줄였습니다.", whole = `${one}\n\n${two}`, shown = [one.replace("(3)**", "(3)\u2060**"), two];
    const { root, id } = await ask("네 문장으로 정리해 줘"); await rt.emit(T1, id, "text_delta", { offset: 0, text: one }); await until(() => slack.visible("C1", root).length === 1); await quiet();
    await rt.emit(T1, id, "text_delta", { offset: one.length, text: "\n\n바꿨어요. 한 문장으로 줄였", part: 1 }); await until(() => slack.visible("C1", root).length === 2); await quiet();
    chk("A1 다음 답은 새 글로 이어 쓴다 — 앞 글은 닫는다", slack.visible("C1", root)[0].streaming === false && slack.visible("C1", root)[1].text === "바꿨어요. 한 문장으로 줄였", slack.texts("C1", root));
    const edits = () => slack.calls.filter((c) => c.method === "chat.update").length, before = edits();
    await rt.emit(T1, id, "completed", { ...done(whole), answers: [one, two] }); await until(() => slack.sessions.get(`C1|${root}`) === "active"); await quiet();
    chk("A1 끝나면 답마다 글 하나씩 — 고쳐 쓰지 않고 이어 붙인다", J(slack.texts("C1", root)) === J(shown) && edits() === before, [slack.texts("C1", root), edits() - before]);
    const b = await ask("한꺼번에"); await rt.emit(T1, b.id, "completed", { ...done(whole), answers: [one, two] }); await until(() => slack.texts("C1", b.root).length === 2); await quiet(); chk("A1 조각 없이 와도 글은 둘", J(slack.texts("C1", b.root)) === J(shown), slack.texts("C1", b.root));
    const c = await ask("칸이 없는 옛 꼴"); await rt.emit(T1, c.id, "completed", done(whole)); await until(() => slack.texts("C1", c.root).length === 1); await quiet(); chk("A1 답 목록이 없으면 종전대로 한 글", J(slack.texts("C1", c.root)) === J([shown.join("\n\n")]), slack.texts("C1", c.root)); }

  // ── S 중단 ──
  { const { root, id, n } = await ask("글로 멈출 일"); await rt.emit(T1, id, "progress", { stage: "running", text: "자료를 찾고 있어요" }); await until(() => slack.sessions.get(`C1|${root}`) === "processing"); await quiet();
    chk("S3 처리 중 표시가 있으면 진행 글을 올리지 않는다", slack.visible("C1", root).length === 0, slack.texts("C1", root));
    const said = slack.newTs(), seen = slack.reactions.length; await reply("U0000001", "중단", root, { ts: said }); await waitReq(n + 1); await until(() => slack.texts("C1", root).includes("중단하고 있어요."));
    await rt.emit(T1, id, "cancelled", { by: "requester", message: "" }); await until(() => slack.sessions.get(`C1|${root}`) === "active"); await quiet();
    chk("S3 «중단» 이라고 쓴 글에 받았다는 표시를 단다", slack.reactions.length === seen + 1 && slack.reactions.at(-1).ts === said, slack.reactions.at(-1));
    chk("S3 «중단» 이라고 쓴 글 아래에 끝 글이 온다 — 진행 글은 걷는다", J(slack.texts("C1", root)) === J(["작업을 중단했어요."]) && Number(slack.visible("C1", root)[0].ts) > Number(said), slack.visible("C1", root)); }
  { const { root, id, n } = await ask("단추로 멈출 일"); await until(() => slack.sessions.get(`C1|${root}`) === "processing");
    await event({ type: "agent_session_stopped", channel: "C1", user: "U0000001", thread_ts: root, event_ts: slack.newTs(), streaming_message_ts: [] }); await waitReq(n + 1);
    await until(() => slack.texts("C1", root).includes("중단하고 있어요.")); const note = slack.visible("C1", root)[0].ts;
    await rt.emit(T1, id, "cancelled", { by: "requester", message: "" }); await until(() => slack.sessions.get(`C1|${root}`) === "active"); await quiet();
    chk("S3 단추로 멈추면 그사이 쓴 글이 없으므로 진행 글 자리에 바꿔 쓴다", J(slack.texts("C1", root)) === J(["작업을 중단했어요."]) && slack.visible("C1", root)[0].ts === note, slack.visible("C1", root)); }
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

  // ── V 좁은 답 ──
  { const { root, id } = await ask("내 자료로 정리"); await rt.emit(T1, id, "text_delta", { offset: 0, text: "개인 메모를 읽었습니다. " }); await until(() => slack.visible("C1", root).length === 1);
    await rt.emit(T1, id, "completed", done("개인 메모를 읽었습니다. 연봉은 비밀입니다.", { scope: "person", placeKey: "member:u1", memberId: "u1", hasExternal: false })); await until(() => slack.texts("C1", root).some((x) => x.includes("본인에게")) && slack.sessions.get(`C1|${root}`) === "active"); await quiet();
    chk("V1 본인만 볼 답 — 채널의 부분 답을 걷고 본인 DM 으로만", slack.texts("C1", root).length === 1 && !slack.texts("C1", root).join().includes("개인 메모") && slack.texts("D0000001").includes("개인 메모를 읽었습니다. 연봉은 비밀입니다."), slack.texts("C1", root)); }

  { const { root, id, n } = await ask("개인 자료를 읽고 되묻는 일"); await rt.emit(T1, id, "choice_required", { ...choice({ question: "연봉 5천만 원 표를 쓸까요?" }), visibleTo: { scope: "person", placeKey: "member:u1", memberId: "u1", hasExternal: false } });
    await until(() => slack.texts("D0000001").some((x) => x.includes("연봉 5천만")) && slack.texts("C1", root).length === 1); await quiet();
    const card = slack.visible("D0000001").find((m) => m.text.includes("연봉 5천만")); chk("V2 개인 자료가 실린 질문은 본인 DM 으로만 — 대화에는 «따로 물었다» 까지", slack.buttons(card).length === 2 && !slack.texts("C1", root).join().includes("연봉") && slack.texts("C1", root)[0].includes("본인에게 따로"), slack.texts("C1", root));
    await press("U0000001", card, slack.buttons(card)[0]); await waitReq(n + 1); chk("V2 DM 에서 누른 답도 그 실행의 원래 대화로 넘긴다", last().kind === "choice" && last().conversationKey === `slack:thread:C1:${root}` && last().audience.scope === "person", last()); await rt.emit(T1, id, "completed", done("끝")); await quiet(); }
});
