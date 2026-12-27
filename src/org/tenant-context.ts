// 요청 스코프 테넌트 컨텍스트 — "지금 이 요청은 누구의 것인가"를 콜스택 전체에 흘린다.
//
// ── 왜 필요한가 ─────────────────────────────────────────────────────────────
// 지금 게이트웨이 프로세스 하나는 **워크스페이스 하나**를 서비스한다. 그래서 "누구의 데이터인가"가
//  프로세스 자체로 정해지고(전역 DB 풀 하나), 코드 어디에도 그 질문이 안 나온다.
//
// 그 가정을 풀고 싶은 배포가 있다 — 게이트웨이 하나가 여러 워크스페이스를 서비스하는 형태.
//  그때 필요한 건 "요청마다 다른 대상"을 **인자로 전부 넘기지 않고도** 알 수 있는 통로다.
//  DB 접근은 코드베이스 깊은 곳(스토어·증류·도메인맵)에서 일어나고, 그 전부에 테넌트 인자를
//  꿰는 건 현실적이지 않다(그리고 한 곳만 빠뜨리면 **남의 데이터를 읽는다**).
//
// ── 기본은 단일 테넌트다(OSS 무회귀) ────────────────────────────────────────
// 자가호스팅은 워크스페이스가 하나다 → 컨텍스트가 상수이므로 이 모듈은 사실상 no-op 이다.
//  `currentTenant()` 는 컨텍스트가 없으면 `null` 을 주고, 호출부는 종전 동작(전역 풀)을 그대로 쓴다.
//  **컨텍스트를 요구하는 코드를 쓰지 마라** — `requireTenant()` 는 멀티테넌트 배포 전용이다.
//
// ── AsyncLocalStorage 를 쓰는 이유와 그 함정 ────────────────────────────────
// 전역 변수(`let current = ...`)로 하면 **동시 요청이 서로를 덮는다.** Node 는 단일 스레드지만
//  await 마다 다른 요청으로 넘어가므로, A 의 await 뒤에 B 가 값을 바꿔 놓으면 A 가 깨어나 B 의
//  테넌트로 DB 를 읽는다. 재현이 어렵고(부하가 있어야 난다) 증상은 **데이터 유출**이다.
//  AsyncLocalStorage 는 비동기 체인마다 별도 저장소를 줘서 그 부류를 구조적으로 막는다.
//  ⚠ 그래도 함정은 남는다: `run()` 밖에서 만든 프라미스·타이머·이벤트 핸들러는 컨텍스트를 못 본다.
//   그래서 이 모듈은 "없으면 null" 로 두고, **묵시적으로 아무 테넌트를 고르지 않는다**.

import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac } from "node:crypto";

export interface TenantContext {
  /** 테넌트 식별자(관리 평면의 키). 단일 테넌트 배포에는 이 개념이 없다. */
  id: string;
  /** 사람이 읽는 이름 — 로그·오류 메시지용. 판정에는 쓰지 않는다. */
  slug: string;
}

const store = new AsyncLocalStorage<TenantContext>();

/** 이 요청의 테넌트. 단일 테넌트 배포·컨텍스트 밖에서는 null(종전 동작). */
export function currentTenant(): TenantContext | null {
  return store.getStore() ?? null;
}

/**
 * 멀티테넌트 경로 전용 — 컨텍스트가 없으면 **던진다.**
 *
 * 왜 기본값으로 때우지 않는가: "모르면 첫 번째 테넌트" 같은 폴백은 조용히 남의 데이터를 준다.
 *  컨텍스트를 잃는 건 배선 버그이고, 배선 버그는 500 으로 드러나야 한다(잘못된 200 보다 낫다).
 */
export function requireTenant(): TenantContext {
  const t = store.getStore();
  if (!t) throw new Error("테넌트 컨텍스트가 없습니다 — 멀티테넌트 경로가 컨텍스트 밖에서 호출됐습니다");
  return t;
}

