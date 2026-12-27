// 팀 랜딩 온보딩 도구(#6584 · 대표 결정 2026-12-18) — lvly.io/team 으로 가입한 워크스페이스의 관리자가 «슬랙에서 답하는 AI 팀원» 을 한 번에 세운다.
//
//  평소라면 사람이 화면에서만 할 수 있거나 관리자 REST 로만 열린 일 넷을 이 도구 하나가 차례로 한다:
//   ① 에이전트 스위치 켜기(평소: REST 전용 — capabilities/record-switch)
//   ② 기본 팀 에이전트 하나 만들어 바로 확정(평소: 조직 설정 «관리자 세션의 바로 확정» 이 켜져야 한다 — v6/record/service propose).
//      이 에이전트가 워크스페이스의 기본 에이전트 «리브» 다(#6666). 기본 에이전트가 이미 있으면 새로 만들지 않고 그 에이전트가 바깥 사람의 요청도 받게만 한다
//   ③ 슬랙 다리 만들기(소켓 모드 · 에이전트만 받음 · 멘션과 DM · 바깥 사람 요청 켬)
//   ④ 고른 채널에 첫 인사 한 번(평소: 봇 이름으로 글을 쓰는 것은 에이전트의 실행만 — bridge_post)
//
// ── 문(전부 지나야 돈다 · 하나라도 아니면 아무것도 하지 않는다) ─────────────────────────────────────
//   · 계정 서버가 «이 워크스페이스는 팀 랜딩 온보딩 대상» 이라고 답한다(org/team-onboarding/flag.ts — 워크스페이스 안에서 켤 수 없는 값).
//   · 부른 사람이 이 워크스페이스의 관리자다(사람 · 앱의 자격 · 에이전트의 작업 토큰은 거절).
//   · 이 온보딩이 아직 끝나지 않았다(끝나면 끝 표시가 남고 다시 돌지 않는다).
//  이 도구가 푸는 것은 «이 워크스페이스의 이 온보딩 한 번» 뿐이다 — 표시가 없는 워크스페이스에서는 위 넷의 평소 가드가 그대로다.
//
// ── 입력으로 받지 않는 것 ──────────────────────────────────────────────────────────────────────
//   에이전트의 정의(이름 · 손발 · 요청 관계 · 일하는 방식) · 다리의 모양 · 인사의 머리말은 코드의 기본값이다(org/team-onboarding/plan.ts).
//   받는 것은 인사를 올릴 채널, 바깥 사람 요청 안내에 대한 사람의 동의, «시켜 볼 일» 세 줄뿐이다. 모르는 입력은 거절한다.
//
// ── 다시 부르기 ───────────────────────────────────────────────────────────────────────────────
//   걸음마다 끝났다고 적어 두고(org/team-onboarding/state.ts) 다시 부르면 끝난 걸음을 건너뛴다. 인사는 올리기 전에 자리를 먼저 잡아 한 번만 올라간다 —
//   올라갔는지 모르는 채 끝났으면(시간 초과) 다시 불렀을 때 채널을 읽어 확인하고, 없을 때만 다시 올린다.
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "./rest-util.js";
import { isAdmin } from "./principal.js";
import { logger } from "../log.js";
import { teamOnboardingMark, teamOnboardingOn } from "../org/team-onboarding/flag.js";
import { isInstalledLiv, managedSlack, signupInstall } from "../org/team-onboarding/slack.js";
import { slackChatUrl } from "../messenger/slack/chat-url.js";
import { agentBridgeId, greetSlackInstaller, slackUnified } from "../messenger/slack/install.js";
import {
  readTeamOnboarding, patchTeamOnboarding, markTeamOnboardingStep, claimGreeting, releaseGreeting, setGreetingTs,
  TEAM_ONBOARDING_STEPS, type TeamOnboardingState, type TeamOnboardingStep,
} from "../org/team-onboarding/state.js";
import {
  TEAM_AGENT_KEY, TEAM_AGENT_NAME, TEAM_BRIDGE_ID, EXTERNAL_NOTICE, GREETING_CHANNEL_RE,
  TEAM_SLACK_APP_NAME, TEAM_SLACK_BOT_NAME, TEAM_SLACK_APP_DESCRIPTION,
  teamAgentDefinition, teamBridgeInput, greetingExamples, greetingText, greetingRefusal, isGreeting,
} from "../org/team-onboarding/plan.js";
import type { BridgeRow, TokenRef } from "../org/bridge/plan.js";
import type { AgentRoute } from "../org/bridge/agent-plan.js";
import { addToolGate } from "../mcp/mcp-surface.js";
import { buildSlackBridgeManifest, slackAppCreateUrl, slackManifestProblems } from "../org/credentials/slack-oauth.js";

export const TEAM_ONBOARDING_TOOL = "org_team_onboarding_run";
/** 자리만 잡힌 인사(올라갔는지 모름)를 «아직 올리는 중» 으로 보는 시간 — 그 안에 다시 부르면 기다리게 한다. */
export const GREETING_PENDING_MS = 2 * 60_000;

export type StepStatus = "done" | "skipped" | "failed" | "unknown" | "pending";
export interface StepResult { step: TeamOnboardingStep; status: StepStatus; detail?: string; reason?: string; warnings?: string[] }

/** external — 구성원이 아닌 사람(같은 슬랙의 가입하지 않은 사람)의 요청도 받나. */
export interface OnboardingAgent { key: string; name: string; stage: string; external: boolean }

