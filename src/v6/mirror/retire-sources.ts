// 원본에서 사라진 자료 비우기(#6921) — 전부 읽는 수집기가 «이번에 본 것» 을 주면, 전에 모았는데 이번에 없는 자료를 빈 내용으로 바꿀 항목을 만든다.
//  행을 지우지 않고 같은 적재 길(RawItem → mirrorSourceV6)로 바꾸는 까닭: 제목과 본문이 바뀐 것으로 잡혀 증류가 그 자료에서 나온 지식도
//   다시 판정하고, 다시 나타나면 같은 행이 이어진다. 이미 비운 자료는 건너뛰어 매번 다시 바뀌지 않는다.
//  ⚠ 목록을 끝까지 읽었을 때만 부른다. 읽다 실패한 실행이 부르면 멀쩡한 자료를 비운다.
import { itemsPool } from "../../db/client.js";
import type { RawItem } from "../../items/store.js";

export const RETIRED_FIELD = "retired";
const TITLE = "더는 모으지 않는 자료";
const BODY = "원본에서 지워졌거나 수집 대상에서 빠져 내용을 비웠습니다. 이 자료를 근거로 적은 지식은 지금과 다를 수 있습니다.";

export interface RetireRow { external_id: string; fields: Record<string, unknown> | null }

export async function retiredSourceItems(
  system: string, instance: string, which: { keep: readonly string[] } | { drop: (row: RetireRow) => boolean },
): Promise<RawItem[]> {
  if (!instance) throw new Error("비울 자료의 범위가 없습니다");
  const r = await itemsPool.query<RetireRow>(
    `SELECT external_id, fields FROM source WHERE external_system=$1 AND external_instance=$2 AND external_id IS NOT NULL
        AND (fields->>'${RETIRED_FIELD}') IS DISTINCT FROM 'true' ORDER BY id`, [system, instance]);
  const keep = "keep" in which ? new Set(which.keep) : null;
  return r.rows.filter((row) => (keep ? !keep.has(row.external_id) : (which as { drop: (row: RetireRow) => boolean }).drop(row))).map((row) => ({
    type: "note", provenance: { category: "db", system, instance, external_id: row.external_id }, title: TITLE, body: BODY, fields: { [RETIRED_FIELD]: true },
  }));
}
