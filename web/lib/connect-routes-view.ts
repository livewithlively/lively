// connect-routes-view.ts — [외부 앱 연결] 화면이 앱마다 «어떻게 연결돼 있나 · 내가 할 다음 걸음» 을 말하는 잣대 (#4970).
//
//  판정은 서버가 한다 — org_connect_status 의 routes(길과 상태) · recommended(권하는 길) · blocked_before(그 앞의 막힌 길)
//   (src/org/connect-routes.ts). 이 파일은 그 결과를 **사람 말과 단추 글 하나**로 옮길 뿐이다. 화면이 길을 다시 판정하면
//   스킬(AI)과 화면이 서로 다른 길을 권하게 된다.
//  비개발자가 혼자 끝까지 가는 것이 기준이다(상민님 2026-10-23) — 줄마다 «지금 할 일» 이 하나만 먼저 보인다.
//
//  ⚠ 이 파일은 DOM 을 모른다 — 말만 정한다(그래서 scripts/connect-routes-view.test.mjs 가 표를 돈다).
import { appLabel } from './claude-connectors.js';
import { AI_BRAND } from './ai-logos.js';

export type RouteKind = 'app' | 'ai' | 'token';
export type RouteState =
  | 'collecting' | 'set_scope' | 'connect' | 'register' | 'ask_admin' | 'preparing'
  | 'connected' | 'reconnect' | 'off';

/**
 * stalled — (#5040) collecting 인데 자동 수집이 연속 실패로 멈췄다(서버 org/connect-routes.ts). «모으는 중» 이라 말하지 않는다.
 * provider — (#5999) ai 길의 제공자. 없으면 Claude · 'chatgpt' 면 구성원 ChatGPT 계정에 연결해 둔 앱의 길(켜진 워크스페이스에서만 온다).
 * ai_connect_url — (ChatGPT 길) ChatGPT 웹에서 그 앱을 붙이는 화면 주소(서버가 준 것만 연다 · 없을 수 있다).
 * trouble — (#6921) 연결은 됐는데 자료가 모이지 않는 까닭. 서버가 사람에게 할 말(text)까지 준다.
 * off_reason — 꺼진 길의 까닭. blocked = 관리자가 끔 · unknown = 설정을 못 읽음 · member = (#5999 · 2026-12-14) **내가** 꺼 둠(다시 켤 수 있다).
 */
export interface RouteIn {
  kind: RouteKind; state: RouteState; ai_app?: string; connection_only?: boolean; provider?: 'chatgpt'; ai_collect?: true; needs?: 'claude_login' | 'chatgpt_login';
  off_reason?: 'blocked' | 'unknown' | 'member'; stalled?: true; ai_connect_url?: string;
  /** (#6921) 토큰 길이 reconnect 인 까닭 — 앱이 거절함 · 아직 확인하지 못함. token_note 는 서버가 준 한 문장(무엇을 어떻게). */
  token_check?: TokenCheckIn; token_note?: string;
  trouble?: { code: 'mailbox' | 'mailbox-unknown' | 'stuck'; text: string };
}
export type TokenCheckIn = 'rejected' | 'unchecked';
/** 저장했지만 연결로 세지 않는 토큰의 말과 단추 — 목록 · 상세 · 온보딩 · [나] 창이 같은 말을 쓴다. */
export const TOKEN_CHECK_WORD: Readonly<Record<TokenCheckIn, { word: string; button: string }>> = {
  rejected: { word: '토큰을 다시 입력해 주세요', button: '토큰 다시 넣기' },
  unchecked: { word: '아직 확인하지 못했어요', button: '다시 확인' },
};
/** 토큰 칸의 meta(서버 credentials/token-check.ts 가 적는다)에서 — 연결로 세는 토큰이면 null. */
export function tokenCheckOf(meta: unknown): TokenCheckIn | null {
  const st = (meta as { token_check?: { state?: unknown } } | null | undefined)?.token_check?.state;
  return st === 'rejected' || st === 'unchecked' ? st : null;
}

export interface RegistrationIn {
  who: string; minutes: number; what: string;
  missing: string[];
  steps: Array<{ text: string; link?: { label: string; kind: 'url'; url: string } | { label: string; kind: 'slack_manifest' }; copy?: { what: string; value: string | null } }>;
  fields: Array<{ key: string; label: string; secret: boolean; file?: boolean; optional?: boolean; hint?: string }>;
  notes: string[];
}

/** (#5999 결정 6) 구성원 토큰 길이 둘 이상인 앱에서 관리자가 어느 길로 연결할지 정하는 칸의 사실(서버 org_connect_status.route_choice). */
export interface RouteChoiceIn { kinds: Array<'app' | 'token'>; pref: 'app' | 'token' | null; can_set: boolean }

export interface ConnectAppIn {
  app: string;
  label: string;
  route_choice?: RouteChoiceIn | null;
  app_ready: boolean | null;
  routes: RouteIn[] | null;
  recommended: number | null;
  blocked_before: number[] | null;
  registration?: RegistrationIn | null;
  /** (#5999 결정 4) 이 사람이 «AI 가 내 계정으로 직접 사용» 을 켜 두었나 — 없으면 켜짐. */
  tools_on?: boolean;
  /** (#6921) AI 가 직접 쓰려면 허용이 한 번 더 필요한 앱(노션 · 리니어)의 그 허용 — 없거나 null 이면 따로 할 것이 없다. */
  direct_use?: { server: string; connected: boolean; tools: number } | null;
  error?: string;
}

/** 목록 묶음 — 연결됨 · 정할 것이 남음 · 바로 연결할 수 있음 · 준비가 필요함 · 못 읽음. */
export type RowBucket = 'on' | 'half' | 'off' | 'soon' | 'err';

export interface RowView {
  /** 줄 말 — «어떻게 연결돼 있나» 한 마디. */
  word: string;
  /** 다음 걸음 글(없으면 null — 줄 끝의 «›» 만). 줄 전체가 그 앱 상세로 가고, 걸음은 상세의 «연결하는 길» 이 이끈다. */
  button: string | null;
  bucket: RowBucket;
  /** 연결은 끝났고 사용자가 수집을 켤 수 있다. */
  collectionOff?: true;
  /** (#6921) 토큰은 저장돼 있지만 앱이 거절했거나 아직 확인하지 못했다. */
  tokenCheck?: TokenCheckIn;
  /** 권하는 길보다 앞의 막힌 길 — 한 줄(없으면 null). «더 좋은 길이 왜 아닌가» 를 말한다. */
  blockedNote: string | null;
}

