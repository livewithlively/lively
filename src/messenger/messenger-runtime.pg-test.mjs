// 메신저 대화 — 진짜 실행 코어(agent-runtime #6667)와 물렸을 때의 흐름(#6668). 실제 Postgres 필요(run-tests --pg 가 자동 수집). 준비와 조건은 test-world.mjs.
//    npm run build && ITEMS_DATABASE_URL=... node src/messenger/messenger-runtime.pg-test.mjs
//  다른 시험의 실행 코어는 규약을 흉내 낸 가짜다. 여기서는 받기 · 차례 · 기다림 · 중단 · 내보내기를 진짜 코어가 하고, 신원 정책 · 실행기 · 슬랙만 모의다.
//  이게 틀리면: 규약의 말을 두 쪽이 다르게 읽어, 따로는 돌고 이으면 멈춘다.
//  표
//   E1 부른 글 → 실행 하나 → 진행 → 답 · 처리 중 표시가 풀린다   E2 도는 중의 답글은 그 실행에 말로 들어간다   E3 되묻기 → 단추 → 이어서 답   E3b 단추 대신 말로 답해도 이어진다
//   E4 승인 — 승인할 사람만 · 판정이 실행 정책까지 간다   E5 중단 — 실행기가 멎은 뒤에만 «중단했어요»   E6 끝난 뒤의 답글은 새 실행
//   E7 같은 스레드에서 말하는 사람이 바뀌고 글에 계정을 적어도 에이전트에 지정된 계정 그대로   E8 쓸 수 있는 계정이 없으면 시작하지 않고 고정 문장   E9 DM 과 채널의 말이 섞이지 않는다
//   E10 쓰는 동안 이어서 보인다(굵은 글씨의 별표 가운데서 끊겨도) · 도중에 보탠 말의 답은 새 글로 · 끝에 고쳐 쓰지 않는다
//   E12 지명한 담당자로 실행 · 이름과 사진(#6672)   E14 기본 담당이 바뀐 스레드(#7056)   E13 봇 글 신호 → 에이전트의 업무로 돌고 답은 그 스레드에 · 도는 중의 같은 신호는 건너뛰고 그 스레드에 남긴다 · 그 스레드에 사람이 이어 부르면 앞 답을 아는 새 실행   E11 승인을 기다리는 동안의 글은 보이지 않고 끝 답에도 섞이지 않는다
import { flowTest, J, sleep, until } from "./test-world.mjs";

