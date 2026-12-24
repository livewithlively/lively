// 세션 사건 버스 — 서버가 한 세션을 보는 화면들에게 «대화 파일이 자랐다» · «말을 다 쳤다» 를 알리는 자리 (#2439 · #3699 · #4794).
//  화면은 routes.ts `/events`(SSE)로 구독한다. 이 게이트웨이 프로세스의 메모리에만 있다 — 쌓아 두지 않는다. 화면이 다시 붙으면
//  대화 파일을 읽어 따라잡는다.
import { logger } from "../../log.js";
import type { SessionEvent } from "./session-event.js";

type Listener = (e: SessionEvent) => void;

const listeners = new Map<string, Set<Listener>>();

/** 세션의 이벤트를 구독한다. 반환값을 부르면 해지. */
export function onSessionEvent(sessionId: string, fn: Listener): () => void {
  let set = listeners.get(sessionId);
  if (!set) { set = new Set(); listeners.set(sessionId, set); }
  set.add(fn);
  return () => {
    const s = listeners.get(sessionId);
    if (!s) return;
    s.delete(fn);
    if (!s.size) listeners.delete(sessionId);
  };
}

/** 이 세션의 상태 통로를 지금 듣는 쪽이 몇인가(화면의 /events 연결 등) — 알림이 실제로 누구에게 닿았나를 운영 로그로 읽는다(#4794). */
export function sessionListenerCount(sessionId: string): number {
  return listeners.get(sessionId)?.size ?? 0;
}

/**
 * 이벤트를 흘린다. **구독자가 던져도 다른 구독자에게 계속 간다** — 화면 하나의 버그가
 *  다른 화면(같은 세션을 보는 다른 탭)을 멈추게 하지 않는다.
 */
export function emitSessionEvent(sessionId: string, e: SessionEvent): void {
  const set = listeners.get(sessionId);
  if (!set) return;
  for (const fn of [...set]) {
    try { fn(e); }
    catch (err) { logger.warn({ sessionId, t: e.t, err: (err as Error)?.message }, "세션 이벤트 구독자가 던졌다 — 나머지는 계속 간다"); }
  }
}