/** 바깥(계정 서버 · DB · 기록 서비스 · 다리 · 슬랙)을 갈아 끼우는 자리 — 시험이 가짜를 넣는다. */
export interface TeamOnboardingDeps {
  managedSlack: typeof managedSlack;
  signupInstall: typeof signupInstall;
  flagOn: () => Promise<boolean>;
  /** 화면에 주는 표시 — 계정 서버에 못 물었으면 null. 문은 flagOn 으로 연다. */
  flagMark?: () => Promise<boolean | null>;
  readState: () => Promise<TeamOnboardingState>;
  patchState: typeof patchTeamOnboarding;
  markStep: typeof markTeamOnboardingStep;
  claimGreeting: typeof claimGreeting;
  releaseGreeting: typeof releaseGreeting;
  setGreetingTs: typeof setGreetingTs;
  recordOn: () => Promise<boolean>;
  switchRecordOn: (actor: string, source: string, meta: { tokenHashPrefix?: string | null; ip?: string | null }) => Promise<{ changed: boolean; app: string | null }>;
  /** 이 온보딩이 쓸 에이전트 — 워크스페이스의 기본 에이전트, 아직 없으면 앞서 이 온보딩이 만든 것(생성 기록으로 확인). 없으면 null. */
  currentAgent: () => Promise<OnboardingAgent | null>;
  /** 이 온보딩이 만들 key 를 사람이 만든 에이전트가 쓰고 있나 — 그러면 그 에이전트를 건드리지 않고 기본 에이전트를 따로 세운다. */
  keyTaken: () => Promise<boolean>;
  /** 기본 에이전트를 보장한다(없으면 만든다 · 이 온보딩이 만든 것이 있으면 그것이 기본이 된다). */
  ensureDefault: (sponsor: string) => Promise<OnboardingAgent | null>;
  /** 기본 에이전트가 바깥 사람의 요청도 받게 한다 — 그 한 가지만 바로 확정된다(service propose). */
  openExternal: (agent: OnboardingAgent, user: LivelyUser, ctx?: CapabilityCtx) => Promise<Record<string, unknown>>;
  /** 기본 팀 에이전트를 만들어 바로 확정한다 — 기록 서비스의 agent_define 을 온보딩 표시와 함께 부른다. */
  defineAgent: (def: Record<string, unknown>, user: LivelyUser, ctx?: CapabilityCtx) => Promise<Record<string, unknown>>;
  getBridge: (id: string) => Promise<BridgeRow | null>;
  bridgeRoutes: (id: string) => Promise<AgentRoute[]>;
  saveBridge: (raw: Record<string, unknown>, user: LivelyUser) => Promise<{ row: BridgeRow; created: boolean; warnings: string[] }>;
  bridgeConnected: (id: string) => Promise<boolean | null>;
  readSecret: (ref: TokenRef) => Promise<string | null>;
  botUserId: (token: string) => Promise<string | null>;
  /** 인사 글을 올린다 — 슬랙이 답했으면 { ok, ts, error }, 답을 못 받았으면 던진다. */
  postGreeting: (token: string, channel: string, text: string) => Promise<{ ok: boolean; ts: string | null; error: string | null }>;
  /** 그 채널에서 이 봇이 올린 인사 글의 ts(자리를 잡은 시각 뒤의 것) — 없으면 null. */
  findGreeting: (token: string, channel: string, botUserId: string | null, sinceIso: string) => Promise<string | null>;
  /** 그 에이전트가 불렸을 때 답할 수 있나 — 못 하면 그 까닭(사람에게 할 말). 화면 · 실제 실행과 같은 판정이다(v6/record/agent-account). */
  cannotAnswer: (agentKey: string) => Promise<string | null>;
  /** (#6584) 설치한 사람에게 리브의 첫 인사를 DM 으로 보낸다 — 보냈으면 true. 설치한 사람을 모르면 false. */
  greetInstaller: (bridgeId: string) => Promise<boolean>;
  audit: (before: unknown, after: unknown, actor: string, source: string, meta: { tokenHashPrefix?: string | null; ip?: string | null }) => Promise<void>;
  logCall: (c: { bridge_id: string; member: string; channel: string; ts: string | null; ok: boolean; error: string | null }) => Promise<void>;
  now: () => Date;
}

/** 기록의 에이전트 → 이 온보딩이 보는 꼴. */
async function agentView(key: string): Promise<OnboardingAgent | null> {
  const [{ itemsPool }, { effectiveRequesters, externalMayRequest }, { AGENT_RECORD_APP_ID }] = await Promise.all([
    import("../db/client.js"), import("../v6/record/agent-spec.js"), import("../v6/record/enabled.js")]);
  const a = (await itemsPool.query(`SELECT key, name, stage, requesters, app_id FROM agent WHERE key = $1`, [key])).rows[0] as
    { key: string; name: string; stage: string; requesters: unknown; app_id: string | null } | undefined;
  return a ? { key: a.key, name: a.name, stage: a.stage, external: externalMayRequest(effectiveRequesters(a.requesters ?? null, a.app_id, AGENT_RECORD_APP_ID)) } : null;
}

