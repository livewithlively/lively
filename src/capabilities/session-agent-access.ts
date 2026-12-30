import type { LivelyUser } from "../context.js";
import type { CapabilityCtx } from "./types.js";
import { currentWorkspaceId } from "../agent-runtime/ports.js";

// 한 사람이 여러 대화에 들어갈 수 있어도 대화에 발급한 자격은 다른 대화를 대신하지 않는다.
export function matchesSessionCredential(user: LivelyUser, session?: string | null): boolean {
  const bound = user.sessionCredential;
  return !bound || (bound.workspaceId.toLowerCase() === currentWorkspaceId().toLowerCase()
    && (!session || bound.sessionId === session));
}

function personalOrigin(user: LivelyUser, ctx?: CapabilityCtx): boolean {
  return !!user?.userId && !user.appId && !user.appServer && !user.appAddress
    && user.appJobId == null && user.appCallId == null && !user.entrustedBy && !ctx?.source?.startsWith("app");
}

export function directConversation(user: LivelyUser, ctx?: CapabilityCtx, session = ctx?.session): boolean {
  return personalOrigin(user, ctx) && !user.run && user.toolCeiling == null && matchesSessionCredential(user, session);
}

// 개인 기억 조회·저장과 담당 안내에 실리는 고정 기억의 호출자 조건을 함께 검사한다.
// 실제 기억의 주인, 비공개 여부, 현재 담당과 실행 신원은 각 저장소에서 다시 확인한다.
export function personalMemoryCaller(user: LivelyUser, ctx?: CapabilityCtx): boolean {
  if (!personalOrigin(user, ctx) || user.oauthClientId || user.tokenSource === "surface"
      || ctx?.batch || ctx?.incognito || ctx?.nested) return false;
  return user.run ? !user.run.grant && !user.sessionCredential : directConversation(user, ctx);
}
