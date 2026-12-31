// 끝난 요청이 실제로 쓴 모델과 토큰. 하네스가 남긴 대화 원문에서 그 요청의 줄만 세고, 확인되지 않는 값은 비운다.
// 지정한 모델(configuredModel)과 따로 적는다. 원문의 글은 읽어도 남기지 않는다.
// 셈법은 위탁의 사용량(node/run-metrics)과 같다. 입력은 캐시를 뺀 것이고, 하위 에이전트가 쓴 것은 들지 않는다.
import { createHash } from "node:crypto";
import { dataStores } from "../db/data-stores.js";
import { itemsPool } from "../db/client.js";
import { logger } from "../log.js";
import { alignedSource, SCAN_WINDOW_BYTES } from "../sessions/outbox-echo-scan.js";
import { appliedModelUse, openTalk, type WrittenTalk } from "../terminal/model-use-observer.js";
import { printOf } from "./dispatched-turn.js";
import { measurementFields, runnerMeasurements } from "./execution-evidence.js";
import { eventKey } from "./session-ledger.js";

/** 원문 한 줄에서 셈에 쓰는 것. 말은 예약 번호와 지문으로만 둔다. */
interface Fact { at:number; turn?:string; opens?:boolean; said?:string; schedule?:string; model?:string; message?:string; total?:boolean; forked?:boolean; input?:number; output?:number }
/** 요청 하나. ref는 저장한 요청 번호, told는 서버가 넣은 글의 지문, at은 받은 때다. 서버가 보낸 글이면 보낸 때다. */
export interface Asked { ref:string|null; told:string|null; at:number }
/** 셀 구간. first는 요청을 받은 구간이라는 뜻이다. since는 구간이 시작한 때, until은 다음 구간으로 옮긴 때이고 마지막 구간에는 없다. others는 그때부터 이 대화에서 받은 다른 요청이다. */
export interface CountedTurn extends Asked { harness:string; first:boolean; since:number; until?:number|null; others:Asked[]; keyOf(token:string):string; talk:string }

const SCHEDULE=/^\s*\[예약 요청 (schedule\.[a-f0-9-]{36})\](?:\s|$)/;
/** 사람의 말은 번호가 없어 받은 때로 찾는다. 하네스가 적은 때와 이만큼까지 어긋나도 같은 말로 본다. */
const APART_MS=30_000;
const amount=(...all:unknown[])=>all.every(v=>Number.isSafeInteger(v) && (v as number)>=0) ? all as number[] : null;
const lastAt=(facts:Fact[],ok:(f:Fact)=>unknown):number=>{ for (let i=facts.length-1;i>=0;i--) if (ok(facts[i])) return i; return -1; };
const last=(facts:Fact[],ok:(f:Fact)=>unknown):Fact|undefined=>facts[lastAt(facts,ok)];
const wordsOf=(content:unknown):string|null=>typeof content==="string" ? content
  : !Array.isArray(content) || content.some(x=>x?.type==="tool_result") ? null
  : content.map(x=>typeof x?.text==="string" ? x.text : "").join("\n");

export function factsOf(lines:string,harness:string):Fact[] {
  const out:Fact[]=[];
  for (const line of lines.split("\n")) {
    let row:any;
    try { row=JSON.parse(line); } catch { continue; }
    const at=Date.parse(row?.timestamp), body=harness==="codex" ? row?.payload : row?.message;
    if (!Number.isFinite(at) || !body || typeof body!=="object" || row.isSidechain) continue;
    // /model 명령의 결과는 고른 것이지 쓴 것이 아니다. 클로드는 답한 줄, 코덱스는 턴을 시작하며 적은 설정만 본다.
    const model=row.type==="assistant" || row.type==="turn_context" ? appliedModelUse(line,harness,0).model : undefined;
    if (harness==="codex") {
      if (row.type==="session_meta") out.push({at,forked:!!body.forked_from_id});
      else if (typeof body.turn_id==="string" && (row.type==="turn_context" || body.type==="task_started")) out.push({at,turn:body.turn_id,opens:body.type==="task_started",model});
      else if (body.type==="token_count" && body.info?.total_token_usage) {
        const u=body.info.total_token_usage, n=amount(u.input_tokens,u.cached_input_tokens ?? 0,u.cache_write_input_tokens ?? 0,u.output_tokens);
        out.push({at,total:true,...(n ? {input:n[0]-n[1]-n[2],output:n[3]} : {})});
      } else if (body.type==="user_message" || (body.type==="message" && body.role==="user")) {
        const schedule=SCHEDULE.exec(wordsOf(body.message ?? body.content) ?? "")?.[1];
        if (schedule) out.push({at,schedule});
      }
    } else if (row.type==="assistant" && typeof body.id==="string" && model) {
      // 답이 끝나기 전에 적은 줄의 출력은 도중 값이다.
      out.push({at,model,message:body.id,input:amount(body.usage?.input_tokens)?.[0],output:body.stop_reason ? amount(body.usage?.output_tokens)?.[0] : undefined});
    } else if (row.type==="user" && !row.isMeta && !row.isCompactSummary) {
      const text=wordsOf(body.content);
      if (text!==null) out.push({at,said:printOf(text),schedule:SCHEDULE.exec(text)?.[1]});
    }
  }
  return out;
}

