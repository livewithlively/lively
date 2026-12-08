// v2/connect-hub.ts — 연결 화면(#5965 · 2026-12-08 원준 «외부 앱 연결 화면을 완전히 새로»).
//
//  연결할 것 전부가 **같은 모양의 줄** 로 선다 — AI 계정 · 외부 앱 · 코드 저장소 · 데이터베이스(묶음 넷 · 코드 저장소와 데이터베이스는 지원하는 곳마다 줄 하나). 줄 하나 = 연결할 것 하나, 오른쪽 끝 = 지금 할 일
//  ([연결]) 또는 상태(✓ 연결됨). (종전엔 AI 계정은 [내 설정]과 처음 설정의 한 장면에, 데이터베이스 · 코드 저장소는 목록 맨 아래 묶음에 따로 있었다.)
//
//  **연결은 세션이 한다**(같은 날 원준 «다른 앱들 연결은 터미널 세션을 띄워서 걔가 브라우저를 조작하면서 하도록»):
//   · 줄의 [연결] → 연결 세션(리브 세션 하나 — 있으면 그 세션에 말을 넣는다)에 그 앱을 맡긴다. 화면은 «연결하는 중» 이 된다:
//     왼쪽 목록 띠 · 가운데 그 세션 · 오른쪽 AI 가 조작하는 브라우저. 사람은 로그인 · 동의처럼 넘겨받은 순간에만 손댄다.
//   · 줄의 이름 쪽을 누르면 그 줄의 상세(상태 · 직접 설정)가 띠 옆에 열린다. 주소 #/connect/<앱> 도 상세다 — 연결 스킬이 비밀 값을 받으러
//     사람을 보내는 자리라, 주소를 여는 것만으로 세션이 시작되면 안 된다.
//   · 세션 · 브라우저를 세우는 일은 셸이 준다(opts.drive). 없으면(브라우저로 연 웹 — AI 가 조작할 브라우저가 없다) [연결] 은 상세를 연다.
//  여는 것은 **새로 만들지 않았다** — 세션 화면(renderSession) · 웹 칸(panes-parts) · 앱 상세(renderConnectApp) · 코드와 데이터(renderConnectData) ·
//  AI 계정 줄(mountAiList)을 그대로 부른다. 저장 · 조회 경로는 한 벌이다.
//
//  두 모드(2026-12-07 회의 «이 화면의 모드를 온보딩 모드랑 평상시 모드 두 개») — 줄 · 묶음 · 띠 · 연결하는 중은 두 모드가 같은 것을 쓴다:
//   · onboarding — 처음 설정. 화면 전체를 쓰고 사이드바가 없다(셸이 ob-bare 로 걷는다). **두 단계** 다: ① AI 계정 → ② 외부 앱(코드 저장소 · 데이터베이스 포함).
//     한 번에 한 단계만 보인다(원준 «AI 계정 연결과 외부 앱 연결은 단계가 다른 것처럼 보여야 처음에 외부 앱을 AI 보다 먼저 누르지 않는다»).
//     머리의 단추 하나가 단계를 넘긴다 — ①은 [다음](AI 가 없으면 흐린 [건너뛰기]), ②는 [라이블리 시작하기](처음 설정을 끝낸다).
//     화면 안의 링크는 처음 설정을 떠나지 않게 다룬다(hubLink).
//   · normal — 셸 안의 [외부 앱 연결](#/connect · #/connect/<칸>). 같은 묶음이 한 장에 차례로 선다. 연결된 AI 만 줄로 보이고 나머지는 접힌다.
//  판정(무슨 줄 · 어느 단계 · 단계 단추 · [연결] 이 무엇을 하나 · 차례의 얼굴 · 끝낼 때 무엇을 보내나)은 lib/connect-hub-view.ts(순수)에 있다.
//
//  ── 지식 만들기(상민) 자리 ──
//   «외부 앱을 연결하면 딸깍으로 지식 만들기» 는 이 화면에 단추로 붙는다. 붙이는 법: registerHubAction(fn) — 앱 · 데이터 · 코드 줄마다 불려서
//   단추(또는 null)를 돌려준다(AI 계정 줄에는 붙지 않는다 — 그 줄은 mountAiList 가 그린다). 여기서는 자리만 열어 두고 아무것도 그리지 않는다.
import { api, el, hasScope, state, toast } from '../core.js';
import { confirmDialog, skeleton } from '../ui-primitives.js';
import { svcTile } from '../svc-icons.js';
import { AI_BRAND } from '../lib/ai-logos.js';
import { rowView } from '../lib/connect-routes-view.js';
import { readGateUpload, readPrior } from '../lib/app-gate-rules.js';
import {
  aiFold, connectSay, connectWay, hubApps, hubCounts, hubFinishBody, hubLink, hubPane, hubSteps, hubTiles, hubView, rowFace, runFaces, stageAction,
  PANE_AI, PANE_DB, PANE_GIT, type HubGroups, type HubStage, type HubTile, type RunFace,
} from '../lib/connect-hub-view.js';
import { loadConnectStatus } from './connect-routes.js';
import { loadMyApps, renderConnectApp, renderConnectData } from './connect.js';
import { openConnectSession, ownAiStepsHtml, wireOwnAiSteps } from './connect-own-ai.js';
import { mountAiList, visibleAiRows, type AiAccountRow } from './onboarding-ai.js';
import { clearWelcomeDeferred, markWelcomeSeen, OB_COPY, OB_DONE_KEY, onboardingDone } from './onboarding.js';
import { startSetupWatch } from './setup-watch.js';

