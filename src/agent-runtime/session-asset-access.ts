// 대화가 선택한 앱·도구 범위를 읽는다. 목록, 파일, 호출에서 같은 상태를 확인한다.
import type { LivelyUser } from "../context.js";
import { boundTenantId, itemsPool, type Db } from "../db/client.js";
import { SINGLE_TENANT_ID } from "../db/tenant-column.js";
import { HttpError } from "../http-error.js";
import { appInstallations, listActiveGrants } from "../org/store/apps.js";
import { getMember } from "../org/store/members.js";
import { SESSION_HOOK_END_GRACE_SEC } from "../org/store/tokens.js";
import { canSeeApp } from "../apps/visibility.js";
import { productToolOwner } from "../apps/provider.js";
import { productChoices } from "../apps/product-choices.js";
import { PRODUCT_KEYS } from "../apps/product-keys.js";
import { toolRulesOf } from "../org/store/harness-rules.js";
import { toolAllowed } from "../apps/grant.js";
import { sessionOwnerStrict } from "../apps/session-apps.js";
import { supportsSessionIsolation, type AssetSelection, type SessionAssetChoice, type SessionBinding } from "./session-asset-plan.js";

export const workspace = () => boundTenantId() ?? SINGLE_TENANT_ID;
export const denied = () => new HttpError(403, "이 대화의 실행 정보와 설정이 맞지 않습니다. 대화를 다시 시작해 주세요.");
export const absentTable = (e: unknown) => (e as { code?: string })?.code === "42P01";
import type { AgentHandoff } from "./session-agent-handoff.js";
export interface Stored extends SessionBinding {
  selection: AssetSelection;
  applied: SessionAssetChoice & { apps?: SessionAppState[]; installations?: Record<string,string>; fileKeys?: string[]; endOwnerVerified?: boolean; restartRequired?:boolean; liveSelection?:boolean;
    agentHandoff?: AgentHandoff; agentBoundary?: true;
    /** 이 대화를 맡은 담당이 쉬거나 요청을 받을 수 없어 담당 없이 고른 설정이다. 담당은 바뀌지 않았고, 돌아오면 이어서 맡는다. */
    heldBy?: string };
  agentKey: string | null;
  appId: string | null;
  ended: boolean;
  secondsSinceEnd?: number | null;
  /** 저장한 설정이 없는 대화다. 세션 상태로 그때그때 만들고 표에는 남기지 않는다. */
  plain?: true;
  /** 저장한 설정이 없는 대화를 지금 맡아 일할 수 있는 담당. 이 행을 만들 때 확인했으므로 같은 요청에서 다시 묻지 않는다. */
  usableAgent?: string | null;
}
export interface SessionAppState {
  id: string;
  version: string | null;
  source: string | null;
  tools: string[];
  state: "connected" | "revoked" | "disabled" | "hidden" | "detached";
}

export async function getStored(sessionId: string, db: Db = itemsPool): Promise<Stored | null> {
  try {
    const { rows } = await db.query<Stored>(`
      SELECT tenant_id::text AS "workspaceId", session_id AS "sessionId", member_id AS "memberId", run_id AS "runId",
        revision, harness, agent_key AS "agentKey", app_id AS "appId", selection, applied, ended_at IS NOT NULL AS ended,
        extract(epoch FROM clock_timestamp()-ended_at)::double precision AS "secondsSinceEnd"
        FROM org_session_assets WHERE session_id=$1 AND tenant_id=$2`, [sessionId, workspace()]);
    return rows[0] ?? null;
  } catch (e) {
    if (db === itemsPool && absentTable(e)) return null;   // 이전 판에서 시작한 일반 대화
    throw e;
  }
}

/** 이 대화에서 따로 고른 것이 없다. 앱 전용 대화는 그 앱이 범위를 정한다. */
export const nothingChosen = (row: Pick<Stored, "appId" | "selection">): boolean => !row.appId && !Object.keys(row.selection).length;