/** 이 콜체인 동안 테넌트를 고정한다. 중첩되면 안쪽이 이긴다. */
export function withTenant<T>(t: TenantContext, fn: () => T): T {
  return store.run(t, fn);
}

/**
 * 문맥이 없을 때의 열쇠 = db/tenant-column.ts 의 SINGLE_TENANT_ID. 셀프호스트 다중 워크스페이스의 기본 워크스페이스는 문맥 없이도, 이 id 의
 *  문맥으로도 불리므로 둘이 한 벌을 봐야 한다(이 파일은 데이터베이스를 싣지 않으려고 값을 따로 적는다. 같은지는 tenant-scope.test.ts 가 본다).
 */
const SOLO = "00000000-0000-0000-0000-000000000000";
/**
 * 워크스페이스마다 따로 두는 기억. 한 프로세스가 여러 워크스페이스를 맡는 배포가 있으므로, 모듈이 기억하는 값이
 *  워크스페이스마다 다르면(설정 · 정책 · 연결 · 구성원 id 나 이름으로 찾는 것) 모듈 전역 변수(`let` · `Map`) 대신 이것을 쓴다.
 *  `const state = perTenantState(() => ({ … }))` 로 두고 쓰는 자리마다 `state()` 로 꺼낸다. 문맥이 없으면(단일 테넌트 배포 · 부팅) 한 벌이다.
 *  `state.forgetAll()` 은 배포 전체의 일(스키마가 바뀜 등)로 모두가 잊어야 할 때만 쓴다.
 */
export function perTenantState<T>(make: () => T): { (): T; forgetAll(): void } {
  const all = new Map<string, { v: T }>();
  const state = (): T => {
    const id = currentTenant()?.id ?? SOLO;
    let own = all.get(id);
    if (!own) all.set(id, own = { v: make() });
    return own.v;
  };
  return Object.assign(state, { forgetAll: () => all.clear() });
}

// ── 본 테넌트(slug → id) ─────────────────────────────────────────────────────
//  매니지드의 테넌트 id 는 관리 평면(CP)이 요청 머리로 준다 — 게이트웨이는 slug 만으로는 id 를 모른다.
//  인증된 요청(공유 비밀을 통과한 머리)에서 본 짝을 기억해, 다른 워크스페이스의 요청 중에 정해진 워크스페이스의 문맥을 열어야 할 때 쓴다
//  (자동 소환 v2 «우리 키» — v6/recall-v2-platform-key). 판정에는 쓰지 않는다 — 요청의 테넌트는 언제나 그 요청의 머리가 정한다.
const seenTenants = new Map<string, string>();
const SEEN_TENANTS_MAX = 20_000;

/** 인증된 요청의 테넌트를 기억한다. 던지지 않는다. */
export function noteSeenTenant(t: TenantContext | null | undefined): void {
  if (!t?.id || !t.slug || seenTenants.get(t.slug) === t.id) return;
  if (seenTenants.size >= SEEN_TENANTS_MAX) seenTenants.clear();   // 넘치면 비우고 다시 익힌다(요청마다 다시 채워진다)
  seenTenants.set(t.slug, t.id);
}

/** 그 slug 로 본 적 있는 테넌트 — 없으면 null. */
export function seenTenantBySlug(slug: string): TenantContext | null {
  const id = seenTenants.get(slug);
  return id ? { id, slug } : null;
}

/** 시험용 — 기억을 비운다. */
export function resetSeenTenants(): void { seenTenants.clear(); }

