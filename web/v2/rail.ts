// v2/rail.ts — 좌측 끝 **레일**(#2016, 원준 2026-08-26 "안 1 · 슬랙 그대로" → 2차 "슬랙 다시 보고" → 3차 "숨김 = B안").
//
//  슬랙 데스크톱 좌측 탭 레일을 그대로 옮긴다(헬프센터 스크린샷 2장 + 원준님 스크린샷으로 대조):
//   ⓪ 워크스페이스 — **타일 한 장 + 뒤에 겹친 타일**(스택). 누르면 슬랙과 같은 흰 팝오버:
//      [아이콘 · 이름 · 부제] 목록(지금 것은 고리) · ＋ 워크스페이스 추가 · 「레일 숨기기/펼치기」(패널 아이콘).
//   ① 구역 — 홈 · AI 세션 · 프로젝트 · 위키 · 리브. 슬랙의 홈·DM·나중에 자리.
//      ⚠ #5319(원준 2026-11-04 «세션 목록 프로젝트 위키 리브 다 빼버려도 될거같음 … 최근에 연 앱에 처음에 디폴트에
//       세션목록 프로젝트 위키 있게 하고 다른 앱 누르면 그거 가려지는 방식» · «기본 3개도 밀려나게»): 메인 줄엔 **홈만** 선다.
//       세션 목록 · 프로젝트 · 위키는 ② 최근 칸의 앱(terminal · projects2 · knowledge)으로 서고 — 처음엔 그 셋이 칸을 채우고,
//       다른 앱을 열면 밀려난다. 누르면 종전처럼 그 구역을 고른다(SEC_OF_APP). 리브는 레일에서 빠졌다(사이드바 · 폰 · 나 창의 입구는 그대로).
//      ⚠ [확인할 것] 구역은 걷었다(#4180, 회의 2026-09-21) — 사이드바와 겹치고 세션 알림만 쌓여 들어갈 이유가 없었다.
//       이제 「확인할 것」의 입구는 **홈 머리줄의 종**(notify-bell.ts)이고, 화면은 #/inbox 그대로다.
//      고른 구역이 곧 **사이드바의 내용**이다(side.ts). 리브만 구역이 아니라 '갈 곳'이다 — 리브 화면은
//      대화 한 장이라 사이드바가 바뀔 이유가 없다(활성 표시는 주소로 판정).
//   ② 최근 연 앱 — 헤어라인 아래. 맥 독의 '최근 사용' 구간. 5차: 꾹 눌러 위로 끌어 올리면 ①에 고정되고, ①은 끌어서 순서를 바꾼다.
//   ③ 발치 — 앱(런치패드) · 나(내 프로필·환경설정 #1843). 슬랙의 ＋ · 아바타 자리.
//
//  ⚠ 레일 폭은 **76px 고정**이다(원준 3차: "가로 늘리면 UI 바뀌는 거 없이 폭 고정" · #2061 "폭 넓혀줘"로 68→76). 종전의 232px 펼침 모드는
//   걷었다 — 상태는 **보임 / 숨김** 둘뿐. 숨기면 레일이 들고 있던 워크스페이스·구역·앱·나가 사이드바 머리와
//   발치로 들어간다(side.ts wsHead·appFoot — 안 B '머리글 드롭다운'). 되살리는 길은 셋: 사이드바 맨 윗줄
//   왼쪽 패널 단추 · 워크스페이스 팝오버 마지막 행 · ⌘⇧S.
//
//  ⚠ 구역은 **사람이 고를 때만** 바뀐다. 주소를 따라 저절로 바꾸면, 홈 목록에서 세션 하나를 여는 순간
//   사이드바가 통째로 [AI 세션]으로 갈아엎여 방금 보던 목록이 사라진다. 슬랙도 DM 탭에서 대화를 열어도
//   탭은 DM 에 머문다. 그래서 구역은 이 모듈의 상태이고 브라우저에 기억한다.
import { el, sayInto, focusMovedIntoFrame, navOn, personName, profileAvatar, state, toast } from '../core.js';
import { deviceStore, shellPrefStore, shellPrefsPush } from './shell-prefs.js';   // #2460 — 레일 순서는 계정, 접힘은 이 기기
import { APPS, appHref, appShown, forgetAppUse, installedAppDefs, openLaunchpad, primeInstalledApps, RECENT_STORE_KEY, setPadDockRows, visibleApps, type AppDef } from './apps.js';
import { viewOf } from '../lib/product-routes.js';
import { icon } from './icons.js';
import { popIn, popOut } from '../lib/pop-motion.js';   // #5869 안 05 — 메뉴의 등장 · 퇴장
import { PHONE_MQ } from '../lib/phone-layout.js';
import { appGlyphName } from '../lib/icon-paths.js';
import { appPropertiesRow } from './app-properties.js';
import { openMeModal } from './me-modal.js';
import { ctxMenu } from './panes-kit.js';   // 우클릭 메뉴 — 곁칸·프로젝트 행과 같은 부품
import { copyLinkRow, windowRow } from './ctx-registry.js';
import { type CtxRow } from './ctx-menu.js';
import {
  activeWorkspaceSlug, listWorkspaces, managedWorkspaces, myInvites, registerWorkspaceMenu, registryActive, switchWorkspace, workspaceFace, workspaceInfo,
  archiveWorkspace, createWorkspace, leaveWorkspace, workspaceMembers,
} from './switcher.js';
import { aiLoginScopeHint } from './ai-login-scope.js';   // #2476 — «AI 로그인은 워크스페이스마다 따로» 를 말할지·무슨 말로 할지의 정본
import { inboxSection, openMemberModal } from './ws-people.js';   // #1875 — 구성원 모달·나에게 온 초대
import { openCurrentWsSettings } from './ws-settings.js';   // #2188 — 워크스페이스 설정 모달
import { wsStatus } from '../lib/ws-status.js';   // #4122 — 행 상태(온라인·오프라인·만드는 중)의 정본
import { installedRecentKey, isInstalledRecentKey, mergeRailOrder, railLitKey, railRecentKeys } from '../lib/rail-lit.js';   // #3870 — 레일은 한 칸만 켠다(앱 화면에선 구역이 꺼진다) · 최근 칸은 누른다고 섞이지 않는다
import { sectionShown, type SideOwner } from '../lib/side-owner.js';   // #4632 — 이 화면에 서는 구역(구역과 같은 문은 그 구역 · 세션 화면에 위키는 홈)
import { omniKeyHint } from '../lib/omni-chord.js';   // #5319 레일 [검색] 칸의 단축키 이름 — 검색칸 · 우클릭 메뉴와 같은 이름

export type RailSection = 'home' | 'sess' | 'proj' | 'wiki';

export interface RailHooks {
  /** 개수 — 작업 중 세션 · 진행 중 프로젝트(구역 드롭다운의 부제). 알림 수는 레일이 아니라 홈의 종이 말한다(#4180). */
  counts?: () => { busy: number; projects: number };
  /** 지금 화면의 활성 키(main.ts activeKey) — 구역이 아닌 '갈 곳'(리브)의 활성 표시에 쓴다. */
  activeKey?: () => string;
  /** #4632 지금 화면의 사이드바 주인(lib/side-owner) — 앱 화면이면(구역 목록이 아니면) 구역 칸은 켜지지 않는다. 없으면 종전대로. */
  sideOwner?: () => SideOwner;
  /** 지금 화면에 서는 목록의 활성 키(lib/side-owner sideKeyOfRoute) — 통합한 앱의 목록 없는 화면에서는 그 앱에서 보던 목록의 것. 없으면 활성 키. */
  sideKey?: () => string;
  /** #5011 지금 화면이 설치한 앱(#/i/<인스턴스>)이면 그 앱 id — 활성 키는 'app:' 뿐이라 어느 앱인지 모른다. 레일의 그 앱 칸을 켠다. */
  installedAppId?: () => string | null;
  /** 구역이 바뀌었다 — 사이드바를 다시 그리고 그 구역의 첫 화면으로 간다. */
  onSection?: (sec: RailSection, opts: { navigate: boolean }) => void;
  /** 레일을 숨기거나 되살렸다 — 사이드바도 같이 다시 그린다(숨김에만 머리·발치에 워크스페이스·구역·앱·나가 선다). */
  onLayout?: () => void;
  /** #5319 4차 1안 — 레일 맨 위 [검색] 칸(사이드바를 접었을 때만 선다 — 47-v2-rail.css). 통합검색을 연다. */
  onSearch?: () => void;
}

// ── 구역 표 ──────────────────────────────────────────────────────────────────
//  ⚠ 구역의 **착지 주소는 여기 없다** — 셸(main.ts sectionRoute)이 정한다. [프로젝트]처럼 착지가 그때그때
//   달라지는 구역이 있어서다(#2061 즐겨찾기 맨 위 리스트). 여기 표에 route 를 되살리면 규칙이 둘이 된다.
export interface SecDef { key: RailSection; label: string; tab: string | null; icon: string }
const SECTIONS: SecDef[] = [
  { key: 'home', label: '홈', tab: null, icon: 'home' },
  //  'inbox'(확인할 것)는 #4180 에서 뺐다 — 저장된 구역·순서에 남은 옛 키는 init()·normalizeOrder 가 조용히 떨어뜨린다.
  { key: 'sess', label: '세션 목록', tab: 'terminal', icon: 'chat' },   // 말풍선 — 사이드바 세션 행과 같은 붓(원준 2026-08-26). 이름은 #4233(원준 2026-09-27)에서 「AI 세션」에서 바뀌었다 — 이 구역은 «지금까지 만든 세션을 모아 보고 찾는 자리» 다
  { key: 'proj', label: '프로젝트', tab: 'projects2', icon: 'proj' },
  { key: 'wiki', label: '지식', tab: 'knowledge', icon: 'wiki' },
];
//  구역이 아닌 '갈 곳' — 누르면 그 화면으로 가지만 사이드바는 바뀌지 않는다. 활성은 주소(activeKey)로 판정.
interface LinkDef { key: string; label: string; route: string; tab: string | null; icon: string }
const LINKS: LinkDef[] = [
  //  #4970 — 리브 진입점은 lib/liv-entry.ts 한 곳에서 켜고 끈다.
  //  #5319(원준 2026-11-04) — 레일의 [리브] 줄은 걷었다(«세션 목록 프로젝트 위키 리브 다 빼버려도»). 리브의 입구는 사이드바 지름길 ·
  //   폰 · 나 창에 그대로다. 저장된 순서에 남은 'liv' 키는 normalizeOrder 가 조용히 떨어뜨린다.
  //  ⚠ 자료(#2423)는 여기 없다 — 한때 있었고 걷었다(원준 2026-08-31): "고정해서 보이지 않고 맥락관리·사용가이드
  //   저 위계정도로 앱에서만 보이고, 눌러서 최근에 나오다가, 원하면 독에 고정하고 싶으면 하는 방식".
  //   즉 **레일에 줄을 얻는 것은 사람이 정한다.** 새 앱을 이 표에 더하면 그 결정을 우리가 대신 내리는 것이다 —
  //   구역만큼 늘 필요한 것이 아니라면 APPS 표(native)에 두고 런치패드·최근·독 고정에 맡겨라.
];
//  #5319 — 메인 줄(헤어라인 위)에 서는 구역. 나머지 구역(세션 목록 · 프로젝트 · 위키)은 최근 칸의 앱으로 선다.
const MAIN_SECS: readonly RailSection[] = ['home'];
//  구역과 같은 문인 앱 → 그 구역. 레일에선 이 앱 칸을 누르면 주소가 아니라 **구역을 고른다**(사이드바가 그 구역으로 바뀐다).
const SEC_OF_APP: Readonly<Record<string, RailSection>> = { terminal: 'sess', projects2: 'proj', knowledge: 'wiki' };
export function railSections(): SecDef[] { return SECTIONS.filter((s) => !s.tab || navOn(s.tab)); }
export function sectionDef(sec: RailSection): SecDef { return SECTIONS.find((s) => s.key === sec) || SECTIONS[0]; }

