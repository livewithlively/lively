// 새 웍스 두 개와 일반 구성원 자격으로 읽기·변경·철회. 운영 자료를 열지 않는다.
import { D, policyWorld } from "../v6/record/test-world.mjs";

await policyWorld("os_product_results", async ({ W1,W2,attempt,callIt,chk,inW,mintToken,rest,scopes,sql }) => {
  const person = async (id) => (await inW(W1, () => mintToken({userId:id, memberId:id, scopes,
    followMemberScopes:true, expiresInSec:600, label:"세션 이력 시험"},"pgt"))).token;
  const one = await person("u1"), two = await person("u2");
  const { registry } = await import(`${D}/capabilities/index.js`);
  const web = (name, member, input) => inW(W1, () => registry.get(name).handler(input,
    { userId:member,memberId:member,scopes,tokenSource:"session" }, {source:"web",actor:member,viewer:member}));
  const q = (t,p) => sql(W1,t,p);

  const [{id:root}] = await q("INSERT INTO project(name,created_by) VALUES('공동 과업','u1') RETURNING id");
  const [{id}] = await q("INSERT INTO project(name,level,parent_id,status,created_by) VALUES('점검','task',$1,'todo','u1') RETURNING id",[root]);
  const info = await rest(one,"GET",`/api/ui/v6/tasks/${id}/work-results`);
  const mcp = await callIt(one,"task_work_results_v6",{id});
  chk("01 기존 과업은 직접 확인으로 시작한다", info.status===200 && info.json.completion==="review" && info.json.results.length===0,info);
  chk("02 과업 실행 결과의 두 입구가 같은 내용을 보여 준다",mcp.ok && mcp.json?.completion==="review" && mcp.json?.can_configure===false,mcp);
  const set = member => web("task_completion_rule_v6",member,{id,completion:"checklist"});
  const empty = await attempt(()=>set("u1"));
  chk("03 확인 항목을 비워 두고 완료를 맡길 수 없다",empty.status===400,empty);
  const [{id:list}] = await q("INSERT INTO task_checklist(task_id,name) VALUES($1,'확인') RETURNING id",[id]);
  await q("INSERT INTO task_checklist_item(checklist_id,name) VALUES($1,'대조')",[list]);
  const away = await attempt(()=>set("u2"));
  const script = await rest(one,"POST",`/api/ui/v6/tasks/${id}/completion-rule`,{completion:"checklist"});
  chk("04 다른 사람이나 작업 자격은 완료 권한을 늘리지 못한다",away.status===403 && script.status===403,[away,script]);
  const allowed = await attempt(()=>set("u1"));
  const changed = await web("task_work_results_v6","u1",{id});
  chk("05 과업을 만든 사람이 확인한 뒤에만 자동 완료를 선택할 수 있다",allowed.out?.completion==="checklist" && changed.completion==="checklist" && changed.can_configure,[allowed,changed]);
  const undo = await web("task_completion_rule_v6","u1",{id,completion:"review"});
  chk("06 조건을 거둬도 과업과 확인 항목은 남는다",undo.completion==="review" &&
    (await q("SELECT name FROM task_checklist_item WHERE checklist_id=$1",[list]))[0]?.name==="대조",undo);

  for (const w of [W1,W2]) await sql(w,"INSERT INTO org_session_state(id,owner) VALUES('box-u1-31001a0b','u1'),('box-u2-31002a0b','u2')");
  const history = "/api/ui/brain/session-history";
  await q(`INSERT INTO knowledge_search_log(member,session_id,tool,names) VALUES
    ('u1','box-u1-31001a0b','get','{doc-open}'),('u1','box-u1-31001a0b','get','{doc-u2}'),
    ('u2','box-u1-31001a0b','get','{doc-u1}'),('u1','box-u2-31002a0b','get','{doc-u1}')`);
  const before = await rest(one,"GET",history);
  chk("07 이전 기록은 당시 판을 추정하지 않고, 지금 허용된 본인 기록만 보여 준다",
    before.status===200 && before.json?.entries?.length===1 && before.json.entries[0]?.version===null && before.json.entries[0]?.kind==="opened",before);
  const deny = await rest(two,"GET",history+"?session_id=box-u1-31001a0b");
  chk("08 다른 세션의 존재나 이력을 노출하지 않는다",deny.status===404 || (deny.status===200 && !deny.json.entries.length),deny);
  await q(`INSERT INTO knowledge_recall_log(member,session_id,mode,status,immediate,cands,picked,delivered,delivered_at,delivered_via)
    VALUES ('u1','box-u1-31001a0b','on','done','{doc-open}','[{"name":"doc-open"},{"name":"doc-u1"},{"name":"doc-u2"}]','{doc-open}','{}',now(),'tool'),
           ('u1','box-u1-31001a0b','shadow','done','{}','[{"name":"doc-u1"}]','{}','{}',now(),'tool')`);
  const excluded = await rest(one,"GET",history+"?view=recall");
  chk("09 실제 후보에서 빠진 허용 문서만 근거를 보여 주고 비교용 결과는 제외한다",
    excluded.status===200 && excluded.json.entries.filter(e => e.kind==="excluded" && e.name==="doc-u1" && e.reason).length===1 &&
    !excluded.json.entries.some(e => e.name==="doc-u2" || e.kind==="excluded" && e.name==="doc-open"),excluded);
  const { logKnowledgeSearch } = await import(`${D}/v6/knowledge-search-log-store.js`);
  await inW(W1,()=>logKnowledgeSearch({member:"u1",session:"box-u1-31001a0b",tool:"save",names:["doc-open"],versions:[1]}));
  await q("UPDATE knowledge SET version=2 WHERE name='doc-open'");
  const saved = await callIt(one,"brain_session_history",{session_id:"box-u1-31001a0b",view:"records"});
  chk("10 저장한 판과 최신 판을 나눠 보여 준다",saved.ok && saved.json?.entries?.some(e=>e.version===1 && e.current_version===2 && e.kind==="saved"),saved);
  await q("UPDATE knowledge SET lifecycle='archived' WHERE name='doc-open'");
  const revoked = await rest(one,"GET",history+"?view=records");
  chk("11 열람할 수 없는 지식의 이름을 기록에서 회수한다",revoked.status===200 && revoked.json.entries.length===0,revoked);
  await q("INSERT INTO knowledge_search_log(member,session_id,tool,names) SELECT 'u1','box-u1-31001a0b','get','{doc-u1}'::text[] FROM generate_series(1,31)");
  const pages = await Promise.all([1,2].map(page=>rest(one,"GET",history+"?view=records&page="+page)));
  chk("12 권한을 적용한 뒤 쪽을 나눈다",pages[0].json?.entries?.length===30 && pages[0].json.more && pages[1].json?.entries?.length===1 && !pages[1].json.more,pages.map(r=>r.text));
}, {withBuiltinTools:true});
