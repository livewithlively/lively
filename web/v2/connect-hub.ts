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
//   · normal — 셸 안의 [외부 앱 연결](#/connect · #/connect/<칸>). 같은 묶음이 한 장에 차례로 선다. AI 계정도 AI 마다 칸 하나(앱 칸과 같은 모양).
//  2026-12-09(원준) — 처음 설정 2단계는 **고르는 화면**(줄을 눌러 체크 · 아래 띠 [다음] → 창 → [시작하기]). 차례(자료 정리 승인 → 고른 앱)를
//   **한 번에 하나씩** 같은 연결 세션에 맡기고, 연결하는 중의 왼쪽은 그 차례만 보인다. 연결이 끝난 줄(appLinked)은 늘 «연결 중» 보다 앞선다.
//   깃허브 · 깃랩은 코드 저장소 묶음에만 선다(앱 줄처럼 세션에 맡긴다).
//  2026-12-10(원준 · #6015) — 앱을 고르지 않고 끝내도([건너뛰기]) 자료 정리 승인이 남았으면 그 승인부터 받는다(seatFirst · 판정은 seatAtFinish).
//   종전엔 [건너뛰기] 가 곧바로 처음 설정을 끝내 «한 번 더 로그인» 을 묻지 않았다.
//  2026-12-10(원준) — 처음 설정은 **세 단계**다: 파일 올리기 → AI 계정 → 외부 앱. 파일 올리기는 종전에 웹에서 앱을 받는 동안 하던 것이다
//   («파일 올리는 것도 앱에 들어가서 시작하는 게 좋을 것 같음»). 고른 수와 «다 올라갔나» 는 hub-upload.ts 가 쥔다(화면이 걷힌 뒤에도 이어진다).
//  2026-12-10(원준) — 외부 앱 단계의 아래 띠는 [다음] **하나**다. 고른 앱이 없어도 눌린다 — 그때는 종전 [건너뛰기] 와 같은 일을 한다
//   («외부 앱 0개 연결하는 거랑 건너뛰는 거랑은 같은 작업» — 종전엔 0개면 [다음] 이 죽어 있고 [건너뛰기] 가 따로 있었다).
//  판정(무슨 줄 · 어느 단계 · 단계 단추 · [연결] 이 무엇을 하나 · 차례의 얼굴 · 끝낼 때 무엇을 보내나)은 lib/connect-hub-view.ts(순수)에 있다.
//
//  ── 지식 만들기(상민) 자리 ──
//   «외부 앱을 연결하면 딸깍으로 지식 만들기» 는 이 화면에 단추로 붙는다. 붙이는 법: registerHubAction(fn) — 앱 · 데이터 · 코드 줄마다 불려서
//   단추(또는 null)를 돌려준다(AI 계정 줄에는 붙지 않는다 — 그 줄은 mountAiList 가 그린다). 여기서는 자리만 열어 두고 아무것도 그리지 않는다.
import { api, closeOverlay, el, hasScope, openOverlay, state, toast } from '../core.js';
import { confirmDialog, skeleton } from '../ui-primitives.js';
import { svcTile } from '../svc-icons.js';
import { AI_BRAND, AI_LOGO } from '../lib/ai-logos.js';
import { HEADLESS_INLINE } from '../lib/ai-login-inline.js';
import { rowView } from '../lib/connect-routes-view.js';
import { laterUpload, readGateUpload, readPrior } from '../lib/app-gate-rules.js';
import {
  appLinked, connectWay, dataKindOf, detailHandsOff, DATA_GROUP_LABEL, firstStage, hubApps, hubCounts, hubFinishBody, hubLink, hubPane, hubSteps, hubTiles, hubView, nextStage, pickable, planFaces, planItemDone, planSay,
  rowFace, runBoard, runHead, runNotice, runPlan, seatAtFinish, seatFor, stageAction, SEAT_SUB,
  PANE_AI, PANE_DB, PANE_GIT, type HubGroups, type HubStage, type HubTile, type PlanItem, type RunFace, type StepState,
} from '../lib/connect-hub-view.js';
import { loadConnectStatus } from './connect-routes.js';
import { loadMyApps, renderConnectApp, renderConnectData } from './connect.js';
import { openConnectSession, ownAiStepsHtml, wireOwnAiSteps } from './connect-own-ai.js';
import { mountAiList, visibleAiRows, type AiAccountRow } from './onboarding-ai.js';
import { clearWelcomeDeferred, markWelcomeSeen, OB_COPY, OB_DONE_KEY, onboardingDone } from './onboarding.js';
import { startSetupWatch } from './setup-watch.js';
import { hubUploadAdd, hubUploadLine, hubUploadLoad, hubUploadNow, hubUploadOnChange } from './hub-upload.js';
import { upDirSupported, upDropZone, upFromInput, type UpItem } from '../projects/files-upload.js';