/** 고른 것이 없는 대화에는 설정을 저장하지 않는다. 연 사람과 하네스를 세션 상태에서 읽어 지금의 권한으로 판정한다.
 * 노드는 대화를 띄운 뒤에 상태를 적으므로, 그 전에 온 첫 요청은 띄우기 전에 남긴 기록으로 확인한다.
 * 끝난 대화는 past일 때만 읽는다. 끝난 뒤에 온 요청에도 이 대화에서 끈 앱과 담당에서 뺀 앱을 그대로 막는다. */
export async function plainRow(sessionId: string, memberId: string,
  { harness, past = false }: { harness?: string; past?: boolean } = {}): Promise<Stored | null> {
  const { rows: [at] } = await itemsPool.query<{ harness: string | null; usable: boolean; open: boolean }>(`
    SELECT s.harness, s.owner=$3 AND s.app_id IS NULL AND coalesce(s.kind,'human') IN ('human','auxiliary') AS usable,
        s.superseded_by IS NULL AND s.exited_at IS NULL AS open
      FROM org_session_state s WHERE s.tenant_id=$1 AND s.id=$2
    UNION ALL
    SELECT NULL, e.owner=$3 AND e.app_id IS NULL AND e.purpose='conversation', e.continued_by IS NULL
      FROM session_entry e WHERE e.tenant_id=$1 AND e.session_id=$2
       AND NOT EXISTS (SELECT 1 FROM org_session_state s WHERE s.tenant_id=$1 AND s.id=$2)`, [workspace(), sessionId, memberId]);
  const tool = at?.harness || harness || "claude";
  if (!at?.usable || !past && !at.open || tool === "shell") return null;
  // 담당이 쉬어도 그 담당에서 뺀 앱은 계속 뺀다.
  const { key, usable } = await (await import("../v6/record/session-agent.js")).sessionAgentState(sessionId, memberId);
  return { plain: true, workspaceId: workspace(), sessionId, memberId, runId: "session:" + sessionId, revision: "0", harness: tool,
    agentKey: key, usableAgent: usable ? key : null, appId: null, selection: {},
    applied: { active: [], excluded: [], liveSelection: true }, ended: false };
}
/** 이 대화에 지금 적용하는 설정. 저장한 것이 없으면 세션 상태로 만든다. */
export const conversationRow = async (sessionId: string, memberId: string): Promise<Stored | null> =>
  await getStored(sessionId) ?? await plainRow(sessionId, memberId);

/** 대화의 주인이 지금도 설정을 저장한 그 사람인가. 저장하지 않은 대화는 읽을 때 확인했다. */
export async function stillOwned(row: Stored): Promise<boolean> {
  if (row.plain) return true;
  const owner = await sessionOwnerStrict(row.sessionId) ?? (await itemsPool.query<{ owner: string }>(
    "SELECT owner FROM session_entry WHERE tenant_id=$1 AND session_id=$2", [workspace(), row.sessionId])).rows[0]?.owner;
  return owner === row.memberId;
}

/** 이 대화가 구성원의 공용 로그인으로 도는가. 대화별 자격을 쓰기 전에 연 중앙의 대화가 그렇다.
 * 서버가 어느 대화의 요청인지 알 수 없으므로 바꾼 설정은 다시 열어야 적용된다. 종료를 보고할 번호가 있으면 열 때 자격의 종류도 함께 적었다. */
export async function sharesLogin(sessionId: string): Promise<boolean> {
  return (await itemsPool.query(`SELECT 1 FROM org_session_state WHERE tenant_id=$1 AND id=$2
    AND CASE WHEN end_note ? 'reportId' THEN end_note @> '{"reportShared":true}' ELSE node_id IS NULL END`, [workspace(), sessionId])).rows.length > 0;
}

/** 이 대화에서만 기본 앱을 끌 수 있는가. 서버가 어느 대화의 요청인지 알아야 막을 수 있다. */
export async function appsSeparable(sessionId: string): Promise<boolean> {
  if (await getStored(sessionId)) return true;
  const owner = await sessionOwnerStrict(sessionId), row = owner ? await plainRow(sessionId, owner) : null;
  return !!row && supportsSessionIsolation(row.harness) && !await sharesLogin(sessionId);
}

