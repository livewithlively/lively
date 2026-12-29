// 외부 앱 [허용] 뒤 돌아온 탭 — 라이블리 로그인이 없을 때의 결과 한 장(#5965).
//
//  CP 의 OAuth 중계는 [허용] 뒤 테넌트로 `/ui/?<앱>=ok#/connect/<앱>`(실패면 `?<앱>_error=<사유>`)를 돌려준다.
//  로그인돼 있는 탭이면 새 셸(v2/main.ts bootV2)이 결과 화면을 그린다. 그런데 데스크톱 앱의 AI 브라우저처럼
//  라이블리 세션이 없는 탭이면 게이트가 CP 로그인(`…/login?to=…`)으로 튕겨, 연결은 끝났는데 사람 눈엔
//  «로그인하라» 가 남았다. 그 탭에만 로그인 없이 결과 한 장을 보인다.
//
//  ★ 좁은 예외다 — 아래 앱들의 결과 표지(`<앱>=ok` · `<앱>_error=`)가 주소에 있을 때만. 이 화면은 아무것도
//   불러오지 않고(API 없음) 주소의 표지만 글자로 옮긴다. 실패 사유는 textContent 로만 넣고 120자에서 자른다.
//  ⚠ import 없는 순수 모듈 — 노드 테스트가 이 파일을 그대로 실어 잰다(src/auth/web-relay-landing.test.ts).

export interface RelayReturn { app: string; label: string; ok: boolean; err: string; team?: true }

/**
 * 팀 온보딩(lvly.io/team)에서 [허용] 하고 온 탭의 표지(`relay_team=1`) — 계정 서버가 돌려보내는 주소에 붙인다. 있을 때만 팀용 결과 화면이고, 없으면 일반 화면이다.
 *  보이는 글과 그림만 가른다. 결과를 읽는 규칙은 같다.
 */
export const RELAY_TEAM_PARAM = 'relay_team';
export const relayTeamOf = (q: URLSearchParams): boolean => q.get(RELAY_TEAM_PARAM) === '1';

/** CP 중계가 돌려보내는 앱(lvly-cloud control 의 *-relay) — 표지 이름과 화면 이름. */
export const RELAY_RETURN_APPS: ReadonlyArray<readonly [string, string]> = [
  ['slack', '슬랙'], ['notion', '노션'], ['outlook', '아웃룩'], ['onedrive', '원드라이브'], ['dropbox', '드롭박스'],
  ['google', '구글'], ['github', '깃허브'], ['linear', '리니어'],
  ['slack_agent', '슬랙 리브'],   // #6668 리브 슬랙 앱 설치(자료 연결 앱 'slack' 과 다른 앱)
];

const ERR_MAX = 120;

/** 주소의 쿼리에서 중계 결과 표지를 읽는다. 없으면 null — 그때는 종전 게이트 그대로다. */
export function relayReturnOf(search: string): RelayReturn | null {
  let q: URLSearchParams;
  try { q = new URLSearchParams(search); } catch { return null; }
  const team = relayTeamOf(q) ? { team: true as const } : {};
  for (const [app, label] of RELAY_RETURN_APPS) {
    const err = q.get(`${app}_error`);
    if (err != null) return { app, label, ok: false, err: err.trim().slice(0, ERR_MAX), ...team };
    if (q.get(app) === 'ok') return { app, label, ok: true, err: '', ...team };
  }
  return null;
}

/** 결과 한 장의 글 — 짧게. 다음 한 걸음은 라이블리 앱으로 돌아가는 것 하나뿐이다. */
export function relayLandingCopy(r: RelayReturn): { title: string; sub: string; err: string } {
  if (!r.team) return { title: r.ok ? `${r.label} 연결이 끝났어요` : `${r.label} 연결을 마치지 못했어요`, sub: '라이블리 앱으로 돌아가세요', err: r.ok ? '' : r.err };
  return {
    title: r.ok ? `${r.label} 연결을 마쳤어요` : `${r.label} 연결을 마치지 못했어요`,
    sub: r.ok ? '앱으로 돌아가면 다음 단계로 이어져요.' : '앱으로 돌아가 다시 시도해 주세요.',
    err: r.ok ? '' : r.err,
  };
}

const MARK_OK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M6 12.500l4 4L18 8"/></svg>';

const PLAIN_OK = '<svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.2 4.2L19 7"/></svg>';
const PLAIN_ERR = '<svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 6.5v7"/><path d="M12 17.5v.01"/></svg>';