// ── 상태 ─────────────────────────────────────────────────────────────────────
const SEC_STORE = 'lively_v2_rail_sec';
const HIDE_STORE = deviceStore('lively_v2_rail_hidden');   // ⚠ 이름에 `_KEY` 를 쓰지 않는다 — gitleaks 가 시크릿으로 오인한다(#1954)
//  메인 그룹 순서 — 구역 · 리브 · 독에 고정한 앱을 **한 줄**로(사람이 정한 순서, 5차).
//  #2460 — **계정에 둔다**: 끌어서 정한 자리는 이 창의 사실이 아니라 그 사람의 결정이다.
const MAIN_STORE = shellPrefStore('lively_v2_rail_main', 'list');
const PIN_STORE = deviceStore('lively_v2_rail_pins');      // 4차의 기억(고정 앱만 따로) — 5차 첫 로드에 MAIN_STORE 로 옮기고 지운다.
//  자료를 독에서 한 번 내렸다는 표식(#2423) — 아래 init() 주석. 한 번만 하고, 그 뒤엔 사람의 결정이 이긴다.
//  ⚠ 이 기기에 둔다(deviceStore): «한 번 내렸나» 는 그 사람의 결정이 아니라 이 브라우저가 옛 기본값을 이미
//   청소했다는 사실이다. 계정에 올리면 다른 기기의 옛 순서를 청소할 기회가 사라진다.
const SRC_UNPIN_STORE = deviceStore('lively_v2_rail_src_unpinned');
const RECENT_N = 4;
//  #5550(원준 2026-11-16 «고정 앱을 <홈>, <수집·증류> 이거만 있게 · 나머지는 다 바둑판 앱 안에 · 최근 앱도 처음엔 아무것도 안 뜨게») —
//   메인 줄의 기본 고정은 홈 + 수집·증류(context) 둘이다. 자료(#5319 4차에 홈 뒤에 고정했던 것)는 ⊞ 앱 찾기로 내려간다.
//   ⚠ 종전 #5319 의 두 장치 — 구역 셋(세션 목록 · 프로젝트 · 위키)을 최근 기록에 끼우기 · 자료를 홈 뒤에 고정 — 는 걷었다.
//   이 기기에서 **한 번** 자료를 내리고 수집·증류를 홈 뒤에 세운다. 그 뒤엔 사람의 결정(끌기 · 독에서 빼기)이 이긴다(SRC_UNPIN_STORE 와 같은 꼴).
//  #6065(2026-12-10 원준 «외부 앱 연결 앱을 격상하고 수집·증류 앱을 격하») — 고정 둘째 자리는 이제 가져오기(connect)다.
//   수집·증류는 독에서 내려가 가져오기 › 수집 · 지식 설정 과 ⊞ 앱 찾기에서 연다. 이 기기에서 **한 번** 바꾸고(표식 키를 새로 — 5550 을 이미 밟은 기기도 한 번 더),
//   그 뒤엔 사람의 결정(끌기 · 다시 고정)이 이긴다.
const CTX_PIN_STORE = deviceStore('lively_v2_rail_import_pinned_6065');
const CTX_PIN_KEY = 'connect';
/** 자료 · 수집·증류를 내리고 가져오기를 홈 바로 뒤(없으면 맨 앞)에 끼운 순서 — 이미 있으면 그 자리 그대로. */
function withCtxPinned(list: readonly string[]): string[] {
  const out = list.filter((k) => k !== 'sources' && k !== 'context');
  if (out.includes(CTX_PIN_KEY)) return out;
  const h = out.indexOf('home');
  out.splice(h >= 0 ? h + 1 : 0, 0, CTX_PIN_KEY);
  return out;
}
/**
 * 가져오기 칸의 숫자 배지(#6065 시안 «손볼 것이 맨 위 한 줄과 레일 배지로») — 다시 로그인 · 범위 정하기 · 멈춘 수집처럼 손볼 앱 수.
 *  가져오기 화면이 칸 상태를 읽을 때마다, 그리고 부팅 때 한 번 알려 준다(setRailImportBadge). 0 이면 배지가 없다.
 */
let importFix = 0;
function paintImportBadge(it: HTMLElement): void {
  let b = it.querySelector<HTMLElement>('.v2-rail-bd');
  if (!importFix) { b?.remove(); return; }
  if (!b) { b = el('span', { class: 'v2-rail-bd', 'aria-hidden': 'true' }) as HTMLElement; it.append(b); }
  b.textContent = importFix > 9 ? '9+' : String(importFix);
}
export function setRailImportBadge(n: number): void {
  const v = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  if (v === importFix) return;
  importFix = v;
  for (const it of Array.from(document.querySelectorAll<HTMLElement>(`.v2-rail-it[data-app="${CTX_PIN_KEY}"]`))) paintImportBadge(it);
}
const NARROW_MQ = '(max-width: 900px)';   // mobile.ts MOBILE_MQ 와 같은 값 — 좁은 폭에선 레일이 늘 아이콘으로 선다(47-v2-rail.css)

let section: RailSection = 'home';
let hidden = false;
let host: HTMLElement | null = null;
let hooks: RailHooks = {};
let inited = false;
//  이번 로드의 init() 이 #2423 '자료 독 내리기' 청소를 실행했나 — 정본이 도착하면 거기에도 한 번 반영한다.
let cleanedSrcThisLoad = false;
//  이번 로드의 init() 이 #5550 수집·증류 고정을 했나 — 정본(서버)이 도착하면 거기에도 한 번 더 끼우고 올린다.
let pinnedCtxThisLoad = false;
let spaces: Array<{ slug: string; name: string; kind: string; is_primary?: boolean; role?: string | null; member_count?: number | null; kind_effective?: string; pending_invites?: number }> = [];
let order: string[] = [];   // 메인 그룹 — 구역·리브 키와 고정한 앱 키가 섞여 선다(표시 순서 그대로)

function init(): void {
  if (inited) return;
  inited = true;
  order = defaultOrder();
  try {
    const s = localStorage.getItem(SEC_STORE) as RailSection | null;
    if (s && SECTIONS.some((x) => x.key === s)) section = s;
    hidden = localStorage.getItem(HIDE_STORE) === '1';
    const raw = localStorage.getItem(MAIN_STORE);
    if (raw) order = normalizeOrder(JSON.parse(raw));
    else {   // 4차(고정 앱만 따로) → 5차(메인 한 줄): 기본 순서 뒤에 고정했던 앱을 잇는다
      const p = JSON.parse(localStorage.getItem(PIN_STORE) || '[]');
      order = normalizeOrder([...defaultOrder(), ...(Array.isArray(p) ? p : [])]);
      localStorage.removeItem(PIN_STORE);
      if (Array.isArray(p) && p.length) localStorage.setItem(MAIN_STORE, JSON.stringify(order));   // 옮긴 것을 바로 적는다 — 안 적으면 다음 로드에 사라진다
    }
    //  자료를 독에서 **한 번만** 내린다(#2423). 종전 기본 순서(defaultOrder)가 자료를 못 박아 갖고 있었으므로,
    //   저장된 순서에 남아 있는 'sources' 는 사람이 고정한 것이 아니라 **옛 기본값의 흔적**이다. 표식을 남겨
    //   두 번 내리지 않는다 — 사람이 다시 고정하면 그 결정이 그대로 산다.
    if (!localStorage.getItem(SRC_UNPIN_STORE)) {
      localStorage.setItem(SRC_UNPIN_STORE, '1');
      cleanedSrcThisLoad = true;   // ⚠ 아래 reloadRailPrefs 주석 — 정본이 도착한 뒤 한 번 더 내려야 실제로 내려간다
      if (order.includes('sources')) { order = order.filter((k) => k !== 'sources'); localStorage.setItem(MAIN_STORE, JSON.stringify(order)); }
    }
    //  #5550 — 자료를 내리고 수집·증류를 홈 뒤에 **한 번** 세운다. 위 #2423 청소보다 **뒤에** 둔다.
    if (!localStorage.getItem(CTX_PIN_STORE)) {
      localStorage.setItem(CTX_PIN_STORE, '1');
      pinnedCtxThisLoad = true;
      cleanedSrcThisLoad = false;   // 자료 내리기는 아래 고정이 함께 한다 — 정본에 따로 다시 하지 않는다
      const next = normalizeOrder(withCtxPinned(order));
      if (JSON.stringify(next) !== JSON.stringify(order)) { order = next; localStorage.setItem(MAIN_STORE, JSON.stringify(order)); }
    }
    localStorage.removeItem('lively_v2_rail_open');   // 232px 펼침 모드(2차)의 기억 — 이제 뜻이 없다
  } catch (_) { /* 못 읽어도 홈·보임으로 선다 */ }
  void listWorkspaces().then((rows) => { if (rows.length) { spaces = rows; drawRail(); } });
}

/**
 * 서버 정본이 캐시를 덮었다 — 레일 순서를 그 값으로 갈아끼운다 (#2460).
 *  order 는 init 에서 한 번 읽어 모듈이 들고 도는 값이라, 다시 읽지 않으면 다른 기기에서 정한 자리가
 *  이 창에 반영되지 않는다. 구역(SEC_STORE)·접힘(HIDE_STORE)은 이 기기의 것이라 건드리지 않는다.
 */
export function reloadRailPrefs(): void {
  if (!inited) return;
  const hadSources = order.includes('sources');
  try {
    const raw = localStorage.getItem(MAIN_STORE);
    order = raw ? normalizeOrder(JSON.parse(raw)) : defaultOrder();
  } catch (_) { return; }   // 못 읽으면 들고 있던 순서 그대로
  //  ⚠ #2423 청소를 여기서 **한 번 더** 한다. init() 의 청소는 캐시만 고치는데, 그 직후 이 함수가 서버 정본
  //   (아직 옛 기본값의 'sources' 를 든 사본)으로 order 를 갈아끼우므로 청소가 그대로 되돌려진다 — 표식은
  //   이미 서 있어 두 번 다시 돌지 않는다. 그래서 **이번 로드에 청소한 경우에만** 정본에도 반영한다.
  //   (표식 자체는 init() 이 세우므로 «브라우저당 한 번» 은 그대로다 — 사람이 나중에 다시 고정하면 그 결정이 산다.)
  //  #3887 — 이 청소는 **정본이 옛 기본값을 되돌려 놓은 그 한 번**에만 돈다: 표식을 한 번 쓰면 내리고, 다시 읽기 전
  //   순서에 이미 'sources' 가 있었다면(이 페이지에서 사람이 다시 고정했다) 건드리지 않는다. 다시 읽기는 부팅 동기 말고도
  //   저장 응답(onShellPrefsAdopted)마다 불린다 — 표식이 페이지 내내 서 있으면 그때마다 사람의 고정을 서버에서 지웠다.
  const cleanNow = cleanedSrcThisLoad && !hadSources;
  cleanedSrcThisLoad = false;
  if (cleanNow && order.includes('sources')) {
    order = order.filter((k) => k !== 'sources');
    try { localStorage.setItem(MAIN_STORE, JSON.stringify(order)); } catch (_) { /* 이번 화면은 된다 */ }
    shellPrefsPush();   // 정본에도 내려야 다른 기기·다음 로드가 다시 밀어 넣지 않는다
  }
  //  #5550 — 이번 로드에 처음 수집·증류를 고정했다면 정본에도 한 번(그 뒤 다시 읽기는 사람이 정한 순서를 그대로 둔다).
  const pinNow = pinnedCtxThisLoad;
  pinnedCtxThisLoad = false;
  if (pinNow) {
    const next = normalizeOrder(withCtxPinned(order));
    if (JSON.stringify(next) !== JSON.stringify(order)) {
      order = next;
      try { localStorage.setItem(MAIN_STORE, JSON.stringify(order)); } catch (_) { /* 이번 화면은 된다 */ }
      shellPrefsPush();
    }
  }
  drawRail();
}

