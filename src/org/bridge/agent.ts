// 다리 → 에이전트(#5827 2단계 · 대표 결정 2026-12-02) — 행(경로 · 실행) · 넘기기 · 답 보내기. 순수 판정은 agent-plan.ts.
//  ① 넘기기: 다리 판정을 지난 글이 에이전트 경로에 맞으면(core.forwardClaimed) 앱 작업 대신 에이전트 실행(ai-runs submitRun · 부른 자리 bridge)을 낸다.
//     보낸 사람을 구성원으로 맞추면 그 사람이 요청자이고 에이전트의 요청 관계 안이어야 한다. 맞추지 못한 사람 · 봇은 경로의 external 이 켜졌을 때만
//     에이전트 구성원의 이름으로 받는다. 스레드의 앞 글은 다리의 봇으로 읽어 싣는다.
//  ② 답 보내기: 실행마다 답할 자리(채널 · 스레드)를 적어 두고, 받는 쪽이 3초마다 끝난 실행을 훑어 replied_at 을 조건부로 잡은 쪽 하나만 그 스레드에 보낸다
//     (실행의 끝은 다른 프로세스에서 날 수 있어 끝 갈고리 대신 훑는다 — 청/녹 두 슬롯이 함께 훑어도 잡기가 하나로 묶는다).
import { itemsPool } from "../../db/client.js";
import { logger } from "../../log.js";
import { getMember } from "../store/members.js";
import { grantsField, effectiveScopes } from "../../auth/permissions.js";
import type { LivelyUser } from "../../context.js";
import * as store from "./store.js";
import { shortError } from "./plan.js";
import { allReceivers, inTenant, resolveActor, type Receiver, type WorkItem } from "./core.js";
import { normalizeAgentRoutes, matchAgentRoute, splitReply, bridgePrompt, type AgentRoute, type AgentPlace } from "./agent-plan.js";

const T_ROUTE = "org_bridge_agent_route";
const T_RUN = "org_bridge_agent_run";
const missing = (e: unknown): boolean => ["42P01", "42703"].includes((e as { code?: string })?.code ?? "");

// ── 경로 ────────────────────────────────────────────────────────────────────────────────────
const routeOf = (x: Record<string, unknown>): AgentRoute => ({
  seq: Number(x.seq), agent_key: String(x.agent_key), match: (x.match ?? { on: "mention" }) as AgentRoute["match"],
  routine: (x.routine as string | null) ?? null, external: x.external === true, enabled: x.enabled !== false,
});
/** 그 다리의 에이전트 경로(차례대로). 표가 아직 없으면(롤 창) 빈 목록 — 종전대로 앱 대상만. */
export async function agentRoutesOf(bridgeId: string): Promise<AgentRoute[]> {
  try {
    return ((await itemsPool.query(`SELECT seq, agent_key, match, routine, external, enabled FROM ${T_ROUTE} WHERE bridge_id = $1 ORDER BY seq`, [bridgeId])).rows as Record<string, unknown>[]).map(routeOf);
  } catch (e) { if (missing(e)) return []; throw e; }
}
/** 그 에이전트를 부르는 경로(다리마다) — 에이전트 설정 · 노출 경고가 읽는다. */
export async function routesOfAgent(agentKey: string): Promise<Array<AgentRoute & { bridge_id: string }>> {
  try {
    return ((await itemsPool.query(`SELECT bridge_id, seq, agent_key, match, routine, external, enabled FROM ${T_ROUTE} WHERE agent_key = $1 ORDER BY bridge_id, seq`, [agentKey])).rows as Record<string, unknown>[])
      .map((x) => ({ ...routeOf(x), bridge_id: String(x.bridge_id) }));
  } catch (e) { if (missing(e)) return []; throw e; }
}
/** 그 다리의 경로를 통째로 갈아 끼운다(트랜잭션 하나). 입력 검사는 부르는 쪽(capabilities/bridge saveBridge)이 normalizeAgentRoutes 로 먼저 한다. */
export async function setAgentRoutes(bridgeId: string, input: unknown, actor: string): Promise<AgentRoute[]> {
  const { routes, errors } = normalizeAgentRoutes(input);
  if (errors.length) throw new Error(errors.join(" · "));
  const c = await itemsPool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`DELETE FROM ${T_ROUTE} WHERE bridge_id = $1`, [bridgeId]);
    for (const r of routes) {
      await c.query(`INSERT INTO ${T_ROUTE}(bridge_id, seq, agent_key, match, routine, external, enabled, created_by) VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8)`,
        [bridgeId, r.seq, r.agent_key, JSON.stringify(r.match), r.routine, r.external, r.enabled, actor]);
    }
    await c.query("COMMIT");
  } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; }
  finally { c.release(); }
  return routes;
}
/** 다리를 지울 때 그 경로도 지운다. */
export async function removeAgentRoutes(bridgeId: string): Promise<void> {
  try { await itemsPool.query(`DELETE FROM ${T_ROUTE} WHERE bridge_id = $1`, [bridgeId]); } catch (e) { if (!missing(e)) throw e; }
}

