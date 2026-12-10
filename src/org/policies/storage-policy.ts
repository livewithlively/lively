// 박스 저장소 정책(#813) — 로그 보관 상한 · 디스크 임계치. **관리탭(DB)이 단일 창구, env 는 시드일 뿐이다.**
//
// 왜 DB 인가(env 전용이면 안 되는 이유): 고객 박스는 **우리가 못 들어간다.** .env 를 고치려면 SSH 가 필요한데
//  그건 고객만 할 수 있다 → 정책이 env 전용이면 사실상 **아무도 못 바꾼다.** 관리탭에서 바꿀 수 있어야 실제로 쓰인다.
//
// 우선순위(#688 임베딩과 같은 관례): **DB(관리탭 저장) > env 시드 > 코드 기본값.**
//  ⚠ '이 항목을 안 건드린 저장'은 DB 원본을 그대로 둬야 한다 — resolved 값을 되쓰면 env 시드가 DB 로 굳어버린다
//   (#688 에서 실제로 겪은 함정: 미설정이 영구화됨). store.updateRuntimeConfig 가 그 규칙을 지킨다.
//
// 관련: /readyz 가 이 임계치로 디스크를 판정(src/ops/health.ts) · 로그 재니터가 이 상한으로 회전(src/ops/log-janitor.ts) ·
//  95% 이상이면서 남은 공간이 5GB 미만(#4780)일 때 신규 세션·클론 차단은 디스크 가드(T5)의 몫.

import { tenantTtlCache } from "../tenant-ttl-cache.js";
import { definePolicy } from "./knob.js";
import type { Thresholds } from "../../ops/health.js";

export interface StoragePolicy {
  /** 로그 파일 1개의 최대 크기(MB). 넘으면 회전한다. 0 = 회전 끔. */
  log_max_mb: number;
  /** 회전본 보관 개수(.1 ~ .N). 로그 총량 상한 ≈ log_max_mb × (log_keep + 1). */
  log_keep: number;
  /** 디스크 경고 임계(%) — /readyz 가 status=degraded 로 알린다(트래픽은 유지). */
  disk_warn_pct: number;
  /** 디스크 위험 임계(%) — 신규 세션·클론 차단 대상(T5). 0 = 비율을 보지 않고 남은 공간(disk_critical_free_gb)만으로 막는다(#5564). */
  disk_critical_pct: number;
  /**
   * #4780 — 위험 판정의 여유 바닥(GB). 사용률이 위험 임계를 넘어도 **이만큼 이상 남아 있으면** 막지 않고 경고로 둔다.
   *  0 = 끔(사용률만 — 종전). 큰 디스크에서 %만으로 막으면 수십 GB 가 남아도 세션이 안 열린다(ops/health.ts
   *  Thresholds.criticalFreeBytes 머리말). 작은 디스크에선 사용률이 먼저 걸리므로 이 값이 종전보다 일찍 막는 일은 없다.
   *  소수 둘째 자리까지 받는다(0.5 = 512MB) — 위험 비율을 0 으로 두면 이 값이 유일한 기준이 된다(#5564).
   */
  disk_critical_free_gb: number;
  /** #1059 — 메모리 경고 임계(사용%). 0 = 끔(경보 안 함). box-watch 가 이 이상이면 warn 경보(디스크와 대칭). */
  mem_warn_pct: number;
  /** #1059 — 메모리 위험 임계(사용%). 0 = 끔. 이 이상이면 critical 경보(OOM 임박 — 디스크풀만큼 치명적). warn 보다 커야. */
  mem_critical_pct: number;
  /** #687 후속 — PTY 슬롯 경고 임계(사용%). 0 = 끔. 고갈되면 ssh 까지 막히므로 **기본으로 켜 둔다**(디스크·메모리와 다른 점). */
  pty_warn_pct: number;
  /** #687 후속 — PTY 슬롯 위험 임계(사용%). 0 = 끔. warn 보다 커야. */
  pty_critical_pct: number;
  /** 세션 공유 빌드 캐시(#813 T3) — 다운로드/의존성 캐시를 박스 한 곳으로. 기본 켜짐(순수 캐시만 이동 = 안전). */
  shared_cache_enabled: boolean;
  /** ⚠ gradle/cargo **홈**까지 공유(기본 꺼짐) — 캐시뿐 아니라 설정·자격증명(gradle.properties·credentials.toml)도
   *  옮겨가 고객 빌드가 깨질 수 있다. 그래서 opt-in. (src/ops/build-cache.ts 의 homeRelocateEnv 참조) */
  shared_cache_relocate_home: boolean;
  /**
   * #5368 — 디스크가 경고 임계(disk_warn_pct)를 넘으면 쉬는 워크트리의 **파생물**(node_modules · dist · build …)을 오래 안 쓴 것부터
   *  스스로 지운다. 워크트리 · 소스 · .env · data/ 는 대상이 아니다(다시 설치 · 빌드하면 돌아오는 것만). 규칙은 ops/workspace-evict.ts.
   */
  derived_evict_enabled: boolean;
  /** #5368 — 이 기간(일) 안에 손댄 워크트리는 자동 정리에서 건너뛴다. 0 = 기간을 보지 않는다(살아 있는 세션이 쓰는 것만 건너뛴다). */
  derived_evict_idle_days: number;
  /**
   * 세션 프로세스 트리가 쓸 수 있는 파일 하나의 최대 크기(GB, RLIMIT_FSIZE). 넘기면 그 쓰기가 SIGXFSZ 로 끊긴다.
   *  0 = 끔. 격리 박스의 세션 표면(box-spawn)이 건다 — 값은 env 로 sudo 를 건넌다(terminal/session-file-limit.ts).
   */
  session_max_file_gb: number;
  /**
   * 디스크가 위험 단계일 때 직전 감시 주기에 가장 많이 쓴 세션 하나를 cgroup 으로 동결한다(kill 아님 — 되돌릴 수 있다).
   *  규칙은 ops/session-disk-freeze.ts. 켜 두면 세션 판이 동결할 자리(scope)를 갖도록 캡이 없어도 cgroup 래퍼로 띄운다.
   */
  session_disk_freeze_enabled: boolean;
}

