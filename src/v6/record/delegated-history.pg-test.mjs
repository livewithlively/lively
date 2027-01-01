// 위탁이 연 대화는 업무 실행 한 줄로만 남는가(#6933). 노드가 알려 온 대화에는 위탁이라는 표시가 없어 대화 실행이 한 줄 더 생겼다.
//    npm run build && ITEMS_DATABASE_URL=... node src/v6/record/delegated-history.pg-test.mjs
//  A1 노드에서 도는 위탁    A2 다시 배정하기 전 첫 시도    A3 프로젝트 폴더에서 도는 위탁 → 대화 실행이 생기지 않는다
//  A4 남의 위탁 번호와 같은 폴더의 내 대화    A5 접수 기록이 있는 대화    A6 보통 노드 대화 → 평소처럼 남는다
//  A7 말한 적이 없는 대화로 보지 않는다. 담당을 바꿔 다시 열 때 지난 문답을 잃지 않는다
//  A8 위탁이 끝난 뒤 사람이 그 대화에서 이어서 한 말 → 남긴다. 끝난 지 1분 안에 온 보고와 다시 시도하는 위탁은 업무의 것이다
//  B1 이미 두 줄로 적힌 것은 표시해 닫는다. 지우지 않는다    B2 끝난 줄은 표시만    B3 두 번 돌려도 같다    B4 다른 웍스의 같은 번호는 그대로    B5 근거가 없으면 그대로
//  B6 위탁이 끝난 뒤에 받은 요청은 그대로    B7 다른 웍스의 중복은 그 웍스의 업무로 표시한다
//  C1 표시한 줄은 조회에 나오지 않는다    C2 업무 줄에서 그 대화를 연다    C3 대화 번호로 업무 줄을 찾는다    C4 남은 보지 못한다    C5 표시한 줄에서 갈라진 대화의 부모는 업무 줄이다
import { D, policyWorld } from "./test-world.mjs";

