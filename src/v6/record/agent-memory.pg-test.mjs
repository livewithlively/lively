// #7052 실제 실행 토큰과 서로 다른 두 워크스페이스에서 기억의 전 경로를 확인한다.
import { D, policyWorld } from "./test-world.mjs";

await policyWorld("memory_7052", async ({ W1, W2, D1, U1, U2, sql, chk, callIt, rest, reads,
  inW, define, token, open, attempt, setPersonalUse, mintToken, scopes, ask, decide, lively }) => {
  const { agentMemoryCapabilities } = await import(`${D}/capabilities/agent-memory.js`);
  const admin = agentMemoryCapabilities.find(c => c.name === "agent_memory_leader");
  const operator = { userId: "boss", scopes: ["admin","runtime","items","context","memory"], tokenSource: "session" };
  const setting = (input = {}, actor = operator, ctx = { source: "rest" }) =>
    inW(W1, () => admin.handler(input, actor, ctx));
  const work = async key => {
    const run = await open({ agent: key, conv: null, mode: "autonomous",
      requester: { trigger: "schedule", appId: null, createdBy: null,
        actor: { system: "lively", externalId: "agent:" + key, kind: "automation", memberId: null, standing: "unknown", assurance: "none" } },
      audience: { scope: "group", placeKey: "lively:work:" + key, memberId: null, hasExternal: false } });
    if (!run.r.ok) throw new Error("시험 실행을 열지 못했습니다.");
    return token(run.id);
  };
  await define(W1, { key: "liv", like_member: true, sponsor_member: "sp" });
  const worker = await work("plain"), leader = await work("liv");
  const member = (await inW(W1, () => mintToken({ userId: "u1", memberId: "u1", scopes, followMemberScopes: true,
    expiresInSec: 600, label: "기억 확인" }, "pgt"))).token;
  const ids = Object.fromEntries((await sql(W1, "SELECT id,key,member_id FROM agent")).map(a => [a.key, a]));
  const save = (who, patch) => callIt(who, "knowledge_save", { memory: true, ...patch });
  const find = (who, q, opt={}) => callIt(who, "knowledge_search", { q, memory: true, ...opt });
  const list = who => callIt(who, "knowledge_list", { memory: true, light: true });
  const review = (who, fields = {}) => callIt(who, "agent_memory_review", { target: "plain", purpose: "반복 실수 점검", ...fields });
  const get = async (who, name) => (await callIt(who, "knowledge_get", { name })).json?.knowledge;
  const feedback = (who, reply) => callIt(who, "agent_memory_feedback", reply ? { reply } : {});
  const body = "아침마감 공지를 먼저 확인한다.\n다음 일정의 날짜를 확인한다.";
  const draft = { title: "아침마감", body_md: body };
  await sql(W1, "UPDATE knowledge SET owner_agent='plain' WHERE name='doc-open'");
  chk("01 기존 주인 표시가 붙은 팀 문서는 그대로다", await reads(leader, "doc-open") === "열린 본문");
  const first = await save(worker, draft), name = first.json?.knowledge?.name;
  chk("02 에이전트 본인만 기억을 저장하고 읽는다", first.ok && name?.startsWith("memory:") && await reads(worker, name) === body, first.text.slice(0,200));
  if (!name) return;
  chk("02 부분 읽기·검색·목록·일반 검색에서 자신의 기억을 찾는다",
    (await callIt(worker, "knowledge_get", { name, offset: 2, limit: 1 })).json?.knowledge?.body_md === body.split("\n")[1]
    && (await find(worker, "아침마감")).json?.entries[0]?.name === name
    && (await list(worker)).json?.total === 1
    && (await callIt(worker, "knowledge_search", { q: "아침마감" })).json?.entries?.some(r => r.name === name));
  const tail = await callIt(worker,"knowledge_list",{memory:true,light:true,offset:1});
  chk("02 마지막 페이지가 비어도 볼 수 있는 기억의 전체 개수는 유지된다",
    tail.json?.entries?.length===0 && tail.json?.total===1 && tail.json?.has_more===false,tail.json?.total);
  chk("03 담당 없는 구성원은 저장·읽기·목록에 접근할 수 없다", !(await save(member, draft)).ok
    && !(await get(member, name)) && (await list(member)).json?.total === 0);
  chk("04 리더의 평소 지식 도구는 다른 기억을 읽거나 수정하지 못한다",
    !await get(leader, name) && !(await save(leader, { name, ...draft, expected_version: 1 })).ok
    && (await find(leader, "아침마감")).json?.entries.length === 0 && (await list(leader)).json?.total === 0);
  chk("04 다른 웍스와 일반 지식 본문·검색 기록에 사본이 없다",
    !(await sql(W2, "SELECT 1 FROM knowledge_agent_memory")).length
    && !(await sql(W1, "SELECT 1 FROM knowledge WHERE name=$1 OR body_md=$2", [name,body])).length
    && !(await sql(W1, "SELECT 1 FROM knowledge_search_log WHERE $1=ANY(names)", [name])).length);
  // 저장과 거절 모두 호출 주체·성공 여부만 추적한다. 비동기 기록이 쌓인 뒤 실제 행을 비교한다.
  {
    const { logToolCall } = await import(D+"/org/policies/tool-log.js");
    const actor = "memory-log-test";
    const records = [
      ["knowledge_get",{name}], ["knowledge_save",{name,edits:[{old:body,new:body}]}],
      ["knowledge_save",{memory:true,...draft}], ["knowledge_search",{memory:true,q:draft.title}],
      ["knowledge_list",{memory_of:"plain"}], ["agent_memory_review",{target:"plain",purpose:body}],
      ["agent_memory_feedback",{reply:body}],
    ];
    await inW(W1,async()=>{
      for (const [tool,args] of records) for (const ok of [true,false]) {
        logToolCall({tool,actor,harness:"unit",args,ok,error:ok?null:body,durationMs:1});
      }
    });
    let traces=[];
    for (let n=0;n<120;n++) {
      traces=await sql(W1,"SELECT tool,ok,args,error FROM mcp_call_log WHERE actor=$1",[actor]);
      if (traces.length===2*records.length) break;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    chk("04 개인 기억 성공·거절 기록은 호출 여부만 남긴다",
      traces.length===2*records.length && records.every(([tool])=>[true,false].every(ok=>
        traces.some(t=>t.tool===tool && t.ok===ok && t.args?.__omitted==="agent_memory" &&
          Object.keys(t.args).length===1 && t.error===(ok ? null : "개인 기억 요청을 처리하지 못했습니다.")))),
      {count:traces.length});
  }
  const plain = Number(ids.plain.id);
  await inW(W1, () => setPersonalUse(plain, "u1", true));
  await inW(W1, () => setPersonalUse(plain, "u2", true));
  const one = { conv: "dm1", agent: "plain", actor: U1, audience: D1 };
  const personal = await open(one);
  const blocked = await save(await token(personal.id), draft);
  const grant = await ask(personal.id, "knowledge_save", "", { audience: D1, reason: "맡긴 분과 다음에 쓸 기억을 남깁니다." });
  const granted = await decide(grant.approvalId, U1, "once");
  chk("05 사람 이름으로 적는 기억도 본인의 기존 쓰기 동의를 지킨다", !blocked.ok && granted.status === "granted");
  await open({ ...one, run: personal.id });
  const d1 = await token(personal.id);
  const d2 = await token((await open({ conv: "dm2", agent: "plain", actor: U2, audience: { ...D1, memberId: U2.memberId, placeKey: "dm2" } })).id);
  const privateDoc = await save(d1, { ...draft, title: "개인 대화" });
  const mine = privateDoc.json?.knowledge?.name;
  chk("05 같은 에이전트라도 대화 상대가 달라지면 접근할 수 없다", !!mine
    && (await get(d1, mine))?.body_md === body && !(await get(d2, mine)) && !(await get(worker, mine))
    && !(await review(leader, { name: mine })).ok, privateDoc.text.slice(0,180));
  await inW(W1, () => setPersonalUse(plain, "u1", false));
  chk("05 개인 동의를 철회하면 이미 연 실행도 다시 읽을 수 없다", !!mine && !(await get(d1, mine)));
  const src = (await sql(W1, "INSERT INTO source(title,visibility) VALUES ('하나','open'), ('둘','members') RETURNING id")).map(s=>Number(s.id));
  const give = key => sql(W1, "INSERT INTO source_member(source_id,subject_kind,member_id) VALUES ($1,'member',$2)", [src[1], ids[key].member_id]);
  const derived = { title: "확인우선", body_md: "검토하기 전에 두 원문을 대조한다.", derived_from: src };
  chk("06 두 자료 중 한쪽만 열려 있으면 저장할 수 없다", !(await save(worker, derived)).ok);
  await give("plain");
  const restricted = (await save(worker, derived)).json?.knowledge?.name;
  chk("06 기록할 수 있더라도 원문을 못 보는 리더는 검토할 수 없다",
    !!restricted && !!await get(worker, restricted) && !(await review(leader, { name: restricted })).ok);
  await give("liv");
  chk("06 두 당사자 모두 자료를 볼 때에만 검토한다", !!restricted && (await review(leader, { name: restricted })).ok);
  {
    const restrictedNote = await review(leader,{ name:restricted,
      feedback:{version:1,observation:"두 자료를 확인했다",suggestion:"다시 점검해 주세요.",recheck:"다음 점검"} });
    const feedback_id=restrictedNote.json?.review_id;
    const answer={feedback_id,state:"accept",reason:"다음 점검에 반영합니다."};
    chk("06 의견의 작성자와 대상 모두 자료를 볼 때는 의견을 확인한다",
      restrictedNote.ok && (await feedback(worker)).json?.feedback?.some(r=>r.memory===restricted));
    await sql(W1, "DELETE FROM source_member WHERE source_id=$1 AND member_id=$2", [src[1], ids.liv.member_id]);
    const without=(await feedback(worker)).json;
    const denied=await feedback(worker,answer);
    const replies=await sql(W1,"SELECT id FROM agent_memory_review WHERE kind='reply' AND parent_id=$1",[feedback_id]);
    chk("06 리더만 원자료 자격을 잃어도 기존 의견을 감추고, 답변은 기록하지 않는다",
      without?.feedback?.length===0 && !denied.ok && !replies.length && !!await get(worker,restricted),[without?.feedback?.length,denied.ok,replies.length]);
    await give("liv");
  }
  await sql(W1, "DELETE FROM source_member WHERE source_id=$1 AND member_id=$2", [src[1], ids.plain.member_id]);
  chk("06 원문 자격을 잃으면 본인과 리더 모두 제목·본문·검색·수정에 접근할 수 없다", !!restricted
    && !await get(worker, restricted) && !(await review(leader, { name: restricted })).ok
    && (await find(worker, derived.title)).json?.entries.length === 0
    && !(await save(worker, { ...draft, name: restricted, expected_version: 1, derived_from: [] })).ok);
  await give("plain");
  await sql(W1, "UPDATE source SET lifecycle='superseded' WHERE id=$1", [src[0]]);
  chk("07 자료를 휴지통으로 보내면 제목도 사라진다", !!restricted && !await get(worker, restricted));
  await sql(W1, "DELETE FROM source WHERE id=$1", [src[0]]);
  chk("07 자료를 지워도 권한이 열리지 않는다", !!restricted && !await get(worker, restricted));
  const shared = await token((await open({ conv: "channel", agent: "plain" })).id);
  chk("08 공개 대화에서는 개인 기억을 읽거나 쓰지 않는다", !(await get(shared, name)) && !(await save(shared, draft)).ok);
  chk("09 빈칸과 초과 입력은 거절하고 경계값까지 받는다",
    !(await save(worker, { ...draft, title: " " })).ok && !(await save(worker, { ...draft, body_md: "가".repeat(2001) })).ok
    && (await save(worker, { title: "가", body_md: "가" })).ok
    && (await save(worker, { title: "가".repeat(120), body_md: "가".repeat(2000) })).ok);
  const repeated = await Promise.all([save(worker, draft), save(worker, draft)]);
  chk("10 같은 사실을 반복해서 남겨도 한 건이다", repeated.every(x => x.json?.duplicate && x.json.knowledge.name === name));
  chk("11 목적이 없거나 자신을 고른 검토와 권한이 없는 검토는 거절한다",
    !(await review(leader,{purpose:" "})).ok && !(await review(leader,{target:"liv"})).ok && !(await review(worker,{target:"liv"})).ok);
  const policy = await setting();
  await sql(W1, "UPDATE agent_default SET agent_id=$1", [plain]);
  chk("12 기본 대화 담당을 바꿔도 리더는 리브다", policy.leader === "liv" && (await setting()).leader === "liv");
  const channelLeader = await token((await open({ conv: "leader-chat", agent: "liv" })).id);
  chk("13 리더가 일반 대화로 불려오면 명시적 검토도 할 수 없다", !(await review(channelLeader,{name})).ok);
  const manual = await open({ conv: null, agent: "liv", mode: "autonomous",
    requester: { trigger: "manual", actor: lively("u1"), createdBy: null, appId: null },
    audience: { scope: "group", placeKey: "lively:work:liv", memberId: null, hasExternal: false } });
  chk("13 일반 구성원이 리더를 직접 실행해도 검토 범위가 열리지 않는다",
    !manual.r.ok || !(await review(await token(manual.id),{name})).ok);
  const seen = await review(leader,{name});
  const audited = await sql(W1, "SELECT * FROM agent_memory_review WHERE kind='review' AND memory_id IS NOT NULL AND target_id=$1", [plain]);
  chk("14 원문과 실행·대상·목적을 담은 감사 이력을 별도로 남긴다", seen.json?.entries[0]?.body_md === body &&
    audited.some(a=>a.run_id && a.actor === ids.liv.member_id && a.purpose === "반복 실수 점검"),seen.text.slice(0,160));
  const narrow = await setting({ setting: { leader:"liv",targets:[],version:policy.version } });
  chk("15 대상을 좁히면 이미 열어 둔 검토도 다시 대상을 지정할 수 없다", !(await review(leader,{name})).ok);
  const restore = { setting: { leader:"liv",targets:["plain"],version:narrow.version } };
  chk("16 리더·비관리자·옛 판은 검토 범위를 확대할 수 없다",
    (await attempt(()=>setting(restore,operator,{source:"mcp"}))).threw
    && (await attempt(()=>setting(restore,{...operator,scopes:["memory"]}))).threw
    && (await attempt(()=>setting({setting:{...restore.setting,version:0}}))).threw
    && (await setting()).targets.length === 0);
  await setting(restore);
  const advice = await review(leader,{ name, feedback: { version:1,observation:"확인 순서가 바뀌었다",suggestion:"재발 여부를 기록한다",recheck:"다음 마감" } });
  const fid = advice.json?.review_id, reply = { feedback_id:fid, state:"hold",reason:"다음 업무에서 확인" };
  const ack = await feedback(worker, reply);
  const evidence = (await sql(W1, `SELECT a.run_id FROM agent_memory_review a
    JOIN knowledge_agent_memory m ON a.memory_id=m.id WHERE m.name=$1 AND a.kind='save' AND a.memory_version=1`, [name]))[0];
  chk("17 검토자의 의견과 대상의 응답은 원문과 별도로 남는다", advice.ok && ack.json?.feedback[0]?.reply?.state === "hold"
    && evidence?.run_id && ack.json.feedback[0].feedback?.evidence_run_id === evidence.run_id
    && !(await feedback(leader,reply)).ok && (await get(worker,name))?.version === 1 && (await get(worker,name))?.body_md === body,ack.text.slice(0,170));
  {
    await sql(W1,`INSERT INTO agent_memory_review(kind,actor,requester,agent_id,target_id,run_id,purpose,memory_id,memory_version,detail)
      SELECT kind,actor,requester,agent_id,target_id,run_id,purpose,memory_id,memory_version,detail
      FROM agent_memory_review CROSS JOIN generate_series(1,100) n WHERE id=$1`,[fid]);
    const firstPage=await feedback(worker);
    const next=firstPage.json?.next_feedback_before_id;
    const restPage=await rest(worker,"POST","/api/ui/record/memory/feedback",{feedback_before_id:next});
    const reviewPage=await review(leader,{name,feedback_before_id:next});
    chk("17 의견 101건을 중복 없이 끝까지 읽고 원래 의견의 답변을 확인한다",
      firstPage.json?.feedback?.length===100 && Number.isSafeInteger(next) &&
      restPage.status===200 && restPage.json?.feedback?.length===1 && Number(restPage.json.feedback[0].id)===fid &&
      restPage.json.feedback[0].reply.state==="hold" && restPage.json.next_feedback_before_id===null &&
      reviewPage.json?.feedback?.length===1 && Number(reviewPage.json.feedback[0].id)===fid,
      [next,restPage.status,restPage.json?.feedback?.length]);
  }
  const edit = { name,mode:"edit",edits:[{old:"날짜를",new:"시각을"}],expected_version:1 };
  chk("18 본인이 읽은 버전만 수정할 수 있다", (await save(worker,edit)).json?.knowledge?.version === 2
    && !(await save(worker,edit)).ok && (await get(worker,name))?.body_md.includes("시각을"));
  chk("19 기억의 이름으로 팀 문서를 쓰거나 그 반대를 시도하면 거절한다",
    !(await save(worker,{...draft,name:"doc-open"})).ok && !(await save(worker,{...draft,name,memory:false})).ok);
  // 자동 소환은 세션 훅의 입구다. 구성원 본인의 세션과 실제 붙이기 경로로 확인한다.
  const sid = "box-u1-aabbccdd";
  const { attachSessionAgent } = await import(`${D}/v6/record/session-agent.js`);
  await sql(W1, "INSERT INTO org_session_state(id,owner,harness,dir) VALUES ($1,'u1','codex','/tmp')", [sid]);
  const attach = key => inW(W1, () => attachSessionAgent(sid,"u1",key));
  const recall = () => rest(member,"POST","/api/ui/knowledge/recall",{text:"아침마감"},W1,sid);
  async function checkPrivateAccess(label, allowed) {
    const base = "/api/ui/knowledge";
    const read = path => rest(member,"GET",base+path,null,W1,sid);
    const direct = await read("/"+encodeURIComponent(mine));
    const listed = await read("?memory=true");
    const searched = await read("/semantic?memory=true&q="+encodeURIComponent("아침마감"));
    const saved = await rest(member,"POST",base,
      { name:mine, memory:true, expected_version:1, title:"개인 대화", body_md:body },W1,sid);
    const ok = allowed
      ? direct.json?.knowledge?.body_md === body && listed.json?.entries?.some(x=>x.name===mine)
        && searched.json?.entries?.some(x=>x.name===mine) && saved.json?.unchanged === true
      : direct.status === 404 && listed.json?.total === 0 && searched.json?.entries?.length === 0 && saved.status === 403;
    chk("20 "+label+"의 이름 조회·목록·검색·수정 권한도 소환과 같다",ok,
      [direct.status,listed.status,searched.status,saved.status]);
  }
  await attach("plain");
  const own = await recall();
  await attach("liv");
  const other = await recall();
  chk("20 자동 소환은 같은 질문이라도 담당의 기억만 즉시 싣는다", own.json?.entries?.some(x=>x.name===mine)
    && other.json?.entries?.every(x=>x.name!==mine), [own.status,own.text.slice(0,180),other.status]);
  await attach("plain");
  // app_id가 비어 있는 앱 실행도 있다. 같은 담당 이름만으로 사람 대화의 기억을 실으면 안 된다.
  await sql(W1, "UPDATE org_session_state SET kind='app', app_id=NULL WHERE id=$1", [sid]);
  const machine = await recall();
  chk("20 앱 번호가 없는 앱 전용 세션에도 사람의 기억을 싣지 않는다",
    machine.json?.entries?.every(x=>x.name!==mine), machine.status);
  await checkPrivateAccess("앱 전용 세션", false);
  await sql(W1, "UPDATE org_session_state SET kind='human' WHERE id=$1", [sid]);
  chk("20 사람이 직접 시작한 대화에서는 같은 담당의 기억을 다시 찾는다",
    (await recall()).json?.entries?.some(x=>x.name===mine));
  await checkPrivateAccess("본인 대화", true);
  // 구성원 연결 전의 앱 담당은 일반 기록에 쓸 수 있다. 대화 담당 권한이 끝나면 그 경로로 기억을 다시 읽을 수 없다.
  const [prior] = await sql(W1,"SELECT member_id, app_id, requesters::text FROM agent WHERE key='plain'");
  await sql(W1,"INSERT INTO org_session_app(session_id,app_id,member_id) VALUES ($1,'old-role','u1')",[sid]);
  await sql(W1,`UPDATE agent SET member_id=NULL, app_id='old-role',
    requesters='[{"kind":"app","id":"old-role"}]'::jsonb WHERE key='plain'`);
  const stale = await recall();
  chk("20 대화 담당 요청권을 거두면 예전 앱에 같은 담당이 남아도 기억을 싣지 않는다",
    stale.json?.entries?.every(x=>x.name!==mine), stale.status);
  await checkPrivateAccess("담당 요청권을 잃은 세션", false);
  await sql(W1,"UPDATE agent SET member_id=$1, app_id=$2, requesters=$3::jsonb WHERE key='plain'",
    [prior.member_id,prior.app_id,prior.requesters]);
  await sql(W1,"DELETE FROM org_session_app WHERE session_id=$1 AND app_id='old-role'",[sid]);
  await sql(W1, "UPDATE org_session_state SET invites='[\"u2\"]'::jsonb WHERE id=$1", [sid]);
  const sharedAgain = await recall();
  chk("20 세션을 공유한 뒤에는 앞서 찾았던 기억도 다시 소환하지 않는다",
    sharedAgain.json?.entries?.every(x=>x.name!==mine));
  await checkPrivateAccess("공유한 세션", false);
  const { knowledgeList, knowledgeGet } = await import(`${D}/capabilities/knowledge/read.js`);
  const user = { userId:"u1", tokenSource:"session", scopes };
  const screen = (who, cap, data) => inW(W1, () => cap.handler(data, who, { source:"rest", viewer:who.userId }));
  const mineVisible = await screen(user,knowledgeList,{memory:true,memory_of:"plain",light:true});
  const adminHidden = await screen(operator,knowledgeList,{memory:true,memory_of:"plain",light:true});
  chk("20 사람의 화면에는 자신의 대화에서 나온 기억만 보이고 관리자도 타인의 기억을 열 수 없다",
    mineVisible.entries.some(x=>x.name===mine) && !mineVisible.entries.some(x=>x.name===name)
    && !adminHidden.entries.length && (await attempt(()=>screen(operator,knowledgeGet,{name:mine,memory_of:"plain"}))).threw);

  // 같은 시각에 같은 이름으로 만든 세션의 짧은 역할 캐시도 웍스별로 따로 둔다.
  const { sessionAgentSection, agentContextMd, agentSkillOf } = await import(`${D}/v6/record/session-agent.js`);
  const sameId = "box-u1-ffeeccaa";
  const stamp = "2026-01-02T00:00:00Z";
  for (const [ws, role] of [[W1, "첫 웍스 담당"], [W2, "둘째 웍스 담당"]]) {
    await sql(ws, "UPDATE agent SET charter_md=$1,updated_at=$2 WHERE key='liv'", [role, stamp]);
    await inW(ws, () => attachSessionAgent(sameId, "u1", "liv"));
  }
  const context = ws => inW(ws, () => sessionAgentSection(sameId, "u1"));
  const firstRole = await context(W1), secondRole = await context(W2);
  chk("21 세션·구성원·담당·수정 시각이 같아도 서로 다른 웍스의 역할이 섞이지 않는다",
    firstRole.includes("첫 웍스 담당") && !firstRole.includes("둘째 웍스 담당") && secondRole.includes("둘째 웍스 담당")
      && !secondRole.includes("첫 웍스 담당") && await context(W1) === firstRole);

  // 명시적으로 비운 스킬은 대화 안내·이름으로 직접 읽기·위탁 안내에서 동시에 빠져야 한다.
  const { personaOf } = await import(`${D}/v6/record/task-agent.js`);
  const { sessionAssetCatalog } = await import(`${D}/agent-runtime/session-assets.js`);
  await sql(W1, `INSERT INTO org_harness_asset(id,kind,label,body,agent_key,content_hash) VALUES
    ('scope-test','skill','점검 순서','검증 항목을 기록합니다.','plain','scope-test-v1'),
    ('other-task','skill','리더 전용','리더 검토를 진행합니다.','liv','other-v1')`);
  const section = () => inW(W1, () => sessionAgentSection(sid, "u1"));
  const skill = (key = "plain", member = "u1", id = "scope-test") =>
    inW(W1, () => agentSkillOf(key, id, { session: sid, member }));
  const delegate = (agent_key, requester = "u1") => inW(W1, () => personaOf({
    id: 7, requester_session: sid, agent_key, requester, exec_profile: null,
  }));
  const containsSkill = str => !!str?.includes("검증 항목을 기록합니다.");
  const byScreen = () => rest(member, "GET", "/api/ui/session-agent?skill=scope-test", null, W1, sid);
  const byTool = () => callIt(member, "session_agent", { session: sid, skill: "점검 순서" });
  chk("22 이전 대화에는 기존 담당 스킬을 제공한다", containsSkill(await section()) && !!await skill());
  await sql(W1, `INSERT INTO org_session_assets(session_id,member_id,run_id,revision,harness,agent_key,selection,applied)
    VALUES ($1,'u1','test-run','1','claude','plain','{"skills":[]}', '{"active":[],"excluded":[]}')`, [sid]);
  const scoped = await delegate("plain");
  chk("23 비워 둔 스킬은 기존 캐시·담당 안내·직접 읽기·위탁 안내 어디에도 나타나지 않는다",
    !containsSkill(await section()) && !containsSkill(await inW(W1, () => agentContextMd("plain", "u1", sid)))
      && !await skill() && scoped?.key === "plain" && !containsSkill(scoped.md));
  const blockedScreen = await byScreen(), blockedTool = await byTool();
  chk("23 화면과 도구도 빈 선택을 따르고 본문은 주지 않는다", blockedScreen.status === 404 && !blockedTool.ok
    && !containsSkill(blockedScreen.text) && !containsSkill(blockedTool.text), [blockedScreen.status, blockedTool.ok]);
  const catalog = await inW(W1, () => sessionAssetCatalog(user, "claude", "plain"));
  const enabled = catalog.assets.find(a => a.id === "scope-test" && a.source === "agent:plain");
  if (!enabled) throw new Error("담당 스킬 후보가 없습니다.");
  await sql(W1, `UPDATE org_session_assets SET selection='{"skills":["scope-test"]}',applied=$2 WHERE session_id=$1`,
    [sid, JSON.stringify({ active:[enabled], excluded:[] })]);
  chk("24 선택한 담당 스킬만 대화와 위탁으로 전달한다", containsSkill(await section())
    && !!await skill("plain","u1","점검 순서") && containsSkill((await delegate("plain"))?.md)
    && (await delegate("liv")) === null && !await skill("liv","u1","other-task"));
  const visibleScreen = await byScreen(), visibleTool = await byTool();
  chk("24 명시적으로 선택한 뒤에만 화면과 도구로 같은 원문을 읽는다",
    visibleScreen.status === 200 && visibleTool.ok && containsSkill(visibleScreen.json?.skill?.body)
      && containsSkill(visibleTool.json?.skill?.body), [visibleScreen.status, visibleTool.ok]);
  await inW(W1, () => attachSessionAgent(sid, "u2", "plain"));
  chk("25 대화 참여자는 소유자의 선택을 물려받지 않는다", !await skill("plain","u2") &&
    !containsSkill((await delegate("plain","u2"))?.md));
  await sql(W1, "UPDATE org_session_state SET owner='u2' WHERE id=$1", [sid]);
  chk("25 대화 소유권이 넘어가면 이전 담당의 선택을 넘기거나 계속 쓰지 않는다",
    !await skill() && !await skill("plain","u2") && !containsSkill(await section())
      && !containsSkill((await delegate("plain"))?.md));
  await sql(W1, "UPDATE org_session_state SET owner='u1' WHERE id=$1", [sid]);
  chk("25 원래 소유자가 돌아오면 지금도 허용된 스킬만 다시 보인다", !!await skill() && containsSkill(await section()));
  await sql(W1, "UPDATE org_harness_asset SET enabled=false WHERE id='scope-test'");
  chk("26 배정을 거두면 대화와 위탁 안내 양쪽에서 이전 본문이 즉시 사라진다",
    !containsSkill(await section()) && !await skill() && !containsSkill((await delegate("plain"))?.md));
  await attach("liv");
  chk("27 대화 담당을 바꾸면 이전 담당으로 계속 위탁하거나 새 담당의 전용 스킬을 임의로 얻을 수 없다",
    (await delegate("plain")) === null && !(await section()).includes("리더 검토를 진행합니다.") && !await skill("liv","u1","other-task"));
});
