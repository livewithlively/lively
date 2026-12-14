// 이 PC 의 AI 가 로그인돼 있나 (#6237) — 노드가 hello · logins 로 게이트웨이에 알린다. 여기는 **순수부**(표 · 출력 읽기 · 다시 잴 때).
//
//  왜: 내 PC 에서 여는 세션은 그 PC 의 평소 로그인으로 돈다(node-access nodeHostProfile #1541). 그런데 노드는 «깔려 있나» 만 알려서
//   화면은 «AI 가 있는 PC» 를 골랐고, 그 PC 의 AI 가 로그인 전이면 세션이 로그인 화면에서 멈췄다(#6218 뒤 원준 PC — 앱의 [연결] 은
//   서버에만 로그인한다). 상민 2026-12-14: «AI 로그인은 PC 에 한 번 · 이미 로그인된 PC 면 로그인 과정 없이».
//  그래서 노드가 깔린 AI 마다 로그인 여부를 재서 알리고, 화면 · 연결 도우미가 그것으로 자리를 고른다.
//
//  ── 어떻게 재나 ──
//   · claude — `claude auth status --json`(실측 Claude Code 2.1.346: 로그인 0 · 아니면 1, stdout JSON). **loggedIn 칸만** 읽는다 —
//     같은 출력에 이메일 · 조직이 있다. 원문은 어디에도 남기지 않는다(로그 · 알림 모두).
//   · codex — `codex login status`(실측 codex-cli 0.172.0: 로그인 0 · 아니면 1 + stderr «Not logged in»).
//     ⚠ 만료된 토큰도 «로그인됨» 이라 답한다(catalog.ts 런처 머리말 실측) — 그건 세션 안 안내로 회복한다. 여기서는 못 가린다.
//   · 그 밖의 AI — 재는 법을 모른다(표에 없다). 알리지 않는다 = «모름».
//  둘 다 0.1초 안쪽이라(맥 실측 0.08 · 0.04초) 자주 재도 부담이 작다 — 그래도 로그인 전인 AI 만 짧게, 로그인된 AI 는 길게 잰다(아래).

/** 재는 명령 하나 — args 는 그 AI 의 실행 파일 뒤에 붙는다(실행 파일은 카탈로그 HARNESSES 의 bin). */
export interface LoginProbe {
  args: readonly string[];
  /** 명령의 끝 — code: 종료 코드(못 띄웠으면 null) · stdout · stderr. 답은 참 · 거짓 · 모름(null). */
  read(o: { code: number | null; stdout: string; stderr: string }): boolean | null;
}

/**
 * claude 의 답 — stdout 의 JSON 에서 loggedIn 하나만. 불(boolean)이 아니면 모름.
 *  옛 Claude Code(그 명령을 모른다)는 JSON 이 없어 모름이 된다 — 로그인 전으로 접지 않는다.
 */
export function readClaudeAuthStatus(o: { code: number | null; stdout: string }): boolean | null {
  const s = String(o.stdout ?? "");
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  let j: unknown;
  try { j = JSON.parse(s.slice(a, b + 1)); } catch { return null; }
  const v = j && typeof j === "object" ? (j as { loggedIn?: unknown }).loggedIn : undefined;
  return typeof v === "boolean" ? v : null;
}

/** codex 의 답 — 0 이면 로그인, 1 이면서 «Not logged in» 이면 로그인 전. 그 밖(못 띄움 · 다른 오류)은 모름. */
export function readCodexLoginStatus(o: { code: number | null; stdout: string; stderr: string }): boolean | null {
  if (o.code === 0) return true;
  if (o.code === 1 && /not logged in/i.test(`${o.stdout ?? ""}\n${o.stderr ?? ""}`)) return false;
  return null;
}

/** 로그인을 잴 줄 아는 AI — 키는 카탈로그(HARNESSES)의 key. */
export const LOGIN_PROBES: Readonly<Record<string, LoginProbe>> = Object.freeze({
  claude: Object.freeze({ args: Object.freeze(["auth", "status", "--json"]), read: readClaudeAuthStatus }),
  codex: Object.freeze({ args: Object.freeze(["login", "status"]), read: readCodexLoginStatus }),
});

/** 깔린 AI 가운데 로그인을 잴 줄 아는 것(깔린 순서 그대로). */
export function loginProbeKeys(installed: readonly string[]): string[] {
  return installed.filter((k) => Object.hasOwn(LOGIN_PROBES, k));
}

// ── 다시 잴 때 ────────────────────────────────────────────────────────────────
//  로그인 전인 AI 는 막 로그인하는 중일 수 있다(앱의 [연결] · 터미널) — 처음 여덟 번(2분)은 15초마다, 그 뒤로는 1분마다 잰다.
//  로그인된 AI 는 로그아웃을 알려고 5분마다 잰다. 앱이 AI 를 깔거나 로그인한 뒤 알리는 파일(LOGIN_POKE_FILE)이 바뀌면 곧바로 다시 잰다.
export const LOGIN_FAST_MS = 15_000;
export const LOGIN_FAST_TRIES = 8;
export const LOGIN_SLOW_MS = 60_000;
export const LOGIN_OK_MS = 5 * 60_000;
/** 앱이 «이 PC 의 AI 를 깔았다 · 로그인했다» 고 알리는 파일 이름(~/.lively/ 아래) — 내용은 보지 않고 바뀐 시각만 본다. */
export const LOGIN_POKE_FILE = "ai-login-changed";

/**
 * 이번에 잰 답 다음에 언제 다시 잴까(ms 뒤). misses = 지금까지 이어서 «로그인 전 · 모름» 이었던 횟수(이번 것 포함).
 *  slow — 이번 확인이 시간 초과로 끊겼다. 5분 뒤에 다시 잰다: 윈도우는 셸(cmd.exe)을 거쳐 띄워 시간 초과 때 cmd.exe 만 끝나고 걸린 AI 프로세스가
 *   남을 수 있다 — 15초마다 다시 띄우면 그런 프로세스가 쌓인다(격리 리뷰 2026-12-14).
 */
export function nextLoginCheckIn(loggedIn: boolean | null, misses: number, slow = false): number {
  if (slow || loggedIn === true) return LOGIN_OK_MS;
  return misses < LOGIN_FAST_TRIES ? LOGIN_FAST_MS : LOGIN_SLOW_MS;
}

/**
 * 알릴 표 — 앞서 알린 것(prev)에 이번에 잰 것(measured)을 덮는다. 이번에 «모름» 이면 앞의 답을 지킨다
 *  (한 번의 시간 초과로 로그인된 PC 를 «모름» 으로 떨구지 않는다). 깔린 목록(installed)에 없는 AI 는 뺀다(지워진 AI).
 */
export function mergeLogins(prev: Readonly<Record<string, boolean>>, measured: Readonly<Record<string, boolean | null>>, installed: readonly string[]): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const k of loginProbeKeys(installed)) {
    const m = Object.hasOwn(measured, k) ? measured[k] : null;
    if (typeof m === "boolean") out[k] = m;
    else if (Object.hasOwn(prev, k)) out[k] = prev[k];
  }
  return out;
}

/** 두 표가 같은 사실인가(키 순서는 보지 않는다). */
export function sameLogins(a: Readonly<Record<string, boolean>>, b: Readonly<Record<string, boolean>>): boolean {
  const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a[k] === b[k]);
}
