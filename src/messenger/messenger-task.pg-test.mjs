// 메신저 대화 — 글이 에이전트의 업무를 깨운다(#6668). 실제 Postgres 필요(run-tests --pg 가 자동 수집). 준비와 조건은 test-world.mjs.
//    npm run build && ITEMS_DATABASE_URL=... node src/messenger/messenger-task.pg-test.mjs
//  이게 틀리면: 리마인더가 떠도 스크럼이 시작되지 않거나 두 번 돌고, 채널의 아무 봇 글이나 에이전트를 깨우고, 받지 못한 신호가 아무 말 없이 사라진다.
//  표
//   K1 봇 글 신호 → 그 에이전트 자신의 업무로 한 번 · 진행과 답은 그 글의 스레드에(이어 쓰기 없이)   K2 같은 신호가 또 와도 한 번   K3 고르지 않은 봇 · 말이 다른 글 · 답글은 깨우지 않는다
//   K4 «다시 해 줘» — 사람이 깨운 일: 그 사람이 맡긴 것 · 멘션과 글 이벤트가 함께 와도 한 번   K5 이미 도는 중 — 신호면 스레드에 건너뛴 까닭을 남긴다(앞의 것이 멈춰 있으면 날마다 빠지는데 아무도 모르게 되지 않게)   K6 받지 못한 신호는 스레드에 고정 문장으로 · 사람에게는 본인에게만
//   K7 신호의 스레드에 사람이 이어 부르면 같은 대화의 새 요청   K8 부르지 않은 글도 글 경로에 맞으면 그 에이전트가 받는다 · 하던 대화의 답글은 경로로 새지 않는다
//   K12 봇 글이 우리 봇을 부르면 이벤트가 둘 온다 — 어느 것이 먼저 와도 한 번   K13 잠깐 준비 중이면 다시 넘긴다   K14 우리 봇의 글 · 하던 대화 안의 봇 글은 깨우지 않는다   K15 사건이 접수 답보다 먼저 와도 자리를 찾는다   K16 에이전트 자신의 신원은 관리자가 경로에 못 박은 봇의 글에만 준다   K17 못 박지 않은 봇의 글에는 경로를 만든 사람을 허락한 사람으로 적는다(그 사람의 도구 · 셸은 쓰지 않는다)
//   K9 연결되지 않은 사람은 업무를 깨우지 못한다 · 부르지 않은 글이면 안내도 하지 않는다   K10 스레드 안에서 깨우면 앞 글을 자료로 넘긴다   K11 부르다 실패가 이어지면 신호의 스레드에 남긴다
import { flowTest, J, sleep, until } from "./test-world.mjs";