export const ROUTE_NAME: Readonly<Record<RouteKind, string>> = { app: '라이블리 앱', ai: 'Claude 커넥터', token: '개인 토큰' };

/** (#5999) ChatGPT 길인가 — ai 길이고 제공자가 chatgpt. Claude 길은 제공자 칸이 없다. */
export function isChatgptRoute(r: { kind: string; provider?: string | null } | null | undefined): boolean {
  return !!r && r.kind === 'ai' && r.provider === 'chatgpt';
}
/** 그 길의 AI 이름 — 사람이 아는 이름(Claude · ChatGPT). 실행 프로그램 이름(Codex)을 화면에 내지 않는다. */
export function aiBrand(r: { kind: string; provider?: string | null }): string {
  return isChatgptRoute(r) ? AI_BRAND.codex! : AI_BRAND.claude!;
}
/** 길 이름 — 칸 머리 · 막힌 길 한 마디에 쓴다. ChatGPT 는 연결한 것을 «앱» 이라 부른다(Claude 는 «커넥터»). */
export function routeName(r: Pick<RouteIn, 'kind' | 'provider'>): string {
  return isChatgptRoute(r) ? `${aiBrand(r)} 앱` : ROUTE_NAME[r.kind];
}
/**
 * 서버가 ChatGPT 앱의 자료를 읽고 저장할 수 있다고 확인했는가.
 */
export function routeCollects(r: { kind: string; provider?: string | null; ai_collect?: boolean; connection_only?: boolean }): boolean {
  return !r.connection_only && (!isChatgptRoute(r) || r.ai_collect === true);
}
/** (#5999) 아직 모으지 못하는 길의 한 줄 — 연결은 지금 해 둘 수 있다는 것과, 해 두어도 수집이 시작되지 않는다는 것. 모을 수 있는 길 · 꺼진 길은 null. */
export function routeSoonNote(r: RouteIn): string | null {
  if (r.connection_only || routeCollects(r) || r.state === 'off') return null;
  const ai = aiBrand(r);
  return r.state === 'connected'
    ? `${ai}로 자료를 모으는 기능은 준비 중입니다. 연결은 돼 있지만 수집은 아직 시작되지 않습니다.`
    : `${ai}로 자료를 모으는 기능은 준비 중입니다. 연결은 지금 해 둘 수 있습니다.`;
}

// ── (#5999 · 2026-12-14) 내가 끄는 `ai` 길 — 윤상민 «클로드로 연결돼 있는데 해제 왜 못하냐» ──────────────────────
//  `ai` 길(내 AI 계정에 연결해 둔 앱)은 라이블리에 지울 로그인 정보가 없다. 그래서 [연결 끊기] 가 설 자리가 없었다 — 이 길의 «끊기» 는
//   «앞으로 내 그 AI 계정으로 이 앱을 모으지 않는다» 를 서버에 적는 일이다(me_connect_route_set). 판정은 여기(순수), 그리기는 v2/connect*.ts.

/** 내가 꺼 둔 길인가 — 꺼졌고(off) 그 까닭이 나(member). 관리자가 끈 길 · 못 읽은 길은 아니다(다시 켜기를 내밀지 않는다). */
export function memberOffRoute(r: Pick<RouteIn, 'kind' | 'state' | 'off_reason'> | null | undefined): boolean {
  return !!r && r.kind === 'ai' && r.state === 'off' && r.off_reason === 'member';
}
/** 그 `ai` 길의 제공자 — 서버 문(me_connect_route_set)에 넘기는 값. Claude 길은 칸이 없다. */
export function aiRouteProvider(r: { kind: string; provider?: string | null }): 'claude' | 'chatgpt' {
  return isChatgptRoute(r) ? 'chatgpt' : 'claude';
}
/**
 * 그 `ai` 길로 **이어져 있나** — 끌 것이 있는 상태(연결됨 · 모으는 중 · 다시 로그인이 필요함). 연결 전(connect) · 꺼짐(off)은 아니다.
 *  다시 로그인이 필요한 길도 이어진 길이다 — 로그인을 고치는 순간 다시 모으므로, 그 전에 끌 수 있어야 한다.
 */
export function aiRouteLinked(r: Pick<RouteIn, 'kind' | 'state'> | null | undefined): boolean {
  return !!r && r.kind === 'ai' && (r.state === 'connected' || r.state === 'collecting' || r.state === 'reconnect');
}
/**
 * [연결 끊기] 가 무엇을 하나.
 *  · cred — 내 로그인 정보(계정 연결 · 토큰)가 있다 → 종전 해제(로그인 정보 삭제). `ai` 길이 함께 있어도 이쪽이 먼저다(문구도 종전 그대로).
 *  · ai   — 로그인 정보는 없고 `ai` 길로만 이어져 있다 → 그 길(들)을 끈다. Claude 길이 먼저다(서버가 준 순서).
 *  · null — 끊을 것이 없다(단추를 세우지 않는다). 길을 못 읽었으면 `ai` 쪽은 모른다 — 지울 로그인 정보가 있을 때만 cred.
 */
export type DisconnectPlan = { kind: 'cred' } | { kind: 'ai'; routes: RouteIn[] } | null;
export function disconnectPlan(cred: { viaOAuth: boolean; viaToken: boolean }, a: Pick<ConnectAppIn, 'routes'> | null | undefined): DisconnectPlan {
  if (cred.viaOAuth || cred.viaToken) return { kind: 'cred' };
  const routes = (a && Array.isArray(a.routes) ? a.routes : []).filter((r) => aiRouteLinked(r));
  return routes.length ? { kind: 'ai', routes } : null;
}
/**
 * 슬랙 [연결 끊기] 가 어디까지 끊나(#6709) — 서버가 정한다(org_slack_disconnect · src/org/slack-disconnect.ts). 슬랙은 연결이 둘이라(내 로그인 · 워크스페이스의 봇 연결)
 *  내 로그인만 지우면 봇 수집이 남아 «연결됨» 으로 보이고, 지울 로그인이 없으니 단추도 사라졌다.
 */
