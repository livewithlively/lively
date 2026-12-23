// #6704. 등록 에이전트의 실행(r…)이 지금 어디에서 도나. 이동 장부는 실행의 시도를 알고, 구간과 작업(job-…)은 그 시도로 띄운 프로세스다. 둘을 잇는다.
// 옮긴 적이 없는 실행의 시도는 그 작업의 세션 번호다. 옮긴 뒤에는 장부가 준 번호이고, 이어지는 구간들이 같은 번호를 쓴다.
import { itemsPool, one, type Db } from "../db/client.js";
import type { Placement } from "./executor.js";
import { agentOfFolder } from "../agent-jobs/plan.js";
import { leaseOf } from "./execution-lease.js";
import { LEASE_GRACE_MS } from "./lease-terms.js";
import { currentWorkspaceId } from "./ports.js";
import type { SegmentRow } from "./store.js";
import { versionOf } from "./transfer-artifacts.js";
import { lastTransfer, moveNote } from "./turn-transfer-store.js";
import type { Attempt, Location, Transfer } from "./turn-transfer.js";

export const nodeOf=(p:Location)=>p.kind==="node" ? p.id : null;
export const placeOf=(node:string|null):Location=>node ? {kind:"node",id:node} : {kind:"central"};
export const RUN_REF=/^r[1-9][0-9]{0,14}$/, JOB_REF=/^job-[1-9][0-9]{0,15}-[0-9a-f]{8}$/;

/** 그 시도로 띄운 작업 하나. */
export interface RunJob {
  run:string; segment:number; /** 구간이 아직 열려 있나 */ open:boolean;
  job:number; session:string; /** 판이 뜬 적이 있나 */ booted:boolean; /** 작업의 행이 끝났나 */ ended:boolean;
  harness:string; node:string|null; cwd:string; tools:"computer"|"mcp"; attempt:string; moved:Placement|null;
}
/** 실행과, 판이 뜬 적이 있는 마지막 작업. */
export interface RunSeat extends RunJob {
  id:number; conversation:number; agent:string|null; /** 작업 폴더를 함께 쓰는 범위(정책의 home) */ home:string|null; member:string; account:Record<string,any>; audience:unknown;
  /** 끝나지 않았고 멈추라는 말도 없다. */
  live:boolean; waiting:boolean;
}
const JOB=`'r'||s.run_id AS run,s.id AS segment,s.state<>'ended' AS open,to_jsonb(s)->'moved' AS moved,j.id AS job,j.session_id AS session,j.started_at IS NOT NULL AS booted,
  j.ended_at IS NOT NULL AS ended,j.harness,j.node_id AS node,j.cwd,CASE WHEN j.mcp_only THEN 'mcp' ELSE 'computer' END AS tools`;
const jobOf=(r:Record<string,any>):RunJob=>({run:r.run,segment:Number(r.segment),open:r.open,job:Number(r.job),session:String(r.session??""),booted:r.booted,ended:r.ended,harness:r.harness,
  node:r.node||null,cwd:r.cwd,tools:r.tools,attempt:r.moved?.attempt ?? String(r.session??""),moved:r.moved ?? null});

