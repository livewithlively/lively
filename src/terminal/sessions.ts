// 중앙 박스 — tmux 세션 매니저(목록·생성·수정·삭제·초대·입장 판정). terminal-sessions.ts 분할(#1313 R15).
// 모든 tmux 호출은 execFile argv(셸 미경유) — 인젝션 차단. 세션은 box-<userSlug>-* 네임스페이스.
// 메타는 **두 축**이다: desired(누가·무슨 하네스·어디서·누구에게 — DB org_session_state) / observed(붙어 있나·
//  지금 뭘 돌리나 — tmux). 읽기는 session-desired.resolveDesired 가 단일 창구이고 **DB 가 기본, tmux 가 폴백**이다.
//  쓰기는 아직 양쪽에 한다(tmux @box_* + DB upsert) — 폴백이 살아 있어야 자가호스팅 업그레이드가 안 깨진다.
// 접근 모델: 소유자 + 초대된 멤버(invites). 기본 비공개(초대 없음 = 소유자만). 공개/팀 개념 없음.
import { SESSION_KIND_ENV } from "../sessions/session-kind.js";
import fsp from "node:fs/promises";
import crypto from "node:crypto";
import type { LivelyUser } from "../context.js";
import { stampForNew } from "./legacy-chat-session.js";
import { HttpError } from "../http-error.js";
import { dirToProjectFolder } from "../project/project-fs.js";
import { hiddenProjects, type HiddenProjects } from "../v6/visibility.js";
import { markExecutionSessionApplied, setExecutionSessionProject } from "../v6/execution-session-store.js";
import { listMembers } from "../org/store/members.js";
import { getRuntimeConfig, getCollectSessionPolicy } from "../org/store/runtime-config.js";   // #2165 — 배럴(org/store.js) 대신 좁은 모듈: 배럴을 타면 커넥터·수집기·토큰소스가 통째로 노드 번들에 실린다
// 공유 빌드 캐시(#813 T3) — 세션이 의존성을 워크트리마다 새로 받지 않게 박스 전역 캐시를 가리킨다.
import { sessionCacheEnv } from "../ops/build-cache.js";
import { effectiveStoragePolicy, diskThresholds } from "../org/policies/storage-policy.js";
import { loadStoragePolicy } from "../org/policies/runtime-loaders.js"; // #1313 R46 — 인라인 람다 복붙 제거(로더 정의 단일화)
// 디스크 가드(#813 T5) — 세션은 워크트리·의존성으로 디스크를 크게 먹는다. 꽉 찬 뒤엔 DB 가 죽어 복구가 수동이라,
//  차기 **전에** 신규 세션을 막는다(기존 세션·읽기는 안 막는다).
import { assertDiskWritable } from "../ops/disk-guard.js";
import { orgTimezone } from "../org/timezone.js"; // #778 pane TZ = 조직 시간대
import { SESSION_ID_RE } from "../org/auth/agent-identity.js"; // #852 세션 id 형식 — 게이트웨이 헤더 판정과 같은 자
import { takeNativeSeat } from "./local-seats.js";   // #6705 — 옮겨 온 세션이 쓰는 자리 예약
import { wrapAsMember, memberExecConfigured, memberSlug, resolveMemberOsUser, SCOPE_WITHOUT_CAPS, type CgroupLimit } from "./terminal-isolation.js";
import { sessionMaxFileEnvArgs } from "./session-file-limit.js";
import { tmuxInSessionContainer, sessionEnsureArgv, sessionPaneArgv, ensureSessionContainerViaRelay, seatFailure } from "./session-tmux.js";   // #2545 — 새 세션은 자기 세션 컨테이너 안 tmux(3단계)
import { launchWithSecrets } from "./session-secret-launch.js";   // #6811
import { collectPaneArgv, isCollectRunDir } from "./collect-run-pane.js";   // #4213 T11 — 수집 실행 세션(판 = 러너 하나 · 작은 크기)
import { onNode } from "../exec-topology.js";   // #2599 T2 — 「노드 프로세스인가」의 단일 출처
import { effectiveSessionMemoryPolicy, effectiveCollectSessionPolicy } from "../sessions/session-memory-policy.js"; // #1059 D — per-session cgroup 메모리 캡 · #4213 T11 수집 세션 크기
import { upsertSessionState, updateSessionStateMeta, deleteSessionState, touchSessionBusy, listSessionStatesForDisplay, getSessionState, setClaudeSessionId, reviveSessionState, markSessionEnded, revertSessionEnded, sessionEndForRestore, restoreSessionEndNote, type SessionState, type SessionStateInput } from "../sessions/session-state.js"; // #1059 E — 세션 desired-state DB 미러(재부팅 복원) · #3891 복원 대화 선기록 · #4694 같은 id 복원 · #4783 끝난 사유
import { endNoteForRow, lastResultSeenFrom, LAST_RESULT_SEEN_FMT, type SessionEndInput } from "../sessions/session-end.js";   // #4783 — 이 판이 왜 끝났나
import { memberMkdir, memberRm, memberWriteFile, memberWriteSecretFile, memberShOut, execAt, type ExecAt } from "./terminal-member-fs.js";
import os from "node:os";
import path from "node:path";
import { MEMBER_HOME_BASE } from "./terminal-transcript.js";
import { ensureFolderTrusted, ensureClaudeOnboarded, TRUST_PLANS, type TrustIo } from "./harness-trust.js";
import { ensureCodexUpdateCheckOff } from "./codex-update-check.js";   // #4135 후속 — 시작 «Update available» 창이 codex 를 죽이던 것
import { menuIsFresh, resumeModelArg, tellsGone, type ModelMenu } from "./harness-models.js";
import { checkModel, settleModel, type ModelPick } from "./launch-model.js";   // #6830
import { askModelMenu, canAskModels, knownMenu, menuAtSeat, type ModelSeat } from "./member-model-menus.js";   // #5962 — 이 자리의 모델 목록
import { ensureCodexHooksTrusted, nativeHooksList } from "./codex-hook-trust-apply.js";   // #4135 후속 — «Hooks need review» 를 미리 지운다   // #1631·#2478 — 첫 실행 «폴더 신뢰» 물음이 첫 지시를 삼키던 것
import { autoTrustWorkspace } from "./session-create-guards.js";
import { ensureGitHome } from "../org/credentials/git-credential-materialize.js";
import { gatewayCapability, type SessionCarry } from "../sessions/gateway-capabilities.js";   // #2165 — DB 를 타는 자격 주입은 게이트웨이 능력이다
import { sessionTokenFilePath } from "./session-token-file.js";
import { supportsSessionIsolation } from "../agent-runtime/session-asset-plan.js";
import { sessionHarnessHome, sessionHomeLaunch, hookReportId, bindSessionHomeExit, openSessionHome, closeSessionHome, expireMissingSessionHomes, sessionHomeRefArgv, type SessionHomeRecovery } from "./session-harness-home.js";
import { memberAiConnectorsBlocked } from "./claude-ai-connectors-policy.js";   // #4427 · #6302 — 판(claude·codex)·대화 런타임 한 벌 판정
// #1780 D3·D4 — 앱 세션: 앱 토큰 발급 + 세션 폴더에 앱 홈·앱 하네스 자산 물질화.
import { appPluginArgs, writeAppHome, materializePreparedAppAssets, directFsWriter, type AppFsWriter } from "../apps/session-assets.js";
//  #2165 — DB 를 타는 둘(mintAppToken·materializeAppAssets)은 게이트웨이 능력이다. 노드는 게이트웨이가
//   미리 발급·추출해 실어 보낸 것(input.appSession)을 쓰므로 이 경로에 오지 않는다.
import { gatewayUrl } from "../gateway-url.js";
import { resolveWinLaunchArgv, winLaunchFs } from "./win-launch.js";
import { roots, sharedRoot, tenantSlug, HARNESSES, TMUX_BIN, isPsmuxBin, AUTO_MODE_FLAG, PANE_LOCALE, RESUME_ID_RE, modeEnvArgs, themeEnvArgs, harnessSettingsArgv, harnessThemeEnvArgs, harnessStateEnvArgs, harnessLaunchArgv, seatArgv, harnessLoginArgv, paneLaunchArgv, launchReportsEnd, type SessionInfo, type CreateInput } from "./catalog.js";
import { harnessIo, type ScreenRun } from "./harness-io/adapter.js";   // #4135 — 이 하네스의 화면 판정(확인 필요) · #4502 실행 상태
import { tmux, tmuxQuiet, tmuxBatch, tmuxBatchQuiet, codexPaneScrollbackOption, getOpt, recentSessionList, askSessionList, getLastBusy, setLastBusy, lastBusyFor, sessionDir, encodeOptJson, decodeOptJson, isSessionGoneError, localServerAbsentVerdict, tmuxViaRelay, isNoTmuxServer, tmuxCliEnv, TMUX_LOCAL_TIMEOUT_MS } from "./tmux-exec.js";
import { muxGenerationsActive, killEmptyMuxServers } from "./mux-generations.js";   // #4931 — 노드 tmux 세대
import { sessionActivityTitle, scrapePane, screenRunEffects, screenReadPlan, resolveAgentPhase, observeAgentRun, harnessReportsBusy, parseReportedPhase, backgroundHolds } from "./phase.js";
import { sessionMetaCmds, sessionWindowCmds, metaHealCmds, needsMetaHeal, makeMetaHealGate } from "./session-meta-heal.js";   // #3892 — 표식 한 벌 + 표식 없는 세션 되채우기
import { ownerId, resolveRootPath, ensureMemberOsUser, profileConfigDir, mintSessionHookToken, mintSessionMcpToken, retireSessionTokens } from "./profiles.js";
import { ensureMemberKitSeeded, sessionKitReady } from "./member-kit-seed.js";
import { memberAiEnv, memberHomes, prepareMemberHomes } from "../node/member-ai.js";
import { ensureProfileKitWired, ensureCodexHomeKitWired } from "./profile-kit-seed.js";   // #4135 · #6053 — 설정 dir 은 mkdir 만으론 빈 껍데기다
import { adoptHostCodexRollout, codexLastUse } from "./session-fork-copy.js";   // #6053 — 구성원 홈으로 옮기기 전의 codex 대화 · #6830 — 이어 열 대화의 마지막 모델
import { logger } from "../log.js";
import { canSeeSession } from "./write-cap.js";
import { loadDesiredMap, loadDesiredOne, resolveDesired, resolveSessionDir } from "../sessions/session-desired.js";
import { shouldFallbackToDesired, unobservedSessionInfo } from "./session-unobserved.js";   // #2544 — 중계가 «못 봤을 때» 목록의 정본은 DB(tmux 는 관측)
import { sessionNameFromPrompt } from "./session-name.js";
import { type LabelSource, canRelabel, openingLabelSource, SESSION_LABEL_SOURCE_ENV } from "../sessions/session-label-source.js";   // #1979 — 세션 이름 걸쇠

import { sessionPrefix, acceptPreissuedId } from "./session-id.js";   // #4135 — id 모양은 리프 한 자리(게이트웨이 preissue 와 같은 규칙)
export { sessionPrefix };
const ID_RE = SESSION_ID_RE;   // 세션 id 형식의 단일 진실원천 — 게이트웨이가 헤더로 받은 세션도 같은 자로 잰다(#852)
const SAFE_VALUE_RE = /^[A-Za-z0-9][A-Za-z0-9._\-:/]*$/;
const cleanLabel = (s: string): string => (s || "").replace(/[\t\n\r]/g, " ").trim().slice(0, 80);
const SESSION_HOME_SUBDIR = "sessions"; // 앱 자격·하네스 자산용 private home. cwd와 프로젝트 소속을 표현하지 않는다.

// @box_invites → 멤버 id 배열. 깨진 값·구버전 메타는 빈 배열(=비공개로 안전 폴백).
//  값 표현은 decodeOptJson 이 흡수한다(신=base64 · 구=평문 JSON — #1541 psmux 따옴표 소실 대응).
function parseInvites(raw: string): string[] {
  const a = decodeOptJson<unknown>(raw, []);
  return Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : [];
}
// 초대 멤버 검증 — 실제 구성원 id 만, 소유자 제외, 중복 제거(위조·중복 초대 차단).
async function validInvites(ids: unknown, ownerUid: string): Promise<string[]> {
  if (!Array.isArray(ids)) return [];
  const valid = new Set((await listMembers().catch(() => [])).map((m) => m.id));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of ids) if (typeof x === "string" && x !== ownerUid && valid.has(x) && !seen.has(x)) { seen.add(x); out.push(x); }
  return out;
}

export async function listSessions(user: LivelyUser, opts?: { strict?: boolean }): Promise<SessionInfo[]> {
  return collectSessions(ownerId(user), opts?.strict === true);
}

/**
 * 목록이 «관측에 없는 갓 만든 세션» 을 «중단됨» 으로 읽지 않는 창 (#4065, 2026-09-17).
 *
 * ── 왜 필요한가 ─────────────────────────────────────────────────────────────
 * 새 경로의 생성 순서는 **DB 행이 맨 먼저**다(`createSession` ① 행 → ② 컨테이너 → ③ 홈 → ④ tmux). 그리고 매니지드에서
 *  목록의 라이브 절반은 세션 호스트 스냅샷인데, 그 노드에 그 테넌트 호스트가 아직 없으면 스냅샷에 안 잡힌다.
 *  그 사이 목록은 이 세션을 «중단됨(restorable)» 으로 냈고, 화면은 대화창으로 열렸다 — 실측 2026-09-17: 새 노드의
 *  첫 세션 셋이 11초·18초·24.5초 동안 그랬다(lvly-cloud 쪽은 호스트를 배치 즉시 세우도록 고쳤다 — 그래도 생성 중
 *  0~3초 창은 남는다).
 *
 * ── 왜 90초인가 ─────────────────────────────────────────────────────────────
 * 호스트가 늦게 서는 최악(스캔 30초 + 코드 대기 한 주기 30초 + 계정 생성 수 초 + 스냅샷 3초)이 70초 남짓이고,
 *  첫 지시 주입기도 90초를 기다린다. 넘기면 종전대로 정직하게 «중단됨» 이라고 말한다.
 *  노드 세션 메타의 기동 창(`session-meta.NODE_STARTUP_GRACE_MS` 20초)과 같은 부류지만 기다리는 대상이 다르다
 *  (저건 노드의 mux 기동, 이건 매니지드 세션 호스트 기동).
 */
export const SESSION_STARTING_GRACE_MS = 90_000;

/**
 * 이 desired 행이 **아직 뜨는 중**일 수 있나 (#4065, 순수) — 목록이 «중단됨» 대신 «시작 중» 으로 낼 행인가.
 *
 *  · 사람이 끝냈거나(exited_at) 끝난 사유가 적힌 행(exit_reason — OOM 등)은 이미 끝난 사실이 있다 → 아니다.
 *  · 노드 스냅샷에서 **발견한** 행(#2022)은 게이트웨이가 만든 세션이 아니다 → 아니다.
 *  · 만든 시각을 모르면 아니다(종전 판정 그대로).
 *  · 시계가 어긋나 조금 미래인 행은 갓 만든 것으로 본다. 유예보다 먼 미래는 이상값이라 종전대로 둔다.
 *  · 유예가 0·음수·NaN 이면 아래 두 비교가 함께 참일 수 없어 언제나 거짓이다(= 유예 없음).
 */
export function isStartingDesiredRow(
  s: Pick<SessionState, "created" | "exited_at" | "exit_reason" | "discovered">,
  nowMs: number,
  graceMs: number,
): boolean {
  if (s.exited_at || s.exit_reason || s.discovered) return false;
  if (s.created == null) return false;
  const ageMs = nowMs - Number(s.created) * 1000;
  if (!Number.isFinite(ageMs)) return false;
  return ageMs < graceMs && ageMs > -graceMs;
}

export interface RestorableListOpts {
  /**
   * #4065 — 만든 지 이만큼(ms)이 안 된 행은 «중단됨» 대신 **«시작 중»(살아 있는 행)** 으로 낸다. 0·미지정 = 종전.
   *  ⚠ 목록 화면(AI 세션 탭·프로젝트 세션 목록)만 켠다. «지난 세션» 을 판정하는 호출자(휴지통 묶음 등)는 켜지 않는다 —
   *   켜면 도는 세션을 지난 세션으로 셀 수 없게 된다(그 반대 방향의 오답).
   */
  startingGraceMs?: number;
  /** 시험용 시계(ms). */
  nowMs?: number;
}

// 복원 가능(restorable) 세션(#1059 E) — DB desired-state 에는 있으나 지금 tmux 에 **없는** 이 사용자 소유 세션.
//  = 재부팅으로 tmux 서버가 죽었거나 F(reaper)가 회수한 세션. 라이브 목록(liveIds)에 있는 건 제외(tmux 우선 — 이중표기 방지).
//  호출자(routes.ts GET /terminal/sessions)가 라이브 tmux + 노드 세션에 이걸 병합한다(노드 병합과 같은 패턴).
//  ⚠ owner-scoped: 소유자만 자기 restorable 세션을 본다(초대·프로젝트 공유 복원목록은 후속 — 재부팅 생존의 핵심은 owner).
//  DB 다운/오류면 빈 배열(복원목록은 최적화지 필수 기능이 아니다 — 라이브 세션 표시를 막지 않는다).
//  #4065 — `opts.startingGraceMs` 를 주면 갓 만든 행은 «시작 중» 행으로 나간다(`isStartingDesiredRow`).
export async function listRestorableSessions(user: LivelyUser, liveIds: Set<string>, opts: RestorableListOpts = {}): Promise<SessionInfo[]> {
  const me = ownerId(user);
  if (!me) return [];
  // ⚠ 가시성은 **라이브 세션과 같은 규칙**이어야 한다 — 프로젝트 폴더 세션은 로그인한 전원(#452), 개인 세션은
  //  소유자·초대자. 종전엔 내 것만(listSessionStatesForOwner) 돌려줘서, 회수·재부팅으로 tmux 에서 사라진 순간
  //  **남의 프로젝트 세션이 목록에서 통째로 없어졌다** — 2026-07-28 실측: F 를 켜자 마이크의 프로젝트 714 세션이
  //  다른 팀원 화면에서 사라져 '삭제된 줄' 알았다(데이터는 그대로 있었다). 라이브일 때 보이던 게 회수되면
  //  안 보이는 건 그 자체로 버그다.
  let states;
  try { states = await listSessionStatesForDisplay(); } catch { return []; }
  // 라이브 목록과 **같은 재료**로 판정한다(#1291) — 여기서 hidden 을 안 넘기면 죽은 세션만 공개범위를 안 타서,
  //  잠긴 프로젝트의 세션이 회수되는 순간 전원에게 다시 보이게 된다(이 목록은 라이브 목록과 한 응답에 합쳐진다).
  let hidden: HiddenProjects | undefined;
  let hiddenUnknown = false;
  try { hidden = await hiddenProjects(me); }
  catch { hiddenUnknown = true; }
  const out: SessionInfo[] = [];
  const nowMs = opts.nowMs ?? Date.now();
  const graceMs = opts.startingGraceMs ?? 0;
  for (const s of states) {
    if (liveIds.has(s.id)) continue; // tmux 에 살아있음 → 라이브가 SoT
    // 라이브(collectSessions)와 동일 술어: 프로젝트 폴더가 아니고, 내 것도 아니고, 초대도 안 됐으면 안 보인다.
    if (hiddenUnknown && dirToProjectFolder(s.dir || "")) continue;   // 판정 불가 → 프로젝트 세션은 감춘다
    if (!canSeeSession(s, me, hidden)) continue;
    //  #4065 — 갓 만든 세션은 관측에 아직 안 잡혔을 뿐이다. «중단됨» 이라 부르지 않고 살아 있는 행으로 낸다
    //   (복원 약속 없음 · 상태는 «대기 중»). 화면은 이 행에 터미널을 붙인다 — 대화창으로 떨어지지 않는다.
    const starting = isStartingDesiredRow(s, nowMs, graceMs);
    out.push({
      id: s.id, label: s.label || s.id, harness: s.harness || "shell", dir: s.dir || "",
      autoApprove: s.auto_approve, owner: s.owner, owned: s.owner === me,
      created: s.created || 0, attached: false, invites: [...s.invites], flags: { ...s.flags },   // 행은 여러 요청이 함께 쓴다(#6887)
      projectId: s.project_id || 0, appId: s.app_id || undefined,
      agentState: "offline", title: "",
      lastActive: s.last_busy || undefined,
      // #2022 — 게이트웨이가 노드 스냅샷에서 **발견한** 행은 workspace 좌표를 모른다 → 되살릴 수 없다.
      //  여기서 true 로 내보내면 화면이 "열면 되살아난다"(#1820)고 약속한 뒤 409 를 받는다. 약속을 하지 않는다.
      restorable: !(s.discovered && !s.root_key),
      //  #4065 — 시작 중이면 위 두 칸(죽은 행의 모양)을 **덮는다**: 복원 약속 없음 · 상태 «대기 중».
      //   발견 행은 `isStartingDesiredRow` 가 이미 걸러서 위 #2022 판정과 부딪히지 않는다.
      ...(starting ? { agentState: "idle" as const, restorable: false, starting: true } : {}),
      discovered: !!s.discovered,
      exitedByUser: !!s.exited_at, // #1059 — 사용자 정상 종료 표시가 찍혔으면 '종료됨', 아니면 '복원 가능(중단됨)'.
      // #1251 — 사용자 종료가 아닌데 사유가 'oom' 이면 earlyoom 이 죽인 것. 둘이 겹치면 사용자 종료가 이긴다(더 확실한 사실).
      oomKilled: !s.exited_at && s.exit_reason === "oom",
      claudeSessionId: s.claude_session_id || undefined,   // #1719 — 죽은 세션도 대화 uuid 를 알면 기록을 잇는다
      //  #4695 T5 — 하네스를 끄기 전에 남긴 쪽지(보내지 않은 글·답을 기다리던 질문). 대화창이 입력칸·질문으로 되돌린다.
      //   시작 중인 행(아래 starting)엔 싣지 않는다 — 그건 끈 세션이 아니라 갓 만든 세션이다.
      //   **주인에게만** 싣는다 — 보내지 않은 글은 주인만의 것이다. 초대받은 사람·프로젝트 동료도 이 행을 받지만(가시성), 화면이 되돌리는 것도
      //   주인뿐이라(canRevive) 그 사람들에게 실을 까닭이 없다(격리 리뷰 — 목록 응답만 열어도 남이 쓰다 만 글이 보였다).
      ...(s.stop_note && !starting && s.owner === me ? { stopNote: s.stop_note } : {}),
      //  #4783 — 이 판이 왜 끝났나. 시작 중인 행엔 싣지 않는다(끝난 판이 아니다). 남에게도 싣는다 — 사유는 사적인 글이 아니고,
      //   초대받은 사람·프로젝트 동료의 화면도 «지난 세션 / 끄기 직전 모습 / 오류» 를 같은 규칙으로 그려야 한다.
      ...(!starting && endNoteForRow(s.end_note) ? { endNote: endNoteForRow(s.end_note) } : {}),
      //  #4783 후속 — 마지막 관측 실행 상태. endNote 가 비어도 화면이 «꺼질 때 무슨 상태였나» 를 그린다(working 끊김=고장 · asking=확인 필요).
      ...(!starting && s.last_run_state ? { lastRun: { at: s.last_run_state.at, run: s.last_run_state.run } } : {}),
      // #1791 — 노드 세션의 desired-state. 여기선 id 만 안다(이 모듈은 노드 에이전트 번들에도 들어가 node/registry 를
      //  import 할 수 없다) — 이름·온라인 여부는 routes 가 레지스트리로 보강한다(decorateNodeRows). 프론트는 이 값으로 &node= 를 릴레이.
      ...(s.node_id ? { node: { id: s.node_id, name: s.node_id, online: false } } : {}),
    });
  }
  return out;
}

