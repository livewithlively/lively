// core.ts — 토큰 게이트 + **배럴**(#1313 R28·R29a·R29b). 실체 로직은 web/lib/* 로 전부 내려갔다.
//
// Lively Context 웹 UI — 프레임워크 없는 해시 라우팅 SPA-lite.
// 보안 규칙: 모든 데이터 텍스트는 textContent/createElement 만 사용(innerHTML 에 데이터 주입 금지 —
// discord/notion 본문 XSS 방어). 토큰은 localStorage 에만, 절대 로그/URL 에 싣지 않는다.
//
// IA(2026-06-24): 지식을 두 직교축 injection(always 항상주입 / recalled 검색소환) × provenance(authored 저작 / observed 외부미러)
//  으로 분류해 비개발자가 조회·편집·핀. 주요 화면:
//   · 지식(#/knowledge) — 분류축 + 📌 인덱스(핀 전용 뷰) + 통계·검토. 좌 카테고리 사이드바 + 검색/필터 목록.
//   · 지식 상세(#/k/<name>)      — 전문(markdown) + 메타 + 연결 카테고리 + 편집·핀·삭제. (생성=목록 '+ 추가')
//   · 프로젝트(#/projects2) · 도메인 맵(#/domainmap) · 관리(#/system) · 가이드(#/learn) · 휴지통(#/trash) · 터미널(#/terminal).
//
// ── 이 파일이 하는 일은 둘뿐이다 ──────────────────────────────────────────────
//  ① 토큰 게이트(showGate/hideGate/logout) — 앱 셸의 로그인 경계. 정적 index.html 의 #gate/#app 을 직접 다룬다.
//  ② 배럴 — web/lib/* 의 공용 심볼을 한 이름공간으로 재수출한다. 49개 소비 파일이 종전대로 './core.js' 에서
//     받게 해 이동 리팩토링(R28·R29a·R29b)이 호출부 import 문을 한 줄도 건드리지 않게 하는 **계약**이다.
//  ⚠ 여기에 새 로직을 추가하지 마라 — 소관 lib/ 모듈에 두고 아래 재수출 목록에만 이름을 더한다.
//     (의존 방향은 core → lib 단방향. lib 가 core 를 import 하면 순환이며 check-imports 가 막는다.)
'use strict';

// 토큰·API 베이스·fetch 는 leaf 모듈 web/lib/net.ts 소관(R29a). 401 처리기 배선은 main.ts 최상단(setUnauthorizedHandler).
import { cacheClear } from './lib/idb-cache.js';   // #4865 — 로그아웃 때 화면 보관함(지난 판)도 비운다
import { TOKEN_KEY, apiUrl } from './lib/net.js';
import { state } from './lib/state.js';
import { el } from './lib/dom.js';   // spin12() 가 쓴다(아래 배럴로도 다시 내보낸다)
import { logoutRedirectTarget, ssoLogoutTarget } from './lib/logout-target.js';   // #2536 — 매니지드 로그아웃은 CP 세션까지 끝내야 한다

// ── 매니지드 배포의 CP 주소(auth-config.login_redirect_url) — 없으면(셀프호스팅) null, 같은 호스트면 null(자기에게 튕기는 루프 방지).
//  1회만 조회·캐시. 게이트(자동 SSO 재입장)와 로그아웃(CP 세션까지 끝내기, #2536)이 **같은 값**을 본다 — 두 자리가 따로 물으면 갈린다.
let loginRedirectP: Promise<string | null> | null = null;
function loginRedirectUrl(): Promise<string | null> {
  if (!loginRedirectP) {
    loginRedirectP = fetch('/api/ui/auth-config').then((r) => r.ok ? r.json() : null).then((c) => {
      const u = c && typeof c.login_redirect_url === 'string' ? c.login_redirect_url : '';
      if (!u) return null;
      const target = new URL(u, location.href);
      return target.host === location.host ? null : target.toString();
    }).catch(() => null);
  }
  return loginRedirectP;
}
// 페이지가 뜰 때 한 번 미리 물어 둔다(#5009). 로그아웃 순간에야 물으면, 탈퇴가 이 워크스페이스를 지운 직후라
//  그 물음이 404 를 받고 null → 매니지드인데 셀프호스팅 게이트(«로그아웃되었습니다»)가 죽은 주소 위에 남는다.
//  그 화면엔 들어갈 길도 가입할 길도 없다 — CP 로그인 화면이 그 둘을 갖고 있다.
void loginRedirectUrl();

