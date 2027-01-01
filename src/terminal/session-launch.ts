import { preferencesFor, requestMessage, requestPreferences, sessionPreferences } from "../agent-runtime/entry-settings.js";
import { rememberUsedModel } from "./last-used-model.js";
// 세션 생성의 **단일 관문**(#3626 후속, 2026-09-08) — 홈(POST /api/ui/terminal/sessions)과 프로젝트
//  (POST /api/ui/{v6/,}projects/:id/sessions)가 여기 한 곳을 지난다.
//
//  왜 한 곳인가 — 두 라우트가 «같은 일»을 각자 적어 두었고, 그 사본이 갈라진 자리에서 사고가 났다:
//   · 홈만 화면 테마(`x-lively-theme` 헤더)를 CreateInput.theme 으로 옮겼다. 그 값이 claude 의
//     `--settings {"theme":"dark"}` 인자가 되는데, 윈도우 노드의 psmux 실행 경계가 없으면 따옴표 든 argv를
//     PowerShell 명령 문자열로 다시 해석한다(catalog.ts paneLaunchArgv 머리말). 그래서 **홈에서 연 세션만**
//     그 PC 에서 즉사했고 프로젝트를 고르고 연
//     세션은 멀쩡했다(상민님 신고 2026-09-08 · hammurabi 실측: 같은 요청에 헤더만 붙이면 4410 session-gone, 떼면
//     정상). 인자 자체의 고침은 catalog.ts(harnessSettingsArgv) 에 있고, 여기서는 **두 입구가 같은 입력을 만들게**
//     해 다음 갈림을 막는다 — 한쪽에만 있는 필드가 곧 한쪽에서만 나는 사고다.
//   · 프로젝트 경로는 앱 인스턴스 등록(registerSessionInstance)·워크스페이스 맵(recordSessionTenant)을
//     아예 안 밟았고, 노드 갈래의 게이트(assertNodeUsable vs requireCreatableNode)·오류 문구·앱 세션 거절
//     (assertAppSessionPlacement — relay 계약이 생긴 뒤에도 남아 있던 옛 400)도 따로였다.
//   · 응답 모양도 달랐다(홈만 chat 을 실었다 — 화면은 그 값으로 첫 화면을 고른다).
//  라우트에 남는 것은 **그 입구만의 것** — 홈은 껍데기 프로젝트 선생성·개인 루트·body.invites·로그인 세션,
//   프로젝트는 폴더 봉쇄·멤버 초대 스냅샷·projectId. 나머지(공통 입력·노드/중앙 분기·사후 등록·응답)는 여기다.
//
//  ⚠ 이 파일은 게이트웨이 전용이다(DB·레지스트리를 만진다) — 노드 번들에 싣지 않는다.
import type { LivelyUser } from "../context.js";
import { HttpError } from "../http-error.js";
import { checkAgentSession, initialAgentKey } from "./initial-agent.js";
import { checkOpening, needsOpening, openConversationSession, sessionChoices } from "./opening.js";
import { logger } from "../log.js";
import { isWorkSession, sessionKindFromRequest } from "../sessions/session-kind.js";
import { creationOriginForCaller, ownedCreationParent } from "../sessions/session-creation.js";
import { getSessionState } from "../sessions/session-state.js";
import { sessionFromHeaders } from "../org/auth/agent-identity.js";
import { createSession, killSession, normalizeCap, type CreateInput, type SessionInfo } from "./terminal-sessions.js";
import { normalizeTheme } from "./catalog.js";
import { withPreissuedIdentity } from "./node-session-preissue.js";   // #4135 — 노드 세션의 id·훅·MCP 토큰은 relay 전에 게이트웨이가 굽는다
import { autoTrustWorkspace } from "./session-create-guards.js";
import { mirrorNodeSession } from "./node-session-state.js";   // #1791 — 노드 세션 desired-state(정본 = DB, 게이트웨이가 쓴다)
import { chatIoCaps } from "./harness-io/adapter.js";           // #1746 — 하네스별 대화창 능력(읽기·승인)
import { getNode, type OrgNode } from "../node/store.js";
import { nodeOpenTo, nodeHostProfile } from "../node/node-access.js";
import { ensureGuestAwake, guestOf } from "../node/guest.js";   // #6707 고객 기기의 격리 실행 환경
import { nodeRpc, nodeModelMenus, nodeSupports, nodeOnline, isSelfNode, nodeAgentStale } from "../node/registry.js";
import type { NodeOp } from "../node/protocol.js";
import { nodeOfflineNote } from "../node/offline-note.js";      // #1849 — 오프라인 원인 추정 한 문장
import { translateNodeRpcError } from "../node/rpc-error.js";
import { bindNodeSessionProjectOrKill, nodeProjectCreatePlan } from "../node/provision-remote.js";
import { createAppInstance, sessionInstanceStatus } from "../org/store/app-instances.js";   // 세션의 앱 인스턴스 정체성(#1954) · #4694 같은 id 복원
import { assertLaunchTasks, mayWriteSessionTasks } from "../v6/session-task-access.js";
import { bindSessionTask, ensureSessionTask, setSessionTaskOrder } from "../v6/session-task.js";   // #4084 세션 = 태스크
import { currentTenant } from "../org/tenant-context.js";
import { PRIMARY_TENANT_ID, setSessionWorkspace } from "../org/tenancy/registry.js";   // #1750 후속 — 세션→워크스페이스 정본
import { mintAppToken } from "../apps/principal.js";
import { prepareAppAssets } from "../apps/session-assets-gateway.js";   // #2165 — DB 를 타는 조각
import { gatewayUrl } from "../gateway-url.js";

