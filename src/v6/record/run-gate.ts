// 실행 토큰이 도구를 부를 때마다 하는 검사(#6666) — 정책을 세울 때 허용됐다는 것으로 넘어가지 않는다. 실행이 끝났거나 · 허용을 거뒀거나 · 동의를 거뒀거나 · 손발에서
//  뺐으면 바로 다음 호출부터 막힌다. 그래서 여기서 읽는 것은 하나도 기억해 두지 않는다.
//
//  돌려주는 것은 «누구로 부를 것인가» 다. 대개 토큰의 신원 그대로이고, 요청한 본인이 자료 하나를 빌려준 호출만 그 사람으로 바꿔 부른다:
//   에이전트가 못 보는 그 자료 하나를 · 그 도구로만 · 그 대화에서만. 바꾼 신원에는 그 도구 하나의 상한이 실려 다른 일에는 쓰이지 않는다.
import { itemsPool } from "../../db/client.js";
import { HttpError } from "../../http-error.js";
import type { LivelyUser } from "../../context.js";
import { effectiveScopes, grantsField, runGrants } from "../../auth/permissions.js";
import { DANGEROUS_SCOPES } from "../../auth/scopes.js";
import { getMember } from "../../org/store/members.js";
import { ALWAYS_TOOLS, ANY, ACCESS_TOOL, ConfirmAsked, confirmerOf, DM_ONLY, onlyMember, resourceOfCall, toolsOfCapability, unattended } from "./access-spec.js";
import { askSponsor, findGrant, liveGrantById, markGrantUsed, narrowsTo, resourceSeenBy, takeConfirm, type Grant } from "./access.js";
import { ceilingOf } from "./ceiling.js";
import { confirmFor, type ConfirmNeed } from "./confirm-tools.js";
import { inputRefusal, writesByInput } from "./agent-limits.js";
import { entrusterOf } from "./member-tools.js";
import { isMemoryName, runMemoryScope } from "./memory-scope.js";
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
  const g = grantsField(m).grants, grants = g ? runGrants(g) : undefined;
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

/**
 * 본인의 확인을 받고 하는 일(지우기 · 되살리기 · 누가 보는지 바꾸기) — 확인이 없으면 청하고 멈춘다(ConfirmAsked). 있으면 그 하나를 써서, 그 사람으로 · 그 호출 하나만 하게 한다.
 *  카드는 지금의 자료로 다시 쓴다: 이미 지워졌거나 볼 수 없게 됐으면 하지 않고, 사람이 본 것과 달라졌으면 새로 묻는다.
 */
async function requireConfirm(user: LivelyUser, run: RunRow, tool: string, need: ConfirmNeed | string): Promise<LivelyUser> {
  if (typeof need === "string") return refuse("bad_input", need);
  const me = confirmerOf(run);
  if (!me) return refuse("dm_only", DM_ONLY);
  const as = run.identity.kind === "member" ? user : await lenderFor(me, tool, user);
  if (!as) return refuse("identity_changed", "부탁한 분이 지금 이 워크스페이스의 활성 구성원이 아닙니다");
  const card = await need.card(as);
  if (typeof card === "string") return refuse("cannot_do", card);
  const used = await takeConfirm(run, tool, need.key, card);
  if (used === "ok") return { ...as, confirmed: true };
  const { requestConfirm } = await import("./policy.js");   // policy 가 이 검사의 이웃(ceiling · access)을 이미 부른다 — 서로 불러 도는 것을 피한다
  const out = await requestConfirm(run, me, tool, need.key, card);
  if (out.effect === "deny") return refuse(out.code, out.message);
  if (out.effect === "allow") return refuse("cannot_do", "확인을 청하지 못했습니다. 잠시 뒤 다시 부릅니다");
  throw new ConfirmAsked({ effect: out.effect, approval_id: out.approvalId, asked: out.title, done: false, expires_at: out.expiresAt,
    note: `아직 하지 않았다. 본인에게 확인 단추를 보냈다${used === "changed" ? "(앞서 확인한 뒤로 대상이 달라져 다시 묻는다)" : ""}. 여기서 이 턴을 마친다. 이 턴에 더 쓴 글은 사람에게 가지 않는다. 본인이 확인했다는 말이 오면 «${tool}» 을(를) 똑같은 입력으로 한 번 더 부른다. 취소했다는 말이 오면 하지 않았다고 답한다` });
}

/** 앞에 사람이 없는 실행의 되돌릴 수 없는 일 — 책임자의 판정함에 남기고 실행은 제 일을 이어 간다(#6818). */
async function leaveToSponsor(user: LivelyUser, run: RunRow, agent: NonNullable<Awaited<ReturnType<typeof agentById>>>, tool: string, need: ConfirmNeed | string): Promise<never> {
  if (typeof need === "string") return refuse("bad_input", need);
  const out = await askSponsor(run, agent, tool, need, user);
  if (out.effect === "deny") return refuse(out.code, out.message);
  if (out.effect === "allow") return refuse("cannot_do", "승인을 청하지 못했습니다");
  throw new ConfirmAsked({ effect: out.effect, approval_id: out.approvalId, asked: out.title, done: false, decided_by: out.approvers.map((a) => a.displayName || a.memberId), expires_at: out.expiresAt,
    note: "아직 하지 않았다. 되돌릴 수 없는 일이라 책임자의 「승인 요청」에 남겼다. 책임자가 허용하면 라이블리가 이 일을 이 입력 그대로 한 번 한다. 기다리거나 다시 부르지 말고 나머지 일을 이어서 하고, 결과에는 책임자의 승인을 기다린다고 적는다" });
}