//  ⚠ init() 을 먼저 부른다 — 이 게터는 레일이 그려지기 **전에도** 불린다(부팅 때 탭이 되살아나는 순간 등).
//   그때 기본값 'home' 을 돌려주면 부른 쪽은 '사람이 홈을 골랐다'로 읽는다. 실측(#2061): 위키에서 새로고침했는데
//   되살아난 탭이 홈 자리로 기록돼 [홈] 이 기억하던 세션을 잃었다.
export function railSection(): RailSection { init(); return section; }
/** 지금 화면에 **서는** 구역 — 기억한 구역에서 이 화면의 것이 아닌 구역만 비킨다(lib/side-owner sectionShown). 사이드바 · 레일 켜짐 · 폰 탭 바가 같은 값을 쓴다. */
export function railShownSection(): RailSection { init(); return sectionShown((hooks.sideKey || hooks.activeKey)?.() || '', section); }
/** 레일이 숨겨져 있는가 — 좁은 폭에선 늘 '아니오'(거기선 CSS 가 레일을 아이콘으로 세운다). */
export function railIsHidden(): boolean { return hidden && !window.matchMedia(NARROW_MQ).matches; }

export function setRailSection(sec: RailSection, opts?: { navigate?: boolean }): void {
  if (!SECTIONS.some((s) => s.key === sec)) return;
  const changed = section !== sec;
  section = sec;
  try { localStorage.setItem(SEC_STORE, sec); } catch (_) { /* 이번 화면은 된다 */ }
  drawRail();
  //  navigate 를 **명시**하면 그 뜻이 이긴다 — 폰 아래 탭 바(v2/mobile.ts)는 구역을 바꾸되 주소는 옮기지 않는다(목록을
  //   화면 한 장으로 열 뿐이라, 착지 주소로 가면 hashchange 가 방금 연 목록을 닫는다 #4088). 생략하면 종전대로 «바뀌면 간다».
  hooks.onSection?.(sec, { navigate: opts && typeof opts.navigate === 'boolean' ? opts.navigate : changed });
}

/**
 * 구역을 **조용히** 되돌린다 — 이동도 없고 훅에도 알리지 않는다 (#2230).
 *
 * 워크스페이스 전환 부팅에서 셸(main.ts)이 부른다. 전환의 도착지는 홈인데(#2171) 구역은 **이 기기의
 *  기억**이라 옮겨 가도 [위키]·[프로젝트]에 그대로 머물렀다 — 본문은 홈인데 레일만 딴 곳을 가리키는 어긋남.
 *
 * ⚠ 여기서 setRailSection 을 쓰면 안 된다 — 그건 `hooks.onSection` 으로 **주소까지 옮긴다**(그러면
 *  홈 구역의 '두고 간 자리'로 다시 끌려가, 전환의 도착지를 홈으로 되돌리려는 이 부름이 자기를 무효로 만든다).
 */
export function resetRailSection(sec: RailSection): void {
  if (!SECTIONS.some((s) => s.key === sec)) return;
  init();
  section = sec;
  try { localStorage.setItem(SEC_STORE, sec); } catch (_) { /* 이번 화면은 된다 */ }
  drawRail();   // 아직 마운트 전이면 아무 일도 안 한다(host 가드) — 곧 mountRail 이 이 값으로 그린다
}

export function toggleRail(): void {
  hidden = !hidden;
  try { localStorage.setItem(HIDE_STORE, hidden ? '1' : '0'); } catch (_) { /* 이번 화면은 된다 */ }
  closePopover();
  drawRail();
  hooks.onLayout?.();
}

// ── 최근 앱 — #5319 부터 구역과 같은 문(세션 목록 · 프로젝트 · 위키)도 여기 선다(메인 줄에서 구역 칸이 빠졌으므로 같은 문이 둘이 되지 않는다). ──
function recentForRail(n: number): AppDef[] {
  let keys: string[] = [];
  //  ⚠ 키를 여기서 다시 적지 않는다 — apps.ts 가 내보내는 RECENT_STORE_KEY 와 **같은 자리**를
  //   읽어야 한다. 사본을 두면 워크스페이스 접미사가 한쪽에만 붙어 레일만 남의 워크스페이스 기록을 본다(#1875).
  try { const v = JSON.parse(localStorage.getItem(RECENT_STORE_KEY) || '[]'); if (Array.isArray(v)) keys = v.filter((x) => typeof x === 'string'); }
  catch (_) { /* 기록이 없으면 표 순서로 채운다 */ }
  //  hidden(#2199): 문이 다른 곳에 있는 앱 · 구역과 같은 문 · 이미 메인에 고정한 앱 · 꺼진 앱은 설 수 없다.
  //  #4769 설치한 앱(구성원 앱 — 팀 채널 · 장표 수정)도 선다. 앱 표 뒤에 서고, 기록(`i:` 키)에 있는 것만 들어온다(railRecentKeys 가 거른다).
  //  #5011 독에 고정한 설치 앱은 최근 칸에 또 서지 않는다(앱 표의 앱과 같은 규칙).
  //  #5319 — 구역과 같은 문(세션 목록 · 프로젝트 · 위키)도 이제 최근 칸에 선다. (#5550 부터는 기록에 있을 때만 — 아래.)
  keys = keys.map(key => viewOf(key)?.key || key);
  const eligible = [...visibleApps().filter((a) => !order.includes(a.key)),
    ...installedAppDefs().filter((a) => !order.includes(a.key))];
  //  #5550 — 기록에 있는 앱만 선다. 기록이 모자라도 표 순서로 **채우지 않는다**(원준 «최근 앱도 처음엔 아무것도 안 뜨게») —
  //   처음 로그인한 사람의 레일엔 고정한 둘(홈 · 수집·증류)만 선다. 다른 앱은 ⊞ 앱 찾기에서 열면 그때 여기 선다.
  //  칸 순서는 연 순서가 아니라 앱 표 순서다(#3870) — 누를 때마다 칸이 섞이면 방금 누른 자리에 딴 앱이 선다.
  const opened = eligible.map((a) => a.key).filter((k) => keys.includes(k));
  return railRecentKeys(keys, opened, n).map((k) => eligible.find((a) => a.key === k) as AppDef);
}
/** 지금 켜질 칸 하나(#3870) — 앱 화면이면 기억한 구역은 꺼진다. 레일과 구역 드롭다운이 같은 잣대를 쓴다. */
function litKey(): string {
  //  #4632 — 앱 화면(설정 · 확인할 것 · 앱 인스턴스처럼 레일에 제 칸이 없는 앱)에선 구역 칸을 켜지 않는다(owner — lib/rail-lit).
  //  #5011 — 설치한 앱의 화면(#/i/…)은 활성 키가 'app:' 하나라, 셸이 알려 준 앱 id 로 그 앱의 칸(`i:<id>`)을 켠다.
  const inst = hooks.installedAppId?.() || null;
  const at = hooks.activeKey?.() || '';
  //  앱별 휴지통은 그 앱의 칸을, 웹 브라우저 안의 암호 관리는 웹 브라우저 칸을 켠다.
  const ak = inst ? installedRecentKey(inst) : at === 'trash' ? hooks.sideKey?.() || at : at === 'passwords' ? installedRecentKey('browser') : at;
  return railLitKey(ak, railShownSection(), LINKS.map((l) => l.key),
    [...APPS.filter((a) => !a.hidden).map((a) => a.key), ...installedAppDefs().map((a) => a.key)], hooks.sideOwner?.());
}
/** 이 칸(앱 키)이 켜졌나 — 구역과 같은 문의 앱은 그 구역이 켜져도 켜진다(#5319 — 구역 칸이 레일에서 빠지고 최근 칸의 앱이 그 자리를 맡는다). */
function appLit(key: string, lit: string): boolean {
  return lit === key || (!!SEC_OF_APP[key] && SEC_OF_APP[key] === lit)
    || (!order.includes(lit) && viewOf(lit)?.key === key);
}
/** 레일 칸의 앱을 연다 — 구역과 같은 문이면 구역을 고르고(사이드바가 바뀐다), 아니면 그 앱 주소로 간다. */
function openRailApp(a: AppDef): void {
  const sec = SEC_OF_APP[a.key];
  if (sec) setRailSection(sec, { navigate: true }); else location.hash = appHref(a);
}
/** 레일에서 켜진 구역 — 앱 화면이면 ''(폰 아래 탭 바가 같은 잣대로 켠다). */
export function railLitSection(): RailSection | '' {
  init(); const k = litKey();
  return SECTIONS.some((s) => s.key === k) ? (k as RailSection) : (SEC_OF_APP[k] || '');   // #5319 앱 화면(#/app/terminal …)도 그 구역의 칸
}

// ── 워크스페이스 — 스택 타일 + 슬랙식 팝오버 ─────────────────────────────────
function wsTile(w: { name: string; kind: string }, cls: string): HTMLElement {
  //  얼굴의 출처는 switcher.workspaceFace 하나다(#1875) — 여기서 따로 그리면 같은 워크스페이스가 자리마다 다른 색이 된다.
  return workspaceFace(w, cls);
}

/** 문패 = 타일 한 장 + 뒤에 겹친 타일(슬랙의 그 스택). 레일 맨 위에도, 레일을 숨겼을 땐 사이드바 머리에도 선다. */
export function stackTile(opts?: { small?: boolean; label?: boolean }): HTMLElement {
  const w = workspaceInfo();
  const kindText = w.kind === 'personal' ? '개인' : '팀';
  return el('button', {
    class: 'v2-rail-stack' + (opts && opts.small ? ' sm' : '') + (opts && opts.label ? ' v2-side-wsbtn' : ''), type: 'button', 'aria-haspopup': 'menu',
    title: `${w.name} (${kindText} 워크스페이스). 누르면 워크스페이스 메뉴가 열립니다`,
    onclick: (e: Event) => { e.preventDefault(); if (popEl) closePopover(); else openPopover(e.currentTarget as HTMLElement); },
  },
    el('span', { class: 'v2-rail-stack-t' }, wsTile(w, 'v2-wscard-big')),
    opts && opts.label ? el('span', { class: 'v2-side-wsbtn-n', text: w.name }) : null,
    opts && opts.label ? el('span', { class: 'v2-ws-car', 'aria-hidden': 'true', glyph: '▾' }) : null);
}

