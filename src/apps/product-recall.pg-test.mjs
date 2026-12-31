// 같은 라이브러리를 여는 두 대화가 어떤 자료를 받는지 실제 앱·게이트웨이·시드 훅으로 확인한다.
// 벡터 변환만 시험용 루프백 서비스가 일정한 값으로 대신한다. 조직 계정이나 외부 모델을 쓰지 않는다.
import http from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";

// 실제 임베딩 저장과 소환은 웍스의 설정을 읽는다. 모형의 벡터 계산만 루프백으로 돌린다.
export async function withRecallEmbeddings(q, inspect, matches = () => true) {
  const [{dim}] = await q("SELECT atttypmod AS dim FROM pg_attribute WHERE attrelid='knowledge'::regclass AND attname='embedding_vector'");
  const vector = [1, ...Array(Number(dim)-1).fill(0)];
  const other = [0, 1, ...Array(Number(dim)-2).fill(0)];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", chunk => raw += chunk);
    req.on("end", () => {
      const { input } = JSON.parse(raw);
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ data: [input].flat().map((text, index) => ({ index, embedding: matches(text) ? vector : other })) }));
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    await q("UPDATE org_runtime_config SET recall_v2=$1,embedding_backfill_paused=true,embedding_config=$2 WHERE id=1", [
      {mode:"off",reader:"none"}, {provider:"http",base_url:"http://127.0.0.1:" + server.address().port,
        model:"test-local",dimensions:dim,send_dimensions:false,request_timeout_ms:5000,batch_size:8}]);
    return await inspect(vector);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

