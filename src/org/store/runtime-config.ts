// org_runtime_config — 런타임 설정 단일행(훅 on/off·화이트리스트·정책 seam 들).
//  (#1313 R18) 구 org/store.ts 에서 verbatim 분리. ⚠ #688 '원본 재조회' 분기·정책 seam import 는 그대로(단순화 금지).
import { dataStores } from "../../db/data-stores.js";
import { itemsPool } from "../../db/client.js";
import { managedMode } from "../tenant-context.js";
import { TENANT_DEFAULT_EXPR } from "../../db/tenant-column.js";   // #4051 — 조건부 UPDATE 를 이 워크스페이스 행으로 못박는다
import { readOidcSettings, mergeOidcSettings, type OidcSettings, type OidcSettingsPatch } from "../../auth/oidc-config.js"; // #1520 외부 IdP 로그인 설정 seam
// 임베딩(벡터검색 #172) config seam — embedding_config 정규화/병합(env 시드 + DB 우선). 무순환(provider 모듈은 store 미import).
import {
  type EmbeddingConfig, type EmbeddingConfigPatch, resolveEmbeddingConfig, normalizeEmbeddingConfig,
  isExplicitEmbeddingOff, embeddingConfigSource, EMBEDDING_OFF,
} from "../../v6/embedding-provider.js";
// 박스 저장소 정책(#813) — 로그 상한·디스크 임계치. embedding_config 와 같은 seam(env 시드 + DB 우선).
import {
  type StoragePolicy, type StoragePolicyPatch, resolveStoragePolicy, normalizeStoragePolicy,
  storagePolicySource, invalidateStoragePolicyCache,
} from "../policies/storage-policy.js";
// MCP 호출 감사로그 보관 정책(#1082) — 보존일수. storage_policy 와 같은 seam(env 시드 + DB 우선).
import {
  type CallLogPolicy, type CallLogPolicyPatch, resolveCallLogPolicy, normalizeCallLogPolicy, callLogPolicySource,
} from "../policies/call-log-policy.js";
// 세션 공유(세션이력 캡처) 정책(#905 C1) — 관리탭 ▸ 세션 공유. storage_policy 와 같은 seam(DB 우선, 비면 기본값).
import { type SessionShareConfig, type SessionSharePatch, resolveSessionShare, normalizeSessionShare } from "../../sessions/session-share.js";
// per-session cgroup 메모리 격리 정책(#1059 D) — 세션당 MemoryHigh/Max(MB). storage_policy 와 같은 seam(DB 우선, 비면 env 시드).
import {
  type SessionMemoryPolicy, type SessionMemoryPolicyPatch, resolveSessionMemoryPolicy, normalizeSessionMemoryPolicy,
  sessionMemoryPolicySource, invalidateSessionMemoryPolicyCache,
} from "../../sessions/session-memory-policy.js";
// idle 세션 자동 회수(reaper) 정책(#1059 F) — idle TTL(분). storage/session-memory 와 같은 seam(DB 우선, 비면 env 시드).
import {
  type SessionReclaimPolicy, type SessionReclaimPolicyPatch, resolveSessionReclaimPolicy, normalizeSessionReclaimPolicy,
  sessionReclaimPolicySource, invalidateSessionReclaimPolicyCache,
} from "../../sessions/session-reclaim-policy.js";
// 앱 worker 조직 예산 정책(#1780 Stage B) — 동시 실행 수·메모리 합·CPU·수명. storage_policy 와 같은 seam(DB 우선, 비면 코드 기본값).
import { type WorkerPolicy, type WorkerPolicyPatch, resolveWorkerPolicy, normalizeWorkerPolicy } from "../../apps/worker-policy.js";
// 위탁 태스크 정책(#1101) — 무출력 stall 상한(ms). 같은 seam(DB 우선, 비면 env 시드 → 코드 기본값).
import {
  type DelegatePolicy, type DelegatePolicyPatch, resolveDelegatePolicy, normalizeDelegatePolicy,
  delegatePolicySource, invalidateDelegatePolicyCache,
} from "../policies/delegate-policy.js";
// 맥락관리 잡 실행 신원(#4012 T1 · #3994 D1) — 증류·분류·관리를 누구 자격으로 돌리나. 같은 seam(DB 우선, 비면 env 시드).
import {
  type ContextJobPolicy, type ContextJobPolicyPatch, resolveContextJobPolicy, normalizeContextJobPolicy,
  contextJobPolicySource,
} from "../policies/context-job-policy.js";
// 조직 서술 형식 — 지식 저장 시 형식 안내. 조직이 바꾼 칸만 DB 에 두고 기본값 위에 얹는다.
import { type WritingFormat, type WritingFormatPatch, resolveWritingFormat, mergeWritingFormatRaw } from "../policies/writing-format.js";
import { audit } from "./audit.js";
// 워크스페이스별 TTL 캐시(#2055) — 서술 형식 읽기(getWritingFormat)가 쓴다. 정책 캐시들과 같은 통로.
import { tenantTtlCache } from "../tenant-ttl-cache.js";
// 조직 기록 범위(#5016 후속) — 규칙·모양은 record-scope.ts 한 곳(구성원 컴퓨터별 오버라이드와 같이 쓴다).
import { parseOrgRecordScope, cleanRootList, type OrgRecordScope, type RecordScope } from "./record-scope.js";
// 수집 실행 세션 크기(#4213 T11) — «한 칸 전용 입구»(아래 getCollectSessionPolicy · setCollectSessionPolicy). 큰 SELECT 에 섞지 않는다.
import {
  type CollectSessionPolicy, type CollectSessionPolicyPatch, resolveCollectSessionPolicy, normalizeCollectSessionPolicy,
  collectSessionPolicySource, invalidateCollectSessionPolicyCache,
} from "../../sessions/session-memory-policy.js";

// ════════ 런타임 설정(훅 on/off · work-roots · writeback 너지) — org_runtime_config 단일행 ════════
/** 커스텀 훅 실행 방식(#5034) — worker(기본): 제품 시드 훅은 러너 안의 스레드, 직접 만든 훅은 본문 표식이 있을 때만 ·
 *  process: 전부 훅마다 node 프로세스(종전, 되돌리기용). */
