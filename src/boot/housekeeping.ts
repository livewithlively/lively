// 부팅 하우스키핑(#1313 R17) — app.listen 콜백의 ~120줄 .then 체인을 이름 있는 스텝 선언 배열로 승격.
//  실행 순서 = 배열 순서 그대로(종전 .then 체인과 동일). 각 스텝의 원문 주석은 스텝 선언 위로 이사.
//  게이트 2종:
//   · gate:'scheduler' — LIVELY_NO_SCHEDULER=1 이면 건너뜀(단일 프로세스 전제 하우스키핑). 판정은 schedulerEnabled() 한 곳
//     (종전 index.ts 인라인 if 6곳을 단일화).
//   · DB_BOOT_STEPS 전체 — ITEMS_DATABASE_URL 없으면 체인 자체를 돌리지 않는다(종전 if 블록과 동일).
import type express from "express";
import type { Server } from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { BearerVerifier } from "../auth/bearer.js";
import { registryModeActive } from "../org/tenancy/state.js";
import { autoActivateWorkspaceRegistry } from "../org/tenancy/activate.js";
import { syncPrimaryWorkspaceName } from "../org/tenancy/registry.js";   // #5524 — 기본 워크스페이스 이름 맞추기
import { getOrgProfile } from "../org/store/profile.js";
import { itemsPool, statementTimeoutFromEnv } from "../db/client.js";
import { reapDeviceAuth } from "../org/auth/device-auth.js";
import { reapOAuth } from "../org/store/oauth.js";
import { reapEndedSessionTokens } from "../auth/sessions.js";
import { initAllSchemas } from "./schemas.js";
import { ensureSelfRls } from "../db/self-rls.js";
import { seedDefaultContent } from "../org/delivery/seed-content.js";
import { seedBuiltinApps } from "../apps/seed.js";
import { armWorkerRecovery } from "../apps/worker-service.js";
import { armMemberDeactivationHook } from "../apps/member-deactivation.js";
import { armNodeSessionDiscovery } from "../terminal/node-session-state.js";   // #2022 — 노드가 직접 띄운 세션도 desired-state 에 남긴다
import { sweepGhostSessionInstances } from "../apps/instance-janitor.js";
import { runAutoBackfillSweep } from "../v6/embedding-backfill.js";
import { registerTerminal } from "../terminal/routes.js";
import { liveAttachCount, scanAttachProcs } from "../terminal/terminal-pty.js";
import { selfPtmxFdCount } from "../terminal/host-pty.js";
import { setupNodeUpgrade, hydrateNodeStates } from "../node/registry.js";
import { setupPreviewWsUpgrade } from "../preview/ws-proxy.js";
import { startTaskScheduler, armTaskDoneHook, armNodeHelloRewatch, armNodeActionDefaults } from "../node/task-scheduler.js";
import { backfillMarkerSync, backfillSharedGroupWrite } from "../project/project-fs.js";
import { startScheduler } from "../scheduler/index.js";
import { scheduleSelfHosted } from "../scheduler/system-sweeps.js";   // #2479 — 주기 정비의 워크스페이스 순회(#2418 기계 재사용)
import { ensureStateDirs, stateRoot } from "../ops/state-dir.js";
import { roots, sharedRoot } from "../terminal/terminal-sessions.js";
import { startLogJanitor } from "../ops/log-janitor.js";
import { startCallLogPrune, pruneCallLogByPolicy } from "../org/policies/call-log-prune.js";
import { effectiveStoragePolicy, diskThresholds } from "../org/policies/storage-policy.js";
import { loadStoragePolicy, loadCallLogPolicy } from "../org/policies/runtime-loaders.js";
import { getRuntimeConfig } from "../org/store.js";
import { reapSessionLogs, backfillSessionTitles } from "../v6/session-log-store.js";
// #1059 F 유휴 회수(테넌트 · 순회 대상) + #1220 압박 회수(박스 전역 · 스스로 순회). 정책 0=끔 기본.
import { reapIdleSessions, reapPressureSessions } from "../sessions/session-reaper.js";
import { sweepAwaitingNotifications } from "../sessions/awaiting-notifier.js"; // #1891 — 세션이 답을 기다리게 되면 알림
import { backfillSessionStates } from "../sessions/session-state-backfill.js"; // #1059 F 후속 — 레코드 없는 라이브 세션에 desired-state 미러
import { ensureSharedCache } from "../ops/build-cache.js";
import { startBoxWatch } from "../ops/box-watch.js";
import { traceSessionSweep } from "../ops/gateway-monitor.js";
import { startCronWatch } from "../ops/cron-watch.js";
import { startOutboxWatch } from "../ops/outbox-watch.js";
import { sendBoxAlert, primeAlertCache } from "../ops/alerts.js";
import { pingDb } from "../ops/health.js";
import { recoverOrphanConnectorRuns } from "../connectors/run-tracker.js";
import { migrateConnectorsToCollectors } from "../org/store/collectors.js"; // #1419 T1 — 레거시 커넥터 → 수집기 승격(멱등)
import { logger } from "../log.js";
import { markSchemaBoot, markSchedulerBoot, schemaBootPhase } from "./boot-state.js";   // #2578 — /readyz 의 schema 신호(설치 스크립트 wait_ready 가 본다)

// 스케줄러 게이트 단일 판정(#1313 R17) — 종전 인라인 `process.env.LIVELY_NO_SCHEDULER !== "1"` 6곳을 한 곳으로.
//  배경(왜 게이트인가)은 'scheduler' 스텝 원문 주석 참조.
const schedulerEnabled = (): boolean => process.env.LIVELY_NO_SCHEDULER !== "1";
import { appServerHostKind } from "../apps/app-server-config.js";

// ── registry 모드 스키마 초기화 자식(#1750 S1) — 소유자 자격으로 DDL 을 치는 별도 프로세스. ──
//  이 프로세스(앱 role)는 스키마를 소유하지 않는다. 자식은 boot/schema-init-child.js 를 소유자 DSN 으로
//  실행한다: initAllSchemas → ensureSelfRls → ensureTenantPolicies(새 코어 릴리스의 신규 테이블도 정책을
//  갖고 태어난다 — 이게 없으면 새 테이블은 전 워크스페이스에 보인다). stdio 상속 = 스키마 로그가 부팅
//  로그에 그대로 실린다(종전 in-process 와 같은 가시성).
/** 스키마 자식이 마이그레이션 한 문장에 허용하는 서버 쪽 상한(ms) — 운영자가 게이트웨이 문장 상한을 켰을 때만 쓴다. */
export const SCHEMA_STATEMENT_TIMEOUT_MS = 10 * 60_000;

/**
 * 스키마 자식의 env — 소유자 DSN 과 문장 상한.
 *  LIVELY_DB_SCHEMA_STATEMENT_TIMEOUT_MS 를 0 이상의 정수로 주면 그 값이다. 안 줬으면 부모의 문장 상한(db/client 와 같은 규칙,
 *  기본 끔)이 켜져 있을 때만 10분이고 꺼져 있으면 0 — 게이트웨이가 문장 상한을 켜지 않았으면 마이그레이션에도 새 상한을 걸지 않는다.
 */
export function schemaChildEnv(parent: NodeJS.ProcessEnv, ownerDsn: string): NodeJS.ProcessEnv {
  const raw = (parent.LIVELY_DB_SCHEMA_STATEMENT_TIMEOUT_MS ?? "").trim();
  const n = Number(raw);
  const schemaMs = raw !== "" && Number.isInteger(n) && n >= 0 ? n
    : statementTimeoutFromEnv(parent) > 0 ? SCHEMA_STATEMENT_TIMEOUT_MS : 0;
  return { ...parent, ITEMS_DATABASE_URL: ownerDsn, LIVELY_DB_STATEMENT_TIMEOUT_MS: String(schemaMs) };
}

function runSchemaInitChild(): Promise<void> {
  const ownerDsn = (process.env.LIVELY_OWNER_DATABASE_URL || "").trim();
  if (!ownerDsn) return Promise.reject(new Error("LIVELY_OWNER_DATABASE_URL 이 없습니다 — tenancy-env 배선이 깨졌습니다"));
  const env = schemaChildEnv(process.env, ownerDsn);
  delete env.LIVELY_TENANT_BINDING; delete env.LIVELY_TENANCY_MODE; delete env.LIVELY_OWNER_DATABASE_URL;
  const entry = fileURLToPath(new URL("./schema-init-child.js", import.meta.url));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry], { env, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => code === 0 ? resolve()
      : reject(new Error(`스키마 초기화 자식 실패(exit ${code}) — 소유자 DSN·정책 보장 로그를 확인하세요`)));
  });
}

