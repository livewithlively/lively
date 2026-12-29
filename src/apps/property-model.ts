// 앱의 화면을 띄우지 않고 등록된 정보만 읽는다. 실행, 동의, 워크스페이스 허용을 따로 표시한다.
import owners from "./feature-owners.json" with { type: "json" };
import type { OrgApp, AppComponentRow, AppGrantRow } from "../org/store/apps.js";
import { isBuiltinSource } from "./store-ddl.js";
import { isOverrideSource } from "./app-versions.js";
import { agentRecommendations, resolveDeclarations } from "./app-contributions.js";
import { hasPendingDraft } from "./visibility.js";
import { appMcpToolsOf } from "./app-mcp-decl.js";
import { serverDeclOf } from "./app-server-config.js";
import { toolAllowed } from "./grant.js";
import { packageOf } from "./product-packages.js";
import type { Exclusion, SessionAsset } from "../agent-runtime/session-asset-plan.js";

const features = new Map<string, string>();
for (const spec of Object.values(owners)) {
  const name = spec.packageKey ?? ("dataOwner" in spec && spec.dataOwner);
  if (name) for (const key of spec.features) {
    if (features.has(key)) throw new Error("기능 담당이 둘입니다. " + key);
    features.set(key, name);
  }
}
export const featureOwner = (name: string) => features.get(name) ?? null;

type State = "active" | "disabled" | "failed" | "stopped" | "uninstalled" | null;
export type Property = {
  name: string; provided?: boolean; workspace?: boolean | null; allowed?: boolean | null;
  applied?: boolean | null; reason?: string; restart_required?: boolean; source?: string; version?: string;
};
export type Group = { kind: string; items: Property[] };
export interface AppInfo {
  kind: "installed" | "screen"; id: string; title: string; status: State;
}
export interface AppDetail extends AppInfo {
  provider: string | null; origin: "custom" | "builtin" | "modified"; version: string | null;
  has_server: boolean;
  running: boolean | null; error: string | null; session_id: string | null; settings?: string;
  groups: Group[];
  recommendations?: ReturnType<typeof agentRecommendations>;
}

export type RegisteredComponent = AppComponentRow & { fingerprint?: string };
type AppliedSession = {
  active: readonly SessionAsset[]; excluded: readonly Exclusion[];
  ended: boolean; restartRequired: boolean;
};
const excludedReason: Record<Exclusion["reason"], string> = {
  unapproved: "실행이 승인되지 않았습니다.",
  unsupported: "이 실행 환경에서 지원하지 않습니다.",
  not_selected: "이 세션에서 선택하지 않았습니다.",
  paired_hook: "함께 필요한 훅을 사용할 수 없습니다.",
  changed: "실행 중에 등록한 판이 바뀌었습니다.",
  disconnected: "앱 연결이나 사용 권한이 바뀌었습니다.",
};

function appliedComponent(app: OrgApp, row: RegisteredComponent, session: AppliedSession): Partial<Property> {
  if (session.ended) return { applied: false, reason: "세션이 끝났습니다." };
  const matches = (entry: SessionAsset) => entry.id === row.ref && entry.kind === row.kind
    && (entry.source === "app:" + app.id || (entry.source === "workspace" && !!row.fingerprint));
  const active = session.active.find(matches);
  if (active) {
    if (row.fingerprint && active.version !== row.fingerprint) {
      return { applied: false, restart_required: true, reason: "앱에 등록한 판이 실행 중인 판과 다릅니다." };
    }
    return { applied: true };
  }
  const excluded = session.excluded.find(matches);
  if (excluded) return { applied: false, reason: excludedReason[excluded.reason],
    restart_required: excluded.reason === "changed" || excluded.reason === "disconnected" };
  return { applied: null, restart_required: session.restartRequired, reason: "실행에서 적용 여부를 아직 확인하지 못했습니다." };
}

export interface PropertyInput {
  app: OrgApp; view: "installed" | "published"; components: RegisteredComponent[];
  session?: AppliedSession | null;
  grant: Pick<AppGrantRow, "scopes" | "tools"> | null; scopes: readonly string[];
  sessionId: string | null; attached: boolean | null;
  server: { stopped_at: string | null; last_error: string | null; cur_version_no: number | null; pub_version_no?: number | null } | null;
}

export function summary(app: OrgApp, stopped = false): AppInfo {
  const status = app.status === "failed" ? "failed" : !app.enabled || app.status === "disabled" ? "disabled"
    : stopped ? "stopped" : app.status === "active" ? "active" : null;
  return { kind: "installed", id: app.id, title: app.title, status };
}

