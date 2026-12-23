// v2/tabs.ts — 열린 앱 인스턴스의 DOM 유지 엔진(#1719, #1883).
//  #1883부터 눈에 보이는 목록은 좌측 사이드바가 맡고, 이 모듈의 strip은 그리지 않는다. 탭이라는 내부 이름은
//  저장 형식과 화면별 DOM·터미널·우패널 상태를 안전하게 보존하기 위해 유지한다.
//
//  ── 방식: DOM 유지형 ──
//  탭마다 가운데(center)·우패널(aside) 컨테이너 한 쌍을 만들어 **숨겼다 보였다** 한다(재렌더 없음).
//  그래서 전환이 즉시이고, 터미널 WS·대화 폴링·타임라인 스크롤·필터 같은 "우패널 뷰의 상태"가 통째로 보존된다 —
//  상태를 직렬화해 복원하는 게 아니라 DOM 이 곧 상태다(세션 대화창의 터미널 토글과 같은 원칙).
//
//  ── 규칙 ──
//  · 주소(hash)는 **활성 탭의 라우트**다 — 링크 클릭은 활성 탭 안에서 이동(브라우저 한 탭과 같은 문법).
//  · 같은 화면이 이미 다른 탭에 열려 있으면 새로 그리지 않고 **그 탭으로 간다**(한 세션 = 한 탭, #1598 의 셸 안 판 —
//    같은 세션 터미널을 두 번 붙이지 않는다).
//  · 탭 목록(라우트·제목)은 브라우저에 기억되고, 다시 열면 **게으르게**(처음 눌렀을 때) 그린다.
//  · 보던 탭을 닫으면 **가장 최근에 보던 탭**으로 간다(#3890 — VS Code 기본값, lib/tab-landing.ts 머리말).
//    갈 곳이 없으면(마지막 탭) 홈으로 바뀐다(빈 셸을 만들지 않는다).
//  · **홈은 고정 탭이 아니다**(상민님 2026-08-20). 맨 왼쪽에 못 닫는 홈을 박아 두면 늘 켜 두는 화면 하나가
//    자리를 먹고, 그 탭만 규칙이 달라(못 닫힘·못 끌림) 줄 전체가 두 문법이 된다. 홈은 사이드바 [새 작업]이
//    **새 탭으로** 여는 여느 화면이고, 그 탭에서 세션을 열면 그 자리가 곧 그 세션이 된다(브라우저 새 탭 문법).
//  · **탭 끌어 순서 바꾸기** — 모든 탭이 같은 자격이라 어느 것이든 끌어 옮긴다.
import { anchoredPopover, el, sv } from '../core.js';
import { deviceStore } from './shell-prefs.js';   // #2460 — 열린 창은 이 기기의 사실
import { EMBEDDED } from './embed.js';
import { nextStamp, pickLanding, planRestore, seenValue } from '../lib/tab-landing.js';
import { ICONS } from '../lib/icon-paths.js';   // #4233 선 아이콘 한 벌

export interface ShellTab {
  id: string;
  route: string;               // '#/…' — 이 탭이 보고 있는 화면
  title: string;
  center: HTMLElement;         // v2-main 안의 이 탭 화면(숨겼다 보였다)
  aside: HTMLElement;          // v2-aside 안의 이 탭 우패널
  rendered: boolean;           // 게으른 렌더 — 처음 활성화될 때 그린다
  noAside: boolean;            // 앱 프레임 탭은 우패널이 없다
  chat: { id: string; destroy(): void; update(t: any): void; setFilesOn(on: boolean): void; viewMode?(): 'term' | 'chat'; reshown?(): void; revivedHere?(): boolean } | null;   // 세션 탭의 대화창 핸들(views.renderSession)
  appInstanceId: string | null; // 이 탭이 연 AppInstance — 탭:인스턴스 = 1:1. legacy 화면은 null.
  appId: string | null;
  appView: { destroy(): void } | null; // generic 앱 iframe 등 탭별 정리 핸들
  seq: number;                 // 이 탭의 렌더 순번(늦게 온 비동기 렌더 무시)
  setupLock?: boolean;         // 가져오기의 처음 설정이 서 있다 — 이 탭이 앞에 있는 동안 셸의 다른 곳을 잠근다(main.ts setObImport)
  //  아직 안 보낸 지시(#2037) — 홈([새 작업])의 입력칸에 쳐 두고 아직 [시키기]를 안 누른 글.
  //  DOM 이 곧 상태라는 이 모듈의 원칙에는 구멍이 하나 있다: **그 탭이 다른 화면으로 바뀌면 DOM 째로 사라진다**
  //  (홈 탭은 '거쳐 가는 빈 탭'이라 그 위에 다른 화면이 덮인다 — main.ts onHash ⓪). 그래서 이 한 값만은
  //  DOM 밖에도 둔다 — 새로고침·앱 재시작도 넘어가도록 저장본(save)에 함께 실린다.
  draft?: string;
  //  이 기기에서 이 탭으로 **마지막으로 들어온 시각**(ms, #3890) — 활성화할 때 찍는다. 0 = 본 적 없다.
  //  닫은 뒤 갈 곳을 «가장 최근에 보던 화면» 으로 고르는 재료라 저장본에도 실린다(새로고침을 넘는다).
  seenAt: number;
}

