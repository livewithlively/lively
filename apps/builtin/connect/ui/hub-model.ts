// hub-model.ts — 연결 화면(app.ts)의 **판정**. DOM · 네트워크를 모른다(표로 시험한다).
//
//  한 줄(2026-12-08 원준 «외부 앱 연결 화면을 완전히 새로 · DB 와 코드 저장소도 그냥 앱을 연결하는 것처럼»):
//   AI 계정 · 외부 앱 · 코드 저장소 · 데이터베이스가 **같은 모양의 줄** 로 선다 — 줄 하나 = 연결할 것 하나, 오른쪽 끝 = 지금 할 일 또는 상태.
//   같은 화면이 두 모드로 쓰인다 — 처음 설정(온보딩: 화면 전체 · 사이드바 없음)과 평상시(셸 안).
//  같은 날 다시(원준 «AI 계정 연결과 외부 앱 연결은 단계가 다른 것처럼 보여야 … 지금은 AI 계정부터»):
//   처음 설정은 **두 단계** 다 — ① AI 계정 → ② 외부 앱(코드 저장소 · 데이터베이스 포함). 한 번에 한 단계만 보인다. 평상시는 같은 줄을 한 장에 차례로 세운다.
//  여기는 «무엇을 어떤 줄로 보일까 · 지금 어느 단계의 무엇을 보일까 · 단계 단추가 무엇인가 · 처음 설정을 끝낼 때 무엇을 보낼까» 만 정한다.
import {
  AI_BRAND, aiRouteHarness, CLAUDE_CONNECTORS_URL, CODE_HOSTS, codeHostOf, type ConnectAppIn, directConnect, routeCollects, type RouteIn, routeOrder, type RowBucket, rowView, TAKE_KEY, teamLandingOn,
} from '@lively/shell';

/** 칸의 빛깔 — 연결됨 · 하나만 더 · 연결 전 · 먼저 준비 필요 · 못 읽음 · 모름(재 보지 않았다). */
export type HubTone = 'on' | 'half' | 'off' | 'soon' | 'err' | 'unknown';
export type HubKind = 'ai' | 'app' | 'data';
export type AppAiProvider = 'claude' | 'chatgpt';
type AppAiRoutes = Partial<Record<AppAiProvider, { state: string; app?: string; canRead?: boolean; connectionOnly?: boolean; page?: string; trouble?: string }>>;
/** 라이블리 자신의 길 — linked: 이어졌다(appLinked 와 같은 잣대) · direct: 라이블리 앱의 허용 화면을 지금 바로 열 수 있다. */
export interface OwnRoute { linked: boolean; direct: boolean }
export interface HubTile {
  /** 칸마다 하나 — `ai:claude` · `app:slack` · `code:github` · `db:postgres`. */
  key: string;
  kind: HubKind;
  /** 로고를 고르는 이름(AI 는 하네스 키, 앱은 앱 키, 코드 저장소 · 데이터베이스는 그 서비스의 로고 키). */
  icon: string;
  label: string;
  /** 지금 상태 한 마디. */
  word: string;
  tone: HubTone;
  /** 누르면 오른쪽에 열리는 것 — `_ai`(AI 계정 전부) · `_git` · `_db` · 앱 키. 주소(#/connect/<pane>)와 같은 글자다. */
  pane: string;
  /** (앱 줄만) 이미 연결됐다 — 무엇을 모을지 정하는 일만 남았어도 연결은 끝났다(appLinked). 연결 중 표시보다 늘 앞선다. */
  linked?: boolean;
  /** (앱 줄만) 손볼 것일 때 누를 단추 말(다시 연결 · 수집 설정 · 원인 보기). */
  act?: string;
  collectionOff?: true;
  /** (앱 줄만 · #6921) 저장한 토큰을 앱이 거절했거나 아직 확인하지 못했다. */
  tokenCheck?: 'rejected' | 'unchecked';
  /** (앱 줄만 · #5999) AI 없이 허용 화면을 바로 열 수 있다(connect-routes-view directConnect) — 차례에서 «바로 연결» 칸이 된다. */
  direct?: boolean;
  /** 추천 경로와 별개로 상세에서 선택한 AI 연결의 상태. */
  aiRoutes?: AppAiRoutes;
  /** (AI 계정 길이 있는 앱 줄만 · #6749) 라이블리 자신의 길(라이블리 앱 · 토큰)만 본 연결 — 줄의 linked · direct 는 AI 계정 길로 이어진 것도 센다. */
  own?: OwnRoute;
  /** (앱 줄만 · #6921) AI 가 내 계정으로 직접 쓰려면 허용이 한 번 더 필요한 앱 — 그 허용을 마쳤나. 없으면 따로 할 것이 없다. */
  use?: DirectUseTile;
  /** (앱 줄만 · #5999) AI 계정 길로 잇게 될 앱인데 그 AI 의 로그인이 라이블리(중앙)에 없다 — 차례에서 이 앱 앞에 로그인 칸이 선다. */
  login?: LoginNeed;
  /**
   * (연결 전용 앱 줄만 — 아웃룩 · 원드라이브 · #6531) 이을 AI 계정이 정해졌다 — 고를 것이 하나뿐이다(connectorPick). login 은 이 계정의 것이다.
   *  차례에서는 이 계정의 길로 곧바로 간다(묻지 않는다).
   */
  connectVia?: AppAiProvider;
  /** (연결 전용 앱 줄만 · #6531) 이을 수 있는 AI 계정이 둘이고 어느 쪽인지 정할 근거가 없다 — 가져오기 창에서 그 앱의 차례가 오면 고른다. */
  askVia?: true;
  /** (앱 줄만 · #6584) 권하는 길에서 도우미가 처음 여는 주소 — 도우미가 오기 전에 화면이 먼저 연다(helperFirstPage). */
  page?: string;
  /** (AI 줄만 · #5999) 라이블리(중앙)의 로그인 — 줄의 «연결됨»(tone)은 내 컴퓨터의 로그인도 세므로 따로 든다. null · 없음 = 모른다. */
  central?: boolean | null;
  /** (AI 줄만) 켜 둔 내 컴퓨터에는 로그인돼 있다. */
  pc?: boolean;
}

/** (#5999) 먼저 해야 할 AI 로그인 — ai: 하네스 키 · label: 사람이 아는 이름 · pc: 내 컴퓨터에는 이미 로그인돼 있다(까닭을 다르게 말한다). */
export interface LoginNeed { ai: string; label: string; pc: boolean }
/**
 * 그 AI 로 잇기 전에 로그인이 먼저인가 — **라이블리(중앙)의 로그인이 없다고 확인됐을 때만**(central === false). AI 계정 길의 확인 · 수집은 그 로그인으로
 *  돈다: 내 컴퓨터의 로그인은 쓰이지 않는다. 모르면(못 읽음 · 그 AI 줄이 없음) null — 강요하지 않고 종전대로 간다.
 */
export function loginNeed(ai: string | null | undefined, aiTiles: ReadonlyArray<Pick<HubTile, 'icon' | 'label' | 'central' | 'pc'>>): LoginNeed | null {
  const t = ai ? aiTiles.find((x) => x.icon === ai) : undefined;
  return t && t.central === false ? { ai: t.icon, label: t.label, pc: t.pc === true } : null;
}

/** loggedIn — 중앙 또는 내 컴퓨터 가운데 하나라도. central — 라이블리(중앙)만 · pc — 내 컴퓨터(#5999 — 없으면 모른다). */
export interface HubAiIn { key: string; label: string; loggedIn: boolean | null; central?: boolean | null; pc?: boolean }
/** linked — 연결이 끝났나(appLinked). 없으면 «연결됨» 묶음(on)인지로 본다. ai — AI 계정 길로 잇게 될 앱이면 그 AI(connect-routes-view aiRouteHarness). */
export interface HubAppIn { app: string; label: string; bucket: RowBucket; word: string; linked?: boolean; act?: string; collectionOff?: true; direct?: boolean; ai?: string | null; aiRoutes?: AppAiRoutes; own?: OwnRoute; use?: DirectUseTile;
  /** (#6921) 저장한 토큰을 앱이 거절했거나 아직 확인하지 못했다 — 연결로 세지 않는다. */
  tokenCheck?: 'rejected' | 'unchecked';
  /** (#6539) 줄의 로고 · 상세가 앱 키와 다를 때만 — 구글을 나눈 세 줄은 저마다 로고가 있고 상세는 구글 상세 하나다(splitAppRows). */
  icon?: string; pane?: string; page?: string }
/** 등록된 데이터베이스 한 곳 — 드라이버(postgres · mysql)와 주소의 호스트(서버가 주소 원문 대신 내주는 값 · 없으면 빈 글). */
export interface HubDbIn { driver: string; host?: string | null; }
export interface HubIn {
  /** 이 서버에서 쓸 수 있는 AI — null 이면 못 읽었다. */
  ai: readonly HubAiIn[] | null;
  /** 앱마다 연결 상태 — null 이면 못 읽었다. */
  apps: readonly HubAppIn[] | null;
  /** 등록된 코드 저장소마다 그 주소(clone_url — 없으면 빈 글) — null 이면 못 읽었다. */
  repos: readonly string[] | null;
  /** 등록된 데이터베이스마다 그 드라이버와 주소의 호스트 — null 이면 못 읽었다. */
  dbs: readonly HubDbIn[] | null;
  /** 데이터베이스를 등록할 수 있는 사람인가(관리자). 아니면 그 칸을 보이지 않는다. */
  canDb: boolean;
}
/** 묶음 넷 — AI 계정 · 외부 앱 · 코드 저장소 · 데이터베이스(2026-12-08 원준 «카테고리가 외부 앱 / 코드 저장소 / 데이터베이스 3개가 되도록»). */
export interface HubGroups { ai: HubTile[]; apps: HubTile[]; code: HubTile[]; db: HubTile[] }

/**
 * (#6584) 도우미가 맡는 앱의 첫 화면 — 도우미가 뜨고 절차를 읽는 동안(2026-12-28 QA 실측 약 30~40초) 화면이 먼저 열어 둔다. 사람은 그동안 로그인할 수 있다.
 *  처음엔 피그마 · 클릭업 · 조테로만 넣었다(원준 2026-12-28 «하나 수정하면 모든 다른 앱들도 다 수정해야지»). 앱 이름이 아니라 **길**로 정한다 —
 *   바로 연결(라이블리 앱) = 허용 화면이 이미 곧바로 열린다 · 개인 토큰 = 토큰 화면 · AI 계정 = 그 AI 의 연결 화면 · 앱 등록 = 등록 안내의 첫 링크.
 *  새 토큰 앱 · 데이터베이스를 더하면 아래 표에도 더한다(시험 connect-hub-view FP 가 빠진 앱을 잡는다).
 *  연결 스킬(src/org/delivery/connect-skills)이 처음 여는 주소와 같아야 한다 — 같으면 도우미의 첫 이동이 그 화면을 다시 싣지 않는다(browser-host opNavigate).
 */
