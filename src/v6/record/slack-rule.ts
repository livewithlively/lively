// 에이전트에게 배정된 슬랙 호출 — 조회 · 미리보기 · 변경 · 되돌리기. 규칙은 다리의 표에 있고, 창구(agent_trigger_set)와 승인은 업무 호출 규칙과 같다.
// 새 호출을 만들거나 지우고, 응답하는 채널 · 사람 · 봇을 넓히는 일은 관리자가 다리 설정(org_bridge_set)에서 한다. 여기서는 그 범위 안에서만 바꾼다.
import { isDeepStrictEqual } from "node:util";
import { matchAgentRoute, normalizeAgentRoutes, type AgentPlace, type AgentRoute, type AgentRouteMatch } from "../../org/bridge/agent-plan.js";
import { agentRoutesOf } from "../../org/bridge/agent.js";
import { boundsFor, dailyCap, editRoute, routeItems, RouteRuleError, routeState, ruleRevision, sameRoute, stoppedBy,
  type RouteEdit, type RouteEditor, type RouteState } from "../../org/bridge/route-rule.js";
import { holdOf, routeUsed } from "../../org/bridge/route-use.js";
import { signalSample } from "../../agent-runtime/work-trigger.js";
import { cannotStartSlack } from "./handover.js";
import { managedAgent, previewWorkDecision } from "./self-duty.js";
import { fail, gate, OWN_SCHEDULE_REVIEWER, propose, viaOf, type Input, type Q, type RecordCtx, type Row } from "./service.js";

const KEY = /^slack:([a-z0-9][a-z0-9-]{0,39}):(\d{1,4})$/;
export const isSlackRule = (key: unknown): boolean => typeof key === "string" && key.startsWith("slack:");
const COLUMNS = `r.bridge_id,r.seq,r.agent_key,r.match,r.routine,r.external,r.enabled,r.created_by,
  extract(epoch FROM r.created_at)::text AS created_epoch,to_jsonb(r)->>'retired_at' AS retired_at,to_jsonb(r)->'rule' AS rule,to_jsonb(r)->>'uid' AS uid`;
const keyOf = (r: Row) => `slack:${r.bridge_id}:${r.seq}`;
async function find(q: Q, agent: string, key: unknown, lock = false): Promise<Row | null> {
  const [, bridge, seq] = KEY.exec(String(key)) ?? [];
  return bridge ? q.one(`SELECT ${COLUMNS} FROM org_bridge_agent_route r WHERE r.bridge_id=$1 AND r.seq=$2 AND r.agent_key=$3${lock ? " FOR UPDATE" : ""}`, [bridge, Number(seq), agent]) : null;
}
const conditions = (match: AgentRouteMatch, external: boolean) => ({
  places: match.places ?? null, text_has: match.text_has ?? null, top_level: match.top_level === true, ...(match.bots ? { bots: match.bots } : {}), external,
});
const specOf = (row: Row, s: Pick<RouteState, "match" | "external" | "enabled" | "rule">) => ({
  kind: "slack", bridge: row.bridge_id, duty: row.routine ?? null, enabled: s.enabled, ...routeItems(s.rule),
  slack: { on: s.match.on, from_bot: s.match.from_bot === true, ...conditions(s.match, s.external) },
});
const editorOf = (c: RecordCtx, self: boolean): RouteEditor => (self ? "self" : c.admin && viaOf(c) === "human" ? "admin" : "member");

