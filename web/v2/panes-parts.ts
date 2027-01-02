// v2/panes-parts.ts — 기본 뷰(v2/panes.ts)의 **부품**들. 한 부품 = 한 탭에 들어가는 내용 하나.
//
//  폐기된 캔버스(studio.ts)의 위젯과 무엇이 다른가 — 위젯은 '사람이 판에 올려야 생기는 것'이었고, 부품은
//  '칸에 이미 들어와 있는 것'이다. 그래서 부품은 크기를 스스로 정하지 않고(칸이 정한다) 배치도 갖지 않는다.
//  대신 **칸 폭이 좁아도 읽히도록** 한 열 흐름으로 그린다.
//
//  공통 계약(Part):
//   · root  — 칸 본문에 그대로 붙는 요소.
//   · tick() — 8초 틱. **서명이 같으면 DOM 을 건드리지 않는다**(스크롤·입력 중인 글자 보호).
//   · destroy() — 폴링·구독 정리.
import { api, apiUrl, el, relTime, toast } from '../core.js';
import { confirmForceRestore, confirmSessionTrash, sessionNames, sessionTrashOp, eulReul } from '../session-actions.js';   // #1851 — 보관 칸의 × 는 휴지통으로 · #3870 강제 복원 확인
import { canForceRestore, restorePath } from '../lib/restore-force.js';   // #3870 — «force 로 풀리는 모름» 인지는 서버가 말한다
import { fmtSize } from '../projects/files.js';
import { authDownload, upDropZone, upFromInput, upSend, upToast, type UpItem } from '../projects/files-upload.js';
import { confirmDialog } from '../ui-primitives.js';
import { touchOnly, touchText } from '../lib/touch-only.js';   // #6197 — 손가락 기기는 자동 커서를 두지 않는다
import { hasBrowserSurface } from './browser-surface.js';
import { remoteWebPart } from './remote-web.js';
import { EMBEDDED } from './embed.js';
import { normWebUrl, webTabIcon, webTabName } from './web-url.js';
import { needsCard, webPageCard } from './web-page-card.js';   // #7109 웹판에서 다른 사이트 대신 세우는 안내
import { type BTab, type DockOptions, answerDialog, answerHandoff, dismissDialogs, dockTab, ensureTab, getTab, onTabEvent, rememberUrl, setPaused, storedUrls } from './browser-tabs.js';
import { PANE_WEB_URL_KEY, paneSyncTouch, safeWebUrl } from './pane-sync.js';   // #6256 곁칸 상태의 정본은 서버 — 웹 주소 · 뷰어 파일을 고치면 알린다
import { dialogHeadText, dialogKeyAction } from './browser-host-kit.js';   // #4993 AI 와 같이 쓰는 탭(데스크톱)
import { HANDOFF_NOTE_MAX, HANDOFF_REASONS, HANDOFF_WHY_ASK, type HandoffReason } from './browser-host-kit.js';   // #6509 [못 해요] 의 까닭(따로 둔 줄)
import { filesPart } from './panes-files.js';
import { sessFilesPart } from './panes-sessfiles.js';   // #4088 후속 — 세션 작업 폴더 칸(프로젝트 없는 세션의 «자료»)
import { tasksPart } from './panes-tasks.js';
import { knDocPart, knowledgePart } from './panes-knowledge.js';   // #4443 지식은 그 칸 안에서 읽는다(오른쪽 시트 없음)
import { ED_PATH_KEY, MACHINE_FILES, NOISE_RE, TRASH_DIR, VIEWER_MOVED_EVT, VIEWER_TO_EVT, WEB_OPEN_EVT, authHeaders, fileSortPref, kindOf, pnIcon, seedSessName, sessNameCache, sortFileItems, type FileItem } from './panes-kit.js';
import { canStream, codeBlock, htmlFrame, markdownBody, mdImgFetch, tablePreview } from '../lib/file-preview.js';        // #4075 — 시안(HTML)은 공용 렌더러의 격리 프레임으로(자르지 않고 스크립트 허용)
import { inlineHtmlAssets } from '../lib/html-assets.js';   // #5869
import { drawsPdfPages, pdfPages, type PdfPages } from '../lib/pdf-pages.js';   // #7089 휴대폰의 PDF — 모든 장을 우리가 그린다
import { enterDocFull, exitDocFull } from './doc-full.js';   // #7089 문서만 크게 보기
import { sessFallbackPath, viewerFailText } from '../lib/sess-file-fallback.js';   // #5869
import { attachFrameBridge, withScrollKeeper } from '../lib/frame-bridge.js'; // #4075 — 격리 프레임 안 문서의 저장·복사·내려받기를 셸이 대신한다 · #4523 보던 자리
import type { TabKey } from '../lib/tab-key.js';
import { fetchTurns } from './sess-tail.js';   // 대화 꼬리 — 사이드바 둘째 줄(last-ask)과 같은 길, 집은 리프(sess-tail)
import { composerAttach } from './compose-attach.js';
import { consolePart } from './panes-console.js';   // #4876 곁칸 «콘솔»
import { livDeskPart } from './panes-liv.js';   // #4970 리브 세션의 오른쪽 «리브» 칸
import { sessAskPart } from './session-ask-pane.js';   // #5713 곁칸의 «요청» 칸 — 이 세션의 AI 가 사람에게 건 요청
import type { TlItem } from '../timeline.js';
import { composerMention } from './compose-mention.js';
import { composerTasks } from './compose-tasks.js';   // #4135 [담기]한 태스크 = 글칸의 번호 배지
import { createRunPicker } from './run-picker.js';
import { spawnSession } from './quick-session.js';
import { rememberCreated } from './created-cache.js';   // #1820 — 되살린 세션을 라우트가 곧바로 그릴 수 있게
import { sessText } from './side.js';
import { listSessionApps, openAppSession } from './app-session.js';
import { hasAppScreen } from '../lib/app-screen.js';   // #4485 후속 — 서버가 화면을 만드는 앱도 화면 앱
import { openInstalledApp } from './app-instance.js';
import { attachAppToSession, openEditPolicyDialog, sessAppPart, SHOW_SESSAPP_EVT } from './session-app-pane.js';   // #4225 곁칸의 붙은 앱 탭 · 고치기 설정
import { type Sess, type V2Data } from './views.js';
import { bindCtx, copyLinkRow, copyRow, type CtxResult } from './ctx-registry.js';
import { isMacPlatform } from '../lib/finder-keys.js';
import { hasScope } from '../lib/state.js';   // #3784 곁칸 부품 우클릭 메뉴


// 아이콘은 곁칸 곳곳(panes.ts · proj-settings.ts)이 여기서 받아 왔다 — 잎으로 옮긴 뒤에도 그 자리를 유지한다.
export { pnIcon } from './panes-kit.js';

/** 사람이 지금 **다른 칸에 손을 대고 있나** — 그렇다면 자동 포커스는 그 손을 밀어내지 않는다.
 *  화면을 처음 세울 때조차, 앞에 열린 창(프로젝트 상세 등)에 커서가 가 있으면 뺏지 않는다. */
function handIsElsewhere(): boolean {
  const a = document.activeElement as HTMLElement | null;
  if (!a || a === document.body) return false;
  const tag = a.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || a.isContentEditable;
}

export type PartType = 'sessions' | 'console' | 'files' | 'sessfiles' | 'knowledge' | 'kdoc' | 'tasks' | 'timeline' | 'livdesk' | 'archive' | 'web' | 'editor' | 'apps' | 'preview' | 'sessapp' | 'sessask';

export interface PartCtx {
  id: number;
  data: () => V2Data;
  detail: () => any;                 // 최신 GET v6/projects/:id 응답(패널 셸이 쥐고 갱신한다)
  dead: () => boolean;
  onChanged?: () => void;            // 프로젝트 쪽이 바뀌었다 — 셸이 detail·사이드바를 다시 읽는다
  openSettings?: () => void;         // 프로젝트 설정(본문·할 일·상태) — 문패의 [설정]과 같은 곳
  // ── 세션(#1719 원준 2026-08-20: 세션 화면 = 이 화면) ──
  sessionId?: string | null;         // 라우트가 지정한 '지금 보는 세션'(#/s/<sid>)
  /** 서랍에서 다른 세션을 골랐다 — 셸을 다시 그리지 않고 **주소만** 그 세션 것으로 갈아 끼운다. */
  onSessionPicked?: (sid: string | null) => void;
  /** 세션 화면(대화창·터미널·상단바) 통째를 이 자리에 붙인다 — main.ts 가 준다(우패널·이름바꾸기 등 배선을 쥔 쪽).
   *  세션이 아직 목록에 없으면 null 을 돌려준다 — 그때는 부품이 잠시 뒤 다시 붙인다(mountStage 주석). */
  mountSession?: (host: HTMLElement, sid: string) => { destroy(): void } | null;
  /** 새 세션 자리에서 세션을 **방금 만들었다** — 셸이 그 전문을 목록에 즉시 끼워 넣는다(20초 폴링을 기다리지 않게). */
  onSessionCreated?: (row: any) => void;
  // ── ★ 부품은 '이 프로젝트의 것'이 아니라 **'지금 보는 세션의 것'**이다(원준 2026-08-20) ────────────
  //  자료·지식만 프로젝트의 것이고(세션들이 같이 보는 공용물), 나머지 칸에서 한 조작은 같은 프로젝트의 다른
  //  세션으로 새어 나가면 안 된다 — 타임라인은 그 세션의 발자취여야 하고, 웹 칸의 주소·편집기가 열어 둔 파일도
  //  세션마다 따로다. 세션들이 나눠 쓰는 것은 **어떤 칸이 떠 있나(배치)** 뿐이다(panes.ts).
  /** 지금 보는 세션. 서랍에서 갈아 끼우면 이 값이 바뀐다(정적인 sessionId 와 달리 살아 있다). */
  curSession: () => string | null;
  /** 보는 세션이 바뀌면 알려 준다 — 돌려주는 함수를 부르면 구독을 끊는다(부품 destroy 에서). */
  onSession: (fn: (sid: string | null) => void) => (() => void);
  /** 지금 세션의 **발자취 위젯이 사는 자리**. 세션 화면(대화)이 트랜스크립트를 읽으며 여기를 채운다 —
   *  타임라인 칸은 이 자리를 자기 몸에 들이기만 한다(셸이 세션마다 새로 만들어 준다). */
  trailHost: () => HTMLElement;
  /** 지금 세션의 발자취 **항목**(시간순 사본) — 그릇은 한 자리뿐이지만 재료는 여러 칸이 읽는다(#4876 콘솔). 세션이 없으면 빈 배열. */
  trailItems: () => TlItem[];
  /** #6123 — 지금 세션의 발자취가 **뒤쪽만** 담았나(얇은 판 상한을 넘어 앞이 잘렸다 — loadThinTrail 의 from>0). 콘솔의 «처음 시킨 것» 이 그 첫 말을 «처음» 으로 믿지 않게. */
  trailHeadCut?: () => boolean;
  /** #6308 — 앞이 잘렸을 때 서버가 준 «처음» 의 제목(이 박스가 기록한 가장 오래된 대화의 제목). 없으면 null — 콘솔은 줄의 제목으로 떨어진다. */
  trailHeadTitle?: () => string | null | undefined;
  /** 그 세션에만 딸리는 값의 저장 열쇠 — 세션이 있으면 세션, 없으면(새 세션 자리) 프로젝트로 떨어진다. */
  memKey: () => string;
  /** #6256 다른 기기 · 창에서 이 탭의 **내용**(웹 주소 · 뷰어 파일 · 지식 문서)이 바뀌었을 수 있다 — 저장값을 다시 읽어 다르면 따라가라.
   *  사람이 이 창에 돌아왔을 때만 불린다(pane-sync 머리말 — 떠 있는 페이지를 몰래 옮기지 않는다). 돌려주는 함수로 끊는다. 없으면 받지 않는다. */
  onContent?: (fn: () => void) => (() => void);
  /** **이 곁칸 한 벌의 뿌리**. 부품끼리의 신호는 여기서만 오간다 — `document` 에 뿌리면 열려 있는 **모든
   *  세션 탭**의 곁칸이 함께 받는다(실측 2026-08-21: 미리보기 한 번 눌렀더니 두 세션 탭의 웹 칸이 같이
   *  갈아 끼워지고 저장값에도 두 세션 키가 모두 박혔다). 값은 세션마다 갈라 두었는데 신호를 문서 전체로
   *  뿌리면 그 격리가 그 자리에서 무너진다. */
  paneRoot: () => HTMLElement;
  // ── 탭 = 부품의 **인스턴스**(#762, 원준 2026-09-05 "뷰어는 여러 탭이 뜨게") ─────────────
  /** 이 부품이 앉은 탭의 열쇠('editor' · 'editor#2'…). 같은 종류가 여럿 떠도 서로를 가릴 수 있다. */
  slot: TabKey;
  /** 그 세션 **그리고 이 탭**에만 딸리는 값의 저장 열쇠 — 첫 인스턴스는 memKey() 와 **같다**(옛 기억 보존).
   *  두 뷰어가 각자 다른 파일을 펴 두려면 기억도 탭마다 갈라져야 한다. */
  slotKey: () => string;
  /** 탭에 걸릴 이름을 부품이 정한다(null = 부품 기본 이름). 뷰어는 파일 이름, 웹 칸은 사이트 이름을 건다 —
   *  같은 종류가 둘 이상 뜨는 순간 「뷰어」 「뷰어」 로는 어느 것이 무엇인지 알 수 없다. */
  setTabTitle?: (t: string | null) => void;
  /** 탭 아이콘 자리에 그릴 그림 주소(null = 종류 아이콘). 웹 칸이 그 사이트의 파비콘을 건다(webTabIcon) — 크롬·사파리처럼 탭만 보고 어느 사이트인지 안다. */
  setTabFavicon?: (href: string | null) => void;
  /** 이 탭의 얼굴 — 앱 아이콘 이름(glass-icon APP_ICON_NAMES: 그림과 색이 한 이름). null 이면 종류의 기본 그림으로 돌아간다.
   *  붙은 앱 탭이 쓴다(#4592): 종전엔 어느 앱이 붙든 탭 · 독이 «앱» 의 네모 넷이라 무슨 앱인지 그림으로는 알 수 없었다. */
  setTabFace?: (icon: string | null) => void;
}

export interface Part {
  root: HTMLElement;
  tick?: () => void;
  destroy?: () => void;
  /** 세션 부품만 — 칸의 탭 줄이 '어느 세션을 보나'를 이걸로 갈아 끼운다(null = 새 세션 자리). */
  selectSession?: (sid: string | null) => void;
  /** 세션 부품만 — 지금 보는 세션 id(탭 줄이 어느 탭을 켤지 안다). null = 새 세션 자리. */
  currentSession?: () => string | null;
  /** 세션 부품만(#6165) — 보고 있는 세션이 **같은 화면 그대로** 새 id 가 됐다(되살리기가 새 박스를 만들었고 세션 화면이 그 자리에서 이어 간다).
   *  selectSession 과 달리 화면을 다시 붙이지 않는다 — 이름표만 바꾼다. 그 세션을 보고 있지 않으면 아무것도 하지 않고 false. */
  rekeySession?: (oldId: string, newId: string) => boolean;
  /** 탭의 × 를 눌렀다 — 있으면 셸은 탭을 빼지 않고 이것만 부른다(#4225 붙은 앱 탭: × = 이 세션에서 빼기.
   *  떼면 붙은 목록이 비고, 셸이 그걸 보고 탭을 걷는다). */
  onTabClose?: () => void;
  /** 이미 켜진 탭을 또 눌렀다 — «처음으로»(iOS 탭 막대 · #4443 원준 10-01). 자료 = 맨 위 폴더. 없으면 셸은 종전대로 켠다. */
  reselect?: () => void;
}

export interface PartDef {
  type: PartType; name: string; icon: string; hint: string;
  /** 이 칸에 **여럿** 띄울 수 있나(#762). 셸은 이 값만 보고 [+] 에 「하나 더」를 낸다 —
   *  부품 이름이 셸에 박히지 않게(뷰어만 예외로 두지 않으려고 만든 자리다). */
  multi?: boolean;
  /** 사람이 고를 수 있나. `false` 면 [+] 고르기·「칸에 넣기」·「하나 더」에 **안 나온다**(#4135) — 다른 길(자료 칸에서 파일
   *  두 번 누르기)로만 생기는 부품. 저장된 배치의 탭은 그대로 유효하다(parseLayout 은 PART_DEFS 전체를 본다). */
  pickable?: boolean;
}

/** 칸에 넣을 수 있는 것들 — [+] 고르기 목록의 정본.
 *  그림(icon)은 lib/icon-paths.ts 의 이름이다(#4233, 원준 2026-09-27 고름): 세션 = AI 세션, 지식 = 위키, 리브 = 레일의 리브,
 *  지난 세션 = 사이드바 아래 줄의 그것, 앱 = 레일의 앱과 같은 그림을 쓴다. */
export const PART_DEFS: PartDef[] = [
  { type: 'sessions', name: '세션', icon: 'chat', hint: '이 프로젝트에서 실행 중인 AI 세션과 대화합니다.' },
  // #4876(원준 2026-10-19) — 첫 탭. 세션을 열고 첫 답 전엔 «알려 줄 것» 점검표, 첫 답 뒤엔 «다녀온 사이 · 남긴 것». 조작(파일 넣기 · 지시 문장 · 멈추기)은 바닥 줄.
  { type: 'console', name: '콘솔', icon: 'console', hint: '이 세션에 시키는 일을 돕고, 다른 세션에 갔다 돌아왔을 때 그 사이 생긴 것과 남긴 것을 보여 줍니다.' },
  //  #4882(원준 2026-10-19 «세션 우측의 자료 위젯도 자료 앱에서 나온 위젯인걸로») — 자료 앱(apps.ts APPS 'sources')의 세션 위젯이다.
  //   그림은 그 앱의 이름(src)을 써서 탭 · 독 · 앱 서랍이 런치패드의 자료 앱과 같은 얼굴(폴더 · 자료 색)로 선다. 칸 머리에 그 앱으로 가는 문이 있다(panes-files).
  { type: 'files', name: '자료', icon: 'src', multi: true, hint: touchText('이 프로젝트의 모든 세션이 참고하는 자료입니다. [＋ 올리기]를 눌러 파일을 올립니다.', '이 프로젝트의 모든 세션이 참고하는 자료입니다. 파일을 끌어다 놓거나 붙여넣으면 올라갑니다.') },
  // #4088 후속(2026-09-23) — 세션이 만든 파일이 **프로젝트 폴더 밖**(프로젝트 없는 세션·개인 폴더)에 있으면 여기서 본다. 폰의 «자료로 바로 가기»가 이 칸을 연다.
  { type: 'sessfiles', name: '세션 파일', icon: 'sessfiles', hint: '지금 보는 세션의 작업 폴더입니다. 세션이 만든 파일을 보고 내려받을 수 있습니다.' },
  { type: 'knowledge', name: '지식', icon: 'wiki', hint: '세션들이 쓰고 고치는 글입니다. 워크스페이스 전체가 함께 봅니다.' },
  //  #5577(원준 2026-12-11 «지식을 하나 열어도 그 지식이 탭이 추가가 안되고 그냥 맨 처음 그 지식 목록이 있는게 지식 탭으로 옮겨짐») —
  //   [지식] 탭은 늘 목록이고, 문서를 누르면 **문서마다 탭이 하나씩** 선다(자료 → 뷰어와 같은 꼴). [+] 로 열지 않는다 — 목록 · 답 글의 지식 이름으로만.
  { type: 'kdoc', name: '지식 문서', icon: 'doc', multi: true, pickable: false, hint: '지식 목록에서 연 문서입니다. 문서마다 탭이 하나씩 열립니다.' },
  // #4084 — 종전 «할 일». 종류 이름(type)은 그대로 둔다 — 저장된 배치가 이 이름으로 탭을 기억한다.
  //  #4135(원준 2026-09-27) — «태스크» → «프로젝트»: 본문을 늘 펼쳐 읽고, 이 세션의 태스크를 순서대로 둔다.
  //   그림은 프로젝트 과녁(#4233, 원준 2026-10-05). 그리는 자리의 크기에 맞춰 glyphAt() 이 13px 이하에선 작은 과녁으로 바꾼다.
  { type: 'tasks', name: '프로젝트', icon: 'proj', hint: '보고 있는 세션의 프로젝트입니다. 본문, 이 세션이 할 태스크, 나머지 태스크를 맡은 세션을 보여 줍니다.' },
  { type: 'timeline', name: '타임라인', icon: 'timeline', hint: '이 프로젝트에 남은 활동 기록입니다.' },
  //  #4970 «리브 = 세션 하나» — 리브 세션의 오른쪽 칸(지금 손볼 것 · 외부 앱 연결 상태). [+] 로 넣지 않는다 — 리브 세션을 열면 셸이 맨 앞에 세운다.
  { type: 'livdesk', name: '리브', icon: 'liv', pickable: false, hint: '워크스페이스 담당자 리브입니다. 지금 손볼 것과 외부 앱 연결 상태를 보여 줍니다.' },
  // 이름을 '보관함'이 아니라 **보관한 세션**으로 둔다(원준 2026-08-20) — 무엇을 보관하는지가 이름에서 바로 읽혀야 한다.
  { type: 'archive', name: '지난 세션', icon: 'archive', hint: '멈춘 세션입니다. 대화를 그대로 이어서 다시 열 수 있습니다.' },
  { type: 'web', name: '웹', icon: 'web', multi: true, hint: '주소를 입력하면 이 칸에서 그 페이지를 봅니다.' },
  { type: 'preview', name: '미리보기', icon: 'preview', hint: '띄워 둔 화면 목록입니다. 누르면 웹 칸에 그 화면이 실립니다.' },
  // #4135(원준 2026-09-25) — 뷰어는 [+] 로 열지 않는다. 자료 칸에서 파일을 두 번 누르면 **파일마다** 뷰어가 하나씩 뜬다.
  { type: 'editor', name: '뷰어', icon: 'eye', multi: true, pickable: false, hint: touchText('자료 칸에서 파일을 누르면 여기에 열립니다. 문서, 그림, PDF, 시안, 영상을 볼 수 있습니다.', '자료 칸에서 파일을 두 번 누르면 여기에 열립니다. 문서, 그림, PDF, 시안, 영상을 볼 수 있습니다.') },
  //  #4443(원준 10-05) — 탭으로는 더 못 연다(pickable:false). 세션에 앱을 붙이는 일은 [＋] 앱 서랍 · 독 ⊞ 의 «이 세션에 붙이기» 가 한다.
  { type: 'apps', name: '앱', icon: 'apps', pickable: false, hint: '앱을 누르면 지금 세션에 추가되고 사이드바에 그 앱 탭이 생깁니다. AI도 그 앱을 함께 씁니다. 탭을 닫으면 앱만 빠지고 세션은 남습니다.' },
  // #4225 — 이 세션에 붙은 앱. [+] 로 넣지 않는다 — 앱을 붙이면 셸이 세우고 떼면 걷는다(배치에 저장하지 않는 탭, panes.ts DERIVED_TABS).
  { type: 'sessapp', name: '추가한 앱', icon: 'apps', pickable: false, hint: '이 세션에 추가한 앱입니다. AI도 같은 화면을 씁니다. 탭을 닫으면 앱만 빠지고 세션은 남습니다.' },
  // #5713 — 이 세션의 AI 가 사람에게 건 요청(값 입력 · 고르기 · 파일 올리기). [+] 로 넣지 않는다 — 요청이 걸리면 셸이 세우고 다 끝나면 걷는다
  //  (배치에 저장하지 않는 탭, panes.ts DERIVED_TABS). 종전엔 리브 세션 대화창의 입력칸 위 · 리브 화면에서만 그렸다.
  { type: 'sessask', name: '요청', icon: 'ask', pickable: false, hint: '이 세션의 AI가 계속하려면 필요한 것입니다. 값을 입력하거나, 고르거나, 파일을 올려 주세요. 모두 하면 탭이 사라집니다.' },
];

export const partDef = (t: PartType): PartDef => PART_DEFS.find((d) => d.type === t) || PART_DEFS[0];

const base = (p: string): string => String(p).split('/').pop() || String(p);

