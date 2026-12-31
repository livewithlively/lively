import { type JobSpec, lazy } from "../job.js";

export const jobs: JobSpec[] = [
  { key: "refresh_bases", order:30, label: "작업 base 레포 확보·최신화 (워크트리 원본)", serverOnly:true, system:{ids:["refresh-provision-bases"]}, seeds:[
    { id:"refresh-provision-bases", on:"boot", label:"작업 base 레포 확보·최신화 (워크트리 원본)", interval_sec:1800, enabled:true,
      note:"관리탭 등록 레포를 이 호스트 workspace/repos 에 없으면 clone·있으면 FF — 워크트리 셀프서비스(lively_local_repo_worktree)의 최신 원본을 무인 보장. 도메인맵 스캐너 클론(refresh_all, stateDir/repos)과 대상이 다르다." },
  ], params: [], run: lazy(() => import("../../../scheduler/actions/repo-refresh.js").then(m=>m.runRefreshBases)) },
  // 앱 v2 #121 — 앱 매니페스트 jobs[].run.kind "server" 가 까는 잡(앱 설치만 만든다 · id = app:<앱>:<key>). 정한 때에 앱 서버 라우트를 백그라운드 작업으로 부른다.
  //  누구로 도나 · 표시 · skipped/error 가름은 actions/app-server-job.ts 머리말. run_as 는 org_app_job_set 으로 정한다(재설치가 덮지 않는다).
  { key: "app_server_job", order:230, reserved:"app_server_job 은 앱 설치가 만드는 잡입니다 — 앱 매니페스트의 jobs[].run.kind server 로 깔고, 실행 신원은 org_app_job_set 으로 정합니다", label: "앱 정기 작업 (앱 서버 라우트 — 앱 설치가 깐다)", params: [
    { name: "app_id", label: "앱", kind: "text", hint: "앱 설치가 채운다." },
    { name: "route", label: "앱 라우트", kind: "text", hint: "앱 설치가 채운다(매니페스트 jobs[].run.route)." },
    { name: "run_as", label: "누구로 (구성원 id)", kind: "text", hint: "비우면 앱 책임자 → 설치한 사람 → 잡을 만든 사람. org_app_job_set 으로 정한다." },
  ], run: lazy(() => import("../../../scheduler/actions/app-server-job.js").then(m=>m.runAppServerJob)) },
  // #6097 노드 작업 — 노드에서 도는 등록 작업(첫 작업 저장소 정리). 행은 노드 화면만 만든다(id nodeact-* · cron_set 은 거절).
  //  판정·큐 적재는 actions/node-action.ts, 노드 배정은 task-scheduler(exec_profile='action').
  { key: "node_action", order:260, system:{ named:job=>job.params?.action_key==="storage.evict" && /^nodeact-.+-storage-evict$/.test(job.id) ? "storage.evict" : null }, label: "노드 작업 (노드 화면이 깐다)", params: [
    { name: "node", label: "노드", kind: "text", hint: "노드 화면이 채운다." },
    { name: "action_key", label: "작업", kind: "text", hint: "노드 화면이 채운다." },
  ], run: async (p,job) => (await import("../../../scheduler/actions/node-action.js")).runNodeAction(p, job) },
  // #1036 프리뷰 환경 — 유휴 TTL 회수 + auto 트리거 stage 재-merge(작업 브랜치 갱신 반영). 정지된 건 안 켬(온디맨드).
  { key: "preview_reconcile", order:270, system:{ids:["preview-reconcile"]}, label: "프리뷰 환경 reconcile (유휴 회수 + auto stage 재-merge)", params: [], run: lazy(() => import("../../../scheduler/actions/maintenance.js").then(m=>m.runPreviewReconcile)) },
];
