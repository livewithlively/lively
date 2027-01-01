// 세션 프로젝트 소속 바꾸기 — 코어 로직 (#1719 홈 입력창: "일단 프로젝트 없이 열고, 언제든 붙인다").
//  노출은 capability session_set_project(capabilities/session-project.ts) — MCP + REST 아래 경로 co-exposed(#1798 후속).
//  POST /api/ui/terminal/sessions/:id/project  { projectId: number | null }   (null·0 = 뗀다)
//
//  정책은 여기(게이트웨이)가 정하고 실행은 세션이 사는 곳이 한다(F7):
//   · 소유자만 바꾼다. 관리형 세션은 tmux/desired-state owner를, 외부 실행은 인증 헤더의 자기 id를 확인한다.
//   · 붙일 프로젝트는 **내가 볼 수 있는 프로젝트**(공개범위 밖·긴급열람 제외 = hiddenProjects 아님)면 된다 — 프로젝트 세션의
//     생성·입장이 이미 전원 개방(#452 — project-routes POST /:id/sessions 에 멤버십 게이트가 없다)이라, 바인딩만 멤버로
//     좁히면 "그 프로젝트 폴더에서 세션을 여는 건 되는데 내 세션을 붙이는 건 안 되는" 비대칭이 생긴다. 같은 게이트를 쓴다.
//   · DB execution_session이 현재 소속의 SoT다. session_project는 전환·해제 이력이고 tmux @box_project는 실행 캐시다.
//   · 로컬(이 게이트웨이의 tmux) 세션은 session-project.applySessionProject, 노드(멤버 PC) 세션은 setProject op 로 릴레이.
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http/rest-util.js";
import { itemsPool } from "../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";
import { hiddenProjects } from "../v6/visibility.js";
import { getSessionState, updateSessionStateMeta } from "../sessions/session-state.js";
import { agentNamingOpen } from "../sessions/session-label-source.js";   // #5552 — 이름짓기 안내 훅에 주는 답
import { nodeOfSession, nodeRpc } from "../node/registry.js";
import { translateNodeRpcError } from "../node/rpc-error.js";
import { applySessionProject, type SessionProjectBind } from "./session-project.js";
import { ensureAgentsMd, fitAgentsMd } from "../v6/agents-md.js";
import { projectStorage } from "../project/project-storage.js";
import path from "node:path";
import { getOpt } from "./tmux-exec.js";
import { adoptLegacyExecutionSession, executionSessionProject, markExecutionSessionApplied, setExecutionSessionProject, type ExecutionSessionProject } from "../v6/execution-session-store.js";
import { latestProjectForSessionChain, recordSessionProject, resolveNodeFolder, type FolderSyncMode } from "../v6/project-session-store.js";
import { canAttach } from "./terminal-sessions.js";
import { sessionMoveAuth } from "./session-move-auth.js";
import { isExternalExecutionSessionId } from "../org/auth/agent-identity.js";
import { syncSessionAppInstanceProject } from "../org/store/app-instances.js";
import { sessionTaskList, sessionTaskOf, sessionTaskSection } from "../v6/session-task.js";
import { answersFolder, contextNodeId, legacyProjectToAdopt, sessionDirFromRow } from "./session-project-folder.js";   // #4135 — 노드·폴더·소속은 세션 행이 안다

const idOf = (u: LivelyUser): string => u.userId || u.email || "";
const SID_RE = /^[A-Za-z0-9._-]{1,128}$/;
/** 동적 주입으로 보낼 AGENTS.md 상한. */
const AGENTS_MD_MAX = 128 * 1024;

/** 이 프로젝트의 AGENTS.md 전문(#1856). 프로젝트가 소유한 생성물만 최신화해 읽는다 — 자리는 프로젝트 저장소(#4064). */
async function projectAgentsMd(u: LivelyUser, project: { id: number; name: string; folder: string }): Promise<string | null> {
  if (!project.folder) return null;
  try {
    const store = await projectStorage(project.folder, { user: u }, { id: project.id, name: project.name });
    await ensureAgentsMd(project.id, store).catch(() => { /* 생성 실패해도 기존 파일이 있으면 읽는다 */ });
    const body = await store.readText(path.join(store.base, "AGENTS.md"));
    return body == null || body.length > AGENTS_MD_MAX ? null : body;
  } catch { return null; }
}

/** v6 프로젝트(level=project) 한 건 — 붙일 대상의 이름·폴더. 없으면 null. */
async function loadProject(id: number): Promise<{ id: number; name: string; folder: string } | null> {
  const r = await itemsPool.query(`SELECT id, name, COALESCE(folder,'') AS folder FROM project WHERE id=$1 AND level='project' LIMIT 1`, [id]);
  const row = r.rows[0] as { id: number; name: string; folder: string } | undefined;
  return row ? { id: Number(row.id), name: String(row.name || ""), folder: String(row.folder || "") } : null;
}

