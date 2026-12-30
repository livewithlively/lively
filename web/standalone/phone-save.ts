// standalone/phone-save.ts — 휴대폰 앱의 터미널 액자에서 내려받기를 바깥 화면에 넘긴다. 단독 터미널 번들은 의존 0 이라 web/lib 를 못 실는다.
//  정본과 까닭은 web/lib/phone-save.ts. 여기는 «누른 파일을 받아 바깥에 부탁하기» 만 한다 — 공유 창과 [저장] 카드는 바깥 화면의 일이다.

/** web/lib/phone-save.ts 의 SAVE_MSG 와 같은 값(scripts/phone-save-runtime.test.mjs 가 본다). */
export const SAVE_MSG = 'lively:save-file';

/** web/lib/phone-save.ts 의 isPhoneApp 과 같은 판정. */
export function isPhoneApp(ua: string = navigator.userAgent): boolean {
  return /LivelyMobile\//.test(ua);
}

export function installPhoneSave(): void {
  if (!isPhoneApp() || (!/Android/.test(navigator.userAgent) && typeof navigator.share !== 'function') || window.parent === window) return;
  document.addEventListener('click', (e) => {
    const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[download]') : null;
    if (!a || !a.href.startsWith('blob:')) return;   // 터미널은 받은 파일을 blob 으로만 내려보낸다(terminal.ts downloadFile)
    e.preventDefault();
    const name = a.download;
    void fetch(a.href).then((r) => r.blob()).then((blob) => window.parent.postMessage({ type: SAVE_MSG, name, blob }, location.origin));
  }, true);
}
