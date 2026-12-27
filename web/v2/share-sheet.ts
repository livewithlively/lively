// v2/share-sheet.ts — 휴대폰 공유 시트의 작은 홈 (#6565)
//
//  아이폰 공유 시트에서 «Lively» 를 고르면(iOS 공유 확장 ShareViewController) · 안드로이드 «공유» 에서 라이블리를 고르면(ShareActivity),
//  앱이 이 문서(`/ui/?share=1`)를 공유 창 안 웹뷰에 띄운다. 이 화면은 **홈의 시키는 칸 그것**(launch-composer.ts)만 담는다 —
//  프로젝트 · 선행 프로젝트 · 글 · 첨부 칩 · 실행 설정 · 보내기(펄스 점). 보내면 세션을 만들고 창을 닫는다. 앱을 열지 않는다.
//  칸을 새로 그리지 않는 까닭: 홈과 두 벌이 되면 한쪽만 고쳐진다(프로젝트 고르기 규칙 · 선행 잠금 · 첨부 좌표 · 실행 위치 확인).
//
//  앱과 주고받는 것(iOS · 안드로이드가 같은 약속):
//   앱 → 문서  받은 것 { files: [{ id, name, size, type }], text, missed? } (missed = 앱이 받지 못한 파일 수) — iOS 는 문서 시작 때 window.__livelyShare 로 넣고,
//              안드로이드는 window.livelyShareAndroid.payload() 가 JSON 글로 돌려준다.
//              올리기 진행 · 결과는 window 의 'lively:share' 사건 — { id, pct } · { id, ok: true, body } · { id, ok: false, error }.
//   문서 → 앱  { op: 'upload', id, url } 그 파일을 이 주소로 올려라 · { op: 'cancel-upload', id } · { op: 'sent' } 보냈다(창을 닫는다)
//              · { op: 'close' } 그만둔다 · { op: 'ready' } 그렸다(앱이 로딩 표시를 걷는다 — 글꼴 · 그림을 다 받을 때까지 기다리지 않는다).
//  파일 바이트는 **앱이** 올린다 — 공유받은 파일은 앱 쪽 임시 폴더에 있고, 큰 동영상을 웹뷰로 옮기면 공유 창의 메모리 상한을 넘는다.
//  어디로 · 어떤 이름으로 올릴지는 첨부 모듈이 정한다(compose-attach external) — 홈 첨부와 같은 규칙 한 곳.
import { api, el, toast } from '../core.js';
import { OPEN_ROUTE } from '../lib/open-route.js';
import { orderProjects } from '../lib/proj-order.js';
import { launchComposer, type HomeDest } from './launch-composer.js';
import { spawnSession } from './quick-session.js';
import type { ComposerAttach, ExternalUpload } from './compose-attach.js';

/** 이 문서가 공유 창 안에 떠 있다 — 셸(사이드바 · 탭 · 맨 윗줄)을 세우지 않고 이 화면 한 장만 그린다. */
export const SHARE_SHEET = new URLSearchParams(location.search).get('share') === '1';

export interface ShareFile { id: string; name: string; size: number; type: string }
export interface SharePayload { files: ShareFile[]; text: string; missed: number }
type ShareMsg =
  | { op: 'upload'; id: string; url: string }
  | { op: 'cancel-upload'; id: string }
  | { op: 'ready' }
  | { op: 'sent' }
  | { op: 'close' };

/** 앱에 한 마디 — iOS 는 메시지 처리기(livelyShare), 안드로이드는 JS 다리(livelyShareAndroid). 앱 밖이면 false. */
function post(msg: ShareMsg): boolean {
  const w = window as any;
  try {
    const ios = w.webkit && w.webkit.messageHandlers && w.webkit.messageHandlers.livelyShare;
    if (ios) { ios.postMessage(msg); return true; }
    const android = w.livelyShareAndroid;
    if (android && typeof android.post === 'function') { android.post(JSON.stringify(msg)); return true; }
  } catch (_) { /* 앱 밖에서 연 문서 */ }
  return false;
}

