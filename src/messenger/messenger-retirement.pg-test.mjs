// 공용 봇에서 일부 담당이 물러날 때 두 규칙만 중단하는지 실제 수신 경로와 격리된 두 웍스로 확인한다.
import { flowTest, J, until } from "./test-world.mjs";

await flowTest("mos", async ({
  chk, slack, rt, jobs, owner, T1, W1, W2, connectRuntime, withTenant, event, mention, waitReq, quiet, conv,
}) => {
  connectRuntime(rt);
  slack.channels.C0000001 = { is_private: false };
  await conv({ bot_events: true });
  const dist = p => import(new URL("../../dist/" + p, import.meta.url));
  const { retireAgentRoutes, dutiesOfAgent } = await dist("v6/record/duties.js");
  const { agentRoutesOf, routesOfAgent, setAgentRoutes } = await dist("org/bridge/agent.js");
  const { withTx } = await dist("db/client.js");
  const atHome = fn => withTenant(T1, fn);
  const bot = (text, ts, id) => event({ type: "message", subtype: "bot_message", channel: "C0000001",
    channel_type: "channel", bot_id: "BREMIND", ts, text }, { id });
  const specs = [
    { agent: "former", match: { on: "message", places: ["C0000001"], from_bot: true, bots: ["BREMIND"], text_has: "스크럼" }, routine: "scrum" },
    { agent: "former", match: { on: "mention", text_has: "스크럼" }, routine: "scrum" },
    { agent: "next", match: { on: "message", places: ["C0000001"], from_bot: true, bots: ["BREMIND"], text_has: "정리" }, routine: "summary" },
  ];
  for (const [tenant, key, stage] of [[W1, "former", "retired"], [W1, "next", "working"], [W2, "former", "working"]]) {
    await owner("INSERT INTO agent(tenant_id,key,name,sponsor_member,created_by,stage) VALUES ($1,$2,$2,'u1','u1',$3)", [tenant, key, stage]);
  }
  // 예전 버전에서 담당이 먼저 물러난 뒤 호출 규칙만 켜져 있는 상태를 만든다.
  for (const tenant of [W1, W2]) {
    let seq = 0;
    for (const s of specs) {
      await owner(`INSERT INTO org_bridge_agent_route(tenant_id,bridge_id,seq,agent_key,match,routine,enabled)
        VALUES ($1,'liv',$2,$3,$4::jsonb,$5,true)`, [tenant, ++seq, s.agent, J(s.match), s.routine]);
    }
  }
  const routed = await atHome(() => routesOfAgent("former"));
  const denied = await atHome(() => setAgentRoutes("liv", specs, "u1")).then(() => false, e => e.status === 409);
  chk("물러난 담당을 켜려 해도 기존 다리 규칙이 손상되지 않는다", denied && (await atHome(() => agentRoutesOf("liv"))).length === 3);
  chk("이미 물러난 담당의 두 규칙은 조회할 때부터 꺼진 상태다", routed.length === 2 && routed.every(r => !r.enabled));
  const t = slack.newTs();
  await bot("스크럼", t, "EvOld");
  await mention("U0000001", "스크럼", { id: "EvOldMention" });
  await quiet();
  const noCall = () => !rt.works.length && !rt.requests.length && !jobs.length && !slack.texts("C0000001", t).length;
  chk("옛 자동 호출과 지정 멘션을 다른 담당이나 앱으로 넘기거나 실패 답을 내지 않는다", noCall());

  const retire = () => atHome(() => withTx(db => retireAgentRoutes({
    all: async (sql, params) => (await db.query(sql, params)).rows,
  }, "former")));
  chk("중단은 해당 웍스의 해당 담당에게만 한 번 적용한다", await retire() === 2 && await retire() === 0);
  const others = await owner("SELECT enabled FROM org_bridge_agent_route WHERE tenant_id=$1 AND agent_key='former'", [W2]);
  chk("다른 웍스의 같은 이름 규칙은 보존한다", others.length === 2 && others.every(r => r.enabled));
  const bridges = await owner("SELECT enabled FROM org_slack_bridge WHERE tenant_id=$1 AND id='liv'", [W1]);
  chk("같은 공용 봇은 계속 켜져 있다", bridges[0]?.enabled === true);

  await owner("UPDATE agent SET stage='working' WHERE tenant_id=$1 AND key='former'", [W1]);
  const duties = (await atHome(() => dutiesOfAgent("former"))).filter(d => d.key.startsWith("slack:"));
  const saved = await atHome(() => setAgentRoutes("liv", specs.map(s => ({ ...s, enabled: s.agent !== "former" })), "u1"));
  chk("공용 봇 설정을 다시 저장해도 중단한 경로의 이유를 보존한다", saved.filter(r => r.retired).length === 2);
  chk("복귀해도 중단한 호출 두 건은 담당 이력에 꺼진 채로 남는다", duties.length === 2 && duties.every(d => !d.on));
  await bot("스크럼", slack.newTs(), "EvBack");
  await mention("U0000001", "스크럼", { id: "EvBackMention" });
  await quiet();
  chk("승계 전에 일반 대화로 빠지지 않는다", noCall());

  await bot("정리", slack.newTs(), "EvIndependent");
  await until(() => rt.works.length >= 1, 5000); await quiet();
  chk("같은 봇의 다른 담당 업무는 한 번 접수된다", rt.works.length === 1 && rt.works[0].agentKey === "next" && rt.works[0].routine === "summary");
  await mention("U0000001", "안녕하세요", { id: "EvChat" }); await waitReq(1);
  chk("공용 봇의 일반 대화도 유지한다", rt.requests.length === 1 && !rt.requests[0].payload.agentKey);

  await atHome(() => setAgentRoutes("liv", specs.map(r => ({ ...r, agent: "next" })), "u1"));
  await bot("스크럼", t, "EvOld");
  const nextTs = slack.newTs();
  await bot("스크럼", nextTs, "EvNew");
  await bot("스크럼", nextTs, "EvNew");
  await until(() => rt.works.length >= 2, 5000); await quiet();
  chk("다시 지정한 뒤 새 사건만 한 번 후임에게 접수한다", rt.works.length === 2 && rt.works[1].agentKey === "next" && rt.works[1].eventId === "e:EvNew");
  const now = await atHome(() => agentRoutesOf("liv"));
  chk("기존 호출 조건과 다른 규칙도 그대로 남는다", now.length === 3 && now.every(r => r.enabled) && now[0].match.text_has === "스크럼" && now[2].routine === "summary");

  // #6933 규칙 선택 직후, 사건을 적기 전에 같은 순번의 조건이나 바깥 사람 허용을 수정한다.
  // 승인한 때와 실행할 때의 규칙이 다르면 담당과 업무가 같아도 메시지를 저장하거나 실행하지 않는다.
  const race = async (eventId, match) => {
    const before = rt.works.length;
    let replaced = false, delivery;
    await owner("BEGIN");
    try {
      await owner("LOCK TABLE org_slack_bridge_event IN SHARE MODE");
      delivery = bot("스크럼", slack.newTs(), eventId);
      replaced = await until(async () => (await owner(`SELECT 1 FROM pg_locks WHERE database=
          (SELECT oid FROM pg_database WHERE datname=current_database())
        AND relation='org_slack_bridge_event'::regclass AND mode='RowExclusiveLock' AND NOT granted`)).length > 0, 5000);
      await owner(`UPDATE org_bridge_agent_route SET external=false,match=match || $2::jsonb
        WHERE tenant_id=$1 AND bridge_id='liv' AND seq=1`, [W1, J(match)]);
      await owner("COMMIT");
    } catch (e) { await owner("ROLLBACK"); throw e; }
    await delivery;
    await quiet();
    const [result] = await owner(`SELECT
      (SELECT count(*)::int FROM org_slack_bridge_event WHERE tenant_id=$1 AND bridge_id='liv' AND event_key=$2) AS claimed,
      (SELECT count(*)::int FROM org_messenger_inbox WHERE tenant_id=$1 AND installation_id='liv' AND event_key=$2) AS inbox`,
      [W1, "e:" + eventId]);
    chk("선택과 접수 사이에 규칙을 바꾸면 사건 번호만 남긴다 " + eventId,
      replaced && rt.works.length === before && result.claimed === 1 && result.inbox === 0,
      {replaced,before,after:rt.works.length,...result});
  };
  await owner("UPDATE org_bridge_agent_route SET external=true WHERE tenant_id=$1 AND bridge_id='liv' AND seq=1", [W1]);
  await race("EvDenied", {});
  await race("EvChanged", {text_has:"회의"});
  const beforeFresh = rt.works.length;
  await bot("회의", slack.newTs(), "EvChangedNew");
  await until(() => rt.works.length > beforeFresh, 5000); await quiet();
  chk("바뀐 조건으로 들어온 다음 사건은 실행한다", rt.works.at(-1)?.eventId === "e:EvChangedNew");

  // 일반 멘션을 받고 참여자·채널을 조회하는 도중에도 외부 허용이 꺼질 수 있다.
  const inbox = await dist("messenger/store.js");
  const { handleSignal } = await dist("messenger/inbound.js");
  const setOutside = external => owner(`UPDATE org_bridge_agent_route SET external=$2, routine=NULL
    WHERE tenant_id=$1 AND bridge_id='liv' AND seq=2`, [W1, external]);
  await setOutside(true);
  await atHome(async () => {
    const route = (await agentRoutesOf("liv", true))[1];
    const c = { install: "liv", key: "guarded-mention" };
    const signal = { kind: "post", called: true, text: "스크럼", attachments: [],
      sender: { externalId: "U0000999", bot: false },
      place: { scope: "channel", channel: "C0000001", ts: slack.newTs(), root: null } };
    await inbox.claimAndPut(c, "e:GuardedMention", null, "events_api", {
      signal, agentKey: route.agent_key, outside: true, byRoute: true, routeSeq: route.seq, routeVersion: route.revision,
    }, true);
    const row = await inbox.nextInbox(c);
    const legacy = { ...row, inbound: { signal, agentKey: route.agent_key, outside: true, byRoute: true } };
    chk("규칙 번호를 넣기 전에 받은 글도 예전 규칙이 유지되면 처리한다", await inbox.routeStillAssigned(legacy));
    let sent = false, checked = false;
    const result = await handleSignal(row, {
      settings: {},
      actor: async () => {
        await setOutside(false);
        checked = true;
        return { system: "slack", externalId: "U0000999", kind: "person", standing: "external" };
      },
      adapter: { system: "slack", readable: async text => text, placeOf: async () => ({ scope: "channel", external: true }) },
    }, { receive: async () => { sent = true; return { status: "duplicate" }; } }, Date.now());
    chk("외부 구성원을 확인하는 사이 허용이 꺼지면 대화 실행기에 보내지 않는다",
      checked && !sent && result.outcome==="filtered:호출 중단");
    chk("규칙 번호를 모르는 구판 글도 외부 허용이 꺼졌으면 처리하지 않는다", !await inbox.routeStillAssigned(legacy));
    await owner(`UPDATE org_bridge_agent_route SET external=true, created_at=clock_timestamp()
      WHERE tenant_id=$1 AND bridge_id='liv' AND seq=2`, [W1]);
    chk("구판 글을 받은 뒤 같은 조건으로 다시 만든 규칙에 넘기지 않는다", !await inbox.routeStillAssigned(legacy));
    await inbox.finishInbox(row, result.outcome);
  });

  // 새 열을 아직 만들지 못한 배포 중에도 퇴임 트랜잭션과 이전 다리의 스위치가 함께 반영돼야 한다.
  await owner("ALTER TABLE org_bridge_agent_route RENAME COLUMN retired_at TO old_retired_at");
  try {
    const count = await atHome(() => withTx(db => retireAgentRoutes({
      all: async (sql, params) => (await db.query(sql, params)).rows,
    }, "next")));
    chk("이전 표에서도 해당 호출만 끄고 트랜잭션을 마친다", count === 3 && (await atHome(() => agentRoutesOf("liv"))).every(r => !r.enabled));
  } finally {
    await owner("ALTER TABLE org_bridge_agent_route RENAME COLUMN old_retired_at TO retired_at");
  }
});