/** 연결을 세션에 맡기는 데 필요한 것 — 셸이 준다(세션 화면 · 웹 칸은 셸의 부품이다). */
export interface HubDrive {
  /** 연결 세션에 말을 맡긴다(text 가 null 이면 «외부 앱 연결» 일감). 로그인한 AI 가 없으면 ai:false. 실패는 던진다. */
  start(text: string | null, o: { fromWelcome: boolean }): Promise<{ ai: true; sessionId: string } | { ai: false }>;
  /** 그 세션의 화면을 세운다. moved — 세션이 되살아나 id 가 바뀌었다(이 화면이 새 id 로 다시 세운다). */
  session(host: HTMLElement, sessionId: string, moved: (sessionId: string) => void): { destroy(): void } | null;
  /** 그 세션의 AI 가 조작하는 브라우저를 세운다. handoff — 브라우저가 사람에게 넘긴 동안 true. */
  browser(host: HTMLElement, sessionId: string, handoff: (on: boolean) => void): { destroy(): void } | null;
}
export interface HubOpts {
  mode: 'onboarding' | 'normal';
  /** 처음에 열 것(주소의 #/connect/<pane>). */
  pane?: string | null;
  /** 처음 설정을 끝냈다(셸이 목록을 다시 읽는다). */
  onDone?: () => void;
  /** 연결을 세션에 맡기는 길 — 없으면(브라우저로 연 웹) [연결] 은 직접 연결 상세를 연다. */
  drive?: HubDrive | null;
}

/** 맡긴 차례 — 화면을 다시 세워도(탭을 오가도) 남는다. 워크스페이스를 바꾸면 페이지가 새로 뜬다. */
const RUN: { sessionId: string | null; queue: string[] } = { sessionId: null, queue: [] };
/** 차례를 비운다(시험 · 로그아웃). */
export function resetHubRun(): void { RUN.sessionId = null; RUN.queue = []; }
/** 연결을 맡겨 둔 동안 줄 상태를 다시 읽는 간격. */
export const HUB_POLL_MS = 8000;
export interface Hub {
  /** 다른 것을 연다(주소가 바뀌었다) — 화면을 새로 짜지 않는다. null 이면 목록. */
  select(pane: string | null): void;
  alive(): boolean;
  destroy(): void;
}

/** 줄마다 붙는 단추 — 다른 기능(지식 만들기 등)이 이 화면에 자기 단추를 올리는 자리. 돌려준 노드는 그 줄 아래에 붙는다. */
export type HubAction = (tile: HubTile) => HTMLElement | null;
const hubActions: HubAction[] = [];
export function registerHubAction(fn: HubAction): () => void {
  hubActions.push(fn);
  return () => { const i = hubActions.indexOf(fn); if (i >= 0) hubActions.splice(i, 1); };
}

/** 문구 — 바꿀 말은 여기 한 곳에 모은다. 화면 글은 할 일만 짧게 적는다. */
export const HUB_COPY = {
  //  메뉴 이름과 같은 말을 쓴다(왼쪽 메뉴 · 탭 제목이 «외부 앱 연결» 이다) — 다른 이름이면 «나중에 거기서» 라는 안내가 가리키는 곳이 없다.
  title: '외부 앱 연결',
  //  묶음 이름 — 단계 표시와 묶음 머리가 같은 말을 쓴다.
  //  묶음은 넷이다 — AI 계정 · 외부 앱 · 코드 저장소 · 데이터베이스(2026-12-08 원준 «쓰던 앱이라는 표현 별로다. 외부 앱으로 하자»).
  sAi: 'AI 계정', sApps: '외부 앱', sCode: '코드 저장소', sDb: '데이터베이스',
  appsTitle: '외부 앱을 연결해 주세요',
  appsHelp: '연결한 앱의 자료를 라이블리가 모아 옵니다. 지금 안 해도 됩니다.',
  next: '다음', skip: '건너뛰기',
  help: '연결 도와줘', back: '목록으로', moreAi: '다른 AI 연결',
  doing: '연결 중', queued: '다음 차례', turn: '내 차례',
  needAi: 'AI 계정을 먼저 연결해 주세요. 앱 연결은 AI가 합니다.',
  openFail: '연결 세션을 열지 못했어요',
  start: '라이블리 시작하기', starting: '준비하고 있어요…',
  noApps: '연결할 앱이 없습니다.',
  otherApps: '목록에 없는 앱도 [연결 도와줘]에 앱 이름을 말하면 됩니다.',
  noAiTitle: 'AI 계정 없이 시작할까요?',
  noAiLines: ['AI 계정을 연결하지 않으면 올린 파일 정리와 자료 수집 뒤의 정리가 시작되지 않습니다.', '나중에 왼쪽 [외부 앱 연결]에서 언제든 연결할 수 있어요.'],
  blocked: '처음 설정을 마친 뒤에 열 수 있어요.',
} as const;