/**
 * 이 프로세스가 **여러 워크스페이스를 요청별로** 서비스하는가(#1437 v1 5단계).
 *
 * ★★ 그런 프로세스에서는 부팅 하우스키핑을 **돌리면 안 된다.** 이 스텝들은 전부 "이 프로세스의
 *  워크스페이스" 하나를 전제로 DB 를 만지는데, 요청 밖이라 테넌트 컨텍스트가 없다. 그러면
 *  `42704 unrecognized configuration parameter "app.tenant_id"` 로 매 tick 실패한다
 *  (실측: 시딩·로그 재니터·prune·위탁 스케줄러가 전부 그랬다).
 *
 *  조용히 넘기지 않고 **아예 안 도는** 것이 맞다: 워크스페이스마다 돌려야 하는 일이고, 그건
 *  요청 서버가 아니라 **별도 러너**의 몫이다. 여기서 억지로 한 테넌트를 골라 돌리면
 *  "누구의 것인지 모르는 정리 작업"이 된다.
 *
 * 판정: 바인딩이 rls 인데 고정 테넌트가 없다 = 요청별 모드.
 *
 * ⓘ **밖으로 연 이유**(#2246): 이 판정이 참이면 스케줄러 스텝이 안 도는데, 그중 일부는 *누군가는*
 *  해야 하는 일이다(아웃박스 회수·청소). 그 대체 경로(`outboxRequestSweepMiddleware`)는 **이 판정이
 *  참일 때만** 돌아야 한다 — 아니면 하우스키핑과 이중으로 돈다. 그러니 그쪽이 이 함수를 직접 보는 것이
 *  맞다: "여기가 안 도니까 저기가 돈다"는 관계를 코드가 말하게 한다(주석으로만 두면 다음 사람이 못 본다).
 *
 * ⚠ registry(#1750 셀프호스트 다중 워크스페이스)는 **제외한다** — 같은 요청별 컨텍스트지만 폴백이
 *  다르다(컨텍스트 없음 = primary). 하우스키핑의 컨텍스트 밖 DB 작업은 전부 primary 의 일로
 *  떨어지며, 그게 종전 단일 워크스페이스와 동일 동작이다(하위호환의 핵심). 매니지드 request 모드의
 *  "누구의 것인지 모르는 정리 작업" 문제가 registry 에는 없다.
 */
export const requestScopedTenancy = (): boolean =>
  (process.env.LIVELY_TENANT_BINDING || "").trim().toLowerCase() === "rls"
  && !(process.env.LIVELY_TENANT_ID || "").trim()
  && !registryModeActive();

// 저장소·감사로그 정책 로더는 org/policies/runtime-loaders 로 수렴(#1313 R46 — terminal/sessions.ts 의 인라인
//  람다와 byte-identical 복붙이었다). index.ts 가 여기서 loadStoragePolicy 를 받아가므로 재수출로 표면을 유지한다.
export { loadStoragePolicy };

export type BootGate = "always" | "scheduler";
export interface BootContext {
  app: express.Express;
  server: Server;
  verifier: BearerVerifier;
}
/**
 * 이 스텝이 **테넌트별로** 의미가 있는가(#2452).
 *
 * ★ 왜 `gate` 만으로는 부족한가. `gate` 는 «스케줄러가 도는 배포인가»를 묻고, 이건 «테넌트마다
 *  한 번씩 필요한가»를 묻는다. 자가호스팅에서는 둘이 같은 말이었다 — 프로세스 하나가 테넌트
 *  하나였으니 «부팅 때 한 번»이 곧 «테넌트당 한 번»이었다.
 *  **중앙 게이트웨이 모드에서 그 둘은 갈라진다**: 프로세스가 한 번 뜨고 요청마다 테넌트를 바꿔 단다.
 *  그래서 `gate:"always"` 인 스텝조차 신규 테넌트를 **영영 못 만난다.**
 *
 * ⚠ 실측(2026-08-31): `seed-builtin-apps` 가 정확히 그랬다. `gate:"always"` 인데도 한 번도 안 돌아
 *  라이브 테넌트 8개 중 7개가 `org_app=0` 이었고, ai-session 알림이 전이를 감지하고도 전량 거절됐다.
 *  **`gate` 를 봐서는 안 보였다** — 게이트가 아니라 «부팅»이라는 단어가 문제였다.
 *
 * · `"global"`     — 테넌트 없이 의미가 선다(파일시스템·express 배선·공유 스키마·인메모리 arming).
 * · `"per-tenant"` — 테넌트 스코프 데이터를 만들거나 고친다. **매니지드에서 도달 경로가 따로 있어야 한다**
 *                    (요청 정비표 `SWEEP_JOBS` · CP 하우스키핑 틱 · 프로비저닝 중 하나).
 *                    그 경로가 없으면 `housekeeping-tenancy.test.ts` 가 막는다.
 */
export type BootTenancy = "global" | "per-tenant";

export interface BootStep {
  name: string;
  gate: BootGate;
  /** 미지정은 `"global"` 로 본다 — 새 스텝을 추가할 때 **테넌트별이면 반드시 명시**한다. */
  tenancy?: BootTenancy;
  run: (ctx: BootContext) => void | Promise<unknown>;
}

// ── listen 직후 동기 배선(DB 무관) — 종전 listen 콜백 본문 선두와 동일 순서·즉시 실행. ──
export const LISTEN_STEPS: BootStep[] = [
  // 런타임 쓰기 루트(#618) 보장 — 서비스 유저 소유 <cwd>/data 하위 디렉을 부팅 시 멱등 생성(스캐너 repos·notion-assets 등).
  //  DB 무관·비치명이라 스키마 체인 밖에서 즉시. 개별 기능도 각자 mkdir 하지만 여기서 '단일 지점' 보장(재발방지).
  { name: "state-dirs", gate: "always", run: () => { ensureStateDirs().catch((err) => logger.warn({ err }, "state dir ensure 실패(비치명)")); } },
  // 중앙 박스 도그푸드 — ttyd 터미널을 정문 뒤로 프록시(/terminal). server 핸들(upgrade)이 필요해 listen 후 배선.
  { name: "terminal-proxy", gate: "always", run: ({ app, server, verifier }) => registerTerminal(app, server, verifier) },
  // 분산 노드(#869) — 노드 에이전트의 아웃바운드 WSS(/node/ws) 수신. 노드는 포트를 열지 않는다(단일 정문 유지).
  { name: "node-upgrade", gate: "always", run: ({ server }) => setupNodeUpgrade(server) },
  // 프리뷰 WS 중계(#1541) — `/preview/<id>/…` 업그레이드를 그 환경으로 넘긴다. 업그레이드는 Express 를 통과하지
  //  않으므로 preview/routes.ts(라우트 핸들러)로는 원리적으로 못 받는다 → 프리뷰에서 웹터미널·노드 채널이
  //  **아무 응답 없이** 핸드셰이크 타임아웃 나던 자리. 위 두 핸들러 뒤에 둔다(shared-proxy 재-emit 이 그것들을 탄다).
  { name: "preview-ws", gate: "always", run: ({ server }) => setupPreviewWsUpgrade(server) },
  // ── 순수 배선(동기·DB 무접근) 둘 — **여기(LISTEN_STEPS)여야 한다.** 종전엔 DB_BOOT_STEPS 끝에 있었는데, 그 체인은
  //  요청별 테넌시(매니지드 중앙 게이트웨이)에서 **통째로 건너뛴다**(runBootHousekeeping · requestScopedTenancy 머리말).
  //  그래서 매니지드에선 둘 다 한 번도 걸린 적이 없었다(#4135 실측 2026-09-25: lively-46e3 의 발견(discovered) 행이
  //  9/1 이후 0건, 세션 토큰 되채우기도 0건 — 로그엔 «부팅 하우스키핑 건너뜀» 뿐). 둘 다 DB 를 안 만지고 컨텍스트도
  //  구독자가 불릴 때(노드 연결·멤버 요청)의 것을 쓰므로, 체인 밖 동기 배선 자리가 정확히 맞다.
  // 멤버 비활성 전이 훅(#1780 v2 §7-1, 설계 R2-O8) — 비활성/삭제되는 멤버의 앱 동의 회수 + 앱 세션 즉시 회수를
  //  members.ts 의 단일 슬롯에 건다. 요청이 들어오기 전에 걸려야 한다.
  { name: "member-deactivation-hook", gate: "always", run: () => { armMemberDeactivationHook(); } },
  // #2022 — 노드 상태 push 구독. 처음 보는 세션의 행을 적어, 노드가 꺼져도 그 세션이 목록에서 사라지지 않게.
  //  #4135 — 같은 구독이 «토큰 없는 살아 있는 노드 세션» 되채우기도 부른다. node-upgrade(노드 WS 수신) 뒤·동기라
  //  첫 스냅샷이 오기 전에 반드시 걸린다.
  { name: "node-session-discovery", gate: "always", run: () => { armNodeSessionDiscovery(); } },
  // #6097 — 원격 위탁 완료 보고(taskdone) 구독 + 노드 hello 때 running 위탁 재장전. 종전엔 startTaskScheduler(DB 체인 ·
  //  gate scheduler)에서만 걸려 요청별 테넌시(매니지드)에선 한 번도 안 걸렸다 — 원격 완료가 버려져 timeout 으로만 끝났다.
  //  위 두 줄과 같은 이유로 이 자리(동기·DB 무접근 배선 · node-upgrade 뒤)다. 단일 슬롯 대입이라 startTaskScheduler 가 다시 걸어도 무해.
  { name: "task-done-hook", gate: "always", run: () => { armTaskDoneHook(); armNodeHelloRewatch(); armNodeActionDefaults(); } },
];

