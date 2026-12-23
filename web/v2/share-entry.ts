// v2/share-entry.ts — 휴대폰 공유 창만 여는 시작점 (#6565)
//
//  공유 창은 열 때마다 **빈 저장소**에서 뜬다(iOS 확장의 일회용 웹뷰). 전체 화면(main.ts)으로 들어오면 모듈 592개 · CSS 66개를 매번 새로 받아
//  (7.2MB) 보통 LTE 에서 4.5초, 약한 신호에서 45초를 넘었다(2026-12-23 실측). 그래서 이 시작점에서 닿는 것만 한 묶음으로 만든다
//  (scripts/build-share-sheet.mjs → public/app/share/). 서버는 `/ui/?share=1` 에 그 묶음의 문서를 준다(src/web-assets.ts entryPage).
//  화면은 share-sheet.ts 하나다 — 묶음이 없는 판(tsc 만 돌린 자리)에서는 main.ts 가 같은 화면을 그린다.
import { api, state } from '../core.js';
import { claimLocalOwner } from '../lib/local-owner.js';
import { setUnauthorizedHandler } from '../lib/net.js';
import { initScreenLang } from '../lib/screen-lang.js';
import { applyTheme, watchTheme } from '../theme.js';
import { renderShareOffline, renderShareSheet, renderShareSignedOut } from './share-sheet.js';

//  첫 api() 보다 먼저 — main.ts 와 같은 까닭(늦으면 401 이 말없이 지나간다).
setUnauthorizedHandler(() => { state.me = null; renderShareSignedOut(); });
applyTheme();
watchTheme();

async function boot(): Promise<void> {
  try {
    state.me = await api('/api/ui/me');
  } catch (e: any) {
    if (e && e.status === 401) return;   // 위 처리기가 이미 그렸다
    renderShareOffline();
    return;
  }
  if (!state.me || !state.me.userId) { renderShareSignedOut(); return; }
  if (claimLocalOwner(String(state.me.userId))) { location.reload(); return; }   // 안드로이드 웹뷰의 저장소는 남는다 — main.ts 와 같은 규칙
  initScreenLang();
  const root = document.getElementById('v2-root');
  if (root) renderShareSheet(root);
}
void boot();