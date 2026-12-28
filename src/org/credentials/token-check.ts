// 붙여 넣은 개인 토큰의 확인 결과를 토큰 옆에 남긴다 (#6921).
//
//  종전에는 저장 직후의 확인 결과가 알림으로 한 번 뜨고 사라졌고, 연결 상태는 «토큰이 저장돼 있나» 만 보았다.
//   그래서 방금 거절된 토큰도 «연결됨» 이었다. 여기서 정한 값을 칸의 meta 에 적고, 연결 상태(member-collect)가 그 값을 읽는다.
//
//  토큰은 지우지 않는다(#1881 F9 결정 그대로) — 우리가 못 물어본 것일 수 있고, 사람이 다시 시도할 수 있어야 한다.
//   바뀐 것은 «연결됨» 이라고 말하지 않는 것뿐이다.
//
//  state 넷:
//   ok        앱이 이 토큰을 받아들였다.
//   rejected  앱이 이 토큰을 거절했다 — 다시 넣어야 한다.
//   unchecked 새로 넣은 토큰인데 아직 못 물어봤다(네트워크 · 요청 제한 · 앱 장애). 잠시 뒤 다시 묻는다.
//   untested  이 기록이 생기기 전부터 있던 토큰인데 아직 못 물어봤다. 쓰던 연결이므로 종전처럼 연결된 것으로 본다.
import type { VerifyResult } from "./credential-verify.js";

/** meta 안의 칸 이름. 사용자가 보낸 meta 의 같은 칸은 버린다(saveOwnCredential) — 이 값은 서버만 적는다. */
export const TOKEN_CHECK_KEY = "token_check";
export type TokenCheckState = "ok" | "rejected" | "unchecked" | "untested";
export interface TokenCheck { state: TokenCheckState; at: string; message: string }

/** 결과를 남기는 종류 — 사람이 붙여 넣는 앱 토큰만. AI 로그인(claude · codex)은 제 상태판이 따로 있다. */
const CHECKED: ReadonlySet<string> = new Set(["figma_token", "clickup_token", "zotero_token", "github_pat", "gitlab_pat"]);

/**
 * 이 칸의 토큰을 확인 대상으로 보나 — 개인 토큰만.
 *  [GitHub 연결]의 토큰 묶음은 같은 칸(github_pat)을 쓰지만 만료 갱신과 끊김을 앱 연결이 따로 다룬다. meta 의 표지는 github-token-source.isGithubAppToken 과 같다.
 */
export function isCheckedToken(kind: string, meta?: Record<string, unknown> | null): boolean {
  if (!CHECKED.has(String(kind ?? "").toLowerCase())) return false;
  return !(kind === "github_pat" && !!meta && (meta.expires_at !== undefined || meta.token_type !== undefined));
}

export function tokenCheckOf(meta: Record<string, unknown> | null | undefined): TokenCheck | null {
  const c = meta?.[TOKEN_CHECK_KEY] as Partial<TokenCheck> | null | undefined;
  if (!c || typeof c !== "object") return null;
  if (c.state !== "ok" && c.state !== "rejected" && c.state !== "unchecked" && c.state !== "untested") return null;
  return { state: c.state, at: typeof c.at === "string" ? c.at : "", message: typeof c.message === "string" ? c.message : "" };
}

export function withoutTokenCheck(meta: Record<string, unknown>): Record<string, unknown> {
  const { [TOKEN_CHECK_KEY]: _drop, ...rest } = meta;
  return rest;
}

/** 새로 넣은 토큰의 첫 확인 → 남길 값. */
export function firstCheck(r: VerifyResult, now: Date): TokenCheck {
  return { state: r.token === "rejected" ? "rejected" : r.token === "accepted" ? "ok" : "unchecked", at: now.toISOString(), message: r.message };
}

/**
 * 이미 있던 토큰을 다시 물어본 결과 → 남길 값. **못 물어본 것으로는 판정을 바꾸지 않는다** — 바깥이 막힌 서버에서
 *  쓰던 연결이 하루아침에 «확인 못 함» 이 되면 안 된다. 때만 새로 적어 곧바로 또 묻지 않게 한다.
 */
export function nextCheck(prev: TokenCheck | null, r: VerifyResult, now: Date): TokenCheck {
  if (r.token) return firstCheck(r, now);
  return prev ? { ...prev, at: now.toISOString() } : { state: "untested", at: now.toISOString(), message: r.message };
}

/** 다시 물을 때가 됐나 — 못 물어본 것은 금방, 거절된 것은 한 시간, 통한 것은 하루. 기록이 없으면 지금. */
const AGAIN_MS: Readonly<Record<TokenCheckState, number>> = { unchecked: 20_000, rejected: 3_600_000, untested: 3_600_000, ok: 86_400_000 };
export function checkDue(c: TokenCheck | null, nowMs: number): boolean {
  if (!c) return true;
  const at = Date.parse(c.at);
  return !Number.isFinite(at) || nowMs - at >= AGAIN_MS[c.state];
}

/** 연결로 치지 않는 토큰인가. */
export function blocksLink(c: TokenCheck | null): boolean {
  return c?.state === "rejected" || c?.state === "unchecked";
}

/**
 * 그 앱의 칸이 여럿일 때 이 사람의 연결 — 쓸 수 있는 칸이 하나라도 있으면 연결이다.
 *  없으면 왜인지: 못 물어본 칸이 있으면 그것(기다리면 풀릴 수 있다), 아니면 거절.
 */
export interface TokenStanding { held: boolean; check: TokenCheck | null }
export function standingOf(rows: ReadonlyArray<{ kind: string; has_secret: boolean; meta: Record<string, unknown> }>, kind: string): TokenStanding {
  const mine = rows.filter((r) => r.kind === kind && r.has_secret);
  const checks = mine.map((r) => (isCheckedToken(kind, r.meta) ? tokenCheckOf(r.meta) : null));
  const blocked = checks.filter((c): c is TokenCheck => blocksLink(c));
  if (!mine.length || blocked.length < mine.length) return { held: mine.length > 0, check: null };
  return { held: true, check: blocked.find((c) => c.state === "unchecked") ?? blocked[0]! };
}
