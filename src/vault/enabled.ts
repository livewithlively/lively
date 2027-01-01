// 암호 관리의 관리자 설정(#5918, #6283)과 선택 앱의 활성 상태가 모두 켜진 웍스에서 사용한다.
//  워크스페이스 관리자는 「암호 관리」 앱 · 주소(/api/ui/vault/*) · AI 도구(vault_list · browser_fill_secret · vault_save_ask)를 한 번에 끌 수 있다.
//  꺼진 워크스페이스는 이 기능이 들어오기 전과 같다 — 표는 부팅 때 만들어지지만 비어 있고, 도구는 세션의 도구 목록에 실리지 않고, 주소는 404 이고,
//   앱은 앱 찾기 · [나] 창에 없고 빌트인 앱 행도 새로 깔리지 않는다.
//  끄는 것은 되돌리기다 — 저장한 칸 · 기기 · 기록은 그대로 남고 길만 닫힌다. 다시 켜면 이어서 쓴다.
//  관리자 설정은 org_runtime_config.vault에 남긴다(워크스페이스마다 한 행). 그 표의 긴 읽기 · 쓰기 문장(org/store/runtime-config)에 끼우지 않고 여기서 따로 읽고 쓴다 —
//   새 판이 떴는데 칸이 아직 없는 DB 에서 다른 설정의 읽기가 «없는 칸» 으로 깨지지 않게(그때 이 스위치는 꺼짐으로 읽힌다).
import { dataStores } from "../db/data-stores.js";
import { itemsPool } from "../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";
import { audit } from "../org/store/audit.js";

/** 「암호 관리」 앱의 빌트인 패키지 id(apps/builtin/passwords) — 스위치가 켜진 워크스페이스에만 깔린다(apps/seed). */
export const VAULT_APP_ID = "passwords";

/** Postgres: 없는 칸(42703) · 없는 표(42P01) — 이 기능이 올라오기 전의 DB. */
const NOT_INSTALLED: ReadonlySet<string> = new Set(["42703", "42P01"]);

/**
 * 이 워크스페이스에서 암호 관리가 켜져 있나.
 *  설정 행이 없으면 기본값(켜짐)을 쓴다. 칸 · 표가 아직 없는 DB는 꺼짐이다. 그 밖의 읽기 실패는 던진다.
 *  보여 주기만 하는 자리(내 정보 · 도구 목록)는 vaultEnabledSafe 를 쓴다.
 */
export async function vaultEnabled(): Promise<boolean> {
  try {
    const r = await itemsPool.query(`SELECT vault FROM org_runtime_config WHERE id = 1 AND tenant_id = ${TENANT_DEFAULT_EXPR}`);
    return r.rows.length === 0 || r.rows[0].vault === true;
  } catch (e) {
    if (NOT_INSTALLED.has(String((e as { code?: string })?.code))) return false;
    throw e;
  }
}

/** 기존의 관리자 스위치와 등록부가 모두 허용할 때에만 사용자 암호를 다룬다. */
export async function vaultAvailable(): Promise<boolean> {
  if (!await vaultEnabled()) return false;
  const { appIsOn } = await import("../apps/builtin-servers.js");
  return appIsOn(VAULT_APP_ID);
}

/** 보여 주기만 하는 자리용 — 읽지 못하면 꺼짐으로 접는다(안 보일 뿐이다). */
export const vaultEnabledSafe = (): Promise<boolean> => vaultAvailable().catch(() => false);

/**
 * 스위치를 켜거나 끈다. 설정 행이 아직 없는 워크스페이스면 행을 만든다(다른 칸은 표의 기본값). 값이 바뀌었을 때만 감사 기록에 남긴다.
 *  누가 바꿀 수 있는가(관리자 · 앱의 자격은 안 됨)는 부르는 쪽(암호 관리 앱의 org_vault_set)이 본다.
 */
export async function setVaultEnabled(enabled: boolean, actor?: string, source?: string, meta?: { tokenHashPrefix?: string | null; ip?: string | null }): Promise<{ enabled: boolean; changed: boolean }> {
  const { withAppInstallLock, getApp, setAppEnabled } = await import("../org/store/apps.js");
  const { isBuiltinSource } = await import("../apps/store-ddl.js");
  return withAppInstallLock(VAULT_APP_ID, async () => {
    const before = await vaultEnabled();
    const app = await getApp(VAULT_APP_ID);
    const updateApp = !!app && isBuiltinSource(app.source) && app.enabled !== enabled;
    // 명시적인 관리 작업에서만 기본 앱 기록도 바꾼다. 동명 웍스 앱은 그대로 둔다.
    await dataStores.agents(itemsPool).query(
      `INSERT INTO org_runtime_config(id, vault) VALUES(1, $1)
       ON CONFLICT (tenant_id, id) DO UPDATE SET vault = EXCLUDED.vault`, [enabled]);
    if (before !== enabled) await audit("org_runtime_config", "1", "update", { vault: before }, { vault: enabled }, actor, source, meta);
    if (updateApp) await setAppEnabled(VAULT_APP_ID, enabled, { actor, source, ...meta });
    return { enabled, changed: updateApp || before !== enabled };
  });
}