// 노드 에이전트용(#869) — 뷰어 필터 없이 이 호스트의 전 box-* 세션+메타를 반환한다. 가시성 판정(정책)은
//  게이트웨이가 소유하므로(F7 정책/실행 분리) 노드는 원자료만 상태 push 하고, 게이트웨이가 뷰어별로 거른다.
//  게이트웨이 로컬 경로에선 쓰지 말 것 — listSessions(user)가 정문.
/**
 * @param strict listSessions 와 같은 의미 — **tmux 를 못 본 것**을 삼키지 않고 throw 한다.
 *  "없음"과 "모름"을 구분해야 하는 읽기(예: 중복 세션 수 보고)는 반드시 strict 여야 한다.
 * @param recent 조금 전(5초 안)에 읽은 목록이어도 된다 — 정비가 «할 일이 있나» 를 거를 때만 준다(tmux-exec.recentSessionList 머리말).
 */
export async function listSessionsRaw(opts?: { strict?: boolean; recent?: boolean }): Promise<SessionInfo[]> {
  return collectSessions(null, opts?.strict === true, opts?.recent === true);
}

// 빈 tmux 서버 정리(#869 노드 자가치유) — 세션이 0개면 서버를 죽인다. 노드 데몬(launchd/systemd)이 과거 최소 PATH 로
//  띄운 tmux 서버가 남아 있으면 새 세션 pane 이 harness(claude 등)를 못 찾아 즉사한다(tmux 는 서버 프로세스의 PATH 로만
//  명령을 해석 — set-environment/-e 로 안 고쳐진다, 실측). 빈 서버를 죽여 다음 new-session 이 데몬의 현재 PATH(로그인 PATH
//  baked)로 새 서버를 띄우게 한다. 세션이 있으면 보존(무손실 — 데몬 재시작 간 세션 지속 불변식).
//  ⚠ '비었다'는 **tmux 가 답해서 세션이 하나도 없다고 말할 때만** 참이다(#1251 의 `ok` 교리와 같다):
//   ① 조회 실패(타임아웃·과부하·서버 없음)는 0개가 아니다 — 종전 collectSessions 폴백은 실패를 빈 배열로 접어
//      `kill-server` 로 이어졌다. 그 판정이 틀리면 **살아있는 세션이 전부 죽는다**(kill-server 는 그 서버의 모든 세션 종료).
//      실패면 죽일 것도 못 본 것이니 그냥 돌아간다 — 서버가 정말 없으면 다음 new-session 이 어차피 새 서버를 띄운다.
//   ② box-* 만이 아니라 **어떤 세션이든** 있으면 빈 서버가 아니다. 사용자의 개인 tmux 세션이 같은 서버에 있으면
//      그건 무손실이 아니고, Windows psmux 는 소켓 격리가 없어 kill-server 가 곧 'PC 의 모든 세션 종료'다
//      (2026-08-18 실측 — 테스트 한 줄의 kill-server 로 그 PC 의 라이블리 세션 5개가 한 번에 죽었다).
// isNoTmuxServer 는 tmux-exec.ts 로 내렸다(#2544 — 목록 폴백도 같은 자로 잰다). 호출부를 위해 그대로 재수출한다.
export { isNoTmuxServer } from "./tmux-exec.js";

export async function killEmptyTmuxServer(): Promise<void> {
  //  #4931 — 노드 tmux 세대가 켜져 있으면 **전용 세대만** 본다. 기본 소켓은 이제 사람의 개인 tmux 이거나 같은 박스의
  //   다른 게이트웨이 서버일 수 있어(맥미니 실측: 노드·olddev·개인 세션이 한 서버) 그 서버를 죽이면 남의 세션이 끝난다.
  if (muxGenerationsActive()) {
    const killed = await killEmptyMuxServers({ timeoutMs: TMUX_LOCAL_TIMEOUT_MS, env: tmuxCliEnv() });
    if (killed.length) logger.info({ killed }, "빈 tmux 세대 서버 정리(세션 0 확답) — 다음 새 세션이 이 데몬의 env 로 서버를 다시 띄운다");
    return;
  }
  let raw: string;
  try { raw = await tmux(["list-sessions", "-F", "#{session_name}"]); }
  catch (e) {   // 못 봤다 ≠ 비었다
    // 서버가 없는 건 정상(부팅 직후 대부분) — 조용히. 그 밖의 실패(타임아웃·과부하)는 '왜 자가치유가 안 됐나'의 단서라 남긴다.
    if (!isNoTmuxServer(e)) console.warn(`[terminal] 빈 tmux 서버 판정 보류 — list-sessions 실패(죽이지 않는다): ${(e as Error)?.message}`);
    return;
  }
  if (raw.split("\n").some((line) => line.trim() !== "")) return;   // 무엇이든 살아 있으면 보존
  await tmuxQuiet(["kill-server"]);
}

// 라이브 세션 id 만(#2544 세션 장부용 — 브로커가 게이트웨이에 «지금 tmux 에 무엇이 있나» 를 묻는다).
//  메타·desired 해소·capture-pane 스크래핑 없이 tmux 한 번이다(장부는 폴링 경로라 collectSessions 를 태우면 비싸다).
//  «없다» 와 «못 봤다» 의 규약은 collectSessions 와 같다: 서버 부재는 빈 배열(세션 0 확답), 그 외 실패는 strict 면 throw.
export async function listLiveSessionIds(opts?: { strict?: boolean }): Promise<string[]> {
  let raw: string;
  try { raw = await tmux(["list-sessions", "-F", "#{session_name}"]); }
  catch (e) {
    if (opts?.strict && !isNoTmuxServer(e)) throw e;   // 못 봤다 — 장부는 이걸 observed:false 로 옮긴다
    if (isNoTmuxServer(e)) void expireMissingSessionHomes(tenantSlug() || "primary", new Set());
    return [];
  }
  const names = raw.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("box-"));
  void expireMissingSessionHomes(tenantSlug() || "primary", new Set(names));
  return names;
}

// #3892 — 표식 되채우기의 세션당 쿨다운(프로세스 수명). 목록 폴링은 뷰어 수만큼 돌므로 폴링마다 보내지 않는다.
//  ⚠ 한 벌이다 — 게이트웨이 목록(아래 collectSessions)과 세션 호스트 스냅샷 정비(sessions/session-meta-heal-sweep.ts)가
//   같은 세션을 같은 창에 두 번 고치지 않게, 보내는 자리는 `healSessionMeta` 하나로 모았다.
const metaHealGate = makeMetaHealGate();

/**
 * 표식(@box_*)이 빈 채 살아 있는 세션을 **DB desired 행으로 되채운다** — 보내면 참(쿨다운에 걸리면 거짓).
 *  응답을 막지 않는다(삼키는 묶음 · 떼어 보냄). 무엇을 박나·언제 박나는 session-meta-heal.ts 가 정한다.
 * @param via 누가 찾았나 — `list`(게이트웨이 목록) · `snapshot`(세션 호스트 스냅샷 정비). 로그로 갈래를 가른다.
 */
export function healSessionMeta(id: string, row: SessionState, via: "list" | "snapshot"): boolean {
  if (!metaHealGate(id, Date.now())) return false;
  logger.warn({ id, via }, "표식(@box_*)이 빈 라이브 세션 — DB desired 행으로 되채운다(#3892: 생성이 판과 표식 사이에서 끊긴 세션)");
  void tmuxBatchQuiet(metaHealCmds(id, row));
  return true;
}

// 마지막 작업 시각을 지금으로 — 프로세스 값은 매번, tmux·DB 영속은 30초 스로틀(폴링마다 쓰지 않는다).
//  두 자리가 부른다: 1차 패스의 스피너·셸 실행 관측, 2차 패스의 «턴이 도는 화면»(#4502).
function markBusyNow(name: string, persisted: number, nowSec: number): void {
  setLastBusy(name, nowSec);
  if (nowSec - persisted >= 30) {
    void tmuxQuiet(["set-option", "-t", name, "@box_last_busy", String(nowSec)]);
    void touchSessionBusy(name, nowSec).catch(() => { /* 비치명 — desired-state 없음(구 세션·노드)·DB 다운 */ }); // #1059 E — restorable 카드 시간표시 미러(같은 스로틀)
  }
}

// me=null 이면 필터 없이 전부(owned=false 고정 — 뷰어별 owned 는 소비자가 재계산).
/**
 * @param strict true 면 **tmux 를 못 본 것**(서버 없음이 아닌 실패)을 삼키지 않고 throw 한다.
 *  기본(false)은 종전 동작 — 화면 목록은 빈 목록으로 떨어지는 편이 낫다. 반면 "없으면 만든다" 류의
 *  **파괴적/생성적 결정**을 내리는 호출부는 반드시 strict 여야 한다(모르는 상태를 '없음'으로 읽으면 안 된다).
 */
async function collectSessions(me: string | null, strict = false, recent = false): Promise<SessionInfo[]> {
  let out = "";
  try { out = await (recent ? recentSessionList() : askSessionList()); }
  catch (e) {
    if (strict && !isNoTmuxServer(e)) throw e;   // 못 봤다 — 호출부가 '없음'으로 오해하면 안 된다
    // #2544 (2단계) — 매니지드 중계가 «못 봤다»(비확답: 브로커 재접속 창·허브 503·타임아웃)면 빈 목록이 아니라
    //  DB desired 행을 «관측 못 함»(observed:false) 으로 내보낸다. 빈 목록으로 접으면 호출부가 DB 행 전부를
    //  «복원 가능(중단됨)» 으로 그려 살아 있는 세션이 그 폴링 한 번에 죽은 것처럼 보인다(session-unobserved 머리말).
    //  «없다»(서버 부재 확답)와 셀프호스팅은 종전 그대로 빈 목록이다.
    if (shouldFallbackToDesired(e, tmuxViaRelay())) return desiredFallbackSessions(me, e);
    if (isNoTmuxServer(e)) void expireMissingSessionHomes(tenantSlug() || "primary", new Set());
    return [];
  }
  // 가려진 프로젝트 집합을 **한 번** 조회(#1291) — 세션 수와 무관하게 쿼리 1회, 15초 캐시.
  //  조회조차 실패하면(DB 다운) 프로젝트 세션을 통째로 감춘다(fail-closed): 개인 세션은 tmux 만으로 판정되므로 그대로 뜬다.
  let hidden: HiddenProjects | undefined;
  let hiddenUnknown = false;
  if (me !== null) {
    try { hidden = await hiddenProjects(me); }
    catch (e) { hiddenUnknown = true; console.warn(`[visibility] 프로젝트 공개범위 판정 실패 — 프로젝트 세션을 숨깁니다: ${(e as Error)?.message}`); }
  }
  const nowSec = Math.floor(Date.now() / 1000);
  // 1차: 파싱만(tmux 한 줄 → 원시 값). 실행 관측·lastBusy 갱신은 2차(desired 해소 뒤)에서 한다 — 아래 #3892.
  const parsed: Array<Record<string, any>> = [];
  // 2차 산출: desired 해소 + 가시성 필터를 통과한 것만.
  const rows: Array<Record<string, any>> = [];
  for (const line of out.split("\n")) {
    if (!line.startsWith("box-")) continue;
    const [name, created, attached, owner, harness, dir, auto, flagsRaw, invitesRaw, projectRaw, appRaw, managedRaw, paneCmdRaw, lastAttachedRaw, lastBusyRaw, stateRaw, lastSeenRaw, paneTitleRaw, runtimeRaw, ...labelParts] = line.split("\t");
    const invites = parseInvites(invitesRaw);
    // ⚠ 가시성 판정은 여기서 하지 않는다 — desired(소유자·초대·프로젝트)를 **DB 로 해소한 뒤**여야 한다.
    //  tmux 값으로 먼저 거르면 DB 에서 초대가 추가된 세션이 목록에 아예 안 올라온다(2차 패스로 미룬다).
    parsed.push({
      name, created, attached, paneTitleRaw,
      //  #3892 — 관측 재료는 원시 값 그대로 넘긴다(판정은 해소된 하네스로 2차에서). harnessRaw 는 «표식이 비었나» 의 표지다.
      paneCmdRaw: paneCmdRaw || "", stateRaw: stateRaw || "", persistedLastBusy: Number(lastBusyRaw) || 0, harnessRaw: harness || "",
      // #2170 — 상시세션 출처 표식. **desired 해소(resolveDesired)를 타지 않는다**: 상시세션은 DB 미러가
      //  아예 없으므로(#1059 E) 대응 컬럼이 없고, TmuxDesired 에 넣으면 "DB 컬럼이 있는 값"이라는 그 인터페이스의
      //  계약(필드는 DB 컬럼과 1:1)이 깨진다. tmux 만이 아는 관측값으로 그대로 올린다.
      managed: (managedRaw || "").trim() || null,
      lastAttached: Number(lastAttachedRaw) || 0,
      // #1954 3차 — 화면이 직접 찍은 열람 시각(@box_last_seen). attach 이벤트와 **다른 축**이라 max 로 합치지 않고
      //  그대로 올린다 — 합치는 자리는 프론트 판정 한 곳(web/session-status.ts isUnreadDone)이다.
      lastViewed: Number(lastSeenRaw) || 0,
      //  세션 표식(@box_runtime) — 없앤 대화 모드로 열린 채 남은 세션을 가른다(legacy-chat-session.ts).
      runtimeRaw: runtimeRaw || "",
      tmuxDesired: {
        owner: owner || "",
        label: labelParts.join("\t") || null,
        harness: harness || "shell",
        dir: dir || null,
        autoApprove: auto === "1",
        // 적용 플래그 메타 — 신=base64 · 구=평문 JSON, 못 읽으면 빈 객체(구버전 세션) (#1541)
        flags: decodeOptJson<Record<string, string>>(flagsRaw, {} as Record<string, string>),
        invites,
        projectId: Number(projectRaw) || null,
        appId: appRaw || null,
      },
    });
  }

  if (!recent) void expireMissingSessionHomes(tenantSlug() || "primary", new Set(parsed.map(p => p.name)));

  // ── desired 해소: DB 가 기본, tmux 는 폴백 ──────────────────────────────────
  // 한 쿼리로 전부 가져온다(폴링 경로라 세션 수만큼 쿼리를 치면 안 된다). DB 가 죽으면 빈 맵이 와서
  //  전부 tmux 폴백으로 흐른다 — 목록은 장애 중에도 보여야 한다(그게 복구를 하는 자리다).
  const desiredMap = await loadDesiredMap(parsed.map((p) => p.name));
  for (const p of parsed) {
    const row = desiredMap.get(p.name);
    const d = resolveDesired(row, p.tmuxDesired);
    // ★ #3892 — 실행 관측은 **해소된 하네스**(DB → tmux 폴백)로 잰다. 종전엔 1차 패스가 tmux 원시 @box_harness 로 쟀고
    //  나머지(하네스 표시·셸 판정·회수)는 전부 이 d 를 봤다. 둘이 갈리는 세션 — 생성이 판과 표식 사이에서 끊겨 표식이
    //  빈 세션 — 은 «AI 종료(exited)» 와 «셸 작업(working)» 이 함께 참이 되어, 돌고 있는데 회색 «셸» 점으로 섰다
    //  (근거·실측은 phase.ts observeAgentRun 머리말). 노드(DB 없음)는 d 가 곧 tmux 값이라 종전과 같다.
    const { offline, busy, reportedFresh, shellWorking } = observeAgentRun({
      harness: d.harness, paneCmd: p.paneCmdRaw, paneTitle: p.paneTitleRaw, stateRaw: p.stateRaw, nowSec,
    });
    // #3894 — 회수 상한이 «하네스가 말하는 작업 중» 과 «pane 추정» 을 가르는 값(phase.ts harnessReportsBusy).
    //  위 busy·reportedFresh 는 해소된 하네스로 잰 offline 에 묶여, **셸 세션 안에서 `lively run` 으로 도는 AI** 의 스피너·훅
    //  busy 는 버려지고 shellWorking(pane 추정)만 남는다. 회수 상한은 그 추정에만 걸리므로, 하네스의 말은 offline 과 무관하게 잰다.
    const harnessBusy = harnessReportsBusy({ paneCmd: p.paneCmdRaw, paneTitle: p.paneTitleRaw, reported: parseReportedPhase(p.stateRaw), nowSec });
    // #1059 — **셸 세션에서 뭔가 돌고 있는가**(shellWorking). 셸 하네스는 스피너 관측 대상이 아니라 lastActive 가 영원히 안
    //  생기고, 그러면 F(idle 회수)의 유일한 보호 신호가 '마지막 열람' 하나뿐이 된다 → **셸에서 `lively run` 으로 AI 를
    //  돌리거나 긴 빌드를 걸어 둔 채 탭을 닫으면 회수된다**(상민님 지적). pane 포그라운드가 셸이 아니면 사용자가
    //  무언가 실행 중이라는 뜻이므로 그것도 '활동'으로 인정해 시각을 갱신한다.
    //  ⚠ 상태 표시는 '셸' 그대로 둔다 — vim 을 열어 둔 것까지 '작업 중'으로 부르면 그건 과장이다. 여기서 쓰는 건
    //   **회수 판정용 활동 시각**뿐이다.
    // 마지막 작업 시각 = max(이번 프로세스 관측, tmux 에 영속된 값). busy(또는 셸에서 실행 중)면 지금으로 갱신.
    //  ⚠ 뷰어와 무관해야 한다(정렬 recency 일관성·회수 판정) — 그래서 아래 가시성 continue 보다 **앞**이다.
    const persisted = p.persistedLastBusy as number;
    //  #4694 — 같은 id 로 다시 띄운 세션이면 프로세스 기억이 옛 tmux 세션의 값일 수 있다(lastBusyFor 머리말).
    let lastBusy = lastBusyFor(getLastBusy(p.name), persisted, Number(p.created) || 0);
    if (busy || shellWorking) {
      lastBusy = nowSec;
      markBusyNow(p.name, persisted, nowSec);
    }
    // ★ #3892 — 표식(@box_*)이 빈 채 살아 있는 세션을 DB 행으로 되채운다. tmux 표식을 직접 읽는 입구(세션 프로젝트 바꾸기의
    //  소유자 확인 · 대화 배달의 하네스 판정 · 창 옵션)가 그 세션에서 조용히 틀리지 않게. 판정·목록은 session-meta-heal.ts.
    //  ⚠ 뷰어와 무관한 일이라 가시성 continue 앞이다. 응답을 막지 않는다(삼키는 묶음 · 세션당 쿨다운).
    if (row && needsMetaHeal({ harnessRaw: p.harnessRaw, row, managed: p.managed })) healSessionMeta(p.name, row, "list");
    const owned = me !== null && !!d.owner && d.owner === me;
    // 가시성 판정은 canSeeSession 단일 술어로(#1291) — 예전엔 여기 인라인 사본이 있어 라이브 목록과 복원 목록이
    //  갈릴 수 있었다(위 주석이 경계하던 바로 그 이중구현).
    //  me=null(노드 raw 수집 #869)은 필터 없이 전부 — 가시성은 게이트웨이가 판정.
    if (me !== null && hiddenUnknown && dirToProjectFolder(d.dir || "")) continue;
    if (me !== null && !canSeeSession({ dir: d.dir ?? "", owner: d.owner, invites: d.invites, projectId: d.projectId ?? 0 }, me, hidden)) continue;
    rows.push({
      name: p.name, created: p.created, attached: p.attached, paneTitleRaw: p.paneTitleRaw,
      offline, busy, shellWorking, lastBusy, persistedLastBusy: persisted,
      reportedFresh, harnessBusy, lastAttached: p.lastAttached, lastViewed: p.lastViewed,
      //  #4588 — 만료와 무관한 마지막 보고(턴 끝의 열린 백그라운드 작업 수 bg 를 싣는다 — phase.backgroundHolds). AI 가 안 돌면 없다.
      reportedLast: offline ? null : parseReportedPhase(p.stateRaw),
      //  #2439 — 이 세션이 어느 모드로 떴나. ⚠ 이 push 는 필드를 **하나씩 골라** 담는다 —
      //   위에서 만들어 둔 값이라도 여기 안 적으면 조용히 사라진다(실측: 386행 중 0행만 값을 가졌다).
      runtimeRaw: p.runtimeRaw,
      owner: d.owner, owned, harness: d.harness, dir: d.dir ?? "", autoApprove: d.autoApprove,
      flags: d.flags, invites: d.invites, projectId: d.projectId ?? 0, appId: d.appId || undefined, label: d.label,
      managed: p.managed as string | null,
    });
  }
  // 2차: '확인 필요' 감지 — 비offline & 비busy 세션 전부 capture-pane(병렬). #req 접속 안 해도 떠야 하므로 접속 게이트 제거(알림 성격).
  //  #1221 — **하네스가 이미 답을 준 세션은 화면을 안 본다.** 신선한 busy·waiting 보고는 우선순위표에서 스크래핑
  //   결과보다 위에 있어(1·2번) 어차피 결과를 못 바꾼다 → 그 세션의 capture-pane 은 순수 낭비다. 훅 배선이 퍼질수록
  //   폴링당 tmux 호출이 줄어든다(스크래핑 은퇴의 실질적 첫 단계).
  const waitingIds = new Set<string>();
  //  #4502 — 같은 캡처로 «화면이 말하는 실행 상태»(어댑터 run)도 읽는다. 훅 보고가 끊긴 세션의 «작업 중» 이 여기서 나온다:
  //   Claude Code 는 pane 제목에 스피너를 더 이상 안 그려(위 busy 는 사실상 늘 거짓) 남은 신호가 훅 보고뿐인데, 그건 도구 하나가
  //   10분 넘게 돌거나 훅이 안 걸린 도구(Read·브라우저 등)만 쓰면 만료되고, 턴을 끝내고 백그라운드 작업을 기다리는 동안엔
  //   Stop 이 idle 을 보고한다(실측 2026-09-30 box-wonjoon-jang-4b1b4cd6 — «머지되면 바로 굽고 롤하겠습니다 · 1 shell still
  //   running» 인데 파란 점이 꺼졌다). 추가 tmux 호출은 없다 — 대기 판정이 이미 이 세션들을 캡처하고 있었다.
  const screenRuns = new Map<string, ScreenRun>();
  //  #3870 — 무엇을 알려고 읽나는 phase.screenReadPlan 이 정한다. 신선한 busy 보고가 있는 행은 «사람이 턴을 끊었나» 만 읽는다
  //   (종전엔 아예 안 읽어, 끊은 세션이 보고가 만료될 때까지 10분을 «작업 중» 으로 섰다).
  const needScrape = rows.map((r) => ({ r, plan: screenReadPlan({ offline: r.offline, spinning: r.busy, reported: r.reportedFresh, nowSec }) })).filter((x) => x.plan !== "none");
  //  #4135 — 화면 문구는 하네스마다 다르다. 그 하네스가 답할 수 있으면(어댑터 screen) 그 답을 쓰고, 못 하면
  //   종전 휴리스틱(claude·antigravity 문구)으로 떨어진다. 종전엔 codex 의 훅 검토·업데이트 대화상자가 안 잡혀
  //   «답을 기다리는 세션» 이 목록에서 대기중으로 섰다.
  //  ⚠ 사람이 답할 화면이면 run 은 null 이다(phase.readScreen) — 한 행이 «확인 필요» 와 «작업 중» 을 함께 받지 않는다.
  //  #6787 — waiting 보고가 있는 행은 «사람이 이미 답했나» 를 읽는다. 화면이 입력칸으로 돌아왔다고 확실히 말할 때만 그 보고를 버리고
  //   (answeredIds) 실행 상태도 그 화면에서 받는다. 모르는 화면이면 아무것도 안 받는다 — 보고가 그대로 이긴다.
  const answeredIds = new Set<string>();
  await Promise.all(needScrape.map(async ({ r, plan }) => {
    const v = await scrapePane(r.name, harnessIo(r.harness), `${r.created}:${r.harness}`);
    if (plan === "stopped") { if (v.run === "stopped") screenRuns.set(r.name, v.run); return; }
    if (plan === "answered") { if (!v.answered) return; answeredIds.add(r.name); }
    if (v.waiting) waitingIds.add(r.name);
    if (v.run) screenRuns.set(r.name, v.run);
  }));
  const sessions: SessionInfo[] = [];
  for (const r of rows) {
    const flags = r.flags as Record<string, string>;   // desired 해소 단계에서 이미 디코드됐다
    // 온라인/오프라인 판정 = **지금 브라우저 탭에 열려 있나**(attached). 상민님 확정(2026-07-23):
    //  "나·누군가의 PC 어딘가에 탭으로 열려 있는 세션만 온라인, 나머지는 다 오프라인(회색)".
    //  attached 는 그 뜻을 정확히 준다 — 탭이 WS 로 tmux 클라이언트를 붙이고(terminal-pty), 탭을 닫으면
    //  그 클라이언트가 죽는다(cleanup). 반쯤 끊긴 소켓은 #687 heartbeat 가 정리한다. 배경 탭이 살아 있으면
    //  '누군가 어딘가에 열어 둔' 것이므로 온라인이 맞다(사용자 정의와 일치). 이전엔 마지막 작업 경과(48h)로
    //  판정했으나, 재부팅으로 탭을 다 닫았는데도 예전 세션이 온라인으로 남던 문제로 이 규칙으로 되돌린다.
    //  ⚠ 결과: 탭 없이 백그라운드로 도는(busy) 세션이나 승인 대기(waiting) 세션도 탭이 없으면 오프라인이다.
    //   그 세부 상태는 탭이 붙어 있을 때만 색으로 구분한다(busy=작업중·waiting=확인필요·그 외 idle=대기중).
    //  하네스가 끝나 셸만 남은 건(exited) 탭 유무와 무관하게 '종료됨'(AI 가 아예 없음).
    //  ⚠ 셸 하네스는 exited 가 아니다(#1059 P1) — AI 가 없는 게 그 세션의 정상 상태다. exited 는 'AI 가 있었는데
    //   끝났다'만 뜻해야 한다(그래야 카드의 '정리 대상' 뉘앙스가 사실과 맞는다).
    const shellHarness = !r.harness || r.harness === "shell";
    // #1221 — AI 실행 단계(busy·waiting·idle)는 이제 **한 곳에서** 판정한다(하네스 보고 우선, 화면 스크래핑 폴백).
    //  그 위의 세 갈래(셸 하네스 · AI 종료 · 탭 없음)는 실행 단계와 다른 축이라 종전 순서 그대로다.
    //  #4502 — 화면 실행 상태가 행에 주는 것은 phase.screenRunEffects 가 정한다(turn = 작업 중 셋 · background = 표식 하나).
    const screen = screenRunEffects(screenRuns.get(r.name) ?? null);
    const answered = answeredIds.has(r.name);
    const phase = resolveAgentPhase({ reported: r.reportedFresh, nowSec, spinning: r.busy, scrapedWaiting: waitingIds.has(r.name), scrapedAnswered: answered, scrapedTurn: screen.turn, scrapedStopped: screen.stopped });
    if (screen.turn) {   // 도는 턴은 활동이다 — 마지막 작업 시각을 민다(스피너와 같은 자리 · 행을 만들기 전에 해야 lastActive 에 실린다)
      r.lastBusy = nowSec;
      markBusyNow(r.name, r.persistedLastBusy, nowSec);
    }
    const state: SessionInfo["agentState"] = shellHarness ? "shell"
      : r.offline ? "exited"
      : Number(r.attached) <= 0 ? "offline"
      : phase;
    sessions.push({
      id: r.name, label: (r.label || r.name), harness: r.harness || "shell", dir: r.dir || "",
      autoApprove: r.autoApprove, owner: r.owner || "", owned: r.owned,
      created: Number(r.created) || 0, attached: Number(r.attached) > 0, invites: r.invites, flags,
      projectId: r.projectId || 0, appId: r.appId || undefined,
      managed: (r.managed as string | null) || undefined,   // #2170 — 상시세션 정리기의 '내 것' 판정 근거
      agentState: state,
      //  ★ #4135 — **표식을 최종 행까지 싣는다.** 배달 · 종료 규칙이 이 행에서 읽는다. 빠지면 «표식 없음» 이 되어 멀쩡한 codex 세션을
      //   옛 세션으로 본다(실측 2026-09-26).
      //  ⚠ 값이 없으면 키를 **빼서** 보낸다(빈 문자열을 싣지 않는다) — 받는 쪽은 «없음» 과 «빈 값» 을 같이 다룬다.
      ...(r.runtimeRaw ? { runtimeRaw: r.runtimeRaw } : {}),
      // 회수(F)가 보는 두 신호는 **접속과 무관**해야 하고(탭=온라인 규칙이 busy·waiting 을 offline 으로 덮으므로),
      //  두 출처를 **합집합**으로 본다 — 죽이면 되돌릴 수 없는 판정이라 과보호가 옳은 실패 방향이다.
      //  #4502 — 화면이 «턴이 돈다» 고 하면 작업 중이다(screen.turn).
      //  #3870 — 화면이 «사람이 턴을 끊었다» 고 하면 busy 보고는 끝난 턴의 것이다(Stop 훅이 안 뜬다) — 세지 않는다.
      working: !!(r.busy || r.shellWorking || (r.reportedFresh?.phase === "busy" && !screen.stopped) || screen.turn),
      //  #6787 — 화면이 «이미 답했다» 고 확실히 말하면 보고는 지난 질문의 것이다(phase.screenReadPlan answered).
      awaiting: !!((r.reportedFresh?.phase === "waiting" && !answered) || waitingIds.has(r.name)),
      // #3894 — working 은 두 출처의 합집합이라 회수 상한은 그걸로 출처를 못 가른다. 그래서 둘을 따로 싣는다(회수 판정 전용).
      //  · harnessWorking — 하네스(스피너·훅 보고)가 스스로 말하는 작업 중. 상한 없이 존중한다.
      //  · paneWorking — pane 포그라운드 추정(shellWorking). 이게 참이면 lastActive 는 그 추정이 매 관측 밀어 올린 값이다.
      //   #4502 — 화면의 «턴이 돈다» 는 하네스가 스스로 말하는 것이다(Esc 로 끊을 수 있다는 그 하네스의 안내 — 스피너의 후계).
      harnessWorking: !!r.harnessBusy && !(screen.stopped && !r.busy) || screen.turn,   // && 가 || 보다 먼저 묶인다
      paneWorking: !!r.shellWorking,
      //  #4502 — 턴은 끝났지만 하네스가 띄운 백그라운드 작업이 남아 AI 가 스스로 이어 간다(«… · 1 shell still running»).
      //   사이드바 점만 이걸 «작업 중» 으로 그린다 — working 에 안 넣는 이유는 phase.screenRunEffects 머리말. 값이 없으면 키를 뺀다.
      //  #4588 — 단, 턴 끝에 하네스가 대화 기록으로 센 «열린 백그라운드 작업» 이 0 이면 싣지 않는다(화면 숫자가 AI 가 기다리는 작업과
      //   어긋난 세션이 몇 시간씩 «작업 중» 으로 깜빡였다 — phase.backgroundHolds 머리말).
      ...(backgroundHolds(screen.background, r.reportedLast) ? { background: true } : {}),
      //  #4695 T5 — 하네스의 마지막 보고 그대로(만료 무관). 하네스 종료 규칙이 «완료»(턴 끝 · 기다리는 일 없음)를 가르는 재료다.
      //   AI 가 안 돌면(셸·꺼짐) 없다 — reportedLast 가 이미 offline 이면 null 이다.
      ...(r.reportedLast ? { lastReport: r.reportedLast } : {}),
      title: sessionActivityTitle(r.paneTitleRaw, r.harness),
      lastActive: r.lastBusy || undefined, // 마지막 작업 시각. 한 번도 작업 안 했으면 undefined → 프론트가 created 로 폴백.
      lastAttached: r.lastAttached || undefined, // #1098 마지막 열람(탭 붙음) 시각 — '안 본 작업 완료' 판정용.
      lastViewed: r.lastViewed || undefined,      // #1954 3차 마지막 열람(화면이 직접 찍음) — 위와 같은 판정의 두 번째 신호.
    });
  }
  sessions.sort((a, b) => (a.owned === b.owned ? b.created - a.created : a.owned ? -1 : 1));
  return sessions;
}