const idOf = (u: LivelyUser): string => u.userId || u.email || "";

/** #1683 — 요청을 보낸 화면의 테마(해석된 dark|light). 헤더가 정본이고 바디는 폴백, 그 외엔 미지정(종전 동작). */
export function themeOf(req: { headers: Record<string, unknown> }, b: Record<string, unknown>): "dark" | "light" | undefined {
  return normalizeTheme(req.headers["x-lively-theme"]) ?? normalizeTheme(b.theme);
}

/**
 * 두 입구가 **같은 표로** 읽는 생성 요청 필드 — CreateInput 의 공통 부분(순수).
 *
 *  종전엔 홈·프로젝트 라우트가 body 를 각자 읽었고, 그래서 한쪽에만 있는 필드가 생겼다(theme·runtime·kind — 파일 머리말).
 *  입구 고유 필드는 호출자가 이 위에 덧붙인다: 홈 = rootKey·subpath(개인 루트)·invites·loginFor·loginProfile,
 *  프로젝트 = projectId·projectSrc·restrictRead·봉쇄된 subpath·rootKey "shared".
 *
 *  · kind(#2162) — HTTP 요청을 kind 로 옮기는 **유일한 경계**. 이후 모든 판정은 kind 하나만 본다(loginFor/appId 되짚기 금지).
 *  · harness — 비우면 createSession 이 400 으로 거절한다. 종전 프로젝트 라우트는 «셸» 로 접었는데, 그러면 하네스를
 *    빠뜨린 요청이 셸 세션이 되어 첫 지시가 **소리 없이 버려진다**(셸 세션엔 initialPrompt 가 없다). 잘못된 요청은 400 이 맞다.
 *  · writeVis(#1291 v2) — 안 읽으면 폼이 조용히 무시되고 사용자는 고른 대로 됐다고 믿는다. normalizeCap 이 모르는 값을
 *    null 로 접어 미지정(폴더 파생)으로 되돌린다.
 *  · theme(#1683) — 헤더가 정본(api() 가 모든 요청에 싣는다), 바디는 헤더를 못 싣는 경로(노드 relay 재생성 등)용 폴백.
 *  · initialPrompt — 하네스 입력창이 뜬 뒤 주입된다. cwd 는 rootKey/subpath 좌표이며 프로젝트 소속과 독립이다.
 *  · appId(#1780 D4) — 앱 세션. 존재·활성·grant 검증은 createSession(mintAppToken)이 하고 404/409/403 을 던진다.
 */
export function sessionInputFromBody(headers: Record<string, unknown>, b: Record<string, unknown>, caller?: LivelyUser): CreateInput {
  const creationOrigin = creationOriginForCaller(caller, b.purpose);
  const requestedKind = sessionKindFromRequest(b);
  return {
    creationOrigin,
    agentKey: initialAgentKey(b.agent_key),
    sessionAssets: sessionChoices(b.session_assets),
    sessionSettings: preferencesFor(sessionPreferences,b.session_settings),
    requestSettings: preferencesFor(requestPreferences,b.request_settings),
    label: String(b.label ?? ""),
    rootKey: String(b.rootKey ?? ""), subpath: String(b.subpath ?? ""),
    harness: String(b.harness ?? ""),
    flags: (b.flags && typeof b.flags === "object") ? b.flags as Record<string, unknown> : {},
    kind: requestedKind === "human" && creationOrigin?.purpose === "auxiliary" ? "auxiliary" : requestedKind,
    autoApprove: !!b.autoApprove,
    readOnly: !!b.readOnly,     // #1007 — 이 세션만 읽기전용(컨텍스트 스토어 쓰기 소거). 노드 세션도 relay 가 input 스프레드로 전파.
    incognito: !!b.incognito,   // #1007+ — 이 세션만 인코그니토(lively 전체 차단 + 훅 off). readOnly 보다 우선.
    writeVis: normalizeCap(b.writeVis as string) ?? undefined,
    theme: themeOf({ headers }, b),
    initialPrompt: typeof b.initialPrompt === "string" && b.initialPrompt.trim() ? b.initialPrompt.slice(0, 20_000) : undefined,
    // #3778 — 새 작업 창에서 사람이 지은 새 프로젝트 이름. 다듬기는 projectNameFromHuman 이 하므로
    //  여기서는 폭주만 막는다(200자 넘게 오면 그건 이름이 아니다).
    projectName: typeof b.projectName === "string" && b.projectName.trim() ? b.projectName.trim().slice(0, 200) : undefined,
    appId: String(b.appId ?? "").trim() || undefined,
  };
}

