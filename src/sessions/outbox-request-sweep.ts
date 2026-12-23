// 매니지드에서 하우스키핑 정비를 **요청에 얹어** 돌린다 (#2246) — 그 스텝들이 안 도는 자리의 대체 경로.
//
//  이름이 outbox 로 시작하는 것은 처음 아웃박스 하나만 다뤘기 때문이고, 지금은 **정비 여럿**을 나른다.
import { LEASE_MS } from "../agent-runtime/lease-terms.js";
import type { RequestHandler } from "express";
import { requestScopedTenancy } from "../boot/housekeeping.js";
import { currentTenant } from "../org/tenant-context.js";
import { logger } from "../log.js";
import { checkIndexWork, needsIndexCheck } from "../scheduler/index-work.js";
import { runSystemWork } from "../scheduler/system-work.js";
import { dispatchSweeps } from "./sweep-targets.js";

/** 아웃박스 정비 주기. 종전 하우스키핑 스윕과 **같은 자**(5분)를 쓴다 — 대체지 새 정책이 아니다. */
export const SWEEP_MIN_INTERVAL_MS = 5 * 60_000;

/** 대기 알림 주기. 아웃박스와 **달라야 한다** — 그쪽 주석이 이유를 적어 뒀다:
 *  *"알림은 5분 뒤에 오면 알림이 아니다."* 원래 스윕도 30초였다. */
export const AWAITING_SWEEP_INTERVAL_MS = 30_000;

/** 위탁 배차 주기. 원래 `task-scheduler` 의 `TICK_MS` 와 **같은 값**이다.
 *  ⓘ 요청에 얹으면 **원래보다 잦을 수 없다** — 요청이 와야 돌고 이 값이 상한이다.
 *   그래서 그대로 써도 부하가 종전 설계를 넘지 않는다(새 정책을 만들지 않는다). */
export const TASK_TICK_MS = 5_000;

/**
 * 요청에 얹어 돌릴 정비들.
 *
 *  ⚠ **표로 두는 이유** — `background-sweeps` 는 여덟 가지를 묶은 스텝이고 매니지드에선 통째로 안 돈다.
 *   #2246 이 그중 `resumeOutbox` 하나만 되살렸는데, 나머지를 세어 보니 또 하나가 사람에게 도달하는
 *   회귀였다(아래 awaiting). 앞으로도 더 나온다 — 그때 이 배열에 한 줄 더 넣으면 되게 한다.
 *   미들웨어를 고쳐야 한다면 그건 이 구조가 틀린 것이다.
 *
 *  ⚠ 정비마다 **주기가 다르다.** 하나로 묶으면 둘 중 하나는 반드시 틀린 주기로 돈다.
 */
export interface SweepJob {
  /** 디바운스 키와 로그에 쓰는 이름. */
  readonly key: string;
  /** 이 정비를 다시 돌리기까지의 최소 간격. */
  readonly intervalMs: number;
  /**
   * 이 정비가 **누구의 것인가**. 기본은 `"tenant"` — 요청이 가리킨 그 테넌트만 손보고,
   * 디바운스도 테넌트마다 따로다.
   *
   * `"global"` 은 **테넌트로 쪼갤 수 없는** 정비다(예: 위탁 배차는 노드 용량을 테넌트 가로질러
   * 집계한 뒤 배정하므로, 한 테넌트만 보면 남의 부하를 못 봐 노드를 초과 배정한다).
   * ⚠ 그래서 디바운스가 **테넌트를 안 탄다** — 안 그러면 테넌트 수만큼 같은 전량 작업이 중복된다.
   * ⓘ 그래도 «임의로 한 테넌트를 골라 돌린다»가 아니다: 대상 열거는 그 함수가 자기 안에서
   *  `schedulerTargets()` 로 하고 각각을 `withTenant` 로 감싼다(`scheduler/tenant-fanout.ts`).
   */
  readonly scope?: "tenant" | "global";
  /**
   * 하우스키핑이 도는 배포(셀프호스트 · registry)에서도 **이 정의 그대로** 건다(#5082) — `boot/housekeeping` 의 `startBackgroundSweeps` 가
   * 이 표시가 붙은 정비를 같은 run · 같은 주기(jobIntervalMs)로 워크스페이스마다 돌린다. 이 표는 그 배포에서 무동작이라(maybeSweep) 표시가 없으면
   * 그 정비는 거기서 한 번도 안 돈다. 하우스키핑에 제 타이머가 따로 있는 종전 정비는 표시하지 않는다(두 번 돈다).
   */
  readonly housekeeping?: true;
  /** 실제 정비. **여기서 새로 정의하지 않고** 원래 함수를 그대로 부른다(복제하면 한쪽만 고쳐진다). */
  readonly run: () => Promise<unknown>;
}

/** 표식 되채우기 정비 주기(#3892). 되채우기 쿨다운(`META_HEAL_COOLDOWN_MS`)과 **같은 자**다 — 더 잦으면 쿨다운에 걸려 헛돌고,
 *  더 드물면 표식이 빈 판이 «중단됨» 으로 서 있는 창이 길어진다(그동안 사람이 보내는 말은 403 으로 막힌다). */
export const META_HEAL_SWEEP_MS = 60_000;

/** 원래 하우스키핑이 쓰던 주기 그대로 — 새 정책을 만들지 않는다(`background-sweeps` 의 setInterval 값). */
export const TEN_MIN_MS = 10 * 60_000;
export const SIX_HOURS_MS = 6 * 60 * 60_000;
/** 대화 검색 색인 정비 주기(#4517). 업로드 직후 색인이 따로 있어 이건 **밀린 것**(배포 직후 옛 기록 · 놓친 업로드)을 줍는 몫이다 —
 *  한 판에 SWEEP_MAX_BYTES 까지만 풀므로 1분마다 돌면 한 사람 몫(실측 2GB 대)이 십여 분 안에 따라잡힌다. */
