// connect-routes-view.ts — [외부 앱 연결] 화면이 앱마다 «어떻게 연결돼 있나 · 내가 할 다음 걸음» 을 말하는 잣대 (#4970).
//
//  판정은 서버가 한다 — org_connect_status 의 routes(길과 상태) · recommended(권하는 길) · blocked_before(그 앞의 막힌 길)
//   (src/org/connect-routes.ts). 이 파일은 그 결과를 **사람 말과 단추 글 하나**로 옮길 뿐이다. 화면이 길을 다시 판정하면
//   스킬(AI)과 화면이 서로 다른 길을 권하게 된다.
//  비개발자가 혼자 끝까지 가는 것이 기준이다(상민님 2026-10-23) — 줄마다 «지금 할 일» 이 하나만 먼저 보인다.
//
//  ⚠ 이 파일은 DOM 을 모른다 — 말만 정한다(그래서 scripts/connect-routes-view.test.mjs 가 표를 돈다).
import { appLabel } from './claude-connectors.js';

export type RouteKind = 'app' | 'ai' | 'token';
export type RouteState =
  | 'collecting' | 'set_scope' | 'connect' | 'register' | 'ask_admin' | 'preparing'
  | 'connected' | 'reconnect' | 'off';

/** stalled — (#5040) collecting 인데 자동 수집이 연속 실패로 멈췄다(서버 org/connect-routes.ts). «모으는 중» 이라 말하지 않는다. */
export interface RouteIn { kind: RouteKind; state: RouteState; ai_app?: string; needs?: 'claude_login'; off_reason?: 'blocked' | 'unknown'; stalled?: true }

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
  /** 권하는 길보다 앞의 막힌 길 — 한 줄(없으면 null). «더 좋은 길이 왜 아닌가» 를 말한다. */
  blockedNote: string | null;
}

export const ROUTE_NAME: Readonly<Record<RouteKind, string>> = { app: '라이블리 앱', ai: 'Claude 커넥터', token: '개인 토큰' };

/** Claude 길이 모으는 커넥터의 이름 — 구글의 Claude 길은 «Gmail» 이다(드라이브가 아니다). */
function aiName(r: RouteIn, label: string): string {
  return r.ai_app ? appLabel(r.ai_app, label) : label;
}

/** 막힌 길 한 마디 — 그 길이 왜 지금 안 되는가. */
export function blockedWord(r: RouteIn, appReady: boolean | null): string | null {
  if (r.kind === 'app' && r.state === 'preparing') return '라이블리 앱은 라이블리가 준비하고 있어요';
  if (r.kind === 'app' && r.state === 'ask_admin') return appReady === false ? '라이블리 앱은 관리자가 먼저 등록해야 해요' : '라이블리 앱은 관리자가 수집을 켜야 해요';
  if (r.kind === 'ai' && r.state === 'off') return r.off_reason === 'unknown' ? 'Claude 커넥터는 지금 확인하지 못했어요' : 'Claude 커넥터는 이 워크스페이스에서 쓰지 않아요';
  if (r.state === 'ask_admin') return `${ROUTE_NAME[r.kind]}은 관리자가 수집을 켜야 해요`;
  return null;
}

/** 목록 한 줄 — 권하는 길 하나로 말과 단추 글을 정한다(서버가 고른 길을 바꾸지 않는다). */
export function rowView(a: ConnectAppIn): RowView {
  const routes = Array.isArray(a.routes) ? a.routes : null;
  if (a.error || !routes) return { word: '상태를 불러오지 못했어요', button: null, bucket: 'err', blockedNote: null };
  const i = typeof a.recommended === 'number' ? a.recommended : -1;
  const r = i >= 0 && i < routes.length ? routes[i]! : null;
  if (!r) return { word: '연결할 길이 없어요', button: null, bucket: 'soon', blockedNote: null };
  const blockedNote = (a.blocked_before || [])
    .map((j) => routes[j]).filter((x): x is RouteIn => !!x)
    .map((x) => blockedWord(x, a.app_ready)).filter((x): x is string => !!x)
    .join(' · ') || null;
  const name = ROUTE_NAME[r.kind];
  switch (r.state) {
    case 'collecting':
      //  (#5040) 수집기는 켜져 있는데 자동 수집이 멈췄으면 «모으는 중» 이 거짓이다 — 셀프호스트에서 이틀 동안 그렇게 보였다.
      if (r.stalled) return { blockedNote, word: '자동 수집이 멈췄어요 — 원인을 보고 다시 켜 주세요', button: '원인 보기', bucket: 'half' };
      return { blockedNote, word: `${name}${r.kind === 'ai' ? '로' : '으로'} 모으는 중`, button: null, bucket: 'on' };
    case 'connected':
      return { blockedNote, word: `${name}로 연결됨`, button: null, bucket: 'on' };
    case 'set_scope':
      return { blockedNote, word: '연결됨 — 무엇을 모을지만 정하면 돼요', button: '범위 정하기', bucket: 'half' };
    case 'reconnect':
      return { blockedNote, word: `${name} — 다시 로그인이 필요해요`, button: '다시 연결', bucket: 'half' };
    case 'register': {
      const min = a.registration?.minutes;
      return { blockedNote, word: `라이블리 앱 등록부터 해요${min ? `(약 ${min}분)` : ''}`, button: '앱 등록', bucket: 'off' };
    }
    case 'connect':
      if (r.kind === 'app') return { blockedNote, word: '아직 연결 전 — 계정으로 한 번 허용하면 돼요', button: '연결', bucket: 'off' };
      if (r.kind === 'token') return { blockedNote, word: '아직 연결 전 — 개인 토큰으로 연결해요', button: '토큰 넣기', bucket: 'off' };
      if (r.needs === 'claude_login') return { blockedNote, word: 'Claude 로그인부터 하면 모을 수 있어요', button: 'Claude 로그인', bucket: 'off' };
      return { blockedNote, word: 'Claude 에 연결해 둔 앱으로 모을 수 있어요', button: 'Claude 로 연결', bucket: 'off' };
    case 'ask_admin':
      return { blockedNote, word: r.kind === 'app' && a.app_ready === false ? '관리자가 라이블리 앱을 먼저 등록해야 해요' : '연결됨 — 수집은 관리자가 켜요', button: null, bucket: 'soon' };
    case 'preparing':
      return { blockedNote, word: '라이블리가 준비하고 있어요', button: null, bucket: 'soon' };
    case 'off':
      return { blockedNote, word: r.off_reason === 'unknown' ? '지금 확인하지 못했어요 — 잠시 뒤 다시 열어 주세요' : '이 워크스페이스는 이 길을 쓰지 않아요', button: null, bucket: 'soon' };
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
      ? `${label}의 공식 연결이에요. 한 사람이 연결하면 워크스페이스가 함께 모아요.`
      : `${label}의 공식 연결이에요. 내 계정으로 한 번 허용하면 내가 볼 수 있는 것을 모아요. 다른 구성원도 각자 연결하면 그 사람이 보는 것까지 모여요.`;
  }
  if (r.kind === 'ai') return `내가 Claude 에 연결해 둔 ${aiName(r, label)} 커넥터로 모아요. 내가 볼 수 있는 것만 모아요.`;
  return `${label}에서 만든 토큰으로 연결해요. 그 토큰이 볼 수 있는 것을 모아요.`;
}