/** ref는 실행의 번호(r12)나 그 실행이 지금 도는 작업의 세션(job-…)이다. */
export async function runSeat(ref:string,db:Db=itemsPool):Promise<RunSeat|null> {
  const run=RUN_REF.test(ref) ? Number(ref.slice(1)) : JOB_REF.test(ref) ?
    Number((await one(db,"SELECT s.run_id FROM org_agent_job j JOIN org_agent_run_segment s ON s.id=j.run_segment WHERE j.session_id=$1",[ref]))?.run_id) : NaN;
  if (!Number.isSafeInteger(run)) return null;
  const r=await one(db,`SELECT ${JOB},r.id,r.conversation_id,r.agent->>'key' AS agent,r.agent->>'home' AS home,r.identity->>'memberId' AS member,r.account,r.audience,r.state='waiting' AS waiting,
      r.ended_at IS NULL AND r.cancel_requested_at IS NULL AS live
    FROM org_agent_run r JOIN org_agent_run_segment s ON s.run_id=r.id JOIN org_agent_job j ON j.run_segment=s.id
    WHERE r.id=$1 AND j.started_at IS NOT NULL AND r.account IS NOT NULL ORDER BY s.n DESC LIMIT 1`,[run]);
  if (!r || (JOB_REF.test(ref) && r.session!==ref)) return null;
  return {...jobOf(r),id:run,conversation:Number(r.conversation_id),agent:r.agent??null,home:r.home??null,member:String(r.member??""),account:r.account,audience:r.audience,live:r.live,waiting:r.waiting};
}
/** 그 시도로 띄운 마지막 작업. 구간만 있고 작업이 아직 없으면 job이 0이다. */
export async function jobOfAttempt(run:string,attempt:string,db:Db=itemsPool):Promise<RunJob|null> {
  if (!RUN_REF.test(run)) return null;
  const r=await one(db,`SELECT ${JOB} FROM org_agent_run_segment s LEFT JOIN org_agent_job j ON j.run_segment=s.id
    WHERE s.run_id=$1 AND (to_jsonb(s)->'moved'->>'attempt'=$2 OR j.session_id=$2) ORDER BY s.n DESC LIMIT 1`,[Number(run.slice(1)),attempt]);
  return r ? {...jobOf(r),job:Number(r.job??0)} : null;
}

/**
 * 고객 컴퓨터의 격리 실행에서 도는 실행인가(#6707). 그 안의 작업 컨테이너가 연결이 끊겼을 때 제때 멈추는지 실물로 확인하지 않았다.
 * 확인할 때까지 옮기지도, 중앙이 이어받지도 않는다. 같은 일을 두 자리에서 하는 것보다 돌아올 때까지 기다리는 편이 낫다.
 */
export const inGuest=(s:Pick<RunJob,"node">)=>!!s.node && /^guest-[0-9a-f]{16}$/.test(s.node);

const over=(m:Transfer|null)=>!m || m.stage==="running" || m.stage==="aborted";
export async function runAttempt(ref:string):Promise<Attempt|null> {
  const s=await runSeat(ref);
  if (!s?.live || !s.session) return null;
  // 답을 기다리는 동안 자리만 옮겼으면 그 자리에서 뜬 작업이 아직 없다. 그때도 지금의 시도와 자리는 장부가 안다.
  const m=await lastTransfer(s.run), at=m?.stage==="running" ? m.to : m && !over(m) ? m.from : {attempt:s.attempt,place:placeOf(s.node)};
  return {workspace:currentWorkspaceId(),conversation:"c"+s.conversation,run:s.run,attempt:at.attempt,place:at.place,
    identity:s.member,account:versionOf(s.account),audience:versionOf(s.audience),harness:s.harness};
}

/**
 * 다음 구간을 띄울 자리. 옮기는 사이면 "hold"이고 옮기는 쪽이 띄운다. 옮긴 실행은 옮긴 자리에서 이어진다. 같은 대화의 다음 실행도 사람이 고른 자리면 거기서 하되,
 * 개인 컴퓨터는 그 주인이 맡긴 일만 따라간다. 남이 맡긴 일의 셸이 거기서 돌지 않게 한다. 끊겨서 간 중앙은 그 실행만의 자리다. 정해 둔 업무는 늘 정해 둔 컴퓨터를 찾는다.
 */
export async function nextPlace(db:Db,run:{id:number;conversation_id:number;requester_member:string|null;work:unknown}):Promise<Placement|"hold"|null> {
  const m=await lastTransfer("r"+run.id,db);
  if (m?.stage==="running") return {node:nodeOf(m.to.place),attempt:m.to.attempt};
  // 옮기기로만 한 실행(답을 기다리던 중에 골랐다)은 지금 자리에서 한 번 더 돌고 떠난다. 장부가 아는 시도로 띄워야 떠날 수 있다.
  if (m?.stage==="reserved" && !m.lost) return {node:nodeOf(m.from.place),attempt:m.from.attempt};
  if (!over(m)) return "hold";
  // 이 대화가 마지막으로 돈 자리. 에이전트에 정해 둔 자리에서 돌았으면 적어 둔 것이 없다.
  const last=await one(db,`SELECT s.run_id AS run,to_jsonb(s)->'moved' AS moved,n.shared OR n.owner_member=$2 AS open FROM org_agent_run r JOIN org_agent_run_segment s ON s.run_id=r.id
    LEFT JOIN org_node n ON n.id=to_jsonb(s)->'moved'->>'node' WHERE r.conversation_id=$1 AND s.exec_ref IS NOT NULL ORDER BY s.id DESC LIMIT 1`,[run.conversation_id,run.requester_member]);
  const at=last?.moved as Placement|null;
  if (!at) return null;
  if (Number(last!.run)===run.id) return {node:at.node,...(at.lost ? {lost:true as const} : {})};
  if (run.work || at.lost || (at.node && last!.open!==true)) return null;
  const by=await lastTransfer("r"+last!.run,db);
  return by?.stage==="running" && by.lost && !by.request.chosen ? null : {node:at.node};
}