/** Resolve a claimed parent before creation. Missing/foreign parents do not change classification. */
export async function resolveCreationParent(input: CreateInput, headers: Record<string, unknown>, owner: string): Promise<void> {
  if (!input.creationOrigin) return;
  const id = sessionFromHeaders(headers as Record<string, string | string[] | undefined>);
  const parent = id ? await getSessionState(id) : undefined;
  input.creationOrigin.parentSession = ownedCreationParent(owner, parent);
}

/**
 * 두 입구가 **같은 모양으로** 답하는 생성 응답 — 세션과 함께 **서버가 넣을 첫 지시**를 싣는다(#4906 — #4794 후속, 순수).
 *
 *  화면(web/v2/quick-session.ts spawnSession)은 이 글을 그 세션의 첫 지시로 기억한다 — 세션 화면이 그 말을 대기 말풍선으로 그리고,
 *  터미널을 숨겨 붙였다가 하네스가 그렸고 **그 말이 실제로 제출된 뒤** 넘긴다(«다 쳤다» 알림의 머리 · 대화 기록 에코를 이 글과 맞춘다).
 *  그런데 서버가 지시를 짓거나 고치는 길이 있어 친 글과 다를 수 있다 — 종전엔 화면이 친 글만 기억해 어긋났다:
 *   · 태스크에서 연 세션 — 지시를 비워 보내면 «태스크 #id 진행해» + 본문으로 채운다(project-routes.ts). 화면은 기억할 글이 없어
 *     숨겨 붙이기를 못 타고, 하네스가 뜨는 몇 초 동안 빈 터미널을 보였다(#4794 §10-2).
 *   · 태스크 여러 개 — 순서 안내 + 1번 본문 + 친 글로 다시 짓는다. · 홈 첫 지시의 첨부를 프로젝트로 옮기면 좌표를 고친다(routes.ts).
 *     둘 다 «다 쳤다» · 에코 맞추기가 빗나가 그린 뒤 8초 유예로 넘어갔다.
 *  넣을 첫 지시가 없으면(빈 · 공백뿐) 싣지 않는다 — 화면은 종전대로 친 글(없으면 없음)을 쓴다. 옛 화면은 이 필드를 모른 채 무시한다.
 *  ⚠ 셸 하네스 · 로그인 세션(loginFor)엔 서버가 첫 지시를 넣지 않는데(sessions.ts createSession) 여기선 그 조건을 다시 보지 않는다 —
 *   화면에서 그 길로 첫 지시를 보내는 입구가 없다(run-picker 가 셸을 거르고, spawnSession 은 loginFor 를 안 보낸다). 종전에도 화면은
 *   친 글을 같은 조건 없이 기억했다. 그 입구가 생기면 이 판정을 createSession 과 한 술어로 묶는다.
 */
export function launchReply<T>(session: T, input: { initialPrompt?: unknown }): { session: T; initialPrompt?: string } {
  const p = input.initialPrompt;
  return typeof p === "string" && p.trim() ? { session, initialPrompt: p } : { session };
}

interface SessionInstanceOptions {
  kind: string | null | undefined;
  appId?: string | null;
  projectId?: number | null;
  title?: string | null;
}

/**
 * 세션이 섰다 — 그 세션의 **앱 인스턴스**를 세운다(#1954 후속 · #1780 v2.2 §2.5: 일반 세션 = ai-session 앱의 인스턴스).
 *  종전엔 웹에서 그 세션을 처음 열 때만 만들어져(lazy), CLI 로 띄우고 웹에서 안 연 세션은 인스턴스가 없었다 —
 *  그래서 좌측 목록이 '돌고 있는 세션'을 따로 훑어 그 구멍을 메워야 했다. 정체성은 세션이 태어날 때 정해진다.
 *  ⚠ 이 등록은 **게이트웨이에만** 있다 — sessions.ts(createSession)는 노드 에이전트 번들에 실리고 노드엔 DB 가 없다
 *   ('DB 없음' 계약, scripts/build-node-agent.mjs 화이트리스트). 그래서 박스·노드·핸드오프·복원이 공유하는 이 관문 한 곳에 둔다.
 *  subject 로 멱등하다(store createAppInstance) — 복원처럼 같은 세션이 다시 와도 하나다. 실패해도 세션은 산다.
 *  (#1631) export — 리브 킥오프(org/liv/kickoff.ts)가 서버에서 세션을 열 때 **같은 등록·바인딩**을 밟는다. 관문 밖에서
 *   세션을 여는 길이 생기면 이 둘을 반드시 함께 부른다(안 부르면 목록에 안 뜨고 primary 로 취급된다).
 */
export const registerSessionInstance = async (sessionId: string, owner: string, opts: SessionInstanceOptions): Promise<void> => {
  // Auxiliary sessions enter the home list only when opened in the UI.
  if (opts.kind === "auxiliary") return;
  await createAppInstance({ appId: opts.appId || "ai-session", owner, projectId: opts.projectId ?? null,
    subjectKind: "session", subjectRef: sessionId, title: opts.title || null })
    .catch((e) => logger.warn({ err: e, sessionId }, "앱 인스턴스 등록 실패(비치명) — 세션은 살아 있다"));
};

