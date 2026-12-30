// 데이터베이스 수집기 찾기와, 표 정책 · 가림을 좁혔을 때 이미 모은 자료를 바로 비우는 일(#6921).
//  소스 하나에 수집기 하나다(instance_key = 소스 이름).
import { DATABASE_SYSTEM } from "../../connectors/database.js";
import { startConnectorRun } from "../../connectors/run-tracker.js";
import { ingestItems } from "../../items/store.js";
import { logger } from "../../log.js";
import { retiredSourceItems } from "../../v6/mirror/retire-sources.js";
import { listCollectors, upsertCollector, type CollectorView } from "../store/collectors.js";
import { applyDbSourceAudience, dbSourceReaders } from "./db-audience.js";

export async function findDbCollector(source: string): Promise<CollectorView | undefined> {
  return (await listCollectors()).find((c) => c.preset_key === DATABASE_SYSTEM && c.instance_key === source);
}

/**
 * 표를 막거나 칸을 가린 뒤 부른다 — 그 표를 담은 자료를 바로 비우고, 수집이 켜져 있으면 새 규칙으로 다시 모은다.
 *  table 이 null 이면 어느 표가 막혔는지 모르는 변경(기본값을 «차단» 으로)이라 전부 비운다. 저장한 조회와 전체 요약은 어떤 표를 담았는지와 상관없이 비운다.
 */
export async function purgeDbSourceItems(source: string, table: string | null, actor: string): Promise<number> {
  const want = table?.toLowerCase();
  const items = await retiredSourceItems(DATABASE_SYSTEM, source, {
    drop: ({ fields }) => {
      const kind = fields?.db_item;
      const tables = Array.isArray(fields?.tables) ? fields.tables.map((t) => String(t).toLowerCase()) : [];
      return want === undefined || (kind !== "table" && kind !== "rows") || tables.includes(want);
    },
  });
  if (!items.length) return 0;
  let failed = 0;
  await ingestItems(items, { onError: () => { failed++; } });
  const c = await findDbCollector(source);
  if (c?.enabled) await startConnectorRun(DATABASE_SYSTEM, { trigger: "manual", startedBy: actor, collectorId: c.id });
  if (failed) throw new Error(`정책은 저장했지만 이미 모은 자료 ${failed}건을 비우지 못했습니다. 같은 정책을 다시 저장해 주세요`);
  return items.length;
}

/** 조회 대상을 바꾼 뒤 부른다. source 가 «모든 소스»('*')면 수집기가 있는 소스 전부. */
export async function realignDbSources(source: string): Promise<void> {
  const names = source === "*" ? (await listCollectors()).filter((c) => c.preset_key === DATABASE_SYSTEM).map((c) => c.instance_key) : [source];
  for (const n of names) await applyDbSourceAudience(n, (await dbSourceReaders(n)).readers);
}

/** 소스를 지울 때 수집을 끈다. 모은 자료는 남는다. */
export async function stopDbCollector(source: string, actor: string): Promise<void> {
  const c = await findDbCollector(source);
  if (c?.enabled) { await upsertCollector({ id: c.id, enabled: false }, actor, "db-source-remove"); logger.info({ source }, "DB 소스를 지워 자동 수집을 껐다"); }
}
