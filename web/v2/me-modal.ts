// v2/me-modal.ts — 좌하단 [나] 행이 여는 **내 프로필 · 환경설정** 창(#1843, 원준 2026-08-21).
//
//  왜 모달인가: 개인 설정은 '보는 것'이 아니라 **잠깐 들렀다 나오는 것**이다. 지금 보던 화면(세션·프로젝트)을
//   탭으로 밀어내고 관리탭까지 다녀오게 하면, 프사 한 장 바꾸려고 작업 맥락을 잃는다. 슬랙·노션·리니어가 전부
//   프로필/환경설정을 오버레이로 두는 이유가 이것이고, 우리 발치의 [나] 행도 같은 문법을 따른다.
//
//  구조(슬랙 환경설정 문법): [좌 목록 | 우 내용] 2단. 왼쪽은 **주제**(프로필 · 계정 · 보안 · 화면 · 알림 |
//   AI 계정 · AI 개인화 · 내 컴퓨터)이고, 오른쪽만 갈아 끼운다. 발치에는 [사용 가이드], [고급 설정]과 로그아웃 — 슬랙과
//   같은 자리다(이 창을 떠나는 일은 목록 맨 아래). 순서의 근거는 SECS 위 주석.
//  #6702(원준 2026-12-24) — 부품은 [고급 설정]과 같은 settings-ui 를 쓴다. 지금 누구로 있나(얼굴 · 이름 · 이메일)는 왼쪽 목록 맨 위에 있다.
//   고쳐서 저장하는 칸([프로필] · [AI 개인화])은 창 아래의 저장 줄 하나를 함께 쓴다. 저장하지 않고 닫거나 칸을 옮기면 한 번 묻는다(leave).
//
//  ── #1898 — 내보내던 링크를 창 안으로 ────────────────────────────────────────────────
//  [AI 계정]은 종전에 이 창이 관리탭으로 **내보내던 링크**였다([계정 · 보안 ▸ 더 자세한 설정]). 개인
//   설정을 보러 들어와서 다른 앱으로 튕겨 나가면 그건 창을 닫는 것과 같다 — 그래서 이 창으로 들였다.
//   **새로 만들지 않는다**: 관리탭이 쓰던 바로 그 부품(myAiAccountsCard)을 그대로 부른다. 부품 소유는
//   저쪽에 두고 여기선 자리만 내준다 — 두 벌이 되면 한쪽만 고쳐진다.
//   관리탭 쪽 입구는 새 셸에서 감춘다(admin-shell sectionHidden) — 클래식엔 이 창이 없어 그쪽엔 남긴다.
//  [외부 서비스]도 같은 이유로 함께 들였다가 **2026-09-03 에 뺐다** — 아래 그 자리의 주석에 이유가 있다.
//
//  ── #2199 → #6702 — 설정 화면의 문이 이 창으로 ─────────────────────────────────────
//  런치패드의 [설정] 앱을 뺐다(apps.ts hidden). 워크스페이스 · 관리 설정으로 가는 문은 이 창 발치의 [고급 설정] 하나다(원준 2026-12-23).
//   누르면 이 창이 닫히고 화면 전체를 덮는 설정(v2/settings.ts)이 선다. 종전엔 [고급 설정] 탭에 목차를 한 번 더 그렸다 —
//   목차를 두 번 거쳤고, 고른 화면은 액자로 떠서 하던 화면으로 돌아오지 못했다.
//   같이 옮긴 것: [AI 주입 문구](모두에게 적용) → 고급 설정 · 자동 업데이트(모두에게 적용) → 고급 설정 [일반] · 로그인 정보 직접 넣기 → 이 창 [AI 계정] 아래.
//
//  ── #6657 — 이 창의 디자인 규칙 ────────────────────────────────────────────────
//  이름 · 상태 · 단추만 둔다. 설명 문장을 붙이지 않는다(원준 2026-12-21 «저 모달로 뜨는 설정 수정할 때 이 방식을 꼭 써라»).
//   규칙 전문 = 지식 `settings-modal-design-rule-6657` · 본보기 = ai-account-pane.ts([AI 계정]). 이 창을 고치기 전에 읽는다.
//
//  ⚠ 저장 규약: 서버(POST /api/ui/me/profile)는 **미전송 필드를 보존**하는 patch 다. 그래서 [프로필]은
//   body_md 를 안 보내고 [AI 개인화]는 이름·아바타를 안 보낸다 — 한 창에 둘이 같이 있어도 서로를 지우지 않는다.
//  ⚠ 화면을 **한 번 만들어 두고 보이기만 토글**한다(다시 짓지 않는다) — 칸을 옮겨 다녀도 [AI 계정]의 로그인 진행 같은 것이 끊기지 않는다.
//  ⚠ 단 서버를 더 부르는 화면([AI 계정]·[내 컴퓨터]·[사용량])은 **처음 펼 때** 그린다 — 열 때마다
//   ai-accounts·sessions 까지 부르면 안 볼 수도 있는 화면 때문에 창이 늦게 뜨고, 그러면 '잠깐 들르는 창'이
//   아니게 된다.
import { LIV_ENTRY_VISIBLE } from '../lib/liv-entry.js';   // #4970 리브 진입점 숨김
import { api, closeOverlay, el, sayInto, featureOn, logout, markShellSwitch, openOverlay, personName, profileAvatar, setUiModeOverride, state, sv, toast } from '../core.js';
import { productOn } from '../lib/product-routes.js';
import { ICONS } from '../lib/icon-paths.js';   // #4233 선 아이콘 한 벌
import { area, ask, button, dialog, draft, failed, group, input, item, loading, mayLeave, notice, pageHead, paint, row, saveBar, segment, select, toggle, value, type Draft, type Kid } from '../settings-ui.js';
import { listSessionApps, type SessionApp } from './app-session.js';   // #4769 [알림] 의 앱 줄 — 알림을 보내는 앱마다 on/off
import { AVA_COLORS, PROF_DEV, PROF_LANG, PROF_TONE, applyMyProfileSaved, changePasswordModal, companyLoginRow, fileToAvatarDataUrl, parseMyProfile } from '../me-profile.js';
import { THEME_ORDER, applyToOpenTabs, harnessThemeSync, pushThemeToOpenTabs, setApplyToOpenTabs, setHarnessThemeSync, setThemePref, themePref, type ThemePref } from '../theme.js';
//  #1898 — 관리탭 화면의 본체를 그대로 부른다(소유는 그쪽 — 여기서 다시 만들지 않는다).
import { headlessLoginPanel } from '../me-ai.js';
import { aiAccountAdvanced, mountAiAccountPane, type AiAccountTab } from './ai-account-pane.js';   // #6657 [AI 계정]
import { computerPane } from './me-computer.js';   // #5965 «내 컴퓨터» — 내 컴퓨터 목록(웹 · 앱) + 이 PC 설정(앱)
import { planOver } from '../lib/my-computers.js';
import { mountSessionSecretPane } from './session-secret-pane.js';   // #6811 «비밀값»
import { fetchUsage, usagePane } from './me-usage.js';   // #5965 «사용량» — app.lvly.io/usage 를 설정 창으로