// #2544 — «못 봤다» 의 폴백: DB desired 행을 관측 없는 세션 행으로. 가시성 술어는 collectSessions·listRestorableSessions 와
//  **같은 것**(canSeeSession · hidden 프로젝트 fail-closed)이라 이 목록이 라이브 목록보다 더 보이거나 덜 보이지 않는다.
//  노드 세션(node_id)은 뺀다 — 그 세션의 관측은 노드 스냅샷(remote 바구니)이 정본이고, 여기 넣으면 mergeSessionViews 가
//  이 행(local)을 이겨 노드 좌표(node)를 잃는다(#2111 «node 는 배지가 아니라 좌표다»).
//  경고는 1분에 한 번만 — 이 함수는 폴링 경로라 장애 중엔 초당 수 회 불린다.
let lastFallbackWarnAt = 0;
async function desiredFallbackSessions(me: string | null, cause: unknown): Promise<SessionInfo[]> {
  let states: Awaited<ReturnType<typeof listSessionStatesForDisplay>>;
  try { states = await listSessionStatesForDisplay(); } catch { return []; }   // DB 도 죽었다 — 그때는 정말 아무것도 모른다
  let hidden: HiddenProjects | undefined;
  let hiddenUnknown = false;
  if (me !== null) {
    try { hidden = await hiddenProjects(me); }
    catch { hiddenUnknown = true; }
  }
  const out: SessionInfo[] = [];
  for (const s of states) {
    if (s.node_id) continue;
    if (me !== null && hiddenUnknown && dirToProjectFolder(s.dir || "")) continue;
    if (me !== null && !canSeeSession({ dir: s.dir ?? "", owner: s.owner, invites: s.invites, projectId: s.project_id ?? 0 }, me, hidden)) continue;
    out.push(unobservedSessionInfo(s, me));
  }
  out.sort((a, b) => (a.owned === b.owned ? b.created - a.created : a.owned ? -1 : 1));
  const now = Date.now();
  if (now - lastFallbackWarnAt >= 60_000) {
    lastFallbackWarnAt = now;
    console.warn(`[terminal] tmux 중계를 못 봤다 — 목록을 DB desired ${out.length}행(관측 없음)으로 낸다: ${(cause as Error)?.message ?? cause}`);
  }
  return out;
}

// 세션 워크트리(#675)는 #918 에서 제거됐다 — '고른 폴더가 git 저장소면 격리 워크트리에서 돌린다'는 기능이었으나
//  생성 조건(`input.worktree && !osUser && !projectId`)이 이 조직에선 영영 거짓이었다: 멤버는 전원 OS 격리(box_)라
//  osUser 가 항상 있고, 프로젝트 세션은 'project-provision 이 따로 준다'는 이유로 제외였다(그 provision 도 #918 에서
//  제거). 실측 49세션 중 0건 · <repo>-worktrees/ 가 생긴 적 없음. 그런데 UI 는 '기본 켜짐·권장'으로 약속하고 미적용을
//  "폴더가 git 저장소가 아니라서"로 **오진**했다(진짜 이유는 격리). 코드 작업면은 lively_local_repo_worktree
//  셀프서비스가 환경·격리 무관하게 만든다 — 세션 생성은 워크트리를 만들지 않는다.

/**
 * 세션이 앉을 **멤버 홈**을 준비한다 — 키트(훅·토큰·MCP 배선, #1437 §21-3)와 git 자격(#540·#522).
 *  셋 다 best-effort 다: 실패해도 세션은 뜬다(키트 없는 세션은 훅·대화창 매핑이 비고, git 은 자격 없이 돈다).
 *
 * ★ #3668 T2 — **왜 세션 컨테이너를 확보한 뒤인가.** 이 셋이 실제로 하는 일은 «우리가 안 쓴 코드를 실행하는 것»
 *  이다: 설치 번들이 `node user-install.mjs`·`bash register-clients.sh` 를, git 이 그 멤버의 `~/.gitconfig`
 *  (alias·core.pager·credential.helper)를 정한다. 그런 op 는 gVisor 세션 컨테이너 안에서 돌아야 하는데
 *  그 컨테이너는 **세션 id 로만 지목**되므로, 종전 순서(시딩 → ensure → new-session)로는 보낼 자리가 없었다.
 *  뒤집어서 **ensure → 준비 → new-session** 이다. 파일 op 자리(멤버 경계)는 #3668 T3 에서 gVisor 밖 상주
 *  헬퍼로 내려가므로, 그 전에 실행되는 코드를 옮겨 두는 것이 T3 의 전제다.
 *  부수로 시딩과 세션이 **같은 노드**에 앉는다(#3668 §3-3 — 종전엔 시딩이 테넌트 핀 노드, 세션은 배치 노드였다).
 *
 * ⚠ 넘기는 자리(at)는 «세션 컨테이너 안 tmux» 인 배포에서만 세션 id 를 싣는다. 셀프호스트 격리는 문자열
 *  osUser 그대로 = 종전과 한 글자도 다르지 않다.
 */
export async function prepareMemberHome(user: LivelyUser, at: ExecAt): Promise<void> {   // #4490 — 작업 컨테이너(agent-jobs/launch.ts)도 같은 준비를 쓴다
  const { osUser } = execAt(at);
  // 키트(#1437 §21-3) — 로컬 격리의 provision-member 가 심는 훅·토큰·MCP 배선을 첫 세션에서 심는다
  //  (멱등·마커 1-stat 빠른 경로·중계 미설정이면 no-op). 키트가 없으면 work-flag 훅이 없어 대화창 매핑(claude-uuid)이 영영 안 생긴다.
  await ensureMemberKitSeeded(user, at).catch((e) =>
    logger.warn({ err: e, osUser }, "멤버 홈 키트 시딩 실패(비치명) — 세션은 뜨나 훅·대화창 매핑이 비어 있을 수 있다"));
  // 홈의 git 설정 — 공유 레포를 거부하지 않게(#522) · https 자격은 쓸 때 서버에 묻게(#6807). 자격 유무와 무관하게 항상.
  await ensureGitHome(at).catch((e) => console.warn("[terminal] 홈의 git 설정 실패 — 세션은 계속:", (e as Error)?.message ?? e));
  // git 자격 materialize(#540, Slice 2) — 그 멤버의 등록 SSH 키를 홈(~/.ssh)에 뿌린다. DB 미등록이면 no-op.
  //  #2165 — 노드엔 DB 가 없어 이 호출은 원래도 실패하고 catch 로 넘어갔다(= 노드에선 죽은 코드). 능력이 없으면 그냥 건너뛴다.
  const mid = ownerId(user);
  const materializeMemberGit = gatewayCapability("materializeMemberGit");
  if (mid && materializeMemberGit) {
    await materializeMemberGit(at, mid).catch((e) => console.warn(`[terminal] git 자격 materialize 실패(${mid}) — 세션은 계속:`, (e as Error)?.message ?? e));
  }
}

