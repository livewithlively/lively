// v2/connect-hub.ts — 가져오기(#6065 · 2026-12-10 원준 «외부 앱 연결을 격상 · 이름도 바꾸고 · 온보딩 퍼널은 그 페이지와 같게»).
//
//  한 페이지다. 처음 온 사람도 평소의 사람도 **같은 화면**을 본다 — 처음 온 사람에게는 맨 위에 띠 하나(처음 설정)가 더 설 뿐이다.
//   · AI 칸 — 쓰는 AI 계정으로 로그인(앱 가져오기와 지식 정리를 이 AI 가 한다). 연결된 AI 가 없으면 «먼저» 표시.
//   · 파일 칸 — 끌어 놓기 · 파일 고르기 · 폴더 고르기(한 번). 데스크톱 앱이면 «자동으로 가져올 폴더»(정해 둔 폴더의 새 파일 · 고친 파일을 앱이 켜져 있는 동안 저절로).
//   · 쓰던 앱 — 칸마다 체크. 여러 개를 골라 아래 띠의 [N개 한 번에 가져오기]. 코드 저장소 · 데이터베이스도 같은 칸 모양.
//  ★ 목록은 접히지 않는다(2026-12-10 원준 «뭐 하나 누르면 외부앱 목록이 싹 다 사이드바로 넘어가는데 … 완전 맘에 안 든다»):
//   · 가져오는 중 — 페이지 **위에 덮는 창**(왼쪽 지금 할 일 · 차례, 오른쪽 AI 가 조작하는 브라우저). [작게 보기] 면 페이지 맨 위 한 줄로 접힌다.
//     세션 화면(대화)은 숨겨 두고 [문제가 있어요] 를 누를 때만 왼쪽에 연다(회의 «터미널은 숨기고 진행만 · 문제가 있으면 AI 와 대화»).
//   · 상세(연결된 앱 · 코드 저장소 · 데이터베이스 등록) — 오른쪽에서 **열리는 칸**. 목록은 그대로 뒤에 있다.
//  상태는 칸마다 산다 — 연결 전(체크칸) · AI 가 하는 중 · 내 차례 · 연결됨 · 손볼 것. 처음 설정 띠의 체크 셋도 이 상태에서 센다(따로 진행 값을 들지 않는다).
//
//  연결은 세션이 한다(2026-12-08): 고른 칸을 **하나씩** 같은 연결 세션에 맡긴다(차례 · 자료 정리 승인이 앞선다 — 판정은 lib/connect-hub-view.ts).
//   세션 · 브라우저를 세우는 일은 셸이 준다(opts.drive). 없으면(브라우저로 연 웹) 고른 칸은 [앱에서 가져오기] 로 데스크톱 앱에 넘긴다 —
//   lively://open?ws=<워크스페이스>&take=<앱,앱> 이 앱을 열고 #/connect?take=… 로 와서 곧바로 시작한다(opts.take).
//  여는 것은 새로 만들지 않았다 — 세션 화면 · 웹 칸(drive) · 앱 상세(renderConnectApp) · 코드와 데이터(renderConnectData) · AI 줄(mountAiList)을 그대로 부른다.
//
//  ── 지식 만들기(상민) 자리 ──
//   registerHubAction(fn) — 앱 · 데이터 · 코드 칸마다 불려서 단추(또는 null)를 돌려준다. 돌려준 노드는 그 칸 아래에 붙는다.
import { api, closeOverlay, el, hasScope, openOverlay, state, toast } from '../core.js';
import { confirmDialog, skeleton } from '../ui-primitives.js';
import { svcTile } from '../svc-icons.js';
import { AI_BRAND, AI_LOGO } from '../lib/ai-logos.js';
import { HEADLESS_INLINE } from '../lib/ai-login-inline.js';
import { rowView } from '../lib/connect-routes-view.js';
import { laterUpload, readGateUpload, readPrior } from '../lib/app-gate-rules.js';
import {
  appLinked, connectWay, dataKindOf, detailHandsOff, DATA_GROUP_LABEL, hubApps, hubCounts, hubFinishBody, hubPane, hubTiles, pickable, planFaces, planItemDone, planSay,
  runBoard, runHead, runNotice, runPlan, seatAtFinish, seatFor, SEAT_SUB, takeKeys, takeToken, tileFace, welcomeFace,
  PANE_AI, PANE_DB, PANE_GIT, type HubGroups, type HubTile, type PlanItem, type RunFace, type StepState,
} from '../lib/connect-hub-view.js';
import { loadConnectStatus } from './connect-routes.js';
import { loadMyApps, renderConnectApp, renderConnectData } from './connect.js';
import { desktopDownloader, openConnectSession, ownAiStepsHtml, wireOwnAiSteps } from './connect-own-ai.js';
import { mountAiList, visibleAiRows, type AiAccountRow } from './onboarding-ai.js';
import { clearWelcomeDeferred, markWelcomeSeen, OB_COPY, OB_DONE_KEY, onboardingDone } from './onboarding.js';
import { startSetupWatch } from './setup-watch.js';
import { hubUploadAdd, hubUploadLine, hubUploadLoad, hubUploadNow, hubUploadOnChange } from './hub-upload.js';
import { upDirSupported, upDropZone, upFromInput, type UpItem } from '../projects/files-upload.js';
import { autoFolders, type AutoFolder } from './auto-folders.js';
import { GUIDE_FILM, openWelcomeFilm } from './welcome-film.js';
import { bgUploadLeaveOnce } from './bg-upload.js';

/** 연결을 세션에 맡기는 데 필요한 것 — 셸이 준다(세션 화면 · 웹 칸은 셸의 부품이다). */
export interface HubDrive {
  /** 연결 세션에 말을 맡긴다(text 가 null 이면 «가져오기» 일감). 로그인한 AI 가 없으면 ai:false. 실패는 던진다. */
  start(text: string | null, o: { fromWelcome: boolean }): Promise<{ ai: true; sessionId: string } | { ai: false }>;
  /** 그 세션의 화면을 세운다. moved — 세션이 되살아나 id 가 바뀌었다(이 화면이 새 id 로 다시 세운다). */
  session(host: HTMLElement, sessionId: string, moved: (sessionId: string) => void): { destroy(): void } | null;
  /** 그 세션의 AI 가 조작하는 브라우저를 세운다. handoff — 브라우저가 사람에게 넘긴 동안 true. */
  browser(host: HTMLElement, sessionId: string, handoff: (on: boolean) => void): { destroy(): void } | null;
  /** 그 세션이 아직 있나 — 모르면 null. 화면을 새로 세울 때 사라진 세션의 차례를 걷는 데 쓴다. */
  exists?(sessionId: string): boolean | null;
}
export interface HubOpts {
  /** onboarding — 처음 설정 주소(#/welcome)로 왔다. 화면은 같다(띠가 반드시 선다 · 처음 설정을 «보여줬다» 표식을 남긴다). */
  mode: 'onboarding' | 'normal';
  /** 처음에 열 상세(주소의 #/connect/<pane>). */
  pane?: string | null;
  /** 웹에서 고르고 [앱에서 가져오기] 로 넘어온 칸(#/connect?take=slack,notion) — 첫 읽기 뒤 곧바로 가져오기를 시작한다. */
  take?: readonly string[] | null;
  /** 처음 설정을 끝냈다(셸이 목록을 다시 읽는다). */
  onDone?: () => void;
  /** 연결을 세션에 맡기는 길 — 없으면(브라우저로 연 웹) 고른 칸은 데스크톱 앱으로 넘긴다. */
  drive?: HubDrive | null;
}

/**
 * 맡긴 차례 — 화면을 다시 세워도(탭을 오가도) 남는다(페이지 메모리에만).
 *  plan — 차례 칸  done — 끝난 칸  skipped — 건너뛴 칸  sent — 마지막으로 말을 넣은 칸  note — 칸이 넘어갈 때의 한 줄.
 *  ★ 다 끝난 차례 · 사라진 세션의 차례는 새 화면에 가져가지 않는다.
 */
const RUN: { sessionId: string | null; plan: PlanItem[]; done: Set<string>; skipped: Set<string>; sent: string | null; note: string } =
  { sessionId: null, plan: [], done: new Set(), skipped: new Set(), sent: null, note: '' };
const resetPlan = (): void => { RUN.plan = []; RUN.done.clear(); RUN.skipped.clear(); RUN.sent = null; RUN.note = ''; };
/** 차례를 비운다(시험 · 로그아웃 · 처음 설정을 끝냄). */
export function resetHubRun(): void { RUN.sessionId = null; resetPlan(); }
const planOver = (): boolean => RUN.plan.length > 0 && RUN.plan.every((i) => RUN.done.has(i.key) || RUN.skipped.has(i.key));
const planLive = (): boolean => RUN.plan.length > 0 && !planOver();
/** 가져오는 동안 칸 상태를 다시 읽는 간격. */
export const HUB_POLL_MS = 8000;
export interface Hub {
  /** 다른 것을 연다(주소가 바뀌었다) — 화면을 새로 짜지 않는다. null 이면 상세를 닫는다. */
  select(pane: string | null): void;
  alive(): boolean;
  destroy(): void;
}

