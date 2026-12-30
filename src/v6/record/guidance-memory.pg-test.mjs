import { D,policyWorld } from "./test-world.mjs";

await policyWorld("guidance",async ({ W1,W2,sql,inW,record,own,chk,define })=>{
  const {migrateAgentGuidance}=await import(D+"/v6/schema/agent-memory.js");
  const {findMemories}=await import(D+"/v6/knowledge-memory.js");
  const read=async (space)=>{
    const [row]=await sql(space,"SELECT id,member_id FROM agent WHERE key='former'");
    return inW(space,async ()=>(await findMemories({id:Number(row.id),key:"former",personal:"",member:row.member_id,requester:null,review:false,run:null})).rows);
  };
  for (const space of [W1,W2]) {
    await define(space,{key:"former",name:"이전 담당",sponsor_member:"boss",charter_md:"담당 업무"});
    // 이전 판의 세 가지 입력은 직접 쓴다. 대체 경로를 지우지 않고도 이전 스키마 상태를 재현한다.
    await sql(space,"UPDATE agent SET instructions_md=$1 WHERE key='former'",["옛 지시 "+space]);
    await sql(space,`INSERT INTO principle(agent_id,statement,status,valid_from,created_by)
      SELECT id,$1,'active',now(),'sp' FROM agent WHERE key='former'`,["개인 원칙 "+space]);
    await sql(space,`INSERT INTO principle(statement,status,valid_from,created_by)
      VALUES('전사 공개','active',now(),'sp')`);
    await sql(space,`WITH b AS (INSERT INTO belief(question,kind,visibility,created_by)
        VALUES('보고 기준','criterion','open','sp'),('제한된 판단','fact','members','sp'),('수치','metric_relation','open','sp')
        RETURNING id,question),
      c AS (INSERT INTO belief_candidate(belief_id,state,claim,origin,status,decided_at,created_by)
        SELECT id,'claim',question||$1,'agent_inference','adopted',now(),'agent:former' FROM b RETURNING id,belief_id,claim)
      INSERT INTO belief_version(belief_id,candidate_id,state,claim)
        SELECT belief_id,id,'claim',claim FROM c`,[" "+space]);
  }
  await migrateAgentGuidance(own);
  await migrateAgentGuidance(own);
  for (const space of [W1,W2]) {
    const all=await sql(space,`SELECT origin,pinned,body_md,version,archived FROM knowledge_agent_memory m JOIN agent a ON a.id=m.owner_agent
      WHERE a.key='former' AND m.origin_ref IS NOT NULL ORDER BY origin`);
    const docs=await read(space);
    chk("중복 이전과 교차 노출 없이 지시·원칙·판단만 옮긴다 "+space,
      all.length===4 && all.every(x=>x.body_md.endsWith(" "+space) && x.version===1) &&
      all.filter(x=>x.pinned).length===2 && docs.length===3 && docs.every(x=>!x.body_md.startsWith("제한된 판단")),all);
    chk("기존 문서와 승인 원문을 보존한다 "+space, (await sql(space,
      "SELECT instructions_md FROM agent WHERE key='former'"))[0]?.instructions_md==="옛 지시 "+space);
  }
  const change=(value)=>inW(W1,()=>record.call("agent_define",{surface:"web",member:"sp",admin:true,asker:"sp"},
    {key:"former",instructions_md:value,reason:"지시 변경",apply:true}));
  await change("현행 지시");
  await migrateAgentGuidance(own);
  const row=async()=> (await sql(W1,`SELECT m.body_md,m.version,m.archived,m.history,a.instructions_md
    FROM knowledge_agent_memory m JOIN agent a ON a.id=m.owner_agent WHERE a.key='former' AND m.origin='instruction'`))[0];
  const changed=await row();
  chk("다음 승인 뒤 구판은 현행 지침을 읽고 기존 원문은 같은 기억의 이력에 남는다",changed.version===2 &&
    changed.body_md==="현행 지시" && changed.instructions_md===changed.body_md && changed.history[0].body_md==="옛 지시 "+W1,changed);
  await change("");
  await migrateAgentGuidance(own);
  chk("내린 지시를 다시 살리지 않는다",(await row()).archived && !(await row()).instructions_md && !(await read(W1)).some(doc=>doc.origin==="instruction"));
});