// 웍스 기록은 호출자가 마친다. 복원 승계를 되돌릴 함수는 통신용 입력·응답에 싣지 않는다.
export async function createSession(user: LivelyUser, input: CreateInput, onCarry?: (rollback: SessionCarry["rollback"]) => void): Promise<SessionInfo> {
  // 디스크 가드(#813 T5) — **맨 앞**에서 막는다. 세션은 워크트리 체크아웃 + 의존성 설치로 디스크를 크게 먹는데,
  //  꽉 차면 Postgres 가 죽어 전 기능이 500 이 되고 공간을 비워도 수동 재시작이 필요하다(2026-07-13 실증).
  //  기존 세션·읽기는 막지 않는다 — 더 붓지만 못하게 할 뿐이다. 임계치는 관리탭 저장소 정책(사용률 + 여유 바닥 #4780).
  //  ⚠ 노드(사람 컴퓨터)엔 DB 가 없어 관리탭 값이 안 닿는다 — 거기선 코드 기본값(95% · 5GB)과 노드 env 시드로 판정한다.
  {
    const sp = await effectiveStoragePolicy(loadStoragePolicy).catch(() => null);
    await assertDiskWritable(
      "새 세션",
      roots().map((r) => r.base),
      sp ? diskThresholds(sp) : undefined,
    );
  }
  //  #4213 T11 — 수집 실행 세션은 **러너와 짝으로만** 연다. 종류만 collect 로 되살아나면(복원·이어받기) 러너 없는 빈 셸이
  //   사람 목록 밖에서 컨테이너를 붙든 채 남는다. 폴더 모양도 여기서 좁힌다 — 그 값이 판 명령이 된다.
  if ((input.kind === "collect") !== !!input.collectRun) throw new HttpError(409, "수집 실행 세션은 수집 러너와 함께만 열 수 있습니다");
  if (input.collectRun && !isCollectRunDir(input.collectRun.dir)) throw new HttpError(400, "수집 실행 폴더 형식이 올바르지 않습니다");
  // 격리 게이트(#524) — spawn·cwd·mkdir 전부 이 값으로 분기(한 번만). 프로젝트 세션도 개인 세션과 '동일하게'
  //  생성자 box_<멤버> 로 격리 실행한다(#524 인증 프로필 단위화): claude 자격증명이 각 box_ 홈(700)에 커널 격리
  //  → 공유 lively 로 띄우면 멤버 간 인증이 안 갈리고 재로그인을 요구했다. 공유 프로젝트 폴더는 lively-shared 그룹으로
  //  box_ 가 접근(project 폴더 2770 group rwx). 입장(초대·프로젝트멤버십)은 터미널탭 초대와 '완전히 동일' —
  //  게이트웨이 중계 attach 라 pane uid 와 무관(그래서 공동 입장은 그대로 됨). 과거 '폴더 접근 불가→500' 이유는
  //  폴더를 그룹접근가능으로 만들며 해소. 미프로비저닝 멤버는 여기서 '첫 세션 lazy provision'(ensureMemberOsUser) →
  //  자동 격리(수동 버튼 불요). 인프라미설치/off/비멤버 = null 반환 = 비격리 폴백(무회귀).
  const osUser = await ensureMemberOsUser(user);
  //  ⚠ #3668 T2 — 멤버 홈 준비(키트 시딩·git 자격)는 **여기가 아니다.** 세션 컨테이너를 확보한 뒤에 돈다
  //   (prepareMemberHome 머리말 — 생성 순서 뒤집기). 종전엔 이 자리였다.
  //  #4135 — 노드 세션은 게이트웨이가 id 를 미리 정해 보낸다(그 id 로 구운 훅·MCP 토큰과 한 벌). 받아 줄 수 없으면 종전대로 —
  //   그때 게이트웨이는 응답 id 가 다른 것을 보고 구운 토큰을 거둔다(node-session-preissue withPreissuedIdentity). 왜 거절했는지는 여기서 남긴다.
  //  #4694 — 같은 id 복원: 끊긴 세션을 **그 id 그대로** 다시 띄운다(CreateInput.reuseId 머리말). 접두어·형식이 안 맞으면
  //   preissued 와 달리 **던진다** — 부르는 쪽(복원)은 그 id 로 이어지기를 기대하므로, 조용히 새 id 를 만들면 화면·장부가 갈린다.
  const reuseId = input.reuseId !== undefined ? acceptPreissuedId(user, input.reuseId) : null;
  if (input.reuseId !== undefined && !reuseId) throw new HttpError(400, "같은 id 로 되살릴 수 없는 세션 id 입니다(접두어·형식 불일치)");
  const preId = reuseId ?? acceptPreissuedId(user, input.preissued?.id);
  if (input.preissued && !preId) logger.warn({ got: input.preissued.id, prefix: sessionPrefix(user) }, "preissued 세션 id 거절 — 접두어·형식 불일치, 스스로 만든다");
  if (input.assetScope && input.assetScope.sessionId !== preId) throw new Error("세션과 실행 설정이 맞지 않습니다.");
  const id = preId ?? `${sessionPrefix(user)}${crypto.randomBytes(4).toString("hex")}`;
  // cwd는 사용자가 고른 workspace 좌표 그대로다. 미지정이면 personal workspace 루트이며,
  // 세션 id 폴더나 프로젝트 표현 파일을 만들지 않는다.
  const rootKeyUsed = input.rootKey || "personal";
  const subpathUsed = input.subpath || "";
  let { abs: target } = await resolveRootPath(user, rootKeyUsed, subpathUsed, osUser);
  // #4687 — 세션 셸은 작업 폴더 **아래 전부**를 파일로 보므로, 링크·MCP·REST 와 같은 공개범위 기준을 작업 폴더에도 건다.
  //  고른 폴더가 안 보이거나 그 아래에 이 사람이 못 보는 곳(잠긴 프로젝트·공유 폴더)이 있으면 열지 않는다.
  //  폴더를 만들기 **전**에 본다(거절한 자리에 빈 폴더를 남기지 않는다). DB 를 타는 게이트웨이 능력이라 노드에는 등록이 없어
  //  건너뛴다 — 노드 세션의 subpath 는 그 컴퓨터의 경로라 서버의 공유 폴더와 뜻이 다르다.
  const assertCwdVisible = gatewayCapability("assertSessionCwdVisible");
  if (assertCwdVisible) await assertCwdVisible(user, rootKeyUsed, subpathUsed);
  //  #2545 (3단계) — 이 세션이 **자기 세션 컨테이너 안 tmux** 로 뜨나. 격리(osUser)이고, ensure 훅과 슬러그 목록이 이 테넌트를
  //   가리킬 때만이다. 기존 세션은 안 바뀐다(태어날 때 정해진다) — 옛 경로는 아래 else(wrapAsMember) 그대로다.
  const slug = tenantSlug();
  const inside = !!osUser && tmuxInSessionContainer(slug);
  //  #6266 — 이번 주 컴퓨팅 크레딧을 다 쓴 워크스페이스면 여기서 멈춘다(402). 되살리기도 컨테이너를 새로 띄우므로 같은 문이다.
  //   작업 폴더 만들기 · 앱 토큰 발급 · desired 행보다 **앞**이다 — 막힌 시도를 거듭해도 폴더와 토큰이 쌓이지 않게.
  if (inside) await gatewayCapability("assertCloudCompute")?.();
  // 작업 디렉터리 확보. 격리면 멤버 uid 로 만든다 — 게이트웨이(비-멤버)는 멤버 700 홈 안에 mkdir 못 함(개인 폴더 세션 버그).
  if (osUser) await memberMkdir(osUser, target);
  else await fsp.mkdir(target, { recursive: true, mode: 0o700 });

  // ── 앱 세션(#1780 D3·D4) — appId가 있으면 grant 검사 → 앱 토큰 발급 → cwd와 분리된 private app home에 자산 물질화. ──
  //  일반 세션(appId 미설정)은 이 블록을 통째로 건너뛴다 → 종전 경로 무변경(핫패스 무회귀).
  //  ⚠ hard-fail: grant 없음(403/409)·토큰 발급 실패·자산 물질화 실패는 **세션 생성을 중단**한다 — 스킬·토큰 없는
  //   앱 세션은 틀린 상태다(일반 세션이라면 best-effort 인 자리들과 대비). 실패해도 tmux new-session 은 아직 안 돌았다.
  //  격리(멤버 700 홈) 세션은 게이트웨이가 그 안에 직접 못 쓰므로 멤버 uid 백엔드 writer 를 넘긴다(비격리는 직접 fs).
  let appEnv: string[] = [];
  let appSessionHome: string | null = null;
  let appToken: string | null = null;
  const previous = reuseId ?? input.carryAppsFrom;
  const prepared = input.assetScope ?? (previous
    ? await gatewayCapability("sessionAssets")?.resume(previous, ownerId(user), input.harness, id) : undefined);
  if (prepared && prepared.sessionId !== id) throw new Error("세션과 실행 설정이 맞지 않습니다.");
  const { files, ...binding } = prepared ?? {};
  const assetScope = prepared ? binding : undefined;
  let assetHome: string | null = null;
  if (files?.length) {
    if (input.appId) throw new Error("이 앱의 도구만 쓰는 대화에는 다른 앱과 도구를 추가할 수 없습니다.");
    // 재시작할 때 지난 폴더를 다시 쓰면 뗀 항목이 남는다. 이번에 승인한 파일만 새 폴더에 둔다.
    const suffix = crypto.randomBytes(12).toString("hex");
    assetHome = (await resolveRootPath(user, "personal", `${SESSION_HOME_SUBDIR}/${id}/assets-${suffix}`, osUser)).abs;
    const writer: AppFsWriter = osUser
      ? { mkdirp: d => memberMkdir(osUser, d), writeFile: (p, data, mode) => memberWriteFile(osUser, p, data, mode) }
      : directFsWriter;
    if (osUser) await memberMkdir(osUser, assetHome); else await fsp.mkdir(assetHome, { recursive: true, mode: 0o700 });
    await materializePreparedAppAssets(assetHome, files, writer);
    if (assetScope && input.harness === "codex") Object.assign(assetScope, { skillDir: path.join(assetHome, "plugin", "skills") });
  }
  if (input.appId) {
    const appId = input.appId;
    const writer: AppFsWriter = osUser ? { mkdirp: (d) => memberMkdir(osUser, d), writeFile: (p, data, mode) => memberWriteFile(osUser, p, data, mode) } : directFsWriter;
    // 앱 홈·자산은 cwd 가 아니라 세션별 private home(<personal>/sessions/<id>)에 둔다(#1867) — 같은 cwd 를 쓰는 다른 세션과
    //  토큰·자산이 섞이지 않고, 사용자가 고른 workspace 에는 파일을 만들지 않는다. Claude 에는 --plugin-dir 로만 싣는다.
    const { abs: sessionHome } = await resolveRootPath(user, "personal", `${SESSION_HOME_SUBDIR}/${id}`, osUser);
    appSessionHome = sessionHome;
    if (osUser) await memberMkdir(osUser, sessionHome); else await fsp.mkdir(sessionHome, { recursive: true, mode: 0o700 });
    if (input.appSession) {
      // 원격 노드에는 DB가 없다. 게이트웨이가 grant 재검·토큰 발급·자산 수집을 끝낸 봉투만 기계적으로 쓴다.
      if (input.appSession.appId !== appId) throw new HttpError(400, "앱이 연 대화의 준비 자료가 요청한 앱과 다릅니다");
      appToken = input.appSession.token;
      await writeAppHome(sessionHome, appToken, input.appSession.gatewayUrl, writer);
      await materializePreparedAppAssets(sessionHome, input.appSession.assets, writer);
    } else {
      const memberId = ownerId(user);
      // 중앙 실행은 종전대로 이 호스트에서 grant 를 재검하고 토큰·자산을 준비한다.
      const mintAppToken = gatewayCapability("mintAppToken");
      const materializeAppAssets = gatewayCapability("materializeAppAssets");
      if (!mintAppToken || !materializeAppAssets) throw new HttpError(503, "이 앱의 도구만 쓰는 대화는 중앙 컴퓨터에서만 새로 열 수 있습니다. 컴퓨터를 [중앙 컴퓨터]로 바꿔 주세요.");
      appToken = (await mintAppToken(memberId, appId, "app-spawn")).token;
      const gwUrl = await gatewayUrl();
      await writeAppHome(sessionHome, appToken, gwUrl, writer);
      await materializeAppAssets(sessionHome, appId, writer);
    }
    // pane env — 다른 세션스코프 -e 와 같은 통로(아래 args 에 합류). LIVELY_HOME 은 프록시가 앱 토큰 파일을 찾는 뿌리,
    //  LIVELY_APP_ID 는 귀속(x-lively-app → mcp_call_log.app). ⚠ 격리 분기는 sudoers env_keep 이 두 값을 통과시켜야 실효한다
    //  (deploy/linux/sudoers-lively — 별도 PR3d, 이 커밋 범위 밖).
    appEnv = ["-e", `LIVELY_HOME=${sessionHome}`, "-e", `LIVELY_APP_ID=${appId}`];
  }

  const harness = HARNESSES.find((h) => h.key === input.harness);
  if (!harness) throw new HttpError(400, "지원하지 않는 AI 프로그램입니다. 다른 AI를 선택해 주세요.");
  const sharedHomes = onNode() && !osUser && input.hostProfile === false ? memberHomes(ownerId(user)) : null;
  if (sharedHomes) prepareMemberHomes(sharedHomes);   // 모델을 묻기 전에 있어야 한다 — codex 는 CODEX_HOME 이 없는 폴더면 답하지 않는다
  const cmd: string[] = [];
  //  #4695 T5 — 실행 파일 바로 뒤에 붙인 이어 열기 인자 수. 하네스 종료 규칙 세션의 런처가 «이어 열기가 곧바로 죽으면 이 인자를 빼고 새 대화로
  //   한 번 더» 띄울 때 쓴다(catalog LAUNCH_STOP_SH ②). 복제(fork)는 이어 열기가 아니다 — 세지 않는다.
  let resumeArgc = 0;
  const appliedFlags: Record<string, string> = {}; // 생성 시 적용한 플래그 — @box_flags 로 저장(수정 팝업 표시용).
  let modelAfterEnsure: (() => Promise<string[]>) | undefined;   // #6830 — 컨테이너가 선 뒤에 정할 모델(아래 ③ 뒤)
  if (harness.bin) {
    //  #6830 — 고른 모델이 버전 없는 이름(gpt-sol)이거나 이미 없어진 버전일 수 있다. 이 세션이 뜰 자리의 도구가 답한 목록에서 정한다(launch-model.ts).
    //   모델을 정하지 않고 잇거나 복제하는 codex 대화는 마지막에 쓴 모델로 뜬다. 그 모델이 없어졌을 때만 우리가 정해 준다.
    const chosen = (name: string): string => (harness.flags.some((f) => f.name === name && f.type === "select") ? String(input.flags?.[name] ?? "") : "");
    const picked = { model: chosen("--model"), effort: chosen("--effort") }, talk = input.fork || input.resume;
    const last = harness.key === "codex" && talk && !picked.model ? await codexLastUse(user, osUser, input.hostProfile, talk) : null;
    const want = picked.model || last?.model || "", seat: ModelSeat = { osUser, ...(sharedHomes ? { env: memberAiEnv(sharedHomes) } : {}) };
    let menu = want ? await (inside ? knownMenu(harness.key, seat, want) : menuAtSeat(harness, seat, want)) : null;
    if (want && (!menu || menu.builtin) && harness.key === "codex" && process.env.LIVELY_GUEST_MEMBER) menu = (await import("../node/guest-login.js")).guestCodexMenu(null) ?? menu;
    const asked = checkModel(harness, picked, menu, input.savedFlags);
    cmd.push(harness.bin);
    if (appSessionHome) cmd.push(...appPluginArgs(harness.key, appSessionHome));
    // 이어받기(#905 C1 · #1711 표 구동) — 그 하네스의 이어받기 수단을 **카탈로그에서** 만든다.
    //  ⚠ 여기의 <sid> 는 **그 하네스 자신의 대화 id** 여야 한다(claude UUID · agy conversationId · opencode sessionID).
    //   세션이력 캡처도 같은 id 로 키잉된다(#905). tmux box-id 를 주면 하네스가 못 찾아 "검색 결과 없음"이 된다
    //   (#1059 사용자 신고) — 그 경우엔 resumePick(피커·최근 대화)으로 폴백한다.
    //  ⚠ 종전엔 이 두 분기가 `harness.key === "claude"` 로 잠겨 있어, **claude 아닌 세션은 복원해도 늘 새 대화**로
    //   시작했다(2026-08-14 상민님 신고 — antigravity 세션을 /exit 로 닫고 '이어서 열기' 해도 대화가 없다).
    //  #4135 세션 복제 — fork 가 있으면 이어받기보다 앞선다. 그 하네스가 복제 수단을 갖고 있을 때만(Harness.forkArgv).
    if (input.fork) {
      if (!RESUME_ID_RE.test(input.fork)) throw new HttpError(400, "복제할 대화 id 형식이 잘못되었습니다");
      if (!harness.forkArgv) throw new HttpError(409, `${harness.label} 세션은 아직 복제할 수 없습니다`);
      cmd.push(...harness.forkArgv(input.fork), ...(harness.hereArgv ?? []));
    } else if (input.resume) {
      if (!RESUME_ID_RE.test(input.resume)) throw new HttpError(400, "resume 세션 id 형식이 잘못되었습니다");
      const ra = [...harness.resumeArgv?.(input.resume) ?? [], ...(harness.hereArgv ?? [])];
      cmd.push(...ra);
      resumeArgc = ra.length;
    } else if (input.resumePick) {
      const ra = harness.resumeArgv?.() ?? [];
      cmd.push(...ra);
      resumeArgc = ra.length;
    }
    if (assetHome) cmd.push(...appPluginArgs(harness.key, assetHome));
    //  터미널 화면 전용 인자는 서브커맨드(resume·fork) 뒤에 둔다.
    //   셸 pane 으로 뜨는 길(로그인)은 이 cmd 를 실행하지 않으므로 거기엔 영향이 없다.
    if (harness.tuiArgv?.length) cmd.push(...harness.tuiArgv);
    const resumeModel = resumeModelArg(harness.key, input);   // #6782 — 옮겨 온 대화는 별칭 대신 쓰던 모델로 잇는다
    if (resumeModel) cmd.push("--model", resumeModel);
    const applyModel = ({ model, effort }: ModelPick): void => {
      for (const [flag, v] of [["--model", model], ["--effort", effort]] as const) { if (v) appliedFlags[flag] = v; else delete appliedFlags[flag]; }
    };
    const modelArgs = (from: ModelMenu | null): string[] => {
      const { model, effort } = settleModel(harness, asked, last, from);
      //  목록을 모르는 동안에는 저장해 둔 이름을 지우지 않는다 — 이번에는 넘기지 못해도 다음에 열 때 다시 정한다.
      applyModel({ model: model || (input.savedFlags && !tellsGone(from) ? asked.model : ""), effort });
      // Codex는 추론강도를 일반 CLI 플래그로 받지 않는다. CLI 0.149.1이 보장하는
      // `--config key=value` 경로로 바꾸되, 화면·저장 상태는 다른 하네스와 같은
      // --effort 키를 유지한다. 따라서 생성폼/상단 제어가 하네스별 argv 문법을 알 필요가 없다.
      return [...(model && !resumeModel ? ["--model", model] : []), ...(!effort ? [] : harness.key === "codex" ? ["--config", `model_reasoning_effort=${effort}`] : ["--effort", effort])];
    };
    //  도구가 세션 컨테이너 안에만 있는 곳에서는, 아는 목록이 없거나 오래됐으면 컨테이너가 선 뒤에 묻는다. 그때까지 행에는 고른 값을 적어 둔다 —
    //   같은 id 되살리기는 그 행을 덮어쓰므로, 비워 두면 컨테이너가 서지 못한 한 번에 저장해 둔 모델이 지워진다.
    if (inside && want && !input.loginFor && canAskModels(harness.key) && !menuIsFresh(menu)) {
      applyModel(asked);
      modelAfterEnsure = async () => modelArgs(await askModelMenu(harness, { osUser, sessionId: id }) ?? menu);
    } else cmd.push(...modelArgs(menu));
    for (const def of harness.flags) {
      const raw = input.flags?.[def.name];
      if (raw === undefined || raw === null || raw === "" || (def.type === "select" && (def.name === "--model" || def.name === "--effort"))) continue;
      if (def.type === "bool") { if (raw) { cmd.push(def.name); appliedFlags[def.name] = "1"; } continue; }
      const v = String(raw);
      if (def.type === "select") {
        if (!def.choices?.includes(v)) throw new HttpError(400, `${def.label} 값이 허용 목록에 없습니다`);
        cmd.push(def.name, v); appliedFlags[def.name] = v;
        continue;
      }
      if (!SAFE_VALUE_RE.test(v) || v.length > 64) throw new HttpError(400, `${def.label} 값 형식이 잘못되었습니다`);
      cmd.push(def.name, v); appliedFlags[def.name] = v;
    }
    //  (#5058) 자동 승인(전부 건너뜀)이 오토모드보다 세다 — 둘 다 청했으면 자동 승인. 오토모드는 그 하네스의 autoModeArgv, 없으면 자동 승인으로 뜬다.
    if (input.autoApprove && harness.autoApproveFlag) cmd.push(harness.autoApproveFlag);
    else if (String(input.flags?.[AUTO_MODE_FLAG] ?? "") === "1") {
      if (harness.autoModeArgv) cmd.push(...harness.autoModeArgv);
      else if (harness.autoApproveFlag) cmd.push(harness.autoApproveFlag);
      appliedFlags[AUTO_MODE_FLAG] = "1";
    } else if (String(input.flags?.[AUTO_MODE_FLAG] ?? "") === "0") {
      //  (#5321) 화면이 «확인 후 실행» 을 골랐다 — 기기 설정(Claude defaultMode=auto 등)이 그 선택을 조용히 이기지 않게 argv 로 못 박는다.
      if (harness.askModeArgv) cmd.push(...harness.askModeArgv);
      appliedFlags[AUTO_MODE_FLAG] = "0";
    }
    // 화면 테마(#1683 후속) + 상시세션 사용량 statusLine — claude 는 둘을 한 --settings 로 합쳐 얹는다(managed 만
    //  statusLine 주입 — 사람 세션 footer 불변). 사람 설정 파일은 건드리지 않는다(harnessSettingsArgv 주석).
    //  지원 안 하는 하네스면 빈 배열이라 종전 그대로다.
    //  ⚠ managed 는 #2170 이후 boolean 이 아니라 **상시세션 id** 다(누구의 것인가를 말해야 해서). statusLine
    //   주입 여부는 "상시세션인가"만 필요하므로 여기서 truthy 로 좁힌다 — id 자체는 표식(stampManagedMarker)이 쓴다.
    //  #3626 — 윈도우 노드(psmux)에는 얹지 않는다(값이 JSON = 따옴표 → pane 이 뜨지도 못한다). 판정은 catalog 가 한다.
    //  #4427 — 구성원 AI 계정 커넥터를 막은 워크스페이스면 claude 에는 claude.ai 커넥터를 싣지 않는다(같은 --settings 에 env 로).
    //   #6302 — codex 에는 ChatGPT 에 연결한 앱(codex_apps)을 싣지 않는다(`-c features.apps=false`). 새 판 · 이어 열기 · 복제가 모두
    //   이 cmd 를 지나고, 설정 인자는 이어 열기·복제 서브커맨드 뒤에 붙는다(codex 는 그 자리의 `-c` 를 받는다).
    //   판정은 대화 런타임과 한 벌이다(claude-ai-connectors-policy — 못 읽으면 막음 · 노드는 안내문만).
    const blockMemberAiConnectors = await memberAiConnectorsBlocked(harness.key);
    cmd.push(...harnessSettingsArgv(harness.key, { theme: input.theme, managed: !!input.managed, platform: process.platform, blockMemberAiConnectors, accepted: !!input.trackEffects && !!input.autoApprove, asIs: !!input.resumeAsIs }));
  }
  // pane 이 실제로 실행할 argv(#1516). 세 갈래:
  //  · 로그인 세션(loginFor) — 하네스 TUI 대신 그 하네스의 **로그인 명령**을 셸에서 돌린다(만료 자격으로는
  //    하네스가 즉사해 로그인 화면조차 못 보던 데드락을 끊는다). 모르는 하네스면 무시하고 평범한 셸 세션.
  //  · AI 하네스 — 런처로 감싼다(비정상 종료 시 세션 보존 + 한국어 안내). harnessLaunchArgv 주석 참조.
  //  · 셸 하네스 — 그대로(감쌀 하네스가 없다).
  //  #4213 T11 — 수집 실행 세션은 판이 러너 하나다(셸로 감싸지 않는다 — 셸이 남으면 판이 안 닫혀 컨테이너가 안 걷힌다).
  const launch = input.collectRun
    ? collectPaneArgv(input.collectRun.dir)
    : input.loginFor
      ? (harnessLoginArgv(input.loginFor) ?? cmd)
      //  #4695 T5 — 하네스 종료 규칙을 따르는 세션(매니지드 ∧ 사람 세션 ∧ claude·codex·agy)은 런처 ①②③(비정상 종료 처리)을 쓴다.
      //   그 밖(셀프호스트·위탁·앱·grok·opencode)은 종전 런처 그대로 — 셸로 떨어진다.
      //  #6999 — 격리 실행(node/guest-ai guestMember)은 중앙의 로그인을 빌려 쓴다. 실패 안내가 거기서 로그아웃하라고 하지 않게 한다.
      : harnessLaunchArgv(harness.key, cmd, process.platform, { stopRule: input.kind === "human" && tmuxInSessionContainer(tenantSlug()), resumeArgc, resume: input.resume, lent: !!process.env.LIVELY_GUEST_MEMBER });
  //  #6811 — 샌드박스에서 띄울 명령. 비밀값을 저장한 사람이 직접 연 세션이면 그것을 넣고 띄운다. 노드에는 DB 가 없어 게이트웨이가 미리 실어 보낸 답을 쓴다.
  const boxed = await launchWithSecrets(launch, {
    sandbox: !!osUser, kind: input.kind,
    saved: () => (input.preissued ? input.preissued.secrets : gatewayCapability("memberHasSessionSecrets")?.(ownerId(user))),
  });
  const invites = await validInvites(input.invites, ownerId(user));
  // 이름(#1808) — ① 사람이 준 이름 ② 없으면 **첫 지시**로 짓는다 ③ 그것도 없으면 id(= '아직 이름 없음' 표식. 근거는 아래 tmux(args) 뒤 주석).
  //  #2545 — 선언을 여기로 올렸다: 새 경로는 desired 행을 new-session **전**에 쓴다(생성 순서 역전). 값은 종전과 같다.
  const label = cleanLabel(input.label) || cleanLabel(sessionNameFromPrompt(input.initialPrompt || "")) || id;
  //  #4418 — 있던 세션을 잇는 길(복원·전환)은 저장된 이름과 함께 그 출처를 싣고 온다(CreateInput.labelSource) — 그대로 잇는다.
  const labelSource: LabelSource = openingLabelSource(cleanLabel(input.label), label, id, input.labelSource);
  const createdSec = Math.floor(Date.now() / 1000);
  // 중앙의 종료 표식과 실행기에 같은 공개 번호를 넣는다. 노드에는 실행별 훅 자격이 먼저 발급된다.
  const endReportId = !onNode() && !input.collectRun && !input.loginFor && harness.key !== "shell" && input.kind !== "managed"
    ? crypto.randomBytes(16).toString("hex") : "";
  const home = osUser ? `${MEMBER_HOME_BASE}/${osUser}` : (process.env.HOME || os.homedir());
  // 격리 환경에서는 고른 것이 없는 대화도 자기 자격을 파일로 받는다. 서버가 어느 대화의 요청인지 알아야 담당에서 뺀 앱과 이 대화에서 끈 앱을 막는다.
  //  범위는 싣지 않는다. 실행기는 구성원의 설정 폴더와 지금의 훅을 그대로 쓴다. 자격을 만들지 못하면 종전처럼 구성원의 로그인으로 연다.
  const ownFile = osUser && !assetScope && !input.appId && input.kind === "human" && supportsSessionIsolation(harness.key) ? sessionTokenFilePath(id, home) : null;
  let own = ownFile ? await (async () => {
    const pre = input.preissued?.id === id ? input.preissued : null;
    const hook = pre?.hookToken ?? await mintSessionHookToken(ownerId(user), id), mcp = pre?.mcpToken ?? await mintSessionMcpToken(ownerId(user), id);
    return hook && mcp ? { hook, mcp } : null;
  })().catch((e: unknown) => {
    console.warn(`[terminal] 대화별 자격을 만들지 못했다(${id}) — 구성원의 로그인으로 연다:`, (e as Error)?.message ?? e);
    return null;
  }) : null;
  let endReportShared = !!osUser && !assetScope && !own;
  //  desired-state 행(#1059 E) — 두 자리에서 쓴다(새 경로: 컨테이너 확보 전 · 옛 경로: 종전대로 생성 뒤). 한 벌로 둔다.
  const desiredRow = (): SessionStateInput => ({
    id, owner: ownerId(user), label, harness: harness.key, dir: target,
    root_key: rootKeyUsed || null, subpath: subpathUsed || null,   // 복원은 사용자가 고른 같은 workspace 좌표로 돌아간다.
    flags: appliedFlags, auto_approve: !!input.autoApprove, invites,
    project_id: input.projectId || null, project_src: input.projectId ? (input.projectSrc === "org" ? "org" : "v6") : null,
    read_only: !!input.readOnly, incognito: !!input.incognito,
    write_vis: input.writeVis ?? null, restrict_read: !!input.restrictRead,
    app_id: input.appId || null,   // #1780 D4 — 앱 세션 desired-state 미러(복원이 앱 축을 잃지 않게)
    kind: input.kind,               // #2162 — 종류는 태어날 때 정해진다(복원이 되살린다)
    creation_origin: input.creationOrigin,
    label_source: labelSource,     // #1979 — 이름 걸쇠. INSERT 때만 정해진다(복원은 저장된 출처를 유지)
    created: createdSec, last_busy: null,
    //  #4783 — 이 판이 끝을 보고하는 런처로 뜨나(그래야 «사유 없이 사라짐» 을 고장으로 읽을 수 있다 — SessionStateInput.end_mark 머리말).
    end_mark: launchReportsEnd(launch),
    end_report_id: endReportId || undefined,
    end_report_shared: endReportShared,
  });
  let mirrored = false;   // #2545 — 새 경로가 행을 먼저 썼나(뒤쪽 미러를 건너뛰고, 실패하면 지운다)
  //  #4694 — 실패 되돌림이 행을 지워도 되나. 같은 id 복원(reuseId)의 행은 **이 호출 전부터 있던** 복원 좌표다 — 지우면
  //   되살리기 한 번 실패가 그 세션을 목록에서 영영 지운다(대화 매핑·이름·소속까지). 그때는 행을 남기고 판만 되돌린다.
  //  #4783 — 같은 id 되살리기가 실패하면 지난 판의 끝난 사유도 되돌린다(판 시작 upsert 가 지웠다 — restoreSessionEndNote 머리말).
  let prevEnd: Awaited<ReturnType<typeof sessionEndForRestore>>;   // undefined = 읽지 않았다(새 id · 행 쓰기 전) — 되돌릴 것이 없다
  const dropOwnRow = (): Promise<void> => (mirrored && !reuseId ? deleteSessionState(id).catch(() => undefined)
    : mirrored && reuseId && prevEnd !== undefined ? restoreSessionEndNote(id, prevEnd).then(() => undefined, () => undefined)
    : Promise.resolve());
  //  #3891 — 복원이 이어받는 대화를 **desired 행이 선 그 자리에서** 함께 적는다(CreateInput.carryConv 머리말).
  //   왜 여기서: 복원 요청은 판이 뜬 뒤 뒷정리 전에 끊길 수 있다(실측 2026-09-11 — 롤 SIGTERM 15ms 뒤 메타 relay 사망).
  //   그러면 떠 있는 세션이 대화로 찾아지지 않아, 다시 부른 복원이 같은 대화로 세션을 **하나 더** 만든다.
  //   best-effort — 못 적어도 세션은 뜬다(복원 라우트의 carryConvMapping 이 뒤에서 다시 적고, 훅도 곧 같은 값을 보고한다).
  //   행이 나중에 지워지면(판 실패) 이 값도 그 행과 함께 사라진다 — 따로 치울 것이 없다.
  const carryConvNow = async (): Promise<void> => {
    const c = input.carryConv;
    if (!c?.convId || onNode()) return;   // 노드엔 DB 가 없다(노드 복원은 게이트웨이 릴레이가 매핑을 적는다)
    await setClaudeSessionId(id, c.convId, ownerId(user), c.transcriptPath ?? null)
      .catch((e) => { console.warn(`[terminal] 복원 대화 매핑 선기록 실패(${id}) — 뒤 승계가 다시 적는다:`, (e as Error)?.message ?? e); });
  };
  const claudeProfile = !osUser && (sharedHomes || (process.env.LIVELY_MULTIPROFILE !== "0" && !input.hostProfile))
    ? sharedHomes?.claudeRoot ?? profileConfigDir(user) : null;
  // 키트가 홈에 설치했던 웍스 자산을 가린 뒤, 이 판에서 고른 것만 위의 플러그인과 훅으로 싣는다.
  const view = sessionHarnessHome({
    harness: harness.key, home, sessionId: id, scope: assetScope,
    profile: harness.key === "claude" ? claudeProfile : sharedHomes?.codexHome,
    manifestHome: !osUser ? process.env.LIVELY_HOME : undefined,
    workspace: tenantSlug(),
  });
  const harnessHome = (harness.key === "claude" ? claudeProfile : sharedHomes?.codexHome) || path.join(home, "." + harness.key);
  const checkKit = (at: ExecAt | null, mounted = false) => prepared && sessionKitReady(
    at || harness.key === "claude" ? home : process.env.LIVELY_HOME || home, at,
    { harness: harness.key, source: mounted && view ? view.dir : harnessHome, scope: prepared });
  const args = ["new-session", "-d", "-s", id];
  // 한글(멀티바이트) 편집 정상화 — pane 에 UTF-8 로케일 주입(#633). 세션스코프 -e 라 전역/타세션 누수 없음.
  //  격리(box-spawn=sudo)·비격리 두 분기 공통으로 먼저 넣는다(sudo 기본 env_keep 이 LANG/LC_* 를 보존). 근거는 PANE_LOCALE 주석.
  args.push("-e", `LANG=${PANE_LOCALE}`, "-e", `LC_CTYPE=${PANE_LOCALE}`, "-e", `LC_ALL=${PANE_LOCALE}`);
  // 시간대(#778) — pane(셸·클로드코드 등)이 **조직 시간대**의 로컬 시각을 보게 한다. 박스 OS TZ 는 대개 UTC 라
  //  안 주면 클로드코드의 크레딧 리셋 안내 등이 UTC 로 뜬다(클로드코드는 Intl.DateTimeFormat().resolvedOptions()
  //  .timeZone = TZ env 를 읽는다 — 바이너리 실측). OS 전역 TZ(timedatectl)를 바꾸지 않고 세션스코프로만 푼다:
  //  게이트웨이는 비-root 서비스 유저고, 박스의 OS 전역 상태는 고객 소유라 침습하지 않는다.
  //  ⚠ 격리(sudo → box-spawn) 분기는 sudo 의 env_reset 이 env 를 털 수 있어 sudoers 가 TZ 를 명시 보존한다
  //   (deploy/linux/sudoers-lively). 구 sudoers 면 미보존 → 시스템 TZ 폴백 = 종전 동작(무회귀).
  //  ⚠ pane env 는 exec 시점 고정 → **새 세션**부터 적용(#633 과 동일 — 옛 세션은 재생성 시 정상화).
  args.push("-e", `TZ=${await orgTimezone()}`);
  // 세션 신원(#852) — 이 pane 안에서 도는 AI 가 작업(activity)을 기록할 때 **어느 세션에서 한 일인지**를
  //  게이트웨이가 스스로 알게 한다. 지금까진 session_id 를 AI 자기보고에만 맡겨 아무도 안 넘겼고(전 기간 box- 형식 1건),
  //  그래서 "그 작업을 한 터미널에 바로 들어가기"도 "프로젝트 타임라인의 세션 추론"(org/store.ts)도 죽어 있었다.
  //  경로: 이 env → 하네스 MCP 설정 헤더 `x-lively-session: ${LIVELY_SESSION_ID}` → org/auth/agent-identity.sessionFromHeaders.
  //  author_agent 를 접속 헤더로 식별하는 것(#182)과 같은 자리·같은 원리 — 자기보고가 아니라 게이트웨이 권위.
  //  ⚠ pane env 는 exec 시점 고정 → **새 세션부터** 적용(LANG #633·TZ #778 과 동일 성질. 옛 세션은 재생성 시 정상화).
  //  ⚠ 격리(sudo → box-spawn) 분기는 env_reset 이 털어가므로 sudoers 가 명시 보존해야 한다(deploy/linux/sudoers-lively).
  //   구 sudoers 면 미보존 → 헤더 빈 값 → 미기록 = 종전 동작(무회귀).
  args.push("-e", `LIVELY_SESSION_ID=${id}`);
  // 자격은 범위 파일에만 있다. 격리 대화에는 사용자 전환 뒤 하네스 실행 명령에서 파일 표시와 시도 번호를 붙인다.
  const reportAttempt = input.seat?.attempt ?? input.reportAttempt ?? "";
  if (!osUser) {
    args.push("-e", `LIVELY_SESSION_ATTEMPT=${reportAttempt}`);
    if (assetScope) args.push("-e", "LIVELY_ASSET_SCOPE=" + JSON.stringify(assetScope));
  }
  if (onNode() && process.env.LIVELY_GATEWAY_URL) {
    args.push("-e", "LIVELY_GATEWAY_URL=" + process.env.LIVELY_GATEWAY_URL);
    if (process.env.LIVELY_LINK_KEY) {
      args.push("-e", "LIVELY_HOME=" + process.env.LIVELY_HOME);
      args.push("-e", "LIVELY_MACHINE_HOME=" + process.env.LIVELY_MACHINE_HOME);
      args.push("-e", "LIVELY_LINK_KEY=" + process.env.LIVELY_LINK_KEY);
    }
  }
  // #2162 — **훅이 읽는 유일한 종류 신호.** 종전엔 서버만 알고(managed·loginFor·appId) pane 엔 안 나가서,
  //  훅은 `LIVELY_TASK_WS` 같은 부산물을 스니핑해 종류를 되짚어야 했다. 이제 한 축이다.
  args.push("-e", `${SESSION_KIND_ENV}=${input.kind}`);
  // #4418 — 이 세션 이름의 출처. 이름짓기 안내 훅이 이미 정해진 이름(human·agent)이면 세션 이름짓기를 안내하지 않는다(SESSION_LABEL_SOURCE_ENV 머리말).
  args.push("-e", `${SESSION_LABEL_SOURCE_ENV}=${labelSource}`);
  // 화면 테마(#1683) — 이 pane 안에서 도는 하네스·TUI 가 **배경에 맞는 색**을 고르게 한다.
  //  두 경로로 알린다(둘 다 터미널이 앱에게 알려주는 표준 방식이고, 어느 쪽을 읽는지는 도구마다 다르다):
  //   · COLORFGBG — 오래된 관습(vim/neovim 의 background 자동판정, less 등). "<fg>;<bg>" ANSI 번호.
  //   · LIVELY_THEME — 우리 훅·스킬이 읽는 명시 값(위 관습은 값이 모호해 해석이 갈린다).
  //  ⚠ 하네스의 설정 파일(theme 키)은 고치지 않는다 — 그건 사람의 선택이고 킷이 보존하는 값이다(CreateInput.theme 주석).
  //   대신 xterm 이 OSC 11 질의에 실제 배경색을 답하므로(터미널 화면이 그 색을 싣는다) 배경을 물어보는 TUI 는
  //   이 env 없이도 맞게 고른다 — env 는 '물어보지 않는' 도구를 위한 보강이다.
  //  ⚠ pane env 는 exec 시점 고정 → **새 세션부터** 적용(LANG #633·TZ #778·SESSION_ID #852 와 같은 성질).
  //   즉 이미 떠 있는 세션의 하네스는 테마를 바꿔도 그대로다 — 그 세션을 다시 만들어야 바뀐다.
  args.push(...themeEnvArgs(input.theme));
  args.push(...harnessThemeEnvArgs(harness.key, input.theme, process.platform));   // 하네스가 env 로 테마를 받는 경우(#1683 후속) · win32 는 안 얹는다(#3626)
  // 테넌트 소속(#1437 v1 5단계) — 게이트웨이 하나가 여러 워크스페이스를 서비스할 때, **세션 spawn 훅이
  //  어느 테넌트의 브로커 소켓에 붙어야 하는지**를 알려준다. 훅은 게이트웨이 프로세스의 env 를 물려받는데
  //  공유 게이트웨이에서는 그 env 가 전역이라 테넌트를 구분할 수 없다 — 세션스코프 -e 가 유일한 통로다.
  //  단일 테넌트 배포에서는 컨텍스트가 없어 **아무것도 안 넣는다**(무회귀).
  //  ⚠ 이 값이 없는데 훅이 테넌트별 소켓을 기대하면 훅이 실패해야 한다(조용한 폴백 금지) — 그건 훅 쪽 계약이다.
  if (slug) args.push("-e", `LVLY_TENANT_SLUG=${slug}`);
  //  #6705 — 바로 뜨는 세션이 미리 잡아 둔 자리를 쓴다. 행 · 홈을 만들기 전에 본다 — 반납했거나 만료된 자리로 늦게 온 기동은 아무것도 남기지 않는다.
  //   컨테이너로 뜨는 세션(inside)의 자리는 브로커가 확보 때 본다.
  if (input.seat && !inside) {
    try { takeNativeSeat(input.seat, id); }
    catch (e) { throw new HttpError(409, (e as Error).message); }
  }
  //  #5648 — 세션 컨테이너 안 codex 는 SQLite 를 공유 홈이 아닌 컨테이너 안에 둔다(공유 9p 위 WAL 손상 → 이어 열기 실패). 근거는 catalog.ts.
  args.push(...harnessStateEnvArgs(harness.key, { inSessionContainer: inside }));
  //  #4684 — 붙은 앱 폴더 능력(게이트웨이 전용 — 노드에는 없어 아무것도 안 한다). 새 id 복원이면 옛 세션의 붙은 앱을 이 id 로 넘긴다
  //   (앱 칸·store_* 가 이 기록을 본다 — 컨테이너 안 tmux 든 아니든 같다). 검증을 다 지난 **뒤**, 만들기 직전이다 — 검증에서 막힌
  //   복원(잠긴 폴더 등)이 한 번도 안 뜬 id 에 붙은 앱을 남기지 않게. 만들기가 실패하면 되돌린다(dropCarried). 실패해도 세션은 뜬다.
  const appFolders = gatewayCapability("sessionAppFolders");
  let carried: SessionCarry | undefined;
  const carryFolders = async () => {
    if (appFolders && input.carryAppsFrom && input.carryAppsFrom !== id) {
      carried = await appFolders.carry(input.carryAppsFrom, id).catch((e) => {
        console.warn(`[terminal] 붙은 앱 승계 실패(${input.carryAppsFrom} → ${id}) — 세션은 계속:`, (e as Error)?.message ?? e);
        return undefined;
      });
    }
  };
  // 컨테이너를 요청할 때는 붙일 폴더를 이미 알아야 한다. 네이티브의 전용 자격과 설정은
  // 판을 열기 직전까지 검사하므로, 검사를 통과한 뒤에만 새 번호로 앱과 담당을 옮긴다.
  const deferNativeCarry = !osUser && !!assetScope;
  if (!deferNativeCarry) await carryFolders();
  const dropCarried = (): Promise<void> => carried?.rollback().catch(() => undefined) ?? Promise.resolve();
  //  #6933 — 직접 고르지 않은 담당은 새 번호의 행에 적으므로 행이 선 뒤에 넘긴다. 늦으면 첫 요청이 바뀐 기본 담당의 글을 받는다. 못 넘기면 복원 뒷정리가 다시 적는다.
  const carryHeldNow = async (): Promise<void> => {
    const from = input.carryAppsFrom ?? input.carryHeldFrom;
    if (from && from !== id) await appFolders?.carryHeld(from, id)
      .catch((e) => { console.warn(`[terminal] 담당 승계 실패(${from} → ${id}) — 뒤 승계가 다시 적는다:`, (e as Error)?.message ?? e); });
  };
  // 실행 모드 세션(#1007+) — 이 pane 의 하네스만 그 모드로. MCP 헤더 `x-lively-mode: ${LIVELY_MODE:-}` 가 이 env 를 확장해
  //  게이트웨이가 이 세션의 요청에만 모드를 강제한다(readonly=쓰기 툴 소거 · incognito=lively 전체 차단). **per-session env 라 동시 실행 세션 중 이것만, 나머지는 정상**(사용자 요구).
  //  ⚠ pane env 는 exec 시점 고정 → **새 세션부터** 적용(LANG #633·TZ #778·SESSION_ID #852 와 동일 성질).
  //  ⚠ 격리(sudo → box-spawn) 분기는 env_reset 이 털어가므로 sudoers 가 LIVELY_MODE(+전이기 구 LIVELY_READONLY/INCOGNITO)를 명시 보존해야 한다(deploy/linux/sudoers-lively).
  if (input.trackEffects) args.push("-e", "LIVELY_EFFECTS=1");
  args.push(...modeEnvArgs(input)); // 분기·전이기 dual-env 는 modeEnvArgs(순수·단위테스트됨)에
  // #1780 D3 — 앱 세션이면 LIVELY_HOME=<private app home>·LIVELY_APP_ID=<id>(위 앱 블록에서 조립). 일반 세션은 빈 배열=무변경.
  //  ⚠ LANG·TZ·SESSION_ID 와 같은 세션스코프 -e 성질(exec 시점 고정, 새 세션부터 적용). 격리 분기 env_keep 는 별도 PR3d.
  args.push(...appEnv);
  // 공유 빌드 캐시(#813 T3) — 생태계별 다운로드/의존성 캐시를 박스 전역 한 곳으로. LANG/TZ 와 같은 세션스코프 -e
  //  (전역/타세션 누수 없음). 목적은 부피 감소가 아니라 **회수를 싸게 만드는 것**: 워크트리 파생물을 회수해도
  //  캐시가 warm 이라 재설치가 금방 끝난다. 부수로 멤버 격리(#524)로 갈린 홈들의 캐시 중복도 하나로 접는다.
  //  ⚠ pane env 는 exec 시점 고정 → **새 세션**부터 적용(LANG·TZ 와 같은 성질).
  //  ⚠ 셸 rc 가 같은 변수를 다시 설정하면 rc 가 이긴다 = 고객의 명시 설정이 우선(비파괴).
  //  관리탭에서 끌 수 있다(저장소·로그 → 공유 빌드 캐시). 꺼져 있으면 빈 객체 = 아무것도 안 바꾼다(무회귀).
  let freezableScope = false;
  try {
    const sp = await effectiveStoragePolicy(loadStoragePolicy);
    args.push(...sessionMaxFileEnvArgs(sp.session_max_file_gb));
    freezableScope = sp.session_disk_freeze_enabled;
    const cacheEnv = sessionCacheEnv(sharedRoot().base, {
      enabled: sp.shared_cache_enabled,
      relocateHome: sp.shared_cache_relocate_home,
    });
    //  #2545 — 새 경로(세션 컨테이너 안 tmux)엔 싣지 않는다: 이 값의 경로는 게이트웨이 뷰라 세션 컨테이너에 없고, 옛 경로에서도
    //   (옛 경로의) 세션 spawn 훅도 이 값을 하네스에 넘기지 않았다 — 하네스가 보는 env 를 그대로 둔다.
    if (!inside) for (const [k, v] of Object.entries(cacheEnv)) args.push("-e", `${k}=${v}`);
  } catch (err) {
    // 정책을 못 읽어도 세션 생성을 막지 않는다 — 캐시 공유는 최적화지 필수 기능이 아니다.
    console.warn(`[terminal] 공유 캐시 env 주입 생략(비치명): ${err instanceof Error ? err.message : String(err)}`);
  }
  // 구성원 격리(#524): 프로비저닝된 멤버면 셸/하네스를 그 멤버 OS 계정으로 내린다(drop-priv, osUser 는 위에서 구함).
  //  → 자격증명이 멤버 홈(700)에 uid 경계로 격리. CLAUDE_CONFIG_DIR 주입 불요(멤버 자기 $HOME/.claude 로 네이티브 격리 — #346 흡수).
  //  미프로비저닝/off = 아래 else(기존 단일-유저 + #346 멀티프로필). seam 한 곳에서만 분기(무회귀).
  if (osUser) {
    // ⚠ tmux -c 를 안 쓴다: -c 는 게이트웨이 권한으로 chdir 해 멤버 700 홈에 못 들어간다('chdir(2) failed: Permission denied' 반복).
    //  대신 box-spawn 이 --cwd 로 멤버 uid 에서 cd 한다. cmd 빈 배열(셸)이어도 wrapper 가 로그인 셸을 띄운다.
    // #1059 D — per-session cgroup 메모리 캡: 관리탭/env 로 캡이 설정되면 cg 로 넘긴다(→ wrapAsMember 가
    //  box-cgspawn 경유로 systemd-run --scope 격리). 캡이 없어도 디스크 위험 동결이 켜져 있으면 캡 없는 scope 로 띄운다.
    //  정책을 못 읽어도 세션 생성을 막지 않는다 — 메모리 캡은 방어책이지 세션 생성의 필수 전제가 아니다.
    let cg: CgroupLimit | undefined;
    try {
      const mp = await effectiveSessionMemoryPolicy(() => getRuntimeConfig().then((c) => c.session_memory_policy));
      if (mp.per_session_high_mb > 0 || mp.per_session_max_mb > 0 || mp.per_session_request_mb > 0) {
        // #2120 — 예약치는 캡과 별개로 실린다(설정 시에만 argv 에 끼어 구버전 훅과 호환된다).
        cg = { highMb: mp.per_session_high_mb, maxMb: mp.per_session_max_mb, requestMb: mp.per_session_request_mb };
      }
    } catch (err) {
      console.warn(`[terminal] 세션 메모리 정책 조회 생략(비치명): ${err instanceof Error ? err.message : String(err)}`);
    }
    //  #4213 T11 — 수집 실행은 일반 세션 정책 대신 **수집 세션 크기 정책**을 쓴다(기본 상한 1,024 · 예약 640, 관리 화면에서 바꾼다).
    //   한 사람의 대화 세션과 나눠 쓰지 않으려고 따로 띄우는 자리라, 크기도 따로 정한다. 조회가 실패해도 던지지 않는다(캐시 → 기본값).
    if (input.kind === "collect") {
      const lim = await effectiveCollectSessionPolicy(getCollectSessionPolicy);
      cg = { highMb: 0, maxMb: lim.max_mb, requestMb: lim.request_mb };
    }
    if (!cg && !inside && freezableScope) cg = SCOPE_WITHOUT_CAPS;
    if (inside) {
      // ── #2545 (3단계) 새 경로 — 생성 순서 역전: ① DB desired 행 → ② 브로커에 세션 컨테이너 → ③ 멤버 홈 준비 → ④ 그 안에서 tmux ──
      //  종전엔 판(pane)이 먼저 뜨고 그 안의 spawn 훅이 컨테이너를 요청했다(닭과 달걀 — PTY 두 겹·dtach·exec 한 홉의 뿌리).
      //  ① 행을 먼저 쓴다 — 브로커 장부(#2544)가 이 세션을 처음부터 «원한다» 로 보게(회수 ② 가 새 컨테이너를 고아로 오판하지 않게).
      //   best-effort 는 종전과 같다(DB 가 죽어도 세션은 뜬다). 상시세션(managed)은 종전대로 행이 없다(#1059 E).
      if (input.kind !== "managed") {
        //  #4783 — 같은 id 되살리기면 지난 판의 끝난 사유를 먼저 쥐어 둔다(실패하면 dropOwnRow 가 되돌린다). 못 읽으면 되돌릴 것도 없다.
        if (reuseId) prevEnd = await sessionEndForRestore(id).catch(() => undefined);
        try { await upsertSessionState(desiredRow()); mirrored = true; }
        catch (e) { console.warn(`[terminal] 세션 desired-state 미러 실패(${id}) — 세션은 계속:`, (e as Error)?.message ?? e); }
        if (mirrored) await carryConvNow();   // #3891 — 판을 띄우기 **전에** 대화까지 적어 둔다
        if (mirrored) await carryHeldNow();
        //  #4694 — 같은 id 복원: 지난 판의 «끝났다» 표식을 컨테이너를 청하기 **전에** 지운다 — 장부가 이 세션을 처음부터
        //   «원한다» 로 보게(바로 위 ① 과 같은 이유 · reviveSessionState 머리말).
        if (mirrored && reuseId) await reviveSessionState(id, ownerId(user)).catch((e) => console.warn(`[terminal] 같은 id 복원 표식 정리 실패(${id}) — 세션은 계속:`, (e as Error)?.message ?? e));
      }
      //  #4684 — 붙은 앱 폴더. 새 id 복원이면 옛 세션의 붙은 앱을 먼저 넘기고, 이 세션에 붙어 있어야 할 앱 목록을 확보에 싣는다
      //   (브로커가 새 컨테이너에 붙인다 — 같은 id 복원·다른 노드로 옮겨 앉아도 같은 길). 못 읽으면 목록을 안 싣는다 — 브로커가 앱 폴더를
      //   건드리지 않을 뿐 세션은 뜬다(붙이기·떼기 때 다시 맞춘다). 노드에는 능력이 없어 아무것도 안 한다.
      let folderApps: string[] | undefined;
      if (appFolders) {
        folderApps = await appFolders.listFor(id).catch((e) => { console.warn(`[terminal] 붙은 앱 폴더 목록 실패(${id}) — 세션은 계속:`, (e as Error)?.message ?? e); return undefined; });
      }
      //  ② 컨테이너 — ensure 훅(매니지드: 브로커 /lvly/session/ensure). 실패는 **실패다**: 방금 쓴 행을 지우고 503.
      //   옛 경로로 조용히 접지 않는다(옛 판/새 판이 섞인 반쪽 상태가 가장 나쁘다 — tmux-relocation-plan 규율 1).
      const ensureStartedAt = Date.now();   // #4786 — 만든 뒤 기록이 그사이의 맞추기 기록을 덮지 않게(afterSessionCreate)
      try {
        const made = await ensureSessionContainerViaRelay(sessionEnsureArgv(slug), {
          sessionId: id, osUser, cwd: target,
          memMb: cg?.maxMb && cg.maxMb > 0 ? cg.maxMb : (cg?.highMb ?? 0),   // 옛 spawn 훅과 같은 셈(max 없으면 high, 0 = 브로커 기본)
          memRequestMb: cg?.requestMb ?? 0,
          tmux: "inside",
          ...(reuseId ? { fresh: true } : {}),   // #4694 — 같은 id 복원은 늘 새 자리(SessionEnsureRequest.fresh 머리말)
          //  #4684 — 붙어 있어야 할 앱 폴더(SessionEnsureRequest.apps 머리말). 비었으면 싣지 않는다 — 새 컨테이너엔 뗄 것이 없다.
          ...(folderApps && folderApps.length ? { apps: folderApps } : {}),
          //  #6705 · #6706 — 옮겨 온 대화는 미리 잡아 둔 자리에서, 제 시도의 이름으로 뜬다.
          ...(input.seat ? { attempt: input.seat.attempt, seat: { reservation: input.seat.reservation } } : {}),
        });
        //  #6705 — 예약을 모르는 옛 브로커는 이 요청을 보통 기동으로 읽는다. 그렇게 뜬 컨테이너에는 임대도 폐기도 듣지 않으므로 쓰지 않는다
        //   (아직 아무것도 돌지 않는다. 브로커가 유휴로 거둔다).
        if (input.seat && made.attempt !== input.seat.attempt) throw new Error("이 컴퓨터의 실행기가 자리 예약을 모르는 옛 판입니다");
        //  #4684 — 만들 때 못 붙인 것은 흔적을 남긴다(세션은 뜬다). 그리고 만드는 사이 붙인 앱이 바뀌었으면 한 번 더 맞춘다
        //   (그 사이의 붙이기·떼기는 컨테이너가 없어 «not-running» 이었다).
        const ma = made.apps as { supported?: unknown; failed?: unknown } | undefined;
        if (folderApps?.length && (!ma || ma.supported !== true || (Array.isArray(ma.failed) && ma.failed.length))) {
          console.warn(`[terminal] 앱 폴더를 다 못 붙였다(${id}) — 세션은 계속:`, ma ? JSON.stringify(ma).slice(0, 300) : "브로커가 앱 폴더를 모른다(이 기능 전 판)");
        }
        if (appFolders) appFolders.afterCreate(id, folderApps, made.apps, ensureStartedAt);
      } catch (e) {
        await dropOwnRow();
        await dropCarried();
        throw seatFailure(e, onNode());
      }
    }
    //  ③ 멤버 홈 준비 — **컨테이너가 선 뒤**다(#3668 T2, prepareMemberHome 머리말). 새 경로면 그 세션의 컨테이너 안에서,
    //   옛 경로(셀프호스트 격리)면 종전 멤버 경계에서 돈다. 어느 쪽이든 판 명령(아래 ④)보다 앞이라 하네스가 보는 홈은 그대로다.
    const memberAt = inside ? { osUser, sessionId: id } : osUser;
    let isolatedReportId = endReportId;
    await prepareMemberHome(user, memberAt);
    if (assetScope) {
      try {
        if (!await checkKit(memberAt)) {
          throw new HttpError(409, "실행 계정에 설치된 라이블리에서 대화별 설정을 확인하지 못했습니다. 라이블리를 업데이트한 뒤 다시 열어 주세요.");
        }
        const hook = input.preissued?.hookToken ?? await mintSessionHookToken(ownerId(user), id);
        const mcp = input.preissued?.mcpToken ?? await mintSessionMcpToken(ownerId(user), id);
        const file = sessionTokenFilePath(id, appSessionHome ?? home);
        if (!hook || !mcp || !file) throw new Error("이 대화의 실행 자격을 확인할 수 없습니다.");
        isolatedReportId ||= hookReportId(hook);
        await memberMkdir(osUser, path.dirname(file));
        await memberWriteFile(osUser, file, JSON.stringify({ hook, mcp, assetScope, at: Date.now() }), 0o600);
      } catch (err) {
        if (inside) await dropOwnRow();
        await dropCarried();
        throw err;
      }
    } else if (ownFile) {
      const put = (): Promise<void> => memberWriteSecretFile(osUser, ownFile, JSON.stringify({ ...own, at: Date.now() }));
      if (own) {
        // 폴더는 처음 한 번만 없다. 멤버 경계 왕복이 느려 먼저 써 보고, 못 썼을 때만 만든다.
        try { await put().catch(() => memberMkdir(osUser, path.dirname(ownFile)).then(put)); isolatedReportId ||= hookReportId(own.hook); }
        catch (e) {
          console.warn(`[terminal] 대화별 자격을 적지 못했다(${id}) — 구성원의 로그인으로 연다:`, (e as Error)?.message ?? e);
          own = null; endReportShared = true;
          if (mirrored) await upsertSessionState(desiredRow()).catch(() => undefined);
        }
      }
      // 지난 판의 파일은 거둔 자격이다. 남기면 이 판의 훅과 도구가 그 자격으로 거절된다.
      if (!own) await memberRm(osUser, ownFile).catch(() => undefined);
    }
    //   도구는 이제야 이 컨테이너 안에서 답할 수 있다(#6830). 정한 모델은 명령 끝에 붙이고, 먼저 쓴 행도 맞춘다.
    const model = await modelAfterEnsure?.() ?? [];
    if (modelAfterEnsure && mirrored) await updateSessionStateMeta(id, { flags: appliedFlags }).catch(() => undefined);
    const isolatedLaunch = sessionHomeLaunch(view, [...boxed, ...model], reportAttempt, isolatedReportId);
    //  ④ 판 명령
    if (inside) {
      // 컨테이너 안 tmux 가 멤버 uid 로 돌므로 sudo 도 spawn 훅도 없다. box-spawn 이 env 계약·cwd·exec 만 한다.
      args.push(...sessionPaneArgv(target, isolatedLaunch));
    } else {
      // ★ session: true — 여기가 **유일한 세션 spawn** 이다. 파일 브리지 호출들과 구별되어야
      //  세션 spawn 훅(LIVELY_SESSION_SPAWN)이 그쪽까지 가로채지 않는다(terminal-isolation 헤더 참조).
      args.push(...wrapAsMember(osUser, isolatedLaunch, target, cg, { session: true }));
    }
  } else {
    args.push("-c", target);
    // 멀티프로필(#346·#1014): 비격리 경로에서도 **항상 이 멤버 전용 CLAUDE_CONFIG_DIR** 을 준다(공유 폴백 폐기).
    //  왜(#1014): CLAUDE_CONFIG_DIR 을 안 주면 claude 는 호스트 공유 $HOME/.claude.json 을 읽고, 거기 설치 때
    //   구워진 **남의 lively 토큰으로 인증**된다 — 신규/미로그인 프로필이 조용히 타인 계정이 되는 fail-open 구멍.
    //  이제 로그인 전이어도 자기 dir 을 가리킨다: 그 안에서 claude /login 하면 자격이 이 멤버 dir 에만 떨어지고
    //   (닭-달걀 없음), lively MCP(멤버 토큰)는 provisionProfile 이 이 dir 에 굽는다. 절대 남의 신원으로 안 샌다.
    //  ⚠ 세션스코프 -e 만(persistent tmux 서버라 global set-environment 는 세션 간 누수).
    //  유일한 예외 = 단일-유저 kill-switch(LIVELY_MULTIPROFILE=0): 그 박스는 계정이 하나라 공유 config 가 곧 본인이다.
    //  (input.loginProfile 은 이제 기본 동작에 흡수됨 — 항상 dir 을 만들어 주므로 별도 강제 분기 불요.)
    //  #1541 hostProfile — member 노드에서 주인이 여는 세션은 주입하지 않는다(그 PC 의 ~/.claude 가 곧 본인 신원 —
    //   주입하면 빈 프로필이 돼 MCP·훅·로그인이 전부 사라진다). 판정은 게이트웨이가 했다(CreateInput 주석).
    if (sharedHomes) {
      if (harness.key === "codex") {
        // 빈 CODEX_HOME 방지(#6053) — prepareMemberHomes 는 설정 한 줄만 만든다. codex 는 CODEX_HOME 이 있으면 그 폴더만 읽으므로
        //  그 구성원의 codex 세션이 라이블리 MCP · 훅 · 조직 지침 없이 떴다(profile-kit-seed 머리말). claude 쪽 아래 줄과 같은 일이다.
        //  codex 세션에서만 한다 — 처음 한 번은 설치기가 도는 몇 초가 들고, 다른 하네스의 세션은 이 폴더를 읽지 않는다.
        //  best-effort — 못 심어도 세션은 종전대로 뜬다. 아래 훅 신뢰(ensureCodexHooksTrusted)보다 앞이어야 한다.
        await ensureCodexHomeKitWired(sharedHomes.codexHome);
        // 구성원 홈으로 옮기기 전의 대화(#6053) — 복원이 이어받는 대화의 기록이 이 컴퓨터 기본 codex 홈에만 있으면 구성원 홈에 복사한다
        //  (session-fork-copy.adoptHostCodexRollout 머리말). 못 가져와도 세션은 뜬다 — 그때는 런처가 «대화를 찾지 못함» 을 안내한다.
        if (input.resume && input.resumeRollout !== undefined && !input.fork) {
          const hostCodexHome = path.join(process.env.HOME || os.homedir(), ".codex");
          await adoptHostCodexRollout({ hostCodexHome, codexHome: sharedHomes.codexHome, convId: input.resume, reported: input.resumeRollout })
            .then((r) => { if (r !== "present") logger.info({ id, convId: input.resume, result: r }, "codex 이어 열기: 기본 홈의 대화 기록을 구성원 홈으로 가져오기(#6053)"); })
            .catch((e) => logger.warn({ id, convId: input.resume, err: (e as Error)?.message || String(e) }, "codex 이어 열기: 기본 홈의 대화 기록을 가져오지 못했다 — 그대로 띄운다(#6053)"));
        }
      }
      if (view?.key !== "CODEX_HOME") args.push("-e", "CODEX_HOME=" + sharedHomes.codexHome);
      // Mask provider credentials inherited from a long-running host tmux server.
      args.push("-e", "ANTHROPIC_API_KEY=", "-e", "ANTHROPIC_AUTH_TOKEN=", "-e", "CLAUDE_CODE_OAUTH_TOKEN=",
        "-e", "OPENAI_API_KEY=", "-e", "CODEX_API_KEY=");
    }
    if (claudeProfile) {
      const profileDir = claudeProfile;
      await fsp.mkdir(profileDir, { recursive: true, mode: 0o700 });
      // 빈 프로필 방지(#4135) — 노드에는 provisionProfile(게이트웨이 관리자 버튼)이 없어 이 dir 이 훅·MCP 없이 **비어 있었고**,
      //  CLAUDE_CONFIG_DIR 이 있으면 claude 는 홈의 settings.json 을 안 보므로 그 멤버의 모든 세션에서 훅이 통째로 안 돌았다
      //  (세션 단계 보고·업싱크·AGENTS 주입 전부). 판을 띄우기 **전에** 배선을 보장한다 — 첫 턴부터 훅이 돌아야 한다.
      //  best-effort(profile-kit-seed 머리말) — 못 심어도 세션은 종전대로 뜬다.
      await ensureProfileKitWired(profileDir);
      if (view?.key !== "CLAUDE_CONFIG_DIR") args.push("-e", `CLAUDE_CONFIG_DIR=${profileDir}`);
    }
    if (view) {
      if (view.key === "CODEX_HOME") args.push("-e", "CODEX_HOME=" + view.dir);
      else args.push("-e", "CLAUDE_CONFIG_DIR=" + view.dir);
      args.push("-e", "LIVELY_SESSION_HISTORY_ROOT=" + view.history);
      args.push("-e", "LIVELY_NO_AUTO_UPDATE=1");
      if (view.login !== undefined) args.push("-e", "CLAUDE_SECURESTORAGE_CONFIG_DIR=" + view.login);
    }
    // 훅 신원(#1719 후속) — 이 pane 의 훅이 **그 세션 주인**으로 보고하게 한다(대화 uuid 매핑·활동/단계·정상종료).
    //  왜 여기만인지·왜 MCP 신원은 안 바뀌는지는 profiles.mintSessionHookToken 주석. 격리 경로는 멤버 홈의
    //  ~/.lively/token 이 이미 그 멤버 것이고 sudo env_reset 도 지나야 해서 넣지 않는다.
    //  best-effort — 못 구우면 종전대로 공유 토큰으로 떨어진다(무회귀).
    //  #4135 — 노드 세션은 여기가 노드라 굽지 못한다(DB 없음 → 늘 null 이었다). 게이트웨이가 relay 전에 이 id 로 구워 보낸 것
    //   (input.preissued, id 가 위에서 받아 준 그것일 때만)을 그대로 싣는다. 중앙 경로는 종전대로 여기서 굽는다.
    if (assetScope && !await checkKit(null)) {
      throw new HttpError(409, "이 컴퓨터에 설치된 라이블리에서 대화별 설정을 확인하지 못했습니다. 라이블리를 업데이트한 뒤 다시 열어 주세요.");
    }
    const pre = input.preissued && input.preissued.id === id ? input.preissued : null;
    const hookToken = pre ? pre.hookToken : await mintSessionHookToken(ownerId(user), id).catch(() => null);
    if (assetScope && !hookToken) throw new Error("이 대화의 훅 실행 자격이 없습니다.");
    endReportShared = !hookToken;
    if (hookToken) args.push("-e", `LIVELY_TOKEN=${hookToken}`);
    args.push("-e", "LIVELY_SESSION_REPORT_ID=" + (endReportId || hookReportId(hookToken)));
    // MCP 신원(#2234) — 훅과 **같은 이유, 다른 채널**이다. MCP 는 stdio 프록시로 붙고 그 프록시는 매 호출
    //  공유 `~/.lively/token`(= 키트를 깐 사람) 을 읽으므로, 이 pane 의 MCP 가 전부 남의 신원으로 나갔다.
    //  실측 2026-08-27: box-jang-* 세션의 whoami 가 yoon 으로 오고 session_rename 이 "내 세션만…" 으로 거절 →
    //  #1979 세션 자동 이름짓기가 이 박스에서 구조적으로 불가능했다.
    //  ⚠ 훅 토큰과 **따로** 싣는다 — 권한 폭이 다르다(훅=세션 최소권한, MCP=그 멤버가 가진 만큼).
    //  ⚠ 값이 없으면(멤버 미상·scope 0) 아무것도 안 실어 종전 경로(공유 파일)로 떨어진다 — 무회귀.
    // 앱이 연 대화의 도구는 동의한 앱의 자격으로 부른다. 구성원 자격을 실으면 앱의 도구 상한이 적용되지 않는다.
    const mcpToken = appToken ?? (pre ? pre.mcpToken : await mintSessionMcpToken(ownerId(user), id).catch(() => null));
    if (assetScope && !mcpToken) throw new Error("이 대화의 도구 실행 자격이 없습니다.");
    if (mcpToken) args.push("-e", `LIVELY_MCP_TOKEN=${mcpToken}`);
    // #3982 — psmux는 `--`가 없으면 pane argv를 한 PowerShell 명령 문자열로 다시 합친다. 실행 경계를 명시해
    // 대화 안내·설정 같은 공백/따옴표가 셸 문법이나 사용자의 zsh/PowerShell 명령으로 재해석되지 않게 한다.
    // #6137 — Windows 는 첫 칸을 바로 띄울 수 있는 절대 경로로 푼다. psmux 는 맨 이름을 풀 때 확장자 없는 파일
    //  (npm 이 `claude.cmd` 옆에 두는 sh 스크립트)을 먼저 집어 os error 193 으로 세션 생성이 실패했다(win-launch.ts 머리말).
    //  #6704 — 노드의 판은 멈췄다 이을 수 있는 모양으로 띄운다(catalog.seatArgv 머리말).
    const paneArgv = process.platform === "win32" ? resolveWinLaunchArgv(launch, process.env, winLaunchFs) : onNode() ? seatArgv(launch) : launch;
    args.push(...paneLaunchArgv(paneArgv, process.platform));
  }
  // 웹터미널은 xterm.js 로 렌더된다 — pane TERM 을 xterm-256color 로 통일(색 일관성: 격리 세션은 box-spawn 이
  //  강제, 비격리(프로젝트·managed)는 여기 default-terminal 로. 서버 전역이나 '새 pane' 에만 적용=기존 세션 무영향, 멱등).
  //  #3537 — 이 전역 옵션은 **판을 만들기 전에** 서 있어야 한다(새 pane 에만 적용된다). 그래서 new-session 앞에 둔다.
  //  ⚠ #3668 — 판 명령과 **한 왕복으로 안 묶는다.** 전역 옵션은 세션을 지목하지 않아서, 묶으면 중계·브로커의
  //   argv 파서가 뒤의 `new-session -s <id>` 를 못 보고 그 명령이 배치 노드 대신 테넌트 핀 노드로 간다
  //   (근거·실측은 tmux-exec.ts `tmuxSessionRefOf` 머리말).
  //  ⚠⚠ #3739 — **비치명이어야 한다(quiet).** 매니지드에서 이 명령은 **반드시 실패한다**: 세션마다 tmux 서버가
  //   자기 컨테이너 안에 따로 있어 «서버 전역» 이 갈 곳이 없고, 브로커가 그걸 **설계대로** 거절한다
  //   (lvly-cloud `sessionbroker.resolveTmuxTarget` → absent → `can't find session: ? (session container (없음) is gone)`.
  //    그 파일이 «`kill-server`·`set-option -g` 같은 서버 전역 **쓰기**는 종전대로 absent» 라고 못박아 둔 자리다).
  //   #3537 이 이 호출을 `tmuxQuiet`(삼킨다)에서 `tmuxBatch`(던진다)로 옮기면서 그 «설계된 거절» 이 그대로
  //   세션 생성 실패가 됐다 — 2026-09-08 매니지드 롤 뒤 **새 세션이 한 건도 안 열렸다**(실측: 홈 ▸ 중앙 컴퓨터 ▸
  //   시키기 → 위 문구 그대로. `POST /api/ui/terminal/sessions` 로 재현). 던지는 것은 판 명령(`args`)뿐이다.
  const paneTerm: string[] = ["set-option", "-g", "default-terminal", "xterm-256color"];
  // ── 첫 실행 «이 폴더를 신뢰합니까?» 를 미리 지운다(#1631) ──────────────────────────────
  //  그 물음은 stdin 으로 밀어 넣은 **첫 지시를 삼키고** 사람이 Enter 를 칠 때까지 기다리다 CLI 를 끝낸다.
  //  실측 2026-08-31(dev): 온보딩 킥오프 세션이 그렇게 즉사해 대화 id 가 없었고(트랜스크립트 404),
  //   그래서 리브가 서랍마다 만들어 둔 증류기가 **꺼진 채로 남아** 온보딩을 완주한 사람이 지식을 0건 얻었다.
  //   헤드리스(`claude -p`)엔 이 물음이 없어 서랍 분석만 성공하는 «절반» 이 됐다 — API 층에선 안 보인다.
  //  ⚠ 신뢰하는 것은 **라이블리가 만들고 소유하는 폴더**뿐이다 — 사람이 고른 임의 경로를 대신 신뢰해 주지
  //   않는다(그건 보안 결정을 사람 대신 내리는 것이다). 판정은 `autoTrustWorkspace` 하나이고 **아래 첫 지시의
  //   화면 수락층과 같은 값을 쓴다**(그래서 여기서 한 번 내고 내려보낸다).
  //  ⚠ 이 가드가 없으면 어떻게 되나(#2478 — 실제로 그랬다): 위 `mkdir` 은 `recursive:true` 라 **이미 있는
  //   폴더면 아무것도 안 만든다** — 즉 「우리가 방금 만든 폴더」를 보증하지 않는다. `target` 은 사람이 고른
  //   subpath(`resolveRootPath`, `..` 탈출만 거부)도 되므로, 가드 없이 부르면 화면 수락층이 «사람이 답해야
  //   한다» 고 판정한 폴더를 이 층이 파일에 미리 신뢰로 박아 **대화상자 자체가 안 뜬다**(가드 우회).
  //  ⚠ 로그인 상태는 쓰지 않는다(#2232 에서 보류된 판단 그대로).
  //  비치명 — 못 심어도 세션은 뜬다(종전대로 프롬프트가 뜰 뿐). 같은 부류의 선례: ensureGitHome(#522).
  //  신뢰 자동화의 판정은 **한 자리에서만** 낸다(#1867) — 루트 그 자체이거나 그 프로젝트의 canonical 폴더.
  const trustOk = autoTrustWorkspace({ projectId: input.projectId, subpath: subpathUsed, rootKey: rootKeyUsed, kind: input.kind, moved: !!input.trackEffects });
  //  ⚠ 하네스마다 **자리도 형식도 다르다**(#2478) — 표에 있는 하네스만 다룬다(모르는 하네스엔 짐작해 쓰지 않는다).
  if (TRUST_PLANS[harness.key]) {
    //  설정 파일은 그 세션이 **실제로 쓸** 자리다.
    //   · claude — 격리면 멤버 홈, 아니면 **위에서 주입한 그 CLAUDE_CONFIG_DIR**(어긋나면 엉뚱한 파일에 쓴다),
    //     그것도 없으면(hostProfile·MULTIPROFILE=0) 이 호스트의 홈.
    //   · antigravity — 설정 자리를 바꾸는 환경변수가 **없다**(#1689 실측). 늘 그 홈의 `.gemini` 다.
    const codexHome = sharedHomes?.codexHome ?? path.join(home, ".codex");
    const configFile = harness.key === "claude"
      ? path.join(claudeProfile ?? home, ".claude.json")
      : harness.key === "codex"
        ? path.join(codexHome, "config.toml")
        : path.join(home, ".gemini", "antigravity-cli", "settings.json");
    //  ⚠ 부모 디렉터리를 먼저 만든다 — agy 를 한 번도 안 켠 홈엔 `.gemini/antigravity-cli/` 가 아예 없다.
    //   (claude 쪽은 이미 있는 자리라 no-op. 없으면 쓰기가 ENOENT 로 조용히 실패해 신뢰가 안 심긴다.)
    const io: TrustIo = osUser
      ? {
        read: (p) => memberShOut(osUser, `cat '${p.replace(/'/g, "'\\''")}' 2>/dev/null || true`).then((s) => s || null),
        write: async (p, t) => { await memberMkdir(osUser, path.dirname(p)); await memberWriteFile(osUser, p, t, 0o600); },
      }
      : {
        read: (p) => fsp.readFile(p, "utf8").then((s) => s as string | null).catch(() => null),
        write: async (p, t) => { await fsp.mkdir(path.dirname(p), { recursive: true, mode: 0o700 }); await fsp.writeFile(p, t, { mode: 0o600 }); },
      };
    await ensureFolderTrusted(io, configFile, target, trustOk, harness.key);
    //  #4940 — 화면 안에서 로그인을 끝낸 claude 의 첫 실행 안내(글자 스타일 고르기 …)를 넘긴다. 안 넘기면 이 세션이 그 화면에서
    //   기다리고 첫 지시가 영영 «전달하는 중…» 이다(harness-trust.ts ensureClaudeOnboarded 머리말). 폴더 신뢰(trustOk)와는 다른 축 —
    //   계정의 일이라 폴더가 누구 것이든 넣는다. 로그인 전 설정엔 쓰지 않는다.
    //   매니지드(중계)는 키트를 심을 때 이미 넣으므로(member-kit-seed.ts) 거기선 한 번 더 읽지 않는다 — 멤버 경계 왕복마다 0.5~1초다.
    if (harness.key === "claude" && !memberExecConfigured()) await ensureClaudeOnboarded(io, configFile);
    //  ── codex «Hooks need review» 를 미리 지운다 (#4135 후속) ─────────────────────────────
    //  codex 는 훅을 돌리기 전에 그 창으로 신뢰를 받는다. 우리 킷이 심은 훅 21개가 매번 «새 훅» 으로 잡혀
    //   새 세션마다 그 창이 뜨고 **첫 지시가 그 뒤에서 멈췄다**(원준님 실측 2026-09-25). 그 상태에서는 상태
    //   보고·대화 id 매핑·이름짓기 훅도 전부 안 돈다.
    //  ⚠ 세션 안에서는 못 고친다 — 그 창을 통과하지 못하면 훅 자체가 안 돈다(닭과 달걀). 그래서 **여기서** 한다.
    //  ⚠ 우리가 심은 훅만 신뢰한다(codex-hook-trust.isOurHook). 레포에 딸려온 훅까지 신뢰하면 그 창이 막으려는
    //   일을 우리가 대신 하는 것이 된다. 해시는 codex 가 알려 준 값을 옮겨 적을 뿐이다(규격은 비공개).
    if (harness.key === "codex") {
      //  ── codex 시작 «Update available» 창을 미리 없앤다 (#4135 후속) ──────────────────────
      //  이미지의 codex 는 npm 전역 설치라 시작할 때 «업데이트 하시겠습니까» 를 **대화형**으로 묻는다. 커서가
      //   «1. Update now» 에 있고 그 항목은 `npm install -g` 를 돌린다 — 전역 prefix 가 root 소유라 EACCES 로
      //   실패하고 **codex 가 그 자리에서 끝난다**(pane 이 셸이 되고, 사람은 «내가 직접 codex 라고 쳐야 실행된다»
      //   를 본다 — 원준님 실측 2026-09-26, 라이브 캡처). 안 눌러도 창이 남아 첫 지시가 영영 안 들어간다.
      //  ⚠ 폴더 신뢰(trustOk)와 **무관하게** 심는다 — 여기서 정하는 것은 «이 세션에서 업데이트하지 않는다» 이고,
      //   그건 이미지의 계약(업데이트 = 이미지 재빌드)이라 사람의 폴더 선택과 다른 축이다.
      await ensureCodexUpdateCheckOff(io, configFile);
      //  격리면 그 멤버로 중계해 돌리고, 아니면 이 호스트에서 그대로 돌린다(그 홈의 codex 가 답한다).
      // 파일 도우미에는 codex가 없다. 복원할 때도 방금 확보한 세션의 실행 파일을 쓴다.
      const sh = osUser
        ? (cmd: string) => memberShOut(inside ? { osUser, sessionId: id } : osUser, cmd)
        : process.platform === "win32"
        ? () => nativeHooksList(codexHome, resolveWinLaunchArgv(["codex", "app-server"], process.env, winLaunchFs))
        : (cmd: string) => new Promise<string>((res) => {
          void import("node:child_process").then(({ execFile }) => {
            execFile("/bin/sh", ["-c", cmd], { timeout: 20_000, maxBuffer: 8 * 1024 * 1024 }, (_e, out) => res(String(out || "")));
          });
        });
      await ensureCodexHooksTrusted({ io, configFile, codexHome, sh });
    }
  }
  // 첫 화면이 브라우저 연결보다 먼저 그려진다. 생성과 같은 tmux 명령 큐에서 첫 출력을 처리하기 전에 적용한다.
  if (onNode() && process.platform === "darwin" && harness.key === "codex"
      && !input.loginFor && !input.collectRun) {
    args.push(";", ...codexPaneScrollbackOption(id));
  }
  await tmuxQuiet(paneTerm);           // 전역 옵션 먼저(위 ⚠⚠ — 매니지드에선 설계상 거절된다. 세션 생성을 막지 않는다)
  try {
    // 배선·기존 훅의 신뢰 처리를 마친 뒤 실제로 실행할 사용자 자리에서만 준비한다.
    const launchAt = inside && osUser ? { osUser, sessionId: id } : osUser;
    await openSessionHome(id, view, launchAt, async created => {
      if (assetScope && !await checkKit(launchAt, true)) {
        throw new HttpError(409, "대화 준비 중 훅 설정이 달라졌습니다. 다시 열어 주세요.");
      }
      if (inside && osUser && !view && harness.key === "codex" && input.kind === "human"
          && input.resume && !input.fork && !input.incognito && !input.readOnly) {
        await gatewayCapability("restoreCodexCache")?.(osUser, id, input.resume);
      }
      if (deferNativeCarry) await carryFolders();
      return tmux(bindSessionHomeExit(args, launch, id, view, created));
    }, sessionHomeRecovery(id));
  }
  catch (e) {
    //  #2545 — 새 경로는 행을 먼저 썼다. 판이 안 떴으면 지운다(안 지우면 화면에 유령 «중단됨» 이 뜬다). 컨테이너는 브로커 ①(유휴)이 거둔다.
    if (inside) await dropOwnRow();
    await dropCarried();
    throw e;
  }
  // 이름(#1808) — ① 사람이 준 이름 ② 없으면 **첫 지시**로 짓는다 ③ 그것도 없으면 id(= '아직 이름 없음' 표식.
  //  화면은 그때 pane 제목·중앙 기록 첫 지시로 이름 자리를 채우고, 대화가 시작되면 session-autoname 이 진짜 이름을 박는다).
  //  ⚠ 여기에 '프로젝트명'은 없다 — 한 프로젝트 아래 세션이 전부 같은 이름이 되던 뿌리였다(실측 71%).
  //  (label 선언은 위로 올렸다 — #2545. 값·규칙은 그대로다.)
  // #1979 — 이름 옆에 **누가 지었나**를 같이 남긴다. 이게 "한 번만 짓고 고정"의 걸쇠다(session-label-source.ts).
  //  사람이 준 이름 = human(에이전트가 못 덮는다) · 첫 지시 규칙 이름 = rule(에이전트가 한 번 다듬는다) · id = 아직 이름 없음.
  //  ⚠ 복원(restore)도 이 함수를 탄다. 같은 id 복원은 upsert 의 ON CONFLICT 가 label_source 를 손대지 않고
  //   (안 그러면 복원 한 번에 걸쇠가 풀린다. 근거는 session-state.ts 의 그 주석), 새 id 복원·전환은 원래 출처를
  //   CreateInput.labelSource 로 싣고 와 그대로 잇는다(#4418 — 종전엔 저장된 이름이 «받아 온 이름» 이라 human 으로 굳었다).
  //  (labelSource 선언도 위로 — #2545.)
  // ── 세션 메타(@box_*)를 **한 번에** 박는다 (#3537) ──────────────────────────────
  //  종전엔 값 하나에 중계 왕복 하나였다 — 매니지드에서 회당 0.45~1.0초라 이 블록만으로 5~10초였다
  //  (실측 2026-09-04). tmux 는 한 호출에서 `;` 로 여러 명령을 받으므로 **왕복 수를 값 개수에서 떼어낸다**.
  //  실행 순서·실패 의미는 종전 그대로다(앞이 실패하면 뒤는 안 돈다 · 호출 전체가 비-0). 계약·근거는 tmux-exec.ts 머리말.
  //  #3892 — 목록은 session-meta-heal.ts 한 벌이다(표식이 빈 세션을 되채우는 쪽과 같은 목록 — 한쪽에만 더하는 어긋남 차단).
  //   ⚠ 프로젝트 표식은 종전엔 @box_managed **뒤**에 박혔다. 둘은 서로를 안 읽는 독립 옵션이라 한 묶음에 넣었다(#3537).
  const meta = sessionMetaCmds(id, {
    owner: ownerId(user), label, harness: harness.key, kind: input.kind,
    runtime: stampForNew(harness.key),   // @box_runtime — 없앤 대화 모드 세션과 가르는 표식(legacy-chat-session.ts)
    dir: target, autoApprove: !!input.autoApprove, flags: appliedFlags, invites,
    appId: input.appId, projectId: input.projectId, projectSrc: input.projectSrc,
  });
  try { await tmuxBatch(meta); }
  catch (e) {
    //  ★ #3892 — 판은 떴는데 표식을 못 박았다. 그대로 던지면 **표식 없는 세션이 AI 를 돌린 채 남는다** — 사람은 오류를 보고
    //   다시 만들어 세션이 둘이 되고, 남은 쪽은 소유자·하네스 표식이 없어 목록·입구가 조용히 틀린다(실측 2026-09-11:
    //   롤 교대의 SIGTERM 15ms 뒤 이 묶음이 relay «Command failed» 로 죽은 되살리기 — session-meta-heal.ts 머리말).
    //   아래 프로젝트 기록 실패와 같은 근거로 방금 만든 세션만 되돌린다: 사용자 작업 전이고 첫 지시도 아직 큐에 없다.
    //  ⚠ DB 행은 **판이 사라진 것을 확인했을 때만** 지운다. kill 까지 실패했으면(중계가 통째로 끊긴 판) 판이 살아 있을 수 있고,
    //   그때 행까지 지우면 소유자를 아무도 모르는 판이 된다 — 행을 남기면 목록이 표식을 되채운다(collectSessions #3892).
    //  ⓘ 표식은 박혔는데 응답만 잃은 경우에도 되돌린다(재확인 왕복을 두지 않았다). 중계가 한 호출 안에서 재시도로 흡수하는
    //   부류이고, 남는 최악이 «503 뒤 다시 만들기» 라서다 — 위의 ensure·new-session 실패 롤백과 같은 위험 등급이다.
    const gone = await tmuxKill(id).then(() => true, () => false);
    if (gone && inside) await dropOwnRow();
    if (gone) await dropCarried();
    throw new HttpError(503, `세션 표식을 기록하지 못해 세션 생성을 취소했습니다: ${(e as Error)?.message ?? e}`);
  }
  // 상시세션 keep-alive 가 만든 세션이면 **그 상시세션 id 를 박는다**(#2170). 정리기가 나중에 이 세션을 걷어도
  //  되는지 판정하는 유일한 근거다 — 없으면 정리기는 작업 폴더 문자열이 겹친다는 이유만으로 남의 세션을 죽인다.
  //  ⚠ 못 박으면 **방금 만든 세션을 되돌린다**(best-effort 로 삼키지 않는다). 표식 없는 상시세션은 다음 tick 이
  //   '내 것이 아니다'로 보고 또 만드는데, 이 함수는 2분마다 불리므로 그 오판 하나가 곧 **2분당 세션 하나**다
  //   (= #1675 ⑥ 에서 30개까지 늘었던 그 누수 그대로). 여기서 죽여 두면 이번 tick 만 실패하고 다음 tick 이 다시 만든다.
  if (input.managed) {
    try {
      await tmux(["set-option", "-t", id, "@box_managed", String(input.managed)]);
    } catch (e) {
      await tmuxKill(id).catch(() => undefined);
      throw new HttpError(503, `상시세션 표식을 박지 못해 세션 생성을 취소했습니다: ${(e as Error)?.message ?? e}`);
    }
  }
  //  (@box_project·@box_project_src 는 위 메타 묶음에서 이미 박았다 — #3537)
  if (input.projectId) {
    // v6 프로젝트 세션은 실행 전에 DB current가 반드시 존재해야 한다. DB가 SoT인데 이 기록을 best-effort로
    // 삼키면 첫 훅이 미연결로 보고 새 프로젝트를 중복 생성한다. 노드는 DB가 없으므로 게이트웨이 릴레이가 기록한다.
    if (input.projectSrc !== "org" && !onNode()) {
      try {
        const cur = await setExecutionSessionProject({ id, owner: ownerId(user), harness: harness.key, projectId: input.projectId });
        if (!cur) throw new Error("execution session owner claim failed");
        await markExecutionSessionApplied(id, ownerId(user), cur.desired_revision).catch(() => { /* desired가 정본이고 applied는 진단값 */ });
      } catch (e) {
        // 방금 만든 세션만 롤백한다. 사용자 작업이 시작되기 전이며 첫 지시도 아직 큐에 넣지 않았다.
        // 종료가 확인되지 않으면 실행 중인 판의 앱과 담당을 유지한다.
        const gone = await tmuxKill(id).then(() => true, () => false);
        if (gone && inside) await dropOwnRow();
        if (gone) await dropCarried();
        throw new HttpError(503, `프로젝트 소속을 기록하지 못해 세션 생성을 취소했습니다: ${(e as Error)?.message ?? e}`);
      }
    }
  }
  // #1291 v2 — 기록 범위(write cap)·read 축소를 세션에 박는다. tmux user-option 이 권위(모드와 같은 자리).
  //  미지정이면 아무것도 안 박는다 → 판정이 실행 폴더에서 파생한다(신규·복원이 같은 규칙을 타게).
  // 마우스 휠 스크롤 + window-size latest(상세 근거는 tmux-exec.ts ensureSessionOpts 주석 — #252 깨짐 수정).
  //  #3537 — 위 메타와 같은 이유로 한 묶음. 전부 비치명이라 묶음째 삼킨다(tmuxBatchQuiet 머리말).
  //  #3892 — 목록은 session-meta-heal.ts 한 벌(되채우기도 같은 목록을 보낸다).
  await tmuxBatchQuiet(sessionWindowCmds(id, { writeVis: input.writeVis, restrictRead: input.restrictRead }));
  // 세션 desired-state DB 미러(#1059 E) — 재부팅(tmux 사망)에도 복원 가능한 목록으로 남긴다. tmux @box_* 와 같은 값을 미러.
  //  ⚠ best-effort: DB 가 죽어도 세션 생성은 이미 끝났다(위 tmux new-session) — upsert 실패로 세션을 되돌리지 않는다.
  //  managed(상시) 세션은 skip — keep-alive(ensureAllManagedSessions)가 그 영속을 소유하므로 restorable 로 이중화하면
  //   재부팅 후 keep-alive 재생성과 사용자 수동복원이 충돌한다(#1059 E 설계).
  // #2162 — 종전 `input.managed` 불리언 대신 kind 를 본다(신호 이원화 제거). 상시 세션은 keep-alive 가
  //  영속을 소유하므로 desired-state 미러를 만들지 않는다(#1059 E) — 판정 근거만 바뀌고 동작은 같다.
  //  #2545 — 새 경로는 이미 썼다(mirrored). 옛 경로는 종전대로 여기서 쓴다(값은 desiredRow 한 벌).
  if (input.kind !== "managed" && !mirrored) {
    let upserted = false;
    try {
      await upsertSessionState(desiredRow());
      upserted = true;
    } catch (e) { console.warn(`[terminal] 세션 desired-state 미러 실패(${id}) — 세션은 계속:`, (e as Error)?.message ?? e); }
    if (upserted) await carryConvNow();   // #3891 — 옛 경로도 행이 서는 자리에서(이 경로는 판·메타 뒤라 창이 좁을 뿐 규칙은 같다)
    if (upserted) await carryHeldNow();
    //  #4694 — 같은 id 복원: 지난 판의 «끝났다» 표식을 지운다(새 경로와 같은 규칙 · reviveSessionState 머리말).
    if (upserted && reuseId) await reviveSessionState(id, ownerId(user)).catch((e) => console.warn(`[terminal] 같은 id 복원 표식 정리 실패(${id}) — 세션은 계속:`, (e as Error)?.message ?? e));
  }
  // 이름을 **AI 가 다시 짓는 일은 여기서 하지 않는다**(#1979 — 발의 윤상민 2026-08-25).
  //  종전(#1719)엔 여기서 하네스를 **헤드리스로 따로 스폰**해 이름을 지었다(구 src/terminal/session-name-ai.ts).
  //  그 스폰이 `{ ...process.env }` 로 부모 세션의 LIVELY_SESSION_ID·LIVELY_TOKEN·훅 배선을 통째로 상속해서,
  //  시드 훅 project-auto-bind 가 **이름짓기 프롬프트를 '첫 실질 지시'로 오인** → 프로젝트를 만들어 이 세션에 붙였다.
  //  프로덕션 실측 2026-08-25: 쓰레기 프로젝트 #1946·#1957(제목이 이름짓기 프롬프트 첫 줄 그대로), 그 중 하나는
  //  실사용자 세션. 즉 **세션이 자기 이름을 짓는 행위가 자기를 엉뚱한 프로젝트에 바인딩했다.**
  //  이제 이름은 **이미 도는 그 세션 자신**이 짓는다 — 첫 지시 턴에 훅(session-name-ask)이 지시를 주입하고
  //  세션이 `session_rename` 으로 등록한다(capabilities/session-rename.ts). 스폰이 0이면 그 오염 경로는
  //  완화가 아니라 **구조적으로 없다**. 여기 남는 이름은 규칙 이름(label)뿐이고 그게 바닥값이다.
  // 첫 지시(#1719 홈 입력창) — 응답을 막지 않고 백그라운드에서 하네스 입력창이 뜨길 기다렸다 넣는다.
  //  ⚠ 응답을 기다리게 하면 안 된다: 하네스 부팅(수 초)+신뢰 대화상자 동안 화면이 멈추고, 실패해도 세션은 이미 살아 있다.
  //  동적 import — 정적으로 걸면 sessions → session-first-prompt → send-keys → terminal-pty → terminal-sessions → sessions 순환(check-imports).
  if (input.initialPrompt && String(input.initialPrompt).trim() && harness.key !== "shell" && !input.loginFor) {
    const prompt = String(input.initialPrompt);
    // ⚠ 노드(멤버 PC) 세션은 이 함수가 **노드 에이전트 프로세스**에서 돈다 — 거기엔 게이트웨이 DB(itemsPool)가 없다.
    //  아웃박스(org_session_outbox)는 DB 큐라 노드에선 INSERT 가 조용히 실패해 **첫 지시가 통째로 유실**됐다(홈 입력창에서
    //  노드를 골라 연 세션의 첫 지시가 안 들어가던 원인, #1744). 노드에선 DB 없이 로컬 tmux 로 바로 넣는 injectFirstPrompt 를
    //  쓴다 — 입력창·신뢰 대화상자 판정이 그 안에 있고(session-first-prompt.ts), 파일·tmux 가 그 컴퓨터에 있어 로컬이 맞다.
    //  게이트웨이(중앙 박스) 세션은 종전대로 아웃박스: 로그인 화면이면 큐가 들고 있다가 입력창이 뜨면 넣고, 못 넣으면 failed
    //  로 남아 화면이 재시도를 준다. 동적 import — 정적이면 순환(check-imports).
    //  신뢰 대화상자 자동 수락은 **라이블리가 만든 자리에서만**(#1867) — 루트 그 자체이거나 그 프로젝트의 canonical 폴더.
    //   사람이 고른 임의 폴더면 사람이 답한다(autoTrustWorkspace). 이 판정을 빼면 프로젝트 세션의 첫 지시가 대화상자에 막힌다(실측).
    //   ⚠ 값은 위 신뢰 블록에서 **이미 냈다**(`trustOk`) — 여기서 다시 계산하면 파생지가 둘이 되어 한쪽만 고쳐지는
    //    어긋남이 난다(#2478 이 정확히 그 모양이었다: 이 층은 가드가 있고 파일 시딩 층은 없었다).
    const isNode = onNode();   // #2599 T2 — 실행 토폴로지가 답한다(게이트웨이엔 노드 토큰이 없다)
    if (isNode) {
      void import("./session-first-prompt.js")
        .then(({ injectFirstPrompt }) => injectFirstPrompt(id, harness.key, prompt, { trustOk }))
        .catch((e) => { console.warn(`[terminal] 노드 첫 지시 주입 실패(${id}) — 세션은 살아 있다:`, (e as Error)?.message ?? e); });
    } else {
      void import("../sessions/session-outbox.js")
        .then(({ enqueuePrompt }) => enqueuePrompt(id, prompt, { trustOk }))
        .catch((e) => { console.warn(`[terminal] 첫 지시 큐 등록 실패(${id}) — 세션은 살아 있다:`, (e as Error)?.message ?? e); });
    }
  }
  //  ⚠ 앱 인스턴스 등록은 여기가 아니라 **게이트웨이 라우트**가 한다(routes.ts afterSessionCreated).
  //   이 파일은 노드 에이전트 번들에 실리고 노드엔 DB 가 없다('DB 없음' 계약, scripts/build-node-agent.mjs 화이트리스트).
  //  ⚠ **소속(projectId)·앱(appId)도 함께 돌려준다.** 안 실으면 화면이 이 세션을 «프로젝트 없음»(0)으로 마운트하고,
  //   20초 뒤 목록이 진짜 소속을 물고 오는 순간 `syncShell` 이 어긋남을 보고 그 탭을 **통째로 다시 그린다**
  //   (v2/main.ts — `have !== want` → renderRoute). 그 재렌더는 터미널 iframe 을 파괴·재생성하므로 사람 눈에는
  //   «클로드 코드가 떴다가 하얘졌다가 다시 뜬다» 로 보인다(원준·상민 신고 2026-09-04, 실측으로 확인).
  //   서버는 이 값을 **이미 알고 있다**(위에서 프로젝트를 선생성하고 @box_project 까지 박았다) — 안 실을 이유가 없었다.
  if (carried) onCarry?.(dropCarried);
  return { id, label, labelSource, harness: harness.key, dir: target, autoApprove: !!input.autoApprove, owner: ownerId(user), owned: true, created: createdSec, attached: false, invites, flags: appliedFlags,
    ...(input.projectId ? { projectId: Number(input.projectId) } : {}),
    ...(input.appId ? { appId: String(input.appId) } : {}),
    //  방금 박은 표식도 같이 돌려준다 — 목록이 갱신되기 전에 온 첫 말도 같은 판정을 받는다(deliver-prompt createdCodexStamp).
    ...(stampForNew(harness.key) ? { runtimeRaw: stampForNew(harness.key) } : {}) };
}

