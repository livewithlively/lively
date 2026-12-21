// 빌린 로그인 → 하네스가 읽는 파일(#5999) — **순수**. 접근 토큰만 쓴다: 갱신 토큰이 섞여 와도 파일에 적지 않는다(갱신은 그 사람 자리에서만 —
//  두 곳이 같은 갱신 토큰을 쓰면 그 사람의 로그인이 끊긴다).
import type { CollectProvider } from "../run-provider.js";

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

export interface LoginFile {
  /** 임시 홈 아래의 자리. */
  path: string; text: string;
  /** 출력에서 지울 값. */
  secrets: string[];
  /** 이미 지난 로그인인가(만료 시각을 아는 로그인만). */
  expired: boolean;
}

/**
 * 로그인 꼴:
 *  · claude  — `.credentials.json` 의 `claudeAiOauth { accessToken, expiresAt, scopes, subscriptionType, rateLimitTier }`(감싼 채로도 속만으로도).
 *              ⚠ env 로 주면 커넥터가 안 뜬다(실측) — 파일이어야 한다.
 *  · chatgpt — `auth.json { auth_mode, tokens { id_token, access_token, account_id } }`. last_refresh 는 **지금**으로 적는다(오래된 값이면 codex 가
 *              갱신하려 든다).
 *  토큰이 없으면 null.
 */
export function loginFileOf(provider: CollectProvider, raw: unknown, nowMs: number): LoginFile | null {
  if (!isRec(raw)) return null;
  if (provider === "claude") {
    const o = isRec(raw.claudeAiOauth) ? raw.claudeAiOauth : raw;
    const accessToken = str(o.accessToken);
    if (!accessToken) return null;
    const expiresAt = typeof o.expiresAt === "number" ? o.expiresAt : null;
    return {
      path: ".claude/.credentials.json", secrets: [accessToken], expired: expiresAt != null && expiresAt <= nowMs,
      text: JSON.stringify({ claudeAiOauth: {
        accessToken, ...(expiresAt != null ? { expiresAt } : {}), scopes: Array.isArray(o.scopes) ? o.scopes : [],
        subscriptionType: o.subscriptionType ?? null, rateLimitTier: o.rateLimitTier ?? null,
      } }),
    };
  }
  const t = isRec(raw.tokens) ? raw.tokens : {};
  const access = str(t.access_token), id = str(t.id_token);
  if (!access || !id) return null;
  return {
    path: ".codex/auth.json", secrets: [access, id], expired: false,
    text: JSON.stringify({
      auth_mode: raw.auth_mode ?? "chatgpt", OPENAI_API_KEY: null,
      tokens: { id_token: id, access_token: access, refresh_token: "", account_id: t.account_id ?? null }, last_refresh: new Date(nowMs).toISOString(),
    }),
  };
}
