// 다리 → 에이전트(#5827 2단계 · 대표 결정 2026-12-02) — 행(경로 · 실행) · 넘기기 · 답 보내기. 순수 판정은 agent-plan.ts.
//  ① 넘기기: 다리 판정을 지난 글이 에이전트 경로에 맞으면(core.forwardClaimed) 앱 작업 대신 에이전트에게 맡긴다(ai-runs/agent-handle → 대화 실행 코어).
//     맡긴 쪽은 서버가 아는 사실로 적는다: 맞춘 구성원 · 같은 슬랙의 가입하지 않은 사람(경로의 external 이 켜졌을 때만) · 경로에 못 박은 봇이면 그 에이전트 자신 · 그 밖의 봇.
//     받을지 · 무엇을 할 수 있는지는 코어의 정책이 정한다. 스레드의 앞 글은 다리의 봇으로 읽어 자료로 싣는다.
//     이 다리에는 단추가 없어 에이전트가 되묻지 못한다. 단추 · 진행 표시 · 중단은 메신저 모듈(대화 방식을 켠 다리)의 것이다.
//  ② 답 보내기: 실행마다 답할 자리(채널 · 스레드)를 적어 두고, 받는 쪽이 3초마다 끝난 실행을 훑어 임대(next_try_at)를 조건부로 잡은 쪽 하나만 그 스레드에 보내고 replied_at 을 적는다
//     (실행의 끝은 다른 프로세스에서 날 수 있어 끝 갈고리 대신 훑는다 — 청/녹 두 슬롯이 함께 훑어도 잡기가 하나로 묶는다).
import { dataStores } from "../../db/data-stores.js";
import { isDeepStrictEqual } from "node:util";
import { itemsPool } from "../../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../../db/tenant-column.js";
import { HttpError } from "../../http-error.js";
import { logger } from "../../log.js";
import { getMember } from "../store/members.js";
import type { ActorRef, Audience, ContextLine } from "../../agent-runtime/contract.js";
import { agentItself } from "../../agent-runtime/work.js";
import { cleanName } from "../../agent-runtime/plan.js";
import { placeKeyOf } from "../../messenger/keys.js";
import * as store from "./store.js";
import { isSlackTransport, shortError } from "./plan.js";
import { allReceivers, failed, inTenant, memberGate, resolveActor, setError, type Receiver, type WorkItem } from "./core.js";
import {
  normalizeAgentRoutes, matchAgentRoute, routeRevision, splitReply, quietBroadcasts, retryableReplyError, replyBackoffMs,
  SENDER_PER_HOUR, ROUTE_PER_DAY, EXTERNAL_ROUTE_PER_DAY, REPLY_MAX_ATTEMPTS, REPLY_EXPIRE_HOURS, type AgentRoute, type AgentPlace, type ThreadLine,
} from "./agent-plan.js";
import { carriedRule, holdNotice, routeItems, routeState, ruleOf, stoppedBy, type RouteRule } from "./route-rule.js";
import { routeHoldNow } from "./route-use.js";

const T_ROUTE = "org_bridge_agent_route";
const T_RUN = "org_bridge_agent_run";
const missing = (e: unknown): boolean => ["42P01", "42703"].includes((e as { code?: string })?.code ?? "");

// ── 경로 ────────────────────────────────────────────────────────────────────────────────────
// 새 칸을 만들기 전의 판에서도 읽는다. 예전 판에서 이미 은퇴한 담당은 저장된 켬 상태와 무관하게 중단한다.
const routesSql = `SELECT r.bridge_id, r.seq, r.agent_key, r.match, r.routine, r.external, r.enabled,
  r.created_by, extract(epoch FROM r.created_at)::text AS created_epoch,
  ((to_jsonb(r)->>'retired_at') IS NOT NULL OR (r.enabled AND a.stage='retired')) AS retired, to_jsonb(r)->'rule' AS rule, to_jsonb(r)->>'uid' AS uid
  FROM ${T_ROUTE} r LEFT JOIN agent a ON a.key=r.agent_key AND a.tenant_id=r.tenant_id`;
