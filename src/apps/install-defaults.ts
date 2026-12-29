import { itemsPool } from "../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";

/** 앱 등록 전에 호출하더라도 새 웍스의 선택 앱은 끈 상태로 시작한다. */
export async function optionalAppsStartDisabled(): Promise<boolean> {
  try {
    const r = await itemsPool.query(`SELECT optional_apps_start_disabled FROM org_runtime_config
      WHERE id=1 AND tenant_id=${TENANT_DEFAULT_EXPR}`);
    return r.rows[0]?.optional_apps_start_disabled === true;
  } catch (err) {
    // 먼저 교체된 서버가 이전 판의 표를 읽을 때에는 그 판의 초기값을 보존한다.
    const code = (err as { code?: string })?.code;
    if (code === "42703" || code === "42P01") return false;
    throw err;
  }
}