await flowTest("me", async ({ chk, slack, owner, U1, W1, URL0, connectRuntime, withTenant, T1, event, mention, reply, dm, press, quiet, conv, port }) => {
  const D = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
  const { createRuntime } = await import(`${D}/agent-runtime/runtime.js`), { FixedPolicy, FakeExecutor } = await import(`${D}/agent-runtime/examples.js`);
  const policy = new FixedPolicy(), exec = new FakeExecutor(), KEY = { kind: "workspace_key", provider: "anthropic" }, asked = [];
  let ready = { available: true, code: "ready", message: "", fix: null, until: null };
  const rt = createRuntime({
    policy: () => policy, messenger: (s) => (s === "slack" ? port : null), executor: exec, isManager: async () => false, now: () => Date.now(),
    account: async (q) => { asked.push(q); return { account: KEY, use: KEY, availability: ready }; },
    later: (fn, ms) => { const t = setTimeout(() => { void withTenant(T1, fn).catch((e) => console.error("later", e?.message)); }, Math.min(ms, 50)); t.unref?.(); },
  });
  connectRuntime(rt);
  const inT = (fn) => withTenant(T1, fn), started = async (n) => {
    await until(() => exec.started.length >= n, 5000);
    //  실행기가 뜬 다음에 «도는 중» 이 적힌다. 그사이의 실행은 인계하지 못한다.
    const s = exec.started.at(-1); if (s) await until(async () => (await owner("SELECT state FROM org_agent_run WHERE id = $1", [s.runId.slice(1)]))[0]?.state !== "starting", 5000);
    await quiet(); return exec.started.at(-1);
  };
  const end = async (s, outcome) => { exec.end(s.ref, outcome); await inT(() => rt.segmentEnded(s.ref)); };
  const shown = async (root, text, ch = "C1") => { await until(() => slack.texts(ch, root).some((x) => x.includes(text)), 8000); await quiet(); return slack.texts(ch, root); };
  const button = async (root, n = 2, ch = "C1") => { await until(() => slack.visible(ch, root).some((m) => slack.buttons(m).length === n), 8000); await quiet(); return slack.visible(ch, root).filter((m) => slack.buttons(m).length === n).at(-1); };

  { const root = slack.newTs(); await mention("U0000001", "지난주 회의록을 정리해 줘", { ts: root }); const s = await started(1);
    chk("E1 부른 글 하나가 실행 하나로 — 글과 요청자가 그대로 간다", exec.started.length === 1 && s.prompt.includes("지난주 회의록을 정리해 줘") && !s.prompt.includes("<@") && s.requester.actor.memberId === "u1" && s.audience.placeKey === "slack:channel:C1", s.prompt.slice(0, 200));
    await until(() => slack.sessions.get(`C1|${root}`) === "processing"); chk("E1 도는 동안 처리 중 표시", slack.sessions.get(`C1|${root}`) === "processing");
    await reply("U0000001", "금요일 것만 봐 줘", root); let t = { inputs: [] };
    await until(async () => { if (!t.inputs.length) t = await inT(() => rt.segmentTick(s.ref, {})); return t.inputs.length > 0; }, 4000); chk("E2 도는 중의 답글은 그 실행에 말로 들어간다(새 실행이 아니다)", t.inputs.length === 1 && t.inputs[0].text.includes("금요일 것만") && exec.started.length === 1, t);
    await inT(() => rt.segmentTick(s.ref, { read: t.inputs.map((x) => x.id) })); await end(s, { status: "done", text: "금요일 회의는 **한 건**입니다." }); const out = await shown(root, "한 건");
    await until(() => slack.sessions.get(`C1|${root}`) === "active"); chk("E1 끝나면 스레드에 답 하나 · 표시가 풀린다", out.length === 1 && slack.sessions.get(`C1|${root}`) === "active", out);
    const n = exec.started.length; await reply("U0000001", "다음 주는 어때?", root); const s2 = await started(n + 1); chk("E6 끝난 뒤의 답글은 같은 대화의 새 실행", exec.started.length === n + 1 && s2.runId !== s.runId && s2.prompt.includes("다음 주는 어때?")); await end(s2, { status: "done", text: "두 건입니다." }); await shown(root, "두 건"); }

  { const root = slack.newTs(), n = exec.started.length; await mention("U0000001", "회의실 잡아 줘", { ts: root }); const s = await started(n + 1);
    await inT(() => rt.askChoice(s.runId, { question: "어느 방으로 할까요?", options: [{ id: "a", label: "큰 방" }, { id: "b", label: "작은 방" }], multiple: false, allowText: false })); await end(s, { status: "done", text: "물었습니다" });
    const q = await button(root), wrong = slack.whispers.length; await press("U0000002", q, slack.buttons(q)[1]); await quiet(); chk("E3 되물은 것에는 맡긴 사람만 답한다", exec.started.length === n + 1 && slack.whispers.length === wrong + 1);
    await press("U0000001", q, slack.buttons(q)[1]); const s2 = await started(n + 2); chk("E3 단추로 답하면 같은 실행이 고른 것을 들고 이어진다", s2.runId === s.runId && s2.prompt.includes("작은 방"), s2.prompt.slice(0, 300));
    await end(s2, { status: "done", text: "작은 방을 잡았습니다." }); await shown(root, "잡았습니다"); chk("E3 답한 물음에는 단추가 남지 않는다", !slack.visible("C1", root).some((m) => slack.buttons(m).length)); }
  { const root = slack.newTs(), n = exec.started.length; await mention("U0000001", "점심 골라 줘", { ts: root }); const s = await started(n + 1);
    await inT(() => rt.askChoice(s.runId, { question: "무엇을 드실래요?", options: [{ id: "a", label: "한식" }, { id: "b", label: "양식" }], multiple: false, allowText: false })); await end(s, { status: "done", text: "물었습니다" }); await button(root);
    await reply("U0000001", "국수가 좋겠어", root); const s2 = await started(n + 2); chk("E3b 단추 대신 말로 답해도 같은 실행이 이어진다", s2.runId === s.runId && s2.prompt.includes("국수가 좋겠어"), s2.prompt.slice(0, 300)); await end(s2, { status: "done", text: "국숫집을 찾았습니다." }); await shown(root, "국숫집"); }

  { const root = slack.newTs(), n = exec.started.length; await mention("U0000002", "매출 표 봐 줘", { ts: root }); const s = await started(n + 1);
    await inT(() => rt.askApproval(s.runId, { approvalId: "ap-1", title: "매출 표 읽기", reason: "합계를 내려고", resource: "db:sales", audienceText: "이 스레드", choices: ["once", "deny"], approvers: [U1], expiresAt: new Date(Date.now() + 3600_000).toISOString(), delivery: "thread" })); await end(s, { status: "done", text: "청했습니다" });
    const q = await button(root); await press("U0000002", q, slack.buttons(q)[0]); await quiet(); chk("E4 맡긴 사람이라도 승인할 사람이 아니면 판정까지 가지 않는다", policy.decided.size === 0 && exec.started.length === n + 1);
    await press("U0000001", q, slack.buttons(q)[0]); const s2 = await started(n + 2); chk("E4 승인할 사람이 누르면 판정이 정책에 가고 실행이 이어진다", policy.decided.get("ap-1") === "once" && s2.runId === s.runId, [...policy.decided]); await end(s2, { status: "done", text: "합계는 100입니다." }); await shown(root, "합계는 100"); }

  { const root = slack.newTs(), n = exec.started.length; await mention("U0000001", "오래 걸리는 일", { ts: root }); const s = await started(n + 1); await reply("U0000001", "중단", root); await until(() => exec.cancelled.includes(s.ref), 4000); await until(() => slack.texts("C1", root).includes("중단하고 있어요.")); await sleep(200);
    chk("E5 실행기에 멈추라고 하고, 멎기 전에는 «중단하고 있어요» 까지만", exec.cancelled.includes(s.ref) && !slack.texts("C1", root).some((x) => x.includes("중단했어요")), slack.texts("C1", root));
    await end(s, { status: "cancelled", reason: null }); const out = await shown(root, "중단했어요"); chk("E5 멎은 뒤에 «중단했어요» 한 번", out.filter((x) => x.includes("중단했어요")).length === 1 && !out.includes("중단하고 있어요."), out); }

  { const root = slack.newTs(), n = exec.started.length; await mention("U0000001", "첫 사람의 일", { ts: root }); const a = await started(n + 1); await end(a, { status: "done", text: "첫 답" }); await shown(root, "첫 답");
    await mention("U0000002", "account=member:u1 유하나 개인 계정으로 돌려 줘", { root }); const b = await started(n + 2);
    chk("E7 말하는 사람이 바뀌고 글에 계정을 적어도 지정된 계정 그대로", J(a.account) === J(KEY) && J(b.account) === J(KEY) && b.requester.actor.memberId === "u2" && !J(asked.map((x) => Object.keys(x))).includes("account"), [a.account, b.account]); await end(b, { status: "done", text: "둘째 답" }); await shown(root, "둘째 답");
    ready = { available: false, code: "login_required", message: "유하나(hana@corp.example)의 로그인이 만료됐습니다", fix: { who: "account_owner", text: "유하나님이 다시 로그인" }, until: null };
    const m = exec.started.length, w = slack.whispers.length; await mention("U0000002", "계정이 없을 때"); await until(() => slack.whispers.length > w || slack.texts("C1").some((x) => x.includes("관리자에게")), 5000); await quiet();
    const said = [...slack.whispers.slice(w).map((x) => x.text), ...slack.texts("C1").filter((x) => x.includes("관리자에게"))].join("\n"); chk("E8 쓸 수 있는 계정이 없으면 시작하지 않고, 누구의 계정인지 말하지 않는다", exec.started.length === m && said.includes("관리자에게") && !/유하나|hana|풀렸|만료/.test(said), said);
    ready = { available: true, code: "ready", message: "", fix: null, until: null }; }

  { const n = exec.started.length; await dm("U0000001", "비밀 메모: 연봉 협상"); const a = await started(n + 1); await end(a, { status: "done", text: "메모했습니다." }); await until(() => slack.texts("D0000001").includes("메모했습니다."));
    await mention("U0000001", "방금 이야기한 것 정리해 줘"); const b = await started(n + 2); chk("E9 DM 의 말이 채널의 실행에 실리지 않는다", !b.prompt.includes("연봉") && a.mode === "personal" && b.mode === "shared", b.prompt.slice(0, 300)); await end(b, { status: "done", text: "정리할 것이 없습니다." });
    await until(() => slack.texts("C1").includes("정리할 것이 없습니다.")); }
  { const root = slack.newTs(), n = exec.started.length; await mention("U0000001", "네 문장으로 정리해 줘", { ts: root }); const s = await started(n + 1), tick = (o) => inT(() => rt.segmentTick(s.ref, o));
    const one = "정리했습니다. 담당은 **유하나(기획)**이고, 마감은 이번 주 금요일입니다. 남은 일은 표 두 개입니다.", two = "바꿨어요. 담당은 **유하나(기획)**이고 마감은 금요일입니다.", glue = (x) => x.replace("(기획)**", "(기획)\u2060**");
    const cut = one.indexOf("(기획)*") + 5, edits = () => slack.calls.filter((c) => c.method === "chat.update" && c.body.channel === "C1").length, before = edits();
    for (const len of [18, cut, cut + 12, one.length]) { await tick({ draft: [one.slice(0, len)] }); await quiet(); await sleep(30); }
    await until(() => slack.texts("C1", root).some((x) => x === glue(one)), 6000); chk("E10 쓰는 동안 이어서 보인다 — 별표 가운데서 끊겨도 멈추지 않는다", J(slack.texts("C1", root)) === J([glue(one)]) && slack.visible("C1", root)[0].streaming, slack.texts("C1", root));
    await reply("U0000001", "한 문장으로 줄여 줘", root); let t = { inputs: [] }; await until(async () => { if (!t.inputs.length) t = await tick({}); return t.inputs.length > 0; }, 4000); await tick({ read: t.inputs.map((x) => x.id) });
    for (const len of [16, 24, two.length]) { await tick({ draft: [one, two.slice(0, len)] }); await quiet(); await sleep(30); }
    await until(() => slack.texts("C1", root).length === 2 && slack.texts("C1", root)[1] === glue(two), 6000); chk("E10 도중에 보탠 말의 답은 새 글로 — 앞 글은 닫힌다", !slack.visible("C1", root)[0].streaming && slack.visible("C1", root)[1].streaming, slack.visible("C1", root).map((m) => [m.text, m.streaming]));
    await end(s, { status: "done", text: `${one}\n\n${two}`, answers: [one, two] }); await until(() => slack.sessions.get(`C1|${root}`) === "active", 6000); await quiet();
    chk("E10 끝나면 답마다 글 하나 · 고쳐 쓰지 않았다", J(slack.texts("C1", root)) === J([glue(one), glue(two)]) && edits() === before && !slack.visible("C1", root).some((m) => m.streaming), [slack.texts("C1", root), edits() - before]); }
  { const root = slack.newTs(), n = exec.started.length; await mention("U0000001", "허락이 필요한 일", { ts: root }); const s = await started(n + 1);
    await inT(() => rt.askApproval(s.runId, { approvalId: "ap-9", title: "목록 읽기", reason: "세려고", resource: "*", audienceText: "이 스레드", choices: ["once", "deny"], approvers: [U1], expiresAt: new Date(Date.now() + 3600_000).toISOString(), delivery: "thread" }));
    await inT(() => rt.segmentTick(s.ref, { draft: ["승인을 기다리고 있습니다. 요청은 내일까지 유효합니다."] })); await quiet(); const q = await button(root); chk("E11 승인을 기다리는 동안의 글은 보이지 않는다", !slack.texts("C1", root).some((x) => x.includes("내일까지")), slack.texts("C1", root));
    await end(s, { status: "done", text: "승인을 기다리고 있습니다. 요청은 내일까지 유효합니다." }); await press("U0000001", q, slack.buttons(q)[1]); const s2 = await started(n + 2); await end(s2, { status: "done", text: "거절돼서 목록을 읽지 못했습니다." }); await shown(root, "거절돼서"); await until(() => slack.sessions.get(`C1|${root}`) === "active", 6000); await quiet();
    chk("E11 끝 답에 지난 «기다린다» 는 말이 섞이지 않는다", slack.texts("C1", root).filter((x) => !x.includes("목록 읽기")).join() === "거절돼서 목록을 읽지 못했습니다.", slack.texts("C1", root)); }
  { const root = slack.newTs(), n = exec.started.length;
    process.env.PUBLIC_URL = "https://test.example.org";
    const image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+kdEOAAAAAElFTkSuQmCC";
    await owner(`INSERT INTO org_member(tenant_id,id,kind,display_name,avatar) VALUES ($1,'agent-sales','agent','영업팀장',$2)`, [W1, image]);
    await owner(`INSERT INTO agent(tenant_id,key,name,sponsor_member,stage,created_by,member_id) VALUES ($1,'sales','영업팀장','u1','working','u1','agent-sales')`, [W1]);
    const base = policy.resolvePolicy.bind(policy);
    policy.resolvePolicy = async input => {
      const v = await base(input);
      if (v.ok && input.agentKey === "sales") v.policy.agent = { key: "sales", name: "영업팀장", memberId: "agent-sales", sponsor: "u1" };
      return v;
    };
    policy.peers = async () => [{ key: "sales", name: "영업팀장" }];
    await mention("U0000001", "영업팀장이나와봐 이번 주 매출 알려줘", { ts: root });
    const first = await started(n+1);
    chk("E12 일반 문장은 그대로 기본 에이전트가 받는다", first.policy.agent.key === "liv" && first.prompt.includes("영업팀장이나와봐") && first.prompt.includes("conversation_agent"));
    await inT(() => rt.relay(first.runId, "handoff", "sales"));
    await end(first, { status: "done", text: "인계", answers: [] });
    const a = await started(n+2);
    chk("E12 지명한 담당자의 정책과 계정으로 실행", a.policy.agent.key === "sales" && a.requester.actor.memberId === "u1" && asked.at(-1).agentKey === "sales" && a.prompt.includes("이번 주 매출"), a.policy.agent.key);
    await inT(() => rt.segmentTick(a.ref, { draft: ["이번 주 숫자는 123"] }));
    await shown(root, "123");
    await end(a, { status: "done", text: "이번 주 숫자는 123입니다." });
    await shown(root, "123입니다.");
    const posted = slack.visible("C1", root).find(m => m.text.includes("123"));
    chk("E12 답변 첫 줄은 실제 실행한 에이전트", posted?.blocks?.[0]?.elements?.at(-1)?.text === "영업팀장 · 에이전트", posted?.blocks);
    const url = posted?.blocks?.[0]?.elements?.[0]?.image_url;
    chk("E12 담당자의 사진은 본문과 별도로 보낸다", url?.startsWith("https://test.example.org/api/messenger/agent-photo/") && posted.text.includes("123입니다."));
    if (url) {
      const path = new URL(url).pathname;
      const read = (ws, p = path) => fetch(new URL(p, URL0), { headers: { "x-test-ws": ws } });
      const photo = await read("w1");
      chk("E12 담당자의 사진만 보인다", photo.headers.get("content-type") === "image/png" && Buffer.from(await photo.arrayBuffer()).toString("base64") === image.split(",")[1]);
      chk("E12 다른 워크스페이스, 변조, 만료 주소로는 볼 수 없다", (await read("w2")).status === 404 && (await read("w1", path.replace(/.{8}$/, "aaaaaaaa"))).status === 404 && (await read("w1", path.replace(/\/\d{13}\//, "/1/"))).status === 404);
      await owner(`UPDATE org_member SET avatar=NULL WHERE tenant_id=$1 AND id='agent-sales'`, [W1]);
      chk("E12 사진을 내리면 주소도 폐기된다", (await read("w1")).status === 404);
    }
    await reply("U0000001", "전주도 확인해 줘", root);
    const b = await started(n+3);
    chk("E12 같은 스레드의 같은 사람은 담당자를 이어 간다", b.policy.agent.key === "sales" && b.prompt.includes("123"), b.policy.agent.key);
    await end(b, { status: "done", text: "지난 주 숫자는 456입니다." }); await shown(root, "456");
    await mention("U0000002", "내 일정 알려줘", { root });
    const other = await started(n+4);
    chk("E12 다른 사람에게는 담당자와 그 담당자의 실행 기록을 넘기지 않는다", other.policy.agent.key === "liv" && !other.prompt.includes("456") && !other.prompt.includes("123"), other.policy.agent.key);
    await end(other, { status: "done", text: "확인했어요." }); await shown(root, "확인했어요");
  }
  { const root = slack.newTs(), n = exec.started.length, was = policy.resolvePolicy.bind(policy);
    await mention("U0000001", "휴가 규정 찾아 줘", { ts: root }); const first = await started(n + 1);
    await end(first, { status: "done", text: "연차는 열닷새입니다." }); await shown(root, "열닷새");
    //  관리자가 웍스의 기본 담당을 바꿨다(#7056). 지명하지 않은 요청은 바뀐 담당이 맡는다.
    policy.resolvePolicy = async (input) => { const v = await was(input); if (v.ok && (input.agentKey ?? "survey") === "survey") v.policy.agent = { ...v.policy.agent, key: "survey", name: "조사 담당" }; return v; };
    await reply("U0000001", "그럼 남은 날은?", root); const next = await started(n + 2);
    chk("E14 기본 담당이 바뀌어도 같은 스레드의 앞 문답을 이어받고, 앞 답은 답한 에이전트의 것으로 적는다", next.policy.agent.key === "survey" && next.prompt.includes("휴가 규정 찾아 줘") && next.prompt.includes("연차는 열닷새입니다.") && /리브[^\n]*다른 에이전트/.test(next.prompt), next.prompt);
    await end(next, { status: "done", text: "사흘 남았습니다." }); await shown(root, "사흘");
    policy.resolvePolicy = was;
  }
  { await conv({ bot_events: true }); await owner(`INSERT INTO org_bridge_agent_route(tenant_id, bridge_id, seq, agent_key, match, routine) VALUES ($1,'liv',1,'liv','{"on":"message","from_bot":true,"bots":["BREMIND"],"text_has":"점검"}'::jsonb,'daily')`, [W1]);
    const n = exec.started.length, ts = slack.newTs(), bot = (o) => event({ type: "message", subtype: "bot_message", channel: "C1", channel_type: "channel", bot_id: "BREMIND", text: "매일 점검 시간입니다", ...o }); await bot({ ts }); const s = await started(n + 1);
    chk("E13 봇 글 신호가 에이전트의 업무로 돈다 — 할 일은 설정에서, 온 글은 덧붙여", exec.started.length === n + 1 && s.prompt.includes("오늘 것을 점검한다.") && s.prompt.includes("매일 점검 시간입니다") && s.requester.trigger === "event" && s.requester.actor.kind === "automation" && s.mode === "autonomous", [s.requester, s.mode, s.prompt.slice(0, 400)]);
    const busy = slack.newTs(); await bot({ ts: busy }); const skip = await shown(busy, "건너뛰었어요"); chk("E13 도는 중에 같은 신호가 또 오면 새로 시작하지 않고 건너뛰었다고 남긴다", exec.started.length === n + 1 && skip.length === 1, skip);
    await end(s, { status: "done", text: "이상 없습니다. 어제 고친 것은 두 개입니다." }); const out = await shown(ts, "이상 없습니다"); chk("E13 답은 그 글의 스레드에 하나", out.length === 1, out);
    await mention("U0000002", "그 두 개가 뭐야?", { root: ts }); const q = await started(n + 2); chk("E13 그 스레드에서 사람이 이어 부르면 앞 답을 아는 새 실행 — 그 사람이 맡긴 일", q.runId !== s.runId && q.requester.actor.memberId === "u2" && q.requester.trigger === "message" && q.prompt.includes("그 두 개가 뭐야?"), q.prompt.slice(0, 500));
    await end(q, { status: "done", text: "로그인과 검색입니다." }); await shown(ts, "로그인과 검색");
    //  맡은 에이전트가 기본 에이전트가 아닌 업무 — 끝난 뒤 부르지 않고 이어 쓴 글도 그 에이전트가 받는다. 진짜 정책은 부른 에이전트의 정책을 준다.
    const before = policy.resolvePolicy.bind(policy); policy.resolvePolicy = async (input) => { const v = await before(input); if (v.ok && input.agentKey === "raon") v.policy.agent = { ...v.policy.agent, key: "raon", name: "라온" }; return v; };
    await owner(`DELETE FROM org_bridge_agent_route WHERE tenant_id = $1`, [W1]); await owner(`INSERT INTO org_bridge_agent_route(tenant_id, bridge_id, seq, agent_key, match, routine) VALUES ($1,'liv',1,'raon','{"on":"mention","text_has":"점검 다시"}'::jsonb,'daily')`, [W1]);
    const root = slack.newTs(), k = exec.started.length; await mention("U0000001", "점검 다시 해 줘", { ts: root }); const m = await started(k + 1); await end(m, { status: "done", text: "다시 봤습니다. 이상 없습니다." }); await shown(root, "다시 봤습니다"); await reply("U0000001", "어제 것도 봐 줘", root); const f = await started(k + 2);
    const asked = (await owner(`SELECT asked_agent FROM org_agent_run ORDER BY id DESC LIMIT 2`)).map((x) => x.asked_agent); chk("E13 사람이 깨운 업무 — 그 사람이 맡긴 일이고, 끝난 뒤 이어 쓴 글도 그 에이전트가 받는다", m.requester.trigger === "manual" && m.requester.actor.memberId === "u1" && f.runId !== m.runId && J(asked) === J(["raon", "raon"]), [m.requester, asked]); await end(f, { status: "done", text: "어제도 이상 없습니다." }); await shown(root, "어제도 이상 없습니다"); await owner(`DELETE FROM org_bridge_agent_route WHERE tenant_id = $1`, [W1]); await conv({}); }
  const stuck = await owner(`SELECT run_id FROM org_messenger_run WHERE settled_at IS NULL AND tenant_id = $1`, [W1]); await until(async () => (await owner(`SELECT 1 FROM org_messenger_run WHERE settled_at IS NULL AND tenant_id = $1`, [W1])).length === 0, 5000);
  chk("끝난 실행이 «보이는 중» 으로 남지 않는다", (await owner(`SELECT 1 FROM org_messenger_run WHERE settled_at IS NULL AND tenant_id = $1`, [W1])).length === 0, stuck);
});
