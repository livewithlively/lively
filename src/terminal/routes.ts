import { sendWithModelMemory } from "./model-use-observer.js";
import { getLastUsedModels, rememberUsedModel } from "./last-used-model.js";
// 중앙 박스 — 터미널 세션 매니저 정문. ([[central-box-design]] 경로 D: ttyd 대신 xterm.js+node-pty 깊은 통합)
// REST(/api/ui/terminal/*, Bearer) = 세션 목록·생성·이름변경·삭제 + 설정(루트·하네스 카탈로그).
// WS(/terminal/ws, ticket 쿠키) = PTY 스트림(terminal-pty.ts). 브라우저는 Authorization 헤더를 WS/네비에
// 못 실으므로, Bearer 로 인증된 멤버에게 HttpOnly 티켓 쿠키(userId 보유)를 발급해 WS 소유권 판정에 쓴다.
import { normalizeSessionKind } from "../sessions/session-kind.js";
import { stageSessionCarry, type SessionCarry } from "../sessions/gateway-capabilities.js";
import { creationFieldsForViewer, ownedCreationParent } from "../sessions/session-creation.js";
import { markSessionAuxiliary, saveStoredSessionInvites } from "../sessions/session-state.js";
import { permits } from "../auth/permissions.js";
import { carriedSourceOf } from "../sessions/session-label-source.js";   // #4418 — 복원이 원래 이름의 출처를 잇는다
import type express from "express";
import type { Server } from "node:http";
import { sessionOrBearer } from "../auth/http-auth.js";
import type { BearerVerifier } from "../auth/bearer.js";
import path from "node:path";
import type { LivelyUser } from "../context.js";
import { hiddenProjects } from "../v6/visibility.js";
import { invitesWithout, leaveRefusal, newInvitees, notifySessionInvitees } from "./session-invite.js";   // #3870 — 초대 알림 · 초대받은 사람의 나가기   // #3870 — 초대받은 사람의 복제: 그 세션 프로젝트를 지금 볼 수 있나
import { withPreissuedIdentity } from "./node-session-preissue.js";   // #4135 — 노드 세션의 id·훅·MCP 토큰은 relay 전에 게이트웨이가 굽는다
import { createHash } from "node:crypto";
import { boundTenantId, withTx, type Db } from "../db/client.js";
import { SINGLE_TENANT_ID } from "../db/tenant-column.js";
import { resolveRootPath, sessionTokenLabels } from "./profiles.js";
import { hookReportId } from "./session-harness-home.js";
import { prepareSessionTermination } from "../agent-runtime/session-termination.js";
import { wrap, HttpError } from "../http/rest-util.js";
import { aiLoginStep, isAiLoginHarness, parseAiLogin, type AiLoginHarness } from "./ai-login-flow.js";   // #2055 터미널 없는 AI 로그인
import { cancelAiLogin, dropLoginSession, pasteAiLogin, readAiLogin, startAiLogin, touchHarnessSeat } from "./ai-login-run.js";
import { isHeadlessLoginHarness, type HeadlessLoginHarness } from "./headless-login-flow.js";   // #4051 사람 없이 도는 작업의 자격을 화면에서
import {   // #5965 — 헤드리스 발급 · 판 위임 · 로그인 자리 한 벌(AI 도구 me_headless_login 과 같이 쓴다)
  headlessLoginCancel, headlessLoginPaste, headlessLoginStart, headlessLoginState, headlessAccountOf, headlessMemberOf, headlessStatusOf,
  loginJobCancelFor, loginJobPasteFor, loginJobStartFor, loginSeatOf, seatDepsOf, type LoginPurpose,
} from "./headless-login-service.js";
import { logger } from "../log.js";
import { applyNotice, closeAbandoned, eventRef, observeInput, observeRestore, recordNotice, requireHandoffReclaim } from "../agent-runtime/session-ledger.js";
import { reportLocal } from "../agent-runtime/local-session.js";
import { carrySessionDismissals, carrySessionParticipation, closeSessionAppInstances } from "../org/store/app-instances.js";   // 세션의 앱 인스턴스 정체성(#1954)
import { accountRoutesActive, publishNotify, sessionEventKey } from "../v6/notify-bus.js";
import { hereSlug, notifyAccountOf } from "../v6/notify-scope.js";
import { harnessInstalled } from "./harness-installed.js";   // #4970 — 설치 여부(게이트웨이 전용 — 노드 번들 밖)
import { cleanModelMenus, effortAllowed, exactModel, modelEfforts, type ModelMenus } from "./harness-models.js";   // #5962 — 그 컴퓨터의 모델 목록
import { lentCodexMenu, memberModelMenus } from "./member-model-menus.js";
import { sessionModelMenu } from "./session-model-menu.js";
import { makeTurnNotifier } from "./turn-done-notify.js";   // #5964 — «작업 끝» 을 정말 끝났을 때만
import { phaseNotifyName, type NotifySessionInfo } from "./session-notify-name.js";
import { CONNECT_HELPER_MARK, helperIdsOf, isHelperLaunch, markHelperRows } from "../sessions/connect-helper.js";
import { NOTIFY, phaseEventKind, sessionNotifyName } from "../../kit/client-core/notify.mjs";
import { pushSessionPhase } from "../push/dispatch.js";   // #6197 휴대폰 푸시 — 데스크톱 배너와 같은 사건
import type { SessionPhaseChange } from "./phase.js";
import { prepareMemberSeat, awaitMemberSeat } from "./login-seat-prep.js";   // #4970 — 로그인 전 서버 계정(게이트웨이 전용)
import { roots, HARNESSES, listSessions, listRestorableSessions, createSession, killSession, editSession, applyValidatedInvites, canAttach, isReportedPhase, isBgCount, isReportedSched, getSessionLabel, getSessionProject, sessionDir, sessionGone, sessionGoneVerdict, profileStatus, profileStatusFor, provisionProfile, provisionMemberOs, memberOsStatus, recentMemberOsStatus, aiAccountStatus, recentAiAccounts, aiAccountLogout, aiLoginCheck, ensureMemberOsUser, sessionOsUser, harnessHasCredential, validateInvites, type SessionInfo, type CreateInput } from "./terminal-sessions.js";
import { SESSION_STARTING_GRACE_MS } from "./sessions.js";   // #4065 — 갓 만든 세션을 «중단됨» 으로 내지 않는 창(배럴 비노출 — 모듈에서 직접)
import { locateTranscript } from "./harness-io/locate.js";              // #1437 ② — 복원 정밀재개의 대화 존재 확인을 소유자 실행환경(중계)에서
import { sessionPromptsFromTranscript } from "./session-prompts.js";   // #4135 — 💬 질문 목록의 비-claude 갈래
import { transcriptFsFor, type TranscriptFs } from "./harness-io/transcript-fs.js";   //  하기 위한 파사드(chat-routes 대화창과 같은 관문)
import { resolveSessionDir } from "../sessions/session-desired.js";
import { getSessionState, setClaudeSessionId, markSessionExited, markSessionEnded, markSessionSuperseded, resolveSessionSuccessor, retiredSessionIds, conversationPeers, clearSessionStopNote, switchSessionAi, switchedFromFiles, type SessionState } from "../sessions/session-state.js";   // #2231 — 복원된 옛 id 는 지우지 않고 이정표로 남긴다 · #3891 같은 대화를 도는 세션 후보
import { harnessEndVerdict, markLaunchFailed } from "../sessions/session-end.js";   // #4783 — 하네스가 스스로 끝났다는 런처 보고의 판정(순수) · #6999 시작하지 못한 세션의 목록 줄
import { conversationHolderOnNode, heldRestoreMessage } from "./restore-held.js";   // #6163 — 대화를 쥔 프로세스가 살아 있으면 복원이 새로 띄우지 않는다
import { agentHistory, confirmAgentCopy, historyRefusal, neverUsed, prepareEmptyHandoff, requireAgentReady, unopenedCopy, type AgentHandoff } from "../agent-runtime/session-agent-handoff.js";
import { restoreKey, restoreSerial } from "./restore-line.js";   // #6827 — 자동 다시 열기와 같은 줄에 선다
import { adoptVerdict, type AdoptProbe } from "./restore-adopt.js";   // #3891 — 복원을 다시(또는 동시에) 불러도 같은 대화를 둘로 만들지 않는다
import { foreignReportReply } from "../sessions/nested-harness.js";   // #6123 — 세션 안에서 띄운 다른 AI 의 보고는 박스의 것이 아니다
import { convIdFromTranscriptPath, mayForgetOldState, mappingReportStatus } from "../sessions/conv-mapping.js";   // #2122 — 복원이 대화 매핑을 잃지 않게 하는 순수 규칙 · #2151 — 매핑 보고 응답 규약 // #1059 E — restorable 세션 복원(+정밀 UUID 매핑·정상종료 표시)
import { currentTenant } from "../org/tenant-context.js";
import { restoreMeasureMiddleware } from "./restore-measure.js";   // #4697 T7 — 복원 측정 한 줄
import { PRIMARY_TENANT_ID, clearSessionWorkspace, sessionWorkspaceIds, sessionInWorkspace } from "../org/tenancy/registry.js"; // #1750 후속 — 세션→워크스페이스 정본 / #1875 목록 격리
import { listManagedSessions } from "../sessions/managed-sessions.js"; // #1059 F — 관리탭 세션목록에서 managed 표시(회수 제외)
import { registerSessionLedgerRoute } from "./session-ledger.js";   // #2544 — 브로커용 세션 장부(사용자 auth 대신 테넌트 비밀로 연다)
import { registerAgentJobRoutes } from "../agent-jobs/routes.js";   // #4490 — 작업 컨테이너 판의 콜백(작업별 비밀로 연다)
import { registerSessionHostRoute } from "../node/session-host-route.js";   // #2600 T2 d5 — 브로커용 세션 호스트 자격 창구(같은 문)
import { mergeSessionViews } from "../sessions/session-merge.js"; // #1716 — 출처가 겹쳐도 세션 카드는 1장
import { recordUsage } from "./usage-store.js"; // 세션 사용량(rate-limit 소진율) — statusLine 훅이 계정 단위로 보고
import { sessionPrompts, searchPrompts, searchPromptsHybrid } from "./terminal-transcript.js";
import { activeEmbeddingProvider } from "../v6/search-util.js";
import { setupPtyUpgrade } from "./terminal-pty-upgrade.js";   // #2165 — 테넌시를 아는 업그레이드 핸들러는 게이트웨이 전용 모듈
import { issueTicket, lookupTicket, TICKET_COOKIE, TICKET_TTL_MS } from "./ticket.js";
import { registerTerminalFiles } from "./terminal-files.js";
import { listMembers, getRuntimeConfig } from "../org/store.js";
import { isProjectSessionDir } from "../project/project-fs.js";
import { sessionVisible } from "./write-cap.js";   // #5598 — 끝난 세션 메타도 목록 · 입장과 같은 자
// #2116 — 죽은 세션 메타의 '남에게도 보이나' 판정을 다른 게이트와 **같은 술어**로 맞춘다(cwd 축).
// #5598 — 끝난 세션 메타를 소유자 · 관리자 밖의 사람에게 낼지: 목록 · 입장과 같은 자(sessionVisible).
//  종전 sharedByFolder(«프로젝트 폴더에서 돌았나») 는 초대 없이도 누구에게나 냈다(#452 공동 세션 잔재).
const viewerSeesFor = async (uid: string): Promise<(st: DeadSessionStateLike) => boolean> => {
  const hidden = await hiddenProjects(uid).catch(() => undefined);
  return (st) => sessionVisible({ owner: st.owner, invites: st.invites, dir: st.dir, projectId: st.project_id }, uid, hidden);
};
// 분산 노드(#869) — 원격 노드 세션의 목록 병합·CRUD 위임. 정책(소유·초대 검증)은 여기, 실행은 노드(F7).
import { nodeSessionsFor, nodeRpc, nodeSupports, nodeHarnessList, nodeCanAttach, nodeOnline, nodeSessionGone, noteStopAsked, isSelfNode, isSessionHostNode, liveNodes, nodeOfSession, nodeSessionHarness, gatewayDefersHere, listCentralSessions, remoteNodeOfSession, nodePlatform } from "../node/registry.js";
import type { NodeSessionInfo } from "../node/registry.js";
import { reportSessionActivity, relayedChange } from "./session-activity-relay.js";   // #2600 T2 d6 — 하네스 활동 보고를 그 세션의 호스트에
import { placedNode } from "./session-place.js";
import { relayNodeId, sessionRelayNodeId, sameTmuxCoordinate, isBoxSessionRow } from "../node/self-node.js";   // #2592 — 셀프 노드 좌표는 릴레이 지시가 아니다(중앙 경로로 접는다) · #2636 — 화면이 안 준 좌표는 서버가 되찾는다 · #3745 — 박스 세션엔 세션 호스트 좌표도 같은 tmux 다
import { cleanEditLabel, sessionEditPath, storedLabelRefusal } from "./session-edit-path.js";   // #4632 — 세션 고치기가 노드 · 기록 · 중앙 중 어디로 가나(순수)
import type { NodeOp } from "../node/protocol.js";
import { knowsModel, normalizeTheme } from "./catalog.js"; // #1683 테마 값 정규화
import { pcOperation } from "./pc-login.js";
import { centralAccountIdentity } from "./profiles.js";
import { accountIdentity } from "../node/ai-account-identity.js";
import { getMember } from "../org/store/members.js";
import { deviceAuthUrl, validPcAction } from "../node/pc-ai.js";
import { getNode, listNodes } from "../node/store.js";
import { bindNodeSessionProjectOrKill } from "../node/provision-remote.js";   // #4135 — 복원된 노드 세션도 소속을 DB 에 확정한다(생성 ⑦ 과 같다)
import { askGuestHarness, ensureGuestAwake, guestOf, guestStarting, guestWakeable } from "../node/guest.js";   // #6707 고객 기기의 격리 실행 환경
import { nodeOfflineNote } from "../node/offline-note.js";   // #1849 — 오프라인 원인 추정 한 문장
import { restoreProjectRef } from "./restore-project.js";
import { sameIdRestoreOn } from "./restore-same-id.js";   // #4694 — 복원을 같은 세션 id 로 하나(판정 한 자리)
import { getProjectRow } from "../v6/project-store.js";   // #2549 — 삭제된 프로젝트의 세션도 되살린다(행 유무만 묻는 가벼운 조회)
import { nodeHarnesses } from "../node/protocol.js";   // #1713 — 노드별 하네스 가용성(미보고 → 기준선)
import { nodeOpenTo, nodeHostProfile } from "../node/node-access.js";
import { createShellProject, firstPromptProjectPlan, launchOrDiscardShell, type ShellHandle } from "../project/first-prompt-project.js";
import { relocateAttachmentsToProject } from "../project/attach-relocate.js";
import { sweepSessionOutputs } from "../ingest/session-outputs.js";
import { launchReply, launchSession, sessionInputFromBody, relayNodeOp, requireCreatableNode, lendLogins, registerSessionInstance, reviveSessionInstance, recordSessionTenant, withChatFields, themeOf, prepareRemoteAppSession } from "./session-launch.js";   // #3626 — 세션 생성 관문(홈·프로젝트 공용)
import { registerNodeRoutes } from "../node/routes.js";
import { registerSessionChatRoutes } from "./chat-routes.js";   // #1719 — 세션 대화창(트랜스크립트 창 읽기·Enter/Esc)
import { mirrorNodeSession, decorateNodeRows } from "./node-session-state.js";   // #1791 — 노드 세션 desired-state(정본 = DB, 게이트웨이가 쓴다)
import { currentSessionRows, sessionListRowsFor, setNodeSessionMap, nodeSessionMapFor, setLastPrompt, claimSessionLabel, updateSessionStateMeta, recordConvContinuation, type SessionListRow } from "../sessions/session-state.js";   // #1719 라이브 행에 대화 uuid · #1752 노드 세션 매핑 · #2197 마지막 말 · #6254 옮겨 이어 간 대화
import { applyTaskMarks, isMachineOpenedSession, missingOrigins, taskOriginsForRows, visibleOriginStates, type OriginRowLike } from "../node/task-origin.js";   // #4551 — 위탁 워커에 «누가 시켰나» 표식
import { projectIdForSessionCoord } from "../project/folder-bind.js";   // #4551 — 프로젝트 폴더에서 여는 세션은 그 프로젝트의 세션이다
import { isWorkSession } from "../sessions/session-kind.js";
import { viewerOf } from "../capabilities/principal.js";
import { cleanLastPrompt } from "./last-prompt.js";
import { modeFromHeaders, captureMode } from "../org/auth/agent-identity.js";   // #5048 — 읽기전용·인코그니토는 친 말을 저장하지 않는다
import { harnessIo, termUiWire, type TermUiWire } from "./harness-io/adapter.js";
import { getOpt } from "./tmux-exec.js";                             // #1758 — 세션 하네스 폴백(@box_harness)
import { deadSessionMeta, nodeSessionMetaMode, nodeMetaRestorable, unknownStateMeta, type DeadSessionStateLike } from "./session-meta.js";  // #1820 죽은 세션 '복원 가능' 단일 판정 + #2111 생사 갈래 + #2108 확답 게이트
import { registerSessionTrashRoutes } from "../sessions/session-trash-routes.js";   // #1851 — 세션 휴지통
import { trashMapFor } from "../sessions/session-trash.js";                        // #1851 — 목록 행에 휴지통 표식
import { handoffPlace, sessionHandoffInput } from "./session-handoff.js";
import { forkCheckFromNodeStat, forkCopyDest, forkInvites, forkPlace, forkRefusal, forkTargetRefusal, sessionForkInput, shouldAskNodeForTranscript } from "./session-fork.js";   // #4135 — 세션 복제(이 대화를 아는 새 세션)
import { forkHomes, openLocalForkSource, placeForkCopy, removeForkCopy, stageOnNode, wholeLines, type ForkSource } from "./session-fork-copy.js";
import { prepareSwitch, switchFlags, switchRefusal, usableModel, type SwitchFacts, type SwitchIo, type Switched } from "./session-switch-ai.js";   // #6520 — 같은 세션 안에서 AI 바꾸기
import { memberExecConfigured } from "./terminal-isolation.js";   // #5925 — 주인 자리 읽기가 주인 uid(중계)인지 게이트웨이 권한(로컬)인지
import { ownerHomes } from "./harness-io/locate.js";   // #5925 — 남의 세션 복제본은 기록을 내 자리로 복사해 내 이름으로
import { nodeTranscriptSize, nodeTranscriptStat, readNodeTranscriptRange } from "./node-chat-transcript.js";   // #5925 — 주인 PC 세션의 기록 받기
import { inheritSessionTask, sessionTaskIdsFor } from "../v6/session-task.js";
import { freshRequested, restoreModelPlan, resumePlan, resumedKind, freshInsteadOfPicker, type ResumeCheck } from "./resume-plan.js";
import { checkResumeTranscript, type ResumeCheckDeps } from "./resume-check.js";   // #6302 — 이어받을 대화가 그 기계에 있나(세 값 판정의 몸통)   // #3870 — 이어받기 인자 결정(순수·엣지 표 시험)
import { claudeProjectsDirExact } from "./terminal-transcript.js";   // #3870 — 규약으로 폴더를 정확히 짚을 수 있나

import { sessionHarnessKey } from "./deliver-prompt.js";   // #1683 후속2 — 정의는 deliver-prompt.ts(#1631 이동)

// #1437 ② — 복원이 `--resume <uuid>` 로 **정밀 재개**해도 되는가(그 대화 파일이 소유자가 읽을 자리에 실제로 있나).
//  왜 transcriptExists(terminal-transcript) 를 안 쓰나: 그건 게이트웨이 **로컬 fs** 를 stat 한다. 중계 배포(중앙 게이트웨이·
//  파일시스템 마운트 0)에서는 대화 파일이 실행 노드의 멤버 홈에 있어 로컬 stat 이 **항상 false** → precise=false →
//  복원이 늘 picker 로 떨어졌다(상민님 실측 2026-08-26: 복원했더니 claude 세션 선택창). 대화창(chat-routes)이 이미
//  같은 문제를 transcriptFsFor+locateTranscript 로 풀었으므로 **같은 관문**을 쓴다: 소유자 osUser 로 멤버 중계 stat,
//  단일호스트·격리 박스는 로컬 fs(종전과 동일 — seam 교리). 0바이트 파일은 없는 것으로 본다(claude 가 못 읽는다).
//  #6302 — 판정 몸통은 resume-check.ts(시험 가능하게 떼어 냈다). 여기는 그 세션 소유자의 파일 관문(stat)과 노드 종류만 잇는다.
function resumeCheckDeps(id: string): ResumeCheckDeps {
  let tfs: Promise<TranscriptFs> | null = null;
  return {
    stat: async (file) => (await (tfs ??= sessionOsUser(id).catch(() => null).then((u) => transcriptFsFor(u)))).stat(file),
    nodeKind: (nodeId) => getNode(nodeId).then((n) => n?.kind ?? null),
  };
}

/**
 * #3870 — 이어받을 대화가 **그 기계에 있나**, 세 값으로. `present` | `absent` | `unknown`.
 *
 *  왜 세 값인가: 종전엔 «있다/없다» 둘뿐이라 «못 봤다» 가 «없다» 로 접혔다. 그 접힘이 두 방향으로 사고를 낸다 —
 *   ① 못 보는 기계(사람 PC 노드)를 «없다» 로 읽으면 멀쩡한 대화를 두고 새 대화를 연다(맥락 유실).
 *   ② «없다» 를 확인하고도 종전처럼 인자 없는 `--resume`(피커)로 폴백하면, 그 폴더에 대화가 한 건도 없는 기계에서
 *      **빠져나올 수 없는 빈 피커**가 뜬다(아래 머리말).
 *
 *  ── 빈 피커가 왜 «갇힘» 인가 (실측 2026-09-11 → 09-12, box-wonjoon-jang-940a8f0d «온보딩 과정 설계») ──
 *  맥북에서 만든 세션이 리눅스 세션호스트로 복원되며 작업 폴더는 번역됐지만 대화 파일은 안 따라왔다. 그 자리에서
 *  `claude --resume <uuid>` 가 돌아 **Resume session 피커**가 떴고 목록은 0건이었다. 그 화면은:
 *   · 하네스가 살아 있어 목록엔 «확인 대기» 로 선다(phase.detectAwaiting 이 `Enter to select` 를 본다) —
 *     사람은 «AI 가 뭘 묻는다» 로 읽는데 실제로는 **한 턴도 시작하지 못한** 세션이다.
 *   · 사람이 치는 글자가 전부 피커의 **검색창**으로 들어간다(실측: 검색창에 «온보딩» 이 박혀 있었다).
 *   · 대화 파일이 없으니 대화창도 404 다 — 어느 화면으로도 사실을 알 수 없다.
 *  하루를 갇혀 있었고, 같은 모양으로 죽은 세션이 하나 더 있었다(box-wonjoon-jang-7a108f1a).
 *
 *  ⚠ 옛 설계는 «없는 id 로 열면 claude 가 즉시 죽고 #1516 런처가 그 에러를 화면에 남긴다» 를 안전망으로 삼았다.
 *   그 전제가 깨졌다 — 지금 Claude Code 는 **죽지 않고 피커를 연다**. 시끄럽게 실패하던 자리가 조용한 함정이 됐다.
 *   그래서 판정을 호출부로 올린다: **확인해서 없으면 새 대화로 연다**(피커를 열지 않는다).
 *
 *  ⚠ `unknown` 의 세 출처 — ① 잴 근거가 없는 하네스(대화 파일 규약 미실측 · codex 는 #6302 부터 훅이 보고한 경로로 잰다 — resume-check.ts) ② **사람 PC 노드**
 *   ③ 중계·조회 실패. ②가 핵심이다: 그 파일은 그 PC 에 있고 우리 stat 은 이 테넌트의 실행환경(세션호스트·박스)만
 *   본다 — 거기서 빈손인 것은 «없다» 가 아니라 «여기선 못 본다» 다. 그걸 «없다» 로 읽으면 맥북 세션을 복원할
 *   때마다 멀쩡한 대화를 버리고 새 대화를 연다(함정보다 나쁜 실패다).
 *
 *  ⚠ 가르는 자는 **노드 종류(org_node.kind)** 다 — `worker`(세션호스트 등, 소유자 홈을 우리와 같이 본다)만
 *   확답으로 친다. `member`(사람 PC)·조회 실패·미등록은 전부 «모른다». DB 행을 보는 이유는 «선언» 축
 *   (session_host, 인메모리 hello 상태)이 재시작 직후나 미보고 노드에서 비어 있을 수 있어서다 —
 *   그 공백이 그대로 «못 본다» 로 흐르면 안전하지만, kind 는 등록 때 박히는 값이라 흔들리지 않는다.
 */
async function resumeTranscriptCheck(
  id: string,
  st: { harness?: string | null; dir?: string | null; owner?: string | null; transcript_path?: string | null },
  uuid: string,
  nodeId: string | null,
): Promise<ResumeCheck> {
  return checkResumeTranscript(st, uuid, nodeId, resumeCheckDeps(id));
}

// ── #2122 복원이 대화 매핑을 **잃지 않게** 하는 두 장치 ───────────────────────────────────────────────
//  배경: 복원은 새 세션을 만들고 옛 desired-state 행을 지운다. 매핑(claude_session_id)은 그 사이 carry-forward
//   한 번으로만 옮겨지는데, 종전엔 그게 **가드+베스트에포트**였다 — 소스가 이미 null 이면 건너뛰고, 이관이
//   0행/throw 로 실패해도 삼킨 뒤 **옛 행은 무조건 지웠다**. 그러면 매핑이 어디에도 안 남아 그 뒤 복원이
//   영원히 picker 로 떨어진다(실측 2026-08-26: 9442ed3d.claude_session_id=null — 대화 01985b13 은 멀쩡한데 picker).
//   박스 세션엔 노드 세션의 org_node_session_map 같은 **내구 사이드테이블이 없어** 옛 행이 매핑의 유일한 사본이다.

/** 매핑 승계를 **권위화**한다(#2122 ①) — 성공 여부를 돌려주고 순간 실패는 짧게 재시도한다. 호출자는 이 값이
 *  false 면 **옛 행을 지우지 않는다**(그게 매핑의 마지막 사본이다). 0행도 실패로 친다: 새 세션의 desired-state
 *  미러가 아직/영영 없다는 뜻이라(createSession 의 upsert 는 best-effort), 그 상태에서 옛 행을 지우면 증발한다. */
async function carryConvMapping(newId: string, convId: string, st: { owner: string; transcript_path?: string | null }): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 120 * attempt));
    const ok = await setClaudeSessionId(newId, convId, st.owner, st.transcript_path ?? null).catch(() => false);
    if (ok) return true;
  }
  return false;
}

/** #3891 · #6444 — 복원이 초대를 읽은 뒤 옛 명단으로 세션을 띄우는 사이에 편집이 끼어들지 않게 한다. */
const sessionEditKey = (req: express.Request) => restoreKey(req.params.id);

/**
 * #3891 — 끊긴 복원의 뒷정리를 **이미 떠 있는 세션**에 채운다(멱등 — 이미 된 칸은 그대로 둔다).
 *
 *  정상 복원(restore 라우트 본문)이 새 세션을 만든 뒤 하는 칸들과 같다: 소속 기록 · 아웃박스 승계 · 인스턴스 ·
 *  치움 승계 · 옛 인스턴스 닫기 · 옛 행 이정표. 다른 점은 둘이다.
 *   · **실패해도 세션을 죽이지 않는다.** 정상 경로는 소속 기록이 실패하면 방금 만든 세션을 되물리지만, 이 세션은
 *     사람이 이미 쓰고 있을 수 있다(끊긴 뒤 목록에서 눌러 들어가 일하던 실측 — d78e541c).
 *   · 대화 매핑은 채우지 않는다 — 이 세션을 **대화로 찾았다**는 것 자체가 매핑이 이미 있다는 뜻이다.
 *  메타(@box_*)는 여기서 다시 박지 않는다 — 목록 관측이 desired 행으로 채우는 자리(#3892)다(두 벌을 두지 않는다).
 */
async function settleInterruptedRestore(oldId: string, st: SessionState, newId: string, projectId: number | null): Promise<void> {
  await recordSessionTenant(newId).catch((e) => logger.warn({ err: e, id: oldId, newId }, "restore(이어 붙이기): 소속 기록 실패(비치명 — 세션은 살려 둔다)"));
  try {
    const { carryOutbox } = await import("../sessions/session-outbox.js");
    const moved = await carryOutbox(oldId, newId);
    if (moved) logger.info({ id: oldId, newId, moved }, "restore(이어 붙이기): 미배달 지시 승계");
  } catch (e) { logger.warn({ err: e, id: oldId, newId }, "restore(이어 붙이기): 미배달 지시 승계 실패(비치명 — 옛 행은 남는다)"); }
  await registerSessionInstance(newId, st.owner, { kind: st.kind, appId: st.app_id, projectId, title: st.label || newId });
  await carrySessionDismissals(oldId, newId).catch((e) => logger.warn({ err: e, id: oldId, newId }, "restore(이어 붙이기): 치움 승계 실패(비치명)"));
  await closeSessionAppInstances(oldId, "restore").catch((e) => logger.warn({ err: e, id: oldId }, "restore(이어 붙이기): 옛 앱 인스턴스 닫기 실패(비치명)"));
  await markSessionSuperseded(oldId, newId).catch((e) => logger.warn({ err: e, id: oldId, newId }, "restore(이어 붙이기): 옛 행 이정표 기록 실패(비치명)"));
  await inheritSessionTask(newId, st.owner).catch((e) => logger.warn({ err: e, id: oldId, newId }, "restore(이어 붙이기): 태스크 잇기 실패(비치명)"));   // #6006
  await carryAsksToRestored(oldId, newId);
}

/**
 * #5713 — 새 id 로 복원이 확정됐다: 옛 세션에서 AI 가 걸어 둔 **열린 요청**(값 입력 · 고르기 …)을 새 id 로 넘긴다. 안 넘기면 되살린 세션의
 *  사이드바 «요청» 탭에서 그 요청이 사라진다(요청은 세션 id 로 고른다 — 주소 #/ask/<id> 로는 여전히 열린다). 붙인 에이전트(#5827) · 곁칸 기억(#6256)도
 *  여기서 함께 넘긴다. 이정표(markSessionSuperseded)를
 *  적는 세 자리에서 같이 부른다. 비치명.
 *  ⚠ 세션 상태 모듈(sessions/session-state.ts)에서 부르지 않는다 — 그 모듈은 노드 에이전트 번들에 실리고, 노드엔 DB 가 없다(번들 경계 가드).
 */
async function carryAsksToRestored(oldId: string, newId: string): Promise<void> {
  await import("../asks/store.js").then((m) => m.carrySessionAsks(oldId, newId))
    .catch((e) => logger.warn({ err: e, id: oldId, newId }, "restore: 열린 요청 승계 실패(비치명 — 요청 탭에서만 빠진다)"));
  //  #5827 4단계 — 세션에 붙인 에이전트도 새 id 로(박스 복원 · 노드 복원 · 이어 붙이기 — 박스 복원은 sessionAppFolders.carry 도 넘기지만 두 번 불러도 한 번만 남는다).
  //   안 넘기면 «X 로 일한다» 를 든 대화를 잇는데 기록 · 지식은 사람으로 적힌다(격리 리뷰 4단계 R2 N2). 비치명.
  await import("../v6/record/session-agent.js").then((m) => m.carrySessionAgents(oldId, newId))
    .catch((e) => logger.warn({ err: e, id: oldId, newId }, "restore: 붙인 에이전트 승계 실패(비치명 — 그 세션은 사람으로 적힌다)"));
  //  #6256 후속(상민님 2026-12-15) — 곁칸 기억(웹 주소 · 뷰어 파일 · 열어 둔 뷰어 탭 · 켜 둔 탭)도 새 id 로 옮기고, 옮긴 사람들의 열린 화면에
  //   «바뀌었다» 를 민다(pane-state-store carryPaneStateToSession). 응답 **전에** 해서 화면이 이어진 세션을 열 때쯤 이미 받아 두게 한다 —
  //   안 하면 탭 목록(프로젝트마다)은 남고 주소(세션마다)는 옛 id 에 묶여, 이어진 세션의 웹 탭이 빈 페이지로 선다. 비치명.
  await recordNotice(oldId, () => observeRestore(oldId, newId));
  await import("../v6/pane-state-store.js").then(async (m) => {
    const out = await m.carryPaneStateToSession(oldId, newId);
    if (!out.copied) return;
    const rev = Date.now();
    for (const member of out.members) publishNotify({ ws: hereSlug(), member }, { type: "pane", origin: "restore", rev, key: `pn:restore:${newId}:${rev}:${member}`, ts: rev });
    logger.info({ id: oldId, newId, copied: out.copied, members: out.members.length }, "restore: 곁칸 기억을 새 id 로(#6256)");
  }).catch((e) => logger.warn({ err: e, id: oldId, newId }, "restore: 곁칸 기억 승계 실패(비치명 — 이어진 세션의 웹 탭이 빈 페이지로 선다)"));
}

// (#3626) themeOf · prepareRemoteAppSession · relayNodeOp 는 세션 생성 관문(session-launch.ts)으로 옮겼다 —
//  홈·프로젝트 두 입구가 같은 것을 쓴다.

const PREFIX = "/terminal";

/**
 * 세션 스코프 거부 문구 — **존재를 확인해 주지 않는다**(#1876 S3 / D3 "링크만 알면 열리는 경로를 막는다").
 *
 * 종전 403 "세션에 접근할 수 없습니다" 는 *그 세션이 있다*는 사실을 알려 줬다. 세션이 프라이빗이면
 *  그 **존재와 제목**도 프라이빗이어야 하고(id 열거 방지), 없는 세션과 구분되지 않아야 한다.
 *  그래서 세션 스코프 라우트의 거부를 404 로 통일한다 — 화면 문구도 두 경우를 합쳐 말한다.
 *
 * ⚠ WS close 코드(4403 no-access / 4410 session-gone)는 **합치지 않았다.** 그 축의 4403 은
 *  "권한 없음"뿐 아니라 **판정 불가**(tmux 타임아웃 등)에도 쓰이고 클라이언트가 그때 재시도한다
 *  (terminal-pty.ts:163-169). 합치면 살아 있는 세션을 '종료됨'으로 오인해 재연결을 끊는다 —
 *  프라이버시 이득(닫힌 소켓의 코드 한 자리)보다 회귀 위험이 크다. 두 사유를 코드에서 가를 수 있게 된
 *  뒤에 다시 본다.
 */
import { SESSION_NOT_FOUND } from "./deliver-prompt.js";   // 한 벌 — 프롬프트 배달(deliverPromptForMember)과 같은 문구

const userOf = (req: { auth?: {extra?:unknown} }): LivelyUser => (req.auth?.extra ?? {}) as unknown as LivelyUser;
const idOf = (u: LivelyUser): string => u.userId || u.email || "";

/** 인증된 호출자의 세션 요청이다. REST와 MCP가 폴더·첨부·권한·첫 지시를 같이 처리한다. */
export async function createMemberSession(req:{auth?:{extra?:unknown}; headers:Record<string,unknown>; body:unknown}) {
  const b = (req.body ?? {}) as Record<string, unknown>;
  // #3626 — 공통 필드는 관문(session-launch.ts sessionInputFromBody)이 프로젝트 입구와 **같은 표로** 읽는다.
  //  여기 남는 것은 홈 입구만의 것 — 개인 루트 좌표(rootKey/subpath 는 표에 이미 있다)·초대·로그인 세션.
  const input: CreateInput = {
    ...sessionInputFromBody(req.headers as Record<string, unknown>, b, userOf(req)),
    invites: b.invites, loginProfile: !!b.loginProfile,
    // #1516 — 로그인 전용 세션(관리탭 [연결된 AI 계정] ▸ 로그인). 값 검증은 harnessLoginArgv 가 한다
    //  (아는 하네스만 로그인 argv 를 내주고, 모르는 값은 평범한 셸 세션으로 접힌다 — 임의 문자열이 명령이 되지 않는다).
    loginFor: String(b.loginFor ?? "") || undefined,
  };
  if (userOf(req).sessionCredential) {
    const {assertChildScope}=await import("../agent-runtime/session-settings.js");
    await assertChildScope(userOf(req),input.sessionAssets);
  }
  // 홈 컴포저(첫 지시를 이미 들고 여는 미소속 세션)는 **프로젝트를 먼저 만들고 그 폴더에서** 연다(#1867).
  //  종전엔 개인 루트에서 열고 훅이 뒤늦게 소속만 붙여, 그 세션의 파일·워크트리가 개인 루트에 흩어졌다.
  //  실패하면 그냥 종전 경로(개인 루트) — 세션 생성을 막지 않는다. 빈 세션·앱·로그인·읽기전용은 대상이 아니다(순수 판정).
  //  #4551 — 프로젝트 폴더를 좌표로 골라 여는 세션은 그 프로젝트에 묶는다(src/project/folder-bind.ts 머리말).
  //   사람의 작업 세션만(위탁 · 앱 · 로그인은 프로젝트를 갖지 않는다 — session-kind.ts). 실행 모드(읽기전용 · 인코그니토)는
  //   가리지 않는다 — 프로젝트 입구도 그 모드의 세션을 그 프로젝트에 묶는다. 같은 폴더면 어느 문으로 오든 같은 소속이다.
  //   볼 수 없는 프로젝트면 아무것도 안 한다 — 종전대로 소속 없이 열린다.
  //   ⚠ 노드에서 여는 세션은 뺀다 — 그 좌표의 subpath 는 **그 컴퓨터의** 경로라 서버의 프로젝트 폴더와 뜻이 다르다.
  if (!input.projectId && isWorkSession(input.kind) && !String(b.node ?? "").trim()) {
    const pid = await projectIdForSessionCoord(input.rootKey, input.subpath, viewerOf(userOf(req)));
    if (pid) { input.projectId = pid; input.projectSrc = "v6"; }
  }
  const shellSpec = firstPromptProjectPlan(input);
  //  #4302 — 아래에서 만든 껍데기의 손잡이. 세션 띄우기가 실패하면 이걸로 프로젝트(와 옮긴 첨부)를 되돌린다.
  let shell: ShellHandle | null = null;
  if (shellSpec) {
    const made = await createShellProject(shellSpec, idOf(userOf(req)));
    if (made) {
      shell = { projectId: made.id, actor: idOf(userOf(req)) };
      input.projectId = made.id; input.projectSrc = "v6"; input.rootKey = "shared"; input.subpath = made.folder;
      // 첫 지시에 **명시 첨부**가 있었다면 그 파일을 이 프로젝트 폴더로 옮긴다(#3787).
      //  컴포저는 첨부 시점에 프로젝트가 없어서 개인 폴더로 올린다(프로젝트는 방금 위에서 생겼다) — 그대로 두면
      //  그 자료가 프로젝트 자료함에 안 뜨고, 동기화 축 밖이라 로컬 노드 세션이 못 읽는다. 지시문의 좌표 표기도
      //  함께 고쳐 준다(주입 훅이 그 좌표로 이 컴퓨터의 실제 경로를 찍는다).
      if (typeof input.initialPrompt === "string" && input.initialPrompt) {
        const moved = await relocateAttachmentsToProject({
          prompt: input.initialPrompt, projectId: made.id, projectName: made.name, folder: made.folder, memberId: idOf(userOf(req)), memberName: userOf(req)?.email ?? null,
        });
        input.initialPrompt = moved.prompt;
        shell.moves = moved.moves;
      }
    }
  }
  const nodeId = String(b.node ?? "").trim();
  //  #4302 — 세션이 안 뜨면(디스크 가드 507 · 노드 거부 · 소속 기록 실패 …) 방금 만든 껍데기도 없앤다. 종전엔 남아서
  //   같은 지시로 다시 누를 때마다 빈 프로젝트가 하나씩 쌓였다. 오류는 그대로 사람에게 간다.
  const session = await launchOrDiscardShell(shell, async () => {
    //  노드 세션의 초대는 여기서 구성원 디렉터리로 검증해 '검증된 목록'만 넘긴다(노드는 DB 가 없어 스스로 검증 불가).
    const invites = nodeId ? await validateInvites(b.invites, idOf(userOf(req))) : [];
    return launchSession(userOf(req), input, { nodeId, invites, requestHeaders: req.headers });
  });
  //  #4906 — 서버가 넣을 첫 지시(첨부를 프로젝트로 옮기며 좌표를 고친 글 포함)를 함께 답한다(launchReply 머리말).
  return launchReply(session,input);
}