let popEl: HTMLElement | null = null;
function closePopover(): void {
  if (!popEl) return;
  const pe = popEl; popEl = null;
  popOut(pe, () => pe.remove(), wsSheet(pe) ? 280 : 0);   // #5869 안 05 — 포인터로 연 메뉴만 140ms 에 닫힌다 · 폰의 아래 판은 내려가는 시간(50-mobile.css .v2-wspop.pop-out)
  document.documentElement.classList.remove('v2-wspop-open');
  document.removeEventListener('mousedown', onDocDown, true);
  document.removeEventListener('keydown', onDocKey, true);
  window.removeEventListener('blur', onWinBlur);
}
function onDocDown(e: MouseEvent): void {
  const t = e.target as HTMLElement;
  if (popEl && !popEl.contains(t) && !t.closest('.v2-rail-stack') && !t.closest('.v2-secdd') && !t.closest('.v2-ws') && !t.closest('.v2-mws')) closePopover();   // .v2-mws — 폰 맨 윗줄 타일(#5615): 제 클릭이 여닫기다
}
function onDocKey(e: KeyboardEvent): void { if (e.key === 'Escape') closePopover(); }
//  #3870 — 본문(앱 액자·세션 터미널)을 누른 것은 위 mousedown 에 오지 않는다. 그걸 안 받으면 메뉴는 빈 사이드바를
//   찾아 눌러야만 닫혔다(원준 2026-09-13 "억지로 빈화면 찾아서 눌러야"). 프레임이 포커스를 가져간 blur 로 받는다.
function onWinBlur(): void { if (focusMovedIntoFrame()) closePopover(); }
/** 워크스페이스 메뉴가 폰에서 아래 판으로 서는가 — 그때는 자라나는 대신 올라오고 내려간다(#6761). */
const wsSheet = (pop: HTMLElement): boolean => pop.classList.contains('v2-wspop') && window.matchMedia(PHONE_MQ).matches;
function place(pop: HTMLElement, anchor: HTMLElement, below: boolean): void {
  const r = anchor.getBoundingClientRect();
  pop.style.left = Math.round(below ? Math.max(8, r.left) : r.right + 8) + 'px';
  pop.style.top = Math.round(below ? r.bottom + 6 : Math.max(8, r.top)) + 'px';
  document.body.append(pop);
  popEl = pop;
  if (wsSheet(pop)) {
    //  판 안에서 다른 칸으로 넘어갈 때(추가 · 뒤로)는 같은 판의 내용만 바뀐 것이다 — 내려가던 앞 판을 바로 떼고 새 판을 그 자리에 세운다.
    const old = document.querySelector<HTMLElement>('.v2-wspop.pop-out');
    if (old && old !== pop) { old.remove(); pop.style.transition = 'none'; requestAnimationFrame(() => requestAnimationFrame(() => { pop.style.transition = ''; })); }
  } else popIn(pop);   // #5869 안 05 — 누른 자리에서 자라난다(키보드로 열면 그대로 선다). 폰의 아래 판은 CSS @starting-style 이 올린다
  if (pop.classList.contains('v2-wspop')) document.documentElement.classList.add('v2-wspop-open');   // 폰 배경막 · 아이폰 앱 상단 바의 펼침 표시
  window.setTimeout(() => {
    document.addEventListener('mousedown', onDocDown, true); document.addEventListener('keydown', onDocKey, true);
    window.addEventListener('blur', onWinBlur);
  }, 0);
}

/**
 * 워크스페이스 메뉴 — 슬랙의 워크스페이스 팝오버. **이것 하나가 유일한 메뉴다**(#1875, 원준 2026-08-26).
 *  종전엔 이 팝오버와 옛 스위처 메뉴(switcher.ts openMenu)가 같이 살았다 — 「워크스페이스 추가」를 누르면
 *  옛 메뉴가 떴고, 사이드바 머리의 이름을 눌러도 옛 메뉴가 떴다. 같은 목록이 두 벌, 생김새는 두 시대.
 *  옛 메뉴가 갖고 있던 기능(만들기 · 이름 바꾸기 · 보관 · 팀 연결 · 승격 승인)을 **이 문법의 하위 판**으로
 *  옮기고, 문패·이름·타일이 무엇을 눌러도 여기로 오게 했다(switcher.registerWorkspaceMenu).
 *
 *  행 순서 — 나에게 온 초대(있을 때) · 워크스페이스 목록 · 구성원 · 설정 · 추가.
 */
/** 열려 있으면 닫는다 — 아이폰 앱의 상단 바를 눌러 판을 물릴 때(#6761 phone-chrome.ts). */
export function closeWorkspacePopover(): void { closePopover(); }
export function openWorkspacePopover(anchor: HTMLElement): void {
  if (popEl) { closePopover(); return; }
  openPopover(anchor);
}

type WsMenuRow = WsRow & { kind: string; active: boolean; enter_url?: string; tenant_state?: string | null };
function wsMenuRows(): WsMenuRow[] {
  const cur = workspaceInfo();
  const curSlug = activeWorkspaceSlug();
  return spaces.length
    //  ★ 종류는 저장된 kind 가 아니라 **지금 명부에 몇 명인가**에서 나온다(#1875 kind_effective).
    //  '지금 여기'의 판정 — 셀프호스트는 브라우저가 고른 slug 로, **매니지드는 서버가 준 is_current 로**.
    //   매니지드에선 워크스페이스마다 게이트웨이가 달라 브라우저에 고른 값이 없다(주소 자체가 답이다).
    ? spaces.map((w) => ({ slug: String(w.slug), name: String(w.name || w.slug), kind: String(w.kind_effective || w.kind || 'team'),
        active: typeof (w as any).is_current === 'boolean'
          ? !!(w as any).is_current
          : (w.slug === curSlug || (!!w.is_primary && curSlug === 'primary')),
        enter_url: (w as any).enter_url, tenant_state: (w as any).tenant_state,
        //  #1875 D5″ — ✕ 가 어느 문을 여는지는 이 셋이 정한다(인원 · 어드민 수 · 내 역할).
        //   행마다 다르므로 «지금 워크스페이스»의 값이 아니라 그 행의 값을 그대로 들고 다닌다.
        is_primary: !!w.is_primary || String(w.slug) === 'primary',
        role: (w as any).role ?? null,
        member_count: typeof w.member_count === 'number' ? w.member_count : null,
        owner_count: typeof (w as any).owner_count === 'number' ? (w as any).owner_count : null,
        //  #2188 — 사람이 정한 얼굴. 타일(workspaceFace)과 설정 모달이 이 값으로 그린다.
        face: (w as any).face ?? null }))
    : [{ slug: 'primary', name: cur.name, kind: cur.kind, active: true, is_primary: true, role: null, member_count: null, owner_count: null, face: null }];
}
function openPopover(anchor: HTMLElement): void {
  closePopover();
  const rows = wsMenuRows();

  //  #1875 — 나에게 온 초대는 **맨 위**. 내가 결정해 줘야 저쪽이 기다림을 멈추고, '내가 갈 수 있는 곳'이라
  //   워크스페이스 목록과 같은 질문에 답한다.
  const inbox = inboxSection(myInvites(), (accepted) => {
    closePopover();
    if (accepted) switchWorkspace(accepted.slug);
    else void refreshSpaces();
  });

  const pop = el('div', { class: 'v2-wspop', role: 'menu', 'aria-label': '워크스페이스' },
    ...(inbox ? [inbox, hr()] : []),
    //  #1875 — 각 워크스페이스 행 오른쪽에 「사람 추가」 아이콘. 초대는 목록의 형제 항목이 아니라 **그 워크스페이스에
    //   딸린 행동**이라, 어느 워크스페이스에 넣는지가 그 자리에서 보인다(원준 2026-08-26 "어디서 추가하는지 느낌이 안 온다").
    //   행 전체는 전환, 아이콘만 모달 — 버튼 안 버튼을 피하려 div 로 감싼다.
    ...rows.map((w) => el('div', { class: 'v2-wspop-row' + (w.active ? ' cur' : '') },
      el('button', { class: 'v2-wspop-switch', type: 'button', role: 'menuitemradio', 'aria-checked': String(w.active), 'data-ctx-name': w.active ? '' : '열기',
        title: w.active ? '지금 이 워크스페이스예요' : (wsStatus(w.tenant_state)?.title || `${w.name} 워크스페이스로 전환`),
        onclick: () => { closePopover(); if (!w.active) switchWorkspace(w.slug, (w as any).enter_url); } },
        wsTile(w, 'v2-wscard-big'),
        //  #2188 — 매니지드에서 갓 만든 워크스페이스는 뜨는 데 시간이 걸린다(테넌트 프로비저닝).
        //   목록에는 **바로** 세우되 상태를 사실대로 말한다 — 안 그러면 눌렀을 때 빈 화면을 만난다.
        //  #4122(원준 2026-09-21) — 종전엔 running 이 아니면 전부 «준비 중이에요 — 곧 열립니다» 였는데 실제로는
        //   셋 다 절전(stopped)이었다. 켜짐·꺼짐·만드는 중을 점 하나와 한 낱말로 가른다(판정은 lib/ws-status.ts).
        wsRowText(w)),
      addPeopleBtn(w), exitBtn(w))),
    //  #1875 D5″ — 워크스페이스가 하나도 없을 때(매니지드에서 마지막 것을 지운 직후). 다른 줄을 그리면
    //   **누를 수 없는 것을 그리는 것**이라 거짓이다 — 할 일이 하나뿐이니 그 하나만 남긴다.
    rows.length ? null : hint('워크스페이스가 하나도 없어요. 하나 만들면 거기서 다시 시작합니다.'),
    hr(),
    //  설정 — 이름 · 연결한 팀 · 보관. 만든 사람(owner)만. 종전엔 목록 행 옆 ✎ ✕ 였다(무엇인지 읽히지 않았다).
    //  #1875 D5″ — 종전엔 여기에 「워크스페이스 나가기」 줄이, 설정 판 안엔 「보관/나가기」가 따로 있었다.
    //   둘 다 **지금 워크스페이스**만 다뤘고, 이제 행마다 ✕ 가 그 일을 한다(어느 워크스페이스인지가
    //   행에서 이미 보인다). 같은 일을 하는 문을 셋 두면 어느 것이 진짜인지가 사라진다 — 걷었다.
    //  추가 — 누르면 **바로 만드는 판**이 뜬다(종전엔 옛 메뉴 전체가 떴다 — "저 드롭다운으로 보내는 이유를 모르겠음").
    //  #4122 — 부제가 «무엇이 만들어지고 어떻게 팀이 되나» 를 말한다(종전 «혼자 시작합니다 — 사람을 부르면 팀이 됩니다»).
    //   두 줄이 되는 길이라 이 줄만 접히게 둔다(.wrap).
    row('plus', '워크스페이스 추가', '', () => openCreatePanel(anchor), { subWrap: true }),
    //  #2188 설정(2026-08-31 장원준: "여기 밑에 설정 버튼 하나, 누르면 모달") — **모두에게** 보인다.
    //   종전 설정 판은 owner 에게만 열려 구성원·비admin 은 구성원 목록조차 볼 문이 없었다. 모달 안에서
    //   저마다 할 수 있는 만큼만 열린다(이름·아바타는 owner, 나머지는 열람).
    row('gear', '워크스페이스 설정', '', () => openCurrentWsSettings(rows as never)),
    //  「레일 숨기기」 행은 뺐다(원준 2026-08-26 "여기 있어야 할 이유가 없음") — 레일 여닫기는 창 맨 윗줄
    //   패널 단추와 ⌘⇧S 의 일이지 워크스페이스 메뉴의 일이 아니다.
    ) as HTMLElement;
  place(pop, anchor, !!anchor.closest('.v2-side'));
}

// ── 팝오버 부품 — 행·제목·구분선. 하위 판(구성원·설정·추가)도 같은 부품으로 그린다(문법이 하나여야 한 메뉴로 읽힌다). ──
const hr = (): HTMLElement => el('div', { class: 'v2-wspop-hr', role: 'separator' });
const tt = (b: string, sub: string, wrap?: boolean): HTMLElement =>
  el('span', { class: 'v2-wspop-tt' }, el('b', { text: b }), sub ? el('span', wrap ? { class: 'wrap', text: sub } : { text: sub }) : null);
/** 워크스페이스 행의 이름 + 부제. 부제 = 종류(개인/팀) + 상태(온라인·오프라인·만드는 중 — 매니지드만). */
function wsRowText(w: { name: string; kind: string; tenant_state?: string | null }): HTMLElement {
  const st = wsStatus(w.tenant_state);
  return el('span', { class: 'v2-wspop-tt' }, el('b', { text: w.name }),
    el('span', {}, w.kind === 'personal' ? '개인 워크스페이스' : '팀 워크스페이스',
      st ? el('i', { class: 'v2-wspop-st ' + st.tone, text: st.text }) : null));
}
function row(ic: string, label: string, sub: string, run: () => void, extra?: { cls?: string; tail?: HTMLElement | null; subWrap?: boolean }): HTMLElement {
  return el('button', { class: 'v2-wspop-row' + (extra?.cls ? ' ' + extra.cls : ''), type: 'button', role: 'menuitem', onclick: () => { closePopover(); run(); } },
    el('span', { class: 'v2-wspop-ic' }, icon(ic)), tt(label, sub, extra?.subWrap), extra?.tail || null);
}
/** 하위 판 머리 — ‹ 로 메뉴로 돌아간다. 판이 바뀌어도 '같은 메뉴 안'이라는 감각이 남게. */
function panelHead(title: string, anchor: HTMLElement): HTMLElement {
  return el('div', { class: 'v2-wspop-head' },
    el('button', { class: 'v2-wspop-back', type: 'button', title: '워크스페이스 메뉴로', 'aria-label': '뒤로', glyph: '‹', onclick: () => { closePopover(); openPopover(anchor); } }),
    el('b', { text: title }));
}
function field(ph: string, opts?: { type?: string; value?: string; autocomplete?: string }): HTMLInputElement {
  return el('input', { class: 'v2-wspop-in', type: opts?.type || 'text', placeholder: ph, 'aria-label': ph, value: opts?.value || '', autocomplete: opts?.autocomplete || 'off' }) as HTMLInputElement;
}
const hint = (t: string): HTMLElement => el('p', { class: 'v2-wspop-hint', text: t });