// 보관은 세션 상태를 남기고, 명시 종료는 상태까지 지운다. 종료 시 서버가 확인한 소유자,
// 이 실행에 발급했다가 유예로 돌린 자격과 현재 소유자가 모두 맞을 때만 마지막 녹취를 허용한다.
export async function canReadSessionEnd(row: Stored, user: LivelyUser): Promise<boolean> {
  const credential = user.sessionCredential;
  if (!row.ended || !row.runId || !row.revision || row.applied.endOwnerVerified !== true ||
      row.secondsSinceEnd == null || !(row.secondsSinceEnd >= 0 && row.secondsSinceEnd < SESSION_HOOK_END_GRACE_SEC) ||
      user.appId || user.appServer || user.run || (user.tokenSource && user.tokenSource !== "db") ||
      user.userId !== row.memberId || credential?.purpose !== "hook" || credential.sessionId !== row.sessionId ||
      credential.workspaceId !== row.workspaceId || row.workspaceId !== workspace()) return false;
  if ((await getMember(row.memberId))?.state !== "active") return false;
  const owner = await sessionOwnerStrict(row.sessionId);
  if (owner != null && owner !== row.memberId) return false;
  // 같은 번호를 다시 열어 자격이 재발급된 경우 이전 실행의 끝을 읽지 못하게 한다.
  // auth_token은 전역 신원 표이므로 웍스는 세션 자격 안의 서버 발급값으로 대조한다.
  const match = await itemsPool.query(`
    SELECT 1 FROM org_session_assets a JOIN auth_token t ON t.member_id=a.member_id AND t.user_id=a.member_id
    WHERE a.tenant_id=$1 AND a.session_id=$2 AND a.member_id=$3 AND a.run_id=$4 AND a.revision=$5
      AND a.applied->'endOwnerVerified'='true'::jsonb
      AND NOT EXISTS (SELECT 1 FROM org_session_state s WHERE s.tenant_id=a.tenant_id AND s.id=a.session_id AND s.owner<>a.member_id)
      AND a.ended_at <= clock_timestamp() AND a.ended_at > clock_timestamp()-($6::int * interval '1 second')
      AND t.revoked_at IS NULL AND t.created_at <= a.ended_at AND t.expires_at > clock_timestamp()
      AND t.expires_at <= a.ended_at + ($6::int * interval '1 second')
      AND to_jsonb(t)->'session_scope' = $7::jsonb
      AND ($8::text IS NULL OR left(t.token_hash,12)=$8)
    LIMIT 1`, [row.workspaceId, row.sessionId, row.memberId, row.runId, row.revision, SESSION_HOOK_END_GRACE_SEC,
      JSON.stringify(credential), user.tokenHashPrefix ?? null]);
  return match.rows.length === 1;
}

// 대화 시작·실행 보고는 훅 자격으로만 호출한다. 업무 도구를 이 목록에 넣지 않는다.
const hookRoutes = new Set([
  "org_runner_hooks", "org_runner_hook_report", "org_preview", "org_runtime_config",
  "me_harness_report", "me_harness_local_pref_plan", "me_local_scope_get",
]);
const hookReaders = new Map<string, readonly string[]>([
  ["session_project_context", [
    "project-agents-inject", "project-auto-bind", "project-bind-nudge", "project-pull",
    "project-pull-tool", "project-pull-turn", "project-push", "project-push-tool", "project-push-turn",
  ]],
  ["session_project_context_applied", ["project-agents-inject"]],
  ["me_connect_turn", ["connect-turn-guard"]],
  ["me_liv_home", ["liv-session-boot"]],
  ["knowledge_recall", ["knowledge-recall"]],
  ["knowledge_recall_result", ["knowledge-recall-deliver", "knowledge-recall-stop"]],
  ["recall_route", ["domain-recall", "domain-recall-action"]],
  ["session_apps", ["session-apps-inject"]],
  ["session_app_instructions_applied", ["session-apps-inject"]],
]);

