// app-ai-login.ts — 데스크톱 앱의 «이 컴퓨터에서 받는 AI 로그인» 을 화면이 쓰는 규칙 (#6015, 원준 2026-12-09 «지피티 그 방식으로 바꾸자»).
//  DOM 을 모른다(다리 · 읽기 함수를 주입받는다) — scripts/app-ai-login.test.mjs 가 표로 시험한다.
//
//  ChatGPT(Codex)를 서버에서 로그인시키는 길은 기기 코드뿐이고, 그 길은 ChatGPT 보안 설정에서 따로 켜야 한다(회사 · 학교 계정은 관리자만).
//  앱 안에서는 그 대신 **그 사람 컴퓨터의 Codex 로 브라우저 로그인**을 돌리고 결과를 앱이 워크스페이스로 올린다
//  (desktop/main/ai-login-local.mjs · 서버 src/terminal/ai-login-import.ts). 화면은 다리를 부르고 결과(됐다 · 안 됐다)만 받는다 —
//  로그인 결과(토큰)는 화면으로 오지 않는다.
//
//  언제 이 길인가 — 셋이 다 맞을 때만: 서버가 그 AI 줄에 `appLogin: true` 를 줬다(넘겨받는 서버) · 앱이 다리를 내어 줬다(구 앱 · 브라우저엔 없다) ·
//  사람이 «코드로 로그인» 을 고르지 않았다. 하나라도 아니면 종전 길(서버가 띄우는 로그인 — ai-login-inline.ts) 그대로다.
//
//  로그인은 둘이다 — 내 세션용(login)과 자료 정리용(headless). 같은 로그인을 둘이 나눠 쓰면 한쪽의 갱신이 다른 쪽을 무효화하므로 따로 받는다
//  (서버 headless-login-flow 머리말). 자료 정리용은 서버가 필요하다고 하고 아직 없을 때만, **먼저** 받는다 — 줄이 «연결됨» 으로 바뀌는 것은
//  내 세션용이 저장됐을 때라, 그게 마지막이어야 화면이 중간에 다음 단계로 넘어가지 않는다.

export type AppLoginPurpose = 'login' | 'headless';

/** 앱이 내어 주는 다리(window.livelyDesktop.computer)의 이 일에 쓰는 부분. */
export interface AppLoginBridge {
  aiLogin(o: { harness: string; purpose: AppLoginPurpose }): Promise<unknown>;
  aiLoginCancel?(): Promise<unknown>;
  aiLoginReopen?(): Promise<unknown>;
  /** 앱이 도는 작업의 진행을 알린다(`{ step, text }`) — 구독 해제 함수를 돌려준다. */
  onProgress?(cb: (p: unknown) => void): () => void;
}

/** 앱이 «브라우저 로그인을 띄웠다» 고 알리는 진행 걸음의 이름(desktop/main/main.mjs computerAiLogin). */
export const APP_LOGIN_STEP = 'ai-login';

/** 진행 알림 한 줄을 읽는다 — `{ step, text }` 꼴이 아니면 null. */
export function readAppLoginProgress(raw: unknown): { step: string; text: string } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.step !== 'string' || typeof r.text !== 'string' || !r.text.trim()) return null;
  return { step: r.step, text: r.text.slice(0, 200) };
}

/** 다리에서 이 일에 쓸 부분을 읽는다 — `aiLogin` 이 함수가 아니면 null(구 앱 · 브라우저). */
export function readAppLoginBridge(computer: unknown): AppLoginBridge | null {
  if (!computer || typeof computer !== 'object') return null;
  const c = computer as Record<string, unknown>;
  if (typeof c.aiLogin !== 'function') return null;
  const fn = (k: string) => (typeof c[k] === 'function' ? (c[k] as (...a: unknown[]) => Promise<unknown>).bind(c) : undefined);
  return {
    aiLogin: (c.aiLogin as AppLoginBridge['aiLogin']).bind(c),
    aiLoginCancel: fn('aiLoginCancel') as AppLoginBridge['aiLoginCancel'],
    aiLoginReopen: fn('aiLoginReopen') as AppLoginBridge['aiLoginReopen'],
    onProgress: fn('onProgress') as unknown as AppLoginBridge['onProgress'],
  };
}

/** 어느 길로 로그인하나 — 머리말의 세 조건이 다 맞을 때만 'app'. appLogin 은 **참 그 자체**일 때만(문자열 · 1 은 아니다). */
export function appLoginRoute(o: { appLogin: unknown; bridge: unknown; forced: boolean }): 'app' | 'server' {
  return o.appLogin === true && !!o.bridge && o.forced !== true ? 'app' : 'server';
}

export type AppLoginReply = { ok: true } | { ok: false; reason: string; error: string; cancelled: boolean };