export const TOKEN_FIRST_PAGE: Readonly<Record<string, string>> = {
  figma: 'https://www.figma.com/settings',
  clickup: 'https://app.clickup.com/settings/apps',
  zotero: 'https://www.zotero.org/settings/keys/new',
  gitlab: 'https://gitlab.com/-/user_settings/personal_access_tokens?name=Lively&scopes=read_api',
  github: 'https://github.com/settings/tokens/new?scopes=repo&description=Lively',
};
/** 데이터베이스 · 코드 저장소 칸의 첫 화면. 주소를 사람에게 물어야 하는 «다른 데이터베이스» · «다른 Git 저장소» 는 열 화면이 없다. */
export const DATA_FIRST_PAGE: Readonly<Record<string, string>> = {
  'db:rds': 'https://console.aws.amazon.com/rds/home#databases:',
  'db:supabase': 'https://supabase.com/dashboard/projects',
  'db:neon': 'https://console.neon.tech',
  'db:gcloud': 'https://console.cloud.google.com/sql/instances',
  'code:github': 'https://github.com/settings/ssh/new',
  'code:gitlab': 'https://gitlab.com/-/user_settings/ssh_keys',
};
/** 그 길을 시작할 때 도우미가 처음 여는 주소. 이미 이어진 길 · 남이 해야 하는 길 · 허용 화면을 바로 여는 길이면 null. */
export function routeFirstPage(a: Pick<ConnectAppIn, 'app' | 'registration'>, r: RouteIn | null | undefined): string | null {
  if (!r) return null;
  const start = r.state === 'connect' || r.state === 'reconnect';
  if (r.kind === 'token') return start ? TOKEN_FIRST_PAGE[a.app] ?? null : null;
  if (r.kind === 'ai') return !start ? null : r.provider !== 'chatgpt' ? CLAUDE_CONNECTORS_URL : /^https:\/\/chatgpt\.com\//.test(r.ai_connect_url ?? '') ? r.ai_connect_url! : 'https://chatgpt.com';
  if (r.state !== 'register') return null;
  const link = a.registration?.steps?.find((s) => s.link)?.link;
  return link?.kind === 'url' && /^https:\/\//.test(link.url) ? link.url : null;
}
/** 깃랩 토큰 화면의 호스트 — 등록된 깃랩 저장소가 한 서버에만 있으면 그 서버(회사 깃랩), 없으면 gitlab.com. 여러 서버면 도우미가 정한다(null). */
export function gitlabPage(page: string, repos: readonly string[]): string | null {
  const hosts = new Set(repos.filter((u) => codeHostOf(u) === 'gitlab').map((u) => /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/]*@)?([^/:?#]+)/.exec(u.trim().toLowerCase())![1]!));
  if (hosts.size > 1) return null;
  const [host = 'gitlab.com'] = hosts;
  return page.replace('://gitlab.com/', `://${host}/`);
}

/**
 * 연결 상태(org_connect_status)의 앱 한 줄 → 칸의 재료(HubAppIn). 가져오기 화면(app.ts loadAll)과 시험이 **같은 길로** 칸을 세운다 —
 *  #6531 의 규칙(연결 전인 앱 줄은 길의 생김새와 상관없이 고를 수 있다)을 시험이 서버 길 → 줄 → 칸까지 한 번에 재게.
 *  browser — 세션 없는 브라우저 칸을 쓸 수 있다(깃허브 «바로 연결» 은 그때만 — 저장소 고르기 창이 그 칸에 뜬다).
 */
export function hubAppIn(a: ConnectAppIn, browser: boolean): HubAppIn {
  const v = rowView(a);
  const aiRoutes: AppAiRoutes = {};
  const pageOf = (r: RouteIn | null): { page?: string } => { const page = a.error ? null : routeFirstPage(a, r); return page ? { page } : {}; };
  for (const r of a.routes ?? []) {
    if (a.error || !r || r.kind !== 'ai') continue;
    const pv = r.provider as string | undefined;
    if (pv === 'chatgpt') aiRoutes.chatgpt = { state: r.state, app: r.ai_app, canRead: r.ai_collect === true, connectionOnly: r.connection_only, ...pageOf(r) };
    else if (!pv || pv === 'claude') aiRoutes.claude = { state: r.state, app: r.ai_app, connectionOnly: r.connection_only, ...pageOf(r), ...(r.trouble ? { trouble: r.trouble.code } : {}) };
  }
  const face = GOOGLE_PARTS.find((p) => p.app === a.app);
  //  (#6749) AI 계정 길이 섞인 줄 — 라이블리 자신의 길만 따로 잰다(팀 랜딩의 «Lively 앱 추가» 가 Claude 커넥터만으로 끝나지 않게).
  const mine = (a.routes ?? []).filter((r) => !!r && r.kind !== 'ai');
  const own = Object.keys(aiRoutes).length && mine.length
    ? { linked: appLinked({ ...a, routes: mine }), direct: mine.some((r) => r.kind === 'app' && (r.state === 'connect' || r.state === 'reconnect')) } : null;
  return { app: a.app, label: a.label, bucket: v.bucket, word: v.word, linked: appLinked(a), ...pageOf(routeOrder(a).first),
    ...(v.collectionOff ? { collectionOff: v.collectionOff, act: v.button ?? undefined } : {}),
    ...(v.tokenCheck ? { tokenCheck: v.tokenCheck, act: v.button ?? undefined } : {}),
    ...((a.routes ?? []).some((r) => !!r?.trouble && r.trouble.text === v.word) ? { act: v.button ?? undefined } : {}),
    direct: (a.app !== 'github' || browser) && directConnect(a), ai: aiRouteHarness(a), aiRoutes, ...(own ? { own } : {}), ...directUseIn(a),
    ...(face ? { icon: face.icon, pane: GOOGLE_PANE } : {}) };
}

/**
 * (#6539 · 원준 2026-12-18 «구글 하나로 퉁치지 않고 쪼개자») 구글 한 줄 → 지메일 · 구글 드라이브 · 구글 캘린더 세 줄.
 *  목록 한 줄은 «자료가 있는 서비스» 다(회사 이름이 아니다) — 마이크로소프트가 이미 아웃룩 · 원드라이브 두 줄인 것과 같은 꼴이다.
 *  문서 · 시트 · 슬라이드는 드라이브 안의 파일 종류라 줄이 아니다. 로그인은 하나다 — 세 줄이 같은 구글 연결을 쓰고, 상세도 구글 상세 하나다.
 *  열쇠: 지메일 줄은 종전 그대로 app:google 이다(지금 구글 줄의 AI 계정 길이 지메일이다 — 연결 세션 · 차례가 그 열쇠로 잇던 것을 그대로 잇는다).
 *   드라이브 · 캘린더 줄은 app:google-drive · app:google-calendar.
 */
export const GOOGLE_PANE = 'google';
export const GOOGLE_PARTS: ReadonlyArray<{ app: string; icon: string; label: string; aiRoutes: boolean; collects: boolean }> = [
  { app: 'google', icon: 'google-gmail', label: '지메일', aiRoutes: true, collects: true },
  { app: 'google-drive', icon: 'google-drive', label: '구글 드라이브', aiRoutes: false, collects: true },
  //  캘린더는 모으지 않는다 — AI 가 물을 때 일정을 조회한다(liv-connect-google).
  { app: 'google-calendar', icon: 'google-calendar', label: '구글 캘린더', aiRoutes: false, collects: false },
];
/**
 * 연결 상태(org_connect_status)의 앱 한 줄 → 목록 줄(들). 구글만 세 줄로 나누고 나머지는 그대로 한 줄이다.
 *  서버는 아직 구글을 앱 하나로 준다. 그 길들을 세 줄에 이렇게 나눈다 —
 *   · AI 계정 길(Claude · ChatGPT 에 붙인 지메일 — ai_app gmail)은 지메일 줄에만 간다.
 *   · 라이블리 앱 길(구글 로그인 하나)은 세 줄 모두에 간다. 캘린더 줄은 모으지 않으므로 «모으는 중 · 수집 설정» 을 «연결됨» 으로 읽는다.
 *  권하는 길 · 앞의 막힌 길의 자리(recommended · blocked_before)는 걸러 낸 뒤의 자리로 옮긴다. 권하던 길이 빠졌으면 남은 첫 길이다.
 *  ⚠ 서비스마다 허용한 범위는 이 표에 없다 — 라이블리 앱으로 이은 뒤 세 줄은 같은 말을 한다(서버가 서비스별 길을 주면 그것을 쓴다).
 */
export function splitAppRows(a: ConnectAppIn): ConnectAppIn[] {
  if (a.app !== GOOGLE_PANE) return [a];
  return GOOGLE_PARTS.map((p) => {
    const routes = Array.isArray(a.routes) ? a.routes : null;
    if (!routes) return { ...a, app: p.app, label: p.label };
    const keep = routes.map((r, i) => ({ r, i })).filter(({ r }) => p.aiRoutes || r.kind === 'app');
    const at = new Map(keep.map(({ i }, j) => [i, j] as const));
    const rs: RouteIn[] = keep.map(({ r }) => {
      if (p.collects || r.kind !== 'app' || (r.state !== 'collecting' && r.state !== 'set_scope')) return r;
      const c: RouteIn = { ...r, state: 'connected' };
      delete c.stalled;
      return c;
    });
    const rec = typeof a.recommended === 'number' && at.has(a.recommended) ? at.get(a.recommended)! : (rs.length ? 0 : null);
    const blocked = (a.blocked_before ?? []).filter((i) => at.has(i)).map((i) => at.get(i)!).filter((j) => rec != null && j < rec);
    return { ...a, app: p.app, label: p.label, routes: rs, recommended: rec, blocked_before: blocked };
  });
}

/** 내 연결 표(me-logins)의 앱 한 줄 — 연결 화면이 앱 칸에 보태는 데 쓰는 칸만. */
export interface MyAppIn { key: string; label: string; dynamic: boolean; connected: boolean }
/**
 * 앱 칸의 재료를 합친다.
 *  · 연결 상태(org_connect_status)를 읽었으면 그것이 정본이고, 거기 없는 **관리자가 등록한 앱**(dynamic)만 뒤에 보탠다 —
 *    AI 가 내 계정으로 직접 쓰는 연결이라 자료를 모으는 길은 없다(원준 2026-08-21 «표에 없는 커넥터도 흘려보내지 않는다»).
 *  · 연결 상태를 못 읽었으면 내 연결 표의 앱으로 칸을 세운다 — 앱마다 상세로 들어갈 길은 남긴다(거짓 «연결 전» 을 말하지 않는다).
 *  · 둘 다 못 읽었으면 null(못 읽음 칸 하나).
 */
export function hubApps(status: readonly HubAppIn[] | null, mine: readonly MyAppIn[] | null): HubAppIn[] | null {
  if (status) {
    const known = new Set(status.map((a) => a.app));
    const extra = (mine ?? []).filter((m) => m.dynamic && !known.has(m.key))
      .map((m) => ({ app: m.key, label: m.label, bucket: (m.connected ? 'on' : 'off') as RowBucket, word: m.connected ? '내 계정으로 연결됨' : '연결 전' }));
    return [...status, ...extra];
  }
  if (!mine) return null;
  return mine.map((m) => ({ app: m.key, label: m.label, bucket: (m.connected ? 'on' : 'off') as RowBucket, word: m.connected ? '내 계정으로 연결됨' : '눌러서 연결 상태 보기' }));
}

/**
 * 앱 하나가 **연결을 마쳤나** — 연결 세션이 그 앱을 «끝» 으로 치는 잣대(#5965 · 2026-12-09 원준 «슬랙 OAuth 가 끝났는데 계속 연결 중»).
 *  서버의 길(src/org/connect-routes.ts) 중 하나라도 이미 이어져 있으면 끝이다 — 모으는 중(collecting · 멈췄어도) · Claude 커넥터 연결됨(connected) ·
 *  무엇을 모을지만 남음(set_scope) · 연결은 됐고 수집은 관리자가 켬(ask_admin — 앱 길은 앱이 준비됐을 때만, 토큰 길은 늘).
 *  다시 로그인이 필요함(reconnect) · 연결 전 · 준비 중 · 못 읽음은 끝이 아니다.
 *  ⚠ 목록 묶음(bucket)으로 가르지 않는다 — set_scope 는 «확인 필요»(half)라 그것으로 가르면 연결을 마친 앱이 영영 «연결 중» 으로 남는다.
 *  ChatGPT에 앱을 붙인 상태만으로는 끝나지 않는다. 수집 담당이 된 경우를 센다. 연결 전용 앱(아웃룩 · 원드라이브)은 선택한 계정의 연결만 확인한다.
 *  ⚠ (#5999) 모으지 못하는 ChatGPT 연결은 세지 않는다 — ChatGPT 에 앱을 붙여 둔 것만으로 칸이 «연결됨» 이 되면
 *   모이는 것이 없는데 칸은 끝났다고 말하고, 사람은 실제로 모으는 길(Claude 커넥터 · 라이블리 앱)을 잇지 않는다(routeCollects 한 잣대).
 */
export function appLinked(a: { routes?: ReadonlyArray<{ kind: string; state: string; provider?: string; ai_collect?: boolean; connection_only?: boolean }> | null; app_ready?: boolean | null; error?: string | null } | null | undefined): boolean {
  if (!a || a.error || !Array.isArray(a.routes)) return false;
  return a.routes.some((r) => !!r && (r.connection_only || (routeCollects(r) && (r.provider !== 'chatgpt' || r.state === 'collecting')))
    && (r.state === 'collecting' || r.state === 'connected' || r.state === 'set_scope'
    || (r.state === 'ask_admin' && (r.kind === 'token' || (r.kind === 'app' && a.app_ready !== false)))));
}

export const PANE_AI = '_ai';
export const PANE_GIT = '_git';
export const PANE_DB = '_db';

/** 앱 칸의 차례 — 손볼 것(하나만 더) → 연결됨 → 연결 전 → 준비 필요 → 못 읽음. 같은 묶음 안에서는 받은 차례 그대로.
 *  (2026-12-08 구성안 — 연결된 것이 연결 전보다 앞이다. 평상시에는 쓰는 것을 먼저 보고, 처음 설정에서는 방금 연결한 것이 위로 올라와 보인다.) */
const APP_ORDER: Record<RowBucket, number> = { half: 0, on: 1, off: 2, soon: 3, err: 4 };

const count = (n: number, unit: string): { word: string; tone: HubTone } =>
  (n > 0 ? { word: `${n}${unit} 연결됨`, tone: 'on' } : { word: '연결 전', tone: 'off' });

/**
 * 코드 저장소 묶음에만 서는 앱 — 깃허브 · 깃랩(2026-12-09 원준 «외부 앱과 코드 저장소에 두 번 나온다»). 앱 연결 상태가 있으면 그 줄은
 *  앱 줄처럼 군다(연결 세션에 맡긴다 · 고를 수 있다 · 상세는 그 앱의 상세). 없으면(상태를 못 읽음) 종전처럼 저장소 등록 줄이다.
 */
export const CODE_APPS: ReadonlySet<string> = new Set(['github', 'gitlab']);
/** 코드 저장소 상세(#/connect/_git)를 연 줄 → 그 상세가 보일 곳. 깃허브 · 깃랩 줄이 앱 상태를 못 읽어 이 상세를 열면 그 곳의 저장소를, 그 밖은 «다른 Git 저장소» 다. */
export function codePaneHost(row: string | null | undefined): string {
  const id = typeof row === 'string' && row.startsWith('code:') ? row.slice(5) : '';
  return CODE_APPS.has(id) ? id : 'other';
}
/** 코드 저장소 상세의 제목 — 곳마다(codePaneHost). */
export function codePaneTitle(host: string): string {
  const h = CODE_HOSTS.find((x) => x.id === host && x.id !== 'other');
  return h ? `${h.label} 저장소` : '다른 Git 저장소';
}
/**
 * 데이터베이스 줄 — 지금 붙는 곳만 세운다(2026-12-08 원준 «포스트그레랑 MySQL 말고도 좀 더»).
 *  줄 하나는 **데이터베이스가 있는 곳**이다. 앞의 넷은 관리형 서비스이고, 끝의 «다른 데이터베이스» 가 직접 운영하는 서버와 목록에 없는 곳을 받는다.
 *  (#6539 · 원준 2026-12-17 «MySQL · PostgreSQL 은 DB 엔진이라 저기랑 층위가 다르다») 엔진(src/db/sources.ts driver = postgres | mysql)은
 *   줄이 아니라 등록할 때 고르는 값이다 — 종전의 PostgreSQL · MySQL 두 줄은 «다른 데이터베이스» 한 줄이 됐다.
 *  ⚠ MariaDB 는 아직 붙지 않는다 — mysql 엔진이 쿼리마다 먼저 보내는 `SET SESSION max_execution_time` 을 MariaDB 가 모른다(11.8 실측 ERROR 1193).
 */
export const DB_KINDS: ReadonlyArray<{ id: string; icon: string; label: string }> = [
  { id: 'rds', icon: 'aws', label: 'Amazon RDS · Aurora' },
  { id: 'supabase', icon: 'supabase', label: 'Supabase' },
  { id: 'neon', icon: 'neon', label: 'Neon' },
  { id: 'gcloud', icon: 'google-cloud', label: 'Google Cloud SQL' },
  { id: 'other', icon: 'database', label: '다른 데이터베이스' },
];
/** 관리형 서비스는 주소의 호스트 꼬리로 알아본다(그 회사가 내주는 주소 꼴). 꼬리는 점 경계로만 맞춘다 — 비슷한 이름의 남의 도메인을 그 줄에 세지 않는다. */
const DB_HOSTED: ReadonlyArray<{ id: string; tails: readonly string[] }> = [
  { id: 'rds', tails: ['rds.amazonaws.com', 'rds.cn-north-1.amazonaws.com.cn', 'rds.cn-northwest-1.amazonaws.com.cn'] },
  { id: 'supabase', tails: ['supabase.co', 'supabase.com'] },
  { id: 'neon', tails: ['neon.tech'] },
  { id: 'gcloud', tails: ['sql.goog'] },
];
/**
 * 등록된 데이터베이스 한 곳이 어느 줄인가 — 호스트가 관리형 서비스의 주소면 그 줄, 아니면 «다른 데이터베이스»(other). 한 곳은 한 줄에만 센다.
 *  모르는 드라이버는 어느 줄도 아니다(null) — 서버도 그런 행은 쓰지 않는다. 호스트가 없으면(주소 없이 등록) «다른 데이터베이스» 다.
 */
export function dbKindOf(driver: string | null | undefined, host?: string | null): string | null {
  const d = String(driver ?? '').trim().toLowerCase();
  if (d !== 'postgres' && d !== 'mysql') return null;
  const h = String(host ?? '').trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  for (const k of DB_HOSTED) if (k.tails.some((t) => h === t || h.endsWith('.' + t))) return k.id;
  return 'other';
}

/** 읽어 온 것 → 화면의 칸. 못 읽은 묶음은 빈 묶음이 아니라 «못 읽음» 칸 하나로 남긴다(거짓 «연결 전» 을 만들지 않는다). */
export function hubTiles(i: HubIn): HubGroups {
  const ai: HubTile[] = i.ai == null
    ? [{ key: 'ai:_', kind: 'ai', icon: '', label: 'AI 계정', word: '상태를 불러오지 못했어요', tone: 'err', pane: PANE_AI }]
    : i.ai.map((a) => ({
      key: 'ai:' + a.key, kind: 'ai' as const, icon: a.key, label: a.label, pane: PANE_AI,
      word: a.loggedIn === true ? '연결됨' : a.loggedIn === false ? '연결 전' : '눌러서 확인',
      tone: (a.loggedIn === true ? 'on' : a.loggedIn === false ? 'off' : 'unknown') as HubTone,
      ...(a.central !== undefined ? { central: a.central } : {}), ...(a.pc ? { pc: true } : {}),
    }));
  //  (#6531) 연결 전용 앱(원드라이브 · 드롭박스)은 이을 AI 계정을 여기서 정한다 — 하나로 정해지면 그 계정의 로그인을, 아니면 «차례에서 묻기» 를 싣는다.
  //   그 밖의 앱은 종전대로 서버가 권한 길의 AI 로그인을 본다. 아웃룩은 ChatGPT 만 쓰는 사람만 ChatGPT 로 잇는다(chatgptOnly).
  //  (#6584) 도우미보다 먼저 열 첫 화면(page)도 함께 싣는다 — 어느 길로 잇나에 딸린 값이다.
  const loginOf = (a: HubAppIn): Pick<HubTile, 'login' | 'connectVia' | 'askVia' | 'page'> => {
    const page = a.page ? { page: a.page } : {};
    const pick = !a.direct && connectionOnlyApp(a) && connectorProviders(a).length > 0;
    const via = pick ? connectorPick(a, ai) : !a.direct && chatgptOnly(a, ai) ? 'chatgpt' as const : null;
    if (pick && !via) return { ...page, askVia: true };
    const n = loginNeed(via ? PROVIDER_AI[via] : a.ai, ai);
    return { ...page, ...(via ? { connectVia: via } : {}), ...(n ? { login: n } : {}) };
  };
  const linkedOf = (a: HubAppIn): boolean => (typeof a.linked === 'boolean' ? a.linked : a.bucket === 'on');
  //  깃허브 · 깃랩은 코드 저장소 묶음에만 선다(CODE_APPS) — 외부 앱 묶음에서는 뺀다.
  const codeApp = new Map((i.apps ?? []).filter((a) => CODE_APPS.has(a.app)).map((a) => [a.app, a] as const));
  const apps: HubTile[] = i.apps == null
    ? [{ key: 'app:_', kind: 'app', icon: '', label: '외부 앱', word: '상태를 불러오지 못했어요', tone: 'err', pane: '' }]
    : i.apps.filter((a) => !CODE_APPS.has(a.app)).map((a, n) => ({ a, n })).sort((x, y) => (APP_ORDER[x.a.bucket] - APP_ORDER[y.a.bucket]) || (x.n - y.n))
      .map(({ a }) => ({ key: 'app:' + a.app, kind: 'app' as const, icon: a.icon ?? a.app, label: a.label, word: a.word, tone: a.bucket as HubTone, pane: a.pane ?? a.app, linked: linkedOf(a), ...(a.act ? { act: a.act } : {}), ...(a.collectionOff ? { collectionOff: a.collectionOff } : {}), ...(a.tokenCheck ? { tokenCheck: a.tokenCheck } : {}), ...(a.direct ? { direct: true } : {}), ...(a.aiRoutes ? { aiRoutes: a.aiRoutes } : {}), ...(a.own ? { own: a.own } : {}), ...(a.use ? { use: a.use } : {}), ...loginOf(a) }));
  //  코드 저장소 · 데이터베이스 — 지원하는 곳마다 줄 하나. 못 읽었으면 «못 읽음» 줄 하나(그래도 등록 화면으로 가는 길은 남긴다).
  //  깃허브 · 깃랩 줄은 그 앱의 연결 상태가 있으면 앱 줄이다 — 워크스페이스 저장소 수는 개인 연결 여부에 영향을 주지 않는다.
  const codeTile = (h: { id: string; icon: string; label: string }, n: number | null): HubTile | null => {
    const a = codeApp.get(h.id);
    if (!a) return n == null ? null : { key: 'code:' + h.id, kind: 'data', icon: h.icon, label: h.label, pane: PANE_GIT, ...count(n, '개') };
    const has = (n ?? 0) > 0;
    const showCount = has && !a.collectionOff && !a.tokenCheck;
    const linked = linkedOf(a);
    // 수집을 꺼도 이미 연결한 사람의 등록된 저장소는 집계에 남기고, 타일에는 수집 설정을 안내한다.
    const tone = has && linked && a.collectionOff ? 'on' : a.bucket as HubTone;
    const page = a.page && h.id === 'gitlab' ? gitlabPage(a.page, i.repos ?? []) : a.page;
    return { key: 'code:' + h.id, kind: 'app', icon: h.icon, label: h.label, pane: a.app,
      word: showCount ? `${a.word} · 등록 ${n}개` : a.word, tone, linked,
      ...(a.direct ? { direct: true } : {}), ...(page ? { page } : {}),
      ...(a.act ? { act: a.act } : {}), ...(a.collectionOff ? { collectionOff: a.collectionOff } : {}), ...(a.tokenCheck ? { tokenCheck: a.tokenCheck } : {}) };
  };
  const code: HubTile[] = i.repos == null
    ? [...CODE_HOSTS.map((h) => codeTile(h, null)).filter((t): t is HubTile => !!t),
      { key: 'code:_', kind: 'data', icon: 'git', label: '코드 저장소', word: '상태를 불러오지 못했어요', tone: 'err', pane: PANE_GIT }]
    : CODE_HOSTS.map((h) => codeTile(h, i.repos!.filter((u) => codeHostOf(u) === h.id).length)!);
  //  데이터베이스는 등록할 수 있는 사람(관리자)에게만 보인다. 모르는 드라이버로 등록된 것은 어느 줄에도 세지 않는다(dbKindOf).
  const dbAt = i.dbs == null ? [] : i.dbs.map((d) => dbKindOf(d?.driver, d?.host));
  const db: HubTile[] = !i.canDb ? []
    : i.dbs == null
      ? [{ key: 'db:_', kind: 'data', icon: 'database', label: '데이터베이스', word: '상태를 불러오지 못했어요', tone: 'err', pane: PANE_DB }]
      : DB_KINDS.map((k) => ({ key: 'db:' + k.id, kind: 'data' as const, icon: k.icon, label: k.label, pane: PANE_DB,
        ...count(dbAt.filter((x) => x === k.id).length, '곳') }));
  return { ai, apps, code, db };
}

/** 묶음마다 연결된 수 — 화면 머리의 한 줄과 «AI 없이 시작할까요» 물음의 근거. */
export function hubCounts(g: HubGroups): { ai: number; apps: number; data: number } {
  const on = (t: HubTile[]): number => t.filter((x) => x.tone === 'on').length;
  return { ai: on(g.ai), apps: on(g.apps), data: on(g.code) + on(g.db) };
}

/**
 * 주소의 칸 이름(#/connect/<pane>) → 오른쪽에 열 것. 모르는 이름이면 null(아무것도 고르지 않은 화면).
 *  앱은 **읽어 온 목록에 있을 때만** 연다 — 다만 목록을 못 읽었으면(앱 칸이 «못 읽음») 이름을 믿고 연다(그 앱 상세가 스스로 다시 읽는다).
 */
/**
 * (#6539) 상세가 말하는 줄 — 앱 상세는 그 상세의 **주인 줄**(app:<상세>)이다.
 *  구글 세 줄은 상세(google)를 함께 쓴다. AI 계정 길(Claude · ChatGPT 의 지메일)과 종전 구글 줄의 길은 모두 주인 줄(지메일)에 있으므로,
 *  드라이브 · 캘린더 줄을 눌러 열었거나 목록에서 캘린더가 먼저 서도 상세의 [Claude/ChatGPT 로 연결] 은 지메일 줄로 잇고 끝도 그 줄로 잰다
 *  (캘린더 줄로 이으면 «구글 캘린더를 ChatGPT 로 연결해 줘» 가 되고, 그 줄엔 AI 길이 없어 차례가 끝나지 않는다).
 *  주인 줄이 없는 상세(코드 저장소 _git · 데이터베이스 _db · 깃허브 code:github)는 종전대로 누른 줄 → 그 상세의 첫 줄.
 */
export function detailTile<T extends Pick<HubTile, 'key' | 'pane'>>(tiles: readonly T[], pane: string, row: string | null): T | null {
  return tiles.find((t) => t.pane === pane && t.key === 'app:' + pane)
    ?? tiles.find((t) => t.pane === pane && t.key === row)
    ?? tiles.find((t) => t.pane === pane)
    ?? null;
}
export function hubPane(pane: string | null | undefined, g: HubGroups): string | null {
  const p = String(pane ?? '').trim();
  if (!p) return null;
  if (p === PANE_AI) return PANE_AI;
  if (p === PANE_GIT) return PANE_GIT;
  if (p === PANE_DB) return g.db.length ? PANE_DB : null;
  if (p.startsWith('_')) return null;
  const unread = g.apps.length === 1 && g.apps[0]!.key === 'app:_';
  return unread || g.apps.some((t) => t.pane === p) || g.code.some((t) => t.pane === p) ? p : null;
}






/**
 * 처음 설정을 끝낼 때 서버에 보낼 것(me_welcome_apply).
 *  · 이름은 묻지 않는다(가입할 때 이메일 앞부분으로 정해졌다 — 바꾸려면 설정에서).
 *  · 다음 걸음은 늘 later — 연결은 이 화면에서 칸을 눌러 하므로 연결 대화(리브)를 열지 않는다.
 *  · 웹에서 받는 동안 올린 파일이 있으면 그 사실을 싣는다 — 다 올라갔으면 done, 아니면 running(끝나면 그 탭이 알린다).
 */
export function hubFinishBody(up: { uploaded: number; uploadDone: boolean }): { name: null; next: 'later'; upload?: 'running' | 'done' } {
  return up.uploaded > 0 ? { name: null, next: 'later', upload: up.uploadDone ? 'done' : 'running' } : { name: null, next: 'later' };
}


// ── 연결은 세션이 한다(2026-12-08 원준 «터미널 세션을 띄워서 걔가 브라우저를 조작하면서») ──────────────────────────

/**
 * 줄의 [연결] 을 눌렀을 때 무엇을 하나.
 *  · session — 연결 세션에 그 줄을 맡긴다(화면은 «연결하는 중» 이 된다)
 *  · detail — 그 줄의 상세(직접 설정)를 연다: AI 가 조작할 브라우저가 없는 화면(브라우저로 연 웹)이거나, 처음 설정의 데이터베이스 · 저장소 줄
 *  · need-ai — 연결된 AI 가 없다. 세션을 열지 않고 AI 계정부터 연결하게 한다
 *  (#5999 · 2026-12-10 상민 «모든 외부 앱 + 코드 저장소 + DB 에 대해 사람이 할 일 없게») 평상시에는 코드 저장소 · 데이터베이스 줄도 세션에 맡긴다.
 *   데이터베이스는 비밀번호를 금고에 받는 길(lively:<소스 이름> · session_ask_secret { db_source })이 선 뒤에 더했다.
 *   처음 설정(onboarding)의 데이터 줄은 종전대로 상세다 — 그 화면의 고르기 · 차례는 앱 줄만 다룬다.
 */
export type ConnectWay = 'session' | 'detail' | 'need-ai';
/** 세션에 맡기는 데이터 묶음 — 그 묶음의 연결 스킬(liv-connect-git …)이 있는 것만. */
export const SESSION_DATA: ReadonlySet<'db' | 'git'> = new Set<'db' | 'git'>(['git', 'db']);
export function connectWay(t: Pick<HubTile, 'kind'> & Partial<Pick<HubTile, 'pane'>>, env: { aiOn: number; canDrive: boolean; onboarding?: boolean }): ConnectWay {
  if (!env.canDrive) return 'detail';
  if (t.kind !== 'app') {
    const dk = dataKindOf({ kind: t.kind, pane: t.pane ?? '' });
    if (!dk || !SESSION_DATA.has(dk) || env.onboarding) return 'detail';
  }
  return Number.isFinite(env.aiOn) && env.aiOn >= 1 ? 'session' : 'need-ai';
}

const SAY_HOW = '옆 브라우저를 직접 조작해서 끝까지 진행하고, 로그인처럼 내가 해야 하는 것만 넘겨 줘.';
/** 연결 세션에 넣을 말 — 앱 이름을 그대로 싣는다(세션의 연결 스킬이 그 앱의 길을 고른다). */
export function connectSay(label: string): string {
  const name = String(label ?? '').trim();
  return name ? `라이블리 liv-connect 스킬로 ${name} 연결해 줘. ${SAY_HOW}` : `라이블리 liv-connect 스킬로 외부 앱 연결 도와줘. ${SAY_HOW}`;
}
/** 받침이 있으면 «을», 없으면 «를» — 구글을 · 노션을 · 지라를. 한글이 아니면 «를». */
function objJ(w: string): string {
  const c = w.charCodeAt(w.length - 1);
  return c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 !== 0 ? '을' : '를';
}
/**
 * (#5999) 앱을 **그 AI 계정에 연결하는 길**로 맡기는 말 — 상세의 [ChatGPT 로 연결] 이 넣는다. 앱 이름과 AI 이름(ChatGPT)을 함께 싣는다:
 *  입구 스킬(liv-connect)이 앱 스킬로 넘기고, 앱 스킬의 «길 고르기» 가 말에 든 «ChatGPT 로» 를 보고 그 길의 스킬(liv-connect-chatgpt)로 간다.
 *  이름을 싣지 않으면 도우미는 권하는 길(Claude 커넥터 · 라이블리 앱)을 고른다 — 사람이 누른 길이 아니다.
 */
export function connectSayVia(label: string, provider: AppAiProvider): string {
  const name = String(label ?? '').trim();
  const ai = provider === 'chatgpt' ? AI_BRAND.codex! : provider === 'claude' ? AI_BRAND.claude! : String(provider);
  const skill = provider === 'claude' ? 'liv-connect-claude' : 'liv-connect';
  return name ? `라이블리 ${skill} 스킬로 ${name}${objJ(name)} ${ai} 로 연결해 줘. ${SAY_HOW}` : `라이블리 ${skill} 스킬로 ${ai} 에 앱을 연결하는 걸 도와줘. ${SAY_HOW}`;
}
/**
 * (#5999 · 2026-12-15) 쉬던 도우미를 다시 불러 **같은 연결을 이어 갈 때** 덧붙이는 한 줄. 다시 부른 도우미는 새 대화라 앞에서 한 일을 모른다 —
 *  «처음부터 다시» 가 아니라 «하던 것을 이어서» 라는 것과, 사람이 그사이 로그인을 마쳤을 수 있다는 것을 알려 준다(연결 스킬은 상태를 먼저 읽고 이어 간다).
 */
export const SAY_RESUME = '앞서 하던 연결을 이어서 하는 거야. 내가 하던 로그인은 이미 마쳤을 수 있으니, 지금 연결 상태부터 확인하고 남은 것만 진행해 줘.';
/**
 * (#6505 · 2026-12-17 상민 «건너뛰기 누르면 어차피 다음 거 연결 진행하라고 프롬프트 가지 않음?? 그 앞에 유저가 건너뛰기를 눌렀습니다 정도 붙이든가»)
 *  사람이 [건너뛰기] 로 넘긴 앱이 있으면 다음에 도우미에게 맡기는 말 앞에 붙이는 머리. [건너뛰기] 는 화면의 차례만 넘긴다 — 도우미는 그 앱을 하던
 *  중일 수 있고, 머리가 없으면 다음 말을 «하던 것을 끝내고 다음으로» 로 읽는다(실측 2026-12-17: 피그마를 끝까지 연결하고 «Moving on to ClickUp»).
 *  머리는 도우미 대화 기록에도 남아, 사람이 정말 눌렀는지를 나중에 가릴 근거가 된다.
 *  한 줄로 둔다(입력칸에서 줄바꿈이 먼저 보내질 수 있다). 맨 앞 낱말(SAY_SKIP_LEAD)로 connectSayFrom 이 걷어 낸다.
 */
export const SAY_SKIP_LEAD = '사용자가 [건너뛰기]를 눌렀어';
/** skipped — 건너뛴 일의 이름(«피그마 연결» · «Claude 자료 정리 승인» — 부르는 쪽이 칸의 종류로 짓는다). 비었으면 다음 말 그대로. */
export function connectSaySkipped(skipped: readonly string[], next: string): string {
  const names = skipped.map((x) => String(x ?? '').trim()).filter(Boolean);
  if (!names.length) return next;
  const list = names.join(' · ');
  const c = list.charCodeAt(list.length - 1);
  const j = c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 !== 0 ? '은' : '는';
  return `${SAY_SKIP_LEAD} — ${list}${j} 건너뛴다. 그 작업을 하던 중이면 거기서 멈추고, 이어서 이것만 해 줘: ${next}`;
}
/**
 * (#5999) 이 화면이 맡기지 않은 도우미의 마지막 지시에서 «맡긴 연결의 말» 을 되찾는다 — 가져오기가 맡기는 꼴일 때만. 이어 하기로 붙은 뒷말은 떼고
 *  처음 말만 준다(거듭 붙지 않게). 다른 꼴([완료] 를 눌렀다는 말 · 사람이 따로 넣은 말)이면 null — 그때는 앱을 정하지 않은 말로 이어 간다.
 *  (#6505) 건너뛰기 머리(SAY_SKIP_LEAD)가 붙은 말이면 머리를 걷고 그 뒤의 맡긴 말을 본다.
 */
export function connectSayFrom(prompt: string | null | undefined): string | null {
  let p = String(prompt ?? '').trim();
  if (p.startsWith(SAY_SKIP_LEAD)) { const at = p.search(/라이블리 liv-connect(?:-[a-z]+)? 스킬로 /); p = at > 0 ? p.slice(at) : ''; }
  if (!/^라이블리 liv-connect(?:-claude)? 스킬로 /.test(p)) return null;
  const at = p.indexOf(SAY_RESUME);
  return (at < 0 ? p : p.slice(0, at)).trim() || null;
}
/** (#5999) 이어 하기 말에 앞 도우미의 마지막 말을 옮길 때의 머리. */
export const SAY_LAST = '앞서 돕던 도우미가 마지막으로 한 말은 이거야(참고만 하고, 다르면 지금 상태를 믿어 줘): ';
/**
 * (#5999) 이어서 하기로 다시 맡기는 말 — 처음 맡긴 말(base) 뒤에 이어 하기 한 줄을 붙인다. base 가 없으면(이 화면이 맡긴 적 없는 도우미 · 앱을 정하지 않은 일감)
 *  앱을 정하지 않은 연결 말에 붙인다. base 는 늘 **처음 맡긴 말**을 준다 — 이어 하기를 거듭해도 한 줄만 붙는다.
 */
export function connectSayResume(base: string | null | undefined, said?: string | null): string {
  const b = String(base ?? '').trim();
  //  앞 도우미가 마지막으로 한 말 — 새 도우미는 앞 대화를 모른다. 말로 묻고 턴을 끝낸 도우미가 닫혔으면 이 한 줄이 없을 때 물음부터 사라진다.
  //   옮긴 말이지 지시가 아니다(웹에서 읽은 글이 섞였을 수 있다) — «참고만» 이라 적고, 줄바꿈 · 겹화살괄호를 걷어 인용이 한 줄 안에서 끝나게 한다.
  const last = String(said ?? '').replace(/[«»]/g, '').replace(/\s+/g, ' ').trim().slice(0, HELPER_NOTE_MAX);
  return `${b || connectSay('')} ${SAY_RESUME}${last ? ` ${SAY_LAST}«${last}»` : ''}`;
}
/**
 * 데이터베이스 · 코드 저장소 줄을 맡기는 말(#5999) — 스킬 이름과 그 줄의 이름(Supabase · 다른 Git 서버 …)을 그대로 싣는다.
 *  줄을 정하지 않았으면(상세 머리의 단추) 이름 없이 맡긴다 — 스킬이 어느 곳인지부터 잰다.
 */
export function connectSayData(kind: 'db' | 'git', label: string): string {
  //  묶음 이름 그대로(DATA_GROUP_LABEL — 줄을 정하지 않고 상세 머리에서 맡겼다)면 이름 없이 맡긴다.
  const raw = String(label ?? '').trim();
  const name = raw === DATA_GROUP_LABEL[kind] ? '' : raw;
  //  (#6539) «다른 데이터베이스» · «다른 Git 저장소» 처럼 이름이 이미 묶음 말로 끝나면 묶음 말을 겹쳐 붙이지 않는다(둘 다 받침 없음 — 를).
  if (name && name.endsWith(kind === 'db' ? '데이터베이스' : '저장소')) {
    return `라이블리 liv-connect-${kind} 스킬로 ${name}를 연결해 줘. ${SAY_HOW}`;
  }
  return kind === 'db'
    ? `라이블리 liv-connect-db 스킬로 ${name ? name + ' ' : ''}데이터베이스를 연결해 줘. ${SAY_HOW}`
    : `라이블리 liv-connect-git 스킬로 ${name ? name + '의 ' : ''}코드 저장소를 연결해 줘. ${SAY_HOW}`;
}
/** 묶음의 이름 — 어느 줄인지 모르고 맡길 때의 차례 칸 이름(상세를 주소로 바로 열었다). */
export const DATA_GROUP_LABEL: Readonly<Record<'db' | 'git', string>> = { db: '데이터베이스', git: '코드 저장소' };
/**
 * 상세의 [연결] 을 세션에 맡길까 — 평상시이고 그 줄을 세션에 맡길 수 있을 때만(AI 가 없으면 AI 계정부터 — 그것도 맡기는 길이다).
 *  ★ 처음 설정에서는 맡기지 않는다: 그 화면의 연결은 «고르기 → 창 → 차례» 를 거쳐서만 시작하고(자료 정리 승인 칸이 앞선다), 상세의 단추가
 *   그 순서를 건너뛰면 안 된다(격리 리뷰 2026-12-10).
 */
export function detailHandsOff(t: (Pick<HubTile, 'kind'> & Partial<Pick<HubTile, 'pane'>>) | null | undefined, env: { aiOn: number; canDrive: boolean; onboarding?: boolean }): boolean {
  return !!t && !env.onboarding && connectWay(t, env) !== 'detail';
}
/** 줄 글의 «몇 곳» — «2곳 연결됨» · «저장소 3개» → 그 수, 수가 없으면(«연결 전») 0. */
export function tileCount(word: string | null | undefined): number {
  const m = /(\d+)/.exec(String(word ?? ''));
  return m ? Number(m[1]) : 0;
}
/** 데이터 줄이 어느 묶음인가 — 데이터베이스(db) · 코드 저장소(git). 앱 줄 · 그 밖은 null. */
export function dataKindOf(t: Pick<HubTile, 'kind' | 'pane'>): 'db' | 'git' | null {
  if (t.kind !== 'data') return null;
  return t.pane === PANE_DB ? 'db' : t.pane === PANE_GIT ? 'git' : null;
}

/**
 * 자료 정리 승인을 맡기는 말(#5965 · 2026-12-09) — «자료 정리 승인» 이라는 말을 그대로 싣는다(연결 스킬이 이 말로 승인 길을 고른다).
 *  brand 는 사람이 아는 AI 이름(Claude · ChatGPT).
 */
export function connectSaySeat(brand: string): string {
  const name = String(brand ?? '').trim() || 'AI';
  return `라이블리 liv-connect 스킬로 ${name} 자료 정리 승인을 해 줘. 옆 브라우저를 직접 조작해서 끝까지 진행하고, 로그인처럼 내가 해야 하는 것만 넘겨 줘.`;
}

// ── 고르기 · 차례(2026-12-09 원준 «처음 설정 2단계는 골라서 [다음] · 하나씩 차례로») ─────────────────────────────

/**
 * 연결 전용 앱인가 — 원드라이브 · 드롭박스처럼 Claude · ChatGPT 계정에 연결해 두고 «연결 확인» 으로 끝나는 앱(서버 길의 connection_only).
 *  쓸 수 있는 AI 길 가운데 모으는 길이 하나라도 있으면(아웃룩의 Claude — #6921) 아니다. 그 앱은 다른 모으는 앱처럼 잇는다.
 *  이런 앱도 다른 앱과 똑같이 고른다(pickable 머리말의 규칙) — 이 판정은 «어느 AI 계정으로 이을까» 를 정할 때만 쓴다.
 */
export function connectionOnlyApp(t: Pick<HubTile, 'aiRoutes'>): boolean {
  const rs = Object.values(t.aiRoutes ?? {}).filter((r) => !!r);
  return rs.some((r) => r.connectionOnly) && !rs.some((r) => !r.connectionOnly && r.state !== 'off');
}
/** (#6921) 이어진 것이 연결 전용 길뿐인 칸인가 — 모으는 곳이 없으니 모으는 앱의 서랍을 열지 않는다. 연결 전용 앱은 늘 그렇다. */
export function connectedOnly(t: Pick<HubTile, 'aiRoutes'> & Partial<Pick<HubTile, 'own'>>): boolean {
  if (connectionOnlyApp(t)) return true;
  const c = t.aiRoutes?.claude, g = t.aiRoutes?.chatgpt;
  return !!g?.connectionOnly && g.state === 'connected' && t.own?.linked !== true && c?.state !== 'connected' && c?.state !== 'reconnect';
}
/**
 * (#6921) 모으는 Claude 길이 있는 앱(아웃룩)을 그래도 ChatGPT 로 이을까 — ChatGPT 연결을 고치는 때이거나 ChatGPT 에만 로그인돼 있을 때.
 *  그 밖에는 묻지 않고 모으는 길로 간다. Claude 로 이미 이은 사람은 늘 그 길이다.
 */
function chatgptOnly(t: Pick<HubTile, 'aiRoutes'>, ai: ReadonlyArray<Pick<HubTile, 'icon' | 'tone'>>): boolean {
  const c = t.aiRoutes?.claude, g = t.aiRoutes?.chatgpt;
  if (!g?.connectionOnly || g.state === 'off' || c?.state === 'connected' || c?.state === 'reconnect') return false;
  const on = (p: AppAiProvider): boolean => ai.some((a) => a.icon === PROVIDER_AI[p] && a.tone === 'on');
  return g.state === 'reconnect' || (on('chatgpt') && !on('claude'));
}
/** AI 계정(제공자) → 그 AI 줄의 하네스 키. ChatGPT 계정은 코덱스로 로그인한다. */
export const PROVIDER_AI: Readonly<Record<AppAiProvider, string>> = { claude: 'claude', chatgpt: 'codex' };
/** 연결 전용 앱을 이을 수 있는 AI 계정 — 그 길이 있고 꺼져 있지 않은 것(관리자가 막음 · 내가 꺼 둠 · 못 읽음은 빠진다). Claude → ChatGPT 차례. */
export function connectorProviders(t: Pick<HubTile, 'aiRoutes'>): AppAiProvider[] {
  return (['claude', 'chatgpt'] as const).filter((p) => { const r = t.aiRoutes?.[p]; return !!r && !!r.connectionOnly && r.state !== 'off'; });
}
/**
 * (#6531 · 2026-12-17 상민 «클로드나 챗지피티 중 하나만 연결돼 있으면 굳이 연결 방법 선택 안 해도 되잖아») 연결 전용 앱을 **어느 AI 계정으로 이을까** —
 *  고를 것이 하나뿐이면 그것, 아니면 null(가져오기 창에서 그 앱의 차례가 오면 사람이 고른다).
 *  · 이을 수 있는 계정이 하나 → 그 계정
 *  · 다시 로그인이 필요한 길이 하나 → 그 계정(이미 이어 둔 연결을 고치는 일이다)
 *  · 연결된(로그인된) AI 계정이 하나 → 그 계정 — AI 줄의 «연결됨»(tone on)은 사람이 가져오기 화면에서 보는 그 말이다
 *  · 둘 다 연결됨 · 둘 다 연결 전 · 이을 수 있는 계정이 없음 → null
 */
export function connectorPick(t: Pick<HubTile, 'aiRoutes'>, ai: ReadonlyArray<Pick<HubTile, 'icon' | 'tone'>>): AppAiProvider | null {
  const can = connectorProviders(t);
  if (can.length <= 1) return can[0] ?? null;
  const fix = can.filter((p) => t.aiRoutes?.[p]?.state === 'reconnect');
  if (fix.length === 1) return fix[0]!;
  const on = can.filter((p) => ai.some((a) => a.icon === PROVIDER_AI[p] && a.tone === 'on'));
  return on.length === 1 ? on[0]! : null;
}
/**
 * 고른 연결 전용 앱의 차례 칸 — 정한 AI 계정의 길(appViaItem)이되 **열쇠는 그 줄의 열쇠**다: 고른 칸 · 건너뜀 · 차례 얼굴 · «로그인하면 이어서» 가
 *  모두 줄의 열쇠로 그 칸을 찾는다. (상세의 [Claude로 연결] 이 만드는 칸은 한 앱의 두 계정을 따로 돌리려고 열쇠에 계정을 붙인다 — 그쪽은 그대로다.)
 */
export function connectorItem(t: Pick<HubTile, 'key' | 'icon' | 'label' | 'aiRoutes'>, provider: AppAiProvider): PlanItem {
  return { ...appViaItem(t, provider), key: t.key };
}
/**
 * (#6531) 가져오기 창에서 그 앱의 차례에 묻는 말 — 어느 계정으로 연결할까. on = 이을 수 있는 계정 가운데 연결된(로그인된) 수.
 *  둘 다 연결돼 있으면 그 사실을, 둘 다 아니면 고른 계정에 로그인하면 이어진다는 것을 말한다(고르면 로그인 차례가 그 앞에 선다).
 *  하나만 연결된 채로 묻는 것은 물음이 선 뒤에 바뀐 때뿐이다(차례가 올 때 하나면 묻지 않는다) — 그때는 사실만 말한다.
 */
export function askViaWords(label: string, on: number): { t: string; s: string } {
  const name = String(label ?? '').trim() || '이 앱';
  const o = name + objJ(name);
  return {
    t: `${o} 어느 계정으로 연결할까요?`,
    s: on >= 2 ? `Claude와 ChatGPT가 모두 연결돼 있어요. ${o} 연결할 계정을 골라 주세요.`
      : on <= 0 ? `${o} 연결하려면 Claude나 ChatGPT 계정이 필요해요. 고른 계정에 로그인하면 이어서 연결해요.`
        : `${o} Claude나 ChatGPT 계정으로 연결해요. 쓰실 계정을 골라 주세요.`,
  };
}
/** (#6531) 차례에서 계정을 고르는 단추의 말 — 상세의 연결 단추와 같은 꼴(«Claude로 연결»). */
export function askViaButton(p: AppAiProvider): string {
  return `${p === 'chatgpt' ? AI_BRAND.codex! : AI_BRAND.claude!}로 연결`;
}

/**
 * 처음 설정 2단계에서 고를 수 있는 줄인가 — 연결 세션이 맡을 수 있는 앱 줄(깃허브 · 깃랩 줄 포함)이고 아직 연결 전인 것.
 *  이미 연결됨(linked · on) · 준비 필요(soon) · 못 읽음(err) · 누를 곳 없음 · 다른 Git 서버는 고르지 않는다.
 *  «확인 필요»(half)라도 연결이 끝나지 않았으면(다시 로그인 필요) 고를 수 있다.
 *  ★ 데이터베이스 줄도 고른다(2026-12-11 원준 «왜 데이터베이스는 선택해서 연결하는 거 안 되나 · 우상단에 체크박스가 없네») —
 *   #5999 부터 데이터베이스도 연결 세션이 맡는다(차례 칸 kind 'db'). 아직 한 곳도 없는 줄(연결 전)만 — 이미 연결된 줄에 하나 더는 상세에서.
 *  ★ 규칙(#6531 · 2026-12-17 상민 «아웃룩은 다른 앱이랑 같이 선택해서 자동연결이 안 되고 연결 방법 선택이라 뜬다 · ux 개 안 좋아 ·
 *   이렇게 ux 안 좋은 방식으로 앱 추가되지 않게 해»): **연결 전인 앱 줄은 길이 어떻게 생겼든 모두 고를 수 있다.**
 *   연결 방법(어느 AI 계정 · 어느 길)을 정해야 하는 앱이라고 목록에서 빼거나 «연결 방법 선택» 같은 칸으로 상세에 돌려보내지 않는다 —
 *   · 고를 것이 하나뿐이면 묻지 않는다(connectorPick — 연결된 AI 계정이 하나면 그 계정).
 *   · 정말 골라야 하면 가져오기 창에서 **그 앱의 차례가 왔을 때** 묻는다(askVia 칸 — 차례가 그 자리에서 사람을 기다린다).
 *   시험이 이 규칙을 지킨다(connect-hub-view.test RULE1 — 길의 생김새마다 연결 전 앱 줄은 체크칸).
 */
export function pickable(t: Pick<HubTile, 'kind' | 'tone' | 'pane' | 'linked'>): boolean {
  if (t.kind === 'data') return t.pane === PANE_DB && (t.tone === 'off' || t.tone === 'unknown');
  return t.kind === 'app' && !!t.pane && !t.linked && (t.tone === 'off' || t.tone === 'unknown' || t.tone === 'half');
}

/**
 * 차례 한 칸 — AI 로그인(login) · 자료 정리 승인(seat) · 연결할 앱 줄(app) · 데이터베이스 줄(db) · 코드 저장소 줄(git). 열쇠는 그 줄의 열쇠.
 *  from — 데이터 줄을 맡길 때의 그 줄 글(«연결 전» · «2곳 연결됨»). 그 줄은 여러 곳을 셀 수 있어 «연결됨» 만으로는 끝을 알 수 없다 — 글이 바뀌어야 끝이다.
 */
/** way 'direct' — (#5999) AI 없이 가져오기 창이 허용 화면을 바로 여는 앱 칸. 없으면 연결 AI 가 맡는다.
 *  (#5999 · 2026-12-15) ai — (앱 칸) 이 앱을 이으려면 먼저 로그인해야 하는 AI. 그 로그인 칸을 건너뛰면 이 칸도 같이 건너뛴다(loginSkips).
 *  via — (앱 칸) 상세에서 고른 AI 경로와 앱 줄. 한 앱의 두 경로를 별개의 작업으로 진행한다.
 *  askVia — (앱 칸 · #6531) 연결 전용 앱인데 이을 AI 계정을 아직 정하지 않았다 — 이 칸의 차례가 오면 창이 «어느 계정으로?» 를 묻고,
 *   고르면 그 자리가 [그 계정의 로그인(필요하면), 그 계정의 길(connectorItem)] 로 바뀐다. 도우미에게 맡기지 않는 사람 차례다.
 *  ownRoute — (앱 칸 · #6749) 라이블리 자신의 길(라이블리 앱 · 토큰)이 이어져야 끝이다. 같은 앱이 AI 계정으로만 이어진 것은 끝으로 치지 않는다.
 *  pc — (로그인 칸) 내 컴퓨터에는 이미 로그인돼 있다. again — (로그인 칸) 이미 로그인돼 있어도 새로 로그인한다(곧 끝남 · 다시 로그인).
 */
export interface PlanItem { key: string; kind: 'login' | 'seat' | 'app' | 'db' | 'git' | 'agent'; label: string; icon: string; from?: string; way?: 'direct'; unifiedSlack?: true; ai?: string; pc?: boolean; again?: boolean; checkOnly?: boolean; connectionOnly?: boolean; askVia?: true; ownRoute?: true; slackFirst?: true; via?: { provider: AppAiProvider; tileKey: string } }
/** 차례 칸의 얼굴 — 끝 · 건너뜀 · 연결 중 · 내 차례(브라우저가 사람에게 넘김) · 대기. */
export type StepState = 'done' | 'skip' | 'doing' | 'turn' | 'wait';
/** 자료 정리 승인 칸의 아랫줄. */
export const SEAT_SUB = '자료 정리 승인';
/** (#5999) AI 로그인 칸의 아랫줄. */
export const LOGIN_SUB = '로그인';
/** (#5999) AI 로그인 칸 하나 — 브라우저나 도우미가 아니라 이 화면의 로그인 칸(AI 줄 아래의 것)이 맡는다. */
export function loginItem(n: LoginNeed): PlanItem {
  return { key: 'login:' + n.ai, kind: 'login', label: n.label, icon: n.ai, ...(n.pc ? { pc: true } : {}) };
}
export function appViaItem(t: Pick<HubTile, 'key' | 'icon' | 'label' | 'aiRoutes'>, provider: AppAiProvider): PlanItem {
  return { key: `${t.key}:${provider}`, kind: 'app', label: t.label, icon: t.icon,
    ...(t.aiRoutes?.[provider]?.connectionOnly ? { connectionOnly: true } : {}),
    ai: provider === 'chatgpt' ? 'codex' : 'claude', via: { provider, tileKey: t.key } };
}
/** (#6921) AI 직접 사용의 허용 하나 — linked: 이 사람이 허용을 마쳤고 AI 에게 도구가 보인다. */
export interface DirectUseTile { linked: boolean }
const USE_KEY = 'use:';
/** AI 직접 사용의 허용 화면 — 앱마다 그 서비스의 공식 도구 서버가 여는 승인 시작 주소. 여기 있는 앱만 그 칸이 선다. */
const USE_PAGES: ReadonlyMap<string, string> = new Map([
  ['notion', 'https://mcp.notion.com/authorize'],
  ['linear', 'https://mcp.linear.app/authorize'],
]);
/** 연결 상태의 direct_use → 줄에 싣는 값. 사람이 직접 사용을 꺼 두었거나(tools_on) 서버가 지금 켤 수 없다고 하면(null) 싣지 않는다. */
export function directUseIn(a: Pick<ConnectAppIn, 'app' | 'direct_use' | 'tools_on'>): { use?: DirectUseTile } {
  const u = a.direct_use;
  if (!u || a.tools_on === false || !USE_PAGES.has(a.app)) return {};
  return { use: { linked: u.connected === true && u.tools > 0 } };
}
/** 차례에 세울 «AI 직접 사용» 칸 — 허용이 아직이면 그 칸, 할 것이 없으면 null. */
export function directUseItem(t: Pick<HubTile, 'key' | 'label' | 'icon'> & Partial<Pick<HubTile, 'use'>>): PlanItem | null {
  if (!t.use || t.use.linked || !t.key.startsWith('app:')) return null;
  return { key: USE_KEY + t.key.slice(4), kind: 'app', label: `${t.label} 직접 사용`, icon: t.icon, way: 'direct' };
}
/** «AI 직접 사용» 칸인가 — 맞으면 그 앱의 줄 열쇠(app:notion), 아니면 null. */
export function directUseTileKey(key: string): string | null {
  return key.startsWith(USE_KEY) ? 'app:' + key.slice(USE_KEY.length) : null;
}
/** 앱 연결을 건너뛰면 함께 건너뛸 «AI 직접 사용» 칸 — 로그인하지 않은 서비스의 허용을 이어서 묻지 않는다. */
export function directUseSkips(plan: ReadonlyArray<PlanItem>, c: Pick<PlanItem, 'key'>): string[] {
  return plan.filter((x) => directUseTileKey(x.key) === c.key).map((x) => x.key);
}
/** (#5999) 로그인 칸을 건너뛸 때 함께 건너뛸 칸 — 그 AI 로 이어야 하는 앱들(로그인 없이는 이을 수 없다). 다른 앱은 그대로 간다. */
export function loginSkips(plan: ReadonlyArray<PlanItem>, login: Pick<PlanItem, 'icon'>): string[] {
  return plan.filter((x) => x.kind === 'app' && x.ai === login.icon).map((x) => x.key);
}
/**
 * (#5999 · 2026-12-15 윤상민 «중앙(증류)로그인 플로우를 가져오기 앱 내에 구현») 그 AI 의 로그인 흐름에 **자료 정리 승인** 걸음이 있나.
 *  서버의 판정만 따른다(화면이 까닭을 다시 따지지 않는다): 필요하다고 했고(needed) · 그 AI 가 화면에서 승인할 수 있고(inline) · 아직 받을 것이 남았을 때만(ok 에 없음).
 *  모르면(hl null) 두지 않는다. explicit — 사람이 그 AI 를 짚어 왔다(주소 · 다시 로그인): 그 AI 만 본다. 아니면 다른 AI 의 승인이 이미 있으면 묻지 않는다(seatFor 와 같다).
 */
type ApprovalStatus = { needed: boolean; ok: readonly string[]; have: readonly string[] };

export function loginSeat(ai: { ai: string; label: string }, hl: ApprovalStatus | null, inline: Readonly<Record<string, boolean | undefined>>, explicit: boolean): PlanItem | null {
  if (!hl || hl.needed !== true || inline[ai.ai] !== true || hl.ok.includes(ai.ai)) return null;
  if (!explicit && hl.have.some((k) => inline[k] === true)) return null;
  return { key: 'seat:' + ai.ai, kind: 'seat', label: ai.label, icon: ai.ai };
}
/**
 * (#5999) 그 AI 계정에 연결해 둔 앱으로 **지금 자료를 모으나** — 사람에게 «모으기» 를 말해도 되나. 잣대는 길 하나(routeCollects)다: ChatGPT 로 모으기가 켜지는 판에서
 *  그 함수를 고치면 이 말들도 함께 바뀐다.
 */
export function aiCollects(ai: string | null | undefined): boolean {
  return routeCollects({ kind: 'ai', provider: ai === 'codex' ? 'chatgpt' : null });
}
/** (#5999) 로그인 흐름으로 온 까닭(주소의 why) 가운데 «이미 로그인돼 있어도 다시» 인 것 — 건너뛰면 온 까닭이 풀리지 않는다. */
export const RELOGIN_WHY: ReadonlySet<string> = new Set(['soon', 'ended', 'again']);
/** 'YYYY-MM-DD' → «12월 20일». 꼴이 아니면 빈 글. */
export function dayWord(ends: string | null | undefined): string {
  const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(ends ?? ''));
  return m ? `${Number(m[1])}월 ${Number(m[2])}일` : '';
}
/**
 * (#5999) 로그인 칸의 까닭 한 줄 — 비개발자의 말로. 까닭을 모르면(없음 · 모르는 값) 컴퓨터에 로그인돼 있는 사람에게는 «왜 또» 를, 아니면 무엇에 쓰는지만 말한다.
 *  label 은 Claude · ChatGPT — 둘 다 받침 없이 읽는다(가 · 를). ai 는 하네스 키 — 그 AI 로 아직 모으지 않으면(aiCollects) «모은다» 고 말하지 않는다.
 */
export function loginReason(label: string, o: { why?: string | null; ends?: string | null; pc?: boolean; ai?: string | null; connectionOnly?: boolean } = {}): string {
  const day = dayWord(o.ends);
  if (o.connectionOnly || !aiCollects(o.ai)) {
    switch (o.why) {
      case 'soon': return `${label} 로그인이 ${day ? day + '에' : '곧'} 끝나요. 지금 다시 로그인해 두면 끊기지 않고 쓸 수 있어요.`;
      case 'ended': return `${label} 로그인이 ${day ? day + '에 ' : ''}만료됐어요. 다시 로그인하면 계속 쓸 수 있어요.`;
      case 'app': return o.pc
        ? `내 컴퓨터에는 이미 로그인돼 있지만, ${label}에 연결해 둔 앱을 라이블리가 확인하려면 여기서도 한 번 로그인해야 해요.`
        : `${label}에 연결해 둔 앱을 라이블리가 확인하려면 한 번 로그인해야 해요.`;
      default: break;
    }
  }
  switch (o.why) {
    case 'soon': return `${label} 로그인이 ${day ? day + '에' : '곧'} 끝나요. 지금 다시 로그인해 두면 자료 모으기가 끊기지 않아요.`;
    case 'ended': return `${label} 로그인이 ${day ? day + '에 ' : ''}만료되어 자료 가져오기가 멈췄어요. 다시 로그인하면 계속 가져와요.`;
    case 'distill': return `모은 자료를 ${label}가 정리하려면 로그인이 필요해요.`;
    case 'again': return `${label}에 새로 로그인해 주세요. 지금 로그인을 새 로그인으로 바꿔요.`;
    case 'pc': return `내 컴퓨터에는 이미 로그인돼 있지만, 라이블리에는 아직이에요. 여기서도 한 번 로그인해 주세요.`;
    case 'app': return o.pc
      ? `내 컴퓨터에는 이미 로그인돼 있지만, ${label}에 연결해 둔 앱의 자료를 라이블리가 읽으려면 여기서도 한 번 로그인해야 해요.`
      : `${label}에 연결해 둔 앱의 자료를 라이블리가 읽으려면 한 번 로그인해야 해요.`;
    default: return o.pc ? loginReason(label, { why: 'pc', ai: o.ai }) : `라이블리에서 ${label}를 쓰려면 한 번 로그인해 주세요.`;
  }
}
/** (#5999) 자료 정리 승인 칸의 한 줄. */
export function seatReason(label: string): string { return `모은 자료를 ${label}가 정리할 수 있게 한 번만 더 허용해 주세요.`; }

/**
 * 차례 맨 앞에 자료 정리 승인을 둘까 — 둔다면 어느 AI 인가.
 *  · 서버가 그 자격을 따로 요구하고(needed) · 로그인을 마친 AI 중 화면에서 승인할 수 있는 것(inline — 클로드 · 코덱스)이 있고
 *    · 그런 AI 중 하나도 승인을 받아 두지 않았을 때만 — 그 첫 AI(목록 차례).
 *  · 현황을 모르면(hl null) 두지 않는다(처음 설정을 막지 않는다).
 *  ai 는 연결 화면의 AI 줄(icon = 하네스 키 · label = 사람이 아는 이름 · tone on = 로그인됨).
 */
export function seatFor(ai: ReadonlyArray<Pick<HubTile, 'icon' | 'label' | 'tone'>>, hl: ApprovalStatus | null,
  inline: Readonly<Record<string, boolean | undefined>>): { harness: string; label: string } | null {
  if (!hl || hl.needed !== true) return null;
  const on = ai.filter((a) => a.tone === 'on' && inline[a.icon] === true);
  if (on.some((a) => hl.have.includes(a.icon))) return null;
  const needed = on.find((a) => !hl.ok.includes(a.icon));
  return needed ? { harness: needed.icon, label: needed.label } : null;
}

/**
 * (#6324 2026-12-20 원준 «로그인 한 번에 그 팝업에서 다 되게 했는데 … 그 다음 아예 모달 띄워서 첫번째가 클로드 연결을 한 번 더») AI 카드의 로그인 칸에서
 *  로그인을 마친 뒤 **같은 칸에서** 이어 받을 것 — 나중에 다른 창에서 다시 묻지 않으려고 지금 받는다. 서버가 이 사람에게 필요하다고 할 때만이다.
 *  · 'central' — 이 PC 에만 로그인한 Claude 다. 라이블리 서버(중앙 컴퓨터)의 Claude 로그인이 없고, 서버가 그 AI 를 쓸 일이 있다
 *    (자료 정리 승인이 필요한데 세션 로그인을 빌려 쓸 수 있다 · 처음 설정 · 고른 앱이 Claude 계정 길). 서버 로그인 하나가 자료 정리도 맡는다
 *    (서버 headlessNeedOf «session_login»). PC 의 로그인은 서버로 옮기지 않는다 — 둘이 나눠 쓰면 갱신이 서로를 끊는다(#6237).
 *  · 'seat' — 자료 정리 승인(사람 없이 도는 작업의 자격)만 남았다(ChatGPT · 세션 로그인을 빌려 쓰지 않는 워크스페이스의 Claude).
 *  · null — 더 받을 것이 없다 · 모른다(hl null 이면 승인은 열지 않는다 — 처음 설정 끝의 승인 창이 다시 잰다. 서버가 곧 쓰는(wantsServer) 서버 로그인은 연다).
 *  pc — 방금 마친 로그인이 이 PC 의 것인가. central — 서버의 그 AI 로그인이 있나. shared — 서버의 그 AI 계정이 공용인가(그 로그인은 남의 것까지 바꾼다 — 이어 열지 않는다).
 */
export function loginNext(o: {
  ai: string; pc: boolean; central: boolean; shared?: boolean;
  hl: (ApprovalStatus & { lease?: boolean }) | null;
  inline: Readonly<Record<string, boolean | undefined>>;
  /** 서버가 곧 그 AI 를 쓴다 — 처음 설정이거나 고른 앱이 그 AI 계정 길이다. */
  wantsServer: boolean;
}): 'central' | 'seat' | null {
  if (o.inline[o.ai] !== true) return null;
  const seat = !!o.hl && o.hl.needed === true && !o.hl.ok.includes(o.ai);
  const lease = o.ai === 'claude' && o.hl?.lease !== false;
  if (o.ai === 'claude' && o.pc && !o.central) {
    if (o.shared) return null;
    if (o.wantsServer || (seat && lease)) return 'central';
  }
  //  서버의 Claude 로그인이 자료 정리도 맡는다 — 방금 서버에 로그인했거나 이미 돼 있으면 따로 승인을 묻지 않는다(그 로그인이 판에 막 닿는 사이 hl 이 늦어도).
  if (lease && (o.central || !o.pc)) return null;
  return seat ? 'seat' : null;
}

/**
 * 처음 설정을 끝내려는 순간 — 먼저 받아 둘 자료 정리 승인이 남았나(#6015 · 2026-12-10 원준 «건너뛰기 누르니까 … 그냥 넘어가버림»).
 *  종전엔 앱을 골라 [다음] 을 누른 사람만 그 승인을 차례 맨 앞에서 받았다 — 고르지 않고 끝내면 승인을 묻지 않았다.
 *  · seat — seatFor 의 답(승인이 필요한데 아직 없는 AI). 없으면 그대로 끝낸다.
 *  · canDrive — 세션에 맡길 길이 없으면(브라우저로 연 웹) 묻지 않는다(맡길 데가 없다).
 *  · plan — 이번 차례에 승인 칸이 이미 올라 있으면(도는 중 · 끝남 · 사람이 건너뜀) 다시 묻지 않는다.
 *  · tried — 이 화면에서 이미 한 번 맡겼다(세션을 못 열었어도). 다시 묻지 않는다 — 사람이 처음 설정에 갇히지 않게.
 */
export function seatAtFinish<T extends { harness: string; label: string }>(seat: T | null,
  o: { plan: ReadonlyArray<Pick<PlanItem, 'kind'>>; canDrive: boolean; tried: boolean }): T | null {
  if (!seat || !o.canDrive || o.tried) return null;
  return o.plan.some((x) => x.kind === 'seat') ? null : seat;
}

/**
 * 차례를 짠다 — 바로 연결 → AI 로그인(필요한 것만 · AI 마다 하나) → 자료 정리 승인(있으면) → 고른 줄(고른 차례 · 겹치면 한 번).
 *  (#6531) 연결 전용 앱(아웃룩 · 원드라이브)은 정해진 AI 계정의 길(connectVia → connectorItem)로, 정하지 못했으면 «차례에서 묻기» 칸(askVia)으로 선다.
 *   그 앱들만 쓰는 로그인 칸은 «연결 확인용» 이라 표시한다(connectionOnly — 까닭 한 줄과 자료 정리 승인 확인이 다르다).
 */
export function runPlan(seat: { harness: string; label: string } | null,
  picked: ReadonlyArray<Pick<HubTile, 'key' | 'label' | 'icon'> & Partial<Pick<HubTile, 'kind' | 'pane' | 'word' | 'direct' | 'use' | 'login' | 'aiRoutes' | 'connectVia' | 'askVia'>>>): PlanItem[] {
  //  (#5999) «바로 연결» 칸이 맨 앞이다 — AI 를 기다리지 않고 사람이 로그인 · 허용만 하면 끝나는 칸부터. 그 뒤에 승인 칸 · AI 가 맡는 칸.
  //   고른 순서는 묶음 안에서 지킨다.
  const direct: PlanItem[] = [];
  const rest: PlanItem[] = [];
  const logins: PlanItem[] = [];   // (#5999) 그 앱 앞에 설 AI 로그인 — 같은 AI 를 쓰는 앱이 여럿이어도 하나
  const seen = new Set<string>();
  for (const t of picked) {
    if (seen.has(t.key)) continue;
    seen.add(t.key);
    const dk = t.kind ? dataKindOf({ kind: t.kind, pane: t.pane ?? '' }) : null;
    if (dk) rest.push({ key: t.key, kind: dk, label: t.label, icon: t.icon, from: t.word ?? '' });
    else if (t.direct) {
      direct.push({ key: t.key, kind: 'app', label: t.label, icon: t.icon, way: 'direct' });
      //  (#6921) 수집의 허용 바로 뒤에 AI 직접 사용의 허용 — 방금 로그인한 그 브라우저라 다시 로그인하지 않는다.
      const use = directUseItem(t);
      if (use) direct.push(use);
    }
    else if (t.askVia) rest.push({ key: t.key, kind: 'app', label: t.label, icon: t.icon, connectionOnly: true, askVia: true });
    else {
      const n = t.login;
      if (n && !logins.some((x) => x.icon === n.ai)) logins.push(loginItem(n));
      rest.push(t.connectVia ? connectorItem({ key: t.key, label: t.label, icon: t.icon, aiRoutes: t.aiRoutes }, t.connectVia)
        : { key: t.key, kind: 'app', label: t.label, icon: t.icon, ...(n ? { ai: n.ai } : {}) });
    }
  }
  //  로그인 칸이 연결 전용 앱만 위한 것이면 그렇게 적는다 — 모으는 앱이 하나라도 그 로그인을 쓰면 종전 로그인 칸이다(자료 정리 승인을 확인해야 한다).
  for (const l of logins) {
    const mine = rest.filter((x) => x.kind === 'app' && x.ai === l.icon);
    if (mine.length && mine.every((x) => x.connectionOnly)) l.connectionOnly = true;
  }
  //  ⚠ 승인 칸은 받은 대로 싣는다 — «바로 연결만 골랐으면 승인을 얹지 않는다» 는 부르는 쪽(가져오기 시작)이 정한다(planNeedsAi).
  //   여기서 빼면 끝내기 전의 «승인만» 차례(runPlan(seat, []))가 빈 차례가 된다(격리 리뷰 2026-12-12 — 승인 창이 아무것도 시작하지 못했다).
  return [...direct, ...logins, ...(seat ? [{ key: 'seat:' + seat.harness, kind: 'seat' as const, label: seat.label, icon: seat.harness }] : []), ...rest];
}

/** (#5999) 이 차례에 AI 가 맡을 칸이 있나 — 없으면(전부 «바로 연결») 자료 정리 승인을 얹지 않는다. 로그인 · 승인 칸은 사람이 하는 칸이라 세지 않는다. */
export function planNeedsAi(plan: ReadonlyArray<Pick<PlanItem, 'way'> & Partial<Pick<PlanItem, 'kind'>>>): boolean {
  return plan.some((it) => it.way !== 'direct' && it.kind !== 'login' && it.kind !== 'seat');
}
/**
 * (#6531) 이 차례에 자료 정리 승인을 물을 까닭이 있나 — AI 가 맡아 **자료를 모으게 될** 칸이 있을 때만. 연결 전용 앱(아웃룩 · 원드라이브)은
 *  연결 확인으로 끝나고 모으지 않는다 — 그 앱만 고른 사람에게 자료 정리 승인을 얹지 않는다(상세의 [Claude로 연결] 길과 같다).
 */
export function planWantsSeat(plan: ReadonlyArray<Pick<PlanItem, 'way'> & Partial<Pick<PlanItem, 'kind' | 'connectionOnly'>>>): boolean {
  return plan.some((it) => it.way !== 'direct' && it.kind !== 'login' && it.kind !== 'seat' && !it.connectionOnly);
}

/** 받아 둔 허용 화면 주소를 다시 써도 되는 시간 — 주소에 든 서명 state 가 10분 뒤 죽는다(서버 oauth-broker signState). 여유를 두고 8분. */
export const DIRECT_URL_FRESH_MS = 8 * 60_000;
/**
 * (순수) 화면을 떠났다 돌아왔을 때, 남아 있는 «바로 연결» 자리를 버리고 그 칸을 다시 시작해야 하나.
 *  · 주소를 받기 전에 떠났다(주소도 오류도 없다 — 다시 열 단추조차 없이 «여는 중» 에 갇힌다)
 *  · 받은 주소가 오래됐다(그 주소로 허용하면 서버가 state 만료로 거절한다)
 *  허용을 마치고 돌아와 확인 중이거나(back) 이미 오류를 보이고 있으면(err) 그대로 둔다 — 그쪽은 제 길(시한 · [다시 열기])이 있다.
 */
export function directStale(d: { url: string; back: boolean; err: string; at: number } | null | undefined, now: number): boolean {
  if (!d || d.back || d.err) return false;
  return !d.url || !(d.at > 0) || now - d.at >= DIRECT_URL_FRESH_MS;
}

/** 허용을 마치고 돌아온 뒤 서버가 «연결됨» 이라고 할 때까지 기다리는 시간 — 넘으면 막힌 것으로 보고 [다시 열기] 를 낸다. */
export const DIRECT_BACK_MS = 60_000;
/** (순수) 돌아온 지 DIRECT_BACK_MS 가 지났나 — 돌아온 때를 모르면(0 · 없음) 아니다. */
export function directBackLate(backAt: number | null | undefined, now: number): boolean {
  return typeof backAt === 'number' && backAt > 0 && now - backAt >= DIRECT_BACK_MS;
}

/**
 * (#5999) «바로 연결» 칸이 허용 화면 주소를 받는 문 — 앱 키 → 서버 문과 보낼 값. 권한은 각 문의 종전 판정 그대로다(새 문을 만들지 않는다).
 *  (#6539) 구글은 줄마다 그 서비스만 요청한다 — 지메일 줄(app:google) · 구글 드라이브 줄 · 구글 캘린더 줄. 같은 구글 연결에 범위를 더한다(서버의 증분 허용).
 */
export const DIRECT_START: Readonly<Record<string, { path: string; body?: Record<string, unknown> }>> = {
  slack: { path: '/api/ui/me/oauth/connect', body: { server: 'slack' } },
  notion: { path: '/api/ui/org/notion/collect/connect' },
  linear: { path: '/api/ui/org/linear/collect/connect' },
  google: { path: '/api/ui/org/google/collect/connect', body: { services: ['gmail'] } },
  'google-drive': { path: '/api/ui/org/google/collect/connect', body: { services: ['drive'] } },
  'google-calendar': { path: '/api/ui/org/google/collect/connect', body: { services: ['calendar'] } },
  outlook: { path: '/api/ui/org/outlook/connect' },
};
// 운영체제 브라우저에 보낼 수 있는 것은 각 서비스의 승인 시작 주소뿐이다.
// 로그인 도중 이동한 주소나 콜백, 임의의 연결 주소는 전달하지 않는다.
const GOOGLE_AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
const AUTHORIZATION_PAGES = new Map([
  ['slack', 'https://slack.com/oauth/v2/authorize'],
  ['notion', 'https://api.notion.com/v1/oauth/authorize'],
  ['linear', 'https://linear.app/oauth/authorize'],
  ['google', GOOGLE_AUTHORIZE],
  ['google-drive', GOOGLE_AUTHORIZE],
  ['google-calendar', GOOGLE_AUTHORIZE],
  ['outlook', 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize'],
]);
/**
 * (#6748) 매니지드의 슬랙 승인은 계정 서버의 시작 주소(`/oauth/slack/start` · 통합 설치는 `/oauth/slack-agent/start`)를 거쳐 슬랙으로 간다.
 *  돌아갈 워크스페이스(gw)가 그 계정 서버의 하위 주소일 때만 받는다(`<이름>.app.lvly.io` ⊂ `app.lvly.io`).
 */
const SLACK_START = /^\/oauth\/slack(?:-agent)?\/start$/;
function slackRelayStart(u: URL): boolean {
  if (u.protocol !== 'https:' || !SLACK_START.test(u.pathname)) return false;
  try { const gw = new URL(u.searchParams.get('gw') ?? ''); return gw.protocol === 'https:' && gw.hostname.endsWith('.' + u.hostname); } catch { return false; }
}
export function browserAuthorization(app: string, address: string): boolean {
  try {
    const u = new URL(address);
    const at = u.origin + u.pathname;
    return !u.username && !u.password && !u.hash && (at === AUTHORIZATION_PAGES.get(app) || at === USE_PAGES.get(app) || (app === 'slack' && slackRelayStart(u)))
      && !!u.searchParams.get('state') && !u.searchParams.has('code') && !u.searchParams.has('access_token');
  } catch { return false; }
}

/** 차례 칸 열쇠(`app:slack`) → 그 앱의 문. 바로 연결 칸이 아니거나 문이 없으면 null. */
export function directStartOf(it: Pick<PlanItem, 'key' | 'way' | 'unifiedSlack'>): { app: string; path: string; body?: Record<string, unknown> } | null {
  if (it.way !== 'direct') return null;
  if (it.key === 'app:slack' && it.unifiedSlack) return { app: 'slack', path: '/api/ui/org/messenger/install', body: { with_data: true } };
  if (it.key === 'code:github') return { app: 'github', path: '/api/ui/org/github/connect', body: { choose_repos: true } };
  const useOf = directUseTileKey(it.key);
  if (useOf) { const app = useOf.slice(4); return USE_PAGES.has(app) ? { app, path: '/api/ui/me/oauth/connect', body: { server: app } } : null; }
  if (!it.key.startsWith('app:')) return null;
  const app = it.key.slice(4);
  const d = Object.prototype.hasOwnProperty.call(DIRECT_START, app) ? DIRECT_START[app] : undefined;
  return d ? { app, ...d } : null;
}
/**
 * 문의 답 풀이 — 열 주소(https 만) · 이미 연결돼 있다(authorized) · 못 받았다(null).
 *  주소는 https 만 연다 — 서버가 준 값이어도 브라우저 칸에 싣는 주소는 한 번 더 가린다(javascript: · file: 등).
 */
export function directAnswer(r: unknown): { url: string } | { authorized: true } | null {
  const o = (r && typeof r === 'object' ? r : {}) as { authorized?: unknown; authorization_url?: unknown; url?: unknown };
  if (o.authorized === true) return { authorized: true };
  const u = typeof o.authorization_url === 'string' ? o.authorization_url : typeof o.url === 'string' ? o.url : '';
  try { return u && new URL(u).protocol === 'https:' ? { url: u } : null; } catch { return null; }
}
/** (#6494) 한 번의 연결 시도에서 슬랙 주소 입력 화면을 로그인 화면으로 바꿔 싣는 횟수의 상한 — 슬랙이 로그인 화면을 다시 주소 입력으로 돌려도 돌고 돌지 않게. */
export const SLACK_LOGIN_SWAPS = 2;
/**
 * (#6494) 바로 연결의 슬랙 칸이 «워크스페이스의 Slack URL» 화면에 섰을 때 대신 실을 이메일 로그인 주소 — 아니면 null.
 *  로그인 안 된 브라우저에서 허용 화면(oauth/v2/authorize)을 열면 슬랙은 `slack.com/workspace-signin?redir=/oauth?…` 로 돌린다
 *  («워크스페이스에 로그인 · 워크스페이스의 Slack URL을 입력하세요»). 그 주소를 아는 사람은 드물다(상민 2026-12-17 «워크스페이스 주소 아는 사람이
 *  얼마나되겠니 · 슬랙 계정으로 로그인한 후 워크스페이스 선택하는 플로우로»). 같은 redir(로그인 뒤 갈 허용 화면)을 단 이메일 로그인 화면
 *  (`slack.com/signin` — 이메일 · Google · Apple)을 대신 연다 — 로그인하면 슬랙이 그 계정의 워크스페이스를 고르게 하고 허용 화면으로 간다.
 *  실측(2026-12-17, 로그인 안 된 크롬): 그 로그인 화면의 단추들이 같은 redir 을 싣는다(entry_point=redirect_flow).
 *  이미 로그인한 사람은 이 화면을 만나지 않는다 — 슬랙이 허용 화면을 바로 열고, 거기 오른쪽 위에서 워크스페이스를 고른다.
 *  #6205 는 허용 주소가 slack.com 일 때 로그인 화면을 **먼저** 열었다. 매니지드의 허용 주소는 계정 서버 중계(app.lvly.io/oauth/slack/start)라
 *  그 길이 한 번도 걸리지 않았다 — 그래서 주소가 아니라 슬랙이 돌린 화면을 보고 바꾼다(중계 · 직결 어느 쪽이든 같다).
 *  redir 이 없거나 허용 화면으로 가는 길이 아니면 그대로 둔다 — 사람이 로그인 화면의 «워크스페이스 URL을 입력해 보세요» 를 고른 것이다.
 */
export function slackLoginSwap(app: string, url: string): string | null {
  if (app !== 'slack') return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.hostname !== 'slack.com' || !/^(?:\/intl\/[a-z]{2}(?:-[a-z]{2})?)?\/workspace-signin\/?$/i.test(u.pathname)) return null;
    const redir = u.searchParams.get('redir') ?? '';
    if (!/^\/oauth(?:[/?]|$)/.test(redir)) return null;
    return 'https://slack.com/signin?redir=' + encodeURIComponent(redir);
  } catch { return null; }
}
/** (#6205) 로그인 화면으로 바꿔 실은 칸(slackLoginSwap)에서 «로그인은 끝났는데 허용 화면이 아닌 곳» 에 섰나 — 슬랙 앱 화면(app.slack.com/client). 서면 허용 주소로 보낸다. */
export function directSignedIn(app: string, url: string): boolean {
  if (app !== 'slack') return false;
  try { const u = new URL(url); return u.hostname === 'app.slack.com' && u.pathname.startsWith('/client'); } catch { return false; }
}
/** 슬랙이 로그인 화면으로 돌릴 때 redir 의 /oauth 에 스스로 붙이는 표지 — granular_bot_scope=1 이 scope · user_scope 를 v2 의 뜻으로 읽게 한다. */
const SLACK_OAUTH_MARKS = { granular_bot_scope: '1', single_channel: '0', install_redirect: '', tracked: '1', user_default: '0', team: '', original_team: '' } as const;
/**
 * redir 끝에 붙이는 표지 — [열기] 를 누르면 슬랙이 redir 을 풀어 selected_team_id 를 끼워 넣는데, 허용 화면은 모르는 값이 붙으면 404 «결함이 있습니다» 다(실측 2026-12-25).
 *  풀 수 없는 «%» 가 있으면 redir 을 그대로 쓴다. # 뒤라 슬랙 서버에는 가지 않는다. 계정 서버의 slackrelay.ts SLACK_REDIR_KEEP 과 같은 값이다.
 */