/** 칸마다 붙는 단추 — 다른 기능(지식 만들기 등)이 이 화면에 자기 단추를 올리는 자리. */
export type HubAction = (tile: HubTile) => HTMLElement | null;
const hubActions: HubAction[] = [];
export function registerHubAction(fn: HubAction): () => void {
  hubActions.push(fn);
  return () => { const i = hubActions.indexOf(fn); if (i >= 0) hubActions.splice(i, 1); };
}

/** 문구 — 바꿀 말은 여기 한 곳에 모은다. 화면 글은 할 일만 짧게. 겹화살괄호를 쓰지 않는다. */
export const HUB_COPY = {
  //  메뉴 이름과 같은 말(왼쪽 메뉴 · 탭 제목이 가져오기다).
  title: '가져오기',
  lede: '쓰던 AI 계정, 내 파일, 쓰던 앱을 라이블리로 가져옵니다.',
  advanced: '수집 · 지식 설정',
  //  AI 칸
  sAi: 'AI', aiFirst: '먼저', aiNeedR: '하나만 있으면 됩니다', aiOkR: '라이블리가 이 AI로 일합니다',
  aiPd: '쓰고 있는 AI 계정으로 로그인합니다. 앱 가져오기와 지식 정리를 이 AI가 합니다.',
  //  처음 설정 — AI 칸만 밝히는 안내(2026-12-11 원준 «첫 온보딩 때는 AI 부분에만 스포트라이트 · 튜토리얼처럼 · AI 먼저 연결»)
  spotT: 'AI 계정부터 연결하세요', spotLater: '나중에',
  //  파일 칸
  sFiles: '파일', filesPd: '내 컴퓨터의 파일과 폴더를 AI가 읽게 합니다.',
  filesDrop: '파일을 여기로 끌어다 놓으세요', filesDropS: '문서 · 시트 · PDF · 슬라이드. 폴더를 고르면 안의 파일까지 다 가져와요.',
  filesPick: '파일 고르기', dirPick: '폴더 고르기', filesNone: '올릴 파일을 찾지 못했습니다.',
  //  자동으로 가져올 폴더(데스크톱 앱만) — 2026-12-10 원준 «내 컴퓨터의 특정 경로를 정해놓고 지속적으로 가져온다는 느낌 · 사용자는 일반인».
  autoName: '자동으로 가져올 폴더',
  autoOn: '파일을 넣거나 고치면 자동으로 가져와요',
  autoStop: '그만 가져오기',
  autoWebHint: '자동으로 가져올 폴더는 Lively 앱에서 정할 수 있어요.',
  fqTitle: '이 폴더를 어떻게 가져올까요?',
  fqAuto: '자동으로 가져오기', fqAutoD: '지금 있는 파일을 가져오고, 앞으로 이 폴더에 넣거나 고친 파일도 자동으로 가져와요.', fqRec: '추천',
  fqOnce: '지금 있는 것만 한 번', fqOnceD: '지금 있는 파일만 가져와요. 나중에 바뀐 건 가져오지 않아요.',
  fqNote: 'Lively 앱이 켜져 있을 때 가져와요. 언제든 멈출 수 있어요.',
  fqGo: '가져오기', cancel: '취소',
  //  쓰던 앱
  sApps: '쓰던 앱', appsHint: '여러 개 골라 한 번에', sCode: '코드 저장소', sDb: '데이터베이스',
  noApps: '가져올 앱이 없습니다.',
  otherApps: '목록에 없는 앱은 AI에게 이름을 말하면 됩니다.', askAi: 'AI에게 부탁하기',
  //  칸의 얼굴
  doing: 'AI가 가져오는 중', queued: '차례 기다리는 중', turn: '로그인해 주세요',
  //  아래 띠
  selOff: '선택 해제', selGo: '개 한 번에 가져오기', selReserve: '개 가져오기 예약', selApp: '앱에서 가져오기',
  selSub: '로그인만 차례로 해 주시면 나머지는 AI가 합니다',
  selSubReserve: 'AI 연결이 끝나면 바로 이어서 가져옵니다',
  selSubWeb: 'Lively 앱이 열리면서 바로 시작해요',
  webNote: '앱 가져오기는 Lively 앱에서 AI가 대신합니다.', webNoteS: '여기서 고르면 앱이 열리면서 바로 시작해요.',
  noApp: 'Lively 앱이 열리지 않았나요?', getApp: '앱 받기',
  //  [다음] 창 — 짧게, 할 일만.
  mTitle: '차례로 가져와요', mGo: '시작하기', mSeatOnly: '자료 정리 승인이 남았어요',
  mSeat: '에 한 번 더 로그인해 주세요', mSeatD: '워크스페이스 관리에 필요해요.',
  mDrive: 'AI가 페이지를 열고 직접 화면을 조작해요', mDriveD: '시작하면 브라우저 창이 열려요.',
  mSign: '로그인은 직접 해 주셔야 해요', mSignD: '브라우저 위쪽에 요청이 뜨면 거기서 로그인해 주세요.',
  //  가져오는 중(덮는 창)
  planLabel: '이번에 가져오는 것', allDone: '모두 가져왔어요', allOver: '모두 끝났어요', seatChip: '자료 정리',
  nowAi: ' 가져오는 중', nowAiS: 'AI가 하고 있어요. 로그인이 필요하면 알려 드릴게요.',
  nowMe: '에 로그인해 주세요', nowMeS: '오른쪽 브라우저에서 직접 로그인해 주세요. 나머지는 AI가 합니다.',
  nowHelp: 'AI와 대화', nowHelpS: '막힌 곳을 말해 주세요. AI가 이어서 합니다.',
  trouble: '문제가 있어요', showPlan: '차례 보기', mini: '작게 보기', open: '열기', close: '닫기', skip: '건너뛰기',
  qbar: '가져오는 중', qNext: '다음',
  needAi: 'AI 계정을 먼저 연결해 주세요. 앱 가져오기는 AI가 합니다.',
  openFail: '가져오기를 시작하지 못했어요',
  //  처음 설정 띠
  wNew: '처음 오셨군요', wNewS: '위에서부터 차례로 하면 됩니다. 나중에 다시 와도 이 화면 그대로예요.',
  wTeam: '팀에 오신 걸 환영해요', wTeamS: '팀이 이어 둔 앱은 바로 씁니다. 쓰는 AI만 연결하면 됩니다.',
  wAi: 'AI가 준비됐어요', wAiS: '파일과 쓰던 앱을 가져오면 그 자료까지 AI가 압니다. 지금 안 해도 돼요.',
  wAll: '준비가 끝났어요', wAllS: '언제든 왼쪽 가져오기로 다시 오면 이 화면 그대로예요.',
  wChecks: ['AI 연결', '파일 올리기', '쓰던 앱 연결'], wOpt: '선택',
  later: '나중에 할게요', home: '홈으로', starting: '준비하고 있어요…',
  guideTitle: '라이블리 사용 가이드', guideNote: 'AI는 언제든 왼쪽 가져오기에서 연결할 수 있어요.',
  noAiTitle: 'AI 계정 없이 시작할까요?',
  noAiLines: ['AI 계정을 연결하지 않으면 올린 파일 정리와 자료 수집 뒤의 정리가 시작되지 않습니다.', '나중에 왼쪽 가져오기에서 언제든 연결할 수 있어요.'],
} as const;

const esc = (s: unknown): string => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const M_ICON = {
  key: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="M10.9 12.1 19 4"/><path d="m16 7 2.5 2.5"/><path d="m13.5 9.5 2 2"/></svg>',
  drive: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 3.5 18.5 10l-5.8 1.9L10.6 18z"/><path d="m13 12.5 5 5"/></svg>',
  sign: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 9h18"/><path d="M9.5 13.5h5"/><path d="M12 16v-5"/></svg>',
  up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg>',
  folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
} as const;
const CHECK_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg>';
const svgNode = (cls: string, svg: string): HTMLElement => { const n = el('span', { class: cls, 'aria-hidden': 'true' }) as HTMLElement; n.innerHTML = svg; return n; };

function aiTile(harness: string): HTMLElement {
  const n = el('span', { class: 'svc-tile cnh-ai-tile', 'data-ai': harness }) as HTMLElement;
  n.innerHTML = AI_LOGO[harness] || '';
  return n;
}
function planIcon(it: PlanItem, on: boolean): HTMLElement {
  return it.kind === 'seat' ? aiTile(it.icon) : svcTile(it.icon, it.label, on) as HTMLElement;
}
function tileIcon(t: HubTile): HTMLElement {
  return svcTile(t.icon || t.label, t.label, t.tone !== 'soon' && t.tone !== 'err') as HTMLElement;
}