/** 앱이 넘긴 것을 읽는다 — 모양이 틀린 항목은 버린다(이 값은 앱이 만든 것이지만 받는 쪽이 모양을 지킨다). */
export function readSharePayload(raw: unknown): SharePayload {
  const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const files = (Array.isArray(r.files) ? r.files : [])
    .filter((f): f is Record<string, unknown> => !!f && typeof f === 'object' && typeof (f as any).id === 'string' && typeof (f as any).name === 'string')
    .map((f) => ({ id: String(f.id), name: String(f.name), size: Math.max(0, Number(f.size) || 0), type: typeof f.type === 'string' ? f.type : '' }));
  return { files, text: typeof r.text === 'string' ? r.text : '', missed: Math.max(0, Math.trunc(Number(r.missed)) || 0) };
}

function payload(): SharePayload {
  const w = window as any;
  let raw: unknown = w.__livelyShare;
  if (!raw && w.livelyShareAndroid && typeof w.livelyShareAndroid.payload === 'function') {
    try { raw = JSON.parse(String(w.livelyShareAndroid.payload() || '{}')); } catch (_) { raw = null; }
  }
  return readSharePayload(raw);
}

/** 프로젝트 칸의 후보 — 홈과 같은 비교 규칙(lib/proj-order.ts: 안 끝난 것 먼저 · 최근 것 먼저, 보관 · 버린 것 제외). 세션 목록은 받지 않아(공유 창은 짧게 산다)
 *  «최근» 은 프로젝트를 고친 때로만 잰다 — 방금 세션만 돌린 프로젝트는 홈보다 아래에 설 수 있다. */
async function loadDests(): Promise<HomeDest[]> {
  try {
    const d: any = await api('/api/ui/v6/projects?slim=1');
    return orderProjects<HomeDest['proj']>(Array.isArray(d && d.projects) ? d.projects : []);
  } catch (_) { return []; }
}

/** 받은 파일마다 칩을 세우고 앱에 올리기를 맡긴다. 진행 · 결과는 앱이 'lively:share' 사건으로 알려 온다. */
function wireUploads(att: ComposerAttach, files: ShareFile[]): void {
  const handles = new Map<string, ExternalUpload>();
  window.addEventListener('lively:share', (ev) => {
    const d = (ev as CustomEvent).detail || {};
    const id = String(d.id || '');
    const h = handles.get(id); if (!h) return;
    if (typeof d.pct === 'number') { h.progress(d.pct); return; }
    handles.delete(id);
    if (d.ok) h.done(d.body || null); else h.fail(String(d.error || '올리지 못했어요'));
  });
  for (const f of files) {
    const h = att.external(f, {
      //  첨부 모듈이 주는 주소는 상대 경로일 수 있다 — 앱은 문서 밖에서 부르므로 절대 주소로 넘긴다.
      start: (url) => { post({ op: 'upload', id: f.id, url: new URL(url, location.href).href }); },
      cancel: () => { handles.delete(f.id); post({ op: 'cancel-upload', id: f.id }); },
    });
    if (h) handles.set(f.id, h);
  }
}

/**
 * 다른 화면을 열어 달라는 부탁(ctx-registry requestOpenRoute)을 받는다 — 셸이 없는 이 한 장에서는 받는 곳이 없어 말없이 사라졌다.
 *  지금 오는 것은 보내기 직전 «중앙 컴퓨터에 로그인이 필요해요» 창의 [중앙 컴퓨터에 로그인] 이다. 쓰던 글 · 첨부는 그대로 두고 앱에서 하라고 말한다.
 */
function wireOpenRoute(): void {
  window.addEventListener('message', (ev) => {
    if (ev.source !== window || ev.origin !== location.origin) return;
    const m = ev.data as { type?: unknown; href?: unknown } | null;
    if (!m || m.type !== OPEN_ROUTE || typeof m.href !== 'string') return;
    toast(m.href.startsWith('#/connect') ? '로그인은 라이블리 앱에서 할 수 있어요. 라이블리 앱을 열어 로그인한 뒤 다시 공유해 주세요.' : '그 화면은 라이블리 앱을 열어 봐 주세요.', true);
  });
}

const CHECK_SVG = '<svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>';

/** 이 한 장이 설 자리를 드러낸다 — 로그인이 풀린 첫 응답(401)은 셸이 서기 전에 온다. 그때 #app 은 아직 감춰져 있어, 안 열면 안내가 보이지 않는다. */
function stage(root: HTMLElement): void {
  const app = document.getElementById('app');
  if (app) app.hidden = false;
  document.body.dataset.ui = 'v2';
  root.hidden = false;
  root.className = 'v2-share-root';
}

