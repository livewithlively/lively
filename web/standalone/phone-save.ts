import { forwardDownload, handlesDownloads } from './phone-platform.js';

export function installPhoneSave(): void {
  if (!handlesDownloads() || window.parent === window) return;
  document.addEventListener('click', (e) => {
    const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[download]') : null;
    if (!a || !a.href.startsWith('blob:')) return;   // 터미널은 받은 파일을 blob 으로만 내려보낸다(terminal.ts downloadFile)
    e.preventDefault();
    const name = a.download;
    void fetch(a.href).then((r) => r.blob()).then((blob) => forwardDownload(name, blob));
  }, true);
}
