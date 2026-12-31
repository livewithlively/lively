// 팀 랜딩 온보딩 — 워크스페이스 표시(#6584 · 대표 결정 2026-12-18).
//
//  lvly.io/team 으로 들어와 가입한 워크스페이스에만 서는 온보딩이 있다(가져오기 창 → AI 로그인 → 슬랙 연결 → 슬랙에서 답하는 AI 팀원).
//   그 온보딩은 평소의 가드 몇 개를 건너뛴다(에이전트 스위치 · 기본 팀 에이전트의 바로 확정 · 슬랙 다리 토큰을 조직 금고로 · 첫 인사) — 그래서
//   «이 워크스페이스가 그 랜딩에서 만들어졌나» 는 워크스페이스 안의 누구도 켤 수 없는 값이어야 한다.
//
// ── 값의 자리와 길 ──────────────────────────────────────────────────────────────────────────
//  · 값은 **계정 서버(컨트롤플레인)** 가 쥔다 — 워크스페이스를 만들 때만 정해지고(lvly-cloud workspaces.team_onboarding) 그 뒤 바꾸는 창구가 없다.
//  · 코어는 **묻기만** 한다. 길은 이미 있는 «이 테넌트 자신의 일» 창구 `POST /api/tenant/plan`(공유 비밀 + slug · 계정을 지목하지 않는다 —
//    capabilities/delivery/plan-gate.ts 가 쓰는 그 창구)이고, 그 답에 `team_onboarding: true` 한 칸이 실려 온다.
//  · 코어에는 이 값을 **쓰는 길이 없다** — DB 칸도 · REST 도 · 세션 도구도 없다. 그래서 세션 · 구성원 · 관리자가 켤 수 없다.
//    (계정 서버가 관리자 토큰으로 런타임 설정을 미는 길 — org_runtime_update — 은 쓰지 않았다. 그 길은 워크스페이스 관리자도 똑같이 쓸 수 있다.)
//
// ── 닫힌 쪽으로 틀린다 ───────────────────────────────────────────────────────────────────────
//  · 셀프호스트(계정 서버 없음) · 계정 서버에 못 물음 · 답에 칸이 없음(옛 계정 서버) · 참이 아닌 값 → 전부 «표시 없음».
//  · 계정 서버 주소(허브 주소)는 런타임 설정 한 칸이라 관리자가 바꿀 수 있다(workspace_hub_url). 자기 서버를 가리키게 하고 «참» 을 답하게 하면
//    표시를 스스로 켜는 셈이 된다. 그래서 이 값은 **게이트웨이 환경에 박힌 계정 서버 주소**(LIVELY_LOGIN_REDIRECT_URL — 배포가 넣는다 ·
//    워크스페이스 안에서 못 바꾼다)와 같은 출처일 때만 묻는다. 다르면 묻지 않고 «표시 없음» 이다.
//  · 참은 잠깐 기억한다(그 워크스페이스의 값은 바뀌지 않는다). 거짓도 잠깐만.
//
// ── 다른 워크스페이스를 느리게 하지 않는다 ───────────────────────────────────────────────────
//  이 판정은 세션의 도구 목록을 지을 때마다 불린다(온보딩 도구를 표시가 없는 워크스페이스의 목록에서 빼려고 — capabilities/team-onboarding).
//   그래서 계정 서버가 느리거나 죽었을 때 모든 매니지드 워크스페이스의 세션 시작이 이 물음을 기다리면 안 된다:
//  · 물음의 상한은 1.5초다(플랜 문 — capabilities/delivery/plan-gate — 과 같다).
//  · 못 물었으면 몇 초 동안 «표시 없음» 으로 기억해 그동안 다시 두드리지 않는다. 그 몇 초 동안 온보딩 대상 워크스페이스의 도구는
//    «대상이 아니다» 로 거절된다 — 닫힌 쪽으로 틀리는 것이고, 곧 다시 묻는다.
//  · 같은 워크스페이스의 물음이 겹치면 한 번만 묻고 답을 나눠 쓴다.
//
// ── «대상이 아니다» 와 «못 물었다» 를 나눈다 ─────────────────────────────────────────────────
//  문으로 쓰는 자리(teamOnboardingOn)는 둘 다 닫힘이다. 화면(teamOnboardingMark)은 다르다 — 못 물은 것을 «대상 아님» 으로 받으면
//   팀 온보딩으로 온 사람에게 평소의 가져오기 화면이 서고 되돌아오지 않는다(원준 QA 2026-12-28 «갑자기 뜬금없이 이 화면 나와»). 그래서 못 물었으면 null 을 준다.
//  한 번 받은 답은 다시 못 물어도 그대로 쓴다 — 워크스페이스를 만들 때 정해지고 바뀌지 않는 값이다.
import { logger } from "../../log.js";
import { pushRelayTarget, type PushRelayTarget } from "../../push/relay.js";

