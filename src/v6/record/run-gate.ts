// 실행 토큰이 도구를 부를 때마다 하는 검사(#6666) — 정책을 세울 때 허용됐다는 것으로 넘어가지 않는다. 실행이 끝났거나 · 허용을 거뒀거나 · 동의를 거뒀거나 · 손발에서
//  뺐으면 바로 다음 호출부터 막힌다. 그래서 여기서 읽는 것은 하나도 기억해 두지 않는다.
//
//  돌려주는 것은 «누구로 부를 것인가» 다. 대개 토큰의 신원 그대로이고, 요청한 본인이 자료 하나를 빌려준 호출만 그 사람으로 바꿔 부른다:
//   에이전트가 못 보는 그 자료 하나를 · 그 도구로만 · 그 대화에서만. 바꾼 신원에는 그 도구 하나의 상한이 실려 다른 일에는 쓰이지 않는다.
import { HttpError } from "../../http-error.js";
import type { LivelyUser } from "../../context.js";
import { DANGEROUS_PERMISSIONS, effectiveScopes, grantsField, type Grants } from "../../auth/permissions.js";
import { DANGEROUS_SCOPES } from "../../auth/scopes.js";
import { getMember } from "../../org/store/members.js";
import { ALWAYS_TOOLS, ANY, ACCESS_TOOL, onlyMember, resourceOfCall, toolsOfCapability } from "./access-spec.js";
import { findGrant, liveGrantById, markGrantUsed, narrowsTo, resourceSeenBy, type Grant } from "./access.js";
import { ceilingOf } from "./ceiling.js";
import { agentById, hasPersonalUse, loadRun, markPrivateRead, type RunRow } from "./run-store.js";

export interface ToolCallFacts {
  args?: unknown;
  /** 라이블리에 무엇을 적거나 바꾸는 도구인가. 모르면 비운다 — 적는 것으로 본다. */
  writes?: boolean;
}
const refuse = (code: string, message: string): never => { throw new HttpError(403, message, { body: { code } }); };

/** 빌려준 사람으로 읽는 주체 — 그 도구 하나만, 위험 권한 없이. 그 사람이 활성이 아니면 null. */
async function lenderFor(memberId: string, tool: string, user: LivelyUser): Promise<LivelyUser | null> {
  const m = await getMember(memberId);
  if (!m || m.state !== "active" || m.kind !== "human") return null;
  const g = grantsField(m).grants;
  const grants = g ? Object.fromEntries(Object.entries(g).filter(([k]) => !DANGEROUS_PERMISSIONS.has(k as never))) as Grants : undefined;
  return { userId: m.id, email: m.email ?? "", scopes: effectiveScopes(m).filter((s) => !DANGEROUS_SCOPES.has(s as never)), ...(grants ? { grants } : {}), projects: ["*"],
    tokenSource: "db", ...(user.tokenHashPrefix ? { tokenHashPrefix: user.tokenHashPrefix } : {}), toolCeiling: [tool], ...(user.run ? { run: user.run } : {}) };
}

/** 빌린 자료 · 계정을 썼다고 적는다 — 이제 이 실행은 개인 자료를 들고 있다: 답을 볼 범위가 그 허용이 정한 만큼 좁아지고, 공용 기록에는 쓰지 못한다. */
async function usedLent(g: Grant, run: RunRow): Promise<void> {
  const narrower = narrowsTo(g, run);
  await markPrivateRead(run.runId, String(g.lender), narrower ? onlyMember(String(g.lender)) : g.audience, narrower);
  await markGrantUsed(g.id);
}

/** 빌린 계정으로 부르기 직전 — 읽는 것이고, 그 사람이 그 앱을 지금도 연결해 두었나. 허락한 뒤에 도구의 등급이 바뀌거나 연결을 끊었을 수 있다. */
async function stillReadable(tool: string, lender: string, facts: ToolCallFacts): Promise<void> {
  if (facts.writes !== false) refuse("read_only", "빌린 계정으로는 읽기만 합니다");
  if (typeof (await (await import("../../mcp/dynamic-tools.js")).personalToolFor(tool, lender)) === "string") refuse("not_connected", "계정을 빌려준 분이 그 앱의 연결을 끊었거나, AI 가 직접 쓰는 것을 꺼 두었습니다");
}