interface OwnerMeta { owner: string; invites: string[]; }
async function ownerMeta(id: string): Promise<OwnerMeta | null> {
  if (!ID_RE.test(id)) return null;
  // desired(DB) 우선 — 공유 게이트웨이는 그 세션의 tmux 서버 문맥 밖에 있어도 이 질문에 답할 수 있어야 한다.
  //  ⚠ DB 오류는 undefined 로 와서 tmux 폴백으로 흐른다(종전 진실). 판정이 느슨해지는 방향이 아니다.
  const db = await loadDesiredOne(id);
  if (db?.owner) return { owner: db.owner, invites: db.invites };
  const owner = await getOpt(id, "@box_owner");
  if (!owner) return null; // box 세션이지만 메타 없음(우리 것 아님) → 거부
  return { owner, invites: parseInvites(await getOpt(id, "@box_invites")) };
}
/**
 * attach·파일접근·프롬프트 = **소유자 OR 초대된 멤버.** kill/edit 은 소유자만(assertManage).
 *
 * ★ #1876 S1 — 목록(`canSeeSession`)과 **같은 술어**(`sessionVisible`)를 쓴다. 종전엔 두 곳이 각자
 *  구현해 놓고 둘 다 «프로젝트 폴더면 전원» 분기를 갖고 있었다. 그 예외는 폐기됐다(장원준 2026-08-25 D1).
 *  두 벌로 갈리면 "목록엔 없는데 링크로는 들어가지는" 상태가 생긴다 — 그게 이 기능의 원래 신고였다.
 *  구조 테스트가 두 자리가 같은 함수를 부르는지 잠근다(session-privacy-invite-only.test.ts).
 */