/** 기존에 담당만 바뀌고 선택 저장이 실패한 대화도 있다. 다른 담당으로 바뀌었거나 직접 고른 담당을 쓸 수 없으면
 * 이전 담당에게 주었던 앱, 도구, 폴더가 지금 담당의 권한으로 바뀌지 않는다. 고른 것이 없는 대화는 담당에게 따로 준 것이 없어 본인 권한으로 이어 간다. */
async function sameSessionAgent(row: Stored): Promise<boolean> {
  if (row.applied.agentHandoff) return false;
  if (nothingChosen(row)) return true;
  const { keepsSessionSelection } = await import("../v6/record/session-agent.js");
  return keepsSessionSelection(row.sessionId, row.memberId, row.agentKey);
}

/** 동적 도구 목록 한 번 또는 호출 한 번의 판정이다. 연결 해제·동의 회수를 반영하도록 다음 요청에서 다시 만든다. */
export async function sessionAccessFilter(
  user: LivelyUser, surface: "mcp" | "rest", requested: string | undefined,
  workspaceHooks: (row: Stored) => Promise<ReadonlySet<string>>,
): Promise<(name: string, appId?: string) => boolean> {
  const credential = user.sessionCredential;
  const legacy = (_name: string, id?: string) => !user.appId || user.appId === id;
  const reject = () => false;
  if (!credential) return legacy;
  const hook = credential.purpose === "hook" && surface === "rest";
  if ((!hook && credential.purpose !== "mcp") || credential.workspaceId !== workspace() || !user.userId) return reject;
  const row = await getStored(credential.sessionId) ?? (user.appId ? null : await plainRow(credential.sessionId, user.userId, { past: true }));
  if (!row) return legacy;
  if (row.memberId !== user.userId || row.appId && user.appId && row.appId !== user.appId) return reject;
  if (row.ended) {
    // sessionHooks가 요청의 실행 번호·판·이벤트와 원래 허용된 제품 훅을 다시 확인한다.
    if (!hook || !await canReadSessionEnd(row, user)) return reject;
    return name => name === "org_runner_hooks";
  }
  const [member, owned, matches] = await Promise.all([getMember(row.memberId), stillOwned(row), sameSessionAgent(row)]);
  if (member?.state !== "active" || !owned || !matches) return reject;
  const dedicated = user.appId ?? row.appId;
  const filter = await boundTools(row, user, dedicated ?? null);
  // 고른 것이 없는 대화는 본인 권한으로 자료를 읽는다. 앱이나 담당 설정에서 막은 자료만 훅을 따로 배정했는지 확인한다.
  const own = hook && !!requested && nothingChosen(row) && filter.check(requested).allowed;
  // 시작·보고 외의 경로는 이 대화에서 지금도 작동하는 공용 훅에만 예외를 준다.
  // 일반 도구 접근과 앱·에이전트 훅은 대화에서 직접 허용한 도구 범위를 그대로 따른다.
  const readers = hook && !own && (!requested || hookReaders.has(requested))
    ? await workspaceHooks(row) : undefined;
  return (name, id) => {
    if (!id && hook) {
      // 구성원의 설정 폴더를 그대로 쓰는 대화는 담당에서 에이전트 앱을 빼도 스킬 목록을 받아 그 폴더를 맞춘다. 폴더를 따로 쓰는 대화는 아래의 보통 판정을 따른다.
      if (hookRoutes.has(name) || name === "org_runner_assets" && (nothingChosen(row) || row.applied.liveSelection)) return true;
      // 훅 자격으로 요청한 자료는 그 훅을 받은 대화만 읽는다. 도구 기본값으로 다시 허용하지 않는다.
      const allowed = hookReaders.get(name);
      if (allowed) return own && name === requested || !!readers && allowed.some(key => readers.has(key));
    }
    return filter.check(name, id).allowed;
  };
}

export type ToolSource = "member"|"session"|"app"|"role"|"none";
export type ToolDecision = {allowed:boolean;source:ToolSource;reason?:string};
const controlTools = new Set(["session_apps","session_app_attach","session_app_detach","session_asset_catalog","session_assets_set",
  "session_agents","session_agent","session_agent_attach","session_agent_detach","session_runs","app_properties"]);