/** 같은 번호로 다시 열면 소유자도, 초 단위의 시작 시각도 같을 수 있다. 요청을 인증한 뒤
 *  복원·회수가 끝났다면 그때의 자격을 신뢰할 수 없다. 회수와 같은 순서(판 → 자격)로 잠그고
 *  지금 발급된 훅 자격을 다시 확인한다. 유예 중인 자격은 마지막 녹취에만 쓴다. */
async function writeEndReport(req: express.Request, write: (client: Db) => Promise<boolean>): Promise<boolean> {
  const id = req.params.id, user = userOf(req), owner = idOf(user), tenant = boundTenantId() ?? SINGLE_TENANT_ID;
  const claimed = String(req.headers["x-lively-session"] ?? "").trim();
  const report = req.headers["x-lively-session-report"];
  if (report !== undefined && (typeof report !== "string" || !/^[0-9a-f]{32}$/.test(report))) return false;
  const scope = user.sessionCredential;
  if (!owner || (claimed && claimed !== id)) return false;
  if (scope && (scope.sessionId !== id || scope.workspaceId !== tenant || scope.purpose !== "hook")) return false;
  const { leftBehind } = await import("../agent-runtime/execution-watch.js");
  if (await leftBehind(id)) return false;
  const { hook } = sessionTokenLabels(id);
  const hash = createHash("sha256").update(req.auth?.token ?? "").digest("hex");
  return withTx(async client => {
    const state = (await client.query<{ report: string | null; shared: boolean }>(
      `SELECT end_note->>'reportId' AS report, end_note->'reportShared'='true'::jsonb AS shared
       FROM org_session_state WHERE id=$1 AND owner=$2 AND tenant_id=$3 AND superseded_by IS NULL FOR UPDATE`,
      [id, owner, tenant])).rows[0];
    if (!state || (state.report !== null && report !== state.report)) return false;
    const token = (await client.query<{
      label: string | null; member_id: string | null; permanent: boolean; bound: LivelyUser["sessionCredential"] | null;
    }>(`SELECT label,member_id,expires_at IS NULL AS permanent,to_jsonb(t)->'session_scope' AS bound
          FROM auth_token t WHERE token_hash=$1 AND user_id=$2 AND revoked_at IS NULL
            AND (expires_at IS NULL OR expires_at > clock_timestamp()) FOR SHARE`, [hash, owner])).rows[0];
    if (user.tokenSource === "db" && !token) return false;
    if (token?.label === hook) {
      if (state.shared || !token.permanent || token.member_id !== owner) return false;
      if (scope ? (token.bound?.purpose !== "hook" || token.bound.workspaceId !== tenant || token.bound.sessionId !== id)
                : token.bound != null) return false;
      // 노드는 판 표식을 남기지 않는다. 실행 초기에 받은 공개 번호가 파일에서 지금 읽은 자격에도 맞아야 한다.
      if (!state.report && report && report !== hookReportId(req.auth?.token)) return false;
    } else {
      if (scope || user.appId || user.run || user.toolCeiling || token?.bound != null || /^session-(hooks|mcp):/.test(token?.label ?? "")) return false;
      // 노드에서 격리된 중앙으로 옮긴 뒤에도 이전 판의 전용 자격이 지금 판의 공용 로그인을 막지 않는다.
      if (state.report) return state.shared ? write(client) : false;
      if (report) return false;
      // 공개 번호가 없는 구판은 전용 훅 자격을 발급한 적이 없는 경우에만 공용 로그인을 쓴다.
      const dedicated = await client.query(
        `SELECT 1 FROM auth_token t WHERE user_id=$1 AND label=$2 AND
          (to_jsonb(t)->>'session_scope' IS NULL OR to_jsonb(t)->'session_scope'->>'workspaceId'=$3) LIMIT 1`,
        [owner, hook, tenant]);
      if (dedicated.rowCount) return false;
    }
    return write(client);
  });
}

export function registerTerminal(app: express.Express, server: Server, verifier: BearerVerifier): void {
  // 도그푸드: 인증만(authOnly) — 모든 멤버가 터미널 사용 가능. 정식화 시 'code'/'terminal' scope 게이트로 좁힌다.
  const auth = sessionOrBearer(verifier); // 세션 쿠키(웹 로그인) OR bearer(에이전트) — 둘 다 수용

  // #1313 R15 — 19개 라우트를 관심사 3그룹의 내부 함수로 나눠 등록한다(registerTerminalFiles 선례와 같은 꼴).
  //  ⚠ 등록 순서는 분할 전과 **동일**해야 한다(Express 는 등록순 매칭 — 특히 /sessions 와 /sessions/:id 계열이 겹친다).
  //   그래서 그룹은 '원래 등록 순서의 연속 구간'으로만 자른다 — transcript 검색(prompts*)이 세션 CRUD 사이에
  //   끼어 있던 원 배치 그대로 ② 그룹에 속한다(순서 보존이 의미 그룹핑보다 우선).
  registerTicketProfileRoutes(app, auth);
  registerSessionCrudRoutes(app, auth);
  registerRestoreReportRoutes(app, auth);
  registerSessionChatRoutes(app, auth);   // #1719 — /sessions/:id/transcript · /sessions/:id/keys · /sessions/:id/seen(#1954 3차) (CRUD 뒤 — 경로가 겹치지 않는다)
  registerSessionTrashRoutes(app, auth);  // #1851 — /session-trash (휴지통으로·되돌리기·완전 삭제·비우기)
  registerSessionLedgerRoute(app);        // #2544 — /session-ledger (브로커 회수 판정의 desired 입력 — 경로가 겹치지 않는다)
  registerSessionHostRoute(app);          // #2600 T2 d5 — /node/session-host/ensure (브로커가 세션 호스트 자격을 받아 가는 창구. 장부와 같은 «테넌트 비밀 + 서명» 문)
  registerAgentJobRoutes(app);            // #4490 — /api/agent-jobs/:id/{boot,boot-failed,tick,result} (작업 컨테이너 판의 콜백 — 사용자 auth 대신 작업별 비밀)
  // #1719 세션 프로젝트 소속 바꾸기(POST /sessions/:id/project)는 capability session_set_project 가 서빙(#1798 후속 — capabilities/session-project.ts).

  registerTerminalFiles(app, verifier);
  registerNodeRoutes(app, verifier); // 분산 노드(#869) — /api/ui/nodes* (등록·회전·활성·삭제·현황)
  setupPtyUpgrade(server, lookupTicket);
  logger.info("terminal session manager mounted (/api/ui/terminal/*, ws /terminal/ws, files, nodes)");
}

/**
 * 새 세션의 **실행 노드 후보**(#869·#1540·#1744) — 전체 config 와 `?only=nodes` 재조회가 **이 한 함수**를 쓴다.
 *  두 자리에 같은 목록을 각자 지으면 «목록과 판정이 갈리는» 사고가 난다(#2110 계열) — 그래서 빌더는 하나다.
 *
 *  #2108 — 게이트웨이 자신이 노드로도 등록돼 있으면 여기서 뺀다. 같은 박스라 '중앙 컴퓨터(기본)'가
 *   이미 그 자리를 대표하고, 노드로 고르면 3초 스냅샷을 거치느라 새 세션이 복원으로 새 버린다.
 *  harnesses(#1713) — **그 PC 에서 실제로 띄울 수 있는 것**만 폼에 보여주기 위해 함께 준다. 노드가 hello 로
 *   보고한 값이고, 구 번들이라 미보고면 기준선(claude·codex·shell)이 온다. 이게 없으면 사용자는 [생성하기]를
 *   누른 뒤에야 안다 — 옛 번들은 502, 바이너리 부재는 세션 즉사.
 *  mine·connectedAt(#2172) — 새 세션의 **기본 실행 노드**를 화면이 규칙으로 정하기 위한 값.
 *   mine 없이 shared 만 보면 '내 노드인데 관리자가 공유로 지정한 것'을 남의 PC 로 오판한다(둘은 직교다).
 *  sessions(#3833) — 그 노드에서 **지금 돌고 있는 세션 수**. 동률(둘 다 내 켜진 컴퓨터)일 때 화면이 «내가
 *   실제로 쓰는 컴퓨터» 를 고르는 축이다. 종전 동률 깨기는 connectedAt 하나였는데, 게이트웨이가 재시작하면
 *   전 노드가 **동시에** 재접속해(실측 2026-09-09: 두 노드 134ms 차) 사실상 핸드셰이크 경주가 기본을 정했다.
 *   registry 가 이미 들고 있는 값이라 조회 비용이 늘지 않는다.
 */
async function runNodesFor(me: string, rows?: Awaited<ReturnType<typeof listNodes>>, peers = liveNodes()): Promise<Array<{
  id: string; name: string; kind: string; shared: boolean; mine: boolean;
  online: boolean; connectedAt: number | null; sessions: number; harnesses: string[]; models: ModelMenus | null;
  logins: Record<string, boolean> | null; memberProfile?: boolean; remoteAi: boolean;
  platform: string | null;
  guest?: { state: string; reason: string | null; asleep: boolean; hostNode: string | null; used: boolean };
  /** 중앙의 로그인을 빌려 쓰는 AI(#6745). */
  lent?: string[];
}>> {
  const live = new Map(peers.map((n) => [n.id, n]));
  return Promise.all((rows ?? await listNodes().catch(() => []))
    .filter((n) => n.enabled && nodeOpenTo(n, me) && !isSelfNode(n.id))
    .map(async (n) => {
      const peer = live.get(n.id);
      const op = pcOperation(me, n, peer, isSessionHostNode(n.id));
      let remoteAi = !!op && nodeSupports(n.id, op);
      const memberProfile = !nodeHostProfile(n, me);
      let logins = op === "pcAi" ? peer?.logins ?? null : null;
      if (op === "pcAiMember" && remoteAi) {
        const scoped = await nodeRpc<Record<string, unknown>>(n.id, op, { member: me, action: "status" }, 1800).catch(() => null);
        if (scoped) logins = Object.fromEntries(Object.entries(scoped).filter(([k,v]) =>
          (k === "claude" || k === "codex") && typeof v === "boolean")) as Record<string, boolean>;
      }
      //  #6707 — 꺼 둔 격리 실행 환경도 깨울 수 있으면 고를 수 있다. 화면은 online 하나로 판정하므로 그 답에 넣고, 잠들어 있다는 것은 따로 알린다.
      const guest = guestOf(n.guest);
      //   켜지는 중인 것도 고를 수 있다(세션을 만들 때 기다린다). 처음 준비하는 것은 아니다. 켜질지 아직 모른다.
      const asleep = !peer?.online && (guestWakeable(guest) || (!!n.last_seen && guestStarting(guest)));
      if (asleep) { logins = guest?.logins ?? null; remoteAi = n.owner_member === me; }   // 로그인 · 설치도 깨워서 한다(device 라우트)
      //  #6745 — 격리 실행은 중앙에 해 둔 로그인을 빌려 쓴다. 아직 깨우지 않았거나 빌려주기 전이어도 «로그인 필요» 라고 하지 않는다.
      const lent = guest && n.owner_member === me && n.agent_caps?.includes("lendLogin") ? await (await import("../ai-accounts/guest-login.js")).lentAis(me, guest.lent) : [];
      const local = peer?.models ?? null;
      const borrowed = !local?.codex && lent.includes("codex") ? await lentCodexMenu(me).catch(() => null) : null;
      if (lent.length) logins = { ...logins, ...Object.fromEntries(lent.map((k) => [k, true])) };
      return {
        id: n.id, name: n.name, kind: n.kind, shared: n.shared, mine: n.owner_member === me,
        ...(guest ? { guest: { state: guest.state, reason: guest.reason, asleep, hostNode: n.host_node ?? null, used: !!n.last_seen } } : {}), ...(lent.length ? { lent } : {}),
        online: (live.get(n.id)?.online ?? false) || asleep, connectedAt: live.get(n.id)?.connectedAt ?? null,
        sessions: live.get(n.id)?.sessions ?? 0,
        harnesses: nodeHarnesses(n.agent_harnesses),
        //  #5962 — 그 PC 의 AI 가 실제로 고를 수 있는 모델(hello 보고). null 이면 화면은 카탈로그(구 번들 · 꺼진 노드).
        models: borrowed ? { ...local, codex: borrowed } : local,
        //  #6237 — 그 PC 의 AI 가 로그인돼 있나(노드 보고 · 연결 중에만). null = 모름(꺼짐 · 구 번들). 화면이 «(로그인 필요)» 와 «자동» 의 자리를 정한다.
        logins, memberProfile, remoteAi,
        //  #6314 — 실행 OS. 화면이 Windows 세션 제목에서 pane 을 빼는 근거(브라우저 OS 로 추측하지 않는다).
        platform: n.platform,
      };
    }));
}

// ── ① 티켓 발급 + 생성폼 설정 + AI 계정(#1085) + 프로필/OS 프로비저닝(#442·#524) ──
//  WS 자체(upgrade 핸들러)는 라우트가 아니라 setupPtyUpgrade(registerTerminal 말미)가 붙인다 — 여기는 그 티켓 발급만.
/** #5962 생성폼의 중앙 모델 목록 — 내 격리 계정 홈(없으면 이 호스트 홈)의 codex 캐시. 실패는 null(화면은 카탈로그). */
async function centralModelsFor(req: express.Request): Promise<ModelMenus | null> {
  try {
    const { resolveMemberOsUser } = await import("./terminal-isolation.js");
    const { userSlug } = await import("./profiles.js");
    return cleanModelMenus(await memberModelMenus(await resolveMemberOsUser(userSlug(userOf(req)))));
  } catch { return null; }
}

function registerTicketProfileRoutes(app: express.Express, auth: express.RequestHandler): void {
  // 티켓 발급 — WS 가 쓸 HttpOnly 쿠키(userId 바인딩).
  app.post("/api/ui/terminal/ticket", auth, (req, res) => {
    const uid = idOf(userOf(req));
    if (!uid) { res.status(403).json({ error: "no user identity" }); return; }
    const t = issueTicket(uid);
    res.setHeader("Set-Cookie", `${TICKET_COOKIE}=${t}; HttpOnly; Path=${PREFIX}; SameSite=Lax; Max-Age=${Math.floor(TICKET_TTL_MS / 1000)}`);
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true });
  });

  // 생성폼 설정 — 허용 루트 + 하네스/플래그 카탈로그 + 초대 후보(구성원 디렉터리).
  app.get("/api/ui/terminal/config", auth, wrap(async (req, res) => {
    // only=nodes(#3833) — **노드 축만** 다시 읽는 가벼운 경로. 화면이 들고 있는 online 은 «지금» 을 묻는 값이라
    //  세션 내내 굳으면 거짓말이 된다(켜져 있는 PC 를 «지금 꺼짐» 으로 그리고 [시키기]가 딴 컴퓨터로 폴백했다).
    //  전체 config 를 다시 부르면 구성원 목록·프로필·OS 프로비저닝 조회까지 따라와 비싸므로 이 축만 준다.
    if (String(req.query.only ?? "") === "nodes") {
      res.setHeader("Cache-Control", "no-store");
      //  #5962 중앙 모델 목록도 함께 — 탭을 오래 열어 둬도 새 모델이 따라온다(기억이 있으면 왕복 없이 바로 준다).
      const [nodes, central] = await Promise.all([runNodesFor(idOf(userOf(req))), centralModelsFor(req)]);
      res.json({ nodes, central: { models: central }, lastUsedModels: await getLastUsedModels(idOf(userOf(req))).catch(() => ({})) });
      return;
    }
    // 초대 후보 = 활성 구성원(시스템 계정 제외). 세션 owner id = org_member.id 라 그대로 매칭됨.
    const members = (await listMembers().catch(() => []))
      .filter((m) => m.state !== "inactive" && m.kind !== "system")
      .map((m) => ({ id: m.id, name: m.display_name || m.id, kind: m.kind }));
    //  노드 목록과 중앙 모델 목록은 함께 받는다(멤버 홈 읽기는 기억이 비었을 때만 기다린다 — harness-models makeMenuMemo).
    const [nodes, centralModels] = await Promise.all([runNodesFor(idOf(userOf(req))), centralModelsFor(req)]);
    res.setHeader("Cache-Control", "no-store");
    res.json({
      //  세션 만들기 폼의 자리 고르기 — 세션을 열지 않는 자리(#4673 apps)는 싣지 않는다(골라도 #4687 판정이 400 으로 막는다).
      roots: roots().filter((r) => r.session !== false).map((r) => ({ key: r.key, label: r.label })),
      // bin·autoApproveFlag 를 함께 준다(#1695) — 프로젝트 화면의 '내 컴퓨터에서 작업'이 자동승인 설명에 **그 하네스의
      //  실제 플래그**를 적기 위해서다. 종전엔 웹이 'claude --dangerously-skip-permissions / codex --dangerously-bypass-approvals-and-sandbox' 를 문장에
      //  하드코딩해, 하네스가 늘 때마다 그 문장이 조용히 틀려졌다. 둘 다 우리 상수라 노출에 위험이 없다.
      // provider — 화면이 '어느 회사 모델로 열까'로 묻고 그 답이 곧 하네스가 된다(#1758, catalog.ts HarnessProvider).
      // runtime — 이미 떠 있는 세션에서 그 축을 바꿀 수 있나(슬래시 명령이 있는 하네스만). 화면이 컨트롤 노출을 이걸로 정한다.
      harnesses: HARNESSES.map((h) => ({
        key: h.key, label: h.label, bin: h.bin, provider: h.provider,
        // login — 이 AI 에 '로그인' 개념이 있나(#1884, profiles.ts HARNESS_CRED 표). 세션 폼의 [내 계정 로그인]이
        //  이걸로 선택지를 만든다. 종전엔 그 버튼이 claude 고정이라 codex 사용자가 눌러도 claude 세션이 떴다.
        login: harnessHasCredential(h.key),
        hasAutoApprove: !!h.autoApproveFlag, autoApproveFlag: h.autoApproveFlag ?? "", flags: h.flags,
        // (#5321) 「실행 승인」 세 칸 — 오토모드·확인 후 실행을 argv 로 말할 수 있는 하네스인가. 없으면 화면이 그 칸을 잠근다
        //  (서버는 오토모드를 autoApproveFlag 로 올려 버리므로, 모르는 하네스에 «오토» 를 보내면 자동 승인이 된다).
        hasAutoMode: !!h.autoModeArgv, hasAskMode: !!h.askModeArgv,
        effortsByModel: h.effortsByModel,
        //  both(#5332) — 두 축을 한 줄로 바꾸는 하네스. codex 는 모델만 바꾸면 강도가 그 모델 기본으로 돌아가므로, 화면이 모델을 바꿀 때 지금 강도를 함께 싣는다.
        runtime: { model: !!h.runtimeCmd?.model, effort: !!h.runtimeCmd?.effort, both: !!h.runtimeCmd?.both },
      })),
      members,
      // 멀티프로필(#346): 이 세션이 '내 계정'(프로필 로그인됨)으로 뜰지, '공유 계정'으로 폴백할지 UI 표시.(레거시 폴백)
      profile: await profileStatus(userOf(req)),
      // 구성원 격리(#524): 이 세션이 '내 격리 OS 계정(box_)'으로 뜨는지 안내 — box_ 격리가 #346 프로필을 대체.
      //  {ready:인프라설치, provisioned:box_존재, osUser}. 미프로비저닝이어도 첫 세션에 자동 생성(lazy)됨.
      os: await recentMemberOsStatus(userOf(req).userId),
      // 분산 노드(#869): 생성폼 실행 위치 피커 — **내가 등록한 노드 ∪ 관리자가 공유로 지정한 노드**(#1540).
      //  아래 requireCreatableNode 와 **같은 술어**를 쓴다 — 목록과 게이트가 갈리면 고른 뒤 403 이 난다.
      //  admin 예외는 두지 않는다(남의 개인 PC 가 관리자에게 선택지로 보이면 그게 이 정책의 구멍이다).
      //  online 이어야 실제 생성 가능(폼이 비활성 표시).
      nodes,
      //  #5962 중앙 컴퓨터에서 열 때의 모델 목록 — 내 홈의 codex 가 받아 둔 것(없으면 null → 화면은 카탈로그). 노드는 nodes[].models.
      central: { models: centralModels },
      lastUsedModels: await getLastUsedModels(idOf(userOf(req))).catch(() => ({})),
    });
  }));

  // ── 내 AI 계정(#1085) — 관리탭 [내 설정 ▸ 내 AI 계정] 카드가 읽고 쓴다. **본인 것만**: 경로에 멤버 id 가
  //  없고 principal(userOf) 로만 대상이 정해진다 → 남의 계정을 조회·로그아웃할 표면이 아예 없다(admin 도 마찬가지).
  app.post("/api/ui/me/personal-liv", auth, wrap(async (req, res) => {
    const { personalAction } = await import("./personal-liv.js");
    res.set("Cache-Control", "no-store");
    res.json(await personalAction(userOf(req).userId || "", req.body ?? {}));
  }));

  app.get("/api/ui/me/ai-accounts", auth, wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const accounts = await recentAiAccounts(userOf(req));
    //  (#4970) 설치 여부 — 처음 설정 «AI 연결» 은 이 서버에서 띄울 수 있는 AI 만 보인다(harness-installed.ts). 모르면 null.
    const installed = await Promise.all(accounts.map((a) => harnessInstalled(a.key).catch(() => null)));
    //  (#6015) appLogin — 데스크톱 앱이 그 사람 컴퓨터에서 받은 로그인을 이 서버가 넘겨받나(ai-login-import.ts). 참일 때만 싣는다:
    //   화면은 이 칸과 앱의 다리(livelyDesktop.computer.aiLogin)가 **둘 다** 있을 때만 그 길을 쓰고, 아니면 종전 길(기기 코드)이다.
    const { IMPORT_HARNESSES, aiLoginImportUsable } = await import("./ai-login-import.js");
    const appLogin = new Set<string>();
    for (const h of IMPORT_HARNESSES) if (accounts.some((a) => a.key === h) && await aiLoginImportUsable(h)) appLogin.add(h);
    //  (#6237) pc — 켜 둔 내 컴퓨터에서 그 AI 가 로그인돼 있나(pc-login.ts). loggedIn 은 그대로 **중앙 컴퓨터**의 로그인이다.
    //   켜 둔 내 컴퓨터에 그 AI 가 없으면 싣지 않는다. 목록을 못 읽으면 칸 없이 종전 답이다.
    const { pcLoginOf, pcDevicesOf } = await import("./pc-login.js");
    const me = idOf(userOf(req));
    const rows = (await listNodes()).filter(n => !isSelfNode(n.id) && !isSessionHostNode(n.id));
    const peers = liveNodes();
    const pcNodes = await runNodesFor(me, rows, peers);
    const byId = new Map(pcNodes.map(n => [n.id, n]));
    //  #6707 — 꺼 둔 격리 실행도 깨울 수 있으면 켜진 기기다. 로그인하기 전에 쉬기 시작한 기기에서 로그인할 길이 여기뿐이다.
    const devices = pcDevicesOf(me, rows, [...peers, ...rows.flatMap((n) => { const f = byId.get(n.id); return f?.guest?.asleep ? [{ id: n.id, online: true, logins: f.logins }] : []; })]);
    res.json({ devices: devices.map(d => {
      const fact = byId.get(d.id);
      const remoteAi = fact?.remoteAi === true;
      return { ...d, remoteAi, ...(fact?.lent ? { lent: fact.lent } : {}), logins: fact?.logins ?? null, harnesses: remoteAi ? nodeHarnessList(d.id) ?? d.harnesses : d.harnesses };
    }), accounts: accounts.map((a, i) => {
      const pc = pcLoginOf(a.key, pcNodes);
      return { ...a, installed: installed[i], ...(appLogin.has(a.key) ? { appLogin: true } : {}), ...(pc ? { pc } : {}) };
    }) });
  }));
  // ── AI 로그인을 **터미널 없이** (#2055 후속, 2026-08-28) ─────────────────────────────────
  //  종전엔 «로그인 전용 세션 + 그 터미널을 새 탭»(웹) / **새 창**(데스크톱 앱)이었다. 사람이 실제로 할 일은
  //  «주소를 열고 코드를 넣는 것» 뿐인데 그걸 하려고 터미널 화면을 통째로 봤다. 여기서는 그 두 값만 준다.
  //  하네스별 차이는 ai-login-flow.ts 머리말이 정본이다(codex=코드를 보여준다 · claude=코드를 되받는다).
  //  ⚠ 대상은 codex·claude 뿐이다. agy 는 로그인 서브커맨드가 없고 grok·opencode 는 비대화형 한 줄이
  //   아니라(catalog.harnessLoginArgv 머리말), 그 둘은 종전 안내(터미널)로 간다 — 지어내지 않는다.
  const loginSeat = (req: express.Request): Promise<string | null> => loginSeatOf(userOf(req));
  const loginHarnessOf = (req: express.Request): AiLoginHarness => {
    const h = String(((req.body ?? {}) as Record<string, unknown>).harness ?? (req.query.harness ?? "")).trim();
    if (!isAiLoginHarness(h)) throw new HttpError(400, "이 AI는 이 화면에서 로그인할 수 없습니다. 터미널에서 로그인하세요.");
    return h;
  };
  // ── #4067 — 로그인을 CP 판으로(세션 컨테이너 없이) ─────────────────────────────────────────────
  //  아래 네 경로(대화형·헤드리스 × 시작·상태·붙여넣기·취소)는 **판으로 먼저** 묻고, 판이 못 받으면 종전 경로다.
  //  시작은 판을 쓸 수 있나로, 나머지는 «지금 시도 작업 행이 있나» 로 가른다(login-job.ts 머리말 — 청/녹 두 슬롯이
  //  같은 답을 봐야 한다). 사람 신원(userId)이 없는 토큰은 종전 경로다 — 작업 행의 주인이 될 수 없다.
  //  판 위임은 헤드리스 발급과 한 벌이다(headless-login-service.ts — 화면과 AI 도구 me_headless_login 이 같이 부른다).
  const restartOf = (req: express.Request): boolean => ((req.body ?? {}) as Record<string, unknown>).restart === true;
  const loginJobMember = (req: express.Request): string | null => userOf(req).userId || null;
  const loginJobStart = (req: express.Request, purpose: LoginPurpose, h: string): Promise<boolean> => loginJobStartFor(userOf(req), purpose, h, restartOf(req));
  const loginJobPaste = (req: express.Request, purpose: LoginPurpose, h: string, code: string): Promise<boolean> => loginJobPasteFor(userOf(req), purpose, h, code);
  const loginJobCancel = (req: express.Request, purpose: LoginPurpose, h: string): Promise<boolean> => loginJobCancelFor(userOf(req), purpose, h);
  //  판의 콜백 — **사용자 인증이 아니다.** 판이 받은 작업별 일회용 비밀(Bearer)로 그 작업 하나만 연다.
  //   테넌트는 앞단(CP 라우터)이 호스트로 정해 서명한 컨텍스트이고, 작업 행은 RLS 로 그 워크스페이스 것만 보인다.
  const loginJobIdOf = (req: express.Request): number => {
    const n = Number(req.params.id);
    if (!Number.isSafeInteger(n) || n < 1) throw new HttpError(404, "없는 로그인 작업입니다");
    return n;
  };
  const loginJobBearer = (req: express.Request): string => /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization ?? ""))?.[1] ?? "";
  app.post("/api/login-jobs/:id/tick", wrap(async (req, res) => {
    const { onLoginJobTick } = await import("./login-job.js");
    res.setHeader("Cache-Control", "no-store");
    res.json(await onLoginJobTick(loginJobIdOf(req), loginJobBearer(req), req.body));
  }));
  app.post("/api/login-jobs/:id/result", wrap(async (req, res) => {
    const { onLoginJobResult } = await import("./login-job.js");
    res.setHeader("Cache-Control", "no-store");
    res.json(await onLoginJobResult(loginJobIdOf(req), loginJobBearer(req), req.body));
  }));
  app.post("/api/login-jobs/:id/end", wrap(async (req, res) => {
    const { onLoginJobEnd } = await import("./login-job.js");
    res.setHeader("Cache-Control", "no-store");
    res.json(await onLoginJobEnd(loginJobIdOf(req), loginJobBearer(req), req.body));
  }));

  //  (#4970) 그 사람의 서버 계정(격리 박스의 box_<사람>)을 **로그인 전에** 갖춘다 — 사연은 login-seat-prep.ts 머리말.
  //   처음 설정 «AI 연결» 장면이 열 때 묻기만(start:false) 하고 — 만드는 중(preparing)이면 몇 초마다 다시 물어 다 되면(ready) 그린다 —
  //   사람이 서버 AI 의 [연결]을 누를 때 만들기를 시작한다(#5031 — 종전엔 인사·이름 장면에서 미리 시작했다).
  //   격리 박스가 아니면 «none» — 아무것도 안 한다.
  const seatDeps = (req: express.Request) => seatDepsOf(userOf(req));
  app.post("/api/ui/me/ai-login/prepare", auth, wrap(async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    //  start:false = 묻기만(#5031 — 처음 설정 AI 장면이 열 때). 생략은 종전대로 «없으면 시작».
    const state = await prepareMemberSeat(seatDeps(req), { retry: body.retry === true, start: body.start !== false });
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, state });
  }));
  app.post("/api/ui/me/ai-login/start", auth, wrap(async (req, res) => {
    const h = loginHarnessOf(req);
    //  #6657 — 중앙 컴퓨터 로그인을 빌려 도는 작업이 지난 계정의 «한도 초과» 에 묶여 있지 않게.
    const loginMember = userOf(req).userId;
    if (loginMember) {
      try { await (await import("../org/credentials/headless-choice.js")).noteCentralLogin(loginMember, h); }
      catch (e) { logger.warn({ err: (e as Error)?.message }, "로그인 시각 기록 실패"); }   // 로그인을 막지 않는다
    }
    if (await loginJobStart(req, "login", h)) {
      res.setHeader("Cache-Control", "no-store");
      res.json({ ok: true });
      return;
    }
    //  (#4970) 격리 박스 — 계정이 **다 만들어질 때까지** 기다린다(만드는 중이면 그 일 끝까지). 끝내 없으면 503 — 공용 자리로 몰래 가지 않는다.
    await awaitMemberSeat(seatDeps(req));
    const seat = await loginSeat(req);
    //  ⚠ restart 가 필요한 이유(실측 2026-08-28): 사람이 브라우저에서 **막히는** 경우가 있다 — 예컨대 ChatGPT
    //   계정에 «Codex용 장치 코드 인증» 이 꺼져 있으면 그 코드가 거기서 죽는다(#2232 원준님 실측). 그런데 우리
    //   쪽 프로세스는 15분을 더 기다리므로, 사람이 설정을 켜고 [다시 시도] 를 눌러도 start 는 «이미 돌고 있다» 며
    //   **죽은 코드를 그대로 다시 보여 준다.** 그러면 몇 번을 눌러도 같은 벽이다. 다시 시도는 새로 띄워야 한다.
    if (((req.body ?? {}) as Record<string, unknown>).restart === true) {
      await cancelAiLogin(seat, h, userOf(req));
      //  자리도 함께 버린다 — 다시 시도는 **새 컨테이너**에서 시작해야 지난 프로세스가 안 남는다.
      await dropLoginSession(userOf(req), h);
    }
    //  ⚠ user 를 넘긴다 — 매니지드에서 로그인 명령은 **세션 컨테이너**에서 돌아야 한다(하네스가 거기에만 있다).
    //   안 넘기면 종전처럼 tmux 컨테이너에서 돌아 «<하네스> 없음» 이 난다(#2454 이미지 분할 이후).
    await startAiLogin(seat, h, userOf(req));
    //  #3894 — 사람이 이 자리를 쓰는 중이라고 남긴다(회수 상한은 사람 신호로 잰다 — touchHarnessSeat 머리말).
    await touchHarnessSeat(userOf(req), h);
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true });
  }));
  //  화면이 폴링하는 자리 — 주소·코드·다음 단계. loggedIn 은 **자격 확인**이 정한다(프로세스가 끝난 것과 다르다).
  app.get("/api/ui/me/ai-login/state", auth, wrap(async (req, res) => {
    const h = loginHarnessOf(req);
    const me = loginJobMember(req);
    if (me) {
      const { loginJobLoginState } = await import("./login-job.js");
      //  loggedIn 은 자격 **파일**로 잰다(aiAccountStatus) — 설치 확인까지 하는 aiLoginCheck 는 배포에 따라 자리를 띄운다.
      const st = await loginJobLoginState({
        memberId: me, harness: h,
        loggedIn: async () => (await aiAccountStatus(userOf(req))).find((a) => a.key === h)?.loggedIn ?? null,
      });
      if (st) {
        res.setHeader("Cache-Control", "no-store");
        res.json(st);
        return;
      }
    }
    const seat = await loginSeat(req);
    const [raw, check] = await Promise.all([
      readAiLogin(seat, h, userOf(req)),
      aiLoginCheck(userOf(req), h).catch(() => null),
    ]);
    //  #3894 — 화면이 폴링하는 동안은 사람이 그 자리 앞에 있다. 장치 인증(최대 15분) 도중에 자리가 걷히지 않게 도장을 찍는다.
    await touchHarnessSeat(userOf(req), h);
    const st = parseAiLogin(h, raw);
    if (st.exited && st.exitCode === 0 && check?.loggedIn) await import("../org/credentials/headless-choice.js").then((m) => m.centralLoginDone(userOf(req).userId, h, true)).catch((e) => logger.warn({ err: (e as Error)?.message }, "로그인한 때 기록 실패"));
    res.setHeader("Cache-Control", "no-store");
    res.json({ ...st, loggedIn: check?.loggedIn ?? null, step: aiLoginStep(st, check?.loggedIn ?? null) });
  }));
  //  claude 전용 — 사람이 브라우저에서 받아 온 코드를 프로세스에 넣는다.
  app.post("/api/ui/me/ai-login/paste", auth, wrap(async (req, res) => {
    const h = loginHarnessOf(req);
    const code = String(((req.body ?? {}) as Record<string, unknown>).code ?? "");
    if (await loginJobPaste(req, "login", h, code)) { res.json({ ok: true }); return; }
    await pasteAiLogin(await loginSeat(req), h, code, userOf(req));
    await touchHarnessSeat(userOf(req), h);   // #3894 — 사람의 조작이다(위 state 와 같은 이유)
    res.json({ ok: true });
  }));
  //  (#6015) 데스크톱 앱이 그 사람 컴퓨터에서 받은 로그인을 넘겨받는다 — ChatGPT 를 기기 코드 없이 잇는 길(ai-login-import.ts 머리말).
  //   본문 { harness:"codex", purpose:"login"|"headless", auth:"<auth.json>" }. 값은 응답 · 로그에 싣지 않는다.
  app.post("/api/ui/me/ai-login/import", auth, wrap(async (req, res) => {
    const { importAiLogin } = await import("./ai-login-import.js");
    res.setHeader("Cache-Control", "no-store");
    res.json(await importAiLogin(userOf(req), req.body));
  }));
  app.post("/api/ui/me/ai-login/cancel", auth, wrap(async (req, res) => {
    const h = loginHarnessOf(req);
    if (await loginJobCancel(req, "login", h)) { res.json({ ok: true }); return; }
    await cancelAiLogin(await loginSeat(req), h, userOf(req));
    //  로그인 자리(세션 컨테이너)도 치운다 — 안 치우면 로그인마다 컨테이너가 쌓인다.
    await dropLoginSession(userOf(req), h);
    res.json({ ok: true });
  }));

  // ── 사람 없이 도는 작업의 자격을 **화면에서** (#4012 T12 · #4051) ────────────────────────────────
  //  중앙 샌드박스 판은 등록된 헤드리스 자격만 쓴다. 그 자격을 받는 길이 «터미널에서 setup-token → 숨은 화면에 붙여넣기»
  //  뿐이라 웹만 쓰는 첫 사용자는 막혔다. 여기서는 대화형 로그인과 **같은 자리**에서 발급 명령을 대신 돌리고
  //  (headless-login-run 머리말), 잡힌 자격을 이 조회가 곧바로 멤버 비밀로 저장한다 — 사람은 토큰을 보지 않는다.
  //  ⚠ 응답에 자격 값을 싣지 않는다. 러너 로그에도 없다(표식으로 바뀌어 있다).
  const headlessHarnessOf = (req: express.Request): HeadlessLoginHarness => {
    const h = String(((req.body ?? {}) as Record<string, unknown>).harness ?? (req.query.harness ?? "")).trim();
    if (!isHeadlessLoginHarness(h)) throw new HttpError(400, "자동 작업에 쓸 AI 계정은 Claude와 ChatGPT만 연결할 수 있습니다.");
    return h;
  };
  //  본문은 headless-login-service.ts 한 벌이다 — AI 도구(me_headless_login)가 같은 함수를 부른다(#5965).
  app.post("/api/ui/me/headless-login/start", auth, wrap(async (req, res) => {
    const r = await headlessLoginStart(userOf(req), headlessHarnessOf(req), { restart: restartOf(req) });
    res.setHeader("Cache-Control", "no-store");
    res.json(r);
  }));
  //  화면이 폴링하는 자리 — 주소·코드·다음 단계. 러너가 자격을 잡았으면 서비스가 **여기서** 저장한다(요청 문맥 = 이 워크스페이스).
  app.get("/api/ui/me/headless-login/state", auth, wrap(async (req, res) => {
    const st = await headlessLoginState(userOf(req), headlessHarnessOf(req));
    res.setHeader("Cache-Control", "no-store");
    res.json(st);
  }));
  app.post("/api/ui/me/headless-login/paste", auth, wrap(async (req, res) => {
    const h = headlessHarnessOf(req);
    const code = String(((req.body ?? {}) as Record<string, unknown>).code ?? "");
    res.json(await headlessLoginPaste(userOf(req), h, code));
  }));
  app.post("/api/ui/me/headless-login/cancel", auth, wrap(async (req, res) => {
    res.json(await headlessLoginCancel(userOf(req), headlessHarnessOf(req)));
  }));
  //  [내 AI 계정] «사람 없이 도는 작업» 행 — 연결 여부 · 연결 뒤에 난 실패 · 워크스페이스 실행 멤버.
  //  «정할 수 있나» 도 저장과 같은 판정이다 — 데스크톱의 관리자에게도 버튼·안내가 맞게 나온다.
  //  needed(#5167) — 이 서버의 자동 정리가 따로 받은 자격으로만 도나. 처음 설정 AI 연결 화면이 이 값이 참일 때만 그 자격을 함께 받는다.
  //  detail=1(#6657) — [환경설정 ▸ AI 계정] 만 쓰는 더 자세한 한 벌(한도 · 지금 쓰는 AI · 자료 정리를 맡은 사람). 자주 묻는 다른 화면은 종전 것을 받는다.
  app.get("/api/ui/me/headless", auth, wrap(async (req, res) => {
    const user = userOf(req);
    res.setHeader("Cache-Control", "no-store");
    res.json(req.query.detail === "1" ? await headlessAccountOf(user) : await headlessStatusOf(user));
  }));
  //  자료 정리에서 한도 초과 시 다른 AI 쓰기(#6657) — 언제나 본인 것만 바꾼다. 기본 AI 는 «내 계정» 의 차례로 정한다(#6830).
  app.post("/api/ui/me/headless/prefs", auth, wrap(async (req, res) => {
    const me = headlessMemberOf(userOf(req));
    const { headlessPrefPatch, saveHeadlessPref } = await import("../org/credentials/headless-choice.js");
    const patch = headlessPrefPatch(req.body);
    if (!patch) throw new HttpError(400, "바꿀 설정이 올바르지 않습니다.");
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, ...await saveHeadlessPref(me, patch) });
  }));
  //  [이 워크스페이스의 실행 멤버로 정하기] — 연결은 됐는데 실행 멤버가 비어 있을 때 사람이 스스로 마무리한다.
  //   대상은 언제나 요청한 본인이다(몸통의 멤버 id 를 읽지 않는다 — claimRunnerFromScreen 머리말).
  app.post("/api/ui/me/headless/runner", auth, wrap(async (req, res) => {
    const me = headlessMemberOf(userOf(req));
    const { claimRunnerFromScreen, headlessAdminFor } = await import("../org/credentials/headless-connect.js");
    const out = await claimRunnerFromScreen({ memberId: me, actor: me, isAdmin: await headlessAdminFor(userOf(req), me) });
    logger.info({ member: me, ok: out.ok, runner: out.ok ? out.runner : null }, "headless: 실행 멤버 화면 지정");
    if (!out.ok) throw new HttpError(out.status, out.error);
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, runner: out.runner });   // 화면은 이 뒤에 칸을 다시 그린다(상태를 여기서 또 만들지 않는다)
  }));
  //  자료 정리를 맡은 사람이 이미 정해져 있을 때 내가 맡는다(#6657) — 위와 같이 대상은 본인뿐이고, 권한은 더 좁다(replaceRunnerFromScreen 머리말).
  app.post("/api/ui/me/headless/runner/replace", auth, wrap(async (req, res) => {
    const me = headlessMemberOf(userOf(req));
    const { headlessAdminBasis, replaceRunnerFromScreen } = await import("../org/credentials/headless-connect.js");
    const out = await replaceRunnerFromScreen({ memberId: me, actor: me, basis: headlessAdminBasis(userOf(req)) });
    logger.info({ member: me, ok: out.ok, jobs: out.ok ? out.jobs : null }, "headless: 자료 정리를 맡을 사람 바꾸기");
    if (!out.ok) throw new HttpError(out.status, out.error);
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, runner: out.runner });
  }));

  app.get("/api/ui/me/ai-accounts/identity", auth, wrap(async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const user = userOf(req), me = idOf(user);
    // The desktop uses a member bearer instead of a web cookie. Both must resolve to a member.
    if (!me || user.appId || user.oauthClientId || !["session", "db"].includes(user.tokenSource ?? "") || (await getMember(me))?.state !== "active")
      throw new HttpError(403, "라이블리에 로그인한 뒤 확인해 주세요.");
    const { ai, node, memberProfile, stored } = req.query;
    if (ai !== "claude" && ai !== "codex") throw new HttpError(400, "AI를 다시 선택해 주세요.");
    if (node === undefined) {
      res.json({ identity: stored === "true" ? await (await import("../org/credentials/headless-connect.js")).storedAccountIdentity(me, ai) : await centralAccountIdentity(user, ai) });
      return;
    }
    if (typeof node !== "string" || !/^[a-z0-9][a-z0-9-]{1,63}$/.test(node)) throw new HttpError(400, "기기를 다시 선택해 주세요.");
    const row = await getNode(node);
    const peer = liveNodes().find(d => d.id === node && d.online);
    const op = pcOperation(me, row, peer, isSelfNode(node) || isSessionHostNode(node));
    if (!op || (memberProfile === "true") !== (op === "pcAiMember") || !nodeSupports(node, op)) {
      res.json({ identity: null });
      return;
    }
    const args = { action: "identity", ai };
    const result = await nodeRpc<{ identity?: unknown }>(node, op, op === "pcAiMember" ? { ...args, member: me } : args, 6500)
      .catch(() => null);
    res.json({ identity: accountIdentity(result?.identity, result?.identity) });
  }));

  const guestInstalls = new Map<string, number>();   // #6707 — 앱에 부탁한 설치(사람 · 노드 · 작업 번호 → 시작 시각)
  // 로그아웃 = 내 자격증명 파일 삭제(재로그인으로 복구 가능). 공유 계정(비격리 codex 등)은 서비스가 409 로 막는다.
  app.post("/api/ui/me/ai-accounts/device", auth, wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const { node, ai, action, id, code } = req.body ?? {};
    const args = { ai, action, id, ...(action === "submit" ? { code } : {}) };
    if (typeof node !== "string" || !/^[a-z0-9][a-z0-9-]{1,63}$/.test(node) || !validPcAction(args)) {
      throw new HttpError(400, "기기와 AI를 다시 선택해 주세요.");
    }
    // A shared or admin-accessible PC is not the requesting member's personal profile.
    const me = idOf(userOf(req));
    const row = await getNode(node);
    if (row?.owner_member === me) await ensureGuestAwake(row);   // #6707 — 꺼 둔 격리 실행이면 깨운 다음에 한다
    const peer = liveNodes().find(d => d.id === node && d.online);
    if (!peer) throw new HttpError(409, "이 컴퓨터가 연결돼 있지 않습니다. 컴퓨터가 켜져 있고 라이블리가 실행 중인지 확인해 주세요.");
    const op = pcOperation(me, row, peer, isSelfNode(node) || isSessionHostNode(node));
    if (!op) throw new HttpError(403, "이 컴퓨터에서는 로그인할 수 없습니다. 내가 연결했거나 팀에 공유된 컴퓨터인지 확인해 주세요.");
    if ((req.body.memberProfile === true) !== (op === "pcAiMember"))
      throw new HttpError(409, "그사이 컴퓨터 설정이 바뀌었습니다. 컴퓨터를 다시 선택해 주세요.");
    if (!nodeSupports(node, op)) throw new HttpError(409, "선택한 컴퓨터의 라이블리를 업데이트해 주세요.");
    //  #6707 — 격리 실행 환경에 AI 도구를 까는 일은 그 기기의 앱이 한다(공급사에서 직접 받고 해시를 확인한다). 깔리면 노드가 하네스 목록을 다시 알린다.
    if (guestOf(row?.guest) && (action === "install" || (action === "poll" && guestInstalls.has(`${me}:${node}:${id}`)))) {
      const key = `${me}:${node}:${id}`;
      if (action === "install") {
        if (!askGuestHarness(row!, ai)) throw new HttpError(409, "이 컴퓨터에서 라이블리 앱을 켠 뒤 다시 시도해 주세요.");
        guestInstalls.set(key, Date.now());
      }
      const done = (nodeHarnessList(node) ?? []).includes(ai);
      const expired = Date.now() - (guestInstalls.get(key) ?? 0) > 15 * 60_000;
      if (done || expired) guestInstalls.delete(key);
      res.json({ state: done ? "done" : expired ? "failed" : "running" });
      return;
    }
    //  #6999 — 격리 실행은 중앙에서 빌린 로그인으로 돈다. 다른 계정으로 로그인을 시작하면 도구가 그것부터 지우므로, 그만두거나 실패하면 곧바로 되돌린다.
    const lent = guestOf(row?.guest) ? await import("../ai-accounts/guest-login.js").then((m) => m.guestLogins()).catch(() => null) : null;
    if (action === "logout") lent?.signedOut(node, ai);
    const result = await nodeRpc<{state: string; url?: string; code?: string; paste?: boolean}>(node, op,
      op === "pcAiMember" ? { ...args, member: me } : args)
      .catch(() => { throw new HttpError(409, "선택한 컴퓨터와 연결이 끊겼습니다. 연결을 확인한 뒤 다시 시도해 주세요."); });
    if (!result || !["running", "done", "busy", "failed", "expired"].includes(result.state)) {
      throw new HttpError(502, "컴퓨터에서 로그인 진행 상태를 받지 못했습니다. 잠시 뒤 다시 시도해 주세요.");
    }
    if (result.state === "failed" || result.state === "expired")
      void lent?.reported(node, me, { [ai]: false }).catch((e) => logger.warn({ node, err: (e as Error)?.message }, "격리 실행에 중앙의 로그인을 되돌리지 못했다(비치명 — 세션을 만들 때 다시 준다)"));
    const url = result.state === "running" && typeof result.url === "string" ? deviceAuthUrl(ai, result.url) : undefined;
    res.json({ state: result.state, url, paste: !!url && ai === "claude" && result.paste === true,
      code: url && ai === "codex" && typeof result.code === "string" && /^[A-Z0-9]{3,8}-[A-Z0-9]{3,8}$/.test(result.code) ? result.code : undefined });
  }));

  app.post("/api/ui/me/ai-accounts/logout", auth, wrap(async (req, res) => {
    const harness = String(((req.body ?? {}) as Record<string, unknown>).harness ?? "").trim();
    if (!harness) throw new HttpError(400, "harness(AI 키)가 필요합니다");
    await aiAccountLogout(userOf(req), harness);
    await import("../org/credentials/headless-choice.js").then((m) => m.centralLoggedOut(userOf(req).userId, harness)).catch((e) => logger.warn({ err: (e as Error)?.message }, "로그아웃 기록 실패"));
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, accounts: await aiAccountStatus(userOf(req)) });
  }));
  // 고른 AI 하나를 판정한다(#1879) — 온보딩 «AI 잇기» 의 [로그인했어요] 가 누른 그 순간에만 부른다.
  //  ⚠ GET 이 아니라 POST 인 이유: antigravity 판정은 그 사람 자리에서 `agy models` 를 **실행**한다(실측 4.3초,
  //   네트워크). 캐시·프리페치가 붙으면 안 되는 부수효과 있는 조회라 GET 의 계약을 빌리지 않는다.
  //  others = 고른 것 말고 **이미 이어진** 헤드리스 하네스. 화면이 사람을 막지 않기 위해 쓴다 — 제미나이를 골랐어도
  //   claude 가 이어져 있으면 분석은 지금도 돌기 때문이다(welcome.analyze 가 resolveHeadlessHarness 로 그걸 고른다).
  app.post("/api/ui/me/ai-accounts/check", auth, wrap(async (req, res) => {
    const harness = String(((req.body ?? {}) as Record<string, unknown>).harness ?? "").trim();
    if (!harness) throw new HttpError(400, "harness(AI 키)가 필요합니다");
    const user = userOf(req);
    const [check, loggedIn] = await Promise.all([
      aiLoginCheck(user, harness),
      (async () => {
        const { memberLoggedInHarnessesAny } = await import("./profiles.js");
        const { HEADLESS_KEYS } = await import("../node/headless-harness.js");
        return (await memberLoggedInHarnessesAny(user.userId).catch(() => [] as string[]))
          .filter((k) => HEADLESS_KEYS.includes(k));
      })(),
    ]);
    //  #4742 — 다시 로그인했으면 수집 단위의 «로그인 끊김» 을 지운다(그 사람이 다시 담당 후보 줄에 선다). 그 AI 계정의 줄만이다 —
    //   Codex 로그인은 ChatGPT 로 모으는 줄이다(#6533). 다음 실행이 또 실패하면 다시 끊김으로 돌아간다. 기다리지 않는다.
    const provider = harness === "claude" ? "claude" as const : harness === "codex" ? "chatgpt" as const : null;
    if (provider && check.loggedIn === true && user.userId) {
      void import("../org/collect/unit-store.js").then((m) => m.markAssigneeHealthy(user.userId, undefined, provider)).catch(() => undefined);
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({ ...check, others: loggedIn.filter((k) => k !== harness) });
  }));

  // ── 멀티프로필 프로비저닝(#442) — 관리탭 전용(admin scope). 로그인(OAuth)은 멤버가 웹터미널에서 셀프서비스. ──
  const requireAdmin = (req: express.Request): void => {
    if (!userOf(req).scopes?.includes("admin")) throw new HttpError(403, "admin 권한이 필요합니다");
  };
  // 멤버별 프로필 상태 목록 — 관리탭이 '누가 프로비저닝/로그인됐나' 표로 보여준다.
  app.get("/api/ui/terminal/profiles", auth, wrap(async (req, res) => {
    requireAdmin(req);
    const members = (await listMembers().catch(() => []))
      .filter((m) => m.state !== "inactive" && m.kind !== "system");
    const profiles = [];
    for (const m of members) profiles.push({ id: m.id, name: m.display_name || m.id, kind: m.kind, scopes: m.scopes || [], status: await profileStatusFor(m.id), os: await memberOsStatus(m.id) });
    res.setHeader("Cache-Control", "no-store");
    res.json({ profiles });
  }));
  // 프로필 프로비저닝 — dir + 키트(settings·MCP). 실재 구성원만. 로그인은 별도(응답의 loginHint 로 안내).
  app.post("/api/ui/terminal/profiles/provision", auth, wrap(async (req, res) => {
    requireAdmin(req);
    const member = String((req.body ?? {} as Record<string, unknown>).member ?? "").trim();
    if (!member) throw new HttpError(400, "member(구성원 id)가 필요합니다");
    if (!(await listMembers().catch(() => [])).some((m) => m.id === member)) throw new HttpError(400, "존재하지 않는 구성원입니다");
    // #2174 — 프로필 토큰은 **멤버 추종**으로 굽는다(세션 권한 = 멤버 권한). 종전의 includeControlPlane opt-in 은
    //  사라졌다 — 옛 화면이 그 필드를 계속 보내도 무시된다(무해).
    const { slug, dir } = await provisionProfile(member);
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, member, slug, dir, status: await profileStatusFor(member),
      loginHint: `로그인(그 멤버 계정): 웹터미널에서 'CLAUDE_CONFIG_DIR=${dir} claude' 실행 후 /login` });
  }));
  // OS-유저 프로비저닝(#524) — 구성원별 OS 계정(box_<slug>) 생성(홈700·격리). root 스크립트를 잠긴 sudo 로.
  //  격리는 secure-by-default: 인프라 설치됨 + 이 멤버 provision 되면 자동 적용(별도 켜기 불요, =off 만 하드 비활성).
  app.post("/api/ui/terminal/members/provision-os", auth, wrap(async (req, res) => {
    requireAdmin(req);
    const member = String((req.body ?? {} as Record<string, unknown>).member ?? "").trim();
    if (!member) throw new HttpError(400, "member(구성원 id)가 필요합니다");
    if (!(await listMembers().catch(() => [])).some((m) => m.id === member)) throw new HttpError(400, "존재하지 않는 구성원입니다");
    const os = await memberOsStatus(member);
    if (!os.ready) throw new HttpError(409, "이 서버에는 계정을 나누는 기능이 설치되지 않았습니다. 서버에서 install-isolation.sh를 먼저 실행해 주세요.");
    // #2174 — 추종 토큰이라 opt-in 이 없다(위 provision 라우트와 같다). 옛 화면의 필드는 무시된다.
    const { slug, osUser } = await provisionMemberOs(member);
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, member, slug, osUser, os: await memberOsStatus(member),
      loginHint: `이제 이 멤버가 자기 새 세션에서 'claude' → /login 하면 자격증명이 /home/${osUser}/.claude(700)에 격리 저장됩니다.` });
  }));
}