export async function canAttach(id: string, userId: string): Promise<boolean> {
  const m = await ownerMeta(id);
  if (!m) return false;
  if (m.owner === userId) return true;                        // 소유자 — 폴더를 볼 것도 없다
  if (!m.invites.includes(userId)) return false;              // ★ 초대받지 않았으면 끝(프로젝트 예외 없음)
  //  초대자에게만 #1291 추가 제약을 건다 — 입장하면 그 프로젝트의 파일·대화가 그대로 흐르므로
  //  메타만 잠그고 세션을 열어두면 잠금이 무의미하다. 판정 불가(DB 다운)면 거부한다.
  const folder = dirToProjectFolder(await resolveSessionDir(id, () => sessionDir(id)));
  if (!folder) return true;
  try {
    const hidden = await hiddenProjects(userId);
    const pid = Number(await getOpt(id, "@box_project")) || 0;
    return !(hidden.ids.has(pid) || hidden.folders.has(folder));
  } catch { return false; }
}
async function assertManage(user: LivelyUser, id: string): Promise<void> {
  const m = await ownerMeta(id);
  if (!m || m.owner !== ownerId(user)) throw new HttpError(403, "본인 세션이 아닙니다");
}
// 임시 설정을 만든 실행 주체는 터미널의 옵션이나 정리 기록에서 받아오지 않는다.
// 중앙은 대화 원장의 소유자와 그 계정의 현재 실행 경로를 다시 확인한다. 노드는 자기 홈만 다룬다.
function sessionHomeRecovery(id: string): SessionHomeRecovery {
  const nativeHome = process.env.HOME || os.homedir();
  const node = onNode();
  return {
    workspace: tenantSlug() || "primary",
    // 중앙 전용 저장소는 게이트웨이가 제공한다. 등록이 없으면 재시작 복구만 생략한다.
    control: node ? path.join(nativeHome, ".lively") : (gatewayCapability("sessionAssets")?.controlRoot() ?? ""),
    observe: nonce => tmux(sessionHomeRefArgv(id, nonce)),
    ...(node && process.platform === "win32" && isPsmuxBin(TMUX_BIN) ? { psmux: tmux } : {}),
    identity: async () => {
      if (node) return { home: nativeHome, actor: null };
      const row = await getSessionState(id);
      if (!row?.owner || row.node_id || row.discovered || row.superseded_by || row.id !== id) return null;
      const slug = memberSlug(row.owner);
      if (!id.startsWith(`box-${slug}-`)) return null;
      const actor = await resolveMemberOsUser(slug);
      return { home: actor ? `${MEMBER_HOME_BASE}/${actor}` : nativeHome, actor };
    },
  };
}

