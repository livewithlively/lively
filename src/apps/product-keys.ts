// 하나의 설치가 여러 화면과 하위 기능을 소유한다. 옛 주소나 같은 이름으로 설치한 고객 앱에는 권한을 주지 않는다.
export interface ProductPackage {
  readonly key: string;
  readonly label: string;
  readonly install: "required" | "default" | "optional";
  readonly aliases: readonly string[];
  readonly routes: readonly string[];
}

export const PRODUCT_PACKAGES: readonly ProductPackage[] = [
  { key: "company-brain", label: "컴퍼니 브레인", install: "required", aliases: ["sources", "taxonomy", "distill"], routes: ["company-brain", "knowledge", "context", "sources", "taxonomy"] },
  { key: "agent-record", label: "에이전트", install: "required", aliases: ["ai-session", "archive", "automation"], routes: ["home", "agents", "s", "archive", "automation", "terminal", "sessions"] },
  { key: "projects", label: "프로젝트", install: "required", aliases: ["agile"], routes: ["projects", "projects2", "agile"] },
  { key: "connect", label: "가져오기", install: "default", aliases: [], routes: ["connect"] },
  { key: "dashboard", label: "대시보드", install: "default", aliases: [], routes: ["dashboard"] },
  { key: "learn", label: "사용 가이드", install: "default", aliases: [], routes: ["learn"] },
  { key: "browser", label: "웹 브라우저", install: "default", aliases: ["passwords"], routes: ["browser", "passwords"] },
  { key: "builder", label: "앱빌더", install: "optional", aliases: [], routes: ["builder"] },
];

/** 입력 규격에 쓰는 기본 앱 이름. */
export const PRODUCT_KEYS = PRODUCT_PACKAGES.map(p => p.key) as [string, ...string[]];

export function packageOf(app: { kind: "screen" | "builtin" | "custom"; id: string }): ProductPackage | undefined {
  if (app.kind === "screen") return PRODUCT_PACKAGES.find(p => p.routes.includes(app.id));
  if (app.kind === "builtin") return PRODUCT_PACKAGES.find(p => p.key === app.id || p.aliases.includes(app.id));
  return undefined;
}
