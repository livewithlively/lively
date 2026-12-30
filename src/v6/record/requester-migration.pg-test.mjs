// 이전 웍스에서 앱 하나를 담당에 묶어 둔 경우의 권한을 같은 범위의 요청 목록으로 확정한다.
import { D, policyWorld } from "./test-world.mjs";

await policyWorld("requesters", async ({ W1, W2, sql, inW, own, chk, define }) => {
  const { migrateAgentRequesters } = await import(D+"/v6/schema/record.js");
  const { effectiveRequesters, appMayCall, externalMayRequest } = await import(D+"/v6/record/agent-spec.js");
  const { mayAskAgent } = await import(D+"/v6/record/session-agent.js");
  for (const space of [W1,W2]) {
    for (const key of ["attached","limited","builtin","free"]) {
      await define(space,{key,name:key,sponsor_member:"sp",charter_md:"담당 업무"});
    }
    await sql(space,`UPDATE agent SET
        requesters=CASE WHEN key='limited' THEN '[]'::jsonb ELSE NULL END,
        app_id=CASE WHEN key='builtin' THEN 'agent-record' WHEN key='free' THEN NULL ELSE $1 END
      WHERE key IN ('attached','limited','builtin','free')`,[space===W1 ? "first" : "second"]);
  }
  await migrateAgentRequesters(own);
  await migrateAgentRequesters(own);
  for (const space of [W1,W2]) {
    const rows=await sql(space,`SELECT key,requesters,member_id FROM agent WHERE key IN ('attached','limited','builtin','free') ORDER BY key`);
    const by=Object.fromEntries(rows.map(row=>[row.key,row]));
    const app=space===W1 ? "first" : "second";
    const ask=(key,user)=>inW(space,()=>mayAskAgent(key,user));
    const allowed=effectiveRequesters(by.attached.requesters);
    chk("원래 앱과 사람의 요청만 유지한다 "+space,
      Array.isArray(by.attached.requesters) && allowed.length===2 && appMayCall(allowed,app)
      && !appMayCall(allowed,"other") && !appMayCall(allowed,"agent-record") && !externalMayRequest(allowed)
      && await ask("attached","u1") && !!by.limited.member_id && !await ask("attached",by.limited.member_id)
      && !await ask("attached","app-server:other") && !await ask("attached","missing"),rows);
    chk("책임자만 허용한 설정은 좁은 범위가 유지된다 "+space,
      !by.limited.requesters.length && !await ask("limited","u1") && await ask("limited","sp"));
    chk("내장 앱과 앱 미지정의 사람 기본값은 앱·외부 요청을 받지 않는다 "+space,
      ["free","builtin"].every(k=>JSON.stringify(effectiveRequesters(by[k].requesters))==='[{"kind":"all"}]') &&
      await ask("free","u1") && await ask("builtin","u1"));
    await sql(space,"UPDATE agent SET app_id='other' WHERE key='attached'");
    await migrateAgentRequesters(own);
    const [updated]=await sql(space,"SELECT * FROM agent WHERE key='attached'");
    chk("담당의 이전 앱 정보를 나중에 바꿔도 요청 권한이 따라가지 않는다 "+space,
      !appMayCall(effectiveRequesters(updated.requesters),"other") && appMayCall(effectiveRequesters(updated.requesters),app));
  }
});