/** 클로드에서 그 요청을 연 줄. 번호나 지문이 있으면 그것으로만 찾는다. */
function askedAt(facts:Fact[],asked:Asked,keyOf:CountedTurn["keyOf"]):number {
  if (asked.told) return lastAt(facts,f=>f.said===asked.told);
  if (asked.ref) return lastAt(facts,f=>f.schedule && keyOf(f.schedule)===asked.ref);
  let found=-1, best=APART_MS+1;
  facts.forEach((f,i)=>{ const apart=Math.abs(f.at-asked.at); if (f.said && apart<best) { found=i; best=apart; } });
  return found;
}
/** 훅이 보내는 코덱스의 턴 번호와 같은 값이다(kit/hooks/work-flag turnRef). */
const codexTurn=(talk:string,turn:string)=>createHash("sha256").update(JSON.stringify(["codex",talk,turn])).digest("hex");

/** 읽은 줄에서 이 구간의 값을 센다. 앞을 더 읽어야 하면 done이 거짓이다. whole은 원문을 처음까지 읽었다는 뜻이다. */
export function countTurn(facts:Fact[],q:CountedTurn,whole:boolean):{done:boolean;use:ReturnType<typeof runnerMeasurements>} {
  const codex=q.harness==="codex", refOf=(f?:Fact)=>f?.turn ? q.keyOf(codexTurn(q.talk,f.turn)) : undefined;
  // 옮긴 대화의 원문에는 앞 구간의 줄도 그대로 있다. 구간은 옮긴 때를 기준으로 나눈다.
  const since=(ms:number)=>{ const i=facts.findIndex(f=>f.at>=ms); return i<0 ? facts.length : i; };
  const end=q.until ? since(q.until) : facts.length;
  let from=-1, to=end;
  if (q.first && codex) {
    from=facts.findIndex(f=>q.ref && refOf(f)===q.ref);
    if (from<0) {
      // 예약문이 연 턴이다. 다른 요청이 연 턴에 끼어든 예약문이면 그 턴은 먼저 받은 요청의 것이다.
      const at=facts.findIndex(f=>f.schedule && q.keyOf(f.schedule)===q.ref), turn=last(facts.slice(0,Math.max(0,at)),f=>f.turn);
      if (turn && !q.others.some(o=>o.ref===refOf(turn))) from=facts.findIndex(f=>f.turn===turn.turn);
    }
    const next=facts.findIndex((f,i)=>from>=0 && i>from && f.turn && f.turn!==facts[from].turn);
    if (next>=0) to=Math.min(to,next);
  } else if (q.first) {
    const line=askedAt(facts,q,q.keyOf), theirs=q.others.map(o=>({o,line:askedAt(facts,o,q.keyOf)}));
    const apart=(o:Asked)=>o.told || o.ref ? 0 : Math.abs(facts[line].at-o.at);
    // 시각으로 찾은 줄은 아직 읽지 않은 앞쪽에 더 가까운 줄이 있을 수 없어야 한다. 그 줄에 더 가깝거나 같은 글을 나중에 받은 요청이 있으면 그 요청의 것이다.
    const mine=line>=0 && (whole || q.told || q.ref || q.at-facts[0].at>=apart(q))
      && !theirs.some(t=>t.line===line && (apart(t.o)-apart(q) || q.at-t.o.at)<0);
    if (mine) { from=line; to=Math.min(to,...theirs.map(t=>t.line).filter(n=>n>line)); }
  } else if (whole || facts[0]?.at<q.since) {
    // 옮겨 온 구간이다. 옮긴 때부터 다음 요청을 받기 전까지가 이 구간의 것이다.
    from=since(q.since);
    const theirs=q.others.map(o=>codex ? facts.findIndex((f,i)=>i>=from && !!o.ref && (refOf(f)===o.ref || (f.schedule && q.keyOf(f.schedule)===o.ref))) : askedAt(facts,o,q.keyOf));
    to=Math.max(from,Math.min(to,...theirs.filter(n=>n>=from)));
  }
  if (from<0) {
    // 시작을 찾지 못했다. 토큰은 비우고, 뒤에 받은 요청이 없으면 이 구간에서 마지막으로 돈 모델만 적는다.
    const model=q.others.some(o=>o.at>q.at && (!q.until || o.at<q.until)) ? undefined : last(facts.slice(0,end),f=>f.model && f.at>=q.since)?.model;
    return {done:whole || (q.first && facts.length>0 && facts[0].at<q.since-APART_MS),use:runnerMeasurements({model})};
  }
  const own=facts.slice(from,to), model=last(own,f=>f.model)?.model;
  if (codex) {
    // 대화를 시작한 때부터 쌓인 값이다. 이 턴을 받기 전의 값을 뺀다. 첫 턴이면 0부터고, 갈라져 나온 대화는 0이라고 볼 수 없다.
    // 턴 도중에도 설정 줄을 다시 적으므로, 읽은 곳이 그 턴의 시작인지부터 본다.
    const before=facts.slice(0,from), final=last(own,f=>f.total), opened=facts[from]?.opens || whole || before.some(f=>f.turn);
    const start=!opened ? undefined : last(before,f=>f.total) ?? (whole && !before.some(f=>f.turn || f.forked) ? {input:0,output:0} : undefined);
    const used=start && final ? amount(final.input!-start.input!,final.output!-start.output!) : null;
    return {done:!!start || !final || whole,use:runnerMeasurements({model,usage:used ? {input_tokens:used[0],output_tokens:used[1]} : null})};
  }
  // 한 답이 여러 줄로 나뉜다. 답마다 마지막 줄을 한 번만 더한다.
  const answers=[...new Map(own.filter(f=>f.message).map(f=>[f.message,f])).values()];
  const sum=(k:"input"|"output")=>answers.length && answers.every(f=>f[k]!==undefined) ? answers.reduce((n,f)=>n+f[k]!,0) : undefined;
  return {done:true,use:runnerMeasurements({model,usage:{input_tokens:sum("input"),output_tokens:sum("output")}})};
}

