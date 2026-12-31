import { type JobSpec, lazy } from "../job.js";
import { GC_DEFAULTS } from "../../../scheduler/actions/project-gc-plan.js";

export const jobs: JobSpec[] = [
  { key: "connector_push", order:50, requires:["connect"], outbound:true, label: "커넥터 push (우리→외부)", seeds:[
    { id:"push-clickup", on:"boot", label:"ClickUp 내보내기", params:{system:"clickup"}, interval_sec:120, enabled:false,
      note:"external_outbox(pending) 드레인 → ClickUp create/update/delete. 로컬 편집을 미러에 반영(멱등, 부모 미푸시면 다음 틱 수렴). 검증 후 enabled=true." },
  ], retext:[{ id:"push-clickup", column:"label", was:["ClickUp 아웃바운드 푸시 (우리 편집→ClickUp)"], now:"ClickUp 내보내기" }], params: [{ name: "system", label: "커넥터 system", kind: "system", hint: "비우면 active 전체(run-push 는 clickup 전용)" }], run: lazy(() => import("../../../scheduler/actions/connector.js").then(m=>m.runConnectorPush)) },
  //  ⚠ 이 액션의 크론 행이 있는 DB 에서는 이 액션을 모르는 이전 릴리스가 부팅하지 못한다(org_cron_action_chk 를 다시 걸다 실패).
  //   이전 릴리스로 돌아갈 때는 이 크론 행을 먼저 지운다.
  { key: "derive_activity_touches", order:80, serverOnly:true, system:{ids:["derive-touches"]}, label: "작업 기록 커밋 → 코드 단위 연결(activity_touch) 유도", params: [], run: lazy(() => import("../../../scheduler/actions/maintenance.js").then(m=>m.runDeriveActivityTouches)) },
  // 세션 첫 지시로 자동 생성된 프로젝트 중 방치된 것을 닫거나(기록 있음 · 초안에서 풀림) 닫고 휴지통에 넣는다(남긴 것 없는 초안·기계 이름). 기본은 report(쓰기 0).
  //  판정은 actions/project-gc-plan.ts, 기록·손길의 정의는 actions/project-gc.ts CANDIDATE_SQL.
  { key: "project_gc", order:210, label: "자동 생성 프로젝트 정리 (방치·장기 미활동)", params: [
    { name: "mode", label: "모드", kind: "select", choices: ["report", "on"], hint: "report = 후보 수와 앞 id 만 요약(쓰기 0, 기본) · on = 실제로 닫고 휴지통에 넣는다. on 이 아니면 report." },
    { name: "empty_days", label: "기록 없는 프로젝트 기준(일)", kind: "text", hint: `아직 초안이고 기록(지식·작업 기록·연결·댓글·체크리스트·첨부·시간 기록·대화·팀원·하위 여럿·세션이 만든 파일·일부러 만든 태스크)이 없는 프로젝트에 손길이 이만큼 없으면 정리. 기계 이름이면 닫고 휴지통, 다듬은 이름이면 닫기만. 닫아도 초안은 풀리지 않는다(만든 사람과 팀원만 본다). 기본 ${GC_DEFAULTS.emptyDays}.` },
    { name: "idle_days", label: "기록 있는 프로젝트 기준(일)", kind: "text", hint: `기록이 있거나 초안에서 풀린 프로젝트에 손길이 이만큼 없으면 닫는다(휴지통 아님). 기본 ${GC_DEFAULTS.idleDays}.` },
    { name: "batch_trash", label: "회차당 휴지통 상한", kind: "text", hint: `기본 ${GC_DEFAULTS.batchTrash}.` },
    { name: "batch_close", label: "회차당 닫기 상한", kind: "text", hint: `기본 ${GC_DEFAULTS.batchClose}.` },
    { name: "batch_children", label: "회차당 하위 태스크 닫기 상한", kind: "text", hint: `기본 ${GC_DEFAULTS.batchChildren}. 모자라면 그 프로젝트는 다음 회차로 넘긴다(회차 첫 프로젝트는 상한보다 많아도 처리).` },
    { name: "cap", label: "단계별 후보 상한", kind: "text", hint: `한 단계의 후보가 이보다 많으면 그 단계는 멈추고 요약에 halted 로 남기며 운영 경보를 보낸다(기준값 오입력 방지). 기본 ${GC_DEFAULTS.cap}.` },
  ], run: lazy(() => import("../../../scheduler/actions/project-gc.js").then(m=>m.runProjectGc)) },
];
