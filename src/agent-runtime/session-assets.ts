// 세션을 여는 서버가 확정한 선택만 저장한다. 원본과 권한은 전달할 때 다시 읽는다.
import type { LivelyUser } from "../context.js";
import { boundTenantId, itemsPool, withTx } from "../db/client.js";
import { SINGLE_TENANT_ID } from "../db/tenant-column.js";
import { HttpError } from "../http-error.js";
import { effectiveHooks, isSeedHook } from "../org/delivery/seed-hook-lock.js";
import { sha256 } from "../org/store/audit.js";
import { listEnabledHooks, type OrgHook } from "../org/store/hooks.js";
import { listEnabledAssets, type OrgHarnessAsset } from "../org/store/harness-assets.js";
import { rulesFor, ruleKey } from "../org/store/harness-rules.js";
import { getActiveGrant, getApp, getAppsByIds, listActiveGrants } from "../org/store/apps.js";
import { getMember } from "../org/store/members.js";
import { verifyDbToken } from "../org/store/tokens.js";
import { canSeeApp, listsAppFor, isEmptyDraftApp } from "../apps/visibility.js";
import { toolAllowed } from "../apps/grant.js";
import { appPluginManifest, APP_PLUGIN_MANIFEST_REL, assetDiskPath, assertOrigNameSafe,
  composeAssetFile, splitLeadingFrontmatter, type PreparedAppAsset } from "../apps/session-assets.js";
import { subagentTools } from "../v6/record/run-kit.js";
import { viewAppFor } from "../apps/app-view.js";
import { listAttachedApps, sessionOwnerStrict } from "../apps/session-apps.js";
import type { LaunchPlan } from "./launch-plan.js";
import {
  chooseSessionAssets, checkSessionBinding, inheritedSessionAssets, sameSessionAsset, supportsSessionAsset, type AssetSelection, type SessionAsset, type SessionAssetChoice,
  type SessionAssetScope, type SessionBinding,
} from "./session-asset-plan.js";

const workspace = () => boundTenantId() ?? SINGLE_TENANT_ID;
const denied = () => new HttpError(403, "이 대화의 실행 정보와 설정이 맞지 않습니다. 대화를 다시 시작해 주세요.");
const absentTable = (e: unknown) => (e as { code?: string })?.code === "42P01";
const fields = ["hooks", "guards", "skills", "subagents", "commands", "apps", "tools"] as const;
interface Stored extends SessionBinding {
  selection: AssetSelection;
  applied: SessionAssetChoice & { apps?: SessionAppState[] };
  agentKey: string | null;
  appId: string | null;
  ended: boolean;
}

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

async function getStored(sessionId: string): Promise<Stored | null> {
  try {
    const { rows } = await itemsPool.query<Stored>(`
      SELECT tenant_id::text AS "workspaceId", session_id AS "sessionId", member_id AS "memberId", run_id AS "runId",
        revision, harness, agent_key AS "agentKey", app_id AS "appId", selection, applied, ended_at IS NOT NULL AS ended
        FROM org_session_assets WHERE session_id=$1 AND tenant_id=$2`, [sessionId, workspace()]);
    return rows[0] ?? null;
  } catch (e) {
    if (absentTable(e)) return null;   // 이전 판에서 시작한 일반 대화
    throw e;
  }
}