export interface MeModalOpts {
  /** 저장으로 이름·프사가 바뀌었다 — 사이드바(와 부른 쪽)가 다시 그리도록. */
  onSaved?: () => void;
  /** 처음 펼 화면. 기본 '프로필'. */
  tab?: SecKey;
  /** [AI 계정] 을 어느 쪽으로 펼지(#6657). 기본 «AI 세션». */
  aiTab?: AiAccountTab;
}

type SecKey = 'profile' | 'account' | 'usage' | 'look' | 'notify' | 'aiacct' | 'ai' | 'secret' | 'computer';
interface Sec { key: SecKey; label: string; icon: string[] }

// 좌 목록 — 순서가 곧 위계다. **나**에 관한 것을 먼저 다 보고, 그다음 **내 AI**, 마지막이 내 컴퓨터다
//  (원준 2026-09-03 — 이 순서·이 이름으로 정했다. 모두에게 적용되는 것은 2026-12-23 에 [고급 설정]으로 뺐다 #6702).
//  ① 나 — 나를 가리키는 것(프로필) → 내가 들어오는 법(계정 · 보안) → 내가 보는 것(화면) → 나를 부르는 법(알림)
//  ② 내 AI — 무엇으로 도나(AI 계정) → 나를 어떻게 대하나(AI 개인화)
//  ⚠ AI 묶음 안의 순서는 **닿는 순서**다: 계정이 안 이어져 있으면 개인화가 실릴 데가 없다. 그래서 [AI 계정]이 먼저다.
//  ⚠ 알림이 AI 묶음 **앞**으로 온 것은 종전 판단(2026-08-26 — AI 묶음 뒤·화면 앞)을 뒤집은 것이다. 알림·화면은
//   'AI 를 어떻게 세팅하나'가 아니라 **내가 무엇을 언제 받고 무엇을 보나** 라서, AI 가 아니라 '나' 묶음에 붙는다.
//  ⚠ '무엇에 닿나'(외부 서비스)는 여기 없다 — 사이드바 발치 [외부 앱 연결]이 그 자리다(2026-09-03).
const SECS: Sec[] = [
  { key: 'profile', label: '프로필', icon: ['M12 12.2a4.1 4.1 0 1 0 0-8.2 4.1 4.1 0 0 0 0 8.2', 'M4.6 20.2a7.4 7.4 0 0 1 14.8 0'] },
  // 방패 — 내가 이 서비스에 '들어오는 법'(로그인 수단 · 비밀번호). 아래 [AI 계정]의 열쇠와 겹치지 않는 붓.
  { key: 'account', label: '계정 · 보안', icon: ['M12 3.4 19 6v5.6c0 4.2-2.9 7.4-7 9-4.1-1.6-7-4.8-7-9V6z', 'M9.3 12.1l1.9 1.9 3.5-3.6'] },
  { key: 'look', label: '화면', icon: ['M4 5.5h16v10H4z', 'M9 19.5h6', 'M12 15.5v4'] },
  // 종 — 나를 부르는 법(#1842). 화면(위)이 '내가 무엇을 보나'면, 이건 '내가 무엇을 언제 받나'다.
  { key: 'notify', label: '알림', icon: [ICONS.bell] },   // #4233: 홈의 알림과 같은 그림
  // 열쇠 — 이 화면이 하는 일은 '로그인' 하나다(상태 확인 + 다시 로그인). 위 방패(계정 · 보안)와 겹치지 않는 붓.
  { key: 'aiacct', label: 'AI 계정', icon: ['M16 4.9a3.6 3.6 0 1 0 0 7.2 3.6 3.6 0 0 0 0-7.2', 'M13.5 11 5 19.5', 'M7 17.5l2 2', 'M9.5 15l2 2'] },
  { key: 'ai', label: 'AI 개인화', icon: ['M12 3.4l1.9 5.7 5.7 1.9-5.7 1.9L12 18.6l-1.9-5.7-5.7-1.9 5.7-1.9z', 'M18.5 16.5l.7 2.1 2.1.7-2.1.7-.7 2.1-.7-2.1-2.1-.7 2.1-.7z'] },
  // 자물쇠 — 내 세션의 명령줄 도구가 쓰는 값(#6811). 위의 열쇠(AI 로그인)와 다른 그림이다.
  { key: 'secret', label: '비밀값', icon: ['M6 11h12v9H6z', 'M8.5 11V7.7a3.5 3.5 0 0 1 7 0V11', 'M12 14.6v2'] },
];
// 슬라이더 — 여기서 고치는 게 아니라 **더 깊은 자리로 가는 문**(#2199 → #6702). 톱니는 [나] 행이 이미 쓰는 표식이라 겹치지 않게.
//  목록이 아니라 발치에 둔다: 위 항목은 이 창에서 고치는 것이고 이건 이 창을 닫고 가는 곳이다.
const ALL_ICON = ['M20.5 5h-6', 'M10.5 5h-7', 'M20.5 12h-8', 'M8.5 12h-5', 'M20.5 19h-4', 'M12.5 19h-9', 'M14.5 3v4', 'M8.5 10v4', 'M16.5 17v4'];

//  ④ 내 컴퓨터(#5965) — 이 계정으로 연결한 컴퓨터 목록(웹에서도 — 원준 2026-12-09 «가능해도 되지 않을까») + 앱 안에서는 이 PC 설정.
//   '나' 도 '내 AI' 도 아닌 **기기**의 것이라 그 둘 뒤, 목록 끝에 둔다. 종전 이름은 «이 컴퓨터»(앱에서만).
const COMPUTER_SEC: Sec = { key: 'computer', label: '내 컴퓨터', icon: ['M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16'] };
//  ⑤ 사용량(#5965) — 계정 한도. 계정 · 보안 바로 아래(내 계정에 걸린 것). 매니지드에서만(셀프호스트는 계정 서버가 없다).
const USAGE_SEC: Sec = { key: 'usage', label: '사용량', icon: ['M3.5 3.5v17h17', 'M7.5 15l4-4 3 3 5-6'] };
const managed = (): boolean => !!(state.me as { workspace?: { hub_url?: string | null } } | null)?.workspace?.hub_url;
/** 지금 그릴 목록 — 내 컴퓨터는 늘, 사용량은 매니지드에서만. */
function secList(): Sec[] {
  const out: Sec[] = [];
  for (const s of SECS) {
    out.push(s);
    if (s.key === 'account' && managed()) out.push(USAGE_SEC);
  }
  out.push(COMPUTER_SEC);
  return out;
}

let openBack: HTMLElement | null = null;   // 열려 있는 창 — 두 번 눌러 두 장이 겹치지 않게
/** 열려 있는 창의 «이 항목 펴기» — 창이 떠 있는 채로 다른 항목을 지목받으면(앱 메뉴의 «이 컴퓨터 설정…») 그 항목으로 옮긴다. */
let showOpen: ((k: SecKey) => void) | null = null;
/** 열려 있는 창의 [AI 계정] 을 그쪽으로 — 아직 안 그렸으면 그릴 때 쓴다. */
let showAiTab: ((t: AiAccountTab) => void) | null = null;

function ic(paths: string[], cls: string): SVGElement {
  return sv('svg', { viewBox: '0 0 24 24', class: cls, 'aria-hidden': 'true' }, ...paths.map((d) => sv('path', { d })));
}

