// 공통 실행 판정. 인증을 마친 서버 어댑터가 입력을 만든다. 클라이언트가 member,
// account, agent 상태나 앱 허용 여부를 직접 채우지 못하게 한다.
import { createHash } from "node:crypto";
import { CONTRACT_VERSION, runModeOf, sameAudience, type AccountRef, type Audience, type Requester, type RunPolicy } from "./contract.js";
import { effectiveSettings, SettingError, type EffectiveSettings, type SettingCeilings, type SettingLayers, type LayerEdits } from "./settings.js";

export type LaunchSource = "web" | "cli" | "project" | "onboarding" | "messenger" | "manual" | "schedule" | "event" | "app_call" | "delegate" | "collect" | "local" | "system";
export type LaunchAction = "start" | "fork" | "approval" | "supplement" | "retry" | "move" | "cancel";
export type Principal = RunPolicy["identity"];
export interface LaunchScope {
  workspaceId: string;
  sessionId: string;
  requesterId: string;
  agentKey: string | null;
  identity: Principal;
  audience: Audience;
}
export interface RunningRequest extends LaunchScope {
  runId: string;
  revision: string;
  dutyId: string | null;
  ended: boolean;
}
export interface RunSegment {
  runId: string;
  attempt: string;
  account: AccountRef | null;
  harness: string;
  node: string | null;
  startedAt: string;
  endedAt: string | null;
}
export interface AppAccess {
  id: string;
  version: string;
  enabled: boolean;
  mayUse: boolean;
  mayRequest: boolean;
}
export interface AgentAccess {
  key: string;
  memberId: string;
  active: boolean;
  mayRequest: boolean;
}
export interface LaunchRequest {
  v: number;
  source: LaunchSource;
  action: LaunchAction;
  workspaceId: string;
  eventId: string;
  installationId: string;
  sessionId: string;
  requester: Requester;
  audience: Audience;
  authority: "conversation" | "autonomous" | "legacy";
  dutyId?: string | null;
  agentKey?: string | null;
  apps?: readonly { id: string; version?: string }[];
  previous?: RunningRequest;
  revision?: string;
  parentRunId?: string;
}
export interface LaunchPolicy {
  workspaceId: string;
  /** 권한 판정이 끝난 현재 신원. 개인 대화도 본인 확인·동의를 통과해야 한다. */
  identity: Principal;
  defaultAgent: string | null;
  agents: readonly AgentAccess[];
  participantAgents?: readonly { memberId: string; key: string }[];
  apps: readonly AppAccess[];
  revision: string;
  layers: SettingLayers;
  ceilings?: SettingCeilings;
  edits?: LayerEdits;
}
export type LaunchRefusal = "bad_input" | "wrong_workspace" | "no_agent" | "inactive" | "not_allowed"
  | "conflict" | "app_unavailable" | "expired" | "new_session" | "closed" | "settings";

export interface LaunchPlan extends LaunchScope {
  eventKey: string;
  action: LaunchAction;
  source: LaunchSource;
  resumeRunId: string | null;
  parentRunId: string | null;
  dutyId: string | null;
  revision: string;
  apps: { id: string; version: string }[];
  settings: EffectiveSettings;
}
export type LaunchDecision = { ok: true; plan: LaunchPlan } | { ok: false; code: LaunchRefusal; field?: string };

/** 사건을 한 업무가 여러 경로로 받아도 한 번만 처리한다. 서로 다른 대상 업무의 구독은 따로 센다. */
export function workEventKey(workspace: string, installation: string, event: string, agent: string | null, duty: string | null): string {
  return "work:" + createHash("sha256").update(JSON.stringify([workspace, installation, event, agent, duty])).digest("hex");
}

export function requesterKeyOf(actor: Requester["actor"]): string {
  return JSON.stringify([actor.system, actor.kind, actor.externalId, actor.memberId]);
}

export function sameLaunchScope(a: LaunchScope, b: LaunchScope): boolean {
  return a.workspaceId === b.workspaceId && a.sessionId === b.sessionId && a.agentKey === b.agentKey
    && a.requesterId === b.requesterId && a.identity.kind === b.identity.kind && a.identity.memberId === b.identity.memberId
    && sameAudience(a.audience, b.audience);
}

