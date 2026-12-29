// #7052 개인 기억 범위. 일반 요청은 이 파일을 거쳐 현재 담당과 현재 대화 상대를 확인한다.
// 별도 검토 도구만 인증된 업무 실행으로 다른 대상의 범위를 열 수 있다.
import type { LivelyUser } from "../../context.js";
import type { CapabilityCtx } from "../types.js";
import { isHumanSurface, recordCtxOf } from "../record-identity.js";
import { itemsPool } from "../../db/client.js";
import { agentRecordEnabled } from "../../v6/record/enabled.js";
import { hasPersonalUse, loadRun } from "../../v6/record/run-store.js";
import { runMemoryScope, type MemoryScope } from "../../v6/record/memory-scope.js";
import { sessionAgentUsable } from "../../v6/record/session-agent.js";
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
  if (!user?.userId || user.appId || user.appServer || user.appAddress || user.oauthClientId || user.run?.grant || ctx?.incognito
      || ctx?.batch || ctx?.nested || ctx?.source?.startsWith("app") || user.tokenSource === "surface"
      || (!user.run && (!ctx?.session || user.toolCeiling != null))) return null;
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
  const row = (await itemsPool.query(
    `SELECT a.id, a.member_id FROM org_session_state s
      JOIN org_session_agent sa ON sa.session_id=s.id AND sa.member_id=s.owner AND sa.detached_at IS NULL
      JOIN agent a ON a.key=sa.agent_key AND a.stage NOT IN ('paused','retired')
      WHERE s.id=$1 AND s.owner=$2 AND a.key=$3 AND s.invites='[]'::jsonb AND NOT s.incognito
      AND COALESCE(s.kind,'human')='human' AND COALESCE(to_jsonb(s)->>'app_id','')=''`, [c.session_id, user.userId, c.agent])).rows[0];
  if (!row) return null;
  // 구성원 연결 전의 에이전트는 대화 담당 요청권이 없어도 앱 기록을 위해 같은 이름으로 식별될 수 있다.
  // 개인 기억을 읽고 쓸 때에는 본인이 그 담당에게 일을 맡길 수 있는지 확인한다.
  if (row.member_id == null && !await sessionAgentUsable(c.agent, user.userId)) return null;
  return { id: Number(row.id), key: c.agent, member: user.userId, personal: user.userId,
    run: null, requester: user.userId, review: false };
}

export async function writeMemory(user: LivelyUser, ctx: CapabilityCtx | undefined, input: MemoryInput) {
  if (ctx?.readOnly) throw memoryDenied();
  const scope = await memoryScopeOf(user, ctx);
  if (!scope) throw memoryDenied();
  return saveMemory(scope, input, text => assertNoContentSecrets({ body_md: text }));
}

// 개인 화면에서 본인과 한 대화만 읽는다. 관리자도 예외가 없고 이 인자는 실행 토큰에 적용하지 않는다.
async function readScope(user: LivelyUser, ctx: CapabilityCtx | undefined, key?: string): Promise<MemoryScope | null> {
  if (key === undefined) return memoryScopeOf(user, ctx);
  if (!key || user.run || ctx?.session || ctx?.incognito || ctx?.source?.startsWith("app")
      || !(await isHumanSurface(user, ctx)) || !(await sessionAgentUsable(key, user.userId))) return null;
  const agent = (await itemsPool.query("SELECT id FROM agent WHERE key=$1", [key])).rows[0];
  if (!agent) return null;
  return { id: Number(agent.id), key, member: user.userId, personal: user.userId, run: null, requester: user.userId, review: false };
}

export async function getMemory(user: LivelyUser, ctx: CapabilityCtx | undefined, name: string, agent?: string) {
  const scope = await readScope(user, ctx, agent);
  const doc = scope && (await findMemories(scope, { name })).rows[0];
  if (!doc) throw memoryMissing();
  return memoryView(doc);
}

export async function listMemories(user: LivelyUser, ctx: CapabilityCtx | undefined,
  options: { q?: string; light?: boolean; limit: number; offset: number; orderBy?: string; memory_of?: string }) {
  const { limit, offset } = options, scope = await readScope(user, ctx, options.memory_of);
  const page = scope ? await findMemories(scope, options) : { rows: [], total: 0 };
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
  return rows.map(({ name, title, body_md }) => {
    const entry = { name, title, memory: true };
    if (input.mode === "names") return entry;
    const lines = body_md.split("\n");
    const from = Math.max(0, lines.findIndex(s => terms.some(t => s.toLowerCase().includes(t))));
    // 호출 훅은 줄 번호가 없을 때 벡터 유사도를 표시한다. 낱말 일치에는 실제 본문 줄을 보낸다.
    return { ...entry, line: from + 1, section: "개인 기억", snippet: lines.slice(from).join(" ").replace(/\s+/g, " ").slice(0, 240) };
  });
}