/** 원문의 끝에서 그 요청을 받은 줄까지만 거슬러 읽는다. 상한만큼 읽어도 못 찾은 긴 요청은 토큰을 비운다. */
const TAIL_BYTES=256*1024, READ_BYTES=16*1024*1024;
export async function readTurn(talk:WrittenTalk,q:CountedTurn):Promise<ReturnType<typeof runnerMeasurements>> {
  const source=alignedSource(talk.key,talk.size,talk.read,text=>factsOf(text,q.harness));
  let facts:Fact[]=[], read=0;
  for (let end=talk.size,step=TAIL_BYTES;;step=SCAN_WINDOW_BYTES) {
    const start=Math.max(0,end-step), win=await source.window(start,end);
    facts=[...win.lines as Fact[],...facts]; read+=win.bytes;
    const {done,use}=countTurn(facts,q,start===0);
    if (done || read>=READ_BYTES) return use;
    end=win.from<end ? win.from : start; // 긴 한 줄 안이면 그 앞으로 물러난다. 다음 창이 그 줄의 끝까지 읽는다.
  }
}

/** 끝난 구간마다 쓴 모델과 토큰을 적는다. 마지막 구간의 원문을 읽었으면 true다. again은 이미 센 값을 두고 빈 것만 채운다. */
export async function measureTurn(run:string,again=false):Promise<boolean> {
  const parts=(await itemsPool.query(`SELECT r.session_id AS root,r.request_ref AS ref,r.settings->>'told' AS told,r.ended_at IS NOT NULL AS over,s.*,extract(epoch FROM r.started_at)::float8*1000 AS at
    FROM session_run r JOIN LATERAL (SELECT id AS segment,n,session_id AS seat,harness,node_id,ended_at,COALESCE(applied_settings,'{}'::jsonb) ? 'tokensOut' AS known,extract(epoch FROM started_at)::float8*1000 AS since,
        extract(epoch FROM lead(started_at) OVER (ORDER BY n))::float8*1000 AS until
      FROM session_run_segment WHERE run_id=r.id) s ON s.ended_at IS NOT NULL AND s.harness IN ('claude','codex')
    WHERE r.id=$1 ORDER BY s.n`,[run])).rows;
  if (!parts.length) return true;
  const { memberNode }=await import("../node/registry.js");
  const opened=new Map<string,Promise<WrittenTalk|null>>();
  const open=(p:{seat:string;node_id:string|null})=>{
    const node=memberNode(p.node_id), key=JSON.stringify([p.seat,node]);
    // 떠나 온 컴퓨터는 꺼져 있을 수 있다. 열지 못한 자리는 없는 것으로 보고 옮긴 자리의 원문에서 센다.
    if (!opened.has(key)) opened.set(key,openTalk(p.seat,node).catch(e=>(failed(run,e),null)));
    return opened.get(key)!;
  };
  // 원문의 길이를 정한 다음에 다른 요청을 본다. 그 안에 답이 적힌 요청은 모두 접수돼 있다.
  const talks:(WrittenTalk|null)[]=[];
  for (const p of parts) talks.push(await open(p));
  const others=(await itemsPool.query(`SELECT request_ref AS ref,settings->>'told' AS told,extract(epoch FROM started_at)::float8*1000 AS at FROM session_run
    WHERE session_id=$1 AND id<>$2 AND (ended_at IS NULL OR ended_at>=(SELECT started_at FROM session_run WHERE id=$2))
      AND COALESCE(settings->>'delivery','received')='received' ORDER BY id LIMIT 50`,[parts[0].root,run])).rows as Asked[];
  let read=false;
  for (const [i,turn] of parts.entries()) {
    // 옮긴 자리의 원문에도 앞 구간의 줄이 그대로 있다. 제자리의 원문부터 차례로 읽어 본다.
    let use:ReturnType<typeof runnerMeasurements>|undefined;
    for (const [k,talk] of talks.entries())
      if (!use && talk && k>=i && parts[k].harness===turn.harness)
        use=await readTurn(talk,{...turn,first:Number(turn.n)===1,others,talk:talk.key,keyOf:(token:string)=>eventKey(turn.root,token)}).catch(e=>(failed(run,e),undefined));
    read=!!use;
    if (!use) continue;
    // 늦게 온 끝 보고로 다시 세는 마지막 구간에는 앞서 센 값을 남기지 않는다. 그 밖에는 이미 센 값을 다시 읽지 못했다고 지우지 않는다.
    if ((again || i<parts.length-1) && use.tokensOut===undefined && (turn.known || !use.reportedModel)) continue;
    await dataStores.agents(itemsPool).query(`UPDATE session_run_segment SET applied_settings=(COALESCE(applied_settings,'{}'::jsonb)-$3::text[])||$2::jsonb
      WHERE id=$1 AND ended_at IS NOT NULL AND ($2::jsonb<>'{}' OR applied_settings ?| $3::text[])`,[turn.segment,JSON.stringify(use),Object.keys(measurementFields)]);
  }
  if (read && parts[0].over) await counted(run);
  return read;
}
/** 다 센 요청이다. 다시 끝나면 finish가 지운다. */
const counted=(run:string)=>dataStores.agents(itemsPool).query("UPDATE session_run SET settings=COALESCE(settings,'{}'::jsonb)||'{\"counted\":true}' WHERE id=$1 AND ended_at IS NOT NULL",[run]);

