// 물어본 사람의 저장된 연결을 근거로만 검사한다. 실제 봇·중앙 로그인·발송·실행 요청은 없다.
import { D, policyWorld } from "../v6/record/test-world.mjs";

await policyWorld("origin_preview", async ({ W1, inW, sql, rest, callIt, at, scopes, mintToken, chk, U1, T1, D1 }) => {
  const query = (text, args) => sql(W1, text, args);
  const invalid = async (label, body) => {
    const api = await rest(me, "POST", "/api/ui/run-settings/preview", body);
    const mcp = await callIt(me, "run_settings_preview", body);
    chk(label, api.status === 400 && !mcp.ok);
  };
  const here = fn => inW(W1, fn);
  const auth = async id => (await here(() => mintToken({ userId:id, memberId:id, scopes, label:"device-cli" }, "pgt"))).token;
  const me = await auth("u1"), other = await auth("u2");
  const check = async (label, body, ok, who=me) => {
    const api = await rest(who, "POST", "/api/ui/run-settings/preview", body);
    const mcp = await callIt(who, "run_settings_preview", body);
    const d = api.json?.decision, m = mcp.json?.decision;
    chk(label, api.status === 200 && mcp.ok && d?.ok === ok && m?.ok === ok &&
      d.settings?.length === 120 && m.settings?.length === 120 &&
      api.json.text === mcp.json?.text && d.recipient === m.recipient && d.identity === m.identity &&
      d.session_required === m.session_required && JSON.stringify(d.settings)===JSON.stringify(m.settings) &&
      JSON.stringify(d.tools)===JSON.stringify(m.tools) && JSON.stringify(api.json.parts)===JSON.stringify(mcp.json.parts) &&
      d.revision === m.revision && d.message === m.message && d.agent === m.agent &&
      (ok || (d.message && !api.json.text && !d.tools.length)),
      [api.status, mcp.ok, d?.ok, m?.ok, d?.message, m?.message]);
    return api.json;
  };
  // 동일한 읽기 전용 헤더를 실제 웹·MCP 입구에 보낸다. 시험하는 대상의 쓰기 도구는 호출하지 않는다.
  const readOnly = async (label, input, expected) => {
    const headers = { authorization:"Bearer "+me, "content-type":"application/json", "x-lively-mode":"readonly" };
    const api = await fetch(at+"/api/ui/run-settings/preview",{method:"POST",headers,body:JSON.stringify(input)});
    const mcp = await fetch(at+"/mcp",{method:"POST",headers:{...headers,accept:"application/json, text/event-stream"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"run_settings_preview",arguments:input}})});
    const body = await mcp.text(), line=body.split("\n").find(l=>l.startsWith("data: "));
    const msg = JSON.parse(line ? line.slice(6) : body).result;
    const fromUi=await api.json(), fromTool=msg && !msg.isError ? JSON.parse(msg.content[0].text) : null;
    const d=fromUi?.decision, m=fromTool?.decision;
    chk(label,api.ok && mcp.ok && d?.ok===false && m?.ok===false && d.message===m.message &&
      expected.test(d.message) && !d.tools.length && !m.tools.length && !fromUi.text && !fromTool.text,
      [api.status,mcp.status,d?.ok,m?.ok,d?.message,m?.message]);
  };
  const { getTool, removeTool, upsertTool } = await import(D+"/org/store/tools.js");
  const disabled = async (name, input) => {
    const before = await here(() => getTool(name));
    await here(() => upsertTool({name,kind:"builtin",enabled:false}));
    try {
      const api = await rest(me,"POST","/api/ui/run-settings/preview",input);
      const mcp = await callIt(me,"run_settings_preview",input);
      const d = mcp.json?.decision;
      if (name==="session_create") {
        const uiFields=await rest(me,"GET","/api/ui/run-settings?fields=1");
        const toolFields=await callIt(me,"run_settings",{fields:true});
        const allows=x=>x?.fields?.some(f=>f.changes.some(c=>c.operation===name));
        chk("꺼진 새 대화 도구는 편집 경로에도 적용",allows(uiFields.json)===true && allows(toolFields.json)===false);
      }
      chk(name+" 도구를 끄면 일반 웹 요청을 유지하고 도구에서 실행을 거절",
        api.status===200 && api.json?.decision?.ok && mcp.ok && d?.ok===false && /도구/.test(d.message) &&
        !mcp.json.text && !d.tools.length, [api.status,api.json?.decision?.ok,mcp.ok,d?.ok,d?.message]);
    } finally {
      await here(() => before ? upsertTool({name,kind:"builtin",enabled:before.enabled}) : removeTool(name));
    }
  };
  const saved = async () => JSON.stringify(await query(`SELECT
    (SELECT count(*) FROM agent_run_policy) policies, (SELECT count(*) FROM org_agent_run) runs,
    (SELECT count(*) FROM org_agent_inbound) inbound, (SELECT count(*) FROM org_messenger_run) messages,
    (SELECT count(*) FROM org_member) members, (SELECT count(*) FROM collect_run) collections,
    (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.unit_id) FROM collect_proof p) proofs,
    (SELECT jsonb_agg(to_jsonb(u) ORDER BY u.id) FROM collect_unit u) units`));
  const { connectRuntime } = await import(D+"/messenger/runtime.js");
  let fired = false;
  connectRuntime({ receive: () => { fired = true; throw Error("미리보기에서 받기를 실행했습니다."); } });
  const { agentAccounts } = await import(D+"/agent-runtime/live.js");
  const accounts = await agentAccounts();
  const liveJudge = accounts.judge;
  accounts.judge = async () => { fired = true; throw Error("미리보기에서 실제 계정에 접속했습니다."); };
  try {
    const person = U1.externalId;
    // policyWorld의 구성원은 전역 신원 자리다. 슬랙 수신의 관리자 확인은 현재 웍스에 속한 행만 인정한다.
    await query("UPDATE org_member SET tenant_id=$1 WHERE id='u1'", [W1]);
    await query(`INSERT INTO person_identity(person_id,system,external_id,origin,state) VALUES ('u1','slack',$1,'manual','confirmed')`,[person]);
    await query(`INSERT INTO org_slack_bridge(id,app_id,route,enabled,bot_token_ref,config,app_token_ref) VALUES
      ('preview','messages','/messages',true,$1,$2,$3)`,
      [JSON.stringify({owner:"gateway",kind:"preview",scope_key:"only-metadata"}),JSON.stringify({conversation:{enabled:true}}), JSON.stringify({owner:"gateway",kind:"app",scope_key:"only-metadata"})]);
    const slack = async (where, channel, thread) => {
      const isDM = where.scope === "person";
      const key = isDM ? "slack:dm:"+channel : "slack:thread:"+channel+":"+thread;
      const [{id}] = await query(`INSERT INTO org_agent_conversation(system,installation_id,conversation_key,audience)
        VALUES ('slack','preview',$1,$2) RETURNING id`, [key,where]);
      const [run] = await query(`INSERT INTO org_agent_run(conversation_id,requester,requester_key,requester_member,
        mode,audience,prompt,state,ended_at) VALUES ($1,$2,$3,'u1',$4,$5,'PRIVATE_ORIGIN_TEXT','done',now()) RETURNING id`,
        [id,{actor:U1,trigger:"message",createdBy:null,appId:null},"slack:"+person,isDM?"personal":"shared",where]);
      const run_id = "r"+run.id;
      await query(`INSERT INTO org_messenger_run(run_id,installation_id,conversation_key,channel,thread,source_ts,scope,requester,stop_token,view,shown,ended_at,settled_at)
        VALUES ($1,'preview',$2,$3,$4,$4,$5,$6,'NO_TRANSMISSION','{}','{}',now(),now())`,[run_id,key,channel,thread,where.scope,person]);
      return {purpose:"slack",simulation:{slack:{run_id},prompt:"새 시험 문장"}};
    };
    const dm = await slack(D1,"D0000001","1.01");
    const mention = await slack(T1,"C0000001","2.01");
    const mine = await rest(me,"GET","/api/ui/session-runs?source=messenger&limit=1&offset=1");
    const history = await callIt(me,"session_runs",{source:"messenger",limit:1,offset:1});
    const missing = await rest(other,"GET","/api/ui/session-runs?source=messenger");
    const otherKind = await callIt(me,"session_runs",{source:"project"});
    chk("슬랙 실행을 먼저 거르고 현재 요청자의 이력만 쪽별로 읽는다",
      mine.status===200 && mine.json?.runs?.length===1 && mine.json.runs[0].source==="messenger" &&
      mine.json.runs[0].run===dm.simulation.slack.run_id && history.ok && history.json?.runs?.[0]?.run===mine.json.runs[0].run &&
      missing.status===200 && missing.json?.runs?.length===0 && otherKind.ok && otherKind.json?.runs?.length===0);
    const beforeSlack = await saved();
    const { previewLaunch } = await import(D+"/agent-runtime/launch-preview.js");
    const { defaultGuide } = await import(D+"/agent-runtime/guidance.js");
    const principal = { userId:"u1", scopes };
    const limited={...principal,grants:{content:"read",pipeline:"read"}};
    for (const [purpose,simulation] of [["conversation",{}],["manual",{agent_key:"plain"}],["collect",{collect:{mode:"listing",app:"slack"}}]]) {
      const report=await here(() => previewLaunch(limited,defaultGuide(true),purpose,simulation,{source:"web"}));
      chk("역할에 시작 권한이 없으면 원문과 도구를 공개하지 않음 "+purpose,report.decision.ok===false &&
        /권한/.test(report.decision.message) && !report.text && !report.decision.tools.length);
    }
    for (const boundary of [{entrustedBy:"u2"}, {appId:"demo"}, {appServer:true}, {toolCeiling:[]}, {run:{run:"r42"}}]) {
      const rejected = await here(() => previewLaunch({...principal,...boundary},defaultGuide(true),"slack",dm.simulation)).then(()=>false, e=>e.status===403);
      chk("본인 이외의 대리 호출은 거절 " + Object.keys(boundary)[0], rejected);
    }
    await invalid("멤버·채널을 입력으로 바꾸지 못함",{purpose:"slack",simulation:{slack:{...dm.simulation.slack,member:"u2",channel:"D0000001"}}});
    await check("이미 확인한 사람의 계정 연결 문장은 실제 대화처럼 처리", {...dm,simulation:{...dm.simulation,prompt:"계정 연결"}},true);
    await query("UPDATE org_slack_bridge SET status=$1 WHERE id='preview'", [{slack:{bot_user_id:"U0000077"}}]);
    const say = prompt=>({...mention,simulation:{...mention.simulation,prompt}});
    await check("봇 멘션 뒤에 나온 중단 요청은 새 실행으로 처리하지 않음",say("<@U0000077> 취소해 줘"),false);
    await check("봇 표시만 있는 요청은 새 실행으로 처리하지 않음",say("<@U0000077|봇>"),false);
    await query("UPDATE org_messenger_run SET source_ts='2.02' WHERE run_id=$1",[mention.simulation.slack.run_id]);
    const thread=await check("이미 열린 스레드에서 봇 표시만 있으면 스레드를 읽도록 요청",say("<@U0000077>"),true);
    const { READ_THREAD }=await import(D+"/messenger/texts.js");
    chk("스레드 안내만 제공하며 이전 대화 내용은 읽지 않음",thread?.text?.includes(READ_THREAD) && !thread.text.includes("PRIVATE_ORIGIN_TEXT"));
    await query("UPDATE org_messenger_run SET source_ts=thread WHERE run_id=$1",[mention.simulation.slack.run_id]);
    await check("공백만 지정한 요청은 거절",say("  \t"),false);
    await check("빈 문자열을 명시하면 거절",say(""),false);
    const omitted = await check("문장을 생략하면 대화 자리만 검사",say(undefined),true);
    chk("생략 시 새 일반 문장 가정을 알림",omitted?.decision?.limitations?.some(s=>s.includes("일반 문장")));
    const clean = await check("봇을 부른 표시는 떼고 슬랙 글을 실제 전달할 문장으로 변환",say("<@U0000077> 여름 &amp; 겨울 <@U0000077>"),true);
    chk("멘션 원문과 봇 번호를 내보내지 않음",clean?.text?.includes("여름 & 겨울") && !JSON.stringify(clean).includes("U0000077"));
    await query("UPDATE org_slack_bridge SET transport='slack_http', config=$1 WHERE id='preview'",
      [{conversation:{enabled:true},slack:{mode:"relay",team_id:"T0000099",bot_user_id:"U0000088"}}]);
    await check("릴레이 설치의 봇 멘션을 먼저 제거하고 중단으로 판단",say("<@U0000088> 멈춰"),false);
    await query("UPDATE org_slack_bridge SET transport='slack_socket', config=$1 WHERE id='preview'",[{conversation:{enabled:true}}]);
    await check("중단 요청을 새 실행으로 판단하지 않음",{...dm,simulation:{...dm.simulation,prompt:"중단해 줘"}},false);
    const { readGuide } = await import(D+"/agent-runtime/guide-store.js");
    const draft = await check("슬랙의 공통·목적 안내 변경을 저장 없이 확인",{
      ...dm, patch:{ revision:(await here(() => readGuide())).revision, common:"공통 모의 안내", purposes:{slack:"슬랙 모의 안내"} }},true);
    chk("실제 들어가는 공통 안내와 슬랙 안내만 한 번씩 표시", ["공통 모의 안내","슬랙 모의 안내"].every(s=>draft?.text?.split(s).length===2));
    const a = await check("본인의 확인된 슬랙 DM을 실제 정책으로 평가",dm,true);
    const b = await check("본인이 태그한 채널에서는 에이전트의 권한을 사용",mention,true);
    chk("로그인 확인 전에는 슬랙의 계정·하네스·도구가 미확정임을 표시",[a,b].every(x=>x?.decision?.account_pending===true &&
      x.decision.limitations.some(s=>s.includes("계정") && s.includes("도구") && s.includes("하네스"))));
    chk("공개 범위에 따른 DM과 채널의 구별",a?.decision?.recipient !== b?.decision?.recipient &&
      b?.decision?.identity === "agent" && b?.decision?.settings?.some(s=>s.key==="purpose" && s.value==="slack"));
    chk("새 요청문만 포함하고 이전 원문·사용자·수신처 정보는 내보내지 않음",a?.text?.includes("새 시험 문장") &&
      ![person,"D0000001","C0000001","only-metadata","PRIVATE_ORIGIN_TEXT","NO_TRANSMISSION",U1.displayName]
        .some(s=>JSON.stringify([a,b]).includes(s)));
    await disabled("session_runs",dm);
    const store = await import(D+"/ai-accounts/store.js");
    const { itemsPool } = await import(D+"/db/client.js");
    const login = provider => ({kind:"login",provider,id:"u1"});
    const blocked = {limitedUntil:Date.now()+3_600_000,refusedAt:null};
    const key = a?.decision?.agent;
    await here(() => store.setKeys(itemsPool,key,false,"boss"));
    await here(() => store.setBlock(login("anthropic"),blocked));
    await check("기본 담당은 같은 요청자의 다른 제공자가 미확인이면 차단으로 단정하지 않음",dm,true);
    await here(() => store.setBlock(login("openai"),blocked));
    const none = await check("허용된 모든 개인 계정이 제한 중이면 슬랙 실행을 거절",dm,false);
    chk("계정 거절 사유만 표시하고 로그인 주체나 계정 번호를 표시하지 않음",
      /계정/.test(none?.decision?.message) && !JSON.stringify(none).includes("u1"));
    for (const provider of ["anthropic","openai"]) await here(() => store.setBlock(login(provider),null));
    const again = await check("계정 사용 제한이 풀린 뒤 다시 접속 전 대기 상태로 전환",dm,true);
    chk("접속 가능 여부는 실행할 때 확인",again?.decision?.account_pending===true);
    await check("남의 실행 번호는 거절",dm,false,other);
    const named = await check("내부 대화에서 직접 지정한 담당을 확인",{
      ...dm,simulation:{...dm.simulation,prompt:"[closed] 담당 요청"}},true);
    chk("지정된 담당에게 식별자를 뺀 요청만 전달",named?.decision?.agent==="closed" && named.text.includes("담당 요청") && !named.text.includes("[closed]"));
    await query("UPDATE org_messenger_run SET outside=true WHERE run_id=$1",[dm.simulation.slack.run_id]);
    await check("기록 사이의 공개 범위가 달라졌으면 거절",dm,false);
    await query("UPDATE org_messenger_run SET outside=false WHERE run_id=$1",[dm.simulation.slack.run_id]);
    await check("존재하지 않는 실행은 거절",{purpose:"slack",simulation:{slack:{run_id:"r999888"}}},false);
    // 실제 원장은 두 곳에서 따로 끝난다. 반영 시차에는 새 담당의 안내문·도구를 보여 주지 않는다.
    const running = async (sample,on,asReply=false) => {
      const rid=sample.simulation.slack.run_id;
      await query(`UPDATE org_agent_run SET state=CASE WHEN $2 THEN 'running' ELSE 'done' END,
        ended_at=CASE WHEN $2 THEN NULL ELSE now() END WHERE id=$1`,[rid.slice(1),on]);
      await query(`UPDATE org_messenger_run SET stage=CASE WHEN $2 THEN 'working' ELSE 'queued' END,
        ended_at=CASE WHEN $2 THEN NULL ELSE now() END,settled_at=CASE WHEN $2 THEN NULL ELSE now() END,
        source_ts=CASE WHEN $3 THEN thread||'1' ELSE thread END WHERE run_id=$1`,[rid,on,asReply]);
    };
    const sawNoPrivateInfo = report => report?.decision?.ok===false && !report.decision.agent &&
      !report.text && !report.parts?.length && !report.decision.tools?.length &&
      ![person,"PRIVATE_ORIGIN_TEXT","PRIVATE_OFFER","PRIVATE_OPTION","PRIVATE_REF","NO_TRANSMISSION","C0000001"]
        .some(s=>JSON.stringify(report).includes(s));
    const withheld = async (label,input,why) => {
      const result=await check(label,input,false);
      chk(label+" — 상태만 알림",sawNoPrivateInfo(result) && why.test(result.decision.message));
    };
    const mid=mention.simulation.slack.run_id;
    // 관리자 규칙이 없는 내부 스레드에서만 새 담당을 직접 지정할 수 있다.
    await running(mention,true,true);
    await query("UPDATE org_agent_run SET agent=$2,asked_agent='closed' WHERE id=$1",[mid.slice(1),{key:"plain"}]);
    const changed=await check("진행 중인 스레드에서 다른 담당을 명시하면 새 실행을 검사",
      say("<@U0000077> [closed] 새 작업"),true);
    chk("새 담당과 새 문장만 전달하며 진행 중인 작업은 표시하지 않음",
      changed?.decision?.agent==="closed" && changed.text.includes("새 작업") &&
      !["[closed]","U0000077","PRIVATE_ORIGIN_TEXT",person].some(s=>JSON.stringify(changed).includes(s)));
    await withheld("배정된 담당을 다시 지정하면 기존 요청의 추가 지시",say("[plain] 계속"),/추가 지시/);
    await withheld("잘못 지정한 담당은 추가 지시로 분류하지 않음",say("[missing] 새 작업"),/찾지 못/);
    await query("UPDATE org_agent_run SET cancel_requested_at=now() WHERE id=$1",[mid.slice(1)]);
    const restart=await check("중단 중인 같은 담당에게도 새로 요청",say("[plain] 새 작업"),true);
    chk("중단 중에 명시한 담당을 적용",restart?.decision?.agent==="plain" && !restart.text.includes("[plain]"));
    await query("UPDATE org_agent_run SET cancel_requested_at=NULL WHERE id=$1",[mid.slice(1)]);
    await query("UPDATE org_agent_run SET agent=NULL WHERE id=$1",[mid.slice(1)]);
    await withheld("담당 확정 전에는 요청한 담당과 비교",say("[closed] 계속"),/추가 지시/);
    await query("UPDATE org_agent_run SET agent=$2,asked_agent='plain' WHERE id=$1",[mid.slice(1),{key:"plain"}]);
    await running(mention,false);
    const { setAgentRoutes } = await import(D+"/org/bridge/agent.js");
    await here(() => setAgentRoutes("preview", [{ agent:"closed", match:{on:"mention",places:["C0000001"]} }],"boss"));
    const routed = await check("현재 채널의 호출 규칙이 담당을 정함",mention,true);
    chk("지정된 담당을 슬랙 정책에서 다시 확인",routed?.decision?.agent==="closed");

    await query("UPDATE org_messenger_run SET ended_at=NULL,settled_at=NULL WHERE run_id=$1",[mid]);
    await withheld("수신 원장에만 남은 실행은 새 호출로 확정하지 않음",mention,/상태/);
    await running(mention,true);
    await withheld("첫 멘션의 기존 스레드에서 다시 부르면 새 담당 대신 진행 중인 요청에 보탬",mention,/추가 지시/);
    await running(mention,true,true);
    await withheld("본인이 맡긴 실행이 진행 중이면 다른 호출 규칙을 적용하지 않음",say("[closed] PRIVATE_ORIGIN_TEXT"),/추가 지시/);
    await withheld("문장을 생략해도 기존 진행 중인 요청부터 확인",say(undefined),/추가 지시/);
    // 진행 중인 실행에 더 보낸 글은 관리자 규칙을 다시 지정하지 않는다. 중단 중이면 대화에 저장된 담당을 쓴다.
    await query("UPDATE org_agent_conversation SET agent_key='plain' WHERE id=(SELECT conversation_id FROM org_agent_run WHERE id=$1)",[mid.slice(1)]);
    await query("UPDATE org_agent_run SET cancel_requested_at=now() WHERE id=$1",[mid.slice(1)]);
    const retry=await check("중단 처리 중인 스레드는 대화의 담당으로 새 실행",mention,true);
    chk("새 멘션 규칙의 담당은 추가 지시에 적용하지 않음",retry?.decision?.agent==="plain");
    await query("UPDATE org_agent_run SET cancel_requested_at=NULL WHERE id=$1",[mid.slice(1)]);
    await query("UPDATE org_agent_conversation SET agent_key=NULL WHERE id=(SELECT conversation_id FROM org_agent_run WHERE id=$1)",[mid.slice(1)]);
    await query("UPDATE org_messenger_run SET ended_at=now() WHERE run_id=$1",[mid]);
    await withheld("실행 원장에만 남은 실행도 새 호출로 확정하지 않음",mention,/상태/);
    await running(mention,false);

    // 새 DM 글은 기존 스레드와 별개의 요청이지만, 답할 수 있는 질문이 있으면 먼저 대조한다.
    await running(dm,true);
    await check("진행 중인 DM에 새 최상위 글을 쓰면 새 요청",dm,true);
    const replyDm=prompt=>({...dm,simulation:{...dm.simulation,prompt}});
    const did=dm.simulation.slack.run_id;
    await query(`INSERT INTO org_messenger_prompt(token,run_id,installation_id,conversation_key,kind,wait_id,body,
      options,allow_text,answerers,thread,state) SELECT 'PRIVATE_REF',run_id,installation_id,conversation_key,
      'choice','preview-wait',$2::jsonb,$3::jsonb,false,ARRAY[requester],thread,'open'
      FROM org_messenger_run WHERE run_id=$1`,[did,JSON.stringify({text:"PRIVATE_OFFER"}),JSON.stringify([{id:"choice",label:"PRIVATE_OPTION"}])]);
    await withheld("선택지 번호는 질문에 대한 답변",replyDm("1번"),/답변/);
    await withheld("봇 멘션을 먼저 제거하고 답변에 해당하는지 확인",replyDm("<@U0000077> PRIVATE_OPTION"),/답변/);
    await check("답변이 아닌 새 최상위 DM은 새 요청",dm,true);
    await query("UPDATE org_messenger_prompt SET allow_text=true WHERE run_id=$1",[did]);
    await withheld("자유롭게 답하는 질문에 쓴 말도 새 요청이 아님",dm,/답변/);
    await withheld("질문에 대한 자유 답변이 명시한 담당보다 우선",replyDm("[closed] 새 작업"),/답변/);
    await withheld("문장 생략 시 열린 질문의 답변 여부를 보류",replyDm(undefined),/답변/);
    await query("UPDATE org_messenger_prompt SET kind='approval',allow_text=false,options=$2 WHERE run_id=$1",
      [did,JSON.stringify([{id:"once",label:"이번만 허용"}])]);
    await withheld("기존 승인은 승인 처리나 새 호출 없이 안내만 제공",replyDm("이번만 허용"),/답변|승인/);
    await query("UPDATE org_messenger_prompt SET body=body || $2::jsonb WHERE run_id=$1",[did,{confirm:true}]);
    await withheld("글로 답할 수 없는 질문은 단추 안내만 제공",replyDm("이번만 허용"),/단추/);
    await query("UPDATE org_messenger_prompt SET private=true WHERE run_id=$1",[did]);
    await running(dm,true,true);
    await withheld("따로 물은 승인에 대한 응답에는 비공개 단추·질문을 표시하지 않음",replyDm("이번만 허용"),/답변|승인/);
    await query("UPDATE org_messenger_prompt SET private=false,answerers=ARRAY['someone_else'] WHERE run_id=$1",[did]);
    await running(dm,true);
    await check("다른 사람에게 열린 질문은 내 요청을 가로채지 않음",replyDm("이번만 허용"),true);
    await query("UPDATE org_messenger_prompt SET answerers=ARRAY[$2::text],expires_at=now()-interval '1 minute' WHERE run_id=$1",[did,person]);
    await check("기한이 지난 질문은 새 요청을 막지 않음",replyDm("이번만 허용"),true);
    const [untouched]=await query("SELECT state,answer,answered_by,closed_at FROM org_messenger_prompt WHERE run_id=$1",[did]);
    chk("모든 응답 판정 뒤 질문은 원래대로 미응답",untouched.state==="open" && !untouched.answer && !untouched.answered_by && !untouched.closed_at);
    await query("DELETE FROM org_messenger_prompt WHERE run_id=$1",[did]);
    await running(dm,false);
    await check("기존 실행이 끝나면 현재 호출 규칙으로 복귀",mention,true);
    await query("UPDATE org_bridge_agent_route SET retired_at=now(),enabled=false WHERE bridge_id='preview'");
    await check("물러난 담당을 다른 에이전트로 바꾸지 않음",mention,false);
    await here(() => setAgentRoutes("preview", [], "boss"));
    await check("전달 대상이나 담당을 임의로 바꿀 수 없음",{...dm,simulation:{...dm.simulation,agent_key:"plain"}},false);
    await check("슬랙 출처를 일반 대화로 바꿀 수 없음",{...dm,purpose:"conversation"},false);
    await query("UPDATE org_slack_bridge SET channels = $1 WHERE id='preview'",[["D0000001"]]);
    await check("현재 채널 허용 목록에서 빠졌으면 거절",mention,false);
    await query("UPDATE org_slack_bridge SET enabled=false WHERE id='preview'");
    await check("꺼진 연결로 미리보기 불가",dm,false);
    await query("UPDATE org_slack_bridge SET enabled=true WHERE id='preview'");
    await query("DELETE FROM person_identity WHERE system='slack' AND external_id=$1",[person]);
    await check("예전 본인 확인만으로는 권한을 얻지 못함",dm,false);
    chk("슬랙 미리보기에서 접수·확인 정책 저장·발송 없음",!fired && beforeSlack===await saved());
  } finally {
    connectRuntime(null);
    accounts.judge = liveJudge;
  }
  const collect = (mode,opts={}) => ({purpose:"collect",simulation:{collect:{mode,app:"slack",...opts}}});
  const { recordMemberAiConnectors } = await import(D+"/org/store/member-ai-connectors.js");
  const { recordUnitListing, storeUnitItems } = await import(D+"/org/collect/unit-store.js");
  const { setClaudeCollectRunner } = await import(D+"/org/store/runtime-config.js");
  await here(() => recordMemberAiConnectors({memberId:"u1",provider:"claude",origin:"probe",
    servers:[{name:"claude.ai Slack",status:"connected"}]}));
  await here(() => recordUnitListing({member:"u1",app:"slack",instance:"TEAM_ORIGIN",connector:"Slack",verified:true,
    items:[{ref:"C01PVT911",kind:"channel",name:"PRIVATE_UNIT_NAME"}]}));
  await query("UPDATE collect_unit SET state='active' WHERE ref='C01PVT911'");
  await here(() => setClaudeCollectRunner("model"));
  const beforeCollect = await saved();
  await invalid("수집에 타인 계정을 입력할 수 없음",{purpose:"collect",simulation:{collect:{mode:"listing",app:"slack",member_id:"u2"}}});
  await check("앱을 고르지 않은 목록 확인은 거절",{purpose:"collect",simulation:{collect:{mode:"listing"}}},false);
  await check("예약은 수집에만 적용",collect("listing",{scheduled:true}),false);
  await check("점검을 지원하지 않는 수집기는 거절",collect("probe",{provider:"chatgpt"}),false);
  await disabled("collect_claude_run",collect("listing"));
  await disabled("session_create",{purpose:"conversation",simulation:{prompt:"새 대화"}});
  await readOnly("읽기 전용 요청에서 수집 실행을 거절",collect("listing"),/읽기 전용/);
  await readOnly("읽기 전용 요청에서 새 대화를 거절",{purpose:"conversation",simulation:{prompt:"새 대화"}},/읽기 전용/);
  await readOnly("읽기 전용 요청에서 수동 업무 시작을 거절",{purpose:"manual",simulation:{agent_key:"plain"}},/읽기 전용/);
  await readOnly("위탁은 읽기 전용 예외로 실제 입력 검사를 계속",{purpose:"delegate",simulation:{}},/위탁할 작업/);
  const periodic={purpose:"collect",simulation:{collect:{mode:"collect",scheduled:true}}};
  await check("정기 수집에서 특정 앱만 고를 수 없음",collect("collect",{scheduled:true}),false);
  for(const due_only of [true,false]) {
    await check("정기 수집에서는 수동 시각 필터를 함께 지정할 수 없음 "+due_only,
      {purpose:"collect",simulation:{collect:{...periodic.simulation.collect,due_only}}},false);
  }
  const list = await check("내 커넥터 목록 조회 시 고정 지시를 적용",collect("listing"),true);
  const probe = await check("점검 시 연결한 앱만 검사",collect("probe"),true);
  const read = await check("담당 수집 단위가 있으면 모델 수집 입력을 검사",collect("collect"),true);
  const { collectJob, newCollectRunId, COLLECT_PROBE_PROMPT } = await import(D+"/terminal/collect-run-script.js");
  const { collectOpening } = await import(D+"/agent-runtime/collect-opening.js");
  const { readGuide } = await import(D+"/agent-runtime/guide-store.js");
  const { listingPrompt } = await import(D+"/org/collect/collect-plan.js");
  const guide = await here(() => readGuide());
  for (const [mode, expected, prompt, maxTurns] of [["listing",list,listingPrompt("slack"),30],["probe",probe,COLLECT_PROBE_PROMPT,12]]) {
    const job = collectJob({runId:newCollectRunId(new Date(),"verify"),home:"",prompt,apps:["Slack"],maxTurns});
    const prepared = collectOpening(job,mode,guide,false);
    chk("실제 실행 준비와 문구·설정판·읽기 한도가 일치 " + mode,
      prepared.job.prompt === expected?.text && prepared.report.settingsRevision === expected.decision.revision &&
      expected.decision.settings.some(s=>s.key==="calls" && s.value?.turns===maxTurns));
  }
  const duplicate = await check("수집 전용 안내가 공통 안내와 같으면 한 번만 전달",{
    ...collect("listing"),patch:{revision:guide.revision,common:"공통 수집 안내",purposes:{collect:"공통 수집 안내"}}},true);
  chk("문구의 중복 사유를 표시하고 실제 안내는 바꾸지 않음",duplicate?.text?.split("공통 수집 안내").length===2 &&
    duplicate.excluded.some(row=>row.reason==="duplicate") && JSON.stringify(await here(() => readGuide()))===JSON.stringify(guide));
  chk("수집은 읽기만 허용하고 일반 세션 도구를 주지 않음",[list,probe,read].every(x=>
    x?.decision?.session_required===true && x.text && !x.decision.tools.length &&
    x.decision.settings.some(s=>s.key==="readOnly" && s.value===true) &&
    x.decision.settings.some(s=>s.key==="purpose" && s.value==="collect")));
  chk("비공개 수집 범위를 응답에 넣지 않음",!/(C01PVT911|TEAM_ORIGIN|PRIVATE_UNIT_NAME)/.test(JSON.stringify(read)));
  await check("다른 사람의 수집 연결은 쓸 수 없음",collect("listing"),false,other);
  await check("임의 명령으로 수집 대상을 바꾸지 못함",{purpose:"collect",simulation:{collect:{mode:"listing",app:"slack"},prompt:"직접 명령"}},false);
  await check("등록되지 않은 수집 연결은 거절",collect("listing",{app:"notion"}),false);
  const { setMemberAiRoute } = await import(D+"/org/store/connect-pref.js");
  await here(() => setMemberAiRoute("u1","slack","claude",false));
  await check("본인이 끈 앱의 목록 확인은 거절",collect("listing"),false);
  await check("본인이 끈 앱의 수집은 거절",collect("collect"),false);
  await here(() => setMemberAiRoute("u1","slack","claude",true));

  await query("INSERT INTO collect_run(run_id,member_id,started_at,mode) VALUES ('cr-20261230123456-abcxyz','u1',now(),'probe')");
  const busy = await check("실행 중에는 동일 구성원의 다른 수집을 거절",collect("listing"),false);
  chk("중복 판정을 표시하고 거절 사유에서 다른 실행 식별자를 제외",busy?.decision?.duplicate===true && !JSON.stringify(busy).includes("cr-20261230123456-abcxyz"));
  await query("DELETE FROM collect_run WHERE member_id='u1' AND run_id='cr-20261230123456-abcxyz'");
  await here(() => setClaudeCollectRunner("direct"));
  await here(() => recordMemberAiConnectors({memberId:"u1",provider:"claude",origin:"probe",
    servers:[{name:"claude.ai Slack",status:"connected"},{name:"claude.ai Gmail",status:"connected"}]}));
  await query("UPDATE org_member SET email='' WHERE id='u1'");
  const noMail = await check("메일함 주소가 없으면 직접 지메일 읽기를 거절",collect("listing",{app:"gmail"}),false);
  chk("메일함 주소 누락을 계정 연결 누락과 구분",noMail?.decision?.message?.includes("메일함"));
  await query("UPDATE org_member SET email='fixture@example.test' WHERE id='u1'");
  const mail = await check("본인의 메일 주소가 있으면 직접 읽기를 허용",collect("listing",{app:"gmail"}),true);
  chk("개인 주소를 응답에 드러내지 않음",!JSON.stringify(mail).includes("fixture@example.test"));
  const direct = await check("직접 읽기 설정인 경우 비세션 경로라고 알림",collect("listing"),true);
  chk("모델 없는 직접 수집에는 하네스 문구를 적용하지 않음",direct?.decision?.session_required===false &&
    direct.text==="" && !direct.parts.length && !direct.decision.tools.length &&
    !direct.decision.settings.some(s=>s.key==="harness" && s.value));
  chk("미리보기는 수집 예약·실행·확인 대기·읽은 위치를 바꾸지 않음",beforeCollect===await saved());

  // 자료가 있는 비공개 채널은 본인이 볼 수 있음을 확인한 뒤에만 읽는다.
  const [{ id: unit }] = await query("UPDATE collect_unit SET kind='private_channel',visibility='viewers' WHERE ref='C01PVT911' RETURNING id");
  await here(() => storeUnitItems(unit, [{ type:"message", provenance:{category:"messenger",system:"slack",instance:"TEAM_ORIGIN",
    external_id:"C01PVT911:1787300100.000100"},title:"HIDDEN_TITLE",body:"HIDDEN_BODY",fields:{ts:"1787300100.000100"}}],{member:"u1"}));
  await query("UPDATE collect_unit_member SET verified_at=NULL WHERE member_id='u1' AND unit_id=$1",[unit]);
  await here(() => setClaudeCollectRunner("model"));
  const held = await saved();
  const proof = await check("비공개 대상의 확인 읽기는 대기를 만들지 않고 판정",periodic,true);
  chk("확인 전 본문·원문 좌표를 감추고 실제 일정은 유지",!/(C01PVT911|1787300100|TEAM_ORIGIN|HIDDEN)/.test(JSON.stringify(proof)) &&
    proof?.decision?.settings.some(s=>s.key==="trigger" && s.value==="schedule") && held===await saved());
  await query("INSERT INTO collect_proof(unit_id,member_id,attempts,last_at) VALUES ($1,'u1',1,now())",[unit]);
  const limited = await saved();
  await check("방금 확인한 대상은 다시 읽지 않음",collect("collect"),false);
  chk("확인 제한에 걸려도 다시 읽을 시각·시도 수를 바꾸지 않음",limited===await saved());
  await query("UPDATE org_runtime_config SET collect_chatgpt_enabled=true WHERE id=1");
  await here(() => recordMemberAiConnectors({memberId:"u1",provider:"chatgpt",origin:"probe",servers:[{name:"Slack",status:"connected"}]}));
  const { setVisAxes } = await import(D+"/v6/visibility-axes.js");
  await here(() => setVisAxes({source:false}));
  const noAxis=await check("자료 공개범위가 꺼지면 챗지피티 직접 수집을 거절",collect("listing",{provider:"chatgpt"}),false);
  chk("자료 공개범위 제한을 연결 누락과 구분",noAxis?.decision?.message?.includes("공개"));
  await here(() => setVisAxes({source:true}));
  const gpt = await check("챗지피티 앱은 직접 읽기만 제공",collect("listing",{provider:"chatgpt"}),true);
  chk("챗지피티 직접 읽기는 세션 안내문을 사용하지 않음",gpt?.decision?.session_required===false && !gpt?.text);
  await check("챗지피티 앱에서 수집할 수 없는 연결은 거절",collect("listing",{provider:"chatgpt",app:"notion"}),false);
  await query("UPDATE org_runtime_config SET allow_member_ai_connectors=false WHERE id=1");
  await check("구성원 커넥터가 꺼지면 미리보기도 거절",collect("listing"),false);
});