// ══ 세션 — 카드가 세로로 쌓인다(원준 2026-08-20 선택) ════════════════════════════
//  맨 위가 새 세션 입력칸, 그 아래로 이 프로젝트의 세션이 **답 기다리는 것 먼저**.
//  카드는 최근 대화 몇 줄 + 그 자리에서 이어 말하는 입력칸을 가진다 — 세션 화면으로 넘어가지 않아도 되게.
//  펼친 카드만 대화를 당긴다(접힌 카드는 요청 자체를 안 한다).

/** 상태 우선순위 — 답을 기다리는 것이 맨 위(내가 풀어야 도는 일), 그다음 도는 것, 조용한 것, 끝난 것. */
const rank = (s: Sess): number => (s.stateKey === 'waiting' ? 0 : s.stateKey === 'busy' ? 1 : s.live && s.alive ? 2 : 3);

const norm = (v: string): string => String(v || '').toLowerCase().replace(/\s+/g, ' ').trim();

// ── 세션 이름 (탭 줄이 쓴다) ──────────────────────────────────────────────────
//  세션 이름이 프로젝트명으로 자동 생성되는 일이 잦아, 그대로 쓰면 **탭이 전부 같은 글자**가 된다. 그래서
//   ① 사이드바와 같은 규칙(side.ts sessText)으로 프로젝트명 되풀이를 걷어내고,
//   ② 그래도 비면 **마지막으로 시킨 말**을 쓰고(대화 꼬리에서 한 번만 찾아 캐시),
//   ③ 그것도 없으면 세션 꼬리(`세션 f561ce49`) — 시각으로 쓰면 같은 날 것끼리 또 똑같아진다.
const nameCache = sessNameCache;   // 그릇은 잎(panes-kit)에 산다 — 제 파일로 나간 부품(panes-tasks)도 같은 그릇에 이름을 심는다(#4084)
const askedName = new Set<string>();

export function sessTitle(s: Sess, projectName: string): string {
  const t = sessText(s, projectName);
  const dup = !!projectName && norm(t.main) === norm(projectName);
  const tailId = String(s.id).split('-').pop() || String(s.id);
  // ★ 서버가 들고 있는 이름이 **정본**이다 — 아래 nameCache 보다 먼저 본다(원준 2026-08-20).
  //  새 세션은 첫 지시를 이름 자리에 임시로 넣어 두는데(seedSessName), 잠시 뒤 **그 세션 자신**이 첫 지시 턴에
  //  **짧은 이름**을 지어 등록한다(#1979 — 훅 session-name-ask → MCP session_rename). 캐시를 먼저 보면 그 이름이 도착해도
  //  화면은 영영 첫 지시 앞부분을 그대로 달고 있게 된다.
  if (!dup && t.main) return t.main;
  return nameCache.get(s.id) || ('세션 ' + tailId.slice(0, 8));
}

/** 되풀이 이름을 가진 세션의 '마지막으로 시킨 말'을 한 번씩만 찾아 온다. 하나라도 찾으면 onFound 로 알린다. */
export async function lookupSessNames(list: Sess[], projectName: string, onFound: () => void): Promise<void> {
  if (!projectName) return;
  let got = false;
  for (const s of list) {
    if (askedName.has(s.id) || nameCache.has(s.id)) continue;
    if (norm(sessText(s, projectName).main) !== norm(projectName)) continue;
    askedName.add(s.id);
    const turns = await fetchTurns(s, 30000);
    const last = [...turns].reverse().find((x) => x.who === 'me');
    if (!last) continue;
    nameCache.set(s.id, last.text.replace(/\s+/g, ' ').slice(0, 46));
    got = true;
  }
  if (got) onFound();
}

export { seedSessName };   // 정의는 panes-kit — 여기서 다시 내보내 옛 import 자리를 지킨다


// ── 세션 부품 ────────────────────────────────────────────────────────────────
//  이 부품은 **지금 보는 세션의 화면 그 자체**다(대화창·터미널·세션 상단바 — main.ts 가 mountSession 으로 붙인다).
//  ★ 어느 세션을 보나는 **칸의 탭 줄**이 정한다(원준 2026-08-20) — 세션 하나 = 탭 하나, VS Code 에서 파일이
//    탭으로 열리는 것과 같은 문법이다. 종전의 하단 '세션 서랍'은 그 탭 줄로 흡수돼 사라졌다.
//  ★ 프로젝트 화면과 세션 화면은 다른 화면이 아니다 — 같은 셸에서 세션만 갈아 끼운다(셸은 다시 그리지 않는다).
function sessionsPart(ctx: PartCtx): Part {
  const root = el('div', { class: 'pn-part pn-sessions' });
  let sel: string | null = ctx.sessionId || null;
  let composing = !sel;                               // 새 세션 자리(문패의 [＋ 세션])
  let sending = false;
  let mounted: { sid: string; h: { destroy(): void } | null; ok: boolean } | null = null;
  let retry = 0;                                      // 방금 만든 세션이 목록에 아직 없을 때 다시 붙여 보는 횟수
  let retryTimer = 0;

  // 위(그리고 전부) — 세션 화면이 통째로 들어오는 자리
  //  (#4225 — 세션에 붙은 앱은 여기가 아니라 **곁칸의 탭**으로 선다: session-app-pane.ts 머리말)
  const stage = el('div', { class: 'pn-stage' });
  root.append(stage);

  // ── 새 세션 자리 = **홈 입력창과 같은 컴포저**(원준 2026-08-20) ──────────────────
  //  종전엔 칸 맨 아래에 붙은 한 줄짜리 입력칸이었다. 같은 '새 세션을 여는 자리'인데 홈과 생김새가 전혀 달라
  //  거기서 그냥 시키면 되는 곳으로 읽히지 않았고, 제공자·모델·추론강도(#1758)를 여기서는 고를 수 없었다.
  //  그래서 홈(v2/views.ts renderHome)의 카드를 **같은 클래스로** 쓴다 — 다른 것은 문구뿐이다(이 프로젝트에 붙는다).
  //  ⚠ 클래스를 베껴 새로 정의하지 않는다: v2-launch* 를 그대로 쓰므로 홈이 바뀌면 여기도 같이 바뀐다.
  const projectName = (): string => {
    const d = ctx.detail();
    return String((d && d.name) || '') || (ctx.id > 0 ? '프로젝트 #' + ctx.id : '');
  };
  const ta = el('textarea', {
    class: 'v2-launch-in', rows: '2', 'aria-label': '새 세션에 시킬 일',
    placeholder: (ctx.id > 0 ? '무엇이든 시키세요. 이 프로젝트에 새 세션이 열립니다.' : '무엇이든 시키세요. 새 세션이 열립니다.') + '\n@이름을 적으면 그 사람을 이 세션에 초대합니다',
  }) as HTMLTextAreaElement;
  const send = el('button', { class: 'btn btn-primary v2-launch-send', type: 'button', title: 'Enter 로도 보낼 수 있습니다', onclick: () => void spawn() },
    el('span', { text: '시키기' })) as HTMLButtonElement;
  // 제공자·모델·추론강도·실행 노드 — 홈과 같은 부품이고 **같은 기억**을 쓴다(여기서 고른 값이 다음 기본이 된다).
  //  새 세션 자리를 처음 그릴 때만 만든다(서버 /terminal/config 를 한 번 부른다 — 세션을 보고 있을 뿐인 칸이 부를 이유가 없다).
  let runPicker: ReturnType<typeof createRunPicker> | null = null;
  const idle = (): void => { send.disabled = false; ta.disabled = false; runPicker?.disable(false); send.replaceChildren(el('span', { text: sendLabel() })); };
  const grow = (): void => { ta.style.height = 'auto'; ta.style.height = Math.min(220, ta.scrollHeight) + 'px'; };
  ta.addEventListener('input', grow);
  ta.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault(); void spawn();
  });

  // ── 첨부(#1819→#1870) — 붙여넣기·드래그앤드롭·[＋] 버튼 모두 홈 입력창과 **한 모듈**(v2/compose-attach.ts).
  //  왜 필요했나: 클로드가 도는 화면(터미널)에는 이 경로가 있는데(dropFileToAgent) 세션을 **여는** 창에는 없어서,
  //  화면을 캡처해 놓고도 세션을 먼저 열고 다시 붙여넣어야 했다(원준 2026-08-20 신고). 프로젝트가 있으면 그
  //  공유 폴더로, 없으면(loose 셸) 내 개인 폴더로 올라가고, 절대경로가 첫 지시 꼬리에 실린다.
  const att = composerAttach({ projectId: () => ctx.id, onChanged: () => ctx.onChanged?.(), dead: () => ctx.dead() });
  att.wirePaste(ta);   // ⚠ 여기 한 번만 — newPane 은 다시 그려질 수 있어 거기서 걸면 붙여넣기가 두 벌씩 올라간다
  // 초대(#3778 @이름) — 홈과 같은 부품(v2/compose-mention.ts). 같은 이유로 입력칸엔 여기 한 번만 건다.
  const mention = composerMention();
  mention.wire(ta);
  // #4135 — 곁칸 «프로젝트» 앱에서 [담기]한 태스크(또는 여기서 `#` 로 부른 것)가 배지로 선다. 번호 = 이 세션이 할 순서.
  //  담은 게 있으면 지시를 비워도 보낼 수 있다(1번부터 진행). 프로젝트 없는 새 세션 자리엔 태스크가 없다.
  const projTasks = (): any[] => { const d = ctx.detail(); const t = d && d.project && d.project.tasks; return Array.isArray(t) ? t : []; };
  const PH_PLAIN = ta.placeholder;
  const PH_TASKS = '더 할 말이 있으면 적으세요. 비워 두고 시키면 1번부터 진행합니다.\n#태스크나 @이름을 적어 추가할 수 있습니다';
  const sendLabel = (): string => { const n = tasksPick ? tasksPick.ids().length : 0; return n ? `시키기 · 태스크 ${n}개` : '시키기'; };
  const tasksPick = ctx.id > 0 ? composerTasks({
    root: () => ctx.paneRoot(), tasks: projTasks,
    onChange: (ids) => {
      ta.placeholder = ids.length ? PH_TASKS : PH_PLAIN;
      if (!sending) send.replaceChildren(el('span', { text: sendLabel() }));
    },
  }) : null;
  tasksPick?.wire(ta);

  function newPane(): HTMLElement {
    if (!runPicker) runPicker = createRunPicker({ chooseAgent: true, prompt: () => ta.value });
    const pane = el('div', { class: 'pn-newpane' },
      el('div', { class: 'pn-launch' },
        el('h1', { class: 'v2-h1', text: '무엇을 할까요?' }),
        el('p', { class: 'v2-home-sub', text: ctx.id > 0 ? '새 세션이 열립니다.' : '프로젝트 없이 새 세션이 열립니다.' }),
        el('div', { class: 'v2-launch' }, att.chips, ta, ...(tasksPick ? [tasksPick.chips, tasksPick.menu] : []), mention.chips, mention.menu,
          // 줄 구성은 홈(views.ts)과 같다 — 왼쪽 '무엇으로 열까'(AI·모델·추론), 오른쪽 '행동([⚙]·[＋]·[시키기])'.
          el('div', { class: 'v2-launch-row' },
            el('div', { class: 'v2-launch-ctl' }, runPicker.el),
            el('div', { class: 'v2-launch-act' }, runPicker.gear, att.btn, send)), att.fileIn)));
    att.wireDrop(pane, pane);
    return pane;
  }

  const mine = (): Sess[] => ctx.data().sessions
    .filter((s) => Number(s.projectId) === ctx.id)
    .sort((a, b) => rank(a) - rank(b) || (b.lastSeen || 0) - (a.lastSeen || 0));

  /** 위 자리를 이 세션으로 채운다. 같은 세션이면 아무것도 하지 않는다(대화·스크롤·터미널 보존). */
  function mountStage(): void {
    if (composing || !sel) {
      if (mounted) { mounted.h?.destroy(); mounted = null; }
      // 칸을 **새로 세울 때만** 손을 옮긴다(원준 2026-08-25). paint() 는 주기 갱신마다 여기를 지나므로
      //  포커스를 무조건 걸면 **다른 칸에 쓰던 글이 이 칸으로 새어 들어간다** — [프로젝트 상세] 창의 본문·
      //  할 일을 치던 중에 커서가 이리로 튀어, 친 글자가 '새 세션에 시킬 일'에 찍히던 사고가 그것이다.
      const fresh = !stage.querySelector('.pn-newpane');
      if (fresh) stage.replaceChildren(newPane());
      window.setTimeout(() => { grow(); if (fresh && !handIsElsewhere() && !touchOnly()) ta.focus(); }, 0);
      return;
    }
    if (mounted && mounted.sid === sel && mounted.ok) return;
    if (mounted) { mounted.h?.destroy(); mounted = null; }
    stage.replaceChildren();
    const h = ctx.mountSession ? ctx.mountSession(stage, sel) : null;
    if (!ctx.mountSession) { stage.replaceChildren(el('p', { class: 'pn-fine', style: 'padding:20px', text: '세션 화면을 열 수 없습니다.' })); return; }
    // ⚠ 못 붙었다(h === null) = 그 세션이 아직 목록에 없다 — 방금 만든 세션에서 늘 그렇다(목록 폴링은 20초).
    //  종전엔 여기서 "찾을 수 없어요"가 그려진 채 **그대로 굳었다**: 다음 틱은 `mounted.sid === sel` 이라 다시
    //  그리지 않으므로, 목록이 도착해도 화면이 바뀌지 않아 사람이 새로고침을 해야 했다(원준 2026-08-20 신고).
    //  이제 붙었는지(ok)를 기억하고, 못 붙었으면 짧은 간격으로 다시 붙인다.
    mounted = { sid: sel, h, ok: !!h };
    if (!h) {
      stage.replaceChildren(el('div', { class: 'pn-empty' }, el('b', { text: '세션을 여는 중입니다.' }),
        el('p', { class: 'pn-fine', text: '곧 대화가 여기에 나타납니다.' })));
      scheduleRetry();
    } else { retry = 0; }
  }

  /** 목록에 아직 안 온 세션을 1초 간격으로 다시 붙여 본다(최대 12초). 붙는 순간 대화창이 그대로 살아난다. */
  function scheduleRetry(): void {
    if (retryTimer || retry >= 12) return;
    retryTimer = window.setTimeout(() => {
      retryTimer = 0; retry++;
      if (!composing && sel) mountStage();
    }, 1000);
  }

  function select(id: string | null): void {
    if (id === sel && composing === (id == null)) return;
    sel = id; composing = id == null;
    retry = 0;
    ctx.onSessionPicked?.(id);            // 주소만 갈아 끼운다 — 셸은 그대로 산다
    mountStage();
  }

  async function spawn(): Promise<void> {
    const text = ta.value.trim();
    const taskIds = tasksPick ? tasksPick.ids() : [];
    if ((!text && !taskIds.length) || sending) return;
    // 올리는 중 전송 금지 — 막지 않으면 아직 안 올라간 파일이 지시에서 **조용히** 빠진다(큰 파일에서 실제로 나는 순서).
    if (att.busy()) { toast('파일을 올리고 있습니다. 다 올라가면 보내 주세요.'); return; }
    sending = true; send.disabled = true; ta.disabled = true; runPicker?.disable(true);
    send.replaceChildren(el('span', { text: '여는 중…' }));
    // 생성은 **한 곳**에서만 한다(v2/quick-session.ts spawnSession) — 생성 전문 캐시·첫 지시 낙관 렌더·프로젝트
    //  붙이기가 거기 묶여 있다. 여기서 fetch 를 다시 짜면 그 중 하나가 빠진다(실제로 캐시가 빠져 있었다).
    // 첨부는 지시의 꼬리에 절대경로로 적는다 — 세션이 열리자마자 그 파일을 읽을 수 있게(이름은 사람이 알아보는 단서).
    const prompt = text + mention.tail() + att.tail();
    // resolve() — value() 가 아니다(#3833): 노드 축을 다시 읽고 정한다(홈과 같은 규칙).
    //  null(#6237) — 보내지 않는다(중앙 컴퓨터 로그인 창). 칸이 없으면(undefined) 종전대로 run 없이 연다.
    const run = runPicker ? await runPicker.resolve() : undefined;
    if (run === null) { sending = false; idle(); return; }
    const made = await spawnSession(prompt.trim(), { projectId: ctx.id > 0 ? ctx.id : null, projectName: projectName(), run: run ?? null, invites: mention.invites(), ...(taskIds.length ? { taskIds } : {}) });
    sending = false; idle();
    if (!made) { ta.focus(); return; }
    runPicker?.resetAgent();
    seedSessName(made.id, taskIds.length ? String(projTasks().find((t) => Number(t.id) === taskIds[0])?.name || text) : text);
    tasksPick?.clear();
    // 목록에 **지금** 끼워 넣는다 — 20초 폴링을 기다리면 그 사이 세션 화면이 빈 채로 있는다.
    ctx.onSessionCreated?.(made.session);
    ta.value = ''; ta.style.height = 'auto';
    att.clear();
    mention.clear();
    ctx.onChanged?.();
    select(made.id);
  }

  function paint(): void {
    const ss = mine();
    // ★★ **보고 있는 세션을 다른 세션으로 바꾸지 않는다**(상민님 재신고 2026-08-20 — 1차 수정 후에도 재발,
    //  2026-08-26 dev 에서 또 재발: 사람이 아무것도 안 눌렀는데 창이 남의 세션으로 넘어갔다).
    //
    //  종전엔 여기 "지정된 세션이 이 프로젝트 목록에 없으면 맨 위 세션으로" 폴백이 있었고, 그게 화면이
    //  남의 세션으로 바뀌는 **유일한 입구**였다. 1차 수정에서 유예(2분)와 주소 동기화를 붙였지만 그것으로는
    //  부족했다 — 실제로 난 사고는 이렇다:
    //   ⓐ 게이트웨이 재시작 창에 renderRoute 가 세션을 목록에서 못 찾는다(노드 세션은 그때 잠깐 빠진다),
    //   ⓑ 그래서 셸이 **loose(projectId=0)** 로 마운트된다 — 문패가 '프로젝트 없는 세션'이 된다,
    //   ⓒ 그 셸의 mine() 은 '프로젝트 없는 세션'들이고, 보고 있던 세션은 거기 없다,
    //   ⓓ 폴백이 그중 맨 위로 갈아탄다. 그 '맨 위'는 lastSeen 최신이라, **대화록이 방금 처음 올라온 세션**
    //     (하네스 Stop 훅의 첫 업로드 — 사람 눈엔 '갑자기 생긴 새 세션')이 곧잘 그 자리를 차지한다.
    //
    //  올바른 처방은 '세션을 바꾸기'가 아니라 **'셸을 그 세션의 프로젝트로 다시 그리기'** 다. 그건 호출자가
    //  안다(main.ts 8초 갱신이 셸 프로젝트와 세션의 실제 프로젝트를 대조해 다시 그린다). 여기서는 주소가
    //  가리키는 세션을 그대로 지킨다 — 세션이 진짜로 사라졌으면 그건 터미널이 4410 으로 말해 준다.
    const pending = !!mounted && mounted.sid === sel && !mounted.ok;
    if (!ss.length && !composing && !pending && !sel) composing = true;
    mountStage();
  }

  paint();
  return {
    root,
    tick: () => paint(),
    destroy: () => {
      if (retryTimer) { window.clearTimeout(retryTimer); retryTimer = 0; }
      if (mounted) { mounted.h?.destroy(); mounted = null; }
      runPicker?.destroy();
    },
    selectSession: (sid) => select(sid),
    currentSession: () => (composing ? null : sel),
    //  #6165 — 붙어 있는 세션 화면(mounted.h)은 그대로 두고 이름만 바꾼다. 다음 mountStage 는 «같은 세션» 으로 읽어 다시 붙이지 않는다.
    rekeySession: (oldId, newId) => {
      if (composing || sel !== oldId || !newId) return false;
      sel = newId;
      if (mounted && mounted.sid === oldId) mounted.sid = newId;
      retry = 0;
      ctx.onSessionPicked?.(newId);       // 주소 · 탭 제목 · 곁칸을 새 id 로(셸은 그대로 산다 — select 와 같은 알림)
      return true;
    },
  };
}

// ══ 지식 — 이 프로젝트에 연결된 문서 · 그 칸 안의 읽기 화면(#4443) 은 제 파일에 산다: panes-knowledge.ts ══════════

// ══ 태스크 — 보는 세션의 프로젝트 태스크(#4084) 는 제 파일에 산다: panes-tasks.ts ══════════════════════

// ══ 타임라인 · 리브 ═══════════════════════════════════════════════════════════
// ══ 타임라인 — **이 세션의 발자취**(원준 2026-08-20) ══════════════════════════════
//  종전엔 프로젝트 한 벌이었다(loadProjectTimeline). 그런데 이 화면에서 사람이 보는 것은 늘 '지금 이 세션'이고,
//  옆 세션이 무엇을 했는지가 같은 자리에 섞이면 지금 시킨 일이 어디 있는지 알 수 없다.
//  대상은 **지금 보는 세션**이고 재료는 두 갈래다:
//   ① 그 세션의 트랜스크립트 — 세션 화면(session-chat)이 대화를 읽으며 흘려 준다. **내가 올린 지시(질문)가 여기 있다.**
//   ② 그 세션이 서버에 남긴 작업 기록(activity_log) — 트랜스크립트와 별개의 정본.
//  ①의 그릇(발자취 위젯)은 셸(panes.ts)이 세션마다 쥔다 — 칸을 닫았다 열어도 그 세션이 한 일이 남아 있으려면
//  그릇이 이 부품보다 오래 살아야 하기 때문이다. 여기서는 그 자리를 몸에 들이고, 세션이 바뀌면 다시 들인다.
function timelinePart(ctx: PartCtx): Part {
  const root = el('div', { class: 'pn-part pn-tl' });
  const empty = el('div', { class: 'pn-empty' },
    pnIcon('clock', 'pn-i big'),
    el('b', { text: '아직 보고 있는 세션이 없습니다.' }),
    el('p', { class: 'pn-fine', text: '세션을 열면 그 세션에 시킨 일과 결과가 여기에 시간순으로 보입니다.' }));
  // 발자취는 **한 벌뿐**이라 자리도 하나다. 같은 타임라인을 두 칸에 놓으면 보이는 칸이 임자고, 나머지 칸은
  //  뺏지 않고 그렇다고 말한다 — 서로 뺏으면 8초마다 발자취가 이 칸 저 칸으로 튄다.
  const elsewhere = el('div', { class: 'pn-empty' },
    pnIcon('clock', 'pn-i big'),
    el('b', { text: '이 세션의 기록은 다른 칸에 열려 있습니다.' }),
    el('p', { class: 'pn-fine', text: '세션 기록은 한 칸에만 보입니다. 그 칸을 닫거나 다른 탭으로 바꾸면 여기에 보입니다.' }));
  const show = (node: HTMLElement): void => { if (root.firstChild !== node) root.replaceChildren(node); };
  function paint(): void {
    if (!ctx.curSession()) { show(empty); return; }
    const host = ctx.trailHost();
    if (host.parentElement === root) return;                                 // 내가 들고 있다
    if (host.isConnected && host.offsetParent) { show(elsewhere); return; }   // 보이는 칸이 임자다
    show(host);
  }
  const off = ctx.onSession(() => paint());
  paint();
  return { root, tick: () => paint(), destroy: () => off() };
}