export type HookRuntime = "worker" | "process";
export interface OrgRuntimeConfig {
  // self_update(#858): 멤버 키트(훅 코드·배선) 자동 업데이트. 끄면 멤버는 수동 업데이트 명령이 유일한 경로.
  // concurrent — 커스텀 훅 러너(run-custom)가 직접 만든 훅도 sort 가 같으면 동시에 돌려도 되는가. 기본 꺼짐(하나씩).
  //  제품 시드 훅끼리는 이 값과 무관하게 같은 sort 를 겹쳐 돈다(#5034).
  // runtime — 커스텀 훅 실행 방식(HookRuntime). 기본 worker.
  hooks: { session_preload: boolean; work_flag: boolean; stop_writeback_gate: boolean; self_update: boolean; concurrent: boolean; runtime: HookRuntime };
  writeback_notice: string | null;
  work_roots: string[];
  allowed_auth_envs: string[]; // http_proxy 툴이 참조 가능한 환경변수 '이름' 화이트리스트(B15)
  url_allowlist: string[];     // http_proxy 호출 허용 호스트(소문자, deny-all 기본)
  allowed_db_secret_refs: string[]; // db 소스가 참조 가능한 비밀번호 참조 화이트리스트(deny-all 기본) — env 이름 · gcp-sm: · aws-sm:(#1764, 문자열 그대로 비교). lively:<소스 이름>(#5999)은 여기 적지 않는다 — 이름 일치로 판정한다
  allowed_db_hosts: string[]; // db 소스가 접속 가능한 host 화이트리스트(소문자, deny-all 기본) — 사설/localhost SSRF 면제 대상
  allowed_internal_hosts: string[]; // MCP 프록시가 접속 가능한 내부(사설/localhost) host 화이트리스트(소문자, deny-all 기본) — #746 T1
  write_tools: string[]; // work-flag 가 '기록함(writeback)'으로 인정할 lively MCP 툴 목록(비면 훅 내장 v6 기본)
  pull_tools: string[]; // work-flag 가 '외부 맥락 인입'으로 볼 MCP 툴 이름 prefix 목록(#906) — write_tools 와 달리 **비면 끔**
  embedding_config: EmbeddingConfig; // 벡터검색(#172) 추론 seam 설정 — 기본 off(현행 grep/ILIKE). DB 우선, 비면 env(EMBEDDINGS_*) 시드
  storage_policy: StoragePolicy; // 박스 저장소 정책(#813) — 로그 상한·디스크 임계치. DB 우선, 비면 env 시드 → 기본값
  call_log_policy: CallLogPolicy; // MCP 호출 감사로그 보관(#1082) — 보존일수. DB 우선, 비면 env 시드 → 90일. 0=무기한
  session_memory_policy: SessionMemoryPolicy; // per-session cgroup 메모리 격리(#1059 D) — 세션당 MemoryHigh/Max(MB). 0=무제한(무회귀). DB 우선, 비면 env 시드
  session_reclaim_policy: SessionReclaimPolicy; // idle 세션 자동 회수(#1059 F) — idle TTL(분). 0=끔(무회귀). DB 우선, 비면 env 시드
  context_job_policy: ContextJobPolicy; // 맥락관리 잡 실행 신원(#4012 T1 · #3994 D1) — 증류·분류·관리를 누구 자격으로. 미설정이면 종전 동작
  delegate_policy: DelegatePolicy; // 위탁 태스크 정책(#1101) — 무출력 stall 상한(ms). 0=가드 끔. DB 우선, 비면 env 시드 → 5분
  hook_relay_decisions: HookRelayDecision[]; // 러너가 PreToolUse 에서 전파할 결정(#892). 기본 deny/ask/defer — allow 는 명시 opt-in
  session_share: SessionShareConfig; // 세션이력 캡처 정책(#905 C1). 기본 enabled=true(#1752 — 명시 false 만 끔). 관리탭 ▸ 세션 공유.
  hook_grace_ms: number | null; // #1008 — run-custom 이 게이트웨이 미도달 시 최근 캐시를 쓸 유효기간(ms). NULL=무제한(기본). 양수=그 ms 후 fail-CLOSED.
  embedding_backfill_paused: boolean; // #1060 — 자동 임베딩 백필 스윕 일시중지. true=부팅·주기·sync후·nudge 스윕 no-op + 실행 중 잡 중단. DB 영속(재시작에도 유지).
  knowledge_chunk_search: boolean; // #5204 — 지식 조각 검색 되돌리기. false=찾기 · 자동 소환이 문서 벡터로(조각 색인 · 임베딩은 계속 돈다).
  inject_ontology_guide: boolean; // #1245 — 온톨로지 가이드(제품 소유 섹션, 코드 단일 출처) 주입 여부. 본문 편집은 불가 — 이 토글만 org 가 정한다.
  oidc_config: OidcSettings; // #1520 외부 IdP 웹 로그인 — 관리탭 설정(DB). 비면 env(OIDC_*) 시드. client_secret 은 암호문만.
  ui_nav: UiNavConfig; // #1454 S2 — 상단 탭 게이팅. {} = 전부 노출(현행). tabs 에 **명시적 false 인 탭만** 숨김(프론트 navOn 이 해석).
  announcement: UiAnnouncement | null; // #1454 S3 — 조직 공지 배너. null = 미표시(현행).
  ui_profile: UiProfile; // #1454 S4 — 관리탭 프로파일. 'full'(현행) | 'personal'(개인 워크스페이스 — 조직 운영 섹션 숨김).
  usage_url: string | null; // #1454 S5 — 상단바 '사용량' 칩 링크. null = 칩 미노출(현행).
  ui_mode: UiMode; // #1719 — 기본 화면 셸. 'v2'(새 1탭 셸, **기본**) | 'classic'(종전 탭 셸 — 명시적 opt-in 전용). 사람별 로컬 오버라이드는 프론트가 해석.
  workspace_kind: WorkspaceKind; // #1750 — 이 워크스페이스(=게이트웨이)의 종류. 'team'(기본 = 기존 셀프호스트) | 'personal'(개인).
  workspace_hub_url: string | null; // #1750 — 계정의 워크스페이스 목록·만들기 허브(매니지드 app.lvly.io/home). null = 없음(셀프호스트 기본).
  writing_format: WritingFormat; // 조직 서술 형식 — 빈 원본이면 제품 기본값(꺼짐)
  worker_policy: WorkerPolicy; // #1780 Stage B — 앱 worker 조직 예산(동시 수·메모리 합·CPU·수명). 각 0=무제한. DB 우선, 비면 코드 기본값.
  ontology_loops: OntologyLoops; // 지식 연결 루프 스위치 — 키가 없거나 true 가 아니면 꺼짐.
  version: number;
  updated_at: string | null;
  updated_by: string | null;
}

const strArrSafe = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

// PreToolUse 결정 전파 정책(#892) — Claude Code 의 permissionDecision 값 집합.
export const HOOK_RELAY_DECISIONS = ["deny", "defer", "ask", "allow"] as const;
export type HookRelayDecision = (typeof HOOK_RELAY_DECISIONS)[number];
export const DEFAULT_HOOK_RELAY_DECISIONS: HookRelayDecision[] = ["deny", "ask", "defer"];
// 컬럼 부재(구 DB)·잡값이면 기본값으로 접는다 — 빈 배열은 '전파 안 함'이라는 의도된 상태라 그대로 둔다.
const relayDecisionsSafe = (v: unknown): HookRelayDecision[] => {
  if (!Array.isArray(v)) return DEFAULT_HOOK_RELAY_DECISIONS;
  return v.filter((x): x is HookRelayDecision => HOOK_RELAY_DECISIONS.includes(x as HookRelayDecision));
};

// #1008 — run-custom 캐시 유효기간(ms). NULL/미설정/음수/잡값 = null(무제한: 마지막 접속 기준 영구 실행).
//  0 이상 정수만 유효 grace(0 = 캐시 즉시 만료 = 가장 보수적). 컬럼 부재(구 DB)면 undefined → null 로 접힌다.
const graceMsSafe = (v: unknown): number | null => {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) && Number.isInteger(n) && n >= 0 ? n : null;
};