const routeOf = (x: Record<string, unknown>): AgentRoute => {
  const rule = routeItems(ruleOf(x.rule));
  return {
    seq: Number(x.seq), agent_key: String(x.agent_key), match: (x.match ?? { on: "mention" }) as AgentRoute["match"],
    routine: (x.routine as string | null) ?? null, external: x.external === true, enabled: x.enabled !== false && x.retired !== true,
    ...(x.retired === true ? { retired: true as const } : {}), ...(Object.keys(rule).length ? { rule } : {}),
  };
};
// 만든 관리자는 봇을 정하지 않은 신호를 허락한 사람이다. 그 사람의 도구·컴퓨터·계정을 사용하지 않는다.
type DeliveryRoute = AgentRoute & { revision: string; maker: string | null; uid: string | null };
/** 그 다리의 경로를 차례대로 읽는다. 접수용 조회에서만 판과 만든 사람을 함께 읽는다. */
export function agentRoutesOf(bridgeId: string): Promise<AgentRoute[]>;
export function agentRoutesOf(bridgeId: string, delivery: true): Promise<DeliveryRoute[]>;
export async function agentRoutesOf(bridgeId: string, delivery = false): Promise<AgentRoute[]> {
  try {
    const rows = (await itemsPool.query(`${routesSql} WHERE r.tenant_id=${TENANT_DEFAULT_EXPR} AND r.bridge_id = $1 ORDER BY r.seq`, [bridgeId])).rows as Record<string, unknown>[];
    return rows.map(r => delivery ? { ...routeOf(r), revision: routeRevision(r), maker: (r.created_by as string | null) ?? null, uid: r.uid as string | null } : routeOf(r));
  } catch (e) { if (missing(e)) return []; throw e; }
}
/** 그 에이전트를 부르는 경로(다리마다) — 에이전트 설정 · 노출 경고가 읽는다. */
export async function routesOfAgent(agentKey: string): Promise<Array<AgentRoute & { bridge_id: string }>> {
  try {
    return ((await itemsPool.query(`${routesSql} WHERE r.tenant_id=${TENANT_DEFAULT_EXPR} AND r.agent_key = $1 ORDER BY r.bridge_id, r.seq`, [agentKey])).rows as Record<string, unknown>[])
      .map((x) => ({ ...routeOf(x), bridge_id: String(x.bridge_id) }));
  } catch (e) { if (missing(e)) return []; throw e; }
}
type SavedRow = Record<string, unknown>;
const same = (old: SavedRow, r: AgentRoute): boolean => old.agent_key === r.agent_key
  && old.routine === r.routine && old.external === r.external && isDeepStrictEqual(old.match, r.match);
/** 다시 저장한 줄이 앞의 어느 규칙인가 — 내용이 같으면 차례가 달라도 그 규칙이고, 아니면 같은 자리에서 조건만 고친 규칙이다. 앞의 규칙 하나는 한 줄에만 잇는다. */
function continued(previous: SavedRow[], routes: AgentRoute[]): Map<AgentRoute, SavedRow> {
  const out = new Map<AgentRoute, SavedRow>(), left = [...previous], here = (x: SavedRow, r: AgentRoute) => Number(x.seq) === r.seq;
  const edited = (x: SavedRow, r: AgentRoute) => here(x, r) && x.agent_key === r.agent_key && x.routine === r.routine && (x.match as AgentRoute["match"] | null)?.on === r.match.on;
  for (const fits of [(x: SavedRow, r: AgentRoute) => here(x, r) && same(x, r), same, edited]) for (const r of routes) {
    const n = out.has(r) ? -1 : left.findIndex(x => fits(x, r));
    if (n >= 0) out.set(r, left.splice(n, 1)[0]!);
  }
  return out;
}
/** 이어 줄 설정 — 차례만 옮겼으면 그대로, 조건을 바꿨으면 기간 · 제외일 · 하루 횟수만 잇는다. */
function keptRule(old: SavedRow | undefined, r: AgentRoute): RouteRule | null {
  if (!old?.rule) return null;
  if (!same(old, r)) return carriedRule(old, r);
  const { off, ...rule } = ruleOf(old.rule), by = stoppedBy(routeState(old));
  return !r.enabled && off && by && by !== "admin" ? { ...rule, off } : rule;
}
/** 그 다리의 경로를 통째로 갈아 끼운다(트랜잭션 하나). 입력 검사는 부르는 쪽(capabilities/bridge saveBridge)이 normalizeAgentRoutes 로 먼저 한다. */
export async function setAgentRoutes(bridgeId: string, input: unknown, actor: string): Promise<AgentRoute[]> {
  const { routes, errors } = normalizeAgentRoutes(input);
  if (errors.length) throw new Error(errors.join(" · "));
  const c = await itemsPool.connect();
  try {
    await c.query("BEGIN");
    // 은퇴와 동시에 저장할 때도 은퇴한 담당을 다시 켜지 않는다. 두 경로는 에이전트 행부터 잡는다.
    const targets = [...new Set(routes.map(r => r.agent_key))].sort();
    const current = await c.query("SELECT key, stage FROM agent WHERE key=ANY($1::text[]) ORDER BY key FOR SHARE", [targets]);
    const retired = new Set(current.rows.filter(a => a.stage === "retired").map(a => a.key));
    if (routes.some(r => r.enabled && retired.has(r.agent_key))) {
      throw new HttpError(409, "물러난 담당의 호출은 켤 수 없습니다. 새 담당을 지정해 주세요.");
    }
    // 공용 봇의 다른 규칙을 저장해도 그대로인 호출의 생성 시각·담당·중단 이유를 건드리지 않는다.
    // 생성 시각은 이미 받은 일을 실행할 때 그때 그 규칙이 맞는지 다시 확인하는 데도 쓰인다.
    const previous = (await c.query(
      `SELECT r.*, extract(epoch FROM r.created_at)::text AS created_epoch, to_jsonb(r) ? 'retired_at' AS tracks_retirement FROM ${T_ROUTE} r
        WHERE bridge_id=$1 ORDER BY seq FOR UPDATE`, [bridgeId],
    )).rows;
    const from = continued(previous, routes), keep: number[] = [];
    for (const r of routes) {
      const old = previous.find(x => Number(x.seq) === r.seq);
      if (old && same(old, r) && old.enabled === r.enabled && !(old.retired_at && r.enabled)) {
        if (old.retired_at) r.retired = true;
        keep.push(r.seq);
      }
    }
    await dataStores.agents(c).query(`DELETE FROM ${T_ROUTE} WHERE bridge_id=$1 AND seq <> ALL($2::int[])`, [bridgeId, keep]);
    for (const r of routes) {
      if (keep.includes(r.seq)) continue;
      const old = from.get(r), uid = old?.uid ? [old.uid] : [];
      await dataStores.agents(c).query(`INSERT INTO ${T_ROUTE}(bridge_id, seq, agent_key, match, routine, external, enabled, created_by${uid.length ? ", uid" : ""}) VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8${uid.length ? ",$9" : ""})`,
        [bridgeId, r.seq, r.agent_key, JSON.stringify(r.match), r.routine, r.external, r.enabled, actor, ...uid]);
      const rule = keptRule(old, r);
      if (rule) await dataStores.agents(c).query(`UPDATE ${T_ROUTE} SET rule = CASE WHEN $3::jsonb ? 'off'
        THEN jsonb_set($3::jsonb, '{off,at}', to_jsonb(extract(epoch FROM created_at)::text)) ELSE $3::jsonb END WHERE bridge_id=$1 AND seq=$2`, [bridgeId, r.seq, JSON.stringify(rule)]);
      // 순서가 바뀌었어도 은퇴로 꺼진 호출이면 다시 지정할 때까지 일반 대화로 넘기지 않는다.
      const stopped = !r.enabled && previous.find(x => x.tracks_retirement && same(x, r)
        && (x.retired_at || (x.enabled && retired.has(r.agent_key))));
      if (stopped) {
        await dataStores.agents(c).query(`UPDATE ${T_ROUTE} SET retired_at=COALESCE($3::timestamptz, now()) WHERE bridge_id=$1 AND seq=$2`,
          [bridgeId, r.seq, stopped.retired_at]);
        r.retired = true;
      }
    }
    await c.query("COMMIT");
  } catch (e) { await c.query("ROLLBACK").catch(() => {}); throw e; }
  finally { c.release(); }
  return routes;
}
/** 다리를 지울 때 그 경로도 지운다. */
export async function removeAgentRoutes(bridgeId: string): Promise<void> {
  try { await dataStores.agents(itemsPool).query(`DELETE FROM ${T_ROUTE} WHERE bridge_id = $1`, [bridgeId]); } catch (e) { if (!missing(e)) throw e; }
}

