// 선언은 DB 준비 중에도 읽는다. 실행기와 계정은 필요한 작업이 시작된 뒤에만 불러온다.
import type { CronActionRun,CronActionDef,CronActionParam,CronJob } from "../../scheduler/registry.js";
type JobRow = Pick<CronJob,"id"|"action"> & { params?:Record<string,unknown>|null };
/**
 * 처음 만들어 두는 예약. 없을 때만 만든다. 있는 행의 이름 · 주기 · 켬은 사람이 정한 것이라 바꾸지 않는다.
 *  on: boot 서버를 켤 때 · workspace 새 워크스페이스를 만들 때 · clock 시계를 켤 때(when 이 참이면). order 는 만드는 차례다.
 *  ⚠ boot 에는 이전 판이 모르는 종류를 적지 않는다. 이전 판으로 되돌리면 그 행 때문에 서버가 켜지지 않는다. workspace 는 새 워크스페이스에만 생긴다.
 */
export interface JobSeed {
  id:string; label:string; interval_sec:number; enabled:boolean; note:string|null; on:"boot"|"workspace"|"clock";
  params?:Record<string,unknown>; order?:number; when?:()=>Promise<boolean>;
}
/** 예전에 심은 기본 글. 글자 그대로 남아 있을 때만 새 글로 바꾼다. */
export interface JobRetext { id:string; column:"label"|"note"; was:readonly string[]; now:string }
export type JobSpec = CronActionDef & {
  order:number;
  requires?:readonly string[];
  claim?:boolean;
  reserved?:string;
  /** 컴퍼니 브레인 현황의 어느 단계인가. */
  stage?:"collect"|"distill"|"classify"|"manage";
  /** 시스템 자동화. 여기 적은 번호이거나 named 가 이름을 준 행만 시스템 것이고, 같은 종류를 직접 만든 예약은 워크스페이스 것이다. open 이면 [예약 추가]에서도 만든다. */
  system?:{ ids?:readonly string[]; named?:(job:JobRow)=>string|null; open?:true };
  /** 다른 종류로 바뀐 것. 새로 만들지 않고, 이미 있는 예약은 그대로 돌고 고치고 끌 수 있다. why 는 화면에도 보이므로 화면의 이름으로 적는다. */
  replaced?:{ by:string; why:string };
  /** 도구를 쓰며 판단하는 일. 맡을 에이전트를 params.agent_key 에 적고, 반복 예약을 새로 만들 때는 꼭 정한다. */
  agent?:true;
  seeds?:readonly JobSeed[];
  retext?:readonly JobRetext[];
  /** 사람의 신원 없이 서버가 혼자 한다. 에이전트가 직접 걸 수 있는 것은 이것뿐이다. */
  serverOnly?:true;
  /** 팀 자료를 정리한다. 자료 정리 담당을 바꾸면 이 예약에 적힌 실행 계정도 함께 푼다. */
  teamRunner?:true;
  /** 우리 편집을 밖으로 내보낸다. 대기열이 줄지 않으면 알린다. */
  outbound?:true;
  /** 실행 결과가 에이전트 대화인 예약이면 누구의 어느 업무인지. */
  talk?:(job:JobRow)=>{ agent:string; routine:string }|null;
};
export const lazy = (load:()=>Promise<CronActionRun>):CronActionRun => async (input,job) => (await load())(input,job);
/**
 * 앱이 꺼져 있을 때의 결과. 반복 작업은 까닭을 적고 다음 차례로 넘긴다. 미루면 마지막 실행 시각이 남지 않아 시계가 30초마다 다시 시도한다.
 *  한 번만 실행하는 작업은 미룬다. 건너뜀으로 적으면 시계가 그 예약을 끄고, 앱을 다시 켜도 돌지 않는다.
 */
export const appOff = (job:Pick<CronJob,"run_once">,app:string) => ({ status:job.run_once ? "deferred" : "skipped",summary:{reason:"앱이 꺼져 있습니다",app} });

// 헤드리스 실행 하네스(#1884) — 비우면 자동: 의뢰자가 로그인한 하네스 ∩ 헤드리스 가능(둘 이상이면 claude 우선) → claude.
//  종전엔 이 축이 없어 모든 헤드리스 잡이 claude 고정이었고, codex 로만 로그인한 매니지드 테넌트의 파이프라인이 통째로 죽었다.
//  choices 는 tasks.ts HEADLESS 표(헤드리스 규약을 실측한 하네스)에서 파생 — 표에 없는 하네스는 여기 안 보인다.
export const HEADLESS_HARNESS_PARAM: CronActionParam = { name: "harness", label: "하네스", kind: "select", choices: [""], hint: "비우면 자동(의뢰자가 로그인한 하네스 기준 — 둘 이상이면 claude). 아래 모델·effort 는 claude 에만 적용된다." };
// 헤드리스(claude -p) 실행 모델·추론강도 — claude 하네스 플래그(--model/--effort)와 동일 choices(terminal-sessions.ts HARNESSES).
//  비우면 계정 기본 모델(관리세션의 sonnet/xhigh 같은 설정이 헤드리스엔 전달 안 돼 기본으로 떨어지던 #1101 갭을 메움).
//  런타임 값은 tasks.ts FLAG_WHITELIST 가 **그 하네스의 표**로 한 번 더 검증하므로 여기 choices 가 UI 가드, 그쪽이 실행 가드다
//  (claude 별칭은 codex 표에 없어 codex 실행에선 자연히 탈락 — 그래서 'claude 에만 적용').
export const HEADLESS_MODEL_PARAM: CronActionParam = { name: "model", label: "모델 (claude)", kind: "select", choices: ["", "fable", "opus", "sonnet", "haiku"], hint: "헤드리스 claude -p 실행 모델(claude 에만 적용). 비우면 계정 기본. 분류·판단 무거운 배치는 sonnet+ 권장." };
export const HEADLESS_EFFORT_PARAM: CronActionParam = { name: "effort", label: "effort(추론 강도, claude)", kind: "select", choices: ["", "low", "medium", "high", "xhigh", "max"], hint: "claude 에만 적용. 비우면 기본. 분류·부트스트랩 등 판단 무거운 배치는 high+ 권장." };
/** 이 작업을 맡을 에이전트. 권한은 실행하는 사람의 것이고, AI 사용량은 그 사람의 계정에서 먼저 쓴다(ai-accounts/delegate.ts). */
export const JOB_AGENT_PARAM: CronActionParam = { name: "agent_key", label: "맡을 에이전트", kind: "agent", hint: "이 에이전트의 역할과 일하는 방식으로 실행하고, 실행이 그 에이전트의 화면에 남는다. 권한은 실행하는 사람(requester)의 것이다. AI 사용량은 그 사람의 계정에서 먼저 쓰고, 한도나 로그인 때문에 멈추면 그 에이전트에 할당된 계정과 워크스페이스 계정으로 잇는다. 그 에이전트를 멈추면 이 잡도 쉰다. 그 에이전트에게 일을 맡길 수 있는 사람만 정한다. 새로 만드는 반복 예약에는 꼭 정한다." };
/** 항상 켜 둔 AI 에 지시를 넣던 종류를 새로 만들지 않는 까닭. */
export const INJECT_REPLACED = "항상 켜 둔 AI의 대화에 지시를 넣는 방식은 새로 만들지 않습니다. 앞선 대화가 남아 있어 옛 기준으로 판단할 수 있습니다.";