export type StoragePolicyPatch = Partial<StoragePolicy>;

// 기본값 — 작은 고객 박스(EC2 루트 EBS 는 통상 8~30GB)에서도 안전한 쪽으로. 로그 총량 상한 ≈ 50 × 4 = 200MB.
export const DEFAULT_STORAGE_POLICY: StoragePolicy = {
  log_max_mb: 50,
  log_keep: 3,
  disk_warn_pct: 85,
  disk_critical_pct: 95,
  // #4780 — 5GB: 세션 하나가 레포를 받아 의존성까지 까는 양(lively 기준 약 0.4GB)과 맥의 스왑 파일(1GB 단위)이
  //  몇 번 더 늘 자리를 남긴다. 245GB 맥미니면 98% 근처, 1TB 면 99.5% 에서 막는다.
  disk_critical_free_gb: 5,
  // #1059 — 메모리 경보는 기본 끔(0). 디스크풀과 달리 메모리 사용%는 박스마다 정상범위가 달라(캐시 등) 기본 임계가 오탐이 되기 쉽다
  //  → 운영자가 박스 상황(메모리 카드의 현재 사용%)을 보고 켠다. 관리탭이 85/95 를 제안값으로 안내(디스크와 대칭).
  mem_warn_pct: 0,
  mem_critical_pct: 0,
  // #687 후속 — PTY 는 메모리와 달리 **기본 켬**. 고갈되면 웹터미널뿐 아니라 ssh 접속까지 막혀 '들어가서 고치는'
  //  경로가 함께 끊기고(2026-07-27 dev 맥미니 실제 사고), 평시 사용률이 낮아(맥미니 12%) 오탐 위험이 작다.
  //  디스크(85/95)보다 이르게 잡는 이유 = 고갈 후엔 원격 복구 자체가 불가능하기 때문.
  pty_warn_pct: 70,
  pty_critical_pct: 85,
  shared_cache_enabled: true, // 순수 캐시만 이동 — 위험 없고 빌드가 빨라진다
  shared_cache_relocate_home: false, // 자격증명이 딸려가므로 관리자가 명시적으로 켜야 한다
  // #5368 — 기본 켬. 지우는 것은 다시 만들 수 있는 것뿐이고, 디스크가 가득 차면 전면 다운 + 수동 복구로 착지한다(disk-guard 머리말).
  //  그 사고를 막는 장치가 꺼진 채 나가면 정작 필요한 박스에서 돌지 않는다. 디스크가 경고 임계 아래면 아무것도 하지 않는다.
  derived_evict_enabled: true,
  derived_evict_idle_days: 3,
  // 20GB: 한 세션이 정상 작업(레포 · 의존성 · 빌드 산출물 · 덤프)으로 만드는 파일 하나보다 크고, 폭주한 쓰기 하나가 디스크를 다 먹기 전에 멈추는 자리.
  //  넘기면 그 프로세스가 SIGXFSZ 로 끝난다(쓰기만 실패하는 게 아니다).
  session_max_file_gb: 20,
  session_disk_freeze_enabled: true,
};

