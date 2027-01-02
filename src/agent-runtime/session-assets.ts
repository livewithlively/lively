// 세션을 여는 서버가 확정한 선택만 저장한다. 원본과 권한은 전달할 때 다시 읽는다.
import { dataStores } from "../db/data-stores.js";
import type { LivelyUser } from "../context.js";
import { memberGrants } from "../auth/permissions.js";
import { itemsPool, withTx, type Db } from "../db/client.js";
import type { Tx } from "./store.js";
import { HttpError } from "../http-error.js";
import { effectiveHooks, isSeedHook } from "../org/delivery/seed-hook-lock.js";
import { sha256 } from "../org/store/audit.js";
import { listEnabledHooks, type OrgHook } from "../org/store/hooks.js";
import { inlineAssetFiles, listEnabledAssets, type OrgHarnessAsset } from "../org/store/harness-assets.js";
import { rulesFor, ruleKey } from "../org/store/harness-rules.js";
import { getActiveGrant, appInstallations, getAppsByIds, listActiveGrants } from "../org/store/apps.js";
import { getMember } from "../org/store/members.js";
import { supportsSessionCredentials, verifyDbToken, revokeToken } from "../org/store/tokens.js";
import { canSeeApp, listsAppFor, isEmptyDraftApp } from "../apps/visibility.js";
import { productAssetOwner, withProvider } from "../apps/provider.js";
import { currentProductStates } from "../apps/builtin-switches.js";
import { productChoices } from "../apps/product-choices.js";
import { PRODUCT_KEYS, PRODUCT_PACKAGES } from "../apps/product-keys.js";
import { currentConnections } from "./session-asset-access.js";
import { confirmAgentResume, reopenForAgent } from "./session-agent-handoff.js";
import { toolAllowed } from "../apps/grant.js";
import { appPluginManifest, APP_PLUGIN_MANIFEST_REL, assetDiskPath, assertOrigNameSafe,
  composeAssetFile, splitLeadingFrontmatter, type PreparedAppAsset } from "../apps/session-assets.js";
import { subagentTools } from "../v6/record/run-kit.js";
import { viewAppFor } from "../apps/app-view.js";
import { listAttachedApps, listProductsOff, saveProductsOff, sessionOwnerStrict } from "../apps/session-apps.js";
import type { LaunchPlan } from "./launch-plan.js";
import {
  chosenForLaunch, checkSessionBinding, inheritedSessionAssets, pairedHookIds, protectPairedAssets, sameItem, sameSessionAsset, supportsSessionAsset, type AssetSelection, type SessionAsset,
  sessionAssetSupport, supportsSessionIsolation, sessionIsolationReason,
  type SessionAssetScope,
} from "./session-asset-plan.js";

import { sessionAccessFilter, boundTools, canReadSessionEnd, workspace, denied, absentTable, matchesInstallation, getStored, conversationRow, nothingChosen, plainRow, stillOwned,
  type Stored, type SessionAppState } from "./session-asset-access.js";
export { sessionFolderAppIds, requireSessionAssetAccess, type SessionAppState } from "./session-asset-access.js";
export function sessionToolFilter(user: LivelyUser, surface: "mcp" | "rest" = "mcp", requested?: string) {
  return sessionAccessFilter(user, surface, requested, async row =>
    pairedHookIds(liveAssets(row, await allowedAssets(row))));
}
const fields = ["hooks", "guards", "skills", "subagents", "commands", "apps", "tools"] as const;


function selectionOf(plan: LaunchPlan): AssetSelection {
  const selection: AssetSelection = {};
  for (const key of fields) {
    const value = plan.settings.values[key];
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.some(id => typeof id !== "string" || !id.trim())) throw denied();
    selection[key] = [...new Set(value)];
  }
  return selection;
}


