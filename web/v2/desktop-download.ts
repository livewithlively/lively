// v2/desktop-download.ts — 데스크톱 앱 받기(어느 OS 인가 · 받을 주소 · 누른 그 자리에서 받기). 의존이 core 의 toast 하나뿐인 잎 모듈이다.
//  connect-own-ai.ts 에 있던 것을 그대로 옮겼다(#6543) — 앱 문(app-gate) · 중앙 컴퓨터 안내 창(central-notice)이 connect-own-ai 를
//  import 하면 connect-own-ai → quick-session → run-picker → central-notice 로 순환이 생긴다. connect-own-ai 는 같은 이름으로 다시 내보낸다.
import { toast } from '../core.js';

/* ── 데스크톱 앱 내려받기 (#1813 · #4970) ──────────────────────────────────────
 *  릴리스는 공개라 **브라우저가 직접** GitHub API 에 묻는다(CORS 가 열려 있다) — 서버를 거치지 않는다.
 *  · 윈도우 — 고정 주소의 설치 도우미(Lively-Setup.exe, 사전 릴리스 `win-installer`). 버전마다 바뀌는 설치 파일은 SmartScreen 평판이
 *    쌓이지 않아서 따로 둔 자리다(.github/workflows/desktop-installer-helper.yml).
 *  · 맥 — 최신 릴리스의 `.dmg`. ★ 맥 자산은 universal `.dmg` 하나여야 한다 — 브라우저는 맥의 CPU 를 알 수 없다(애플이 `navigator.platform`
 *    을 `MacIntel` 로 남겨 뒀다). 그래서 desktop/package.json 의 mac 타깃이 universal 이다. arch 별로 나누려면 사람에게 고르게 하는 화면이 먼저다.
 *  · 그 밖(리눅스·판정 불가) — 받는 곳(릴리스 페이지)을 연다. 없는 파일을 가리키지 않는다.
 *  ⚠ 실패하면 릴리스 페이지로 보낸다 — 절대 던지지 않는다. */
const DL_API = 'https://api.github.com/repos/livewithlively/lively/releases/latest';
const DL_PAGE = 'https://github.com/livewithlively/lively/releases/latest';
const WIN_INSTALLER = 'https://github.com/livewithlively/lively/releases/download/win-installer/Lively-Setup.exe';

/** 이 브라우저가 도는 OS. 못 가리면 null. */
export function desktopOs(): 'mac' | 'win' | 'linux' | null {
  const s = `${navigator.userAgent} ${navigator.platform || ''}`.toLowerCase();
  if (s.includes('mac')) return 'mac';
  if (s.includes('win')) return 'win';
  if (s.includes('linux') || s.includes('x11')) return 'linux';
  return null;
}
/** 맥 최신 릴리스의 `.dmg` — 확장자로 끝나는 것만 본다(.blockmap·.yml 은 저절로 걸러진다). */
export function pickDmg(assets: Array<{ name?: unknown; browser_download_url?: unknown }>): string | null {
  for (const a of assets) {
    const name = typeof (a && a.name) === 'string' ? String(a.name).toLowerCase() : '';
    const url = typeof (a && a.browser_download_url) === 'string' ? String(a.browser_download_url) : '';
    if (name && url && name.endsWith('.dmg')) return url;
  }
  return null;
}
let dlCache: string | null | undefined;
/** 내 OS 설치본 주소. 한 번만 묻고 재사용한다. 못 가리거나 실패하면 null(그때는 받는 곳을 연다). */
export async function desktopLink(): Promise<string | null> {
  if (dlCache !== undefined) return dlCache;
  const os = desktopOs();
  if (os === 'win') { dlCache = WIN_INSTALLER; return dlCache; }
  if (os !== 'mac') { dlCache = null; return null; }
  try {
    const res = await fetch(DL_API, { headers: { accept: 'application/vnd.github+json' } });
    if (!res.ok) throw new Error(String(res.status));
    const body = await res.json();
    dlCache = pickDmg(Array.isArray(body && body.assets) ? body.assets : []);
  } catch (_) { dlCache = null; }
  return dlCache;
}

/** 내려받기 함수 — 받기 주소를 **지금** 물어 두고, 돌려준 함수는 누른 그 자리에서 곧바로 받는다(누른 순간 await 하면 사용자 제스처가 풀려 막힌다).
 *  주소를 아직 모르거나 못 가렸으면 받는 곳(릴리스 페이지)을 연다. 처음 설정 «앱으로 이어 하기» 는 장면을 그릴 때 이걸 받아 둔다(#5060). */
export function desktopDownloader(): () => void {
  let url: string | null = null;
  void desktopLink().then((u) => { url = u; });
  return () => {
    if (url) {
      const a = document.createElement('a'); a.href = url; a.rel = 'noopener';
      document.body.appendChild(a); a.click(); a.remove();
      toast('내려받기를 시작했어요.');
    } else {
      window.open(DL_PAGE, '_blank', 'noopener');
      toast('받는 곳을 새 창으로 열었어요.');
    }
  };
}