/** [나] 창을 연다. 이미 열려 있으면 그 창을 그대로 둔다. */
export function openMeModal(opts: MeModalOpts = {}): void {
  if (openBack) { if (opts.tab && showOpen) { showOpen(opts.tab); if (opts.aiTab) showAiTab?.(opts.aiTab); } return; }
  const secs = secList();
  //  없는 항목을 지목받으면(브라우저에서 «이 컴퓨터») 첫 항목으로 — 빈 창을 띄우지 않는다.
  let cur: SecKey = opts.tab && secs.some((x) => x.key === opts.tab) ? opts.tab : 'profile';
  // 창을 닫으면 키보드 초점은 **부른 자리**로 돌아가야 한다(안 그러면 <body> 로 떨어져 Tab 이 화면 맨 앞부터 다시 돈다).
  const opener = document.activeElement as HTMLElement | null;

  const back = el('div', { class: 'v2me-back' });
  //  휴대폰(#6920) — 항목이 열 개라 탭 줄로 두면 네 줄로 접힌다. 아이폰 설정처럼 목록을 먼저 보이고, 고르면 그 칸(at-pane)으로 들어간다.
  const panel = el('section', { class: 'v2me is-me' + (opts.tab ? ' at-pane' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': '나' }) as HTMLElement;
  const close = (): void => {
    if (!openBack) return;
    openBack = null; showOpen = null; showAiTab = null;
    closeOverlay(back);
    document.removeEventListener('keydown', onKey, true);
    if (opener && document.contains(opener)) opener.focus();
  };
  //  이 창을 떠나거나 칸을 옮기기 전에 — 고친 것이 있으면 한 번 묻고, 버리기로 했으면 저장된 값으로 되돌린다(다음 칸에 저장 줄이 남지 않게).
  const edits: Draft<any>[] = [];
  const leave = (then: () => void): void => mayLeave(panel, () => { edits.forEach((d) => { if (d.dirty()) d.undo(); }); then(); });
  const quit = (): void => leave(close);
  const goTo = (hash: string): void => { close(); location.hash = hash; };
  // Esc = 닫기. 단 안쪽에 또 창이 떠 있으면(비밀번호 변경 등) 그쪽이 먼저 먹는다 — capture 를 쓰되 그 창이
  //  document.body 마지막 자식일 때는 넘긴다(중첩 모달은 자기 리스너로 스스로 닫는다).
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    if (document.body.lastElementChild !== back) return;
    if (back.querySelector('.v2ac-mp')) return;   // [AI 계정] 의 [관리] 메뉴가 열려 있으면 메뉴만 닫는다(#6657)
    e.stopPropagation();
    quit();
  };
  document.addEventListener('keydown', onKey, true);
  back.addEventListener('mousedown', (e: MouseEvent) => { if (e.target === back) quit(); });

  // ── 지금 누구로 있나(얼굴·이름·이메일) — 왼쪽 목록 맨 위. 저장하면 여기부터 바뀐다(바뀐 게 눈에 보여야 저장된 줄 안다). ──
  const headAva = el('span', { class: 'v2me-h-ava' });
  const headName = el('div', { class: 'v2me-h-name' });
  const headSub = el('div', { class: 'v2me-h-sub' });
  const paintHead = (): void => {
    const m: any = state.me || {};
    const nm = personName(m);   // 이름 판정은 한 곳(#1813)
    headAva.replaceChildren(profileAvatar(m.avatar || null, nm, m.userId, 'v2me-ava', { char: m.avatar_char, color: m.avatar_color }));
    headName.textContent = nm;
    headSub.textContent = String(m.email || m.userId || '');
  };
  paintHead();
  const shut = el('button', { class: 'v2me-x', type: 'button', 'aria-label': '닫기', title: '닫기 (Esc)', onclick: quit }, ic(['M6 6l12 12', 'M18 6 6 18'], 'v2me-x-ic'));

  // ── 좌 목록 · 우 내용 ──
  const navEl = el('nav', { class: 'v2me-nav', 'aria-label': '설정 항목' }, el('div', { class: 'v2me-id' }, headAva, el('div', { class: 'v2me-h-txt' }, headName, headSub)));
  const contEl = el('div', { class: 'v2me-cont' }, loading());
  const navBtns = new Map<SecKey, HTMLElement>();
  const panes = new Map<SecKey, HTMLElement>();
  // 처음 펼 때 한 번만 그리는 화면 — 서버를 더 부르는 것만 담긴다(위 ⚠ 참고).
  const lazy = new Map<SecKey, () => void>();
  const show = (k: SecKey): void => {
    panel.classList.add('at-pane');
    if (k === cur && panes.get(k)?.hidden === false) return;   // 이미 보고 있는 칸
    leave(() => open(k));
  };
  const open = (k: SecKey): void => {
    cur = k;
    navBtns.forEach((b, key) => { b.classList.toggle('on', key === k); b.setAttribute('aria-current', String(key === k)); });
    panes.forEach((p, key) => { p.hidden = key !== k; });
    const first = lazy.get(k);
    // 표에서 **먼저 지우고** 부른다 — 그리는 동안 같은 항목을 다시 눌러도 두 번 그리지 않는다.
    if (first) { lazy.delete(k); first(); }
    contEl.scrollTop = 0;
  };
  secs.forEach((s) => {
    const b = el('button', { class: 'v2me-nav-b', type: 'button', onclick: () => show(s.key) },
      ic(s.icon, 'v2me-nav-ic'), el('span', { text: s.label }), ic([ICONS.chevR], 'v2me-nav-go'));
    navBtns.set(s.key, b);
    navEl.append(b);
  });
  navEl.append(el('div', { class: 'v2me-nav-sp' }),
    productOn(state.me, 'learn') ? el('button', { class: 'v2me-nav-b', type: 'button', onclick: () => leave(() => goTo('#/learn')) },
      ic([ICONS.info], 'v2me-nav-ic'), el('span', { text: '사용 가이드' })) : null,
    //  주소로 연다(#/system). 라우터가 탭 대신 창으로 받는다(v2/main.ts onHash) — 이 파일이 설정 화면을 물지 않게.
    el('button', { class: 'v2me-nav-b', type: 'button', onclick: () => leave(() => goTo('#/system')) },
      ic(ALL_ICON, 'v2me-nav-ic'), el('span', { text: '고급 설정' })),
    el('button', { class: 'v2me-nav-b v2me-nav-out', type: 'button', onclick: () => leave(() => {
      void ask({ title: '로그아웃할까요?', yes: '로그아웃' }).then((yes) => { if (yes) { close(); void logout(); } });
    }) },
      ic(['M14.5 8V5.5a1.5 1.5 0 0 0-1.5-1.5H6a1.5 1.5 0 0 0-1.5 1.5v13A1.5 1.5 0 0 0 6 20h7a1.5 1.5 0 0 0 1.5-1.5V16', 'M10 12h10', 'M17.2 9.2 20 12l-2.8 2.8'], 'v2me-nav-ic'),
      el('span', { text: '로그아웃' })));
  //  #5965 — 사용량이 한도를 넘었으면 사이드바의 «사용량» 옆에 빨간 점. 앱이 곧장 워크스페이스로 들어가 계정 홈의 경고를 못 보는 자리를 메운다.
  if (navBtns.has('usage')) void fetchUsage().then((u) => { if (u && (u.status === 'over' || planOver(u.plan))) navBtns.get('usage')?.append(el('span', { class: 'v2me-nav-dot', 'aria-label': '한도 넘음' })); }).catch(() => { /* 칸이 말한다 */ });
  const toList = el('button', { class: 'v2me-bk', type: 'button', onclick: () => leave(() => { panel.classList.remove('at-pane'); panel.focus({ preventScroll: true }); }) },
    ic([ICONS.chevL], 'v2me-x-ic'), el('span', { text: '내 설정' }));
  panel.append(el('div', { class: 'v2me-body' }, navEl, toList, contEl, shut));
  back.append(panel);
  openOverlay(back);
  document.body.append(back);
  openBack = back;
  // 초점을 창 안으로 — 첫 항목(프로필)에 둔다. 키보드만 쓰는 사람이 Tab 한 번에 목록을 훑을 수 있는 자리다.
  //  휴대폰은 창 자체에 둔다(#6920) — 손으로 여는 화면에서 첫 항목만 초록 테두리로 떠 고른 줄처럼 보였다.
  if (window.matchMedia('(max-width: 760px)').matches) panel.focus({ preventScroll: true }); else navBtns.get(cur)?.focus();

  // ── 데이터 한 번 — [프로필]과 [AI 개인화]가 같은 레코드를 나눠 쓴다(GET /api/ui/me/profile). ──
  void (async () => {
    let data: any;
    try { data = await api('/api/ui/me/profile'); }
    catch (e) { contEl.replaceChildren(el('div', { class: 'v2me-pane' }, failed(e, '내 설정을 불러오지 못했습니다.'))); return; }
    // 로그인 수단(#1520)은 있으면 [계정]에 얹고, 없으면(OIDC 미설정 배포) 그 칸만 안 그린다 — 나머지는 그대로 쓴다.
    let logins: any = null;
    try { logins = await api('/api/ui/me/logins'); } catch (_) { /* 부가 정보 — 조용히 넘어간다 */ }
    // 리브가 온보딩에서 알게 된 것(#1843). 실패해도 [AI 개인화]는 종전대로 열린다 — 그 칸만 안 그린다.
    let liv: any = null;
    try { liv = await api('/api/ui/me/liv-profile'); } catch (_) { /* 옛 서버·조회 실패 — 칸을 접는다 */ }

    const saved = (): void => { paintHead(); opts.onSaved?.(); };
    panes.set('profile', profilePane(data, saved, edits));
    panes.set('account', accountPane(data, logins, goTo));
    panes.set('look', lookPane(close));
    panes.set('notify', notifyPane());
    const acct = aiAccountPane(opts.aiTab);  panes.set('aiacct', acct.node); lazy.set('aiacct', acct.init);
    panes.set('ai', aiPane(data, liv, edits, goTo));
    { const box = el('div'); panes.set('secret', pane('비밀값', '', box)); lazy.set('secret', () => mountSessionSecretPane(box)); }
    { const pc = computerPane(pane); panes.set('computer', pc.node); lazy.set('computer', pc.init); }   // #5965 — 목록 · 앱 상태를 묻는 일은 처음 펼 때
    if (secs.includes(USAGE_SEC)) { const us = usagePane(pane); panes.set('usage', us.node); lazy.set('usage', us.init); }
    contEl.replaceChildren(...panes.values());
    saveBar(panel, contEl);
    open(cur);
    showOpen = (k) => { if (panes.has(k)) show(k); };
  })();
}

/** 칸 하나 = [머리(이름 · ? · 오른쪽 단추 자리) · 내용]. 단추가 제 칸의 머리에 놓이고 좁은 화면 규칙이 이 칸의 폭을 보도록 st-surface 를 칸마다 준다. */
function pane(title: string, help: Kid, ...kids: any[]): HTMLElement {
  return el('div', { class: 'v2me-pane st-surface', hidden: true }, pageHead(title, help ? { help } : null), ...kids);
}

// ── ① 프로필 — 얼굴·이름. 팀 화면 어디에서나 나를 가리키는 것. ──
//  이메일(로그인 아이디)은 [계정 · 보안]에 있다(원준 2026-09-28).
function profilePane(data: any, onSaved: () => void, edits: Draft<any>[]): HTMLElement {
  const host = el('div') as HTMLElement, face = el('div', { class: 'v2me-face' }) as HTMLElement;
  let first: HTMLInputElement | null = null;   // «글자» 칸 — 비웠을 때 쓰는 글자(이름의 첫 글자)를 흐리게 보인다
  const d = draft(host, { name: String(data.display_name || ''), nick: String(data.nickname || ''), useNick: data.use_nickname === true,
    ch: String(data.avatar_char || ''), color: String(data.avatar_color || ''), img: String(data.avatar || '') }, {
    save: async (patch, c) => {
      // body_md 는 안 보낸다 — 서버가 보존하므로 [AI 개인화]가 지워지지 않는다. 사진은 바뀌었을 때만 보낸다.
      const res = await api('/api/ui/me/profile', { method: 'POST', body: JSON.stringify({
        display_name: c.name.trim(), nickname: c.nick.trim(), use_nickname: c.useNick,
        avatar_char: c.ch.trim() || null, avatar_color: c.color || null, ...('img' in patch ? { avatar: c.img || null } : {}) }) });
      applyMyProfileSaved(res, data.id);
      // 이름이 바뀌면 부른 쪽이 자기 화면을 다시 그린다 — 레일은 drawRail, 사이드바는 redraw 를 이미 넘긴다.
      //  ⚠ 여기서 rail.js 를 직접 부르면 import 순환이 된다(rail → me-modal → rail). 방향은 한쪽으로만.
      onSaved();
    },
    redraw: () => draw(),
  });
  edits.push(d);
  const file = el('input', { type: 'file', accept: 'image/*', hidden: true }) as HTMLInputElement;
  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    if (!f) return;
    try { d.set({ img: await fileToAvatarDataUrl(f) }); draw(); } catch (e: any) { toast('이미지를 처리하지 못했습니다. ' + ((e && e.message) || ''), true); }
    file.value = '';
  });
  const drawFace = (): void => {
    const c = d.cur, nm = personName({ nickname: c.nick, use_nickname: c.useNick, display_name: c.name, email: data.email, id: data.id });
    if (first) first.placeholder = profileAvatar(null, nm, data.id).textContent || '';
    paint(face, profileAvatar(c.img || null, nm, data.id, 'v2me-face-i', { char: c.ch, color: c.color }), el('div', { class: 'st-bar' }, file,
      button('사진 올리기', () => file.click()), c.img || c.ch || c.color ? button('기본 이미지로', () => { d.set({ img: '', ch: '', color: '' }); draw(); }) : null));
  };
  const draw = (): void => {
    const c = d.cur, lock = { label: '이름 대신 닉네임 표시', disabled: !c.nick.trim() };
    // 「이름 대신 닉네임 표시」(#1813) — 켜면 사람 이름을 보이는 자리 **전부**에서 닉네임이 이름을 대체한다.
    //  닉네임이 비어 있으면 켤 수 없다(켜 둔 채 닉네임을 지우면 이름이 사라진 것처럼 보인다 — 서버도 같은 규칙으로 끈다).
    const sw = toggle(c.useNick, (on) => { d.set({ useNick: on }); drawFace(); }, lock);
    const typeNick = (v: string): void => {
      const has = !!v.trim();
      d.set(has ? { nick: v } : { nick: v, useNick: false });
      lock.disabled = sw.disabled = !has;
      if (!has) sw.setAttribute('aria-checked', 'false');
      drawFace();
    };
    const color = (v: string, name: string): HTMLElement => el('button', { type: 'button', class: v ? null : 'au', text: v ? null : 'A', style: v ? 'background:' + v : null,
      'aria-label': name, 'aria-pressed': String(c.color === v), onclick: () => { d.set({ color: v }); draw(); } });
    first = c.img ? null : input(c.ch, (v) => { d.set({ ch: v }); drawFace(); }, { width: 72, max: 3 });
    paint(host, face,
      group('', null,
        row('이름', null, input(c.name, (v) => { d.set({ name: v }); drawFace(); }, { placeholder: '비우면 이메일 아이디' })),
        row('닉네임', null, input(c.nick, typeNick, { placeholder: '예: 원준' })),
        row('이름 대신 닉네임 표시', null, sw)),
      first ? group('사진이 없을 때', null, row('글자', null, first),
        row('배경색', null, el('span', { class: 'v2me-colors', role: 'group', 'aria-label': '배경색' }, color('', '자동'), ...AVA_COLORS.map(([v, name]) => color(v, name))))) : null);
    drawFace();
  };
  draw();
  return pane('프로필', null, host);
}