export const CONV_INDEX_SWEEP_MS = 60_000;
/** 지식 낱말 색인 정비 주기(#5201). 저장 길 밖의 쓰기가 낱말 검색에 잡히기까지의 지연이다. 한 판 상한은 knowledge-lex-store 의 LEX_SWEEP_BUDGET_MS. */
export const KNOWLEDGE_LEX_SWEEP_MS = 60_000;
/** 하네스 종료 규칙(#4695 T5) 판정 주기. 시계가 분 단위(N 기본 3분)라 «N분 ± 이 주기» 가 실제 끄는 시각이 된다 — 대기 알림과 같은 30초. */
export const STOP_RULE_SWEEP_MS = 30_000;
/**
 * 원격 PC 하네스 종료 규칙(#5043) 판정 주기(정본 — 셀프호스트 boot/housekeeping.ts 의 타이머도 같은 값). 시계가 분 단위(완료 기본 30분)라
 *  «N분 ± 1분» 이면 충분하고, 컴퓨터마다 RPC 를 묻는 판이라 매니지드(30초)보다 느슨하게 둔다.
 */
export const NODE_STOP_RULE_SWEEP_MS = 60_000;

/**
 * 연결 도우미 닫기(#5999) 판정 주기(정본). 시계가 분 단위(조용한 지 10분 — connect-helper-close.ts HELPER_QUIET_MIN)라 «N분 ± 1분» 이면 충분하다.
 */
export const CONNECT_HELPER_CLOSE_SWEEP_MS = 60_000;