// ══ 보관한 세션 — 닫아 둔 세션을 대화 그대로 되살리는 자리(#1719 원준 2026-08-20) ═══════════
//  세션 탭의 ×(보관)가 여기로 보낸다. 서버는 tmux 만 내리고 좌표·대화 id 를 DB 에 남긴다(DELETE ?reclaim=1) —
//  그 상태가 곧 'restorable' 이고, [되살리기](POST …/restore)가 저장된 설정 그대로 다시 만들어 --resume 으로 대화를 잇는다.
//  ⚠ 세 가지가 섞여 보인다: ① 보관됨(되살릴 수 있음) ② 그냥 끝난 세션 ③ 기록만 남은 대화(중앙 기록).
//   ①만 되살리기가 되고, ②③은 '대화 보기'만 된다 — 버튼을 상태별로 갈라 두어 눌러 보고 실패하는 일이 없게 한다.
function archivePart(ctx: PartCtx): Part {
  const root = el('div', { class: 'pn-part pn-arch' });
  let sig = '';
  let workingId = '';
  const mine = (): Sess[] => ctx.data().sessions
    .filter((s) => (ctx.id > 0 ? Number(s.projectId) === ctx.id : !s.projectId))
    .filter((s) => !(s.live && s.alive))
    .filter((s) => !s.trashedAt)   // 휴지통에 있는 건 여기 없다(#1851) — 휴지통 화면이 그 자리
    .sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  const canRestore = (s: Sess): boolean => !!(s.raw && s.raw.restorable);

  async function restore(s: Sess, force?: boolean): Promise<void> {
    if (workingId) return;
    workingId = s.id; sig = ''; paint();
    try {
      const r: any = await api(restorePath(s.id, force), { method: 'POST' });
      toast('세션을 다시 열었습니다. 대화를 계속할 수 있습니다.');
      ctx.onChanged?.();
      // #1820 — 되살린 세션의 화면으로 데려간다. 안 데려가면 "되살렸다는데 어디 있지?"가 된다(이 목록에서는 사라지고,
      //  사용자는 사이드바를 뒤져야 했다). 생성 응답을 캐시에 남겨 라우트가 곧바로 그린다 — #4694 이후 대개 **같은 id** 라
      //  목록에 «중단됨» 행이 아직 남아 있는데, 라우트(main.ts seedCreated)가 그 행을 이 응답으로 바꿔 끼운다.
      const ns = r && r.session;
      if (ns && ns.id) { rememberCreated(ns); location.hash = '#/s/' + encodeURIComponent(String(ns.id)); }
      else if (r && r.already) location.hash = '#/s/' + encodeURIComponent(s.id);
    } catch (e: any) {
      //  #3870 — 서버가 «모름이라 멈췄다(force 로 풀린다)» 고 하면 그 선택지를 **여기서** 준다. 종전엔 서버 문구를
      //   그대로 토스트했는데, 그 문구는 «화면의 [강제로 되살리기] 를 눌러 주세요» 라고 대화창에만 있는 버튼을
      //   지목한다 — 이 화면엔 없어서 막다른 안내였다.
      if (canForceRestore(e) && !force) {
        workingId = ''; sig = ''; paint();
        if (await confirmForceRestore({ name: s.label })) { await restore(s, true); return; }
        return;
      }
      toast('되살리지 못했습니다. ' + (e && e.message ? e.message : e), true);
    } finally { workingId = ''; sig = ''; paint(); }
  }
  // 휴지통으로(#1851) — 종전엔 이 × 가 곧바로 '완전 삭제'(desired-state 제거)였다. 완전 삭제는 이제 휴지통 안에서만 한다.
  async function purge(s: Sess, name: string): Promise<void> {
    if (workingId) return;
    if (!await confirmSessionTrash({ title: `「${name}」${eulReul(name)} 휴지통으로 보낼까요?` })) return;
    workingId = s.id; sig = ''; paint();
    try {
      const r = await sessionTrashOp('trash', sessionNames(s));
      if (r.skipped.length && !r.done.length) throw new Error(r.skipped[0].why || '휴지통으로 보내지 못했습니다');
      toast('휴지통으로 보냈습니다. [에이전트]의 [휴지통]에서 되돌릴 수 있습니다.');
      ctx.onChanged?.();
    } catch (e: any) {
      toast('휴지통으로 보내지 못했습니다. ' + (e && e.message ? e.message : e), true);
    } finally { workingId = ''; sig = ''; paint(); }
  }

  function paint(): void {
    const ss = mine();
    const s2 = ss.map((s) => s.id + ':' + (canRestore(s) ? 'r' : '-') + ':' + (s.lastSeen || 0)).join('|') + '#' + workingId;
    if (s2 === sig) return;
    sig = s2;
    if (!ss.length) {
      root.replaceChildren(el('div', { class: 'pn-empty' },
        pnIcon('box', 'pn-i big'),
        el('b', { text: '보관한 세션이 아직 없습니다.' }),
        el('p', { class: 'pn-fine', say: '세션 위쪽 [⋯]에서 [보관]을 누르세요. 대화는 [에이전트]의 [지난 세션]에서 이어서 열 수 있습니다.' })));
      return;
    }
    const rows = ss.map((s) => {
      const t = sessText(s, '').main || s.id;
      const busy = workingId === s.id;
      const keep = canRestore(s);
      return el('div', { class: 'pn-arow' + (busy ? ' busy' : ''), 'data-ctx': 'session', 'data-sid': s.id },
        el('span', { class: 'v2-dot ' + (keep ? 'idle' : ''), 'aria-hidden': 'true' }),
        el('a', { class: 'n ell', href: '#/s/' + encodeURIComponent(s.id), title: t + '. 대화를 봅니다' , text: t }),
        el('span', { class: 'pn-fine w', text: keep ? '보관됨' : '끝난 세션' }),
        ...(s.lastSeen ? [el('span', { class: 'pn-fine w', text: relTime(new Date(s.lastSeen).toISOString()) })] : []),
        ...(keep ? [el('button', {
          class: 'btn-text', type: 'button', disabled: busy, text: busy ? '되살리는 중…' : '되살리기',
          title: '저장해 둔 설정 그대로 다시 열고, 대화를 이어 붙입니다.', onclick: () => void restore(s),
        })] : [el('a', { class: 'btn-text', href: '#/s/' + encodeURIComponent(s.id), text: '대화 보기' })]),
        el('button', {
          class: 'pn-arow-x', type: 'button', title: '휴지통으로 보내기. 휴지통에서 되돌리거나 완전히 지울 수 있습니다', 'aria-label': `「${t}」 휴지통으로`,
          onclick: () => void purge(s, t),
        }, pnIcon('x', 'pn-i xs')));
    });
    root.replaceChildren(
      el('div', { class: 'pn-head' }, el('span', { class: 'pn-fine', text: ss.length + '건 · 되살릴 수 있는 것 ' + ss.filter(canRestore).length + '건' })),
      el('div', { class: 'pn-alist' }, ...rows));
  }
  paint();
  return { root, tick: paint };
}

// ══ 웹 — 이 칸을 작은 브라우저로(원준 2026-08-20) ═══════════════════════════════
//  왜 프레임 하나가 아니라 부품인가: 자료·지식과 같은 칸에 얹혀 **세션 옆에서 같이 보기** 위해서다.
//  ⚠ 정직하게 말해 둘 것 — 많은 사이트가 남의 창 안에 뜨는 것을 스스로 막는다(X-Frame-Options·CSP).
//   그건 우리가 뚫을 수 있는 것이 아니고(뚫으려면 서버가 남의 페이지를 대신 받아 오는 프록시가 되어야 하는데,
//   그건 로그인도 깨지고 보안상 열어서는 안 되는 문이다). 그래서 **빈 화면이면 새 탭으로**를 그 자리에 둔다.
/** 웹 칸에 실린 주소의 저장 열쇠 — 세션마다 따로다(webPart 와 같은 규칙을 써야 서로 어긋나지 않는다). 서버와 맞춘다(#6256 pane-sync). */
const WEB_URL_KEY = PANE_WEB_URL_KEY;
/** 밖(다른 부품)에서 웹 칸에 주소를 싣는 유일한 통로.
 *  ⚠ 저장을 **먼저** 한 다음 알린다 — 칸이 아직 없으면 셸이 그때 만드는데, 새로 만들어진 웹 칸은
 *   이벤트를 이미 놓친 뒤라 저장된 값에서 주소를 읽는다(둘 중 하나만 하면 '처음 한 번'이 조용히 안 먹는다).
 *  ⚠ 저장도 알림도 **이 곁칸의 것**으로 끝난다 — 저장은 이 곁칸이 보는 세션 열쇠 하나에만, 알림은
 *   이 곁칸 뿌리 안에만. 둘 중 하나라도 전역이면 옆 세션 탭이 같이 끌려간다. */
export function openInWebPart(ctx: PartCtx, url: string): void {
  const u = normWebUrl(url);
  if (!u) return;
  try {
    const m = JSON.parse(localStorage.getItem(WEB_URL_KEY) || '{}') || {};
    m[ctx.slotKey()] = u;
    if (!EMBEDDED) { localStorage.setItem(WEB_URL_KEY, JSON.stringify(m)); paneSyncTouch(); }
  } catch (_) { /* 저장이 막혀도 아래 알림으로 지금 떠 있는 칸은 바뀐다 */ }
  ctx.paneRoot().dispatchEvent(new CustomEvent(WEB_OPEN_EVT, { detail: { url: u } }));
}

// ══ 배율 — 웹 칸과 뷰어가 **같은 부품**을 쓴다 (#762, 원준 2026-09-04) ═══════════
//  두 가지를 한꺼번에 고친다.
//  ① **맞춤이 칸 폭을 따라가야 한다** — "곁칸 가로 사이즈를 조절하면 그 폭에 맞게 비율이 확대·축소돼야
//   하는데 배율이 그대로다". 맞춤은 고정된 숫자가 아니라 **칸과 내용물의 관계**라, 칸 폭이 바뀌면 다시 잰다.
//  ② **단추가 보여야 한다** — "확대 축소하는 버튼이랑 위치랑 안 느껴져". 종전엔 주소줄에 28px 짜리
//   [−][배율][+] 셋이 뒤로·앞으로·다시와 **똑같은 모양으로** 끼어 있어 배율인지 읽히지 않았고, 뷰어에는
//   아예 없었다. 무대 오른쪽 아래에 떠 있는 알약 하나로 모은다 — 지도·PDF 뷰어가 쓰는 그 자리라
//   찾지 않아도 눈에 걸리고, 두 칸이 **같은 자리·같은 모양**이라 한 번 배우면 둘 다 안다.
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
type ZoomOpts = {
  /** 배율을 재는 자 — 지금 칸의 안쪽 폭. */
  stage: HTMLElement;
  /** 담긴 것의 **제 크기**(가로 px). 0 이면 맞춤을 셀 수 없다(=100%, 글처럼 스스로 흐르는 것). */
  baseW: () => number;
  /** 잰 배율을 실제로 입힌다. */
  paint: (z: number) => void;
  /** 배율은 **세션마다** 따로 기억한다 — 곁칸 부품은 그 세션의 것이다(#1819). */
  keyOf: () => string;
  /** 맞춤의 **하한**. 웹 칸은 0.25 아래로 내려가면 글자를 못 읽어 거기서 멈추지만(대신 가로로 구른다),
   *  그림·PDF 는 '칸에 담기는 것'이 목적이라 하한이 곧 넘침이 된다 — 뷰어는 훨씬 낮게 준다. */
  minFit?: number;
  /** 안 쓸 때 걷기(fadeWhenIdle)를 알약 스스로 한다 — 뷰어는 넘기기 알약과 한 줄째 걷으므로 false. */
  fade?: boolean;
};
type Zoom = { el: HTMLElement; apply: () => void; isFit: () => boolean; destroy: () => void };
//  #6629 떠 있는 알약(배율 · 파일 넘기기)은 **안 쓸 때 걷힌다** — «맞춤 27%» 알약이 글·그림의 중요한 데를 가린다(원준 2026-12-20).
//   그 칸 안에서 마우스를 움직이거나 굴리거나 키를 누르면 다시 서고, 가만히 두면 IDLE_MS 뒤 사라진다.
//   알약 위에 손을 얹었거나 단추에 초점이 있으면 걷지 않는다. 사라진 자리에 손을 가져가도 다시 선다(CSS :hover).
//   ⚠ 액자(웹 · PDF · html) 안의 움직임은 바깥 문서로 오지 않는다 — 그래서 들어가기 전 마지막 움직임에서 시계가 돌아 걷힌다.
const IDLE_MS = 1800;
export function fadeWhenIdle(target: HTMLElement): { wake: () => void; destroy: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const area = (): Element | null => target.closest('.pn-part') || target.parentElement;
  const busy = (): boolean => target.matches(':hover') || target.matches(':focus-within');
  const sleep = (): void => { timer = null; if (busy()) { arm(); return; } target.classList.add('pn-idle'); };
  const arm = (): void => { if (timer) clearTimeout(timer); timer = setTimeout(sleep, IDLE_MS); };
  const wake = (): void => { target.classList.remove('pn-idle'); arm(); };
  const onAct = (e: Event): void => { const a = area(); if (a && e.target instanceof Node && a.contains(e.target)) wake(); };
  const evs = ['pointermove', 'pointerdown', 'wheel', 'keydown', 'focusin'] as const;
  for (const ev of evs) document.addEventListener(ev, onAct, { capture: true, passive: true });
  arm();
  return {
    wake,
    destroy: () => { if (timer) clearTimeout(timer); for (const ev of evs) document.removeEventListener(ev, onAct, { capture: true }); },
  };
}
function makeZoom(o: ZoomOpts): Zoom {
  const zooms = new Map<string, number | null>();      // null = 맞춤(칸 폭에 맞춰 자동)
  const less = el('button', { class: 'pn-zoom-b', type: 'button', 'aria-label': '축소', title: '축소합니다 (⌘−)', text: '−' }) as HTMLButtonElement;
  const more = el('button', { class: 'pn-zoom-b', type: 'button', 'aria-label': '확대', title: '확대합니다 (⌘+)', glyph: '+' }) as HTMLButtonElement;
  const lbl = el('button', { class: 'pn-zoom-lbl', type: 'button' }) as HTMLButtonElement;
  const box = el('div', { class: 'pn-zoom', role: 'group', 'aria-label': '배율' }, less, lbl, more);
  const idle = o.fade === false ? null : fadeWhenIdle(box);
  /** 맞춤 배율 — 칸 폭 ÷ 제 크기. 1 을 넘겨 키우지는 않는다(원래보다 크게 만들면 되레 답답하다). */
  const fitZ = (): number => {
    const b = o.baseW();
    const w = o.stage.clientWidth;
    if (!(b > 0) || !(w > 0)) return 1;
    return Math.max(o.minFit ?? ZOOM_STEPS[0], Math.min(1, Math.round((w / b) * 1000) / 1000));
  };
  const eff = (): number => { const z = zooms.get(o.keyOf()); return z != null ? z : fitZ(); };
  const isFit = (): boolean => zooms.get(o.keyOf()) == null;
  const apply = (): void => {
    const fit = isFit();
    const z = eff();
    box.classList.toggle('is-fit', fit);
    lbl.textContent = (fit ? '맞춤 ' : '') + Math.round(z * 100) + '%';
    lbl.title = fit
      ? '칸 폭에 맞춰 크기를 자동으로 조절합니다. 누르면 100%로 고정합니다.'
      : '누르면 다시 칸 폭에 맞춥니다 (⌘0).';
    less.disabled = z <= ZOOM_STEPS[0] + 0.001;
    more.disabled = z >= ZOOM_STEPS[ZOOM_STEPS.length - 1] - 0.001;
    o.paint(z);
  };
  const set = (z: number | null): void => { zooms.set(o.keyOf(), z); apply(); };
  const step = (d: -1 | 1): void => {
    const cur = eff();
    const i = ZOOM_STEPS.findIndex((v) => (d > 0 ? v > cur + 0.001 : v >= cur - 0.001));
    set(d > 0
      ? (i < 0 ? ZOOM_STEPS[ZOOM_STEPS.length - 1] : ZOOM_STEPS[i])
      : (i <= 0 ? ZOOM_STEPS[0] : ZOOM_STEPS[i - 1]));
  };
  less.onclick = () => step(-1);
  more.onclick = () => step(1);
  //  가운데를 누르면 맞춤 ↔ 100% 를 오간다(브라우저에서 배율 숫자를 눌러 되돌리는 관용 그대로).
  lbl.onclick = () => set(isFit() ? 1 : null);
  // ★ 칸 폭이 바뀌면(경계 끌기·곁칸 여닫기·창 크기) 맞춤을 **다시 잰다**.
  //  ⚠ 배율을 입히면 무대 안 크기가 따라 바뀌어 관찰자가 곧바로 다시 불릴 수 있다(세로 막대가 생겼다 사라지는
  //   경우) — 폭이 **실제로 달라졌을 때만** 다시 재서 되먹임을 끊는다.
  let lastW = -1;
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    const w = o.stage.clientWidth;
    if (w === lastW) return;
    lastW = w;
    if (isFit()) apply();
  }) : null;
  ro?.observe(o.stage);
  // 단축키 — 마지막으로 만진 칸이 여기일 때만(웹 칸의 ⌘R 과 같은 규칙).
  //  ⚠ **⌘+ 는 자판에 따라 ⇧ 를 함께 누른다(⌘⇧=).** ⇧ 를 먼저 걸러 내면 확대가 영영 안 먹는다.
  let mine = false;
  const paneOf = (): HTMLElement => (o.stage.closest('.pn-pane') as HTMLElement | null) || o.stage;
  const mark = (e: Event): void => { const t = e.target; mine = t instanceof Node && paneOf().contains(t); };
  const onKey = (e: KeyboardEvent): void => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    if (!mine || box.hidden || !box.offsetParent) return;          // 다른 칸을 보고 있거나 이 칸이 접혀 있으면 내 차례가 아니다
    const k = String(e.key);
    if (k === '+' || k === '=' || e.code === 'Equal') { e.preventDefault(); step(1); return; }
    if (k === '-' || k === '_' || e.code === 'Minus') { e.preventDefault(); step(-1); return; }
    if (k === '0' || e.code === 'Digit0') { e.preventDefault(); set(null); }
  };
  document.addEventListener('pointerdown', mark, true);
  document.addEventListener('focusin', mark, true);
  window.addEventListener('keydown', onKey, true);
  return {
    el: box,
    apply,
    isFit,
    destroy: () => {
      ro?.disconnect();
      idle?.destroy();
      document.removeEventListener('pointerdown', mark, true);
      document.removeEventListener('focusin', mark, true);
      window.removeEventListener('keydown', onKey, true);
    },
  };
}

/** 웹 칸(프레임 · 원격 화면)의 메뉴 — 지금 되는 것만. 주소가 없으면 할 일이 없어 사이드바 빈 자리의 메뉴가 뜬다(#6565). */
function webMenu(u: string, o: { back: HTMLButtonElement; fwd: HTMLButtonElement; reload: () => void }): CtxResult | null {
  if (!u || u === 'about:blank') return null;
  return {
    title: u.length > 40 ? u.slice(0, 40) + '…' : u, sub: '웹',
    rows: [
      ...(o.back.disabled ? [] : [{ label: '뒤로', icon: 'chevL', run: () => o.back.click() }]),
      ...(o.fwd.disabled ? [] : [{ label: '앞으로', icon: 'chevR', run: () => o.fwd.click() }]),
      { label: '새로고침', icon: 'refresh', hint: touchOnly() ? '' : isMacPlatform() ? '⌘R' : 'Ctrl+R', run: o.reload },
      { sep: true, label: '' },
      { label: '새 창에서 열기', icon: 'window', run: () => window.open(u, '_blank', 'noopener') },
      copyLinkRow(u),
    ],
  };
}