// tmux 세션만 종료(권한·DB desired-state 미터치) — 회수(reaper)·관리자 회수가 각자 정책 적용 후 부른다.
async function tmuxKill(id: string): Promise<void> {
  if (!ID_RE.test(id)) throw new HttpError(400, "세션 id 형식 오류");
  // ★이미 죽은 세션을 다시 죽이는 것은 **성공**이다(멱등). tmux 는 "can't find session" 으로 실패를 내는데,
  //  그 예외가 그대로 500 으로 새어 나가 화면에선 보관(×)이 먹지 않는 것으로 보였다 — 그리고 하필 사람들이
  //  가장 자주 보관하려는 것이 **이미 끝나 tmux 가 사라진 세션**이라, 보관이 필요한 자리에서만 실패했다
  //  (상민님 2026-08-21 실측: 끝난 세션 보관 → HTTP 500 internal_error, 로그에 can't find session).
  //  보관·회수의 목표 상태는 '그 tmux 가 없음' 이므로, 이미 없으면 목표는 이미 이뤄진 것이다.
  //  소켓 접속불가·타임아웃은 판정 불가라 isSessionGoneError 가 false 를 주고 그대로 던진다(모르면 성공이라 말하지 않는다).
  //  (#4940) 단 셀프호스트에서 tmux 서버가 아예 없다는 두 번의 답(localServerAbsentVerdict)도 «이미 없음» 이다 — 안 그러면 세션이 다 끝난 뒤
  //   [보관 ×]·관리자 회수·수집 러너 정리가 "no server running" 으로 실패하고, killSession 은 훅 토큰 회수·행 정리 전에 멈춘다.
  await closeSessionHome(id, async () => {
    try { await tmux(["kill-session", "-t", id]); return true; }
    catch (err) {
      if (!isSessionGoneError(err) && (await localServerAbsentVerdict(err)) !== true) throw err;
      return false; // 보관은 계속한다. 이 실행기에서 종료를 확인하지 못한 판의 폴더는 건드리지 않는다.
    }
  }, sessionHomeRecovery(id));
}
async function lastResultSeen(id: string): Promise<boolean | undefined> {
  try { return lastResultSeenFrom(await tmux(["display-message", "-p", "-t", id, LAST_RESULT_SEEN_FMT])); }
  catch { return undefined; }
}
// #1059 F — reaper 전용 중앙 세션 회수: tmux 만 죽이고 **desired-state 는 보존**(org_session_state 유지 → restorable
//  로 남아 열 때 lazy resume). 노드 세션 회수는 게이트웨이 라우트의 relayNodeOp{op:'kill'} 이 담당(F 는 소스별 dispatch).
//  ★ #4783 — **끄기 전에 사유를 적는다**(기본 reclaim = 시스템이 껐다). 이 함수가 시스템 끄기의 공용 문이다 — 하네스 종료 규칙(T5)·
//   옛 회수 시계·압박 회수·멤버 비활성화·상시 세션 정리가 전부 여기로 온다(호출자 감사 #2258: 그 다섯 곳 외엔 없다).
//   안 본 결과가 남은 채 끄는지(seen)도 함께 남긴다 — 화면이 꺼진 세션을 «작업 완료» 로 그리는 재료다. 적기 실패는 끄기를 막지 않는다.
//   ⚠ 앞의 두 일(«봤나» 재기 · 사유 기록)은 **시간 상한**(END_PREP_MS) 안에서만 기다린다 — 압박 회수처럼 급한 끄기를 붙들지 않는다.
//   ⚠ 끄기가 실패하면(세션이 산다) 방금 적은 사유를 되돌린다(revertSessionEnded) — 살아 있는 판의 진짜 끝이 그 사유에 막히지 않게.
export async function reapCentralSession(id: string, end: SessionEndInput = { why: "reclaim" }): Promise<void> {
  const finish = await gatewayCapability("sessionAssets")?.prepareEnd?.(id);
  const seen = end.seen ?? (end.why === "reclaim" ? await within(lastResultSeen(id), END_PREP_MS, undefined) : undefined);
  const at = Math.floor(Date.now() / 1000);
  const wrote = await within(markSessionEnded(id, { ...end, ...(seen !== undefined ? { seen } : {}) }, {}, at)
    .catch((e) => { console.warn(`[terminal] 끝난 사유 기록 실패(${id}) — 끄기는 계속:`, (e as Error)?.message ?? e); return false; }), END_PREP_MS, false);
  try { await tmuxKill(id); }
  catch (err) {
    if (wrote) await revertSessionEnded(id, end.why, at).catch(() => false);
    throw err;
  }
  await finish?.();
}
/** #4783 — 끄기 앞의 보조 작업이 끄기 자체를 붙들지 않게 하는 상한(ms). 넘으면 «없는 셈» 이다(사유 없이 꺼지면 사라짐 확인이 뒤에서 본다). */
const END_PREP_MS = 3_000;
/** 약속을 상한 시간까지만 기다린다 — 넘거나 실패하면 fallback(던지지 않는다). */
function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, () => { clearTimeout(t); resolve(fallback); });
  });
}
/**
 * 이미 떠 있는 세션에 상시세션 표식(@box_managed)을 뒤늦게 박는다 — **이행 전용**(#2170).
 *
 * 왜 필요한가: 표식은 이번 판부터 생긴다. 그전에 만들어진 상시세션(레지스트리 session_id 가 가리키는 그 세션)은
 *  표식이 없어서, 표식 기반 정리기 눈에는 '내 것이 아닌 세션'으로 보인다 → 살아 있는데도 새로 하나 더 만든다.
 *  그래서 **레지스트리가 가리키는 그 한 개에 한해** 입양하면서 표식을 찍는다(자세한 조건은 ensureManagedSession).
 *
 * ⚠ 이 함수는 "이 세션은 걷어도 된다"고 선언하는 것과 같다. 호출부가 **소유자·작업 폴더까지 확인한 뒤에만** 부를 것.
 */
