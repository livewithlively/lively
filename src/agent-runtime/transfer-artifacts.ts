// #6686. 옮길 대화의 원본이 온전한지 본다. 여기에는 계산만 있다.
import { createHash } from "node:crypto";

export { measureTransferFile, type FileDigest } from "./file-digest.js";
export const sha256 = (data:Buffer|string) => createHash("sha256").update(data).digest("hex");
export const isDigest = (v:unknown):v is string => typeof v==="string" && /^[a-f0-9]{64}$/.test(v);

// JSONB를 거쳐도 속성 순서만 달라진 같은 값은 같은 판이다.
export function versionOf(x:unknown):string {
  return sha256(JSON.stringify(x,(_k,v)=>v && typeof v==="object" && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v));
}

function valid(ok:unknown): asserts ok {
  if (!ok) throw Error("incomplete-transfer-artifact");
}

const utf8=(b:Buffer)=>new TextDecoder("utf-8",{fatal:true}).decode(b);

// 사람이 쓰는 세션의 대화 원본이 «턴이 끝난 온전한 한 벌»인지 본다(#6704). 오래 쓴 원본에는
// 중단한 도구 호출, 이어받은 앞 대화의 머리표, 대화가 직접 가리키지 않는 훅 출력이 정상적으로 섞여 있다.
// 그래서 지난 턴의 짝은 따지지 않고 다음 둘만 엄격히 본다. 마지막 턴이 끝났는가, 가리키는 결과 파일이 모두 있는가.
const LOCAL_ONLY=/^\s*<(?:local-command-(?:stdout|stderr|caveat)|command-(?:name|message|args)|bash-(?:input|stdout|stderr))>/;
const INTERRUPTED=/^\[Request interrupted by user/;
// sideFiles가 null이면 이미 확인한 원문을 다시 보는 것이라 곁 파일의 유무는 묻지 않는다.
export function inspectSession(harness:string,id:string,raw:Buffer,sideFiles:ReadonlySet<string>|null=new Set()) {
  valid(raw.length>0 && raw.at(-1)===10 && (harness==="claude" || harness==="codex"));
  const pending=new Map<string,string>();
  const tools=createHash("sha256");
  let identified=false,asked=false,settled=false,turn:string|null=null;
  const begin=(item:{type:string},key:unknown)=>{
    valid(typeof key==="string" && key.length>0);
    pending.set(key,item.type); settled=false;
    tools.update(JSON.stringify(item)+"\n");
  };
  const end=(item:object,key:unknown)=>{
    valid(typeof key==="string");
    pending.delete(key); settled=false;
    tools.update(JSON.stringify(item)+"\n");
  };
  for (let offset=0;offset<raw.length;) {
    const stop=raw.indexOf(10,offset);
    const line=utf8(raw.subarray(offset,stop));
    offset=stop+1;
    if (!line.trim()) continue;
    const row=JSON.parse(line);
    valid(typeof row?.type==="string" &&
      !Object.keys(row).some(k=>/^(?:auth(?:orization)?|credentials|access_token|refresh_token|api_key)$/i.test(k)));
    if (harness==="claude") {
      if (row.type!=="user" && row.type!=="assistant") continue;
      valid(row.sessionId===id);
      identified=true;
      // 하위 에이전트의 줄은 본 대화의 턴을 바꾸지 않는다.
      if (row.isSidechain===true) continue;
      const content=row.message?.content;
      valid(typeof content==="string" || Array.isArray(content));
      const items=typeof content==="string" ? [{type:"text",text:content}] : content;
      for (const item of items) {
        valid(typeof item?.type==="string");
        if (item.type==="tool_use") begin(item,item.id);
        else if (item.type==="tool_result") {
          end(item,item.tool_use_id);
          const parts=JSON.stringify(item).split("/"+id+"/tool-results/");
          for (let i=1;i<parts.length;i++) {
            const name=/^([a-z0-9_-][a-z0-9._-]{0,195}?\.[a-z0-9]{1,8})(?=\.?(?:[\s"\\)]|$))/i.exec(parts[i])?.[1];
            if (name && sideFiles) valid(sideFiles.has("tool-results/"+name));
          }
        } else if (item.type==="text" && item.text?.trim()) {
          if (row.type==="assistant") settled=true;
          else {
            asked=true; pending.clear();
            settled=LOCAL_ONLY.test(item.text) || INTERRUPTED.test(item.text);
          }
        }
      }
      continue;
    }
    const item=row.payload;
    // 이어받은 대화는 앞 대화의 머리표를 뒤에 다시 담는다. 이 파일의 번호는 첫 머리표가 정한다.
    if (row.type==="session_meta" && !identified) { valid(item?.id===id); identified=true; }
    else if (row.type==="event_msg") {
      if (item?.type==="task_started") { turn=String(item.turn_id??""); asked=true; settled=false; pending.clear(); }
      else if (item?.type==="user_message") asked=true;
      else if (["task_complete","turn_aborted","task_aborted","turn_cancelled"].includes(item?.type)) {
        if (item.type==="task_complete" && item.turn_id!==undefined && turn!==null) valid(String(item.turn_id)===turn);
        turn=null; settled=true; pending.clear();
      }
    } else if (row.type==="response_item" && typeof item?.type==="string") {
      if (item.type==="message" && item.role==="user") asked=true;
      else if (/_call$/.test(item.type) && item.call_id) begin(item,item.call_id);
      else if (/_call_output$/.test(item.type)) end(item,item.call_id);
    }
  }
  valid(identified && asked && settled && turn===null && !pending.size);
  return {tools:tools.digest("hex")};
}
