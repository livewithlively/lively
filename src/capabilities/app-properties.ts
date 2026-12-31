// 코어가 앱의 속성만 읽는다. 화면 열기, 실행 요청, 동의, 서버 시작을 하지 않는다.
import { z } from "zod";
import type { Capability, CapabilityCtx } from "./types.js";
import type { LivelyUser } from "../context.js";
import { capAllowed } from "./cap-permission.js";
import { recordCtxOf } from "./record-identity.js";
import { RecordError } from "../v6/record/service.js";
import { addAppSubscriptions } from "../apps/app-property-triggers.js";
import { appPermissionHistory, connectedSessions, sliceGroups } from "../apps/app-access-history.js";
import { addImpact, appImpact, isBasicApp } from "../apps/app-impact.js";
import { productSession,describeProductAssets } from "../apps/product-properties.js";
import { instructionStatus } from "../apps/app-instructions.js";
import { productChoices } from "../apps/product-choices.js";
import { toolAllowed } from "../apps/grant.js";
import type { sessionAssetsFor } from "../agent-runtime/session-assets.js";
import { optionalAppGate } from "../apps/optional-package-gate.js";
import { HttpError } from "../http-error.js";
import { getApp, getAppsByIds, getActiveGrant, listApps, listAppVersions, type OrgApp } from "../org/store/apps.js";
import { visibleInstalledComponents } from "../apps/app-registration-assets.js";
import { listBuiltinOverrides } from "../org/store/tools.js";
import { gatedOffToolNames, withToolsOff } from "../mcp/mcp-surface.js";
import { registeredTables } from "../db/app-data.js";
import { itemsPool } from "../db/client.js";
import { viewAppFor } from "../apps/app-view.js";
import { appViewFor, enabledDenial, hasPendingDraft, isAppOwner, isAdminViewer, listsAppFor, viewerOfUser, type Viewer } from "../apps/visibility.js";
import { serverDeclOf } from "../apps/app-server-config.js";
import { getServerRow } from "../apps/app-server-store.js";
import { isBuiltinSource } from "../apps/store-ddl.js";
import { listAttachedApps, openerApp, requireSessionParticipant } from "../apps/session-apps.js";
import { decideAppTool } from "../apps/principal.js";
import { isBuiltinModule, isRequiredProduct, PRODUCT_PACKAGES, packageOf, registeredProduct, type ProductPackage } from "../apps/product-packages.js";
import { describeApp, featureOwner, addProperty, summary, type AppDetail, type AppInfo } from "../apps/property-model.js";
import { agentRecommendations, dependingApps, resolveDeclarations, meetsVersion } from "../apps/app-contributions.js";
import { agentRecordEnabledSafe } from "../v6/record/enabled.js";
import { currentProductStates, effectiveAppState } from "../apps/builtin-switches.js";
import { productModules } from "../apps/product-modules.js";
import { effectiveRequesters, personMayRequest } from "../v6/record/agent-spec.js";
import { teamsOfMember } from "../v6/record/agent-run.js";
import { publishedSource } from "../v6/record/self-trigger.js";

