// 코어가 앱의 속성만 읽는다. 화면 열기, 실행 요청, 동의, 서버 시작을 하지 않는다.
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { capAllowed } from "./cap-permission.js";
import { recordCtxOf } from "./record-identity.js";
import { RecordError } from "../v6/record/service.js";
import { addAppSubscriptions } from "../apps/app-property-triggers.js";
import { optionalAppGate } from "../apps/optional-package-gate.js";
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
import { agentRecordEnabledSafe } from "../v6/record/enabled.js";
import { effectiveAppState } from "../apps/builtin-switches.js";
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
async function accessible(row: OrgApp, who: Viewer) {
  const view = appViewFor(row, who);
  if (view === "none") return null;
  const pick = await viewAppFor(row, who);
  if (view !== pick.view) return null; // 공개 판이 없을 때도 남의 초안을 읽지 않는다.
  return { app: await effectiveAppState(pick.app), view };
}
async function absentStatus(product: ProductPackage): Promise<AppInfo["status"]> {
  if (product.install === "optional") return "uninstalled";
  if (product.key === "agent-record" && !(await agentRecordEnabledSafe())) return "disabled";
  return null;
}

// 화면 상태는 같은 묶음의 어느 앱에서 속성을 열어도 그 화면을 맡은 설치에서 읽는다.
async function screenStates(product: ProductPackage, rows: OrgApp[], who: Viewer) {
  const cache = new Map<string, boolean | null>();
  const result = new Map<string, boolean | null>();
  let absent: Promise<AppInfo["status"]> | undefined;
  for (const route of product.routes) {
    const row = registeredProduct(product, route, rows);
    if (!row) {
      absent ??= absentStatus(product);
      result.set(route, (await absent) === null ? null : false);
      continue;
    }
    if (!cache.has(row.id)) {
      const visible = await accessible(row, who);
      const stopped = !!visible && !!serverDeclOf(visible.app.manifest) && !!(await getServerRow(row.id))?.stopped_at;
      const status = visible && summary(visible.app, stopped).status;
      cache.set(row.id, status === null ? null : status === "active");
    }
    result.set(route, cache.get(row.id) ?? null);
  }
  return result;
}
async function describeProduct(info: AppDetail, product: ProductPackage, caps: ReadonlyMap<string, Capability>, user: LivelyUser, candidates?: OrgApp[]) {
  const rows = candidates ?? await getAppsByIds([product.key, ...product.aliases]);
  const screens = await screenStates(product, rows, viewerOfUser(user));
  const overrides = await listBuiltinOverrides(), gated = await gatedOffToolNames();
  const ceiling = user.toolCeiling ? new Set(user.toolCeiling) : null;
  const opts = { source: product.label, provided: true };
  for (const [route, workspace] of screens) addProperty(info.groups, "screens", { ...opts, name: "#/" + route, workspace });
  // 자료·증류 화면을 꺼도 직접 조회는 살아 있다. 등록한 도구별 관문과 MCP 스위치를 따로 확인한다.
  const readable = [...caps.values()].filter(cap => featureOwner(cap.name) === product.key &&
    capAllowed(user, cap) && (!ceiling || ceiling.has(cap.name)));
  const available = new Set(await optionalAppGate.visibleTools(readable));
  for (const cap of readable) {
    const enabled = available.has(cap) && !gated.has(cap.name);
    // 속성 조회에서 임의의 앱 핸들러를 실행하지 않는다. 확인하지 않은 전용 검사 결과는 비운다.
    const rest = enabled && cap.gate ? null : enabled;
    const allowed = cap.expose.mcp ? enabled && overrides.get(cap.name) !== false : rest;
    const state = { ...opts, allowed, workspace: allowed };
    addProperty(info.groups, "tools", { ...state, name: cap.title ?? cap.name });
    if (cap.expose.mcp) addProperty(info.groups, "mcp", { ...state, name: cap.name });
    for (const mount of cap.expose.rest || []) for (const path of mount.paths) {
      addProperty(info.groups, "api", { ...opts, name: mount.method + " " + path, workspace: rest });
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
async function related(info: AppDetail, app: OrgApp, user: LivelyUser, caps: ReadonlyMap<string, Capability>, ctx?: CapabilityCtx) {
  const who = viewerOfUser(user);
  const { dependencies: deps, events, requests } = resolveDeclarations(app.manifest);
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
    const work = ["agent_duties", "agent_triggers"];
    if (info.status === "active" && app.visibility === "all" && (events.length || requests.length) &&
        !user.appServer && work.every(name => caps.has(name) && capAllowed(user, caps.get(name)!))) {
      const overrides = withToolsOff(await listBuiltinOverrides(), await gatedOffToolNames());
      if (work.every(name => overrides?.get(name) !== false)) {
        const reader = await recordCtxOf(user, ctx).catch(err => {
          if (err instanceof RecordError) return null; // 신원을 확인하지 못하면 이 부분만 숨긴다.
          throw err;
        });
        if (reader) await addAppSubscriptions(info.groups, app, reader, teams);
      }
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
    const status = record ? summary(record).status : await absentStatus(pkg);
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
      const candidates = product ? await getAppsByIds([product.key, ...product.aliases]) : undefined;
      const row = product && candidates ? registeredProduct(product, id, candidates) : await getApp(id);
      const active = row && (kind === "installed" || isBuiltinSource(row.source)) ? await accessible(row, who) : null;
      const checked_at = new Date().toISOString();
      if (!active) {
        if (!product) throw missing();
        const status = await absentStatus(product);
        const info: AppDetail = { kind, id, title: product.label, status, provider: "라이블리", origin: "builtin", version: null,
          session_id: session_id ?? null, has_server: false, running: null, error: null, groups: [] };
        await describeProduct(info, product, caps, user, candidates);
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
      if (product && !user.appId) await describeProduct(info, product, caps, user, candidates);
      if (!user.appId && user.toolCeiling == null) {
        if (view === "installed" && (isAppOwner(app, who) || isAdminViewer(who))) {
          for (const head of (await listAppVersions(app.id)).slice(0, 20)) {
            addProperty(info.groups, "history", { name: "제" + head.version_no + "판 · " + head.saved_at, version: head.version });
          }
        }
        if (!session_id) for (const sid of (await sessionsWithApp(app.id, who.userId)).slice(0, 30)) {
          if (await requireSessionParticipant(sid, who.userId).then(() => true, () => false)) addProperty(info.groups, "sessions", { name: sid });
        }
        await related(info, app, user, caps, ctx);
      }
      return { ...info, checked_at };
    },
  };
}