/** 세션↔프로젝트 소속 변경의 단일 구현 — capability `session_set_project`(capabilities/session-project.ts)가
 *  MCP + REST(POST /api/ui/terminal/sessions/:id/project) 양면으로 노출한다(#1798 후속 — 종전 순수 라우트를 capability 로 접음).
 *  pidRaw: null·undefined·""·0 = 뗌, 양의 정수 = 그 프로젝트로. */
export async function setSessionProject(
  u: LivelyUser, id: string, pidRaw: unknown,
  opts: { externalSelf?: boolean; harness?: string | null } = {},
): Promise<{ ok: true; projectId: number | null; linked: boolean; projectDir: string | null; sessionDir: boolean; revision: number; bindingEpoch: number }> {
  if (!SID_RE.test(id)) throw new HttpError(400, "세션 id 형식 오류");
  const me = idOf(u);
  if (!me) throw new HttpError(403, "사용자 신원이 없습니다");
  const pid = pidRaw === null || pidRaw === undefined || pidRaw === "" ? 0 : Number(pidRaw);
  if (!Number.isInteger(pid) || pid < 0) throw new HttpError(400, "projectId 형식 오류");

  const nodeId = nodeOfSession(id);
  // 상태는 한 번만 읽는다 — 아래 소유권 검사(노드 세션)와 대화 축 동기화가 같은 값을 본다.
  const st = await getSessionState(id).catch(() => undefined);
  // 분산 적용 전에 소유권을 먼저 확정한다. DB가 SoT이므로 runtime 캐시를 먼저 바꾸고 DB 기록에 실패하는
  // 순서를 허용하지 않는다. 반대로 desired-state가 없는 노드 세션 id를 먼저 DB에 claim하게 두면, 남의 실제
  // 세션을 겨냥한 요청이 RPC에서 거부되더라도 DB id는 공격자 소유로 남는다. 그래서 상태 부재도 쓰기 전에 막는다.
  //  ★ #3870 — 초대받은 사람도 옮긴다 · 실행은 주인 이름으로(session-move-auth 머리말).
  const localOwner = nodeId ? "" : await getOpt(id, "@box_owner").catch(() => "");
  const knownOwner = nodeId ? (st?.owner || "") : localOwner;
  const auth = sessionMoveAuth({
    me, node: !!nodeId, st: st ?? null, localOwner, externalSelf: opts.externalSelf,
    //  초대 판정은 입장 판정(canAttach — 초대 + 그 프로젝트 공개범위)과 같은 술어를 쓴다: 들어갈 수 있는 사람만 옮긴다.
    //   ⚠ canAttach 의 프로젝트 판정은 이 게이트웨이 tmux 의 `@box_project` 를 읽어 노드 세션엔 번호가 없다 — 행의 project_id 로 한 번 더 잰다.
    invited: !!knownOwner && knownOwner !== me
      ? (await canAttach(id, me).catch(() => false))
        && !(st?.project_id && await hiddenProjects(me).then((h) => h.ids.has(Number(st.project_id))).catch(() => true))
      : false,
  });
  if (!auth.ok) throw new HttpError(auth.status, auth.message);
  const owner = auth.owner;
  const actor: LivelyUser = owner === me ? u : ({ userId: owner, email: "", scopes: [], projects: [] } as LivelyUser);

  let bind: SessionProjectBind | null = null;
  if (pid > 0) {
    const p = await loadProject(pid);
    if (!p) throw new HttpError(404, "프로젝트를 찾을 수 없습니다");
    // 공개범위(#1291) — 내가 못 보는 프로젝트엔 못 붙인다(붙이면 사이드바·타임라인에서 그 이름이 새어 나온다). 판정 불가면 거부(fail-closed).
    //  #3870 — 초대받은 사람이 옮기면 **주인에게도** 보여야 한다: 주인 사이드바에 그 이름이 서고, 주인의 세션이 그 프로젝트 맥락을 받는다.
    for (const who of owner === me ? [me] : [me, owner]) {
      const hidden = await hiddenProjects(who).catch(() => null);
      if (!hidden || hidden.ids.has(pid)) {
        throw new HttpError(403, who === me ? "이 프로젝트에는 붙일 수 없어요(공개범위 밖입니다)" : "이 세션을 만든 사람이 볼 수 없는 프로젝트라 옮길 수 없어요");
      }
    }
    // 바인딩은 DB current + 실행 캐시만 바꾼다. AGENTS.md 준비/읽기는 다음 UserPromptSubmit의 동적 조회가 맡는다.
    bind = { projectId: p.id, folder: p.folder, name: p.name, src: "v6" };
  }

  // DB desired를 먼저 커밋한다. 아래 분산 적용이 실패하면 desired_revision > applied_revision으로 남아
  // 다음 동적 주입은 올바른 프로젝트를 보고, 운영자는 미적용 상태를 진단·재시도할 수 있다.
  const current = await setExecutionSessionProject({ id, owner, harness: opts.harness, nodeId, projectId: bind ? bind.projectId : null });
  if (!current) throw new HttpError(403, "다른 사용자의 실행 세션 id입니다");

  let out: { ok: true; projectId: number | null; linked: boolean; projectDir: string | null; sessionDir: boolean };
  if (nodeId) {
    try { out = await nodeRpc(nodeId, "setProject", { id, user: { userId: owner }, bind }); }
    catch (e) {
      const msg = (e as Error)?.message ?? String(e);
      throw translateNodeRpcError(msg, {
        offline: "그 컴퓨터가 지금 연결돼 있지 않습니다.",
        timeout: "그 컴퓨터가 응답하지 않습니다.",
        unsupported: () => "그 컴퓨터의 라이블리가 오래돼 세션의 프로젝트를 바꾸지 못합니다. 업데이트가 필요합니다.",
        failed: (m) => `그 컴퓨터에서 적용 실패: ${m}`,
      });
    }
  } else {
    const localOwner = await getOpt(id, "@box_owner").catch(() => "");
    if (localOwner) out = await applySessionProject(actor, id, bind);
    else if (opts.externalSelf) out = { ok: true, projectId: bind ? bind.projectId : null, linked: false, projectDir: null, sessionDir: false };
    else throw new HttpError(404, "세션을 찾을 수 없습니다"); // 위 선검사의 TOCTOU(세션 종료)만 여기로 온다.
  }
  await markExecutionSessionApplied(id, owner, current.desired_revision);
  await updateSessionStateMeta(id, { project_id: bind ? bind.projectId : null, project_src: bind ? "v6" : null }).catch(() => { /* 레코드 없음 등 비치명 */ });
  // 세션 화면은 ai-session AppInstance다. 세션 바인딩이 권위이므로 열린/복원 인스턴스의 현재 맥락도 같은 값으로 맞춘다.
  // 시간 이력은 app-instances 스토어가 별도로 남겨, 옮긴 뒤에도 과거 활동의 소속을 소급 변경하지 않는다.
  await syncSessionAppInstanceProject(id, bind ? bind.projectId : null).catch(() => { /* UI 메타데이터 실패는 세션 바인딩을 되돌리지 않는다 */ });
  // 대화 축도 같이 옮긴다(#1867, 2026-08-26). 실행 세션과 **대화**는 다른 엔티티라 session_project 에 각자 이력이 있다:
  //  · 이어받기 승계(latestProjectForSessionChain)가 대화 축을 읽는다 — 안 맞추면 이어받은 세션이 **옛 프로젝트**로 간다.
  //  · 프로젝트를 휴지통에 넣을 때 그 프로젝트에 묶인 세션 카드가 함께 쓸려간다 — 안 맞추면 **이미 옮긴 세션**이 딸려간다
  //    (2026-08-26 실측: #2015 를 휴지통에 넣자, 소속을 #1867 로 옮긴 뒤였는데도 대화 축이 2015 로 남아 카드가 쓸려갔다).
  //  종전에도 session_log append 가 같은 투영을 했지만 그건 전사가 올라올 때뿐이라, 옮긴 직후의 창이 비어 있었다.
  if (st?.claude_session_id) {
    await recordSessionProject(st.claude_session_id, bind ? bind.projectId : null, Number(current.binding_epoch))
      .catch(() => { /* 투영 실패는 실행 축(정본)을 되돌리지 않는다 */ });
  }
  return { ...out, revision: current.desired_revision, bindingEpoch: current.binding_epoch };
}