// ── ② AI 개인화 — 내 AI 가 매 세션 시작에 읽는 개인 레이어(org_member.body_md). ──
//  선택지·복원은 me-profile.ts 소유를 그대로 쓴다(PROF_* · parseMyProfile) — 규약이 두 벌이 되면 한쪽 저장이 다른 쪽을 지운다.
interface MyAi { role: string; address: string; dev: string; tone: string; lang: string; memo: string }
/** 선택·입력 → canonical markdown(AI 가 읽기 좋고 parseMyProfile 로 복원 가능). 빈 항목은 생략. */
function profileBody(c: MyAi): string {
  const lines: string[] = [];
  if (c.role.trim()) lines.push('- 역할: ' + c.role.trim());
  const d = PROF_DEV.find((x) => x.v === c.dev);
  if (d) lines.push('- 개발 이해도: ' + d.label + ' — ' + d.hint);
  if (c.address.trim()) lines.push('- 호칭: ' + c.address.trim());
  if (c.tone) lines.push('- 말투: ' + c.tone);
  if (c.lang.trim()) lines.push('- 사용 언어: ' + c.lang.trim() + ' — 되도록 이 언어로 답하고, 다른 언어는 쓰지 마세요');
  let body = lines.length ? ('## 내 프로필\n' + lines.join('\n') + '\n') : '';
  if (c.memo.trim()) body += (body ? '\n' : '') + '## 추가 메모\n' + c.memo.trim() + '\n';
  return body;
}

