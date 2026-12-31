// 선언은 DB 준비 중에도 읽는다. 실행기와 계정은 필요한 작업이 시작된 뒤에만 불러온다.
import type { CronActionRun,CronActionDef,CronActionParam,CronJob } from "../../scheduler/registry.js";
export type JobSpec = CronActionDef & {
  order:number;
  requires?:readonly string[];
  pipeline?:"distill"|"classify";
  claim?:boolean;
  reserved?:string;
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