export const TEAM_ONBOARDING_PATH = "/api/tenant/plan";
/** 계정 서버의 답에서 읽는 칸 이름 — lvly-cloud tenant-workspace-routes.ts 가 같은 이름으로 싣는다. */
export const TEAM_ONBOARDING_FIELD = "team_onboarding";
export const TEAM_ONBOARDING_ON_TTL_MS = 10 * 60_000;
export const TEAM_ONBOARDING_OFF_TTL_MS = 30_000;
/** 못 물었을 때 다시 묻기까지 — 그동안은 «표시 없음» 이다. */
export const TEAM_ONBOARDING_FAIL_TTL_MS = 5_000;
export const TEAM_ONBOARDING_TIMEOUT_MS = 1_500;
const CACHE_MAX = 2_000;

/** (순수) 계정 서버의 답 → 표시. 칸이 정확히 true 일 때만 켜짐이다(글자 "true" · 1 · 객체는 꺼짐). */
export function teamOnboardingOf(raw: unknown): boolean {
  return !!raw && typeof raw === "object" && !Array.isArray(raw) && (raw as Record<string, unknown>)[TEAM_ONBOARDING_FIELD] === true;
}

/** (순수) 같은 답에 실려 오는 개인용 리브 표시(#6584 — lvly-cloud 의 personal_onboarding). 팀 표시가 있으면 개인용이 아니다. */
export function personalOnboardingOf(raw: unknown): boolean {
  return !!raw && typeof raw === "object" && !Array.isArray(raw) && (raw as Record<string, unknown>).personal_onboarding === true && !teamOnboardingOf(raw);
}

/** (순수) 환경에 박힌 계정 서버 출처 — 없거나 주소 꼴이 아니면 null. */
export function pinnedCpOrigin(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = (env.LIVELY_LOGIN_REDIRECT_URL || "").trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch { return null; }
}