/**
 * (#5999 결정 4) 상세 «연결» 칸의 머리말 — 길 이름(라이블리 앱 · 개인 토큰)이 아니라 **지금 연결됐나** 를 말한다.
 *  길은 서버가 하나로 추려 사람이 고를 것이 없다 — 이름을 내밀면 «이게 뭐지» 만 남는다.
 */
export function connectHeadWord(r: RouteIn): string {
  switch (r.state) {
    case 'collecting': case 'set_scope': case 'connected': return '연결됨';
    case 'reconnect': return '다시 연결이 필요해요';
    case 'register': return '앱 등록부터 해요';
    case 'ask_admin': return '관리자가 먼저 해야 해요';
    case 'preparing': return '준비 중';
    case 'off': return '쓰지 않아요';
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
  switch (r.state) {
    case 'collecting': return r.stalled ? '자동 수집이 멈췄어요 — 같은 실패가 이어져 자동으로 껐어요.' : '모으고 있어요.';
    case 'connected': return `Claude 에 ${aiName(r, L)} 커넥터가 연결돼 있어요.`;
    case 'set_scope': return '연결됐어요. 무엇을 모을지 정하면 시작해요.';
    case 'reconnect': return r.kind === 'ai' ? `Claude 에서 ${aiName(r, L)} 커넥터에 다시 로그인해야 해요.` : '다시 로그인해야 해요.';
    case 'register': {
      const g = a.registration;
      return g ? `회사 앱을 라이블리에 한 번 등록하면 연결할 수 있어요 — 약 ${g.minutes}분 걸려요.` : '회사 앱을 라이블리에 한 번 등록하면 연결할 수 있어요.';
    }
    case 'connect':
      if (r.kind === 'app') return `${L} 화면에서 [허용]을 한 번 누르면 연결돼요.`;
      if (r.kind === 'token') return `${L}에서 토큰을 만들어 넣으면 돼요.`;
      return r.needs === 'claude_login'
        ? '먼저 라이블리에 Claude 로그인이 필요해요 — 라이블리가 그 로그인으로 Claude 에 연결된 앱을 읽어요.'
        : `Claude 에서 ${aiName(r, L)} 커넥터를 연결하면 여기서 보여요.`;
    case 'ask_admin':
      return r.kind === 'app' && a.app_ready === false ? '관리자가 먼저 앱을 등록해야 해요.' : '연결은 됐어요. 수집을 켜는 건 관리자가 해요.';
    case 'preparing': return '라이블리가 준비하고 있어요. 준비를 마치면 여기서 바로 연결할 수 있어요.';
    case 'off': return r.off_reason === 'unknown' ? '이 길의 설정을 지금 확인하지 못했어요. 잠시 뒤 다시 열어 주세요.' : '이 워크스페이스는 관리자 설정으로 이 길을 쓰지 않아요.';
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
 *  서버가 허용 화면 주소를 주는 문이 있고(connect-hub-view DIRECT_START), 허용이 저장되면 수집도 저절로 켜진다
 *  (src/capabilities/connect-autostart.ts) — 사람은 로그인하고 [허용]만 누르면 끝난다. 깃허브는 가져오기 화면에서 «코드 저장소» 줄이라 여기 없다.
 */
export const DIRECT_APPS: ReadonlySet<string> = new Set(['slack', 'notion', 'linear', 'google', 'outlook']);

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
      { value: 'auto', text: '자동 — 지금 쓸 수 있는 길 중 앞선 것(권장)' },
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
