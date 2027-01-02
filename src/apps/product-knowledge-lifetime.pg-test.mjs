// 지식 이름과 판은 지웠다가 다시 만들면 같아진다. 실제 저장·발행·접수·재개를 확인한다.
// 예약 발행과 수동 소비만 사용한다. 외부 실행기, 모델, 개인 계정은 호출하지 않는다.
import { readFileSync } from "node:fs";
import { D, policyWorld } from "../v6/record/test-world.mjs";

await policyWorld("knowledge_lifetime", async ({ W1, W2, inW, sql, chk, define, record }) => {
  const here = fn => inW(W1,fn);
  const query = (text, values) => sql(W1,text,values);
  const { parseAppManifest } = await import(D+"/apps/manifest.js");
  const { upsertKnowledge, setKnowledgeLifecycle, deleteKnowledge } = await import(D+"/v6/knowledge-store.js");
  const { drainProductEvents } = await import(D+"/apps/product-outbox.js");
  const { savedKnowledgeEvent } = await import(D+"/apps/product-events.js");
  const { deliverSignals, validSignal, publishAppEvent } = await import(D+"/agent-runtime/event-queue.js");
  const app="company-brain", agent="reader";
  const manifest=parseAppManifest(JSON.parse(readFileSync(new URL("../../apps/builtin/company-brain/lively-app.json",import.meta.url),"utf8")));
  await query(`INSERT INTO org_app(id,version,title,manifest,status,content_hash,source,enabled)
    VALUES ($1,$2,$3,$4,'active','test','{"kind":"builtin"}',true)`,
    [app,manifest.version,manifest.title,JSON.stringify(manifest)]);
  await define(W1,{key:agent,name:"검토 담당",sponsor_member:"sp",charter_md:"공개된 지식을 확인합니다.",
    routines:[{key:"read",title:"변경 점검",task_md:"승인된 판을 확인합니다.",enabled:true,cron:""}],
    requesters:[{kind:"app",id:app}]});
  const rule=await here(()=>record.call("agent_trigger_set",{surface:"web",member:"sp",asker:"sp"},{
    agent,trigger:"saved",revision:0,apply:true,reason:"새로 공개된 문서를 확인합니다.",
    patch:{app,kind:"event",name:"knowledge.saved",duty:"read",delay_seconds:600},
  }));
  await query("INSERT INTO category(key,name) VALUES('lt-docs','시험용 문서') ON CONFLICT DO NOTHING");
  const origin={scheduled:true}, ctx={actor:"u1",source:"web",origin};
  const save=(name,body_md,lifecycle="active")=>here(()=>upsertKnowledge(
    {name,body_md,lifecycle,category:"lt-docs",title:"비공개 제목",type:"reference"},ctx,{deferPost:true}));
  const activate=name=>here(()=>setKnowledgeLifecycle(name,"active",ctx));
  const remove=name=>here(()=>deleteKnowledge(name,ctx));
  const staged=name=>query(`SELECT signal FROM agent_event_outbox WHERE signal->'fields'->>'knowledge_id'=$1`,[name]);
  const queued=name=>query(`SELECT id,state,run_id,signal FROM agent_event_queue WHERE signal->'fields'->>'knowledge_id'=$1
    ORDER BY created_at,id`,[name]);
  const flush=()=>here(()=>drainProductEvents());
  const send=signal=>here(()=>publishAppEvent(app,signal,origin));
  const valid=id=>here(()=>validSignal(id,agent));
  let run=200;
  async function receive(name) {
    await query(`UPDATE agent_event_queue SET available_at=now()-interval '1 second'
      WHERE state='queued' AND signal->'fields'->>'knowledge_id'=$1`,[name]);
    const messages=[];
    await here(()=>deliverSignals(async request=>{
      messages.push({id:request.eventId,...JSON.parse(request.text).fields});
      return {status:"accepted",runId:"r"+(++run),conversationId:"c1",ahead:0};
    },20));
    return messages;
  }

  const name="lt-new";
  await save(name,"첫 원문");
  const first=(await staged(name))[0].signal;
  await flush();
  const original=(await queued(name))[0];
  const resent=await send(first);
  chk("LT1 저장한 판의 재전송은 같은 접수 번호만 반환하고 제목·본문과 시각을 전달하지 않는다",
    rule.status==="applied" && resent.replayed && resent.ids.length===1 && resent.ids[0]===original.id &&
    Object.keys(first.fields).sort().join(",")==="knowledge_id,version" &&
    !/첫 원문|비공개 제목/.test(JSON.stringify(first)));
  await remove(name);
  await save(name,"둘째 원문");
  const newer=(await staged(name))[0].signal;
  await flush();
  const recreated=await queued(name);
  const prior=await send(first);
  const received=await receive(name);
  chk("LT2 이전 1판을 다시 열지 않고 새 문서 1판만 별도 접수하여 전달한다",
    first.event_id!==newer.event_id && newer.fields.version===1 && recreated.length===2 &&
    prior.replayed && prior.ids.length===1 && prior.ids[0]===original.id &&
    received.length===1 && received[0].id!==original.id && received[0].id===recreated[1].id &&
    (await queued(name))[0].state==="canceled" && await valid(received[0].id));

  const edits="lt-edits";
  const history=[];
  for (let i=1;i<=5;i++) {
    await save(edits,"수정 "+i);
    history.push((await staged(edits))[0].signal);
    await flush();
  }
  const actual=await receive(edits);
  chk("LT3 1~5판을 접수해도 실행 직전까지 유효한 5판만 전달한다",
    history.map(s=>s.fields.version).join(",")==="1,2,3,4,5" && actual.length===1 && actual[0].version===5 &&
    (await queued(edits)).filter(r=>r.state==="canceled").length===4);
  const completed=(await queued(edits)).find(r=>r.signal.fields.version===5);
  await query("UPDATE knowledge SET body_md='외부에서 바뀐 내용' WHERE name=$1",[edits]);
  chk("LT4 같은 판 번호라도 본문이 바뀌면 기존 실행을 재개하지 않고 과거 접수와 결과는 남긴다",
    completed?.run_id && !await valid(completed.id) && (await queued(edits)).some(r=>r.id===completed.id && r.run_id===completed.run_id));

  const pending="lt-pending";
  await save(pending,"승인 전","pending");
  const wait=(await staged(pending)).length+(await queued(pending)).length;
  await activate(pending);
  await activate(pending);
  const once=await queued(pending);
  await remove(pending);
  await save(pending,"동명 승인 전","pending");
  const untouched=(await queued(pending)).length;
  await activate(pending);
  await activate(pending);
  const twice=await queued(pending);
  const fresh=await receive(pending);
  chk("LT5 두 동명 지식은 첫 승인마다 따로 접수하며 같은 승인 반복은 무시한다",
    !wait && once.length===1 && untouched===1 && twice.length===2 && twice[0].signal.event_id!==twice[1].signal.event_id &&
    fresh.length===1 && fresh[0].id===twice[1].id);

  const backlog="lt-backlog";
  await save(backlog,"처음 기록");
  const stale=(await staged(backlog))[0].signal;
  await remove(backlog);
  await save(backlog,"새로 기록");
  const awaiting=await staged(backlog);
  await flush();
  const posted=await queued(backlog);
  await send(stale);
  chk("LT6 접수 전 삭제·재생성된 원문은 새 발행을 가로막거나 재전송으로 다시 살아나지 않는다",
    awaiting.length===2 && posted.length===1 && posted[0].signal.event_id!==stale.event_id &&
    (await queued(backlog)).length===1 && !(await staged(backlog)).length);
  const delayed="lt-delayed";
  await save(delayed,"대기 중");
  await save(delayed,"접수할 최신판");
  await flush();
  const live=await queued(delayed);
  chk("LT7 접수 전 판이 바뀌면 최신판만 발행한다",live.length===1 && live[0].signal.fields.version===2);
  const changed="lt-source";
  await save(changed,"다른 방식으로 수정할 문서");
  await query("UPDATE knowledge SET body_md='바뀐 원문' WHERE name=$1",[changed]);
  await flush();
  chk("LT8 판을 올리지 않는 원문 수정도 발행 전에 차단한다",!(await queued(changed)).length);

  const legacy="lt-legacy";
  await query("INSERT INTO knowledge(name,body_md,version) VALUES($1,'기존 기록',1)",[legacy]);
  const old=savedKnowledgeEvent(legacy,1);
  const oldAck=await send(old);
  const oldStarted=await receive(legacy);
  chk("LT9 이전 방식의 번호도 원문이 유효하면 접수·실행·재개된다",
    oldAck.ids.length===1 && oldStarted.length===1 && await valid(oldAck.ids[0]));
  await remove(legacy);
  await query("INSERT INTO knowledge(name,body_md,version) VALUES($1,'다른 기록',1)",[legacy]);
  chk("LT10 구판 사건은 동명 지식을 대신 열 수 없다",!await valid(oldAck.ids[0]));
  const legacyWait="lt-legacy-old";
  await query("INSERT INTO knowledge(name,body_md,version) VALUES($1,'삭제할 기록',1)",[legacyWait]);
  const unsent=savedKnowledgeEvent(legacyWait,1);
  await remove(legacyWait);
  await query("INSERT INTO knowledge(name,body_md,version) VALUES($1,'교체된 기록',1)",[legacyWait]);
  chk("LT11 삭제 이력이 있어 구별할 수 없는 구판 사건은 발행하지 않는다",!(await send(unsent)).ids.length);

  const precise="lt-micros";
  const recreate=async time=>{
    await query(`INSERT INTO knowledge(name,body_md,lifecycle,created_at,body_updated_at)
      VALUES($1,'동일한 원문','pending',$2::timestamptz,'2026-01-01T00:00:00.456Z')`,[precise,time]);
    await activate(precise);
  };
  await recreate("2026-01-01T00:00:00.123001Z");
  // 삭제 이력의 도움 없이 두 생성 시각만으로 구별해야 한다.
  await query("DELETE FROM knowledge WHERE name=$1",[precise]);
  await recreate("2026-01-01T00:00:00.123002Z");
  const micros=await queued(precise);
  chk("LT12 문서 생성 시각만 1마이크로초 차이나도 두 첫 승인을 구별한다",
    micros.length===2 && micros[0].signal.event_id!==micros[1].signal.event_id && (await receive(precise)).length===1);

  const revoked="lt-private";
  await save(revoked,"권한 회수 전");
  await flush();
  const before=await queued(revoked);
  await query("UPDATE knowledge SET visibility='members' WHERE name=$1",[revoked]);
  chk("LT13 담당의 열람 권한과 웍스 경계를 그대로 지킨다",before.length===1 && !(await receive(revoked)).length &&
    !(await sql(W2,"SELECT 1 FROM agent_event_queue")).length);

  // 가져오기와 복원은 과거 작성·수정 시각을 그대로 보존할 수 있다.
  const imported=async (id,body,lifecycle="pending")=>query(`INSERT INTO knowledge(name,body_md,lifecycle,created_at,body_updated_at)
    VALUES($1,$2,$3,'2026-01-01T00:00:00.123Z','2026-01-02T00:00:00.456Z')`,[id,body,lifecycle]);
  const preserved="lt-import";
  await imported(preserved,"가져온 원문");
  await activate(preserved);
  await remove(preserved);
  await imported(preserved,"작성 시각이 같은 다른 원문");
  await activate(preserved);
  const restored=await queued(preserved);
  const reissued=await receive(preserved);
  chk("LT14 삭제 뒤 옛 작성·수정 시각까지 같은 문서를 승인해도 새 판만 전한다",
    restored.length===2 && restored[0].signal.event_id!==restored[1].signal.event_id &&
    reissued.length===1 && reissued[0].id===restored[1].id);
  const importedLegacy="lt-import-old";
  await imported(importedLegacy,"처음 가져온 원문","active");
  const accepted=await send(savedKnowledgeEvent(importedLegacy,1));
  await remove(importedLegacy);
  await imported(importedLegacy,"가져오기로 교체한 원문","active");
  chk("LT15 구판 접수 뒤 삭제하고 옛 시각을 유지한 새 원문을 가져오면 전달하지 않는다",
    accepted.ids.length===1 && !(await receive(importedLegacy)).length);

  // 실제 저장 시 남기는 감사 기록과 수신자 목록은 유지하고 배포 전의 사건 번호만 재현한다.
  const stageOld=async id=>{
    await save(id,"발행 전 저장");
    const old=savedKnowledgeEvent(id,1);
    await query(`UPDATE agent_event_outbox SET event_id=$1,signal=$2::jsonb WHERE signal->'fields'->>'knowledge_id'=$3`,
      [old.event_id,JSON.stringify(old),id]);
  };
  const oldChanged="lt-staged-changed",oldIntact="lt-staged-intact";
  await stageOld(oldChanged);
  await stageOld(oldIntact);
  await query("UPDATE knowledge SET body_md='대기 중 바뀐 원문' WHERE name=$1",[oldChanged]);
  await query("UPDATE knowledge SET sort=91,updated_at=now() WHERE name=$1",[oldIntact]);
  await flush();
  chk("LT16 구판 발행 대기 중 판을 올리지 않고 본문만 바꾸면 이전 저장 사건을 접수하지 않는다",
    !(await queued(oldChanged)).length && !(await staged(oldChanged)).length);
  chk("LT17 정렬만 바뀐 구판 발행 대기 건은 그대로 접수·전달한다",
    (await queued(oldIntact)).length===1 && (await receive(oldIntact)).length===1);
});