export interface TabsHooks {
  /** 라우트 → 표시 제목·우패널 유무·상태(아이콘 색)·아이콘 종류. 데이터가 늦게 와도 paint() 때마다 다시 묻는다.
   *  kind 는 라우트만으로는 안 갈리는 아이콘을 정한다 — 지금은 '새 세션 자리'(프로젝트 주소인데 아직 세션이 없다). */
  //  provisional = 돌려준 이름이 **id 꼬리 폴백**이다(이름이 아니다 — main.ts titleFor).
  //   저장본을 그 값으로 덮으면 안 된다(#2022).
  titleFor(route: string): { title: string; noAside: boolean; state?: string; kind?: string; provisional?: boolean };
  /** 탭이 활성화됐다 — fresh 면 아직 안 그린 탭(렌더 필요). hash 반영·no-aside 토글은 호출자가 한다. */
  onActivate(tab: ShellTab, fresh: boolean): void;
  onClose(tab: ShellTab): void;
  /** 보던 탭을 닫은 뒤 **이 탭으로 가도 되나**(#3890) — 셸이 아는 «그 대상이 아직 있나». 안 주면 전부 된다.
   *  서버가 모르는 세션·인스턴스를 가리키는 낡은 탭은 목록에도 안 서는 **안 보이는 화면**이라, 가장 최근이어도 거기로 가면
   *  사람 눈엔 뜬금없는 화면이 올라온다. */
  canLand?(tab: ShellTab): boolean;
  /** 이 탭 이름을 탭에서 바로 고칠 수 있나 — 지금은 세션 탭만(두 번 누르면 편집기가 열린다). */
  canRename?(tab: ShellTab): boolean;
  /** 탭에서 고친 이름을 서버에 반영 — 실패 알림은 호출자가 낸다. */
  onRename?(tab: ShellTab, name: string): Promise<void>;
  /** 탭 이름을 다시 매겼다(paint 끝) — 셸이 탭 밖에서 그 이름을 쓰는 자리(브라우저 탭 제목, #5301)를 맞춘다.
   *  active = 지금 보이는 탭(아직 아무 탭도 안 켰으면 null). 이름이 바뀌는 길(목록 도착 · 이름 고치기 · 탭 전환 · 주소 이동)이
   *  전부 paint 를 지나므로, 여기 한 자리만 걸면 빠지는 길이 없다. */
  onRetitled?(active: ShellTab | null): void;
}

//  ⚠ 서버로 올리지 않는다(#2460) — 열린 창은 **그 기기의 사실**이다. 노트북에서 연 탭이 사무실
//   데스크톱에서 되살아나면 그게 더 이상하다. 사람이 바뀌면 지워진다(lib/local-owner.ts).
const STORE_KEY = deviceStore('lively_v2_tabs');   // #1875 — 열린 창은 **그 워크스페이스의 것**이다(net.ts wsKey 머리말)

//  ⚠ 끼워 넣은 판(미리보기 프레임 안)은 **탭을 기억하지도 기억되지도 않는다** — 미리보기도 주소가 같은
//   사이트라 저장소를 바깥과 공유한다. 복원하면 바깥이 보던 탭이 프레임 안에 통째로 되살아나 정작 보려던
//   화면이 안 뜨고(원준 2026-08-21 신고), 저장하면 바깥 사람의 탭 목록을 덮어쓴다. 자세한 배경은 embed.ts.