export interface SlackOff { scope: 'team' | 'mine' | 'none'; left: 'others' | 'bot' | null; others: number }
/** 서버 답을 읽는다 — 옛 서버 · 모르는 꼴이면 null(종전 해제로 간다). */
export function readSlackOff(raw: unknown): SlackOff | null {
  const o = raw && typeof raw === 'object' ? raw as { scope?: unknown; left?: unknown; others?: unknown } : {};
  if (o.scope !== 'team' && o.scope !== 'mine' && o.scope !== 'none') return null;
  return { scope: o.scope, left: o.left === 'others' || o.left === 'bot' ? o.left : null, others: typeof o.others === 'number' && o.others > 0 ? Math.floor(o.others) : 0 };
}
const slackLeft = (p: SlackOff): string => (p.left === 'others' ? `다른 구성원 ${p.others || 1}명의 연결은 그대로입니다. 켜 둔 팀 수집도 계속됩니다.`
  : p.left === 'bot' ? '워크스페이스의 슬랙 수집은 계속됩니다. 멈추려면 워크스페이스 관리자가 연결을 끊어야 합니다.' : '');
/** 끊기 전 확인 창의 글 — 무엇이 멈추고 무엇이 남는지. */
export function slackOffConfirm(p: SlackOff): { title: string; message: string; lines: string[]; confirmText: string } {
  return {
    title: p.scope === 'team' ? '슬랙 연결을 끊을까요?' : '내 슬랙 연결을 끊을까요?', confirmText: '연결 끊기',
    message: p.scope === 'team' ? '이 워크스페이스에서 슬랙 자료를 더 가져오지 않고, 저장해 둔 슬랙 연결을 지웁니다.' : '저장해 둔 내 슬랙 로그인을 지웁니다. AI가 내 계정으로 슬랙을 쓰지 않고, 내 로그인으로 하던 자료 가져오기도 멈춥니다.',
    lines: [slackLeft(p), '이미 가져온 자료는 자료함에 남습니다. 다시 연결한 뒤 [자료 가져오기]를 켜면 계속 가져옵니다.', '슬랙에서 리브와 나누는 대화는 그대로입니다.'].filter(Boolean),
  };
}
/** 앱 상세의 [연결 지우기] 옆 한 줄 — 범위마다 멈추는 것이 다르다. */
export function slackOffDetail(p: SlackOff): string {
  return p.scope === 'team' ? '연결을 지우면 이 워크스페이스의 슬랙 자료 가져오기가 멈추고, 이미 가져온 자료는 자료함에 남습니다.'
    : ['연결을 지우면 내 로그인으로 하던 직접 사용과 자료 가져오기가 멈춥니다.', slackLeft(p), '이미 가져온 자료는 자료함에 남습니다.'].filter(Boolean).join(' ');
}
/** 끊은 뒤의 알림 한 줄. */
export function slackOffToast(p: SlackOff): string {
  return p.scope === 'team' ? '슬랙 연결을 끊었습니다. 이미 가져온 자료는 남아 있습니다.' : ['내 슬랙 연결을 끊었습니다.', slackLeft(p)].filter(Boolean).join(' ');
}
/** 끊을 것이 없는데 슬랙이 이어져 있을 때 — 단추 자리에 둘 까닭. 할 말이 없으면 null. */
export function slackOffNote(p: SlackOff): string | null {
  return p.scope !== 'none' ? null : p.left === 'others' ? `다른 구성원 ${p.others || 1}명이 연결해 두었습니다. 내가 끊을 연결은 없습니다.`
    : p.left === 'bot' ? '워크스페이스의 슬랙 수집이 켜져 있습니다. 워크스페이스 관리자가 끊을 수 있습니다.' : null;
}
/** 여럿을 한국어로 잇는다 — «Claude» · «Claude 와 ChatGPT». */
function andList(xs: string[]): string {
  return xs.length <= 1 ? (xs[0] || '') : `${xs.slice(0, -1).join(' · ')} 와 ${xs[xs.length - 1]}`;
}
/** 목적격 조사 — 끝 글자 받침으로 «을/를»(한글이 아니면 «를»). */
function eulReul(word: string): string {
  const c = (word || '').charCodeAt((word || '').length - 1);
  if (!(c >= 0xac00 && c <= 0xd7a3)) return '를';
  return (c - 0xac00) % 28 ? '을' : '를';
}
/**
 * `ai` 길을 끄기 전 확인 창의 글 — **잃는 것과 남는 것을 정확히** 말한다.
 *  잃는 것: 앞으로 내 그 AI 계정으로 이 앱을 모으지 않는다. 남는 것: 이미 모은 자료 · 그 AI 안의 연결(라이블리가 끊지 못한다 — 그 AI 의 설정에서 한다).
 *  아직 모으지 못하는 길(ChatGPT — routeCollects)만 끌 때는 «모으지 않아요» 라고 하지 않는다(모으고 있지 않았다) — «쓰지 않아요».
 */
