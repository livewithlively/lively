// connect-hub-view.ts — 연결 화면(v2/connect-hub.ts)의 **판정**. DOM · 네트워크를 모른다(표로 시험한다).
//
//  한 줄(2026-12-08 원준 «외부 앱 연결 화면을 완전히 새로 · DB 와 코드 저장소도 그냥 앱을 연결하는 것처럼»):
//   AI 계정 · 외부 앱 · 코드 저장소 · 데이터베이스가 **같은 모양의 줄** 로 선다 — 줄 하나 = 연결할 것 하나, 오른쪽 끝 = 지금 할 일 또는 상태.
//   같은 화면이 두 모드로 쓰인다 — 처음 설정(온보딩: 화면 전체 · 사이드바 없음)과 평상시(셸 안).
//  같은 날 다시(원준 «AI 계정 연결과 외부 앱 연결은 단계가 다른 것처럼 보여야 … 지금은 AI 계정부터»):
//   처음 설정은 **두 단계** 다 — ① AI 계정 → ② 외부 앱(코드 저장소 · 데이터베이스 포함). 한 번에 한 단계만 보인다. 평상시는 같은 줄을 한 장에 차례로 세운다.
//  여기는 «무엇을 어떤 줄로 보일까 · 지금 어느 단계의 무엇을 보일까 · 단계 단추가 무엇인가 · 처음 설정을 끝낼 때 무엇을 보낼까» 만 정한다.
import type { RowBucket } from './connect-routes-view.js';

/** 칸의 빛깔 — 연결됨 · 하나만 더 · 연결 전 · 먼저 준비 필요 · 못 읽음 · 모름(재 보지 않았다). */
export type HubTone = 'on' | 'half' | 'off' | 'soon' | 'err' | 'unknown';
export type HubKind = 'ai' | 'app' | 'data';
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
}

export interface HubAiIn { key: string; label: string; loggedIn: boolean | null }
export interface HubAppIn { app: string; label: string; bucket: RowBucket; word: string }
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

export const PANE_AI = '_ai';
export const PANE_GIT = '_git';
export const PANE_DB = '_db';

/** 앱 칸의 차례 — 손볼 것(하나만 더) → 연결됨 → 연결 전 → 준비 필요 → 못 읽음. 같은 묶음 안에서는 받은 차례 그대로.
 *  (2026-12-08 구성안 — 연결된 것이 연결 전보다 앞이다. 평상시에는 쓰는 것을 먼저 보고, 처음 설정에서는 방금 연결한 것이 위로 올라와 보인다.) */
const APP_ORDER: Record<RowBucket, number> = { half: 0, on: 1, off: 2, soon: 3, err: 4 };

const count = (n: number, unit: string): { word: string; tone: HubTone } =>
  (n > 0 ? { word: `${n}${unit} 연결됨`, tone: 'on' } : { word: '연결 전', tone: 'off' });

/**
 * 코드 저장소가 사는 곳 — 줄 하나가 한 곳이다(2026-12-08 원준 «코드 저장소도 지원하는 연결처를 로고로 쫙»).
 *  저장소 등록은 git 주소 하나면 되므로 어느 git 서버든 된다. 목록에서 골라 넣는 길(repo_discover)이 있는 곳이 깃허브 · 깃랩이고,
 *  그 밖은 «다른 Git 서버» 한 줄이다(주소를 직접 넣는다).
 */