// ── 샤드 소속 ───────────────────────────────────────────────────────────────
//
// ★ 왜 지금 넣나: 게이트웨이를 하나로 합치면 "모두가 운명을 공유한다"가 된다. 그걸 줄이는 방법은
//  **복제**(같은 걸 N벌, 아무나 아무 테넌트를 처리)와 **샤딩**(N벌이 각자 정해진 테넌트만) 두 가지인데,
//  복제는 조율 비용이 크다 — 하우스키핑 크론이 둘, 같은 tmux 옵션 쓰기자가 둘, 인메모리 캐시 분기.
//  샤딩은 테넌트마다 담당이 정확히 하나라 그 문제가 **전부 사라지고** blast radius 는 1/N 이 된다.
//
//  그래서 처음부터 "이 게이트웨이가 담당하는 집합" 개념을 넣어 두고, 지금은 그게 '전부'인 샤드
//  하나로 돈다. 나중에 나누는 건 env 를 주는 일이 된다 — 코드에 개념이 없으면 그때 전면 개조가 된다.

/**
 * 이 프로세스가 담당하는 테넌트 집합. 빈 값 = **전부**(단일 샤드 = 기본).
 * 형식: 쉼표로 구분한 slug 목록. 호출 시점에 읽는다(재배포 없이 바꿀 여지를 남긴다).
 */
export function shardTenants(env: NodeJS.ProcessEnv = process.env): Set<string> | null {
  const raw = (env.LIVELY_GATEWAY_SHARD_TENANTS || "").trim();
  if (!raw) return null;
  const set = new Set(raw.split(",").map((s) => s.trim()).filter(Boolean));
  return set.size ? set : null;
}

/** 이 프로세스가 그 테넌트를 담당하는가. 샤드 미설정이면 언제나 참(전부 담당). */
export function ownsTenant(slug: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const shard = shardTenants(env);
  return !shard || shard.has(slug);
}

// ── 요청에서 테넌트 해소 ────────────────────────────────────────────────────
//
// 멀티테넌트 배포에서는 앞단(라우터)이 이미 "이 요청이 누구 것인가"를 안다 — Host 로 찾아서
//  업스트림을 골랐으니까. 그 값을 헤더로 넘겨받으면 게이트웨이가 같은 조회를 두 번 하지 않는다.
//
// ★★ **그 헤더는 앞단에서 왔을 때만 믿는다.** 헤더는 누구나 붙일 수 있다 — 게이트웨이에 직접
//  닿을 수 있는 무엇이든 `x-lvly-tenant: <남의-slug>` 를 보내면 그대로 남의 데이터가 열린다.
//  그래서 **공유 비밀**을 함께 요구한다. 지금은 게이트웨이가 사설 IP·루프백에만 떠 있어서
//  네트워크로도 막히지만, 그 사실에 기대지 않는다 — 포트 노출은 설정 실수 하나로 생기고,
//  그때 인증이 없으면 격리가 통째로 사라진다(라우터를 우회하면 캡 집행도 함께 우회된다).

export const TENANT_HEADER = "x-lvly-tenant";
export const TENANT_ID_HEADER = "x-lvly-tenant-id";
export const TENANT_AUTH_HEADER = "x-lvly-tenant-auth";

export interface TenantResolveResult {
  ok: true;
  tenant: TenantContext;
}
export interface TenantResolveFail {
  ok: false;
  /** "disabled" = 단일 테넌트 배포(멀티테넌트 미설정) → 호출부는 종전 경로로 간다(오류 아님) */
  reason: "disabled" | "unauthenticated" | "missing" | "not-owned";
  detail: string;
}

/**
 * 헤더에서 테넌트를 해소한다(순수 — 헤더 맵과 env 만 본다).
 *
 * `LIVELY_TENANT_HEADER_SECRET` 이 없으면 **멀티테넌트가 꺼진 것**으로 보고 `disabled` 를 준다.
 *  자가호스팅은 이 값을 안 주므로 이 경로 전체가 없는 것과 같다(무회귀).
 *
 * ⚠ 비밀 비교는 길이가 같을 때만 timingSafeEqual 을 쓴다. 길이가 다르면 애초에 불일치이고,
 *  길이 차이로 던지지 않게 먼저 걸러야 한다(그 예외가 500 으로 새면 그것도 정보다).
 */