/**
 * #4694 — **같은 id 로 되살린** 세션의 인스턴스. registerSessionInstance 를 그대로 부르면 안 된다 — 그 upsert 는 있는 행을
 *  active 로 되살리며 상태 칸을 비운다(createAppInstanceTx): 사람이 «치움» 해 둔 세션이 일괄 복원으로 목록에 되올라오고(#3857 위반),
 *  목록에 이미 있던 인스턴스는 화면 상태를 잃는다. 그래서 지금 상태로 가른다:
 *   · 행 없음 → 세운다(목록에 서게) · 시스템이 닫은 행 → 다시 연다(세션이 다시 산다)
 *   · active → 그대로 · 사람이 치운 행 → **그대로**(보임 축은 사람만 바꾼다 — 직접 열면 화면의 멱등 생성이 연다)
 *  상태를 못 읽으면 아무것도 안 한다 — 모르는 채 세우면 치움을 풀 수 있다(목록은 열 때 화면이 다시 세운다).
 */
export const reviveSessionInstance = async (sessionId: string, owner: string, opts: SessionInstanceOptions): Promise<void> => {
  if (opts.kind === "auxiliary") return;
  const state = await sessionInstanceStatus(opts.appId || "ai-session", owner, sessionId)
    .catch((e) => { logger.warn({ err: e, sessionId }, "같은 id 복원: 인스턴스 상태를 못 읽었다(비치명) — 손대지 않는다"); return null; });
  if (state === "none" || state === "closed") await registerSessionInstance(sessionId, owner, opts);
};

// 세션 → 워크스페이스 정본 기록(#1750 후속) — 헤더를 못 싣는 표면(SSE·iframe·WS·훅·구 kit)이
//  이 맵(gw_session_map)으로 컨텍스트를 되찾는다. primary(무컨텍스트)는 행을 안 만든다(부재 = primary).
//  ⚠ 기록 실패는 **생성 실패로 승격**한다: 맵 없는 secondary 세션은 이후 헤더 없는 요청이 전부
//  primary 로 오귀속된다 — dev 실측('다온')이 정확히 그 사고라, 조용히 넘기지 않는다.
export const recordSessionTenant = async (sessionId: string, killOnFail?: () => Promise<unknown>): Promise<void> => {
  const t = currentTenant();
  if (!t || t.id === PRIMARY_TENANT_ID) return;
  try { await setSessionWorkspace(sessionId, t.id); }
  catch (e) {
    logger.error({ err: e, sessionId, ws: t.slug }, "세션 워크스페이스 맵 기록 실패 — 세션을 되물리고 생성을 실패시킨다");
    if (killOnFail) await killOnFail().catch(() => { /* 되물림 실패 — 세션이 남지만 다음 요청도 같은 DB 라 대개 함께 죽어 있다 */ });
    throw new HttpError(500, "세션이 속한 워크스페이스를 저장하지 못해 세션을 만들지 않았습니다. 다시 시도해 주세요.");
  }
};

// 노드 op 실패를 사용자에게 그대로 보여준다 — 노드측 예외(예: tmux 미설치 → spawn ENOENT)가 generic 500("internal_error")
//  으로 묻히면 원인 진단이 불가능하다(#869 haru 사례: 세션 생성 500 의 진짜 원인이 로그에만 있고 응답엔 안 나왔다).
//  오프라인·타임아웃은 전용 상태코드로, 그 외 노드측 오류는 502 로 메시지를 붙여 표면화한다.
//  (#1313 R46) 분기 캐스케이드는 node/rpc-error 의 translateNodeRpcError 로 수렴 — 이 사이트의 offline 판정은
//  **msg 동등성만**이다(provision-remote 쪽의 `|| !nodeOnline(nodeId)` 추가조건 없음). 상태코드·문구는 원문 그대로.
export async function relayNodeOp<T>(nodeId: string, op: NodeOp, args: Record<string, unknown>): Promise<T> {
  try {
    return await nodeRpc<T>(nodeId, op, args);
  } catch (e) {
    const msg = (e as Error)?.message ?? String(e);
    // 낡은 번들 힌트(#1541) — op 은 있는데(기준선 create 등) 구현이 새 규약을 몰라 낯선 오류를 던지는 케이스가 있다
    //  (실측: sessionDir 이전 번들이 rootKey 빈 값으로 "허용되지 않은 루트입니다"). caps(#905 C4)로는 못 잡는 축이라,
    //  실패 시점에 "이 노드가 서빙 번들보다 낡았나"를 확인해 **다음 행동**(노드 재시작 → #1713 자가 갱신 부트스트랩)을 붙인다.
    //  판정 실패(DB 등)는 힌트 없이 원문 그대로 — 거짓 힌트가 더 나쁘다.
    const stale = await nodeAgentStale(nodeId).catch(() => false);
    const staleHint = stale ? " (이 노드의 프로그램이 오래된 버전입니다 — 그 PC 에서 노드를 다시 시작하면 최신으로 갱신되고, 그 뒤로는 자동으로 유지됩니다.)" : "";
    throw translateNodeRpcError(msg, {
      offline: "노드가 오프라인입니다 — 그 PC 의 lively 노드 연결을 확인하세요.",
      timeout: "노드 응답 시간 초과",
      // 미지원(#905 C4) — **실행 실패가 아니다.** 502 "노드에서 실행 실패"로 뭉개면 사용자는 뭔가 터진 줄 알고
      //  재시도하는데, 실제로는 그 노드 에이전트가 낡아 그 기능 자체가 없는 것이다. 할 일이 완전히 다르다.
      unsupported: (unsupportedOp) => `이 노드의 에이전트가 낡아 '${unsupportedOp}' 를 지원하지 않습니다 — 그 PC 에서 노드를 다시 설치·업데이트하세요.`,
      //  #6824 — 화면은 이 답을 받으면 쉬는 세션을 종료하거나 중앙에서 열도록 고르게 한다(web/v2/computer-full.ts). 그 창이 없는 화면에는 이 글이 그대로 보인다.
      full: { text: "그 컴퓨터에 세션을 열 메모리가 남아 있지 않습니다. 쓰지 않는 세션을 종료한 뒤 다시 열거나, 중앙 컴퓨터에서 새 세션을 여세요.", node: nodeId },
      failed: (m) => `노드에서 실행 실패: ${m}${staleHint}`,
    });
  }
}

