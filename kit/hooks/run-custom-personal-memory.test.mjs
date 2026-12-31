// 실제 두 훅과 러너를 함께 돌린다. 라이블리 응답만 대신하고, 로그인이나 외부 실행기를 열지 않는다.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { run, answer, ok, bad, finish, TMP, sha256, SANDBOX, RUNNER, ENV } from "../testlib/run-custom-harness.mjs";

const event = "UserPromptSubmit", session = "box-test-aabbccdd";
// 훅이 적는 전달 표시를 시험용 폴더에서 읽는다. 윈도우의 os.tmpdir() 은 TMPDIR 이 아니라 TEMP · TMP 를 본다.
const temp = { TEMP: TMP, TMP };
const load = name => readFileSync(new URL("./examples/" + name + ".org-hook.mjs", import.meta.url), "utf8");
const roleHook = load("project-agents-inject"), recallHook = load("knowledge-recall");
const pin = "마감 보고는 다섯 시 전에 마칩니다.", id = sha256("u-ag1-d1-1");
const example = { name:"memory:pin", title:"고정 항목", memory:true, memory_receipt:id, line:1, snippet:pin };
const rest = [{name:"memory:other", title:"다른 기억", memory:true, memory_receipt:sha256("u-ag1-d2-1"), snippet:"개별 내용"},
  {name:"shared", title:"팀 문서", snippet:"팀 자료"}];
const role = "## 고정한 기억\n> " + pin;
const bound = {found:true, changed:true, revision:1, project_id:null, session_id:session,
  agent_context:role, agent_pins:{length:role.length, receipts:[id]}};
const stub = data => 'process.env.LIVELY_TOKEN="fixture";globalThis.fetch=async()=>({ok:true,json:async()=>(' + JSON.stringify(data) + ')});\n';
function execute(harness, native, {data=bound, entries=[example,...rest], old=false, runtime="worker", pending=false}={}) {
  const hooks = [
    ...(data ? [{id:"project-agents-inject", seed:true, sort:10, src:stub(data)+roleHook}] : []),
    {id:"knowledge-recall", seed:true, sort:20, src:(old ? "delete process.env.LIVELY_MERGE_RECALL;\n" : "")+
      stub({entries, ...(pending ? {pending:true, recall_id:12} : {})})+recallHook},
  ];
  const payload = {session_id:native, hook_event_name:event, prompt:"보고와 마감 시각을 확인합니다."};
  const result = run(event,hooks,{payload, runtime, env:{...temp, LIVELY_HARNESS:harness, LIVELY_SESSION_ID:session,
    LVLY_TENANT_SLUG:"memory-test", LIVELY_HOOK_RUNTIME:runtime}});
  const text = answer(result)?.additionalContext ?? result.stdout;
  if (result.status !== 0 || /livelyRecall|memory_receipt/.test(text) || text.includes(id)) bad("러너 출력에 내부 기록을 보내지 않는다",harness);
  return text;
}
const check=(title, good)=>good ? ok(title) : bad(title,"최종 전달 내용을 확인하세요.");
for (const harness of ["claude","codex","cursor","opencode","grok","antigravity"]) {
  const project = { ...bound, project_id:1, content:role+"\n\n---\n\n내용" };
  const guide = { ...bound, found:false, revision:0, run_guide:{revision:2,body:"안내\n"+role} };
  const data = harness === "codex" ? guide : harness === "claude" ? project : bound;
  const text = execute(harness, "person-"+harness, {data,runtime:harness === "claude" ? "process" : "worker"});
  check(harness+"는 역할에서 전달한 판만 한 번 받고 일반 지식과 다른 기억을 유지한다",
    text.split(pin).length === 2 && text.includes("> "+pin) && text.includes("팀 자료") && text.includes("개별 내용") && !text.includes("memory:pin"));
}
const native = "updated";
const first = execute("codex",native,{entries:[example],pending:true});
check("고정 기억뿐이어도 추가 소환을 알리는 문구를 유지한다",first.includes(pin) && first.includes("고르는 중") && !first.includes("memory:pin"));
const later = execute("codex",native,{data:{...bound,changed:false},entries:[{...example,memory_receipt:sha256("u-ag1-d1-2"),snippet:"수정한 기억"}]});
check("이름이 같아도 새 판은 다시 찾는다",later.includes("수정한 기억"));
const large = "a".repeat(24580) + role;
const trimmed = execute("codex","trimmed",{data:{...bound,agent_context:large,agent_pins:{length:large.length,receipts:[id]}}});
check("역할에서 잘린 기억은 소환에서 뺄 수 없다", trimmed.includes("memory:pin") && trimmed.split(pin).length===2);
const unsupported = execute("claude","legacy",{data:{...bound,agent_pins:undefined}});
const absent = execute("claude","absent",{data:null});
const older = execute("claude","old",{old:true});
check("구판 서버와 구판 러너, 역할 훅이 빠진 경로에서는 소환한 기억을 유지한다",
  [unsupported,absent,older].every(t=>t.includes("memory:pin") && t.includes("팀 자료")));