export function launchDecision(req: LaunchRequest, policy: LaunchPolicy): LaunchDecision {
  const fail = (code: LaunchRefusal): LaunchDecision => ({ ok: false, code });
  if (req.v !== CONTRACT_VERSION || ![req.sessionId, req.workspaceId, req.eventId, req.installationId, policy.revision,
    req.requester.actor.externalId, policy.identity.memberId].every(s => s?.trim())) return fail("bad_input");
  if (req.workspaceId !== policy.workspaceId) return fail("wrong_workspace");
  const previous = req.previous, resume = req.action !== "start" && req.action !== "fork";
  if (resume && !previous) return fail("bad_input");
  if (resume && previous?.ended) return fail("closed");
  if (req.revision !== undefined && req.revision !== policy.revision) return fail("expired");
  const actor = req.requester.actor;
  const requesterId = requesterKeyOf(actor);
  const assigned = policy.participantAgents ?? [];
  let key = req.agentKey ?? (resume ? previous?.agentKey : null);
  if (req.authority === "conversation" && key == null) {
    const own = new Set(assigned.filter(x => x.memberId === actor.memberId).map(x => x.key));
    if (own.size > 1 || (!own.size && new Set(assigned.map(x => x.key)).size > 1)) return fail("conflict");
    key = [...own][0] ?? policy.defaultAgent;
  }
  if (key == null && req.authority !== "legacy") return fail("no_agent");
  const agent = policy.agents.find(a => a.key === key);
  if (key != null && !agent) return fail("no_agent");
  if (agent && !agent.active) return fail("inactive");
  if (agent && !agent.mayRequest) return fail("not_allowed");
  const identity = policy.identity;
  if (req.authority === "autonomous" && identity.kind !== "agent") return fail("not_allowed");
  if (identity.kind === "agent" && agent?.memberId !== identity.memberId) return fail("not_allowed");
  if (identity.kind === "member" && req.authority !== "legacy"
    && (actor.memberId !== identity.memberId || runModeOf(req.requester, req.audience) !== "personal")) return fail("not_allowed");
  const scope: LaunchScope = { workspaceId: req.workspaceId, sessionId: req.sessionId, requesterId,
    identity, agentKey: key ?? null, audience: req.audience };
  const dutyId = req.dutyId ?? (resume ? previous?.dutyId : null) ?? null;
  if (previous) {
    if (previous.workspaceId !== req.workspaceId) return fail("wrong_workspace");
    if (req.action === "fork" && previous.sessionId === req.sessionId) return fail("new_session");
    if ((resume || previous.sessionId === req.sessionId) && !sameLaunchScope(previous, scope)) return fail("new_session");
    if (resume && previous.dutyId !== dutyId) return fail("conflict");
  }
  const caller = req.requester.appId;
  if (req.source === "app_call" && !caller) return fail("not_allowed");
  if (caller && !policy.apps.some(a => a.id === caller && a.enabled && a.mayRequest)) return fail("not_allowed");
  const apps = new Map<string, string>();
  for (const wanted of req.apps ?? []) {
    const app = policy.apps.find(a => a.id === wanted.id);
    if (!app?.enabled) return fail("app_unavailable");
    if (!app.mayUse) return fail("not_allowed");
    if (wanted.version !== undefined && app.version !== wanted.version) return fail("expired");
    apps.set(app.id, app.version);
  }
  let settings: EffectiveSettings;
  try {
    settings = effectiveSettings(policy.layers, policy.ceilings, policy.edits);
  } catch (e) {
    if (e instanceof SettingError) return { ok: false, code: "settings", field: e.key };
    throw e;
  }
  return { ok: true, plan: { ...scope, dutyId, source: req.source, action: req.action,
    eventKey: workEventKey(req.workspaceId, req.installationId, req.eventId, scope.agentKey, dutyId),
    resumeRunId: resume ? previous!.runId : null, parentRunId: req.parentRunId ?? (req.action === "fork" ? previous?.runId : null) ?? null,
    revision: policy.revision, apps: [...apps].map(([id, version]) => ({ id, version })), settings } };
}
