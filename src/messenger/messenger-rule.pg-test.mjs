// 슬랙 호출 규칙의 기간 · 제외일 · 하루 횟수가 실제 수신에서 지켜지는지 확인한다(#6933). 실제 Postgres 필요. 준비와 조건은 test-world.mjs.
//    npm run build && ITEMS_DATABASE_URL=... node src/messenger/messenger-rule.pg-test.mjs
//  이게 틀리면: 쉬는 날로 정한 날에도 에이전트가 답하고, 하루 횟수를 넘겨 돌고, 걸린 글이 다른 담당에게 새거나 아무 말 없이 사라진다.
import { flowTest, J, until } from "./test-world.mjs";

await flowTest("mrule", async ({ chk, slack, rt, owner, T1, W1, connectRuntime, withTenant, event, mention, reply, waitReq, quiet, conv, done }) => {
  connectRuntime(rt);
  await conv({ bot_events: true });
  const dist = (p) => import(new URL("../../dist/" + p, import.meta.url).href), { orgTimezone } = await dist("org/timezone.js");
  const zone = await withTenant(T1, () => orgTimezone()), day = (ms) => new Date(Date.now() + ms).toLocaleDateString("sv-SE", { timeZone: zone }), today = [day(0), day(600_000)].filter((d, i, a) => a.indexOf(d) === i);
  await owner("INSERT INTO agent(tenant_id,key,name,sponsor_member,created_by,stage) VALUES ($1,'editor','편집','u1','u1','working'),($1,'wide','다른 담당','u1','u1','working')", [W1]);
  // 배포 중에는 새 판이 새 칸을 만들기 전의 표로 먼저 돈다 — 그때도 받은 글을 잃지 않는다.
  await owner("ALTER TABLE org_messenger_inbox DROP COLUMN agent_key, DROP COLUMN route_seq, DROP COLUMN IF EXISTS route_uid"); await owner("ALTER TABLE org_bridge_agent_route DROP COLUMN rule, DROP COLUMN IF EXISTS uid");
  await owner("INSERT INTO org_bridge_agent_route(tenant_id,bridge_id,seq,agent_key,match) VALUES ($1,'liv',1,'editor','{\"on\":\"mention\"}')", [W1]);
  await mention("U0000001", "안녕하세요", { id: "EvOld1" }); await waitReq(1);
  chk("R0 새 칸이 없는 표에서도 요청을 받는다", rt.of(T1).at(-1)?.payload.agentKey === "editor", rt.of(T1));
  await rt.emit(T1, "r1", "completed", done("끝")); await quiet();
  await owner("ALTER TABLE org_messenger_inbox ADD COLUMN agent_key TEXT, ADD COLUMN route_seq INT, ADD COLUMN route_uid TEXT"); await owner("ALTER TABLE org_bridge_agent_route ADD COLUMN rule JSONB, ADD COLUMN uid TEXT NOT NULL DEFAULT gen_random_uuid()::text");
  /** 앞의 좁은 규칙(편집)과 뒤의 넓은 규칙(다른 담당), 봇 글로 시작하는 업무 하나. rule 은 앞 규칙과 업무에 붙인다. */
  const route = async (rule) => {
    await owner("DELETE FROM org_bridge_agent_route WHERE tenant_id=$1", [W1]); await owner("DELETE FROM org_messenger_inbox WHERE tenant_id=$1", [W1]);
    for (const [seq, agent, match, routine, r] of [[1, "editor", { on: "mention", text_has: "정리" }, null, rule], [2, "wide", { on: "mention" }, null, null], [3, "editor", { on: "message", from_bot: true, bots: ["BREMIND"], text_has: "정리" }, "digest", rule]])
      await owner("INSERT INTO org_bridge_agent_route(tenant_id,bridge_id,seq,agent_key,match,routine,created_by,rule) VALUES ($1,'liv',$2,$3,$4::jsonb,$5,'boss',$6::jsonb)", [W1, seq, agent, J(match), routine, r && J(r)]);
  };
  const outcome = async (k) => { let v; await until(async () => (v = (await owner("SELECT outcome FROM org_messenger_inbox WHERE event_key=$1 AND tenant_id=$2", [`e:${k}`, W1]))[0]?.outcome), 4000); return v ?? ""; };
  const bot = (ts, id) => event({ type: "message", subtype: "bot_message", channel: "C1", channel_type: "channel", bot_id: "BREMIND", ts, text: "정리 시작" }, { id });
  const asked = () => rt.of(T1).length, close = async () => { for (let i = 1; i <= (rt.n[W1] ?? 0); i++) await rt.emit(T1, `r${i}`, "completed", done("끝")).catch(() => undefined); await quiet(); };

  { await route({ exceptions: today }); const n = asked(), w = slack.whispers.length, ts = slack.newTs(); await mention("U0000001", "정리해 줘", { ts, id: "EvD1" }); const o = await outcome("EvD1"); await quiet();
    chk("R1 제외일에는 시작하지 않고 부른 사람에게만 까닭을 알린다", asked() === n && slack.whispers.length === w + 1 && /«편집»/.test(slack.whispers.at(-1).text) && /제외한 날/.test(slack.whispers.at(-1).text) && o.startsWith("filtered:") && slack.texts("C1", ts).length === 0, [asked() - n, slack.whispers.slice(w), o]);
    chk("R1 뒤에 있는 넓은 규칙의 담당에게 새지 않는다", rt.of(T1).every((r) => r.payload.agentKey !== "wide"));
    await mention("U0000001", "안녕하세요", { id: "EvD2" }); await waitReq(n + 1); chk("R1 다른 규칙의 요청은 그대로 받는다", rt.of(T1).at(-1)?.payload.agentKey === "wide", rt.of(T1).at(-1)?.payload); await close();
    const a = slack.newTs(), k = rt.works.length; await bot(a, "EvD3"); const oo = await outcome("EvD3"); await until(() => slack.texts("C1", a).length > 0, 3000); await quiet();
    chk("R2 봇 글로 시작하는 업무도 쉬고, 까닭을 그 스레드에 한 번 남긴다", rt.works.length === k && slack.texts("C1", a).length === 1 && /시작하지 않았어요.*제외한 날/.test(slack.texts("C1", a)[0]) && oo.startsWith("filtered:"), [rt.works.length - k, slack.texts("C1", a), oo]); }

  { await route({ active_window: { start: new Date(Date.now() + 86_400_000).toISOString(), end: new Date(Date.now() + 2 * 86_400_000).toISOString() } }); const n = asked(), w = slack.whispers.length; await mention("U0000001", "정리해 줘", { id: "EvW1" }); await outcome("EvW1"); await quiet();
    chk("R3 시작 전이면 언제부터 부를 수 있는지 알린다", asked() === n && /\d+월 \d+일 \d\d:\d\d부터/.test(slack.whispers.slice(w)[0]?.text ?? ""), slack.whispers.slice(w)); }

  { await route({ daily_limit: 1 }); const n = asked(), w = slack.whispers.length, root = slack.newTs(); await mention("U0000001", "정리해 줘", { ts: root, id: "EvL1" }); await waitReq(n + 1); await quiet();
    await mention("U0000002", "정리 하나 더", { id: "EvL2" }); const o = await outcome("EvL2"); await quiet();
    chk("R4 하루 횟수를 다 쓰면 새로 시작하지 않는다", asked() === n + 1 && o.startsWith("filtered:") && /24시간에 1번까지/.test(slack.whispers.slice(w)[0]?.text ?? ""), [asked() - n, o, slack.whispers.slice(w)]);
    await reply("U0000001", "첫 부분만 고쳐 줘", root, { id: "EvL3" }); await waitReq(n + 2);
    chk("R4 하던 일에 덧붙이는 말은 막지 않는다", rt.of(T1).at(-1)?.kind === "followup" && rt.of(T1).at(-1).payload.text.includes("첫 부분"), rt.of(T1).at(-1)); await close(); }

  { await route({ daily_limit: 1 }); const n = asked(); await Promise.all(["EvB1", "EvB2", "EvB3"].map((id, i) => mention(i ? "U0000002" : "U0000001", "정리해 줘", { id }))); for (const id of ["EvB1", "EvB2", "EvB3"]) await outcome(id); await quiet();
    chk("R5 함께 온 글도 횟수를 넘겨 시작하지 않는다", asked() === n + 1, asked() - n); await close(); }

  { const { setAgentRoutes } = await dist("org/bridge/agent.js"), front = { agent: "editor", match: { on: "mention", text_has: "급한" } }, back = { agent: "editor", match: { on: "mention" } };
    const order = (...list) => withTenant(T1, () => setAgentRoutes("liv", list, "boss")), send = async (id, text) => { await mention("U0000001", text, { id }); const o = await outcome(id); await close(); return o; };
    await route(null); await order(front, back); await owner("UPDATE org_bridge_agent_route SET rule='{\"daily_limit\":1}' WHERE tenant_id=$1 AND seq=2", [W1]);
    const urgent = [await send("EvM1", "급한 일"), await send("EvM2", "급한 일 하나 더")]; await order(back); const first = await send("EvM3", "정리해 줘");
    chk("R7 앞 규칙을 지워 차례가 당겨져도 그 규칙이 쓴 횟수를 물려받지 않는다", [...urgent, first].every((o) => o.startsWith("run:")), [urgent, first]);
    await order(front, back); const more = await send("EvM4", "하나 더 정리해 줘"), other = await send("EvM5", "급한 일 또");
    chk("R7 차례가 바뀌어도 자기가 쓴 횟수는 이어 센다 — 한도보다 더 시작하지 않는다", more.startsWith("filtered:") && other.startsWith("run:"), [more, other]); }

  { await route(null); const n = asked(); await mention("U0000001", "정리해 줘", { id: "EvN1" }); await waitReq(n + 1);
    chk("R6 정한 것이 없는 종전 규칙은 그대로 받는다", rt.of(T1).at(-1)?.payload.agentKey === "editor", rt.of(T1).at(-1)?.payload); await close(); }
});