export function aiOffConfirm(label: string, routes: ReadonlyArray<Pick<RouteIn, 'kind' | 'provider'>>): { title: string; message: string; note: string; confirmText: string } {
  const brands = [...new Set(routes.map((r) => aiBrand(r)))];
  const ai = andList(brands);
  const collects = routes.some((r) => routeCollects(r));
  return {
    title: collects ? `${label}${eulReul(label)} ${ai}로 모으는 것을 끌까요?` : `${label}${eulReul(label)} ${ai}로 연결하는 것을 끌까요?`,
    message: collects ? `앞으로 내 ${ai} 계정으로 ${label} 자료를 모으지 않습니다.` : `앞으로 라이블리가 내 ${ai} 계정의 ${label} 연결을 쓰지 않습니다.`,
    note: `이미 모은 자료는 남습니다. ${ai} 안의 ${label} 연결도 그대로입니다. 그 연결까지 끊으려면 ${ai} 설정에서 해제해 주세요.`,
    confirmText: '끄기',
  };
}
/** 끈 뒤 · 다시 켠 뒤의 알림 한 줄. */
export function aiOffToast(label: string, routes: ReadonlyArray<Pick<RouteIn, 'kind' | 'provider'>>, on: boolean): string {
  const ai = andList([...new Set(routes.map((r) => aiBrand(r)))]);
  if (routes.every(r => !routeCollects(r))) return on
    ? `${ai}의 ${label} 연결을 다시 켰습니다. 자동 수집은 시작되지 않습니다.`
    : `라이블리에서 ${label} 연결을 껐습니다. ${ai}의 연결은 그대로입니다.`;
  return on ? `다시 켰습니다. 내 ${ai} 계정으로 ${label} 자료를 계속 모읍니다.` : `껐습니다. 내 ${ai} 계정으로 ${label} 자료를 모으지 않습니다. 이미 모은 자료는 남습니다.`;
}
/** 꺼진 `ai` 길의 목록 한 줄(권하는 길이 그 길일 때) — 까닭마다 다른 말. */
function offRow(r: RouteIn): Omit<RowView, 'blockedNote'> {
  if (r.off_reason === 'member') return { word: '꺼 둔 연결 방법입니다. 다시 켜면 계속 모읍니다', button: '다시 켜기', bucket: 'soon' };
  return { word: r.off_reason === 'unknown' ? '지금 확인하지 못했습니다. 잠시 뒤 다시 열어 주세요' : '이 워크스페이스는 이 연결 방법을 쓰지 않습니다', button: null, bucket: 'soon' };
}
/** 꺼진 `ai` 길의 상세 한 마디 — 까닭마다 다른 말. «이 워크스페이스는 … 쓰지 않아요» 는 관리자가 끈 길에만 맞다. */
function offStateText(r: RouteIn, label: string): string {
  if (r.off_reason === 'member') {
    return routeCollects(r) ? `꺼 둔 연결 방법입니다. 내 ${aiBrand(r)} 계정으로 ${aiName(r, label)} 자료를 모으지 않습니다.` : '꺼 둔 연결 방법입니다.';
  }
  return r.off_reason === 'unknown' ? '이 연결 방법의 설정을 확인하지 못했습니다. 잠시 뒤 다시 열어 주세요.' : '이 워크스페이스는 관리자 설정으로 이 연결 방법을 쓰지 않습니다.';
}

/**
 * 연결 전용 앱 가운데 Microsoft 가 아닌 것 — 길의 ai_app 키 → 두 AI 가 쓰는 이름과 길 설명(길 설명은 연결할 때 읽는 글이다).
 *  (#6546) 드롭박스는 Claude 의 Dropbox 커넥터 · ChatGPT 의 Dropbox 앱으로 잇는다. 여기 없는 연결 전용 길은 Microsoft(아웃룩 · 원드라이브)의 말을 쓴다.
 */
const CONNECTION_ONLY_COPY: Readonly<Record<string, { name: string; claude: string; chatgpt: string }>> = {
  dropbox: {
    name: 'Dropbox',
    claude: 'Claude에 드롭박스를 연결해 두면 Claude가 내 드롭박스 파일을 찾아 읽을 수 있습니다.',
    chatgpt: 'ChatGPT의 Dropbox 앱으로 내 드롭박스 파일을 찾아 읽을 수 있습니다.',
  },
};
function connectionOnlyCopy(r: Pick<RouteIn, 'ai_app'>): { name: string; claude: string; chatgpt: string } | null {
  const k = r.ai_app;
  return k && Object.prototype.hasOwnProperty.call(CONNECTION_ONLY_COPY, k) ? CONNECTION_ONLY_COPY[k]! : null;
}

/** Claude 길이 모으는 커넥터의 이름 — 구글의 Claude 길은 «Gmail» 이다(드라이브가 아니다). */
function aiName(r: RouteIn, label: string): string {
  if (r.connection_only) {
    const own = connectionOnlyCopy(r);
    if (own) return own.name;
    if (!isChatgptRoute(r)) return 'Microsoft 365';
    return r.ai_app === 'sharepoint' ? 'Microsoft SharePoint' : 'Microsoft Outlook Email';
  }
  return r.ai_app ? appLabel(r.ai_app, label) : label;
}

/** 막힌 길 한 마디 — 그 길이 왜 지금 안 되는가. */
export function blockedWord(r: RouteIn, appReady: boolean | null): string | null {
  if (r.kind === 'app' && r.state === 'preparing') return '라이블리 앱은 라이블리가 준비하고 있습니다';
  if (r.kind === 'app' && r.state === 'ask_admin') return appReady === false ? '라이블리 앱은 관리자가 먼저 등록해야 합니다' : '라이블리 앱은 관리자가 수집을 켜야 합니다';
  if (r.kind === 'ai' && r.state === 'off') {
    const name = `${routeName(r)}${isChatgptRoute(r) ? '은' : '는'}`;
    if (r.off_reason === 'member') return `${name} 내가 꺼 두었습니다`;
    return r.off_reason === 'unknown' ? `${name} 지금 확인하지 못했습니다` : `${name} 이 워크스페이스에서 쓰지 않습니다`;
  }
  if (r.state === 'ask_admin') return `${ROUTE_NAME[r.kind]} 수집은 관리자가 켜야 합니다`;
  return null;
}

/**
 * 목록 한 줄 — 권하는 길 하나로 말과 단추 글을 정한다(서버가 고른 길을 바꾸지 않는다).
 *  ★ (#5999 · 2026-12-14 윤상민 «권고대로») 내가 꺼 둔 길이 있는데 권하는 길로는 **지금 할 것도 이어진 것도 없으면**(준비 중 · 관리자가 먼저 ·
 *   길 없음) 그 줄은 «내가 꺼 둔 길» 을 말한다. 종전엔 구글에서 Claude 길을 끄면 줄이 «라이블리가 준비하고 있어요» 로 돌아가, 끈 사람이
 *   자기가 끈 것인지 원래 안 되는 앱인지 가를 수 없었고 다시 켜는 자리(상세의 «더 보기»)도 찾지 못했다.
 *   권하는 길이 이어져 있거나(모으는 중 · 연결됨 · 범위만 남음 · 수집은 관리자가 켬) 지금 연결할 수 있으면 종전 그대로다 — 그 길이 먼저다.
 */
