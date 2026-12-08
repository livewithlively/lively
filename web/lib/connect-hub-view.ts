// connect-hub-view.ts — 연결 화면(v2/connect-hub.ts)의 **판정**. DOM · 네트워크를 모른다(표로 시험한다).
//
//  한 줄(2026-12-08 원준 «외부 앱 연결 화면을 완전히 새로 · DB 와 코드 저장소도 그냥 앱을 연결하는 것처럼»):
//   AI 계정 · 쓰던 앱 · 데이터베이스 · 코드 저장소가 **같은 모양의 칸** 으로 한 화면에 선다. 칸을 누르면 오른쪽에 그것의 연결이 열린다.
//   같은 화면이 두 모드로 쓰인다 — 처음 설정(온보딩: 화면 전체 · 사이드바 없음)과 평상시(셸 안).
//  여기는 «무엇을 어떤 칸으로 보일까 · 무엇이 골라졌나 · 처음 설정을 끝낼 때 무엇을 보낼까» 만 정한다.
import type { RowBucket } from './connect-routes-view.js';

/** 칸의 빛깔 — 연결됨 · 하나만 더 · 연결 전 · 먼저 준비 필요 · 못 읽음 · 모름(재 보지 않았다). */
export type HubTone = 'on' | 'half' | 'off' | 'soon' | 'err' | 'unknown';
export type HubKind = 'ai' | 'app' | 'data';
export interface HubTile {
  /** 칸마다 하나 — `ai:claude` · `app:slack` · `data:git` · `data:db`. */
  key: string;
  kind: HubKind;
  /** 로고를 고르는 이름(AI 는 하네스 키, 앱은 앱 키, 데이터는 repo · db). */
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
export interface HubIn {
  /** 이 서버에서 쓸 수 있는 AI — null 이면 못 읽었다. */
  ai: readonly HubAiIn[] | null;
  /** 앱마다 연결 상태 — null 이면 못 읽었다. */
  apps: readonly HubAppIn[] | null;
  /** 등록된 코드 저장소 수 — null 이면 못 읽었다. */
  repos: number | null;
  /** 등록된 데이터베이스 수 — null 이면 못 읽었다. */
  dbs: number | null;
  /** 데이터베이스를 등록할 수 있는 사람인가(관리자). 아니면 그 칸을 보이지 않는다. */
  canDb: boolean;
}
export interface HubGroups { ai: HubTile[]; apps: HubTile[]; data: HubTile[] }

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

/** 앱 칸의 차례 — 손볼 것이 있는 것부터(하나만 더 → 연결 전 → 연결됨 → 준비 필요 → 못 읽음). 같은 묶음 안에서는 받은 차례 그대로. */
const APP_ORDER: Record<RowBucket, number> = { half: 0, off: 1, on: 2, soon: 3, err: 4 };

const count = (n: number | null, unit: string): { word: string; tone: HubTone } =>
  n == null ? { word: '상태를 불러오지 못했어요', tone: 'err' }
    : n > 0 ? { word: `${n}${unit} 연결됨`, tone: 'on' }
      : { word: '연결 전', tone: 'off' };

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
    ? [{ key: 'app:_', kind: 'app', icon: '', label: '쓰던 앱', word: '상태를 불러오지 못했어요', tone: 'err', pane: '' }]
    : i.apps.map((a, n) => ({ a, n })).sort((x, y) => (APP_ORDER[x.a.bucket] - APP_ORDER[y.a.bucket]) || (x.n - y.n))
      .map(({ a }) => ({ key: 'app:' + a.app, kind: 'app' as const, icon: a.app, label: a.label, word: a.word, tone: a.bucket as HubTone, pane: a.app }));
  const git = count(i.repos, '개');
  const data: HubTile[] = [{ key: 'data:git', kind: 'data', icon: 'repo', label: '코드 저장소', ...git, pane: PANE_GIT }];
  if (i.canDb) { const db = count(i.dbs, '곳'); data.unshift({ key: 'data:db', kind: 'data', icon: 'db', label: '데이터베이스', ...db, pane: PANE_DB }); }
  return { ai, apps, data };
}

/** 묶음마다 연결된 수 — 화면 머리의 한 줄과 «AI 없이 시작할까요» 물음의 근거. */
export function hubCounts(g: HubGroups): { ai: number; apps: number; data: number } {
  const on = (t: HubTile[]): number => t.filter((x) => x.tone === 'on').length;
  return { ai: on(g.ai), apps: on(g.apps), data: on(g.data) };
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
  if (p === PANE_DB) return g.data.some((t) => t.pane === PANE_DB) ? PANE_DB : null;
  if (p.startsWith('_')) return null;
  const unread = g.apps.length === 1 && g.apps[0]!.key === 'app:_';
  return unread || g.apps.some((t) => t.pane === p) ? p : null;
}

/** 칸이 지금 골라져 있나 — AI 칸은 어느 것이든 같은 자리(_ai)를 연다. */
export const tileSelected = (t: HubTile, pane: string | null): boolean => !!pane && !!t.pane && t.pane === pane;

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
