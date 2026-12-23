// v2/ai-connected.ts — 이 워크스페이스에 **연결한 AI**(#6015 후속 — 새 세션의 AI 기본값이 읽는다. 규칙은 lib/run-default-ai.ts).
//
//  새 세션 줄(run-picker.ts)은 그릴 때 · 손이 닿을 때 · [시키기] 직전에, 칸 없이 여는 자리(runAi)는 누를 때 읽는다 — 그래서 같은 답을 잠깐 쓰고
//   한 번에 한 요청만 보낸다. 못 읽은 답은 기억하지 않는다(마지막으로 읽은 값을 둔다 — 한 번의 실패가 «연결한 것이 없다» 가 되지 않게).
//  ★ «연결한 것이 없다» 는 오래 믿지 않는다(3초) — 그 답이면 Claude 로 연다(추측). 방금 AI 를 연결하고 돌아온 사람이 옛 답 때문에
//   연결하지 않은 AI 로 열리면 안 된다. 연결한 것이 있다는 답은 30초 쓴다.
//  ★ 기다리는 상한이 있다(4초) — 이 답은 [시키기] 앞에 서 있다. 늦으면 마지막으로 읽은 값(없으면 모름)으로 간다.
import { api } from '../core.js';
import { centralLoginsOf, connectedOf, defaultRunAi, rememberedAi } from '../lib/run-default-ai.js';

/** 답을 기다리는 상한. */
export const CONNECTED_WAIT_MS = 4000;
const FRESH_MS = 30_000;
const EMPTY_FRESH_MS = 3000;
let known: string[] | null = null;
/** (#6237) 같은 답에서 읽은 중앙 컴퓨터의 AI 로그인(키 → 참 · 거짓 · 모름). 못 읽었으면 null. */
let central: Record<string, boolean | null> | null = null;
let at = 0;
let inflight: Promise<void> | null = null;
const listeners = new Set<(ids: string[]) => void>();
/** 연결한 AI 를 처음 읽었을 때와 달라졌을 때 부른다(#6707 — 격리 실행이 그 계정의 도구를 받는다). 이 파일이 읽는 때에만 안다. 스스로 되풀이해 묻지는 않는다. */
export function onConnectedAi(cb: (ids: string[]) => void): void { listeners.add(cb); if (known) cb(known); }

/** 마지막으로 읽은 값 — 아직 못 읽었으면 null. 기다리지 않는다. */
export function connectedAiNow(): string[] | null { return known; }
/** (#6237) 중앙 컴퓨터의 AI 로그인 — 마지막으로 읽은 값(키 → 참 · 거짓 · 모름). 아직 못 읽었으면 null. connectedAi() 가 같은 답으로 함께 고친다. */
export function centralLoginsNow(): Record<string, boolean | null> | null { return central; }

/**
 * 연결한 AI — 방금 읽었으면 그 값, 아니면 새로 읽는다(상한까지만 기다리고, 늦게 온 답은 다음 번에 쓴다). 모르면 null.
 *  fresh(#6237) — 기억을 건너뛰고 지금 읽는다. «중앙 컴퓨터에 로그인이 필요하다» 고 말하기 직전에 쓴다 — 다른 탭에서 막 로그인하고
 *   돌아온 사람에게 30초 묵은 답으로 다시 묻지 않게.
 */
export function connectedAi(o: { fresh?: boolean } = {}): Promise<string[] | null> {
  if (!o.fresh && known && Date.now() - at < (known.length ? FRESH_MS : EMPTY_FRESH_MS)) return Promise.resolve(known);
  if (!inflight) {
    inflight = api('/api/ui/me/ai-accounts')
      .then((r: unknown) => {
        const v = connectedOf(r);
        if (!v) return;
        const moved = v.join() !== known?.join();
        known = v; central = centralLoginsOf(r); at = Date.now();
        if (moved) for (const cb of listeners) cb(v);
      })
      .catch(() => { /* 못 읽었다 — 마지막 값을 둔다 */ })
      .finally(() => { inflight = null; });
  }
  return Promise.race([inflight.then(() => known), new Promise<string[] | null>((r) => setTimeout(() => r(known), CONNECTED_WAIT_MS))]);
}

/**
 * 칸 없이 여는 자리(태스크 «세션 열기» · 앱 세션 · 계획 항목 · 써 보는 세션)의 AI — 사람이 고른 적 있는 AI(prefs = run-prefs 의 기억),
 *  없으면 연결한 AI, 그것도 없으면 Claude. 종전엔 고른 적이 없으면 늘 claude 였다. 고른 적이 있으면 기다리지 않는다.
 *  ⚠ 컴퓨터를 묻는 창(node-pick)과 그 뒤의 생성이 **같은 값**을 봐야 한다 — 둘 다 이 함수를 부르고, 답은 그 사이 다시 읽지 않는다(위 30초).
 */
export async function runAi(prefs: unknown): Promise<string> {
  const remembered = rememberedAi(prefs);
  return defaultRunAi({ remembered, candidates: [], connected: remembered ? null : await connectedAi() });
}
