// v2/me-modal.ts — 좌하단 [나] 행이 여는 **내 프로필 · 환경설정** 창(#1843, 원준 2026-08-21).
//
//  왜 모달인가: 개인 설정은 '보는 것'이 아니라 **잠깐 들렀다 나오는 것**이다. 지금 보던 화면(세션·프로젝트)을
//   탭으로 밀어내고 관리탭까지 다녀오게 하면, 프사 한 장 바꾸려고 작업 맥락을 잃는다. 슬랙·노션·리니어가 전부
//   프로필/환경설정을 오버레이로 두는 이유가 이것이고, 우리 발치의 [나] 행도 같은 문법을 따른다.
//
//  구조(슬랙 환경설정 문법): [좌 목록 | 우 내용] 2단. 왼쪽은 **주제**(프로필 · 계정 · 보안 · 화면 · 알림 |
//   AI 계정 · AI 개인화 · AI 주입 문구 | 고급 설정)이고, 오른쪽만 갈아 끼운다. 발치에는 로그아웃 — 슬랙과
//   같은 자리다(계정을 떠나는 일은 목록 맨 아래). 순서의 근거는 SECS 위 주석.
//
//  ── #1898 — 내보내던 링크를 창 안으로 ────────────────────────────────────────────────
//  [AI 계정]은 종전에 이 창이 관리탭으로 **내보내던 링크**였다([계정 · 보안 ▸ 더 자세한 설정]). 개인
//   설정을 보러 들어와서 다른 앱으로 튕겨 나가면 그건 창을 닫는 것과 같다 — 그래서 이 창으로 들였다.
//   **새로 만들지 않는다**: 관리탭이 쓰던 바로 그 부품(myAiAccountsCard)을 그대로 부른다. 부품 소유는
//   저쪽에 두고 여기선 자리만 내준다 — 두 벌이 되면 한쪽만 고쳐진다.
//   관리탭 쪽 입구는 새 셸에서 감춘다(admin-shell sectionHidden) — 클래식엔 이 창이 없어 그쪽엔 남긴다.
//  [외부 서비스]도 같은 이유로 함께 들였다가 **2026-09-03 에 뺐다** — 아래 그 자리의 주석에 이유가 있다.
//
//  ── #2199 — 설정 화면의 문이 이 창으로 ────────────────────────────────────────────
//  런치패드의 [설정] 앱을 뺐다(apps.ts hidden). 조직 · AI 능력 · 데이터 연결 · 운영 화면으로 가는 문은 이제 이 창의
//   맨 끝 [고급 설정] 하나다 — 목차는 설정 화면의 정보구조(admin-shell adminDirectory)를 그대로 읽고, 고르면 창이
//   닫히며 그 화면이 가운데 액자로 뜬다. [계정 · 보안]에 있던 [내 스킬 · 훅] 링크도 그 목차로 옮겼다(문은 하나).
//
//  ── #6657 — 이 창의 디자인 규칙 ────────────────────────────────────────────────
//  이름 · 상태 · 단추만 둔다. 설명 문장을 붙이지 않는다(원준 2026-12-21 «저 모달로 뜨는 설정 수정할 때 이 방식을 꼭 써라»).
//   규칙 전문 = 지식 `settings-modal-design-rule-6657` · 본보기 = ai-account-pane.ts([AI 계정]). 이 창을 고치기 전에 읽는다.
//
//  ⚠ 저장 규약: 서버(POST /api/ui/me/profile)는 **미전송 필드를 보존**하는 patch 다. 그래서 [프로필]은
//   body_md 를 안 보내고 [AI 개인화]는 이름·아바타를 안 보낸다 — 한 창에 둘이 같이 있어도 서로를 지우지 않는다.
//  ⚠ 칸에 적던 것이 탭을 옮기면 사라지면 안 된다 → 화면을 **한 번 만들어 두고 보이기만 토글**한다(다시 짓지 않는다).
//  ⚠ 단 서버를 더 부르는 화면([AI 계정]·[AI 주입 문구]·[고급 설정])은 **처음 펼 때** 그린다 — 열 때마다
//   ai-accounts·sessions 까지 부르면 안 볼 수도 있는 화면 때문에 창이 늦게 뜨고, 그러면 '잠깐 들르는 창'이
//   아니게 된다.
import { LIV_ENTRY_VISIBLE } from '../lib/liv-entry.js';   // #4970 리브 진입점 숨김
import { api, closeOverlay, el, errorNote, featureOn, logout, markShellSwitch, openOverlay, personName, profileAvatar, setUiModeOverride, state, sv, toast, uiText } from '../core.js';
import { ICONS } from '../lib/icon-paths.js';   // #4233 선 아이콘 한 벌
import { field, skeleton } from '../ui-primitives.js';
import { listSessionApps, type SessionApp } from './app-session.js';   // #4769 [알림] 의 앱 줄 — 알림을 보내는 앱마다 on/off
import {
  PROF_DEV, PROF_LANG, PROF_TONE, applyMyProfileSaved, avatarEditor, changePasswordModal, companyLoginRow, parseMyProfile, profChips,
} from '../me-profile.js';
import { THEME_ORDER, applyToOpenTabs, harnessThemeSync, pushThemeToOpenTabs, setApplyToOpenTabs, setHarnessThemeSync, setThemePref, themePref, type ThemePref } from '../theme.js';
//  #1898 — 관리탭 화면의 본체를 그대로 부른다(소유는 그쪽 — 여기서 다시 만들지 않는다).
import { headlessLoginPanel } from '../me-ai.js';
import { aiAccountAdvanced, mountAiAccountPane, type AiAccountTab } from './ai-account-pane.js';   // #6657 [AI 계정]
import { autoPane } from './me-auto.js';   // #1898 [자동으로 하는 일] — 세션 주입 화면과 같은 행을 본다(사본 없음)
//  #2199 — [고급 설정]은 설정 화면의 정보구조(그룹 · 섹션 · 권한 숨김)를 **그쪽 표 그대로** 읽는다(사본 없음).
import { adminDirectory, type AdminDirGroup } from '../admin-shell.js';
import { loadAdmin } from '../admin-rerender.js';
import { computerPane } from './me-computer.js';   // #5965 «내 컴퓨터» — 내 컴퓨터 목록(웹 · 앱) + 이 PC 설정(앱)
import { planOver } from '../lib/my-computers.js';
import { fetchUsage, usagePane } from './me-usage.js';   // #5965 «사용량» — app.lvly.io/usage 를 설정 창으로

export interface MeModalOpts {
  /** 저장으로 이름·프사가 바뀌었다 — 사이드바(와 부른 쪽)가 다시 그리도록. */
  onSaved?: () => void;
  /** 처음 펼 화면. 기본 '프로필'. */
  tab?: SecKey;
  /** [AI 계정] 을 어느 쪽으로 펼지(#6657). 기본 «AI 세션». */
  aiTab?: AiAccountTab;
}

type SecKey = 'profile' | 'account' | 'usage' | 'look' | 'notify' | 'aiacct' | 'ai' | 'auto' | 'computer' | 'advanced';
interface Sec { key: SecKey; label: string; icon: string[] }

// 좌 목록 — 순서가 곧 위계다. **나**에 관한 것을 먼저 다 보고, 그다음 **내 AI**, 마지막이 그 너머로 가는 문이다
//  (원준 2026-09-03 — 이 순서·이 이름으로 정했다).
//  ① 나 — 나를 가리키는 것(프로필) → 내가 들어오는 법(계정 · 보안) → 내가 보는 것(화면) → 나를 부르는 법(알림)
//  ② 내 AI — 무엇으로 도나(AI 계정) → 나를 어떻게 대하나(AI 개인화) → 매 대화에 늘 실리는 것(AI 주입 문구)
//  ③ 고급 설정 — 그 너머(조직 · AI 능력 · 데이터 · 운영)로 가는 문
//  ⚠ AI 묶음 안의 순서는 **닿는 순서**다: 계정이 안 이어져 있으면 개인화도 주입 문구도 실릴 데가 없다.
//   그래서 [AI 계정]이 먼저고, 그다음이 '어떻게 일하나'(개인화) · '무엇을 늘 읽나'(주입 문구)다.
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
  // 시계 — 이 화면은 '언제 무슨 일이 자동으로 일어나나'를 다룬다(#1898). 개인화(위)가 '무엇을'이면 이건 '언제'.
  { key: 'auto', label: 'AI 주입 문구', icon: ['M12 4.6a7.4 7.4 0 1 0 0 14.8 7.4 7.4 0 0 0 0-14.8', 'M12 8.2V12l2.6 1.6'] },
  // 슬라이더 — 여기서 고치는 게 아니라 **더 깊은 자리로 가는 문**(#2199). 톱니는 [나] 행이 이미 쓰는 표식이라 겹치지 않게.
  //  맨 끝인 이유: 위 일곱은 '나'의 것이고 이건 그 너머(조직 · AI 능력 · 데이터 · 운영)다 — 슬랙 환경설정의 [고급] 자리.
  { key: 'advanced', label: '고급 설정', icon: ['M20.5 5h-6', 'M10.5 5h-7', 'M20.5 12h-8', 'M8.5 12h-5', 'M20.5 19h-4', 'M12.5 19h-9', 'M14.5 3v4', 'M8.5 10v4', 'M16.5 17v4'] },
];