// 리브에게 알려 준 것(#1843) — 리브가 대화로 알게 된 것을 이 창이 되읽는다. **고칠 수 없는 것이 설계다**(원준 2026-08-21: "사람이
//  굳이 직접 저장을 누르지 않고 자연스럽게 그냥 반영되게"). 리브가 알아낸 것은 주입 시점에 개인 층으로 합쳐진다(publish.ts renderLivOnboarding).
//  여기서 메모로 옮겨 담게 하면 안 누른 사람에겐 안 가고, 누른 순간 사본이 생겨 그 사본만 낡는다.
function livGroup(liv: any, goTo: (hash: string) => void): HTMLElement | null {
  const work = (liv && liv.work) || {}, rows: Array<[string, string]> = [];
  if (String(work.asis || '').trim()) rows.push(['지금 하는 일', String(work.asis).trim()]);
  if (String(work.tobe || '').trim()) rows.push(['원하는 방식', String(work.tobe).trim()]);
  (liv && Array.isArray(liv.answers) ? liv.answers : []).forEach((a: any) => {
    // 고른 값은 id 로 저장된다(선택지 라벨은 답한 순간 사라진다) — 있는 그대로 보여준다. 직접 적은 것은 뒤에 잇는다.
    const picked = [...(Array.isArray(a.choices) ? a.choices : []), ...(a.other ? [String(a.other)] : [])].map((c: any) => String(c).trim()).filter(Boolean);
    if (picked.length) rows.push([String(a.question || a.key || '').trim(), picked.join(' · ')]);
  });
  const talk = LIV_ENTRY_VISIBLE ? button('리브와 이야기하기', () => goTo('#/liv')) : null;   // #4970 — 숨긴 동안엔 이 칸에 문이 없다(lib/liv-entry.ts)
  return group('리브에게 알려 준 내용', { help: '리브와 나눈 대화에서 정리한 내용입니다. 리브에게 말하면 바뀝니다.', right: rows.length ? talk : null },
    rows.map(([k, v]) => (v.length > 40 ? row(k, { wide: true }, value(v)) : row(k, null, value(v)))),
    !rows.length && talk ? row('아직 없음', null, talk) : null);
}

function aiPane(data: any, liv: any, edits: Draft<any>[], goTo: (hash: string) => void): HTMLElement {
  const host = el('div') as HTMLElement, own = (v: string): boolean => !!v && !PROF_LANG.includes(v);
  const d = draft<MyAi>(host, parseMyProfile(data.body_md || ''), {
    // 이름·아바타는 안 보낸다 — 서버가 보존하므로 [프로필]이 지워지지 않는다. 토큰 꼴의 값은 서버가 거절하고 그 까닭을 돌려준다.
    save: (_patch, c) => api('/api/ui/me/profile', { method: 'POST', body: JSON.stringify({ body_md: profileBody(c) }) }),
    redraw: () => { typing = own(d.cur.lang); draw(); },
  });
  edits.push(d);
  let typing = own(d.cur.lang);   // 언어를 직접 적는 중
  const pickLang = (v: string): void => {
    typing = v === '~';
    d.set({ lang: typing ? '' : v }); draw();
    if (typing) host.querySelector<HTMLElement>('[aria-label="언어 직접 입력"]')?.focus();
  };
  const draw = (): void => {
    const c = d.cur;
    paint(host,
      livGroup(liv, goTo),
      group('나', null,
        row('역할', null, input(c.role, (v) => d.set({ role: v }), { placeholder: '예: 디자이너' })),
        row('호칭', null, input(c.address, (v) => d.set({ address: v }), { placeholder: '예: 원준님' })),
        row('개발 이해도', { help: PROF_DEV.map((x) => el('p', {}, el('b', { text: x.label }), ' ' + x.hint.replace(/^.*AI는 /, ''))) },
          segment([['', 'AI가 판단'], ...PROF_DEV.map((x) => [x.v, x.label] as const)], c.dev, (v) => d.set({ dev: v })))),
      group('답하는 방식', null,
        row('말투', null, select([['', 'AI가 판단'], ...PROF_TONE.map((v) => [v, v] as const)], c.tone, (v) => d.set({ tone: v }))),
        row('언어', null, select([['', '워크스페이스 기본'], ...PROF_LANG.map((v) => [v, v] as const), ['~', '직접 입력']], typing ? '~' : c.lang, pickLang, { label: '언어' }),
          typing ? input(c.lang, (v) => d.set({ lang: v }), { width: 150, placeholder: '예: Français', label: '언어 직접 입력' }) : null),
        row('AI가 알아 둘 내용', { wide: true, help: '비밀번호나 API 키는 저장할 수 없습니다.' },
          area(c.memo, (v) => d.set({ memo: v }), { rows: 4, placeholder: '예: 금액은 원 단위로 표시\n화요일 오전은 회의라 답이 늦음' }))));
  };
  draw();
  return pane('AI 개인화', '내 AI 세션에만 적용되고 팀원에게는 공유되지 않습니다. 저장한 뒤 새로 여는 세션부터 적용됩니다.', host);
}

