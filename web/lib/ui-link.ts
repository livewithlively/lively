// lib/ui-link.ts — AI 가 준 **우리 화면 링크**(같은 게이트웨이의 `/ui/#/…`) 가운데 곁칸에서 열 것을 가린다(#5583).
//
//  원준 2026-11-22 «자료를 링크로 줄 때 새 탭에서 열려서 세션이랑 한 번에 보기 힘듦 — 경로로 주는 것 눌렀을 때처럼 곁칸에서 보이게».
//   · 파일 경로(`/…/project/<번호>/a.md`)는 #4562 부터 곁칸 [자료] + 뷰어 탭으로 열렸다.
//   · 같은 파일을 **링크**(`<게이트웨이>/ui/#/f?root=shared&path=project%2F<번호>%2Fa.md` — file_url 이 주는 꼴)로 주면
//     #4083 의 «우리 화면 링크 = 브라우저 새 탭» 규칙을 타 새 탭으로 열렸다. 대화창에선 셸 해시가 바뀌어 셸 탭이 하나 늘었다.
//  그래서 링크가 가리키는 것이 **자료**(파일 보기 `#/f` · 지식 `#/k/`)면 곁칸으로 보낸다. 그 밖의 우리 화면(프로젝트·세션·관리 …)은
//   종전 규칙 그대로다 — 그건 «보면서 말할 자료» 가 아니라 «옮겨 갈 화면» 이다.
//
//  돌려주는 것:
//   · file — 프로젝트 자료의 **파일**. 경로 링크와 같은 길로 연다([자료] 탭 + 뷰어 탭). 이 곁칸의 프로젝트가 아니면 url 로 웹 칸에.
//   · web  — 그 밖의 자료 보기(폴더 · 공유 폴더 · 개인 · 앱 폴더)와 지식 문서. 곁칸 웹 칸에 그 화면을 싣는다(우리 화면이라 ?embed=1).
//
//  ⚠ 단독 터미널 번들은 의존 0 이라 이 파일을 못 싣는다 — web/standalone/ui-link.ts 가 **사본**이다.
//   scripts/ui-pane-link.test.mjs 가 두 사본을 같은 표로 돌린다 — 한쪽만 고치지 마라.

export type UiPaneLink =
  | { kind: 'file'; path: string; url: string }
  | { kind: 'web'; url: string }
  //  #5650 대화창 답 글 속 **파일 경로**(lib/chat-links) — 터미널 경로 알림(lively:open-file-in-pane)과 같은 실림새(path·target·cands·sid).
  | { kind: 'path'; url: string; path: string; target: unknown; cands: Array<{ path: string; target: unknown }>; sid: string };

/** 대화창 → 곁칸 알림(같은 문서 안 — 터미널은 iframe 이라 postMessage 를 쓴다). detail = { link: UiPaneLink, handled: false } — 받은 곁칸이 handled 를 켠다. */
export const PANE_LINK_EVENT = 'lively:pane-link';

/** 파일 이름 끝 — 확장자(글자로 시작, 10자 이내). 터미널 경로 링크(pathLinkTarget)와 같은 규칙. */
const FILE_END = /\.[A-Za-z][A-Za-z0-9]{0,9}$/;

/** href(절대·상대 모두) → 곁칸에서 열 것. here = 이 문서의 주소(셸 `/ui/` · 터미널 `/ui/terminal.html`). 곁칸 몫이 아니면 null. */
export function uiPaneLink(href: string, here: string): UiPaneLink | null {
  let u: URL, h: URL;
  try { u = new URL(String(href || ''), here); h = new URL(here); } catch (_) { return null; }
  if (u.origin !== h.origin) return null;
  //  우리 화면 = 이 문서와 같은 폴더(`/ui/`)의 첫 페이지 — 터미널 문서(`/ui/terminal.html`)에서도 셸(`/ui/`)을 가리킨다.
  const dir = h.pathname.replace(/[^/]*$/, '');
  if (u.pathname !== dir && u.pathname !== dir + 'index.html') return null;
  const m = /^#\/([^?#]*)(?:\?([^#]*))?/.exec(u.hash);
  if (!m) return null;
  const seg = m[1];
  if (seg === 'f') {
    const q = new URLSearchParams(m[2] || '');
    const root = q.get('root') || '', path = (q.get('path') || '').replace(/^\/+/, '');
    if (!root) return null;
    const pm = root === 'shared' ? /^project\/(\d+)\/(.+)$/.exec(path) : null;
    const safe = !!pm && Number(pm[1]) > 0 && !pm[2].split('/').some((x) => x === '' || x === '.' || x === '..');
    if (pm && safe && FILE_END.test(pm[2])) return { kind: 'file', path: 'project/' + Number(pm[1]) + '/' + pm[2], url: u.href };
    return { kind: 'web', url: u.href };
  }
  if (/^k\/[^/]+/.test(seg)) return { kind: 'web', url: u.href };
  return null;
}