//  ④ 내 컴퓨터(#5965) — 이 계정으로 연결한 컴퓨터 목록(웹에서도 — 원준 2026-12-09 «가능해도 되지 않을까») + 앱 안에서는 이 PC 설정.
//   '나' 도 '내 AI' 도 아닌 **기기**의 것이라 그 둘 뒤, 고급 설정(그 너머로 가는 문) 앞에 둔다. 종전 이름은 «이 컴퓨터»(앱에서만).
const COMPUTER_SEC: Sec = { key: 'computer', label: '내 컴퓨터', icon: ['M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16'] };
//  ⑤ 사용량(#5965) — 계정 한도. 계정 · 보안 바로 아래(내 계정에 걸린 것). 매니지드에서만(셀프호스트는 계정 서버가 없다).
const USAGE_SEC: Sec = { key: 'usage', label: '사용량', icon: ['M3.5 3.5v17h17', 'M7.5 15l4-4 3 3 5-6'] };
const managed = (): boolean => !!(state.me as { workspace?: { hub_url?: string | null } } | null)?.workspace?.hub_url;
/** 지금 그릴 목록 — 내 컴퓨터는 늘, 사용량은 매니지드에서만. */
function secList(): Sec[] {
  const out: Sec[] = [];
  for (const s of SECS) {
    if (s.key === 'advanced') out.push(COMPUTER_SEC);
    out.push(s);
    if (s.key === 'account' && managed()) out.push(USAGE_SEC);
  }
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

/** 내 프로필 · 환경설정 창을 연다. 이미 열려 있으면 그 창을 그대로 둔다. */
export function openMeModal(opts: MeModalOpts = {}): void {
  if (openBack) { if (opts.tab && showOpen) { showOpen(opts.tab); if (opts.aiTab) showAiTab?.(opts.aiTab); } return; }
  const secs = secList();
  //  없는 항목을 지목받으면(브라우저에서 «이 컴퓨터») 첫 항목으로 — 빈 창을 띄우지 않는다.
  let cur: SecKey = opts.tab && secs.some((x) => x.key === opts.tab) ? opts.tab : 'profile';
  // 창을 닫으면 키보드 초점은 **부른 자리**로 돌아가야 한다(안 그러면 <body> 로 떨어져 Tab 이 화면 맨 앞부터 다시 돈다).
  const opener = document.activeElement as HTMLElement | null;

  const back = el('div', { class: 'v2me-back' });
  const panel = el('section', { class: 'v2me', role: 'dialog', 'aria-modal': 'true', 'aria-label': '내 프로필 · 환경설정' });
  const close = (): void => {
    if (!openBack) return;
    openBack = null; showOpen = null; showAiTab = null;
    closeOverlay(back);
    document.removeEventListener('keydown', onKey, true);
    if (opener && document.contains(opener)) opener.focus();
  };
  // Esc = 닫기. 단 안쪽에 또 창이 떠 있으면(비밀번호 변경 등) 그쪽이 먼저 먹는다 — capture 를 쓰되 그 창이
  //  document.body 마지막 자식일 때는 넘긴다(중첩 모달은 자기 리스너로 스스로 닫는다).
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    if (document.body.lastElementChild !== back) return;
    if (back.querySelector('.v2ac-mp')) return;   // [AI 계정] 의 [관리] 메뉴가 열려 있으면 메뉴만 닫는다(#6657)
    e.stopPropagation();
    close();
  };
  document.addEventListener('keydown', onKey, true);
  back.addEventListener('mousedown', (e: MouseEvent) => { if (e.target === back) close(); });

  // ── 머리 — 지금 누구로 있나(얼굴·이름·이메일). 저장하면 여기부터 바뀐다(바뀐 게 눈에 보여야 저장된 줄 안다). ──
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
  const head = el('header', { class: 'v2me-h' }, headAva,
    el('div', { class: 'v2me-h-txt' }, headName, headSub),
    el('button', { class: 'v2me-x', type: 'button', 'aria-label': '닫기', title: '닫기 (Esc)', onclick: close },
      ic(['M6 6l12 12', 'M18 6 6 18'], 'v2me-x-ic')));

  // ── 좌 목록 · 우 내용 ──
  const navEl = el('nav', { class: 'v2me-nav', 'aria-label': '설정 항목' });
  const contEl = el('div', { class: 'v2me-cont' }, skeleton('내 설정을 불러오는 중'));
  const navBtns = new Map<SecKey, HTMLElement>();
  const panes = new Map<SecKey, HTMLElement>();
  // 처음 펼 때 한 번만 그리는 화면 — 서버를 더 부르는 것만 담긴다(위 ⚠ 참고).
  const lazy = new Map<SecKey, () => void>();
  const show = (k: SecKey): void => {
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
      ic(s.icon, 'v2me-nav-ic'), el('span', { text: s.label }));
    navBtns.set(s.key, b);
    navEl.append(b);
  });
  navEl.append(el('div', { class: 'v2me-nav-sp' }),
    el('button', { class: 'v2me-nav-b v2me-nav-out', type: 'button', onclick: () => { close(); void logout(); } },
      ic(['M14.5 8V5.5a1.5 1.5 0 0 0-1.5-1.5H6a1.5 1.5 0 0 0-1.5 1.5v13A1.5 1.5 0 0 0 6 20h7a1.5 1.5 0 0 0 1.5-1.5V16', 'M10 12h10', 'M17.2 9.2 20 12l-2.8 2.8'], 'v2me-nav-ic'),
      el('span', { text: '로그아웃' })));

  //  #5965 — 사용량이 한도를 넘었으면 사이드바의 «사용량» 옆에 빨간 점. 앱이 곧장 워크스페이스로 들어가 계정 홈의 경고를 못 보는 자리를 메운다.
  if (navBtns.has('usage')) void fetchUsage().then((u) => { if (u && (u.status === 'over' || planOver(u.plan))) navBtns.get('usage')?.append(el('span', { class: 'v2me-nav-dot', 'aria-label': '한도 넘음' })); }).catch(() => { /* 칸이 말한다 */ });
  panel.append(head, el('div', { class: 'v2me-body' }, navEl, contEl));
  back.append(panel);
  openOverlay(back);
  document.body.append(back);
  openBack = back;
  // 초점을 창 안으로 — 첫 항목(프로필)에 둔다. 키보드만 쓰는 사람이 Tab 한 번에 목록을 훑을 수 있는 자리다.
  navBtns.get(cur)?.focus();

  // ── 데이터 한 번 — [프로필]과 [AI 개인화]가 같은 레코드를 나눠 쓴다(GET /api/ui/me/profile). ──
  void (async () => {
    let data: any;
    try { data = await api('/api/ui/me/profile'); }
    catch (e) { contEl.replaceChildren(errorNote(e, '내 설정을 불러오지 못했습니다')); return; }
    // 로그인 수단(#1520)은 있으면 [계정]에 얹고, 없으면(OIDC 미설정 배포) 그 칸만 안 그린다 — 나머지는 그대로 쓴다.
    let logins: any = null;
    try { logins = await api('/api/ui/me/logins'); } catch (_) { /* 부가 정보 — 조용히 넘어간다 */ }
    // 리브가 온보딩에서 알게 된 것(#1843). 실패해도 [AI 개인화]는 종전대로 열린다 — 그 칸만 안 그린다.
    let liv: any = null;
    try { liv = await api('/api/ui/me/liv-profile'); } catch (_) { /* 옛 서버·조회 실패 — 칸을 접는다 */ }

    const saved = (): void => { paintHead(); opts.onSaved?.(); };
    panes.set('profile', profilePane(data, saved));
    panes.set('account', accountPane(data, logins, close));
    panes.set('look', lookPane(close));
    panes.set('notify', notifyPane());
    const acct = aiAccountPane(opts.aiTab);  panes.set('aiacct', acct.node); lazy.set('aiacct', acct.init);
    panes.set('ai', aiPane(data, liv));
    const auto = autoPane({ close, pane });  panes.set('auto', auto.node); lazy.set('auto', auto.init);
    { const pc = computerPane(pane); panes.set('computer', pc.node); lazy.set('computer', pc.init); }   // #5965 — 목록 · 앱 상태를 묻는 일은 처음 펼 때
    if (secs.includes(USAGE_SEC)) { const us = usagePane(pane); panes.set('usage', us.node); lazy.set('usage', us.init); }
    const adv = advancedPane(close); panes.set('advanced', adv.node); lazy.set('advanced', adv.init);   // #2199 — 권한 데이터를 더 부르므로 처음 펼 때
    contEl.replaceChildren(...panes.values());
    show(cur);
    showOpen = (k) => { if (panes.has(k)) show(k); };
  })();
}

