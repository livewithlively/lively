// #6686. 실행기가 이미 격리한, 읽기 전용으로 고정된 프로젝트 사본과 마지막 턴의 대화 파일만 잰다.
// 경로는 실행기 전용이다. 모델의 요청이나 저장 장부에서 로컬 경로를 받지 않는다.
import { createHash } from "node:crypto";
import { lstat, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, parse, resolve } from "node:path";
import { promisify } from "node:util";
import { gzip, gunzip } from "node:zlib";
import { measureTransferFile } from "./file-digest.js";
import type { RunnerJob } from "../agent-jobs/runner.js";
import { TRANSCRIPT_GZ_MAX, TRANSCRIPT_RAW_MAX } from "../agent-jobs/plan.js";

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

// 전체 장착 트리를 대상으로 한다. 자료 목록의 검색 상한, 숨김 파일 생략, 크기·시각 비교로 대체하지 않는다.
// 동기화 대상이 아닌 홈·하네스 설정·자격 파일이 섞여 있는 원본 폴더는 받지 않는다.
export async function projectRevision(root:string):Promise<string> {
  valid(isAbsolute(root) && resolve(root)!==parse(root).root && !(await lstat(root)).isSymbolicLink());
  const base=await realpath(root);
  valid(base!==parse(base).root);
  const hash=createHash("sha256").update("project-v1\n");
  async function walk(dir:string,relative:string,depth:number):Promise<void> {
    const s=await lstat(dir,{bigint:true});
    valid(depth<=128 && s.isDirectory() && await realpath(dir)===dir);
    const names=(await readdir(dir)).sort();
    for (const name of names) {
      valid(!name.includes("\\") && !name.includes("\ufffd") &&
        !/^(?:\.(?:git|ssh|aws|gnupg|lively|claude|codex|docker|config|netrc|npmrc)|\.env(?:\..*)?|(?:auth|credentials)\.json|.*\.(?:pem|key|p12))$/i.test(name));
      const path=join(dir,name), rel=relative ? relative+"/"+name : name;
      const st=await lstat(path);
      valid(st.isDirectory() || st.isFile());
      if (st.isDirectory()) {
        hash.update(JSON.stringify(["d",rel])+"\n");
        await walk(path,rel,depth+1);
      } else {
        valid(await realpath(dir)===dir);
        const file=await measureTransferFile(path);
        hash.update(JSON.stringify(["f",rel,file.bytes,file.sha256,!!(st.mode&0o111)])+"\n");
      }
    }
    const end=await lstat(dir,{bigint:true});
    valid(s.ino===end.ino && s.dev===end.dev && s.ctimeNs===end.ctimeNs && await realpath(dir)===dir);
  }
  await walk(base,"",0);
  return hash.digest("hex");
}

const utf8=(b:Buffer)=>new TextDecoder("utf-8",{fatal:true}).decode(b);