// 대화와 권한은 유지하되 훅의 «이미 보낸 지식» 임시 기록을 새로 시작한다.
// 그래야 다음 실행에서 지식이 빠진 까닭을 중복 생략과 구분할 수 있다.
async function runHook({ source, base, hookToken, id, prompt }) {
  const root = await mkdtemp(join(tmpdir(), "brain-session-"));
  try {
    const file = join(root, "knowledge-recall.mjs");
    await writeFile(file, source, { mode: 0o600 });
    return await new Promise((resolve, reject) => {
      const child = execFile(process.execPath, [file], {
        env: {
          HOME: root, TMPDIR: root, NODE_OPTIONS: process.env.NODE_OPTIONS,
          LIVELY_GATEWAY_URL: base, LIVELY_TOKEN: hookToken, LIVELY_SESSION_ID: id, LIVELY_HARNESS: "claude",
        }, timeout: 15000,
      }, (error, stdout) => error ? reject(new Error("소환 훅 실행 실패")) : resolve(stdout));
      child.stdin.end(JSON.stringify({hook_event_name:"UserPromptSubmit",session_id:id,prompt}));
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

// 두 시험 모두 실제 대화에 묶인 앱, 호출 자격, 해당 대화에 내려온 훅 원본을 쓴다.
export async function openRecallSession({ dist, q, here, workspaceId, member, agent, id, hook, base, prompt }) {
  const { mintSessionHookToken, mintSessionMcpToken } = await dist("terminal/profiles.js");
  const { verifyDbToken } = await dist("org/store/tokens.js");
  const { prepareSessionAssets, sessionHooks } = await dist("agent-runtime/session-assets.js");
  await q("INSERT INTO org_session_state(id,owner) VALUES($1,$2)", [id, member]);
  const preissued = await here(async () => ({
    id, hookToken: await mintSessionHookToken(member, id), mcpToken: await mintSessionMcpToken(member, id),
  }));
  const claim = {sessionId:id,harness:"claude",revision:"scope-v1",runId:"session:"+id};
  const plan = {...claim,workspaceId,agentKey:agent,settings:{values:{apps:["company-brain"],hooks:hook?["knowledge-recall"]:[]}}};
  await here(() => prepareSessionAssets({plan,memberId:member,preissued,harness:claim.harness,runId:claim.runId}));
  const auth = await here(() => verifyDbToken(preissued.hookToken));
  const read = () => here(() => sessionHooks(auth, claim));
  return {
    id, read, hookToken: preissued.hookToken,
    async receive() {
      const current = await read();
      const script = current.hooks.find(h => h.id === "knowledge-recall");
      if (!script) return "";
      return runHook({source:script.source_code,base,hookToken:preissued.hookToken,id,prompt});
    },
  };
}

// 브라우저 검사에서 위 함수를 함께 쓸 때 별도 시험 웍스를 열지 않는다.
if (process.argv[1] === fileURLToPath(import.meta.url)) await testProductRecall();

async function testProductRecall() {
  const { D, policyWorld } = await import("../v6/record/test-world.mjs");
  await policyWorld("os_product_recall", testSessions, {withBuiltinTools:true});

  async function testSessions({W1,sql,at,rest,callIt,inW,chk,define,scopes,mintToken}) {
    const dist = p => import(D + "/" + p);
    const here=fn=>inW(W1,fn);
    const q=(t,p)=>sql(W1,t,p);
    const member="u1",name="os-recall-6933",app="company-brain";
    const prompt="회수 시험 건의 반품 접수일과 담당자는 어떻게 정하나요?";
    const query={text:prompt};
    const { upsertGrant }=await dist("org/store/apps.js");
    const { seedDefaultContent }=await dist("org/delivery/seed-content.js");
    const { conversationAgent }=await dist("agent-runtime/session-ledger.js");
    const { detachAppRow }=await dist("apps/session-apps.js");
    const { registry }=await dist("capabilities/index.js");
    const effective=await q("SELECT a.key FROM agent_default d JOIN agent a ON a.id=d.agent_id");
    const agent=effective[0].key;
    await define(W1,{key:agent,like_member:true,sponsor_member:"sp"});
    await here(()=>seedDefaultContent());
    await withRecallEmbeddings(q, async vector => {
      await q(`INSERT INTO org_app(id,title,manifest,source,status,enabled,content_hash)
        VALUES($1,'컴퍼니 브레인','{}','{"kind":"builtin"}','active',true,'test')
        ON CONFLICT (tenant_id,id) DO UPDATE SET enabled=true,status='active'`,[app]);
      await q("UPDATE org_hook SET enabled=true WHERE id='knowledge-recall'");
      await q("INSERT INTO category(key,name) VALUES ('returns','반품 접수') ON CONFLICT DO NOTHING");
      const person=(await here(()=>mintToken({userId:member,memberId:member,scopes,followMemberScopes:true,label:"소환 검증",expiresInSec:600},"pgt"))).token;
      const saved=await callIt(person,"knowledge_save",{name,category:"returns",type:"reference",title:"반품 접수 기준",body_md:"접수한 날에 담당자를 지정한다."});
      chk("브레인에 시험용 지식을 도구로 등록한다",saved.ok,saved.text?.slice(0,90));
      await q("UPDATE knowledge SET embedding_vector=$2::vector,embedding_model='test-local',embedding_updated_at=now(),visibility='members' WHERE name=$1",[name,JSON.stringify(vector)]);
      await q("INSERT INTO knowledge_member(name,subject_kind,member_id) VALUES($1,'member',$2) ON CONFLICT DO NOTHING",[name,member]);
      await here(()=>upsertGrant(app,member,["memory"],["knowledge_get"],{actor:member,source:"web"}));

      async function start(id,hook) {
        const session = await openRecallSession({ dist, q, here, workspaceId:W1, member, agent, id, hook, base:at, prompt });
        const recall = () => rest(session.hookToken,"POST","/api/ui/knowledge/recall",query,W1,id);
        return { ...session, recall };
      }
      const a=await start("box-u1-1cc036d5",true);
      const b=await start("box-u1-52669331",false);
      chk("두 대화가 같은 기본 리브를 따른다",agent==="liv" && (await here(()=>conversationAgent(a.id,member)))===agent && (await here(()=>conversationAgent(b.id,member)))===agent,agent);
      chk("두 대화에서 허용한 곳에만 소환 훅이 실린다",(await a.read()).hooks.some(h=>h.id==="knowledge-recall") && !(await b.read()).hooks.length);
      const passive=await b.recall();
      chk("같은 사람의 다른 대화가 직접 요청해도 꺼 둔 훅으로 지식을 받지 않는다",passive.status===403,passive.status);
      const active=await a.recall();
      chk("허용한 대화에서 실제 저장한 문서와 판을 읽는다",active.status===200 && active.json?.entries?.some(e=>e.name===name && e.version===1),active.json);
      const output=await a.receive();
      chk("실행기로 보낸 실제 소환 훅의 표준 출력에 지식 이름이 한 번만 실린다",output.split(name).length===2,output.slice(0,105));
      const history=async()=>rest(person,"GET","/api/ui/brain/session-history?view=recall&session_id="+a.id);
      const list=await history();
      chk("브레인 화면 원본에는 허용된 세션과 그때의 지식 판을 표시한다",list.status===200 && list.json?.entries?.some(e=>e.kind==="recalled" && e.name===name && e.version===1),list.status);
      const detail=await rest(person,"GET","/api/ui/app-properties?id="+app+"&kind=installed&session_id="+a.id);
      chk("앱 속성에서도 현재 소환 훅의 실제 적용을 표시한다",detail.json?.groups?.some(g=>g.kind==="hooks"&&g.items.some(i=>i.applied)),detail.status);
      const current=registry.get("knowledge_recall");
      const privateRows=await here(()=>current.handler(query,{userId:"u2",memberId:"u2",scopes},{source:"web"}));
      chk("열람 신원을 따로 받지 못하면 요청자가 볼 수 있는 자료로 제한한다",!privateRows.entries.some(e=>e.name===name));
      await q("DELETE FROM knowledge_member WHERE name=$1 AND member_id=$2",[name,member]);
      const withdrawn=await a.recall();
      const remaining=await history();
      const omitted=result=>result.status===200&&Array.isArray(result.json?.entries)&&!result.json.entries.some(e=>e.name===name);
      chk("원본 권한을 거두면 다음 소환과 화면 기록에서 빠진다",omitted(withdrawn)&&omitted(remaining));
      await here(()=>detachAppRow(a.id,app));
      chk("앱을 떼면 열린 대화에도 훅을 보내지 않고 요청도 거절한다",!(await a.read()).hooks.length&&(await a.recall()).status===403);

      // 구성원의 컴퓨터가 받는 훅과 스킬 목록. 조직이 고친 스킬은 앱을 껐다 켜도 고친 내용으로 돌아온다.
      const apps=on=>q(`INSERT INTO org_app(id,title,manifest,source,status,enabled,content_hash)
        SELECT id,id,'{}','{"kind":"builtin"}','active',$1,'test' FROM unnest(ARRAY['connect','browser']) id
        ON CONFLICT (tenant_id,id) DO UPDATE SET enabled=$1,status='active'`,[on]);
      await q("UPDATE org_hook SET enabled=true WHERE id=ANY($1)",[["connect-turn-guard","file-link-guard"]]);
      await q("UPDATE org_harness_asset SET enabled=true,body='우리 팀이 고친 조작법',content_hash='ours',version=4,updated_by='boss' WHERE id='chrome-ops'");
      const delivered=async()=>{
        const hooks=(await rest(person,"GET","/api/ui/org/runner/hooks")).json.hooks.map(h=>h.id);
        const files=new Map((await rest(person,"GET","/api/ui/org/runner/assets")).json.assets.map(f=>[f.id,f]));
        return {turn:hooks.includes("connect-turn-guard"),recall:hooks.includes("knowledge-recall"),guard:hooks.includes("file-link-guard"),
          connect:[...files.keys()].filter(id=>id==="sheets-cell-entry"||id.startsWith("liv-connect")).length,
          chrome:files.get("chrome-ops")?.body??null,version:files.get("chrome-ops")?.version??null,cite:files.has("source-citation")};
      };
      await apps(true);
      const all=await delivered();
      chk("켜진 앱의 훅과 스킬이 구성원에게 내려간다",all.turn && all.recall && all.guard && all.connect>10 && all.cite && all.chrome==="우리 팀이 고친 조작법",all);
      await apps(false);
      const none=await delivered();
      chk("앱을 끄면 그 앱의 훅과 스킬만 목록에서 빠진다",JSON.stringify(none)===JSON.stringify({...all,turn:false,connect:0,chrome:null,version:null}),none);
      await apps(true);
      chk("다시 켜면 조직이 고친 판까지 그대로 돌아온다",JSON.stringify(await delivered())===JSON.stringify(all));
    });
  }
}