/** 그 자리에 맞는 경로(없으면 null). */
export async function routeFor(bridgeId: string, place: AgentPlace): Promise<AgentRoute | null> {
  return matchAgentRoute(await agentRoutesOf(bridgeId), place);
}

// ── 넘기기 ────────────────────────────────────────────────────────────────────────────────────
const kstNow = (ms: number): string => new Date(ms + 9 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
const filteredAgent = async (r: Receiver, key: string, why: string): Promise<void> => {
  r.status.filtered = (r.status.filtered ?? 0) + 1;
  r.status.last_filtered = why.slice(0, 300);
  await store.markBridgeEvent(r.bridge.id, key, `filtered:${why}`.slice(0, 500)).catch(() => {});
};

/** 거절 까닭 → 부른 사람에게 보일 안내(직접 부른 것만). */
function refusalNotice(code: string | undefined, status: number | undefined, agentName: string, fallback: string): string {
  if (code === "not_requester") return `«${agentName}» 에게 일을 맡길 수 있는 사람이 아니에요 — 이 에이전트의 책임자에게 «요청할 수 있는 사람» 에 넣어 달라고 해 주세요.`;
  if (code === "account_unavailable") return `워크스페이스 AI 키가 없어 «${agentName}» 가 일하지 못해요 — 관리자에게 알려 주세요.`;
  if (code === "bad_state") return `«${agentName}» 는 지금 멈춰 있어요.`;
  if (status === 429) return `지금 «${agentName}» 에게 요청이 몰려 있어요 — 잠시 뒤 다시 불러 주세요.`;
  return `«${agentName}» 에게 넘기지 못했어요 — ${fallback}`;
}

/**
 * 맞는 경로가 있는 글을 에이전트 실행으로 넘긴다 — 열쇠는 이미 쥐었다(core.work). 거른 · 실패한 까닭은 열쇠 행과 상태에 남기고, 직접 부른 사람에게만 안내한다.
 */
export async function forwardToAgent(r: Receiver, item: WorkItem, place: AgentPlace, route: AgentRoute): Promise<void> {
  const v = item.verdict;
  const key = v.key!;
  const agent = (await itemsPool.query(`SELECT key, name, stage, sponsor_member FROM agent WHERE key = $1`, [route.agent_key]).catch(() => ({ rows: [] }))).rows[0] as
    { key: string; name: string; stage: string; sponsor_member: string } | undefined;
  if (!agent) { await filteredAgent(r, key, `에이전트 '${route.agent_key}' 가 없습니다(경로 ${route.seq})`); return; }
  if (agent.stage === "paused" || agent.stage === "retired") {
    await filteredAgent(r, key, `에이전트 '${agent.key}' 는 ${agent.stage === "paused" ? "멈춤" : "물러남"} 상태입니다`);
    if (v.explicit) await r.hooks.notice?.(r, item as never, refusalNotice("bad_state", undefined, agent.name, ""));
    return;
  }
  //  누가 — 구성원으로 맞추면 그 사람이 요청자. 맞추지 못한 사람 · 봇은 경로가 바깥 사람 요청을 켰을 때만 받는다(요청자 = 에이전트 구성원).
  //   다리의 run_as(앱 작업을 대신 돌릴 구성원)는 에이전트 경로에서 쓰지 않는다 — 에이전트는 남의 이름으로 돌지 않는다.
  let requester: string | null = null;
  let who = place.sender ?? "?";
  if (v.actor.kind === "member") {
    const a = await resolveActor(r, item);
    if (!("error" in a)) { requester = a.member; who = (await getMember(a.member))?.display_name || a.member; }
    else if (!route.external) {
      await filteredAgent(r, key, a.error);
      if (a.notice && v.explicit) await r.hooks.notice?.(r, item as never, a.notice);
      return;
    }
  } else if (!route.external) {
    await filteredAgent(r, key, "봇 · 바깥 사람의 글인데 이 경로는 바깥 사람 요청을 받지 않습니다");
    return;
  }
  const external = requester === null;
  const { agentRunMember, agentMemberUser } = await import("../../v6/record/agent-member.js");
  const agentMember = await agentRunMember(agent.key);
  if (!agentMember) { await filteredAgent(r, key, `에이전트 '${agent.key}' 의 신원이 아직 없습니다(배포 중)`); return; }
  let user: LivelyUser | null;
  if (requester) {
    const m = await getMember(requester);
    user = m ? { userId: m.id, email: m.email ?? "", scopes: effectiveScopes(m), ...grantsField(m), projects: ["*"] } : null;
  } else user = await agentMemberUser(agentMember);
  if (!user) { await filteredAgent(r, key, "요청자를 찾지 못했습니다"); return; }
  const thread = place.in_thread && r.hooks.threadContext ? await r.hooks.threadContext(r, item as never, place).catch(() => []) : [];
  const prompt = bridgePrompt({ agentName: agent.name, who, external, on: place.on, text: place.text, thread, nowText: kstNow(r.deps.now()), routine: route.routine });
  try {
    const [{ submitRun }, { liveAiRunDeps }, { AGENT_RECORD_APP_ID }] = await Promise.all([
      import("../../ai-runs/service.js"), import("../../ai-runs/live.js"), import("../../v6/record/enabled.js")]);
    const out = await submitRun({ app_id: AGENT_RECORD_APP_ID, agent_key: agent.key, ...(route.routine ? { routine: route.routine } : {}), prompt,
      label: `${agent.name} · 슬랙 ${place.on === "dm" ? "DM" : place.on === "mention" ? "멘션" : "글"}${external ? " · 바깥 사람" : ` · ${who}`}`.slice(0, 120) },
    user, { source: r.hooks.jobSource, agentTrigger: "bridge", bridgeExternal: external }, await liveAiRunDeps());
    const runId = Number(out.id);
    await itemsPool.query(`INSERT INTO ${T_RUN}(run_id, bridge_id, agent_key, event_key, channel, thread_ts, external) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [runId, r.bridge.id, agent.key, key, place.channel, place.thread_ts, external]);
    r.status.forwarded = (r.status.forwarded ?? 0) + 1;
    await store.markBridgeEvent(r.bridge.id, key, `forwarded:agent:${agent.key}:run:${runId}`.slice(0, 500)).catch(() => {});
    logger.info({ bridge: r.bridge.id, agent: agent.key, run: runId, external, on: place.on }, "[bridge] 에이전트 실행으로 넘겼다");
    await r.hooks.forwarded?.(r, item as never);
  } catch (e) {
    const status = (e as { status?: number })?.status;
    const code = (e as { body?: { code?: string } })?.body?.code;
    const why = shortError(e);
    if (status && status < 500) await filteredAgent(r, key, `에이전트 실행을 받지 않았습니다(${status}${code ? ` ${code}` : ""}): ${why}`);
    else {
      r.status.failed = (r.status.failed ?? 0) + 1;
      await store.markBridgeEvent(r.bridge.id, key, `failed:${why}`.slice(0, 500)).catch(() => {});
    }
    logger.warn({ bridge: r.bridge.id, agent: agent.key, status, code, err: why }, "[bridge] 에이전트 실행을 시작하지 못했다");
    if (v.explicit) await r.hooks.notice?.(r, item as never, refusalNotice(code, status, agent.name, why));
  }
}

// ── 답 보내기 ─────────────────────────────────────────────────────────────────────────────────
export const REPLY_SWEEP_MS = 3000;
let sweepTimer: NodeJS.Timeout | null = null;
let sweeping = false;
/** 받는 쪽이 붙을 때 부른다(멱등) — 3초마다 끝난 에이전트 실행을 훑어 답을 보낸다. 프로세스를 붙잡지 않는다(unref). */
export function ensureAgentReplySweeper(): void {
  if (sweepTimer) return;
  sweepTimer = setInterval(() => { void sweepAllReplies(); }, REPLY_SWEEP_MS);
  sweepTimer.unref?.();
}
export function stopAgentReplySweeper(): void { if (sweepTimer) { clearInterval(sweepTimer); sweepTimer = null; } }

/** 모든 받는 쪽(답을 보낼 수 있는 것)을 한 번 훑는다 — 시험이 직접 부른다. */
export async function sweepAllReplies(): Promise<number> {
  if (sweeping) return 0;
  sweeping = true;
  let n = 0;
  try {
    for (const r of allReceivers()) {
      if (r.retired || !r.hooks.postReply) continue;
      n += await inTenant(r, () => sweepReceiver(r)).catch((e) => { logger.warn({ bridge: r.bridge.id, err: shortError(e) }, "[bridge] 에이전트 답을 훑지 못했다"); return 0; });
    }
  } finally { sweeping = false; }
  return n;
}

async function sweepReceiver(r: Receiver): Promise<number> {
  let rows: Array<{ run_id: string | number; channel: string; thread_ts: string | null; status: string; text: string | null; error: string | null; agent_key: string }>;
  try {
    rows = (await itemsPool.query(
      `SELECT b.run_id, b.channel, b.thread_ts, b.agent_key, x.status, x.result->>'text' AS text, x.error
         FROM ${T_RUN} b JOIN org_app_ai_run x ON x.id = b.run_id
        WHERE b.bridge_id = $1 AND b.replied_at IS NULL AND x.status NOT IN ('queued','running') AND b.created_at > now() - interval '2 days'
        ORDER BY b.run_id LIMIT 20`, [r.bridge.id])).rows;
  } catch (e) { if (missing(e)) return 0; throw e; }
  let sent = 0;
  for (const x of rows) {
    //  한 번만 — 잡은 쪽만 보낸다(두 슬롯 · 두 받는 쪽이 함께 훑어도).
    const won = (await itemsPool.query(`UPDATE ${T_RUN} SET replied_at = now() WHERE run_id = $1 AND replied_at IS NULL RETURNING run_id`, [x.run_id])).rowCount;
    if (!won) continue;
    const body = x.status === "done"
      ? (x.text && x.text.trim() ? x.text : "(답이 비어 있습니다 — 에이전트가 글을 남기지 않았어요)")
      : `⚠️ 답을 준비하지 못했어요${x.status === "canceled" ? "(취소됨)" : ""} — ${String(x.error ?? x.status).slice(0, 300)}`;
    try {
      for (const chunk of splitReply(body)) await r.hooks.postReply!(r, x.channel, x.thread_ts, chunk);
      sent++;
    } catch (e) {
      const why = shortError(e);
      await itemsPool.query(`UPDATE ${T_RUN} SET reply_error = $2 WHERE run_id = $1`, [x.run_id, why.slice(0, 500)]).catch(() => {});
      logger.warn({ bridge: r.bridge.id, run: Number(x.run_id), agent: x.agent_key, err: why }, "[bridge] 에이전트의 답을 보내지 못했다");
    }
  }
  return sent;
}

/** 보존 — 답할 자리 기록은 30일. */
export async function pruneAgentRuns(days = 30): Promise<number> {
  try { return (await itemsPool.query(`DELETE FROM ${T_RUN} WHERE created_at < now() - make_interval(days => $1::int)`, [days])).rowCount ?? 0; }
  catch (e) { if (missing(e)) return 0; throw e; }
}

// ── 노출 경고 — 슬랙 채널의 사람 ─────────────────────────────────────────────────────────────────
/**
 * 그 다리의 채널들에 든 사람 — 구성원으로 맞춘 사람(신원 표 · 확정 · 활성)과 맞추지 못한 사람 수(바깥 사람 · 봇). 에이전트의 답 · 쓰기가 닿는 사람을 센다.
 *  채널마다 최대 1,000명. 못 읽으면 error 에 까닭(셈은 읽은 만큼).
 */
export async function slackChannelPeople(bridgeId: string, channels: readonly string[]): Promise<{ members: string[]; outside: number; error: string | null }> {
  const [{ readSecretOf }, { slackCall, slackOk, slackError, liveSlackApi }] = await Promise.all([import("./manager.js"), import("./slack/api.js")]);
  const row = await store.getBridge(bridgeId);
  if (!row || row.transport !== "slack_socket" || !row.bot_token_ref) return { members: [], outside: 0, error: `슬랙 다리 '${bridgeId}' 가 없다` };
  const token = await readSecretOf(row.bot_token_ref).catch(() => null);
  if (!token) return { members: [], outside: 0, error: `다리 '${bridgeId}' 의 봇 토큰이 없다` };
  const users = new Set<string>();
  let error: string | null = null;
  for (const ch of channels) {
    let cursor = "";
    for (let page = 0; page < 5; page++) {
      const res = await slackCall(token, "conversations.members", { channel: ch, limit: 200, ...(cursor ? { cursor } : {}) }, { json: false }, liveSlackApi());
      if (!slackOk(res)) { error = `${ch}: ${slackError(res)}`; break; }
      for (const u of (Array.isArray(res.body?.members) ? res.body!.members : []) as unknown[]) if (typeof u === "string") users.add(u);
      cursor = String((res.body?.response_metadata as { next_cursor?: string } | undefined)?.next_cursor ?? "");
      if (!cursor) break;
    }
  }
  if (!users.size) return { members: [], outside: 0, error };
  const rows = (await itemsPool.query(
    `SELECT DISTINCT pi.external_id, om.id FROM person_identity pi JOIN org_member om ON om.id = pi.person_id
      WHERE pi.system = 'slack' AND pi.state = 'confirmed' AND om.state = 'active' AND pi.external_id = ANY($1::text[])`, [[...users]])).rows as Array<{ external_id: string; id: string }>;
  const mapped = new Set(rows.map((r) => r.external_id));
  return { members: [...new Set(rows.map((r) => r.id))], outside: [...users].filter((u) => !mapped.has(u)).length, error };
}