export async function allowedAssets(input: Pick<Stored, "memberId" | "agentKey" | "harness" | "selection" | "usableAgent"> & { sessionId?: string; appId?: string | null; applied?: Stored["applied"]; catalogOnly?: boolean; off?: readonly string[] }) {
  const { memberId, harness, selection } = input;
  // 담당 변경·은퇴 후에는 이전 담당의 전용 원본을 다시 읽지 않는다.
  // 새 담당의 원본은 최초 선택한 출처·판과 일치하는 경우에만 liveAssets에서 통과한다.
  const agentKey = input.usableAgent !== undefined ? input.usableAgent
    : input.sessionId ? await (await import("./session-ledger.js")).conversationAgent(input.sessionId, memberId)
    : input.agentKey;
  const wantsFiles = selection.skills || selection.subagents || selection.commands;
  const [hooks, visibleFiles, rules, agentRules] = await Promise.all([
    listEnabledHooks(harness, memberId, { includeApps: !!selection.apps?.length }),
    wantsFiles ? listEnabledAssets(harness, undefined, memberId) : Promise.resolve([]),
    rulesFor({ member: memberId }, ["hook", "skill", "subagent", "command"]),
    agentKey ? rulesFor({ agent: agentKey, likePeople: true }, ["hook", "skill", "subagent", "command"]) : null,
  ]);
  let files = visibleFiles;
  // 담당에게만 배정한 항목은 그 담당이 이 대화를 맡았을 때만 포함한다. 금지된 항목은 다시 합치지 않는다.
  if (agentKey) {
    const { runAssetsOf } = await import("../v6/record/run-assets.js");
    const combined = await runAssetsOf(agentKey, memberId, true, "claude", wantsFiles ? undefined : hooks.filter(h => !h.app_id));
    const allowed = new Set(combined.map(a => ruleKey(a.kind, a.id)));
    for (const h of [...hooks]) if (!h.app_id && !allowed.has(ruleKey("hook", h.id))) hooks.splice(hooks.indexOf(h), 1);
    for (const a of [...files]) if (!allowed.has(ruleKey(a.kind, a.id))) files.splice(files.indexOf(a), 1);
    for (const a of combined) {
      if (!a.source || a.notCarried === "empty" || a.notCarried === "unread_tools") continue;
      if ("hook" in a.source && a.source.hook.agent_key === agentKey) hooks.push(a.source.hook);
      if (wantsFiles && "asset" in a.source && a.source.asset.agent_key === agentKey) files.push(a.source.asset);
    }
  }
  // 선택하지 않은 종류의 기존 전달은 그대로 둔다. 다른 종류까지 세션에 중복 전달하지 않는다.
  files = files.filter(a => (a.kind === "skill" ? selection.skills
    : a.kind === "command" ? selection.commands : selection.subagents) !== undefined);
  // 앱을 설치하는 것과 이 대화에서 쓰도록 연결하는 것은 구분한다.
  const components = new Map<string, { app_id: string; orig_name: string | null }>();
  if (files.length) {
    const { rows } = await itemsPool.query<{ ref: string; app_id: string; orig_name: string | null }>(
      `SELECT ref, app_id, orig_name FROM org_app_component
        WHERE kind='harness_asset' AND ref=ANY($1::text[]) AND tenant_id=$2`, [files.map(a => a.id), workspace()]);
    for (const c of rows) {
      if (components.has(c.ref)) throw denied();
      components.set(c.ref, c);
    }
  }
  const sources = new Set([...components.values()].map(c => c.app_id));
  for (const h of hooks) if (h.app_id && selection.apps?.includes(h.app_id)) sources.add(h.app_id);
  const usable = new Set<string>();
  if (sources.size) {
    const attached = new Set(input.sessionId
      ? (await listAttachedApps(input.sessionId)).map(a => a.app_id) : selection.apps ?? []);
    const member = await getMember(memberId);
    if (member?.state !== "active") throw denied();
    for (const id of sources) {
      if (selection.apps && !selection.apps.includes(id)) continue;
      if ((await appState(id, { userId: memberId, scopes: member.scopes }, attached.has(id), selection,
        input.applied ? { selection, applied:input.applied, appId:input.appId ?? null } : undefined)).state === "connected")
        usable.add(id);
    }
    files = files.filter(a => !components.has(a.id) || usable.has(components.get(a.id)!.app_id));
  }
  // 파일 자산이 없는 앱도 별도로 검사한다. 앱 전용 훅은 필수 검사나 공용 훅으로 바뀌지 않는다.
  const appIds = [...usable].filter(id => hooks.some(h => h.app_id === id));
  const approved = appIds.length ? await (await import("../apps/app-hook-references.js")).approvedAppHooks(appIds) : [];
  const activeHooks = effectiveHooks(hooks).filter(h => {
    if (!h.enabled || !h.source_code.trim() || !h.content_hash) return false;
    if (!h.app_id) return true;
    const key = ruleKey("hook", h.id);
    const blocked = [rules.get(key), agentRules?.get(key)].some(r => r === "require" || r === "forbid" || r === "off");
    if (blocked || h.agent_key || isSeedHook(h.id) || sha256(h.source_code) !== h.content_hash) return false;
    return approved.some(a => a.appId === h.app_id && a.id === h.id && a.version === h.version + ":" + h.content_hash);
  });
  // 기본 앱의 자산은 앱 선택과 상관없이 쓰고, 이 대화에서 끈 앱의 것만 뺀다. 독립 배정은 별도로 확인한다.
  // 시작 전에는 선택한 앱을 아래 준비 단계에서 검증하고, 실행 중에는 매번 동의·설치·연결을 다시 확인한다.
  let active = new Set(selection.apps), detached = new Set(input.off);
  if (input.sessionId && input.applied) {
    const member=await getMember(memberId);
    if (member?.state!=="active") throw denied();
    ({active,detached}=await currentConnections({memberId,selection,sessionId:input.sessionId,
      appId:input.appId??null,applied:input.applied},{userId:memberId,scopes:member.scopes},input.appId??null));
  }
  const describe = (item: OrgHook | OrgHarnessAsset): SessionAsset => {
    const kind = "event" in item ? "hook" : item.kind;
    const owned=item.agent_key || ("event" in item ? item.app_id : components.has(item.id));
    const provider=owned?null:productAssetOwner(kind,item.id);
    return {
      ...(provider ? {provider} : {}),
      kind, id: item.id, version: String(item.version) + ":" + (item.content_hash ?? ""), harness: item.harness,
      source: "event" in item && item.app_id ? `app:${item.app_id}` : item.agent_key ? `agent:${item.agent_key}`
        : kind !== "hook" && components.has(item.id) ? `app:${components.get(item.id)!.app_id}` : "workspace",
      ...("event" in item && item.app_id ? { approved: true } : {}),
      ...(rules.get(ruleKey(kind, item.id)) === "require" || agentRules?.get(ruleKey(kind, item.id)) === "require" ? { required: true } : {}),
      ...("event" in item ? { event: item.event } : item.paired_hook_id ? { pairedHook: item.paired_hook_id } : {}),
    };
  };
  const catalog=[...activeHooks.map(describe),...files.map(describe)].filter(a=>{
    if(input.catalogOnly || !a.provider || a.provider==="core" || a.required) return true;
    const key=ruleKey(a.kind,a.id);
    if(rules.get(key)==="on" || agentRules?.get(key)==="on") return true;
    return active.has(a.provider) || !detached.has(a.provider);
  });
  return { hooks: activeHooks, files: input.catalogOnly ? files : await inlineAssetFiles(files, a => !!a.file_count), components, catalog };
}


function scopeOf(row: Stored, active: readonly SessionAsset[]): SessionAssetScope {
  const required = protectPairedAssets(row.applied.active).filter(a => a.kind === "hook" && a.required);
  const requiredEvents = [...new Set(required.flatMap(a => a.event ? [a.event] : []))];
  // 파일 선택이 비어도 명시적으로 해제한 종류는 실행기의 일반 홈에서 가져오지 않는다.
  const fields = { skill:"skills", subagent:"subagents", command:"commands" } as const;
  const fileKinds = (["skill","subagent","command"] as const).filter(kind => row.selection[fields[kind]] !== undefined);
  // 실행기는 한 이벤트씩 목록을 받는다. 구판의 두 목록도 유지하면서 이번에 꼭 받을 이름을 함께 보낸다.
  return {
    sessionId: row.sessionId, runId: row.runId, revision: row.revision,
    ...(nothingChosen(row) ? { sharedHome: true as const } : {}),
    ...(fileKinds.length ? { fileKinds } : {}),
    activeHookIds: [...pairedHookIds(active)],
    profileEvents: [...new Set(active.flatMap(a => a.kind === "hook" && a.source === "workspace" && a.event ? [a.event] : []))],
    requiredEvents, requiredHooks: required.map(a => a.id),
    requiredByEvent: Object.fromEntries(requiredEvents.map(event => [event, required.filter(a => a.event === event).map(a => a.id)])),
  };
}

// 파일 본문은 이 요청의 노드에만 보낸다. 기록·자격 파일·환경 변수에는 이름과 판만 남긴다.
type Available = Awaited<ReturnType<typeof allowedAssets>>;
function currentLabel(a: SessionAsset, available: Available) {
  const item = a.kind === "hook" ? available.hooks.find(h => h.id === a.id)
    : available.files.find(f => f.id === a.id && f.kind === a.kind);
  return item?.label || (a.kind !== "hook" && available.components.get(a.id)?.orig_name) || a.id;
}

// 판정용 ruleKey는 널 문자를 쓴다. 저장용 키는 종류가 고정된 파일의 이름만 담는다.
const fileKey = (a: SessionAsset) => a.kind + ":" + a.id;
const appliedFileKeys = (active: readonly SessionAsset[]) => active.filter(a => a.kind !== "hook").map(fileKey);
// 처음 선택한 버전과 실제로 파일을 만든 항목을 구분한다. 복원 뒤에 동의가 돌아와도
// 파일이 없으면 다음 복원 전까지 현재 실행의 스킬·명령·서브에이전트에 표시하지 않는다.
export function liveAssets(row: Stored, available: Available, preparing = false) {
  // 고른 것이 없는 대화는 지금의 훅을 따른다. 꼭 실행할 훅이라는 표시는 열 때 실행기에 알린 것에만 붙인다. 실행기는 모르는 표시가 오면 멈춘다.
  if (nothingChosen(row)) return available.catalog
    .filter(a => a.kind === "hook" && (!supportsSessionIsolation(row.harness) || supportsSessionAsset(a, row.harness)))
    .map(({ required: _, ...a }): SessionAsset => row.applied.active.some(b => b.required && sameItem(a, b)) ? { ...a, required: true } : a);
  const files = !preparing && row.applied.fileKeys ? new Set(row.applied.fileKeys) : null;
  const active = row.applied.active.filter(a => (!files || a.kind === "hook" || files.has(fileKey(a))) &&
    available.catalog.some(b => sameSessionAsset(a, b)));
  const hooks = pairedHookIds(active);
  return active.filter(a => !a.pairedHook || hooks.has(a.pairedHook));
}