// #2578 — 이 스텝까지 끝나면 «스키마가 섰다»: 마이그레이션(schemas)·정책(self-rls)·등록부 활성화(재기동 판정)가
//  다 지났다. 이 뒤(시딩·스케줄러·재니터)는 best-effort 라 거기서 던져도 /readyz 의 schema 는 ready 다 —
//  그 신호가 약속하는 것(마이그레이션 완료 · 곧 재기동하지 않음)은 이미 성립한다. 판정은 runBootHousekeeping.
export const SCHEMA_ESTABLISHED_AFTER_STEP = "workspace-registry";

/** 성공·실패가 /readyz 의 scheduler 상태가 되는 스텝. */
export const SCHEDULER_STEP = "scheduler";

// ── DB 부팅 직렬 체인(ITEMS_DATABASE_URL 필요) — 종전 .then 체인과 동일 순서. 스키마가 서기 전 스텝은 실패하면
//    다시 시도하고(runEstablishingStep), 끝내 실패하면 뒤 스텝은 돌지 않는다. 선 뒤의 스텝은 실패해도 다음 스텝으로
//    넘어간다 — 하나가 던졌다고 스케줄러·감시가 안 뜨면 /healthz 는 초록인 채 크론이 전부 멈춘다. ──
export const DB_BOOT_STEPS: BootStep[] = [
  // 스키마 직렬 체인(item→org→domainmap→v6) — 순서 규약·원문 주석은 boot/schemas.ts(단일 출처).
  //  ★ registry 모드(#1750 셀프호스트 다중 워크스페이스)에서는 **자식 프로세스**로 돈다: 이 프로세스는
  //   앱 role(lvly_app, DDL 불가)로 붙어 있어 여기서 DDL 을 치면 42501 로 부팅이 죽는다. 자식은
  //   LIVELY_OWNER_DATABASE_URL(소유자)로 붙어 스키마 + 신규 테이블 정책 보장까지 하고 끝난다.
  { name: "schemas", gate: "always", run: () => registryModeActive() ? runSchemaInitChild() : initAllSchemas() },
  // #1291 v3 — self 소스 행 단위 공개범위(롤·스코프테이블·정책). v6 스키마 뒤여야 대상 테이블이 존재한다.
  //  실패해도 부팅을 막지 않는다(그 경우 self 는 v2 처럼 '잠긴 맥락이 있으면 닫힘'으로 폴백).
  //  registry 모드에선 자식(schema-init-child)이 소유자로 이미 돌렸다 — 여기서 또 하면 DDL 권한 오류만 난다.
  { name: "self-rls", gate: "always", run: () => registryModeActive() ? Promise.resolve() : ensureSelfRls().then((ok) => logger.info({ rowLevel: ok }, "self 소스 공개범위 준비됨")) },
  // 노드 세션 스냅샷 복구(#1834) — 정본(org_node_state)에서 메모리 캐시를 채운다. **재배포가 목록에 보이지 않게
  //  하는 자리**다: 종전엔 이 캐시가 유일한 저장소라 재배포마다 노드 세션이 통째로 사라졌고, 노드가 다시 붙을
  //  때까지(최악 33초) 살아 있는 세션이 화면에서 빠졌다. 스키마 체인 **직후**여야 표가 있고, 세션 목록 API 가
  //  처음 불리기 전에 끝나도록 시딩·스케줄러보다 앞에 둔다. 비치명 — 실패해도 노드가 붙으면 3초 뒤 채워진다.
  { name: "node-state-hydrate", gate: "always", tenancy: "per-tenant", run: () => hydrateNodeStates().catch((err) => logger.warn({ err }, "노드 스냅샷 복구 실패(비치명 — 노드 재연결 시 채워짐)")) },
  // ── 다중 워크스페이스 자동 활성화(#1750 후속) — **사람 손 0.** 단일 모드 부팅이 여기서 스스로 활성화하고
  //  1회 재기동한다(앱 role 재배선은 첫 import 시점이라 살아 있는 프로세스에선 불가). 신규 설치는 첫 부팅에,
  //  기존 박스는 다음 업데이트에 자동으로 넘어온다 — 설치·업데이트 스크립트는 이 존재를 몰라도 된다.
  //  자리 근거: self-rls **뒤**(lively_reader 가 있어야 RESTRICTIVE reader 정책까지 첫 판에 걸린다) ·
  //  시딩 **앞**(어차피 재기동 후 다시 도는 스텝들 앞에서 끊는 게 낭비가 적다).
  //  실패는 fail-closed — 검증을 못 넘으면 상태파일이 없으니 단일 모드 그대로다(경고 + 상태 API 노출).
  //  대상 판정(매니지드·바인딩·opt-out 제외)은 autoActivationEligible 한 곳.
  { name: "workspace-registry", gate: "always", run: async () => {
    const r = await autoActivateWorkspaceRegistry();
    if (r.status !== "activated") return;
    logger.info("다중 워크스페이스 활성화 완료 — 앱 role 재배선을 위해 재기동합니다(상시구동 슈퍼바이저가 다시 띄웁니다. 수동 실행이면 다시 시작하세요)");
    // #2578 — 이 부팅은 ready 가 **아니다**: /readyz 는 schema=restarting(503)을 내고, 설치·업데이트 스크립트는
    //  다음 부팅의 ready 를 기다린다(healthz 200 직후 ~10초 다운 창에 부트스트랩·키트 설치가 걸리지 않게).
    //  뒤 스텝은 돌리지 않는다(runBootHousekeeping 이 restarting 을 보고 체인을 끊는다) — 어차피 재기동 뒤 다시 도는
    //  일이고, 500ms 뒤 exit 와 겹쳐 시딩 트랜잭션이 중간에 끊기는 것보다 낫다.
    markSchemaBoot("restarting");
    // 로그 flush·진행 중 healthz 응답 여유만 주고 끝낸다. 종료코드 0 = 의도된 재기동(launchd/systemd KeepAlive).
    setTimeout(() => process.exit(0), 500);
  } },
  // #5524 — 기본 워크스페이스(primary)의 등록부 이름을 조직 프로필의 보이는 이름에 맞춘다(신고 2026-11-11 «저장 눌러도
  //  그대로»). 저장할 때마다 맞추는 일은 updateOrgProfile 이 한다 — 이 스텝은 **그 전에 생긴 어긋남**을 거둔다:
  //  활성화가 프로필보다 먼저 돌아 «우리 워크스페이스» 로 굳은 박스, 고치기 전 판에서 이름을 저장한 박스.
  //  자리: 활성화(workspace-registry) **뒤** — 활성화 부팅은 거기서 재기동하므로, 다음 부팅에 등록부 행이 선 뒤 맞춘다.
  //  registry 에서만 돈다(단일 모드 화면은 등록부를 안 그리고, 매니지드는 registry 를 켜지 않는다). 같으면 쓰지 않는다. 비치명.
  { name: "primary-workspace-name", gate: "always", run: async () => {
    if (!registryModeActive()) return;
    try {
      if (await syncPrimaryWorkspaceName(await getOrgProfile())) logger.info("기본 워크스페이스 이름을 조직 프로필에 맞췄습니다(#5524)");
    } catch (err) {
      logger.warn({ err }, "기본 워크스페이스 이름 맞추기 실패(비치명 — 다음 저장·부팅에서 다시 맞춘다)");
    }
  } },
  // 프로비저닝 디폴트 콘텐츠 시딩(#713) — 코드가 이름으로 전제하는 지식·훅·스킬(예: 모든 프로젝트 AGENTS.md 가
  //  가리키는 project-closeout 스킬(#878), 도메인맵 is-부트스트랩 런북 2개, 커스텀훅·스킬)을 신규 게이트웨이에
  //  idempotent 주입한다(없을 때만 — 운영자 토글·편집 보존). org(훅·스킬)+v6(지식) 스키마가 모두 준비된 뒤. 비치명.
  { name: "seed-default-content", gate: "always", tenancy: "per-tenant", run: () => seedDefaultContent().catch((err) => logger.warn({ err }, "디폴트 콘텐츠 시딩 실패(비치명)")) },
  // 빌트인 앱 시딩(#1780) — 코드 소유(apps/builtin/<id>) 앱을 게이트웨이에 idempotent 설치/갱신한다(content_hash 변경 시만).
  //  seed-default-content 의 형제 best-effort 스텝: 앱 레지스트리(org_app)+전개 대상(org_harness_asset·org_cron 등)
  //  스키마가 준비된 뒤(스키마 체인 완료 후 이 자리). 실패는 부팅을 막지 않는다(비치명 — 다음 부팅 시딩이 재시도).
  { name: "seed-builtin-apps", gate: "always", tenancy: "per-tenant", run: () => seedBuiltinApps()
      .then((r) => { if (r.seeded.length || r.updated.length || r.retired.length) logger.info(r, "빌트인 앱 시딩"); })
      .catch((err) => logger.warn({ err }, "빌트인 앱 시딩 실패(비치명)")) },
  // AppInstance worker 부팅복구(#1780 Stage B) — 시딩 뒤 최신 package hash가 확정된 다음 중앙 run을 되살리고,
  // 이미 연결됐거나 이후 연결되는 최신 RemoteNode의 fail-closed 종료 run도 같은 계약으로 재시작한다.
  { name: "app-worker-recovery", gate: "always", tenancy: "per-tenant", run: () => armWorkerRecovery()
      .then((r) => { if (r.central.restarted || r.central.failed || r.remote.some((x) => x.restarted || x.failed)) logger.info(r, "앱 worker 복구"); })
      .catch((err) => logger.warn({ err }, "앱 worker 복구 실패(비치명 — 인스턴스 조회/노드 재연결이 재시도)")) },
  // (멤버 비활성 전이 훅 · 노드 세션 발견 구독은 LISTEN_STEPS 로 옮겼다 — 요청별 테넌시에서 이 체인이 안 돌아서. 위 주석.)
  // 구 마커 sync 백필(#905 P1-②) — 이 박스가 만든 프로젝트 폴더의 .lively/project.json 에 sync:"pull" 을 stamp.
  //  pull 훅이 '이 폴더에 서버 파일을 써도 되나'를 마커의 sync 로 판정하게 됐는데, sync 없는 구 마커의 폴백은
  //  ~/lively/projects/<id>(꼴 고정) 만 인정한다 — 박스 폴더는 folder 가 임의(예: 'project/관리탭 수정')라
  //  구조로 못 알아본다. 자기 폴더를 아는 서버가 여기서 명시한다. 멱등(이미 sync 있으면 무시)·비치명.
  //  DB 무관(순수 fs)이라 스키마 체인 어디에 붙어도 되지만, 세션이 붙기 전 초기에 한 번 도는 게 목적이다.
  { name: "marker-sync-backfill", gate: "always", run: () => backfillMarkerSync()
      .then((r) => { if (r.stamped) logger.info(r, "프로젝트 마커 sync 백필(구 마커에 sync:pull stamp)"); })
      .catch((err) => logger.warn({ err }, "마커 sync 백필 실패(비치명) — 해당 폴더는 자동 pull 이 멈출 수 있음(파일 파괴 아님)")) },
  // 공유폴더 그룹권한 소급 보정(#1246) — 이 수정 전에 게이트웨이가 만든 하위 폴더/파일(755/644, 그룹 w 없음)을
  //  고쳐 box_ 격리 세션이 쓸 수 있게 한다. 격리 박스(Linux+box-spawn)에서만, find 백그라운드(부팅 안 막음)·비치명.
  { name: "shared-group-write-backfill", gate: "always", run: () => { try { if (backfillSharedGroupWrite()) logger.info("공유폴더 그룹권한 소급 보정 시작(백그라운드 find)"); } catch (err) { logger.warn({ err }, "공유폴더 그룹권한 소급 보정 실패(비치명)"); } } },
  // 부팅 스윕(#586) — 재시작으로 추적이 끊긴 connector_run 잔재 정리(유령 running 이 새 싱크를 막지 않게).
  //  스케줄러 기동 **전**에 — 크론 첫 tick 이 유령 행에 막히지 않도록.
  { name: "orphan-connector-run-sweep", gate: "always", tenancy: "per-tenant", run: () => recoverOrphanConnectorRuns().catch((err) => logger.warn({ err }, "부팅 스윕 실패(비치명) — 유령 run 은 하트비트 정리로 수렴")) },
  // 수집기 마이그레이션(#1419 T1) — 레거시 org_connector 1행/시스템을 org_collector 기본 인스턴스로 승격.
  //  멱등(이미 있으면 no-op)이라 매 부팅 돌아도 안전하고, 원본 행은 지우지 않아 롤백 가능하다.
  //  ⚠ **스케줄러 기동 전**에 — 크론 첫 tick 이 구 잡(sync-<system>)과 새 잡(collector-<id>)을 동시에 보면
  //   같은 소스를 두 번 긁는다. 마이그레이션이 구 잡을 끄고 나서 스케줄러가 떠야 그 창이 없다.
  { name: "collector-migration", gate: "always", tenancy: "per-tenant", run: () => migrateConnectorsToCollectors()
      .then((r) => { if (r.migrated.length) logger.info({ migrated: r.migrated }, "레거시 커넥터 → 수집기 마이그레이션 완료"); })
      .catch((err) => logger.warn({ err }, "수집기 마이그레이션 실패(비치명) — 레거시 커넥터 경로로 계속 동작")) },
  // 스키마 직렬 체인 완료 후 인프로세스 스케줄러 기동(org_cron 테이블 보장됨) — 서버사이드 cron 트리거.
  //  ⚠ 스케줄러는 단일 프로세스 전제(리더선출 없음) — 보조/검증 인스턴스는 LIVELY_NO_SCHEDULER=1 로 꺼서
  //   라이브 게이트웨이와 org_cron tick 이 중복(동일 잡 동시 실행)되지 않게 한다. 같은 DB 를 공유하는 스모크용.
  { name: SCHEDULER_STEP, gate: "scheduler", run: () => startScheduler() },
  // 위탁 태스크 스케줄러(P2 #869) — org_task 큐를 노드 리소스와 대조 배치·감시·재스케줄. 같은 단일 프로세스 게이트.
  { name: "task-scheduler", gate: "scheduler", run: () => startTaskScheduler() },
  // 로그 재니터(#813 T4) — logs/ 의 로그가 상한(관리탭 저장소 정책)을 넘으면 copytruncate 로 회전한다.
  //  유닛이 append 로 무한히 쓰는 구조라(systemd StandardOutput=append) 이게 없으면 상한이 없다.
  //  스케줄러와 같은 게이트: 하우스키핑은 단일 프로세스 전제 — 두 인스턴스가 같은 파일을 동시에 copytruncate 하면 꼬인다.
  { name: "log-janitor", gate: "scheduler", run: () => startLogJanitor(loadStoragePolicy) },
  // 호출 감사로그 prune(#1082) — mcp_call_log 를 보존기간(관리탭) 밖까지만 남긴다. 도입 이래 무기한 쌓이던 표라
  //  기간 정책이 없으면 개인 단위 활동 기록이 박스 수명 내내 축적된다. 같은 단일 프로세스 게이트(중복 DELETE 방지).
  //  ⚠ 워크스페이스마다 돈다(perTenant) — 컨텍스트 밖에서 돌면 등록부 모드에서 primary 의 정책으로 primary 행만
  //   지우고, 다른 워크스페이스의 호출 로그는 보존기간이 지나도 남는다. 정책도 그 워크스페이스 안에서 읽는다.
  //   매니지드(요청별 테넌시)는 이 스텝이 꺼지고 CP 하우스키핑 틱(web.ts)이 같은 일을 테넌트마다 한다.
  { name: "call-log-prune", gate: "scheduler", tenancy: "per-tenant",
    run: () => startCallLogPrune(() => perTenant("call-log-prune", () => pruneCallLogByPolicy(loadCallLogPolicy))) },
  // 공유 빌드 캐시(#813 T3) — 세션이 쓸 캐시 디렉터리를 그룹쓰기(2775)로 미리 보장한다.
  //  멤버별 격리 OS 유저(#524)들이 같은 캐시를 써야 하므로 권한이 중요하다. 비치명(툴이 각자 만들기도 한다).
  { name: "shared-build-cache", gate: "always", run: ensureSharedBuildCache },
  // 박스 감시 + 경보(#813) — 디스크·DB 상태가 **바뀔 때만** 로그하고, 등록된 웹훅으로 **밀어서** 알린다.
  //  2026-07-13 사고의 본질은 "디스크가 찼다"가 아니라 **"아무도 몰랐다"** 였다 — /readyz·관리탭은 가서 봐야 알고
  //  로그는 아무도 안 본다. 웹훅 미설정이면 send 는 조용히 no-op(로그는 그대로 남는다).
  //  스케줄러와 같은 게이트(단일 프로세스 하우스키핑 — 두 인스턴스가 같은 경보를 중복 발송하면 안 된다).
  { name: "box-watch", gate: "scheduler", run: startBoxWatchStep },
  // 크론 감시 + 경보 — 스케줄 잡이 실패로 넘어갈 때/복구될 때만 같은 채널로 밀어서 알린다.
  //  박스 감시와 같은 게이트(scheduler): 크론이 도는 프로세스에서만 감시가 돌아야 두 인스턴스가 같은
  //  경보를 중복 발송하지 않는다.
  { name: "cron-watch", gate: "scheduler", run: () => startCronWatch({ send: async (a) => (await sendBoxAlert(a)).sent }) },
  { name: "outbox-watch", gate: "scheduler", run: () => startOutboxWatch({ send: async (a) => (await sendBoxAlert(a)).sent }) },
  // 자동 pending 임베딩 백필(#669) — 부팅 30초 후 1회(배포/업데이트 직후 잔량 자가치유 — 30초는 사이드카
  //  Ollama 동시 부팅 박스의 헬스 확보 여유) + 10분 주기(미러 리셋·훅 실패 잔량 흡수; sync 완료 트리거의 폴백).
  //  provider off 면 설정 조회 후 no-op. 스케줄러와 같은 게이트 — 스모크 인스턴스(LIVELY_NO_SCHEDULER=1,
  //  같은 DB 공유)가 라이브와 중복 스윕(같은 행 이중 임베딩)하지 않게.
  { name: "background-sweeps", gate: "scheduler", run: startBackgroundSweeps },
];

