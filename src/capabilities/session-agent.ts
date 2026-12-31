// 대화 세션 = 에이전트(#5827 4단계 · 대표 결정 2026-12-02) — 세션에 에이전트를 붙이고 떼고 지금 붙은 것을 읽는다.
//  붙이면 그 세션의 기록 도구는 그 에이전트로 적고(member 는 그 사람), 붙일 때 · 다시 읽을 때 그 에이전트의 맥락 글(맡은 역할 · 일하는 방식 · 피드백 ·
//  기억 · 스킬)을 돌려준다 — 세션의 AI 는 그 글대로 일한다. 도구 권한은 그 사람의 것이다(대화 세션의 토큰은 사람 손에 있다).
//  붙이는 사람은 그 에이전트의 요청 관계 안이어야 한다(1단계 personMayRequest). 세션 좌표는 머리글(x-lively-session)이고 그 세션에 들어갈 수 있어야 한다.
//  에이전트 자신(작업 토큰) · 앱 토큰은 붙이지 못한다.
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "./rest-util.js";
import { itemsPool } from "../db/client.js";
import { canAttach } from "../terminal/terminal-sessions.js";
import { executionSessionProject } from "../v6/execution-session-store.js";
import { agentRecordEnabled } from "../v6/record/enabled.js";
import { effectiveRequesters, personMayRequest } from "../v6/record/agent-spec.js";
import { teamsOfMember } from "../v6/record/agent-run.js";
import { activeConversationMember, agentContextMd, agentSkillOf, resolveSessionAgent, sessionAgentOf, sessionAgentState } from "../v6/record/session-agent.js";
import { readDefaultAgent } from "../v6/record/default-agent.js";
import { addToolGate } from "../mcp/mcp-surface.js";
import { openerApp } from "../apps/session-apps.js";
import { supportsSessionIsolation } from "../agent-runtime/session-asset-plan.js";
import { directConversation, directPersonRequest, matchesSessionHarness, personalMemoryCaller } from "./session-agent-access.js";

async function requireOn(): Promise<void> {
  if (!(await agentRecordEnabled())) throw new HttpError(404, "이 워크스페이스에는 에이전트 기록이 켜져 있지 않습니다", { body: { code: "not_enabled" } });
}

/** 이 요청의 세션 · 사람 — 사람의 세션만(앱 · 작업 토큰은 아니다). 세션에 들어갈 수 있어야 한다. */
async function sessionOf(user: LivelyUser, ctx: CapabilityCtx | undefined, input: { session?: unknown }): Promise<{ session: string; member: string; recoveryOnly?: true }> {
  const member = user.userId;
  const session = ctx?.session || (typeof input.session === "string" ? input.session.trim() : "") || user.sessionCredential?.sessionId;
  if (!directConversation(user, ctx, session)) throw new HttpError(403, "대화 담당은 해당 대화를 연 사람의 자격으로만 확인하거나 바꿀 수 있습니다.");
  if (!member || !session) throw new HttpError(400, "세션을 알 수 없다 — 라이블리가 연 세션(x-lively-session)에서 부르거나 session 을 준다");
  if (!await activeConversationMember(member)) throw new HttpError(403, "현재 웍스의 구성원만 대화 담당을 바꿀 수 있습니다.");
  const ok = (await canAttach(session, member).catch(() => false)) || !!(await executionSessionProject(session, member).catch(() => null));
  if (!ok) {
    // 프로젝트 없이 보관한 대화라도 미완료된 인계는 대화 소유자가 되돌릴 수 있어야 한다.
    if (!user.sessionCredential && directPersonRequest(user,ctx)) {
      const { getSessionState } = await import("../sessions/session-state.js");
      const { getStored } = await import("../agent-runtime/session-asset-access.js");
      const [state,row]=await Promise.all([getSessionState(session),getStored(session)]);
      if (state?.owner===member && !state.superseded_by && row?.memberId===member &&
          (state.exited_at || row.ended) && row.applied.agentHandoff) return { session,member,recoveryOnly:true };
    }
    throw new HttpError(403, `세션 ${session} 에 들어갈 수 없다`);
  }
  return { session, member };
}

async function sessionForChange(user: LivelyUser, ctx: CapabilityCtx | undefined, input: { session?: unknown }) {
  const place = await sessionOf(user, ctx, input);
  if (ctx?.readOnly || user.sessionCredential?.purpose === "hook" || !directPersonRequest(user, ctx)
      || !await matchesSessionHarness(ctx)) {
    throw new HttpError(403, "담당을 바꾸려면 직접 연 대화나 담당 설정 화면에서 요청해 주세요.");
  }
  return place;
}