/**
 * 구 배포에서 넘어온 세션 구제(#1867 후속) — `execution_session` 행이 없고 `session_project` 에만 바인딩이 있으면,
 *  **요청자가 그 세션의 소유자임을 증명할 때만** current 를 세워 돌려준다.
 *
 *  없으면: 이 표가 생기기 전에 프로젝트에 붙은 세션(실측 dev 794개)이 업그레이드 뒤 첫 프롬프트에서 '미연결' 로
 *   판정돼 **새 프로젝트가 자동 생성**된다 — 사람이 고른 소속이 조용히 갈린다.
 *  소유 증명은 두 축 중 하나: ①desired-state 의 owner(노드 세션 포함 — 게이트웨이 tmux 엔 안 보인다) ②canAttach
 *   (중앙 tmux 세션·프로젝트 폴더 공동 세션). 외부 실행 id(`codex-`·`claude-` 접두)는 구 이력이 있을 수 없어 제외한다.
 */
async function adoptLegacyBinding(id: string, me: string): Promise<ExecutionSessionProject | null> {
  const legacy = await legacyBinding(id, me);
  if (!legacy) return null;
  const { state, projectId } = legacy;
  return await adoptLegacyExecutionSession({
    id, owner: me, harness: state?.harness ?? null, nodeId: state?.node_id ?? null, projectId,
  }).catch(() => null);
}

