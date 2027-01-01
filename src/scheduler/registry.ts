// 화면과 저장·실행이 같은 앱의 선언을 사용한다. 실행 시마다 웍스에서 허용한 앱을 다시 확인한다.
import { HEADLESS_KEYS } from "../node/headless-harness.js";
import { jobs,jobKeys } from "../apps/providers/jobs.js";
import { appOff,HEADLESS_HARNESS_PARAM } from "../apps/providers/job.js";

//  #6830 kind 'agent' = 에이전트 피커(/api/ui/record/agents). 비우면 기본 에이전트.
//  #6933 kind 'window' = {start,end} UTC 시각, 'dates' = 날짜 목록(agent-runtime/call-timing.ts). 값이 글자가 아닌 칸은 이 둘뿐이다.
//  #6097 kind 'node' = 실행 노드 피커(/api/ui/nodes?usable=1 — 내 노드 ∪ 공유 노드). 비우면 노드 지정 없음(스케줄러가 고른다).
export interface CronActionParam { name: string; label: string; kind: "session" | "repo" | "system" | "text" | "textarea" | "select" | "distiller" | "classifier" | "manager" | "node" | "agent" | "window" | "dates"; choices?: string[]; hint?: string }
export interface CronActionDef { key: string; label: string; params: CronActionParam[]; run: CronActionRun }

export interface CronJob {
  id: string;
  action: string;
  params?: Record<string, unknown>;
  interval_sec: number;
  cron_expr?: string | null;
  version?: number;
  /** 시계에서 실제 점유한 한 차례만 확인한다. 실행 기록에는 넣지 않는다. */
  claimToken?: string;
  run_once?: boolean;
  last_run_at?: string | null;
  updated_at?: string | null; // 마지막 저장 시각 — 시각형 1회성은 그 뒤의 첫 매치에 돈다(#5235 · cron-due.ts).
  created_by?: string | null; // #1058 agent_headless 의 의뢰자 폴백(params.requester 미설정 시).
  // #1675 ④ 서킷 브레이커 — 연속 실패 횟수와 그 잡의 자동 정지 임계(0=끔). 구 DB(컬럼 부재)면 undefined.
  fail_streak?: number | null;
  max_fail_streak?: number | null;
}

// 실행 시그니처 — runJob(engine.ts)이 (job.params ?? {}, job) 를 넘긴다. 헤드리스판 어댑터가 job.id·created_by 를 뽑아 쓴다.
export type CronActionRun = (params: Record<string, unknown>, job: CronJob) => Promise<{ status: string; summary: unknown }>;

export const DISTILL_ACTIONS:ReadonlySet<string>=new Set(jobKeys(x=>x.stage==="distill"));
export const PIPELINE_ACTIONS:ReadonlySet<string>=new Set(jobKeys(x=>x.stage==="distill" || x.stage==="classify"));
export const jobDefinition=(action:string)=>jobs.find(j=>j.key===action);

type Enabled=(id:string)=>Promise<boolean>;
const enabled:Enabled=async id=>(await import("../apps/builtin-servers.js")).appIsOn(id);
export async function unavailableApp(job:typeof jobs[number],on:Enabled=enabled) {
  const dependencies=job.owner==="core" ? []:[job.owner];
  for (const id of [...dependencies,...(job.requires??[])]) if (!await on(id)) return id;
  return null;
}

export function registeredAction(job:typeof jobs[number],on:Enabled=enabled):CronActionDef {
  return {
    key:job.key, label:job.label,
    params:job.params.map(p=>p===HEADLESS_HARNESS_PARAM ? {...p,choices:["",...HEADLESS_KEYS]} : p),
    run:async (input,request)=>{
      const off=await unavailableApp(job,on);
      return off ? appOff(request,off) : job.run(input,request);
    },
  };
}
export const CRON_ACTIONS:CronActionDef[]=jobs.map(job=>registeredAction(job));
export const CRON_ACTION_KEYS:string[]=CRON_ACTIONS.map(a=>a.key);
