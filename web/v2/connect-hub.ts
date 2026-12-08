// v2/connect-hub.ts — 연결 화면(#5965 · 2026-12-08 원준 «외부 앱 연결 화면을 완전히 새로»).
//
//  한 화면에 **연결할 것 전부** 가 같은 모양의 칸으로 선다 — AI 계정 · 쓰던 앱 · 데이터베이스 · 코드 저장소.
//  (종전엔 AI 계정은 [내 설정]과 처음 설정의 한 장면에, 데이터베이스 · 코드 저장소는 목록 맨 아래 «코드와 데이터» 묶음에 따로 있었다.
//   «DB 와 코드 저장소도 그냥 앱을 연결하는 것처럼».)
//  왼쪽은 칸, 오른쪽은 고른 칸의 연결. 오른쪽에 여는 것은 **새로 만들지 않았다** — 앱 상세(renderConnectApp) · 코드와 데이터
//  (renderConnectData) · AI 계정 줄(mountAiList)을 그대로 부른다. 저장 · 조회 경로는 한 벌이다.
//
//  두 모드(2026-12-07 회의 «이 화면의 모드를 온보딩 모드랑 평상시 모드 두 개»):
//   · onboarding — 처음 설정. 화면 전체를 쓰고 사이드바가 없다(셸이 ob-bare 로 걷는다). 아무것도 고르지 않았을 때 오른쪽에 라이블리 소개와
//     «이렇게 시작하세요» 가 선다. [라이블리 시작하기] 가 처음 설정을 끝낸다(이름 · 파일 장면은 없다 — 이름은 가입 때 정해졌고 파일은 웹에서
//     앱을 받는 동안 올린다). 화면 안의 링크는 처음 설정을 떠나지 않게 다룬다(lib/connect-hub-view.ts hubLink).
//   · normal — 셸 안의 [연결] 화면(#/connect · #/connect/<칸>). 칸은 링크다(주소가 곧 고른 칸).
//  판정(무슨 칸 · 무엇이 골라졌나 · 끝낼 때 무엇을 보내나)은 lib/connect-hub-view.ts(순수)에 있다.
//
//  ── 지식 만들기(상민) 자리 ──
//   «외부 앱을 연결하면 딸깍으로 지식 만들기» 는 이 화면에 단추로 붙는다. 붙이는 법: registerHubAction(fn) — 칸마다 불려서 단추(또는 null)를
//   돌려준다. 여기서는 자리만 열어 두고 아무것도 그리지 않는다(없는 기능을 있는 것처럼 보이지 않는다).
import { api, el, hasScope, state, sv, toast } from '../core.js';
import { confirmDialog, skeleton } from '../ui-primitives.js';
import { svcTile } from '../svc-icons.js';
import { iconPath } from '../lib/icon-paths.js';
import { AI_BRAND, AI_LOGO } from '../lib/ai-logos.js';
import { rowView } from '../lib/connect-routes-view.js';
import { readGateUpload, readPrior } from '../lib/app-gate-rules.js';
import {
  hubApps, hubCounts, hubFinishBody, hubLink, hubPane, hubTiles, tileSelected, PANE_AI, PANE_DB, PANE_GIT,
  type HubGroups, type HubTile,
} from '../lib/connect-hub-view.js';
import { loadConnectStatus } from './connect-routes.js';
import { connectStarter, loadMyApps, renderConnectApp, renderConnectData } from './connect.js';
import { mountAiList, visibleAiRows, type AiAccountRow } from './onboarding-ai.js';
import { clearWelcomeDeferred, markWelcomeSeen, OB_COPY, OB_DONE_KEY, onboardingDone } from './onboarding.js';
import { startSetupWatch } from './setup-watch.js';

export interface HubOpts {
  mode: 'onboarding' | 'normal';
  /** 처음에 열 칸(주소의 #/connect/<pane>). */
  pane?: string | null;
  /** 처음 설정을 끝냈다(셸이 목록을 다시 읽는다). */
  onDone?: () => void;
}
export interface Hub {
  /** 다른 칸을 연다(주소가 바뀌었다) — 화면을 새로 짜지 않는다. */
  select(pane: string | null): void;
  alive(): boolean;
  destroy(): void;
}