/** 그 자리에 맞는 경로(없으면 null). */
export async function routeFor(bridgeId: string, place: AgentPlace): Promise<DeliveryRoute | null> {
  return matchAgentRoute(await agentRoutesOf(bridgeId, true), place, true);
}

// ── 넘기기 ────────────────────────────────────────────────────────────────────────────────────
const filteredAgent = async (r: Receiver, key: string, why: string): Promise<void> => {
  r.status.filtered = (r.status.filtered ?? 0) + 1;
  r.status.last_filtered = why.slice(0, 300);
  await store.markBridgeEvent(r.bridge.id, key, `filtered:${why}`.slice(0, 500)).catch(() => {});
};
/** 운영 고장(설정 · 키 · 줄 · DB) — 실패로 세고 다리 상태의 마지막 오류에 남긴다(관리자가 다리 상태에서 본다 — 격리 리뷰 2단계 R1 F11). */
const failedAgent = async (r: Receiver, key: string, why: string): Promise<void> => {
  failed(r, why.slice(0, 300));
  await store.markBridgeEvent(r.bridge.id, key, `failed:${why}`.slice(0, 500)).catch(() => {});
};
/** 거름으로 셀 거절 — 사람 · 관계 · 단계 판정(예상한 거절). 나머지 4xx(키 없음 · 줄 가득 · 리듬 없음 …)는 운영 고장이다. */
const EXPECTED_REFUSALS: ReadonlySet<string> = new Set(["not_allowed", "policy_denied", "busy", "limit"]);

/** 거절 까닭 → 부른 사람에게 보일 안내(직접 부른 것만). 코어의 까닭은 이미 사람에게 보여도 되는 글이다. */
const refusalNotice = (agentName: string, why: string): string => `지금 «${agentName}» 에게 일을 맡기지 못했어요 — ${why}`;