/** 안내 대신 칸 안에서 열어 보기로 한 사이트 — 이 화면을 새로 열 때까지(#7109). */
const openHere = new Set<string>();
function webPart(ctx: PartCtx, frameOnly = false): Part {
  //  데스크톱 앱(#1829 브라우저 서피스)이면 AI 와 같이 쓰는 탭으로 그린다(#4993) — webview 는 칸 안이 아니라 브라우저 층에 산다.
  //   끼워 넣은 판(미리보기 안 라이블리)은 제외한다 — 거기엔 서피스가 없고(preload 가 없다) 탭 대장도 바깥 것이 아니다.
  if (hasBrowserSurface() && !EMBEDDED) return liveWebPart(ctx);
  //  웹 브라우저로 연 라이블리 — 그 사람의 데스크톱 앱이 켜져 있으면 그 앱 탭의 원격 화면(#4993 (A)), 아니면 아래 iframe 칸
  //   (frameOnly = 원격 화면이 «데스크톱 없음» 일 때 이 칸을 그대로 쓰려고 부른 것).
  if (!EMBEDDED && !frameOnly) return remoteWebPart(ctx, () => webPart(ctx, true));
  const root = el('div', { class: 'pn-part pn-web' });
  const KEY = WEB_URL_KEY;
  // 재우기 상태(아래 '안 보이면 재운다') — 주소를 싣는 모든 길(load·adopt·reload)이 이걸 만지므로 맨 위에 둔다.
  //  ⚠ 아래쪽에 선언하면 adopt() 가 초기화 전에 읽어 TDZ 로 죽는다.
  let hiddenSince = 0;
  let asleep = '';                               // 재우기 전에 보던 주소('' = 깨어 있음)
  //  폭 맞춤의 기준 폭 — 데스크톱 배치가 통째로 들어오는 폭이다. 이보다 좁은 칸에서는 그만큼 줄여서
  //  **가로가 잘리지 않게** 보여 준다(원준 2026-08-21: "곁칸 가로 폭을 인식해서 가로화면이 잘리지 않게").
  const FIT_BASE = 1280;
  const store = (): Record<string, string> => { try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (_) { return {}; } };
  // 주소는 **세션마다** 따로 기억한다 — 옆 세션에서 열어 둔 페이지가 이 세션 칸에 뜨면 그건 남의 화면이다(원준 2026-08-20).
  const keyOf = (): string => ctx.slotKey();
  // 주소 정규화는 web-url.ts 한 곳에서 — 우리 오리진이면 ?embed=1 을 붙여 싣는다(표를 단 판은 탭·배치·주소를
  //  기억하지도 기억되지도 않는다. 안 붙이면 같은 사이트라 localStorage 를 공유해, 칸 안 라이블리가 바깥이
  //  보던 화면을 그대로 복제한다 — 실측 2026-08-21).
  const norm = normWebUrl;
  // 데스크톱 앱(#1829)에서는 <webview> 로 그린다 — 별도 WebContents 라 X-Frame-Options 검사의 대상이 아니다.
  //  능력 감지로 가른다(UA/플랫폼 추측 금지). 없으면 종전 iframe 그대로.
  const live = hasBrowserSurface();
  const frame = (live
    ? el('webview', { class: 'pn-webframe' })
    : el('iframe', { class: 'pn-webframe', referrerpolicy: 'no-referrer-when-downgrade' })) as HTMLElement;
  const input = el('input', { class: 'pn-web-in', type: 'text', placeholder: '주소 또는 검색어 (예: docs.google.com)', 'aria-label': '주소' }) as HTMLInputElement;
  // 주소칸을 누르면 통째로 잡힌다 — 긴 주소 중간에 커서가 꽂히면 다시 치기가 번거롭다(브라우저 관용).
  input.onfocus = () => input.select();

  // ── 다닌 길 — 뒤로·앞으로의 재료 (원준 2026-08-21 요청) ────────────────────────
  //  ⚠ 앱과 웹이 할 수 있는 일이 다르다. 데스크톱 앱의 <webview> 는 **진짜 방문기록**을 가져(별도 WebContents)
  //   사이트 안에서 링크를 눌러 이동한 것까지 뒤로 간다. 브라우저의 iframe 은 남의 사이트라 그 기록을 읽을 수도
  //   조작할 수도 없다(cross-origin) — 그래서 **이 칸이 실은 주소들**만으로 길을 만든다.
  //   못 하는 것을 하는 척하지 않는다: 갈 곳이 없으면 단추를 끈다(회색), 툴팁도 그 뜻으로 갈라 적는다.
  //  길은 **세션마다 따로**다 — 곁칸 부품은 그 세션의 것이라는 규칙 그대로(memKey).
  const trails = new Map<string, { urls: string[]; at: number }>();
  const trail = (): { urls: string[]; at: number } => {
    const k = keyOf();
    let t = trails.get(k);
    if (!t) { t = { urls: [], at: -1 }; trails.set(k, t); }
    return t;
  };
  const pushTrail = (u: string): void => {
    const t = trail();
    if (t.urls[t.at] === u) return;      // 같은 주소를 다시 = 새로고침이지 이동이 아니다
    t.urls.splice(t.at + 1);             // 뒤로 간 뒤 새 곳으로 가면 앞길은 사라진다(브라우저와 같다)
    t.urls.push(u);
    t.at = t.urls.length - 1;
  };
  function showLabel(u: string): void {
    //  탭 이름 = 지금 보는 사이트(#762) — 웹 칸도 여럿 뜰 수 있으므로 「웹」 「웹」 이 되지 않게. 남의 사이트를 끼운 iframe 은 제목을
    //   읽을 수 없어 사이트 이름이다(데스크톱 앱 · 원격 브라우저 칸은 페이지 제목 — webTabName).
    ctx.setTabTitle?.(webTabName(null, u));
    ctx.setTabFavicon?.(webTabIcon(u));            // 남의 사이트 iframe 은 파비콘도 못 읽는다 — 그 사이트의 /favicon.ico
  }
  //  #7109 다른 사이트는 깨진 화면 대신 페이지 안내(web-page-card)를 세운다. 우리 화면과 «이 칸에서 열어 보기» 를 고른 사이트만 프레임에 싣는다.
  const card = live || EMBEDDED ? null : webPageCard({
    tryHere: (u) => { openHere.add(new URL(u).origin); put(u); },
    named: (title, icon) => { const u = card?.url() || ''; if (!u) return; ctx.setTabTitle?.(webTabName(title, u)); ctx.setTabFavicon?.(icon); },
  });
  const put = (u: string): void => {
    const info = !!card && needsCard(u) && !openHere.has(new URL(u).origin);
    root.classList.toggle('as-card', info);
    if (!info) { card?.hide(); frame.setAttribute('src', u); return; }
    frame.removeAttribute('src');
    card!.show(u);
  };
  /** 이 칸에 주소를 싣는 **유일한 자리** — 주소칸·기억·다닌 길·단추 상태가 한 번에 맞는다. */
  const load = (u: string, record: boolean): void => {
    asleep = '';                                 // 사람이 새 주소로 갔다 — 재우기 전 주소로 되돌릴 이유가 없어졌다
    input.value = u;
    showLabel(u);
    put(u);
    if (record) pushTrail(u);
    syncNav();
    // ⚠ 끼워 넣은 판(미리보기 프레임 안)에서는 **기억하지 않는다** — 저장소를 바깥과 공유하므로
    //  여기서 저장하면 바깥 사람이 그 세션에서 보던 주소를 덮어쓴다.
    if (EMBEDDED) return;
    const m = store(); m[keyOf()] = u;
    try { localStorage.setItem(KEY, JSON.stringify(m)); paneSyncTouch(); } catch (_) { /* noop */ }
  };
  const go = (raw?: string): void => {
    const u = norm(raw ?? input.value);
    if (!u) return;
    load(u, true);
  };
  const step = (d: -1 | 1): void => {
    if (live) {
      const v = frame as any;
      try { if (d < 0 ? v.canGoBack?.() : v.canGoForward?.()) { if (d < 0) v.goBack(); else v.goForward(); return; } } catch (_) { /* 아래 길로 */ }
    }
    const t = trail();
    const i = t.at + d;
    if (i < 0 || i >= t.urls.length) return;
    t.at = i;
    load(t.urls[i], false);              // 길 위를 걷는 것이지 새 길을 내는 게 아니다
  };
  // 지금 프레임에 실린 **그 주소를 다시** 싣는다 — go() 는 주소칸의 글자로 '가는' 것이라 뜻이 다르다.
  //  같은 주소를 src 에 그대로 넣는 것만으로는 #조각만 다른 주소에서 다시 싣지 않으므로, 남의 사이트면 빈 화면을 한 번 거친다.
  const reload = (): void => {
    if (asleep) { const u0 = asleep; asleep = ''; frame.setAttribute('src', u0); return; }   // 자고 있었다 → 깨우는 것이 곧 다시 싣기다
    if (card?.url()) { put(card.url()); return; }
    const u = frame.getAttribute('src') || norm(input.value);
    if (!u) return;
    // 프레임은 둘 중 하나다(위 live). ⚠ webview 엔 contentWindow 가 없어 iframe 길로 가면 `?.` 가 조용히 빠지고
    //  그대로 return 된다 — '다시 불러오기'가 아무 일도 안 한다(무동작은 오동작보다 찾기 어렵다, desktop 계약 테스트가 이 분기를 지킨다).
    if (live) { try { (frame as any).reload(); return; } catch (_) { /* 아래로 */ } }
    try { (frame as HTMLIFrameElement).contentWindow?.location.reload(); return; } catch (_) { /* 남의 사이트 — 안쪽에 시킬 수 없다. 아래로 */ }
    frame.setAttribute('src', 'about:blank');   // 같은 주소를 그대로 넣으면 #조각만 다른 경우 다시 싣지 않는다
    window.setTimeout(() => { if (frame.isConnected) frame.setAttribute('src', u); }, 0);
  };
  input.onkeydown = (e: KeyboardEvent) => { if (!e.isComposing && e.key === 'Enter') { e.preventDefault(); go(); } };
  // 밖에서 부른 주소 — 미리보기 칸에서 누른 것이 여기로 온다. 칸이 이미 떠 있으면 이 경로로 갈아 끼운다.
  const onOpen = (e: Event): void => { const u = (e as CustomEvent).detail?.url; if (u) go(String(u)); };
  //  ⚠ `document` 가 아니라 **이 곁칸 뿌리**에서 듣는다 — 문서에 달면 열려 있는 모든 세션 탭의 웹 칸이
  //   같은 신호를 받아 다 같이 그 주소로 갈아입는다(그리고 저마다 자기 세션 열쇠에 그걸 저장한다).
  const evtHost = ctx.paneRoot();
  evtHost.addEventListener(WEB_OPEN_EVT, onOpen);
  const openTab = el('a', { class: 'pn-web-btn ic', target: '_blank', rel: 'noopener', title: '지금 주소를 새 탭에서 엽니다.', 'aria-label': '새 탭에서 열기', href: '#' }, pnIcon('ext', 'pn-i sm')) as HTMLAnchorElement;
  openTab.onclick = (e: Event) => { const u = norm(input.value); if (!u) { e.preventDefault(); return; } openTab.href = u; };
  // 뒤로·앞으로·다시 불러오기 — 브라우저와 같은 순서·같은 자리(왼쪽 묶음). 주소칸이 그 오른쪽을 다 쓴다.
  const backBtn = el('button', { class: 'pn-web-btn ic', type: 'button', 'aria-label': '뒤로',
    title: live ? '앞 화면으로 돌아갑니다.' : '이 칸에서 앞서 열었던 주소로 돌아갑니다.',
    onclick: () => step(-1) }, pnIcon('chev', 'pn-i sm')) as HTMLButtonElement;
  backBtn.classList.add('back');
  const fwdBtn = el('button', { class: 'pn-web-btn ic', type: 'button', 'aria-label': '앞으로',
    title: live ? '뒤로 오기 전 화면으로 갑니다.' : '뒤로 오기 전에 보던 주소로 다시 갑니다.',
    onclick: () => step(1) }, pnIcon('chev', 'pn-i sm')) as HTMLButtonElement;
  // #3784 우클릭(칸 어디서나 — 프레임 안은 남의 문서라 안 온다)
  bindCtx(root, () => webMenu(frame.getAttribute('src') || input.value || '', { back: backBtn, fwd: fwdBtn, reload }));
  //  ⚠ [열기] 단추는 뺐다(원준 2026-08-21 재배치) — 주소칸에서 Enter 가 같은 일을 하고, 좁은 곁칸에서 그 자리는
  //   주소가 보이는 폭이 더 값지다. 밖으로 내보내는 [↗]는 그대로 둔다(그건 Enter 로 못 하는 일이다).
  //  배율 단추도 주소줄에서 뺐다(#762) — 무대 오른쪽 아래 알약으로 간다. 여기 있던 28px 짜리 셋은 옆
  //   [뒤로][앞으로][다시]와 생김새가 같아 배율로 읽히지 않았고, 좁은 칸에서 주소칸을 먹기까지 했다.
  const stage = el('div', { class: 'pn-webstage' }, frame, card?.el || null);
  root.append(
    el('div', { class: 'pn-web-bar' },
      el('span', { class: 'pn-web-navs' },
        backBtn, fwdBtn,
        el('button', { class: 'pn-web-btn ic', type: 'button', title: '이 칸만 다시 불러옵니다. ⌘R(윈도우는 Ctrl+R)을 눌러도 됩니다.', 'aria-label': '다시 불러오기', onclick: () => reload() }, pnIcon('undo', 'pn-i sm'))),
      input,
      openTab),
    stage,
    live ? null : el('p', { class: 'pn-web-note pn-fine', text: '빈 화면이면 그 사이트가 이 칸에서 열리지 않게 막은 것입니다. 오른쪽 [↗]를 눌러 새 탭에서 여세요. 데스크톱 앱에서는 이 칸에서 열립니다.' }));
  /** 배율을 화면에 입힌다. 앱은 <webview> 의 진짜 배율, 웹은 프레임을 넓게 잡고 줄여 그린다.
   *  ⚠ 웹(iframe)에서 폭을 그대로 두고 축소만 하면 오른쪽에 빈 자리가 생긴다 — **논리 폭을 1/배율 로 키워야**
   *   사이트가 그만큼 넓은 화면인 줄 알고 데스크톱 배치를 펴고, 그게 칸 안에 통째로 들어온다. */
  const zoom = makeZoom({
    stage,
    keyOf,
    baseW: () => FIT_BASE,
    paint: (z) => {
      if (live) {
        try { (frame as any).setZoomFactor?.(z); } catch (_) { /* 아직 안 붙었다 — dom-ready 에서 다시 건다 */ }
        frame.removeAttribute('style');
        return;
      }
      const pct = (100 / z).toFixed(4) + '%';
      frame.setAttribute('style', `width:${pct};height:${pct};transform:scale(${z});`);
    },
  });
  stage.append(zoom.el);

  /** 단추가 갈 수 있는지 — 갈 데가 없으면 끈다(눌러도 아무 일 없는 단추를 켜 두지 않는다). */
  function syncNav(): void {
    if (live) {
      const v = frame as any;
      try { backBtn.disabled = !v.canGoBack?.(); fwdBtn.disabled = !v.canGoForward?.(); return; } catch (_) { /* 아직 안 붙었다 — 아래 길로 */ }
    }
    const t = trail();
    backBtn.disabled = t.at <= 0;
    fwdBtn.disabled = t.at < 0 || t.at >= t.urls.length - 1;
  }
  // 앱의 <webview> 는 스스로도 움직인다(사이트 안 링크·리다이렉트·SPA 라우팅) — 그때마다 주소칸과 단추를 맞춘다.
  if (live) {
    const sync = (): void => {
      try { const u = (frame as any).getURL?.(); if (u && u !== 'about:blank') input.value = u; } catch (_) { /* noop */ }
      syncNav();
    };
    for (const ev of ['did-navigate', 'did-navigate-in-page', 'did-finish-load', 'dom-ready']) frame.addEventListener(ev, sync);
  }

  // 이 세션이 보던 주소로 맞춘다 — 세션을 갈아 끼우면 그 세션이 보던 페이지로 갈아입는다(아무것도 없으면 빈 칸).
  //  길도 그 세션의 것으로 바뀐다(trail 이 memKey 로 갈린다) — 옆 세션에서 다닌 길로 뒤로 가면 그게 남의 화면이다.
  function adopt(): void {
    asleep = '';                                 // 세션이 바뀌면 그 세션의 주소가 정답이다(재우기 전 주소는 남의 것)
    const u = store()[keyOf()] || '';
    showLabel(safeWebUrl(u));
    const t = trail();
    if (u && t.urls[t.at] !== u) pushTrail(u);      // 이 세션의 길이 비어 있으면 지금 주소를 첫 걸음으로
    if (u === (card?.url() || frame.getAttribute('src') || '')) { input.value = u; syncNav(); return; }
    input.value = u;
    if (u) put(u); else { card?.hide(); root.classList.remove('as-card'); frame.removeAttribute('src'); }
    syncNav();
  }
  adopt();
  zoom.apply();
  if (live) frame.addEventListener('dom-ready', () => zoom.apply());
  const offSess = ctx.onSession(() => { adopt(); zoom.apply(); });
  //  #6256 다른 기기에서 이 탭의 주소가 바뀌었다(사람이 이 창에 돌아왔다) — 그 주소로. 재운 칸은 깰 때 그 주소로 깨운다.
  //   주소칸에 치는 중이면 뺏지 않는다. 저장값은 http(s) 만 싣는다(pane-sync 머리말 ⚠).
  const offContent = ctx.onContent?.(() => {
    const u = safeWebUrl(store()[keyOf()]);
    if (!u) return;
    if (asleep) { asleep = u; input.value = u; showLabel(u); return; }
    if (document.activeElement === input) return;
    if (u !== (card?.url() || frame.getAttribute('src') || '')) adopt();
  }) ?? null;

  // ── 안 보이면 재운다 (원준 2026-08-21 신고: "웹에 뭘 띄워 놓으면 그 다음부터 랙이 걸린다") ─────────
  //  프레임 안 페이지는 **칸을 안 보고 있어도 계속 돈다** — 타이머·폴링·애니메이션·영상이 그대로 살아서
  //  같은 화면(같은 렌더러 프로세스)의 자원을 나눠 쓴다. 특히 **라이블리 자신을 띄우면 앱이 한 벌 더 도는 셈**이다
  //  (실측 2026-08-21 dev: 프리뷰를 칸에 띄우자 DOM 1,835→7,119 노드 · 이벤트 리스너 319→1,245 개,
  //   바깥과 안쪽이 같은 API 를 각자 폴링). 셸은 탭을 갈아 끼워도 이전 탭을 살려 두므로(대화 보존이 그 설계의 목적)
  //  띄워 둔 칸이 쌓일수록 그 값이 계속 붙는다.
  //  그래서 **안 보이는 동안만** 프레임을 비우고(about:blank) 다시 보일 때 그 주소로 되돌린다.
  //  ⚠ 곧바로 재우지 않는다 — 탭을 잠깐 오갈 때마다 안쪽 페이지가 다시 로드되면 그게 더 나쁘다(스크롤·입력이 날아간다).
  //   유예를 두고, 그 안에 돌아오면 아무 일도 없던 것처럼 그대로다.
  const SLEEP_AFTER_MS = 30000;
  const visible = (): boolean => !!root.isConnected && root.getClientRects().length > 0;
  const wake = (): void => {
    if (!asleep) return;
    const u = asleep;
    asleep = '';
    frame.setAttribute('src', u);                // 재우기 전 그 주소로 — 다닌 길·주소칸은 그대로였다
  };
  const sleep = (): void => {
    const u = frame.getAttribute('src') || '';
    if (!u || u === 'about:blank') return;
    asleep = u;
    frame.setAttribute('src', 'about:blank');    // 안쪽 페이지를 통째로 내린다(타이머·폴링·소켓이 함께 끊긴다)
  };
  const watch = window.setInterval(() => {
    if (visible()) { hiddenSince = 0; wake(); return; }
    if (asleep) return;
    if (!hiddenSince) { hiddenSince = Date.now(); return; }
    if (Date.now() - hiddenSince >= SLEEP_AFTER_MS) sleep();
  }, 5000);

  // ── ⌘R 은 이 칸만(원준 2026-08-20 신고: "웹을 고른 채 새로고침하면 화면 전체가 다시 실린다") ─────
  //  ⌘R 은 본디 브라우저의 것이다. 이 칸이 열려 있다는 이유만으로 늘 뺏으면 세션·자료를 보던 사람의 새로고침까지 먹는다.
  //  그래서 **마지막으로 만진 칸이 여기일 때만** 가로챈다 — 탭을 눌러 이 칸을 고른 것도 '만진' 것이다(신고된 그 상황이다).
  //  ⇧⌘R 은 일부러 두었다 — 화면 전체를 다시 싣는 탈출구가 하나는 있어야 한다.
  //  ⚠ 못 하는 것을 할 수 있는 척하지 않는다: 프레임 **안**(남의 사이트)을 누른 뒤의 ⌘R 은 그 사이트 문서로 가고
  //   우리에게 오지 않는다(cross-origin 프레임의 키 입력은 부모로 새지 않는다 — 뚫을 수 있는 문이 아니다).
  //   그 때는 주소칸을 한 번 누르고 ⌘R, 또는 왼쪽 ↺ 를 누르면 된다. 전체가 다시 실려도 이 칸 주소는 저장해 두었으니 같은 자리로 돌아온다.
  //  데스크톱 앱의 <webview>(#1829) 안쪽도 같은 한계다 — 별도 WebContents 라 그 안의 키는 우리에게 오지 않는다.
  let mine = false;
  const paneOf = (): HTMLElement => (root.closest('.pn-pane') as HTMLElement | null) || root;
  const mark = (e: Event): void => { const t = e.target; mine = t instanceof Node && paneOf().contains(t); };
  const onKey = (e: KeyboardEvent): void => {
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
    if (String(e.key).toLowerCase() !== 'r' && e.code !== 'KeyR') return;   // 한글 자판에서도 같게 — e.key 가 늘 'r' 로 오지는 않는다
    if (!mine || root.hidden || !root.offsetParent) return;                 // 다른 칸을 보고 있거나 이 칸이 접혀 있으면 내 차례가 아니다
    e.preventDefault();
    reload();
  };
  document.addEventListener('pointerdown', mark, true);
  document.addEventListener('focusin', mark, true);
  window.addEventListener('keydown', onKey, true);
  return {
    root,
    // 칸이 다시 보이면 셸이 알려 준다 — 5초 감시를 기다리지 않고 그 자리에서 깨운다.
    tick: () => { if (visible()) { hiddenSince = 0; wake(); } },
    destroy: () => {
      offSess();
      offContent?.();
      zoom.destroy();
      window.clearInterval(watch);
      evtHost.removeEventListener(WEB_OPEN_EVT, onOpen);
      document.removeEventListener('pointerdown', mark, true);
      document.removeEventListener('focusin', mark, true);
      window.removeEventListener('keydown', onKey, true);
    },
  };
}

