// 고객 기기의 게스트에서 구성원 홈에 심을 키트 (#6707). 노드 에이전트 번들에 실린다.
//  세션이 라이블리의 도구와 훅을 쓰려면 홈에 키트와 그 사람의 토큰이 있어야 한다. 중앙은 DB 와 묶음 생성기로 바로 만들지만 노드에는 없다.
//  그래서 심는 순서는 중앙과 같은 코드(terminal/member-kit-seed.ts)가 맡고, 재료만 서버에서 노드 토큰으로 받는다(routes.ts /node/guest-kit).
import type { LivelyUser } from "../context.js";
import type { GatewayCapabilities } from "../sessions/gateway-capabilities.js";
import { userSlug } from "../terminal/profiles.js";

export function guestKitDeps(o: { gateway: string; nodeToken: string; member: string; request?: typeof fetch }): Required<NonNullable<GatewayCapabilities["kitSeedDeps"]>> {
  const base = o.gateway.replace(/\/+$/, ""), request = o.request ?? fetch;
  const ask = async (method: "GET" | "POST"): Promise<Response> => {
    const r = await request(`${base}/node/guest-kit`, { method, headers: { authorization: `Bearer ${o.nodeToken}` }, signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`guest-kit ${r.status}`);
    return r;
  };
  return {
    //  이 기기의 주인에게만 심는다. 다른 사람의 토큰은 서버도 주지 않는다.
    getMember: async (id) => (userSlug({ userId: id } as LivelyUser) === o.member ? {} : null),
    mintToken: async () => {
      const { token } = await (await ask("POST")).json() as { token?: unknown };
      if (typeof token !== "string" || !token.startsWith("lvk_")) throw new Error("guest-kit token");
      return token;
    },
    buildBundle: async () => Buffer.from(await (await ask("GET")).arrayBuffer()),
    //  서버가 거절한 것만 «통하지 않는다» 다. 답을 받지 못했으면 심어 둔 것을 그대로 쓴다.
    alive: async (token) => !!token && (await request(`${base}/api/ui/me`, { headers: { authorization: `Bearer ${token.trim()}` }, signal: AbortSignal.timeout(15_000) }).then((r) => r.status, () => 0)) !== 401,
  };
}