// ── ② 세션 목록·단건 조회 + '내 질문'(transcript) 검색(#745) + 생성·수정·삭제(CRUD) ──
//  prompts* 두 라우트가 CRUD 사이에 끼어 있는 건 원래 등록 순서다(위 registerTerminal 주석 — 순서 보존 우선).
// (#3626) registerSessionInstance · recordSessionTenant 는 세션 생성 관문(session-launch.ts)에 있다 — 박스·노드·핸드오프·
//  복원·리브 킥오프가 전부 그 한 벌을 부른다(라우트 밖에서 세션을 여는 길이 생기면 반드시 함께 부른다).

function registerSessionCrudRoutes(app: express.Express, auth: express.RequestHandler): void {
  app.get("/api/ui/terminal/sessions", auth, wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    // 프로젝트 폴더 세션은 '프로젝트 공동 세션'. 기본은 숨긴다 — 이 응답을 '내 세션'으로 쓰는 소비자
    //  (대시보드 '내 AI 세션' 위젯 등)가 남의 세션까지 떠안지 않도록. includeProjects=1 을 준 호출자
    //  (AI세션 탭)만 프로젝트 세션을 함께 받는다: 프로젝트 세션은 #452 로 로그인한 전원 공개라
    //  listSessions 가 이미 소유·초대 필터를 건너뛰고 전부 돌려준다(여기서 더 좁히지 않는다).
    //  includeProjects=owned(#1139) — '내가 만든 프로젝트 세션까지'(남의 것은 제외). 대시보드 '내 AI 세션'용:
    //   그 위젯은 지금까지 프로젝트별 /projects/:id/sessions 를 덧붙여 프로젝트 세션을 채웠는데, 그 대상이
    //   my_session_count(라이브 tmux 세션 수)>0 인 프로젝트뿐이라 **세션이 전부 복원 가능(tmux 죽음)인 프로젝트는
    //   통째로 빠졌다** → 대시보드에 복원 가능 세션이 안 보였다. 서버가 owned 필터로 한 번에 주면 그 구멍이 없다.
    const ipRaw = String(req.query.includeProjects ?? "").trim().toLowerCase();
    const includeProjects = ipRaw === "1" || ipRaw === "true";
    const ownedProjectsOnly = ipRaw === "owned" || ipRaw === "mine";
    // #2600 T2 d4 — **주인이 있으면 게이트웨이는 목록을 자기 tmux 로 만들지 않는다.**
    //  멤버 PC 노드 세션은 여태 그랬다: 게이트웨이는 tmux 를 한 번도 안 부르고 op 를 그 노드로 넘긴다
    //  (`NODE_OPS` — «정책=게이트웨이, 실행=노드»). 매니지드만 예외였던 이유는 그 세션의 **주인 프로세스가
    //  노드에 없어서**였고, 그래서 게이트웨이가 기본값으로 주인 노릇을 하며 중계 너머 컨테이너까지 뻗었다.
    //  선언된 세션 호스트가 그 자리에 서면 예외가 사라져야 하는데, 그냥 두면 아래 `mergeSessionViews` 에서
    //  **local 이 이겨** 카드 메타를 계속 게이트웨이가 만든다(좌표만 물려받아 attach 만 호스트로 가는 반쪽).
    //  ⚠ 판정은 fail-closed 다 — 선언·온라인·신선한 스냅샷 셋이 다 참일 때만 놓는다. 잘못 놓으면 그 테넌트
    //   목록이 통째로 비므로, 모르면 종전대로 게이트웨이가 답한다(술어 머리말·session-host-ownership 시험).
    //  ⚠ 이 술어가 참이 되는 배포는 «선언된 세션 호스트를 띄운 테넌트» 뿐이다 — 셀프호스트·멤버 PC 배포는
    //   선언이 없어 한 줄도 안 바뀐다.
    const sessionHostOwns = gatewayDefersHere();   // #2600 T2 d6 — 스코프+판정+계수 한 자리(registry)
    const all = sessionHostOwns ? [] : await listSessions(userOf(req));
    // 분산 노드(#869) — 원격 노드 세션 병합(node 필드로 구분). 가시성은 개인 세션 규칙(소유자+초대)로 게이트웨이가 판정.
    const remoteAll = nodeSessionsFor(idOf(userOf(req)));
    // 복원 가능(#1059 E) — DB desired-state 에만 있고 지금 tmux 에 없는 세션(재부팅 사망·reaper 회수). 라이브 우선(이중표기 방지).
    //  #1791 — 노드 세션 행(node_id)도 여기 온다: 노드 스냅샷에 살아 있는 id 는 라이브가 SoT 라 뺀다(local ∪ remote).
    //  #4065 — 갓 만든 세션은 관측(호스트 스냅샷)에 늦게 잡힌다. 그 창에서 «중단됨» 으로 내면 화면이 대화창으로 열린다.
    //  #6887 — current 는 이 응답이 세션마다 덧붙이는 값(대화 uuid · 시킨 말 · 이름 출처 · 실행 모드)의 재료다. 복원 목록과 같은 행이라 함께 읽어 한 번만 묻는다.
    const [restorable, current] = await Promise.all([
      listRestorableSessions(userOf(req), new Set([...all, ...remoteAll].map((s) => s.id)), { startingGraceMs: SESSION_STARTING_GRACE_MS }),
      currentSessionRows().catch(() => undefined),   // 실패는 아래 sessionListRowsFor 가 다시 묻고 말한다
    ]);
    const proj = (s: SessionInfo): boolean => isProjectSessionDir(s.dir);
    const keep = (s: SessionInfo): boolean => includeProjects || !proj(s) || (ownedProjectsOnly && !!s.owned);
    // #4989 — `only=<세션 id>` 면 그 세션 행 하나만 낸다. 저속망에서 세션 주소로 켠 셸이 목록 전량(수백 행 · 수백 KB)을 기다리지 않고
    //  그 행 하나로 화면부터 세운다(web/v2/main.ts primeBootSession). 행 모양 · 장식 · 거르기(은퇴 · 휴지통 · 워크스페이스)는 전량과
    //  **같은 길**을 그대로 탄다 — 거르는 자리만 앞당긴다(행마다 붙이는 조회도 그 행 하나만 묻는다). 라이브 판정(위 restorable 의 제외 집합)은
    //  거르기 전 전량으로 한다 — 거른 뒤로 재면 살아 있는 노드 세션이 «복원 가능» 으로 함께 나간다.
    const only = typeof req.query.only === "string" ? req.query.only.trim() : "";
    const pick = (s: { id: string }): boolean => !only || s.id === only;
    const remote = remoteAll.filter(pick);
    const local = all.filter((s) => keep(s) && pick(s));
    const localRestorable = restorable.filter((s) => keep(s) && pick(s));
    // #1791 — 복원 가능 노드 세션 행의 노드 이름·온라인 여부(listRestorableSessions 는 id 만 안다). 프론트가 &node= 로 릴레이한다.
    await decorateNodeRows(localRestorable);
    // 세션마다 덧붙일 값을 한 번에 읽는다. DB 가 죽어도 목록은 나간다(best-effort — 값 없이).
    const rows = [...local, ...remote, ...localRestorable];
    const book = await sessionListRowsFor(rows.map((s) => s.id), current)
      .catch((e) => { logger.warn({ err: e }, "세션 목록 덧붙임 조회 실패 — 값 없이 나간다(비치명)"); return new Map<string, SessionListRow>(); });
    // #1719 — 라이브 행에 대화 uuid(claudeSessionId)를 싣는다. 새 셸의 세션 화면이 이 값으로 로컬 트랜스크립트를 잇고,
    //  중앙 세션 기록(v6/sessions — session_id 가 곧 이 uuid)과 같은 세션임을 알아 목록을 한 장으로 접는다. 없으면 화면은 '기록 없음'으로 다룬다.
    //  #1791 — 노드 세션도 org_session_state 행이 생겼으므로(/claude-uuid 가 그 행을 갱신) 같은 값으로 remote 행까지 채운다.
    for (const s of [...local, ...remote]) { const u = book.get(s.id)?.claude_session_id; if (u) s.claudeSessionId = u; }
    markLaunchFailed([...local, ...remote], book);   // #6999 — 시작하지 못하고 셸만 남은 세션은 떠 있어도 AI 가 꺼져 있다
    for (const s of rows) {
      const r = book.get(s.id);
      // #2197 — 사람이 **마지막으로 시킨 말**(훅 UserPromptSubmit 보고 → org_session_state.last_prompt). 사이드바 둘째 줄의 정본 —
      //  종전엔 화면이 세션마다 대화 꼬리(48~240KB)를 받아 찾았고, 노드 세션은 기록이 턴 끝에만 올라와 실시간이 아니었다.
      //  박스·노드 세션 모두 같은 행에 있다(#1791). 없으면(옛 훅·코덱스·셸) 화면이 종전 꼬리 조회로 폴백한다.
      //  ⚠ 복원 가능 행(localRestorable)도 덮는다 — dev 실측 목록 350행 중 323행이 그 부류(tmux 가 죽은 지난 세션)라,
      //   라이브만 덮으면 사이드바 '지난 세션' 묶음이 통째로 꼬리 조회 폴백(권한 403 → 빈 줄)에 남는다.
      if (r?.last_prompt) { s.lastPrompt = r.last_prompt; if (r.last_prompt_at) s.lastPromptAt = r.last_prompt_at; }
      // 이름의 출처(label_source) — 사람이 지은 이름은 프로젝트명과 같아도 화면이 걷지 않는다(web/lib/sess-name.ts human).
      if (r?.label_source) s.labelSource = r.label_source;
    }
    // 세션이 맡은 태스크 번호 — 세션 머리줄이 이름 뒤에 프로젝트처럼 `#번호` 를 적는다(원준 2026-10-10).
    try {
      const tm = await sessionTaskIdsFor(rows.map((s) => s.id));
      for (const s of rows) { const n = tm.get(s.id); if (n) s.taskNo = n; }
    } catch { /* 조회 실패 — 번호 없이 나간다 */ }
    // #1752 갭2 — 노드 세션 행에도 대화 uuid 를 싣는다(org_node_session_map — /claude-uuid 노드 분기가 채움).
    //  이 값이 실려야 새 셸 채팅창이 노드 세션을 중앙 기록(v6/sessions/:uuid/log)으로 읽고, 같은 기록 행과 한 장으로 접힌다.
    //  매핑의 node_id 와 지금 행의 노드가 다르면 버린다(노드 재등록·이름 재사용으로 남은 낡은 매핑 오염 방지).
    try {
      const nmap = await nodeSessionMapFor(remote.filter((s) => !s.claudeSessionId).map((s) => s.id));   // #1791 — 행이 없는 옛 노드 세션의 폴백
      for (const s of remote) { const m = nmap.get(s.id); if (m && s.node && m.node_id === s.node.id) s.claudeSessionId = m.conv_uuid; }
    } catch { /* 조회 실패 — uuid 없이 나간다 */ }
    // #1746 — 하네스별 대화창 능력(읽기·승인)을 행에 싣는다. 화면이 없는 능력의 버튼을 두지 않게(정직한 표면).
    // 같은 세션이 두 출처에 잡히면 카드 1장으로 접는다(#1716) — 인자 순서가 곧 우선순위(라이브 관측 > 기억).
    //  게이트웨이와 노드 에이전트가 같은 박스에서 돌면 **같은 tmux 서버**를 보므로 local 과 remote 에 같은 id 가
    //  동시에 잡힌다(실측: AI 세션 탭 카드가 전부 2장씩). liveIds 로 restorable 만 걸러선 이 짝을 못 막는다.
    // #1851 휴지통 — 내 표식을 행에 얹는다: 휴지통에 있으면 trashedAt(화면이 사이드바에서 빼고 휴지통 화면에 그린다),
    //  완전 삭제(purged)면 행 자체를 뺀다. 박스 id 와 대화 uuid 어느 이름으로든 표식이 있으면 그 세션의 것이다.
    //  DB 가 죽어도 목록은 나간다(best-effort — 표식 없이).
    let merged = mergeSessionViews(local, remote, localRestorable);
    // #2231 후속 — **이미 이어진(은퇴한) id 는 목록에 내지 않는다.**
    //  #2231 은 «가시성은 종전(DELETE)과 같다 — listAllSessionStates 가 superseded_by 로 거른다» 고 적었는데,
    //  그건 이 목록의 **DB 절반(localRestorable)** 뿐이다. 라이브 관측(collectSessions)과 노드 스냅샷은 tmux·
    //  에이전트가 말하는 대로 싣는다 — 이어진 뒤에도 옛 tmux 가 남아 있으면 그 id 가 다시 «살아 있는 세션»으로
    //  사이드바에 오른다. 누르면 개별 조회(GET …/sessions/:id)가 곧바로 movedTo 를 내 화면이 이어진 세션으로
    //  튕기고, 그 세션이 죽어 있으면 자동 이어받기가 돌아 **무한 이동·리로드**가 된다(2026-09-04 상민님 신고
    //  box-yoon-03da88c2 → 6ed6dfb9). 실측: 은퇴 100건 중 **7건**이 그 상태로 목록에 올라 있었다.
    //  ⚠ 목록만 «있다» 하고 나머지 전부가 «없다» 하는 행은 그 자체로 막다른 길이다 — 재는 자를 하나로 맞춘다.
    //  ⚠ 조회 실패는 거르지 않고 내보낸다(best-effort) — 막다른 행 몇 개보다 목록이 통째로 비는 게 나쁘다.
    try {
      const retired = await retiredSessionIds(merged.map((s) => s.id).filter((id) => !current?.has(id)));   // 현재 행에 있는 id 는 은퇴한 것이 아니다
      if (retired.size) merged = merged.filter((s) => !retired.has(s.id));
    } catch (e) { logger.warn({ err: e }, "세션 목록 은퇴행 필터 실패 — 거르지 않고 나간다(비치명)"); }
    for (const s of merged) withChatFields(s);
    try {
      const marks = await trashMapFor(idOf(userOf(req)));
      if (marks.size) {
        merged = merged.filter((s) => {
          const m = marks.get(s.id) || (s.claudeSessionId ? marks.get(s.claudeSessionId) : undefined);
          if (!m) return true;
          if (m.purged) return false;
          s.trashedAt = m.trashed_at;
          if (m.project_id != null) s.trashedWith = m.project_id;   // 프로젝트와 함께 버림(묶음) — 화면이 따로 버린 것과 가른다
          return true;
        });
      }
    } catch { /* 표식 조회 실패 — 휴지통 없이 나간다 */ }
    // #1875 — 라이브 목록도 **지금 워크스페이스**의 세션만. tmux/노드 목록은 owner 로만 걸러(전역 신원) 개인
    //  워크스페이스에 박스 전체 세션이 샜다(실측 신고). gw_session_map 부재/보관됨 = primary. 필터 실패는
    //  fail-closed 하지 않는다(격리는 v6/sessions SQL 필터가 이중으로 지킨다 — 여기서 막히면 목록이 통째로 빈다).
    try {
      const curWs = currentTenant()?.id ?? PRIMARY_TENANT_ID;
      const wsMap = await sessionWorkspaceIds(merged.map((s) => s.id));
      merged = merged.filter((s) => sessionInWorkspace(wsMap.get(s.id), curWs));
    } catch (e) { logger.warn({ err: e }, "세션 목록 워크스페이스 필터 실패 — 격리 없이 나간다(v6/sessions 가 이중 방어)"); }
    // #4551 — 위탁 워커에 «누가 시켰나» 표식을 얹는다(src/node/task-origin.ts 머리말). 화면이 그 워커를 시킨 세션의
    //  프로젝트 아래에 세우고 «리브가 한 일» 로 그린다. 조회 실패는 표식 없이 나간다(best-effort — 종전 화면 그대로).
    try {
      const origins = await taskOriginsForRows(merged.map((s) => ({ id: s.id, dir: s.dir, owner: s.owner })));
      if (origins.size) {
        const miss = missingOrigins(merged, origins);
        const states = await sessionListRowsFor(miss, current);
        //  ⚠ 내 세션(주인 · 초대)만 푼다 — 남의 세션 이름 · 프로젝트가 표식으로 새지 않게(visibleOriginStates 머리말).
        //  #5579 — 보는 사람을 넘겨 «무엇을 맡겼나» 는 그 워커의 주인에게만 싣는다(applyTaskMarks 머리말).
        const viewer = idOf(userOf(req));
        applyTaskMarks(merged as Array<(typeof merged)[number] & OriginRowLike>, origins, visibleOriginStates(states, viewer), viewer);
      }
    } catch (e) { logger.warn({ err: e }, "세션 목록 위탁 표식 실패 — 표식 없이 나간다(비치명)"); }
    // (#5999) 연결 도우미 — 보는 사람의 도우미 세션(지금 것 · 지난 것)에 «도우미» 표시를 단다. 화면이 사이드바 · 세션 목록에서 빼고
    //  가져오기 창으로만 보인다(사람에게 도우미는 하나다). 조회 실패는 표시 없이 나간다(종전 화면 그대로).
    try {
      const { getLivProfile } = await import("../org/store.js");
      const ids = helperIdsOf((await getLivProfile(idOf(userOf(req))))?.connect_helper);
      if (ids.length) markHelperRows(merged, new Set(ids), (s) => s.id);
    } catch (e) { logger.warn({ err: e }, "세션 목록 도우미 표시 실패 — 표시 없이 나간다(비치명)"); }
    // 프로젝트가 없는 세션에는 이유를 표시한다. 노드·중단된 세션도 DB의 생성 모드를 읽어야 현재 세션과 사이드바가 같은 말을 한다.
    // 행을 못 읽은 세션은 기존 표시로 남는다.
    for (const s of merged) {
      const st = book.get(s.id);
      if (!st) continue;
      s.livelyMode = st.incognito ? "incognito" : st.read_only ? "readonly" : "normal";
      if (st.owner === idOf(userOf(req)) && isHelperLaunch(st)) Object.assign(s, { helper: CONNECT_HELPER_MARK });
      if (!("task" in s && s.task)) s.kind = normalizeSessionKind(st.kind);
      if (st.owner === idOf(userOf(req)) && st.creation_origin) s.creationOrigin = st.creation_origin;
    }
    res.json({ sessions: merged });
  }));
  // 세션 종료 확인창이 '대화 기록이 남는지'를 **사실대로** 말하기 위한 최소 정책 조회(#1582).
  //  왜 필요한가: 종전 확인창은 전 화면에서 "되돌릴 수 없어요"라고 단언했지만, 종료(DELETE)는 tmux 를 죽이고
  //   desired-state 행을 지울 뿐 **작업 폴더도 대화록도 건드리지 않는다**. 반대로 "대화록은 남아요"라고 못 박아도
  //   조직이 세션 공유를 안 켰거나 그 하네스가 캡처 대상이 아니면 그건 거짓이 된다 — 어느 쪽으로도 단언하면 틀린다.
  //   그래서 프론트가 확인창을 그리기 직전에 이걸 한 번 물어보고 문구를 고른다.
  //  비밀 없음(캡처 on/off · 대상 하네스 · 보존일)이라 admin 게이트를 걸지 않는다 — 어차피 자기 세션을 종료하는
  //   모든 멤버가 알아야 할 사실이고, org_runtime_config 전량(work_roots 등)은 여기로 나가지 않는다.
  app.get("/api/ui/terminal/session-log-policy", auth, wrap(async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const c = await getRuntimeConfig();
    res.json({
      enabled: c.session_share.enabled,
      harnesses: c.session_share.harnesses,
      retentionDays: c.session_share.retention_days,   // 0 = 무제한
    });
  }));
  //  #4135 — 터미널 화면이 이 세션을 **어떤 하네스의 화면으로** 다뤄야 하는지. 종전엔 그 사실이 화면 코드에
  //   클로드 기준으로 박혀 있어, codex 세션에서 폰 선택지 단추가 아무것도 고르지 못하고 첫 지시가 부팅
  //   대화상자에 먹혔다(실측 2026-09-24). 출처는 하네스 어댑터 한 곳이다(harness-io/term-ui.ts).
  //  ⚠ 모르는 하네스면 **필드를 뺀다** — 화면은 모르면 특수동작을 하지 않는다(claude 로 추측하지 않는다).
  const termFields = (harness: string | null | undefined): { harness?: string; harnessLabel?: string; termUi?: TermUiWire } => {
    const a = harnessIo(harness);
    //  harnessLabel 은 화면 **문구**용이다(«…에게 전달했어요»). 종전엔 그 자리에 '클로드' 가 박혀 있어서
    //   codex 세션에서도 클로드라고 말했다 — 사람이 어느 AI 에게 보냈는지를 화면이 틀리게 말하면 안 된다.
    //  ⚠ 셸 세션엔 이름표를 싣지 않는다 — «이미지를 셸에게 줄 때» 같은 문장이 된다. 화면이 'AI' 로 말한다.
    return a ? { harness: a.key, ...(a.key === "shell" ? {} : { harnessLabel: a.label }), termUi: termUiWire(a.term) } : {};
  };
  // 단일 세션의 현재 이름 — 단독 터미널 페이지가 id 로 조회(프로젝트 세션은 목록에서 빠져 ?label= 폴백만 됐던 문제 해결).
  //  접근통제: canAttach(소유자·초대된 멤버, 프로젝트 세션은 전원 #452) — 입장 가능한 사람만 이름을 읽는다.
  app.get("/api/ui/terminal/sessions/:id", auth, wrap(async (req, res) => {
    const uid = idOf(userOf(req));
    const isAdmin = !!userOf(req).scopes?.includes("admin");
    const id = req.params.id;
    res.setHeader("Cache-Control", "no-store");
    // 노드 세션(#869) — 마지막 상태 스냅샷에서 가시성 판정 후 라벨 반환(노드 오프라인이어도 표시 가능).
    //  #2592 — 셀프 노드 좌표는 접는다(relayNodeId): 그 세션은 중앙 tmux 에 그대로 있으므로 아래 desired/박스
    //   갈래가 즉답으로 판정한다. 남겨 두면 «노드에 물어보는» 갈래로 새서 3초 스냅샷 지연을 그대로 얻는다.
    const nodeId = await placedNode(req.params.id, relayNodeId(req.query.node as string | undefined, isSelfNode));   // #6704 — 옮긴 세션이면 지금 자리로
    // 🔴 #2108 — 이 메타는 **부팅 게이트(maybeRestoreOnOpen)의 유일한 입력**이다. 여기서 restorable 을 한 번
    //  잘못 내면 화면은 WS 도 안 붙이고 곧장 복원으로 간다 — 그래서 '모름'을 '죽음'으로 접으면 안 된다.
    if (nodeId) {
      const s = nodeSessionsFor(uid).find((x) => x.node?.id === nodeId && x.id === id);
      if (s) { res.json({ id: s.id, label: s.label, projectId: s.projectId || 0, ...termFields(s.harness) }); return; }
      // #1791 — 스냅샷에 없다 = 그 노드에서 죽었다(또는 노드가 스냅샷을 아직 안 올렸다). 아래 desired-state 경로로 떨어져
      //  '복원 가능'을 알린다(종전엔 여기서 403 — 노드 세션은 desired-state 가 없어 알릴 것이 없었다).
      // ⚠ #2108 — 괄호 안의 두 번째 경우가 실제로 났다. 상태 push 는 3초 주기라 **방금 만든 살아있는 세션**이
      //  그 창 동안 스냅샷에서 빠지는데, 종전엔 그걸 그대로 '복원 가능'으로 냈다. 그래서 아래 갈래는 스냅샷
      //  부재를 dead 로 접지 않고 **ask** 로 보내 노드에 확답을 구한다(nodeSessionMetaMode 머리말).
    }
    // 복원 판정에 쓸 desired-state 는 한 번만 읽어 아래 세 갈래(노드·박스 사망·권한없음)가 나눠 쓴다.
    const st = await getSessionState(id);
    // #1791 — 노드 세션의 desired-state(node_id) — 라이브 스냅샷에 없으면 죽은 것이다. 게이트웨이 tmux 를 묻지 않는다
    //  (그 id 는 여기 tmux 에 없고, canAttach 가 DB owner 로 통과해 빈 라벨을 돌려주는 오답을 막는다).
    if (st?.node_id) {
      const ln = liveNodes().find((n) => n.id === st.node_id);
      // platform — 상세/복원 응답에도 실어 화면이 Windows pane 제외 규칙을 첫 렌더에서 쓴다(#6314).
      //  캐시에 없으면 DB 한 행만 본다(목록 전체 listNodes 는 쓰지 않는다).
      let platform = nodePlatform(st.node_id);
      let nodeName = ln?.name || st.node_id;
      if (platform == null || !ln?.name) {
        const row = await getNode(st.node_id).catch(() => undefined);
        if (row?.platform) platform = row.platform;
        if (row?.name) nodeName = row.name;
      }
      const nodeBadge = { id: st.node_id, name: nodeName, online: !!ln?.online, platform };
      // ★ 좌표(?node=)를 못 받은 호출도 **여기서 생사를 확인한다** — 판정표는 session-meta.ts nodeSessionMetaMode.
      //  스냅샷은 메모리 레지스트리라 새 왕복이 없다.
      let alive: NodeSessionInfo | undefined;
      const mode = nodeSessionMetaMode(nodeId, st.node_id, (nid) => {
        alive = nodeSessionsFor(uid).find((x) => x.node?.id === nid && x.id === id);
        return !!alive;
      });
      if (mode === "alive" && alive) { res.json({ id: alive.id, label: alive.label, projectId: alive.projectId || 0, node: nodeBadge, ...creationFieldsForViewer(st, uid), ...termFields(alive.harness) }); return; }
      const dead = deadSessionMeta(id, st, uid, isAdmin, await viewerSeesFor(uid));
      // #2231 — 이미 이어진 id 다. 되살리라고 하지 말고 **이어진 세션을 알려 준다**(화면이 그리로 옮긴다).
      if (dead.kind === "moved") { res.json({ id, movedTo: (await resolveSessionSuccessor(id).catch(() => null)) ?? dead.to, node: nodeBadge }); return; }
      if (dead.kind !== "ok") throw new HttpError(404, SESSION_NOT_FOUND);
      // 🔴 #2108 — 스냅샷이 모르는 자리(ask)는 **노드에 확답을 구한다**(#835 '확답 only'). 부재는 죽음의 근거가
      //  아니다 — 상태 push 3초 주기 때문에 방금 만든 살아있는 세션이 그 창 동안 목록에서 빠진다.
      //  확답을 못 받으면(null: 오프라인·무응답) 종전대로 '복원 가능'이다 — 그 경우 복원 라우트가 다시 gone 을
      //  물어 409("노드가 응답하지 않아…")로 정직하게 멈춘다. 조용한 빈 피커 대신 읽을 수 있는 이유가 남는다.
      //  ⚠ 확답은 **desired-state 가 아는 노드**(st.node_id)에 구한다 — 좌표 없이 온 호출도 여기로 오기 때문이다.
      //  ⚠ 접근통제(deadSessionMeta)를 통과한 뒤에만 묻는다 — 남의 세션 id 로 노드에 왕복을 시키지 않는다.
      const nodeGone = mode === "ask" ? await nodeSessionGone(st.node_id, id) : null;
      //  #3626 — 갓 만든 세션이면 «못 봤다/아직 없다» 를 죽음으로 접지 않는다(nodeMetaRestorable 머리말).
      //   나이는 desired-state 의 created(epoch초) — 모르면 null 로 넘겨 종전 판정 그대로 둔다.
      const ageMs = st.created != null ? Date.now() - Number(st.created) * 1000 : null;
      const body = nodeMetaRestorable({ mode, nodeGone, ageMs })
        ? dead.body
        : { id: dead.body.id, label: dead.body.label, projectId: dead.body.projectId };
      res.json({ ...body, node: nodeBadge });
      return;
    }
    // ★ #1820 — 박스 세션이 tmux 에 없으면 **여기서** '복원 가능'을 알린다. canAttach 뒤로 미루면 안 된다:
    //  ownerMeta 가 desired(DB) 우선이 되면서(#109 3be85ae, 2026-08-14) **죽은 세션도 canAttach 를 통과**해
    //  아래 라벨 조회(tmux)로 흘렀고, 그 결과 `{label:"", projectId:0}` 만 나가 restorable 신호가 통째로 빠졌다.
    //  화면은 그걸 '그냥 끝난 세션'으로 읽어(goneMode 'end') **모든 진입점에서 복원이 죽었다**(실측 dev 2026-08-20:
    //  내 세션 219건 중 198건이 이 상태 — 세션을 여는 일의 대부분이 막다른 길이었다).
    //  ⚠ sessionGone 은 tmux 가 "그런 세션 없다"고 **확답**할 때만 true 다(소켓 불통·타임아웃은 false) — 모르면
    //   종전 경로로 흘러 살아 있는 세션을 죽었다고 오판하지 않는다(#835 '확답 only').
    //   (#4940) 셀프호스트(기본 소켓 · 다른 워크스페이스 전용 서버 없음)에서 tmux 서버가 아예 없다는 두 번의 답도 확답이다(tmux-exec localServerAbsentVerdict).
    //  #3752 ④ — 판정을 **셋**으로 받는다. 종전 `sessionGone` 은 «모른다» 를 «살아 있다» 로 접었고, 매니지드에서
    //   샌드박스가 wedged 되면(브로커 503 LVLY_STATE_UNKNOWN) 그 접기 때문에 사람이 «응답이 없다» 로만 겪었다
    //   (#3688 실측). 자동 경로의 접기는 그대로 두고, 이 자리에서만 «못 봤다» 를 사람에게 말한다.
    const goneVerdict = await sessionGoneVerdict(id);
    if (goneVerdict === null) {
      const dead = deadSessionMeta(id, st, uid, isAdmin, await viewerSeesFor(uid));
      //  ⚠ restorable 을 내지 않는다 — 확답이 없으니 «되살릴 수 있어요» 를 약속하지 않는다(unknownStateMeta 머리말).
      //   화면은 stateUnknown 을 보고 «상태를 확인할 수 없어요» + [강제로 되살리기](force=1)를 그린다.
      if (dead.kind === "ok") { res.json(unknownStateMeta(dead.body)); return; }
      if (dead.kind === "moved") { res.json({ id, movedTo: (await resolveSessionSuccessor(id).catch(() => null)) ?? dead.to }); return; }
      if (dead.kind === "forbidden") throw new HttpError(404, SESSION_NOT_FOUND);
      //  kind:"none" — desired-state 가 없어 되살릴 근거 자체가 없다. 종전 흐름(아래)으로 흘려보낸다.
    } else if (goneVerdict === true) {
      const dead = deadSessionMeta(id, st, uid, isAdmin, await viewerSeesFor(uid));
      if (dead.kind === "ok") { res.json(dead.body); return; }
      // #2231 — 이 id 는 이미 새 세션으로 이어졌다. '중단된 세션'이라고 말하면 화면이 복원을 약속했다가 404 를 받는다.
      if (dead.kind === "moved") { res.json({ id, movedTo: (await resolveSessionSuccessor(id).catch(() => null)) ?? dead.to }); return; }
      if (dead.kind === "forbidden") throw new HttpError(404, SESSION_NOT_FOUND);
      // kind === "none" — 행이 없다. 종전엔 곧장 종전 흐름(→ 403/빈 라벨)으로 흘러 화면이 막다른 길이었다.
      //  #2231 — 그 전에 **대화로 한 번 더 찾아본다**: 같은 대화를 들고 있는 내 최신 세션이 있으면 그리로 안내한다.
      //  (이정표가 없는 옛 id — 이 변경 이전에 복원됐거나, 사람이 지웠거나, 워크스페이스 회수로 사라진 행.)
      const moved = await resolveSessionSuccessor(id).catch(() => null);
      const movedSt = moved ? await getSessionState(moved).catch(() => undefined) : undefined;
      if (moved && movedSt && (movedSt.owner === uid || isAdmin)) { res.json({ id, movedTo: moved }); return; }
    }
    if (!(await canAttach(id, uid))) {
      // 여기 온 이유는 «죽음» 이 아니라 **«입장 권한 없음»** 이다 — 죽음 판정은 위 3값 게이트(#3752 ④)가
      //  이미 끝냈고(복원 신호·이정표·403 을 거기서 다 낸다), #1876 S1 로 attach 의 프로젝트 예외가 없어져
      //  초대받지 않은 사람은 **살아 있는 세션에서도** 이 자리로 떨어진다. 그러니 복원 신호를 만들지 않는다.
      //  종전엔 여기에 deadSessionMeta 폴백(#1059 E)이 남아 있었는데, 그 함수는 admin 을 소유자와 같은 축으로
      //  보아 kind:"ok"(restorable·canRestore) 를 내준다 → **살아 있는 남의 세션이 «중단됨, 복원 가능»** 으로
      //  나갔다. 부팅 게이트(#1820)는 그 메타만 보고 WS 도 붙이지 않은 채 복원으로 가고, 복원 라우트는 같은
      //  tmux 를 보고 already:true 를 내고, 화면은 그걸 받아 새로고침한다 → **무한 새로고침**(실측 2026-09-09).
      //  ⚠ 그 폴백은 이 자리에서 이미 도달 불가였다 — 위 게이트가 ok·moved·forbidden 을 전부 소진하므로 여기
      //   오는 것은 kind:"none"(desired-state 없음) 뿐이고, deadSessionMeta 는 순수 함수라 같은 입력에 같은 답을
      //   낸다. 유일하게 살아 있던 경로가 goneVerdict === false, 곧 위 사고의 그 경로다.
      //  404(존재를 확인해 주지 않음)는 다른 canAttach 실패 자리들과 같은 규약이다.
      throw new HttpError(404, SESSION_NOT_FOUND);
    }
    // 라벨 + 프로젝트 id 를 함께 반환 — 프로젝트 세션이면 프론트가 상단 '프로젝트 페이지 열기' 버튼을 켠다(개인 세션은 0 → 숨김).
    //  ★ desired-state(DB) 가 있으면 **그 값**이다(2026-09-08, #3656). 이 메타는 터미널 화면의 부팅 게이트라 세션을 열 때마다
    //   불리는데, 매니지드에선 tmux show-options 하나가 중계 왕복 하나(허브 → 노드 브로커 → runsc exec, 4% 확률로 3~20초)다.
    //   라벨·프로젝트는 생성·이름변경·프로젝트 연결이 전부 DB 에도 적으므로(upsertSessionState·editSession·session-project)
    //   같은 답을 왕복 없이 낸다. 행이 없거나 값이 비었을 때만 종전대로 tmux 에 묻는다(무회귀).
    const [label, projectId] = await Promise.all([
      st?.label ? Promise.resolve(st.label) : getSessionLabel(req.params.id),
      st?.project_id != null ? Promise.resolve(Number(st.project_id) || 0) : getSessionProject(req.params.id),
    ]);
    //  #4135 — 화면 사실은 desired-state 의 하네스로 답한다. **tmux 에 따로 묻지 않는다** — 이 메타는 세션을 열 때마다
    //   불리고 매니지드에선 show-options 하나가 중계 왕복 하나다(위 라벨 주석과 같은 이유). 행이 하네스를 모르면
    //   필드가 빠지고, 화면은 종전(특수동작 없음) 그대로 움직인다.
    res.json({ id: req.params.id, label, projectId, kind: normalizeSessionKind(st?.kind),
      ...(st?.owner === uid && st.creation_origin ? { creationOrigin: st.creation_origin } : {}), ...termFields(st?.harness) });
  }));
  // 이 세션에서 사용자가 클로드에게 보낸 질문(프롬프트)만 모아 시간순 반환(#745 카드 '내 질문' 팝아웃).
  //  접근통제: canAttach(입장 가능한 사람 = 대화도 볼 수 있음, 프로젝트 세션은 전원 #452). 대화 기록 = ~/.claude 트랜스크립트.
  app.get("/api/ui/terminal/sessions/:id/prompts", auth, wrap(async (req, res) => {
    const uid = idOf(userOf(req));
    //  #2592 — 셀프 노드 좌표는 접는다: 같은 tmux 라 아래 중앙 경로가 같은 답을 즉답으로 준다(relayNodeId 머리말).
    const nodeId = await placedNode(req.params.id, relayNodeId(req.query.node as string | undefined, isSelfNode));   // #6704 — 옮긴 세션이면 지금 자리로
    if (nodeId) { // 노드 세션(#875 ③) — 인가(nodeCanAttach) 후 노드 트랜스크립트 릴레이.
      const v = await nodeCanAttach(nodeId, req.params.id, uid);
      if (!v.ok) throw new HttpError(v.code === 4410 ? 404 : v.code === 4462 ? 503 : 403, v.reason);
      const out = await relayNodeOp(nodeId, "prompts", { id: req.params.id, user: { userId: uid } });
      res.setHeader("Cache-Control", "no-store"); res.json(out); return;
    }
    if (!(await canAttach(req.params.id, uid))) throw new HttpError(404, SESSION_NOT_FOUND);
    //  #4135 — 기록의 자리는 하네스마다 다르다. claude 는 cwd 규약 폴더(그 폴더의 대화를 **전부** 합친다 — 압축 전
    //   파일·프로필 여러 벌)라 종전 경로가 더 많이 찾고, 그 밖의 하네스는 규약이 없어 훅이 보고한 경로를 어댑터
    //   파서로 읽는다. 종전엔 claude 경로 하나뿐이라 codex 세션의 💬 목록이 **언제나 비어 있었다**.
    const st = await getSessionState(req.params.id).catch(() => undefined);
    const out = (st?.harness && st.harness !== "claude")
      ? await sessionPromptsFromTranscript(req.params.id)
      : await sessionPrompts(await resolveSessionDir(req.params.id, () => sessionDir(req.params.id)));
    res.setHeader("Cache-Control", "no-store");
    res.json(out);
  }));
  // 이 세션의 AI 에게 프롬프트를 보낸다(#1664) — 사람이 웹터미널에 붙어 타이핑하는 것과 같은 일을 화면이 대신한다.
  //  리브(#1631)가 "홈에서 열면 바로 진단이 시작된다"를 만드는 통로이자, 화면에서 세션에 일을 시키는 일반 경로다.
  //  ⚠ 인가는 **canAttach 와 동급**이다 — 입장할 수 있는 사람은 어차피 터미널에서 직접 칠 수 있으므로 더 좁힐 이유가
  //   없고, 더 넓히면 남의 AI 에게 명령하는 통로가 된다. 노드 세션은 nodeCanAttach(정책=게이트웨이).
  //  실행은 node/session-inject 가 로컬/원격을 갈라 맡는다 — 크론 주입과 **같은 경로**다(두 벌 두면 한쪽만 고쳐진다).
  // 열려 있는 탭의 테마를 지금 바꾼다(#1683 후속2) — 화면의 '현재 열린 탭 모두 적용' 이 켜진 상태에서
  //  사람이 테마를 바꾼 순간에만 불린다(자동 주입 금지 — send-keys.applyLiveTheme 주석).
  //  ⚠ 한 세션이라도 실패하면 **그 사실을 그대로 돌려준다** — 화면이 "3개 바꿨어요 · 1개는 지원 안 해요" 를
  //   말해야 하기 때문이다. 조용히 성공으로 접으면 사용자는 왜 한 탭만 다른지 알 길이 없다.
  app.post("/api/ui/terminal/sessions/theme", auth, wrap(async (req, res) => {
    const uid = idOf(userOf(req));
    const b = (req.body ?? {}) as Record<string, unknown>;
    const theme = normalizeTheme(b.theme);
    if (!theme) throw new HttpError(400, "테마 값이 dark|light 가 아닙니다");
    const ids = Array.isArray(b.ids) ? b.ids.map((x) => String(x)).filter(Boolean).slice(0, 40) : [];
    if (!ids.length) throw new HttpError(400, "대상 세션이 없습니다");
    const { applyLiveTheme } = await import("./send-keys.js");
    const { nodeOfSession } = await import("../node/registry.js");
    const results: Array<{ id: string; status: string; detail?: string; harness?: string }> = [];
    for (const id of ids) {
      if (!(await canAttach(id, uid))) { results.push({ id, status: "error", detail: SESSION_NOT_FOUND }); continue; }
      const harness = await sessionHarnessKey(id);
      const r = await applyLiveTheme(id, harness, theme);
      // ⚠ 노드(멤버 PC) 세션 판정은 **라이브 관측 뒤에** 한다(#1716 과 같은 함정): 게이트웨이 박스가 노드로도
      //  등록돼 있으면 그 박스의 로컬 세션이 노드 스냅샷에도 잡혀, 먼저 물어보면 로컬 세션까지 '노드'로 접힌다.
      //  applyLiveTheme 이 로컬 tmux 에서 못 찾았을 때만(gone) 노드인지 되짚어 사유를 정확히 바꿔 준다.
      if (r.status === "gone" && nodeOfSession(id)) {
        results.push({ id, harness, status: "unsupported", detail: "노드 세션은 아직 지원하지 않습니다" });
        continue;
      }
      results.push({ id, harness, ...r });
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({ results, applied: results.filter((r) => r.status === "applied").length });
  }));

  // ── 세션 상태 통로(SSE) — 하네스 무관. «대화 파일이 자랐다»(#3699) · «말을 다 쳤다»(#4794)가 여기로 온다. ──
  app.get("/api/ui/terminal/sessions/:id/events", auth, wrap(async (req, res) => {
    const uid = idOf(userOf(req));
    if (!(await canAttach(req.params.id, uid))) throw new HttpError(404, SESSION_NOT_FOUND);
    const { onSessionEvent } = await import("./harness-io/runtime-bus.js");
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      connection: "keep-alive",
      "x-accel-buffering": "no",              // 프록시 버퍼링 금지 — 조각이 뭉쳐 오면 스트리밍이 아니다
    });
    const send = (e: unknown): void => { try { res.write(`data: ${JSON.stringify(e)}\n\n`); } catch { /* 이미 닫힘 */ } };
    const off = onSessionEvent(req.params.id, send);
    //  ★ #3699 — 이 구독이 대화 파일 감시의 **참조 하나**를 쥔다(세션당 1개를 탭들이 공유한다).
    //   여기서 잡는 이유: 감시는 «보는 사람이 있을 때만» 돌아야 하고, 그 사실을 아는 곳이 이 통로다.
    //   구독 시점의 상태를 곧바로 알려 준다 — 화면은 이 값을 보고 폴 주기를 정한다(못 밀면 안 늦춘다).
    const { acquireTranscriptWatch, transcriptWatchLive } = await import("./transcript-watch.js");
    const release = acquireTranscriptWatch(req.params.id);
    send({ t: "transcript.watch", live: transcriptWatchLive(req.params.id) });
    const beat = setInterval(() => { try { res.write(": beat\n\n"); } catch { /* */ } }, 25_000);
    req.on("close", () => { off(); release(); clearInterval(beat); });
  }));

  app.post("/api/ui/terminal/sessions/:id/prompt", auth, wrap(async (req, res) => {
    const uid = idOf(userOf(req));
    const body=(req.body ?? {}) as Record<string,unknown>;
    const { requestMessage,requestPreferences,preferencesFor }=await import("../agent-runtime/entry-settings.js");
    const text=requestMessage(String(body.text ?? ""),preferencesFor(requestPreferences,body.request_settings));
    //  #2600 T2 d6 — «좌표가 있다» 가 아니라 **«정말 저쪽 기계다»** 로 가른다(remoteNodeOfSession — 대화창·키 라우트와 같은 함수).
    //   세션 호스트가 상주하면 매니지드 세션 전부에 호스트 좌표가 붙는데, 그걸 노드 세션으로 읽으면 말이 아웃박스(#1753 —
    //   입력창 확인·에코 확정·재시도)를 건너뛰고 호스트 send-keys 로 곧바로 친다(2026-09-11 실측: 응답이 `queued·outbox_id`
    //   가 아니라 `{ok:true}` 였다). 로그인·대화상자에 멈춘 세션이면 그 글자가 조용히 사라지는 바로 그 경로다.
    //  판정 + 배달은 deliverPromptForMember(deliver-prompt.ts) 한 벌 — 앱 화면의 chat-send(#4594)도 같은 함수를 탄다.
    //   배달 본체는 deliver-prompt.ts(#1631 — 리브 2턴이 같은 통로를 탄다).
    const { deliverPromptForMember } = await import("./deliver-prompt.js");
    res.json(await deliverPromptForMember(req.params.id, uid, text));
  }));
  // 이미 떠 있는 세션의 **모델·추론강도**를 바꾼다(#1758) — 대화창 입력칸 아래 드롭다운이 부른다.
  //  세션은 이미 argv 로 떠 있어 플래그로는 못 바꾼다. 사람이 터미널에서 치는 것과 **같은 슬래시 명령**을 넣는 수밖에 없고,
  //  그 통로는 프롬프트와 **같은 아웃박스**다(#1753) — 직접 send-keys 하면 배달자가 프롬프트를 넣는 중간에 끼어들어
  //  둘 다 깨진다. 큐가 세션당 직렬이라 순서(모델 먼저, 그 다음 프롬프트)도 큐가 지킨다.
  //  제공자는 여기서 못 바꾼다 — 다른 CLI 를 띄우는 일이라 새 세션의 몫이다.
  //  ⚠ 하네스는 **서버가 해소한다**(desired-state → 노드 스냅샷 → tmux 옵션). 화면이 보낸 값을 믿으면 남의 하네스
  //   명령을 대신 치게 하는 통로가 된다. 값도 그 하네스 카탈로그의 선택지로 화이트리스트한다.
  app.post("/api/ui/terminal/sessions/:id/runtime", auth, wrap(async (req, res) => {
    const uid = idOf(userOf(req));
    const b = (req.body ?? {}) as Record<string, unknown>;
    const AXES: ReadonlyArray<{ axis: "model" | "effort"; ko: string; flag: string }> = [
      { axis: "model", ko: "모델", flag: "--model" },
      { axis: "effort", ko: "추론강도", flag: "--effort" },
    ];
    const want = AXES.map((a) => ({ ...a, v: String(b[a.axis] ?? "").trim() })).filter((a) => a.v);
    if (!want.length) throw new HttpError(400, "바꿀 값이 없습니다");
    //  #2600 T2 d6 — 프롬프트 라우트와 같은 판정(remoteNodeOfSession). 매니지드 세션의 슬래시 명령도 아웃박스로 간다.
    const nodeId = (await remoteNodeOfSession(req.params.id, sessionGone)) ?? "";
    if (nodeId) {
      const v = await nodeCanAttach(nodeId, req.params.id, uid);
      if (!v.ok) throw new HttpError(v.code === 4410 ? 404 : v.code === 4462 ? 503 : 403, v.reason);
    } else if (!(await canAttach(req.params.id, uid))) {
      throw new HttpError(404, SESSION_NOT_FOUND);
    }
    const st = await getSessionState(req.params.id);
    const key = (nodeId ? nodeSessionHarness(nodeId, req.params.id) : "")
      || st?.harness
      || (await getOpt(req.params.id, "@box_harness").catch(() => ""))
      || "";
    const h = HARNESSES.find((x) => x.key === key);
    if (!h) throw new HttpError(409, "이 세션에서 쓰는 AI를 확인할 수 없어 여기서는 바꿀 수 없습니다. 터미널에서 바꿔 주세요.");
    //  #5962 — 그 세션이 도는 컴퓨터의 모델 목록. 카탈로그에 없는 새 모델도 그 컴퓨터의 도구가 안다면 받는다.
    const wantModel = want.find((w) => w.axis === "model")?.v ?? "";
    const menu = await sessionModelMenu(h, nodeId, st?.owner, wantModel, wantModel && req.params.id);
    const cmds: string[] = [];
    for (const w of want) {
      const make = h.runtimeCmd?.[w.axis];
      if (!make) throw new HttpError(409, `${h.label} 세션에서는 여기서 ${w.ko} 설정을 바꿀 수 없습니다. 터미널에서 바꿔 주세요.`);
      const choices = (h.flags.find((f) => f.name === w.flag)?.choices ?? []).filter(Boolean);
      const known = w.axis === "model" ? knowsModel(h, w.v, menu?.models)
        : effortAllowed(choices, menu, (wantModel && want[0]!.v) || String(st?.flags?.["--model"] ?? ""), w.v);
      if (!known) throw new HttpError(400, `${h.label} 가 아는 ${w.ko}가 아닙니다: ${w.v}`);
      //  #6830 — 떠 있는 AI 는 버전 없는 이름을 모른다. 그 컴퓨터의 목록에서 고른 이름으로 바꿔 친다.
      if (w.axis === "model") w.v = exactModel(h.key, w.v, menu);
      if (!w.v) throw new HttpError(409, `${h.label}에서 지금 쓸 수 있는 모델을 확인하지 못했습니다. 터미널에서 바꿔 주세요.`);
      cmds.push(make(w.v));
    }
    //  #5332 — 두 축을 한 줄로 바꾸는 명령이 있으면(codex `/model <모델> --reasoning=<강도>`) 그 한 줄만 친다. 명령이 하나면
    //   «연속 주입은 증발한다»(#1758)·확인창 사이에 끼는 일(#4772)이 애초에 없다. 그 모델이 그 강도를 받는지는 카탈로그로 본다.
    const both = h.runtimeCmd?.both;
    const wm = want.find((w) => w.axis === "model")?.v, we = want.find((w) => w.axis === "effort")?.v;
    if (both && wm && we) {
      const ok = modelEfforts(h.effortsByModel, menu, wm);
      if (ok && !ok.includes(we)) throw new HttpError(400, `${wm} 모델은 ${we} 추론강도를 지원하지 않습니다`);
      cmds.splice(0, cmds.length, both(wm, we));
    }
    res.setHeader("Cache-Control", "no-store");

    //  #5332 — codex 는 **판에 따라** 그 자리에서 칠지(≥0.166 — `/model … --reasoning=…` 를 안다), 같은 대화를 새 플래그로 이어 열지
    //   정한다. 0.157.1(테넌트 이미지·중앙 박스의 판)은 `/model` 뒤 인자를 몰라 그 줄을 **AI 에게 말로 보낸다**(실측) —
    //   판정·근거는 codex-runtime-switch.ts 머리말. 이어 열기는 여기서 **새 플래그를 장부에 적고** 화면에 «이어 열어라» 를 돌려준다:
    //   화면이 보관(DELETE ?reclaim=1) → 복원(POST /restore {fresh}) 을 부르고, 복원이 장부의 플래그로 `codex resume <대화>` 를 띄운다.
    //   보관·복원은 노드·중앙·세션 호스트를 이미 다 아는 길이라(대화 승계·미전달 지시·소속까지) 여기서 따로 만들지 않는다.
    const codexFlags = h.key === "codex" ? (() => {
      const f: Record<string, string> = { ...(st?.flags ?? {}) };
      if (wm) f["--model"] = wm;
      if (we) f["--effort"] = we;
      //  모델만 바꿨는데 지금 강도를 새 모델이 안 받으면 강도를 접는다(그 모델의 기본으로 뜬다 — Sol Ultra → Luna).
      const okE = f["--model"] ? modelEfforts(h.effortsByModel, menu, f["--model"]) : undefined;
      if (f["--effort"] && okE && !okE.includes(f["--effort"])) delete f["--effort"];
      return f;
    })() : null;
    if (codexFlags) {
      const { codexSessionCliVersion, codexSwitchPlan } = await import("./codex-runtime-switch.js");
      const ver = await codexSessionCliVersion(req.params.id, nodeId);
      const plan = codexSwitchPlan(ver);
      logger.info({ id: req.params.id, node: nodeId || null, codexVersion: ver, plan }, "codex 모델·추론강도 바꾸기 갈래");
      if (plan === "relaunch") {
        //  다시 열기는 지금 판을 끝낸다 — 도는 턴·치던 글·떠 있는 대화상자를 잃지 않게 먼저 본다. 화면을 못 읽으면(판이 이미 없다 등) 그대로
        //   간다 — 잃을 것이 화면에 없으니 복원이 정답이다.
        const { codexIo, codexComposerState, CODEX_DRAFT_REFUSAL, CODEX_NOT_READY_REFUSAL } = await import("./harness-io/codex.js");
        const { nodeRpc } = await import("../node/registry.js");
        let pane: string | null = null;
        if (nodeId) {
          const r = await nodeRpc<{ ok?: boolean; pane?: string }>(nodeId, "outboxStep", { step: "peek", id: req.params.id }).catch(() => null);
          pane = r && r.ok ? String(r.pane ?? "") : null;
        } else {
          const { outboxExecFor } = await import("../sessions/outbox-exec.js");
          const seen = await (await outboxExecFor(req.params.id)).peek().catch(() => null);
          pane = seen && seen.ok ? seen.pane : null;
        }
        if (pane !== null && pane.trim()) {
          const tail = pane.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim() !== "").slice(-14);
          const scr = codexIo.screen?.(tail) ?? null;
          if (scr === "busy") throw new HttpError(409, "Codex가 작업 중입니다. 이 버전의 Codex는 세션을 다시 열어야 설정이 바뀝니다. 답변이 끝난 뒤 다시 선택해 주세요.");
          if (scr === "dialog") throw new HttpError(409, CODEX_NOT_READY_REFUSAL);
          if (codexComposerState(pane) === "draft") throw new HttpError(409, CODEX_DRAFT_REFUSAL);
        }
        await updateSessionStateMeta(req.params.id, { flags: codexFlags });
        res.json({ ok: true, harness: h.key, relaunch: true, version: ver, flags: codexFlags });
        return;
      }
    }

    //  배달은 runtime-switch-send.ts 한 벌(#6080 — 리브 2턴 스윕이 같은 통로로 리브 세션을 올린다). 두 갈래:
    //   노드 세션은 릴레이 + #4772 확인창 · 이 박스의 세션은 아웃박스 control(세션당 직렬) 후 잠깐 결말을 본다.
    const { sendRuntimeCommands, nodeSwitchExec } = await import("./runtime-switch-send.js");
    const rememberedFlags = codexFlags ?? { ...st?.flags, ...(wm ? { "--model": wm } : {}), ...(we ? { "--effort": we } : {}) };
    const sent = await sendWithModelMemory(uid, st, nodeId, { model: wm, effort: we }, rememberedFlags, () => sendRuntimeCommands(req.params.id, {
      harness: h, cmds, owner: uid, nodeId, waitMs: 8_000,
      //  #5332 — codex 는 입력칸이 비었다고 확인될 때만 친다(아웃박스와 같은 판정 — codex.ts codexComposerState). 그 컴퓨터의 화면을
      //   못 읽으면(옛 번들) 종전대로 친다 — 읽을 수 있는데 비어 있지 않으면 치지 않는다(치면 사람의 글과 한 메시지로 나간다).
      beforeNodeInject: h.key === "codex" ? async () => {
        const { codexComposerState, CODEX_DRAFT_REFUSAL, CODEX_NOT_READY_REFUSAL } = await import("./harness-io/codex.js");
        const seen = await (await nodeSwitchExec(nodeId, req.params.id)).peek();
        const comp = seen.ok ? codexComposerState(String(seen.pane ?? "")) : "empty";
        if (comp !== "empty") throw new HttpError(409, comp === "draft" ? CODEX_DRAFT_REFUSAL : CODEX_NOT_READY_REFUSAL);
      } : undefined,
    }));

    if (sent.via === "node") {
      //  #5332 — 바꾼 값을 장부에도 적는다: 이 세션을 다시 열면(복원·이어 열기) 띄울 때 플래그가 아니라 지금 고른 값으로 뜬다.
      //   안 적으면 복원이 옛 `--model` 로 띄워 바꾼 것이 조용히 되돌아가고, 화면은 옛 기록의 바꾼 값을 계속 보인다.
      if (codexFlags) await updateSessionStateMeta(req.params.id, { flags: codexFlags }).catch(() => undefined);
      res.json({ ok: true, harness: h.key, sent: cmds });
      return;
    }
    //  #5332 — 아웃박스가 «넣지 않은 까닭» 을 사람 말로 적어 둔 경우(codex 입력칸에 치던 글 등)는 그 문장 그대로 보인다.
    if (sent.failed) throw new HttpError(409, /[가-힣]/.test(sent.failed) ? sent.failed : `AI 설정을 바꾸지 못했습니다. 잠시 뒤 다시 시도해 주세요. (${sent.failed})`);
    //  #5332 — 들어갔으면 장부에도 적는다(위 노드 갈래와 같은 까닭). 아직 대기 중이면 적지 않는다 — 안 들어갈 수도 있다.
    if (codexFlags && sent.settled) await updateSessionStateMeta(req.params.id, { flags: codexFlags }).catch(() => undefined);
    res.json({ ok: true, harness: h.key, sent: cmds, pending: !sent.settled });
  }));
  // 여러 세션 통합 '내 질문' 검색(#745) — 내가 접근 가능한 세션(개인 소유/초대 + 내 프로젝트 세션)의 질문을 grep, 어느 세션인지와 함께.
  app.get("/api/ui/terminal/prompts/search", auth, wrap(async (req, res) => {
    const q = String((req.query.q ?? "") as string);
    const all = await listSessions(userOf(req));
    //  #1876 S2 — 여기 별도 필터를 두지 않는다. 종전엔 목록이 프로젝트 세션을 **전원에게** 주는 바람에
    //   `!isProjectSessionDir || s.owned` 로 급히 좁혀 놨는데, 그 표현은 두 가지를 동시에 틀렸다:
    //   남의 프로젝트 세션 질문이 새는 걸 막지 못하는 경우가 있었고(#1876 설계 §4-2), 반대로
    //   **내가 초대받은** 프로젝트 세션은 검색에서 빠졌다. 이제 listSessions 자체가 소유·초대로 걸러지므로
    //   그 결과를 그대로 쓰는 것이 정확하다 — 술어를 두 벌로 두지 않는다.
    const sessions = all
      .map((s) => ({ id: s.id, label: s.label, dir: s.dir, projectId: s.projectId }));
    // 임베딩 provider 켜져 있으면 의미(하이브리드) 검색, 아니면 렉시컬(토큰 AND+랭킹). 하이브리드 실패 시 렉시컬 폴백.
    const provider = await activeEmbeddingProvider().catch(() => null);
    let out;
    if (provider) { try { out = await searchPromptsHybrid(sessions, q, provider); } catch { out = await searchPrompts(sessions, q); } }
    else out = await searchPrompts(sessions, q);
    res.setHeader("Cache-Control", "no-store");
    res.json(out);
  }));
  app.post("/api/ui/terminal/sessions", auth, wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(await createMemberSession(req));
  }));
  // #6408 — owner-confirmed repair of legacy command shells, after inspecting creation evidence.
  // Metadata only: never stop the process, remove files, or guess from its name.
  app.post("/api/ui/terminal/sessions/:id/mark-auxiliary", auth, wrap(async (req, res) => {
    const caller = userOf(req);
    if (caller.appId || caller.appServer || caller.oauthClientId || caller.tokenSource === "surface" ||
        modeFromHeaders(req.headers) !== "normal" || !permits(caller, "context", { perm: "session", level: "write" })) {
      throw new HttpError(403, "세션을 수정할 권한이 필요합니다.");
    }
    const owner = idOf(caller);
    const st = await getSessionState(req.params.id);
    if (!st || st.owner !== owner) throw new HttpError(404, SESSION_NOT_FOUND);
    if (st.harness !== "shell") throw new HttpError(409, "이 보정은 명령 실행용 세션에만 적용할 수 있습니다.");
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (b.confirmed !== true || typeof b.evidence !== "string" || !b.evidence.trim() || b.evidence.length > 500) {
      throw new HttpError(400, "AI가 생성했다는 기록을 확인한 뒤 보정해야 합니다.");
    }
    const parentId = typeof b.parentSession === "string" ? b.parentSession : "";
    const parent = parentId ? await getSessionState(parentId) : undefined;
    if (parentId && !ownedCreationParent(owner, parent)) throw new HttpError(404, SESSION_NOT_FOUND);
    const origin = { actor: "agent" as const, purpose: "auxiliary" as const, parentSession: ownedCreationParent(owner, parent) };
    const applied = await markSessionAuxiliary(st.id, owner, origin);
    res.json({ applied, previous: { kind: st.kind ?? null, creationOrigin: st.creation_origin ?? null } });
  }));
  // 실행 중 세션의 하네스·모델·추론강도를 한 번에 바꾸는 **겉보기 전환**.
  // CLI마다 런타임 설정 수단이 다르고(Codex는 /model 피커, Antigravity는 launch flag),
  // 같은 프로세스 안에서 정직하게 통일할 수 없다. 대신 같은 작업 폴더·프로젝트·권한으로 새 세션을 띄우고,
  // 화면이 보내 준 최근 공통 ChatLine 요약을 첫 지시로 주입한다. 사용자는 새 세션으로 곧바로 이동하고 계속 입력한다.
  // 원 세션은 건드리지 않는다 — 새 세션 생성이나 첫 지시가 실패해도 진행 중 작업을 잃지 않는 안전망이다.
  // (#3626) withChatFields 는 관문(session-launch.ts)이 소유한다 — 생성 응답과 목록이 같은 함수를 쓴다.

  app.post("/api/ui/terminal/sessions/:id/handoff", auth, wrap(async (req, res) => {
    const id = String(req.params.id || "");
    const me = idOf(userOf(req));
    const st = await getSessionState(id);
    if (!st) throw new HttpError(409, "이 세션의 실행 설정을 찾지 못해 전환할 수 없습니다. 새 세션으로 열어 주세요.");
    if (st.owner !== me) throw new HttpError(403, "본인이 만든 세션만 다른 AI로 전환할 수 있습니다.");
    await requireAgentReady(id);
    const b = (req.body ?? {}) as Record<string, unknown>;
    const harness = String(b.harness ?? st.harness ?? "").trim();
    if (!HARNESSES.some((h) => h.key === harness && h.key !== "shell")) throw new HttpError(400, "전환할 AI가 올바르지 않습니다.");
    const flags = (b.flags && typeof b.flags === "object" && !Array.isArray(b.flags)) ? b.flags as Record<string, unknown> : {};
    const input = sessionHandoffInput(st, harness, flags, b.context);
    input.theme = themeOf(req, b);
    res.setHeader("Cache-Control", "no-store");
    //  #2592 — 셀프 좌표는 중앙 경로로. #2600 T2 d6 — **세션 호스트 좌표도** 저쪽 기계가 아니다(remoteNodeOfSession):
    //   종전 `nodeOfSession(id)` 는 매니지드 세션의 호스트를 새 세션을 만들 노드로 골라, 멤버에게는 «본인이 등록한 노드가
    //   아니고 공유 노드도 아닙니다» 403 이 났다(2026-09-11 실측) — «다른 AI 로 전환» 이 매니지드에서 통째로 막혀 있었다.
    const source = relayNodeId(st.node_id, isSelfNode) || (await remoteNodeOfSession(id, sessionGone)) || "";
    //  #6024 — 전환 창의 «어느 컴퓨터에서 열까요»(b.node — '' = 중앙 · 노드 id · 안 보냄 = 종전대로 원래 자리). 판정은 session-handoff.handoffPlace.
    const { target: nodeId, moved } = handoffPlace({ source, requested: b.node });
    if (!nodeId && !moved && !(await canAttach(id, me))) {
      throw new HttpError(409, "원래 세션이 이미 닫혀 전환할 수 없습니다. [이어서 열기]를 눌러 주세요.");
    }
    const session = await launchSession(userOf(req), input, { nodeId, invites: st.invites ?? [], previousId: id });
    //  복제와 같다. 원래 대화를 맡던 담당이 새 AI에서도 맡는다. 안 넘기면 그사이 바뀐 기본 담당이 옮겨 온 내용을 받는다. 비치명.
    await import("../v6/record/session-agent.js").then((m) => m.carrySessionAgents(id, session.id))
      .catch((e) => logger.warn({ err: e, from: id, to: session.id }, "다른 AI로 열기: 담당 승계 실패(비치명)"));
    const reply = nodeId ? { ...session, node: { id: nodeId, online: true, platform: nodePlatform(nodeId) } } : session;
    res.json({ ok: true, from: id, session: reply });
  }));
  // 같은 세션 안에서 AI 바꾸기(#6520) — 순서와 까닭은 session-switch-ai 머리말. 여기는 «기록이 어디 있고 어디에 두나» 만 정한다.
  //  이 라우트는 세션을 **멈춘 채로** 끝낸다. 화면이 이어서 /restore {fresh:true} 를 불러 새 AI 로 띄운다(모델 바꾸기 #5332 와 같은 길).
  //   화면이 그 사이에 닫혀도 세션은 [이어서 열기] 로 새 AI 에서 이어진다.
  app.post("/api/ui/terminal/sessions/:id/switch-ai", auth, wrap(restoreSerial.wrap(sessionEditKey, async (req: express.Request, res: express.Response) => {
    res.setHeader("Cache-Control", "no-store");
    const id = String(req.params.id || "");
    const user = userOf(req), me = idOf(user);
    const st = await getSessionState(id);
    if (!st) throw new HttpError(409, "이 세션의 실행 설정을 찾지 못해 AI를 바꿀 수 없습니다. 새 세션으로 열어 주세요.");
    const from = String(st.harness || "claude"), to = String((req.body as Record<string, unknown> | undefined)?.harness ?? "").trim();
    const labelOf = (h: string): string => HARNESSES.find((x) => x.key === h)?.label || h;
    //  ★ 못 바꾸는 까닭은 전부 **멈추기 전에** 잰다(switchRefusal). 남의 세션이면 그 컴퓨터를 묻지도 않는다.
    const facts: SwitchFacts = { from, to, labelOf, mine: st.owner === me, superseded: !!st.superseded_by, moving: false, noRoot: false, hasConv: true };
    const refuse = (): void => { const no = switchRefusal(facts); if (no) { logger.info({ id, from, to, why: no.message }, "AI 전환 거절"); throw new HttpError(no.status, no.message, facts.moving ? { body: { moving: true } } : undefined); } };
    refuse();
    facts.moving = await (await import("../agent-runtime/execution-watch.js")).restoreGate(id) === "moving";
    refuse();
    const nodeId = relayNodeId(st.node_id, isSelfNode) || (await remoteNodeOfSession(id, sessionGone)) || "";
    if (nodeId) {
      await ensureGuestAwake(await getNode(nodeId));
      //  기록은 AI 를 멈춘 **뒤에도** 한 번 더 읽는다 — 살아 있는 세션만 읽는 옛 길(chatTranscript)로는 멈춘 다음 막힌다.
      facts.node = { online: nodeOnline(nodeId), harnesses: nodeHarnessList(nodeId) ?? null, canRead: !!st.dir && nodeSupports(nodeId, "chatTranscriptStored"), canPlace: nodeSupports(nodeId, "forkStage") };
      facts.noRoot = !!st.discovered && !st.root_key;   // 복원 라우트의 노드 갈래가 되살리기를 거절하는 그 조건(#2022)
    }
    //  지금 도는 대화 — 복원 · 복제와 같은 세 출처.
    const durable = nodeId && !st.claude_session_id ? ((await nodeSessionMapFor([id]).catch(() => null))?.get(id) ?? null) : null;
    const convId = st.claude_session_id || durable?.conv_uuid || convIdFromTranscriptPath(from, st.transcript_path) || "";
    facts.hasConv = !!convId;
    refuse();
    const { checkSessionHarnessSwitch } = await import("../agent-runtime/session-assets.js");
    await checkSessionHarnessSwitch(id, me, from, to, !nodeId || nodeSupports(nodeId, "sessionAssetsV2"));
    const { pending, hideOriginals } = await agentHistory(st, me);
    const io = switchTranscriptIo(st, user, nodeId, from, to, labelOf, convId);

    const t0 = Date.now();
    const earlierFiles = hideOriginals ? [] : await switchedFromFiles(convId, me).catch(() => []);
    const done = await prepareSwitch(io, { from, to, cwd: st.dir || "", labelOf, earlierFiles, agentChange: !!pending });
    //  모델 · 추론 강도는 그 AI 로 마지막에 쓴 값이다(새 세션과 같다, #6336). 못 읽거나 이 컴퓨터가 받지 않는 모델이면 그 AI 의 기본값으로 뜬다.
    const last = (await getLastUsedModels(me).catch(() => ({} as Awaited<ReturnType<typeof getLastUsedModels>>)))[to as "claude" | "codex"];
    const target = HARNESSES.find((h) => h.key === to), lastModel = last?.["--model"] ?? "";
    const flags = switchFlags(st.flags, usableModel(last, target, target ? await sessionModelMenu(target, nodeId, st.owner, lastModel).catch(() => null) : null));
    await saveConverted(st, nodeId, from, to, labelOf, convId, done, flags, pending);
    const { report, says, openCalls, items } = done.converted;
    logger.info({ id, from, to, node: nodeId || null, convId, newConvId: done.convId, ms: Date.now() - t0, items, says, openCalls, report }, "AI 전환: 대화를 옮기고 장부를 바꿨다");
    res.json({ ok: true, id, from, to, says, trimmed: report.toolsClipped + report.toolsDropped + report.saysCut });
  })));
  // 세션 복제(#4135, 원준 2026-09-27) — **이 세션의 대화를 아는 새 세션**을 하나 더 만든다. 원래 세션은 건드리지 않는다.
  //  하네스의 복제 수단으로 연다(claude `--fork-session` · codex `fork` — catalog Harness.forkArgv): 새 대화 id 가 생기고
  //  원래 대화 파일에는 한 줄도 안 쓰인다. 그래서 원래 세션이 일하는 중에도 눌러도 된다.
  //  판정(누가·무엇을·어디서 복제할 수 있나)은 순수 함수 session-fork.forkRefusal 이 하고, 여기는 재료만 모은다.
  //  띄우는 길은 새 세션과 **같은 관문**(launchSession)이다 — 소속 기록·프로젝트 확정·태스크·미러·토큰이 한 벌로 따라온다.
  app.post("/api/ui/terminal/sessions/:id/fork", auth, wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const id = String(req.params.id || "");
    const me = idOf(userOf(req));
    const st = await getSessionState(id);
    const refuse = (no: { status: number; message: string }, nodeId: string | null): never => {
      //  4xx 는 wrap() 이 로그를 안 남긴다 — 「복제가 안 된다」 신고를 되짚을 흔적을 여기서 남긴다.
      logger.info({ id, requester: me, node: nodeId, status: no.status, why: no.message }, "세션 복제 거절");
      throw new HttpError(no.status, no.message);
    };
    //  ★ 내 세션인지부터 본다(handoff 와 같은 순서) — 남의 세션을 두고 노드 좌표·대화 매핑을 조회하지 않는다(리뷰 지적).
    //   재료가 없어도 되는 판정(행 없음 · 남의 세션 · 앱 세션 · 복제 수단 없는 AI)은 같은 표가 이 자리에서 먼저 낸다.
    //  #3870 — 초대받은 사람도 복제한다(session-fork ForkFacts.invited 머리말). 복제본은 **주인 이름으로** 띄운다(아래 actor).
    //   «초대받았나» 는 명단이 아니라 **입장 판정 canAttach** 로 잰다 — 초대 명단 + 그 세션 프로젝트의 공개범위(#1291). 명단만 보면
    //   초대 뒤에 그 프로젝트를 못 보게 된 사람도 그 프로젝트에 묶인 복제본을 만들고 그 폴더·이름을 응답으로 받는다(격리 리뷰 지적).
    //   ⚠ canAttach 의 프로젝트 판정은 이 게이트웨이 tmux 의 `@box_project` 를 읽어 노드 세션엔 번호가 없다 — 행의 project_id 로 한 번 더 잰다.
    const invited = !!st && st.owner !== me && (st.invites ?? []).includes(me) && await canAttach(id, me).catch(() => false)
      && !(st.project_id && await hiddenProjects(me).then((h) => h.ids.has(Number(st.project_id))).catch(() => true));
    if (!st || (st.owner !== me && !invited)) {
      refuse(forkRefusal({ st, me, invited, convId: null, check: "unknown", nodeId: "", nodeOnline: false, nodeCanFork: false })!, null);
    }
    await requireAgentReady(id);
    const owner = st!.owner;
    //  세션이 있는 자리 — handoff 와 같은 판정(셀프 좌표·세션 호스트 좌표는 저쪽 기계가 아니다, #2592 · #2600 T2 d6).
    const nodeId = st ? (relayNodeId(st.node_id, isSelfNode) || (await remoteNodeOfSession(id, sessionGone)) || "") : "";
    //  원래 세션이 **지금 도는** 하네스 대화 id — 복원과 같은 세 출처(행 · 노드 내구 맵 · 저장된 대화 파일 경로, #2122).
    const durable = st && nodeId && !st.claude_session_id ? ((await nodeSessionMapFor([id]).catch(() => null))?.get(id) ?? null) : null;
    const convId = st ? (st.claude_session_id || durable?.conv_uuid || convIdFromTranscriptPath(st.harness, st.transcript_path) || null) : null;
    let check: ResumeCheck = st && convId ? await resumeTranscriptCheck(id, st, convId, nodeId || null) : "unknown";
    //  원래 세션이 그 노드에 지금 살아 있나 — 스냅샷이 근거다.
    const sourceLive = !!nodeId && nodeOfSession(id) === nodeId;
    //  사람 PC 노드 — 게이트웨이는 그 파일을 못 본다. 살아 있는 세션이면 노드에 직접 묻는다(shouldAskNodeForTranscript 머리말).
    if (st && shouldAskNodeForTranscript({
      check, harness: st.harness, nodeId, convId, dirExact: !!st.dir && claudeProjectsDirExact(st.dir),
      sourceLive, nodeCanStat: !!nodeId && nodeSupports(nodeId, "chatTranscript"),
    })) {
      check = forkCheckFromNodeStat(await nodeRpc(nodeId, "chatTranscript", { id, threadId: convId, offset: 0, len: 0 }).catch(() => null));
    }
    const b = (req.body ?? {}) as Record<string, unknown>;
    //  #5925 후속 — 어디서 띄우나: 복제 창의 «띄울 컴퓨터»(b.node — '' = 중앙 · 노드 id · 안 보냄 = 옛 화면의 종전 규칙).
    //   원래 자리의 내 세션만 복사 없이 그 자리에서 연다. 그 밖은 기록을 고른 컴퓨터의 내 자리로 복사한다(session-fork «어디서 띄우나»).
    const place = forkPlace({ owner, me, source: nodeId, requested: b.node });
    const no = forkRefusal({
      st, me, invited, convId, check, nodeId, sourceLive, copy: place.copy,
      nodeOnline: nodeId ? nodeOnline(nodeId) : false,
      nodeCanFork: nodeId ? nodeSupports(nodeId, "forkSession") : false,
      nodeCanRead: nodeId ? nodeSupports(nodeId, "chatTranscript") : false,
    });
    if (no) refuse(no, nodeId || null);
    const harness = String(st!.harness || "claude");
    //  고른 컴퓨터 — 접근(내 것 · 공유)·연결은 새 세션과 같은 관문으로 **기록을 옮기기 전에** 본다. 기록을 보낼 거면 받을 줄 아는지 · 그 AI 가 있는지도.
    if (place.target) {
      await requireCreatableNode(me, place.target, harness);
      if (place.copy) {
        const tno = forkTargetRefusal({
          harness, canStage: nodeSupports(place.target, "forkStage"), canFork: nodeSupports(place.target, "forkSession"),
          harnesses: nodeHarnessList(place.target),
        });
        if (tno) refuse(tno, place.target);
      }
    }
    const input = sessionForkInput(st!, String(convId), me);
    const previousId = owner === me ? id : undefined;
    input.theme = themeOf(req, b);
    //  #5925 — 복제본의 초대는 **기본 0명**(누른 사람만 본다). 복제 창의 «원래 함께하던 사람도 초대» 를 고르면(share)
    //   원래 세션의 주인·초대받은 사람 전부에서 나를 뺀 명단. 누른 사람이 주인이어도 같은 규칙이다(session-fork.forkInvites).
    const shareWith = forkInvites({ owner, me, invites: st!.invites, share: b.share === true });
    input.invites = shareWith;
    // #6520 원본 태스크 번호를 넘기지 않아야 launchSession이 복제본에 새 태스크를 만든다.
    const user = userOf(req);
    let session: Awaited<ReturnType<typeof launchSession>>;
    let copied: { file: string; bytes: number; undo: () => Promise<void> } | null = null;
    //  고른 PC 의 hostProfile — 기록을 둘 자리(forkStage)와 띄우기(launchSession)가 **한 값**을 쓴다(격리 리뷰 2차: 따로 셈하면 어긋날 수 있다).
    const targetHostProfile = place.target ? await getNode(place.target).then((n) => !!n && nodeHostProfile(n, me)).catch(() => false) : false;
    if (!place.copy) {
      //  내 세션을 원래 자리에서 — 대화 기록이 이미 내 자리에 있다. 그 자리(노드면 그 PC)에서 하네스의 복제 수단으로 연다.
      //   노드 세션의 초대는 구성원 디렉터리로 다시 걸러 넘긴다(노드는 DB 가 없다 — 새 세션과 같은 규율).
      const invites = nodeId ? await validateInvites(shareWith, owner) : [];
      session = await launchSession(user, input, { previousId, nodeId, invites, ...(nodeId ? { nodeOp: "forkSession" as const } : {}) });
    } else {
      //  #5925 — 대화 기록을 **고른 컴퓨터의 내 자리**로 복사한 뒤 그 컴퓨터에서 내 이름으로 띄운다(session-fork 머리말).
      const target = place.target;
      const cvId = String(convId);
      //  창을 닫거나 연결이 끊기면 남은 덩어리를 더 주고받지 않는다 — 노드 갈래는 덩어리마다 그 PC 를 왕복한다(격리 리뷰).
      let gone = false;
      res.on("close", () => { if (!res.writableFinished) gone = true; });
      //  중앙에 둔다 — 게이트웨이가 내 자리를 셈해 쓴다(createSession 이 나에게 정할 것과 같은 셈이어야 하네스가 찾는다).
      const putOnCentral = async (src: ForkSource, sourceFile: string | null, firstLine: string | null): Promise<typeof copied> => {
        const osUser = await ensureMemberOsUser(user);
        const cwd = await resolveRootPath(user, input.rootKey || "personal", input.subpath || "", osUser).then((r) => r.abs).catch(() => "");
        if (!cwd) refuse({ status: 409, message: "이 세션의 작업 폴더를 이 컴퓨터에서 정하지 못해 복제할 수 없습니다." }, null);
        const file = forkCopyDest({ harness, convId: cvId, cwd, ...forkHomes(user, osUser), sourceName: sourceFile ? path.basename(sourceFile) : null, firstLine });
        if (!file) refuse({ status: 409, message: "복제한 대화 기록을 둘 자리를 정하지 못해 복제할 수 없습니다 — 작업 폴더 경로가 너무 깁니다." }, null);
        //  같은 홈을 함께 쓰는 배포(비격리 codex)는 원본이 곧 그 자리다 — 옮길 것이 없다.
        if (!osUser && sourceFile && path.resolve(sourceFile) === path.resolve(file!)) return null;
        //  그 자리에 같은 대화가 이미 더 길게 있으면 건드리지 않는다 — 남이 지금 쓰는 파일일 수 있다(placeForkCopy 머리말).
        let placed: { created: boolean };
        try { placed = await placeForkCopy(src, { osUser, file: file! }); }
        catch (e) {
          logger.warn({ err: e, id, requester: me, owner, node: nodeId || null }, "세션 복제: 대화 기록 복사 실패");
          throw new HttpError(503, `대화 기록을 복사하지 못해 세션을 복제하지 못했습니다. 잠시 뒤 다시 시도해 주세요. (${(e as Error)?.message ?? e})`);
        }
        //  못 띄웠을 때 치우는 것은 **이번에 새로 만든 것**뿐이다.
        return { file: file!, bytes: src.size, undo: () => (placed.created ? removeForkCopy({ osUser, file: file! }) : Promise.resolve()) };
      };
      //  고른 PC 에 둔다 — 덩어리로 보내고 그 PC 가 제 자리를 셈해 둔다(forkStage · session-fork-copy runForkStage). 경로는 보내지 않는다.
      const putOnNode = async (src: ForkSource, sourceFile: string | null, firstLine: string | null): Promise<typeof copied> => {
        //  launchSession 에 넘기는 hostProfile 과 **같은 값**(targetHostProfile — 내 PC 면 그 PC 의 홈 .claude, 아니면 내 프로필).
        const meta = {
          user: { userId: me }, harness, convId: cvId,
          rootKey: input.rootKey || "personal", subpath: input.subpath || "", hostProfile: targetHostProfile,
          sourceName: sourceFile ? path.basename(sourceFile) : null, firstLine,
        };
        try {
          const placed = await stageOnNode((a) => nodeRpc(target, "forkStage", a), meta, src, { gone: () => gone });
          //  못 띄웠을 때의 abort 는 그 PC 가 **이번에 새로 만든 것만** 치운다(전부터 있던 같은 대화는 남의 것일 수 있다).
          return {
            file: placed.file, bytes: src.size,
            undo: () => placed.abort().catch((e) => {
              //  못 치웠다 — 그 PC 에 쓰이지 않는 대화 사본이 남는다. 되짚을 수 있게 남긴다(격리 리뷰 2차 C).
              logger.warn({ err: e, id, requester: me, target, file: placed.file }, "세션 복제: 못 띄운 복제의 사본을 그 컴퓨터에서 치우지 못함");
            }),
          };
        } catch (e) {
          logger.warn({ err: e, id, requester: me, owner, node: nodeId || null, target }, "세션 복제: 고른 컴퓨터로 대화 기록 보내기 실패");
          throw new HttpError(503, `대화 기록을 선택한 컴퓨터로 보내지 못해 세션을 복제하지 못했습니다. 잠시 뒤 다시 시도해 주세요. (${(e as Error)?.message ?? e})`);
        }
      };
      const copyFrom = async (raw: ForkSource, sourceFile: string | null): Promise<void> => {
        //  살아 있는 세션이면 하네스가 지금 쓰는 반쪽 줄이 끝에 있을 수 있다 — 마지막 온전한 줄까지만 옮긴다(wholeLines 머리말).
        //  ⚠ 크기로 거절하지 않는다(session-fork 의 ⚠ — 긴 대화일수록 복제가 안 되는 꼴이었다).
        const whole = await wholeLines(raw);
        const src: ForkSource = { size: whole.size, read: (a, z) => { if (gone) throw new Error("요청이 끊겼습니다"); return whole.read(a, z); } };
        if (!src.size) refuse({ status: 409, message: "이 세션에는 아직 복제할 대화가 없습니다 — 한 번이라도 말을 주고받은 뒤에 복제할 수 있어요." }, nodeId || null);
        //  codex 는 파일 이름이 대화를 찾는 열쇠다 — 원래 이름을 모르면 첫 줄의 시각으로 짓는다(forkCopyDest 머리말).
        const firstLine = harness === "codex" ? (await src.read(0, Math.min(src.size, 64 * 1024))).toString("utf8").split("\n")[0] : null;
        copied = await (target ? putOnNode : putOnCentral)(src, sourceFile, firstLine);
      };
      if (nodeId) {
        //  그 세션이 있는 PC — 노드가 제 tmux 에 살아 있는 그 세션의 기록을 청크로 보내 준다(forkRefusal 이 살아 있음·op 선언을 이미 봤다).
        const o = { nodeId, sessionId: id, threadId: cvId, rpc: (n: string, op: "chatTranscript" | "chatTranscriptStored", a: Record<string, unknown>) => nodeRpc(n, op, a) };
        const size = await nodeTranscriptSize(o).catch(() => null);
        if (size === null) refuse({ status: 409, message: "그 컴퓨터에서 원래 세션의 대화 기록을 받지 못했습니다 — 잠시 뒤 다시 시도해 주세요." }, nodeId);
        await copyFrom({ size: size!, read: (a, z) => readNodeTranscriptRange(o, a, z) }, null);
      } else {
        //  중앙 — 대화창과 같은 관문으로 주인 자리의 파일을 찾는다(로컬 fs 또는 멤버 실행환경 중계).
        const io = harnessIo(harness);
        const ownerOs = await sessionOsUser(id).catch(() => null);
        const tfs = transcriptFsFor(ownerOs);
        const found = io ? await locateTranscript(io, { cwd: st!.dir || "", convId: cvId, owner, reportedPath: st!.transcript_path || null }, tfs.stat).catch(() => null) : null;
        if (!found) refuse({ status: 409, message: "원래 세션의 대화 기록을 찾지 못해 복제할 수 없습니다." }, null);
        if (ownerOs && memberExecConfigured()) {
          //  중계: 읽기가 **주인 uid** 로 돈다 — 주인이 못 읽는 파일은 여기서도 못 읽는다.
          await tfs.read(found!.file, found!.size, (r) => copyFrom({ size: found!.size, read: (a, z) => r.read(a, z) }, found!.file));
        } else {
          //  로컬: 게이트웨이 권한으로 읽는다 — 링크로 주인 뿌리 밖을 가리키는 파일은 열지 않는다(openLocalForkSource 머리말).
          const opened = await openLocalForkSource(found!.file, io!.roots(ownerHomes(owner), owner)).catch((e) => {
            logger.warn({ err: e, id, requester: me, owner, file: found!.file }, "세션 복제: 주인 자리의 대화 기록을 열지 않음");
            return null;
          });
          if (!opened) refuse({ status: 409, message: "원래 세션의 대화 기록을 읽을 수 없어 복제할 수 없습니다." }, null);
          try { await copyFrom(opened!.src, found!.file); } finally { await opened!.close(); }
        }
      }
      try {
        session = target
          ? await launchSession(user, input, { previousId, nodeId: target, invites: await validateInvites(shareWith, me), nodeOp: "forkSession", hostProfile: targetHostProfile })
          : await launchSession(user, input, { previousId, nodeId: "", invites: [] });
      } catch (e) {
        //  띄우지 못했으면 옮겨 둔 대화 사본을 남기지 않는다 — 쓰일 데가 없고 크기가 클 수 있다(격리 리뷰).
        const left = copied as { undo: () => Promise<void> } | null;
        if (left) await left.undo();
        throw e;
      }
    }
    const cp = copied as { file: string; bytes: number } | null;
    logger.info({ from: id, to: session.id, harness: input.harness, node: nodeId || null, target: place.target || null, requester: me, owner, invites: shareWith.length, copied: cp ? { file: cp.file, bytes: cp.bytes } : null }, "세션 복제");
    //  #5827 4단계 — 복제본은 원래 대화를 안다(«X 로 일한다» 포함) — 붙인 에이전트도 잇는다(격리 리뷰 4단계 R2 N2). 비치명.
    await import("../v6/record/session-agent.js").then((m) => m.carrySessionAgents(id, session.id))
      .catch((e) => logger.warn({ err: e, from: id, to: session.id }, "세션 복제: 붙인 에이전트 승계 실패(비치명)"));
    //  #5925 — 복제본은 언제나 누른 사람의 세션이다(owned 그대로).
    res.json({ ok: true, from: id, session });
  }));
  // #6704 — 이 세션이 도는 컴퓨터: 지금 자리 · 고를 수 있는 자리와 못 고르는 까닭 · 진행 중인 이동. 주인만 본다(남의 컴퓨터 이름과 상태가 실린다).
  const NO_PLACE = "이 세션은 컴퓨터를 바꿀 수 없어요. 대화를 시작한 본인 세션만 바꿀 수 있어요.";
  app.get("/api/ui/terminal/sessions/:id/place", auth, wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const { placeStatus } = await import("../agent-runtime/transfer-control.js");
    const v = await placeStatus(String(req.params.id), idOf(userOf(req)));
    if (!v) throw new HttpError(404, NO_PLACE);
    res.json(v);
  }));
  // #6999 — 이 세션의 AI 로그인이 살아 있나와, 로그인할 자리. 세션 화면이 AI 가 꺼진 것을 보고 묻는다. 확인하려고 그 AI 를 한 번 띄우므로 GET 이 아니다.
  app.post("/api/ui/terminal/sessions/:id/ai-login", auth, wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const id = String(req.params.id), st = await getSessionState(id);
    if (!st) throw new HttpError(404, "세션을 찾지 못했습니다.");
    if (st.owner !== idOf(userOf(req))) throw new HttpError(403, "이 세션을 시작한 본인만 확인할 수 있습니다.");
    const { sessionLogin } = await import("../ai-accounts/login-state.js");
    res.json(await sessionLogin({ id, harness: st.harness, node: relayNodeId(st.node_id, isSelfNode) || null }, userOf(req)));
  }));
  // #6704 — 바깥에 쓰는 도구를 부르기 직전(begin)과 직후(end)의 보고(kit/hooks/effect-gate.mjs). 중앙이 이어받은 뒤 같은 동작이 두 번 나가지 않게 한다.
  app.post("/api/ui/terminal/sessions/:id/effect", auth, wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const id = String(req.params.id), st = await getSessionState(id);
    //  이 워크스페이스에 없는 세션이면 적을 것도 붙들 것도 없다.
    if (!st) { res.json({ go: true, wait: 600_000 }); return; }
    if (st.owner !== idOf(userOf(req))) throw new HttpError(403, "이 세션의 소유자만 보고할 수 있습니다");
    const { sessionEffect } = await import("../agent-runtime/execution-watch.js");
    res.json(await sessionEffect(id, (req.body ?? {}) as Record<string, unknown>));
  }));
  // 같은 대화를 고른 컴퓨터로 옮긴다. 턴이 돌고 있으면 끝난 뒤에 옮긴다. 세션 번호는 그대로다.
  app.post("/api/ui/terminal/sessions/:id/place", auth, wrap(async (req, res) => {
    const id = String(req.params.id), me = idOf(userOf(req));
    const { node, beside } = (req.body ?? {}) as { node?: unknown; beside?: unknown };
    const [m, { cannotPick, moveRefused }] = await Promise.all([import("../agent-runtime/transfer-control.js"), import("../agent-runtime/transfer-texts.js")]);
    //  양쪽에서 고친 파일이 있어 멈춘 이동을, 받는 쪽의 것은 두고 이 대화의 것은 새 폴더에 두기로 하고 잇는다.
    if (beside === true) {
      if (!await m.moveBeside(id, me)) throw new HttpError(409, "이 세션은 지금 남길 파일을 고르는 단계가 아닙니다. 화면을 새로고침해 주세요.");
      res.json({ ok: true }); return;
    }
    if (typeof node !== "string" || node.length > 64) throw new HttpError(400, "어느 컴퓨터에서 이어갈지 골라 주세요");
    //  #6895 — 고른 순간부터 옛 자리로는 말을 보내지 않는다. 자리를 잡는 몇 초(꺼 둔 컴퓨터를 켜면 1분) 사이에 보낸 말도 새 자리에서 시작한다.
    const watch = await import("../agent-runtime/execution-watch.js");
    res.json(await watch.whilePicking(id, me, async () => {
      const now = await m.placeStatus(id, me);
      if (!now) throw new HttpError(404, NO_PLACE);
      //  쉬느라 꺼 둔 게스트의 세션이면 켜서 파일을 가져온다(#6707). 그 밖에 꺼진 컴퓨터는 켤 수 없다.
      if (now.place.kind === "node") await (await import("../agent-runtime/box-live.js")).wake(now.place).catch(() => false);
      //  지금 컴퓨터가 끊겼으면 거기에 물을 수 없다. 고른 컴퓨터가 마지막으로 저장된 곳부터 잇는다(#6895). 저장된 것이 없으면 기다려도 옮길 것이 없으니 바로 말한다.
      const stranded = await watch.strandedThere(id);
      if (stranded) throw new HttpError(409, stranded === "unconfirmed" ? "중앙 컴퓨터에 저장된 내용이 없어 다른 컴퓨터에서 계속할 수 없습니다. 원래 컴퓨터가 다시 연결되면 이어집니다."
        : "이 세션의 파일은 원래 컴퓨터에만 있어 다른 컴퓨터에서 계속할 수 없습니다. 원래 컴퓨터가 다시 연결되면 이어집니다.", { body: { status: stranded } });
      const pick = now.choices.find((c) => (c.place.kind === "node" ? c.place.id : "") === node);
      if (!pick) throw new HttpError(404, "선택한 컴퓨터를 찾지 못했습니다. 화면을 새로고침한 뒤 다시 선택해 주세요.");
      if (!pick.fit) throw new HttpError(409, cannotPick(pick.why, !node), { body: { status: pick.why } });
      const r = await m.requestTransfer(id, undefined, me, {
        reason: "사용자가 화면에서 컴퓨터를 골랐다", remaining: "이어서 진행한다", tools: [], chosen: true, destination: pick.place,
      });
      if (!("plan" in r)) throw new HttpError(409, moveRefused(r.status), { body: { status: r.status } });
      return { ok: true, ...r };
    }));
  }));
  app.delete("/api/ui/terminal/sessions/:id/place", auth, wrap(async (req, res) => {
    const [{ cancelTransfer }, { TOO_LATE }] = await Promise.all([import("../agent-runtime/transfer-control.js"), import("../agent-runtime/transfer-texts.js")]);
    const v = await cancelTransfer(String(req.params.id), idOf(userOf(req)));
    if (v === "too-late") throw new HttpError(409, TOO_LATE);
    res.json({ ok: v === "cancelled" });
  }));
  // 세션 수정 — 초대 명단은 소유자만, 이름만 고칠 때는 입장 가능한 초대 멤버도 허용한다.
  app.post("/api/ui/terminal/sessions/:id", auth, wrap(restoreSerial.wrap(sessionEditKey, async (req: express.Request, res: express.Response) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    //  #3870 — 초대 알림은 «이번 저장으로 새로 들어온 사람» 에게만(session-invite.ts). 이전 명단은 저장 **전에** 읽는다.
    //   명단 정본은 DB 행이다(ownerMeta 가 DB 를 먼저 본다). 못 읽으면 null — newInvitees 가 «모름» 으로 다룬다.
    let readFailed = false;
    const desired = await getSessionState(req.params.id).catch(() => { readFailed = true; return undefined; });
    const before = b.invites !== undefined ? desired : undefined;
    //  #2592 — 셀프 노드 좌표는 접는다: 같은 tmux 라 아래 중앙 경로가 같은 답을 즉답으로 준다(relayNodeId 머리말).
    //  #4632 — 화면이 좌표를 안 줘도 그 세션이 사는 노드를 되찾는다(기록 → 스냅샷 · 지우기 라우트와 같은 자). 종전엔 좌표 없이 온 고침이
    //   중앙으로 가 노드 세션 · 쉬는 세션에서 500 이 났다 — 앱빌더의 세션 이름이 그렇게 조용히 안 박혔다(session-edit-path.ts 머리말).
    const fold = sameTmuxCoordinate({ boxRow: isBoxSessionRow(desired), isSelf: isSelfNode, isSessionHost: isSessionHostNode });
    const relayId = sessionRelayNodeId({
      query: await placedNode(req.params.id, String(b.node ?? req.query.node ?? "")),
      desired: desired?.node_id,
      snapshot: nodeOfSession(req.params.id),
    }, fold);
    const labelOnly = b.label !== undefined && b.invites === undefined;
    const me = idOf(userOf(req));
    if (b.invites !== undefined) {
      if (readFailed) throw new HttpError(503, "세션 기록을 읽지 못했습니다. 잠시 뒤 다시 시도해 주세요.");
      if (!me || (desired && desired.owner !== me)) throw new HttpError(403, "본인 세션이 아닙니다");
      if (desired?.superseded_by) throw new HttpError(409, "이 세션은 새 세션으로 이어졌습니다. 이어진 세션에서 공유해 주세요.");
      if (!Array.isArray(b.invites)) throw new HttpError(400, "초대 명단을 확인해 주세요.");
    }
    const invitedRename = !!(labelOnly && desired?.owner !== me && desired?.invites.includes(me));
    if (invitedRename && !(await canAttach(req.params.id, me))) throw new HttpError(404, SESSION_NOT_FOUND);
    // 노드·중앙의 editSession 은 주인만 받는다. 초대 여부를 게이트웨이에서 확인한 이름 요청만 주인 신원으로 실행한다.
    const editor = invitedRename
      ? { userId: desired!.owner, email: "", scopes: [], projects: [] } as LivelyUser
      : userOf(req);
    const editorId = idOf(editor);
    // #6444 기록이 없는 구 세션은 실행 중인 곳에서만 편집한다. 응답이 없거나 단순히 오프라인이면 초대를 기록에만 쓰지 않는다.
    const checkGone = labelOnly || !!before;
    const centralGone = !relayId && checkGone ? await sessionGoneVerdict(req.params.id).catch(() => null) : null;
    const rowNode = sessionRelayNodeId({ desired: desired?.node_id }, fold);
    const onNodeUp = !!relayId && nodeOnline(relayId);
    const nodeGone = onNodeUp && checkGone && relayId === rowNode ? await nodeRpc<boolean>(relayId, "gone", { id: req.params.id }).catch(() => null) : null;
    const editPath = sessionEditPath({ nodeId: relayId, rowNode, nodeOnline: onNodeUp, nodeGone, labelOnly, centralGone });
    if (editPath === "stored" && labelOnly) {
      //  지금 어디서도 돌지 않는 세션의 이름 — 기록에 사람 이름으로 적는다(복원이 이 이름으로 띄운다 · AI 가 못 덮는다).
      const clean = cleanEditLabel(b.label);
      const no = storedLabelRefusal(desired, me, clean, readFailed);
      if (no) throw new HttpError(no.status, no.message);
      //  걸쇠 UPDATE 가 아무 행도 못 바꿨으면(그 사이 지워졌다) 적은 척하지 않는다.
      if (!(await claimSessionLabel(req.params.id, clean, "human", editorId))) throw new HttpError(404, "세션을 찾을 수 없습니다");
      res.json({ ok: true, notified: 0, stored: true });
      return;
    }
    const nodeId = editPath === "node" ? relayId : "";
    //  보낸 수를 답에 싣는다(notified) — 화면이 «알림을 보냈어요» 를 사실일 때만 말하게. 알림 실패는 던지지 않는다(초대는 이미 저장됐다).
    const announce = async (invites: string[] | undefined, actor: string): Promise<number> => {
      if (!invites) return 0;
      const fresh = newInvitees(before ? before.invites : null, invites, actor, actor);
      if (!fresh.length) return 0;
      const label = (b.label !== undefined ? String(b.label) : "") || before?.label || "";
      return notifySessionInvitees({ sessionId: req.params.id!, label, actor, invitees: fresh });
    };
    if (editPath === "stored") {
      if (!before) throw new HttpError(404, SESSION_NOT_FOUND);
      const label = b.label === undefined ? undefined : cleanEditLabel(b.label);
      if (label === "") throw new HttpError(400, "이름이 필요합니다");
      const invites = await validateInvites(b.invites, me);
      // 명부를 못 읽어 검증 결과가 비어도 기존 초대를 지우거나 성공을 알리지 않는다.
      if (!Array.isArray(b.invites) || b.invites.some((id) => id !== me && !invites.includes(id))) {
        throw new HttpError(400, "초대할 사람 가운데 구성원으로 확인되지 않은 사람이 있어 저장하지 않았습니다. 화면을 새로고침한 뒤 다시 선택해 주세요.");
      }
      if (!(await saveStoredSessionInvites(before, me, invites, label))) {
        throw new HttpError(409, "세션 정보가 바뀌었습니다. 새로고침한 뒤 다시 공유해 주세요.");
      }
      const notified = await announce(invites, me);
      res.json({ ok: true, notified, stored: true });
      return;
    }
    if (nodeId) {
      const invites = b.invites !== undefined ? await validateInvites(b.invites, editorId) : undefined;
      await relayNodeOp(nodeId, "edit", {
        user: { userId: editorId }, id: req.params.id,
        patch: { label: b.label !== undefined ? String(b.label) : undefined },
        ...(invites !== undefined ? { invites } : {}),
      });
      // ★ **게이트웨이 DB 에도 남긴다**(#2251 · 원준 신고 2026-08-28: "이름을 수도 없이 고쳤는데 계속 되돌아간다").
      //  종전엔 여기서 그냥 return 해서, 노드 세션의 사람 이름이 **그 노드의 tmux `@box_label` 에만** 적혔다.
      //  노드는 DB 가 없어(#1791 ON_NODE) 노드측 editSession 의 미러도 통째로 no-op 이다. 그래서:
      //   ① 화면이 tmux 스냅샷 대신 DB 로 그리는 순간(노드 오프라인·tmux 종료·**복원**) 이름이 옛 자동 이름으로 스냅백.
      //      복원은 `label: st.label || id`(위 restore 분기)로 새 세션을 만들므로 되돌아간 이름이 그대로 굳는다.
      //   ② 더 나쁜 것 — **사람 이름 걸쇠가 안 걸린다.** label_source 가 'rule' 에 머무니
      //      `session_rename`(agent, RANK 3 > rule 2)이 claimSessionLabel 을 **이기고** 노드 tmux 까지 덮어쓴다
      //      (session-relabel.ts). 사람이 고친 이름을 에이전트가 조용히 되돌리는 그림이 이것이다.
      //      ※ #2234(PR #537)가 공유 홈 노드에서 session_rename 을 실제로 동작하게 만들면서 ②가 자주 터지게 됐다.
      //  ⚠ 순서는 **릴레이 뒤**다 — 노드의 assertManage 가 소유자를 강제하므로, 거기서 거부된 요청이 DB 에 먼저
      //   닿는 일이 없다(setSessionProject·relabelSession 과 같은 원칙: 남의 세션을 DB 에 먼저 claim 하지 않는다).
      //  ⚠ best-effort — 미러 행이 없는 옛 노드 세션(#1791 이전)은 그냥 종전대로 tmux 만 바뀐다(무회귀).
      if (b.label !== undefined) {
        const clean = String(b.label).replace(/[\t\n\r]/g, " ").trim().slice(0, 80);
        if (clean) {
          await claimSessionLabel(req.params.id, clean, "human", editorId)
            .catch((e) => { console.warn(`[terminal] 노드 세션 이름 DB 반영 실패(${req.params.id}):`, (e as Error)?.message ?? e); return false; });
        }
      }
      // 초대도 같은 이유로 미러한다 — 복원은 `invites: st.invites`(위 restore 분기)를 쓰므로, 여기서 안 남기면
      //  노드 세션은 복원 한 번에 초대가 사라진다.
      if (invites !== undefined) {
        await updateSessionStateMeta(req.params.id, { invites })
          .catch((e) => console.warn(`[terminal] 노드 세션 초대 DB 반영 실패(${req.params.id}):`, (e as Error)?.message ?? e));
      }
      const notified = await announce(invites, editorId);   // 노드의 assertManage 를 지난 뒤 — 거부된 요청은 알림을 못 만든다
      res.json({ ok: true, notified });
      return;
    }
    const edited = await editSession(editor, req.params.id, {
      label: b.label !== undefined ? String(b.label) : undefined,
      invites: b.invites,
    });
    const notified = await announce(edited.invites, editorId);
    res.json({ ok: true, notified });
  })));
  // 세션에서 나가기(#3870, 원준 2026-10-14) — ⚠ 주소는 `/leave` 가 아니다: 그건 «보던 화면을 떠남»(얼굴 걷기, chat-routes.ts)이다.
  // — **초대받은 사람만**: 명단에서 나 하나를 뺀다. 만든 사람에겐 길이 없다(leaveRefusal).
  //  남의 명단을 고치는 일이라 실행은 **주인 이름으로** 한다(복제 · 옮기기와 같은 규율) — 노드의 assertManage 가 주인을 강제한다.
  //  ① 도는 세션이면 그 자리(중앙 tmux · 노드)의 명단부터: 노드 목록 · 입장 판정이 거기를 본다. ② DB 행은 늘: 입장 판정(ownerMeta)과
  //  복원이 이 행을 먼저 본다 — 멈춘 세션도 행만 고치면 다시 열었을 때 내가 빠져 있다.
  app.post("/api/ui/terminal/sessions/:id/leave-invite", auth, wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const id = String(req.params.id || "");
    const me = idOf(userOf(req));
    const st = await getSessionState(id).catch(() => undefined);
    const no = leaveRefusal(st ?? null, me);
    if (no) {
      logger.info({ id, requester: me, status: no.status, why: no.message }, "세션 나가기 거절");
      throw new HttpError(no.status, no.message);
    }
    const owner = st!.owner;
    const next = invitesWithout(st!.invites, me);
    const nodeId = relayNodeId(st!.node_id, isSelfNode) || (await remoteNodeOfSession(id, sessionGone)) || "";
    const asOwner = { userId: owner, email: "", scopes: [], projects: [] } as LivelyUser;
    if (nodeId) {
      //  그 노드의 스냅샷에 이 세션이 있으면(도는 중 · 꺼진 노드면 마지막으로 본 것) 명단 정본이 그 노드의 tmux 다 — 목록 · 입장이 거기를 본다.
      //   ⚠ 노드가 꺼져 있으면 **거절한다**(격리 리뷰): DB 만 고치고 ok 를 주면 «나왔어요» 뒤에도 그 세션이 내 목록에 다시 선다
      //   (꺼진 노드의 세션은 마지막 스냅샷으로 계속 보이고, 다시 붙어도 그 노드의 명단은 그대로다 — 휴지통의 «멈추고 보내기» 와 같은 규율).
      if (nodeOfSession(id) === nodeId) {
        if (!nodeOnline(nodeId)) throw new HttpError(409, "이 세션을 실행하는 컴퓨터가 꺼져 있어 지금은 나갈 수 없습니다. 그 컴퓨터가 켜지면 다시 시도해 주세요.");
        await relayNodeOp(nodeId, "edit", { user: { userId: owner }, id, patch: {}, invites: next });
      }
    } else if (!(await sessionGone(id))) {
      //  검증 없이 적는다(applyValidatedInvites) — next 는 이미 검증된 명단에서 나 하나를 뺀 것이다. editSession 의 검증은 구성원 명부를
      //   다시 읽는데, 그 조회가 실패하면 명단 전체를 비운다(격리 리뷰) — 초대받은 사람 한 명의 나가기가 모두를 내보내면 안 된다.
      await applyValidatedInvites(asOwner, id, next);
    }
    //  ⚠ 읽고-고치고-적기다 — 그 사이에 주인이 명단을 고치면 그 고침이 덮인다. 두 사람이 같은 초(秒)에 같은 명단을 만지는 경우라 받아들인다.
    await updateSessionStateMeta(id, { invites: next });
    logger.info({ id, requester: me, owner, node: nodeId || null }, "세션 나가기");
    res.json({ ok: true, invites_left: next.length });
  }));
  // 담당이나 대화 설정을 바꾼 뒤의 ‘다시 열기’만 복원·담당 변경과 같은 줄에 세운다. 노드 응답을 기다리는 동안 DB 잠금은 잡지 않는다.
  const guardHandoff = (close: Parameters<typeof wrap>[0]): Parameters<typeof wrap>[0] => async (req, res) => {
    const handoff = req.query.handoff === "1", restart = !handoff && req.query.restart === "1";
    if (!handoff && !restart) return close(req, res);
    if (req.query.reclaim !== "1" && req.query.reclaim !== "true") throw new HttpError(409, "대화를 다시 열려면 먼저 보관해 주세요.");
    return restoreSerial.run(sessionEditKey(req), async () => {
      const me = idOf(userOf(req));
      await (await import("../agent-runtime/execution-watch.js")).settleTurns(req.params.id, me);
      await requireHandoffReclaim(req.params.id, me, req.query.agent, restart);
      return close(req, res);
    });
  };
  app.delete("/api/ui/terminal/sessions/:id", auth, wrap(guardHandoff(async (req, res) => {
    // 회수(보관) 여부는 **노드 분기보다 먼저** 읽는다 — 종전엔 아래(박스 분기)에서만 읽어, 노드 세션은
    //  reclaim=1 을 줘도 desired-state 를 지워 '보관'이 곧 '완전 삭제'가 됐다(#1719 원준의 세션 보관함).
    const reclaimQ = req.query.reclaim === "1" || req.query.reclaim === "true";
    // 하던 요청을 닫는다. 끝난 사유를 먼저 적었으므로 런처가 뒤늦게 보내는 종료 보고는 요청을 닫지 않는다.
    //  화면이 같은 대화를 곧바로 다시 열려고 닫을 때(reopen=1)는 다시 연 대화가 하던 요청에 이어 적는다. 열지 못하면 정비가 닫는다(closeEnded).
    const closeRequests = (owner: string): void => {
      if (reclaimQ && req.query.reopen === "1") return;
      const id = String(req.params.id);
      void recordNotice(id, () => applyNotice(id, owner, { action: "cancel", forget: !reclaimQ }));
    };
    // 맵 정리는 best-effort — 남은 행은 무해하다(세션 id 는 무작위라 재사용되지 않고, 죽은 세션은 참조되지 않는다).
    const forgetTenantMap = (): void => { void clearSessionWorkspace(req.params.id!).catch(() => { /* 비치명 */ }); };
    // ★ #2636 — 좌표는 **화면이 안 줬으면 서버가 되찾는다**(sessionRelayNodeId 머리말). 종전엔 `?node=` 만 봐서,
    //  좌표를 안 싣는 호출(대시보드 '내 AI 세션' 위젯 — 그 목록엔 노드 세션이 병합돼 있다)이 오면 아래 중앙 경로가
    //  **게이트웨이 로컬 tmux** 로 노드 세션의 생사를 판정했다. 그 tmux 는 그 세션을 본 적이 없어 언제나 「없다」고
    //  답하므로(T0 실측: 실제 노드 세션 id 6개 전부 `can't find session`) 노드에 묻지도 않고 행만 지우고
    //  «종료했어요» 로 끝났다 — 세션은 그 컴퓨터에 그대로(누수), 행이 사라진 뒤의 다음 호출은 403.
    //  ⚠ desired-state 는 **여기서 한 번만** 읽어 노드 분기가 그대로 쓴다(왕복이 늘지 않는다).
    //  ⚠ 조회 실패를 500 으로 세우지 않는다 — 그 답은 레지스트리 스냅샷도 알고 있다. 좌표를 끝내 못 찾으면
    //   종전 중앙 경로로 흘러 거기서 다시 읽고 정직하게 실패한다(중앙 세션의 종전 동작 무변경).
    //  #2592 — 셀프 노드 좌표는 어느 출처에서 와도 접힌다: 같은 tmux 라 중앙 경로가 같은 답을 즉답으로 준다.
    const desired = await getSessionState(req.params.id).catch(() => undefined);
    // ★ #3745 — **박스(중앙) 세션에 붙은 세션 호스트 좌표는 릴레이 지시가 아니다.** 세션 호스트가 상주하자
    //  매니지드 중앙 세션이 통째로 안 지워졌다(2026-09-08 실측: `?node=` 를 비우든 `sesshost-46e3` 로 주든
    //  둘 다 404 「그 노드에 이 세션이 없습니다」 — 호스트가 그 테넌트의 세션을 전부 스냅샷에 실어 목록 행에
    //  좌표가 붙고, 화면은 그 좌표를 그대로 DELETE 에 싣는다). 아래 «행이 있으면 그 행의 노드여야 한다»
    //  가드는 옳다 — 틀린 것은 **박스 세션에 노드 좌표가 서는 것** 자체다. 그 호스트는 게이트웨이와 같은
    //  tmux 를 보므로(설계 — declaredSessionHost 머리말) 셀프 노드 좌표와 같은 «한 바퀴»이고, 접으면
    //  아래 중앙 경로가 종전 그대로 답한다(소유자만 파괴적 삭제 · 세션 자격 회수 · 노드 생사와 무관).
    const boxRow = isBoxSessionRow(desired);   // 행이 **있고** 노드가 없다 = 이 게이트웨이가 만든 세션
    const nodeId = sessionRelayNodeId({
      query: await placedNode(req.params.id, String(req.query.node ?? "")),
      desired: desired?.node_id,
      snapshot: nodeOfSession(req.params.id),
    }, sameTmuxCoordinate({ boxRow, isSelf: isSelfNode, isSessionHost: isSessionHostNode }));
    if (nodeId) {
      const me = idOf(userOf(req));
      const id = req.params.id;
      // #1791 — 노드 세션 종료 = 그 노드의 tmux 를 죽이고 desired-state 행을 지운다('복원 안 함'). 살아 있는지의 판정은
      //  **스냅샷이 아니라 노드에 묻는다**(gone op — nodeCanAttach 의 '확답 only' #835 와 같은 원칙): 스냅샷은 게이트웨이
      //  재시작 직후·생성 직후 3초 동안 비어 있고 뷰어별 가시성 필터라(admin 이 남의 세션을 지울 때) 살아 있는 세션을
      //  '죽었다'고 오판해 **행만 지우고 tmux 는 남기는** 고아를 만든다 — 그게 이 과업이 없애려던 사고 그 자체다.
      const st = desired;
      const snap = nodeSessionsFor(me).find((x) => x.node?.id === nodeId && x.id === id);
      if (!st && !snap) throw new HttpError(404, "그 컴퓨터에 이 세션이 없습니다. 이미 종료됐거나 다른 컴퓨터로 옮겨졌을 수 있습니다. 목록을 새로고침해 주세요.");
      // 행이 있으면 그 행의 노드여야 한다 — 박스 세션(node_id NULL)에 ?node= 를 붙여 오면 엉뚱한 노드가 '없다'고 답해
      //  kill 없이 행만 지워지는 구멍이 된다(리뷰 지적). 행이 없는 옛 노드 세션(#1791 이전 생성)만 스냅샷으로 진행.
      if (st && st.node_id !== nodeId) throw new HttpError(404, "그 컴퓨터에 이 세션이 없습니다. 이미 종료됐거나 다른 컴퓨터로 옮겨졌을 수 있습니다. 목록을 새로고침해 주세요.");
      const admin = !!userOf(req).scopes?.includes("admin");
      if (st && st.owner !== me && !admin) throw new HttpError(403, "본인 세션이 아닙니다");
      // 재기동이 끝나기 전에 이 요청의 답을 기다리는 경우가 있다. 복원 줄은 잡지 않는다.
      const finish = await prepareSessionTermination(id, { nodeId, owner: st?.owner, created: st?.created });
      const online = nodeOnline(nodeId);
      let killed = false;
      if (online) {
        //  #6827 — 혼자 사라진 세션을 다시 여는 중일 수 있다. 그 사이에는 노드가 «없다»고 답해 끄라는 말이 나가지 않으므로, 끝내기로 한 것을 먼저 알린다.
        noteStopAsked(nodeId, id);
        // 노드가 답해서 '없다'고 할 때만 kill 을 건너뛴다. 못 물으면(타임아웃) 살아 있다고 보고 kill 을 보낸다 — kill 이
        //  '그런 세션 없음'으로 실패하면 한 번 더 물어 정말 없을 때만 행 삭제로 진행한다(모르면 파괴적 정리를 안 한다).
        //  3값: true=노드가 '없다'고 답함 · false=살아 있음 · null=못 물음(타임아웃). false 와 null 은 둘 다 kill 로 간다 —
        //  모르면 살아 있다고 보는 게 안전측이고, kill 이 '없음'으로 실패하면 아래 재확인이 정말 없을 때만 삭제로 잇는다.
        const gone: boolean | null = await nodeRpc<boolean>(nodeId, "gone", { id }).catch(() => null);
        if (gone !== true) {
          try { await relayNodeOp(nodeId, "kill", { user: { userId: me }, id }); killed = true; }
          catch (e) {
            const goneNow = await nodeRpc<boolean>(nodeId, "gone", { id }).catch(() => null);
            if (goneNow !== true) throw e;
          }
        }
      }
      // 노드에는 중앙 DB가 없다. 이 요청이 내린 실행의 자격과 훅을 중앙에서 함께 닫는다.
      // 보관(reclaim=1)이면 **행을 남긴다** — tmux 만 내리고 좌표·대화 id 는 DB 에 그대로 두어 restorable 로 남는다.
      //  복원 경로(POST …/restore)가 st.node_id 를 보고 그 노드에 다시 create 를 릴레이하므로 노드 세션도 되살아난다.
      //  기본(완전 삭제)은 종전과 같다: 노드가 꺼져 있어 tmux 를 못 건드려도 사용자가 '복원 안 함'을 명시했으니 행은 지운다.
      if (reclaimQ) {
        // ⚠ 노드가 꺼져 있으면 **아무것도 못 했으면서 ok 를 주지 않는다**(상민님 2026-08-21 "여전히 X 안 된다").
        //  종전엔 kill 을 건너뛰고 {ok:true} 를 돌려줘, 화면은 "지난 세션으로 보냈어요" 를 띄우는데 목록은 그대로였다
        //  — 사용자에겐 '눌러도 안 없어지는 ×' 였다. 그 PC 가 켜져야 그 세션을 멈출 수 있다는 게 사실이므로 그대로 말한다.
        //  #6706 — 끊긴 컴퓨터의 세션을 중앙이 이어받을 참이면 실행권을 거둘 수 있다. 그 컴퓨터는 돌아오는 대로 스스로 끝낸다.
        //  #6827 — 붙어 있어도 거둔다. 아래의 «사람이 멈췄다»는 먼저 적힌 까닭(오류 · 혼자 사라짐)이 있으면 남지 않는다.
        await finish({ stopBy: me, cutLease: true, offline: !online });
        if (st) closeRequests(st.owner);
        res.json({ ok: true, reclaimed: true, killed });
        return;
      }
      //  #6706 — 닿지 않는 컴퓨터면 실행권도 거둔다. 남겨 두면 그 컴퓨터가 돌아왔을 때 지운 세션이 이어서 돈다.
      await finish({ forget: true, cutLease: !killed, offline: !online });
      if (st) closeRequests(st.owner);
      //  이 경로는 노드에 kill 을 **릴레이**하므로 게이트웨이 killSession 을 안 거친다 — 인스턴스는 여기서 닫는다(#1954 후속).
      await closeSessionAppInstances(id, "kill").catch((e) => logger.warn({ err: e, id }, "앱 인스턴스 닫기 실패(비치명)"));
      forgetTenantMap();
      res.json({ ok: true, forgot: !killed });
      return;
    }
    // #1059 F — 회수(reclaim=1): desired-state 를 보존해 restorable 로 남긴다(vs 기본 = 완전 삭제·복원 안 함).
    //  admin bypass 는 **회수에만** 허용한다(복원 가능한 안전 동작) — 남의 세션을 파괴적으로 삭제하는 건 admin 도 못 하고 소유자만.
    const u = userOf(req);
    const reclaim = reclaimQ;
    // #1059 E — restorable(이미 tmux 에서 죽은) 세션의 '삭제' = desired-state 레코드 제거(복원 목록에서 지움).
    //  killSession 의 assertManage 는 tmux @box_owner 메타를 읽는데 세션이 gone 이면 그 메타가 없어 403 이 된다.
    //  이미 사라진 중앙 세션도 소유자와 실행 판을 확인하고, 상태 행을 지우기 전에 자격·훅을 닫는다.
    if (await sessionGone(req.params.id)) {
      const st = await getSessionState(req.params.id);
      if (st) {
        if (st.owner !== idOf(u) && !u.scopes?.includes("admin")) throw new HttpError(403, "본인 세션이 아닙니다");
        if (st.node_id && !isSelfNode(st.node_id)) throw new HttpError(409, "이 대화가 다른 컴퓨터로 이동했습니다. 새로고침한 뒤 다시 시도해 주세요.");
        const finish = await prepareSessionTermination(st.id, { owner: st.owner, nodeId: st.node_id ?? null, created: st.created });
        if (!await sessionGone(st.id)) throw new HttpError(409, "이 대화가 다시 열렸습니다. 새로고침한 뒤 다시 시도해 주세요.");
        await finish(reclaim ? { stopBy: idOf(u) } : { forget: true });
        closeRequests(st.owner);
        if (reclaim) { res.json({ ok: true, reclaimed: true }); return; }
        await closeSessionAppInstances(req.params.id, "kill").catch((e) => logger.warn({ err: e, id: req.params.id }, "앱 인스턴스 닫기 실패(비치명)"));
        forgetTenantMap();
        res.json({ ok: true, forgot: true });
        return;
      }
    }
    // ⚠ admin 회수는 reaper 와 달리 attached/busy/waiting 를 검사하지 않는다 — **의도된 긴급 override**(break-glass):
    //  #1059 OOM 위기처럼 박스가 위태로우면 관리자가 작업 중·접속 중 세션도 즉시 회수해 메모리를 되찾아야 한다.
    //  파괴적이지 않다 — preserveState 로 desired-state 를 남겨 restorable 로 복원 가능(자동 reaper 가 정당세션을 보호하는 것과 역할 분담).
    const admin = reclaim && !!u.scopes?.includes("admin");
    //  #4783 — 보관(회수)은 **사람이 멈춘 것**이다(세션 [종료]·보관 · 프로젝트 아카이브·정리 · 관리 화면 [회수]). 끝난 사유로 남긴다 —
    //   화면이 이 세션을 «지난 세션» 으로 접는 근거다(시스템이 끈 세션은 끄기 직전 모습 그대로 둔다). 완전 삭제는 행이 사라지니 안 적는다.
    await killSession(u, req.params.id, { admin, preserveState: reclaim, ...(reclaim ? { end: { why: "stop" as const, by: idOf(u) } } : {}) });
    if (desired) closeRequests(desired.owner);
    if (!reclaim) forgetTenantMap(); // 회수(복원 가능)는 소속을 남긴다 — 복원 세션이 제 워크스페이스로 돌아가야 한다
    res.json({ ok: true });
  })));
}

