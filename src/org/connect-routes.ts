// 외부 앱 연결의 «길» 판정 — 순수(#4970). org_connect_status 가 앱마다 이 표를 돌린다.
//
//  결정(윤상민 2026-10-23): 앱마다 연결할 수 있는 길을 우선순위대로 —
//   A 이미 연결된 길(규칙) → B 라이블리 앱(app) → C 구성원 AI 커넥터(ai) → D 키·토큰(token) → F 밀어 넣기 → E 파일.
//   F·E 는 앱마다 같은 길이라 여기 없다(입구 스킬·화면이 «목록에 없는 앱» 에서 말한다).
//  분기는 배포 방식이 아니라 **길마다 지금 상태** 다. 배포 차이는 B 의 «앱을 누가 쥐나»(heldBy) 하나로만 들어온다 —
//   라이블리가 쥐면(매니지드) 미준비는 «준비 중», 회사가 쥐면(셀프호스트) 미준비는 «앱 등록»(관리자) · «관리자에게 요청».
//  화면과 스킬은 이 결과만 읽는다 — 같은 판정을 두 벌로 두면 한쪽만 고쳐져 갈린다(connect-next.ts 와 같은 이유).
import type { AiConnectorStatus } from "./store/member-ai-connectors.js";

export type RouteKind = "app" | "ai" | "token";
/**
 * 길의 지금 상태.
 *  app: collecting · set_scope · connect · register · ask_admin · preparing
 *  ai: connected · reconnect · connect · off
 *  token: collecting · set_scope · connect · reconnect(저장한 토큰을 앱이 거절했거나 아직 확인하지 못했다 — token_check 가 가른다)
 */
export type RouteState =
  | "collecting" | "set_scope" | "connect" | "register" | "ask_admin" | "preparing"
  | "connected" | "reconnect" | "off";

/**
 * (#5999) ai 길의 제공자 — 어느 AI 계정에 연결해 둔 앱인가. **Claude 길은 이 칸을 싣지 않는다**(칸이 없으면 claude) — 이 칸이 생기기 전의
 *  응답과 글자 하나 다르지 않게(화면 · 잠긴 연결 스킬 · 시험이 그 꼴을 읽는다). 그래서 칸에 실리는 값은 chatgpt 하나다.
 */
export type AiRouteProvider = "chatgpt";

