import { isBuiltinSource } from "./store-ddl.js";
import { isOverrideSource } from "./app-versions.js";

import { packageOf, PRODUCT_PACKAGES, standsAlone, type ProductPackage } from "./product-keys.js";
export { packageOf, PRODUCT_PACKAGES, type ProductPackage } from "./product-keys.js";

export function newWorkspacePackages(): readonly ProductPackage[] {
  return PRODUCT_PACKAGES.filter(p => p.install !== "optional");
}

type Registration = { id: string; source: unknown; enabled: boolean; status: string };

// 하위 기능의 기존 동의·인스턴스·판을 가리키는 키는 보존한다. 사람이 고친 판은 목록에서도 사라지지 않는다.
export function isBuiltinModule(app: Pick<Registration, "id" | "source">): boolean {
  if (!isBuiltinSource(app.source) || isOverrideSource(app.source)) return false;
  const { id } = app;
  return id === "trash" || id === "previews" || PRODUCT_PACKAGES.some(p => p.aliases.includes(id));
}

export function isRequiredProduct(app:Pick<Registration,"id"|"source">):boolean {
  return isBuiltinSource(app.source) && PRODUCT_PACKAGES.some(p=>p.key===app.id && p.install==="required");
}

/** 필수 앱은 끄지 않는다. 앱을 묶기 전에 꺼 둔 값이나 설치 중·실패한 상태로 세션·지식·프로젝트의 화면과 도구를 닫지 않는다.
 * 그 안의 기능은 사람이 끄거나 중지한 값만 따른다. 설치 중·실패는 켜기로 풀 수 없다. */
export function productStopped(app: Registration): boolean {
  if (isRequiredProduct(app)) return false;
  const inRequired = isBuiltinSource(app.source) && packageOf({ kind: "builtin", id: app.id })?.install === "required";
  return !app.enabled || app.status === "disabled" || (app.status !== "active" && !inRequired);
}

export function optionalAtInstall(id: string): boolean {
  // 브라우저 설치가 로그인 정보 접근을 켜지 않는다.
  return id === "passwords" || id === "previews" || packageOf({ kind: "builtin", id })?.install === "optional";
}

export function productStates(rows: readonly Registration[],
  flags: { vault: boolean; agentRecord: boolean; agile: boolean; optionalOff: boolean }) {
  const byId = new Map(rows.filter(a => isBuiltinSource(a.source)).map(a => [a.id, a]));
  const on = (id: string) => {
    const app = byId.get(id);
    if (app && productStopped(app)) return false;
    if (!app && optionalAtInstall(id) && flags.optionalOff) return false;
    if (id === "passwords") return flags.vault;
    if (id === "agile") return flags.agile;
    return true;
  };
  return PRODUCT_PACKAGES.map(product => {
    const enabled = on(product.key);
    const modules = Object.fromEntries(product.aliases.map(id => [id, (enabled || standsAlone(id)) && on(id)]));
    // 에이전트를 끈 값은 담당 화면에만 적용한다. 같은 앱의 세션·지난 세션·자동화는 계속 연다. 예전에 앱 등록부에서 끈 값도 같다.
    const row = byId.get(product.key);
    if (product.key === "agent-record") modules.agents = flags.agentRecord && row?.enabled !== false;
    // 설치가 끝나지 않은 앱은 켜기로 열 수 없다. 정비가 다시 설치한다.
    const waiting = !enabled && (!row || row.enabled && (row.status === "installing" || row.status === "failed"));
    return { id: product.key, enabled, modules, install: product.install, ...(waiting ? { waiting } : {}) };
  });
}

/** 화면 열기에는 그 화면의 옛 식별자를 우선한다. 현재 패키지 키가 없는
 * 구 설치본에서는 별칭 순서로만 찾고, 같은 이름의 웍스 앱은 후보에서 뺀다. */
export function registeredProduct<T extends { id: string; source: unknown }>(
  product: ProductPackage, screen: string, candidates: readonly T[],
): T | null {
  // 묶음 안에서 화면에 대응하는 설치가 없으면 다른 화면의 상태를 대신 보여 주지 않는다.
  const ids = product.aliases.includes(screen) ? [screen, product.key]
    : product.key === "company-brain" && screen === "context" ? ["distill", product.key]
    : product.key === "company-brain" && screen === "knowledge" ? [product.key, "sources"]
    : [product.key, ...product.aliases];
  const rows = new Map(candidates.filter(r => isBuiltinSource(r.source)).map(r => [r.id, r]));
  for (const id of ids) {
    const row = rows.get(id);
    if (row) return row;
  }
  return null;
}

/** 배포 묶음에 중복된 키나 순환이 있으면 해당 앱과 그 앱을 요구하는 묶음만 보류한다.
 * 이 묶음 밖의 의존 앱은 설치 시점에 등록부에서 권한·버전과 함께 검사한다. */
export function planBuiltinPackages<T extends { manifest: { id: string; dependencies?: readonly { app: string }[] } }>(
  packages: readonly T[],
) {
  const byId = new Map<string, T>(), blocked = new Set<string>();
  for (const pkg of packages) {
    const { id } = pkg.manifest;
    if (byId.has(id)) blocked.add(id);
    else byId.set(id, pkg);
  }
  const ordered: T[] = [], visiting = new Set<string>(), added = new Set<string>();
  function visit(id: string): boolean {
    if (blocked.has(id) || visiting.has(id)) return false;
    const pkg = byId.get(id);
    if (!pkg || added.has(id)) return true;
    visiting.add(id);
    const ok = (pkg.manifest.dependencies ?? []).every(d => visit(d.app));
    visiting.delete(id);
    if (!ok) blocked.add(id);
    else { ordered.push(pkg); added.add(id); }
    return ok;
  }
  for (const id of byId.keys()) visit(id);
  return { ordered, blocked };
}