const shape = {
  kind: z.enum(["screen", "installed"]).optional(),
  id: z.string().trim().min(1).max(96).optional(),
  page: z.number().int().min(1).max(1000000).optional(),
  session_id: z.string().trim().min(1).max(200).optional(),
};
function parse(raw: unknown) {
  const result = z.object(shape).strict().safeParse(raw);
  if (!result.success || !!result.data.id !== !!result.data.kind || (!result.data.id && (result.data.session_id || result.data.page != null))) {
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
const absentStatus = (product: ProductPackage): AppInfo["status"] => product.install === "optional" ? "uninstalled" : null;

// 화면 상태는 같은 묶음의 어느 앱에서 속성을 열어도 그 화면을 맡은 설치에서 읽는다.
async function screenStates(product: ProductPackage, rows: OrgApp[], who: Viewer, modules: Readonly<Record<string, boolean>>) {
  const cache = new Map<string, boolean | null>();
  const result = new Map<string, boolean | null>();
  for (const route of product.routes) {
    // 담당·계획·암호 관리 화면은 설치가 아니라 그 기능의 켬·끔을 따른다. 세션 목록과 이력은 세션 기능의 화면이다.
    if (modules[route] === false) { result.set(route, false); continue; }
    const row = registeredProduct(product, route === "terminal" || route === "sessions" ? "ai-session" : route, rows);
    if (!row) { result.set(route, absentStatus(product) === null ? null : false); continue; }
    if (!cache.has(row.id)) {
      const visible = await accessible(row, who);
      const stopped = !!visible && !!serverDeclOf(visible.app.manifest) && !!(await getServerRow(row.id))?.stopped_at;
      const status = visible && (isRequiredProduct(row) ? "active" : summary(visible.app, stopped).status);
      cache.set(row.id, status === null ? null : status === "active");
    }
    result.set(route, cache.get(row.id) ?? null);
  }
  return result;
}
async function describeProduct(info: AppDetail, product: ProductPackage, caps: ReadonlyMap<string, Capability>, user: LivelyUser, candidates?: OrgApp[],
  session?:Awaited<ReturnType<typeof sessionAssetsFor>>,opener?:{id:string}|null) {
  const rows = candidates ?? await getAppsByIds([product.key, ...product.aliases]);
  const state = (await currentProductStates(rows)).find(p => p.id === product.key)!;
  const screens = await screenStates(product, rows, viewerOfUser(user), state.modules);
  // 켬·끔은 사람이 화면에서 바꾼다. 실행 중인 에이전트와 앱에는 바꿀 수 있는 동작을 알리지 않는다.
  const person = isAdminViewer(viewerOfUser(user)) && !user.appId && !user.run && !user.sessionCredential && user.toolCeiling == null;
  info.modules = productModules(product.key, state, name => person && !!caps.get(name) && capAllowed(user, caps.get(name)!),
    await agentRecordEnabledSafe());
  // 설정 화면이 따로 있으면 그 화면을, 없으면 앱의 첫 화면을 알린다. 담당을 꺼 두면 공통 설정도 열리지 않는다.
  if (product.key === "agent-record" && state.modules.agents !== false) info.settings = "#/agents?tab=defaults";
  else if (product.key === "company-brain") info.settings = "#/context/deliver";
  else info.home = product.key === "connect" ? "#/connect" : product.key === "agent-record" ? "#/app/terminal" : "#/app/"+product.key;
  const [overrides,gated,current]=await Promise.all([listBuiltinOverrides(),gatedOffToolNames(),productSession(info,user,session)]);
  const ceiling=user.toolCeiling ? new Set(user.toolCeiling):null;
  const opts={source:product.label,provided:true,settings:info.settings,version:info.version??undefined};
  for(const [route,workspace] of screens) addProperty(info.groups,"screens",{...opts,name:"#/"+route,workspace});
  const readable=[...caps.values()].filter(cap=>featureOwner(cap.name)===product.key &&
    (!ceiling || ceiling.has(cap.name)) && (capAllowed(user,cap) || (cap.expose.mcp && cap.scope!=="admin" && !user.appId)));
  const available=new Set(await optionalAppGate.visibleTools(readable));
  const assigned=current?.row.agentKey ? await productChoices(current.row.agentKey):null;
  // 앱이 연 대화의 AI는 그 앱이 허용받은 도구만 쓴다.
  const ceilingTools=opener ? (await getActiveGrant(opener.id,user.userId ?? ""))?.tools ?? null:null;
  const outside=(name:string)=>!!opener && !decideAppTool(opener.id,ceilingTools,name);
  for(const cap of readable) {
    const workspace=available.has(cap) && !gated.has(cap.name);
    const permits=capAllowed(user,cap);
    const picked=current?.tools.check(cap.name);
    const disabled=!workspace || (cap.expose.mcp && overrides.get(cap.name)===false);
    const allowed=permits && !disabled;
    const selected=current?.off.has(product.key) ? false : current?.row.selection.tools ? toolAllowed(current.row.selection.tools,cap.name)
      : current?.row.selection.apps?.includes(product.key) || null;
    const connection=assigned ? assigned.tool(cap.name):null;
    const applied=!info.session_id ? null : session?.ended || !allowed || connection===false || outside(cap.name) ? false :
      !picked || cap.gate && picked.allowed ? null : picked.allowed;
    const reason=!workspace ? "웍스에서 앱을 사용할 수 없습니다." :
      disabled ? "웍스에서 이 도구를 껐습니다." : !permits ? "이 구성원에게 허용되지 않았습니다." :
      session?.ended ? "대화가 끝났습니다." : connection===false ? "담당 에이전트 설정에서 제외했습니다." :
      outside(cap.name) ? "이 앱의 도구만 쓰는 대화입니다." :
      picked?.reason ?? (info.session_id && applied===null ? "호출하는 시점에 추가 조건을 확인합니다." : undefined);
    const state={...opts,workspace,allowed,selected,assigned:connection,applied,reason};
    addProperty(info.groups,"tools",{...state,name:cap.title??cap.name});
    if(cap.expose.mcp) addProperty(info.groups,"mcp",{...state,name:cap.name});
    for(const mount of cap.expose.rest||[]) for(const path of mount.paths) {
      addProperty(info.groups,"api",{...opts,name:mount.method+" "+path,workspace,allowed:permits&&workspace,
        applied:cap.gate?null:applied,assigned:connection,selected,reason});
    }
  }
  await describeProductAssets(info,product,user,current,session);
  if (isAdminViewer(user)) {
    for(const def of registeredTables()) {
      if(def.owner===product.key) addProperty(info.groups,"data",{...opts,name:def.table});
    }
  }
}
async function describeDeclaredTools(info:AppDetail,app:OrgApp,user:LivelyUser,session:Awaited<ReturnType<typeof sessionAssetsFor>>|null) {
  const declared=info.groups.find(g=>g.kind==="mcp")?.items;
  if(!declared?.length || user.appId || user.appServer) return;
  const {sessionToolCatalog}=await import("./operation-catalog.js");
  const [available,bound]=await Promise.all([sessionToolCatalog(user,false),productSession(info,user,session)]);
  const allowedTools=new Set(available.filter(t=>t.app===app.id).map(t=>t.name));
  for(const item of declared) {
    const decision=bound?.tools.check(item.name,app.id);
    const choice=bound?.row.selection;
    item.allowed=info.status==="active" && allowedTools.has(item.name);
    item.selected=choice?.tools ? toolAllowed(choice.tools,item.name) : choice?.apps?.includes(app.id) ?? null;
    item.applied=!info.session_id ? null : session?.ended || !item.allowed ? false : decision?.allowed ?? null;
    if(info.status!=="active") item.reason="앱을 사용할 수 없습니다.";
    else if(session?.ended) item.reason="대화가 끝났습니다.";
    else if(!item.allowed) item.reason="현재 계정과 앱의 허용 범위에서 사용할 수 없습니다.";
    else if(decision?.reason) item.reason=decision.reason;
    else if(decision?.source==="member") item.reason="구성원이 동의한 앱입니다.";
    else if(!decision && info.session_id) item.reason="이 대화에 적용된 도구를 확인하지 못했습니다.";
  }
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
  const basic = isBasicApp(app);
  const canListAgents = caps.get("session_agents");
  if (canListAgents && capAllowed(user, canListAgents) && await agentRecordEnabledSafe()) {
    const [agents, teams] = await Promise.all([
      itemsPool.query(`SELECT a.key, a.name, a.requesters, a.sponsor_member, g.agent_assignment AS choice FROM agent a
        LEFT JOIN org_agent_app_grant g ON g.tenant_id=a.tenant_id AND g.member_id=a.member_id AND g.app_id=$1 AND g.revoked_at IS NULL
        WHERE a.stage IN ('learning','probation','working') ORDER BY a.name, a.key`, [app.id]),
      teamsOfMember(who.userId),
    ]);
    for (const a of agents.rows) {
      const reqs = effectiveRequesters(a.requesters);
      if (!personMayRequest(reqs, who.userId, teams, a.sponsor_member)) continue;
      const mode = a.choice?.mode, asks = reqs.some(r => r.kind === "app" && r.id === app.id);
      // 기본 앱은 담당 설정에서 빼지 않으면 배정하지 않아도 쓴다.
      const uses = basic ? mode === "off" ? null : mode === "limit" ? "고른 기능만 사용합니다." : "기본으로 사용합니다."
        : a.choice ? "이 앱을 배정받았습니다." : null;
      if (!uses && !asks) continue;
      addProperty(info.groups, "agents", { name: a.name, settings: "#/agents/" + encodeURIComponent(a.key),
        reason: [uses, asks ? "이 앱의 업무 요청을 받을 수 있습니다." : null].filter(Boolean).join(" ") });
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
  let unseen=0;
  if(info.status==="active" && (isAppOwner(app,who) || isAdminViewer(who)) && !user.run && !user.sessionCredential) {
    const visible:OrgApp[]=[app], every:OrgApp[]=[app];
    for(const row of await listApps()) {
      if(row.id===app.id) continue;
      every.push(row);
      if(!listsAppFor(row,who)) continue;
      const shown=await accessible(row,who);
      if(shown) visible.push(shown.app);
    }
    unseen=Math.max(0,dependingApps(app.id,every).length-dependingApps(app.id,visible).length);
    for (const other of dependingApps(app.id,visible)) addProperty(info.groups,"dependents",{
      name:other.title,source:other.id,version:other.version,reason:"이 앱을 사용하려면 "+app.title+" 앱이 필요합니다.",
    });
  }
  // 끄거나 지울 수 있는 사람에게는 멈추는 것을 종류별로 알린다. 볼 수 없는 항목은 건수만 센다.
  if (info.enabled && (info.can_toggle || info.can_remove)) {
    const teams = await teamsOfMember(who.userId);
    const stopped = await appImpact(app, { member: who.userId, admin: isAdminViewer(who), teams, agents: await agentRecordEnabledSafe() });
    const depending = (info.groups.find(g => g.kind === "dependents")?.items ?? []).map(item => item.name);
    if (depending.length || unseen) stopped.unshift({ label: "이 앱이 필요한 다른 앱", names: depending, hidden: unseen });
    info.groups = info.groups.filter(g => g.kind !== "impact");
    addImpact(info.groups, stopped);
    return;
  }
  if (isRequiredProduct(app)) { info.groups = info.groups.filter(g => g.kind !== "impact"); return; }
  const count = ["agents","triggers","sessions","subscriptions","dependents"].reduce((n,k) => n + (info.groups.find(g => g.kind === k)?.items.length ?? 0), 0);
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
    if (!user.appId && isBuiltinModule(row)) continue;
    const stopped = !!serverDeclOf(visible.app.manifest) && !!(await getServerRow(row.id))?.stopped_at;
    list.push(summary(visible.app, stopped));
  }
  if (!user.appId) for (const pkg of PRODUCT_PACKAGES) {
    const record = registeredProduct(pkg, pkg.key, installed);
    if (record?.id === pkg.key) continue;
    const status = record ? summary(record).status : absentStatus(pkg);
    list.push({ kind: "screen", id: pkg.key, title: pkg.label, status });
  }
  return { apps: list };
}

export function appPropertiesCapability(registry: () => ReadonlyMap<string, Capability>): Capability {
  return {
    name: "app_properties", title: "앱 속성",
    description: "볼 수 있는 앱 목록이나 특정 앱의 기능과 권한을 조회합니다. 앱을 시작하지 않습니다. kind와 id, 필요한 경우 참여한 session_id를 지정합니다.",
    input: shape, strictInput: true, scope: null,
    expose: { mcp: true, rest: [{ method: "GET", paths: ["/api/ui/app-properties"], parse: req => parse({...req.query, ...(req.query?.page !== undefined ? {page:Number(req.query.page)} : {})}) }] },
    handler: async (input: unknown, user: LivelyUser, ctx?: CapabilityCtx) => {
      const { id, kind, session_id, page=1 } = parse(input);
      if (!user.userId || ctx?.incognito) throw new HttpError(403, "로그인한 구성원만 앱 속성을 볼 수 있습니다.");
      if (!id || !kind) return indexFor(user);
      const who = viewerOfUser(user), caps = registry();
      if (user.appId && (user.appId !== id || kind !== "installed")) throw missing();
      if (session_id) {
        if (user.appId || user.toolCeiling != null || (ctx?.session && ctx.session !== session_id)
          || (user.sessionCredential && user.sessionCredential.sessionId !== session_id)) throw new HttpError(403, "해당 세션을 확인할 수 없습니다.");
        await requireSessionParticipant(session_id, who.userId);
      }
      const opener = session_id ? await openerApp(session_id) : null;
      let product = kind === "screen" ? packageOf({ kind, id }) ?? PRODUCT_PACKAGES.find(p => p.key === id) : undefined;
      if (kind === "screen" && !product && id !== "trash") throw missing();
      const candidates = product ? await getAppsByIds([product.key, ...product.aliases]) : undefined;
      const row = product && candidates ? registeredProduct(product, id, candidates) : await getApp(id);
      const active = row && (kind === "installed" || isBuiltinSource(row.source)) ? await accessible(row, who) : null;
      const checked_at = new Date().toISOString();
      if (!active) {
        if (!product) throw missing();
        const status = absentStatus(product);
        const info: AppDetail = { kind, id, title: product.label, status, provider: "라이블리", origin: "builtin", version: null,
          session_id: session_id ?? null, has_server: false, running: null, error: null, groups: [] };
        await describeProduct(info, product, caps, user, candidates, null, opener);
        return { ...info, checked_at };
      }
      const { app, view } = active;
      const session = session_id
        ? await (await import("../agent-runtime/session-assets.js")).sessionAssetsFor(user, session_id) : null;
      const [grant, components, linked, server] = await Promise.all([
        getActiveGrant(app.id, who.userId), view === "installed" ? visibleInstalledComponents(app.id, who.userId) : [],
        session_id && !session ? opener ? opener.id === app.id
          : listAttachedApps(session_id).then(rows => rows.some(a => a.app_id === app.id)) : null,
        serverDeclOf(app.manifest) ? getServerRow(app.id) : null,
      ]);
      // 실행 기록이 있으면 그 대화에 실제로 선택한 앱만 적용된다. 사람이 따로 연 화면과 구분한다.
      const attached = session ? session.apps.some(a => a.id === app.id && a.state === "connected") : linked;
      const info = describeApp({ app, view, components, grant, scopes: user.scopes, sessionId: session_id ?? null, attached, server, session,
        instruction:attached && grant ? await instructionStatus(session,who.userId,app):undefined });
      // 담당 추천은 검토와 승인이 확인하는 판에서 읽는다. 고치는 중인 판의 추천은 보이지 않는다.
      const offered=view==="published" || !hasPendingDraft(app) ? await publishedSource(app.id) : null;
      if(offered) info.recommendations=agentRecommendations(offered);
      const toggle=caps.get("org_app_set_enabled");
      info.enabled=isRequiredProduct(app) || (row?.enabled ?? app.enabled);
      info.can_toggle=kind==="installed" && app.id===id && !user.appId && !user.run && !user.sessionCredential && user.toolCeiling==null
        && !isRequiredProduct(app) && !isBuiltinModule(app) && !!toggle && capAllowed(user,toggle)
        && enabledDenial(app,who)===null;
      const person=kind==="installed" && app.id===id && !user.appId && !user.run && !user.sessionCredential && user.toolCeiling==null;
      const remover=caps.get(app.visibility==="me" ? "app_draft_remove" : "org_app_remove");
      info.can_remove=person && !isBuiltinSource(app.source) && !!remover && capAllowed(user,remover)
        && (isAppOwner(app,who) || isAdminViewer(who));
      info.visibility=app.visibility;
      info.kind = kind;
      info.id = id;
      if (product) info.title = product.label;
      if (isBuiltinSource(app.source)) product ??= packageOf({ kind: "builtin", id: app.id });
      await describeDeclaredTools(info,app,user,session);
      if (product && !user.appId) await describeProduct(info,product,caps,user,candidates,session,opener);
      if (!user.appId && user.toolCeiling == null) {
        if (view === "installed" && (isAppOwner(app, who) || isAdminViewer(who))) {
          // 합친 옛 앱의 판은 소속 앱의 속성에서 함께 본다.
          const merged = product?.key === app.id ? (candidates ?? await getAppsByIds([...product.aliases])).filter(a => a.id !== app.id && isBuiltinSource(a.source)) : [];
          for (const part of [app, ...merged]) for (const head of await listAppVersions(part.id)) {
            addProperty(info.groups, "history", { name: (part === app ? "" : part.title + " ") + "제" + head.version_no + "판",
              version: head.version, at: head.saved_at ? new Date(head.saved_at).toISOString() : undefined });
          }
        }
        if (!session_id) await connectedSessions(info.groups,{id:app.id,basic:isBasicApp(app)},who.userId);
        else if (attached) await connectedSessions(info.groups,{id:app.id,basic:false},who.userId,session_id);
        await appPermissionHistory(info.groups,app.id,who.userId,isAdminViewer(who) && !user.run && !user.sessionCredential,page);
        await related(info, app, user, caps, ctx);
        sliceGroups(info.groups,page);
      }
      return { ...info, checked_at };
    },
  };
}