/** 위 소속을 찾기만 한다. 세션을 여는 중에는 여는 쪽이 곧 소속을 쓰므로 먼저 쓰지 않는다. */
async function legacyBinding(id: string, me: string) {
  if (isExternalExecutionSessionId(id)) return null;
  const state = await getSessionState(id).catch(() => undefined);
  const owns = state ? state.owner === me : await canAttach(id, me).catch(() => false);
  if (!owns) return null;
  // 실행 id 의 구 바인딩 → 없으면 **이 세션이 이어받은 대화**의 마지막 소속(#1867 이어받기 승계).
  //  이어받기는 실행 id 를 새로 발급하므로, 이 다리가 없으면 같은 대화가 매번 새 프로젝트를 만든다.
  const legacy = await latestProjectForSessionChain([id, state?.claude_session_id]).catch(() => null);
  //  #4135 — 사슬에 없으면 desired-state 행의 project_id(게이트웨이가 쓴 정본). 소속 행 없이 뜬 세션(복원 경로가 소속을 안 쓰던
  //   시절의 세션 등)이 첫 조회에서 스스로 낫는다 — 없는 프로젝트면 FK 로 실패해 null(종전과 같음).
  const projectId = legacyProjectToAdopt(legacy, state);
  return projectId ? { state, projectId } : null;
}

/** 동적 AGENTS 주입용 단일 조회. cwd를 전혀 받지 않으며 실행 세션 id와 DB current binding만 본다.
 *  조회만으로 applied_revision을 올리지 않는다 — 훅이 stdout 전달을 끝낸 뒤 별도 ACK한다. */
export interface SessionProjectContext {
  found: boolean; changed: boolean; session_id: string; project_id: number | null;
  revision: number; applied_revision: number; binding_epoch: number;
  /** 프로젝트 상대 루트(project.folder, 예 "project/3787"). 노드가 자기 shared root 앞에 붙여 절대경로를 만든다. */
  folder?: string;
  /** 이 노드에서의 공유폴더 동기화 모드. 훅의 **유일한 권위**다(#3787 — 종전 로컬 마커 권위를 대체). */
  sync?: FolderSyncMode;
  /** 명시 바인딩(`lively init`)의 절대경로. null 이면 노드의 canonical 슬롯(`<shared root>/<folder>`)을 쓰라는 뜻. */
  folder_abs_path?: string | null;
  /** 세션 행이 아는 «이 세션이 도는 프로젝트 폴더»(#4135) — 공유 루트 아래 project.folder 에서 도는 세션만. 명시 바인딩이
   *  없을 때 훅이 env(TERMINAL_ROOT_SHARED)로 슬롯을 조립하는 대신 이 경로를 쓴다. 라이블리 소유 슬롯이라는 뜻은 그대로다. */
  session_dir?: string | null;
  /**
   * #5552 — 이 세션에 에이전트의 세션 이름짓기(session_rename)가 **지금** 먹히나(agentNamingOpen 머리말). 모르면 싣지 않는다.
   *  이름짓기 안내 훅이 «이미 이름이 정해진 세션엔 세션 이름짓기를 안내하지 않는다» 를 pane env(여는 순간의 값)가 아니라
   *  이 값으로 가른다 — project-agents-inject 가 받아 로컬에 적어 두고, 뒤 묶음의 안내 훅이 읽는다(추가 왕복 없음).
   */
  naming_open?: boolean;
  name?: string; content?: string;
  /** 프로젝트가 없어도 대화에 배정된 역할은 세션 소유자에게 전달한다. */
  agent_context?: string;
  /** 실제로 역할에 들어간 고정 기억만 표시한다. 훅에서 역할이 잘리면 이 값을 쓰지 않는다. */
  agent_pins?: { length: number; receipts: string[] };
  run_guide?: { revision: string; body: string };
}

/** 구성원이 자기 컴퓨터에서 직접 연 대화는 첫 지시를 처리하기 전에 안내를 묻고, 접수는 그 지시의 보고로 한다. 누구의 것으로도 적혀 있지 않으면 물은 사람의 일반 대화다. */
const UNKNOWN_LOCAL = `UNION ALL SELECT 'conversation' WHERE NOT EXISTS (SELECT 1 FROM session_entry e WHERE e.tenant_id=${TENANT_DEFAULT_EXPR} AND e.session_id=$1)
      AND NOT EXISTS (SELECT 1 FROM execution_session x WHERE x.tenant_id=${TENANT_DEFAULT_EXPR} AND x.id=$1)
      AND NOT EXISTS (SELECT 1 FROM org_task t WHERE t.tenant_id=${TENANT_DEFAULT_EXPR} AND t.session_id=$1)
      AND NOT EXISTS (SELECT 1 FROM org_session_state s WHERE s.tenant_id=${TENANT_DEFAULT_EXPR} AND s.id=$1)`;