const FAIL_MAX = 200;
/**
 * 다리의 답을 읽는다 — `ok === true` 만 성공이다. 객체가 아니거나 칸이 빠진 답은 실패로 읽는다(연결됐다고 거짓말하지 않는다).
 *  취소는 `cancelled === true` 이거나 reason 이 'cancelled' 일 때.
 */
export function readAppLoginReply(raw: unknown): AppLoginReply {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'failed', error: '', cancelled: false };
  const r = raw as Record<string, unknown>;
  if (r.ok === true) return { ok: true };
  const reason = typeof r.reason === 'string' && r.reason ? r.reason : 'failed';
  return {
    ok: false, reason,
    error: typeof r.error === 'string' ? r.error.slice(0, FAIL_MAX) : '',
    cancelled: r.cancelled === true || reason === 'cancelled',
  };
}

/**
 * 자료 정리용 로그인을 받아야 하나 — 서버가 필요하다고 하고(needed === true) 그 AI 의 자격이 아직 없거나 깨졌을 때만.
 *  현황을 못 읽었거나(객체 아님) 그 AI 줄이 없으면 받지 않는다.
 * @param raw GET /api/ui/me/headless 의 답
 */
export function headlessWanted(raw: unknown, key: string): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const r = raw as Record<string, unknown>;
  if (r.needed !== true || !Array.isArray(r.harnesses)) return false;
  const row = (r.harnesses as unknown[]).find((h) => !!h && typeof h === 'object' && (h as Record<string, unknown>).key === key) as Record<string, unknown> | undefined;
  if (!row) return false;
  return !(row.connected === true && !row.failure);
}

export type AppLoginOutcome =
  | { state: 'done'; headless: 'done' | 'skipped' | 'failed' }
  | { state: 'cancelled' }
  /** 이 서버는 넘겨받지 않는다 — 화면이 종전 길(코드로 로그인)로 옮긴다. */
  | { state: 'unsupported' }
  | { state: 'failed'; error: string };

export interface AppLoginStage { purpose: AppLoginPurpose; index: number; total: number }

/**
 * 앱으로 로그인한다 — 자료 정리용(필요할 때만) → 내 세션용 순서로 다리를 부른다. 던지지 않는다.
 *  · 취소(사람이 그만둠 · 다시 시도에 밀림)면 거기서 멈춘다. 다음 로그인을 띄우지 않는다.
 *  · 자료 정리용이 **저장에서만** 실패했으면(reason 'upload') 내 세션용은 그대로 받는다 — 연결을 막지 않는다. 그 밖의 실패(도구 없음 ·
 *    브라우저에서 끝내지 않음 · 시간 초과)는 내 세션용도 같은 이유로 안 될 것이라 거기서 멈춘다(브라우저를 한 번 더 열지 않는다).
 *  · 화면이 사라졌으면(alive 가 거짓) 다음 로그인을 띄우지 않는다.
 */
export async function runAppAiLogin(o: {
  key: string;
  bridge: AppLoginBridge;
  /** 자료 정리용도 이어서 받나(처음 설정). 거짓이면 내 세션용 하나. */
  withHeadless: boolean;
  readHeadless: () => Promise<unknown>;
  onStage?: (s: AppLoginStage) => void;
  alive?: () => boolean;
}): Promise<AppLoginOutcome> {
  const alive = (): boolean => !o.alive || o.alive() === true;
  const call = async (purpose: AppLoginPurpose): Promise<AppLoginReply> => {
    try { return readAppLoginReply(await o.bridge.aiLogin({ harness: o.key, purpose })); }
    catch (_) { return { ok: false, reason: 'failed', error: '', cancelled: false }; }
  };
  const failed = (r: { error: string }): AppLoginOutcome => ({ state: 'failed', error: r.error || '로그인하지 못했어요.' });
  let want = false;
  if (o.withHeadless) { try { want = headlessWanted(await o.readHeadless(), o.key); } catch (_) { want = false; } }
  if (!alive()) return { state: 'cancelled' };
  const total = want ? 2 : 1;
  let headless: 'done' | 'skipped' | 'failed' = 'skipped';
  if (want) {
    o.onStage?.({ purpose: 'headless', index: 1, total });
    const r = await call('headless');
    if (r.ok) headless = 'done';
    else if (r.cancelled) return { state: 'cancelled' };
    else if (r.reason === 'unsupported') return { state: 'unsupported' };
    else if (r.reason === 'upload') headless = 'failed';
    else return failed(r);
    if (!alive()) return { state: 'cancelled' };
  }
  o.onStage?.({ purpose: 'login', index: total, total });
  const r = await call('login');
  if (r.ok) return { state: 'done', headless };
  if (r.cancelled) return { state: 'cancelled' };
  if (r.reason === 'unsupported') return { state: 'unsupported' };
  return failed(r);
}
