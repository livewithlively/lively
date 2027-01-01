// 스키마 init 직렬 체인 단일화(#1313 R17) — item→org→domainmap→v6 순서 규약의 **단일 출처**.
//  호출처 2곳: index.ts 부팅(boot/housekeeping.ts 'schemas' 스텝) · connectors/run-sync.ts(커넥터 CLI, quiet).
//  순서를 바꾸려면 여기 한 곳만 — 종전엔 두 곳에 복제돼 있었다(동일 순서 실측 후 단일화).
//
// (원문 — index.ts 부팅 체인에서 이사)
// 통합 DB(P0+P1): items/org/domainmap 이 한 DB(ITEMS_DATABASE_URL)에 병합됨. 세 init 을 **직렬** 체인으로
//  보장한다 — initV6Schema 의 activity_knowledge·project 정션이 knowledge/project/activity 를 FK 참조하므로
//  initOrgSchema·initDomainmapSchema 가 먼저 끝나야 한다(분리 .then 은 레이스 → FK 'relation does not exist').
//  (구 activity_ku_ref/activity_task→knowledge_unit FK 는 2026-06-24 v6 드랍됨.)
import { initItemSchema } from "../items/store.js";
import { sharedSchemaWork } from "../db/schema-programs.js";
import { applyDataSteps, type DataProgress } from "../db/app-data.js";
import { workspaceMetricsDDL } from "../db/workspace-metrics.js";
import { initOrgSchema } from "../org/schema.js";
import { migrateAgentRecordDefault, migrateAgileDefault, migrateVaultDefault } from "../org/schema/runtime-config.js";
import { init as initDomainmapSchema } from "../domainmap/core/schema.js";
import { initActivitySchema } from "../activity/schema.js";
import { initV6Schema } from "../v6/schema.js";
import { initConnectorRunSchema } from "../connectors/run-schema.js";
import { runAppBoot } from "../apps/builtin-servers.js";
import { itemsPool } from "../db/client.js";
import { ensureTenantColumn, pinIdentityGlobalTenant, refreshTenantDefault } from "../db/tenant-column.js";
import { reconcilePersonalUploadVisibilitySafe } from "../v6/vis-personal-unlock.js"; // #4007 — 개인 업로드 자동 잠금 소급 해제(멱등)
import { logger } from "../log.js";