type HlState = { needed: boolean; ok: string[] };
interface Loaded { groups: HubGroups; hl: HlState | null }
async function loadAll(): Promise<Loaded> {
  const [ai, status, mine, repos, dbs, hl] = await Promise.all([
    api('/api/ui/me/ai-accounts').then((r: any) => visibleAiRows((Array.isArray(r?.accounts) ? r.accounts : []) as AiAccountRow[])).catch(() => null),
    loadConnectStatus().catch(() => null),
    loadMyApps(),
    api('/api/ui/repos').then((r: any) => (Array.isArray(r?.repos) ? (r.repos as any[]).map((x) => String(x?.clone_url ?? '')) : null)).catch(() => null),
    hasScope('admin')
      ? api('/api/ui/org/db-sources').then((r: any) => (Array.isArray(r?.sources) ? (r.sources as any[]).map((x) => ({ driver: String(x?.driver ?? ''), host: typeof x?.host === 'string' ? x.host : null })) : null)).catch(() => null)
      : Promise.resolve(null),
    api('/api/ui/me/headless').then((r: any): HlState => ({
      needed: r?.needed === true,
      ok: (Array.isArray(r?.harnesses) ? r.harnesses as any[] : []).filter((h) => h && h.connected && !h.failure).map((h) => String(h.key)),
    })).catch(() => null),
  ]);
  return {
    groups: hubTiles({
      ai: ai ? ai.map((a) => ({ key: a.key, label: AI_BRAND[a.key] || a.label, loggedIn: a.loggedIn })) : null,
      apps: hubApps(status ? status.apps.map((a) => { const v = rowView(a); return { app: a.app, label: a.label, bucket: v.bucket, word: v.word, linked: appLinked(a) }; }) : null, mine),
      repos, dbs, canDb: hasScope('admin'),
    }),
    hl,
  };
}

/** 처음 설정을 아직 안 끝낸 사람인가 — 처음 설정 주소로 왔거나, 서버가 «처음 설정이 남았다» 고 하고 이 기기에서 끝낸 적이 없다. */
function firstRunOf(onb: boolean): boolean {
  if (onb) return true;
  if (onboardingDone()) return false;
  const me = state.me as { welcome_pending?: boolean } | null | undefined;
  return !!me && me.welcome_pending === true;
}