export const SWEEP_JOBS: readonly SweepJob[] = [
  // 아웃박스 — 좀비 회수 + 끝난 행 청소 + 대기 세션 재-kick. RLS 가 이 테넌트로 스코프한다.
  { key: "outbox", intervalMs: SWEEP_MIN_INTERVAL_MS,
    run: () => import("./session-outbox.js").then((m) => m.resumeOutbox()) },
  // 세션의 컴퓨터 옮기기와 끊긴 컴퓨터 이어받기(#6704) — 재기동으로 놓친 이동을 잇고, 임대가 끝난 세션을 중앙이 맡는다.
  //  이어받기는 임대를 갱신할 때 맞춰 둔 타이머가 먼저 한다(execution-watch.watch). 이 정비는 그 사이 게이트웨이가 바뀐 경우를 줍는다. 할 일이 없으면 조회 세 번이다.
  { key: "execution-move", intervalMs: LEASE_MS, housekeeping: true,
    run: () => import("../agent-runtime/execution-watch.js").then((m) => m.sweepExecution()) },
  // 대기 알림(#1891) — "하네스가 작업을 마치고 사람의 액션을 필요로 하면 알림".
  //  ⚠ 실측(2026-08-28): 매니지드 컷오버(8/26) 이후 이 알림이 **0건**이다. 그 전 이틀간 92건이 울렸고
  //   지금 세션이 959개다 — "전이가 없었다"로는 설명되지 않는다. **사람에게 도달하는 회귀였다.**
  //  ⓘ 이건 DB 가 아니라 **tmux** 를 읽는다(`listSessionsRaw`). 그래도 스코프는 선다 —
  //   중계 대상이 `tenantSlug()` 이고 그 리졸버가 `currentTenant()?.slug` 다(tenant-binding-boot).
  //  ⓘ 여러 테넌트가 한 프로세스를 공유해도 안전하다 — `pickAwaitingTransitions` 가 관측 안 된 항목을
  //   **지우지 않는다**(`new Map(previous)` + 추가만). 그래서 테넌트끼리 서로의 상태를 밀어내지 않는다.
  { key: "awaiting-notify", intervalMs: AWAITING_SWEEP_INTERVAL_MS,
    run: () => import("./awaiting-notifier.js").then((m) => m.sweepAwaitingNotifications()) },
  // 휴대폰 푸시 — 사람 알림(#6197). 데스크톱 앱이 30초마다 피드를 받아 배너를 띄우는 것을 휴대폰이 묶인 사람에 한해 서버가 대신 돈다
  //  (src/push/dispatch.ts). 알림이 저장되는 순간에도 곧바로 한 판 돌고(kickPersonPush), 이 정비는 그 밖의 길(외부 미러로 들어온 댓글 등)을 줍는다.
  //  휴대폰이 묶인 계정이 없는 워크스페이스는 계정 서버 목록 한 번(1분 기억)으로 끝난다. 셀프호스트는 계정 서버가 없어 곧바로 끝난다.
  { key: "push-person", intervalMs: AWAITING_SWEEP_INTERVAL_MS, housekeeping: true,
    run: () => import("../push/dispatch.js").then((m) => m.sweepPersonPush()) },
  // 임베딩 백필(#669) — 실측: 지식 1472건 중 **15건이 미임베딩**이라 의미검색에 안 잡혔다.
  //  provider off 면 설정 조회 후 no-op 이라 켜 두어도 비용이 없다.
  { key: "embedding-backfill", intervalMs: TEN_MIN_MS,
    run: () => import("../v6/embedding-backfill.js").then((m) => m.runAutoBackfillSweep()) },
  // 지식 낱말 색인(#5201) — 저장 길은 nudge 로 곧바로 맞고, 커넥터 미러 · 수정 승인 · 세션 기록처럼 다른 쓰기 길과 밀린 것을 이 정비가 줍는다.
  //  밀린 것이 없으면 조회 한 번이다. 셀프호스트도 같은 정의로 돈다(housekeeping).
  { key: "knowledge-lex", intervalMs: KNOWLEDGE_LEX_SWEEP_MS, housekeeping: true,
    run: () => import("../v6/knowledge-lex-store.js").then((m) => m.sweepKnowledgeLex()) },
  // 지식 조각 임베딩(#5203) — 조각의 빈 벡터를 판마다 조금씩 채운다. 저장이 깨우지 않고 이 표로만 돈다(그 까닭은 embedding-backfill 의 절 머리말). 셀프호스트도 같다.
  { key: "knowledge-chunk-embed", intervalMs: TEN_MIN_MS, housekeeping: true,
    run: () => import("../v6/embedding-backfill.js").then((m) => m.sweepChunkEmbeddings()) },
  // 초안 풀기(#5522) — 지식 · 작업기록 · 코멘트 · 파일 · 리스트를 남기고도 초안인 프로젝트를 푼다. 쓰는 자리의 풀기(releaseProjectDraft)가
  //  놓친 것과 이 기능 이전에 쌓인 초안을 줍는다. 초안은 만든 사람과 팀원만 보므로, 안 주우면 일한 프로젝트가 동료에게 안 보인다.
  //  멱등이고 풀 것이 없으면 조회 한 번이다. 셀프호스트도 같은 정의로 돈다(housekeeping — 부팅 2분 반 뒤 1회 + 10분마다).
  { key: "draft-release", intervalMs: TEN_MIN_MS, housekeeping: true,
    run: () => import("../v6/project-draft.js").then((m) => m.sweepDraftReleases()) },
  // 옛 방식 구성원 이관 정비(#5799 · org/role-migration-apply.ts sweepLegacyMembers) — 자동 이관이 꺼뜨린 공용 시트를 이관 전 권한으로 되돌린다.
  //  새로 옮기는 자동 이관은 **기본 끔**(2026-12-02 셀프호스트 사고 — 게이트웨이를 올리기만 해도 구성원 권한이 바뀌었다). 켜기: LIVELY_ROLE_MIGRATION=auto.
  //  할 일이 없으면 조회 한두 번이다. 셀프호스트도 같은 정의로 돈다(housekeeping — 부팅 2분 반 뒤 1회 + 10분마다).
  { key: "member-role-migration", intervalMs: TEN_MIN_MS, housekeeping: true,
    run: () => import("../org/role-migration-apply.js").then((m) => m.sweepLegacyMembers()) },
  // device-auth 리퍼(#880) — 만료 1h 지난 pending 정리(user_code 회수). 실측 2건 잔존.
  { key: "device-auth-reap", intervalMs: TEN_MIN_MS,
    run: () => import("../org/auth/device-auth.js").then((m) => m.reapDeviceAuth()) },
  // OAuth 리퍼(#1473 T2) — 만료된 인가요청·인가코드. 지금은 0건이지만 쌓이는 성질이라 올린다
  //  (리프레시는 회전 사슬이라 더 오래 두는 것이 원래 설계 — 그 판단은 그 함수 안에 있다).
  { key: "oauth-reap", intervalMs: TEN_MIN_MS,
    run: () => import("../org/store/oauth.js").then((m) => m.reapOAuth()) },
  // 세션이력 retention(#905 C1) — 보존기간 지난 로그·청크 정리. `retention_days=0` 이면 그 함수가 no-op.
  //  ⚠ 설정을 못 읽으면 **이 정비만** 실패한다 — 표의 다른 정비를 막지 않는다(각자 catch 된다).
  { key: "session-log-reap", intervalMs: SIX_HOURS_MS,
    run: () => import("../org/store.js")
      .then((c) => c.getRuntimeConfig())
      .then((cfg) => import("../v6/session-log-store.js")
        .then((m) => m.reapSessionLogs(cfg.session_share.retention_days)))
      //  검색 기록(#4530)도 같은 박자로 — 180일 넘은 검색어를 지운다. 앞의 정리가 실패해도 이건 돈다.
      .finally(() => import("../v6/search-log-store.js").then((m) => m.reapSearchLog()).catch(() => { /* 다음 판에 다시 */ }))
      //  세션의 지식 찾기 기록(#5201)도 — 90일 넘은 줄을 지운다.
      .finally(() => import("../v6/knowledge-search-log-store.js").then((m) => m.reapKnowledgeSearchLog()).catch(() => { /* 다음 판에 다시 */ }))
      //  자동 소환 v2 회수 기록(#6183)도 — 90일 넘은 줄을 지운다.
      .finally(() => import("../v6/recall-v2-store.js").then((m) => m.reapRecallLog()).catch(() => { /* 다음 판에 다시 */ })) },
  // 세션 제목 소급 채움(#905 C1) — 멱등이고 다 채우면 no-op. 원래는 부팅 35초 후 1회였는데,
  //  요청에 얹는 세계에는 '부팅 1회'가 없다 — 긴 주기로 두면 같은 뜻이 된다(다 채우면 아무것도 안 한다).
  { key: "session-title-backfill", intervalMs: SIX_HOURS_MS,
    run: () => import("../v6/session-log-store.js").then((m) => m.backfillSessionTitles()) },
  // desired-state 백필(#1059 F 후속) — 레코드 없는 라이브 세션에 미러를 만든다.
  //  ⚠ 이게 없으면 그 세션들은 **회수 면역이면서 죽으면 복원도 안 된다**(고객사 A 실측: 38건 중 19건).
  { key: "session-state-backfill", intervalMs: SWEEP_MIN_INTERVAL_MS,
    run: () => import("./session-state-backfill.js").then((m) => m.backfillSessionStates()) },
  // 표식 되채우기 — 세션 호스트 스냅샷(#3892 후속). 목록 소유가 세션 호스트로 넘어간 테넌트에선 게이트웨이 `collectSessions`
  //  의 되채우기가 안 불린다. 호스트엔 DB 가 없어 표식(@box_owner)이 빈 판은 주인에게도 안 보이고 «중단됨» 으로 선다
  //  (실측 2026-09-11 box-sangmin-yoon-d78e541c). ⚠ 반드시 테넌트 스코프 — 스냅샷도 DB 행도 그 테넌트로 좁혀야 한다.
  //  ⓘ 셀프호스트·registry 하우스키핑(`startBackgroundSweeps` 의 perTenant)에는 **일부러 안 싣는다** — 세션 호스트 선언은
  //   매니지드 브로커의 프로비저닝(`session-host-provision`)만 만든다. 그러니 셀프호스트에선 목록이 늘 게이트웨이
  //   `collectSessions` 이고 그쪽 되채우기가 이미 돈다(요청별 테넌시 = 매니지드일 때만 이 표가 돈다).
  { key: "session-meta-heal", intervalMs: META_HEAL_SWEEP_MS,
    run: () => import("./session-meta-heal-sweep.js").then((m) => m.sweepSessionMetaHeal()) },
  // 위탁 배차(#869 P2) — **전역**이다. 실측(2026-08-31): `org_task` 3건이 queued·attempt=0·node_id 없이
  //  **3~4일** 방치돼 있었다. 크론은 도는데(CP 가 굴린다) 배차가 한 번도 안 됐다 — 그중 둘이
  //  «미분류 지식 12건 분류»·«자료 증류» 로 **맥락 파이프라인의 본체**다.
  //  ⓘ `tickTasksAllTenants` 는 매니지드에서 돌도록 이미 설계돼 있었다(`scheduler/tenant-fanout.ts` 가
  //   request 모드를 지원한다) — 게이트가 막아 한 번도 안 돈 것뿐이다.
  { key: "task-dispatch", intervalMs: TASK_TICK_MS, scope: "global",
    run: () => import("../node/task-scheduler.js").then((m) => m.tickTasksAllTenants()) },
  // 빌트인 앱 시딩(#1780) — 부팅 스텝 `seed-builtin-apps` 는 중앙 게이트웨이 모드에서
  //  테넌트를 만나지 못한다: 게이트웨이가 **한 번** 뜨고 요청마다 테넌트를 바꿔 단다.
  //  ⚠ 실측(2026-08-31): 테넌트 8개 중 **7개가 `org_app=0`** 이었고, 그래서 위 awaiting 알림이
  //   전이를 제대로 감지하고도 `notify-app-inactive` 로 **전부 거절**됐다(20분 denied 6 / notified 0).
  //   알림 로직은 멀쩡했고 **앱이 안 심겨 있었던 것**이다 — 고쳐야 할 곳이 한 칸 아래였다.
  //  ⚠ 반드시 **테넌트 스코프**다 — 전역으로 달면 딱 한 테넌트만 앱을 받는다.
  { key: "builtin-app-seed", intervalMs: SIX_HOURS_MS,
    run: () => import("../apps/seed.js").then((m) => m.seedBuiltinApps()) },
  // 기본 에이전트(#6666) — 에이전트 기록이 켜진 워크스페이스에 정식 «리브» 가 아직 없으면 하나 세운다(이 기능보다 먼저 켠 곳 · 켤 때 관리자가 없던 곳).
  //  꺼진 워크스페이스는 스위치 조회 한 번, 이미 있는 곳은 조회 두 번으로 끝난다. 동시에 돌아도 하나만 생긴다(v6/record/default-agent.ts).
  //  ⚠ 테넌트 스코프 — 에이전트는 그 워크스페이스 것이다(RLS). 셀프호스트도 같은 정의로 돈다(housekeeping).
  { key: "default-agent", intervalMs: TEN_MIN_MS, housekeeping: true,
    run: () => import("../v6/record/default-agent.js").then((m) => m.sweepDefaultAgent()) },
  // 기본 앱의 정비(#6744) — 앱마다 10분에 한 번 자기 일을 맞춘다(증류 앱은 담당 에이전트를 세우고 업무에 잇는다). 할 일이 없으면 조회 한두 번이다.
  //  기본 에이전트 다음에 둔다. ⚠ 테넌트 스코프 — 앱의 표도 그 워크스페이스 것이다(RLS). 셀프호스트도 같은 정의로 돈다(housekeeping).
  { key: "app-upkeep", intervalMs: TEN_MIN_MS, housekeeping: true,
    run: () => import("../apps/builtin-servers.js").then((m) => m.emitToApps("workspace.upkeep", null)).then(async () => { await (await import("../node/app-task.js")).closeLostAppTasks(); }) },
  // 쓰지 않는 수집기 빈 칸 정리(#6533) — CP 프로비저너가 새 워크스페이스마다 심는 «토큰 붙여넣기» 칸(슬랙 · 노션)은 가져오기 연결로 리브가 수집기를
  //  만든 뒤에는 할 일이 없는데, 남으면 수집기 설정에 «직접 만듦 · 토큰을 넣어 주세요» 로 서서 가져오기 화면(«모으는 중»)과 말이 갈린다.
  //  슬랙 켜기가 그 자리에서 치우고, 이 정비는 그 전에 연결한 워크스페이스와 노션의 남은 칸을 줍는다. 손대지 않은 칸만 지운다(org/collector-shells.ts).
  //  지울 것이 없으면 조회 한 번이다. ⚠ 테넌트 스코프 — 수집기는 그 워크스페이스 것이다(RLS). 셀프호스트도 같은 정의로 돈다(housekeeping).
  { key: "collector-shell-prune", intervalMs: SIX_HOURS_MS, housekeeping: true,
    run: () => import("../org/collector-shells.js").then((m) => m.pruneUntouchedShells()) },
  // 묶음 보정(#1631, 2026-09-14) — 처음 설정을 끝냈는데 묶음이 0개로 남은 워크스페이스를 한 번 채운다(실측 lively-agent-2-6a84).
  //  워크스페이스마다 결론이 나면 그 프로세스에선 다시 안 본다(group-backfill.ts) — 주기는 그 한 번이 늦지 않을 정도면 된다.
  //  ⚠ 테넌트 스코프 — 묶음·카테고리·구성원 전부 그 워크스페이스 것이다.
  { key: "category-group-backfill", intervalMs: TEN_MIN_MS,
    run: () => import("../org/liv/group-backfill.js").then((m) => m.backfillCategoryGroups()) },
  // 로그인 판 정리(#4067) — 사람이 떠났거나 응답이 끊긴 CP 로그인 판을 멈추고, 끝난 판의 폴더를 치운다
  //  (상민님 2026-09-17: «끝나거나 오래 진행이 없으면 꺼서 CP 에 남기지 말 것»). 판 자신의 박동도 요청이라
  //  판이 도는 한 이 정비가 깨어난다. 판이 없는 배포(셀프호스트)에선 그 함수가 곧바로 돌아간다.
  //  ⚠ 테넌트 스코프 — 작업 행은 RLS 로 그 워크스페이스 것만 보인다.
  { key: "login-job-reap", intervalMs: META_HEAL_SWEEP_MS,
    run: () => import("../terminal/login-job.js").then((m) => m.sweepLoginJobs()) },
  // 작업 컨테이너 감시(#4490 앱 v2-11) — 대기 초과 · 시작 못 함 · 판 무응답 · 시간 초과를 끝내고, 끝났는데 안 걷은 작업을 걷고, 자리가 나면 띄운다.
  //  ⚠ 컨테이너를 걷는 정비다(하네스 종료 규칙 다음 두 번째 예외 · [G4c]) — 그러나 걷는 것은 이 흐름이 띄운 `job-` 컨테이너뿐이고
  //   (service.reapJob 의 JOB_SESSION_ID_RE), 사람 세션(`box-`)엔 닿지 않는다. 작업 컨테이너의 수명 주인은 이 흐름이다(#4490).
  //  사람이 아무도 없어도 돈다: CP 가 60초마다 테넌트를 부르고, 도는 작업의 판은 5초마다 박동한다(둘 다 요청이라 이 정비를 깨운다).
  //  ⚠ 테넌트 스코프 — 작업 행은 RLS 로 그 워크스페이스 것만 보이고, 동시 상한도 워크스페이스마다다.
  //  #5082 — 셀프호스트 실행면(LIVELY_AGENT_JOBS=docker · host)도 이 감시가 끝내고 걷는다 → 하우스키핑에도 건다(housekeeping).
  { key: "agent-job-sweep", intervalMs: STOP_RULE_SWEEP_MS, housekeeping: true,
    run: () => import("../agent-jobs/live.js").then(async (m) => (await import("../agent-jobs/service.js")).sweepAgentJobs(await m.liveAgentJobDeps())) },
  // 작업 기록 보존 정리(#4828 앱 v2-29) — 끝났고 걷은 작업 행을 보존 기간(agent_job_policy.keep_days · 기본 90일 · 0 = 무기한)이 지나면 행째 지운다.
  //  일 단위 보존이라 6시간이면 넉넉하다(세션 기록 정리 session-log-reap 과 같은 박자). 한 판에 1,000 행씩 10 판까지 — 더 밀리면 다음 정비가 잇는다.
  //  DB 행만 지운다(컨테이너 · 토큰은 감시 agent-job-sweep 이 먼저 걷는다 — 걷기 전 행은 지우지 않는다). 보존 기간을 못 읽으면 이 정비만 실패한다.
  //  ⚠ 테넌트 스코프 — 작업 행도 보존 기간 설정도 그 워크스페이스 것이다(RLS). #5082 — 하우스키핑에도 건다(위 감시와 짝).
  { key: "job-record-prune", intervalMs: SIX_HOURS_MS, housekeeping: true,
    run: () => import("../agent-jobs/live.js").then(async (m) => (await import("../agent-jobs/service.js")).pruneAgentJobRecords(await m.liveAgentJobDeps())) },
  // 대화 실행 정비(#6667) — 게이트웨이가 죽어 놓친 일을 잇는다: 줄 선 실행 띄우기 · 끝난 작업 맞추기 · 답을 기다리는 기한 · 못 보낸 사건 다시 보내기.
  //  작업 감시(agent-job-sweep) 뒤에 둔다 — 그 감시가 끝낸 작업을 같은 판에서 맞춘다. 파괴적 동작 없음(DB 행 · 작업 멈추기 요청만). ⚠ 테넌트 스코프(RLS).
  { key: "agent-run-sweep", intervalMs: STOP_RULE_SWEEP_MS, housekeeping: true,
    run: () => import("../agent-runtime/live.js").then(async (m) => (await m.agentRuntime()).sweep()) },
  { key: "agent-run-prune", intervalMs: SIX_HOURS_MS, housekeeping: true,
    run: () => import("../agent-runtime/store.js").then((m) => m.pruneRuntime()) },
  // 앱 AI 실행 정비(#4488 앱 v2-9) — 작업 컨테이너에 붙은 열린 실행을 작업 상태에 맞추고(결과 형식 판정 · 재시도), 게이트웨이가 죽어 끝맺지 못한 단발(프록시)
  //  실행을 끝낸다. 파괴적 동작 없음(DB 행만). ⚠ 테넌트 스코프 — 실행 행은 RLS 로 그 워크스페이스 것만 보인다.
  //  #5082 — 하우스키핑에도 건다: 셀프호스트도 단발(프록시) 실행이 돌고(끝맺지 못한 행을 닫는 길이 이것뿐) 박스 위 작업에 붙은 실행을 맞춘다.
  { key: "ai-run-sweep", intervalMs: STOP_RULE_SWEEP_MS, housekeeping: true,
    run: () => import("../ai-runs/live.js").then(async (m) => (await import("../ai-runs/service.js")).sweepAiRuns(await m.liveAiRunDeps())) },
  // 앱 백그라운드 작업 감시(#4486 앱 v2-7) — 대기 초과 · 부른 뒤 시작 없음(다시 부름) · 박동 없음 · 시간 초과를 끝내고, 자리가 나면 기다린 작업을 함수에 비동기로 부른다.
  //  파괴적 동작 없음(DB 행 · 함수 부르기만 — 함수 안에서 도는 작업을 멈추지는 못한다). 사람이 없어도 돈다(CP 가 60초마다 테넌트를 부르고, 도는 작업의
  //  검사 층이 20초마다 박동한다 — 둘 다 요청이라 이 정비를 깨운다). ⚠ 테넌트 스코프 — 작업 행은 RLS 로 그 워크스페이스 것만 보이고, 동시 상한도 워크스페이스마다다.
  { key: "app-job-sweep", intervalMs: STOP_RULE_SWEEP_MS,
    run: () => import("../apps/app-jobs.js").then((m) => m.sweepAppJobs()) },
  // 앱 백그라운드 작업 기록 보존(#4486) — 끝난 지 job_keep_days(기본 30일 · 관리자 조정)가 지난 작업 행(결과에 앱 데이터가 실린다)을 행째 지운다.
  //  일 단위라 6시간이면 넉넉하다. 보존 기간을 못 읽으면 이 정비만 실패한다(지우지 않는다).
  //  ⚠ 테넌트 스코프 — 작업 행은 그 워크스페이스 것이다(RLS).
  { key: "app-job-prune", intervalMs: SIX_HOURS_MS,
    run: () => import("../apps/app-jobs.js").then((m) => m.pruneAppJobRecords()) },
  // 앱 서버 동기 부르기 기록(#5053 앱 v2-42 — 앱이 선언한 MCP 도구) — 게이트웨이가 끝맺지 못한 부르기(답을 기다리다 교대 · 재시작)를 닫고,
  //  끝난 지 7일(CALL_KEEP_DAYS)이 지난 행을 지운다. 돌기 신원은 그 전에도 수명 판정이 막는다 — 이것은 기록 정리다. DB 행만(파괴적 동작 없음).
  //  ⚠ 테넌트 스코프 — 부르기 행은 그 워크스페이스 것이다(RLS).
  //  자가호스팅(#4487 · #5102)이 이 기능의 주 사용처라 하우스키핑에도 건다(housekeeping) — 함수 실행면을 부르지 않는 DB 정비라 실행면과 무관하다.
  { key: "app-call-sweep", intervalMs: TEN_MIN_MS, housekeeping: true,
    run: () => import("../apps/app-server-call.js").then((m) => m.sweepAppCalls()) },
  // 다리(#1782 슬랙 다리 → 공통 다리) — 켜진 슬랙 다리마다 이 프로세스가 소켓 모드 연결을 하나 쥐게 맞춘다(없으면 붙이고 · 꺼졌으면 내리고 · 금고의 토큰이
  //  바뀌면 다시 붙인다). 웹훅 다리는 쥔 받는 쪽의 행만 새로 고친다(받는 쪽은 첫 요청 때 생긴다). 연결은 프로세스 메모리에 있어 게이트웨이가 다시 뜨면 이 정비가
  //  다시 붙인다(셀프호스트 30초 안 · 매니지드는 그 워크스페이스의 다음 요청 — CP 틱은 깨어 있는 워크스페이스에만 5분마다). 다리가 없는 워크스페이스는 조회 한 번이다.
  //  ⚠ 테넌트 스코프 — 다리 · 한 번만 넘기기 기록은 그 워크스페이스 것이고(RLS), 받는 쪽의 이벤트 처리는 이 정비가 돌던 테넌트로 감싼다(org/bridge/core.ts).
  //  housekeeping 표시 — 셀프호스트(사내 IP 로 막아 둔 고객사 게이트웨이가 주 사용처)는 boot/housekeeping 이 같은 정의 · 같은 주기로 돌린다.
  { key: "bridge", intervalMs: STOP_RULE_SWEEP_MS, housekeeping: true,
    run: () => import("../org/bridge/manager.js").then((m) => m.reconcileBridges()) },
  // 대화 검색 색인(#4517) — 중앙 세션 기록에서 사람 말·AI 말을 풀어 ⌘K 가 찾을 표(session_msg)에 담는다. 밀린 세션을 최근 것부터.
  //  ⚠ 테넌트 스코프 — 세션 기록도 색인도 그 워크스페이스 것이다(RLS). 같은 테넌트의 판이 겹치면 뒤 판은 그냥 돌아간다.
  { key: "conv-index", intervalMs: CONV_INDEX_SWEEP_MS,
    run: () => import("../v6/conv-index-store.js").then((m) => m.sweepConvIndex()) },
  // 세션 요약 카드(#4530 검색 품질 «뜻으로 찾기») — 대화 색인이 나아간 세션의 카드(사람이 한 말을 모은 글)를 다시 만들고 임베딩
  //  대기로 돌린다. 세션을 뜻으로 찾는 재료다. ⚠ 테넌트 스코프 — 카드도 그 워크스페이스 것이다(RLS).
  { key: "session-card", intervalMs: CONV_INDEX_SWEEP_MS,
    run: () => import("../v6/session-card-store.js").then((m) => m.sweepSessionCards()) },
  //  ⚠ **`reapIdleSessions`(#1059 F)는 일부러 빼 뒀다** — tmux 세션을 **죽인다.** 정책 기본이 0(끔)이라
  //   당장은 no-op 이지만, 파괴적 동작을 이 표에 얹는 것은 #2148(매니지드 유휴 회수)의 판단이다.
  //   그 짝인 위 백필은 올린다 — 원래 주석이 "회수 **전에** 백필한다"고 못 박았고 백필 자체는 안전하다.
  // 하네스 종료 규칙(#4695 T5) — 완료+안 봄 N분(3) · 질의+안 봄 M분(60) 이면 하네스를 끈다(쪽지를 남기고 tmux 종료 — 행 보존).
  //  ⚠ 위 «파괴적 동작은 이 표에 얹지 않는다» 의 예외다 — 그 판단의 주인(프로젝트 #4690 «세션 회수·복구 재설계», 상민님 2026-10-15 규칙 확정)이
  //   이 규칙을 정했고, 이 규칙의 시계는 분 단위라 CP 틱(5분)만으로는 N=3 이 3~8분이 된다. 판정은 «모르면 안 끈다» 로 닫혀 있다
  //   (관측 못 한 행 · 보는지 모름 · 예약 모름 · 프로세스 판정 실패 · 끄기 직전 화면이 바뀜 — session-stop-rule.ts 머리말).
  //  ⓘ 요청이 없는 테넌트를 위해 그 모듈이 다음 마감에 스스로 깨운다(armStopTimer) — 이 표는 «요청이 올 때 한 판 더» 다.
  //  ⚠ 테넌트 스코프 — 세션 목록·장부·얼굴 줄 전부 그 워크스페이스 것이다.
  { key: "session-stop-rule", intervalMs: STOP_RULE_SWEEP_MS,
    run: () => import("./session-stop-rule.js").then((m) => m.sweepSessionStopRule()) },
  // 원격 PC 하네스 종료 규칙(#5043) — 위 규칙을 구성원이 연결한 컴퓨터(노드)의 세션에도. 컴퓨터마다 켜고(기본 꺼짐) 분을 정한다(org_node.stop_rule).
  //  ⚠ 위와 같은 파괴적 예외의 같은 판단(그 규칙의 주인 #4690 의 후속 #5043 — 상민님 2026-10-27 «원격 PC 도 매니지드처럼»). 판정은 «모르면 안 끈다» 로
  //   닫혀 있다(그 PC 터미널 클라이언트를 못 가르면 그 컴퓨터를 통째로 건너뜀 · 다시 열 수 없는 세션 제외 — node-stop-rule.ts 머리말).
  //  ⓘ 컴퓨터마다 RPC 를 묻는 판이라 1분 — 시계(기본 30분)엔 넉넉하다. 마감 깨움은 그 모듈이 스스로 건다.
  //  ⚠ 테넌트 스코프 — 노드 스냅샷·장부·정책 전부 그 워크스페이스 것이다.
  { key: "node-stop-rule", intervalMs: NODE_STOP_RULE_SWEEP_MS,
    run: () => import("./node-stop-rule.js").then((m) => m.sweepNodeStopRule()) },
  // 연결 도우미 닫기(#5999) — 연결이 끝난 뒤 일도 물음도 없이 10분 조용한 «연결 도우미» 세션을 닫는다(보관 — 행 · 대화 기록 보존).
  //  ⚠ 위 «파괴적 동작은 이 표에 얹지 않는다» 의 넷째 예외다 — 판단의 주인은 상민님(2026-12-14 «연결 완료되면 바로 닫으면 안 됨? 리소스 아깝게»):
  //   연결이 끝난 도우미 컨테이너가 2시간째 «실행 중»(예약 1GB)이었다. 화면이 끝을 알면 화면이 곧바로 닫고(me_connect_close), 이 정비는 화면이
  //   없을 때(창을 닫았다 · 앱을 껐다 · 가져오기 밖에서 시작됐다)를 맡는다.
  //  ⚠ 닫는 것은 **그 사람의 도우미 기록(liv_profile.connect_helper)에 든 세션뿐**이다 — 일반 세션은 이 정비에 걸리지 않는다. 판정은 «모르면 안 닫는다»
  //   (일하는 중 · 백그라운드 · 예약 · 질문 · 열린 물음 · 대기 줄 · 방금 맡김 · 보는 중 · 관측 못 함 — connect-helper-close.ts 머리말).
  //  ⓘ 매니지드에서 실제로 도는 자리가 이 표다(하우스키핑 타이머는 매니지드에서 안 돈다). 셀프호스트 · registry 는 housekeeping 표시로 같은 정의가 돈다.
  //  ⚠ 테넌트 스코프 — 세션 목록 · 도우미 기록 · 장부 · 물음 전부 그 워크스페이스 것이다.
  { key: "connect-helper-close", intervalMs: CONNECT_HELPER_CLOSE_SWEEP_MS, housekeeping: true,
    run: () => import("./connect-helper-close.js").then((m) => m.sweepConnectHelperIdle()) },
  // 앱 폴더 주기 재조정(#4786) — 사건(붙이기 · 떼기 · 앱 끄기 · 동의 회수 …)으로 맞추다 실패한 세션(브로커 무응답 · 시간초과 · 노드 재기동)을
  //  다시 맞춘다. 대상 고르기 · 동시 수 · 고친 횟수는 apps/session-app-folders.ts 의 «주기 재조정» 절. 요약(대상 · 고침 · 실패 …)이 이 로그에 찍힌다.
  //  ⚠ 테넌트 스코프 — 세션 · 붙은 앱 · 맞춘 기록 전부 그 워크스페이스 것이고(RLS), 브로커 중계도 tenantSlug() 로 그 워크스페이스에 간다.
  { key: "app-folders", intervalMs: SWEEP_MIN_INTERVAL_MS,
    run: () => import("../apps/session-app-folders.js").then((m) => m.sweepAppFolders()) },
  // 워크스페이스 간 옮기기 배치 정리(#5458) — 적용하지 않고 둔 미리보기의 파일 바이트(잠긴 파일이면 풀린 사본)를 하루 뒤 비우고,
  //  멈춘 적용·되돌리기를 «일부만 들임» 으로 내린다. 옮기기 화면·API 를 열 때도 돌지만 아무도 다시 안 열면 올린 파일이 DB 에 남는다.
  //  ⚠ 테넌트 스코프 — 배치 행이 그 워크스페이스 것이다(RLS). DB 행만 바꾼다(파괴적 동작 없음 — 들인 지식은 건드리지 않는다).
  //  housekeeping 표시 — 셀프호스트 · registry 에서도 boot/housekeeping 이 같은 정의 · 같은 주기로 워크스페이스마다 돌린다(#5082).
  { key: "transfer-housekeeping", intervalMs: TEN_MIN_MS, housekeeping: true,
    run: () => import("../transfer/apply.js").then((m) => m.transferHousekeeping()) },
];