/** 옮겨 온 판이 파일을 다 받고 일을 시작했나(run-saves의 ready). 그 전에는 도착한 것이 아니다. */
export const arrived=async(m:Transfer,job:number)=>(await moveNote(m.id))?.ready===job;
/** 이 구간은 옮기는 쪽이 닫나. 떠나는 구간은 실행권을 거둔 다음부터, 새 자리에 띄운 구간은 도착이 확정되기 전까지다. */
export async function leaving(seg:Pick<SegmentRow,"run_id"|"moved"|"exec_ref">):Promise<boolean> {
  const m=await lastTransfer("r"+seg.run_id);
  if (over(m)) return false;
  const attempt=seg.moved?.attempt ?? (seg.exec_ref ? await one(itemsPool,"SELECT session_id FROM org_agent_job WHERE id=$1",[Number(seg.exec_ref)]) : null)?.session_id;
  return attempt!==m!.from.attempt || m!.stage!=="reserved" || !!m!.lost;
}

/** 이 작업의 토큰을 구워도 되나. 옮긴 적이 있는 실행이면 지금 그 시도로 띄운 작업에만 준다. 늦게 깨어난 옛 판이 새 토큰을 받지 못한다. */
export async function mayRun(run:string,session:string):Promise<boolean> {
  const m=await lastTransfer(run);
  if (!m) return true;
  const j=(await one(itemsPool,`SELECT ${JOB} FROM org_agent_job j JOIN org_agent_run_segment s ON s.id=j.run_segment WHERE j.session_id=$1 AND 'r'||s.run_id=$2`,[session,run]));
  const want=m.stage==="running" || (m.stage==="starting" && !m.stopping) ? m.to.attempt : m.stage==="reserved" ? m.from.attempt : null;
  return !!j && jobOf(j).attempt===want;
}
/** 돌던 작업이 끝났다. 임대도 여기서 끝낸다. 답을 기다리는 사이 그 컴퓨터가 꺼지면, 답이 왔을 때 중앙이 곧바로 이을 수 있다. 그때까지 정비는 이 임대를 보지 않는다. */
export const restLease=(run:string,attempt:string)=>itemsPool.query(`UPDATE org_execution_lease SET lease_until=clock_timestamp()-make_interval(secs=>$3::double precision/1000),state=state||'{"waiting":"idle"}'::jsonb
  WHERE run_ref=$1 AND attempt=$2 AND revoked_at IS NULL`,[run,attempt,LEASE_GRACE_MS+1_000]).then(()=>undefined);
/** 이 실행에 남은 앞 시도의 임대. 그 작업이 끝난 것을 확인한 다음에만 부른다. */
export const clearLease=async(run:string,attempt:string):Promise<void>=>{
  const l=await leaseOf(run);
  if (l && !l.revoked && l.attempt!==attempt) await itemsPool.query("DELETE FROM org_execution_lease WHERE run_ref=$1 AND attempt=$2 AND revoked_at IS NULL",[run,l.attempt]);
};
/** 이 실행이 쓰는 작업 폴더의 이름. 자리마다 경로가 달라도 이름은 같다. named가 아니면 구간마다 새로 만드는 빈 폴더라 늘 다시 받는다. */
export function folderOf(s:RunSeat):{name:string;named:boolean} {
  const f=agentOfFolder(s.cwd), own=s.agent && s.home && s.home!=="fresh";
  return {named:!!f,name:f ? `agents/${f.agentKey}${f.conversation ? "@"+f.conversation : ""}` : own ? `agents/${s.agent}${s.home==="conversation" ? "@c"+s.conversation : ""}` : "agents/"+s.run};
}
