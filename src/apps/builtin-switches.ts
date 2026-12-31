import type { OrgApp } from "../org/store/apps.js";
import { AGENT_RECORD_APP_ID, AGILE_APP_ID, agentRecordEnabled, agentRecordEnabledSafe, agileEnabled, agileEnabledSafe } from "../v6/record/enabled.js";
import { VAULT_APP_ID, vaultEnabled, vaultEnabledSafe, vaultAvailable } from "../vault/enabled.js";
import { isBuiltinSource } from "./store-ddl.js";
import { previewHere } from "../preview/preview-scope.js";
import { optionalAppsStartDisabled } from "./install-defaults.js";
import { productStates } from "./product-packages.js";

// 최초 설치 때에는 설치 행이 아직 없으므로 웍스 설정만 확인한다.
// 웍스에서 끄면 기존 설치는 그대로 두고 정비·조회·의존성 검사에서 사용하지 않는다.
const switches = new Map<string, () => Promise<boolean>>([
  [AGILE_APP_ID, agileEnabled], [VAULT_APP_ID, vaultEnabled],
]);

/** 이 웍스에 설치하고 갱신할 기본 앱인가. 세션 화면이 든 에이전트 앱은 담당을 꺼 둔 웍스에도 설치한다. */
export async function builtinAppOn(id: string): Promise<boolean> {
  if (id === "previews") return previewHere();
  return switches.get(id)?.() ?? true;
}

/** 등록된 기본 앱의 속성과 의존 관계 양쪽에 같은 설정을 적용한다. 에이전트 앱을 필요로 하는 앱은 담당 기능을 쓰므로 그 스위치까지 본다. */
export async function effectiveAppState(app: OrgApp): Promise<OrgApp> {
  if (!app.enabled || !isBuiltinSource(app.source)) return app;
  const enabled = app.id === VAULT_APP_ID ? vaultAvailable() : app.id === AGENT_RECORD_APP_ID ? agentRecordEnabled() : builtinAppOn(app.id);
  return await enabled.catch(() => false) ? app : { ...app, enabled: false };
}

/** 제품과 그 안의 기능이 지금 열려 있는지. 내 정보(/me)와 같은 판정이고, 읽지 못한 스위치는 꺼짐으로 본다. */
export async function currentProductStates(rows: Parameters<typeof productStates>[0]) {
  const [vault, agentRecord, agile, optionalOff] = await Promise.all([
    vaultEnabledSafe(), agentRecordEnabledSafe(), agileEnabledSafe(), optionalAppsStartDisabled().catch(() => true)]);
  return productStates(rows, { vault, agentRecord, agile, optionalOff });
}

/** 설치가 실패하거나 중단됐으면 꺼짐을 유지한 채 다시 시도한다. 의도적으로 중지한 판은 보존한다. */
export function preserveStoppedApp(app: Pick<OrgApp, "status" | "enabled">): boolean {
  return app.status === "disabled" || (app.enabled === false && app.status !== "failed" && app.status !== "installing");
}