async function allowedAssets(input: Pick<Stored, "memberId" | "agentKey" | "harness" | "selection"> & { sessionId?: string }) {
  const { memberId, harness, selection } = input;
  // 담당 변경·은퇴 후에는 이전 담당의 전용 원본을 다시 읽지 않는다.
  // 새 담당의 원본은 최초 선택한 출처·판과 일치하는 경우에만 liveAssets에서 통과한다.
  const agentKey = input.sessionId
    ? await (await import("./session-ledger.js")).conversationAgent(input.sessionId, memberId)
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
    const combined = await runAssetsOf(agentKey, memberId);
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
      if ((await appState(id, { userId: memberId, scopes: member.scopes }, attached.has(id), selection)).state === "connected")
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
  const describe = (item: OrgHook | OrgHarnessAsset): SessionAsset => {
    const kind = "event" in item ? "hook" : item.kind;
    return {
      kind, id: item.id, version: String(item.version) + ":" + (item.content_hash ?? ""), harness: item.harness,
      source: "event" in item && item.app_id ? `app:${item.app_id}` : item.agent_key ? `agent:${item.agent_key}`
        : kind !== "hook" && components.has(item.id) ? `app:${components.get(item.id)!.app_id}` : "workspace",
      ...("event" in item && item.app_id ? { approved: true } : {}),
      ...(rules.get(ruleKey(kind, item.id)) === "require" || agentRules?.get(ruleKey(kind, item.id)) === "require" ? { required: true } : {}),
      ...("event" in item ? { event: item.event } : item.paired_hook_id ? { pairedHook: item.paired_hook_id } : {}),
    };
  };
  return { hooks: activeHooks, files, components, catalog: [...activeHooks.map(describe), ...files.map(describe)] };
}


const scopeOf = (row: Stored): SessionAssetScope => ({
  sessionId: row.sessionId, runId: row.runId, revision: row.revision,
  requiredEvents: [...new Set(row.applied.active.flatMap(a => a.required && a.event ? [a.event] : []))],
  requiredHooks: row.applied.active.filter(a => a.kind === "hook" && a.required).map(a => a.id),
});

// 파일 본문은 이 요청의 노드에만 보낸다. 기록·자격 파일·환경 변수에는 이름과 판만 남긴다.
type Available = Awaited<ReturnType<typeof allowedAssets>>;
function currentLabel(a: SessionAsset, available: Available) {
  const item = a.kind === "hook" ? available.hooks.find(h => h.id === a.id)
    : available.files.find(f => f.id === a.id && f.kind === a.kind);
  return item?.label || (a.kind !== "hook" && available.components.get(a.id)?.orig_name) || a.id;
}
function liveAssets(row: Stored, available: Available) {
  const active = row.applied.active.filter(a => available.catalog.some(b => sameSessionAsset(a, b)));
  const hooks = new Set(active.filter(a => a.kind === "hook").map(a => a.id));
  return active.filter(a => !a.pairedHook || hooks.has(a.pairedHook));
}

function prepared(row: Stored, available: Available): SessionAssetScope {
  const scope = scopeOf(row);
  const active = liveAssets(row, available);
  if (row.applied.active.some(a => a.required && !active.includes(a))) throw denied();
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
  const grants = await listActiveGrants(user.userId);
  const visible = (await getAppsByIds(grants.map(g => g.app_id))).filter(a =>
    a.enabled && a.status === "active" && listsAppFor(a, user) && !isEmptyDraftApp(a));
  const apps = await Promise.all(visible.map(async a => {
    const shown = (await viewAppFor(a, user)).app;
    const source = (shown.source as { kind?: unknown } | null)?.kind;
    return { id: a.id, title: shown.title || a.id, source: typeof source === "string" ? source : null, version: shown.version };
  }));
  const selection = { apps: apps.map(a => a.id), skills: [], subagents: [], commands: [] };
  const available = await allowedAssets({ memberId: user.userId, agentKey, harness, selection });
  const assets = available.catalog.map(a => ({ ...a, label: currentLabel(a, available),
    required: !!a.required, supported: supportsSessionAsset(a, harness) }));
  return { harness, assets, apps };
}

export interface PrepareAssets {
  plan: LaunchPlan;
  runId: string;
  memberId: string;
  harness: string;
  preissued: { id: string; hookToken: string | null; mcpToken: string | null };
  appId?: string | null;
  isolated?: boolean;
}

/** 시작 전 확정. 선택이 비어 있는 일반 대화·기존 전용 앱 세션에는 기존 경로가 그대로 적용된다. */
export async function prepareSessionAssets(input: PrepareAssets): Promise<SessionAssetScope | undefined> {
  return applySessionAssets(input);
}

interface Handoff {
  previousId: string;
  row: Stored | null;
  apps: string[];
}