export async function requireRunTool(user: LivelyUser, tool: string, facts: ToolCallFacts = {}): Promise<LivelyUser> {
  const ref = user.run!;
  const run = await loadRun(ref.run);
  if (!run || run.closed) return refuse("run_closed", "이 실행은 끝났습니다. 끝난 실행의 권한으로는 아무 도구도 쓸 수 없습니다");
  const agent = await agentById(run.agentId);
  if (!agent || ["paused", "retired"].includes(String(agent.stage))) return refuse("agent_stopped", "이 에이전트는 지금 멈춰 있습니다");

  //  좁은 토큰 — 허용 하나로만 산다. 그 허용이 끝났으면 토큰도 끝이다.
  if (ref.grant) {
    const g = await liveGrantById(ref.grant, run);
    if (!g || !g.lender || g.lender !== user.userId) return refuse("grant_ended", "허용이 끝났거나 거둬졌습니다");
    if (!toolsOfCapability(g.capability).includes(tool)) return refuse("not_in_ceiling", `이 허용으로는 '${tool}' 도구를 쓸 수 없습니다`);
    if (g.resource !== ANY && resourceOfCall(tool, facts.args) !== g.resource) return refuse("not_this_resource", "허용받은 자료가 아닙니다");
    if (g.kind === "personal") await stillReadable(tool, g.lender, facts);
    await usedLent(g, run);
    return user;
  }

  if (user.userId !== run.identity.memberId) return refuse("identity_changed", "이 실행의 신원이 바뀌었습니다. 새 토큰으로 이어야 합니다");
  if (run.identity.kind === "member" && !(await hasPersonalUse(run.agentId, user.userId))) return refuse("consent_revoked", "본인이 이 에이전트의 개인 권한 사용을 거뒀습니다");

  const { tools, resourceOnly, lentOnly, needsMe } = await ceilingOf(agent, run, tool);
  //  본인의 계정을 빌린 도구 — 그 사람으로 바꿔 부른다. 읽는 것만이다(적는 도구였다면 여기서 막힌다).
  if (lentOnly.has(tool)) {
    const g = await findGrant(run, tool, ANY), lender = g?.lender ? await lenderFor(g.lender, tool, user) : null;
    if (!g || !lender) return refuse("grant_ended", "계정을 빌려준 허용이 끝났거나 거둬졌습니다");
    await stillReadable(tool, lender.userId, facts);
    await usedLent(g, run);
    return lender;
  }
  const resource = resourceOfCall(tool, facts.args);
  if (resource && run.identity.kind === "agent" && tools.has(tool)) {
    const own = !resourceOnly.has(tool) && (await resourceSeenBy(resource, run.identity.memberId)).ok;
    if (!own) {
      const g = await findGrant(run, tool, resource);
      const lender = g?.lender ? await lenderFor(g.lender, tool, user) : null;
      //  빌려준 사람이 지금도 그 자료를 볼 수 있을 때만 — 못 보면 바꾸지 않는다(에이전트의 신원으로 불러 «없음» 이 된다).
      if (g && lender && (await resourceSeenBy(resource, lender.userId)).ok) { await usedLent(g, run); return lender; }
      //  도구가 «없음» 이라고 답하게 두면 에이전트가 «그런 자료는 없다» 고 전한다. 있는지는 말하지 않고, 청할 수 있다는 것만 알린다.
      if (!resourceOnly.has(tool)) return refuse("not_visible", `이 자료는 네 권한으로는 보이지 않는다. 없거나, 볼 수 있는 사람이 정해져 있다. 이름이나 번호가 맞다면 ${ACCESS_TOOL} 에 capability «${tool}», resource «${resource}» 를 적어 청한다. 부탁한 사람이 볼 수 있는 자료면 그 사람에게 묻는다`);
    }
  }
  if (!tools.has(tool) || resourceOnly.has(tool)) return refuse("not_in_ceiling", needsMe.has(tool) ? `'${tool}' 은(는) 본인 이름으로 적거나 바꾸는 도구라 본인의 허락이 먼저입니다. ${ACCESS_TOOL} 로 청합니다`
    : `이 실행은 '${tool}' 도구를 쓸 수 없습니다. 꼭 필요하면 ${ACCESS_TOOL} 로 무엇이 왜 필요한지 밝혀 청합니다`);
  if (run.privateOwner && run.identity.kind === "agent" && facts.writes !== false && !ALWAYS_TOOLS.includes(tool)) {
    return refuse("private_read", "이 실행은 개인 자료를 읽었습니다. 그 내용이 공용 기록으로 새지 않도록 라이블리에 적거나 바깥에 쓰는 도구는 막혀 있습니다. 답으로만 전하세요");
  }
  //  본인 이름으로 쓰는 허용을 썼다고 적는다 — 본인이 목록에서 몇 번 쓰였는지 본다.
  if (run.identity.kind === "member" && facts.writes !== false && !ALWAYS_TOOLS.includes(tool)) { const g = await findGrant(run, tool, ANY); if (g?.kind === "act") await markGrantUsed(g.id); }
  return user;
}
