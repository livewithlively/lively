// lib/phone-save.ts — 휴대폰 앱에서 내려받기를 아이폰 공유 창 또는 안드로이드 저장 창으로 잇는다.
//
//  왜: 화면은 파일을 `<a download>` 를 눌러 내려보낸다. 아이폰 앱의 웹뷰(Capacitor)에는 그걸 받아 줄 코드가 없다 — blob 주소는
//   열 수 없는 바깥 주소로 보고 버리고, 서버 주소는 화면이 통째로 그 파일로 넘어간다. 그래서 어느 자리의 내려받기든 눌러도
//   아무 일이 없었다(원준 2026-12-27). 안드로이드 웹뷰는 파일 저장을 앱에 직접 부탁한다.
//
//  자리마다 고치지 않고 **누르는 순간 한 곳에서** 받는다 — 내려받기 자리가 열 곳이 넘고 붙은 앱(남이 만든 화면)에도 있다.
//   · 이 문서          document 의 click(캡처)에서 `a[download]` 를 받는다. 코드가 부른 a.click() 도 문서에 붙어 있으면 여기를 지난다.
//   · 같은 출처 액자    프로젝트 보드(?embed=1)는 이 모듈이, 터미널은 standalone/phone-save.ts이 바깥 화면에 넘긴다(SAVE_MSG).
//   · 붙은 앱 액자      SDK 런타임(v2/app-ui-runtime.ts)이 다리(ui/saveFile)로 넘긴다.
//  보통 브라우저 · 데스크톱 앱에서는 아무것도 하지 않는다.
//
//  공유 창은 사람이 누른 직후에만 열린다. 받는 데 오래 걸린 파일은 버리지 않고 [저장] 단추로 남긴다(누르면 바로 열린다).
import { el } from './dom.js';
import { toast } from './overlay.js';

import { forwardDownload, handlesDownloads, phonePlatform, phones, SAVE_MSG } from '../standalone/phone-platform.js';
export { isPhoneApp } from '../standalone/phone-platform.js';

const NAME_MAX = 60;   // 글자 하나가 많아야 4바이트다 — iOS 의 이름 한도(255바이트) 안에 든다

/** 저장할 이름 — 경로 · 제어 문자 · 글자 방향을 뒤집는 문자를 지우고, 길면 줄이되 확장자는 지킨다(iOS 는 확장자로 형식을 안다). */
export function phoneFileName(name: string): string {
  const s = String(name || '').replace(/[\\/:\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, '_').replace(/^[\s.]+|\s+$/g, '');
  if (!s) return 'download';
  const dot = s.lastIndexOf('.'), ext = dot > 0 && s.length - dot <= 12 ? s.slice(dot) : '';
  return Array.from(s.slice(0, s.length - ext.length)).slice(0, NAME_MAX).join('') + ext;
}

/** 이름을 안 적은 내려받기 — 서버가 준 이름, 없으면 주소의 끝 이름. */
function nameOf(res: Response, href: string): string {
  const cd = res.headers.get('Content-Disposition') || '';
  const m = /filename\*=UTF-8''([^;]+)/i.exec(cd), q = /filename="?([^";]+)"?/i.exec(cd);
  try { if (m) return decodeURIComponent(m[1]); if (q) return q[1]; return decodeURIComponent(new URL(href).pathname.split('/').pop() || ''); } catch { return ''; }
}

const HOLD_MS = 1500;            // 함께 누른 파일을 기다리는 한도 — 공유 창은 누른 뒤 몇 초 안에만 열린다
let ready: File[] = [];          // 다 받았고 아직 저장하지 않은 것
let coming = 0;                  // 여기서 받는 중인 것
let timer = 0, since = 0;
let card: HTMLElement | null = null;

type PhoneWindow = Window & { livelyApp?: { saveFile?: (file: File) => Promise<boolean> } };
type Destination = {
  single: boolean;
  send: (files: File[]) => Promise<boolean>;
};

function destination(): Destination | null {
  const platform = phonePlatform();
  if (!platform) return null;
  const single = phones[platform].filePicker === 'single';
  const save = (window as PhoneWindow).livelyApp?.saveFile;
  // 앱 업데이트 전에도 아이폰 공유 창과 기존 안드로이드 저장 창을 그대로 쓴다.
  if (single && save) return { single, send: ([file]) => save(file) };
  if (typeof navigator.share !== 'function') return null;
  return {
    single: false,
    async send(files) {
      if (files.length === 1 && save) return save(files[0]);
      await navigator.share({ files });
      return true;
    },
  };
}

/** 다 받은 파일을 사람에게 건넨다. */
export function savePhoneFile(name: string, blob: Blob): void {
  if (window.parent !== window) return forwardDownload(name, blob);
  const target = destination();
  if (!target) {
    toast('이 버전에는 파일 저장 기능이 없습니다. 앱을 업데이트하거나 브라우저에서 내려받아 주세요.', true);
    return;
  }
  ready.push(new File([blob], phoneFileName(name), { type: blob.type || 'application/octet-stream' }));
  if (target.single) { void offer(); return; }
  if (!timer) { since = Date.now(); timer = window.setTimeout(auto, 0); }
}