const LIVE: TeamOnboardingDeps = {
  managedSlack, signupInstall,
  flagOn: teamOnboardingOn, flagMark: teamOnboardingMark,
  readState: readTeamOnboarding,
  patchState: patchTeamOnboarding,
  markStep: markTeamOnboardingStep,
  claimGreeting, releaseGreeting, setGreetingTs,
  recordOn: async () => (await import("../v6/record/enabled.js")).agentRecordEnabled(),
  switchRecordOn: async (actor, source, meta) => (await import("./record-switch.js")).switchAgentRecord(true, actor, source, meta, { withoutDefaultAgent: true }),
  currentAgent: async () => {
    const { readDefaultAgent, onboardingMadeAgent } = await import("../v6/record/default-agent.js");
    const a = (await readDefaultAgent()) ?? (await onboardingMadeAgent());
    return a ? agentView(a.key) : null;
  },
  keyTaken: async () => (await agentView(TEAM_AGENT_KEY)) !== null,
  ensureDefault: async (sponsor) => {
    const r = await (await import("../v6/record/default-agent.js")).ensureDefaultAgent({ sponsor });
    return r.agent ? agentView(r.agent.key) : null;
  },
  openExternal: async (agent, user, ctx) => {
    const [{ call }, { itemsPool }, { effectiveRequesters }, { AGENT_RECORD_APP_ID }] = await Promise.all([
      import("../v6/record/index.js"), import("../db/client.js"), import("../v6/record/agent-spec.js"), import("../v6/record/enabled.js")]);
    const a = (await itemsPool.query(`SELECT requesters, app_id FROM agent WHERE key = $1`, [agent.key])).rows[0] as { requesters: unknown; app_id: string | null } | undefined;
    const now = effectiveRequesters(a?.requesters ?? null, a?.app_id ?? null, AGENT_RECORD_APP_ID);
    return (await call("agent_define", { surface: "mcp", member: user.userId, admin: true, agent: null, session_id: ctx?.session ?? null, team_onboarding: true },
      { key: agent.key, requesters: [...now, { kind: "external" }], reason: "팀 랜딩 온보딩 — 슬랙의 가입하지 않은 사람에게도 답한다(사람이 안내를 듣고 동의했다)", apply: true })) as Record<string, unknown>;
  },
  defineAgent: async (def, user, ctx) => {
    const { call } = await import("../v6/record/index.js");
    //  세션에서 낸 변경안과 같은 길(surface mcp · 사람 · 관리자)로 내되, 온보딩 표시를 실어 «새 에이전트 하나» 만 바로 확정되게 한다(service propose).
    return (await call("agent_define", { surface: "mcp", member: user.userId, admin: true, agent: null, session_id: ctx?.session ?? null, team_onboarding: true }, def)) as Record<string, unknown>;
  },
  getBridge: async (id) => (await import("../org/bridge/store.js")).getBridge(id),
  bridgeRoutes: async (id) => (await import("../org/bridge/agent.js")).agentRoutesOf(id),
  saveBridge: async (raw, user) => (await import("./bridge.js")).saveBridge(raw, user),
  bridgeConnected: async (id) => {
    const [{ liveBridgeStatus }, store] = await Promise.all([import("../org/bridge/manager.js"), import("../org/bridge/store.js")]);
    const st = liveBridgeStatus(id) ?? (await store.getBridge(id))?.status ?? null;
    return st ? st.connected === true : null;
  },
  readSecret: async (ref) => (await import("../org/bridge/manager.js")).readSecretOf(ref),
  botUserId: async (token) => {
    const { botAuthTest, liveSlackApi } = await import("../org/bridge/slack/api.js");
    return (await botAuthTest(token, liveSlackApi())).user_id;
  },
  postGreeting: async (token, channel, text) => {
    const { slackCall, slackOk, slackError, liveSlackApi } = await import("../org/bridge/slack/api.js");
    const { quietBroadcasts } = await import("../org/bridge/agent-plan.js");
    const res = await slackCall(token, "chat.postMessage", { channel, text: quietBroadcasts(text), unfurl_links: false }, { json: true }, liveSlackApi());
    const ok = slackOk(res);
    return { ok, ts: ok && typeof res.body?.ts === "string" ? res.body.ts : null, error: ok ? null : slackError(res) };
  },
  findGreeting: async (token, channel, botUserId, sinceIso) => {
    const { slackCall, slackOk, liveSlackApi } = await import("../org/bridge/slack/api.js");
    const oldest = String(Math.max(0, Math.floor(Date.parse(sinceIso) / 1000) - 5));
    const res = await slackCall(token, "conversations.history", { channel, oldest, limit: 50 }, { json: false }, liveSlackApi());
    if (!slackOk(res)) return null;
    for (const m of (Array.isArray(res.body?.messages) ? res.body!.messages : []) as Array<Record<string, unknown>>) {
      const mine = botUserId ? m.user === botUserId : typeof m.bot_id === "string";
      if (mine && isGreeting(m.text) && typeof m.ts === "string") return m.ts;
    }
    return null;
  },
  greetInstaller: (bridgeId) => greetSlackInstaller(bridgeId),
  cannotAnswer: async (agentKey) => {
    //  부르면 답하지 못하는 상태로 «불러 보세요» 인사를 팀 채널에 올리지 않는다.
    const { executionAvailability } = await import("../v6/record/agent-account.js");
    const a = await executionAvailability(agentKey);
    if (a.available) return null;
    //  이 글은 세션의 AI 가 읽고 사람을 거든다 — 화면에 나가는 문장(fix)과 달리 도구 이름까지 알려 준다.
    const tool = a.code === "no_account" ? '(org_credential_set { kind: "anthropic_api_key" })' : "";
    return `${a.message}. 슬랙에서 불러도 답하지 못하므로 인사를 올리지 않았습니다. ${a.fix ? `${a.fix.text}${tool}. 그 뒤` : "잠시 뒤"} 다시 부르면 인사부터 이어 갑니다`;
  },
  audit: async (before, after, actor, source, meta) => {
    const { audit } = await import("../org/store/audit.js");
    await audit("org_team_onboarding", "1", "update", before, after, actor, source, meta);
  },
  logCall: async (c) => {
    const store = await import("../org/bridge/store.js");
    await store.logBridgeCall({ bridge_id: c.bridge_id, app_id: "team-onboarding", member: c.member, job_id: null, method: "chat.postMessage", channel: c.channel, ts: c.ts, ok: c.ok, error: c.error });
  },
  now: () => new Date(),
};

const INPUT = {
  channel: z.string().max(40).optional().describe("첫 인사를 올릴 슬랙 채널 id(C… · G… — 이름이 아니라 id). 사람이 고른 채널이고 다리의 봇이 들어가 있어야 한다. 라이블리 슬랙 앱을 설치했으면 생략한다 — 채널에 올리지 않고 설치한 사람에게 DM 으로 인사한다"),
  external_ack: z.boolean().describe("바깥 사람 요청 안내를 사람이 듣고 동의했나 — true 여야 돈다. 이 AI 팀원은 라이블리에 가입하지 않은 같은 슬랙의 사람이 불러도 답해서, 회사 자료가 그 사람에게 닿을 수 있다"),
  examples: z.array(z.string().max(200)).max(3).optional().describe("인사에 실을 «이런 일을 시켜 보세요» 세 줄 — 수집된 자료를 보고 그 팀에 맞게 쓴 것(정확히 3개 · 한 줄씩 · 120자까지). 생략하면 기본 예시"),
};
type Input = z.infer<z.ZodObject<typeof INPUT>>;

/** 화면 주소(POST) 본문 → 입력. 모르는 이름은 거절한다 — MCP 의 strictInput 과 같은 판정(에이전트 정의 같은 다른 입력을 받지 않는다). */
const parseBody = (req: { body?: unknown }): Record<string, unknown> => {
  const r = z.object(INPUT).strict().safeParse(req.body ?? {});
  if (!r.success) throw new HttpError(400, "입력이 올바르지 않습니다 — " + r.error.issues.slice(0, 5).map((i) => `${i.path.join(".") || "(본문)"}: ${i.message}`).join(" · "));
  return r.data as Record<string, unknown>;
};

const actorOf = (u: LivelyUser): string => u?.userId || u?.email || "unknown";
const why = (e: unknown): string => String((e as { message?: unknown })?.message ?? e ?? "오류").replace(/x(?:app|oxb|oxp|oxe)[-.][A-Za-z0-9.-]+/g, "[토큰]").slice(0, 400);