const lostRequired = (row: Stored, active: readonly SessionAsset[]) =>
  row.applied.active.some(a => a.required && !active.some(b => sameItem(a, b)));

export function prepared(row: Stored, available: Available, active: SessionAsset[]): SessionAssetScope {
  const scope = scopeOf(row, active);
  if (lostRequired(row, active)) throw denied();
  const files: PreparedAppAsset[] = [];
  for (const a of active) {
    if (a.kind === "hook") continue;
    const asset = available.files.find(item => a.id === item.id && a.kind === item.kind);
    if (!asset?.body.trim()) throw denied();
    const component = available.components.get(a.id);
    const name = assertOrigNameSafe(component?.app_id ?? "lively", component?.orig_name ?? a.id);
    const path = assetDiskPath(a.kind, name);
    if (!path || files.some(f => f.path === path)) throw denied();
    // 앱 또는 사용자가 지정한 모델·작업 권한·추가 훅은 세션 정책을 바꾸지 못한다.
    const tools = a.kind === "subagent" && subagentTools(asset.frontmatter?.tools);
    if (tools === null) throw denied();
    const source = splitLeadingFrontmatter(asset.body);
    const description = asset.description || source.fields.description || asset.label || name;
    const body = composeAssetFile({ description, body: source.body, frontmatter: tools ? { tools } : {} }, name);
    files.push({ path, body, mode: 0o600 });
  }
  if (files.length) scope.files = [
    { path: APP_PLUGIN_MANIFEST_REL, body: appPluginManifest("lively"), mode: 0o600 }, ...files,
  ];
  return scope;
}

/** 대화 시작 전 본인이 고를 수 있는 이름만 보여 준다. 코드와 본문은 선택·검증 후 실행기로만 보낸다. */
export async function sessionAssetCatalog(user: LivelyUser, harness: string, agentKey: string | null) {
  if (!user.userId || user.appId || user.appServer || user.run || user.toolCeiling != null) throw denied();
  const member = await getMember(user.userId);
  if (member?.state !== "active") throw denied();
  if (agentKey) {
    const { sessionAgentWhyNot } = await import("../v6/record/session-agent.js");
    if (await sessionAgentWhyNot(agentKey, user.userId)) throw denied();
  }
  if (!agentKey) {
    const {readDefaultAgent} = await import("../v6/record/default-agent.js");
    const {sessionAgentUsable} = await import("../v6/record/session-agent.js");
    const key = (await readDefaultAgent())?.key;
    if (key && await sessionAgentUsable(key,user.userId)) agentKey = key;
  }
  const grants = await listActiveGrants(user.userId);
  const visible = (await getAppsByIds(grants.map(g => g.app_id))).filter(a =>
    a.enabled && a.status === "active" && listsAppFor(a, user) && !isEmptyDraftApp(a));
  const apps = await Promise.all(visible.map(async a => {
    const shown = (await viewAppFor(a, user)).app;
    const source = (shown.source as { kind?: unknown } | null)?.kind;
    return { id: a.id, title: shown.title || a.id, source: typeof source === "string" ? source : null, version: shown.version };
  }));
  // 켜진 기본 앱은 고르지 않아도 쓴다. 담당에서 뺀 앱은 이 대화에서 다시 켤 수 없으므로 싣지 않는다.
  const [products, choices] = await Promise.all([getAppsByIds(PRODUCT_KEYS).then(currentProductStates), productChoices(agentKey)]);
  const product_apps = PRODUCT_PACKAGES.filter(p => products.find(s => s.id === p.key)?.enabled && !choices.disabled(p.key)
    && choices.explicit(p.key)?.mode !== "off").map(p => ({ id: p.key, title: p.label }));
  const selection = { apps: apps.map(a => a.id), skills: [], subagents: [], commands: [] };
  const available = await allowedAssets({ memberId: user.userId, agentKey, harness, selection, catalogOnly:true });
  const assets = withProvider(available.catalog).map(a => ({ ...a, label: currentLabel(a, available),
    required: !!a.required, supported: supportsSessionAsset(a, harness) }));
  return { harness, assets, apps, product_apps, ...sessionAssetSupport(harness) };
}

export interface PrepareAssets {
  plan: LaunchPlan;
  runId: string;
  memberId: string;
  harness: string;
  preissued: { id: string; hookToken: string | null; mcpToken: string | null };
  appId?: string | null;
  isolated?: boolean;
  /** 고른 것이 없어도 꼭 실행할 훅을 지킬 수 있는 실행 환경이다. */
  canGuard?:boolean;
  /** 사람과 나누는 대화다. 꼭 실행할 훅을 실행하지 못하는 AI면 시작하지 않는다. */
  conversation?:boolean;
  /** 이 대화에서만 끌 기본 앱. */
  off?:readonly string[];
}

/** 시작 전 확정. 선택이 비어 있는 일반 대화·기존 전용 앱 세션에는 기존 경로가 그대로 적용된다. */
export async function prepareSessionAssets(input: PrepareAssets): Promise<SessionAssetScope | undefined> {
  return applySessionAssets(input);
}

interface Handoff {
  previousId: string;
  row: Stored | null;
  apps: string[];
  /** 원래 대화를 맡았지만 지금은 쉬는 담당. */
  heldBy?: string | null;
}

/** 전환은 원래 대화를 종료하지 않는다. 새 신원으로 확인한 출처·판과 앱만 별도로 연결한다. */
export async function handoffSessionAssets(input: PrepareAssets & { previousId: string }): Promise<SessionAssetScope | undefined> {
  const { previousId, memberId, preissued } = input;
  if (!previousId || !memberId || previousId === preissued.id || (await sessionOwnerStrict(previousId)) !== memberId) throw denied();
  const original = await (await import("../sessions/session-state.js")).getSessionState(previousId);
  const row = await getStored(previousId);
  if (row?.applied.agentHandoff) throw reopenForAgent();
  if ((original?.app_id ?? null) !== (input.appId ?? null) || row &&
    (row.ended || row.memberId !== memberId || row.appId !== (input.appId ?? null))) throw denied();
  const member = await getMember(memberId);
  if (member?.state !== "active") throw denied();
  const apps: string[] = [];
  if (!input.appId) {
    for (const attached of await listAttachedApps(previousId)) {
      if (attached.member_id !== memberId || row?.selection.apps && !row.selection.apps.includes(attached.app_id)) continue;
      const app = await appState(attached.app_id, { userId: memberId, scopes: member.scopes }, true, row?.selection ?? {}, row ?? undefined);
      if (app.state === "connected") apps.push(app.id);
    }
  } else if (row?.selection.apps?.includes(input.appId)) apps.push(input.appId);
  const { key, usable, held } = await (await import("../v6/record/session-agent.js")).sessionAgentState(previousId, memberId);
  return applySessionAssets(input, { previousId, row, apps, heldBy: held && !usable ? key : null });
}