async function personalContext(user: LivelyUser, ctx: CapabilityCtx | undefined, session: string): Promise<boolean> {
  if (!personalMemoryCaller(user, ctx) || !await matchesSessionHarness(ctx)) return false;
  if (ctx?.session === session || user.sessionCredential?.sessionId === session) return true;
  return (await import("./record-identity.js")).isHumanSurface(user, ctx);
}

/** 초대받은 사람이 보는 담당. 대화를 연 사람이 정한 담당의 이름과 예전에 붙여 둔 본인 배정만 준다. 역할 글과 기억, 스킬은 싣지 않는다. */
async function guestView(session: string, member: string, owner: string, pending: boolean) {
  const [{ key, usable, followsDefault }, own] = await Promise.all([sessionAgentState(session, owner), sessionAgentOf(session, member)]);
  const { rows } = await itemsPool.query("SELECT key,name FROM agent WHERE key=ANY($1::text[])", [[key, own].filter(Boolean)]);
  const named = (k: string | null) => k ? rows.find((a) => a.key === k) ?? { key: k } : null;
  return { session, agent: named(key), default: followsDefault, usable, can_change: false,
    ...(own ? { own_agent: named(own) } : {}), ...(pending ? { handoff_pending: true } : {}),
    note: "담당은 이 대화를 연 사람이 정합니다." };
}

async function changeAssignment(user: LivelyUser, session: string, key: string | null) {
  const { changeSessionAgent } = await import("../agent-runtime/session-settings.js");
  return changeSessionAgent(user,session,key);
}

const sessionAgentAttach: Capability = {
  name: "session_agent_attach",
  title: "세션에 에이전트 붙이기",
  description: "이 대화 세션을 그 에이전트로 일하게 한다(#5827). 붙이면 이 세션의 기록 도구(결정 · 결과 · 믿음 · 질문 · 목적 …)는 그 에이전트의 기록으로 적히고, "
    + "돌려주는 context_md(맡은 역할 · 일하는 방식 · 피드백 · 기억 · 스킬)대로 일한다. 도구 권한은 그대로 사람의 것이다. 그 에이전트에게 일을 맡길 수 있는 사람만 붙인다. "
    + "한 세션에 하나 — 새로 붙이면 앞의 것을 뗀다. 지정하지 않으면 웍스 기본 담당을 따른다.",
  scope: "memory",
  input: { agent: z.string().max(40).optional().describe("에이전트 key"), session: z.string().max(200).optional().describe("세션 id(라이블리가 연 세션에서는 생략 — 머리글로 안다)") },
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/session-agent/attach"], parse: (req) => ({ agent: (req.body ?? {}).agent, session: (req.body ?? {}).session }) }] },
  handler: async (input: { agent?: unknown; session?: unknown }, user: LivelyUser, ctx?: CapabilityCtx) => {
    await requireOn();
    const { session, member } = await sessionForChange(user, ctx, input);
    const key = typeof input.agent === "string" ? input.agent.trim() : "";
    const a = key ? (await itemsPool.query(`SELECT * FROM agent WHERE key = $1`, [key])).rows[0] as Record<string, unknown> | undefined : undefined;
    if (!a) throw new HttpError(404, `에이전트 '${key}' 가 없습니다`);
    if (a.stage === "paused" || a.stage === "retired") throw new HttpError(409, `에이전트 '${key}' 는 ${a.stage === "paused" ? "멈춤" : "물러남"} 상태라 붙이지 않습니다`);
    const reqs = effectiveRequesters(a.requesters);
    if (!personMayRequest(reqs, member, await teamsOfMember(member), String(a.sponsor_member))) {
      throw new HttpError(403, `에이전트 '${key}' 에게 일을 맡길 수 있는 사람이 아니라 붙이지 못한다 — 책임자에게 «요청할 수 있는 사람» 에 넣어 달라고 한다`, { body: { code: "not_requester" } });
    }
    const { restart_required, bumped, handoff_pending, archived } = await changeAssignment(user, session, key);
    if (archived) return { attached:true,session,agent:{key,name:a.name},reinjects:false,role_on_change:false,
      restart_required, handoff_pending, archived, note:"이전 담당으로 되돌렸습니다. 대화를 다시 열면 이어갈 수 있습니다." };
    if (handoff_pending) return { attached:true,session,agent:{key,name:a.name},reinjects:false,role_on_change:false,
      restart_required, handoff_pending, note:"이 대화를 보관한 뒤 지난 세션에서 이어서 열면 새 담당이 문답만 이어받습니다." };
    // 프로젝트의 첫 본문을 다시 넣지 않는 대화에서도 역할은 갱신한다.
    const reinjects = bumped && (await executionSessionProject(session, member).catch(() => null))?.project_id != null;
    return { attached: true, session, agent: { key, name: a.name }, reinjects,
      role_on_change: bumped, restart_required,
      ...(reinjects ? {} : { note: "프로젝트에 묶이지 않아 프로젝트 안내는 없습니다. 담당 안내를 받지 못하면 session_agent로 다시 읽으세요." }),
      context_md: await agentContextMd(key, member, session, await personalContext(user, ctx, session)) };
  },
};

