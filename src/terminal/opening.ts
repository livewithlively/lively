import { resolveUser, type LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import { conversationPlan, entrySource } from "../agent-runtime/admission.js";
import type { LaunchSource } from "../agent-runtime/launch-plan.js";
import { sessionIsolationReason, supportsSessionIsolation } from "../agent-runtime/session-asset-plan.js";
import { conversationRuntime, sessionAssetChoices, splitChoices } from "../agent-runtime/entry-settings.js";
import { readPreferences, savePreferences } from "../agent-runtime/conversation-settings.js";
import { withTx } from "../db/client.js";
import { currentWorkspaceId } from "../agent-runtime/ports.js";
import { readGuide } from "../agent-runtime/guide-store.js";
import { conversationAgent, recordEntry, releaseEntry } from "../agent-runtime/session-ledger.js";
import { withInitialAgent } from "./initial-agent.js";
import { nodeSupports } from "../node/registry.js";
import type { CreateInput, SessionInfo } from "./catalog.js";

export function sessionChoices(raw: unknown): CreateInput["sessionAssets"] {
  if (raw === undefined) return undefined;
  const r = sessionAssetChoices.safeParse(raw);
  if (!r.success) throw new HttpError(400, "이 대화에 넣을 앱과 도구의 목록을 확인하세요.");
  const { apps_off, ...selection } = r.data;
  const choices = apps_off?.length ? { ...selection, apps_off } : selection;
  splitChoices(choices);
  return Object.keys(choices).length ? choices : undefined;
}

export function needsOpening(input: CreateInput): boolean {
  return !(input.incognito || input.loginFor || input.reuseId || input.kind === "login" || input.harness === "shell");
}

export function checkOpening(user: LivelyUser, input: CreateInput): void {
  if (input.requestSettings && !input.initialPrompt?.trim()) throw new HttpError(400,"이번 요청의 답변 방식은 요청문과 함께 입력해 주세요.");
  if (input.sessionSettings && input.readOnly) throw new HttpError(400,"읽기 전용 대화에는 작업 메모와 답변 방식을 저장할 수 없습니다.");
  if (!input.sessionAssets && !input.sessionSettings && !input.requestSettings) return;
  if (input.sessionAssets && !supportsSessionIsolation(input.harness)) throw new HttpError(400,sessionIsolationReason);
  if (!needsOpening(input) || input.resume || input.appId) throw new HttpError(400, "새 대화에서 사용할 앱과 도구를 선택해 주세요.");
  if (!user.userId || user.run || user.appServer || user.appId || user.toolCeiling != null) {
    throw new HttpError(403, "대화를 여는 구성원만 앱과 도구를 선택할 수 있습니다.");
  }
}

export async function openConversationSession(input: CreateInput, member: string, node: string | null,
  launch: () => Promise<SessionInfo>, stop: (id: string) => Promise<unknown>, source?: LaunchSource, previousId?: string, deferredPrompt?:string): Promise<SessionInfo> {
  const pre = input.preissued;
  if (!needsOpening(input) || !pre) {
    if (input.sessionAssets || input.sessionSettings || input.requestSettings || input.agentKey) throw new HttpError(400, "새 대화의 신원을 확인해 주세요.");
    return launch();
  }
  if (previousId) {
    // 호출자가 소유를 확인한 원본만 잇는다. 초대받은 사람이 사본을 만들면 자기 설정으로 연다.
    if (input.sessionAssets || input.agentKey || previousId === pre.id) throw new HttpError(400, "이어 열 대화를 확인해 주세요.");
    // 노드는 대화를 띄운 뒤에 상태를 적으므로 부르는 쪽이 그때 담당을 옮긴다.
    if (!node) input.carryHeldFrom = previousId;
    if (input.kind === "human" || input.kind === "app") {
      const { sessionAgentOf } = await import("../v6/record/session-agent.js");
      input.agentKey = await sessionAgentOf(previousId,member) ?? undefined;
      const previous = await readPreferences(previousId,member);
      if (previous.revision !== "0" && !input.readOnly) input.sessionSettings = previous.values;
    }
  }
  return withInitialAgent(input,member,node,async () => {
    // 이어 여는 대화는 원래 대화를 맡고 있는 담당이 잇는다. 그사이 기본 담당이 바뀌었어도 원문을 새 담당에게 넘기지 않는다.
    const [guide, agentKey] = await Promise.all([readGuide(),input.agentKey ?? conversationAgent(previousId ?? pre.id,member)]);
    let ceilings;
    if (input.sessionAssets?.tools !== undefined) {
      const { BearerVerifier } = await import("../auth/bearer.js");
      const user = pre.mcpToken && resolveUser({ authInfo: await new BearerVerifier().verifyAccessToken(pre.mcpToken) });
      if (!user || user.userId !== member || user.sessionCredential?.sessionId !== pre.id) {
        throw new HttpError(403,"이 대화에 발급한 자격을 확인해 주세요.");
      }
      const { sessionToolNames } = await import("../capabilities/operation-catalog.js");
      ceilings = { tools: { allowed: await sessionToolNames(user,input.readOnly ?? false,input.sessionAssets.apps) } };
    }
    const { selection, off } = splitChoices(input.sessionAssets);
    const decision = conversationPlan({
      workspaceId: currentWorkspaceId(), member, sessionId: pre.id, agentKey,
      source: source ?? entrySource({ ...input, viaToken: !!input.creationOrigin }), harness: input.harness,
      node, guide, ceilings, revision: guide.revision, appId: input.appId, session: selection,
      runtime: conversationRuntime(input), preferences:input.sessionSettings, request:input.requestSettings,
      prompt:deferredPrompt ?? input.initialPrompt, defaultAgent:input.agentKey ? null : agentKey,
    });
    if (!decision.ok) throw new HttpError(400, "이 대화에 적용할 실행 설정을 확인해 주세요.");
    const runId = "session:" + pre.id;
    const { prepareSessionAssets, handoffSessionAssets, endSessionAssets } = await import("../agent-runtime/session-assets.js");
    let noted = false;
    try {
      const preparation = { plan: decision.plan, runId, memberId: member,
        harness: input.harness, preissued: pre, appId: input.appId, off,
        conversation: input.kind === "human" || input.kind === "app",
        canGuard: !!(pre.mcpToken && pre.hookToken && !input.readOnly && input.kind === "human" &&
          supportsSessionIsolation(input.harness) && (!node || nodeSupports(node,"sessionAssetsV3")) &&
          await (await import("../org/store/tokens.js")).supportsSessionCredentials()) };
      input.assetScope = previousId ? await handoffSessionAssets({ ...preparation, previousId })
        : await prepareSessionAssets(preparation);
      if (input.assetScope && node && !nodeSupports(node,"sessionAssetsV2")) {
        throw new HttpError(409, "이 컴퓨터의 라이블리를 업데이트해야 대화별 실행 설정을 적용할 수 있습니다.");
      }
      if (!input.readOnly) {
        const parent=previousId ?? input.creationOrigin?.parentSession ?? input.carryAppsFrom;
        const conversation=input.fork ?? input.resume, inherited=conversation && (previousId ?? conversation);
        const settings=input.sessionSettings;
        if(settings) await withTx(async db=>{
          await recordEntry(decision.plan,parent,input.appId,db,inherited);
          await savePreferences(db,pre.id,member,"0",settings,true);
        });
        else await recordEntry(decision.plan,parent,input.appId,undefined,inherited);
        noted=true;
      }
      const result = await launch();
      if (result.id === pre.id) return result;
      // 선택한 범위를 무시하는 예전 노드에서는 시작하지 않는다. 선택 없는 예전 대화의 호환성은 유지한다.
      if (input.assetScope) {
        await stop(result.id);
        throw new HttpError(409, "실행 컴퓨터가 대화의 도구 설정을 적용하지 못했습니다.");
      }
      if (noted) await releaseEntry(pre.id,member,!!input.sessionSettings);
      return result;
    } catch (error) {
      if (input.assetScope) await endSessionAssets(pre.id,runId).catch(() => logger.warn({ id: pre.id }, "시작하지 못한 도구 배정을 닫지 못했습니다."));
      if (noted) await releaseEntry(pre.id,member,!!input.sessionSettings).catch(() => logger.warn({ id: pre.id }, "시작하지 못한 대화의 이력을 정리하지 못했습니다."));
      throw error;
    }
  },stop);
}