/** 칸마다 붙는 단추 — 다른 기능(지식 만들기 등)이 이 화면에 자기 단추를 올리는 자리. 돌려준 노드는 칸 아래에 붙는다. */
export type HubAction = (tile: HubTile) => HTMLElement | null;
const hubActions: HubAction[] = [];
export function registerHubAction(fn: HubAction): () => void {
  hubActions.push(fn);
  return () => { const i = hubActions.indexOf(fn); if (i >= 0) hubActions.splice(i, 1); };
}

/** 문구 — 바꿀 말은 여기 한 곳에 모은다. */
export const HUB_COPY = {
  //  메뉴 이름과 같은 말을 쓴다(왼쪽 메뉴 · 탭 제목이 «외부 앱 연결» 이다) — 다른 이름이면 «나중에 거기서» 라는 안내가 가리키는 곳이 없다.
  title: '외부 앱 연결',
  titleOnb: '라이블리가 일할 수 있게 연결해 주세요',
  subOnb: 'AI 계정과 쓰던 앱을 연결하면 준비가 끝납니다. 지금 다 하지 않아도 되고, 나중에 왼쪽 [외부 앱 연결]에서 이어 할 수 있어요.',
  sub: 'AI 계정 · 쓰던 앱 · 데이터베이스 · 코드 저장소를 한곳에서 연결합니다. 칸을 누르면 오른쪽에 그것의 연결이 열려요.',
  gAi: 'AI 계정', gAiNote: '일을 맡길 AI — 하나면 됩니다',
  gApps: '쓰던 앱', gAppsNote: '자료를 모아 올 곳',
  gData: '데이터 · 코드', gDataNote: 'AI가 조회할 데이터베이스와 우리 코드',
  start: '라이블리 시작하기', starting: '준비하고 있어요…',
  introSteps: [
    ['AI 계정 연결', '일을 맡길 AI 계정에 로그인합니다. 쓰시는 AI 하나면 됩니다.'],
    ['쓰던 앱 연결', '슬랙 · 노션 · 구글 드라이브처럼 자료가 있는 곳을 연결합니다.'],
    ['데이터 · 코드 연결', '필요하면 데이터베이스와 코드 저장소도 같은 방식으로 연결합니다.'],
  ] as ReadonlyArray<readonly [string, string]>,
  pickHint: '왼쪽에서 연결할 것을 누르세요.',
  otherApps: '목록에 없는 앱도 [연결 도와줘]를 누르고 앱 이름을 말하면, AI 가 그 앱에서 되는 길(키로 읽어 오기 · 웹훅으로 받기 · 파일 올리기)을 찾아 한 걸음씩 도와드려요.',
  noAiTitle: 'AI 계정 없이 시작할까요?',
  noAiLines: ['AI 계정을 연결하지 않으면 올린 파일 정리와 자료 수집 뒤의 정리가 시작되지 않습니다.', '나중에 왼쪽 [외부 앱 연결]에서 언제든 연결할 수 있어요.'],
  blocked: '처음 설정을 마친 뒤에 열 수 있어요.',
} as const;

const esc = (s: unknown): string => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const lineIcon = (k: string): SVGElement => sv('svg', { class: 'v2-ic', viewBox: '0 0 24 24', 'aria-hidden': 'true' }, sv('path', { d: iconPath('cn-' + k) })) as SVGElement;

/** 칸의 그림 — AI 는 그 AI 의 로고, 앱은 브랜드 타일, 데이터 · 코드는 우리 색 타일. */
function tileIcon(t: HubTile): HTMLElement {
  if (t.kind === 'ai') { const s = el('span', { class: 'svc-tile cnh-ai-ic', 'aria-hidden': 'true' }) as HTMLElement; s.innerHTML = AI_LOGO[t.icon] || ''; return s; }
  if (t.kind === 'data') return el('span', { class: 'svc-tile cn-asset-tile', 'aria-hidden': 'true' }, lineIcon(t.icon)) as HTMLElement;
  return svcTile(t.icon || t.label, t.label, t.tone !== 'soon' && t.tone !== 'err') as HTMLElement;
}