/** 결과 그림 — 성공은 체크 · 실패는 느낌표. 팀 온보딩은 리브 얼굴에 그 표식을 단다. 그림이라 화면 읽기 프로그램엔 숨기고 제목이 결과를 말한다. 로그인된 탭의 결과 화면(v2/main.ts)도 이것을 쓴다. */
export function relayMark(doc: Document, ok: boolean, team: boolean): HTMLElement {
  if (!team) {
    const m = doc.createElement('div'); m.className = 'v2-relay-mark' + (ok ? '' : ' is-err');
    m.setAttribute('aria-hidden', 'true');
    m.innerHTML = ok ? PLAIN_OK : PLAIN_ERR;   // 고정 그림 — 주소의 값은 여기 들어가지 않는다
    return m;
  }
  const box = doc.createElement('div'); box.className = 'v2-relay-face' + (ok ? '' : ' is-err');
  box.setAttribute('aria-hidden', 'true');
  //  (#6783 · 원준 2026-12-25 «실패했는데 왜 좋아하면서 웃고 있어») 되지 않았으면 처진 눈썹의 리브가 선다. 표정이 말하니 느낌표를 덧붙이지 않는다.
  const img = doc.createElement('img'); img.setAttribute('src', ok ? 'media/liv-mascot.webp' : 'media/liv-sad.webp'); img.setAttribute('alt', '');
  if (!ok) { box.append(img); return box; }
  const mark = doc.createElement('span');
  mark.innerHTML = MARK_OK;   // 고정 그림 — 주소의 값은 여기 들어가지 않는다
  box.append(img, mark);
  return box;
}

/**
 * (#6911) 이 화면을 준 서버의 데스크톱 앱 스킴 — QA 워크스페이스(`*.qa.lvly.io`)는 QA 앱(`lively-qa`), 그 밖은 운영 앱(`lively`).
 *  로그인이 없는 탭에도 서는 화면이라 서버(app-gate 의 scheme)에 묻지 못한다. 주소의 쿼리로 받으면 남이 바꿀 수 있어 호스트로만 정한다.
 */
export function relayAppScheme(hostname: string): string {
  const h = hostname.toLowerCase();
  return h === 'qa.lvly.io' || h.endsWith('.qa.lvly.io') ? 'lively-qa' : 'lively';
}

/** (#6748) 팀 온보딩에서 [허용] 한 사람이 앱으로 돌아가는 단추 — 온보딩을 하던 그 앱을 연다(앱은 보던 화면 그대로 앞으로 온다). */
export function appOpenLink(doc: Document): HTMLElement {
  const a = doc.createElement('a');
  a.className = 'btn btn-primary v2-relay-close';
  a.setAttribute('href', `${relayAppScheme(doc.location?.hostname ?? '')}://open`); a.textContent = '앱으로 돌아가기';
  return a;
}

/** 로그인 게이트 대신 결과 한 장을 그린다(새 셸의 결과 화면과 같은 틀 · 40-v2.css .v2-relay-*). */
export function renderPublicRelayLanding(doc: Document, r: RelayReturn): void {
  const c = relayLandingCopy(r);
  const gate = doc.getElementById('gate'); if (gate) gate.hidden = true;
  const app = doc.getElementById('app');
  const root = doc.getElementById('v2-root');
  if (!app || !root) return;
  doc.body.dataset.ui = 'v2';   // 클래식 크롬(상단바 · 푸터)을 걷는다 — 새 셸과 같은 스위치
  const node = (tag: string, cls: string, text?: string): HTMLElement => {
    const n = doc.createElement(tag); n.className = cls; if (text != null) n.textContent = text; return n;
  };
  const card = node('div', r.team ? 'v2-relay-card v2-relay-liv' : 'v2-relay-card');
  card.setAttribute('role', 'status');
  card.append(relayMark(doc, r.ok, r.team === true), node('h1', 'v2-relay-title', c.title), node('p', 'v2-relay-sub', c.sub));
  if (c.err) card.append(node('p', 'v2-relay-err', c.err));
  if (r.team) card.append(appOpenLink(doc));
  const page = node('div', 'v2-relay-page');
  page.append(card);
  root.className = 'v2-relay-landing';
  root.replaceChildren(page);
  root.hidden = false;
  app.hidden = false;
  doc.title = c.title;
  //  같은 브라우저의 원래 탭이 로그인돼 있으면 «연결됨» 으로 바로 바뀌게 — 새 셸의 결과 화면과 같은 신호.
  if (r.ok) { try { const bc = new BroadcastChannel('lively-connect'); bc.postMessage({ app: r.app, ok: true }); bc.close(); } catch { /* 미지원 */ } }
}