// ══ 웹 — 데스크톱 앱: AI 와 사람이 같이 쓰는 탭 (#4993) ═══════════════════════════
//  이 칸은 **자리(stage)와 주소줄만** 갖는다. 페이지(webview)는 브라우저 층(browser-tabs.ts)에 살고, 층이 그 webview 를
//  이 자리 위에 겹쳐 맞춘다 — 사람이 다른 세션을 봐도 AI 는 그 탭에서 스크린샷·클릭을 계속할 수 있어야 하기 때문이다
//  (칸 안의 webview 는 셸이 탭을 숨기는 순간 스크린샷이 영영 멈춘다 — browser-tabs 머리말의 실측).
//  탭의 열쇠 = 이 칸의 저장 열쇠(slotKey) — 그래서 이 세션 AI 의 browser_* 툴이 여는 탭이 곧 이 칸이다.
//  배율은 setZoomFactor 가 아니라 «배치 크기 ÷ 배율 + transform» 이다(층이 매 틀 scale() 을 읽는다).
type LiveWebCtx = Pick<PartCtx, 'slotKey' | 'paneRoot' | 'onSession' | 'onContent' | 'setTabTitle' | 'setTabFavicon'> & {
  /**
   * 부탁 막대([완료] · [못 해요])가 보일 탭 — 기본은 이 칸의 탭. 가져오기 브라우저의 새 탭(메일 · 인증 링크)은 연결 화면 탭의 부탁을 보인다:
   *  메일에서 인증 번호를 찾는 동안에도 부탁 글과 단추가 남아 있어야 한다(2026-12-17 상민 «탭 바꿔도 보이게 하는 게 맞지 않냐»).
   */
  handoffKey?: () => string;
};
export function liveWebPart(ctx: LiveWebCtx, options?: DockOptions): Part {
  const root = el('div', { class: 'pn-part pn-web pn-web-live' });
  const FIT_BASE = 1280;
  let key = ctx.slotKey();
  /** 부탁 막대가 보이는 탭의 열쇠(handoffKey 머리말) — 없으면 이 칸의 탭. */
  const hoKey = (): string => ctx.handoffKey?.() || key;
  let release: (() => void) | null = null;
  /** 이 칸이 자리에 붙여 둔 탭 — 대장의 그 열쇠 탭이 이것과 다르면(없어졌다가 다시 생겼다) 다시 붙인다. */
  let docked: BTab | null = null;
  let adopting = false;
  let curZ = 1;
  const stage = el('div', { class: 'pn-webstage' });
  const input = el('input', { class: 'pn-web-in', type: 'text', placeholder: '주소 또는 검색어 (예: docs.google.com)', 'aria-label': '주소' }) as HTMLInputElement;
  input.onfocus = () => input.select();
  //  ⚠ 늘 «붙여 둔 탭» 을 쓴다 — 대장에서 탭이 없어졌다 다시 생기면(새 BTab) 그 탭은 자리가 없어 셸 뒤 투명도 1% 로 숨는다.
  //   그대로 ensureTab 만 부르면 사람이 친 주소가 안 보이는 탭에 실렸다(#4993 격리 리뷰). 다르면 여기서 다시 붙인다.
  const tab = (): BTab => {
    if (!docked || getTab(key) !== docked) adopt();
    return docked!;
  };
  /** 대화상자에 멈춘 페이지는 다른 주소로 못 간다(실측 #5883: 이동이 멈춘 채 남는다) — 떠 있던 것을 취소로 닫고 간다(브라우저 주소줄과 같다). */
  const thenGo = (t: BTab, fn: () => void): void => {
    if (!t.dialogs.length) { fn(); return; }
    void dismissDialogs(t).finally(() => { try { fn(); } catch { /* 탭이 바뀌는 중 */ } });
  };
  const go = (raw?: string): void => {
    const u = normWebUrl(raw ?? input.value);
    if (!u) return;
    if (!EMBEDDED) rememberUrl(key, u);
    const t = tab();
    if (u !== t.url) t.title = '';
    t.url = u;
    thenGo(t, () => {
      if (t.isReady) { try { t.view.loadURL(u).catch(() => { /* 실패는 did-fail-load 가 적는다 */ }); } catch { t.view.setAttribute('src', u); } }
      else t.view.setAttribute('src', u);
    });
    sync();
  };
  input.onkeydown = (e: KeyboardEvent) => { if (!e.isComposing && e.key === 'Enter') { e.preventDefault(); go(); } };
  const reload = (): void => { const t = tab(); thenGo(t, () => { try { if (t.isReady) t.view.reload(); else if (t.url) t.view.setAttribute('src', t.url); } catch { /* 아직 안 붙었다 */ } }); };
  const backBtn = el('button', { class: 'pn-web-btn ic back', type: 'button', 'aria-label': '뒤로', title: '앞 화면으로 돌아갑니다.',
    onclick: () => { const t = tab(); thenGo(t, () => { try { if (t.view.canGoBack()) t.view.goBack(); } catch { /* noop */ } }); } }, pnIcon('chev', 'pn-i sm')) as HTMLButtonElement;
  const fwdBtn = el('button', { class: 'pn-web-btn ic', type: 'button', 'aria-label': '앞으로', title: '뒤로 오기 전 화면으로 갑니다.',
    onclick: () => { const t = tab(); thenGo(t, () => { try { if (t.view.canGoForward()) t.view.goForward(); } catch { /* noop */ } }); } }, pnIcon('chev', 'pn-i sm')) as HTMLButtonElement;
  const openTab = el('a', { class: 'pn-web-btn ic', target: '_blank', rel: 'noopener', title: '지금 주소를 새 탭(시스템 브라우저)에서 엽니다.', 'aria-label': '새 탭에서 열기', href: '#' }, pnIcon('ext', 'pn-i sm')) as HTMLAnchorElement;
  openTab.onclick = (e: Event) => { const u = tab().url; if (!u) { e.preventDefault(); return; } openTab.href = u; };
  // AI 표시 — 이 탭을 AI 가 쓰고 있으면(최근 1분) 뜬다. 누르면 이 탭의 AI 조작을 멈추고, 다시 누르면 푼다.
  const aiChip = el('button', { class: 'pn-web-ai', type: 'button', hidden: true }) as HTMLButtonElement;
  aiChip.onclick = () => { const t = tab(); setPaused(t, !t.paused); sync(); toast(t.paused ? '이 탭의 AI 조작을 멈췄습니다. 다시 누르면 AI가 쓸 수 있습니다.' : 'AI가 이 탭을 다시 쓸 수 있습니다.'); };
  // 사람에게 넘기기 — AI 가 부탁한 일(로그인·인증 등)을 사람이 끝내고 [완료]를 누른다.
  //  (#6509 · 상민 2026-12-17 «못해요 누르니까 유저가 무슨 문제 겪는지 확인도 안 하고 그냥 끝내버리는 게 맞냐») [못 해요] 는 곧바로 «못 한다» 로
  //   끝내지 않는다 — 무엇이 막혔는지 하나를 고르게 하고(계정 없음 · 비밀번호 모름 · 화면 이상 · 다음에 · 직접 적기) 그 까닭을 AI 에게 함께 보낸다.
  //   AI 는 그 까닭에 맞는 다른 길(비밀번호 재설정 · 다른 로그인 단추 · 다시 열기)을 먼저 찾고, 길이 없거나 «다음에 할게요» 면 그 일만 건너뛴다.
  const hoText = el('span', { class: 'pn-web-ho-t' });
  /** 까닭을 고르는 중인 부탁 — 그 탭의 부탁이 바뀌면(새 부탁 · 걷힘) 고르기를 접는다. */
  let whyFor: object | null = null;
  const reply = (done: boolean, why?: { reason: HandoffReason; note?: string }): void => {
    const t = getTab(hoKey());   // (#6529) 막대가 보이는 부탁의 탭
    whyFor = null;
    if (t) answerHandoff(t, done, why ?? null);
    sync();
  };
  const noBtn = el('button', { class: 'pn-web-btn', type: 'button', text: '못 해요', title: '안 되는 이유를 고르면 AI가 다른 방법을 찾습니다.',
    onclick: () => { const t = getTab(hoKey()); if (!t?.handoff) return; whyFor = t.handoff; whyNote.value = ''; whyForm.hidden = true; sync(); whyFirst.focus(); } }) as HTMLButtonElement;
  const hoActs = el('span', { class: 'pn-web-ho-acts' },
    el('button', { class: 'pn-web-btn pri', type: 'button', text: '완료', title: '부탁한 일을 끝냈습니다. AI가 계속합니다.', onclick: () => reply(true) }), noBtn);
  const whyNote = el('input', { class: 'pn-web-why-in', type: 'text', maxlength: String(HANDOFF_NOTE_MAX), placeholder: '안 되는 부분을 적어 주세요', 'aria-label': '안 되는 부분 적기' }) as HTMLInputElement;
  const whySend = el('button', { class: 'pn-web-btn pri', type: 'button', text: '보내기',
    onclick: () => { const n = whyNote.value.trim(); if (!n) { whyNote.focus(); return; } reply(false, { reason: 'other', note: n }); } }) as HTMLButtonElement;
  const whyBack = (): void => { whyFor = null; sync(); noBtn.focus(); };
  whyNote.onkeydown = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') { e.preventDefault(); whySend.click(); } else if (e.key === 'Escape') { e.preventDefault(); whyBack(); }
  };
  const whyForm = el('span', { class: 'pn-web-why-form', hidden: true }, whyNote, whySend);
  const whyChips = HANDOFF_REASONS.map((r) => el('button', { class: 'pn-web-btn', type: 'button', 'data-why': r.id, text: r.label, onclick: () => reply(false, { reason: r.id }) }) as HTMLButtonElement);
  const whyFirst = whyChips[0]!;
  const whyActs = el('span', { class: 'pn-web-ho-acts pn-web-why', role: 'group', 'aria-label': '어떤 부분이 안 되나요?', hidden: true,
    onkeydown: (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); whyBack(); } } },
    ...whyChips,
    el('button', { class: 'pn-web-btn', type: 'button', 'data-why': 'other', text: '직접 적기', onclick: () => { whyForm.hidden = false; whyNote.focus(); } }),
    el('button', { class: 'pn-web-btn ghost', type: 'button', text: '돌아가기', title: '‘완료’와 ‘못 해요’가 있는 화면으로 돌아갑니다.', onclick: () => whyBack() }));
  const handoffBar = el('div', { class: 'pn-web-handoff', role: 'status', hidden: true },
    el('span', { class: 'pn-web-ho-h', text: '내 차례' }), hoText, hoActs, whyActs, whyForm);
  // 페이지 대화상자(#5883) — 페이지가 띄운 alert·confirm·prompt 를 앱 창 전체를 막는 시스템 창 대신 **이 탭 위에만** 그린다(데스크톱이 넘겨준다).
  //  떠 있는 동안 페이지는 멈춰 있다 — 판이 탭 전체를 덮어 페이지를 누르지 못하게 한다(시스템 창과 같은 뜻). AI 도 browser_dialog 로 같은 창에 답한다.
  const dlgHead = el('p', { class: 'pn-web-dlg-h' });
  const dlgMsg = el('p', { class: 'pn-web-dlg-m' });
  const dlgIn = el('input', { class: 'pn-web-dlg-in', type: 'text', 'aria-label': '페이지가 묻는 값' }) as HTMLInputElement;
  const dlgNo = el('button', { class: 'pn-web-btn', type: 'button', text: '취소' }) as HTMLButtonElement;
  const dlgOk = el('button', { class: 'pn-web-btn pri', type: 'button', text: '확인' }) as HTMLButtonElement;
  const dlgCard = el('div', { class: 'pn-web-dlg-card', role: 'alertdialog', 'aria-modal': 'true' },
    dlgHead, dlgMsg, dlgIn, el('div', { class: 'pn-web-dlg-acts' }, dlgNo, dlgOk));
  const dlg = el('div', { class: 'pn-web-dlg', hidden: true }, dlgCard);
  let dlgShown = '';   // 지금 그린 대화상자 id — 같은 것을 다시 그리며 사람이 고치던 입력칸을 덮지 않게
  let dlgFocus = false;   // 대화상자가 그 탭의 초점을 가져왔다 — 답한 뒤 탭에 돌려준다(사람이 치던 페이지로)
  const dlgAnswer = (accept: boolean): void => {
    const t = getTab(key);
    const d = t?.dialogs[0];
    if (!t || !d) return;
    dlgOk.disabled = true; dlgNo.disabled = true;
    void answerDialog(t, accept, d.kind === 'prompt' && accept ? dlgIn.value : undefined)
      .catch(() => { toast('이미 닫힌 창입니다. AI가 먼저 답했거나 페이지가 바뀌었습니다.'); })
      .finally(() => { dlgOk.disabled = false; dlgNo.disabled = false; sync(); });
  };
  dlgOk.onclick = () => dlgAnswer(true);
  dlgNo.onclick = () => dlgAnswer(false);
  dlgCard.onkeydown = (e: KeyboardEvent) => {
    const a = dialogKeyAction(e.key, {
      onButton: e.target instanceof HTMLButtonElement, composing: e.isComposing, kind: getTab(key)?.dialogs[0]?.kind || 'alert',
    });
    if (!a) return;   // 단추 위 Enter 는 그 단추의 누르기에 맡긴다([취소]에서 Enter = 취소)
    e.preventDefault();
    dlgAnswer(a === 'accept');
  };
  const empty = el('div', { class: 'pn-web-empty' },
    el('p', { class: 'pn-web-empty-h', text: '주소를 입력하면 이 칸에서 열립니다.' }),
    el('p', { class: 'pn-web-empty-p', text: options?.temporary ? '메일에서 인증을 마친 뒤 연결 화면 탭으로 돌아가세요.' : '이 세션의 AI도 이 탭을 같이 씁니다. 사이트에 로그인해 두면 AI가 그 로그인으로 일합니다.' }));
  bindCtx(root, () => webMenu(tab().url || input.value || '', { back: backBtn, fwd: fwdBtn, reload }));
  root.append(
    el('div', { class: 'pn-web-bar' },
      el('span', { class: 'pn-web-navs' }, backBtn, fwdBtn,
        el('button', { class: 'pn-web-btn ic', type: 'button', title: '이 칸만 다시 불러옵니다. ⌘R(윈도우는 Ctrl+R)을 눌러도 됩니다.', 'aria-label': '다시 불러오기', onclick: () => reload() }, pnIcon('undo', 'pn-i sm'))),
      input, aiChip, openTab),
    handoffBar,
    stage);
  const zoom = makeZoom({ stage, keyOf: () => key, baseW: () => FIT_BASE, paint: (z) => { curZ = z; } });

  /** 주소줄·단추·AI 표시·부탁 막대를 탭의 지금 상태에 맞춘다. */
  function sync(): void {
    const t = getTab(key);
    if (!t) return;
    if (document.activeElement !== input) input.value = t.url || '';
    ctx.setTabTitle?.(webTabName(t.title, t.url));   // 페이지 제목(page-title-updated) — 모르면 사이트 이름
    ctx.setTabFavicon?.(webTabIcon(t.url, t.favicon));   // 페이지가 알린 파비콘(page-favicon-updated) — 모르면 사이트의 /favicon.ico
    try { backBtn.disabled = !t.view.canGoBack(); fwdBtn.disabled = !t.view.canGoForward(); } catch (_) { backBtn.disabled = true; fwdBtn.disabled = true; }
    const aiRecent = t.aiBusy > 0 || (t.aiAt > 0 && Date.now() - t.aiAt < 60_000);
    aiChip.hidden = !aiRecent && !t.paused;
    aiChip.classList.toggle('busy', t.aiBusy > 0);
    aiChip.classList.toggle('paused', t.paused);
    aiChip.textContent = t.paused ? 'AI 멈춤' : (t.aiBusy > 0 ? 'AI 조작 중' : 'AI');
    aiChip.title = t.paused ? 'AI 조작을 멈춰 두었습니다. 누르면 AI가 다시 쓸 수 있습니다.' : 'AI가 이 탭을 쓰고 있습니다. 누르면 AI 조작을 멈춥니다. 사람은 계속 쓸 수 있습니다.';
    //  (#6529) 새 탭 칸은 부탁이 걸린 탭(handoffKey)의 부탁을 보인다 — 그 칸에서 누른 답이 그 부탁의 답이다.
    const ho = (hoKey() === key ? t : getTab(hoKey()))?.handoff ?? null;
    handoffBar.hidden = !ho;
    //  (#6509) 까닭 고르기는 그 부탁에만 선다 — 부탁이 바뀌거나 걷히면 접는다(새 부탁에 옛 고르기가 남지 않게).
    if (whyFor && whyFor !== ho) whyFor = null;
    const askingWhy = !!ho && whyFor === ho;
    hoActs.hidden = askingWhy;
    whyActs.hidden = !askingWhy;
    if (!askingWhy) whyForm.hidden = true;
    hoText.textContent = !ho ? '' : askingWhy ? HANDOFF_WHY_ASK : ho.message;
    empty.hidden = !!t.url;
    const d = t.dialogs[0];
    dlg.hidden = !d;
    if (!d) {
      dlgShown = '';
      //  대화상자가 그 탭의 초점을 가져왔었다 — 누가 답했든(사람 · AI) 닫히면 초점을 그 탭에 돌려준다. 초점이 이미 다른 데로 갔으면(사람이
      //   다른 칸을 눌렀다) 건드리지 않는다 — 숨은 카드 · 빈 자리에 남아 있을 때만.
      if (dlgFocus) {
        dlgFocus = false;
        const ae = document.activeElement;
        if (!ae || ae === document.body || dlg.contains(ae)) { try { t.view.focus(); } catch { /* 탭이 닫혔다 */ } }
      }
      return;
    }
    if (dlgShown === d.id) return;
    dlgShown = d.id;
    dlgHead.textContent = dialogHeadText(d);
    dlgMsg.textContent = d.message || '(페이지가 글 없이 띄운 창입니다)';
    dlgIn.hidden = d.kind !== 'prompt';
    dlgIn.value = d.kind === 'prompt' ? d.defaultText : '';
    dlgNo.hidden = d.kind === 'alert';
    //  사람이 그 페이지에서 일하던 중이면(초점이 그 탭) 대화상자로 초점을 옮긴다 — 아니면 사람이 다른 데서 치던 글을 뺏지 않는다(#5577).
    if (document.activeElement === t.view) { dlgFocus = true; (d.kind === 'prompt' ? dlgIn : dlgOk).focus(); }
  }
  /** 이 칸이 보여 줄 탭을 지금 세션의 것으로 — 자리를 다시 쥐고, 배율 알약·빈 안내를 그 탭의 겹침 판으로 옮긴다. */
  function adopt(): void {
    if (adopting) return;   // ensureTab 이 내는 'tabs' 신호가 여기로 되돌아오는 것을 막는다
    adopting = true;
    try {
      key = ctx.slotKey();
      if (release) { release(); release = null; }
      const t = ensureTab(key);
      release = dockTab(key, stage, () => curZ, options);
      docked = t;
      //  알약·안내는 webview 위에 떠야 한다 — 칸 안 요소는 층의 webview 를 이길 수 없어(쌓임 맥락이 다르다) 겹침 판에 싣는다.
      t.overlay.append(zoom.el, empty, dlg);
      zoom.apply();
    } finally { adopting = false; }
    sync();
  }
  adopt();
  const offSess = ctx.onSession(() => adopt());
  //  #6256 다른 기기에서 이 탭의 주소가 바뀌었다(사람이 이 창에 돌아왔다) — 그 주소로. 재운 탭은 깰 때 그 주소로.
  //   ⚠ AI 가 이 탭을 쓰고 있거나(조작 중 · 1분 안) 사람에게 넘긴 일 · 페이지 대화상자가 걸려 있으면 옮기지 않는다 — 그 일의 페이지를 뺏는다.
  //   주소칸에 치는 중이어도 뺏지 않는다. 저장값은 http(s) 만 싣는다(pane-sync 머리말 ⚠).
  const offContent = ctx.onContent?.(() => {
    const u = safeWebUrl(storedUrls()[key]);
    const t = getTab(key);
    if (!u || !t || u === t.url) return;
    if (t.aiBusy > 0 || (t.aiAt > 0 && Date.now() - t.aiAt < 60_000) || t.handoff || t.dialogs.length) return;
    if (t.asleep) { t.asleep = u; t.url = u; t.title = ''; t.favicon = null; sync(); return; }
    if (document.activeElement === input) return;
    go(u);
  }) ?? null;
  //  탭 목록이 바뀌면(만들기·없애기) 내 탭이 아직 그 탭인지 본다 — 없어졌거나 갈렸으면 다시 붙인다(빈 자리로 남지 않게).
  const offTabs = onTabEvent((ev) => {
    //  남의 탭 부탁을 보이는 칸(handoffKey)은 부탁이 뜨고 걷힐 때마다 · 탭이 생기고 없어질 때마다 다시 맞춘다 — 부탁이 그 세션의 다른 탭으로
    //   옮겨 가거나(둘째 탭의 로그인) 탭째 없어지며 끝날 수 있다(destroyTab 은 'handoff' 없이 'tabs' 만 알린다).
    if (ev.type === 'tabs') { if (!adopting && getTab(key) !== docked) adopt(); else if (ctx.handoffKey) sync(); return; }
    if (ctx.handoffKey && ev.type === 'handoff') { sync(); return; }
    if ('key' in ev && ev.key === key && ev.type !== 'reveal') sync();
  });
  const aiTimer = window.setInterval(() => { const t = getTab(key); if (t && t.aiAt) sync(); }, 5_000);   // AI 표시가 1분 뒤 저절로 꺼지게
  // ⌘R 은 이 칸만 — 마지막으로 만진 칸이 여기일 때(옛 웹 칸과 같은 규칙). webview 안을 누른 뒤의 키는 게스트 몫이라 여기 안 온다.
  let mine = false;
  const paneOf = (): HTMLElement => (root.closest('.pn-pane') as HTMLElement | null) || root;
  const mark = (e: Event): void => { const t = e.target; mine = t instanceof Node && paneOf().contains(t); };
  const onKey = (e: KeyboardEvent): void => {
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
    if (String(e.key).toLowerCase() !== 'r' && e.code !== 'KeyR') return;
    if (!mine || root.hidden || !root.offsetParent) return;
    e.preventDefault();
    reload();
  };
  document.addEventListener('pointerdown', mark, true);
  document.addEventListener('focusin', mark, true);
  window.addEventListener('keydown', onKey, true);
  // 밖에서 부른 주소(미리보기 칸 → 이 칸) — 옛 웹 칸과 같은 신호를 받는다.
  const onOpen = (e: Event): void => { const u = (e as CustomEvent).detail?.url; if (u) go(String(u)); };
  const evtHost = ctx.paneRoot();
  evtHost.addEventListener(WEB_OPEN_EVT, onOpen);
  return {
    root,
    tick: () => sync(),
    destroy: () => {
      offSess(); offTabs(); offContent?.();
      window.clearInterval(aiTimer);
      if (release) { release(); release = null; }
      zoom.destroy();
      zoom.el.remove();
      empty.remove();
      dlg.remove();
      evtHost.removeEventListener(WEB_OPEN_EVT, onOpen);
      document.removeEventListener('pointerdown', mark, true);
      document.removeEventListener('focusin', mark, true);
      window.removeEventListener('keydown', onKey, true);
    },
  };
}