const record = join(TMP,"lively-hooks",sha256(JSON.stringify(["http://localhost:8080","memory-test",session]))+".projagents");
const contents = readFileSync(record,"utf8");
check("역할 전달 상태에는 개인 기억의 이름과 제목과 본문이 남지 않는다", !contents.includes(pin) && !contents.includes("memory:pin") && !contents.includes(example.title));

// 실제 필수 훅 판정을 지나도록 실행 범위를 붙이되 모든 응답은 호출 프로세스 안에서 대신한다.
// 모의 응답에도 샌드박스의 주소 검사가 먼저 적용된다. macOS와 Windows의 하한(32768)도 넘는 임시 포트를 쓴다.
const gateway = "http://127.0.0.1:58127";
const setup = join(SANDBOX,"answers.mjs"), trace = join(SANDBOX,"events.log");
const sid = "handoff-fixture", scope = { sessionId:session, runId:"fixture-run", revision:1,
  requiredEvents:[event], requiredHooks:["gate"] };
const body = {session_id:sid, hook_event_name:event, prompt:"보고와 마감 시각을 확인합니다."};
const ack = 'import {appendFileSync as note} from "node:fs"; const log=s=>note('+JSON.stringify(trace)+',s+"\\n");\n';
const roleSource = ack+'globalThis.fetch=async url=>{const known=new URL(url).searchParams.get("knownRevision");'+
  'log(known===null?"ack":known);return {ok:true,json:async()=>({...'+JSON.stringify(bound)+',changed:known!=="1"})}};\n'+roleHook;
const build = (id, source_code, sort) => ({id,event,source_code,sort,content_hash:sha256(source_code),seed:true,required:id==="gate"});
function scoped(block, broken = false) {
  const reply = { scope, hooks:[build("project-agents-inject",roleSource,10),
    build("knowledge-recall",stub({entries:[example,...rest]})+recallHook,20), build("gate",block?"process.exit(2);":"process.exit(0);",30)] };
  writeFileSync(setup, ack+'globalThis.fetch=async url=>{if(String(url).endsWith("/project-context/applied"))log("ack");'+
    'return {ok:true,json:async()=>('+JSON.stringify(reply)+')}};\n'+
    (broken ? 'process.stdout.write=(_,done)=>{done?.(new Error("닫힌 출력"));return false};\n' : ""));
  return spawnSync(process.execPath,["--import",pathToFileURL(setup).href,RUNNER,event],{
    env:{...ENV,...temp,LIVELY_GATEWAY_URL:gateway,LIVELY_TOKEN:"fixture",LIVELY_ASSET_SCOPE:JSON.stringify(scope),
      LIVELY_HARNESS:"codex",LIVELY_SESSION_ID:session,LVLY_TENANT_SLUG:"memory-test",LIVELY_HOOK_RUNTIME:"process"},
    input:JSON.stringify(body),encoding:"utf8",timeout:20000
  });
}
const staged = join(TMP,"lively-hooks",sha256(JSON.stringify([gateway,"memory-test",session]))+".projagents");
const seen = join(TMP,"lively-hooks",sid+".recall-seen");
const events = () => existsSync(trace) ? readFileSync(trace,"utf8").trim().split("\n") : [];
const untouched = () => !existsSync(staged) && !existsSync(seen) && !events().includes("ack");
const blocked = scoped(true);
check("필수 훅이 실패하면 역할과 소환이 실행돼도 전달한 판을 기록하지 않는다",
  blocked.status===0 && JSON.parse(blocked.stdout||"{}").decision==="block" && events().includes("-1") && untouched());