await flowTest("mk", async ({ chk, slack, rt, jobs, owner, T1, W1, connectRuntime, sweepMessenger, withTenant, event, mention, reply, waitReq, quiet, conv, done }) => {
  connectRuntime(rt);
  //  진짜 정책의 판정 함수 — 시험의 데이터베이스가 정해진 뒤에 불러온다(먼저 부르면 다른 곳에 이어진다).
  const dist = (p) => import(new URL(`../../dist/${p}`, import.meta.url).href), { askerOf } = await dist("v6/record/member-tools.js"), { isOwnWork } = await dist("v6/record/run-setup.js");
  const REMIND = "BREMIND", route = async (list) => { await owner(`DELETE FROM org_bridge_agent_route WHERE tenant_id = $1`, [W1]); let n = 0; for (const [agent, match, routine, external] of list) await owner(`INSERT INTO org_bridge_agent_route(tenant_id, bridge_id, seq, agent_key, match, routine, external, created_by) VALUES ($1,'liv',$2,$3,$4::jsonb,$5,$6,$7)`, [W1, ++n, agent, J(match), routine ?? null, external === true, `maker${n}`]); };
  //  라온의 실제 경로 넷과 같은 꼴 — «다시» 멘션 · 멘션 · DM · 리마인더 봇의 글.
  const RAON = [["raon", { on: "mention", places: ["C1"], text_has: "스크럼 다시" }, "scrum"], ["raon", { on: "mention" }], ["raon", { on: "dm" }], ["raon", { on: "message", bots: [REMIND], places: ["C1"], from_bot: true, text_has: "스크럼", top_level: true }, "scrum"]];
  await conv({ bot_events: true }); await route(RAON);
  const bot = (o = {}, e = {}) => event({ type: "message", subtype: "bot_message", channel: "C1", channel_type: "channel", bot_id: REMIND, ts: slack.newTs(), text: "오늘의 스크럼을 시작해 주세요", ...o }, e);
  const works = async (n) => { await until(() => rt.works.length >= n, 4000); await quiet(); return rt.works.length; }, outcome = async (k) => (await owner(`SELECT outcome FROM org_slack_bridge_event WHERE event_key = $1 AND tenant_id = $2`, [`e:${k}`, W1]))[0]?.outcome ?? "";

  { const ts = slack.newTs(); await bot({ ts }, { id: "EvS1" }); await works(1); const w = rt.works[0];
    chk("K1 봇 글 신호가 그 에이전트 자신의 업무로 시작된다", rt.works.length === 1 && rt.of(T1).length === 0 && jobs.length === 0 && w.agentKey === "raon" && w.routine === "scrum" && w.requester.trigger === "event" && w.requester.actor.kind === "automation" && w.requester.actor.externalId === "agent:raon" && w.requester.actor.memberId === null && w.requester.createdBy === null && w.text === "오늘의 스크럼을 시작해 주세요", w);
    chk("K1 답할 자리는 그 글의 스레드다", w.reply.system === "slack" && w.reply.installationId === "liv" && w.reply.conversationKey.includes("C1") && w.reply.conversationKey.includes(ts) && w.reply.audience.scope === "channel" && w.reply.audience.hasExternal === false && w.context === undefined, w.reply);
    const id = `r${rt.n[W1]}`; await rt.emit(T1, id, "accepted", { ahead: 0, agent: null, sourceEventId: w.eventId, requester: w.requester.actor }); await rt.emit(T1, id, "progress", { stage: "working", text: "어제 기록을 읽고 있어요" }); await until(() => slack.texts("C1", ts).includes("어제 기록을 읽고 있어요"));
    await rt.emit(T1, id, "text_delta", { offset: 0, text: "어제 한 일은 세 가지입니다. 첫째, " }); await until(() => slack.texts("C1", ts).some((x) => x.startsWith("어제 한 일은"))); await quiet(); const streamed = slack.calls.some((c) => c.method === "chat.startStream" && c.body.thread_ts === ts);
    await rt.emit(T1, id, "completed", done("어제 한 일은 세 가지입니다. 첫째, 정리했습니다.")); await until(() => slack.texts("C1", ts).includes("어제 한 일은 세 가지입니다. 첫째, 정리했습니다.")); await quiet();
    const r = (await owner(`SELECT requester, settled_at FROM org_messenger_run WHERE run_id = $1 AND tenant_id = $2`, [id, W1]))[0];
    chk("K1 진행과 답이 그 스레드에 하나로 보인다 — 읽을 사람이 없어 이어 쓰기 대신 고쳐 쓴다", J(slack.texts("C1", ts)) === J(["어제 한 일은 세 가지입니다. 첫째, 정리했습니다."]) && !streamed && r.requester === null && r.settled_at !== null, [slack.texts("C1", ts), streamed, r]);
    await bot({ ts }, { id: "EvS1" }); await bot({ ts }, { id: "EvS1b" }); await quiet(); chk("K2 같은 신호가 다시 와도 · 다른 번호로 와도 한 번", rt.works.length === 1, rt.works.length);
    const n = rt.of(T1).length; await mention("U0000002", "셋째는 뭐야?", { root: ts }); await waitReq(n + 1); const q = rt.of(T1).at(-1);
    chk("K7 신호의 스레드에서 사람이 부르면 같은 대화의 새 요청 — 그 사람이 맡긴 일", rt.of(T1).length === n + 1 && q.kind === "message" && q.conversationKey === w.reply.conversationKey && q.actorRef.memberId === "u2" && q.payload.agentKey === "raon", q);
    await rt.emit(T1, `r${rt.n[W1]}`, "completed", done("없습니다.")); await quiet(); }

  { const n = rt.works.length; await bot({ bot_id: "BOTHER" }, { id: "EvN1" }); await bot({ text: "점심 시간입니다" }, { id: "EvN2" }); await bot({ thread_ts: "100.1", ts: slack.newTs() }, { id: "EvN3" }); await bot({ channel: "C9" }, { id: "EvN4" }); await until(async () => (await outcome("EvN4")) !== ""); await quiet();
    chk("K3 고르지 않은 봇 · 말이 다른 글 · 스레드 답글 · 다른 채널은 깨우지 않는다", rt.works.length === n && rt.of(T1).every((r) => !r.payload.text?.includes("점심")), rt.works.slice(n)); }

  { const n = rt.works.length, ts = slack.newTs(), said = { channel: "C1", user: "U0000001", ts, text: "<@UBOT> 스크럼 다시 해 줘" }; await event({ type: "message", channel_type: "channel", ...said }, { id: "EvM1" }); await event({ type: "app_mention", ...said }, { id: "EvM2" }); await works(n + 1); const w = rt.works.at(-1);
    chk("K4 사람이 깨운 업무 — 그 사람이 맡긴 일이고, 두 이벤트로 와도 한 번", rt.works.length === n + 1 && w.routine === "scrum" && w.requester.trigger === "manual" && w.requester.actor.memberId === "u1" && w.requester.actor.assurance === "proven" && w.text === "스크럼 다시 해 줘", w);
    const id = `r${rt.n[W1]}`; await rt.emit(T1, id, "text_delta", { offset: 0, text: "다시 정리하고 있습니다. 먼저 어제 기록부터 " }); await until(() => slack.visible("C1", ts).length === 1); await quiet(); chk("K4 사람이 깨웠으면 이어 쓰기로 보인다", slack.visible("C1", ts)[0].streaming === true, slack.visible("C1", ts)); await rt.emit(T1, id, "completed", done("다시 정리하고 있습니다. 먼저 어제 기록부터 봤습니다.")); await quiet(); }

  for (const [name, first] of [["글 이벤트", "message"], ["멘션 이벤트", "app_mention"]]) {
    const n = rt.works.length, ts = slack.newTs(), said = { subtype: "bot_message", channel: "C1", bot_id: REMIND, ts, text: "<@UBOT> 스크럼 시간입니다" }, send = (type) => event({ ...said, type, ...(type === "message" ? { channel_type: "channel" } : {}) }, { id: `EvT${first}${type}` });
    await send(first); await quiet(); await send(first === "message" ? "app_mention" : "message"); await works(n + 1); chk(`K12 봇 글이 우리 봇을 불러도 한 번 — ${name}가 먼저`, rt.works.length === n + 1 && rt.works.at(-1).requester.trigger === "event" && rt.works.at(-1).routine === "scrum" && rt.works.at(-1).reply.conversationKey.includes(ts), [rt.works.length - n, rt.works.at(-1)]);
    await rt.emit(T1, `r${rt.n[W1]}`, "completed", done("끝")).catch(() => undefined); await quiet(); }

  { const n = rt.works.length, ts = slack.newTs(); rt.nextWork.push(async (_r, k) => { rt.seen.delete(k); return { status: "refused", code: "policy_unavailable", message: "신원을 준비하고 있습니다" }; }); await bot({ ts }, { id: "EvP1" }); await works(n + 1); const said = slack.texts("C1", ts).length; await until(() => rt.works.length >= n + 2, 8000); await quiet();
    chk("K13 잠깐 준비 중이라 받지 못했으면 다시 넘긴다 — 못 했다는 말을 남기지 않는다", said === 0 && rt.works.length === n + 2 && rt.works.at(-1).eventId === rt.works.at(-2).eventId && !slack.texts("C1", ts).some((x) => x.includes("시작하지 못했어요")), [said, rt.works.length - n, slack.texts("C1", ts)]); await rt.emit(T1, `r${rt.n[W1]}`, "completed", done("끝")).catch(() => undefined); await quiet(); rt.nextWork.length = 0; }

  { await route([...RAON.slice(0, 3), ["raon", { on: "message", from_bot: true, text_has: "스크럼" }, "scrum"]]); const n = rt.works.length, root = slack.newTs(), m = rt.of(T1).length; await bot({ bot_id: "BBOT", text: "스크럼을 정리했습니다" }, { id: "EvO1" }); await mention("U0000001", "안녕", { ts: root }); await waitReq(m + 1); await bot({ thread_ts: root, bot_id: "BOTHER", text: "스크럼 알림" }, { id: "EvO2" }); await quiet(); await sleep(200); const old = await owner(`SELECT outcome FROM org_slack_bridge_event WHERE event_key IN ('e:EvO1','e:EvO2') AND (outcome LIKE 'failed:%' OR outcome LIKE 'forwarded:%')`);
    { const m = rt.works.length, ts = slack.newTs(); await bot({ ts, bot_id: "BOTHER", text: "스크럼 알림입니다" }, { id: "EvO3" }); await works(m + 1); const w = rt.works.at(-1);
      chk("K16 봇을 못 박지 않은 경로의 봇 글은 그 봇이 맡긴 일이다 — 에이전트 자신의 신원을 주지 않는다", rt.works.length === m + 1 && w.requester.actor.system === "slack" && w.requester.actor.externalId === "BOTHER" && w.requester.actor.kind === "automation" && w.requester.actor.memberId === null && w.requester.actor.standing === "unknown" && w.requester.actor.assurance === "none" && w.requester.trigger === "event", w?.requester);
      chk("K17 그 경로를 만든 관리자를 «깨워도 된다고 허락한 사람» 으로 적는다 — 맞은 경로의 것", w.requester.createdBy === "maker4" && w.requester.appId === null, w?.requester);
      chk("K17 진짜 정책의 자로 재면 누가 썼는지 모르는 글이다 — 만든 사람의 일도 에이전트 자신의 일도 아니다", J(askerOf(w.requester, "raon")) === J(askerOf({ ...w.requester, createdBy: null }, "raon")) && askerOf(w.requester, "raon") !== "itself" && !askerOf(w.requester, "raon")?.member && askerOf(rt.works[0].requester, "raon") === "itself" && !isOwnWork(w.requester, "raon") && isOwnWork(rt.works[0].requester, "raon"), [askerOf(w.requester, "raon"), isOwnWork(w.requester, "raon"), askerOf(rt.works[0].requester, "raon")]);
      const id = `r${rt.n[W1]}`; await rt.emit(T1, id, "completed", done("봐 뒀습니다")).catch(() => undefined); await until(() => slack.texts("C1", ts).includes("봐 뒀습니다")); await quiet(); const r = (await owner(`SELECT requester FROM org_messenger_run WHERE run_id = $1 AND tenant_id = $2`, [id, W1]))[0]; chk("K16 그 봇을 맡긴 사람으로 적지 않는다", r?.requester === null, r); rt.works.splice(m, 1); }
    chk("K14 우리 봇의 글과 하던 대화 안의 봇 글은 깨우지 않는다 — 종전 에이전트 경로로도 가지 않는다", rt.works.length === n && old.length === 0, [rt.works.slice(n), old]); await rt.emit(T1, `r${rt.n[W1]}`, "completed", done("안녕하세요")).catch(() => undefined); await quiet(); await route(RAON); }

  { const n = rt.works.length, ts = slack.newTs(); rt.nextWork.push(async (req, k) => { const out = rt.open({ ...req, installationId: req.reply.installationId, conversationKey: req.reply.conversationKey }, k); await rt.emit(T1, out.runId, "accepted", { ahead: 0, agent: null, sourceEventId: req.eventId, requester: req.requester.actor }); await rt.emit(T1, out.runId, "completed", done("번개 스크럼")); return out; });
    await bot({ ts }, { id: "EvF1" }); await works(n + 1); await until(() => slack.texts("C1", ts).includes("번개 스크럼"), 4000); await quiet(); const r = (await owner(`SELECT requester FROM org_messenger_run WHERE run_id = $1 AND tenant_id = $2`, [`r${rt.n[W1]}`, W1]))[0];
    chk("K15 사건이 접수 답보다 먼저 와도 그 글의 스레드에 답한다 · 봇을 맡긴 사람으로 적지 않는다", J(slack.texts("C1", ts)) === J(["번개 스크럼"]) && r?.requester === null, [slack.texts("C1", ts), r]); }

  { const n = rt.works.length, w = slack.whispers.length, a = slack.newTs(), b = slack.newTs(); rt.nextWork.push(async () => ({ status: "busy", runId: "r9" }), async () => ({ status: "busy", runId: "r9" }));
    await bot({ ts: a }, { id: "EvB1" }); await works(n + 1); await mention("U0000001", "스크럼 다시", { ts: b, id: "EvB2" }); await works(n + 2); await until(() => slack.whispers.length > w); await quiet();
    chk("K5 이미 도는 중 — 신호는 그 스레드에 건너뛰었다고 남기고, 사람에게는 본인에게만 말한다", slack.texts("C1", a).length === 1 && slack.texts("C1", a)[0].includes("건너뛰었어요") && slack.whispers.length === w + 1 && slack.whispers.at(-1).text.includes("이미 하고 있어요") && (await outcome("EvB1")).startsWith("busy:"), [slack.texts("C1", a), slack.whispers.slice(w), await outcome("EvB1")]); }

  { const n = rt.works.length, w = slack.whispers.length, a = slack.newTs(), b = slack.newTs(), c = slack.newTs(), no = (code) => async () => ({ status: "refused", code, message: "유하나(hana@corp.example)의 구독 로그인이 만료됐습니다" }); rt.nextWork.push(no("account_unavailable"), no("policy_denied"), no("account_unavailable"));
    await bot({ ts: a }, { id: "EvR1" }); await until(() => slack.texts("C1", a).length === 1); await bot({ ts: b }, { id: "EvR2" }); await until(() => slack.texts("C1", b).length === 1); await mention("U0000001", "스크럼 다시", { ts: c, id: "EvR3" }); await works(n + 3); await until(() => slack.whispers.length > w); await quiet(); const said = [...slack.texts("C1", a), ...slack.texts("C1", b), slack.whispers.at(-1).text].join("|");
    chk("K6 받지 못한 신호는 그 스레드에 남긴다 — 누구의 계정인지는 말하지 않는다", slack.texts("C1", a)[0].startsWith("이번 일을 시작하지 못했어요.") && slack.texts("C1", b)[0].includes("에이전트 설정") && slack.texts("C1", c).length === 0 && slack.whispers.length === w + 1 && !/유하나|hana|구독|로그인/.test(said), said); }

  { const n = rt.works.length, ts = slack.newTs(); let calls = 0; rt.nextWork.push(...Array.from({ length: 8 }, () => async (_r, k) => { calls++; rt.seen.delete(k); throw new Error("실행 코어가 응답하지 않습니다"); })); await bot({ ts }, { id: "EvX1" }); await until(() => calls >= 1);
    for (let i = 0; i < 9 && !slack.texts("C1", ts).length; i++) { await owner(`UPDATE org_messenger_inbox SET next_at = now() WHERE tenant_id = $1 AND done_at IS NULL`, [W1]); await quiet(); await bot({ bot_id: "BOTHER" }); await withTenant(T1, () => sweepMessenger()); await quiet(); }
    chk("K11 넘기기가 거듭 실패하면 신호의 스레드에 남긴다", slack.texts("C1", ts).length === 1 && slack.texts("C1", ts)[0].startsWith("이번 일을 시작하지 못했어요.") && calls === 8, [slack.texts("C1", ts), calls, rt.works.length - n]); rt.nextWork.length = 0; }

  { const n = rt.works.length, w = slack.whispers.length; await mention("U0000003", "스크럼 다시", { id: "EvU1" }); await until(() => slack.whispers.length > w); await quiet(); chk("K9 연결되지 않은 사람은 업무를 깨우지 못한다", rt.works.length === n && (await outcome("EvU1")).startsWith("filtered:"), await outcome("EvU1"));
    await route([["desk", { on: "message", places: ["C1"], text_has: "문의" }]]); const v = slack.whispers.length; await reply("U0000003", "문의: 연결 안 된 사람의 보통 글", undefined, { ts: slack.newTs(), id: "EvU2" }); await until(async () => (await outcome("EvU2")).startsWith("filtered:"), 4000); await quiet();
    chk("K9 부르지 않은 글이면 연결하라는 안내도 하지 않는다", slack.whispers.length === v && (await outcome("EvU2")).startsWith("filtered:"), slack.whispers.slice(v)); await route(RAON); }

  { const root = slack.newTs(), n = rt.works.length; slack.msgs.push({ channel: "C1", ts: root, thread: null, text: "어제 배포 이야기", user: "U0000002" }); await mention("U0000001", "스크럼 다시", { root, id: "EvC1" }); await works(n + 1); const w = rt.works.at(-1);
    chk("K10 스레드 안에서 깨우면 그 스레드에서 돌고, 앞 글은 자료로 간다", w.reply.conversationKey.includes(root) && w.context?.length === 1 && w.context[0].text === "어제 배포 이야기" && w.context[0].who === "유두리" && !w.text.includes("배포"), [w.reply.conversationKey, w.context]); await rt.emit(T1, `r${rt.n[W1]}`, "completed", done("끝")); await quiet(); }

  { await route([["desk", { on: "message", places: ["C1"], text_has: "문의" }], ["raon", { on: "mention" }]]); const n = rt.of(T1).length, ts = slack.newTs(); await reply("U0000001", "문의: 환불은 어떻게 하나요", undefined, { ts, id: "EvD1" }); await waitReq(n + 1); const q = rt.of(T1).at(-1);
    chk("K8 부르지 않은 글도 글 경로에 맞으면 그 에이전트가 받는다", rt.of(T1).length === n + 1 && q.kind === "message" && q.payload.agentKey === "desk" && q.actorRef.memberId === "u1" && jobs.length === 0, q); await rt.emit(T1, `r${rt.n[W1]}`, "completed", done("7일 안에 됩니다.")); await quiet();
    const root = slack.newTs(), m = rt.of(T1).length; await mention("U0000001", "안녕", { ts: root }); await waitReq(m + 1); await reply("U0000001", "문의 하나 더", root); await waitReq(m + 2); const f = rt.of(T1).at(-1);
    chk("K8 하던 대화의 답글은 글 경로로 새지 않는다", f.kind === "followup" && f.payload.agentKey === undefined && f.conversationKey.includes(root), f);
    const k = rt.of(T1).length; await reply("U0000002", "아무도 부르지 않은 보통 글", undefined, { ts: slack.newTs(), id: "EvD2" }); await quiet(); chk("K8 어느 경로에도 맞지 않는 보통 글은 받지 않는다", rt.of(T1).length === k); }
});
