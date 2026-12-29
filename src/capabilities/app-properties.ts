// 코어가 앱의 속성만 읽는다. 화면 열기, 실행 요청, 동의, 서버 시작을 하지 않는다.
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { capAllowed } from "./cap-permission.js";
import { HttpError } from "../http-error.js";
import { getApp, getAppsByIds, getActiveGrant, listApps, listAppVersions, type OrgApp } from "../org/store/apps.js";
import { visibleInstalledComponents } from "../apps/app-registration-assets.js";
import { listBuiltinOverrides } from "../org/store/tools.js";
import { gatedOffToolNames, withToolsOff } from "../mcp/mcp-surface.js";
import { registeredTables } from "../db/app-data.js";
import { itemsPool } from "../db/client.js";
import { viewAppFor } from "../apps/app-view.js";
import { appViewFor, isAppOwner, isAdminViewer, listsAppFor, viewerOfUser, type Viewer } from "../apps/visibility.js";
import { serverDeclOf } from "../apps/app-server-config.js";
import { getServerRow } from "../apps/app-server-store.js";
import { isBuiltinSource } from "../apps/store-ddl.js";
import { listAttachedApps, requireSessionParticipant, sessionsWithApp } from "../apps/session-apps.js";
import { PRODUCT_PACKAGES, packageOf, registeredProduct, type ProductPackage } from "../apps/product-packages.js";
import { describeApp, featureOwner, addProperty, summary, type AppDetail, type AppInfo } from "../apps/property-model.js";
import { resolveDeclarations, meetsVersion } from "../apps/app-contributions.js";
import { agentRecordEnabledSafe, agileEnabledSafe } from "../v6/record/enabled.js";
import { vaultEnabledSafe } from "../vault/enabled.js";
import { effectiveRequesters, personMayRequest } from "../v6/record/agent-spec.js";
import { teamsOfMember } from "../v6/record/agent-run.js";