export async function stampManagedMarker(id: string, managedId: string): Promise<void> {
  await tmux(["set-option", "-t", id, "@box_managed", managedId]);
}
// opts.admin: 소유자 확인을 건너뛴다(호출 라우트가 admin scope 를 이미 검증 — F4 관리자 수동 회수).
// opts.preserveState: desired-state(org_session_state)를 지운다 vs 보존한다. 기본(미지정)=지움(사용자 명시 kill=복원 안 함).
//  관리자 '회수'는 preserveState:true 로 불러 restorable 로 남긴다(reaper 와 동일 의미 — 메모리만 회수, 복원 가능).
// opts.end(#4783): 행을 남기는 끄기(preserveState)의 **끝난 사유** — 사람이 멈춘 자리(DELETE ?reclaim=1 · 프로젝트 휴지통)만 넘긴다.
//  안 넘기는 자리(복원 실패 뒷정리 등)는 적지 않는다 — 뒷정리를 «사람이 멈췄다» 로 적으면 그 세션이 지난 세션으로 접힌다.
export async function killSession(user: LivelyUser, id: string, opts?: { admin?: boolean; preserveState?: boolean; end?: SessionEndInput }): Promise<void> {
  if (!opts?.admin) await assertManage(user, id);
  const finish = await gatewayCapability("sessionAssets")?.prepareEnd?.(id);
  //  끄기 **전에** 적는다 — 끈 뒤 하네스가 신호를 받고 끝나며 런처가 보내는 보고보다 먼저여야 «먼저 적은 쪽이 이긴다» 가 맞게 선다.
  const endAt = Math.floor(Date.now() / 1000);
  const wrote = opts?.preserveState && opts.end
    ? await within(markSessionEnded(id, opts.end, {}, endAt)
      .catch((e) => { console.warn(`[terminal] 끝난 사유 기록 실패(${id}) — 끄기는 계속:`, (e as Error)?.message ?? e); return false; }), END_PREP_MS, false)
    : false;
  try { await tmuxKill(id); }
  catch (err) {
    if (wrote && opts?.end) await revertSessionEnded(id, opts.end.why, endAt).catch(() => false);   // 못 껐다 — 사유를 되돌린다
    throw err;
  }
  if (finish) return finish({ forget: !opts?.preserveState });
  if (onNode()) return; // 원격 노드는 판만 내린다. 중앙이 이 응답 뒤에 자격을 회수한다.
  // 자산 담당을 등록하지 않은 이전 실행기의 정리 경로.
  await retireSessionTokens(id).catch((e) => console.warn(`[terminal] 세션 훅 토큰 회수 실패(${id}):`, (e as Error)?.message ?? e));   // #5611 — 훅 토큰은 유예 뒤
  await gatewayCapability("sessionAssets")?.end(id);
  if (opts?.preserveState) return;   // 보관(회수)은 **복원 가능**하다 — desired-state 를 남긴다
  await deleteSessionState(id).catch((e) => console.warn(`[terminal] desired-state 삭제 실패(${id}):`, (e as Error)?.message ?? e));
}
/**
 * 세션 이름·초대 변경. `opts.source`(#1979) = **누가 이 이름을 지었나** — 기본 human(웹 편집·직접 호출).
 *  human 이 아니면 걸쇠(session-label-source.ts)를 먼저 본다: 지금 출처를 못 이기면 tmux 도 DB 도 안 건드린다.
 *  ⚠ 자동 이름(session-autoname, source=rule)이 기본값 human 을 쓰면 그 순간 **사람이 지은 이름으로 굳어져**
 *   에이전트가 영영 못 다듬는다 — 자동 경로는 반드시 자기 출처를 실어 보내야 한다.
 */
export async function editSession(user: LivelyUser, id: string, patch: { label?: string; invites?: unknown }, opts?: { source?: LabelSource }): Promise<{ invites?: string[] }> {
  await assertManage(user, id);
  const source: LabelSource = opts?.source ?? "human";
  const mirror: { label?: string; label_source?: LabelSource; invites?: string[] } = {};
  if (patch.label !== undefined) {
    const clean = cleanLabel(patch.label);
    if (!clean) throw new HttpError(400, "이름이 필요합니다");
    if (source !== "human") {
      const cur = await getSessionState(id).catch(() => undefined);
      // 미러 행이 없으면(구 세션·managed) 걸쇠를 걸 근거가 없다 — 종전대로 붙인다(무회귀).
      if (cur && !canRelabel(cur.label_source, source)) return {};
    }
    await tmux(["set-option", "-t", id, "@box_label", clean]);
    mirror.label = clean;
    mirror.label_source = source;
  }
  if (patch.invites !== undefined) {
    const invites = await validInvites(patch.invites, ownerId(user));
    await tmux(["set-option", "-t", id, "@box_invites", encodeOptJson(invites)]);
    mirror.invites = invites;
  }
  // desired-state 미러도 갱신(#1059 E) — 재부팅 후 복원본이 새 라벨·초대를 반영하도록. best-effort.
  await updateSessionStateMeta(id, mirror).catch((e) => console.warn(`[terminal] desired-state 메타 갱신 실패(${id}):`, (e as Error)?.message ?? e));
  //  #3870 — 걸러 적은 명단을 돌려준다(초대 알림이 «새로 들어온 사람» 을 이 값으로 잰다 — routes.ts).
  return mirror.invites ? { invites: mirror.invites } : {};
}

// (#869 노드 에이전트 전용) 게이트웨이가 이미 구성원 디렉터리로 검증한 초대 목록을 그대로 기록한다.
//  노드엔 DB 가 없어 validInvites(listMembers)를 못 돌리므로 검증은 게이트웨이 라우트가, 기록만 노드가.
//  게이트웨이 로컬 경로에선 쓰지 말 것 — editSession(검증 포함)이 정문. 소유자 확인은 동일하게 강제.
export async function applyValidatedInvites(user: LivelyUser, id: string, invites: unknown): Promise<void> {
  await assertManage(user, id);
  const clean = Array.isArray(invites) ? invites.filter((x): x is string => typeof x === "string" && x !== ownerId(user)) : [];
  await tmux(["set-option", "-t", id, "@box_invites", encodeOptJson(clean)]);
}

// (#869) 노드 세션 생성 전에 게이트웨이 라우트가 초대 후보를 검증할 수 있게 공개(구성원 실재·소유자 제외·중복 제거).
export async function validateInvites(ids: unknown, ownerUid: string): Promise<string[]> {
  return validInvites(ids, ownerUid);
}