async function ensureSharedBuildCache(): Promise<void> {
  const sp = await effectiveStoragePolicy(loadStoragePolicy);
  await ensureSharedCache(sharedRoot().base, {
    enabled: sp.shared_cache_enabled,
    relocateHome: sp.shared_cache_relocate_home,
  });
}

function startBoxWatchStep(): void {
  void primeAlertCache().catch(() => undefined);
  startBoxWatch({
    pool: itemsPool,
    onDbOk: primeAlertCache,
    paths: () => [stateRoot(), ...roots().map((r) => r.base)],
    loadThresholds: async () => {
      return diskThresholds(await effectiveStoragePolicy(loadStoragePolicy));
    },
    // #1059 — 메모리 경보 임계(사용%, 0=끔). box-watch 가 디스크와 같은 채널로 push.
    loadMemThresholds: async () => {
      const sp = await effectiveStoragePolicy(loadStoragePolicy);
      return { warnPct: sp.mem_warn_pct, criticalPct: sp.mem_critical_pct };
    },
    // #687 후속 — PTY 슬롯 경보(기본 켬 70/85). 고갈되면 ssh 접속까지 막혀 원격 복구가 불가능해지므로
    //  디스크·메모리보다 이르게 알린다. attachCount 는 '누수 vs 실사용' 판별 힌트로 경보 본문에 실린다.
    loadPtyThresholds: async () => {
      const sp = await effectiveStoragePolicy(loadStoragePolicy);
      return { warnPct: sp.pty_warn_pct, criticalPct: sp.pty_critical_pct };
    },
    attachCount: () => liveAttachCount(),
    // 누수 관측 — 장부(liveTerms)가 아니라 실제로 열린 fd·살아있는 자식을 센다. 둘의 차이가 곧 회수 실패분이고,
    //  시스템 전체 사용량과 달리 박스 규모(멤버 세션·ssh)에 흔들리지 않는다. 고아(PPID=1)는 자식 게이트에
    //  원리적으로 안 걸리는 별개 축이라 같은 ps 스캔에서 함께 센다(#687 버그B — 안 세면 0 으로 보인다).
    leakProbe: async () => {
      const procs = await scanAttachProcs();
      return {
        ptmxFd: selfPtmxFdCount(),
        attachChildren: procs ? procs.children : null,
        orphanAttach: procs ? procs.orphans : null,
        // #2213 — 부모를 잃은 stdio MCP 서버. 회수(리퍼)는 tmux 세션만 세므로 이 축은 원리적으로 안 잡힌다.
        //  실측에서 19개가 코어 9.4개를 태우는 동안 어떤 화면에도 안 떴다. 나이를 함께 내보내는 이유는
        //  «방금 한두 개»와 «며칠째 쌓이는 중»이 전혀 다른 신호이기 때문이다.
        orphanMcp: procs ? procs.orphanMcp : null,
        oldestOrphanMcpSec: procs ? procs.oldestOrphanMcpSec : null,
      };
    },
    send: async (a) => (await sendBoxAlert(a)).sent,
  });
}