/** (순수) 다리가 이 온보딩이 바라는 모양인가 — 켜짐 · 에이전트만 · 그 에이전트로 가는 멘션과 DM 경로(바깥 사람 켬). */
export function bridgeReady(b: BridgeRow | null, routes: readonly AgentRoute[], agentKey: string = TEAM_AGENT_KEY): boolean {
  if (!b || b.transport !== "slack_socket" || !b.enabled || !b.agent_only) return false;
  const has = (on: "mention" | "dm"): boolean => routes.some((r) => r.enabled && r.agent_key === agentKey && r.match.on === on && r.external === true);
  return has("mention") && has("dm");
}

/** 문 — 표시 · 관리자 · 아직 끝나지 않음. 부르는 쪽(이 도구 · 슬랙 다리 토큰 받기)이 함께 쓴다. 지나면 지금의 진행 기록을 돌려준다. */
export async function assertTeamOnboardingOpen(user: LivelyUser, d: Pick<TeamOnboardingDeps, "flagOn" | "readState">, what: string): Promise<TeamOnboardingState> {
  if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
  if (user.appId || user.appServer) throw new HttpError(403, `앱의 자격으로는 ${what} 수 없습니다 — 관리자가 합니다`, { body: { code: "app_principal" } });
  if (user.toolCeiling != null) throw new HttpError(403, `에이전트의 작업에서는 ${what} 수 없습니다 — 관리자가 합니다`, { body: { code: "agent_job" } });
  //  표시를 먼저 본다 — 표시가 없는 워크스페이스에서는 누가 부르든 «여기에는 없는 기능» 이다.
  if (!(await d.flagOn())) throw new HttpError(403, "이 워크스페이스는 팀 랜딩 온보딩 대상이 아닙니다 — 이 기능은 lvly.io/team 으로 가입해 만든 워크스페이스에서만 됩니다(그런 워크스페이스인데 이 답이 오면 계정 서버에 잠깐 묻지 못한 것입니다 — 10초 뒤 다시 부르세요)", { body: { code: "team_onboarding_off" } });
  if (!isAdmin(user)) throw new HttpError(403, `이 워크스페이스의 관리자만 ${what} 수 있습니다`, { body: { code: "not_admin" } });
  const state = await d.readState();
  if (state.done_at) {
    throw new HttpError(409, `팀 랜딩 온보딩은 이미 끝났습니다(${state.done_at}${state.done_by ? ` · ${state.done_by}` : ""}) — 다시 돌지 않습니다. 에이전트 · 다리는 「에이전트」 화면과 org_bridge_set 으로 고칩니다`,
      { body: { code: "already_done", done_at: state.done_at, done_by: state.done_by, agent: state.agent_key, bridge: state.bridge_id, channel: state.greeting?.channel ?? null } });
  }
  return state;
}

/** 설치할 팀은 서버에서 정한다. 시작한 다리가 바뀌면 다른 팀에 인사를 보내지 않는다. */
async function livInstall(d: Pick<TeamOnboardingDeps, "managedSlack" | "getBridge">, st: TeamOnboardingState, member: string) {
  if (st.bridge_id === TEAM_BRIDGE_ID) return null;
  const target = await d.managedSlack(member);
  if (!target && !st.bridge_id) return null;
  const team = target?.teamId ?? null;
  const id = team ? agentBridgeId(team) : null;
  const ready = !!target?.ready && (!st.bridge_id || st.bridge_id === id);
  const bridge = ready && id ? await d.getBridge(id) : null;
  return { id, ready, canInstall: ready && !bridge, teamName: target?.teamName ?? null, bridge: isInstalledLiv(bridge, team) ? bridge : null };
}

