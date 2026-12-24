// AWS per-user 자격 해소(#746) — org IAM role 을 요청자 귀속(RoleSessionName=memberId)으로 assume 해 STS 단기자격 반환.
//  SigV4 프록시(mcp-proxy sigv4 auth 모드) 공용. role_arn·region·service 는 org_credential(kind=aws_role_arn) meta 에서
//  (관리자 등록) — 엔드포인트별 SigV4 service 가 달라 코드 하드코딩 안 함. 15분 자격이라 (member,scope)별 캐시.
import { assumeRole, resolveGatewayBaseCreds } from "./aws-broker.js";
import { GATEWAY_OWNER, listSecretsByKindPublic, memberOwner, resolveMemberSecret } from "../../org/credentials/member-secret-store.js";
import type { AwsCreds } from "./aws-sigv4.js";
import { perTenantState } from "../../org/tenant-context.js";

export interface MemberAwsCreds { creds: AwsCreds; region: string; service: string }

interface CacheEntry { v: MemberAwsCreds; expEpochMs: number }
const memory = perTenantState(() => new Map<string, CacheEntry>());   // 구성원 id 는 워크스페이스마다 겹친다
const SKEW_MS = 60000; // 만료 1분 전 갱신(요청 중 만료 방지)

// aws_role_arn 자격 meta: role_arn, region, external_id?, service?(기본 execute-api). role 등록은 org_credential(admin) 전용.
export async function assumeMemberRole(memberId: string, scopeKey = ""): Promise<MemberAwsCreds> {
  const cache = memory(), key = memberId + " " + scopeKey;
  const hit = cache.get(key);
  if (hit && hit.expEpochMs > Date.now() + SKEW_MS) return hit.v;
  // per-user 오버라이드 체인: 멤버 오버라이드(관리자 지정 owner=member) 우선 → org 디폴트. 멤버 self-set 은 거부돼 안전(오버라이드=admin 전용).
  const resolved = await resolveMemberSecret(memberId, "aws_role_arn", { scopeKey, allowFallback: true });
  if (!resolved) throw new Error("AWS role 미등록 — 관리자가 org_credential(kind=aws_role_arn)에 role_arn·region 을 meta 로 등록해야 합니다");
  const meta = resolved.meta ?? {};
  const roleArn = String(meta.role_arn || "");
  const region = String(meta.region || "");
  const service = String(meta.service || "execute-api");
  if (!roleArn || !region) throw new Error("aws_role_arn 자격 meta 에 role_arn·region 이 필요합니다");
  const base = await resolveGatewayBaseCreds();
  if (!base) throw new Error("게이트웨이 AWS 베이스 자격 없음(env 또는 EC2 인스턴스 프로파일) — STS assume 불가");
  const t = await assumeRole({ roleArn, region, memberId, externalId: meta.external_id ? String(meta.external_id) : undefined, durationSeconds: 900, baseCreds: base, now: new Date() });
  const creds: AwsCreds = { accessKeyId: t.accessKeyId, secretAccessKey: t.secretAccessKey, sessionToken: t.sessionToken };
  const v: MemberAwsCreds = { creds, region, service };
  cache.set(key, { v, expEpochMs: Date.parse(t.expiration) || (Date.now() + 900000) });
  return v;
}

/**
 * 이 사람이 쓸 수 있는 역할(#6813) — 구분 이름과 리전만. 샌드박스의 AWS 프로필이 된다(kit/cli/aws-credential-process.mjs).
 *  고르는 순서는 발급(resolveMemberSecret)과 같다: 같은 구분 이름이면 구성원 칸이 이긴다. 그 칸이 덜 채워졌으면 발급도 거절하므로 여기서도 뺀다.
 */
export async function memberAwsRoles(memberId: string): Promise<Array<{ scope: string; region: string }>> {
  const rows = await listSecretsByKindPublic("aws_role_arn"), byScope = new Map<string, Record<string, unknown>>();
  for (const owner of [GATEWAY_OWNER, memberOwner(memberId)]) for (const r of rows) if (r.owner === owner) byScope.set(r.scope_key, r.meta);
  return [...byScope].flatMap(([scope, m]) => (m.role_arn && typeof m.role_arn === "string" && m.region && typeof m.region === "string" ? [{ scope, region: m.region }] : []));
}