export interface ConnectRoute {
  kind: RouteKind;
  state: RouteState;
  /** ai 길일 때 그 커넥터(Claude) · 앱(ChatGPT)의 앱 키(slack · gmail · notion) — 구글은 지메일만 모은다. */
  ai_app?: string;
  /** 이 길은 연결 확인으로 끝난다. 수집이나 자료 정리 승인을 시작하지 않는다. */
  connection_only?: true;
  /** (#5999) ai 길의 제공자 — 없으면 Claude(AiRouteProvider 머리말). */
  provider?: AiRouteProvider;
  /** 연결해 둔 ChatGPT 앱의 자료를 이 워크스페이스에서 읽고 저장할 수 있다. */
  ai_collect?: true;
  /**
   * 그 길을 시작하기 전에 먼저 할 일 — 화면이 첫 단추를 고르고 스킬이 첫 걸음을 고른다.
   *  claude_login = 서버가 이 사람의 Claude 로그인을 확인하지 못했다(마지막 확인이 not-logged-in · not-claude-ai-login).
   *   Claude 에 커넥터를 연결해도 서버의 수집 실행이 그 로그인으로 읽으므로, 로그인부터 해야 한다.
   *  chatgpt_login = (ChatGPT 길) 이 사람의 Codex 가 ChatGPT 계정으로 로그인돼 있지 않다(마지막 확인이 not-logged-in ·
   *   not-chatgpt-login · api-key-login · login-expired). 라이블리는 그 로그인으로 «ChatGPT 에 무엇을 연결했나» 를 읽는다.
   */
  needs?: "claude_login" | "chatgpt_login";
  /**
   * (#5999 · ChatGPT 길) 그 AI 계정의 웹에서 이 앱을 붙이는 화면 주소 — 업무 앱 표의 실측 값(collect/chatgpt-apps.ts installUrl).
   *  앱의 connect_url(라이블리 화면 주소)과 다른 것이다. 화면 · 연결 스킬은 이 값만 연다(주소를 지어내지 않는다). 잰 적 없는 앱은 칸이 없다.
   */
  ai_connect_url?: string;
  /**
   * off 일 때 왜 — 사람에게 하는 말이 다르다.
   *  blocked = 관리자가 이 길을 껐다(워크스페이스 정책) · unknown = 설정을 지금 못 읽었다(막음으로 읽는다, fail-closed — 정책이든 본인 설정이든) ·
   *  member = (#5999 · 2026-12-14) **이 사람이** 가져오기에서 이 길을 꺼 두었다(me_connect_route_set). 정책이 먼저다 — 관리자가 막은 길은
   *   본인이 껐든 아니든 blocked 다(다시 켜도 쓸 수 없는 길에 «내가 꺼 둔 길 · 다시 켜기» 를 내밀지 않는다).
   */
  off_reason?: OffReason;
  /** (#6921) connected 인데 자료가 모이지 않는 까닭과 사람에게 할 말 — 아웃룩의 Claude 길만(collect/outlook-trouble). */
  trouble?: { code: "mailbox" | "mailbox-unknown" | "stuck"; text: string };
  /**
   * (#5040) collecting 인데 자동 수집이 멈췄다 — 수집기는 켜져 있지만 그 주기 잡이 연속 실패로 자동 정지됐다.
   *  상태는 collecting 그대로 둔다(길 순위·권하는 길은 바뀌지 않는다). 화면과 스킬은 이걸 보고 «모으는 중» 대신 멈춤과
   *  다시 켜기를 말한다 — 앱의 stalled_collectors 가 무엇이 왜 멈췄는지 싣는다.
   */
  stalled?: true;
  /**
   * (#6921 · token 길) reconnect 인 까닭 — rejected=앱이 토큰을 거절했다(새로 넣어야 한다) · unchecked=아직 확인하지 못했다(토큰은 그대로 · 서버가
   *  다시 물어본다). token_note 는 사람에게 할 말(무엇을 어떻게).
   */
  token_check?: "rejected" | "unchecked";
  token_note?: string;
}

export type OffReason = "blocked" | "unknown" | "member";

/**
 * (#5999 · 2026-12-14) 이 사람이 이 길을 꺼 두었나 — true = 껐다 · "unknown" = 그 설정을 지금 못 읽었다(막음으로 읽는다 — 집행과 같은 쪽:
 *  담당 판정도 못 읽으면 그 사람 계정으로 모으지 않는다) · false · 생략 = 켜 둠(종전).
 */
export type MemberOff = boolean | "unknown";

/** (#6921) 연결 확인까지만 하는 AI 길 — true = 두 AI 모두 · "chatgpt" = ChatGPT 길만(Claude 길로는 모은다). */
export type ConnectionOnly = true | "chatgpt";
export const connectionOnlyFor = (only: ConnectionOnly | undefined, provider: "claude" | "chatgpt"): boolean => only === true || only === provider;