async function checkIssuedSession(preissued: PrepareAssets["preissued"], sessionId: string, memberId: string) {
  if (preissued.id !== sessionId) throw denied();
  for (const purpose of ["hook", "mcp"] as const) {
    const token = purpose === "hook" ? preissued.hookToken : preissued.mcpToken;
    const user = token && await verifyDbToken(token);
    if (!user || user.userId !== memberId || user.sessionCredential?.workspaceId !== workspace()
      || user.sessionCredential.sessionId !== sessionId || user.sessionCredential.purpose !== purpose) throw denied();
  }
}

const choiceError = (e: unknown, status = 400) =>
  new HttpError(status, e instanceof Error ? e.message : "이 대화에서 선택한 항목을 확인해 주세요.");
/** 지금의 목록에서 이 대화가 받을 것을 정한다. 꼭 실행할 훅을 실행 도구가 지원하지 않으면 시작 전에 알린다. */
function launchChoice(catalog: readonly SessionAsset[], harness: string, selection: AssetSelection = {}, status = 400) {
  try { return chosenForLaunch({ catalog, harness, selection }); } catch (e) { throw choiceError(e, status); }
}

/** 원래 대화에 붙인 앱을 새 번호로 옮긴다. 옮기는 동안 뗀 앱은 다시 붙이지 않고, 붙인 사람과 연결 시각을 유지한다. */
async function carryApps(db: Tx, from: string, to: string, memberId: string, apps: readonly string[]) {
  const carried = await dataStores.agents(db).query(`INSERT INTO org_session_app(session_id,app_id,member_id,attached_at)
    SELECT $1,s.app_id,s.member_id,s.attached_at FROM org_session_app s
      JOIN org_app a ON a.tenant_id=s.tenant_id AND a.id=s.app_id AND a.enabled AND a.status='active'
     WHERE s.tenant_id=$2 AND s.session_id=$3 AND s.member_id=$4 AND s.app_id=ANY($5::text[]) AND s.detached_at IS NULL
       AND (EXISTS (SELECT 1 FROM org_app_grant g WHERE g.tenant_id=s.tenant_id AND g.app_id=s.app_id AND g.member_id=s.member_id AND g.revoked_at IS NULL)
         OR (a.org_grant IS NOT NULL AND EXISTS (SELECT 1 FROM org_member m WHERE m.tenant_id=a.tenant_id AND m.id=s.member_id AND m.kind='human' AND m.state='active')))
    ON CONFLICT (tenant_id,session_id,app_id) DO NOTHING`, [to, workspace(), from, memberId, apps]);
  if (carried.rowCount !== apps.length) throw denied();
}

/** 꼭 실행하도록 정한 훅을 이 AI가 실행하지 못하면 이름과 할 일을 알린다. */
export async function assertHooksRun(available: Available, harness: string) {
  const missed = available.catalog.filter(a => a.kind === "hook" && a.required && !supportsSessionAsset(a, harness));
  if (!missed.length) return;
  const { HARNESSES } = await import("../terminal/catalog.js");
  const label = HARNESSES.find(h => h.key === harness)?.label ?? harness;
  throw new HttpError(400, `${label}에서는 꼭 실행하도록 정한 훅(${missed.map(a => `«${currentLabel(a, available)}»`).join(", ")})을 실행할 수 없습니다. 클로드나 코덱스로 열어 주세요.`);
}

