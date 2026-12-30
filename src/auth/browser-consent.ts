import type { IncomingHttpHeaders } from "node:http";
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import { verifyState, withConsentWorkspace } from "../org/credentials/oauth-broker.js";
import { AI_SURFACE_REFUSAL, fromAiSurface } from "./ai-surface.js";
import { parseSessionCookie, userFromSession } from "./sessions.js";

// 직접 돌아온 브라우저에서만 쓴다. 중계 서버가 마치는 연결은 별도의 서명 검증을 거친다.
// 완료와 취소 양쪽 모두 서명된 워크스페이스 안에서 현재 세션을 대조한 후에만 처리한다.
export async function withBrowserConsent<T>(
  state: string, headers: IncomingHttpHeaders, finish: () => Promise<T>,
  sessionUser: (id: string) => Promise<LivelyUser | null> = userFromSession,
): Promise<T> {
  return withConsentWorkspace(state, async () => {
    const { m, by } = verifyState(state);
    if (fromAiSurface(headers)) throw new HttpError(403, AI_SURFACE_REFUSAL);
    const session = parseSessionCookie(headers.cookie);
    const user = session ? await sessionUser(session) : null;
    if (!user) throw new HttpError(401, "라이블리에 로그인한 브라우저에서 연결을 다시 시작해 주세요.");
    if (user.userId !== (by ?? m)) throw new HttpError(403, "연결을 시작한 계정과 로그인한 계정이 다릅니다. 같은 계정으로 다시 연결해 주세요.");
    if (by && by !== m) {
      // 다른 사람의 계정을 대상으로 삼을 수 없다. 에이전트의 현재 책임자·관리자 권한을 다시 확인한다.
      const agent = await (await import("../v6/record/agent-member.js")).agentOfMember(m);
      if (!agent) throw new HttpError(403, "계정을 연결할 에이전트를 확인할 수 없습니다.");
      const { agentForOwner, retiredRefusal } = await import("../capabilities/agent-owned.js");
      const current = await agentForOwner({ agent: agent.key }, user, { source: "web" }, "바깥 앱 계정");
      if (current.stage === "retired") throw retiredRefusal(current, "바깥 앱 계정");
    }
    return finish();
  });
}