// 노드 세션 생성 게이트(#869) — 노드 실재·활성·연결 + **소유 또는 관리자 지정 공유**(#1540, nodeOpenTo).
//  초대는 호출자가 구성원 디렉터리로 검증해 노드엔 '검증된 목록'만 넘긴다(노드는 DB 가 없어 스스로 검증 불가 —
//  F7 정책/실행 분리).
//  ⚠ admin 우회를 **제거했다**(종전엔 관리자가 남의 개인 PC 에 세션을 열 수 있었다). 이 정책이 지키려는 게
//   정확히 '남의 컴퓨터에서 코드가 도는 것'이고, 그럴 사람은 대개 관리자다. 관리자는 공유를 켜고 쓰면 된다 —
//   그 편이 배지·감사로 드러난다. (#3626 — 프로젝트 입구도 이제 이 한 게이트를 지난다.)
//   노드 **관리**(토글·회전·삭제)의 admin 권한은 그대로다 — 관리 ≠ 사용.
export async function requireCreatableNode(requesterId: string, nodeId: string, harness?: string): Promise<void> {
  const n = await getNode(nodeId);
  if (!n) throw new HttpError(404, "컴퓨터를 찾을 수 없습니다. 목록에서 지워졌을 수 있습니다. 다른 컴퓨터를 선택해 주세요.");
  if (!n.enabled) throw new HttpError(404, "선택한 컴퓨터는 사용이 꺼져 있습니다. 다른 컴퓨터를 선택해 주세요.");
  // #2108 — 이 노드가 게이트웨이 자신이면 거절한다(피커에선 이미 빠졌고, 여기는 옛 화면·북마크·API 용).
  //  ⚠ 조용히 '중앙'으로 옮기지 않는다 — 노드와 박스는 같은 머신이어도 워크스페이스 뿌리가 다를 수 있어,
  //   말없이 옮기면 사람이 고른 것과 **다른 폴더**에서 세션이 열린다(#2022 가 세운 원칙: 모르면 멈춘다).
  if (isSelfNode(nodeId)) {
    throw new HttpError(409, `${nodeId} 컴퓨터는 라이블리 서버를 실행하고 있습니다. 목록에서 [중앙 컴퓨터]를 선택해 주세요.`);
  }
  if (!nodeOpenTo(n, requesterId)) {
    throw new HttpError(403, "쓸 수 없는 컴퓨터입니다. 내가 연결했거나 관리자가 팀에 공유한 컴퓨터를 선택해 주세요.");
  }
  // #1849 — 새 세션을 못 여는 것도 같은 뿌리다(실측: 사용자는 "세션도 안 열림"으로 겪었다).
  //  왜 오프라인인지 추정이 서면 함께 말한다 — 이 자리가 사용자가 실제로 막히는 지점이다.
  //  #6707 — 격리 실행 환경은 쓰지 않으면 꺼 둔다. 그 기기의 앱에 깨워 달라고 하고 붙을 때까지 기다린다.
  if (await ensureGuestAwake(n)) { await lendLogins(n, harness); return; }
  if (!nodeOnline(nodeId)) {
    const extra = await nodeOfflineNote(nodeId).catch(() => null);
    throw new HttpError(409, "선택한 컴퓨터가 연결돼 있지 않습니다. 컴퓨터가 켜져 있고 라이블리가 실행 중인지 확인해 주세요." + (extra ? `\n\n${extra}` : ""));
  }
}

/**
 * 격리 실행에 세션을 띄우기 직전에 부른다. 거기서 도는 세션도 중앙에 해 둔 AI 로그인을 쓴다(#6745) — 토큰이 끝나 가면 새로 받아 두고, 방금 다시
 *  로그인했으면 그것이 간 다음에 돌아온다(#6999: 끊긴 로그인으로 켜진 코덱스는 곧바로 꺼진다). 새 격리에서 코덱스가 중앙 로그인을 빌릴 때만 확인이나 전달 실패를 알리고 실행을 멈춘다.
 */