// ══ 뷰어 — 자료의 파일을 이 칸에 띄워 본다 (#1819) ══════════════════════════════
//  이름이 '파일 편집'이었을 땐 무엇을 하는 칸인지 이름에서 안 읽혔고(원준 2026-08-20 "뭔지 감이 안 온다"),
//  실제로 고칠 수 있는 형식은 글 파일뿐이라 이름이 하는 약속이 대부분 거짓이었다. **보는 것**으로 좁힌다.
//
//  파일 고르기는 드롭다운이 아니다 — 드롭다운은 200개를 한 줄 구멍으로 보게 하고, 이름만 있고 종류·시각이
//  없어 "그 파일이 어느 거였는지" 못 고른다(원준 신고). 대신 **자료 목록을 그대로 칸에 편다**: 검색 + 최근 먼저 +
//  종류·크기·시각. 파일을 고르면 그 자리에서 미리보기로 바뀌고, [← 자료]로 목록에 돌아온다.
//
//  올리기도 이 칸에서 한다(원준 2026-08-21) — 보려는 파일이 아직 자료에 없으면 [자료] 칸을 따로 띄워 올리고
//  다시 돌아와야 했다. 올린 파일은 **자료와 같은 곳**(프로젝트 공유 폴더)에 그대로 저장된다 — 뷰어만의 사본이나
//  보관함 같은 건 만들지 않는다. 그래서 올리는 즉시 자료 칸에도 뜨고, 이 프로젝트의 세션들도 곧바로 참고한다.
//  올린 뒤엔 그 파일을 이 칸이 바로 펴 준다(올린 이유는 보려는 것이다).
type FlatFile = { path: string; size: number; mtime: number };   // 뷰어는 폴더를 다루지 않는다 — 평평한 매니페스트 한 줄
function viewerPart(ctx: PartCtx): Part {
  const root = el('div', { class: 'pn-part pn-ed' });
  const KEY = ED_PATH_KEY;
  const bar = el('div', { class: 'pn-ed-bar' });
  const body = el('div', { class: 'pn-ed-body' });
  //  무대 — 펴 놓은 것이 서는 자리(넘치면 여기서 구른다). 배율 알약은 무대 **밖**(body)에 붙인다:
  //  안에 두면 내용과 함께 굴러가 자리를 지키지 못한다.
  const stage = el('div', { class: 'pn-ed-stage' });
  body.append(stage);
  root.append(bar, body);
  //  ★ 배율 (#762, 원준 2026-09-04) — 펴 놓은 것마다 '제 크기'가 다르다: 그림·영상은 제 픽셀, PDF 는
  //   종이 한 장, 시안은 데스크톱 폭. 그 크기와 칸 폭의 비가 맞춤이고, **칸 폭이 바뀌면 다시 잰다**.
  const PDF_BASE = 820;     // A4·레터 한 장의 가로(96dpi) — 이 폭이면 종이가 통째로 들어온다
  const PAGE_BASE = 1280;   // 시안(HTML)은 데스크톱 배치가 펴지는 폭 — 웹 칸과 같은 기준
  type Shown = { node: HTMLElement; mode: 'px' | 'scale'; baseW: () => number };
  let shown: Shown | null = null;
  let pdf: PdfPages | null = null;   // 우리가 그린 PDF(휴대폰) — 다른 것이 서면 그린 장을 비운다
  let pdfRun = 0;   // 여는 동안 파일이 바뀌었거나 이 칸이 닫혔으면 늦게 온 것을 버린다
  const dropPdf = (keep?: HTMLElement): void => { if (pdf && pdf.node !== keep) { pdf.destroy(); pdf = null; } };
  const zoom = makeZoom({
    stage,
    fade: false,
    keyOf: () => ctx.slotKey(),
    baseW: () => (shown ? shown.baseW() : 0),
    minFit: 0.05,   // 아주 큰 그림도 일단 칸에 담기게 — 자세히 볼 사람은 [+] 로 키운다
    paint: (z) => {
      const s2 = shown;
      if (!s2) return;
      if (s2.mode === 'px') {
        //  그림·영상 — **가로를 정하면 세로는 따라온다**. 종전(object-fit: contain)은 칸의 **세로**에 걸려
        //  가로를 넓혀도 크기가 그대로였다(원준 신고). 폭으로 재면 칸 폭에 정확히 비례한다.
        //  ⚠ 올림이 아니라 **내림** — 맞춤에서 1px 이라도 넘치면 가로 막대가 생겨 '맞춤인데 넘친다'가 된다.
        const b = s2.baseW();
        //  PDF 는 여러 장이라 폭이 바뀌면 보던 장이 밀려난다 — 굴린 자리를 비율로 지킨다(#7089).
        const at = pdf && pdf.node === s2.node && stage.scrollHeight > 0 ? stage.scrollTop / stage.scrollHeight : 0;
        s2.node.style.width = b > 0 ? Math.max(1, Math.floor(b * z)) + 'px' : '100%';
        s2.node.style.height = 'auto';
        if (at) stage.scrollTop = at * stage.scrollHeight;
        return;
      }
      //  프레임·글 — 논리 폭을 1/배율 로 키우고 그만큼 줄여 그린다(웹 칸과 같은 방법). PDF 는 제 뷰어가
      //  그 논리 폭에 종이를 맞추므로, 줄인 결과가 곧 '칸 폭에 맞춘 종이'다.
      const pct = (100 / z).toFixed(4) + '%';
      s2.node.style.width = pct;
      if (s2.node instanceof HTMLIFrameElement) s2.node.style.height = pct;
      s2.node.style.transform = z === 1 ? '' : 'scale(' + z + ')';
    },
  });
  //  #6629 같은 폴더의 앞·뒤 파일로 넘기기(아래 «파일 넘기기»). 배율 알약과 한 줄에 선다 — 좁으면 두 줄로 꺾인다.
  const prevBtn = el('button', { class: 'pn-zoom-b', type: 'button', 'aria-label': '이전 파일', onclick: () => step(-1) }, pnIcon('chevL', 'pn-i sm')) as HTMLButtonElement;
  const nextBtn = el('button', { class: 'pn-zoom-b', type: 'button', 'aria-label': '다음 파일', onclick: () => step(1) }, pnIcon('chevR', 'pn-i sm')) as HTMLButtonElement;
  const flipLbl = el('span', { class: 'pn-flip-lbl' });
  const flip = el('div', { class: 'pn-zoom pn-flip', role: 'group', 'aria-label': '같은 폴더의 파일 넘기기', hidden: true }, prevBtn, flipLbl, nextBtn);
  const foot = el('div', { class: 'pn-ed-foot' }, flip, zoom.el);
  body.append(foot);
  const footIdle = fadeWhenIdle(foot);
  //  ── 문서만 크게 보기(#7089, 원준 2026-12-30 «그 문서만 뷰어 전체화면으로») ─────────────────────────────
  //   좁은 폭(휴대폰 · 펼친 접는 아이폰 · 태블릿)의 단추다 — 넓은 폭은 곁칸 경계를 끌어 넓힌다(보이기는 CSS 가 정한다).
  //   켜져 있는 동안 막대가 없으므로, 막대가 있어야 할 일(고치기 · 빈 화면)이 시작되거나 이 탭이 가려지면 스스로 돌아간다.
  let full = false;
  const fullBtn = el('button', { class: 'pn-web-btn ic pn-ed-full', type: 'button', title: '이 문서만 화면 가득 봅니다', 'aria-label': '문서만 크게 보기',
    onclick: () => enterFull() }, pnIcon('expand', 'pn-i sm')) as HTMLButtonElement;
  const fullExit = el('button', { class: 'pn-ed-exit', type: 'button', title: '원래 크기로 돌아갑니다', 'aria-label': '크게 보기 닫기',
    onclick: () => leaveFull() }, pnIcon('x', 'pn-i')) as HTMLButtonElement;
  body.append(fullExit);
  const covered = new MutationObserver(() => { if (root.hidden) leaveFull(); });
  const leaveFull = (): void => { if (full) exitDocFull(); };
  const enterFull = (): void => {
    const pane = root.closest('.pn-pane') as HTMLElement | null;
    if (!pane || full) return;
    enterDocFull(pane, () => {
      full = false;
      covered.disconnect();
      if (fullBtn.isConnected && !root.hidden) fullBtn.focus({ preventScroll: true });
    });
    full = true;
    covered.observe(root, { attributes: true, attributeFilter: ['hidden'] });
    footIdle.wake();
    fullExit.focus({ preventScroll: true });
  };
  //  다른 파일이 서면 맨 위부터 — 넘기는 동안 앞 그림을 잠깐 남겨 두므로(open) 굴린 자리도 따라 남는다.
  let drawnAt = '';
  const fromTop = (): void => { const at = srcKey() + '|' + path; if (at !== drawnAt) { drawnAt = at; stage.scrollTo(0, 0); } };
  /** 무대에 **배율이 걸리는 것**을 세운다 — 무엇을 세웠는지(제 크기·재는 법)를 배율이 알아야 한다. */
  const show = (node: HTMLElement, mode: 'px' | 'scale', baseW: () => number): void => {
    dropPdf(node);
    shown = { node, mode, baseW };
    stage.classList.toggle('frame', node instanceof HTMLIFrameElement);
    stage.classList.remove('list', 'edit');
    stage.replaceChildren(node);
    fromTop();
    zoom.el.hidden = false;
    zoom.apply();
  };
  /** 배율이 뜻 없는 것(목록·안내·오류)을 세운다 — 알약은 숨긴다(눌러도 아무 일 없는 단추를 켜 두지 않는다). */
  const showPlain = (node: HTMLElement, isList = false): void => {
    dropPdf();
    shown = null;
    stage.classList.toggle('list', isList);
    stage.classList.remove('frame', 'edit');
    stage.replaceChildren(node);
    fromTop();
    zoom.el.hidden = true;
  };
  /** 글칸을 세운다 — 무대를 통째로 쓰고 제가 구른다(배율은 뜻이 없다: 글은 칸 폭에 맞춰 흐른다). */
  const showEdit = (node: HTMLElement): void => {
    leaveFull();   // [저장]은 막대에 있다
    dropPdf();
    shown = null;
    stage.classList.remove('list', 'frame');
    stage.classList.add('edit');
    stage.replaceChildren(node);
    zoom.el.hidden = true;
  };
  let list: FlatFile[] = [];
  let path = '';
  // #3784 우클릭 — 막대의 단추(고치기 · 내려받기)와 같은 일에 복사를 더한다. 펴 놓은 것이 없으면 사이드바 빈 자리의 메뉴가 뜬다(#6565).
  bindCtx(root, () => {
    if (!path) return null;
    const at = path;
    //  자료 보기 주소(#/f) — 세션 안 파일은 그런 주소가 없어 링크 행이 없다.
    const link = src ? (src.root ? '#/f?root=' + encodeURIComponent(src.root) + '&path=' + encodeURIComponent(at) : '')
      : ctx.id > 0 ? '#/f?root=shared&path=' + encodeURIComponent('project/' + ctx.id + '/' + at) : '';
    return {
      title: base(at), sub: at,
      rows: [
        ...(ed ? [] : [{ label: '새로고침', icon: 'refresh', run: () => void open(at, true, true) }]),   // 고치는 중에는 쓰던 글이 화면에서 사라진다
        ...(canEdit(at) && !ed ? [{ label: '고치기', icon: 'pencil', run: () => void beginEdit() }] : []),
        { label: '내려받기', icon: 'download', run: () => void authDownload(fileUrl(at) + '&download=1', base(at)) },
        { sep: true, label: '' },
        copyRow('경로 복사', at, '경로를 복사했습니다'),
        ...(link ? [copyLinkRow(link)] : []),
      ],
    };
  });
  //  살아 있는 미리보기(아래) — open() 이 읽으므로 **그보다 앞에** 선언한다(마운트 중 TDZ 사고의 재발 방지).
  let shownStamp = '';          // 지금 그려 둔 파일의 도장(수정 시각:크기) — '' 이면 비교할 것이 없다(빈 화면·아직 여는 중)
  let opening = '';             // 지금 받는 중인 경로 — 같은 경로를 겹쳐 받지 않는다(#4135 리뷰: 갓 만든 뷰어는 기억으로 한 번, 셸 신호로 또 한 번 open 에 와서 두 번 받았다)
  let unbridge: () => void = () => {};   // #4075 — 지금 떠 있는 시안 프레임의 검토 다리를 떼는 손잡이(다른 파일을 펼 때 뗀다)
  let checking = false;
  //  ── 고치기 (#762, 원준 2026-09-05: "뷰어 안에서 편집 버튼 누르면 편집도 가능하게") ────────────
  //   보는 화면이 곧 고치는 화면이다 — 시안 한 줄 고치자고 자료에서 내려받아 다른 앱에서 열고 다시 올릴 일이 아니다.
  //   글(md·txt·csv·코드)과 시안(html)만 연다. 그림·PDF·영상은 브라우저가 고칠 수 있는 물건이 아니다.
  //  ⚠ **잘린 글은 절대 저장하지 않는다.** 보기(open)는 400KB 에서 잘라 그리는데 그 버퍼를 저장하면 뒷부분이
  //   통째로 날아간다 — 그래서 고치기는 원문을 **따로 다시 받고**, 이 상한을 넘으면 아예 열지 않는다.
  const EDIT_MAX = 1_000_000;
  //  ── 출처 (#4088 후속, 2026-09-23) — 기본은 프로젝트 자료. 세션 폴더의 파일(타임라인 산출물·세션 파일 칸)이면 src 가 서고
  //   세션 파일 API 로 읽는다. 그 파일은 **보기·내려받기만** — 고치기·올리기·살아 있는 미리보기는 프로젝트 자료의 것이다
  //   (세션 API 엔 도장 헤더가 없고 HEAD 가 몸통까지 흘린다). 뷰어는 세션 경로를 기억하지 않는다 — 다시 열면 자료 경로로 읽혀 «못 읽었어요» 가 된다.
  //   그 프로젝트 사본(alt)이 있으면 셸이 **그 경로**로 기억해 둔다(#5577 openViewerAt memPath) — 다시 열면 사본을 편다.
  //  alt = 그 파일의 **프로젝트 자료 경로**(세션 폴더가 이 프로젝트 폴더 안일 때 — 셸 openOut 이 실어 보낸다, #5869).
  //   세션 폴더를 못 읽으면(세션이 끝났다 · 다시 이어 번호가 바뀌었다 · 노드가 답이 없다) 그 사본으로 넘어간다.
  //  root = 이 곁칸 프로젝트 밖의 파일(남의 프로젝트 · 공유 폴더 · 개인 · 앱 폴더)을 그 자리에서 직접 읽는다 — 자료 보기 화면(#/f)과 같은
  //   브라우즈 API · 같은 판정(원준 2026-12-06 «앱 안 앱»: 종전엔 웹 칸에 자료 보기 화면을 통째로 실었다). 그때 sid 는 비고 path 는 root 기준이다.
  //   세션 파일과 같이 **보기 · 내려받기만** 하고 기억하지 않는다.
  type SessSrc = { sid: string; node: string | null; alt?: string | null; root?: string | null };
  let src: SessSrc | null = null;
  const srcKey = (): string => (src ? (src.root ? 'f:' + src.root : 'sess:' + src.sid) : 'p' + ctx.id);
  let shownSrc = '';            // 지금 그려 둔 것의 출처 — 같은 경로라도 출처가 다르면 다시 그린다
  const canEdit = (p2: string): boolean => { if (src) return false; const k = kindOf(p2).kind; return k === 'text' || k === 'page'; };
  //  mark = **막대에 지금 그려 둔** 저장 상태. 이 값을 안 두고 «바뀌었나»만 보면, 저장한 뒤 다시 고칠 때
  //   점이 안 켜진다(그 자리가 이미 '고친 상태'였으므로 전환이 없다 — dev 실화면에서 잡은 것).
  let ed: { ta: HTMLTextAreaElement; saved: string; stamp: string; mark: boolean } | null = null;
  const dirty = (): boolean => !!ed && ed.ta.value !== ed.saved;
  //  덮어쓰기 판정에 쓰는 **실제로 있는 것 전부**(list 는 휴지통·잡동사니를 걸러 낸 화면용이라 이름 자리를 놓친다).
  let taken = new Set<string>();
  const urls: string[] = [];
  const fileUrl = (p2: string): string => (src && src.root
    ? apiUrl('/api/ui/terminal/browse/file?root=' + encodeURIComponent(src.root) + '&path=' + encodeURIComponent(p2))
    : src
    ? apiUrl('/api/ui/terminal/sessions/' + encodeURIComponent(src.sid) + '/file?path=' + encodeURIComponent(p2) + (src.node ? '&node=' + encodeURIComponent(src.node) : ''))
    : apiUrl('/api/ui/v6/projects/' + ctx.id + '/file?path=' + encodeURIComponent(p2)));
  // 무엇을 열어 두었나도 **세션마다** 따로 — 자료(파일 자체)는 프로젝트 공용이지만, '내가 지금 뭘 펴 놨나'는 내 세션의 것이다.
  const remember = (p2: string): void => {
    if (EMBEDDED) return;   // 끼워 넣은 판 — 바깥 사람이 펴 둔 파일을 덮어쓰지 않는다
    try { const m = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; if (m[ctx.slotKey()] === p2) return; m[ctx.slotKey()] = p2; localStorage.setItem(KEY, JSON.stringify(m)); paneSyncTouch(); } catch (_) { /* noop */ }
  };
  const remembered = (): string => {
    try { return (JSON.parse(localStorage.getItem(KEY) || '{}') || {})[ctx.slotKey()] || ''; } catch (_) { return ''; }
  };

  async function loadList(): Promise<void> {
    if (!(ctx.id > 0)) { list = []; taken = new Set(); return; }   // 프로젝트 없는 화면 — 자료 목록이 없다(세션 파일은 신호로만 온다)
    const m: any = await api('/api/ui/v6/projects/' + ctx.id + '/shared/manifest').catch(() => null);
    const all = (((m && m.files) || []) as any[])
      .map((f) => ({ path: String(f.path), size: Number(f.size || 0), mtime: Number(f.mtime || 0) }));
    taken = new Set(all.map((f) => f.path));
    list = all
      .filter((f) => !f.path.startsWith(TRASH_DIR + '/') && !NOISE_RE.test('/' + f.path))
      .sort((a, b) => b.mtime - a.mtime);
  }

  // ── 올리기 — 받는 곳은 자료 칸과 **같은 API**(프로젝트 공유 폴더)다 ────────────
  //  폴더는 이 칸이 다루지 않지만, 끌어다 놓은 폴더는 그대로 받아 자료에 구조째 넣는다(막을 이유가 없다).
  //  뷰어는 평평한 목록이라 그 안의 파일들이 한 줄씩 보인다.
  const upIn = el('input', { type: 'file', multiple: 'true', hidden: true }) as HTMLInputElement;
  upIn.addEventListener('change', () => { const picked = upFromInput(upIn); upIn.value = ''; void upload(picked); });
  root.append(upIn);
  const UP_TITLE = '컴퓨터에서 파일을 고릅니다. 자료에 저장되고 이 칸에서 바로 열립니다';
  /** 올리기 버튼. 목록에선 글자까지, 파일을 보는 중인 좁은 바에선 아이콘만(할 수 있는 일은 같다). */
  const upBtn = (withText: boolean): HTMLElement => el('button', {
    class: 'pn-web-btn', type: 'button', title: UP_TITLE, 'aria-label': '파일 올리기', onclick: () => upIn.click(),
  }, pnIcon('up', 'pn-i sm'), ...(withText ? [el('span', { text: '올리기' })] : []));

  async function upload(items: UpItem[], emptyDirs: string[] = []): Promise<void> {
    if (!items.length && !emptyDirs.length) return;
    if (!(ctx.id > 0)) { toast('이 화면에는 프로젝트 폴더가 없어 파일을 저장할 수 없습니다.', true); return; }
    //  같은 이름이 이미 있으면 **묻고 나서** 덮는다 — 자료는 이 프로젝트의 모든 세션이 읽는 공용물이라
    //  조용히 갈아 끼우면 남의 근거가 소리 없이 바뀐다. 목록은 이때만 읽는다(#4135 — 뷰어는 목록을 그리지 않으므로 틱마다 안 받는다).
    await loadList();
    const over = items.filter((u) => taken.has(u.rel));
    if (over.length && !(await confirmDialog({
      title: over.length === 1 ? `「${base(over[0].rel)}」를 덮어쓸까요?` : `이미 있는 자료 ${over.length}개를 덮어쓸까요?`,
      message: '자료에 같은 이름이 이미 있습니다. 덮어쓰면 예전 파일은 되돌릴 수 없습니다.',
      lines: over.slice(0, 8).map((u) => '• ' + u.rel).concat(over.length > 8 ? ['…외 ' + (over.length - 8) + '개'] : []),
      confirmText: '덮어쓰기', danger: true,
    }))) return;
    const ac = new AbortController();
    toast(items.length > 1 ? items.length + '개를 올리는 중입니다…' : '올리는 중입니다…');
    const r = await upSend({
      items, emptyDirs, signal: ac.signal,
      fileUrl: (p2) => '/api/ui/v6/projects/' + ctx.id + '/file?path=' + encodeURIComponent(p2),
      dirUrl: (d) => '/api/ui/v6/projects/' + ctx.id + '/folder?path=' + encodeURIComponent(d),
    });
    if (ctx.dead()) return;
    upToast(r);
    await loadList();
    // 올린 이유는 **보려고**다 — 방금 올라간 것 중 첫 파일을 그 자리에서 편다.
    const first = r.ok ? items.find((u) => list.some((f) => f.path === u.rel)) : null;
    if (first) { void go(first.rel); return; }
    paintBar();
  }

  // ── 파일 넘기기 (#6629, 원준 2026-12-20: "한 폴더 안에 여러 파일이 있으면 … 다음 파일로 넘어가면서") ─────────
  //  스크린샷 여덟 장을 보려면 하나 열고 닫기를 여덟 번 해야 했다. 이 탭 **안에서** 옆 파일로 갈아 편다(탭이 늘지 않는다).
  //  «자료 칸에서 다른 파일을 누르면 새 탭»(#4135)은 그대로다 — 여기서 갈아입는 것은 사람이 넘기기를 눌렀을 때뿐이다.
  //  순서: 프로젝트 자료 = 자료 칸의 정렬 그대로 · 세션 폴더와 프로젝트 밖의 파일 = 서버가 준 이름순(그 목록 화면들과 같다).
  const dirOf = (p2: string): string => (p2.includes('/') ? p2.slice(0, p2.lastIndexOf('/')) : '');
  const inDir = (dir: string, name: string): string => (dir ? dir + '/' + name : name);
  let sibs: string[] = [];      // 지금 파일이 든 폴더의 파일들(보이는 순서)
  let sibsAt = '';              // 그 목록이 어느 폴더 것인가
  let sibSeq = 0;
  //  ── 미리 받기 (#6629, 원준 2026-12-21 «넘겨보는데 로딩이 너무 미친듯이 길어») ───────────────────────
  //   파일 하나는 서버에서 0.4~0.5초가 고정으로 들고(멤버 저장소 왕복 — 12바이트도 같다) 여럿이 겹치면 1초를 넘는다. 누른 뒤에 받으면
  //   아무리 작은 그림도 그만큼 기다린다. 그래서 보고 있는 동안 옆 파일을 받아 두고, 넘기면 그것을 그 자리에서 편다.
  //   · 열쇠 = 출처 · 경로 · 목록이 준 판(수정 시각 · 크기). 파일이 바뀌면 목록의 판이 바뀌어 열쇠가 달라지고, 그 틈의 옛 것은 HEAD 감시가 다시 편다.
  //   · 지금 파일 둘레만 쥔다(AHEAD_KEEP) — 폴더가 커도 메모리가 쌓이지 않는다. 영상 · 너무 큰 파일은 미리 받지 않는다.
  const AHEAD_MAX = 12_000_000, AHEAD_KEEP = 4;
  let sibVer = new Map<string, { mtime: number; size: number }>();
  const ahead = new Map<string, Promise<Response | null>>();
  let aheadBusy = 0;
  let flipDir: 1 | -1 = 1;
  let landed = '';             // 다 편 파일 — 지금 파일을 받는 동안엔 옆 파일이 끼어들지 않는다
  const aheadKey = (p2: string): string => { const v = sibVer.get(p2); return v && v.mtime > 0 ? srcKey() + '|' + p2 + '|' + v.mtime + '.' + v.size : ''; };
  const canAhead = (p2: string): boolean => {
    const k = kindOf(p2).kind;
    return !!aheadKey(p2) && (sibVer.get(p2)?.size || 0) <= AHEAD_MAX && (k === 'img' || k === 'pdf' || k === 'text' || k === 'page');
  };
  /** 그 파일을 통째로 받아 둔다. 실패는 남기지 않는다 — 넘길 때 다시 받는다. */
  const fetchAhead = (p2: string): Promise<Response | null> => {
    const key = aheadKey(p2);
    const had = ahead.get(key);
    if (had) return had;
    const p = (async () => {
      //  프로젝트 자료는 판을 주소에 싣는다 — 판이 맞으면 브라우저가 보관한다(project-routes fileCacheHeaders). 다음에 이 폴더를 다시 볼 때도 바로 선다.
      const v = src ? '' : '&v=' + encodeURIComponent(key.slice(key.lastIndexOf('|') + 1));
      const r = await fetch(fileUrl(p2) + v, { headers: authHeaders() });
      if (!r.ok) return null;
      return new Response(await r.blob(), { status: r.status, headers: r.headers });
    })().catch(() => null).then((r) => { if (!r) ahead.delete(key); return r; });
    ahead.set(key, p);
    return p;
  };
  /** 넘겨 온 파일 — 받아 둔(또는 받는 중인) 것이 있으면 그것을, 없으면 지금 받는다. */
  const takeAhead = async (p2: string, opts: RequestInit): Promise<Response | null> => {
    const r = canAhead(p2) ? await fetchAhead(p2) : null;
    return r ? r.clone() : fetch(fileUrl(p2), opts).catch(() => null);
  };
  /** 지금 파일 둘레를 채운다 — 가던 쪽 셋, 되돌아갈 쪽 하나. 한 번에 둘까지(서버가 겹친 요청에 느려진다). 지금 파일을 다 편 뒤에 부른다. */
  function fillAhead(): void {
    const i = sibs.indexOf(path);
    if (i < 0 || ed || landed !== path || !visible()) return;   // 안 보이는 탭은 받지 않는다
    const keep = new Set(sibs.slice(Math.max(0, i - AHEAD_KEEP), i + AHEAD_KEEP + 1).map(aheadKey));
    for (const k of [...ahead.keys()]) if (!keep.has(k)) ahead.delete(k);
    for (const d of [1, -1, 2, 3]) {
      if (aheadBusy >= 2) return;
      const p2 = sibs[i + d * flipDir];
      if (!p2 || !canAhead(p2) || ahead.has(aheadKey(p2))) continue;
      aheadBusy++;
      void fetchAhead(p2).then((r) => { aheadBusy--; if (r && !ctx.dead()) fillAhead(); });
    }
  }
  function paintFlip(): void {
    const i = sibs.indexOf(path);
    flip.hidden = !!ed || i < 0 || sibs.length < 2;
    if (flip.hidden) return;
    flipLbl.textContent = `${i + 1} / ${sibs.length}`;
    prevBtn.disabled = i === 0;
    nextBtn.disabled = i === sibs.length - 1;
    prevBtn.title = i > 0 ? `이전 파일: ${base(sibs[i - 1])} (왼쪽 방향키)` : '이 폴더의 첫 파일입니다';
    nextBtn.title = i < sibs.length - 1 ? `다음 파일: ${base(sibs[i + 1])} (오른쪽 방향키)` : '이 폴더의 마지막 파일입니다';
  }
  async function loadSibs(): Promise<void> {
    const dir = dirOf(path);
    const at = srcKey() + '|' + dir;
    const seq = ++sibSeq;
    if (!path || at !== sibsAt) { sibs = []; sibVer = new Map(); sibsAt = path ? at : ''; }
    paintFlip();
    if (!path || (!src && !(ctx.id > 0))) return;
    const q = 'path=' + encodeURIComponent(dir);
    const d: any = await api(src && src.root ? '/api/ui/terminal/browse?root=' + encodeURIComponent(src.root) + '&' + q
      : src ? '/api/ui/terminal/sessions/' + encodeURIComponent(src.sid) + '/ls?' + q + (src.node ? '&node=' + encodeURIComponent(src.node) : '')
      : '/api/ui/v6/projects/' + ctx.id + '/files?' + q).catch(() => null);
    if (ctx.dead() || seq !== sibSeq || !d || !Array.isArray(d.items)) return;   // 못 받았으면 앞의 목록을 둔다
    const files: FileItem[] = (d.items as any[])
      .filter((it) => it.type !== 'dir' && !it.repo && !MACHINE_FILES.has(String(it.name)))
      .map((it) => ({ name: String(it.name), path: inDir(dir, String(it.name)), type: 'file', size: Number(it.size || 0), mtime: Number(it.mtime || 0) }));
    const pref = fileSortPref();
    sibs = (src ? files : sortFileItems(files, pref.key, pref.asc)).map((f) => f.path);
    sibVer = new Map(files.map((f) => [f.path, { mtime: Math.floor(f.mtime || 0), size: f.size || 0 }]));
    paintFlip();
    fillAhead();
  }
  function step(d: 1 | -1): void {
    const i = sibs.indexOf(path);
    const to = i < 0 ? undefined : sibs[i + d];
    if (!to || ed) return;
    flipDir = d;
    footIdle.wake();      // 키로 넘겨도 지금 몇 번째인지 잠깐 보인다
    if (src) src = { ...src, alt: src.alt ? inDir(dirOf(src.alt), base(to)) : null };
    void open(to, false, false, true);
    ctx.paneRoot().dispatchEvent(new CustomEvent(VIEWER_MOVED_EVT, { detail: { id: ctx.id, slot: ctx.slot, path: to,
      sid: src?.sid || null, node: src?.node || null, alt: src?.alt || null, root: src?.root || null } }));
  }
  //  ←·→ — 이 뷰어를 마지막으로 만졌을 때만(막 열었거나 · 안을 눌렀거나). 글칸·재생 막대·탭 줄의 화살표는 그쪽 몫이고,
  //   그림을 키워 옆으로 구를 수 있으면 화살표는 굴리기다. 시안·PDF 안을 누른 뒤의 키는 그 액자가 가져가므로 그때는 단추로 넘긴다.
  let touched = false;
  const onTouch = (e: Event): void => { touched = e.target instanceof Node && root.contains(e.target); };
  const onFlipKey = (e: KeyboardEvent): void => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.isComposing || flip.hidden) return;
    const t = e.target as HTMLElement | null;
    const inside = !!t && root.contains(t);
    if (!inside && !(touched && (t === document.body || t === document.documentElement))) return;
    if (inside && t!.closest('input, textarea, select, video, audio, [contenteditable]')) return;
    if (!root.getClientRects().length || stage.scrollWidth > stage.clientWidth + 1) return;
    e.preventDefault();
    step(e.key === 'ArrowRight' ? 1 : -1);
  };
  document.addEventListener('pointerdown', onTouch, true);
  root.addEventListener('pointerenter', () => fillAhead());   // 숨어 있던 탭에 돌아왔다 — 8초 틱을 기다리지 않는다
  document.addEventListener('keydown', onFlipKey);

  function paintBar(): void {
    paintFlip();
    //  탭 이름은 **펴 둔 파일**이다(#762) — 뷰어가 둘 이상 뜨면 「뷰어」 「뷰어」 로는 어느 것이 무엇인지 모른다.
    //   펴 둔 것이 없으면 부품 기본 이름으로 돌아간다.
    ctx.setTabTitle?.(path ? base(path) : null);
    if (!path) {
      bar.replaceChildren(el('span', { class: 'pn-fine', text: '열어 둔 파일 없음' }), ...(ctx.id > 0 ? [upBtn(true)] : []));
      return;
    }
    //  고치는 중 — 막대도 그 일만 말한다(다시 불러오기·올리기·내려받기는 지금 할 일이 아니다).
    //   [저장]은 오른쪽 끝 파란 단추 하나, 왼쪽은 돌아가는 길. 저장 안 한 글이 있으면 이름 옆에 점이 뜬다.
    if (ed) {
      ed.mark = dirty();   // 막대가 곧 정본이다 — 아래 입력 감시가 이 값과 견준다
      bar.replaceChildren(
        el('button', { class: 'pn-web-btn', type: 'button', glyph: '← 보기', title: '고치기를 끝내고 보던 화면으로 돌아갑니다',
          onclick: () => { void endEdit(); } }),
        el('b', { class: 'pn-ed-name ell', text: base(path), title: path }),
        el('span', { class: 'pn-fine' + (dirty() ? ' warn' : ''), text: dirty() ? '● 저장 안 함' : '저장됨' }),
        el('button', { class: 'pn-web-btn pri', type: 'button', text: '저장', title: '자료의 원본에 씁니다 (⌘S)',
          onclick: () => { void save(); } }));
      return;
    }
    //  «← 자료» 는 없다(#4135) — 이 칸은 목록을 그리지 않는다. 다른 파일은 자료 칸에서 두 번 눌러 제 뷰어로 연다.
    bar.replaceChildren(
      el('b', { class: 'pn-ed-name ell', text: base(path), title: path }),
      fullBtn,
      //  고치기(#762, 원준 2026-09-05) — 브라우저가 고칠 수 있는 것(글·시안)에만 선다. 그림·PDF·영상엔 안 뜬다.
      ...(canEdit(path) ? [el('button', { class: 'pn-web-btn ic', type: 'button', title: '이 파일을 고칩니다. 저장하면 자료의 원본이 바뀝니다',
        'aria-label': '고치기', onclick: () => { void beginEdit(); } }, pnIcon('pencil', 'pn-i sm'))] : []),
      //  새로고침(#762, 원준 2026-09-04) — 같은 파일을 **다시 받아** 편다(세션이 방금 고친 시안·PDF 를 그 자리에서 본다).
      //  배율은 그대로다(세션마다 기억하는 값이라 다시 펴도 안 바뀐다). 웹 칸의 ↺ 와 같은 아이콘·같은 자리.
      el('button', { class: 'pn-web-btn ic', type: 'button', title: '이 파일을 다시 불러옵니다', 'aria-label': '다시 불러오기',
        onclick: () => { void open(path, true, true); } }, pnIcon('undo', 'pn-i sm')),
      ...(src || !(ctx.id > 0) ? [] : [upBtn(false)]),
      //  내려받기는 **인증 fetch → blob** 이다(files-upload authDownload). 종전의 `<a href>` 는 토큰을 못 실어 쿠키 세션이
      //   없는 폰(PWA·새 기기)에서 로그인 화면이 떴고, iOS 는 새 탭 팝업을 막는다.
      el('button', { class: 'pn-web-btn ic', type: 'button', title: '내려받기', 'aria-label': '내려받기',
        onclick: () => { void authDownload(fileUrl(path) + '&download=1', base(path)); } }, pnIcon('drop', 'pn-i sm')));
  }

  // ── 고치기 ────────────────────────────────────────────────────────────────────
  /** 지금 서버에 있는 파일의 도장. 못 물으면 '' — 모를 때는 충돌을 **주장하지 않는다**(억지로 막지 않는다). */
  const stampNow = async (): Promise<string> => {
    try {
      const r = await fetch(fileUrl(path), { method: 'HEAD', headers: authHeaders(), cache: 'no-store' });
      const m = r.ok ? r.headers.get('x-file-mtime') : null;
      return m ? m + ':' + (r.headers.get('x-file-size') || '') : '';
    } catch (_) { return ''; }
  };

  /** 보던 파일을 글칸으로 바꾼다 — 원문을 **다시 받아서**(잘린 화면 버퍼가 아니라) 채운다. */
  async function beginEdit(): Promise<void> {
    if (!path || ed || !canEdit(path)) return;
    const r = await fetch(fileUrl(path), { headers: authHeaders(), cache: 'no-store' }).catch(() => null);
    if (!r || !r.ok) { toast('파일을 읽지 못해 고치기를 열 수 없습니다.', true); return; }
    const txt = await r.text();
    if (txt.length > EDIT_MAX) {
      toast(`파일이 ${fmtSize(txt.length)}라서 여기서는 고칠 수 없습니다. 내려받아 고친 뒤 다시 올려 주세요.`, true);
      return;
    }
    const ta = el('textarea', { class: 'pn-ed-ta', spellcheck: 'false', 'aria-label': base(path) + ' 고치기' }) as HTMLTextAreaElement;
    ta.value = txt;
    //  글자를 칠 때마다 막대의 «저장 안 함» 점이 켜지고 꺼진다 — 지금 상태를 사람이 늘 볼 수 있게.
    //  ⚠ 견주는 상대는 **막대에 그려 둔 값**(ed.mark)이다 — 저장이 그 값을 되돌리므로 저장 뒤 첫 타건에서 다시 켜진다.
    ta.addEventListener('input', () => { if (ed && dirty() !== ed.mark) paintBar(); });
    //  ⌘S / Ctrl+S — 글칸 안에서 저장. 브라우저의 '페이지 저장'을 가로챈다(여기선 그게 사람의 뜻이다).
    ta.addEventListener('keydown', (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 's' || e.key === 'S')) { e.preventDefault(); void save(); }
    });
    ed = { ta, saved: txt, mark: false,
      stamp: (r.headers.get('x-file-mtime') ? r.headers.get('x-file-mtime') + ':' + (r.headers.get('x-file-size') || '') : '') || await stampNow() };
    shownStamp = '';   // 고치는 동안은 살아 있는 미리보기를 세운다(내가 쓰는 파일을 내가 다시 열 이유가 없다)
    showEdit(ta);
    paintBar();
    ta.focus();
  }

  /** 자료의 원본에 쓴다. 그 사이 남이(세션이) 같은 파일을 고쳤으면 **먼저 물어본다**. */
  async function save(): Promise<void> {
    if (!ed) return;
    const p2 = path;
    const text = ed.ta.value;
    //  자료는 이 프로젝트의 모든 세션이 읽는 공용물이다 — 올리기가 덮어쓰기를 묻는 것과 같은 이유로 여기서도 묻는다.
    //  (도장을 못 구했으면 묻지 않는다 — 모르는 것을 충돌이라고 우기면 저장이 영영 막힌다.)
    const cur = await stampNow();
    if (cur && ed.stamp && cur !== ed.stamp && !(await confirmDialog({
      title: `「${base(p2)}」 파일이 그 사이 바뀌었습니다`,
      message: '고치는 동안 다른 곳(세션이나 다른 사람)에서 이 파일이 바뀌었습니다. 덮어쓰면 그 수정은 사라집니다.',
      confirmText: '덮어쓰기', danger: true,
    }))) return;
    const r = await fetch(fileUrl(p2), { method: 'PUT', headers: authHeaders(), body: text }).catch(() => null);
    if (ctx.dead() || !ed || path !== p2) return;
    if (!r || !r.ok) { toast('저장하지 못했습니다.' + (r ? ` 요청 실패 (${r.status})` : ''), true); return; }
    const j: any = await r.json().catch(() => null);
    ed.saved = text;
    ed.stamp = j && j.mtime ? j.mtime + ':' + (j.size ?? '') : await stampNow();
    toast('저장했습니다');
    paintBar();
    void loadList();   // 크기·시각이 바뀌었다 — 목록과 8초 틱의 자가 비교가 새 값을 쓰게
  }

  /** 고치기를 끝내고 보던 화면으로. 저장 안 한 글이 있으면 **버릴 것인지 먼저 묻는다**. */
  async function endEdit(): Promise<boolean> {
    if (!ed) return true;
    if (dirty() && !(await confirmDialog({
      title: '고치던 내용을 버릴까요?',
      message: '저장하지 않은 수정이 있습니다. 버리면 되돌릴 수 없습니다.',
      confirmText: '버리기', danger: true,
    }))) return false;
    ed = null;
    if (path) await open(path, true, true);   // 방금 쓴 것이 그려진다(도장도 여기서 새로 잡힌다)
    else paintEmpty();
    paintBar();
    return true;
  }

  /** 사람이 **다른 것을 열려고 한다** — 고치는 중이면 먼저 물어보고 나서 연다. */
  async function go(p2: string, from: SessSrc | null = null): Promise<void> {
    if (ed) {
      if (!(await endEdit())) return;
      if (p2 === path && !from) return;   // 같은 파일이면 endEdit 이 이미 그렸다
    }
    src = from;
    await open(p2);
  }

  /** 펴 둔 것이 없을 때 — 안내 한 장. 이 칸은 **목록을 그리지 않는다**(#4135, 원준 2026-09-25: "뷰어에서 목록을 보는 게 아닌 게
   *  좋겠음"): 종전의 목록은 8초마다 통째로 다시 그려져 미리보기가 계속 깜빡였고, 자료 칸이 이미 그 목록이다. */
  function paintEmpty(): void {
    leaveFull();
    const noProject = !(ctx.id > 0);
    showPlain(el('div', { class: 'pn-empty' },
      pnIcon('eye', 'pn-i big'),
      el('b', { text: touchText('자료 칸에서 파일을 누르면 여기에 열립니다.', '자료 칸에서 파일을 두 번 누르면 여기에 열립니다.') }),
      el('p', { class: 'pn-fine', say: noProject
        ? '세션이 만든 파일은 [세션 파일] 칸이나 타임라인의 산출물에서 여세요. 거기서 보고 내려받을 수 있습니다.'
        : '파일마다 창이 하나씩 열리고, 먼저 연 파일은 그대로 남습니다. 컴퓨터의 파일을 바로 보려면 [올리기]를 누르세요.' }),
      ...(noProject ? [] : [upBtn(true)])));
  }

  /** 못 읽었다 — 너무 커서(413)면 «내려받기» 를 준다(미리보기 상한은 두 API 가 같다). 없어진 파일(404)이면 기억을 지우고
   *  빈 화면으로(안 그러면 지운 파일의 «못 읽었어요» 가 그 탭에 영영 남는다). 그 밖은 한 줄로 끝. */
  function showFail(r: Response | null, p2: string): void {
    if (path !== p2) return;   // 그 사이 다른 걸 골랐다 — 옛 요청의 실패로 지금 화면·기억을 지우지 않는다(리뷰 지적)
    opening = '';              // 실패했으니 다시 누르면 다시 받는다
    if (r && r.status === 404 && !src) {
      remember(''); path = ''; shownStamp = '';
      paintBar(); paintEmpty();
      return;
    }
    //  #5869 — 세션 폴더의 파일을 못 읽었다. 종전엔 사연 없이 «파일을 읽지 못했어요» 한 줄이었다(원준 2026-12-02 «왜이러냐»):
    //   끝났거나 다시 이어 번호가 바뀐 세션의 파일 API 는 404(session-gone)를 준다. 프로젝트 사본이 있으면 open 이 이미 그리로
    //   넘어갔으므로(viaAlt), 여기 왔다는 것은 넘어갈 자리가 없다는 뜻이다 — 왜 못 읽는지와 다음 할 일을 말한다.
    if (src) { showPlain(el('p', { class: 'pn-fine', style: 'padding:14px', say: viewerFailText({ status: r ? r.status : 0, session: !src.root }) })); return; }
    if (r && r.status === 413) {
      showPlain(el('div', { class: 'pn-empty' }, pnIcon('drop', 'pn-i big'), el('b', { text: '미리보기엔 너무 큰 파일입니다.' }),
        el('p', { class: 'pn-fine', text: '내려받아서 보세요.' }),
        el('button', { class: 'pn-web-btn', type: 'button', text: '내려받기', onclick: () => { void authDownload(fileUrl(p2) + '&download=1', base(p2)); } })));
      return;
    }
    showPlain(el('p', { class: 'pn-fine', style: 'padding:14px', say: viewerFailText({ status: r ? r.status : 0, session: false }) }));
  }
  /** 파일을 편다. `fresh` 면 브라우저 캐시를 건너뛰고 **다시 받는다** — 안 그러면 방금 바뀐 파일도 옛 것이 뜬다.
   *  `quiet` 면 «여는 중…» 을 안 띄운다 — 살아 있는 미리보기가 다시 펼 때 화면이 깜빡이지 않게(옛 그림이 새 그림이 올 때까지 남는다). */
  //  `flipping` 이면 앞 파일을 잠깐 남겨 둔다(#6629) — 넘길 때마다 «여는 중…» 이 번쩍이지 않게. 늦으면 그때 띄운다.
  async function open(p2: string, fresh = false, quiet = false, flipping = false): Promise<void> {
    landed = '';
    await openNow(p2, fresh, quiet, flipping);
    if (p2 && path === p2 && !ctx.dead()) { landed = p2; fillAhead(); }
  }
  async function openNow(p2: string, fresh: boolean, quiet: boolean, flipping: boolean): Promise<void> {
    //  ⚠ **같은 파일을 다시 그리지 않는다** — 그리면 프레임이 새로 서서 PDF·시안이 맨 위로 튄다.
    //   이 길로 오는 부름이 여럿이다(세션 알림·탭 전환·기억·셸의 배달 신호). 진짜 다시 그릴 때(fresh)만 통과시킨다.
    //   «받는 중»(opening)도 같은 파일이다 — 다 받기 전에 온 두 번째 부름이 fetch 를 한 번 더 띄우지 않게.
    if (p2 && p2 === path && (shown || opening === p2) && !fresh && shownSrc === srcKey()) { paintBar(); return; }
    path = p2; opening = p2;
    shownSrc = srcKey();
    if (!src) remember(p2);
    paintBar();
    //  넘기는 중이면 같은 폴더다 — 목록을 다시 묻지 않는다(그 요청이 파일 받기와 겹쳐 서로 늦췄다). 새로 생긴 파일은 8초 틱이 싣는다.
    if (!flipping || !sibs.length) void loadSibs();
    if (!p2) { shownStamp = ''; paintEmpty(); return; }
    //  다시 펼 때 보던 자리를 지킨다 — 무대(그림·글)는 우리가 굴리므로 되돌릴 수 있다.
    //   프레임 안의 자리는 우리 것이 아니다 — 시안(HTML)은 문서가 제 자리를 다리로 알려 스스로 되돌린다(#4523, withScrollKeeper).
    //   PDF 는 여전히 못 지킨다 → 그래서 아래 감시가 «다 쓴 뒤 한 번만» 편다.
    const keepTop = quiet && stage.scrollTop > 0 ? stage.scrollTop : 0;
    if (keepTop) window.setTimeout(() => { if (path === p2 && stage.scrollTop === 0) stage.scrollTop = keepTop; }, 60);
    const k = kindOf(p2);
    const fetchOpts: RequestInit = { headers: authHeaders(), cache: fresh ? 'no-store' : 'default' };
    //  #5869 — 세션 폴더에서 못 읽었고 프로젝트 사본의 자리를 알면 그리로 넘어간다(한 번 — 넘어간 뒤엔 src 가 없다).
    let swapped = false;
    const viaAlt = (r: Response | null): boolean => {
      const alt = sessFallbackPath({ ok: !!r && r.ok, alt: src ? src.alt : null, projectId: ctx.id });
      if (!alt || path !== p2) return false;
      swapped = true; src = null; opening = '';
      void open(alt, true);
      return true;
    };
    //  도장 = 서버가 준 (수정 시각 ms · 크기). 옛 서버라 헤더가 없으면 매니페스트의 값으로 대신한다.
    const stampFrom = (r: Response): string => {
      if (src) return '';                            // 세션 파일 — 도장이 없다(살아 있는 미리보기는 자료의 것)
      const m = r.headers.get('x-file-mtime');
      if (m) return m + ':' + (r.headers.get('x-file-size') || '');
      const f = list.find((x) => x.path === p2);
      return f ? f.mtime + ':' + f.size : '';
    };
    const get = (): Promise<Response | null> => (flipping ? takeAhead(p2, fetchOpts) : fetch(fileUrl(p2), fetchOpts).catch(() => null));
    const waiting = (): void => showPlain(el('p', { class: 'pn-fine', style: 'padding:14px', text: '여는 중…' }));
    if (flipping) {
      shownStamp = '';   // 앞 파일의 도장으로 새 파일이 «바뀌었나» 를 재지 않게
      const was = stage.firstElementChild;
      window.setTimeout(() => { if (path === p2 && stage.firstElementChild === was && !ctx.dead()) waiting(); }, 200);
    } else if (!quiet) waiting();
    if (k.kind === 'text' || k.kind === 'page') {
      const r = await get();
      if (!r || !r.ok) { if (!viaAlt(r)) showFail(r, p2); return; }
      const txt = await r.text();
      if (path !== p2) return;                       // 그 사이 다른 걸 골랐다
      shownStamp = stampFrom(r);
      if (k.kind === 'page') {
        // #4075 — 시안(HTML)은 공용 렌더러 htmlFrame 으로. 종전엔 이 칸만 제 프레임을 세우며 둘을 잘못했다:
        //  ① 40만 자에서 말없이 잘랐다(잘린 html 은 긴 문서가 아니라 **깨진 문서**다 — 자른 자리가 태그·base64
        //  한가운데면 그 뒤가 통째로 사라진다) ② sandbox='' 로 스크립트를 막아 스크립트로 그리는 보고서·코멘트를
        //  다는 검토판이 백지나 읽기 전용으로 떴다. 공용 렌더러는 allow-same-origin 없이 allow-scripts 만 준다
        //  (불투명 오리진 — 부모 DOM·쿠키·저장소 차단). 그 격리 때문에 문서가 못 하는 저장·복사·내려받기는
        //  검토 다리(lib/frame-bridge)가 셸에서 대신한다 — 저장 이름 공간은 프로젝트·경로라 파일끼리 안 섞인다.
        unbridge();
        //  #4523 — 프레임이 새로 서면(새로고침·세션을 갈아탔다 돌아옴·아래 살아 있는 미리보기) 문서가 맨 위에서 시작했다.
        //   문서 끝에 «보던 자리» 스크립트를 붙여 제 자리를 다리로 알리고, 새로 설 때 물어 되돌린다(자리는 다리의 이름 공간 = 파일마다).
        //  #5869 — 문서가 옆 파일(상대경로 그림·css·js)을 걸면 같은 파일 API 로 받아 문서 안에 끼운다(lib/html-assets).
        //   격리 프레임(srcdoc)은 기준 주소가 없어 그 파일들을 스스로 못 받는다 — 종전엔 그림이 통째로 빠졌다.
        let page = txt;
        try { page = (await inlineHtmlAssets(txt, p2, (p) => fetch(fileUrl(p), fetchOpts))).html; } catch (_) { page = txt; }
        if (path !== p2) return;                     // 받는 사이 다른 걸 골랐다
        const f = htmlFrame(withScrollKeeper(page), base(p2), 'pn-ed-pv full') as HTMLIFrameElement;
        f.tabIndex = -1;
        //  이름 공간은 프로젝트·경로(frame-bridge 25c 가드) — 세션 폴더의 파일은 세션 id 로 갈라 다른 세션의 같은 경로와 안 섞인다.
        //   직접 읽는 자리(root)는 자료 보기 화면(filepage bridgeNs)과 같은 이름 공간 — 같은 문서에 남긴 메모가 두 화면에서 같다.
        unbridge = src ? attachFrameBridge(f, src.root ? `f:${src.root}:${p2}` : `sess:${src.sid}:${p2}`) : attachFrameBridge(f, `${ctx.id}:${p2}`);
        show(f, 'scale', () => PAGE_BASE);
      } else if (/\.(md|markdown)$/i.test(p2)) {
        //  글은 제 폭이 없다(칸에 맞춰 스스로 흐른다) — 맞춤 = 100%. 단추를 누르면 글자가 커진다.
        //  #5480 — 종전엔 20만 자에서 말없이 잘랐다(긴 회의록·보고서의 뒷부분이 그냥 없었다). 이제 끝까지 —
        //   아주 긴 문서는 공용 렌더러가 문단 경계에서 나눠 앞부분부터 그리고 나머지는 «더 보기» 로 잇는다.
        show(el('div', { class: 'pn-md' }, markdownBody(txt, {
          //  #4582 — md 의 상대경로 그림(`![](img/a.png)`)은 이 파일 폴더 기준으로 같은 파일 API 로 받는다.
          imgFetch: mdImgFetch(p2, (p) => fetch(fileUrl(p), fetchOpts)),
        }, 'pn-md-body')), 'scale', () => 0);
      } else if (/\.(csv|tsv)$/i.test(p2)) {
        //  #6629 C2 — 표는 표로(원준 2026-12-20 «미리보기 이런 거 하나도 안 된다»). 종전엔 «월,매출,비용» 글자 그대로였다.
        //   공용 렌더러(lib/file-preview tablePreview — 팀 공유 폴더 미리보기와 같은 것)가 머리줄 고정 · 긴 표는 «더 보기» 로 잇는다. 고치기는 원문 그대로(✎).
        show(tablePreview(txt, /\.tsv$/i.test(p2) ? '\t' : ',', 'pn-ed-table'), 'scale', () => 0);
      } else if (/\.json$/i.test(p2) && txt.length <= 2_000_000) {
        //  #6629 C2 — 한 줄로 뭉친 JSON 은 들여 써서 보인다(보기만 — 고치기는 원문). 깨진 JSON 은 원문 그대로.
        let pretty = txt;
        try { pretty = JSON.stringify(JSON.parse(txt), null, 2); } catch (_) { pretty = txt; }
        show(el('pre', { class: 'pn-ed-pre', text: pretty }), 'scale', () => 0);
      } else {
        //  #5480 — 40만 자에서 말없이 자르던 것을 걷었다. 100만 자까지는 종전 모양 그대로 통째로, 그보다 길면(수백 MB 로그)
        //   공용 글 상자가 100만 자씩 그리고 나머지를 «더 보기» 로 잇는다.
        show(txt.length <= 1_000_000 ? el('pre', { class: 'pn-ed-pre', text: txt }) : codeBlock(txt, '', 'pn-ed-pre'), 'scale', () => 0);
      }
      return;
    }
    //  #5480 — 영상은 통째로 받지 않고 주소로 건다(서버 구간 응답 — 다 받기 전에 틀고, 상한이 없다). 쿠키가 없는 창이면 아래 종전 길로.
    if (k.kind === 'video' && await canStream(fileUrl(p2))) {
      if (path !== p2) return;
      shownStamp = '';
      const vd = el('video', { class: 'pn-ed-img', src: fileUrl(p2), controls: 'true', preload: 'metadata', playsinline: 'true' }) as HTMLVideoElement;
      vd.addEventListener('error', () => {
        if (path !== p2) return;
        showPlain(el('div', { class: 'pn-empty' }, pnIcon('drop', 'pn-i big'), el('b', { text: '이 브라우저가 이 영상의 형식(코덱)을 재생하지 못합니다.' }),
          el('p', { class: 'pn-fine', text: '내려받아 재생하거나 MP4(H.264)로 바꿔 다시 올려 주세요.' }),
          el('button', { class: 'pn-web-btn', type: 'button', text: '내려받기', onclick: () => { void authDownload(fileUrl(p2) + '&download=1', base(p2)); } })));
      }, { once: true });
      show(vd, 'px', () => vd.videoWidth || 0);
      vd.addEventListener('loadedmetadata', () => { if (shown && shown.node === vd) zoom.apply(); });
      return;
    }
    if (k.kind === 'img' || k.kind === 'pdf' || k.kind === 'video') {
      const r = await get();
      if (!r || !r.ok) { if (!viaAlt(r)) showFail(r, p2); return; }
      const bl = await r.blob();
      if (path !== p2) return;
      shownStamp = stampFrom(r);
      //  #7089 휴대폰의 PDF — 액자 대신 모든 장을 우리가 그린다(lib/pdf-pages). 못 여는 파일(암호 · 깨짐)이면 아래 액자로 떨어진다.
      if (k.kind === 'pdf' && drawsPdfPages()) {
        const run = ++pdfRun;
        const pages = await bl.arrayBuffer().then((b) => pdfPages(b, stage, base(p2))).catch(() => null);
        if (path !== p2 || run !== pdfRun || ctx.dead()) { pages?.destroy(); return; }
        if (pages) {
          const top = quiet ? stage.scrollTop : 0;   // 살아 있는 미리보기가 다시 편 것이면 보던 장을 지킨다
          dropPdf();
          pdf = pages;
          show(pages.node, 'px', () => pages.width);
          if (top) stage.scrollTop = top;
          return;
        }
      }
      const u = URL.createObjectURL(k.kind === 'pdf' ? new Blob([bl], { type: 'application/pdf' }) : bl);
      for (const old of urls.splice(0)) URL.revokeObjectURL(old);   // 앞 파일의 것 — 곧바로 갈아 세운다(넘길수록 그림이 메모리에 쌓이지 않게)
      urls.push(u);
      if (k.kind === 'img') {
        const im = el('img', { class: 'pn-ed-img', src: u, alt: base(p2) }) as HTMLImageElement;
        show(im, 'px', () => im.naturalWidth || 0);
        //  제 크기는 다 받아야 안다 — 그림이 들어온 뒤 한 번 더 잰다(그 전엔 0 이라 맞춤이 100% 로 보인다).
        im.addEventListener('load', () => { if (shown && shown.node === im) zoom.apply(); });
      } else if (k.kind === 'video') {
        const vd = el('video', { class: 'pn-ed-img', src: u, controls: 'true' }) as HTMLVideoElement;
        show(vd, 'px', () => vd.videoWidth || 0);
        vd.addEventListener('loadedmetadata', () => { if (shown && shown.node === vd) zoom.apply(); });
      } else {
        show(el('iframe', { class: 'pn-ed-pv full', src: u + '#toolbar=0&view=FitH' }), 'scale', () => PDF_BASE);
      }
      return;
    }
    //  나머지 전부(사무문서·한글·압축·소리·모르는 바이트)는 **공용 렌더러**에 맡긴다 (#3778).
    //   종전엔 여기가 "파워포인트·워드·엑셀·한글은 브라우저가 그릴 방법이 없습니다" 한 줄이었는데, 그건
    //   사실이 아니라 **우리가 안 그렸던 것**이다(zip 을 풀면 워드도 엑셀도 그려지고, 한글은 파일 안에
    //   제 미리보기를 넣어 둔다). 같은 파일이 화면마다 다르게 열리지 않도록 판정·렌더는 lib/file-preview
    //   한 자리가 쥔다(#1436) — 이 칸도 그 자리에 붙는다.
    const { buildFilePreview } = await import('../lib/file-preview.js');
    //  크기는 HEAD 로 묻는다(#4135 — 목록을 더는 받지 않으므로 list 는 비어 있다). 렌더러의 대용량 사전 차단(MEDIA_MAX)이 이 값을 본다.
    //   세션 파일(src)엔 안 묻는다 — 그 API 는 HEAD 에 몸통까지 흘린다(출처 주석).
    const head = src ? null : await fetch(fileUrl(p2), { method: 'HEAD', headers: authHeaders(), cache: 'no-store' }).catch(() => null);
    if (path !== p2) return;
    const out = await buildFilePreview({
      name: base(p2),
      size: Number(head?.headers.get('x-file-size') || '') || list.find((f) => f.path === p2)?.size,
      fetchView: async () => { const r = await fetch(fileUrl(p2), fetchOpts); if (viaAlt(r)) throw new Error('sess-alt'); return r; },
      fetchDownload: () => fetch(fileUrl(p2) + '&download=1', fetchOpts),
      streamUrl: fileUrl(p2),   // #5480 — 소리도 주소로(구간 응답)
      path: p2, fetchRel: (p) => fetch(fileUrl(p), fetchOpts),
      cls: { img: 'pn-ed-img', pdf: 'pn-ed-pv' },   // 크기 규칙만 이 칸 것으로 덮는다(fp-* 가 기본)
      mkBtn: (label, onClick) => el('button', { class: 'pn-web-btn', type: 'button', text: label, onclick: onClick }),
    }).catch(() => null);
    if (swapped) return;                           // 프로젝트 사본으로 넘어갔다(viaAlt) — 그쪽 open 이 그린다
    if (path !== p2) return;                       // 그 사이 다른 걸 골랐다
    if (!out) { showPlain(el('p', { class: 'pn-fine', style: 'padding:14px', text: '파일을 읽지 못했습니다.' })); return; }
    //  도장은 잡지 않는다 — 응답을 렌더러가 쥐고 있어 헤더를 볼 수 없다. 자가 비교는 다음 열기부터 선다.
    shownStamp = '';
    showPlain(el('div', { class: 'pn-fp' }, ...(out.tools.length ? [el('div', { class: 'pn-fp-tools' }, ...out.tools)] : []), out.body));
  }

  // 컴퓨터에서 끌어다 놓기 — 목록을 보든 파일을 펴 놓았든 이 칸 어디서나 받는다(프로젝트 자료가 있을 때만).
  //  (미리보기가 iframe 인 형식(PDF·시안) 위에 놓으면 브라우저가 프레임 쪽으로 보내므로 그때는 바의 [올리기]로 간다.)
  //  ⚠ 프로젝트 없는 화면이어도 **여기서 돌아가지 않는다**(#4088 후속) — 종전엔 신호(VIEWER_TO_EVT)를 듣기도 전에 돌아가
  //   세션 폴더의 파일을 받을 길이 없었다. 목록·올리기만 없고, 세션 파일은 그대로 연다.
  if (ctx.id > 0) upDropZone(root, root, (dropped, emptyDirs) => void upload(dropped, emptyDirs));

  // 자료 칸에서 [뷰어에서 보기] 로 보낸 파일 — 이 칸이 받아 연다.
  const onSend = (e: Event): void => {
    const d = (e as CustomEvent).detail as { id: number; path: string; slot?: string; sid?: string | null; node?: string | null; alt?: string | null; root?: string | null } | undefined;
    if (!d || Number(d.id) !== ctx.id || !d.path) return;
    //  ⚠ 뷰어가 여럿 뜰 수 있다(#762) — **내 앞으로 온 것만** 받는다. 셸이 어느 탭에 펼지 정해 slot 을 적어 보낸다.
    //   slot 이 없는 옛 신호는 첫 뷰어가 받는다(그 판엔 뷰어가 하나뿐이었다).
    if (d.slot ? d.slot !== ctx.slot : ctx.slot !== 'editor') return;
    touched = true;   // 막 연 파일 — 누르지 않아도 ←·→ 로 넘긴다
    if (d.root) { void go(d.path, { sid: '', node: null, root: String(d.root) }); return; }   // 이 곁칸 프로젝트 밖의 파일 — 그 자리에서 직접
    if (d.sid) { void go(d.path, { sid: String(d.sid), node: d.node ? String(d.node) : null, alt: d.alt ? String(d.alt) : null }); return; }   // 세션 폴더의 파일
    void go(d.path);
  };
  // ⚠ window 가 아니라 **이 곁칸**에서 듣는다 — 창에 달면 열려 있는 모든 세션 탭의 뷰어가 같이 갈아입는다.
  ctx.paneRoot().addEventListener(VIEWER_TO_EVT, onSend);

  //  기억한 파일을 그대로 편다 — 그 사이 지워졌으면 open 이 404 를 받아 빈 화면으로 돌아간다(showFail).
  const openRemembered = (): void => {
    src = null;
    void open(remembered() || '');
  };
  //  ⚠ 세션이 안 바뀌었으면 아무것도 하지 않는다 — 알림이 같은 세션으로 다시 와도 파일을 다시 그리면 자리가 튄다.
  let lastSid = ctx.memKey();
  //  ⚠ 신호로 이미 무언가를 폈으면(갓 만들어진 뷰어가 세션 파일을 받는 길) 기억으로 덮지 않는다.
  if (!path && !src) openRemembered();
  // 세션을 갈아 끼우면 그 세션이 펴 두었던 파일로 — 단 **고치는 중이면 건드리지 않는다**(저장 안 한 글을 뺏지 않는다).
  const offSess = ctx.onSession(() => {
    const k = ctx.memKey();
    if (k === lastSid) return;
    lastSid = k;
    if (ed) return;   // 고치는 중 — 저장 안 한 글을 뺏지 않는다(위 머리말이 약속한 것)
    openRemembered();
  });
  //  #6256 다른 기기에서 이 탭에 다른 파일을 폈다(사람이 이 창에 돌아왔다) — 그 파일로. 고치는 중이거나 세션 폴더의 파일(src)을 보고 있으면 그대로 둔다.
  const offContent = ctx.onContent?.(() => {
    if (ed || src) return;
    const r = remembered();
    if (r && r !== path) openRemembered();
  }) ?? null;

  // ── 살아 있는 미리보기 (#762, 원준 2026-09-04: "우측에서 바로 수정하고 있으면 실시간 반영") ─────────
  //  세션이 시안(HTML)·PDF 를 고치는 동안 사람은 왼쪽 뷰어를 본다. 바뀔 때마다 새로고침을 누르게 하면 그 화면은
  //  «보는 화면»이 아니라 «확인하러 가는 화면»이 된다. 그래서 파일이 열려 있고 이 칸이 **보이는 동안만** 1.5초마다
  //  HEAD 로 도장(수정 시각·크기)을 묻고, 달라지면 조용히 다시 편다(옛 그림이 새 그림이 올 때까지 남는다).
  //  ⚠ 몸통을 받지 않는다 — 서버가 HEAD 를 머리만으로 끝낸다(project-routes). 1.5초마다 PDF 를 통째로 받으면 안 된다.
  //  ⚠ 안 보이는 칸은 묻지 않는다 — 웹 칸이 «안 보이면 재운다»와 같은 이유(탭을 쌓아 둘수록 폴링이 쌓인다).
  //  옛 서버(도장 헤더 없음)에서는 8초 tick 의 매니페스트 비교가 대신한다 — 느리지만 같은 일을 한다.
  const visible = (): boolean => !!root.isConnected && root.getClientRects().length > 0;
  //  ★ **다 쓴 뒤에 한 번만 편다**(원준 2026-09-05: "수정이 실시간으로 되더라도 중간에 덱이 계속 맨 위로
  //   올라가지 않게"). LLM 이 파일을 고치는 동안 도장은 몇 초 사이에 여러 번 바뀐다 — 그때마다 펴면 보던 자리가
  //   계속 튄다(PDF 프레임 안 자리는 우리 것이 아니라 되돌릴 수도 없다 — 시안은 #4523 부터 제자리로 돌아오지만, 쓰는 도중 여러 번
  //   다시 서면 그때마다 깜빡인다). 그래서 **도장이 멎을 때까지 기다렸다가**
  //   한 번만 편다: 새 도장을 보면 적어 두고, 다음 박자에도 그대로면 그때 연다(≈3초 정적).
  let pending = '';
  const reopenIfChanged = (stamp: string): void => {
    if (ed) { pending = ''; return; }   // 고치는 중 — 지금 화면은 내 글칸이다(내가 쓴 것을 내가 다시 열지 않는다)
    if (!path || !shownStamp || !stamp || stamp === shownStamp) { pending = ''; return; }
    if (stamp !== pending) { pending = stamp; return; }   // 아직 쓰는 중일 수 있다 — 한 박자 더 본다
    pending = '';
    shownStamp = stamp;           // 먼저 적는다 — 다시 펴는 동안 같은 변경으로 또 펴지 않게
    void open(path, true, true);
  };
  const checkFresh = async (): Promise<void> => {
    if (checking || ed || !path || !shownStamp || !visible()) return;
    checking = true;
    try {
      const r = await fetch(fileUrl(path), { method: 'HEAD', headers: authHeaders(), cache: 'no-store' });
      const m = r.ok ? r.headers.get('x-file-mtime') : null;
      if (m) reopenIfChanged(m + ':' + (r.headers.get('x-file-size') || ''));
    } catch (_) { /* 잠깐 못 물은 것 — 다음 박자에 다시 */ }
    finally { checking = false; }
  };
  const watch = window.setInterval(() => { void checkFresh(); }, 1500);

  return {
    root,
    //  8초 틱엔 **옆 파일 목록**(그 폴더 하나)만 다시 묻는다(#6629) — 보는 동안 AI 가 더 만든 파일도 넘겨 볼 수 있게. 안 보이면 안 묻는다.
    //  파일 자체는 여기서 안 본다(#4135) — 전체 목록을 안 그리고, 살아 있는 미리보기는 위 HEAD 감시(1.5초)가 맡는다. 종전엔 여기서
    //  매니페스트를 받아 목록을 통째로 다시 그렸고(미리보기 전부 다시 받음), 그 요청이 서버의 AGENTS.md 재작성을 또 불렀다.
    tick: () => { if (path && !ed && visible()) void loadSibs(); },
    destroy: () => { leaveFull(); pdfRun++; dropPdf(); offSess(); offContent?.(); document.removeEventListener('pointerdown', onTouch, true); document.removeEventListener('keydown', onFlipKey); zoom.destroy(); footIdle.destroy(); window.clearInterval(watch); ctx.paneRoot().removeEventListener(VIEWER_TO_EVT, onSend); urls.forEach((u) => URL.revokeObjectURL(u)); },
  };
}