// ── ③ AI 계정 — 내 계정과 워크스페이스 계정. 본체는 ai-account-pane.ts(#6657). ──
function aiAccountPane(first?: AiAccountTab): { node: HTMLElement; init: () => void } {
  const host = el('div');
  const more = el('div');   // 자주 쓰지 않는 것 — 로그인 정보 직접 넣기 · 중앙 컴퓨터 로그인 빌려 쓰기 · Claude 에 연결한 앱(#6702 — 종전 [고급 설정])
  const node = pane('AI 계정', null, host, more);
  let tab = first;
  showAiTab = (t) => { tab = t; };
  return { node, init: () => {
    const p = mountAiAccountPane(host, { tab }); showAiTab = p.show;
    more.replaceChildren(aiAccountAdvanced((h) => headlessLoginPanel(h, () => { /* 이 칸은 상태를 보이지 않는다 */ }).pasteToken()));
  } };
}

// ── 외부 서비스 — 이 창에서 **뺐다**(2026-09-03, 원준). ──────────────────────────────
//  #1898 이 관리탭 [외부 서비스 관리] 본체를 여기 들인 이유는 «설정 보러 왔는데 관리탭 두 단계 안쪽으로
//   튕겨 나간다» 였다. 그 이유가 사라졌다: 목적지가 사이드바 발치 [외부 앱 연결](#/connect) 한 번이고,
//   #2243·#2247 로 앱 상세가 «연결 두 가지(직접 사용 · 자료 가져오기) + 가져올 자료 정하기 + 보는 사람»
//   으로 커져서 이 탭이 그리던 renderServices 는 그중 절반 이하다. 입구가 둘이면 어느 쪽이 정본인지 아무도 모른다(#1419).
//  ⚠ 부품은 그대로 산다 — renderServices 의 주인은 me-logins.ts 이고 클래식 셸 [외부 서비스 관리]가
//   그 유일한 자리다(클래식엔 사이드바가 없다). git 인증은 [외부 앱 연결 ▸ 코드 저장소](#/connect/_git)에 있다(#2556).

// ── ④ 화면 — 이 브라우저에서 내가 보는 모습. 서버에 저장되지 않는다(기기별 취향). ──
let cuts = 0;   // 그림 안의 자르기 이름이 한 문서에서 겹치지 않게
/** 테마 그림. 두 색이 다르면(시스템) 왼쪽 절반과 오른쪽 절반으로 나눠 그린다. */
function themePic(left: boolean, right: boolean): SVGElement {
  const half = (dark: boolean, cut?: string): SVGElement => {
    const [face, side, line, key] = dark ? ['#1a2336', '#111726', '#33425c', '#6e9af8'] : ['#ffffff', '#f1f3f6', '#d5dae2', '#2d6bf0'];
    const box = (x: number, y: number, width: number, height: number, fill: string, rx = 0): SVGElement => sv('rect', { x, y, width, height, fill, rx });
    return sv('g', { 'clip-path': cut ? `url(#${cut})` : null }, box(0, 0, 160, 96, face), box(0, 0, 44, 96, side),
      box(10, 14, 24, 5, line, 2.5), box(10, 27, 20, 5, line, 2.5), box(10, 40, 26, 5, line, 2.5), box(58, 16, 52, 6, line, 3), box(58, 32, 86, 34, side, 6), box(58, 74, 30, 9, key, 4.5));
  };
  const clip = (d: string): [string, SVGElement] => { const id = 'v2me-cut-' + ++cuts; return [id, sv('clipPath', { id }, sv('path', { d }))]; };
  const root = (...kids: SVGElement[]): SVGElement => sv('svg', { viewBox: '0 0 160 96', 'aria-hidden': 'true' }, ...kids);
  if (left === right) return root(half(left));
  const [a, l] = clip('M0 0h80v96H0z'), [b, r] = clip('M80 0h80v96H80z');
  return root(sv('defs', {}, l, r), half(left, a), half(right, b));
}
function lookPane(close: () => void): HTMLElement {
  const LAB: Record<ThemePref, string> = { system: '시스템', light: '라이트', dark: '다크' };
  const PIC: Record<ThemePref, [boolean, boolean]> = { system: [false, true], light: [false, false], dark: [true, true] };
  const pics = THEME_ORDER.map((k) => el('button', { type: 'button', 'data-theme-pick': k, onclick: () => { setThemePref(k); mark(); void pushThemeIfOn(); } }, themePic(...PIC[k]), LAB[k]) as HTMLElement);
  const mark = (): void => pics.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.themePick === themePref())));
  mark();

  // 테마를 바꾼 직후 — 켜져 있으면 열린 세션 탭에 밀고 결과를 그대로 알린다(조용한 실패 금지).
  const pushThemeIfOn = async (): Promise<void> => {
    if (!applyToOpenTabs()) return;
    try {
      const { v2OpenSessionIds } = await import('./main.js');
      const ids = v2OpenSessionIds();
      if (!ids.length) return;
      const r = await pushThemeToOpenTabs(ids);
      toast([r.applied ? `AI 세션 ${r.applied}개의 테마를 바꿨습니다.` : '테마를 바꾼 AI 세션이 없습니다.', ...r.notes.map((n: string) => n.replace(/\.?$/, '.'))].join(' '));
    } catch (e: any) { toast('열린 세션의 테마를 바꾸지 못했습니다. ' + ((e && e.message) || ''), true); }
  };

  //  #1898 — 셸을 바꾸면 페이지가 통째로 다시 뜨고 이 창은 사라진다. 도장을 찍어 **클래식 쪽 부팅이
  //   같은 성격의 창('내 정보')을 다시 열게** 한다: 되돌아오는 버튼이 그 자리에 그대로 있어야 한다.
  //   안 그러면 화면 골격까지 바뀐 채 남겨져, 되돌릴 길을 설정에서 찾아 들어가야 한다.
  const toClassic = async (mode: 'classic' | null): Promise<boolean> => {
    if (!await ask({ title: '클래식 화면으로 바꿀까요?', body: '개편 전의 상단 탭 화면이 나옵니다.', yes: '바꾸기' })) return false;
    close();
    markShellSwitch();
    setUiModeOverride(mode);
    location.replace(location.pathname + '#/dashboard');
    location.reload();
    return true;
  };

  return pane('화면', '이 브라우저에만 저장됩니다. 다른 기기와 팀원에게는 적용되지 않습니다.',
    //  AI 세션 두 줄은 테마 **아래**에 붙는다(원준 2026-09-28) — 테마를 고른 다음 그 테마를 어디까지 적용할지 고르는 순서.
    group('테마', null, el('div', { class: 'v2me-thm', role: 'group', 'aria-label': '테마' }, ...pics),
      // 터미널 **안에서 도는 하네스**까지 맞출지(#1683 후속). 기본 켜짐. 화면(사이드바·터미널 칠)은 이 스위치와 무관하게 늘 위 테마를 따른다.
      row('새로 여는 AI 세션에도 적용', null, toggle(harnessThemeSync(), (on) => { setHarnessThemeSync(on); })),
      // 지금 열려 있는 탭까지 그 자리에서 바꿀지(#1683 후속2). 기본 꺼짐 — 세션 입력창에 하네스의 테마 명령을
      //  넣는 일이라(사람이 쓰던 초안 뒤에 붙을 수 있다) 사람이 켜 둔 경우에만 한다.
      row('열려 있는 AI 세션에도 적용', null, toggle(applyToOpenTabs(), (on) => { setApplyToOpenTabs(on); }))),
    group('화면 구성', null,
      row('새 화면 사용', null, toggle(true, () => toClassic('classic'))),
      //  팀 기본이 클래식인 곳에서만 보인다(원준 2026-12-24). 값의 해석은 lib/state.ts uiMode() 한 곳이다.
      (state.me as { ui_mode?: string } | null)?.ui_mode === 'classic' ? row('팀 기본 화면 따르기', null, button('적용', () => toClassic(null))) : null));
}

