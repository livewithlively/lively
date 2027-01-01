// 노드 지정 잡(#6097) — DB·연결을 읽어 node-pin.ts(순수 판정)에 넘기는 자리와, 노드 수명 사건(공유 해제·삭제) 때의 정리.
//  판정 규칙 자체는 node-pin.ts 머리말이 정본이다.
import { dataStores } from "../db/data-stores.js";
import { itemsPool } from "../db/client.js";
import { logger } from "../log.js";
import { getNode, type OrgNode } from "../node/store.js";
import { nodeOnline } from "../node/registry.js";
import { nodeHarnesses } from "../node/protocol.js";
import { ENABLED_BY_DEFAULT, NODE_PIN_ACTIONS, pinFireVerdict, type PinFireVerdict, type PinNode } from "./node-pin.js";

const PIN_ACTIONS = [...NODE_PIN_ACTIONS];

/** last_seen 이 이 안이면 «붙어 있다» 로 본다 — 노드는 상태를 수 초마다 올리고 last_seen 은 60초 스로틀로 적힌다(registry TOUCH_MIN_MS).
 *  매니지드 청/녹이 겹치는 동안 노드 연결은 다른 색의 프로세스에 있을 수 있다 — 이 프로세스의 연결 표만 보면 거짓 «오프라인» 이 된다. */
export const PIN_ONLINE_WINDOW_MS = 150_000;

export function toPinNode(n: OrgNode | null | undefined): PinNode | null {
  return n ? { id: n.id, owner_member: n.owner_member ?? null, shared: n.shared ?? null, enabled: n.enabled ?? null, guest: !!n.guest } : null;
}

/** 노드가 지금 붙어 있나 — 이 프로세스의 연결 ∨ DB last_seen 이 최근. */
export function pinNodeLive(n: Pick<OrgNode, "id" | "last_seen"> | null | undefined, now = Date.now(), online: (id: string) => boolean = nodeOnline): boolean {
  if (!n) return false;
  if (online(n.id)) return true;
  const seen = n.last_seen ? new Date(n.last_seen).getTime() : NaN;
  return Number.isFinite(seen) && now - seen <= PIN_ONLINE_WINDOW_MS;
}

/**
 * 울릴 때 판정(impure 껍데기) — 노드·연결·리스를 읽어 pinFireVerdict 에 넘긴다.
 *  리스 조회는 공유 노드의 B(LLM) 잡에서만 한다(개인 노드·노드 작업은 리스를 안 본다).
 */
export async function pinFireGate(o: {
  action: string; nodeId: string; params: Record<string, unknown>; runOnce: boolean;
  /** B 잡이면 그 하네스로 노드 선언을 본다. 노드 작업(C)은 null — caps 로 따로 본다. */
  checkHarness: boolean;
}): Promise<PinFireVerdict> {
  const row = await getNode(o.nodeId).catch(() => undefined);
  const node = toPinNode(row);
  const requester = typeof o.params.requester === "string" ? o.params.requester.trim() : "";
  const enabledBy = typeof o.params.enabled_by === "string" ? o.params.enabled_by.trim() : "";
  const harness = typeof o.params.harness === "string" ? o.params.harness.trim() : "";
  let hasLease = false;
  if (node?.shared === true && o.action !== "node_action" && requester && harness) {
    const { leaseEnvFor } = await import("../node/task-scheduler.js");
    hasLease = !!(await leaseEnvFor({ requester, harness }).catch(() => undefined));
  }
  return pinFireVerdict({
    action: o.action, node, online: pinNodeLive(row), runOnce: o.runOnce,
    requester, enabledBy, harness,
    harnesses: o.checkHarness ? nodeHarnesses(row?.agent_harnesses) : null,
    hasLease,
  });
}

/** 크론 잡 표식(`cron:<id>`)의 **대기** 위탁을 걷는다. 실행 중은 건드리지 않는다(곧 자기 경로로 종결된다).
 *  ⚠ LIKE 가 아니라 접두 정확 비교 — 잡 id 의 `_` 가 LIKE 와일드카드라 남의 크론 위탁을 잡는다(auth-failure-response 와 같은 규율). */
