import { withTx } from "../db/client.js";
import type { WriteCtx } from "../org/store/audit.js";
import { getApp, setAppStatus, upsertApp, type OrgApp } from "../org/store/apps.js";
import { isOverrideSource } from "./app-versions.js";
import { preserveStoppedApp } from "./builtin-switches.js";
import type { LoadedApp } from "./loader.js";
import { packageOf } from "./product-keys.js";
import { isBuiltinSource } from "./store-ddl.js";

export interface ScreenModule {
  app: LoadedApp;
  initialEnabled?: boolean;
}

// 내부 화면에만 남은 식별자는 동의·알림·예전 주소의 키다. 등록/배포는 제품 단위로만 한다.
// 서버·실행 자산을 별도 설치해야 하는 선언은 이 경로에서 조용히 버리지 않는다.
export function moduleOwner(app: LoadedApp): string | undefined {
  const { id, system } = app.manifest;
  const product = system && packageOf({ kind: "builtin", id });
  return product && product.key !== id ? product.key : undefined;
}

export function checkScreenModule(owner: string, app: LoadedApp) {
  if (moduleOwner(app) !== owner || app.items.length || app.uiAssets.length || app.runtimeAsset ||
      app.manifest.dependencies?.length || app.manifest.min_core) {
    throw new Error(`기본 앱 ${owner}의 내부 화면 ${app.manifest.id}에 별도 설치가 필요한 선언이 있습니다.`);
  }
}

type Product = { id: string; version: string };

export function needsModuleSync(product: Product, app: LoadedApp, row: OrgApp | null) {
  if (!row) return true;
  if (!isBuiltinSource(row.source) || isOverrideSource(row.source) || preserveStoppedApp(row)) return false;
  const source = row.source as { product?: string; product_version?: string };
  return row.status !== "active" || row.content_hash !== app.contentHash ||
    source.product !== product.id || source.product_version !== product.version;
}

/**
 * 제품 설치 잠금 안에서 호출한다. org_app_grant의 외래키와 사용자별 판·동의·중지 이력을
 * 그대로 유지한다. 화면마다 설치 작업 또는 별도 버전을 생성하지 않는다.
 * 한 화면이 실패해도 어느 화면도 변경되지 않으며 제품이 활성화되지 않는다.
 */
export async function syncModules(product: Product, modules: readonly ScreenModule[], ctx: WriteCtx, activate = false) {
  const { id, version } = product;
  await withTx(async client => {
    for (const { app, initialEnabled } of modules) {
      const screen = app.manifest;
      checkScreenModule(id, app);
      const before = await getApp(screen.id, client);
      if (!needsModuleSync(product, app, before)) continue;
      await upsertApp({
        id: screen.id, title: screen.title, version: screen.version, manifest: screen,
        source: { kind: "builtin", product: id, product_version: version },
        content_hash: app.contentHash, status: "active", enabled: before ? undefined : initialEnabled,
      }, ctx, client);
    }
    if (activate) await setAppStatus(id, "active", ctx, client);
  });
}
