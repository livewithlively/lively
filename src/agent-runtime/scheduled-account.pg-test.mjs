// 정기 업무의 접수와 실제 첫 구간 사이에 설정이 바뀌는 경우를 재현한다.
// 에이전트·정책·접수·구간은 실제 DB를 사용한다. 외부 로그인과 작업 실행은 시험용이다.
import { policyWorld, D } from "../v6/record/test-world.mjs";

await policyWorld("schedule_account", async ({ W1, P, inW, sql, define, chk }) => {
  const { createRuntime } = await import(D + "/agent-runtime/runtime.js");
  const { createAccounts } = await import(D + "/agent-runtime/account.js");
  const { FakeExecutor, work } = await import(D + "/agent-runtime/examples.js");
  const { agentItself } = await import(D + "/agent-runtime/work.js");
  const { accountLocation } = await import(D + "/agent-runtime/live.js");
  const key = "reporter", id = "agent:reporter:daily", routine = "daily";
  const duty = {
    key: routine, title: "아침 확인", cron: "0 9 * * *", enabled: true, task_md: "오늘 자료를 점검한다",
    asked_by: "boss", timeout_min: 20,
    execution: { model: "claude-opus-5-5", node: "workspace", completion: "세 건만 보고한다" },
  };
  await define(W1, { key, name:"확인 담당", sponsor_member:"sp", charter_md:"새 소식을 확인한다", routines:[{ ...duty, asked_by:undefined }] });
  const setDefault = (model, node) => sql(W1, "UPDATE agent SET run_setup=$2::jsonb WHERE key=$1", [key, JSON.stringify({ model, node })]);
  await setDefault("gpt-6.2-sol","mac");
  const setDuty = (d) => sql(W1, "UPDATE agent SET routines=$2::jsonb WHERE key=$1", [key, JSON.stringify([d])]);
  await setDuty(duty);
  const base = await inW(W1, () => accountLocation(key));
  chk("기본 설정은 OpenAI와 지정한 컴퓨터를 쓴다", base.provider==="openai" && !!base.place);
  const requester = { actor:agentItself(key), trigger:"schedule", createdBy:"boss", appId:null, asker:"boss" };
  const quick = [], picks = [], executor = new FakeExecutor();
  const accounts = createAccounts({
    surface: async () => true,
    runsOn: accountLocation,
    picker: { pick: async q => {
      picks.push(q);
      const retry = q.tried?.length;
      return { use:{ account:{ kind:"login", provider:q.provider, id:retry ? "sp" : "boss" },
        why:retry ? "assigned" : "requester" }, note:null };
    } },
  });
  const rt = createRuntime({
    policy: () => P, messenger: () => null, executor, account: q => accounts.judge(q),
    isManager: async () => false, later: (fn,ms) => { if (ms <= 100) quick.push(fn); }, now:Date.now,
  });
  let event = 0;
  const start = (overrides={}) => inW(W1, () => rt.startWork(work({
    workspaceId:W1, requester, agentKey:key, routine, eventId:"cron:"+id+":"+(++event), ...overrides,
  })));
  const drain = () => inW(W1, async () => { while (quick.length) await quick.shift()(); });
  const read = async (r) => (await sql(W1,"SELECT * FROM org_agent_run WHERE id=$1",[r.runId.slice(1)]))[0];
  const finish = async (r, outcome = {status:"done", text:"확인했어요"}) => {
    const last = executor.of(r.runId).at(-1);
    if (!last || (await read(r)).ended_at) return;
    executor.end(last.ref,outcome);
    await inW(W1, () => rt.segmentEnded(last.ref));
    await drain();
  };
  const change = { ...duty, execution:{...duty.execution, completion:"세부 내용을 모두 보고한다"} };
  const blocked = { status:"failed", code:"limit_reached", message:"한도", seat:"login:anthropic:boss", touched:false };

  // 실행을 맡은 시계의 점유는 접수 때만 필요하다. 구간을 시작할 때는 저장된 업무 판을 다시 본다.
  {
    const token="11111111-2222-4333-8444-555555555555";
    const [owned]=await sql(W1,`UPDATE org_cron SET claim_id=$2,claim_until=now()+interval '5 minutes'
      WHERE id=$1 RETURNING version`,[id,token]);
    const claim={version:Number(owned.version),token,cron:duty.cron};
    const denied=async (label,scheduleClaim)=>{
      const before=picks.length, result=await start({scheduleClaim});
      chk(label,result.status==="refused" && result.code==="not_allowed" && picks.length===before,
        [result.status,result.code,picks.length-before]);
    };
    await denied("다른 시계가 선점한 예약은 계정을 고르지 않는다",{...claim,token:"21111111-2222-4333-8444-555555555555"});
    await denied("다른 판의 예약은 계정을 고르지 않는다",{...claim,version:claim.version+1});
    await denied("점유한 시각과 다른 일정은 계정을 고르지 않는다",{...claim,cron:"5 9 * * *"});
    await sql(W1,"UPDATE org_cron SET claim_until=now()-interval '1 second' WHERE id=$1",[id]);
    await denied("점유 번호와 판이 같아도 기한이 지났으면 거절한다",claim);
    await sql(W1,"UPDATE org_cron SET claim_until=now()+interval '5 minutes' WHERE id=$1",[id]);
    const current=await start({scheduleClaim:claim});
    chk("유효한 점유를 가진 시계가 접수한다",current.status==="accepted",current.status);
    await sql(W1,"UPDATE org_cron SET claim_id=NULL,claim_until=NULL WHERE id=$1",[id]);
    await drain();
    if (current.status==="accepted") {
      const row=await read(current);
      chk("점유를 반환해도 접수된 구간은 시작하며 점유 번호는 실행 기록에 남기지 않는다",
        executor.of(current.runId).length===1 && !JSON.stringify(row).includes(token));
      await finish(current);
    }
  }

  for (const [why, alter] of [
    ["요청자 해제", () => setDuty({ ...change, asked_by:null })],
    ["업무 지시 변경", () => setDuty({ ...duty, task_md:"다른 자료를 점검한다" })],
    ["응답 방식 변경", () => setDuty({ ...duty, execution:{ ...duty.execution, response:"보고서로 작성한다" } })],
    ["시간제한 변경", () => setDuty({ ...duty, timeout_min:50 })],
    ["예약 판 변경", () => sql(W1, "UPDATE org_cron SET version=version+1 WHERE id=$1", [id])],
    ["같은 요청자의 실행 조건 변경", () => setDuty(change)],
    ["정기 업무를 만든 사람 변경", () => sql(W1, "UPDATE org_cron SET updated_by='u1' WHERE id=$1", [id])],
    ["구판 접수의 업무 판 누락", r => sql(W1,"UPDATE org_agent_run SET work=work-'dutyRevision' WHERE id=$1",[r.runId.slice(1)])],
  ]) {
    const r = await start();
    if (r.status !== "accepted") throw new Error("업무 접수 실패 " + JSON.stringify(r));
    const before = picks.length;
    await alter(r);
    await drain();
    const row = await read(r);
    chk("첫 구간 전 " + why + " 시 이전 사람의 계정으로 시작하지 않는다",
      row.state==="failed" && !executor.of(r.runId).length && before===picks.length, row.state);
    await finish(r);
    await setDuty(duty);
    await sql(W1, "UPDATE org_cron SET updated_by='boss' WHERE id=$1",[id]);
  }
  const stale = await start({ requester:{ ...requester, asker:"u2" } });
  chk("접수한 예약에 적힌 부탁자와 지금 값이 다르면 받지 않는다", stale.status==="refused", stale.status);
  await drain();
  await finish(stale);

  picks.length = 0;
  const live = await start();
  await drain();
  await finish(live,blocked);
  const launches = executor.of(live.runId);
  chk("접수·첫 구간·다음 계정 선택·재시도에 같은 업무 모델과 컴퓨터가 적용된다",
    picks.length===4 && picks.every(q=>q.provider==="anthropic" && q.place===null) &&
    launches.length===2 && launches.every(s=>s.account.provider==="anthropic" && s.policy.setup.node===null),
    picks.map(q=>[q.provider,q.place?.owner]));
  await finish(live);

  // 업무가 모델과 컴퓨터를 모두 지정했으므로 이 실행에 쓰이지 않는 기본값은 달라져도 된다.
  const fixed = await start();
  await setDefault("claude-opus-5-5","another");
  await drain();
  chk("사용하지 않는 기본 모델·컴퓨터 변경은 진행 중인 업무에 영향이 없다",
    executor.of(fixed.runId).length===1 && executor.of(fixed.runId)[0].policy.setup.node===null);
  await finish(fixed);

  await setDefault("claude-opus-5-5","mac");
  await setDuty({ ...duty, execution:{model:"gpt-6.2-sol"} });
  picks.length = 0;
  const gpt = await start();
  await drain();
  chk("반대 방향에서도 업무의 GPT 계정과 상속한 컴퓨터를 고른다",
    picks.length===2 && picks.every(q=>q.provider==="openai" && !!q.place) &&
    executor.of(gpt.runId)[0]?.policy.setup.node==="mac" && executor.of(gpt.runId)[0]?.account.provider==="openai");
  await finish(gpt);

  const moved = await start();
  const before = picks.length;
  await setDefault("claude-opus-5-5","another");
  await drain();
  chk("상속한 컴퓨터가 바뀌면 기존 접수로 새 컴퓨터에 계정을 주지 않는다",
    (await read(moved)).state==="failed" && before===picks.length);
  await finish(moved);
  await setDefault("gpt-6.2-sol","mac");
  await setDuty(duty);

  const retry = await start();
  await drain();
  await setDuty({ ...change, asked_by:null });
  const attempts = picks.length;
  await finish(retry,blocked);
  chk("한도 초과 뒤 부탁자가 달라지면 이전 부탁자의 다음 계정도 고르지 않는다",
    (await read(retry)).state==="failed" && executor.of(retry.runId).length===1 && attempts===picks.length);
  await finish(retry);

  const fakeWake = await start({ eventId:"wake:00000000-0000-4000-8000-000000000002", requester:{ ...requester, createdBy:null, asker:"u2" } });
  chk("관리자가 아닌 사람을 관리자의 정기 업무 깨우기로 받지 않는다",fakeWake.status==="refused",fakeWake.status);

  const wake = await start({ eventId:"wake:00000000-0000-4000-8000-000000000001", requester:{ ...requester, createdBy:null } });
  await drain();
  chk("관리자가 화면에서 직접 깨우면 예약의 부탁자와 달라도 자기 계정으로 시작한다",
    executor.of(wake.runId).length===1 && executor.of(wake.runId)[0].requester.asker==="boss",wake.status);
  await finish(wake);
});