export interface AppRouteFacts {
  connectionOnly?: ConnectionOnly;
  /** B — 라이블리 앱(OAuth 앱으로 공식 API). 없는 앱은 생략. */
  app?: {
    /** 앱 등록이 끝났는가(매니지드 = 라이블리 클라우드가 쥔 앱 · 셀프호스트 = 금고에 회사 앱). */
    ready: boolean;
    /** 그 앱을 누가 쥐나 — lively(매니지드) | workspace(셀프호스트). 배포 차이는 여기 하나로만 들어온다. */
    heldBy: "lively" | "workspace";
    /** 이 사람이 회사 앱을 등록할 수 있는가. */
    canRegister: boolean;
    /** 이 사람이 수집을 켜고 범위를 정할 수 있는가. */
    canCollect: boolean;
    /** 이 사람이(그 앱이 워크스페이스 단위 연결이면 워크스페이스가) 이 길로 연결했는가. */
    meConnected: boolean;
    /** 이 길로 이미 모으고 있는가(누구의 연결이든). */
    collecting: boolean;
  };
  /** C — 구성원 Claude 커넥터. 없는 앱은 생략. */
  ai?: {
    aiApp: string;
    /** 워크스페이스 정책 — allowed 가 아니면(못 읽음 포함) 쓰지 않는다(fail-closed, T6). */
    policy: "allowed" | "blocked" | "unknown";
    /** 이 사람의 그 커넥터 상태. 기록이 없거나 못 읽었으면 null. */
    mine: AiConnectorStatus | null;
    /** 서버에서 이 사람의 Claude 로그인 — 마지막 확인 기준. false = 로그인이 없다 · null = 모른다(확인한 적 없음 · 다른 사유로 실패). */
    login?: boolean | null;
    /** (#5999) 이 사람이 이 앱의 «Claude 계정으로 모으기» 를 꺼 두었나(MemberOff). */
    memberOff?: MemberOff;
  };
  /**
   * (#5999) C′ — 구성원 ChatGPT 계정에 연결해 둔 앱. **출시 스위치가 켜진 워크스페이스의, ChatGPT 길을 여는 앱에만** 온다 —
   *  그 밖에는 생략이고 길 자체가 나가지 않는다(스위치가 꺼진 워크스페이스의 응답은 이 길이 생기기 전과 같다).
   */
  chatgpt?: {
    aiApp: string;
    /** 워크스페이스 정책(구성원 AI 계정 커넥터 — 두 제공자가 한 칸이다). allowed 가 아니면 쓰지 않는다(fail-closed). */
    policy: "allowed" | "blocked" | "unknown";
    /** 이 사람의 chatgpt 기록에서 그 앱의 상태. 기록이 없거나 못 읽었으면 null. */
    mine: AiConnectorStatus | null;
    /** 이 사람의 Codex 가 ChatGPT 계정으로 로그인돼 있나 — 마지막 확인 기준. false = 아니다 · null = 모른다. */
    login?: boolean | null;
    /** ChatGPT 웹에서 그 앱을 붙이는 화면 주소(잰 앱만). */
    connectUrl?: string | null;
    canRead?: boolean;
    collecting?: boolean;
    /** (#5999) 이 사람이 이 앱의 «ChatGPT 계정으로 모으기» 를 꺼 두었나(MemberOff) — Claude 길과 따로 끈다. */
    memberOff?: MemberOff;
  };
  /** D — 개인 토큰·API 키. 없는 앱은 생략. */
  token?: {
    canCollect: boolean;
    meConnected: boolean;
    collecting: boolean;
    /** (#6921) 저장한 토큰을 연결로 세지 않는 까닭. 없으면 null · 생략. */
    check?: { state: "rejected" | "unchecked"; message: string } | null;
  };
}

export function appRouteState(f: NonNullable<AppRouteFacts["app"]>): RouteState {
  if (!f.ready) {
    if (f.heldBy === "lively") return "preparing";        // 앱 키는 라이블리 클라우드가 쥔다 — 구성원에게 «앱을 등록하세요» 를 내밀지 않는다
    return f.canRegister ? "register" : "ask_admin";
  }
  if (f.collecting) return "collecting";                  // 팀 수집기는 켠 한 사람의 연결로 돈다 — 다른 사람이 다시 연결할 필요가 없다
  if (!f.meConnected) return "connect";
  return f.canCollect ? "set_scope" : "ask_admin";
}

