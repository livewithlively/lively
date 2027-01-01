import { dataStores } from "../db/data-stores.js";
import { itemsPool, withTx, type Db } from "../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";
import { HttpError } from "../http-error.js";
import { audit } from "../org/store/audit.js";
import { applyGuidePatch, defaultGuide, type Guide, type GuidePatch } from "./guidance.js";

/** 기존 웍스는 문구를 처음 저장할 때까지 원문을 유지한다. 새 웍스의 기본값은
 * 설정이 비어 있을 때만 사용한다. 실행이나 미리보기가 설정을 만들지 않는다. */
export async function readGuide(db: Db = itemsPool): Promise<Guide> {
  try {
    const row = (await db.query(`SELECT c.use_run_guide, s.revision, s.settings
      FROM (SELECT ${TENANT_DEFAULT_EXPR} AS tenant_id) t
      LEFT JOIN org_runtime_config c ON c.tenant_id=t.tenant_id AND c.id=1
      LEFT JOIN LATERAL (SELECT revision, settings FROM agent_run_settings
        WHERE tenant_id=t.tenant_id AND layer='workspace' AND subject='guide'
        ORDER BY revision DESC LIMIT 1) s ON true`)).rows[0];
    if (!row?.settings) return defaultGuide(row?.use_run_guide !== false);
    return { revision: String(row.revision), common: row.settings.common, purposes: row.settings.purposes };
  } catch (e) {
    // 새 표와 열이 배포되기 전에는 이전 안내를 그대로 허용한다.
    if (db === itemsPool && ["42P01", "42703"].includes(String((e as { code?: unknown })?.code))) return defaultGuide(false);
    throw e;
  }
}

export async function updateGuide(patch: GuidePatch, member: string): Promise<Guide> {
  return withTx(async db => {
    const current = await readGuide(db), next = applyGuidePatch(current, patch);
    if (current === next) return current;
    const result = await dataStores.agents(db).query(`INSERT INTO agent_run_settings(layer, subject, revision, settings, updated_by)
      VALUES('workspace','guide',$1,$2::jsonb,$3) ON CONFLICT DO NOTHING RETURNING revision`,
      [next.revision, JSON.stringify({ common: next.common, purposes: next.purposes }), member]);
    if (!result.rowCount) throw new HttpError(409, "저장된 안내문이 바뀌었습니다. 최신 판을 불러와 주세요.");
    // 열린 대화는 다음 입력에서 변경된 문구를 한 번만 받는다. 이전 판은 재현용으로 남긴다.
    await dataStores.agents(db).query(`UPDATE execution_session SET desired_revision=desired_revision+1 WHERE tenant_id=${TENANT_DEFAULT_EXPR}`);
    await audit("agent_run_settings", "guide", "update", { revision: current.revision },
      { revision: next.revision }, member, "run_settings_set", db);
    return next;
  });
}
