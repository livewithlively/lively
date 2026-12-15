/**
 * 기본 앱(#5319) — 곁칸에 **늘 열려 있는 앱**. 늘 있는 넷 + 사람이 더한 앱.
 *
 * #6256 후속(상민님 2026-12-15 «탭 목록 물려받는 이유가 도대체 뭐임?» · «순서랑 손으로 더해둔 앱 둘 다 기본앱으로 옮기고 물려받기 로직은
 *  없애는게 낫지않음?»): 새 프로젝트가 «마지막으로 쓰던 배치(last)» 를 통째로 물려받던 것을 없앴다. 그 배치엔 다른 세션의 웹 탭(주소는
 *  세션마다라 새 세션에선 빈 브라우저) · 뷰어 · 지식 문서까지 실려 왔다. 물려받기가 실어 나르던 것 중 남길 것은 «사람이 곁칸에 더해 둔 앱»
 *  뿐이라, 그것만 한 번 기본 앱으로 옮긴다(addedAppsFromLast). **순서는 옮기지 않는다** — 곁칸 앱의 순서는 독에 고정한 앱의 순서
 *  (사람마다 한 벌 · 서버와 맞춤 — web/v2/pane-dock.ts PIN_STORE)라 원래 물려받기와 상관이 없었다.
 *
 * 저장 꼴(옛 판 그대로): 사람이 더한 앱의 열쇠 배열(늘 있는 넷은 적지 않는다).
 */

/** 늘 있는 앱(#5577) — 뺄 수 없다. */
export const MUST_APPS: readonly string[] = ['console', 'tasks', 'files', 'knowledge'];

/** 한 번만 하는 이관 — 마지막 배치(last)의 **곁칸**에 사람이 더해 두었던 앱(늘 있는 넷 밖 · eligible)을 «더한 기본 앱» 목록 뒤에 붙인다.
 *  아래 칸은 보지 않는다(쓰지 않기로 한 칸 #4443). eligible 은 부르는 쪽이 정한다(첫 탭 · 고를 수 있는 앱 · 웹 · 붙은 앱 아님 등).
 *  돌려주는 값: 새 목록 · 들일 것이 없으면 null(아무것도 쓰지 않는다). */
export function addedAppsFromLast(last: unknown, stored: unknown, eligible: (k: string) => boolean): string[] | null {
  if (!last || typeof last !== 'object') return null;
  const side = (last as { side?: unknown }).side;
  const cur = Array.isArray(stored) ? stored.filter((k): k is string => typeof k === 'string') : [];
  const next = [...cur];
  for (const k of Array.isArray(side) ? side : []) {
    if (typeof k === 'string' && eligible(k) && !MUST_APPS.includes(k) && !next.includes(k)) next.push(k);
  }
  return next.length === cur.length ? null : next;
}