// 화면 하나 = [제목 · 한 줄 설명 · 내용] — 관리탭 섹션과 같은 규격.
function pane(title: string, hint: string, ...kids: any[]): HTMLElement {
  return el('div', { class: 'v2me-pane', hidden: true },
    el('h3', { class: 'v2me-t', text: title }),
    hint ? el('p', { class: 'v2me-hint' }, ...uiText(hint)) : null,
    ...kids);
}
function saveRow(btn: HTMLElement, status: HTMLElement): HTMLElement {
  return el('div', { class: 'v2me-save' }, btn, status);
}
/**
 * 한 화면 안에서 **나란히 서는 덩어리** 하나 — [제목 · (상태) · 한 줄 설명 · 내용].
 *
 * 왜 부품으로 뽑았나(#1631, 원준님 2026-09-03): [AI 개인화]의 두 덩어리(「온보딩에서 알려주신 것」과
 *  「내가 적는 것」)는 **같은 위계**인데 얼굴이 달랐다 — 앞은 제목·배지·설명을 갖춘 틴트 카드였고, 뒤는
 *  11px 회색 라벨 한 줄이 폼 위에 떠 있는 것이 전부였다. 그래서 뒤가 앞의 각주처럼 읽혔다.
 *  형제는 **머리가 같아야** 형제로 읽힌다. 다른 것은 내용의 성격뿐이라, 그 차이는 본문 면에서만 말한다
 *  (모여 온 것 = 틴트 판, 내가 쓰는 것 = 그냥 폼). 머리 규격을 인자로 흩뜨리지 않고 여기 한 곳에 둔다.
 */
function meSection(o: { title: string; desc?: string | null; pill?: HTMLElement | null; cls?: string }, ...kids: any[]): HTMLElement {
  return el('section', { class: 'v2me-sec' + (o.cls ? ' ' + o.cls : '') },
    el('div', { class: 'v2me-sec-h' }, el('h4', { class: 'v2me-sec-t', text: o.title }), o.pill ?? null),
    o.desc ? el('p', { class: 'v2me-sec-d' }, ...uiText(o.desc)) : null,
    el('div', { class: 'v2me-sec-b' }, ...kids));
}
// 이 창에서 관리탭 안쪽 화면으로 건너가는 줄 — 여기서 다 하지 않고 **어디로 가면 되는지**만 말한다.
//  «관리자» 배지는 걷었다(원준 2026-09-28 — 관리자만 보는 기능을 두지 않는다).
function moreLink(href: string, label: string, desc: string, close: () => void): HTMLElement {
  return el('a', { class: 'v2me-more', href, onclick: () => close() },
    el('span', { class: 'v2me-more-t', text: label }),
    // 권한 배지(#2199) — 설정 화면 사이드바의 '관리자' 배지와 같은 판정 · 같은 문구(admin-shell navPermBadge). 내부 scope 이름은 안 쓴다.
    el('span', { class: 'v2me-more-d', text: desc }),
    ic(['M9 6l6 6-6 6'], 'v2me-more-ic'));
}

// ── ① 프로필 — 얼굴·이름. 팀 화면 어디에서나 나를 가리키는 것. ──
function profilePane(data: any, onSaved: () => void): HTMLElement {
  const nameIn = el('input', { type: 'text', value: data.display_name || '', placeholder: '이름 (비워 두면 이메일 아이디가 표시됩니다)' });
  const nickIn = el('input', { type: 'text', value: data.nickname || '', placeholder: '닉네임 (예: 원준)' });
  // 「이 닉네임을 내 이름으로 사용」(#1813) — 켜면 사람 이름을 보이는 자리 **전부**에서 닉네임이 이름을 대체한다.
  //  닉네임이 비어 있으면 켤 수 없다(켜 둔 채 닉네임을 지우면 이름이 사라진 것처럼 보인다 — 서버도 같은 규칙으로 끈다).
  const useNick = el('input', { type: 'checkbox' }) as HTMLInputElement;
  useNick.checked = data.use_nickname === true;
  const useNickRow = el('label', { class: 'v2me-check' }, useNick,
    el('span', { text: '이름 대신 닉네임 표시' }),
    el('span', { class: 'v2me-check-d', text: '이름이 표시되는 모든 곳에 닉네임이 대신 표시됩니다. 닉네임을 입력해야 켤 수 있습니다.' }));
  const syncUseNick = () => {
    const has = !!String((nickIn as any).value || '').trim();
    useNick.disabled = !has;
    if (!has) useNick.checked = false;
    useNickRow.classList.toggle('off', !has);
  };
  nickIn.addEventListener('input', syncUseNick);
  syncUseNick();
  const ava = avatarEditor(data, nameIn);
  const status = el('span', { class: 'v2me-status' });
  const btn = el('button', { type: 'button', class: 'btn btn-primary', text: '저장' });
  btn.addEventListener('click', async () => {
    (btn as any).disabled = true;
    // body_md 는 안 보낸다 — 서버가 보존하므로 [AI 개인화]가 지워지지 않는다.
    const payload = { display_name: (nameIn as any).value.trim(), nickname: (nickIn as any).value.trim(),
      use_nickname: useNick.checked, ...ava.payload() };
    try {
      const res = await api('/api/ui/me/profile', { method: 'POST', body: JSON.stringify(payload) });
      applyMyProfileSaved(res, data.id);
      // 이름이 바뀌면 부른 쪽이 자기 화면을 다시 그린다 — 레일은 drawRail, 사이드바는 redraw 를 이미 넘긴다.
      //  ⚠ 여기서 rail.js 를 직접 부르면 import 순환이 된다(rail → me-modal → rail). 방향은 한쪽으로만.
      onSaved();
      toast('저장했습니다.'); status.textContent = '저장했습니다.';
    } catch (e: any) { toast((e && e.message) || '저장하지 못했습니다.', true); }
    (btn as any).disabled = false;
  });
  //  이메일(로그인 아이디)은 [계정 · 보안]으로 옮겼다(원준 2026-09-28) — 이 화면이 저장 버튼까지 한 화면에 들어가게.
  return pane('프로필', '이름과 프로필 사진은 프로젝트, 작업 기록, 팀 화면 등 내 이름이 표시되는 모든 곳에 함께 표시됩니다.',
    field('프로필 사진', ava.node),
    field('이름', nameIn),
    field('닉네임', nickIn),
    useNickRow,
    saveRow(btn, status));
}

// ── 온보딩에서 알려주신 것(#1843) — 리브가 대화로 알게 된 것을 이 창이 되읽는다. ──
//
//  **버튼이 없는 것이 설계다**(원준 2026-08-21: "사람이 굳이 직접 저장을 누르지 않고 자연스럽게 그냥
//   반영되게"). 리브가 알아낸 것은 주입 시점에 개인 층으로 합쳐진다(publish.ts renderLivOnboarding) —
//   여기서 [추가 메모]로 옮겨 담게 하면 ⓐ 안 누른 사람에겐 안 가고 ⓑ 누른 순간 사본이 생겨 나중에
//   리브가 알아낸 것이 갱신돼도 그 사본만 낡는다. 그래서 이 칸은 **거울**이지 입력칸이 아니다.
//  그러니 문구도 '반영하세요'가 아니라 '이미 반영되고 있습니다'여야 한다 — 화면이 사실을 말해야 한다.
function onboardingCard(liv: any): HTMLElement {
  const work = (liv && liv.work) || null;
  const answers: any[] = (liv && Array.isArray(liv.answers) ? liv.answers : []);
  const rows: Array<{ k: string; v: string }> = [];
  if (work && String(work.asis || '').trim()) rows.push({ k: '지금 하는 일', v: String(work.asis).trim() });
  if (work && String(work.tobe || '').trim()) rows.push({ k: '이렇게 하고 싶어요', v: String(work.tobe).trim() });
  answers.forEach((a) => {
    // 고른 값은 id 로 저장된다(선택지 라벨은 답한 순간 사라진다) — 있는 그대로 보여준다. 직접 적은 것은 뒤에 잇는다.
    const picked = [...(Array.isArray(a.choices) ? a.choices : []), ...(a.other ? [String(a.other)] : [])]
      .map((c: any) => String(c).trim()).filter(Boolean);
    if (!picked.length) return;
    rows.push({ k: String(a.question || a.key || '').trim() || String(a.key || ''), v: picked.join(' · ') });
  });

  if (!rows.length) {
    return meSection({ title: '리브가 설정한 내용', cls: 'is-liv',
      desc: '아직 리브와 나눈 대화가 없습니다. 리브의 질문에 답하면 하는 일과 일하는 방식이 여기에 모이고, 내 AI 세션이 시작될 때 자동으로 주입됩니다.' },
    //  #4970 — 리브 진입점 숨김(lib/liv-entry.ts). 숨긴 동안엔 이 칸에 문이 없다.
    ...(LIV_ENTRY_VISIBLE ? [el('a', { class: 'btn btn-ghost btn-sm', href: '#/liv', text: '리브와 이야기하기' })] : []));
  }
  //  리브가 세팅한 것은 어디서나 같은 표시(리브 표시 1안 — 민트 바탕 + 왼쪽 띠, 배지 없음. 원준 2026-09-28).
  return meSection({ title: '리브가 설정한 내용', cls: 'is-liv',
    desc: '리브와 대화하며 알려주신 내용입니다. 이 내용은 내 AI 세션이 시작될 때 자동으로 주입됩니다. 내용을 바꾸려면 리브에게 말씀해 주세요.' },
  el('dl', { class: 'v2me-ob-l' }, ...rows.map((r) => el('div', { class: 'v2me-ob-r' },
    el('dt', { text: r.k }), el('dd', { text: r.v })))));
}

