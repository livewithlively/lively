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
  if (!row || row.needed === false) return false;   // (#5999) 그 사람에게 필요 없다고 서버가 말했다(실행 계정이 따로 있다 · 로그인 하나로 돈다)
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
  const failed = (r: { error: string }): AppLoginOutcome => ({ state: 'failed', error: r.error || '로그인하지 못했습니다. 다시 시도하세요.' });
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

// ── 연결할 때 도구만 까는 길 (#6220, 상민 2026-12-14 «디폴트로 하네스 그냥 깔지 말고, 가져오기에서 클로드 누르면 그때 클로드 코드 깔게») ──
//  라이블리 설치가 더는 Claude Code 를 저절로 깔지 않는다(CLI installTarget). 그래서 앱 안에서 Claude 의 [연결] 을 누르면 먼저 앱에게
//  «이 PC 에 Claude Code 가 있게» 를 청하고(computer.aiTool — 없으면 앱이 네이티브 확인 뒤에 깐다), 그다음 종전 로그인(서버가 띄우는
//  붙여넣기)을 이어 간다. 로그인은 바뀌지 않는다 — 바뀌는 것은 «이 PC 에 그 도구가 있나» 하나다.
//  언제 이 길인가 — 둘 다 맞을 때만: 표(APP_TOOL_KEYS)에 있는 AI · 앱이 다리를 내어 줬다(구 앱 · 브라우저엔 없다 → 종전 길 그대로).

/** 연결할 때 앱이 이 PC 에 도구를 까는 AI — 데스크톱 ai-login-local.mjs 의 AI_TOOL_ON_CONNECT 와 같아야 한다(시험이 둘을 견준다). */
export const APP_TOOL_KEYS: readonly string[] = Object.freeze(['claude']);

/** 앱이 내어 주는 다리(window.livelyDesktop.computer)의 이 일에 쓰는 부분. */
export interface AppToolBridge {
  aiTool(o: { harness: string }): Promise<unknown>;
  /** 앱이 도는 작업의 진행을 알린다(`{ step, text }`) — 구독 해제 함수를 돌려준다. */
  onProgress?(cb: (p: unknown) => void): () => void;
}

/** 다리에서 이 일에 쓸 부분을 읽는다 — `aiTool` 이 함수가 아니면 null(구 앱 · 브라우저). */
export function readAppToolBridge(computer: unknown): AppToolBridge | null {
  if (!computer || typeof computer !== 'object') return null;
  const c = computer as Record<string, unknown>;
  if (typeof c.aiTool !== 'function') return null;
  return {
    aiTool: (c.aiTool as AppToolBridge['aiTool']).bind(c),
    onProgress: typeof c.onProgress === 'function' ? (c.onProgress as NonNullable<AppToolBridge['onProgress']>).bind(c) : undefined,
  };
}

/** 이 AI 의 [연결] 이 앱에게 도구를 먼저 청하나 — 표에 있는 AI 이고 다리가 있고, 사람이 «설치 없이 로그인» 을 고르지 않았을 때만. */
export function appToolRoute(o: { key: string; bridge: unknown; skipped?: boolean }): 'ensure' | 'none' {
  return !!o.bridge && APP_TOOL_KEYS.includes(o.key) && o.skipped !== true ? 'ensure' : 'none';
}

export type AppToolOutcome =
  /** 이 PC 에 도구가 있다 — installed 는 이번에 깔았나(거짓 = 이미 있었다). */
  | { state: 'ready'; installed: boolean }
  | { state: 'cancelled' }
  | { state: 'failed'; error: string };

/**
 * 앱에게 도구를 한 번 청하고 답을 읽는다. 던지지 않는다.
 *  `ok === true` 만 준비됨이다 — 객체가 아니거나 칸이 빠진 답 · 다리가 던짐은 실패로 읽는다(이 PC 에 있다고 거짓말하지 않는다).
 *  화면이 이미 사라졌으면(alive 가 거짓) 다리를 부르지 않는다.
 */