/** 함께 누른 파일이 아직 오는 중이면 잠깐 기다렸다가 한 번에 건넨다(내려받기 진행 줄 = projects/files-upload.ts 의 .dl-row). 큰 파일 하나가 다 받은 것을 붙잡지는 않는다. */
function auto(): void {
  timer = 0;
  if (!ready.length) return;
  if (Date.now() - since < HOLD_MS && (coming || document.querySelector('.dl-row:not(.dl-ready)'))) { timer = window.setTimeout(auto, 100); return; }
  void offer();
}

let saving = false;

/** 두 앱이 한 대기열을 쓴다. 저장 창이 떠 있는 동안 새로 받은 파일을 지우거나 창을 겹쳐 열지 않는다. */
async function offer(): Promise<void> {
  const target = destination();
  if (!target || !ready.length) return;
  if (saving) { if (!target.single) draw(true); return; }
  saving = true;
  const retry = !!card;
  draw(false);
  try {
    while (ready.length) {
      const files = target.single ? ready.slice(0, 1) : ready.slice();
      try {
        const done = await target.send(files);
        if (!done && (target.single || retry)) break;
        if (done && target.single) toast('파일을 저장했습니다. ' + files[0].name);
      } catch (e: any) {
        // 공유 창을 바로 열 수 없으면 사용자가 다시 누를 수 있게 둔다.
        if (e?.name === 'NotAllowedError' || e?.name === 'InvalidStateError' || (e?.name === 'AbortError' && retry)) break;
        if (e?.name !== 'AbortError') toast('파일을 저장하지 못했습니다. ' + (e?.message || e), true);
        if (target.single) break;
      }
      ready = ready.filter((file) => !files.includes(file));
      if (!target.single) break;
    }
  } finally {
    saving = false;
    draw(true);
  }
}

/** 저장을 기다리는 파일의 카드 — 내려받기 진행 줄과 같은 자리에 선다. */
function draw(show: boolean): void {
  const old = card;
  card = null;
  if (show && ready.length) {
    const label = ready[0].name + (ready.length > 1 ? ` 외 ${ready.length - 1}개` : '');
    card = el('div', { class: 'up-prog dl-row dl-ready' },
      el('div', { class: 'up-prog-main' },
        el('span', { class: 'up-prog-label', text: label, title: label }),
        el('span', { role: 'status', text: '다 받았어요. 저장을 눌러 주세요.' })),
      el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '닫기', onclick: () => { ready = []; draw(false); } }),
      el('button', { type: 'button', class: 'btn btn-primary btn-sm', text: '저장', onclick: () => void offer() })) as HTMLElement;
    let list = document.querySelector('.dl-list');
    if (!list) { list = el('div', { class: 'dl-list' }) as HTMLElement; document.body.append(list); }
    list.prepend(card);
  }
  const box = old?.parentElement;
  old?.remove();
  if (box && !box.childElementCount) box.remove();
}

async function grab(href: string, name: string): Promise<void> {
  const wait = /^https?:/.test(href) ? toast('파일을 받고 있습니다.', { loading: true }) : null;
  coming++;
  try {
    const res = await fetch(href);
    if (!res.ok) throw new Error(`서버가 오류 번호 ${res.status}로 답했습니다.`);
    const blob = await res.blob();
    wait?.dismiss();
    savePhoneFile(name || nameOf(res, href), blob);
  } catch (e: any) {
    const said = '파일을 받지 못했습니다. ' + (e?.message || e);
    if (wait) wait.fail(said); else toast(said, true);
  } finally { coming--; }
}

/** 이 누름이 내려받기인가 — `a[download]` 와 지식 문서 속 첨부(노션 · 리니어에서 온 파일). 첨부 링크는 앱에서 사파리로 열리는데 거기에는 로그인이 없다. */
function linkOf(t: EventTarget | null): HTMLAnchorElement | null {
  const a = t instanceof Element ? t.closest('a') : null;
  if (!a?.href) return null;
  return a.hasAttribute('download') || (a.origin === location.origin && /\/api\/ui\/(notion|linear)-assets\//.test(a.pathname)) ? a : null;
}

/** 부팅 때 한 번. 공유 창이 없는 옛 아이폰에서는 원래 동작을 따른다. */
export function installPhoneSave(): void {
  if (!handlesDownloads()) return;
  document.addEventListener('click', (e) => {
    const a = linkOf(e.target);
    if (!a) return;
    e.preventDefault();
    void grab(a.href, a.download);   // 부른 쪽이 곧바로 blob 주소를 거둬도 된다 — fetch 는 부르는 순간 그 파일을 붙든다
  }, true);
  window.addEventListener('message', (ev) => {
    const m = ev.data as { type?: unknown; name?: unknown; blob?: unknown } | null;
    if (ev.origin !== location.origin || !m || m.type !== SAVE_MSG || !(m.blob instanceof Blob)) return;
    savePhoneFile(String(m.name || ''), m.blob);
  });
}