//  ⚠ 인메모리다. 게이트웨이가 재기동하면 비는데, **그게 맞다**: 재기동이야말로 배달 루프를 죽여
//   좀비를 만드는 사건이므로, 재기동 직후 첫 요청이 곧바로 쓸어야 한다.
//  키는 `<정비>:<테넌트>` — 정비끼리도, 테넌트끼리도 서로의 시계를 건드리지 않는다.
const lastSweep = new Map<string, number>();
const nextCheck = new Map<string, number>();

/** 테스트용 — 디바운스 상태를 비운다. */
export function resetSweepDebounce(): void { lastSweep.clear(); nextCheck.clear(); }

/** 관측용(읽기 전용) — 지금까지 슬롯을 가져간 `<정비>:<테넌트>` 들. "아무도 안 쓸렸다"를 볼 수 있어야
 *  '컨텍스트 없으면 무동작'을 실제로 검증할 수 있다(대상 하나만 보면 늘 참이라 아무것도 못 잡는다). */
export function sweptKeys(): string[] { return [...lastSweep.keys()]; }

/** 관측용(읽기 전용) — 그 슬롯을 **언제** 가져갔나. 키 목록만으로는 "다시 돌았다"를 볼 수 없어,
 *  미들웨어가 정비별 주기를 실제로 쓰는지 검증할 수 없다(실측: 그 구멍이 변이를 통과시켰다). */
