// connect-autostart.ts — 연결을 허용하면 기본 범위로 수집을 바로 켠다(#5999 · 2026-12-12 상민 «기본 범위로 바로 수집 켜기로 가»).
//
// ── 왜 ───────────────────────────────────────────────────────────────────────────────
//  종전: 사람이 로그인 · 허용을 끝내도 수집은 꺼진 채였다(상태 «범위 정하기»). 연결 AI 가 범위를 정해 켜 주거나 사람이 상세 화면의
//  토글을 한 번 더 눌러야 했다 — 앱을 여럿 연결하면 AI 가 앱마다 차례로 도는 시간이 그대로 기다림이 됐다.
//  이제: 허용이 저장되는 순간(자격 계층의 고리 — org/credentials/oauth-broker.ts onAppConnected) 서버가 그 사람의 수집을 **기본 범위
//  (그 연결이 볼 수 있는 전부)** 로 켠다. 로그인형 앱(슬랙 · 리니어 · 깃허브 · 구글 · 아웃룩)은 AI 없이 로그인만으로 끝난다. 범위를
//  좁히고 싶으면 켜진 뒤 상세 화면이나 AI 로 바꾼다. (노션은 종전부터 같은 방식이다 — capabilities/notion-connect.ts.)
//
// ── 지키는 것 ─────────────────────────────────────────────────────────────────────────
//  ① **새 수집기만 만든다.** 그 사람의 그 앱 수집기가 이미 있으면(켜졌든 꺼졌든) 손대지 않는다 — 사람이 꺼 둔 수집을 재연결이
//     되살리면 안 되고, 정해 둔 범위를 «전체» 로 되돌려도 안 된다(노션 고리와 같은 규약 · 상민 2026-12-10 «배포로 바뀌면 안 된다»).
//  ② **권한을 넓히지 않는다.** 수집 켜기는 워크스페이스 관리 권한(canManageWorkspace — 수집 · 증류 고치기)이 있는 사람만 할 수
//     있다. 그 권한이 없는 사람의 연결은 종전처럼 연결만 저장된다(상태 «관리자에게 부탁»).
//  ③ **메일은 주인에게만 보일 때만.** 지메일 · 아웃룩의 새 수집은 단위 관리라 메일함이 «나만» 이지만, 워크스페이스가 자료 공개범위를
//     적용하지 않으면 모두에게 보인다. 그 워크스페이스에서는 메일을 저절로 켜지 않는다(사람이 알고 켜는 종전 길로 남긴다).
//  ④ 켜기는 **사람이 토글로 켤 때와 같은 처리**(각 앱의 `_set` 기능)를 그 사람의 주체로 부른다 — 수집기 꼴 · 단위 관리 · 기본 증류기
//     준비가 한 곳에서만 정해진다.
//
//  이 파일은 판정(순수)과 흐름만 담는다 — 실제 의존(구성원 · 상태 · 켜기)은 connect-autostart-wire.ts 가 꽂는다(시험이 가볍게).
import type { LivelyUser } from "../context.js";
import type { ConnectedApp } from "../org/credentials/oauth-broker.js";

/**
 * 무슨 일이 있었나.
 *  started 켰다 · kept 이미 수집기가 있어 그대로 뒀다 · mail-open 메일인데 공개범위를 적용하지 않는 워크스페이스라 켜지 않았다 ·
 *  no-member 구성원을 못 찾았다 · no-permission 수집을 켤 권한이 없다 · not-connected 켜려 했는데 자격이 없다고 한다 ·
 *  needs-scope 범위가 꼭 필요한 앱이다 · nothing 켤 것이 없다(허용한 범위에 모을 것이 없다) · refused 켜기가 그 밖의 이유로 거절됐다.
 */
export type AutostartOutcome =
  | "started" | "kept" | "mail-open" | "no-member" | "no-permission" | "not-connected" | "needs-scope" | "nothing" | "refused";

