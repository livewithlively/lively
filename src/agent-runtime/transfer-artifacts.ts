// #6686. 옮길 대화의 원본이 온전한지 본다. 여기에는 계산만 있다.
import { createHash } from "node:crypto";
import { SWITCH_NOTE } from "../terminal/harness-io/transcript-convert.js";
import { INJECTED_RE } from "../terminal/terminal-transcript.js";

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
const TURN_END=["stop_hook_summary","turn_duration"], STOPPED=["turn_aborted","task_aborted","turn_cancelled"];
/** 원문 조각의 줄과 그 자리. 조각의 첫 줄은 잘려 있을 수 있어 읽지 못하는 줄은 건너뛴다. */
function* rowsOf(part:Buffer):Generator<[number,any]> {
  for (let at=0,stop;(stop=part.indexOf(10,at))>=0;at=stop+1) {
    let row; try { row=JSON.parse(part.toString("utf8",at,stop)); } catch { continue; }
    yield [at,row];
  }
}
/** 원문에 남은 글을 사람이 친 글로 되돌린다. 명령은 «<command-name>/이름</command-name>…» 꼴로 남는다. 사람의 말이 아니면 빈 글이다. */
function typed(text:string):string {
  const name=/<command-name>([^<]+)<\/command-name>/.exec(text);
  if (LOCAL_ONLY.test(text)) return name ? `${name[1]} ${/<command-args>([\s\S]*)<\/command-args>/.exec(text)?.[1]??""}`.trim() : "";
  return /^\s*<task-notification>/.test(text) ? "" : text;
}
/**
 * 원문 조각에 사람이 멈춘 자국이 있나. 하네스는 멈췄다고 훅으로 알리지 않는다. at은 조각 안에서 그 줄의 자리, end면 그 뒤로 이어진 말이 없다.
 * asked는 멈춘 턴을 연 말이고 after는 멈춘 뒤에 이어진 말이다. 하네스가 스스로 연 턴이면 asked가 없다. last는 조각에 적힌 사람의 말 가운데 마지막
 * 것이다. cut은 도는 중에 함께 멈춘 도구 호출의 번호다.
 */
export interface StopMark { at:number; end:boolean; asked:string|null; after:string[]; last:string|null; cut:string[] }
export function stoppedIn(harness:string,part:Buffer):StopMark|null {
  let mark:StopMark|null=null, asked:string|null=null, last:string|null=null, cut:string[]=[];
  for (const [at,row] of rowsOf(part)) {
    if (harness==="claude") {
      if (row?.isSidechain!==true && row?.type==="system" && TURN_END.includes(row.subtype)) asked=null; // 턴이 끝났다
      if (row?.type!=="user" && row?.type!=="assistant" || row.isSidechain===true || row.isMeta===true) continue;
      const content=row.message?.content, said:string[]=typeof content==="string" ? [content] : Array.isArray(content) ? content.flatMap((x:any)=>x?.type==="text" && typeof x.text==="string" ? [x.text] : []) : [];
      if (row.type==="user" && Array.isArray(content)) for (const x of content) if (x?.type==="tool_result" && typeof x.tool_use_id==="string" && CUT.test(typeof x.content==="string" ? x.content : x.content?.[0]?.text ?? "")) cut.push(x.tool_use_id);
      if (row.type==="user" && said.some(t=>INTERRUPTED.test(t))) { mark={at,end:true,asked,after:[],last,cut}; asked=null; cut=[]; continue; }
      const picture=row.type==="user" && Array.isArray(content) && content.some((x:any)=>x?.type==="image" || x?.type==="document"); // 글 없이 보낸 것도 사람의 말이다
      if (mark && (row.type==="assistant" || picture || said.some(t=>t.trim() && !LOCAL_ONLY.test(t)))) mark.end=false;
      const text=row.type==="user" ? said.map(typed).filter(t=>t.trim()).join("\n") : "";
      if (text) { asked=last=text; cut=[]; mark?.after.push(text); }
    } else if (row?.type==="event_msg") {
      if (STOPPED.includes(row.payload?.type)) { mark={at,end:true,asked,after:[],last,cut:[]}; asked=null; }
      else if (row.payload?.type==="task_complete") asked=null;
      else if (mark && row.payload?.type==="task_started") mark.end=false;
      else if (row.payload?.type==="user_message" && typeof row.payload.message==="string") { asked=last=row.payload.message; mark?.after.push(row.payload.message); }
    }
  }
  return mark && {...mark,last};
}
/** 사람의 말과, 그림이나 문서를 붙였나. 도구의 결과는 사람의 말이 아니다. */
function wordsOf(content:unknown):[string,boolean] {
  const parts:any[]=typeof content==="string" ? [{type:"text",text:content}] : Array.isArray(content) ? content : [];
  return [parts.flatMap(x=>x?.type==="text" && typeof x.text==="string" ? [typed(x.text)] : []).filter(t=>t.trim()).join("\n"),
    parts.some(x=>x?.type==="image" || x?.type==="document")];
}
/** 원문에 적힌 사람의 말. 글은 빈칸을 고른 지문으로만 둔다. at은 그 줄이 시작하는 자리다. */
export interface Said { at:number; key:string; picture:boolean }
const keyOf=(text:string)=>sha256(text.replace(/\s+/g," ").trim()).slice(0,32);
const PICTURE=/\.(?:png|jpe?g|gif|webp|bmp|heic|pdf)\b/i;
/**
 * 하네스에 전했지만 원문에 아직 없는 말. 일하는 사이 보낸 말은 줄을 서 있다가 도구 사이에 읽힌다. 하네스는 받은 차례대로 읽으므로 원문에 있는 말보다
 * 앞서 보낸 것은 읽은 것이다. 그림을 붙인 말은 원문에 다르게 적히므로 차례로 짝짓는다. 짝을 잘못 지어 지시를 잃느니 한 번 더 전한다.
 */