/** 처음부터 미지정인 대화는 execution_session 없이 시작한다. 세션 시작 당시 확인한 본인의
 * 일반 대화, 앱이 연 대화, 상시 대화만 인정한다. 소속을 새로 쓰면 첫 지시의 프로젝트 승계와 직접 해제를 구별할 수 없다. */
type Unbound = "conversation" | "app" | "schedule";
async function unboundConversation(id: string, owner: string): Promise<Unbound | null> {
  const r = await itemsPool.query(`SELECT e.purpose FROM session_entry e
    WHERE e.tenant_id=${TENANT_DEFAULT_EXPR} AND e.session_id=$1 AND e.owner=$2
      AND ((e.source IN ('web','cli','local','project') AND e.purpose='conversation' AND e.app_id IS NULL)
        OR (e.source='app_call' AND e.purpose='app' AND e.app_id IS NOT NULL)
        OR (e.source='schedule' AND e.purpose='schedule' AND e.app_id IS NULL))
      AND e.continued_by IS NULL
      AND NOT EXISTS (SELECT 1 FROM execution_session x WHERE x.tenant_id=e.tenant_id AND x.id=e.session_id)
      AND NOT EXISTS (SELECT 1 FROM org_task t WHERE t.tenant_id=e.tenant_id AND t.session_id=e.session_id)
      AND NOT EXISTS (SELECT 1 FROM org_session_state s WHERE s.tenant_id=e.tenant_id AND s.id=e.session_id
        AND (s.owner IS DISTINCT FROM e.owner OR s.incognito OR s.read_only OR s.app_id IS DISTINCT FROM e.app_id))
    ${isExternalExecutionSessionId(id) ? UNKNOWN_LOCAL : ""}`, [id, owner]);
  return (r.rows[0]?.purpose as Unbound | undefined) ?? null;
}

const ownToken = (u: LivelyUser, id: string): boolean => !!u.userId && !u.appId && !u.appServer && u.toolCeiling == null &&
  (!u.sessionCredential || u.sessionCredential.sessionId === id);

/** 첫 요청의 훅이 이 대화에 담당 에이전트의 글을 싣는가. 아래 sessionProjectContext 가 싣는 조건과 같다.
 *  싣는 대화면 시작 글과 예약문에는 넣지 않는다(역할이 한 번만 실린다). 조회만 하고 소속은 쓰지 않는다. */
export async function hookCarriesAgent(id: string, me: string, harness: string, unbound = true): Promise<boolean> {
  const { AGENT_TEXT_HOOK, readsHookText } = await import("../agent-runtime/session-asset-plan.js");
  if (!readsHookText(harness)) return false;
  if (await executionSessionProject(id, me) ?? await legacyBinding(id, me)) {
    const { sessionPurpose } = await import("../agent-runtime/session-ledger.js");
    if (!await sessionPurpose(id, me)) return false;   // 위탁은 실행기가 지시와 함께 보냈다
  } else if (!unbound || !await unboundConversation(id, me)) return false;
  const [{ sessionAgentHasText }, { sessionHasHook }] = await Promise.all([
    import("../v6/record/session-agent.js"), import("../agent-runtime/session-assets.js"),
  ]);
  return await sessionAgentHasText(id, me) && await sessionHasHook(id, me, harness, AGENT_TEXT_HOOK);
}

/** 이 세션의 시작 글에서 기본 에이전트의 역할을 빼도 되는가 — 담당의 글이 첫 요청의 훅이나 위탁의 지시로 따로 간다. */
export async function agentTextFollows(u: LivelyUser, id: string | null | undefined, harness: string): Promise<boolean> {
  const me = idOf(u);
  if (!me || !id || u.run || !SID_RE.test(id) || isExternalExecutionSessionId(id)) return false;
  const { sessionPurpose } = await import("../agent-runtime/session-ledger.js");
  if (await sessionPurpose(id, me) === null) {
    const { sessionAgentOf } = await import("../v6/record/session-agent.js");
    return await sessionAgentOf(id, me) !== null;
  }
  return hookCarriesAgent(id, me, harness, ownToken(u, id));
}

/** 라이블리가 띄우지 않은 대화는 첫 요청에야 소속이 정해진다. 그래서 시작 글에 기본 에이전트의 역할을 남겨 두고, 첫 요청에는 되풀이하지 않는다.
 *  대화가 요약되면(refresh) 시작 글이 남아 있지 않으므로 역할까지 다시 싣는다. */
