// 토큰을 갱신할 때 쓸 OAuth 앱 정하기 — 구글 · 마이크로소프트 · 리니어가 함께 쓰는 규칙 한 벌(#6921).
//
//  매니지드는 동의와 교환을 CP 릴레이가 대신해 워크스페이스 금고에 앱(client_id · secret)이 없다. 그런데 액세스 토큰은 1시간(구글 · 마이크로소프트)이나
//  24시간(리니어)이면 끝나고, 갱신에는 그 토큰을 발급한 앱이 있어야 한다. 그래서 CP 가 같은 앱을 공유 게이트웨이의 환경 변수
//  `<앱>_OAUTH_CLIENT_ID` · `<앱>_OAUTH_CLIENT_SECRET` 으로 싣는다(lvly-cloud deploy/lvly-gw.sh). 게이트웨이는 이미 모든 워크스페이스의 토큰을 푸는
//  CONNECTOR_SECRET_KEY 를 쥐고 있어 신뢰 경계가 넓어지지 않는다(#4211).
//  새 앱을 릴레이로 붙이면 이 함수에 접두만 넘긴다 — 규칙을 앱마다 다시 쓰면 하나가 빠진다(리니어가 그렇게 빠져 연결 다음 날 수집이 끊겼다).

export interface OAuthAppClient { client_id: string; client_secret: string }

/** 환경 변수로 실린 플랫폼 앱. **둘 다** 있을 때만 — 반쪽이면 교환 · 갱신이 invalid_client 로 죽는다. */
export function envOAuthClient(prefix: string, env: NodeJS.ProcessEnv = process.env): OAuthAppClient | null {
  const client_id = env[`${prefix}_OAUTH_CLIENT_ID`]?.trim();
  const client_secret = env[`${prefix}_OAUTH_CLIENT_SECRET`]?.trim();
  return client_id && client_secret ? { client_id, client_secret } : null;
}

/** 릴레이로 연결한 토큰은 플랫폼 앱이 발급한 것이다 — 이때 갱신할 수 있는 앱(없으면 null). */
export function relayOAuthClient(prefix: string, env: NodeJS.ProcessEnv = process.env): OAuthAppClient | null {
  return env[`${prefix}_OAUTH_RELAY_URL`]?.trim() ? envOAuthClient(prefix, env) : null;
}

/**
 * 갱신에 쓸 앱. ⚠ **릴레이면 플랫폼이 먼저다** — 금고에 다른 앱이 들어 있어도 그걸로는 갱신이 안 된다(발급한 앱으로만 갱신된다).
 *  직결(셀프호스팅)은 금고가 먼저이고, 금고에 없거나 읽지 못하면 환경 변수의 앱을 쓴다.
 */
export async function resolveOAuthAppClient(
  prefix: string, vaultClient: () => Promise<{ client_id: string; client_secret?: string } | null>, env: NodeJS.ProcessEnv = process.env,
): Promise<(OAuthAppClient & { source: "platform" | "vault" }) | null> {
  const relay = relayOAuthClient(prefix, env);
  if (relay) return { ...relay, source: "platform" };
  const v = await vaultClient().catch(() => null);
  if (v?.client_id && v.client_secret) return { client_id: v.client_id, client_secret: v.client_secret, source: "vault" };
  const platform = envOAuthClient(prefix, env);
  return platform ? { ...platform, source: "platform" } : null;
}
