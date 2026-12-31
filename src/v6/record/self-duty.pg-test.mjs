// 에이전트가 자기 업무를 직접 관리한다. 정기 실행의 토큰으로 실제 요청 경계를 지난다.
import { D, policyWorld } from "./test-world.mjs";

await policyWorld("duty_self", async ({ W1, P, inW, callIt, chk, define, open, sql, token, record, attempt, mintToken, rest, scopes }) => {
  const key = "writer", audience = { scope: "group", placeKey: "lively:work:writer", memberId: null, hasExternal: false };
  const first = { key: "audit", title: "기록 검토", task_md: "미완료 항목 점검", enabled: true, cron: "0 8 * * 1" };
  const profile = { key, name: "기록 담당", sponsor_member: "sp", charter_md: "기록 검토", routines: [first] };
  await define(W1, profile);
  await define(W1, { ...profile, key: "other" });
  const requester = { actor: { system: "lively", externalId: "agent:" + key, kind: "automation", memberId: null, standing: "unknown", assurance: "none" }, trigger: "schedule", createdBy: null, appId: null };
  const run = await open({ conv: null, requester, audience, mode: "autonomous", agent: key });
  chk("정기 실행의 실제 신원", run.r.ok);
  const credential = await token(run.id);
  const act = (name, args) => callIt(credential, name, args);
  const list = async () => (await act("agent_duties", { agent: key })).json;
  const query = async () => (await sql(W1, "SELECT routines FROM agent WHERE key=$1", [key]))[0].routines;
  const jobs = async () => sql(W1, "SELECT id,cron_expr,enabled,version,updated_by FROM org_cron WHERE id LIKE 'agent:writer:%' ORDER BY id");
  const change = { agent: key, duty: "news", reason: "새 소식도 정리한다", patch: { title: "새 소식", task_md: "팀의 새 소식을 모아 정리한다", cron: "0 9 * * 2", enabled: true } };
  const start = await list(), initial = await jobs();
  chk("설정 조회는 판과 자기 업무를 보여 준다", !!start?.revision && start?.duties?.[0]?.key === "audit");
  chk("예약이 있는 업무는 다음 시각을 함께 보여 준다", Date.parse(start?.schedule?.audit?.next_at) > Date.now()
    && start.schedule.audit.last_at === null && start.schedule.audit.stopped === false, JSON.stringify(start?.schedule));
  const checkApply = (name, ctx) => attempt(() => inW(W1, () =>
    record.call(name, ctx, { ...change, revision: beforeRev, apply: true })));
  const beforeRev = (await list()).revision;
  const requesterSession = { surface:"mcp", member:"sp" };
  const heldPreview = await checkApply("agent_duty_preview", requesterSession);
  const heldSave = await checkApply("agent_duty_set", requesterSession);
  chk("책임자 대화의 바로 확정 거절은 미리보기와 저장에서 같다",
    heldPreview.code === "human_only" && heldSave.code === "human_only", [heldPreview.code,heldSave.code]);
  const webPreview = await checkApply("agent_duty_preview", {surface:"web", member:"boss", admin:true});
  chk("관리자 화면의 바로 확정은 미리보기에서 허용한다", webPreview.out?.decision === "apply", webPreview.code);
  const preview = await act("agent_duty_preview", change);
  chk("미리보기는 등록·예약·실행을 하지 않는다", preview.ok && preview.json?.decision === "apply" && (await query()).length === 1 && JSON.stringify(initial) === JSON.stringify(await jobs()));
  const op = { ...change, revision: start?.revision, op_key: "make-news-1" };
  const added = await act("agent_duty_set", op);
  const addedRows = await jobs(), next = await list();
  chk("사전 위임 없이 업무 생성과 예약 활성화", added.ok && added.json?.status === "applied" && next?.revision !== start?.revision
    && addedRows.length === 2 && addedRows[1].enabled && addedRows[1].updated_by === "agent:writer" && JSON.stringify(addedRows[0]) === JSON.stringify(initial[0]), added.text?.slice(0, 150));
  const replay = await act("agent_duty_set", op);
  chk("같은 요청을 다시 보내도 한 번만 적용한다", replay.ok && replay.json?.replayed && JSON.stringify(addedRows) === JSON.stringify(await jobs()));
  const set = (patch, opt = {}) => act("agent_duty_set", { ...change, patch, revision: next?.revision, ...opt });
  const invalid = await Promise.all([
    set({ enabled: false }, { revision: start?.revision }), set({ tools: ["anything"] }), set({ asked_by: "sp" }),
    set({ cron: "bad" }), set({ enabled: false }, { agent: "other" }), set({ timeout_min: 181 }),
  ]);
  chk("다른 판·권한·비용 계정·잘못된 시각·다른 담당·시간 초과를 모두 거절한다", invalid.every(x => !x.ok) && JSON.stringify(addedRows) === JSON.stringify(await jobs()));
  const edit = await set({ task_md: "보관된 항목만 정리한다", timeout_min: 20, enabled: false });
  const edited = (await query()).find(d => d.key === "news");
  chk("지시·상한·중지 동시 적용과 다른 업무 보존", edit.json?.status === "applied" && edited?.timeout_min === 20 && edited?.task_md === "보관된 항목만 정리한다"
    && !edited.enabled && !(await jobs())[1].enabled && (await query())[0].task_md === first.task_md);
  const on = await set({ enabled: true }, { revision: (await list())?.revision });
  chk("스스로 정지한 업무의 재활성화", on.json?.status === "applied" && (await jobs())[1].enabled);
  const detach = await set({ cron: "" }, { revision: (await list())?.revision });
  chk("업무를 남기고 일정만 해제한다", detach.json?.status === "applied" && (await jobs()).length === 1 && (await query()).length === 2);
  const remove = await set(undefined, { revision: (await list())?.revision, remove: true });
  chk("다른 업무와 그 일정을 건드리지 않고 한 건만 보관한다", remove.json?.status === "applied" && (await query()).length === 1 && JSON.stringify(initial) === JSON.stringify(await jobs()));
  const count = await sql(W1, "SELECT count(*)::int n FROM change_request WHERE proposed_by='agent:writer' AND status='applied'");
  chk("실제 적용 건마다 변경 전후가 하나씩 기록된다", count[0].n === 5, count);
  const undo = await set(undefined, { revision: (await list()).revision, undo: remove.json?.change_request_id });
  chk("보관을 되돌리면 당시 업무만 복구한다", undo.json?.status === "applied" && (await query())[1]?.task_md === edited?.task_md && (await jobs()).length === 1, undo.text?.slice(0,160));
  const refusal = await set(undefined, { revision: (await list()).revision, duty: "audit", undo: remove.json?.change_request_id });
  chk("다른 업무의 변경 번호를 적용하지 않는다", !refusal.ok && (await query())[0].task_md === first.task_md);
  const rev = (await list()).revision;
  const competing = await Promise.all([set({ title: "가" }, { revision: rev }), set({ title: "나" }, { revision: rev })]);
  chk("같은 판을 동시에 고치면 한쪽만 저장한다", competing.filter(x => x.json?.status === "applied").length === 1);
  const options = { model:"model-1", effort:"high", completion:"중복을 점검하고 숫자만 적는다", tools:["agent_duties"], skills:[], readOnly:true };
  const beforeOptions = (await list()).revision;
  const previewOptions = await act("agent_duty_preview",{ agent:key, duty:"news", patch:{execution:options} });
  const appliedOptions = await set({execution:options},{revision:beforeOptions});
  chk("허용된 도구와 업무 조건 축소는 에이전트 본인이 즉시 적용한다", appliedOptions.json?.status==="applied" && previewOptions.json?.effective?.sources?.model==="duty",appliedOptions.text?.slice(0,180));
  const input = {...run.input,runId:"r11888",dutyId:"news"};
  const resolved = await inW(W1,()=>P.resolvePolicy(input));
  const p = resolved.policy;
  chk("미리 본 모델과 응답 기준·시간·도구가 실제 실행에 반영된다", resolved.ok && p.setup.model===previewOptions.json.effective.values.model
    && p.setup.effort==="high" && p.setup.timeoutMin===20 && !p.setup.builtin && p.instructions.includes(options.completion)
    && p.tools.includes("agent_duties") && !p.tools.includes("agent_duty_set") && !p.assets.some(x=>x.kind==="skill"),resolved.message);
  if(resolved.ok) {
    const limited=await token(input.runId);
    const l=await callIt(limited,"agent_duties",{agent:key});
    const attempt=await callIt(limited,"agent_duty_set",{ ...change, revision:appliedOptions.json?.revision, patch:{enabled:false} });
    chk("실행에 발급한 토큰으로도 읽기 전용과 도구 선택을 강제한다",l.ok&&!attempt.ok&&((await list()).duties[1].enabled));
  }
  const gotOptions = (await list()).revision;
  const deniedOptions = await Promise.all([{identity:"member"},{node:"other"},{model:"--approve"},{hooks:{add:["external"]}},{account:"sp"}]
    .map(execution=>set({execution},{revision:gotOptions})));
  chk("모델 문자열을 통한 옵션 우회와 미허가 권한·계정·노드 지정을 거절한다",deniedOptions.every(x=>!x.ok));
  const reset = await set({execution:null},{revision:gotOptions});
  chk("명시적 초기화는 상속을 복원하고 열려 있는 이전 실행의 범위를 넓히지 않는다",reset.json?.status==="applied" &&
    !(await list()).duties[1].execution && !(await inW(W1,()=>P.resolvePolicy(input))).ok);
  {
    const { writeAgentJobPolicyRow }=await import(D+"/agent-jobs/store.js");
    const { invalidateAgentJobPolicyCache }=await import(D+"/org/policies/agent-job-policy.js");
    await inW(W1,async()=>{
      await writeAgentJobPolicyRow({max_timeout_min:30,default_timeout_min:12});
      invalidateAgentJobPolicyCache();
    });
    const revision=(await list()).revision;
    const bad={execution:{model:"gpt-5.4",readOnly:true}};
    const invalid=await act("agent_duty_preview",{agent:key,duty:"news",revision,patch:bad});
    const rejected=await set(bad,{revision});
    chk("읽기 전용에서 실행할 수 없는 모델은 업무 미리보기와 저장에서 같은 사유로 거절한다",
      [invalid,rejected].every(r=>!r.ok && /읽기 전용/.test(r.text)) && (await list()).revision===revision);
    const patch={timeout_min:60};
    const view=await act("agent_duty_preview",{agent:key,duty:"news",revision,patch});
    const saved=await set(patch,{revision});
    const runId="r11889";
    const applied=await inW(W1,()=>P.resolvePolicy({...input,runId}));
    const [entry]=await sql(W1,"SELECT settings FROM agent_run_policy WHERE run_id=$1",[runId]);
    const settings=entry?.settings;
    chk("60분을 신청해도 웍스 상한이 30분이면 업무 원본은 60분이고 미리보기와 실행은 30분으로 일치한다",
      saved.json?.status==="applied" && (await query()).find(d=>d.key==="news")?.timeout_min===60 &&
      view.json?.requested_timeout?.timeoutSec===3600 && view.json.requested_timeout.source==="duty" &&
      view.json.effective.values.timeoutSec===1800 && view.json.effective.sources.timeoutSec==="workspace" &&
      applied.policy?.setup?.timeoutMin===30 && settings?.timeoutSec===1800 && settings.sources.timeoutSec==="workspace" &&
      settings.requestedTimeout?.timeoutSec===3600 && settings.requestedTimeout.source==="duty" &&
      !!view.json.settings_revision && view.json.settings_revision===settings.settingsRevision,
      [view.json?.effective,settings,applied.message]);
  }
  await define(W1, { key, routines: (await query()).map(r => r.key === "news" ? { ...r, enabled: false } : r) });
  const stopped = await set({ enabled: true }, { revision: (await list()).revision });
  chk("사람이 멈춘 업무의 재가동은 승인을 기다린다", stopped.ok && stopped.json?.status !== "applied" && (await query())[1].enabled === false, stopped.text?.slice(0,140));
  const high = await set({ cron: "*/10 * * * *" }, { revision: (await list()).revision });
  chk("기본 실행 빈도를 넘으면 즉시 실행하지 않는다", high.ok && high.json?.status !== "applied" && (await jobs()).length === 1, high.text?.slice(0,160));
  // 업무를 보관하거나 예약을 떼어 자동 정지 상태까지 지우지 않는다.
  const audit="agent:writer:audit";
  await sql(W1,"UPDATE org_cron SET enabled=false,fail_streak=5,auto_disabled_at=now() WHERE id=$1",[audit]);
  const halted=(await list()).schedule?.audit;
  chk("연속 실패로 멈춘 예약은 다음 시각 없이 멈췄다고 보여 준다",halted?.stopped===true && halted.next_at===null,JSON.stringify(halted));
  const hold=await set({cron:""},{duty:"audit",revision:(await list()).revision});
  const blocked=await sql(W1,"SELECT enabled,auto_disabled_at IS NOT NULL AS stopped FROM org_cron WHERE id=$1",[audit]);
  chk("실패로 멈춘 예약을 떼었다 붙여 다시 켤 때는 담당자의 확인을 기다린다",
    hold.json?.decision==="review" && blocked.length===1 && !blocked[0].enabled && blocked[0].stopped);
  const rewrite = await set({ task_md:"새로 쓴 지시", enabled:false }, { revision:(await list()).revision });
  chk("사람이 멈춘 업무의 본문을 비활성 상태로 바꿔 원래 지시를 다시 등록하지 못한다",
    rewrite.json?.decision === "review" && (await query())[1]?.task_md === edited.task_md, rewrite.json?.decision);
  const copy=await set({title:"중복한 일",task_md:"  "+edited.task_md+"  ",enabled:true,cron:""},{duty:"again",revision:(await list()).revision});
  chk("사람이 멈춘 업무의 복제는 다른 이름을 써도 즉시 적용되지 않는다",copy.json?.decision==="review" &&
    !(await query()).some(x=>x.key==="again"));
  {
    const routine={...first,cron:""};
    const legacy="legacy-model";
    const invalidProfiles=[
      {model:"GPT-5.4",routines:[]},
      {model:"gpt-5.4",routines:[{...routine,execution:{readOnly:true}}]},
      {routines:[{...routine,execution:{model:"gpt-5[1m]"}}]},
    ];
    for (const [i,fields] of invalidProfiles.entries()) {
      const id="invalid-model-"+i;
      const rejected=await attempt(()=>define(W1,{...profile,key:id,...fields}));
      chk("새 에이전트 등록에서 모델과 업무의 실행 조건을 확인한다 "+i,
        rejected.code==="invalid" && /모델 이름|읽기 전용/.test(rejected.msg) &&
        !(await sql(W1,"SELECT 1 FROM agent WHERE key=$1",[id])).length,rejected);
    }
    await define(W1,{...profile,key:legacy,routines:[routine]});
    const legacyRequest={...run.input,agentKey:legacy,dutyId:routine.key,
      requester:{...requester,actor:{...requester.actor,externalId:"agent:"+legacy}},
      audience:{...audience,placeKey:"lively:work:"+legacy}};
    for (const [i,execution] of [{model:"GPT-5.4"},{model:"gpt-5.4",readOnly:true}].entries()) {
      await sql(W1,"UPDATE agent SET routines=$2::jsonb WHERE key=$1",[legacy,JSON.stringify([{...routine,execution}])]);
      const brief=await inW(W1,()=>P.workBrief({agentKey:legacy,routine:routine.key,trigger:"manual",wokenBy:"sp"}));
      const denied=await inW(W1,()=>P.resolvePolicy({...legacyRequest,runId:"old-model-"+i}));
      chk("구판의 모델 문제를 업무 접수와 실행 직전에 같은 사유로 알린다 "+i,
        brief.code==="policy_denied" && denied.code===brief.code && denied.message===brief.message &&
        /모델 이름|읽기 전용/.test(brief.message),[brief.code,brief.message,denied.code,denied.message]);
    }
    await define(W1,{key:legacy,stage:"paused"});
    const broken=await attempt(()=>define(W1,{key:legacy,stage:"working"}));
    const repaired=await define(W1,{key:legacy,stage:"working",routines:[{...routine,execution:{readOnly:true}}]});
    chk("기존 조합을 끌 수 있고, 다시 켜려면 충돌을 해소해야 한다",
      broken.code==="invalid" && /읽기 전용/.test(broken.msg) && repaired.status==="applied",[broken,repaired.status]);
  }
  {
    const who="sp", id="other", path="/api/ui/record/agents/"+id;
    const member=await inW(W1,()=>mintToken({ userId:who,memberId:who,scopes,label:"device-cli" },"pgt"));
    const current=async()=> (await rest(member.token,"GET",path+"/duties")).json;
    const changeBy=async(person,patch,opts={})=> {
      const revision=(await current())?.revision;
      return attempt(()=>inW(W1,()=>record.call("agent_duty_set",
        {surface:"web",member:person,asker:person,admin:person==="boss"},
        {agent:id,duty:first.key,reason:"예약 요청 확인",apply:true,revision,patch,...opts})));
    };
    const preview=await rest(member.token,"POST",path+"/duty/preview",{duty:first.key,patch:{asked_by:"me"}});
    const foreign=await rest(member.token,"POST",path+"/duty/preview",{duty:first.key,patch:{asked_by:"boss"}});
    const spoof=await callIt(credential,"agent_duty_preview",{agent:key,duty:first.key,patch:{asked_by:"me"}});
    chk("화면과 도구가 확인한 본인만 예약의 요청 계정을 지정한다",preview.status===200 &&
      preview.json?.after?.asked_by===who && foreign.status>=400 && !spoof.ok && !(await current())?.duties?.[0]?.asked_by,
      [preview.status,foreign.status,spoof.ok]);
    const start=await changeBy(who,{asked_by:"me"});
    const own=(await current())?.duties?.[0]?.asked_by;
    const clear=await changeBy("boss",{asked_by:null});
    const reset=(await current())?.duties?.[0]?.asked_by;
    chk("권한 있는 관리자도 다른 계정을 대입하지 않고 요청 계정을 해제할 수 있다",
      start.out?.status==="applied" && own===who && clear.out?.status==="applied" && !reset,
      [start.code,start.out?.status,own,clear.code,clear.out?.status,reset]);
    const undo=await changeBy("boss",undefined,{undo:clear.out?.change_request_id});
    chk("이전 변경을 되돌려도 타인의 예약 계정은 되살리지 않는다",
      undo.out?.status==="unchanged" && !(await current())?.duties?.[0]?.asked_by,[undo.code,undo.out?.status]);
    const selectAgain=await changeBy(who,{asked_by:"me"});
    const restore=await changeBy(who,undefined,{undo:selectAgain.out?.change_request_id});
    chk("계정 지정을 되돌리면 요청자가 비어 있던 상태로 돌아간다",
      restore.out?.status==="applied" && !(await current())?.duties?.[0]?.asked_by,[restore.code,restore.out?.status]);
  }
});