export function rowView(a: ConnectAppIn): RowView {
  const routes = Array.isArray(a.routes) ? a.routes : null;
  if (a.error || !routes) return { word: '상태를 불러오지 못했습니다', button: null, bucket: 'err', blockedNote: null };
  const base = rowOfRecommended(a, routes);
  const mine = routes.filter((x) => memberOffRoute(x));
  if (base.bucket !== 'soon' || base.linked || !mine.length) return base.row;
  //  앞의 막힌 길 줄에서 «내가 꺼 두었어요» 는 뺀다 — 윗줄이 이미 그 말이다.
  const blockedNote = (a.blocked_before || [])
    .map((j) => routes[j]).filter((x): x is RouteIn => !!x && !memberOffRoute(x))
    .map((x) => blockedWord(x, a.app_ready)).filter((x): x is string => !!x)
    .join(' · ') || null;
  //  «다시 켜면 이어서 모아요» 는 모을 수 있는 길을 껐을 때만 참이다 — 아직 모으지 못하는 길(ChatGPT)만 껐으면 그 말을 뺀다(chatgptRowView 와 같은 말).
  return mine.some((x) => routeCollects(x))
    ? { blockedNote, ...offRow({ kind: 'ai', state: 'off', off_reason: 'member' } as RouteIn) }
    : { blockedNote, word: '꺼 둔 연결 방법입니다', button: '다시 켜기', bucket: 'soon' };
}

/** 권하는 길 하나의 줄. linked — 그 길로 이미 이어져 있다(«연결됨 — 수집은 관리자가 켜요» 는 묶음이 soon 이어도 이어진 것이다). */
function rowOfRecommended(a: ConnectAppIn, routes: RouteIn[]): { row: RowView; bucket: RowBucket; linked: boolean } {
  const i = typeof a.recommended === 'number' ? a.recommended : -1;
  const r = i >= 0 && i < routes.length ? routes[i]! : null;
  const row = rowOfRoute(a, routes, r);
  const linked = !!r && r.state === 'ask_admin' && !(r.kind === 'app' && a.app_ready === false);
  return { row, bucket: row.bucket, linked };
}

function rowOfRoute(a: ConnectAppIn, routes: RouteIn[], r: RouteIn | null): RowView {
  if (!r) return { word: '연결할 방법이 없습니다', button: null, bucket: 'soon', blockedNote: null };
  const blockedNote = (a.blocked_before || [])
    .map((j) => routes[j]).filter((x): x is RouteIn => !!x)
    .map((x) => blockedWord(x, a.app_ready)).filter((x): x is string => !!x)
    .join(' · ') || null;
  // 연결 전용 길은 수집과 구분한다.
  if (isChatgptRoute(r) || r.connection_only) return { blockedNote, ...connectionRowView(r) };
  const name = ROUTE_NAME[r.kind];
  switch (r.state) {
    case 'collecting':
      //  (#5040) 수집기는 켜져 있는데 자동 수집이 멈췄으면 «모으는 중» 이 거짓이다 — 셀프호스트에서 이틀 동안 그렇게 보였다.
      if (r.stalled) return { blockedNote, word: '자동 수집이 멈췄습니다. 원인을 확인하고 다시 켜 주세요', button: '원인 보기', bucket: 'half' };
      return { blockedNote, word: `${name}${r.kind === 'ai' ? '로' : '으로'} 모으는 중`, button: null, bucket: 'on' };
    case 'connected':
      if (r.trouble) return { blockedNote, word: r.trouble.text, button: '원인 보기', bucket: 'half' };
      //  (#6539) 라이블리 앱 길도 «연결됨» 일 수 있다(모으지 않는 구글 캘린더 줄) — 받침에 맞춰 «앱으로» 라 쓴다.
      return { blockedNote, word: `${name}${r.kind === 'ai' ? '로' : '으로'} 연결됨`, button: null, bucket: 'on' };
    case 'set_scope':
      return { blockedNote, word: '연결됨 · 수집 꺼짐', button: '수집 설정', bucket: 'half', collectionOff: true };
    case 'reconnect':
      if (r.token_check) return { blockedNote, ...TOKEN_CHECK_WORD[r.token_check], bucket: 'half', tokenCheck: r.token_check };
      return { blockedNote, word: `${name}: 다시 로그인해야 합니다`, button: '다시 연결', bucket: 'half' };
    case 'register': {
      const min = a.registration?.minutes;
      return { blockedNote, word: `라이블리 앱 등록부터 합니다${min ? `(약 ${min}분)` : ''}`, button: '앱 등록', bucket: 'off' };
    }
    case 'connect':
      if (r.kind === 'app') return { blockedNote, word: '아직 연결하지 않았습니다. 계정으로 한 번 허용하면 됩니다', button: '연결', bucket: 'off' };
      if (r.kind === 'token') return { blockedNote, word: '아직 연결하지 않았습니다. 개인 토큰으로 연결합니다', button: '토큰 넣기', bucket: 'off' };
      if (r.needs === 'claude_login') return { blockedNote, word: 'Claude 로그인부터 하면 모을 수 있습니다', button: 'Claude 로그인', bucket: 'off' };
      return { blockedNote, word: 'Claude에 연결해 둔 앱으로 모을 수 있습니다', button: 'Claude로 연결', bucket: 'off' };
    case 'ask_admin':
      return { blockedNote, word: r.kind === 'app' && a.app_ready === false ? '관리자가 라이블리 앱을 먼저 등록해야 합니다' : '연결됨. 수집은 관리자가 켭니다', button: null, bucket: 'soon' };
    case 'preparing':
      return { blockedNote, word: '라이블리가 준비하고 있습니다', button: null, bucket: 'soon' };
    case 'off':
      return { blockedNote, ...offRow(r) };
  }
}

/** (#6533) ChatGPT 계정으로 모으는 것 — 사람에게 보이는 이름(구글의 길이 모으는 것은 지메일이다)과 무엇을 모으는지. 서버 COLLECT_APPS.chatgpt 의 앱과 같다. */
const CHATGPT_WHAT: Readonly<Record<string, { name: string; blurb: string }>> = {
  gmail: { name: '지메일', blurb: '지메일에서 내 메일함을 모읍니다.' },
  slack: { name: '슬랙', blurb: '슬랙에서 내가 볼 수 있는 대화 가운데 고른 곳을 모읍니다.' },
};
export function chatgptWhat(r: Pick<RouteIn, 'ai_app'>, label = ''): string {
  return (r.ai_app && Object.prototype.hasOwnProperty.call(CHATGPT_WHAT, r.ai_app) ? CHATGPT_WHAT[r.ai_app]!.name : '') || label;
}