const SLACK_REDIR_KEEP = '#%';
/**
 * (순수) 슬랙의 허용 주소를 이메일 로그인 화면부터 열게 바꾼다 — 로그인하면(이미 로그인했으면 목록의 [열기]) 슬랙이 그 허용 화면으로 데려간다.
 *  로그인 안 된 브라우저에서 허용 주소를 바로 열면 슬랙은 «워크스페이스의 Slack URL» 을 묻는다. 그 주소를 아는 사람은 드물다(#6494 · 원준 2026-12-23).
 *  ⚠ redir 에 /oauth/v2/authorize 를 싣지 않는다 — [열기] 가 그 경로를 <팀>.slack.com 에 붙여 열면 슬랙 오류 화면이 떴다(원준 2026-12-24). 슬랙이 스스로 싣는 /oauth 로 보낸다.
 *  매니지드의 허용 주소는 계정 서버의 시작 주소라 그대로 둔다 — 같은 일을 그 서버가 한다(어느 쪽이든 두 번 싸지 않는다).
 */
export function slackSignInFirst(address: string): string {
  try {
    const u = new URL(address);
    if (u.origin + u.pathname !== AUTHORIZATION_PAGES.get('slack')) return address;
    for (const [k, v] of Object.entries(SLACK_OAUTH_MARKS)) u.searchParams.set(k, v);
    return 'https://slack.com/signin?redir=' + encodeURIComponent('/oauth?' + u.searchParams + SLACK_REDIR_KEEP);
  } catch { return address; }
}
/**
 * 브라우저 칸의 주소가 «허용을 마치고 돌아온 화면» 인가 — 매니지드 중계의 결과 표지(`?<앱>=ok` · `?<앱>_error=`)나 직결 콜백(`/oauth/callback`).
 *  돌아왔으면 가져오기 창이 상태를 곧바로 다시 읽는다(8초 틱을 기다리지 않는다). err — 실패 사유(없으면 '').
 *  (#6498) callback — 이 워크스페이스의 콜백 주소(연결 상태의 prereq.callback_url). 다른 출처의 /oauth/callback 에 섰으면
 *   이 워크스페이스는 허용 결과를 받지 못한다 — 1분을 기다리지 않고 바로 실패(elsewhere)로 돌려준다.
 *   콜백 주소를 모르면(없음 · 깨진 값) 종전처럼 «돌아옴» 으로 본다 — 모르는 것으로 막지 않는다.
 */
