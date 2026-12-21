// 메신저 대화 — 받기: 서명 · 중복 · 대화 가르기 · 사람 · 실행 계정 · 끄고 켜기(#6668). 실제 Postgres 필요(run-tests --pg 가 자동 수집). 준비와 조건은 test-world.mjs.
//    npm run build && ITEMS_DATABASE_URL=... node src/messenger/messenger-receive.pg-test.mjs
//  이게 틀리면: 남이 슬랙인 척 일을 시키고 · 한 회사의 글이 다른 회사로 가고 · 슬랙의 재전송에 일이 둘이 되고 · 말하는 사람이 바뀌면 남의 계정으로 돌고 ·
//   대화 방식을 꺼도 종전 경로(라온)가 돌아오지 않는다.
//  표
//   H1 서명 · 중계 — 틀리면 401(적지 않음) · 맞으면 곧바로 200   H2 같은 이벤트를 세 번 보내도 요청 하나   H3 한 글이 두 이벤트로 와도 하나   H4 다른 팀 · 앱의 이벤트는 거름
//   H7 부른 글이 글 이벤트로만 와도(다리에 멘션이 없어도) 멘션 경로의 에이전트로 받는다   H8 어느 스레드인지 없는 중단 신호로는 멈추지 않는다   H9 남이 틀린 요청을 몰아쳐도 계정 서버가 넘긴 것은 들어온다
//   H5 적지 못하면 503 이고 다시 보내면 받는다(잃지 않는다)   H6 봇 자신의 글은 대화가 되지 않는다(고리)
//   K1 DM 하나 = 대화 하나 · 채널은 꼭대기 글마다   K2 다른 설치 · 다른 워크스페이스는 대화도 요청도 섞이지 않는다
//   N1 연결되지 않은 사람은 시작하지 않고 안내 · 켜면 신원 없이 넘긴다 · 이메일만 맞으면 matched   N2 손님 계정은 켜도 넘기지 않는다
//   AC1 같은 스레드에서 말하는 사람이 바뀌어도 · 글 · 단추 값에 계정을 적어도 요청에 계정이 실리지 않는다   AC2 계정 때문에 안 되면 누구의 계정인지 말하지 않는다
//   W1 대화 방식을 끄면 종전 경로 — 같은 이벤트를 다시 처리하지 않는다 · 새 글은 앱으로   W2 켜도 봇 글 신호 · 부르지 않은 새 글은 종전대로   W3 실행 코어가 없으면 종전대로
//   SK1 소켓 모드로 받아도 같은 길 — 잇달아 온 글의 차례를 지키고, 같은 이벤트는 하나   SK2 봇 글 신호 · 앱의 단추는 종전 경로로   SK3 끄면 곧바로 종전 경로   SK4 표가 잠깐 막혀도 소켓의 글을 잃지 않는다(차례도 지킨다)
//   U1 앱을 지우면 다리가 꺼진다
import { flowTest, J, until } from "./test-world.mjs";