async function askCp(t: PushRelayTarget): Promise<unknown> {
  const res = await fetch(`${t.base}${TEAM_ONBOARDING_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-lively-tenant-auth": t.secret, "x-lively-tenant": t.slug },
    body: "{}",
    signal: AbortSignal.timeout(TEAM_ONBOARDING_TIMEOUT_MS),
  });
  if (!res.ok) throw Object.assign(new Error(`계정 서버 ${TEAM_ONBOARDING_PATH} ${res.status}`), { status: res.status });
  return res.json();
}

export interface TeamOnboardingFlagDeps {
  /** 이 요청의 테넌트로 계정 서버를 부를 재료(매니지드 · 공유 비밀 · slug · 허브 출처). 없으면 null. */
  target: () => Promise<PushRelayTarget | null>;
  /** 계정 서버가 답할 때마다 부른다 — 개인용 리브 표시를 함께 적어 둔다. */
  seen?: (slug: string, raw: unknown) => void;
  /** 환경에 박힌 계정 서버 출처. */
  pinned: () => string | null;
  ask: (t: PushRelayTarget) => Promise<unknown>;
  now: () => number;
}

/** 계정 서버가 답한 표시 — 못 물었으면 null. */
export type TeamOnboardingMark = boolean | null;

export function createTeamOnboardingFlag(d: TeamOnboardingFlagDeps): { on: () => Promise<boolean>; mark: () => Promise<TeamOnboardingMark>; reset: () => void } {
  const cache = new Map<string, { on: TeamOnboardingMark; until: number }>();
  const asking = new Map<string, Promise<TeamOnboardingMark>>();
  const remember = (slug: string, on: TeamOnboardingMark, ttl: number): void => {
    if (cache.size >= CACHE_MAX) cache.clear();
    cache.set(slug, { on, until: d.now() + ttl });
  };
  const mark = async (): Promise<TeamOnboardingMark> => {
    let t: PushRelayTarget | null;
    try { t = await d.target(); } catch { return false; }
    if (!t) return false;                                   // 셀프호스트 · 테넌트 문맥 밖
    const pin = d.pinned();
    if (!pin || pin !== t.base) return false;               // 박힌 주소가 없거나 허브 주소가 다른 곳을 가리킨다 — 묻지 않는다
    const hit = cache.get(t.slug);
    if (hit && d.now() < hit.until) return hit.on;
    const going = asking.get(t.slug);
    if (going) return going;                                // 같은 워크스페이스의 물음이 이미 가 있다 — 그 답을 나눠 쓴다
    const target = t;
    const p = (async (): Promise<TeamOnboardingMark> => {
      try {
        const raw = await d.ask(target);
        d.seen?.(target.slug, raw);
        const on = teamOnboardingOf(raw);
        remember(target.slug, on, on ? TEAM_ONBOARDING_ON_TTL_MS : TEAM_ONBOARDING_OFF_TTL_MS);
        return on;
      } catch (err) {
        //  404 = 이 창구를 모르는 옛 계정 서버 — 경고 없이 꺼짐(보통의 거짓처럼 기억한다).
        const old = (err as { status?: number }).status === 404;
        const last = old ? false : cache.get(target.slug)?.on ?? null;   // 전에 받은 답이 있으면 그 답이다
        if (!old) logger.warn({ err, slug: target.slug, last }, "팀 랜딩 온보딩: 계정 서버에 못 물었다");
        remember(target.slug, last, old ? TEAM_ONBOARDING_OFF_TTL_MS : TEAM_ONBOARDING_FAIL_TTL_MS);
        return last;
      } finally { asking.delete(target.slug); }
    })();
    asking.set(t.slug, p);
    return p;
  };
  return { mark, on: async () => (await mark()) === true, reset: () => { cache.clear(); asking.clear(); } };
}

/** 개인용 리브로 가입한 워크스페이스(slug). 만들 때 정해지고 바뀌지 않는 값이라 한 번 들은 답을 그대로 쓴다. */
const personalSlugs = new Set<string>();
const live = createTeamOnboardingFlag({ target: pushRelayTarget, pinned: () => pinnedCpOrigin(), ask: askCp, now: Date.now,
  seen: (slug, raw) => { if (!personalOnboardingOf(raw)) { personalSlugs.delete(slug); return; } if (personalSlugs.size >= CACHE_MAX) personalSlugs.clear(); personalSlugs.add(slug); } });
let override: (() => Promise<boolean>) | null = null;

/**
 * 이 워크스페이스가 팀 랜딩 온보딩 대상인가 — 계정 서버가 «그렇다» 고 답할 때만 참. **던지지 않는다**(모르면 거짓).
 *  이 값을 문으로 쓰는 자리: 온보딩 도구(capabilities/team-onboarding) · 슬랙 다리 토큰 받기(capabilities/browser-capture) ·
 *  연결 상태의 온보딩 안내(capabilities/connect-status) · 화면의 가져오기 차례(GET /api/ui/me/app-gate).
 */
export function teamOnboardingOn(): Promise<boolean> {
  return override ? override().catch(() => false) : live.on();
}

/** 화면이 읽는 표시 — 못 물었으면 null 이다(화면은 다시 묻는다). 문으로 쓰지 않는다. **던지지 않는다.** */
export function teamOnboardingMark(): Promise<TeamOnboardingMark> {
  return override ? override().catch(() => null) : live.mark();
}

/** 이 워크스페이스가 개인용 리브로 가입해 만든 곳인가 — 앱이 켜질 때 개인용 온보딩 창 자리를 미리 덮는 데 쓴다. 문으로 쓰지 않는다. **던지지 않는다.** */
export async function personalOnboardingMark(): Promise<boolean> {
  await teamOnboardingMark();
  const t = await pushRelayTarget().catch(() => null);
  return !!t && personalSlugs.has(t.slug);
}

/** 시험 자리 — 계정 서버 없이 표시를 정한다(null 이면 되돌린다). 제품 코드는 부르지 않는다. */
export function setTeamOnboardingFlagForTest(f: (() => Promise<boolean>) | null): void {
  override = f;
  live.reset();
}