async function startHasRole(id: string, me: string, refresh: boolean): Promise<boolean> {
  if (refresh || !isExternalExecutionSessionId(id)) return false;
  const [{ getRuntimeConfig }, { memberStartContext }] = await Promise.all([
    import("../org/store/runtime-config.js"), import("../org/delivery/publish.js"),
  ]);
  if (!(await getRuntimeConfig()).hooks.session_preload) return false;
  const start = await memberStartContext("", me);
  if (start.full === start.base) return false;
  // 대화를 시작한 뒤 기본 담당이 바뀌었으면 시작 글의 역할은 앞 담당의 것이다.
  const [{ readDefaultAgent }, first] = await Promise.all([import("../v6/record/default-agent.js"),
    itemsPool.query(`SELECT agent_key FROM session_run WHERE tenant_id=${TENANT_DEFAULT_EXPR} AND session_id=$1 AND owner=$2 ORDER BY id LIMIT 1`, [id, me])]);
  return !first.rows.length || first.rows[0].agent_key === (await readDefaultAgent())?.key;
}

/** cwd·마커와 무관한 동적 프로젝트 문맥. nodeId 를 주면 그 노드에서의 폴더·동기화 모드까지 함께 답한다(#3787).
 *  ★ folder/sync 는 **changed 여부와 무관하게 매번** 싣는다 — 동기화 훅은 AGENTS.md 가 안 바뀐 턴에도
 *   "어디에 무슨 모드로" 를 알아야 한다. 작은 필드라 매 턴 실어도 비용이 없고, changed 뒤로 미루면
 *   두 번째 턴부터 훅이 답을 못 받아 동기화가 첫 턴에만 도는 조용한 고장이 된다. */