async function applySessionAssets(input: PrepareAssets, from?: Handoff): Promise<SessionAssetScope | undefined> {
  const { plan, memberId, runId, preissued, harness, appId } = input;
  let selection = selectionOf(plan);
  // 고른 것이 없던 대화를 이어 열면 새 대화에도 고른 것이 없다. 지금의 훅을 따른다.
  const old = from?.row && !nothingChosen(from.row) ? from.row : undefined;
  if (from) {
    if (selection.apps?.some(id => !from.apps.includes(id))) throw denied();
    if (old?.selection.apps !== undefined) selection.apps ??= from.apps;
    const ceiling = old?.selection.tools;
    if (ceiling) {
      if (selection.tools?.some(name => !toolAllowed(ceiling, name))) throw denied();
      selection.tools ??= ceiling;
    }
  }
  // 이어서 연 대화에서도 원래 대화에서 끈 기본 앱은 꺼 둔다.
  const off = appId ? [] : from ? await listProductsOff(from.previousId) : input.off ?? [];
  if (off.length && !from && !supportsSessionIsolation(harness)) throw new HttpError(400, sessionIsolationReason);
  // 고른 것도 꼭 실행할 훅도 없으면 설정을 저장하거나 범위를 보내지 않는다. 구성원의 설정 폴더와 지금의 훅을 그대로 쓴다.
  const plain = !old && !Object.keys(selection).length;
  // 대화별로 나눌 수 없는 AI에서는 컴퓨터에 설치한 키트가 훅을 실행한다. 클로드와 코덱스는 아래에서 판정하고 실행기가 지킨다.
  if (plain && input.conversation && !supportsSessionIsolation(harness))
    await assertHooksRun(await allowedAssets({ memberId, agentKey: plan.agentKey, harness, selection, off }), harness);
  const guarded = plain && !appId && !!input.canGuard && launchChoice((await allowedAssets({
    memberId, agentKey: plan.agentKey, harness, selection, off })).catalog, harness).active.some(a => a.required);
  if (plain && !guarded && !from?.apps.length && !off.length) return undefined;
  if (!runId || !plan.revision || plan.workspaceId !== workspace() || plan.sessionId !== preissued.id || !memberId) throw denied();
  // 전용 앱의 사전 동의·도구 상한을 일반 대화의 선택으로 넓히지 않는다.
  if (appId && (selection.apps?.some(id => id !== appId) || selection.hooks?.length || selection.guards?.length
    || selection.skills?.length || selection.subagents?.length || selection.commands?.length)) throw denied();
  const member = await getMember(memberId);
  if (member?.state !== "active") throw denied();
  await checkIssuedSession(preissued, plan.sessionId, memberId);
  if (plain && !guarded && !appId) {
    await withTx(async db => {
      if (off.length) await saveProductsOff(db, plan.sessionId, memberId, off);
      if (from?.apps.length) await carryApps(db, from.previousId, plan.sessionId, memberId, from.apps);
    });
    return undefined;
  }
  const agentKey = plan.agentKey;
  const inspect = { ...selection };
  if (old) for (const key of ["skills", "subagents", "commands"] as const) {
    if (old.selection[key] !== undefined) inspect[key] ??= [];
  }
  // 앱 이름과 버전이 같아도 재설치는 새 권한 경계다. 일반 대화에서 앱을 지정하지 않은 경우는 기존 연결을 따른다.
  const bound = appId ? [appId] : selection.apps ?? [];
  const installations = await appInstallations(bound);
  if (installations.length !== bound.length || old && installations.some(a => !matchesInstallation(old, a))) throw denied();
  const snapshot = Object.fromEntries(installations.map(a => [a.id, a.installation]));
  const available = await allowedAssets({ memberId, agentKey, harness, selection: inspect, off });
  const visible = old ? liveAssets(old, await allowedAssets(old)) : [];
  let applied: Stored["applied"];
  if (old) {
    try {
      ({ selection, applied } = inheritedSessionAssets({ previous: { selection: old.selection, active: old.applied.active },
        visible, requested: selection, catalog: available.catalog, harness }));
    } catch (e) { throw choiceError(e); }
  } else applied = launchChoice(available.catalog, harness, selection);
  const row: Stored = { workspaceId: plan.workspaceId, sessionId: plan.sessionId, memberId, runId, revision: plan.revision,
    harness, agentKey, appId: appId ?? null, selection, applied, ended: false };
  applied.installations = snapshot;
  if (from?.heldBy && !agentKey) applied.heldBy = from.heldBy;
  const apps = selection.apps ?? from?.apps ?? [];
  applied.apps = await Promise.all(apps.map(id => appState(id, { userId: memberId, scopes: member.scopes }, true, selection, row)));
  if (applied.apps.some(a => a.state !== "connected")) throw denied();
  const present = liveAssets(row, available, true);
  applied.fileKeys = appliedFileKeys(present);
  const scope = prepared(row, available, present);
  await withTx(async db => {
    if (bound.length) {
      const current = await appInstallations(bound, {client:db,lock:true});
      if (current.length !== bound.length || current.some(a => !matchesInstallation(row, a))) throw denied();
    }
    if (old) {
      const live = await db.query(`SELECT 1 FROM org_session_assets WHERE tenant_id=$1 AND session_id=$2
        AND member_id=$3 AND revision=$4 AND run_id=$5 AND ended_at IS NULL FOR SHARE`,
      [workspace(), old.sessionId, memberId, old.revision, old.runId]);
      if (!live.rowCount) throw denied();
    }
    const stored = await dataStores.agents(db).query(`INSERT INTO org_session_assets
      (session_id,member_id,run_id,revision,harness,agent_key,app_id,selection,applied)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT (tenant_id,session_id) DO UPDATE SET run_id=EXCLUDED.run_id, revision=EXCLUDED.revision,
        harness=EXCLUDED.harness, agent_key=EXCLUDED.agent_key, app_id=EXCLUDED.app_id, selection=EXCLUDED.selection,
        applied=EXCLUDED.applied, started_at=now(), ended_at=NULL
        WHERE org_session_assets.member_id=EXCLUDED.member_id AND org_session_assets.ended_at IS NOT NULL
      RETURNING session_id`, [row.sessionId, memberId, runId, row.revision, harness, agentKey, row.appId, selection, applied]);
    if (!stored.rowCount) throw denied();
    if (off.length) await saveProductsOff(db, row.sessionId, memberId, off);
    // 사람이 뗀 것은 다시 붙이지 않는다. 전용 앱은 자기 토큰만 사용한다.
    if (!appId && from && apps.length) await carryApps(db, from.previousId, row.sessionId, memberId, apps);
    else if (!appId) for (const id of apps) await dataStores.agents(db).query(
      `INSERT INTO org_session_app(session_id, app_id, member_id) VALUES ($1,$2,$3)
       ON CONFLICT (tenant_id,session_id,app_id) DO NOTHING`, [row.sessionId, id, memberId]);
  });
  return scope;
}

export async function endSessionAssets(sessionId: string, runId?: string, db: Db = itemsPool): Promise<void> {
  try {
    // 명시 종료가 org_session_state를 지우기 전 소유자를 같은 문장에서 확인한다.
    await dataStores.agents(db).query(`UPDATE org_session_assets a SET ended_at=now(),
      applied=jsonb_set(a.applied,'{endOwnerVerified}',to_jsonb(EXISTS(
        SELECT 1 FROM org_session_state s WHERE s.tenant_id=a.tenant_id AND s.id=a.session_id AND s.owner=a.member_id)))
      WHERE a.session_id=$1 AND a.tenant_id=$2
      AND ($3::text IS NULL OR a.run_id=$3) AND a.ended_at IS NULL`, [sessionId, workspace(), runId ?? null]);
  } catch (e) { if (!absentTable(e)) throw e; }
}

const unsupportedGuard = () => new HttpError(409, "선택한 AI에서 이 대화의 필수 검사를 실행할 수 없습니다. 사용할 수 있는 AI를 선택해 주세요.");

// 하네스 전환은 옛 실행의 서명·선택을 그대로 다른 도구에 쓰지 않는다. 지금도 허용된 같은
// 원본·판만 가져오고, 필수 설정을 새 실행 도구가 지원하지 않으면 기존 실행을 끄기 전에 알린다.
async function switchSelection(source: Stored, harness: string) {
  if (!supportsSessionIsolation(harness)) throw new HttpError(409, sessionIsolationReason);
  const next = { ...source, harness };
  const previous = { selection: source.selection, active: source.applied.active };
  const [before, available] = await Promise.all([allowedAssets(source), allowedAssets(next)]);
  if (nothingChosen(source)) {
    // 새 실행 도구의 지금 훅을 따른다. 열 때부터 꼭 실행하던 훅을 새 도구가 실행하지 못하면 바꾸지 않는다.
    const kept = before.catalog.filter(a => a.required && source.applied.active.some(b => b.required && sameItem(a, b)));
    if (kept.some(a => !available.catalog.some(b => sameItem(a, b) && supportsSessionAsset(b, harness)))) throw unsupportedGuard();
    return { row: next, available };
  }
  const visible = liveAssets(source, before);
  for (const item of previous.active.filter(a => a.required)) {
    if (!visible.some(a => sameSessionAsset(a, item))) {
      throw new HttpError(409, "이 대화의 필수 설정이 사라졌거나 사용할 수 없습니다. 원래 설정과 권한을 확인해 주세요.");
    }
    if (!available.catalog.some(a => sameSessionAsset(a, item) && supportsSessionAsset(a, harness))) {
      throw unsupportedGuard();
    }
  }
  const { apps, tools, guards } = source.selection;
  try {
    const result = inheritedSessionAssets({ previous, visible, catalog: available.catalog, harness, requested: { apps, tools, guards } });
    next.selection = result.selection;
    next.applied = { ...source.applied, ...result.applied };
  } catch (e) {
    throw new HttpError(409, e instanceof Error ? e.message : "필수 검사를 새 실행 도구에서 이어갈 수 없습니다.");
  }
  return { row: next, available };
}