// ── ⑤ 계정 · 보안 — 어떻게 들어오는가. 프로필(누구로 보이는가)과 축이 달라 따로 둔다. ──
function accountPane(data: any, logins: any, goTo: (hash: string) => void): HTMLElement {
  const kids: Array<HTMLElement | null> = [group('', null,
    //  이메일(로그인 아이디)은 [프로필]에서 옮겨 왔다(원준 2026-09-28) — '어떻게 들어오나'의 일부다.
    data.email ? row('이메일', { help: '워크스페이스 관리자가 바꿀 수 있습니다.' }, value(data.email)) : null,
    data.email ? row('비밀번호', null, button('변경', () => changePasswordModal())) : null,
    logins && logins.oidcAvailable ? row('회사 계정 로그인', { help: '연결하면 다음 로그인부터 회사 계정으로 로그인할 수 있습니다. 회사 계정 이메일이 라이블리 이메일과 달라도 연결할 수 있습니다.' }, companyLoginRow(logins)) : null)];
  //  암호 관리(#5918) — 사이트 로그인 값과 설정은 [암호 관리] 앱 한 곳에 있다. 이 창은 그리로 잇기만 한다(사본을 두지 않는다).
  //   암호 관리가 켜진 워크스페이스에서만 선다(featureOn('vault') — 기본 켜짐).
  if (featureOn('vault') && productOn(state.me, 'passwords')) kids.push(group('', null, item({ name: '암호 관리', open: () => goTo('#/passwords') })));

  // ── 회원 탈퇴(#1876) — **이 창 안에서 끝난다.**
  //  종전엔 app.lvly.io 로 새 탭을 띄웠는데, 로그인해서 쓰고 있는 사람이 탈퇴하려면 밖에서 다시
  //  로그인해야 하는 화면이 됐다 — 기능이 없는 것과 같다. 실행만 서버가 위임한다.
  //
  //  ⚠ 종전엔 `hub_url`(매니지드 표식)이 없으면 이 줄을 **아예 그리지 않았다.** 그건 틀렸다 —
  //   셀프호스트에도 탈퇴는 있어야 하고(거기선 '이 워크스페이스에서 내려오는 것'을 뜻한다),
  //   실측에서 "계정·보안에 탈퇴가 없는데?"로 그대로 드러났다. 무엇을 뜻하는지는 서버가 판정해
  //   미리보기(plan.mode)로 알려 주므로, 화면은 **항상 문을 연다**. 자기가 어떤 배포인지 화면이
  //   먼저 알아맞히려 들면 그 판단이 서버와 갈리는 순간 사람이 빈손이 된다.
  kids.push(group('', null, row('회원 탈퇴', null, button('탈퇴하기', () => accountDeleteModal(), 'danger'))));
  return pane('계정 · 보안', null, ...kids);
}

// ── ⑥ 알림(#1842 · #6197) — 어떤 순간에 데스크톱 앱이 OS 배너를, 휴대폰 앱이 푸시를 띄울지(같은 설정 한 벌 — src/push 가 이 값을 읽는다). ──
//  ⚠ **기기가 아니라 사람 단위**다(서버 저장). 기기별로 두면 사무실 맥에서 끈 것이 노트북에선 그대로 떠
//   "껐는데 뜬다"가 된다. 그래서 끄고 켜는 자리도 여기 하나뿐이고, 앱은 이 값을 읽기만 한다.
//  ⚠ 스위치는 **누르는 순간 저장한다**(저장 버튼 없음). 스위치를 내린 것 자체가 결정이라, 한 번 더 누르게
//   하면 "껐는데 안 꺼졌다"가 난다. 서버가 못 받았으면 스위치를 되돌린다(부품 toggle).
const NOTIFY_ROWS: Array<{ key: string; label: string }> = [
  { key: 'session_waiting', label: 'AI가 승인이나 선택을 요청할 때' },
  { key: 'session_done', label: 'AI가 응답을 마쳤을 때' },
  { key: 'person', label: '나를 언급하거나 댓글을 달 때' },
];
function notifyPane(): HTMLElement {
  const list = el('div', {}, loading()), appList = el('div');
  //  #4769 앱 알림 — 워크스페이스 앱(팀 채널 …)이 보내는 알림을 **앱마다** 끄고 켠다(원준 2026-10-17 «사람마다 자기의 앱 종류마다 알림이 올지 말지를
  //   … 내 프로필 아이콘 눌렀을 때의 환경설정 안에서»). 끈 앱의 알림은 서버가 저장하지 않는다(배너 · 확인할 것 · 이력 전부 — src/apps/notify.ts).
  //   채널마다 · 언급만 같은 세부는 그 앱 안의 설정이 맡는다(슬랙의 환경설정 ↔ 채널 알림 설정과 같은 두 층).
  //  #6197 휴대폰 앱 안에서 연 화면이면 «데스크톱 앱을 받으라» 대신 이 휴대폰의 알림 허용 자리를 알려 준다.
  //   능력 감지는 다리의 유무로만 한다(window.livelyDesktop 과 같은 규율 #1829) — 휴대폰 앱의 셸이 window.livelyApp 을 단다(mobile/src/shell).
  const inPhoneApp = !!(window as unknown as { livelyApp?: unknown }).livelyApp;
  const device = inPhoneApp
    ? row('이 휴대폰', { sub: '알림이 오지 않으면 휴대폰 설정에서 Lively 앱의 알림을 허용해 주세요.' })
    //  다운로드 주소는 사용 가이드 · 처음 설정과 같은 곳(GitHub 최신 릴리스 페이지).
    : row('데스크톱 앱', { help: '알림은 데스크톱 앱과 휴대폰 앱에서 울립니다. 웹 브라우저에서는 울리지 않습니다.' },
      el('a', { class: 'btn btn-ghost btn-sm', href: 'https://github.com/livewithlively/lively/releases/latest', target: '_blank', rel: 'noopener', text: '다운로드' }));
  const save = (patch: unknown): Promise<unknown> => api('/api/ui/me/notify-prefs', { method: 'POST', body: JSON.stringify(patch) });

  const paintPrefs = (prefs: Record<string, boolean>): void => paint(list, group('알림 받을 때', null,
    NOTIFY_ROWS.map((r) => row(r.label, null, toggle(prefs[r.key] !== false, (on) => save({ [r.key]: on }))))));
  const paintApps = (apps: SessionApp[], mutes: Record<string, unknown>): void => paint(appList, group('앱', { help: '끄면 그 앱의 알림이 남지 않습니다. 채널마다 받을지, 나를 언급할 때만 받을지는 그 앱 안에서 정합니다.' },
    //  꺼진 앱만 적혀 있다 — 없으면 켜짐
    apps.filter((a) => a.notifications).map((a) => row(a.title, null, toggle(mutes[a.id] !== false, (on) => api('/api/ui/me/notify-prefs', { method: 'POST', body: JSON.stringify({ apps: { [a.id]: on } }) }))))));

  const load = (): void => {
    void api('/api/ui/me/notify-prefs').then((r: any) => {
      const prefs = (r && r.prefs) || {};
      paintPrefs(prefs);
      return listSessionApps().then((apps) => paintApps(apps, (prefs.apps && typeof prefs.apps === 'object' ? prefs.apps : {}) as Record<string, unknown>))
        .catch((e: unknown) => paint(appList, failed(e, '앱 목록을 불러오지 못했습니다.', load)));
    }).catch((e: unknown) => paint(list, failed(e, '알림 설정을 불러오지 못했습니다.', load)));
  };
  load();
  return pane('알림', '내 계정에 저장되어 모든 컴퓨터와 휴대폰에 똑같이 적용됩니다.', list, appList, group('', null, device));
}