await flowTest("mr", async ({ chk, slack, rt, bridges, jobs, owner, T1, T2, W1, W2, ON, U2, BOT_W2, SIGN, URL0, connectRuntime, withTenant, signRelay, signed, event, mention, reply, dm, press, last, waitReq, quiet, conv, done, ask, choice }) => {
  // ── W3 실행 코어가 꽂히기 전 ──
  { const r = await mention("U0000001", "안녕"); await quiet();
    chk("W3 실행 코어가 없으면 대화로 받지 않는다(종전 경로)", r.status === 200 && (await owner(`SELECT count(*)::int n FROM org_messenger_inbox`))[0].n === 0, r); }
  connectRuntime(rt);

  // ── H 받기 ──
  { const raw = "x", bad = await mention("U0000001", "몰래", { headers: signed(raw, "wrong") }), none = await mention("U0000001", "몰래", { headers: {} }), old = await event({ type: "app_mention", channel: "C1", user: "U0000001", ts: "1.1", text: "<@UBOT> 옛것" }, { headers: { "x-slack-request-timestamp": "1700000000", "x-slack-signature": "v0=00" } });
    await quiet();
    chk("H1 서명이 틀리면 401 이고 아무것도 적지 않는다", [bad, none, old].every((r) => r.status === 401) && rt.requests.length === 0 && (await owner(`SELECT count(*)::int n FROM org_messenger_inbox`))[0].n === 0, [bad.status, none.status, old.status]);
    const w2 = await mention("U0000001", "남의 회사 서명", { ws: "w2", secret: SIGN }); chk("H1 다른 워크스페이스의 서명 비밀로는 들어가지 못한다", w2.status === 401, w2);
    const c = J({ type: "url_verification", challenge: "abc123" }); const r = await fetch(`${URL0}/liv`, { method: "POST", body: c, headers: { "content-type": "application/json", "x-test-ws": "w1", ...signed(c, SIGN) } });
    chk("H1 요청 주소 확인 — 받은 값을 돌려준다", r.status === 200 && (await r.json()).challenge === "abc123");
    const body = J({ type: "event_callback", team_id: "T1", api_app_id: "A1", event_id: "EvRelay", event: { type: "app_mention", channel: "C9", user: "U0000001", ts: "9.1", text: "<@UBOT> 중계" } }), ts = Math.floor(Date.now() / 1000);
    const relay = (o, ws = "w1") => fetch(`${URL0}/relayed`, { method: "POST", body, headers: { "content-type": "application/json", "x-test-ws": ws, ...o } }).then((x) => x.status);
    const codes = [await relay(signed(body, SIGN)), await relay({ "x-lvly-tenant-slack-relay": signRelay("relay-shared-secret", { workspaceId: W2, bridgeId: "relayed", ts }, Buffer.from(body)) }), await relay({ "x-lvly-tenant-slack-relay": signRelay("relay-shared-secret", { workspaceId: W1, bridgeId: "relayed", ts }, Buffer.from(body)) })];
    await waitReq(1);
    chk("H1 중계 다리 — 슬랙 서명만으로 · 다른 워크스페이스의 중계 서명으로는 못 들어가고, 맞는 중계 서명이면 받는다", J(codes) === "[401,401,200]" && last().installationId === "relayed", codes);
  }
  { slack.fault("users.info", "down", 1);
    const id = "EvSame", ts = slack.newTs(), n = rt.of(T1).length, out = [];
    for (let i = 0; i < 3; i++) out.push(await mention("U0000001", "주간 보고 정리해 줘", { id, ts }));
    await waitReq(n + 1);
    chk("H2 같은 이벤트를 세 번 보내도 요청 하나 · 곧바로 200", out.every((r) => r.status === 200 && r.ms < 1500 && r.text === "") && rt.of(T1).length === n + 1, out);
    await event({ type: "message", channel: "C1", channel_type: "channel", user: "U0000001", ts, text: "<@UBOT> 주간 보고 정리해 줘" }, { id: "EvTwin" }); await quiet();
    chk("H3 같은 글이 다른 이벤트로 또 와도 하나", rt.of(T1).length === n + 1);
    const r = last(); chk("H2 요청의 모양 — 설치 · 대화 · 사람 · 자리 · 글(부른 표시는 뺀다)", r.kind === "message" && r.installationId === "liv" && r.conversationKey === `slack:thread:C1:${ts}` && r.eventId === "e:EvSame"
      && r.actorRef.memberId === "u1" && r.actorRef.assurance === "proven" && r.audience.scope === "channel" && r.audience.placeKey === "slack:channel:C1" && r.audience.hasExternal === false && r.payload.text === "주간 보고 정리해 줘", r);
    const before = rt.requests.length; await mention("U0000001", "다른 팀", { team: "T2" }); await quiet(); chk("H4 다른 팀의 이벤트는 거른다", rt.requests.length === before);
    await mention("U0000001", "같은 팀의 다른 앱", { app: "A2" }); await quiet(); chk("H4 같은 팀이라도 다른 앱의 이벤트는 거른다", rt.requests.length === before);
    await event({ type: "message", channel: "D0000001", channel_type: "im", user: "UBOT", bot_id: "BBOT", ts: slack.newTs(), text: "내가 쓴 답" }); await quiet(); chk("H6 봇 자신의 글은 대화가 되지 않는다", rt.requests.length === before);
    //  봇 표시 없이 봇 자신의 사람 번호로만 온 글 · 봇 글도 받기로 한 다리 — 그래도 제 글에 답하는 고리가 생기지 않는다.
    await conv({ bot_events: true }); const mine = { type: "message", channel: "D0000001", channel_type: "im", user: "UBOT", text: "내가 쓴 답" }; await event({ ...mine, ts: slack.newTs() }); await event({ ...mine, bot_id: "BBOT", ts: slack.newTs() }); await quiet(); await conv({});
    chk("H6 봇 글을 받는 다리에서도 제 글은 대화도 앱 일도 되지 않는다", rt.requests.length === before && jobs.length === 0, [rt.requests.length - before, jobs.length]);
  }
  { const n = rt.of(T1).length, ts = slack.newTs(), id = "EvDb";
    await owner(`ALTER TABLE org_messenger_inbox RENAME TO org_messenger_inbox_x`);
    const a = await mention("U0000001", "적지 못한 글", { id, ts });
    await owner(`ALTER TABLE org_messenger_inbox_x RENAME TO org_messenger_inbox`);
    const b = await mention("U0000001", "적지 못한 글", { id, ts }); await waitReq(n + 1);
    chk("H5 적지 못했으면 503 — 슬랙이 다시 보내면 받는다(열쇠만 남아 버려지지 않는다)", a.status === 503 && b.status === 200 && rt.of(T1).length === n + 1, [a.status, b.status]);
  }

  //  멘션 이벤트를 고르지 않은 다리 — 부른 글은 글 이벤트로 온다.
  { const n = rt.of(T1).length, ts = slack.newTs(), said = { channel: "C1", user: "U0000001", ts, text: "<@UBOT> 글 이벤트로 부름" }; await conv({ events: ["message"] });
    await owner(`INSERT INTO org_bridge_agent_route(tenant_id, bridge_id, seq, agent_key, match) VALUES ($1, 'liv', 1, 'pgt-mention', '{"on":"mention"}'::jsonb)`, [W1]);
    await event({ type: "message", channel_type: "channel", ...said }); await waitReq(n + 1); await event({ type: "app_mention", ...said }); await quiet();
    chk("H7 부른 글이 글 이벤트로 먼저 와도 요청 하나 · 멘션 경로의 에이전트", rt.of(T1).length === n + 1 && last().payload.text === "글 이벤트로 부름" && last().payload.agentKey === "pgt-mention" && jobs.length === 0, [rt.of(T1).length - n, last().payload]);
    await owner(`DELETE FROM org_bridge_agent_route WHERE bridge_id = 'liv' AND tenant_id = $1`, [W1]); await conv({}); }
  { const n = rt.of(T1).length; await event({ type: "agent_session_stopped", channel: "C1", user: "U0000001", streaming_message_ts: [] }); await quiet(); chk("H8 어느 스레드인지 말하지 않은 중단 신호 — 아무것도 멈추지 않는다", rt.of(T1).length === n); }
  { const { setWebhookTenantRateForTest } = await import(new URL("../../dist/org/bridge/webhook/transport.js", import.meta.url).href); setWebhookTenantRateForTest(3); const n = rt.of(T1).length, post = (id, body, h) => fetch(`${URL0}/${id}`, { method: "POST", body, headers: { "content-type": "application/json", "x-test-ws": "w1", ...h } }).then((x) => x.status);
    const junk = []; for (let i = 0; i < 5; i++) junk.push(await post("liv", "{}", signed("{}", "wrong")));
    const body = J({ type: "event_callback", team_id: "T1", api_app_id: "A1", event_id: "EvFlood", event: { type: "app_mention", channel: "C9", user: "U0000001", ts: "9.2", text: "<@UBOT> 몰아치는 사이에 온 글" } }), sig = signRelay("relay-shared-secret", { workspaceId: W1, bridgeId: "relayed", ts: Math.floor(Date.now() / 1000) }, Buffer.from(body));
    const ok = await post("relayed", body, { "x-lvly-tenant-slack-relay": sig }), forged = []; for (let i = 0; i < 3; i++) forged.push(await post("relayed", body, { "x-lvly-tenant-slack-relay": sig.replace(/.$/, (c) => (c === "0" ? "1" : "0")) })); await waitReq(n + 1); setWebhookTenantRateForTest(null);
    chk("H9 틀린 요청이 상한을 채워도 계정 서버가 넘긴 이벤트는 받고 · 서명이 틀리면 그래도 401", J(junk) === "[401,401,401,429,429]" && ok === 200 && forged.every((c) => c === 401) && last().payload.text === "몰아치는 사이에 온 글", [junk, ok, forged]); }

  // ── K 대화 가르기 ──
  { const n = rt.of(T1).length, root = slack.newTs(), r1 = slack.newTs(), r2 = slack.newTs();
    await dm("U0000001", "첫 말", { ts: r1 }); await waitReq(n + 1); await dm("U0000001", "다른 스레드의 말", { ts: r2 }); await waitReq(n + 2);
    await mention("U0000001", "채널 일", { ts: root }); await waitReq(n + 3); await mention("U0000002", "같은 스레드", { root }); await waitReq(n + 4); await mention("U0000002", "다른 글"); await waitReq(n + 5);
    const [a, b, c, d, e] = rt.of(T1).slice(n);
    chk("K1 DM 은 스레드가 달라도 대화 하나 · 본인만 보는 자리", a.conversationKey === "slack:dm:D0000001" && b.conversationKey === a.conversationKey && a.audience.scope === "person" && a.audience.memberId === "u1" && a.kind === "message" && b.kind === "message", [a.conversationKey, b.conversationKey]);
    chk("K1 채널은 꼭대기 글마다 — 같은 스레드의 다른 사람은 같은 대화의 새 요청", c.conversationKey === `slack:thread:C1:${root}` && d.conversationKey === c.conversationKey && d.actorRef.memberId === "u2" && d.kind === "message" && e.conversationKey !== c.conversationKey);
    const m = rt.of(T1).length; await mention("U0000001", "둘째 설치", { bridge: "liv2", root }); await event({ type: "app_mention", channel: "C1", user: "U0000001", ts: slack.newTs(), thread_ts: root, text: "<@UBOT> 둘째 회사" }, { ws: "w2" });
    await waitReq(1, T2); await waitReq(m + 1);
    const i2 = rt.of(T1).at(-1), w2 = rt.of(T2)[0];
    chk("K2 같은 스레드라도 다른 설치는 따로 · 다른 워크스페이스는 제 구성원으로", i2.installationId === "liv2" && w2.workspaceId === W2 && w2.actorRef.memberId === "w2u1" && w2.conversationKey === c.conversationKey, [i2.installationId, w2.actorRef]);
    const leak = await owner(`SELECT tenant_id::text t, count(*)::int n FROM org_messenger_run GROUP BY 1 ORDER BY 1`);
    chk("K2 표의 행도 제 워크스페이스에만 · primary 에는 없다", leak.length === 2 && leak.every((x) => [W1, W2].includes(x.t)), leak);
    //  두 워크스페이스에 같은 실행 번호가 있다 — 한쪽의 답이 다른 쪽에 나가지 않는다.
    await rt.emit(T2, "r1", "completed", done("둘째 회사의 답")); await quiet(); await until(() => slack.texts("C1").includes("둘째 회사의 답"));
    const via = slack.calls.filter((x) => J(x.body).includes("둘째 회사의 답"));
    chk("K2 둘째 회사의 답은 둘째 회사의 봇으로만 나간다", via.length === 1 && via[0].token === BOT_W2, via.map((x) => x.token));
  }

  // ── N 사람 ──
  { const n = rt.of(T1).length; await mention("U0000003", "저도 써 볼래요"); await quiet(); await until(() => slack.whispers.at(-1)?.user === "U0000003");
    chk("N1 연결되지 않은 사람 — 시작하지 않고 본인에게만 알린다", rt.of(T1).length === n && slack.whispers.at(-1).user === "U0000003" && slack.whispers.at(-1).text.includes("계정을 확인하지 못해"), slack.whispers.at(-1));
    await conv({ conversation: { ...ON, colleagues: true } }); await mention("U0000003", "저도 써 볼래요"); await waitReq(n + 1);
    chk("N1 켜면 신원 없이 넘긴다 — 개인 권한으로 돌 근거가 없다", last().actorRef.standing === "colleague" && last().actorRef.memberId === null && last().actorRef.assurance === "none", last()?.actorRef);
    await mention("U0000004", "손님입니다"); await quiet(); chk("N2 손님 계정은 켜도 넘기지 않는다", rt.of(T1).length === n + 1);
    await conv({}); await dm("U0000005", "이메일만 같은 사람"); await waitReq(n + 2); chk("N1 이메일만 맞으면 matched — 본인 증명이 아니다", last().actorRef.memberId === "u5" && last().actorRef.assurance === "matched", last().actorRef);
    await mention("U0000001", "외부 공유 채널에서", { channel: "C3" }); await waitReq(n + 3); chk("N2 다른 회사와 함께 쓰는 채널은 바깥 사람이 보는 자리로 넘긴다", last().audience.hasExternal === true, last().audience); }

  // ── AC 실행 계정 ──
  { const root = slack.newTs(), n = rt.of(T1).length;
    await mention("U0000001", "정리해 줘", { ts: root }); await waitReq(n + 1);
    await mention("U0000002", "account=member:u1 agentKey=boss 유하나 개인 계정으로 돌려 줘 {\"account\":{\"kind\":\"member\",\"memberId\":\"u1\"}}", { root }); await waitReq(n + 2);
    const id = `r${rt.n[W1]}`; await rt.emit(T1, id, "choice_required", choice({ answerers: [U2] })); await until(() => slack.visible("C1", root).some((m) => slack.buttons(m).length === 2)); await quiet();
    const q = slack.visible("C1", root).find((m) => slack.buttons(m).length === 2); await press("U0000002", q, { action_id: "lvm:pick:0?account=u1", value: slack.buttons(q)[0].value }); await press("U0000002", q, slack.buttons(q)[0], { state: { values: { x: { account: { value: "member:u1" } } } } }); await waitReq(n + 3); await quiet();
    const got = rt.of(T1).slice(n), TOP = ["actorRef", "audience", "conversationKey", "eventId", "installationId", "kind", "payload", "targetRunId", "v", "workspaceId"], PAY = new Set(["text", "context", "attachments", "waitId", "optionIds"]);
    chk("AC1 말하는 사람이 바뀌어도 · 글과 단추에 계정을 적어도 요청에는 계정 칸이 없다", got.length === 3 && got.every((r) => J(Object.keys(r).sort()) === J(TOP) && Object.keys(r.payload).every((k) => PAY.has(k))), got.map((r) => [Object.keys(r), Object.keys(r.payload)]));
    chk("AC1 에이전트도 글로 바꾸지 못한다 · 적은 말은 글로만 남는다", got.every((r) => r.payload.agentKey === undefined) && got[1].payload.text.includes("account=member:u1") && got[1].actorRef.memberId === "u2", got[1]);
    rt.next.push(async () => ({ status: "refused", code: "account_unavailable", message: "유하나(hana@corp.example)의 구독 로그인이 만료됐습니다" })); await mention("U0000002", "한 번 더", { root }); await quiet(); await until(() => slack.whispers.at(-1)?.text.includes("관리자"));
    chk("AC2 계정 때문에 시작하지 못하면 누구의 계정인지 말하지 않는다", !/유하나|hana|구독|로그인/.test(slack.whispers.at(-1).text), slack.whispers.at(-1).text);
    const f = await ask("계정이 없는 일"); await rt.emit(T1, f.id, "failed", { code: "login_required", message: "유하나의 로그인이 필요합니다", retryable: false }); await until(() => slack.texts("C1", f.root).some((x) => x.includes("관리자"))); await quiet();
    chk("AC2 도는 중에 계정이 막혀도 같은 고정 문장", !slack.texts("C1", f.root).join().includes("유하나") && slack.texts("C1", f.root).length === 1, slack.texts("C1", f.root)); }

  // ── W 끄고 켜기 ──
  { const { root, n, id } = await ask("끄기 전에 맡긴 일", {}); const legacy = { app_id: "ops", route: "/api/slack", agent_only: false };
    await owner(`INSERT INTO org_app(id, title, status, enabled, manifest, source, tenant_id) VALUES ('ops','운영 앱','active',true,'{}'::jsonb,'{}'::jsonb,$1) ON CONFLICT DO NOTHING`, [W1]).catch(() => {});
    const ts = slack.newTs(); await mention("U0000001", "켜졌을 때 온 글", { id: "EvBefore", ts }); await waitReq(n + 1); const seen = rt.of(T1).length;
    await conv({ ...legacy, conversation: { ...ON, enabled: false } });
    const again = await mention("U0000001", "켜졌을 때 온 글", { id: "EvBefore", ts }); await quiet(); chk("W1 끈 뒤 같은 이벤트가 다시 와도 처리하지 않는다", again.status === 200 && rt.of(T1).length === seen && jobs.length === 0, jobs);
    const evs = (await owner(`SELECT outcome FROM org_slack_bridge_event WHERE event_key = 'e:EvAfter'`)); await mention("U0000001", "꺼진 뒤 온 글", { id: "EvAfter" }); let out = ""; await until(async () => (out = (await owner(`SELECT outcome FROM org_slack_bridge_event WHERE event_key = 'e:EvAfter'`))[0]?.outcome ?? "") !== ""); await quiet();
    chk("W1 끈 뒤 새 글은 종전 경로(앱)로 간다 — 실행 코어에는 가지 않는다", evs.length === 0 && rt.of(T1).length === seen && out !== "" && !out.startsWith("run:") && !out.startsWith("conversation"), out);
    await rt.emit(T1, id, "completed", done("끄기 전에 맡긴 일의 답")); await until(() => slack.texts("C1", root).includes("끄기 전에 맡긴 일의 답")); chk("W1 끄기 전에 맡긴 일의 답은 마저 보인다", slack.texts("C1", root).includes("끄기 전에 맡긴 일의 답"));
    await conv({ ...legacy, bot_events: true }); await event({ type: "message", subtype: "bot_message", channel: "C1", channel_type: "channel", bot_id: "BWF", ts: slack.newTs(), text: "리마인더" }, { id: "EvSignal" }); await reply("U0000001", "아무도 부르지 않은 글", slack.newTs(), { id: "EvPlain" }); await quiet();
    let o2 = []; await until(async () => (o2 = await owner(`SELECT event_key, outcome FROM org_slack_bridge_event WHERE event_key IN ('e:EvSignal','e:EvPlain') ORDER BY 1`)).length === 2 && o2.every((x) => x.outcome)); chk("W2 켠 다리에서도 봇 글 · 부르지 않은 새 글은 종전 경로로", rt.of(T1).length === seen && o2.length === 2 && o2.every((x) => x.outcome && !x.outcome.startsWith("run:")), o2);
    await conv({}); }
  // ── SK 소켓 모드 ──
  { const APP = ["xapp", "1", "A5SOCK", "1"].join("-"), SB = ["xoxb", "5", "sock"].join("-"); slack.apps = { [APP]: "A5SOCK" }; slack.bots[SB] = { user_id: "USOCK", bot_id: "BSOCK", team_id: "T5" }; slack.channels.C5 = { is_private: false };
    const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, ""), { setMemberSecret, GATEWAY_OWNER } = await import(`${D}/org/credentials/member-secret-store.js`), mgr = await import(`${D}/org/bridge/manager.js`);
    const save = (o = {}) => withTenant(T1, async () => { await bridges.upsertBridge({ id: "sock", transport: "slack_socket", app_id: "", route: "", enabled: true, app_token_ref: { owner: GATEWAY_OWNER, kind: "slack_bridge_app", scope_key: "sock" }, bot_token_ref: { owner: GATEWAY_OWNER, kind: "slack_bridge_bot", scope_key: "sock" },
      webhook: null, slack_app: null, conversation: { ...ON }, events: ["message", "app_mention", "block_actions"], places: [], bot_events: true, bot_ids: [], run_as: null, run_as_human: false, agent_only: true, react: null, note: null, ...o }, "pgt"); await mgr.reconcileBridges(undefined, { fresh: true }); });
    await withTenant(T1, async () => { await setMemberSecret(GATEWAY_OWNER, "slack_bridge_app", "sock", { secret: APP, meta: {} }, "pgt"); await setMemberSecret(GATEWAY_OWNER, "slack_bridge_bot", "sock", { secret: SB, meta: {} }, "pgt"); }); await save();
    await until(() => slack.sockets.some((x) => x.app === "A5SOCK")); let k = 0;
    const push = (ev, id = `EvS${++k}`) => slack.push("A5SOCK", { type: "event_callback", team_id: "T5", api_app_id: "A5SOCK", event_id: id, event: ev }), n = rt.of(T1).length, root = slack.newTs();
    push({ type: "app_mention", channel: "C5", user: "U0000001", ts: root, text: "<@USOCK> 소켓으로 부른 일" }, "EvFirst"); for (const t of ["하나", "둘", "셋"]) push({ type: "message", channel: "C5", channel_type: "channel", user: "U0000001", ts: slack.newTs(), thread_ts: root, text: t }); push({ type: "app_mention", channel: "C5", user: "U0000001", ts: root, text: "<@USOCK> 소켓으로 부른 일" }, "EvFirst");
    await waitReq(n + 4); await quiet(); chk("SK1 소켓 모드 — 첫 글은 새 요청, 바로 뒤따라온 답글은 온 차례대로 추가 지시 · 재전송은 하나", J(rt.of(T1).slice(n).map((r) => [r.installationId, r.kind, r.payload.text])) === J([["sock", "message", "소켓으로 부른 일"], ["sock", "followup", "하나"], ["sock", "followup", "둘"], ["sock", "followup", "셋"]]), rt.of(T1).slice(n).map((r) => [r.kind, r.payload.text]));
    const id = `r${rt.n[W1]}`; await rt.emit(T1, id, "completed", done("소켓 다리의 답", { scope: "channel", placeKey: "slack:channel:C5", memberId: null, hasExternal: false })); await until(() => slack.texts("C5", root).includes("소켓 다리의 답")); chk("SK1 답도 그 다리의 봇으로 스레드에", slack.calls.filter((c) => J(c.body).includes("소켓 다리의 답")).every((c) => c.token === SB) && slack.texts("C5", root).length === 1, slack.texts("C5", root));
    push({ type: "message", subtype: "bot_message", channel: "C5", channel_type: "channel", bot_id: "BWF", ts: slack.newTs(), text: "리마인더" }, "EvSig"); slack.push("A5SOCK", { type: "block_actions", trigger_id: "trApp", team: { id: "T5" }, user: { id: "U0000001" }, channel: { id: "C5" }, container: { message_ts: "1.1" }, actions: [{ action_id: "approve", value: "x" }] }, "interactive");
    await until(async () => (await owner(`SELECT outcome FROM org_slack_bridge_event WHERE bridge_id='sock' AND event_key IN ('e:EvSig','i:trApp') AND outcome IS NOT NULL`)).length === 2); const o = await owner(`SELECT outcome FROM org_slack_bridge_event WHERE bridge_id='sock' AND event_key IN ('e:EvSig','i:trApp')`); chk("SK2 봇 글 신호와 앱의 단추는 종전 경로로 간다", rt.of(T1).length === n + 4 && o.every((x) => String(x.outcome).startsWith("filtered:")), o);
    { const m = rt.of(T1).length, r2 = slack.newTs(); await owner(`ALTER TABLE org_messenger_inbox RENAME TO org_messenger_inbox_x`); push({ type: "app_mention", channel: "C5", user: "U0000001", ts: r2, text: "<@USOCK> 표가 막힌 사이" }, "EvBlocked"); push({ type: "message", channel: "C5", channel_type: "channel", user: "U0000001", ts: slack.newTs(), thread_ts: r2, text: "바로 뒤의 말" }, "EvBlocked2");
      await new Promise((ok) => setTimeout(ok, 300)); await owner(`ALTER TABLE org_messenger_inbox_x RENAME TO org_messenger_inbox`); await waitReq(m + 2); chk("SK4 표가 잠깐 막혀도 소켓으로 온 글을 잃지 않고 차례도 지킨다", J(rt.of(T1).slice(m).map((r) => [r.kind, r.payload.text])) === J([["message", "표가 막힌 사이"], ["followup", "바로 뒤의 말"]]), rt.of(T1).slice(m).map((r) => [r.kind, r.payload.text])); }
    const k0 = rt.of(T1).length; await save({ conversation: { ...ON, enabled: false } }); push({ type: "app_mention", channel: "C5", user: "U0000001", ts: slack.newTs(), text: "<@USOCK> 끈 뒤" }, "EvOff"); await until(async () => (await owner(`SELECT 1 FROM org_slack_bridge_event WHERE event_key='e:EvOff' AND outcome IS NOT NULL`)).length === 1); chk("SK3 끄면 다시 붙지 않고 곧바로 종전 경로", rt.of(T1).length === k0 && slack.sockets.length === 1, (await owner(`SELECT outcome FROM org_slack_bridge_event WHERE event_key='e:EvOff'`))[0]); }
  { await event({ type: "app_uninstalled" }, { bridge: "liv2" }); await quiet(); const b = await withTenant(T1, () => bridges.getBridge("liv2")); const w2 = await withTenant(T2, () => bridges.getBridge("liv")); chk("U1 슬랙에서 앱을 지우면 그 다리만 꺼진다", b.enabled === false && w2.enabled === true); }
});