// AI 전환은 먼저 대화 기록을 옮기고 복원할 때 실행 설정을 넘긴다. 복원에 실패한 동안에는
// 두 AI가 다를 수 있다. 마지막 실행이 끝난 뒤 중앙이 같은 소유자의 기록을 옮긴 경우만 인정한다.
export async function verifySwitch(db: Db, source: Stored, harness: string) {
  if (!source.ended || !source.applied.endOwnerVerified) throw denied();
  const changed = await db.query(`SELECT 1 FROM org_session_state s JOIN org_session_conv c
      ON c.tenant_id=s.tenant_id AND c.box_id=s.id AND c.conv_uuid=s.claude_session_id AND c.owner=s.owner
    JOIN org_session_assets a ON a.session_id=s.id AND a.tenant_id=s.tenant_id
    WHERE s.tenant_id=$1 AND s.id=$2 AND s.owner=$3 AND s.harness=$4 AND s.superseded_by IS NULL
      AND a.member_id=s.owner AND a.run_id=$5 AND a.revision=$6 AND a.harness=$7
      AND a.selection=$8::jsonb AND a.applied=$9::jsonb
      AND c.continues IS NOT NULL AND c.first_seen>=a.ended_at FOR SHARE OF s`,
    [workspace(), source.sessionId, source.memberId, harness, source.runId, source.revision, source.harness,
      source.selection, source.applied]);
  if (!changed.rowCount) throw denied();
}

export async function checkSessionHarnessSwitch(sessionId: string, memberId: string, from: string, to: string, supported: boolean) {
  const source = await getStored(sessionId);
  if (!source) return;
  const plain = nothingChosen(source);
  if (!supported && !plain) throw new HttpError(409, "이 컴퓨터의 라이블리를 업데이트해야 대화별 설정을 이어갈 수 있습니다.");
  if (source.memberId !== memberId) throw denied();
  if (source.harness !== from) {
    if (source.harness !== to) throw denied();
    await verifySwitch(itemsPool, source, from);
  }
  const { row, available } = await switchSelection(source, to);
  if (!plain) prepared(row, available, liveAssets(row, available, true));
  else if (supported) launchChoice(available.catalog, to, {}, 409);
}

/** 다시 열 대화의 범위를 정한다. 고른 것이 없으면 지금의 훅으로 열고 범위를 보내지 않는다.
 * enforce는 설정 폴더를 바꾸지 않고도 꼭 실행할 훅을 지키는 실행기인가다. 그런 훅이 있을 때만 범위를 보낸다. */
export async function resumeSessionAssets(sessionId: string, memberId: string, harness: string,
  targetId = sessionId, supported = true, issued?: PrepareAssets["preissued"], enforce = supported): Promise<SessionAssetScope | undefined> {
  const source = await getStored(sessionId);
  if (!source) return undefined;
  const plain = nothingChosen(source);
  if (!supported && !plain) throw new HttpError(409, "이 컴퓨터의 라이블리를 업데이트해야 대화별 실행 설정을 복원할 수 있습니다.");
  if (!targetId || source.memberId !== memberId) throw denied();
  if (!await supportsSessionCredentials()) {
    throw new HttpError(409, "서버 업데이트가 끝나면 이 대화의 세션 자격을 다시 발급할 수 있습니다.");
  }
  if (issued) await checkIssuedSession(issued, targetId, memberId);
  const member = await getMember(memberId);
  if (member?.state !== "active" || await sessionOwnerStrict(sessionId) !== memberId) throw denied();
  const switching = source.harness !== harness;
  if (switching && (!source.ended || !source.applied.endOwnerVerified)) throw denied();
  // 기능을 끈 동안 담당을 떼면 저장한 담당은 비어 있다. 기본 담당을 따르는 대화는 다시 열 때 재판정한다.
  // 담당을 쓸 수 있으면 그 담당으로, 쓸 수 없으면 담당 없이 연다. 명시한 담당이나 앱 전용 대화의 권한을 대신 쓰지 않는다.
  const { sessionAgentState, confirmSessionAgent } = await import("../v6/record/session-agent.js");
  const pending = source.applied.agentHandoff;
  const current = !source.appId ? await sessionAgentState(sessionId, memberId) : null;
  const restore = source.agentKey === null && current?.followsDefault && current.usable ? current : null;
  const release = !pending && source.agentKey !== null && current?.followsDefault && !current.usable && current.key === source.agentKey;
  if (pending && (!current || !restore && (current.usable ? current.key : null) !== source.agentKey)) throw denied();
  const { row, available } = switching ? await switchSelection(source, harness)
    : { row: { ...source }, available: await allowedAssets(source) };
  if (restore || release) {
    const { selectSessionAssets } = await import("./session-settings.js");
    const selection = { ...row.selection };
    row.applied = { ...row.applied, ...selectSessionAssets(row, available, selection, harness, true) };
    row.selection = selection;
    row.agentKey = restore?.key ?? null;
    // 쉬는 동안에도 이 대화는 그 담당의 것이다. 남기지 않으면 그사이 바뀐 기본 담당이 원문을 그대로 이어받는다.
    if (release) row.applied.heldBy = source.agentKey!;
    else delete row.applied.heldBy;
  }
  const now = plain && enforce ? launchChoice(available.catalog, harness, {}, 409) : null;
  const guarded = !!now?.active.some(a => a.required);
  if (plain) row.applied = { ...row.applied, ...(guarded ? now : { active: [], excluded: [] }) };
  const present = liveAssets(row, available, true);
  const scope = prepared(row, available, present);
  const applied = { ...row.applied, fileKeys: appliedFileKeys(present) };
  delete applied.endOwnerVerified;
  delete applied.restartRequired;
  if (plain && !guarded) applied.liveSelection = true;
  else delete applied.liveSelection;
  if (source.applied.agentHandoff) {
    delete applied.agentHandoff;
    applied.agentBoundary=true;
  }
  const runId = targetId === sessionId ? source.runId : "session:" + targetId;
  await withTx(async db => {
    if (source.applied.agentHandoff) await confirmAgentResume(db,sessionId,memberId,source.applied.agentHandoff,targetId,restore?.key);
    if (switching) await verifySwitch(db, source, harness);
    if ((restore || release || pending) && current && !await confirmSessionAgent(db, memberId, current)) throw denied();
    // 설정을 읽은 뒤 같은 번호가 다시 열렸거나 소유·판·선택이 바뀌었다면 덮어쓰지 않는다.
    const same = await db.query(`SELECT 1 FROM org_session_assets WHERE tenant_id=$1 AND session_id=$2
        AND member_id=$3 AND run_id=$4 AND revision=$5 AND harness=$6 AND (ended_at IS NOT NULL)=$7
        AND selection=$8::jsonb AND applied=$9::jsonb AND agent_key IS NOT DISTINCT FROM $10 FOR UPDATE`,
      [workspace(),sessionId,memberId,source.runId,source.revision,source.harness,source.ended,source.selection,source.applied,source.agentKey]);
    if (!same.rowCount) throw denied();
    if (targetId !== sessionId) {
      const inserted = await dataStores.agents(db).query(`INSERT INTO org_session_assets
        (session_id,member_id,run_id,revision,harness,agent_key,app_id,selection,applied)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        ON CONFLICT (tenant_id,session_id) DO NOTHING`,
        [targetId,memberId,runId,row.revision,harness,row.agentKey,row.appId,row.selection,applied]);
      if (!inserted.rowCount) throw denied();
      return;
    }
    if (source.ended || pending) {
      // 같은 번호로 다시 열 때는 새 판을 활성화하기 전에 직전 판의 자격을 거둔다.
      // 종료 보고가 빠진 담당 교체라면 유예 훅 외에 예전 도구 자격도 이 순간에 함께 닫는다.
      const keep = issued ? [issued.hookToken, issued.mcpToken].filter((t): t is string => !!t).map(t => sha256(t)) : [];
      const scope = { workspaceId: workspace(), sessionId };
      const old = await db.query<{ token_hash: string }>(`SELECT t.token_hash FROM auth_token t
        JOIN org_session_assets a ON a.member_id=t.member_id
        WHERE a.tenant_id=$1 AND a.session_id=$2 AND t.revoked_at IS NULL AND NOT (t.token_hash=ANY($6::text[]))
          AND ((t.created_at<=a.ended_at AND to_jsonb(t)->'session_scope'=$3::jsonb)
            OR ($4::boolean AND to_jsonb(t)->'session_scope' IN ($3::jsonb,$5::jsonb))) FOR UPDATE OF t`,
        [workspace(), sessionId, { ...scope, purpose: "hook" }, !!pending, { ...scope, purpose: "mcp" }, keep]);
      for (const token of old.rows) await revokeToken(token.token_hash, "createSession", "terminal-sessions", db);
    }
    await dataStores.agents(db).query(`UPDATE org_session_assets SET ended_at=NULL, harness=$3, selection=$4, applied=$5, agent_key=$6
      WHERE tenant_id=$1 AND session_id=$2`, [workspace(), sessionId, harness, row.selection, applied, row.agentKey]);
  });
  return plain && !guarded ? undefined : { ...scope, sessionId: targetId, runId };
}

