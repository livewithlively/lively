// app-gate.ts — 앱 문 상태(#5965)를 읽는다. 처음 설정(#/welcome)이 무엇을 세울지 이 답으로 정한다.
//
//  · 상태가 있으면(관리형 · 이 정책의 멤버십 — pending | done) 처음 설정은 연결 화면(처음 설정 모드 · 화면 전체 · 사이드바 없음)이다.
//  · 없으면(셀프호스트 · 이 정책 전의 멤버십 · 못 읽음) 종전 처음 설정(여러 장면)이 선다.
//  ★ #6055(2026-12-10 원준 «홈 위에 뒤 비치는 모달은 싹 없애 · 전체 화면 연결 화면으로 통일»):
//   종전엔 브라우저에서 아직 앱을 거치지 않은 사람(pending)에게 홈 위로 모달을 띄워 잠갔다(동료 초대 → 앱 받기 → 받는 중 → 설치 안내 → 앱에서 이어 하기).
//   그 모달을 걷었다. 이제 브라우저와 앱이 같다 — 처음 오는 사람은 곧장 연결 화면으로 간다(main.ts 부팅).
//  ⚠ 못 읽으면 «대상 아님» 이다 — 계정 서버가 잠깐 죽었다고 화면이 막히면 안 된다.
import { api, state } from '../core.js';
import type { GateState } from '../lib/app-gate-rules.js';

export interface AppGate {
  state: GateState;
}
const NO_GATE: AppGate = { state: null };

/** 문 상태를 읽는다. 계정 체계를 쓰지 않는 워크스페이스(셀프호스트)는 묻지 않는다. **던지지 않는다.** */
export async function fetchAppGate(): Promise<AppGate> {
  const hub = (state.me as { workspace?: { hub_url?: string | null } } | null)?.workspace?.hub_url;
  if (!hub) return NO_GATE;
  try {
    const r = (await api('/api/ui/me/app-gate')) as { state?: unknown } | null;
    if (!r || (r.state !== 'pending' && r.state !== 'done')) return NO_GATE;
    return { state: r.state };
  } catch (_) { return NO_GATE; }
}

/**
 * 이 화면이 읽어 둔 문 상태 — 부팅(미리 묻기)과 처음 설정 화면이 같은 답을 쓴다(두 번 묻지 않는다).
 *  ⚠ «대상 아님» 으로 읽힌 답은 붙들지 않는다 — 계정 서버를 잠깐 못 읽은 것일 수 있다. 그때는 다시 묻는다
 *   (붙들면 그 사람은 이 창을 닫을 때까지 옛 처음 설정을 본다). 계정 체계가 없는 워크스페이스는 물어도 요청이 나가지 않는다.
 */
let lastGate: Promise<AppGate> | null = null;
export async function appGateOnce(): Promise<AppGate> {
  const g = lastGate ? await lastGate : null;
  if (g && g.state != null) return g;
  lastGate = fetchAppGate();
  return lastGate;
}
