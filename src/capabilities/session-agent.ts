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
import { agentRecordEnabled, AGENT_RECORD_APP_ID } from "../v6/record/enabled.js";
import { effectiveRequesters, personMayRequest } from "../v6/record/agent-spec.js";
import { teamsOfMember } from "../v6/record/agent-run.js";
import { agentContextMd, agentSkillOf, attachSessionAgent, bumpSessionContext, detachSessionAgent, sessionAgentState } from "../v6/record/session-agent.js";
import { readDefaultAgent } from "../v6/record/default-agent.js";
import { addToolGate } from "../mcp/mcp-surface.js";

async function requireOn(): Promise<void> {
  if (!(await agentRecordEnabled())) throw new HttpError(404, "이 워크스페이스에는 에이전트 기록이 켜져 있지 않습니다", { body: { code: "not_enabled" } });
}

/** 이 요청의 세션 · 사람 — 사람의 세션만(앱 · 작업 토큰은 아니다). 세션에 들어갈 수 있어야 한다. */
async function sessionOf(user: LivelyUser, ctx: CapabilityCtx | undefined, input: { session?: unknown }): Promise<{ session: string; member: string }> {
  if (user.appId || user.toolCeiling != null || user.appServer) throw new HttpError(403, "세션에 에이전트를 붙이는 것은 사람의 세션에서만 — 앱 · 에이전트의 작업 토큰은 붙이지 못한다");
  const member = user.userId;
  const session = typeof ctx?.session === "string" && ctx.session ? ctx.session : typeof input.session === "string" ? input.session.trim() : "";
  if (!member || !session) throw new HttpError(400, "세션을 알 수 없다 — 라이블리가 연 세션(x-lively-session)에서 부르거나 session 을 준다");
  const ok = (await canAttach(session, member).catch(() => false)) || !!(await executionSessionProject(session, member).catch(() => null));
  if (!ok) throw new HttpError(403, `세션 ${session} 에 들어갈 수 없다`);
  return { session, member };
}

const sessionAgentAttach: Capability = {
  name: "session_agent_attach",
  title: "세션에 에이전트 붙이기",
  description: "이 대화 세션을 그 에이전트로 일하게 한다(#5827). 붙이면 이 세션의 기록 도구(결정 · 결과 · 믿음 · 질문 · 목적 …)는 그 에이전트의 기록으로 적히고, "
    + "돌려주는 context_md(맡은 역할 · 일하는 방식 · 피드백 · 기억 · 스킬)대로 일한다. 도구 권한은 그대로 사람의 것이다. 그 에이전트에게 일을 맡길 수 있는 사람만 붙인다. "
    + "한 세션에 하나 — 새로 붙이면 앞의 것을 뗀다. 붙인 에이전트가 없는 세션은 기본 에이전트(조직 하네스 그대로)다.",
  scope: "memory",
  input: { agent: z.string().max(40).optional().describe("에이전트 key"), session: z.string().max(200).optional().describe("세션 id(라이블리가 연 세션에서는 생략 — 머리글로 안다)") },
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/session-agent/attach"], parse: (req) => ({ agent: (req.body ?? {}).agent, session: (req.body ?? {}).session }) }] },
  handler: async (input: { agent?: unknown; session?: unknown }, user: LivelyUser, ctx?: CapabilityCtx) => {
    await requireOn();
    const { session, member } = await sessionOf(user, ctx, input);
    const key = typeof input.agent === "string" ? input.agent.trim() : "";
    const a = key ? (await itemsPool.query(`SELECT * FROM agent WHERE key = $1`, [key])).rows[0] as Record<string, unknown> | undefined : undefined;
    if (!a) throw new HttpError(404, `에이전트 '${key}' 가 없습니다`);
    if (a.stage === "paused" || a.stage === "retired") throw new HttpError(409, `에이전트 '${key}' 는 ${a.stage === "paused" ? "멈춤" : "물러남"} 상태라 붙이지 않습니다`);
    const reqs = effectiveRequesters(a.requesters ?? null, (a.app_id as string | null) ?? null, AGENT_RECORD_APP_ID);
    if (!personMayRequest(reqs, member, await teamsOfMember(member), String(a.sponsor_member))) {
      throw new HttpError(403, `에이전트 '${key}' 에게 일을 맡길 수 있는 사람이 아니라 붙이지 못한다 — 책임자에게 «요청할 수 있는 사람» 에 넣어 달라고 한다`, { body: { code: "not_requester" } });
    }
    await attachSessionAgent(session, member, key);
    //  실행 세션이면 맥락 리비전을 올린다 — 다음 턴에 맥락 훅이 프로젝트 맥락 앞에 이 글을 싣는다. 프로젝트에 묶이지 않은 세션은 맥락 훅이 아무것도 싣지 않으므로
    //   «다시 싣는다» 고 말하지 않는다(격리 리뷰 4단계 R1 F4) — 그때는 이 응답의 글이 전부이고, 흐려지면 session_agent 로 다시 읽는다.
    const bumped = await bumpSessionContext(session, member).catch(() => false);
    const reinjects = bumped && (await executionSessionProject(session, member).catch(() => null))?.project_id != null;
    return { attached: true, session, agent: { key, name: a.name }, reinjects,
      ...(reinjects ? {} : { note: "이 세션은 프로젝트에 묶이지 않아 이 글을 다시 싣지 않는다 — 긴 대화가 요약되면 session_agent 로 다시 읽는다" }),
      context_md: await agentContextMd(key, member) };
  },
};