// 같은 규칙을 앱 속성과 실제 호출에 쓴다. 이 함수는 권한을 좁히기만 한다.
// 사용자와 웍스 권한은 바깥 관문에서 별도로 검사한다. 세션의 도구 목록 자체는 동의의 근거가 아니다.
export function toolDecision(scope:{
  tools?:readonly string[]; dedicated?:string|null; explicit:boolean; active:ReadonlySet<string>;
  detached:ReadonlySet<string>; direct:ReadonlySet<string>; denied:ReadonlySet<string>;
  product:(name:string)=>boolean;
},name:string,app?:string):ToolDecision {
  if (scope.tools && !toolAllowed(scope.tools,name))
    return {allowed:false,source:"none",reason:"이 대화에서 선택한 도구가 아닙니다."};
  if (scope.denied.has(name)) return {allowed:false,source:"none",reason:"웍스 설정에서 사용을 제한했습니다."};
  if (app) {
    if (scope.dedicated && scope.dedicated!==app)
      return {allowed:false,source:"none",reason:"다른 앱의 전용 대화입니다."};
    if (scope.active.has(app)) return {allowed:true,source:"app"};
    if (!scope.dedicated && !scope.explicit && !scope.detached.has(app)) return {allowed:true,source:"member"};
    return {allowed:false,source:"none",reason:"앱 연결이나 동의가 해제되었습니다."};
  }
  if (scope.dedicated) return {allowed:false,source:"none",reason:"이 앱의 도구만 쓰는 대화입니다."};
  const owner=productToolOwner(name);
  if (!owner || owner.startsWith("core:") || controlTools.has(name)) return {allowed:true,source:"role"};
  if (!scope.product(name)) return {allowed:false,source:"none",reason:"앱이나 담당 설정에서 사용을 제한했습니다."};
  if (scope.direct.has(name)) return {allowed:true,source:"member",reason:"웍스에서 이 도구를 직접 배정했습니다."};
  if (scope.active.has(owner)) return {allowed:true,source:"app"};
  if (scope.detached.has(owner)) return {allowed:false,source:"none",reason:"이 대화에서 앱 연결을 해제했습니다."};
  // 앱과 별개로 이름까지 지정할 수 있는 기존 기본 도구다. 웍스·담당·연결 회수와 개별 권한 검사가 우선한다.
  // 묶음 선택(*)은 직접 배정이 아니다. 설치 앱 선언은 위에서 반드시 그 앱의 동의를 확인한다.
  if (scope.tools?.includes(name)) return {allowed:true,source:"session",reason:"이 대화에서 도구를 직접 선택했습니다."};
  // 설치 앱을 골랐다고 기본 앱이 빠지지 않는다. 이 대화에서 끈 앱과 담당에서 뺀 앱은 위에서 막는다.
  return {allowed:true,source:scope.tools?"session":"role",reason:"구성원 기본 권한으로 사용할 수 있습니다."};
}

type ConnectionRow=Pick<Stored,"selection"|"memberId"|"sessionId"|"appId"|"applied">;
/** 저장하기 전에 확인할 연결. 고른 앱과 이 대화에서 끌 기본 앱을 저장한 값 대신 본다. */
export interface PreviewConnections { apps?:readonly string[]; off:readonly string[] }
export async function currentConnections(row:ConnectionRow,user:Pick<LivelyUser,"userId"|"scopes">,dedicated:string|null,preview?:PreviewConnections) {
  const linked=dedicated?[dedicated]:preview?.apps;
  const original=await itemsPool.query("SELECT app_id,detached_at IS NULL AS active FROM org_session_app WHERE session_id=$1 AND tenant_id=$2",[row.sessionId,workspace()]);
  const requested=linked??original.rows.filter(r=>r.active).map(r=>String(r.app_id));
  const ids=requested.filter(id=>!row.selection.apps || row.selection.apps.includes(id));
  const active=new Set<string>();
  if (ids.length) {
    const [grants,apps]=await Promise.all([listActiveGrants(row.memberId),appInstallations(ids)]);
    const approved=new Set(grants.map(grant=>grant.app_id));
    for (const app of apps) {
      if (approved.has(app.id) && matchesInstallation(row,app) && app.enabled && app.status==="active" && canSeeApp(app,user)) active.add(app.id);
    }
  }
  const detached=new Set<string>(original.rows.filter(r=>!r.active).map(r=>String(r.app_id)));
  if (preview) {
    for (const id of [...preview.apps??[],...PRODUCT_KEYS]) detached.delete(id);
    for (const id of preview.off) detached.add(id);
  }
  // 앱을 직접 고른 대화에 나중에 화면만 붙인 기본 앱은 고르지 않았다는 이유로 막지 않는다.
  for (const id of requested) if(!active.has(id) && (ids.includes(id) || !PRODUCT_KEYS.includes(id))) detached.add(id);
  return {active,detached};
}