// ── ③ 복원(#1059 E) + 하네스 훅 보고(active·claude-uuid·exited, #1221) + 관리자 전 세션 메타뷰(#1059 F) ──

/**
 * «모른다» 로 멈추는 복원 409 (#3752 ④) — 확답을 못 받아 **새로 만들지 않고** 사람에게 넘기는 자리.
 *
 * ★ #3870 — 그 선택지를 화면이 그릴 수 있게 `canForce` 를 **응답에 싣는다.** 종전엔 문구만 «화면의
 *  [강제로 되살리기] 를 눌러 주세요» 라고 했는데, 그 버튼을 실제로 만드는 화면은 대화창 하나뿐이었다 —
 *  나머지(단독 터미널 부팅 게이트·판 목록·세션 목록·대시보드)는 이 문장을 그대로 토스트해서 **없는 버튼을
 *  누르라고** 했다(실측 2026-09-12, 원준님 신고: 서버 원문 그대로 화면에 떴다).
 * ⚠ 같은 복원 라우트의 다른 409(노드 오프라인·노드 무응답·노드 직접생성으로 좌표 없음)에는 **붙이지 않는다** —
 *  그것들은 force 로 풀리지 않는다(노드가 켜지거나 그 컴퓨터에서 이어야 한다). 상태코드만 보고 버튼을 내밀면
 *  눌러도 같은 거절이 돌아오는 헛 선택지가 된다(종전 대화창의 `status === 409` 검사가 그랬다).
 */