type Obj = Record<string, unknown>;
const record = (v: unknown): Obj => (typeof v === "object" && v && !Array.isArray(v)) ? v as Obj : {};
const items = (v: unknown): Obj[] => Array.isArray(v) ? v.map(record) : [];
const names = (v: unknown): string[] => Array.isArray(v) ? v.filter((n): n is string => typeof n === "string" && n.length > 0) : [];
export function addProperty(groups: Group[], kind: string, item: Property) {
  let g = groups.find(x => x.kind === kind);
  if (!g) groups.push(g = { kind, items: [] });
  if (!g.items.some(x => x.name === item.name && x.source === item.source)) g.items.push(item);
}

export function describeApp({ app, view, components, grant, scopes, sessionId, attached, server, session }: PropertyInput): AppDetail {
  const base = summary(app, !!server?.stopped_at);
  const origin = isOverrideSource(app.source) ? "modified" : isBuiltinSource(app.source) ? "builtin" : "custom";
  const manifest = record(app.manifest);
  const ui = record(manifest.ui), tools = record(manifest.tools), permissions = record(manifest.permissions);
  const enabled = base.status === "active";
  const groups: Group[] = [];
  const add = (kind: string, name: unknown, opts: Partial<Property> = {}) => {
    if (typeof name === "string" && name.trim()) addProperty(groups, kind, {
      name, provided: true, source: app.id, version: app.version, workspace: enabled, ...opts,
    });
  };
  for (const screen of [...items(ui.pages), ...items(ui.widgets)]) add("screens", screen.title ?? screen.key);
  for (const row of items(record(manifest.data).tables)) add("data", row.name);
  for (const entry of [...items(tools.http_tools), ...items(tools.mcp_servers)]) add("tools", entry.name ?? entry.key);
  for (const entry of appMcpToolsOf(manifest)) add("mcp", entry.name);
  const declarations = resolveDeclarations(manifest);
  for (const e of declarations.events) add("events", e.title + " (" + e.key + ")");
  for (const e of declarations.requests) add("jobs", e.title + " (" + e.key + ")");
  for (const d of declarations.dependencies) add("dependencies", d.app, { workspace: null, version: d.min_version });
  for (const job of items(manifest.jobs)) add("triggers", job.key);
  for (const job of items(record(manifest.ai).jobs)) add("jobs", job.title ?? job.name);
  for (const scope of [...names(permissions.scopes), ...names(permissions.optional_scopes)]) {
    add("permissions", scope, { allowed: enabled && !!grant?.scopes.includes(scope) && scopes.includes(scope) });
  }
  for (const name of [...names(permissions.tools), ...names(permissions.ext_tools)]) {
    add("permissions", name, { allowed: enabled && !!grant && toolAllowed(grant.tools, name) });
  }
  // 동의·설치 직후라도 이미 실행 중인 하네스가 다시 읽었는지는 따로 확인한다.
  const state = !sessionId ? {} : !enabled || !attached ? { applied: false, reason: enabled ? "세션에 연결하지 않았습니다." : "앱을 사용할 수 없습니다." }
    : { applied: null, reason: "실행에서 적용 여부를 아직 확인하지 못했습니다." };
  if (record(manifest.agent).instructions) add("instructions", "세션 사용 안내", state);
  for (const s of items(manifest.sections)) add("instructions", s.key, state);
  if (view === "installed") {
    const kinds = new Map([["skill", "skills"], ["subagent", "subagents"], ["command", "commands"], ["hook", "hooks"]]);
    for (const row of components) {
      const group = kinds.get(row.kind);
      if (row.app_id !== app.id || !group) continue;
      if (row.kind === "hook") {
        // 일반 훅과 이름이 같아도 앱 전용으로 승인되고 현재 세션에서 작동하는 훅만 보인다.
        if (enabled && attached && sessionId && session && !session.ended && row.fingerprint
          && session.active.some(a => a.kind === "hook" && a.approved && a.source === "app:" + app.id
            && a.id === row.ref && a.version === row.fingerprint)) {
          add(group, row.orig_name, { allowed: true, applied: true });
        }
        continue;
      }
      add(group, row.orig_name, enabled && attached && sessionId && session ? appliedComponent(app, row, session) : state);
    }
  }
  if (attached && sessionId) add("sessions", sessionId);
  const packaged = packageOf({ kind: origin === "custom" ? "custom" : "builtin", id: app.id });
  const error = base.status === "failed" ? "앱을 설치하지 못했습니다."
    : view === "installed" && server?.last_error ? "최근 서버 작업이 실패했습니다." : null;
  const running = !enabled ? false : !server ? null :
    (view === "published" ? server.pub_version_no : server.cur_version_no) != null;
  return {
    ...base, groups, origin, version: app.version, session_id: sessionId, running, error,
    has_server: !!server || serverDeclOf(manifest) !== null,
    ...(enabled && app.visibility === "all" && (view === "published" || !hasPendingDraft(app))
      ? { recommendations: agentRecommendations(app) } : {}),
    provider: origin === "custom" ? "워크스페이스" : packaged?.label ?? "라이블리",
  };
}
