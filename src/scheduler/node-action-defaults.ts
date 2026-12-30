// 노드 작업 기본 켬(#6097 · 상민님 D1 2026-12-11 «자동정리는 개인노드도 켜라») — 노드가 **정리 작업을 할 줄 안다고 처음 알린 때**
//  그 노드에 저장소 자동 정리 잡(30분 주기)을 한 번 깐다. 개인·공유 노드 모두.
//
//  지우는 것은 다시 만들 수 있는 파생물뿐이다(gitignored ∩ node_modules · dist · build …) — 워크트리 · .env · 데이터는 지우지 않는다
//   (kit/cli/node-action-core.mjs · workspace-reclaim-core.mjs). 그래서 사람에게 묻지 않고 켠다.
//
//  «한 번» 의 규칙
//   · org_node.action_defaults_at 을 원자적으로 집은 쪽만 깐다(UPDATE … WHERE action_defaults_at IS NULL). 청/녹 두 게이트웨이가
//     같은 hello 를 받아도 한 벌만 생긴다.
//   · 이미 깔았으면(시각이 있으면) 다시 깔지 않는다 — 사람이 끄거나 지운 잡을 hello 마다 되살리지 않는다.
//   · 잡 id 가 이미 있으면(예전에 깐 것) 손대지 않는다(insertCronJobIfAbsent).
//  실행 신원 = 그 노드의 주인(enabled_by = "default"). 공유를 끄면 이 잡은 끄지 않는다(node-pin-store.disablePinnedJobsOnUnshare).
import { dataStores } from "../db/data-stores.js";
import crypto from "node:crypto";
import { itemsPool } from "../db/client.js";
import { insertCronJobIfAbsent } from "../org/cron-store.js";
import { getNode } from "../node/store.js";
import { nodeSupportsAction } from "../node/protocol.js";
import { ENABLED_BY_DEFAULT } from "./node-pin.js";

export const NODE_ACTION_ID_PREFIX = "nodeact-";
export const EVICT_INTERVAL_SEC = 30 * 60;

/**
 * (순수) 노드의 저장소 정리 잡 id — 노드당 하나. 크론 도구의 id 규칙(소문자 · [a-z0-9_-] · 64자)을 지켜야 자동화 목록에서 켜고 끌 수 있다.
 *  노드 id 를 그대로 못 쓰면(대문자 · 점 · 길이) 앞부분 + 해시 8자로 — 잘라서 두 노드가 같은 id 를 갖지 않게.
 */
export function evictJobId(nodeId: string): string {
  const raw = String(nodeId);
  const clean = raw.toLowerCase().replace(/[^a-z0-9_-]/g, "-");
  const part = clean === raw && clean.length <= 42
    ? clean
    : `${clean.slice(0, 33)}-${crypto.createHash("sha1").update(raw).digest("hex").slice(0, 8)}`;
  return `${NODE_ACTION_ID_PREFIX}${part}-storage-evict`;
}

export type DefaultsOutcome = "installed" | "already" | "unsupported" | "no_node" | "no_owner";

/** 이 노드에 기본 켬을 깐다(필요하면). 던지지 않는 쪽은 부르는 곳(registry 훅)이 감싼다. */
export async function ensureNodeActionDefaults(nodeId: string, caps: readonly string[]): Promise<DefaultsOutcome> {
  if (!nodeSupportsAction(caps, "storage.evict")) return "unsupported";
  const node = await getNode(nodeId);
  if (!node) return "no_node";
  if (!node.owner_member) return "no_owner";
  const claimed = await dataStores.runtime(itemsPool).query(
    `UPDATE org_node SET action_defaults_at=now(), updated_at=now() WHERE id=$1 AND action_defaults_at IS NULL RETURNING id`, [nodeId]);
  if (!claimed.rowCount) return "already";
  try {
    await insertCronJobIfAbsent({
      id: evictJobId(nodeId),
      label: `저장소 자동 정리 — ${node.name || nodeId}`,
      action: "node_action",
      params: JSON.stringify({ node: nodeId, action_key: "storage.evict", requester: node.owner_member, enabled_by: ENABLED_BY_DEFAULT }),
      interval_sec: EVICT_INTERVAL_SEC,
      cron_expr: null,
      enabled: true,
      note: "노드가 정리 작업을 처음 알린 때 자동으로 켰다(#6097 D1). 다시 만들 수 있는 파생물(node_modules · 빌드 결과물)만 지운다.",
      run_once: false,
      actor: node.owner_member,
    });
  } catch (e) {
    //  잡을 못 만들었으면 표시를 되돌린다 — 다음 hello 가 다시 시도한다(표시만 남으면 영영 안 깔린다).
    await dataStores.runtime(itemsPool).query(`UPDATE org_node SET action_defaults_at=NULL WHERE id=$1`, [nodeId]).catch(() => { /* 다음 hello 에서 «already» 로 남는다 */ });
    throw e;
  }
  return "installed";
}