function stateUnknownRestore(what: string): HttpError {
  return new HttpError(409, `${what} 잠시 뒤 다시 시도해 주세요. `
    + "지금 새 세션으로 열려면 [강제로 되살리기]를 누르세요. 대화는 그대로 이어집니다.",
    { body: { canForce: true } });
}

// 중앙과 노드에서 저장된 대화를 열고 새 번호로 두는 절차는 담당 교체와 하네스 전환이 함께 쓴다.
function switchTranscriptIo(st: SessionState, user: LivelyUser, nodeId: string, from: string, to: string,
    labelOf: (key: string) => string, convId: string): SwitchIo {
  const id = st.id, me = st.owner;
  const reported = st.transcript_path || null;
  const lost = (absent=false): HttpError => new HttpError(409, "이 세션의 대화 기록을 찾지 못해 옮길 수 없습니다.",
    absent ? {body:{code:"missing_transcript"}} : undefined);

  const io: SwitchIo = {
    async open() {
      if (nodeId) {
        //  저장된 기록을 읽는 길 — tmux 를 묻지 않아 꺼진 세션도 읽는다.
        const o = {
          nodeId, sessionId: id, threadId: convId, rpc: (n: string, op: "chatTranscript" | "chatTranscriptStored", a: Record<string, unknown>) => nodeRpc(n, op, a),
          stored: { harness: from, dir: st.dir!, owner: me },
        };
        const size = await nodeTranscriptStat(o).catch(() => null);
        if (typeof size !== "number") throw lost(size === "absent");
        return { src: { size, read: (a, z) => readNodeTranscriptRange(o, a, z) }, file: reported, remote: true, close: async () => { /* 열어 둔 것이 없다 */ } };
      }
      const adapter = harnessIo(from)!;
      const osUser = await sessionOsUser(id).catch(() => null) ?? await ensureMemberOsUser(user);
      const tfs = transcriptFsFor(osUser);
      const found = await locateTranscript(adapter, { cwd: st.dir || "", convId, owner: me, reportedPath: reported }, tfs.stat).catch(() => { throw lost(); });
      //  하네스는 말을 하기 전에도 대화 파일의 자리를 보고한다. 그 자리에 파일이 없다고 확인되면 아직 말을 하지 않은 대화일 수 있다(prepareEmptyHandoff 가 이력으로 가린다).
      if (!found) throw lost(await resumeTranscriptCheck(id, st, convId, null) === "absent");
      if (osUser && memberExecConfigured()) {
        //  중계는 읽는 동안만 파일을 연다 — 구간마다 다시 연다(읽기가 주인 uid 로 돈다).
        return { src: { size: found.size, read: (a, z) => tfs.read(found.file, found.size, (r) => r.read(a, z)) }, file: found.file, remote: false, close: async () => { /* 열어 둔 것이 없다 */ } };
      }
      const opened = await openLocalForkSource(found.file, adapter.roots(ownerHomes(me), me)).catch(() => { throw lost(); });
      return { ...opened, file: found.file, remote: false };
    },
    async put(body, newId) {
      const src: ForkSource = { size: body.length, read: async (a, z) => body.subarray(a, z) };
      const firstLine = to === "codex" ? body.subarray(0, body.indexOf(0x0a)).toString("utf8") : null;
      const coords = { harness: to, convId: newId, firstLine };
      try {
        if (nodeId) {
          const hostProfile = await getNode(nodeId).then((n) => !!n && nodeHostProfile(n, me)).catch(() => false);
          const placed = await stageOnNode((a) => nodeRpc(nodeId, "forkStage", a), { ...coords, user: { userId: me }, rootKey: st.root_key || "personal", subpath: st.subpath || "", hostProfile, sourceName: null }, src);
          return { file: placed.file, undo: placed.abort };
        }
        const osUser = await ensureMemberOsUser(user);
        const cwd = (await resolveRootPath(user, st.root_key || "personal", st.subpath || "", osUser)).abs;
        const file = forkCopyDest({ ...coords, cwd, ...forkHomes(user, osUser) });
        if (!file) throw new Error("작업 폴더 경로가 너무 깁니다");
        await placeForkCopy(src, { osUser, file });
        return { file, undo: () => removeForkCopy({ osUser, file }) };
      } catch (e) {
        logger.warn({ err: e, id, node: nodeId || null, from, to }, "AI 전환: 바꾼 대화 기록을 두지 못함");
        throw new HttpError(503, `대화 기록을 ${labelOf(to)}로 옮기지 못했습니다. 잠시 뒤 다시 선택해 주세요. (${(e as Error)?.message ?? e})`);
      }
    },
    async stop() {
      if (from === to) return; // 담당만 바꾸는 복원은 기존 실행의 종료를 확인한 뒤에만 들어온다.
      const finish = await prepareSessionTermination(id, { owner: st.owner, nodeId: st.node_id ?? null, created: st.created });
      if (!nodeId) {
        if (await sessionGoneVerdict(id) !== true) await killSession(user, id, { preserveState: true, end: { why: "stop", by: me } });
        else await finish();
        return;
      }
      //  «없다» 는 확답일 때만 끄기를 건너뛴다(DELETE 라우트의 노드 갈래와 같은 규칙).
      const isGone = (): Promise<boolean | null> => nodeRpc<boolean>(nodeId, "gone", { id }).catch(() => null);
      if (await isGone() !== true) {
        try { await relayNodeOp(nodeId, "kill", { user: { userId: me }, id }); }
        catch (e) { if (await isGone() !== true) throw e; }
        await finish({ stopBy: me });
        void recordNotice(String(id), () => applyNotice(String(id), me, { action: "cancel" }));
      } else await finish();
    },
  };
  return io;
}

