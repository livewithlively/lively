// 메신저 대화 — 승인을 누구에게 어디서 묻나(#6668). 실제 Postgres 필요(run-tests --pg 가 자동 수집). 준비와 조건은 test-world.mjs.
//    npm run build && ITEMS_DATABASE_URL=... node src/messenger/messenger-ask.pg-test.mjs
//  이게 틀리면: 승인할 분이 카드를 보지 못해 일이 기한까지 멈추거나, 1:1 에서 한 말이 다른 분께 새거나, 1:1 에서 묻는 말이 스레드 밖에 따로 떠서 어디에 답할지 모르게 된다.
//  표(부탁한 자리 × 승인할 분)
//   Q1 1:1 × 부탁한 본인 → 그 스레드   Q2 1:1 × 본인과 다른 관리자 → 그 스레드에만   Q3 1:1 × 다른 분 → 그 분과의 1:1(부탁한 사람의 대화 내용은 싣지 않는다)
//   Q4 채널 × 거기 있는 분 → 스레드에서 부른다   Q5 채널 × 거기 없는 분 → 그 분과의 1:1. 비공개 자리의 내용 · 주소는 싣지 않는다   Q6 누가 있는지 모르면 그 분과의 1:1
//   Q9 비공개 채널 × 본인과 거기 없는 다른 분 → 본인에게만   Q10 답할 분이 이 메신저에 없으면 단추 없이 그 사실만   Q11 같은 물음이 두 번 와도 카드는 하나 · 사람을 다시 찾지 않는다   Q12 슬랙이 잠깐 막혔으면 다시 받는다
//   Q7 따로 물은 것에 단추의 말을 글로 쓰면 어디를 누르면 되는지 말한다   Q8 같은 단추를 두 번 누르면 조용하다 · 다른 단추면 이미 답했다고 말한다
import { flowTest, J, until } from "./test-world.mjs";