async function cancelQueuedOfJobs(jobIds: string[], reason: string): Promise<number> {
  if (!jobIds.length) return 0;
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_task SET status='canceled', finished_at=now(), updated_at=now(), error=COALESCE(error,'') || $2
      WHERE status='queued' AND split_part(requester_session, '#', 1) = ANY($1::text[]) RETURNING id`,
    [jobIds.map((id) => `cron:${id}`), reason]);
  return r.rowCount ?? 0;
}

/**
 * 공유 → 개인 전이(규칙 3) — 공유를 끈 노드를 지정한 잡 중 **소유자가 켜지 않은 것**과 **소유자 이름이 아닌 것**을 끈다.
 *  · 노드 작업 기본 켬(enabled_by = default)은 개인 노드에서도 켜 두는 결정이라(상민님 12-11 · D1) 끄지 않는다.
 *  · 꺼진 잡의 대기 위탁도 걷는다. 소유자가 다시 켜면(규칙 1) 이어진다.
 */
export async function disablePinnedJobsOnUnshare(nodeId: string, owner: string | null): Promise<string[]> {
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_cron SET enabled=false, updated_at=now()
      WHERE action = ANY($1::text[]) AND btrim(params->>'node') = $2 AND enabled
        AND (
          (COALESCE(params->>'enabled_by','') <> $3 AND NOT (action = 'node_action' AND params->>'enabled_by' = $4))
          OR (action = 'agent_headless' AND COALESCE(btrim(params->>'requester'),'') <> $3)
        )
      RETURNING id`,
    [PIN_ACTIONS, nodeId, owner ?? "", ENABLED_BY_DEFAULT]);
  const ids = (r.rows as Array<{ id: string }>).map((x) => String(x.id));
  const canceled = await cancelQueuedOfJobs(ids, " · 노드 공유가 해제돼 주인이 켜지 않은 잡을 껐다(#6097)");
  if (ids.length) logger.info({ node: nodeId, disabled: ids, canceled }, "공유 해제 — 주인이 켜지 않은 노드 지정 잡을 껐다");
  return ids;
}

/**
 * 노드 삭제 정리 — 노드 작업(C) 잡은 지우고, LLM 잡(B)은 끈다(만든 사람이 다른 노드로 옮길 수 있게), 그 노드로 가던 대기 위탁은 취소.
 *  `deleteNode` 는 org_cron 을 안 건드린다 — 이게 없으면 지운 노드의 잡이 주기마다 «노드 없음» 으로 돌고, 같은 id 로 재등록하면
 *  옛 잡이 되살아난다.
 */
export async function cleanupJobsOfDeletedNode(nodeId: string): Promise<{ deleted: string[]; disabled: string[]; canceledTasks: number }> {
  const del = await dataStores.agents(itemsPool).query(
    `DELETE FROM org_cron WHERE action = 'node_action' AND btrim(params->>'node') = $1 RETURNING id`, [nodeId]);
  const dis = await dataStores.agents(itemsPool).query(
    `UPDATE org_cron SET enabled=false, updated_at=now()
      WHERE action = 'agent_headless' AND btrim(params->>'node') = $1 AND enabled RETURNING id`, [nodeId]);
  const t = await dataStores.agents(itemsPool).query(
    `UPDATE org_task SET status='canceled', finished_at=now(), updated_at=now(), error=COALESCE(error,'') || $2
      WHERE status='queued' AND node_pref = $1 RETURNING id`, [nodeId, " · 노드가 삭제돼 대기 위탁을 취소(#6097)"]);
  const out = {
    deleted: (del.rows as Array<{ id: string }>).map((x) => String(x.id)),
    disabled: (dis.rows as Array<{ id: string }>).map((x) => String(x.id)),
    canceledTasks: t.rowCount ?? 0,
  };
  if (out.deleted.length || out.disabled.length || out.canceledTasks) logger.info({ node: nodeId, ...out }, "노드 삭제 — 그 노드를 지정한 잡 정리");
  return out;
}