// #5101 판이 올린 gzip 묶음을 그대로 풀어 실행기에 넘기지 않는다. 해당 대화 한 개와 그 대화의
// 도구 결과만 허용한다. 다른 대화·경로·설정이 섞이거나 일부만 읽을 수 있으면 재개하지 않는다.
export async function readJobArchive(gz:Buffer,rawBytes:number,conversation:string) {
  valid(gz.length<=TRANSCRIPT_GZ_MAX && Number.isSafeInteger(rawBytes) && rawBytes>0 && rawBytes<=TRANSCRIPT_RAW_MAX &&
    /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(conversation));
  const raw=await promisify(gunzip)(gz,{maxOutputLength:rawBytes});
  valid(raw.length===rawBytes);
  const bundle=JSON.parse(utf8(raw));
  valid(bundle?.v===1 && Array.isArray(bundle.files) && bundle.files.length<=2000);
  valid(typeof bundle.cfg==="string" && bundle.cfg.length<=1024 && /^\/(?:[a-z0-9._-]+\/)*[a-z0-9._-]+$/i.test(bundle.cfg)
    && !bundle.cfg.split("/").some((n:string)=>n==="." || n===".."));
  const files=new Map<string,Buffer>();
  let directory:string|undefined;
  for (const f of bundle.files) {
    valid(typeof f?.p==="string" && typeof f.d==="string");
    const parts=f.p.split("/");
    valid(parts.every((n:string)=>/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,199}$/.test(n)));
    directory??=parts[0];
    valid(directory===parts[0]);
    const main=parts.length===2 && parts[1]===conversation+".jsonl";
    valid(main || (parts.length===4 && parts[1]===conversation && parts[2]==="tool-results" && /\.(?:txt|json)$/.test(parts[3])));
    const key=main?"":parts[3];
    const bytes=Buffer.from(f.d,"base64");
    valid(bytes.toString("base64")===f.d && !files.has(key));
    files.set(key,bytes);
  }
  const transcript=files.get("");
  valid(transcript?.length && directory);
  files.delete("");
  return {transcript,toolFiles:files,layout:{directory,cfg:bundle.cfg as string}};
}

// #5101의 기존 RunnerJob.transcript만 다시 만든다. gzip 원본에는 이전 설정 폴더 경로나
// 무관한 메타데이터가 들어 있을 수 있다. 경로는 실행기가 자기 빈 설정 폴더로 바꾸는 자리표로 한정한다.
export async function runnerTranscript(
  layout:{directory:string;cfg:string},conversation:string,transcript:Buffer,toolFiles:ReadonlyMap<string,Buffer>,
):Promise<NonNullable<RunnerJob["transcript"]>> {
  const cfg="/run/liv-transfer-root";
  const text=utf8(transcript);
  valid(!text.includes(cfg+"/"));
  const base="/projects/"+layout.directory+"/";
  const normalized=text.split(layout.cfg+base).join(cfg+base);
  const files=[{p:layout.directory+"/"+conversation+".jsonl",d:Buffer.from(normalized).toString("base64")}];
  for (const [key,bytes] of toolFiles) {
    const p=layout.directory+"/"+conversation+"/tool-results/"+key;
    valid(normalized.includes(cfg+"/projects/"+p));
    files.push({p,d:bytes.toString("base64")});
  }
  const payload=Buffer.from(JSON.stringify({v:1,cfg,files}));
  valid(payload.length<=TRANSCRIPT_RAW_MAX);
  const compressed=await promisify(gzip)(payload);
  valid(compressed.length<=TRANSCRIPT_GZ_MAX);
  return {conv:conversation,gz:compressed.toString("base64")};
}