interface Loaded { groups: HubGroups; }
async function loadAll(): Promise<Loaded> {
  const [ai, status, mine, repos, dbs] = await Promise.all([
    api('/api/ui/me/ai-accounts').then((r: any) => visibleAiRows((Array.isArray(r?.accounts) ? r.accounts : []) as AiAccountRow[])).catch(() => null),
    loadConnectStatus().catch(() => null),
    loadMyApps(),
    api('/api/ui/repos').then((r: any) => (Array.isArray(r?.repos) ? r.repos.length as number : null)).catch(() => null),
    hasScope('admin')
      ? api('/api/ui/org/db-sources').then((r: any) => (Array.isArray(r?.sources) ? r.sources.length as number : null)).catch(() => null)
      : Promise.resolve(null),
  ]);
  return {
    groups: hubTiles({
      ai: ai ? ai.map((a) => ({ key: a.key, label: AI_BRAND[a.key] || a.label, loggedIn: a.loggedIn })) : null,
      apps: hubApps(status ? status.apps.map((a) => { const v = rowView(a); return { app: a.app, label: a.label, bucket: v.bucket, word: v.word }; }) : null, mine),
      repos, dbs, canDb: hasScope('admin'),
    }),
  };
}

export function renderConnectHub(host: HTMLElement, opts: HubOpts): Hub {
  const onb = opts.mode === 'onboarding';
  let gone = false;
  let groups: HubGroups | null = null;
  let pane: string | null = null;
  let wantPane: string | null = opts.pane ?? null;
  /** 오른쪽에 지금 그려진 것 — 같은 칸을 다시 고르면 다시 그리지 않는다(로그인 중인 칸을 지우지 않게). */
  let painted: string | null | undefined;
  let aiList: { reload(): Promise<void> } | null = null;

  const listHost = el('nav', { class: 'cnh-list', 'aria-label': '연결할 것' }) as HTMLElement;
  const paneHost = el('div', { class: 'cnh-pane' }) as HTMLElement;
  const sumLine = el('p', { class: 'cnh-sum', 'aria-live': 'polite' }) as HTMLElement;
  const startBtn = onb ? el('button', { class: 'btn btn-primary cnh-start', type: 'button', text: HUB_COPY.start }) as HTMLButtonElement : null;
  const root = el('div', { class: 'cnh cnh-' + opts.mode, 'data-mode': opts.mode },
    el('header', { class: 'cnh-hd' },
      el('div', { class: 'cnh-hd-t' },
        el('h1', { class: 'cnh-title', text: onb ? HUB_COPY.titleOnb : HUB_COPY.title }),
        el('p', { class: 'cnh-sub', text: onb ? HUB_COPY.subOnb : HUB_COPY.sub })),
      el('div', { class: 'cnh-hd-a' }, sumLine, startBtn)),
    el('div', { class: 'cnh-main' }, listHost, paneHost)) as HTMLElement;
  host.replaceChildren(root);
  if (onb) {
    //  이 화면이 떴다 = 처음 설정을 «보여줬다» · 사람이 다시 열었다(미룸 해제) — 종전 처음 설정과 같은 표식을 남긴다(#2171 · #2232).
    markWelcomeSeen();
    clearWelcomeDeferred();
    //  앱 안에서 열렸다 — 브라우저 탭(앱 문 모달)이 이 값을 본다. 실패해도 삼킨다.
    if ((window as unknown as { livelyDesktop?: unknown }).livelyDesktop) void api('/api/ui/me/liv-profile', { method: 'POST', body: JSON.stringify({ desktop_seen: true }) }).catch(() => { /* 비치명 */ });
    try { if (state.me && !onboardingDone()) (state.me as { welcome_pending?: boolean }).welcome_pending = true; } catch (_) { /* 비치명 */ }
  }
  listHost.replaceChildren(el('div', { class: 'v2-center' }, skeleton('연결 상태를 불러오는 중')));

  /* ── 왼쪽: 칸 ── */
  const tileNode = (t: HubTile): HTMLElement => {
    const on = tileSelected(t, pane);
    const inner = [tileIcon(t),
      el('span', { class: 'cnh-tile-main' }, el('span', { class: 'cnh-tile-nm', text: t.label }), el('span', { class: 'cnh-tile-wd', text: t.word })),
      el('span', { class: 'cnh-dot cnh-dot-' + t.tone, 'aria-hidden': 'true' })];
    const attrs = { class: 'cnh-tile' + (on ? ' cnh-on' : ''), 'data-key': t.key, 'data-tone': t.tone, title: t.label, ...(on ? { 'aria-current': 'true' } : {}) };
    //  못 읽은 묶음의 칸(pane 없음)은 누를 곳이 없다 — 글만.
    const node = !t.pane ? el('div', attrs, ...inner)
      : onb ? el('button', { ...attrs, type: 'button', onclick: () => select(t.pane) }, ...inner)
        : el('a', { ...attrs, href: '#/connect/' + encodeURIComponent(t.pane) }, ...inner);
    const extra = hubActions.map((fn) => { try { return fn(t); } catch (_) { return null; } }).filter(Boolean) as HTMLElement[];
    return extra.length ? el('div', { class: 'cnh-tile-wrap' }, node, el('div', { class: 'cnh-tile-acts' }, ...extra)) as HTMLElement : node as HTMLElement;
  };
  const group = (title: string, note: string, tiles: HubTile[], id: string): HTMLElement =>
    el('section', { class: 'cnh-group', 'data-group': id },
      el('div', { class: 'cnh-gh' }, el('b', { text: title }), el('span', { text: note })),
      el('div', { class: 'cnh-tiles' }, ...tiles.map(tileNode))) as HTMLElement;
  const paintList = (): void => {
    if (!groups) return;
    listHost.replaceChildren(
      group(HUB_COPY.gAi, HUB_COPY.gAiNote, groups.ai, 'ai'),
      group(HUB_COPY.gApps, HUB_COPY.gAppsNote, groups.apps, 'apps'),
      group(HUB_COPY.gData, HUB_COPY.gDataNote, groups.data, 'data'));
    const n = hubCounts(groups);
    sumLine.textContent = `AI 계정 ${n.ai} · 앱 ${n.apps} · 데이터 · 코드 ${n.data} 연결됨`;
    root.classList.toggle('cnh-picked', !!pane);
  };

  /* ── 오른쪽: 고른 칸의 연결 ── */
  const paintIntro = (): void => {
    const name = String((state.me as { display_name?: string } | null)?.display_name || '').trim();
    paneHost.replaceChildren(el('div', { class: 'cnh-intro' },
      onb ? el('h2', { class: 'cnh-intro-t', text: name ? `${name}님, 환영합니다` : OB_COPY.introTitle }) : null,
      onb ? el('p', { class: 'cnh-intro-b', text: OB_COPY.introBody }) : null,
      el('ol', { class: 'cnh-intro-steps' }, ...HUB_COPY.introSteps.map(([t, d], i) =>
        el('li', {}, el('span', { class: 'cnh-intro-n', 'aria-hidden': 'true', text: String(i + 1) }), el('div', {}, el('b', { text: t }), el('p', { text: d }))))),
      el('p', { class: 'cnh-intro-hint', text: HUB_COPY.pickHint }),
      //  평상시에는 «연결을 AI 에게 맡기는 문» 도 여기 둔다(#4970 [연결 도와줘] — 리브가 앱마다 준비된 것을 보고 한 걸음씩 돕는다).
      //   처음 설정에서는 두지 않는다 — 그 문은 다른 화면(대화)으로 데려가 처음 설정을 끊는다.
      onb ? null : connectStarter(),
      onb ? null : el('p', { class: 'v2-desc cnh-intro-other', text: HUB_COPY.otherApps })));
  };
  const paintAi = (): void => {
    const list = el('div', { class: 'ob-opt-cards ob-ai', id: 'cnhAiList' }, el('p', { class: 'ob-q-help', text: '이 서버에서 쓸 수 있는 AI를 보고 있어요.' })) as HTMLElement;
    //  줄 · 로그인 칸은 처음 설정 · [AI 계정 연결]과 같은 것이다(onboarding-ai.ts). 그 글자 · 색 토큰은 .ob-root 에 걸려 있다.
    paneHost.replaceChildren(el('div', { class: 'ob-root cnh-ai' },
      el('h2', { class: 'cnh-pane-t', text: OB_COPY.aiTitle }), el('p', { class: 'cnh-pane-d', text: OB_COPY.aiHelp }), list));
    aiList = mountAiList(list, {
      esc, noneText: OB_COPY.aiNone,
      alive: () => !gone && list.isConnected,
      onRows: () => { void reloadTiles(); },
      onEmpty: () => { /* 줄이 없다는 말은 목록이 스스로 한다 */ },
    });
  };
  const paintPane = (): void => {
    if (painted === pane) return;
    painted = pane; aiList = null;
    if (!pane) { paintIntro(); return; }
    if (pane === PANE_AI) { paintAi(); return; }
    paneHost.replaceChildren();
    const box = el('div', { class: 'cnh-detail' }) as HTMLElement;
    paneHost.append(box);
    void (pane === PANE_GIT || pane === PANE_DB ? renderConnectData(box, pane) : renderConnectApp(box, pane));
  };

  function select(next: string | null): void {
    if (gone) return;
    wantPane = next;
    if (!groups) return;
    pane = hubPane(next, groups);
    paintList(); paintPane();
  }

  /** 칸의 상태만 다시 읽는다(오른쪽은 건드리지 않는다 — 로그인 중인 칸 · 적던 값이 그대로 있어야 한다). */
  let reloading = false; let again = false;
  async function reloadTiles(): Promise<void> {
    if (gone) return;
    if (reloading) { again = true; return; }
    reloading = true;
    try {
      const r = await loadAll();
      if (gone) return;
      const first = !groups;
      groups = r.groups;
      if (first) pane = hubPane(wantPane, groups);
      paintList();
      if (first) paintPane();
    } finally {
      reloading = false;
      if (again) { again = false; void reloadTiles(); }
    }
  }

  //  바깥에서 연결을 마치고 돌아온 순간(다른 창 · 시스템 브라우저에서 동의) — 칸의 상태를 다시 읽는다.
  const onFocus = (): void => { void reloadTiles(); };
  window.addEventListener('focus', onFocus);

  //  처음 설정 모드 — 화면 안의 링크가 처음 설정을 끊지 않게 한다. 연결 주소는 이 화면 안에서 열고, 그 밖의 앱 안 주소는 막는다.
  const onClick = (e: MouseEvent): void => {
    if (!onb) return;
    const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!a || !root.contains(a)) return;
    const what = hubLink(a.getAttribute('href'));
    if (what.do === 'pass') return;
    e.preventDefault();
    if (what.do === 'clear') select(null);
    else if (what.do === 'open') select(what.pane);
    else toast(HUB_COPY.blocked);
  };
  root.addEventListener('click', onClick);

  /* ── 처음 설정 끝내기 ── */
  if (startBtn) startBtn.onclick = async () => {
    if (groups && hubCounts(groups).ai === 0) {
      const ok = await confirmDialog({ title: HUB_COPY.noAiTitle, lines: [...HUB_COPY.noAiLines], confirmText: HUB_COPY.start, cancelText: 'AI 계정 연결하기' });
      if (!ok) { select(PANE_AI); return; }
    }
    startBtn.disabled = true; startBtn.textContent = HUB_COPY.starting;
    try {
      //  웹에서 앱을 받는 동안 올린 파일 — 그 탭이 진행에 남겨 두었다. 못 읽으면 «올린 것 없음» 으로 간다(끝내기를 막지 않는다).
      const w: any = await api('/api/ui/me/welcome').catch(() => null);
      const up = readGateUpload(readPrior(w?.progress)?.state);
      await api('/api/ui/me/welcome', { method: 'POST', body: JSON.stringify(hubFinishBody(up)) });
      try { localStorage.setItem(OB_DONE_KEY, '1'); } catch (_) { /* 사파리 프라이빗 */ }
      try { if (state.me) { (state.me as { welcome_pending?: boolean }).welcome_pending = false; (state.me as { first_run?: boolean }).first_run = false; } } catch (_) { /* 비치명 */ }
      if (up.uploaded) startSetupWatch();   // 올린 파일이 지식이 되기까지를 화면 구석 띠가 잇는다(#5167)
      opts.onDone?.();
      location.hash = '#/';
    } catch (e: any) {
      toast(`마무리하다 막혔어요. ${(e && e.message) || '알 수 없는 오류'} — 잠시 뒤 다시 눌러 주세요.`, true);
      startBtn.disabled = false; startBtn.textContent = HUB_COPY.start;
    }
  };

  void reloadTiles();
  return {
    select,
    alive: () => !gone && root.isConnected,
    destroy(): void {
      if (gone) return; gone = true;
      window.removeEventListener('focus', onFocus);
      root.removeEventListener('click', onClick);
      void aiList;
    },
  };
}