export interface HookClaim { sessionId?: string; runId?: string; revision?: string; harness?: string; event?: string }
const LAST_CAPTURE = "session-log-capture-end";
/** 보관 뒤에는 이 대화에서 쓰던 제품의 마지막 기록 훅 하나만 받는다. */
function lastCapture(active: readonly SessionAsset[], available: Available): OrgHook {
  const allowed = active.some(a => a.kind === "hook" && a.event === "SessionEnd" && a.id === LAST_CAPTURE && a.source === "workspace");
  const capture = allowed && isSeedHook(LAST_CAPTURE) &&
    available.hooks.find(h => h.id === LAST_CAPTURE && h.event === "SessionEnd" && !h.app_id && !h.agent_key);
  if (!capture) throw denied();
  return capture;
}

/** 범위 없이 연 대화의 훅. 실행기가 실행 번호를 보내지 않으므로 세션 자격으로 어느 대화인지 확인한다. null이면 구성원의 공통 훅을 받는다. */
async function unscopedHooks(user: LivelyUser, claim: HookClaim, stored: Stored | null): Promise<{ hooks: OrgHook[] } | null> {
  const credential = user.sessionCredential!, harness = claim.harness || "claude";
  const own = credential.purpose === "hook" && credential.workspaceId === workspace() && !!user.userId && claim.sessionId === credential.sessionId;
  const row = stored ?? (own && supportsSessionIsolation(harness) ? await plainRow(credential.sessionId, user.userId, { harness, past: true }) : null);
  // 고른 것이 없는 대화 안에서 띄운 다른 AI는 종전처럼 공통 훅을 받는다.
  if ((!stored || nothingChosen(stored) && !stored.ended) && row?.harness !== harness) return null;
  if (!row || !own || row.memberId !== user.userId || row.harness !== harness) throw denied();
  if (row.ended) {
    if (claim.event !== "SessionEnd" || !await canReadSessionEnd(row, user)) throw denied();
  } else if (row.applied.agentHandoff || (await getMember(row.memberId))?.state !== "active" || !await stillOwned(row)) throw denied();
  const available = await allowedAssets(row), active = liveAssets(row, available);
  if (row.ended) return { hooks: [lastCapture(active, available)] };
  // 앱 훅의 코드는 범위를 확인하는 실행기에만 보낸다. 다시 열면 받는다.
  const accepted = new Set(active.filter(a => a.kind === "hook" && !a.source.startsWith("app:")).map(a => a.id));
  return { hooks: available.hooks.filter(h => !h.app_id && accepted.has(h.id)) };
}

/** 헤더 하나만으로 다른 대화의 설정을 적용하지 않는다. 스코프가 없는 직접 실행은 종전 목록을 받는다. */
export async function sessionHooks(
  user: LivelyUser, claim: HookClaim,
): Promise<{ hooks: OrgHook[]; scope?: SessionAssetScope & { finalCapture?: true } } | null> {
  const credential = user.sessionCredential;
  const explicit = claim.runId !== undefined || claim.revision !== undefined;
  if (!credential) {
    if (explicit) throw denied();
    return null;
  }
  const stored = await getStored(credential.sessionId);
  if (!explicit && (!stored || stored.applied.liveSelection)) return unscopedHooks(user, claim, stored);
  if (!stored || stored.applied.agentHandoff && !stored.ended) throw denied();
  const received = { memberId: user.userId, workspaceId: credential.workspaceId, sessionId: claim.sessionId ?? "",
    runId: claim.runId ?? "", revision: claim.revision ?? "", harness: claim.harness || "claude" };
  // 고른 것이 없는 대화 안에서 띄운 다른 AI에는 그 AI가 받는 훅을 준다. 꼭 실행할 훅을 그 AI가 실행하지 못하면 아래에서 거절한다.
  const row = nothingChosen(stored) && !stored.ended ? { ...stored, harness: received.harness } : stored;
  if (credential.purpose !== "hook" || !checkSessionBinding(row, received)) throw denied();
  if (row.ended) {
    if (claim.event !== "SessionEnd" || claim.harness !== row.harness || !await canReadSessionEnd(row, user)) throw denied();
  } else if ((await getMember(row.memberId))?.state !== "active" || !await stillOwned(row)) throw denied();
  const available = await allowedAssets(row);
  const active = liveAssets(row, available);
  if (row.ended) return { hooks: [lastCapture(active, available)], scope: { ...scopeOf(row, []), finalCapture: true } };
  if (lostRequired(row, active)) throw denied();
  const accepted = new Set(active.filter(a => a.kind === "hook").map(a => a.id));
  const scope = scopeOf(row, active);
  if (row.harness === "codex") scope.skills = active.filter(a => a.kind === "skill").map(a => {
    const component = available.components.get(a.id);
    return assertOrigNameSafe(component?.app_id ?? "lively", component?.orig_name ?? a.id);
  });
  return { hooks: available.hooks.filter(h => accepted.has(h.id)), scope };
}

