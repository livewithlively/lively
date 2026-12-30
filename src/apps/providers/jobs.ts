import type { JobSpec } from "./job.js";
import { jobs as core } from "./core/jobs.js";
import { jobs as connect } from "./connect/jobs.js";
import { jobs as projects } from "./projects/jobs.js";
import { jobs as agentRecord } from "./agent-record/jobs.js";
import { jobs as companyBrain } from "./company-brain/jobs.js";

// 앱에서 실행·종류·표시를 한 번 선언한다. 등록이 빠지거나 키가 겹치면 DB를 갱신하기 전에 실패한다.
export function registerJobs(providers:Readonly<Record<string,readonly JobSpec[]>>) {
  const seen = new Set<string>();
  return Object.entries(providers).flatMap(([owner,entries])=>entries.map(spec=>{
    if (!/^[a-z][a-z0-9_]*$/.test(spec.key) || typeof spec.run !== "function" || seen.has(spec.key))
      throw new Error("예약 작업의 이름 또는 실행기를 확인해 주세요. "+spec.key);
    seen.add(spec.key);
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