// 대화 원문 전체를 남긴다. 화면용 대화 색인에는 도구가 빠지므로 복원에 사용하지 않는다.
// 완료되지 않은 호출, 짝이 없는 결과, 다른 대화 혼입, 빈 파일과 잘린 마지막 행은 거부한다.
export function inspectTranscript(harness:string,id:string,raw:Buffer,toolFiles:ReadonlyMap<string,Buffer>=new Map()) {
  valid(raw.length>0 && raw.length<=TRANSCRIPT_RAW_MAX && raw.at(-1)===10);
  const calls=new Map<string,string>();
  const pending=new Map<string,string>();
  const references=new Set<string>();
  const tools=createHash("sha256");
  let user=false,final=false,identified=false;
  let codexTurn:string|null=null,completed=false;
  function tool(key:unknown,name:unknown,data:{type:string},output=false) {
    valid(typeof key==="string" && key.length>0);
    if (output) {
      valid(pending.get(key)===data.type);
      pending.delete(key);
      // 긴 결과를 별도 파일로 남긴 경우 안내문만 옮기면 전체 대화가 아니다.
      if (harness==="claude") {
        const parts=JSON.stringify(data).split("/tool-results/");
        for (let i=1;i<parts.length;i++) {
          const filename=/^([a-z0-9_-][a-z0-9._-]{0,195}?\.(?:txt|json))(?=\.?(?:[\s"\\]|$))/i.exec(parts[i])?.[1];
          valid(parts[i-1].endsWith("/"+id) && filename && toolFiles.has(filename));
          references.add(filename);
        }
      }
    } else {
      valid(typeof name==="string" && name.length && !calls.has(key));
      pending.set(key,data.type==="tool_use"?"tool_result":data.type+"_output");
      calls.set(key,name);
    }
    final=false;
    tools.update(JSON.stringify(data)+"\n");
  }
  // 큰 세션의 대화 파일을 다시 통째 문자열로 복사하지 않는다.
  for (let offset=0;offset<raw.length;) {
    const end=raw.indexOf(10,offset);
    valid(end>=offset);
    const line=utf8(raw.subarray(offset,end));
    offset=end+1;
    if (!line.trim()) continue;
    const row=JSON.parse(line);
    valid(typeof row?.type==="string");
    valid(!Object.keys(row).some(k=>/^(?:auth(?:orization)?|credentials|access_token|refresh_token|api_key)$/i.test(k)));
    if (harness==="claude") {
      if (row.sessionId!==undefined) valid(row.sessionId===id);
      if (row.type!=="user" && row.type!=="assistant") continue;
      valid(row.sessionId===id);
      identified=true;
      const content=row.message?.content;
      valid(typeof content==="string" || Array.isArray(content));
      if (row.type==="user") { user=true; final=false; }
      if (typeof content==="string" && row.type==="assistant" && content.trim()) final=true;
      for (const item of Array.isArray(content)?content:[]) {
        valid(typeof item?.type==="string");
        if (item.type==="tool_use") tool(item.id,item.name,item);
        else if (item.type==="tool_result") tool(item.tool_use_id,null,item,true);
        else if (item.type==="text" && row.type==="assistant" && item.text?.trim()) final=true;
        else valid(!item.type.includes("tool_"));
      }
    } else if (harness==="codex") {
      const item=row.payload;
      if (row.type==="session_meta") { valid(!identified && item?.id===id); identified=true; }
      // Codex 원본은 진행 설명도 assistant로 적는다. 마지막 턴의 시작, 최종 답,
      // 같은 턴의 완료 사건이 순서대로 있어야 한다. 중단 뒤의 늦은 완료 사건은 무효다.
      if (row.type==="event_msg") {
        if (item?.type==="task_started") {
          valid(typeof item.turn_id==="string" && item.turn_id.length);
          codexTurn=item.turn_id;
          user=final=completed=false;
        } else if (item?.type==="task_complete") {
          completed=codexTurn!==null && item.turn_id===codexTurn && user && final && pending.size===0;
          codexTurn=null;
        } else if (["turn_aborted","task_aborted","turn_cancelled","error"].includes(item?.type)) {
          codexTurn=null;
          user=final=completed=false;
        } else if (item?.type==="user_message") {
          user=true;
          final=completed=false;
        } else if (item?.type==="agent_message" && item.phase==="commentary") {
          final=completed=false;
        }
        continue;
      }
      if (row.type!=="response_item") continue;
      valid(typeof item?.type==="string");
      if (item.type==="message") {
        if (item.role==="user") { user=true; final=completed=false; }
        if (item.role==="assistant") {
          completed=false;
          final=codexTurn!==null && item.phase==="final_answer" && Array.isArray(item.content) &&
            item.content.some((x:{type?:string;text?:string})=>x.type==="output_text" && x.text?.trim());
        }
      } else if (["function_call","custom_tool_call"].includes(item.type)) tool(item.call_id,item.name,item);
      else if (["function_call_output","custom_tool_call_output"].includes(item.type)) tool(item.call_id,null,item,true);
      else valid(!item.type.includes("_call"));
    } else valid(false);
  }
  if (harness==="codex") valid(completed);
  valid(identified && user && final && !pending.size && toolFiles.size===references.size);
  return {calls,tools:tools.digest("hex")};
}

// 사람이 쓰는 세션의 대화 원본이 «턴이 끝난 온전한 한 벌»인지 본다(#6704). 등록 실행의 묶음과 달리 오래 쓴 원본에는
// 중단한 도구 호출, 이어받은 앞 대화의 머리표, 대화가 직접 가리키지 않는 훅 출력이 정상적으로 섞여 있다.
// 그래서 지난 턴의 짝은 따지지 않고 다음 둘만 엄격히 본다. 마지막 턴이 끝났는가, 가리키는 결과 파일이 모두 있는가.
const LOCAL_ONLY=/^\s*<(?:local-command-(?:stdout|stderr|caveat)|command-(?:name|message|args)|bash-(?:input|stdout|stderr))>/;
const INTERRUPTED=/^\[Request interrupted by user/;
/** 원문에 남은 글을 사람이 친 글로 되돌린다. 명령은 «<command-name>/이름</command-name>…» 꼴로 남는다. 사람의 말이 아니면 빈 글이다. */
function typed(text:string):string {
  const name=/<command-name>([^<]+)<\/command-name>/.exec(text);
  if (LOCAL_ONLY.test(text)) return name ? `${name[1]} ${/<command-args>([\s\S]*)<\/command-args>/.exec(text)?.[1]??""}`.trim() : "";
  return /^\s*<task-notification>/.test(text) ? "" : text;
}
/**
 * 원문 조각에 사람이 멈춘 자국이 있나. 하네스는 멈췄다고 훅으로 알리지 않는다. at은 조각 안에서 그 줄의 자리, end면 그 뒤로 이어진 말이 없다.
 * asked는 멈춘 턴을 연 말이고 after는 멈춘 뒤에 이어진 말이다. 하네스가 스스로 연 턴이면 asked가 없다. 조각의 첫 줄은 잘려 있을 수 있어 읽지
 * 못하는 줄은 건너뛴다.
 */
export interface StopMark { at:number; end:boolean; asked:string|null; after:string[] }
export function stoppedIn(harness:string,part:Buffer):StopMark|null {
  let mark:StopMark|null=null, asked:string|null=null;
  for (let at=0,stop;(stop=part.indexOf(10,at))>=0;at=stop+1) {
    let row:any; try { row=JSON.parse(part.toString("utf8",at,stop)); } catch { continue; }
    if (harness==="claude") {
      if (row?.isSidechain!==true && row?.type==="system" && ["stop_hook_summary","turn_duration"].includes(row.subtype)) asked=null; // 턴이 끝났다
      if (row?.type!=="user" && row?.type!=="assistant" || row.isSidechain===true || row.isMeta===true) continue;
      const content=row.message?.content, said:string[]=typeof content==="string" ? [content] : Array.isArray(content) ? content.flatMap((x:any)=>x?.type==="text" && typeof x.text==="string" ? [x.text] : []) : [];
      if (row.type==="user" && said.some(t=>INTERRUPTED.test(t))) { mark={at,end:true,asked,after:[]}; asked=null; continue; }
      if (mark && (row.type==="assistant" || said.some(t=>t.trim() && !LOCAL_ONLY.test(t)))) mark.end=false;
      const text=row.type==="user" ? said.map(typed).filter(t=>t.trim()).join("\n") : "";
      if (text) { asked=text; mark?.after.push(text); }
    } else if (row?.type==="event_msg") {
      if (["turn_aborted","task_aborted","turn_cancelled"].includes(row.payload?.type)) { mark={at,end:true,asked,after:[]}; asked=null; }
      else if (row.payload?.type==="task_complete") asked=null;
      else if (mark && row.payload?.type==="task_started") mark.end=false;
      else if (row.payload?.type==="user_message" && typeof row.payload.message==="string") { asked=row.payload.message; mark?.after.push(row.payload.message); }
    }
  }
  return mark;
}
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
