// 신원·앱 검사를 마친 서버에서만 만든 사실을 공통 판정에 넘긴다. 원문, 셸 인수,
// 인증값과 확보한 자료는 이 구조에 넣지 않는다.
import { CONTRACT_VERSION, manualWake, type PolicyInput, type Requester, type RunPolicy, type RunSetup } from "./contract.js";
import { choosePurpose, type Guide, type Purpose } from "./guidance.js";
import { launchDecision, requesterKeyOf, type LaunchDecision, type LaunchSource } from "./launch-plan.js";
import type { Settings, SettingCeilings, SettingLayers } from "./settings.js";
import { sessionPreferences, requestPreferences, type SessionPreferences, type RequestPreferences, type ConversationRuntime } from "./entry-settings.js";

export function entrySource(i: {
  kind?: string | null; projectId?: number | null; appId?: string | null;
  local?: boolean; viaToken?: boolean; collectRun?: unknown; managed?: string;
}): LaunchSource {
  if (i.local) return "local";
  if (i.collectRun || i.kind === "collect" || i.kind === "distill") return "collect";
  if (i.kind === "onboarding" || i.kind === "helper") return "onboarding";
  if (i.kind === "delegate") return "delegate";
  if (i.kind === "cron" || i.kind === "managed" || i.managed) return "schedule";
  if (i.appId) return "app_call";
  if (i.projectId) return "project";
  return i.viaToken ? "cli" : "web";
}

function guideLayers(guide: Guide, purpose: Purpose): SettingLayers {
  return {
    [guide.revision === "0" ? "product" : "workspace"]: {
      workspaceGuide: guide.common, purposeGuides: guide.purposes,
    }, trigger: { purpose },
  };
}

export interface ConversationStart {
  workspaceId: string;
  sessionId: string;
  member: string;
  source: LaunchSource;
  eventId?: string;
  agentKey: string | null;
  harness: string;
  node: string | null;
  guide: Guide;
  revision: string;
  appId?: string | null;
  session?: Settings;
  /** 선택한 실행 방식과 서버가 이미 검증한 작업 폴더·공개 범위다. */
  runtime?: ConversationRuntime;
  preferences?: SessionPreferences;
  request?: RequestPreferences;
  prompt?: string;
  attachments?: string[];
  defaultAgent?: string | null;
  ceilings?: SettingCeilings;
  parentRunId?: string;
}
export const SESSION_SELECTIONS = ["skills", "subagents", "commands", "hooks", "apps", "tools"] as const;
export function conversationPlan(a: ConversationStart): LaunchDecision {
  const { workspaceId, sessionId, member, agentKey, source, revision } = a;
  const unsupported = Object.keys(a.session ?? {}).find(k => !SESSION_SELECTIONS.some(s => s === k));
  if (unsupported) return { ok: false, code: "settings", field: unsupported };
  if (a.session?.tools !== undefined && !a.ceilings?.tools?.allowed) return { ok:false, code:"settings", field:"tools" };
  const saved = sessionPreferences.safeParse(a.preferences ?? {}), once = requestPreferences.safeParse(a.request ?? {});
  if (!saved.success || !once.success || (once.data.response !== undefined && !a.prompt?.trim())) {
    return {ok:false, code:"settings", field:!saved.success ? "session_settings" : "request_settings"};
  }
  const purpose = source === "app_call" ? "app" : source === "collect" || source === "schedule" || source === "delegate" ? source : "conversation";
  const requester: Requester = {
    actor: { kind: "person", system: "lively", externalId: member, memberId: member, standing: "member", assurance: "proven" },
    createdBy: null, trigger: "message", appId: a.appId ?? null,
  };
  const layers = guideLayers(a.guide, purpose);
  const { approval, continuation, sessionRef, history, isolation, workspaceMode, visibility, ...runtime } = a.runtime ?? {};
  layers.product = {
    ...layers.product, identity:"member", readOnly:false,
    ...(approval ? {approval} : {}), ...(isolation ? {isolation} : {}),
    ...(workspaceMode ? {workspaceMode} : {}), ...(history ? {history} : {}),
    ...(visibility ? {visibility} : {}),
  };
  layers.workspace = { ...layers.workspace, ...(a.defaultAgent ? {defaultAgent:a.defaultAgent} : {}) };
  layers.session = {
    ...a.session, ...saved.data, ...runtime, harness: a.harness,
    ...(agentKey && !a.defaultAgent ? { sessionAgent: agentKey } : {}), ...(a.node ? { node: a.node } : {}),
  };
  layers.request = {
    ...once.data, ...(a.prompt ? {prompt:a.prompt} : {}), ...(a.attachments?.length ? {attachments:a.attachments} : {}),
    ...(continuation ? {continuation} : {}), ...(sessionRef ? {sessionRef} : {}),
  };
  // 앱의 도구·서버 사용은 등록부와 세션별 자산 검사에서 따로 허가한다.
  // 기존 앱이 연 개인 대화는 해당 구성원의 세션으로 유지한다.
  return launchDecision({
    v: CONTRACT_VERSION, workspaceId, sessionId, source, action: a.parentRunId ? "fork" : "start",
    eventId: a.eventId ?? "open", installationId: sessionId, requester, agentKey,
    parentRunId: a.parentRunId, authority: agentKey ? "conversation" : "legacy",
    audience: { scope: "person", placeKey: "lively:session:" + sessionId, memberId: member, hasExternal: false },
  }, {
    workspaceId, identity: { kind: "member", memberId: member }, defaultAgent: null, revision, layers, ceilings: a.ceilings,
    agents: agentKey ? [{ key: agentKey, memberId: "", active: true, mayRequest: true }] : [],
    apps: a.appId ? [{ id: a.appId, enabled: true, mayUse: false, mayRequest: true, version: revision }] : [],
  });
}