await policyWorld("delegated_history", async ({ W1, W2, chk, inW, sql, own, mintToken, scopes, rest, callIt, upgrade }) => {
  const mod = (p) => import(D + p);
  const [{ observeInput, recordEntry }, { getSessionState }, { conversationPlan }, { readGuide }, policy, handoff] = await Promise.all(
    ["/agent-runtime/session-ledger.js", "/sessions/session-state.js", "/agent-runtime/admission.js", "/agent-runtime/guide-store.js", "/v6/schema/agent-policy.js", "/agent-runtime/session-agent-handoff.js"].map(mod));
  const auth = async (id, w = W1) => (await inW(w, () => mintToken({ userId: id, memberId: id, scopes, label: "device-cli" }, "pgt"))).token;
  const [mine, others, there] = await Promise.all([auth("u1"), auth("u2"), auth("u1", W2)]);
  const list = async (query, tok = mine, w = W1) => {
    const r = await rest(tok, "GET", "/api/ui/session-runs?" + query, undefined, w);
    if (r.status !== 200) throw Error("이력 조회 " + r.status + " " + JSON.stringify(r.json).slice(0, 200));
    return r.json.runs;
  };
  let n = 0;
  const number = () => "box-u1-" + (0xde1e0000 + ++n).toString(16);
  /** 위탁 하나와 그 업무 실행. 지금 시도의 대화 번호만 위탁에 남는다. */
  const task = async ({ session = null, who = "u1", run = true, w = W1 } = {}) => {
    const [{ id }] = await sql(w, "INSERT INTO org_task(requester,prompt,harness,status,session_id) VALUES($1,'맡긴 일','codex','running',$2) RETURNING id", [who, session]);
    if (!run) return { id: Number(id), run: null };
    const requester = { trigger: "manual", appId: null, createdBy: null, actor: { system: "lively", externalId: who, kind: "person", memberId: who, assurance: "proven" } };
    const [made] = await sql(w, `INSERT INTO org_agent_run(conversation_id,state,requester,requester_key,requester_member,mode,audience,asked_agent,prompt,work)
      VALUES($1,'failed',$2::jsonb,$3,$4,'shared','{}'::jsonb,'liv','맡긴 일',$5::jsonb) RETURNING id`,
      [9000 + Number(id), JSON.stringify(requester), "person:" + who, who, JSON.stringify({ delegated: Number(id) })]);
    await sql(w, "UPDATE org_task SET agent_run=$2 WHERE id=$1", [id, made.id]);
    return { id: Number(id), run: Number(made.id) };
  };
  /** 노드가 알려 온 대화의 행. 종류는 비어 있다. */
  const seat = async (dir, id = number(), who = "u1", w = W1) => (await sql(w, "INSERT INTO org_session_state(id,owner,harness,node_id,dir,discovered) VALUES($1,$2,'codex','n1',$3,true)", [id, who, dir]), id);
  const say = (id, w = W1) => inW(w, async () => observeInput(await getSessionState(id), "m1", false, "seat-1", { request: "m1" }));
  const rows = async (id, w = W1) => sql(w, `SELECT r.id::text AS id,r.state,r.ended_at IS NOT NULL AS over,r.ended_at=r.updated_at AS as_reported,to_jsonb(r)->'settings'->>'delegated' AS delegated,
    (SELECT bool_and(s.ended_at IS NOT NULL) FROM session_run_segment s WHERE s.run_id=r.id) AS segments FROM session_run r WHERE r.session_id=$1 ORDER BY r.id`, [id]);
  const enter = (id, w = W1) => inW(w, async () => {
    const guide = await readGuide(), d = conversationPlan({ workspaceId: w, sessionId: id, member: "u1", agentKey: null, source: "web", harness: "codex", node: "n1", guide, revision: guide.revision });
    await recordEntry(d.plan);
  });

  // ── 쓰기 ──
  const last = number(), t1 = await task({ session: last }), work = "/w/delegated/task-" + t1.id;
  await seat(work, last); await say(last);
  chk("A1 ★ 노드에서 도는 위탁의 대화에는 대화 실행이 생기지 않는다", (await rows(last)).length === 0, await rows(last));
  const first = await seat(work + "/repo"); await say(first);
  chk("A2 ★ 다시 배정하기 전 첫 시도의 대화도 같다. 위탁에는 지금 시도의 번호만 남아 있다", (await rows(first)).length === 0, await rows(first));
  const windows = await seat("C:\\w\\delegated\\task-" + t1.id + "\\repo"); await say(windows);
  chk("A2 윈도우 컴퓨터의 폴더도 같다", (await rows(windows)).length === 0, await rows(windows));
  const inRepo = number(); await task({ session: inRepo }); await seat("/w/project/12", inRepo); await say(inRepo);
  chk("A3 ★ 프로젝트 폴더에서 도는 위탁도 대화 번호로 알아본다", (await rows(inRepo)).length === 0, await rows(inRepo));
  const t2 = await task({ who: "u2" }), borrowed = await seat("/w/delegated/task-" + t2.id); await say(borrowed);
  chk("A4 다른 사람의 위탁 번호와 같은 폴더에서 연 내 대화는 남긴다", (await rows(borrowed)).length === 1);
  const opened = number(); await task({ session: opened }); await seat("/w/delegated/task-1", opened); await enter(opened); await say(opened);
  chk("A5 접수 기록이 있는 대화는 남긴다. 위탁이 끝난 뒤 사람이 이어서 연 것이다", (await rows(opened)).length === 1);
  const plain = await seat("/w/shared"); await say(plain);
  chk("A6 보통 노드 대화는 남긴다", (await rows(plain)).length === 1);
  const claude = number(), conv = "33333333-2222-4333-8444-555555555555"; await task({ session: claude });
  await seat("/w/x", claude); await sql(W1, "UPDATE org_session_state SET harness='claude',claude_session_id=$2 WHERE id=$1", [claude, conv]); await say(claude);
  const quiet = await seat("/w/y"); await sql(W1, "UPDATE org_session_state SET harness='claude',claude_session_id=$2 WHERE id=$1", [quiet, conv]);
  const unused = (id) => inW(W1, async () => handoff.neverUsed(await getSessionState(id), conv));
  chk("A7 ★ 위탁이 연 대화를 말한 적이 없는 대화로 보지 않는다", await unused(claude) === false && await unused(quiet) === true, [await unused(claude), await unused(quiet)]);

  const finish = (id, ago, status = "failed") => sql(W1, "UPDATE org_task SET status=$2,finished_at=now()-make_interval(secs=>$3) WHERE id=$1", [id, status, ago]);
  const again = number(), t5 = await task({ session: again }); await seat("/w/delegated/task-" + t5.id, again); await finish(t5.id, 90, "done"); await say(again);
  chk("A8 ★ 위탁이 끝난 뒤 사람이 그 대화에서 이어서 한 말은 이 대화의 요청으로 남긴다", (await rows(again)).length === 1, await rows(again));
  const copy = await seat("/w/delegated/task-" + t5.id + "/repo"); await say(copy);
  chk("A8 ★ 새 번호로 이어서 연 대화도 같다. 작업 폴더는 그대로다", (await rows(copy)).length === 1, await rows(copy));
  const late = number(), t6 = await task({ session: late }); await seat("/w/delegated/task-" + t6.id, late); await finish(t6.id, 30); await say(late);
  const retry = number(), t7 = await task({ session: retry }); await seat("/w/delegated/task-" + t7.id, retry); await finish(t7.id, 600, "running"); await say(retry);
  chk("A8 끝난 지 1분 안에 온 보고와 다시 시도하는 위탁의 요청은 업무 실행의 것이다", !(await rows(late)).length && !(await rows(retry)).length, [await rows(late), await rows(retry)]);

  // ── 이미 두 줄로 적힌 기록 ──
  const old = async (id, { over = false, w = W1, owner = "u1" } = {}) => {
    const [{ id: run }] = await sql(w, `INSERT INTO session_run(session_id,owner,agent_key,source,revision,event_key,current_event,audience,state,settings,started_at,updated_at,ended_at)
      VALUES($1,$2,'liv','web','1',$3,'e','a',$4,'{"purpose":"conversation"}',now()-interval '2 days',now()-interval '1 day',CASE WHEN $5::boolean THEN now()-interval '1 day' END) RETURNING id`,
      [id, owner, "old-" + ++n, over ? "done" : "running", over]);
    await sql(w, "INSERT INTO session_run_segment(run_id,n,session_id,harness,reason,events,started_at,ended_at) VALUES($1,1,$2,'codex','start','{e}',now()-interval '2 days',CASE WHEN $3::boolean THEN now()-interval '1 day' END)", [run, id, over]);
    return "s" + run;
  };
  const doubled = await old(last), tried = await old(first), done = await old(inRepo, { over: true }), pc = await old(windows);
  const t3 = await task({ run: false }), noRun = await seat("/w/delegated/task-" + t3.id), kept = [await old(noRun), await old(opened), await old(borrowed), await old(plain)];
  // 같은 번호와 폴더가 다른 웍스에도 있다. 그 웍스에는 이 위탁이 없다.
  await seat(work, last, "u1", W2); const far = await old(last, { w: W2 });
  // 그 웍스에도 제 위탁의 중복이 있다.
  const abroad = number(), t8 = await task({ session: abroad, w: W2 }); await seat("/w/x", abroad, "u1", W2); await old(abroad, { w: W2 });
  // 위탁이 하던 요청과 그 뒤에 사람이 이어서 한 요청이 한 대화에 있다.
  const both = number(), t9 = await task({ session: both }); await seat("/w/delegated/task-" + t9.id, both); await finish(t9.id, 36 * 3600);
  await old(both); const own2 = await old(both); await sql(W1, "UPDATE session_run SET started_at=now()-interval '26 hours' WHERE 's'||id=$1", [own2]);
  // 위탁의 대화에서 갈라진 대화
  const forked = await seat("/w/forked"), child = await old(forked); await sql(W1, "UPDATE session_run SET parent_run=$2 WHERE 's'||id=$1", [child, doubled.slice(1)]);
  chk("B 준비 — 고치기 전에는 한 위탁이 두 줄로 보인다", (await list("limit=100")).filter((r) => [doubled, "r" + t1.run].includes(r.run)).length === 2);
  await upgrade(); // 부팅할 때 정리한다
  const after = async () => JSON.stringify(await Promise.all([last, first, windows, inRepo, noRun, opened, borrowed, plain].map((id) => rows(id)))), once = await after();
  const [a, b, w, c] = (await Promise.all([last, first, windows, inRepo].map((id) => rows(id)))).map((r) => r[0]);
  chk("B1 ★ 열린 채 남은 중복 줄은 위탁의 실행 번호로 표시하고 마지막 보고 시각으로 닫는다. 구간도 닫는다",
    [a, b, w].every((r) => r?.delegated === String(t1.run) && r.state === "interrupted" && r.over && r.as_reported && r.segments), [a, b, w]);
  chk("B2 ★ 끝난 중복 줄은 표시만 하고 끝난 상태를 바꾸지 않는다", !!c?.delegated && c.state === "done" && c.over && c.segments, c);
  await policy.settleDelegatedRuns?.(own);
  chk("B3 두 번 돌려도 같다", await after() === once);
  const there1 = (await rows(last, W2))[0];
  chk("B4 같은 번호와 폴더라도 다른 웍스의 기록은 그대로다", there1?.delegated === null && there1.state === "running" && !there1.over, there1);
  const mixed = await rows(both), away = (await rows(abroad, W2))[0];
  chk("B6 ★ 위탁이 끝난 뒤에 받은 요청은 사람이 이어서 한 것이라 그대로 둔다", mixed.length === 2 && mixed[0].delegated === String(t9.run) && mixed[1].delegated === null && mixed[1].state === "running" && !mixed[1].over, mixed);
  chk("B7 ★ 다른 웍스의 중복은 그 웍스의 업무 번호로 표시하고 구간까지 닫는다", away?.delegated === String(t8.run) && away.over && away.segments, away);
  const untouched = (await Promise.all([noRun, opened, borrowed, plain].map((id) => rows(id)))).flat();
  chk("B5 업무 실행이 없는 옛 위탁, 접수 기록이 있는 대화, 다른 사람의 위탁, 보통 대화의 기록은 그대로다", untouched.length === 7 && untouched.every((r) => r.delegated === null && r.state === "running" && !r.over), untouched);

  // ── 조회 ──
  const all = await list("limit=100"), named = (run, l = all) => l.find((r) => r.run === run);
  chk("C1 ★ 표시한 줄은 목록에 없고 업무 줄만 있다. 표에는 남아 있다",
    ![doubled, tried, pc, done].some((run) => named(run)) && !!named("r" + t1.run) && (await rows(last)).length === 1 && kept.every((run) => !!named(run)), all.map((r) => r.run));
  chk("C1 ★ 번호로 물어도 보이지 않는다", (await list("run=" + doubled)).length === 0);
  chk("C2 ★ 업무 줄에서 그 위탁의 대화를 연다", named("r" + t1.run)?.open_session === last, named("r" + t1.run));
  const t4 = await task(), lone = (await list("run=r" + t4.run))[0];
  chk("C2 대화를 아직 배정하지 않은 업무에는 싣지 않는다", !!lone && !("open_session" in lone), lone);
  const byLast = await list("session=" + last), byFirst = await list("session=" + first), tool = await callIt(mine, "session_runs", { session: last });
  chk("C3 ★ 지금 시도와 첫 시도의 대화 번호로 찾으면 그 업무 줄 하나가 나온다",
    [byLast, byFirst].every((l) => l.map((r) => r.run).join() === "r" + t1.run) && tool.ok && tool.json.runs.map((r) => r.run).join() === "r" + t1.run, [byLast.map((r) => r.run), byFirst.map((r) => r.run), tool.text?.slice(0, 200)]);
  chk("C3 사람이 이어서 연 대화의 번호로는 그 대화의 요청도 함께 나온다", (await list("session=" + opened)).filter((r) => r.run.startsWith("s")).length === 2);
  chk("C4 다른 구성원이나 다른 웍스에서는 그 대화 번호로 업무 줄을 찾지 못한다",
    (await list("session=" + last, others)).length === 0 && (await list("session=" + last, there, W2)).map((r) => r.run).join() === far);
  chk("C3 위탁이 끝난 뒤 사람이 이어서 쓴 대화의 번호로는 업무 줄과 그 요청이 함께 나온다", (await list("session=" + both)).map((r) => r.run).sort().join() === ["r" + t9.run, own2].sort().join(), (await list("session=" + both)).map((r) => r.run));
  chk("C5 ★ 표시한 줄에서 갈라진 대화의 부모로는 업무 줄을 싣는다", named(child)?.parent === "r" + t1.run, named(child));
  await sql(W1, "INSERT INTO org_session_trash(session_id,owner) VALUES($1,'u1')", [last]);
  chk("C2 휴지통에 넣은 대화는 업무 줄에 싣지 않는다", !("open_session" in (await list("run=r" + t1.run))[0]));
});
