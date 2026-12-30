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

// 정식 실행도 지식을 읽고 저장한 이력을 남긴다. 앱이 대신 호출한 이력은 개인 대화에 섞지 않는다.
export function sessionOrigin(user: LivelyUser, ctx?: CapabilityCtx): boolean {
  return personalOrigin(user, ctx) && !isIndirectRequest(user, ctx) && matchesSessionCredential(user, ctx?.session);
}

// 업무 실행과 사람의 직접 요청을 구분한다. 앱의 대리 호출을 본인의 요청으로 인정하지 않는다.
export function directPersonRequest(user: LivelyUser, ctx?: CapabilityCtx): boolean {
  return sessionOrigin(user, ctx) && !user.run && user.toolCeiling == null;
}

// 다른 실행기가 바깥 세션의 환경을 이어받았을 때도 이름·과업 변경과 같은 기준을 적용한다.
export async function matchesSessionHarness(ctx?: CapabilityCtx): Promise<boolean> {
  if (!ctx?.session || !ctx.agent) return !ctx?.nested;
  const { foreignSessionCaller } = await import("./nested-caller.js");
  return !await foreignSessionCaller(ctx.session, ctx);
}

function isIndirectRequest(user: LivelyUser, ctx?: CapabilityCtx): boolean {
  return !!user.oauthClientId || user.tokenSource === "surface" || !!ctx?.batch || !!ctx?.nested;
}

// 개인 기억 조회·저장과 담당 안내에 실리는 고정 기억의 호출자 조건을 함께 검사한다.
// 실제 기억의 주인, 비공개 여부, 현재 담당과 실행 신원은 각 저장소에서 다시 확인한다.
export function personalMemoryCaller(user: LivelyUser, ctx?: CapabilityCtx): boolean {
  if (ctx?.incognito) return false;
  if (!user?.run) return directPersonRequest(user, ctx);
  return personalOrigin(user, ctx) && !isIndirectRequest(user, ctx) && !user.run.grant && !user.sessionCredential;
}