/**
 * 이 정비를 **워크스페이스마다** 돌린다 (#2479) — 단일 테넌트 배포에서는 종전 그대로 1회.
 *
 *  ⚠ 왜 스윕마다 이걸 통과시키나: 이 타이머들은 테넌트 컨텍스트 **밖**에서 돌아 리졸버가 primary 로
 *   떨어뜨린다. registry 모드(#1750)에서는 하우스키핑이 *돌지만* 그래서 **primary 만** 정비된다
 *   (실측 2026-09-01 dev: 아웃박스 청소 잔존이 비-primary 81곳에 245건 · primary 는 0건).
 *   매니지드는 요청 정비표가 대신하지만 그 표는 registry 에서 무동작이라 여기가 유일한 길이다.
 *
 *  실패는 삼킨다 — 주기 스윕은 다음 tick 이 재시도한다(종전 각 스윕의 catch 와 같은 시맨틱).
 */
const perTenant = (job: string, fn: () => Promise<unknown>): Promise<void> =>
  (job === "session-state-backfill" || job === "idle-reap" || job === "awaiting-notify"
    ? traceSessionSweep(job, () => scheduleSelfHosted(job, fn))
    : scheduleSelfHosted(job, fn)
  ).catch((err) => logger.warn({ err, job }, "정비 스윕 실패(비치명 — 다음 tick 재시도)"));