/** 전환은 원래 대화를 종료하지 않는다. 새 신원으로 확인한 출처·판과 앱만 별도로 연결한다. */
export async function handoffSessionAssets(input: PrepareAssets & { previousId: string }): Promise<SessionAssetScope | undefined> {
  const { previousId, memberId, preissued } = input;
  if (!previousId || !memberId || previousId === preissued.id || (await sessionOwnerStrict(previousId)) !== memberId) throw denied();
  const original = await (await import("../sessions/session-state.js")).getSessionState(previousId);
  const row = await getStored(previousId);
  if ((original?.app_id ?? null) !== (input.appId ?? null) || row &&
    (row.ended || row.memberId !== memberId || row.appId !== (input.appId ?? null))) throw denied();
  const member = await getMember(memberId);
  if (member?.state !== "active") throw denied();
  const apps: string[] = [];
  if (!input.appId) {
    for (const attached of await listAttachedApps(previousId)) {
      if (attached.member_id !== memberId || row?.selection.apps && !row.selection.apps.includes(attached.app_id)) continue;
      const app = await appState(attached.app_id, { userId: memberId, scopes: member.scopes }, true, row?.selection ?? {});
      if (app.state === "connected") apps.push(app.id);
    }
  } else if (row?.selection.apps?.includes(input.appId)) apps.push(input.appId);
  return applySessionAssets(input, { previousId, row, apps });
}