/**
 * (#5999) `ai` 길이 꺼진 까닭 — 켜져 있으면 null. **순서가 뜻이다**: 워크스페이스 정책(막음 → 못 읽음)이 본인 설정보다 먼저다.
 *  본인 설정을 못 읽은 것도 unknown 이다 — «내가 껐다» 고도 «관리자가 껐다» 고도 말하지 않는다.
 */
export function aiOffReason(f: { policy: "allowed" | "blocked" | "unknown"; memberOff?: MemberOff }): OffReason | null {
  if (f.policy === "blocked") return "blocked";
  if (f.policy !== "allowed") return "unknown";
  if (f.memberOff === "unknown") return "unknown";
  return f.memberOff === true ? "member" : null;
}

export function aiRouteState(f: NonNullable<AppRouteFacts["ai"]>): RouteState {
  if (aiOffReason(f)) return "off";
  if (f.mine === "connected") return "connected";
  if (f.mine === "needs-auth" || f.mine === "failed") return "reconnect";
  return "connect";                                       // 없음 · 끊음 · 아직 모름 — 권해도 해롭지 않다(사람이 Claude 에서 연결하면 다음 확인에 보인다)
}

export function chatgptRouteState(f: NonNullable<AppRouteFacts["chatgpt"]>): RouteState {
  const state = aiRouteState({ aiApp: f.aiApp, policy: f.policy, mine: f.mine, memberOff: f.memberOff });
  return state === "connected" && f.canRead && f.collecting ? "collecting" : state;
}

/**
 * (#5999) ChatGPT 길 한 줄. Claude 길과 같은 칸 규칙이다 — 연결이 필요한 때만 로그인을 먼저 말하고, off 에는 왜를 싣는다.
 *  화면 주소는 쓰지 않는 길(off)에만 싣지 않는다 — 열 일이 없는 주소를 주지 않는다. 연결됨에는 싣는다(다시 붙이거나 살펴볼 때 같은 화면이다).
 */
export function chatgptRoute(f: NonNullable<AppRouteFacts["chatgpt"]>): ConnectRoute {
  const state = chatgptRouteState(f);
  const acts = state === "connect" || state === "reconnect";
  return {
    kind: "ai", provider: "chatgpt", state, ai_app: f.aiApp,
    ...(f.canRead ? { ai_collect: true as const } : {}),
    ...(acts && f.login === false ? { needs: "chatgpt_login" as const } : {}),
    ...(state === "off" ? { off_reason: aiOffReason(f) ?? "unknown" } : {}),
    ...(state !== "off" && f.connectUrl ? { ai_connect_url: f.connectUrl } : {}),
  };
}

export function tokenRouteState(f: NonNullable<AppRouteFacts["token"]>): RouteState {
  if (f.collecting) return "collecting";
  if (f.check) return "reconnect";                        // 토큰은 있는데 앱이 받지 않았다 · 아직 모른다 — «연결됨» 이라 하지 않는다(#6921)
  if (!f.meConnected) return "connect";
  return f.canCollect ? "set_scope" : "ask_admin";
}

/**
 * 막힌 길 — 권하지 않는 상태(남이 해야 하거나 꺼져 있다).
 *  (#5999) 본인이 꺼 둔 길(off · member)도 여기다 — 다시 켤 수는 있지만, 꺼 둔 길을 «권하는 길» 로 되돌려 내밀지 않는다(끈 데엔 이유가 있다).
 */
const BLOCKED: ReadonlySet<RouteState> = new Set(["ask_admin", "preparing", "off"]);
/** 이미 연결된 길 — 다시 연결하라고 하지 않는다(A 규칙). */
const LINKED: ReadonlySet<RouteState> = new Set(["connected", "set_scope", "reconnect"]);
/** 이 사람이 지금 할 수 있는 새 연결. */
const ACTIONABLE: ReadonlySet<RouteState> = new Set(["connect", "register"]);

