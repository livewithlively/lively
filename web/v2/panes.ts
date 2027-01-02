// v2/panes.ts — **프로젝트 화면 = 세션 화면**(#1719 원준 2026-08-20). 새 셸의 유일한 작업 화면이다.
//
//  ── 왜 이 모양인가 ──
//  앞선 캔버스(v2/studio.ts, 2026-08-20 폐기 — 지식 canvas-view-retired-1719)는 **빈 판에서 시작해 사람이 위젯을
//  올려야** 채워졌다. 그게 처음 보는 사람에게는 "프로젝트마다 설정할 게 너무 많고, 공간은 텅 비어 있다"로 읽혔다.
//  이 화면의 규칙은 정확히 그 반대다:
//   ① **들어오면 이미 채워져 있다** — 왼쪽은 세션, 오른쪽은 자료·지식. 아무것도 안 해도 일이 보인다.
//   ② **배치는 프로젝트마다가 아니라 한 벌뿐이다**(localStorage 전역) — 한 번 맞춰 두면 모든 프로젝트가 그 모양이다.
//      캔버스는 프로젝트마다 판을 따로 기억한다. 그 차이가 '설정할 게 많다'의 실체였다.
//   ③ 자유배치가 아니라 **도킹 분할**(VS Code·Cursor 문법) — 칸의 경계를 끌어 크기를 바꾸고, 탭을 끌어 칸을 옮긴다.
//      아무 데나 놓을 수 없다는 제약이 곧 '아무것도 안 해도 되는' 기본값을 가능하게 한다.
//
//  ── 구도 ──
//   문패(door) — 프로젝트 이름·요약, 오른쪽에 [정보](이름·상태·본문·할 일을 한곳에 모은 창).
//   가운데 칸(main) — 기본 [세션]. 위는 **지금 보는 세션의 화면 그 자체**, 아래는 세션 서랍.
//   아래 칸(bottom) — 기본 비어 숨는다. **새로 열지 않는다**(#4443 원준 10-05) — 옛 배치에 남은 탭만 보이고, 비면 사라진다.
//   곁칸(side) — 기본 [자료][프로젝트][지식] 탭. 경계를 끌어 폭 조절, 탭 줄 끝 손잡이로 접고 오른쪽 위 손잡이로 편다.
//   (문패의 [칸] 버튼은 뺐다 — 원준 2026-08-20 "그냥 지워도 될 것 같다". 배치 복구는 [+] 발치로 옮겼다.)
//
//  ── ★ 프로젝트 화면과 세션 화면은 하나다(원준 2026-08-20) ──
//  종전엔 `#/p/<id>`(프로젝트)와 `#/s/<sid>`(세션)가 서로 다른 화면이었다. 이제 **주소는 늘 세션**이고,
//  프로젝트는 그 세션이 놓인 방일 뿐이다 — `#/p/<id>` 로 들어오면 라우터가 그 프로젝트 맨 위 세션으로 보낸다.
//  서랍에서 세션을 갈아 끼울 때 이 셸은 다시 그리지 않는다(자료·지식·문패가 그대로 산다) — 주소만 바뀐다.
//
//  이 파일이 모르는 것: 각 칸에 들어가는 내용(v2/panes-parts.ts) · 프로젝트 설정 창(v2/proj-settings.ts).
import { anchoredPopover, api, apiUrl, el, sayInto, sv, toast, TOKEN_KEY } from '../core.js';
import { PANE_DEFAULT_APPS_KEY, PANE_ED_PATH_KEY, PANE_ED_TABS_KEY, PANE_LAYOUT_KEY, PANE_WEB_URL_KEY, onPaneSync, paneSyncTouch, safeWebUrl, type PaneSyncEvent } from './pane-sync.js';   // #6256 곁칸 상태의 정본은 서버(옛 #2460 «이 창의 사실» 을 뒤집었다)
import { canOpenInAside, openInAside } from './aside-slot.js';
import { makeSplitter } from './split.js';
import { mountSideSwap, type SideSwapHandle } from './side-swap.js';   // 곁칸이 절반을 넘으면 자리를 바꾼다(#1819)
import { mountSideCard, type SideCardHandle } from './side-card.js';   // #3870: 사이드바가 화면을 다 차지하면 세션이 카드가 된다
import { slideMark } from '../lib/slide-mark.js';   // #5869 안 07 — 독 아래 탭 줄의 밑줄이 옮겨 간다
import { SIDE_DEF } from '../lib/side-card-geom.js';   // 곁칸 기본 폭 — 카드를 제자리로 돌릴 때도 이 폭으로 물러난다(한 값)
import { sideLabels } from '../lib/side-label.js';   // 곁칸의 화면 이름. 자리바꿈으로 왼쪽에 서면 «우측» 이라 부르지 않는다(#4233)
import { HANDSET_MQ, MOBILE_MQ } from './mobile.js';   // 좁은 폭(≤900)의 접힌 배치 — side-swap 과 같은 문턱을 읽는다(#4088 후속) · 폰 · 눕힌 폰(#4443 독을 안 세운다)
import { PART_DEFS, makePart, openInWebPart, partDef, pnIcon, type Part, type PartCtx, type PartType } from './panes-parts.js';
import { PANE_ACT_KEY, SESSAPP_TAB, SHOW_SESSAPP_EVT, attachAppToSession, sessAppDoorIcon, sessAppTabFace, sessAppTabTitle, watchSessionApps } from './session-app-pane.js';   // #4225 붙은 앱 = 곁칸의 파생 탭
import type { SessAppDoor } from '../session-chat.js';   // #4443 세션 머리줄 [붙은 앱] 배선의 모양
import { dockTile, mountDock, type DockApp, type DockHandle } from './pane-dock.js';   // #4443 곁칸 독 — 곁칸에 띄울 앱의 문(macOS 독)
import { openAppDrawer, type DrawerItem } from './pane-drawer.js';               // #4443 탭 줄 [＋] = 앱 서랍(독 ⊞ 와 같은 판 · 같은 타일)
import { listSessionApps } from './app-session.js';
import { hasAppScreen } from '../lib/app-screen.js';   // #4485 후속 — 서버가 화면을 만드는 앱도 화면 앱
import { appGlassIcon, installedAppFace } from './glass-icon.js';
import { appColor } from '../lib/pane-dock.js';                              // #4443 앱마다 한 색 — 탭과 독이 같은 앱으로 읽히게
import { FILES_TO_EVT, KDOC_EVT, fileFace, kindOf, VIEWER_EVT, VIEWER_MOVED_EVT, VIEWER_TO_EVT, ctxMenu, filesPending, kdocOf, knTitle, noteViewerTabs, pnIconName, rememberKdoc, rememberViewerPath, rememberedViewerPath, slotStoreKey, viewerTabsOf } from './panes-kit.js';
import { bindCtx, bindCtxSurface } from './ctx-registry.js';   // #3784 곁칸 빈 자리 우클릭
import { type CtxRow } from './ctx-menu.js';
import { touchOnly } from '../lib/touch-only.js';
import { webTabs } from './web-tabstrip.js';   // #7109 웹 탭 줄
import { askWhenSlow, findSiteIcon, onSiteIcon, siteIconFor } from './site-icons.js';   // #7109 열지 않은 웹 탭의 사이트 그림
//  ★ 탭 = 부품의 **인스턴스**(#762) — 배치가 드는 것은 '종류'가 아니라 '탭 열쇠'다(lib/tab-key 머리말).
import { isTabKey, nextTabKey, tabBase, tabNum, type TabKey } from '../lib/tab-key.js';
import { MUST_APPS, addedAppsFromLast } from '../lib/default-apps.js';   // #6256 후속 — 물려받기 없앰 · 더해 둔 앱은 기본 앱으로
//  #3870 «곁칸 탭 관리» — 닫은 뒤 갈 곳 · 한꺼번에 닫기 · 끌어 옮길 자리 · 폭 · 닫은 탭 다시 열기(규칙은 lib, 끌기 손은 v2/pane-tabdrag).
import { bottomShown, bulkTargets, dropAppsTab, fitName, landZone, landingAfterClose, landingInApp, normalizePins, newTabPart, placeKey, placeNewWebTab, planTabs, popClosed, pushClosed, seedConsoleTab, showZone, stripRoom, SUB_TAB_METRICS, TAB_METRICS, touchRecent, unparkBottom, viewerTabsFor, type BulkKind, type ClosedTab } from '../lib/pane-tabs.js';
import { beginTabDrag, cancelTabDrag, consumeDragClick, type DragBar, type TabDragHost } from './pane-tabdrag.js';
import { seedTasksTab } from '../lib/task-pane.js';   // #4084 — 저장된 배치에 «태스크» 탭을 한 번만 들인다
import { hasBrowserSurface } from './browser-surface.js';
import { ensureTab, getTab, onTabEvent, sessionOfKey, slotOfKey, storedUrls, tabsOfSession, webTabPreview, type BTab, type TabOpenRequest } from './browser-tabs.js';   // #4993 AI 가 쓰는 탭 → 그 세션의 웹 칸 · #6305 새 탭 링크
import { onBrowserEvent } from './live-sync.js';
import { ASK_FOCUS_EVT, SESSASK_TAB, pendingAskFocus, sessAskTabTitle } from './session-ask-pane.js';   // #5713 요청 = 곁칸의 파생 탭
import { watchAsks } from '../asks/api.js';
import { browserRevealSlot } from '../lib/browser-reveal.js';
import { EMBEDDED } from './embed.js';
import { openProjSettings } from './proj-settings.js';
import { createTimeline, type TimelineHandle } from '../timeline.js';
import { loadSessionActivities } from '../timeline-sources.js';
import { loadThinTrail } from '../session-trail.js';
import type { TlOut } from '../timeline.js';
import { isAbs, pathOpenPlans, pickTailHit, slash, type PathOpenPlan } from '../lib/path-open.js';
import { PANE_LINK_EVENT, ourLinkPlan, type UiPaneLink } from '../lib/ui-link.js';   // #5583 대화창의 자료 링크(#/f · #/k/)를 곁칸에서
import { type Sess, type V2Data } from './views.js';
import { findSessIn } from '../lib/sess-find.js';   // #6123 — 세션의 어느 이름(박스 id · 대화 uuid · 옛 박스 id)으로 열려도 그 세션
import { doorProjectName } from '../lib/door-name.js';   // #2579 — 문패 이름은 셸 목록이 정본(판이 든 사본은 안 늙는다)
import { sessionLivelyMode, unassignedSessionCopy } from '../lib/session-project-copy.js';
import { openProjectSharePopover, projAccessTag, setAccessConfig } from '../projects/access-ui.js';   // #5598 문패의 «누가 보나» 꼬리표 · 프로젝트 [공유] 창
import { editHold } from '../lib/edit-hold.js';   // #3870 — 이름 칸이 열린 동안 문패를 다시 그리지 않는다
import { appGlyphName, glyphAt } from '../lib/icon-paths.js';
import { applyHeadH, headGrip, savedHeadH } from './head-grip.js';   // #5319 — 머리 줄 높이(세션 큰 머리 · 곁칸 독 줄이 같이 읽는 --pn-bighead-h)   // #4233 «프로젝트» 부품 그림을 그 자리 크기에 맞춘다(13px 이하 = 작은 과녁)
import { touchText } from '../lib/touch-only.js';

export interface PanesOpts {
  data: () => V2Data;
  id: number;
  detail: any;
  onProjectChanged?: () => void;
  /** 라우트가 지정한 '지금 보는 세션'(#/s/<sid>). 없으면 새 세션 자리로 연다. */
  sessionId?: string | null;
  /** 서랍에서 세션을 갈아 끼웠다 — 셸을 다시 그리지 않고 주소만 그 세션 것으로. */
  onSessionPicked?: (sid: string | null) => void;
  /** 세션 화면(대화창·터미널·상단바) 통째를 붙이는 배선 — main.ts 가 준다. */
  mountSession?: (host: HTMLElement, sid: string, o?: { trail?: TimelineHandle | null; openFiles?: () => void; filesLabel?: string; appDoor?: SessAppDoor }) => { destroy(): void } | null;
  /** 새 세션 자리에서 세션을 방금 만들었다 — 셸이 그 전문을 세션 목록에 즉시 끼워 넣는다(v2/panes-parts spawn). */
  onSessionCreated?: (row: any) => void;
  /** 세션 탭에서 고친 이름 — main.ts 의 renameSession 이 서버·사이드바·셸 탭·세션 머리줄까지 한 번에 갱신한다. */
  onRenameSession?: (id: string, name: string) => Promise<void>;
  /** 문패 연필로 고친 프로젝트 이름 — main.ts 의 renameProject 가 서버·목록·사이드바·탭까지 한 번에 갱신한다(#2579). */
  onRenameProject?: (id: number, name: string) => Promise<void>;
  /** 문패 [세션 옮기기](#3778) — 지금 보는 세션을 다른 프로젝트로 옮기거나 뗀다. 창·실행은 main.ts 가 쥔다. */
  onMoveSession?: (sid: string) => void;
  /** 그 세션을 옮길 수 있나 — 내 세션만(남의 세션은 [⋯] 에도 이 줄이 없다). 없으면 단추를 안 단다. */
  canMoveSession?: (sid: string) => boolean;
  /** 문패 [세션 복제](#4135) — 지금 보는 세션의 대화를 아는 새 세션을 하나 더 만든다. 확인 창·실행은 main.ts 가 쥔다(anchor = 누른 단추). */
  onForkSession?: (sid: string, anchor: HTMLElement) => void;
  /** 그 세션을 복제할 수 있나 — 내 세션 · 살아 있음 · 복제 수단이 있는 AI. 없으면 단추를 안 단다. */
  canForkSession?: (sid: string) => boolean;
  /** 좁은 폭(≤900)에서 곁칸을 **서랍으로 연다/닫는다** — 셸(main.ts)의 모바일 크롬이 맡는다(#4088 후속, 2026-09-23).
   *  파일을 열었는데 서랍이 닫혀 있으면 «눌렀는데 아무 일도 없다» 가 된다 — 곁칸에 무언가를 켤 때마다 부른다. */
  onOpenDrawer?: () => void;
  onCloseDrawer?: () => void;
  /** 그 서랍을 화면 폭 전체로 넓히거나 원래 폭으로 줄인다(#7089) — 상태는 셸이 쥐고 watchDrawerWide 로 알린다(부르면 곧바로 한 번 · 돌려주는 함수로 뗀다). */
  onToggleDrawerWide?: () => void;
  watchDrawerWide?: (fn: (wide: boolean) => void) => () => void;
  /** 이 셸이 그리는 세션이 **리브 세션**이다(#4970 «리브 = 세션 하나» — 셸이 리브 좌표로 알아본다). 프로젝트 없는 세션 화면의 곁칸 맨 앞에
   *  «리브» 칸(지금 손볼 것 · 외부 앱 연결 상태)을 켜서 세운다. 다른 세션엔 세우지 않는다. */
  livSession?: boolean;
}
export interface PanesHandle {
  destroy(): void;
  /** 문패만 그 자리에서 다시 그린다 — 이름을 다른 화면에서 바꿨을 때 8초 틱을 기다리지 않게(#2579). */
  repaintDoor(): void;
  /** 이 셸을 '새 세션 자리'로 돌린다 — 사이드바 [＋]와 문패 [＋ 세션]이 같은 곳을 부른다(#1719 원준 2026-08-20). */
  newSession(): void;
  /** #6165 — 보고 있는 세션이 **같은 화면 그대로** 새 id 가 됐다(되살리기가 새 박스를 만들었고 세션 화면이 그 자리에서 이어 간다).
   *  세션 화면은 다시 붙이지 않는다. 그 세션에 딸린 것(발자취 그릇 · 켠 탭 · 곁칸 폭과 접힘)을 새 id 로 넘기고 곁칸에 알린다.
   *  그 세션을 보고 있지 않으면 아무것도 하지 않고 false — 부른 쪽이 종전대로 다시 그린다. */
  rekeySession(oldId: string, newId: string): boolean;
  /** 그 종류의 탭을 보이게 한다 — 있으면 켜고(접힌 칸·서랍은 편다), 없으면 곁칸에 만든다. 세션 머리줄 [자료]가 부른다.
   *  ⚠ «보이게 해 두기» 로 되풀이해 부르지 말 것 — 이미 보이고 켜져 있으면 «다시 누른 것» 이라 처음으로 간다(자료 = 맨 위 폴더, #4443). */
  showPart(type: PartType): void;
  /** #5319 우측 사이드바(곁칸)를 접거나 편다 — 문패 맨 오른쪽 단추와 ⌘⌥B 가 같은 길. 좁은 폭(서랍)에선 아무 일도 안 한다. */
  toggleSide(): void;
}

// ── 배치 ────────────────────────────────────────────────────────────────────
type Zone = 'main' | 'side' | 'bottom';
interface Layout {
  main: TabKey[]; side: TabKey[]; bottom: TabKey[];
  act: { main: TabKey | null; side: TabKey | null; bottom: TabKey | null };
  sideOn: boolean; bottomOn: boolean;
  /** 고정한 탭(#3870 «곁칸 탭 관리») — 아이콘만 남고 줄 맨 앞에 모이며, 한꺼번에 닫기에서 빠진다(크롬·사파리의 탭 고정). */
  pin: TabKey[];
}
// ★ 배치는 **프로젝트마다 한 벌**이고, 그 프로젝트의 세션들이 함께 쓴다(원준 2026-08-20:
//  "띄워져 있는 창의 종류만 같은 프로젝트 안의 다른 세션들이 공유하게 해줘").
//  종전엔 전역 한 벌이었다(위 ② 참조) — '프로젝트마다 설정할 게 많다'를 피하려던 선택이었지만, 정작 필요한 칸은
//  프로젝트마다 달랐다(코드 프로젝트엔 편집기·웹, 글 프로젝트엔 지식·할 일). 세션 사이에서는 여전히 한 벌이라
//  '설정할 게 많다'로 돌아가지는 않는다.
//  #6256 후속(상민님 2026-12-15 «탭 목록 물려받는 이유가 도대체 뭐임?») — 처음 여는 프로젝트는 **기본 배치**로 선다(«기본 배치로 되돌리기» 와 같다).
//   종전엔 마지막으로 쓰던 배치(last)를 통째로 물려받았는데(원준 2026-08-20 «기본으로 되돌려 버리면 프로젝트를 옮길 때마다 같은 배치를
//   다시 맞춰야 한다»), 그 배치엔 다른 세션의 웹 탭(주소는 세션마다라 새 세션에선 빈 브라우저 — 실측: 새 프로젝트 #6256 에 빈 웹 탭 셋) ·
//   뷰어 · 지식 문서까지 실려 왔다. 앱의 순서는 독에 고정한 앱의 순서(사람마다 한 벌 · pane-dock PIN_STORE)라 물려받기와 상관이 없었고,
//   사람이 곁칸에 더해 둔 앱은 한 번 기본 앱으로 옮긴다(seedAddedApps).
const LAYOUT_KEY = PANE_LAYOUT_KEY;   // #1875 — projectId 로 키를 잡으므로 워크스페이스별 · #6256 서버와 맞춘다(탭 목록만 — pane-sync 머리말)    // { p: { [projectId]: Layout }, seeded } · last 는 옛 판(이관 때 한 번만 읽는다)
//  #4084 — 곁칸 기본에 «태스크»가 선다(원준 2026-09-20: "연동되어서 자동으로 보이게"). 종전엔 [+] 로 넣어야만 보였다.
//  #4443(원준 2026-10-01) — **아래 칸은 비워 둔다**. 종전엔 타임라인을 닫힌 아래 칸에 넣어 두어, [＋] › «아래 칸 열기» 를
//   누르면 넣은 적 없는 타임라인이 터미널 밑에 있었다. 타임라인은 독에서 누르면 곁칸에 열린다. 저장된 옛 기본은 unparkBottom.
//  #4443(원준 10-05) — «앱» 탭도 뺀다. 세션에 앱을 붙이는 일은 [＋] 앱 서랍 · 독 ⊞ 의 «이 세션에 붙이기» 가 맡는다. 저장된 것은 dropAppsTab.
//  #4876(원준 2026-10-19) — 첫 탭은 «콘솔»(세션 조작 · 다녀온 사이 · 남긴 것). 자료는 둘째. 저장된 배치는 seedConsoleTab 이 한 번만 앞에 세운다.
const DEF_LAYOUT = (): Layout => ({
  main: ['sessions'], side: ['console', 'files', 'tasks', 'knowledge'], bottom: [],
  act: { main: 'sessions', side: 'console', bottom: null },
  sideOn: true, bottomOn: false, pin: [],
});
const ALL = new Set<string>(PART_DEFS.map((d) => d.type));

/** ⚠ 불변식: **세션 부품은 가운데 칸에만 산다.**
 *  세션은 탭을 만들지 않는다(고르기는 사이드바가 한다 — 아래 'tabsOf' 주석). 그래서 곁칸·아래 칸에 들어가면
 *  탭도 ×도 없어 **뺄 방법이 사라지고**, 그 칸에 세션만 남으면 탭 줄 자체가 숨어 ＋ 마저 없어진다
 *  (원준 2026-08-20 신고: "세션이 어디 열린 건지도 모르겠고 닫을 수도 없어 골머리"). 넣는 길을 막고(addBtn·moveTab),
 *  이미 그렇게 저장된 배치는 여기서 되돌린다 — 갇힌 사람은 새로고침 한 번으로 풀린다. */
/** #4225 — **배치에 저장하지 않는 탭**. 붙은 앱 탭은 지금 보는 세션에서 나온다(session-app-pane.ts 머리말) —
 *  저장하면 앱이 안 붙은 세션을 열 때 빈 탭이 한 번 떴다 사라진다. 읽을 때도 쓸 때도 걷는다. */
const DERIVED_TABS: ReadonlySet<string> = new Set([SESSAPP_TAB, SESSASK_TAB]);   // #5713 — 요청 탭도 지금 보는 세션에서 나온다(같은 까닭)
function stripDerived(lay: Layout): Layout {
  const keep = (k: TabKey | null): boolean => !!k && !DERIVED_TABS.has(tabBase(k));
  const out: Layout = { ...lay, main: lay.main.filter(keep), side: lay.side.filter(keep), bottom: lay.bottom.filter(keep), act: { ...lay.act }, pin: (lay.pin || []).filter(keep) };
  for (const z of ['main', 'side', 'bottom'] as const) if (!keep(out.act[z])) out.act[z] = out[z][0] || null;
  return out;
}
function normalizeLayout(lay: Layout): Layout {
  lay = stripDerived(lay);
  //  같은 열쇠가 두 칸에 있으면 부품이 두 몸을 갖고 서로를 덮는다 — 먼저 나온 것만 남긴다.
  const seen = new Set<TabKey>();
  for (const z of ['main', 'side', 'bottom'] as const) {
    lay[z] = lay[z].filter((k) => (seen.has(k) ? false : (seen.add(k), true)));
  }
  for (const z of ['side', 'bottom'] as const) {
    //  세션은 종류로 막는다 — 'sessions#2' 같은 것이 저장돼 들어와도 곁칸엔 못 산다(아래 불변식).
    lay[z] = lay[z].filter((k) => tabBase(k) !== 'sessions');
    if (lay.act[z] && !lay[z].includes(lay.act[z]!)) lay.act[z] = lay[z][0] || null;
  }
  if (!lay.main.includes('sessions')) lay.main.unshift('sessions');
  if (!lay.act.main || !lay.main.includes(lay.act.main)) lay.act.main = 'sessions';
  //  고정 탭 — 칸에 실제로 있는 것만, 그리고 줄 맨 앞에 모인다(lib/pane-tabs normalizePins). 세션은 탭이 없어 고정할 것도 없다.
  const live = new Set<TabKey>([...lay.side, ...lay.bottom]);
  lay.pin = (lay.pin || []).filter((k, i, a) => live.has(k) && a.indexOf(k) === i);
  const pins = new Set(lay.pin);
  for (const z of ['side', 'bottom'] as const) lay[z] = normalizePins(lay[z], pins);
  return lay;
}

/** 저장된 한 벌(어떤 판이든) → 쓸 수 있는 Layout. 못 읽으면 null(부른 쪽이 다음 후보로 넘어간다). */
function parseLayout(s: any): Layout | null {
  if (!s || typeof s !== 'object') return null;
  //  ⚠ 저장된 배치엔 종류 이름만 들어 있던 옛 판이 섞여 있다 — 열쇠 모양을 보되 **1번은 종류 이름 그대로**라
  //   옛 배치가 그대로 첫 탭이 된다(lib/tab-key 머리말의 호환 규칙).
  const okKey = (x: any): boolean => isTabKey(x) && ALL.has(tabBase(x));
  const arr = (v: any): TabKey[] => (Array.isArray(v) ? v.filter(okKey) : []);
  const lay: Layout = {
    main: arr(s.main), side: arr(s.side), bottom: arr(s.bottom),
    act: {
      main: okKey(s.act?.main) ? s.act.main : null,
      side: okKey(s.act?.side) ? s.act.side : null,
      bottom: okKey(s.act?.bottom) ? s.act.bottom : null,
    },
    sideOn: s.sideOn !== false, bottomOn: !!s.bottomOn, pin: arr(s.pin),
  };
  // 저장된 배치가 모든 칸에서 비었으면(옛 판·손상) 없는 것으로 — 빈 화면을 보여 주는 것보다 낫다.
  if (!lay.main.length && !lay.side.length && !lay.bottom.length) return null;
  return normalizeLayout(lay);
}
interface LayoutStore { last?: any; p?: Record<string, any>; seeded?: Record<string, number> }
function layoutStore(): LayoutStore {
  try { const s = JSON.parse(localStorage.getItem(LAYOUT_KEY) || 'null'); return s && typeof s === 'object' ? s : {}; } catch (_) { return {}; }
}
/** #4084 — 이미 배치를 저장한 사람에게 «태스크» 탭을 **한 번만** 들인다(lib/task-pane seedTasksTab).
 *  기본 배치만 고치면 쓰던 사람에겐 영영 안 보이고(배치는 프로젝트마다 저장되고 새 프로젝트는 그때 마지막 것을 물려받았다 — #6256 후속에 없앰),
 *  열 때마다 넣으면 사람이 닫은 탭이 되살아난다 — 그래서 저장소에 표식(seeded.tasks)을 남기고 그 뒤론 손대지 않는다.
 *  배치가 아예 없는 브라우저도 표식은 찍는다: 그 사람은 기본 배치로 이미 받았고, 나중에 닫으면 닫힌 채여야 한다. */
function seedLayoutStore(): void {
  if (EMBEDDED) return;                         // 끼워 넣은 판은 바깥 사람의 배치를 건드리지 않는다(saveLayout 과 같은 이유)
  try {
    const r = seedTasksTab(layoutStore());
    const u = unparkBottom(r.store);             // #4443 — 닫힌 아래 칸에 숨겨 둔 옛 기본 타임라인을 한 번만 걷는다
    const a = dropAppsTab(u.store);              // #4443 — «앱» 탭(옛 기본에서 물려받은 것)을 한 번만 걷는다
    const c = seedConsoleTab(a.store);           // #4876 — «콘솔» 탭을 곁칸 맨 앞에 한 번만 세운다(자료는 둘째로)
    //  #6256 한 번만 하는 이관이라 서버로는 pane-sync 의 훑기(몇 초)가 보낸다 — 여기서 따로 알리지 않는다.
    if (r.changed || u.changed || a.changed || c.changed) localStorage.setItem(LAYOUT_KEY, JSON.stringify(c.store));
    seedAddedApps();
  } catch (_) { /* 저장소를 못 쓰는 문맥 — 기억만 못 할 뿐 */ }
}
/** 이관 때 기본 앱으로 들일 곁칸 탭 — 종류 이름 그대로인 첫 탭이고 [＋] 로 고를 수 있는 앱이며 세션 · 붙은 앱 · 요청 · 웹이 아닌 것
 *  (웹 칸은 세션마다 주소가 달라 다른 세션에선 빈 브라우저다 — 웹은 독의 [웹] 을 누르면 연다). */
const MIGRATE_OK = (k: string): boolean => isTabKey(k) && tabBase(k) === k && ALL.has(k) && k !== 'sessions' && k !== 'web'
  && !DERIVED_TABS.has(k) && PART_DEFS.find((d) => d.type === k)?.pickable !== false;
/** #6256 후속 — 물려받기를 없애며, 마지막 배치(last)의 곁칸에 사람이 더해 두었던 앱을 **기기마다 한 번** 기본 앱으로 옮긴다(표식 seeded.addedApps ·
 *  lib/default-apps). 다른 기기에서 옮긴 것은 기본 앱 저장소(서버와 맞춤)로 온다. 서버로는 pane-sync 의 훑기가 보낸다. */
function seedAddedApps(): void {
  const st = layoutStore();
  if (st.seeded?.addedApps) return;
  let raw: unknown = null;
  try { raw = JSON.parse(localStorage.getItem(PANE_DEFAULT_APPS_KEY) || 'null'); } catch (_) { /* 깨진 값 — 빈 목록으로 */ }
  const next = addedAppsFromLast(st.last, raw, MIGRATE_OK);
  if (next) localStorage.setItem(PANE_DEFAULT_APPS_KEY, JSON.stringify(next));
  localStorage.setItem(LAYOUT_KEY, JSON.stringify({ ...st, seeded: { ...(st.seeded || {}), addedApps: 1 } }));
}
/** #6256 후속 — 세션마다 적는 곁칸 기억(열쇠 `<세션>` · `<세션>#n`)을 새 id 로 복사한다. 새 id 에 이미 있는 항목은 덮지 않고 옛 항목은 남긴다
 *  (서버 pane-state-store carryPaneStateToSession 과 같은 규칙). 이름 앞이 같은 다른 세션(`box-a-12` ↔ `box-a-1`)은 옮기지 않는다. */
function carrySessionSlots(key: string, oldId: string, newId: string): void {
  try {
    const m = JSON.parse(localStorage.getItem(key) || '{}');
    if (!m || typeof m !== 'object' || Array.isArray(m)) return;
    let changed = false;
    for (const k of Object.keys(m)) {
      if (k !== oldId && !k.startsWith(oldId + '#')) continue;
      const nk = newId + k.slice(oldId.length);
      if (nk in m) continue;
      m[nk] = m[k];
      changed = true;
    }
    if (changed) { localStorage.setItem(key, JSON.stringify(m)); paneSyncTouch(); }
  } catch (_) { /* 저장소를 못 쓰는 문맥 — 서버 복사가 뒤따른다 */ }
}
/** 이 프로젝트에 저장된 배치 — 저장한 적 없으면 기본 배치(사람이 더한 기본 앱은 마운트의 ensureDefaultApps 가 세운다). 물려받지 않는다(위 LAYOUT_KEY 머리말). */
function loadLayout(id: number): Layout {
  const st = layoutStore();
  return parseLayout(st.p ? st.p[String(id)] : null) ?? DEF_LAYOUT();
}