export function unreadOf(given:readonly {id:number;text:string}[],said:readonly Said[]):number[] {
  let next=0;
  for (const x of said) {
    const hit=given.findIndex((g,i)=>i>=next && keyOf(g.text)===x.key);
    if (hit>=0) next=hit+1;
    else if (x.picture && next<given.length && PICTURE.test(given[next]!.text)) next++;
  }
  return given.slice(next).map(g=>g.id);
}
const REMEMBERED=200;
/**
 * 일하는 사이에 보내 하네스의 줄에 서 있다가 읽히지 못한 말. 하네스가 꺼지면 줄도 사라지고, 이어 연 AI는 그 말이 있었는지 모른다. 클로드만 원문에
 * 남긴다. 꺼낸 줄에는 글이 없을 수 있어 선 차례로 짝짓는데, 사람의 말이 작업 알림보다 먼저 나간다(클로드 2.1.303 실측). 하네스가 새로 떴으면 그 앞의
 * 것은 지난 줄이다. 작업 알림이나 다른 AI의 보고처럼 사람이 하지 않은 말은 뺀다. 사람의 말로 다시 전하면 AI가 지시로 읽는다.
 */
export function waitingIn(harness:string,part:Buffer):string[] {
  let line:string[]=[]; const later=(t:string)=>/^\s*<task-notification>/.test(t);
  if (harness==="claude") for (const [,row] of rowsOf(part)) {
    if (row?.type==="attachment" && /^SessionStart:(?:startup|resume)$/.test(row.attachment?.hookName)) line.length=0;
    if (row?.type!=="queue-operation") continue;
    if (row.operation==="enqueue") { line.push(typeof row.content==="string" ? row.content : ""); continue; }
    if (row.operation==="popAll") { line=line.filter(t=>INJECTED_RE.test(t)); continue; } // 사람이 서 있던 말을 모두 입력칸으로 도로 꺼냈다
    const i=typeof row.content==="string" ? line.indexOf(row.content) : Math.max(0,line.findIndex(t=>!later(t)));
    if (i>=0) line.splice(i,1);
  }
  return line.filter(t=>t.trim() && !INJECTED_RE.test(t));
}
/**
 * 마지막 말에 아직 답이 없으면 그 줄의 번호다. 답이 나왔거나 사람의 말이 아니면 빈 글이고, 알 수 있는 줄이 조각에 없으면 null이다. 줄을 서 있다가
 * 멈춘 턴에 이어서 도는 말은 세지 않는다. 멈추기를 누른 때에는 아직 시작하지 않은 말이다. before를 주면 그 뒤로 아무 줄도 적히지 않은 말만 센다.
 */