// 직렬 체인 — 멱등(부팅마다·단독 CLI 신규 DB 에서도 성립). quiet: run-sync CLI 는 종전대로 무로그(부팅 로그는 유지).
// v6 그린필드 스키마(category/knowledge/project + 정션) — 레거시 이후 직렬(FK 순서: category→knowledge/project→정션→activity·mapping·debt ALTER).
export async function initAllSchemas(opts?: { quiet?: boolean; onDataStep?: DataProgress }): Promise<void> {
  // ★★ 스키마를 **소유하지 않는** 프로세스는 여기서 손을 뗀다(#1437 v1 5단계).
  //
  // 공유 게이트웨이는 DDL 권한이 없는 role 로 붙는다(RLS 를 우회하지 않으려면 비-슈퍼여야 하고,
  //  스키마 소유는 별도 마이그레이터 role 이 갖는다). 그 프로세스가 스키마 초기화를 시도하면
  //  `42501 permission denied for schema public` 로 **부팅이 실패한다** — 실측으로 밟았다.
  //
  // 스키마는 마이그레이터가 배포 절차에서 적용한다. 그러니 여기서 건너뛰는 건 "생략"이 아니라
  //  **소유권을 지키는 것**이다. ⚠ 대신 배포 절차가 마이그레이션을 반드시 돌려야 한다 —
  //  이 스위치를 켜 두고 마이그레이션을 안 돌리면 새 컬럼이 영영 안 생긴다.
  if (/^(1|true|yes)$/i.test(process.env.LIVELY_SKIP_SCHEMA_INIT || "")) {
    if (!opts?.quiet) logger.info("스키마 초기화 건너뜀 — 이 프로세스는 스키마를 소유하지 않는다(LIVELY_SKIP_SCHEMA_INIT)");
    return;
  }
  const note = (msg: string): void => { if (!opts?.quiet) logger.info(msg); };
  const progress = opts?.onDataStep;
  const metrics = workspaceMetricsDDL(process.env.LIVELY_WORKSPACE_METRICS_READER);
  // 서로 참조하는 기존 표는 생성 순서를 유지한다. 서버별 표와 데이터 보정 사이에
  // 반드시 웍스 격리를 둔다. 이미 끝난 단계도 재시작하면 원본의 멱등 검사를 다시 거친다.
  await sharedSchemaWork(()=>initSharedSchemas(note),progress);
  await applyDataSteps([
    { phase: "schema", owner: "core:apps", name: "servers", tables: [], apply: () => runAppBoot("schema", progress) },
    { phase: "isolate", owner: "core:storage", name: "tenant", tables: [], apply: () => isolateTables(note) },
    { phase: "migrate", owner: "company-brain", name: "agent-guidance-origin", tables: ["knowledge_agent_memory"], apply: async () => {
      const { prepareAgentGuidance } = await import("../v6/schema/agent-memory.js");
      await prepareAgentGuidance(itemsPool);
    } },
    { phase: "migrate", owner: "agent-record", name: "agent-guidance-bridge", tables: ["change_request","agent","principle"], apply: async () => {
      const { registerAgentGuidanceBridge } = await import("../v6/schema/agent-memory.js");
      await registerAgentGuidanceBridge(itemsPool);
    } },
    { phase: "migrate", owner: "company-brain", name: "agent-guidance", tables: ["knowledge_agent_memory"], apply: async () => {
      const { migrateAgentGuidance } = await import("../v6/schema/agent-memory.js");
      await migrateAgentGuidance(itemsPool);
    } },
    { phase: "migrate", owner: "agent-record", name: "requesters", tables: ["agent"], apply: async () => {
      const { migrateAgentRequesters } = await import("../v6/schema/record.js");
      await migrateAgentRequesters(itemsPool);
      const { legacyIdentity, legacyIdentityLine } = await import("../v6/record/legacy-identity.js");
      const left = legacyIdentityLine(await legacyIdentity(itemsPool).catch(() => null));   // 세지 못해도 부팅은 계속한다
      if (left) note(left);
    } },
    { phase: "migrate", owner: "agent-record", name: "measured-decisions", tables: ["decision"], apply: async () => {
      const { migrateMeasuredDecisions } = await import("../v6/schema/record.js");
      await migrateMeasuredDecisions(itemsPool);
    } },
    { phase: "migrate", owner: "agent-record", name: "delegated-runs", tables: ["session_run","session_run_segment"], apply: async () => {
      const { settleDelegatedRuns } = await import("../v6/schema/agent-policy.js");
      await settleDelegatedRuns(itemsPool);
    } },
    { phase: "migrate", owner: "agent-record", name: "app-reference", tables: ["org_agent_app_grant"], apply: ensureAgentAppReference },
    { phase: "migrate", owner: "agent-record", name: "runtime-defaults", tables: ["org_runtime_config"], apply: async () => {
      await migrateVaultDefault(itemsPool);
      await migrateAgentRecordDefault(itemsPool);
      await migrateAgileDefault(itemsPool);
    } },
    { phase: "migrate", owner: "core:identity", name: "existing-tenants", tables: [], apply: () => reconcileTenants(note) },
    { phase: "migrate", owner: "core:apps", name: "servers", tables: [], apply: () => runAppBoot("migrate", progress) },
    ...(metrics ? [{ phase: "migrate" as const, owner: "core:storage", name: "metrics-v1", tables: [],
      apply: async () => { await itemsPool.query(metrics); } }] : []),
  ], progress);
}

async function initSharedSchemas(note: (msg: string) => void): Promise<void> {
  await initItemSchema();
  note("item schema ready");
  await initOrgSchema();
  note("org schema ready");
  await initDomainmapSchema();
  note("domainmap schema ready");
  // #1313 R23: activity/activity_touch/dash_watch + change_log.activity_id — 구 domainmap init 안에 있던 DDL 을
  //  적출(게이트웨이 전역 이벤트 레이어 ≠ 스캔 엔진). 자리는 domainmap **직후 · v6 이전** 고정:
  //  앞으로는 change_log(domainmap) 가, 뒤로는 activity_knowledge.activity_id(v6) 가 의존한다.
  await initActivitySchema();
  note("activity schema ready");
  await initV6Schema();
  note("v6 schema ready");
  // #5012 — 수집 실행 기록(connector_run). 종전엔 run-tracker 가 첫 사용 때만 만들어, 처음부터 registry 로 설치한
  //  박스(앱 role 은 DDL 불가)에서는 영영 안 생겨 수집기가 전부 실패했다. 소유자가 치는 이 체인에서 만들고,
  //  ensureTenantColumn **앞**이라 같은 체인에서 tenant_id·격리 정책이 붙는다. 상세 connectors/run-schema.ts.
  await initConnectorRunSchema();
  note("connector_run schema ready");
}

// 테넌트별 기본값과 복합 키는 기본 앱의 표까지 모두 만들어진 카탈로그를 기준으로 잡는다.
async function isolateTables(note: (msg: string) => void): Promise<void> {
  const tc = await ensureTenantColumn();
  if (tc.ddl) note("tenant column ready (테이블 " + tc.tables + " · DDL " + tc.ddl + ")");
}