// ══ 앱 — 이 칸은 런처 ════════════════════════════════════════════════════════
//  #1780 v2.1 에선 화면 앱을 AppInstance 상단 탭(#/i/:id)으로, 화면이 없는 앱을 대화 탭으로만 열었다(앱 UI 를 이 칸에
//  끼우면 한 실행이 top-level 앱이기도, 세션의 부품이기도 해서 앱 개념이 둘로 갈린다는 이유).
//  #4225(9/21 회의) — 앱의 자리가 바뀌었다: **세션이 먼저 있고 앱은 그 세션에 붙는다.** 그래서 세션을 보고 있을 때
//   화면·데이터가 있는 앱을 누르면 **지금 세션에 붙고 곁칸에 그 앱 탭이 생겨 켜진다**(session-app-pane.ts). 이 칸은 여전히
//   목록만 소유한다. 새 세션 자리(세션이 없다)이거나 화면·데이터가 없는 앱(스킬 묶음)은 종전대로 상단 탭으로 연다.
//   우클릭: 붙이기 · 새 탭으로 열기 · (관리자) 고칠 수 있는 사람 — 앱은 그 워크스페이스가 바로 고쳐 쓰는 것이다(app_save).
function appsPart(ctx: PartCtx): Part {
  const root = el('div', { class: 'pn-part pn-apps' });
  const attach = async (a: { id: string; title: string }): Promise<void> => {
    const sid = ctx.curSession();
    if (!sid) return;
    //  붙으면 붙은 목록이 다시 읽히고, 셸이 «새로 붙음»을 보고 곁칸에 그 앱 탭을 세워 켠다(panes.ts syncSessApps).
    //  이미 붙어 있던 앱이면 «새로 붙음»이 없다 — 그 탭을 보여 달라고 따로 말한다(누른 사람은 그 앱을 보려고 눌렀다).
    if (await attachAppToSession(sid, a.id, a.title)) {
      ctx.paneRoot().dispatchEvent(new CustomEvent(SHOW_SESSAPP_EVT, { detail: { app_id: a.id } }));
      toast(`「${a.title}」을(를) 이 세션에 추가했습니다. 사이드바에서 AI와 함께 쓸 수 있습니다.`);
    }
  };

  const list = async (): Promise<void> => {
    root.replaceChildren(el('p', { class: 'pn-fine', text: '불러오는 중…' }));
    // ai-session은 OS의 기본 새 작업/세션 진입이 이미 정본이다. 설치 앱 목록에 중복 런처로 노출하지 않는다.
    //  분류체계 빌트인은 위키의 「분류 편집」 화면이다(#6689) — 여기 서면 화면 대신 대화가 열린다.
    const apps = (await listSessionApps()).filter((a) => a.id !== 'ai-session' && !(a.system && a.id === 'taxonomy'));
    if (ctx.dead()) return;
    if (!apps.length) {
      root.replaceChildren(el('div', { class: 'pn-empty' },
        el('b', { text: '설치된 앱이 없습니다.' }),
        el('p', { class: 'pn-fine', text: '관리자가 앱을 설치하면 여기서 열 수 있습니다.' })));
      return;
    }
    root.replaceChildren(el('div', { class: 'pn-apps-grid' }, ...apps.map((a) => {
      const hasUi = hasAppScreen(a) || a.system?.renderer === 'browser';
      const projectId = a.instances.project === 'global' ? null : ctx.id;
      //  붙일 수 있는 앱 = 세션 옆에 둘 화면이 있거나 AI 가 쓸 데이터가 있는 앱. 브라우저 같은 시스템 앱은 제 탭이 정본이다.
      const attachable = (hasAppScreen(a) || a.tables.length > 0) && !a.system;
      const openTab = (): void => { if (hasUi) void openInstalledApp(a, projectId); else void openAppSession(a.id, { title: a.title, projectId, anchor: tile }); };   // #6023 컴퓨터 고르기 창은 그 칸에 붙는다
      const tile = el('button', { class: 'pn-app', type: 'button',
        title: attachable ? '지금 보고 있는 세션 오른쪽에서 엽니다(세션이 없으면 위쪽 탭으로 엽니다)' : hasUi ? '상단 탭에서 앱 화면을 엽니다' : '상단 탭에서 이 앱의 도구만 쓰는 대화를 엽니다',
        onclick: () => { if (attachable && ctx.curSession()) void attach(a); else openTab(); } },
        el('span', { class: 'pn-app-ic' }, pnIcon(hasUi ? 'apps' : 'chat', 'pn-i')),   // #4233 앱 = 레일의 앱과 같은 각진 사각 넷
        el('b', { text: a.title }),
        el('span', { class: 'pn-fine', text: attachable ? '세션에 붙이기' : hasUi ? '앱 탭' : '대화 탭' }));
      // #3784 우클릭 — 붙이기 · 열기(앱 화면 / 대화) · 고칠 수 있는 사람
      bindCtx(tile, () => ({
        title: a.title, sub: hasUi ? '앱 화면' : '세션 목록',
        rows: [
          ...(attachable && ctx.curSession() ? [{ label: '이 세션에 붙이기', icon: 'plus', run: () => void attach(a) }] : []),
          hasUi ? { label: '앱 열기', icon: 'open', run: () => void openInstalledApp(a, projectId) } : { label: '앱 열기', icon: 'open', run: () => void openAppSession(a.id, { title: a.title, projectId, anchor: tile }) },
          //  #4225 — 누가 이 앱을 고칠 수 있나(기본 전원 · 앱마다 지정한 사람만). 관리자만, 기본 앱(빌트인)은 고칠 수 없어 없다.
          ...(hasScope('admin') && a.source.kind !== 'builtin' ? [{ sep: true, label: '' }, { label: '고칠 수 있는 사람', icon: 'people', hint: a.editMode === 'members' ? `${a.editMembers.length}명` : '전원',
            run: () => void openEditPolicyDialog({ id: a.id, title: a.title, editMode: a.editMode, editMembers: a.editMembers }, () => void list()) }] : []),
        ],
      }));
      return tile;
    })));
  };

  void list();
  return { root };
}

