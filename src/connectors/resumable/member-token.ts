// 파일 앱 수집기의 토큰(#6921) — 켠 사람의 연결(token_source=member:<id>)에서 요청마다 꺼낸다. 만료 판별 · 갱신은 AI 도구와 같은 부품이다
//  (수집과 도구가 따로 갱신하면 한쪽이 상대의 갱신 토큰을 죽인다 — microsoft-token-source 머리말).
import { NotConnected, resolveConnectorConfig } from "../config.js";
import { FILE_APPS, type FileAppId } from "../../org/credentials/file-app-oauth.js";
import { resolveMemberSecret } from "../../org/credentials/member-secret-store.js";

export async function boundCollectorSource(app: FileAppId): Promise<string> {
  const a = FILE_APPS[app];
  const src = String((await resolveConnectorConfig(app)).token_source ?? "").trim();
  const id = src.startsWith("member:") ? src.slice(7).trim() : "";
  if (!id) throw new NotConnected(`${a.label}를 연결한 사람이 정해지지 않았습니다. [가져오기]에서 ${a.label}를 연결하세요.`);
  const { resolveOAuthMemberSecret, resolveProxyBearer } = await import("../../org/credentials/oauth-proxy-auth.js");   // config 쪽 import 순환을 피한다
  const slot = await resolveOAuthMemberSecret(id, a.kind, { scopeKey: "", allowFallback: false }, resolveMemberSecret);
  if (!slot?.secret) throw new NotConnected(`${a.label} 연결이 없습니다. [가져오기]에서 ${a.label}를 다시 연결하세요.`);
  return resolveProxyBearer(slot, a.kind);
}