export async function sessionProjectContext(
  u: LivelyUser, id: string, knownRevisionRaw?: unknown, nodeIdRaw?: unknown, includeContent = true,
  knownGuideRevision?: string, refresh = false, room?: number,
): Promise<SessionProjectContext> {
  if (!SID_RE.test(id)) throw new HttpError(400, "세션 id 형식 오류");
  const me = idOf(u);
  if (!me) throw new HttpError(403, "사용자 신원이 없습니다");
  const known = knownRevisionRaw == null || knownRevisionRaw === "" ? -1 : Number(knownRevisionRaw);
  if (!Number.isSafeInteger(known) || known < -1) throw new HttpError(400, "knownRevision 형식 오류");
  const current = (await executionSessionProject(id, me)) ?? (await adoptLegacyBinding(id, me));
  const base: SessionProjectContext = current ? {
    found: true, changed: known !== current.desired_revision, session_id: id, project_id: current.project_id,
    revision: current.desired_revision, applied_revision: current.applied_revision, binding_epoch: current.binding_epoch,
  } : {
    found: false, changed: known !== 0, session_id: id, project_id: null, revision: 0, applied_revision: 0, binding_epoch: 0,
  };
  /** most — 담당의 글이 쓸 수 있는 글자 수. */
  const roleForSession = async (most = Infinity) => {
    const { extraBudget, sessionAgentSection } = await import("../v6/record/session-agent.js");
    const receipts:string[]=[];
    const text = await sessionAgentSection(id,me,receipts,await startHasRole(id,me,refresh).catch(() => false),extraBudget(room),most);
    if (text && receipts.length) base.agent_pins = { length: text.trim().length, receipts };
    return text;
  };
  let handled = !!u.run;
  if ((base.changed || !current) && includeContent && !handled && !u.appId && !u.appServer && u.toolCeiling == null) {
    const unbound = current || !ownToken(u, id) ? null : await unboundConversation(id, me);
    if (!current && !unbound) return base;
    const { readGuide } = await import("../agent-runtime/guide-store.js");
    const { conversationGuide, readPreferences } = await import("../agent-runtime/conversation-settings.js");
    const { sessionPurpose } = await import("../agent-runtime/session-ledger.js");
    /** 안내문 뒤의 남은 자리에 담당의 글을 붙인다. */
    const withRole: (...of: Parameters<typeof conversationGuide>) => Promise<ReturnType<typeof conversationGuide>> = async (of, purpose, saved) =>
      conversationGuide(of, purpose, saved, await roleForSession(room == null ? Infinity : room - conversationGuide(of, purpose, saved).text.length - 2));
    if (unbound === "schedule") {
      // 상시 대화의 안내문은 예약문마다 함께 간다. 담당의 글만 여기서 한 번 싣는다.
      const { defaultGuide } = await import("../agent-runtime/guidance.js");
      const {revision,text} = await withRole(defaultGuide(false),"schedule",{revision:"0",values:{}});
      if (revision !== knownGuideRevision) base.run_guide = {revision, body:text};
      return base;
    }
    const [guide, purpose, preferences] = await Promise.all([readGuide(), current ? sessionPurpose(id,me) : unbound,
      readPreferences(id, me)]);
    handled = purpose === null;
    if (purpose) {
      // 소속이 정해지지 않은 세션은 별도 프로젝트 본문이 없다. 실제 소유자의 대화가
      // 확인되면 역할도 같은 판에 넣어 기본 담당과 직접 지정한 담당의 전달 경로를 맞춘다.
      const state=!current ? await getSessionState(id) : null;
      const mine=state ? state.owner===me && !state.incognito && !state.read_only : !current && isExternalExecutionSessionId(id);
      const {revision,text} = await (mine ? withRole : conversationGuide)(guide,purpose,preferences);
      if (base.changed || revision !== knownGuideRevision) base.run_guide = {revision, body:text};
    }
  }
  if (!current) return base;
  const rest = room == null ? Infinity : room - (base.run_guide ? base.run_guide.body.length + 2 : 0);   // 2 = 안내문 뒤의 빈 줄
  if (current.project_id == null) {
    if (handled || !includeContent || !base.changed) return base;
    const role = await roleForSession(rest);
    return role ? { ...base, agent_context: role } : base;
  }
  const project = await loadProject(current.project_id);
  if (!project) return { ...base, project_id: null };
  //  #4135 — 호출자(훅)가 node 를 안 밝혀도 세션 행에서 읽는다: 노드 세션의 pane 엔 LIVELY_NODE_ID 가 없어서 여태 folder·sync 가
  //   안 나갔고 자료 동기화가 조용히 죽어 있었다. 행 조회 실패는 «중앙 세션» 으로 본다(종전과 같음). 행은 소속이 확인된
  //   뒤에만 읽는다 — 이 함수는 매 턴 모든 세션이 부르므로 소속 없는 세션에 DB 왕복을 더하지 않는다.
  //  #5552 — 조회 **실패**와 «행 없음» 을 가른다: 외부 실행 세션은 «행 없음» 이 곧 «이름짓기가 안 먹힌다» 라서, 잠깐의 DB 오류를
  //   그렇게 읽으면 안 된다(아래 naming_open). 그 밖의 쓰임(노드·폴더)은 종전대로 실패를 «중앙 세션» 으로 본다.
  let rowRead = true;
  const row = await getSessionState(id).catch(() => { rowRead = false; return undefined; });
  //  이름짓기 안내 훅에 주는 답 — folder·sync 처럼 **changed 와 무관하게 매번** 싣는다(안내는 AGENTS.md 가 안 바뀐 턴에도 나간다).
  //  이미 읽은 행에서 나오므로 DB 왕복이 늘지 않는다. 모르는 경우(null)는 싣지 않아 훅이 종전 판정(pane env)으로 물러난다.
  //  ⚠ 한계 — 프로젝트에 안 붙은 세션(위의 이른 return 들)은 행을 읽지 않으므로 이 값도 없다. 그 세션은 종전 판정 그대로다
  //   (첫 실질 지시에 project-auto-bind 가 프로젝트를 붙이므로 드물다. 매 턴 모든 세션이 부르는 자리라 그쪽에 왕복을 더하지 않는다).
  const namingOpen = rowRead ? agentNamingOpen(row, isExternalExecutionSessionId(id)) : null;
  if (namingOpen !== null) base.naming_open = namingOpen;
  const nodeId = contextNodeId(nodeIdRaw, row);
  //  «세션이 그 프로젝트 폴더에서 돈다» 인 행의 dir — 훅이 제 env(TERMINAL_ROOT_SHARED)로 슬롯을 조립하지 않게
  //  (옛 루트가 env 에 남은 세션이 엉뚱한 폴더를 보던 것, #4135). 별도 필드라 슬롯 판정(folder_abs_path)은 안 흔든다.
  const sessionDir = sessionDirFromRow(project.folder, row);
  // 폴더·동기화 — 노드를 알거나 행이 폴더를 알면 답한다(세션 호스트 세션은 node_id 없이 dir 만 안다). 둘 다 모르는
  //  중앙 세션은 종전 응답 그대로(하위호환). 노드가 비면 명시 바인딩은 없다(resolveNodeFolder 가 슬롯 기본으로 답한다).
  if (answersFolder(nodeId, sessionDir)) {
    const res = await resolveNodeFolder(project.id, me, nodeId);
    base.folder = project.folder;
    base.sync = project.folder ? res.sync : "none";   // folder 가 비면 조립할 슬롯이 없다 → 동기화 대상 아님
    base.folder_abs_path = res.abs_path;              // 명시 바인딩(`lively init`)만 — 훅은 이 유무로 슬롯 여부를 가른다
    base.session_dir = sessionDir;
  }
  if (!base.changed) return base;
  // 동기화 훅(content=0)은 폴더·모드만 필요하다 — AGENTS.md 는 최대 128KB 라 매 턴 실어 보내면 순수 낭비다.
  //  ⚠ changed 는 그대로 둔다: 주입 훅이 ACK 로 revision 을 올리는 축과 섞이면 안 된다(여기선 ACK 를 안 보낸다).
  if (!includeContent) return base;
  const given = await projectText(u, id, me, project);
  if (!given) throw new HttpError(503, "프로젝트 AGENTS.md를 준비하지 못했습니다");
  //  #5827 4단계 — 이 세션에 이 사람이 붙인 에이전트가 있으면 그 에이전트의 맥락 글(맡은 역할 · 일하는 방식 · 피드백 · 기억 · 스킬)을 맨 앞에 둔다 —
  //   맥락 훅이 실을 수 있는 길이에는 한도가 있다(AGENTS.md 는 128KB 까지) · 끝에 두면 큰 프로젝트에서 잘렸다(격리 리뷰 4단계 R1 F4).
  //   붙이기 · 떼기가 리비전을 올리므로 바뀐 턴에 다시 실린다. 조회 실패는 문맥 전달을 막지 않는다.
  //  맡은 태스크는 그대로 싣는다. 담당의 글은 프로젝트의 글에 남겨 둘 자리를 뺀 만큼까지 싣고, 프로젝트의 글을 나머지에 맞춘다.
  const agentMd = handled ? "" : await roleForSession(await given.roleRoom(rest)).catch(() => "");
  const before = agentMd ? agentMd + ROLE_END : "";
  return { ...base, name: project.name, content: before + await fitAgentsMd(project.id, given.content, given.left(rest) - before.length) + given.after };
}