/** 이 호출의 기간 · 제외일 · 하루 횟수와 이 다리의 상한 · 같은 스레드의 겹침 — 걸리면 까닭과 부른 사람에게 보일 안내. 같은 스레드 · 같은 에이전트의 앞 질문이 아직이면 기다리게 한다(답의 차례 · 맥락 — R1 F8). */
async function limitOf(r: Receiver, agentKey: string, agentName: string, place: AgentPlace, route: AgentRoute, external: boolean): Promise<{ why: string; notice: string | null } | null> {
  const held = await routeHoldNow(r.bridge.id, route.seq, agentKey);
  if (held) return { why: held.why, notice: holdNotice(agentName, held) };
  const one = async (sql: string, params: unknown[]): Promise<Record<string, unknown> | undefined> => (await itemsPool.query(sql, params)).rows[0] as Record<string, unknown> | undefined;
  const busy = await one(
    `SELECT b.run_id FROM ${T_RUN} b JOIN org_app_ai_run x ON x.id = b.run_id
      WHERE b.bridge_id = $1 AND b.channel = $2 AND b.thread_ts = $3 AND b.agent_key = $4 AND b.replied_at IS NULL AND x.status IN ('queued','running') LIMIT 1`,
    [r.bridge.id, place.channel, place.thread_ts, agentKey]);
  if (busy) return { why: `같은 스레드의 앞 질문(실행 #${busy.run_id})에 아직 답하는 중입니다`, notice: `«${agentName}» 가 이 스레드의 앞 질문에 답하는 중이에요 — 답이 올라온 뒤 이어서 불러 주세요.` };
  if (place.sender) {
    const n = Number((await one(`SELECT count(*)::int AS n FROM ${T_RUN} WHERE bridge_id = $1 AND sender = $2 AND created_at > now() - interval '1 hour'`, [r.bridge.id, place.sender]))?.n ?? 0);
    if (n >= SENDER_PER_HOUR) return { why: `보낸 사람 ${place.sender} 의 실행이 한 시간 상한(${SENDER_PER_HOUR})에 닿았습니다`, notice: `한 시간에 ${SENDER_PER_HOUR}번까지 부를 수 있어요 — 잠시 뒤 다시 불러 주세요.` };
  }
  const cap = external ? EXTERNAL_ROUTE_PER_DAY : ROUTE_PER_DAY;
  const n = Number((await one(
    `SELECT count(*)::int AS n FROM ${T_RUN} WHERE bridge_id = $1 AND agent_key = $2 AND created_at > now() - interval '1 day' ${external ? "AND external" : ""}`, [r.bridge.id, agentKey]))?.n ?? 0);
  if (n >= cap) return { why: `다리 '${r.bridge.id}' 의 에이전트 '${agentKey}' 실행이 하루 상한(${cap}${external ? " · 바깥 사람" : ""})에 닿았습니다`, notice: `오늘은 «${agentName}» 를 더 부를 수 없어요 — 내일 다시 불러 주세요.` };
  return null;
}

const SLACK_USER = /^[UW][A-Z0-9]{4,20}$/;
const THREAD_STANDING: Readonly<Record<ThreadLine["kind"], ContextLine["standing"]>> = { member: "member", self: "self", agent: "agent", outside: "unknown", bot: "bot" };

/**
 * 맞는 경로가 있는 글을 에이전트 실행으로 넘긴다 — 열쇠는 이미 쥐었다(core.work). 거른 · 실패한 까닭은 열쇠 행과 상태에 남기고, 직접 부른 사람에게만 안내한다.
 */
