// delivery ▸ runtime-config — 런타임 설정(훅 on/off·work-roots·너지·정책·임베딩) 조회/수정.
import { WRITING_RULE_IDS, WRITING_RULE_LEVELS, WRITING_LIMIT_BOUNDS, WRITING_SURFACES, type WritingFormatPatch } from "../../org/policies/writing-format.js";
import type { Capability, CapabilityCtx } from "../types.js";
import { z } from "zod";
import { HttpError } from "../rest-util.js";
import type { LivelyUser } from "../../context.js";
import { MEANING } from "../../org/delivery/meaning.js";
import { parseSecretRef, SECRET_REF_FORMS, SECRET_REF_MAX } from "../../db/secret-ref.js";
import { normalizeStoragePolicy, type StoragePolicyPatch } from "../../org/policies/storage-policy.js";
import type { CallLogPolicyPatch } from "../../org/policies/call-log-policy.js"; // #1082 호출 감사로그 보존기간
import {
  normalizeSessionMemoryPolicy, SESSION_MEM_MB_MIN, SESSION_MEM_MB_MAX, type SessionMemoryPolicyPatch
} from "../../sessions/session-memory-policy.js"; // #1059 D
import {
  RECLAIM_TTL_MIN_MIN, RECLAIM_TTL_MIN_MAX, RECLAIM_PRESSURE_PCT_MIN, RECLAIM_PRESSURE_PCT_MAX, RECLAIM_SWAP_PCT_MAX,
  RECLAIM_PRIORITY_MIN, RECLAIM_PRIORITY_MAX, RECLAIM_MAX_REAP_MIN, RECLAIM_MAX_REAP_MAX,
  RECLAIM_RELEASE_MARGIN_MIN, RECLAIM_RELEASE_MARGIN_MAX, type SessionReclaimPolicyPatch
} from "../../sessions/session-reclaim-policy.js"; // #1059 F · #1220 압박 회수
import {
  STALL_MS_MIN, STALL_MS_MAX, KEEP_FAILED_MIN, KEEP_FAILED_MAX, FAILED_TTL_MIN_MIN, FAILED_TTL_MIN_MAX,
  type DelegatePolicyPatch,
} from "../../org/policies/delegate-policy.js"; // #1101 위탁 무출력 stall 상한 · #1675 실패 뒤처리
import type { ContextJobPolicyPatch } from "../../org/policies/context-job-policy.js"; // #4012 T1 맥락관리 잡 실행 신원
import {
  type SessionSharePatch, SESSION_SHARE_SCOPES, SESSION_SHARE_STORES, SESSION_SHARE_VIEW_POLICIES, KNOWN_HARNESSES, RETENTION_MAX_DAYS
} from "../../sessions/session-share.js";
import { kitVersion } from "../../org/delivery/publish.js";
import { DEFAULT_WRITEBACK_NOTICE } from "../../org/delivery/hook-defaults.js";
import {
  getRuntimeConfig, updateRuntimeConfig, hostAllowlistRefusal, sessionMemoryRefusal, HOOK_RELAY_DECISIONS, type HookRelayDecision, type OrgRuntimeConfig,
  type UiNavConfig, type UiAnnouncement, type UiProfile, // #1454 S2~S5 — 매니지드 표면 노브
} from "../../org/store.js";
import { listAutoApproveToolIds } from "../../org/delivery/auto-approve.js";
import {
  type EmbeddingConfigPatch, DEFAULT_EMBEDDING_BATCH_SIZE, DEFAULT_EMBEDDING_TIMEOUT_MS, DEFAULT_EMBEDDING_BACKFILL_MIN_MB,
  EMBEDDING_BATCH_MIN, EMBEDDING_BATCH_MAX, EMBEDDING_TIMEOUT_MIN_MS, EMBEDDING_TIMEOUT_MAX_MS, EMBEDDING_BACKFILL_MIN_MB_MIN,
  EMBEDDING_BACKFILL_MIN_MB_MAX, DEFAULT_EMBEDDING_SEND_DIMENSIONS,
} from "../../v6/embedding-provider.js";
import { encryptSecret, secretsEnabled } from "../../org/credentials/secret-box.js";
import { normalizeDomains, normalizeIssuer, oidcEnvSeed, type OidcSettings, type OidcSettingsPatch, type OidcSettingsPublic } from "../../auth/oidc-config.js";
import { ee } from "../../enterprise/registry.js"; // #1601 — SSO 구현은 EE. 설정 표면은 코어에 남지만 '켜지나'는 EE 유무에 달렸다
import { actorOf, restOnly, restRead, restWork, str } from "./shared.js";
import { isAdmin } from "../principal.js";
import { WORKER_POLICY_MAX, type WorkerPolicyPatch } from "../../apps/worker-policy.js";

// #1520 — 관리탭에 돌려줄 OIDC 설정. 암호문(client_secret_enc)은 빼고 '설정됐나'만 준다.
//  source 가 중요하다: 관리탭에 값을 넣었는데 enabled 를 안 켰거나, 켰는데 env 가 먹고 있는 상황을
//  사람이 화면에서 바로 알아야 "저장했는데 왜 안 되지"가 사라진다.
function publicOidc(s: OidcSettings): OidcSettingsPublic {
  const env = oidcEnvSeed();
  const dbUsable = s.enabled && !!s.issuer && !!s.client_id && !!s.client_secret_enc;
  const source = dbUsable ? "db" : (env ? "env" : "none");
  return {
    enabled: s.enabled, issuer: s.issuer, client_id: s.client_id,
    client_secret_set: !!s.client_secret_enc,
    allowed_domains: s.allowed_domains, label: s.label,
    trust_unverified_email: s.trust_unverified_email,
    idp_logout: s.idp_logout,
    source,
    env_present: !!env,
    // ★ #1601 — 설정은 갖춰졌는데 Enterprise 모듈이 없어 **실제로는 안 켜지는** 상태. source 만으로는
    //  이걸 표현할 수 없다(설정 출처는 db/env 로 멀쩡한데 집행할 코드가 없는 것이므로). 조용히 안 되면
    //  관리자는 issuer·시크릿을 계속 고치며 헤맨다 — 그래서 '설정이 있을 때만' 참으로 둔다.
    enterprise_required: source !== "none" && !ee().sso,
  };
}

/**
 * 기본 실행 멤버로 앉혀도 되는 구성원인가(#4052) — 안 되면 사람에게 보일 이유, 되면 null.
 *  운영 계정(system)·AI 구성원·나간 사람은 사람의 AI 자격이 없다 — 그 이름으로 돌면 아무도 모르게 실패한다.
 */
export function runnerFillRefusal(id: string, m: { state?: string | null; kind?: string | null; display_name?: string | null } | null): string | null {
  if (!m) return `구성원을 찾을 수 없습니다: ${id}. 다른 구성원을 선택해 주세요.`;
  if (m.state !== "active") return `활동 중인 구성원이 아닙니다: ${m.display_name || id}. 활동 중인 구성원을 선택해 주세요.`;
  if (m.kind !== "human") return `사람 구성원이 아닙니다: ${m.display_name || id}. 사람 구성원을 선택해 주세요.`;
  return null;
}

// 서술 형식 patch 의 입력 검사 — MCP 입력 스키마와 REST 핸들러가 **이 한 객체**를 쓴다.
//  REST 는 zod 를 거치지 않아 종전엔 모양(객체/null)만 봤다. 그래서 apply_to:"knowledge" · forbid_terms:"X" 처럼 배열이 아닌 값이
//  200 으로 저장되며 [] 로 접혔다 — 형식을 적용할 표면이 전부 꺼지거나 금지어 목록이 지워진다(2026-10-14 리뷰 F 재현).
//  두 표면이 다른 검사를 들면 한쪽에서만 막히는 값이 생기므로 정의를 하나로 둔다.
const WRITING_FORMAT_PATCH = z.object({
  enabled: z.boolean().optional().describe("켜면 지식·작업기록·프로젝트 저장 응답에 형식 위반 안내(style)가 실리고, reject 로 정한 규칙에 걸린 에이전트 저장은 422 로 거부된다(사람의 웹 편집은 안내만). 증류 업무 산출도 에이전트 저장이라 거부 대상이다. 기본 꺼짐"),
  apply_to: z.array(z.enum(WRITING_SURFACES)).optional().describe("형식을 적용할 표면 — knowledge·activity·project(기본 전부). 전체 교체"),
  register: z.enum(["plain", "polite", "any"]).optional().describe("문체 — plain=평서 '~다'체 · polite='~습니다'체 · any=문체 검사 안 함"),
  limits: z.object({
    title_max_chars: z.number().int().min(WRITING_LIMIT_BOUNDS.title_max_chars[0]).max(WRITING_LIMIT_BOUNDS.title_max_chars[1]).nullable().optional().describe("제목 상한(글자). 기본 60. null=기본값으로"),
    activity_title_max_chars: z.number().int().min(WRITING_LIMIT_BOUNDS.activity_title_max_chars[0]).max(WRITING_LIMIT_BOUNDS.activity_title_max_chars[1]).nullable().optional().describe("작업기록 제목 상한(글자). 기본 80"),
    body_max_chars: z.number().int().min(WRITING_LIMIT_BOUNDS.body_max_chars[0]).max(WRITING_LIMIT_BOUNDS.body_max_chars[1]).nullable().optional().describe("본문 권장 상한(글자). 기본 8000 — 넘으면 나누라고 안내"),
    bold_max: z.number().int().min(WRITING_LIMIT_BOUNDS.bold_max[0]).max(WRITING_LIMIT_BOUNDS.bold_max[1]).nullable().optional().describe("문서당 볼드 개수 상한. 기본 10"),
    symbol_max: z.number().int().min(WRITING_LIMIT_BOUNDS.symbol_max[0]).max(WRITING_LIMIT_BOUNDS.symbol_max[1]).nullable().optional().describe("문서당 강조 기호(🔴⚠✅ 등) 상한. 기본 3"),
  }).optional(),
  forbid_terms: z.array(z.string()).optional().describe("서술에 쓰지 않을 말(대소문자 무시 부분일치) — 전체 교체. 예: 작성 도구 이름·개인 호칭"),
  exempt_knowledge: z.array(z.string()).optional().describe("형식을 적용하지 않는 지식의 이름(name 정확일치) — 전체 교체. 용어집·참조표처럼 길이·구성이 그 문서의 쓰임인 글. 여기 든 지식은 형식 위반 안내·저장 거부·형식 정리 저장(style_fix)에서 빠지고, 읽은 에이전트에게 «형식을 고치거나 나누지 않는다» 가 대신 나간다. 최대 500개"),
  rules: z.record(z.enum(WRITING_RULE_IDS), z.enum(WRITING_RULE_LEVELS)).optional().describe("규칙별 수준 — off(끔)·warn(저장하고 안내)·reject(에이전트 저장 거부). 기존 값과 병합. 규칙 id: " + WRITING_RULE_IDS.join(", ")),
  default_level: z.enum(WRITING_RULE_LEVELS).optional().describe("rules 에 없는 규칙의 수준(off|warn|reject). 기본 warn"),
  guide_md: z.string().optional().describe("작성 AI 에게 보여 줄 문체 가이드(마크다운). 빈 문자열 = 기본 가이드로 복귀"),
});