// 노브 선언(#1313 R47) — 범위·env 시드는 여기 표 하나가 전부다. 클램프/시드/우선순위 골격은 knob.ts 가 맡는다.
//  loose: R47 이전 이 모듈의 숫자 해석(Number(v) 직행)을 그대로 보존(byte-compat). 새 정책은 쓰지 마라 — knob.ts 참조.
const policy = definePolicy<StoragePolicy>({
  defaults: DEFAULT_STORAGE_POLICY,
  fields: {
    log_max_mb: { env: "LOG_MAX_MB", min: 0, max: 10_000, loose: true },
    log_keep: { env: "LOG_KEEP", min: 0, max: 50, loose: true },
    disk_warn_pct: { env: "DISK_WARN_PCT", min: 1, max: 99, loose: true },
    disk_critical_pct: { env: "DISK_CRITICAL_PCT", min: 0, max: 100, loose: true }, // 0 = 비율 안 봄(#5564)
    // 노드(사람 컴퓨터)엔 DB 가 없어 관리탭 값이 안 닿는다 — 그 컴퓨터에서 바꾸려면 노드 env 의 이 시드뿐이다.
    disk_critical_free_gb: { env: "DISK_CRITICAL_FREE_GB", min: 0, max: 10_000, decimals: 2 },
    mem_warn_pct: { env: "MEM_WARN_PCT", min: 0, max: 99, loose: true },
    mem_critical_pct: { env: "MEM_CRITICAL_PCT", min: 0, max: 100, loose: true },
    pty_warn_pct: { env: "PTY_WARN_PCT", min: 0, max: 99, loose: true },
    pty_critical_pct: { env: "PTY_CRITICAL_PCT", min: 0, max: 100, loose: true },
    shared_cache_enabled: { kind: "bool", env: "SHARED_CACHE" },
    shared_cache_relocate_home: { kind: "bool", env: "SHARED_CACHE_RELOCATE_HOME" },
    derived_evict_enabled: { kind: "bool", env: "DERIVED_EVICT" },
    derived_evict_idle_days: { env: "DERIVED_EVICT_IDLE_DAYS", min: 0, max: 365 },
    session_max_file_gb: { env: "SESSION_MAX_FILE_GB", min: 0, max: 100_000 },
    session_disk_freeze_enabled: { kind: "bool", env: "SESSION_DISK_FREEZE" },
  },
  // 축 사이 불변식 — 한 칸짜리 범위(min/max)로는 표현이 안 되는 것만 남긴다.
  invariant(out) {
    // 경고 ≥ 위험이면 뒤집힌 설정 — 경고를 위험 바로 아래로 끌어내린다(경고 없이 위험만 뜨는 사고 방지).
    //  위험 비율 0(비율 안 봄 #5564)이면 경고 비율과 견줄 것이 없다 — 경고는 그대로 둔다.
    if (out.disk_critical_pct > 0 && out.disk_warn_pct >= out.disk_critical_pct) out.disk_warn_pct = Math.max(1, out.disk_critical_pct - 1);
    // 비율도 바닥도 0 이면 막는 기준이 하나도 없다 — 디스크 가드를 통째로 끄는 설정은 두지 않는다(디스크풀 = 전면 다운).
    if (out.disk_critical_pct === 0 && out.disk_critical_free_gb === 0) out.disk_critical_free_gb = DEFAULT_STORAGE_POLICY.disk_critical_free_gb;
    // #1059 메모리도 동일 불변식 — 단 0=끔이므로 **둘 다 켜졌을 때만** 강제(한쪽만 켜면 그 한 단계만 동작).
    if (out.mem_warn_pct > 0 && out.mem_critical_pct > 0 && out.mem_warn_pct >= out.mem_critical_pct) {
      out.mem_warn_pct = Math.max(1, out.mem_critical_pct - 1);
    }
    // #687 후속 PTY 도 동일 불변식(0=끔이므로 둘 다 켜졌을 때만 강제).
    if (out.pty_warn_pct > 0 && out.pty_critical_pct > 0 && out.pty_warn_pct >= out.pty_critical_pct) {
      out.pty_warn_pct = Math.max(1, out.pty_critical_pct - 1);
    }
  },
});

// #4780 — 여유 바닥 기본값(5GB)은 **위험 비율을 따로 정하지 않은 곳에만** 붙인다. 바닥이 생기기 전에 관리자가 비율을
//  기본(95)과 다르게 정해 둔 박스(실측: 우리 매니지드 워크스페이스 99)는 그 비율이 뜻한 대로 사용률만으로 판정한다 —
//  새 기본값이 사람이 고른 값을 조용히 뒤집지 않게. Elasticsearch 도 같은 규칙이다(watermark 를 명시하면
//  max_headroom 기본값을 붙이지 않는다). 원본(DB·env)에 바닥이 있으면 그 값이 이긴다 — 관리탭은 저장할 때 두 칸을
//  함께 보내므로, 한 번 저장한 뒤로는 이 규칙이 아니라 저장값이 정한다.
function keepChosenCriticalPct(out: StoragePolicy, raw: unknown): StoragePolicy {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const floorGiven = r.disk_critical_free_gb !== undefined || policy.envSeed().disk_critical_free_gb !== undefined;
  //  비율 0(비율 안 봄 #5564)은 예외다 — 그때는 바닥이 유일한 기준이라 떼면 가드가 사라진다.
  if (!floorGiven && out.disk_critical_pct > 0 && out.disk_critical_pct !== DEFAULT_STORAGE_POLICY.disk_critical_pct) out.disk_critical_free_gb = 0;
  return out;
}