export function mountPanes(host: HTMLElement, opts: PanesOpts): PanesHandle {
  const id = opts.id;
  const loose = id === 0;                       // 프로젝트 없는 세션들의 화면 — 공유 폴더·지식·할 일이 없다
  let detail: any = opts.detail;
  let dead = false;
  //  문패 이름 입력칸(startRenameProject) — 열려 있는 동안 paintDoor 는 건너뛴다(lib/edit-hold, #3870).
  const titleEdit = editHold();
  seedLayoutStore();
  let lay = loadLayout(id);
  // 프로젝트 없는 세션 화면 — 공유 폴더·지식·할 일이 없으니 곁칸에 넣을 것도 없다. 빈 칸을 보여 주느니 접어 둔다.
  //  #4088 후속(2026-09-23): 프로젝트가 없어도 **세션 작업 폴더**는 있다 — 그 파일을 보고 내려받는 자리(sessfiles)와 발자취를 곁칸에 둔다.
  //   데스크톱은 종전대로 접어 둔다(펴는 손잡이·머리줄 [세션 파일]로 편다). 좁은 폭에선 서랍이 이걸 든다.
  if (loose) { lay = { ...lay, side: ['sessfiles', 'timeline'], bottom: [], act: { ...lay.act, side: 'sessfiles', bottom: null }, bottomOn: false, sideOn: false, pin: [] }; }
  //  #4970 — 리브 세션이면 곁칸을 펴고 «리브» 칸을 맨 앞에 켠다(지금 손볼 것 · 외부 앱 연결 상태). 자투리 화면의 임시 배치라 저장하지 않는다(위 loose 규칙).
  if (loose && opts.livSession) { lay = { ...lay, side: ['livdesk', 'sessfiles', 'timeline'], act: { ...lay.act, side: 'livdesk' }, sideOn: true }; }

  // 칸 하나 = 탭 줄 + 본문(만드는 곳은 아래 makePane). **이 두 줄은 함수 맨 앞이어야 한다** —
  //  curSession() 이 `panes` 를 읽는데, actKey() → applySessionAct() 로 이어지는 그 길을 마운트가
  //  **칸을 만들기 전에** 이미 한 번 지난다. 선언이 뒤에 있으면 그 순간 TDZ 로 죽어 세션·프로젝트
  //  화면이 통째로 «화면을 불러오지 못했습니다 — Cannot access 'panes' before initialization» 가 된다
  //  (2026-09-03 dev 실측, 윤상민 신고 — #762 에서 actKey 를 curSession() 으로 바꾼 판에서 났다).
  //  마운트 시점엔 빈 Map 이라 curSession() 은 opts.sessionId 로 떨어진다 — 그때는 그게 지금 보는 세션이다.
  //  frozen — 마우스로 탭을 닫은 뒤 그 줄의 탭 폭을 **얼려 둔다**(크롬·사파리). 줄에서 손을 떼면(pointerleave) 푼다(thaw).
  //   얼려 두는 동안엔 닫힌 탭 오른쪽의 탭들이 그 자리로 미끄러져 들어올 뿐 폭이 다시 나뉘지 않아, 다음 탭의 × 가 **커서 바로 밑**에 온다.
  interface Pane { zone: Zone; root: HTMLElement; bar: HTMLElement; tabs: HTMLElement; tail: HTMLElement; bodyEl: HTMLElement; parts: Map<TabKey, Part>; act: TabKey | null; frozen: Map<TabKey, number> | null; frozenAct: TabKey | null; unfreeze: (() => void) | null }
  const panes = new Map<Zone, Pane>();
  //  #3870 «곁칸 탭 관리» — 탭 줄의 기억(이 화면이 사는 동안만). 칸마다 최근에 본 순서 · 닫은 탭 더미.
  //   ⚠ 여기(함수 맨 앞)에 둔다 — 마운트 중 첫 paintAll 이 이 값들을 읽는다(위 panes 와 같은 TDZ 이유).
  const recent: Record<Zone, TabKey[]> = { main: [], side: [], bottom: [] };
  let closedStack: ClosedTab[][] = [];
  //  #5577 뷰어 탭은 그 세션 것만 — 지금 배치의 뷰어 탭이 **어느 세션 것으로 맞춰져 있나**(syncSessViewers). 맞추기 전(마운트 중 ·
  //   세션을 갈아 끼우는 도중)엔 배치의 뷰어가 아직 옛 세션 것이라, 그동안 saveLayout 이 그 목록을 새 세션 이름으로 적지 않게 한다.
  let viewerMem: string | null = null;
  //  기억하지 않는 파일(세션 폴더의 파일 중 프로젝트 사본이 없는 것 · 남의 프로젝트 파일)의 뷰어 탭 — «이미 열린 그 파일» 을 여기서 안다
  //   (같은 링크를 세 번 누르면 탭 셋이 서던 것 · #5875). 탭을 걷으면 그 짝도 지운다(번호가 다시 쓰이면 엉뚱한 탭을 갈아입힌다).
  const liveViewers = new Map<string, TabKey>();
  //  #4443 곁칸 독 — paintPane('side') 가 부른다. 세우는 것은 첫 그림 직전(아래 applyView 옆) — 여기엔 자리만(같은 TDZ 이유).
  let dock: DockHandle | null = null;
  function isPinned(k: TabKey): boolean { return lay.pin.includes(k) || isDefaultApp(k); }   // #5319 기본 앱은 고정 탭처럼(× 없음 · 묶어 닫기에서 빠진다)
  function pinSet(): Set<TabKey> { return new Set(lay.pin); }
  /** 한꺼번에 닫기에서 빠지는 탭 — 고정 탭 · 붙은 앱(닫기 = 이 세션에서 빼기라 다른 일이 생긴다). */
  function keepInBulk(k: TabKey): boolean { return isPinned(k) || DERIVED_TABS.has(tabBase(k)); }
  function isFileTab(k: TabKey): boolean { return tabBase(k) === 'editor'; }
  /** 지식 문서 탭(#5577 2026-12-11) — [지식] 목록에서 연 문서 하나. 뷰어가 자료 앱 몫이듯 지식 앱 몫이다. */
  function isKdocTab(k: TabKey): boolean { return tabBase(k) === 'kdoc'; }
  /** 탭이 속한 앱 — 뷰어(파일) 탭은 «자료» 앱, 지식 문서 탭은 «지식» 앱 것이다(거기서 열리고, 독엔 따로 칸이 없다).
   *  #5319 독 아래 줄 · 독의 켜진 칸 · 닫은 뒤 갈 곳(#5577 같은 앱 안에서만)이 이걸로 묶는다. */
  function appOf(k: TabKey): string { return isFileTab(k) ? 'files' : isKdocTab(k) ? 'knowledge' : tabBase(k); }
  //  #5577(원준 2026-12-11 «마지막 탭을 지웠을 때 다른 앱으로 넘어가지 않게 해줘. 그니까 기본 페이지가 있게. 웹브라우저 로고에서 탭 없을 때 화면 하나 만들고»)
  //   곁칸에서 켜진 앱인데 **탭이 하나도 없다** — 그 앱의 빈 화면(blankPage)을 보인다. 다른 탭을 켜거나 새 탭이 서면 걷힌다.
  //   저장하지 않는다(이 화면이 사는 동안만) — 다시 열면 그 칸의 첫 탭이다. 좁은 폭(서랍)은 탭 줄이 앱을 가리지 않으니 쓰지 않는다.
  let blankApp: string | null = null;
  //  끌어 옮기기(v2/pane-tabdrag)에 넘기는 손 — 보이는 칸 · 갈 수 있는 칸 · 고정 경계 · 놓은 자리.
  const dragHost: TabDragHost = {
    bars: (): DragBar[] => [...panes.values()]
      .filter((p) => !p.bar.hidden && !p.root.hidden && p.root.getClientRects().length > 0)
      .map((p) => ({ zone: p.zone, bar: p.bar, tabs: p.tabs, pane: p.root })),
    //  곁칸으로만 — 가운데 칸은 세션 전용, 아래 칸은 새 탭을 받지 않는다(lib/pane-tabs landZone · tabMenu 의 «보내기» 와 같은 규칙).
    //   아래 칸에 남은 옛 탭은 곁칸으로 끌어낼 수 있다.
    canGo: (key, from, to) => !narrow() && from !== to && to === 'side' && tabBase(key) !== 'sessions',
    range: (zone, key) => {
      const list = zoneTabs(zone as Zone);
      const pc = list.filter((k) => isPinned(k)).length;
      return isPinned(key) ? [0, Math.max(0, pc - 1)] : [pc, Math.max(pc, list.length - 1)];
    },
    reorder: (zone, key, to) => reorderTab(zone as Zone, key, to),
    moveTo: (key, from, to, at) => { openZone(to as Zone); moveTab(key, from as Zone, to as Zone, at); },
  };

  // ── 좁은 폭(≤900, MOBILE_MQ)의 **접힌 배치**(#4088 후속, 2026-09-23) ─────────────────────
  //  아래 칸은 좁은 폭에서 설 자리가 없다(세션 대화 위에 240px 를 얹으면 대화가 사라진다). 그래서 아래 칸의 탭을
  //  **곁칸(서랍)에 접어 넣어** 그린다 — 타임라인이 폰에서도 닿는다. 저장된 배치(lay)는 건드리지 않는다: 같은
  //  브라우저로 데스크톱 폭에 오면 원래 자리 그대로다. 부품은 한 벌만 — 문턱을 넘으면 반대쪽 칸의 것을 걷는다(onNarrow).
  const narrowMq = window.matchMedia(MOBILE_MQ);
  const narrow = (): boolean => narrowMq.matches;
  const handsetMq = window.matchMedia(HANDSET_MQ);   // #4443 폰 · 눕힌 폰. 서랍에 독을 안 세운다
  let sideActNarrow: TabKey | null = null;     // 서랍에서 켠 탭(아래 칸의 것일 수 있다) — 저장하지 않는다
  /** 그 칸에 **그려질** 탭 — 좁은 폭에선 곁칸이 아래 칸의 탭까지 든다. */
  const zoneTabs = (zone: Zone): TabKey[] => (narrow() ? (zone === 'side' ? [...lay.side, ...lay.bottom] : zone === 'bottom' ? [] : lay[zone]) : lay[zone]);
  /** 열쇠가 실제로 사는 칸(저장된 배치 기준) — 접힌 탭은 곁칸에 그려져도 아래 칸의 것이다. */
  const zoneOf = (key: TabKey): Zone | null => (['main', 'side', 'bottom'] as Zone[]).find((z) => lay[z].includes(key)) || null;
  /** 아래 칸이 지금 보이나 — 열려 있고 **탭이 있을 때만**(lib/pane-tabs bottomShown · #4443). */
  const bottomVisible = (): boolean => bottomShown({ bottomOn: lay.bottomOn, count: lay.bottom.length, narrow: narrow() });
  const dropPartFrom = (pane: Pane, key: TabKey): void => { const p = pane.parts.get(key); if (p) { p.destroy?.(); p.root.remove(); pane.parts.delete(key); } };

  function saveLayout(): void {
    if (loose) return;                          // 자투리 화면의 임시 배치를 정본으로 굳히지 않는다
    //  #5577 이 세션이 열어 둔 뷰어 탭 — 배치가 이 세션 것으로 맞춰진 뒤에만 적는다(viewerMem). 세션을 다시 열면 이 목록으로 돌아온다.
    if (viewerMem !== null && viewerMem === (curSession() || 'p' + id)) noteViewerTabs(viewerMem, viewerTabs().map((t) => t.key));
    if (EMBEDDED) return;                       // 끼워 넣은 판(미리보기 프레임 안) — 바깥 사람의 배치를 덮어쓰지 않는다
    try {
      const st = layoutStore();
      const map = st.p && typeof st.p === 'object' ? st.p : {};
      const saved = stripDerived(lay);             // #4225 붙은 앱 탭은 세션에서 나온다 — 배치엔 안 적는다
      map[String(id)] = saved;
      localStorage.setItem(LAYOUT_KEY, JSON.stringify({ ...st, p: map }));   // ...st — 표식(seeded)을 지우지 않는다 · #6256 후속 last 는 더 적지 않는다(물려받기 없앰)
      paneSyncTouch();   // #6256 — 다른 기기에서도 이 탭들이 보이게(보낼 것이 없으면 아무 일도 없다)
    } catch (_) { /* noop */ }
  }
  // ── #5319 기본 앱(원준 2026-11-06 «앱 탭도 항상 보이게 · 디폴트로 콘솔은 항상 켜져 있게 · 보이는 기본앱도 사람마다 커스텀 · 콘솔은 못 빼고») ──
  //  곁칸에 **늘 열려 있는 앱**. 브라우저(사람)마다 한 벌이라 프로젝트를 옮겨도 따라온다(배치 lay 는 프로젝트마다라 거기 안 적는다).
  //  기본 앱의 탭은 고정 탭처럼 × 가 없고 «닫기» 가 꺼지며, 화면을 열 때 없으면 곁칸에 다시 선다.
  //  더하기 · 빼기는 그 탭의 우클릭 [기본 앱으로 두기 / 기본 앱에서 빼기]. 자투리 화면(loose)은 곁칸에 앱이 없으니 건너뛴다.
  //  #5577(원준 2026-12-11) — 늘 있는 앱이 콘솔 하나에서 **넷**으로: 콘솔 · 프로젝트 · 자료 · 지식. «프로젝트는 왜 끌 수 있는거야 그것도 세션마다
  //   하나로 정해진거 아닌가 … 기본 창은 그 세션의 프로젝트여야» · «자료 앱도 그 프로젝트의 자료 탭은 기본으로 있어야지 … 자료탭을 삭제할 수는
  //   없어야할듯» — 이 넷은 그 세션의 프로젝트 자체(본문 · 자료 · 지식)와 세션 조작이라 닫을 일이 없다. 닫히는 것은 그 안에서 연 탭(뷰어 ·
  //   지식 문서 · 둘째 자료)뿐이다. 열쇠가 종류 이름 그대로인 첫 탭만 늘 있다('files' — 'files#2' 는 닫힌다).
  const DEFAULT_APPS_KEY = PANE_DEFAULT_APPS_KEY;   // #6256 사람이 더한 기본 앱도 서버와 맞춘다 — 맥미니에서 더한 앱이 맥북 곁칸에도 늘 열려 있게
  const isMustApp = (k: TabKey): boolean => MUST_APPS.includes(k);
  const readDefaultApps = (): TabKey[] => {
    try {
      const a = JSON.parse(localStorage.getItem(DEFAULT_APPS_KEY) || '[]');
      //  없앤 앱은 여기서 걸러진다 — 그대로 두면 이름도 내용도 없는 탭이 곁칸에 늘 선다(#6830 «프로젝트 대화»).
      const xs = Array.isArray(a) ? a.filter((k): k is TabKey => isTabKey(k) && ALL.has(tabBase(k)) && !isMustApp(k)) : [];
      return [...MUST_APPS, ...xs];
    } catch (_) { return [...MUST_APPS]; }
  };
  let defaultApps: TabKey[] = readDefaultApps();
  function isDefaultApp(k: TabKey): boolean { return !loose && defaultApps.includes(k); }
  /** 기본 앱이 곁칸에 다 서 있게 — 없으면 **앞에**(콘솔 바로 뒤) 세운다(켜지는 않는다). 다른 칸에 이미 있으면 거기 둔다.
   *  앞인 까닭: 처음 배치(A1) · «기본 배치로»(A7) · #4876 걷기(M1)가 전부 콘솔을 앞에 세운다 — 옛 배치에 없던 콘솔도 같은 자리에. */
  function ensureDefaultApps(): boolean {
    if (loose) return false;
    const miss = defaultApps.filter((k) => !lay.side.includes(k) && !lay.main.includes(k) && !lay.bottom.includes(k));
    if (!miss.length) return false;
    //  콘솔은 늘 맨 앞(#4876) — 콘솔이 이미 앞에 서 있으면 빠진 것은 그 뒤에 든다(옛 배치에 프로젝트만 없을 때 프로젝트가 콘솔 앞에 서지 않게).
    lay.side.splice(lay.side[0] === 'console' ? 1 : 0, 0, ...miss);
    return true;
  }
  function setDefaultApp(k: TabKey, on: boolean): void {
    if (isMustApp(k) && !on) return;
    defaultApps = on ? [...defaultApps.filter((x) => x !== k), k] : defaultApps.filter((x) => x !== k);
    try { localStorage.setItem(DEFAULT_APPS_KEY, JSON.stringify(defaultApps.filter((x) => !isMustApp(x)))); paneSyncTouch(); } catch (_) { /* 저장 못 해도 이번 화면은 바뀐다 */ }
    ensureDefaultApps();
    saveLayout(); paintAll();
  }
  //  #5577 지식 문서 탭 — 무엇을 펴 둔 탭인지 모르는 것(기억이 지워진 판 · 다른 브라우저에서 물려받은 배치)은 걷는다. 빈 «지식 문서» 가 서지 않게.
  function dropUnknownKdocs(): void {
    for (const z of ['main', 'side', 'bottom'] as const) {
      const keep = lay[z].filter((k) => !isKdocTab(k) || !!kdocOf(id, k));
      if (keep.length === lay[z].length) continue;
      lay[z] = keep;
      if (lay.act[z] && !keep.includes(lay.act[z]!)) lay.act[z] = keep[0] || null;
    }
    lay.pin = lay.pin.filter((k) => !isKdocTab(k) || !!kdocOf(id, k));
  }
  dropUnknownKdocs();
  ensureDefaultApps();
  saveLayout();   // loadLayout 의 교정(normalizeLayout)을 디스크에도 남긴다 — 갇힌 배치가 한 번 열고 끝나지 않게

  // ── 어느 탭을 보고 있었나는 **세션마다** 기억한다(원준 2026-08-20) ─────────────────
  //  칸에 무엇이 들어 있는지(탭의 종류)는 한 벌로 공유한다 — 프로젝트를 옮겨도 같은 도구 세트가 따라오는 게 맞고,
  //  새 세션도 그 세트를 그대로 물려받는다. 하지만 **그중 무엇을 켜 두고 일하는가**는 세션마다 다르다:
  //  이 세션은 웹을 띄워 두고, 저 세션은 타임라인을 본다. 그걸 매번 다시 고르게 하지 않는다.
  //  기록은 이 브라우저에(칸 배치와 같은 급의 보기 취향), 세션 id 로 — 없으면 공용 기본값(lay.act)으로 떨어진다.
  const ACT_KEY = PANE_ACT_KEY;   // 열쇠는 session-app-pane.ts 한 곳(앱빌더가 «앱 탭으로 열기» 를 미리 적는다 · #4632)
  //  ⚠ **`opts.sessionId` 를 쓰면 안 된다**(원준 2026-09-03 신고의 한 갈래) — 서랍에서 세션을 갈아 끼울 때
  //   이 셸은 다시 그리지 않으므로 그 값은 **처음 연 세션에 굳는다**. 그러면 '세션마다 기억한다'가 실은
  //   '이 창을 처음 연 세션에 전부 덮어쓴다'가 된다. 지금 보는 세션은 curSession() 만이 안다.
  const actKey = (): string => String(curSession() || ('p' + id));
  type ActMap = Record<string, Partial<Record<Zone, TabKey>>>;
  function readActs(): ActMap {
    try { const m = JSON.parse(localStorage.getItem(ACT_KEY) || '{}'); return m && typeof m === 'object' ? m as ActMap : {}; }
    catch (_) { return {}; }
  }
  function saveAct(zone: Zone, type: TabKey | null): void {
    if (loose) return;
    try {
      const m = readActs();
      const cur = { ...(m[actKey()] || {}) };
      if (type) cur[zone] = type; else delete cur[zone];
      m[actKey()] = cur;
      // 무한히 쌓이지 않게 — 오래된 것부터 접는다(브라우저 저장은 5MB 남짓이고, 세션은 수백 개가 된다).
      const keys = Object.keys(m);
      if (keys.length > 300) for (const k of keys.slice(0, keys.length - 300)) delete m[k];
      localStorage.setItem(ACT_KEY, JSON.stringify(m));
      paneSyncTouch();   // #6256 — 같은 세션을 다른 기기에서 열면 이 탭이 켜져 있다
    } catch (_) { /* noop */ }
  }
  /** 이 세션이 마지막으로 보던 탭을 되살린다 — 지금 칸에 실제로 들어 있는 것만(빠진 탭은 무시). */
  function applySessionAct(): void {
    blankApp = null;                              // #5577 빈 화면은 그 세션에서 탭을 닫은 결과다 — 다른 세션으로 갈아 끼우면 걷는다(격리 리뷰)
    if (loose) return;
    const mine = readActs()[actKey()];
    if (!mine) return;
    for (const z of ['main', 'side', 'bottom'] as Zone[]) {
      const t = mine[z];
      if (t && lay[z].includes(t)) lay.act[z] = t;
    }
  }
  applySessionAct();

  // ── 곁칸의 '보기 상태'는 세션마다 (원준 2026-09-03) ────────────────────────────────
  //  #1819 확정 원문: *"지식과 자료 위젯을 제외하고는 모두 다 각 세션에 딸려있는 거야 … 단 띄워져 있는
  //  창의 종류만 같은 프로젝트 안의 다른 세션들이 공유하게."* 그런데 **크기·접힘은 그 판정표에 없었고**,
  //  실제 구현은 브라우저 전역 한 값이었다(split.ts 의 `panes_side`·`panes_bottom` 키 하나씩). 그래서
  //  한 세션에서 곁칸을 넓히면 **모든 세션·모든 프로젝트가 같이 넓어졌다** — 결정된 적 없는 자리라 고친다.
  //   · 세션마다: 폭·높이 · 접힘(sideOn·bottomOn) · 활성 탭. (좌우 자리는 폭에서 자동으로 따라온다 — side-swap)
  //   · 공유(프로젝트): **탭의 종류**(칸에 무엇이 들어 있나) — 위 확정의 그 한 줄.
  //  ⭐ **물려받지 않는다**(원준 2026-09-03 "완전히 독립으로 해") — 끌어 본 적 없는 세션은 언제나 기본값이다.
  //   '마지막으로 쓰던 값'을 물려주면 방금 스쳐 본 세션의 폭이 다음 세션으로 새어 나가 독립이 깨진다.
  //   #1719 가 걱정한 '설정할 게 많다'는 **기본값이 늘 쓸 만한 자리**(곁칸 340)라는 것으로 답한다.
  const VIEW_KEY = 'pn_view_by_sess';
  type View = { sideW?: number; bottomH?: number; sideOn?: boolean; bottomOn?: boolean; sideLeft?: boolean; card?: boolean; cardFold?: boolean; cardPick?: boolean };   // sideLeft = 곁칸이 왼쪽(자리바꿈, #762) · card = 세션이 카드(#3870) · cardFold · cardPick = 카드의 최소화 · 고름(2026-10-10)
  function readViews(): Record<string, View> {
    try { const m = JSON.parse(localStorage.getItem(VIEW_KEY) || '{}'); return m && typeof m === 'object' ? m as Record<string, View> : {}; }
    catch (_) { return {}; }
  }
  function saveView(patch: View): void {
    if (loose || EMBEDDED) return;               // 자투리 화면·끼워 넣은 판의 임시 상태를 정본으로 굳히지 않는다
    try {
      const m = readViews();
      const k = actKey();
      m[k] = { ...(m[k] || {}), ...patch };
      const keys = Object.keys(m);
      if (keys.length > 300) for (const kk of keys.slice(0, keys.length - 300)) delete m[kk];   // act 맵과 같은 상한
      localStorage.setItem(VIEW_KEY, JSON.stringify(m));
    } catch (_) { /* noop */ }
  }

  //  ⭐ 이름만은 **셸 목록**에서 가져온다(#2579 — 판단은 lib/door-name.ts 한 자리에).
  //   `detail` 은 이 탭을 열 때 한 번 읽고 마는데(refreshDetail 은 마운트와 「프로젝트 상세」 변경에서만 돈다),
  //   이름은 다른 화면에서도 바뀐다 — 프로젝트 탭 상세, 사이드바 줄 더블클릭. 그래서 종전엔 이 문패만
  //   **탭을 닫았다 열기 전까지 옛 이름을 들고 있었다**(8초 틱은 옛 값으로 다시 그릴 뿐이다).
  const looseCopy = () => {
    const sid = curSession();
    const row = sid ? findSessIn(opts.data().sessions, sid) : null;   // #6123 — 대화 uuid 로 열린 창도 그 세션(lib/sess-find)
    return unassignedSessionCopy(sessionLivelyMode(row?.raw));
  };
  const pj = (): any => {
    if (loose) return { id: 0, name: looseCopy().title };
    const base = (detail && detail.project) || { id, name: '프로젝트 #' + id };
    const name = doorProjectName(opts.data().projects as any, id, String(base.name || ''));
    return name === base.name ? base : { ...base, name };
  };

  // ── 발자취 — **세션마다 한 벌**, 그릇은 셸이 쥔다(원준 2026-08-20) ─────────────────
  //  왜 타임라인 칸이 아니라 여기서 만드나: 재료는 세션 화면(session-chat)이 대화를 읽으며 흘려 준다.
  //  그릇이 그 칸의 것이면 **칸을 닫았다 열 때마다 그 세션이 한 일이 통째로 사라진다** — 그릇은 세션 화면과
  //  같은 수명이어야 한다. 그래서 셸이 쥐고, 타임라인 칸은 이 자리를 자기 몸에 들이기만 한다.
  //  담기는 것 두 갈래: ① 트랜스크립트(내가 올린 지시 + 그 지시로 남은 것) ② 서버에 남은 작업 기록.
  const trailHost = el('div', { class: 'pn-tlhost' });
  let trailSid: string | null = null;
  let trailW: TimelineHandle | null = null;
  let trailCut = false;   // #6123 — 지금 발자취가 뒤쪽만 담았나(얇은 판 상한) · #6308 서버 판정(옛 대화가 빠지거나 앞이 잘려도)
  let trailHeadTitle: string | null | undefined;   // #6308 — 구 서버는 undefined, 첫 지시를 모르면 null

  // ── 산출물 열기(#1819 안 A) ─────────────────────────────────────────────────
  //  타임라인은 '무엇이 나왔나'만 안다. **어디로 여는지는 여기가 안다** — 세션 폴더·프로젝트 자료·곁칸을 아는 건 셸이다.
  //  ⚠ 도구가 준 경로는 절대·상대가 섞여 온다. 세션 폴더(row.dir) 기준으로 상대화해야 파일 API 가 연다.
  //  ⚠ any 로 두지 않는다 — 종전의 `row.dir`(목록 행에 없는 필드)이 any 라서 조용히 '' 로 컴파일됐다. Sess 면 없는 필드는 빌드가 막는다.
  const sessRow = (sid: string): Sess | null => findSessIn(opts.data().sessions, sid) ?? null;   // #6123 — 세션의 어느 이름으로든
  /** 세션 폴더 기준 상대경로. 그 밖(다른 폴더의 절대경로)이면 null — 열 수 없는 것에 버튼을 달지 않기 위해서다. */
  /** 경로 구분자 무관 정규화 — 노드가 윈도우면 `C:\Users\…\project\3966` 처럼 온다(src/terminal/node-upload-coord.ts 와 같은 규칙). */
  //  (slash · isAbs 는 lib/path-open 의 것 — 터미널 경로 열기와 한 벌이다.)
  /** 세션 작업 폴더. ⚠ 목록 행(Sess)은 dir 을 안 옮겨 싣는다(views.ts mergeSessions) — 서버가 준 원본(raw)에만 있다.
   *  종전엔 `row.dir` 을 읽어 **늘 빈 문자열**이었고, 도구가 준 절대경로가 전부 «세션 폴더 밖» 으로 떨어졌다(2026-09-23 실측). */
  const sessDir = (sid: string): string => slash(String(sessRow(sid)?.raw?.dir ?? ''));
  const sessNode = (sid: string): string | null => { const r = sessRow(sid); return r && r.node ? String(r.node) : null; };
  /** 노드가 켜져 있나 — 원본 행의 node 는 {id,name,online} 이다(views.ts mergeSessions 주석). 모르면 켜진 것으로 본다. */
  const nodeOnline = (sid: string): boolean => { const n = sessRow(sid)?.raw?.node; return !(n && typeof n === 'object' && n.online === false); };
  function relOf(sid: string, p: string): string | null {
    const raw = slash(String(p || ''));
    if (!raw) return null;
    if (!isAbs(raw)) return raw.replace(/^\.\//, '');            // 이미 상대경로
    const dir = sessDir(sid);
    if (dir && raw.startsWith(dir + '/')) return raw.slice(dir.length + 1);
    return null;
  }
  /** 세션 작업 폴더가 이 프로젝트의 폴더(또는 그 하위)인가 — 맞으면 프로젝트 폴더 기준 오프셋('' 또는 'sub/a').
   *  ⚠ 이름 추측이 아니라 좌표 규약이다 — 프로젝트 폴더는 어느 노드에서나 `<공유 루트>/project/<id>` 다
   *   (src/terminal/node-upload-coord.ts projectOffsetOfSessionDir 과 **같은 규칙**: 한쪽만 고치면 두 판정이 갈린다). */
  function projectOffsetOfDir(dir: string, pid: number): string | null {
    if (!dir || !(pid > 0)) return null;
    const m = slash(dir).match(/\/(?:project|legacy-project)\/(\d+)(?:\/(.+))?$/);
    if (!m || Number(m[1]) !== pid) return null;
    return m[2] ? m[2] : '';
  }
  //  노드 세션은 `node=` 를 실어야 그 노드의 파일이다(files.ts nodeQ 와 같은 규칙) — 없으면 게이트웨이 fs 를 뒤져 404.
  const fileUrlOf = (sid: string, rel: string): string => {
    const node = sessNode(sid);
    return '/api/ui/terminal/sessions/' + encodeURIComponent(sid) + '/file?path=' + encodeURIComponent(rel) + (node ? '&node=' + encodeURIComponent(node) : '');
  };

  function openOut(sid: string, o: TlOut): void {
    if (o.kind === 'url' && o.url) {
      // 앱이면 곁칸에 띄우고(작업하던 자리를 안 떠난다), 브라우저면 새 탭 — aside-slot 규약 그대로.
      if (canOpenInAside() && openInAside({ key: 'out:' + o.url, title: o.label, url: o.url })) return;
      window.open(o.url, '_blank', 'noopener');
      return;
    }
    const rel = relOf(sid, String(o.path || ''));
    if (!rel) { toast('이 파일은 세션 폴더 밖에 있어 여기서 열 수 없습니다.', true); return; }
    //  산출물은 **뷰어 칸**에서 연다 — 자료 칸이 파일을 열 때와 같은 길(openViewerAt). 종전엔 ① window 에 신호를 뿌려
    //   아무 칸도 못 받았고(셸은 자기 곁칸에서만 듣는다) ② 그 밖은 새 탭에 날 주소를 열어 폰에선 로그인 창이 떴다(2026-09-23 실측).
    //  노드 세션은 **노드의 파일을 직접** 읽는다(세션 출처) — 게이트웨이의 프로젝트 사본은 Stop 훅(project-push)이 밀어 올릴 때까지
    //   늦고, 방금 나온 산출물은 꼭 그 사이에 있다. 노드가 꺼져 있으면(online:false) 그 사본이 유일한 길이라 아래 프로젝트 갈래로.
    const node = sessNode(sid);
    //  프로젝트 세션의 작업 폴더는 곧 프로젝트 폴더(또는 그 하위)다 — 그러면 프로젝트 자료로 연다(고치기·기억·살아 있는 미리보기가 산다).
    const off = id > 0 ? projectOffsetOfDir(sessDir(sid), id) : null;
    //  #5869 — 노드에서 직접 읽되, 그 파일의 프로젝트 자료 경로(alt)를 함께 보낸다. 세션이 끝났거나 다시 이어 번호가 바뀌면
    //   세션 파일 API 는 404(session-gone)를 준다 — 종전엔 그 자리에서 «파일을 읽지 못했어요» 로 끝났다(원준 2026-12-02).
    //   뷰어가 못 읽으면 Stop 훅이 올려 둔 프로젝트 사본으로 넘어간다.
    if (node && nodeOnline(sid)) { openViewerAt({ path: rel, sid, node, alt: off !== null ? (off ? off + '/' + rel : rel) : null }); return; }
    if (off !== null) { openViewerAt({ path: off ? off + '/' + rel : rel }); return; }
    //  옛 배치(세션 폴더 안의 ./project 링크) — 그 아래면 역시 프로젝트 자료.
    if (id > 0 && (rel === 'project' || rel.startsWith('project/'))) { openViewerAt({ path: rel.replace(/^project\/?/, '') }); return; }
    //  그 밖(프로젝트 없는 세션·개인 폴더 세션)은 세션 폴더의 파일로 — 뷰어가 세션 파일 API 로 읽는다(보기·내려받기, 고치기는 없다).
    openViewerAt({ path: rel, sid, node: sessNode(sid) });
  }

  /** 그림 산출물의 축소본 — <img src> 는 Authorization 을 못 실으므로 받아서 blob 으로 물린다. */
  async function thumbOf(sid: string, o: TlOut): Promise<string | null> {
    const rel = relOf(sid, String(o.path || ''));
    if (!rel) return null;
    const headers: Record<string, string> = {};
    const tok = localStorage.getItem(TOKEN_KEY); if (tok) headers.Authorization = 'Bearer ' + tok;
    try {
      const res = await fetch(apiUrl(fileUrlOf(sid, rel)), { headers, credentials: 'same-origin' });
      if (!res.ok) return null;
      const b = await res.blob();
      if (b.size > 4_000_000) return null;                                 // 너무 큰 그림은 타일로 쓰지 않는다
      return URL.createObjectURL(b);
    } catch (_) { return null; }
  }
  //  #6165 — 세션 화면이 그 자리에서 새 id 를 이어받은 기록(옛 id → 새 id · rekeySession 이 적는다). 세션 화면을 붙일 때의 id 로 굳은 자리
  //   (발자취의 파일 열기 · 머리줄 [붙은 앱])가 «지금의» id 를 여기서 읽는다. 다시 붙이면(새 mountSession) 처음부터 새 id 라 볼 일이 없다.
  const renamed = new Map<string, string>();
  const idNow = (sid: string): string => { let s = sid; for (let i = 0; i < 8 && renamed.has(s); i++) s = renamed.get(s)!; return s; };
  function trailFor(sid: string | null): TimelineHandle | null {
    if (!sid) { trailSid = null; trailW = null; trailHost.replaceChildren(); return null; }
    if (trailSid === sid && trailW) return trailW;
    trailSid = sid; trailW = null;
    trailHost.replaceChildren();
    const nm = findSessIn(opts.data().sessions, sid);   // #6123
    const w = createTimeline(trailHost, {
      //  세션 id 는 부를 때 읽는다(#6165 idNow) — 이 그릇의 세션이 그 자리에서 새 id 를 이어받았으면(rekeySession) 그 id 로 파일을 연다.
      onOpen: (o) => openOut(idNow(sid), o),
      thumb: (o) => thumbOf(idNow(sid), o),
      scope: (nm && nm.label) || '이 세션',
      chapters: true,      // 지시 하나 = 한 장, 그 아래 그 지시로 일어난 일
      allSays: true,       // 아직 아무것도 안 남은 지시도 그 자리에 — 내가 뭘 시켰나가 이 화면의 줄기다
      empty: '아직 기록이 없습니다. 이 세션에 일을 시키면 여기에 보입니다.',
    });
    trailW = w;
    // ★ 세션 **전체**를 얇은 판으로 한 번에 붓는다(#1819 원준 2026-08-21).
    //  종전엔 재료가 대화창이 읽은 창(꼬리 1.5MB)뿐이라, 20MB 세션에서 질문 15개 중 14개가 창 밖이었다 —
    //  화면엔 2줄만 떴고 그게 "누락이 엄청 많다"의 실체다. 얇은 판은 같은 내용의 2.24% 라 통째로 받아도 가볍다.
    //  #6123 — 대화 uuid 주소로 연 창이면 정확한 id 로는 행을 못 찾아, 노드 세션인데도 박스 경로로 **뒤쪽만** 읽었다(콘솔의 «처음 시킨 것:
    //   승인» · 상민님 2026-12-12 신고). 세션의 어느 이름으로든 찾고, 주소는 그 세션의 정본 id 로 묻는다.
    const row = findSessIn(opts.data().sessions, sid) as any;
    trailCut = false;
    trailHeadTitle = undefined;
    void loadThinTrail(w, { id: (row && row.id) || sid, node: (row && row.node) || null, logId: (row && row.raw && row.raw.claudeSessionId) || null })
      .then((r) => {
        if (dead || trailW !== w) return;
        //  #6308 — 앞이 잘렸나는 서버의 판정(headCut)을 믿는다 — 옛 대화를 빼거나 앞을 잘라 이어 붙이면 from 이 0 이어도 잘린 것이다.
        trailCut = !!(r.ok && r.headCut);
        trailHeadTitle = r.ok && r.headCut ? r.headTitle : undefined;
        // 얇은 판마저 상한을 넘긴 초대형 세션 — 앞이 잘렸다는 사실만 조용히 밝힌다.
        if (r.ok && r.from > 0) w.setNote('세션 기록이 아주 길어 뒤쪽만 불러왔습니다. 앞부분은 가운데 대화에서 볼 수 있습니다.');
      });
    void loadSessionActivities(sid).then((items) => { if (!dead && trailW === w) w.addAll(items); });   // 그릇이 그대로면 붓는다(#6165 — 그새 새 id 를 이어받았어도 같은 세션이다)
    return w;
  }

  // 세션에 딸린 칸들(타임라인·웹·편집기)에게 '보는 세션이 바뀌었다'를 알린다 — 각자 자기 것을 그 세션 것으로 갈아입는다.
  const sessSubs = new Set<(sid: string | null) => void>();
  //  #6256 다른 기기에서 탭의 **내용**(웹 주소 · 뷰어 파일 · 지식 문서)이 바뀌었다 — 사람이 이 창에 돌아왔을 때 부품들에게 알린다(PartCtx.onContent).
  const contentSubs = new Set<() => void>();
  //  #4225 붙은 앱 탭의 구독(syncSessApps) — announceSession 이 부르므로 **그보다 먼저** 선언한다(아래에 두면 마운트 중
  //   세션이 바뀌는 길이 생기는 순간 TDZ 로 화면이 통째로 죽는다 — panes 선언 머리말과 같은 함정).
  let sessAppOff: (() => void) | null = null;
  let sessAppSid: string | null = null;
  //  #5713 요청 탭의 구독(syncSessAsks) — 같은 까닭으로 여기 선언한다.
  let sessAskOff: (() => void) | null = null;
  let sessAskSid: string | null = null;
  let sessAskIds: ReadonlySet<string> = new Set();   // 지금 세션의 열린 요청 id — 주소에서 짚으러 왔을 때 «내 세션 것인가» 를 가른다
  function curSession(): string | null {
    const sp = panes.get('main')?.parts.get('sessions');
    return sp && sp.currentSession ? sp.currentSession() : (opts.sessionId || null);
  }
  function announceSession(sid: string | null): void {
    //  #5577 뷰어 탭부터 그 세션 것으로 — 부품에게 알리기 **전에**. 걷힐 뷰어가 먼저 알림을 받으면 빈 안내를 한 번 그린다.
    syncSessViewers();
    for (const fn of [...sessSubs]) { try { fn(sid); } catch (_) { /* 한 칸이 넘어져도 나머지는 간다 */ } }
    syncSessApps();
    syncSessAsks();
  }

  const ctx: PartCtx = {
    id,
    //  ⚠ 이 두 값은 **자리표시**다 — 실제 부품은 ctxFor(탭 열쇠)가 덮어쓴 사본을 받는다(아래).
    //   여기 그대로 쓰이는 곳은 없지만, 셸이 부품 없이 쓰는 길(뷰어 라우팅의 memKey 등)이 형을 맞춰야 한다.
    slot: 'sessions',
    slotKey: () => String(curSession() || ('p' + id)),
    data: opts.data,
    detail: () => detail,
    dead: () => dead,
    onChanged: () => { void refreshDetail(); opts.onProjectChanged?.(); },
    openSettings: () => openSettings(),
    sessionId: opts.sessionId || null,
    onSessionPicked: (sid) => { trailFor(sid); announceSession(sid); opts.onSessionPicked?.(sid); applySessionAct(); applyView(); paintAll(); },
    // 세션 화면을 붙일 때 **그 세션의 발자취 그릇**을 함께 넘긴다 — 대화가 읽히는 대로 타임라인 칸이 자란다.
    //  머리줄 [자료](#4088 후속) — 자료 칸(프로젝트 없는 세션은 세션 폴더 칸)을 보이게 한다. 배선만 넘긴다(무엇을 켤지는 셸이 안다).
    //  #4443 머리줄 [붙은 앱]: 이 세션에 붙은 앱 목록(탭과 같은 한 벌)과 그 앱 탭을 여는 함수(곁칸 [앱]을 다시 눌렀을 때와 같은 openSessAppTab).
    mountSession: opts.mountSession ? (host, sid) => opts.mountSession!(host, sid, { trail: trailFor(sid), openFiles: () => showPart(loose ? 'sessfiles' : 'files'), filesLabel: loose ? '세션 파일' : '자료',
      appDoor: { watch: (fn) => watchSessionApps(idNow(sid), (apps) => fn(apps.length ? { title: sessAppTabTitle(apps), count: apps.length, icon: sessAppDoorIcon(apps, 'sc-act-ic') } : null)), open: () => openSessAppTab() } }) : undefined,
    onSessionCreated: (row) => { opts.onSessionCreated?.(row); paintDoor(); },
    curSession: () => curSession(),
    onSession: (fn) => { sessSubs.add(fn); return () => { sessSubs.delete(fn); }; },
    trailHost: () => trailHost,
    trailItems: () => (trailW ? trailW.items() : []),   // #4876 콘솔 — 발자취 재료를 읽기만(그릇은 타임라인 칸의 것)
    trailHeadCut: () => !!trailW && trailCut,            // #6123 — 콘솔의 «처음 시킨 것» 이 뒤쪽만 담은 발자취를 믿지 않게
    trailHeadTitle: () => (trailW && trailCut ? trailHeadTitle : undefined),   // #6308 — 그때의 «처음» 제목(서버가 준 것)
    // 세션에 딸린 값(웹 주소·편집 중인 파일)의 저장 열쇠. 세션이 없을 때만 프로젝트로 떨어진다(새 세션 자리).
    memKey: () => curSession() || 'p' + id,
    onContent: (fn) => { contentSubs.add(fn); return () => { contentSubs.delete(fn); }; },
    // 부품끼리의 신호가 도는 **울타리**. 아래 wrap 은 이 객체보다 나중에 만들어지지만, 부르는 것은 늘
    //  부품이 살아 있을 때(그때는 이미 있다)라 게터로 둔다.
    paneRoot: () => wrap,
  };

  // ── 골격 ──
  const door = el('header', { class: 'pn-door' });
  const colMain = el('div', { class: 'pn-col' });
  const body = el('div', { class: 'pn-body' });
  const wrap = el('div', { class: 'pn-wrap' }, door, body) as HTMLElement;
  applyHeadH(wrap, savedHeadH());   // #5319 — 지난번에 끌어 둔 머리 줄 높이(기본이면 아무것도 안 적는다 — #5858 기본 = 가장 얇은 52)
  host.replaceChildren(wrap);
  // #3784 — 문패 우클릭 = 이 프로젝트의 메뉴(사이드바 행과 같은 것). 프로젝트 없는 세션 화면(loose)엔 안 단다.
  if (!loose) { door.dataset.ctx = 'project'; door.dataset.pid = String(id); }
  // #3784 — 곁칸 빈 자리 우클릭 = 이 화면의 배치 조작(사이드바에 앱 추가 · 새 세션 · 배치 되돌리기). 프로젝트 설정은 문패의 [프로젝트 상세] 에 있다.
  //  탭마다 곁칸이 한 벌씩 살므로(#1819) 표면도 **이 wrap 에 묶는다**(전역 이름이 아니라 닫힌 값).
  bindCtxSurface(wrap, () => asideRows());
  function asideRows(): CtxRow[] {
    //  어디서 불러도 곁칸에 넣는다 — 가운데 칸(세션)은 세션만, 아래 칸에는 새로 열지 않는다(#4443 원준 10-05 «아래칸에 여는거 우리 안하기로»).
    const zone: Zone = 'side';
    const adds: CtxRow[] = PART_DEFS.filter((d) => d.type !== 'sessions' && d.pickable !== false).map((d) => ({
      //  #4233: 탭 · [+] 고르기와 같은 그림(PART_DEFS.icon). 종전엔 여기서 따로 고르다 「프로젝트」만 묶음 그림(layers)으로 떨어졌다.
      label: d.name, icon: pnIconName(glyphAt(d.icon, 15)),
      run: () => { openZone(zone); addPart(zone, d.type); },
    }));
    return [
      { label: '사이드바에 앱 추가', icon: 'plus', sub: adds },
      { label: '새 세션', icon: 'sessNew', run: () => newSession() },
      { sep: true, label: '' },
      { label: '기본 배치로 되돌리기', icon: 'columns', run: () => resetLayout() },
    ];
  }

  // 칸 하나 = 탭 줄 + 본문. 부품은 탭을 옮겨도 **살아 있는 채로** 따라간다(대화·스크롤 보존).
  //
  //  ★ 탭 줄(bar)은 두 조각이다 — **미끄러지는 탭 띠(tabs)** + **못 박은 손잡이(tail: 모두 보기·＋·접기)**.
  //   종전엔 셋이 한 띠 안에 있어서, 탭이 칸 폭을 넘기는 순간 ＋·접기까지 함께 밀려 화면 밖으로 사라졌다
  //   (원준 2026-08-20 신고 "탭 공간이 부족해 가려져서 ×로 지우거나 ＋를 하기 힘들다" — 곁칸 기본 폭 339px 에
  //   부품 9개를 넣으면 띠가 884px 이라 ＋는 x=1918, 즉 칸 밖이었다). 손잡이를 띠 밖에 두면 탭이 몇 개가 되든
  //   ＋·접기는 늘 같은 자리에 있고, 가려진 탭은 [모두 보기]로 골라 켜거나 거기서 ×로 뺀다.
  //   (Pane 의 모양과 `panes` 맵은 **함수 맨 앞**에 있다 — 왜 거기여야 하는지는 그 자리 주석.)
  const ros: ResizeObserver[] = [];

  function makePane(zone: Zone): Pane {
    const tabs = el('div', { class: 'pn-tabs', role: 'tablist' });
    const tail = el('div', { class: 'pn-tabtail' });
    const bar = el('div', { class: 'pn-tabbar' }, tabs, tail);
    const bodyEl = el('div', { class: 'pn-pane-body' });
    //  tabindex -1: 좁은 폭의 서랍으로 열릴 때 초점이 안으로 들어온다(mobile.ts setAsideTarget). 탭 순서엔 안 낀다.
    const root = el('section', { class: 'pn-pane', 'data-zone': zone, tabindex: '-1' }, bar, bodyEl);
    const p: Pane = { zone, root, bar, tabs, tail, bodyEl, parts: new Map(), act: null, frozen: null, frozenAct: null, unfreeze: null };
    //  탭 끌어 옮기기(같은 줄 안 · 다른 칸으로)는 v2/pane-tabdrag 가 맡는다 — 탭마다 pointerdown 에서 시작한다(tabEl).
    //  마우스로 닫은 뒤 얼려 둔 폭은 **줄에서 손을 떼면** 푼다(크롬·사파리) — 그때 비로소 남은 탭들이 폭을 다시 나눈다.
    bar.addEventListener('pointerleave', () => thaw(p));
    //  줄의 빈 자리 우클릭 — 닫은 탭 다시 열기 · 파일 탭 모두 닫기. 둘 다 할 게 없으면 곁칸 빈 자리의 메뉴(사이드바에 앱 추가…)가 뜬다.
    //   탭 위의 우클릭은 탭이 스스로 받는다(tabEl — 여기까지 오지 않는다).
    bindCtx(bar, () => { const rows = stripMenuRows(zone); return rows.length ? rows : null; });
    //  빈 자리를 두 번 누르면 [+](크롬·사파리의 «새 탭»). 탭 위의 두 번 누르기는 건드리지 않는다.
    tabs.addEventListener('dblclick', (e: MouseEvent) => {
      if (e.target !== tabs) return;
      (tail.querySelector('.pn-tab-add') as HTMLElement | null)?.click();
    });
    //  키보드(WAI-ARIA 탭 패턴) — ←/→/Home/End 로 탭 사이를 옮겨 다니고(Enter·Space 로 켠다), Delete·Backspace 로 닫는다.
    tabs.addEventListener('keydown', (e: KeyboardEvent) => onTabsKey(p, e));
    // 세로 휠로도 띠가 미끄러지게 — 가로 막대는 디자인상 숨겨 두어서(scrollbar-width: none) 마우스만 쓰는
    //  사람에겐 잡을 데가 없다. 넘칠 때만 가로채고, 그때도 Shift(브라우저 기본 가로 스크롤)는 그대로 둔다.
    tabs.addEventListener('wheel', (e: WheelEvent) => {
      if (e.shiftKey || !e.deltaY) return;
      if (tabs.scrollWidth <= tabs.clientWidth + 1) return;
      e.preventDefault();
      tabs.scrollLeft += e.deltaY;
    }, { passive: false });
    tabs.addEventListener('scroll', () => syncMore(p), { passive: true });
    // 칸 폭이 바뀌면(경계 끌기·창 크기·곁칸 여닫기) '가려진 탭이 있다'를 다시 잰다.
    if (typeof ResizeObserver === 'function') { const ro = new ResizeObserver(() => fit(p)); ro.observe(tabs); ros.push(ro); }
    panes.set(zone, p);
    return p;
  }

  /** 띠가 넘치는가 — 넘칠 때만 손잡이 왼쪽 그늘을 켠다(안 넘치면 군더더기다). */
  function syncMore(p: Pane): void {
    p.bar.classList.toggle('has-more', p.tabs.scrollWidth > p.tabs.clientWidth + 1);
    edgeFade(p.tabs);
  }
  /** #5319 파일 탭 줄 — 켜진 탭을 통째로 보이는 자리로(그 × 까지). 폭을 다시 잰 뒤에 맞춰야 한다(먼저 맞추면 폭이 바뀌며 어긋난다).
   *  scrollIntoView 는 쓰지 않는다 — 넘침을 감춘 조상 칸까지 밀어 화면이 통째로 비뚤어진다. */
  function revealSubOn(p: Pane): void {
    const on = p.tabs.querySelector('.pn-tabwrap.on:not(.pn-sub-off)') as HTMLElement | null;
    if (!on) return;
    const r = on.getBoundingClientRect();
    const b = p.tabs.getBoundingClientRect();
    //  #6629 왼쪽에 붙은 앱 탭(pn-stick) 밑으로 켜진 탭이 숨지 않게 — 그 폭만큼 왼쪽 경계를 민다.
    const st = on.classList.contains('pn-stick') || p.tabs.classList.contains('no-stick') ? null : p.tabs.querySelector('.pn-tabwrap.pn-stick') as HTMLElement | null;
    const lead = st ? st.getBoundingClientRect().width : 0;
    if (r.right > b.right - 8) p.tabs.scrollLeft += r.right - b.right + 8;     // 줄 안 여백(4)까지 — 끝 탭이면 끝까지 민다
    else if (r.left < b.left + 8 + lead) p.tabs.scrollLeft -= b.left + lead - r.left + 8;
    edgeFade(p.tabs);
  }
  /** #5319 옆으로 미는 줄(머리 줄 독 · 독 아래 탭 줄)의 잘린 쪽 끝을 흐린다 — 반쯤 잘린 이름표가 «깨진 것» 이 아니라 «더 있다» 로 읽히게. */
  function edgeFade(sc: HTMLElement): void {
    //  끝에서 몇 px(줄 안 여백) 모자란 것은 «다 밀었다» 로 친다 — 아니면 맨 끝 탭의 × 위에 흐림이 덮인다(실측: 2px 모자라 흐림이 남았다).
    const max = sc.scrollWidth - sc.clientWidth;
    sc.classList.toggle('fade-l', max > 6 && sc.scrollLeft > 6);
    sc.classList.toggle('fade-r', max > 6 && max - sc.scrollLeft > 6);
  }
  //  #5319 머리 줄 독 아래 탭 줄은 켜진 앱의 탭만 세운다 — 나머지(pn-sub-off)는 폭을 나눠 갖지 않는다.
  const wrapsOf = (p: Pane): HTMLElement[] => [...p.tabs.children].filter((n) => n.classList.contains('pn-tabwrap') && !n.classList.contains('pn-sub-off')) as HTMLElement[];

  /** 탭 폭을 **재서** 정한다(원준 2026-08-20: "충분히 다 보여줄 수 있는데 접는 일은 절대 없게").
   *
   *  #3870 «곁칸 탭 관리»(2026-09-30) — 종전엔 «전부 펴거나 · 켜진 탭만 남기고 전부 접거나» 둘뿐이라, 곁칸을 620px 로
   *  넓혀도 탭 열 개 중 아홉이 같은 눈 아이콘이었다. 이제 세 단계다(lib/pane-tabs planTabs):
   *   ① 들어가면 이름을 다 편다 → ② 모자라면 **긴 이름부터** 줄인다(짧은 이름은 그대로) → ③ 그래도 모자라면 켜진 탭만 이름을
   *   남기는 단계까지 줄인다 → 밀집 상태에서는 선택 탭도 정사각 아이콘 → 넘치면 스크롤과 전체 목록을 쓴다.
   *
   *  ⚠ 잴 때는 **가장 너그러운 상태**(이름 다 펴고 ⌄ 숨긴 채)로 되돌려 놓고 잰다. 접힌 상태에서 재면 '한 번 접히면 넓혀도
   *   안 펴지는' 이력(hysteresis)이 생긴다. ②·③ 이면 ⌄ 가 서므로 그 폭을 뺀 줄에 다시 앉힌다. 폭을 읽는 순간 레이아웃이
   *   동기 계산되므로 이 되돌림은 화면에 안 보인다.
   *  ⚠ 얼려 둔 줄(마우스로 닫은 직후)은 재지 않는다 — 다시 나누면 다음 × 가 커서 밑에서 달아난다(thaw 가 푼 뒤에 잰다). */
  function fit(p: Pane): void {
    if (p.frozen) { syncMore(p); return; }
    const wraps = wrapsOf(p);
    p.bar.classList.remove('compact', 'shrunk', 'has-more', 'icon-tabs');
    p.tabs.classList.remove('mk-on', 'mk-jump');               // #6629 옮겨 가던 밑줄 층은 옛 줄 폭(--mk-w)을 쥐고 있어, 줄이 좁아지면 다 들어가는데도 «넘쳤다» 로 셈하게 했다([n ▾] 가 서서 탭을 더 밀었다)
    for (const w of wraps) { w.style.width = ''; w.style.height = ''; }
    restoreTitles(p);
    const full = p.tabs.clientWidth;
    if (!full || !wraps.length) { syncMore(p); return; }       // 접힌 칸·숨은 칸 — 보일 때 ResizeObserver 가 다시 부른다
    //  #5319 독 아래 탭 줄(dock-sub)의 고정 탭(기본 앱)은 이름을 보인다 — 계획기에 «고정» 으로 넘기면 접힌 폭만 받아 «콘..» 이 된다(실측 — 그땐 76).
    const subRow = p.root.classList.contains('dock-sub');
    const tabsIn = wraps.map((w) => ({ natural: w.getBoundingClientRect().width, active: w.classList.contains('on'), pinned: !subRow && w.classList.contains('pinned') }));
    //  탭이 나눠 쓸 폭 = 띠 안 폭 − 좌우 안 여백 − 탭 사이 간격(#4443 탭 새 옷 — lib/pane-tabs stripRoom 머리말).
    const cs = getComputedStyle(p.tabs);
    const room = (cw: number): number => stripRoom(cw, parseFloat(cs.paddingLeft) || 0, parseFloat(cs.paddingRight) || 0, parseFloat(cs.columnGap) || 0, wraps.length);
    //  #5319 독 아래 파일 탭 줄(3안 — 뷰어의 이름 줄 자리) — 한 줄. #5577(2026-12-12 «여전히 너무 긴데» → «다른 탭은 늘 이름만»):
    //   이 줄은 자리가 넉넉해도 늘 접는다(nameOnly) — 켜진 탭만 아이콘 · 이름(216 까지), 나머지는 아이콘을 빼고 이름만 84.
    //   그래도 넘치면 줄이 옆으로 미끄러지고(끝은 흐림) [n ▾] 목록이 전부를 말한다.
    const sub = p.root.classList.contains('dock-sub');
    const met = sub ? SUB_TAB_METRICS : TAB_METRICS;
    let plan = planTabs(tabsIn, room(full), met);
    if (plan.mode !== 'full') {
      p.bar.classList.add('shrunk');                            // ⌄ 가 선다 — 그 폭을 뺀 줄에 다시 앉힌다
      plan = planTabs(tabsIn, room(p.tabs.clientWidth), met);
    }
    //  아주 좁은 곁칸(240 안팎)에선 탭 하나도 줄보다 넓다 — 줄 폭에서 멈추고 이름은 가운데를 줄인다(아이콘 · × 가 잘려 나가지 않게).
    if (sub) { const cap = Math.max(met.icon, Math.floor(room(p.tabs.clientWidth))); plan = { ...plan, widths: plan.widths.map((w) => Math.min(w, cap)) }; }
    //  #6629 넘쳐서 옆으로 미는 줄 — 왼쪽에 붙은 앱 탭(pn-stick) 옆 자리를 켜진 탭이 쓴다: 이름만큼 넓히되(216 까지) 다음 탭이 살짝 보일 만큼(PEEK)은
    //   남겨 «옆에 더 있다» 가 읽히게 하고, 아주 좁으면 그 남은 폭까지 줄인다(붙은 탭 밑으로 숨지 않게).
    p.tabs.classList.remove('no-stick');
    if (sub && plan.overflow) {
      p.bar.classList.add('has-more');                          // [n ▾] 가 선다(A7) — 그 폭을 뺀 줄에 다시 앉힌다
      plan = planTabs(tabsIn, room(p.tabs.clientWidth), met);
      const PEEK = 36, STICK_MIN = 100;
      const inner = Math.floor(p.tabs.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0));
      const si = wraps.findIndex((w) => w.classList.contains('pn-stick'));
      let left = inner - (si >= 0 ? plan.widths[si] + (parseFloat(cs.columnGap) || 0) : 0);
      //   남은 폭이 이름을 못 읽을 만큼이면(곁칸 320 안팎) 앱 탭을 붙이지 않는다 — 켜진 파일 이름이 먼저고, 앱 탭은 왼쪽으로 밀려 조각이 보인다.
      if (left < STICK_MIN) { p.tabs.classList.add('no-stick'); left = inner; }
      plan = { ...plan, widths: plan.widths.map((w, i) => (!tabsIn[i].active || i === si ? w
        : Math.max(met.icon, Math.min(left, Math.max(w, Math.min(Math.ceil(tabsIn[i].natural), met.activeMax, left - PEEK)))))) };
    }
    wraps.forEach((w, i) => { w.style.width = plan.widths[i] + 'px'; w.style.height = plan.iconOnly ? plan.widths[i] + 'px' : ''; });
    p.bar.classList.toggle('icon-tabs', !!plan.iconOnly);
    //  #5577 독 아래 줄은 늘 접힌다(nameOnly) — 켜진 탭만 아이콘을 지키고 나머지는 이름만(lib/pane-tabs SUB_TAB_METRICS 머리말 · CSS 42-v2-dock «이름만 남은 탭»).
    p.bar.classList.toggle('compact', plan.mode === 'icons');
    fitTitles(p);
    if (sub) { revealSubOn(p); requestAnimationFrame(() => revealSubOn(p)); }   // #6629 줄 오른쪽 단추가 접힘(compact · icon-tabs)에 따라 서고 빠지면 줄 폭이 한 번 더 바뀐다 — 그 뒤에 한 번 더 켜진 탭을 보인다(좁은 곁칸에서 켜진 탭이 오른쪽에 잘리던 것)
    syncMore(p);        // 접고도 남는 넘침만 '더 있다'(그늘)로 말한다
  }
  //  파일 이름은 확장자를 먼저 빼고 끝을 줄인다(#6629 원준 2026-12-21 «곁...후비교 개에바» — 옛 가운데 말줄임을 걷었다 · lib/pane-tabs fitName).
  //   다른 탭(자료·지식…)은 짧은 이름이라 끝 말줄임(CSS) 그대로 둔다.
  let measureCtx: CanvasRenderingContext2D | null | undefined;
  function midEllipsis(full: string, px: number, font: string): string {
    if (measureCtx === undefined) measureCtx = document.createElement('canvas').getContext('2d');
    if (!measureCtx || px <= 0) return full;
    const ctx = measureCtx;
    ctx.font = font;
    return fitName(full, px, (t) => ctx.measureText(t).width);   // 줄이는 규칙(확장자 · 본 이름 · 끝 말줄임)은 lib/pane-tabs fitName
  }
  /** 폭을 입힌 뒤 — 넘친 파일 이름을 가운데 말줄임으로 바꾼다(온전한 이름은 툴팁·읽어 주는 이름이 그대로 갖는다). */
  function fitTitles(p: Pane): void {
    for (const w of wrapsOf(p)) {
      if (!isFileTab(w.dataset.tab || '')) continue;
      const t = w.querySelector('.pn-tab-t') as HTMLElement | null;
      if (!t || !t.clientWidth) continue;                         // 접힌 탭(아이콘만)은 이름이 안 보인다
      const full = t.dataset.full || t.textContent || '';
      if (t.scrollWidth <= t.clientWidth + 1 && !t.dataset.full) continue;
      t.dataset.full = full;
      t.textContent = midEllipsis(full, t.clientWidth, getComputedStyle(t).font);
    }
  }
  /** 재기 전에 — 가운데 말줄임을 걷고 온전한 이름으로(온전한 폭을 재야 한다). */
  function restoreTitles(p: Pane): void {
    for (const t of p.tabs.querySelectorAll('.pn-tab-t[data-full]')) {
      const el0 = t as HTMLElement;
      el0.textContent = el0.dataset.full || el0.textContent;
      delete el0.dataset.full;
    }
  }
  /** 마우스로 닫기 직전 — 지금 탭 폭을 얼린다(닫힌 탭 오른쪽의 탭들이 그 자리로 미끄러질 뿐 폭은 그대로). */
  function freeze(p: Pane): void {
    const m = new Map<TabKey, number>();
    for (const w of wrapsOf(p)) { const k = w.dataset.tab; if (k) m.set(k, w.getBoundingClientRect().width); }
    p.frozen = m;
    p.frozenAct = p.act;
    //  안전장치 — 줄 밖에서 포인터가 움직이면 푼다. 닫기가 줄 위가 아닌 데서 일어났으면(pointerleave 가 올 일이 없다) 얼린 폭이
    //   남아 곁칸을 넓혀도 탭이 다시 나뉘지 않았다(실측 — 전후 사진 스크립트). 줄 안의 움직임은 그대로 얼려 둔다.
    if (!p.unfreeze) {
      const onMove = (e: PointerEvent): void => { if (!p.bar.contains(e.target as Node | null)) thaw(p); };
      window.addEventListener('pointermove', onMove, true);
      p.unfreeze = () => window.removeEventListener('pointermove', onMove, true);
    }
  }
  /** 다시 그린 줄에 얼려 둔 폭을 입힌다. 새로 켜진 탭은 이름이 보여야 하므로 얼리지 않는다(그 왼쪽 끝은 어차피 그대로다). */
  function applyFreeze(p: Pane): void {
    const m = p.frozen;
    if (!m) return;
    for (const w of wrapsOf(p)) {
      const k = w.dataset.tab || '';
      const px = m.get(k);
      const newlyOn = w.classList.contains('on') && k !== p.frozenAct;
      const square = p.bar.classList.contains('icon-tabs');
      //  독 아래 줄은 새로 켜진 탭도 제 이름 폭으로 다 펴지 않는다 — 좁은 곁칸에선 긴 이름 하나가 줄을 통째로 덮는다(#6629). 이름이 읽히는 폭까지만.
      const sub = p.root.classList.contains('dock-sub');
      w.style.width = px == null ? '' : !newlyOn || square ? px + 'px' : sub ? Math.max(px, SUB_TAB_METRICS.activeMin) + 'px' : '';
      w.style.height = square && px != null ? px + 'px' : '';
    }
    fitTitles(p);
    syncMore(p);
  }
  /** 모든 칸의 얼림을 푼다(다시 재지는 않는다 — 부르는 쪽이 곧 다시 그린다). 탭이 늘거나 순서·고정이 바뀌면 얼린 폭은 뜻이 없다. */
  function thawAll(): void { for (const p of panes.values()) { p.unfreeze?.(); p.unfreeze = null; p.frozen = null; } }
  function thaw(p: Pane): void {
    p.unfreeze?.(); p.unfreeze = null;
    if (!p.frozen) return;
    p.frozen = null;
    fit(p);
  }

  const mainPane = makePane('main');
  const bottomPane = makePane('bottom');
  const sidePane = makePane('side');
  //  #5319 곁칸 머리 줄 = 독(원준 2026-11-04 «독이랑 위에 하나로 합치자»). 넓은 화면에선 탭 줄 대신 독이 이 자리에 가로로 서고,
  //   그 오른쪽에 켜진 앱 이름 · [열린 탭 ∨] 가 붙는다(paintPane). 좁은 폭(서랍)은 종전대로 탭 줄 + 바닥 독.
  const dockSlot = el('div', { class: 'pn-dock-slot' }) as HTMLElement;
  sidePane.bar.prepend(dockSlot);
  //  #5319 3안(원준 2026-11-06) — 독 아래 파일 탭 줄의 오른쪽 끝: [n ▾](열어 둔 파일 목록) · 켜진 뷰어의 단추(고치기 · 다시 불러오기 ·
  //   올리기 · 내려받기). 뷰어가 제 머리에 따로 세우던 이름 줄을 이 줄이 대신한다 — 이름은 탭이 말하고, 단추는 여기로 옮겨 온다.
  //   곁칸이 좁으면 단추를 [⋯] 하나로 접고, 넓히면 원래처럼 늘어선다(42-v2-dock.css @container pnsidebar).
  const subList = el('div', { class: 'pn-sub-listslot' }) as HTMLElement;
  const subBarSlot = el('div', { class: 'pn-sub-barslot' }) as HTMLElement;
  const subMore = el('button', { class: 'pn-web-btn ic pn-sub-more', type: 'button', title: '이 파일로 할 수 있는 일(고치기, 다시 불러오기, 내려받기)', 'aria-label': '이 파일에 할 일', hidden: true }, pnIcon('more', 'pn-i sm')) as HTMLButtonElement;
  const subActs = el('div', { class: 'pn-sub-acts' }, subList, subBarSlot, subMore) as HTMLElement;
  sidePane.bar.append(subActs, headGrip());   // #5319 — 곁칸 머리 줄 아랫선 손잡이(CSS 가 머리 줄 독일 때만 보인다)
  const SUB_ICON: Record<string, string> = { '고치기': 'pencil', '다시 불러오기': 'undo', '파일 올리기': 'up', '내려받기': 'drop' };
  subMore.onclick = (e: MouseEvent) => {
    const btns = [...subBarSlot.querySelectorAll('button.pn-sub-fold')] as HTMLButtonElement[];
    const r = subMore.getBoundingClientRect();
    ctxMenu(r.left, r.bottom + 4, btns.map((b) => {
      const label = b.getAttribute('aria-label') || b.title || '';
      return { label, icon: SUB_ICON[label] || '', run: () => b.click() };
    }), { title: tabName(sidePane.act || '') });
    e.stopPropagation();
  };
  /** 켜진 뷰어의 머리(.pn-ed-bar)를 이 줄로 옮겨 온다 — 다른 탭이 켜지거나 줄이 걷히면 제 부품 맨 위로 돌려보낸다.
   *  부품은 제 머리를 잡은 채 다시 그리므로(paintBar) 어디에 서 있든 내용은 늘 그 부품 것이다. */
  let movedBar: { bar: HTMLElement; home: HTMLElement } | null = null;
  function dockViewerBar(pane: Pane, key: TabKey | null): void {
    const part = key ? pane.parts.get(key) : null;
    const bar = part ? (part.root.querySelector(':scope > .pn-ed-bar') as HTMLElement | null) ?? (movedBar && movedBar.home === part.root ? movedBar.bar : null) : null;
    if (movedBar && movedBar.bar !== bar) {
      if (movedBar.home.isConnected) movedBar.home.prepend(movedBar.bar); else movedBar.bar.remove();
      movedBar = null;
    }
    if (bar && part && !movedBar) { subBarSlot.append(bar); movedBar = { bar, home: part.root }; }
    syncSubMore();
  }
  /** [⋯] 는 접힐 단추(아이콘 단추)가 있을 때만 선다 — 보이기는 폭이 정한다(CSS). 부품이 머리를 다시 그리면 다시 잰다. */
  function syncSubMore(): void {
    //  접을 단추 = 글자 없이 아이콘만 든 단추(고치기 · 다시 불러오기 · 올리기 · 내려받기). [← 보기] · [저장] 같은 글자 단추는 늘 선다.
    for (const b of subBarSlot.querySelectorAll('button.pn-web-btn')) b.classList.toggle('pn-sub-fold', !(b.textContent || '').trim());
    subMore.hidden = !subBarSlot.querySelector('button.pn-sub-fold');
  }
  if (typeof MutationObserver === 'function') new MutationObserver(syncSubMore).observe(subBarSlot, { childList: true, subtree: true });
  const dockTop = (): boolean => !narrow();
  //  #7109 웹 탭은 제 줄을 따로 갖는다(web-tabstrip.ts) — 곁칸 머리 줄 바로 아래. 번호는 열쇠의 번호(tabNum)라 AI 가 말하는 «3번 탭» 과 같다.
  const webKeys = (): TabKey[] => zoneTabs('side').filter((k) => appOf(k) === 'web');
  const wts = webTabs({
    tabs: () => webKeys().map((k) => ({ key: k, no: tabNum(k), name: tabName(k), face: leadKey(k), fixed: isPinned(k) })),
    active: () => (sidePane.act && appOf(sidePane.act) === 'web' ? sidePane.act : null),
    art: (k) => leadArt(k, 16),
    pick: (k) => activate('side', k),
    close: (k) => closeTab('side', k),
    menu: (e, k) => tabMenu(e, 'side', k),
    move: (k, to) => { const at = webKeys()[to]; if (at) reorderTab('side', k, zoneTabs('side').indexOf(at)); },
    newTab: () => openFromBlank('web'),
    near: () => narrow(),
    reopen: { hint: () => (closedStack.length ? closedHint() : null), run: () => reopenClosed() },
  });
  wts.el.hidden = true;
  sidePane.bar.after(wts.el);
  /** 웹 탭 줄을 지금 배치에 맞춘다. 좁은 화면에서는 윗줄에 웹을 한 칸(웹 n)으로 접고, 웹을 보는 동안만 이 줄이 선다. */
  function syncWebTabs(): void {
    const keys = webKeys(), n = narrow();
    const on = keys.length > 0 && !!sidePane.act && appOf(sidePane.act) === 'web';
    wts.el.hidden = !on;
    sidePane.root.classList.toggle('wts-on', on);
    const rep = n && keys.length ? (on ? sidePane.act! : recent.side.find((k) => keys.includes(k)) ?? keys[0]) : null;
    for (const [k, w] of tabNodes(sidePane)) {
      if (n && appOf(k) === 'web') w.classList.toggle('pn-sub-off', k !== rep);
      w.classList.toggle('wts-rep', k === rep);
      if (k !== rep) continue;
      const name = partDef('web').name;
      w.querySelector('.pn-tab-lead')?.replaceChildren(pnIcon(glyphAt(partDef('web').icon, 14), 'pn-i sm'));
      const t = w.querySelector('.pn-tab-t') as HTMLElement | null;
      if (t) { t.textContent = `${name} ${keys.length}`; delete t.dataset.full; }
      const b = w.querySelector('.pn-tab'); b?.setAttribute('aria-label', `${name} 탭 ${keys.length}개`); b?.setAttribute('title', `${name} 탭 ${keys.length}개`);
    }
    if (on) wts.sync();
  }
  //  곁칸 폭에 다 안 들어가면 독은 줄 안에서 옆으로 민다(pane-dock fit) — 세로 휠로도 밀고(탭 띠와 같은 문법), 잘린 쪽 끝은 흐린다.
  dockSlot.addEventListener('wheel', (e: WheelEvent) => {
    if (e.shiftKey || !e.deltaY || dockSlot.scrollWidth <= dockSlot.clientWidth + 1) return;
    e.preventDefault();
    dockSlot.scrollLeft += e.deltaY;
  }, { passive: false });
  dockSlot.addEventListener('scroll', () => edgeFade(dockSlot), { passive: true });
  if (typeof ResizeObserver === 'function') { const ro = new ResizeObserver(() => revealDockOn()); ro.observe(dockSlot); ros.push(ro); }
  /** 켜진 앱의 독 칸이 줄 밖으로 밀려 있으면 끌어온다(이름표가 아이콘보다 넓어 양옆 12px 를 더 본다). */
  function revealDockOn(): void {
    const on = dockSlot.querySelector('.pn-dock-it.on') as HTMLElement | null;
    if (on && dockSlot.scrollWidth > dockSlot.clientWidth + 1) {
      const r = on.getBoundingClientRect();
      const b = dockSlot.getBoundingClientRect();
      if (r.right + 12 > b.right) dockSlot.scrollLeft += r.right + 12 - b.right;
      else if (r.left - 12 < b.left) dockSlot.scrollLeft -= b.left - (r.left - 12);
    }
    edgeFade(dockSlot);
  }

  // 세로 경계(가운데|곁칸) · 가로 경계(가운데|아래 칸) — 폭·높이는 split.ts 가 기억한다.
  // 곁칸 경계 — 상한·부호를 side-swap 이 정한다(#1819). 곁칸이 왼쪽으로 가면 같은 손잡이의 부호가 반대가 된다.
  let swap: SideSwapHandle | null = null;
  //  세션 카드(#3870). 손잡이를 상한 너머로 끈 거리는 split 이 onOver 로 알리고, 놓을 때 카드가 먼저 받는다.
  let card: SideCardHandle | null = null;
  //  카드가 되기 전 사이드바가 어느 쪽에 있었나. 돌아왔을 때 자리가 달라졌으면 자리바꿈 안내를 한 번 띄운다.
  let leftBeforeCard = true;
  //  곁칸이 지금 왼쪽에 서 있나(side-swap 이 격자에 sw-left 를 건다). 칸 이름을 부르는 글은 전부 이것으로 고른다.
  const isLeft = (): boolean => body.classList.contains('sw-left');
  let sideHide: HTMLElement | null = null;   // 곁칸 머리의 접기 단추(paintPane 이 새로 만들 때마다 바꿔 든다)
  let releaseSeq = 0;   // 곁칸 손잡이를 놓은 차례(늦게 온 판정이 새 판정을 덮지 않게)
  const splitX = makeSplitter({
    axis: 'x', key: 'panes_side', cssVar: '--pn-side-w', target: body, def: SIDE_DEF, min: 220,
    max: () => swap?.maxSideW() ?? 620,
    grow: () => (body.classList.contains('sw-left') ? 1 : -1),
    label: sideLabels(false).width,
    onOver: (over) => { card?.onOver(over); if (over > 0) swap?.quiet(); },
    onDrag: (px) => { if (!body.classList.contains('cm-over')) swap?.onDrag(px); },
    //  놓는 순간 **이 세션의 폭**으로 적는다. makeSplitter 는 전역 키에도 그대로 남기는데(그건 '마지막으로 쓰던 값'),
    //  그게 다음에 처음 여는 세션이 물려받을 값이다 — 둘은 싸우지 않는다(읽을 때 세션 값이 먼저다).
    //  카드 전환 구간에서 놓았으면 카드가 받는다. 카드가 되면 자리는 카드가 된 뒤 조용히 정한다(settle).
    //  덜 넘겨 놓았으면(카드가 안 된다) 사이드바가 상한으로 물러난 뒤 여느 때처럼 자리를 판정하고 폭을 적는다 — 세션을 최소 폭까지
    //  줄이다 손이 조금 더 가면 늘 이 구간이라, 건너뛰면 자리바꿈이 사라진다(원준 2026-10-01).
    //  ⚠ 물러나는 0.2초 사이에 다시 끌어 놓으면 앞 판정이 늦게 와서 새 폭을 덮는다 — 마지막으로 놓은 것만 적는다(격리 리뷰).
    onEnd: (px) => {
      const seq = ++releaseSeq;
      const settle = (): void => { if (seq !== releaseSeq) return; swap?.onEnd(px); saveView({ sideW: Math.round(px) }); };
      if (card?.onRelease(settle)) return;
      settle();
    },
  });
  const splitY = makeSplitter({ axis: 'y', key: 'panes_bottom', cssVar: '--pn-bottom-h', target: colMain, def: 240, min: 120, max: 560, grow: -1, label: '아래 칸 높이',
    onEnd: (px) => saveView({ bottomH: Math.round(px) }) });

  /** 지금 보는 세션의 폭·높이·접힘을 화면에 입힌다.
   *  ⭐ **물려받지 않는다**(원준 2026-09-03 "완전히 독립으로 해") — 그 세션이 직접 끌어 본 적이 없으면
   *   언제나 기본값(곁칸 340 · 아래 칸 240)이다. 종전 초안은 '마지막으로 쓰던 값'을 물려주려 했는데,
   *   그러면 방금 스쳐 본 세션의 폭이 다음 세션으로 새어 나가 **독립이 아니게 된다**. 기본값은 늘 같은 자리다.
   *  ⚠ 전역 키(`lively_v2_split_panes_*`)는 **읽지도 쓰지도 않는다** — 읽으면 위의 새어 나감이 그대로 돌아온다.
   *   (makeSplitter 가 끌 때마다 그 키에 남기는 것은 막지 않는다. 아무도 안 읽으므로 화면에 영향이 없다.) */
  function applyView(): void {
    const v = loose ? {} : (readViews()[actKey()] || {});
    //  상한으로 깎지 않는다(#3870). 상한은 그릴 때 CSS 가 맞춘다(--pn-side-fit). 여기서 깎으면 화면을 여는 도중의
    //  좁은 격자 폭이 이 세션의 폭을 줄인다. 말이 안 되는 값(옛 결함이 적은 아주 큰 수)만 거른다.
    const w = Math.max(220, Math.min(4000, Number(v.sideW) || SIDE_DEF));
    const h = Math.max(120, Math.min(560, Number(v.bottomH) || 240));
    body.style.setProperty('--pn-side-w', w + 'px');
    colMain.style.setProperty('--pn-bottom-h', h + 'px');
    // 접힘도 그 세션이 정한 적이 있을 때만 따른다 — 없으면 이 프로젝트의 기본 배치 그대로(칸의 '종류'와 같은 축).
    if (typeof v.sideOn === 'boolean') lay.sideOn = v.sideOn;
    if (typeof v.bottomOn === 'boolean') lay.bottomOn = v.bottomOn;
    // ★ 자리(곁칸이 왼쪽인가)도 폭을 입힌 **뒤에** 되살린다(#762) — 폭보다 먼저 판정하면 늘 기본 폭으로 «안 바꿈»이 된다.
    //   적어 둔 자리가 있으면 그대로, 없으면(그 세션에서 자리가 바뀐 적이 없으면) 폭으로 판정한다.
    swap?.restore(w, typeof v.sideLeft === 'boolean' ? v.sideLeft : undefined);
    //  세션 카드도 이 세션의 것이다(#3870). 자리 · 크기는 브라우저 하나에 하나(사람마다), 카드인지 아닌지는 세션마다.
    //  되살린 카드는 «카드가 되기 전 자리» 를 모른다. 앞 세션의 값이 남아 자리바꿈 안내가 엉뚱하게 뜨지 않게 안내 없음으로 둔다.
    leftBeforeCard = true;
    //  최소화 · 고름도 이 세션의 것이다 — 새로고침해도 그대로(원준 2026-10-10 «새로고침하면 상태가 계속 달라짐»).
    card?.restore(v.card === true, { fold: v.cardFold === true, pick: typeof v.cardPick === 'boolean' ? v.cardPick : undefined });
  }
  colMain.append(mainPane.root, splitY, bottomPane.root);
  // 접힌 곁칸을 다시 펴는 손잡이 — 문패의 [칸] 버튼을 빼면서(원준 2026-08-20) 유일한 복구 통로가 됐다.
  //  격자 칸을 차지하지 않고 오른쪽 위에 떠 있는다(no-side 격자를 안 건드리기 위해).
  const sideReopen = el('button', {
    class: 'pn-side-reopen', type: 'button', title: sideLabels(false).reopenTitle, 'aria-label': sideLabels(false).reopenAria,
    onclick: () => { lay.sideOn = true; saveLayout(); saveView({ sideOn: true }); paintAll(); },
  }, pnIcon('chev', 'pn-i sm')) as HTMLElement;
  body.append(colMain, splitX, sidePane.root, sideReopen);
  swap = mountSideSwap({ body, colMain, sidePane: sidePane.root, sideOn: () => lay.sideOn,
    //  자리가 바뀌면 **이 세션의 것**으로 적는다 — 폭·접힘과 같은 표에(나갔다 들어와도 그 자리, 원준 2026-09-04).
    //  칸 이름도 그 자리로 다시 적는다(양쪽 모두): 경계 손잡이 · 펴기 손잡이 · 접기 단추.
    onChange: (v) => { saveView({ sideLeft: v }); paintSideLabels(v); },
    //  적지 않고 보여 주기만 한 자리(적어 둔 «왼쪽» 이 지금 폭과 안 맞을 때). 글만 맞춘다.
    onPlace: (v) => paintSideLabels(v),
    holdSwap: () => !!card?.active() });
  card = mountSideCard({ body, colMain, sidePane: sidePane.root, sideOn: () => lay.sideOn,
    setSideW: (px, persist) => {
      if (!(px > 0 && px < 100000)) return;        // 격자 폭을 못 잰 값은 받지 않는다
      body.style.setProperty('--pn-side-w', Math.round(px) + 'px');
      if (persist) saveView({ sideW: Math.round(px) });
    },
    //  카드가 되는 순간의 자리를 적어 둔다(바로 뒤 settle 이 자리를 정하기 전이다).
    onChange: (v) => { if (v) leftBeforeCard = !!swap?.swapped(); saveView({ card: v }); },
    //  사이드바가 상한 폭일 때의 자리를 조용히 정한다. 절반을 넘으므로 자리바꿈이 켜져 있으면 세션이 설 자리는 오른쪽이다.
    //  미끄러짐도 안내도 없다(그 순간 사이드바가 세션 열을 덮고 있어 자리가 바뀌는 것이 보이지 않는다).
    settle: (px) => swap?.restore(px),
    onLeft: () => { if (swap?.swapped() && !leftBeforeCard) swap.introOnce(); leftBeforeCard = true; },
    //  세션 열이 지금 왼쪽에 서 있나 — 카드가 처음 뜨는 모서리(세션이 줄어든 쪽)를 고른다. 자리바꿈이면 세션은 오른쪽이다.
    sessionLeft: () => !swap?.swapped(),
    onState: (s) => saveView({ cardFold: s.fold, cardPick: s.pick }) });

  /** 곁칸을 부르는 글을 지금 선 쪽에 맞춘다. 탭 메뉴는 열 때마다 isLeft() 로 새로 고른다. */
  function paintSideLabels(left: boolean = isLeft()): void {
    const l = sideLabels(left);
    splitX.setAttribute('aria-label', l.width);
    sideReopen.title = l.reopenTitle;
    sideReopen.setAttribute('aria-label', l.reopenAria);
    if (sideHide) { sideHide.title = l.hideTitle; sideHide.setAttribute('aria-label', l.hideAria); }
  }

  // ── 탭 ──
  //  탭이 스스로 단 이름(뷰어=파일명·웹=사이트) — 열쇠마다 하나. 부품이 setTabTitle 로 적는다(#762).
  const tabTitles = new Map<TabKey, string>();
  //  탭이 스스로 단 얼굴(#4592) — 앱 아이콘 이름 하나가 그림과 색을 함께 정한다. 붙은 앱 탭이 쓴다(setTabFace). 없으면 종류의 기본.
  const tabFaces = new Map<TabKey, string>();
  //  탭이 단 그림(웹 칸 = 그 사이트의 파비콘 · 원준 2026-12-07) — 열쇠마다 하나. 부품이 setTabFavicon 으로 적는다.
  const tabFavs = new Map<TabKey, string>();
  //  받지 못한 그림 주소 → 그 시각 — 다시 그릴 때마다 같은 404 를 다시 부르지 않고 곧바로 종류 아이콘으로 선다.
  //   잠깐 끊긴 것(오프라인 · VPN · 5xx)이 영영 막히지 않게 BAD_FAV_MS 뒤엔 다시 시도한다(격리 리뷰).
  const badFavs = new Map<string, number>();
  const BAD_FAV_MS = 10 * 60_000;
  const isBadFav = (f: string): boolean => {
    const at = badFavs.get(f);
    if (at === undefined) return false;
    if (Date.now() - at < BAD_FAV_MS) return true;
    badFavs.delete(f);
    return false;
  };
  /** 그 탭 앞으로 만든 ctx — 셸이 쥔 한 벌에 **이 탭의 정체**만 얹는다. */
  function ctxFor(slot: TabKey): PartCtx {
    return {
      ...ctx,
      slot,
      slotKey: () => slotStoreKey(ctx.memKey(), slot),
      setTabTitle: (t: string | null) => {
        const cur = tabTitles.get(slot) || '';
        const next = String(t || '');
        if (cur === next) return;                       // 같은 이름을 다시 적었다 — 띠를 다시 그릴 이유가 없다
        if (next) tabTitles.set(slot, next); else tabTitles.delete(slot);
        //  띠만 다시 그린다 — paintAll 이면 부품이 통째로 다시 서서 보던 자리가 튄다.
        for (const z of ['main', 'side', 'bottom'] as Zone[]) if (zoneTabs(z).includes(slot)) paintTabs(z);
      },
      setTabFavicon: (href: string | null) => {
        const next = String(href || '');
        if ((tabFavs.get(slot) || '') === next) return;
        if (next) tabFavs.set(slot, next); else tabFavs.delete(slot);
        for (const z of ['main', 'side', 'bottom'] as Zone[]) if (zoneTabs(z).includes(slot)) paintTabs(z);
      },
      setTabFace: (icon: string | null) => {
        const next = String(icon || '');
        if ((tabFaces.get(slot) || '') === next) return;
        if (next) tabFaces.set(slot, next); else tabFaces.delete(slot);
        for (const z of ['main', 'side', 'bottom'] as Zone[]) if (zoneTabs(z).includes(slot)) paintTabs(z);
        dock?.sync();                                   // 독 아이콘도 같은 얼굴이다
      },
    };
  }
  function ensurePart(pane: Pane, key: TabKey): Part {
    let p = pane.parts.get(key);
    if (!p) { p = makePart(tabBase(key) as PartType, ctxFor(key)); pane.parts.set(key, p); pane.bodyEl.append(p.root); }
    return p;
  }
  function activate(zone: Zone, key: TabKey | null): void {
    const pane = panes.get(zone);
    if (pane?.frozen && appOf(pane.act || '') !== appOf(key || '')) thaw(pane);
    //  좁은 폭의 서랍에서 아래 칸의 탭(접혀 들어온 것)을 켰다 — 그 켜짐은 **제 칸**(bottom)의 것으로 적는다(배치를 안 흔든다).
    const real: Zone = narrow() && zone === 'side' && key && lay.bottom.includes(key) ? 'bottom' : zone;
    if (zone !== 'main') sideActNarrow = key;
    if (real === 'side' && key) blankApp = null;   // #5577 다른 탭을 켰다 — 빈 화면은 걷힌다
    lay.act[real] = key;
    if (key) { recent[real] = touchRecent(recent[real], key); if (real !== zone) recent[zone] = touchRecent(recent[zone], key); }
    saveLayout();
    saveAct(real, key);      // 이 세션이 무엇을 보고 있었는지도 함께 — 다시 돌아오면 그 탭이 켜져 있다
    paintPane(zone);
  }
  /** 이 배치 **전체**에 이미 있는 탭 열쇠 — 새 인스턴스 번호는 여기서 겹치지 않게 뽑는다. */
  const allKeys = (): TabKey[] => [...lay.main, ...lay.side, ...lay.bottom];
  /** 그 종류를 **하나 더** 띄운다(#762). 이미 있어도 새 번호로 선다 — multi 가 아닌 부품은 부르는 쪽이 막는다. */
  function addPart(zone: Zone, type: PartType): TabKey {
    const key = nextTabKey(type, allKeys());
    addTab(zone, key);
    return key;
  }
  function addTab(zone: Zone, key: TabKey): void {
    thawAll();   // 탭이 늘면 얼려 둔 폭은 뜻이 없다(크롬)
    const list = lay[zone];
    if (!list.includes(key)) list.push(key);
    lay.act[zone] = key;
    if (zone === 'side') { blankApp = null; lay.sideOn = true; saveView({ sideOn: true }); }
    if (zone === 'bottom') { lay.bottomOn = true; saveView({ bottomOn: true }); }
    if (zone !== 'main') { sideActNarrow = key; revealZone(zone); }   // 좁은 폭이면 서랍도 연다 — 만든 탭이 보여야 한다
    saveLayout(); paintAll();
  }
  /** 그 칸을 펴고, 좁은 폭이면 **서랍도 연다** — 신호를 보냈는데 아무 일도 안 일어난 것처럼 보이면 안 된다(#4088 후속). */
  function revealZone(z: Zone): void {
    //  좁은 폭에선 배치(lay)를 건드리지 않는다 — 켜진 탭은 서랍이 보여 주고(접힌 아래 칸도 서랍 안이다), 여기서 bottomOn:true 를
    //   적으면 데스크톱에 돌아갔을 때 닫아 뒀던 아래 칸이 열려 있다(격리 리뷰 지적 — 이 파일 머리의 «배치는 안 건드린다» 약속).
    if (narrow()) { if (z !== 'main') opts.onOpenDrawer?.(); return; }
    openZone(z);
  }
  /** 그 탭을 보이게 — **닫힌 아래 칸이면 펼치지 않고 곁칸으로 옮겨 켠다**(lib/pane-tabs showZone · 원준 10-01 «밑에서 나오는거 없게»).
   *  아래 칸이 열려 있으면 거기서, 좁은 폭은 서랍이 보여 주므로 종전대로. 독 · 머리줄 단추 · 웹 칸 · 붙은 앱 · 뷰어가 이 길로 켠다. */
  function bringUp(zone: Zone, key: TabKey): void {
    if (showZone(zone, { bottomOn: lay.bottomOn, narrow: narrow() }) !== zone) { moveTab(key, zone, 'side'); return; }
    revealZone(zone); activate(zone, key); paintAll();
  }
  /** 이미 켜진 탭을 또 눌렀다 — 그 앱에 «처음으로»를 알린다(iOS 탭 막대 · 자료 = 맨 위 폴더, 원준 10-01). 알렸으면 true.
   *  켜져 있지 않거나 «처음으로»가 없는 앱이면 false — 부른 쪽이 종전대로 켠다. */
  function reselect(zone: Zone, key: TabKey): boolean {
    const pane = panes.get(zone);
    if (!pane || pane.act !== key) return false;
    const part = pane.parts.get(key);
    if (!part || !part.reselect) return false;
    part.reselect();
    return true;
  }
  /** 그 칸이 지금 보이나 — 좁은 폭은 서랍이 열렸는지 셸이 모르니 «안 보임»(종전대로 서랍을 연다). */
  const zoneVisible = (z: Zone): boolean => (z === 'main' ? true : z === 'side' ? lay.sideOn && !narrow() : bottomVisible());
  /** 그 종류의 탭을 **보이게** 한다 — 있으면 켜고(접힌 칸·서랍은 편다), 없으면 곁칸에 만든다. 세션 머리줄 [자료]가 부른다.
   *  ★ 이미 보이고 켜져 있으면 «다시 누른 것» — 처음으로(자료 = 맨 위 폴더, #4443 원준 10-01). */
  function showPart(type: PartType): void {
    const found = findTab(type);
    if (!found) { addPart('side', type); return; }
    if (zoneVisible(found.zone) && reselect(found.zone, found.key)) return;
    bringUp(found.zone, found.key);
  }
  // 미리보기 칸에서 "이 주소 열어" 하고 부르면 웹 칸을 켠다 — 없으면 곁칸에 만들고, 이미 있으면 그 칸이 스스로 받는다.
  //  ⚠ 칸을 새로 만들 때는 부품이 이벤트를 이미 놓친 뒤라, 주소는 openInWebPart 가 저장해 둔 값에서 읽힌다.
  //  ⚠ `document` 가 아니라 **이 곁칸**에서 듣는다 — 문서에 달면 열려 있는 모든 세션 탭에 웹 칸이 한꺼번에
  //   켜진다(실측 2026-08-21: 미리보기 한 번에 두 세션 탭 모두 칸이 생기고 저장값도 둘 다 물들었다).
  const onOpenWeb = (): void => {
    //  이미 웹 칸이 있으면 그 칸을 켠다 — 신호(openInWebPart)는 켜져 있는 칸이 받는다.
    const z = (['side', 'main', 'bottom'] as Zone[]).find((zz) => lay[zz].some((k) => tabBase(k) === 'web'));
    if (!z) { addPart('side', 'web'); return; }
    const key = lay[z].find((k) => tabBase(k) === 'web')!;
    bringUp(z, key);
  };
  wrap.addEventListener('pn:open-web', onOpenWeb);
  // #4993 — AI 가 이 세션의 브라우저 탭을 쓰기 시작했다(또는 사람에게 부탁했다) → 그 웹 칸을 켜서 사람이 보게 한다.
  //  탭 열쇠의 번호가 곧 웹 칸의 번호다(첫 탭 = 'web', 둘째 = 'web#2' — browser-tabs slotOfKey). 이 세션을 보는 곁칸만 듣는다.
  const liveBrowser = hasBrowserSurface() && !EMBEDDED;
  // #7010 탭 줄은 처음부터 보이지만 웹 칸은 누를 때만 만든다. 페이지를 열거나 깨우지 않고 표시만 복원한다.
  function restoreWebLabels(pane: Pane, list: TabKey[]): boolean {
    if (EMBEDDED) return false;
    let urls: Record<string, string> | undefined;
    let changed = false;
    for (const slot of list) {
      if (tabBase(slot) !== 'web' || pane.parts.has(slot)) continue;
      const key = slotStoreKey(ctx.memKey(), slot);
      const saved = getTab(key) ? '' : safeWebUrl((urls ??= storedUrls())[key]);
      const { name, icon } = webTabPreview(key, saved);
      if (name === (tabTitles.get(slot) ?? null) && icon === (tabFavs.get(slot) ?? null)) continue;
      if (name) tabTitles.set(slot, name); else tabTitles.delete(slot);
      if (icon) tabFavs.set(slot, icon); else tabFavs.delete(slot);
      changed = true;
    }
    return changed;
  }
  const offWebLabels = liveBrowser ? onTabEvent((ev) => {
    if (dead || ev.type !== 'nav' || sessionOfKey(ev.key) !== ctx.memKey()) return;
    const slot = slotOfKey(ev.key);
    for (const pane of panes.values()) {
      if (zoneTabs(pane.zone).includes(slot) && restoreWebLabels(pane, [slot])) paintTabs(pane.zone);
    }
  }) : null;
  const offSiteIcon = onSiteIcon(() => { if (!dead) for (const z of panes.keys()) paintTabs(z); });   // #7109
  const offReveal = liveBrowser ? onTabEvent((ev) => {
    if (ev.type !== 'reveal' || dead || (curSession() || '') !== ev.session) return;
    const slot = ev.slot as TabKey;
    const z = (['side', 'main', 'bottom'] as Zone[]).find((zz) => lay[zz].includes(slot));
    if (!z) { addTab('side', slot); return; }
    bringUp(z, slot);
  }) : null;
  // #6305 웹 칸 페이지가 새 탭으로 연 링크(target=_blank · ⌘/Shift/가운데 클릭) — 시스템 브라우저 대신 이 세션 곁칸의 새 웹 탭으로.
  //  같은 저장소라 웹 칸에서 시작한 로그인(이메일 인증 링크 등)이 이어진다. browser-tabs 가 두 번 묻는다 — 먼저(exact) 연 탭이 바로 이 칸에
  //  붙어 있을 때만(사람이 누른 그 자리), 아무도 안 받으면 같은 세션(memKey — 세션 없는 프로젝트 칸이면 p<id>)을 보는 **보이는** 칸이.
  //  둘 다 아니면 받지 않는다 — browser-tabs 가 종전대로 시스템 브라우저로 연다.
  /** #6305 같은 탭에서 연 새 탭들 — ⌘+클릭으로 여럿 열면 연 순서대로 그 뒤에 줄 세운다(placeNewWebTab siblings).
   *  칸 번호가 아니라 **탭(BTab) 자체**로 기억한다 — 닫은 칸의 번호는 다른 탭이 다시 쓸 수 있어, 번호로 기억하면 남의 탭 뒤에 선다(격리 리뷰). */
  const openedFrom = new WeakMap<BTab, BTab[]>();
  const offOpen = liveBrowser ? onTabEvent((ev) => {
    if (ev.type !== 'open' || ev.claimed || dead) return;
    if (ctx.memKey() !== ev.session) return;
    const opener = getTab(ev.from);
    //  «사람이 누른 그 자리» = 연 탭이 지금 이 칸에 겹쳐 보이는 중(docked). 칸에 붙어만 있고 안 켜진 탭(숨은 탭의 스크립트 · 타이머)은 아니다.
    const here = !!opener && opener.mode === 'docked' && !!opener.anchor && wrap.contains(opener.anchor);
    if (ev.exact ? !here : !(wrap.isConnected && wrap.getClientRects().length > 0)) return;
    openWebTabFrom(ev);
    ev.claimed = true;
  }) : null;
  /** #6305 — 새 웹 탭 하나: 이 배치에도 그 세션의 탭 대장 · 저장된 주소에도 없는 번호로 열쇠를 짓고, 페이지를 바로 싣고, 곁칸에 세운다. */
  function openWebTabFrom(ev: TabOpenRequest): void {
    const mem = ev.session;
    const taken: TabKey[] = [...allKeys()];
    for (const t of tabsOfSession(mem)) taken.push(slotOfKey(t.key) as TabKey);
    for (const k of Object.keys(storedUrls())) if (sessionOfKey(k) === mem) taken.push(slotOfKey(k) as TabKey);
    const slot = nextTabKey('web', taken);
    const created = ensureTab(slotStoreKey(mem, slot), ev.url);
    const from = slotOfKey(ev.from) as TabKey;
    const opener = ev.exact && lay.side.includes(from) ? from : null;
    const openerTab = opener ? getTab(ev.from) : null;
    const kids = openerTab ? (openedFrom.get(openerTab) || []).filter((t) => getTab(t.key) === t) : [];   // 아직 살아 있는 그 탭들만
    thawAll();   // 탭이 늘면 얼려 둔 폭은 뜻이 없다(addTab 과 같다)
    //  둘째 판(exact 아님 — 사람이 보던 탭이 연 것이 아니다)은 켜지 않고 끝에 둔다(quiet): 안 보이는 탭의 스크립트가 보던 페이지를 뺏지 못하게.
    const plan = placeNewWebTab(lay.side, slot, { from: opener, siblings: kids.map((t) => slotOfKey(t.key) as TabKey), background: ev.background, quiet: !ev.exact, pinned: pinSet(), sideShown: lay.sideOn && !narrow() });
    if (openerTab) openedFrom.set(openerTab, [...kids, created]);
    lay.side = plan.side;
    if (plan.activate) { addTab('side', slot); return; }   // 자리는 위에서 잡았다 — addTab 은 켜고 · 곁칸을 펴고 · 저장한다
    saveLayout(); paintAll();
  }
  // 브라우저 호스트와 이 셸이 다른 데스크톱 창이면 로컬 탭 사건이 건너오지 않는다.
  // 같은 사람의 서버 사건을 받아 정확한 세션·탭 칸을 연다. live-sync 가 마운트 직전 사건도 짧게 재생한다.
  const offRemoteReveal = liveBrowser ? onBrowserEvent((ev) => {
    if (dead) return;
    const slot = browserRevealSlot(ev, curSession()) as TabKey | null;
    if (!slot) return;
    const z = (['side', 'main', 'bottom'] as Zone[]).find((zz) => lay[zz].includes(slot));
    if (!z) { addTab('side', slot); return; }
    bringUp(z, slot);
  }) : null;
  /** 이 세션을 보러 왔는데 AI 가 최근(30분)에 쓴 탭이 있다 — 그 웹 칸이 배치에 없으면 **켜지 않고** 탭만 들인다(사람이 보던 칸을 뺏지 않는다). */
  const seatAiTabs = (sid: string | null): void => {
    if (!liveBrowser || !sid || dead) return;
    let changed = false;
    for (const t of tabsOfSession(sid)) {
      if (!t.aiAt || Date.now() - t.aiAt > 30 * 60_000) continue;
      const slot = slotOfKey(t.key) as TabKey;
      if (allKeys().includes(slot)) continue;
      lay.side.push(slot);
      if (!lay.act.side) lay.act.side = slot;
      changed = true;
    }
    if (changed) { saveLayout(); paintAll(); }
  };
  sessSubs.add(seatAiTabs);
  queueMicrotask(() => seatAiTabs(curSession()));
  // 자료 칸에서 파일을 누르면 뷰어 탭으로 (#762, 원준 2026-09-04) — 웹 칸과 같은 길이다.
  //  ⚠ 이미 뷰어가 있으면 **또 만들지 않고 그 칸을 켠다**(부품은 칸마다 한 벌이라 두 곳에 생기면 둘이 따로 논다).
  //   접혀 있던 칸이면 펴 준다 — 신호를 보냈는데 아무 일도 안 일어난 것처럼 보이면 안 된다.
  /** 그 칸이 접혀 있으면 편다 — 신호를 보냈는데 아무 일도 안 일어난 것처럼 보이면 안 된다. */
  function openZone(z: Zone): void {
    if (z === 'side' && !lay.sideOn) { lay.sideOn = true; saveView({ sideOn: true }); }
    if (z === 'bottom' && !lay.bottomOn) { lay.bottomOn = true; saveView({ bottomOn: true }); }
  }
  /** 그 종류의 탭이 어디 있나 — 켜져 있는 것을 먼저(사람이 지금 보던 것), 없으면 처음 것. */
  function findTab(type: PartType): { zone: Zone; key: TabKey } | null {
    const zones = ['side', 'main', 'bottom'] as Zone[];
    for (const z of zones) if (lay.act[z] && tabBase(lay.act[z]!) === type) return { zone: z, key: lay.act[z]! };
    for (const z of zones) { const k = lay[z].find((x) => tabBase(x) === type); if (k) return { zone: z, key: k }; }
    return null;
  }
  // 자료 칸에서 파일을 두 번 누르면 뷰어 탭으로 (#762, 원준 2026-09-04) — 웹 칸과 같은 길이다.
  //  ★ **파일마다 뷰어 하나**(#4135, 원준 2026-09-25: "다른 거 한 번 클릭하면 이전 꺼 뷰어에서 보이던 거 없애고 새로 선택한
  //   게 뜨는데 그러지 말고 새 창으로 뜨도록. 이전에 떠 있던 파일 뷰어 보존되게"). 그 파일이 **이미 떠 있는 탭**이 있으면
  //   그 탭으로 가고, 없으면 새 탭을 만든다 — 보고 있던 뷰어는 절대 갈아입지 않는다. 뷰어는 [+] 목록에 없으므로
  //   (PART_DEFS pickable:false) 이 길이 뷰어가 생기는 유일한 길이다.
  //  ⚠ 옛 판에서 같은 파일을 두 탭에 펴 두었던 기억이 남아 있으면 첫 탭을 고른다(둘째는 그대로 — 사람이 닫는다).
  //   파일 이름을 바꾸면 옛 이름을 기억한 탭은 404 를 받아 빈 화면으로 돌아가고(viewerPart showFail), 새 이름은 새 탭.
  //  ⚠ «이미 떠 있나» 는 탭마다 적어 둔 기억(rememberedViewerPath)으로 본다 — 뷰어가 지금 무엇을 펴 놓았는지 셸이
  //   달리 알 길이 없고, 그 기억은 뷰어가 열 때마다 제 열쇠로 적는다(panes-parts viewerPart remember).
  //  sid 가 실리면 **세션 작업 폴더의 파일**이다(타임라인 산출물 · 세션 폴더 칸 · AI 답의 경로) — 그 프로젝트 사본(alt)이 있으면 그 경로로
  //   기억하고(다시 열어도 그 파일 · 같은 파일은 같은 탭), 없으면 기억하지 않고 이 화면이 사는 동안만 같은 탭을 찾는다(#5577 · 아래 memPath).
  //  alt = 그 파일의 프로젝트 자료 경로(#5869) · root = 이 곁칸 프로젝트 밖의 파일(남의 프로젝트 · 공유 폴더 · 개인)을 그 자리에서 직접 읽는다
  //   (원준 2026-12-06 «앱 안 앱» — 종전엔 웹 칸에 자료 보기 화면을 실었다). path 는 그때 root 기준 경로다.
  type ViewerOpen = { path?: string; sid?: string | null; node?: string | null; alt?: string | null; root?: string | null };
  function viewerTabs(): Array<{ zone: Zone; key: TabKey }> {
    const out: Array<{ zone: Zone; key: TabKey }> = [];
    for (const z of ['side', 'main', 'bottom'] as Zone[]) for (const k of lay[z]) if (tabBase(k) === 'editor') out.push({ zone: z, key: k });
    return out;
  }
  /** 그 파일을 무엇으로 찾나 — 기억할 경로(memPath) 또는 이 화면이 사는 동안만의 짝(liveKey). */
  function viewerKeysOf(d: ViewerOpen | undefined): { memPath: string; liveKey: string } {
    const path = String(d?.path || '');
    //  기억할 경로 = 이 곁칸이 **프로젝트 자료로 다시 펼 수 있는 것**(#5577). 세션 폴더의 파일은 그 프로젝트 사본(alt)이 있으면 그 경로로 —
    //   종전엔 세션 파일을 아예 기억하지 않아, 새로고침 · 세션 갈아타기 뒤 그 탭이 빈 «뷰어» 로 남았고 같은 파일도 누를 때마다 새 탭이었다.
    //   남의 프로젝트(root) · 사본이 없는 세션 파일은 기억하지 않는다(다시 열면 이 프로젝트 자료 경로로 읽혀 «못 읽었어요» 가 된다) —
    //   그 탭은 이 화면이 사는 동안 liveViewers 로 찾고, 다시 열면 걷힌다(syncSessViewers — 빈 탭으로 남지 않는다).
    const memPath = !path || d?.root ? '' : d?.sid ? String(d?.alt || '') : path;
    const liveKey = path && !memPath ? (d?.root ? 'f:' + d.root : 'sess:' + String(d?.sid || '')) + ':' + path : '';
    return { memPath, liveKey };
  }
  function openViewerAt(d: ViewerOpen | undefined): void {
    const path = String(d?.path || '');
    const { memPath, liveKey } = viewerKeysOf(d);
    const found = liveKey ? viewerTabs().find((t) => t.key === liveViewers.get(liveKey)) ?? null
      : memPath ? viewerTabs().find((t) => rememberedViewerPath(ctx.memKey(), t.key) === memPath) ?? null : null;
    //  새 탭은 **이미 뷰어가 사는 칸**에 나란히 세운다(뷰어가 하나도 없으면 곁칸) — 단 아래 칸에는 새로 세우지 않는다
    //   (lib/pane-tabs landZone · 원준 10-05 «아래칸에 여는거 우리 안하기로»). 그 파일의 뷰어가 이미 있으면 그 탭을 켠다 —
    //   열린 아래 칸에 있으면 거기서, 닫힌 아래 칸이면 펼치지 않고 곁칸으로 데려온다(원준 10-01 «밑에서 나오는거 없게» · showZone).
    const zone: Zone = found ? showZone(found.zone, { bottomOn: lay.bottomOn, narrow: narrow() }) : landZone(findTab('editor')?.zone ?? 'side');
    //  ⚠ **열쇠를 먼저 잡고 기억을 적은 뒤에** 탭을 만든다 — 순서가 뒤면 갓 만들어진 뷰어가 빈 화면을
    //   한 번 그렸다가 신호를 받고 다시 그린다(화면이 깜빡인다).
    const key = found ? found.key : nextTabKey('editor', allKeys());
    //  새로 서는 탭의 번호가 앞서 닫힌 탭의 것이면, 그 번호를 가리키던 «같은 파일» 짝은 이제 남의 것이다 — 먼저 지운다.
    //   (탭을 걷을 때 지우지 않는 까닭: 옮기기(moveTab)도 걷고 다시 세우는 길이라 그때 지우면 같은 파일이 또 새 탭으로 선다 — 격리 리뷰)
    if (!found) forgetLiveViewer(key);
    if (liveKey) liveViewers.set(liveKey, key);
    if (memPath) rememberViewerPath(ctx.memKey(), key, memPath);
    if (!found) addTab(zone, key);
    else if (found.zone !== zone) moveTab(key, found.zone, zone);   // 닫힌 아래 칸에 살던 그 파일의 뷰어 — 곁칸으로 데려온다
    revealZone(zone);
    activate(zone, key);
    paintAll();
    //  이미 있던 탭은 이 신호로 그 파일을 편다(같은 파일이라 다시 그리지 않는다 — viewerPart open 의 첫 줄).
    if (path) wrap.dispatchEvent(new CustomEvent(VIEWER_TO_EVT, { detail: { id, path, slot: key, sid: d?.sid || null, node: d?.node || null, alt: d?.alt || null, root: d?.root || null } }));
  }
  //  #5650 지식은 곁칸에서 편다(원준 2026-11-24 «웹칸에서 띄울게 아니라 지식 칸에서») — 답 글·터미널의 지식 이름과 #/k/ 링크.
  //  #5577(원준 2026-12-11 «지식을 하나 열어도 그 지식이 탭이 추가가 안되고 … 지식 목록이 있는게 지식 탭으로 옮겨짐») — 이제 **문서마다 탭 하나**
  //   (자료 → 뷰어와 같은 꼴). 그 문서가 이미 어느 지식 문서 탭에 떠 있으면 그 탭으로, 아니면 새 탭. [지식] 탭(목록)은 목록 그대로다.
  //   [지식] 목록의 줄도 이 길이다(KDOC_EVT). 프로젝트 없는 화면(지식이 없다)이면 false — 부르는 쪽이 종전대로 웹 칸 · 위키로 간다.
  function kdocTabs(): Array<{ zone: Zone; key: TabKey }> {
    const out: Array<{ zone: Zone; key: TabKey }> = [];
    for (const z of ['side', 'main', 'bottom'] as Zone[]) for (const k of lay[z]) if (isKdocTab(k)) out.push({ zone: z, key: k });
    return out;
  }
  function openKnowledgeAt(name: string, title = ''): boolean {
    if (!name || loose) return false;
    const found = kdocTabs().find((t) => kdocOf(id, t.key)?.n === name) ?? null;
    //  새 탭은 곁칸에(아래 칸에는 새로 세우지 않는다 — landZone). 닫힌 아래 칸에 살던 그 문서의 탭은 펼치지 않고 곁칸으로 데려온다(showZone).
    const zone: Zone = found ? showZone(found.zone, { bottomOn: lay.bottomOn, narrow: narrow() }) : landZone('side');
    const key = found ? found.key : nextTabKey('kdoc', allKeys());
    //  ⚠ 기억을 먼저 적고 탭을 세운다 — 부품은 서면서 그 기억을 읽어 문서를 편다(뷰어와 같은 순서).
    if (!found) { rememberKdoc(id, key, name, title ? knTitle(title, name) : ''); addTab(zone, key); }
    else if (found.zone !== zone) moveTab(key, found.zone, zone);
    revealZone(zone);
    activate(zone, key);
    paintAll();
    return true;
  }
  const onKdoc = (e: Event): void => {
    const d = (e as CustomEvent).detail as { name?: string; title?: string } | null;
    if (d && d.name) openKnowledgeAt(String(d.name), String(d.title || ''));
  };
  wrap.addEventListener(KDOC_EVT, onKdoc);
  //  ── 우리 화면 링크는 웹 칸에 싣지 않는다(원준 2026-12-06 «링크 누르면 곁칸 웹 브라우저에 내 앱이 또 뜬다 — 앱 안 앱 … 반드시 자료나
  //   지식이나 그런 식으로 곁칸에»). 판정은 lib/ui-link ourLinkPlan(순수 — 시험 대상). 터미널 알림 · 대화창 링크 · 경로를 못 연 폴백이 다 이 길을 탄다.
  //   열 수 있나는 곧바로 정하고 일은 미뤄서 돌려준다(planPathOpen 과 같은 규약 — 터미널에 답을 먼저 보낸다). 우리 화면이 아니면 null.
  /** 이 곁칸 프로젝트의 [자료] 칸을 그 폴더로 — 칸이 없으면 세운다. */
  function openFilesAt(rel: string): void {
    const hit = findTab('files');
    const zone: Zone = hit ? showZone(hit.zone, { bottomOn: lay.bottomOn, narrow: narrow() }) : landZone('side');
    //  대기표는 칸을 **새로 세울 때만** — 새 칸은 처음 그려질 때(좁은 폭이면 서랍을 열 때) 그것을 읽고 지운다. 이미 있는 칸은 아래 신호로
    //   옮긴다(있는 칸에 대기표를 남기면 나중에 손으로 연 [자료] 가 엉뚱한 폴더에서 열린다).
    if (!hit) filesPending.set(wrap, rel);
    const key = hit ? hit.key : addPart(zone, 'files');
    revealZone(zone);
    activate(zone, key);
    paintAll();
    if (hit) wrap.dispatchEvent(new CustomEvent(FILES_TO_EVT, { detail: { dir: rel } }));
  }
  /** 곁칸에 못 싣는 우리 화면(다른 프로젝트의 폴더 · 프로젝트 없는 화면의 지식) — 데스크톱 앱은 셸 안에서 옮겨 가고, 브라우저는 새 탭(#4083 의 규칙). */
  function shellGo(url: string, hash: string): void {
    if (hasBrowserSurface()) location.hash = hash;
    else window.open(url, '_blank', 'noopener');
  }
  function ourLinkRun(url: string): (() => void) | null {
    const plan = ourLinkPlan(url, location.href, loose ? 0 : id);
    if (!plan) return null;
    let abs = url;
    try { abs = new URL(url, location.href).href; } catch (_) { /* 판정이 이미 통과했다 — 글자 그대로 */ }
    switch (plan.kind) {
      case 'project-file': {
        const path = 'project/' + id + '/' + plan.rel;
        return planPathOpen({ path, target: { kind: 'project', id, rel: plan.rel } }) || (() => openViewerAt({ path, root: 'shared' }));
      }
      case 'file': return () => openViewerAt({ path: plan.path, root: plan.root });
      case 'folder': return () => openFilesAt(plan.rel);
      case 'knowledge': return () => { if (!openKnowledgeAt(plan.name)) shellGo(abs, '#/k/' + encodeURIComponent(plan.name)); };
      case 'shell': return () => shellGo(abs, plan.hash);
      case 'away': return () => { window.open(plan.url, '_blank', 'noopener'); };
    }
    return null;
  }
  const onOpenViewer = (e: Event): void => openViewerAt((e as CustomEvent).detail as ViewerOpen | undefined);
  wrap.addEventListener(VIEWER_EVT, onOpenViewer);
  //  #6629 뷰어가 제 탭 안에서 옆 파일로 넘어갔다 — 그 탭의 짝을 새 파일로 고쳐 적는다.
  const onViewerMoved = (e: Event): void => {
    const d = (e as CustomEvent).detail as (ViewerOpen & { slot?: string }) | null;
    const key = viewerTabs().find((t) => t.key === d?.slot)?.key;
    if (!d || !key) return;
    const { memPath, liveKey } = viewerKeysOf(d);
    forgetLiveViewer(key);
    if (liveKey) liveViewers.set(liveKey, key);
    if (rememberedViewerPath(ctx.memKey(), key) !== memPath) rememberViewerPath(ctx.memKey(), key, memPath);
  };
  wrap.addEventListener(VIEWER_MOVED_EVT, onViewerMoved);
  // 터미널 iframe 이 미리보기 링크를 넘겨 온다 — 새 탭 대신 웹 칸에 싣는다(원준 2026-08-21).

  //  ⚠ 출처를 반드시 확인한다(남의 프레임이 우리 칸을 마음대로 열지 못하게). 받았으면 답을 보내
  //   터미널이 새 탭 폴백을 접게 한다 — 답이 없으면 저쪽은 잠시 뒤 새 탭을 연다.
  //  ⚠ 창에 오는 message 는 **열려 있는 모든 탭의 곁칸이 함께** 받는다. 보낸 프레임이 내 탭 안의 것인지
  //   가리지 않으면 터미널 링크 하나에 모든 세션 탭의 웹 칸이 같이 갈아입는다(같은 뿌리의 신고).
  const ownsFrame = (w: unknown): boolean => {
    const scope = wrap.closest('.v2-tabpane') as HTMLElement | null;
    if (!scope) return true;                   // 탭이 없는 판(단독 화면) — 곁칸이 하나뿐이라 가릴 것이 없다
    if (!w) return false;
    for (const f of scope.querySelectorAll('iframe')) if ((f as HTMLIFrameElement).contentWindow === w) return true;
    return false;
  };
  // 터미널 속 **파일 경로**를 눌렀다(#4562 원준 10-04 «경로 클릭하면 … 곁칸에서 자료랑 그거 보는 뷰어 바로») — 곁칸에
  //  [자료] 탭을 세우고(이미 있으면 그대로) 그 파일을 뷰어 탭으로 편다. 경로 판정은 터미널이 해서 보낸다(terminal.ts pathLinkTarget).
  //  · 그 세션의 작업 폴더 안(상대 경로 · 세션 폴더 밑의 절대 경로)이면 **산출물과 같은 길**(openOut) — 노드 세션은 노드의 파일을
  //    직접 읽고(게이트웨이 사본은 Stop 훅이 밀 때까지 늦다), 프로젝트 세션이면 프로젝트 자료로 연다(고치기·기억이 산다).
  //  · 그 밖의 `project/<번호>/` 경로는 **이 곁칸의 프로젝트**일 때만 프로젝트 자료로. 남의 프로젝트 번호면 이 뷰어는 그 자료를
  //    못 읽는다(ctx.id 로 읽는다) → 못 연다고 답하고, 터미널이 공유 폴더 뷰어(#/f)로 연다.
  //  ⚠ 열 수 있나는 **곧바로** 정하고 할 일은 미뤄서 돌려준다 — 답(ack)을 일보다 먼저 보내야 한다. 칸을 세우는 일이 터미널의
  //   기다림(400ms)보다 길어지면 터미널이 새 탭을 한 번 더 연다(리뷰 지적).
  //  어디서 열지는 lib/path-open 한 곳(순수 — 시험 대상)이 정한다. 경로는 터미널이 걸렀어도 거기서 다시 거른다.
  let pathOpenSeq = 0;   // 터미널 경로 열기 — 가장 나중에 누른 것만 연다(planPathOpen)
  function planPathOpen(d: any): (() => void) | null {
    const plans = pathOpenPlans(d || {}, { projectId: id, loose, sessDir: (sid) => (sessRow(sid) ? sessDir(sid) : null) });
    if (!plans.length) return null;
    const ensureFiles = (): void => {
      const type: PartType = loose ? 'sessfiles' : 'files';
      if (!findTab(type)) addPart(showZone('side', { bottomOn: lay.bottomOn, narrow: narrow() }), type);
    };
    const open = (plan: PathOpenPlan): void => {
      ensureFiles();
      if (plan.via === 'session') openOut(plan.sid, { kind: 'file', label: plan.rel.split('/').pop() || plan.rel, ext: '', path: plan.rel });
      else openViewerAt({ path: plan.rel });
    };
    //  실제로 있는 첫 후보를 연다(빈칸 든 상대 경로는 후보가 여럿). 묻기는 한꺼번에(노드 세션의 목록은 노드 왕복이라 줄 세우면
    //   후보 수만큼 늦다), 고르기는 후보 순서대로.
    //  ★ 하나도 없으면 — AI 가 경로의 **뒤쪽만** 준 것일 수 있다(원준님 10-06 «풀링크를 안주고 경로의 뒤쪽만 요약해서»).
    //   프로젝트 자료에서 그 꼴로 끝나는 파일을 찾아 연다(lib/path-open pickTailHit). 그래도 없으면 화면의 경로(맨 끝)를 연다 —
    //   뷰어가 «찾을 수 없다» 를 그 경로와 함께 보여 준다(조용히 아무 일도 안 하는 것보다 낫다).
    //  ⚠ 묻는 사이(최대 몇 초) 사람이 다른 경로를 또 눌렀으면 **나중 것이 이긴다**(openSeq) · 그 사이 탭이 닫혔으면 아무것도 안 한다.
    const my = ++pathOpenSeq;
    const live = (): boolean => my === pathOpenSeq && wrap.isConnected;
    return () => { void (async () => {
      const found = await Promise.all(plans.map((plan) => pathExists(plan)));
      if (!live()) return;
      const i = found.indexOf(true);
      if (i >= 0) { open(plans[i]); return; }
      const hit = await findByTail(plans.map((plan) => plan.rel));
      if (!live()) return;
      if (hit) { open({ via: 'project', rel: hit }); return; }
      open(plans[plans.length - 1]);
    })(); };
  }
  /** 프로젝트 자료에서 이 꼴(들)로 끝나는 파일 — 자료 검색(이름에 낱말이 든 것)으로 후보를 받아 마디 경계로 견준다. 없으면 null.
   *  프로젝트 없는 화면이면 찾을 자리가 없다. 맥 노드의 NFD 이름도 걸리게 NFC·NFD 두 꼴로 묻는다. */
  //  ⚠ 못 찾은 검색은 프로젝트 폴더를 끝까지 걷는다 — 그래서 `skip=heavy`(node_modules·git 레포 속은 안 걷는다), 두 꼴을 한꺼번에,
  //   3초 상한(넘으면 «못 찾았다»). `.` 으로 시작하는 이름은 서버 검색이 애초에 건너뛰므로 묻지 않는다(리뷰 차단 지적).
  async function findByTail(tails: string[]): Promise<string | null> {
    if (loose || !(id > 0)) return null;
    const name = (tails[0] || '').split('/').pop() || '';
    if (!name || name.startsWith('.')) return null;
    const headers: Record<string, string> = {};
    const tok = localStorage.getItem(TOKEN_KEY); if (tok) headers.Authorization = 'Bearer ' + tok;
    const signal = typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(3000) : undefined;
    const ask = async (q: string): Promise<Array<{ path?: unknown; type?: unknown; mtime?: unknown }>> => {
      try {
        const r = await fetch(apiUrl('/api/ui/v6/projects/' + id + '/files?skip=heavy&q=' + encodeURIComponent(q)), { headers, credentials: 'same-origin', cache: 'no-store', signal });
        const j = r.ok ? await r.json() : null;
        return Array.isArray(j?.items) ? j.items : [];
      } catch (_) { return []; }   // 못 물었다·3초 넘었다 — 못 찾은 것으로
    };
    const lists = await Promise.all([...new Set([name.normalize('NFC'), name.normalize('NFD')])].map(ask));
    return pickTailHit(lists.flat(), tails, lists.some((l) => l.length >= 100));   // 상한(100)에 닿았으면 다 못 본 것
  }
  /** 그 자리에 파일이 있나 — 프로젝트 자료는 HEAD(몸통 없이), 세션 폴더는 부모 폴더 목록(세션 파일 API 의 HEAD 는 몸통까지 흘린다).
   *  이름은 NFC 로 견준다(맥 노드의 목록은 NFD 로 올 수 있다). 묻지 못하면 «없다» — 다음 후보로 간다.
   *  ⚠ 세션 목록(ls)은 `.` 으로 시작하는 이름을 숨긴다 — 그런 후보는 늘 «없다» 로 읽힌다. 꼬리 찾기(findByTail)도 그 이름은
   *   묻지 않으므로 화면의 경로(맨 끝)로 떨어진다. */
  async function pathExists(plan: PathOpenPlan): Promise<boolean> {
    const headers: Record<string, string> = {};
    const tok = localStorage.getItem(TOKEN_KEY); if (tok) headers.Authorization = 'Bearer ' + tok;
    try {
      if (plan.via === 'project') {
        const r = await fetch(apiUrl('/api/ui/v6/projects/' + id + '/file?path=' + encodeURIComponent(plan.rel)), { method: 'HEAD', headers, credentials: 'same-origin', cache: 'no-store' });
        return r.ok;
      }
      const cut = plan.rel.lastIndexOf('/');
      const dir = cut < 0 ? '' : plan.rel.slice(0, cut), name = plan.rel.slice(cut + 1).normalize('NFC');
      const node = sessNode(plan.sid);
      const r = await fetch(apiUrl('/api/ui/terminal/sessions/' + encodeURIComponent(plan.sid) + '/ls?path=' + encodeURIComponent(dir) + (node ? '&node=' + encodeURIComponent(node) : '')), { headers, credentials: 'same-origin', cache: 'no-store' });
      if (!r.ok) return false;
      const j = await r.json();
      return Array.isArray(j?.items) && j.items.some((x: any) => x && x.type !== 'dir' && String(x.name || '').normalize('NFC') === name);
    } catch (_) { return false; }
  }
  //  남의 프로젝트 자료 경로(이 곁칸이 프로젝트 자료로 못 읽는다) — 뷰어가 공유 폴더 자리에서 직접 읽는다(원준 2026-12-06 «앱 안 앱»).
  //   종전엔 못 연다고 답해 터미널이 웹 칸에 자료 보기 화면(#/f)을 실었다. 세션 폴더 경로는 여기 몫이 아니다(터미널이 안내한다).
  const otherProjectRun = (t: any): (() => void) | null => {
    const pid = Number(t && t.kind === 'project' ? t.id : 0), rel = String((t && t.rel) || '');
    if (!(pid > 0) || !rel || rel.split('/').some((x) => x === '' || x === '.' || x === '..')) return null;
    return () => openViewerAt({ path: 'project/' + pid + '/' + rel, root: 'shared' });
  };
  const onMsg = (e: MessageEvent): void => {
    if (e.origin !== location.origin) return;
    const d: any = e.data;
    if (d && d.type === 'lively:open-file-in-pane' && typeof d.path === 'string') {
      if (!ownsFrame(e.source)) return;         // 남의 탭 터미널 — 그 탭의 곁칸이 받는다
      const run = planPathOpen(d) || otherProjectRun(d.target);
      try { (e.source as Window | null)?.postMessage({ type: 'lively:open-file-in-pane:ok', path: d.path, handled: !!run }, e.origin); } catch (_) { /* 이미 닫힘 */ }
      if (run) window.setTimeout(run, 0);   // 답을 먼저 — 위 머리말
      return;
    }
    if (!d || d.type !== 'lively:open-in-pane' || typeof d.url !== 'string') return;
    if (!ownsFrame(e.source)) return;           // 남의 탭 터미널이 보낸 것 — 그 탭의 곁칸이 받는다
    const ack = (): void => { try { (e.source as Window | null)?.postMessage({ type: 'lively:open-in-pane:ok' }, e.origin); } catch (_) { /* 이미 닫힘 */ } };
    //  우리 화면(자료 · 지식 · 그 밖의 화면)은 웹 칸에 싣지 않는다 — ourLinkRun(위). #5650 지식 주소의 [지식] 칸도 이 길이다.
    const ours = ourLinkRun(d.url);
    if (ours) { ack(); window.setTimeout(ours, 0); return; }   // 답을 먼저 — 칸 세우기는 미룬다
    // 남의 사이트(claude.ai 아티팩트 등)는 **앱에서만** 칸에 들어간다 — 브라우저 iframe 은 상대가 막는다
    //  (CSP frame-ancestors). 막힐 걸 알면서 칸에 넣으면 빈 화면만 남으므로 그때는 새 탭으로 연다.
    let cross = false;
    try { cross = new URL(d.url).origin !== location.origin; } catch (_) { /* 파싱 실패 — 같은 곳으로 본다 */ }
    if (cross && !hasBrowserSurface()) window.open(d.url, '_blank', 'noopener');
    else { openInWebPart(ctx, d.url); addTab('side', 'web'); }
    // 어느 쪽이든 받았다고 답한다 — 안 그러면 터미널이 잠시 뒤 새 탭을 한 번 더 연다.
    ack();
  };
  window.addEventListener('message', onMsg);
  //  #5583 대화창(같은 문서 — 터미널은 iframe 이라 위 postMessage)의 **자료 링크**(원준 2026-11-22 «경로로 주는 것 눌렀을 때처럼 곁칸에서»).
  //   터미널의 두 알림과 같은 일을 한다 — 프로젝트 자료 파일은 [자료] + 뷰어 탭(planPathOpen), 그 밖의 우리 화면은 ourLinkRun
  //   (남의 프로젝트 파일 = 뷰어 · 폴더 = [자료] 칸 · 지식 = [지식] 칸 — 웹 칸에 앱을 싣지 않는다, 원준 2026-12-06).
  //   받으면 handled 를 켠다 — 대화창은 그걸 보고서야 링크의 기본 이동(셸 해시 → 셸 탭 하나 더)을 막는다. 곁칸이 없는 화면이면 아무도
  //   안 켜서 종전대로 간다. 이 곁칸 안(wrap)에서 올라온 것만 받는다 — 남의 탭 대화창은 그 탭의 곁칸 몫.
  const onPaneLink = (e: Event): void => {
    const d = (e as CustomEvent).detail as { link?: UiPaneLink; handled?: boolean } | null;
    const link = d && d.link;
    if (!d || d.handled || !link) return;
    //  #5650 답 글 속 파일 경로 — 터미널 경로와 같은 길(planPathOpen). 못 열면 남의 프로젝트 자료는 뷰어가 직접 읽고, 세션 폴더 경로는
    //   받지 않는다(대화창이 안내한다).
    if (link.kind === 'path') {
      const run = planPathOpen({ path: link.path, target: link.target, sid: link.sid, cands: link.cands })
        || otherProjectRun(link.target) || (link.url ? ourLinkRun(link.url) : null);
      if (run) { d.handled = true; window.setTimeout(run, 0); }
      return;
    }
    const ours = ourLinkRun(link.url);
    if (ours) { d.handled = true; window.setTimeout(ours, 0); return; }
    //  #5699 남의 사이트는 칸에 넣을 수 있을 때(데스크톱 앱의 webview)만 받는다 — 브라우저 iframe 은 상대가 막아 빈 칸만 남는다.
    //   안 받으면 대화창이 기본 이동을 그대로 둔다(종전).
    let cross = false;
    try { cross = new URL(link.url, location.href).origin !== location.origin; } catch (_) { /* 파싱 실패 — 같은 곳으로 본다 */ }
    if (cross && !hasBrowserSurface()) return;
    d.handled = true;
    openInWebPart(ctx, link.url); addTab('side', 'web');
  };
  wrap.addEventListener(PANE_LINK_EVENT, onPaneLink);

  // ── 탭 닫기 · 옮기기 · 고정 · 되살리기 (#3870 «곁칸 탭 관리», 원준 2026-09-30) ──────────────────────
  //  "하나 닫고 하나씩 다 찾으러 다녀야 함 … 사파리나 크롬 탭들 닫거나 열거나 끌거나 드래그하는 거 최대한 참고해서."
  //   · × 는 **모든 탭**에 있다 — 마우스를 올리면 아이콘 자리가 × 로 바뀐다(사파리). 켜지 않은 탭도 켜지 않고 바로 닫힌다.
  //     아이콘 자리라 탭 폭이 달라도 × 는 늘 탭의 왼쪽 끝이고, 닫힌 탭 오른쪽의 탭이 그 자리로 미끄러져 오므로
  //     **다음 탭의 × 가 커서 바로 밑**이다(폭은 줄에서 손을 뗄 때까지 얼려 둔다 — freeze/thaw). 연달아 눌러 닫으면 된다.
  //   · 휠 클릭(가운데 버튼) = 닫기 · Delete = 닫기(키보드).
  //   · 우클릭: 닫기 · 다른 탭 닫기 · 오른쪽 탭 닫기 · 파일 탭 모두 닫기 · 탭 고정 · 다른 칸으로 보내기 · 닫은 탭 다시 열기.
  //   · 켜진 탭을 닫으면 가장 최근에 보던 탭으로(자료에서 파일을 열어 보고 닫으면 자료로 돌아간다 — lib/pane-tabs).
  //   · 끌어서 같은 줄 안 순서를 바꾸고, 다른 칸 줄에 놓으면 그 자리에 끼운다(v2/pane-tabdrag).
  function removeTab(zone: Zone, key: TabKey): void {
    //  #4225 — 부품이 × 의 뜻을 따로 가지면(붙은 앱 탭 = 이 세션에서 빼기) 그것만 한다. 탭은 떼기가 끝나 붙은 목록이
    //   비었을 때 syncSessApps 가 걷는다 — 떼기가 실패하면 탭이 남아 있어야 하므로 여기서 먼저 빼지 않는다.
    for (const pane of panes.values()) { const p = pane.parts.get(key); if (p?.onTabClose) { p.onTabClose(); return; } }
    //  붙은 앱 탭인데 아직 한 번도 안 켰다 — 부품이 없으니 어느 앱을 뗄지 모른다. 걷기만 하면 syncSessApps 가 곧 되살린다
    //   (아무 일도 안 한 것). 그러니 먼저 켜서 무엇이 붙어 있는지 보이고, 떼기는 거기서(× 는 켜진 앱 탭에만 선다 — tabEl).
    if (DERIVED_TABS.has(tabBase(key))) { const z = zoneOf(key) || zone; revealZone(z); activate(z, key); return; }
    if (isDefaultApp(key)) return;   // #5319 기본 앱(콘솔 …)은 늘 열려 있다 — 빼려면 우클릭 [기본 앱에서 빼기]
    recordClosed([key]);
    dropTab(zone, key);
  }
  /** 사람이 탭 하나를 닫았다(× · 휠 클릭 · 메뉴 · Delete). 마우스로 닫았으면 그 줄의 폭을 얼린다 — 다음 탭의 × 가 커서 밑에 온다. */
  function closeTab(zone: Zone, key: TabKey, o?: { pointer?: boolean }): void {
    const pane = panes.get(zone);
    if (o?.pointer && pane && !narrow()) {
      freeze(pane);
      //  #5319 파일 탭 줄은 × 가 탭 오른쪽 끝이다 — 닫힌 자리로 미끄러져 들어올 오른쪽 탭이 닫힌 탭의 폭을 물려받아야 그 × 가
      //   바로 커서 밑에 온다(크롬). 켜지더라도 그 폭을 지킨다(frozenAct). 줄에서 손을 떼면 풀려 제 폭으로 돌아간다(thaw).
      if (pane.root.classList.contains('dock-sub') && pane.frozen) {
        const ws = wrapsOf(pane);
        const at = ws.findIndex((w) => w.dataset.tab === key);
        const nx = ws[at + 1]?.dataset.tab;
        const px = pane.frozen.get(key);
        if (nx && px != null) { pane.frozen.set(nx, px); if (pane.frozenAct === key) pane.frozenAct = nx; }
        //  #6629 맨 끝의 켜진 탭을 닫으면 왼쪽 탭이 켜진다 — 밀집 줄(아이콘만)에선 그 탭도 이름 폭을 물려받아 이름 · × 가 선다(아니면 얼린 34 그대로 이름이 없었다).
        else if (!nx && px != null && pane.act === key && ws[at - 1]?.dataset.tab && pane.bar.classList.contains('icon-tabs')) {
          const pv = ws[at - 1].dataset.tab!;
          if (isFileTab(pv) || isKdocTab(pv)) { pane.frozen.set(pv, px); pane.frozenAct = pv; }   // 왼쪽에 붙은 앱 탭(자료)은 정사각 그대로
        }
      }
    }
    removeTab(zone, key);
  }
  /** 닫은 탭을 [닫은 탭 다시 열기] 더미에 쌓는다 — 한 번에 닫은 것이 한 묶음(크롬: 한꺼번에 닫은 것은 한꺼번에 돌아온다). */
  function recordClosed(keys: TabKey[]): void {
    const batch: ClosedTab[] = [];
    for (const k of keys) {
      if (DERIVED_TABS.has(tabBase(k))) continue;          // 붙은 앱은 세션에서 나온다 — 되살릴 탭이 아니다
      const z = zoneOf(k);
      if (!z) continue;
      //  뷰어는 펴 둔 파일, 지식 문서 탭은 펴 둔 지식 이름을 들고 간다(되살릴 때 그것을 다시 편다).
      const path = isFileTab(k) ? rememberedViewerPath(ctx.memKey(), k) : isKdocTab(k) ? (kdocOf(id, k)?.n || '') : '';
      //  #5577 펴 둔 파일을 모르는 뷰어(기억 못 하는 세션 파일 · 남의 프로젝트 파일)는 되살릴 것이 없다 — 쌓으면 [닫은 탭 다시 열기] 가
      //   빈 «뷰어» 를 세운다(격리 리뷰). 지식 문서 탭도 같다.
      if ((isFileTab(k) || isKdocTab(k)) && !path) continue;
      if (isKdocTab(k)) rememberKdoc(id, k, '');   // 닫은 탭의 기억은 지운다 — 되살리면 더미가 든 이름으로 다시 적는다
      batch.push({ key: k, zone: z, at: lay[z].indexOf(k), ...(path ? { path } : {}), ...(isPinned(k) ? { pinned: true } : {}) });
    }
    closedStack = pushClosed(closedStack, batch);
  }
  function dropTab(zone: Zone, key: TabKey, o?: { paint?: boolean; move?: boolean }): void {
    const real = zoneOf(key) || zone;            // 접힌 탭(좁은 폭)은 서랍에서 빼도 아래 칸의 것이다
    const list = lay[real];
    const i = list.indexOf(key);
    if (i < 0) return;
    const before = list.slice();
    const drawn = narrow() ? [...lay.side, ...lay.bottom] : null;   // 서랍에 그려진 줄(좁은 폭)
    list.splice(i, 1);
    lay.pin = lay.pin.filter((k) => k !== key);
    //  부품은 **그려진 칸**에 산다 — 접힌 탭은 아래 칸의 열쇠라도 곁칸에 서 있다. 어디 있든 걷는다.
    for (const pane of panes.values()) dropPartFrom(pane, key);
    tabTitles.delete(key);
    tabFaces.delete(key);
    tabFavs.delete(key);                         // 다시 연 빈 웹 칸에 앞 사이트의 파비콘이 남지 않게(격리 리뷰)
    //  켜진 탭을 닫았으면 **오른쪽 이웃**(크롬 — 맨 끝이면 왼쪽). 뷰어는 가까운 다른 뷰어 → 자료가 먼저다(lib/pane-tabs ①).
    //   «가장 최근에 보던 탭» 은 걷었다(원준 2026-12-06 — 뷰어를 닫는 사이 웹 칸으로 넘어갔다).
    //  ⚠ 여기서 saveAct 를 부르지 않는다 — dropTab 은 세션을 갈아 끼울 때도 불린다(syncSessApps 가 옛 세션의 앱 탭을 걷는다).
    //   그 순간 actKey() 는 이미 **새 세션**이라, 여기서 적으면 새 세션이 기억하던 탭을 덮어쓴다(격리 리뷰 지적). lay.act 는 saveLayout 이 남긴다.
    //  뷰어 → 다른 뷰어 → 자료 · 지식 문서 → 다른 지식 문서 → 지식 목록
    const kin = isFileTab(key) ? [isFileTab, (k: TabKey) => tabBase(k) === 'files']
      : isKdocTab(key) ? [isKdocTab, (k: TabKey) => tabBase(k) === 'knowledge'] : [];
    //  #5577(원준 2026-12-11) 곁칸은 **같은 앱 안에서만** 고른다 — 그 앱의 탭이 하나도 안 남으면 그 앱의 빈 화면(blankApp)이다. 웹 탭을 다 닫았다고
    //   콘솔로 넘어가지 않는다. 세션에서 나오는 탭(붙은 앱 · 요청)은 종전대로 옆 탭 — 그 탭은 세션이 걷는 것이라(요청을 다 하면 사라진다)
    //   빈 «요청» 화면을 남길 까닭이 없다. 아래 칸 · 좁은 폭(서랍)도 종전대로(그 줄은 앱으로 가르지 않는다 — 저장되는 lay.act 까지 종전대로라야
    //   넓은 폭으로 돌아왔을 때 엉뚱한 첫 탭으로 떨어지지 않는다). 옮기기(moveTab)도 닫기가 아니라 종전대로 — 옮긴 자리에 빈 화면을 남기지 않는다(격리 리뷰).
    const app = appOf(key);
    const inApp = real === 'side' && !narrow() && !o?.move && !DERIVED_TABS.has(tabBase(key));
    if (lay.act[real] === key) {
      lay.act[real] = inApp ? landingInApp(before, key, (k) => appOf(k) === app, kin) : landingAfterClose(before, key, kin);
      if (inApp && !lay.act[real]) blankApp = app;
    }
    if (sideActNarrow === key) sideActNarrow = drawn ? landingAfterClose(drawn, key, kin) : null;
    for (const z of ['main', 'side', 'bottom'] as Zone[]) recent[z] = recent[z].filter((k) => k !== key);
    saveLayout();
    if (o?.paint !== false) paintAll();
  }
  function moveTab(key: TabKey, from: Zone, to: Zone, at?: number): void {
    if (from === to) { activate(to, key); return; }
    if (tabBase(key) === 'sessions' && to !== 'main') return;   // 세션은 가운데 칸 밖으로 나가지 않는다(위 불변식)
    //  ⚠ removeTab 이 아니라 dropTab — removeTab 은 «사람이 × 를 눌렀다» 라 부품의 뜻(붙은 앱 탭 = 떼기)을 따른다.
    //   옮기기는 닫기가 아니다: 거기로 가면 앱이 떨어지고 탭은 두 칸에 겹쳐 선다(#4225 격리 리뷰가 잡았다).
    const wasPinned = isPinned(key);
    dropTab(from, key, { paint: false, move: true });
    if (wasPinned) lay.pin = [...lay.pin, key];                  // 고정은 따라간다(크롬: 고정 탭을 다른 창으로 옮겨도 고정)
    lay[to] = placeKey(lay[to], key, at ?? lay[to].length, pinSet());
    addTab(to, key);
  }
  /** 같은 줄 안에서 끌어 놓았다 — to 는 놓은 뒤 설 줄의 자리. 끈 탭이 켜진다(크롬). */
  function reorderTab(zone: Zone, key: TabKey, to: number): void {
    const real = zoneOf(key) || zone;
    if (narrow() || !lay[real].includes(key)) return;
    thawAll();
    lay[real] = placeKey(lay[real], key, to, pinSet());
    activate(real, key);
  }
  /** 탭 고정 / 고정 해제 — 고정하면 아이콘만 남고 고정 탭들 맨 뒤로, 풀면 고정 탭 바로 뒤로(크롬). */
  function togglePin(zone: Zone, key: TabKey): void {
    const real = zoneOf(key) || zone;
    lay.pin = isPinned(key) ? lay.pin.filter((k) => k !== key) : [...lay.pin, key];
    lay[real] = normalizePins(lay[real], pinSet());
    thawAll();
    saveLayout(); paintAll();
  }
  /** 한꺼번에 닫기 — 다른 탭 · 오른쪽 탭 · 파일 탭 모두(lib/pane-tabs bulkTargets). 고정 탭 · 붙은 앱은 남는다. */
  /** #5577 그 탭이 선 줄 — 넓은 화면의 곁칸(머리 줄 독)이면 **그 앱의 탭만**(독 아래 줄), 아니면 그 칸 전부. */
  function rowTabs(zone: Zone, key: TabKey | null): TabKey[] {
    const all = zoneTabs(zone);
    return key && zone === 'side' && dockTop() ? all.filter((k) => appOf(k) === appOf(key)) : all;
  }
  function closeMany(zone: Zone, anchor: TabKey | null, kind: BulkKind): void {
    const keys = bulkTargets(rowTabs(zone, anchor), anchor, kind, { keep: keepInBulk, isFile: isFileTab });
    if (!keys.length) return;
    recordClosed(keys);
    for (const k of keys) dropTab(zone, k, { paint: false });
    //  «다른 탭 닫기» · «오른쪽 탭 닫기» 는 우클릭한 탭이 켜진다(크롬).
    if (anchor && (kind === 'others' || kind === 'right') && zoneTabs(zone).includes(anchor)) {
      const real = zoneOf(anchor) || zone;
      lay.act[real] = anchor;
      if (zone !== 'main') sideActNarrow = anchor;
      saveAct(real, anchor);
    }
    thawAll();
    saveLayout(); paintAll();
    if (keys.length > 1) toast(`탭 ${keys.length}개를 닫았습니다. 탭 줄을 ${touchText('길게 눌러', '우클릭해')} [닫은 탭 다시 열기]로 되살릴 수 있습니다.`);
  }
  /** [닫은 탭 다시 열기] — 가장 최근에 닫은 묶음을 닫기 전 자리에 되살린다. 뷰어는 펴 두었던 파일로 돌아온다.
   *  늘 곁칸으로 — 아래 칸에서 닫은 탭은 곁칸 맨 끝에 선다(아래 칸은 새 탭을 받지 않는다 · lib/pane-tabs landZone). */
  function reopenClosed(): void {
    const r = popClosed(closedStack);
    if (!r) return;
    closedStack = r.rest;
    let last: { zone: Zone; key: TabKey } | null = null;
    for (const t of r.batch) {
      const base = tabBase(t.key);
      if (!ALL.has(base)) continue;
      const zone: Zone = 'side';                 // 아래 칸에서 닫은 탭도 곁칸으로 돌아온다 — 아래 칸은 새 탭을 받지 않는다(landZone)
      //  한 벌만 사는 부품(자료·지식…)을 그 사이 [+] 로 다시 넣었으면 그것을 켠다 — 둘을 세우지 않는다.
      const twin = !partDef(base as PartType).multi ? allKeys().find((k) => tabBase(k) === base) : undefined;
      if (twin) { last = { zone: zoneOf(twin) || zone, key: twin }; continue; }
      //  그 파일이 그 사이 다른 뷰어 탭에 이미 떠 있으면 그 탭을 켠다 — 같은 파일을 두 탭에 세우지 않는다(#4135 «파일마다 뷰어 하나»).
      const open = !t.path ? undefined : base === 'kdoc' ? kdocTabs().find((v) => kdocOf(id, v.key)?.n === t.path)
        : viewerTabs().find((v) => rememberedViewerPath(ctx.memKey(), v.key) === t.path);
      if (open) { last = open; continue; }
      //  열쇠 번호는 그 사이 다른 탭이 가져갔을 수 있다 — 그러면 새 번호로(뷰어는 파일 경로를 다시 적는다).
      const key = allKeys().includes(t.key) ? nextTabKey(base, allKeys()) : t.key;
      forgetLiveViewer(key);   // 되살린 탭은 기억한 파일을 편다 — 그 번호를 가리키던 «같은 파일» 짝은 남의 것(openViewerAt 과 같은 까닭)
      if (t.path) { if (base === 'kdoc') rememberKdoc(id, key, t.path); else rememberViewerPath(ctx.memKey(), key, t.path); }
      if (t.pinned && !isPinned(key)) lay.pin = [...lay.pin, key];   // 고정했던 탭은 고정한 채로 돌아온다
      //  그 자리 숫자는 닫은 칸 줄의 것이다 — 다른 칸(아래 칸)에서 닫은 탭은 곁칸 맨 끝에(«곁칸으로 보내기» 와 같다).
      lay[zone] = placeKey(lay[zone], key, t.zone === zone ? t.at : lay[zone].length, pinSet());
      last = { zone, key };
    }
    if (!last) return;
    thawAll();
    //  켜기는 bringUp 한 길로 — 이미 있던 탭(그 사이 생긴 twin · 같은 파일의 뷰어)이 닫힌 아래 칸에 살면 펼치지 않고
    //   곁칸으로 데려온다(원준 10-01 «밑에서 나오는거 없게» · 격리 리뷰 지적 — 종전엔 revealZone 이 아래 칸을 다시 열었다).
    bringUp(last.zone, last.key);
  }
  /** [닫은 탭 다시 열기] 오른쪽에 적을 말 — 무엇이 돌아오는지(한 개면 이름, 여럿이면 개수). */
  function closedHint(): string {
    const b = closedStack[closedStack.length - 1];
    if (!b) return '';
    if (b.length > 1) return `${b.length}개`;
    const t = b[0];
    return t.path ? (t.path.split('/').pop() || '') : partDef(tabBase(t.key) as PartType).name;
  }

  /** 탭에 걸 이름 — 부품이 단 것(뷰어=파일명·웹=사이트) > 「종류 n」(둘 이상 떠 있을 때) > 종류 이름. */
  function tabName(key: TabKey): string {
    const t = tabTitles.get(key);
    if (t) return t;
    //  뷰어는 켜야 부품이 서고 그때 이름을 단다 — 아직 안 켠 뷰어 탭(새로고침 직후 · 다시 연 탭)은 펴 둔 파일 이름으로 부른다.
    //   (종전엔 «뷰어 5» 로 섰다 — 무엇인지 모르는 탭은 닫을지 말지도 고를 수 없다.)
    if (tabBase(key) === 'editor') { const p = rememberedViewerPath(ctx.memKey(), key); if (p) return p.split('/').pop() || p; }
    if (isKdocTab(key)) { const m = kdocOf(id, key); if (m) return m.t || m.n; }   // #5577 아직 안 켠 지식 문서 탭 — 기억한 제목(없으면 이름)
    const d = partDef(tabBase(key) as PartType);
    const n = tabNum(key);
    return n >= 2 ? `${d.name} ${n}` : d.name;
  }
  /** 탭 아이콘 — 뷰어는 **파일 종류**로 그린다(그림 · 문서 · 코드 · 시안 · 영상). 종전엔 뷰어가 전부 같은 눈 아이콘이라
   *  접힌 줄에서 서로를 가릴 길이 아이콘 어깨의 작은 번호뿐이었다(그 번호가 아이콘을 한쪽으로 치우쳐 보이게 했다 — 원준 신고). */
  function tabIcon(key: TabKey): string {
    const face = tabFaces.get(key);
    if (face) return appGlyphName(face);               // 붙은 앱 = 그 앱의 그림(앱 찾기와 같은 그림)
    const d = partDef(tabBase(key) as PartType);
    //  #5319 파일(뷰어) 탭은 아이콘 하나 — 종류마다 모양(눈 · 네모 · 재생…)을 바꾸면 같은 줄이 어수선하고, 파일 이름이 서기 전엔
    //   눈(뷰어)이었다가 이름이 서면 바뀌어 같은 탭이 모양을 갈아입었다. 종류는 이름의 확장자가 이미 말한다.
    //  #6629 그 판정을 뒤집는다 — 탭이 아이콘만 남는 줄(#6229)에선 확장자가 안 보여 그림 · 영상 · PDF 가 모두 같은 분홍 문서였다(원준 2026-12-20).
    //   종류는 탭 이름(펴 둔 파일)의 확장자로 가른다(panes-kit fileFace). 이름이 서기 전엔 문서 얼굴이다.
    return tabBase(key) === 'editor' ? fileFace(tabName(key)).icon : d.icon;
  }
  /** 탭 아이콘 자리의 그림 주소 — 붙은 앱 얼굴이 먼저, 그다음 부품이 단 그림(파비콘). 받지 못한 그림이면 없다(종류 아이콘). */
  function tabFav(key: TabKey): string {
    if (tabFaces.get(key)) return '';
    const f = siteIconFor(tabFavs.get(key) || '');
    return f && !isBadFav(f) ? f : '';
  }
  /** 아이콘 자리의 내용 — 파비콘이 있으면 그 그림, 없으면 종류 아이콘. 그림을 못 받으면(404 · 막힘) 그 자리에서 종류 아이콘으로 바꾼다.
   *  lead 는 그 자리(띠의 pn-tab-lead) — 바꿀 때 data-ic 도 맞춰 paintTabs 가 같은 그림을 다시 부르지 않게 한다. */
  function leadArt(key: TabKey, px: number, lead?: HTMLElement): Node {
    const ic = tabIcon(key);
    const fav = tabFav(key);
    if (!fav) return pnIcon(glyphAt(ic, px), 'pn-i sm');
    const img = el('img', { class: 'pn-tab-fav', src: fav, alt: '', referrerpolicy: 'no-referrer', decoding: 'async', draggable: 'false' }) as HTMLImageElement;
    img.addEventListener('error', () => {
      badFavs.set(fav, Date.now());
      findSiteIcon(fav);   // #7109 짐작한 자리에 없다 — 서버가 찾아 주면 onSiteIcon 이 띠를 다시 그린다
      //  그사이 그 자리가 다른 그림으로 갈렸으면(늦게 온 오류) 손대지 않는다 — 새 그림의 표시(data-ic)를 덮으면 한 번 더 그린다(격리 리뷰).
      if (!img.parentNode) return;
      img.replaceWith(pnIcon(glyphAt(ic, px), 'pn-i sm'));
      if (lead) lead.dataset.ic = ic;
    }, { once: true });
    askWhenSlow(img, fav);
    return img;
  }
  /** 띠의 아이콘 자리를 가리는 열쇠 — 그림이면 «fav:주소», 아니면 아이콘 이름. 같으면 다시 그리지 않는다. */
  const leadKey = (key: TabKey): string => { const f = tabFav(key); return f ? 'fav:' + f : tabIcon(key); };
  /** 탭의 색 토큰 이름(--gi-c-<이름>) — 탭이 단 얼굴이 있으면 그 앱의 색, 없으면 종류의 색(lib/pane-dock appColor). */
  const tabColor = (key: TabKey): string => tabFaces.get(key) || (tabBase(key) === 'editor' ? fileFace(tabName(key)).color : appColor(tabBase(key)));
  /** 탭 툴팁 — 이름이 줄어 있거나 아이콘만 남았을 때 여기서 온전한 이름을 읽는다. */
  function tabTip(key: TabKey): string {
    const d = partDef(tabBase(key) as PartType);
    const nm = tabName(key);
    const head = nm === d.name || tabNum(key) > 1 && !tabTitles.get(key) ? `${nm} — ${d.hint}` : nm;
    return isPinned(key) ? `${head}\n(고정한 탭입니다. ${touchText('길게 눌러', '우클릭해')} 고정을 해제할 수 있습니다)` : head;
  }
  function tabEl(zone: Zone, key: TabKey, on: boolean): HTMLElement {
    const nm = tabName(key);
    const pinned = isPinned(key);
    const lk = leadKey(key);
    const lead = el('span', { class: 'pn-tab-lead', 'data-ic': lk }) as HTMLElement;
    lead.append(leadArt(key, 14, lead));
    const b = el('button', {
      class: 'pn-tab', type: 'button', role: 'tab', tabindex: on ? '0' : '-1',
      'aria-selected': String(on), title: tabTip(key), 'aria-label': nm,
      //  끌기로 끝난 누름의 click 은 켜기가 아니다(놓을 때 셸이 이미 켰다 — reorderTab).
      onclick: () => { if (consumeDragClick()) return; if (reselect(zone, key)) return; activate(zone, key); },
      //  우클릭 = 이 탭을 어떻게 할까(#762 · #3870) — 닫기 · 한꺼번에 닫기 · 고정 · 다른 칸으로 보내기 · 다시 열기.
      oncontextmenu: (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); tabMenu(e, zone, key); },
    }, lead, el('span', { class: 'pn-tab-t', text: nm })) as HTMLElement;
    const detachX = tabBase(key) === SESSAPP_TAB;   // #4225 붙은 앱 탭의 × 는 «닫기» 가 아니라 «이 세션에서 빼기»
    //  × 는 아이콘 자리에 겹쳐 선다(CSS: 마우스를 올리면 아이콘이 × 로 바뀐다). 고정 탭은 × 가 없다(크롬) — 메뉴로 닫는다.
    //  tabindex -1: 키보드는 탭 위에서 Delete 로 닫는다(× 마다 초점이 서면 탭 사이를 옮겨 다니기가 두 배로 길어진다).
    //  붙은 앱 탭은 **켜졌을 때만** × — 떼기는 그 앱 화면이 서 있어야 어느 앱인지 안다(removeTab 머리의 같은 사정).
    //  #5713 요청 탭은 × 가 없다 — 닫는 탭이 아니라 요청을 다 하면(또는 «나중에» 로 접으면) 사라지는 탭이다.
    const x = pinned || tabBase(key) === SESSASK_TAB || (detachX && !on) ? null : el('button', {
      class: 'pn-tab-x', type: 'button', tabindex: '-1',
      title: detachX ? `${nm}을(를) 이 세션에서 뺍니다. 앱의 데이터는 그대로 남습니다` : `${nm} 탭 닫기`,
      'aria-label': detachX ? `${nm} 빼기` : `${nm} 닫기`,
      //  폭은 **마우스로** 닫을 때만 얼린다 — 손가락은 pointerleave 가 click 보다 먼저 와서 풀 기회가 없다(격리 리뷰 지적).
      onclick: (e: MouseEvent) => { e.stopPropagation(); const pt = (e as PointerEvent).pointerType; closeTab(zone, key, { pointer: pt ? pt === 'mouse' : e.detail > 0 && matchMedia('(pointer: fine)').matches }); },   // 사파리 click 엔 pointerType 이 없다
    }, pnIcon('x', 'pn-i xs'));
    //  #4443 — 앱마다 한 색(--ac): 아이콘 칩의 선 · 켜진 탭의 옅은 물. 독 아이콘과 같은 토큰이라 같은 앱으로 읽힌다(lib/pane-dock appColor).
    //   단추에도 건다 — 끌 때 뜨는 조각(pane-tabdrag 의 고스트)은 단추만 복제한다.
    const ac = `--ac: var(--gi-c-${tabColor(key)})`;
    b.setAttribute('style', ac);
    const w = el('span', { class: 'pn-tabwrap' + (on ? ' on' : '') + (pinned ? ' pinned' : ''), 'data-tab': key, style: ac, role: 'presentation' }, b, x) as HTMLElement;
    //  휠 클릭 = 닫기(크롬·사파리). 누를 때 브라우저의 자동 스크롤이 뜨지 않게 mousedown 도 막는다.
    w.addEventListener('contextmenu', (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); tabMenu(e, zone, key); });   // × 위에서도 이 탭의 메뉴(#6565)
    w.addEventListener('mousedown', (e: MouseEvent) => { if (e.button === 1) e.preventDefault(); });
    w.addEventListener('auxclick', (e: MouseEvent) => {
      if (e.button !== 1) return;
      e.preventDefault(); e.stopPropagation();
      if (!pinned && !(detachX && !on)) closeTab(zone, key, { pointer: true });
    });
    //  끌어 옮기기 — 같은 줄 안에서 순서 · 다른 칸으로(v2/pane-tabdrag). 좁은 폭(서랍)은 칸이 하나뿐이라 끌지 않는다.
    w.addEventListener('pointerdown', (e: PointerEvent) => { if (!narrow()) beginTabDrag(dragHost, zone, key, w, e); });
    return w;
  }

  /** 지금 띠에 서 있는 탭들 — [열쇠, 겉싸개]. paintTabs 가 이름만 갈아 끼울 때 쓴다. */
  function tabNodes(pane: Pane): Array<[TabKey, HTMLElement]> {
    return [...pane.tabs.querySelectorAll('.pn-tabwrap')]
      .map((n) => [String((n as HTMLElement).dataset.tab || ''), n as HTMLElement] as [TabKey, HTMLElement])
      .filter(([k]) => !!k);
  }

  /** 행 묶음 사이에만 구분선 — 빈 묶음이 두 줄 구분선을 만들지 않게. */
  const withSeps = (groups: CtxRow[][]): CtxRow[] => groups.filter((g) => g.length).flatMap((g, i) => (i ? [{ sep: true, label: '' }, ...g] : g));

  /** 탭 우클릭 메뉴(크롬·사파리 순서) — 닫기들 · 고정·하나 더·보내기 · 닫은 탭 다시 열기. */
  function tabMenu(e: MouseEvent, zone: Zone, key: TabKey): void {
    const type = tabBase(key) as PartType;
    const d = partDef(type);
    //  #5577 머리 줄 독이면 이 줄엔 그 앱의 탭만 선다 — «다른 탭 · 오른쪽 탭 닫기» 도 그 줄 안에서만(안 보이는 다른 앱의 탭을 닫지 않는다).
    const list = rowTabs(zone, key);
    const derived = DERIVED_TABS.has(type);
    const pinned = isPinned(key);
    const o = { keep: keepInBulk, isFile: isFileTab };
    const others = bulkTargets(list, key, 'others', o).length;
    const right = bulkTargets(list, key, 'right', o).length;
    const files = bulkTargets(list, null, 'files', o).length;
    const toZone: Record<Zone, string> = { main: '가운데 칸으로', side: sideLabels(isLeft()).sendTo, bottom: '아래 칸으로' };   // 받침마다 조사가 다르다
    const canGo = (z: Zone): boolean => !narrow() && z !== zone && !(type === 'sessions' && z !== 'main') && z !== 'main';   // 좁은 폭엔 칸이 하나뿐
    //  지금 할 수 없는 일은 적지 않는다(#6565) — 기본 앱은 닫히지 않으므로 「닫기」 가 없다.
    const rows = withSeps([
      [
        ...(derived || !isDefaultApp(key) ? [{ label: derived ? '이 세션에서 빼기' : '닫기', icon: 'x', hint: derived || touchOnly() ? '' : '휠 클릭', run: () => closeTab(zone, key) }] : []),
        ...(others ? [{ label: '다른 탭 닫기', hint: `${others}개`, run: () => closeMany(zone, key, 'others') }] : []),
        ...(right ? [{ label: '오른쪽 탭 닫기', hint: `${right}개`, run: () => closeMany(zone, key, 'right') }] : []),
        ...(files ? [{ label: '파일 탭 모두 닫기', hint: `${files}개`, run: () => closeMany(zone, null, 'files') }] : []),
      ],
      [
        //  #5319 곁칸의 앱 탭(첫 탭)은 «기본 앱» 으로 — 사람마다 늘 열려 있는 앱 한 벌(콘솔은 못 뺀다). 파일 탭 · 다른 칸은 종전 «탭 고정».
        ...(derived ? [] : zone === 'side' && !isFileTab(key) && !isKdocTab(key) && tabBase(key) === key
          ? (isMustApp(key) ? [] : [{ label: isDefaultApp(key) ? '기본 앱에서 빼기' : '기본 앱으로 두기', icon: 'pin', run: () => setDefaultApp(key, !isDefaultApp(key)) }])
          : [{ label: pinned ? '탭 고정 해제' : '탭 고정', icon: 'pin', run: () => togglePin(zone, key) }]),
        //  하나 더 — 아래 칸의 옛 탭에서 불러도 새 탭은 곁칸에 선다(landZone).
        ...(d.multi && d.pickable !== false ? [{ label: `새 ${d.name} 탭`, icon: 'plus', run: () => { addPart(landZone(zone), type); } }] : []),
        //  #4443(원준 10-05 «아래칸에 여는거 우리 안하기로 했잖음») — 아래 칸으로는 보내지 않는다. 아래 칸에 남은 옛 탭은 곁칸으로 보낼 수 있다.
        ...(['side'] as Zone[]).filter(canGo).map((z) => ({
          label: `${toZone[z]} 보내기`, icon: 'moveto', run: () => { openZone(z); moveTab(key, zone, z); },
        })),
      ],
      closedStack.length ? [{ label: '닫은 탭 다시 열기', icon: 'undo', hint: closedHint(), run: () => reopenClosed() }] : [],
    ]);
    //  이 탭에 할 일이 없으면(늘 열려 있는 콘솔 하나뿐일 때) 탭 줄 빈 자리와 같은 메뉴를 띄운다.
    if (rows.length) ctxMenu(e.clientX, e.clientY, rows, { title: tabName(key) });
    else ctxMenu(e.clientX, e.clientY, withSeps([stripMenuRows(zone), asideRows()]));
  }

  /** [모두 보기] — 탭 이름이 줄었거나 접혔거나 넘쳤을 때 서는 목록(CSS: .pn-tabbar.shrunk · .compact · .has-more).
   *  #3870 — × 를 눌러도 목록이 **열린 채** 그 줄만 사라진다(종전엔 × 한 번마다 목록이 닫혀 매번 다시 열어야 했다).
   *  발치에 [파일 탭 n개 모두 닫기] · [닫은 탭 다시 열기]. */
  function moreBtn(zone: Zone, only?: (k: TabKey) => boolean): HTMLElement {
    //  only — #5319 독 아래 파일 탭 줄의 [n ▾]: 그 줄에 선 탭만(열어 둔 파일) 나열하고 단추에 그 수를 쓴다.
    const n = only ? zoneTabs(zone).filter(only).length : 0;
    const b = (only
      ? el('button', { class: 'pn-tab-more pn-sub-list', type: 'button', title: '열어 둔 탭을 모두 봅니다. 고르거나 닫을 수 있습니다', 'aria-label': `열어 둔 탭 ${n}개 모두 보기` },
        el('span', { class: 'pn-sub-n', text: String(n) }), pnIcon('chev', 'pn-i sm'))
      : el('button', { class: 'pn-tab-more', type: 'button', title: '이 칸에 열린 탭을 모두 봅니다', 'aria-label': '탭 모두 보기' }, pnIcon('chev', 'pn-i sm'))) as HTMLElement;
    b.onclick = () => {
      const listEl = el('div', { class: 'pn-pop-list' }) as HTMLElement;
      const foot = el('div', { class: 'pn-pop-foot' }) as HTMLElement;
      let close: () => void = () => { /* 아래에서 채운다 */ };
      const fill = (): void => {
        const list = zoneTabs(zone).filter((t) => tabBase(t) !== 'sessions' && (!only || only(t)));
        const act = panes.get(zone)?.act ?? lay.act[zone];
        listEl.replaceChildren(...list.map((t) => {
          const d = partDef(tabBase(t) as PartType);
          const nm = tabName(t);
          const pinned = isPinned(t);
          return el('div', { class: 'pn-pop-line' + (act === t ? ' on' : '') },
            el('button', { class: 'pn-pop-row', type: 'button', title: nm, onclick: () => { close(); activate(zone, t); } },
              leadArt(t, 13),
              el('span', { class: 'n' }, el('b', { text: nm }), el('span', { class: 'pn-fine', text: isDefaultApp(t) ? '기본 앱이라 항상 열려 있습니다' : pinned ? '고정한 탭' : isFileTab(t) && nm !== d.name ? kindOf(nm).type || '파일' : nm === d.name ? d.hint : d.name }))),   // #6629 파일은 «뷰어» 대신 종류(그림 · 영상 · PDF …)
            pinned ? null : el('button', {
              class: 'pn-pop-x', type: 'button', title: `${nm} 탭 닫기`, 'aria-label': `${nm} 닫기`,
              onclick: () => { removeTab(zone, t); if (zoneTabs(zone).some((k) => tabBase(k) !== 'sessions' && (!only || only(k)))) fill(); else close(); },
            }, pnIcon('x', 'pn-i xs')));
        }));
        const files = bulkTargets(zoneTabs(zone), null, 'files', { keep: keepInBulk, isFile: isFileTab }).length;
        foot.replaceChildren(...[
          files ? el('button', { class: 'btn-text', type: 'button', text: `파일 탭 ${files}개 모두 닫기`, onclick: () => { closeMany(zone, null, 'files'); fill(); } }) : null,
          closedStack.length ? el('button', { class: 'btn-text', type: 'button', text: '닫은 탭 다시 열기', onclick: () => { reopenClosed(); fill(); } }) : null,
        ].filter(Boolean) as HTMLElement[]);
        foot.hidden = !foot.childElementCount;
      };
      fill();
      close = anchoredPopover(b, el('div', { class: 'pn-pop' },
        listEl, foot));
    };
    return b;
  }

  /** 탭 줄 빈 자리의 메뉴 행. */
  function stripMenuRows(zone: Zone): CtxRow[] {
    const files = bulkTargets(zoneTabs(zone), null, 'files', { keep: keepInBulk, isFile: isFileTab }).length;
    return [
      ...(closedStack.length ? [{ label: '닫은 탭 다시 열기', icon: 'undo', hint: closedHint(), run: () => reopenClosed() }] : []),
      ...(files ? [{ label: '파일 탭 모두 닫기', hint: `${files}개`, run: () => closeMany(zone, null, 'files') }] : []),
    ];
  }

  /** 탭 줄에서의 키보드(WAI-ARIA 탭 패턴) — ←/→/Home/End 로 초점을 옮기고(Enter·Space 가 켠다), Delete·Backspace 로 닫는다. */
  function onTabsKey(p: Pane, e: KeyboardEvent): void {
    const btn = (e.target as HTMLElement | null)?.closest('.pn-tab') as HTMLElement | null;
    if (!btn || !p.tabs.contains(btn)) return;
    const btns = wrapsOf(p).map((w) => w.querySelector('.pn-tab') as HTMLElement).filter(Boolean);
    const i = btns.indexOf(btn);
    if (i < 0) return;
    const key = (btn.parentElement as HTMLElement | null)?.dataset.tab || '';
    if ((e.key === 'Delete' || e.key === 'Backspace') && key) {
      e.preventDefault();
      if (isPinned(key)) return;                  // 고정 탭은 메뉴로 닫는다(실수로 지우지 않게)
      closeTab(p.zone, key);
      (p.tabs.querySelector('.pn-tabwrap.on .pn-tab') as HTMLElement | null)?.focus();
      return;
    }
    const j = e.key === 'ArrowRight' ? (i + 1) % btns.length : e.key === 'ArrowLeft' ? (i - 1 + btns.length) % btns.length
      : e.key === 'Home' ? 0 : e.key === 'End' ? btns.length - 1 : -1;
    if (j < 0) return;
    e.preventDefault();
    for (const x of btns) x.tabIndex = -1;
    btns[j].tabIndex = 0;
    btns[j].focus();
    btns[j].scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }

  function addBtn(zone: Zone): HTMLElement {
    const b = el('button', { class: 'pn-tab-add', type: 'button', title: '사이드바에 앱을 더합니다', 'aria-label': '앱 추가' }, pnIcon('plus', 'pn-i sm')) as HTMLElement;
    b.onclick = () => openPicker(b, zone);
    return b;
  }
  /** 그 칸에 넣을 것을 고르는 «앱 서랍» — 탭 줄 [＋] 가 연다(v2/pane-drawer · 독 ⊞ 와 같은 판 · 같은 타일 · 같은 묶음).
   *  #4443(원준 10-05): 묶음 둘 — «사이드바 앱»(이 칸에 탭으로) · «이 세션에 붙이기»(설치 앱 · AI 도 같이 쓴다).
   *  여기서 여는 것은 모두 사이드바에 선다 — «새 탭으로 여는 앱» 도, 아래 칸도 없다(«아래칸에 여는거 우리 안하기로 했잖음»). */
  function openPicker(anchor: HTMLElement, zone: Zone): void {
    //  ★ 이미 있어도 **multi 부품이면 하나 더** 낼 수 있다(#762) — 셸은 그 선언만 본다(부품 이름이 여기 안 박힌다).
    const has = (t: PartType): boolean => zoneTabs(zone).some((k) => tabBase(k) === t);
    //  «앱» 칸은 pickable:false — 세션에 앱을 붙이는 일은 아래 «이 세션에 붙이기» 묶음이 한다(원준 10-05 «애초에 어떻게 앱을 +해서 탭으로»).
    const rest = PART_DEFS.filter((d) => d.pickable !== false   // pickable:false(뷰어 · 앱) — 파일에서만 · 묶음으로 연다
      && !(d.type === 'sessions' && zone !== 'main')     // 세션은 가운데 칸의 것 — 여기 넣으면 뺄 수가 없다(위 불변식)
      && !(loose && (d.type === 'files' || d.type === 'knowledge' || d.type === 'tasks')));   // 뷰어는 세션 폴더 파일도 열므로 남긴다
    const side: DrawerItem[] = rest.map((d) => {
      const existing = zoneTabs(zone).find((k) => tabBase(k) === d.type);
      return { id: d.type, name: d.name, hint: existing && !d.multi ? '이미 열려 있습니다. 누르면 열린 앱으로 이동합니다.' : d.hint,
        more: !!d.multi && has(d.type), opened: !!existing, ic: () => dockTile(d.icon, d.type),
        pick: () => { if (existing && !d.multi) bringUp(zone, existing); else addPart(zone, d.type); } };
    });
    const sid = curSession();
    const attachSec = (apps: Awaited<ReturnType<typeof listSessionApps>> | null) => ({
      title: '이 세션에 붙이기', note: sid ? 'AI도 함께 씁니다. 누르면 사이드바에 추가됩니다' : '세션을 열면 추가할 수 있습니다',
      //  독 ⊞ 와 같은 표 — 화면이 있거나 AI 가 쓸 데이터가 있는 설치 앱(시스템 앱 · 이 세션 앱 자신 제외)
      items: apps === null ? null : apps.filter((a) => a.id !== 'ai-session' && !a.system && (hasAppScreen(a) || a.tables.length > 0)).map((a): DrawerItem => ({
        id: a.id, name: a.title, off: !sid, ic: () => appGlassIcon(installedAppFace({ id: a.id, hasUi: hasAppScreen(a), icon: a.icon })),
        hint: sid ? `「${a.title}」을(를) 이 세션에 추가합니다. AI도 같은 화면을 씁니다.` : '세션을 열면 추가할 수 있습니다',
        pick: () => { void attachApp({ id: a.id, title: a.title }); },
      })),
    });
    const h = openAppDrawer(anchor, {
      label: '사이드바에 앱 추가', placeholder: '앱 찾기',
      sections: [{ title: '사이드바 앱', note: '누르면 사이드바에 탭으로 열립니다', items: side }, attachSec(null)],
      // 문패의 [칸] 버튼을 빼면서(원준 2026-08-20) 배치 복구가 갈 곳이 없어졌다 — '화면에 무엇을 둘까'를 고르는 자리는 여기뿐이라
      //  되돌리기를 이 발치에 둔다. #4443 — «아래 칸 열기» 는 걷었다(아래 칸에는 새로 열지 않는다).
      foot: [{ label: '기본 배치로', title: '이 프로젝트의 탭 배치를 처음 상태로 되돌리기', icon: 'undo', run: () => resetLayout() }],
    });
    void listSessionApps().then((apps) => h.setSection(1, attachSec(apps))).catch(() => h.setSection(1, attachSec([])));
  }
  /** 이 세션에 앱을 붙인다 — 붙으면 셸이 «새로 붙음»을 보고 그 앱 탭을 세워 켠다. 독 ⊞ · [＋] 앱 서랍이 같은 길로 부른다. */
  async function attachApp(a: { id: string; title: string }): Promise<void> {
    const sid = curSession();
    if (!sid) return;
    if (await attachAppToSession(sid, a.id, a.title)) {
      wrap.dispatchEvent(new CustomEvent(SHOW_SESSAPP_EVT, { detail: { app_id: a.id } }));
      toast(`「${a.title}」을(를) 이 세션에 추가했습니다. 사이드바에서 AI와 함께 쓸 수 있습니다.`);
    }
  }


  // ── 세션 탭 줄은 없앴다(원준 2026-08-20) ──────────────────────────────────────
  //  "한 프로젝트에서 여러 세션 고르는 건 그냥 사이드바에서 하면 될 것 같아" — 같은 목록이 사이드바(프로젝트 폴더 안)와
  //  이 줄에 두 벌 있었고, 세션이 40개씩 쌓이면 그 줄이 화면 폭을 다 먹었다(실측: 이 프로젝트 41개).
  //  그래서 **고르기는 사이드바 한 곳**으로 모으고, 이 칸은 '지금 보는 세션 하나'만 그린다.
  //  함께 사라진 것: 세션 탭의 ×(보관·치우기)·끌어 순서 바꾸기·두 번 눌러 이름 고치기 — 줄이 없으니 붙을 자리가 없다.
  //   · 보관은 세션 머리줄 [⋯ ▸ 이 세션 보관]으로 옮겼다.
  //   · 이름 고치기는 머리줄 제목(두 번 누르기·연필)과 최상단 탭(두 번 누르기)에 그대로 있다.
  //   · '탭에서 치우기'는 개념 자체가 없어졌다(치울 줄이 없다).

  // ── #5577 앱의 빈 화면(원준 2026-12-11 «기본 페이지가 있게 · 웹브라우저 로고에서 탭 없을 때 화면 하나 만들고») ──────────────
  //  곁칸에서 그 앱의 마지막 탭을 닫았을 때 선다(blankApp). 웹은 크롬의 새 탭처럼 주소칸 하나 — 치고 Enter 면 그 주소로 새 웹 탭.
  //  다른 앱(타임라인 · 미리보기 …)은 다시 여는 단추. 콘솔 · 프로젝트 · 자료 · 지식은 기본 탭이 늘 있어 여기 오지 않는다.
  /** 그 앱의 새 탭 — 웹이면 주소를 실어서(빈 주소면 빈 웹 탭). */
  function openFromBlank(app: string, url = ''): void {
    const key = nextTabKey(app as PartType, allKeys());
    if (app === 'web' && url) openInWebPart(ctxFor(key), url);   // 부품이 서며 그 탭의 주소를 읽는다(서기 전에 적는다)
    addTab('side', key);
    const input = sidePane.parts.get(key)?.root.querySelector<HTMLInputElement>('input:not([type=file]):not([hidden])');
    input?.focus({ preventScroll: true });
  }
  function blankNewBtn(app: string): HTMLElement {
    return el('button', { class: 'pn-blank-new', type: 'button', title: '새 탭을 엽니다', 'aria-label': `${partDef(app as PartType).name} 새 탭`, onclick: () => openFromBlank(app) },
      pnIcon('plus', 'pn-i sm'), el('span', { text: '새 탭' })) as HTMLElement;
  }
  function blankPage(app: string): HTMLElement {
    const d = partDef(app as PartType);
    const face = el('span', { class: 'pn-blank-ic', style: `--ac: var(--gi-c-${appColor(app)})` }, pnIcon(glyphAt(d.icon, 26), 'pn-i')) as HTMLElement;   // 26px 칸 — 크기 규칙(glyphAt)
    const page = el('div', { class: 'pn-blank', 'data-app': app, role: 'region', 'aria-label': `${d.name}: 열린 탭 없음` }) as HTMLElement;
    if (app === 'web') {
      const input = el('input', { class: 'pn-blank-in', type: 'text', placeholder: '주소 또는 검색어', 'aria-label': '주소 또는 검색어', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
      //  한글 조합 중의 Enter 는 글자 확정이다(열지 않는다 — 조합이 끝난 뒤의 Enter 로 연다).
      input.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); openFromBlank('web', input.value.trim()); } });
      page.append(face,
        el('b', { class: 'pn-blank-t', text: '열린 웹 탭이 없습니다' }),
        el('p', { class: 'pn-fine', say: '주소를 입력하고 [열기]를 누르면 새 탭으로 열립니다. AI가 웹을 쓰면 그 탭도 여기에 보입니다.' }),
        el('div', { class: 'pn-blank-row' }, input,
          el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: '열기', onclick: () => openFromBlank('web', input.value.trim()) })));
      return page;
    }
    page.append(face,
      el('b', { class: 'pn-blank-t', text: `열린 ${d.name} 탭이 없습니다` }),
      el('p', { class: 'pn-fine', say: d.hint }),
      el('button', { class: 'btn btn-sm', type: 'button', onclick: () => openFromBlank(app) }, pnIcon('plus', 'pn-i sm'), el('span', { text: `${d.name} 열기` })));
    return page;
  }

  //  [넓게 보기](#7089) — 넓힘은 셸(mobile.ts)이 쥔다. 줄을 다시 그려도 같은 단추를 쓰고, 상태가 바뀌면 그림과 이름만 갈아 끼운다.
  let wideEl: HTMLElement | null = null;
  let drawerWide = false;
  const paintWide = (): void => {
    if (!wideEl) return;
    wideEl.replaceChildren(pnIcon(drawerWide ? 'unwiden' : 'widen', 'pn-i sm'));
    wideEl.setAttribute('aria-label', drawerWide ? '원래 폭으로 줄이기' : '화면 폭으로 넓히기');
    wideEl.title = drawerWide ? '원래 폭으로 줄입니다' : '화면 폭 전체로 넓힙니다';
  };
  const offWide = opts.watchDrawerWide?.((on) => { drawerWide = on; paintWide(); }) ?? null;
  function drawerWideBtn(): HTMLElement {
    if (!wideEl) { wideEl = el('button', { class: 'pn-pane-wide', type: 'button', onclick: () => opts.onToggleDrawerWide?.() }) as HTMLElement; paintWide(); }
    return wideEl;
  }
  function paintPane(zone: Zone): void {
    const pane = panes.get(zone)!;
    const n = narrow();
    //  끄는 중에 줄을 다시 그리면 잡고 있던 탭이 사라진다 — 끌기를 먼저 없던 일로(놓을 때 셸이 다시 그리는 것은 끌기가 끝난 뒤다).
    cancelTabDrag();
    //  좁은 폭의 아래 칸 — 탭은 곁칸(서랍)에 접혀 들어갔다. 줄도 부품도 세우지 않는다(배치는 그대로 둔다).
    if (n && zone === 'bottom') {
      pane.act = null; pane.tabs.replaceChildren(); pane.tail.replaceChildren(); pane.bar.hidden = true;
      for (const p of pane.parts.values()) p.root.hidden = true;
      return;
    }
    const list = zoneTabs(zone);
    restoreWebLabels(pane, list);
    let act = lay.act[zone];
    //  좁은 폭의 곁칸 — 서랍에서 켠 것 > 곁칸의 켜짐 > 아래 칸의 켜짐. 접힌 열쇠는 lay.act.side 에 적지 않는다(데스크톱 배치 보존).
    if (n && zone === 'side') act = sideActNarrow && list.includes(sideActNarrow) ? sideActNarrow : (act && list.includes(act) ? act : (lay.act.bottom && list.includes(lay.act.bottom) ? lay.act.bottom : null));
    if (act && !list.includes(act)) act = null;
    //  #5577 그 앱의 마지막 탭을 닫았다(dropTab → blankApp) — 첫 탭(다른 앱)으로 떨어지지 않고 그 앱의 빈 화면에 머문다.
    //   켜진 탭이 있으면(다른 길로 켜졌다) 빈 화면은 걷힌다. 좁은 폭(서랍)은 탭 줄이 앱을 가리지 않으니 종전대로 첫 탭.
    if (zone === 'side' && act) blankApp = null;
    const blank = zone === 'side' && !n && !act && blankApp ? blankApp : null;
    if (!act && list.length && !blank) act = list[0];
    if (!(n && zone === 'side' && act && lay.bottom.includes(act))) lay.act[zone] = act;
    pane.act = act;
    if (act) recent[zone] = touchRecent(recent[zone], act);   // 처음 그릴 때 켜져 있던 탭도 «본 것» 이다

    if (zone === 'side') sideHide = null;   // 좁은 폭은 서랍 닫기 단추라 칸 이름을 안 쓴다
    const hideBtn = zone === 'side'
      //  좁은 폭에선 «곁칸 접기»가 아니라 **서랍 닫기**다 — 접기는 눌러도 보이는 게 안 변하는데 sideOn:false 만 저장돼 데스크톱 곁칸이 사라졌다.
      ? (n ? el('button', { class: 'pn-pane-hide', type: 'button', title: '이 창을 닫습니다', 'aria-label': '닫기', onclick: () => opts.onCloseDrawer?.() }, pnIcon('x', 'pn-i sm'))
        : (sideHide = el('button', { class: 'pn-pane-hide', type: 'button', title: sideLabels(isLeft()).hideTitle, 'aria-label': sideLabels(isLeft()).hideAria, onclick: () => { lay.sideOn = false; saveLayout(); saveView({ sideOn: false }); paintAll(); } }, pnIcon('chev', 'pn-i sm')) as HTMLElement))
      : zone === 'bottom'
        ? el('button', { class: 'pn-pane-hide', type: 'button', title: '아래 칸을 닫습니다', 'aria-label': '아래 칸 닫기', onclick: () => { lay.bottomOn = false; saveLayout(); saveView({ bottomOn: false }); paintAll(); } }, pnIcon('x', 'pn-i sm'))
        : null;
    //  좁은 폭의 서랍을 화면 폭 전체로(#7089) — 폰은 서랍이 이미 화면 폭이라 CSS 가 감춘다(50-mobile.css).
    const wideBtn = n && zone === 'side' && opts.onToggleDrawerWide ? drawerWideBtn() : null;
    // 'sessions' 는 탭 하나가 아니라 **세션마다 탭 하나**로 펼친다(그 부품이 살아 있어야 하므로 먼저 만든다).
    const tabsOf = (t: TabKey): HTMLElement[] => {
      if (tabBase(t) !== 'sessions') return [tabEl(zone, t, t === act)];
      ensurePart(pane, t);
      return [];       // 세션은 탭을 만들지 않는다 — 고르기는 사이드바가 한다(위 주석)
    };
    // '＋'가 한 줄에 둘이면 무엇이 열리는지 읽히지 않는다(원준 2026-08-20). 이 칸이 **세션 전용**이면
    //  일반 [+](칸에 내용 더하기)를 빼고 [+ 새 세션] 하나만 둔다 — 다른 것을 넣고 싶으면 곁칸의 [+]로 넣는다.
    const sessionOnly = list.length === 1 && tabBase(list[0]) === 'sessions';
    pane.tabs.replaceChildren(...list.flatMap(tabsOf));
    // 손잡이는 띠 **밖**이라 탭이 몇 개가 되든 밀려나지 않는다(위 makePane 주석). [모두 보기]는 탭이 둘 이상일
    //  때만 만들고, 실제로 보이는 건 띠가 넘칠 때뿐이다(syncMore).
    // ⚠ replaceChildren 은 el() 과 달리 null 을 걸러 주지 않는다 — 넣으면 'null' 이 글자로 찍힌다.
    //  #5319 넓은 화면의 곁칸 머리 줄은 독이다(dockSlot) — 탭 띠 · 접기는 감추고 [열린 탭 ∨] · [＋](앱 서랍)만 남긴다.
    //   4차(원준 2026-11-05): 켜진 앱 이름은 독 아이콘 아래 이름표가 말한다. [∨] 는 한 앱이 둘 넘게 떴을 때만 — 아니면 독 아이콘이 탭 하나하나다.
    //   독의 아이콘(누르면 그 앱 · 여럿이면 돌아가며)이 탭 띠를, 문패의 접기 단추(⌘⌥B)가 접기를 맡는다. 독의 [모든 앱] 칸은 이 줄에선
    //   세우지 않는다 — [＋] 와 같은 일이다(한 줄에 «앱 더하기» 가 둘이면 무엇이 다른지 읽히지 않는다).
    //   탭 띠는 그대로 채워 둔다(부품을 살려 두는 길 · 탭 끌어 놓기가 그 띠를 읽는다) — 보이기만 CSS 가 끈다(42-v2-dock.css).
    const top = zone === 'side' && dockTop();
    pane.root.classList.toggle('dock-top', top);
    //  #5319 독 아래 탭 줄(2026-11-05 — 뷰어를 여럿 띄우면 독의 [뷰어] 한 칸이 돌아가며 보여 줄 뿐 «그 파일» 을 골라 갈 수 없었다).
    //   독 = 앱(한 앱에 한 칸), 이 줄 = **파일**과 여럿 뜬 앱의 하나하나. 뷰어(파일) 탭은 하나라도 늘 이 줄에 서고 독에는 [뷰어] 칸을
    //   세우지 않는다(dockKeys — 같은 것이 두 번 서지 않게, 그리고 곁칸이 좁을 때 독이 넘치지 않게). 켜진 앱과 무관하게 선다: 자료를
    //   보다가 PDF 셋 중 둘째로 한 번에 간다(자료 ↔ 파일 오가기).
    //  ★ 줄엔 **켜진 앱의 탭만** 선다(원준 2026-11-06 «특정 앱 누르면 특정 앱의 탭만 보이게 해야지 위계상 그게 맞을 듯 · 없으면 하나 새로 여는 거고»)
    //   — 독 = 앱, 줄 = 그 앱의 탭들. 뷰어(파일) 탭은 «자료» 앱 몫이라 자료를 누르면 [자료] 뒤에 열어 둔 파일들이 선다(appOf). 그 전엔 열린 탭 전부를
    //   세웠는데 자료부터 웹까지 섞여 «정신이 없다». 탭이 없는 앱을 누르면 독이 하나 연다(pane-dock dockClick 'open').
    const actK = pane.act ?? lay.act[zone];
    const actApp = actK ? appOf(actK) : blank;
    const inSub = (k: TabKey): boolean => tabBase(k) !== 'sessions' && !!actApp && appOf(k) === actApp;
    //  빈 화면이어도 아래 줄은 세운다 — 머리 높이가 출렁이지 않고, 여럿 띄우는 앱(웹)은 그 줄에 [＋ 새 탭] 이 선다.
    //  #7109 웹은 제 탭 줄(wts)이 이 줄을 대신한다. 탭이 하나도 없을 때의 [＋ 새 탭] 은 종전 줄에 선다.
    const sub = top && (list.some(inSub) || !!blank) && !(actApp === 'web' && !blank);
    pane.root.classList.toggle('dock-sub', sub);
    pane.root.classList.toggle('pn-blank-on', !!blank);
    for (const [k, w] of tabNodes(pane)) w.classList.toggle('pn-sub-off', top && !inSub(k));
    //  #6629 A4 — 파일 탭이 넘쳐 줄이 옆으로 밀려도 그 앱의 첫 탭(자료 · 지식 …)은 왼쪽에 붙어 남는다(원준 2026-12-20 «자료 탭이 사라진다»).
    //   종전엔 줄이 밀리면 «자료» 가 왼쪽 밖으로 나가(실측 -21 … -253px) 돌아갈 길이 독 줄의 [자료 목록] 뿐이었다.
    //   붙는 탭은 그 앱의 탭 가운데 **가장 최근에 본 것**(자료 · 자료 2 …) — 누르면 보던 폴더로 돌아간다(좁은 곁칸에선 [자료 목록] 단추 대신).
    const appTabs = tabNodes(pane).filter(([k]) => top && inSub(k) && !isFileTab(k) && !isKdocTab(k)).map(([k]) => k);
    const stickKey = recent.side.find((k) => appTabs.includes(k)) ?? appTabs[0] ?? null;
    for (const [k, w] of tabNodes(pane)) w.classList.toggle('pn-stick', k === stickKey);
    const newType = actApp ? newTabPart(actApp, !loose) : null;
    //  #6629 A1 — [자료 목록] 은 독 줄이 아니라 이 줄 오른쪽에 아이콘으로 선다. 독 줄에 두니 곁칸이 좁으면(340) 단추가 독 타일 위에
    //   겹쳐 지식 타일 반쪽 · 타임라인 타일을 가렸다(실측: 단추 1326–1390 · 타일 1338–1382).
    const listBack = zone === 'side' && top && !loose && act && isFileTab(act) ? el('button', { class: 'pn-web-btn ic pn-sub-back', type: 'button',
      'aria-label': '보던 자료 목록으로 돌아가기', title: '자료 목록으로. 파일은 닫지 않고 보던 폴더로 돌아갑니다', onclick: () => {
        const key = recent.side.find((k) => tabBase(k) === 'files' && zoneTabs('side').includes(k));
        if (key) bringUp('side', key); else showPart('files');
      } }, pnIcon('folderup', 'pn-i')) as HTMLElement : null;
    if (zone === 'side') subList.replaceChildren(...[
      listBack,
      sub && !blank && list.filter(inSub).length >= 2 ? moreBtn(zone, (k) => inSub(k) && !isDefaultApp(k)) : null,   // #6629 A7 닫을 수 없는 «기본 앱» 줄은 목록에 넣지 않는다
      sub && newType ? blankNewBtn(newType) : null,
    ].filter(Boolean) as HTMLElement[]);
    if (top) {
      sideHide = null;
      //  [열린 탭 ∨] 은 세우지 않는다 — 독 아래 탭 줄이 줄을 바꿔 하나하나를 다 보인다(같은 것을 두 번 말하지 않게 · 독 줄 폭도 아낀다).
      pane.tail.replaceChildren(...[
        sessionOnly ? null : addBtn(zone),
      ].filter(Boolean) as HTMLElement[]);
      pane.bar.hidden = false;
    } else {
      pane.tail.replaceChildren(...[
        pane.tabs.childElementCount > 1 ? moreBtn(zone) : null,
        //  폰의 줄에는 더하기가 하나다(#6920) — [＋ 새 탭] 과 [＋] 가 나란히 서서 무엇이 다른지 읽히지 않았다. 같은 앱을 하나 더 여는 일도 [＋] 의 목록에 있다.
        sessionOnly || zone === 'bottom' ? null : addBtn(zone),   // #4443 아래 칸에는 새로 열지 않는다(남은 옛 탭만 보인다)
        wideBtn,
        hideBtn,
      ].filter(Boolean) as HTMLElement[]);
      // 세션만 든 칸에는 탭도 손잡이도 없다 → 줄 자체를 감춘다(빈 띠가 남으면 그게 더 이상하다).
      pane.bar.hidden = pane.tabs.childElementCount === 0 && pane.tail.childElementCount === 0;
    }
    if (zone === 'side') syncWebTabs();
    //  마우스로 막 닫은 줄이면 얼려 둔 폭 그대로(다음 × 가 커서 밑에 남는다), 아니면 새로 잰다.
    if (pane.frozen) applyFreeze(pane); else fit(pane);
    //  #5869 안 07 — 독 아래 탭 줄의 밑줄은 폭을 다시 잰 뒤(켜진 탭은 × 자리만큼 넓다) 같은 앱의 탭 사이에서만 옮겨 간다
    //   (앱이 바뀌면 전에 켜져 있던 탭이 이 줄에 없어 바로 선다).
    if (zone === 'side' && sub) slideMark(pane.tabs, wrapsOf(pane), (w) => w.dataset.tab || '');
    // 켜진 탭이 띠 밖으로 밀려 있으면 끌어온다(셸 탭 줄과 같은 문법 — tabs.ts). 'nearest' 라 이미 보이면 안 움직인다.
    const onTab = pane.tabs.querySelector('.pn-tabwrap.on') as HTMLElement | null;
    if (onTab && (pane.tabs.scrollWidth > pane.tabs.clientWidth + 1 || pane.tabs.scrollHeight > pane.tabs.clientHeight + 1)) onTab.scrollIntoView({ inline: 'nearest', block: 'nearest' });   // 큰 탭 줄은 세 줄 넘으면 세로로 민다

    // 켜진 부품만 보이게(나머지는 살려 둔 채 숨긴다 — 탭을 오가도 대화·스크롤이 그대로다).
    if (act) ensurePart(pane, act);
    for (const [t, p] of pane.parts) p.root.hidden = t !== act;
    if (zone === 'side') dockViewerBar(pane, top && pane.root.classList.contains('dock-sub') && !!act && isFileTab(act) ? act : null);
    pane.bodyEl.classList.toggle('empty', !act);
    //  #5577 그 앱의 빈 화면 — 같은 앱이면 다시 세우지 않는다(주소칸에 치던 글 · 초점을 8초 틱 · 다시 그리기가 날리지 않게).
    let bp = pane.bodyEl.querySelector(':scope > .pn-blank') as HTMLElement | null;
    if (blank) {
      if (!bp || bp.dataset.app !== blank) { bp?.remove(); bp = blankPage(blank); pane.bodyEl.append(bp); }
      bp.hidden = false;
    } else if (bp) bp.remove();
    if (!act && !blank) {
      let ph = pane.bodyEl.querySelector('.pn-pane-empty') as HTMLElement | null;
      if (!ph) {
        ph = el('div', { class: 'pn-pane-empty' }, el('p', { class: 'pn-fine' })) as HTMLElement;
        pane.bodyEl.append(ph);
      }
      const hint = '이 칸이 비어 있습니다. 위의 [＋]로 추가할 것을 고르세요.';
      const p = ph.querySelector('p') as HTMLElement | null;
      if (p && p.dataset.say !== hint) { p.dataset.say = hint; sayInto(p, hint); }
      ph.hidden = false;
    } else {
      const ph = pane.bodyEl.querySelector('.pn-pane-empty') as HTMLElement | null;
      if (ph) ph.hidden = true;
    }
    if (zone === 'side') { dock?.sync(); if (top) requestAnimationFrame(revealDockOn); }   // #4443 — 떠 있는 탭·켜진 탭이 바뀌면 독의 점·켜짐도 맞춘다
  }

  /** 탭 **띠만** 다시 그린다 — 부품이 자기 이름을 바꿨을 때(뷰어가 다른 파일을 폈을 때) 쓴다.
   *  ⚠ paintPane 을 부르면 안 된다: 그러면 부품 몸이 다시 서면서 보던 자리·스크롤이 튄다(#762 덱 사고와 같은 뿌리). */
  function paintTabs(zone: Zone): void {
    const pane = panes.get(zone);
    if (!pane) return;
    const act = pane.act ?? lay.act[zone];
    for (const [key, wrapEl] of tabNodes(pane)) {
      const b = wrapEl.querySelector('.pn-tab') as HTMLElement | null;
      const span = b?.querySelector('.pn-tab-t') as HTMLElement | null;
      const nm = tabName(key);
      //  가운데 말줄임 중이면 온전한 이름은 data-full 에 있다(fitTitles) — 그것과 비교하고, 바뀌었으면 말줄임을 걷는다(fit 이 다시 잰다).
      if (span && (span.dataset.full ?? span.textContent) !== nm) { span.textContent = nm; delete span.dataset.full; }
      if (b) { b.setAttribute('aria-label', nm); b.title = tabTip(key); }
      //  뷰어는 파일 이름이 서야 종류(그림·문서…)를 안다 — 이름이 바뀌면 아이콘도 갈아 낀다.
      //  웹 칸은 사이트가 바뀌면 파비콘도 갈아 낀다.
      const lead = b?.querySelector('.pn-tab-lead') as HTMLElement | null;
      const lk = leadKey(key);
      if (lead && lead.dataset.ic !== lk) { lead.dataset.ic = lk; lead.replaceChildren(leadArt(key, 14, lead)); }
      //  얼굴이 바뀌면 색도 같이 바뀐다(붙은 앱이 바뀌었다) — 단추와 감싼 칸 둘 다(끌 때 뜨는 조각은 단추만 복제한다).
      const ac = `--ac: var(--gi-c-${tabColor(key)})`;
      if (b && b.getAttribute('style') !== ac) { b.setAttribute('style', ac); wrapEl.style.setProperty('--ac', `var(--gi-c-${tabColor(key)})`); }
      wrapEl.classList.toggle('on', key === act);
    }
    if (zone === 'side') syncWebTabs();
    fit(pane);
    if (zone === 'side' && pane.root.classList.contains('dock-sub')) slideMark(pane.tabs, wrapsOf(pane), (w) => w.dataset.tab || '');   // #5869 안 07
  }

  /** #5319 우측 사이드바 접기 · 펴기 — 문패 단추 · ⌘⌥B. 칸 머리의 접기(sideHide)와 같은 일을 양방향으로 한다. */
  function toggleSideZone(): void {
    if (narrow() || dead) return;
    lay.sideOn = !lay.sideOn; saveLayout(); saveView({ sideOn: lay.sideOn }); paintAll();
  }

  function paintAll(): void {
    const n = narrow();
    body.classList.toggle('no-side', !lay.sideOn);
    const bShow = bottomVisible();             // #4443 — 열려 있고 탭이 있을 때만(빈 칸은 안 세운다)
    colMain.classList.toggle('no-bottom', !bShow);
    //  좁은 폭: 곁칸은 서랍이라 **접힘(sideOn)과 무관하게** 서 있고(보이기는 CSS m-aside 가 정한다), 아래 칸은 접혀 들어갔다.
    sidePane.root.hidden = n ? false : !lay.sideOn;
    splitX.hidden = !lay.sideOn;
    //  #5319 — 접힌 곁칸을 펴는 길은 문패 맨 오른쪽 단추(paintDoor sideTg)다. 떠 있는 손잡이는 문패가 없을 때만(지금은 늘 있다) — 자리만 남긴다.
    sideReopen.hidden = true;
    bottomPane.root.hidden = !bShow;
    splitY.hidden = !bShow;
    paintPane('main'); paintPane('side'); paintPane('bottom');
    swap?.sync();
    card?.sync();
    paintSideLabels();
    paintDoor();
  }

  // (#3778 — 여기 있던 얼굴 줄·공유 단추 두 함수는 session-chat.ts 의 sc-head 로 옮겼다. 문패는 프로젝트만 말한다.)
  //  ⚠ 옛 이름을 여기 적지 않는다: 이 레포 웹 빌드는 주석을 안 지워서, 그 이름으로 «걷혔나» 를 재는 검사가 오탐한다(#835).

  // ── 문패 ──
  //  ⭐ 한 줄이다(원준 2026-08-26: "너무 높이 많이 차지해"). 종전엔 눈썹줄(#id · 상태 · 세션 n · 할 일 x/y · 지식 n)이
  //   제목 **위에** 한 줄을 더 먹었는데, 그 네 숫자는 이미 화면이 말하고 있다 — 세션 수·지금 도는 수는 왼쪽 트리와
  //   세션 칸이, 할 일·지식은 각자의 칸이. 문패에서 두 번 세는 대신 자리를 돌려준다. 남는 건 **좌표(#id)와 상태**뿐이고
  //   그 둘은 제목과 같은 줄에 선다.
  function paintDoor(): void {
    //  ⚠ 이름을 고치는 중이면 문패를 다시 그리지 않는다(#3870) — 8초 라이브 틱·paintAll 이 문패를 통째로 갈아 끼우면
    //   입력칸이 뜯겨 나가고(연 지 몇 초 만에 옛 이름으로 돌아왔다), 크롬이 뜯긴 칸에 쏘는 blur 가 치던 글자를 저장까지 했다.
    //   건너뛴 판은 편집이 끝날 때 cancel·save 가 바로 다시 그려 갚는다.
    if (titleEdit.skip()) return;
    titleEdit.paid();
    const p = pj();
    const st = p.status_category === 'done' ? { t: '끝남', c: 'done' } : p.status_category === 'unstarted' ? { t: '시작 전', c: 'todo' } : { t: '진행 중', c: 'run' };
    //  ⚠ #5319 — [세션 복제] · [세션 옮기기] 는 문패에서 내려가 **세션 머리줄**(session-chat.ts forkBtn · moveBtn)에 선다
    //   (원준 2026-11-04 v2 확정안: 문패는 프로젝트를 말하고, 세션에 하는 일은 세션 머리줄이 쥔다). 술어 · 실행은 그대로(셸 main.ts mountSession).
    const sid = curSession();
    // 세션을 보는 중인지 표시한다. 폰은 이 표식으로 문패를 접고(50-mobile.css), #5319 부터 데스크톱은 문패를 한 줄 작은 글씨로
    //  낮춘다 — 이 화면의 제목은 세션 이름이고(머리줄이 크게 쓴다), 문패는 «어느 프로젝트 안인가» 만 말한다(42-v2-panes.css .pn-door.in-sess).
    door.classList.toggle('in-sess', !!sid);
    //  #5319 우측 사이드바 접기 · 펴기 — 문패 맨 오른쪽(원준 2026-11-04 «사이드바 다 접거나 펴는거 언제든 쉽게»). 좁은 폭은 서랍이라 없다.
    const left = isLeft();
    const sideTg = narrow() ? null : el('button', {
      class: 'pn-door-side' + (lay.sideOn ? ' on' : ''), type: 'button', 'aria-pressed': String(lay.sideOn),
      title: (lay.sideOn ? sideLabels(left).hideTitle : sideLabels(left).reopenTitle) + ' (⌘⌥B)',
      'aria-label': lay.sideOn ? sideLabels(left).hideAria : sideLabels(left).reopenAria,
      onclick: () => toggleSideZone(),
    }, pnIcon(left ? 'panel' : 'panelR', 'pn-i'));
    door.replaceChildren(
      el('div', { class: 'pn-door-l' },
        // ⭐ 순서는 **이름 › 번호 › 상태**(원준 2026-09-03: "프로젝트 이름이 제일 왼쪽으로 가야 밸런스가 맞는다").
        //  종전엔 눈썹(#id · 상태)이 앞에 서서, 왼쪽 끝에 오는 것이 제목이 아니라 좌표였다 — 화면의 주인공은
        //  이름인데 12.5px 회색 글자가 25px 굵은 글자보다 먼저 읽혔다. 이름을 왼쪽 끝으로 되돌리고
        //  좌표·상태는 그 뒤 꼬리표로 붙인다(같은 줄인 것은 그대로 — 문패는 한 줄이라는 결정은 유효하다).
        titleNode(String(p.name || '프로젝트 #' + id)),
        el('div', { class: 'pn-eyebrow' },
          loose ? el('span', { text: looseCopy().detail }) : el('span', { class: 'mono', text: '#' + p.id }),
          loose ? null : el('span', { class: 'sep', text: '·' }),
          loose ? null : el('span', { class: 'pn-state ' + st.c, text: st.t }),
          //  #5598 «누가 보나» — 좌표 · 상태 다음 꼬리표. 일하는 화면에서 «이 프로젝트는 나만 본다» 가 늘 보여야
          //   적어 둔 것이 부지불식간에 공유된다는 불안이 없다. 누르면 프로젝트 [공유] 창(초대 · 공개 범위).
          loose ? null : doorAccess(p))),
      el('div', { class: 'pn-door-r' },
        // ⭐ #3778 — 얼굴 줄과 [공유] 는 여기 없다. **세션의 머리줄**(session-chat.ts sc-head)로 내려갔다.
        //  이 줄의 왼쪽은 프로젝트 이름인데 그 둘만 세션에 작용해서, 한 줄이 «프로젝트 → 세션 → 프로젝트» 로
        //  주체를 번갈아 말했다 — 사람이 「공유」를 프로젝트 공유로 읽었다(원준 2026-09-09). 세션은 이미 자기
        //  머리줄을 갖고 있다(이름·하네스·⋯ 가 다 거기 있다) — 새 자리를 만든 게 아니라 제 집으로 보낸 것이다.
        //  이제 이 줄은 프로젝트만 말한다.
        // ── 문패의 두 버튼 (원준 2026-08-20 "거의 안 보인다") ─────────────────────────
        //  자리는 그대로 둔다 — 대상(프로젝트)의 오른쪽 위는 그 대상에 대한 동작이 사는 관습적인 자리이고,
        //  옮기면 시선이 제목에서 멀어질 뿐이다. 문제는 위치가 아니라 **무게**였다: 둘 다 ghost(배경·테두리 없음)라
        //  흰 문패 위에서 회색 글자로 흩어졌고, 나란히 있으니 무엇이 주된 동작인지도 말하지 않았다.
        //  그래서 **크기·글자크기는 그대로 두고 채움만** 바꾼다 — 이 칸에서 사람이 제일 자주 하는 일(세션 열기)은
        //  칠한 버튼, 가끔 보는 것(상세)은 테두리 버튼. 위계가 색으로 먼저 읽힌다.
        //  #5319 순서 = [프로젝트 상세] · ⇄ · [새 세션] · 접기(원준 2026-11-04 v2 확정안) — 칠한 단추(가장 자주 하는 일)가 접기 바로 앞, 맨 끝에 선다.
        // 이름은 '정보'가 아니라 **프로젝트 상세** — 개요 부품을 없앤 뒤로 본문·할 일·상태를 보는 유일한 입구다.
        //  '정보'만 있으면 무엇에 대한 정보인지 안 말해 준다(원준 2026-08-20).
        loose ? null : el('button', { class: 'btn btn-ghost btn-sm pn-door-btn', type: 'button', title: '본문·할 일·상태·이름을 보고 고칩니다', onclick: () => openSettings() }, pnIcon('info', 'pn-i sm'), el('span', { text: '프로젝트 상세' })),
        swap ? swap.button() : null,
        el('button', { class: 'btn btn-primary btn-sm pn-door-btn', type: 'button', title: '이 프로젝트에서 새 세션을 엽니다', onclick: () => newSession() }, pnIcon('sessNew', 'pn-i sm'), el('span', { text: '새 세션' })),   // #4233 — 새 세션 = 말풍선과 더하기
        sideTg));
  }

  // ── 문패의 «누가 보나» 꼬리표(#5598) ────────────────────────────────────────
  //  판이 든 사본(detail.project)에는 팀원과 초대제 표시가 있다 — 그것으로 그리고, [공유] 창이 바꾸면 그 사본을 고쳐 다시 그린다.
  //  사본이 없으면(상세를 못 읽은 판) 그리지 않는다 — 모르는 것을 «나만» 이라고 말하지 않는다.
  function doorAccess(p: any): HTMLElement | null {
    if (!detail || !detail.project) return null;
    setAccessConfig(detail.access);
    const tag = projAccessTag(detail.project);
    if (!tag) return null;
    //  설명은 꼬리표가 든다(올렸을 때 명부로 새로 적는다 — access-ui freshTip). 단추에는 이름표만 단다.
    const btn = el('button', { class: 'pn-door-acc', type: 'button', 'aria-label': (tag.getAttribute('aria-label') || '공개 범위') + '. 프로젝트 공유 창 열기', 'aria-haspopup': 'dialog' }, tag) as HTMLButtonElement;
    btn.onclick = () => openProjectSharePopover(btn, detail.project, () => { paintDoor(); opts.onProjectChanged?.(); });
    void p;
    return btn;
  }

  // ── 문패 제목 = **프로젝트 전체 화면으로 가는 문**(원준 2026-08-26) ─────────────────
  //  종전엔 눌러서 이름을 고치는 자리였다. 그런데 문패에서 제목을 누르는 사람이 기대하는 건 '그 프로젝트로
  //  가기'지 '이름 고치기'가 아니다 — 제목은 어디에서나 그 대상으로 가는 링크라는 것이 웹의 기본 문법이고,
  //  거기에 편집을 걸어 두면 **가려던 사람이 편집을 연다**(되돌리려면 Esc 를 눌러야 한다는 것도 알아야 한다).
  //  이름 편집은 사라지지 않는다 — 사이드바 줄 더블클릭(side.ts beginRenameProject)이 그대로 그 길이다.
  //  ⚠ 주소를 고를 때 함정이 둘이다:
  //   · `#/p/<id>` 로 보내면 안 된다 — 라우터가 그걸 '거쳐 가는 문'으로 보고 맨 위 세션으로 갈아 끼운다(main.ts onHash).
  //     즉 지금 보고 있는 화면으로 되돌아와 **아무 일도 안 일어난 것처럼** 보인다.
  //   맞는 주소는 **`#/projects2/p/<id>`** — 그 프로젝트의 상세 화면(본문·할 일·보드)이다.
  //  아이콘은 이 굵은 글자가 **프로젝트 이름**임을 말한다(세션 이름과 한 화면에 있어 둘이 헷갈렸다).
  //  '프로젝트 없는 세션'(loose)은 갈 곳이 없으므로 평범한 제목으로 둔다.
  //  ── 이름 고치기는 **연필**로 (원준 2026-09-03) ────────────────────────────────
  //   위 결정(제목 클릭 = 이동)은 그대로 두되, 종전엔 이 화면에서 이름을 고칠 길이 **아예 없었다** — 사람은
  //   「사이드바 줄 더블클릭」을 미리 알고 있어야 했다. 세션 이름 옆엔 연필이 있는데 프로젝트 이름 옆엔 없으니
  //   같은 화면 안에서 규칙이 둘이었다. 그래서 연필을 붙인다: **그림도 손짓도 세션 이름과 같다**
  //   (session-chat.ts penBtn/startRename — 같은 path, Enter=저장 · Esc=취소 · 다른 데 누르면 저장).
  function startRenameProject(host: HTMLElement, cur: string): void {
    const input = el('input', { class: 'pn-title-in', type: 'text', maxlength: '200', value: cur,
      'aria-label': '프로젝트 이름', spellcheck: 'false' }) as HTMLInputElement;
    let closed = false;
    //  취소는 **제목 자리만** 되돌린다 — 문패를 통째로 다시 그리면, 문패의 단추([세션]·[프로젝트 상세]·[세션 옮기기])를
    //   눌러 편집을 끝낸 경우 그 단추가 누름과 뗌 사이에 새 노드로 바뀌어 클릭이 사라진다(blur 는 누름에서 난다).
    //   편집 중 건너뛴 문패 그리기가 있으면 손을 뗀 뒤 한 번 갚는다(lib/edit-hold).
    const cancel = (): void => {
      if (closed) return;
      closed = true;
      titleEdit.end(input, paintDoor);
      host.replaceWith(titleNode(String(pj().name || '프로젝트 #' + id)));
    };
    const save = async (): Promise<void> => {
      if (closed) return;
      const to = input.value.replace(/\s+/g, ' ').trim();
      if (!to || to === cur) { cancel(); return; }
      //  저장을 기다리는 동안엔 칸을 놓아 둔다 — 응답이 안 와도 문패가 굳지 않게(틱이 옛 모양으로라도 다시 그린다).
      closed = true; input.disabled = true; titleEdit.end(input);
      try {
        await opts.onRenameProject!(id, to);
        if (detail && detail.project) detail.project.name = to;   // 이 판이 든 사본도 곧바로 새 이름으로
        toast('프로젝트 이름을 바꿨습니다.');
      } catch (e: any) { toast('이름을 바꾸지 못했습니다. ' + ((e as Error)?.message || e), true); }
      paintDoor();
    };
    input.onkeydown = (e: KeyboardEvent) => {
      if (e.isComposing) return;             // 한글 조합 중의 Enter 는 확정이지 저장이 아니다
      if (e.key === 'Enter') { e.preventDefault(); void save(); }
      else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
    };
    input.onblur = () => { void save(); };   // 다른 데를 누르면 그대로 저장(취소는 Esc)
    host.replaceChildren(input);
    titleEdit.begin(input);
    input.focus(); input.select();
  }
  function titleNode(name: string): HTMLElement {
    if (loose) return el('h1', { class: 'pn-title', text: name });
    const h = el('h1', { class: 'pn-title' },
      el('a', { class: 'pn-title-btn', href: '#/projects2/p/' + id, title: name + '. 프로젝트 전체 화면으로 이동' },
        pnIcon('proj', 'pn-title-ic'),
        el('span', { class: 'pn-title-t', text: name })));
    if (opts.onRenameProject) h.append(el('button', {
      class: 'pn-title-penbtn', type: 'button', 'aria-label': '프로젝트 이름 바꾸기',
      title: '프로젝트 이름 바꾸기. 제목을 누르면 그 프로젝트로 이동합니다',
      onclick: () => startRenameProject(h, name),
    }, sv('svg', { viewBox: '0 0 24 24', class: 'pn-title-pen', 'aria-hidden': 'true' },
      sv('path', { d: 'M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17z' }))));
    return h;
  }

  function resetLayout(): void {
    for (const pane of panes.values()) {
      for (const p of pane.parts.values()) { p.destroy?.(); p.root.remove(); }
      pane.parts.clear();
    }
    //  #5577 걷히는 지식 문서 탭의 기억도 지운다(닫은 탭 더미에 안 쌓으니 recordClosed 가 지우지 않는다 — 격리 리뷰).
    for (const z of ['main', 'side', 'bottom'] as Zone[]) for (const k of lay[z]) if (isKdocTab(k)) rememberKdoc(id, k, '');
    lay = DEF_LAYOUT();
    sideActNarrow = null;
    blankApp = null;
    ensureDefaultApps();                          // 사람이 더한 기본 앱도 늘 열려 있다(#5319)
    saveLayout(); paintAll();
    toast('기본 배치로 되돌렸습니다.');
  }

  function openSettings(): void {
    if (loose) return;
    openProjSettings({ id, detail, onChanged: () => { void refreshDetail(); opts.onProjectChanged?.(); } });
  }

  async function refreshDetail(): Promise<void> {
    if (loose) { paintDoor(); return; }
    try {
      const d = await api('/api/ui/v6/projects/' + id);
      if (dead || !d) return;
      detail = d;
      paintDoor();
      for (const pane of panes.values()) for (const [t, p] of pane.parts) { if (!p.root.hidden && t !== 'sessions') p.tick?.(); }
    } catch (_) { /* 다음 틱에 다시 시도한다 */ }
  }

  // ── 붙은 앱 탭(#4225) — 지금 보는 세션에 앱이 붙어 있으면 곁칸에 세우고, 없으면 걷는다 ──────────────
  //  «새로 붙음»(목록에 없던 앱이 생겼다 — 사람이 [앱]에서 붙였거나 AI 가 붙였다)이면 곁칸을 펴고(폰은 서랍) 그 탭을 켠다.
  //  세션을 갈아 끼워 원래 붙어 있던 앱이 보이는 것은 새로 붙은 게 아니다 — 탭만 세우고, 이 세션에서 마지막에 그 탭을
  //  보고 있었으면 그때만 켠다(sessionAct 규칙과 같다). 목록은 탭 부품과 한 벌을 나눠 본다(watchSessionApps).
  // ── #5577 뷰어 탭은 그 세션 것만(원준 2026-12-08 «뷰어가 12개씩 열려 있고 … 원하는 탭에 가려면 하나씩 다 삭제») ──────────
  //  배치는 프로젝트마다 한 벌인데 뷰어가 펴 둔 파일은 세션마다라, 다른 세션 · 물려받은 배치의 뷰어가 빈 탭으로 섰다(lib/pane-tabs ⑦).
  //  보는 세션이 바뀔 때마다(그리고 첫 그림 전에 한 번) 그 세션이 펴 둔 파일이 있는 뷰어만 남기고, 그 세션이 열어 두었던 뷰어를 되살린다.
  //  걷는 것은 «닫기» 가 아니다 — 닫은 탭 더미에 안 쌓고, 기억(그 세션의 것)도 안 지운다.
  function syncSessViewers(): void {
    if (dead) return;
    const mem = curSession() || 'p' + id;
    if (mem === viewerMem) return;
    viewerMem = mem;
    //  «같은 파일 = 같은 탭» 짝(liveViewers)은 한 세션 안에서만 뜻이 있다 — 세션이 바뀌면 그 탭은 걷히거나(새 세션이 펴 둔 것이 없다)
    //   새 세션이 기억한 **다른 파일**을 편다. 남겨 두면 옛 세션의 링크를 눌렀을 때 새 세션의 뷰어를 갈아입힌다(격리 리뷰).
    liveViewers.clear();
    const r = viewerTabsFor(lay, { isViewer: isFileTab, want: viewerTabsOf(mem), has: (k) => !!rememberedViewerPath(mem, k), kin: [isFileTab, (k) => tabBase(k) === 'files'] });
    if (!r.removed.length && !r.added.length) {
      //  #6256 적어 둔 목록과 **구성**이 같으면 다시 적지 않는다 — 기기마다 뷰어 탭 순서가 다르면, 받은 목록을 제 순서로 고쳐 적고 그걸 다시 보내
      //   두 기기가 끝없이 주고받는다(pane-sync 머리말). 적어 둔 목록이 없는 세션(새 세션 · 이 판 이전)과 구성이 다를 때만 지금 것을 적는다.
      if (!loose) {
        const cur = viewerTabs().map((t) => t.key);
        const had = viewerTabsOf(mem);
        if (!had || had.length !== cur.length || cur.some((k) => !had.includes(k))) noteViewerTabs(mem, cur);
      }
      return;
    }
    lay = r.lay;
    for (const k of r.removed) {
      for (const pane of panes.values()) dropPartFrom(pane, k);
      tabTitles.delete(k); tabFaces.delete(k); tabFavs.delete(k);
      for (const z of ['main', 'side', 'bottom'] as Zone[]) recent[z] = recent[z].filter((x) => x !== k);
      if (sideActNarrow === k) sideActNarrow = lay.act.side;
    }
    //  돌아온 뷰어가 이 세션이 마지막으로 보던 탭이면 켠다(applySessionAct 는 칸에 있는 탭만 되살린다 — 돌아오기 전엔 없었다).
    if (r.added.length) { const mine = readActs()[actKey()]; for (const z of ['main', 'side', 'bottom'] as Zone[]) { const t = mine?.[z]; if (t && r.added.includes(t) && lay[z].includes(t)) lay.act[z] = t; } }
    saveLayout();
  }
  // ── #6256 다른 기기 · 창에서 받은 곁칸 상태를 얹는다(pane-sync) ─────────────────────────────
  //  pane-sync 가 서버 값을 이 기기 저장소에 이미 적었다 — 여기서는 그걸 다시 읽어 지금 화면에 맞춘다.
  //   · 배치: 탭 목록만 받는다. 접힘 · 켜진 탭은 이 기기 것(켜진 탭은 아래 applySessionAct 가 이 세션 것으로), 세션에서 나오는 탭(붙은 앱 · 요청)은 그 자리에.
  //   · 뷰어 탭: 이 세션의 목록(viewers)으로 다시 맞춘다(syncSessViewers). · 사라진 탭의 부품은 걷는다(paintAll 은 만들기만 한다).
  //   · 이미 떠 있는 탭의 **내용**은 사람이 이 창에 돌아왔을 때만(ev.content) 부품에 알린다 — 떠 있는 페이지를 몰래 옮기지 않는다.
  //  ⚠ 여기서 saveLayout 을 부르지 않는다 — 받은 것을 다시 보내지 않게(맞춘 결과가 서버와 같으면 보낼 것도 없지만, 불필요한 쓰기 자체를 안 만든다).
  function adoptSynced(ev: PaneSyncEvent): void {
    if (dead || EMBEDDED) return;
    const c = ev.changed;
    let layoutTouched = false;
    if (c.apps) {
      const next = readDefaultApps();
      if (next.join('\n') !== defaultApps.join('\n')) { defaultApps = next; layoutTouched = true; }
    }
    //  배치는 **이 프로젝트의 것**이 바뀌었을 때만 다시 읽는다 — 다른 프로젝트의 배치가 바뀐 것으로 지금 화면을 흔들지 않는다.
    if (!loose && c.layout?.has('p:' + id)) {
      const next = loadLayout(id);
      next.sideOn = lay.sideOn; next.bottomOn = lay.bottomOn;
      next.act = { ...lay.act };
      for (const z of ['main', 'side', 'bottom'] as Zone[]) for (const k of lay[z]) if (DERIVED_TABS.has(tabBase(k)) && !next[z].includes(k)) next[z].push(k);
      lay = next;
      layoutTouched = true;
    }
    const mem = curSession() || 'p' + id;
    const viewersHere = !!c.viewers?.has(mem) || [...(c.viewer ?? [])].some((k) => k === mem || k.startsWith(mem + '#'));
    const kdocHere = [...(c.kdoc ?? [])].some((k) => k.startsWith(id + ':'));
    const actHere = !!c.act?.has(actKey());
    //  이 화면과 무관한 변화(다른 세션의 웹 주소 · 다른 프로젝트의 문서)만 왔으면 그리지 않는다 — 내용은 부품이 제 열쇠로 다시 읽는다(아래 content).
    if (!layoutTouched && !viewersHere && !kdocHere && !actHere) {
      if ([...(c.web ?? [])].some((k) => sessionOfKey(k) === mem)) {
        for (const pane of panes.values()) if (restoreWebLabels(pane, zoneTabs(pane.zone))) paintTabs(pane.zone);
      }
      if (ev.content) for (const fn of [...contentSubs]) { try { fn(); } catch (_) { /* 한 칸이 넘어져도 나머지는 간다 */ } }
      return;
    }
    if (!loose && (layoutTouched || kdocHere)) dropUnknownKdocs();
    if (layoutTouched) ensureDefaultApps();
    if (layoutTouched || viewersHere) { viewerMem = null; syncSessViewers(); }
    if (layoutTouched || actHere) applySessionAct();
    for (const pane of panes.values()) {
      for (const k of [...pane.parts.keys()]) {
        if (tabBase(k) === 'sessions') continue;
        const z = zoneOf(k);
        const home: Zone | null = !z ? null : narrow() && z === 'bottom' ? 'side' : z;
        if (home === pane.zone) continue;
        dropPartFrom(pane, k);
        if (!z) {
          tabTitles.delete(k); tabFaces.delete(k); tabFavs.delete(k);
          for (const zz of ['main', 'side', 'bottom'] as Zone[]) recent[zz] = recent[zz].filter((x) => x !== k);
          if (sideActNarrow === k) sideActNarrow = null;
          forgetLiveViewer(k);
        }
      }
    }
    if (ev.content) for (const fn of [...contentSubs]) { try { fn(); } catch (_) { /* 한 칸이 넘어져도 나머지는 간다 */ } }
    paintAll();
  }
  const offSync = onPaneSync(adoptSynced);
  function forgetLiveViewer(key: TabKey): void { for (const [k, v] of liveViewers) if (v === key) liveViewers.delete(k); }
  function syncSessApps(): void {
    if (dead) return;
    const sid = curSession();
    if (sid === sessAppSid && sessAppOff) return;
    sessAppOff?.(); sessAppOff = null; sessAppSid = sid;
    //  세션이 바뀌면 옛 세션의 탭부터 걷는다 — 새 세션에 붙은 앱이 이미 받아 둔 판에 있으면 아래 구독이 **같은 틱에** 다시 세운다.
    //   안 걷으면 새 목록이 올 때까지 옛 앱 탭이 남아 있고, 그 몸은 이미 «붙은 앱이 없어요» 를 그려 서로 다른 말을 한다.
    { const z = zoneOf(SESSAPP_TAB); if (z) dropTab(z, SESSAPP_TAB); }
    if (!sid) return;
    sessAppOff = watchSessionApps(sid, (apps, added) => {
      if (dead || sid !== sessAppSid) return;
      const had = zoneOf(SESSAPP_TAB);
      if (!apps.length) { if (had) dropTab(had, SESSAPP_TAB); return; }
      if (!had) lay.side.push(SESSAPP_TAB);
      const z = zoneOf(SESSAPP_TAB)!;
      //  탭 이름 — 부품은 켜질 때 서므로, 한 번도 안 켠 탭은 기본 이름(«붙은 앱»)으로 남는다. 목록으로 셸이 먼저 건다.
      tabTitles.set(SESSAPP_TAB, sessAppTabTitle(apps));
      //  얼굴도 같은 때에 — 하나면 그 앱의 아이콘, 여럿이면 기본 그림(부품이 서면 보이는 앱의 것으로 다시 건다).
      { const f = sessAppTabFace(apps); if (f) tabFaces.set(SESSAPP_TAB, f); else tabFaces.delete(SESSAPP_TAB); }
      if (added.length) { bringUp(z, SESSAPP_TAB); return; }
      if (!had) {
        const mine = readActs()[actKey()];
        if (mine && mine[z] === SESSAPP_TAB) lay.act[z] = SESSAPP_TAB;
        paintAll();
      } else paintTabs(z);
    });
  }
  // ── 요청 탭(#5713) — 지금 보는 세션의 AI 가 나에게 걸어 둔 요청이 있으면 곁칸에 세우고, 다 끝나면 걷는다 ──────────────
  //  붙은 앱 탭과 같은 결이되 **켜는 때가 다르다**: 요청은 AI 가 사람을 기다리며 멈춰 있는 것이라, 새로 걸렸을 때(added)뿐 아니라
  //   이 세션을 막 열었는데 열린 요청이 있을 때(탭이 처음 선다)도 곁칸을 펴고 그 탭을 켠다 — 안 켜면 사람은 AI 가 왜 멈췄는지 모른다.
  //   이미 서 있는 탭은 목록이 바뀌어도(하나를 답해 줄었다) 사람이 보던 탭을 뺏지 않는다.
  function syncSessAsks(): void {
    if (dead) return;
    const sid = curSession();
    if (sid === sessAskSid && sessAskOff) return;
    sessAskOff?.(); sessAskOff = null; sessAskSid = sid; sessAskIds = new Set();
    //  세션이 바뀌면 옛 세션의 탭부터 걷는다 — 새 세션에 열린 요청이 있으면 아래 구독이 다시 세운다.
    { const z = zoneOf(SESSASK_TAB); if (z) dropTab(z, SESSASK_TAB); }
    if (!sid) return;
    sessAskOff = watchAsks(sid, (asks, added) => {
      if (dead || sid !== sessAskSid) return;
      sessAskIds = new Set(asks.map((a) => a.id));
      const had = zoneOf(SESSASK_TAB);
      if (!asks.length) { if (had) dropTab(had, SESSASK_TAB); return; }
      if (!had) lay.side.unshift(SESSASK_TAB);   // 맨 앞 — 사람을 기다리는 것이 곁칸의 첫 탭이다
      const z = zoneOf(SESSASK_TAB)!;
      tabTitles.set(SESSASK_TAB, sessAskTabTitle(asks.length));
      //  주소(#/ask/<id>)에서 그 요청을 짚으러 왔으면 탭이 이미 서 있어도 켠다.
      const wanted = pendingAskFocus();
      if (added.length || !had || (wanted && asks.some((a) => a.id === wanted))) { bringUp(z, SESSASK_TAB); return; }
      paintTabs(z);
    });
  }

  //  주소(#/ask/<id>)에서 짚으러 왔다 — 그 요청이 이 세션 것이고 탭이 이미 서 있으면 켠다. 목록이 그대로면 위 구독은 다시 불리지 않으므로
  //   (바뀐 만큼만 알린다) 신호를 따로 듣는다. 다른 세션 탭의 셸은 제 목록에 그 id 가 없어 움직이지 않는다.
  const onAskFocus = (ev: Event): void => {
    if (dead) return;
    const id = String((ev as CustomEvent).detail?.id || '');
    if (!id || !sessAskIds.has(id)) return;
    const z = zoneOf(SESSASK_TAB);
    if (z) bringUp(z, SESSASK_TAB);
  };
  window.addEventListener(ASK_FOCUS_EVT, onAskFocus);

  //  곁칸 [앱]에서 이미 붙은 앱을 다시 눌렀다. 그 탭을 켠다(없으면 곧 올 목록이 «새로 붙음»으로 켠다). 세션 머리줄 [붙은 앱](#4443)도 이 함수를 부른다.
  function openSessAppTab(): void {
    const z = zoneOf(SESSAPP_TAB);
    if (!z) return;
    bringUp(z, SESSAPP_TAB);
  }
  const onShowSessApp = (): void => openSessAppTab();
  wrap.addEventListener(SHOW_SESSAPP_EVT, onShowSessApp);

  // ── 라이브 틱 — 보이는 부품만 제자리 갱신(서명이 같으면 DOM 을 안 건드린다) ──
  const timer = window.setInterval(() => {
    if (dead) return;
    // 안 보이는 셸 탭에서는 돌지 않는다 — 탭은 갈아 껴도 살아 있으므로(대화 보존), 열어 둔 탭 수만큼
    //  8초마다 문패를 다시 그리고 부품을 갱신하는 값이 그대로 붙는다. 지금 아무도 안 보는 화면이다.
    //  (다시 보이면 다음 틱에 따라잡는다 — 본디 8초 간격이라 사람이 느낄 차이가 아니다.)
    if (!wrap.isConnected || wrap.getClientRects().length === 0) return;
    for (const pane of panes.values()) {
      const act = lay.act[pane.zone];
      if (!act) continue;
      const p = pane.parts.get(act);
      if (p && !p.root.hidden) p.tick?.();
    }
    paintDoor();
  }, 8000);

  // ── 곁칸 독(#4443, 원준 2026-09-30 → 10-01) — 곁칸에 띄울 앱의 문. 기본은 세션과 곁칸 사이 이음매(분할선 위), 끌면 곁칸 아래.
  //   규칙은 lib/pane-dock, 그리기는 v2/pane-dock ──────────
  //  여기(모든 선언이 끝난 뒤 · 첫 그림 직전)에 세운다 — 독은 세우자마자 한 번 그리며 tabName(tabTitles) 까지 읽는다.
  //  독이 아는 «떠 있는 것» = 곁칸 + 아래 칸의 탭(좁은 폭이면 서랍의 줄). 하나만 사는 앱이 아래 칸에 있으면 곁칸에 둘째를 세우지 않고 그리로 간다.
  //  옛 [앱] 부품(설치 앱 목록)은 독에 세우지 않는다 — 독의 [더보기]가 같은 일을 한다(둘을 나란히 두면 같은 격자 아이콘 둘이 선다, 실측).
  //  #5319 넓은 화면의 곁칸 뷰어(파일) 탭은 독 아래 탭 줄이 하나하나 맡는다(paintPane inSub) — 독엔 [뷰어] 칸을 세우지 않는다.
  const dockKeys = (): TabKey[] => (narrow() ? zoneTabs('side') : [...lay.side, ...lay.bottom])
    .filter((k) => tabBase(k) !== 'sessions' && tabBase(k) !== 'apps' && !(!narrow() && (isFileTab(k) || isKdocTab(k)) && lay.side.includes(k)));   // #5577 지식 문서 탭도 독 아래 줄 몫
  const dockApps = (): DockApp[] => PART_DEFS.filter((d) => d.type !== 'sessions').map((d) => ({
    type: d.type, name: d.name, glyph: d.icon, hint: d.hint, multi: !!d.multi,
    //  프로젝트 없는 세션 화면엔 공유 폴더·지식·할 일이 없다([+] 목록과 같은 규칙).
    pickable: d.pickable !== false && !(loose && (d.type === 'files' || d.type === 'knowledge' || d.type === 'tasks')),
  }));
  dock = mountDock({
    pane: sidePane.root,
    apps: dockApps,
    tabs: () => dockKeys().map((k) => ({ key: k, type: tabBase(k) })),
    act: () => panes.get('side')?.act ?? null,
    //  #5319 파일 탭이 켜져 있으면 독의 [자료] 가 켜진다 · #5577 그 앱의 빈 화면이면 그 앱이 켜진 채다(다른 앱으로 넘어가지 않는다).
    actApp: () => { const a = panes.get('side')?.act ?? null; return a ? appOf(a) : blankApp; },
    recent: () => [...recent.side, ...recent.bottom],
    title: (k) => tabName(k),
    face: (k) => tabFaces.get(k) ?? null,
    //  독은 곁칸의 문 — 닫힌 아래 칸(터미널 밑)에 있던 탭이면 아래 칸을 펼치지 않고 곁칸으로 옮겨 켠다(원준 10-01:
    //   «타임라인 쟨 왜 터미널 밑에서 갑자기 앱이 튀어나와» — 옛 기본 배치가 타임라인을 닫힌 아래 칸에 두었다. 지금 기본은 비어 있다).
    show: (k) => bringUp(zoneOf(k) || 'side', k),
    open: (type) => { openZone('side'); addPart('side', type as PartType); },
    close: (k) => closeTab(zoneOf(k) || 'side', k),
    //  #5577 기본 탭(콘솔 · 프로젝트 · 자료 · 지식)은 독 메뉴의 «닫기» 에서도 빠진다 — 닫을 수 있는 것이 없으면 그 줄을 안 세운다.
    closable: (k) => !isDefaultApp(k) && !DERIVED_TABS.has(tabBase(k)),
    closeAll: (type) => {
      const keys = dockKeys().filter((k) => tabBase(k) === type && !DERIVED_TABS.has(tabBase(k)) && !isDefaultApp(k));
      if (!keys.length) return;
      recordClosed(keys);                                 // [닫은 탭 다시 열기] 로 한꺼번에 돌아온다(탭 줄의 한꺼번에 닫기와 같다)
      for (const k of keys) dropTab(zoneOf(k) || 'side', k, { paint: false });
      thawAll(); saveLayout(); paintAll();
      if (keys.length > 1) toast(`${partDef(type as PartType).name} ${keys.length}개를 닫았습니다. 탭 줄을 ${touchText('길게 눌러', '우클릭해')} [닫은 탭 다시 열기]로 되살릴 수 있습니다.`);
    },
    curSession: () => curSession(),
    //  [더보기]의 «이 세션에 붙이기» — [＋] 앱 서랍과 같은 길(attachApp).
    attach: (a) => attachApp(a),
    //  이음매(원준 10-01: 기본은 4안 «이음매 독») = 세션 열과 곁칸 사이 분할선. 좁은 폭(서랍) · 곁칸 접힘 · 카드 모드(곁칸이 격자 전체,
    //   분할선 display:none)엔 이음매가 없다 — 독은 곁칸 아래로 선다. 자리바꿈(sw-left)이면 분할선이 곁칸 오른쪽에 있다(독이 스스로 읽는다).
    seam: () => (narrow() || !lay.sideOn || body.classList.contains('cm') ? null : splitX),
    narrow: () => narrow(),
    //  #4443 폰 · 눕힌 폰의 서랍엔 독을 안 세운다. 서랍 위 탭 줄과 그 [＋](앱 서랍)가 같은 일을 하고, 앱 화면이 그 높이를 쓴다.
    off: () => handsetMq.matches,
    //  #5319 넓은 화면에선 곁칸 머리 줄에 선다(dockSlot) — 이음매 · 곁칸 아래는 좁은 폭(서랍)에서만.
    top: () => (dockTop() ? dockSlot : null),
  });

  syncSessViewers();    // #5577 첫 그림 전에 뷰어 탭을 이 세션 것으로 — 물려받은 배치 · 다른 세션의 뷰어가 빈 탭으로 서지 않게
  applyView();          // 첫 그림 전에 이 세션의 폭·높이·접힘을 입힌다(swap 이 선 뒤라 상한 판정이 산다)
  paintAll();
  syncSessApps();       // #4225 — 이 세션에 붙은 앱이 있으면 곁칸에 그 탭을 세운다(목록이 오면)
  syncSessAsks();       // #5713 — 이 세션의 AI 가 걸어 둔 요청이 있으면 곁칸에 «요청» 탭을 세우고 켠다
  if (!loose && !detail) void refreshDetail();

  // [보관한 세션]에서 [탭에 꺼내기]를 누르면 이 줄을 그 자리에서 다시 그린다(8초 틱을 기다리지 않게).
  /** 새 세션 — 탭 줄과 함께 사라진 [＋ 새 세션]의 새 자리(문패 오른쪽). 세션 부품을 '새 세션 자리'로 돌린다. */
  function newSession(): void {
    const pane = panes.get('main');
    if (!pane) return;
    ensurePart(pane, 'sessions');
    activate('main', 'sessions');
    pane.parts.get('sessions')?.selectSession?.(null);
  }
  const onViewChanged = (): void => { if (!dead) paintPane('main'); };
  window.addEventListener('pn:sessions-view', onViewChanged);
  //  문턱(≤900)을 넘나들면 접힌 배치를 다시 그린다 — 접힌 탭의 부품은 한 벌만(반대쪽 칸의 것을 걷는다: moveTab 과 같은 규칙, 부품은 다시 선다).
  const onNarrow = (): void => {
    if (dead) return;
    sideActNarrow = null;
    for (const key of lay.bottom) dropPartFrom(narrow() ? bottomPane : sidePane, key);
    paintAll();
  };
  if (typeof narrowMq.addEventListener === 'function') narrowMq.addEventListener('change', onNarrow); else (narrowMq as any).addListener(onNarrow);

  /** #6165 — PanesHandle.rekeySession 머리말. 옛 id 에 적어 둔 «이 세션의 보기»(켠 탭 · 폭 · 접힘)를 새 id 로 옮긴 뒤 세션 칸의 이름표를 바꾼다 —
   *   순서가 중요하다: 이름표가 바뀌는 순간 곁칸이 새 id 의 보기를 읽는다(onSessionPicked → applySessionAct · applyView). 먼저 옮겨야 화면이 안 튄다. */
  function rekeySession(oldId: string, newId: string): boolean {
    const sp = panes.get('main')?.parts.get('sessions');
    if (dead || !oldId || !newId || oldId === newId || !sp?.rekeySession || curSession() !== oldId) return false;
    renamed.set(oldId, newId);
    if (!loose && !EMBEDDED) {   // 끼워 넣은 판은 바깥 사람의 기억을 건드리지 않는다(saveView 와 같다)
      try { const m = readActs(); if (m[oldId] && !m[newId]) { m[newId] = m[oldId]; localStorage.setItem(ACT_KEY, JSON.stringify(m)); paneSyncTouch(); } } catch (_) { /* noop */ }
      try { const m = readViews(); if (m[oldId] && !m[newId]) { m[newId] = m[oldId]; localStorage.setItem(VIEW_KEY, JSON.stringify(m)); } } catch (_) { /* noop */ }
    }
    //  #6256 후속(상민님 2026-12-15) — 웹 주소 · 뷰어 파일 · 열어 둔 뷰어 탭도 새 id 로. 안 하면 세션 화면은 이어 가는데 곁칸 웹 탭이 빈 페이지가 된다
    //   (탭 목록은 프로젝트마다라 남고, 주소는 세션마다라 옛 id 에 묶인다). 서버도 같은 일을 한다(pane-state-store carryPaneStateToSession —
    //   다른 기기 · 보고 있지 않던 화면 몫) — 이 창은 그걸 기다리지 않고 곧바로 옮겨, 아래 세션 바꾸기에서 부품이 새 열쇠로 주소를 찾게 한다.
    if (!EMBEDDED) for (const key of [PANE_WEB_URL_KEY, PANE_ED_PATH_KEY, PANE_ED_TABS_KEY]) carrySessionSlots(key, oldId, newId);
    if (trailSid === oldId) trailSid = newId;   // 발자취 그릇은 그대로 — 세션 화면이 거기에 계속 붓는다
    return sp.rekeySession(oldId, newId);
  }

  return {
    newSession,
    rekeySession,
    showPart,
    toggleSide: () => toggleSideZone(),
    repaintDoor(): void { paintDoor(); },
    destroy(): void {
      if (typeof narrowMq.removeEventListener === 'function') narrowMq.removeEventListener('change', onNarrow); else (narrowMq as any).removeListener(onNarrow);
      wrap.removeEventListener('pn:open-web', onOpenWeb);
      offWebLabels?.();
      offSiteIcon();
      offWide?.();   // #7089
      offReveal?.();   // #4993
      offOpen?.();   // #6305
      offRemoteReveal?.();   // #5317 — 다른 창의 브라우저 호스트 표시 사건
      wrap.removeEventListener(SHOW_SESSAPP_EVT, onShowSessApp);
      wrap.removeEventListener(VIEWER_EVT, onOpenViewer);
      wrap.removeEventListener(VIEWER_MOVED_EVT, onViewerMoved);
      wrap.removeEventListener(KDOC_EVT, onKdoc);
      window.removeEventListener('message', onMsg);
      dead = true;
      window.removeEventListener('pn:sessions-view', onViewChanged);
      window.clearInterval(timer);
      sessAppOff?.(); sessAppOff = null;
      sessAskOff?.(); sessAskOff = null;   // #5713
      window.removeEventListener(ASK_FOCUS_EVT, onAskFocus);
      cancelTabDrag(); thawAll();   // #3870 — 끄는 중이던 탭 · 얼림 감시(window pointermove)를 걷는다
      wts.destroy();
      dock?.destroy(); dock = null;   // #4443
      card?.destroy();
      swap?.destroy();
      for (const ro of ros) ro.disconnect();
      ros.length = 0;
      offSync();   // #6256
      contentSubs.clear();
      for (const pane of panes.values()) for (const p of pane.parts.values()) p.destroy?.();
      panes.clear();
      sessSubs.clear();
      trailSid = null; trailW = null; trailHost.replaceChildren();
    },
  };
}