/** (#5999) ChatGPT 길의 목록 한 줄 — Claude 길과 같은 자리의 말을 ChatGPT 이름으로. 모으지 못하는 동안에는 «모으기는 준비 중» 을 붙인다. */
function connectionRowView(r: RouteIn): Omit<RowView, 'blockedNote'> {
  const ai = aiBrand(r);
  const soon = r.connection_only || routeCollects(r) ? '' : ': 자료 모으기는 준비 중입니다';
  switch (r.state) {
    case 'collecting': return { word: [`${ai}로`, chatgptWhat(r), '모으는 중'].filter(Boolean).join(' '), button: null, bucket: 'on' };
    case 'connected': return { word: `${ai}로 연결됨${soon}`, button: null, bucket: 'on' };
    case 'reconnect': return { word: `${ai}: 다시 로그인해야 합니다`, button: '다시 연결', bucket: 'half' };
    case 'off': return r.off_reason === 'member' ? { word: '꺼 둔 연결 방법입니다', button: '다시 켜기', bucket: 'soon' } : offRow(r);
    default:
      if (r.needs === 'chatgpt_login') return { word: `${ai} 로그인부터 하면 연결할 수 있습니다`, button: `${ai} 로그인`, bucket: 'off' };
      return { word: `${ai}에 앱을 연결해 둘 수 있습니다${soon}`, button: `${ai}로 연결`, bucket: 'off' };
  }
}

/** 연결이 사람이 아니라 그 앱의 워크스페이스 단위인 앱 — 한 사람이 연결하면 다 같이 모은다(노션: 동의 화면에서 고른 페이지가 범위). */
const WORKSPACE_LINKED: ReadonlySet<string> = new Set(['notion']);

/**
 * 상세의 길 칸 — 그 길이 무엇인가 한 줄.
 *  (#5999) 구성원 토큰으로 모으는 앱은 **연결한 사람이 볼 수 있는 것**을 모은다 — 사람마다 수집기가 하나라, 각자 연결하면 그 사람이 보는 것까지 모인다.
 *   종전 문장 «한 사람이 연결하면 워크스페이스가 함께 모아요» 는 노션처럼 워크스페이스 단위로 연결하는 앱에만 맞다.
 */
export function routeBlurb(r: RouteIn, label: string, app?: string): string {
  if (r.kind === 'app') {
    return app && WORKSPACE_LINKED.has(app)
      ? `${label}의 공식 연결입니다. 한 사람이 연결하면 워크스페이스가 함께 모읍니다.`
      : `${label}의 공식 연결입니다. 내 계정으로 한 번 허용하면 내가 볼 수 있는 것을 모읍니다. 다른 구성원도 각자 연결하면 그 사람이 보는 것까지 모입니다.`;
  }
  if (r.connection_only) {
    const own = connectionOnlyCopy(r);
    if (own) return isChatgptRoute(r) ? own.chatgpt : own.claude;
    if (!isChatgptRoute(r)) return '마이크로소프트 365에 한 번 연결하면 아웃룩과 원드라이브를 함께 쓸 수 있습니다.';
    return r.ai_app === 'sharepoint'
      ? '셰어포인트 앱으로 회사·학교 계정의 원드라이브 파일을 찾습니다. 개인 계정은 지원하지 않습니다.'
      : '아웃룩 메일 앱에서 내 메일을 검색하고 읽을 수 있습니다.';
  }
  if (isChatgptRoute(r)) return routeCollects(r)
    ? `내 ${aiBrand(r)} 계정에 연결한 ${CHATGPT_WHAT[r.ai_app ?? '']?.blurb ?? `${aiName(r, label)}에서 자료를 모읍니다.`}`
    : `내 ${aiBrand(r)} 계정에 ${aiName(r, label)} 앱을 연결하는 방법입니다. 내가 볼 수 있는 것만 읽습니다.`;
  //  Microsoft 365 커넥터에는 일정과 파일도 있다 — 모으는 것은 메일이라고 말한다.
  if (r.kind === 'ai' && r.ai_app === 'outlook') return `내가 Claude에 연결해 둔 ${aiName(r, label)} 커넥터로 내 아웃룩 메일을 모읍니다.`;
  if (r.kind === 'ai') return `내가 Claude에 연결해 둔 ${aiName(r, label)} 커넥터로 모읍니다. 내가 볼 수 있는 것만 모읍니다.`;
  return `${label}에서 만든 토큰으로 연결합니다. 그 토큰이 볼 수 있는 것을 모읍니다.`;
}

/**
 * (#5999 결정 4) 상세 «연결» 칸의 머리말 — 길 이름(라이블리 앱 · 개인 토큰)이 아니라 **지금 연결됐나** 를 말한다.
 *  길은 서버가 하나로 추려 사람이 고를 것이 없다 — 이름을 내밀면 «이게 뭐지» 만 남는다.
 */
export function connectHeadWord(r: RouteIn): string {
  switch (r.state) {
    case 'collecting': case 'set_scope': case 'connected': return '연결됨';
    case 'reconnect': return r.token_check ? TOKEN_CHECK_WORD[r.token_check].word : '다시 연결이 필요합니다';
    case 'register': return '앱 등록부터 합니다';
    case 'ask_admin': return '관리자가 먼저 해야 합니다';
    case 'preparing': return '준비 중';
    case 'off': return '쓰지 않습니다';
    case 'connect': default: return '아직 연결 전';
  }
}
/** 그 길로 이미 이어져 있나 — 화면이 «연결한 뒤에만 서는 것»(스위치 · 설명 줄임)을 가르는 잣대. */
export function routeLinked(r: Pick<RouteIn, 'state'> | null | undefined): boolean {
  return !!r && (r.state === 'collecting' || r.state === 'set_scope' || r.state === 'connected');
}