// ── ② AI 개인화 — 내 AI 가 매 세션 시작에 읽는 개인 레이어(org_member.body_md). ──
//  선택지·직렬화·복원은 me-profile.ts 소유를 그대로 쓴다(PROF_* · profChips · parseMyProfile) —
//  규약이 두 벌이 되면 관리탭 [내 AI 설정]과 이 창의 저장이 서로를 지운다.
function aiPane(data: any, liv: any): HTMLElement {
  const pr = parseMyProfile(data.body_md || '');
  const roleIn = el('input', { type: 'text', value: pr.role, placeholder: '예: 라이블리 공동대표 / 백엔드 개발 / 디자이너' });
  const addressIn = el('input', { type: 'text', value: pr.address, placeholder: '예: 원준님 / 대표님' });
  const memoTa = el('textarea', { class: 'admin-ta admin-ta-prose', rows: '5',
    placeholder: 'AI가 알아야 할 규칙, 선호, 배경을 자유롭게 입력하세요.\n예: 금액은 원 단위로 표시 / 보고는 결론부터 / 화요일 오전은 회의로 답이 늦음' });
  (memoTa as any).value = pr.memo;

  const devSel = { v: pr.dev };
  const devHint = el('p', { class: 'prof-hint' });
  const renderDevHint = (): void => {
    const d = PROF_DEV.find((x) => x.v === devSel.v);
    devHint.textContent = d ? d.hint : '항목을 선택하면 AI가 그 수준에 맞춰 기술 설명의 자세한 정도를 조절합니다.';
  };
  const devChips = profChips(PROF_DEV, devSel, (o) => o.label, (o) => o.v, renderDevHint);
  renderDevHint();
  const toneSel = { v: pr.tone };
  const toneChips = profChips(PROF_TONE.map((t) => ({ v: t })), toneSel, (o) => o.v, (o) => o.v);
  const langSel = { v: pr.lang };
  const langCustom = el('input', { type: 'text', class: 'prof-chip-input', placeholder: '직접 입력 (예: Français)' });
  if (langSel.v && !PROF_LANG.includes(langSel.v)) (langCustom as any).value = langSel.v;
  const langChips = profChips(PROF_LANG.map((t) => ({ v: t })), langSel, (o) => o.v, (o) => o.v, () => { (langCustom as any).value = ''; });
  langChips.append(langCustom);
  langCustom.addEventListener('input', () => { langSel.v = (langCustom as any).value.trim(); (langChips as any).repaint(); });

  const status = el('span', { class: 'v2me-status' });
  const btn = el('button', { type: 'button', class: 'btn btn-primary', text: '저장' });
  btn.addEventListener('click', async () => {
    // 선택·입력 → canonical markdown(AI 가 읽기 좋고 parseMyProfile 로 복원 가능). 빈 항목은 생략.
    const lines: string[] = [];
    if ((roleIn as any).value.trim()) lines.push('- 역할: ' + (roleIn as any).value.trim());
    const d = PROF_DEV.find((x) => x.v === devSel.v);
    if (d) lines.push('- 개발 이해도: ' + d.label + ' — ' + d.hint);
    if ((addressIn as any).value.trim()) lines.push('- 호칭: ' + (addressIn as any).value.trim());
    if (toneSel.v) lines.push('- 말투: ' + toneSel.v);
    if (langSel.v) lines.push('- 사용 언어: ' + langSel.v + ' — 되도록 이 언어로 답하고, 다른 언어는 쓰지 마세요');
    let body = lines.length ? ('## 내 프로필\n' + lines.join('\n') + '\n') : '';
    const memo = (memoTa as any).value.trim();
    if (memo) body += (body ? '\n' : '') + '## 추가 메모\n' + memo + '\n';
    (btn as any).disabled = true;
    // 이름·아바타는 안 보낸다 — 서버가 보존하므로 [프로필]이 지워지지 않는다.
    try {
      await api('/api/ui/me/profile', { method: 'POST', body: JSON.stringify({ body_md: body }) });
      toast('저장했습니다. 새로 여는 AI 세션부터 적용됩니다.'); status.textContent = '저장했습니다.';
    } catch (e: any) { toast((e && e.message) || '저장하지 못했습니다.', true); }
    (btn as any).disabled = false;
  });

  return pane('AI 개인화', '내 AI 세션에 적용할 개인 설정입니다. 이 설정은 나에게만 적용되며 팀원에게는 공유되지 않습니다.',
    onboardingCard(liv),
    meSection({ title: '직접 설정', desc: '여기서 입력한 내용은 저장한 뒤 새로 여는 AI 세션부터 주입됩니다.' },
      //  ⚠ 짧은 값 두 개(역할·호칭)를 각각 전폭으로 두면 다섯 글자짜리 답에 520px 짜리 칸이 붙는다 —
      //   화면이 비어 보이고 아래 칩 묶음과 리듬도 안 맞는다. 한 줄에 나란히 두고 좁은 화면에서만 접는다.
      el('div', { class: 'v2me-f2' },
        field('역할', roleIn),
        field('호칭 (AI가 나를 부르는 말)', addressIn)),
      field('개발 이해도', el('div', {}, devChips, devHint)),
      field('말투', toneChips),
      field('사용 언어 (AI가 답하는 언어)', el('div', {}, langChips,
        el('p', { class: 'prof-hint' }, ...uiText('선택하거나 입력한 언어로 AI가 답합니다. 비워 두면 워크스페이스 기본 언어로 답합니다.')))),
      field('추가 메모', el('div', {}, memoTa,
        el('p', { class: 'prof-hint' }, ...uiText('비밀번호, API 키, 개인 키 같은 비밀 값은 입력하지 마세요. 토큰 형식의 값이 포함되면 저장되지 않습니다.')))),
      saveRow(btn, status)));
}

// ── ③ AI 계정 — 내 세션과 자동 실행 업무가 누구 계정으로 도나. 본체는 ai-account-pane.ts(#6657). ──
function aiAccountPane(first?: AiAccountTab): { node: HTMLElement; init: () => void } {
  const host = el('div');
  const node = pane('AI 계정', '', host);
  node.classList.add('v2me-pane-wide');
  let tab = first;
  showAiTab = (t) => { tab = t; };
  return { node, init: () => { const p = mountAiAccountPane(host, { tab }); showAiTab = p.show; } };
}

// ── 외부 서비스 — 이 창에서 **뺐다**(2026-09-03, 원준). ──────────────────────────────
//  #1898 이 관리탭 [외부 서비스 관리] 본체를 여기 들인 이유는 «설정 보러 왔는데 관리탭 두 단계 안쪽으로
//   튕겨 나간다» 였다. 그 이유가 사라졌다: 목적지가 사이드바 발치 [외부 앱 연결](#/connect) 한 번이고,
//   #2243·#2247 로 앱 상세가 «연결 두 가지(직접 사용 · 자료 가져오기) + 가져올 자료 정하기 + 보는 사람»
//   으로 커져서 이 탭이 그리던 renderServices 는 그중 절반 이하다 — 여기서 슬랙을 켠 사람은 «자료
//   가져오기»가 있는 줄도 모르고 나갔다. 절반짜리 입구를 남기느니 하나로 보낸다(입구가 둘이면 어느 쪽이
//   정본인지 아무도 모른다 — #1419 가 같은 이유로 화면을 합쳤다).
//  ⚠ 부품은 그대로 산다 — renderServices 의 주인은 me-logins.ts 이고 클래식 셸 [외부 서비스 관리]가
//   그 유일한 자리다(클래식엔 사이드바가 없다). 여기서 지운 건 사본이 아니라 **두 번째 입구**다.
//   이 탭 발치에 있던 git 인증도 잃지 않는다 — #2556 이 [외부 앱 연결 ▸ 코드와 데이터 ▸ 코드 저장소]
//   (#/connect/_git)에 레포 목록과 **한 화면**으로 모아 뒀다(등록만 있고 열쇠가 없으면 못 받아온다).