export async function runAppTool(o: { key: string; bridge: AppToolBridge; alive?: () => boolean }): Promise<AppToolOutcome> {
  if (o.alive && o.alive() !== true) return { state: 'cancelled' };
  let raw: unknown = null;
  try { raw = await o.bridge.aiTool({ harness: o.key }); } catch (_) { raw = null; }
  const r = readAppLoginReply(raw);
  if (r.ok) return { state: 'ready', installed: (raw as Record<string, unknown>).installed === true };
  if (r.cancelled) return { state: 'cancelled' };
  return { state: 'failed', error: r.error || '이 컴퓨터에 설치하지 못했습니다. 다시 시도하세요.' };
}

// ── 이 PC 에 남기는 로그인 (#6237, 상민 2026-12-14 «당연히 앱에서 AI 로그인하면 그 PC 에도 반영돼야지 · AI 로그인은 PC 에 한 번») ──
//  앱 안에서 가져오기의 [연결] 은 **이 PC 의 평소 자리**에 로그인한다(`livelyDesktop.computer.aiPcLogin` — 서버로 올리지 않는다).
//  이 PC 의 세션은 그 로그인으로 돈다. 중앙 컴퓨터 로그인은 따로다(가져오기의 중앙 로그인 자리 — 거기서는 이 길을 쓰지 않는다).
//  화면은 종전 앱 로그인 칸(runApp)을 그대로 쓴다 — 아래 다리가 «내 세션용(login)» 을 이 PC 로그인으로 바꿔 준다.
//  자료 정리용(headless)은 종전대로 올리는 로그인이다(서버가 사람 없이 돌리는 일 — ChatGPT 만. Claude 는 처음 설정 끝의 승인 칸).

/** 이 PC 에 로그인하는 AI — 앱 표(desktop/main/ai-login-local.mjs AI_LOGIN_PC)와 같아야 한다. */
export const APP_PC_KEYS: readonly string[] = Object.freeze(['claude', 'codex']);

/**
 * 다리에서 이 PC 로그인을 읽는다 — `aiPcLogin` 이 함수가 아니면 null(구 앱 · 브라우저).
 *  돌려주는 것은 AppLoginBridge 꼴이다: purpose 'login' → 이 PC 로그인(aiPcLogin) · 'headless' → 종전 올리는 로그인(aiLogin — 없으면 unsupported).
 *  취소 · 다시 열기 · 진행 알림은 같은 자리를 쓴다(앱이 한 번에 하나만 돌린다).
 */
export function readAppPcBridge(computer: unknown): AppLoginBridge | null {
  if (!computer || typeof computer !== 'object') return null;
  const c = computer as Record<string, unknown>;
  if (typeof c.aiPcLogin !== 'function') return null;
  const fn = (k: string) => (typeof c[k] === 'function' ? (c[k] as (...a: unknown[]) => Promise<unknown>).bind(c) : undefined);
  const pc = (c.aiPcLogin as (o: { harness: string }) => Promise<unknown>).bind(c);
  const up = fn('aiLogin') as AppLoginBridge['aiLogin'] | undefined;
  return {
    aiLogin: (o) => (o.purpose === 'login' ? pc({ harness: o.harness })
      : up ? up(o) : Promise.resolve({ ok: false, reason: 'unsupported', error: '' })),
    aiLoginCancel: fn('aiLoginCancel') as AppLoginBridge['aiLoginCancel'],
    aiLoginReopen: fn('aiLoginReopen') as AppLoginBridge['aiLoginReopen'],
    onProgress: fn('onProgress') as unknown as AppLoginBridge['onProgress'],
  };
}

/**
 * 이 AI 의 [연결] 이 이 PC 에 로그인하나 — 표에 있는 AI · 다리가 있음 · 중앙 로그인 자리가 아님 · 사람이 «중앙 컴퓨터에 로그인» 을 고르지 않았을 때만.
 *  아니면 종전 길(ChatGPT 의 올리는 로그인 · Claude 의 도구 설치 + 서버 로그인 · 코드 로그인).
 */
export function appPcRoute(o: { key: string; bridge: unknown; central?: boolean; forced?: boolean }): 'pc' | 'other' {
  return !!o.bridge && APP_PC_KEYS.includes(o.key) && o.central !== true && o.forced !== true ? 'pc' : 'other';
}