export async function forwardToAgent(r: Receiver, item: WorkItem, place: AgentPlace, route: DeliveryRoute): Promise<void> {
  const v = item.verdict;
  const key = v.key!;
  if (route.retired) {
    await filteredAgent(r, key, "물러난 담당의 호출을 중단했습니다");
    return;
  }
  //  신호(봇 글 — 리마인더 · 워크플로)는 부른 사람이 없어 안내가 가지 않는다 — 거절 · 실패면 그 스레드에 한 줄을 단다(조용히 사라지지 않게 · 격리 리뷰 2단계 R2 F4).
  const signalNote = async (why: string): Promise<void> => {
    if (!(route.match.from_bot === true && place.from_bot) || !r.hooks.postReply) return;
    await r.hooks.postReply(r, place.channel, place.thread_ts, `⚠️ ${route.agent_key}: 이번 신호를 받지 못했어요 — ${why.slice(0, 300)}`).catch(() => null);
  };
  //  설정 · 신원 · 읽기 고장 — 다리 상태에 남기고, 신호면 그 스레드에 · 직접 부른 글이면 부른 사람에게 알린다(격리 리뷰 2단계 R3 F9).
  const failNote = async (why: string): Promise<void> => {
    await failedAgent(r, key, why);
    await signalNote(why);
    if (v.explicit) await r.hooks.notice?.(r, item as never, `지금 «${route.agent_key}» 에게 일을 맡기지 못했어요 — 관리자에게 알려 주세요(다리 상태에 까닭이 남아요).`);
  };
  let agent: { key: string; name: string; stage: string; sponsor_member: string } | undefined;
  try {
    agent = (await itemsPool.query(`SELECT key, name, stage, sponsor_member FROM agent WHERE key = $1`, [route.agent_key])).rows[0] as typeof agent;
  } catch (e) { await failNote(`에이전트 '${route.agent_key}' 를 읽지 못했습니다: ${shortError(e)}`); return; }
  if (!agent) { await failNote(`에이전트 '${route.agent_key}' 가 없습니다(경로 ${route.seq}) — 다리의 에이전트 경로를 고칩니다`); return; }
  if (agent.stage === "retired") {
    await filteredAgent(r, key, "물러난 담당의 호출을 중단했습니다");
    return;
  }
  if (agent.stage === "paused") {
    await filteredAgent(r, key, `에이전트 '${agent.key}' 는 ${agent.stage === "paused" ? "멈춤" : "물러남"} 상태입니다`);
    await signalNote(`«${agent.name}» 는 지금 ${agent.stage === "paused" ? "멈춰" : "물러나"} 있어요`);
    if (v.explicit) await r.hooks.notice?.(r, item as never, refusalNotice(agent.name, agent.stage === "paused" ? "지금 멈춰 있어요." : "물러난 에이전트예요."));
    return;
  }
  const signal = route.match.from_bot === true && place.from_bot;
  let requester: string | null = null;
  let who = place.sender ?? "?";
  let kind: "member" | "outside" | "bot" = "outside";
  if (signal) kind = "bot";
  else if (v.actor.kind === "member") {
    const a = await resolveActor(r, item);
    const gate = "error" in a ? null : await memberGate(a.member);
    if (!("error" in a) && !gate) { requester = a.member; who = (await getMember(a.member))?.display_name || a.member; kind = "member"; }
    else if (!route.external) {
      await filteredAgent(r, key, "error" in a ? a.error : gate!);
      if ("error" in a && a.notice && v.explicit) await r.hooks.notice?.(r, item as never, a.notice);
      return;
    }
  } else if (v.actor.kind === "bot") {
    await filteredAgent(r, key, "봇 · 워크플로의 글은 봇 글 경로(from_bot)로만 받습니다");
    return;
  } else if (!route.external) {
    await filteredAgent(r, key, "구성원이 아닌 사람의 글인데 이 경로는 바깥 사람 요청을 받지 않습니다");
    return;
  }
  const external = kind === "outside";
  try {
    const lim = await limitOf(r, agent.key, agent.name, place, route, external);
    if (lim) { await filteredAgent(r, key, lim.why); if (lim.notice && v.explicit) await r.hooks.notice?.(r, item as never, lim.notice); await signalNote(lim.why); return; }
  } catch (e) { if (!missing(e)) { await failNote(`상한을 세지 못했습니다: ${shortError(e)}`); return; } }
  const { agentRunMember } = await import("../../v6/record/agent-member.js");
  const agentMember = await agentRunMember(agent.key).catch(() => null);
  if (!agentMember) { await failNote(`에이전트 '${agent.key}' 의 신원이 아직 없습니다(배포 중)`); return; }
  const priv = r.hooks.placePrivate ? await r.hooks.placePrivate(r, place).catch(() => true) : true;
  const thread = place.in_thread && r.hooks.threadContext ? await r.hooks.threadContext(r, item as never, place, agent.key).catch(() => []) : [];
  const known = kind === "outside" && place.sender ? (await r.hooks.senderOutside?.(r, place.sender).catch(() => null)) ?? null : null, sender = place.sender ?? "?";
  //  경로에 못 박은 봇의 글만 «그 에이전트 자신의 일» 이다(관리자가 정한 신호). 봇을 정하지 않은 경로의 봇 글은 누가 썼는지 모르는 것이라 그 봇의 이름으로 넘긴다 — 셸은 켜지지 않는다.
  const pinned = signal && !!route.match.bots?.length;
  const actor: ActorRef = pinned ? agentItself(agent.key)
    : { system: "slack", externalId: sender, kind: kind === "bot" ? "automation" : "person", memberId: requester, standing: requester ? "member" : known ? (known.outside ? "external" : "colleague") : "unknown", assurance: requester ? "matched" : "none", displayName: requester ? who : known?.name ?? sender };
  const dm = place.on === "dm", scope: Audience["scope"] = dm ? "person" : priv ? "group" : "channel";
  const audience: Audience = { scope, placeKey: placeKeyOf("slack", scope, place.channel), memberId: dm ? requester : null, hasExternal: place.external ?? true };
  const tags = [...(kind !== "bot" && place.sender ? [{ who: actor.displayName ?? sender, id: place.sender }] : []), ...thread.flatMap((l) => (l.id ? [{ who: l.who, id: l.id }] : []))].filter((x, n, all) => SLACK_USER.test(x.id) && all.findIndex((y) => y.id === x.id) === n).slice(0, 12);
  const how = `네 답은 이 슬랙 스레드에 그대로 올라간다. 슬랙 mrkdwn 으로 쓴다.${tags.length ? ` 사람을 부를 때 쓸 태그: ${tags.map((x) => `${cleanName(x.who)} <@${x.id}>`).join(" · ")}.` : ""}`;
  let runId: number;
  try {
    const [{ askAgent }, { liveAiRunDeps }, { AGENT_RECORD_APP_ID }] = await Promise.all([import("../../ai-runs/agent-handle.js"), import("../../ai-runs/live.js"), import("../../v6/record/enabled.js")]);
    const deps = await liveAiRunDeps();
    // 기존 다리도 참여자와 스레드를 조회한 사이에 바뀐 외부 허용·호출 조건을 적용한다.
    const current = await routeFor(r.bridge.id, place);
    if (!current?.enabled || current.revision !== route.revision) {
      await filteredAgent(r, key, "호출 중단");
      return;
    }
    runId = (await askAgent({
      appId: AGENT_RECORD_APP_ID, requester: requester ?? agentMember, requesterKind: "member", source: r.hooks.jobSource, agentKey: agent.key, routine: route.routine,
      label: `${agent.name} · 슬랙 ${dm ? "DM" : place.on === "mention" ? "멘션" : "글"}${signal ? " · 신호" : external ? " · 바깥 사람" : ` · ${who}`}`.slice(0, 120),
      who: { actor, trigger: signal ? "event" : "manual", createdBy: signal && !pinned ? current.maker : null, appId: null },
      text: place.text.slice(0, 20_000), context: thread.map((l): ContextLine => ({ who: l.who, standing: THREAD_STANDING[l.kind], text: l.text })), attachments: (place.files ?? []).map((name, n) => ({ id: `file-${n + 1}`, name })),
      handed: { audience, how },
    }, deps)).id;
  } catch (e) {
    const status = (e as { status?: number })?.status;
    const code = (e as { body?: { code?: string } })?.body?.code;
    const why = shortError(e);
    if (code && EXPECTED_REFUSALS.has(code)) await filteredAgent(r, key, `에이전트가 받지 않았습니다(${status} ${code}): ${why}`);
    else await failedAgent(r, key, `에이전트에게 맡기지 못했습니다(${status ?? "?"}${code ? ` ${code}` : ""}): ${why}`);
    logger.warn({ bridge: r.bridge.id, agent: agent.key, status, code, err: why }, "[bridge] 에이전트에게 맡기지 못했다");
    if (v.explicit) await r.hooks.notice?.(r, item as never, refusalNotice(agent.name, why));
    await signalNote(why);
    return;
  }
  //  실행은 접수됐다 — 답할 자리를 적지 못해도 «넘기지 못함» 으로 남기지 않는다(실행은 돈다 · 다시 묻게 하면 겹친다 — R1 F10). 답이 안 올라갈 수 있음을 상태에 남긴다.
  try {
    const uid = route.uid ? [route.uid] : [];   // 배포 중에는 칸을 만들기 전의 표로 먼저 돈다. 그때도 답할 자리는 적는다.
    await dataStores.agents(itemsPool).query(`INSERT INTO ${T_RUN}(run_id, bridge_id, agent_key, event_key, channel, thread_ts, external, signal, private, sender, route_seq${uid.length ? ", route_uid" : ""}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11${uid.length ? ",$12" : ""})`,
      [runId, r.bridge.id, agent.key, key, place.channel, place.thread_ts, external, signal, priv, place.sender, route.seq, ...uid]);
  } catch (e) {
    setError(r, `실행 #${runId}(에이전트 '${agent.key}')의 답할 자리를 적지 못했습니다 — 답이 스레드에 안 올라갈 수 있습니다: ${shortError(e)}`);
    logger.error({ bridge: r.bridge.id, agent: agent.key, run: runId, err: shortError(e) }, "[bridge] 답할 자리를 적지 못했다");
  }
  r.status.forwarded = (r.status.forwarded ?? 0) + 1;
  await store.markBridgeEvent(r.bridge.id, key, `forwarded:agent:${agent.key}:run:${runId}`.slice(0, 500)).catch(() => {});
  logger.info({ bridge: r.bridge.id, agent: agent.key, run: runId, external, signal, private: priv, on: place.on }, "[bridge] 에이전트 실행으로 넘겼다");
  await r.hooks.forwarded?.(r, item as never);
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

/** 그 다리의 아직 보내지 않은 답을 닫는다(다리를 껐거나 지웠다 — 다시 켰을 때 묵은 답이 늦게 올라가지 않게 · R1 F12). 닫은 수. */
export async function closeOpenReplies(bridgeId: string, why: string): Promise<number> {
  try { return (await dataStores.agents(itemsPool).query(`UPDATE ${T_RUN} SET replied_at = now(), reply_error = $2 WHERE bridge_id = $1 AND replied_at IS NULL`, [bridgeId, why.slice(0, 500)])).rowCount ?? 0; }
  catch (e) { if (missing(e)) return 0; throw e; }
}

async function sweepReceiver(r: Receiver): Promise<number> {
  //  기한이 지난 것은 닫는다(받는 쪽이 오래 내려가 있었다 — 흔적 없이 남기지 않는다 · R1 F12).
  try {
    const expired = (await dataStores.agents(itemsPool).query(
      `UPDATE ${T_RUN} SET replied_at = now(), reply_error = $2 WHERE bridge_id = $1 AND replied_at IS NULL AND created_at < now() - make_interval(hours => $3::int)`,
      [r.bridge.id, `기한 지남 — 실행 뒤 ${REPLY_EXPIRE_HOURS}시간 안에 보내지 못했습니다`, REPLY_EXPIRE_HOURS])).rowCount ?? 0;
    if (expired) setError(r, `에이전트의 답 ${expired}개를 기한(${REPLY_EXPIRE_HOURS}시간) 안에 보내지 못해 닫았습니다`);
  } catch (e) { if (missing(e)) return 0; throw e; }
  const rows = (await itemsPool.query(
    `SELECT b.run_id, b.channel, b.thread_ts, b.agent_key, b.sent_chunks, b.attempts, a.stage, x.status, x.result->>'text' AS text, x.error
       FROM ${T_RUN} b JOIN org_app_ai_run x ON x.id = b.run_id LEFT JOIN agent a ON a.key = b.agent_key
      WHERE b.bridge_id = $1 AND b.replied_at IS NULL AND (b.next_try_at IS NULL OR b.next_try_at <= now()) AND x.status NOT IN ('queued','running')
      ORDER BY b.run_id LIMIT 20`, [r.bridge.id])).rows as Array<{
    run_id: string | number; channel: string; thread_ts: string | null; agent_key: string; sent_chunks: number; attempts: number; stage: string | null;
    status: string; text: string | null; error: string | null;
  }>;
  let sent = 0;
  for (const x of rows) {
    //  한 번만 — 잡은 쪽만 보낸다(두 슬롯 · 두 받는 쪽이 함께 훑어도).
    //   잡기는 임대다(2분) — 보내고 나서야 «보냄»(replied_at)을 적는다. 보내는 중에 프로세스가 죽으면(롤 · 재시작) 임대가 끝난 뒤 남은 조각부터 다시 보낸다(격리 리뷰 2단계 R3 F11).
    const won = (await dataStores.agents(itemsPool).query(`UPDATE ${T_RUN} SET next_try_at = now() + interval '2 minutes' WHERE run_id = $1 AND replied_at IS NULL AND (next_try_at IS NULL OR next_try_at <= now()) RETURNING run_id`, [x.run_id])).rowCount;
    if (!won) continue;
    //  멈춘 · 물러난(지운) 에이전트의 답은 보내지 않는다 — 멈추기 전에 모은 자료로 만든 답이 그 뒤에 나가지 않게(R1 F13).
    if (x.stage !== "working" && x.stage !== "learning" && x.stage !== "probation") {
      await dataStores.agents(itemsPool).query(`UPDATE ${T_RUN} SET replied_at = now(), reply_error = $2 WHERE run_id = $1`, [x.run_id, `에이전트가 ${x.stage === "paused" ? "멈춤" : x.stage === "retired" ? "물러남" : "없음"} 상태라 답을 보내지 않았습니다`]).catch(() => {});
      continue;
    }
    const body = x.status === "done"
      ? (x.text && x.text.trim() ? x.text : "(답이 비어 있습니다 — 에이전트가 글을 남기지 않았어요)")
      : `⚠️ 답을 준비하지 못했어요${x.status === "canceled" ? "(취소됨)" : ""} — ${String(x.error ?? x.status).slice(0, 300)}`;
    const chunks = splitReply(quietBroadcasts(body));
    let done = Math.max(0, Number(x.sent_chunks) || 0);
    const ts: string[] = [];
    try {
      for (; done < chunks.length; done++) {
        const t = await r.hooks.postReply!(r, x.channel, x.thread_ts, chunks[done]);
        //  조각마다 보낸 수를 적는다 — 이어 보낼 때 이미 올린 조각을 다시 올리지 않게.
        await dataStores.agents(itemsPool).query(`UPDATE ${T_RUN} SET sent_chunks = $2, reply_ts = reply_ts || $3::text[] WHERE run_id = $1`, [x.run_id, done + 1, t ? [t] : []]).catch(() => {});
        if (t) ts.push(t);
      }
      await dataStores.agents(itemsPool).query(`UPDATE ${T_RUN} SET replied_at = now(), next_try_at = NULL, reply_error = NULL WHERE run_id = $1`, [x.run_id]).catch(() => {});
      sent++;
    } catch (e) {
      //  잠깐의 막힘(속도 · 슬랙 고장 · 시간 초과)이면 보낸 조각 수를 적고 잡기를 풀어 뒤에 이어 보낸다. 다시 보내도 같은 실패이거나 다섯 번째면 포기하고 다리 상태에 남긴다(R1 F7).
      const why = shortError(e);
      const attempts = (Number(x.attempts) || 0) + 1;
      const again = retryableReplyError(why) && attempts < REPLY_MAX_ATTEMPTS;
      await dataStores.agents(itemsPool).query(
        `UPDATE ${T_RUN} SET attempts = $2, sent_chunks = $3, reply_error = $4,
                replied_at = CASE WHEN $5::boolean THEN NULL ELSE now() END, next_try_at = CASE WHEN $5::boolean THEN now() + make_interval(secs => $6::int) ELSE NULL END
          WHERE run_id = $1`,
        [x.run_id, attempts, done, why.slice(0, 500), again, Math.round(replyBackoffMs(attempts) / 1000)]).catch(() => {});
      if (!again) setError(r, `에이전트 '${x.agent_key}' 의 답(실행 #${x.run_id})을 스레드에 보내지 못했습니다: ${why}`);
      logger.warn({ bridge: r.bridge.id, run: Number(x.run_id), agent: x.agent_key, attempts, again, err: why }, "[bridge] 에이전트의 답을 보내지 못했다");
    }
  }
  return sent;
}

/** 보존 — 답할 자리 기록은 30일. */
export async function pruneAgentRuns(days = 30): Promise<number> {
  try { return (await dataStores.agents(itemsPool).query(`DELETE FROM ${T_RUN} WHERE created_at < now() - make_interval(days => $1::int)`, [days])).rowCount ?? 0; }
  catch (e) { if (missing(e)) return 0; throw e; }
}

// ── 노출 경고 — 슬랙 채널의 사람 ─────────────────────────────────────────────────────────────────
/**
 * 그 다리의 채널들에 든 사람 — 구성원으로 맞춘 사람(신원 표 · 확정 · 활성)과 맞추지 못한 사람 수(바깥 사람 · 봇). 에이전트의 답 · 쓰기가 닿는 사람을 센다.
 *  채널마다 최대 1,000명. 못 읽으면 error 에 까닭(셈은 읽은 만큼).
 */
export async function slackChannelPeople(bridgeId: string, channels: readonly string[]): Promise<{ members: string[]; outside: number; error: string | null; capped: boolean }> {
  const [{ readSecretOf }, { slackCall, slackOk, slackError, liveSlackApi }] = await Promise.all([import("./manager.js"), import("./slack/api.js")]);
  const row = await store.getBridge(bridgeId);
  if (!row || !isSlackTransport(row.transport) || !row.bot_token_ref) return { members: [], outside: 0, error: `슬랙 다리 '${bridgeId}' 가 없다`, capped: false };
  const token = await readSecretOf(row.bot_token_ref).catch(() => null);
  if (!token) return { members: [], outside: 0, error: `다리 '${bridgeId}' 의 봇 토큰이 없다`, capped: false };
  const users = new Set<string>();
  let error: string | null = null;
  let capped = false;
  for (const ch of channels) {
    let cursor = "";
    for (let page = 0; page < 5; page++) {
      const res = await slackCall(token, "conversations.members", { channel: ch, limit: 200, ...(cursor ? { cursor } : {}) }, { json: false }, liveSlackApi());
      if (!slackOk(res)) { error = slackError(res) === "missing_scope" ? `${ch}: 다리 봇에 채널 사람을 읽을 권한(channels:read · groups:read)이 없음` : `${ch}: ${slackError(res)}`; break; }
      for (const u of (Array.isArray(res.body?.members) ? res.body!.members : []) as unknown[]) if (typeof u === "string") users.add(u);
      cursor = String((res.body?.response_metadata as { next_cursor?: string } | undefined)?.next_cursor ?? "");
      if (!cursor) break;
      if (page === 4) capped = true;   // 다섯 쪽(1,000명)을 넘는 채널 — 셈은 «이상» 이다
    }
  }
  if (!users.size) return { members: [], outside: 0, error, capped };
  const rows = (await itemsPool.query(
    `SELECT DISTINCT pi.external_id, om.id FROM person_identity pi JOIN org_member om ON om.id = pi.person_id
      WHERE pi.system = 'slack' AND pi.state = 'confirmed' AND om.state = 'active' AND pi.external_id = ANY($1::text[])`, [[...users]])).rows as Array<{ external_id: string; id: string }>;
  const mapped = new Set(rows.map((r) => r.external_id));
  return { members: [...new Set(rows.map((r) => r.id))], outside: [...users].filter((u) => !mapped.has(u)).length, error, capped };
}