export function makeTeamOnboardingCapability(d: TeamOnboardingDeps = LIVE): Capability {
  return {
    name: TEAM_ONBOARDING_TOOL,
    title: "팀 랜딩 온보딩 — 슬랙에서 답하는 AI 팀원 세우기",
    description:
      "팀 랜딩(lvly.io/team)으로 가입한 워크스페이스에서만 되는 온보딩 도구다(관리자 · 한 번). 리브 앱을 설치하거나 개별 앱의 토큰 둘을 저장한 뒤 부른다. "
      + "① 에이전트 스위치를 켠다 ② 워크스페이스의 기본 에이전트(«리브» · 지식 읽기)가 구성원 전체와 바깥 사람의 요청을 받게 한다 — 없으면 만들어 바로 확정한다 "
      + "③ 설치한 리브를 사용하거나 개별 앱을 연결한다 ④ 첫 인사를 한 번 한다 — 라이블리 슬랙 앱을 설치했으면 channel 없이 불러 설치한 사람에게 DM 으로, 개별 앱이면 고른 채널에. "
      + "결과의 steps 에 걸음마다 한 일(done · skipped)과 실패 이유(failed · unknown)가 온다. 중간에 실패하면 원인을 푼 뒤 같은 입력으로 다시 부른다 — 끝난 걸음은 건너뛰고 이어 간다. "
      + "done:true 면 끝났고 다시 부를 수 없다. 에이전트의 정의 · 다리의 모양은 입력으로 받지 않는다. 그 밖의 워크스페이스에서는 거절한다. 절차는 liv-connect-slack 스킬의 «슬랙에서 답하는 AI 팀원».",
    scope: "admin",
    mutates: true,
    strictInput: true,
    input: INPUT,
    expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/org/team-onboarding/run"], parse: parseBody }] },
    handler: async (input: Input, user: LivelyUser, ctx?: CapabilityCtx) => {
      let state = await assertTeamOnboardingOpen(user, d, "팀 랜딩 온보딩을 돌릴");
      const channel = String(input?.channel ?? "").trim();
      if (channel && !GREETING_CHANNEL_RE.test(channel)) throw new HttpError(400, "channel 은 인사를 올릴 슬랙 채널 id(C… · G…)입니다 — 채널 이름이 아니라 id 를 적으세요");
      if (input?.external_ack !== true) {
        throw new HttpError(400, `external_ack 가 true 여야 합니다 — 먼저 사람에게 알리고 동의를 받으세요: ${EXTERNAL_NOTICE}`, { body: { code: "external_ack_required", notice: EXTERNAL_NOTICE } });
      }
      const ex = greetingExamples(input?.examples);
      if (!ex.ok) throw new HttpError(400, ex.error);
      const liv = await livInstall(d, state, user.userId);
      if (liv && !liv.ready) throw new HttpError(409, "리브가 대화할 워크스페이스와 실행 상태를 확인해 주세요.");
      if (liv && !liv.bridge) throw new HttpError(409, "자료를 연결한 슬랙 워크스페이스에 리브 앱을 설치하고 대화를 켜 주세요.");
      //  (#6584 · 원준 2026-12-22 «슬랙 앱 추가만») 채널 없는 호출은 라이블리 슬랙 앱을 설치한 워크스페이스에서만 된다 — 인사는 설치한 사람의 DM 으로 간다.
      //   직접 만든 앱(개별 앱)은 설치한 사람을 알 수 없어 채널이 있어야 한다.
      if (!channel && !liv?.bridge) throw new HttpError(400, "channel 이 필요합니다 — 인사를 올릴 슬랙 채널 id(C… · G…)를 적으세요(라이블리 슬랙 앱을 설치했을 때만 생략합니다)");

      const actor = actorOf(user), source = ctx?.source ?? "web";
      const meta = { tokenHashPrefix: ctx?.tokenHashPrefix ?? null, ip: ctx?.ip ?? null };
      const at = (): string => d.now().toISOString();
      const before = { steps: { ...state.steps }, agent_key: state.agent_key, bridge_id: state.bridge_id, greeting: state.greeting, done_at: state.done_at };
      if (!state.started_at) await d.patchState({ started_at: at(), started_by: actor });

      const steps: StepResult[] = [];
      const pendingFrom = (i: number): void => { for (const s of TEAM_ONBOARDING_STEPS.slice(i)) steps.push({ step: s, status: "pending" }); };
      let botConnected: boolean | null = null;
      let agent: { key: string; name: string } = { key: state.agent_key ?? TEAM_AGENT_KEY, name: TEAM_AGENT_NAME };

      const finish = async (): Promise<Record<string, unknown>> => {
        const allDone = steps.length === TEAM_ONBOARDING_STEPS.length && steps.every((s) => s.status === "done" || s.status === "skipped");
        let doneAt: string | null = null;
        if (allDone) { doneAt = at(); await d.patchState({ done_at: doneAt, done_by: actor }); }
        state = await d.readState().catch(() => state);
        const did = steps.some((s) => s.status === "done");
        if (did || allDone) {
          //  누가 · 언제 · 이 도구로 무엇을 켰나 — 걸음의 결과와 만든 것(에이전트 · 다리 · 인사 채널)을 남긴다. 토큰 값은 이 기록에 없다(칸 이름만).
          await d.audit(before, { tool: TEAM_ONBOARDING_TOOL, steps: steps.map((s) => ({ step: s.step, status: s.status })), agent_key: state.agent_key, bridge_id: state.bridge_id,
            channel: state.greeting?.channel ?? null, greeting_ts: state.greeting?.ts ?? null, external: true, examples_custom: ex.custom, done_at: state.done_at }, actor, source, meta)
            .catch((err) => logger.warn({ err }, "팀 랜딩 온보딩: 감사 기록 실패(걸음은 그대로다)"));
        }
        const failed = steps.find((s) => s.status === "failed" || s.status === "unknown");
        return {
          done: allDone, steps,
          agent: state.agent_key ? { key: state.agent_key, name: agent.name } : null,
          bridge: state.bridge_id ? { id: state.bridge_id, connected: botConnected } : null,
          greeting: state.greeting ? { channel: state.greeting.channel, ts: state.greeting.ts } : null,
          next: allDone
            ? "끝났습니다. org_bridges 로 다리 status.connected 를 확인하고, 사람에게 «슬랙에서 봇을 멘션으로 불러 보세요» 라고 알리세요."
            : failed ? `'${failed.step}' 걸음이 ${failed.status === "unknown" ? "끝났는지 확인되지 않았습니다" : "실패했습니다"} — 이유를 푼 뒤 같은 입력으로 다시 부르면 끝난 걸음은 건너뛰고 이어 갑니다.` : "다시 부르세요.",
        };
      };

      // ① 에이전트 스위치
      try {
        if (state.steps.agent_record && (await d.recordOn())) steps.push({ step: "agent_record", status: "skipped", detail: "이미 켜져 있습니다" });
        else {
          const r = await d.switchRecordOn(actor, source, meta);
          await d.markStep("agent_record", at());
          steps.push({ step: "agent_record", status: "done", detail: r.changed ? "에이전트 스위치를 켰습니다" : "에이전트 스위치는 이미 켜져 있었습니다",
            ...(r.app === "failed" ? { warnings: ["「에이전트」 앱 패키지를 지금 깔지 못했습니다 — 다음 부팅의 시딩이 다시 깝니다(에이전트의 실행에는 지장이 없습니다)"] } : {}) });
        }
      } catch (e) { steps.push({ step: "agent_record", status: "failed", reason: why(e) }); pendingFrom(1); return finish(); }

      // ② 기본 팀 에이전트 — 워크스페이스의 기본 에이전트 하나다. 이미 있으면 그 에이전트를 쓰고, 없을 때만 만든다.
      try {
        let cur = await d.currentAgent();
        //  이 온보딩의 key 를 사람이 만든 에이전트가 쓰고 있으면 그것을 덮지 않는다 — 기본 에이전트를 다른 key 로 세운다.
        if (!cur && (await d.keyTaken())) cur = await d.ensureDefault(user.userId);
        if (cur) {
          if (cur.stage === "paused" || cur.stage === "retired") {
            steps.push({ step: "agent", status: "failed", reason: `에이전트 '${cur.key}' 가 ${cur.stage === "paused" ? "멈춤" : "물러남"} 상태입니다 — 「에이전트」 화면에서 단계를 되돌린 뒤 다시 부르세요` });
            pendingFrom(2); return finish();
          }
          let opened = false;
          if (!cur.external) {
            const out = await d.openExternal(cur, user, ctx);
            if (out?.status !== "applied") {
              steps.push({ step: "agent", status: "failed", reason: `기본 에이전트 '${cur.key}' 가 바깥 사람의 요청을 받도록 바꾸지 못했습니다(${String(out?.status ?? "알 수 없음")}${out?.note ? ` — ${String(out.note)}` : ""})` });
              pendingFrom(2); return finish();
            }
            opened = true;
          }
          if (!state.steps.agent || opened) await d.markStep("agent", at());
          if (state.agent_key !== cur.key) await d.patchState({ agent_key: cur.key });
          steps.push(opened
            ? { step: "agent", status: "done", detail: `기본 에이전트 «${cur.name}»(${cur.key})가 바깥 사람의 요청도 받습니다 — 새로 만들지 않았고 손발 · 역할은 그대로입니다` }
            : { step: "agent", status: "skipped", detail: `에이전트 '${cur.key}'(«${cur.name}»)가 이미 있어 새로 만들지 않았습니다` });
          agent = { key: cur.key, name: cur.name };
        } else {
          const out = await d.defineAgent(teamAgentDefinition(user.userId), user, ctx);
          if (out?.status !== "applied") {
            steps.push({ step: "agent", status: "failed", reason: `기본 팀 에이전트가 바로 확정되지 않았습니다(${String(out?.status ?? "알 수 없음")}${out?.note ? ` — ${String(out.note)}` : ""})` });
            pendingFrom(2); return finish();
          }
          await d.markStep("agent", at());
          await d.patchState({ agent_key: TEAM_AGENT_KEY });
          agent = { key: TEAM_AGENT_KEY, name: TEAM_AGENT_NAME };
          steps.push({ step: "agent", status: "done", detail: `기본 팀 에이전트 «${TEAM_AGENT_NAME}»(${TEAM_AGENT_KEY})를 만들어 확정했습니다 — 손발: 지식 읽기 · 요청: 구성원 전체와 바깥 사람 · 책임자: ${user.userId}` });
        }
        //  방금 만든 에이전트를 워크스페이스의 기본으로 정한다. 못 정해도 온보딩은 잇는다 — 정비가 생성 기록을 보고 다시 정한다.
        await d.ensureDefault(user.userId).catch((err: unknown) => logger.warn({ err: String(err) }, "팀 랜딩 온보딩: 기본 에이전트로 정하지 못했다(정비가 다시 정한다)"));
      } catch (e) { steps.push({ step: "agent", status: "failed", reason: why(e) }); pendingFrom(2); return finish(); }

      // ③ 슬랙 다리
      let bridge: BridgeRow | null = null;
      try {
        if (liv?.bridge) {
          // 외부 요청에 대한 관리자의 동의를 받은 뒤에만 기존 대화 설정 한 항목을 변경한다.
          bridge = liv.bridge;
          const changed = !bridge.conversation.colleagues;
          if (changed) {
            bridge = (await d.saveBridge({ id: bridge.id, conversation: { ...bridge.conversation, colleagues: true } }, user)).row;
          }
          if (!state.steps.bridge) await d.markStep("bridge", at());
          if (!state.bridge_id) await d.patchState({ bridge_id: bridge.id });
          steps.push({ step: "bridge", status: changed ? "done" : "skipped", detail: "슬랙에 설치된 리브를 그대로 사용합니다." });
        } else {
          bridge = await d.getBridge(TEAM_BRIDGE_ID);
          //  같은 id 의 다른 다리(앱으로 넘기는 다리 · 웹훅)가 이미 있으면 덮지 않는다 — 이 온보딩이 만든 다리만 다시 맞춘다.
          if (bridge && state.bridge_id !== TEAM_BRIDGE_ID && (bridge.transport !== "slack_socket" || bridge.app_id)) {
            steps.push({ step: "bridge", status: "failed", reason: `id 가 '${TEAM_BRIDGE_ID}' 인 다른 다리가 이미 있습니다 — 그 다리의 id 를 바꾸거나 지운 뒤 다시 부르세요(org_bridges)` });
            pendingFrom(3); return finish();
          }
          if (bridgeReady(bridge, bridge ? await d.bridgeRoutes(TEAM_BRIDGE_ID) : [], agent.key)) {
            if (!state.steps.bridge) await d.markStep("bridge", at());
            if (!state.bridge_id) await d.patchState({ bridge_id: TEAM_BRIDGE_ID });
            steps.push({ step: "bridge", status: "skipped", detail: `슬랙 다리 '${TEAM_BRIDGE_ID}' 가 이미 서 있습니다` });
          } else {
            const saved = await d.saveBridge(teamBridgeInput(agent.key), user);
            bridge = saved.row;
            await d.markStep("bridge", at());
            await d.patchState({ bridge_id: TEAM_BRIDGE_ID });
            steps.push({ step: "bridge", status: "done", detail: `슬랙 다리 '${TEAM_BRIDGE_ID}' 를 ${saved.created ? "만들었습니다" : "다시 맞췄습니다"} — 소켓 모드 · 에이전트만 받음 · 멘션과 DM · 바깥 사람 요청 켬`,
              ...(saved.warnings.length ? { warnings: saved.warnings } : {}) });
          }
        }
        if (!bridge) throw new Error("리브 연결을 확인해 주세요.");
        botConnected = await d.bridgeConnected(bridge.id).catch(() => null);
      } catch (e) {
        const msg = why(e);
        steps.push({ step: "bridge", status: "failed", reason: /금고 칸/.test(msg)
          ? `${msg} — 슬랙 앱 화면에서 browser_capture_secret { target: "slack_bridge_app" } · { target: "slack_bridge_bot" } 로 토큰 둘을 먼저 저장하세요`
          : msg });
        pendingFrom(3); return finish();
      }

      // ④ 첫 인사 — 한 번만
      try {
        if (state.greeting?.ts) { steps.push({ step: "greeting", status: "skipped", detail: `첫 인사는 이미 올라갔습니다(채널 ${state.greeting.channel})` }); return finish(); }
        if (!channel) {
          //  채널에 올리지 않는다 — 설치한 사람에게 DM 한 번. 리브가 아직 답할 수 없으면 그 인사가 까닭을 말한다(온보딩은 막지 않는다 — 앱 추가로 끝난다).
          //   끝난 걸음으로 먼저 적는다: 보내다 끊겨 다시 불려도 DM 이 두 번 가지 않는다.
          if (state.steps.greeting) { steps.push({ step: "greeting", status: "skipped", detail: "첫 인사는 이미 보냈습니다" }); return finish(); }
          await d.markStep("greeting", at());
          const sent = await d.greetInstaller(bridge.id).catch((err: unknown) => { logger.warn({ err: String(err) }, "팀 랜딩 온보딩: 설치한 사람에게 첫 인사를 보내지 못했다"); return false; });
          steps.push({ step: "greeting", status: "done", detail: sent ? `설치한 사람에게 «${agent.name}» 의 첫 인사를 DM 으로 보냈습니다(채널에는 올리지 않았습니다)` : "첫 인사를 보내지 못했습니다 — 슬랙에서 리브에게 먼저 말을 걸면 됩니다",
            ...(sent ? {} : { warnings: ["설치한 사람에게 DM 을 보내지 못했습니다"] }) });
          return finish();
        }
        const blocked = await d.cannotAnswer(agent.key);
        if (blocked) { steps.push({ step: "greeting", status: "failed", reason: blocked }); return finish(); }
        const token = bridge.bot_token_ref ? await d.readSecret(bridge.bot_token_ref) : null;
        if (!token) { steps.push({ step: "greeting", status: "failed", reason: liv ? "슬랙에 리브 앱을 다시 설치해 주세요." : `다리 '${TEAM_BRIDGE_ID}' 의 봇 토큰 칸이 비었습니다 — browser_capture_secret { target: "slack_bridge_bot" } 로 다시 저장하세요` }); return finish(); }
        const botId = await d.botUserId(token).catch(() => null);
        if (state.greeting) {
          //  앞선 호출이 자리를 잡고 끝을 확인하지 못했다 — 채널을 읽어 올라갔는지 본다.
          const seen = await d.findGreeting(token, state.greeting.channel, botId, state.greeting.claimed_at).catch(() => null);
          if (seen) {
            await d.setGreetingTs(seen); await d.markStep("greeting", at());
            steps.push({ step: "greeting", status: "done", detail: `앞서 올라간 첫 인사를 채널 ${state.greeting.channel} 에서 확인했습니다` });
            return finish();
          }
          if (d.now().getTime() - Date.parse(state.greeting.claimed_at) < GREETING_PENDING_MS) {
            steps.push({ step: "greeting", status: "unknown", reason: "앞선 호출이 인사를 올리는 중일 수 있습니다 — 2분 뒤 다시 부르면 채널을 확인해 이어 갑니다" });
            return finish();
          }
          await d.releaseGreeting();   // 올라간 흔적이 없고 충분히 지났다 — 자리를 놓고 다시 올린다
        }
        if (!(await d.claimGreeting({ channel, by: actor, at: at() }))) {
          steps.push({ step: "greeting", status: "unknown", reason: "다른 호출이 지금 인사를 올리고 있습니다 — 잠시 뒤 다시 부르면 결과를 확인합니다" });
          return finish();
        }
        const text = greetingText({ agentName: agent.name, botUserId: botId, examples: ex.examples });
        let res: { ok: boolean; ts: string | null; error: string | null };
        try { res = await d.postGreeting(token, channel, text); }
        catch (e) {
          //  슬랙의 답을 받지 못했다 — 올라갔을 수도 있다. 자리를 놓지 않는다(다시 올리면 인사가 두 번 올라갈 수 있다).
          steps.push({ step: "greeting", status: "unknown", reason: `슬랙의 답을 받지 못해 인사가 올라갔는지 모릅니다(${why(e)}) — 다시 부르면 채널을 확인해 이어 갑니다` });
          return finish();
        }
        await d.logCall({ bridge_id: bridge.id, member: actor, channel, ts: res.ts, ok: res.ok, error: res.error }).catch(() => {});
        if (!res.ok) {
          await d.releaseGreeting();
          steps.push({ step: "greeting", status: "failed", reason: greetingRefusal(res.error ?? "ok:false", channel) });
          return finish();
        }
        await d.setGreetingTs(res.ts); await d.markStep("greeting", at());
        steps.push({ step: "greeting", status: "done", detail: `채널 ${channel} 에 «${agent.name}» 의 첫 인사를 올렸습니다(${ex.custom ? "팀에 맞춘 예시" : "기본 예시"} 세 가지)` });
      } catch (e) { steps.push({ step: "greeting", status: "failed", reason: why(e) }); }
      return finish();
    },
  };
}