export async function lendLogins(n: OrgNode | null | undefined, harness?: string): Promise<void> {
  if (!n || !guestOf(n.guest)) return;
  const check = harness === "codex" && !nodeModelMenus(n.id)?.codex
    ? async () => (await import("../ai-accounts/login-state.js")).loginState.central({ userId: n.owner_member } as LivelyUser, null)
    : undefined;
  await (await import("../ai-accounts/guest-login.js")).guestLogins().then((g) => g.beforeSession(n.id, n.owner_member, check));
}

/** 원격 ExecutionHost에는 조직 DB가 없다. 게이트웨이가 앱 권한·토큰·자산을 확정해 내부 봉투로 넘긴다. */
export async function prepareRemoteAppSession(input: CreateInput, memberId: string): Promise<CreateInput> {
  if (!input.appId) return input;
  // 자산 무결성을 먼저 확인한 뒤 토큰을 굽는다. 자산 오류 때문에 사용되지 않는 자격이 생기는 시간을 줄인다.
  const [assets, gw] = await Promise.all([prepareAppAssets(input.appId), gatewayUrl()]);
  const { token } = await mintAppToken(memberId, input.appId, "app-spawn-remote");
  return { ...input, appSession: { appId: input.appId, token, gatewayUrl: gw, assets } };
}

// #1746 — 세션 행의 하네스별 대화창 능력(읽기·승인). 목록과 생성 응답이 **같은 함수**로 만든다 — 갈리면 방금 만든 세션만 화면이 잘못 열린다.
export const withChatFields = <T extends { harness?: string }>(s: T): T => Object.assign(s, { chat: chatIoCaps(String(s.harness || "")) });

/**
 * #4084 세션 = 태스크 — 프로젝트에 붙은 세션에 **태스크를 붙인다**. 두 갈래뿐이다:
 *   · `taskId` 가 왔다(사람이 태스크에서 [세션 열기]) → 그 태스크를 잇는다. 새로 만들지 않는다.
 *   · 아니면 → **지금 이 세션의 이름으로 만든다**(ensureSessionTask).
 *
 *  ★ 2026-09-20 정정 — 만드는 자리를 이름짓기(relabelSession)에서 **여기로** 옮겼다. 종전엔 AI 가 `session_rename`
 *   을 불러 주어야만 태스크가 생겨서, 배포 당일 실측에서 프로젝트 세션 6개 중 3개만 생겼다(나머지는 서버 규칙
 *   이름만 달고 있었다 — 화면엔 이름이 보이니 사람 눈엔 «지어진» 세션이다). 세션 생성은 **서버가 반드시 지나는
 *   자리**라 여기 붙이면 모델 재량이 사라진다. 이름이 더 좋아지면 relabelSession 이 태스크 이름을 따라 바꾼다.
 *
 *  이름이 세션 id 그대로면(첫 지시가 없어 규칙 이름조차 못 지은 세션) 만들지 않는다 — 빈 태스크를 쌓지 않는다.
 *  **비치명**: 세션은 이미 살아 있다. 실패하면 로그만 남기고 세션은 그대로 둔다(태스크는 나중에 `session_task` 가 만든다).
 */
async function attachLaunchTask(session: { id: string; label?: string | null }, user: LivelyUser, input: CreateInput): Promise<void> {
  const owner = idOf(user);
  if (!mayWriteSessionTasks(user, input)) return;
  const projectId = Number(input.projectId);
  const taskId = Number(input.taskId ?? 0);
  if (taskId > 0) {
    const bound = await bindSessionTask({ sessionId: session.id, owner, taskId, user, projectId })
      .catch((e) => { logger.warn({ sessionId: session.id, taskId, err: (e as Error)?.message }, "세션 태스크 잇기 실패(비치명)"); return null; });
    if (!bound) { logger.warn({ sessionId: session.id, taskId }, "세션 태스크를 잇지 못했다 — 이름을 지을 때 새 태스크가 생긴다"); return; }
    // #4135 — 여러 개를 순서대로 맡겼다. 1번은 방금 이었다(지금 하는 것) — 나머지는 순서 목록으로.
    const ids = Array.isArray(input.taskIds) ? input.taskIds.map(Number).filter((n) => n > 0) : [];
    if (ids.length > 1) {
      const set = await setSessionTaskOrder({ sessionId: session.id, owner, taskIds: ids, user, projectId })
        .catch((e) => { logger.warn({ sessionId: session.id, err: (e as Error)?.message }, "세션 태스크 순서 싣기 실패(비치명)"); return null; });
      if (!set) logger.warn({ sessionId: session.id, ids }, "세션 태스크 순서를 싣지 못했다 — 1번만 이어졌다");
    }
    return;
  }
  // 사람의 작업 세션만(#2162) · 조직에 아무것도 안 남기는 세션은 제외(읽기전용·인코그니토 — 훅도 안 도는 자리다).
  if (!isWorkSession(input.kind)) return;
  const label = String(session.label ?? "").trim();
  if (!label || label === session.id) return;
  const task = await ensureSessionTask({ sessionId: session.id, owner, name: label, user, projectId })
    .catch((e) => { logger.warn({ sessionId: session.id, err: (e as Error)?.message }, "세션 태스크 생성 실패(비치명)"); return null; });
  if (task?.created) logger.info({ sessionId: session.id, task: task.id, name: task.name }, "세션 = 태스크: 태스크를 만들었다");
}

