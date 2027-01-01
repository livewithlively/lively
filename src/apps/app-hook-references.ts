import { itemsPool } from "../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";
import { resolveDeclarations } from "./app-contributions.js";
import { hasPendingDraft } from "./visibility.js";

export interface ApprovedAppHook {
  appId: string;
  id: string;
  version: string;
  title: string;
}

/**
 * 앱의 선언은 관리자가 같은 설치본에 허용한 한 판만 가리킨다.
 * 실행 본문은 조회하지 않는다. 구성원별 허용·연결·적용 검사는 호출하는 세션에서 한다.
 */
export async function approvedAppHooks(appIds: readonly string[]): Promise<ApprovedAppHook[]> {
  if (!appIds.length) return [];
  const { rows } = await itemsPool.query<{
    app_id: string; visibility: "all" | "me"; draft_by: string | null; published_version_no: number | null;
    provides: unknown; id: string; version: number; content_hash: string;
  }>(
    `SELECT a.id AS app_id, a.visibility, a.draft_by, a.published_version_no,
            a.manifest->'provides' AS provides, h.id, h.version, h.content_hash
       FROM org_hook h
       JOIN org_app a ON a.tenant_id=h.tenant_id AND a.id=h.app_id AND a.installed_at=h.app_installed_at
      WHERE h.tenant_id=${TENANT_DEFAULT_EXPR} AND a.id=ANY($1::text[])
        AND a.enabled AND a.status='active' AND h.app_enabled AND NOT h.enabled
        AND h.agent_key IS NULL AND h.content_hash IS NOT NULL`, [[...appIds]]);
  const approved: ApprovedAppHook[] = [];
  for (const row of rows) {
    if (hasPendingDraft(row)) continue;
    const ref = resolveDeclarations({ provides: row.provides }).hooks.find(h => h.key === row.id
      && h.version === row.version && h.content_hash === row.content_hash);
    if (ref) approved.push({ appId: row.app_id, id: ref.key, title: ref.title, version: ref.version + ":" + ref.content_hash });
  }
  return approved;
}