await flowTest("mq", async ({ chk, slack, rt, T1, W1, U1, U2, connectRuntime, mention, reply, dm, press, last, waitReq, quiet, done, port, withTenant }) => {
  connectRuntime(rt);
  const appr = (o = {}) => ({ waitId: "w1", approvalId: "ap1", title: "«리브»가 «표 고치기» 도구를 쓰려고 합니다", reason: "분기 매출을 옮기려고", resource: "project:77", audienceText: "이 대화의 상대만 답을 봅니다", choices: ["once", "deny"], approvers: [U2], answerBy: null, delivery: "thread", ...o });
  const cards = (ch, root) => slack.visible(ch, root).filter((m) => slack.buttons(m).length), all = (m) => `${m?.text} ${J(m?.blocks)}`, now = (m) => slack.msgs.find((x) => x.ts === m.ts && x.channel === m.channel);
  const begin = async (say) => { const root = slack.newTs(), n = rt.of(T1).length; await say(root); await waitReq(n + 1); return { root, id: `r${rt.n[W1]}`, n: n + 1 }; }, end = async (id) => { await rt.emit(T1, id, "completed", done("끝")).catch(() => undefined); await quiet(); };
  const inDm = (text) => begin((ts) => dm("U0000001", text, { ts })), inChannel = (text, o = {}) => begin((ts) => mention("U0000001", text, { ts, ...o }));

  { const { root, id, n } = await inDm("내 프로젝트를 봐 줘"); await rt.emit(T1, id, "approval_required", appr({ approvers: [U1], delivery: "private" })); await until(() => cards("D0000001").length > 0); await quiet(); const card = cards("D0000001", root)[0];
    chk("Q1 1:1 에서 부탁한 본인에게는 그 스레드에서 묻는다 — «1:1 대화로 여쭤봤다» 는 말이 없다", cards("D0000001").length === 1 && !!card && !slack.texts("D0000001", root).some((x) => x.includes("1:1 대화로") || x.includes("담당자")) && !all(card).includes("승인할 분"), [cards("D0000001").map((m) => m.thread), slack.texts("D0000001", root)]);
    if (card) { await press("U0000001", card, slack.buttons(card)[0]); await waitReq(n + 1); } chk("Q1 누르면 허락이 가고 카드에 답이 적힌다", last().kind === "approval" && last().payload.choice === "once" && (await until(() => now(card)?.text.includes("답: **이번만 허용**"))), last()); await end(id); }

  { const { root, id } = await inDm("표를 고쳐 줘"), was = cards("D0000002").length; await rt.emit(T1, id, "approval_required", appr({ approvers: [U2, U1] })); await until(() => cards("D0000001", root).length === 1); await quiet();
    chk("Q2 본인도 승인할 수 있으면 본인에게만 묻는다", cards("D0000001", root).length === 1 && cards("D0000002").length === was, [cards("D0000001", root).length, cards("D0000002").length - was]); await end(id); }

  { const { root, id, n } = await inDm("비밀 인수 건 표를 고쳐 줘"), was = cards("D0000002").length; await rt.emit(T1, id, "approval_required", appr({ detail: "한 번만 씁니다" })); await until(() => cards("D0000002").length > was); await quiet(); const card = cards("D0000002").at(-1);
    chk("Q3 1:1 에서 부탁한 일을 다른 분이 승인하면 그 분과의 1:1 로 묻는다", cards("D0000002").length === was + 1 && cards("D0000001", root).length === 0 && slack.texts("D0000001", root).some((x) => x.includes("담당자에게 따로")), [cards("D0000001", root).length, slack.texts("D0000001", root)]);
    chk("Q3 그 카드에는 누가 부탁했는지만 — 부탁한 말 · 까닭 · 대상 · 주소는 없다", all(card).includes("부탁한 분") && all(card).includes("<@U0000001>") && all(card).includes("표 고치기") && all(card).includes("한 번만 씁니다") && !/비밀 인수|분기 매출|#77|archives|승인할 분/.test(all(card)), all(card));
    if (card) { await press("U0000002", card, slack.buttons(card)[0]); await waitReq(n + 1); } chk("Q3 그 분이 누르면 이어 간다", last().kind === "approval" && last().actorRef.memberId === "u2" && last().payload.approvalId === "ap1", last()); await end(id); }

  { slack.channels.C1.members = [["U0000001", "UBOT"], ["U0000002"]]; const { root, id } = await inChannel("표를 고쳐 줘"), was = cards("D0000002").length; await rt.emit(T1, id, "approval_required", appr()); await until(() => cards("C1", root).length === 1); await quiet();
    chk("Q4 승인할 분이 그 채널에 있으면(둘째 쪽에 있어도) 스레드에서 부른다", cards("D0000002").length === was && all(cards("C1", root)[0]).includes("<@U0000002>") && all(cards("C1", root)[0]).includes("분기 매출"), cards("C1", root).map(all)); await end(id); }

  { slack.channels.C2.members = ["U0000001", "UBOT"]; const { root, id } = await inChannel("비밀 인수 건 표를 고쳐 줘", { channel: "C2" }), was = cards("D0000002").length; await rt.emit(T1, id, "approval_required", appr()); await until(() => cards("D0000002").length > was); await quiet(); const card = cards("D0000002").at(-1);
    chk("Q5 비공개 채널에 승인할 분이 없으면 그 분께 따로 — 그 자리의 내용 · 주소는 싣지 않는다", cards("D0000002").length === was + 1 && cards("C2", root).length === 0 && slack.texts("C2", root).some((x) => x.includes("담당자에게 따로")) && all(card).includes("<@U0000001>") && !/분기 매출|#77|archives/.test(all(card)), [cards("C2", root).length, slack.texts("C2", root), all(card)]); await end(id); }
  { slack.channels.C9.members = ["U0000001", "UBOT"]; const { root, id } = await inChannel("표를 고쳐 줘", { channel: "C9" }), was = cards("D0000002").length; await rt.emit(T1, id, "approval_required", appr()); await until(() => cards("D0000002").length > was); await quiet(); const card = cards("D0000002").at(-1);
    chk("Q5 공개 채널이면 누구나 볼 수 있는 글이라 까닭과 주소도 싣는다", cards("C9", root).length === 0 && all(card).includes("분기 매출") && all(card).includes("archives/C9") && all(card).includes("<@U0000001>"), all(card)); await end(id); }
  { slack.channels.C1.members = undefined; const { root, id } = await inChannel("표를 또 고쳐 줘"), was = cards("D0000002").length; slack.fault("conversations.members", "error:missing_scope", 5); await rt.emit(T1, id, "approval_required", appr()); await until(() => cards("D0000002").length > was); await quiet();
    chk("Q6 누가 있는지 모르면 그 분께 따로 묻는다", cards("D0000002").length === was + 1 && cards("C1", root).length === 0, [cards("D0000002").length - was, cards("C1", root).length]); slack.faults.length = 0; await end(id); }

  { const { root, id } = await inChannel("내 자료로 봐 줘", { channel: "C2" }), a = cards("D0000001").length, b = cards("D0000002").length; await rt.emit(T1, id, "approval_required", appr({ approvers: [U2, U1], delivery: "private" })); await until(() => cards("D0000001").length > a); await quiet();
    chk("Q9 본인에게만 물을 일이면 다른 분께는 가지 않는다", cards("D0000001").length === a + 1 && cards("D0000002").length === b && cards("C2", root).length === 0, [cards("D0000001").length - a, cards("D0000002").length - b]); await end(id); }
  { const nobody = { ...U2, system: "web", externalId: "w9", memberId: "u9" }, { root, id } = await inDm("표를 고쳐 줘"), was = slack.visible("D0000002").length; await rt.emit(T1, id, "approval_required", appr({ approvers: [nobody] })); await until(() => slack.texts("D0000001", root).some((x) => x.includes("찾지 못했어요"))); await quiet();
    chk("Q10 답할 분을 못 찾으면 단추 없이 그 사실을 부탁한 자리에 남긴다", cards("D0000001", root).length === 0 && slack.visible("D0000002").length === was && slack.texts("D0000001", root).filter((x) => x.includes("찾지 못했어요")).length === 1, slack.texts("D0000001", root)); await end(id); }
  { slack.channels.C2.members = ["U0000001", "UBOT"]; const { id } = await inChannel("한 번만 물어봐", { channel: "C2" }), was = cards("D0000002").length, looked = slack.count("conversations.members"); const e = await rt.emit(T1, id, "approval_required", appr()); await until(() => cards("D0000002").length > was); await quiet(); const run = rt.runs.get(`${W1}|${id}`);
    await withTenant(T1, () => port.deliver(run.target, e)); await withTenant(T1, () => port.deliver(run.target, e)); await quiet(); chk("Q11 같은 물음이 다시 와도 카드는 하나고, 누가 있는지 다시 찾지 않는다", cards("D0000002").length === was + 1 && slack.count("conversations.members") === looked + 1, [cards("D0000002").length - was, slack.count("conversations.members") - looked]); await end(id); }
  { slack.channels.C1.members = ["U0000001", "U0000002", "UBOT"]; const { root, id } = await inChannel("막혔을 때 물어봐"), was = cards("D0000002").length; slack.fault("conversations.members", "limited", 1); let threw = null; const e = await rt.emit(T1, id, "approval_required", appr()).catch((x) => { threw = x; return rt.events.get(`${W1}|${id}`).at(-1); });
    if (threw) await withTenant(T1, () => port.deliver(rt.runs.get(`${W1}|${id}`).target, e)); await until(() => cards("C1", root).length === 1 || cards("D0000002").length > was); await quiet(); slack.faults.length = 0;
    chk("Q12 슬랙이 잠깐 막혀 모르는 것이면 «없다» 로 정하지 않고 다시 받는다", threw !== null && cards("C1", root).length === 1 && cards("D0000002").length === was, [String(threw).slice(0, 120), cards("C1", root).length, cards("D0000002").length - was]); slack.channels.C1.members = undefined; await end(id); }

  { const { root, id, n } = await inChannel("내 프로젝트를 봐 줘"), was = cards("D0000001").length, w = slack.whispers.length; await rt.emit(T1, id, "approval_required", appr({ approvers: [U1], delivery: "private" })); await until(() => cards("D0000001").length > was); await quiet();
    await reply("U0000001", "이번만 허용", root); await until(() => slack.whispers.length > w, 3000); await quiet(); chk("Q7 따로 물은 것에 단추의 말을 글로 쓰면 어디를 누르면 되는지 말한다 — 실행에 보태지 않는다", rt.of(T1).length === n && slack.whispers.length === w + 1 && slack.whispers.at(-1).text.includes("1:1 대화"), [rt.of(T1).length - n, slack.whispers.slice(w)]);
    await reply("U0000001", "그냥 요약만 해 줘", root); await waitReq(n + 1); chk("Q7 다른 말은 그대로 보탠다", last().kind === "followup" && last().payload.text === "그냥 요약만 해 줘", last());
    const card = cards("D0000001").at(-1), [yes, no] = slack.buttons(card), before = slack.visible("D0000001").length, m = rt.of(T1).length; await Promise.all([press("U0000001", card, yes), press("U0000001", card, yes)]); await waitReq(m + 1); await until(() => now(card).text.includes("답: **")); await quiet(); await press("U0000001", card, yes); await quiet();
    chk("Q8 같은 단추를 두 번 · 세 번 눌러도 한 번만 넘기고 아무 말도 쌓지 않는다", rt.of(T1).length === m + 1 && slack.visible("D0000001").length === before, slack.texts("D0000001").slice(before - 1));
    await press("U0000001", card, no); await quiet(); chk("Q8 다른 단추를 나중에 누르면 이미 답했다고 말한다", rt.of(T1).length === m + 1 && slack.visible("D0000001").length === before + 1 && slack.visible("D0000001").at(-1).text.includes("이미 답한"), slack.texts("D0000001").slice(before - 1)); await end(id); }
});