export interface LaunchOpts {
  /** 화면 입력이 아닌 호출 서버가 시작 경로를 확인한 경우에만 지정한다. */
  source?: import("../agent-runtime/launch-plan.js").LaunchSource;
  /** 서버가 요청자의 소유를 확인한 대화를 복제·전환할 때에만 선택 범위를 이어받는다. */
  previousId?: string;
  requestHeaders?: Record<string, unknown>;
  /** 실행 노드(#1744). '' = 중앙 컴퓨터(기본). 노드면 그 PC 에서 세션이 뜨고 첫 지시는 노드가 로컬로 넣는다. */
  nodeId: string;
  /**
   * 노드 세션의 **검증된** 초대 스냅샷 — 홈은 body.invites 를, 프로젝트는 현재 멤버(생성자∪팀원)를 validateInvites 로
   *  거른 것. 노드는 프로젝트 무지(DB 없음)라 owner∪invites 로만 가시성을 판정하므로, 이 스냅샷이 다른 멤버의
   *  공동입장을 성립시킨다(멤버십 변경은 세션 재생성 전까지 미반영 — 중앙 세션은 동적. 알려진 한계).
   *  중앙 세션은 쓰지 않는다 — createSession 이 input.invites 를 스스로 검증한다.
   */
  invites: string[];
  /**
   * 노드 갈래에서 create 대신 보낼 op(#4135 세션 복제 = "forkSession"). 없으면 종전대로 create / createAppSession.
   *  ⚠ 호출자가 **그 노드가 이 op 를 선언했는지 먼저 확인**한다(session-fork.forkRefusal) — 여기는 보내기만 한다.
   */
  nodeOp?: NodeOp;
  /**
   * 노드 갈래의 hostProfile 을 부르는 쪽이 이미 정했으면 그 값(#5925 — 복제 기록을 그 PC 에 둘 자리와 **한 값**이어야 한다).
   *  없으면 종전대로 여기서 정한다(nodeHostProfile).
   */
  hostProfile?: boolean;
}

/** 생성 응답의 세션 한 장 — 노드 세션이면 그 좌표(node)가 붙는다. */
//  ⚠ 노드 좌표는 목록 행(SessionInfo.node — id·name·online·platform)과 달리 **id·online 만** 싣는다(종전 생성 응답 그대로 —
//   화면은 created-cache 로 이 한 장을 첫 그림에 쓰고, 이름·platform 은 목록 갱신·노드 맵이 채운다).
export type LaunchedSession = Omit<SessionInfo, "node"> & { node?: { id: string; online: boolean } };

/**
 * 세션을 **만들고 등록한다** — 두 입구의 공통 뒷일. 입력은 호출자가 sessionInputFromBody 위에 입구 고유 필드를 얹어 준다.
 *
 *  노드 갈래(그 PC 에서 뜬다):
 *   ① 게이트(requireCreatableNode) ② hostProfile(#1541 — member 노드 && 생성자=주인이면 그 PC 의 네이티브 하네스 설정 그대로;
 *   조회 실패 = false, 주입 유지) ③ 앱 세션이면 토큰·자산 선계산(prepareRemoteAppSession) ④ 프로젝트 세션이면 첫 지시를
 *   create 에서 떼어 **DB 소속을 쓴 뒤** 넣는다(#1867 nodeProjectCreatePlan — 안 그러면 노드의 첫 훅이 아직 없는 소속을
 *   보고 또 프로젝트를 만든다; 소속 없는 세션은 종전대로 create 가 바로 넣는다) ⑤ relay create ⑥ 워크스페이스 맵·앱 인스턴스
 *   ⑦ 프로젝트 소속 확정(bindNodeSessionProjectOrKill — 실패면 방금 만든 세션을 죽이고 503) ⑧ desired-state 미러(#1791 —
 *   정본은 게이트웨이가 쓴다, 노드엔 DB 가 없다. 죽어도 '복원 가능(그 노드)'로 남는 근거) ⑨ 보류한 첫 지시 주입(신뢰 대화상자
 *   자동 수락은 라이블리가 만든 자리에서만 — autoTrustWorkspace).
 *  중앙 갈래: createSession → 워크스페이스 맵 → 앱 인스턴스.
 */