export async function boundTools(row:Stored,user:LivelyUser,dedicated:string|null,preview?:PreviewConnections) {
  // 담당 없이 연 대화에 뒤늦게 기본 담당이 생기면 그 담당에서 뺀 앱도 뺀다.
  const agentKey=row.plain ? row.agentKey
    : row.agentKey ?? await (await import("../v6/record/session-agent.js")).effectiveSessionAgentOf(row.sessionId,row.memberId);
  const [{active,detached},rules,products]=await Promise.all([
    currentConnections(row,user,dedicated,preview),toolRulesOf({member:row.memberId}),productChoices(agentKey),
  ]);
  const policy={ tools:row.selection.tools,dedicated,active,detached,explicit:row.selection.apps!==undefined,
    direct:new Set(rules.on),denied:new Set([...rules.off,...rules.forbid]),product:products.tool };
  return {check:(name:string,id?:string)=>toolDecision(policy,name,id)};
}

// 앱을 직접 고른 대화와 전용 대화는 설치가 바뀌면 승인된 동명 앱이라도 새로 시작한다.
export function matchesInstallation(row: Pick<Stored, "selection" | "appId" | "applied">, app: {id:string; installation:string}): boolean {
  if (!row.appId && row.selection.apps === undefined) return true;
  return row.applied.installations?.[app.id] === app.installation;
}

// 미지정(기존 연결을 모두 따름)과 명시한 빈 목록을 구분한다. 전용 세션은 자기 앱만 연결한다.
async function sessionAppIds(row: Stored): Promise<readonly string[] | undefined> {
  const ids = !row.appId ? row.selection.apps
    : !row.selection.apps || row.selection.apps.includes(row.appId) ? [row.appId] : [];
  if (!ids?.length) return ids;
  const current = new Set((await appInstallations(ids)).filter(a => matchesInstallation(row, a)).map(a => a.id));
  return ids.filter(id => current.has(id));
}

/** 같은 컨테이너의 폴더는 웹 화면에서 따로 연 앱이 아니라 이 대화에 허용한 앱만 전달한다. */
export async function sessionFolderAppIds(sessionId: string, owner: string): Promise<readonly string[] | undefined> {
  const row = await getStored(sessionId);
  if (!row) return;
  if (row.ended || row.memberId !== owner || !await sameSessionAgent(row)) return [];
  return sessionAppIds(row);
}

/** 연결 변경과 데이터 도구는 매번 재검사한다. 반환한 범위를 목록과 앱 번호 생략 판정에도 적용한다. */
export async function requireSessionAssetAccess(
  user: LivelyUser, sessionId: string, appId?: string, tool?: string,
): Promise<readonly string[] | undefined> {
  const credential = user.sessionCredential;
  if (!credential) return;
  if (credential.sessionId !== sessionId || credential.workspaceId !== workspace()
    || (credential.purpose !== "mcp" && (appId || tool))) throw denied();
  const row = await getStored(sessionId);
  if (!row) return;
  const ids = await sessionAppIds(row);
  if (row.ended || row.memberId !== user.userId || (appId && ids && !ids.includes(appId))
    || (tool && row.selection.tools && !toolAllowed(row.selection.tools, tool))
    || (await getMember(row.memberId))?.state !== "active" || !await stillOwned(row) || !await sameSessionAgent(row)) {
    throw denied();
  }
  return ids;
}
