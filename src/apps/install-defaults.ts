import { itemsPool } from "../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";

/** 앱 등록 전에 호출하더라도 새 웍스의 선택 앱은 끈 상태로 시작한다. */
export async function optionalAppsStartDisabled(): Promise<boolean> {
  try {
    const r = await itemsPool.query(`SELECT optional_apps_start_disabled FROM org_runtime_config
      WHERE id=1 AND tenant_id=${TENANT_DEFAULT_EXPR}`);
    // 관리형 신규 웍스는 공용 스키마 위에서 관리 서비스가 설정을 보내기 전에 부팅할 수 있다.
    // 열이 있는 DB에서 기존 웍스만 명시적인 false를 갖는다.
    return r.rows[0]?.optional_apps_start_disabled !== false;
  } catch (err) {
    // 먼저 교체된 서버가 이전 판의 표를 읽을 때에는 그 판의 초기값을 보존한다.
    const code = (err as { code?: string })?.code;
    if (code === "42703" || code === "42P01") return false;
    throw err;
  }
}