/** 화면 · 연결 상태에 주는 온보딩 한눈 보기. 표시가 없는 워크스페이스에서는 { on:false } 뿐이다(진행 기록을 읽지도 않는다). */
/** unknown — 계정 서버에 못 물어 아직 모른다. «대상이 아니다» 가 아니므로 화면이 다시 묻는다. */
export type TeamOnboardingView = { on: false; unknown?: true } | {
  on: true;
  /** 이 사람이 온보딩 도구를 부를 수 있나(관리자 · 아직 끝나지 않음). */
  can_run: boolean;
  done: boolean;
  done_at: string | null;
  /** 끝낸 사람이 나인가 — 끝낸 본인이 처음 설정을 다 마치기 전에 화면을 새로 열면 끝 흐름(사원증부터)을 이어 보인다. 나중에 초대받은 사람은 아니다(#6783). */
  mine: boolean;
  /** 끝난 걸음(차례대로). */
  steps_done: TeamOnboardingStep[];
  tool: string;
  agent: { key: string; name: string };
  bridge: { id: string | null; token_targets: readonly string[] };
  /** 슬랙에 만들 앱 — 이름이 팀원의 이름이다. create_url 은 이름 · 권한 · 소켓 모드가 채워진 만들기 화면(매니페스트가 슬랙 규칙에 어긋나면 null).
   *  signup — 이 사람이 가입하면서 이미 추가했다(#6783). 화면은 앱 추가 단계를 세우지 않고, 리브 칸을 서버가 바로 마무리하게 한다. */
  slack_app: { name: string; create_url: string | null; unified?: boolean; installed?: boolean; signup?: boolean; install_tool?: string | null; team_name?: string | null };
  greeting: { channel: string; posted: boolean } | null;
  /** 끝난 뒤 [슬랙 열기] 가 여는 리브와의 1:1 대화 주소 — 끝나기 전이거나 앱 · 팀을 모르면 null(#6911). */
  chat_url: string | null;
  external_notice: string;
};