/**
 * (#5999 결정 6 · 윤상민 2026-12-09) **구성원 토큰 길은 한 사람에게 하나만 보인다.**
 *  라이블리 앱(app)과 개인 토큰(token)은 발급 절차만 다르고 발급 뒤는 같은 «구성원 토큰» 이다 — 둘을 선택지로 내밀면 사람은
 *  차이를 모른 채 골라야 한다. 그래서 앱마다 지금 쓸 수 있는 것 중 앞선 것 하나만 길 목록에 싣는다(우선순위 app → token).
 *  Claude 커넥터(ai)는 구성원 토큰이 아니라 «구성원 Claude 계정» 이라 따로 남는다.
 *
 *  고르는 순서:
 *   1. 이미 쓰는 길(모으는 중 · 연결됨) — 돌고 있는 연결을 다른 길로 갈아타라고 하지 않는다. 설정보다도 앞선다.
 *   2. 워크스페이스가 정한 길(pref) — 관리자가 앱마다 바꿀 수 있다(org_connect_route_set). 그 앱에 없는 길이면 무시.
 *      그 길이 이 사람에게 **막혀 있으면**(관리자가 먼저 · 준비 중) 따르지 않는다 — 정해 둔 길 하나만 내밀면 그 사람은
 *      아무것도 못 한다(격리 리뷰 2026-12-10 N4). 길이 열리면 그때부터 그 길이 보인다.
 *   3. 이 사람이 지금 시작할 수 있는 첫 길(연결 · 앱 등록).
 *   4. 전부 막혔으면 첫 길 — 막힌 사정을 말하려고.
 */
export type MemberTokenRoute = "app" | "token";
const MEMBER_TOKEN: ReadonlySet<RouteKind> = new Set<RouteKind>(["app", "token"]);
export function isMemberTokenRoute(v: unknown): v is MemberTokenRoute { return v === "app" || v === "token"; }

export function pickMemberTokenRoute(routes: readonly ConnectRoute[], pref?: MemberTokenRoute | null): ConnectRoute | null {
  const mine = routes.filter((r) => MEMBER_TOKEN.has(r.kind));
  if (!mine.length) return null;
  return mine.find((r) => r.state === "collecting")
    ?? mine.find((r) => LINKED.has(r.state))
    ?? (pref ? mine.find((r) => r.kind === pref && !BLOCKED.has(r.state)) : undefined)
    ?? mine.find((r) => !BLOCKED.has(r.state))
    ?? mine[0]!;
}

export interface RoutesDecision {
  /** 보이는 길 — 구성원 토큰 길 하나(있으면) + Claude 커넥터(있으면) + ChatGPT 길(열려 있으면 · 늘 맨 뒤). 우선순위 순서. */
  routes: ConnectRoute[];
  /** 보이지 않는 구성원 토큰 길 — 선택지로 내밀지 않는다. 사실 기록용(진단 · 관리자 설정 칸). */
  hidden: ConnectRoute[];
  /** 이 앱이 가진 구성원 토큰 길의 종류(우선순위 순서) — 둘 이상이면 관리자가 어느 길을 쓸지 정할 수 있다. */
  member_token_kinds: MemberTokenRoute[];
  /** 권하는 길 — routes 의 자리. 길이 하나도 없으면 -1. */
  recommended: number;
  /** 권하는 길보다 앞에 있는 막힌 길들(자리) — «관리자에게 요청» · «라이블리가 준비 중» 을 함께 말하려고. */
  blocked_before: number[];
}

/**
 * 앱 하나의 길 목록과 권하는 길.
 *  1. 수집 중인 길(앞의 것) — 같은 자료를 두 길로 겹쳐 모으지 않는다(T9 수집 단위 표: 라이블리 수집기가 1순위).
 *  2. 이미 연결된 길(앞의 것) — A 규칙.
 *  3. 이 사람이 지금 할 수 있는 길(앞의 것).
 *  4. 모두 막혔으면 첫 길 — 막힌 사정을 말하려고.
 */
