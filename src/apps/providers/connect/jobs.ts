import { type JobSpec, lazy } from "../job.js";

export const jobs: JobSpec[] = [
  // #1657 상류 회귀 자동탐지 — 실자격으로 실호출하고 응답 내용을 단언한다(스키마 diff 로는 이 계열 고장을 못 잡는다).
  //  ⚠ 잡 생성자의 자격으로 상류에 실제 요청이 나간다 — 라이블리 카나리 계정으로 만들 것.
  { key: "run_canary", order:110, system:{ids:["canary-upstream"]}, label: "상류 회귀 탐지(카나리) 1회전 — 커넥터가 조용히 막혔는지", params: [], run: lazy(() => import("../../../scheduler/actions/canary.js").then(m=>m.runCanaryJob)) },
];

// 각 작업은 안에서 시각을 보고 대부분의 차례는 바로 돌아온다. 이 문맥의 워크스페이스에만 일한다.
export const clockChecks: ReadonlyArray<() => Promise<unknown>> = [
  // #4742 수집 단위 표를 지금 수집기 설정에 맞춘다(6시간에 한 번). 읽기 도구가 쓰기를 하지 않게 조회 경로가 아니라 여기서 한다.
  () => import("../../../org/collect/unit-store.js").then(m => m.ensureCollectorUnitsFresh()),
  // 개인용 리브의 즉시 알림이 닿지 않았을 때 남은 질문과 새 대화를 확인한다.
  () => import("../../../terminal/personal-liv.js").then(m => m.personalTick()),
  // #4744 때가 된 수집 단위의 담당자별로 Claude 커넥터 수집을 띄우고, 저장까지 못 간 실행을 마저 처리한다(1분에 한 번).
  () => import("../../../org/collect/collect-schedule.js").then(m => m.collectScheduleTick()),
];