// 구판의 org_app은 이미 (tenant_id, id)가 기본키다. 새 설치에서도 두 표에 웍스별 키를
// 만든 뒤 참조를 연결해야 같은 설치 경로로 갱신·재시작할 수 있다. 앱 제거는 그 웍스에만 적용한다.
async function ensureAgentAppReference(): Promise<void> {
  await itemsPool.query(`
    DO $$ BEGIN
      PERFORM pg_advisory_xact_lock(hashtext('org_agent_app_grant_app_fk'));
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = 'org_agent_app_grant'::regclass AND conname = 'org_agent_app_grant_app_fk'
           AND contype = 'f' AND confrelid = 'org_app'::regclass AND confdeltype = 'c' AND convalidated
      ) THEN
        ALTER TABLE org_agent_app_grant ADD CONSTRAINT org_agent_app_grant_app_fk
          FOREIGN KEY (tenant_id, app_id) REFERENCES org_app(tenant_id, id) ON DELETE CASCADE;
      END IF;
    END $$`);
}

async function reconcileTenants(note: (msg: string) => void): Promise<void> {
  //  ensureTenantColumn 은 컬럼이 **없는** 표에만 손대므로, 기본값 식을 고쳐도 이미 컬럼이 붙은 표는
  //  옛 식을 그대로 물고 있다. 여기서 따라잡는다(멱등 — 이미 맞는 표는 건드리지 않는다).
  //  pin 과의 순서는 무관하다 — 신원 전역 표는 상수 기본값이라 이 조회(current_setting 기반만)에 안 잡힌다.
  //  ensureTenantColumn 바로 뒤에 두는 건 «컬럼 이야기» 를 한자리에 모으려는 것뿐이다.
  //  ⚠ 실패해도 부팅은 계속한다 — 못 따라잡은 DB 는 이 단계 전과 같은 상태일 뿐이다(더 나빠지지 않는다).
  //   판정용 임시 표를 못 만드는 DB(TEMP 권한 회수) 하나 때문에 게이트웨이·수집 CLI 가 안 뜨면 안 된다.
  try {
    const td = await refreshTenantDefault();
    if (td.refreshed.length) note(`tenant default refreshed (${td.refreshed.length}표)`);
  } catch (e) {
    logger.warn({ err: String(e) }, "tenant default refresh 실패 — 부팅은 계속한다(다음 부팅에 다시 시도)");
  }
  // #1879 — 신원 전역 표(사람·세션·토큰·자격)는 컬럼은 두되 값을 primary 로 **못박는다**. 기본값이
  //  컨텍스트를 따라가면 정책이 없어도 계정행이 워크스페이스마다 갈라진다(그러면 감사 서브쿼리가
  //  2행을 받아 org 쓰기가 전부 500 이 되고, tenant 없는 조회가 아무 행이나 돌려준다).
  //  ensureTenantColumn **뒤**여야 한다 — 컬럼이 붙은 다음이라야 기본값을 고칠 수 있다.
  const ig = await pinIdentityGlobalTenant();
  if (ig.folded) note(`identity-global tenant pinned (${ig.pinned}표 · ${ig.folded}행 primary 로 접음)`);
  if (ig.skipped.length) {
    // 바깥 정책 계층(매니지드 공용 DB 의 lvly-cloud tenantrls)이 tenant_isolation 을 걸어 둔 표 — 그 배포에서는
    //  테넌트별 표다. 못박고 접으면 행이 어느 테넌트에도 안 보이는 자리로 가 전 테넌트 로그인이 죽는다(#2198).
    note(`identity-global pin skipped — 테넌트로 격리된 표 ${ig.skipped.length}개(바깥 정책 계층 소관): ${ig.skipped.join(", ")}`);
  }
  if (ig.conflicts.length) {
    // 짝이 있어 접지 못한 행 — 자동으로 고르면 데이터를 잃는다. 사람이 정해야 한다.
    logger.warn(`[schema] 신원 전역 표에 워크스페이스로 갈라진 행이 남아 있습니다 — ${ig.conflicts.join(" · ")}`);
  }
  // #4007 — 걷어낸 «개인 루트 업로드 자동 잠금» 이 남긴 행을 되돌린다. **ensureTenantColumn 뒤**여야 한다
  //  (테넌트별로 정책 유무를 가리므로). 멱등이고, 로컬 대상 정책이 생긴 테넌트에서는 아무것도 하지 않는다.
  //  비치명 — 이 조정이 실패해도 부팅은 계속된다(다음 부팅에 다시 시도).
  await reconcilePersonalUploadVisibilitySafe();
}