const failed=(run:string,e:unknown)=>logger.warn({run,code:(e as {code?:string})?.code},"끝난 요청이 쓴 모델과 토큰을 확인하지 못했습니다.");
/** 하네스는 끝났다고 알린 뒤에도 마지막 줄을 적으므로 잠시 뒤에 한 번 센다. 세지 못해도 요청의 끝은 그대로다. */
const SETTLE_MS=1_500;
export function measureLater(run:string):void {
  setTimeout(()=>void measureTurn(run).catch(e=>failed(run,e)),SETTLE_MS).unref();
}

/** 끝난 직후 서버가 다시 뜨거나 원문을 읽지 못하면 세지 못한 채 남는다. 정비가 최근에 끝난 것만 한 번 더 센다. */
export async function countMissed():Promise<void> {
  const {rows}=await itemsPool.query(`SELECT r.id::text AS id FROM session_run r
    WHERE r.ended_at>clock_timestamp()-interval '10 minutes' AND r.ended_at<clock_timestamp()-interval '30 seconds'
      AND NOT COALESCE(r.settings,'{}'::jsonb) ? 'counted' AND COALESCE(r.settings->>'closed','') NOT IN ('no_receipt','unsent','silent')
      AND EXISTS(SELECT 1 FROM session_run_segment s WHERE s.run_id=r.id AND s.harness IN ('claude','codex')) ORDER BY r.ended_at LIMIT 20`);
  for (const {id} of rows) {
    await measureTurn(id,true).catch(e=>failed(id,e));
    await counted(id);
  }
}