/** (#6584) 팀 랜딩 온보딩이 슬랙에 만드는 앱 — 다리용 매니페스트에서 이름만 팀원의 이름으로 바꾼 것이다(권한 · 이벤트 · 소켓 모드는 같다). */
export function teamSlackApp(): { name: string; create_url: string | null } {
  const manifest = buildSlackBridgeManifest({ name: TEAM_SLACK_APP_NAME, botName: TEAM_SLACK_BOT_NAME, description: TEAM_SLACK_APP_DESCRIPTION });
  return { name: TEAM_SLACK_APP_NAME, create_url: slackManifestProblems(manifest).length ? null : slackAppCreateUrl(manifest) };
}

export async function teamOnboardingView(user: LivelyUser, d: Pick<TeamOnboardingDeps, "flagOn" | "flagMark" | "readState" | "managedSlack" | "signupInstall" | "getBridge"> = LIVE): Promise<TeamOnboardingView> {
  if (!user?.userId || user.appId || user.appServer || user.toolCeiling != null) return { on: false };
  const mark = await (d.flagMark ?? d.flagOn)().catch(() => null);
  if (mark !== true) return mark === null ? { on: false, unknown: true } : { on: false };
  const st = await d.readState();
  const liv = isAdmin(user) && !st.done_at ? await livInstall(d, st, user.userId) : null;
  const slack = st.done_at && st.bridge_id ? (await d.getBridge(st.bridge_id).catch(() => null))?.slack_app : null;
  const signup = !!liv?.bridge && await d.signupInstall(liv.bridge.id, user.userId).catch(() => false);
  return {
    on: true, can_run: isAdmin(user) && !st.done_at, done: !!st.done_at, done_at: st.done_at, mine: !!st.done_at && st.done_by === user.userId,
    steps_done: TEAM_ONBOARDING_STEPS.filter((k) => !!st.steps[k]),
    tool: TEAM_ONBOARDING_TOOL,
    agent: { key: st.agent_key ?? TEAM_AGENT_KEY, name: TEAM_AGENT_NAME },
    bridge: { id: liv ? liv.id : st.bridge_id ?? TEAM_BRIDGE_ID, token_targets: liv ? [] : ["slack_bridge_app", "slack_bridge_bot"] },
    slack_app: liv ? { name: slackUnified() ? "Lively" : TEAM_SLACK_APP_NAME, create_url: null,
      ...(slackUnified() && liv.canInstall ? { unified: true } : {}), installed: !!liv.bridge, ...(signup ? { signup: true } : {}), team_name: liv.teamName,
      install_tool: liv.canInstall ? "org_messenger_install" : null } : teamSlackApp(),
    greeting: st.greeting ? { channel: st.greeting.channel, posted: !!st.greeting.ts } : null,
    chat_url: slackChatUrl(slack?.app_id, slack?.team_id),
    external_notice: EXTERNAL_NOTICE,
  };
}