export function decideRoutes(f: AppRouteFacts, opts: { pref?: MemberTokenRoute | null } = {}): RoutesDecision {
  const all: ConnectRoute[] = [];
  const routes = all;   // 아래에서 길을 다 모은 뒤 보이는 것만 추린다
  if (f.app) routes.push({ kind: "app", state: appRouteState(f.app) });
  if (f.ai) {
    const state = aiRouteState(f.ai);
    //  연결이 필요한 때만 로그인을 먼저 말한다 — 이미 «연결됨» 이면 그 기록이 앞선 확인이어도 사람에게 할 일을 늘리지 않는다.
    const needs = (state === "connect" || state === "reconnect") && f.ai.login === false ? { needs: "claude_login" as const } : {};
    const off = state === "off" ? { off_reason: aiOffReason(f.ai) ?? "unknown" } : {};
    routes.push({ kind: "ai", state, ai_app: f.ai.aiApp, ...(connectionOnlyFor(f.connectionOnly, "claude") ? { connection_only: true as const } : {}), ...needs, ...off });
  }
  if (f.token) {
    const state = tokenRouteState(f.token);
    all.push({ kind: "token", state, ...(state === "reconnect" && f.token.check ? { token_check: f.token.check.state, token_note: f.token.check.message } : {}) });
  }
  const member_token_kinds = all.filter((r) => MEMBER_TOKEN.has(r.kind)).map((r) => r.kind as MemberTokenRoute);
  const picked = pickMemberTokenRoute(all, opts.pref ?? null);
  const shown = all.filter((r) => !MEMBER_TOKEN.has(r.kind) || r === picked);
  const hidden = all.filter((r) => MEMBER_TOKEN.has(r.kind) && r !== picked);
  // ChatGPT로 수집하지 않는 앱도 그 연결을 권하는 길에 넣는다. 한쪽이 꺼져도 다른 쪽을 고를 수 있다.
  if (connectionOnlyFor(f.connectionOnly, "chatgpt") && f.chatgpt) {
    shown.push({ ...chatgptRoute(f.chatgpt), connection_only: true });
    return { ...recommend(shown), hidden, member_token_kinds };
  }
  const d = { ...recommend(shown), hidden, member_token_kinds };
  // 이미 맡아 모으는 ChatGPT 경로만 권하는 경로 계산에 넣는다.
  if (f.chatgpt) {
    const route = chatgptRoute(f.chatgpt);
    d.routes = [...d.routes, route];
    if (route.state === "collecting") Object.assign(d, recommend(d.routes));
  }
  return d;
}

function recommend(routes: ConnectRoute[]): Pick<RoutesDecision, "routes" | "recommended" | "blocked_before"> {
  if (!routes.length) return { routes, recommended: -1, blocked_before: [] };
  const first = (pred: (r: ConnectRoute) => boolean): number => routes.findIndex(pred);
  let rec = first((r) => r.state === "collecting");
  // 어느 AI도 수집하지 않는 앱은 두 계정 중 하나만 다시 인증해야 할 때 이미 연결된 쪽을 먼저 표시한다. 모으는 길이 있으면 그 길의 다시 로그인이 먼저다.
  if (rec < 0 && routes.some(r => r.connection_only) && !routes.some(r => r.kind === "ai" && !r.connection_only)) rec = first(r => r.state === "connected" || r.state === "set_scope");
  if (rec < 0) rec = first((r) => LINKED.has(r.state));
  if (rec < 0) rec = first((r) => ACTIONABLE.has(r.state));
  if (rec < 0) rec = 0;
  const blocked_before = routes.slice(0, rec).map((r, i) => (BLOCKED.has(r.state) ? i : -1)).filter((i) => i >= 0);
  return { routes, recommended: rec, blocked_before };
}