const sessionAgentDetach: Capability = {
  name: "session_agent_detach",
  title: "세션에서 에이전트 떼기",
  description: "이 대화 세션에 붙인 에이전트를 뗀다 — 이 세션은 다시 기본 에이전트(조직 하네스 그대로)이고 기록 도구는 사람의 기록으로 적힌다.",
  scope: "memory",
  input: { session: z.string().max(200).optional().describe("세션 id(라이블리가 연 세션에서는 생략)") },
  expose: { mcp: true, rest: [{ method: "POST", paths: ["/api/ui/session-agent/detach"], parse: (req) => ({ session: (req.body ?? {}).session }) }] },
  handler: async (input: { session?: unknown }, user: LivelyUser, ctx?: CapabilityCtx) => {
    //  떼기는 기능이 꺼져 있어도 된다 — 꺼진 동안 떼지 못하면 다시 켜는 순간 그 붙임이 살아난다(격리 리뷰 4단계 R1 F8).
    const { session, member } = await sessionOf(user, ctx, input);
    const detached = await detachSessionAgent(session, member);
    if (detached) await bumpSessionContext(session, member).catch(() => false);
    return { detached, session, note: "이 세션은 다시 기본 에이전트(조직 하네스 그대로)다 — 앞서 받은 에이전트의 글은 더 따르지 않는다" };
  },
};

const sessionAgent: Capability = {
  name: "session_agent",
  title: "이 세션의 에이전트",
  description: "이 대화 세션에 붙은 에이전트와 그 맥락 글(context_md)을 다시 읽는다 — 긴 대화가 요약돼 처음 받은 글이 흐려졌을 때. 붙은 것이 없으면 기본 에이전트(조직 하네스 그대로)다. "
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
    const { session, member } = await sessionOf(user, ctx, input);
    const { key, usable } = await sessionAgentState(session, member);
    //  (#6666) 붙인 것이 없으면 이 워크스페이스의 기본 에이전트다. 누구인지 알려 주되, 이 세션이 쓰는 도구 · 하네스 · 기록의 주인은 종전 그대로(사람)다.
    if (!key) {
      const base = await readDefaultAgent();
      return { session, agent: base ? { key: base.key, name: base.name, stage: base.stage } : null, default: true,
        note: `붙인 에이전트가 없다 — 기본 에이전트${base ? ` «${base.name}»` : ""}(조직 하네스 그대로)로 일한다. 기록 · 지식은 너와 대화하는 사람의 것으로 적힌다` };
    }
    //  붙여 뒀어도 지금 그 에이전트로 일할 수 없으면(멈춤 · 물러남 · 요청 관계 밖) 기록 · 지식은 사람의 것으로 적힌다 — 그대로 말한다(격리 리뷰 4단계 R1 F8).
    if (!usable) return { session, agent: { key }, default: true, usable: false,
      note: `붙여 둔 에이전트 '${key}' 로는 지금 일하지 않는다(멈춤 · 물러남 · 요청 관계 밖) — 기본 에이전트로 일하고 기록 · 지식은 사람의 것으로 적힌다. session_agent_detach 로 뗀다` };
    const a = (await itemsPool.query(`SELECT key, name, stage FROM agent WHERE key = $1`, [key])).rows[0] as { key: string; name: string; stage: string } | undefined;
    if (typeof input.skill === "string" && input.skill.trim()) {
      const sk = await agentSkillOf(key, input.skill.trim());
      if (!sk) throw new HttpError(404, `에이전트 '${key}' 의 스킬 '${input.skill.trim()}' 이 없다`);
      return { session, agent: a ?? { key }, skill: sk };
    }
    return { session, agent: a ?? { key }, default: false, usable: true, context_md: await agentContextMd(key, member) };
  },
};

export const sessionAgentCapabilities: Capability[] = [sessionAgentAttach, sessionAgentDetach, sessionAgent];

//  에이전트 기록이 꺼진 워크스페이스의 세션 도구 목록에는 싣지 않는다 — 기록 도구와 같은 문(격리 리뷰 4단계 R1 F6). 떼기는 핸들러가 꺼져 있어도 받는다.
addToolGate(["session_agent_attach", "session_agent_detach", "session_agent"], agentRecordEnabled);