// ── ⑤ 화면 — 이 브라우저에서 내가 보는 모습. 서버에 저장되지 않는다(기기별 취향). ──
function lookPane(close: () => void): HTMLElement {
  const LAB: Record<ThemePref, string> = { system: '시스템', light: '라이트', dark: '다크' };
  const TIP: Record<ThemePref, string> = { system: '기기 설정을 따릅니다', light: '항상 밝은 화면으로 봅니다', dark: '항상 어두운 화면으로 봅니다' };
  // 세그먼트는 사이드바 발치에 있던 그 부품(.v2-theme)을 그대로 쓴다 — 자리만 옮겼지 다른 물건이 아니다.
  const seg = el('div', { class: 'v2-theme', role: 'group', 'aria-label': '테마' });
  const paintSeg = (): void => {
    const cur = themePref();
    seg.replaceChildren(...THEME_ORDER.map((k) => el('button', {
      class: 'v2-theme-opt' + (cur === k ? ' on' : ''), type: 'button', text: LAB[k], title: TIP[k],
      'aria-pressed': String(cur === k),
      onclick: () => { setThemePref(k); paintSeg(); void pushThemeIfOn(); } })));
  };
  paintSeg();

  //  화면 모드 = 토글(원준 2026-09-28: «새 화면을 권장한다는 느낌»). 켜짐 = 새 화면. 끄는 순간 클래식으로 바뀐다.
  const modeSw = el('button', { class: 'v2a-sw', type: 'button', 'aria-label': '새 화면 사용',
    onclick: () => {
      modeSw.classList.add('off');
      close();
      //  #1898 — 셸을 바꾸면 페이지가 통째로 다시 뜨고 이 창은 사라진다. 도장을 찍어 **클래식 쪽 부팅이
      //   같은 성격의 창('내 정보')을 다시 열게** 한다: 되돌아오는 버튼이 그 자리에 그대로 있어야 한다.
      //   안 그러면 화면 골격까지 바뀐 채 남겨져, 되돌릴 길을 설정에서 찾아 들어가야 한다.
      markShellSwitch();
      setUiModeOverride('classic');
      location.replace(location.pathname + '#/dashboard');
      location.reload();
    } });

  // 지금 열려 있는 탭까지 그 자리에서 바꿀지(#1683 후속2). 기본 꺼짐 — 세션 입력창에 하네스의 테마 명령을
  //  넣는 일이라(사람이 쓰던 초안 뒤에 붙을 수 있다) 사람이 켜 둔 경우에만 한다.
  const tabsCb = el('input', { type: 'checkbox', style: 'margin:0',
    ...(applyToOpenTabs() ? { checked: '' } : {}),
    onchange: (e: any) => setApplyToOpenTabs(!!e.target.checked) }) as HTMLInputElement;

  // 테마를 바꾼 직후 — 켜져 있으면 열린 세션 탭에 밀고 결과를 그대로 알린다(조용한 실패 금지).
  const pushThemeIfOn = async (): Promise<void> => {
    if (!applyToOpenTabs()) return;
    try {
      const { v2OpenSessionIds } = await import('./main.js');
      const ids = v2OpenSessionIds();
      if (!ids.length) return;
      const r = await pushThemeToOpenTabs(ids);
      toast([r.applied ? `AI 세션 ${r.applied}개의 테마를 바꿨습니다` : '테마를 바꾼 AI 세션이 없습니다', ...r.notes].join(' · '));
    } catch (e: any) { toast((e && e.message) || '열린 탭에 적용하지 못했습니다', true); }
  };

  // 'AI 세션도 이 테마로'(#1683 후속) — 터미널 **안에서 도는 하네스**까지 맞출지. 기본 켜짐.
  //  화면(사이드바·터미널 칠)은 이 스위치와 무관하게 늘 위 테마를 따른다 — 스위치가 가리는 건 하네스 안쪽뿐이다.
  const aiCb = el('input', { type: 'checkbox', style: 'margin:0',
    ...(harnessThemeSync() ? { checked: '' } : {}),
    onchange: (e: any) => setHarnessThemeSync(!!e.target.checked) }) as HTMLInputElement;

  //  AI 세션 두 칸은 테마 **아래**에 붙는다(원준 2026-09-28) — 테마를 고른 다음 그 테마를 어디까지 적용할지 고르는 순서.
  return pane('화면', '화면 테마와 화면 모드를 설정합니다. 설정은 이 브라우저에만 저장되며, 다른 기기와 팀원에게는 적용되지 않습니다.',
    field('테마', el('div', {}, seg,
      el('p', { class: 'prof-hint' }, ...uiText('시스템을 선택하면 기기의 라이트 모드, 다크 모드 설정을 따릅니다.')),
      el('div', { class: 'v2me-sub' },
        el('label', { class: 'v2me-cbl' }, aiCb, el('span', { text: '새로 여는 AI 세션에도 이 테마를 적용합니다.' })),
        el('label', { class: 'v2me-cbl' }, tabsCb, el('span', { text: '이미 열린 AI 세션에도 이 테마를 적용합니다.' }))))),
    field('화면 모드', el('div', { class: 'v2me-swr' },
      el('span', { class: 'v2me-swr-t' },
        el('span', { class: 'v2me-swr-l' }, '새 화면 사용', el('span', { class: 'pill pill-ok', text: '권장' })),
        el('span', { class: 'v2me-swr-d', text: '끄면 화면 개편 이전의 클래식 화면으로 바뀝니다. 이전 화면이 꼭 필요한 경우가 아니면 켜 두세요.' })),
      modeSw)));
}

// ── ⑥ 계정 · 보안 — 어떻게 들어오는가. 프로필(누구로 보이는가)과 축이 달라 따로 둔다. ──
function accountPane(data: any, logins: any, close: () => void): HTMLElement {
  const kids: any[] = [];
  //  이메일(로그인 아이디)은 [프로필]에서 옮겨 왔다(원준 2026-09-28) — '어떻게 들어오나'의 일부다.
  if (data.email) {
    kids.push(field('이메일', el('div', {},
      el('div', { class: 'v2me-ro', text: data.email }),
      el('p', { class: 'prof-hint' }, ...uiText('로그인 아이디입니다. 변경하려면 워크스페이스 관리자에게 요청하세요.')))));
    kids.push(field('비밀번호', el('div', { class: 'v2me-inline' },
      el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '비밀번호 변경', onclick: () => changePasswordModal() }),
      el('p', { class: 'prof-hint', style: 'margin:0' }, ...uiText('현재 비밀번호를 확인한 뒤 새 비밀번호로 변경합니다.')))));
  }
  if (logins && logins.oidcAvailable) kids.push(field('회사 계정 로그인', companyLoginRow(logins)));
  //  사이트 로그인(#5918) — 값과 설정은 [암호 관리] 앱 한 곳에 있다. 이 창은 그리로 잇기만 한다(사본을 두지 않는다).
  //   암호 관리가 켜진 워크스페이스에서만 선다(featureOn('vault') — 기본 켜짐).
  if (featureOn('vault')) kids.push(el('div', { class: 'v2me-more-k', text: '사이트 로그인' }),
    moreLink('#/passwords', '암호 관리', 'AI 가 값을 보지 않고 넣는 사이트 로그인(아이디 · 비밀번호 · 2단계 인증) · 이 컴퓨터 연결', close));
  kids.push(selfUpdateField());
  //  [AI 계정]은 이 창의 화면이 됐다(#1898) — 더는 밖으로 내보내지 않는다.
  //  [내 스킬 · 훅]으로 건너가던 '더 자세한 설정' 줄도 뺐다(원준 지시 2026-08-27): 이 칸은
  //  '어떻게 들어오는가'인데 그 줄만 축이 달랐고, 관리탭에 같은 자리가 이미 있다.
  //  남아 있던 [내 스킬 · 훅] 링크는 [고급 설정] ▸ 내 설정으로 옮겼다(#2199) — 설정 화면으로 가는 문은 그 탭 하나다.

  // ── 회원 탈퇴(#1876) — **이 창 안에서 끝난다.**
  //  종전엔 app.lvly.io 로 새 탭을 띄웠는데, 로그인해서 쓰고 있는 사람이 탈퇴하려면 밖에서 다시
  //  로그인해야 하는 화면이 됐다 — 기능이 없는 것과 같다. 실행만 서버가 위임한다.
  //
  //  ⚠ 종전엔 `hub_url`(매니지드 표식)이 없으면 이 줄을 **아예 그리지 않았다.** 그건 틀렸다 —
  //   셀프호스트에도 탈퇴는 있어야 하고(거기선 '이 워크스페이스에서 내려오는 것'을 뜻한다),
  //   실측에서 "계정·보안에 탈퇴가 없는데?"로 그대로 드러났다. 무엇을 뜻하는지는 서버가 판정해
  //   미리보기(plan.mode)로 알려 주므로, 화면은 **항상 문을 연다**. 자기가 어떤 배포인지 화면이
  //   먼저 알아맞히려 들면 그 판단이 서버와 갈리는 순간 사람이 빈손이 된다.
  kids.push(el('div', { class: 'v2me-more-k', text: '계정 삭제' }),
    el('button', {
      type: 'button', class: 'v2me-more', style: 'width:100%;text-align:left;cursor:pointer;background:none;font:inherit',
      onclick: () => accountDeleteModal(),
    },
      el('span', { class: 'v2me-more-t', text: '회원 탈퇴' }),
      el('span', { class: 'v2me-more-d', text: '라이블리 계정을 삭제합니다. 탈퇴하기 전에 삭제되는 데이터와 남는 데이터를 확인할 수 있습니다.' }),
      ic(['M9 6l6 6-6 6'], 'v2me-more-ic')));
  return pane('계정 · 보안', '로그인 정보와 계정 보안을 관리합니다.', ...kids);
}