function startBackgroundSweeps(): void {
  setTimeout(() => { void perTenant("embedding-backfill", () => runAutoBackfillSweep()); }, 30_000).unref();
  setInterval(() => { void perTenant("embedding-backfill", () => runAutoBackfillSweep()); }, 600_000).unref();
  // #880 device-auth reaper — 만료 1h 경과 pending 행 정리(user_code 회수). start/poll 이 lazy 백업도 함.
  setInterval(() => { void perTenant("device-auth-reap", () => reapDeviceAuth()); }, 600_000).unref();
  // #1473 T2 OAuth reaper — 만료된 인가요청·인가코드 정리. 리프레시는 회전 사슬(도난 탐지 근거)이라 더 오래 둔다.
  setInterval(() => { void perTenant("oauth-reap", () => reapOAuth()); }, 600_000).unref();
  // SSO 로그아웃(#1356) — 만료·회수된 웹 세션에 남은 IdP id_token(암호문)을 지운다. 30일 만료 단위라 1시간 주기로 충분.
  setInterval(() => { void perTenant("web-session-token-reap", () => reapEndedSessionTokens()); }, 60 * 60_000).unref();
  // #905 C1 — 세션이력 retention reap: session_share.retention_days 지나도록 손대지 않은 로그·청크 정리
  //  (session 레코드는 불멸). retention_days=0 이면 no-op. 일 단위 보존이라 6h 주기로 충분.
  //  ⚠ 설정도 **그 워크스페이스 안에서** 읽어야 한다 — 보존기간은 워크스페이스마다 다르다.
  setInterval(() => {
    void perTenant("session-log-reap", () => getRuntimeConfig().then((c) => reapSessionLogs(c.session_share.retention_days))
      //  검색 기록(#4530)도 같은 박자로 — 180일 넘은 검색어를 지운다. 앞의 정리가 실패해도 이건 돈다.
      .finally(() => import("../v6/search-log-store.js").then((m) => m.reapSearchLog()).catch(() => { /* 다음 판에 다시 */ }))
      //  세션의 지식 찾기 기록(#5201)도 — 90일 넘은 줄을 지운다.
      .finally(() => import("../v6/knowledge-search-log-store.js").then((m) => m.reapKnowledgeSearchLog()).catch(() => { /* 다음 판에 다시 */ }))
      .finally(() => import("../v6/recall-v2-store.js").then((m) => m.reapRecallLog()).catch(() => { /* 다음 판에 다시 */ })));
  }, 6 * 60 * 60_000).unref();
  // #905 C1 — 제목 컬럼 도입(슬⑤b) 전 캡처/백필된 세션의 title 소급 채움(부팅 35초 후 1회, 멱등). 다 채우면 no-op.
  setTimeout(() => { void perTenant("session-title-backfill", () => backfillSessionTitles()); }, 35_000).unref();
  // #4517 — 대화 검색 색인: 밀린 세션 기록(배포 직후 옛 기록 · 놓친 업로드)을 최근 것부터 풀어 ⌘K 가 찾게 한다.
  //  한 판에 상한까지만(conv-index-store SWEEP_MAX_*). 부팅 1회를 따로 둔다 — 재기동 간격이 주기보다 짧은 배포에서도 돌게(R6).
  setTimeout(() => { void perTenant("conv-index", () => import("../v6/conv-index-store.js").then((m) => m.sweepConvIndex())); }, 55_000).unref();
  setInterval(() => { void perTenant("conv-index", () => import("../v6/conv-index-store.js").then((m) => m.sweepConvIndex())); }, 60_000).unref();
  // 세션 요약 카드(#4530 검색 품질 «뜻으로 찾기») — 대화 색인이 나아간 세션의 카드를 다시 만들고 임베딩 대기로 돌린다.
  //  색인 정비 조금 뒤에 돈다(같은 판에서 색인된 세션을 바로 집게). 임베딩이 꺼져 있어도 카드 글은 만든다(켜는 순간 채워진다).
  setTimeout(() => { void perTenant("session-card", () => import("../v6/session-card-store.js").then((m) => m.sweepSessionCards())); }, 75_000).unref();
  setInterval(() => { void perTenant("session-card", () => import("../v6/session-card-store.js").then((m) => m.sweepSessionCards())); }, 60_000).unref();
  // 빌트인 앱 시딩(#2479) — 부팅 스텝 `seed-builtin-apps` 는 컨텍스트 밖이라 primary 만 심는다.
  //  ⚠ registry 프로비저닝도 `seedDefaultContent()` 만 불렀다 → **신규 워크스페이스는 앱을 영영 못 받았다**
  //   (실측 2026-09-01 dev: 활성 비-primary **84곳 전부 `org_app=0`** · primary 만 5개).
  //   그 결과가 #2246 이 매니지드에서 찾은 것과 같다: `getApp("ai-session")` 이 null 이라 「답을 기다려요」
  //   알림이 전이를 맞게 감지하고도 `notify-app-inactive` 로 거절된다. 프로비저닝 고침은 **신규**를,
  //   이 주기 스윕은 **이미 만들어진 84곳**을 덮는다(멱등 — 다 심기면 no-op). 매니지드의 `builtin-app-seed`
  //   정비와 같은 주기(6h)를 쓴다 — 새 정책을 만들지 않는다.
  //  ⚠ 부팅 45초 뒤 **1회를 따로 둔다** — interval 만 두면 첫 실행이 6시간 뒤다. 이건 정기 점검이
  //   아니라 **밀린 백필**이라(배포 시점에 이미 84곳이 비어 있다) 첫 판이 가장 중요하다.
  //   매니지드의 요청 정비표는 디바운스가 비어 있어 **첫 요청에 곧바로** 돈다 — 그쪽과 같은 뜻이 되게 맞춘다.
  //   (45초 = 스키마·시딩 뒤. `session-state-backfill` 40초 · `ghost-instance-sweep` 90초와 같은 관례.)
  setTimeout(() => { void perTenant("builtin-app-seed", () => seedBuiltinApps()); }, 45_000).unref();
  setInterval(() => { void perTenant("builtin-app-seed", () => seedBuiltinApps()); }, 6 * 60 * 60_000).unref();
  // #1059 F — idle 세션 자동 회수(reaper). 정책(session_reclaim_policy) 0=끔이 기본이라 켜기 전엔 no-op.
  //  5분 주기(회수는 tmux kill 로 싸다). 켜지면 오래 idle 인 세션을 desired-state 보존하며 회수 → restorable(E lazy resume).
  //  ⚠ 부팅 직후 즉시 돌리지 않는다 — 재부팅 복원(E)과 겹쳐 갓 뜬 세션을 오판하지 않게 첫 tick 은 주기 뒤.
  //  ⚠ 회수 **전에** 백필한다 — 레코드가 없는 구세션은 회수 면역이면서(불변식 ④) 죽으면 복원도 안 된다.
  //   백필이 먼저 돌면 그 세션들이 '회수해도 복원 가능한' 상태가 되어 F 가 실제로 작동한다(고객사 A 실측:
  //   라이브 38건 중 19건이 레코드 없음 = 회수 면역). 판정 시각은 tmux 메타(작업·열람)를 그대로 쓰므로
  //   갓 백필한 세션이 곧바로 회수되지는 않는다(활동이 최근이면 보존).
  //  ⚠⚠ **두 축은 스코프가 달라서 배선이 갈린다**(#2509 — 종전엔 한 함수라 통째로 순회에서 빠져 있었다).
  //    · 유휴 축(`reapIdleSessions` · `idle_ttl_minutes`) — 워크스페이스의 성질이다 → **순회한다.**
  //    · 압박 축(`reapPressureSessions` · `pressure_*`) — **박스의 성질**이다(`/proc` 의 물리·스왑)
  //      → **순회에 얹지 않는다.** 이 함수가 스스로 워크스페이스를 돈다. 감싸면 스왑이 임계를 넘는 순간
  //      워크스페이스 수만큼의 tick 이 같은 전역 신호를 읽고 일제히 완화 TTL 로 회수한다 —
  //      어느 회수도 압박을 덜기 전에. **전역 트리거를 테넌트마다 곱하는 꼴**이다.
  //      (primary 실측 2026-09-01: `pressure_swap_pct=90` 으로 **켜져 있다** — 가상의 위험이 아니다.)
  //   `SweepJob.scope: "tenant" | "global"` 이 이미 쓰던 어휘 그대로다 — 새 개념을 만들지 않았다.
  //
  //  ⓘ 압박 회수는 **여러 자리에서 불린다**(여기 5분 타이머 · 매니지드는 CP 의 테넌트별 틱). 호출 수만큼
  //   전역 스윕이 돌면 이름만 바꿔 같은 곱셈이 되므로, 그 함수가 **시간으로 스스로 잠근다**
  //   (`PRESSURE_SWEEP_MIN_INTERVAL_MS`). 여기 주기는 종전 그대로 5분이다 — 압박 임계 상한 90 의 근거가
  //   "5분 tick 동안 4%p 를 더 먹으면 earlyoom 이 이긴다"라, 주기를 바꾸면 그 계산이 흔들린다.
  //
  //   짝인 백필은 순회한다 — 위 주석대로 백필이 **먼저** 돌아야 회수가 애초에 작동하기 때문이다.
  //  ⚠ 아웃박스에도 **부팅 1회**를 둔다(50초). 5분 인터벌만으로는 부족하다 — **재기동이야말로 배달 루프를
  //   죽여 좀비를 만드는 사건**이라(#2244) 그 직후가 가장 쓸어야 할 때인데, 첫 tick 이 5분 뒤다.
  //   실측 2026-09-01: dev 는 stage 푸시마다 재시작하고 그 간격이 **2~4분**이었다(최근 1시간 9커밋).
  //   그래서 5분 인터벌이 **한 번도 발화하지 못했다** — 45초 one-shot 은 매번 돌았는데.
  //   매니지드 요청 정비표는 디바운스가 비어 있어 재기동 직후 **첫 요청에** 돈다. 여기도 같은 뜻이 되게 맞춘다.
  setTimeout(() => { void perTenant("outbox", () => import("../sessions/session-outbox.js").then(({ resumeOutbox }) => resumeOutbox())); }, 50_000).unref();
  setInterval(() => {
    void perTenant("outbox", () => import("../sessions/session-outbox.js").then(({ resumeOutbox }) => resumeOutbox()));
    void perTenant("session-state-backfill", () => backfillSessionStates())
      .then(() => perTenant("idle-reap", () => reapIdleSessions()))
      //  ⚠ 압박 축은 순회 **밖**이다(위 머리말) — 스스로 워크스페이스를 돈다.
      .then(() => traceSessionSweep("pressure-reap", () => reapPressureSessions()))
      .catch((err) => logger.warn({ err }, "session-reaper tick 실패"));
  }, 5 * 60_000).unref();
  // #5368 — 디스크가 경고 임계를 넘으면 쉬는 워크트리의 파생물(node_modules · dist …)을 오래 안 쓴 것부터 지운다.
  //  정책(storage_policy.derived_evict_enabled)이 꺼져 있거나 디스크가 넉넉하면 statfs 한 번으로 끝난다. 규칙은 ops/workspace-evict.ts.
  //  ⚠ 순회하지 않는다 — 디스크와 프로젝트 폴더는 박스의 것이다(로그 회전과 같다). 워크스페이스마다 돌리면 같은 폴더를 그 수만큼 본다.
  //  ⚠ 부팅 직후엔 돌리지 않는다 — 재부팅 복원으로 세션이 다시 뜨기 전에는 «작업 중» 을 가릴 재료가 없다.
  setInterval(() => {
    void import("../ops/workspace-evict.js")
      .then(({ sweepDerivedEvict }) => sweepDerivedEvict(() => effectiveStoragePolicy(loadStoragePolicy)))
      .catch((err) => logger.warn({ err }, "파생물 자동 정리 tick 실패(비치명 — 다음 tick 재시도)"));
  }, 30 * 60_000).unref();
  // #5043 — 원격 PC(멤버 노드) 하네스 종료 규칙. 셀프호스트에도 구성원 컴퓨터가 붙는다 — 매니지드의 요청 정비표와 같은 1분.
  //  컴퓨터마다 켜야 돈다(기본 꺼짐 · org_node.stop_rule). 노드가 없으면 곧바로 돌아간다(DB 무접촉).
  //  ⚠ 부팅 직후엔 돌리지 않는다 — 노드가 다시 붙어 스냅샷을 올리기 전(그리고 보는 중 판정이 «모름» 인 45초)엔 판정할 재료가 없다.
  setInterval(() => {
    void perTenant("node-stop-rule", () => import("../sessions/node-stop-rule.js").then(({ sweepNodeStopRule }) => sweepNodeStopRule()));
  }, 60_000).unref();
  // #1891 — "하네스가 작업을 마치고 유저의 액션을 필요로 하는 상태가 되면 알림".
  //  ⚠ 회수 스윕(5분)에 얹지 않고 따로 둔다 — 알림은 5분 뒤에 오면 알림이 아니다.
  //  전이에만 반응하므로(notify-policy.pickAwaitingTransitions) 자주 돌아도 같은 대기를 다시 울리지 않는다.
  setInterval(() => {
    //  #2600 T2 d4 — **목록 출처(게이트웨이 tmux vs 노드 스냅샷)를 여기서 고르지 않는다.**
    //   이 스윕은 두 자리에서 돈다(여기 타이머 + 매니지드의 요청 정비표 `sessions/outbox-request-sweep.ts`).
    //   호출부에 판정을 심었더니 **한 자리만 고쳐졌고** 나머지가 종전대로 게이트웨이 tmux 를 계속 읽었다.
    //   판정은 `sweepAwaitingNotifications` 안(`defaultSessionList`)에 한 벌로 있다 — 그 머리말이 근거다.
    void perTenant("awaiting-notify", () => sweepAwaitingNotifications());
  }, 30_000).unref();
  // #1631 — 리브 2턴: 처음 설정 직후 열린 리브 세션에, 첫 수집 배치가 돈 뒤 증류 지시를 넣는다.
  //  판정은 순수 함수(decideSecondTurn)·멱등(distill_at) — 1분 주기로 돌아도 같은 세션에 두 번 넣지 않는다.
  //  부팅 직후엔 돌리지 않는다(세션 목록·아웃박스 재개가 먼저).
  //  ⚠ **순회하지 않는다** — 이 스윕은 워크스페이스를 **스스로** 해석한다(후보마다 `secondTurnTenant`(#4851)
  //   로 그 사람의 워크스페이스를 골라 `withTenant` 로 감싼다). 여기서 또 감싸면 같은 전량 스윕이
  //   워크스페이스 수만큼 돈다.
  setInterval(() => {
    void import("../org/liv/second-turn-sweep.js")
      .then(({ sweepLivSecondTurn }) => sweepLivSecondTurn())
      .catch((err) => logger.warn({ err }, "리브 2턴 스윕 실패(비치명 — 다음 tick 재시도)"));
  }, 60_000).unref();
  // #1631 — 묶음 보정: 처음 설정을 끝냈는데 묶음이 0개로 남은 워크스페이스를 한 번 채운다(org/liv/group-backfill.ts).
  //  워크스페이스마다 결론이 나면 다시 안 본다 — 부팅 2분 뒤 1회 + 1시간 주기면 충분하다(매니지드는 요청 정비표가 같은 함수를 부른다).
  const groupBackfill = () => perTenant("category-group-backfill",
    () => import("../org/liv/group-backfill.js").then((m) => m.backfillCategoryGroups()));
  setTimeout(() => { void groupBackfill(); }, 120_000).unref();
  setInterval(() => { void groupBackfill(); }, 60 * 60_000).unref();

  // #4226 — 앱 데이터 일일 떠 두기(7일 보관). 워크스페이스 스코프라 순회한다. 함수가 20시간 안에 뜬 앱을 건너뛰므로
  //  1시간 주기로 돌아도 하루 한 번이다. 부팅 3분 뒤 1회 — 재기동이 잦아도 하루를 거르지 않게.
  const appSnapshot = () => perTenant("app-data-snapshot",
    () => import("../apps/app-snapshot.js").then((m) => m.runDailyAppSnapshots()));
  setTimeout(() => { void appSnapshot(); }, 180_000).unref();
  setInterval(() => { void appSnapshot(); }, 60 * 60_000).unref();

  // #4778 — 보관으로 옮긴 앱 폴더 중 보관 기간이 지난 것 지우기. 기록 표만 보고 지울 것이 있을 때만 파일을 만진다(앱 데이터 떠 두기와 같은 1시간 주기).
  const appFolderArchive = () => perTenant("app-folder-archive",
    () => import("../apps/app-folder-archive.js").then((m) => m.pruneAppFolderArchives()));
  setTimeout(() => { void appFolderArchive(); }, 200_000).unref();
  setInterval(() => { void appFolderArchive(); }, 60 * 60_000).unref();

  // #4481 — 앱 판 묶음(옛 판 옮기기 · 30일 지난 호환 사본 비우기 · 안 쓰는 파일 정리). 워크스페이스 스코프라 순회한다.
  //  옮기기는 한 번에 조금씩이라 10분 주기 · 정리는 함수가 워크스페이스마다 6시간에 한 번으로 스스로 잠근다. 부팅 4분 뒤 1회.
  const appBundles = () => perTenant("app-bundles",
    () => import("../apps/app-bundle-migrate.js").then((m) => m.runAppBundleHousekeeping()));
  setTimeout(() => { void appBundles(); }, 240_000).unref();
  setInterval(() => { void appBundles(); }, 10 * 60_000).unref();

  // #4487 — 자가호스팅 앱 서버(LIVELY_APP_SERVER_HOST=local · 이 박스의 Docker). 매니지드는 같은 함수를 요청 정비표(app-job-sweep · app-job-prune —
  //  sessions/outbox-request-sweep.ts)와 CP 틱(web.ts step app-servers)이 부른다 — 이 타이머는 요청별 테넌시에선 걸리지 않으니 둘이 겹치지 않는다.
  //  · 백그라운드 작업 감시 30초(대기 초과 · 시작 없음 · 박동 없음 · 시간 초과 · 줄 밀기) · 작업 기록 보존 6시간 — 매니지드의 주기 그대로.
  //  · 앱 서버 정비 5분(자동 멈춤 · 죽은 빌드 · 옛 빌드 정리 · 고아 · 서버 선언을 뺀 앱 · 코드 크기 · 하루 한 번 상태 점검) — CP 틱 주기 그대로.
  //  · 재우기 1분(한가한 지 idle_sleep_min 이 지난 컨테이너를 내린다 · 첫 판이 게이트웨이를 다시 띄우기 전에 떠 있던 컨테이너를 표에 다시 넣는다).
  if (appServerHostKind() === "local") {
    const appJobSweep = () => perTenant("app-job-sweep", () => import("../apps/app-jobs.js").then((m) => m.sweepAppJobs()));
    const appJobPrune = () => perTenant("app-job-prune", () => import("../apps/app-jobs.js").then((m) => m.pruneAppJobRecords()));
    const appServers = () => perTenant("app-servers", () => import("../apps/app-server-watch.js").then((m) => m.runAppServerHousekeeping()));
    const appServerSleep = () => perTenant("app-server-sleep", () => import("../apps/app-server-local.js").then((m) => m.sleepIdleLocalServers()));
    setTimeout(() => { void appServerSleep(); }, 60_000).unref();
    setInterval(() => { void appJobSweep(); }, 30_000).unref();
    setInterval(() => { void appServerSleep(); }, 60_000).unref();
    setInterval(() => { void appServers(); }, 5 * 60_000).unref();
    setInterval(() => { void appJobPrune(); }, 6 * 60 * 60_000).unref();
  }

  // #2022 — 유령 세션 인스턴스 청소(세션은 없는데 좌측 목록에 남은 행). 부팅 90초 뒤 1회 + 6h 주기.
  //  느긋해도 되는 일이다(조용한 지 3일 지난 것만 본다) — 자주 돌 이유가 없고, 닫기는 되돌릴 수 있다.
  setTimeout(() => { void perTenant("ghost-instance-sweep", () => sweepGhostSessionInstances()); }, 90_000).unref();
  setInterval(() => { void perTenant("ghost-instance-sweep", () => sweepGhostSessionInstances()); }, 6 * 60 * 60_000).unref();

  // 부팅 직후 1회 백필(회수는 하지 않는다 — 재부팅 복원과 겹쳐 갓 뜬 세션을 오판하지 않게). 40초 뒤: 스키마·tmux 안정 후.
  setTimeout(() => { void perTenant("session-state-backfill", () => backfillSessionStates()); }, 40_000).unref();

  // #5082 — 에이전트 작업 감시 · 작업 기록 보존 · 앱 AI 실행 정비(요청 정비표에서 `housekeeping` 표시가 붙은 것). 매니지드는 그 표가 요청에 얹어
  //  돌리는데 그 표는 여기(셀프호스트 · registry)서 무동작이라 이 자리가 유일한 길이다 — 없으면 셀프호스트 작업(LIVELY_AGENT_JOBS=docker · host)의 시작 상한 ·
  //  무응답 · 시간 초과 · 걷기 재시도 · 기다린 작업 배차가 안 돌고, 끝맺지 못한 작업이 동시 상한을 영영 먹는다(격리 리뷰).
  //  정의와 주기는 그 표의 것을 그대로 쓴다(두 벌이면 한쪽만 고쳐진다 · 주기 조정 env LIVELY_SWEEP_MS_<KEY> 도 같다). 작업을 안 띄우는 박스에선
  //  열린 행이 없어 조회 한 번이다. 주기가 1분보다 길면(보존 정리 6시간) 부팅 2분 반 뒤 1회를 따로 둔다 — 재기동이 주기보다 잦은 박스에서도 돌게(위 아웃박스와 같은 까닭).
  //  ⓘ 앱 백그라운드 작업(app-job-*)은 Lambda 함수 전용이라 싣지 않는다(셀프호스트 앱 서버 #4487 의 몫).
  //  ⚠ 동적 import 다 — 그 모듈이 이 파일의 requestScopedTenancy 를 가져다 쓴다(정적으로 바꾸면 순환이 된다).
  void import("../sessions/outbox-request-sweep.js").then((m) => {
    for (const job of m.SWEEP_JOBS.filter((j) => j.housekeeping)) {
      const run = () => perTenant(job.key, job.run);
      const every = m.jobIntervalMs(job, process.env);
      setInterval(() => { void run(); }, every).unref();
      if (every > 60_000) setTimeout(() => { void run(); }, 150_000).unref();
    }
  }).catch((err) => logger.warn({ err }, "정비: 에이전트 작업 정비를 걸지 못했다(비치명 — 다음 재기동에 다시)"));
}