// ── 토큰 게이트 ──
let gateRedirectChecked = false;
function showGate(message?: any) {
  // 매니지드 배포: 이 화면 대신 CP 로 — 자체 로그인은 셀프호스팅용이라 여기선 막다른 길이다(#1437).
  //  실패·null 이면 종전 게이트 그대로(셀프호스팅 무영향). 1회만.
  if (!gateRedirectChecked) {
    gateRedirectChecked = true;
    void loginRedirectUrl().then((u) => {
      if (!u) return;
      const target = new URL(u);
      // 돌아올 자리를 함께 보낸다(#1771) — CLI/데스크톱 디바이스 승인(#/activate?code=…)처럼 **해시에 상태가 있는**
      //  화면에서 게이트를 만나면, CP 로 튕기는 순간 그 해시가 사라져 승인 화면으로 못 돌아온다.
      //  CP 는 이 값의 호스트가 자기 테넌트 도메인인지 검증하고 SSO 입장 뒤 같은 자리로 돌려보낸다(열린 리다이렉트 아님).
      //  구 CP 는 모르는 쿼리를 무시하므로 붙여도 무해하다.
      target.searchParams.set('to', location.href);
      location.replace(target.toString());
    });
  }
  document.getElementById('app')!.hidden = true;
  const gate = document.getElementById('gate')!;
  gate.hidden = false;
  const err = document.getElementById('gate-error')!;
  if (message) { err.textContent = message; err.hidden = false; }
  document.getElementById('gate-input')!.focus();
}
function hideGate() {
  document.getElementById('gate')!.hidden = true;
  document.getElementById('app')!.hidden = false;
}

// ── 로그아웃 — 세션 회수 + 로컬 토큰 제거 → 게이트. (헤더 버튼·강제 비번변경 모달 공용) ──
// opts.accountGone(#5009) — 탈퇴 직후: 돌아올 자리(지워진 워크스페이스)를 CP 에 들려 보내지 않는다.
async function logout(message?: any, opts?: { accountGone?: boolean }) {
  // 데스크톱 앱 안(#1541 web-shell)이면 이 PC 의 로그인(CLI 토큰)도 함께 끝낸다 — 앱은 창을 열 때마다 그 토큰을 넣어 주므로,
  //  여기서 localStorage 만 지우면 다음 창 열기에서 도로 로그인돼 '로그아웃이 안 된다' 로 보인다. 브라우저에선 없는 다리라 그대로 지나간다.
  const desk = (window as any).livelyDesktop;
  if (desk && typeof desk.logout === 'function') { try { await desk.logout(); } catch (_) { /* 앱 쪽 실패는 아래 웹 로그아웃을 막지 않는다 */ } }
  let ssoDoor: string | null = null;
  try {
    const r = await fetch(apiUrl('/api/ui/logout'), { method: 'POST' });
    ssoDoor = ssoLogoutTarget(await r.json().catch(() => null));
  } catch (_) { /* noop */ }
  localStorage.removeItem(TOKEN_KEY);
  await cacheClear();   // #4865 — 화면이 먼저 그리던 «지난 판»(프로젝트 목록 · 세션)도 같이 비운다
  state.me = null;
  const lb = document.getElementById('logout-btn'); if (lb) (lb as any).hidden = true;
  // SSO 로 로그인한 세션이면 서버가 IdP 로그아웃 문을 준다 — 거기로 최상위 이동해야 IdP 세션까지 끝난다.
  //  데스크톱 앱 창은 건너뛴다: 앱은 다른 출처로 가는 이동을 시스템 브라우저로 넘겨서(desktop/main web-shell openTargetFor),
  //  앱 창의 IdP 세션은 그대로 둔 채 브라우저에 로그인해 있던 IdP 세션을 끊게 된다.
  if (ssoDoor && !desk) { location.replace(ssoDoor); return; }
  // 매니지드(#2536): 여기서 게이트를 띄우면 게이트가 CP 로 튕기고, CP 는 살아 있는 자기 세션으로 곧장 재입장시킨다 —
  //  «로그인 창 1~2초 뒤 자동 재로그인». 로그아웃은 CP 의 로그아웃 문으로 **최상위 이동**해 CP 세션까지 끝낸다
  //  (돌아올 자리 to 동봉 — 재로그인하면 같은 자리). 셀프호스팅·CP 없음·조회 실패면 종전 게이트.
  const door = logoutRedirectTarget(await loginRedirectUrl(), location.href, opts?.accountGone ? null : location.href);
  if (door) { location.replace(door); return; }
  showGate(message || '로그아웃되었습니다.');
}

