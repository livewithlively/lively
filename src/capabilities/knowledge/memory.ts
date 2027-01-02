// #7052 개인 기억 범위. 일반 요청은 이 파일을 거쳐 현재 담당과 현재 대화 상대를 확인한다.
// 별도 검토 도구만 인증된 업무 실행으로 다른 대상의 범위를 열 수 있다.
import type { LivelyUser } from "../../context.js";
import type { CapabilityCtx } from "../types.js";
import { isHumanSurface, recordCtxOf } from "../record-identity.js";
import { isAdmin } from "../principal.js";
import { personalMemoryCaller } from "../session-agent-access.js";
import { itemsPool } from "../../db/client.js";
import { agentRecordEnabled } from "../../v6/record/enabled.js";
import { hasPersonalUse, loadRun } from "../../v6/record/run-store.js";
import { runMemoryScope, type MemoryScope } from "../../v6/record/memory-scope.js";
import { unansweredFeedback } from "../../v6/record/memory-review.js";
import { memoryReceipt, privateSessionScope } from "../../v6/record/session-agent.js";
import { findMemories, memoryDenied, memoryMissing, memoryView, saveMemory, type MemoryInput } from "../../v6/knowledge-memory.js";
import { recallQueryText } from "../../v6/knowledge-chunk-search.js";
import { parseQueryTerms } from "../../v6/query-terms.js";
import { assertNoContentSecrets } from "../content-secrets.js";
import { HttpError } from "../rest-util.js";

export function parseMemoryOption(value: unknown): boolean | undefined {
  if (value === undefined || value === true || value === false) return value;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new HttpError(400, "memory 값은 true 또는 false로 지정하세요.");
}

export async function memoryScopeOf(user: LivelyUser, ctx?: CapabilityCtx): Promise<MemoryScope | null> {
  if (!personalMemoryCaller(user, ctx) || (!user.run && !ctx?.session)) return null;
  if (!(await agentRecordEnabled())) return null;
  const c = await recordCtxOf(user, ctx);
  if (!c.agent || c.member !== user.userId || c.surface !== "mcp") return null;
  if (user.run) {
    const run = await loadRun(user.run.run);
    const scope = runMemoryScope(run, c.agent, user.userId, c.steered_by ?? null, !!c.self_run);
    if (scope?.personal && !(await hasPersonalUse(scope.id, scope.member))) return null;
    return scope;
  }
  // 세션을 같이 보게 된 뒤의 요청이나 앱이 붙여 둔 에이전트의 요청에는 개인 기억을 싣지 않는다.
  if (!c.session_id || c.steered_by !== user.userId) return null;
  return privateSessionScope(c.session_id,user.userId,c.agent);
}

/** 지금 실행이 답할 리더 의견의 수. 담당 본인의 독립 업무가 아니거나 답할 도구가 없으면 0. */
export async function opinionsToAnswer(user: LivelyUser, ctx?: CapabilityCtx): Promise<number> {
  if (!user.run || (user.toolCeiling && !user.toolCeiling.includes("agent_memory_feedback"))) return 0;
  const scope = await memoryScopeOf(user, ctx);
  return scope?.run && !scope.personal ? unansweredFeedback(scope.id, scope.member) : 0;
}

export async function writeMemory(user: LivelyUser, ctx: CapabilityCtx | undefined, input: MemoryInput) {
  if (ctx?.readOnly) throw memoryDenied();
  const scope = await memoryScopeOf(user, ctx);
  if (!scope) throw memoryDenied();
  return saveMemory(scope, input, text => assertNoContentSecrets({ body_md: text }));
}

// 개인 화면에서 본인과 한 대화만 읽는다. 관리자도 예외가 없고 이 인자는 실행 토큰에 적용하지 않는다.
// 담당이 멈췄거나 물러났거나 더는 요청할 수 없어도 본인과 대화하며 남긴 기억은 본인이 읽는다.
export async function readScope(user: LivelyUser, ctx: CapabilityCtx | undefined, key?: string): Promise<MemoryScope | null> {
  if (key === undefined) return memoryScopeOf(user, ctx);
  if (!key || user.run || user.sessionCredential || ctx?.session || !personalMemoryCaller(user, ctx)
      || !(await isHumanSurface(user, ctx)) || !(await agentRecordEnabled())) return null;
  const agent = (await itemsPool.query("SELECT id FROM agent WHERE key=$1", [key])).rows[0];
  if (!agent) return null;
  return { id: Number(agent.id), key, member: user.userId, personal: user.userId, run: null, requester: user.userId, review: false };
}