export function resolveTenantFromHeaders(
  headers: Record<string, string | string[] | undefined>,
  env: NodeJS.ProcessEnv = process.env,
): TenantResolveResult | TenantResolveFail {
  const secret = (env.LIVELY_TENANT_HEADER_SECRET || "").trim();
  if (!secret) return { ok: false, reason: "disabled", detail: "단일 테넌트 배포" };

  const first = (v: string | string[] | undefined): string =>
    (Array.isArray(v) ? v[0] : v) ? String(Array.isArray(v) ? v[0] : v).trim() : "";

  const got = first(headers[TENANT_AUTH_HEADER]);
  if (!got || !constantTimeEqual(got, secret)) {
    return { ok: false, reason: "unauthenticated", detail: "테넌트 헤더 인증 실패" };
  }
  const slug = first(headers[TENANT_HEADER]);
  const id = first(headers[TENANT_ID_HEADER]);
  // slug 형식을 여기서 다시 잰다 — 앞단을 믿더라도 이 값이 로그·소켓 경로·오류 메시지에 실린다.
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug) || !id) {
    return { ok: false, reason: "missing", detail: `테넌트 식별 정보 부족(slug=${slug || "없음"})` };
  }
  if (!ownsTenant(slug, env)) {
    // 샤딩에서 남의 샤드 요청이 온 것 — 앞단의 매핑이 낡았다는 신호다. 조용히 처리하면
    //  두 게이트웨이가 같은 테넌트를 만지게 되므로(크론·tmux 옵션 경합) 명확히 거절한다.
    return { ok: false, reason: "not-owned", detail: `이 게이트웨이의 샤드가 아닙니다: ${slug}` };
  }
  return { ok: true, tenant: { id, slug } };
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * 이 게이트웨이가 **매니지드**로 떠 있는가 — 워크스페이스 축을 CP 가 테넌트로 갖는 배포다(#1437).
 *
 * 판정은 «테넌트 헤더 비밀이 있나» 다: 매니지드에서만 라우터가 서명된 테넌트 헤더를 붙인다.
 *  ⚠ 이 술어는 **한 곳에만 둔다.** 종전엔 workspace-registry.ts 안의 지역 const 였는데,
 *   같은 판정을 두 벌로 두면 한쪽만 고쳐져 갈린다 — #3564 가 정확히 그 종류였다
 *   (한 술어의 두 갈래를 따로 고쳐 반쪽만 나았다).
 */
export function managedMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!(env.LIVELY_TENANT_HEADER_SECRET || "").trim();
}

/**
 * 계정 서버(라이블리의 운영)가 직접 부른 호출이라는 증명(#6830) — 고객이 못 바꾸고 운영이 워크스페이스마다 정하는 값이 이것을 요구한다.
 *  · 테넌트 헤더로는 가를 수 없다: 라우터는 인터넷에서 온 고객의 요청에도 그 헤더를 붙인다.
 *  · 운영 계정의 이름(`admin`)으로도 가를 수 없다: 워크스페이스 관리자는 그 이름으로 토큰을 만들 수 있다(org_token_mint).
 *  그래서 비밀을 아는 쪽만 만들 수 있는 값을 하나 더 받는다(app-front-auth 와 같은 꼴). 만드는 쪽은 lvly-cloud control/src/gwclient.ts — 식을 바꾸면 둘 다 바꾼다.
 *  이름이 x-lvly-tenant 로 시작해, 고객이 지어 보낸 것은 라우터가 지운다.
 */
export const OPERATOR_HEADER = "x-lvly-tenant-operator";
export function operatorProof(secret: string, tenantId: string): string {
  return createHmac("sha256", createHmac("sha256", secret).update("lvly-operator/v1").digest()).update(tenantId).digest("base64url");
}
export function calledByOperator(headers: Record<string, string | string[] | undefined>, tenantId: string | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  const secret = (env.LIVELY_TENANT_HEADER_SECRET || "").trim(), got = headers[OPERATOR_HEADER];
  return !!secret && !!tenantId && typeof got === "string" && constantTimeEqual(got, operatorProof(secret, tenantId));
}