export function directReturned(url: string, relay: (search: string) => { ok: boolean; err: string } | null, callback?: string | null): { ok: boolean; err: string; elsewhere?: true } | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  const rr = relay(u.search);
  if (rr) return { ok: rr.ok, err: rr.err };
  if (!u.pathname.replace(/\/+$/, '').endsWith('/oauth/callback')) return null;
  let own = '';
  try { own = callback ? new URL(callback).origin : ''; } catch { own = ''; }
  if (own && own !== 'null' && u.origin !== own) return { ok: false, err: '', elsewhere: true };
  return { ok: true, err: '' };
}

// ── (#6584) 팀 랜딩 온보딩 — lvly.io/team 으로 가입한 워크스페이스의 처음 설정 차례 ─────────────────────────────────
//  그 워크스페이스에서만(서버의 GET /api/ui/me/team-onboarding 이 on:true · can_run:true 로 답할 때만) 가져오기 창이 처음 열릴 때
//   «AI 로그인 → 슬랙 연결 → 슬랙에서 답하는 AI 팀원» 차례를 스스로 세운다. 그 밖의 워크스페이스에서는 아래 함수가 빈 차례를 돌려주고
//   화면은 종전 그대로다(runPlan · 고르기 · 안내를 건드리지 않는다 — 시험이 종전 차례를 그대로 못박는다).
/** 팀 랜딩 온보딩의 마지막 칸 — 슬랙에서 답하는 AI 팀원(연결 스킬 liv-connect-slack 의 그 절). */
export const TEAM_AGENT_ITEM_KEY = 'agent:slack';
export const TEAM_AGENT_ITEM_LABEL = '슬랙 AI 팀원';
/** 그 칸을 도우미에게 맡기는 말 — 칸의 끝은 session_connect_step 의 app 으로 이 이름(TEAM_AGENT_ITEM_LABEL)을 알린다. */
export function connectSayTeammate(): string {
  return `라이블리 liv-connect-slack 스킬의 «슬랙에서 답하는 AI 팀원» 절차대로 ${TEAM_AGENT_ITEM_LABEL}을 만들어 줘. ${SAY_HOW} 끝나면 session_connect_step 의 app 에 «${TEAM_AGENT_ITEM_LABEL}» 을 적어 알려 줘.`;
}
/**
 * (순수) 팀 랜딩 온보딩의 차례 — AI 로그인(라이블리에 로그인된 AI 가 하나도 없을 때 · Claude 와 ChatGPT 둘 다 세운다: 하나만 하면 된다) →
 *  슬랙 연결(아직 이어지지 않았을 때 · 바로 연결할 수 있으면 그 길) → 슬랙 AI 팀원. 대상이 아니면 빈 차례.
 *  가입하면서 슬랙에 앱을 이미 추가한 사람(slack_app.signup · #6783)에게는 슬랙 칸을 세우지 않는다 — 슬랙 줄이 아직 옛 값이어도 그렇다.
 *  ai — 연결 화면의 AI 줄(central = 라이블리에 로그인됨) · slack — 슬랙 줄(없으면 그 칸을 세우지 않는다) · directOk — 셸이 세션 없는 브라우저 칸을 줄 수 있나.
 */