/** 담당의 글과 프로젝트의 글을 가르는 줄. */
const ROLE_END = "\n\n---\n\n";

/** 이 대화에 싣는 프로젝트의 글과, 그 글에 자리를 남긴 뒤 담당의 글이 쓸 수 있는 글자 수. 아직 준비하지 못했으면 null. */
async function projectText(u: LivelyUser, id: string, me: string, project: NonNullable<Awaited<ReturnType<typeof loadProject>>>) {
  const content = await projectAgentsMd(u, project);
  if (content == null) return null;
  // #4084 — 이 세션이 맡은 태스크를 프로젝트 문맥 끝에 붙인다. 태스크에서 연 세션은 첫 주입에서 자기 태스크를 안다
  //  (이름짓기로 생긴 태스크는 session_rename 응답이 먼저 알려 준다). 조회 실패는 문맥 전달을 막지 않는다.
  const task = await sessionTaskOf(id, me).catch(() => null);
  //  순서 목록(#4135)이 있으면 차례까지 — 조회 실패는 한 줄짜리 절로 물러난다.
  const order = task && task.project_id === project.id ? await sessionTaskList(id, me).catch(() => []) : [];
  const section = task && task.project_id === project.id ? sessionTaskSection(task, order) : "";
  const after = section ? `\n\n${section}` : "", left = (rest: number) => Math.max(0, rest - after.length);
  return { content, after, left, roleRoom: async (rest: number) => {
    const { roleRoom } = await import("../v6/record/session-agent.js");
    return roleRoom(left(rest), content.length) - ROLE_END.length;
  } };
}

/** 미리보기용 — 이 대화가 프로젝트에 속하면 남은 자리(rest)에서 담당의 글이 쓸 수 있는 글자 수. 속하지 않으면 null. 실제 전달과 같은 계산이다. */
export async function sessionRoleRoom(u: LivelyUser, id: string, rest: number): Promise<number | null> {
  const me = idOf(u), current = me ? await executionSessionProject(id, me) : null;
  const project = current?.project_id == null ? null : await loadProject(current.project_id);
  const given = project && me ? await projectText(u, id, me, project) : null;
  return given ? given.roleRoom(rest) : null;
}

/** 훅이 동적 문맥(또는 detach 무효화)을 stdout에 넘긴 뒤 보내는 전달 확인. */
export async function acknowledgeSessionProjectContext(
  u: LivelyUser, id: string, revisionRaw: unknown,
): Promise<{ ok: true; revision: number; desired_revision: number }> {
  if (!SID_RE.test(id)) throw new HttpError(400, "세션 id 형식 오류");
  const me = idOf(u);
  if (!me) throw new HttpError(403, "사용자 신원이 없습니다");
  const revision = Number(revisionRaw);
  if (!Number.isSafeInteger(revision) || revision < 0) throw new HttpError(400, "revision 형식 오류");
  const current = await executionSessionProject(id, me);
  if (!current) throw new HttpError(404, "실행 세션을 찾을 수 없습니다");
  if (revision > current.desired_revision) throw new HttpError(409, "아직 존재하지 않는 revision입니다");
  await markExecutionSessionApplied(id, me, revision);
  return { ok: true, revision, desired_revision: current.desired_revision };
}