/** #5368 — 자동 정리의 목표 사용률: 경고 임계에서 이만큼(%p) 내려간 자리. 임계 바로 아래까지만 지우면 다음 회차에 곧바로 다시 넘는다. */
export const DERIVED_EVICT_HEADROOM_PCT = 10;
/** 정책 → 파생물 자동 정리의 시작 기준 · 목표 · 쉰 기간. 시작 기준은 디스크 경고 임계를 그대로 쓴다(칸을 따로 두지 않는다). */
export function derivedEvictPolicy(p: StoragePolicy): { enabled: boolean; pressurePct: number; targetPct: number; idleDays: number } {
  return {
    enabled: p.derived_evict_enabled,
    pressurePct: p.disk_warn_pct,
    targetPct: Math.max(1, p.disk_warn_pct - DERIVED_EVICT_HEADROOM_PCT),
    idleDays: p.derived_evict_idle_days,
  };
}

/** 잡값 방어 — 관리탭 입력이든 env 든 범위를 벗어나면 시드/기본값으로. '경고 < 위험' 불변식도 여기서 강제한다. */
export function normalizeStoragePolicy(raw: unknown): StoragePolicy {
  return keepChosenCriticalPct(policy.normalize(raw), raw);
}

/** DB 원본(JSONB) → 유효 정책. DB 우선, 비면 env 시드, 그 다음 기본값. */
export function resolveStoragePolicy(dbRaw: unknown): StoragePolicy {
  return keepChosenCriticalPct(policy.resolve(dbRaw), dbRaw);
}

/** 유효 정책의 출처(관리 UI 안내) — 관리탭 저장값인지, .env 시드인지, 코드 기본값인지. */
export function storagePolicySource(dbRaw: unknown): "db" | "env" | "default" {
  return policy.source(dbRaw);
}

/**
 * 정책 → 디스크 판정 임계(ops/health 의 Thresholds). /readyz · 관리탭 상태 · 경보 · 세션 가드가 **같은 판정**을 쓰게
 *  여기 한 자리에서 짓는다. 종전엔 네 곳이 `{ warnPct, criticalPct }` 를 손으로 지었다 — 칸이 하나 늘면(#4780 여유 바닥)
 *  한 곳만 빠뜨려도 그 화면은 «위험» 이라 말하는데 가드는 통과시키는(또는 그 반대) 어긋남이 생긴다.
 */
export function diskThresholds(p: StoragePolicy): Thresholds {
  return { warnPct: p.disk_warn_pct, criticalPct: p.disk_critical_pct, criticalFreeBytes: p.disk_critical_free_gb * 1024 ** 3 };
}

// ── 캐시 ──
// /readyz 는 모니터가 자주 폴링한다 → 매번 DB 를 때리지 않게 짧게 캐시한다.
// ⚠ **DB 가 죽어도 정책을 낼 수 있어야 한다** — /readyz 가 가장 필요한 순간이 바로 DB 다운이다.
//   그래서 load 실패 시 마지막 값 → 기본값으로 폴백하고, 절대 throw 하지 않는다.
// ★ **테넌트별** 캐시다 — 전역 한 칸이면 중앙 게이트웨이에서 먼저 읽은 테넌트의 값이 TTL 동안
//  다른 테넌트에도 적용된다(실측 2026-08-27: 갓 만든 테넌트의 기본값 0/0 이 정상 테넌트 1536 을 덮어
//  세션 컨테이너 격리가 조용히 꺼졌다). 근거·전말은 org/tenant-ttl-cache.ts 머리말이 정본이다.
const cache = tenantTtlCache<StoragePolicy>(30_000, () => normalizeStoragePolicy(null));

export async function effectiveStoragePolicy(
  load: () => Promise<StoragePolicy>,
  ttlMs = 30_000,
  now: () => number = Date.now,
): Promise<StoragePolicy> {
  // ttlMs·now 는 종전 시그니처 그대로 **캐시에 넘긴다** — 새 캐시를 만들면 그게 곧 캐시를 없앤 것이다.
  return cache.get(load, ttlMs, now);
}

/** 관리탭에서 정책을 저장한 직후 호출 — 다음 조회가 즉시 새 값을 보게. */
export function invalidateStoragePolicyCache(): void {
  cache.invalidate();
}