export function teamLandingPlan(view: unknown,
  ai: ReadonlyArray<Pick<HubTile, 'icon' | 'label'> & Partial<Pick<HubTile, 'central'>>>,
  slack: (Pick<HubTile, 'key' | 'label' | 'icon'> & Partial<Pick<HubTile, 'direct' | 'linked' | 'tone' | 'aiRoutes' | 'own'>>) | null,
  o: { directOk: boolean }): PlanItem[] {
  if (!teamLandingOn(view)) return [];
  const plan: PlanItem[] = [];
  if (!ai.some((a) => a.central === true)) {
    for (const k of ['claude', 'codex']) {
      const a = ai.find((x) => x.icon === k);
      if (a) plan.push(loginItem({ ai: a.icon, label: a.label, pc: false }));
    }
  }
  //  라이블리 자신의 길로 잰다 — 슬랙이 내 Claude 에만 이어져 있으면 Lively 앱은 아직 추가하지 않은 것이다.
  const own = slack?.own;
  const signed = signedWithSlack(view);
  if (slack && !signed && (own ? !own.linked : !slack.linked && slack.tone !== 'on')) {
    const unified = (view as { slack_app?: { unified?: boolean } }).slack_app?.unified === true;
    const mark = own ? { ownRoute: true as const } : {};
    plan.push((own ? own.direct : slack.direct) && o.directOk ? { key: slack.key, kind: 'app', label: slack.label, icon: slack.icon, way: 'direct', ...mark, ...(unified ? { unifiedSlack: true } : {}) }
      : { key: slack.key, kind: 'app', label: slack.label, icon: slack.icon, ...mark });
  }
  plan.push(teamAgentItem(signed));
  return plan;
}
/** 가입하면서 슬랙에 앱까지 추가한 사람인가(#6783) — 서버가 두 가지를 함께 말할 때만이다. */
function signedWithSlack(view: unknown): boolean {
  const app = (view as { slack_app?: { installed?: unknown; signup?: unknown } } | null)?.slack_app;
  return app?.installed === true && app.signup === true;
}
/** 리브 칸 — 가입하며 슬랙을 먼저 끝낸 사람의 칸에는 그 표시를 단다(로그인 칸이 없는 차례에서도 같은 순서로 보이게). */
function teamAgentItem(signed: boolean): PlanItem {
  return { key: TEAM_AGENT_ITEM_KEY, kind: 'agent', label: TEAM_AGENT_ITEM_LABEL, icon: 'slack', ...(signed ? { slackFirst: true as const } : {}) };
}
/**
 * (순수) 끝난 팀 차례 — 리브는 이미 들어왔는데 그 사람이 끝 흐름(사원증 ~ 슬랙에서 부르기)을 아직 마치지 않았다. 이 기기에 적어 둔 자리가 있거나(spot) 서버가
 *  «끝낸 사람이 너다»(mine)라고 할 때만이다. 나중에 초대받은 사람 · 옛 서버(mine 없음)는 빈 차례다(#6783 원준 2026-12-25 «새로고침을 하든 이상하게 나가지든 그 다음 플로우도 문제 없게»).
 */