/** 담당의 업무 기억은 사람이 보는 화면에서만 연다. 실행과 세션의 자격, 도구 호출에는 열지 않는다.
 *  일반 대화에는 늘 담당이 있어 다른 에이전트가 읽는 길이 되기 때문이다. */
export const workViewer = async (user: LivelyUser, ctx?: CapabilityCtx): Promise<boolean> => !ctx?.session && isHumanSurface(user, ctx);

/** 책임자와 관리자가 화면에서 여는 담당의 독립 업무 기억. 대화 상대가 있는 개인 기억은 이 범위에 들어가지 않는다. */
export async function workScope(user: LivelyUser, ctx: CapabilityCtx | undefined, key: string): Promise<MemoryScope | null> {
  if (!(await workViewer(user, ctx))) return null;
  const agent = (await itemsPool.query(`SELECT id,member_id FROM agent WHERE key=$1 AND member_id IS NOT NULL
    AND (sponsor_member=$2 OR $3::boolean)`, [key, user.userId, isAdmin(user)])).rows[0];
  return agent ? { id: Number(agent.id), key, member: agent.member_id, personal: "", run: null, requester: user.userId, review: false } : null;
}

export async function getMemory(user: LivelyUser, ctx: CapabilityCtx | undefined, name: string, agent?: string) {
  const scope = await readScope(user, ctx, agent);
  const doc = scope && (await findMemories(scope, { name, stopped: agent !== undefined })).rows[0];
  if (!doc) throw memoryMissing();
  return memoryView(doc);
}

export async function listMemories(user: LivelyUser, ctx: CapabilityCtx | undefined,
  options: { q?: string; light?: boolean; limit: number; offset: number; orderBy?: string; memory_of?: string }) {
  const { limit, offset } = options, scope = await readScope(user, ctx, options.memory_of);
  const page = scope ? await findMemories(scope, { ...options, stopped: options.memory_of !== undefined }) : { rows: [], total: 0 };
  const entries = page.rows.map(row => memoryView(row, options.light));
  return { entries, total: page.total, limit, offset, has_more: offset + entries.length < page.total };
}

// 팀 검색 기록·외부 임베딩·소환 판정기에는 기억의 이름과 본문을 보내지 않는다.
// 일반 소환의 나중 전달이나 캐시를 거치지 않고 응답을 조립할 때 원자료를 다시 확인한다.
export async function memoryHits(user: LivelyUser, ctx: CapabilityCtx | undefined, input: {
  q: string; mode?: string; limit?: number; recall?: boolean;
}) {
  if (!input.q.trim() || (!user?.run && !ctx?.session)) return [];
  const scope = await memoryScopeOf(user, ctx);
  if (!scope) return [];
  const q = input.recall ? recallQueryText(input.q) : input.q;
  const { rows } = await findMemories(scope, { q, limit: input.limit ?? 10 });
  const terms = parseQueryTerms(q).flatMap(t => [t.t, t.stem]).filter(Boolean).map(t => t.toLowerCase());
  return rows.map(doc => {
    const { name, title, body_md } = doc;
    const entry = { name, title, memory: true, ...(input.recall && !scope.run && scope.personal
      ? { memory_receipt: memoryReceipt(scope,doc) } : {}) };
    if (input.mode === "names") return entry;
    const lines = body_md.split("\n");
    const from = Math.max(0, lines.findIndex(s => terms.some(t => s.toLowerCase().includes(t))));
    // 호출 훅은 줄 번호가 없을 때 벡터 유사도를 표시한다. 낱말 일치에는 실제 본문 줄을 보낸다.
    return { ...entry, line: from + 1, section: "개인 기억", snippet: lines.slice(from).join(" ").replace(/\s+/g, " ").slice(0, 240) };
  });
}
