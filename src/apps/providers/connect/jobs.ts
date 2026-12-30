import { type JobSpec, lazy } from "../job.js";

export const jobs: JobSpec[] = [
  // #1657 상류 회귀 자동탐지 — 실자격으로 실호출하고 응답 내용을 단언한다(스키마 diff 로는 이 계열 고장을 못 잡는다).
  //  ⚠ 잡 생성자의 자격으로 상류에 실제 요청이 나간다 — 라이블리 카나리 계정으로 만들 것.
  { key: "run_canary", order:110, label: "상류 회귀 탐지(카나리) 1회전 — 커넥터가 조용히 막혔는지", params: [], run: lazy(() => import("../../../scheduler/actions/canary.js").then(m=>m.runCanaryJob)) },
];