async function saveConverted(st: SessionState, nodeId: string, from: string, to: string,
    labelOf: (key: string) => string, convId: string, done: Switched, flags: Record<string, string>, pending?: AgentHandoff) {
  const id = st.id, me = st.owner, reported = st.transcript_path;
  const ok = await switchSessionAi(id, me, { harness: to, flags, convId: done.convId, transcriptPath: done.file, nodeId: nodeId || null, whole: done.whole, prev: { convId, transcriptPath: reported },
    confirmCopy: pending && confirmAgentCopy(st, pending, convId, done.convId) })
    .catch(async (e) => {
      logger.error({ err: e, id, from, to }, "AI 전환: 장부 교체 실패");
      //  답만 못 받았을 수 있다(저장은 됐는데 연결이 끊겼다) — 장부가 이미 새 대화를 가리키면 바뀐 것이다. 못 읽으면 기록을 지우지 않는다.
      const row = await getSessionState(id).catch(() => undefined);
      if (row === undefined) throw new HttpError(503, "AI를 바꿨는지 확인하지 못했습니다. 화면을 새로 고친 뒤 상단의 AI 이름을 확인해 주세요.");
      return row?.claude_session_id === done.convId;
    });
  if (!ok) {
    await done.undo().catch(() => undefined);
    if (pending) throw new HttpError(409, "담당을 바꾸는 동안 대화가 달라졌습니다. 원본은 보관되어 있습니다. 다시 열어 주세요.");
    throw new HttpError(503, `${labelOf(to)}로 바꾸지 못했습니다. 이 세션은 ${labelOf(from)}로 이어서 열 수 있습니다.`);
  }
}

const missingAgentCopy = () => historyRefusal("새 담당에게 넘길 대화 기록을 찾지 못했습니다. 대화가 보관된 컴퓨터에서 다시 열어 주세요.");

// 이전 실행이 꺼졌음이 확인된 뒤, 어떤 실행기에도 원본 번호를 건네기 전에 한 번만 문답을 옮긴다.
// 실행기가 뜨지 못해도 다음 시도는 장부에 저장한 같은 사본을 쓴다.
async function prepareAgentContinuation(st: SessionState, owner: LivelyUser, nodeId: string, mapped: string | null,
    pending: AgentHandoff | undefined, body: unknown): Promise<string | null> {
  if (!pending) return mapped;
  if (pending.prepared) {
    if (mapped !== pending.prepared) throw new HttpError(409, "새 담당에게 넘길 대화 번호가 달라졌습니다. 대화를 다시 확인해 주세요.");
    return mapped;
  }
  if (!mapped) return prepareEmptyHandoff(st,pending,null);
  if (nodeId && (!st.dir || !nodeSupports(nodeId,"chatTranscriptStored") || !nodeSupports(nodeId,"forkStage") || !nodeSupports(nodeId,"sessionAssetsV2"))) {
    throw historyRefusal("이 컴퓨터에서 담당을 바꾸려면 라이블리를 업데이트한 뒤 다시 열어 주세요.");
  }
  const labelOf = (h: string) => HARNESSES.find(x => x.key === h)?.label || h;
  const io = switchTranscriptIo(st, owner, nodeId, st.harness, st.harness, labelOf, mapped);
  let next: Switched;
  try {
    next=await prepareSwitch(io, { from: st.harness, to: st.harness, labelOf, cwd: st.dir || "", agentChange: true });
  } catch (error) {
    if (error instanceof HttpError && (error.body?.code==="missing_transcript" ||
        error.body?.code==="no_handoff_dialogue" && error.body.empty===true)) return prepareEmptyHandoff(st,pending,mapped);
    // 까닭을 적지 않은 거절은 기록을 지금 읽지 못한 것이다. 기록이 없다는 뜻이 아니다.
    if (error instanceof HttpError && error.status===409 && !error.body?.code) throw historyRefusal(error.message+" 이전 담당으로 되돌리면 이어서 열 수 있습니다.");
    throw error;
  }
  // codex 는 이어 열 때 기록에 적힌 모델로 뜨는데 문답만 담은 사본에는 그 기록이 없다. 원래 대화에서 마지막에 쓴 값을 설정으로 넘긴다.
  //  방금 고른 모델로 다시 여는 요청이면 고른 값을 그대로 쓴다.
  if (st.harness === "codex" && next.last.model && !freshRequested(body)) st.flags = { ...st.flags, "--model": next.last.model, "--effort": next.last.effort };
  if (!st.flags["--effort"]) delete st.flags["--effort"];
  await saveConverted(st, nodeId, st.harness, st.harness, labelOf, mapped, next, st.flags, pending);
  st.claude_session_id = next.convId;
  st.transcript_path = next.file;
  return next.convId;
}

/** 이어 열 대화 번호를 정한다. 기본 담당을 따르는 대화를 연 사람이 다시 열면 그사이 바뀐 기본 담당에게 문답을 넘기고,
 *  넘기지 못하면 지금까지의 담당으로 그대로 연다. follow 는 이전 실행이 꺼진 것을 확인했고 사람이 강제로 열지 않았다는 뜻이다. */
async function continueConversation(st: SessionState, requester: LivelyUser, nodeId: string, mapped: string | null,
    history: Awaited<ReturnType<typeof agentHistory>>, follow: boolean, body: unknown) {
  const owner = { userId: st.owner } as LivelyUser;
  if (follow && !history.pending && idOf(requester) === st.owner && (!nodeId || nodeSupports(nodeId, "sessionAssetsV2"))) {
    const { followDefaultAgent } = await import("../agent-runtime/session-settings.js");
    const undo = await followDefaultAgent(requester, st.id);
    if (undo) try {
      const next = await agentHistory(st, st.owner);
      return { history: next, mapped: await prepareAgentContinuation(st, owner, nodeId, mapped, next.pending, body) };
    } catch (err) {
      if (!await undo()) throw err;
      logger.warn({ err, id: st.id }, "restore: 바뀐 기본 담당에게 문답을 넘기지 못해 지금까지의 담당으로 연다");
    }
  }
  return { history, mapped: await prepareAgentContinuation(st, owner, nodeId, mapped, history.pending, body) };
}