export function sweptAt(jobKey: string, tenantId: string, scope: "tenant" | "global" = "tenant"): number | undefined {
  return lastSweep.get(scope === "global" ? `${jobKey}:*` : `${jobKey}:${tenantId}`);
}

/** 이 (정비, 테넌트) 를 지금 돌려야 하나(그렇다면 시각을 찍는다). 순수하지 않지만 판정과 기록이
 *  원자적이어야 동시 요청 둘이 같은 정비를 두 번 돌리지 않는다(node 는 단일 스레드라 안 쪼개진다). */
export function shouldSweep(jobKey: string, tenantId: string, now: number, intervalMs: number,
                            scope: "tenant" | "global" = "tenant"): boolean {
  //  ⚠ 전역 정비는 **테넌트를 안 탄다** — 어느 테넌트의 요청이 깨우든 주기당 한 번만 돌아야 한다.
  //   테넌트를 키에 넣으면 테넌트 수만큼 같은 전량 작업이 중복된다.
  const k = scope === "global" ? `${jobKey}:*` : `${jobKey}:${tenantId}`;
  const prev = lastSweep.get(k);
  if (prev !== undefined && now - prev < intervalMs) return false;
  lastSweep.set(k, now);
  return true;
}

/**
 * 요청에 얹은 테넌트 정비 (#2246).
 *
 *  ── 왜 필요한가 ──
 *  요청별 테넌시(매니지드)에서는 `boot/housekeeping` 이 `gate:"scheduler"` 스텝을 **아예 안 돌린다**.
 *  그 판단은 옳다(요청 밖엔 테넌트 컨텍스트가 없어 `42704` 로 매 tick 실패한다). 그런데 그 스텝들 안에
 *  *누군가는 해야 하는 일*이 들어 있었다 — 아웃박스 회수·청소, 그리고 대기 알림.
 *
 *  ── 왜 이게 "누구의 것인지 모르는 정리"가 아닌가 ──
 *  housekeeping 머리말이 거부한 것은 *요청 서버가 **임의로 한 테넌트를 골라** 돌리는 것*이다.
 *  여기서는 고르지 않는다 — **요청이 어느 테넌트인지 말해준다.** 그리고 컨텍스트 안에서 부르면
 *  DB 는 RLS 가, tmux 는 중계가 그 테넌트로 스코프한다. 그래서 새 함수를 만들지 않고 있던 것을 그대로 부른다.
 *
 *  ⓘ 무인 케이스도 덮인다 — CP 가 60초마다 모든 테넌트를 돌며 게이트웨이를 부른다(`control/idle.ts`).
 *   사람이 아무것도 안 만져도 그 호출이 곧 요청이라 정비가 돈다(실측: 7개 테넌트가 5~6분 간격으로 규칙적).
 */