/** 초대 축(#1875 서버)이 이 게이트웨이에 있는가 — 목록 응답에 member_count 가 실리면 있다(같은 커밋에서 생겼다).
 *  없는 게이트웨이(서버 반영 전 dev)에서 구성원 행을 그리면 눌렀을 때 404 만 난다 — 그리지 않는다. */
function inviteAxisOn(): boolean { return spaces.some((w) => typeof w.member_count === 'number' || w.member_count === null); }

/** 워크스페이스 행 오른쪽 「사람 추가」 아이콘 — 그 워크스페이스의 구성원 모달을 연다(#1875, ws-people.ts).
 *  primary(박스의 팀)도 **같은 창**이다 — 거긴 명부 대신 박스 계정이라 초대 = 계정 생성이고, 그 임시 비밀번호가
 *  창 안에 바로 나온다(설정으로 보내지 않는다 — 원준 2026-08-26). 초대 축이 아직 없는 게이트웨이(서버 반영 전)의
 *  일반 워크스페이스에서는 안 그린다. */
function addPeopleBtn(w: { slug: string; name: string; kind: string; is_primary?: boolean }): HTMLElement | null {
  const isPrimary = !!w.is_primary || w.slug === 'primary';
  if (!isPrimary && !inviteAxisOn()) return null;
  return el('button', { class: 'v2-wspop-add', type: 'button', title: `${w.name} 에 사람 초대`, 'aria-label': `${w.name} 에 사람 초대`,
    onclick: (e: Event) => { e.stopPropagation(); closePopover(); openMemberModal(w.slug, w.name, { primary: isPrimary, face: workspaceFace(w, 'v2-wscard-big') }); } },
    icon('adduser')) as HTMLElement;
}

// ── ✕ — 이 워크스페이스를 «치우는» 문 (#1875 D5″, 2026-08-28 장원준) ────────
//
// 원준 지시: 「구성원 추가 옆에 X 아이콘 하나 추가로 만들어서」. 그래서 사람+ 와 **같은 자리·같은 규격**이다.
//
// ★ 누르면 다른 판으로 보내지 않고 **그 행 아래가 그 자리에서 열린다**(안 A, 2026-08-28 선택).
//  목록을 안 떠나므로 «어느 워크스페이스 얘기인지»가 눈에서 안 사라진다 — 확인창이 가장 자주 틀리는 자리다.
//
// 갈래는 서버와 **같은 규칙**이다(registry.planWorkspaceLeave): 어드민 수가 문을 정한다.
//   · 혼자                     → 삭제 (되돌릴 수 없다고 말한다)
//   · 팀 · 어드민 아님/여럿     → 그냥 나가기
//   · 팀 · 어드민이 나뿐        → 넘길 사람을 고르고 나가기
//  화면이 여기서 더 좁게/넓게 세면 «눌렀더니 안 되더라» 가 된다. 그래도 서버가 정본이라 틀리면 서버가 막는다.
//
// primary 에는 안 그린다 — 박스 그 자체라 나갈 수도 지울 수도 없다(명부가 없다 = 로그인이 곧 접근).
type WsRow = { slug: string; name: string; is_primary?: boolean; role?: string | null; member_count?: number | null; owner_count?: number | null; face?: { color?: string; char?: string } | null };

function exitBtn(w: WsRow): HTMLElement | null {
  if (w.is_primary || w.slug === 'primary') return null;
  if (!inviteAxisOn()) return null;   // 서버가 아직 이 축을 모르는 게이트웨이 — 그리면 404 만 난다
  const alone = (w.member_count ?? 1) < 2;
  return el('button', { class: 'v2-wspop-x', type: 'button',
    title: alone ? `${w.name} 삭제` : `${w.name} 에서 나가기`,
    'aria-label': alone ? `${w.name} 삭제` : `${w.name} 에서 나가기`,
    onclick: (e: Event) => { e.stopPropagation(); openExitInline(e.currentTarget as HTMLElement, w); } },
    icon('x')) as HTMLElement;
}

/** 열려 있는 확인은 언제나 하나다 — 둘이 열리면 어느 것에 답하는 중인지가 사라진다. */
function closeExitInline(): void { popEl?.querySelectorAll('.v2-wspop-exit').forEach((n) => n.remove()); }

function openExitInline(btn: HTMLElement, w: WsRow): void {
  const row = btn.closest('.v2-wspop-row') as HTMLElement | null;
  if (!row) return;
  const already = row.nextElementSibling?.classList.contains('v2-wspop-exit');
  closeExitInline();
  if (already) return;   // 같은 ✕ 를 다시 누르면 닫힌다(토글)

  const box = el('div', { class: 'v2-wspop-exit', role: 'group', 'aria-label': `${w.name} 정리` }) as HTMLElement;
  row.after(box);
  const alone = (w.member_count ?? 1) < 2;
  const iAmAdmin = w.role === 'owner';
  const soleAdmin = iAmAdmin && (w.owner_count ?? 1) < 2;

  if (alone) paintDelete(box, w);
  else if (soleAdmin) paintTransfer(box, w);
  else paintLeave(box, w);
  (box.querySelector('button, select') as HTMLElement | null)?.focus();
}

/** 확인 한 벌 — 문장 + [취소][실행]. 세 갈래가 같은 모양이어야 «무엇이 다른지»가 문장에서만 읽힌다. */
function exitForm(box: HTMLElement, opts: { lines: string[]; extra?: HTMLElement | null; go: string; danger?: boolean; run: () => Promise<void> }): void {
  const note = el('span', { class: 'v2-wspop-note' });
  //  버튼 규격은 이 팝오버가 이미 쓰는 공용 btn 을 그대로 쓴다 — 여기만 새 클래스를 만들면
  //   같은 메뉴 안에서 «만들기» 와 «나가기» 가 서로 다른 시대의 버튼이 된다.
  const go = el('button', { class: 'btn btn-sm ' + (opts.danger ? 'btn-danger' : 'btn-primary'), type: 'button', text: opts.go,
    onclick: async () => {
      (go as HTMLButtonElement).disabled = true; note.textContent = '';
      try { await opts.run(); }
      catch (e: any) { (go as HTMLButtonElement).disabled = false; sayInto(note, String(e?.message || e)); }
    } });
  box.append(
    ...opts.lines.map((t) => el('p', { class: 'v2-wspop-exit-l', text: t })),
    ...(opts.extra ? [opts.extra] : []),
    el('div', { class: 'v2-wspop-actions' },
      el('button', { class: 'btn btn-sm', type: 'button', text: '취소', onclick: () => closeExitInline() }),
      go, note));
}

function paintDelete(box: HTMLElement, w: WsRow): void {
  exitForm(box, {
    lines: [`'${w.name}' 을(를) 삭제할까요?`, '혼자 쓰는 워크스페이스라 나만 잃습니다. 되돌릴 수 없어요.'],
    go: '삭제', danger: true,
    run: async () => {
      await archiveWorkspace(w.slug);
      closePopover(); toast(`「${w.name}」을(를) 삭제했습니다.`);
      await afterExit(w.slug);
    },
  });
}

function paintLeave(box: HTMLElement, w: WsRow): void {
  const others = Math.max(0, (w.member_count ?? 2) - 1);
  exitForm(box, {
    lines: [`'${w.name}' 에서 나갈까요?`,
      `나만 빠집니다. 함께 쓰는 분 ${others}명과 올린 지식·프로젝트는 그대로 남아요.`,
      '다시 들어오려면 초대를 받아야 해요.'],
    go: '나가기', danger: true,
    run: async () => {
      await leaveWorkspace(w.slug);
      closePopover(); toast(`「${w.name}」에서 나왔습니다.`);
      await afterExit(w.slug);
    },
  });
}

/**
 * 어드민이 나뿐일 때 — **넘길 사람을 고르고서야** 나간다(#1875 D5″).
 *  8/27 엔 여기서 막고 "준비 중"이라 말했다. 막힌 문을 그리는 대신 답할 수 있는 컨트롤을 준다는 것이
 *  이번 변경의 핵심이다([[ui-question-needs-answerable-control]]).
 */
function paintTransfer(box: HTMLElement, w: WsRow): void {
  const pick = el('select', { class: 'v2-wspop-in', 'aria-label': '주인을 넘길 사람' }) as HTMLSelectElement;
  pick.append(el('option', { value: '', text: '불러오는 중…' }));
  exitForm(box, {
    lines: [`'${w.name}' 의 관리자가 나 하나예요.`,
      '나가려면 관리자를 넘겨야 해요. 넘기지 않으면 아무도 이 워크스페이스를 관리할 수 없어요.'],
    extra: pick, go: '넘기고 나가기', danger: true,
    run: async () => {
      const to = pick.value;
      if (!to) throw new Error('넘길 분을 골라 주세요');
      await leaveWorkspace(w.slug, to);
      closePopover(); toast(`「${w.name}」의 관리자를 넘기고 나왔습니다.`);
      await afterExit(w.slug);
    },
  });
  void workspaceMembers(w.slug).then((ms) => {
    //  ⚠ «나» 를 가리키는 키가 배포마다 다르다 — 셀프호스트는 core member_id, 매니지드는 CP 계정 이메일.
    //   그래서 서버가 실어 주는 is_me 를 먼저 믿고, 없을 때만(옛 게이트웨이) member_id 로 떨어진다.
    const me = state.me && (state.me as { userId?: string }).userId;
    const cand = ms.filter((m) => (typeof m.is_me === 'boolean' ? !m.is_me : m.member_id !== me));
    pick.replaceChildren(...(cand.length
      ? cand.map((m) => el('option', { value: m.member_id, text: personName(m as never) || m.display_name || m.email || m.member_id }))
      : [el('option', { value: '', text: '넘길 분이 없어요. 먼저 초대하세요' })]));
  }).catch(() => pick.replaceChildren(el('option', { value: '', text: '구성원을 불러오지 못했어요' })));
}

/** 나가거나 지운 뒤 — 지금 보고 있던 곳이면 옮겨 가야 하고, 아니면 목록만 새로 그리면 된다. */
async function afterExit(slug: string): Promise<void> {
  await refreshSpaces();
  if (slug === activeWorkspaceSlug()) switchWorkspace('primary');
}


/** primary(박스의 팀) 구성원 모달 — 박스 계정 전원이다(명부가 따로 없다). 관리자면 「사람 추가」가 설정 ▸ 구성원으로
 *  간다(계정 만들기 = 여기 들어오기). 다른 워크스페이스의 이메일 초대와 같은 자리(문패 오른쪽 아이콘)에서 열린다. */
/** 워크스페이스 추가 — 이름 하나면 된다. 개인/팀은 **고르는 것이 아니라 인원에서 나온다**(#1875 D1):
 *  혼자면 개인, 사람을 부르면 그 순간 팀. 그래서 종류 선택 칸을 두지 않는다 — 있으면 '지금 정해야 하는 것'으로 읽힌다. */