/**
 * 우리 화면 링크를 곁칸에서 **어디로** 열지 — 웹 칸에는 절대 싣지 않는다(원준 2026-12-06).
 *  «파일을 링크로 주는데 이거 누르면 우측 곁칸에 웹 브라우저에 내 앱이 또 뜨거든? 그럼 앱 안 앱이 뜸 … 반드시 자료나 지식이나 뭐 암튼
 *   그런식으로 곁칸에 띄우게». 종전엔 이 곁칸이 못 여는 자료(남의 프로젝트 파일 · 폴더 · 개인 · 공유 폴더)와 프로젝트 없는 화면의 지식이
 *   웹 칸에 `/ui/#/f…`·`/ui/#/k/…` 를 실었다 — 웹 칸 안에 라이블리가 통째로 한 겹 더 뜬다.
 *  돌려주는 것(null = 우리 화면이 아니다 — 부르는 쪽의 종전 길):
 *   · project-file — 이 곁칸 프로젝트의 파일 → [자료] + 뷰어 탭(경로 링크와 같은 길 · 고치기 됨).
 *   · file         — 그 밖의 파일(남의 프로젝트 · 공유 폴더 · 개인 · 앱 폴더) → 뷰어 탭이 그 자리를 직접 읽는다(보기 · 내려받기).
 *   · folder       — 이 곁칸 프로젝트의 폴더 → [자료] 칸을 그 폴더로.
 *   · knowledge    — 지식 문서 → [지식] 칸.
 *   · shell        — 그 밖의 우리 화면(프로젝트 · 세션 · 관리 · 다른 프로젝트 폴더 …) → 셸 안에서 옮겨 간다(곁칸 웹 칸 아님).
 *   · away         — 다른 워크스페이스의 라이블리 화면(같은 상위 도메인의 `/ui/`) → 새 창. 이 곁칸이 그 자리를 읽을 수 없다.
 *  미리보기(`/preview/<id>/ui/`)는 우리 화면이 아니라 **고치는 중인 화면**이라 여기 몫이 아니다(웹 칸에 싣는 게 맞다 — 2026-08-21).
 *  projectId = 이 곁칸의 프로젝트(없는 화면이면 0).
 */
export type OurLinkPlan =
  | { kind: 'project-file'; rel: string }
  | { kind: 'file'; root: string; path: string }
  | { kind: 'folder'; rel: string }
  | { kind: 'knowledge'; name: string }
  | { kind: 'shell'; hash: string }
  | { kind: 'away'; url: string };

/** 같은 상위 도메인의 다른 라이블리인가 — `a.app.lvly.io` ↔ `b.app.lvly.io` · `dev.lvly.io` ↔ `olddev.lvly.io`. localhost · 맨 도메인은 아니다. */
function siblingHost(a: string, b: string): boolean {
  const parent = (x: string): string => x.split('.').slice(1).join('.');
  const p = parent(b);
  return !!p && p.includes('.') && a !== b && parent(a) === p;
}

export function ourLinkPlan(href: string, here: string, projectId: number): OurLinkPlan | null {
  let u: URL, h: URL;
  try { u = new URL(String(href || ''), here); h = new URL(here); } catch (_) { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const dir = h.pathname.replace(/[^/]*$/, '');
  const isUi = (p: string, d: string): boolean => p === d || p === d + 'index.html';
  if (u.origin !== h.origin) {
    return siblingHost(u.hostname, h.hostname) && isUi(u.pathname, '/ui/') ? { kind: 'away', url: u.href } : null;
  }
  if (!isUi(u.pathname, dir)) return null;
  const m = /^#\/([^?#]*)(?:\?([^#]*))?/.exec(u.hash);
  if (!m) return { kind: 'shell', hash: u.hash && u.hash !== '#' ? u.hash : '#/' };
  const seg = m[1];
  if (seg === 'f') {
    const q = new URLSearchParams(m[2] || '');
    const root = q.get('root') || '', path = (q.get('path') || '').replace(/^\/+|\/+$/g, '');
    const parts = path ? path.split('/') : [];
    if (!/^[a-z]+$/.test(root) || parts.some((x) => x === '' || x === '.' || x === '..')) return { kind: 'shell', hash: u.hash };
    const isFile = parts.length > 0 && FILE_END.test(parts[parts.length - 1]);
    const pm = root === 'shared' ? /^project\/(\d+)(?:\/(.*))?$/.exec(path) : null;
    if (pm && projectId > 0 && Number(pm[1]) === projectId) {
      return isFile && pm[2] ? { kind: 'project-file', rel: pm[2] } : { kind: 'folder', rel: pm[2] || '' };
    }
    if (isFile) return { kind: 'file', root, path };
    return { kind: 'shell', hash: u.hash };
  }
  //  지식 이름 — lib/kn-links knNameOfHref 와 같은 규칙(이름 속 `/` 도 이름이다 · 인코딩이 깨졌으면 셸이 그 화면에서 답한다).
  const k = /^#\/k\/([^?#]+)/.exec(u.hash);
  if (k) {
    let name = '';
    try { name = decodeURIComponent(k[1]); } catch (_) { name = ''; }
    return name ? { kind: 'knowledge', name } : { kind: 'shell', hash: u.hash };
  }
  return { kind: 'shell', hash: u.hash };
}

/**
 * (#5699) 대화창의 **남의 사이트**·미리보기 링크 → 곁칸 웹 칸 후보. 터미널(linkOpenTarget)과 같은 규칙을 대화창에도 —
 *  원준 2026-11-22 «url 누르면 우측 곁칸 웹 브라우저에서». Codex 대화창(app-server)과 Claude 대화창이 같은 판정을 탄다.
 *  남의 사이트를 칸에 넣을 수 있나(데스크톱 앱의 webview)는 **곁칸이 정한다**(panes onPaneLink) — 못 넣으면 받지 않아 종전 이동 그대로.
 *  우리 화면(/ui/)은 여기 몫이 아니다 — 자료는 uiPaneLink, 그 밖은 «옮겨 갈 화면»(종전).
 */
export function webPaneLink(href: string, here: string): UiPaneLink | null {
  let u: URL, h: URL;
  try { u = new URL(String(href || ''), here); h = new URL(here); } catch (_) { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  if (u.origin !== h.origin) return { kind: 'web', url: u.href };
  return /\/preview\/[^/]+\//.test(u.pathname) ? { kind: 'web', url: u.href } : null;
}