const broken = scoped(false,true);
check("최종 출력을 쓰지 못해도 전달 기록을 남기지 않는다",
  broken.status===0 && !broken.stdout && events().filter(x=>x==="-1").length===2 && untouched());
const retried = scoped(false), shown = answer(retried)?.additionalContext || "";
check("다음 요청은 역할과 소환을 빠짐없이 한 번 보내고 같은 판을 기록한다",
  retried.status===0 && shown.split(pin).length===2 && shown.includes("팀 자료") && shown.includes("개별 내용") &&
  !shown.includes(id) && !shown.includes("memory:pin") && existsSync(staged) && existsSync(seen) &&
  readFileSync(seen,"utf8").split("\n").includes(id) && events().filter(x=>x==="ack").length===1);
const repeat = scoped(false);
check("성공한 판은 다음 요청에 중복 전달하지 않는다", repeat.status===0 && events().includes("1") && !repeat.stdout.trim());

const plain = () => execute("claude","shared-only",{data:null,entries:[rest[1]]});
check("역할이나 고정 기억이 없는 소환도 팀 지식을 한 번만 보낸다", plain().includes("팀 자료") && !plain().includes("팀 자료"));

// 새 러너의 환경 변수가 없는 단독 실행은 본문을 직접 쓰고 성공을 기록한다.
const standalone = (src, name="solo") => spawnSync(process.execPath,["--input-type=module","--eval",src],{
  env:{...ENV,...temp,LIVELY_SESSION_ID:session,LIVELY_HARNESS:"claude",LVLY_TENANT_SLUG:name,
    LIVELY_STAGE_INJECTION:"",LIVELY_MERGE_RECALL:""},
  input:JSON.stringify({...body,session_id:name}),encoding:"utf8",timeout:10000
});
const one=standalone(stub(bound)+roleHook), two=standalone(stub({entries:[example]})+recallHook);
check("단독 실행에서는 기존처럼 본문을 직접 보내고 성공을 기록한다", one.status===0 && two.status===0 &&
  one.stdout.includes(pin) && two.stdout.includes("memory:pin") && !one.stdout.includes(id) && !two.stdout.includes(id) &&
  existsSync(join(TMP,"lively-hooks",sha256(JSON.stringify(["http://localhost:8080","solo",session]))+".projagents")) &&
  existsSync(join(TMP,"lively-hooks","solo.recall-seen")));
const closed = 'process.stdout.write=(_,done)=>{done?.(new Error("닫힌 출력"));return false};\n';
const three=standalone(closed+stub(bound)+roleHook,"closed"), four=standalone(closed+stub({entries:[example]})+recallHook,"closed");
check("단독 실행도 출력을 받지 못했으면 판을 저장하지 않는다", three.status===0 && four.status===0 &&
  !existsSync(join(TMP,"lively-hooks",sha256(JSON.stringify(["http://localhost:8080","closed",session]))+".projagents")) &&
  !existsSync(join(TMP,"lively-hooks","closed.recall-seen")));
finish("개인 기억과 자동 소환");