function openCreatePanel(anchor: HTMLElement): void {
  closePopover();
  const pop = el('div', { class: 'v2-wspop v2-wspop--panel', role: 'dialog', 'aria-label': '새 워크스페이스' }, panelHead('새 워크스페이스', anchor)) as HTMLElement;
  if (!registryActive()) {
    //  #2188 — 매니지드는 이제 **여기서 만든다**(계정 서버가 실행만 대신한다). 그래서 이 갈래에 남는 것은
    //   셀프호스트 자동 활성화 대기뿐이다. 종전엔 여기서 «app.lvly.io 에서 만들기 · 새 탭으로 열립니다» 로
    //   사람을 내보냈고, 원준 신고가 정확히 그 화면이었다 — *"????? 이건 왜..? 앱에서처럼 해줘."*
    pop.append(hint('다중 워크스페이스 준비 중이에요(부팅 자동 활성화). 계속 안 되면 관리자 로그를 확인하세요.'));
    place(pop, anchor, !!anchor.closest('.v2-side')); return;
  }
  const name = field('워크스페이스 이름');
  const note = el('span', { class: 'v2-wspop-note' });
  const go = el('button', { class: 'btn btn-primary btn-sm', type: 'button', text: '만들기' }) as HTMLButtonElement;
  const submit = async (): Promise<void> => {
    const v = name.value.trim();
    if (!v) { note.textContent = '이름을 입력하세요.'; name.focus(); return; }
    go.disabled = true; note.textContent = '만드는 중…';
    try {
      const w = await createWorkspace(v, 'personal');
      toast(`「${w.name}」 워크스페이스를 만들었습니다.`);
      closePopover();
      //  만들자마자 그리로 — 빈 목록 앞에서 헤매지 않게. 매니지드는 **새 테넌트**라 주소가 다르므로
      //  계정 서버가 준 enter_url 로 이동한다(그 주소가 로그인까지 태워 준다).
      switchWorkspace(w.slug, w.enter_url);
    } catch (e: any) { sayInto(note, e?.message || String(e)); go.disabled = false; }
  };
  go.onclick = () => void submit();
  name.onkeydown = (e) => { if (e.key === 'Enter' && !(e as any).isComposing) { e.preventDefault(); void submit(); } };
  //  #2476 — **만들기 전에** 말한다. 새 워크스페이스는 새 테넌트라 AI 자격이 사는 멤버 홈도 새로 생긴다 —
  //   여기서 이은 로그인은 저기로 따라가지 않는다(실측 2026-08-28: «방금 로그인했는데 왜 또?»).
  //   말할지 말지와 문구는 ai-login-scope 가 정한다(셀프호스트에선 빈 문자열 = 줄을 안 그린다).
  const wsHint = aiLoginScopeHint(managedWorkspaces());
  pop.append(el('div', { class: 'v2-wspop-form' }, name, el('div', { class: 'v2-wspop-actions' }, go, note),
    hint(managedWorkspaces()
      ? '개인 워크스페이스로 만들어져 나만 봅니다. 사람을 초대하면 그때 팀 워크스페이스가 됩니다. 만든 뒤 여는 데 잠깐 걸려요.'
      : '개인 워크스페이스로 만들어져 관리자를 포함해 다른 사람에게는 보이지 않아요. 사람을 초대하면 그때 팀 워크스페이스가 됩니다.'),
    ...(wsHint ? [hint(wsHint)] : [])));
  place(pop, anchor, !!anchor.closest('.v2-side'));
  window.setTimeout(() => name.focus(), 0);
}

//  #2188 — 종전의 「워크스페이스 설정」 판(이름·연결한 팀·승격 승인)은 설정 **모달**(ws-settings.ts)로
//   통째로 옮겨 갔다 — 원준님 지시: "누르면 모달이 뜨고 거기에서 아바타·이름·초대·기능 설정까지".

/** 목록·인원을 다시 받아 레일을 고쳐 그린다 — 구성원이 바뀌면 문패 부제(팀 · N명)가 따라와야 한다. */
async function refreshSpaces(): Promise<void> {
  const rows = await listWorkspaces();
  if (rows.length) { spaces = rows as any; drawRail(); }
}

/** 레일을 숨겼을 때 사이드바 머리의 **구역 드롭다운**(안 B) — 구역 넷 · 고정한 앱 + 「레일 펼치기」.
 *  #5319 — 레일 메인 줄엔 홈만 남았지만 이 메뉴는 **구역 넷을 늘 다 보인다**: 레일이 숨으면 최근 칸도 함께 숨어, 구역으로 갈 문이 여기뿐이다. */
export function openSectionMenu(anchor: HTMLElement): void {
  if (popEl) { closePopover(); return; }
  const c = hooks.counts?.() || { busy: 0, projects: 0 };
  const lit = litKey();
  const row = (key: string, label: string, ic: string, on: boolean, extra: HTMLElement | null, run: () => void): HTMLElement =>
    el('button', { class: 'v2-secdd-row' + (on ? ' on' : ''), type: 'button', role: 'menuitemradio', 'aria-checked': String(on),
      onclick: () => { closePopover(); run(); } },
      icon(ic, 'v2-ic'), el('span', { class: 'v2-secdd-t', text: label }), extra);
  const pop = el('div', { class: 'v2-secdd-menu', role: 'menu', 'aria-label': '구역' },
    ...railSections().map((s) => {
      const extra = s.key === 'sess' && c.busy ? el('span', { class: 'v2-secdd-m', text: `${c.busy} 작업 중` })
        : s.key === 'proj' && c.projects ? el('span', { class: 'v2-secdd-m', text: String(c.projects) }) : null;
      return row(s.key, s.label, s.icon, lit === s.key || SEC_OF_APP[lit] === s.key, extra, () => setRailSection(s.key, { navigate: true }));
    }),
    ...mainEntries().filter((m) => m.kind !== 'sec' && !(m.kind === 'app' && SEC_OF_APP[m.app.key])).map((m) => {
      if (m.kind === 'link') { const l = m.link; return row(l.key, l.label, l.icon, lit === l.key, null, () => { location.hash = l.route; }); }
      const a = (m as { app: AppDef }).app;   // 독에 고정한 앱 — 레일이 숨어도 여기서 간다
      return row(a.key, a.title, appGlyphName(a.icon), lit === a.key, null, () => openRailApp(a));
    }),
    el('div', { class: 'v2-wspop-hr', role: 'separator' }),
    row('rail', '레일 펼치기', 'panel', false, el('kbd', { class: 'v2-wspop-k', text: '⌘⇧S' }), () => toggleRail())) as HTMLElement;
  place(pop, anchor, true);
}

// ── 메인 그룹 순서 · 독 손질(#2016 4차 → 5차, 원준: "꾹 눌러서 끌어당기는 애니메이션 · 위 메인으로 옮기는 느낌 · 메인 순서도") ──
//  맥 독 · iOS 홈 화면의 문법 그대로: **꾹 누르면 들린다**(눌린 채 살짝 작아졌다가 튀어오른다), 끌면 이웃이 비켜서고(FLIP),
//  놓으면 자리로 내려앉는다. 최근 앱을 헤어라인 **위 메인 그룹**으로 끌어 올리면 거기 고정되고, 고정한 앱을 레일 밖
//  (또는 헤어라인 아래)으로 끌어내 놓으면 '퍽' 하고 빠진다. 구역·리브는 순서만 바꿀 수 있다(뺄 수 없다).
//  마우스는 맥 독처럼 끌자마자 들리고, 손가락은 스크롤과 갈라야 하니 꾹 누른 뒤에만 들린다.
//  네이티브 HTML 드래그는 쓰지 않는다 — 그림자를 브라우저가 그려서 들리는 동작·비켜서기·착지를 만들 수 없다.
const HOLD_MS = { mouse: 380, touch: 340 };
const motion = (): boolean => !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function defaultOrder(): string[] { return [...MAIN_SECS, ...LINKS.map((l) => l.key)]; }
//  메인 줄의 구역 · 갈 곳 키 — 순서만 바뀌고 뺄 수 없는 것. #5319 이후 세션 목록 · 프로젝트 · 위키(sess · proj · wiki)는 여기 없다 —
//   저장된 순서에 남은 그 키는 normalizeOrder 가 떨어뜨리고, 그 구역들은 최근 칸의 앱(SEC_OF_APP)으로 선다.
function isSecKey(k: string): boolean { return (MAIN_SECS as readonly string[]).includes(k) || LINKS.some((l) => l.key === k); }
//  #5011 설치한 앱(`i:<id>`)도 고정한다. 저장된 순서를 읽는 때(부팅)엔 설치 앱 목록이 아직 없어 키 꼴만 본다 — 목록으로 거르면
//   부팅마다 고정이 지워진다. 목록에 없는 키(지운 앱 · 아직 목록이 안 옴)는 순서에 남되 그리지 않는다(mainEntries).
function canPin(k: string): boolean { return isInstalledRecentKey(k) || (!isSecKey(k) && APPS.some((a) => a.key === k && !a.hidden)); }   // #5319 구역과 같은 문(terminal …)도 독에 고정할 수 있다   // hidden 은 저장된 순서에서도 떨어진다(normalizeOrder)
/** 앱 표의 앱 또는 설치한 앱 — 레일 칸의 키로 찾는다. */
function appOf(key: string): AppDef | null {
  return visibleApps().find(a => a.key === key) || APPS.find(a => a.key === key)
    || installedAppDefs().find(a => a.key === key) || null;
}
/** 저장된 순서에서 믿을 수 있는 것만 남기고, 표에 새로 생긴 구역은 뒤에 잇는다. */
function normalizeOrder(list: unknown): string[] {
  const seen = new Set<string>(); const out: string[] = [];
  if (Array.isArray(list)) for (const k of list) { if (typeof k === 'string' && !seen.has(k) && (isSecKey(k) || canPin(k))) { seen.add(k); out.push(k); } }
  for (const k of defaultOrder()) if (!seen.has(k)) { seen.add(k); out.push(k); }
  return out;
}
function saveOrder(next: string[]): void {
  order = normalizeOrder(next);
  try { localStorage.setItem(MAIN_STORE, JSON.stringify(order)); } catch (_) { /* 이번 화면은 된다 */ }
  shellPrefsPush();   // #2460 — 사람이 끌어 정한 자리는 계정의 것이다
}
type MainEntry = { key: string } & ({ kind: 'sec'; sec: SecDef } | { kind: 'link'; link: LinkDef } | { kind: 'app'; app: AppDef });
/** 메인 그룹 — 저장된 순서대로, 지금 켜진 것만. */
function mainEntries(): MainEntry[] {
  const out: MainEntry[] = [];
  for (const key of order) {
    const s = SECTIONS.find((x) => x.key === key);
    if (s) { if (!s.tab || navOn(s.tab)) out.push({ key, kind: 'sec', sec: s }); continue; }
    const l = LINKS.find((x) => x.key === key);
    if (l) { if (!l.tab || navOn(l.tab) !== false) out.push({ key, kind: 'link', link: l }); continue; }
    const a = appOf(key);
    if (a && appShown(a)) out.push({ key, kind: 'app', app: a });
  }
  return out;
}
function pinApp(key: string, idx = order.length): void {
  if (!canPin(key)) return;
  const next = order.filter((k) => k !== key);
  next.splice(Math.max(0, Math.min(idx, next.length)), 0, key);
  saveOrder(next); drawRail();
}
function unpinApp(key: string): void { saveOrder(order.filter((k) => k !== key)); drawRail(); }
/** 최근 칸에서 지운다(#5550) — 최근 기록에서 빼므로 다시 열기 전까지 레일에 안 선다. 앱 자체는 ⊞ 앱 찾기에 그대로 있다. */
function removeRecent(key: string): void { forgetAppUse(key); drawRail(); }
/** 앱 하나를 독에 고정하거나 뺀다 — 홈의 최근 앱 · 앱 찾기의 칸이 독과 같은 행을 쓴다. 고정할 수 없는 앱(구역)이면 비어 있다. */
export function appDockRows(key: string): CtxRow[] {
  if (!canPin(key)) return [];
  return [order.includes(key) ? { label: '독에서 빼기', icon: 'pin', run: () => unpinApp(key) } : { label: '독에 고정', icon: 'pin', run: () => pinApp(key) }];
}
function dockMenu(x: number, y: number, a: AppDef, pinned: boolean): void {
  ctxMenu(x, y, [
    { label: '열기', icon: 'open', run: () => openRailApp(a) }, ...windowRow(appHref(a)),
    appPropertiesRow(a.key),
    { sep: true, label: '' },
    pinned ? { label: '독에서 빼기', icon: 'pin', run: () => unpinApp(a.key) } : { label: '독에 고정', icon: 'pin', run: () => pinApp(a.key) },
    copyLinkRow(appHref(a)),
    ...(pinned ? [] : [{ sep: true, label: '' }, { label: '독에서 삭제', icon: 'trash', danger: true, run: () => removeRecent(a.key) }]),
  ], { title: a.title });
}