async function applySessionAssets(input: PrepareAssets, from?: Handoff): Promise<SessionAssetScope | undefined> {
  const { plan, memberId, runId, preissued, harness, appId } = input;
  let selection = selectionOf(plan);
  const old = from?.row;
  if (from) {
    if (selection.apps?.some(id => !from.apps.includes(id))) throw denied();
    if (old?.selection.apps !== undefined) selection.apps ??= from.apps;
    const ceiling = old?.selection.tools;
    if (ceiling) {
      if (selection.tools?.some(name => !toolAllowed(ceiling, name))) throw denied();
      selection.tools ??= ceiling;
    }
  }
  if (!Object.keys(selection).length && !old && !from?.apps.length) return undefined;
  if (!runId || !plan.revision || plan.workspaceId !== workspace() || plan.sessionId !== preissued.id || !memberId) throw denied();
  // 전용 앱의 사전 동의·도구 상한을 일반 대화의 선택으로 넓히지 않는다.
  if (appId && (selection.apps?.some(id => id !== appId) || selection.hooks?.length || selection.guards?.length
    || selection.skills?.length || selection.subagents?.length || selection.commands?.length)) throw denied();
  const member = await getMember(memberId);
  if (member?.state !== "active") throw denied();
  for (const purpose of ["hook", "mcp"] as const) {
    const token = purpose === "hook" ? preissued.hookToken : preissued.mcpToken;
    const user = token && await verifyDbToken(token);
    if (!user || user.userId !== memberId || user.sessionCredential?.workspaceId !== workspace()
      || user.sessionCredential.sessionId !== plan.sessionId || user.sessionCredential.purpose !== purpose) throw denied();
  }
  const agentKey = plan.agentKey;
  const inspect = { ...selection };
  if (old) for (const key of ["skills", "subagents", "commands"] as const) {
    if (old.selection[key] !== undefined) inspect[key] ??= [];
  }
  const available = await allowedAssets({ memberId, agentKey, harness, selection: inspect });
  const visible = old ? liveAssets(old, await allowedAssets(old)) : [];
  let applied: Stored["applied"];
  try {
    if (old) {
      ({ selection, applied } = inheritedSessionAssets({ previous: { selection: old.selection, active: old.applied.active },
        visible, requested: selection, catalog: available.catalog, harness }));
    } else applied = chooseSessionAssets({ catalog: available.catalog, harness, selection });
  }
  catch (e) {
    throw new HttpError(400, e instanceof Error ? e.message : "이 대화에서 선택한 항목을 확인해 주세요.");
  }
  const row: Stored = { workspaceId: plan.workspaceId, sessionId: plan.sessionId, memberId, runId, revision: plan.revision,
    harness, agentKey, appId: appId ?? null, selection, applied, ended: false };
  const apps = selection.apps ?? from?.apps ?? [];
  applied.apps = await Promise.all(apps.map(id => appState(id, { userId: memberId, scopes: member.scopes }, true, selection)));
  if (applied.apps.some(a => a.state !== "connected")) throw denied();
  const scope = prepared(row, available);
  await withTx(async db => {
    if (old) {
      const live = await db.query(`SELECT 1 FROM org_session_assets WHERE tenant_id=$1 AND session_id=$2
        AND member_id=$3 AND revision=$4 AND run_id=$5 AND ended_at IS NULL FOR SHARE`,
      [workspace(), old.sessionId, memberId, old.revision, old.runId]);
      if (!live.rowCount) throw denied();
    }
    const stored = await db.query(`INSERT INTO org_session_assets
      (session_id,member_id,run_id,revision,harness,agent_key,app_id,selection,applied)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT (tenant_id,session_id) DO UPDATE SET run_id=EXCLUDED.run_id, revision=EXCLUDED.revision,
        harness=EXCLUDED.harness, agent_key=EXCLUDED.agent_key, app_id=EXCLUDED.app_id, selection=EXCLUDED.selection,
        applied=EXCLUDED.applied, started_at=now(), ended_at=NULL
        WHERE org_session_assets.member_id=EXCLUDED.member_id AND org_session_assets.ended_at IS NOT NULL
      RETURNING session_id`, [row.sessionId, memberId, runId, row.revision, harness, agentKey, row.appId, selection, applied]);
    if (!stored.rowCount) throw denied();
    // 사람이 뗀 것은 다시 붙이지 않는다. 전용 앱은 자기 토큰만 사용한다.
    if (!appId && from && apps.length) {
      // 전환을 검사하는 동안 뗀 앱을 다시 붙이지 않는다. 원래 붙인 사람과 연결 시각을 유지한다.
      const carried = await db.query(`INSERT INTO org_session_app(session_id,app_id,member_id,attached_at)
        SELECT $1,s.app_id,s.member_id,s.attached_at FROM org_session_app s
          JOIN org_app a ON a.tenant_id=s.tenant_id AND a.id=s.app_id AND a.enabled AND a.status='active'
          JOIN org_app_grant g ON g.tenant_id=s.tenant_id AND g.app_id=s.app_id AND g.member_id=s.member_id AND g.revoked_at IS NULL
         WHERE s.tenant_id=$2 AND s.session_id=$3 AND s.member_id=$4 AND s.app_id=ANY($5::text[]) AND s.detached_at IS NULL
        ON CONFLICT (tenant_id,session_id,app_id) DO NOTHING`, [row.sessionId, workspace(), from.previousId, memberId, apps]);
      if (carried.rowCount !== apps.length) throw denied();
    } else if (!appId) for (const id of apps) await db.query(
      `INSERT INTO org_session_app(session_id, app_id, member_id) VALUES ($1,$2,$3)
       ON CONFLICT (tenant_id,session_id,app_id) DO NOTHING`, [row.sessionId, id, memberId]);
  });
  return scope;
}

export async function endSessionAssets(sessionId: string, runId?: string): Promise<void> {
  try {
    await itemsPool.query(`UPDATE org_session_assets SET ended_at=now() WHERE session_id=$1 AND tenant_id=$2
      AND ($3::text IS NULL OR run_id=$3) AND ended_at IS NULL`, [sessionId, workspace(), runId ?? null]);
  } catch (e) { if (!absentTable(e)) throw e; }
}