export const runtimeConfigCapabilities: Capability[] = [
  // ── 발행(검증 + 산출 확인) ──
  // ── 런타임 설정(훅 on/off · work-roots · 너지) ──
  restRead("org_runtime_config", "런타임 설정 조회",
    "관리탭 [세션 주입]의 런타임 설정 — 훅 on/off·writeback 너지문구·기록 인정 툴·자동승인 툴·kit_version(세션 훅이 동적 fetch, scope null). " +
    "admin 에게는 config 에 **전량**이 얹힌다(#1169) — work_roots·안전 화이트리스트(allowed_auth_envs·url_allowlist·allowed_db_hosts·allowed_db_secret_refs)·" +
    "임베딩/저장소/호출로그/세션메모리/세션회수/세션공유 정책. 위 축약 필드는 훅용 fold 판이라 그것만으로는 관리 상태를 볼 수 없다. 수정은 org_runtime_update.",
    [{ method: "GET", paths: ["/api/ui/org/runtime-config"], parse: () => ({}) }],
    async (_input: unknown, user: LivelyUser) => {
      // 훅이 동적으로 필요한 것만(비밀 아님): hooks 토글 + 너지문구. work_roots(디렉토리 경로)는 이 응답(런타임 설정 전량)으로는
      //  비-admin 에게 노출 안 함. 다만 구성원은 이 목록을 원래 받는다 — 설치 번들(.lively/work-roots)과, 조직 기록 범위의 허용 목록으로
      //  me_local_scope_get(자기 컴퓨터의 유효 값 · 조직 줄 표시)에서. 여기서 막는 건 보안 필드와 묶인 «전량» 이다.
      const c = await getRuntimeConfig();
      // write_tools(기록 인정 툴)·auto_approve(자동승인 툴의 완전한 MCP 식별자)도 훅이 동적으로 읽음(B) —
      //  툴 '이름'뿐이라 비밀 아님(work_roots 와 달리 노출 OK). 훅이 매 세션 settings.json permissions.allow 에 reconcile.
      const autoApprove = await listAutoApproveToolIds();
      // kit_version(#858) — 현재 서빙 중인 설치 번들의 지문. session-preload 가 로컬 ~/.lively/kit-version 과
      //  비교해 다르면 백그라운드 재설치를 띄운다(키트 코드·배선 자동 갱신 — 멤버 수동 업데이트 폐지).
      //  이미 매 세션 오는 응답에 얹으므로 왕복이 늘지 않는다. 계산 실패 시 null → 멤버는 아무것도 안 한다(fail-safe).
      const kv = await kitVersion();
      // 너지 '유효값' 서빙(#270): 어드민 오버라이드가 없으면 서버 단일소스 DEFAULT_WRITEBACK_NOTICE 를 fold 해 준다.
      //  → session-preload 가 이 값을 매 세션 ~/.lively/hooks-config.json 에 기록 → 게이트가 라이브로 사용
      //  (설치 .mjs 의 REASON 은 게이트웨이 영영 불가 시의 last-resort 스텁일 뿐). 재설치 없이 너지가 갱신된다.
      //  주의: 이 fold 는 '훅 서빙' 응답에만 적용 — 어드민 편집기는 data.runtimeConfig(원본 override, null=미설정)
      //  + writebackNoticeDefault 를 별도로 받으므로 override↔default 구분이 깨지지 않는다.
      // pull_tools(#906) — '외부 맥락 인입'으로 볼 MCP 툴 이름 prefix. write_tools 와 달리 fold 안 함:
      //  **비면 그대로 꺼짐**이 의도된 상태라 기본값을 씌우면 어드민의 '끄기'를 되살려버린다(DB 기본값이 곧 on).
      // hook_grace_ms(#1008) — run-custom 캐시 유효기간(ms). null=무제한(기본). session-preload 가 hooks-config.json 에 미러 → run-custom 이 읽음.
      // config(#1169) — org_overview 가 admin 에게만 주던 runtimeConfig **전량**을 같은 모양으로 얹는다.
      //  work_roots(디렉토리 경로)가 여기 들어 있으므로 admin 에게만 준다(위 주석의 비노출 규칙 유지).
      const isAdmin = !!(user?.scopes && user.scopes.includes("admin"));
      return {
        hooks: c.hooks, writeback_notice: c.writeback_notice || DEFAULT_WRITEBACK_NOTICE, write_tools: c.write_tools,
        pull_tools: c.pull_tools, auto_approve: autoApprove, kit_version: kv, hook_grace_ms: c.hook_grace_ms,
        // #1520 — oidc_config 는 **암호문을 벗겨** 내보낸다(client_secret_set 만). 관리탭은 '설정됐나'만 알면 되고,
        //  암호문은 마스터키 없이는 쓸모없지만 굳이 브라우저·로그를 거치게 할 이유가 없다.
        config: isAdmin ? { ...c, oidc_config: publicOidc(c.oidc_config) } : null,
        writebackNoticeDefault: DEFAULT_WRITEBACK_NOTICE, meaning: MEANING["runtime"],
      };
    }, true),
  restOnly("org_runtime_update", "런타임 설정 수정",
    "훅 활성/비활성·work-roots·writeback 너지 + 안전 화이트리스트(allowed_auth_envs·url_allowlist·allowed_db_hosts·allowed_db_secret_refs)를 저장한다.",
    [{ method: "POST", paths: ["/api/ui/org/runtime-config"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
      const patch: {
        hooks?: Partial<OrgRuntimeConfig["hooks"]>; writeback_notice?: string | null; work_roots?: string[];
        allowed_auth_envs?: string[]; url_allowlist?: string[]; allowed_db_hosts?: string[];
        allowed_internal_hosts?: string[];
        allowed_db_secret_refs?: string[]; write_tools?: string[]; pull_tools?: string[];
        oidc_config?: OidcSettingsPatch;
        embedding_config?: EmbeddingConfigPatch;
        storage_policy?: StoragePolicyPatch;
        call_log_policy?: CallLogPolicyPatch;
        session_memory_policy?: SessionMemoryPolicyPatch;
        session_reclaim_policy?: SessionReclaimPolicyPatch;
        delegate_policy?: DelegatePolicyPatch;
        context_job_policy?: ContextJobPolicyPatch;
        writing_format?: WritingFormatPatch | null;
        worker_policy?: WorkerPolicyPatch;
        hook_relay_decisions?: HookRelayDecision[];
        session_share?: SessionSharePatch;
        hook_grace_ms?: number | null;
        inject_ontology_guide?: boolean;
        ui_nav?: UiNavConfig;
        announcement?: UiAnnouncement | null;
        ui_profile?: UiProfile;
        usage_url?: string | null;
        ui_mode?: "v2" | "classic"; // #1719
        workspace_kind?: "personal" | "team"; // #1750
        workspace_hub_url?: string | null;    // #1750
        ontology_loops?: { l2_autoresolve?: boolean; l3_derive?: boolean };
      } = {};
      // 저장소 정책(#813) — 로그 상한·디스크 임계치. 잡값·뒤집힌 임계치(경고≥위험)는 normalize 가 잡는다.
      //  고객 박스는 .env 를 못 고치므로 **여기(관리탭)가 유일한 조절 창구**다.
      if (input.storage_policy !== undefined) {
        const raw = input.storage_policy;
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "storage_policy 는 객체여야 합니다");
        const s = raw as Record<string, unknown>;
        const num = (v: unknown, field: string, min: number, max: number): number => {
          const n = Number(v);
          if (!Number.isFinite(n) || n < min || n > max) throw new HttpError(400, `storage_policy.${field} 는 ${min}~${max} 정수여야 합니다`);
          return Math.floor(n);
        };
        const patchIn: StoragePolicyPatch = {};
        if (s.log_max_mb !== undefined) patchIn.log_max_mb = num(s.log_max_mb, "log_max_mb", 0, 10_000);
        if (s.log_keep !== undefined) patchIn.log_keep = num(s.log_keep, "log_keep", 0, 50);
        if (s.disk_warn_pct !== undefined) patchIn.disk_warn_pct = num(s.disk_warn_pct, "disk_warn_pct", 1, 99);
        if (s.disk_critical_pct !== undefined) patchIn.disk_critical_pct = num(s.disk_critical_pct, "disk_critical_pct", 0, 100); // #5564 0=비율 안 봄
        if (s.disk_critical_free_gb !== undefined) {
          // #4780 0=끔 · #5564 소수 둘째 자리까지(0.5 = 512MB) — 다른 칸과 달리 내림하지 않는다.
          const n = Number(s.disk_critical_free_gb);
          if (!Number.isFinite(n) || n < 0 || n > 10_000) throw new HttpError(400, "storage_policy.disk_critical_free_gb 는 0~10000 숫자여야 합니다");
          patchIn.disk_critical_free_gb = Math.round(n * 100) / 100;
        }
        if (s.mem_warn_pct !== undefined) patchIn.mem_warn_pct = num(s.mem_warn_pct, "mem_warn_pct", 0, 99);       // #1059 0=끔
        if (s.mem_critical_pct !== undefined) patchIn.mem_critical_pct = num(s.mem_critical_pct, "mem_critical_pct", 0, 100); // #1059 0=끔
        if (s.pty_warn_pct !== undefined) patchIn.pty_warn_pct = num(s.pty_warn_pct, "pty_warn_pct", 0, 99);                 // #687 후속 0=끔
        if (s.pty_critical_pct !== undefined) patchIn.pty_critical_pct = num(s.pty_critical_pct, "pty_critical_pct", 0, 100); // #687 후속 0=끔
        if (s.shared_cache_enabled !== undefined) patchIn.shared_cache_enabled = Boolean(s.shared_cache_enabled);
        if (s.shared_cache_relocate_home !== undefined) patchIn.shared_cache_relocate_home = Boolean(s.shared_cache_relocate_home);
        if (s.derived_evict_enabled !== undefined) patchIn.derived_evict_enabled = Boolean(s.derived_evict_enabled);                       // #5368
        if (s.derived_evict_idle_days !== undefined) patchIn.derived_evict_idle_days = num(s.derived_evict_idle_days, "derived_evict_idle_days", 0, 365); // #5368
        if (s.session_max_file_gb !== undefined) patchIn.session_max_file_gb = num(s.session_max_file_gb, "session_max_file_gb", 0, 100_000);
        if (s.session_disk_freeze_enabled !== undefined) patchIn.session_disk_freeze_enabled = Boolean(s.session_disk_freeze_enabled);
        // 경고 ≥ 위험은 사용자가 의도한 설정일 리 없다 — 조용히 고치지 말고 왜 안 되는지 알려준다.
        const stored = (await getRuntimeConfig()).storage_policy;
        // 비율도 남은 공간도 0 이면 막는 기준이 없다 — normalize 가 바닥을 기본값으로 되돌리기 전에 여기서 알린다.
        if ((patchIn.disk_critical_pct ?? stored.disk_critical_pct) === 0 && (patchIn.disk_critical_free_gb ?? stored.disk_critical_free_gb) === 0) {
          throw new HttpError(400, "저장 공간의 위험 기준과 [저장 공간이 이만큼 남으면 막지 않기]를 둘 다 0으로 둘 수 없습니다. 둘 다 0이면 저장 공간이 부족해도 새 세션을 막지 않습니다.");
        }
        const merged = normalizeStoragePolicy({ ...stored, ...patchIn });
        if (patchIn.disk_warn_pct !== undefined && merged.disk_critical_pct > 0 && patchIn.disk_warn_pct >= merged.disk_critical_pct) {
          throw new HttpError(400, `경고 임계치(${patchIn.disk_warn_pct}%)는 위험 임계치(${merged.disk_critical_pct}%)보다 낮아야 합니다`);
        }
        patch.storage_policy = patchIn;
      }
      // 호출 감사로그 보관 정책(#1082) — mcp_call_log 보존일수. 0=무기한(구동작). 고객 박스는 .env 를 못 고치므로
      //  여기(관리탭)가 유일한 조절 창구다(storage_policy 와 동일 교리).
      if (input.call_log_policy !== undefined) {
        const raw = input.call_log_policy;
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "call_log_policy 는 객체여야 합니다");
        const s = raw as Record<string, unknown>;
        const patchIn: CallLogPolicyPatch = {};
        if (s.retention_days !== undefined) {
          const n = Number(s.retention_days);
          if (!Number.isFinite(n) || n < 0 || n > 3650) throw new HttpError(400, "call_log_policy.retention_days 는 0~3650 정수여야 합니다(0=무기한 보관)");
          patchIn.retention_days = Math.floor(n);
        }
        patch.call_log_policy = patchIn;
      }
      // per-session cgroup 메모리 정책(#1059 D) — 세션당 MemoryHigh/Max(MB). 0=무제한. 잡값·범위는 아래 + normalize 가 잡는다.
      //  고객 박스는 .env 를 못 고치므로 여기(관리탭)가 유일한 조절 창구(storage_policy 와 동일 교리).
      // 앱 worker 조직 예산(#1780 Stage B) — 각 값 0 = 무제한/감시 끔. 상한 자체는 store 의 normalize 가 접지만,
      //  **여기서 형태를 먼저 거른다**: 객체가 아니거나 숫자가 아닌 값이 오면 조용히 기본값으로 접히는 대신 400 으로 알린다
      //  (관리자가 오타를 쳤을 때 "저장됐는데 안 먹는다"가 가장 나쁜 결과다).
      if (input.worker_policy !== undefined) {
        const raw = input.worker_policy;
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "worker_policy 는 객체여야 합니다");
        const w = raw as Record<string, unknown>;
        const num = (v: unknown, field: string, max: number): number => {
          const n = Number(v);
          if (!Number.isFinite(n) || n < 0 || n > max) throw new HttpError(400, `worker_policy.${field} 는 0~${max} 정수여야 합니다 (0=무제한)`);
          return Math.floor(n);
        };
        const patchIn: WorkerPolicyPatch = {};
        if (w.max_concurrent !== undefined) patchIn.max_concurrent = num(w.max_concurrent, "max_concurrent", WORKER_POLICY_MAX.max_concurrent);
        if (w.max_per_member !== undefined) patchIn.max_per_member = num(w.max_per_member, "max_per_member", WORKER_POLICY_MAX.max_per_member);
        if (w.max_memory_mb !== undefined) patchIn.max_memory_mb = num(w.max_memory_mb, "max_memory_mb", WORKER_POLICY_MAX.max_memory_mb);
        if (w.cpu_percent_max !== undefined) patchIn.cpu_percent_max = num(w.cpu_percent_max, "cpu_percent_max", WORKER_POLICY_MAX.cpu_percent_max);
        if (w.max_wall_sec !== undefined) patchIn.max_wall_sec = num(w.max_wall_sec, "max_wall_sec", WORKER_POLICY_MAX.max_wall_sec);
        patch.worker_policy = patchIn;
      }

      if (input.session_memory_policy !== undefined) {
        const raw = input.session_memory_policy;
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "session_memory_policy 는 객체여야 합니다");
        const s = raw as Record<string, unknown>;
        const mb = (v: unknown, field: string): number => {
          const n = Number(v);
          if (!Number.isFinite(n) || n < SESSION_MEM_MB_MIN || n > SESSION_MEM_MB_MAX) throw new HttpError(400, `session_memory_policy.${field} 는 ${SESSION_MEM_MB_MIN}~${SESSION_MEM_MB_MAX} 정수(MB)여야 합니다 (0=무제한)`);
          return Math.floor(n);
        };
        const patchIn: SessionMemoryPolicyPatch = {};
        if (s.per_session_high_mb !== undefined) patchIn.per_session_high_mb = mb(s.per_session_high_mb, "per_session_high_mb");
        if (s.per_session_max_mb !== undefined) patchIn.per_session_max_mb = mb(s.per_session_max_mb, "per_session_max_mb");
        // #2120 — 스케줄링 예약치. 캡과 별개 축이라 여기서 함께 받는다(0=미설정 → 심사가 캡을 그대로 쓴다).
        if (s.per_session_request_mb !== undefined) patchIn.per_session_request_mb = mb(s.per_session_request_mb, "per_session_request_mb");
        // high>max 는 무의미(하드 kill 전에 소프트 스로틀이 안 걸림) — 사용자 의도일 리 없으니 조용히 고치지 말고 알려준다.
        //  ⚠ 검사는 **단방향**(제출한 high 가 결과 max 를 넘을 때만 400): 반대로 max 만 기존 high 아래로 낮추면
        //   normalize 가 high 를 max 로 조용히 끌어내린다(안전 방향 — 하드캡을 낮추면 소프트캡도 같이 내려가는 게 자연스럽다).
        //   storage_policy 의 warn≥critical 단방향 검사와 동일한 관례(#813).
        const merged = normalizeSessionMemoryPolicy({ ...(await getRuntimeConfig()).session_memory_policy, ...patchIn });
        if (patchIn.per_session_high_mb !== undefined && patchIn.per_session_high_mb > 0 && merged.per_session_max_mb > 0 && patchIn.per_session_high_mb > merged.per_session_max_mb) {
          throw new HttpError(400, `MemoryHigh(${patchIn.per_session_high_mb}MB)는 MemoryMax(${merged.per_session_max_mb}MB) 이하여야 합니다`);
        }
        // 예약이 캡보다 크면 '자리는 크게 잡고 실제로는 그만큼 못 쓰는' 모순이다 — high>max 와 같은 관례로 단방향 400.
        if (patchIn.per_session_request_mb !== undefined && patchIn.per_session_request_mb > 0 && merged.per_session_max_mb > 0 && patchIn.per_session_request_mb > merged.per_session_max_mb) {
          throw new HttpError(400, `예약치(${patchIn.per_session_request_mb}MB)는 MemoryMax(${merged.per_session_max_mb}MB) 이하여야 합니다`);
        }
        patch.session_memory_policy = patchIn;
      }
      // idle 세션 자동 회수 정책(#1059 F) — idle TTL(분). 0=끔(무회귀). 고객 박스는 .env 를 못 고치므로 여기가 유일한 조절 창구.
      if (input.session_reclaim_policy !== undefined) {
        const raw = input.session_reclaim_policy;
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "session_reclaim_policy 는 객체여야 합니다");
        const s = raw as Record<string, unknown>;
        const patchIn: SessionReclaimPolicyPatch = {};
        if (s.idle_ttl_minutes !== undefined) {
          const n = Number(s.idle_ttl_minutes);
          if (!Number.isFinite(n) || n < RECLAIM_TTL_MIN_MIN || n > RECLAIM_TTL_MIN_MAX) throw new HttpError(400, `session_reclaim_policy.idle_ttl_minutes 는 ${RECLAIM_TTL_MIN_MIN}~${RECLAIM_TTL_MIN_MAX} 정수(분)여야 합니다 (0=회수 끔)`);
          patchIn.idle_ttl_minutes = Math.floor(n);
        }
        // #1220 압박 회수 — 사용률 임계(%)와 그때 쓰는 완화 idle 기준(분). 임계 0=끔(무회귀).
        if (s.pressure_used_pct !== undefined) {
          const n = Number(s.pressure_used_pct);
          if (!Number.isFinite(n) || n < RECLAIM_PRESSURE_PCT_MIN || n > RECLAIM_PRESSURE_PCT_MAX) throw new HttpError(400, `session_reclaim_policy.pressure_used_pct 는 ${RECLAIM_PRESSURE_PCT_MIN}~${RECLAIM_PRESSURE_PCT_MAX} 정수(%)여야 합니다 (0=압박 회수 끔)`);
          patchIn.pressure_used_pct = Math.floor(n);
        }
        if (s.pressure_idle_minutes !== undefined) {
          const n = Number(s.pressure_idle_minutes);
          if (!Number.isFinite(n) || n < RECLAIM_TTL_MIN_MIN || n > RECLAIM_TTL_MIN_MAX) throw new HttpError(400, `session_reclaim_policy.pressure_idle_minutes 는 ${RECLAIM_TTL_MIN_MIN}~${RECLAIM_TTL_MIN_MAX} 정수(분)여야 합니다`);
          patchIn.pressure_idle_minutes = Math.floor(n);
        }
        // #1675 ⑤ 스왑 축 — 물리 축과 상한 근거가 다르다(earlyoom 은 -s 100 으로 스왑을 안 본다) → 99 까지.
        //  ⚠ 이 블록에 필드를 빠뜨리면 **관리탭이 200 을 받고도 값이 조용히 사라진다**(아래 zod 가 미선언 키를 strip).
        //   #1675 최초 구현이 정확히 그 상태였다 — 저장 버튼이 무효인 채로 리뷰까지 왔다.
        if (s.pressure_swap_pct !== undefined) {
          const n = Number(s.pressure_swap_pct);
          if (!Number.isFinite(n) || n < RECLAIM_PRESSURE_PCT_MIN || n > RECLAIM_SWAP_PCT_MAX) throw new HttpError(400, `session_reclaim_policy.pressure_swap_pct 는 ${RECLAIM_PRESSURE_PCT_MIN}~${RECLAIM_SWAP_PCT_MAX} 정수(%)여야 합니다 (0=스왑 압박 회수 끔)`);
          patchIn.pressure_swap_pct = Math.floor(n);
        }
        // #2148 attach 전용 TTL — attached>0 이어도 이 시간 넘게 입출력이 없으면 회수한다(0=끔, 종전 동작).
        //  ⚠ 위 스왑 축 주석과 같은 함정: 여기와 아래 zod 둘 다에 있어야 값이 살아남는다.
        if (s.attach_idle_minutes !== undefined) {
          const n = Number(s.attach_idle_minutes);
          if (!Number.isFinite(n) || n < RECLAIM_TTL_MIN_MIN || n > RECLAIM_TTL_MIN_MAX) throw new HttpError(400, `session_reclaim_policy.attach_idle_minutes 는 ${RECLAIM_TTL_MIN_MIN}~${RECLAIM_TTL_MIN_MAX} 정수(분)여야 합니다 (0=attach 를 무기한 존중)`);
          patchIn.attach_idle_minutes = Math.floor(n);
        }
        // #3894 작업 중·승인 대기 보호의 상한 — 스스로 증명 못 하는 ③(승인 대기·셸 추정 작업)을 사람이 이 시간 넘게
        //  안 봤으면 존중하지 않는다(0=끔, 종전 동작). ⚠ 위 attach 와 같은 함정: 여기와 아래 zod 둘 다에 있어야 값이 산다.
        if (s.busy_idle_minutes !== undefined) {
          const n = Number(s.busy_idle_minutes);
          if (!Number.isFinite(n) || n < RECLAIM_TTL_MIN_MIN || n > RECLAIM_TTL_MIN_MAX) throw new HttpError(400, `session_reclaim_policy.busy_idle_minutes 는 ${RECLAIM_TTL_MIN_MIN}~${RECLAIM_TTL_MIN_MAX} 정수(분)여야 합니다 (0=작업 중·승인 대기를 무기한 존중)`);
          patchIn.busy_idle_minutes = Math.floor(n);
        }
        // #2509 전역 압박 회수 — 순번·상한·여유. 압박 축은 박스 전역이라 «누구부터 걷나»가 새로 생긴 질문이고,
        //  그 답을 코드에 박지 않고 여기로 뺐다(운영 대시보드에서 워크스페이스마다 조절).
        //  ⚠ 위 두 축과 같은 함정: 이 블록과 아래 zod **둘 다**에 있어야 값이 살아남는다.
        if (s.pressure_priority !== undefined) {
          const n = Number(s.pressure_priority);
          if (!Number.isFinite(n) || n < RECLAIM_PRIORITY_MIN || n > RECLAIM_PRIORITY_MAX) throw new HttpError(400, `session_reclaim_policy.pressure_priority 는 ${RECLAIM_PRIORITY_MIN}~${RECLAIM_PRIORITY_MAX} 정수여야 합니다 (낮을수록 먼저 걷힘 · 기본 100)`);
          patchIn.pressure_priority = Math.floor(n);
        }
        if (s.pressure_max_reap !== undefined) {
          const n = Number(s.pressure_max_reap);
          if (!Number.isFinite(n) || n < RECLAIM_MAX_REAP_MIN || n > RECLAIM_MAX_REAP_MAX) throw new HttpError(400, `session_reclaim_policy.pressure_max_reap 는 ${RECLAIM_MAX_REAP_MIN}~${RECLAIM_MAX_REAP_MAX} 정수여야 합니다 (0=무제한)`);
          patchIn.pressure_max_reap = Math.floor(n);
        }
        if (s.pressure_release_margin_pct !== undefined) {
          const n = Number(s.pressure_release_margin_pct);
          if (!Number.isFinite(n) || n < RECLAIM_RELEASE_MARGIN_MIN || n > RECLAIM_RELEASE_MARGIN_MAX) throw new HttpError(400, `session_reclaim_policy.pressure_release_margin_pct 는 ${RECLAIM_RELEASE_MARGIN_MIN}~${RECLAIM_RELEASE_MARGIN_MAX} 정수(%p)여야 합니다 (0=임계 바로 밑에서 정지)`);
          patchIn.pressure_release_margin_pct = Math.floor(n);
        }
        //  #4694 — 같은 id 복원(매니지드 전용 스위치). ⚠ 위 축들과 같은 함정: 여기와 아래 zod **둘 다**에 있어야 값이 산다.
        if (s.restore_same_id !== undefined) patchIn.restore_same_id = Boolean(s.restore_same_id);
        //  #4695 T5 — 하네스 종료 규칙의 N(완료 뒤)·M(질의 뒤) 분. ⚠ 위 축들과 같은 함정: 여기와 아래 zod **둘 다**에 있어야 값이 산다.
        if (s.stop_done_minutes !== undefined) {
          const n = Number(s.stop_done_minutes);
          if (!Number.isFinite(n) || n < RECLAIM_TTL_MIN_MIN || n > RECLAIM_TTL_MIN_MAX) throw new HttpError(400, `session_reclaim_policy.stop_done_minutes 는 ${RECLAIM_TTL_MIN_MIN}~${RECLAIM_TTL_MIN_MAX} 정수(분)여야 합니다 (0=완료 세션을 끄지 않음)`);
          patchIn.stop_done_minutes = Math.floor(n);
        }
        if (s.stop_asking_minutes !== undefined) {
          const n = Number(s.stop_asking_minutes);
          if (!Number.isFinite(n) || n < RECLAIM_TTL_MIN_MIN || n > RECLAIM_TTL_MIN_MAX) throw new HttpError(400, `session_reclaim_policy.stop_asking_minutes 는 ${RECLAIM_TTL_MIN_MIN}~${RECLAIM_TTL_MIN_MAX} 정수(분)여야 합니다 (0=질의 중인 세션을 끄지 않음)`);
          patchIn.stop_asking_minutes = Math.floor(n);
        }
        if (s.stop_stale_minutes !== undefined) {
          const n = Number(s.stop_stale_minutes);
          if (!Number.isFinite(n) || n < RECLAIM_TTL_MIN_MIN || n > RECLAIM_TTL_MIN_MAX) throw new HttpError(400, `session_reclaim_policy.stop_stale_minutes 는 ${RECLAIM_TTL_MIN_MIN}~${RECLAIM_TTL_MIN_MAX} 정수(분)여야 합니다 (0=오래 남은 백그라운드 세션을 다시 보지 않음)`);
          patchIn.stop_stale_minutes = Math.floor(n);
        }
        //  #5043 — 원격 PC(멤버 노드) 규칙의 워크스페이스 기본값. 컴퓨터별 값은 /api/ui/nodes/:id/stop-rule 이 따로 받는다.
        //   ⚠ 위 축들과 같은 함정: 여기와 아래 zod **둘 다**에 있어야 값이 산다.
        if (s.node_stop_enabled !== undefined) patchIn.node_stop_enabled = Boolean(s.node_stop_enabled);
        if (s.node_stop_done_minutes !== undefined) {
          const n = Number(s.node_stop_done_minutes);
          if (!Number.isFinite(n) || n < RECLAIM_TTL_MIN_MIN || n > RECLAIM_TTL_MIN_MAX) throw new HttpError(400, `session_reclaim_policy.node_stop_done_minutes 는 ${RECLAIM_TTL_MIN_MIN}~${RECLAIM_TTL_MIN_MAX} 정수(분)여야 합니다 (0=완료 세션을 끄지 않음)`);
          patchIn.node_stop_done_minutes = Math.floor(n);
        }
        if (s.node_stop_asking_minutes !== undefined) {
          const n = Number(s.node_stop_asking_minutes);
          if (!Number.isFinite(n) || n < RECLAIM_TTL_MIN_MIN || n > RECLAIM_TTL_MIN_MAX) throw new HttpError(400, `session_reclaim_policy.node_stop_asking_minutes 는 ${RECLAIM_TTL_MIN_MIN}~${RECLAIM_TTL_MIN_MAX} 정수(분)여야 합니다 (0=질의 중인 세션을 끄지 않음)`);
          patchIn.node_stop_asking_minutes = Math.floor(n);
        }
        if (s.node_stop_unknown_minutes !== undefined) {
          const n = Number(s.node_stop_unknown_minutes);
          if (!Number.isFinite(n) || n < RECLAIM_TTL_MIN_MIN || n > RECLAIM_TTL_MIN_MAX) throw new HttpError(400, `session_reclaim_policy.node_stop_unknown_minutes 는 ${RECLAIM_TTL_MIN_MIN}~${RECLAIM_TTL_MIN_MAX} 정수(분)여야 합니다 (0=상태를 모르는 세션을 끄지 않음)`);
          patchIn.node_stop_unknown_minutes = Math.floor(n);
        }
        if (s.node_stop_stale_minutes !== undefined) {
          const n = Number(s.node_stop_stale_minutes);
          if (!Number.isFinite(n) || n < RECLAIM_TTL_MIN_MIN || n > RECLAIM_TTL_MIN_MAX) throw new HttpError(400, `session_reclaim_policy.node_stop_stale_minutes 는 ${RECLAIM_TTL_MIN_MIN}~${RECLAIM_TTL_MIN_MAX} 정수(분)여야 합니다 (0=상태를 모르는 세션을 끄지 않음)`);
          patchIn.node_stop_stale_minutes = Math.floor(n);
        }
        patch.session_reclaim_policy = patchIn;
      }
      // 위탁 태스크 정책(#1101) — 무출력 stall 상한(ms). 0=가드 끔. 고객 박스는 .env 를 못 고치므로 여기가 유일한 조절 창구.
      //  ⚠ 0 초과인데 1분 미만인 값은 store 의 normalize 가 1분으로 올린다(너무 짧으면 멀쩡한 작업을 죽인다 — STALL_MS_FLOOR).
      if (input.delegate_policy !== undefined) {
        const raw = input.delegate_policy;
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "delegate_policy 는 객체여야 합니다");
        const s = raw as Record<string, unknown>;
        const patchIn: DelegatePolicyPatch = {};
        if (s.stall_ms !== undefined) {
          const n = Number(s.stall_ms);
          if (!Number.isFinite(n) || n < STALL_MS_MIN || n > STALL_MS_MAX) throw new HttpError(400, `delegate_policy.stall_ms 는 ${STALL_MS_MIN}~${STALL_MS_MAX} 정수(ms)여야 합니다 (0=가드 끔)`);
          patchIn.stall_ms = Math.floor(n);
        }
        // #1675 ①③ 실패 뒤처리 — 보존 상한·TTL·자격 실패 시 크론 자동 정지.
        if (s.keep_failed_sessions !== undefined) {
          const n = Number(s.keep_failed_sessions);
          if (!Number.isFinite(n) || n < KEEP_FAILED_MIN || n > KEEP_FAILED_MAX) throw new HttpError(400, `delegate_policy.keep_failed_sessions 는 ${KEEP_FAILED_MIN}~${KEEP_FAILED_MAX} 정수(건)여야 합니다 (0=즉시 전량 회수)`);
          patchIn.keep_failed_sessions = Math.floor(n);
        }
        if (s.failed_session_ttl_min !== undefined) {
          const n = Number(s.failed_session_ttl_min);
          if (!Number.isFinite(n) || n < FAILED_TTL_MIN_MIN || n > FAILED_TTL_MIN_MAX) throw new HttpError(400, `delegate_policy.failed_session_ttl_min 는 ${FAILED_TTL_MIN_MIN}~${FAILED_TTL_MIN_MAX} 정수(분)여야 합니다 (0=무제한)`);
          patchIn.failed_session_ttl_min = Math.floor(n);
        }
        if (s.auth_fail_stop_cron !== undefined) patchIn.auth_fail_stop_cron = Boolean(s.auth_fail_stop_cron);
        if (s.agent_runs !== undefined) patchIn.agent_runs = Boolean(s.agent_runs);   // #6830
        patch.delegate_policy = patchIn;
      }
      // 맥락관리 잡 실행 신원(#4012 T1 · #3994 D1) — 증류·분류·관리를 **누구 자격으로** 돌리나.
      //  ⚠ null 을 받는다: «지웠다»(실행 멤버 해제)는 유효한 상태이고, 그걸 «안 건드렸다» 와 가르지 않으면
      //   env 시드가 되살아나 사람이 끈 것이 안 꺼진다(store 의 normalize 가 그 구분을 지킨다).
      //  존재 확인은 여기서 하지 않는다 — 멤버가 나중에 합류·개명할 수 있고, 자격 부재는 접수 단계가 말한다(T2).
      if (input.context_job_policy !== undefined) {
        const raw = input.context_job_policy;
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "context_job_policy 는 객체여야 합니다");
        const s = raw as Record<string, unknown>;
        const patchIn: ContextJobPolicyPatch = {};
        if (s.runner_member !== undefined) {
          if (s.runner_member !== null && typeof s.runner_member !== "string") {
            throw new HttpError(400, "context_job_policy.runner_member 는 멤버 id 문자열이거나 null(해제)이어야 합니다");
          }
          patchIn.runner_member = s.runner_member as string | null;
        }
        patch.context_job_policy = patchIn;
      }
      // 서술 형식 — null 은 «제품 기본값으로 되돌림». MCP 입력 스키마와 같은 검사(WRITING_FORMAT_PATCH)를 거친다.
      //  칸 하나라도 틀리면 저장하지 않고 400 — 틀린 칸을 store 의 병합이 [] 로 접거나 버리게 두면 조직의 형식이 말없이 바뀐다.
      if (input.writing_format !== undefined) {
        const r = WRITING_FORMAT_PATCH.nullable().safeParse(input.writing_format);
        if (!r.success) {
          throw new HttpError(400, "writing_format 이 올바르지 않습니다(객체 또는 null) — " + r.error.issues.slice(0, 5)
            .map((i) => `${["writing_format", ...i.path].join(".")}: ${i.message}`).join(" · "));
        }
        patch.writing_format = r.data as WritingFormatPatch | null;
      }
      if (input.hooks !== undefined) {
        const h = input.hooks;
        if (typeof h !== "object" || h === null || Array.isArray(h)) throw new HttpError(400, "hooks 는 객체여야 합니다");
        const next: Partial<OrgRuntimeConfig["hooks"]> = {};
        const nextFlags = next as Record<string, unknown>;
        for (const k of ["session_preload", "work_flag", "stop_writeback_gate", "self_update", "concurrent"]) {
          if (k in (h as Record<string, unknown>)) nextFlags[k] = Boolean((h as Record<string, unknown>)[k]);
        }
        patch.hooks = next;
        // #5034 — 실행 방식은 boolean 이 아니라 두 값 중 하나다. 모르는 값을 조용히 기본으로 접지 않고 거부한다(되돌리기 스위치라
        //  «process 로 바꿨다» 고 믿었는데 오타로 안 바뀌어 있으면 그게 사고다).
        if ("runtime" in (h as Record<string, unknown>)) {
          const v = (h as Record<string, unknown>).runtime;
          if (v !== "worker" && v !== "process") throw new HttpError(400, `hooks.runtime 은 "worker" 또는 "process" 여야 합니다`);
          next.runtime = v;
        }
      }
      // (#1245) 온톨로지 가이드(제품 소유 섹션) 주입 토글 — 본문은 코드 단일 출처(편집 불가), org 는 이것만 정한다.
      if (input.inject_ontology_guide !== undefined) patch.inject_ontology_guide = Boolean(input.inject_ontology_guide);
      // ── 매니지드 표면 노브(#1454 S2~S5) — 전부 기본값이 '기존 동작 불변'(ui_nav {} = 전탭 노출 ·
      //  announcement/usage_url null = 미표시 · ui_profile 'full' = 현행). 셀프호스트는 안 건드리면 무변화.
      // ui_nav(S2): {tabs:{<탭>:false}} 로 **명시적 false 인 탭만** 숨긴다(프론트 web/lib/state.ts navOn 이 해석).
      if (input.ui_nav !== undefined) {
        const raw = input.ui_nav;
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "ui_nav 는 객체여야 합니다");
        const src = raw as Record<string, unknown>;
        for (const k of Object.keys(src)) if (k !== "tabs") throw new HttpError(400, `ui_nav 키 '${k}' 는 지원되지 않습니다(tabs 만)`);
        const out: UiNavConfig = {};
        if (src.tabs !== undefined) {
          if (src.tabs === null || typeof src.tabs !== "object" || Array.isArray(src.tabs)) throw new HttpError(400, "ui_nav.tabs 는 객체여야 합니다");
          const tabsRaw = src.tabs as Record<string, unknown>;
          const keys = Object.keys(tabsRaw);
          if (keys.length > 32) throw new HttpError(400, "ui_nav.tabs 가 너무 많습니다(32개 이하)");
          const tabs: Record<string, boolean> = {};
          for (const k of keys) {
            // 탭 이름은 index.html data-tab 슬러그(dashboard·terminal·projects2·knowledge·context·system…) — 형식만 강제.
            if (!/^[a-z][a-z0-9_-]{0,32}$/.test(k)) throw new HttpError(400, `ui_nav.tabs 키 '${k}' 는 탭 이름 형식이어야 합니다(소문자/숫자/_/-)`);
            tabs[k] = Boolean(tabsRaw[k]);
          }
          out.tabs = tabs;
        }
        patch.ui_nav = out;
      }
      // announcement(S3): null = 배너 내리기. 렌더는 textContent 전용(XSS 불가)이지만 href 는 스킴을 여기서도 제한
      //  (javascript: 류 차단 — 저장 경계에서 막아야 다른 소비 표면이 생겨도 안전).
      if (input.announcement !== undefined) {
        if (input.announcement === null) patch.announcement = null;
        else {
          const raw = input.announcement;
          if (typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "announcement 는 객체 또는 null 이어야 합니다");
          const a = raw as Record<string, unknown>;
          const text = str(a.text, "announcement.text", 500).trim();
          if (!text) throw new HttpError(400, "announcement.text 는 비울 수 없습니다 — 배너를 내리려면 announcement 에 null 을 보내세요");
          let href: string | null = null;
          if (a.href !== undefined && a.href !== null && a.href !== "") {
            href = str(a.href, "announcement.href", 500).trim();
            if (!/^(https?:\/\/|\/|#)/.test(href)) throw new HttpError(400, "announcement.href 는 http(s):// 또는 상대경로(/·#)여야 합니다");
          }
          const tone = (a.tone === undefined || a.tone === null || a.tone === "") ? "info" : String(a.tone);
          if (tone !== "info" && tone !== "warn") throw new HttpError(400, "announcement.tone 은 info|warn 만 허용됩니다");
          patch.announcement = { text, href, tone };
        }
      }
      // ui_profile(S4): 관리탭 프로파일 — 'personal' 이면 조직 운영 섹션을 숨긴다(web/admin-shell.ts sectionHidden).
      if (input.ui_profile !== undefined) {
        const p = String(input.ui_profile);
        if (p !== "full" && p !== "personal") throw new HttpError(400, "ui_profile 은 full|personal 만 허용됩니다");
        patch.ui_profile = p;
      }
      // ui_mode(#1719): 기본 화면 셸 — 'v2'(새 1탭 셸, 제품 기본) | 'classic'(종전 탭 셸, **명시적으로 고를 때만**). 관리탭 [화면] 이 쓴다.
      if (input.ui_mode !== undefined) {
        const m = String(input.ui_mode);
        if (m !== "v2" && m !== "classic") throw new HttpError(400, "ui_mode 는 v2|classic 만 허용됩니다");
        patch.ui_mode = m;
      }
      // workspace_kind(#1750): 이 워크스페이스의 종류 — 'team'(기본, 기존 셀프호스트) | 'personal'(개인). 매니지드는 CP 가 push, 셀프호스트는 관리탭.
      if (input.workspace_kind !== undefined) {
        const k = String(input.workspace_kind);
        if (k !== "personal" && k !== "team") throw new HttpError(400, "workspace_kind 는 personal|team 만 허용됩니다");
        patch.workspace_kind = k;
      }
      // workspace_hub_url(#1750): 계정의 워크스페이스 목록·만들기 허브 링크(매니지드 app.lvly.io/home). null/'' = 링크 내리기. usage_url 과 같은 스킴 제한.
      if (input.workspace_hub_url !== undefined) {
        if (input.workspace_hub_url === null || input.workspace_hub_url === "") patch.workspace_hub_url = null;
        else {
          const u = String(input.workspace_hub_url).trim();
          if (!/^https?:\/\//i.test(u) || u.length > 2048) throw new HttpError(400, "workspace_hub_url 은 http(s) 절대 URL 이어야 합니다");
          patch.workspace_hub_url = u;
        }
      }
      // usage_url(S5): 상단바 '사용량' 칩 링크. null/'' = 칩 내리기. href 와 같은 스킴 제한.
      if (input.usage_url !== undefined) {
        if (input.usage_url === null || input.usage_url === "") patch.usage_url = null;
        else {
          const u = str(input.usage_url, "usage_url", 500).trim();
          if (!/^(https?:\/\/|\/|#)/.test(u)) throw new HttpError(400, "usage_url 은 http(s):// 또는 상대경로(/·#)여야 합니다");
          patch.usage_url = u;
        }
      }
      if (input.writeback_notice !== undefined) {
        patch.writeback_notice = (input.writeback_notice === null || input.writeback_notice === "")
          ? null : str(input.writeback_notice, "writeback_notice", 2000);
      }
      if (input.work_roots !== undefined) {
        if (!Array.isArray(input.work_roots)) throw new HttpError(400, "work_roots 는 배열이어야 합니다");
        patch.work_roots = input.work_roots.map((r) => str(r, "work_roots[]", 500).trim()).filter(Boolean);
      }
      if (input.allowed_auth_envs !== undefined) {
        if (!Array.isArray(input.allowed_auth_envs)) throw new HttpError(400, "allowed_auth_envs 는 배열이어야 합니다");
        patch.allowed_auth_envs = input.allowed_auth_envs.map((e) => str(e, "allowed_auth_envs[]", 100).trim()).filter(Boolean);
        for (const e of patch.allowed_auth_envs) {
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(e)) throw new HttpError(400, `allowed_auth_envs 항목 '${e}' 는 환경변수 이름 형식이어야 합니다`);
        }
      }
      if (input.url_allowlist !== undefined) {
        if (!Array.isArray(input.url_allowlist)) throw new HttpError(400, "url_allowlist 는 배열이어야 합니다");
        patch.url_allowlist = input.url_allowlist.map((u) => str(u, "url_allowlist[]", 200).trim().toLowerCase()).filter(Boolean);
      }
      if (input.allowed_db_hosts !== undefined) {
        if (!Array.isArray(input.allowed_db_hosts)) throw new HttpError(400, "allowed_db_hosts 는 배열이어야 합니다");
        patch.allowed_db_hosts = input.allowed_db_hosts.map((h) => str(h, "allowed_db_hosts[]", 200).trim().toLowerCase()).filter(Boolean);
      }
      // MCP 프록시가 접속 가능한 내부(사설/localhost) host 화이트리스트(#746 T1) — 기본 deny-all, 여기 명시한 host 만 SSRF 면제.
      if (input.allowed_internal_hosts !== undefined) {
        if (!Array.isArray(input.allowed_internal_hosts)) throw new HttpError(400, "allowed_internal_hosts 는 배열이어야 합니다");
        patch.allowed_internal_hosts = input.allowed_internal_hosts.map((h) => str(h, "allowed_internal_hosts[]", 200).trim().toLowerCase()).filter(Boolean);
      }
      // db 소스 auth_ref 가 참조할 수 있는 비번 참조 화이트리스트(#715 배선 — store 엔 있었으나 REST 입력이 없어
      //  외부(비번 필요) 소스 등록이 불가능했다). 값이 아니라 참조만 — 환경변수 이름 · gcp-sm: · aws-sm:(#1764). 등록 도구와
      //  같은 판정(secret-ref.parseSecretRef)을 써서, 여기서 받은 꼴은 auth_ref 로도 반드시 받힌다.
      //  어느 꼴도 아닌 항목(실수로 붙여 넣은 비밀번호일 수 있다)은 오류 문장에 되싣지 않고 몇 번째인지만 말한다.
      if (input.allowed_db_secret_refs !== undefined) {
        if (!Array.isArray(input.allowed_db_secret_refs)) throw new HttpError(400, "allowed_db_secret_refs 는 배열이어야 합니다");
        patch.allowed_db_secret_refs = input.allowed_db_secret_refs.map((e) => str(e, "allowed_db_secret_refs[]", SECRET_REF_MAX).trim()).filter(Boolean);
        patch.allowed_db_secret_refs.forEach((e, i) => {
          const pr = parseSecretRef(e);
          if (!pr.ok) throw new HttpError(400, `allowed_db_secret_refs ${i + 1}번째 항목 — ${pr.error}`);
          // lively:<소스 이름>(#5999)은 이 목록으로 판정하지 않는다(그 소스 자신의 이름이면 목록 없이 허용 — source-guard.secretRefVerdict).
          //  적어도 아무 일도 하지 않는 항목이라 받지 않는다 — «적어 두었으니 다른 소스도 쓸 수 있겠지» 라는 오해를 남기지 않게.
          if (pr.ref.kind === "lively") {
            throw new HttpError(400, `allowed_db_secret_refs ${i + 1}번째 항목 — lively: 참조는 허용 목록에 적지 않습니다(그 소스 자신의 이름이면 목록 없이 쓸 수 있습니다)`);
          }
        });
      }
      if (input.write_tools !== undefined) {
        if (!Array.isArray(input.write_tools)) throw new HttpError(400, "write_tools 는 배열이어야 합니다");
        // 비우면 훅 내장 기본목록 사용(오버라이드 해제). 각 항목은 lively MCP 툴 '이름' 형식(접두사 mcp__lively__ 없이).
        patch.write_tools = input.write_tools.map((t) => str(t, "write_tools[]", 100).trim()).filter(Boolean);
        for (const t of patch.write_tools) {
          if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(t)) throw new HttpError(400, `write_tools 항목 '${t}' 는 툴 이름 형식이어야 합니다(영문/숫자/_)`);
        }
        if (patch.write_tools.length > 100) throw new HttpError(400, "write_tools 가 너무 많습니다(100개 이하)");
      }
      // pull_tools(#906) — '외부 맥락 인입'으로 볼 MCP 툴 이름 **prefix**. **비우면 기능 끔**(write_tools 의 '비우면 기본값'과 반대 시맨틱).
      //  항목은 툴 이름 prefix 라 `_`·`-` 를 포함한다(예 'mcp__lively__ext__', 'mcp__lively-local__'). 서버명에 하이픈이 실제로 있다.
      //  3자 미만은 거부 — 너무 짧은 prefix 는 거의 모든 툴을 잡아 세션마다 오넛지를 만든다.
      if (input.pull_tools !== undefined) {
        if (!Array.isArray(input.pull_tools)) throw new HttpError(400, "pull_tools 는 배열이어야 합니다");
        patch.pull_tools = input.pull_tools.map((t) => str(t, "pull_tools[]", 100).trim()).filter(Boolean);
        for (const t of patch.pull_tools) {
          if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(t)) throw new HttpError(400, `pull_tools 항목 '${t}' 는 툴 이름 prefix 형식이어야 합니다(영문/숫자/_/-)`);
          if (t.length < 3) throw new HttpError(400, `pull_tools 항목 '${t}' 가 너무 짧습니다(3자 이상) — 짧은 prefix 는 무관한 툴까지 잡습니다`);
        }
        if (patch.pull_tools.length > 100) throw new HttpError(400, "pull_tools 가 너무 많습니다(100개 이하)");
      }
      // hook_relay_decisions(#892) — 러너가 PreToolUse 에서 하네스로 전파할 결정값. 빈 배열 = 아무것도 전파 안 함
      //  (게이트 전면 해제 — 의도된 상태라 허용한다). 'allow' 를 넣으면 관리자 훅이 멤버의 권한 프롬프트를
      //  건너뛸 수 있게 되므로 기본값에서 빠져 있다 — 명시 opt-in 만.
      if (input.hook_relay_decisions !== undefined) {
        if (!Array.isArray(input.hook_relay_decisions)) throw new HttpError(400, "hook_relay_decisions 는 배열이어야 합니다");
        const seen = new Set<string>();
        for (const d of input.hook_relay_decisions) {
          const s = str(d, "hook_relay_decisions[]", 10).trim().toLowerCase();
          if (!(HOOK_RELAY_DECISIONS as readonly string[]).includes(s)) {
            throw new HttpError(400, `hook_relay_decisions 항목 '${d}' 는 ${HOOK_RELAY_DECISIONS.join("|")} 만 허용됩니다`);
          }
          seen.add(s);
        }
        patch.hook_relay_decisions = [...seen] as HookRelayDecision[];
      }
      // hook_grace_ms(#1008) — 커스텀 훅 런너(run-custom)가 게이트웨이 미도달 시 최근 캐시를 쓸 유효기간(ms).
      //  null=무제한(기본, 마지막 접속 기준 영구 실행). 0 이상 정수면 그 ms 경과 후 fail-CLOSED(회수창).
      //  상한 365일 — 그 이상은 값을 크게 두는 게 아니라 null(무제한)을 쓰라는 뜻. 캐시에도 content_hash 무결성이 걸린다.
      if (input.hook_grace_ms !== undefined) {
        if (input.hook_grace_ms === null || input.hook_grace_ms === "") {
          patch.hook_grace_ms = null;
        } else {
          const n = Number(input.hook_grace_ms);
          if (!Number.isInteger(n) || n < 0 || n > 31_536_000_000) {
            throw new HttpError(400, "hook_grace_ms 는 null(무제한) 또는 0~31536000000(365일) 정수(ms)여야 합니다");
          }
          patch.hook_grace_ms = n;
        }
      }
      // 임베딩(벡터검색 #172) 런타임 토글 — provider off|http, 시크릿 금지(auth_env_ref=환경변수 이름만). store 가 다시 normalize.
      // ── #1520 외부 IdP 로그인 설정 ─────────────────────────────────────────
      //  client_secret 은 **평문으로 받아 즉시 암호화**해 저장한다(secret-box). 3상태를 지킨다:
      //   미전송=보존(관리탭이 매번 다시 입력하지 않아도 되게) · ""/null=지움 · 문자열=교체.
      if (input.oidc_config !== undefined) {
        const raw = input.oidc_config;
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "oidc_config 는 객체여야 합니다");
        const o = raw as Record<string, unknown>;
        const p: OidcSettingsPatch = {};
        if (o.enabled !== undefined) p.enabled = o.enabled === true;
        if (o.issuer !== undefined) {
          const iss = normalizeIssuer(str(o.issuer, "oidc_config.issuer", 500));
          // https 만 — iss 대조 기준이자 discovery 대상이라 평문 HTTP 면 중간자가 신원을 통째로 바꾼다.
          if (iss && !/^https:\/\//i.test(iss)) throw new HttpError(400, "issuer 는 https 주소여야 합니다");
          p.issuer = iss;
        }
        if (o.client_id !== undefined) p.client_id = str(o.client_id, "oidc_config.client_id", 300).trim();
        if (o.allowed_domains !== undefined) p.allowed_domains = normalizeDomains(o.allowed_domains);
        if (o.label !== undefined) p.label = o.label === null ? null : str(o.label, "oidc_config.label", 100);
        if (o.trust_unverified_email !== undefined) p.trust_unverified_email = o.trust_unverified_email === true;
        if (o.idp_logout !== undefined) p.idp_logout = o.idp_logout === true;
        if (o.client_secret !== undefined) {
          const plain = o.client_secret === null ? "" : str(o.client_secret, "oidc_config.client_secret", 1000).trim();
          if (!plain) p.client_secret_enc = null;
          else {
            // 마스터키가 없으면 암호화할 수 없다 → 저장을 거절하고 이유를 말한다(평문 저장으로 절대 폴백하지 않는다).
            if (!secretsEnabled()) throw new HttpError(400, "CONNECTOR_SECRET_KEY 가 설정되지 않아 시크릿을 저장할 수 없습니다(.env 에 추가 후 재시작하거나, OIDC_* env 로 설정하세요)");
            p.client_secret_enc = encryptSecret(plain);
          }
        }
        patch.oidc_config = p;
      }
      if (input.embedding_config !== undefined) {
        const raw = input.embedding_config;
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "embedding_config 는 객체여야 합니다");
        const e = raw as Record<string, unknown>;
        const provider = String(e.provider ?? "off").toLowerCase();
        if (provider !== "off" && provider !== "http") throw new HttpError(400, "embedding_config.provider 는 off|http 만 허용됩니다");
        let authRef: string | null = null;
        if (e.auth_env_ref !== undefined && e.auth_env_ref !== null && e.auth_env_ref !== "") {
          authRef = str(e.auth_env_ref, "embedding_config.auth_env_ref", 100).trim();
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(authRef)) throw new HttpError(400, "auth_env_ref 는 환경변수 이름 형식이어야 합니다(시크릿 값 금지)");
        }
        let dimensions = 1024;
        if (e.dimensions !== undefined && e.dimensions !== null && e.dimensions !== "") {
          dimensions = Number(e.dimensions);
          if (!Number.isFinite(dimensions) || dimensions < 1 || dimensions > 16000) throw new HttpError(400, "embedding_config.dimensions 는 1~16000 정수여야 합니다");
          dimensions = Math.floor(dimensions);
        }
        // 성능 튜닝(#602) — 느린/CPU 백엔드 대응. 비우면 기본값(배치 8·타임아웃 300초). store 가 다시 normalize(클램프).
        let batchSize = DEFAULT_EMBEDDING_BATCH_SIZE;
        if (e.batch_size !== undefined && e.batch_size !== null && e.batch_size !== "") {
          batchSize = Number(e.batch_size);
          if (!Number.isFinite(batchSize) || batchSize < EMBEDDING_BATCH_MIN || batchSize > EMBEDDING_BATCH_MAX) throw new HttpError(400, `embedding_config.batch_size 는 ${EMBEDDING_BATCH_MIN}~${EMBEDDING_BATCH_MAX} 정수여야 합니다`);
          batchSize = Math.floor(batchSize);
        }
        let timeoutMs = DEFAULT_EMBEDDING_TIMEOUT_MS;
        if (e.request_timeout_ms !== undefined && e.request_timeout_ms !== null && e.request_timeout_ms !== "") {
          timeoutMs = Number(e.request_timeout_ms);
          if (!Number.isFinite(timeoutMs) || timeoutMs < EMBEDDING_TIMEOUT_MIN_MS || timeoutMs > EMBEDDING_TIMEOUT_MAX_MS) throw new HttpError(400, `embedding_config.request_timeout_ms 는 ${EMBEDDING_TIMEOUT_MIN_MS}~${EMBEDDING_TIMEOUT_MAX_MS}(ms) 정수여야 합니다`);
          timeoutMs = Math.floor(timeoutMs);
        }
        // 백필 pre-flight 메모리 게이트(#1059) — 자동 백필이 임베딩 백엔드를 깨우기 전 최소 가용 메모리(MB). 0=비활성. 비우면 기본 0.
        let backfillMinMb = DEFAULT_EMBEDDING_BACKFILL_MIN_MB;
        if (e.backfill_min_available_mb !== undefined && e.backfill_min_available_mb !== null && e.backfill_min_available_mb !== "") {
          backfillMinMb = Number(e.backfill_min_available_mb);
          if (!Number.isFinite(backfillMinMb) || backfillMinMb < EMBEDDING_BACKFILL_MIN_MB_MIN || backfillMinMb > EMBEDDING_BACKFILL_MIN_MB_MAX) throw new HttpError(400, `embedding_config.backfill_min_available_mb 는 ${EMBEDDING_BACKFILL_MIN_MB_MIN}~${EMBEDDING_BACKFILL_MIN_MB_MAX} 정수여야 합니다`);
          backfillMinMb = Math.floor(backfillMinMb);
        }
        // 차원 고정(#4015) — 요청 바디에 dimensions 를 실을지. 비우면 기본 true(업스트림을 갈아타도 차원이 안 바뀐다).
        //  엄격 boolean 이 아니라 관용 파싱을 쓴다 — 이 값의 소유자는 CP 노브(LVLY_EMBED_SEND_DIMENSIONS)이고
        //  그쪽은 env 문자열로 온다. 최종 정규화는 store 의 normalizeEmbeddingConfig 가 한 번 더 한다.
        let sendDims = DEFAULT_EMBEDDING_SEND_DIMENSIONS;
        if (e.send_dimensions !== undefined && e.send_dimensions !== null && e.send_dimensions !== "") {
          sendDims = !["false", "0", "no", "off"].includes(String(e.send_dimensions).trim().toLowerCase());
        }
        // #688 관리탭에서 끄기 저장 = '명시적 off' 마커 — .env(EMBEDDINGS_*) 시드로 부활하지 않는다(관리탭 > env).
        patch.embedding_config = provider === "off" ? { provider: "off", explicit: true } : {
          provider: "http",
          base_url: (e.base_url === undefined || e.base_url === null || e.base_url === "") ? null : str(e.base_url, "embedding_config.base_url", 500).trim(),
          model: (e.model === undefined || e.model === null || e.model === "") ? null : str(e.model, "embedding_config.model", 200).trim(),
          dimensions,
          auth_env_ref: authRef,
          batch_size: batchSize,
          request_timeout_ms: timeoutMs,
          backfill_min_available_mb: backfillMinMb,
          send_dimensions: sendDims,
        };
      }
      // 세션 공유(세션이력 캡처) 정책(#905 C1) — 관리탭 ▸ 세션 공유. 잡값·미지원 하네스·범위초과는 여기서 400,
      //  store 의 normalizeSessionShare 가 최종 방어. resume_policy 는 v1 고정이라 입력받지 않는다.
      if (input.session_share !== undefined) {
        const raw = input.session_share;
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "session_share 는 객체여야 합니다");
        const s = raw as Record<string, unknown>;
        const p: SessionSharePatch = {};
        // 🔴 enabled 는 **엄격 boolean**만 — 이건 조직 전체 대화 전문 캡처의 마스터 스위치다. Boolean(1)/Boolean("no")
        //  같은 느슨한 coercion 은 순수 resolve 계층(=== true)·그 테스트가 지키는 불변식과 어긋난다(입력 경계에서 막는다).
        if (s.enabled !== undefined) {
          if (typeof s.enabled !== "boolean") throw new HttpError(400, "session_share.enabled 는 boolean 이어야 합니다");
          p.enabled = s.enabled;
        }
        if (s.harnesses !== undefined) {
          if (!Array.isArray(s.harnesses)) throw new HttpError(400, "session_share.harnesses 는 배열이어야 합니다");
          const hs = s.harnesses.map((h) => str(h, "session_share.harnesses[]", 40).trim());
          for (const h of hs) if (!KNOWN_HARNESSES.includes(h)) throw new HttpError(400, `session_share.harnesses 항목 '${h}' 는 ${KNOWN_HARNESSES.join("|")} 만 허용됩니다`);
          p.harnesses = [...new Set(hs)];
        }
        if (s.scope !== undefined && !(SESSION_SHARE_SCOPES as readonly string[]).includes(String(s.scope))) throw new HttpError(400, `session_share.scope 는 ${SESSION_SHARE_SCOPES.join("|")} 만 허용됩니다`);
        if (s.scope !== undefined) p.scope = String(s.scope) as SessionSharePatch["scope"];
        if (s.store !== undefined && !(SESSION_SHARE_STORES as readonly string[]).includes(String(s.store))) throw new HttpError(400, `session_share.store 는 ${SESSION_SHARE_STORES.join("|")} 만 허용됩니다`);
        if (s.store !== undefined) p.store = String(s.store) as SessionSharePatch["store"];
        if (s.view_policy !== undefined && !(SESSION_SHARE_VIEW_POLICIES as readonly string[]).includes(String(s.view_policy))) throw new HttpError(400, `session_share.view_policy 는 ${SESSION_SHARE_VIEW_POLICIES.join("|")} 만 허용됩니다`);
        if (s.view_policy !== undefined) p.view_policy = String(s.view_policy) as SessionSharePatch["view_policy"];
        if (s.retention_days !== undefined) {
          // null/'' 은 Number() 가 0(=무제한)으로 삼켜버린다 — '값 없음'이 조용히 '무제한'이 되면 안 된다. 명시 거부.
          const n = (s.retention_days === null || s.retention_days === "") ? NaN : Number(s.retention_days);
          if (!Number.isFinite(n) || n < 0 || n > RETENTION_MAX_DAYS) throw new HttpError(400, `session_share.retention_days 는 0~${RETENTION_MAX_DAYS} 정수여야 합니다(0=무제한)`);
          p.retention_days = Math.floor(n);
        }
        patch.session_share = p;
      }
      if (input.ontology_loops !== undefined) {
        const raw = input.ontology_loops;
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, "ontology_loops 는 객체여야 합니다");
        const out: { l2_autoresolve?: boolean; l3_derive?: boolean } = {};
        for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
          if (k !== "l2_autoresolve" && k !== "l3_derive") throw new HttpError(400, `ontology_loops 키 '${k}' 는 지원되지 않습니다(l2_autoresolve, l3_derive)`);
          if (typeof v !== "boolean") throw new HttpError(400, `ontology_loops.${k} 는 true/false 여야 합니다`);
          out[k] = v;
        }
        patch.ontology_loops = out;
      }
      const refusal = hostAllowlistRefusal(patch);
      if (refusal) throw new HttpError(400, refusal);
      const memory = sessionMemoryRefusal(patch, user.userId);
      if (memory) throw new HttpError(403, memory);
      return { runtimeConfig: await updateRuntimeConfig(patch, actorOf(user), ctx?.source ?? "web",
        { tokenHashPrefix: ctx?.tokenHashPrefix ?? null, ip: ctx?.ip ?? null }) };
    }, {
      hooks: z.object({ session_preload: z.boolean(), work_flag: z.boolean(), stop_writeback_gate: z.boolean(), self_update: z.boolean(),
        concurrent: z.boolean().describe("직접 만든 커스텀 훅도 sort 가 같으면 러너가 동시에 돌린다(기본 꺼짐 = 하나씩 · 제품 시드 훅끼리는 이 값과 무관하게 겹친다). 같은 sort 의 훅끼리 같은 파일을 쓰거나 서로의 결과에 기대면 켜기 전에 sort 를 나눠라"),
        runtime: z.enum(["worker", "process"]).describe("커스텀 훅 실행 방식 — worker(기본: 제품 기본 훅을 러너 안의 스레드로 실행해 훅마다 프로세스를 새로 띄우지 않는다. 직접 만든 훅은 본문에 lively-hook-runtime: worker 가 있을 때만 스레드) | process(전부 종전처럼 훅마다 node 프로세스 — 스레드에서 문제가 생긴 조직의 되돌리기용)") })
        .partial().optional().describe("세션 훅 on/off (self_update=키트 자동 업데이트 · concurrent=직접 만든 훅의 같은 sort 동시 실행 · runtime=훅 실행 방식)"),
      inject_ontology_guide: z.boolean().optional().describe("#1245 온톨로지 가이드(제품 소유 섹션) 주입 on/off — 본문은 코드 단일 출처라 편집 불가, 주입 여부만 제어"),
      // ── 매니지드 표면 노브(#1454 S2~S5) — 기본값 = 기존 동작 불변. 셀프호스트는 안 건드리면 무변화. ──
      ui_nav: z.object({ tabs: z.record(z.boolean()).optional().describe("탭 슬러그(data-tab) → 노출 여부. **명시적 false 만** 숨김") })
        .optional().describe("S2 상단 탭 게이팅. {} = 전부 노출(현행). 예 {tabs:{context:false}} = 「수집 · 증류」 탭 숨김"),
      announcement: z.object({
        text: z.string().describe("배너 문구(필수, 500자 이하)"),
        href: z.string().nullable().optional().describe("자세히 링크 — http(s):// 또는 상대경로(/·#)"),
        tone: z.enum(["info", "warn"]).optional().describe("배너 톤(기본 info)"),
      }).nullable().optional().describe("S3 조직 공지 배너 — null 로 내림(기본 null = 미표시)"),
      ui_profile: z.enum(["full", "personal"]).optional().describe("S4 관리탭 프로파일 — personal 이면 조직 운영 섹션 숨김(기본 full = 현행)"),
      usage_url: z.string().nullable().optional().describe("S5 상단바 '사용량' 칩 링크 — null/'' 로 내림(기본 null = 미노출)"),
      ui_mode: z.enum(["v2", "classic"]).optional().describe("#1719 기본 화면 셸 — v2(새 1탭 셸, 기본) | classic(종전 탭 셸 — 고를 때만, 어떤 경로로도 기본이 되지 않는다). 사람별 로컬 오버라이드는 브라우저에서"),
      workspace_kind: z.enum(["personal", "team"]).optional().describe("#1750 이 워크스페이스의 종류 — team(기본: 여러 사람의 팀 워크스페이스, 기존 셀프호스트) | personal(한 사람의 개인 워크스페이스). 좌상단 스위처 배지·승격 동선의 근거"),
      workspace_hub_url: z.string().nullable().optional().describe("#1750 계정의 워크스페이스 목록·만들기 허브 링크(매니지드 app.lvly.io/home). null/'' 로 내림(기본 null = 셀프호스트)"),
      ontology_loops: z.object({
        l2_autoresolve: z.boolean().optional().describe("관리기(mismatch·outdated)가 실행 끝에 열린 발견을 다시 판정해 더는 성립하지 않으면 resolved 로 닫는다(기본 꺼짐)"),
        l3_derive: z.boolean().optional().describe("커밋이 달린 작업 기록의 변경 파일을 도메인맵 클론에서 읽어 코드 단위 연결(activity_touch)을 채운다 — 기록 직후 시도와 크론 액션 derive_activity_touches(기본 꺼짐)"),
      })
        .optional().describe("지식 연결 루프 스위치 — 보낸 키만 바뀐다"),
      writeback_notice: z.string().nullable().optional().describe("세션종료 너지 문구(null=기본값)"),
      work_roots: z.array(z.string()).optional().describe("작업 루트 디렉토리"),
      allowed_auth_envs: z.array(z.string()).optional().describe("http_proxy 참조 가능 env 이름 화이트리스트"),
      url_allowlist: z.array(z.string()).optional().describe("http_proxy 허용 호스트"),
      allowed_db_hosts: z.array(z.string()).optional().describe("db 소스 허용 host"),
      allowed_internal_hosts: z.array(z.string()).optional().describe("MCP 프록시 허용 내부(사설/localhost) host — SSRF 면제(#746)"),
      allowed_db_secret_refs: z.array(z.string()).optional().describe(`db 소스 auth_ref 가 참조 가능한 비번 참조 화이트리스트(값 아님) — ${SECRET_REF_FORMS}. (lively: 는 여기 적지 않는다 — 그 소스 자신의 이름이면 목록 없이 허용된다.) 여기 적은 비밀은 등록한 DB 접속에 비밀번호로 쓰이니 DB 비밀번호 참조만 적는다(비밀이 나가는 경계)`),
      write_tools: z.array(z.string()).optional().describe("writeback 인정 툴 이름"),
      pull_tools: z.array(z.string()).optional().describe("외부 맥락 인입으로 볼 MCP 툴 이름 prefix(#906) — 비우면 끔"),
      session_share: z.object({
        enabled: z.boolean(), harnesses: z.array(z.string()), scope: z.enum(["main", "tree"]),
        store: z.enum(["slim", "raw"]), retention_days: z.number(), view_policy: z.enum(["attach", "owner"]),
      }).partial().optional().describe("세션이력 캡처 정책(#905 C1/#1752) — 기본 enabled=true(캡처 기본 켬, 명시 false 만 끔). 관리탭 ▸ 세션 공유"),
      hook_relay_decisions: z.array(z.enum(["deny", "defer", "ask", "allow"])).optional()
        .describe("커스텀 훅(PreToolUse)의 결정 중 러너가 하네스로 전파할 값(#892). 기본 deny·ask·defer — 'allow' 는 멤버의 권한 프롬프트를 건너뛰므로 명시 opt-in. 비우면 전파 안 함(게이트 해제)"),
      hook_grace_ms: z.number().int().min(0).max(31_536_000_000).nullable().optional()
        .describe("커스텀 훅 런너(run-custom) 캐시 유효기간(ms) — 게이트웨이 미도달 시. null=무제한(기본, 마지막 접속 기준 영구 실행). 0~365일(ms) 지정 시 그 후 fail-CLOSED(#1008)"),
      // ⚠ 중첩 객체도 하위 키를 다 적어야 한다 — zod 는 미선언 하위 키를 strip 한다(#923).
      storage_policy: z.object({
        log_max_mb: z.number().int().min(0).max(10_000).optional().describe("로그 파일 상한(MB)"),
        log_keep: z.number().int().min(0).max(50).optional().describe("보관할 로그 파일 수"),
        disk_warn_pct: z.number().int().min(1).max(99).optional().describe("디스크 경고 임계치(%) — 위험 임계치보다 낮아야 한다"),
        disk_critical_pct: z.number().int().min(0).max(100).optional().describe("디스크 위험 임계치(%). 0 = 비율을 보지 않고 남은 공간(disk_critical_free_gb)이 그 값보다 적을 때만 막는다"),
        disk_critical_free_gb: z.number().min(0).max(10_000).optional().describe("#4780 디스크 위험 판정 여유(GB, 0=끔, 소수 둘째 자리까지 — 0.5 = 512MB) — 사용률이 위험 임계를 넘어도 이만큼 이상 남아 있으면 막지 않고 경고로 둔다. 기본 5. 위험 임계치와 둘 다 0 으로는 둘 수 없다"),
        mem_warn_pct: z.number().int().min(0).max(99).optional().describe("#1059 메모리 경고 임계(사용%, 0=끔) — box-watch 가 경보 웹훅 발송(디스크와 대칭)"),
        mem_critical_pct: z.number().int().min(0).max(100).optional().describe("#1059 메모리 위험 임계(사용%, 0=끔) — OOM 임박 경보. warn 보다 커야"),
        pty_warn_pct: z.number().int().min(0).max(99).optional().describe("#687후속 PTY 슬롯 경고 임계(사용%, 0=끔) — 기본 70. 고갈되면 ssh 접속까지 막혀 원격 복구 불가"),
        pty_critical_pct: z.number().int().min(0).max(100).optional().describe("#687후속 PTY 슬롯 위험 임계(사용%, 0=끔) — 기본 85. warn 보다 커야"),
        shared_cache_enabled: z.boolean().optional().describe("공유 캐시 사용"),
        shared_cache_relocate_home: z.boolean().optional().describe("홈 캐시를 공유 캐시로 재배치"),
        derived_evict_enabled: z.boolean().optional().describe("#5368 디스크가 경고 임계를 넘으면 쉬는 워크트리의 파생물(node_modules·dist…)을 오래 안 쓴 것부터 자동으로 지운다. 워크트리·소스·.env 는 지우지 않는다"),
        derived_evict_idle_days: z.number().int().min(0).max(365).optional().describe("#5368 자동 정리가 건너뛰는 기간(일) — 이 안에 손댄 워크트리는 지우지 않는다. 0 = 기간을 보지 않는다"),
        session_max_file_gb: z.number().int().min(0).max(100_000).optional().describe("세션 프로세스가 쓸 수 있는 파일 하나의 최대 크기(GB, RLIMIT_FSIZE) — 넘기면 그 쓰기가 끊긴다. 0 = 끔. 기본 20. 새 세션부터 적용"),
        session_disk_freeze_enabled: z.boolean().optional().describe("디스크가 위험 단계일 때 직전 감시 주기에 가장 많이 쓴 세션 하나를 cgroup 동결(kill 아님)하고 경고에 그 세션을 적는다. 기본 켬"),
      }).optional().describe("저장소 정책(#813) — 로그 상한·디스크 임계치. 고객 박스는 .env 를 못 고치므로 여기가 유일한 조절 창구"),
      call_log_policy: z.object({
        retention_days: z.number().int().min(0).max(3650).optional().describe("MCP 호출 감사로그 보존일수 — 이보다 오래된 기록은 삭제. 0=무기한 보관"),
      }).optional().describe("호출 감사로그 보관 정책(#1082) — mcp_call_log 는 도입 이래 무기한 쌓였다. 누가 언제 무슨 툴을 썼는지가 사람 단위로 남는 표라 보관기간을 둔다(기본 90일)"),
      session_memory_policy: z.object({
        per_session_high_mb: z.number().int().min(0).max(1_048_576).optional().describe("세션당 MemoryHigh(MB) — 초과 시 강한 회수·스로틀(kill 아님). 0=무제한"),
        per_session_max_mb: z.number().int().min(0).max(1_048_576).optional().describe("세션당 MemoryMax(MB) — 초과 시 그 세션 scope 안에서 OOM-kill. 0=무제한. MemoryHigh 이상이어야"),
        per_session_request_mb: z.number().int().min(0).max(1_048_576).optional().describe("세션당 스케줄링 예약치(MB) — 노드에 자리를 얼마나 차지하는 것으로 칠지. 0=미설정(심사가 MemoryMax 를 그대로 쓴다). 캡은 폭주 상한이라 크게 잡아야 하는데 그 값으로 배치를 심사하면 노드가 놀면서도 새 세션을 거절한다 — 실사용 기준으로 이 값을 따로 둔다(k8s requests/limits 와 같은 분리). MemoryMax 이하여야"),
      }).optional().describe("per-session cgroup 메모리 격리(#1059 D) — 세션당 MemoryHigh/Max(MB) + 스케줄링 예약치(#2120). 0=무제한(무회귀). 캡을 걸면 세션이 box-cgspawn scope 로 격리돼 폭주 세션만 OOM-kill·박스 생존"),
      session_reclaim_policy: z.object({
        idle_ttl_minutes: z.number().int().min(0).max(43_200).optional().describe("이 분(minute)을 넘게 idle 인 세션을 자동 회수. 0=끔(무회귀). managed 는 항상 제외 · attached 는 attach_idle_minutes, 승인 대기·셸 작업은 busy_idle_minutes 를 켜기 전까지 제외 · 하네스가 말하는 작업 중은 항상 제외"),
        pressure_used_pct: z.number().int().min(RECLAIM_PRESSURE_PCT_MIN).max(RECLAIM_PRESSURE_PCT_MAX).optional().describe("메모리 사용률이 이 %를 넘으면 평시 TTL 을 기다리지 않고 회수(#1220). 0=끔. RSS 큰 세션부터 걷고 임계 밑으로 내려가면 멈춘다. ⚠ 상한이 earlyoom 발동선(94%)보다 낮게 잡혀 있다(#1675 ⑤) — 그 위 값은 earlyoom 이 먼저 죽여 영영 발동하지 못한다"),
        pressure_idle_minutes: z.number().int().min(0).max(43_200).optional().describe("압박 회수가 쓰는 완화 idle 기준(분) — 압박이어도 이보다 최근에 쓴 세션은 안 건드린다. 평시 TTL 보다 짧게(예: 평시 1440·압박 60)"),
        pressure_swap_pct: z.number().int().min(RECLAIM_PRESSURE_PCT_MIN).max(RECLAIM_SWAP_PCT_MAX).optional().describe("스왑 사용률이 이 %를 넘으면 압박으로 보고 회수(#1675 ⑤). 0=끔. 물리 메모리가 여유로워 보여도 스왑이 차 있으면 그 박스는 이미 벼랑이다 — 전면장애 실측이 물리 82%·스왑 99.9% 였다. earlyoom 은 -s 100 으로 스왑을 안 보므로 이 축은 경합 없이 게이트웨이가 먼저 잡는다"),
        attach_idle_minutes: z.number().int().min(0).max(43_200).optional().describe("탭이 붙어 있어도(attached>0) 이 분을 넘게 입출력이 없으면 회수(#2148). 0=끔(attach 를 무기한 존중, 종전 동작). idle_ttl_minutes 보다 길게 잡아라. 원격 tmux 에서 재연결 잔재가 attached 를 영구 참으로 만들면 회수가 영영 멈추는데, 그 안전망이다"),
        busy_idle_minutes: z.number().int().min(0).max(43_200).optional().describe("승인 대기·셸 작업으로 보이는 세션도 사람이 이 분을 넘게 안 봤으면 회수(#3894). 0=끔(무기한 존중, 종전 동작). 하네스가 스스로 말하는 작업 중(스피너·훅·app-server)에는 걸리지 않는다. attach_idle_minutes 보다 길게 잡아라. 승인 다이얼로그가 방치되거나 pane 포그라운드 추정이 «실행 중» 으로 굳으면 회수가 영영 멈추는데, 그 안전망이다"),
        pressure_priority: z.number().int().min(RECLAIM_PRIORITY_MIN).max(RECLAIM_PRIORITY_MAX).optional().describe("전역 압박 회수에서 이 워크스페이스의 순번 — 낮을수록 먼저 걷힌다(#2509). 기본 100. 압박 축은 박스 전역이라(물리·스왑은 워크스페이스마다 다르지 않다) 임계를 넘으면 회수가 박스 단위로 한 번 돈다 — 그때 «어느 워크스페이스부터»를 정하는 값이다. 실서비스 200 · 개발용 50 처럼 두면 개발용이 먼저 걷힌다. ⚠ 참가 여부가 아니다(그건 pressure_used_pct/pressure_swap_pct 가 정한다). 전부 같으면 순수 RSS 내림차순"),
        pressure_max_reap: z.number().int().min(RECLAIM_MAX_REAP_MIN).max(RECLAIM_MAX_REAP_MAX).optional().describe("한 tick 에 이 워크스페이스에서 걷을 최대 세션 수(#2509). 0=무제한(기본). 회수는 되돌릴 수 없어 폭발반경 상한이 필요하다 — RSS 측정 실패로 목표 판정이 영영 안 서는 경우가 실제로 있는데, 그때 한 워크스페이스를 통째로 비우지 않게 막는다"),
        pressure_release_margin_pct: z.number().int().min(RECLAIM_RELEASE_MARGIN_MIN).max(RECLAIM_RELEASE_MARGIN_MAX).optional().describe("압박 회수의 정지 여유(%p) — 임계보다 이만큼 더 내려갈 때까지 걷는다(#2509). 0=종전(임계 바로 밑에서 정지). 정지선이 임계에 붙어 있으면 회수 직후 다음 tick 이 또 발동해 세션이 계속 걷힌다 — 히스테리시스다. ⚠ 임계를 낮추는 것과 다르다: 발동은 원래 임계로 하고 정지만 더 내려간다"),
        restore_same_id: z.boolean().optional().describe("복원을 같은 세션 id 로 한다(#4694) — 세션 컨테이너 배포(매니지드)에서만 본다. 기본 켬. 같은 id 면 주소·장부 행·이름·핀·소속·미전달 지시가 그대로 이어진다. false 면 종전(새 id + 옛 행 이정표). ⚠ 브로커의 «자리 이름»(#4693)을 전제한다 — 브로커를 그 이전으로 되돌릴 때는 끈다(같은 id 의 옛 컨테이너가 철거와 겹친다). 셀프호스트는 이 값과 무관하게 늘 같은 id 다"),
        stop_done_minutes: z.number().int().min(0).max(43_200).optional().describe("하네스 종료 규칙(#4695) — 턴이 끝나고(질의 아님 · 백그라운드 작업·예약 깨움 없음) 아무도 안 보는 채 이 분이 지나면 하네스를 끈다(대화는 남아 다시 열면 이어진다). 0=끔. 기본 3. 세션 컨테이너 배포(매니지드)에서만 돈다"),
        stop_asking_minutes: z.number().int().min(0).max(43_200).optional().describe("하네스 종료 규칙(#4695) — 하네스가 승인·선택을 묻는 채 아무도 안 보고 이 분이 지나면 끈다. 끄기 전에 그 질문·선택지를 남겨 다시 열 때 대화창에 보여 준다. 0=끔. 기본 60"),
        stop_stale_minutes: z.number().int().min(0).max(43_200).optional().describe("하네스 종료 규칙(#6174) — 마지막 보고가 «백그라운드 작업 있음» 에서 굳은 세션을 다시 보는 간격(분). 아무도 안 본 지 이만큼 지나면: 실제로 도는 작업이 없으면 끄고, 있으면 그 세션에 확인 글을 보낸다. 0 = 끔(그 세션은 남는다). 기본 1440. 세션 컨테이너 배포(매니지드)에서만 돈다"),
        node_stop_enabled: z.boolean().optional().describe("원격 PC 하네스 종료 규칙(#5043) — 구성원이 연결한 컴퓨터(노드)의 세션에도 위 규칙을 적용할지의 워크스페이스 기본값. 기본 끔. 컴퓨터마다 따로 켜고 끌 수 있다(/api/ui/nodes/:id/stop-rule — 비운 칸은 이 값을 따른다)"),
        node_stop_done_minutes: z.number().int().min(0).max(43_200).optional().describe("원격 PC 하네스 종료 규칙(#5043) — 턴이 끝나고 아무도 안 보는 채 이 분이 지나면 그 컴퓨터의 하네스를 끈다(대화는 남아 다시 열면 이어진다). 0=끔. 기본 30"),
        node_stop_asking_minutes: z.number().int().min(0).max(43_200).optional().describe("원격 PC 하네스 종료 규칙(#5043) — 승인·선택을 묻는 채 아무도 안 보고 이 분이 지나면 끈다(질문은 남겨 다시 열 때 보여 준다). 0=끔. 기본 180"),
        node_stop_unknown_minutes: z.number().int().min(0).max(43_200).optional().describe("원격 PC 하네스 종료 규칙(#5043) — 상태를 모르는 세션(턴 끝 보고에 예약 셈이 없음 · 마지막 보고가 작업 중에서 멈춤)의 안전망. 마지막 활동·안 보기 시작 뒤 이 분이 지나면 끈다(살아 있는 셸 작업·도는 턴·질문은 집행 직전에 다시 재서 지킨다). 0=끔. 기본 1440"),
        node_stop_stale_minutes: z.number().int().min(0).max(43_200).optional().describe("원격 PC 하네스 종료 규칙(#5623) — 오래 남은 세션(마지막 보고가 «백그라운드 작업 있음» 에서 굳음 · 대화 id 없음)을 다시 보는 간격(분). 아무도 안 본 지 이만큼 지나면: 실제로 도는 작업이 없으면 끄고, 있거나 대화 id 가 없으면 그 세션에 확인 글을 보낸다. 0 = 끔(그 세션은 남는다). 기본 1440"),
      }).optional().describe("idle 세션 자동 회수(#1059 F) + 메모리 압박 회수(#1220) — 0=끔. 켜면 오래 idle 인 세션을 회수하되 desired-state 보존→열 때 lazy resume(admission control 대신 채택). ⚠ 두 축은 스코프가 다르다(#2509): 유휴는 워크스페이스별로, 압박은 박스 전역으로 한 번 돈다 — pressure_* 를 켠다는 것은 «박스가 벼랑에 서면 이 워크스페이스 세션도 걷어도 좋다»는 동의다"),
      delegate_policy: z.object({
        stall_ms: z.number().int().min(STALL_MS_MIN).max(STALL_MS_MAX).optional().describe("위탁 워커가 시작 후 한 바이트도 못 낸 채 이 ms 를 넘기면 조기 종결(#1101). 0=가드 끔. 0 초과인데 60000 미만이면 60000 으로 올린다 — 너무 짧으면 멀쩡한 작업을 죽인다"),
        keep_failed_sessions: z.number().int().min(KEEP_FAILED_MIN).max(KEEP_FAILED_MAX).optional().describe("실패로 끝난 위탁의 워커 세션을 몇 건까지 검시용으로 남길지(#1675 ①). 0=즉시 전량 회수. 종전엔 무제한이라 하루에 2,300개가 쌓여 스왑을 고갈시켰다 — 원문(stream.jsonl·stderr.log)은 세션과 무관하게 작업 폴더에 남는다"),
        failed_session_ttl_min: z.number().int().min(FAILED_TTL_MIN_MIN).max(FAILED_TTL_MIN_MAX).optional().describe("남겨둔 실패 세션도 이 분을 넘기면 회수(#1675 ①). 0=무제한(개수 상한만). 검시는 사고 직후에 하지 이틀 뒤에 하지 않는다"),
        auth_fail_stop_cron: z.boolean().optional().describe("자격(인증) 실패를 감지하면 그 위탁을 낸 크론을 자동 정지할지(#1675 ③). 기본 켬. 끄면 알림만 가고 크론은 계속 돌아 같은 실패를 반복한다"),
        agent_runs: z.boolean().optional().describe("새로 접수하는 위탁 · 정기 작업 · 정리 업무(증류 · 카테고리 붙이기 · 관리기)를 에이전트의 실행으로 처리할지(#6830). 기본 켜짐. 접수할 때만 본다 — 이미 접수된 것은 그때 정해진 길로 끝까지 간다. 옛 길을 지울 때 함께 없앤다"),
      }).optional().describe("위탁 태스크 정책(#1101) — 무출력 stall 상한. 자격 부재로 claude -p 가 hang 하면 종전엔 timeout(1h)까지 무출력으로 매달렸다. 레포 준비가 느린 박스는 늘리고, 배치 드레인은 줄여 빨리 실패를 본다"),
      context_job_policy: z.object({
        runner_member: z.string().nullable().optional().describe("「수집 · 증류」의 자동 실행 잡(증류: 자료 → 지식 · 카테고리 붙이기, 그리고 관리 등 LLM 잡)을 **이 멤버의 자격으로** 돌린다(#4012 T1). 멤버 id(또는 이메일). null=해제 → 종전 동작(잡 params.requester > created_by). 사람이 안 보는 자리에서 도는 잡의 과금·귀속이 «누가 마지막으로 그 잡을 저장했나» 로 정해지지 않게 하는 자리다. 업무·잡이 자기 requester 를 명시했으면 그쪽이 이긴다(더 구체적인 지정)"),
      }).optional().describe("「수집 · 증류」 자동 실행 잡의 실행 신원(#4012 T1 · #3994 D1). 워크스페이스가 정한 멤버 한 명의 자격으로 증류·관리를 돌린다. 그 멤버의 Claude/Codex 자격(claude_setup_token)이 등록돼 있어야 실제로 선다"),
      writing_format: WRITING_FORMAT_PATCH.nullable().optional().describe("조직 서술 형식 — AI 가 저장하는 지식의 제목·첫 줄 결론·강조·금지어·문체. 조직이 바꾼 칸만 저장되고 나머지는 제품 기본값을 따른다. null=전부 기본값으로"),
      // #1780 Stage B — 앱 worker 조직 예산. 각 값 0 = 무제한/감시 끔.
      //  상한은 WORKER_POLICY_MAX 를 그대로 쓴다(스키마·핸들러·store clamp 가 한 상수를 공유 — 드리프트 금지).
      worker_policy: z.object({
        max_concurrent: z.number().int().min(0).max(WORKER_POLICY_MAX.max_concurrent).optional().describe("조직 전체 동시 활성 worker 수. 0=무제한"),
        max_per_member: z.number().int().min(0).max(WORKER_POLICY_MAX.max_per_member).optional().describe("멤버 1인당 동시 활성 worker 수. 0=무제한"),
        max_memory_mb: z.number().int().min(0).max(WORKER_POLICY_MAX.max_memory_mb).optional().describe("동시 worker 들이 **선언한** 메모리 합 상한(MiB). 0=무제한"),
        cpu_percent_max: z.number().int().min(0).max(WORKER_POLICY_MAX.cpu_percent_max).optional().describe("worker 1개의 CPU 사용률 상한(%, 코어 1개=100 — 4코어를 다 쓰면 400). 0=감시 끔. 연속 5초 초과일 때만 종료한다(기동 스파이크로 정상 worker 를 죽이지 않게)"),
        max_wall_sec: z.number().int().min(0).max(WORKER_POLICY_MAX.max_wall_sec).optional().describe("worker 1개의 최대 수명(초). 0=무제한"),
      }).optional().describe("앱 worker 예산(#1780) — 시작 관문(수·메모리 합)은 프로세스를 띄우기 전에 막고, CPU·수명은 실행 중 감시해 그 run 만 종료한다. 기본값은 수·메모리에만 상한이 있고 CPU·수명은 0(끔) — 켜지 않은 조직에서 멀쩡한 worker 를 죽이지 않는다"),
      embedding_config: z.object({
        provider: z.enum(["off", "http"]).optional().describe("off=끄기(#688 명시적 off 마커 — .env 시드로 부활 안 함) · http=외부 임베딩 API"),
        base_url: z.string().nullable().optional().describe("provider=http 일 때 임베딩 API 주소"),
        model: z.string().nullable().optional().describe("임베딩 모델 이름"),
        dimensions: z.number().int().min(1).max(16_000).optional().describe("임베딩 차원(기본 1024)"),
        auth_env_ref: z.string().nullable().optional().describe("인증에 쓸 환경변수 **이름**(시크릿 값 금지)"),
        batch_size: z.number().int().optional().describe("배치 크기(#602 — 느린/CPU 백엔드 대응). 비우면 기본값"),
        request_timeout_ms: z.number().int().optional().describe("요청 타임아웃 ms. 비우면 기본값"),
        backfill_min_available_mb: z.number().int().min(0).max(1_048_576).optional().describe("#1059 G2/G3 — 자동 백필 pre-flight 메모리 게이트: 가용 메모리가 이 MB 미만이면 이번 스윕을 건너뛴다(다음 주기 재시도, pending 유실 없음). 0=끔(무회귀). Ollama 모델 로드 스파이크가 세션 baseline 과 겹쳐 OOM 나는 걸 예방(예: 16GB 박스 4096~5000)"),
      }).optional().describe("임베딩 설정 — knowledge/project 백필과 검색이 공유"),
      // #1520 회사 계정 로그인(OIDC 클라이언트). 관리탭 ▸ [로그인 · 회사 계정] 과 같은 입력.
      //  ⚠ 여기 client_secret 은 **평문으로 받아 즉시 암호화**해 저장한다(secret-box) — 응답에는 절대 실리지 않는다.
      oidc_config: z.object({
        enabled: z.boolean().optional().describe("회사 계정 로그인 사용. 끄면 .env(OIDC_*) 설정으로 되돌아가고, 그것도 없으면 이메일+비밀번호만 남는다"),
        issuer: z.string().optional().describe("IdP 주소(https 필수) — 구글 워크스페이스 https://accounts.google.com · Azure AD https://login.microsoftonline.com/<tenant>/v2.0"),
        client_id: z.string().optional().describe("IdP 콘솔에서 발급한 클라이언트 ID"),
        client_secret: z.string().nullable().optional().describe("클라이언트 시크릿 **평문** — 저장 시 암호화된다(CONNECTOR_SECRET_KEY 필요). 생략=기존 보존 · null/빈 문자열=지움"),
        allowed_domains: z.union([z.array(z.string()), z.string()]).optional().describe("자동 가입 허용 이메일 도메인(배열 또는 쉼표 구분). 비우면 자동 가입 없음 = 미리 등록된 구성원만 로그인"),
        label: z.string().nullable().optional().describe("로그인 버튼 문구. 비우면 issuer 로 추정(구글이면 'Google 계정으로 로그인')"),
        trust_unverified_email: z.boolean().optional().describe("⚠ IdP 가 email_verified 를 아예 안 줄 때만 켠다 — 켜면 미검증 이메일로도 구성원에 매칭된다"),
        idp_logout: z.boolean().optional().describe("로그아웃하면 IdP(회사 SSO) 세션도 끝낸다(RP-Initiated Logout, 기본 꺼짐) — IdP 가 로그아웃 주소를 줄 때만 동작하고(구글은 안 줌), IdP 허용 목록에 <게이트웨이>/ui/ 를 로그아웃 후 이동 주소로 등록해야 한다. 같은 IdP 를 쓰는 다른 앱에서도 나가게 된다"),
      }).optional().describe("회사 계정(OIDC) 웹 로그인 설정(#1520) — DB 우선, 비면 .env(OIDC_*) 시드. 리디렉션 URI 는 <게이트웨이>/api/ui/auth/oidc/callback"),
    }),
  // #4052 — 워크스페이스 실행 멤버(D1)를 **정해진 적 없을 때만** 채운다. 매니지드 CP 가 새 워크스페이스의 오너를
  //  기본 실행 계정으로 앉히는 자리다(증류·분류 자동 실행을 켠 채로 시작하는데, 계정이 비면 운영 계정 이름으로 돌아
  //  아무도 모르게 실패한다). org_runtime_update 로는 못 한다 — 그건 무조건 덮어쓰고, «읽고 → 쓰면» 그 사이
  //  관리자가 정한 값을 덮는다. 판정·쓰기를 한 문장으로 하는 store.fillContextJobRunnerIfUnset(#4051)을 그대로 쓴다.
  //  에이전트 표면(MCP)에는 안 연다 — 사람이 정할 값은 org_runtime_update 가 이미 받는다.
  {
    name: "org_context_job_runner_fill",
    title: "기본 실행 멤버 채우기(비어 있을 때만)",
    description: "「수집 · 증류」 자동 실행 잡(증류·관리)의 워크스페이스 실행 멤버(context_job_policy.runner_member)가 **한 번도 정해진 적 없을 때만** " +
      "이 구성원으로 채운다. 관리자가 비워 둔 것(명시적 null)·이미 정해진 것·env 시드는 건드리지 않는다. 활성 사람 구성원만 받는다.",
    scope: "admin",
    input: {
      member: z.string().describe("기본 실행 멤버로 앉힐 구성원 id(활성 사람 구성원)"),
    },
    expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/org/context-job-runner/fill"], parse: (req) => req.body ?? {} }] },
    handler: async (input: Record<string, unknown>, user: LivelyUser) => {
      const id = str(input.member, "member", 128).trim();
      if (!id) throw new HttpError(400, "member(구성원 id)가 필요합니다");
      const { getMember } = await import("../../org/store/members.js");
      const m = await getMember(id);
      const refusal = runnerFillRefusal(id, m);
      if (refusal || !m) throw new HttpError(400, refusal ?? "구성원을 찾을 수 없습니다. 다른 구성원을 선택해 주세요.");
      const { fillContextJobRunnerIfUnset, getContextJobPolicySource } = await import("../../org/store/runtime-config.js");
      const filled = await fillContextJobRunnerIfUnset(m.id, actorOf(user), "context-job-runner-fill");
      const c = await getRuntimeConfig();
      return {
        filled,
        runner_member: c.context_job_policy?.runner_member ?? null,
        source: await getContextJobPolicySource(),
      };
    },
  },
  // #4135 — **AI 전달(세션 주입) 설정만** 받는 구성원용 저장. 원준 2026-09-25: "워크스페이스 자체를 수정하는 기능(초대,
  //  내보내기 등) 말고는 워크스페이스 안에서 모든 사람의 권한이 같음". 종전엔 주입 켜기·너지 문구·기록 인정 툴까지
  //  org_runtime_update(admin) 한 op 에 보안 필드(허용 목록·OIDC·임베딩 자격)와 묶여 있어 구성원은 AI 전달을 못 고쳤다.
  //  여기선 그 op 의 **검증을 그대로** 태우되 받는 키를 주입 축으로 좁힌다. 남겨 둔 관리자 몫 둘:
  //   · hooks.self_update — 구성원 **컴퓨터의 키트**를 바꾸는 스위치(워크스페이스 밖에 닿는다, DANGEROUS_SCOPES 와 같은 근거)
  //   · work_roots — 구성원 컴퓨터의 디렉터리 경로(비-admin 에겐 조회도 안 한다, 위 org_runtime_config 주석)
  //  #5801(상민 2026-11-25) — 관리자 몫 하나 더: writeback_notice(응답을 마칠 때 AI 에 보내는 글). 주입 문구(org_update_section)와
  //   같은 근거다 — 모든 구성원의 AI 세션에 지시문으로 들어가는 **글**은 관리자만 고친다. 켜고 끄는 스위치는 그대로 구성원 몫.
  restWork("org_injection_update", "AI 전달(세션 주입) 설정 수정",
    "세션 주입 시점 on/off(session_preload·work_flag·stop_writeback_gate)·제품 가이드 주입·기록 인정 툴(write_tools)·" +
    "외부 인입 툴(pull_tools)을 저장한다. 워크스페이스 구성원 누구나. 세션 종료 너지 문구(writeback_notice)는 AI 에 주입되는 글이라 관리자만 바꾼다" +
    "(지금 값 그대로 보내는 것은 받는다). 키트 자동 업데이트(self_update)·work_roots·보안 필드는 org_runtime_update(관리자).",
    [{ method: "POST", paths: ["/api/ui/org/injection-config"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
      const src = (input ?? {}) as Record<string, unknown>;
      const extra = Object.keys(src).filter((k) => !(INJECTION_KEYS as readonly string[]).includes(k));
      if (extra.length) throw new HttpError(400, `이 저장은 AI 전달 설정만 받습니다 — ${extra.join(", ")} 는 org_runtime_update(관리자)`);
      const cur = await getRuntimeConfig();
      const out: Record<string, unknown> = {};
      for (const k of INJECTION_KEYS) if (src[k] !== undefined) out[k] = src[k];
      //  글(너지 문구)은 관리자만 — 화면이 지금 값을 함께 실어 보내는 저장은 그대로 넘긴다(self_update 와 같은 규칙). null · '' = 기본값.
      if (out.writeback_notice !== undefined && !isAdmin(user)) {
        const norm = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
        if (norm(out.writeback_notice) !== norm(cur.writeback_notice)) {
          throw new HttpError(403, "응답을 마칠 때 보내는 기록 요청 문구는 모든 AI 세션에 주입되는 글이라 관리자만 바꿉니다");
        }
        delete out.writeback_notice;
      }
      if (out.hooks !== undefined) {
        const h = out.hooks;
        if (typeof h !== "object" || h === null || Array.isArray(h)) throw new HttpError(400, "hooks 는 객체여야 합니다");
        const hr = h as Record<string, unknown>;
        //  화면은 hooks 를 통째로 보낸다(다른 시점 값 보존) — self_update 가 **지금 값 그대로면** 조용히 넘기고, 바꾸려 할 때만 막는다.
        if ("self_update" in hr && Boolean(hr.self_update) !== (cur.hooks?.self_update !== false)) {
          throw new HttpError(403, "키트 자동 업데이트(self_update)는 구성원 컴퓨터의 키트를 바꾸는 설정이라 관리자만 바꿉니다");
        }
        const merged: Record<string, unknown> = { ...(cur.hooks || {}) };
        for (const k of MEMBER_HOOK_KEYS) if (k in hr) merged[k] = Boolean(hr[k]);
        out.hooks = merged;
      }
      const update = runtimeConfigCapabilities.find((c) => c.name === "org_runtime_update");
      if (!update) throw new HttpError(500, "org_runtime_update 가 없습니다");
      const r = await update.handler(out, user, ctx) as { runtimeConfig: Awaited<ReturnType<typeof getRuntimeConfig>> };
      return { injection: injectionView(r.runtimeConfig) };
    }, {
      hooks: z.object({ session_preload: z.boolean(), work_flag: z.boolean(), stop_writeback_gate: z.boolean() }).partial().optional().describe("세션 주입 시점 on/off"),
      inject_ontology_guide: z.boolean().optional().describe("제품 가이드(라이블리 사용법) 주입 on/off"),
      writeback_notice: z.string().nullable().optional().describe("세션 종료 너지 문구 — null/'' = 기본값. 바꾸는 것은 관리자만"),
      write_tools: z.array(z.string()).optional().describe("기록 인정 툴 이름(접두사 없이) — 비우면 기본 목록"),
      pull_tools: z.array(z.string()).optional().describe("외부 인입으로 볼 MCP 툴 이름 prefix — 비우면 기능 끔"),
    }),

  // ── 조직 기록 범위(#5016 후속) — 구성원 컴퓨터에서 연 AI 에 라이블리를 붙일 폴더의 조직 기본값 ──
  //  방식(작업 폴더에서만=기본 꺼짐·허용 목록 | 어디서나=기본 켜짐·제외 목록)과 두 목록. 구성원은 컴퓨터마다 목록만 덮어쓴다
  //  (me_local_scope_set — 방식은 못 바꾼다). 구성원 컴퓨터의 다음 세션 시작 때 닿는다(세션 시작 훅이 유효 값을 받아 간다).
  //  관리자 몫인 이유는 work_roots 와 같다 — 구성원 컴퓨터의 디렉터리 경로를 정하고, 대화가 워크스페이스에 올라갈지를 가른다.
  restOnly("org_record_scope_get", "조직 기록 범위 조회",
    "구성원 컴퓨터에서 연 AI 에 라이블리를 붙일 폴더의 조직 기본값 — scope(work_folders=작업 폴더에서만·기본 꺼짐 · anywhere=어디서나·기본 켜짐)·" +
    "work_roots(허용 목록 — 작업 폴더에서만 방식에서 쓴다)·exclude_roots(제외 목록 — 어디서나 방식에서 쓴다). 수정은 org_record_scope_set.",
    [{ method: "GET", paths: ["/api/ui/org/record-scope"], parse: () => ({}) }],
    async () => {
      const { getOrgRecordScope } = await import("../../org/store.js");
      return { record_scope: await getOrgRecordScope() };
    }),
  restOnly("org_record_scope_set", "조직 기록 범위 저장",
    "조직 기록 범위를 저장한다 — 준 칸만 바꾼다. scope: work_folders(작업 폴더에서만 — 기본 꺼짐, work_roots 에 든 폴더만 켠다) | " +
    "anywhere(어디서나 — 기본 켜짐, exclude_roots 에 든 폴더만 끈다). work_roots·exclude_roots 는 통째 교체(절대경로 또는 ~ 로 시작). " +
    "두 목록은 따로 남는다(방식을 바꿔도 다른 목록은 지워지지 않는다). 구성원은 컴퓨터마다 목록만 덮어쓰고 방식은 못 바꾼다. " +
    "구성원 컴퓨터의 다음 세션부터 적용. work_roots 는 org_runtime_update 의 work_roots 와 같은 칸이다.",
    [{ method: "POST", paths: ["/api/ui/org/record-scope"], parse: (req) => req.body ?? {} }],
    async (input: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => {
      const { setOrgRecordScope, isWorkRootForm, MAX_WORK_ROOTS, MAX_WORK_ROOT_LEN } = await import("../../org/store.js");
      const patch: { scope?: "work_folders" | "anywhere"; work_roots?: string[]; exclude_roots?: string[] } = {};
      if (input.scope !== undefined) {
        if (input.scope !== "work_folders" && input.scope !== "anywhere") throw new HttpError(400, "scope 는 work_folders|anywhere 만 허용됩니다");
        patch.scope = input.scope;
      }
      for (const k of ["work_roots", "exclude_roots"] as const) {
        const v = input[k];
        if (v === undefined) continue;
        if (!Array.isArray(v)) throw new HttpError(400, `${k} 는 배열이어야 합니다`);
        if (v.length > MAX_WORK_ROOTS) throw new HttpError(400, `${k} 는 ${MAX_WORK_ROOTS}개까지입니다`);
        const list = v.map((x, i) => str(x, `${k}[${i}]`, MAX_WORK_ROOT_LEN).trim()).filter(Boolean);
        const bad = list.find((x) => !isWorkRootForm(x));
        if (bad) throw new HttpError(400, `절대경로나 ~ 로 시작하는 경로만 넣을 수 있습니다: ${bad}`);
        patch[k] = list;
      }
      if (!Object.keys(patch).length) throw new HttpError(400, "바꿀 값(scope·work_roots·exclude_roots)이 없습니다");
      return { record_scope: await setOrgRecordScope(patch, { actor: actorOf(user), source: ctx?.source ?? "web" }) };
    }, {
      scope: z.enum(["work_folders", "anywhere"]).optional().describe("work_folders=작업 폴더에서만(기본 꺼짐·허용 목록) | anywhere=어디서나(기본 켜짐·제외 목록)"),
      work_roots: z.array(z.string()).optional().describe("허용 목록(통째 교체) — 절대경로 또는 ~ 로 시작"),
      exclude_roots: z.array(z.string()).optional().describe("제외 목록(통째 교체) — 절대경로 또는 ~ 로 시작"),
    }),
];

/** #4135 — 구성원이 고치는 AI 전달 축(org_injection_update 가 받는 키). */
const INJECTION_KEYS = ["hooks", "inject_ontology_guide", "writeback_notice", "write_tools", "pull_tools"] as const;
const MEMBER_HOOK_KEYS = ["session_preload", "work_flag", "stop_writeback_gate"] as const;

/** AI 전달 화면이 구성원에게 보여 줄 주입 설정 — work_roots·보안 필드는 뺀 판(org_overview 의 injectionConfig 도 이 모양). */
export function injectionView(c: Awaited<ReturnType<typeof getRuntimeConfig>>): {
  hooks: Record<string, boolean>; inject_ontology_guide: boolean; writeback_notice: string | null; write_tools: string[]; pull_tools: string[];
} {
  return {
    // on/off 스위치만 싣는다 — runtime(#5034 실행 방식)은 값이 문자열인 관리자 설정이라 구성원 주입 화면의 몫이 아니다.
    hooks: Object.fromEntries(Object.entries(c.hooks || {}).filter(([, v]) => typeof v === "boolean")) as Record<string, boolean>,
    inject_ontology_guide: c.inject_ontology_guide !== false,
    writeback_notice: c.writeback_notice ?? null,
    write_tools: c.write_tools || [],
    pull_tools: c.pull_tools || [],
  };
}