/** 상세의 길 칸 — 지금 상태 한 마디. */
export function routeStateText(r: RouteIn, a: Pick<ConnectAppIn, 'label' | 'app_ready' | 'registration'>): string {
  const L = a.label;
  if (isChatgptRoute(r)) return chatgptStateText(r, L);
  switch (r.state) {
    case 'collecting': return r.stalled ? '자동 수집이 멈췄습니다. 같은 오류가 반복되어 자동으로 껐습니다.' : '모으고 있습니다.';
    case 'connected': return r.trouble?.text ?? `Claude에 ${aiName(r, L)} 커넥터가 연결돼 있습니다.`;
    case 'set_scope': return '수집이 꺼져 있습니다.';
    case 'reconnect': return r.token_check ? (r.token_note ?? '') : r.kind === 'ai' ? `Claude에서 ${aiName(r, L)} 커넥터에 다시 로그인해야 합니다.` : '다시 로그인해야 합니다.';
    case 'register': {
      const g = a.registration;
      return g ? `회사 앱을 라이블리에 한 번 등록하면 연결할 수 있습니다. 약 ${g.minutes}분 걸립니다.` : '회사 앱을 라이블리에 한 번 등록하면 연결할 수 있습니다.';
    }
    case 'connect':
      if (r.kind === 'app') return `${L} 화면에서 [허용]을 한 번 누르면 연결됩니다.`;
      if (r.kind === 'token') return `${L}에서 토큰을 만들어 입력하면 됩니다.`;
      return r.needs === 'claude_login'
        ? '먼저 라이블리에서 Claude에 로그인해야 합니다. 라이블리가 그 로그인으로 Claude에 연결된 앱을 읽습니다.'
        : `Claude에서 ${aiName(r, L)} 커넥터를 연결하면 여기서 보입니다.`;
    case 'ask_admin':
      return r.kind === 'app' && a.app_ready === false ? '관리자가 먼저 앱을 등록해야 합니다.' : '연결했습니다. 수집은 관리자가 켭니다.';
    case 'preparing': return '라이블리가 준비하고 있습니다. 준비를 마치면 여기서 바로 연결할 수 있습니다.';
    case 'off': return offStateText(r, L);
  }
}

/** (#5999) ChatGPT 길 칸의 연결과 수집 상태. */
function chatgptStateText(r: RouteIn, label: string): string {
  const ai = aiBrand(r), app = aiName(r, label);
  switch (r.state) {
    case 'collecting': return `${ai} 계정으로 ${chatgptWhat(r, label)} 수집을 켰습니다.`;
    case 'connected': return `${ai}에 ${app} 앱이 연결돼 있습니다.`;
    case 'reconnect': return `${ai}에서 ${app} 앱에 다시 로그인해야 합니다.`;
    case 'off': return offStateText(r, label);
    default:
      return r.needs === 'chatgpt_login'
        ? `먼저 라이블리에서 ${ai}에 로그인해야 합니다. 라이블리가 그 로그인으로 ${ai}에 연결된 앱을 읽습니다.`
        : `${ai}에서 ${app} 앱을 연결하면 여기서 보입니다.`;
  }
}

/**
 * (#5999) ChatGPT 앱 확인이 실패한 사유 → 사람 말(서버 member_ai_connectors_refresh {provider:'chatgpt'} 의 record.scan.error).
 *  Claude 쪽 말(lib/claude-connectors scanErrorText)과 사유 코드가 다르다 — ChatGPT 로그인이 아닌 로그인 · 워크스페이스가 앱을 막음.
 *  모르는 사유는 뭉뚱그린다(내부 코드를 그대로 보이지 않는다).
 */
export function chatgptScanErrorText(error: string | null | undefined): string {
  switch (String(error || '')) {
    case 'not-logged-in': return 'ChatGPT에 로그인되어 있지 않습니다. [AI 계정]에서 ChatGPT에 로그인해 주세요.';
    case 'not-chatgpt-login': case 'api-key-login': return 'ChatGPT 계정 대신 API 키로 로그인되어 있어 연결한 앱이 보이지 않습니다.';
    case 'login-expired': return 'ChatGPT 로그인이 만료됐습니다. [AI 계정]에서 다시 로그인해 주세요.';
    case 'external-policy': return 'ChatGPT 워크스페이스에서 앱 사용을 막아 두었습니다. ChatGPT 워크스페이스 관리자에게 문의해 주세요.';
    case 'no-cli': return 'ChatGPT 연결을 확인하는 프로그램이 이 컴퓨터에 없습니다.';
    case 'timeout': return '확인하는 데 시간이 너무 오래 걸렸습니다.';
    case 'unconfirmed-empty': return '연결한 앱이 한꺼번에 모두 보이지 않습니다. 로그아웃되었을 수 있어, 다시 확인한 뒤에 반영합니다.';
    default: return '확인하지 못했습니다.';
  }
}
/** (#5999) 확인을 건너뛴 사유(skipped) → 사람 말. 건너뛰지 않았거나 모르는 값이면 null. */
export function chatgptSkipText(skipped: string | null | undefined): string | null {
  switch (String(skipped || '')) {
    case 'switch-off': return '이 워크스페이스는 아직 ChatGPT 연결 방법을 쓰지 않습니다.';
    case 'shared-home': return '여러 사람이 함께 쓰는 컴퓨터라 ChatGPT 연결이 누구의 것인지 알 수 없어 확인하지 않았습니다.';
    case 'policy-off': return '이 워크스페이스는 구성원이 AI 계정에 연결한 앱을 쓰지 않습니다. 관리자가 정한 설정입니다.';
    case 'policy-unknown': return '이 연결 방법의 설정을 확인하지 못했습니다. 잠시 뒤 다시 눌러 주세요.';
    case 'recent': return '방금 확인한 값입니다. 잠시 뒤 다시 눌러 주세요.';
    default: return null;
  }
}

/** 상세의 길 순서 — 권하는 길이 맨 위(펼침), 나머지는 우선순위 순서 그대로(«다른 길»). */
export function routeOrder(a: Pick<ConnectAppIn, 'routes' | 'recommended'>): { first: RouteIn | null; rest: RouteIn[] } {
  const routes = Array.isArray(a.routes) ? a.routes : [];
  const i = typeof a.recommended === 'number' && a.recommended >= 0 && a.recommended < routes.length ? a.recommended : -1;
  if (i < 0) return { first: null, rest: routes.slice() };
  return { first: routes[i]!, rest: routes.filter((_, j) => j !== i) };
}

/**
 * (#5999 · 2026-12-12 상민 «유저가 로그인해야 하면 해야 하는 앱을 프론트에 보여주고 로그인받고») AI 없이 허용 화면을 바로 열 수 있는 앱.
 *  서버가 허용 화면 주소를 주는 문이 있고(apps/builtin/connect/ui/hub-model.ts DIRECT_START), 허용이 저장되면 수집도 저절로 켜진다
 *  (src/capabilities/connect-autostart.ts) — 사람은 로그인하고 [허용]만 누르면 끝난다. 깃허브는 가져오기 화면에서 «코드 저장소» 줄이라 여기 없다.
 */