/** 연결을 세션에 맡기는 데 필요한 것 — 셸이 준다(세션 화면 · 웹 칸은 셸의 부품이다). */
export interface HubDrive {
  /** 연결 세션에 말을 맡긴다(text 가 null 이면 «외부 앱 연결» 일감). 로그인한 AI 가 없으면 ai:false. 실패는 던진다. */
  start(text: string | null, o: { fromWelcome: boolean }): Promise<{ ai: true; sessionId: string } | { ai: false }>;
  /** 그 세션의 화면을 세운다. moved — 세션이 되살아나 id 가 바뀌었다(이 화면이 새 id 로 다시 세운다). */
  session(host: HTMLElement, sessionId: string, moved: (sessionId: string) => void): { destroy(): void } | null;
  /** 그 세션의 AI 가 조작하는 브라우저를 세운다. handoff — 브라우저가 사람에게 넘긴 동안 true. */
  browser(host: HTMLElement, sessionId: string, handoff: (on: boolean) => void): { destroy(): void } | null;
  /** 그 세션이 아직 있나 — 모르면 null. 화면을 새로 세울 때 사라진 세션의 차례를 걷는 데 쓴다. */
  exists?(sessionId: string): boolean | null;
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

/**
 * 맡긴 차례 — 화면을 다시 세워도(탭을 오가도) 남는다(페이지 메모리에만 — 새로 고치면 비고, 워크스페이스를 바꾸면 페이지가 새로 뜬다).
 *  plan — 차례 칸(자료 정리 승인 · 고른 앱)  done — 끝난 칸(한 번 끝나면 되돌리지 않는다)  skipped — 사람이 건너뛴 칸
 *  sent — 마지막으로 말을 넣은 칸(한 번에 하나 — 그 칸이 끝나야 다음 칸에 말을 넣는다)  note — 칸이 넘어갈 때의 한 줄.
 *  ★ 다 끝난 차례 · 사라진 세션의 차례는 새 화면에 가져가지 않는다(2026-12-09 — 처음 설정에서 남은 «연결 중» 이 평상시 화면에 남았다).
 */
const RUN: { sessionId: string | null; plan: PlanItem[]; done: Set<string>; skipped: Set<string>; sent: string | null; note: string } =
  { sessionId: null, plan: [], done: new Set(), skipped: new Set(), sent: null, note: '' };
const resetPlan = (): void => { RUN.plan = []; RUN.done.clear(); RUN.skipped.clear(); RUN.sent = null; RUN.note = ''; };
/** 차례를 비운다(시험 · 로그아웃 · 처음 설정을 끝냄). */
export function resetHubRun(): void { RUN.sessionId = null; resetPlan(); }
/** 차례가 있고 전부 끝났나(끝 · 건너뜀). */
const planOver = (): boolean => RUN.plan.length > 0 && RUN.plan.every((i) => RUN.done.has(i.key) || RUN.skipped.has(i.key));
/** 아직 도는 차례가 있나. */
const planLive = (): boolean => RUN.plan.length > 0 && !planOver();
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
  //  처음 설정 1단계 — 파일 올리기(2026-12-10 원준). 안 해도 된다.
  sFiles: '파일 올리기',
  filesTitle: '회사 자료를 올려 주세요',
  filesHelp: '올린 자료는 AI가 지식으로 정리합니다. 지금 안 해도 됩니다.',
  filesDrop: '파일이나 폴더를 끌어다 놓으세요', filesPick: '파일 고르기', dirPick: '폴더 고르기',
  filesNone: '올릴 파일을 찾지 못했습니다.',
  appsTitle: '외부 앱을 연결해 주세요',
  appsHelp: '연결한 앱의 자료를 라이블리가 모아 옵니다. 지금 안 해도 됩니다.',
  next: '다음', skip: '건너뛰기',
  help: '연결 도와줘', back: '목록으로',
  doing: '연결 중', queued: '다음 차례', turn: '내 차례', wait: '대기', stepDone: '완료', stepSkip: '건너뜀',
  //  처음 설정 2단계 — 고르기(2026-12-09 원준 «타일을 누르면 체크 · 아래에 [다음]»)
  pickNone: '연결할 앱을 골라 주세요', pickN: '개 골랐어요',
  //  [다음] 을 누르면 뜨는 창 — 짧게, 할 일만.
  mTitle: '차례로 연결해요', mCancel: '취소', mGo: '시작하기',
  //  (#6015) 앱을 고르지 않고 끝내려는데 자료 정리 승인이 남았을 때의 창 제목 — 번호 셋은 같은 것을 쓴다.
  mSeatOnly: '자료 정리 승인이 남았어요',
  //  2026-12-09 원준 — 아직 화면에 없는 «오른쪽 브라우저» 를 있는 것처럼 말하지 않는다(어디에 열리는지를 먼저 말한다). 꾸미는 말 없이 할 일만.
  mSeat: '에 한 번 더 로그인해 주세요', mSeatD: '워크스페이스 관리에 필요해요.',
  mDrive: 'AI가 페이지를 열고 직접 화면을 조작해요', mDriveD: '시작하면 오른쪽에 브라우저가 열려요.',
  mSign: '로그인은 직접 해 주셔야 해요', mSignD: '브라우저 위쪽에 요청이 뜨면 거기서 로그인해 주세요.',
  //  연결하는 중 — 왼쪽 차례
  planLabel: '연결 차례', allDone: '모두 연결했어요', allOver: '모두 끝났어요', seatChip: '자료 정리',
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

/** 창의 그림 셋 — 열쇠(승인) · 화살표(AI 가 움직인다) · 브라우저 창 위쪽(로그인 요청). 글자색을 따른다. */
const M_ICON = {
  key: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="15" r="4"/><path d="M10.9 12.1 19 4"/><path d="m16 7 2.5 2.5"/><path d="m13.5 9.5 2 2"/></svg>',
  drive: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 3.5 18.5 10l-5.8 1.9L10.6 18z"/><path d="m13 12.5 5 5"/></svg>',
  sign: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 9h18"/><path d="M9.5 13.5h5"/><path d="M12 16v-5"/></svg>',
} as const;
const CHECK_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg>';

/** AI 로고 타일 — 앱 로고 타일(svcTile)과 같은 칸 모양. */
function aiTile(harness: string): HTMLElement {
  const n = el('span', { class: 'svc-tile cnh-ai-tile', 'data-ai': harness }) as HTMLElement;
  n.innerHTML = AI_LOGO[harness] || '';
  return n;
}
/** 차례 칸의 그림 — 승인 칸은 그 AI 의 로고, 앱 칸은 그 앱의 로고. */
function planIcon(it: PlanItem, on: boolean): HTMLElement {
  return it.kind === 'seat' ? aiTile(it.icon) : svcTile(it.icon, it.label, on) as HTMLElement;
}

/** 줄의 그림 — 전부 그 서비스의 로고 타일이다(앱 · 깃허브 · 깃랩 · Git · PostgreSQL · MySQL). */
function tileIcon(t: HubTile): HTMLElement {
  return svcTile(t.icon || t.label, t.label, t.tone !== 'soon' && t.tone !== 'err') as HTMLElement;
}

/** 자리에 없을 때 자료 정리용 AI 승인 현황 — needed: 이 서버가 그 승인을 따로 요구하나 · ok: 승인이 저장된 AI(하네스 키). */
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
    //  승인 현황(GET /api/ui/me/headless — onboarding-ai.ts loadHeadless 와 같은 읽기). 못 읽으면 null(차례에 승인 칸을 두지 않는다).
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

export function renderConnectHub(host: HTMLElement, opts: HubOpts): Hub {
  const onb = opts.mode === 'onboarding';
  const drive = opts.drive || null;
  let gone = false;
  let groups: HubGroups | null = null;
  /** 자료 정리 승인 현황 — 차례의 승인 칸 · AI 줄의 «자료 정리» 표시. */
  let hl: HlState | null = null;
  /** 처음 설정의 지금 단계 — 처음엔 파일 올리기다(이미 올린 사람은 AI 계정 — 첫 읽기에서 정한다). 평상시에는 쓰지 않는다(묶음이 한 장에 다 선다). */
  let stage: HubStage = onb ? 'files' : 'ai';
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
  let busy = false;
  /** 맡기는 중([연결 도와줘] — 두 번 맡기지 않는다). */
  const starting = new Set<string>();
  /** 브라우저가 사람에게 넘긴 동안. */
  let handoff = false;
  /** 지금 서 있는 세션 화면 · 브라우저 — 그 세션 id 로 한 번만 세운다. */
  let stood: { sid: string; term: { destroy(): void } | null; web: { destroy(): void } | null } | null = null;
  let poll = 0;
  /** 처음 설정 2단계에서 고른 줄(누른 차례). */
  const picked = new Set<string>();
  /** 차례 칸에 말을 넣는 중(한 번에 하나). */
  let sending = false;
  let modalOpen = false;
  /** (#6015) 끝내기 전에 자료 정리 승인을 한 번 맡겼다 — 세션을 못 열었어도 다시 묻지 않는다(사람이 갇히지 않게). */
  let seatTried = false;

  //  ★ 지난 화면이 남긴 차례 — 다 끝났거나 세션이 사라졌으면 가져오지 않는다(평상시 화면에 «연결 중» 이 남지 않게).
  if (planOver() || (RUN.sessionId && drive?.exists?.(RUN.sessionId) === false)) resetHubRun();

  /* ── 뼈대 ── */
  const head = (title: string, help: string | null, big: boolean): HTMLElement =>
    el('div', { class: 'cnh-sec-h' + (big ? ' cnh-sec-h-big' : '') },
      el(big ? 'h1' : 'h2', { class: 'cnh-sec-t', tabindex: '-1', text: title }),
      help ? el('p', { class: 'cnh-sec-d', text: help }) : null) as HTMLElement;

  const aiHost = el('div', { class: 'ob-opt-cards ob-ai', id: 'cnhAiList' }, el('p', { class: 'ob-q-help', text: '이 서버에서 쓸 수 있는 AI를 보고 있어요.' })) as HTMLElement;
  const appRows = el('div', { class: 'cnh-rows' }) as HTMLElement;
  const codeRows = el('div', { class: 'cnh-rows' }) as HTMLElement;
  const dbRows = el('div', { class: 'cnh-rows' }) as HTMLElement;
  //  줄 · 로그인 칸은 처음 설정 · [AI 계정 연결]과 같은 것이다(onboarding-ai.ts). 그 글자 · 색 토큰은 .ob-root 에 걸려 있다.
  //  평상시에는 같은 줄을 외부 앱 줄과 같은 칸 모양으로 입힌다(57-connect-hub.css .cnh-normal .cnh-ai — 2026-12-09 원준 «AI 계정 영역이 앱 타일과 다르게 생겼다»).
  //  처음 설정 1단계 — 파일 올리기(2026-12-10 원준). 끌어다 놓는 자리 하나와 고르기 단추. 고르면 곧바로 올라가기 시작한다(기다리지 않는다 — bg-upload).
  const upStat = el('p', { class: 'cnh-up-stat', role: 'status', 'aria-live': 'polite' }) as HTMLElement;
  const takeFiles = (items: UpItem[]): void => {
    if (gone) return;
    const n = hubUploadAdd(items.map((u) => ({ file: u.file as File, rel: u.rel })));
    if (!n) toast(HUB_COPY.filesNone);
  };
  const pickFiles = (dir: boolean): void => {
    const inp = document.createElement('input');
    inp.type = 'file'; inp.multiple = true; inp.hidden = true;
    if (dir) inp.setAttribute('webkitdirectory', '');
    inp.addEventListener('change', () => { takeFiles(upFromInput(inp)); inp.remove(); });
    inp.addEventListener('cancel', () => inp.remove());   // 고르지 않고 닫았다 — 입력 칸을 남기지 않는다
    document.body.append(inp); inp.click();
  };
  const upDrop = el('div', { class: 'cnh-up-drop' },
    el('p', { class: 'cnh-up-hint', text: HUB_COPY.filesDrop }),
    el('div', { class: 'cnh-up-btns' },
      el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: HUB_COPY.filesPick, 'data-up': 'files', onclick: () => pickFiles(false) }),
      upDirSupported() ? el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: HUB_COPY.dirPick, 'data-up': 'dir', onclick: () => pickFiles(true) }) : null)) as HTMLElement;
  const secFiles = onb ? el('section', { class: 'cnh-sec cnh-files', 'data-sec': 'files' },
    head(HUB_COPY.filesTitle, HUB_COPY.filesHelp, true), upDrop, upStat) as HTMLElement : null;
  if (secFiles) { secFiles.hidden = true; upDropZone(upDrop, upDrop, (items) => takeFiles(items)); }
  const secAi = el('section', { class: 'cnh-sec', 'data-sec': 'ai' },
    head(onb ? OB_COPY.aiTitle : HUB_COPY.sAi, onb ? OB_COPY.aiHelp : null, onb),
    el('div', { class: 'ob-root cnh-ai' }, aiHost)) as HTMLElement;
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
  //  연결하는 중의 왼쪽 — 차례 칸만(고른 것만 · 위에서 아래로). 차례가 없으면(앱을 정하지 않은 [연결 도와줘]) 묶음 띠가 선다.
  const planHost = el('section', { class: 'cnh-plan', 'aria-label': HUB_COPY.planLabel }) as HTMLElement;
  planHost.hidden = true;
  const loading = el('div', { class: 'v2-center cnh-loading' }, skeleton('연결 상태를 불러오는 중')) as HTMLElement;
  const listHost = el('div', { class: 'cnh-list' }, el('div', { class: 'cnh-col' }, loading, planHost, secFiles, secAi, stageHead, secApps, secCode, secDb)) as HTMLElement;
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
  //  외부 앱 단계의 아래 띠 — 고른 수 · [다음]. 고른 것이 없어도 눌린다(그때는 끝내기 — 남은 자료 정리 승인이 있으면 그 창이 먼저다). 세션에 맡길 길이 있을 때만(앱 안) 선다.
  const pickN = el('span', { class: 'cnh-pick-n', role: 'status', 'aria-live': 'polite' }) as HTMLElement;
  const pickNext = el('button', { class: 'btn btn-primary cnh-pick-next', type: 'button', text: HUB_COPY.next }) as HTMLButtonElement;
  const pickBar = onb && drive ? el('div', { class: 'cnh-pickbar' }, pickN, el('div', { class: 'cnh-pick-a' }, pickNext)) as HTMLElement : null;
  if (pickBar) pickBar.hidden = true;
  const root = el('div', { class: 'cnh cnh-' + opts.mode, 'data-mode': opts.mode, 'data-view': 'list' },
    el('header', { class: 'cnh-top' },
      onb ? stepsHost : el('h1', { class: 'cnh-title', text: HUB_COPY.title }),
      el('div', { class: 'cnh-top-a' }, helpBtn, backBtn, actBtn)),
    body, pickBar) as HTMLElement;
  host.replaceChildren(root);
  if (onb) {
    //  이 화면이 떴다 = 처음 설정을 «보여줬다» · 사람이 다시 열었다(미룸 해제) — 종전 처음 설정과 같은 표식을 남긴다(#2171 · #2232).
    markWelcomeSeen();
    clearWelcomeDeferred();
    //  앱 안에서 열렸다 — 브라우저 탭(앱 문 모달)이 이 값을 본다. 실패해도 삼킨다.
    if ((window as unknown as { livelyDesktop?: unknown }).livelyDesktop) void api('/api/ui/me/liv-profile', { method: 'POST', body: JSON.stringify({ desktop_seen: true }) }).catch(() => { /* 비치명 */ });
    try { if (state.me && !onboardingDone()) (state.me as { welcome_pending?: boolean }).welcome_pending = true; } catch (_) { /* 비치명 */ }
  }

  const counts = (): { ai: number; apps: number; data: number; files: number } => ({ ...(groups ? hubCounts(groups) : { ai: 0, apps: 0, data: 0 }), files: hubUploadNow().uploaded });
  /** 차례가 볼 줄(외부 앱 · 코드 저장소). */
  const runTiles = (): HubTile[] => (groups ? [...groups.apps, ...groups.code] : []);
  /** 고르는 화면인가 — 처음 설정 2단계 목록 · 세션에 맡길 길이 있음 · 도는 차례가 없음. */
  const pickMode = (): boolean => onb && !!drive && stage === 'apps' && view === 'list' && !planLive();
  /** 고른 줄 — 누른 차례 그대로, 지금도 고를 수 있는 것만. */
  const pickedTiles = (): HubTile[] => {
    const all = runTiles();
    return [...picked].map((k) => all.find((t) => t.key === k)).filter((t): t is HubTile => !!t && pickable(t));
  };
  /** 끝난 칸을 적는다(한 번 끝나면 되돌리지 않는다). */
  const syncDone = (): void => {
    const tiles = runTiles();
    for (const it of RUN.plan) if (!RUN.done.has(it.key) && planItemDone(it, tiles, hl)) RUN.done.add(it.key);
  };
  const board = () => runBoard(RUN.plan, { done: (k) => RUN.done.has(k), skipped: (k) => RUN.skipped.has(k), sent: RUN.sent, handoff });

  /* ── 머리: 단계 표시 · 단계 단추(처음 설정) · [연결 도와줘] · [목록으로](평상시) ── */
  const paintTop = (): void => {
    if (helpBtn) helpBtn.hidden = !groups || view !== 'list';
    if (backBtn) backBtn.hidden = view === 'list';
    paintPick();
    if (!stepsHost || !actBtn) return;
    const n = counts();
    stepsHost.replaceChildren(...hubSteps(stage, n).map((s, i) =>
      el('li', { class: 'cnh-step' + (s.current ? ' cnh-step-on' : '') + (s.done ? ' cnh-step-done' : '') },
        el('button', { type: 'button', class: 'cnh-step-b', 'data-stage': s.stage, 'aria-current': s.current ? 'step' : null, onclick: () => go(s.stage) },
          el('span', { class: 'cnh-step-n', 'aria-hidden': 'true', text: s.done ? '✓' : String(i + 1) }),
          el('span', { class: 'cnh-step-t', text: s.stage === 'files' ? HUB_COPY.sFiles : s.stage === 'ai' ? HUB_COPY.sAi : HUB_COPY.sApps })))));
    if (busy) return;   // 끝내는 중 — 단추 글(준비하고 있어요…)을 덮지 않는다
    const a = stageAction(stage, n.ai, n.files);
    //  고르는 화면에서는 아래 띠가 단계를 넘긴다(머리 단추를 걷는다). 차례가 도는 동안의 끝내기 단추는 흐리게 — 차례가 주인공이다.
    actBtn.hidden = !groups || pickMode();
    actBtn.className = 'btn cnh-act ' + (a.primary && !(view === 'run' && planLive()) ? 'btn-primary' : 'btn-ghost');
    actBtn.dataset.kind = a.kind;
    actBtn.textContent = a.kind === 'finish' ? HUB_COPY.start : a.kind === 'next' ? HUB_COPY.next : HUB_COPY.skip;
  };
  /** 아래 띠 — 고른 수 · [다음](고른 것이 없어도 눌린다 — 그때는 끝내기다). */
  function paintPick(): void {
    if (!pickBar) return;
    const on = !!groups && pickMode();
    pickBar.hidden = !on;
    root.classList.toggle('cnh-picking', on);
    if (!on) return;
    const n = pickedTiles().length;
    pickN.textContent = n ? `${n}${HUB_COPY.pickN}` : HUB_COPY.pickNone;
    pickNext.disabled = modalOpen || busy;
    pickNext.textContent = busy ? HUB_COPY.starting : HUB_COPY.next;
  }

  /* ── 줄 ── */
  const openDetail = (t: HubTile): void => {
    if (!t.pane) return;
    detailRow = t.key;
    if (onb) select(t.pane); else { location.hash = '#/connect/' + encodeURIComponent(t.pane); select(t.pane); }
    paintRows();
  };
  //  고르는 화면의 줄 — 줄 전체가 체크 칸이다(누르면 고름 · 다시 누르면 풂). 오른쪽 끝에 체크 표시.
  const pickNode = (t: HubTile): HTMLElement => {
    const on = picked.has(t.key);
    const f = rowFace(t);
    const chk = el('span', { class: 'cnh-chk', 'aria-hidden': 'true' }) as HTMLElement;
    chk.innerHTML = CHECK_SVG;
    return el('div', { class: 'cnh-row cnh-row-pick', 'data-key': t.key, 'data-tone': t.tone, 'data-picked': on ? 'true' : 'false', title: t.label },
      el('button', { class: 'cnh-row-main', type: 'button', role: 'checkbox', 'aria-checked': on ? 'true' : 'false',
        onclick: () => { if (picked.has(t.key)) picked.delete(t.key); else picked.add(t.key); paintRows(); paintPick(); } },
        tileIcon(t),
        el('span', { class: 'cnh-row-txt' }, el('span', { class: 'cnh-row-nm', text: t.label }), f.sub ? el('span', { class: 'cnh-row-sub', text: f.sub }) : null),
        chk)) as HTMLElement;
  };
  //  줄 하나 = 누를 곳 둘: 이름 쪽(그 줄의 상세) · 오른쪽 끝(지금 할 일 — [연결] 은 세션에 맡긴다). 평상시의 이름 쪽은 주소를 가진 링크다.
  const rowNode = (t: HubTile, run: RunFace | undefined, cur: boolean): HTMLElement => {
    if (pickMode() && pickable(t)) return pickNode(t);
    const f = rowFace(t);
    const inner = [tileIcon(t),
      el('span', { class: 'cnh-row-txt' }, el('span', { class: 'cnh-row-nm', text: t.label }), f.sub ? el('span', { class: 'cnh-row-sub', text: f.sub }) : null)];
    //  못 읽은 묶음의 줄(pane 없음)은 누를 곳이 없다 — 글만.
    const main = !t.pane ? el('div', { class: 'cnh-row-main' }, ...inner)
      : onb ? el('button', { class: 'cnh-row-main', type: 'button', onclick: () => { detailRow = t.key; select(t.pane); paintRows(); } }, ...inner)
        : el('a', { class: 'cnh-row-main', href: '#/connect/' + encodeURIComponent(t.pane), onclick: () => { detailRow = t.key; if (view === 'detail' && detail === t.pane) paintRows(); } }, ...inner);
    let act: HTMLElement | null = null;
    //  ★ 연결됨이 늘 앞선다 — 연결된 줄에는 차례 얼굴을 달지 않는다(planFaces 가 이미 거른다 · 여기서 한 번 더).
    if (run && !t.linked && t.tone !== 'on') {
      act = el('button', { class: 'cnh-row-run', type: 'button', 'data-run': run, onclick: () => showRun() },
        run === 'doing' ? el('span', { class: 'cnh-spin', 'aria-hidden': 'true' }) : null,
        el('span', { text: run === 'doing' ? HUB_COPY.doing : run === 'turn' ? HUB_COPY.turn : HUB_COPY.queued })) as HTMLElement;
    } else if (f.kind === 'go' || f.kind === 'warn') {
      //  고르는 화면에서 고를 수 없는 앱 줄의 단추(확인 필요)는 세션을 바로 열지 않고 그 상세를 연다 — 세션은 [다음] 의 창을 거쳐서만 연다.
      const b = el('button', { class: f.kind === 'go' ? 'btn btn-sm cnh-row-go' : 'cnh-row-go cnh-row-warn', type: 'button', 'data-act': f.kind, text: f.act,
        onclick: () => { if (pickMode() && t.kind === 'app') openDetail(t); else void begin(t); } }) as HTMLButtonElement;
      b.disabled = starting.has(t.key);
      act = b;
    } else if (f.kind === 'ok') {
      act = el('span', { class: 'cnh-row-act cnh-row-ok' }, el('span', { 'aria-hidden': 'true', text: '✓ ' }), f.act) as HTMLElement;
    }
    const extra = hubActions.map((fn) => { try { return fn(t); } catch (_) { return null; } }).filter(Boolean) as HTMLElement[];
    return el('div', { class: 'cnh-row', 'data-key': t.key, 'data-tone': t.tone, 'aria-current': cur ? 'true' : null, title: t.label },
      main, act, extra.length ? el('div', { class: 'cnh-row-acts' }, ...extra) : null) as HTMLElement;
  };
  function paintRows(): void {
    if (!groups) return;
    const b = board();
    const faces = planFaces(b.steps, runTiles());
    //  지금 줄 — 상세면 그 상세를 연 줄(코드 저장소 · 데이터베이스는 여러 줄이 한 상세를 연다: 누른 줄, 모르면 그 묶음의 첫 줄), 연결하는 중이면 지금 차례.
    const all = [...groups.apps, ...groups.code, ...groups.db];
    const curKey = view === 'run' ? (b.cur?.key ?? null)
      : view === 'detail' ? ((all.find((t) => t.key === detailRow && t.pane === detail) ?? all.find((t) => !!t.pane && t.pane === detail))?.key ?? null)
        : null;
    const cur = (t: HubTile): boolean => t.key === curKey;
    appRows.replaceChildren(...(groups.apps.length ? groups.apps.map((t) => rowNode(t, faces[t.key], cur(t))) : [el('p', { class: 'cnh-empty', text: HUB_COPY.noApps })]));
    codeRows.replaceChildren(...groups.code.map((t) => rowNode(t, faces[t.key], cur(t))));
    dbRows.replaceChildren(...groups.db.map((t) => rowNode(t, undefined, cur(t))));
  }

  /* ── 연결하는 중의 왼쪽 — 차례 ── */
  const STEP_WORD: Record<StepState, string> = { done: HUB_COPY.stepDone, skip: HUB_COPY.stepSkip, doing: HUB_COPY.doing, turn: HUB_COPY.turn, wait: HUB_COPY.wait };
  function paintPlan(): void {
    const on = !!groups && view === 'run' && RUN.plan.length > 0;
    planHost.hidden = !on;
    if (!on) { planHost.replaceChildren(); return; }
    const b = board();
    const allOk = b.steps.every((s) => s.state === 'done');
    const pct = b.total ? Math.round((b.doneN / b.total) * 100) : 0;
    const bar = el('div', { class: 'cnh-plan-bar', 'aria-hidden': 'true' }, el('i', { style: `width:${pct}%` }));
    const items = b.steps.map((s, i) => {
      const it = s.item;
      const now = s.state === 'doing' || s.state === 'turn';
      const dot = el('span', { class: 'cnh-plan-dot', 'aria-hidden': 'true' }) as HTMLElement;
      if (s.state === 'done') dot.innerHTML = CHECK_SVG;
      else if (s.state === 'doing') dot.append(el('span', { class: 'cnh-spin' }));
      else dot.textContent = s.state === 'skip' ? '–' : String(i + 1);
      const sub = (it.kind === 'seat' ? SEAT_SUB + ' · ' : '') + STEP_WORD[s.state];
      return el('li', { class: 'cnh-plan-i', 'data-key': it.key, 'data-state': s.state, 'aria-current': now ? 'step' : null },
        dot, planIcon(it, s.state !== 'wait' && s.state !== 'skip'),
        el('span', { class: 'cnh-plan-txt' }, el('span', { class: 'cnh-plan-nm', text: it.label }), el('span', { class: 'cnh-plan-sub', text: sub })),
        now ? el('button', { class: 'cnh-plan-skip', type: 'button', text: HUB_COPY.skip, onclick: () => skipCur() }) : null);
    });
    const end = b.finished
      ? el('div', { class: 'cnh-plan-end' },
        el('p', { class: 'cnh-plan-end-t' }, el('span', { class: 'cnh-plan-end-ic', 'aria-hidden': 'true' }), allOk ? HUB_COPY.allDone : HUB_COPY.allOver),
        onb ? el('button', { class: 'btn btn-primary cnh-plan-fin', type: 'button', text: HUB_COPY.start, onclick: () => { void finish(); } })
          : el('button', { class: 'btn btn-ghost btn-sm cnh-plan-fin', type: 'button', text: HUB_COPY.back, onclick: () => back() }))
      : null;
    if (end) (end.querySelector('.cnh-plan-end-ic') as HTMLElement).innerHTML = CHECK_SVG;
    //  replaceChildren 은 null 을 글자 «null» 로 넣는다 — 빈 칸은 걸러서 넘긴다.
    planHost.replaceChildren(...[
      el('div', { class: 'cnh-plan-h' }, el('p', { class: 'cnh-plan-t', text: runHead(b.doneN, b.total) }), bar),
      RUN.note && !b.finished ? el('p', { class: 'cnh-plan-note', role: 'status', text: RUN.note }) : null,
      el('ol', { class: 'cnh-plan-list' }, ...items),
      end,
    ].filter((x): x is HTMLElement => !!x));
  }

  /* ── AI 계정 묶음 ── */
  //  평상시 — AI 마다 칸 하나(외부 앱 칸과 같은 모양 · 접지 않는다). 자료 정리 승인이 저장된 AI 에는 작은 표 «자료 정리».
  //   줄 · [연결] 은 mountAiList 가 그린 그대로다(로그인 칸 · 계정 만들기가 그대로 돈다) — 여기서는 표만 붙인다.
  const decorateAi = (): void => {
    if (onb || !groups) return;
    for (const w of Array.from(aiHost.querySelectorAll<HTMLElement>('.ob-ai-item'))) {
      const name = w.querySelector('.ob-oc-t')?.textContent?.trim() || '';
      const t = groups.ai.find((x) => x.label === name);
      if (t) w.dataset.key = t.key;
      const txt = w.querySelector('.ob-ai-txt');
      if (!txt) continue;
      txt.querySelector('.cnh-ai-chips')?.remove();
      if (t && t.tone === 'on' && hl?.ok.includes(t.icon)) {
        txt.append(el('span', { class: 'cnh-ai-chips' }, el('span', { class: 'cnh-ai-chip', text: HUB_COPY.seatChip })));
      }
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

  /* ── 상세 ── */
  const paintDetail = (): void => {
    const want = view === 'detail' ? detail : null;
    if (painted === want) return;
    painted = want;
    detailHost.replaceChildren();
    if (!want) return;
    const box = el('div', { class: 'cnh-detail' }) as HTMLElement;
    detailHost.append(box);
    //  (#5999) 상세의 [연결] 도 세션에 맡긴다 — 맡길 수 있을 때만 길을 건넨다(없으면 상세가 종전의 직접 연결을 한다).
    //   어느 줄에서 열었는지 알면 그 줄을, 모르면(주소로 바로 열었다) 그 칸의 첫 줄을 맡긴다. 연결할 줄이 없으면 건네지 않는다.
    //   ★ 줄은 **누를 때** 다시 찾는다 — 상세는 줄이 바뀌어도 다시 그리지 않아(painted), 그릴 때의 줄을 쥐고 있으면 옛 글로 맡기게 된다.
    //   처음 설정에서는 건네지 않는다(detailHandsOff).
    const all = (): HubTile[] => (groups ? [...groups.apps, ...groups.code, ...groups.db] : []);
    const named = all().find((t) => t.pane === want && t.key === detailRow) || null;
    const first = named || all().find((t) => t.pane === want) || null;
    const ai = first && detailHandsOff(first, { aiOn: counts().ai, canDrive: !!drive, onboarding: onb })
      ? { label: first.label, connect: () => {
        const now = all().find((t) => t.key === first.key) || first;
        //  어느 줄에서 열었는지 모르는 데이터 상세(주소로 바로 열었다)는 그 묶음 이름으로 맡긴다 — 첫 줄의 이름(깃허브)으로 좁히지 않는다.
        const dk = dataKindOf(now);
        void begin(!named && dk ? { ...now, label: DATA_GROUP_LABEL[dk] } : now);
      } } : null;
    void (want === PANE_GIT || want === PANE_DB ? renderConnectData(box, want, { ai }) : renderConnectApp(box, want, { ai }));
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
    try { web = drive.browser(webHost, sid, (on) => { if (gone || handoff === !!on) return; handoff = !!on; paintRows(); paintPlan(); }); }
    catch (e) { console.warn('[connect-hub] 브라우저를 세우지 못했다', e); }
    webHost.hidden = !web;
    stood = { sid, term, web };
  };
  //  차례가 도는 동안에는 묻지 않아도 줄 상태를 다시 읽는다(칸이 끝나면 ✓ 가 되고 다음 칸에 말이 간다). 다 끝나면 멈춘다.
  function syncPoll(): void {
    const want = !gone && !!drive && planLive();
    if (want && !poll) poll = window.setInterval(() => { void reloadTiles(); }, HUB_POLL_MS);
    else if (!want && poll) { window.clearInterval(poll); poll = 0; }
  }

  /** 지금 상태대로 보인다 — 묶음 · AI 목록 · 세션 · 브라우저는 다시 만들지 않고 보이고 숨기기만 한다. */
  function paint(): void {
    if (!groups) return;
    const side = view !== 'list';
    const planOn = view === 'run' && RUN.plan.length > 0;
    loading.hidden = true;
    root.dataset.stage = stage; root.dataset.view = view;
    //  띠(상세 · 연결하는 중)에는 앱 · 데이터 묶음만 선다. 처음 설정의 띠는 늘 둘째 단계다. 차례가 있는 연결하는 중은 차례만 선다.
    if (secFiles) secFiles.hidden = side || stage !== 'files';
    if (secFiles && !secFiles.hidden) upStat.textContent = hubUploadLine();
    secAi.hidden = side || (onb && stage !== 'ai');
    if (stageHead) stageHead.hidden = side || stage !== 'apps';   // 띠(상세 · 연결하는 중)에서는 묶음 머리만 남긴다
    secApps.hidden = planOn || (onb && stage !== 'apps');
    secCode.hidden = planOn || (onb && stage !== 'apps');
    secDb.hidden = planOn || (onb && stage !== 'apps') || !groups.db.length;
    sideHost.hidden = !side; detailHost.hidden = view !== 'detail'; runHost.hidden = view !== 'run';
    if (!secAi.hidden) ensureAi();
    //  세션 화면 · 브라우저는 연결하는 중에만 서 있다(브라우저 층은 자리가 보일 때만 그 위에 겹친다).
    if (view === 'run') ensureRun(); else dropRun();
    paintTop(); paintRows(); paintPlan(); paintDetail(); decorateAi(); syncPoll();
  }

  /** 단계를 옮긴다(처음 설정) — 상세 · 연결하는 중을 닫고 그 단계의 목록을 맨 위부터 보인다. */
  function go(next: HubStage): void {
    if (gone || !groups) return;
    const moved = next !== stage || view !== 'list';
    stage = next; view = 'list'; detail = null; wantPane = null;
    paint();
    if (!moved) return;
    listHost.scrollTop = 0;
    const t = (next === 'files' && secFiles ? secFiles : next === 'ai' ? secAi : (stageHead ?? secApps)).querySelector<HTMLElement>('.cnh-sec-t');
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
    //  평상시의 AI 계정 주소(#/connect/_ai) — 같은 장의 그 묶음으로 데려간다.
    if (!onb && !detail && next === PANE_AI) { try { secAi.scrollIntoView({ block: 'start' }); } catch (_) { /* 비치명 */ } }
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
    wantPane = null; view = 'list'; detail = null;
    paint();
    try { secAi.scrollIntoView({ block: 'start' }); } catch (_) { /* 비치명 */ }
  };

  /**
   * 차례를 한 걸음 민다 — 한 번에 하나만 맡긴다(2026-12-09 원준 «하나씩 · 끝나면 다음»).
   *  끝난 칸을 적고, 지금 칸에 아직 말을 안 넣었으면 그 칸의 말을 같은 연결 세션에 넣는다. 앞 칸이 끝나 넘어갈 때는 한 줄 알림을 남긴다.
   *  차례의 첫 말이 들어가면 화면이 연결하는 중이 된다. 첫 말이 실패하면 차례를 걷는다(줄은 다시 [연결] · 고른 것은 그대로).
   */
  async function advance(): Promise<void> {
    if (gone || !groups || sending || !drive) return;
    syncDone();
    const b = board();
    if (!b.send) {
      if (b.finished) RUN.note = '';
      paintRows(); paintPlan(); paintTop(); syncPoll();
      return;
    }
    const it = b.send;
    const was = RUN.sent;
    const first = was === null;
    if (b.prev) RUN.note = runNotice(b.prev, !RUN.done.has(b.prev.key), it);
    RUN.sent = it.key; sending = true;
    paintRows(); paintPlan();
    try {
      const r = await drive.start(planSay(it), { fromWelcome: onb });
      if (gone) return;
      if (!r.ai) { resetPlan(); needAi(); return; }
      RUN.sessionId = r.sessionId;
      if (first) { picked.clear(); showRun(); }
    } catch (e: any) {
      if (gone) return;
      toast(`${HUB_COPY.openFail} — ${(e && e.message) || '알 수 없는 오류'}`, true);
      if (first) resetPlan(); else RUN.sent = was;   // 다음 읽기에서 다시 넣는다
    } finally {
      sending = false;
      if (!gone) { paintTop(); paintRows(); paintPlan(); syncPoll(); }
    }
  }
  /** 지금 칸을 건너뛴다 — 다음 칸으로 넘어간다(끝을 못 알아봐도 사람이 갇히지 않게). */
  function skipCur(): void {
    const c = board().cur;
    if (!c || gone) return;
    RUN.skipped.add(c.key);
    void advance();
  }
  /** 새 차례를 시작한다. */
  function startPlan(plan: PlanItem[]): void {
    if (!plan.length) return;
    resetPlan();
    RUN.plan = plan.slice();
    void advance();
  }

  /** [다음] 을 누르면 뜨는 창 — 시작하기 전에 세 가지만 알린다. [시작하기] 면 true. */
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
      const cancel = el('button', { class: 'btn btn-ghost cnh-m-cancel', type: 'button', text: HUB_COPY.mCancel }) as HTMLButtonElement;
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
        paintPick();
        resolve(v);
      };
      const onKey = (e: KeyboardEvent): void => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); return; }
        if (e.key === 'Tab') {   // 창 안에서만 돈다(단추 둘)
          const at = document.activeElement;
          if (e.shiftKey && at === cancel) { e.preventDefault(); ok.focus(); } else if (!e.shiftKey && at === ok) { e.preventDefault(); cancel.focus(); }
          else if (at !== ok && at !== cancel) { e.preventDefault(); ok.focus(); }
        }
      };
      back.addEventListener('click', (e) => { if (e.target === back) close(false); });
      cancel.onclick = () => close(false);
      ok.onclick = () => close(true);
      document.addEventListener('keydown', onKey, true);
      modalOpen = true; paintPick();
      document.body.append(back);
      openOverlay(back);
      try { ok.focus(); } catch (_) { /* 비치명 */ }
    });
  }

  /** 고르는 화면의 [다음] — 창을 보이고, [시작하기] 를 눌렀을 때만 차례를 시작한다. */
  async function pickGo(): Promise<void> {
    if (gone || !groups || modalOpen || planLive()) return;
    const list = pickedTiles();
    //  고른 것이 없다 — 끝내기와 같은 일이다(AI 가 없으면 그 확인 · 자료 정리 승인이 남았으면 그 창 · 아니면 그대로 끝낸다).
    if (!list.length) { void finish(); return; }
    if (counts().ai < 1) { needAi(); return; }
    const seat = seatFor(groups.ai, hl, HEADLESS_INLINE);
    const plan = runPlan(seat, list);
    const ok = await planModal(plan, seat);
    if (!ok || gone) return;
    startPlan(plan);
  }
  pickNext.onclick = () => { void pickGo(); };

  /**
   * (#6015 · 2026-12-10 원준) 끝내기 전에 남은 자료 정리 승인 — 앱을 고르지 않고 [건너뛰기] 를 눌러도 그 승인은 받는다.
   *  남았으면 창을 보이고, [시작하기] 면 승인 칸 하나를 차례에 올린다(도는 차례가 있으면 걷지 않고 뒤에 붙인다).
   *  true — 지금은 끝내지 않는다(창이 떠 있다 · 취소했다 · 승인을 맡겼다). false — 남은 승인이 없다(그대로 끝낸다).
   */
  async function seatFirst(): Promise<boolean> {
    if (!groups) return false;
    const seat = seatAtFinish(seatFor(groups.ai, hl, HEADLESS_INLINE), { plan: RUN.plan, canDrive: !!drive, tried: seatTried });
    if (!seat) return false;
    if (modalOpen) return true;
    const plan = runPlan(seat, []);
    const ok = await planModal(plan, seat);
    if (!ok || gone) return true;
    seatTried = true;
    if (planLive()) {
      RUN.plan.push(plan[0]!);
      if (RUN.sessionId) showRun(); else { paintRows(); paintPlan(); }
      void advance();
    } else startPlan(plan);
    return true;
  }

  /** 줄의 [연결] · 머리의 [연결 도와줘](t 없음) — 세션에 맡기거나, 맡길 수 없는 줄이면 그 줄의 상세를 연다. */
  async function begin(t: HubTile | null): Promise<void> {
    if (gone || !groups) return;
    //  줄은 지금 것으로 다시 읽는다(이름은 부른 쪽이 준 것을 지킨다) — 차례 칸이 싣는 글(from)이 지금 글이어야 끝을 바로 잰다.
    if (t) { const asked = t; const now = [...groups.apps, ...groups.code, ...groups.db].find((x) => x.key === asked.key); if (now) t = { ...now, label: asked.label }; }
    const way = connectWay(t || { kind: 'app' }, { aiOn: counts().ai, canDrive: !!drive, onboarding: onb });
    if (way === 'detail') { if (t) openDetail(t); return; }
    if (way === 'need-ai') { needAi(); return; }
    if (t) {
      //  줄 하나 — 차례에 올린다. 도는 차례가 있으면 뒤에 붙이고(앞 칸이 끝나면 그 차례에 말이 간다), 없으면 새 차례로 시작한다.
      const item = runPlan(null, [t])[0]!;
      //  (#5999) 데이터 줄은 여러 곳을 잇는다 — 같은 줄을 앞서 끝냈으면 그 칸을 걷고 새로 올린다(끝난 칸에 묶여 «이미 했다» 가 되지 않게).
      if ((item.kind === 'db' || item.kind === 'git') && (RUN.done.has(item.key) || RUN.skipped.has(item.key))) {
        RUN.plan = RUN.plan.filter((x) => x.key !== item.key);
        RUN.done.delete(item.key); RUN.skipped.delete(item.key);
        if (RUN.sent === item.key) RUN.sent = null;
      }
      if (planLive()) {
        if (!RUN.plan.some((x) => x.key === item.key)) RUN.plan.push(item);
        if (RUN.sessionId) showRun(); else { paintRows(); paintPlan(); }
        void advance();
      } else startPlan([item]);
      return;
    }
    //  [연결 도와줘] — 앱을 정하지 않은 일감으로 맡긴다(차례 칸은 없다).
    const key = '_help';
    if (starting.has(key)) return;
    starting.add(key);
    if (helpBtn) helpBtn.disabled = true;
    try {
      const r = await drive!.start(null, { fromWelcome: onb });
      if (gone) return;
      if (!r.ai) { needAi(); return; }
      RUN.sessionId = r.sessionId;
      showRun();
    } catch (e: any) {
      if (!gone) toast(`${HUB_COPY.openFail} — ${(e && e.message) || '알 수 없는 오류'}`, true);
    } finally {
      starting.delete(key);
      if (helpBtn) helpBtn.disabled = false;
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
      const first = !groups;
      //  처음 한 번 — 이미 올린 파일(웹에서 · 지난번에)을 함께 읽는다. 올린 것이 있으면 AI 계정 단계부터 선다(못 읽으면 파일 올리기부터).
      const [r, had] = await Promise.all([loadAll(), first && onb ? hubUploadLoad() : Promise.resolve(null)]);
      if (gone) return;
      if (had && stage === 'files') stage = firstStage(had.uploaded);
      if (had) hadFiles = had.uploaded >= 1;
      groups = r.groups;
      //  승인 현황은 못 읽었으면 지난 값을 둔다(한 번 못 읽었다고 승인 칸이 끝났다고 치지 않는다 · 표가 사라지지 않는다).
      if (r.hl) hl = r.hl;
      if (first) {
        const v = hubView(hubPane(wantPane, groups), stage);
        stage = v.stage; detail = v.detail; view = detail ? 'detail' : 'list';
        paint();
        if (!onb && !detail && wantPane === PANE_AI) { try { secAi.scrollIntoView({ block: 'start' }); } catch (_) { /* 비치명 */ } }
      } else { paintTop(); paintRows(); paintPlan(); decorateAi(); syncPoll(); }
      //  차례 — 끝난 칸을 적고 다음 칸에 말을 넣는다.
      if (planLive()) void advance();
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
  //  끝내기는 한 번에 하나다 — 확인 · 승인 현황을 기다리는 사이에 한 번 더 눌려도 끝내기 요청은 한 번만 나간다
  //   (아래 띠의 [다음] 이 고른 것 없이 눌리면 끝내기다 — 연달아 누르기 쉽다).
  let finishing = false;
  async function finish(): Promise<void> {
    if (finishing) return;
    finishing = true;
    try { await finishOnce(); } finally { finishing = false; }
  }
  async function finishOnce(): Promise<void> {
    if (busy || !actBtn) return;
    if (groups && hubCounts(groups).ai === 0) {
      const ok = await confirmDialog({ title: HUB_COPY.noAiTitle, lines: [...HUB_COPY.noAiLines], confirmText: HUB_COPY.start, cancelText: 'AI 계정 연결하기' });
      if (!ok) { go('ai'); return; }
    }
    //  (#6015) 자료 정리 승인이 남았다 — 끝내기 전에 그 승인부터 맡긴다.
    if (await seatFirst()) return;
    busy = true; actBtn.disabled = true; actBtn.textContent = HUB_COPY.starting; paintPick();
    try {
      //  올린 파일 — 이 화면의 첫 단계에서 고른 것(hub-upload)과 서버의 진행에 적힌 것(웹에서 올린 사람) 가운데 더 나아간 쪽.
      //   서버를 못 읽으면 이 화면이 아는 값으로 간다(끝내기를 막지 않는다).
      const w: any = await api('/api/ui/me/welcome').catch(() => null);
      const up = laterUpload(hubUploadNow(), readGateUpload(readPrior(w?.progress)?.state));
      await api('/api/ui/me/welcome', { method: 'POST', body: JSON.stringify(hubFinishBody(up)) });
      try { localStorage.setItem(OB_DONE_KEY, '1'); } catch (_) { /* 사파리 프라이빗 */ }
      try { if (state.me) { (state.me as { welcome_pending?: boolean }).welcome_pending = false; (state.me as { first_run?: boolean }).first_run = false; } } catch (_) { /* 비치명 */ }
      if (up.uploaded) startSetupWatch();   // 올린 파일이 지식이 되기까지를 화면 구석 띠가 잇는다(#5167)
      //  처음 설정의 차례는 여기서 끝이다 — 평상시 [외부 앱 연결] 에 «연결 중» 으로 남기지 않는다.
      resetHubRun();
      opts.onDone?.();
      location.hash = '#/';
    } catch (e: any) {
      toast(`마무리하다 막혔어요. ${(e && e.message) || '알 수 없는 오류'} — 잠시 뒤 다시 눌러 주세요.`, true);
      busy = false; actBtn.disabled = false; paintTop();
    }
  }
  if (actBtn) actBtn.onclick = () => {
    if (!groups) return;
    const n = counts();
    if (stageAction(stage, n.ai, n.files).kind === 'finish') void finish();
    else go(nextStage(stage));
  };

  //  올리기가 바뀌면(고름 · 올라감 · 다 올라감) 그 줄을 고친다. 값은 hub-upload 가 쥔다 — 이 화면이 걷혀도 올리기는 이어진다.
  //   단계 표시 · 단추는 «올린 것이 있나» 가 바뀔 때만 다시 그린다 — 파일마다 그리면 수천 번이고, 그때마다 단계 단추의 초점이 날아간다.
  let hadFiles = hubUploadNow().uploaded >= 1;
  const offUpload = onb ? hubUploadOnChange(() => {
    if (gone || !groups) return;
    if (secFiles && !secFiles.hidden) upStat.textContent = hubUploadLine();
    const has = hubUploadNow().uploaded >= 1;
    if (has !== hadFiles) { hadFiles = has; paintTop(); }
  }) : null;

  void reloadTiles();
  return {
    select,
    alive: () => !gone && root.isConnected,
    destroy(): void {
      if (gone) return; gone = true;
      window.removeEventListener('focus', onFocus);
      root.removeEventListener('click', onClick);
      offUpload?.();
      if (poll) { window.clearInterval(poll); poll = 0; }
      dropRun();
      void aiList;
    },
  };
}