/** 켤 입력 또는 켜지 않는 까닭. */
export type AutostartPlan = { input: Record<string, unknown> } | { skip: AutostartOutcome };

/**
 * (순수) 이 구성원의 연결로 수집을 켜도 되는 사람인가 — **활성인 사람 구성원**만(웹 로그인이 받아 주는 사람과 같은 조건).
 *  허용 화면을 열어 둔 사이(서명 state 10분)에 비활성이 된 사람 · 사람이 아닌 구성원(에이전트 등)의 연결로는 켜지 않는다.
 */
export function eligibleMember(m: { state?: unknown; kind?: unknown } | null | undefined): boolean {
  return !!m && m.state === "active" && m.kind === "human";
}

/**
 * (순수) 메일을 저절로 켜도 되나 — 워크스페이스가 자료 공개범위를 적용하고(visibilityOn) **메일함의 주인을 안다**(구성원 이메일).
 *  주인을 모르는 메일함은 단위(«나만»)에 잇지 못해 수집기 쪽 정책(기본 열림)으로 저장될 수 있다 — 그 경우는 사람이 알고 켜게 둔다.
 */
export function mailAllowed(visibilityOn: boolean, email: unknown): boolean {
  return visibilityOn && typeof email === "string" && email.trim().length > 0;
}

/** (순수) 구성원 토큰 앱(리니어 · 깃허브 · 아웃룩) — 내 수집기가 없을 때만 기본 범위로. mail 이면 공개범위가 적용될 때만. */
export function memberAppPlan(state: { collector_id: number | null } | null | undefined, o: { mail: boolean; mailOk: boolean }): AutostartPlan {
  //  상태를 못 읽었거나 꼴이 다르면(collector_id 칸이 없다) 켜지 않는다 — «수집기가 없다» 로 읽어 늘 켜는 쪽으로 틀어지지 않게.
  if (!state || !("collector_id" in state)) return { skip: "refused" };
  if (state.collector_id != null) return { skip: "kept" };
  if (o.mail && !o.mailOk) return { skip: "mail-open" };
  return { input: { enabled: true } };
}

/**
 * (순수) 슬랙 — 내 공개 채널 수집기가 없을 때만. 채널은 넣지 않는다(비면 전체 · 이미 정해 둔 봇 채널을 건드리지 않는다).
 *  봇 수집기(워크스페이스에 하나)는 아직 없을 때만 함께 만든다 — 이미 있으면(관리자가 꺼 뒀을 수도 있다) 손대지 않는다.
 */
export function slackPlan(state: { search: { collector_id: number | null }; bot: { collector_id: number | null } }): AutostartPlan {
  if (state.search.collector_id != null) return { skip: "kept" };
  return { input: { enabled: true, bot: state.bot.collector_id == null } };
}

/**
 * (순수) 구글 — 허용한 범위가 닿고(scope_ok) 지금 파는(offered) 서비스 중 **내 수집기가 없는 것**만 새로 켠다.
 *  구글의 켜기는 «켜 둘 전체 목록» 을 받는다(빠진 것은 끈다) — 그래서 지금 켜져 있는 것을 함께 실어 그대로 둔다. 꺼 둔 것은 싣지 않는다
 *  (꺼진 채로 남는다). 지메일과 캘린더(#6921)는 공개범위가 적용될 때만 새로 켠다.
 */
export function googlePlan(
  state: { collectors: ReadonlyArray<{ service: string; enabled: boolean; collector_id: number | null; scope_ok: boolean; offered: boolean }> },
  o: { mailOk: boolean },
): AutostartPlan {
  const reach = state.collectors.filter((c) => c.collector_id == null && c.scope_ok && c.offered);
  const fresh = reach.filter((c) => c.service === "drive" || o.mailOk);
  if (!fresh.length) {
    if (reach.length) return { skip: "mail-open" };   // 닿는 것이 메일 · 일정뿐인데 켤 수 없는 워크스페이스
    return { skip: state.collectors.some((c) => c.collector_id != null) ? "kept" : "nothing" };
  }
  const keep = state.collectors.filter((c) => c.enabled && c.collector_id != null).map((c) => c.service);
  return { input: { enabled: true, services: [...new Set([...keep, ...fresh.map((c) => c.service)])] } };
}