/** 결과 한 장 — 보냈다 · 로그인이 풀렸다. 앱 안이면 앱이 곧 창을 닫는다. */
function notice(root: HTMLElement, o: { ok: boolean; title: string; sub: string; sessionId?: string }): void {
  const mark = el('div', { class: 'v2-relay-mark' + (o.ok ? '' : ' is-err'), 'aria-hidden': 'true' });
  mark.innerHTML = o.ok ? CHECK_SVG : '<svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 6.5v7"/><path d="M12 17.5v.01"/></svg>';
  const closeBtn = el('button', { type: 'button', class: 'btn btn-primary v2-relay-close', text: '닫기', onclick: () => { post({ op: 'close' }); } });
  stage(root);
  root.replaceChildren(el('div', { class: 'v2-relay-page v2-share-notice' },
    el('div', { class: 'v2-relay-card', role: 'status' },
      mark,
      el('h1', { class: 'v2-relay-title', text: o.title }),
      el('p', { class: 'v2-relay-sub', text: o.sub }),
      //  앱 밖(보통 브라우저)에서 이 주소를 연 경우 — 창을 닫아 줄 앱이 없으니 만든 세션으로 갈 길을 준다.
      o.sessionId ? el('a', { class: 'v2-relay-alt', href: location.pathname + '#/s/' + encodeURIComponent(o.sessionId), text: '세션 보기' }) : null,
      o.ok ? null : closeBtn)));
}

/** 로그인이 풀렸다(401 · 신원 없음) — 공유 창 안에서는 로그인을 할 수 없다(구글 로그인은 앱 안 웹뷰를 막는다). 앱에서 하도록 말한다. */
export function renderShareSignedOut(): void {
  const root = document.getElementById('v2-root') || document.body;
  notice(root, { ok: false, title: '라이블리 로그인이 필요해요', sub: '라이블리 앱을 한 번 열어 로그인한 뒤 다시 공유해 주세요.' });
  post({ op: 'ready' });
}

/** 워크스페이스가 답하지 않는다 — 전체 화면이라면 로그인 문에 까닭이 뜨지만, 여기에는 그 문이 없다. */
export function renderShareOffline(): void {
  const root = document.getElementById('v2-root') || document.body;
  notice(root, { ok: false, title: '라이블리에 연결하지 못했어요', sub: '인터넷 연결을 확인한 뒤 다시 공유해 주세요.' });
  post({ op: 'ready' });
}

/** 공유 창 한 장을 그린다 — bootV2 가 셸 대신 부른다. */
export function renderShareSheet(root: HTMLElement): void {
  const p = payload();
  const dests: HomeDest[] = [];   // 칸은 먼저 서고 후보는 도착하면 찬다(destBox 가 이 배열을 그릴 때마다 읽는다)
  const host = el('main', { class: 'v2-share' });
  stage(root);
  root.replaceChildren(host);
  const comp = launchComposer(host, {
    dests, text: p.text,
    open: async (text, opts) => {
      const made = await spawnSession(text, opts);
      if (!made) return false;   // 까닭은 spawnSession 이 이미 말했다 — 칸이 글을 되돌린다
      const inApp = post({ op: 'sent' });
      notice(root, { ok: true, title: '보냈어요', sub: '세션을 시작했어요. 끝나면 알림으로 알려 드릴게요.', ...(inApp ? {} : { sessionId: made.id }) });
      return true;
    },
  });
  const cancel = el('button', { class: 'v2-share-cancel', type: 'button', text: '취소', onclick: () => { post({ op: 'close' }); } });
  host.replaceChildren(el('section', { class: 'v2-home v2-home-launch v2-share-body', 'data-ctx-surface': 'share' },
    el('header', { class: 'v2-share-head' },
      cancel,
      el('h1', { class: 'v2-share-t', text: '라이블리에 보내기' }),
      el('span', { class: 'v2-share-sp', 'aria-hidden': 'true' })),
    comp.destWrap,
    comp.card));
  wireUploads(comp.att, p.files);
  wireOpenRoute();
  if (p.missed) toast(`파일 ${p.missed}개는 받지 못했어요. 파일이 휴대폰에 내려받아져 있는지 확인한 뒤 다시 공유해 주세요.`, true);
  void loadDests().then((rows) => { dests.push(...rows); });
  window.setTimeout(comp.settle, 30);
  post({ op: 'ready' });
}