export function teamEndPlan(view: unknown, spot: boolean): PlanItem[] {
  const v = view && typeof view === 'object' ? view as { on?: unknown; done?: unknown; mine?: unknown } : {};
  return v.on === true && v.done === true && (spot || v.mine === true) ? [teamAgentItem(signedWithSlack(view))] : [];
}
/**
 * (순수) 이 칸은 끝 흐름에서 고른 도구의 칸인가 — 차례에서 리브 칸 **뒤에** 선 칸이면 그렇다(앱 · 데이터베이스 · 저장소와 그 앞의 로그인 · 승인).
 *  팀 차례의 «AI 계정 · 슬랙» 판정(하나만 로그인 · 고르기 · 목록의 줄)은 리브 칸 앞의 칸만 센다.
 */
export function teamToolItem(plan: ReadonlyArray<Pick<PlanItem, 'key' | 'kind'>>, key: string): boolean {
  const at = plan.findIndex((x) => x.kind === 'agent' && x.key === TEAM_AGENT_ITEM_KEY);
  return at >= 0 && plan.findIndex((x) => x.key === key) > at;
}
/**
 * (순수) 슬랙이 AI 로그인보다 먼저 끝나 있던 차례인가(#6783) — 리브 칸에 그 표시(slackFirst)가 있거나, 리브 칸 앞에 로그인 칸은 있고 슬랙 칸은 없다. 그러면 화면은 슬랙을 끝난 일로 맨 앞에 두고 AI 계정을 센다.
 *  차례에서 읽으므로 화면을 새로 열어도 · 로그인에 실패해도 같은 답이다. 로그인하는 도중에 슬랙이 끝난 차례는 슬랙 칸이 있으니 아니다(보던 순서를 바꾸지 않는다).
 */
export function teamSlackFirst(plan: ReadonlyArray<Pick<PlanItem, 'key' | 'kind' | 'slackFirst'>>): boolean {
  const at = plan.findIndex((x) => x.kind === 'agent' && x.key === TEAM_AGENT_ITEM_KEY);
  if (at >= 0 && plan[at].slackFirst === true) return true;   // 로그인 칸이 없는 차례(이미 로그인했다 · 끝난 뒤 새로 열었다)
  const core = plan.slice(0, Math.max(0, at));
  return core.some((x) => x.kind === 'login') && !core.some((x) => x.kind === 'app');
}
/**
 * (순수) 팀 랜딩 차례에서 로그인 칸에 따라 덩달아 건너뛸 칸 — AI 로그인은 하나면 된다:
 *  · 로그인 칸 하나가 끝났으면 남은 로그인 칸은 건너뛴다(다른 AI 에 또 로그인하라고 하지 않는다).
 *  · 로그인 칸이 전부 건너뛰어졌으면(구독이 없다) AI 팀원 칸도 건너뛴다 — AI 없이 그 칸을 맡길 수 없다. 슬랙 앱 추가는 그대로 할 수 있다.
 *  팀 랜딩 차례가 아니면(AI 팀원 칸이 없으면) 아무것도 건너뛰지 않는다.
 *  keep — 연결한 AI 가 있는데도 사람이 다시 고른 로그인 칸. 그 칸은 건너뛰지 않는다(누른 로그인 화면이 저절로 닫히지 않게).
 */