const sessionAgentDetach: Capability = {
  name: "session_agent_detach",
  title: "세션에서 에이전트 떼기",
  description: "이 대화 세션에 붙인 에이전트를 뗀다 — 다음 요청부터 웍스 기본 담당이 맡는다. 대화하는 사람의 권한은 유지한다.",
  scope: "memory",
  input: { session: z.string().max(200).optional().describe("세션 id(라이블리가 연 세션에서는 생략)") },
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/session-agent/detach"], parse: (req) => ({ session: (req.body ?? {}).session }) }] },
  handler: async (input: { session?: unknown }, user: LivelyUser, ctx?: CapabilityCtx) => {
    //  떼기는 기능이 꺼져 있어도 된다 — 꺼진 동안 떼지 못하면 다시 켜는 순간 그 붙임이 살아난다(격리 리뷰 4단계 R1 F8).
    const { session } = await sessionForChange(user, ctx, input);
    const { changed: detached, restart_required, handoff_pending, archived, guest } = await changeAssignment(user, session, null);
    if (archived) return {detached,session,restart_required,handoff_pending,archived,
      note:"이전 담당으로 되돌렸습니다. 대화를 다시 열면 이어갈 수 있습니다."};
    if (guest) return { detached, session, restart_required, handoff_pending, note: (detached ? "본인이 붙여 둔 담당만 뗐습니다." : "본인이 붙여 둔 담당이 없습니다.") + " 이 대화의 담당은 대화를 연 사람이 정한 그대로입니다." };
    return { detached, session, restart_required, handoff_pending, note: handoff_pending
      ? "이 대화를 보관한 뒤 지난 세션에서 이어서 열면 기본 담당이 문답만 이어받습니다."
      : "다음 요청부터 웍스 기본 담당이 맡습니다. 이전 담당의 지시와 개인 기억은 이어받지 않습니다." };
  },
};