export interface AdmittedWork {
  i: PolicyInput;
  workspaceId: string;
  key: string;
  agentMember: string;
  identity: RunPolicy["identity"];
  guide: Guide;
  setup: RunSetup;
  revision: string;
  tools: string[];
  previous?: {
    identity: RunPolicy["identity"]; audience: PolicyInput["audience"]; requester: Requester; version: string;
    runId: string; conversationId: string | null; closed: boolean; execution?: {dutyId?: string | null};
  };
  overrides?: SettingLayers;
}

/** mayAsk, validSignal, 신원·앱·도구 판정 직후 호출한다. 재개는 이미 접수한 주체와
 * 장소가 같아야 하며, 권한을 다시 계산하더라도 기존 처리 구간을 덮지 않는다. */
export function admittedWork(w: AdmittedWork): LaunchDecision {
  const { i, key, identity, agentMember, previous, setup, tools } = w;
  const { requester, workspaceId, audience, runId } = i;
  // 이전 실행의 자리는 저장된 사실로만 대조한다. 구판에서 실행 설정을 기록하지 않은 경우만
  // 최초 재판정 때 해당 업무로 고정한다. 그 뒤에는 설정을 생략해 업무를 바꿀 수 없다.
  if (previous && (previous.runId !== runId || previous.conversationId !== (i.conversationId ?? null) ||
    (previous.execution !== undefined && (previous.execution.dutyId ?? null) !== (i.dutyId ?? null)) ||
    previous.requester.appId !== requester.appId || previous.requester.trigger !== requester.trigger ||
    previous.requester.signalId !== requester.signalId || previous.requester.createdBy !== requester.createdBy ||
    previous.requester.actor.assurance !== requester.actor.assurance || previous.requester.actor.standing !== requester.actor.standing)) {
    return { ok: false, code: "new_session" };
  }
  if (i.mode === "autonomous" && identity.kind !== "agent") return { ok: false, code: "not_allowed" };
  // 관리자가 자기 요청 범위 밖의 에이전트를 깨울 때 실행 권한은 업무의 것이다.
  // 실행을 누른 사람과 실제 계기는 권한 선택과 구분한다.
  const wake = manualWake(requester,i.eventId);
  const purpose = wake ? "manual" : choosePurpose(requester);
  const source: LaunchSource = wake ? "manual" : purpose === "collect" ? "collect" : requester.trigger === "message" ? "messenger" : requester.trigger;
  const sessionId = i.conversationId ?? runId;
  const layers = guideLayers(w.guide, purpose);
  // 목적이 업무에서 정해졌다면 기본 호출 목적보다 앞선다. 호출별 선택은 아래에서 다시 적용한다.
  if (w.overrides?.duty?.purpose !== undefined) delete layers.trigger!.purpose;
  layers.product = { ...layers.product, identity:identity.kind, visibility:[audience.scope], isolation:setup.node ? "native" : "isolated" };
  layers.workspace = { ...layers.workspace, tools, shell:setup.builtin ? ["shell","files","browser"] : [],
    recipients:[audience.placeKey], external:audience.hasExternal };
  layers.trigger = { ...layers.trigger, trigger:requester.trigger, target:i.dutyId ?? key, source:requester.appId ?? requester.actor.system,
    ...(i.conversationId ? {sessionRef:i.conversationId,keepThread:true} : {}) };
  if (i.input) {
    // 원문은 실행기에 남기고, 공통 설정의 입력 한도를 넘는 인용 자료는 번호만 싣는다.
    const attachments = i.input.attachments?.map(a => a.id) ?? [];
    layers.request = {
      ...(i.input.prompt && i.input.prompt.length <= 40000 ? {prompt:i.input.prompt} : {}),
      ...(attachments.length && attachments.every(id => id && id.length <= 512) ? {attachments} : {}),
      ...(i.input.taskId ? {project:"task:"+i.input.taskId} : {}),
    };
  }
  const workspaceTimeout = w.overrides?.workspace?.timeoutSec;
  const timeout = setup.timeoutMin && setup.timeoutMin * 60;
  layers.agent = {
    workspaceMode:setup.home === "fresh" ? "temporary" : setup.home === "own" ? "shared" : "private",
    placement:setup.node ? "node" : "workspace",
    ...(setup.model ? { model: setup.model } : {}), ...(setup.node ? { node: setup.node } : {}),
    ...(setup.effort ? { effort: setup.effort } : {}),
    ...(timeout && (typeof workspaceTimeout !== "number" || timeout < workspaceTimeout) ? { timeoutSec:timeout } : {}),
  };
  for (const [name, settings] of Object.entries(w.overrides ?? {})) {
    const layer = name as keyof SettingLayers;
    // 이미 신원·앱·읽기 전용 제한으로 거른 도구만 넘기고 필수 도구도 유지한다.
    layers[layer] = { ...layers[layer], ...settings, ...(settings.tools !== undefined ? {tools} : {}) };
  }
  return launchDecision({
    v: CONTRACT_VERSION, source, workspaceId, requester, sessionId, agentKey: key, audience,
    eventId: i.eventId || requester.signalId || runId, installationId: i.installationId || requester.appId || sessionId,
    action: previous ? "retry" : "start", dutyId: i.dutyId ?? null,
    authority: identity.kind === "agent" ? "autonomous" : "conversation",
    previous: previous && {
      workspaceId: w.workspaceId, sessionId: previous.conversationId ?? previous.runId, agentKey: key,
      requesterId: requesterKeyOf(previous.requester.actor), identity: previous.identity, audience: previous.audience,
      runId: previous.runId, revision: previous.version,
      dutyId: (previous.execution === undefined ? i.dutyId : previous.execution.dutyId) ?? null, ended: previous.closed,
    },
  }, {
    workspaceId: w.workspaceId, identity, agents: [{ key, memberId: agentMember, active: true, mayRequest: true }],
    defaultAgent: null, revision: w.revision, layers, ceilings: { tools: { allowed: tools } },
    apps: requester.appId ? [{ id: requester.appId, enabled: true, mayRequest: true, mayUse: false, version: w.revision }] : [],
  });
}