export async function launchSession(user: LivelyUser, input: CreateInput, opts: LaunchOpts): Promise<LaunchedSession> {
  const me = idOf(user);
  if (input.taskId || input.taskIds?.length) assertLaunchTasks(user, input);
  checkAgentSession(user, input);
  checkOpening(user, input);
  if (user.sessionCredential) {
    const {assertChildScope}=await import("../agent-runtime/session-settings.js");
    const scope=await assertChildScope(user,input.sessionAssets);
    // 앱 전용 대화는 기본 앱의 도구를 받지 않는다.
    if (scope.apps_off?.length && !input.appId) {
      input.sessionAssets = scope;
      checkOpening(user, input);
    }
  }
  // 태스크·첨부를 반영한 뒤 노드와 중앙이 갈라지기 전에 한 번만 적용한다.
  if (input.requestSettings) {
    input.initialPrompt = requestMessage(input.initialPrompt ?? "", input.requestSettings);
    if (input.initialPrompt.length > 20000) throw new HttpError(400,"답변 방식을 포함한 첫 요청은 20,000자까지 입력해 주세요.");
  }
  if (opts.requestHeaders) await resolveCreationParent(input, opts.requestHeaders, me);
  const nodeId = String(opts.nodeId || "").trim();
  if (nodeId) {
    await requireCreatableNode(me, nodeId, input.loginFor ? undefined : input.harness);
    const hostProfile = opts.hostProfile ?? await getNode(nodeId).then((n) => !!n && nodeHostProfile(n, me)).catch(() => false);
    const remoteInput = await prepareRemoteAppSession(input, me);
    const op: NodeOp = opts.nodeOp ?? (input.appId ? "createAppSession" : "create");
    const plan = nodeProjectCreatePlan(remoteInput, !!input.projectId && nodeSupports(nodeId, "injectFirstPrompt"));
    //  #4135 — 세션 id·훅·MCP 토큰은 게이트웨이가 여기서 굽는다(노드는 DB 가 없다). user 객체는 relay 에 싣는 것과 같아야 한다(접두어).
    const relayUser = { userId: me } as LivelyUser;
    let revokeIssued: (() => Promise<void>) | undefined;
    const session = await withPreissuedIdentity(relayUser, plan.createInput, (created, revoke) => {
      revokeIssued = revoke;
      return openConversationSession(created, me, nodeId,
        () => {
          // 대화 메모는 게이트웨이의 안내에서만 읽고 이번 답변 방식은 이미 첫 지시에 들어갔다.
          const {sessionSettings:_session,requestSettings:_request,...remote}=created;
          return relayNodeOp<SessionInfo>(nodeId, op, { user: relayUser, input: { ...remote, invites: [], hostProfile }, invites: opts.invites });
        },
        (id) => relayNodeOp(nodeId, "kill", { user: { userId: me }, id }), opts.source, opts.previousId, plan.deferredPrompt ?? undefined);
    });
    await recordSessionTenant(session.id, async () => {
      const stopped = await relayNodeOp<{ ok?: boolean }>(nodeId, "kill", { user: { userId: me }, id: session.id });
      if (stopped?.ok === true) await revokeIssued?.();
    });
    await registerSessionInstance(session.id, me, { kind: input.kind, appId: input.appId, projectId: input.projectId, title: session.label });
    if (input.projectId && input.projectSrc !== "org") {
      await bindNodeSessionProjectOrKill({
        nodeId, sessionId: session.id, requester: me, harness: session.harness || input.harness, projectId: input.projectId, revokeIssued,
      });
      // #4084 — 소속을 쓴 **뒤**, 보류한 첫 지시를 넣기 **전**에 태스크를 붙인다(첫 턴 문맥에 태스크가 실린다).
      await attachLaunchTask(session, user, input);
    }
    // 노드에 보낸 임시 제목과 출처를 복원용 기록과 첫 화면에도 그대로 쓴다(구 노드는 출처를 돌려주지 않는다).
    await mirrorNodeSession({ ...session, invites: opts.invites }, nodeId, plan.createInput, me);
    if (plan.deferredPrompt) {
      // 첫 지시도 후속 지시와 같은 전달기를 쓴다.
      const { deliverPrompt } = await import("./deliver-prompt.js");
      await deliverPrompt(session.id, plan.deferredPrompt, {
        createdNodeSession: session,
        nodeId, firstPromptTrustOk: autoTrustWorkspace({ projectId: input.projectId, subpath: input.subpath, rootKey: input.rootKey, kind: input.kind }),
      }).catch((e) => logger.warn({ id: session.id, err: (e as Error)?.message }, "노드 첫 지시 전송 실패 — 세션은 살아 있습니다"));
    }
    await rememberUsedModel(me, { owner: me, kind: input.kind, harness: session.harness, flags: session.flags });
    return { ...withChatFields(session), node: { id: nodeId, online: true },
      kind: input.kind, creationOrigin: input.creationOrigin, labelSource: session.labelSource ?? plan.createInput.labelSource };
  }
  const session = needsOpening(input)
    ? await withPreissuedIdentity(user, input, (created) => openConversationSession(created, me, null,
      () => createSession(user, created), (id) => killSession(user, id, {}), opts.source, opts.previousId))
    : await createSession(user, input);
  // #4084 — 중앙 세션은 createSession 이 소속을 이미 썼다. 첫 지시는 하네스 입력창이 뜬 뒤(수 초) 들어가므로 여기서
  //  붙이면 첫 턴 문맥에 태스크가 실린다. 첫 지시 본문도 태스크 번호를 말하므로 경합해도 모델은 자기 일을 안다.
  if (input.projectId && input.projectSrc !== "org") await attachLaunchTask(session, user, input);
  await recordSessionTenant(session.id, () => killSession(user, session.id, {}));
  await registerSessionInstance(session.id, me, { kind: input.kind, appId: input.appId, projectId: input.projectId, title: session.label });
  await rememberUsedModel(me, { owner: me, kind: input.kind, harness: session.harness, flags: session.flags });
  return { ...withChatFields(session), kind: input.kind, creationOrigin: input.creationOrigin };
}