// ── 회원 탈퇴 창(#1876) — 이 창 안에서 끝난다 ──────────────────────────────────────
//  화면이 "무엇이 지워지고 무엇이 남는지" 를 **서버 판정 그대로** 먼저 말한다(실행과 같은 함수를 쓴다).
//  확인은 이메일 타이핑 — 되돌릴 수 없는 일의 방어는 버튼 한 번이 아니다.
function accountDeleteModal(): void {
  const host = el('div', {}, loading()) as HTMLElement, foot = el('div', { class: 'st-bar', style: 'margin:0' }) as HTMLElement;
  const w = dialog({ title: '회원 탈퇴', body: host, foot: (shut) => { foot.append(button('닫기', shut)); return foot; } });
  // 막는 까닭은 두 배포가 다르다 — 둘 다 '주인 없는 것을 남기지 않는다'가 근거다.
  const blocked = (why: string, names: string[], next: string): void => paint(host, notice('warn', el('b', { text: why }), ' ', next), names.length ? group('내가 소유한 워크스페이스', null, names.map((n) => row(n, null))) : null);

  void (async () => {
    let plan: any;
    try { plan = await api('/api/ui/me/account-delete-plan'); }
    catch (e: any) { paint(host, failed(e, '탈퇴 정보를 불러오지 못했습니다.')); return; }

    let rows: HTMLElement[];
    if (plan.mode === 'selfhost') {
      // 셀프호스트 — '계정'이라는 상위 단위가 없다. 탈퇴 = 이 워크스페이스에서 내려오는 것.
      //  ⚠ 여기서 지워진다고 말하지 않는다. 실제로 지워지는 건 **들어올 수 있는 자격**이고,
      //   올린 자료·지식은 그대로 남는다. 화면이 과장하면 그것도 거짓말이다.
      if (plan.last_admin) { blocked('이 워크스페이스의 마지막 관리자라 지금은 탈퇴할 수 없습니다.', [], '먼저 다른 구성원에게 관리자 권한을 넘기세요. 관리자가 없으면 구성원 추가와 설정 변경을 할 수 없습니다.'); return; }
      rows = [
        row('탈퇴할 워크스페이스', { sub: '열려 있는 화면과 CLI 로그인이 바로 끊깁니다.' }, value(plan.workspace || '이 워크스페이스')),
        row('남음', { sub: '삭제하려면 관리자에게 요청해 주세요.' }, value('올린 자료와 지식, 만든 프로젝트')),
        row('다시 로그인', null, value('관리자가 계정을 복구해야 합니다')),
      ];
    } else {
      const blocking: string[] = plan.blocking_teams || [], solo: string[] = plan.solo_workspaces || [], left: string[] = plan.memberships || [];
      // 팀의 주인이면 막는다 — 주인 없는 팀을 남기지 않기 위해서다.
      if (blocking.length) { blocked('워크스페이스 소유자는 탈퇴할 수 없습니다.', blocking, '먼저 다른 구성원에게 소유자를 넘기거나 워크스페이스를 삭제하세요.'); return; }
      rows = [
        row('함께 삭제', { sub: solo.length ? '안에 있는 자료와 AI 세션 기록도 모두 삭제됩니다. 파일은 복구에 대비해 30일 동안 보관한 뒤 삭제하며, 더 빨리 삭제해야 하면 운영팀에 요청해 주세요.' : null }, value(solo.length ? solo.join(', ') : '없음', solo.length ? 'bad' : '')),
        ...(left.length ? [row('탈퇴만 함', { sub: '올린 자료와 지식은 그대로 남습니다.' }, value(left.join(', ')))] : []),
        row('다시 가입', { sub: '이전 워크스페이스와 데이터는 복구되지 않습니다.' }, value('같은 이메일로 가능')),
      ];
    }
    const email = String(plan.email || ''), typed = (): string => mail.value.trim().toLowerCase();
    const mail = input('', () => sync(), { placeholder: email, enter: () => go.click() });
    const err = el('div', { class: 'st-tx bad', role: 'alert' }) as HTMLElement;
    const go = el('button', { type: 'button', class: 'btn btn-sm btn-primary st-danger', text: '탈퇴하기', disabled: true, onclick: async () => {
      if (go.disabled) return;
      go.disabled = true; err.textContent = '';
      try { await api('/api/ui/me/account-delete', { method: 'POST', body: JSON.stringify({ confirm: mail.value }) }); }
      catch (e: any) { sync(); sayInto(err, (e && e.message) || '탈퇴하지 못했습니다.'); return; }
      // 계정이 사라졌으므로 이 화면에 더 머물 이유가 없다 — 곧바로 내보낸다.
      paint(host, notice('', '탈퇴했습니다. 로그아웃합니다.')); foot.remove();
      setTimeout(() => logout(undefined, { accountGone: true }), 1200);
    } }) as HTMLButtonElement;
    const sync = (): void => { go.disabled = !typed() || (!!email && typed() !== email.toLowerCase()); };
    paint(host, notice('warn', '탈퇴하면 되돌릴 수 없습니다.'), el('div', {}, group('', null, rows, row('이메일 확인', null, mail))), err);
    foot.replaceChildren(button('취소', w.close), go);
  })();
}