export function unansweredIn(harness:string,part:Buffer,before?:number):string|null {
  let word:string|null=null, next:string[]=[], wrote=NaN;
  if (harness==="claude") for (const [at,row] of rowsOf(part)) {
    const then=Date.parse(row?.timestamp); if (!(then<=wrote) && !isNaN(then)) wrote=then;
    if (row?.type!=="user" && row?.type!=="assistant" || row.isSidechain===true || row.isMeta===true || row.isCompactSummary===true) continue;
    const text=row.type==="user" ? wordsOf(row.message?.content)[0] : "", stop=INTERRUPTED.test(text);
    if (stop) next=waitingIn(harness,part.subarray(0,at)); else if (row.type==="assistant") next=[];
    word=text && !stop && !next.some(t=>text.includes(t)) ? String(row.uuid ?? "") : "";
  }
  return before===undefined || wrote<=before ? word : word && "";
}
/**
 * 원문이 끝나지 않은 턴에서 끊겼나. 알 수 있는 줄이 조각에 없으면 null이다. 글로 끝난 답은 턴의 끝으로 본다. 글 뒤에 도구 호출이 이어질 답이면
 * 하네스가 그 줄의 stop_reason에 적어 둔다. cancelled는 답이 나오기 전에 취소한 말의 번호다. 원문만 보면 방금 시작한 말과 같다.
 */