export function teamLandingSkips(plan: ReadonlyArray<Pick<PlanItem, 'key' | 'kind'>>, done: ReadonlySet<string>, skipped: ReadonlySet<string>, keep = ''): { skip: string[] } {
  const agent = plan.find((x) => x.kind === 'agent' && x.key === TEAM_AGENT_ITEM_KEY);
  const logins = plan.filter((x) => x.kind === 'login' && !teamToolItem(plan, x.key));
  if (!agent || !logins.length) return { skip: [] };
  const open = (k: string): boolean => !done.has(k) && !skipped.has(k);
  if (logins.some((l) => done.has(l.key))) return { skip: logins.filter((l) => open(l.key) && l.key !== keep).map((l) => l.key) };
  return { skip: logins.every((l) => skipped.has(l.key)) && open(agent.key) ? [agent.key] : [] };
}

/** 차례 칸에 넣을 말. */
export function planSay(it: Pick<PlanItem, 'kind' | 'label' | 'via'> & Partial<Pick<PlanItem, 'key'>>): string {
  if (it.kind === 'agent') return connectSayTeammate();
  if (it.kind === 'seat') return connectSaySeat(it.label);
  if (it.via) return connectSayVia(it.label, it.via.provider);
  if (it.key === 'code:github' || it.key === 'code:gitlab') {
    return connectSay(it.label) + ' 이번에는 계정 인증과 확인까지만 해 줘. 깃허브 앱은 org_github_connect에 choose_repos=true를 보내 줘. 저장소 선택은 사용자가 화면에서 직접 하니 자료 수집이나 저장소 등록을 시작하지 마.';
  }
  return it.kind === 'db' || it.kind === 'git' ? connectSayData(it.kind, it.label) : connectSay(it.label);
}

/** 그 칸을 맡길 때 미리 열 주소 — 앱은 그 줄의 길에서(routeFirstPage), 데이터베이스 · 코드 저장소는 표에서. 이미 연결된 앱 · 바로 연결 칸이면 null. */
export function helperFirstPage(it: Pick<PlanItem, 'key' | 'kind' | 'way' | 'via' | 'askVia'>, tile: Pick<HubTile, 'linked' | 'page' | 'aiRoutes'> | null | undefined): string | null {
  if (it.way || it.askVia) return null;
  if (it.kind === 'db' || it.kind === 'git') return DATA_FIRST_PAGE[it.key] ?? null;
  if (it.kind !== 'app' || !tile) return null;
  if (it.via) return tile.aiRoutes?.[it.via.provider]?.page ?? null;
  return tile.linked ? null : tile.page ?? null;
}
/** 미리 연 화면에서 사람에게 할 말 — AI 계정 화면이면 그 계정을, 깃랩 기본 주소면 회사 깃랩을 짚는다(다른 곳에 로그인하지 않게). */
export function primedWords(page: string): string {
  let host = ''; try { host = new URL(page).hostname; } catch { /* 빈 주소 */ }
  if (host === 'claude.ai' || host === 'chatgpt.com') return `라이블리에 연결한 ${host === 'claude.ai' ? 'Claude' : 'ChatGPT'} 계정으로 로그인해 주세요. 로그인하시면 AI가 이어서 진행해요.`;
  if (host === 'gitlab.com') return 'gitlab.com을 쓰시면 지금 로그인해 주세요. 회사 깃랩을 쓰시면 로그인하지 말고 기다려 주세요. AI가 주소를 확인해요.';
  return '로그인 화면이 열렸어요. 지금 로그인하시면 AI가 이어서 진행해요.';
}

/**
 * 차례가 끝났나 — 칸 하나를 «끝» 으로 치는 잣대.
 *  · 로그인 칸(#5999): 그 AI 의 **라이블리(중앙)** 로그인이 확인됐다(AI 줄의 central). 내 컴퓨터의 로그인으로는 끝나지 않는다.
 *  · 승인 칸: 그 AI 의 승인이 저장됐다(ok) · 또는 서버가 더는 요구하지 않는다(needed 거짓).
 *  · 앱 칸: 그 줄이 연결됐다(linked 또는 on). 줄이 목록에서 사라졌으면 끝이 아니다(사람이 건너뛸 수 있다).
 *  · 데이터 칸(db · git): 그 줄이 연결됨이고 **맡길 때보다 수가 늘었다**(«연결 전» → «1곳 연결됨» · «1곳» → «2곳»). 이미 한 곳이 연결된 줄에
 *    하나를 더 맡기면, 수가 그대로인 동안은 끝이 아니다. 줄어든 것(누가 하나를 지웠다)은 끝이 아니다.
 *    코드 저장소 줄은 저장소가 등록돼야 수가 는다 — 열쇠만 등록되고 사람이 주소를 넣지 않으면 끝나지 않는다(그 칸은 [건너뛰기] 로 넘긴다).
 */
export function planItemDone(it: PlanItem, tiles: ReadonlyArray<Pick<HubTile, 'key' | 'tone' | 'linked'> & Partial<Pick<HubTile, 'word' | 'central' | 'aiRoutes' | 'own' | 'use'>>>, hl: { needed: boolean; ok: readonly string[] } | null, halfOk = false): boolean {
  if (it.kind === 'seat') return !!hl && (hl.needed !== true || hl.ok.includes(it.icon));
  if (it.kind === 'login') return tiles.find((x) => x.key === 'ai:' + it.icon)?.central === true;
  //  (#6584) AI 팀원 칸은 줄(칸 목록)로 끝을 재지 않는다 — 도우미가 끝을 알리면 창이 서버의 온보딩 상태(done)를 읽어 끝낸다(app.ts readStep).
  if (it.kind === 'agent') return false;
  const useOf = directUseTileKey(it.key);
  if (useOf) return tiles.find((x) => x.key === useOf)?.use?.linked === true;
  const t = tiles.find((x) => x.key === (it.via?.tileKey ?? it.key));
  if (it.ownRoute && t?.own) return t.own.linked;
  if (it.via) {
    const route = t?.aiRoutes?.[it.via.provider];
    return route?.state === 'collecting'
      || ((it.connectionOnly || (it.via.provider === 'chatgpt' && !route?.canRead)) && route?.state === 'connected');
  }
  if (it.kind === 'db' || it.kind === 'git') return !!t && t.tone === 'on' && tileCount(t.word) > tileCount(it.from);
  if (!t) return false;
  //  «반쯤 됨»(범위 정하기 · 다시 로그인 · 멈춘 수집 — connect-routes-view)은 곧바로 끝이 아니다 — AI 가 범위를 정하고 첫 수집을 켤 때까지
  //   창은 «범위 정하기 → 첫 수집» 을 보여 준다(#5999 · 2026-12-12 상민: 연결 직후 창이 닫혀 칸에 [범위 정하기]가 떴고, 누르면 이미 AI 가
  //   정한 뒤라 «리니어 연결됨» 만 떴다). 다만 그대로 오래 남으면(halfOk — 부르는 쪽이 HALF_GRACE_MS 로 잰다) 끝으로 친다: AI 가 범위를
  //   못 정하고 떠났을 때 줄이 «연결 중» 으로 영영 돌지 않게(#5965 LK4 — 칸은 자기 상태 [범위 정하기]를 말한다).
  if (t.tone === 'half') return (halfOk || it.key === 'code:github' || it.key === 'code:gitlab') && t.linked === true;
  return t.linked === true || t.tone === 'on';
}

/**
 * (#6505) 건너뛴 칸이 나중에 «완료» 가 될 수 있나 — 그 칸이 끝났나(planItemDone)를 건너뛴 뒤에도 본다.
 *  [건너뛰기] 는 화면의 차례만 넘기고 도우미를 그 자리에서 멈추지 못한다(다음 말의 머리로 알릴 뿐 — connectSaySkipped). 그래서 도우미가 그 앱을
 *  끝까지 연결할 수 있고, 그러면 그 줄은 «건너뜀» 이 아니라 «완료» 다(2026-12-17 상민 실측 — 피그마가 연결됐고 가져오기 칸도 «연결됨» 인데 차례만 «건너뜀»).
 *  · 앱 · 데이터 칸만 — 로그인 · 승인 칸은 사람이 미룬 것이다(로그인을 미뤄 함께 남긴 앱은 앱 칸이라 연결되면 끝이다).
 *  · «반쯤 됨» 유예(halfOk)는 주지 않는다 — 건너뛴 채 범위를 못 정한 칸이 시간만 지나 «완료» 가 되지 않게.
 */
export function skippedDone(it: PlanItem, tiles: ReadonlyArray<Pick<HubTile, 'key' | 'tone' | 'linked'> & Partial<Pick<HubTile, 'word' | 'central' | 'aiRoutes' | 'own' | 'use'>>>, hl: { needed: boolean; ok: readonly string[] } | null): boolean {
  return (it.kind === 'app' || it.kind === 'db' || it.kind === 'git') && planItemDone(it, tiles, hl, false);
}

// ── 도우미의 말(#5999 · 2026-12-12 상민 «진행상황 및 사용자에게 주는 메시지가 있으면 그거 보여주고 필요시 사용자가 말걸고») ──
//  가져오기 창은 도우미 세션의 대화 전체를 보이지 않는다(특히 Codex 는 너무 지저분하다) — 도우미가 사람에게 한 말 하나와 «지금 사람을
//  기다리나» 만 본다. 대화 기록 문(/api/ui/terminal/sessions/:id/transcript)은 하네스와 상관없이 공통 대화 줄(ChatLine)을 준다.

/** 도우미의 말 — text: 마지막 사람 말 뒤에 도우미가 한 말 · at: 그 줄의 시각 · waiting: 그 말로 턴을 끝내고 사람을 기다린다. */
export interface HelperNote { text: string; at: string; waiting: boolean; subscriptionError?: boolean; retryWith?: 'codex' }
/** 창에 보이는 도우미 말의 최대 길이(넘으면 자르고 «…»). */
export const HELPER_NOTE_MAX = 400;
/** 말로 끝난 뒤 기록이 이만큼 자라지 않으면 턴이 끝난 것으로 본다(턴 끝 표식이 없는 하네스 · 표식이 늦게 붙는 때). 화면이 잰 시간이다. */
export const HELPER_IDLE_MS = 15_000;
/** 이번 차례 전의 말로 치는 여유 — 화면 시계와 기록 시계(서버 · 노드)가 어긋나도 이번 차례의 말을 버리지 않게 넉넉히 둔다. */
export const NOTE_SINCE_SLACK_MS = 60_000;
type NoteLine = { isApiErrorMessage?: unknown; failedResponseHadNoToolCall?: unknown; type?: unknown; timestamp?: unknown; isSidechain?: unknown; isMeta?: unknown; subtype?: unknown; message?: { content?: unknown } | null } | null | undefined;

/** (순수) 도우미 말을 창에 맞게 — 굵게 표시(**)를 걷고, 빈 줄을 줄이고, HELPER_NOTE_MAX 에서 자른다. */
export function trimHelperNote(text: string): string {
  const t = String(text ?? '').replace(/\*\*/g, '').replace(/\n{3,}/g, '\n\n').trim();
  return t.length > HELPER_NOTE_MAX ? t.slice(0, HELPER_NOTE_MAX - 1).trimEnd() + '…' : t;
}

/** 사람이 한 말인가 — 글 조각이 있는 사람 줄. 도구 결과만 든 줄(type user · tool_result)은 사람 말이 아니다. */
function humanSaid(l: NonNullable<NoteLine>): boolean {
  const c = l.message?.content;
  if (typeof c === 'string') return !!c.trim();
  return Array.isArray(c) && c.some((b: { type?: unknown; text?: unknown }) => !!b && b.type === 'text' && typeof b.text === 'string' && !!b.text.trim());
}

/**
 * (순수) 대화 줄에서 도우미의 말 — **마지막 사람 말 뒤**에 도우미가 사람에게 한 마지막 말(부가지 · 주입 줄은 빼고)과 지금 사람을 기다리나.
 *  사람 말(차례를 여는 지시 · 말 걸기 · [완료]를 눌렀어요)이 오면 그 앞의 말은 지난 말이다. sinceMs 보다 이른 말도 지난 차례의 것으로 친다
 *  (시각을 모르는 줄은 거르지 않는다). 기다린다 = 그 말 뒤에 턴 끝 표식(system turn_duration)이 왔다 · 또는 말로 끝난 뒤 기록이
 *  quietMs(화면이 잰 시간) ≥ HELPER_IDLE_MS 동안 자라지 않았다. 도구를 부르는 중이거나 사람이 방금 말했으면 기다리지 않는다.
 *  ⚠ 화면 시계(Date.now)와 줄의 시각을 서로 빼지 않는다 — 노드 · 서버 시계가 어긋나면 «기다려요» 가 틀린다(격리 리뷰 2026-12-12).
 */
export function helperNoteOf(lines: ReadonlyArray<NoteLine>, o: { sinceMs?: number; quietMs?: number } = {}): HelperNote | null {
  const since = Number.isFinite(o.sinceMs) ? Number(o.sinceMs) : 0;
  let note: HelperNote | null = null;
  let usedTool = false;
  let last: 'text' | 'tool' | 'end' | 'user' | null = null;
  for (const l of lines) {
    if (!l || l.isSidechain === true) continue;
    if (l.type === 'assistant') {
      const blocks = Array.isArray(l.message?.content) ? (l.message!.content as Array<{ type?: unknown; text?: unknown }>) : [];
      const text = blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => String(b.text)).join('\n').trim();
      const tool = blocks.some((b) => b && b.type === 'tool_use');
      const at = Date.parse(String(l.timestamp ?? '')) || 0;
      if (tool) usedTool = true;
      if (text && (!at || at >= since)) {
        note = { text: trimHelperNote(text), at: String(l.timestamp ?? ''), waiting: false };
        // 답변에 인용된 오류와 구분한다. 구독 거절만으로 미납이나 로그아웃이라고 단정하지 않는다.
        if (l.isApiErrorMessage === true && /^Claude Code can['’]t use your Claude subscription/i.test(text)) {
          note.text = '현재 계정의 클로드 구독을 사용할 수 없어요. 클로드 계정과 구독 상태를 확인해 주세요.';
          note.subscriptionError = true;
          if (!usedTool && l.failedResponseHadNoToolCall === true) note.retryWith = 'codex';
        }
      }
      if (tool) last = 'tool'; else if (text) last = 'text';
    } else if (l.type === 'user') {
      if (l.isMeta === true) continue;
      if (humanSaid(l)) { note = null; usedTool = false; }
      else usedTool = true;
      last = 'user';
    } else if (l.type === 'system' && l.subtype === 'turn_duration') {
      if (last === 'text') last = 'end';
    }
  }
  if (!note) return null;
  if (last !== 'text' && last !== 'end') { delete note.retryWith; delete note.subscriptionError; }
  note.waiting = note.subscriptionError === true || last === 'end' || (last === 'text' && (Number(o.quietMs) || 0) >= HELPER_IDLE_MS);
  return note;
}

/**
 * 도우미 말을 읽는 이어 읽기 자리 — 처음 한 번만 꼬리(NOTE_TAIL_BYTES)를 읽고, 다음부터는 서버가 줄 경계에 맞춰 준 끝(X-Log-To)부터
 *  새로 쌓인 줄만 받는다(대화 화면 web/session-chat.ts 와 같은 규칙 — 6초마다 꼬리 전체를 다시 읽지 않게).
 *  uuid — 대화 파일 · to — 다음에 읽을 바이트(-1 = 아직 꼬리를 안 읽었다) · lines — 최근 줄(최대 NOTE_KEEP_LINES).
 */
export interface NoteFeed { uuid: string; to: number; lines: unknown[] }
/** 처음 한 번 읽는 꼬리(바이트) — 마지막 말이 큰 도구 결과 뒤에 있어도 잡히게. */
export const NOTE_TAIL_BYTES = 256 * 1024;
/** 이어 읽은 줄 중 들고 있는 수. */
export const NOTE_KEEP_LINES = 400;
export const noteFeedEmpty = (): NoteFeed => ({ uuid: '', to: -1, lines: [] });

/** (순수) 다음에 청할 구간 — 아직 꼬리를 안 읽었으면 꼬리, 아니면 받은 끝부터. */
export function noteFeedQuery(f: NoteFeed): string {
  return f.to >= 0 ? `from=${f.to}` : `tail=${NOTE_TAIL_BYTES}`;
}

/**
 * (순수) 받은 창을 잇는다. 대화 파일이 갈렸거나(uuid 가 바뀜) 줄었으면 버리고 처음부터(reset — 다음 판이 꼬리를 읽는다).
 *  꼬리 읽기(to<0)는 갈아 끼우고 이어 읽기는 덧붙인다. 끝(to)을 못 받았으면 꼬리 읽기로 남는다(다음 판이 덧붙여 겹치지 않게).
 */
export function noteFeedNext(
  f: NoteFeed, c: { text: string; to: number; bytes: number; uuid: string },
): { feed: NoteFeed; reset: boolean } {
  if (f.to >= 0 && ((!!c.uuid && !!f.uuid && c.uuid !== f.uuid) || (Number.isFinite(c.bytes) && c.bytes < f.to))) {
    return { feed: noteFeedEmpty(), reset: true };
  }
  const fresh = String(c.text ?? '').split('\n')
    .map((x) => { if (!x.trim()) return null; try { return JSON.parse(x) as unknown; } catch (_) { return null; } })
    .filter((x) => x !== null);
  const lines = (f.to >= 0 ? f.lines.concat(fresh) : fresh).slice(-NOTE_KEEP_LINES);
  const to = Number.isFinite(c.to) && c.to >= 0 ? c.to : -1;
  return { feed: { uuid: c.uuid || f.uuid, to, lines }, reset: false };
}

/** 연결됐지만 «반쯤 됨» 인 칸에 AI 가 범위를 정할 시간 — 넘으면 끝으로 친다(planItemDone 의 halfOk). */
export const HALF_GRACE_MS = 180_000;
/** (순수) «반쯤 됨» 을 처음 본 때부터 유예가 지났나. 처음 본 때가 없으면 아직이다. 경계(정확히 유예)는 지난 것이다. */
export function halfGraceOver(since: number | null | undefined, now: number): boolean {
  return typeof since === 'number' && now - since >= HALF_GRACE_MS;
}