/** 배정된 슬랙 호출과 지금 바꿀 수 있는 범위. 앱 호출(triggers)과 항목 이름이 같고, 받는 조건만 spec.slack 에 있다. */
export async function slackRules(q: Q, c: RecordCtx, agent: Row) {
  if (!(await q.one("SELECT to_regclass('org_bridge_agent_route') IS NOT NULL AS ready"))?.ready) return [];
  const rows = await q.all(`SELECT ${COLUMNS} FROM org_bridge_agent_route r WHERE r.agent_key=$1 ORDER BY r.bridge_id,r.seq`, [agent.key]);
  const bridges = rows.length ? await q.all("SELECT id,enabled,transport FROM org_slack_bridge WHERE id=ANY($1::text[])", [rows.map(r => r.bridge_id)]) : [];
  const who = editorOf(c, !!c.agent && !!c.self_run && !c.steered_by);
  return rows.map(row => {
    const state = routeState(row), by = stoppedBy(state), bounds = boundsFor(state, who);
    return { key: keyOf(row), revision: ruleRevision(row), spec: specOf(row, state), locked: by === "member" || by === "admin", stopped_by: by,
      allowed: { ...conditions(bounds.match, bounds.external), daily_limit: (who === "self" ? bounds.daily_limit : null) ?? dailyCap(bounds.external) },
      reason: blocked(agent, row, bridges) ?? (state.enabled ? null : "호출이 꺼져 있습니다."), editable: !row.retired_at };
  });
}
function blocked(agent: Row, row: Row, bridges: Row[]): string | null {
  const valid = !normalizeAgentRoutes([{ agent: agent.key, match: row.match, routine: row.routine, external: row.external }]).errors.length;
  return cannotStartSlack(agent, row, bridges.find(b => b.id === row.bridge_id), valid);
}
const canStart = async (q: Q, agent: Row, row: Row) => blocked(agent, row, await q.all("SELECT id,enabled,transport FROM org_slack_bridge WHERE id=$1", [row.bridge_id]));

const edit = (state: RouteState, patch: unknown, who: RouteEditor): RouteEdit => {
  try { return editRoute(state, patch, who); } catch (e) { if (e instanceof RouteRuleError) return fail("invalid", e.message); throw e; }
};
/** 되돌릴 변경 바로 앞의 값 — 그 변경이 바꾼 항목만 적는다. 그 뒤에 다시 바뀌었으면 되돌리지 않는다. */
async function undoPatch(q: Q, agent: Row, row: Row, i: Input): Promise<unknown> {
  if (!Number.isSafeInteger(i.undo) || i.undo <= 0 || i.patch !== undefined) return fail("invalid", "되돌릴 변경 번호만 지정해 주세요.");
  const old = await q.one(`SELECT payload FROM change_request WHERE id=$1 AND target_id=$2 AND kind='agent_change'
    AND target_kind='agent' AND status='applied' AND payload->'slack_rule'->>'key'=$3`, [i.undo, agent.id, keyOf(row)]);
  const was = old?.payload.before?.slack_rule;
  if (!was || was.saved !== ruleRevision(row)) return fail("stale", "이 호출 규칙의 마지막 변경만 되돌릴 수 있습니다.");
  const changed = (from: Row, to: Row, keys: readonly string[]) => Object.fromEntries(keys
    .filter(k => !isDeepStrictEqual(from[k] ?? null, to[k] ?? null)).map(k => [k, from[k] ?? null]));
  const now = specOf(row, routeState(row)), slack = changed(was.spec.slack, now.slack, ["places", "text_has", "top_level", "bots", "external"]);
  return { ...changed(was.spec, now, ["enabled", "description", "active_window", "exceptions", "daily_limit"]), ...(Object.keys(slack).length ? { slack } : {}) };
}