export function outboxRequestSweepMiddleware(env: NodeJS.ProcessEnv = process.env): RequestHandler {
  return (req, _res, next) => {
    //  ⚠ 요청을 늦추지 않는 방법은 "next() 를 먼저 부르기"가 **아니다** — 그러면 하류가 동기 예외를
    //   던졌을 때 이 아래가 아예 안 돈다(express 함정). 여기 동기 코드는 Map 조회 몇 번뿐이고 실제
    //   작업은 `void ...` 뒤라 어차피 블로킹하지 않는다. 그러니 **판정→발사→next()** 로 둔다.
    try { maybeSweep(env, req.method === "POST" && req.path === "/api/ops/housekeeping/tick"); }
    catch (err) { logger.warn({ err }, "정비: 스윕 판정 실패(비치명)"); }
    next();
  };
}

// web.ts의 관리 서버 틱이 직접 수행하는 세 단계. 자동화 휴면 중에도 실행된다.
// 이 요청에서는 중복 실행과 주기 차감 모두 생략한다. 일반 요청의 짧은 주기는 유지한다.
const handledByTick = new Set(["session-state-backfill", "session-stop-rule", "node-stop-rule"]);

/** 판정하고, 돌 차례인 정비를 **기다리지 않고** 던진다. 정비끼리 독립이다 — 하나가 터져도 나머지는 돈다. */
function maybeSweep(env: NodeJS.ProcessEnv, housekeepingTick: boolean): void {
  // ⚠ 이 판정이 거짓이면 하우스키핑이 스스로 돈다 — 여기서 또 돌면 **이중**이다.
  if (!requestScopedTenancy()) return;
  const t = currentTenant();
  if (!t) return; // 컨텍스트 없음(테넌트 무관 경로) — 쓸 대상이 특정되지 않는다.
  const now = Date.now();
  // 다음 주기까지는 전체 정비표와 환경변수를 다시 읽지 않는다. 관리 틱은 세 단계를
  // 건너뛰므로 일반 요청의 다음 확인 시각을 뒤로 밀지 않는다.
  if (now < (nextCheck.get(t.id) ?? 0)) return;
  let next = Infinity;
  const due: SweepJob[] = [];
  for (const job of SWEEP_JOBS) {
    if (housekeepingTick && handledByTick.has(job.key)) continue;
    const interval = jobIntervalMs(job, env);
    if (needsIndexCheck(job.key, now) && shouldSweep(job.key, String(t.id), now, interval, job.scope ?? "tenant")) due.push(job);
    const last = sweptAt(job.key, t.id, job.scope);
    next = Math.min(next, last === undefined || last + interval <= now ? now + interval : last + interval);
  }
  if (!housekeepingTick && Number.isFinite(next)) nextCheck.set(t.id, next);
  if (!due.length) return;
  void dispatchSweeps(due, (job) => {
    //  컨텍스트 **안**에서 부른다 — 여기서 등록한 then 체인은 AsyncLocalStorage 저장소를 그대로
    //  물려받는다(enqueue→deliverLoop 가 이미 같은 원리로 돈다).
    void runSystemWork(job.scope === "global" ? "*" : t.id, job.key, () => checkIndexWork(job.key, job.run)
      //  ⚠ **정비가 돌려준 것을 함께 찍는다.** "돌았다"만 찍으면 «돌았는데 아무것도 안 했다» 와
      //   «돌았지만 볼 게 없었다» 가 로그에서 같아 보인다 — 그 구별이 없어서 이 스윕이 죽어 있던 걸
      //   이틀 몰랐다. 결과가 객체면 그대로 펼쳐 찍고, void 면(예: resumeOutbox) 그냥 돌았다고만 찍는다.
      .then((r) => logger.info(
        { tenant: t.slug, job: job.key, scope: job.scope ?? "tenant", ...(r && typeof r === "object" ? r : {}) },
        "정비: 요청에 얹은 테넌트 스윕")))
      .catch((err) => logger.warn({ err, tenant: t.slug, job: job.key },
        "정비: 테넌트 스윕 실패(비치명 — 다음 요청이 다시 시도)"));
  }).catch((err) => logger.warn({ err, tenant: t.slug }, "정비: 스윕 시작 실패"));
}

/** 주기 오버라이드(운영 중 조정용). 잘못된 값은 조용히 기본값으로 — 정비가 설정 오타로 멈추면 안 된다.
 *  ⚠ `Number("")` 는 **0** 이다(NaN 이 아니다) — 그래서 유한성만 보면 빈 문자열이 "주기 0" 으로 통과한다.
 *   양수 검사가 그 구멍을 막는다. 내보내는 이유는 이 정책을 그 자리에서 검증하기 위해서다.
 *  ⓘ 오버라이드 env 는 정비마다 따로다(`LIVELY_SWEEP_MS_<KEY>`) — 하나로 묶으면 30초와 5분이 같이 움직인다. */
export function jobIntervalMs(job: SweepJob, env: NodeJS.ProcessEnv): number {
  const name = `LIVELY_SWEEP_MS_${job.key.replace(/-/g, "_").toUpperCase()}`;
  const raw = Number((env[name] || "").trim());
  return Number.isFinite(raw) && raw > 0 ? raw : job.intervalMs;
}