export function renderConnectHub(host: HTMLElement, opts: HubOpts): Hub {
  const onb = opts.mode === 'onboarding';
  const drive = opts.drive || null;
  const folders = autoFolders();
  let gone = false;
  let groups: HubGroups | null = null;
  let hl: HlState | null = null;
  let firstRun = firstRunOf(onb);
  /** 열린 상세(앱 키 · _git · _db) — 오른쪽 칸. */
  let detail: string | null = null;
  let detailRow: string | null = null;
  let wantPane: string | null = opts.pane || null;
  let painted: string | null | undefined;
  /** 가져오는 중 창 — open(크게) · mini(맨 위 한 줄) · 없음. help — 왼쪽에 세션 대화를 연다. */
  let sheet: 'open' | 'mini' | null = null;
  let help = false;
  let aiList: { reload(): Promise<void> } | null = null;
  let busy = false;
  const starting = new Set<string>();
  let handoff = false;
  let stood: { sid: string; term: { destroy(): void } | null; web: { destroy(): void } | null } | null = null;
  let poll = 0;
  /** 고른 칸(누른 차례). */
  const picked = new Set<string>();
  /** AI 가 없을 때 [예약] 한 것 — AI 가 연결되면 이어서 시작한다. */
  let reserved = false;
  let sending = false;
  let modalOpen = false;
  let seatTried = false;
  let pendingTake: string[] = takeKeys((opts.take ?? []).join(','));
  let auto: AutoFolder[] = [];

  if (planOver() || (RUN.sessionId && drive?.exists?.(RUN.sessionId) === false)) resetHubRun();
  //  가져오는 중이던 차례가 남아 있으면 창은 작게 접힌 채로 선다(탭을 오가도 맨 위 한 줄이 남는다).
  if (planLive() && RUN.sessionId) sheet = 'mini';

  /* ── 뼈대 ── */
  const ph = (title: string, chip: HTMLElement | null, right: HTMLElement | null): HTMLElement =>
    el('div', { class: 'cnh-ph' }, el('h2', { text: title }), chip, right) as HTMLElement;

  //  처음 설정 띠
  const wT = el('div', { class: 'cnh-w-t' }) as HTMLElement;
  const wS = el('div', { class: 'cnh-w-s' }) as HTMLElement;
  const wChecks = el('div', { class: 'cnh-w-checks' }) as HTMLElement;
  const wBtn = el('button', { class: 'btn cnh-w-btn', type: 'button' }) as HTMLButtonElement;
  const welcome = el('section', { class: 'cnh-welcome', 'aria-label': '처음 설정' }, el('div', { class: 'cnh-w-txt' }, wT, wS), wChecks, wBtn) as HTMLElement;
  welcome.hidden = true;

  //  머리
  const advLink = el('a', { class: 'btn btn-ghost btn-sm cnh-adv', href: '#/context', text: HUB_COPY.advanced }) as HTMLElement;
  const head = el('header', { class: 'cnh-hd' }, el('h1', { class: 'cnh-title', tabindex: '-1', text: HUB_COPY.title }), el('div', { class: 'cnh-hd-r' }, advLink)) as HTMLElement;
  const lede = el('p', { class: 'cnh-lede', text: HUB_COPY.lede }) as HTMLElement;
  //  가져오는 중을 접었을 때의 한 줄
  const qbar = el('button', { class: 'cnh-qbar', type: 'button', onclick: () => openSheet() }) as HTMLButtonElement;
  qbar.hidden = true;
  //  웹 — 앱 가져오기는 앱에서
  const webNote = !drive ? el('p', { class: 'cnh-note' }, el('b', { text: HUB_COPY.webNote }), ' ' + HUB_COPY.webNoteS) as HTMLElement : null;

  //  AI 칸
  const aiChip = el('span', { class: 'cnh-chip-need', text: HUB_COPY.aiFirst }) as HTMLElement;
  const aiR = el('span', { class: 'cnh-ph-r' }) as HTMLElement;
  const aiHost = el('div', { class: 'ob-opt-cards ob-ai', id: 'cnhAiList' }, el('p', { class: 'ob-q-help', text: '이 서버에서 쓸 수 있는 AI를 보고 있어요.' })) as HTMLElement;
  const secAi = el('section', { class: 'cnh-panel', 'data-sec': 'ai' },
    ph(HUB_COPY.sAi, aiChip, aiR), el('p', { class: 'cnh-pd', text: HUB_COPY.aiPd }),
    el('div', { class: 'ob-root cnh-ai' }, aiHost)) as HTMLElement;

  //  파일 칸
  const upStat = el('p', { class: 'cnh-up-stat', role: 'status', 'aria-live': 'polite' }) as HTMLElement;
  const autoList = el('div', { class: 'cnh-auto' }) as HTMLElement;
  const takeFiles = (items: UpItem[]): void => {
    if (gone) return;
    const n = hubUploadAdd(items.map((u) => ({ file: u.file as File, rel: u.rel })));
    if (!n) toast(HUB_COPY.filesNone);
  };
  const pickFiles = (dir: boolean): void => {
    //  데스크톱 앱의 폴더 고르기 — 이 컴퓨터의 폴더를 정하고, 자동으로 가져올지 한 번만 가져올지 묻는다.
    if (dir && folders) { void pickFolder(); return; }
    const inp = document.createElement('input');
    inp.type = 'file'; inp.multiple = true; inp.hidden = true;
    if (dir) inp.setAttribute('webkitdirectory', '');
    inp.addEventListener('change', () => { takeFiles(upFromInput(inp)); inp.remove(); });
    inp.addEventListener('cancel', () => inp.remove());
    document.body.append(inp); inp.click();
  };
  const upDrop = el('div', { class: 'cnh-drop' },
    svgNode('cnh-drop-ic', M_ICON.up),
    el('b', { text: HUB_COPY.filesDrop }),
    el('div', { class: 'cnh-drop-s', text: HUB_COPY.filesDropS }),
    el('div', { class: 'cnh-drop-btns' },
      el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: HUB_COPY.filesPick, 'data-up': 'files', onclick: () => pickFiles(false) }),
      folders || upDirSupported() ? el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: HUB_COPY.dirPick, 'data-up': 'dir', onclick: () => pickFiles(true) }) : null)) as HTMLElement;
  upDropZone(upDrop, upDrop, (items) => takeFiles(items));
  const filesR = el('span', { class: 'cnh-ph-r', text: HUB_COPY.wOpt }) as HTMLElement;
  const secFiles = el('section', { class: 'cnh-panel', 'data-sec': 'files' },
    ph(HUB_COPY.sFiles, null, filesR), el('p', { class: 'cnh-pd', text: HUB_COPY.filesPd }),
    upDrop, upStat, autoList,
    folders ? null : el('p', { class: 'cnh-auto-web', text: HUB_COPY.autoWebHint })) as HTMLElement;

  //  쓰던 앱 · 코드 저장소 · 데이터베이스 — 같은 칸 모양
  const appGrid = el('div', { class: 'cnh-tiles' }) as HTMLElement;
  const codeGrid = el('div', { class: 'cnh-tiles' }) as HTMLElement;
  const dbGrid = el('div', { class: 'cnh-tiles' }) as HTMLElement;
  const helpBtn = el('button', { class: 'btn btn-ghost btn-sm cnh-help', type: 'button', text: HUB_COPY.askAi }) as HTMLButtonElement;
  const ownAi = el('div', { class: 'cnh-ownai' }) as HTMLElement;
  ownAi.hidden = true;
  const secApps = el('section', { class: 'cnh-gal', 'data-sec': 'apps' },
    el('div', { class: 'cnh-gh' }, el('h2', { text: HUB_COPY.sApps }), el('span', { class: 'cnh-gh-s', text: HUB_COPY.appsHint })),
    appGrid,
    el('p', { class: 'cnh-other' }, el('span', { text: HUB_COPY.otherApps }), helpBtn), ownAi) as HTMLElement;
  const secCode = el('section', { class: 'cnh-gal', 'data-sec': 'code' }, el('div', { class: 'cnh-gh' }, el('h2', { text: HUB_COPY.sCode })), codeGrid) as HTMLElement;
  const secDb = el('section', { class: 'cnh-gal', 'data-sec': 'db' }, el('div', { class: 'cnh-gh' }, el('h2', { text: HUB_COPY.sDb })), dbGrid) as HTMLElement;

  //  처음 설정 — AI 칸만 밝히고 나머지는 흐린다(AI 가 없는 동안). 안내는 AI 칸 바로 위 말풍선 하나 · [나중에] 는 밝힘만 걷는다(이 화면에 남는다).
  const spotLater = el('button', { class: 'cnh-coach-later', type: 'button', text: HUB_COPY.spotLater }) as HTMLButtonElement;
  const coach = el('div', { class: 'cnh-coach', role: 'note' }, el('b', { class: 'cnh-coach-t', text: HUB_COPY.spotT }), spotLater) as HTMLElement;
  coach.hidden = true;
  const loading = el('div', { class: 'v2-center cnh-loading' }, skeleton('가져오기 상태를 불러오는 중')) as HTMLElement;
  const body = el('div', { class: 'cnh-body' }, coach, el('div', { class: 'cnh-duo' }, secAi, secFiles), secApps, secCode, secDb) as HTMLElement;
  body.hidden = true;
  const wrap = el('div', { class: 'cnh-wrap' }, welcome, head, lede, qbar, webNote, loading, body) as HTMLElement;
  const scroll = el('div', { class: 'cnh-scroll' }, wrap) as HTMLElement;

  //  아래 띠 — 고른 칸
  const selLogos = el('div', { class: 'cnh-sel-logos', 'aria-hidden': 'true' }) as HTMLElement;
  const selNames = el('b', { class: 'cnh-sel-n' }) as HTMLElement;
  const selSub = el('div', { class: 'cnh-sel-s' }) as HTMLElement;
  const selOff = el('button', { class: 'btn btn-ghost cnh-sel-off', type: 'button', text: HUB_COPY.selOff }) as HTMLButtonElement;
  const selGo = el('button', { class: 'btn btn-primary cnh-sel-go', type: 'button' }) as HTMLButtonElement;
  const selbar = el('div', { class: 'cnh-selbar', role: 'region', 'aria-label': '고른 앱' }, selLogos, el('div', { class: 'cnh-sel-txt' }, selNames, selSub), selOff, selGo) as HTMLElement;
  selbar.hidden = true;

  //  오른쪽에서 열리는 상세
  const detailBox = el('div', { class: 'cnh-drawer-body' }) as HTMLElement;
  const drawerX = el('button', { class: 'cnh-x', type: 'button', 'aria-label': HUB_COPY.close, text: '✕' }) as HTMLButtonElement;
  const drawer = el('aside', { class: 'cnh-drawer', role: 'dialog', 'aria-label': '상세' }, drawerX, detailBox) as HTMLElement;
  const drawerScrim = el('div', { class: 'cnh-scrim cnh-drawer-scrim' }) as HTMLElement;
  drawer.hidden = true; drawerScrim.hidden = true;

  //  가져오는 중 — 덮는 창
  const sheetLogo = el('span', { class: 'cnh-sh-logo' }) as HTMLElement;
  const sheetName = el('b', { class: 'cnh-sh-name' }) as HTMLElement;
  const troubleBtn = el('button', { class: 'btn btn-ghost btn-sm cnh-trouble', type: 'button', text: HUB_COPY.trouble }) as HTMLButtonElement;
  const miniBtn = el('button', { class: 'btn btn-sm cnh-mini', type: 'button', text: HUB_COPY.mini }) as HTMLButtonElement;
  const nowHost = el('div', { class: 'cnh-now' }) as HTMLElement;
  const planHost = el('section', { class: 'cnh-plan', 'aria-label': HUB_COPY.planLabel }) as HTMLElement;
  const termHost = el('div', { class: 'cnh-term' }) as HTMLElement;
  const webHost = el('div', { class: 'cnh-web' }) as HTMLElement;
  const sheetEl = el('div', { class: 'cnh-sheet', role: 'dialog', 'aria-modal': 'false', 'aria-label': HUB_COPY.qbar },
    el('div', { class: 'cnh-sh-h' }, el('span', { class: 'cnh-sh-ttl' }, sheetLogo, sheetName), el('div', { class: 'cnh-sh-r' }, troubleBtn, miniBtn)),
    el('div', { class: 'cnh-sh-b' }, el('aside', { class: 'cnh-sh-left' }, nowHost, planHost, termHost), webHost)) as HTMLElement;
  const sheetScrim = el('div', { class: 'cnh-scrim cnh-sheet-scrim' }) as HTMLElement;
  sheetEl.hidden = true; sheetScrim.hidden = true;

  const root = el('div', { class: 'cnh', 'data-mode': opts.mode, 'data-web': drive ? 'false' : 'true' },
    scroll, selbar, drawerScrim, drawer, sheetScrim, sheetEl) as HTMLElement;
  host.replaceChildren(root);
  if (onb) {
    markWelcomeSeen();
    clearWelcomeDeferred();
    if ((window as unknown as { livelyDesktop?: unknown }).livelyDesktop) void api('/api/ui/me/liv-profile', { method: 'POST', body: JSON.stringify({ desktop_seen: true }) }).catch(() => { /* 비치명 */ });
    try { if (state.me && !onboardingDone()) (state.me as { welcome_pending?: boolean }).welcome_pending = true; } catch (_) { /* 비치명 */ }
  }

  const counts = (): { ai: number; apps: number; data: number; files: number } =>
    ({ ...(groups ? hubCounts(groups) : { ai: 0, apps: 0, data: 0 }), files: hubUploadNow().uploaded + auto.length });
  const runTiles = (): HubTile[] => (groups ? [...groups.apps, ...groups.code, ...groups.db] : []);   // 데이터베이스 줄도 골라 맡긴다(2026-12-11)
  const allTiles = (): HubTile[] => (groups ? [...groups.apps, ...groups.code, ...groups.db] : []);
  const pickedTiles = (): HubTile[] => {
    const all = runTiles();
    return [...picked].map((k) => all.find((t) => t.key === k)).filter((t): t is HubTile => !!t && pickable(t));
  };
  const syncDone = (): void => {
    const tiles = runTiles();
    for (const it of RUN.plan) if (!RUN.done.has(it.key) && planItemDone(it, tiles, hl)) RUN.done.add(it.key);
  };
  const board = () => runBoard(RUN.plan, { done: (k) => RUN.done.has(k), skipped: (k) => RUN.skipped.has(k), sent: RUN.sent, handoff });

  /* ── 처음 설정 띠 ── */
  function paintWelcome(): void {
    welcome.hidden = !firstRun || !groups;
    if (welcome.hidden) return;
    const n = counts();
    const team = groups!.apps.some((t) => t.linked);
    const f = welcomeFace({ ai: n.ai, files: n.files, apps: n.apps + n.data, team });
    wT.textContent = (HUB_COPY as Record<string, unknown>)[f.title] as string;
    wS.textContent = (HUB_COPY as Record<string, unknown>)[f.title + 'S'] as string;
    wChecks.replaceChildren(...f.checks.map((c, i) => {
      const i2 = el('i', { 'aria-hidden': 'true' }) as HTMLElement;
      if (c === 'done') i2.innerHTML = CHECK_SVG; else i2.textContent = String(i + 1);
      return el('span', { class: 'cnh-ck', 'data-state': c }, i2, HUB_COPY.wChecks[i]!, i > 0 ? el('span', { class: 'cnh-ck-opt', text: HUB_COPY.wOpt }) : null);
    }));
    if (busy) return;
    wBtn.className = 'btn cnh-w-btn ' + (f.home ? 'btn-primary' : 'btn-ghost');
    wBtn.dataset.kind = f.home ? 'home' : 'later';
    wBtn.textContent = f.home ? HUB_COPY.home : HUB_COPY.later;
  }

  /* ── AI 칸 ── */
  function paintAiHead(): void {
    const any = !!groups && hubCounts(groups).ai > 0;
    aiChip.hidden = any;
    secAi.classList.toggle('cnh-need', !any);
    aiR.textContent = any ? HUB_COPY.aiOkR : HUB_COPY.aiNeedR;
    paintSpot(!any);
  }
  /** 처음 설정에서 AI 가 아직 없으면 AI 칸만 밝힌다 — 나머지는 흐리고 inert(눌리지 않는다 · Tab 도 안 간다). AI 가 생기면 저절로 걷힌다. */
  let spotOff = false;
  function paintSpot(noAi: boolean): void {
    const on = onb && firstRun && noAi && !spotOff && !!groups;
    root.classList.toggle('cnh-spot', on);
    coach.hidden = !on;
    for (const n of [welcome, head, lede, webNote, secFiles, secApps, secCode, secDb]) n?.toggleAttribute('inert', on);
  }
  spotLater.onclick = () => { spotOff = true; paintAiHead(); };
  const decorateAi = (): void => {
    if (!groups) return;
    for (const w of Array.from(aiHost.querySelectorAll<HTMLElement>('.ob-ai-item'))) {
      const name = w.querySelector('.ob-oc-t')?.textContent?.trim() || '';
      const t = groups.ai.find((x) => x.label === name);
      if (t) w.dataset.key = t.key;
      const txt = w.querySelector('.ob-ai-txt');
      if (!txt) continue;
      txt.querySelector('.cnh-ai-chips')?.remove();
      if (t && t.tone === 'on' && hl?.ok.includes(t.icon)) txt.append(el('span', { class: 'cnh-ai-chips' }, el('span', { class: 'cnh-ai-chip', text: HUB_COPY.seatChip })));
    }
  };
  const ensureAi = (): void => {
    if (aiList || gone) return;
    aiList = mountAiList(aiHost, {
      esc, noneText: OB_COPY.aiNone,
      alive: () => !gone && aiHost.isConnected,
      onRows: () => { decorateAi(); void reloadTiles(); },
      onEmpty: () => { /* 줄이 없다는 말은 목록이 스스로 한다 */ },
    });
  };

  /* ── 파일 칸 ── */
  function paintFiles(): void {
    upStat.textContent = hubUploadLine();
    filesR.textContent = counts().files ? '' : HUB_COPY.wOpt;
    autoList.replaceChildren(...auto.map((f) => el('div', { class: 'cnh-auto-row', 'data-path': f.path },
      svgNode('cnh-auto-ic', M_ICON.folder),
      el('div', { class: 'cnh-auto-txt' }, el('b', { text: f.name }), el('span', { text: `${HUB_COPY.autoName} · ${f.line || HUB_COPY.autoOn}` })),
      el('button', { class: 'btn btn-ghost btn-sm cnh-auto-stop', type: 'button', text: HUB_COPY.autoStop, onclick: () => { void stopFolder(f); } }))));
  }
  async function reloadFolders(): Promise<void> {
    if (!folders) return;
    auto = await folders.list().catch(() => auto);
    if (!gone) { paintFiles(); paintWelcome(); }
  }
  async function stopFolder(f: AutoFolder): Promise<void> {
    if (!folders) return;
    await folders.remove(f.path).catch(() => false);
    await reloadFolders();
  }
  /** 데스크톱 앱 — 폴더를 정하고(이 컴퓨터의 창) 어떻게 가져올지 묻는다. */
  async function pickFolder(): Promise<void> {
    if (!folders || modalOpen) return;
    const f = await folders.pick().catch(() => null);
    if (!f || gone) return;
    const how = await folderModal(f);
    if (how === null) { await folders.remove(f.path).catch(() => false); await reloadFolders(); return; }
    if (how === 'once') { await folders.syncOnce(f.path).catch(() => 0); await folders.remove(f.path).catch(() => false); }
    else void folders.sync(f.path);
    await reloadFolders();
  }
  function folderModal(f: AutoFolder): Promise<'auto' | 'once' | null> {
    return new Promise((resolve) => {
      let pick: 'auto' | 'once' = 'auto';
      const opt = (k: 'auto' | 'once', t: string, d: string, rec: boolean): HTMLElement => el('button', { class: 'cnh-fq-opt', type: 'button', role: 'radio', 'data-k': k, 'aria-checked': k === pick ? 'true' : 'false',
        onclick: () => { pick = k; box.querySelectorAll<HTMLElement>('.cnh-fq-opt').forEach((b) => b.setAttribute('aria-checked', b.dataset.k === k ? 'true' : 'false')); } },
        el('span', { class: 'cnh-fq-dot', 'aria-hidden': 'true' }),
        el('span', { class: 'cnh-fq-txt' }, el('b', {}, t, rec ? el('span', { class: 'cnh-fq-rec', text: HUB_COPY.fqRec }) : null), el('span', { text: d }))) as HTMLElement;
      const cancel = el('button', { class: 'btn btn-ghost', type: 'button', text: HUB_COPY.cancel }) as HTMLButtonElement;
      const ok = el('button', { class: 'btn btn-primary cnh-fq-go', type: 'button', text: HUB_COPY.fqGo }) as HTMLButtonElement;
      const box = el('div', { class: 'ov-box cnh-modal cnh-fq', role: 'dialog', 'aria-modal': 'true', 'aria-label': HUB_COPY.fqTitle },
        el('div', { class: 'cnh-fq-h' }, svgNode('cnh-fq-ic', M_ICON.folder), el('div', {}, el('b', { class: 'cnh-fq-name', text: f.name }), el('div', { class: 'cnh-fq-path', text: f.path }))),
        el('p', { class: 'cnh-fq-q', text: HUB_COPY.fqTitle }),
        el('div', { role: 'radiogroup', class: 'cnh-fq-opts' }, opt('auto', HUB_COPY.fqAuto, HUB_COPY.fqAutoD, true), opt('once', HUB_COPY.fqOnce, HUB_COPY.fqOnceD, false)),
        el('p', { class: 'cnh-fq-note', text: HUB_COPY.fqNote }),
        el('div', { class: 'cnh-modal-a' }, cancel, ok)) as HTMLElement;
      const back = el('div', { class: 'ov-back ov-confirm-back cnh-modal-back' }, box) as HTMLElement;
      let done = false;
      const close = (v: 'auto' | 'once' | null): void => {
        if (done) return; done = true; modalOpen = false;
        closeOverlay(back); document.removeEventListener('keydown', onKey, true);
        resolve(v);
      };
      const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(null); } };
      back.addEventListener('click', (e) => { if (e.target === back) close(null); });
      cancel.onclick = () => close(null);
      ok.onclick = () => close(pick);
      document.addEventListener('keydown', onKey, true);
      modalOpen = true;
      document.body.append(back); openOverlay(back);
      try { ok.focus(); } catch (_) { /* 비치명 */ }
    });
  }

  /* ── 칸 ── */
  function tileNode(t: HubTile, run: RunFace | undefined, cur: boolean): HTMLElement {
    const f = tileFace(t, { run: run ?? null, picked: picked.has(t.key) });
    const right = f.mark === 'check'
      ? (() => { const c = el('span', { class: 'cnh-cbx', 'aria-hidden': 'true' }) as HTMLElement; if (f.state === 'sel') c.innerHTML = CHECK_SVG; return c; })()
      : f.mark === 'ok' ? el('span', { class: 'cnh-pill cnh-pill-ok', text: '연결됨' })
        : f.mark === 'fix' ? el('span', { class: 'cnh-pill cnh-pill-fix', text: f.act })
          : f.mark === 'spin' ? el('span', { class: 'cnh-spin', 'aria-hidden': 'true' }) : null;
    const sub = f.sub === 'doing' ? HUB_COPY.doing : f.sub === 'turn' ? HUB_COPY.turn : f.sub === 'next' ? HUB_COPY.queued : f.sub;
    const attrs: Record<string, string | null> = { class: 'cnh-tile', type: 'button', 'data-key': t.key, 'data-state': f.state, 'aria-current': cur ? 'true' : null, title: t.label };
    if (f.mark === 'check') { attrs.role = 'checkbox'; attrs['aria-checked'] = f.state === 'sel' ? 'true' : 'false'; }
    const btn = el('button', { ...attrs, onclick: () => onTile(t, f.state) }, tileIcon(t), el('b', { class: 'cnh-tile-nm', text: t.label }), el('span', { class: 'cnh-tile-s', text: sub }), right) as HTMLElement;
    const extra = hubActions.map((fn) => { try { return fn(t); } catch (_) { return null; } }).filter(Boolean) as HTMLElement[];
    return extra.length ? el('div', { class: 'cnh-tile-w' }, btn, el('div', { class: 'cnh-tile-acts' }, ...extra)) as HTMLElement : btn;
  }
  function onTile(t: HubTile, st: string): void {
    if (st === 'pick' || st === 'sel') {
      if (picked.has(t.key)) picked.delete(t.key); else picked.add(t.key);
      if (!picked.size) reserved = false;
      paintTiles(); paintSel();
      return;
    }
    if (st === 'doing' || st === 'turn' || st === 'next') { openSheet(); return; }
    //  손볼 것(다시 로그인) — 앱이면 곧바로 맡긴다(웹이면 상세). 그 밖(연결됨 · 등록 칸 · 준비 필요)은 상세를 연다.
    if (st === 'fix' && t.kind === 'app' && drive) { void begin(t); return; }
    openDetail(t);
  }
  function paintTiles(): void {
    if (!groups) return;
    const b = board();
    const faces = planFaces(b.steps, runTiles());
    const curKey = sheet === 'open' ? (b.cur?.key ?? null) : detail ? ((allTiles().find((t) => t.key === detailRow && t.pane === detail) ?? allTiles().find((t) => !!t.pane && t.pane === detail))?.key ?? null) : null;
    appGrid.replaceChildren(...(groups.apps.length ? groups.apps.map((t) => tileNode(t, faces[t.key], t.key === curKey)) : [el('p', { class: 'cnh-empty', text: HUB_COPY.noApps })]));
    codeGrid.replaceChildren(...groups.code.map((t) => tileNode(t, faces[t.key], t.key === curKey)));
    dbGrid.replaceChildren(...groups.db.map((t) => tileNode(t, faces[t.key], t.key === curKey)));
    secDb.hidden = !groups.db.length;
  }

  /* ── 아래 띠 ── */
  function paintSel(): void {
    const list = pickedTiles();
    const on = !!groups && list.length > 0;
    selbar.hidden = !on;
    root.classList.toggle('cnh-selecting', on);
    if (!on) return;
    selLogos.replaceChildren(...list.slice(0, 5).map((t) => tileIcon(t)));
    selNames.textContent = list.map((t) => t.label).join(' · ');
    const noAi = counts().ai < 1;
    if (!drive) { selSub.textContent = HUB_COPY.selSubWeb; selGo.textContent = HUB_COPY.selApp; }
    else if (noAi) { selSub.textContent = reserved ? HUB_COPY.selSubReserve : HUB_COPY.needAi; selGo.textContent = `${list.length}${HUB_COPY.selReserve}`; }
    else { selSub.textContent = HUB_COPY.selSub; selGo.textContent = `${list.length}${HUB_COPY.selGo}`; }
    selGo.disabled = modalOpen || (!!drive && noAi && reserved);
  }
  selOff.onclick = () => { picked.clear(); reserved = false; paintTiles(); paintSel(); };
  selGo.onclick = () => { void selGoNow(); };

  /* ── 상세(오른쪽 칸) ── */
  function openDetail(t: HubTile): void {
    if (!t.pane) return;
    detailRow = t.key;
    const h = '#/connect/' + encodeURIComponent(t.pane);
    if (location.hash !== h && /^#\/(connect|welcome)/.test(location.hash) && !onb) location.hash = h;
    select(t.pane);
  }
  function closeDetail(): void {
    if (!detail) return;
    detail = null; detailRow = null; wantPane = null;
    paint();
    if (/^#\/connect\/.+/.test(location.hash)) location.hash = '#/connect';
  }
  drawerX.onclick = () => closeDetail();
  drawerScrim.onclick = () => closeDetail();
  function paintDetail(): void {
    const want = detail;
    drawer.hidden = !want; drawerScrim.hidden = !want;
    if (painted === want) return;
    painted = want;
    detailBox.replaceChildren();
    if (!want) return;
    const box = el('div', { class: 'cnh-detail' }) as HTMLElement;
    detailBox.append(box);
    const named = allTiles().find((t) => t.pane === want && t.key === detailRow) || null;
    const first = named || allTiles().find((t) => t.pane === want) || null;
    const ai = first && detailHandsOff(first, { aiOn: counts().ai, canDrive: !!drive })
      ? { label: first.label, connect: () => {
        const now = allTiles().find((t) => t.key === first.key) || first;
        const dk = dataKindOf(now);
        closeDetail();
        void begin(!named && dk ? { ...now, label: DATA_GROUP_LABEL[dk] } : now);
      } } : null;
    void (want === PANE_GIT || want === PANE_DB ? renderConnectData(box, want, { ai }) : renderConnectApp(box, want, { ai }));
  }

  /* ── 가져오는 중(덮는 창) ── */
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
    try { term = drive.session(termHost, sid, (nid) => { if (gone || !nid || RUN.sessionId !== sid) return; RUN.sessionId = nid; if (sheet) { dropRun(); ensureRun(); } }); }
    catch (e) { console.warn('[connect-hub] 세션 화면을 세우지 못했다', e); }
    if (!term) {
      //  세션 화면을 못 세웠다 — 세션은 이미 일하고 있다. 창을 닫고 이유를 한 줄로(그 세션은 왼쪽 목록에서 열 수 있다).
      sheet = null;
      toast(HUB_COPY.openFail, true);
      queueMicrotask(() => { if (!gone) paint(); });
      return;
    }
    try { web = drive.browser(webHost, sid, (on) => { if (gone || handoff === !!on) return; handoff = !!on; paintTiles(); paintSheet(); paintQbar(); }); }
    catch (e) { console.warn('[connect-hub] 브라우저를 세우지 못했다', e); }
    webHost.hidden = !web;
    stood = { sid, term, web };
  };
  function openSheet(): void {
    if (gone || !RUN.sessionId) return;
    sheet = 'open';
    paint();
  }
  miniBtn.onclick = () => { sheet = planLive() ? 'mini' : null; help = false; paint(); };
  sheetScrim.onclick = () => miniBtn.click();
  troubleBtn.onclick = () => { help = !help; paintSheet(); };
  const STEP_WORD: Record<StepState, string> = { done: '완료', skip: '건너뜀', doing: '가져오는 중', turn: '내 차례', wait: '대기' };
  function paintSheet(): void {
    const on = sheet === 'open' && !!RUN.sessionId;
    sheetEl.hidden = !on; sheetScrim.hidden = !on;
    if (!on) return;
    const b = board();
    const it = b.cur;
    const noPlan = RUN.plan.length === 0;
    const talk = help || noPlan;
    sheetLogo.replaceChildren(...(it ? [planIcon(it, true)] : []));
    sheetName.textContent = it ? it.label : noPlan ? HUB_COPY.nowHelp : (b.steps.every((s) => s.state === 'done') ? HUB_COPY.allDone : HUB_COPY.allOver);
    troubleBtn.hidden = noPlan;
    troubleBtn.textContent = help ? HUB_COPY.showPlan : HUB_COPY.trouble;
    sheetEl.dataset.talk = talk ? 'true' : 'false';
    termHost.hidden = !talk;
    planHost.hidden = talk;
    //  지금 할 일 — 맨 위 한 칸. 내 차례면 사람이 할 것을, 아니면 AI 가 하는 것을.
    const [t, s] = talk ? [HUB_COPY.nowHelp, HUB_COPY.nowHelpS]
      : !it ? [b.steps.every((x) => x.state === 'done') ? HUB_COPY.allDone : HUB_COPY.allOver, '']
        : handoff ? [it.label + HUB_COPY.nowMe, HUB_COPY.nowMeS] : [it.label + HUB_COPY.nowAi, HUB_COPY.nowAiS];
    nowHost.dataset.who = talk ? 'talk' : handoff ? 'me' : 'ai';
    nowHost.replaceChildren(el('div', { class: 'cnh-now-h', text: '지금 할 일' }), el('b', { class: 'cnh-now-t', text: t }), s ? el('p', { class: 'cnh-now-s', text: s }) : el('span'));
    if (!talk) paintPlan(b);
  }
  function paintPlan(b = board()): void {
    if (!RUN.plan.length) { planHost.replaceChildren(); return; }
    const allOk = b.steps.every((s) => s.state === 'done');
    const pct = b.total ? Math.round((b.doneN / b.total) * 100) : 0;
    const items = b.steps.map((s) => {
      const it = s.item;
      const now = s.state === 'doing' || s.state === 'turn';
      const dot = el('span', { class: 'cnh-plan-dot', 'aria-hidden': 'true' }) as HTMLElement;
      if (s.state === 'done') dot.innerHTML = CHECK_SVG;
      else if (s.state === 'doing') dot.append(el('span', { class: 'cnh-spin' }));
      const sub = (it.kind === 'seat' ? SEAT_SUB + ' · ' : '') + STEP_WORD[s.state];
      return el('li', { class: 'cnh-plan-i', 'data-key': it.key, 'data-state': s.state, 'aria-current': now ? 'step' : null },
        dot, planIcon(it, s.state !== 'wait' && s.state !== 'skip'),
        el('span', { class: 'cnh-plan-txt' }, el('span', { class: 'cnh-plan-nm', text: it.label }), el('span', { class: 'cnh-plan-sub', text: sub })),
        now ? el('button', { class: 'cnh-plan-skip', type: 'button', text: HUB_COPY.skip, onclick: () => skipCur() }) : null);
    });
    const end = b.finished
      ? el('div', { class: 'cnh-plan-end' },
        el('p', { class: 'cnh-plan-end-t', text: allOk ? HUB_COPY.allDone : HUB_COPY.allOver }),
        el('button', { class: 'btn btn-primary cnh-plan-fin', type: 'button', text: HUB_COPY.close, onclick: () => { sheet = null; help = false; paint(); } }))
      : null;
    planHost.replaceChildren(...[
      el('div', { class: 'cnh-plan-h' }, el('p', { class: 'cnh-plan-t', text: `${HUB_COPY.planLabel} · ${runHead(b.doneN, b.total)}` }),
        el('div', { class: 'cnh-plan-bar', 'aria-hidden': 'true' }, el('i', { style: `width:${pct}%` }))),
      RUN.note && !b.finished ? el('p', { class: 'cnh-plan-note', role: 'status', text: RUN.note }) : null,
      el('ol', { class: 'cnh-plan-list' }, ...items),
      end,
    ].filter((x): x is HTMLElement => !!x));
  }
  function paintQbar(): void {
    const on = sheet === 'mini' && !!RUN.sessionId && planLive();
    qbar.hidden = !on;
    if (!on) return;
    const b = board();
    const it = b.cur;
    const next = b.steps.find((s) => s.state === 'wait')?.item ?? null;
    qbar.dataset.who = handoff ? 'me' : 'ai';
    qbar.replaceChildren(
      handoff ? el('span', { class: 'cnh-q-dot', 'aria-hidden': 'true' }) : el('span', { class: 'cnh-spin', 'aria-hidden': 'true' }),
      el('b', { text: HUB_COPY.qbar }),
      el('span', { class: 'cnh-q-t', text: it ? `${it.label} · ${handoff ? HUB_COPY.turn : HUB_COPY.doing}` : '' }),
      next ? el('span', { class: 'cnh-q-n', text: `· ${HUB_COPY.qNext} ${next.label}` }) : el('span'),
      el('span', { class: 'cnh-q-open', text: HUB_COPY.open }));
  }
  function syncPoll(): void {
    const want = !gone && !!drive && planLive();
    if (want && !poll) poll = window.setInterval(() => { void reloadTiles(); }, HUB_POLL_MS);
    else if (!want && poll) { window.clearInterval(poll); poll = 0; }
  }

  function paint(): void {
    if (!groups) return;
    loading.hidden = true; body.hidden = false;
    root.dataset.sheet = sheet ?? ''; root.dataset.detail = detail ? 'true' : 'false';
    ensureAi();
    if (sheet === 'open') ensureRun(); else if (!sheet) dropRun();
    //  접힌 동안에도 세션 · 브라우저는 그대로 둔다(접었다 펴도 같은 브라우저) — 창만 숨긴다.
    paintWelcome(); paintAiHead(); paintFiles(); paintTiles(); paintSel(); paintDetail(); paintSheet(); paintQbar(); decorateAi(); syncPoll();
  }

  function select(next: string | null): void {
    if (gone) return;
    wantPane = next || null;
    if (!groups) return;
    const p = hubPane(next, groups);
    //  AI 주소(#/connect/_ai)는 상세가 아니다 — 페이지의 AI 칸으로 데려간다.
    detail = p && p !== PANE_AI ? p : null;
    if (!detail) detailRow = null;
    paint();
    if (p === PANE_AI) { try { secAi.scrollIntoView({ block: 'start' }); } catch (_) { /* 비치명 */ } }
  }

  const needAi = (): void => {
    toast(HUB_COPY.needAi);
    secAi.classList.add('cnh-flash');
    setTimeout(() => secAi.classList.remove('cnh-flash'), 1600);
    try { secAi.scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (_) { /* 비치명 */ }
  };

  /** 차례를 한 걸음 민다 — 한 번에 하나만 맡긴다. 첫 말이 들어가면 덮는 창이 열린다. */
  async function advance(): Promise<void> {
    if (gone || !groups || sending || !drive) return;
    syncDone();
    const b = board();
    if (!b.send) {
      if (b.finished) { RUN.note = ''; if (sheet === 'mini') sheet = null; }
      paintTiles(); paintSheet(); paintQbar(); paintWelcome(); syncPoll();
      return;
    }
    const it = b.send;
    const was = RUN.sent;
    const first = was === null;
    if (b.prev) RUN.note = runNotice(b.prev, !RUN.done.has(b.prev.key), it);
    RUN.sent = it.key; sending = true;
    paintTiles(); paintSheet(); paintQbar();
    try {
      const r = await drive.start(planSay(it), { fromWelcome: firstRun });
      if (gone) return;
      if (!r.ai) { resetPlan(); needAi(); return; }
      RUN.sessionId = r.sessionId;
      if (first) { for (const x of RUN.plan) picked.delete(x.key); reserved = false; sheet = 'open'; paint(); }
    } catch (e: any) {
      if (gone) return;
      toast(`${HUB_COPY.openFail} — ${(e && e.message) || '알 수 없는 오류'}`, true);
      if (first) resetPlan(); else RUN.sent = was;
    } finally {
      sending = false;
      if (!gone) { paintTiles(); paintSel(); paintSheet(); paintQbar(); syncPoll(); }
    }
  }
  function skipCur(): void {
    const c = board().cur;
    if (!c || gone) return;
    RUN.skipped.add(c.key);
    void advance();
  }
  /** 차례에 칸을 올린다 — 도는 차례가 있으면 뒤에 붙이고, 없으면 새 차례. */
  function enqueue(plan: PlanItem[]): void {
    if (!plan.length) return;
    if (planLive()) {
      for (const it of plan) if (!RUN.plan.some((x) => x.key === it.key)) RUN.plan.push(it);
      for (const x of plan) picked.delete(x.key);
      if (RUN.sessionId) sheet = 'open';
      paint();
    } else { resetPlan(); RUN.plan = plan.slice(); }
    void advance();
  }

  /** 시작하기 전에 세 가지만 알린다. [시작하기] 면 true. */
  function planModal(plan: PlanItem[], seat: { label: string } | null): Promise<boolean> {
    return new Promise((resolve) => {
      const opener = document.activeElement as HTMLElement | null;
      let done = false;
      type Pt = { ic: string; t: string; d: string };
      const raw: Array<Pt | null> = [
        seat ? { ic: M_ICON.key, t: seat.label + HUB_COPY.mSeat, d: HUB_COPY.mSeatD } : null,
        { ic: M_ICON.drive, t: HUB_COPY.mDrive, d: HUB_COPY.mDriveD },
        { ic: M_ICON.sign, t: HUB_COPY.mSign, d: HUB_COPY.mSignD },
      ];
      const pts = raw.filter((x): x is Pt => !!x).map((p, i) => {
        const ic = el('span', { class: 'cnh-pt-ic', 'aria-hidden': 'true' }) as HTMLElement;
        ic.innerHTML = p.ic;
        ic.append(el('span', { class: 'cnh-pt-n', text: String(i + 1) }));
        return el('li', { class: 'cnh-pt' }, ic, el('div', { class: 'cnh-pt-txt' }, el('b', { class: 'cnh-pt-t', text: p.t }), el('p', { class: 'cnh-pt-d', text: p.d })));
      });
      const cancel = el('button', { class: 'btn btn-ghost cnh-m-cancel', type: 'button', text: HUB_COPY.cancel }) as HTMLButtonElement;
      const ok = el('button', { class: 'btn btn-primary cnh-m-go', type: 'button', text: HUB_COPY.mGo }) as HTMLButtonElement;
      const logos = el('div', { class: 'cnh-modal-logos', 'aria-hidden': 'true' }, ...plan.slice(0, 7).map((it) => planIcon(it, true)));
      const box = el('div', { class: 'ov-box cnh-modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'cnhModalT' },
        logos,
        el('h2', { class: 'cnh-modal-t', id: 'cnhModalT', text: plan.every((it) => it.kind === 'seat') ? HUB_COPY.mSeatOnly : `${plan.length}개를 ${HUB_COPY.mTitle}` }),
        el('ol', { class: 'cnh-modal-pts' }, ...pts),
        el('div', { class: 'cnh-modal-a' }, cancel, ok)) as HTMLElement;
      const back = el('div', { class: 'ov-back ov-confirm-back cnh-modal-back' }, box) as HTMLElement;
      const close = (v: boolean): void => {
        if (done) return; done = true; modalOpen = false;
        closeOverlay(back); document.removeEventListener('keydown', onKey, true);
        if (!v && opener && document.contains(opener)) { try { opener.focus(); } catch (_) { /* 비치명 */ } }
        paintSel();
        resolve(v);
      };
      const onKey = (e: KeyboardEvent): void => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); return; }
        if (e.key === 'Tab') {
          const at = document.activeElement;
          if (e.shiftKey && at === cancel) { e.preventDefault(); ok.focus(); } else if (!e.shiftKey && at === ok) { e.preventDefault(); cancel.focus(); }
          else if (at !== ok && at !== cancel) { e.preventDefault(); ok.focus(); }
        }
      };
      back.addEventListener('click', (e) => { if (e.target === back) close(false); });
      cancel.onclick = () => close(false);
      ok.onclick = () => close(true);
      document.addEventListener('keydown', onKey, true);
      modalOpen = true; paintSel();
      document.body.append(back);
      openOverlay(back);
      try { ok.focus(); } catch (_) { /* 비치명 */ }
    });
  }

  /** 아래 띠의 단추 — 앱이면 차례를 시작(AI 가 없으면 예약), 웹이면 데스크톱 앱으로 넘긴다. */
  async function selGoNow(o: { ask?: boolean } = {}): Promise<void> {
    if (gone || !groups || modalOpen) return;
    const list = pickedTiles();
    if (!list.length) return;
    if (!drive) { openInApp(list); return; }
    if (counts().ai < 1) { reserved = true; paintSel(); needAi(); return; }
    const seat = planLive() ? null : seatFor(groups.ai, hl, HEADLESS_INLINE);
    if (seat) seatTried = true;
    const plan = runPlan(seat, list);
    if (o.ask !== false) {
      const ok = await planModal(plan, seat);
      if (!ok || gone) return;
    }
    enqueue(plan);
  }

  /** 웹 — 고른 칸을 데스크톱 앱으로 넘긴다(lively://open?ws=&take=). 앱이 안 열린 것 같으면 [앱 받기] 를 한 줄로. */
  function openInApp(list: HubTile[]): void {
    const keys = takeKeys(list.map((t) => takeToken(t)).join(','));
    void api('/api/ui/me/app-gate').catch(() => null).then((g: any) => {
      const ws = typeof g?.workspace?.id === 'string' ? g.workspace.id : null;
      const url = 'lively://open?' + (ws ? 'ws=' + encodeURIComponent(ws) + '&' : '') + 'take=' + encodeURIComponent(keys.join(','));
      let left = false;
      const onBlur = (): void => { left = true; };
      window.addEventListener('blur', onBlur, { once: true });
      bgUploadLeaveOnce();
      const a = document.createElement('a'); a.href = url; a.rel = 'noopener'; document.body.append(a); a.click(); a.remove();
      setTimeout(() => {
        window.removeEventListener('blur', onBlur);
        if (left || gone) return;
        const get = desktopDownloader();
        selSub.replaceChildren(el('span', { text: HUB_COPY.noApp + ' ' }), el('button', { class: 'cnh-link', type: 'button', text: HUB_COPY.getApp, onclick: () => get() }));
      }, 1800);
    });
  }

  /** 끝내기 전에 남은 자료 정리 승인(#6015). true — 지금은 끝내지 않는다. */
  async function seatFirst(): Promise<boolean> {
    if (!groups) return false;
    const seat = seatAtFinish(seatFor(groups.ai, hl, HEADLESS_INLINE), { plan: RUN.plan, canDrive: !!drive, tried: seatTried });
    if (!seat) return false;
    if (modalOpen) return true;
    const plan = runPlan(seat, []);
    const ok = await planModal(plan, seat);
    if (!ok || gone) return true;
    seatTried = true;
    enqueue(plan);
    return true;
  }

  /** 칸 하나를 맡긴다(손볼 것 · 상세의 [연결]) · t 가 없으면 [AI에게 부탁하기](앱을 정하지 않은 일감). */
  async function begin(t: HubTile | null): Promise<void> {
    if (gone || !groups) return;
    if (t) { const asked = t; const now = allTiles().find((x) => x.key === asked.key); if (now) t = { ...now, label: asked.label }; }
    const way = connectWay(t || { kind: 'app' }, { aiOn: counts().ai, canDrive: !!drive });
    if (way === 'detail') { if (t) openDetail(t); return; }
    if (way === 'need-ai') { needAi(); return; }
    if (t) {
      const item = runPlan(null, [t])[0]!;
      if ((item.kind === 'db' || item.kind === 'git') && (RUN.done.has(item.key) || RUN.skipped.has(item.key))) {
        RUN.plan = RUN.plan.filter((x) => x.key !== item.key);
        RUN.done.delete(item.key); RUN.skipped.delete(item.key);
        if (RUN.sent === item.key) RUN.sent = null;
      }
      enqueue([item]);
      return;
    }
    const key = '_help';
    if (starting.has(key)) return;
    starting.add(key); helpBtn.disabled = true;
    try {
      const r = await drive!.start(null, { fromWelcome: firstRun });
      if (gone) return;
      if (!r.ai) { needAi(); return; }
      RUN.sessionId = r.sessionId;
      openSheet();
    } catch (e: any) {
      if (!gone) toast(`${HUB_COPY.openFail} — ${(e && e.message) || '알 수 없는 오류'}`, true);
    } finally { starting.delete(key); helpBtn.disabled = false; }
  }
  //  [AI에게 부탁하기] — 앱 안이면 이 화면의 창에서, 웹이면 종전대로 리브 세션으로(로그인한 AI 가 없으면 쓰는 AI 에서 하기).
  const helpElsewhere = async (): Promise<void> => {
    if (helpBtn.disabled) return;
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
  helpBtn.onclick = () => { void (drive ? begin(null) : helpElsewhere()); };

  /** 칸 상태만 다시 읽는다(AI 목록 · 열린 상세 · 세션은 건드리지 않는다). */
  let reloading = false; let again = false;
  async function reloadTiles(): Promise<void> {
    if (gone) return;
    if (reloading) { again = true; return; }
    reloading = true;
    try {
      const first = !groups;
      const [r] = await Promise.all([loadAll(), first ? hubUploadLoad().catch(() => null) : Promise.resolve(null), first ? reloadFolders() : Promise.resolve()]);
      if (gone) return;
      const hadAi = groups ? hubCounts(groups).ai : 0;
      groups = r.groups;
      if (r.hl) hl = r.hl;
      if (first) {
        const p = hubPane(wantPane, groups);
        detail = p && p !== PANE_AI ? p : null;
        paint();
        if (p === PANE_AI) { try { secAi.scrollIntoView({ block: 'start' }); } catch (_) { /* 비치명 */ } }
        //  웹에서 넘어온 칸 — 고른 채로 세우고 곧바로 시작한다(웹에서 이미 [앱에서 가져오기] 로 정했다 — 창을 다시 묻지 않는다).
        if (pendingTake.length) {
          const want = new Set(pendingTake); pendingTake = [];
          for (const t of runTiles()) if (want.has(takeToken(t)) && pickable(t)) picked.add(t.key);
          paintTiles(); paintSel();
          if (picked.size) void selGoNow({ ask: false });
        }
      } else { paintWelcome(); paintAiHead(); paintFiles(); paintTiles(); paintSel(); paintSheet(); paintQbar(); decorateAi(); syncPoll(); }
      //  예약해 둔 칸 — AI 가 막 연결됐으면 이어서 시작한다.
      if (reserved && hadAi < 1 && hubCounts(groups).ai >= 1 && picked.size) void selGoNow({ ask: false });
      if (planLive()) void advance();
    } finally {
      reloading = false;
      if (again) { again = false; void reloadTiles(); }
    }
  }

  const onFocus = (): void => { void reloadTiles(); };
  window.addEventListener('focus', onFocus);

  /* ── 처음 설정 끝내기 — [나중에 할게요] · [홈으로] 둘 다 홈으로 가서 사용 가이드 영상을 띄운다 ── */
  let finishing = false;
  async function finish(later: boolean): Promise<void> {
    if (finishing) return;
    finishing = true;
    try { await finishOnce(later); } finally { finishing = false; }
  }
  async function finishOnce(later: boolean): Promise<void> {
    if (busy) return;
    if (!later && groups && hubCounts(groups).ai === 0) {
      const ok = await confirmDialog({ title: HUB_COPY.noAiTitle, lines: [...HUB_COPY.noAiLines], confirmText: HUB_COPY.home, cancelText: 'AI 계정 연결하기' });
      if (!ok) { needAi(); return; }
    }
    if (!later && await seatFirst()) return;
    busy = true; wBtn.disabled = true; wBtn.textContent = HUB_COPY.starting;
    try {
      const w: any = await api('/api/ui/me/welcome').catch(() => null);
      const up = laterUpload(hubUploadNow(), readGateUpload(readPrior(w?.progress)?.state));
      await api('/api/ui/me/welcome', { method: 'POST', body: JSON.stringify(hubFinishBody(up)) });
      try { localStorage.setItem(OB_DONE_KEY, '1'); } catch (_) { /* 사파리 프라이빗 */ }
      try { if (state.me) { (state.me as { welcome_pending?: boolean }).welcome_pending = false; (state.me as { first_run?: boolean }).first_run = false; } } catch (_) { /* 비치명 */ }
      if (up.uploaded) startSetupWatch();
      firstRun = false;
      //  가져오는 중인 차례는 그대로 둔다 — 처음 설정이 끝나도 가져오기는 이어진다(맨 위 한 줄이 남는다).
      opts.onDone?.();
      location.hash = '#/';
      openWelcomeFilm(GUIDE_FILM, { title: HUB_COPY.guideTitle, note: HUB_COPY.guideNote });
    } catch (e: any) {
      toast(`마무리하다 막혔어요. ${(e && e.message) || '알 수 없는 오류'} — 잠시 뒤 다시 눌러 주세요.`, true);
    } finally {
      busy = false; wBtn.disabled = false;
      if (!gone) paintWelcome();
    }
  }
  wBtn.onclick = () => { void finish(wBtn.dataset.kind !== 'home'); };

  const offUpload = hubUploadOnChange(() => { if (!gone && groups) { paintFiles(); paintWelcome(); } });
  const offFolders = folders ? folders.onChange(() => { void reloadFolders(); }) : null;

  void reloadTiles();
  return {
    select,
    alive: () => !gone && root.isConnected,
    destroy(): void {
      if (gone) return; gone = true;
      window.removeEventListener('focus', onFocus);
      offUpload(); offFolders?.();
      if (poll) { window.clearInterval(poll); poll = 0; }
      dropRun();
      void aiList;
    },
  };
}
