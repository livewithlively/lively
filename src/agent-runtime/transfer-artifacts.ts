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
// 도는 중에 멈춘 호출의 결과로 하네스가 적는 글. 백그라운드로 띄운 명령의 결과에는 이 글이 없다.
const CUT=/^(?:The user doesn't want to proceed with this tool use|\[Request interrupted by user)/;
/** 원문에 남은 글을 사람이 친 글로 되돌린다. 명령은 «<command-name>/이름</command-name>…» 꼴로 남는다. 사람의 말이 아니면 빈 글이다. */
function typed(text:string):string {
  const name=/<command-name>([^<]+)<\/command-name>/.exec(text);
  if (LOCAL_ONLY.test(text)) return name ? `${name[1]} ${/<command-args>([\s\S]*)<\/command-args>/.exec(text)?.[1]??""}`.trim() : "";
  return /^\s*<task-notification>/.test(text) ? "" : text;
}
/**
 * 원문 조각에 사람이 멈춘 자국이 있나. 하네스는 멈췄다고 훅으로 알리지 않는다. at은 조각 안에서 그 줄의 자리, end면 그 뒤로 이어진 말이 없다.
 * asked는 멈춘 턴을 연 말이고 after는 멈춘 뒤에 이어진 말이다. 하네스가 스스로 연 턴이면 asked가 없다. 조각의 첫 줄은 잘려 있을 수 있어 읽지
 * 못하는 줄은 건너뛴다. last는 조각에 적힌 사람의 말 가운데 마지막 것이다. cut은 도는 중에 함께 멈춘 도구 호출의 번호다.
 */
export interface StopMark { at:number; end:boolean; asked:string|null; after:string[]; last:string|null; cut:string[] }
export function stoppedIn(harness:string,part:Buffer):StopMark|null {
  let mark:StopMark|null=null, asked:string|null=null, last:string|null=null, cut:string[]=[];
  for (let at=0,stop;(stop=part.indexOf(10,at))>=0;at=stop+1) {
    let row:any; try { row=JSON.parse(part.toString("utf8",at,stop)); } catch { continue; }
    if (harness==="claude") {
      if (row?.isSidechain!==true && row?.type==="system" && ["stop_hook_summary","turn_duration"].includes(row.subtype)) asked=null; // 턴이 끝났다
      if (row?.type!=="user" && row?.type!=="assistant" || row.isSidechain===true || row.isMeta===true) continue;
      const content=row.message?.content, said:string[]=typeof content==="string" ? [content] : Array.isArray(content) ? content.flatMap((x:any)=>x?.type==="text" && typeof x.text==="string" ? [x.text] : []) : [];
      if (row.type==="user" && Array.isArray(content)) for (const x of content) if (x?.type==="tool_result" && typeof x.tool_use_id==="string" && CUT.test(typeof x.content==="string" ? x.content : x.content?.[0]?.text ?? "")) cut.push(x.tool_use_id);
      if (row.type==="user" && said.some(t=>INTERRUPTED.test(t))) { mark={at,end:true,asked,after:[],last,cut}; asked=null; cut=[]; continue; }
      const picture=row.type==="user" && Array.isArray(content) && content.some((x:any)=>x?.type==="image" || x?.type==="document"); // 글 없이 보낸 것도 사람의 말이다
      if (mark && (row.type==="assistant" || picture || said.some(t=>t.trim() && !LOCAL_ONLY.test(t)))) mark.end=false;
      const text=row.type==="user" ? said.map(typed).filter(t=>t.trim()).join("\n") : "";
      if (text) { asked=last=text; cut=[]; mark?.after.push(text); }
    } else if (row?.type==="event_msg") {
      if (["turn_aborted","task_aborted","turn_cancelled"].includes(row.payload?.type)) { mark={at,end:true,asked,after:[],last,cut:[]}; asked=null; }
      else if (row.payload?.type==="task_complete") asked=null;
      else if (mark && row.payload?.type==="task_started") mark.end=false;
      else if (row.payload?.type==="user_message" && typeof row.payload.message==="string") { asked=last=row.payload.message; mark?.after.push(row.payload.message); }
    }
  }
  return mark && {...mark,last};
}
/** 원문을 앞에서부터 조각째 받아 턴의 끝을 본다. 조각은 줄 가운데서 끊겨도 된다. */
export class TurnReader {
  private pending=new Set<string>();
  private tools=createHash("sha256");
  private names=new Set<string>();
  private rest:Buffer[]=[];
  private bytes=0;
  private bad=false;
  private identified=false;
  private asked=false;
  private settled=false;
  private turn:string|null=null;
  constructor(private readonly harness:string,private readonly id:string) {}

  copy():TurnReader {
    const c=new TurnReader(this.harness,this.id);
    return Object.assign(c,this,{pending:new Set(this.pending),tools:this.tools.copy(),names:new Set(this.names),rest:[...this.rest]});
  }
  /** 아직 끝나지 않은 줄의 길이. */
  get open():number { return this.rest.reduce((n,b)=>n+b.length,0); }
  feed(part:Buffer):void {
    this.bytes+=part.length;
    if (this.bad) return;
    try {
      let from=0;
      for (let stop=part.indexOf(10);stop>=0;stop=part.indexOf(10,from)) {
        const line=part.subarray(from,stop), whole=this.rest.length ? Buffer.concat([...this.rest,line]) : line;
        this.rest=[]; from=stop+1;
        this.line(utf8(whole));
      }
      if (from<part.length) this.rest.push(Buffer.from(part.subarray(from)));
    } catch { this.bad=true; this.rest=[]; }
  }
  /** 여기까지가 끝난 턴이면 도구의 지문을 준다. 아니면 던진다. sideFiles가 null이면 이미 확인한 원문을 다시 보는 것이라 곁 파일의 유무는 묻지 않는다. */
  end(sideFiles:ReadonlySet<string>|null=new Set()):{tools:string} {
    valid(!this.bad && this.bytes>0 && !this.rest.length && (this.harness==="claude" || this.harness==="codex"));
    if (sideFiles) for (const name of this.names) valid(sideFiles.has("tool-results/"+name));
    valid(this.identified && this.asked && this.settled && this.turn===null && !this.pending.size);
    return {tools:this.tools.copy().digest("hex")};
  }

  private begin(item:{type:string},key:unknown) {
    valid(typeof key==="string" && key.length>0);
    this.pending.add(key); this.settled=false;
    this.tools.update(JSON.stringify(item)+"\n");
  }
  private done(item:object,key:unknown) {
    valid(typeof key==="string");
    this.pending.delete(key); this.settled=false;
    this.tools.update(JSON.stringify(item)+"\n");
  }
  private line(line:string) {
    if (!line.trim()) return;
    const row=JSON.parse(line);
    valid(typeof row?.type==="string" &&
      !Object.keys(row).some(k=>/^(?:auth(?:orization)?|credentials|access_token|refresh_token|api_key)$/i.test(k)));
    if (this.harness==="claude") {
      if (row.type!=="user" && row.type!=="assistant") return;
      valid(row.sessionId===this.id);
      this.identified=true;
      // 하위 에이전트의 줄은 본 대화의 턴을 바꾸지 않는다.
      if (row.isSidechain===true) return;
      const content=row.message?.content;
      valid(typeof content==="string" || Array.isArray(content));
      const items=typeof content==="string" ? [{type:"text",text:content}] : content;
      for (const item of items) {
        valid(typeof item?.type==="string");
        if (item.type==="tool_use") this.begin(item,item.id);
        else if (item.type==="tool_result") {
          this.done(item,item.tool_use_id);
          const parts=JSON.stringify(item).split("/"+this.id+"/tool-results/");
          for (let i=1;i<parts.length;i++) {
            const name=/^([a-z0-9_-][a-z0-9._-]{0,195}?\.[a-z0-9]{1,8})(?=\.?(?:[\s"\\)]|$))/i.exec(parts[i])?.[1];
            if (name) this.names.add(name);
          }
        } else if (item.type==="text" && item.text?.trim()) {
          if (row.type==="assistant") this.settled=true;
          else {
            this.asked=true; this.pending.clear();
            this.settled=LOCAL_ONLY.test(item.text) || INTERRUPTED.test(item.text);
          }
        }
      }
      return;
    }
    const item=row.payload;
    // 이어받은 대화는 앞 대화의 머리표를 뒤에 다시 담는다. 이 파일의 번호는 첫 머리표가 정한다.
    if (row.type==="session_meta" && !this.identified) { valid(item?.id===this.id); this.identified=true; }
    else if (row.type==="event_msg") {
      if (item?.type==="task_started") { this.turn=String(item.turn_id??""); this.asked=true; this.settled=false; this.pending.clear(); }
      else if (item?.type==="user_message") this.asked=true;
      else if (["task_complete","turn_aborted","task_aborted","turn_cancelled"].includes(item?.type)) {
        if (item.type==="task_complete" && item.turn_id!==undefined && this.turn!==null) valid(String(item.turn_id)===this.turn);
        this.turn=null; this.settled=true; this.pending.clear();
      }
    } else if (row.type==="response_item" && typeof item?.type==="string") {
      if (item.type==="message" && item.role==="user") this.asked=true;
      else if (/_call$/.test(item.type) && item.call_id) this.begin(item,item.call_id);
      else if (/_call_output$/.test(item.type)) this.done(item,item.call_id);
    }
  }
}