export async function changeSlackRule(q: Q, c: RecordCtx, i: Input, preview: boolean, sample?: unknown): Promise<Row> {
  const agent = await managedAgent(q, c, i.agent, preview ? "preview" : "write");
  const row = await find(q, agent.key, i.trigger);
  if (!row) return fail("not_found", "이 담당에게 배정된 슬랙 호출을 찾지 못했습니다. 새 호출은 관리자가 슬랙 봇 설정에서 만듭니다.");
  const revision = ruleRevision(row), key = keyOf(row), before = routeState(row);
  if (revision !== i.revision) return fail("stale", "다른 변경이 먼저 적용되었습니다. 최신 호출 규칙을 확인해 주세요.");
  if (i.remove !== undefined) return fail("invalid", "슬랙 호출은 여기서 지울 수 없습니다. 쓰지 않으려면 enabled를 false로 바꿔 주세요.");
  if (row.retired_at) return fail("bad_state", "담당이 물러날 때 중지한 호출입니다. 관리자가 담당을 다시 지정해야 합니다.");
  const trying = preview && sample !== undefined && i.undo === undefined && !Object.keys(i.patch ?? {}).length;
  const patch = i.undo !== undefined ? await undoPatch(q, agent, row, i) : trying ? { enabled: before.enabled } : i.patch;

  const self = !!c.agent && !!c.self_run && !c.steered_by, who = editorOf(c, self), stopped = stoppedBy(before);
  let next: RouteEdit, why: string | null = null;
  try { next = editRoute(before, patch, who); }
  catch (e) {
    if (!(e instanceof RouteRuleError)) throw e;
    // 사람이 정한 범위는 넘지만 관리자가 허용한 범위 안이면 책임자의 승인을 청한다.
    if (!self) return fail("invalid", e.message);
    try { next = editRoute(before, patch, "member"); } catch { return fail("invalid", e.message); }
    why = "사람이 정한 범위보다 넓힙니다.";
  }
  const shown = preview ? { before: specOf(row, before), after: specOf(row, next), ...(sample === undefined ? {} : { simulation: await simulate(agent, row, next, sample) }) } : {};
  if (sameRoute(before, next)) return { decision: "unchanged", status: "unchanged", revision, ...shown };
  if (next.enabled && !before.enabled) { const reason = await canStart(q, agent, row); if (reason) return fail("invalid", reason); }

  const check = c.agent ? await gate(q, agent, "authority", { change: true }) : null;
  if (check?.tier === "forbidden") return fail("forbidden", "호출 규칙을 변경할 수 없습니다.");
  const admin = next.enabled && stopped === "admin";
  if (self && stopped && stopped !== "self") why = "사람이 중지한 호출입니다.";
  else if (admin && who !== "admin") why = "관리자가 중지한 호출입니다.";
  if (check?.right?.tier === "pre_approval") why = "책임자가 사전 승인을 설정했습니다.";
  const by = c.agent && !why ? self ? OWN_SCHEDULE_REVIEWER : String(agent.sponsor_member) : null;
  const slack_rule = { key, revision, patch, ...(admin ? { admin } : {}) };
  if (preview) return { ...shown, decision: await previewWorkDecision(q, c, agent, i.apply, by, {}, { slack_rule }), reason: why, revision };
  if (typeof i.reason !== "string" || !i.reason.trim()) return fail("reason_required", "호출 규칙을 바꾸는 이유를 적어 주세요.");
  const response = await propose(q, c, {
    kind: "agent_change", target_kind: "agent", target_id: agent.id, reason: i.reason, agent, apply: i.apply,
    payload: { agent_id: agent.id, slack_rule, ...(i.undo ? { undo: i.undo } : {}) },
    own_schedule: c.agent ? { by, self, duty: key, why: why ?? "배정된 슬랙 호출을 변경했습니다." } : null,
  });
  return { ...response, decision: response.status === "applied" ? "apply" : "review", revision: response.trigger?.revision ?? revision };
}