export const CODE_HOSTS: ReadonlyArray<{ id: string; icon: string; label: string }> = [
  { id: 'github', icon: 'github', label: '깃허브' },
  { id: 'gitlab', icon: 'gitlab', label: '깃랩' },
  { id: 'other', icon: 'git', label: '다른 Git 서버' },
];
/** 저장소 주소 → 어느 줄인가. https · ssh(git@host:…) 둘 다 읽는다. 못 읽으면 other. */
export function codeHostOf(url: string | null | undefined): string {
  const s = String(url ?? '').trim().toLowerCase();
  const m = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/]*@)?([^/:?#]+)/.exec(s);
  const host = m ? m[1]! : '';
  if (host === 'github.com' || host.endsWith('.github.com') || /(^|\.)github\./.test(host)) return 'github';
  if (/(^|[.-])gitlab([.-]|$)/.test(host)) return 'gitlab';
  return 'other';
}
/**
 * 데이터베이스 줄 — 지금 붙는 곳만 세운다(2026-12-08 원준 «포스트그레랑 MySQL 말고도 좀 더»).
 *  접속 엔진은 둘이다(src/db/sources.ts driver = postgres | mysql). 앞의 두 줄이 그 엔진이고, 뒤의 넷은 그 엔진을 그대로 내주는
 *  관리형 서비스다 — 등록 화면도 연결 방식도 같고, 사람이 «우리 DB 가 여기 있나» 를 로고로 찾게 하려고 줄을 따로 준다.
 *  ⚠ MariaDB 는 여기 없다 — mysql 엔진이 쿼리마다 먼저 보내는 `SET SESSION max_execution_time` 을 MariaDB 가 모른다(11.8 실측 ERROR 1193).
 */
export const DB_KINDS: ReadonlyArray<{ id: string; icon: string; label: string }> = [
  { id: 'postgres', icon: 'postgresql', label: 'PostgreSQL' },
  { id: 'mysql', icon: 'mysql', label: 'MySQL' },
  { id: 'rds', icon: 'aws', label: 'Amazon RDS · Aurora' },
  { id: 'supabase', icon: 'supabase', label: 'Supabase' },
  { id: 'neon', icon: 'neon', label: 'Neon' },
  { id: 'gcloud', icon: 'google-cloud', label: 'Google Cloud SQL' },
];
/** 관리형 서비스는 주소의 호스트 꼬리로 알아본다(그 회사가 내주는 주소 꼴). 꼬리는 점 경계로만 맞춘다 — 비슷한 이름의 남의 도메인을 그 줄에 세지 않는다. */
const DB_HOSTED: ReadonlyArray<{ id: string; tails: readonly string[] }> = [
  { id: 'rds', tails: ['rds.amazonaws.com', 'rds.cn-north-1.amazonaws.com.cn', 'rds.cn-northwest-1.amazonaws.com.cn'] },
  { id: 'supabase', tails: ['supabase.co', 'supabase.com'] },
  { id: 'neon', tails: ['neon.tech'] },
  { id: 'gcloud', tails: ['sql.goog'] },
];
/**
 * 등록된 데이터베이스 한 곳이 어느 줄인가 — 호스트가 관리형 서비스의 주소면 그 줄, 아니면 드라이버 줄. 한 곳은 한 줄에만 센다.
 *  모르는 드라이버는 어느 줄도 아니다(null) — 서버도 그런 행은 쓰지 않는다. 호스트가 없으면(주소 없이 등록) 드라이버 줄이다.
 */
export function dbKindOf(driver: string | null | undefined, host?: string | null): string | null {
  const d = String(driver ?? '').trim().toLowerCase();
  if (d !== 'postgres' && d !== 'mysql') return null;
  const h = String(host ?? '').trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  for (const k of DB_HOSTED) if (k.tails.some((t) => h === t || h.endsWith('.' + t))) return k.id;
  return d;
}

/** 읽어 온 것 → 화면의 칸. 못 읽은 묶음은 빈 묶음이 아니라 «못 읽음» 칸 하나로 남긴다(거짓 «연결 전» 을 만들지 않는다). */
export function hubTiles(i: HubIn): HubGroups {
  const ai: HubTile[] = i.ai == null
    ? [{ key: 'ai:_', kind: 'ai', icon: '', label: 'AI 계정', word: '상태를 불러오지 못했어요', tone: 'err', pane: PANE_AI }]
    : i.ai.map((a) => ({
      key: 'ai:' + a.key, kind: 'ai' as const, icon: a.key, label: a.label, pane: PANE_AI,
      word: a.loggedIn === true ? '연결됨' : a.loggedIn === false ? '연결 전' : '눌러서 확인',
      tone: (a.loggedIn === true ? 'on' : a.loggedIn === false ? 'off' : 'unknown') as HubTone,
    }));
  const apps: HubTile[] = i.apps == null
    ? [{ key: 'app:_', kind: 'app', icon: '', label: '외부 앱', word: '상태를 불러오지 못했어요', tone: 'err', pane: '' }]
    : i.apps.map((a, n) => ({ a, n })).sort((x, y) => (APP_ORDER[x.a.bucket] - APP_ORDER[y.a.bucket]) || (x.n - y.n))
      .map(({ a }) => ({ key: 'app:' + a.app, kind: 'app' as const, icon: a.app, label: a.label, word: a.word, tone: a.bucket as HubTone, pane: a.app }));
  //  코드 저장소 · 데이터베이스 — 지원하는 곳마다 줄 하나. 못 읽었으면 «못 읽음» 줄 하나(그래도 등록 화면으로 가는 길은 남긴다).
  const code: HubTile[] = i.repos == null
    ? [{ key: 'code:_', kind: 'data', icon: 'git', label: '코드 저장소', word: '상태를 불러오지 못했어요', tone: 'err', pane: PANE_GIT }]
    : CODE_HOSTS.map((h) => ({ key: 'code:' + h.id, kind: 'data' as const, icon: h.icon, label: h.label, pane: PANE_GIT,
      ...count(i.repos!.filter((u) => codeHostOf(u) === h.id).length, '개') }));
  //  데이터베이스는 등록할 수 있는 사람(관리자)에게만 보인다. 모르는 드라이버로 등록된 것은 어느 줄에도 세지 않는다(dbKindOf).
  const dbAt = i.dbs == null ? [] : i.dbs.map((d) => dbKindOf(d?.driver, d?.host));
  const db: HubTile[] = !i.canDb ? []
    : i.dbs == null
      ? [{ key: 'db:_', kind: 'data', icon: 'postgresql', label: '데이터베이스', word: '상태를 불러오지 못했어요', tone: 'err', pane: PANE_DB }]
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
export function hubPane(pane: string | null | undefined, g: HubGroups): string | null {
  const p = String(pane ?? '').trim();
  if (!p) return null;
  if (p === PANE_AI) return PANE_AI;
  if (p === PANE_GIT) return PANE_GIT;
  if (p === PANE_DB) return g.db.length ? PANE_DB : null;
  if (p.startsWith('_')) return null;
  const unread = g.apps.length === 1 && g.apps[0]!.key === 'app:_';
  return unread || g.apps.some((t) => t.pane === p) ? p : null;
}

/** 처음 설정의 단계 — ① AI 계정 · ② 외부 앱(코드 저장소 · 데이터베이스 포함). 차례가 곧 뜻이다(AI 가 먼저). */
export type HubStage = 'ai' | 'apps';
export const HUB_STAGES: readonly HubStage[] = ['ai', 'apps'];

/**
 * 지금 보일 것 — 어느 단계의 목록인가, 아니면 상세 하나인가.
 *  · 고른 것이 없으면 지금 단계의 목록  · `_ai` 는 AI 단계의 목록(상세가 따로 없다 — AI 줄이 곧 연결하는 자리다)
 *  · 그 밖(앱 키 · `_git` · `_db`)은 그것의 상세 — 그 줄들은 둘째 단계에 있으므로 단계도 거기로 맞춘다(되돌아가면 그 목록이 선다).
 *  pane 은 hubPane 을 거친 값이다(모르는 이름은 이미 null).
 */
export function hubView(pane: string | null | undefined, cur: HubStage): { stage: HubStage; detail: string | null } {
  const p = String(pane ?? '');
  if (!p) return { stage: cur === 'apps' ? 'apps' : 'ai', detail: null };
  if (p === PANE_AI) return { stage: 'ai', detail: null };
  return { stage: 'apps', detail: p };
}

/**
 * 단계의 단추 — 처음 설정 화면 머리의 단추 하나가 무엇인가.
 *  · AI 단계: 연결된 AI 가 하나라도 있으면 [다음](주 단추), 없으면 [건너뛰기](흐린 단추) — 가두지는 않되 «먼저 할 일» 이 남았음을 보인다.
 *  · 앱 단계: [라이블리 시작하기](처음 설정을 끝낸다).
 */
export function stageAction(stage: HubStage, aiOn: number): { kind: 'next' | 'skip' | 'finish'; primary: boolean } {
  if (stage === 'apps') return { kind: 'finish', primary: true };
  return Number.isFinite(aiOn) && aiOn >= 1 ? { kind: 'next', primary: true } : { kind: 'skip', primary: false };
}

/** 단계 표시(1 · 2) — 지금 단계인가 · 그 단계의 것이 하나라도 연결됐나. 지나쳤다고 «됨» 으로 치지 않는다. */
export function hubSteps(stage: HubStage, n: { ai: number; apps: number; data: number }): Array<{ stage: HubStage; current: boolean; done: boolean }> {
  const got = (v: number): number => (Number.isFinite(v) && v > 0 ? v : 0);
  const done: Record<HubStage, boolean> = { ai: got(n.ai) >= 1, apps: got(n.apps) + got(n.data) >= 1 };
  return HUB_STAGES.map((s) => ({ stage: s, current: s === stage, done: done[s] }));
}

/**
 * 줄의 오른쪽 끝과 아랫줄 — 줄 하나가 «지금 할 일» 또는 «상태» 를 하나만 말한다.
 *  · 연결됨 → «연결됨»(어떻게 연결됐는지가 따로 있으면 아랫줄에)  · 하나만 더 → «확인 필요» + 무엇이 남았는지
 *  · 연결 전 → «연결»(긴 준비 말은 줄에 싣지 않는다 — 누르면 상세가 이끈다)  · 준비 필요 · 못 읽음 → 오른쪽 없이 그 말만
 *  · 데이터 · 코드의 연결됨은 수가 곧 상태다(«2개 연결됨»).
 */
export interface RowFace { act: string; kind: 'ok' | 'warn' | 'go' | 'none'; sub: string }
export function rowFace(t: HubTile): RowFace {
  if (t.tone === 'on') return t.kind === 'data' ? { act: t.word, kind: 'ok', sub: '' } : { act: '연결됨', kind: 'ok', sub: t.word === '연결됨' ? '' : t.word };
  if (t.tone === 'half') return { act: '확인 필요', kind: 'warn', sub: t.word };
  if (t.tone === 'off' || t.tone === 'unknown') return t.pane ? { act: '연결', kind: 'go', sub: '' } : { act: '', kind: 'none', sub: t.word };
  return { act: '', kind: 'none', sub: t.word };
}

/**
 * 연결 화면 안의 링크를 어떻게 다룰까(처음 설정 모드). 화면을 떠나는 링크가 처음 설정을 끊지 않게 한다.
 *  · `#/connect` → 고른 것을 푼다  · `#/connect/<pane>` → 그 칸을 연다  · 그 밖의 앱 안 주소(`#/…`) → 막는다(처음 설정을 끝낸 뒤 연다)
 *  · 바깥 주소(http …) · 주소 없음 → 건드리지 않는다(브라우저가 연다).
 */
export type HubLink = { do: 'clear' } | { do: 'open'; pane: string } | { do: 'block' } | { do: 'pass' };
export function hubLink(href: string | null | undefined): HubLink {
  const h = String(href ?? '');
  if (!h.startsWith('#')) return { do: 'pass' };
  const m = /^#\/connect(?:\/([^/?#]*))?\/?(?:[?#].*)?$/.exec(h);
  if (!m) return { do: 'block' };
  let seg = '';
  try { seg = decodeURIComponent(m[1] ?? ''); } catch (_) { return { do: 'block' }; }
  return seg ? { do: 'open', pane: seg } : { do: 'clear' };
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
 *  · session — 연결 세션에 그 앱을 맡긴다(화면은 «연결하는 중» 이 된다)
 *  · detail — 그 줄의 상세(직접 설정)를 연다: 앱이 아닌 줄(데이터베이스 · 코드 저장소)이거나, AI 가 조작할 브라우저가 없는 화면(브라우저로 연 웹)
 *  · need-ai — 연결된 AI 가 없다. 세션을 열지 않고 AI 계정부터 연결하게 한다
 */
export type ConnectWay = 'session' | 'detail' | 'need-ai';
export function connectWay(t: Pick<HubTile, 'kind'>, env: { aiOn: number; canDrive: boolean }): ConnectWay {
  if (t.kind !== 'app' || !env.canDrive) return 'detail';
  return Number.isFinite(env.aiOn) && env.aiOn >= 1 ? 'session' : 'need-ai';
}

/** 연결 세션에 넣을 말 — 앱 이름을 그대로 싣는다(세션의 연결 스킬이 그 앱의 길을 고른다). */
export function connectSay(label: string): string {
  const name = String(label ?? '').trim();
  const how = '옆 브라우저를 직접 조작해서 끝까지 진행하고, 로그인처럼 내가 해야 하는 것만 넘겨 줘.';
  return name ? `라이블리 liv-connect 스킬로 ${name} 연결해 줘. ${how}` : `라이블리 liv-connect 스킬로 외부 앱 연결 도와줘. ${how}`;
}

/**
 * 맡긴 차례 → 줄마다 무엇을 보일까.
 *  · 차례의 맨 앞(아직 연결되지 않은 것)이 «연결 중»(doing), 그 뒤는 «다음 차례»(next).
 *  · 브라우저가 사람에게 넘긴 동안에는 맨 앞이 «내 차례»(turn).
 *  · 연결된 줄 · 목록에 없는 줄은 차례에서 빠진다(돌려주는 queue 가 정리된 차례다).
 */
export type RunFace = 'doing' | 'next' | 'turn';
export function runFaces(queue: readonly string[], tiles: readonly HubTile[], handoff: boolean): { queue: string[]; faces: Record<string, RunFace> } {
  const tone = new Map(tiles.map((t) => [t.key, t.tone] as const));
  const left = [...new Set(queue)].filter((k) => tone.has(k) && tone.get(k) !== 'on');
  const faces: Record<string, RunFace> = {};
  left.forEach((k, i) => { faces[k] = i === 0 ? (handoff ? 'turn' : 'doing') : 'next'; });
  return { queue: left, faces };
}

/**
 * 평상시의 AI 계정 묶음 — 연결된 것만 줄로 보이고 나머지는 한 줄 뒤에 접는다.
 *  연결된 것이 없으면 접지 않는다(연결할 것이 안 보이면 안 된다). 전부 연결됐으면 접을 것이 없다.
 */
export function aiFold(ai: readonly HubTile[]): { fold: boolean; rest: string[] } {
  const rest = ai.filter((t) => t.tone !== 'on' && t.tone !== 'err').map((t) => t.label);
  const on = ai.filter((t) => t.tone === 'on').length;
  return on >= 1 && rest.length >= 1 ? { fold: true, rest } : { fold: false, rest: [] };
}