// ══ 미리보기 — 띄워 둔 화면을 웹 칸으로 보낸다 (원준 2026-08-21) ══════════
//  왜: 미리보기는 지금 앱 밖에서만 볼 수 있다. 주소를 복사해 새 탭에서 열고, 앱으로 돌아오려면 탭을 다시 찾는다.
//   화면을 고치는 동안 이 왕복이 계속 일어난다. 목록을 칸에 두고 누르면 **웹 칸**이 그 화면을 문다 — 곁칸을 새로
//   만들지 않는다(칸은 이미 있다. 없던 것은 '무엇을 띄울지 고르는 목록'뿐이다).
function previewPart(ctx: PartCtx): Part {
  const root = el('div', { class: 'pn-part pn-prev' });
  const listEl = el('div', { class: 'pn-prev-list' }, el('div', { class: 'pn-prev-msg', text: '불러오는 중…' }));
  root.append(listEl);
  let cur = '';                          // 지금 웹 칸에 실어 둔 것 — 목록에서 표시해 둔다

  // 상태를 사람 말로. 서버 값(running/preparing/…)을 그대로 두면 뜻을 사람이 해석해야 한다.
  const STATE: Record<string, { t: string; k: string }> = {
    running: { t: '켜져 있습니다', k: 'on' }, preparing: { t: '준비 중입니다', k: 'busy' },
    stopped: { t: '꺼져 있습니다', k: 'off' }, error: { t: '문제가 생겼습니다', k: 'bad' },
  };

  const draw = (rows: any[]): void => {
    if (!rows.length) { listEl.replaceChildren(el('div', { class: 'pn-prev-msg', text: '띄워 둔 미리보기가 없습니다.' })); return; }
    listEl.replaceChildren(...rows.map((p) => {
      const st = STATE[String(p.status)] || { t: String(p.status || ''), k: 'off' };
      const name = String(p.label || p.project_name || p.id || '');
      const meta = [p.id, p.branch, p.last_active_at ? relTime(p.last_active_at) : ''].filter(Boolean).join(' · ');
      const row = el('button', {
        class: 'pn-prev-row' + (p.url && p.url === cur ? ' is-on' : ''), type: 'button',
        title: p.url ? '웹 칸에서 엽니다' : '주소가 아직 없습니다',
        onclick: () => {
          if (!p.url) { toast('아직 주소가 없습니다. 미리보기가 준비되면 열립니다.'); return; }
          cur = String(p.url);
          openInWebPart(ctx, cur);
          for (const r of Array.from(listEl.querySelectorAll('.pn-prev-row'))) (r as HTMLElement).classList.remove('is-on');
          row.classList.add('is-on');
        },
      },
        el('span', { class: 'pn-prev-dot pn-prev-dot--' + st.k, title: st.t }),
        el('span', { class: 'pn-prev-b' },
          el('span', { class: 'pn-prev-t', text: name }),
          el('span', { class: 'pn-prev-m', text: meta })),
        pnIcon('ext', 'pn-i sm pn-prev-go')) as HTMLElement;
      // #3784 우클릭 — 열기(줄을 누른 것과 같다) · 새 창 · 링크 복사. 주소가 아직 없으면 할 일이 없다.
      bindCtx(row, () => (p.url ? {
        title: name, sub: meta || undefined,
        rows: [
          { label: '열기', icon: 'web', run: () => row.click() },
          { label: '새 창에서 열기', icon: 'window', run: () => window.open(String(p.url), '_blank', 'noopener') },
          { sep: true, label: '' },
          copyLinkRow(String(p.url)),
        ],
      } : null));
      return row;
    }));
  };

  const load = async (): Promise<void> => {
    if (ctx.dead()) return;
    try {
      const res: any = await api('/api/ui/preview-envs');
      const rows: any[] = (Array.isArray(res) ? res : (res && (res.envs || res.items || res.previews))) || [];
      // 켜진 것 먼저, 그다음 최근에 쓴 순 — 지금 볼 수 있는 것이 위로 온다.
      const rank = (x: any): number => (x.status === 'running' ? 0 : x.status === 'preparing' ? 1 : 2);
      rows.sort((a, b) => rank(a) - rank(b)
        || String(b.last_active_at || b.updated_at || '').localeCompare(String(a.last_active_at || a.updated_at || '')));
      if (!ctx.dead()) draw(rows);
    } catch (_) {
      if (!ctx.dead()) listEl.replaceChildren(el('div', { class: 'pn-prev-msg', text: '목록을 불러오지 못했습니다.' }));
    }
  };
  void load();
  return { root, tick: () => void load() };
}

export function makePart(type: PartType, ctx: PartCtx): Part {
  if (type === 'sessions') return sessionsPart(ctx);
  if (type === 'console') return consolePart(ctx);
  if (type === 'archive') return archivePart(ctx);
  if (type === 'web') return webPart(ctx);
  if (type === 'preview') return previewPart(ctx);
  if (type === 'editor') return viewerPart(ctx);
  if (type === 'files') return filesPart(ctx);
  if (type === 'sessfiles') return sessFilesPart(ctx);
  if (type === 'knowledge') return knowledgePart(ctx);
  if (type === 'kdoc') return knDocPart(ctx);
  if (type === 'tasks') return tasksPart(ctx);
  if (type === 'timeline') return timelinePart(ctx);
  if (type === 'apps') return appsPart(ctx);
  if (type === 'sessapp') return sessAppPart(ctx);
  if (type === 'sessask') return sessAskPart(ctx);
  return livDeskPart(ctx);
}