const sessionAgent: Capability = {
  name: "session_agent",
  title: "이 세션의 에이전트",
  description: "이 대화 세션에 붙은 에이전트와 그 맥락 글(context_md)을 다시 읽는다 — 긴 대화가 요약돼 처음 받은 글이 흐려졌을 때. 지정하지 않으면 웍스 기본 담당을 따른다. 기본 담당이 바뀌어도 이미 연 대화는 지금 담당이 계속 맡고, 다시 열 때 문답을 이어받을 담당이 있으면 next_agent 로 알린다. "
    + "skill 을 주면 그 에이전트의 스킬 하나의 전문을 돌려준다(맥락 글에는 길면 잘려 실린다).",
  scope: "memory",
  mutates: false,
  input: {
    session: z.string().max(200).optional().describe("세션 id(라이블리가 연 세션에서는 생략)"),
    skill: z.string().max(120).optional().describe("스킬 id 또는 이름 — 그 스킬의 전문"),
  },
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/session-agent"], parse: (req) => ({ session: req.query?.session, skill: req.query?.skill }) }] },
  handler: async (input: { session?: unknown; skill?: unknown }, user: LivelyUser, ctx?: CapabilityCtx) => {
    await requireOn();
    const { session, member, recoveryOnly } = await sessionOf(user, ctx, input);
    const { getStored } = await import("../agent-runtime/session-asset-access.js");
    const { getSessionState } = await import("../sessions/session-state.js");
    const [{ key, usable, followsDefault, held },row,state]=await Promise.all([sessionAgentState(session,member),getStored(session),getSessionState(session)]);
    const pending=row?.applied.agentHandoff;
    if (state && state.owner!==member) return guestView(session,member,state.owner,!!pending);
    if (pending && row.memberId===member) {
      if (!state || state.owner!==member || state.superseded_by) throw new HttpError(409,"대화의 담당이나 상태가 바뀌었습니다. 다시 확인해 주세요.");
      const archived=!!(state.exited_at || row.ended);
      const available=usable && row.agentKey===key;
      const agent=available && key ?
        (await itemsPool.query("SELECT key,name,stage FROM agent WHERE key=$1",[key])).rows[0] : null;
      // 기본 담당을 따르던 대화는 그 기본값이 같을 때에만 지정 해제로 되돌린다.
      const previous=pending.followedDefault ? await resolveSessionAgent(null,member) : null;
      const choice=previous && previous.key===pending.from ? previous : await resolveSessionAgent(pending.from,member);
      const canRestore=!user.sessionCredential && directPersonRequest(user,ctx) && !ctx?.readOnly &&
        choice.key===pending.from && (choice.usable || !choice.key);
      return { session,agent:agent ?? (row.agentKey ? {key:row.agentKey} : null), default:followsDefault,
        usable:available, handoff_pending:true,restart_required:true,archived,can_restore_agent:canRestore,
        ...(canRestore ? {previous_agent:choice.followsDefault ? null : choice.key} : {}),
        note:available ? "대화를 다시 열면 새 담당이 문답을 이어받습니다." : "지금은 새 담당에게 대화를 맡길 수 없습니다." };
    }
    if (recoveryOnly) throw new HttpError(409,"대화의 담당이나 상태가 바뀌었습니다. 다시 확인해 주세요.");
    const app = await openerApp(session);
    // 문답만 넘길 수 없는 대화는 다시 열어도 지금 담당이 맡는다.
    const follows = held && !!state && supportsSessionIsolation(state.harness) && !row?.appId && !state.app_id && !state.read_only && !state.incognito
      && !!await (await import("../agent-runtime/session-agent-handoff.js")).historyNumber(state);
    const turned = follows ? await resolveSessionAgent(null,member) : null;
    const next = turned?.usable && turned.key!==key
      ? (await itemsPool.query("SELECT key,name FROM agent WHERE key=$1",[turned.key])).rows[0] : null;
    const opened = { ...(app ? { app } : {}), ...(next ? { next_agent:next } : {}) };
    if (!key) return { session, ...opened, agent:null, default:true, usable:false, note:"이 웍스의 기본 담당이 아직 없습니다." };
    if (!usable) return { session, ...opened, agent: { key }, default: followsDefault, usable: false,
      note: followsDefault ? (held ? "이 대화를 맡아 온 담당이" : "기본 담당이") + " 멈췄거나 대화 요청이 허용되지 않았습니다. 이 대화는 담당 없이 본인 권한으로 이어집니다."
        : "이 담당이 멈췄거나 대화 요청이 허용되지 않았습니다. 담당을 확인해 주세요." };
    const a = (await itemsPool.query(`SELECT key, name, stage FROM agent WHERE key = $1`, [key])).rows[0] as { key: string; name: string; stage: string } | undefined;
    if (pending) throw new HttpError(403,"대화를 연 사람만 새 담당을 확인할 수 있습니다.");
    if (typeof input.skill === "string" && input.skill.trim()) {
      const sk = await agentSkillOf(key, input.skill.trim(), { session, member });
      if (!sk) throw new HttpError(404, `에이전트 '${key}' 의 스킬 '${input.skill.trim()}' 이 없다`);
      return { session, agent: a ?? { key }, skill: sk };
    }
    return { session, ...opened, agent: a ?? { key }, default: followsDefault, usable: true,
      context_md: await agentContextMd(key, member, session, await personalContext(user, ctx, session)) };
  },
};

// 선택 목록에서는 역할·책임자·비공개 기록을 읽지 않는다. 같은 조건을 실제로 붙일 때 다시 검사한다.
const sessionAgents: Capability = {
  name: "session_agents",
  title: "대화를 맡길 수 있는 에이전트",
  description: "현재 구성원이 새 대화 또는 기존 대화의 담당으로 선택할 수 있는 에이전트와 웍스 기본값을 확인한다.",
  scope: "memory", mutates: false, input: {},
  expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/session-agents"], parse: () => ({}) }] },
  handler: async (_input, user, ctx) => {
    await requireOn();
    const me = user.userId;
    if (!directConversation(user, ctx) || !await activeConversationMember(me)) throw new HttpError(403, "대화를 여는 구성원만 담당을 고를 수 있습니다.");
    const [result, teams, base] = await Promise.all([
      itemsPool.query("SELECT key, name, requesters, sponsor_member FROM agent WHERE stage IN ('learning','probation','working') ORDER BY name, key"),
      teamsOfMember(me), readDefaultAgent(),
    ]);
    const agents = result.rows.filter(a => personMayRequest(
      effectiveRequesters(a.requesters), me, teams, String(a.sponsor_member),
    )).map(a => ({ key: a.key, name: a.name, default: a.key === base?.key }));
    return { agents };
  },
};

export const sessionAgentCapabilities: Capability[] = [sessionAgentAttach, sessionAgentDetach, sessionAgent, sessionAgents];

//  에이전트 기록이 꺼진 워크스페이스의 세션 도구 목록에는 싣지 않는다 — 기록 도구와 같은 문(격리 리뷰 4단계 R1 F6). 떼기는 핸들러가 꺼져 있어도 받는다.
addToolGate(sessionAgentCapabilities.map(cap => cap.name), agentRecordEnabled);