/**
 * 스키마 전용 부팅(#4638) — `LIVELY_BOOT_SCHEMA_ONLY=1` 이면 DB 체인을 SCHEMA_ONLY_LAST_STEP 에서 끊는다.
 *
 * 왜: 공용 DB 마이그레이터(lvly-cloud/deploy/lvly-shared-migrate.sh)는 코어를 통째로 부팅하고 self-rls 의
 *  로그 마커를 보자마자 컨테이너를 걷는다. 그런데 체인은 그 뒤에도 돈다(seed-default-content → seed-builtin-apps …).
 *  2026-10-11 11:38 롤: 걷히는 순간 시더가 전역 앱 설치 락을 쥐고 있었고, 그 DB 세션이 RST 없이 버려져
 *  RDS 가 6분 뒤에야 정리했다 — 그 사이 중앙 게이트웨이의 테넌트별 시딩이 그 락을 기다리며 풀 20개를 다 잡아
 *  전 워크스페이스 API 가 멈췄다(지식 gw-pool-deadlock-orphan-migrator-advisory-lock-2026-10-11).
 *  마이그레이터가 할 일은 스키마뿐이다 — 테넌트별 스텝은 게이트웨이의 요청 정비표가 맡는다.
 */
export const SCHEMA_ONLY_LAST_STEP = "self-rls";
export const schemaOnlyBoot = (): boolean => (process.env.LIVELY_BOOT_SCHEMA_ONLY || "").trim() === "1";