/** (순수) 켜기 응답 → 결과. 각 앱의 `_set` 은 ok:true+enabled:true 로 켰다고 하고, 못 켜면 needs_connect · needs_scope 를 싣는다. */
export function outcomeOfEnable(r: unknown): AutostartOutcome {
  const o = (r && typeof r === "object" ? r : {}) as { kept?: boolean; ok?: unknown; enabled?: unknown; needs_connect?: unknown; needs_scope?: unknown };
  if (o.kept === true) return "kept";
  if (o.needs_connect === true) return "not-connected";
  if (o.needs_scope === true) return "needs-scope";
  return o.ok === true && o.enabled === true ? "started" : "refused";
}

/** 앱 하나의 창구 — 계획(상태를 읽어 켤 입력을 정한다)과 켜기(그 사람의 주체로 `_set` 을 부른다). */
export interface AutostartApp {
  plan(user: LivelyUser, o: { mailOk: boolean }): Promise<AutostartPlan>;
  enable(user: LivelyUser, input: Record<string, unknown>): Promise<unknown>;
}

export interface AutostartDeps {
  /** 구성원 id → 그 사람의 주체(웹 로그인과 같은 권한). 없는 구성원이면 null. */
  principal(memberId: string): Promise<LivelyUser | null>;
  /** 이 사람이 수집을 켤 수 있나(워크스페이스 관리 권한). */
  canCollect(user: LivelyUser): boolean;
  /** 이 워크스페이스가 자료 공개범위를 적용하나 — 메일을 저절로 켜도 되는지의 근거. */
  visibilityOn(): Promise<boolean>;
  apps: Record<ConnectedApp, AutostartApp>;
}

export interface AutostartResult { app: ConnectedApp; member: string; outcome: AutostartOutcome }

/**
 * 연결이 저장된 직후 한 번 — 그 사람의 그 앱 수집을 기본 범위로 켠다(위 «지키는 것»).
 *  던지지 않는 쪽이 기본이지만, 의존이 던지면 그대로 올린다 — 부른 쪽(oauth-broker fireAppConnected)이 삼키고 로그로 남긴다
 *  (연결 저장은 이미 끝났다).
 */
export const AUTOSTART_TIMEOUT_MS = 8_000;

/**
 * (순수에 가까움) 일을 시간 안에 끝내거나 «아직» 으로 돌아온다 — 연결 콜백(사람이 보는 «연결됐어요» 화면 · 매니지드 중계의 응답)이
 *  수집 켜기를 한없이 기다리지 않게. 시간이 지나도 일은 뒤에서 끝까지 간다(저장은 이미 끝났다) — 결과만 기다리지 않는다.
 */
export async function withinTime<T>(work: Promise<T>, ms: number): Promise<{ done: true; value: T } | { done: false }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ done: false }>((res) => { timer = setTimeout(() => res({ done: false }), ms); });
  try { return await Promise.race([work.then((value) => ({ done: true as const, value })), late]); }
  finally { if (timer) clearTimeout(timer); }
}

export async function autostartCollect(app: ConnectedApp, memberId: string, d: AutostartDeps): Promise<AutostartResult> {
  const done = (outcome: AutostartOutcome): AutostartResult => ({ app, member: memberId, outcome });
  const user = await d.principal(memberId);
  if (!user) return done("no-member");
  if (!d.canCollect(user)) return done("no-permission");
  const plan = await d.apps[app].plan(user, { mailOk: mailAllowed(await d.visibilityOn(), user.email) });
  if ("skip" in plan) return done(plan.skip);
  return done(outcomeOfEnable(await d.apps[app].enable(user, plan.input)));
}