// ── 매니지드 표면 노브(#1454 S2~S5) 타입 + 안전 fold — 넷 다 '잡값/부재 = 기본값(현행 동작)' 규약. ──
//  ui_nav 의 해석 주체는 프론트(web/lib/state.ts navOn)다 — 서버는 형태만 보존해 실어 나른다(강제 아님).
export interface UiNavConfig { tabs?: Record<string, boolean> }
export interface UiAnnouncement { text: string; href: string | null; tone: "info" | "warn" }
export type UiProfile = "full" | "personal";
// #1719 — 화면 셸. 잡값/부재 = 'v2'(제품 기본). **classic 은 명시적으로 고른 값일 때만** 나온다.
//  대표 결정(2026-08-27, 원준): 클래식은 제한적으로만 쓰는 화면이라 **어떤 경로로도 기본이 되지 않는다.**
//  (2026-08-20 의 '클래식 기본' 결정을 뒤집음 — 새 워크스페이스가 클래식으로 떨어지던 것이 계기.)
//  ⚠ 이 함수가 새 워크스페이스의 저장값을 정한다 — workspace_create 는 행이 없는 상태에서
//   updateRuntimeConfig 를 부르고, 그 INSERT 는 여기서 접힌 값을 **명시적으로** 싣는다
//   (컬럼 DEFAULT 는 그 경로에 관여하지 않는다). 그래서 '기본을 v2 로' 의 정본은 여기다.
export type UiMode = "v2" | "classic";
export const uiModeSafe = (v: unknown): UiMode => (v === "classic" ? "classic" : "v2");
// #1750 — 워크스페이스 종류. 잡값/부재 = 'team'(기존 셀프호스트 박스 = 팀 워크스페이스, 무설정 하위호환).
export type WorkspaceKind = "personal" | "team";
export const workspaceKindSafe = (v: unknown): WorkspaceKind => (v === "personal" ? "personal" : "team");
const uiNavSafe = (v: unknown): UiNavConfig => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const tabsRaw = (v as Record<string, unknown>).tabs;
  if (!tabsRaw || typeof tabsRaw !== "object" || Array.isArray(tabsRaw)) return {};
  const tabs: Record<string, boolean> = {};
  for (const [k, val] of Object.entries(tabsRaw as Record<string, unknown>)) {
    if (typeof val === "boolean") tabs[k] = val;
  }
  return { tabs };
};
const announcementSafe = (v: unknown): UiAnnouncement | null => {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const a = v as Record<string, unknown>;
  const text = typeof a.text === "string" ? a.text.trim() : "";
  if (!text) return null; // 본문 없는 배너는 배너가 아니다 — 미표시로 접는다
  return {
    text,
    href: typeof a.href === "string" && a.href.trim() ? a.href.trim() : null,
    tone: a.tone === "warn" ? "warn" : "info",
  };
};
export interface OntologyLoops { l2_autoresolve: boolean; l3_derive: boolean }
export const ontologyLoopsSafe = (v: unknown): OntologyLoops => {
  const o = (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
  return { l2_autoresolve: o.l2_autoresolve === true, l3_derive: o.l3_derive === true };
};
const uiProfileSafe = (v: unknown): UiProfile => (v === "personal" ? "personal" : "full");
const usageUrlSafe = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * **서버 주인만** 여는 허용 목록 넷 — 서버의 환경변수(도구 인증 · DB 비밀번호 참조)와 서버가 닿는 내부 호스트(DB · MCP · 경보).
 *  자가호스팅은 워크스페이스 관리자가 곧 서버 주인이라 스스로 연다. 매니지드는 서버 하나를 여러 워크스페이스가 함께 쓰므로,
 *  관리자가 적어도 듣지 않는다 — 읽는 자리가 여기 하나라 이 목록을 보는 기능이 전부 «빈 목록 = 전부 거절» 이 된다(#6677).
 */
export const HOST_ALLOWLISTS = ["allowed_auth_envs", "allowed_db_secret_refs", "allowed_db_hosts", "allowed_internal_hosts"] as const;
export type HostAllowlists = Record<(typeof HOST_ALLOWLISTS)[number], string[]>;

/** DB 행에 적힌 그대로(순수) — 판정이 아니라 저장된 값이다. */
function storedHostAllowlists(row: Record<string, unknown> | undefined): HostAllowlists {
  const hosts = (v: unknown): string[] => strArrSafe(v).map((s) => s.toLowerCase());
  return {
    allowed_auth_envs: strArrSafe(row?.allowed_auth_envs),
    allowed_db_secret_refs: strArrSafe(row?.allowed_db_secret_refs),
    allowed_db_hosts: hosts(row?.allowed_db_hosts),
    allowed_internal_hosts: hosts(row?.allowed_internal_hosts),
  };
}

/** 이 저장을 받지 않을 까닭(순수). 괜찮으면 null. 비우는 저장은 언제나 받는다. */
export function hostAllowlistRefusal(patch: Partial<HostAllowlists>, managed: boolean = managedMode()): string | null {
  const opened = HOST_ALLOWLISTS.filter((k) => (patch[k]?.length ?? 0) > 0);
  if (!managed || !opened.length) return null;
  return `이 라이블리에서는 서버의 환경변수와 내부 호스트를 열 수 없습니다(${opened.join(", ")}). `
    + "도구의 토큰은 구성원 자격이나 통합 자격에, DB 비밀번호는 라이블리 금고(lively:<소스 이름>)에 넣어 주세요.";
}

/** 계정 서버가 워크스페이스마다 두는 운영 계정(lvly-cloud tenants.ts `OPS_MEMBER_ID`). 매니지드의 사람은 이 이름을 쓰지 않는다. */
export const OPERATOR_MEMBER = "admin";
/**
 * 세션 메모리 정책의 저장을 받지 않을 까닭(순수). 괜찮으면 null.
 *  매니지드에서는 운영이 계정마다 정하는 값이고(계정 서버가 운영 계정으로 내려보낸다), 컴퓨팅 크레딧 1배의 기준이다(#6705).
 *  워크스페이스가 스스로 올리면 큰 사양을 1배로 쓴다. 자가호스팅은 관리자가 곧 서버 주인이라 스스로 정한다.
 */
export function sessionMemoryRefusal(patch: { session_memory_policy?: unknown }, by: string, managed: boolean = managedMode()): string | null {
  if (!managed || patch.session_memory_policy === undefined || by === OPERATOR_MEMBER) return null;
  return "세션의 기본 메모리는 라이블리가 정합니다. 메모리가 더 필요한 세션은 세션 정보의 «CPU와 메모리»에서 늘려 주세요.";
}

export async function getRuntimeConfig(): Promise<OrgRuntimeConfig> {
  const r = await itemsPool.query(
    `SELECT hooks, writeback_notice, work_roots, allowed_auth_envs, url_allowlist, allowed_db_secret_refs, allowed_db_hosts, allowed_internal_hosts, write_tools, pull_tools, embedding_config, storage_policy, call_log_policy, session_memory_policy, session_reclaim_policy, delegate_policy, hook_relay_decisions, session_share, hook_grace_ms, embedding_backfill_paused, knowledge_chunk_search, inject_ontology_guide, oidc_config, ui_nav, announcement, ui_profile, usage_url, ui_mode, workspace_kind, workspace_hub_url, worker_policy, context_job_policy, writing_format, ontology_loops, version, updated_at, updated_by
       FROM org_runtime_config WHERE id=1`,
  );
  const row = r.rows[0] as Record<string, unknown> | undefined;
  const hooksRaw = (row?.hooks ?? {}) as Record<string, unknown>;
  return {
    hooks: {
      session_preload: hooksRaw.session_preload !== false,
      work_flag: hooksRaw.work_flag !== false,
      stop_writeback_gate: hooksRaw.stop_writeback_gate !== false,
      // 기존 org 행엔 이 키가 없다 — `!== false` 규약이 곧 '없으면 켜짐'이라 마이그레이션 없이 전원 활성.
      self_update: hooksRaw.self_update !== false,
      // 이건 반대로 **명시적 true 만** 켠다 — 기존 행엔 키가 없고, 없으면 꺼짐(종전 동작)이어야 한다.
      concurrent: hooksRaw.concurrent === true,
      // #5034 — 훅 실행 방식. **명시적 "process" 만** 종전 방식(훅마다 프로세스)으로 되돌린다 — 없거나 잡값이면 스레드(새 기본).
      //  기존 행엔 키가 없으므로 마이그레이션 없이 모든 조직이 새 기본을 받는다(고객 전부 — 사람 결정 2026-10-27).
      runtime: hooksRaw.runtime === "process" ? "process" : "worker",
    },
    writeback_notice: (row?.writeback_notice as string) ?? null,
    work_roots: strArrSafe(row?.work_roots),
    ...storedHostAllowlists(managedMode() ? undefined : row),
    url_allowlist: strArrSafe(row?.url_allowlist).map((s) => s.toLowerCase()),
    write_tools: strArrSafe(row?.write_tools),
    // #906 — 컬럼 부재(구 DB)면 [] = 꺼짐. 마이그레이션이 ADD COLUMN DEFAULT 로 기존 행까지 켜준다.
    pull_tools: strArrSafe(row?.pull_tools),
    oidc_config: readOidcSettings(row?.oidc_config), // 형태만 정규화 — env 폴백은 실제 사용처(auth/oidc.ts)가 판단한다
    embedding_config: resolveEmbeddingConfig(row?.embedding_config), // DB 우선, off/미설정이면 env(EMBEDDINGS_*) 시드
    storage_policy: resolveStoragePolicy(row?.storage_policy), // DB 우선, 비면 env 시드 → 코드 기본값(#813)
    call_log_policy: resolveCallLogPolicy(row?.call_log_policy), // #1082 — 구 DB(컬럼 부재)면 기본값(90일)
    session_memory_policy: resolveSessionMemoryPolicy(row?.session_memory_policy), // #1059 D — DB 우선, 비면 env 시드 → 0/0(무제한, 무회귀)
    session_reclaim_policy: resolveSessionReclaimPolicy(row?.session_reclaim_policy), // #1059 F — DB 우선, 비면 env 시드 → 0(회수 끔, 무회귀)
    context_job_policy: resolveContextJobPolicy(row?.context_job_policy), // #4012 T1 — DB 우선, 비면 env 시드 → 미설정
    delegate_policy: resolveDelegatePolicy(row?.delegate_policy), // #1101 — DB 우선, 비면 env 시드 → 300000(5분)
    hook_relay_decisions: relayDecisionsSafe(row?.hook_relay_decisions), // #892 — 구 DB(컬럼 부재)면 기본값
    session_share: resolveSessionShare(row?.session_share), // #905 C1 — 구 DB(컬럼 부재)면 기본값(enabled=false)
    hook_grace_ms: graceMsSafe(row?.hook_grace_ms), // #1008 — 컬럼 부재/NULL 이면 null(무제한)
    embedding_backfill_paused: row?.embedding_backfill_paused === true, // #1060 — 컬럼 부재(구 DB)면 undefined → false(평소대로 자동 백필)
    knowledge_chunk_search: row?.knowledge_chunk_search !== false, // #5204 — 기본 켜짐
    inject_ontology_guide: row?.inject_ontology_guide !== false, // #1245 — 컬럼 부재(구 DB)면 켜짐(hooks 와 같은 '없으면 on' 규약)
    ui_nav: uiNavSafe(row?.ui_nav), // #1454 S2 — 잡값/부재면 {} = 전부 노출(현행)
    announcement: announcementSafe(row?.announcement), // #1454 S3 — 잡값/부재면 null = 미표시(현행)
    ui_profile: uiProfileSafe(row?.ui_profile), // #1454 S4 — 잡값/부재면 'full'(현행)
    usage_url: usageUrlSafe(row?.usage_url), // #1454 S5 — 빈값/부재면 null = 칩 미노출(현행)
    ui_mode: uiModeSafe(row?.ui_mode), // #1719 — 잡값/부재면 'v2'(제품 기본 — classic 은 명시적으로 고른 값일 때만)
    workspace_kind: workspaceKindSafe(row?.workspace_kind), // #1750 — 잡값/부재면 'team'(기존 박스 = 팀)
    workspace_hub_url: usageUrlSafe(row?.workspace_hub_url), // #1750 — 빈값/부재면 null(허브 없음)
    writing_format: resolveWritingFormat(row?.writing_format),
    worker_policy: resolveWorkerPolicy(row?.worker_policy), // #1780 Stage B — DB 우선, 비면 코드 기본값(수·메모리 상한 / CPU·수명 0=끔)
    ontology_loops: ontologyLoopsSafe(row?.ontology_loops),
    version: (row?.version as number) ?? 1,
    updated_at: (row?.updated_at as string) ?? null,
    updated_by: (row?.updated_by as string) ?? null,
  };
}

export async function updateRuntimeConfig(
  patch: {
    hooks?: Partial<OrgRuntimeConfig["hooks"]>;
    writeback_notice?: string | null;
    work_roots?: string[];
    allowed_auth_envs?: string[];
    url_allowlist?: string[];
    allowed_db_secret_refs?: string[];
    allowed_db_hosts?: string[];
    allowed_internal_hosts?: string[];
    write_tools?: string[];
    pull_tools?: string[];
    oidc_config?: OidcSettingsPatch;
    embedding_config?: EmbeddingConfigPatch;
    storage_policy?: StoragePolicyPatch;
    call_log_policy?: CallLogPolicyPatch;
    session_memory_policy?: SessionMemoryPolicyPatch;
    session_reclaim_policy?: SessionReclaimPolicyPatch;
    delegate_policy?: DelegatePolicyPatch;
    context_job_policy?: ContextJobPolicyPatch;
    /** null = 제품 기본값으로 되돌림. */
    writing_format?: WritingFormatPatch | null;
    hook_relay_decisions?: HookRelayDecision[];
    session_share?: SessionSharePatch;
    hook_grace_ms?: number | null;
    embedding_backfill_paused?: boolean;
    knowledge_chunk_search?: boolean;
    inject_ontology_guide?: boolean;
    ui_nav?: UiNavConfig;
    announcement?: UiAnnouncement | null;
    ui_profile?: UiProfile;
    usage_url?: string | null;
    ui_mode?: UiMode;
    workspace_kind?: WorkspaceKind;        // #1750
    workspace_hub_url?: string | null;     // #1750
    worker_policy?: WorkerPolicyPatch;     // #1780 Stage B
    ontology_loops?: Partial<OntologyLoops>;
  },
  actor?: string,
  source?: string,
  meta?: { tokenHashPrefix?: string | null; ip?: string | null },
): Promise<OrgRuntimeConfig> {
  const before = await getRuntimeConfig();
  const hooks = { ...before.hooks, ...(patch.hooks ?? {}) };
  const writebackNotice = patch.writeback_notice !== undefined ? patch.writeback_notice : before.writeback_notice;
  const workRoots = patch.work_roots !== undefined ? patch.work_roots : before.work_roots;
  //  안 건드린 목록은 DB 원본을 그대로 둔다 — before 는 매니지드에서 늘 빈 목록이라, 그것을 되쓰면 무관한 저장이 적힌 값을 지운다.
  const hostStored = storedHostAllowlists((await itemsPool.query(
    `SELECT ${HOST_ALLOWLISTS.join(", ")} FROM org_runtime_config WHERE id=1`)).rows[0] as Record<string, unknown> | undefined);
  const allowedAuthEnvs = patch.allowed_auth_envs !== undefined ? patch.allowed_auth_envs : hostStored.allowed_auth_envs;
  const urlAllowlist = patch.url_allowlist !== undefined ? patch.url_allowlist.map((s) => s.toLowerCase()) : before.url_allowlist;
  const allowedDbSecretRefs = patch.allowed_db_secret_refs !== undefined ? patch.allowed_db_secret_refs : hostStored.allowed_db_secret_refs;
  const allowedDbHosts = patch.allowed_db_hosts !== undefined ? patch.allowed_db_hosts.map((s) => s.toLowerCase()) : hostStored.allowed_db_hosts;
  const allowedInternalHosts = patch.allowed_internal_hosts !== undefined ? patch.allowed_internal_hosts.map((s) => s.toLowerCase()) : hostStored.allowed_internal_hosts;
  const writeTools = patch.write_tools !== undefined ? patch.write_tools : before.write_tools;
  const pullTools = patch.pull_tools !== undefined ? patch.pull_tools : before.pull_tools;
  // #892 — before 는 이미 resolve 된 값이라 되써도 기본값이 굳는 문제가 없다(embedding/storage 와 달리
  //  '미설정' 과 '기본값' 을 구분할 이유가 없는 단순 화이트리스트).
  const relayDecisions = patch.hook_relay_decisions !== undefined ? patch.hook_relay_decisions : before.hook_relay_decisions;
  // #1008 — run-custom 캐시 유효기간(ms). null=무제한. before 는 이미 정규화된 값이라 되써도 안전(화이트리스트 idiom, relay 와 동일).
  const hookGraceMs = patch.hook_grace_ms !== undefined ? patch.hook_grace_ms : before.hook_grace_ms;
  // #1060 — 자동 백필 일시중지 플래그. before 는 이미 정규화된 boolean 이라 되써도 안전(relay/grace 와 동일 화이트리스트 idiom).
  const embeddingBackfillPaused = patch.embedding_backfill_paused !== undefined ? patch.embedding_backfill_paused : before.embedding_backfill_paused;
  const knowledgeChunkSearch = patch.knowledge_chunk_search !== undefined ? patch.knowledge_chunk_search : before.knowledge_chunk_search;   // #5204 — 같은 idiom
  // #1245 — 온톨로지 가이드 주입 토글. 단순 boolean(되쓰기 안전 — relay/grace/backfill 과 동일 idiom).
  const injectOntologyGuide = patch.inject_ontology_guide !== undefined ? patch.inject_ontology_guide : before.inject_ontology_guide;
  // #1454 S2~S5 — 매니지드 표면 노브 4종. before 는 이미 safe-fold 된 값이고 fold(기본값) == 컬럼 DEFAULT 라
  //  되써도 '미설정'이 굳지 않는다(화이트리스트 idiom — relay/grace 와 동일. embedding 류의 env 시드 구분이 없다).
  const uiNav = patch.ui_nav !== undefined ? uiNavSafe(patch.ui_nav) : before.ui_nav;
  const announcement = patch.announcement !== undefined ? announcementSafe(patch.announcement) : before.announcement;
  const uiProfile = patch.ui_profile !== undefined ? uiProfileSafe(patch.ui_profile) : before.ui_profile;
  const usageUrl = patch.usage_url !== undefined ? usageUrlSafe(patch.usage_url) : before.usage_url;
  const uiMode = patch.ui_mode !== undefined ? uiModeSafe(patch.ui_mode) : before.ui_mode; // #1719
  const workspaceKind = patch.workspace_kind !== undefined ? workspaceKindSafe(patch.workspace_kind) : before.workspace_kind; // #1750
  const workspaceHubUrl = patch.workspace_hub_url !== undefined ? usageUrlSafe(patch.workspace_hub_url) : before.workspace_hub_url; // #1750
  // 임베딩 설정 — 저장 시 정규화(잡값/알 수 없는 provider → off). 시크릿 미저장(auth_env_ref=env 이름만).
  //  #688 두 가지 보존: ① '명시적 끄기'({provider:'off',explicit:true})는 normalize 로 마커를 벗기지 않고 그대로 저장
  //  (env 시드 부활 금지). ② embedding_config 를 안 건드린 저장은 DB '원본'을 유지 — before(resolved)를 되쓰면
  //  env 시드 값이 DB 로 굳고(미설정→영구화) 명시적 off 마커도 소실된다(둘 다 실제로 겪은 함정).
  let embeddingConfig: unknown;
  if (patch.embedding_config !== undefined) {
    embeddingConfig = isExplicitEmbeddingOff(patch.embedding_config)
      ? { ...EMBEDDING_OFF, explicit: true }
      : normalizeEmbeddingConfig(patch.embedding_config);
  } else {
    const raw = await itemsPool.query(`SELECT embedding_config FROM org_runtime_config WHERE id=1`);
    embeddingConfig = (raw.rows[0] as { embedding_config?: unknown } | undefined)?.embedding_config ?? null;
  }
  // 저장소 정책(#813) — embedding_config 와 같은 규칙: **안 건드린 저장은 DB 원본을 그대로 둔다.**
  //  before(resolved)를 되쓰면 env 시드/기본값이 DB 로 굳어 '미설정' 상태가 영구히 사라진다(#688 에서 겪은 함정).
  let storagePolicy: unknown;
  if (patch.storage_policy !== undefined) {
    storagePolicy = normalizeStoragePolicy({ ...before.storage_policy, ...patch.storage_policy });
  } else {
    const raw = await itemsPool.query(`SELECT storage_policy FROM org_runtime_config WHERE id=1`);
    storagePolicy = (raw.rows[0] as { storage_policy?: unknown } | undefined)?.storage_policy ?? {};
  }
  // 호출 감사로그 보관 정책(#1082) — storage_policy 와 동일 규칙: **안 건드린 저장은 DB 원본을 그대로 둔다**(before 되쓰기 금지).
  let callLogPolicy: unknown;
  if (patch.call_log_policy !== undefined) {
    callLogPolicy = normalizeCallLogPolicy({ ...before.call_log_policy, ...patch.call_log_policy });
  } else {
    const raw = await itemsPool.query(`SELECT call_log_policy FROM org_runtime_config WHERE id=1`);
    callLogPolicy = (raw.rows[0] as { call_log_policy?: unknown } | undefined)?.call_log_policy ?? {};
  }
  // per-session 메모리 정책(#1059 D) — storage_policy 와 동일 규칙: **안 건드린 저장은 DB 원본을 그대로 둔다**
  //  (before(resolved) 되쓰면 env 시드/기본값이 DB 로 굳어 '미설정' 이 사라진다 — #688 함정).
  let sessionMemoryPolicy: unknown;
  if (patch.session_memory_policy !== undefined) {
    sessionMemoryPolicy = normalizeSessionMemoryPolicy({ ...before.session_memory_policy, ...patch.session_memory_policy });
  } else {
    const raw = await itemsPool.query(`SELECT session_memory_policy FROM org_runtime_config WHERE id=1`);
    sessionMemoryPolicy = (raw.rows[0] as { session_memory_policy?: unknown } | undefined)?.session_memory_policy ?? {};
  }
  // 앱 worker 예산 정책(#1780 Stage B) — 위와 동일 규칙: **안 건드린 저장은 DB 원본을 그대로 둔다**(before 되쓰기 금지).
  //  before(resolved) 를 되쓰면 코드 기본값이 DB 로 굳어 '미설정'(= 기본값을 따라감)이 사라진다.
  let workerPolicy: unknown;
  if (patch.worker_policy !== undefined) {
    workerPolicy = normalizeWorkerPolicy({ ...before.worker_policy, ...patch.worker_policy });
  } else {
    const raw = await itemsPool.query(`SELECT worker_policy FROM org_runtime_config WHERE id=1`);
    workerPolicy = (raw.rows[0] as { worker_policy?: unknown } | undefined)?.worker_policy ?? {};
  }
  // idle 회수 정책(#1059 F) — storage/session-memory 와 동일 규칙: **안 건드린 저장은 DB 원본을 그대로 둔다**(before 되쓰기 금지).
  let sessionReclaimPolicy: unknown;
  if (patch.session_reclaim_policy !== undefined) {
    sessionReclaimPolicy = normalizeSessionReclaimPolicy({ ...before.session_reclaim_policy, ...patch.session_reclaim_policy });
  } else {
    const raw = await itemsPool.query(`SELECT session_reclaim_policy FROM org_runtime_config WHERE id=1`);
    sessionReclaimPolicy = (raw.rows[0] as { session_reclaim_policy?: unknown } | undefined)?.session_reclaim_policy ?? {};
  }
  // 위탁 태스크 정책(#1101) — 위와 동일 규칙: **안 건드린 저장은 DB 원본을 그대로 둔다**(before 되쓰기 금지).
  let delegatePolicy: unknown;
  if (patch.delegate_policy !== undefined) {
    delegatePolicy = normalizeDelegatePolicy({ ...before.delegate_policy, ...patch.delegate_policy });
  } else {
    const raw = await itemsPool.query(`SELECT delegate_policy FROM org_runtime_config WHERE id=1`);
    delegatePolicy = (raw.rows[0] as { delegate_policy?: unknown } | undefined)?.delegate_policy ?? {};
  }
  // 맥락관리 잡 실행 신원(#4012 T1) — 위와 동일 규칙: **안 건드린 저장은 DB 원본을 그대로 둔다**.
  //  ⚠ before 를 병합의 바닥으로 쓰지 않는다 — before 는 env 시드가 섞인 resolved 값이라, 관리탭에서
  //   실행 멤버를 **지운** 저장이 시드로 되살아난다(사람이 끈 것이 안 꺼진다). patch 를 그대로 정규화한다.
  let contextJobPolicy: unknown;
  if (patch.context_job_policy !== undefined) {
    contextJobPolicy = normalizeContextJobPolicy(patch.context_job_policy);
  } else {
    const raw = await itemsPool.query(`SELECT context_job_policy FROM org_runtime_config WHERE id=1`);
    contextJobPolicy = (raw.rows[0] as { context_job_policy?: unknown } | undefined)?.context_job_policy ?? {};
  }
  // 서술 형식 — 위와 같은 규칙: 안 건드린 저장은 DB 원본을 그대로 둔다. 건드리면 **DB 원본** 위에 patch 를 얹는다
  //  (resolved 를 바닥으로 쓰면 기본값 전부가 원본에 굳는다).
  //  읽기 실패를 삼키지 않는다 — 빈 값으로 접으면 이 저장이 조직의 기존 형식을 {} 로 덮어 지운다.
  const wfRaw = await itemsPool.query(`SELECT writing_format FROM org_runtime_config WHERE id=1`)
    .then((r) => (r.rows[0] as { writing_format?: unknown } | undefined)?.writing_format ?? {});
  const writingFormat: unknown = patch.writing_format !== undefined ? mergeWritingFormatRaw(wfRaw, patch.writing_format) : wfRaw;
  // 세션 공유(#905 C1) — storage_policy 와 동일 규칙: **안 건드린 저장은 DB 원본을 그대로 둔다**(before 되쓰기 금지).
  //  건드리면 before(resolved) 위에 patch 를 얹어 정규화(잡값·미지원 하네스·범위초과 방어).
  let sessionShare: unknown;
  if (patch.session_share !== undefined) {
    sessionShare = normalizeSessionShare(before.session_share, patch.session_share);
  } else {
    const raw = await itemsPool.query(`SELECT session_share FROM org_runtime_config WHERE id=1`);
    sessionShare = (raw.rows[0] as { session_share?: unknown } | undefined)?.session_share ?? null;
  }
  // OIDC 설정(#1520) — 위 정책들과 같은 규칙: **안 건드린 저장은 DB 원본을 그대로 둔다**.
  //  before.oidc_config 는 DB 원본의 정규화형이라(env 시드를 섞지 않는다) 병합의 바닥으로 안전하다.
  //  ⚠ client_secret 은 patch 에 undefined 면 보존된다 — 관리탭이 시크릿을 매번 다시 입력하지 않아도 되게.
  const oidcConfig = patch.oidc_config !== undefined
    ? mergeOidcSettings(before.oidc_config, patch.oidc_config)
    : before.oidc_config;

  await dataStores.agents(itemsPool).query(
    `INSERT INTO org_runtime_config(id, hooks, writeback_notice, work_roots, allowed_auth_envs, url_allowlist, allowed_db_secret_refs, allowed_db_hosts, allowed_internal_hosts, write_tools, pull_tools, embedding_config, storage_policy, call_log_policy, session_memory_policy, session_reclaim_policy, delegate_policy, hook_relay_decisions, session_share, hook_grace_ms, embedding_backfill_paused, knowledge_chunk_search, inject_ontology_guide, oidc_config, ui_nav, announcement, ui_profile, usage_url, ui_mode, workspace_kind, workspace_hub_url, worker_policy, context_job_policy, writing_format, version, updated_at, updated_by)
       VALUES(1,$1::jsonb,$2,$3::jsonb,$4::jsonb,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb,$11::jsonb,$12::jsonb,$20::jsonb,$18::jsonb,$19::jsonb,$22::jsonb,$14::jsonb,$15::jsonb,$16,$17,$33,$21,$27::jsonb,$23::jsonb,$24::jsonb,$25,$26,$28,$29,$30,$31::jsonb,$32::jsonb,$34::jsonb,1,now(),$13)
     ON CONFLICT (tenant_id, id) DO UPDATE SET hooks=EXCLUDED.hooks, writeback_notice=EXCLUDED.writeback_notice,
       work_roots=EXCLUDED.work_roots, allowed_auth_envs=EXCLUDED.allowed_auth_envs, url_allowlist=EXCLUDED.url_allowlist,
       allowed_db_secret_refs=EXCLUDED.allowed_db_secret_refs, allowed_db_hosts=EXCLUDED.allowed_db_hosts,
       allowed_internal_hosts=EXCLUDED.allowed_internal_hosts,
       write_tools=EXCLUDED.write_tools, pull_tools=EXCLUDED.pull_tools, embedding_config=EXCLUDED.embedding_config,
       storage_policy=EXCLUDED.storage_policy, call_log_policy=EXCLUDED.call_log_policy,
       session_memory_policy=EXCLUDED.session_memory_policy, session_reclaim_policy=EXCLUDED.session_reclaim_policy,
       delegate_policy=EXCLUDED.delegate_policy, hook_relay_decisions=EXCLUDED.hook_relay_decisions,
       session_share=EXCLUDED.session_share, hook_grace_ms=EXCLUDED.hook_grace_ms,
       embedding_backfill_paused=EXCLUDED.embedding_backfill_paused, knowledge_chunk_search=EXCLUDED.knowledge_chunk_search,
       inject_ontology_guide=EXCLUDED.inject_ontology_guide, oidc_config=EXCLUDED.oidc_config,
       ui_nav=EXCLUDED.ui_nav, announcement=EXCLUDED.announcement, ui_profile=EXCLUDED.ui_profile, usage_url=EXCLUDED.usage_url,
       ui_mode=EXCLUDED.ui_mode, workspace_kind=EXCLUDED.workspace_kind, workspace_hub_url=EXCLUDED.workspace_hub_url, worker_policy=EXCLUDED.worker_policy,
       context_job_policy=EXCLUDED.context_job_policy, writing_format=EXCLUDED.writing_format,
       version=org_runtime_config.version+1, updated_at=now(), updated_by=EXCLUDED.updated_by`,
    [JSON.stringify(hooks), writebackNotice, JSON.stringify(workRoots),
     JSON.stringify(allowedAuthEnvs), JSON.stringify(urlAllowlist), JSON.stringify(allowedDbSecretRefs), JSON.stringify(allowedDbHosts), JSON.stringify(allowedInternalHosts), JSON.stringify(writeTools), JSON.stringify(pullTools), JSON.stringify(embeddingConfig), JSON.stringify(storagePolicy), actor ?? null, JSON.stringify(relayDecisions), JSON.stringify(sessionShare), hookGraceMs, embeddingBackfillPaused, JSON.stringify(sessionMemoryPolicy), JSON.stringify(sessionReclaimPolicy), JSON.stringify(callLogPolicy), injectOntologyGuide, JSON.stringify(delegatePolicy),
     // #1454 S2~S5 — announcement 는 null 이면 SQL NULL(json 'null' 이 아니라 컬럼 NULL — 미표시의 정본 표현).
     JSON.stringify(uiNav), announcement === null ? null : JSON.stringify(announcement), uiProfile, usageUrl,
     JSON.stringify(oidcConfig), uiMode, workspaceKind, workspaceHubUrl, JSON.stringify(workerPolicy), JSON.stringify(contextJobPolicy), knowledgeChunkSearch, JSON.stringify(writingFormat)],
  );
  //  위 INSERT 의 자리번호 목록에 끼우지 않고 따로 쓴다 — 보낸 키만 덮고 나머지 키는 DB 값을 그대로 둔다.
  if (patch.ontology_loops !== undefined) {
    const set: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(patch.ontology_loops)) if (typeof v === "boolean" && k in ontologyLoopsSafe({})) set[k] = v;
    await dataStores.agents(itemsPool).query(`UPDATE org_runtime_config SET ontology_loops = ontology_loops || $1::jsonb WHERE id = 1 AND tenant_id = ${TENANT_DEFAULT_EXPR}`, [JSON.stringify(set)]);
  }
  // 저장 즉시 반영 — /readyz 임계치·로그 재니터가 캐시를 들고 있다(게이트웨이 재시작 없이 먹어야 한다).
  if (patch.storage_policy !== undefined) invalidateStoragePolicyCache();
  if (patch.session_memory_policy !== undefined) invalidateSessionMemoryPolicyCache(); // #1059 D — 저장 즉시 다음 세션 생성이 새 캡을 본다
  if (patch.session_reclaim_policy !== undefined) invalidateSessionReclaimPolicyCache(); // #1059 F — 저장 즉시 다음 reaper tick 이 새 TTL 을 본다
  if (patch.delegate_policy !== undefined) invalidateDelegatePolicyCache(); // #1101 — 저장 즉시 다음 스케줄러 tick 이 새 stall 상한을 본다
  if (patch.writing_format !== undefined) invalidateWritingFormatCache(); // 저장 즉시 다음 저장 판정 · 증류 프롬프트가 새 형식을 본다(다른 프로세스는 TTL 안에)
  const after = await getRuntimeConfig();
  await audit("org_runtime_config", "1", "update", before, after, actor, source, meta);
  return after;
}

// #688 유효 임베딩 설정의 출처(관리 UI 안내) — db(관리탭 on)·db-off(명시적 끄기)·env(.env 시드)·off(미설정).
//  getRuntimeConfig 는 resolved 만 주므로 출처 판정은 DB 원본으로 별도 조회.
export async function getEmbeddingConfigSource(): Promise<"db" | "db-off" | "env" | "off"> {
  try {
    const r = await itemsPool.query(`SELECT embedding_config FROM org_runtime_config WHERE id=1`);
    return embeddingConfigSource((r.rows[0] as { embedding_config?: unknown } | undefined)?.embedding_config ?? null);
  } catch {
    return embeddingConfigSource(null); // 테이블 부재(부트스트랩 전) — env/off 로 판정
  }
}

// 노브 정책 출처 판정(#1313 R47) — 5벌이 컬럼명만 다른 같은 코드였다.
//  getRuntimeConfig 는 resolved 만 주므로 출처 판정은 DB 원본으로 별도 조회한다(임베딩과 같은 방식).
//  ⚠ column 은 **코드 리터럴만** 온다(아래 5개 래퍼) — 사용자 입력이 들어오는 자리가 아니다.
//  ⚠ 테이블 부재(부트스트랩 전)면 조회가 던진다 → null 로 판정해 env/default 를 답한다(throw 금지).
async function policySourceOf(
  column: string,
  judge: (dbRaw: unknown) => "db" | "env" | "default",
): Promise<"db" | "env" | "default"> {
  try {
    const r = await itemsPool.query(`SELECT ${column} FROM org_runtime_config WHERE id=1`);
    return judge((r.rows[0] as Record<string, unknown> | undefined)?.[column] ?? null);
  } catch {
    return judge(null); // 테이블 부재(부트스트랩 전)
  }
}

// 저장소 정책(#813)의 출처(관리 UI 안내) — db(관리탭 저장)·env(.env 시드)·default(코드 기본값).
export function getStoragePolicySource(): Promise<"db" | "env" | "default"> {
  return policySourceOf("storage_policy", storagePolicySource);
}

// 호출 감사로그 보관 정책(#1082)의 출처(관리 UI 안내) — db(관리탭 저장)·env(.env 시드)·default(코드 기본값 90일).
export function getCallLogPolicySource(): Promise<"db" | "env" | "default"> {
  return policySourceOf("call_log_policy", callLogPolicySource);
}

// per-session 메모리 정책(#1059 D)의 출처(관리 UI 안내) — db(관리탭 저장)·env(.env 시드)·default(코드 기본값).
export function getSessionMemoryPolicySource(): Promise<"db" | "env" | "default"> {
  return policySourceOf("session_memory_policy", sessionMemoryPolicySource);
}

// idle 회수 정책(#1059 F)의 출처(관리 UI 안내) — db(관리탭 저장)·env(.env 시드)·default(코드 기본값).
export function getSessionReclaimPolicySource(): Promise<"db" | "env" | "default"> {
  return policySourceOf("session_reclaim_policy", sessionReclaimPolicySource);
}

// 위탁 태스크 정책(#1101)의 출처(관리 UI 안내) — db(관리탭 저장)·env(.env 시드)·default(코드 기본값).
export function getDelegatePolicySource(): Promise<"db" | "env" | "default"> {
  return policySourceOf("delegate_policy", delegatePolicySource);
}

// 맥락관리 잡 실행 신원(#4012 T1)의 출처(관리 UI 안내) — db(관리탭 저장)·env(.env 시드)·default(미설정).
export function getContextJobPolicySource(): Promise<"db" | "env" | "default"> {
  return policySourceOf("context_job_policy", contextJobPolicySource);
}

/**
 * #4051 — 실행 멤버가 **한 번도 정해진 적 없을 때만** 이 멤버로 채운다. 채웠으면 true.
 *
 *  «정해진 적 없음» = DB 원본에 `runner_member` 키가 없고 env 시드도 없다. 관리자가 비운 것(키가 있고 null)은 결정이라
 *   건드리지 않는다(normalizeContextJobPolicy 머리말 — 비운 것이 되살아나면 사람이 끈 것이 안 꺼진다).
 *  ⚠ 판정과 쓰기를 **한 문장**으로 한다(WHERE 에 조건). updateRuntimeConfig 로 «읽고 → 쓰면» 그 사이에 관리자가 정한
 *   값을 덮을 수 있고, 두 사람이 동시에 연결하면 나중 사람이 이긴다 — 여기서는 먼저 쓴 사람만 남는다.
 */
export async function fillContextJobRunnerIfUnset(memberId: string, actor: string, source: string): Promise<boolean> {
  const clean = normalizeContextJobPolicy({ runner_member: memberId }).runner_member;
  if (!clean) return false;
  if (contextJobPolicySource({}) === "env") return false;   // env 시드가 값이다 — 기본값 자리가 비어 있지 않다
  const before = await getRuntimeConfig();
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_runtime_config
        SET context_job_policy = $1::jsonb, version = version + 1, updated_at = now(), updated_by = $2
      WHERE id = 1 AND tenant_id = ${TENANT_DEFAULT_EXPR}
        AND NOT (COALESCE(context_job_policy, '{}'::jsonb) ? 'runner_member')`,
    [JSON.stringify({ runner_member: clean }), actor],
  );
  if (!r.rowCount) return false;
  const after = await getRuntimeConfig();
  await audit("org_runtime_config", "1", "update", before, after, actor, source);
  return true;
}

// ── 매니지드 표면 노브 4종만 경량 조회(#1454 S2~S5) — /api/ui/me 전용. ──
//  me 는 모든 화면이 부팅마다 부르는 핫패스라 getRuntimeConfig(정책 resolve 전량)를 태우지 않고 4컬럼만 읽는다.
//  **fail-open**: 테이블/컬럼 부재(구 DB·부트스트랩 전)·조회 실패에도 me 는 살아야 하므로 기본값(= 기존 동작:
//  전탭 노출·배너 없음·full 프로파일·칩 없음)으로 접는다 — me 핸들러의 다른 보강 조회들과 같은 규약.
export interface UiSurfaceConfig {
  ui_nav: UiNavConfig;
  announcement: UiAnnouncement | null;
  ui_profile: UiProfile;
  usage_url: string | null;
  ui_mode: UiMode; // #1719 — 기본 화면 셸(v2|classic). 프론트 boot 가 셸을 고르기 전에 me 로 받는다.
  workspace_kind: WorkspaceKind; // #1750 — 좌상단 스위처가 '개인/팀' 배지·동선을 정한다.
  workspace_hub_url: string | null; // #1750 — 스위처의 '다른 워크스페이스·만들기' 링크(매니지드 허브). null = 링크 없음.
}
export async function getUiSurface(): Promise<UiSurfaceConfig> {
  try {
    const r = await itemsPool.query(`SELECT ui_nav, announcement, ui_profile, usage_url, ui_mode, workspace_kind, workspace_hub_url FROM org_runtime_config WHERE id=1`);
    const row = r.rows[0] as Record<string, unknown> | undefined;
    return {
      ui_nav: uiNavSafe(row?.ui_nav),
      announcement: announcementSafe(row?.announcement),
      ui_profile: uiProfileSafe(row?.ui_profile),
      usage_url: usageUrlSafe(row?.usage_url),
      ui_mode: uiModeSafe(row?.ui_mode),
      workspace_kind: workspaceKindSafe(row?.workspace_kind),
      workspace_hub_url: usageUrlSafe(row?.workspace_hub_url),
    };
  } catch {
    return { ui_nav: {}, announcement: null, ui_profile: "full", usage_url: null, ui_mode: "v2", workspace_kind: "team", workspace_hub_url: null };
  }
}

// ── 수집 실행 세션 크기(#4213 T11) — org_runtime_config.collect_session_policy 한 칸 ─────────────────
//  member-ai-connectors · app_bundle_policy 와 같은 «한 칸 전용 입구» 다: getRuntimeConfig 의 큰 SELECT · org_runtime_update 에 섞지 않는다.
//   ① 이 칸만 바꾸는 관리 화면([수집 · 증류 ▸ 수집기 설정 ▸ Claude 커넥터 수집])이 보안 필드와 묶인 입구를 지나지 않게.
//   ② 큰 SELECT 가 새 칸을 부르면 스키마보다 먼저 뜬 게이트웨이의 런타임 설정 읽기가 통째로 깨진다 — 여기서는 이 칸 읽기만 실패하고,
//      세션 생성은 정책 캐시의 폴백(기본값)으로 뜬다.
//  저장은 «안 건드린 칸은 그대로» 를 따로 지킬 필요가 없다 — 이 칸만 쓴다. null = 저장값을 비워 기본값으로 되돌리기.

async function collectSessionPolicyRaw(): Promise<unknown> {
  const r = await itemsPool.query(`SELECT collect_session_policy FROM org_runtime_config WHERE id=1`);
  return (r.rows[0] as { collect_session_policy?: unknown } | undefined)?.collect_session_policy ?? null;
}

export type ClaudeCollectRunner = "model" | "direct";

/** 워크스페이스 설정을 읽어 기존 실행과 직접 읽기 중 하나를 고른다. 읽기 실패를 기본값으로 접지 않는다. */
export async function getClaudeCollectRunner(): Promise<ClaudeCollectRunner> {
  // 새 칸을 만들기 전인 배포 창에도 기존 모델 수집은 계속 돈다. DB 오류는 호출자에게 보낸다.
  const r = await itemsPool.query("SELECT to_jsonb(c)->>'collect_claude_direct' AS collect_claude_direct FROM org_runtime_config c WHERE id=1");
  return r.rows[0]?.collect_claude_direct === "true" ? "direct" : "model";
}

export async function setClaudeCollectRunner(runner: ClaudeCollectRunner, ctx: { actor?: string; source?: string } = {}): Promise<void> {
  const before = await getClaudeCollectRunner();
  await dataStores.agents(itemsPool).query(
    `INSERT INTO org_runtime_config(id, collect_claude_direct, updated_at, updated_by) VALUES(1,$1,now(),$2)
     ON CONFLICT (tenant_id,id) DO UPDATE SET collect_claude_direct=EXCLUDED.collect_claude_direct,
       version=org_runtime_config.version+1, updated_at=now(), updated_by=EXCLUDED.updated_by`,
    [runner === "direct", ctx.actor ?? null]);
  await audit("org_runtime_config", "1", "collect_claude_direct", { runner: before }, { runner }, ctx.actor, ctx.source);
}

/** 유효 크기 — DB 우선, 비면 env 시드 → 1,024/640. 못 읽으면 **던진다**(세션 생성 쪽 캐시가 마지막 값 → 기본값으로 받는다). */
export async function getCollectSessionPolicy(): Promise<CollectSessionPolicy> {
  return resolveCollectSessionPolicy(await collectSessionPolicyRaw());
}

/** 화면 안내용 — 유효 크기 · 출처 · 되돌리면 될 값(env 시드가 있으면 그 값). */
export async function getCollectSessionPolicyView(): Promise<CollectSessionPolicy & { source: "db" | "env" | "default"; reset_to: CollectSessionPolicy }> {
  const raw = await collectSessionPolicyRaw();
  return { ...resolveCollectSessionPolicy(raw), source: collectSessionPolicySource(raw), reset_to: resolveCollectSessionPolicy({}) };
}

/**
 * 크기 저장 — 이 칸만 쓴다. patch 는 지금 유효 값 위에 얹어 정규화(예약 ≤ 상한)하고, null 이면 저장값을 비운다.
 *  지금 값을 못 읽으면 던진다(못 읽음을 «기본값 위에 얹기» 로 접지 않는다). 감사에 남기고, 저장 즉시 다음 수집 실행이 새 크기를 본다.
 */
export async function setCollectSessionPolicy(
  patch: CollectSessionPolicyPatch | null, ctx: { actor?: string; source?: string } = {},
): Promise<CollectSessionPolicy> {
  const beforeRaw = await collectSessionPolicyRaw();
  const next = patch === null ? {} : normalizeCollectSessionPolicy({ ...resolveCollectSessionPolicy(beforeRaw), ...patch });
  //  행이 없는 워크스페이스(처음 저장)도 있다 — 다른 칸은 전부 컬럼 기본값으로 선다.
  await dataStores.agents(itemsPool).query(
    `INSERT INTO org_runtime_config(id, collect_session_policy, updated_at, updated_by) VALUES(1, $1::jsonb, now(), $2)
     ON CONFLICT (tenant_id, id) DO UPDATE SET collect_session_policy=EXCLUDED.collect_session_policy,
       version=org_runtime_config.version+1, updated_at=now(), updated_by=EXCLUDED.updated_by`,
    [JSON.stringify(next), ctx.actor ?? null]);
  invalidateCollectSessionPolicyCache();
  await audit("org_runtime_config", "1", "collect_session_policy", beforeRaw ?? {}, next, ctx.actor, ctx.source);
  return resolveCollectSessionPolicy(next);
}

// ── 조직 기록 범위(#5016 후속) — record_scope_policy{scope, exclude_roots} + 종전 work_roots 칸 ─────────────────
//  «한 칸 전용 입구» 규약(위 collect_session_policy 와 같다): getRuntimeConfig 의 큰 SELECT · org_runtime_update 에 섞지 않는다.
//   큰 SELECT 가 새 칸을 부르면 스키마보다 먼저 뜬 게이트웨이의 런타임 설정 읽기가 통째로 깨진다 — 여기서는 이 읽기만 실패한다
//   (구성원 컴퓨터는 받기에 실패하면 가진 사본을 그대로 쓴다 — kit/hooks/record-scope.mjs syncScopeSettings).
//  work_roots 는 종전처럼 org_runtime_update 로도 바뀐다(같은 칸). 규칙·모양은 store/record-scope.ts.

/** 조직 기록 범위. 못 읽으면 던진다(«못 읽음» 을 «작업 폴더에서만 · 빈 목록» 으로 접으면 구성원 컴퓨터가 조직 줄을 잃는다). */
export async function getOrgRecordScope(): Promise<OrgRecordScope> {
  const r = await itemsPool.query(`SELECT record_scope_policy, work_roots, updated_at FROM org_runtime_config WHERE id=1`);
  const row = r.rows[0] as { record_scope_policy?: unknown; work_roots?: unknown; updated_at?: unknown } | undefined;
  return parseOrgRecordScope(row?.record_scope_policy, row?.work_roots, row?.updated_at);
}

/** 조직 기록 범위 저장 — 준 칸만 바꾼다(방식 · 허용 목록 · 제외 목록). 경로 꼴은 호출자가 검사한다(assertRootForms). 감사에 남긴다.
 *  ⚠ «읽고 → 합쳐 → 통째로 쓰기» 를 하지 않는다 — 한 문장 안에서 준 키만 얹는다(record_scope_policy 는 jsonb `||` 로 키 단위,
 *   work_roots 는 줄 때만). 그래야 같은 순간 다른 관리자가 다른 칸을 저장하거나 org_runtime_update 가 work_roots 를 바꿔도
 *   그 값을 옛 읽기로 되돌려 덮지 않고, 안 건드린 work_roots 를 이 칸의 정리 규칙(200개 · 1000자)으로 잘라 쓰지도 않는다. */
export async function setOrgRecordScope(
  patch: { scope?: RecordScope; work_roots?: string[]; exclude_roots?: string[] }, ctx: { actor?: string; source?: string } = {},
): Promise<OrgRecordScope> {
  const before = await getOrgRecordScope();
  const policyPatch: Record<string, unknown> = {};
  if (patch.scope !== undefined) policyPatch.scope = patch.scope;
  if (patch.exclude_roots !== undefined) policyPatch.exclude_roots = cleanRootList(patch.exclude_roots);
  const workRoots = patch.work_roots !== undefined ? JSON.stringify(cleanRootList(patch.work_roots)) : null;
  //  행이 없는 워크스페이스(처음 저장)도 있다 — 다른 칸은 전부 컬럼 기본값으로 선다.
  await dataStores.agents(itemsPool).query(
    `INSERT INTO org_runtime_config(id, record_scope_policy, work_roots, updated_at, updated_by)
       VALUES(1, $1::jsonb, COALESCE($2::jsonb, '[]'::jsonb), now(), $3)
     ON CONFLICT (tenant_id, id) DO UPDATE SET
       record_scope_policy = COALESCE(org_runtime_config.record_scope_policy, '{}'::jsonb) || $1::jsonb,
       work_roots = COALESCE($2::jsonb, org_runtime_config.work_roots),
       version=org_runtime_config.version+1, updated_at=now(), updated_by=EXCLUDED.updated_by`,
    [JSON.stringify(policyPatch), workRoots, ctx.actor ?? null]);
  const after = await getOrgRecordScope();
  await audit("org_runtime_config", "1", "record_scope", before, after, ctx.actor, ctx.source);
  return after;
}

// ── 서술 형식 읽기 캐시 ──
//  지식 저장마다(뒤따르는 PR 에선 지식 읽기마다) 형식을 읽는다 — 형식을 켜지 않은 조직(기본값)까지 저장마다 조회가 하나 늘던 자리다
//  (2026-10-14 리뷰 H). 그래서 짧게 기억한다.
//  ★ **워크스페이스별** 캐시다(org/tenant-ttl-cache.ts — 정책 캐시들이 쓰는 그 통로, 열쇠 = 요청의 워크스페이스 컨텍스트).
//   매니지드 게이트웨이는 한 프로세스가 여러 워크스페이스를 돌리고 org_runtime_config 행은 워크스페이스마다 하나다(행 보안이 가른다).
//   전역 한 칸이면 먼저 읽은 워크스페이스의 형식으로 남의 저장을 거부하거나 통과시킨다.
//  원본(jsonb)을 기억하고 읽을 때마다 resolve 한다 — 받은 쪽이 형식 객체를 고쳐도 캐시가 오염되지 않는다.
//  무효화: 이 프로세스의 저장은 updateRuntimeConfig 가 곧바로 비운다(invalidateWritingFormatCache). 다른 게이트웨이 프로세스는
//   TTL(30초 — 다른 정책 캐시와 같은 값) 안에 따라온다. 못 읽으면 이 워크스페이스의 마지막 값 → 기본값(꺼짐 — 종전 fail-open 과 같은 방향).
//  시계는 부를 때 읽는다(() => Date.now()) — 시험이 가짜 시계로 수명을 잰다.
const WRITING_FORMAT_TTL_MS = 30_000;
const writingFormatRaw = tenantTtlCache<unknown>(WRITING_FORMAT_TTL_MS, () => null, () => Date.now());

/** 지식 저장 경로용 — 설정 전체를 읽지 않고 서술 형식만(워크스페이스별 30초 캐시). 테이블·컬럼이 없으면(부트스트랩 전·구 DB) 기본값. */
export async function getWritingFormat(): Promise<WritingFormat> {
  const raw = await writingFormatRaw.get(async () => {
    const r = await itemsPool.query(`SELECT writing_format FROM org_runtime_config WHERE id=1`);
    return (r.rows[0] as { writing_format?: unknown } | undefined)?.writing_format ?? null;
  });
  return resolveWritingFormat(raw);
}

/**
 * 서술 형식 캐시를 비운다 — updateRuntimeConfig 가 writing_format 을 저장한 직후 부른다(DB 를 직접 고친 시험·도구도 부른다).
 *  이 워크스페이스만이 아니라 **전부** 비운다: 등록부 모드(셀프호스트 다중 워크스페이스)에서 primary 는 컨텍스트 없는 요청과
 *  primary 컨텍스트의 정비(증류 크론)라는 두 열쇠로 읽힌다 — 한 열쇠만 비우면 다른 쪽이 TTL 동안 옛 형식으로 증류한다.
 *  형식 저장은 드문 관리 행위라, 다른 워크스페이스가 다음 조회 한 번 DB 를 다시 읽는 값은 무시할 만하다(남의 값을 섞지는 않는다).
 */
export function invalidateWritingFormatCache(): void {
  writingFormatRaw.invalidateAll();
}
