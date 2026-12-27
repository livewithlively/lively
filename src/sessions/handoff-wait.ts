// handoff-wait.ts — «이 세션은 사람의 로그인 넘김을 기다리는 중» 이라는 표시(#5999 · 2026-12-14 격리 리뷰의 막는 지적).
//
// ── 왜 필요한가 ──────────────────────────────────────────────────────────────────────────────────
//  browser_handoff 는 한 번에 50초만 기다리고 «아직 하는 중»(waiting:true)으로 돌아온다(capabilities/browser.ts SHORT_WAIT_S).
//  AI 가 곧바로 다시 부르면 그 세션은 «일하는 중» 이지만, **다시 부르지 않고 턴을 끝내도 단추는 남는다** — 사람이 [완료] 를 누르면
//  화면이 그 세션에 말을 넣어 AI 를 깨운다(web/v2/browser-host.ts opHandoff · HANDOFF_WAKE_MS). 그 사이 세션은 일하는 중도 아니고
//  열린 물음(session_ask_*)에도 안 잡힌다. 넘김 상태는 데스크톱 화면에만 있어 서버가 모른다. 그 채로 조용함 시계가 차면 연결 도우미
//  정비(connect-helper-close.ts)가 세션을 닫고, 사람이 로그인을 마치고 누른 [완료] 는 받을 곳이 없다.
//  그래서 넘김을 중계하는 서버 능력이 그 결과를 여기 적고, 닫기 판정이 읽는다.
//
// ── 무엇을 적나 ──────────────────────────────────────────────────────────────────────────────────
//  · 호출이 도는 동안(사람이 지금 하고 있다) — begin ~ end 사이.
//  · 결과가 waiting:true — 단추가 떠 있는 채로 돌아왔다. 그 탭을 «대기» 로 적는다(다시 불러 또 waiting 이면 시각을 새로 적는다).
//  · 결과가 그 밖(done · declined · 시간 초과로 단추를 거둠) — 그 탭의 대기를 지운다.
//  · 호출이 실패했다(화면이 없다 · 탭이 닫혔다) — 건드리지 않는다(모른다). 남은 표시는 상한이 지나면 힘을 잃는다.
//
// ── 한계 ─────────────────────────────────────────────────────────────────────────────────────────
//  · 프로세스 메모리다(«방금 맡김» 기억과 같다 — connect-helper-close.ts sentAt). 게이트웨이가 다시 뜨거나 교대 중 두 프로세스가 함께
//    돌면 표시가 없다 — 그때는 종전과 같다(조용함 시계 10분).
//  · AI 가 떠난 뒤 사람이 [완료] 를 눌러 화면이 세션을 깨운 경우, AI 가 browser_handoff 를 다시 부르지 않으면 표시를 지울 사건이
//    서버에 오지 않는다 — 상한(HANDOFF_WAIT_MAX_MS)까지 남아 그 도우미는 그만큼 늦게 닫힌다(닫지 않는 쪽으로 틀린다).
//  잎 모듈이다(가져오는 것 없음) — 능력 층(browser.ts)과 세션 층(connect-helper-close.ts)이 함께 쓴다.

/**
 * 대기 표시의 상한 — 마지막으로 «아직 하는 중» 을 본 때부터 이만큼 지나면 힘을 잃는다. 영영 남아 컨테이너를 붙잡지 않게 하는 값이다.
 *  **10분**(2026-12-15 윤상민 «3번은 10분으로») — 종전엔 60분이었다(일반 세션의 «질문 + 안 봄» 과 같은 크기). 연결 도우미는 예약 메모리 1GB 의
 *  컨테이너라, AI 가 기다리다 떠난 뒤 사람이 로그인하지 않는 도우미를 한 시간 붙잡지 않는다. 연결 도우미의 조용함 시계
 *  (connect-helper-close.ts HELPER_QUIET_MIN)와 같은 크기다.
 *  상한이 지나 도우미가 닫힌 뒤에 사람이 돌아와도 막다른 화면이 아니다 — 가져오기 창이 «도우미가 쉬고 있어요» 와 [이어서 하기] 를 보이고,
 *  사람이 [완료] 를 누르면 화면이 도우미를 다시 불러 같은 연결을 이어 간다(apps/builtin/connect/ui/app.ts resume · takeUnheard).
 */
export const HANDOFF_WAIT_MAX_MS = 10 * 60_000;

interface Entry { calls: number; callAt: number; tabs: Map<string, number> }
/** 열쇠 = 워크스페이스 | 세션 id. */
const marks = new Map<string, Entry>();
const keyOf = (scope: string, sessionId: string): string => `${scope}|${sessionId}`;

function prune(nowMs: number): void {
  for (const [k, e] of marks) {
    for (const [t, at] of e.tabs) if (nowMs - at >= HANDOFF_WAIT_MAX_MS) e.tabs.delete(t);
    if (!e.tabs.size && (e.calls <= 0 || nowMs - e.callAt >= HANDOFF_WAIT_MAX_MS)) marks.delete(k);
  }
}

/** (순수) 넘김 결과가 «아직 하는 중» 인가 — 단추가 떠 있는 채로 돌아왔다. */
export function handoffStillWaiting(out: unknown): boolean {
  return !!out && typeof out === "object" && (out as { waiting?: unknown }).waiting === true;
}

/**
 * 넘김 호출이 시작됐다 — 끝날 때 부를 함수를 돌려준다. `end(out)` 은 화면의 답을 받았을 때, `end()` 는 호출이 실패했을 때.
 *  tabHint 는 AI 가 준 탭(안 줬으면 빈 값) — 답에 탭 번호가 없을 때만 쓴다.
 */
export function beginHandoffCall(scope: string, sessionId: string, tabHint: string = "", nowMs: number = Date.now()): (out?: unknown, endMs?: number) => void {
  if (!sessionId) return () => { /* 세션 밖 호출 — 적을 자리가 없다 */ };
  prune(nowMs);
  const k = keyOf(scope, sessionId);
  const e = marks.get(k) ?? { calls: 0, callAt: 0, tabs: new Map<string, number>() };
  e.calls++; e.callAt = nowMs;
  marks.set(k, e);
  let ended = false;
  return (out?: unknown, endMs: number = Date.now()) => {
    if (ended) return;
    ended = true;
    const cur = marks.get(k);
    if (!cur) return;
    cur.calls = Math.max(0, cur.calls - 1);
    if (out !== undefined) {
      const tabRaw = (out as { tab?: unknown } | null)?.tab;
      const tab = tabRaw === undefined || tabRaw === null || tabRaw === "" ? tabHint : String(tabRaw);
      if (handoffStillWaiting(out)) cur.tabs.set(tab, endMs);
      else cur.tabs.delete(tab);
    }
    if (!cur.tabs.size && cur.calls <= 0) marks.delete(k);
  };
}

/** 이 세션이 지금 넘김을 기다리는 중인가 — 호출이 도는 중이거나, 상한 안에 «아직 하는 중» 으로 돌아온 탭이 있다. */
export function handoffWaiting(scope: string, sessionId: string, nowMs: number = Date.now(), maxMs: number = HANDOFF_WAIT_MAX_MS): boolean {
  const e = marks.get(keyOf(scope, sessionId));
  if (!e) return false;
  if (e.calls > 0 && nowMs - e.callAt < maxMs) return true;
  for (const at of e.tabs.values()) if (nowMs - at < maxMs) return true;
  return false;
}

/** 시험용 — 표시를 모두 비운다. */
export function resetHandoffWait(): void { marks.clear(); }