/**
 * 차례의 지금 모습 — 한 번에 하나만 맡긴다.
 *  over(key) — 그 칸이 끝났거나 건너뛰었나. sent — 마지막으로 말을 넣은 칸.
 *  · cur: 아직 안 끝난 맨 앞 칸 · send: 지금 말을 넣을 칸(cur 가 마지막으로 말을 넣은 칸이 아닐 때만 — 앞 칸이 끝나야 다음 말이 간다)
 *  · prev: 마지막으로 말을 넣은 칸이 방금 끝났다(알림 한 줄의 재료) · finished: 칸이 있고 전부 끝났다.
 *  · steps: 칸마다 얼굴 — 끝 ✓ · 건너뜀 · 맨 앞은 연결 중(넘김 중이면 내 차례) · 그 뒤는 대기.
 */
export function runBoard(plan: readonly PlanItem[], o: { done: (key: string) => boolean; skipped: (key: string) => boolean; sent: string | null; handoff: boolean }): {
  steps: Array<{ item: PlanItem; state: StepState }>; cur: PlanItem | null; send: PlanItem | null; prev: PlanItem | null; finished: boolean; doneN: number; total: number;
} {
  let cur: PlanItem | null = null;
  const steps = plan.map((item) => {
    let state: StepState;
    if (o.done(item.key)) state = 'done';
    else if (o.skipped(item.key)) state = 'skip';
    else if (!cur) { cur = item; state = o.handoff ? 'turn' : 'doing'; } else state = 'wait';
    return { item, state };
  });
  const c = cur as PlanItem | null;
  const was = o.sent ? plan.find((x) => x.key === o.sent) ?? null : null;
  const prev = was && (o.done(was.key) || o.skipped(was.key)) ? was : null;
  return {
    steps, cur: c, send: c && c.key !== o.sent ? c : null, prev,
    finished: plan.length > 0 && !c, doneN: steps.filter((s) => s.state === 'done' || s.state === 'skip').length, total: plan.length,
  };
}

/** 차례 머리 한 줄. */
export function runHead(doneN: number, total: number): string { return `${total}개 중 ${doneN}개 완료`; }
/** 한 칸이 끝나고 다음 칸으로 넘어갈 때 보일 한 줄 — «Claude 승인 끝 · 다음은 슬랙». 다음이 없으면 앞 말만. */
// ── (상민 2026-12-17) 도우미가 알린 칸의 끝 — «여기서 멈출게요» 를 골랐는데 뒤에 남은 앱으로 넘어가지 않고 도우미가 끝나 버렸다 ──────────
//  창은 칸을 맡길 때 «지금 칸 · 남은 칸» 을 서버에 알리고(planStepInfo), 도우미가 session_connect_step 으로 칸의 끝을 알리면 그 끝을 읽어
//  건너뜀이면 다음 칸을 곧바로 맡긴다(stepEndMove). 서버 · 턴 끝 훅 쪽은 src/sessions/connect-step.ts.

/** (순수) 칸의 이름 — 앱 · 데이터 칸은 그 이름, 로그인 · 자료 정리 승인 칸은 그 일까지(«Claude 로그인» · «Claude 자료 정리 승인»). */
export function planStepName(it: Pick<PlanItem, 'kind' | 'label'>): string {
  return it.kind === 'login' ? `${it.label} 로그인` : it.kind === 'seat' ? `${it.label} ${SEAT_SUB}` : it.label;
}
/** (순수) 칸을 맡길 때 알릴 것 — 지금 칸의 이름과, 그 뒤에 남은(끝나지도 건너뛰지도 않은) 칸의 이름. */
export function planStepInfo(plan: ReadonlyArray<PlanItem>, cur: PlanItem, gone: (key: string) => boolean): { label: string; left: string[] } {
  const at = plan.indexOf(cur);
  const after = at < 0 ? [] : plan.slice(at + 1);
  return { label: planStepName(cur), left: after.filter((i) => !gone(i.key)).map(planStepName) };
}
/** 건너뜀을 알린 도우미의 턴이 끝나기를 이만큼까지만 기다린다 — 바쁨 판정이 고장 나도 차례가 멈추지 않게. #6509 의 DECLINE_IDLE_MS 와 같은 크기
 *  (도는 턴 한가운데 다음 지시를 넣는 일을 줄인다 — 넣어도 대기 줄이 받아 둔다). */
export const STEP_END_WAIT_MS = 45_000;
/**
 * (순수) 도우미가 알린 칸의 끝 → 창이 할 일. 판정 순서(사양 엣지 표 connect-hub-view.test H3~H8):
 *  · 끝이 없다 · 지금 칸이 없다 · 이미 처리한 끝이다 → null
 *  · 끝의 칸 이름이 지금 칸과 다르다(사람이 그 칸을 먼저 넘겼다) → null — 다음 칸까지 덩달아 건너뛰지 않는다
 *  · 끝냄(done) → recheck — 서버 상태를 다시 읽는다(연결됨이면 차례가 스스로 넘어간다)
 *  · 건너뜀(skipped) → 턴이 끝났거나 본 지 STEP_END_WAIT_MS 가 지났으면 skip, 아니면 wait(다음 지시가 도는 턴 한가운데 들어가지 않게)
 */
export function stepEndMove(o: {
  ended: { outcome: 'done' | 'skipped'; label: string | null; at: number } | null | undefined;
  cur: string | null; turnOver: boolean; seenMs: number; handled: boolean;
}): 'skip' | 'recheck' | 'wait' | null {
  const e = o.ended;
  if (!e || !o.cur || o.handled) return null;
  if (e.label !== o.cur) return null;
  if (e.outcome === 'done') return 'recheck';
  return o.turnOver || o.seenMs >= STEP_END_WAIT_MS ? 'skip' : 'wait';
}

export function runNotice(prev: Pick<PlanItem, 'kind' | 'label'>, skipped: boolean, next: (Pick<PlanItem, 'label'> & Partial<Pick<PlanItem, 'kind'>>) | null): string {
  const a = prev.kind === 'login' ? `${prev.label} 로그인 ${skipped ? '건너뜀' : '끝'}` : skipped ? `${prev.label} 건너뜀` : prev.kind === 'seat' ? `${prev.label} 승인 끝` : `${prev.label} 연결 끝`;
  //  같은 AI 의 다음 걸음이면 이름만으로는 같은 말이 된다(«Claude 로그인 끝 · 다음은 Claude») — 무엇인지까지 적는다.
  return next ? `${a} · 다음은 ${next.label}${next.kind === 'login' ? ' 로그인' : next.kind === 'seat' && prev.kind === 'login' ? ' 자료 정리' : ''}` : a;
}

/**
 * 목록의 줄마다 차례 얼굴 — 맨 앞 = 연결 중(넘김 중이면 내 차례) · 그 뒤 = 다음 차례.
 *  ★ 연결된 줄(linked · on)에는 얼굴을 달지 않는다 — 연결됨이 늘 앞선다(2026-12-09 원준 «연결됐는데 계속 연결 중»).
 */
export type RunFace = 'doing' | 'next' | 'turn';
export function planFaces(steps: ReadonlyArray<{ item: PlanItem; state: StepState }>, tiles: ReadonlyArray<Pick<HubTile, 'key' | 'tone' | 'linked'>>): Record<string, RunFace> {
  const linked = new Set(tiles.filter((t) => t.linked === true || t.tone === 'on').map((t) => t.key));
  const faces: Record<string, RunFace> = {};
  for (const s of steps) {
    if (s.item.kind === 'seat' || s.item.kind === 'login' || linked.has(s.item.key)) continue;
    if (s.state === 'doing' || s.state === 'turn') faces[s.item.key] = s.state;
    else if (s.state === 'wait') faces[s.item.key] = 'next';
  }
  return faces;
}

// ── 가져오기(#6065 · 2026-12-10 원준) — 한 페이지 · 칸마다 상태 · 처음 설정 띠 ─────────────────────────────

/**
 * 칸 하나의 넘기는 열쇠 — 앱 줄은 앱 키(그 칸의 pane), 데이터베이스 줄은 `db-<종류>`.
 *  데이터베이스 줄은 pane 이 모두 `_db` 라 그 글자로는 어느 줄인지 모르고, 밑줄로 시작해 열쇠 꼴(TAKE_KEY)도 아니다 — 앱이 버린다.
 */
export function takeToken(t: Pick<HubTile, 'key' | 'kind' | 'pane'>): string {
  if (t.kind === 'data' && t.key.startsWith('db:')) return 'db-' + t.key.slice(3);
  //  (#6539) 구글 세 줄은 상세(pane google)를 함께 쓴다 — 앱 줄은 pane 이 아니라 그 줄의 앱 키로 넘긴다(지메일 google · google-drive · google-calendar).
  if (t.key.startsWith('app:')) return t.key.slice(4);
  return t.pane;
}
export function takeKeys(raw: string | null | undefined): string[] {
  const out: string[] = [];
  for (const k of String(raw ?? '').split(',')) {
    const v = k.trim().toLowerCase();
    if (TAKE_KEY.test(v) && !out.includes(v)) out.push(v);
    if (out.length >= 12) break;
  }
  return out;
}

/**
 * 웹에서 고른 칸을 데스크톱 앱으로 넘기는 주소(`<스킴>://open?ws=&take=`). **순수**.
 *  스킴은 계정 서버가 정한다(#6074) — 운영은 `lively`, QA 서버는 `lively-qa`(시험용 번들). GET /api/ui/me/app-gate 의 scheme 을 넘긴다.
 *  앱 스킴 꼴(`lively` · `lively-<소문자·숫자 1~20>`)이 아니면 `lively` 로 연다 — 이 값은 브라우저가 여는 주소의 맨 앞이라
 *  다른 앱 · 웹 주소 · 스크립트로 보내는 통로가 되면 안 된다. 열쇠는 takeKeys 를 한 번 더 지난다(앱이 받는 꼴만).
 */
export function appOpenUrl(scheme: unknown, ws: string | null, keys: readonly string[]): string {
  const s = typeof scheme === 'string' && /^lively(-[a-z0-9]{1,20})?$/.test(scheme) ? scheme : 'lively';
  const k = takeKeys(keys.join(','));
  const q = [ws ? 'ws=' + encodeURIComponent(ws) : '', k.length ? 'take=' + encodeURIComponent(k.join(',')) : ''].filter(Boolean).join('&');
  return s + '://open' + (q ? '?' + q : '');
}

/** 연결 전 칸의 아랫줄 — 그 앱에서 무엇을 가져오나. 모르는 앱은 서버가 준 상태 말을 쓴다. */
export const APP_WHAT: Readonly<Record<string, string>> = {
  slack: '채널 대화', notion: '페이지 · 데이터베이스', google: '드라이브 · 지메일 · 캘린더', linear: '이슈 · 프로젝트',
  clickup: '태스크 · 문서', figma: '파일 코멘트', outlook: '메일 · 일정', onedrive: '파일 · 폴더', dropbox: '파일 · 폴더', zotero: '논문 · 주석',
  github: '저장소 · PR · 이슈', gitlab: '저장소 · MR',
  //  (#6539) 구글 세 줄은 상세(pane google)를 함께 쓰므로 로고 열쇠로 찾는다 — 문서 · 시트 · 슬라이드는 드라이브 안의 파일 종류다.
  'google-gmail': '메일', 'google-drive': '파일 · 문서 · 시트', 'google-calendar': '일정',
};

/**
 * 칸 하나의 얼굴 — 상태는 여섯(연결 전 · 고름 · AI 가 하는 중 · 내 차례 · 연결됨 · 손볼 것) + 등록 칸(코드 · 데이터베이스) · 못 씀.
 *  ★ 연결됨이 늘 앞선다(차례 얼굴보다). 연결은 끝났는데 확인이 남은 칸(half)은 손볼 것이다.
 *  mark — 오른쪽 끝 표시(체크칸 · 연결됨 · 손볼 것 · 도는 중). sub — 아랫줄(doing · turn · next 는 화면이 말로 바꾼다).
 */
export type TileState = 'pick' | 'sel' | 'doing' | 'turn' | 'next' | 'ok' | 'fix' | 'add' | 'off';
export interface TileFace { state: TileState; mark: 'check' | 'ok' | 'fix' | 'team' | null; sub: string; act: string }
/** 팀이 이어 둔 칸의 아랫줄(처음 온 사람 — 초대받은 사람). */
export const TEAM_SUB = '팀이 연결함 · 바로 씁니다';
/**
 * 손볼 것의 아랫줄 — 칸 안에 한 줄로 들어가게 짧게(시안 «다시 로그인이 필요해요»). 서버의 긴 말(rowView word)을 할 일 하나로 줄인다.
 *  모르는 말은 그대로.
 */
export function fixWord(word: string): string {
  const w = String(word ?? '');
  if (/이메일과 다릅니다/.test(w)) return '다른 계정이 연결돼 있어요';
  if (/이메일 주소를 확인하지 못/.test(w)) return '메일 주소를 확인하지 못했어요';
  if (/이어서 모으지 못/.test(w)) return '메일을 못 모으고 있어요';
  if (/다시 (로그인|연결)/.test(w)) return '다시 로그인이 필요해요';
  if (/멈췄/.test(w)) return '자동 수집이 멈췄어요';
  return w;
}
/**
 * 연결 전 · 준비 필요 칸의 아랫줄 — 칸 안에 한 줄로 들어가게 짧게. 지금은 «꺼 둔 연결 방법»(#5999 — connect-routes-view rowView)만 줄인다:
 *  끈 사람이 칸만 보고도 자기가 끈 것임을 알아야 한다(다시 켜기는 칸을 누르면 열리는 상세에 있다). 모르는 말은 그대로.
 */
export function restWord(word: string): string {
  const w = String(word ?? '');
  return /^꺼 둔 연결 방법/.test(w) ? '내가 꺼 두었어요' : w;
}
/** 손볼 것인가 — 앱 줄인데 한 걸음이 남았다(다시 로그인 · 꺼진 수집 · 멈춘 수집). 페이지 맨 위 알림 줄과 레일 배지가 센다. */
export function needsFix(t: Pick<HubTile, 'kind' | 'tone' | 'pane' | 'collectionOff'>): boolean {
  return t.kind === 'app' && !!t.pane && (t.collectionOff === true || t.tone === 'half');
}
export function tileFace(t: HubTile, o: { run: RunFace | null; picked: boolean; team?: boolean }): TileFace {
  const what = APP_WHAT[t.icon] || APP_WHAT[t.pane] || '';
  //  연결된 칸의 아랫줄 — 앱은 무엇을 가져오는지(서버의 상태 말은 길어 칸에서 잘린다 · 상태는 오른쪽 «연결됨» 이 말한다).
  //   코드 저장소 · 데이터베이스 줄은 센 수(저장소 3개 · 2곳 연결됨)가 그 자리다.
  const okSub = (): string => (o.team ? TEAM_SUB : t.kind === 'app' && !t.key.startsWith('code:') ? (what || t.word) : (t.word === '연결됨' ? (what || t.word) : t.word));
  //  칸 오른쪽 위 단추는 무엇이 막혔는지를 말한다(시안: 로그인이 풀린 칸은 [다시 로그인]) — 맨 위 알림 줄은 [다시 연결].
  const fix = (): TileFace => { const sub = fixWord(t.word); return { state: 'fix', mark: 'fix', sub, act: sub === '다시 로그인이 필요해요' ? '다시 로그인' : (t.act || '다시 연결') }; };
  if (t.collectionOff) return fix();
  if (t.tone === 'on') return { state: 'ok', mark: o.team ? 'team' : 'ok', sub: okSub(), act: '' };
  if (t.linked) return t.tone === 'half' ? fix() : { state: 'ok', mark: o.team ? 'team' : 'ok', sub: okSub(), act: '' };
  if (o.run) return { state: o.run === 'doing' ? 'doing' : o.run === 'turn' ? 'turn' : 'next', mark: null, sub: o.run, act: '' };
  //  (#6531) 연결 방법을 정해야 하는 앱도 따로 세우지 않는다 — 고르는 일은 차례에서 한다(pickable 머리말의 규칙).
  if (needsFix(t)) return fix();
  if (pickable(t)) return { state: o.picked ? 'sel' : 'pick', mark: 'check', sub: what || t.word, act: '' };
  if (t.kind === 'data' && t.pane && (t.tone === 'off' || t.tone === 'unknown')) return { state: 'add', mark: null, sub: t.pane === PANE_DB ? '읽기 전용 조회' : '저장소', act: '' };
  return { state: 'off', mark: null, sub: restWord(t.word), act: '' };
}

/**
 * 처음 설정 띠 — 칸 상태에서 센다(따로 진행 값을 들지 않는다 — 나갔다 와도 그대로다).
 *  체크 셋: AI 연결(필수) · 파일 올리기 · 쓰던 앱 연결(둘은 선택). AI 가 있으면 단추가 [홈으로](주), 없으면 [나중에 할게요].
 *  team — 처음 온 사람인데 이미 연결된 앱이 있다(팀이 이어 두었다 — 초대받은 사람).
 *  busy — 지금 하는 중(파일을 올리는 중 · 앱을 골랐거나 가져오는 중) — AI 보다 먼저 해도 그 칸이 «지금» 이다(시안 «한꺼번에»).
 *  back — 이 화면을 열 때 이미 AI 가 있었다(하다 나갔다 다시 왔다 — «이어서 해 주세요»).
 */
export type WelcomeTitle = 'wNew' | 'wBusy' | 'wTeam' | 'wAi' | 'wBack' | 'wAll';
export function welcomeFace(n: { ai: number; files: number; apps: number; team: boolean; busy?: { files: boolean; apps: boolean }; back?: boolean }): { title: WelcomeTitle; checks: Array<'done' | 'cur' | ''>; home: boolean } {
  const ai = n.ai > 0, files = n.files > 0, apps = n.apps > 0;
  const bf = !!n.busy?.files, ba = !!n.busy?.apps;
  const title: WelcomeTitle = !ai ? (n.team ? 'wTeam' : bf || ba ? 'wBusy' : 'wNew') : files && apps ? 'wAll' : n.back ? 'wBack' : 'wAi';
  return { title, checks: [ai ? 'done' : 'cur', files ? 'done' : ai || bf ? 'cur' : '', apps ? 'done' : ai || ba ? 'cur' : ''], home: ai };
}