/** 앱을 만들고 그 표를 다루는 도구 — 누구를 위해 하는 일인지에 따라 앱의 주인과 보이는 앱이 정해진다(apps/visibility). */
const APP_TOOL = /^(app|store)_|^org_apps?(_|$)/;

export async function requireRunTool(caller: LivelyUser, tool: string, call: ToolCallFacts = {}): Promise<LivelyUser> {
  const ref = caller.run!, facts: ToolCallFacts = writesByInput(tool, call.args) ? { ...call, writes: true } : call;
  let user = caller;
  const run = await loadRun(ref.run);
  if (!run || run.closed) return refuse("run_closed", "이 실행은 끝났습니다. 끝난 실행의 권한으로는 아무 도구도 쓸 수 없습니다");
  if (run.execution?.readOnly && facts.writes !== false) return refuse("read_only", "읽기 전용으로 시작한 업무입니다.");
  if (run.execution?.tools && !run.execution.tools.includes(tool) && !ALWAYS_TOOLS.includes(tool)) {
    return refuse("not_in_ceiling", "이번 업무에서 사용하지 않기로 한 도구입니다.");
  }
  // 자문 실행에는 쓰기·다른 실행 요청을 허용하지 않는다. 인계 접수 뒤 이전 실행의 추가 쓰기도 막는다.
  if (facts.writes !== false && /^r[1-9]\d{0,14}$/.test(ref.run)) {
    const state = await itemsPool.query("SELECT to_jsonb(r)->'relay' AS relay FROM org_agent_run r WHERE id=$1", [ref.run.slice(1)]);
    const relay = state.rows[0]?.relay;
    if (relay?.returnTo || relay?.pending || relay?.child) return refuse("read_only", "자문과 인계 대기 중에는 읽기만 가능합니다.");
  }
  const agent = await agentById(run.agentId);
  if (!agent || ["paused", "retired"].includes(String(agent.stage))) return refuse("agent_stopped", "이 에이전트는 지금 멈춰 있습니다");

  //  좁은 토큰 — 허용 하나로만 산다. 그 허용이 끝났으면 토큰도 끝이다.
  const name = tool === "knowledge_get" ? (facts.args as { name?: unknown } | null)?.name : null;
  const memory = typeof name === "string" && isMemoryName(name);
  if (ref.grant) {
    const { productChoices } = await import("../../apps/product-choices.js");
    const { productToolOwner } = await import("../../apps/provider.js");
    const app=productToolOwner(tool), products=await productChoices(String(agent.key));
    const stamp=app && run.execution?.productGrants?.[app];
    if (!products.tool(tool) || (stamp && products.explicit(app!)?.stamp!==stamp))
      return refuse("not_in_ceiling", "이 실행에서 사용할 수 없는 앱 기능입니다.");
    if (memory) return refuse("not_visible", "다른 사람의 허용으로 개인 기억을 읽을 수 없습니다.");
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

  const forWhom = run.identity.kind === "agent" && APP_TOOL.test(tool) ? entrusterOf(run.requester, String(agent.key), String(agent.sponsor_member)) : null;
  if (forWhom) user = { ...caller, entrustedBy: forWhom };
  const { tools, resourceOnly, lentOnly, needsMe } = await ceilingOf(agent, run, tool);
  //  도구는 구성원과 같이 갖지만, 다른 사람의 이름 · 계정으로 일이 돌게 하는 입력은 받지 않는다(agent-limits).
  const no = tools.has(tool) ? await inputRefusal(tool, facts.args, run.identity) : null;
  if (no) return refuse(no.code, no.message);
  //  본인의 확인을 받을 일이면 그 확인이 이 호출의 허락이다 — 아래의 개인 자료 · 공용 기록 규칙보다 먼저 본다(그 사람이 무엇을 하는지 보고 정한 일이다).
  const need = await confirmFor(tool, facts.args, run.identity.memberId);
  if (need && !unattended(run.requester)) return tools.has(tool) ? requireConfirm(user, run, tool, need) : refuse("dm_only", DM_ONLY);
  if (need && tools.has(tool) && !(typeof need === "object" && need.undo)) return leaveToSponsor(user, run, agent, tool, need);
  if (memory && (lentOnly.has(tool) || resourceOnly.has(tool))) return refuse("not_visible", "개인 기억을 빌릴 수 없습니다.");
  //  본인의 계정을 빌린 도구 — 그 사람으로 바꿔 부른다. 읽는 것만이다(적는 도구였다면 여기서 막힌다).
  if (lentOnly.has(tool)) {
    const g = await findGrant(run, tool, ANY), lender = g?.lender ? await lenderFor(g.lender, tool, user) : null;
    if (!g || !lender) return refuse("grant_ended", "계정을 빌려준 허용이 끝났거나 거둬졌습니다");
    await stillReadable(tool, lender.userId, facts);
    await usedLent(g, run);
    return lender;
  }
  const resource = resourceOfCall(tool, facts.args);
  if (memory && tools.has(tool)) {
    // 기억을 팀 지식에서 찾거나, 다른 사람이 볼 수 있는지 확인해 빌리면 안 된다.
    // 담당·수신자·원자료가 맞는지 검사하고 실제 본문 조회에서도 같은 범위를 적용한다.
    const scope = runMemoryScope(run, String(agent.key), user.userId, run.identity.kind === "member" ? user.userId : null, false);
    const { hasMemory } = await import("../knowledge-memory.js");
    if (!scope || !(await hasMemory(scope, name))) {
      return refuse("not_visible", "이 실행에서 볼 수 있는 기억을 찾지 못했습니다.");
    }
  } else if (resource && run.identity.kind === "agent" && tools.has(tool)) {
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
