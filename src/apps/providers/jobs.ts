import type { JobSeed,JobSpec } from "./job.js";
import { jobs as core } from "./core/jobs.js";
import { jobs as connect, clockChecks as connectChecks } from "./connect/jobs.js";
import { jobs as projects } from "./projects/jobs.js";
import { jobs as agentRecord } from "./agent-record/jobs.js";
import { jobs as companyBrain } from "./company-brain/jobs.js";

const entriesOf=(providers:Readonly<Record<string,readonly JobSpec[]>>)=>Object.values(providers).flat();
// 앱에서 실행·종류·표시를 한 번 선언한다. 등록이 빠지거나 키가 겹치면 DB를 갱신하기 전에 실패한다.
export function registerJobs(providers:Readonly<Record<string,readonly JobSpec[]>>) {
  const seen = new Set<string>(), rows = new Map<string,string>();
  return Object.entries(providers).flatMap(([owner,entries])=>entries.map(spec=>{
    if (!/^[a-z][a-z0-9_]*$/.test(spec.key) || typeof spec.run !== "function" || seen.has(spec.key))
      throw new Error("예약 작업의 이름 또는 실행기를 확인해 주세요. "+spec.key);
    seen.add(spec.key);
    if (spec.replaced && !entriesOf(providers).some(j=>j.key===spec.replaced!.by && !j.replaced))
      throw new Error(`${spec.key} 대신 쓸 작업 ${spec.replaced.by}이(가) 없습니다.`);
    // 한 번호를 두 종류가 쓰면 먼저 만든 쪽만 돌고 나머지는 말없이 빠진다.
    for (const id of new Set([...(spec.system?.ids??[]),...(spec.seeds??[]).map(s=>s.id)])) {
      if (rows.has(id)) throw new Error(`예약 번호 ${id}를 ${rows.get(id)}와 ${spec.key}가 함께 씁니다.`);
      rows.set(id,spec.key);
    }
    return {...spec,owner};
  })).sort((a,b)=>a.order-b.order);
}
export const jobs=registerJobs({
  "core":core,
  "connect":connect,
  "projects":projects,
  "agent-record":agentRecord,
  "company-brain":companyBrain,
});

/** 사람이나 AI 가 직접 새로 만들 수 있는 종류인가. 설정이 만드는 것, 시스템이 도는 것, 다른 종류로 바뀐 것은 아니다. */
export const canAdd=(job:JobSpec):boolean=>!job.reserved && !job.replaced && (!job.system || !!job.system.open);
/** 선언이 이 조건에 맞는 종류의 이름. */
export const jobKeys=(pick:(job:JobSpec)=>unknown):string[]=>jobs.filter(pick).map(job=>job.key);
/** 맡을 에이전트를 params.agent_key 에 적는 종류. */
export const AGENT_JOBS:readonly string[]=jobKeys(job=>job.agent);
/** 그때 만들어 둘 예약. */
export const jobSeeds=(on:JobSeed["on"]):Array<JobSeed & {action:string}>=>
  jobs.flatMap(job=>(job.seeds??[]).filter(s=>s.on===on).map(s=>({...s,action:job.key}))).sort((a,b)=>(a.order??0)-(b.order??0));
/** 시계가 한 번 돌 때마다 앱이 함께 확인하는 것. 기다리지 않고, 실패해도 시계와 예약은 계속 돈다. */
export const clockChecks:ReadonlyArray<()=>Promise<unknown>>=[...connectChecks];
