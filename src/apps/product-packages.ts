import { isBuiltinSource } from "./store-ddl.js";

// 제품의 담당 영역과 설치한 앱의 식별자는 다르다. 이 표로 권한을 부여하거나
// 웍스의 꺼짐·수정판을 덮어쓰지 않는다. 출처는 서버에 저장된 값으로만 구분한다.
export interface ProductPackage {
  readonly key: string;
  readonly label: string;
  readonly install: "required" | "default" | "optional";
  readonly aliases: readonly string[];
  readonly routes: readonly string[];
}

export const PRODUCT_PACKAGES: readonly ProductPackage[] = [
  { key: "works", label: "웍스 관리", install: "required", aliases: ["learn"], routes: ["home", "dashboard", "system", "learn"] },
  { key: "company-brain", label: "컴퍼니 브레인", install: "required", aliases: ["sources", "taxonomy", "distill"], routes: ["knowledge", "context", "sources", "taxonomy"] },
  { key: "agent-record", label: "에이전트", install: "required", aliases: ["ai-session", "archive", "automation"], routes: ["agents", "s", "archive", "automation", "terminal", "sessions"] },
  { key: "projects", label: "프로젝트", install: "required", aliases: ["agile"], routes: ["projects2", "agile"] },
  { key: "connect", label: "가져오기", install: "default", aliases: [], routes: ["connect"] },
  { key: "builder", label: "앱빌더", install: "optional", aliases: [], routes: ["builder"] },
  { key: "browser", label: "웹 브라우저", install: "optional", aliases: [], routes: ["browser"] },
  { key: "passwords", label: "암호 관리", install: "optional", aliases: [], routes: ["passwords"] },
  { key: "previews", label: "개발 도구", install: "optional", aliases: [], routes: ["previews"] },
];

export function packageOf(app: { kind: "screen" | "builtin" | "custom"; id: string }): ProductPackage | undefined {
  if (app.kind === "screen") return PRODUCT_PACKAGES.find(p => p.routes.includes(app.id));
  if (app.kind === "builtin") return PRODUCT_PACKAGES.find(p => p.key === app.id || p.aliases.includes(app.id));
  return undefined;
}

export function newWorkspacePackages(): readonly ProductPackage[] {
  return PRODUCT_PACKAGES.filter(p => p.install !== "optional");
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