// ── 라이블리 자동 업데이트 — [AI 주입 문구] 발치에서 옮겨 왔다(원준 2026-09-28). ──
//  ⚠ 값은 **워크스페이스 전체** 설정이다(org_runtime_config.hooks.self_update). 개인 탭에 서지만 한 사람이 끄면
//   팀 전체가 꺼지므로 «워크스페이스 전체 적용» 표지를 붙인다. 정본은 [AI 주입 문구]와 같은 행(사본 없음).
function selfUpdateField(): HTMLElement {
  const b = el('button', { class: 'v2a-sw', type: 'button', 'aria-label': '켜짐', disabled: true }) as HTMLButtonElement;
  let hooks: any = {};
  void api('/api/ui/org').then((data: any) => {
    hooks = (data && data.runtimeConfig && data.runtimeConfig.hooks) || {};
    const on = hooks.self_update !== false;
    b.classList.toggle('off', !on); b.setAttribute('aria-label', on ? '켜짐' : '꺼짐'); b.disabled = false;
  }).catch(() => { b.title = '설정을 불러오지 못했습니다'; });
  b.addEventListener('click', async () => {
    const next = b.classList.contains('off');
    b.disabled = true;
    try {
      await api('/api/ui/org/runtime-config', { method: 'POST', body: JSON.stringify({ hooks: { ...hooks, self_update: next } }) });
      hooks = { ...hooks, self_update: next };
      b.classList.toggle('off', !next); b.setAttribute('aria-label', next ? '켜짐' : '꺼짐');
      toast(next ? '라이블리 자동 업데이트를 켰습니다.' : '라이블리 자동 업데이트를 껐습니다.');
    } catch (e: any) { toast((e && e.message) || '저장하지 못했습니다', true); }
    b.disabled = false;
  });
  return el('div', { class: 'field' },
    el('label', { class: 'field-label' }, '라이블리 자동 업데이트', el('span', { class: 'v2me-scope', text: '워크스페이스 전체 적용' })),
    el('div', { class: 'v2me-swr' },
      el('span', { class: 'v2me-swr-t' },
        el('span', { class: 'v2me-swr-l', text: '자동으로 최신 버전 사용' }),
        el('span', { class: 'v2me-swr-d', text: '라이블리의 새 버전을 확인하고, 다음 AI 세션부터 새 버전을 사용합니다.' })),
      b));
}

// ── ③ 화면 — 이 브라우저에서 내가 보는 모습. 서버에 저장되지 않는다(기기별 취향). ──
// ── 알림(#1842 · #6197) — 어떤 순간에 데스크톱 앱이 OS 배너를, 휴대폰 앱이 푸시를 띄울지(같은 설정 한 벌 — src/push 가 이 값을 읽는다). ──
//  ⚠ **기기가 아니라 사람 단위**다(서버 저장). 기기별로 두면 사무실 맥에서 끈 것이 노트북에선 그대로 떠
//   "껐는데 뜬다"가 된다. 그래서 끄고 켜는 자리도 여기 하나뿐이고, 앱은 이 값을 읽기만 한다.
//  ⚠ 스위치는 **누르는 순간 저장한다**(저장 버튼 없음). 스위치를 내린 것 자체가 결정이라, 한 번 더 누르게
//   하면 "껐는데 안 꺼졌다"가 난다. 텍스트를 고치는 [프로필]·[AI 개인화]가 저장 버튼을 쓰는 것과 다른
//   이유이고, 그 구분은 일반적인 관례와 같다.
const NOTIFY_ROWS: Array<{ key: string; label: string; desc: string }> = [
  { key: 'session_waiting', label: 'AI 세션이 확인을 요청할 때',
    desc: 'AI 세션이 작업을 계속하기 전에 승인이나 선택을 요청하면 알림이 울립니다. 확인하기 전까지 그 AI 세션은 작업을 진행하지 않습니다.' },
  { key: 'session_done', label: 'AI 세션이 응답을 마쳤을 때',
    desc: 'AI 세션이 요청받은 작업을 마치고 응답을 끝내면 알림이 울립니다.' },
  { key: 'person', label: '나를 언급하거나 댓글이 달렸을 때',
    desc: '댓글에서 나를 언급하거나, 내가 참여한 프로젝트와 태스크에 댓글이 달리면 알림이 울립니다.' },
];

function notifyPane(): HTMLElement {
  const status = el('span', { class: 'v2me-status' });
  const list = el('div', { class: 'v2me-sw-list' }, skeleton('알림 설정을 불러오는 중'));
  //  #4769 앱 알림 — 워크스페이스 앱(팀 채널 …)이 보내는 알림을 **앱마다** 끄고 켠다(원준 2026-10-17 «사람마다 자기의 앱 종류마다 알림이 올지 말지를
  //   … 내 프로필 아이콘 눌렀을 때의 환경설정 안에서»). 끈 앱의 알림은 서버가 저장하지 않는다(배너 · 확인할 것 · 이력 전부 — src/apps/notify.ts).
  //   채널마다 · 언급만 같은 세부는 그 앱 안의 설정이 맡는다(슬랙의 환경설정 ↔ 채널 알림 설정과 같은 두 층).
  const appList = el('div', { class: 'v2me-sw-list' }, skeleton('앱 알림을 불러오는 중'));
  //  #6197 휴대폰 앱 안에서 연 화면이면 «데스크톱 앱을 받으라» 대신 이 휴대폰의 알림 허용 자리를 알려 준다.
  //   능력 감지는 다리의 유무로만 한다(window.livelyDesktop 과 같은 규율 #1829) — 휴대폰 앱의 셸이 window.livelyApp 을 단다(mobile/src/shell).
  const inPhoneApp = !!(window as unknown as { livelyApp?: unknown }).livelyApp;
  const body = pane('알림',
    '라이블리 데스크톱 앱과 휴대폰 앱에서 받을 알림을 설정합니다. 설정은 내 계정에 저장되며, 같은 계정으로 로그인한 모든 컴퓨터와 휴대폰에 똑같이 적용됩니다.',
    list,
    el('div', { class: 'v2me-sub', style: 'margin-top:18px' },
      el('b', { text: '앱 알림' }),
      el('p', { class: 'prof-hint', style: 'margin:2px 0 8px' }, ...uiText('워크스페이스 앱이 보내는 알림입니다. 끄면 그 앱의 알림이 어디에도 쌓이지 않습니다. 채널마다 · 나를 언급할 때만 같은 세부 설정은 그 앱 안에서 합니다.'))),
    appList,
    //  다운로드 주소는 사용 가이드 · 처음 설정과 같은 곳(GitHub 최신 릴리스 페이지).
    inPhoneApp
      ? el('div', { class: 'v2me-dl' },
        el('div', {},
          el('b', { text: '이 휴대폰에서 알림을 받고 있습니다.' }),
          el('p', { class: 'prof-hint', style: 'margin:2px 0 0' }, ...uiText('알림이 오지 않으면 휴대폰의 설정에서 Lively 앱의 알림을 허용해 주세요.'))))
      : el('div', { class: 'v2me-dl' },
        el('div', {},
          el('b', { text: '알림을 받으려면 라이블리 데스크톱 앱이나 휴대폰 앱이 필요합니다.' }),
          el('p', { class: 'prof-hint', style: 'margin:2px 0 0' }, ...uiText('웹 브라우저에서만 라이블리를 쓰는 경우에는 알림이 울리지 않습니다.'))),
        el('a', { class: 'btn btn-primary btn-sm', href: 'https://github.com/livewithlively/lively/releases/latest', target: '_blank', rel: 'noopener', text: '데스크톱 앱 다운로드' })));

  const paint = (prefs: Record<string, boolean>): void => {
    list.replaceChildren(...NOTIFY_ROWS.map((r) => {
      const box = el('input', { type: 'checkbox', class: 'v2me-sw-in', role: 'switch' }) as HTMLInputElement;
      box.checked = prefs[r.key] !== false;
      box.addEventListener('change', () => {
        const on = box.checked;
        box.disabled = true;
        status.textContent = '저장 중…';
        void api('/api/ui/me/notify-prefs', { method: 'POST', body: JSON.stringify({ [r.key]: on }) })
          .then(() => { status.textContent = on ? '켰습니다.' : '껐습니다.'; })
          .catch((e: any) => {
            box.checked = !on;                       // 서버가 못 받았으면 화면도 되돌린다(거짓 상태를 남기지 않는다)
            status.textContent = '';
            toast((e && e.message) || '저장하지 못했습니다', true);
          })
          .finally(() => { box.disabled = false; });
      });
      //  스위치는 줄 오른쪽 끝(원준 2026-09-28 — 토글은 오른쪽이 일반적). 줄 전체가 <label> 이라 글을 눌러도 켜고 끈다.
      return el('label', { class: 'v2me-sw' },
        el('span', { class: 'v2me-sw-txt' },
          el('span', { class: 'v2me-sw-l', text: r.label }),
          el('span', { class: 'v2me-sw-d' }, ...uiText(r.desc))),
        box);
    }), status);
  };

  const paintApps = (apps: SessionApp[], mutes: Record<string, unknown>): void => {
    const rows = apps.filter((a) => a.notifications);
    if (!rows.length) { appList.replaceChildren(el('p', { class: 'prof-hint', text: '알림을 보내는 앱이 아직 없습니다. 앱이 알림 권한을 선언하면 여기 줄이 생깁니다.' })); return; }
    appList.replaceChildren(...rows.map((a) => {
      const box = el('input', { type: 'checkbox', class: 'v2me-sw-in', role: 'switch' }) as HTMLInputElement;
      box.checked = mutes[a.id] !== false;   // 꺼진 앱만 적혀 있다 — 없으면 켜짐
      box.addEventListener('change', () => {
        const on = box.checked;
        box.disabled = true;
        status.textContent = '저장 중…';
        void api('/api/ui/me/notify-prefs', { method: 'POST', body: JSON.stringify({ apps: { [a.id]: on } }) })
          .then(() => { status.textContent = on ? '켰습니다.' : '껐습니다.'; })
          .catch((e: any) => { box.checked = !on; status.textContent = ''; toast((e && e.message) || '저장하지 못했습니다', true); })
          .finally(() => { box.disabled = false; });
      });
      return el('label', { class: 'v2me-sw' },
        el('span', { class: 'v2me-sw-txt' },
          el('span', { class: 'v2me-sw-l', text: a.title }),
          el('span', { class: 'v2me-sw-d' }, ...uiText('이 앱이 보내는 알림을 받습니다.'))),
        box);
    }));
  };

  void api('/api/ui/me/notify-prefs')
    .then((r: any) => {
      const prefs = (r && r.prefs) || {};
      paint(prefs);
      return listSessionApps().then((apps) => paintApps(apps, (prefs.apps && typeof prefs.apps === 'object' ? prefs.apps : {}) as Record<string, unknown>))
        .catch((e: any) => appList.replaceChildren(errorNote(e, '앱 목록을 불러오지 못했습니다')));
    })
    .catch((e) => list.replaceChildren(errorNote(e, '알림 설정을 불러오지 못했습니다')));
  return body;
}