/** 확정 — 신청한 뒤 규칙이 바뀌었으면 적용하지 않는다. 같은 판정을 확정한 사람의 자격으로 다시 한다. */
export async function applySlackRule(q: Q, c: RecordCtx, cr: Row, by: string) {
  // 담당 이관과 다리 저장도 에이전트 행을 먼저 잠근다.
  const agent = await q.one("SELECT * FROM agent WHERE id=$1 FOR NO KEY UPDATE", [cr.target_id]);
  if (!agent || agent.stage === "paused" || agent.stage === "retired") return fail("agent_stopped", "이 에이전트는 지금 일하지 않습니다.");
  const { key, revision, patch } = cr.payload.slack_rule, row = await find(q, agent.key, key, true);
  if (!row || row.retired_at || ruleRevision(row) !== revision) return fail("stale", "신청 뒤에 슬랙 호출 설정이 바뀌었습니다.");
  const before = routeState(row), who = editorOf(c, by === OWN_SCHEDULE_REVIEWER), next = edit(before, patch, who);
  const stopped = stoppedBy(before);
  if (next.enabled && !before.enabled) {
    if (stopped === "admin" && who !== "admin") return fail("forbidden", "관리자가 중지한 호출은 관리자가 다시 켤 수 있습니다.");
    if (stopped === "member" && who === "self") return fail("forbidden", "사람이 중지한 호출입니다.");
    const reason = await canStart(q, agent, row);
    if (reason) return fail("invalid", reason);
  }
  // 받는 조건이나 켬이 바뀌면 생성 시각을 올려 이미 받은 요청도 새 조건으로 다시 확인하게 한다. 만든 사람은 봇 글의 신호를 허락한 관리자라 관리자가 확정할 때만 바꾼다.
  const [saved] = await q.all(`WITH t AS (SELECT clock_timestamp() AS at)
    UPDATE org_bridge_agent_route r SET match=$4::jsonb, external=$5, enabled=$6,
      created_at=CASE WHEN $8 THEN t.at ELSE r.created_at END, created_by=CASE WHEN $8 AND $9::text IS NOT NULL THEN $9::text ELSE r.created_by END,
      rule=CASE WHEN $7::jsonb ? 'off' THEN jsonb_set($7::jsonb,'{off,at}',to_jsonb(extract(epoch FROM CASE WHEN $8 THEN t.at ELSE r.created_at END)::text)) ELSE $7::jsonb END
    FROM t WHERE r.bridge_id=$1 AND r.seq=$2 AND r.agent_key=$3 RETURNING ${COLUMNS}`,
    [row.bridge_id, row.seq, agent.key, JSON.stringify(next.match), next.external, next.enabled, JSON.stringify(next.rule), next.rebind, who === "admin" ? c.member : null]);
  if (!saved) return fail("stale", "신청 뒤에 슬랙 호출 설정이 바뀌었습니다.");
  const after = { key, revision: ruleRevision(saved), spec: specOf(saved, routeState(saved)) };
  return { before: { spec: specOf(row, before), saved: after.revision }, after };
}

/** 가상의 슬랙 글 하나로 시험한다. 적지 않은 것은 이 호출이 받는 글이라고 본다. 보낸 사람의 자격과 같은 글의 재전송은 실제로 받을 때 확인한다. */
async function simulate(agent: Row, row: Row, next: RouteEdit, sample: unknown) {
  const parsed = signalSample.safeParse(sample);
  if (!parsed.success) return fail("invalid", "시험할 글의 번호(event_id)와 fields(text · channel · bot · in_thread)를 확인해 주세요.");
  const { text, channel, bot, in_thread } = parsed.data.fields, { match } = next;
  const place: AgentPlace = {
    on: match.on, channel: String(channel ?? match.places?.[0] ?? "C00000000"), ts: "1", thread_ts: "1", in_thread: in_thread === true, top_level: in_thread !== true,
    text: String(text ?? ""), from_bot: bot !== undefined || match.from_bot === true, sender: bot !== undefined ? String(bot) : match.bots?.[0] ?? null,
  };
  const mine: AgentRoute = { seq: Number(row.seq), agent_key: agent.key, match, routine: row.routine, external: next.external, enabled: true };
  const matched = matchAgentRoute([mine], place) !== null, reasons: string[] = [];
  if (!next.enabled) reasons.push("호출이 꺼져 있습니다.");
  if (!matched) reasons.push("글이 받는 조건과 다릅니다.");
  else {
    const first = matchAgentRoute((await agentRoutesOf(row.bridge_id)).map(r => (r.seq === mine.seq ? mine : r)), place, true);
    if (first?.seq !== mine.seq) reasons.push("앞에 있는 다른 호출 규칙이 먼저 받습니다.");
  }
  const saved = { bridge_id: row.bridge_id, seq: mine.seq, agent_key: agent.key, uid: row.uid }, held = await holdOf(next.rule, saved);
  if (held) reasons.push(held.why);
  const remaining = next.rule.daily_limit == null ? null : Math.max(0, next.rule.daily_limit - await routeUsed(saved));
  return { matched, allowed: null, sender_check: "unchecked", duplicate: null, would_execute: !reasons.length, reasons, daily_remaining: remaining };
}