export function unfinishedIn(harness:string,part:Buffer,cancelled?:unknown):boolean|null {
  let open:boolean|null=null;
  for (const [,row] of rowsOf(part)) {
    if (harness!=="claude") {
      if (row?.type!=="event_msg") continue;
      if (row.payload?.type==="task_started") open=true;
      else if (row.payload?.type==="task_complete" || STOPPED.includes(row.payload?.type)) open=false;
      continue;
    }
    if (row?.isMeta===true && String(row.message?.content).startsWith(SWITCH_NOTE)) open=false; // AI를 바꿔 옮겨 온 대화다. 끊긴 일이 있어도 새 AI는 다음 말을 기다린다
    if (row?.isSidechain===true || row?.isMeta===true || row?.isCompactSummary===true) continue; // 하위 에이전트나 하네스가 적은 줄은 턴을 열지 않는다
    if (row?.type==="system" && TURN_END.includes(row.subtype)) open=false;
    if (row?.type!=="user" && row?.type!=="assistant") continue;
    const content=row.message?.content, items=typeof content==="string" ? [{type:"text",text:content}] : Array.isArray(content) ? content : [];
    for (const x of items) {
      if (x?.type!=="text") open=true; // 생각, 도구 호출과 그 결과, 그림이다. 뒤에 답이 온다.
      else if (typeof x.text==="string" && x.text.trim() && !LOCAL_ONLY.test(x.text)) open=row.type==="user" ? !INTERRUPTED.test(x.text) : row.message.stop_reason==="tool_use";
    }
    if (cancelled && row.uuid===cancelled) open=false;
  }
  return open;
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
  /** 부른 도구가 모두 끝났고 모델이 아직 다음 말을 쓰지 않았나. edge는 그런 자리 가운데 마지막이다. */
  private quiet=false;
  private edge=0;
  /** 결과가 적힌 도구. fresh는 edge보다 뒤에 적힌 것이다. */
  private covered:string[]=[];
  private fresh:string[]=[];
  private said:Said[]=[];
  constructor(private readonly harness:string,private readonly id:string) {}

  copy():TurnReader {
    const c=new TurnReader(this.harness,this.id);
    return Object.assign(c,this,{pending:new Set(this.pending),tools:this.tools.copy(),names:new Set(this.names),rest:[...this.rest],
      covered:[...this.covered],fresh:[...this.fresh],said:[...this.said]});
  }
  /** 아직 끝나지 않은 줄의 길이. */
  get open():number { return this.rest.reduce((n,b)=>n+b.length,0); }
  feed(part:Buffer):void {
    const base=this.bytes;
    this.bytes+=part.length;
    if (this.bad) return;
    try {
      let from=0;
      for (let stop=part.indexOf(10);stop>=0;stop=part.indexOf(10,from)) {
        const line=part.subarray(from,stop), at=base+from-this.open, whole=this.rest.length ? Buffer.concat([...this.rest,line]) : line;
        this.rest=[]; from=stop+1;
        this.line(utf8(whole),at);
        if (!this.quiet) continue;
        this.edge=base+from;
        if (this.fresh.length) { this.covered=[...this.covered,...this.fresh].slice(-REMEMBERED); this.fresh=[]; }
      }
      if (from<part.length) this.rest.push(Buffer.from(part.subarray(from)));
    } catch { this.bad=true; this.rest=[]; }
  }
  /**
   * 답을 하던 도중에 저장할 수 있는 마지막 자리. calls는 방금 끝난 도구다. 그 결과가 아직 적히지 않았으면 null이고, 함께 부른 다른 도구가 남아 있으면 0이다.
   * 그 뒤에 적힌 것은 모델이 쓰는 중인 말이나 막 부른 도구다.
   */
  pause(calls:readonly string[]):number|null {
    if (this.bad) return null;
    return calls.every(c=>this.covered.includes(c)) ? this.edge : calls.every(c=>this.covered.includes(c) || this.fresh.includes(c)) ? 0 : null;
  }
  saidSince(at:number):Said[] { return this.said.filter(x=>x.at>=at); }
  /**
   * 여기까지가 끝난 턴이면 도구의 지문을 준다. 아니면 던진다. sideFiles가 null이면 이미 확인한 원문을 다시 보는 것이라 곁 파일의 유무는 묻지 않는다.
   * halfway면 답을 하던 도중이라도 도구가 모두 끝난 자리는 받는다. 답의 halfway는 정말 도중이었다는 뜻이다.
   */
  end(sideFiles:ReadonlySet<string>|null=new Set(),halfway=false):{tools:string;halfway:boolean} {
    valid(!this.bad && this.bytes>0 && !this.rest.length && (this.harness==="claude" || this.harness==="codex"));
    if (sideFiles) for (const name of this.names) valid(sideFiles.has("tool-results/"+name));
    const settled=this.settled && this.turn===null;
    valid(this.identified && this.asked && !this.pending.size && (settled || halfway && this.quiet));
    return {tools:this.tools.copy().digest("hex"),halfway:!settled};
  }

  private begin(item:{type:string},key:unknown) {
    valid(typeof key==="string" && key.length>0);
    this.pending.add(key); this.settled=this.quiet=false;
    this.tools.update(JSON.stringify(item)+"\n");
  }
  private done(item:object,key:unknown) {
    valid(typeof key==="string");
    this.pending.delete(key); this.settled=false; this.quiet=!this.pending.size;
    this.fresh=[...this.fresh,key].slice(-REMEMBERED);
    this.tools.update(JSON.stringify(item)+"\n");
  }
  private hear(at:number,text:string,picture:boolean) {
    if (text.trim() || picture) this.said=[...this.said,{at,key:keyOf(text),picture}].slice(-REMEMBERED);
  }
  private line(line:string,at:number) {
    if (!line.trim()) return;
    const row=JSON.parse(line);
    valid(typeof row?.type==="string" &&
      !Object.keys(row).some(k=>/^(?:auth(?:orization)?|credentials|access_token|refresh_token|api_key)$/i.test(k)));
    if (this.harness==="claude") {
      const queued=row.type==="attachment" && row.isSidechain!==true && row.attachment?.type==="queued_command" ? row.attachment : null; // 줄을 서 있다가 도구 사이에 읽은 말
      if (queued && (queued.commandMode ?? "prompt")==="prompt" && queued.isMeta!==true) this.hear(at,...wordsOf(queued.prompt));
      if (row.type!=="user" && row.type!=="assistant") return;
      valid(row.sessionId===this.id);
      this.identified=true;
      // 하위 에이전트의 줄은 본 대화의 턴을 바꾸지 않는다.
      if (row.isSidechain===true) return;
      const content=row.message?.content;
      valid(typeof content==="string" || Array.isArray(content));
      const items=typeof content==="string" ? [{type:"text",text:content}] : content;
      if (row.type==="user" && row.isMeta!==true) this.hear(at,...wordsOf(content));
      this.quiet=false;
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
            this.asked=this.quiet=true; this.pending.clear();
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
      if (item?.type==="task_started") { this.turn=String(item.turn_id??""); this.asked=this.quiet=true; this.settled=false; this.pending.clear(); }
      else if (item?.type==="user_message") { this.asked=true; this.hear(at,typeof item.message==="string" ? item.message : "",[item.images,item.local_images].some(x=>Array.isArray(x) && x.length>0)); }
      else if (/^(?:agent|item)_/.test(String(item?.type))) this.quiet=false; // 모델이 다음 말을 쓰기 시작했다
      else if (item?.type==="task_complete" || STOPPED.includes(item?.type)) {
        if (item.type==="task_complete" && item.turn_id!==undefined && this.turn!==null) valid(String(item.turn_id)===this.turn);
        this.turn=null; this.settled=this.quiet=true; this.pending.clear();
      }
    } else if (row.type==="response_item" && typeof item?.type==="string") {
      if (item.type==="message" && item.role==="user") this.asked=true;
      else if (/_call$/.test(item.type) && item.call_id) this.begin(item,item.call_id);
      else if (/_call_output$/.test(item.type)) this.done(item,item.call_id);
      else this.quiet=false;
    }
  }
}