// ── ⑨ 고급 설정(#2199) — 조직 전체에 걸친 설정·운영 화면으로 가는 **문**. ──
//  종전엔 런치패드의 [설정] 앱이 이 문이었다(원준 2026-08-27: "앱에 설정을 없애고 그 설정 창이 뜨는 걸 … 모달 사이드바에
//   고급설정 하나 만들어서 그걸 통해서 들어가는 과정"). 설정은 앱(할 일이 있는 화면)이 아니라 **환경을 손보는 자리**다 —
//   나에 관한 것은 이 창의 다른 탭이 맡고, 그 너머(조직 · AI 능력 · 데이터 연결 · 운영)는 이 탭이 가리킨다. 슬랙도
//   환경설정 창 맨 끝 [고급]에서 워크스페이스 설정으로 건너간다. 앱 목록에 [설정]이 남아 있으면 같은 문이 둘이라
//   어느 쪽이 진짜인지 화면이 말하지 못한다(apps.ts `hidden`).
//  목차는 **설정 화면의 정보구조 그대로**(admin-shell adminDirectory) — 그룹 · 순서 · 권한 숨김 · '관리자' 배지가 저쪽
//   사이드바와 같은 표 · 같은 판정에서 나온다. 여기서 목록을 따로 적으면 저쪽에 화면이 늘거나 권한이 바뀔 때 한쪽만
//   고쳐진다. 이 파일이 갖는 건 **한 줄 설명**뿐이다(저쪽 사이드바는 설명을 안 그린다). 표에 없는 키는 이름만 선다.
//  항목을 고르면 이 창이 닫히고 그 설정 화면이 가운데 액자로 뜬다(#/system/<key> — main.ts 클래식 분기, #1843 이
//   [내 스킬 · 훅] 링크로 이미 쓰던 길). 이 창은 '잠깐 들르는 창'이라 설정 화면을 여기 안 그린다 — 그 화면은 자기
//   사이드바가 있는 전폭 화면이다(880×620 안에 액자로 넣으면 두 사이드바가 겹친다).
//  권한 데이터(GET /api/ui/org)를 더 부르므로 **처음 펼 때** 그린다(머리말 ⚠ 규칙). 관리탭을 다녀왔으면 캐시를 쓴다.
const ADV_DESC: Record<string, string> = {
  'me-assets': '내 AI 세션이 사용하는 스킬과 훅을 켜고 끕니다.',
  'me-nodes': '내 노트북이나 서버를 라이블리에 연결하고, 그 컴퓨터에서 AI 세션을 엽니다.',
  'profile': '조직 이름, 게이트웨이 주소 등 기본 정보를 확인합니다.',
  'ui': '구성원에게 기본으로 표시할 화면(새 화면 또는 클래식 화면)을 정합니다.',
  'members': '조직 구성원을 확인하고 수정하며, 구성원을 팀으로 묶습니다.',
  'member-add': '새 구성원을 조직에 등록합니다.',
  'member-access': '구성원의 로그인 방법과, 구성원의 AI 세션이 실행되는 AI 계정, 그 계정에 연결한 Claude 커넥터를 쓸지 관리합니다.',
  'login-idp': '구성원이 회사 Google 계정이나 SSO 계정으로 로그인할 수 있게 설정합니다.',
  'tools': 'AI가 호출할 수 있는 도구를 관리합니다. 사내 API, 기본 제공 도구, 외부 도구 서버(MCP)가 포함됩니다.',
  'credentials': 'AI가 외부 서비스를 조직 공용 계정으로 사용할 수 있도록 로그인 정보를 저장합니다.',
  'agent-assets': '구성원의 AI 세션에 배포할 스킬, 서브에이전트, 커맨드, 훅을 관리합니다.',
  'automation': '정해진 시각에 자동으로 실행되는 작업과 상시 실행되는 에이전트를 관리합니다.',
  'preview-envs': '아직 배포하지 않은 화면을 운영 화면과 별도 주소로 열어 확인합니다.',
  'session-share': '구성원의 AI 세션 기록을 서버에 모아 다른 컴퓨터에서 이어 볼 수 있게 할지 정합니다.',
  'feed-targets': '위키 지식을 노션 같은 외부 도구로 내보냅니다.',
  'project-outbound': '프로젝트와 태스크의 변경 내용을 외부 협업 도구로 내보냅니다.',
  'db-sources': 'AI가 조회할 데이터베이스를 등록하고, 조회할 수 있는 테이블 범위를 정합니다.',
  'repos': '코드 레포(git)를 등록합니다. 도메인맵과 코드 작업은 이 레포를 기준으로 합니다.',
  'audit': '누가 언제 무엇을 했는지 확인합니다. 관리 설정 변경, DB 조회, AI 도구 호출 기록이 포함됩니다.',
  'storage': '메모리, PTY, 디스크 사용량을 확인하고, 사용량 알림 기준을 정합니다.',
  'logs': '게이트웨이 로그의 최대 보관 용량을 정합니다.',
  'app-archives': '앱이 더는 쓰지 않는 표와 앱 폴더를 옮겨 둔 보관을 보고 비우거나 되돌립니다.',
  'sessions': '이 서버에서 실행 중인 모든 AI 세션을 확인하고, 오래 사용하지 않은 AI 세션을 종료합니다.',
  'nodes': '조직에 연결된 모든 컴퓨터를 확인하고, 구성원이 함께 쓸 컴퓨터를 지정합니다.',
};
function advancedPane(close: () => void): { node: HTMLElement; init: () => void } {
  const host = el('div', { class: 'v2me-dir' }, skeleton('설정 목록을 불러오는 중'));
  const ai = el('div', { class: 'v2me-dir' });
  const node = pane('고급 설정',
    '조직 전체에 적용되는 설정과 운영 화면입니다. 항목을 선택하면 이 창이 닫히고 해당 설정 화면이 열립니다.',
    ai, host);
  node.classList.add('v2me-pane-wide');   // 행이 [이름 · 배지 · 설명 · ›] 한 줄이라 520px 에선 설명이 다 잘린다
  const paint = (groups: AdminDirGroup[]): void => {
    if (!groups.length) { host.replaceChildren(el('p', { class: 'prof-hint', text: '지금 권한으로 열 수 있는 설정 화면이 없습니다.' })); return; }
    const kids: HTMLElement[] = [];
    for (const g of groups) {
      kids.push(el('div', { class: 'v2me-more-k', text: g.label }));
      for (const s of g.items) {
        kids.push(moreLink('#/system/' + s.key, s.label, ADV_DESC[s.key] || '', close));
      }
    }
    host.replaceChildren(...kids);
  };
  const init = (): void => {
    ai.replaceChildren(aiAccountAdvanced((h) => headlessLoginPanel(h, () => { /* 이 칸은 상태를 보이지 않는다 */ }).pasteToken()));
    void loadAdmin()
      .then((data: any) => paint(adminDirectory(data)))
      .catch((e: any) => host.replaceChildren(errorNote(e, '설정 목록을 불러오지 못했습니다')));
  };
  return { node, init };
}