function registerRestoreReportRoutes(app: express.Express, auth: express.RequestHandler): void {
  // 복원(#1059 E) — restorable(재부팅/reaper 로 tmux 에서 사라졌으나 desired-state 가 DB 에 남은) 세션을 lazy 재생성한다.
  //  저장된 desired-state(rootKey·subpath·harness·flags·invites·mode)로 createSession 하고, claude 하네스는 resume=<옛 id>
  //  로 대화를 잇는다 — 로컬 트랜스크립트(~/.claude/…/<id>.jsonl)는 재부팅에도 디스크에 살아남아 claude --resume 이 찾는다
  //  (전부 자동 spawn 이 아니라 '열 때만' 재생성 = 재부팅 직후 OOM 재현 방지, #1059 E). 소유자 또는 admin 만.
  //  원 소유자 신원으로 재생성해야 격리(box_owner)·CLAUDE_CONFIG_DIR·git 자격이 원 세션과 같다.
  //  ★ #4694 — 박스 갈래는 **같은 id 로** 다시 띄운다(옛 판이 없다는 확답이 있을 때 · 매니지드는 워크스페이스 스위치 — restore-same-id.ts).
  //   그 밖(강제 복원·스위치 꺼짐·노드 갈래)은 종전대로 새 id 를 만들고 옛 행에 이정표(superseded_by, #2231)를 적는다.
  //  ★ #3891 — 같은 세션의 복원은 **한 줄로** 돈다(restoreSerial — createKeyedSerializer 머리말). 뒤 요청은 앞 요청이
  //   끝난 뒤 아래 판정을 처음부터(행을 다시 읽어) 한다 — 그래서 동시에 두 번 불려도 세션이 둘로 서지 않는다.
  //  #4697 T7 — 복원 한 번마다 측정 한 줄(결말·걸린 시간·끄기 전 쪽지 — restore-measure.ts 머리말). 갈래 코드는 안 건드리고 라우트 앞에서 잰다.
  app.post("/api/ui/terminal/sessions/:id/restore", auth, restoreMeasureMiddleware(async (id) => (await getSessionState(id))?.stop_note ?? null), wrap(restoreSerial.wrap(sessionEditKey, async (req: express.Request, res: express.Response) => {
    res.setHeader("Cache-Control", "no-store");
    const id = req.params.id;
    const st = await getSessionState(id);
    // #2231 — 이 id 는 **이미 이어졌다**(다른 탭·다른 칸이 먼저 눌렀거나, 이 화면이 그 전에 열린 낡은 화면이다).
    //  종전엔 옛 행을 지워 404 였고, 사용자는 대화가 멀쩡히 도는데도 `복원할 세션 상태가 없습니다` 앞에서 멈췄다.
    //  이제는 두 번째 사람에게 **이어진 세션을 돌려준다** — 화면이 그리로 옮겨 가면 끝이다(경합이 곧 정답이 된다).
    if (st?.superseded_by) {
      if (st.owner !== idOf(userOf(req)) && !userOf(req).scopes?.includes("admin")) throw new HttpError(403, "이 세션을 복원할 수 없습니다(소유자만 가능).");
      const to = (await resolveSessionSuccessor(id).catch(() => null)) ?? st.superseded_by;
      res.json({ ok: true, already: true, id: to, movedTo: to });
      return;
    }
    // 행이 아예 없는 옛 세션(이정표가 생기기 전에 복원된 것·사람이 완전 삭제한 것·워크스페이스 회수).
    //  그래도 포기하지 않는다 — **대화로 되찾는다**(resolveSessionSuccessor → successorByConversation).
    //  ⚠ 안내는 **행이 있고 내 것인** 세션으로만 한다(남의 세션으로 보내지 않는다).
    if (!st) {
      const to = await resolveSessionSuccessor(id).catch(() => null);
      const toSt = to ? await getSessionState(to).catch(() => undefined) : undefined;
      const uid = idOf(userOf(req));
      if (to && toSt && (toSt.owner === uid || userOf(req).scopes?.includes("admin"))) {
        logger.info({ id, movedTo: to }, "restore: 행이 없는 옛 id — 같은 대화의 최신 세션으로 안내(#2231)");
        res.json({ ok: true, already: true, id: to, movedTo: to });
        return;
      }
      // 🔴 4xx 는 wrap() 이 로그를 안 남긴다(rest-util) — 이 404 가 어떤 id 였는지 흔적이 0건이라
      //  2026-08-27 신고 재구성에 로그 대신 DB·tmux·트랜스크립트를 맞춰 봐야 했다. 여기만은 남긴다.
      logger.warn({ id, requester: uid }, "restore: 되살릴 desired-state 가 없다(#2231 — 대화로도 못 찾음)");
      throw new HttpError(404, "이 세션은 다른 세션으로 이어졌거나 정리되어 되살릴 수 없습니다. 목록을 새로고침해 이어진 세션이 있는지 확인해 주세요.");
    }
    const u = userOf(req);
    const me = idOf(u);
    if (st.owner !== me && !u.scopes?.includes("admin")) throw new HttpError(403, "이 세션을 복원할 수 없습니다(소유자만 가능).");
    //  #6704 — 다른 컴퓨터로 옮기는 사이에는 어디에도 떠 있지 않은 것이 정상이다. 여기서 되살리면 같은 대화가 두 곳에서 돈다. 열린 화면이
    //   스스로 부르는 복원이 바로 그 틈에 온다. 보통 몇 초면 끝나므로 기다렸다가 옮긴 자리로 답한다.
    const gate = await (await import("../agent-runtime/execution-watch.js")).restoreGate(id);
    if (gate === "here") { res.json({ ok: true, already: true, id }); return; }
    if (gate === "moving") throw new HttpError(409, "이 세션을 다른 컴퓨터로 옮기는 중입니다. 끝나면 같은 대화가 이어집니다.", { body: { moving: true } });
    // #2549 — 그 세션이 속했던 프로젝트가 **완전 삭제**됐으면 프로젝트 없이 되살린다(노드·박스 두 갈래 공통 — 한 곳에서 판정).
    //  그대로 넘기면 createSession 의 DB current 기록이 FK 위반으로 죽어 «프로젝트 소속을 기록하지 못해 세션 생성을
    //  취소했습니다»(503) — 대화가 막다른 길이 된다(실측 2026-09-02 매니지드, 박스 세션).
    //  존재 확인은 getProjectRow(가벼운 행 조회, viewer 없음) — 묻는 것은 «행이 있나»(FK 가 보는 사실)이지 «이 사람에게
    //  보이나» 가 아니다. 휴지통(trashed_at)에 있는 프로젝트는 행이 있으니 그대로 귀속을 유지한다(FK 통과·되살리면 보인다).
    const projRef = await restoreProjectRef(st, async (pid) => !!(await getProjectRow(pid)));
    let history = await agentHistory(st, me, projRef.dropped);
    const force = req.query.force === "1" || req.query.force === "true";
    if (projRef.dropped) logger.warn({ id, projectId: st.project_id }, "restore: 세션이 속했던 프로젝트가 더 이상 없다 — 프로젝트 없이 되살린다(#2549)");
    // #1791 — **노드 세션**의 복원: 그 노드에 create 를 다시 릴레이한다(좌표·하네스·모드·초대는 desired-state 그대로).
    //  박스 복원과 같은 원칙(원 소유자 신원·새 id·옛 행 삭제·대화 id 승계). 다른 점 둘 — ① 라이브 경합은 게이트웨이 tmux 가
    //  아니라 노드 스냅샷으로 본다 ② 이어받을 대화 파일이 노드에 있어 여기서 존재 확인(transcriptExists)을 못 한다: 훅이
    //  보고한 대화 id 가 있으면 그대로 시도하고, 없으면 picker. 없는 id 로 열려도 #1516 런처(POSIX)가 세션을 살려 두고,
    //  윈도우(psmux)는 원문 에러가 화면에 남는다 — 어느 쪽도 조용한 루프는 아니다(restored=1 게이트가 한 번 더 막는다).
    //  #2592 — DB 에 남은 셀프 노드 좌표는 접는다: 그 세션의 tmux 는 이 박스에 있으므로 아래 중앙 복원이 정답이다
    //   (마이그레이션 전이거나 다른 게이트웨이가 쓴 행이면 여전히 셀프 좌표가 실려 온다).
    const stNodeId = relayNodeId(st.node_id, isSelfNode);
    if (stNodeId) {
      const nodeId = stNodeId;
      //  #5620 — 스냅샷에 있다는 것만으로 «이미 살아 있다» 고 답하지 않는다. 세션이 멈춘 뒤 그 컴퓨터의 다음 보고까지
      //   (실측 약 15초) 스냅샷엔 죽은 세션이 남아 있고, 종전엔 그 틈의 복원이 전부 already:true 로 끝났다 — 화면은 같은 자리에
      //   머물고 보낸 말은 없는 세션에 들어가다 실패했다(«두 번 쳐야 한다»). 그 컴퓨터가 연결돼 있으면 아래에서 직접 묻는다(gone op).
      //   묻지 못하면(오프라인·무응답) 종전대로 스냅샷을 믿는다 — 모르면 같은 세션을 둘로 만들지 않는다(#835).
      const home = await getNode(nodeId);
      await ensureGuestAwake(home);   // #6707 — 꺼 둔 격리 실행 환경의 세션을 다시 열면 먼저 깨운다
      const listed = nodeSessionsFor(me).some((x) => x.node?.id === nodeId && x.id === id);
      if (listed && !nodeOnline(nodeId)) { res.json({ ok: true, already: true, id, node: { id: nodeId } }); return; }
      // #1849 — "연결돼 있지 않습니다"에서 끝내지 않는다: 게이트웨이는 그 노드의 연결 이력을 갖고 있으므로
      //  **왜 그런지(잠자기 추정)와 무엇을 하면 되는지**까지 말할 수 있다. 진단 조회가 실패해도 원래 문구는 나간다.
      if (!nodeOnline(nodeId)) {
        //  #6707 — 등록이 지워진 컴퓨터는 켜지기를 기다려도 돌아오지 않는다.
        if (!home) throw new HttpError(409, nodeId.startsWith("guest-") ? "이 세션이 있던 격리 실행이 지워져 이어서 열 수 없습니다."
          : "이 세션이 있던 컴퓨터의 연결이 지워졌습니다. 그 컴퓨터를 다시 연결하면 이어서 열 수 있습니다.");
        const extra = await nodeOfflineNote(nodeId).catch(() => null);
        throw new HttpError(409, "이 세션을 실행하던 컴퓨터가 연결돼 있지 않아 되살릴 수 없습니다. 그 컴퓨터가 켜지면 다시 시도해 주세요."
          + (extra ? `\n\n${extra}` : ""));
      }
      // 라이브 경합은 **노드에 묻는다**(gone op) — 스냅샷은 재시작 직후·생성 직후 비어 있고 뷰어별 필터라(admin) 살아 있는 세션을
      //  놓칠 수 있다. 확답을 못 받으면 복원하지 않는다(모르면 같은 세션을 둘로 만들지 않는다 — #835 '확답 only').
      const gone = await nodeRpc<boolean>(nodeId, "gone", { id }).catch(() => null);
      if (gone === false || (gone === null && listed)) { res.json({ ok: true, already: true, id, node: { id: nodeId } }); return; }
      if (gone === null) throw new HttpError(409, "그 컴퓨터가 응답하지 않아 세션 상태를 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.");
      // #2022 — 게이트웨이가 **노드 스냅샷에서 발견한** 행은 workspace 좌표를 모른다(그 컴퓨터에서 직접 띄운 세션).
      //  아래 폴백(root_key || "shared")이 그걸 추측하면 그 세션이 **엉뚱한 폴더에서** 되살아난다 —
      //  AI 가 다른 프로젝트의 파일을 자기 작업 폴더로 알고 만지게 된다. 모르면 모른다고 말하고 멈춘다.
      if (st.discovered && !st.root_key) {
        throw new HttpError(409, "그 컴퓨터에서 직접 만든 세션이라 작업 폴더의 위치를 알 수 없습니다. 그 컴퓨터에서 계속해 주세요.");
      }
      // #2122 — 매핑 소스를 셋으로 넓힌다(종전엔 desired-state 행 하나뿐이라, 그 컬럼이 한 번 null 이 되면 영영 picker).
      //  ① desired-state 행 ② 노드 세션 **내구 맵**(org_node_session_map — 세션 수명과 무관하게 남는 표, #1752)
      //  ③ 저장된 대화 파일 경로에서 재독(convIdFromTranscriptPath). ②③ 은 ①이 비었을 때만 본다(=null 전파 자가치유).
      const durableMap = st.claude_session_id ? null : (await nodeSessionMapFor([id]).catch(() => null))?.get(id) ?? null;
      let mappedNodeId = st.claude_session_id || durableMap?.conv_uuid || convIdFromTranscriptPath(st.harness, st.transcript_path);
      //  #6163 — **그 대화를 쥔 프로세스가 그 컴퓨터에 살아 있으면 새로 띄우지 않는다.** 위 gone 은 «tmux 판이 있나» 만 잰다 — 맥 노드가
      //   과부하로 tmux 서버를 하나 더 띄우면 옛 판은 안 보이는데 그 하네스는 살아서 일한다. 그때 --resume 을 띄우면 같은 대화가 두 곳에서
      //   같은 기록 파일에 쓴다(2026-12-12 맥미니 6건). 그 컴퓨터의 대화 확인(convProbe)이 쥔 프로세스를 잰다(restore-held.ts).
      //   못 물으면(옛 번들·무응답) 종전대로 간다. 사람이 [강제로 되살리기]를 골랐으면(force) 그대로 만든다.
      if (mappedNodeId && (history.pending || !force)) {
        const holder = await conversationHolderOnNode({
          nodeId, owner: st.owner, harness: st.harness || "claude", convId: mappedNodeId,
          supports: (n, op) => nodeSupports(n, op as NodeOp), rpc: (n, op, args) => nodeRpc(n, op as NodeOp, args),
        });
        if (holder) {
          logger.warn({ id, node: nodeId, convId: mappedNodeId, holder }, "restore(node): 그 대화를 쥔 프로세스가 살아 있다 — 새로 띄우지 않는다(#6163)");
          throw new HttpError(409, heldRestoreMessage(id, holder), { body: { canForce: true, heldBy: holder } });
        }
      }
      // #3870 — 종전엔 여기서 **확인 없이** 그 id 로 `--resume` 을 걸었다(위 머리말의 «노드에 있어 존재 확인을 못 한다»).
      //  세션호스트 노드는 같은 멤버 홈을 보므로 확답이 나온다 — 없으면 피커가 아니라 **새 대화**다(resumeTranscriptCheck 머리말).
      ({ history, mapped: mappedNodeId } = await continueConversation(st, u, nodeId, mappedNodeId, history, !force, req.body));
      const nodeCheck: ResumeCheck = mappedNodeId ? await resumeTranscriptCheck(id, st, mappedNodeId, nodeId) : "unknown";
      if (history.hideOriginals && nodeCheck === "absent" && !await neverUsed(st, mappedNodeId!)) throw missingAgentCopy();
      const nodePlan = freshInsteadOfPicker(resumePlan({ mappedId: mappedNodeId, harness: st.harness || "claude", check: nodeCheck, branch: "node", protectedHistory: history.hideOriginals }), req.body, mappedNodeId);
      const modelPlan = restoreModelPlan(st, nodePlan, req.body, await unopenedCopy(st, nodePlan.resume, history.pending));
      //  ⚠ 아래 승계(carryConvMapping·내구 맵)도 이 값을 쓴다 — 그게 맞다. «새 대화» 로 열었으면 그 세션은
      //   옛 대화를 **안 돌고 있으므로**, 새 세션 id → 옛 대화 uuid 를 적으면 거짓 매핑이다(#3891 의 adopt 판정이
      //   그걸 보고 «이 대화를 도는 세션» 이라고 답하게 된다). 옛 매핑 자체는 잃지 않는다 —
      //   옛 desired-state 행은 지우지 않고 이정표만 적으므로(#2231 markSessionSuperseded) 거기 그대로 남는다.
      const resumeId = nodePlan.resume ?? null;
      if (nodeCheck === "absent") logger.warn({ id, node: nodeId, convId: mappedNodeId }, "restore(node): 이어받을 대화가 그 노드에 없다 — 빈 피커 대신 새 대화로 연다(#3870)");
      const input: CreateInput = {
        // #2162 — 복원은 **원래 종류를 되살린다**. human 으로 굳히면 앱 세션이 복원될 때 종류를 잃는다.
        kind: normalizeSessionKind(st.kind),
      creationOrigin: st.creation_origin,
        label: st.label || id, rootKey: st.root_key || "shared", subpath: st.subpath || "",
        labelSource: carriedSourceOf(st.label_source),   // #4418 — 새 id 로 뜨는 복원도 원래 이름의 출처를 잇는다
        harness: st.harness || "claude", flags: modelPlan.flags, savedFlags: true, autoApprove: st.auto_approve,
        projectId: projRef.projectId, projectSrc: projRef.projectSrc,
        readOnly: st.read_only, incognito: st.incognito,
        writeVis: st.write_vis ?? undefined, restrictRead: !!st.restrict_read,
        appId: st.app_id || undefined,
        ...nodePlan,   // #3870 — resume | resumePick | 새 대화(빈 객체). 판정은 resume-plan.ts(엣지 표 시험).
        // #6053 — codex 대화를 이어 열 때, 그 기록이 그 컴퓨터의 기본 codex 홈에만 있으면 구성원 홈으로 가져오게 한다
        //  (CreateInput.resumeRollout 머리말). 경로를 모르면 빈 글자 — 노드가 대화 id 로 찾는다. 이 필드를 모르는 옛 노드 번들은 무시한다(종전 동작).
        ...(nodePlan.resume && (st.harness || "claude") === "codex" ? { resumeRollout: st.transcript_path || "" } : {}),
      };
      const owner = st.owner;
      // #1541 hostProfile — 원 소유자 기준(생성 때와 같은 판정). 조회 실패 = false(주입 유지).
      const hostProfile = await getNode(nodeId).then((n) => !!n && nodeHostProfile(n, owner)).catch(() => false);
      const invites = Array.isArray(st.invites) ? st.invites : [];
      const remoteInput = await prepareRemoteAppSession(input, owner);
      const op: NodeOp = input.appId ? "createAppSession" : "create";
      const relayUser = { userId: owner } as LivelyUser;
      await lendLogins(home, input.harness);   // #6999 — 세션 화면에서 다시 로그인하고 곧바로 여는 자리다. 새 로그인이 간 다음에 띄운다
      let undoNodeRestore: (() => Promise<void>) | undefined;
      let revokeIssued: (() => Promise<void>) | undefined;
      const session = await withPreissuedIdentity(relayUser, remoteInput, async (created, revoke) => {
        revokeIssued = revoke;
        // 복원은 새 번호와 자격을 쓴다. 선택이 있는 대화에서 지원하지 않는 노드로 일반 생성을 보내지 않는다.
        const pre = created.preissued!;
        const { resumeSessionAssets, endSessionAssets } = await import("../agent-runtime/session-assets.js");
        created.assetScope = await resumeSessionAssets(id, owner, created.harness, pre.id, nodeSupports(nodeId, "sessionAssetsV2"), pre,
          nodeSupports(nodeId, "sessionAssetsV3"));
        let carried: SessionCarry | undefined;
        // 노드가 다른 번호로 답해도 요청한 실행과 그 실행이 옮긴 행만 대상으로 삼는다. 고른 것이 없는 대화는 범위를 보내지 않아도 저장한 행이 있을 수 있다.
        const undo = async () => {
          await endSessionAssets(pre.id, "session:" + pre.id)
            .catch(e => logger.warn({ err: e, id: pre.id }, "복원하지 못한 대화의 실행 설정을 닫지 못했습니다."));
          if (carried) await carried.rollback()
            .catch(e => logger.warn({ err: e, id: pre.id }, "복원하지 못한 대화의 앱 연결을 정리하지 못했습니다."));
        };
        try {
          // 앱이 연 대화는 앱 연결을 따로 저장하지 않는다. 담당은 상태를 적은 뒤에 넘긴다.
          if (created.assetScope || !input.appId) {
            const { carrySessionApps } = await import("../apps/session-apps.js");
            const { carrySessionAgents, keepsSessionSelection } = await import("../v6/record/session-agent.js");
            carried = await stageSessionCarry(id, pre.id, carrySessionApps, carrySessionAgents);
            if (history.hideOriginals) {
              const { getStored } = await import("../agent-runtime/session-asset-access.js");
              const assigned = await getStored(pre.id);
              if (!assigned || !await keepsSessionSelection(pre.id, owner, assigned.agentKey))
                throw new HttpError(409, "새 담당을 확인하지 못했습니다. 담당의 활동 상태와 권한을 확인한 뒤 다시 열어 주세요.");
            }
          }
          const opened = await relayNodeOp<SessionInfo>(nodeId, op, { user: relayUser, input: { ...created, invites: [], hostProfile }, invites });
          if (opened.id === pre.id) undoNodeRestore = undo;
          else if (created.assetScope) throw new HttpError(409, "복원한 실행 번호가 달라 대화 설정을 적용할 수 없습니다. 실행 컴퓨터를 업데이트해 주세요.");
          else await undo(); // 요청한 번호로 옮긴 것을 되돌린다. 담당은 아래에서 실제로 열린 번호로 넘긴다.
          return opened;
        } catch (error) {
          await undo();
          throw error; // withPreissuedIdentity가 방금 발급한 자격만 회수한다.
        }
      });
      await recordSessionTenant(session.id, async () => {
        const stopped = await relayNodeOp<{ ok?: boolean }>(nodeId, "kill", { user: { userId: owner }, id: session.id });
        if (stopped?.ok === true) {
          await revokeIssued?.();
          await undoNodeRestore?.();
        }
      });
      await registerSessionInstance(session.id, owner, { kind: input.kind, appId: input.appId, projectId: input.projectId, title: session.label });
      // #4135 — 복원도 생성(launchSession ⑦)과 같은 뒷일: 프로젝트 소속을 DB(execution_session)에 확정한다. 종전엔 이 줄이 없어
      //  복원된 노드 세션은 새 id 로 뜨고도 소속 행이 없었고, project-context 가 found:false 를 답했다(실측 2026-09-25
      //  box-wonjoon-jang-7c1e885a) — AGENTS 주입·자료 동기화·세션=태스크가 로컬 마커 캐시 없인 전부 죽는다.
      //  실패면 방금 만든 세션을 죽이고 503(생성과 같은 규율 — 소속을 삼키면 첫 훅이 미연결로 보고 프로젝트를 또 만든다).
      if (input.projectId && input.projectSrc !== "org") {
        await bindNodeSessionProjectOrKill({
          nodeId, sessionId: session.id, requester: owner, harness: session.harness || input.harness, projectId: input.projectId,
          onKilled: undoNodeRestore, revokeIssued,
        });
      }
      await mirrorNodeSession({ ...session, invites }, nodeId, input, owner);
      // #2122 ① — 승계를 **권위화**한다: 결과를 보고, 실패하면 옛 행을 지우지 않는다(아래). 노드 세션은 내구 맵에도
      //  쓴다 — 그 표는 INSERT ON CONFLICT 라 desired-state 행이 아직 없어도(미러 실패) 매핑이 남는다.
      const inRow = resumeId ? await carryConvMapping(session.id, resumeId, { owner, transcript_path: st.transcript_path }) : false;
      const inMap = resumeId
        ? await setNodeSessionMap(session.id, nodeId, resumeId, owner, st.transcript_path)
            .catch((e) => { logger.warn({ err: e, id: session.id }, "restore(node): 내구 맵 승계 실패"); return false; })
        : false;
      const carried = mayForgetOldState(resumeId, inRow, inMap);   // 둘 중 하나라도 남았으면 매핑은 살아 있다
      if (!carried) logger.error({ id, newId: session.id, convId: resumeId }, "restore(node): 대화 id 승계가 어디에도 안 남았다 — 옛 desired-state 를 보존한다(#2122)");
      //  ⚠ 옛 행은 **승계가 확인됐을 때만** 지운다. 종전엔 무조건 지워서, 승계가 조용히 실패하면 매핑의 마지막
      //   사본이 함께 사라졌다(그 뒤 복원은 영구 picker). 남겨두면 복원 목록에 옛 카드가 한 장 남지만(눈에 보이고
      //   사용자가 지울 수 있다) 대화를 잃지는 않는다 — 다음 복원이 그 행에서 매핑을 다시 이관한다(자가치유).
      //  #2231 — 지우지 않고 **이어진 곳을 적는다**(옛 id 를 든 화면·링크가 새 세션으로 이어지도록). 목록에서 빠지는 건 같다.
      if (carried) await markSessionSuperseded(id, session.id).catch((e) => logger.warn({ err: e, id }, "restore(node): 옛 desired-state 이정표 기록 실패(비치명)"));
      //  #6006 — 새 id 가 옛 세션의 태스크를 **지금** 잇는다(이정표 뒤). 안 하면 이름을 짓거나 session_task 를 부를 때까지 머리줄 `#번호` 가 빈다.
      if (carried) await inheritSessionTask(session.id, owner).catch((e) => logger.warn({ err: e, id, newId: session.id }, "restore(node): 태스크 잇기 실패(비치명)"));
      // 노드 복원은 중앙 복원의 인스턴스 등록·치움 승계 단계를 지나지 않는다.
      if (carried) await carrySessionParticipation(id, session.id).catch((e) => logger.warn({ err: e, id, newId: session.id }, "restore(node): 대화 참여 승계 실패"));
      if (carried) await carryAsksToRestored(id, session.id);   // #5713 열린 요청도 새 id 로
      // 직접 고르지 않은 담당은 새 번호의 상태에 적으므로 상태를 적은 뒤에 한 번 더 넘긴다. 여러 번 넘겨도 한 번만 남는다.
      if (carried) await import("../v6/record/session-agent.js").then((m) => m.carrySessionAgents(id, session.id))
        .catch((e) => logger.warn({ err: e, id, newId: session.id }, "restore(node): 담당 승계 실패"));
      //  컴퓨터를 바꾸는 동안 받아 둔 말이 바꾸지 못하고 옛 id 의 줄에 남아 있을 수 있다(box-live deliverQueued). 새 id 로 넘기고 그 컴퓨터로 전한다.
      try {
        const [{ carryOutbox }, { deliverQueued }] = await Promise.all([import("../sessions/session-outbox.js"), import("../agent-runtime/box-live.js")]);
        await carryOutbox(id, session.id, (to) => { void deliverQueued(to, { kind: "node", id: nodeId }).catch((e) => logger.warn({ err: e, id: to }, "restore(node): 넘겨받은 지시를 전하지 못했다")); });
      } catch (e) { logger.warn({ err: e, id, newId: session.id }, "restore(node): 미배달 지시 승계 실패(비치명 — 옛 행은 남는다)"); }
      const ln = liveNodes().find((n) => n.id === nodeId);
      //  #3870 — «이어받았나» 를 사실대로 싣는다. 새 대화로 열었으면 화면이 «이어받았어요» 라고 말하면 안 된다.
      if (modelPlan.remember) await rememberUsedModel(me, { ...st, harness: session.harness, flags: session.flags });
      res.json({ ok: true, resumed: resumedKind(nodePlan),
        session: { ...session, node: { id: nodeId, name: ln?.name || nodeId, online: true, platform: nodePlatform(nodeId) } } });
      return;
    }
    // 라이브 경합 방어 — 그새 다시 떠 있으면 복원 대신 그대로 안내(라이브가 SoT).
    //  #3752 ④ — «모른다» 를 «살아 있다» 로 접지 않는다. 종전엔 브로커가 503 `LVLY_STATE_UNKNOWN` 을 주면
    //   `sessionGone` 이 false 를 내고 이 줄이 `already:true` 로 끝냈다 — 화면은 «이미 살아 있다» 는 답을 받고
    //   아무것도 하지 않는데 세션은 영영 안 붙는다(실측 #3688: restore 6.2초 → already:true).
    //   그 샌드박스는 사람이 개입하기 전엔 스스로 돌아오지 않으므로, **막다른 길이 되지 않게** 두 갈래로 답한다:
    //   기본은 읽을 수 있는 이유와 함께 멈추고(409, 노드 갈래와 같은 규율), 사람이 화면에서 골랐으면(force) 되살린다.
    //  ⚠ force 는 «옛 것이 살아 있을 수도 있음을 알고 새로 만든다» 는 선언이다 — 그래서 **기본값이 아니다.**
    //   옛 컨테이너는 노드 회수기(브로커 고아 스윕)가 걷는다. 자동 경로는 종전 그대로 확답만 믿는다(#835).
    const goneVerdict = await sessionGoneVerdict(id);
    if (goneVerdict === false) { res.json({ ok: true, already: true, id }); return; }
    if (goneVerdict === null && !force) {
      throw stateUnknownRestore("이 세션의 상태를 확인하지 못했습니다.");
    }
    const owner = { userId: st.owner } as LivelyUser;
    // 이어받을 대화 UUID — **훅이 보고한 매핑만** 쓴다(그 대화 파일이 그 소유자 홈에 실제로 있을 때만).
    //  없으면 인자 없는 --resume = 후보 picker 로, **사용자가 눈으로 고른다.**
    //  ⚠ '그 폴더의 가장 최근 대화'를 추측하는 폴백을 넣었다가 뺐다(2026-07-28): ① 격리(#524)에서는 멤버마다
    //   홈이 따로라 남의 홈 대화를 집을 수 있고, 그러면 그 세션은 못 읽어 claude 가 "No conversation found" 로
    //   즉시 죽는다(마이크 실측 사고) ② 소유자로 스코프해도 **같은 폴더의 다른 대화**를 '최신'이라며 집을 수 있다
    //   — 그럴싸하게 틀리는 쪽이 picker 한 번 고르는 것보다 나쁘다(상민님 판단). 추측하지 않는다.
    //  ⚠ #1711 — 종전엔 여기에 `st.harness === "claude"` 가 걸려 있어 **claude 세션만** 정밀 복원됐다. 그래서
    //   antigravity·codex·opencode 세션은 '이어서 열기'를 해도 늘 새 대화로 열렸다(상민님 신고). 매핑 컬럼
    //   claude_session_id 는 이름만 claude 일 뿐 값은 **그 하네스의 대화 id** 다 — work-flag 훅이 하네스와 무관하게
    //   보고하고(어댑터가 conversationId·sessionID 를 session_id 로 넘긴다), 이어받기 argv 는 카탈로그가 만든다.
    //  ⚠ 대화 존재 확인(resumeTranscriptCheck)은 claude 의 `~/.claude/projects` 규약과 codex 의 훅 보고 경로(#6302)로만 한다.
    //   다른 하네스는 저장 위치 규약을 실측하기 전까지 검사 없이 시도한다 — 없는 id 로 시작해도 #1516 런처가
    //   세션을 살려 두고 하네스의 원문 에러를 화면에 남기므로, 종전의 '복원 루프'(즉사→재복원)는 구조적으로 끊겨 있다.
    //  ⚠ #1437 ② — 그 확인은 **소유자 실행환경**에서 한다(resumeCheckDeps). 종전 transcriptExists 는 게이트웨이
    //   로컬 fs 만 봐서, 중계 배포(대화 파일이 노드 멤버 홈)에선 항상 false → **늘 picker**였다(정밀 복원이 죽어 있었다).
    //  ⚠ #2122 — DB 매핑이 **비어 있어도** 저장된 대화 파일 경로가 남아 있으면 거기서 대화 id 를 재독한다(추측 아님 —
    //   훅 보고 때 경로·id 일치를 강제했고, 여기선 그 하네스의 id 규약으로 한 번 더 거른다). 종전엔 컬럼이 한 번
    //   null 이 되면 그 세션은 **영구 picker** 였다(매핑을 되찾을 길이 없었다).
    if (history.pending && goneVerdict !== true) throw new HttpError(409, "이전 담당의 실행이 끝났는지 확인한 뒤 다시 열어 주세요.");
    const sourceId = st.claude_session_id || convIdFromTranscriptPath(st.harness, st.transcript_path);
    // ★ #3891 — **이 대화를 이미 이어 도는 세션이 있으면 새로 만들지 않고 그리로 잇는다.**
    //  복원은 판(하네스)이 뜬 뒤 뒷정리 전에 끊길 수 있다 — 실측 2026-09-11 08:45:00Z: 롤이 게이트웨이를 SIGTERM 한
    //  15ms 뒤 새 세션(d78e541c)의 메타 relay 가 죽어 요청이 실패했다. 새 세션은 떠 있는데 옛 행엔 이정표가 없어
    //  목록에 같은 세션이 두 줄 섰고, 화면은 제자리에 남아 보낸 말도 안 갔다. 여기서 그대로 새로 만들면 다시 부른
    //  복원(화면의 재시도·사람의 재전송)이 같은 대화로 세션을 **하나 더** 띄운다 — 한 대화 파일에 하네스 둘이 붙는다.
    //  그 세션은 태어날 때 이 대화 id 를 받는다(createSession carryConv) — 그래서 끊겨도 여기서 대화로 찾아진다.
    //  ⚠ 확답만 믿는다(adoptVerdict): 산 것이 있으면 잇고, **모르면 만들지 않는다**(force 면 사람이 고른 대로 만든다).
    //  ⚠ 옛 id 자신의 생사는 바로 위에서 이미 갈랐다(살아 있으면 already) — 이 판정은 그 뒤다.
    const joinRunning = async (conv: string): Promise<boolean> => {
      //  ⚠ 후보를 **못 물었으면** «없다» 가 아니라 «모른다» 다 — 확답 규칙 그대로 만들지 않는다(force 면 사람이 고른 대로).
      const peers = await conversationPeers(id, conv, st.owner).catch(() => null);
      if (peers === null && !force) {
        throw stateUnknownRestore("이 대화를 다른 세션에서 이미 실행 중인지 확인하지 못했습니다.");
      }
      const probes: AdoptProbe[] = [];
      for (const p of peers ?? []) {
        //  노드 좌표 행은 묻지 않는다 — 이 갈래는 박스 복원이고, 박스 대화 파일을 노드 세션이 들 수는 없다.
        if (relayNodeId(p.node_id, isSelfNode)) continue;
        const gone = await sessionGoneVerdict(p.id);
        probes.push({ id: p.id, alive: gone === null ? null : !gone });
      }
      const adopt = adoptVerdict(id, probes, force);
      if (adopt.kind === "unknown") {
        throw stateUnknownRestore("이 대화를 이어받은 세션의 상태를 확인하지 못했습니다.");
      }
      if (adopt.kind === "adopt") {
        await settleInterruptedRestore(id, st, adopt.id, projRef.projectId ?? null);
        logger.info({ id, adopted: adopt.id }, "restore: 같은 대화를 이미 도는 세션으로 잇는다(#3891 — 끊긴 복원의 뒷정리)");
        //  응답은 이정표(superseded) 갈래와 **같은 모양**이다 — 화면은 이미 그 모양을 «옮겨 간다» 로 읽는다(resumeSession).
        res.json({ ok: true, already: true, id: adopt.id, movedTo: adopt.id });
      }
      return adopt.kind === "adopt";
    };
    //  바뀐 기본 담당에게 문답을 넘기면 대화 번호가 바뀐다. 그 전에 지금 번호로 찾아야 이미 도는 대화를 옮기지 않는다.
    //   담당을 바꿔 두고 다시 열기를 기다리던 대화는 새 담당의 사본을 이미 열었을 수 있으므로 넘긴 뒤의 번호로 찾는다.
    const waiting = !!history.pending;
    if (!waiting && sourceId && await joinRunning(sourceId)) return;
    const continued = await continueConversation(st, u, "", sourceId, history, goneVerdict === true, req.body);
    const mappedId = continued.mapped;
    history = continued.history;
    if (waiting && mappedId && await joinRunning(mappedId)) return;
    //  #3870 — 판정을 두 값에서 **세 값**으로(resumeTranscriptCheck 머리말). 종전의 «있다» 는 그대로 정밀 복원이고,
    //   «없다» 는 이제 피커가 아니라 새 대화다 — 그 폴더의 대화가 이 기계에 한 건도 없으면 피커는 빈 화면이라
    //   사람이 거기서 빠져나올 수 없다. «모른다» 만 종전대로 피커로 간다(사람이 눈으로 고를 기회를 뺏지 않는다).
    const boxCheck: ResumeCheck = mappedId ? await resumeTranscriptCheck(id, st, mappedId, null) : "unknown";
    if (history.hideOriginals && boxCheck === "absent" && !await neverUsed(st, mappedId!)) throw missingAgentCopy();
    const boxPlan = freshInsteadOfPicker(resumePlan({ mappedId, harness: st.harness || "claude", check: boxCheck, branch: "box", protectedHistory: history.hideOriginals }), req.body, mappedId);
    const modelPlan = restoreModelPlan(st, boxPlan, req.body, await unopenedCopy(st, boxPlan.resume, history.pending));
    if (boxCheck === "absent") logger.warn({ id, convId: mappedId }, "restore: 이어받을 대화가 이 기계에 없다 — 빈 피커 대신 새 대화로 연다(#3870)");
    //  #4694 — **같은 id 로 되살리나**(판정·근거는 restore-same-id.ts 머리말). 옛 판이 없다는 확답(goneVerdict === true)이
    //   있을 때만 — 강제(모름)는 종전대로 새 id 로 가서 옛 id 를 은퇴시킨다(살아 있었을 수 있는 옛 판을 브로커가 걷게).
    const sameId = await sameIdRestoreOn(goneVerdict) && !(history.pending && !mappedId);
    let undoBoxCarry: SessionCarry["rollback"] | undefined;
    const session = await createSession(owner, {
      ...(sameId ? { reuseId: id } : {}),
      //  #4684 — 새 id 면 옛 세션에 붙어 있던 앱을 넘긴다(같은 id 는 기록이 그대로라 필요 없다).
      ...(sameId ? {} : { carryAppsFrom: id }),
      kind: normalizeSessionKind(st.kind),
      creationOrigin: st.creation_origin,   // #2162 — 복원은 원래 종류를 되살린다
      label: st.label || id, rootKey: st.root_key || "shared", subpath: st.subpath || "",
      labelSource: carriedSourceOf(st.label_source),   // #4418 — 새 id 로 뜨는 복원도 원래 이름의 출처를 잇는다(같은 id 는 행이 그대로)
      harness: st.harness || "claude", flags: modelPlan.flags, savedFlags: true, autoApprove: st.auto_approve,
      invites: st.invites, projectId: projRef.projectId,   // #2549 — 삭제된 프로젝트면 undefined(위 판정)
      projectSrc: projRef.projectSrc,
      readOnly: st.read_only, incognito: st.incognito,
      writeVis: st.write_vis ?? undefined, restrictRead: !!st.restrict_read,
      // #1780 D3-4 — 앱 세션 복원은 **D4 전체를 재실행**한다: appId 를 넘기면 createSession 이 grant 재검사·앱 토큰
      //  재발급·앱 홈/자산 재물질화를 다시 돈다(reaper 가 보존한 옛 토큰은 죽은 토큰이라 새 id 로 새로 굽는다).
      //  app_id 는 일반 세션에선 null 이라 무회귀. grant 가 회수됐으면 여기서 403 = 복원 거부(설계 의도).
      appId: st.app_id || undefined,
      // #1059 정밀 복원 — work-flag 훅이 보고한 claude UUID 가 있고 **그 대화 기록이 실제로 있으면** 그걸로 정확히
      //  이어받는다(--resume <uuid>). 없으면(셸·코덱스·미보고·기록 없음) 인자 없는 --resume(후보 picker)로 폴백한다.
      //  ⚠ 기록 확인이 필수다: 없는 UUID 로 resume 하면 claude 가 즉시 종료되고 box-spawn 이 exec 라 tmux 세션도
      //   사라져 웹터미널이 4410 → 자동 복원 → 또 즉사 로 **복원 루프**를 돈다(실측 신고). 매핑이 있어도 대화가
      //   없을 수 있다 — SessionStart 훅은 한 줄도 쌓이기 전에 UUID 를 보고한다.
      //  createSession 이 claude 하네스에서만 적용(resume 우선 · 없으면 resumePick).
      ...boxPlan,   // #3870 — resume | resumePick | 새 대화(빈 객체). 판정은 resume-plan.ts(엣지 표 시험).
      //  #3891 — 이 세션이 태어나는 순간(desired 행)부터 이 대화를 도는 세션으로 찾아지게 한다. 이 요청이 뒷정리 전에
      //   끊겨도 다시 부른 복원이 위 판정으로 이리로 잇는다. 값은 아래 carryConvMapping 과 같다(picker 복원도 승계한다).
      ...(mappedId ? { carryConv: { convId: mappedId, transcriptPath: st.transcript_path ?? null } } : {}),
    }, rollback => { undoBoxCarry = rollback; });
    if (sameId) {
      //  #4694 같은 id — **옮길 것이 없다.** 장부 행·대화 매핑·미전달 지시·치움·소속·태스크가 이미 이 id 에 있다. 그래서 아래
      //   새 id 갈래의 승계(carryConvMapping·carryOutbox·carrySessionDismissals)와 옛 id 정리(closeSessionAppInstances·
      //   markSessionSuperseded)를 **하지 않는다** — 특히 «옛 id 인스턴스 닫기» 는 같은 id 에선 방금 되살린 이 세션의 인스턴스를 닫는다.
      //  ⚠ 소속 기록이 실패해도 행은 남긴다(preserveState) — 이 행은 이 호출 전부터 있던 복원 좌표다(지우면 대화 매핑의 유일한 사본까지 사라진다).
      await recordSessionTenant(id, () => killSession(owner, id, { preserveState: true }));
      if (boxPlan.resume) await recordNotice(id, () => observeRestore(id, id));
      else await closeAbandoned(id, st.owner).catch((e) => logger.warn({ err: e, id }, "restore(같은 id): 하던 요청을 닫지 못했다(비치명 — 다음 말을 받거나 대화를 끝낼 때 닫는다)"));
      //  미전달 지시는 이미 이 id 의 큐에 있다 — 죽은 동안 쌓인 재시도 대기(최대 5분)를 기다리지 않게 지금 깨운다.
      //   배달자는 하네스 입력창이 보일 때만 넣는다(waitReady) — 복원 중(--resume)인 화면에 붙여 넣지 않는다.
      try {
        const { recoverStaleSending, kickOutbox } = await import("../sessions/session-outbox.js");
        await recoverStaleSending(id);
        kickOutbox(id);
      } catch (e) { logger.warn({ err: e, id }, "restore(같은 id): 미전달 지시 깨우기 실패(비치명 — 다음 재시도가 집는다)"); }
      //  인스턴스는 지금 상태로 가른다(치움 보존 · active 의 화면 상태 보존 — reviveSessionInstance 머리말).
      await reviveSessionInstance(id, st.owner, { kind: st.kind, appId: st.app_id, projectId: projRef.projectId ?? null, title: st.label || session.label });
      logger.info({ id, resumed: resumedKind(boxPlan) }, "restore: 같은 id 로 되살렸다(#4694)");
      if (modelPlan.remember) await rememberUsedModel(me, { ...st, harness: session.harness, flags: session.flags });
    res.json({ ok: true, resumed: resumedKind(boxPlan), session });
      return;
    }
    // ★ 소속(워크스페이스) 기록 — **세션을 만드는 자리마다** 붙는다(#2179 → 되살림 #3579).
    //  종전엔 생성 6곳 중 이 한 곳(복원 — 박스/로컬)만 빠져 있었다. 그러면 복원으로 되살린 세션이
    //  gw_session_map 행 없이 태어나고, 목록 필터가 «부재» 로 읽어 **그 세션만 목록에서 사라진다**
    //  (매니지드에선 #3564 의 배포별 기본값 덕에 가려지지만, 셀프호스트 registry 배포에선 그대로 실종).
    //  "롤 → 세션 사망 → 복원 → 그런데 못 엶" 의 마지막 고리가 정확히 여기였다.
    //  실패하면 세션을 죽인다 — 소속 없는 세션을 살려 두면 사용자에겐 «복원했는데 안 보임» 이 된다.
    await recordSessionTenant(session.id, async () => {
      await killSession(owner, session.id, {});
      await undoBoxCarry?.();
    });
    // #1059 — 매핑 승계: 새 세션 레코드에 옛 claude UUID 를 물려준다. 이 대화를 `--resume <uuid>` 로 이어받았으니 같은
    //  UUID 를 계속 쓰는데, 새 레코드는 훅이 보고할 때까지 비어 있어 **그 사이에 또 복원하면 picker 로 떨어졌다**
    //  (2026-07-28 상민님 신고 — 정밀 복원이 한 번만 되는 증상의 절반. 나머지 절반은 훅 dedup 키에 box-id 부재였다).
    //  훅이 새 UUID 를 보고하면 last-write-wins 로 갱신되므로 이 승계는 '보고 전 공백'만 메운다.
    //  ⚠ #2122 — 이 승계는 더 이상 best-effort 가 아니다. 박스 세션엔 노드 세션의 org_node_session_map 같은 내구
    //   사이드테이블이 없어, 옛 행이 매핑의 **유일한 사본**이다: 승계가 조용히 실패한 채 옛 행을 지우면 그 대화는
    //   영영 못 찾는다(그 뒤 복원은 전부 picker). 그래서 결과를 확인하고, 실패하면 아래에서 옛 행을 지우지 않는다.
    const inRow = mappedId
      ? await carryConvMapping(session.id, mappedId, { owner: st.owner, transcript_path: st.transcript_path })   // #1746 대화 파일 경로도 승계(같은 대화 = 같은 파일)
      : false;
    //  박스 세션엔 내구 맵이 없다(노드 세션의 org_node_session_map 은 노드 전용) → 세 번째 인자는 늘 false.
    const carried = mayForgetOldState(mappedId, inRow, false);
    if (!carried) logger.error({ id, newId: session.id, convId: mappedId }, "restore: 대화 id 승계 실패 — 옛 desired-state 를 보존한다(#2122)");
    // #2154 ② — **아직 배달 안 된 지시**를 새 세션으로 승계한다. 큐의 라우팅 키가 session_id 라, 안 옮기면
    //  세션이 죽어 있는 동안 큐가 들고 있던 첫 지시가 죽은 id 에 묶여 영영 못 나간다(그러면 '보존'이 말뿐이다).
    //  이미 배달된(delivered·sent) 것은 안 옮긴다 — 옮기면 같은 지시가 두 번 실행된다(carryOutbox 머리말).
    try {
      const { carryOutbox } = await import("../sessions/session-outbox.js");
      const moved = await carryOutbox(id, session.id);
      if (moved) logger.info({ id, newId: session.id, moved }, "restore: 미배달 지시 승계");
    } catch (e) { logger.warn({ err: e, id, newId: session.id }, "restore: 미배달 지시 승계 실패(비치명 — 옛 행은 남는다)"); }
    //  복원도 세션 생성이다 — 새 id 로 인스턴스를 세운다(옛 세션의 인스턴스는 아래 옛 행 정리와 함께 닫힌다).
    await registerSessionInstance(session.id, st.owner, { kind: st.kind, appId: st.app_id, projectId: projRef.projectId ?? null, title: st.label || session.label });
    //  #3857 — 되살리기가 **치움을 풀지 않게**: 옛 id 를 치워 뒀던 사람에겐 새 id 도 치운 채로 승계한다(보임 축은 사람만 바꾼다).
    //   사람이 직접 열어 되살린 경우는 화면이 여는 경로(멱등 생성)가 곧바로 active 로 되돌리므로 여기서 가를 필요가 없다.
    //   ⚠ 옛 id 를 닫기(아래) **전에** 한다 — 닫기는 이미 닫힌 행을 안 건드리지만, 순서가 뒤집히면 판정 재료가 흐려진다.
    await carrySessionDismissals(id, session.id).catch((e) => logger.warn({ err: e, id, newId: session.id }, "restore: 치움 승계 실패(비치명 — 목록에 다시 보일 수 있다)"));
    await closeSessionAppInstances(id, "restore").catch((e) => logger.warn({ err: e, id }, "restore: 옛 앱 인스턴스 닫기 실패(비치명)"));
    //  ⚠ #2122 — 옛 행은 **승계가 확인됐을 때만** 지운다(위). 남겨두면 복원 목록에 옛 카드가 한 장 남지만(눈에
    //   보이고 사용자가 지울 수 있다) 대화를 잃지는 않는다 — 다음 복원이 그 행에서 매핑을 다시 이관한다(자가치유).
    //  #2231 — 지우지 않고 **이어진 곳을 적는다**(옛 id 를 든 화면·링크가 새 세션으로 이어지도록). 목록에서 빠지는 건 같다.
    if (carried) await markSessionSuperseded(id, session.id).catch((e) => logger.warn({ err: e, id }, "restore: 옛 desired-state 이정표 기록 실패(비치명)"));
    //  #6006 — 새 id 가 옛 세션의 태스크를 **지금** 잇는다(이정표 뒤 — 노드 갈래와 같다).
    if (carried) await inheritSessionTask(session.id, st.owner).catch((e) => logger.warn({ err: e, id, newId: session.id }, "restore: 태스크 잇기 실패(비치명)"));
    if (carried) await carryAsksToRestored(id, session.id);   // #5713 열린 요청도 새 id 로
    //  #3870 — 위 노드 갈래와 같은 축(그 머리말).
    if (modelPlan.remember) await rememberUsedModel(me, { ...st, harness: session.harness, flags: session.flags });
    res.json({ ok: true, resumed: resumedKind(boxPlan), session });
  })));

  // #1059 — 하네스 훅(work-flag)이 **"이 세션 지금 활동했다"**를 보고한다. 회수(F)가 이 시각을 본다.
  //  왜: 종전 활동 관측은 게이트웨이가 5분마다 pane 제목 스피너를 훔쳐보는 방식이라 tick 사이에 짧게 끝나는
  //   작업을 놓쳤고(그 세션이 회수될 수 있었다), 화면 스크래핑이라 UI 변경에 깨진다. 훅은 툴 사용마다 실제로
  //   실행되므로 추측이 아니다. 훅이 60초 스로틀을 걸어 핫패스 부담을 억제한다.
  //  owner-gated: setClaudeSessionId 와 동형 — desired-state 레코드가 있고 그 소유자일 때만(남의 세션 시각을
  //   조작하면 회수 판정을 흔들 수 있다). 레코드가 없으면 404 — 백필이 곧 만든다.
  //  #1221 — 같은 경로로 **실행 단계**(state: busy·waiting·idle)까지 받는다. 새 엔드포인트를 따로 두지 않은 이유는
  //   훅과 게이트웨이가 **따로 업데이트되기 때문**이다: 새 훅 + 구 게이트웨이는 모르는 필드를 무시하고 활동 보고만
  //   되고(무회귀), 구 훅 + 새 게이트웨이는 state 없이 종전대로 동작한다. 새 경로였다면 앞 조합이 404 로 죽는다.
  // 전이 하나를 그 세션 주인에게 민다(#1842). **무엇이 알림인지는 여기서 정하지 않는다** — 앱이 해석한다.
  //  세션 이름이 내부 번호뿐이면 화면에서 쓰는 작업 제목을 준다(#6452).
  //  #4054 — 발행은 «어느 워크스페이스의 누구» 로 한다. 매니지드에서 다른 워크스페이스를 받는 앱이 있으면
  //   세션 주인의 계정 id 를 함께 싣는다(그 앱들은 구성원 아이디가 아니라 계정으로 맞춘다 — notify-scope.ts).
  //  #5964 — 미는 사건은 «알림 축의 단계» 로 고른다(turn-done-notify 머리말): 백그라운드 작업이 남은 idle · 턴 끝을 막은 훅이 이어 가는
  //   idle 은 끝이 아니다 · 끝은 몇 초 가라앉힌 뒤 민다. 저장된 단계(사이드바·종료 규칙)는 그대로다. 중앙·노드 세션 둘 다 여기를 지난다.
  const turnNotify = makeTurnNotifier();
  //  #6704 — 훅이 알린 단계를 이동·복구에 넘긴다: 턴이 끝났으면 예약한 이동을 시작하고, 노드 세션이면 중앙에 확정한다. came = 그 보고가 온 때.
  const execPhase = (res: express.Response, id: string, came: number, phase: string, harness: string, bg: number | null, sched: { wake: number; cron: number } | null | undefined, waits: unknown, quiet: unknown): void => {
    const tell = (): void => {
      void import("../agent-runtime/execution-watch.js")
        .then((m) => m.onPhase(id, { phase, bg, wake: sched?.wake ?? null, cron: sched?.cron ?? null, harness, ...(phase === "idle" && waits === false ? { waits } : {}), ...(quiet === true ? { quiet } : {}) }, came))
        .catch((e) => logger.warn({ id, err: (e as Error)?.message ?? String(e) }, "세션 이동을 확인하지 못해 보류했습니다"));
    };
    // 판이 마지막 훅 응답을 받은 뒤에만 기존 세션의 실행권을 넘길 수 있다.
    //  #6827 — 훅은 사람을 붙들지 않으려고 답을 잠깐만 기다리고 끊는다. 끊긴 요청에는 finish 가 오지 않고, 이미 끊겼으면 close 도 다시 오지 않는다.
    //   종전엔 그런 보고를 버려, 방금 일을 시작한 세션을 쉬는 중으로 알았다.
    if (res.destroyed) tell(); else res.once("close", tell);
  };
  const notifyPhaseChange = async (id: string, owner: string, change: SessionPhaseChange, label: string | null, info: Omit<NotifySessionInfo, "label"> & { workDir?: string | null; kind?: string | null }, state: SessionState | undefined): Promise<void> => {
    try {
      // 브라우저 조작이 아닌 승인 요청은 대기 알림이 유일할 수 있다. 완료 배너와 완료 푸시만 거른다.
      // 상태 저장은 이미 마쳤다. 이름이 바뀐 도우미도 소유자의 기록으로 확인한다.
      const kind = phaseEventKind(change.prev, change.phase);
      if (kind === NOTIFY.DONE) {
        if (isHelperLaunch(state)) return;
        const { getLivProfile } = await import("../org/store.js");
        const profile = await getLivProfile(owner).catch(() => null);
        if (helperIdsOf(profile?.connect_helper).includes(id)) return;
        //  #6832 — AI · 예약 작업이 연 세션의 완료도 거른다(사이드바에 없는 세션이다). 확인 요청(waiting)은 그대로 간다.
        //   조회가 실패하면 알린다 — 사람이 기다리는 완료를 잃는 것보다 한 번 더 울리는 쪽이 낫다.
        const machine = await isMachineOpenedSession({ id, owner, dir: state?.dir ?? info.workDir, kind: state?.kind ?? info.kind })
          .catch((e) => { logger.warn({ err: e, id }, "위탁 세션 확인 실패 — 완료를 알린다(비치명)"); return false; });
        if (machine) return;
      }
      const account = accountRoutesActive() ? await notifyAccountOf(owner) : null;
      const name = kind
        ? await phaseNotifyName(id, owner, { label, ...info })
        : sessionNotifyName(id, label, info.savedLabel, info.title);
      const key = sessionEventKey(id, change.phase, change.at);
      publishNotify({ ws: hereSlug(), member: owner, account }, {
        type: "session", id, name,
        prev: change.prev, phase: change.phase,
        key, ts: change.at,
      });
      //  #6197 — 휴대폰 푸시. 데스크톱 스트림에 실은 **바로 그 사건**을 같은 판정(client-core streamEvent)으로 고른다 — 데스크톱에 배너가
      //   뜨는 전이에만 휴대폰도 운다. 휴대폰이 묶인 계정이 아니면 IO 없이 끝난다(src/push/dispatch.ts). 응답을 막지 않는다.
      void pushSessionPhase({ id, owner, name, prev: change.prev, phase: change.phase, key });
    } catch (e) { logger.warn({ err: e, id }, "알림 전달 실패(비치명)"); }
    //  #4180 — 리브의 답이면 「확인할 것」에도 남긴다(배너는 위 스트림이, 이력은 이것이). 판정·발췌는 그 모듈이 한다.
    try {
      const { maybeNotifyLivAnswer } = await import("../org/liv/answer-notify.js");
      await maybeNotifyLivAnswer({ sessionId: id, owner, change, dir: info.dir ?? null, label });
    } catch (e) { logger.warn({ err: e, id }, "리브 답 알림 판정 실패(비치명)"); }
  };

  app.post("/api/ui/terminal/sessions/:id/active", auth, wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (reportLocal(String(req.params.id), userOf(req), req.headers, "phase", (req.body ?? {}) as Record<string, unknown>)) { res.json({ ok: true }); return; }
    const id = req.params.id, came = Date.now();
    const raw = ((req.body ?? {}) as Record<string, unknown>).state;
    const phase = isReportedPhase(raw) ? raw : undefined;   // 모르는 값은 조용히 무시(활동 보고만) — 훅이 앞서갈 수 있다
    //  #4588 — 턴 끝(idle)의 «열린 백그라운드 작업 수». 형식이 틀리거나 없으면 null(=모른다 → 목록은 종전대로 화면을 믿는다).
    const rawBg = ((req.body ?? {}) as Record<string, unknown>).bg;
    const bg = phase === "idle" && isBgCount(rawBg) ? rawBg : null;
    //  #4695 T5 — 턴 끝의 예약(다음 깨움 epoch초 · 열린 반복 예약 수). 둘이 함께 와야 받는다 — 한쪽만이면 «모른다»(그 세션은 안 끈다).
    const body = (req.body ?? {}) as Record<string, unknown>;
    // 예약문을 받은 턴은 서버가 발급한 요청과 소유자·하네스를 다시 검사해 그 예약의 이력에만 적는다. 단계·알림·자료 등록은 여느 턴과 같다.
    const request=eventRef(body.request_ref);
    const scheduled=!!request?.startsWith("schedule.") && !!phase && !body.quiet;
    if(scheduled) {
      const {reportScheduled}=await import("../agent-runtime/dispatched-turn.js");
      await reportScheduled(String(id),idOf(userOf(req)),{request,phase:String(phase),harness:body.harness,
        attempt:eventRef(body.attempt_ref),bg,hold:body.hold===true,waits:body.waits!==false});
    }
    const schedIn = { wake: body.wake, cron: body.cron };
    const sched = phase === "idle" && isReportedSched(schedIn) ? schedIn : null;
    //  #5964 — 턴 끝을 막은 훅(기록 게이트 · 조직 Stop 훅)의 «이어 간다». busy 와 함께만 받는다 — 구 게이트웨이는 그냥 busy 로 읽는다.
    const hold = phase === "busy" && body.hold === true;
    const turnOf = (change: SessionPhaseChange | null | undefined) => ({
      phase, bg, wake: sched ? sched.wake : null, at: change?.at ?? Math.floor(Date.now() / 1000), raw: change ?? null, hold,
    });
    const me = idOf(userOf(req));
    //  코덱스는 하던 턴에 예약문이 끼어들면 그 턴의 번호(turn_ref)를 함께 보낸다. 그 턴의 끝은 앞서 받은 요청의 끝이기도 하다.
    const turnRequest = scheduled ? eventRef(body.turn_ref) : request;
    const recordTurnPhase = (): void => {
      if (scheduled && !turnRequest) return;
      void recordNotice(String(id), () => applyNotice(String(id), me, { action: "phase", phase: String(phase),
        event: scheduled ? turnRequest : eventRef(body.input_ref), request: turnRequest, attempt: eventRef(body.attempt_ref), bg, waits: body.waits !== false }));
    };
    const st = await getSessionState(id);
    //  #6123 — 박스 안에서 띄운 다른 하네스의 단계 보고(그 하네스의 턴 시작·끝)는 박스의 단계가 아니다. 받으면 일하는 박스가
    //   «대기» 로 보이거나 «작업 중» 이 엉뚱하게 남는다(sessions/nested-harness.ts 머리말). 훅이 하네스를 밝혔을 때만 가린다 —
    //   이 보고엔 대화 파일 경로가 없어, 하네스를 안 밝히는 그 전 훅의 보고는 종전대로 받는다. 아무것도 적지 않으므로 200 이다.
    //   ⚠ 주인의 보고만 여기서 가른다 — 남의 보고는 아래 두 갈래의 403 이 종전대로 막는다(/claude-uuid · /last-prompt 와 같은 순서).
    const foreign = st && st.owner === me ? foreignReportReply(st, body.harness) : null;
    if (foreign) { res.json(foreign); return; }
    // #1791 — 노드 세션도 이제 행이 있다(node_id). 그 세션의 tmux 는 노드에 있으니 아래 릴레이 분기로(여기서 로컬 tmux 를 만지면 안 된다).
    //  #2592 — 단, 셀프 노드 좌표는 좌표가 아니다(같은 tmux) → 중앙 분기로 접는다.
    const stNodeId = relayNodeId(st?.node_id, isSelfNode);
    if (st && !stNodeId) {
      if (st.owner !== me) throw new HttpError(403, "이 세션의 소유자만 보고할 수 있습니다");
      //  #5964 — «이어 간다» 는 알림 판정에만 쓴다. 저장된 단계(사이드바 · 종료 규칙)와 bg·예약은 건드리지 않는다 — 막힌 턴 끝의 idle 이
      //   그대로 남고, 이어 간 턴이 도구를 쓰면 busy 가, 끝나면 idle 이 종전대로 새긴다(리뷰 지적: hold 를 busy 로 새기면 bg·wake 를 잃는다).
      if (hold) {
        turnNotify.report(id, turnOf(null), (c) => { void notifyPhaseChange(id, me, c, st.label, { dir: st.dir }, st); });
        res.json({ ok: true });
        return;
      }
      //  #2600 T2 d6 — 그 세션의 호스트가 서 있으면 보고를 **호스트에** 맡긴다(게이트웨이 tmux 세 번 → 0, 2026-09-14 계수
      //   카나리아 10/분). 맡길 곳 판정·실패 시 직접 새기기·DB 미러는 `reportSessionActivity` 가 쥔다(불리는 함수 안에).
      const change = await reportSessionActivity(id, phase, {}, bg, sched).catch((e) => { logger.warn({ err: e, id }, "활동 시각 기록 실패(비치명)"); return null; });
      //  #4695 T5 — 새 턴이 돌기 시작했다(busy) → 끄기 전에 남겨 둔 쪽지(보내지 않은 글·답을 기다리던 질문)는 이제 지난 일이다.
      //   행에 쪽지가 있을 때만 지운다(대부분의 보고는 쪽지가 없어 DB 를 안 건드린다 — 훅은 핫패스다).
      if (phase === "busy" && st.stop_note) void clearSessionStopNote(id).catch((e) => logger.warn({ err: e, id }, "끄기 쪽지 정리 실패(비치명)"));
      // #1842 — 단계가 **바뀐** 순간 그 자리에서 앱으로 민다. 폴링이 30초 뒤에 같은 사실을 다시 발견하는 대신,
      //  "AI 를 여러 개 돌리다 끝나는 것마다 바로 받는다"가 여기서 성립한다. 구독자가 없으면 아무 일도 안 한다.
      //  이름은 desired 행의 라벨을 준다 — 종전엔 전이마다 tmux 로 @box_label 을 다시 읽었다(같은 계수 1.1/분).
      //  #5964 — 전이가 없어도 넘긴다: 백그라운드 작업이 다 끝난 idle(같은 idle 재보고)이 «끝» 이다. 무엇을 밀지는 turnNotify 가 정한다.
      turnNotify.report(id, turnOf(change), (c) => { void notifyPhaseChange(id, me, c, st.label, { dir: st.dir }, st); });   // 응답을 막지 않는다 — 훅은 핫패스다
      //  #5790 — 턴이 끝났다(idle) → 이 세션이 프로젝트 폴더에 만든 결과물을 자료로. 중앙 세션은 공유 저장소에 직접 써서
      //   업로드(=자료 등록)가 없다(노드 세션은 project-push 훅이 올린다). 판정·상한·한 번에 하나는 그 모듈이 쥔다 — 응답을 막지 않는다.
      execPhase(res, String(id), came, phase ?? "", st.harness, bg, sched, body.waits, body.quiet);
      if (phase && !body.quiet && !st.incognito && !st.read_only) recordTurnPhase();
      if (phase === "idle") void sweepSessionOutputs(st);
      res.json({ ok: true });
      return;
    }
    if (st && stNodeId && st.owner !== me) throw new HttpError(403, "이 세션의 소유자만 보고할 수 있습니다");
    // 노드 세션(#869) — 중앙 DB 에 desired-state 가 없다(노드엔 DB 가 없어 레코드를 안 만든다). 그 세션의 tmux 는
    //  멤버 PC 에 있어 게이트웨이가 직접 못 쓰므로 **소유자 확인 후 노드로 릴레이**한다(정책=게이트웨이, 실행=노드 F7).
    //  이게 없으면 노드 세션은 훅을 배선해도 영영 404 라 화면 스크래핑에 묶인다 — 하네스 보고가 중앙에서만 되면
    //  같은 세션이 어디서 도느냐에 따라 상태 품질이 갈린다.
    const ns = nodeSessionsFor(me).find((x) => x.id === id);
    // 상시 세션은 복원 표에도 노드 목록에도 없을 수 있다. 위에서 예약의 이력을 적었으므로 훅이 다시 보내지 않게 한다.
    if (!ns?.node && scheduled) { res.json({ ok: true }); return; }
    if (!ns?.node) throw new HttpError(404, "세션 상태 기록이 없습니다");   // #2592 — 좌표 없는 행 = 이 박스 세션(릴레이 대상 아님)
    if (ns.owner !== me) throw new HttpError(403, "이 세션의 소유자만 보고할 수 있습니다");
    const notifyInfo = { savedLabel: st?.label, title: ns.title, nodeId: ns.node.id, workDir: ns.dir, kind: ns.kind };
    if (hold) {   // #5964 — 위 중앙 갈래와 같다(알림 판정에만 · 노드에 새기지 않는다)
      turnNotify.report(id, turnOf(null), (c) => { void notifyPhaseChange(id, me, c, ns.label, notifyInfo, st); });
      res.json({ ok: true });
      return;
    }
    // 구 노드(caps 미선언)는 이 op 를 모른다 → 보내지 않는다. 그 노드 세션은 종전대로 자기 tmux 스크래핑으로 판정된다(무회귀).
    //  #5043 — 턴 끝의 예약 셈(sched — 다음 깨움·반복 예약)도 넘긴다. 종전엔 이 갈래만 bg 까지 넘기고 sched 를 버려, 노드 세션의 보고에
    //   예약 칸이 영영 없었다(실측 2026-10-27 맥미니 `idle 1792861612 bg=0`) — 원격 PC 하네스 종료 규칙이 claude 세션을 전부 «예약 모름» 으로
    //   읽는다. 노드는 이미 받는다(session-ops markActive — 모르는 옛 노드는 그 칸을 버린다).
    if (nodeSupports(ns.node.id, "markActive")) {
      const relay = await nodeRpc(ns.node.id, "markActive", { id, state: phase, ...(bg === null ? {} : { bg }), ...(sched ? { sched } : {}) })
        .catch((e) => { logger.warn({ err: e, id }, "노드 활동 보고 릴레이 실패(비치명)"); return null; });
      // #1842 — 노드가 돌려준 전이를 그대로 민다. 구 노드는 change 를 안 보내므로 undefined → 폴링이 커버한다(무회귀).
      const change = relayedChange(relay);   // #5964 — 모양을 다시 본다(구 노드는 change 가 없다 → null)
      //  #5964 — 위 중앙 갈래와 같다. 릴레이가 실패했으면(노드가 새기지 못했다) 알림 판정에도 넘기지 않는다 — 없는 끝을 밀지 않게.
      if (relay !== null) execPhase(res, String(id), came, phase ?? "", ns.harness || st?.harness || "", bg, sched, body.waits, body.quiet);
      if (relay !== null && phase && !body.quiet && !st?.incognito && !st?.read_only) recordTurnPhase();
      if (relay !== null) turnNotify.report(id, turnOf(change), (c) => { void notifyPhaseChange(id, me, c, ns.label, notifyInfo, st); });
    }
    res.json({ ok: true });
  }));

  // #2197 — **사람이 방금 시킨 말** 보고(work-flag 훅 UserPromptSubmit). 사이드바 세션 행 둘째 줄의 정본이다 — 종전엔 화면이
  //  대화 꼬리를 세션마다 받아 찾았고, 노드 세션은 기록이 턴 끝(Stop 캡처)에만 중앙에 올라와 '방금 친 말'이 턴이 끝나야 보였다.
  //  박스·노드 세션 모두 org_session_state 행(#1791)에 쓴다 — 노드로 릴레이하지 않는다(소비자가 중앙 목록뿐이라 중앙이 정본).
  //  owner-gated(남의 세션 오염 차단) · 본문은 서버가 다듬는다(cleanLastPrompt — 제어문자 제거·공백 접기·300자). best-effort — 훅은 fire-and-forget.
  app.post("/api/ui/terminal/sessions/:id/last-prompt", auth, wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const id = String(req.params.id ?? "");
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(id)) throw new HttpError(400, "세션 id 형식 오류");
    const source=(req.body ?? {}) as Record<string,unknown>;
    if (reportLocal(id, userOf(req), req.headers, "asked", source)) { res.json({ ok: true }); return; }
    const me = idOf(userOf(req)), request=eventRef(source.request_ref), reference=eventRef(source.input_ref), attempt=eventRef(source.attempt_ref);
    const {reportScheduled,heardOwn}=await import("../agent-runtime/dispatched-turn.js");
    if(request?.startsWith("schedule.")) {
      await reportScheduled(id,me,{request,phase:"busy",harness:source.harness,attempt});
      res.json({ok:true});
      return;
    }
    const cut = async (): Promise<boolean> => (await import("../agent-runtime/execution-watch.js")).cutBefore(id).catch(() => false);
    // 서버나 앱이 넣은 글이면 그 요청의 수신으로 적는다. 사람이 시킨 말이 아니므로 최근 지시를 바꾸지 않는다. 앱 화면에서 보낸 글은 사람이 누른 것이라 최근 지시에 둔다.
    const own = await heardOwn(id, me, source.prompt, { event: reference, request, harness: source.harness, attempt, cut: async () => !request && await cut() });
    if (own && own !== "app_call") { res.json({ ok: true }); return; }
    const prompt = cleanLastPrompt(source.prompt);
    if (!prompt) throw new HttpError(400, "prompt 가 비어 있습니다");
    const st = await getSessionState(id);
    if (!st) throw new HttpError(404, "세션 상태 기록이 없습니다");
    if (st.owner !== me) throw new HttpError(403, "이 세션의 소유자만 보고할 수 있습니다");
    //  #6123 — 박스 안에서 띄운 다른 하네스에게 준 지시(예: `codex exec "…"`)는 사람이 박스에 시킨 말이 아니다 — 사이드바 둘째 줄이
    //   그 지시로 바뀐다(sessions/nested-harness.ts 머리말). 훅이 하네스를 밝혔을 때만 가린다. 아무것도 적지 않으므로 200 이다.
    const foreign = foreignReportReply(st, ((req.body ?? {}) as Record<string, unknown>).harness);
    if (foreign) { res.json(foreign); return; }
    //  #5048 — 읽기전용·인코그니토 세션의 말은 저장하지 않는다(훅도 안 보내지만, env 가 빠진 경로의 둘째 겹). 판정은 대화 기록과 한 벌.
    if (captureMode(modeFromHeaders(req.headers), st) !== "normal") throw new HttpError(403, "읽기전용·인코그니토 세션은 지시를 기록하지 않습니다");
    await setLastPrompt(id, prompt, me);
    const kind=source.request_kind;
    if (!own) void recordNotice(id,async()=>observeInput(st,reference,false,attempt,{
      request,responseRef:eventRef(source.response_ref),kind:kind==="request" || kind==="supplement" || kind==="approval" ? kind : undefined,
      cut:!request && !kind && await cut(),
    }));
    res.json({ ok: true });
  }));

  // 세션 사용량 보고 — statusLine 훅(usage-report.mjs)이 그 세션 안에서만 얻을 수 있는 rate_limits(5시간·7일 소진율)를
  //  보고한다. rate_limits 는 **statusLine stdin 에만** 실린다(hook stdin·REST 어디에도 없음) → 이 경로가 유일 수집구다.
  //  rate limit 은 계정(로그인) 단위 quota 라 세션(:id) 이 아니라 **토큰의 계정**으로 키잉한다 — 같은 계정 아무 세션이나
  //  보고하면 그 계정의 소진율이 갱신된다. owner-gating 불필요(자기 계정 quota 를 자기 토큰으로 보고 = 스푸핑 불가).
  //  /active 와 달리 org_session_state 행에 의존하지 않는다(상시세션은 그 미러에서 제외 — sessions-infra.ts). fail-soft.
  //  #6302 — Codex 도 같은 자리로 온다: work-flag 의 코덱스 Stop 이 대화 기록의 rate_limits 를 같은 꼴로 바꿔 `harness:"codex"` 를 붙여 보낸다
  //   (usage-report.mjs reportCodexUsage). 스토어는 (계정, 하네스)로 따로 적는다 — 같은 계정의 Claude·Codex 한도가 서로를 덮지 않게.
  //   하네스를 안 밝힌 보고(Claude 상태줄 · 그 전 훅)는 claude, 받는 하네스가 아니면 무기록(usage-store usageHarness).
  app.post("/api/ui/terminal/usage", auth, wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const account = idOf(userOf(req));
    const body = (req.body ?? {}) as Record<string, unknown>;
    recordUsage(account, body.rate_limits, Date.now(), body.harness);   // 유효 창이 없으면 조용히 무기록(rate_limits 는 구독자·첫 API 응답 후에만 존재)
    res.json({ ok: true });
  }));

  // #1059 F(b) — 관리자 전용 **전 세션 메타뷰**. 뷰어 필터 없이 이 박스의 모든 중앙 세션(listSessionsRaw)을 반환한다
  //  (owner·dir·harness·lastActive·attached·agentState·projectId — 대화 내용은 없음). 운영자가 '무엇이 떠 있나'를 보고
  //  수동 회수(F(c): DELETE ?reclaim=1)의 대상을 고른다. 노드 세션은 멤버 자기 PC 라 중앙 박스 회수 범위 밖(제외 — reaper 와 동일).
  //  managed(상시)·attached·busy·waiting 는 회수해도 무의미/부적절 → 각 항목에 managed/attached/agentState 를 실어 프론트가 회수 버튼을 게이트한다.
  app.get("/api/ui/terminal/admin/sessions", auth, wrap(async (req, res) => {
    if (!userOf(req).scopes?.includes("admin")) throw new HttpError(403, "admin 권한이 필요합니다");
    res.setHeader("Cache-Control", "no-store");
    //  #2600 T2 d6 — «이 박스의 모든 중앙 세션» 은 소유가 넘어간 테넌트면 세션 호스트 스냅샷이다(listCentralSessions).
    //   CP idle(gwclient.listAllSessions)이 running 테넌트마다 60초마다 부르는 자리라, 종전엔 그때마다 게이트웨이가
    //   list-sessions + 세션마다 capture-pane 을 쳤다(2026-09-11 실측 분당 12). 필드는 호스트가 **같은 함수**
    //   (listSessionsRaw)로 만든 행 그대로라 CP 가 읽는 working·awaiting·agentState·attached·lastActive 가 같다.
    const [central, managed] = await Promise.all([
      listCentralSessions(),
      listManagedSessions().catch(() => [] as Array<{ session_id: string | null }>),
    ]);
    const managedIds = new Set(managed.map((m) => m.session_id).filter((x): x is string => !!x));
    res.json({ sessions: central.map((s) => ({ ...s, managed: managedIds.has(s.id) })) });
  }));

  // #1059 정밀 복원 — work-flag 훅이 세션 활동 시 (box-id, **claude 자신의 세션 UUID**)를 보고한다. box-id ≠ claude UUID
  //  라(claude 는 자체 UUID 생성) restore 가 --resume 에 box-id 를 주면 "검색 결과 없음"이 됐다(사용자 신고). 이 매핑으로
  //  restore 가 정확한 UUID 로 이어받는다. 한 box 안에서 branch·resume·/clear 로 UUID 가 바뀌므로 매 보고가 최신으로 덮는다(last-write-wins).
  //  owner-gated: setClaudeSessionId 가 org_session_state.owner==호출자일 때만 갱신(남의 세션 오염 차단). best-effort — 훅은 fire-and-forget.
  //  #1746 — 훅이 함께 보내는 transcript_path(그 대화 파일의 절대경로)도 받는다. 대화창이 하네스 무관하게 파일을 찾는 근거
  //  (harness-io/locate.ts — 읽을 때 소유자 뿌리 안인지 검증). 형식만 여기서 거른다(절대경로·길이·NUL 없음) — 존재·소속 판정은 읽는 쪽.
  app.post("/api/ui/terminal/sessions/:id/claude-uuid", auth, wrap(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const uuid = String(body.uuid ?? "").trim();
    // claude 세션 UUID 형식(표준 uuid 또는 안전 문자셋) — 경로/주입 방어.
    if (!uuid || uuid.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(uuid)) throw new HttpError(400, "uuid 형식 오류");
    const tp = typeof body.transcript_path === "string" ? body.transcript_path.trim() : "";
    const transcriptPath = tp && tp.length <= 1024 && !tp.includes("\0") && (tp.startsWith("/") || /^[A-Za-z]:[\\/]/.test(tp)) ? tp : null;
    // ⚠ 소유자 불일치를 **200 으로 답하지 않는다**(2026-08-18 실측) — 구 훅은 응답 본문이 아니라 HTTP 상태(`r.ok`)로
    //  성공을 판정해 dedup 플래그(`<box>.<uuid>.mapped`)를 쓴다. 그래서 종전의 `200 {ok:false}` 는 **거부를 성공으로
    //  기록**해 그 세션을 영구 무매핑으로 굳혔다(재시도 없음 → 대화창이 영영 "기록 없음"). /active 와 동형으로 403.
    //  레코드 없음은 여기서 안 막는다 — 그건 거부가 아니라 '박스 행이 없다'이고, 바로 아래 노드 경로가 받는다.
    // 보고한 대화 id 와 대화 파일 경로가 **서로 어긋나면 받지 않는다**(2026-08-18 실측 — 이 자리를 통해 살아 있는
    //  세션의 매핑이 `s7` 로 덮였다). 세션 안에서 도는 무엇이든 이 경로를 칠 수 있고 저장은 last-write-wins 라,
    //  한 번의 엉뚱한 보고가 정본을 지운다. 두 값이 같은 대화를 가리키는지는 하네스를 몰라도 볼 수 있다 —
    //  claude 는 `<uuid>.jsonl`, grok 은 `<convId>/updates.jsonl` 처럼 **id 가 경로 안에 들어 있다**.
    //  경로를 안 보낸 구 훅은 종전대로 통과(무회귀) — 그건 어긋남이 아니라 '모름'이다.
    if (transcriptPath && !transcriptPath.includes(uuid)) throw new HttpError(400, "대화 id 와 대화 파일 경로가 어긋납니다");
    const st0 = await getSessionState(req.params.id);
    //  경로를 안 보냈다면 대조할 짝이 없다 — 그 땐 **그 하네스의 대화 id 꼴**인지라도 본다(claude=UUID).
    //  둘을 합치면 "짝이 맞거나, 아니면 규약에 맞거나" 여야 통과다. 규약을 모르는 하네스(convIdOk=null)는 종전대로.
    if (!transcriptPath) {
      const io0 = st0?.harness ? harnessIo(st0.harness) : null;   // 하네스를 모르면(미러 없음) 판단 보류
      if (io0?.convIdOk && !io0.convIdOk(uuid)) throw new HttpError(400, `${io0.label} 의 대화 id 형식이 아닙니다`);
    }
    if (st0 && st0.owner !== idOf(userOf(req))) throw new HttpError(403, "이 세션의 소유자만 보고할 수 있습니다");
    //  #6123 — 박스 안에서 띄운 **다른 하네스**(Claude 박스 안의 `codex exec` 등)의 보고는 박스의 대화가 아니다(sessions/nested-harness.ts 머리말).
    //   그 하네스는 박스의 env(LIVELY_SESSION_ID·토큰)를 물려받아 이 자리를 친다. 받으면 진짜 대화의 매핑이 덮이고(last-write-wins),
    //   진짜 하네스는 (박스, 대화)당 한 번만 보고하므로 다시 덮지 않는다(실측 2026-12-12: 같은 세션이 사이드바에 두 줄 · 기록 줄의
    //   이어받기가 «이 대화는 지금 열려 있어요» 로 막힘). 위의 «id·경로 짝» 검사는 이걸 못 막는다 — Codex 경로엔 Codex id 가 들어 있다.
    //   보고한 하네스 = 훅이 밝힌 값(#6123 이후 훅) · 없으면 대화 파일 경로의 꼴(그 전 훅 — 노드의 훅이 갈리기 전에도 막는다).
    //  200과 ok:false로 미적용을 알린다. 같은 코덱스 이벤트에 복사된 훅과 코덱스 훅이 함께 돌 수 있어,
    //  훅은 ok:true일 때만 자기 하네스의 보고를 완료 처리한다(#6349).
    const foreign0 = foreignReportReply(st0, body.harness, transcriptPath);
    if (foreign0) { res.json(foreign0); return; }
    const rowOk = await setClaudeSessionId(req.params.id, uuid, idOf(userOf(req)), transcriptPath);
    // #1752 갭2 — 노드 세션의 전용 매핑(org_node_session_map): 이 uuid 가 곧 중앙 세션 기록(session_log)의 키라, 매핑이 있어야
    //  채팅창이 노드 오프라인에도 기록을 읽는다. #1791 뒤 노드 세션도 org_session_state 행이 있어 위 UPDATE 가 성공하지만,
    //  기록 열쇠는 세션 수명과 무관하게 남아야 하므로(행은 삭제·복원으로 사라진다) **둘 다** 쓴다. 행이 없는 옛 노드 세션은
    //  종전대로 매핑만. 노드 미확인(스냅샷 지연·게이트웨이 재시작 직후)이면 매핑은 다음 보고로(훅이 매 턴 다시 보고한다).
    let mapOk = false;
    {
      const nodeId = nodeOfSession(req.params.id);
      if (nodeId) mapOk = await setNodeSessionMap(req.params.id, nodeId, uuid, idOf(userOf(req)), transcriptPath).catch(() => false);
    }
    // ⚠ #2151 — 못 적었으면 **200 으로 답하지 않는다.** 구 훅은 응답 본문이 아니라 HTTP 상태(`r.ok`)만 보고
    //  1회성 dedup 플래그(`<box>.<uuid>.mapped`)를 쓴다. 종전의 `200 {ok:false}` 는 그래서 **실패를 성공으로
    //  기록**해, 그 (box, uuid) 조합을 영원히 다시 보고하지 않게 만들었다 = 그 세션은 영구 무매핑 →
    //  복원이 늘 후보 picker(2026-08-27 실측: 이 계정의 복원 가능 claude 세션 124개 중 51개가 이 상태였다).
    //  '박스 행이 없다'는 거부가 아니라 **아직 없다**이다 — 노드 세션은 게이트웨이가 create 를 릴레이한 뒤
    //  mirrorNodeSession 으로 행을 적는데, 노드의 pane 은 그보다 먼저 떠서 SessionStart 훅이 1초 안에 보고한다.
    //  그 창에 걸리면 박스 행도 노드 스냅샷도 아직 없다. 그러니 재시도 가능한 상태로 답한다 —
    //  훅이 60초 쿨다운 뒤 다음 툴 사용에 다시 보고하고, 그때는 행이 있다(/active 와 같은 규약).
    //  판정 규칙은 sessions/conv-mapping.ts 가 쥔다(#2122 의 매핑 유실 규칙과 같은 자리 — 표로 못박혀 있다).
    if (mappingReportStatus(rowOk, mapOk) !== 200) throw new HttpError(404, "이 세션의 상태 기록이 아직 없습니다 — 잠시 뒤 다시 보고하세요");
    //  #6254 — 이 대화가 박스의 옛 대화를 **백그라운드로 옮겨 이어 간 것**이라고 훅이 밝혔으면(kit/hooks/nested-run.mjs claudeContinuationOf —
    //   새 대화 파일의 derived-from 과 옛 대화 파일의 continued-in 이 맞물릴 때만 싣는다) 그 이어짐을 적는다. 기록 목록이 옛 대화에
    //   «어디로 이어졌나» 를 실어 사이드바가 두 기록을 한 줄로 접는다. 형식만 여기서 거르고, 옛 대화가 같은 주인의 것인지는 적는 쪽이 본다.
    //   best-effort — 못 적으면 옛 기록이 한 줄 더 설 뿐이다(대화 id 매핑은 위에서 이미 적혔다). 다시 보내도 같은 값이라 무해하다.
    const prevRaw = typeof body.continues === "string" ? body.continues.trim() : "";
    if (prevRaw && prevRaw !== uuid && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(prevRaw)) {
      await recordConvContinuation(req.params.id, uuid, prevRaw, idOf(userOf(req))).catch(() => false);
    }
    res.json({ ok: true });
  }));

  // #1059 — claude SessionEnd 훅이 **사용자 정상 종료**(/exit·Ctrl-D=prompt_input_exit, logout)를 보고한다. 이 표시가 찍힌
  //  세션은 tmux 에서 사라진 뒤 복원목록에서 '종료됨(대화 이어보기)'으로 뜬다(재부팅·강제kill·reaper 회수는 훅이 프로세스
  //  사망으로 못 떠 표시 없음 → '복원 가능·중단됨'). owner-gated(markSessionExited) — 남의 세션엔 못 찍는다. best-effort(fire-and-forget).
  app.post("/api/ui/terminal/sessions/:id/exited", auth, wrap(restoreSerial.wrap(sessionEditKey, async (req: express.Request, res: express.Response) => {
    res.setHeader("Cache-Control", "no-store");
    if (reportLocal(String(req.params.id), userOf(req), req.headers, "ended", (req.body ?? {}) as Record<string, unknown>)) { res.json({ ok: true }); return; }
    const reason = String(((req.body ?? {}) as Record<string, unknown>).reason ?? "").trim().slice(0, 64);
    const ok = await writeEndReport(req, client => markSessionExited(req.params.id, idOf(userOf(req)), reason, client));
    if (ok) void recordNotice(String(req.params.id), () => applyNotice(String(req.params.id), idOf(userOf(req)), { action: "cancel" }));
    res.json({ ok }); // ok=false: 그 box 의 소유자가 아니거나 desired-state 레코드 없음(무해)
  })));

  // #4783 — 하네스가 **스스로** 끝났다(세션 런처 LAUNCH_STOP_SH 의 보고 — catalog.ts). 종료코드 0 = 사람이 끝냈다(/exit·Ctrl-D·/quit —
  //  claude 뿐 아니라 종료 훅이 없는 agy·사유를 다르게 싣는 codex 도 같은 길로 잡힌다) · 0 이 아님 = 고장(기동 직후면 기동 실패).
  //  owner-gated(위 /exited 와 같다 — 그 세션 자격으로 온 요청만 그 세션의 행을 고친다) · 그 판보다 먼저 뜬 하네스의 보고는 버린다(t0).
  //  «먼저 적은 쪽이 이긴다» — tmux 를 닫은 자리(끄기·멈춤)가 이미 적었으면 이 보고는 아무것도 안 바꾼다(markSessionEnded 머리말).
  app.post("/api/ui/terminal/sessions/:id/ended", auth, wrap(restoreSerial.wrap(sessionEditKey, async (req: express.Request, res: express.Response) => {
    res.setHeader("Cache-Control", "no-store");
    const v = harnessEndVerdict(req.body);
    if (!v) { res.json({ ok: false }); return; }   // 모양이 틀리거나 신호로 닫힌 판(129) — 보고를 사유로 읽지 않는다(실패가 아니다)
    //  기동 실패(launch_fail)는 **임시 사유**다 — 셸이 남아 사람이 하네스를 다시 띄우면 판이 이어진다(SessionEndNote.prov 머리말).
    const ok = await writeEndReport(req, client => markSessionEnded(req.params.id,
      { why: v.why, code: v.code, ...(v.prov ? { prov: true } : {}) }, { owner: idOf(userOf(req)), t0: v.t0 }, undefined, client));
    if (ok && !v.prov) void recordNotice(String(req.params.id), () =>
      applyNotice(String(req.params.id), idOf(userOf(req)), { action: v.code === 0 ? "cancel" : "failed" }));
    res.json({ ok });   // ok=false: 남의 세션 · 행 없음 · 이미 적힘 · 옛 판의 보고(전부 무해)
  })));
}
