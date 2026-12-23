// lib/studio-rec.ts — 앱빌더가 이 브라우저에 둔 만들기 기록에서 셸이 묻는 두 가지(#4592 · #6760). 기록을 쓰고 합치는 일은 앱이 한다(apps/builtin/builder/ui/studio.ts).
export const STUDIO_KEY = 'lively_v2_app_studio';

function recs(): Array<{ sid: string; appId?: string; done?: boolean; mode?: string }> {
  try { const a = JSON.parse(localStorage.getItem(STUDIO_KEY) || '[]'); return Array.isArray(a) ? a.filter((r) => r && r.sid) : []; } catch (_) { return []; }
}
/** 이 앱을 마지막으로 만들던 세션 — 앱 찾기의 「이어서 만들기」. */
export function studioRecForApp(appId: string): { sid: string } | null { const r = recs().filter((x) => x.appId === appId).pop(); return r ? { sid: r.sid } : null; }
/** 이 브라우저에서 이 앱을 **새로** 만드는 중인가(⑤ 「이대로 넣기」 전 · 고치기는 아니다) — 앱 찾기 · 앱빌더가 만드는 중인 앱을 가른다(builder-flow isAppInProgress).
 *  사본도 넣는다 — 사본은 새로 만드는 내 앱이라 ⑤ 넣기 전엔 앱 찾기 · 레일에 다 된 앱으로 서지 않는다(감사 6-7). 방식(mode)이 없는 옛 기록은 새 앱이다. */
export function studioRecBuildingFor(appId: string): boolean { return !!appId && recs().some((x) => x.appId === appId && !x.done && ['new', 'copy'].includes(x.mode ?? 'new')); }