export async function resumeSessionAssets(sessionId: string, memberId: string, harness: string,
  targetId = sessionId, supported = true): Promise<SessionAssetScope | undefined> {
  const row = await getStored(sessionId);
  if (!row) return undefined;
  if (!supported) throw new HttpError(409, "이 컴퓨터의 라이블리를 업데이트해야 대화별 실행 설정을 복원할 수 있습니다.");
  if (!targetId || row.memberId !== memberId || row.harness !== harness) throw denied();
  const member = await getMember(memberId);
  if (member?.state !== "active") throw denied();
  const scope = prepared(row, await allowedAssets(row));
  if (targetId !== sessionId) {
    // 원래 자리가 살아 있는지 불확실할 때 복원은 새 번호를 쓴다. 이전 입력을 조회해 고른 뒤
    // 설정과 상한만 옮긴다. 현재 붙은 앱의 승계는 기존 carrySessionApps가 담당한다.
    const runId = "session:" + targetId;
    const inserted = await itemsPool.query(`INSERT INTO org_session_assets
      (session_id,member_id,run_id,revision,harness,agent_key,app_id,selection,applied)
      SELECT $5,member_id,$6,revision,harness,agent_key,app_id,selection,applied FROM org_session_assets
      WHERE tenant_id=$1 AND session_id=$2 AND member_id=$3 AND revision=$4 AND run_id=$7
      ON CONFLICT (tenant_id,session_id) DO NOTHING`, [workspace(), sessionId, memberId, row.revision, targetId, runId, row.runId]);
    if (!inserted.rowCount) throw denied();
    return { ...scope, sessionId: targetId, runId };
  }
  const updated = await itemsPool.query(`UPDATE org_session_assets SET ended_at=NULL WHERE session_id=$1 AND tenant_id=$2 AND member_id=$3
      AND run_id=$4 AND revision=$5`, [sessionId, workspace(), memberId, row.runId, row.revision]);
  if (!updated.rowCount) throw denied();
  return scope;
}

/** 헤더 하나만으로 다른 대화의 설정을 적용하지 않는다. 스코프가 없는 직접 실행은 종전 목록을 받는다. */
export async function sessionHooks(
  user: LivelyUser, claim: { sessionId?: string; runId?: string; revision?: string; harness?: string },
): Promise<{ hooks: OrgHook[]; scope: SessionAssetScope } | null> {
  const credential = user.sessionCredential;
  const explicit = claim.runId !== undefined || claim.revision !== undefined;
  if (!credential) {
    if (explicit) throw denied();
    return null;
  }
  const row = await getStored(credential.sessionId);
  if (!row) {
    if (explicit) throw denied();
    return null;
  }
  const received = { memberId: user.userId, workspaceId: credential.workspaceId, sessionId: claim.sessionId ?? "",
    runId: claim.runId ?? "", revision: claim.revision ?? "", harness: claim.harness || "claude" };
  if (credential.purpose !== "hook" || row.ended || !checkSessionBinding(row, received)) throw denied();
  const available = await allowedAssets(row);
  const active = liveAssets(row, available);
  if (row.applied.active.some(a => a.required && !active.includes(a))) throw denied();
  const accepted = new Set(active.filter(a => a.kind === "hook").map(a => a.id));
  const scope = scopeOf(row);
  if (row.harness === "codex") scope.skills = active.filter(a => a.kind === "skill").map(a => {
    const component = available.components.get(a.id);
    return assertOrigNameSafe(component?.app_id ?? "lively", component?.orig_name ?? a.id);
  });
  return { hooks: available.hooks.filter(h => accepted.has(h.id)), scope };
}

/** 동적 도구 목록 한 번 또는 호출 한 번의 판정이다. 연결 해제·동의 회수를 반영하도록 다음 요청에서 다시 만든다. */
export async function sessionToolFilter(user: LivelyUser): Promise<(name: string, appId?: string) => boolean> {
  const credential = user.sessionCredential;
  const legacy = (_name: string, id?: string) => !user.appId || user.appId === id;
  const reject = () => false;
  if (!credential) return legacy;
  if (credential.purpose !== "mcp" || credential.workspaceId !== workspace() || !user.userId) return reject;
  const row = await getStored(credential.sessionId);
  if (!row) return legacy;
  if (row.ended || row.memberId !== user.userId || row.appId && user.appId && row.appId !== user.appId) return reject;
  const member = await getMember(row.memberId);
  if (member?.state !== "active" || (await sessionOwnerStrict(row.sessionId)) !== row.memberId) return reject;
  const dedicated = user.appId ?? row.appId;
  const tool = (name: string) => !row.selection.tools || toolAllowed(row.selection.tools, name);
  // 스킬·훅만 고른 대화에서는 기존 앱 목록의 별도 권한 판정을 유지한다.
  if (!dedicated && row.selection.apps === undefined) return tool;
  const attached = dedicated ? [dedicated] : (await listAttachedApps(row.sessionId)).map(item => item.app_id);
  const ids = attached.filter(id => !row.selection.apps || row.selection.apps.includes(id));
  const allowed = new Set<string>();
  if (ids.length) {
    const [apps, grants] = await Promise.all([getAppsByIds(ids), listActiveGrants(row.memberId)]);
    const approved = new Set(grants.map(grant => grant.app_id));
    for (const app of apps) {
      if (approved.has(app.id) && app.enabled && app.status === "active" && canSeeApp(app, user)) allowed.add(app.id);
    }
  }
  return (name, id) => tool(name) && (id === undefined ? !dedicated : allowed.has(id));
}