const shape = {
  kind: z.enum(["screen", "installed"]).optional(),
  id: z.string().trim().min(1).max(96).optional(),
  session_id: z.string().trim().min(1).max(200).optional(),
};
function parse(raw: unknown) {
  const result = z.object(shape).strict().safeParse(raw);
  if (!result.success || !!result.data.id !== !!result.data.kind || (!result.data.id && result.data.session_id)) {
    throw new HttpError(400, "목록은 입력 없이, 상세는 앱 종류와 이름을 함께 지정해 주세요.");
  }
  return result.data;
}
const missing = () => new HttpError(404, "앱을 찾지 못했습니다.");
const switches = new Map<string, () => Promise<boolean>>([
  ["agent-record", agentRecordEnabledSafe], ["agile", agileEnabledSafe], ["passwords", vaultEnabledSafe],
]);
async function accessible(row: OrgApp, who: Viewer) {
  const view = appViewFor(row, who);
  if (view === "none") return null;
  const pick = await viewAppFor(row, who);
  if (view !== pick.view) return null; // 공개 판이 없을 때도 남의 초안을 읽지 않는다.
  const check = isBuiltinSource(pick.app.source) && pick.app.enabled ? switches.get(pick.app.id) : undefined;
  const app = check && !await check() ? { ...pick.app, enabled: false } : pick.app;
  return { app, view };
}
async function describeProduct(info: AppDetail, product: ProductPackage, caps: ReadonlyMap<string, Capability>, user: LivelyUser) {
  const overrides = withToolsOff(await listBuiltinOverrides(), await gatedOffToolNames());
  const ceiling = user.toolCeiling ? new Set(user.toolCeiling) : null;
  const on = info.status === "active";
  const opts = { source: product.label, provided: true, workspace: on };
  for (const route of product.routes) addProperty(info.groups, "screens", { ...opts, name: "#/" + route });
  for (const cap of caps.values()) {
    if (featureOwner(cap.name) !== product.key || !capAllowed(user, cap) || (ceiling && !ceiling.has(cap.name))) continue;
    const allowed = on && overrides?.get(cap.name) !== false;
    const state = { ...opts, allowed, workspace: allowed };
    addProperty(info.groups, "tools", { ...state, name: cap.title ?? cap.name });
    if (cap.expose.mcp) addProperty(info.groups, "mcp", { ...state, name: cap.name });
    for (const mount of cap.expose.rest || []) for (const path of mount.paths) {
      addProperty(info.groups, "api", { ...opts, name: mount.method + " " + path });
    }
  }
  if (isAdminViewer(user)) {
    for (const def of registeredTables()) {
      if (def.owner === product.key) addProperty(info.groups, "data", { ...opts, name: def.table });
    }
  }
  if (product.key === "agent-record") info.settings = "#/agents";
  if (product.key === "works") info.settings = "#/system";
  if (product.key === "connect") info.settings = "#/connect";
}
async function related(info: AppDetail, app: OrgApp, user: LivelyUser, caps: ReadonlyMap<string, Capability>) {
  const who = viewerOfUser(user);
  const deps = resolveDeclarations(app.manifest).dependencies;
  for (const item of info.groups.find(g => g.kind === "dependencies")?.items ?? []) {
    const dep = deps.find(d => d.app === item.name);
    const row = await getApp(item.name);
    const shown = row ? await accessible(row, who) : null;
    item.workspace = !!shown && shown.app.enabled && shown.app.status === "active" && meetsVersion(shown.app.version, dep?.min_version);
  }
  const canListAgents = caps.get("session_agents");
  if (canListAgents && capAllowed(user, canListAgents) && await agentRecordEnabledSafe()) {
    const [agents, teams] = await Promise.all([
      itemsPool.query("SELECT key, name, requesters, app_id, sponsor_member FROM agent WHERE stage IN ('learning','probation','working') ORDER BY name, key"),
      teamsOfMember(who.userId),
    ]);
    for (const a of agents.rows) {
      const reqs = effectiveRequesters(a.requesters, a.app_id, "agent-record");
      if (!reqs.some(r => r.kind === "app" && r.id === app.id) || !personMayRequest(reqs, who.userId, teams, a.sponsor_member)) continue;
      addProperty(info.groups, "agents", { name: a.name, reason: "이 앱의 업무 요청을 받을 수 있습니다." });
    }
  }
  const count = ["agents","triggers","sessions"].reduce((n,k) => n + (info.groups.find(g => g.kind === k)?.items.length ?? 0), 0);
  if (count) addProperty(info.groups, "impact", { name: "사용을 중지하면 보이는 연결 " + count + "건에서 앱을 쓸 수 없습니다." });
}

async function indexFor(user: LivelyUser) {
  const who = viewerOfUser(user);
  const list: AppInfo[] = [];
  const installed: OrgApp[] = [];
  for (const row of await listApps()) {
    if (!listsAppFor(row, who) || (user.appId && user.appId !== row.id)) continue;
    const visible = await accessible(row, who);
    if (!visible) continue;
    if (isBuiltinSource(row.source)) installed.push(visible.app);
    const stopped = !!serverDeclOf(visible.app.manifest) && !!(await getServerRow(row.id))?.stopped_at;
    list.push(summary(visible.app, stopped));
  }
  if (!user.appId) for (const pkg of PRODUCT_PACKAGES) {
    const record = registeredProduct(pkg, pkg.key, installed);
    if (record?.id === pkg.key) continue;
    const status = record ? summary(record).status : pkg.install === "optional" ? "uninstalled"
      : pkg.key === "agent-record" && !(await agentRecordEnabledSafe()) ? "disabled" : "active";
    list.push({ kind: "screen", id: pkg.key, title: pkg.label, status });
  }
  return { apps: list };
}

