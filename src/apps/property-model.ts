// 앱의 화면을 띄우지 않고 등록된 정보만 읽는다. 실행, 동의, 워크스페이스 허용을 따로 표시한다.
export { productToolOwner as featureOwner } from "./provider.js";
import type { OrgApp, AppComponentRow, AppGrantRow } from "../org/store/apps.js";
import { isBuiltinSource } from "./store-ddl.js";
import { isOverrideSource } from "./app-versions.js";
import { agentRecommendations, resolveDeclarations } from "./app-contributions.js";
import { hasPendingDraft } from "./visibility.js";
import { appMcpToolsOf } from "./app-mcp-decl.js";
import { serverDeclOf } from "./app-server-config.js";
import { toolAllowed } from "./grant.js";
import { isRequiredProduct, packageOf } from "./product-packages.js";
import type { Exclusion, SessionAsset } from "../agent-runtime/session-asset-plan.js";
import type { ProductModule } from "./product-modules.js";

type State = "active" | "disabled" | "failed" | "stopped" | "uninstalled" | null;
export type Property = {
  name: string; provided?: boolean; workspace?: boolean | null; allowed?: boolean | null;
  selected?: boolean | null; assigned?: boolean | null; settings?: string;
  applied?: boolean | null; reason?: string; restart_required?: boolean; source?: string; version?: string;
  /** 이 항목이 생기거나 바뀐 시각. 화면이 사람이 읽는 말로 바꾼다. */
  at?: string;
};
export type Group = { kind: string; items: Property[]; page?:number; total?:number; more?:boolean };
export interface AppInfo {
  kind: "installed" | "screen"; id: string; title: string; status: State;
}
export interface AppDetail extends AppInfo {
  provider: string | null; origin: "custom" | "builtin" | "modified"; version: string | null;
  has_server: boolean;
  running: boolean | null; error: string | null; session_id: string | null; settings?: string;
  can_toggle?: boolean; enabled?: boolean;
  /** 이 사람이 지금 지울 수 있는 앱인가. 나만 보는 앱과 공개한 앱은 지우는 창구가 다르다. */
  can_remove?: boolean; visibility?: OrgApp["visibility"];
  /** 설정 화면이 따로 없는 앱의 첫 화면. */
  home?: string;
  /** 기본 앱 안에서 따로 켜고 끄는 기능. can은 이 사람이 지금 할 수 있는 동작이다. */
  modules?: ProductModule[];
  groups: Group[];
  recommendations?: ReturnType<typeof agentRecommendations>;
}

export type RegisteredComponent = AppComponentRow & { fingerprint?: string; permitted?:boolean };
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
  instruction?: Pick<Property, "applied"|"reason">;
  grant: Pick<AppGrantRow, "scopes" | "tools"> | null; scopes: readonly string[];
  sessionId: string | null; attached: boolean | null;
  server: { stopped_at: string | null; last_error: string | null; cur_version_no: number | null; pub_version_no?: number | null } | null;
}

export function summary(app: OrgApp, stopped = false): AppInfo {
  // 필수 앱에 남은 꺼짐 값은 앱 전체가 아니라 그 안의 기능에 적용한다(product-packages.productStates).
  const off = !app.enabled && !isRequiredProduct(app);
  const status = app.status === "failed" ? "failed" : off || app.status === "disabled" ? "disabled"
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
  if (!g.items.some(x => x.name === item.name && x.source === item.source && x.settings === item.settings && x.at === item.at)) g.items.push(item);
}

export function describeApp({ app, view, components, grant, scopes, sessionId, attached, server, session, instruction }: PropertyInput): AppDetail {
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
  // 지침은 특정 판을 이 대화에 보냈다고 실행 훅이 알려 준 경우에만 적용으로 보인다.
  const state = !sessionId ? {selected:null} : !enabled || !attached ?
    {selected:false,applied:false,reason:enabled ? "세션에 연결하지 않았습니다." : "앱을 사용할 수 없습니다."}
    : {selected:true,applied:null,reason:"실행에서 적용 여부를 아직 확인하지 못했습니다."};
  if (record(manifest.agent).instructions) add("instructions", "세션 사용 안내", {...state,...(enabled && attached ? instruction : {})});
  for (const s of items(manifest.sections)) add("instructions", s.key, state);
  // 공개 판이 선언한 제목과 판만 보인다. 관리자 훅 이름·내부 해시·원문은 전달하지 않는다.
  for (const h of declarations.hooks) {
    const fp=h.version+":"+h.content_hash;
    const approved=view==="installed" && components.find(c=>c.kind==="hook" && c.app_id===app.id && c.ref===h.key && c.fingerprint===fp);
    const allowed=enabled && !!approved && approved.permitted!==false;
    const has=(a:SessionAsset)=>a.kind==="hook" && a.source==="app:"+app.id && a.id===h.key;
    const loaded=session?.active.find(has);
    const excluded=session?.excluded.find(has);
    const applied=allowed && !!attached && !!sessionId && !!session && !session.ended && !!loaded?.approved && loaded.version===fp;
    const changed=!!loaded && loaded.version!==fp;
    const reason=!enabled?"앱을 사용할 수 없습니다.":!approved?"이 판의 훅이 승인되지 않았습니다.":
      !allowed?"이 구성원에게 허용되지 않았습니다.":!sessionId?undefined:session?.ended?"대화가 끝났습니다.":
      !attached?"이 대화에 연결하지 않았습니다.":changed?excludedReason.changed:applied?undefined:
      excluded?excludedReason[excluded.reason]:session?"이 대화에서 선택하지 않았습니다.":state.reason;
    add("hooks",h.title,{allowed,version:String(h.version),reason,workspace:!!approved&&enabled,
      selected:sessionId?!!attached && (!!loaded || !!excluded && excluded.reason!=="not_selected"):null,
      applied:sessionId ? (session || !allowed || !attached ? applied : null) : null, restart_required:changed});
  }
  if (view === "installed") {
    const kinds = new Map([["skill", "skills"], ["subagent", "subagents"], ["command", "commands"]]);
    for (const row of components) {
      if (row.app_id !== app.id) continue;
      const group=kinds.get(row.kind);
      if (!group) continue;
      const actual = enabled && attached && sessionId && session ? appliedComponent(app,row,session) : state;
      add(group,row.orig_name,{allowed:enabled && row.permitted!==false,
        selected:sessionId?!!attached && actual.reason!==excludedReason.not_selected:null,...actual});
    }
  }
  // 큰 앱으로 합친 옛 앱은 소속 앱을 알려 준다. 기본 앱 자신은 라이블리가 제공한다.
  const parent = origin === "custom" ? undefined : packageOf({ kind: "builtin", id: app.id });
  const error = base.status === "failed" ? "앱을 설치하지 못했습니다."
    : view === "installed" && server?.last_error ? "최근 서버 작업이 실패했습니다." : null;
  const running = !enabled ? false : !server ? null :
    (view === "published" ? server.pub_version_no : server.cur_version_no) != null;
  return {
    ...base, groups, origin, version: app.version, session_id: sessionId, running, error,
    has_server: !!server || serverDeclOf(manifest) !== null,
    ...(enabled && app.visibility === "all" && (view === "published" || !hasPendingDraft(app))
      ? { recommendations: agentRecommendations(app) } : {}),
    provider: origin === "custom" ? "워크스페이스" : parent && parent.key !== app.id ? parent.label : "라이블리",
  };
}