// ── 회원 탈퇴(#1876) — 이 창 안에서 끝난다 ──────────────────────────────────────
//  화면이 "무엇이 지워지고 무엇이 남는지" 를 **서버 판정 그대로** 먼저 말한다(실행과 같은 함수를 쓴다).
//  확인은 이메일 타이핑 — 되돌릴 수 없는 일의 방어는 버튼 한 번이 아니다.
function accountDeleteModal(): void {
  const head = el('div', { class: 'ov-head' }, el('h3', { text: '회원 탈퇴' }));
  const box = el('div', { class: 'ov-box', style: 'max-width:520px' }, head);
  const back = el('div', { class: 'ov-back' }, box);
  const close = () => back.remove();
  head.append(el('button', { class: 'btn btn-ghost btn-sm', text: '닫기', onclick: close }));
  back.addEventListener('click', (e: any) => { if (e.target === back) close(); });
  document.addEventListener('keydown', function esc(ev: any) { if (ev.key === 'Escape') { close(); document.removeEventListener('keydown', esc); } });

  const bodyEl = el('div', { style: 'margin-top:4px' }, el('p', { class: 'admin-hint', text: '확인하는 중입니다…' }));
  box.append(bodyEl);
  document.body.append(back);

  const listOf = (title: string, names: string[], tone: string) => el('div', { style: 'margin:10px 0' },
    el('p', { class: 'admin-hint', style: tone, text: title }),
    el('ul', { style: 'margin:4px 0 0; padding-left:18px; font-size:13.5px' },
      ...names.map((n) => el('li', { text: n }))));

  void (async () => {
    let plan: any;
    try { plan = await api('/api/ui/me/account-delete-plan'); }
    catch (e: any) {
      bodyEl.replaceChildren(el('p', { class: 'gate-error', text: (e && e.message) || '탈퇴 정보를 불러오지 못했습니다.' }));
      return;
    }
    // 막는 화면은 두 배포가 이유만 다르다 — 둘 다 '주인 없는 것을 남기지 않는다'가 근거다.
    const blocked = (title: string, names: string[], why: string) => {
      bodyEl.replaceChildren(
        names.length
          ? listOf(title, names, 'color:var(--danger-text,#b42318)')
          : el('p', { class: 'admin-hint', style: 'color:var(--danger-text,#b42318)', text: title }),
        el('p', { class: 'admin-hint' }, ...uiText(why)),
        el('div', { style: 'display:flex;justify-content:flex-end;margin-top:14px' },
          el('button', { type: 'button', class: 'btn btn-ghost', text: '닫기', onclick: close })));
    };

    const rows: any[] = [];

    if (plan.mode === 'selfhost') {
      // 셀프호스트 — '계정'이라는 상위 단위가 없다. 탈퇴 = 이 워크스페이스에서 내려오는 것.
      //  ⚠ 여기서 지워진다고 말하지 않는다. 실제로 지워지는 건 **들어올 수 있는 자격**이고,
      //   올린 자료·지식은 그대로 남는다. 화면이 과장하면 그것도 거짓말이다.
      if (plan.last_admin) {
        blocked('이 워크스페이스의 마지막 관리자라 지금은 탈퇴할 수 없습니다.', [],
          '다른 구성원에게 관리자 권한을 넘긴 뒤 다시 시도해 주세요. 관리자가 없으면 구성원 추가와 설정 변경을 할 수 있는 사람이 없습니다.');
        return;
      }
      rows.push(el('p', { class: 'admin-hint' },
        ...uiText('«' + (plan.workspace || '이 워크스페이스') + '» 워크스페이스에서 탈퇴합니다. 지금 열려 있는 화면과 CLI 로그인이 바로 끊기며, 비밀번호, Google, 기기 승인 중 어떤 방법으로도 다시 로그인할 수 없습니다.')));
      rows.push(el('p', { class: 'admin-hint' },
        ...uiText('올린 자료와 지식, 만든 프로젝트는 워크스페이스에 그대로 남습니다. 이것까지 삭제하려면 관리자에게 요청해 주세요.')));
      rows.push(el('p', { class: 'admin-hint' },
        ...uiText('다시 로그인하려면 관리자가 계정을 복구해야 합니다.')));
    } else {
      const blocking: string[] = plan.blocking_teams || [];
      const solo: string[] = plan.solo_workspaces || [];
      const left: string[] = plan.memberships || [];

      // 팀의 주인이면 막는다 — 주인 없는 팀을 남기지 않기 위해서다(넘기기는 아직 없다).
      if (blocking.length) {
        blocked('함께 쓰는 워크스페이스의 소유자라 지금은 탈퇴할 수 없습니다.', blocking,
          '이 워크스페이스를 다른 구성원에게 넘기거나 삭제한 뒤 다시 시도해 주세요. 소유자가 없는 워크스페이스에서는 구성원 추가와 설정 변경을 할 수 없습니다.');
        return;
      }
      rows.push(solo.length
        ? listOf('아래 워크스페이스는 함께 삭제됩니다. 워크스페이스 안의 자료와 AI 세션 기록도 모두 삭제됩니다.', solo, 'color:var(--danger-text,#b42318)')
        : el('p', { class: 'admin-hint', text: '함께 삭제되는 워크스페이스는 없습니다.' }));
      if (left.length) rows.push(listOf('아래 워크스페이스에서는 탈퇴만 합니다. 이 워크스페이스에 올린 자료와 지식은 삭제되지 않고 남습니다.', left, ''));
      rows.push(el('p', { class: 'admin-hint' }, ...uiText('삭제된 워크스페이스의 파일은 복구에 대비해 30일 동안 보관한 뒤 삭제합니다. 더 빨리 삭제해야 하면 운영팀에 요청해 주세요.')));
    }

    const input = el('input', { type: 'text', autocomplete: 'off', style: 'width:100%;margin-top:6px',
      placeholder: '탈퇴하려면 이메일 주소를 똑같이 입력하세요: ' + (plan.email || '') });
    const err = el('p', { class: 'gate-error', hidden: true, style: 'margin:8px 0 0' });
    const go = el('button', { class: 'btn btn-danger', type: 'submit', text: '탈퇴하기' });
    const form = el('form', { style: 'margin:0' }, ...rows, input, err,
      el('p', { class: 'admin-hint', style: 'margin-top:8px' }, ...uiText(plan.mode === 'selfhost'
        ? '탈퇴는 직접 되돌릴 수 없습니다.'
        : '탈퇴는 되돌릴 수 없습니다. 같은 이메일로 다시 가입할 수 있지만, 이전 워크스페이스와 데이터는 복구되지 않습니다.')),
      el('div', { style: 'display:flex;gap:8px;justify-content:flex-end;margin-top:16px' },
        el('button', { type: 'button', class: 'btn btn-ghost', text: '취소', onclick: close }), go));

    form.addEventListener('submit', async (ev: any) => {
      ev.preventDefault();
      (err as any).hidden = true;
      (go as any).disabled = true;
      try {
        await api('/api/ui/me/account-delete', { method: 'POST', body: JSON.stringify({ confirm: input.value }) });
      } catch (e: any) {
        (go as any).disabled = false;
        err.textContent = (e && e.message) || '탈퇴에 실패했습니다.';
        (err as any).hidden = false;
        return;
      }
      // 계정이 사라졌으므로 이 화면에 더 머물 이유가 없다 — 곧바로 내보낸다.
      bodyEl.replaceChildren(el('p', { class: 'admin-hint', text: '탈퇴했습니다. 로그아웃합니다.' }));
      setTimeout(() => logout(undefined, { accountGone: true }), 1200);
    });
    bodyEl.replaceChildren(form);
  })();
}