export function appPropertiesCapability(registry: () => ReadonlyMap<string, Capability>): Capability {
  return {
    name: "app_properties", title: "앱 속성",
    description: "볼 수 있는 앱 목록이나 특정 앱의 기능과 권한을 조회합니다. 앱을 시작하지 않습니다. kind와 id, 필요한 경우 참여한 session_id를 지정합니다.",
    input: shape, strictInput: true, scope: null,
    expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/app-properties"], parse: req => parse(req.query) }] },
    handler: async (input: unknown, user: LivelyUser, ctx?: CapabilityCtx) => {
      const { id, kind, session_id } = parse(input);
      if (!user.userId || ctx?.incognito) throw new HttpError(403, "로그인한 구성원만 앱 속성을 볼 수 있습니다.");
      if (!id || !kind) return indexFor(user);
      const who = viewerOfUser(user), caps = registry();
      if (user.appId && (user.appId !== id || kind !== "installed")) throw missing();
      if (session_id) {
        if (user.appId || user.toolCeiling != null || (ctx?.session && ctx.session !== session_id)
          || (user.sessionCredential && user.sessionCredential.sessionId !== session_id)) throw new HttpError(403, "해당 세션을 확인할 수 없습니다.");
        await requireSessionParticipant(session_id, who.userId);
      }
      let product = kind === "screen" ? packageOf({ kind, id }) ?? PRODUCT_PACKAGES.find(p => p.key === id) : undefined;
      if (kind === "screen" && !product && id !== "trash") throw missing();
      const row = product ? registeredProduct(product, id, await getAppsByIds([product.key, ...product.aliases])) : await getApp(id);
      const active = row && (kind === "installed" || isBuiltinSource(row.source)) ? await accessible(row, who) : null;
      const checked_at = new Date().toISOString();
      if (!active) {
        if (!product) throw missing();
        const status = product.install === "optional" ? "uninstalled" : product.key === "agent-record" && !(await agentRecordEnabledSafe()) ? "disabled" : "active";
        const info: AppDetail = { kind, id, title: product.label, status, provider: "라이블리", origin: "builtin", version: null,
          session_id: session_id ?? null, running: null, error: null, groups: [] };
        await describeProduct(info, product, caps, user);
        return { ...info, checked_at };
      }
      const { app, view } = active;
      const session = session_id
        ? await (await import("../agent-runtime/session-assets.js")).sessionAssetsFor(user, session_id) : null;
      const [grant, components, linked, server] = await Promise.all([
        getActiveGrant(app.id, who.userId), view === "installed" ? visibleInstalledComponents(app.id, who.userId, session) : [],
        session_id && !session ? listAttachedApps(session_id).then(rows => rows.some(a => a.app_id === app.id)) : null,
        serverDeclOf(app.manifest) ? getServerRow(app.id) : null,
      ]);
      // 실행 기록이 있으면 그 대화에 실제로 선택한 앱만 적용된다. 사람이 따로 연 화면과 구분한다.
      const attached = session ? session.apps.some(a => a.id === app.id && a.state === "connected") : linked;
      const info = describeApp({ app, view, components, grant, scopes: user.scopes, sessionId: session_id ?? null, attached, server, session });
      info.kind = kind;
      info.id = id;
      if (product) info.title = product.label;
      if (isBuiltinSource(app.source)) product ??= packageOf({ kind: "builtin", id: app.id });
      if (product && !user.appId) await describeProduct(info, product, caps, user);
      if (!user.appId && user.toolCeiling == null) {
        if (view === "installed" && (isAppOwner(app, who) || isAdminViewer(who))) {
          for (const head of (await listAppVersions(app.id)).slice(0, 20)) {
            addProperty(info.groups, "history", { name: "제" + head.version_no + "판 · " + head.saved_at, version: head.version });
          }
        }
        if (!session_id) for (const sid of (await sessionsWithApp(app.id, who.userId)).slice(0, 30)) {
          if (await requireSessionParticipant(sid, who.userId).then(() => true, () => false)) addProperty(info.groups, "sessions", { name: sid });
        }
        await related(info, app, user, caps);
      }
      return { ...info, checked_at };
    },
  };
}