/**
 * #5368 — 이 프로세스에서 배경 정비 타이머(startBackgroundSweeps · 'background-sweeps' 스텝)가 걸리는가.
 *  runBootHousekeeping 의 게이트를 그대로 옮긴 것이다 — DB 가 있고 · 스케줄러가 켜져 있고 · 요청별 테넌시가 아니고 · 스키마 전용 부팅이 아닐 때.
 *  화면이 정책 토글을 «이 서버에서는 돌지 않는다» 로 정직하게 보이려고 연다(매니지드 중앙 게이트웨이 · 보조 인스턴스에서는
 *  토글을 켜도 아무 일도 일어나지 않는다). 위 두 게이트 자리를 바꾸면 여기도 같이 바꾼다.
 */
export const backgroundSweepsRun = (): boolean =>
  !!process.env.ITEMS_DATABASE_URL && schedulerEnabled() && !requestScopedTenancy() && !schemaOnlyBoot();

// listen 콜백에서 호출 — LISTEN_STEPS 를 동기 배선한 뒤 DB 부팅 직렬 체인을 비동기로 돌린다.
// 스키마 보장(비치명적) — **포트 바인딩 성공 후에만** 실행. 파괴적 마이그레이션(예: DROP COLUMN)이 EADDRINUSE
//  (구 게이트웨이 미종료) 상황에서 구코드 밑의 컬럼을 떨어뜨리지 않게: listen 성공 = 포트 소유 확보 = 구 인스턴스 부재.
//  스키마 순서 규약(직렬 체인 이유)은 boot/schemas.ts 참조. listen 성공 후 실행 불변식 유지.
export function runBootHousekeeping(ctx: BootContext): void {
  for (const step of LISTEN_STEPS) {
    if (step.gate === "scheduler" && (!schedulerEnabled() || requestScopedTenancy())) continue;
    void step.run(ctx);
  }
  // #2578 — 체인을 안 도는 프로세스는 /readyz 에 schema=skipped 로 알린다(기다릴 것이 없다 — pending 에 영영 걸리지 않게).
  //  매니지드 중앙 게이트웨이(요청별 테넌시)가 정확히 이 경로다 → 거기서 readyz 는 종전과 같은 200/503 을 낸다.
  if (!process.env.ITEMS_DATABASE_URL) { markSchemaBoot("skipped"); markSchedulerBoot("off"); return; }
  // ★★ 요청별 테넌시에서는 DB 부팅 체인을 통째로 건너뛴다(requestScopedTenancy 머리말).
  if (requestScopedTenancy()) {
    logger.info("부팅 하우스키핑 건너뜀 — 이 프로세스는 요청별로 여러 워크스페이스를 서비스한다");
    markSchemaBoot("skipped");
    markSchedulerBoot("off");
    return;
  }
  let schemaEstablished = false;
  (async () => {
    for (const step of DB_BOOT_STEPS) {
      if (step.gate === "scheduler" && !schedulerEnabled()) continue;
      // #2578 — 첫 부팅 자가 재기동(workspace-registry)이 결정되면 뒤 스텝은 돌리지 않는다(재기동 뒤 다시 돈다).
      if (schemaBootPhase() === "restarting") break;
      if (!schemaEstablished) {
        await runEstablishingStep(step, ctx);
      } else {
        try {
          await step.run(ctx);
        } catch (err) {
          logger.error({ err, step: step.name }, "부팅 스텝 실패 — 건너뛰고 다음 스텝을 돈다");
          if (step.name === SCHEDULER_STEP) markSchedulerBoot("failed");
          continue;
        }
      }
      if (step.name === SCHEDULER_STEP) markSchedulerBoot("started");
      if (step.name === SCHEMA_ESTABLISHED_AFTER_STEP) schemaEstablished = true;
      // #4638 — 스키마 전용 부팅(공용 DB 마이그레이터)은 self-rls(완료 마커) 뒤 스텝을 돌리지 않는다.
      if (schemaOnlyBoot() && step.name === SCHEMA_ONLY_LAST_STEP) {
        logger.info("스키마 전용 부팅 — self-rls 뒤 스텝(시딩·복구)은 건너뛴다");
        break;
      }
    }
    // restarting 이면 no-op(pending 에서만 나간다) — 다음 부팅이 ready 를 낸다.
    markSchemaBoot("ready");
    if (schemaBootPhase() === "ready") markSchedulerBoot("off");
  })().catch((err) => {
    // ⚠ 문구 유지 — lvly-cloud/deploy/lvly-shared-migrate.sh 가 이 문자열을 체인 실패 마커로 grep 한다.
    logger.error({ err }, "schema init failed");
    // #2578 — 스키마가 서기 전(SCHEMA_ESTABLISHED_AFTER_STEP 이전)에 던졌으면 failed: 부트스트랩을 돌리면 안 되고,
    //  설치 스크립트는 기다리지 않고 즉시 멈춘다.
    markSchemaBoot(schemaEstablished ? "ready" : "failed");
  });
}

/**
 * 스키마가 서기 전 스텝의 재시도 — DB 가 안 닿는 동안(장애 조치·재기동)은 간격을 늘려 가며 계속 기다리고,
 *  DB 가 닿는데도 실패하면 정해진 횟수만 더 해 본 뒤 던진다(그때는 마이그레이션 자체의 결함이라 기다려도 안 온다).
 *  이 스텝들은 부팅마다 처음부터 다시 도는 멱등 스텝이라 같은 프로세스에서 다시 불러도 된다.
 *  스키마 전용 부팅(공용 DB 마이그레이터)은 DB 가 안 닿아도 reachableDelaysMs 만큼(합 67초)만 기다린다 — 그 호출자는
 *  'schema init failed' 를 실패 마커로 기다리므로, 무한히 기다리면 마이그레이터가 실패를 못 본다.
 */
export const bootRetry = {
  /** DB 가 닿는데 실패했을 때 n 번째 재시도 전 대기(ms). 다 쓰면 던진다. */
  reachableDelaysMs: [2_000, 5_000, 10_000, 20_000, 30_000],
  /** DB 가 안 닿을 때의 대기 — 1초부터 두 배씩, 이 값에서 멈춘다. 횟수 상한은 없다. */
  unreachableMaxDelayMs: 30_000,
  sleep: (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms)),
  dbReachable: async (): Promise<boolean> => (await pingDb(itemsPool, 5_000)).ok,
};

async function runEstablishingStep(step: BootStep, ctx: BootContext): Promise<void> {
  let reachableFailures = 0;
  let unreachableDelay = 1_000;
  for (;;) {
    try {
      await step.run(ctx);
      return;
    } catch (err) {
      if (schemaBootPhase() === "restarting") throw err;
      if (!schemaOnlyBoot() && !(await bootRetry.dbReachable().catch(() => false))) {
        logger.warn({ err, step: step.name, retryInMs: unreachableDelay }, "부팅 스텝 실패 — DB 에 닿지 않아 다시 시도한다");
        await bootRetry.sleep(unreachableDelay);
        unreachableDelay = Math.min(unreachableDelay * 2, bootRetry.unreachableMaxDelayMs);
        continue;
      }
      const delay = bootRetry.reachableDelaysMs[reachableFailures++];
      if (delay === undefined) throw err;
      logger.warn({ err, step: step.name, attempt: reachableFailures, retryInMs: delay }, "부팅 스텝 실패 — 다시 시도한다");
      await bootRetry.sleep(delay);
    }
  }
}