/** 라우트 정규화 키 — 같은 화면인지 비교(홈의 '', '#/', '#/dashboard' 는 한 화면). */
export function routeKey(route: string): string {
  const h = String(route || '').replace(/^#\/?/, '');
  const q = h.indexOf('?');
  const segs = (q >= 0 ? h.slice(0, q) : h).split('/').filter(Boolean);
  const p = segs[0] || '';
  if (!p || p === 'dashboard') return 'home';
  if (p === 'p' || p === 's' || p === 'i' || p === 'app') return p + ':' + decodeURIComponent(segs[1] || '');
  //  자료(#2423)는 **한 창 안에서 돌아다니는 앱**이다 — 출처를 고르면 쿼리가, 자료를 열면 뒤 세그먼트가 붙지만
  //   전부 같은 화면이다. 여기서 안 접으면 채널을 옮길 때마다 탭이 새로 서고, 좌측 목록에도 「자료」가 여러 줄
  //   뜬다(인스턴스 줄기는 정본 주소 '#/sources' 로 서기 때문에 그것과도 안 만난다 — 실측으로 두 줄이었다).
  if (p === 'sources') return 'sources';
  //  분류체계(#4233)도 한 창 안에서 돌아다니는 앱이다: 전체 지도 · 손볼 것 · 분류 하나가 전부 같은 창이다(자료와 같은 규칙).
  if (p === 'taxonomy') return 'taxonomy';
  //  사용 가이드(#4179)도 한 창 안에서 문서를 오가는 앱이다. 문서마다 창이 새로 서지 않게 접는다.
  if (p === 'learn') return 'learn';
  //  앱빌더(#4632)도 한 창 안에서 목록 · 새 앱 · 이어서 · 고치기를 오간다 — 만들 때마다 창이 새로 서지 않게 접는다.
  if (p === 'builder') return 'builder';
  if (p === 'automation') return 'automation';   // #6702 #/automation/sessions 도 같은 창
  return 'raw:' + h;
}

/**
 * 이 화면을 **탭 저장본에 남길까**(#2171).
 *
 * 처음 설정(#/welcome)은 «지나가는 자리»다 — 한 번 지나가면 끝이지, 다음에 앱을 켤 때 되살아날 화면이
 *  아니다. 그런데 종전엔 그냥 탭으로 저장돼서, 자동 진입이 한 번 일어나면 그 탭이 저장본에 박히고
 *  **다음 부팅마다 서버 판정을 보지도 않고 복원**됐다(부팅 라우팅은 저장된 탭을 그대로 되살린다).
 *  즉 게이트가 아무리 정확해져도 그 뒤로는 무의미했다 — '시도때도없이 뜬다'의 실제 정체가 이것이다.
 *
 * #4480 — 앱 주소 경유(#/app-open/<앱>?…&state=…)와 크게 보기(#/full/<앱>)도 지나가는 자리다.
 *  · 경유 탭은 한 번 쓰고 끝이다. 되살아나면 이미 쓴 state 로 다시 열어, 워크스페이스를 열었는데 앱 주소의
 *    «로그인을 마치지 못했습니다» 로 넘어갔다(2026-10-14 상민님 실측, 사파리).
 *  · 크게 보기는 앱을 셸 위에 덮는 따로 연 창이다. 되살아나면 다음에 라이블리를 열 때 앱이 셸을 덮고 선다.
 * #4482 — 앱 동의 경유(#/app-grant/<앱>?v=…&next=…)도 같다. 앱 주소(새 탭)에서 동의를 받으러 왔다 돌아가는 자리라, 되살아나면
 *  라이블리를 열었는데 동의 창이 뜨고 앱 주소로 넘어간다.
 */
export function routeSticky(route: string): boolean {
  const k = routeKey(route);
  //  messenger-link — #6668 메신저 본인 확인(한 번 쓰는 주소)
  //  ask — #5713 요청 주소(그 세션 화면으로 넘기는 경유지 · 요청이 끝나면 빈 화면이다 — 되살릴 까닭이 없다)
  //  system — #6702 설정은 창이다(v2/settings.ts). 옛 저장본에 남은 설정 탭은 되살리지 않는다
  return k !== 'raw:welcome' && !/^raw:(app-open|app-grant|full|open|ask|messenger-link|system)(\/|\?|$)/.test(k);   // open — #4769 설치한 앱의 문(인스턴스로 넘긴다)
}

export interface TabsApi {
  strip: HTMLElement;
  tabs: ShellTab[];
  active(): ShellTab;
  /** 활성 탭 조회 — **부작용 없음**(active() 는 없으면 만들어 활성화한다 — 부팅 전 관찰용은 이걸 쓴다). */
  current(): ShellTab | null;
  add(route: string, opts?: { activate?: boolean; title?: string }): ShellTab;
  activate(tab: ShellTab): void;
  openFromCurrent(route: string): void;
  returnToSource(tab: ShellTab): boolean;
  /** 화면 표현이 상단 탭이든 좌측 앱 목록이든 같은 닫기 의미를 쓴다. */
  close(tab: ShellTab): void;
  /** 활성 탭의 라우트가 (hashchange 로) 바뀌었다 — 제목 다시 계산·저장. */
  routed(tab: ShellTab): void;
  find(route: string): ShellTab | undefined;
  /** 저장돼 있던 활성 탭(아직 활성화 전) — 부팅 딥링크가 이 탭을 그 화면으로 데려간다. 없으면 null. */
  initial(): ShellTab | null;
  paint(): void;
  save(): void;
}

export function createTabs(centerHost: HTMLElement, asideHost: HTMLElement, hooks: TabsHooks): TabsApi {
  const tabs: ShellTab[] = [];
  const sourceTabs = new WeakMap<ShellTab, ShellTab>();
  let activeTab: ShellTab | null = null;
  let seq = 0;
  let stamp = 0;   // 마지막으로 찍은 «본 시각» — 다음 도장은 늘 이보다 크다(lib/tab-landing nextStamp)
  // 줄은 두 겹이다(원준 2026-08-20 "[모든 탭] 단추가 다른 탭을 가린다"):
  //  · strip(.v2-tabs) — 자리만 잡는 바깥 틀. 모바일 상단 바가 통째로 옮겨 가는 것도 이 요소다.
  //  · scroll(.v2-tabs-scroll) — 탭이 눕고 **여기만 굴러간다**.
  //  · [모든 탭] 은 그 바깥에 붙는 **끝막이** — 종전엔 굴러가는 줄 안에 sticky 로 얹혀 있어 지나가는 탭을 덮었고,
  //    no-aside 모드의 오른쪽 여백(112px) 때문에 줄 끝이 아니라 어중간한 자리에 떠 있었다(실측: 1336px, 줄 끝 1500px).
  const strip = el('div', { class: 'v2-tabs' });
  const scroll = el('div', { class: 'v2-tabs-scroll', role: 'tablist', 'aria-label': '열린 화면' });

  function mkTab(route: string, title?: string, draft?: string): ShellTab {
    const t: ShellTab = {
      id: 'tab' + (++seq),
      route, title: title || hooks.titleFor(route).title, noAside: hooks.titleFor(route).noAside,
      center: el('div', { class: 'v2-tabpane', hidden: true }),
      aside: el('div', { class: 'v2-aside-pane', hidden: true }),
      rendered: false, chat: null, appInstanceId: null, appId: null, appView: null, seq: 0,
      draft: draft || '', seenAt: 0,
    };
    centerHost.append(t.center);
    asideHost.append(t.aside);
    tabs.push(t);
    return t;
  }

  function save(): void {
    if (EMBEDDED) return;
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        //  draft(아직 안 보낸 지시)·seen(본 시각, #3890)은 있을 때만 싣는다 — 빈 값까지 적으면 저장본이 쓸데없이 커진다.
        //  ⚠ 지나가는 화면(#/welcome · #/app-open · #/full)은 저장하지 않는다 — 되살아나면 서버 판정을 우회하거나 쓴 값으로 다시 연다(routeSticky).
        tabs: tabs.filter((t) => routeSticky(t.route)).map((t) => {
          const o = t.draft ? { route: t.route, title: t.title, draft: t.draft.slice(0, 8000) } : { route: t.route, title: t.title };
          return t.seenAt > 0 ? { ...o, seen: t.seenAt } : o;
        }),
        active: Math.max(0, tabs.filter((t) => routeSticky(t.route)).indexOf(activeTab as ShellTab)),
      }));
    } catch (_) { /* noop */ }
  }

  function activate(tab: ShellTab): void {
    if (activeTab === tab) return;
    //  #3890 — 들어오는 탭에 «지금» 을 찍는다. 보는 구간은 한 번에 하나라 **들어온 순서가 곧 최근에 본 순서**다 —
    //   보던 탭을 닫았을 때 남은 탭 중 도장이 가장 큰 것이 «바로 전에 보던 화면» 이다(close → pickLanding).
    tab.seenAt = stamp = nextStamp(stamp, Date.now());
    for (const t of tabs) { t.center.hidden = t !== tab; t.aside.hidden = t !== tab; }
    activeTab = tab;
    const fresh = !tab.rendered;
    tab.rendered = true;
    hooks.onActivate(tab, fresh);
    paint(); save();
  }

  // ── 연달아 닫기(원준 2026-08-20) ────────────────────────────────────────────
  //  탭은 남은 폭을 나눠 갖는다(flex 1 1 0). 그래서 하나 닫으면 나머지가 **즉시 넓어져** ×가 커서 밑에서 달아나고,
  //  같은 자리에서 두 번째를 닫으려면 매번 마우스를 다시 찾아가야 했다. 브라우저가 쓰는 방법을 그대로 쓴다 —
  //  **닫는 동안에는 탭 폭을 그대로 얼려 둔다**(그러면 오른쪽 탭이 방금 닫힌 자리로 정확히 미끄러져 들어와 ×가
  //  커서 밑에 그대로 온다). 얼음은 **줄에서 마우스가 벗어나면** 녹는다.
  let frozenW: number | null = null;
  function freezeWidths(): void {
    const one = scroll.querySelector('.v2-tab') as HTMLElement | null;
    if (one) { frozenW = Math.round(one.getBoundingClientRect().width); strip.classList.add('freeze'); }
  }
  function thaw(): void {
    if (frozenW == null) return;
    frozenW = null;
    strip.classList.remove('freeze');
    paint();
  }
  strip.addEventListener('pointerleave', thaw);

  function close(tab: ShellTab): void {
    const i = tabs.indexOf(tab);
    if (i < 0) return;
    freezeWidths();
    tabs.splice(i, 1);
    hooks.onClose(tab);
    tab.center.remove(); tab.aside.remove();
    if (activeTab === tab) {
      activeTab = null;
      //  ★ #3890 — 옆 칸이 아니라 **가장 최근에 보던 탭**으로 간다(VS Code 기본값 · lib/tab-landing 머리말).
      //   종전엔 배열에서 닫힌 자리의 옆 칸이었는데, 탭 줄을 안 그리므로(main.ts TABS_OFF) 사람은 그 순서를 볼 수
      //   없다 — 서버도 모르는 옛 세션 탭이 옆 칸이라는 이유로 올라왔다(상민님 신고 2026-09-11).
      //   갈 곳이 없으면 홈 — 쓰다 만 지시가 없는 빈 홈이 이미 있으면 그걸 쓴다(빈 홈을 하나 더 쌓지 않는다).
      const next = pickLanding(tabs, (t) => !hooks.canLand || hooks.canLand(t))
        || tabs.find((t) => routeKey(t.route) === 'home' && !(t.draft || '').trim())
        || add('#/', { activate: false });
      activate(next);
    } else { paint(); save(); }
  }

  function add(route: string, opts?: { activate?: boolean; title?: string }): ShellTab {
    if (frozenW != null) { frozenW = null; strip.classList.remove('freeze'); }   // 탭이 늘면 언 폭은 의미가 없다
    const t = mkTab(route, opts?.title);
    if (opts?.activate !== false) activate(t); else { paint(); save(); }
    return t;
  }

  // 탭 아이콘 — 사이드바와 같은 붓(24 뷰박스·현재색 스트로크). 홈/프로젝트/세션/앱이 모양으로 갈린다.
  //  '새 세션 자리'(kind='new')는 프로젝트 주소를 쓰지만 폴더가 아니라 **말풍선에 ＋** 다 — 그 탭에서 사람이 보는
  //  것은 프로젝트가 아니라 곧 열릴 세션이다(원준 2026-08-20).
  function icon(route: string, state?: string, kind?: string): SVGElement {
    const k = routeKey(route);
    //  #4233: 홈 · 프로젝트 · 세션 · 지난 세션 · 휴지통은 lib/icon-paths.ts 한 벌의 그림을 쓴다(사이드바와 같은 그림).
    //  #4233(원준 2026-10-04): 프로젝트 = 과녁(15px 자리라 큰 과녁) · 새 세션 = 말풍선과 더하기(다른 화면과 같은 그림).
    const d = kind === 'new' ? [ICONS.sessNew]
      : k === 'home' ? [ICONS.home]
      : k.startsWith('p:') ? [ICONS.proj]
      : k.startsWith('s:') ? [ICONS.chat]
      : k === 'raw:archive' ? [ICONS.archive]
      : k === 'raw:trash' ? [ICONS.trash]
      : ['M4 5h16v12H4z', 'M4 9h16'];
    // 상태는 **아이콘 색**으로 말한다(원준 2026-08-20) — 도는 중 파랑 · 확인 필요 앰버 · 끝남 민트.
    //  글자·바탕은 '켜진 탭인가'만 말하므로 두 축이 섞이지 않는다.
    const st = state === 'busy' || state === 'wait' || state === 'done' ? ' st-' + state : '';
    return sv('svg', { viewBox: '0 0 24 24', class: 'v2-tab-ic' + st, 'aria-hidden': 'true' }, ...d.map((p) => sv('path', { d: p })));
  }

  // ── 끌어 옮기기 — 크롬 탭 문법(원준 2026-08-20 "지금 모션이 부자연스럽다") ──
  //  종전엔 HTML5 드래그였다: 반투명 고스트가 따라다니고 **놓는 순간에만** 순서가 바뀌어,
  //  '집어서 옮긴다'가 아니라 '어딘가에 던진다'로 읽혔다. 포인터로 직접 옮긴다 —
  //   · 잡은 탭은 커서를 **그대로** 따라온다(transition 없음 + 살짝 떠 보이는 그림자).
  //   · 지나친 이웃은 잡은 탭의 폭만큼 옆으로 **미끄러져**(160ms) 자리를 비운다.
  //   · 놓으면 빈 자리로 안착한 **뒤에** 목록을 고친다(먼저 고치면 화면이 한 번 튄다).
  //  손가락(touch)은 제외 — 탭 줄은 가로 스크롤이라 끌기를 가로채면 넘길 수가 없다.
  interface Drag {
    tab: ShellTab; el: HTMLElement; startX: number; pointerId: number; moved: boolean;
    from: number; to: number; els: HTMLElement[]; rects: DOMRect[]; step: number;
  }
  let drag: Drag | null = null;
  let dragJustMoved = false;          // 끌고 난 직후의 click 은 탭 전환이 아니다
  function clearDragStyles(d: Drag): void {
    for (const n of d.els) { n.style.transform = ''; n.style.transition = ''; }
    d.el.classList.remove('dragging');
    strip.classList.remove('dnd');
  }
  function beginDrag(t: ShellTab, node: HTMLElement, e: PointerEvent): void {
    if (drag || editLocked() || e.button !== 0 || e.pointerType === 'touch') return;
    // ⚠ 탭 안의 단추(닫기 ×) 위에서 누른 것은 **끌기가 아니다**. 여기서 걸러 내지 않으면 pointerdown 이 탭으로
    //  버블링해 끌기가 시작되고, `setPointerCapture` 가 그 뒤의 click 을 탭 노드로 가져간다 — 그래서 ×의 onclick 이
    //  영영 안 불리고 **눌러도 탭이 안 닫혔다**(원준 2026-08-20 신고: 지식 탭 × 가 먹지 않음). 이름 편집칸이
    //  `onpointerdown: stopPropagation` 으로 자기를 지키는 것과 같은 방어를, 단추 쪽은 여기 한 곳에서 한다.
    if ((e.target as HTMLElement | null)?.closest('button')) return;
    // 순서 계산은 **모든 탭 기준**(다른 세션의 최신 판) + 탭 노드는 **굴러가는 안쪽 줄**에서 찾는다(끝막이 분리).
    const els = tabs.map((x) => (scroll as HTMLElement).querySelector('[data-tab="' + x.id + '"]') as HTMLElement);
    if (els.some((n) => !n)) return;
    const from = tabs.indexOf(t);
    if (from < 0) return;
    const rects = els.map((n) => n.getBoundingClientRect());
    // 이웃이 비켜 줄 거리 = 잡은 탭의 폭 + 탭 사이 간격(줄에서 실측 — 폭이 제각각이라 상수로 두면 어긋난다).
    const gap = rects.length > 1 ? Math.max(0, Math.round(rects[1].left - rects[0].right)) : 3;
    drag = { tab: t, el: node, startX: e.clientX, pointerId: e.pointerId, moved: false, from, to: from, els, rects, step: rects[from].width + gap };
    try { node.setPointerCapture(e.pointerId); } catch (_) { /* noop */ }
  }
  function onDragMove(e: PointerEvent): void {
    const d = drag;
    if (!d || e.pointerId !== d.pointerId) return;
    const dx = e.clientX - d.startX;
    if (!d.moved) {
      if (Math.abs(dx) < 4) return;    // 손떨림은 클릭이다
      d.moved = true;
      strip.classList.add('dnd');      // 이 클래스가 붙어 있는 동안만 이웃이 미끄러진다
      d.el.classList.add('dragging');
    }
    d.el.style.transform = 'translateX(' + dx + 'px)';
    const c = d.rects[d.from].left + d.rects[d.from].width / 2 + dx;
    let to = d.from;
    for (let i = 0; i < d.rects.length; i++) {
      if (i === d.from) continue;
      const mid = d.rects[i].left + d.rects[i].width / 2;
      if (i > d.from && c > mid) to = Math.max(to, i);
      if (i < d.from && c < mid) to = Math.min(to, i);
    }
    d.to = to;
    for (let i = 0; i < d.els.length; i++) {
      if (i === d.from) continue;
      const shift = (i > d.from && i <= to) ? -d.step : (i < d.from && i >= to) ? d.step : 0;
      d.els[i].style.transform = shift ? 'translateX(' + shift + 'px)' : '';
    }
  }
  function endDrag(e?: PointerEvent): void {
    const d = drag;
    if (!d || (e && e.pointerId !== d.pointerId)) return;
    drag = null;
    try { d.el.releasePointerCapture(d.pointerId); } catch (_) { /* noop */ }
    if (!d.moved) { clearDragStyles(d); return; }
    dragJustMoved = true;
    const land = d.to === d.from ? 0
      : d.to > d.from ? (d.rects[d.to].right - d.rects[d.from].right)
      : (d.rects[d.to].left - d.rects[d.from].left);
    d.el.style.transition = 'transform .16s ease';
    d.el.style.transform = 'translateX(' + land + 'px)';
    window.setTimeout(() => {
      const cur = tabs.indexOf(d.tab);
      if (cur >= 0 && d.to !== d.from) {
        tabs.splice(cur, 1);
        tabs.splice(Math.max(0, Math.min(d.to, tabs.length)), 0, d.tab);
        save();
      }
      clearDragStyles(d);
      paint();
      window.setTimeout(() => { dragJustMoved = false; }, 0);
    }, d.to === d.from ? 0 : 170);
  }
  window.addEventListener('pointermove', onDragMove);
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);

  // ── 탭 이름 두 번 눌러 고치기(원준 2026-08-20) — 세션 탭만.
  //  20초 폴링이 입력 중인 칸을 지우지 않게, 고치는 동안 paint 를 멈춘다(session-chat 의 renaming 과 같은 규칙).
  let editing: ShellTab | null = null;
  let editEl: HTMLInputElement | null = null;
  //  ⚠ 잠금은 **화면에 살아 있는 입력칸**에만 걸린다. 편집칸이 DOM 에서 떨어져 나가면(탭 줄이 통째로 옮겨가는
  //   모바일 전환, 닫힌 탭, 바깥 재렌더) blur 도 Esc 도 오지 않아 잠금이 영영 안 풀린다 —
  //   그러면 paint 가 멈춰 탭 줄이 굳고 끌기도 안 걸린다(실측: dev 에서 탭 줄이 굳어 드래그가 시작되지 않았다).
  function editLocked(): boolean {
    if (!editing) return false;
    if (editEl && editEl.isConnected) return true;
    editing = null; editEl = null;
    return false;
  }
  function startRename(t: ShellTab, node: HTMLElement): void {
    if (editLocked() || drag || !hooks.canRename || !hooks.canRename(t) || !hooks.onRename) return;
    if (!node.isConnected) return;                       // 이미 갈아치워진 옛 노드에는 편집칸을 열지 않는다
    const label = node.querySelector('.t') as HTMLElement | null;
    if (!label) return;
    editing = t;
    const input = el('input', { class: 'v2-tab-in', type: 'text', maxlength: '80', value: t.title, 'aria-label': '세션 이름', spellcheck: 'false' }) as HTMLInputElement;
    let closed = false;
    const done = (): void => { editing = null; editEl = null; paint(); };
    const cancel = (): void => { if (closed) return; closed = true; done(); };
    const commit = async (): Promise<void> => {
      if (closed) return;
      const to = input.value.replace(/\s+/g, ' ').trim();
      if (!to || to === t.title) { cancel(); return; }
      closed = true; input.disabled = true;
      try { await hooks.onRename!(t, to); } catch (_) { /* 알림은 호출자가 냈다 */ }
      done();
    };
    input.onkeydown = (ev: KeyboardEvent) => {
      if (ev.isComposing) return;            // 한글 조합 중 Enter 는 확정이지 저장이 아니다
      if (ev.key === 'Enter') { ev.preventDefault(); void commit(); }
      else if (ev.key === 'Escape') { ev.preventDefault(); cancel(); }
    };
    input.onblur = () => { void commit(); };
    input.onpointerdown = (ev: Event) => ev.stopPropagation();   // 고치는 중엔 끌기가 시작되지 않게
    input.onclick = (ev: Event) => ev.stopPropagation();
    editEl = input;
    label.replaceWith(input);
    input.focus(); input.select();
  }

  function paint(): void {
    if (drag || editLocked()) return; // 끌거나 고치는 중에 다시 그리면 그 동작이 끊긴다(20초 폴링도 paint 를 부른다)
    const kids: HTMLElement[] = tabs.map((t) => {
      const info = hooks.titleFor(t.route);
      // ★ id 꼬리 폴백(provisional)으로 **저장본을 덮지 않는다**(#2022). 종전엔 무조건 덮고 곧바로 save() 해서,
      //  이름을 한 번도 못 들어 본 세션이 그 자리에서 `세션 <id꼬리>` 로 굳었다(#2028 의 기억은 그런 세션을
      //  아직 모른다 — 그 기억은 '한 번 본 적 있는' 이름만 지킨다).
      if (!info.provisional || !t.title) t.title = info.title;
      t.noAside = info.noAside;
      // 줄에 눕는 이름은 **짧게** — 세션 이름이 한 문단인 경우가 흔하다(첫 지시가 그대로 이름이 된다).
      //  전문은 툴팁과 [모든 탭] 목록이 갖는다(정보를 버리지 않는다).
      const short = t.title.length > 26 ? t.title.slice(0, 26).trimEnd() + '…' : t.title;
      const on = t === activeTab;
      const node = el('div', {
        class: 'v2-tab' + (on ? ' on' : ''), role: 'tab', 'aria-selected': String(on),
        'data-tab': t.id,
        title: hooks.canRename && hooks.canRename(t) ? t.title + ' — 두 번 누르면 이름을 바꿉니다' : t.title,
        onclick: () => { if (dragJustMoved) return; activate(t); },
        ondblclick: () => startRename(t, node),
        onpointerdown: (e: PointerEvent) => beginDrag(t, node, e),
        // 가운데 클릭 = 닫기(브라우저 탭 문법)
        onauxclick: (e: MouseEvent) => { if (e.button === 1) { e.preventDefault(); close(t); } },
      },
        icon(t.route, info.state, info.kind),
        el('span', { class: 't', text: short }),
        el('button', {
          class: 'x', type: 'button', 'aria-label': `「${t.title}」 탭 닫기`, title: '탭 닫기',
          onclick: (e: Event) => { e.stopPropagation(); close(t); },
        }, sv('svg', { viewBox: '0 0 24 24', class: 'v2-tab-xic', 'aria-hidden': 'true' }, sv('path', { d: 'M6 6l12 12M18 6L6 18' }))));
      // 닫는 중이면 폭을 얼린 값으로 고정한다(위 주석) — 오른쪽 탭이 방금 닫힌 자리로 그대로 미끄러져 온다.
      if (frozenW != null) node.style.flex = '0 0 ' + frozenW + 'px';
      return node;
    });
    // ＋(새 빈 탭)는 줄에 두지 않는다 — 새 탭을 여는 자리는 사이드바 맨 위 [새 작업] 하나다(같은 일을 두 곳에
    //  두면 어느 쪽이 정본인지 흐려진다). 세션은 그와 별개로 저절로 제 탭에서 열린다.
    // ── 탭이 많아지면(원준 2026-08-20 "이름이 제대로 안 보인다") ──────────────────
    //  ① 탭은 일정 폭 아래로는 줄지 않는다(CSS min-width) → 글자가 뭉개지는 대신 **줄이 굴러간다**.
    //  ② 활성 탭은 더 넓게 — 지금 보고 있는 것만은 늘 읽혀야 한다.
    //  ③ 그래도 다 안 보이므로 오른쪽 끝에 **[모든 탭]** 을 둔다: 전문 이름·상태로 찾아 누르고 거기서 닫을 수도 있다.
    //     (브라우저 탭의 ⌄ 목록과 같은 문법 — 줄 밖으로 밀린 탭이 사라진 것처럼 보이지 않게 하는 장치다.)
    const menuBtn = el('button', {
      class: 'v2-tab-menu', type: 'button', title: '열린 탭 전체를 목록으로 봅니다',
      'aria-label': `열린 탭 ${tabs.length}개 — 목록`,
      onclick: (e: MouseEvent) => openTabMenu(e.currentTarget as HTMLElement),
    }, el('span', { class: 'n', text: String(tabs.length) }),
      sv('svg', { viewBox: '0 0 24 24', class: 'v2-tab-ic', 'aria-hidden': 'true' }, sv('path', { d: 'M6 9l6 6 6-6' })));
    scroll.replaceChildren(...kids);
    strip.replaceChildren(scroll, menuBtn);
    // 탭이 줄 폭을 넘치면(모바일 상단 바·좁은 창) 활성 탭이 보이게 가로로만 굴린다 — 세로는 건드리지 않는다(nearest = 이미 보이면 0).
    const on = scroll.querySelector('.v2-tab.on') as HTMLElement | null;
    if (on && scroll.scrollWidth > scroll.clientWidth) on.scrollIntoView({ inline: 'nearest', block: 'nearest' });
    hooks.onRetitled?.(activeTab);   // #5301 — 위 루프가 고친 이름(t.title)으로 브라우저 탭 제목을 맞춘다
  }

  /** [모든 탭] — 전문 이름으로 찾아가는 목록. 줄에서 잘린 이름을 여기서는 통째로 본다. */
  function openTabMenu(anchor: HTMLElement): void {
    const list = el('div', { class: 'v2-tabpop-list' });
    const rows: Array<{ tab: ShellTab; node: HTMLElement }> = [];
    let closePop: (() => void) | null = null;
    for (const t of tabs) {
      const info = hooks.titleFor(t.route);
      const row = el('div', { class: 'v2-tabpop-row' + (t === activeTab ? ' on' : '') },
        el('button', { class: 'go', type: 'button', title: info.title,
          onclick: () => { closePop?.(); activate(t); } },
          icon(t.route, info.state, info.kind), el('span', { class: 'n', text: info.title })),
        el('button', {
          class: 'x', type: 'button', 'aria-label': `「${info.title}」 닫기`, title: '이 탭 닫기',
          onclick: () => { closePop?.(); close(t); } },
        sv('svg', { viewBox: '0 0 24 24', class: 'v2-tab-xic', 'aria-hidden': 'true' }, sv('path', { d: 'M6 6l12 12M18 6L6 18' }))));
      rows.push({ tab: t, node: row });
      list.append(row);
    }
    const find = el('input', { class: 'v2-tabpop-find', type: 'search', placeholder: '탭 찾기 — 이름 일부', 'aria-label': '탭 찾기' }) as HTMLInputElement;
    find.addEventListener('input', () => {
      const q = find.value.trim().toLowerCase();
      for (const r of rows) r.node.hidden = !!q && !r.tab.title.toLowerCase().includes(q);
    });
    closePop = anchoredPopover(anchor, el('div', { class: 'v2-tabpop' },
      el('p', { class: 'v2-tabpop-h', text: `열린 탭 ${tabs.length}개` }),
      ...(tabs.length > 8 ? [find] : []),
      list));
    if (tabs.length > 8) window.setTimeout(() => find.focus(), 0);
  }

  // 가로 줄에서 세로 휠은 쓸모가 없다 — 트랙패드·마우스 어느 쪽으로도 줄이 굴러가게 바꿔 준다.
  scroll.addEventListener('wheel', (e: WheelEvent) => {
    if (e.deltaY === 0 || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    if (scroll.scrollWidth <= scroll.clientWidth) return;
    e.preventDefault();
    scroll.scrollLeft += e.deltaY;
  }, { passive: false });

  // 저장된 탭 복원 — 라우트·제목·아직 안 보낸 지시·본 시각만(화면 내용은 처음 누를 때 그린다). 못 읽으면 빈 채로 시작.
  let restoredActive = 0;
  try {
    const st = EMBEDDED ? null : JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (st && Array.isArray(st.tabs)) {
      const wantIdx = Math.max(0, Number(st.active) || 0);
      // ⚠ 복원에는 **중복 제거**가 필요하다 — 저장본에 같은 화면이 두 번 들어 있으면(옛 버그가 만든 잔재도) 그대로
      //  탭 두 개로 되살아나고, 그 뒤로는 find() 가 첫 번째만 잡으므로 둘째가 영영 남는다(원준 2026-08-20 신고).
      //  옛 저장본에 박혀 있던 #/welcome 도 되살리지 않는다(#2171 routeSticky).
      //  ★ 상한(12)은 **보던 것 + 최근에 본 순서**로 자른다(#3890). 종전 `slice(0, 12)` 는 앞에서 12개 = 가장 오래 연
      //   탭을 남기고 방금 연 탭을 버렸다 — 옛 탭이 새로고침마다 살아남아 배열 앞쪽에 눌러앉은 뿌리다.
      let want = -1;
      for (const i of planRestore(st.tabs, wantIdx, 12, routeKey, routeSticky)) {
        const t = st.tabs[i];
        const tab = mkTab(t.route, typeof t.title === 'string' ? t.title : undefined, typeof t.draft === 'string' ? t.draft : undefined);
        tab.seenAt = seenValue(t.seen);
        stamp = Math.max(stamp, tab.seenAt);   // 새로 찍을 도장이 복원된 어느 값보다도 크게(시계가 뒤로 가도)
        if (i === wantIdx) want = tabs.length - 1;
      }
      restoredActive = Math.min(Math.max(0, want >= 0 ? want : 0), Math.max(0, tabs.length - 1));
    }
  } catch (_) { /* noop */ }

  const api: TabsApi = {
    strip, tabs,
    active: () => { if (!activeTab) activate(tabs[restoredActive] || mkTab('#/')); return activeTab!; },
    current: () => activeTab,
    add, activate, close,
    openFromCurrent(route) {
      const source = activeTab;
      const existing = tabs.find((t) => sourceTabs.get(t) === source && t.route === route);
      const tab = existing || add(route, { activate: false });
      if (source) sourceTabs.set(tab, source);
      activate(tab);
    },
    returnToSource(tab) {
      const source = sourceTabs.get(tab);
      if (!source || !tabs.includes(source)) return false;
      activate(source);
      return true;
    },
    routed: (tab) => { const info = hooks.titleFor(tab.route); if (!info.provisional || !tab.title) tab.title = info.title; tab.noAside = info.noAside; paint(); save(); },
    find: (route) => tabs.find((t) => routeKey(t.route) === routeKey(route)),
    initial: () => tabs[restoredActive] || null,
    paint, save,
  };
  return api;
}