// ── 끌기 엔진 — 포인터 이벤트로 직접 ──────────────────────────────────────────
//  누름(.press, 살짝 작아짐) → 들림(그림자 .v2-rail-ghost 가 손을 따라가고 원래 자리는 구멍 .hole) → 이웃 비켜서기(flip)
//  → 놓음(그림자가 구멍으로 내려앉음 .land / 밖이면 .puff) → 다시 그리기. 끌던 중엔 drawRail 이 DOM 을 갈아엎지 않는다.
type DragKind = 'sec' | 'pin' | 'recent';
interface Drag {
  key: string; kind: DragKind; it: HTMLElement; ghost: HTMLElement | null; ptr: number; type: string;
  x0: number; y0: number; lifted: boolean; moved: boolean; out: boolean; inMain: boolean;
  home: { parent: HTMLElement; next: Element | null }; hold: number | null;
}
let drag: Drag | null = null;

function wireDrag(it: HTMLElement, key: string, kind: DragKind): void {
  it.setAttribute('draggable', 'false');   // <a> 는 기본이 끌리는 요소 — 네이티브 드래그가 포인터 이벤트를 끊는다
  it.addEventListener('dragstart', (e) => e.preventDefault());
  it.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || drag || !host || !it.parentElement) return;
    const d: Drag = {
      key, kind, it, ghost: null, ptr: e.pointerId, type: e.pointerType, x0: e.clientX, y0: e.clientY,
      lifted: false, moved: false, out: false, inMain: kind !== 'recent',
      home: { parent: it.parentElement, next: it.nextElementSibling }, hold: null,
    };
    drag = d;
    it.classList.add('press');
    d.hold = window.setTimeout(() => { d.hold = null; lift(d); }, e.pointerType === 'mouse' ? HOLD_MS.mouse : HOLD_MS.touch);
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
    window.addEventListener('keydown', onKey, true);
  });
}
function unlisten(): void {
  window.removeEventListener('pointermove', onMove, true);
  window.removeEventListener('pointerup', onUp, true);
  window.removeEventListener('pointercancel', onCancel, true);
  window.removeEventListener('keydown', onKey, true);
}
/** 들리기 전에 손을 뗐거나 움직였다 — 보통의 클릭·스크롤로 흘려보낸다. */
function dropPress(d: Drag): void {
  if (d.hold) { window.clearTimeout(d.hold); d.hold = null; }
  d.it.classList.remove('press');
  drag = null; unlisten();
}
function lift(d: Drag): void {
  if (d.hold) { window.clearTimeout(d.hold); d.hold = null; }
  if (!host) { dropPress(d); return; }
  d.lifted = true;
  try { d.it.setPointerCapture(d.ptr); } catch (_) { /* 못 잡아도 window 에서 듣는다 */ }
  const r = d.it.getBoundingClientRect();
  const inner = d.it.cloneNode(true) as HTMLElement;
  inner.classList.remove('press'); inner.removeAttribute('title');
  const g = el('div', { class: 'v2-rail-ghost', 'aria-hidden': 'true' }, inner) as HTMLElement;
  g.style.left = `${r.left}px`; g.style.top = `${r.top}px`; g.style.width = `${r.width}px`; g.style.height = `${r.height}px`;
  host.appendChild(g);
  d.ghost = g;
  d.it.classList.remove('press'); d.it.classList.add('hole');
  host.classList.add('drag');
  requestAnimationFrame(() => g.classList.add('up'));   // 눌린 크기(.94)에서 튀어오른다(1.1) — '들리는' 동작
  if (d.type !== 'mouse') { try { navigator.vibrate?.(8); } catch (_) { /* 없으면 없는 대로 */ } }
}
function onMove(e: PointerEvent): void {
  const d = drag; if (!d || e.pointerId !== d.ptr) return;
  const dx = e.clientX - d.x0; const dy = e.clientY - d.y0;
  if (!d.lifted) {
    if (Math.hypot(dx, dy) <= 8) return;
    if (d.type === 'mouse') lift(d); else { dropPress(d); return; }   // 마우스는 끌자마자 들린다(맥 독) · 손가락은 스크롤이다
    if (!d.lifted) return;
  }
  e.preventDefault();
  if (Math.hypot(dx, dy) > 4) d.moved = true;
  if (d.ghost) d.ghost.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
  track(d, e.clientX, e.clientY);
}
function onUp(e: PointerEvent): void {
  const d = drag; if (!d || e.pointerId !== d.ptr) return;
  if (!d.lifted) { dropPress(d); return; }   // 짧게 눌렀다 뗐다 = 클릭 — 그대로 흐른다
  e.preventDefault();
  finish(d, e.clientX, e.clientY);
}
function onCancel(e: PointerEvent): void {
  const d = drag; if (!d || e.pointerId !== d.ptr) return;
  if (!d.lifted) { dropPress(d); return; }
  abort(d);
}
function onKey(e: KeyboardEvent): void {
  const d = drag; if (!d || e.key !== 'Escape') return;
  e.preventDefault();
  if (!d.lifted) { dropPress(d); return; }
  abort(d);
}
/** 손 자리에 맞춰 구멍(자리표)을 옮긴다 — 이웃은 FLIP 으로 비켜선다. */
function track(d: Drag, x: number, y: number): void {
  if (!host) return;
  const main = host.querySelector('.v2-rail-main') as HTMLElement | null;
  const mid = host.querySelector('.v2-rail-mid') as HTMLElement | null;
  const hr = host.querySelector('.v2-rail-hr') as HTMLElement | null;
  if (!main || !mid || !hr) return;
  const rr = host.getBoundingClientRect(); const mr = mid.getBoundingClientRect();
  const inRail = x >= rr.left - 24 && x <= rr.right + 24 && y >= mr.top - 12 && y <= mr.bottom + 12;
  const inMain = inRail && y < hr.getBoundingClientRect().top + 6;
  if (inMain) {
    moveHole(d, main, slotAt(main, y, d.it));
    d.inMain = true; d.out = false; d.ghost?.classList.remove('out');
    return;
  }
  d.inMain = false;
  if (d.kind === 'pin') {   // 메인 밖 = 뺀다(맥 독) — 구멍이 닫히고 그림자가 옅어진다
    if (!d.out) { d.out = true; d.ghost?.classList.add('out'); flip(() => d.it.classList.add('gone')); }
  } else if (d.kind === 'recent') {   // 원래 자리로 돌아간다
    moveHole(d, d.home.parent, null, d.home.next);
  }
  //  구역·리브는 마지막 자리표를 지킨다(뺄 수 없다) — 놓으면 거기로 돌아간다
}
/** 세로 위치로 몇 번째 칸인가 — 끌고 있는 것과 닫힌 구멍은 세지 않는다. */
function slotAt(zone: HTMLElement, y: number, self: HTMLElement): number {
  let idx = 0;
  for (const c of Array.from(zone.children) as HTMLElement[]) {
    if (c === self || c.classList.contains('gone')) continue;
    const r = c.getBoundingClientRect();
    if (y > r.top + r.height / 2) idx += 1;
  }
  return idx;
}
/** 구멍을 zone 의 idx 번째(끌고 있는 것 제외)로 — 이미 거기면 아무것도 하지 않는다. */
function moveHole(d: Drag, zone: HTMLElement, idx: number | null, before?: Element | null): void {
  const kids = (Array.from(zone.children) as HTMLElement[]).filter((c) => c !== d.it);
  const ref: Element | null = before !== undefined ? before : (idx === null ? null : (kids[idx] || null));
  if (d.it.parentElement === zone && d.it.nextElementSibling === ref && !d.it.classList.contains('gone')) return;
  flip(() => { d.it.classList.remove('gone'); zone.insertBefore(d.it, ref); });
}
/** FLIP — 바꾸기 전 자리를 재고(First), 바꾸고(Last), 차이만큼 되돌려 놓은 뒤(Invert) 제자리로 흘려보낸다(Play). */
function flip(change: () => void): void {
  if (!host) { change(); return; }
  const els = Array.from(host.querySelectorAll('.v2-rail-mid .v2-rail-it, .v2-rail-mid .v2-rail-hr')) as HTMLElement[];
  const first = new Map<HTMLElement, number>();
  for (const x of els) { first.set(x, x.getBoundingClientRect().top); x.style.transition = 'none'; x.style.transform = ''; }
  change();
  if (!motion()) return;
  for (const x of els) {
    if (!x.isConnected || x.classList.contains('hole')) continue;   // 구멍은 튀지 않고 바로 새 칸에 선다
    const dy = (first.get(x) as number) - x.getBoundingClientRect().top;
    if (Math.abs(dy) < 1) continue;
    x.style.transform = `translateY(${dy}px)`;
    void x.offsetHeight;   // 되돌린 자리를 먼저 그리게 한다
    x.style.transition = 'transform 180ms cubic-bezier(.2,.8,.2,1)';
    x.style.transform = '';
  }
}
function finish(d: Drag, x: number, y: number): void {
  if (!d.moved) {
    //  들었다가 그 자리에서 놓았다 — 손가락이면 메뉴(우클릭이 없는 자리), 마우스면 보통의 클릭이 이어진다
    if (d.type !== 'mouse') {
      swallowClick();
      const a = appOf(d.key);
      if (a && d.kind !== 'sec') dockMenu(x, y, a, d.kind === 'pin');
    }
    land(d, () => endDrag(d));
    return;
  }
  swallowClick();
  if (d.kind === 'pin' && d.out) {
    puff(d, () => endDrag(d, () => { saveOrder(order.filter((k) => k !== d.key)); toast('고정을 해제했습니다. 최근에 열면 다시 아래에 보입니다'); }));
    return;
  }
  if (d.kind === 'recent' && !d.inMain) { land(d, () => endDrag(d)); return; }   // 제자리로 — 최근 칸의 순서는 자동이다
  //  메인 그룹의 지금 DOM 순서가 곧 새 순서 — 최근 앱이 올라와 있으면 거기서 고정된다.
  //   #5011 화면에 안 선 고정(목록이 아직 안 온 설치 앱 · 꺼진 앱)은 저장 순서의 제자리를 지킨다(lib/rail-lit mergeRailOrder).
  const main = host?.querySelector('.v2-rail-main');
  const keys = main ? (Array.from(main.children) as HTMLElement[]).map((c) => c.dataset.key || '').filter(Boolean) : null;
  land(d, () => endDrag(d, () => saveOrder(keys ? mergeRailOrder(order, keys) : order)));
}
function abort(d: Drag): void {
  d.out = false; d.ghost?.classList.remove('out');
  moveHole(d, d.home.parent, null, d.home.next);
  land(d, () => endDrag(d));
}
/** 그림자가 구멍으로 내려앉는다. */
function land(d: Drag, done: () => void): void {
  const g = d.ghost;
  if (!g || !motion()) { done(); return; }
  g.classList.add('settle', 'land');
  if (!d.it.classList.contains('gone')) {
    const r = d.it.getBoundingClientRect();
    g.style.transform = `translate3d(${r.left - (parseFloat(g.style.left) || 0)}px, ${r.top - (parseFloat(g.style.top) || 0)}px, 0)`;
  }
  window.setTimeout(done, 230);
}
/** 밖에 놓았다 — 커지며 사라진다(맥 독의 '퍽'). */
function puff(d: Drag, done: () => void): void {
  const g = d.ghost;
  if (!g || !motion()) { done(); return; }
  g.classList.add('puff');
  window.setTimeout(done, 210);
}
function endDrag(d: Drag, then?: () => void): void {
  drag = null; unlisten();
  d.ghost?.remove(); d.ghost = null;
  d.it.classList.remove('hole', 'gone', 'press');
  host?.classList.remove('drag');
  if (then) then();
  drawRail();   // 순서가 바뀌었든 아니든 한 번 다시 그린다 — 끌던 동안 미뤄 둔 그림도 여기서 따라온다
}
/** 끌고 난 뒤 따라오는 click 하나를 삼킨다 — 링크(<a>)가 열리거나 구역이 바뀌면 안 된다. */
function swallowClick(): void {
  const off = (): void => window.removeEventListener('click', eat, true);
  const eat = (e: Event): void => { e.preventDefault(); e.stopImmediatePropagation(); off(); };
  window.addEventListener('click', eat, true);
  window.setTimeout(off, 400);
}