export { hideGate, logout, showGate };

// ── 배럴 재수출(호출부 무변경 계약) ─────────────────────────────────────────────
//  네트워크(R29a) — 토큰 키·API 베이스·인증 fetch.
export { TOKEN_KEY, api, apiUrl, appUrl, currentWorkspace, setCurrentWorkspace, wsKey } from './lib/net.js';
//  DOM 프리미티브 — el/sv 로만 화면을 짓는다(innerHTML 금지 불변식의 물리적 근거).
export { $view, applyReveal, el, interleave, reducedMotion, replaceKids, sv } from './lib/dom.js';
/** 12막대 스피너(.spin12 — 03-components.css, Emil 안 15). 크기는 px, 색은 놓인 자리의 글자색.
 *  cls — 자리 표시용 클래스(그 자리의 여백 · 멈춤 규칙과 시험이 이 이름으로 찾는다). */
export function spin12(size?: number, cls?: string): HTMLElement {
  const s: HTMLElement = el('span', { class: 'spin12' + (cls ? ' ' + cls : ''), 'aria-hidden': 'true', style: size ? `--size:${size}px` : null });
  for (let i = 0; i < 12; i++) s.append(el('i'));
  return s;
}
//  제자리 갱신이 스크롤을 옮기지 않게(#1635) — busy(비우는 동안 높이 예약) · keepSideScroll(사이드바 자체 스크롤).
export { busy, keepSideScroll } from './lib/inplace.js';
//  전역 상태 싱글턴 + 그 위의 판정 헬퍼.
export { featureOn, hasScope, markShellSwitch, navOn, setUiModeOverride, state, takeShellSwitch, uiMode, uiModeOverride, visAxisOn } from './lib/state.js';
//  시간·숫자 표기(core 소유분).
export { absTime, fmtNum, relTime } from './lib/format.js';
//  안내문 인라인 표기 → 화면 칩.
export { uiKeyCls, uiText } from './lib/uitext.js';
//  떠 있는 레이어(비모달) — 모달 다이얼로그는 web/ui-primitives.ts 소관.
export { anchoredPopover, closeOverlay, focusMovedIntoFrame, infoPop, openOverlay, toast, withTip } from './lib/overlay.js';
//  아바타 단일 소스(#473) — 사람 얼굴은 전부 이 한 경로로.
export { avatarColor, initials, loadPeopleAvatars, personDisplayName, personFace, profileAvatar, setPersonAvatar } from './lib/avatar.js';
export { personName, type NamedPerson } from './lib/person-name.js';   // 사람 이름 단일 판정(#1813)
//  사람 한 명 고르기(#4052) — 이름으로 찾아 고르는 드롭다운(값은 구성원 id).
export { loadPersonDirectory, personSelect, type PersonSelect } from './lib/person-select.js';
//  체크박스 드래그 범위 선택(#1140) — 모듈 전역 상태 + document 리스너 1회 등록.
export { initDragRangeSelect } from './lib/drag-select.js';
//  공용 위젯 + 백엔드 enum 1:1 라벨 상수.
export {
  ACTIVITY_TYPE_LABEL, ACTIVITY_TYPE_ORDER, LIFECYCLE_LABEL, REF_REL_LABEL, REVIEW_LABEL,
  VOCAB_CRUD_DEFAULT_REPO, cardHead, confidenceDot, errorNote, lifecycleDot, loadRepos, markSecretInput,
  memberCombo, pageHead, secretInput, secretRow, selectFilter, stat, usernameAnchor,
} from './lib/widgets.js';
//  마크다운 렌더러(R28) — 소비 15+ 파일이 종전대로 여기서 받는다.
export { renderCollection, renderInline, renderMarkdown, safeHref } from './lib/markdown.js';