export const DIRECT_APPS: ReadonlySet<string> = new Set(['slack', 'notion', 'linear', 'google', 'google-drive', 'google-calendar', 'outlook', 'onedrive', 'dropbox', 'github']);

/**
 * (#5999 · 2026-12-15 상민 «AI 커넥터로 연결하는 앱은 그 AI 로그인이 안 돼 있으면 로그인부터») 이 앱이 **AI 계정 길로 잇게 될 앱**이면 그 길이 쓰는 AI 의
 *  하네스 키(Claude 길 claude · ChatGPT 길 codex), 아니면 null. 권하는 길만 본다 — 도우미가 그 길로 잇는다. 꺼진 길(off)은 잇지 않으니 아니다.
 *  connected 도 센다: 지난 확인의 기록이라, 그 뒤 로그아웃했으면 다시 로그인이 먼저다(로그인이 실제로 빠졌나는 loginNeed 가 AI 줄로 본다).
 */
export function aiRouteHarness(a: (Pick<ConnectAppIn, 'routes' | 'recommended'> & Partial<Pick<ConnectAppIn, 'error'>>) | null | undefined): 'claude' | 'codex' | null {
  if (!a || a.error) return null;
  const { first } = routeOrder(a);
  if (!first || first.kind !== 'ai' || !(first.state === 'connect' || first.state === 'reconnect' || first.state === 'connected')) return null;
  return isChatgptRoute(first) ? 'codex' : 'claude';
}
/**
 * (#5999) 화면이 로그인이 빠졌다는 것을 알 때 그 길에 «로그인부터» 를 싣는다 — 서버의 needs 는 **마지막 커넥터 확인**의 사유라, 확인한 적이 없으면 오지 않는다.
 *  연결할 것이 있는 상태(연결 전 · 다시 로그인)에만. 그래야 상세의 카드가 한 가지 말 · 한 가지 단추로 선다.
 */
export function withLoginFirst(r: RouteIn): RouteIn {
  return r.kind === 'ai' && (r.state === 'connect' || r.state === 'reconnect') ? { ...r, needs: isChatgptRoute(r) ? 'chatgpt_login' : 'claude_login' } : r;
}

/**
 * 이 앱을 **지금** AI 없이 바로 연결할 수 있나 — 권하는 길이 라이블리 앱 길이고 그 길이 지금 시작할 수 있을 때(연결 전 · 다시 로그인).
 *  앱 등록이 먼저거나(register) · 준비 중이거나(preparing) · 관리자 몫이거나(ask_admin) · 권하는 길이 토큰 · Claude 커넥터면 아니다 —
 *  그때는 종전처럼 연결 AI 가 맡는다(막힌 까닭을 읽고 다른 길을 찾는 일이 있다).
 */
export function directConnect(a: Pick<ConnectAppIn, 'app' | 'routes' | 'recommended'> & Partial<Pick<ConnectAppIn, 'error'>> | null | undefined): boolean {
  if (!a || a.error || !DIRECT_APPS.has(a.app)) return false;
  const { first } = routeOrder(a);
  return !!first && first.kind === 'app' && (first.state === 'connect' || first.state === 'reconnect');
}

/**
 * (#5999 결정 6) 관리자의 «연결 방식» 칸 — 고를 수 있는 값과 지금 값. 구성원 토큰 길이 하나뿐이거나 바꿀 수 없는 사람이면 null(칸을 그리지 않는다).
 *  auto = 정하지 않음(사람마다 지금 쓸 수 있는 길 중 앞선 것).
 */
export function routeChoiceView(a: Pick<ConnectAppIn, 'route_choice'>): { value: 'auto' | 'app' | 'token'; options: Array<{ value: 'auto' | 'app' | 'token'; text: string }> } | null {
  const c = a.route_choice;
  if (!c || !c.can_set || !Array.isArray(c.kinds) || c.kinds.length < 2) return null;
  return {
    value: c.pref && c.kinds.includes(c.pref) ? c.pref : 'auto',
    options: [
      { value: 'auto', text: '자동. 지금 쓸 수 있는 방법 중 권장하는 것을 씁니다' },
      ...c.kinds.map((k) => ({ value: k, text: ROUTE_NAME[k] })),
    ],
  };
}

/** 목록 요약 — 묶음별 개수(0 은 빼지 않는다 — 화면이 고른다). */
export function rowSummary(apps: ConnectAppIn[]): Record<RowBucket, number> {
  const n: Record<RowBucket, number> = { on: 0, half: 0, off: 0, soon: 0, err: 0 };
  for (const a of apps) n[rowView(a).bucket]++;
  return n;
}

/** 앱 등록 칸의 값 — 칸마다 앞뒤 공백을 떼고, 빠진 칸이 있으면 그 이름(서버 400 전에 화면이 먼저 말한다). */
export function regValues(fields: RegistrationIn['fields'], input: Record<string, string | null | undefined>):
  { ok: true; values: Record<string, string> } | { ok: false; missing: string } {
  const values: Record<string, string> = {};
  for (const f of fields) {
    const v = String(input[f.key] ?? '').trim();
    if (!v && !f.optional) return { ok: false, missing: f.label };
    if (v) values[f.key] = v;
  }
  return { ok: true, values };
}

/** 깃허브 키 파일(.pem)인가 — 다른 파일(인증서·공개 키·빈 파일)을 고르면 저장 전에 말한다. */
export function looksLikePrivateKey(text: string): boolean {
  const t = String(text || '');
  return /-----BEGIN (RSA |EC |)PRIVATE KEY-----/.test(t) && /-----END (RSA |EC |)PRIVATE KEY-----/.test(t);
}

/**
 * 공개 주소 후보가 «이 컴퓨터 자신» 을 가리키는가(localhost · 127.x · ::1 · 0.0.0.0) — 다른 사람의 브라우저는 그 주소로 못 돌아온다.
 *  사내망 주소(10.x · 192.168.x · 회사 도메인)는 막지 않는다: 외부 앱 연결이 돌아오는 길은 사람의 브라우저라, 같은 망 안에서는 열린다.
 */
export function looksLoopbackAddress(url: string): boolean {
  let h = '';
  try { h = new URL(url).hostname.toLowerCase(); } catch (_) { return false; }
  return h === 'localhost' || h.endsWith('.localhost') || h === '[::1]' || h === '::1' || h === '0.0.0.0' || /^127\.\d+\.\d+\.\d+$/.test(h);
}