/** 실제 데이터 도구와 연결 변경 시 재검사한다. 연결 여부·현재 동의는 기존 각 도구도 매번 검사한다. */
export async function requireSessionAssetAccess(
  user: LivelyUser, sessionId: string, appId?: string, tool?: string,
): Promise<void> {
  const credential = user.sessionCredential;
  if (!credential) return;
  if (credential.sessionId !== sessionId || credential.workspaceId !== workspace()) throw denied();
  const row = await getStored(sessionId);
  if (!row) return;
  if (row.ended || row.memberId !== user.userId || (appId && row.appId && row.appId !== appId)
    || (appId && row.selection.apps && !row.selection.apps.includes(appId))
    || (tool && row.selection.tools && !toolAllowed(row.selection.tools, tool))) throw denied();
}

export interface SessionAppState {
  id: string;
  version: string | null;
  source: string | null;
  tools: string[];
  state: "connected" | "revoked" | "disabled" | "hidden" | "detached";
}

async function appState(id: string, user: Pick<LivelyUser, "userId" | "scopes" | "toolCeiling">,
  attached: boolean, selection: AssetSelection): Promise<SessionAppState> {
  const none = (state: SessionAppState["state"]): SessionAppState => ({ id, state, tools: [], version: null, source: null });
  const app = await getApp(id);
  if (!app || !canSeeApp(app, user)) return none("hidden");
  if (!attached) return none("detached");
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
  if (row.ended || row.memberId !== memberId || row.agentKey !== agentKey
    || (await getMember(memberId))?.state !== "active" || (await sessionOwnerStrict(sessionId)) !== row.memberId)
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
  const row = await getStored(sessionId);
  if (!row || !user.userId || user.userId !== row.memberId) return null;
  const member = await getMember(row.memberId);
  if (member?.state !== "active" || (await sessionOwnerStrict(sessionId)) !== row.memberId) return null;
  const attached = new Set((await listAttachedApps(sessionId)).map(a => a.app_id));
  const ids = row.appId ? [row.appId] : row.selection.apps ?? [...attached];
  const states = await Promise.all(ids.map(id => appState(id, user, attached.has(id) || id === row.appId, row.selection)));
  const apps = states.filter(a => a.state !== "hidden");
  const visible = (a: SessionAsset) => !a.source.startsWith("app:") || apps.some(app => a.source === "app:" + app.id);
  const available = await allowedAssets(row);
  const { catalog } = available;
  const active = row.ended ? [] : liveAssets(row, available);
  const excluded = row.applied.excluded.filter(visible);
  for (const a of row.applied.active) {
    if (visible(a) && !active.includes(a)) excluded.push({ ...a, reason: catalog.some(b => b.source === a.source && a.id === b.id && a.kind === b.kind)
      ? "changed" : "disconnected" });
  }
  const restartRequired = !row.ended && active.length !== row.applied.active.length;
  return { sessionId, runId: row.runId, revision: row.revision, harness: row.harness, ended: row.ended,
    startAppId: apps.some(a => a.id === row.appId) ? row.appId : null, appsRestricted: row.selection.apps !== undefined,
    apps, active: active.filter(visible).map(a => ({ ...a, label: currentLabel(a, available) })), excluded, restartRequired };
}