// ── 그리기 ───────────────────────────────────────────────────────────────────
//  ── 누르는 동안엔 다시 그리지 않는다(#3870) ──
//  사이드바 폴링(8초)·실시간 스트림이 drawSide → drawRail 로 레일을 통째 갈아 끼운다. 누른 칸(mousedown)과 뗀 칸(mouseup)이
//   서로 다른 요소가 되면 브라우저는 click 을 아무 데도 보내지 않는다 — 눌렀는데 아무 데도 안 간다.
//   매니지드 실측: 최근 칸 40번 누름 중 1번이 그렇게 사라졌다(누르는 120ms 사이에 한 번 다시 그려짐).
//  그래서 누르는 동안 온 그리기는 미뤘다가, 손을 뗀 **다음 틱**(click 이 이미 간 뒤)에 한 번 그린다.
//  ⚠ pointerup 안에서 바로 그리면 안 된다 — click 은 pointerup 뒤에 오므로 그때 갈아 끼우면 똑같이 사라진다.
let pressing = false;
let drawOwed = false;
let pressGuard: number | null = null;
function releasePress(): void {
  if (!pressing) return;
  pressing = false;
  if (pressGuard) { window.clearTimeout(pressGuard); pressGuard = null; }
  if (drawOwed) { drawOwed = false; window.setTimeout(drawRail, 0); }
}
function onHostPress(e: PointerEvent): void {
  if (!e.isPrimary) return;
  pressing = true;
  //  떼는 신호를 못 받는 드문 길(창 밖에서 떼기 등)에서 레일이 멈춰 서지 않게 — 오래 누르면 끌기(lift)라 그쪽 가드가 맡는다.
  if (pressGuard) window.clearTimeout(pressGuard);
  pressGuard = window.setTimeout(releasePress, 3000);
}

export function mountRail(el0: HTMLElement, h?: RailHooks): void {
  setPadDockRows(appDockRows);
  init();
  registerWorkspaceMenu(openWorkspacePopover);   // #1875 — 메뉴는 하나: 옛 스위처 메뉴는 레일이 있으면 닿지 않는다
  if (host !== el0) {
    host?.removeEventListener('pointerdown', onHostPress, true);
    el0.addEventListener('pointerdown', onHostPress, true);
  }
  host = el0;
  hooks = h || hooks;
  window.removeEventListener('pointerup', releasePress, true);
  window.removeEventListener('pointercancel', releasePress, true);
  window.addEventListener('pointerup', releasePress, true);
  window.addEventListener('pointercancel', releasePress, true);
  drawRail();
  void primeInstalledApps().then(() => drawRail());   // #4769 설치한 앱 목록이 오면 기록의 `i:` 키가 이름 · 그림을 얻는다
}

export function drawRail(): void {
  if (!host) return;
  init();
  if (drag && drag.lifted) return;   // 끌던 중엔 다시 그리지 않는다 — DOM 을 갈아엎으면 손에 든 것이 사라진다(endDrag 가 그린다)
  if (pressing) { drawOwed = true; return; }   // 누르는 중 — 갈아 끼우면 click 이 사라진다(위 releasePress 가 뗀 뒤 그린다)
  //  켜지는 칸은 **하나**다(#3870) — 앱 화면으로 가도 구역은 기억에 남지만(사이드바가 그 구역을 계속 그린다) 켜지진 않는다.
  //   종전엔 구역을 기억(section)만 보고 켜서, 홈에서 분류체계를 열면 홈과 분류체계가 함께 켜져 보였다.
  const lit = litKey();
  host.classList.add('closed');   // 격자는 늘 '아이콘 위 · 이름 아래' 하나다(232px 펼침 모드 폐기)
  document.getElementById('v2-root')?.classList.toggle('rail-hidden', hidden);

  // ⓪ 워크스페이스
  //  #5319 4차 1안(원준 2026-11-05) — 사이드바를 접으면 [‹][›][검색] 줄이 창을 가로질러 한 줄을 통째로 먹었다(«검색이 굉장히 중요하긴 하지만
  //   저게 저렇게 한 줄을 통채로 차지할 이유가 없다»). 접힌 동안은 검색이 레일 맨 위(워크스페이스 아래) 칸으로 온다. 늘 그려 두고 CSS 가
  //   사이드바가 접혔을 때만 세운다(47-v2-rail.css) — 접고 펼 때마다 레일을 다시 그리지 않게. 사이드바가 펴져 있으면 검색칸은 사이드바 맨 위다.
  const search = el('button', {
    class: 'v2-rail-it v2-rail-search', type: 'button', 'data-key': 'search', title: '통합검색: ' + omniKeyHint(/mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent || '')),
    'aria-label': '통합검색 열기', onclick: () => hooks.onSearch?.(),
  }, icon('search', 'v2-rail-ic'), el('span', { class: 'v2-rail-t', text: '검색' }));
  const top = el('div', { class: 'v2-rail-top' }, el('div', { class: 'v2-rail-ws' }, stackTile()), search);

  // 항목 한 붓 — 아이콘 위, 이름 아래.
  const item = (key: string, label: string, ic: string, on: boolean, extra: HTMLElement | null, onclick: () => void, href?: string): HTMLElement =>
    el(href ? 'a' : 'button', {
      class: 'v2-rail-it' + (on ? ' on' : ''), ...(href ? { href } : { type: 'button' }), 'data-key': key,
      'aria-current': on ? 'page' : null, title: label,
      onclick: (e: Event) => { if (!href) e.preventDefault(); onclick(); },
    }, icon(ic, 'v2-rail-ic'), el('span', { class: 'v2-rail-t', text: label }), extra);
  const appItem = (a: AppDef, kind: 'pin' | 'recent'): HTMLElement => {
    //  독에 고정한 앱도 **지금 그 화면이면 켜져 보인다** — 구역·리브와 같은 잣대(litKey).
    //   안 그러면 자료를 고정해 놓고 그 안에 들어가 있어도 레일만 아무 데도 안 가리킨다.
    //  ⚠ 맥 독의 '실행 중' 점은 걷었다(#3870) — 새 셸은 탭 줄을 안 그려서(main.ts TABS_OFF) 그 점은 사람에게 보이지도
    //   닫히지도 않는 숨은 탭을 가리켰다. 한 번 연 앱마다 점이 붙어 «왜 있냐» 는 물음만 남겼다.
    //  #5319 구역과 같은 문(세션 목록 · 프로젝트 · 위키)은 주소가 아니라 구역을 고른다 — 단추로 그린다(href 가 먼저 가면 사이드바가 안 바뀐다).
    const sec = SEC_OF_APP[a.key];
    const it = item(a.key, a.title, appGlyphName(a.icon), appLit(a.key, lit),   // #4233: 앱 화면과 같은 그림(대시보드 = 판 넷)
      null, sec ? () => openRailApp(a) : () => { /* href 가 간다 */ }, sec ? undefined : appHref(a));
    it.classList.add(kind === 'pin' ? 'pinned' : 'recent');
    it.dataset.app = a.key; it.dataset.kind = kind;
    if (a.key === CTX_PIN_KEY) paintImportBadge(it);
    it.title = a.title + (kind === 'pin' ? '. 고정됨. 길게 눌러 끌면 순서를 바꾸고, 밖으로 끌면 빠져요' : '. 최근에 연 앱. 길게 눌러 위로 끌면 고정돼요');
    it.addEventListener('contextmenu', (e) => { e.preventDefault(); if (drag?.lifted) return; dockMenu(e.clientX, e.clientY, a, kind === 'pin'); });
    wireDrag(it, a.key, kind);   // #5011 설치한 앱(팀 채널 …)도 끌어 고정 · 순서 · 빼기가 된다
    return it;
  };

  // ① 메인 그룹 — 구역 · 리브 · 독에 고정한 앱, 사람이 정한 한 줄 순서(꾹 눌러 끌면 바뀐다).
  const mainEls = mainEntries().map((m) => {
    if (m.kind === 'app') return appItem(m.app, 'pin');
    let it: HTMLElement;
    if (m.kind === 'sec') {
      const s = m.sec; const on = lit === s.key;
      //  구역 아이콘엔 배지가 없다 — 앰버 숫자 배지는 종전 [확인할 것] 하나였고, 그 자리는 홈의 종으로 갔다(#4180).
      it = item(s.key, s.label, s.icon, on, null, () => setRailSection(s.key, { navigate: true }));
    } else {
      const l = m.link;
      it = item(l.key, l.label, l.icon, lit === l.key, null, () => { location.hash = l.route; }, l.route);
    }
    it.dataset.kind = 'sec';
    wireDrag(it, m.key, 'sec');
    return it;
  });
  const mainZone = el('div', { class: 'v2-rail-main', 'aria-label': '메인. 길게 눌러 끌면 순서를 바꿀 수 있어요' }, ...mainEls);

  // ② 최근 연 앱 — 헤어라인 아래, 자동(맥 독의 최근 구간). 위로 끌어 올리면 메인에 고정된다.
  const recentZone = el('div', { class: 'v2-rail-recent', 'aria-label': '최근 연 앱' }, ...recentForRail(RECENT_N).map((a) => appItem(a, 'recent')));

  //  ⚠ 최근 칸이 비어도 헤어라인과 칸은 남긴다 — 위로 끌어 올리기 · 아래로 끌어 내리기(끌기 엔진)가 그 자리를 잰다.
  const mid = el('div', { class: 'v2-rail-mid' }, mainZone, el('div', { class: 'v2-rail-hr', role: 'presentation' }), recentZone);

  // ③ 발치 — 앱 · 나 (슬랙의 ＋ · 아바타). 여닫는 단추는 여기 없다(머리말).
  const me: any = state.me || {};
  const myName = personName(me);   // 닉네임을 쓰기로 켠 사람은 닉네임으로 불린다(#1813)
  const foot = el('footer', { class: 'v2-rail-foot' },
    item('apps', '앱', 'apps', false, null, () => openLaunchpad()),
    el('button', {
      class: 'v2-rail-it v2-rail-me', type: 'button', 'aria-haspopup': 'dialog', title: '내 프로필 · 환경설정',
      onclick: () => openMeModal({ onSaved: () => drawRail() }),
    },
      //  접속 점은 얼굴 **바깥 껍질**에 단다(#2061) — 얼굴(.v2-ava)은 사진을 원형으로 자르려고 overflow:hidden 이라,
      //   그 안에 ::after 로 달면 원 밖으로 나간 반쪽이 잘린다(실측: 오른쪽 아래가 초승달처럼 깎여 보였다).
      el('span', { class: 'v2-rail-avaw' },
        profileAvatar(me.avatar, myName, me.userId, 'v2-ava', { char: me.avatar_char, color: me.avatar_color })),
      el('span', { class: 'v2-rail-t', text: myName })));

  host.replaceChildren(top, mid, foot);
}
