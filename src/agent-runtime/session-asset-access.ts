// 대화가 선택한 앱·도구 범위를 읽는다. 목록, 파일, 호출에서 같은 상태를 확인한다.
import type { LivelyUser } from "../context.js";
import { boundTenantId, itemsPool } from "../db/client.js";
import { SINGLE_TENANT_ID } from "../db/tenant-column.js";
import { HttpError } from "../http-error.js";
import { appInstallations, listActiveGrants } from "../org/store/apps.js";
import { getMember } from "../org/store/members.js";
import { SESSION_HOOK_END_GRACE_SEC } from "../org/store/tokens.js";
import { canSeeApp } from "../apps/visibility.js";
import { toolAllowed } from "../apps/grant.js";
import { listAttachedApps, sessionOwnerStrict } from "../apps/session-apps.js";
import type { AssetSelection, SessionAssetChoice, SessionBinding } from "./session-asset-plan.js";

export const workspace = () => boundTenantId() ?? SINGLE_TENANT_ID;
export const denied = () => new HttpError(403, "이 대화의 실행 정보와 설정이 맞지 않습니다. 대화를 다시 시작해 주세요.");
export const absentTable = (e: unknown) => (e as { code?: string })?.code === "42P01";
export interface Stored extends SessionBinding {
  selection: AssetSelection;
  applied: SessionAssetChoice & { apps?: SessionAppState[]; installations?: Record<string,string>; fileKeys?: string[]; endOwnerVerified?: boolean };
  agentKey: string | null;
  appId: string | null;
  ended: boolean;
  secondsSinceEnd?: number | null;
}
export interface SessionAppState {
  id: string;
  version: string | null;
  source: string | null;
  tools: string[];
  state: "connected" | "revoked" | "disabled" | "hidden" | "detached";
}

export async function getStored(sessionId: string): Promise<Stored | null> {
  try {
    const { rows } = await itemsPool.query<Stored>(`
      SELECT tenant_id::text AS "workspaceId", session_id AS "sessionId", member_id AS "memberId", run_id AS "runId",
        revision, harness, agent_key AS "agentKey", app_id AS "appId", selection, applied, ended_at IS NOT NULL AS ended,
        extract(epoch FROM clock_timestamp()-ended_at)::double precision AS "secondsSinceEnd"
        FROM org_session_assets WHERE session_id=$1 AND tenant_id=$2`, [sessionId, workspace()]);
    return rows[0] ?? null;
  } catch (e) {
    if (absentTable(e)) return null;   // 이전 판에서 시작한 일반 대화
    throw e;
  }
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
]);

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
  const row = await getStored(credential.sessionId);
  if (!row) return legacy;
  if (row.memberId !== user.userId || row.appId && user.appId && row.appId !== user.appId) return reject;
  if (row.ended) {
    // sessionHooks가 요청의 실행 번호·판·이벤트와 원래 허용된 제품 훅을 다시 확인한다.
    if (!hook || !await canReadSessionEnd(row, user)) return reject;
    return name => name === "org_runner_hooks";
  }
  const member = await getMember(row.memberId);
  if (member?.state !== "active" || (await sessionOwnerStrict(row.sessionId)) !== row.memberId) return reject;
  const dedicated = user.appId ?? row.appId;
  // 시작·보고 외의 경로는 이 대화에서 지금도 작동하는 공용 훅에만 예외를 준다.
  // 일반 도구 접근과 앱·에이전트 훅은 대화에서 직접 허용한 도구 범위를 그대로 따른다.
  const readers = hook && (row.selection.tools || dedicated) && (!requested || hookReaders.has(requested))
    ? await workspaceHooks(row) : undefined;
  const internal = (name: string) => hook && (hookRoutes.has(name)
    || !!readers && hookReaders.get(name)?.some(id => readers.has(id)) === true);
  const tool = (name: string) => !row.selection.tools || toolAllowed(row.selection.tools, name);
  // 스킬·훅만 고른 대화에서는 기존 앱 목록의 별도 권한 판정을 유지한다.
  if (!dedicated && row.selection.apps === undefined) return name => internal(name) || tool(name);
  const attached = dedicated ? [dedicated] : (await listAttachedApps(row.sessionId)).map(item => item.app_id);
  const ids = attached.filter(id => !row.selection.apps || row.selection.apps.includes(id));
  const allowed = new Set<string>();
  if (ids.length) {
    const [apps, grants] = await Promise.all([appInstallations(ids), listActiveGrants(row.memberId)]);
    const approved = new Set(grants.map(grant => grant.app_id));
    for (const app of apps) {
      if (approved.has(app.id) && matchesInstallation(row, app) && app.enabled && app.status === "active" && canSeeApp(app, user)) allowed.add(app.id);
    }
  }
  return (name, id) => (!id && internal(name)) || (tool(name) && (id === undefined ? !dedicated : allowed.has(id)));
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
  if (row.ended || row.memberId !== owner) return [];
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
    || (await getMember(row.memberId))?.state !== "active" || (await sessionOwnerStrict(sessionId)) !== row.memberId) {
    throw denied();
  }
  return ids;
}
