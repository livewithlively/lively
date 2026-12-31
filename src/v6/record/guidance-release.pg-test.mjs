// 전환·복귀 시험. 구판 빌드를 함께 주면 같은 임시 DB에서 실제 이전 판으로도 읽고 승인한다.
import "../../../scripts/test-app-isolation.mjs";
import { pathToFileURL } from "node:url";
import { D,policyWorld } from "./test-world.mjs";
import { oldRecords } from "./testdata/old-records.mjs";

await policyWorld("guidance_release",async ({ W1,W2,sql,inW,record,own,chk,define,itemsPool })=>{
  const {migrateAgentGuidance,prepareAgentGuidance,registerAgentGuidanceBridge}=await import(D+"/v6/schema/agent-memory.js");
  const upgrade=async ()=>{
    await prepareAgentGuidance(own);
    await registerAgentGuidanceBridge(own);
    await migrateAgentGuidance(own);
  };
  const key="release-editor", agent={key,name:"교정 담당",sponsor_member:"sp",charter_md:"글을 읽습니다."};
  const web={surface:"web",member:"boss",admin:true};
  const reviewer={surface:"web",member:"sp"};
  const call=(ws,tool,args,user=web)=>inW(ws,()=>record.call(tool,user,args));
  const update=(ws,value)=>call(ws,"agent_define",{key,instructions_md:value,reason:"지침을 바꿉니다.",apply:true});
  const brief=ws=>call(ws,"agent_brief",{agent:key});
  const rows=(ws,origin)=>sql(ws,`SELECT m.* FROM knowledge_agent_memory m JOIN agent a ON m.owner_agent=a.id
    WHERE a.key=$1 AND m.origin=$2 AND m.personal_member='' ORDER BY m.id`,[key,origin]);
  const doc=async ws=>(await rows(ws,"instruction"))[0];
  const oldRead=async ws=>(await sql(ws,"SELECT instructions_md FROM agent WHERE key=$1",[key]))[0].instructions_md;
  // 원칙을 새로 내는 도구는 없다. 옛 판이 남긴 변경안을 심고 판정만 한다.
  const old=oldRecords((text,params)=>itemsPool.query(text,params));
  const decided=async (ws,input)=>{
    const id=await inW(ws,()=>old.principle(web,{...input,reason:"원칙을 정합니다."}));
    return call(ws,"change_review",{id,action:"approve"});
  };
  const principle=(ws,statement)=>decided(ws,{agent:key,add:[{statement,rationale_md:"검토한 근거입니다."}]});

  // 이전 판에는 개인 기억 원본에 대한 쓰기가 없다. agent·principle을 바꾸고 같은 거래에서 변경안을 확정했다.
  const oldApply=(ws,propose,write)=>{
    return inW(ws,async ()=>{
      const proposed=await propose();
      const tx=await itemsPool.connect();
      try {
        await tx.query("BEGIN");
        await write(tx,proposed);
        await tx.query(`UPDATE change_request SET status='applied',reviewed_by='sp',reviewed_at=now(),applied_at=now()
          WHERE id=$1 AND status='proposed'`,[proposed]);
        await tx.query("COMMIT");
      } catch(e) { await tx.query("ROLLBACK");throw e; }
      finally { tx.release(); }
    });
  };
  const oldUpdate=(ws,value)=>oldApply(ws,async ()=>(await record.call("agent_define",web,{key,instructions_md:value,reason:"이전 판에서 제안합니다."})).change_request_id,tx=>tx.query(
    "UPDATE agent SET instructions_md=$1,updated_at=now() WHERE key=$2",[value,key]));
  // 이전부터 존재하는 웍스와 새 코드에서 처음 만든 웍스. 두 웍스의 에이전트 키는 같다.
  await define(W1,agent);
  await sql(W1,"UPDATE agent SET instructions_md='원래 지침' WHERE key=$1",[key]);
  await upgrade();
  await define(W2,{...agent,instructions_md:"새 웍스의 지침"});
  await sql(W1,`INSERT INTO knowledge_agent_memory(name,owner_agent,author,personal_member,title,body_md,pinned)
    SELECT 'memory:'||gen_random_uuid(),id,'u1','u1','내 메모','개인만 읽는 내용',true FROM agent WHERE key=$1`,[key]);
  chk("이전 지침이 한 번만 옮겨지고 새 웍스에서 승인한 지침은 구판에도 전달된다",
    (await doc(W1))?.body_md==="원래 지침" && await oldRead(W2)==="새 웍스의 지침");
  await update(W1,"바꾼 지침");
  const current=await doc(W1);
  chk("구판의 읽기와 신규 담당의 지침·수정 이력이 일치한다",
    await oldRead(W1)==="바꾼 지침" && (await brief(W1)).agent.instructions_md==="바꾼 지침" &&
    current.version===2 && current.history[0].body_md==="원래 지침");
  const proposal=await call(W1,"agent_define",{key,instructions_md:"제안만 한 내용",reason:"검토를 요청합니다."});
  await call(W1,"change_review",{id:proposal.change_request_id,action:"reject",note:"기존 지침을 유지합니다."},reviewer);
  chk("반려한 문구를 어느 판에서도 적용하지 않는다",await oldRead(W1)==="바꾼 지침" && (await doc(W1)).version===2);
  await update(W1,"");
  await migrateAgentGuidance(own);
  chk("철회하고 다시 갱신한 뒤에도 구판에서 전 지침이 살아나지 않는다",
    !(await oldRead(W1)) && !(await brief(W1)).agent.instructions_md && (await doc(W1)).archived);
  await oldUpdate(W1,"복귀 후 지침");
  const revised=await doc(W1);
  chk("복귀한 구판의 승인은 다음 부팅 전에도 현행 지침과 승인자·이력에 반영된다",
    revised?.version===4 && revised.author==="sp" && !revised.archived && revised.pinned &&
    revised.history[2].archived && (await brief(W1)).agent.instructions_md==="복귀 후 지침");
  await oldUpdate(W2,"");
  await upgrade();
  await upgrade();
  chk("새 웍스에서 구판으로 철회한 뒤 다시 갱신해도 다른 웍스나 사적인 기억이 섞이지 않는다",
    (await doc(W2))?.archived && (await doc(W2)).version===2 && (await doc(W1)).version===4 &&
    await oldRead(W1)==="복귀 후 지침" && !(await oldRead(W2)) &&
    (await sql(W1,"SELECT body_md,version FROM knowledge_agent_memory WHERE personal_member='u1'"))
      .some(x=>x.body_md==="개인만 읽는 내용" && x.version===1));
  const created=await principle(W1,"원문과 수치를 대조합니다.");
  const id=created.principle_ids[0];
  const original=(await sql(W1,"SELECT statement FROM principle WHERE id=$1",[id]))[0];
  chk("신판이 승인한 원칙은 구판에도 문서 번호 대신 원문으로 보인다",
    original.statement==="원문과 수치를 대조합니다." && (await rows(W1,"principle"))[0].body_md===original.statement);
  // 호환 처리 도입 전 중간 판을 쓴 DB의 모습도 별도 거래에서 재현한 뒤 되돌린다.
  await own.query("BEGIN");
  try {
    await own.query("ALTER TRIGGER agent_guidance_from_release ON change_request RENAME TO pgt_old_install");
    await own.query("UPDATE agent SET instructions_md='원래 지침' WHERE key=$1 AND tenant_id=$2",[key,W1]);
    await own.query(`UPDATE principle p SET statement=m.name FROM knowledge_agent_memory m
      WHERE p.id=$1 AND p.tenant_id=$2 AND m.tenant_id=p.tenant_id AND m.owner_agent=p.agent_id
        AND m.origin='principle' AND m.origin_ref=p.id`,[id,W1]);
    await upgrade();
    await upgrade();
    const [fixed]=(await own.query(`SELECT a.instructions_md,p.statement FROM agent a JOIN principle p
      ON p.tenant_id=a.tenant_id AND p.agent_id=a.id WHERE p.id=$1 AND p.tenant_id=$2`,[id,W1])).rows;
    chk("중간 판의 오래된 지침과 문서 번호는 원래 승인한 본문으로 한 번만 복원한다",
      fixed.instructions_md==="복귀 후 지침" && fixed.statement===original.statement);
  } finally { await own.query("ROLLBACK"); }
  const replace={statement:"원문과 기간을 대조합니다.",rationale_md:"기간이 중요합니다.",supersedes_id:id};
  await oldApply(W1,()=>old.principle(web,{agent:key,add:[replace]}),async(tx,change)=>{
    await tx.query(`INSERT INTO principle(agent_id,statement,rationale_md,status,supersedes_id,valid_from,change_request_id,created_by)
      SELECT id,$1,$2,'active',$3,now(),$4,'sp' FROM agent WHERE key=$5`,[replace.statement,replace.rationale_md,id,change,key]);
    await tx.query("UPDATE principle SET status='retired',valid_to=now() WHERE id=$1",[id]);
  });
  const after=await rows(W1,"principle");
  chk("구판에서 교체한 원칙은 바로 한 번만 고정하고 내린 원문·이력을 보존한다",
    after.length===2 && after[0].archived && !after[0].pinned && after[0].version===2 &&
    after[0].history[0].body_md===original.statement && after[1].version===1 && after[1].pinned &&
    after[1].body_md===replace.statement && (await brief(W1)).principles.some(p=>p.statement===replace.statement));
  const active=(await sql(W1,"SELECT id FROM principle WHERE supersedes_id=$1",[id]))[0];
  await decided(W1,{agent:key,retire:[{id:active.id,note:"검토 완료"}]});
  await decided(W1,{company:true,add:[{statement:"전사 공통입니다.",rationale_md:"공통입니다."}]});
  await migrateAgentGuidance(own);
  const retired=await rows(W1,"principle");
  chk("다시 갱신해도 전사 원칙은 개인 기억이 되지 않고 철회된 원칙은 이력으로만 남는다",
    retired.length===2 && retired.every(r=>r.archived && r.version===2) &&
    !(await sql(W1,"SELECT id FROM knowledge_agent_memory WHERE body_md='전사 공통입니다.'")).length &&
    !(await rows(W2,"principle")).length);
  // 판단 기준. 구판은 믿음의 판만 바꾸고 변경안을 확정한다. 담당의 기억에는 채택한 글이 바로 반영돼야 한다.
  await define(W1,{key:"release-other",name:"다른 담당",sponsor_member:"sp",charter_md:"공지를 씁니다."});
  await sql(W1,"INSERT INTO source(id,name,kind,title,body_md,visibility) VALUES(9301,'pgt-9301','note','근거 자료','원문','open')");
  const by=agent=>({surface:"mcp",member:"sp",agent});
  const belief=async(ws)=>(await sql(ws,`SELECT m.*,a.key FROM knowledge_agent_memory m JOIN agent a ON a.id=m.owner_agent WHERE m.origin='belief' ORDER BY m.id`));
  const oldBelief=(who,input,decide=true)=>oldApply(W1,async()=>{ const b=await old.belief(by(who),input); return b.change_request_id; },async(tx,change)=>{
    const {rows:[c]}=await tx.query("SELECT * FROM belief_candidate WHERE change_request_id=$1",[change]), now=new Date(); // 구판도 판의 시작과 끝을 서버의 시계로 적었다
    if (!decide) return;
    await tx.query("UPDATE belief SET status='active' WHERE id=$1",[c.belief_id]);
    await tx.query("UPDATE belief_version SET valid_to=$2,closed_as='superseded' WHERE belief_id=$1 AND valid_to IS NULL",[c.belief_id,now]);
    await tx.query("UPDATE belief_candidate SET status='adopted',decided_by='sp',decided_at=now() WHERE id=$1",[c.id]);
    await tx.query(`INSERT INTO belief_version(belief_id,candidate_id,state,claim,valid_from,change_request_id,created_by)
      VALUES($1,$2,$3,$4,$6,$5,'sp')`,[c.belief_id,c.id,c.state,c.claim,change,now]);
  });
  await oldBelief(key,{slot:{question:"공지에서 무엇을 먼저 보나",kind:"criterion"},claim:"날짜를 먼저 본다.",
    evidence:[{kind:"excerpt",stance:"support",body:"날짜가 틀린 공지",source_id:9301}]});
  const [first]=await belief(W1);
  chk("구판에서 채택한 판단 기준은 고정하지 않은 담당의 기억으로 바로 저장된다",
    first?.key===key && first.body_md==="날짜를 먼저 본다." && first.title==="공지에서 무엇을 먼저 보나" && !first.pinned && !first.archived &&
    first.author==="sp" && first.version===1 && first.derived_from.join()==="9301",first);
  const slot=Number(first.origin_ref);
  await sql(W1,"UPDATE knowledge_agent_memory SET pinned=true WHERE id=$1",[first.id]);
  await oldBelief(key,{belief_id:slot,claim:"날짜와 담당자를 먼저 본다."});
  const [second]=await belief(W1);
  chk("구판에서 고친 판단 기준은 이전 글을 이력에 남기고, 사람이 고정해 둔 상태와 근거 자료는 유지한다",
    second.id===first.id && second.body_md==="날짜와 담당자를 먼저 본다." && second.pinned && second.version===2 &&
    second.history.at(-1).body_md==="날짜를 먼저 본다." && second.derived_from.join()==="9301",second);
  const same=await inW(W1,()=>old.belief(by(key),{belief_id:slot,claim:"날짜, 담당자, 장소를 먼저 본다."}));
  await call(W1,"change_review",{id:same.change_request_id,action:"approve"},reviewer);
  const [third]=await belief(W1);
  chk("새 판에서 판정한 판단 기준은 한 판만 오른다",third.version===3 && third.body_md==="날짜, 담당자, 장소를 먼저 본다." && third.pinned,third);
  const no=await inW(W1,()=>old.belief(by(key),{belief_id:slot,claim:"제안만 한 기준"}));
  await call(W1,"change_review",{id:no.change_request_id,action:"reject",note:"기존 기준을 유지합니다."},reviewer);
  chk("반려한 판단 기준은 기억에 반영하지 않는다",(await belief(W1))[0].version===3);
  await oldBelief("release-other",{belief_id:slot,claim:"장소를 먼저 본다."});
  const [mine,theirs]=await belief(W1);
  chk("다른 담당의 글이 채택되면 앞 담당의 기억은 보관하고 그 담당의 기억으로 저장한다",
    mine.archived && !mine.pinned && mine.version===4 && mine.body_md===third.body_md && theirs?.key==="release-other" && !theirs.archived && theirs.body_md==="장소를 먼저 본다.",[mine,theirs]);
  await oldApply(W1,()=>old.deprecate(by("release-other"),slot,"더 쓰지 않는다"),tx=>tx.query("UPDATE belief SET status='deprecated' WHERE id=$1",[slot]));
  const gone=await belief(W1);
  await upgrade();
  chk("구판에서 폐기한 판단 기준은 보관하고 다시 갱신해도 살아나지 않는다",
    gone.every(m=>m.archived) && JSON.stringify(await belief(W1))===JSON.stringify(gone) && !(await belief(W2)).length,gone);
  await oldBelief(key,{slot:{question:"무엇이 이탈을 만드나",kind:"causal"},claim:"가격이다."});
  chk("사실과 판단 기준이 아닌 믿음은 기억으로 옮기지 않는다",(await belief(W1)).length===2);
  // 판단 기준을 받지 않던 앞의 트리거가 설치된 DB
  await own.query("BEGIN");
  try {
    await own.query("DROP TRIGGER agent_guidance_from_release ON change_request");
    await own.query(`CREATE TRIGGER agent_guidance_from_release AFTER UPDATE OF status ON change_request
      FOR EACH ROW WHEN (NEW.status='applied' AND OLD.status IS DISTINCT FROM NEW.status AND NEW.kind IN ('agent_change','principle_change'))
      EXECUTE FUNCTION agent_guidance_from_release()`);
    await own.query("UPDATE agent SET instructions_md=NULL WHERE key=$1 AND tenant_id=$2",[key,W1]);
    await upgrade();
    await upgrade();
    const {rows:[t]}=await own.query(`SELECT count(*)::int AS n,max(pg_get_triggerdef(oid)) AS def,
      (SELECT instructions_md FROM agent WHERE key=$1 AND tenant_id=$2) AS md FROM pg_trigger WHERE tgname='agent_guidance_from_release'`,[key,W1]);
    chk("먼저 설치한 트리거에도 판단 기준이 더해지고, 처음 한 번만 하는 보정은 다시 하지 않는다",t.n===1 && t.def.includes("belief_deprecate") && t.md===null,t);
  } finally { await own.query("ROLLBACK"); }
  await Promise.all([update(W1,"신판 동시 승인"),oldUpdate(W1,"구판 동시 승인")]);
  const concurrent=await doc(W1);
  chk("동시 승인 두 건에도 중복 문서나 유실 없이 구판과 신판의 마지막 판이 같다",
    concurrent.version===6 && (await rows(W1,"instruction")).length===1 && concurrent.body_md===await oldRead(W1) &&
    [concurrent.body_md,concurrent.history.at(-1).body_md].sort().join("|")==="구판 동시 승인|신판 동시 승인");

  // 전환 시험에서 제공한 구판 서비스는 같은 임시 DB와 같은 비특권 역할에 연결한다.
  if (process.env.PGT_PREVIOUS_DIST) {
    const dist=pathToFileURL(process.env.PGT_PREVIOUS_DIST).href;
    const client=await import(dist+"/db/client.js");
    const tenant=await import(dist+"/org/tenant-context.js");
    client.installTenantResolver(()=>tenant.currentTenant()?.id);
    const previous=await import(dist+"/v6/record/index.js");
    const invoke=(ws,tool,args)=>tenant.withTenant({id:ws,slug:"old"},()=>previous.call(tool,web,args));
    try {
      await update(W1,"실제 구판에서 읽습니다.");
      const added=await principle(W1,"보존할 승인 원칙입니다.");
      const v=await invoke(W1,"agent_brief",{agent:key});
      chk("이전 판 서비스가 읽은 지침과 원칙에 본문이 있고 개인 메모는 표시되지 않는다",
        v.agent.instructions_md==="실제 구판에서 읽습니다." && !JSON.stringify(v).includes("개인만 읽는 내용") &&
        v.principles.some(p=>p.statement==="보존할 승인 원칙입니다."));
      await update(W1,"");
      chk("실제 구판 서비스도 철회한 지침을 주입하지 않는다",!(await invoke(W1,"agent_brief",{agent:key})).agent.instructions_md);
      await invoke(W2,"agent_define",{key,instructions_md:"구판의 새 승인",reason:"복귀 검토",apply:true});
      await invoke(W1,"principle_propose",{agent:key,reason:"복귀 검토",apply:true,add:[
        {statement:"실제 구판에서 교체했습니다.",rationale_md:"복귀 검토",supersedes_id:added.principle_ids[0]}]});
      const by1=(tool,args,user)=>tenant.withTenant({id:W1,slug:"old"},()=>previous.call(tool,user,args));
      const claimed=await by1("belief_propose",{slot:{question:"제목은 얼마나 길게 쓰나",kind:"criterion"},claim:"스무 글자 안으로 쓴다.",confidence:0.6,origin:"agent_inference",
        evidence:[{kind:"statement",stance:"support",body:"긴 제목은 잘린다",member:"sp",stated_on:"2026-12-01"}],reason:"복귀 검토",confirm_new_slot:true},by(key));
      const waiting=(await belief(W1)).length;
      await by1("change_review",{id:claimed.change_request_id,action:"approve"},reviewer);
      const adopted=(await belief(W1)).at(-1);
      chk("실제 구판에서 채택한 판단 기준이 담당의 기억으로 바로 저장된다",waiting===2 && adopted.key===key && adopted.body_md==="스무 글자 안으로 쓴다." && adopted.author==="sp" && !adopted.pinned,[waiting,adopted]);
      await upgrade();
      chk("실제 구판에서 수정하고 재갱신한 지침과 교체한 원칙이 한 번씩 남는다",
        (await doc(W2)).body_md==="구판의 새 승인" && (await doc(W2)).version===3 &&
        (await rows(W1,"principle")).filter(m=>m.pinned).map(m=>m.body_md).join("")==="실제 구판에서 교체했습니다.");
    } finally { await client.itemsPool.end(); }
  }
});