/**
 * 화면이 묻는 창구 — 가져오기 창이 처음 설정에서 한 번 읽어 «팀 랜딩 온보딩» 차례로 열지 정한다(apps/builtin/connect/ui/app.ts).
 *  GET /api/ui/me 에 싣지 않는 까닭: 표시는 계정 서버에 묻는 값이라, 모든 화면 부팅이 그 물음을 기다리게 하지 않는다.
 */
const meTeamOnboarding: Capability = {
  name: "me_team_onboarding",
  title: "팀 랜딩 온보딩 상태",
  description: "이 워크스페이스가 팀 랜딩 온보딩 대상인지와 어디까지 했는지를 준다. on:false 면 대상이 아니다(셀프호스트 · 그 랜딩으로 만들지 않은 워크스페이스). 계정 서버에 못 물어 아직 모르면 on:false 에 unknown:true 가 함께 온다. "
    + "on:true 면 can_run(이 사람이 온보딩 도구를 부를 수 있나) · done · mine(끝낸 사람이 나인가) · steps_done · agent · bridge · greeting 이 온다. 화면의 가져오기 창이 읽는다.",
  scope: null,
  input: {},
  expose: { mcp: false, rest: [{ method: "GET", paths: ["/api/ui/me/team-onboarding"], parse: () => ({}) }] },
  handler: async (_input: Record<string, unknown>, user: LivelyUser) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    return teamOnboardingView(user);
  },
};

/** 유입 설문의 선택지 — 화면(apps/builtin/connect/ui/team.ts TEAM_UI_COPY.surveyOpts)과 한 벌이다. */
export const TEAM_SURVEY_KEY = "team_heard_from";
export const TEAM_SURVEY_QUESTION = "리브를 어디서 알게 되셨나요?";
export const TEAM_SURVEY_CHOICES = ["friend", "linkedin", "x", "threads", "youtube", "instagram", "search", "ai", "community", "newsletter", "event", "other"] as const;

/** 설문 답을 쌓는 이음매(시험이 바꿔 끼운다) — 구성원 답 집계(org_liv_answers)에 `by:"self"` 로 쌓는다. 같은 key 는 최신 하나로 갈린다. */
export const teamSurveyDeps = {
  append: async (userId: string, choice: string): Promise<void> => {
    const { appendLivAnswer } = await import("../org/store.js");
    await appendLivAnswer(userId, { at: new Date().toISOString(), key: TEAM_SURVEY_KEY, question: TEAM_SURVEY_QUESTION, choices: [choice], by: "self" });
  },
};

/**
 * 유입 설문(#6584, 원준 2026-12-21 «우리도 유입 설문 넣어줘 · 빅터랑 비슷한 위치에») — 온보딩 끝 화면에서 사람이 직접 하나를 누른다.
 *  화면만 부른다(도구 목록에 싣지 않는다 — AI 가 대신 답하는 창구가 아니다). 선택지는 닫힌 목록이다.
 */
const meTeamOnboardingSurvey: Capability = {
  name: "me_team_onboarding_survey",
  title: "팀 랜딩 온보딩 유입 설문",
  description: "온보딩 끝 화면의 «어디서 알게 되셨나요» 에 사람이 고른 답 하나를 남긴다. 화면이 부른다.",
  scope: null,
  input: { choice: z.string().describe("선택지 id") },
  expose: { mcp: false, rest: [{ method: "POST", paths: ["/api/ui/me/team-onboarding/survey"], parse: (req) => ({ choice: (req.body as { choice?: unknown } | undefined)?.choice }) }] },
  handler: async (input: Record<string, unknown>, user: LivelyUser) => {
    if (!user?.userId) throw new HttpError(401, "인증이 필요합니다");
    const choice = String(input.choice ?? "").trim();
    if (!(TEAM_SURVEY_CHOICES as readonly string[]).includes(choice)) throw new HttpError(400, "모르는 선택지입니다");
    await teamSurveyDeps.append(user.userId, choice);
    return { ok: true, choice };
  },
};

export const teamOnboardingCapabilities: Capability[] = [makeTeamOnboardingCapability(), meTeamOnboarding, meTeamOnboardingSurvey];

//  세션의 도구 목록에는 표시가 켜진 워크스페이스에서만 싣는다(보이는 것 — 경계는 핸들러의 문이다). 그 밖의 워크스페이스의 도구 목록은 이 도구가 들어오기 전과 같다.
addToolGate([TEAM_ONBOARDING_TOOL], teamOnboardingOn);
