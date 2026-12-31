// 예약기의 ok는 실행 접수다. 실행을 볼 수 있는 사람이 마지막 상태를 보도록 두 결과를 구분한다.
import { inId } from "../agent-runtime/plan.js";
import { conversationState } from "../agent-runtime/runs.js";
import type { LivelyUser } from "../context.js";
import type { CapabilityCtx } from "./types.js";
import { isAdmin } from "./principal.js";
import { capAllowed } from "./cap-permission.js";

type Schedule = Record<string,unknown> & { id:string; action:string };
function routine(job: Schedule) {
  if (job.action!=="agent_routine" || job.last_status!=="ok") return null;
  const summary=job.last_summary as {run?:unknown}|null;
  const params=job.params as {agent_key?:unknown;routine?:unknown}|null;
  if (typeof summary?.run!=="string" || !summary.run.startsWith("conversation:") ||
      typeof params?.agent_key!=="string" || typeof params.routine!=="string" ||
      job.id!==`agent:${params.agent_key}:${params.routine}`) return null;
  const id=inId("r",summary.run.slice("conversation:".length));
  return id ? {id,ref:summary.run,agent:params.agent_key,routine:params.routine} : null;
}

async function viewer(user: LivelyUser, ctx?: CapabilityCtx) {
  if (!user?.userId || user.appId || user.appServer) return null;
  const surface=ctx?.source==="mcp" ? "mcp" : "rest";
  const {requireMcpTool,requireAppTool}=await import("../apps/principal.js");
  const as=await (surface==="mcp" ? requireMcpTool : requireAppTool)(user,"run_list",
    {args:{source:"conversation",all:true},writes:false});
  const {runsCapabilities}=await import("./runs.js");
  const list=runsCapabilities.find(c=>c.name==="run_list");
  if (!list || !as.userId || as.appId || !capAllowed(as,list)) return null;
  if (user.sessionCredential || surface==="mcp") {
    const {currentTools}=await import("../mcp/current-tools.js");
    if (!(await currentTools(user,surface,"run_list"))("run_list")) return null;
  }
  return as;
}

export async function withLastExecution<T extends Schedule>(jobs:T[],user:LivelyUser,ctx?:CapabilityCtx) {
  const refs=jobs.map(routine);
  const ids=[...new Set(refs.flatMap(r=>r ? [r.id] : []))];
  if (!ids.length) return jobs;
  // 실행 조회 권한·설치·연결 상태를 확인할 수 없을 땐 원래 예약만 표시한다.
  const as=await viewer(user,ctx).catch(()=>null);
  if (!as) return jobs;
  const {seenRoutineStates}=await import("../agent-runtime/store.js");
  const rows=await seenRoutineStates(as.userId,isAdmin(as),ids).catch(()=>[]);
  const runs=new Map(rows.map(row=>[Number(row.id),row]));
  return jobs.map((job,i)=>{
    const ref=refs[i];
    if (!ref) return job;
    const row=runs.get(ref.id);
    if (!row || row.agent_key!==ref.agent || row.routine!==ref.routine) return job;
    return {...job,last_execution:{ref:ref.ref,state:conversationState(row.state,!!row.cancel_requested_at)}};
  });
}