/** 이 대화가 그 훅을 받는가. 대화마다 고른 목록이 없으면 그 사람이 받는 공용 훅으로 본다. */
export async function sessionHasHook(sessionId: string, memberId: string, harness: string, hookId: string): Promise<boolean> {
  const row = await conversationRow(sessionId, memberId);
  const hooks: ReadonlyArray<{ id: string }> = row && !row.ended && row.memberId === memberId && (!row.plain || row.harness === harness)
    ? liveAssets(row, await allowedAssets(row)).filter(a => a.kind === "hook")
    : await listEnabledHooks(harness, memberId);
  return hooks.some(h => h.id === hookId);
}

export async function appState(id: string, user: Pick<LivelyUser, "userId" | "scopes" | "toolCeiling">,
  attached: boolean, selection: AssetSelection, row?: Pick<Stored, 'appId' | 'selection' | 'applied'>): Promise<SessionAppState> {
  const none = (state: SessionAppState["state"]): SessionAppState => ({ id, state, tools: [], version: null, source: null });
  const [app] = await appInstallations([id]);
  if (!app || !canSeeApp(app, user)) return none("hidden");
  if (!attached || (row && !matchesInstallation(row, app))) return none("detached");
  if (app.status !== "active" || !app.enabled) return none("disabled");
  const grant = await getActiveGrant(id, user.userId);
  if (!grant) return none("revoked");
  const shown = (await viewAppFor(app, user)).app;
  const source = (shown.source as { kind?: unknown } | null)?.kind;
  const limits = [grant.tools, selection.tools, user.toolCeiling].filter((v): v is readonly string[] => !!v);
  const tools = [...new Set(limits.flat())].filter(name => limits.every(limit => toolAllowed(limit, name)));
  return { id, state: "connected", version: shown.version, source: typeof source === "string" ? source : null, tools };
}

/** 담당의 안내와 스킬 원문 읽기에 똑같은 선택을 적용한다. null은 미지정 대화다. */
export async function selectedSessionSkillIds(sessionId: string, memberId: string, agentKey: string | null): Promise<Set<string> | null> {
  const row = await getStored(sessionId);
  if (!row || row.selection.skills === undefined) return null;
  if (row.ended || row.applied.agentHandoff || row.memberId !== memberId || row.agentKey !== agentKey
    || (await getMember(memberId))?.state !== "active" || !await stillOwned(row))
    return new Set();
  const active = liveAssets(row, await allowedAssets(row));
  return new Set(active.filter(a => a.kind === "skill" &&
    (a.source === "workspace" || (agentKey && a.source === "agent:" + agentKey))).map(a => a.id));
}

/** 내 세션에서 실제로 쓸 수 있는 항목을 읽는다. 초대받은 사람에게 주인의 선택·설정을 공개하지 않는다. */
export async function sessionAssetsFor(user: LivelyUser, sessionId: string) {
  const credential = user.sessionCredential;
  if (credential && (credential.workspaceId !== workspace() || credential.sessionId !== sessionId)) throw denied();
  if (user.appId || user.run) return null;
  const row = user.userId ? await conversationRow(sessionId, user.userId) : null;
  if (!row || user.userId !== row.memberId || row.plain && !supportsSessionIsolation(row.harness)) return null;
  const member = await getMember(row.memberId);
  if (member?.state !== "active" || !await stillOwned(row)) return null;
  return currentAssets(row,user);
}

async function currentAssets(row: Stored,user: LivelyUser) {
  const sessionId=row.sessionId;
  const attached = new Set((await listAttachedApps(sessionId)).map(a => a.app_id));
  const off = row.appId ? [] : await listProductsOff(sessionId);
  const ids = row.appId ? [row.appId] : row.selection.apps ?? [...attached];
  const states = await Promise.all(ids.map(id => appState(id, user, attached.has(id) || id === row.appId, row.selection, row)));
  const apps = states.filter(a => a.state !== "hidden");
  const visible = (a: SessionAsset) => !a.source.startsWith("app:") || apps.some(app => a.source === "app:" + app.id);
  const available = await allowedAssets(row);
  const { catalog } = available;
  const active = row.ended ? [] : liveAssets(row, available);
  const plain = nothingChosen(row);
  // 고른 것이 없으면 지금의 훅이 곧 이 대화의 훅이다. 실행 도구가 받지 못하는 것만 따로 보인다.
  const excluded = plain ? catalog.filter(a => a.kind === "hook" && !active.some(b => sameItem(a, b))).map(a => ({ ...a, reason: "unsupported" as const }))
    : row.applied.excluded.filter(visible);
  if (!plain) for (const a of row.applied.active) {
    if (visible(a) && !active.includes(a)) excluded.push({ ...a, reason: catalog.some(b => b.source === a.source && a.id === b.id && a.kind === b.kind)
      ? "changed" : "disconnected" });
  }
  const restartRequired = !row.ended && (!!row.applied.restartRequired || (plain ? lostRequired(row, active) : active.length !== row.applied.active.length) ||
    states.some(a => a.state === "detached" && (attached.has(a.id) || a.id === row.appId)));
  return { sessionId, runId: row.runId, revision: row.revision, harness: row.harness, ended: row.ended,
    startAppId: apps.some(a => a.id === row.appId) ? row.appId : null, appsRestricted: row.selection.apps !== undefined,
    ...(row.selection.tools === undefined ? {} : { tools: row.selection.tools }),
    ...(off.length ? { apps_off: PRODUCT_PACKAGES.filter(p => off.includes(p.key)).map(p => ({ id: p.key, title: p.label })) } : {}),
    apps, active: withProvider(active.filter(visible)).map(a => ({ ...a, label: currentLabel(a, available) })), excluded: withProvider(excluded), restartRequired };
}

// 구간을 열 때도 실행 중인 세션과 같은 원본·연결·권한을 다시 검사한다.
// 앞 구간에서 쓴 파일을 보관한 채 훅이나 앱만 해제했을 수 있다.
export async function observedAssetCounts(row:Stored) {
  const member=await getMember(row.memberId);
  if(row.ended || member?.state!=="active" || !await stillOwned(row)) return;
  const user:LivelyUser={userId:row.memberId,scopes:member.scopes,grants:memberGrants(member),
    projects:[],email:member.email ?? "",tokenSource:"db"};
  const {apps,active}=await currentAssets(row,user);
  let tools:number|undefined;
  if (row.selection.tools?.length===0) tools=0;
  else if (row.selection.tools!==undefined) {
    const {sessionToolCatalog}=await import("../capabilities/operation-catalog.js");
    const [catalog,policy]=await Promise.all([
      sessionToolCatalog(user,false,row.selection.apps),boundTools(row,user,row.appId),
    ]);
    tools=catalog.filter(t=>policy.check(t.name,t.app).allowed).length;
  }
  return {apps:apps.filter(a=>a.state==="connected").length,skills:active.filter(a=>a.kind==="skill").length,
    hooks:active.filter(a=>a.kind==="hook").length,commands:active.filter(a=>a.kind==="command").length,
    subagents:active.filter(a=>a.kind==="subagent").length,...(tools===undefined ? {} : {tools})};
}