const esc = (s: unknown): string => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** 줄의 그림 — 전부 그 서비스의 로고 타일이다(앱 · 깃허브 · 깃랩 · Git · PostgreSQL · MySQL). */
function tileIcon(t: HubTile): HTMLElement {
  return svcTile(t.icon || t.label, t.label, t.tone !== 'soon' && t.tone !== 'err') as HTMLElement;
}

interface Loaded { groups: HubGroups; }
async function loadAll(): Promise<Loaded> {
  const [ai, status, mine, repos, dbs] = await Promise.all([
    api('/api/ui/me/ai-accounts').then((r: any) => visibleAiRows((Array.isArray(r?.accounts) ? r.accounts : []) as AiAccountRow[])).catch(() => null),
    loadConnectStatus().catch(() => null),
    loadMyApps(),
    api('/api/ui/repos').then((r: any) => (Array.isArray(r?.repos) ? (r.repos as any[]).map((x) => String(x?.clone_url ?? '')) : null)).catch(() => null),
    hasScope('admin')
      ? api('/api/ui/org/db-sources').then((r: any) => (Array.isArray(r?.sources) ? (r.sources as any[]).map((x) => ({ driver: String(x?.driver ?? ''), host: typeof x?.host === 'string' ? x.host : null })) : null)).catch(() => null)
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
  const drive = opts.drive || null;
  let gone = false;
  let groups: HubGroups | null = null;
  /** 처음 설정의 지금 단계 — 처음엔 늘 AI 계정이다. 평상시에는 쓰지 않는다(묶음이 한 장에 다 선다). */
  let stage: HubStage = 'ai';
  /** 지금 보이는 것 — 목록 · 상세(띠 + 그 줄의 상세) · 연결하는 중(띠 + 세션 + 브라우저). */
  let view: 'list' | 'detail' | 'run' = 'list';
  /** 지금 열린 상세(앱 키 · _git · _db). */
  let detail: string | null = null;
  /** 그 상세를 연 줄의 열쇠 — 여러 줄이 한 상세(#/connect/_git · _db)를 열 때 어느 줄이 지금 줄인지 가린다. */
  let detailRow: string | null = null;
  let wantPane: string | null = opts.pane || null;
  /** 상세 자리에 지금 그려진 것 — 같은 것을 다시 고르면 다시 그리지 않는다(적던 값이 그대로 있어야 한다). */
  let painted: string | null | undefined;
  /** AI 계정 줄 — 한 번 세우고 다시 만들지 않는다(단계를 오가거나 상태를 다시 읽어도 로그인 중인 칸이 남아야 한다). */
  let aiList: { reload(): Promise<void> } | null = null;
  /** 평상시 — 접어 둔 AI 줄을 사람이 폈다. */
  let aiOpen = false;
  let busy = false;
  /** 맡기는 중인 줄(같은 줄을 두 번 맡기지 않는다). */
  const starting = new Set<string>();
  /** 브라우저가 사람에게 넘긴 동안. */
  let handoff = false;
  /** 지금 서 있는 세션 화면 · 브라우저 — 그 세션 id 로 한 번만 세운다. */
  let stood: { sid: string; term: { destroy(): void } | null; web: { destroy(): void } | null } | null = null;
  let poll = 0;

  /* ── 뼈대 ── */
  const head = (title: string, help: string | null, big: boolean): HTMLElement =>
    el('div', { class: 'cnh-sec-h' + (big ? ' cnh-sec-h-big' : '') },
      el(big ? 'h1' : 'h2', { class: 'cnh-sec-t', tabindex: '-1', text: title }),
      help ? el('p', { class: 'cnh-sec-d', text: help }) : null) as HTMLElement;

  const aiHost = el('div', { class: 'ob-opt-cards ob-ai', id: 'cnhAiList' }, el('p', { class: 'ob-q-help', text: '이 서버에서 쓸 수 있는 AI를 보고 있어요.' })) as HTMLElement;
  const aiMore = el('button', { class: 'cnh-ai-more', type: 'button' }) as HTMLButtonElement;
  aiMore.hidden = true;
  const appRows = el('div', { class: 'cnh-rows' }) as HTMLElement;
  const codeRows = el('div', { class: 'cnh-rows' }) as HTMLElement;
  const dbRows = el('div', { class: 'cnh-rows' }) as HTMLElement;
  //  줄 · 로그인 칸은 처음 설정 · [AI 계정 연결]과 같은 것이다(onboarding-ai.ts). 그 글자 · 색 토큰은 .ob-root 에 걸려 있다.
  const secAi = el('section', { class: 'cnh-sec', 'data-sec': 'ai' },
    head(onb ? OB_COPY.aiTitle : HUB_COPY.sAi, onb ? OB_COPY.aiHelp : null, onb),
    el('div', { class: 'ob-root cnh-ai' }, aiHost), aiMore) as HTMLElement;
  //  «쓰는 AI 에서 하기» 가 펼쳐지는 자리 — 세션에 맡길 길이 없는 화면(브라우저로 연 웹)에서 [연결 도와줘] 를 눌렀는데 로그인한 AI 가 없을 때.
  const ownAi = el('div', { class: 'cnh-ownai' }) as HTMLElement;
  ownAi.hidden = true;
  //  처음 설정 2단계의 머리 — 묶음 셋(외부 앱 · 코드 저장소 · 데이터베이스) 위에 따로 선다. 묶음 머리는 두 모드가 같다
  //  (2026-12-08 원준 «왜 외부 앱이라는 카테고리가 없냐 — 우리 카테고리는 외부 앱 / 코드 저장소 / 데이터베이스 3개»).
  const stageHead = onb ? head(HUB_COPY.appsTitle, HUB_COPY.appsHelp, true) : null;
  if (stageHead) { stageHead.classList.add('cnh-stage-h'); stageHead.hidden = true; }
  const secApps = el('section', { class: 'cnh-sec', 'data-sec': 'apps' },
    head(HUB_COPY.sApps, null, false),
    onb ? null : ownAi,
    appRows,
    onb ? null : el('p', { class: 'cnh-other', text: HUB_COPY.otherApps })) as HTMLElement;
  const secCode = el('section', { class: 'cnh-sec', 'data-sec': 'code' }, head(HUB_COPY.sCode, null, false), codeRows) as HTMLElement;
  const secDb = el('section', { class: 'cnh-sec', 'data-sec': 'db' }, head(HUB_COPY.sDb, null, false), dbRows) as HTMLElement;
  const loading = el('div', { class: 'v2-center cnh-loading' }, skeleton('연결 상태를 불러오는 중')) as HTMLElement;
  const listHost = el('div', { class: 'cnh-list' }, el('div', { class: 'cnh-col' }, loading, secAi, stageHead, secApps, secCode, secDb)) as HTMLElement;
  secAi.hidden = true; secApps.hidden = true; secCode.hidden = true; secDb.hidden = true;
  const detailHost = el('div', { class: 'cnh-detail-wrap' }) as HTMLElement;
  const termHost = el('div', { class: 'cnh-term' }) as HTMLElement;
  const webHost = el('div', { class: 'cnh-web' }) as HTMLElement;
  const runHost = el('div', { class: 'cnh-run' }, termHost, webHost) as HTMLElement;
  const sideHost = el('div', { class: 'cnh-side' }, detailHost, runHost) as HTMLElement;
  sideHost.hidden = true; detailHost.hidden = true; runHost.hidden = true;
  const body = el('div', { class: 'cnh-body' }, listHost, sideHost) as HTMLElement;

  const stepsHost = onb ? el('ol', { class: 'cnh-steps', 'aria-label': '처음 설정 단계' }) as HTMLElement : null;
  const actBtn = onb ? el('button', { class: 'btn cnh-act', type: 'button' }) as HTMLButtonElement : null;
  if (actBtn) actBtn.hidden = true;
  const helpBtn = !onb ? el('button', { class: 'btn btn-ghost btn-sm cnh-help', type: 'button', text: HUB_COPY.help }) as HTMLButtonElement : null;
  const backBtn = !onb ? el('button', { class: 'btn btn-ghost btn-sm cnh-backtop', type: 'button', text: HUB_COPY.back }) as HTMLButtonElement : null;
  if (backBtn) backBtn.hidden = true;
  const root = el('div', { class: 'cnh cnh-' + opts.mode, 'data-mode': opts.mode, 'data-view': 'list' },
    el('header', { class: 'cnh-top' },
      onb ? stepsHost : el('h1', { class: 'cnh-title', text: HUB_COPY.title }),
      el('div', { class: 'cnh-top-a' }, helpBtn, backBtn, actBtn)),
    body) as HTMLElement;
  host.replaceChildren(root);
  if (onb) {
    //  이 화면이 떴다 = 처음 설정을 «보여줬다» · 사람이 다시 열었다(미룸 해제) — 종전 처음 설정과 같은 표식을 남긴다(#2171 · #2232).
    markWelcomeSeen();
    clearWelcomeDeferred();
    //  앱 안에서 열렸다 — 브라우저 탭(앱 문 모달)이 이 값을 본다. 실패해도 삼킨다.
    if ((window as unknown as { livelyDesktop?: unknown }).livelyDesktop) void api('/api/ui/me/liv-profile', { method: 'POST', body: JSON.stringify({ desktop_seen: true }) }).catch(() => { /* 비치명 */ });
    try { if (state.me && !onboardingDone()) (state.me as { welcome_pending?: boolean }).welcome_pending = true; } catch (_) { /* 비치명 */ }
  }

  const counts = (): { ai: number; apps: number; data: number } => (groups ? hubCounts(groups) : { ai: 0, apps: 0, data: 0 });

  /* ── 머리: 단계 표시 · 단계 단추(처음 설정) · [연결 도와줘] · [목록으로](평상시) ── */
  const paintTop = (): void => {
    if (helpBtn) helpBtn.hidden = !groups || view !== 'list';
    if (backBtn) backBtn.hidden = view === 'list';
    if (!stepsHost || !actBtn) return;
    const n = counts();
    stepsHost.replaceChildren(...hubSteps(stage, n).map((s, i) =>
      el('li', { class: 'cnh-step' + (s.current ? ' cnh-step-on' : '') + (s.done ? ' cnh-step-done' : '') },
        el('button', { type: 'button', class: 'cnh-step-b', 'data-stage': s.stage, 'aria-current': s.current ? 'step' : null, onclick: () => go(s.stage) },
          el('span', { class: 'cnh-step-n', 'aria-hidden': 'true', text: s.done ? '✓' : String(i + 1) }),
          el('span', { class: 'cnh-step-t', text: s.stage === 'ai' ? HUB_COPY.sAi : HUB_COPY.sApps })))));
    if (busy) return;   // 끝내는 중 — 단추 글(준비하고 있어요…)을 덮지 않는다
    const a = stageAction(stage, n.ai);
    actBtn.hidden = !groups;
    actBtn.className = 'btn cnh-act ' + (a.primary ? 'btn-primary' : 'btn-ghost');
    actBtn.dataset.kind = a.kind;
    actBtn.textContent = a.kind === 'finish' ? HUB_COPY.start : a.kind === 'next' ? HUB_COPY.next : HUB_COPY.skip;
  };

  /* ── 줄 ── */
  //  줄 하나 = 누를 곳 둘: 이름 쪽(그 줄의 상세) · 오른쪽 끝(지금 할 일 — [연결] 은 세션에 맡긴다). 평상시의 이름 쪽은 주소를 가진 링크다.
  const rowNode = (t: HubTile, run: RunFace | undefined, cur: boolean): HTMLElement => {
    const f = rowFace(t);
    const inner = [tileIcon(t),
      el('span', { class: 'cnh-row-txt' }, el('span', { class: 'cnh-row-nm', text: t.label }), f.sub ? el('span', { class: 'cnh-row-sub', text: f.sub }) : null)];
    //  못 읽은 묶음의 줄(pane 없음)은 누를 곳이 없다 — 글만.
    const main = !t.pane ? el('div', { class: 'cnh-row-main' }, ...inner)
      : onb ? el('button', { class: 'cnh-row-main', type: 'button', onclick: () => { detailRow = t.key; select(t.pane); paintRows(); } }, ...inner)
        : el('a', { class: 'cnh-row-main', href: '#/connect/' + encodeURIComponent(t.pane), onclick: () => { detailRow = t.key; if (view === 'detail' && detail === t.pane) paintRows(); } }, ...inner);
    let act: HTMLElement | null = null;
    if (run) {
      act = el('button', { class: 'cnh-row-run', type: 'button', 'data-run': run, onclick: () => showRun() },
        run === 'doing' ? el('span', { class: 'cnh-spin', 'aria-hidden': 'true' }) : null,
        el('span', { text: run === 'doing' ? HUB_COPY.doing : run === 'turn' ? HUB_COPY.turn : HUB_COPY.queued })) as HTMLElement;
    } else if (f.kind === 'go' || f.kind === 'warn') {
      const b = el('button', { class: f.kind === 'go' ? 'btn btn-sm cnh-row-go' : 'cnh-row-go cnh-row-warn', type: 'button', 'data-act': f.kind, text: f.act, onclick: () => { void begin(t); } }) as HTMLButtonElement;
      b.disabled = starting.has(t.key);
      act = b;
    } else if (f.kind === 'ok') {
      act = el('span', { class: 'cnh-row-act cnh-row-ok' }, el('span', { 'aria-hidden': 'true', text: '✓ ' }), f.act) as HTMLElement;
    }
    const extra = hubActions.map((fn) => { try { return fn(t); } catch (_) { return null; } }).filter(Boolean) as HTMLElement[];
    return el('div', { class: 'cnh-row', 'data-key': t.key, 'data-tone': t.tone, 'aria-current': cur ? 'true' : null, title: t.label },
      main, act, extra.length ? el('div', { class: 'cnh-row-acts' }, ...extra) : null) as HTMLElement;
  };
  const paintRows = (): void => {
    if (!groups) return;
    const r = runFaces(RUN.queue, groups.apps, handoff);
    RUN.queue = r.queue;
    //  지금 줄 — 상세면 그 상세를 연 줄(코드 저장소 · 데이터베이스는 여러 줄이 한 상세를 연다: 누른 줄, 모르면 그 묶음의 첫 줄), 연결하는 중이면 맨 앞 차례.
    const all = [...groups.apps, ...groups.code, ...groups.db];
    const curKey = view === 'run' ? (RUN.queue[0] ?? null)
      : view === 'detail' ? ((all.find((t) => t.key === detailRow && t.pane === detail) ?? all.find((t) => !!t.pane && t.pane === detail))?.key ?? null)
        : null;
    const cur = (t: HubTile): boolean => t.key === curKey;
    appRows.replaceChildren(...(groups.apps.length ? groups.apps.map((t) => rowNode(t, r.faces[t.key], cur(t))) : [el('p', { class: 'cnh-empty', text: HUB_COPY.noApps })]));
    codeRows.replaceChildren(...groups.code.map((t) => rowNode(t, undefined, cur(t))));
    dbRows.replaceChildren(...groups.db.map((t) => rowNode(t, undefined, cur(t))));
  };

  /* ── AI 계정 묶음 ── */
  const ensureAi = (): void => {
    if (aiList || gone) return;
    aiList = mountAiList(aiHost, {
      esc, noneText: OB_COPY.aiNone,
      alive: () => !gone && aiHost.isConnected,
      onRows: () => { void reloadTiles(); },
      onEmpty: () => { /* 줄이 없다는 말은 목록이 스스로 한다 */ },
    });
  };
  //  평상시 — 연결된 AI 만 줄로 보이고 나머지는 한 줄 뒤에 접는다. 줄(mountAiList 의 것)은 그대로 두고 보이기만 가린다.
  const paintAi = (): void => {
    if (onb || !groups) return;
    const f = aiFold(groups.ai);
    const fold = f.fold && !aiOpen;
    secAi.classList.toggle('cnh-ai-fold', fold);
    aiMore.hidden = !fold;
    if (fold) aiMore.replaceChildren(el('b', { text: HUB_COPY.moreAi }), el('span', { text: ' · ' + f.rest.join(', ') }));
  };
  aiMore.onclick = () => { aiOpen = true; paintAi(); };

  /* ── 상세 ── */
  const paintDetail = (): void => {
    const want = view === 'detail' ? detail : null;
    if (painted === want) return;
    painted = want;
    detailHost.replaceChildren();
    if (!want) return;
    const box = el('div', { class: 'cnh-detail' }) as HTMLElement;
    detailHost.append(box);
    void (want === PANE_GIT || want === PANE_DB ? renderConnectData(box, want) : renderConnectApp(box, want));
  };

  /* ── 연결하는 중 ── */
  const dropRun = (): void => {
    if (!stood) return;
    try { stood.term?.destroy(); } catch (_) { /* 비치명 */ }
    try { stood.web?.destroy(); } catch (_) { /* 비치명 */ }
    stood = null; handoff = false;
    termHost.replaceChildren(); webHost.replaceChildren();
  };
  const ensureRun = (): void => {
    const sid = RUN.sessionId;
    if (!sid || !drive) return;
    if (stood && stood.sid === sid) return;
    dropRun();
    let term: { destroy(): void } | null = null; let web: { destroy(): void } | null = null;
    //  세션이 되살아나 id 가 바뀌면 새 id 로 다시 세운다(세션 화면이 스스로 주소를 바꾸게 두지 않는다 — 처음 설정이 끊긴다).
    try { term = drive.session(termHost, sid, (nid) => { if (gone || !nid || RUN.sessionId !== sid) return; RUN.sessionId = nid; if (view === 'run') { dropRun(); ensureRun(); } }); }
    catch (e) { console.warn('[connect-hub] 세션 화면을 세우지 못했다', e); }
    if (!term) {
      //  세션 화면을 이 안에 못 세웠다 — 세션은 이미 일하고 있다. 평상시에는 종전 길(그 세션 화면)로 보내고, 처음 설정은 떠나지 않고 목록에서 알린다.
      view = 'list'; detail = null;
      if (onb) { toast(HUB_COPY.openFail, true); queueMicrotask(() => { if (!gone) paint(); }); }
      else location.hash = '#/s/' + encodeURIComponent(sid);
      return;
    }
    try { web = drive.browser(webHost, sid, (on) => { if (gone || handoff === !!on) return; handoff = !!on; paintRows(); }); }
    catch (e) { console.warn('[connect-hub] 브라우저를 세우지 못했다', e); }
    webHost.hidden = !web;
    stood = { sid, term, web };
  };
  //  맡겨 둔 동안에는 묻지 않아도 줄 상태를 다시 읽는다(세션이 연결을 끝내면 줄이 «연결됨» 으로 바뀌고 다음 차례가 올라온다).
  const syncPoll = (): void => {
    const want = !gone && RUN.queue.length > 0;
    if (want && !poll) poll = window.setInterval(() => { void reloadTiles(); }, HUB_POLL_MS);
    else if (!want && poll) { window.clearInterval(poll); poll = 0; }
  };

  /** 지금 상태대로 보인다 — 묶음 · AI 목록 · 세션 · 브라우저는 다시 만들지 않고 보이고 숨기기만 한다. */
  const paint = (): void => {
    if (!groups) return;
    const side = view !== 'list';
    loading.hidden = true;
    root.dataset.stage = stage; root.dataset.view = view;
    //  띠(상세 · 연결하는 중)에는 앱 · 데이터 묶음만 선다. 처음 설정의 띠는 늘 둘째 단계다.
    secAi.hidden = side || (onb && stage !== 'ai');
    if (stageHead) stageHead.hidden = side || stage !== 'apps';   // 띠(상세 · 연결하는 중)에서는 묶음 머리만 남긴다
    secApps.hidden = onb && stage !== 'apps';
    secCode.hidden = onb && stage !== 'apps';
    secDb.hidden = (onb && stage !== 'apps') || !groups.db.length;
    sideHost.hidden = !side; detailHost.hidden = view !== 'detail'; runHost.hidden = view !== 'run';
    if (!secAi.hidden) ensureAi();
    //  세션 화면 · 브라우저는 연결하는 중에만 서 있다(브라우저 층은 자리가 보일 때만 그 위에 겹친다).
    if (view === 'run') ensureRun(); else dropRun();
    paintTop(); paintAi(); paintRows(); paintDetail(); syncPoll();
  };

  /** 단계를 옮긴다(처음 설정) — 상세 · 연결하는 중을 닫고 그 단계의 목록을 맨 위부터 보인다. */
  function go(next: HubStage): void {
    if (gone || !groups) return;
    const moved = next !== stage || view !== 'list';
    stage = next; view = 'list'; detail = null; wantPane = null;
    paint();
    if (!moved) return;
    listHost.scrollTop = 0;
    const t = (next === 'ai' ? secAi : (stageHead ?? secApps)).querySelector<HTMLElement>('.cnh-sec-t');
    try { t?.focus({ preventScroll: true }); } catch (_) { /* 비치명 */ }
  }

  function select(next: string | null): void {
    if (gone) return;
    const same = (next || null) === wantPane;
    wantPane = next || null;
    if (!groups) return;
    //  셸이 같은 주소(#/connect)를 다시 그렸다 — 연결하는 중을 걷지 않는다(목록으로 가는 길은 [목록으로] · 단계 표시다).
    if (same && !next && view === 'run') return;
    const v = hubView(hubPane(next, groups), stage);
    stage = v.stage; detail = v.detail; view = detail ? 'detail' : 'list';
    paint();
    //  평상시의 AI 계정 주소(#/connect/_ai) — 같은 장의 그 묶음으로 데려간다(접어 둔 줄도 편다).
    if (!onb && !detail && next === PANE_AI) { aiOpen = true; paintAi(); try { secAi.scrollIntoView({ block: 'start' }); } catch (_) { /* 비치명 */ } }
  }

  /** 목록으로 — 세션은 계속 돈다(줄은 «연결 중» 으로 남는다). */
  function back(): void {
    if (gone || !groups) return;
    wantPane = null; view = 'list'; detail = null;
    paint();
    if (!onb && /^#\/connect\/.+/.test(location.hash)) location.hash = '#/connect';
  }

  function showRun(): void {
    if (gone || !groups || !RUN.sessionId) return;
    if (onb) stage = 'apps';
    view = 'run'; detail = null; wantPane = null;
    paint();
  }

  /** 연결된 AI 가 없다 — 세션을 열지 않고 AI 계정부터 연결하게 한다. */
  const needAi = (): void => {
    toast(HUB_COPY.needAi);
    if (onb) { go('ai'); return; }
    aiOpen = true; wantPane = null; view = 'list'; detail = null;
    paint();
    try { secAi.scrollIntoView({ block: 'start' }); } catch (_) { /* 비치명 */ }
  };

  /** 줄의 [연결] · 머리의 [연결 도와줘](t 없음) — 세션에 맡기거나, 맡길 수 없는 줄이면 그 줄의 상세를 연다. */
  async function begin(t: HubTile | null): Promise<void> {
    if (gone || !groups) return;
    const key = t ? t.key : '_help';
    if (starting.has(key)) return;
    const way = connectWay(t || { kind: 'app' }, { aiOn: counts().ai, canDrive: !!drive });
    if (way === 'detail') {
      if (!t || !t.pane) return;
      detailRow = t.key;
      if (onb) select(t.pane); else { location.hash = '#/connect/' + encodeURIComponent(t.pane); select(t.pane); }
      paintRows();
      return;
    }
    if (way === 'need-ai') { needAi(); return; }
    starting.add(key);
    if (helpBtn && !t) helpBtn.disabled = true;
    paintRows();
    try {
      const r = await drive!.start(t ? connectSay(t.label) : null, { fromWelcome: onb });
      if (gone) return;
      if (!r.ai) { needAi(); return; }
      RUN.sessionId = r.sessionId;
      if (t && !RUN.queue.includes(t.key)) RUN.queue.push(t.key);
      showRun();
    } catch (e: any) {
      if (!gone) toast(`${HUB_COPY.openFail} — ${(e && e.message) || '알 수 없는 오류'}`, true);
    } finally {
      starting.delete(key);
      if (helpBtn && !t) helpBtn.disabled = false;
      if (!gone) paintRows();
    }
  }
  //  평상시 머리의 [연결 도와줘](#4970) — 앱을 정하지 않고 AI 에게 맡긴다. 맡길 길이 있으면 이 화면이 연결하는 중이 되고,
  //   없으면(브라우저로 연 웹) 종전대로 그 세션 화면으로 간다 — 로그인한 AI 도 없으면 «쓰는 AI 에서 하기» 를 펼친다.
  const helpElsewhere = async (): Promise<void> => {
    if (!helpBtn || helpBtn.disabled) return;
    helpBtn.disabled = true;
    try {
      const r = await openConnectSession();
      if (gone) return;
      if (r.ai) { location.hash = r.href; return; }
      ownAi.innerHTML = ownAiStepsHtml();
      wireOwnAiSteps(ownAi);
      ownAi.hidden = false;
      try { ownAi.scrollIntoView({ block: 'nearest' }); } catch (_) { /* 비치명 */ }
    } catch (e: any) {
      if (!gone) toast(`${HUB_COPY.openFail} — ${(e && e.message) || '알 수 없는 오류'}`, true);
    } finally { helpBtn.disabled = false; }
  };
  if (helpBtn) helpBtn.onclick = () => { void (drive ? begin(null) : helpElsewhere()); };
  if (backBtn) backBtn.onclick = () => back();

  /** 줄의 상태만 다시 읽는다(AI 목록 · 열린 상세 · 서 있는 세션은 건드리지 않는다 — 로그인 중인 칸 · 적던 값 · 대화가 그대로 있어야 한다). */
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
      if (first) {
        const v = hubView(hubPane(wantPane, groups), stage);
        stage = v.stage; detail = v.detail; view = detail ? 'detail' : 'list';
        paint();
        if (!onb && !detail && wantPane === PANE_AI) { aiOpen = true; paintAi(); try { secAi.scrollIntoView({ block: 'start' }); } catch (_) { /* 비치명 */ } }
      } else { paintTop(); paintAi(); paintRows(); syncPoll(); }
    } finally {
      reloading = false;
      if (again) { again = false; void reloadTiles(); }
    }
  }

  //  바깥에서 연결을 마치고 돌아온 순간(다른 창 · 시스템 브라우저에서 동의) — 줄의 상태를 다시 읽는다.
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
    if (what.do === 'clear') back();
    else if (what.do === 'open') select(what.pane);
    else toast(HUB_COPY.blocked);
  };
  root.addEventListener('click', onClick);

  /* ── 처음 설정 끝내기 ── */
  const finish = async (): Promise<void> => {
    if (busy || !actBtn) return;
    if (groups && hubCounts(groups).ai === 0) {
      const ok = await confirmDialog({ title: HUB_COPY.noAiTitle, lines: [...HUB_COPY.noAiLines], confirmText: HUB_COPY.start, cancelText: 'AI 계정 연결하기' });
      if (!ok) { go('ai'); return; }
    }
    busy = true; actBtn.disabled = true; actBtn.textContent = HUB_COPY.starting;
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
      busy = false; actBtn.disabled = false; paintTop();
    }
  };
  if (actBtn) actBtn.onclick = () => {
    if (!groups) return;
    if (stageAction(stage, counts().ai).kind === 'finish') void finish();
    else go('apps');
  };

  void reloadTiles();
  return {
    select,
    alive: () => !gone && root.isConnected,
    destroy(): void {
      if (gone) return; gone = true;
      window.removeEventListener('focus', onFocus);
      root.removeEventListener('click', onClick);
      if (poll) { window.clearInterval(poll); poll = 0; }
      dropRun();
      void aiList;
    },
  };
}
