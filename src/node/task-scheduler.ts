// 위탁 태스크 스케줄러(P2 #869) — 컨트롤플레인 루프(§10 요구 4종 반영).
//  ① 배치: 노드가 상시 push 하는 리소스(res) vs 태스크 예상 소모량(need_*)으로 적합 노드 선정(matchNode).
//  ② 중앙 = 내장 노드(§9-8): 후보에 "central" 을 저용량(기본 1슬롯)으로 포함 — 동점 시 후순위(오프로드 취지).
//  ③ 온오프 즉각 인지: registry heartbeat(10s)+close 이벤트. 노드 사망 시 grace(90s) 내 복귀면 감시 재장전(watchTask),
//     아니면 재큐(attempt<max) 또는 실패 확정. 진행/결과 통지는 CLI 프로세스가 pull(§11) — 스케줄러는 상태 전이만.
//  ④ 후보 자격(D1 의뢰자 시트 + #1540): 배치 후보는 **central · 의뢰자가 등록한 노드 · 관리자가 공유로 지정한 노드**
//     뿐이다. 공유 노드는 그 박스에 의뢰자 프로필이 없으므로 setup-token 시크릿(member_secret
//     kind=claude_setup_token — claude 위탁만, LEASE_SECRET)을 env 리스로 실을 수 있을 때만 후보다. 본인 노드는 본인 로그인이 그 머신에 있어 리스 불요.
//  ⑤ 하네스(#1884): 후보는 **그 하네스를 실제로 띄울 수 있는 노드**뿐이다(원격=hello 의 agent_harnesses · 중앙=detectHarnesses).
//     ⚠ 종전 규칙은 `리스 있으면 아무 노드나` 였다 — 리스 하나로 남의 노트북이 열렸다(#1540 이 닫은 구멍).
//  단일 프로세스 전제(기존 스케줄러와 동일) — LIVELY_NO_SCHEDULER=1 이면 기동 안 함.
import { logger } from "../log.js";
import type { Db } from "../db/client.js";
import { gatewayUrl } from "../gateway-url.js";   // #4012 T5 — 판이 붙을 게이트웨이 주소(보내는 쪽이 안다)
import { tenantSlug } from "../terminal/catalog.js";   // #4012 T5 — 판의 워크스페이스 소속
import { withTenant } from "../org/tenant-context.js";
import { schedulerTargets } from "../scheduler/tenant-fanout.js";
import { sharedRoot } from "../terminal/terminal-sessions.js";
import { effectiveDelegatePolicy, type DelegatePolicy } from "../org/policies/delegate-policy.js";
import { getMemberSecret, getMemberSecretPublic, memberOwner } from "../org/credentials/member-secret-store.js";
import { getRuntimeConfig } from "../org/store.js";
import { effectiveStoragePolicy } from "../org/policies/storage-policy.js";
import { loadStoragePolicy } from "../org/policies/runtime-loaders.js";
import { getMember } from "../org/store/members.js";
import { resolveRepoInject, type RepoProvisionAuth } from "../project/project-provision.js";
import { nodeOnline, nodeRpc, nodeSessionGone, schedulableRemotes, onTaskDone, onNodeHello, onNodeCaps } from "./registry.js";
import { getNode, listNodes } from "./store.js";
import { remoteDelegateAllowed } from "./node-access.js";
import { defaultTaskSlots, taskSlotsOf } from "./task-slots.js";   // #6830 컴퓨터마다 한꺼번에 맡는 위탁의 수
import {
  openTaskDirsOn, queuedTasks, runningTasks, runningCountByNode, runningCountFor, markRunning, markFinished, requeue, requeueOnAccount, queuedAt, movedNote, setNodeLost, getTask, ACTION_PROFILE,
  noteAssignFailure, matchNode, runsWork, type DelegateTask, type TaskDraft, type SchedulableNode,
} from "./task-store.js";
import { MAX_MOVES, movableKind, moveCause, movesOf, resumeNote, workedIn, type Move } from "../ai-accounts/delegate.js";   // #6830 계정 탓에 끝난 위탁을 다음 AI 계정으로 잇는다(순수 규칙)
import type { AssignFailCode } from "./assign-outcome.js";
import { relaunchOf } from "../agent-runtime/delegated.js";   // #6830 띄우지 못한 위탁을 다시 해 볼 때(순수)
import {
  ARGV_PROMPT_MAX, HEADLESS, spawnTaskSession, checkTask, killTaskSession, sampleResources, detectDocker, detectHarnesses, readTrace, streamEnds, tailTask, type RunTaskResult, type TailResult,
} from "./tasks.js";
import { nodeHarnesses, type TaskDoneMsg } from "./protocol.js";
import { detectAuthFailure, movedFailure, cronJobIdFromMarker, cronLaneFromMarker } from "./task-failure.js";
import { handleAuthFailure } from "./auth-failure-response.js";
import { reapFailedTaskSessions, decideReap, type FailedTaskRow, type ReapAttempt } from "./failed-session-reaper.js";
import { reclaimTaskWorktree, createSerialQueue, type TaskWorktreeRef, type SerialQueue, type EnqueueVerdict } from "./task-worktree-reclaim.js";
import {
  sandboxAvailable, isContextJob, isSandboxTaskDir, schedulingRoute, spawnSandboxTask, checkSandboxTask,
  stopSandboxTask, reapSandboxTask, SandboxBusyError, SANDBOX_HARNESSES, sandboxDataRoot,
} from "./sandbox-task.js";
import { SANDBOX_CREDS, sandboxLeaseFor, harvestSandboxReturn, sessionLeasePending } from "./sandbox-credentials.js";
import { redactTaskError, redactTaskText, taskSecretValues } from "./task-secrets.js";   // #4422 — 배치 실패 문장에서 리스 값 가림
import { keepCodexRunsSwept } from "./codex-run-home.js";
import { sanitizeRunMetrics } from "./run-metrics.js";   // #6111 판 하나의 실행 기록 — result.metrics 로 남긴다
import { taskHarnessArgs } from "./task-rules.js";   // #6114 위탁에 적힌 실행 인자

export const CENTRAL_NODE_ID = "central";
const TICK_MS = 5_000;
// 절전 복귀·VPN 재연결 창 — 이 안에 돌아오면 감시만 재장전(작업 계속). env 는 e2e/운영 튜닝용.
const OFFLINE_GRACE_MS = Math.max(3_000, Number(process.env.LIVELY_TASK_OFFLINE_GRACE_MS ?? 90_000));
/** 중앙(tmux)이 한꺼번에 맡는 위탁 수 — 0 이면 중앙은 위탁을 받지 않는다. */
export const capCentral = (): number => Math.max(0, Number(process.env.LIVELY_CENTRAL_TASK_CAP ?? 1));  // §9-8 저용량 워커
//  #4012 T3 — 샌드박스(매니지드 중앙 맥락 잡) 동시 수. op 의 context 프로필 몫(4)과 맞춘다 — 넘기면 op 가 busy 로 돌려보낸다.
const CAP_SANDBOX = Math.max(0, Number(process.env.LIVELY_CENTRAL_SANDBOX_CAP ?? 4));
//  샌드박스가 돌릴 수 있는 하네스 — **이 박스에 실제로 깔린 것만**(기준선을 합치지 않는다: 없는 걸 있다고 하면
//   접수는 되고 판이 op 에서 bad_harness 로 죽는다). 배포(install-cp)가 깔면 곧 보이게 짧게 캐시한다.
const SANDBOX_HARNESS_TTL_MS = 10 * 60_000;
let sandboxHarnesses: { at: number; list: string[] } | null = null;
// §8-3 — me_credential_set 또는 '내 로그인' UI 로 멤버가 1회 저장.
//  ⚠ 이름은 반드시 member-secret-store 의 KIND_RE(/^[a-z0-9_]{1,40}$/) 를 지킬 것 — 하이픈(claude-setup-token)은
//  setMemberSecret 이 거부해 애초에 저장이 불가능한데(#1299 등록 UI 가 이 오류로 막혔었다), 조회(getMemberSecret)는
//  정규화를 안 타 조용히 null 을 주므로 "저장도 안 되고 리스도 영영 안 붙는" 무증상 결함이 된다(#1101 의 32분 무출력 hang).
//  export 는 테스트용 — alerts.ts 의 ALERT_KIND 와 같은 좌표상수 취급(task-scheduler-kind.test.ts 가 정규식을 못박는다).
// 자격 리스 표(#1884) — **하네스별** env 리스. 지금은 claude 셋업토큰뿐이다: codex 등은 실측된 env 리스 수단이 없어
//  워커 로컬 로그인에만 의존한다(= 공유 노드 후보에서 빠진다 — remoteDelegateAllowed 의 hasLease=false 경로, 종전과 같다).
//  표에 더할 땐 env 키가 tasks.ts 의 env 필터(/^[A-Z][A-Z0-9_]{0,63}$/)를 지켜야 세션에 실린다(kind 테스트가 잰다).
export const LEASE_SECRET: Readonly<Record<string, { kind: string; env: string }>> = {
  claude: { kind: "claude_setup_token", env: "CLAUDE_CODE_OAUTH_TOKEN" },
};
export const SECRET_KIND = LEASE_SECRET.claude.kind;

// liveness 가드(#1101 이월) — 시작 후 이 시간 동안 워커가 **한 바이트도** 못 뱉으면 조기 종결한다.
//  `claude -p --output-format stream-json` 은 정상이면 init 이벤트를 즉시 뱉으므로, 0바이트는 프로세스가
//  auth/init 에서 막혔다는 뜻이다. 가장 흔한 원인이 의뢰자의 claude_setup_token 부재/만료 —
//  격리 박스엔 공유 ~/.claude 로그인 폴백이 없어(#1014) 자격이 없으면 fast-fail 이 아니라 **hang** 한다.
//  이 가드가 없으면 timeout_sec(기본 1h)까지 무출력으로 매달렸다가 error=null·result=null 로 죽어
//  단서가 하나도 안 남는다(#1101 고객사 A 실측: 32분 무진척, 스트림 0바이트, exit 없음).
//  0 이면 비활성. 레포 준비가 오래 걸리는 박스는 늘려 잡는다.
//  ⚠ 값의 출처는 **관리탭(DB) > env 시드 > 기본 5분**(src/org/policies/delegate-policy.ts) — 고객 박스는 SSH 로 못 들어가
//  .env 를 못 고치므로 env 전용이면 정작 이 노브가 필요한 곳에서 못 바꾼다(storage/session-reclaim 과 동일 교리).
export const loadDelegatePolicy = (): Promise<DelegatePolicy> => getRuntimeConfig().then((c) => c.delegate_policy);
//  진행이 한 번 확인된 태스크는 다시 재지 않는다(매 tick RPC/파일읽기 낭비 방지).
//  ⚠ 값이 '확인된 시도 회차(attempt)' 인 게 핵심 — 노드 유실 재큐는 finish 를 안 거치고 attempt 만 올린다.
//  taskId 만으로 기억하면 재배정된 작업이 새 노드에서 무출력이어도 "이미 진행 확인됨"으로 스킵돼 가드가 죽는다.
const liveSeen = new Map<number, number>();

let ticking = false;
let centralDocker: boolean | null = null;
let centralHarnesses: string[] | null = null;   // #1884 — 프로세스당 1회(detectHarnesses 는 하네스마다 `--version` 을 띄운다)

// 무출력 stall 판정(순수) — '언제 죽일지'를 시간·바이트만으로 정한다(테스트 가능하게 분리).
//  bytes 는 워커가 지금까지 뱉은 stream.jsonl 바이트. **경과가 상한을 넘고 그때까지 0바이트**일 때만 stall.
//  stallMs=0(비활성)·startedAt 부재·아직 상한 전·1바이트라도 나온 경우는 전부 아니다.
export function isStalled(o: { startedAt: string | null; now: number; bytes: number; stallMs: number }): boolean {
  if (o.stallMs <= 0 || !o.startedAt) return false;
  const started = new Date(o.startedAt).getTime();
  if (!Number.isFinite(started)) return false;      // 파싱 불가 → 판단 보류(죽이지 않는다)
  return o.now - started > o.stallMs && o.bytes <= 0;
}

// 위탁 요청자의 격리 OS 유저 — 중앙 작업 폴더를 **그 경계로** 읽기 위해(저장소 분리 배포의 게이트웨이는 그 폴더를 못 본다).
//  없거나 실패면 null = 로컬 fs(종전 동작). 스폰 때 이미 프로비저닝됐으므로 빠른 경로(조회)만 탄다.
async function requesterOsUser(requester: string | null | undefined): Promise<string | null> {
  if (!requester) return null;
  const { ensureMemberOsUser } = await import("../terminal/profiles.js");
  return ensureMemberOsUser({ userId: requester } as never).catch(() => null);
}

// 워커가 지금까지 뱉은 바이트. 중앙은 로컬 파일, 원격은 tailTask RPC(같은 함수의 릴레이).
//  ⚠ 알 수 없으면 **1(진행 있음)** 을 돌려준다 — 조회 실패로 멀쩡한 작업을 죽이지 않기 위한 fail-safe.
async function progressBytes(t: DelegateTask): Promise<number> {
  const dir = t.task_dir ?? "";
  if (!dir) return 1;
  if (t.node_id === CENTRAL_NODE_ID) {
    //  샌드박스 판(#4012)은 게이트웨이가 **직접** 읽는다 — 멤버 경계 감옥에는 그 폴더가 없다.
    const osUser = isSandboxTaskDir(dir) ? null : await requesterOsUser(t.requester);
    return (await tailTask(dir, 0, osUser)).next;
  }
  if (!t.node_id || !nodeOnline(t.node_id)) return 1;   // 오프라인은 노드 유실 경로가 따로 처리한다
  const r = await nodeRpc<TailResult>(t.node_id, "tailTask", { taskDir: dir, from: 0 });
  return r?.next ?? 1;
}

// 워커 세션 강제 종료(중앙=로컬 tmux, 원격=노드 RPC). 이미 없거나 노드가 이탈했으면 조용히 넘어간다.
//  ⚠ 세션 좌표(node_id·session_id·requester)만 쓴다 — 실패 세션 회수기도 같은 함수를 쓰기 위해
//   DelegateTask 전체가 아니라 그 세 칸만 요구한다(회수기는 DB 에서 그 칸만 읽어온다).
type SessionCoords = Pick<DelegateTask, "node_id" | "session_id" | "requester"> & { task_dir?: string | null };
/**
 * 반환값 `gone` = **그 세션이 지금 확실히 없어졌나**(회수기가 '걷었다'고 기록해도 되는가).
 *
 * ⚠ 이 구분이 없으면 회수기가 거짓 성공을 기록한다(#1675 리뷰에서 잡힌 결함): 종전 구현은 오프라인 노드에서
 *  **아무 일도 안 하고 정상 반환**했고, 호출부는 그걸 성공으로 보고 `session_reaped` 를 찍었다. 그러면 그 세션은
 *  다음 조회에서 영구 제외되는데 노드가 돌아오면 멀쩡히 살아 있다 — ① 이 없애려던 바로 그 영구 누수다.
 *
 *  · 중앙(로컬 tmux): kill 이 실패해도 **true**. 로컬에서 실패하는 사유는 사실상 '이미 없음'이고,
 *    그걸 미완으로 두면 존재하지도 않는 세션에 영원히 재시도한다.
 *  · 원격: 노드에 **닿았을 때만** true. 오프라인·RPC 실패는 false → 호출부가 다시 판단한다.
 *
 * ⚠ `why`(실패 사유)를 **버리지 마라**(#2622). 종전엔 `catch { return false; }` 로 노드가 준 원문을 삼키고
 *  호출부가 「노드에 닿지 못함」이라는 합성 문구만 남겼다 — 그래서 이틀치 로그를 다 읽어도 진짜 이유
 *  (403 「본인 세션이 아닙니다」 = 그 세션은 이미 없다)를 알 수 없었다. 진단은 원문에서 나온다.
 */
async function killTaskAnywhere(t: SessionCoords): Promise<{ gone: boolean; reached: boolean; why?: string }> {
  if (!t.session_id) return { gone: true, reached: true };   // 걷을 세션이 애초에 없다 = 완료
  if (t.node_id === CENTRAL_NODE_ID) {
    //  샌드박스 판(#4012)은 tmux 세션이 아니라 일시 유닛이다 — op 에 멈춤을 맡긴다(못 닿으면 «아직»).
    if (isSandboxTaskDir(t.task_dir)) return stopSandboxTask(String(t.task_dir));
    await killTaskSession(t.session_id).catch(() => { /* 이미 없음 */ });
    return { gone: true, reached: true };
  }
  if (!t.node_id) return { gone: false, reached: false, why: "노드 좌표 없음" };
  if (!nodeOnline(t.node_id)) return { gone: false, reached: false, why: "node-offline" };   // 못 닿았다 — 아직 안 걷혔다
  try {
    await nodeRpc(t.node_id, "kill", { user: { userId: t.requester }, id: t.session_id });
    return { gone: true, reached: true };
  } catch (e) {
    const why = (e as Error)?.message ?? String(e);
    // ⚠ **답이 없는 것과 답이 거절인 것은 다르다**(회수기의 포기 판정이 이 축을 쓴다).
    //  오프라인·타임아웃은 «못 닿았다» — 잠든 노트북·먹통 노드를 포기하면 그 세션은 영구 누수다.
    //  그 외(노드가 준 오류·미지원 op)는 노드가 답을 한 것이고, 스스로 회복될 길이 없으니 끝을 낼 수 있다.
    return { gone: false, reached: why !== "node-offline" && why !== "node-rpc-timeout", why };
  }
}

// 위탁 워크트리 회수 대기열 — **한 번에 하나**. 회수 한 건이 tmux 세션 목록 + git status·rev-list·worktree remove(큰 레포면
//  수십 초)라, 건마다 기다리지 않고 띄우면 회수기 묶음만큼 동시에 돈다(보존 상한을 줄이면 한 tick 에 워크스페이스마다 최대 200건).
//  호출부(finish·회수기)는 넣기만 하고 기다리지 않는다 — 그동안 tick 의 다른 위탁 감시가 멈추면 안 된다.
//  상한을 넘치면 받지 않는다: 회수기 쪽은 다음 회차에 다시 집고(deferReapWhenQueueFull), 성공 종결 쪽은 다시 집는 자리가 없어
//  그 워크트리가 남는다(새는 쪽 — 안전하다). 상한 200 = 보존 상한 최대치(KEEP_FAILED_MAX)를 한꺼번에 줄여도 한 워크스페이스 몫은 들어간다.
const WORKTREE_RECLAIM_QUEUE_CAP = 200;
const worktreeReclaimQueue = createSerialQueue({
  cap: WORKTREE_RECLAIM_QUEUE_CAP,
  onError: (err, key) => logger.warn({ err, task: key }, "위탁 워크트리 회수 오류(비치명)"),
});

/**
 * 위탁 워크트리 회수를 대기열에 넣는다 — finish·회수기 공용 입구. 세션이 걷힌 **뒤에** 부른다(작업 중인 폴더를 지우지 않게).
 *  중앙(게이트웨이 박스)만 한다: 원격 노드의 워크트리는 그 PC 의 파일이라 중앙이 지울 통로가 없고, 그쪽은 `lively reclaim` 몫이다.
 *  지울지·말지는 reclaimTaskWorktree 가 정한다(미커밋·미푸시·남의 워크트리·작업 중 세션·같은 폴더의 끝나지 않은 위탁이면 남긴다).
 *  반환 `skip` = 넣을 것이 없다(중앙에서 돈 레포 지정 위탁이 아니다). 같은 위탁이 이미 들어 있으면 `duplicate`.
 */
export function queueCentralWorktreeReclaim(
  t: TaskWorktreeRef & { node_id: string | null }, queue: SerialQueue = worktreeReclaimQueue,
): EnqueueVerdict | "skip" {
  if (t.node_id !== CENTRAL_NODE_ID || !t.repo) return "skip";
  const ref: TaskWorktreeRef = { id: t.id, repo: t.repo, task_dir: t.task_dir };   // 행 전체를 대기열에 붙들지 않는다
  //  키는 문자열 — pg 는 BIGSERIAL 을 문자열로 준다(withAssignClaim 과 같은 이유: 숫자 키가 섞이면 중복 제거가 샌다).
  return queue.enqueue(String(t.id), async () => {
    const r = await reclaimTaskWorktree(ref);
    if (r.removed) logger.info({ task: ref.id, wt: r.worktree }, "위탁 워크트리 회수");
    else if (r.undetermined) logger.warn({ task: ref.id, wt: r.worktree, reason: r.reason }, "위탁 워크트리 유지 — 상태를 읽지 못했다");
    else if (r.reason) logger.info({ task: ref.id, wt: r.worktree, reason: r.reason }, "위탁 워크트리 유지");
  });
}

/**
 * 회수기 판정에 워크트리 대기열 만석을 반영한다(순수). 세션을 걷었어도 «걷힘» 으로 표시하면 그 행은 다시 집히지 않고
 *  (listUnreapedFailed 가 session_reaped 행을 뺀다) 워크트리도 영영 안 걷힌다 — 그래서 «아직» 으로 돌려 백오프 뒤 다시 집게 한다.
 *  reached=false 라 포기 상한에도 안 걸린다(대기열이 비면 풀리는 일이다). 다시 집을 때의 kill 은 이미 없는 세션이라 멱등이다.
 */
export function deferReapWhenQueueFull(attempt: ReapAttempt, queued: EnqueueVerdict | "skip"): ReapAttempt {
  if (queued !== "full" || !attempt.done) return attempt;
  return { done: false, reached: false, why: `세션은 걷었으나 워크트리 회수 대기열이 가득 차(${WORKTREE_RECLAIM_QUEUE_CAP}건) 다음 회차로 미룬다` };
}

/**
 * 회수기용 kill 한 번(#2622 ⓐ) — **멱등 회수**.
 *
 * kill 이 실패해도 그것만으로 「아직 살아 있다」가 아니다. 실측된 이 사고의 실제 모양은 정반대였다:
 *  세션이 **이미 없어서** 노드의 소유 확인(assertManage → ownerMeta)이 403 을 냈고, 회수기는 그걸
 *  「닿지 못함」으로 읽어 이틀을 재시도했다. 그래서 실패하면 **그 세션이 없는지 노드에 확답을 구한다.**
 *
 * ⚠ `nodeSessionGone` 은 #835 의 「확답 only」 계약이다 — `true`(없다) · `false`(살아있다) · `null`(판정 불가).
 *  `true` 일 때만 회수 성공으로 접는다. `null` 을 성공으로 접으면 그게 바로 #1675 리뷰의 거짓 성공이다.
 */
async function reapKill(t: FailedTaskRow): Promise<ReapAttempt> {
  //  샌드박스 판(#4012) — 회수는 «멈춤» 이 아니라 **치우기**다(끝난 유닛 reset-failed + 폴더 삭제). 살아 있으면 op 가
  //   거절하고(active) 다음 회차에 다시 본다. 판에 실어 준 MCP 토큰도 여기서 한 번 더 회수한다(취소 경로는 finish 를 안 탄다).
  if (t.node_id === CENTRAL_NODE_ID && isSandboxTaskDir(t.task_dir)) {
    if (t.session_id) {
      const { revokeSessionHookToken } = await import("../terminal/profiles.js");
      await revokeSessionHookToken(t.session_id).catch(() => { /* 다음 회차 */ });
    }
    //  codex 판이 토큰을 갱신했으면 **치우기 전에** 거둔다(치우면 반환 파일도 사라진다 — #4012 T2).
    await harvestSandboxReturn({ id: t.id, requester: t.requester, harness: String(t.harness ?? ""), task_dir: t.task_dir ?? null, ai_account: t.ai_account ?? null });
    const r = await reapSandboxTask(String(t.task_dir), false);
    return decideReap(r.done, null, r.why, r.reached);
  }
  const r = await killTaskAnywhere(t);
  //  실패 판은 사후 검시용으로 세션과 함께 워크트리도 남겨 뒀다 — 보존 상한이 세션을 걷는 이 자리가 워크트리의 끝이다.
  const queued = r.gone ? queueCentralWorktreeReclaim(t) : "skip";
  // 확답을 구하는 건 **kill 이 실패했을 때뿐**이다 — 성공했으면 RPC 를 한 번 더 쏠 이유가 없다.
  const gone = r.gone || !t.node_id || t.node_id === CENTRAL_NODE_ID || !t.session_id
    ? null
    : await nodeSessionGone(t.node_id, t.session_id).catch(() => null);
  return deferReapWhenQueueFull(decideReap(r.gone, gone, r.why, r.reached), queued);
}

// 실패 세션 회수 tick(#1675 ①) — 보존 상한(개수·TTL) 밖의 실패 세션을 걷는다.
//  ⚠ 실패해도 조용히 넘어간다: 회수가 스케줄러 tick 을 깨면 정작 위탁 감시가 멈춘다.
async function reapFailedSessions(): Promise<void> {
  try {
    const p = await effectiveDelegatePolicy(loadDelegatePolicy);
    await reapFailedTaskSessions(
      reapKill,
      { keep: p.keep_failed_sessions, ttlMin: p.failed_session_ttl_min },
    );
  } catch (err) {
    logger.warn({ err: (err as Error)?.message }, "실패 위탁 세션 회수 tick 오류(비치명)");
  }
}

/**
 * #4051 — 맥락 잡이 자격 때문에 멈췄다는 사실을 실행 멤버에게 알린다(앱 알림 · 반나절에 한 번).
 *  동적 import — 이 파일은 노드 에이전트 번들 경계 가까이에 있다(무거운 간선을 늘리지 않는다). **던지지 않는다.**
 */
async function notifyHeadless(o: { memberId: string; harness: string; reason: "no_credential" | "auth_failure"; label?: string | null }): Promise<void> {
  try {
    const { notifyHeadlessCredentialProblem } = await import("../org/credentials/headless-connect.js");
    await notifyHeadlessCredentialProblem(o);
  } catch (err) {
    logger.warn({ err: (err as Error)?.message, requester: o.memberId }, "헤드리스 자격 알림 실패(비치명)");
  }
}

/**
 * 끝난 판을 다루는 손(#6830). 끝을 어떻게 볼지(계정 탓인가 · 무엇을 적고 누구에게 알리나)는 finish 한 벌이고, 판이 도는 방식마다 다른 것만 여기 둔다.
 *  이 파일의 것(handsOf)은 스케줄러가 곧바로 띄우고 지켜보는 판이고, 에이전트의 실행으로 도는 위탁의 것은 agent-runtime/delegated-live.ts 에 있다.
 */
export interface TaskHands {
  /** 하네스가 스스로 끝낸 판이 아니다(시간 상한 · 무출력 · 밖에서 닫힘). 다음 계정으로 잇지 않는다. */
  cut?: boolean;
  /** 판이 돈 곳의 시간대. 모르면 null — Codex 는 한도가 풀리는 때를 시간대 없이 적는다. */
  tz: string | null;
  /** 도중에 끊긴 판의 대화 번호와, 하네스가 판을 끝내며 한 말. 읽지 못했으면 null. */
  trace(): Promise<ReturnType<typeof readTrace> | null>;
  /** false = 그 사이 취소됐거나 다른 쪽이 먼저 닫았다. movable = 다음 계정을 찾는 사이 행이 바뀌었을 수 있다. */
  close(ok: boolean, result: Record<string, unknown>, error: string | null, movable: boolean): Promise<boolean>;
  /** 앞 판을 거두고 다음 계정으로 돌게 줄을 세운다. use = 미리 정한 계정(중앙 샌드박스의 정리 업무). false 는 close 와 같다. */
  requeue(move: Move, node: string, use?: { account: string; from: string }): Promise<boolean>;
  /** 닫은 판의 자리를 걷는다 — 실패한 판은 사람이 열어 볼 수 있게 남긴다. */
  clear(ok: boolean): Promise<void>;
}
const handsOf = (t: DelegateTask): TaskHands => ({
  tz: isSandboxTaskDir(t.task_dir) ? "UTC" : null,   // 샌드박스의 시계는 세계표준시다. 구성원의 컴퓨터는 시간대를 모른다.
  trace: () => traceOf(t),
  close: (ok, result, error, movable) => markFinished(t.id, ok, result, error, movable ? { run: t.session_id ?? null } : undefined),
  requeue: async (move, node, use) => {
    //  앞 판의 세션은 걷는다 — 행의 좌표가 새 판의 것으로 바뀌면 다시 찾을 길이 없다. 못 걷었으면 좌표를 남긴다(requeue 와 같다).
    const k = await killTaskAnywhere(t);
    return requeueOnAccount(t.id, { session: t.session_id, node, move, use, orphan: k.gone ? null : { node: t.node_id, session: t.session_id } });
  },
  clear: (ok) => clearTask(t, ok),
});

// 상태 전이만 DB 에 기록한다 — 의뢰 세션 통지는 하지 않는다(§11: 흐름은 CLI 프로세스가 pull/스트림).
//  metrics(#6111) — 판의 실행 기록(토큰 · 비용 · 왕복 · 도구 호출). 스트림을 읽고 끝난 판(정상 · exit 비0)만 있다 —
//   시간 상한 · 무출력 · 노드 유실로 닫는 판은 스트림을 안 읽으므로 없다. 원격 노드가 보낸 값도 여기서 다시 만든다(sanitize).
export async function finish(t: DelegateTask, ok: boolean, exit: number | null, summary?: string, error?: string, metrics?: unknown, failure?: string, by: TaskHands = handsOf(t)): Promise<void> {
  liveSeen.delete(t.id);
  //  #6830 — AI 계정 목록에서 고른 계정으로 돈 판이면 하네스가 말한 까닭(failure)까지 오류에 싣는다. 그 밖의 판에는 싣지 않는다 —
  //   아래 자격 실패 판정이 오류를 읽고 업무를 끄는데, 토큰 갱신이 겹친 잠깐의 401 도 까닭에 적혀 온다(#6745).
  const account = t.ai_account ?? null, { tz } = by, said = by.cut ? undefined : summary;   // said = 계정을 판정할 때 보는 요약
  if (account && failure) error = [error, failure].filter(Boolean).join(" — ");
  // 자격 실패 판정(#1675 ②③) — markFinished **전에** 해서 결과에 함께 남긴다(사후 조회로 원인이 보이게).
  //  #6097 노드 작업은 하네스 로그인을 안 쓴다 — 실패 문장이 우연히 인증 실패 모양이어도 크론 정지·자격 알림을 울리지 않는다.
  const auth = ok || t.exec_profile === ACTION_PROFILE ? null : detectAuthFailure({ error, summary: said });
  const runMetrics = metrics == null ? null : sanitizeRunMetrics(metrics), tools = by.cut ? null : runMetrics?.tool_calls ?? null;
  //  #6830 — 고른 AI 계정으로 돈 판의 결과는 그 계정에 적는다. 종결을 적으면 다음 차례가 곧바로 계정을 고를 수 있어 그보다 먼저 적는다.
  if (account) await (await import("../ai-accounts/duty-live.js")).noteDuty(account, { ok, summary: said, error, refused: !!auth, startedAt: t.started_at, tz, worked: workedIn({ tools, summary: said }) === true });
  //  #6830 — 위탁이 계정 탓에 끝났으면 닫지 않고 다음 AI 계정으로 잇는다. 이을 계정이 없을 때만 아래 종전 처리(정기 작업 멈춤 · 알림)로 간다.
  const movable = !ok && movableKind(t, isSandboxTaskDir(t.task_dir));
  const moved = movable ? await moveOn(t, { summary: said, error, refused: !!auth, tools }, by) : null;
  if (moved === "queued") return;
  const stuck = !movable || !!moved;   // 이을 계정이 없다
  if (moved) error = [error, moved.why].filter(Boolean).join(" — ");
  const closed = await by.close(ok, {
    exit, node: t.node_id, session: t.session_id, task_dir: t.task_dir,
    summary: (summary ?? "").slice(0, 8192), ...movedNote(t),
    ...(auth ? { auth_failure: { label: auth.label, from: auth.from } } : {}),
    ...(runMetrics ? { metrics: runMetrics } : {}),
  }, error ?? null, movable);
  if (!closed) return;   // 다음 계정을 찾는 사이 취소됐거나, 같은 판의 보고가 또 와서 이미 넘어갔다
  await by.clear(ok);
  logger.info({ task: t.id, ok, node: t.node_id, auth: auth?.label ?? null }, "위탁 태스크 종결");
  //  #6097 노드 작업 — 실패 · 목표 미달을 노드 주인 ∪ 의뢰자에게(매니지드엔 cron-watch 가 없어 이게 유일한 통로다).
  if (t.exec_profile === ACTION_PROFILE && t.node_id) {
    void notifyNodeActionOutcome({ task: t, nodeId: t.node_id, ok, reason: null, message: error ?? null, summary: summary ?? null });
  }

  // 자격 실패 대응 — 크론 정지 + 대기분 취소 + 알림. 실패해도 종결 자체는 이미 끝났다.
  //  #4051 — 맥락 잡이면 실행 멤버의 화면에도 올린다(조직 웹훅은 관리자만 본다 — 고칠 사람은 그 멤버다).
  //  #6830 — 고른 AI 계정이 거절된 것이면 둘 다 하지 않는다. 다음 차례가 다른 계정을 고르고, 남은 계정이 없으면 접수 쪽이 고칠 사람에게 알린다.
  //   첫 판의 로그인이 풀렸거나 구독이 막혀 넘어온 위탁이 여기서도 거절됐고 이을 계정이 없으면, 막힌 그 첫 로그인을 두고 종전처럼 한다. 첫 판이 한도였으면 하지 않는다: 그 로그인은 살아 있어 한도가 풀리면 다시 돈다.
  //   거절이 그 컴퓨터의 기록에만 적혀 있던 판(moveOn 이 읽는다)은 정기 작업을 끄지 않고 알리기만 한다 — 토큰 갱신이 겹친 잠깐의 401 도 기록에 적힌다.
  const first = movesOf(t.result)[0], broken = !account ? auth : auth && stuck && first && first.code !== "limit" ? movedFailure({ code: first.code, said: first.said }) : null;
  if (broken && isContextJob(t)) await notifyHeadless({ memberId: t.requester, harness: t.harness, reason: "auth_failure", label: broken.label });
  if (broken) {
    const policy = await effectiveDelegatePolicy(loadDelegatePolicy).catch(() => null);
    await handleAuthFailure(
      { taskId: t.id, requester: t.requester, cronJobId: cronJobIdFromMarker(t.requester_session), lane: cronLaneFromMarker(t.requester_session), auth: broken },
      { stopCron: policy?.auth_fail_stop_cron ?? true },
    ).catch((err) => logger.warn({ err, task: t.id }, "자격 실패 대응 오류(비치명)"));
  }
  else if (moved) await tellHalted(t, moved);
  // 실패 세션이 하나 늘었으니 그 자리에서 상한을 다시 적용한다 — tick 을 기다리면 그 사이 또 쌓인다
  //  (사고 당시 한 주기에 9건이 동시에 죽었다).
  if (!ok) await reapFailedSessions();
}
// 성공 = 세션 즉시 정리 · 실패 = 세션 보존(사후 검시 — 웹터미널로 열람)하되 **상한 안에서만**(#1675 ①).
//  종전엔 실패 세션이 무기한 남았고, 그게 어니스트 2026-08-12 에 2,300개까지 쌓여 박스를 무너뜨렸다.
async function clearTask(t: DelegateTask, ok: boolean): Promise<void> {
  if (t.node_id === CENTRAL_NODE_ID && isSandboxTaskDir(t.task_dir)) {
    //  샌드박스 판(#4012) — 실어 준 MCP 토큰을 회수하고 끝난 유닛을 치운다. 실패 판은 폴더를 **남긴다**(사후 검시 —
    //   실패 세션 회수기가 보존 상한대로 나중에 지운다). 유닛은 둘 다 비운다(같은 키로 다시 띄울 수 있게).
    const { revokeSessionHookToken } = await import("../terminal/profiles.js");
    if (t.session_id) await revokeSessionHookToken(t.session_id).catch(() => { /* 회수기가 다시 본다 */ });
    //  codex 판이 토큰을 갱신했으면 **치우기 전에** 거둔다(#4012 T2). 성공·실패 모두 — 실패 판도 갱신은 했을 수 있다.
    await harvestSandboxReturn(t);
    await reapSandboxTask(String(t.task_dir), !ok).catch(() => { /* 회수기가 다시 본다 */ });
  } else if (ok && t.session_id && t.node_id) {
    if (t.node_id === CENTRAL_NODE_ID) {
      await killTaskSession(t.session_id).catch(() => { /* 이미 없음 */ });
      if (queueCentralWorktreeReclaim(t) === "full") {
        logger.warn({ task: t.id, cap: WORKTREE_RECLAIM_QUEUE_CAP }, "위탁 워크트리 회수 대기열 만석 — 이 워크트리는 남긴다(성공 종결은 다시 집는 자리가 없다)");
      }
    } else await nodeRpc(t.node_id, "kill", { user: { userId: t.requester }, id: t.session_id }).catch(() => { /* 노드 이탈 등 */ });
  }
}

/** 계정 탓에 더 이을 수 없다 — why = 오류에 덧붙일 말 · tired = 계정은 있을 수 있지만 이미 상한만큼 이었다. */
interface Halt { code: Move["code"]; tired?: true; why: string }
/**
 * #6830 — 끝난 판이 계정 탓(한도 · 로그인 · 구독)이면 같은 컴퓨터에서 다음 AI 계정으로 다시 돌게 줄을 세운다. 규칙은 ai-accounts/delegate.ts.
 *  중앙 샌드박스의 정리 업무는 접수할 때처럼 고른다(duty-live.nextDuty). 일을 하다 끊겼거나 이을 계정이 없으면 잇지 않고 실패로 닫는다 — 남은 자료는 다음 차례가 다시 집고, 계정이 없다는 것도 그때 접수가 알린다.
 *  "queued" = 이 판은 닫지 않는다(줄을 세웠거나, 그 사이 취소돼 세우지 못했다) · Halt = 계정 탓인데 더 이을 수 없다 · null = 계정 탓이 아니거나 잇지 않는다. 던지지 않는다.
 */
async function moveOn(t: DelegateTask, o: { summary?: string; error?: string; refused: boolean; tools: number | null }, by: TaskHands): Promise<"queued" | Halt | null> {
  if (!t.node_id) return null;
  try {
    //  일을 하다 끊긴 판은 하네스가 끝내며 한 말만 본다. 요약은 AI 가 쓴 글일 수 있고, stderr 에는 다른 서버의 로그인 오류가 섞인다(MCP «authentication required») — 그것까지 읽으면 다른 일로 끝난 판을 되풀이한다.
    //   그 말을 읽지 못했으면 요약에 적힌 한도만 믿는다. 시작도 못 한 판은 요약과 stderr 를 먼저 보고, 거기 까닭이 없을 때 그 말을 본다(Codex 는 거절을 스트림에만 적을 수 있다).
    const { dutyBlock, nextDuty, noteDuty } = await import("../ai-accounts/duty-live.js"), worked = workedIn(o), at = Date.now(), boxed = isSandboxTaskDir(t.task_dir);
    if (worked === null || (worked && boxed)) return null;   // 하네스가 끝낸 판이 아니다 · 중앙 샌드박스에서 일을 하다 끊긴 정리 업무다
    const plain = worked ? null : dutyBlock({ ok: false, ...o, tz: by.tz }, at), trace = plain ? null : await by.trace();
    const said = { ok: false, tz: by.tz, ...(trace ? { error: trace.stop, refused: !!detectAuthFailure({ error: trace.stop }) } : { summary: o.summary }) };
    const read = plain ?? dutyBlock(said, at), block = worked && !trace && !read?.limitedUntil ? null : read;
    const cause = moveCause({ block, tools: o.tools, summary: o.summary });
    if (!cause) return null;
    if (t.ai_account && !worked && !plain) await noteDuty(t.ai_account, { ...said, startedAt: t.started_at });   // 종결 처리는 이 말을 보지 못했다 — 적지 않으면 같은 계정을 다시 고른다
    const why = { limit: "이 위탁을 돌린 AI 계정의 한도가 찼고", login: "이 위탁을 돌린 AI 계정의 로그인이 풀렸고", plan: "이 위탁을 돌린 AI 계정의 구독을 쓸 수 없고" }[cause.code];
    if (movesOf(t.result).length >= MAX_MOVES) return boxed ? null : { code: cause.code, tired: true, why: `${why}, 이미 ${MAX_MOVES}번 이어 가서 더 잇지 않습니다.` };
    const { nextAccount } = await import("../ai-accounts/delegate-live.js"), { BOOT_WAIT_MS } = await import("../ai-accounts/logins.js");
    const duty = boxed ? await nextDuty(t) : null, next = boxed ? null : await nextAccount(t, accountPlace(t.node_id), { first: await leaseEnvFor(t), waitMs: BOOT_WAIT_MS });
    if (boxed && !duty) return null;
    if (next?.state === "none") {
      return { code: cause.code, why: `${why}, ${next.refuses === "windows" ? "이어서 쓸 AI 계정은 있지만 윈도우 컴퓨터에서는 다른 ChatGPT 로그인으로 실행하지 못합니다. 그 계정을 쓸 수 있는 맥이나 리눅스 컴퓨터에 맡기면 이어 갑니다."
        : next.refuses ? "이어서 쓸 AI 계정은 있지만 이 컴퓨터의 라이블리가 오래되어 받지 못합니다. 그 컴퓨터의 라이블리를 업데이트하면 다음부터 이어 갑니다."
        : "이어서 쓸 다른 AI 계정이 없습니다(개인 계정은 그 주인의 컴퓨터에서만 씁니다)."}` };
    }
    const words = redactTaskText([trace?.stop, o.summary, o.error].map((x) => (x ?? "").trim()).find(Boolean) ?? "").slice(0, 300) || null;
    const queued = await by.requeue({ ...cause, said: words, ...(cause.midway ? { conversation: trace?.conversation ?? null } : {}) }, t.node_id, duty ?? undefined);
    logger.info({ task: t.id, node: t.node_id, code: cause.code, midway: !!cause.midway, queued }, "위탁을 다음 AI 계정으로 잇는다");
    return "queued";
  } catch (err) {
    logger.warn({ task: t.id, err: redactTaskText((err as Error)?.message ?? err) }, "위탁을 다음 AI 계정으로 잇지 못했다 — 종전처럼 닫는다");
    return null;
  }
}
/** 일을 하다 끊긴 판이 그 컴퓨터에 남긴 스트림에서 대화의 번호와 하네스가 끝내며 한 말을 읽는다. 읽지 못하면 null. */
async function traceOf(t: DelegateTask): Promise<ReturnType<typeof readTrace> | null> {
  const dir = t.task_dir ?? "", node = t.node_id ?? "";
  try {
    const osUser = node === CENTRAL_NODE_ID ? await requesterOsUser(t.requester) : null;
    return readTrace(await streamEnds((from) => (node === CENTRAL_NODE_ID ? tailTask(dir, from, osUser) : nodeRpc<TailResult>(node, "tailTask", { taskDir: dir, from }))), t.harness);
  } catch (err) {
    logger.warn({ task: t.id, node, err: redactTaskText((err as Error)?.message ?? err) }, "도중에 끊긴 위탁의 기록을 읽지 못했다");
    return null;
  }
}
/**
 * #6830 — 정기 작업의 위탁이 계정 탓에 끝났고 더 잇지 못한다. 정기 작업은 까닭을 보는 사람이 없어 돌리기로 정한 사람에게 알린다(같은 까닭은 12시간에 한 번 — ai-accounts/stopped).
 *  세션에서 시킨 위탁은 시킨 쪽이 그 자리에서 까닭을 읽으므로 알리지 않는다. 던지지 않는다.
 */
async function tellHalted(t: DelegateTask, { code, tired }: Pick<Halt, "code" | "tired">): Promise<void> {
  const job = cronJobIdFromMarker(t.requester_session);
  if (!job) return;
  try {
    const [{ tellStopped }, { PLAN_CHECK }, { agentsOf }, { itemsPool, one }] = await Promise.all([import("../ai-accounts/stopped.js"), import("../ai-accounts/choose.js"), import("../v6/record/task-agent.js"), import("../db/client.js")]);
    const [agent] = await agentsOf([t]), label = (await one(itemsPool, `SELECT label FROM org_cron WHERE id=$1`, [job]) as { label?: string | null } | undefined)?.label;
    const rest = tired ? `다른 계정으로 ${MAX_MOVES}번 이어 갔지만 끝내지 못했어요.` : "이어서 쓸 다른 AI 계정이 없어요.";
    await tellStopped({
      of: { kind: "agent", key: agent?.key ?? "delegate", name: agent?.name ?? "라이블리" }, title: label || job, asker: t.requester, sponsor: null, expired: [],
      ...(code === "limit" ? { code: "limit_reached", message: `이 일을 실행한 AI 계정의 한도가 찼고, ${rest}`, fix: "AI 계정을 추가하면 다음 차례부터 실행돼요. 그대로 두면 한도가 풀린 뒤에 실행돼요." }
        : code === "plan" ? { code: "login_required", message: `이 일을 실행한 AI 계정의 구독을 쓸 수 없고, ${rest}`, fix: `${PLAN_CHECK} 환경설정의 AI 계정에서 다른 계정을 추가해도 돼요.` }
        : { code: "login_required", message: `이 일을 실행한 AI 계정의 로그인이 풀렸고, ${rest}`, fix: "환경설정의 AI 계정에서 다시 로그인하거나 다른 계정을 추가해 주세요." }),
    });
  } catch (err) { logger.warn({ task: t.id, job, err: (err as Error)?.message }, "멈춘 정기 작업을 알리지 못했다"); }
}
/** 계정을 고를 때의 자리 — 셀프호스팅의 중앙이면 null(ai-accounts/delegate-live). */
export const accountPlace = (nodeId: string): string | null => (nodeId === CENTRAL_NODE_ID ? null : nodeId);

/** #6097 노드 작업 배정 재판정 — 개인 노드면 의뢰자 = 지금의 주인, 공유 노드면 주인 ∪ 관리자. */
async function nodeActionAssignable(row: { owner_member: string | null; shared?: boolean | null }, requester: string): Promise<boolean> {
  if (!requester) return false;
  if (row.owner_member === requester) return true;
  if (row.shared !== true) return false;
  //  구성원의 실제 역할로 잰다 — 헤드리스 경로와 같은 판정 한 벌(headless-connect.memberIsAdminNow · isActiveAdminMember).
  const { memberIsAdminNow } = await import("../org/credentials/headless-connect.js");
  return memberIsAdminNow(requester);
}

/** #6097 노드 작업 결과 알림 — 실패 · 목표 미달만. 던지지 않는다(스케줄러 tick 을 깨면 안 된다). */
async function notifyNodeActionOutcome(o: {
  task: Pick<DelegateTask, "id" | "requester" | "flags">; nodeId: string; ok: boolean; reason: string | null;
  message?: string | null; summary?: string | null;
}): Promise<void> {
  try {
    const { nodeActionFeedback } = await import("./task-store.js");
    const fb = o.summary ? nodeActionFeedback(o.summary) : null;
    const { notifyNodeActionOwner } = await import("../scheduler/node-action-notify.js");
    await notifyNodeActionOwner({ nodeId: o.nodeId, requester: o.task.requester, action: String(o.task.flags?.action ?? ""), ok: o.ok, reason: o.reason, feedback: fb });
  } catch (err) { logger.warn({ err: (err as Error)?.message, task: o.task.id }, "노드 작업 알림 실패(비치명)"); }
}

/** (순수) 이 taskdone 보고를 받아 종결해도 되나. 재큐·취소 뒤 늦게 온 보고 · 다른 노드의 보고는 버린다.
 *  sessionId(#6097)는 **보고에 있을 때만** 대조한다 — 옛 번들은 안 싣는데, 그 보고를 버리면 위탁이 timeout 까지 멈춘다. */
export function taskDoneAccepted(
  t: Pick<DelegateTask, "status" | "node_id" | "session_id" | "agent_run"> | null | undefined,
  nodeId: string, m: Pick<TaskDoneMsg, "sessionId">,
): boolean {
  if (!t || t.agent_run || t.status !== "running" || t.node_id !== nodeId) return false;   // agent_run(#6830) — 그 판의 끝은 에이전트의 실행 쪽이 맞춘다(agent-runtime/delegated-live)
  if (m.sessionId && t.session_id && m.sessionId !== t.session_id) return false;
  return true;
}

// 원격 taskdone push 수신(레지스트리 훅).
//  ★ #6097 — **LISTEN_STEPS 에서 건다**(boot/housekeeping). 종전엔 startTaskScheduler(DB 체인 · gate scheduler)에서만
//   걸려, 요청별 테넌시(매니지드 중앙 게이트웨이)에선 한 번도 안 걸렸다 — 배차는 task-dispatch 스윕이 돌리는데
//   완료 보고는 받을 사람이 없어 버려지고(registry 의 taskDoneHandler 가 null) 원격 위탁은 timeout 으로만 끝났다.
//   셀프호스트도 노드 WS 수신(LISTEN)보다 늦게 걸려 부팅 직후 보고가 버려질 수 있었다. 단일 슬롯 대입이라 두 번 걸어도 덮어쓸 뿐이다.
//   노드 메시지는 registry 가 이미 그 연결의 테넌트 문맥 안에서 부른다(onNodeMessage → inTenant).
export function armTaskDoneHook(): void {
  onTaskDone((nodeId, m) => {
    void (async () => {
      const t = await getTask(m.taskId);
      if (!taskDoneAccepted(t, nodeId, m)) return; // 재큐/취소 뒤 늦게 온 보고 · 다른 판의 보고 — 무시
      await finish(t!, m.ok, m.exit, m.summary, m.error, m.metrics);
    })().catch((err) => logger.warn({ err, task: m.taskId }, "taskdone 처리 실패"));
  });
}

// 노드가 (재)접속해 hello 를 마치면 그 노드의 running 위탁에 watchTask 를 다시 보낸다(#6097 · 멱등).
//  종전 재장전은 tick 이 그 노드를 오프라인으로 본 경우(node_lost_at)에만 일어났다 — 에이전트가 tick(5초) 안에
//  재접속하면(자가갱신 등) 노드의 추적 목록이 빈 채로 남아 taskdone 이 안 오고, 위탁이 timeout 까지 멈췄다.
//  같은 LISTEN_STEPS 에서 건다(매니지드에서도 걸리게).
export function armNodeHelloRewatch(): void {
  onNodeHello(async (nodeId) => {
    const mine = (await runningTasks()).filter((t) => t.node_id === nodeId && t.session_id && t.task_dir);
    for (const t of mine) {
      await nodeRpc(nodeId, "watchTask", { taskId: t.id, sessionId: t.session_id, taskDir: t.task_dir, harness: t.harness })
        .catch(() => { /* 다음 재연결·tick 이 다시 본다 */ });
    }
  });
}

/**
 * #6097 노드 작업 기본 켬 — 노드가 정리 작업을 할 줄 안다고 (처음) 알리면 그 노드에 저장소 자동 정리 잡을 한 번 깐다(상민님 D1).
 *  hello · capsUpdate 둘 다에서 불린다(registry.onNodeCaps). 깔지 말지는 node-action-defaults 가 정한다(원자적 «한 번»).
 *  ⚠ 노드 메시지는 inTenant 안에서 오므로(registry) 그 노드의 워크스페이스에 깐다.
 */
export function armNodeActionDefaults(): void {
  onNodeCaps(async (nodeId, caps) => {
    const { ensureNodeActionDefaults } = await import("../scheduler/node-action-defaults.js");
    const r = await ensureNodeActionDefaults(nodeId, caps);
    if (r === "installed") logger.info({ node: nodeId }, "노드 작업 기본 켬 — 저장소 자동 정리 잡을 깔았다(#6097 D1)");
  });
}

// 큐 대기 상한(⑤) — queue:true 로 등록한 태스크가 적합 노드를 이 시간 안에 못 얻으면 no_capacity 로 실패.
//  무한 대기(사용자 지적) 방지. 기본 10분, env 로 조정.
const QUEUE_MAX_MS = Math.max(0, Number(process.env.LIVELY_TASK_QUEUE_MAX_MS ?? 600_000));

// 배치 불가 사유(하네스에게 '왜 안 되는지'를 즉답 — 로컬 폴백 판단 재료). 각 후보 노드의 탈락 이유를 모은다.
//  ★ 문장 옆에 **코드**를 함께 낸다(#3994 T5 · #968) — 호출부가 «기다리면 풀리는 것(capacity)»과
//   «영영 못 도는 것»을 가르려면 판정 축이 필요한데, 문장을 파싱해 가르면 문구를 다듬는 순간 조용히 깨진다.
function capacityReason(t: Pick<DelegateTask, "need_cpu" | "need_ram_mb" | "need_disk_mb" | "needs_docker" | "harness" | "agent_run"> & { exec_profile?: string | null; flags?: Record<string, string> | null; node_pref?: string | null }, nodes: SchedulableNode[], requiresRunner=!!t.agent_run): { code: AssignFailCode; text: string } {
  //  #6097 노드 작업 — 하네스 안내(«lively node --daemon» · 하네스 바꾸기)가 나가면 엉뚱하다. 그 작업을 받을 노드가 없다고 말한다.
  if (t.exec_profile === ACTION_PROFILE) {
    return { code: "no_nodes", text: `노드 작업 ${t.flags?.action ?? "?"} 을 받을 노드가 없다(${t.node_pref ?? "?"} — 오프라인 · 권한 없음 · 그 컴퓨터의 lively 가 이 작업을 모름(lively update))` };
  }
  if (!nodes.length) return { code: "no_nodes", text: "가용 노드 없음(쓸 수 있는 노드가 없음 — 위탁은 중앙 + 본인이 등록한 노드 + 관리자가 공유 노드로 지정한 노드에만 갑니다. 공유 노드로 보내려면 환경설정 ▸ AI 계정 맨 아래의 «로그인 정보 직접 넣기»에 Claude 로그인 정보를 넣어 두어야 합니다)" };
  // #1884 — 하네스를 못 띄우는 건 용량 문제가 아니다. 후보 전부가 그 사유면 그렇게 말한다(셋업토큰 안내로 헛다리 짚지 않게).
  if (!nodes.some((n) => n.harnesses.includes(t.harness))) {
    // ⚠ #2128 — "지원하는 노드 없음"이라고 **단정하지 않는다.** 이 목록은 노드가 hello 로 스스로 보고한 것이고,
    //  낡은 인스턴스가 좁은 PATH 로 굳으면 **그 CLI 가 잘 도는 PC 도 없다고 보고한다**(실측 2026-08-26 hammurabi:
    //  claude 세션 8/8 이 정상 실행되는데 검출은 [shell] 하나였다). 그 상태에서 "없다"고 못 박으면 사람은 설치·
    //  셋업토큰을 의심하며 헛다리를 짚는다. 사실(보고된 목록)만 대고, 보고가 틀릴 수 있다는 것과 조치를 함께 말한다.
    return { code: "no_harness", text: `하네스 ${t.harness} 를 보고한 노드 없음 — ` + nodes.map((n) => `${n.id}: [${n.harnesses.join(",")}]`).join(" · ")
      + `. 이 목록은 각 노드가 스스로 보고한 것입니다 — 그 CLI 가 깔려 있는데도 안 보이면 그 PC 에서`
      + ` \`lively node --daemon\` 을 다시 실행해 주세요(낡은 인스턴스가 좁은 PATH 로 굳으면 못 찾습니다).`
      + ` 정말 없다면 그 CLI 가 깔린 노드를 등록하거나 잡/위탁의 하네스를 바꾸세요.` };
  }
  //  컴퓨터를 지정했으면 그 컴퓨터의 까닭만 말한다 — 다른 컴퓨터는 처음부터 후보가 아니다.
  const asked = t.node_pref ? nodes.filter((n) => n.id === t.node_pref) : nodes;
  if (!asked.length) return { code: "capacity", text: `가용 노드 없음 — 지정한 컴퓨터(${t.node_pref})가 꺼져 있거나 이 위탁을 받을 수 없음` };
  const bits = asked.map((n) => {
    if (!n.harnesses.includes(t.harness)) return `${n.id}: 하네스 ${t.harness} 미지원`;
    if (requiresRunner && !runsWork(n)) return `${n.id}: 라이블리가 오래되어 이 위탁을 받지 못함(그 컴퓨터에서 lively update)`;
    if (n.running >= n.capacity) return `${n.id}: 슬롯 만석(${n.running}/${n.capacity})`;
    if (t.needs_docker && !n.hasDocker) return `${n.id}: docker 없음`;
    if (!n.res) return `${n.id}: 리소스 미보고(오프라인?)`;
    if (t.need_ram_mb != null && n.res.mem_free_mb < t.need_ram_mb + 512) return `${n.id}: RAM 여유 ${n.res.mem_free_mb}MB < 요구 ${t.need_ram_mb + 512}MB`;
    if (t.need_disk_mb != null && n.res.disk_free_mb < t.need_disk_mb + 1024) return `${n.id}: 디스크 여유 ${n.res.disk_free_mb}MB 부족`;
    if (t.need_cpu != null && Math.max(0, n.res.cpus - n.res.load1) < t.need_cpu) return `${n.id}: 유휴코어 ${Math.max(0, n.res.cpus - n.res.load1).toFixed(1)} < 요구 ${t.need_cpu}`;
    return `${n.id}: 부적합`;
  });
  //  후보도 있고 하네스도 있는데 못 갔다 = 지금 **자리**가 없다. 자리는 나면 풀리므로 정상 배압이다.
  return { code: "capacity", text: "가용 노드 없음 — " + bits.join(" · ") };
}

// 자격 리스(④) — 의뢰자가 등록한 셋업토큰을 env 로 싣는다.
//  ⚠ 조회 키는 **owner 문자열**이다(`member:<id>`) — 멤버 id 를 그대로 넘기면 저장 키와 안 맞아 **항상 null** 이고
//  아무 오류도 안 난다(자격 없음으로 강등될 뿐). 실제로 그렇게 새고 있었다: 등록해도 리스가 영영 안 붙어
//  워커 디스크의 로그인 자격이 대신 쓰였고, 후보도 central 로 좁혀졌다(#1289 실측 — last_used_at 이 계속 null).
//  lookup 주입은 테스트용(저장소 없이 owner 키·강등 경로를 못박는다).
//  #1780 v2 §7-1(설계 R2-O8) — **의뢰자가 active 멤버일 때만** 리스한다. 토큰은 verifyDbToken 이 비활성 즉시
//  401 로 막지만, 이 리스는 토큰이 아니라 그 사람의 **벤더 구독 자격**이라 별도 축이다 — 안 보면 퇴사자의
//  setup-token 으로 새 런이 계속 배치된다(앱 무인 실행이 생기면 그 구멍이 곧 앱 통로가 된다). 조회 실패·삭제·
//  비활성 전부 "자격 없음"(undefined) 으로 접는다 — 종전 '시크릿 없음' 과 같은 강등 경로(fail-closed).
//  #1884 — 리스는 **태스크의 하네스**로 찾는다(LEASE_SECRET). 리스 수단이 없는 하네스(codex 등)는 저장소를 보지도 않고
//  undefined — claude 토큰을 codex 워커에 싣는 건 무의미하고, 그걸로 공유 노드가 열리면 안 된다.
export async function leaseEnvFor(
  t: Pick<DelegateTask, "requester" | "harness">,
  lookup: (owner: string, kind: string, scope: string) => Promise<{ secret: string | null } | null> = getMemberSecret,
  stateOf: (memberId: string) => Promise<string | null> = (id) => getMember(id).then((m) => m?.state ?? null),
): Promise<Record<string, string> | undefined> {
  const lease = LEASE_SECRET[t.harness];
  if (!lease) return undefined;
  const state = await stateOf(t.requester).catch(() => null);
  if (state !== "active") return undefined;
  const sec = await lookup(memberOwner(t.requester), lease.kind, "").catch(() => null);
  return sec?.secret ? { [lease.env]: sec.secret } : undefined;
}

// 후보/자격 정책(④ + #1540) — central 은 항상, 원격은 **본인이 등록한 노드 + 관리자가 공유로 지정한 노드**만.
//  판정은 node-access.remoteDelegateAllowed 단일 술어(접근 게이트와 같은 축 + 자격 리스 조건).
//  ⚠ 소유·공유·활성은 **매 tick DB 에서 다시 읽는다**(listNodes 1회). registry 의 conns 에 들린 노드 행은
//   **연결 시점 스냅샷**이라, 관리자가 공유를 끈 뒤에도 그 노드가 재연결하기 전까지 계속 열려 보인다 —
//   정책 변경이 즉시 듣지 않는 건 접근통제에서 결함이다. 쿼리 1회(노드 수는 수십 규모)로 그걸 없앤다.
async function candidatesFor(t:Pick<DelegateTask,"requester"|"exec_profile"|"harness"|"ai_account">,
  counts: Map<string, number>, extra: Map<string, number>, canLease?:boolean): Promise<{ nodes: SchedulableNode[]; env?: Record<string, string> }> {
  //  #4012 T3 — 샌드박스 op 가 있는 박스(매니지드)에서 중앙은 **맥락 잡 전용 샌드박스**다(schedulingRoute 머리말).
  const route = schedulingRoute(sandboxAvailable(), isContextJob(t));
  //  자격 — 샌드박스 판은 **샌드박스 자격 표**(codex 포함, #4012 T2)로, 그 밖은 원격 노드 리스 표로 빌린다.
  //   ⚠ 두 표를 합치지 않는다: codex 를 원격 리스 표에 넣으면 공유 노드가 노드 주인 로그인으로 codex 판을 돈다.
  //   AI 계정을 골라 둔 판(#6830)의 토큰은 자리가 난 뒤 assignOne 이 빌린다.
  const env = canLease!==undefined ? undefined : route.central === "sandbox" && t.ai_account ? undefined : route.central === "sandbox" ? await sandboxLeaseFor(t) : await leaseEnvFor(t);
  const running = (id: string): number => (counts.get(id) ?? 0) + (extra.get(id) ?? 0);
  const nodes: SchedulableNode[] = [];
  if (route.central === "sandbox") {
    if (!sandboxHarnesses || Date.now() - sandboxHarnesses.at > SANDBOX_HARNESS_TTL_MS) {
      sandboxHarnesses = { at: Date.now(), list: (await detectHarnesses()).filter((h) => SANDBOX_HARNESSES.includes(h)) };
    }
    nodes.push({
      id: CENTRAL_NODE_ID, kind: "central", central: true, hasDocker: false, harnesses: sandboxHarnesses.list,
      res: await sampleResources(sharedRoot().base).catch(() => null), capacity: CAP_SANDBOX, running: running(CENTRAL_NODE_ID),
    });
  }
  if (route.central === "tmux" && capCentral() > 0) {
    if (centralDocker === null) centralDocker = await detectDocker();
    // #1884 — 중앙 박스에 실제로 깔린 CLI ∪ 기준선(claude·codex·shell). 기준선을 합치는 이유: 게이트웨이 프로세스의 PATH 는
    //  launchd/systemd 것이라 사람 셸의 ~/.local/bin 이 빠져 `--version` 프로브가 못 찾을 수 있는데(스폰은 로그인 셸을 타서 된다),
    //  그때 중앙이 '아무 하네스도 못 띄움'이 되면 종전엔 돌던 claude 위탁까지 전부 배치 불가가 된다(회귀). 기준선 밖(antigravity·grok)만
    //  프로브 결과를 믿는다 — 종전 동작(중앙은 항상 후보)을 claude·codex 에 대해 그대로 보존한다.
    if (centralHarnesses === null) centralHarnesses = [...new Set([...await detectHarnesses(), ...nodeHarnesses(null)])];
    nodes.push({
      id: CENTRAL_NODE_ID, kind: "central", central: true, hasDocker: centralDocker, harnesses: centralHarnesses,
      res: await sampleResources(sharedRoot().base).catch(() => null), capacity: capCentral(), running: running(CENTRAL_NODE_ID),
    });
  }
  if (!route.remotes) return { nodes, env };
  const rows = new Map((await listNodes().catch(() => [])).map((n) => [n.id, n]));
  const isAction = t.exec_profile === ACTION_PROFILE;
  for (const r of schedulableRemotes()) {
    const row = rows.get(r.id);
    if (!row || !row.enabled) continue;                                          // 삭제·비활성(스냅샷은 모를 수 있다)
    //  #6707 — 고객 기기의 격리 실행은 세션마다 컨테이너를 따로 띄운다. 위탁 러너는 세션 없이 tmux 를 바로 열어 거기서는 돌지 못한다.
    if (row.guest) continue;
    if (isAction) {
      //  #6097 노드 작업 — 리스(하네스 로그인)를 안 본다. 배정 때 다시 판정: 개인 노드면 의뢰자 = 지금의 주인,
      //   공유 노드면 주인 ∪ 관리자(게이트웨이 저장소 정책을 관리자가 정하는 것과 같은 수준).
      if (!(await nodeActionAssignable(row, t.requester))) continue;
    } else if (!remoteDelegateAllowed(row, t.requester, canLease ?? Boolean(env))) continue;  // 남의 비공유 노드 · 자격 없는 공유 노드
    nodes.push({
      id: r.id, kind: row.kind, hasDocker: r.hasDocker, res: r.res, capacity: taskSlotsOf(row), running: running(r.id),
      harnesses: nodeHarnesses(row.agent_harnesses),   // #1884 — hello 가 보고한 것(DB 미러) · 미보고(구 번들)면 기준선
      caps: row.agent_caps ?? [],                       // #6097 — 노드 작업은 이걸로 거른다(DB 미러)
    });
  }
  return { nodes, env };
}

// 한 태스크를 후보와 매칭해 실제 배정(spawn)한다. counts/extra 는 같은 tick 과배정 방지(단발 호출은 빈 extra).
//  반환: assigned 되면 nodeId, 아니면 사람이 읽을 reason(하네스 로컬 폴백 판단용).
export interface AssignResult { assigned: boolean; nodeId?: string; reason?: string; code?: AssignFailCode }

/** 지금 배정(spawn 부터 markRunning 까지) 중인 태스크 id — 이 프로세스 안의 선점 표. 키는 문자열이다(withAssignClaim 안 주석). */
const assigning = new Set<string>();

/**
 * 한 태스크의 배정을 **한 경로만** 하게 한다. 선점에 실패하면 run 을 부르지 않고 null 을 준다.
 *
 * 왜 필요한가: 크론·delegate_run 은 태스크를 queued 로 만든 직후 tryAssignNow 를 부르고, 5초 tick 도 같은 queued 행을
 *  읽어 assignOne 에 들어간다. spawn 이 끝나 markRunning 이 불리기 전까지 행은 계속 queued 라 둘 다 판을 띄웠다 —
 *  같은 작업 폴더에서 두 스크립트가 자격 파일 하나를 두고 다퉈 한쪽이 «cat: .lease-… 없음» 으로 죽고, 그 exit 가 태스크를
 *  실패로 닫는 동안 다른 판은 끝까지 돌았다(task 12121, attempt=2 가 0.4초 만에 찍혔다).
 *  ① has→add 사이에 await 가 없어 같은 프로세스 안에서는 원자적이다. ② 선점 뒤 DB 상태를 다시 본다 — tick 이 들고 있는
 *  queued 목록은 순회 시작 시점의 것이라, 그 사이 다른 경로가 이미 running 으로 만든 행을 다시 띄우지 않게 한다.
 *  ⚠ 프로세스를 넘는 선점은 아니다 — 두 게이트웨이가 같은 DB 로 스케줄러를 함께 돌리는 구간(blue-green 배포의 old/new
 *   겹침이 매 배포마다 그렇다)에는 이 표가 서로 안 보인다. 그 구간은 markRunning 의 queued 조건이 나중에 막는다 — 늦게 기록하는
 *   쪽이 판을 거두므로 두 판이 끝까지 함께 돌지는 않는다. 다만 판정이 spawn 뒤라, 두 판이 같은 작업 폴더를 잠깐 함께 쓰며
 *   생기는 일(진 쪽 prepareTaskDir 가 이긴 쪽 exit·로그를 지우는 것)은 남는다. 자격 파일 경합은 spawn 마다 다른 파일 이름
 *   (spawnNonce — tasks.ts taskLeaseFile)으로 닫았다.
 */
export async function withAssignClaim<T>(
  id: number | string, stillQueued: () => Promise<boolean>, run: () => Promise<T>, claims: Set<string> = assigning,
): Promise<T | null> {
  //  키를 문자열로 맞춘다 — org_task.id 는 BIGSERIAL 이고 pg 는 int8 을 **문자열**로 돌려준다(DelegateTask.id 가 number 로 적혀 있어도
  //   행에서 온 값은 "15"). 숫자 15 로 부르는 경로가 하나라도 섞이면 Set 이 둘을 다른 키로 보아 선점이 조용히 샌다.
  const key = String(id);
  if (claims.has(key)) return null;
  claims.add(key);
  try {
    if (!(await stillQueued())) return null;
    return await run();
  } finally { claims.delete(key); }
}

/**
 * markRunning 이 거절한 판을 거둔다(best-effort — 실패는 로그로만).
 *  세션 id 는 spawn 마다 새로 만들므로 이 판만 죽는다. 샌드박스는 같은 (태스크, 회차) 판이 살아 있으면 두 번째 launch 를
 *  거절하므로 여기 오는 건 spawn 도중 취소된 경우뿐이고, 거둘 판도 이 판 하나다.
 */
async function discardRacedSpawn(c: SessionCoords): Promise<void> {
  //  ⚠ 이 판은 행에 좌표가 없다(markRunning 이 거절했다) — 실패 세션 회수기는 DB 좌표로만 걷으므로 여기서 못 거두면
  //   아무도 다시 보지 않는다. 그래서 실패는 좌표째 로그로 남긴다.
  const at = { session: c.session_id, node: c.node_id, task_dir: c.task_dir };
  try {
    const k = await killTaskAnywhere(c);
    if (!k.gone) logger.warn({ ...at, why: k.why }, "경합으로 거둘 판에 닿지 못했다");
    if (c.node_id === CENTRAL_NODE_ID && isSandboxTaskDir(c.task_dir)) {
      const { revokeSessionHookToken } = await import("../terminal/profiles.js");
      if (c.session_id) await revokeSessionHookToken(c.session_id)
        .catch((e) => logger.warn({ ...at, err: redactTaskText((e as Error)?.message ?? e) }, "경합으로 거둔 판의 훅 토큰 회수 실패"));
      const rp = await reapSandboxTask(String(c.task_dir), false);
      if (!rp.done) logger.warn({ ...at, why: rp.why }, "경합으로 거둔 샌드박스 유닛을 치우지 못했다");
    }
  } catch (err) { logger.warn({ ...at, err: redactTaskText((err as Error)?.message ?? err) }, "경합으로 거둘 판 정리 실패"); }
}

const IN_FLIGHT: AssignResult = { assigned: false, code: "in_flight", reason: "다른 경로가 이 태스크를 배정하고 있거나 이미 배정했다" };
//  markRunning 이 거절한 경우 — 다른 프로세스가 먼저 기록했거나 그 사이 취소됐다. 판정 축은 in_flight 와 같다(물러날 뿐 실패가 아니다).
const NOT_QUEUED: AssignResult = { assigned: false, code: "in_flight", reason: "행이 이미 queued 가 아니다 — 다른 경로가 먼저 기록했거나 그 사이 취소됐다" };

/**
 * 판에 보낼 글 — [맡은 에이전트의 글] · [앞 판이 도중에 끊겼으면 이어 가는 안내] · 받은 지시(#6830). 행의 prompt 는 받은 지시 그대로 둔다.
 *  as = 그 에이전트로 일하게 했으면 그 key(뜬 뒤 세션에 붙인다). 지시를 명령 인자로 받는 하네스에서 상한을 넘으면 에이전트의 글을 싣지 않는다 — 넘긴 채 띄우면 실행조차 되지 않는다.
 */
export async function promptOf(t: DelegateTask, node?: string | null) {
  const {prompt,as,opening}=await taskDelivery(t,node);
  return {prompt,as,opening};
}

type TaskForDelivery=Pick<DelegateTask,"id"|"requester"|"requester_session"|"agent_key"|"agent_binding"|"exec_profile"|"harness"|"prompt"|
  "flags"|"timeout_sec"|"need_cpu"|"need_ram_mb"|"need_disk_mb"> & Partial<Pick<DelegateTask,"node_id"|"result">>;
export async function taskDelivery(t:TaskForDelivery,node?:string|null,previewGuide?:import("../agent-runtime/guidance.js").Guide) {
  const { taskPurpose, taskOpening, taskMessage } = await import("../agent-runtime/task-opening.js");
  if (!taskPurpose(t)) return { prompt: t.prompt, as: null, opening: null, context:null };
  const { readGuide } = await import("../agent-runtime/guide-store.js");
  const { taskReport } = await import("../agent-runtime/task-report.js");
  const { currentWorkspaceId } = await import("../agent-runtime/ports.js");
  const { personaOf } = await import("../v6/record/task-agent.js");
  const [guide,who] = await Promise.all([previewGuide ?? readGuide(),personaOf(t)]);
  const context = taskOpening(t,currentWorkspaceId(),guide,node ?? t.node_id ?? null);
  const note = resumeNote(movesOf(t.result), t.harness);
  const {prompt,as,guideIncluded} = taskMessage(t.prompt,note,who,context?.body ?? "",
    HEADLESS[t.harness]?.promptViaArgv ? ARGV_PROMPT_MAX : undefined);
  const opening = context && {
    purpose:context.purpose, version:context.plan.revision, principal:context.plan.identity,
    included:guideIncluded, actor:as,
    settings:taskReport(context.plan,guideIncluded,!!as,!!context.body),
  };
  return {prompt,as,opening,context};
}

/** 그 로그인으로 도는 Codex 판이 이미 있으면 그 까닭 — 둘이 함께 토큰을 갱신하면 한쪽이 다른 쪽의 갱신 토큰을 무효로 만들 수 있다(#4012 T2). 끝나면 풀리는 것이라 배압이다. */
export async function soloBusy(t: DelegateTask, account: string, db?: Db): Promise<string | null> {
  if (!(await runningCountFor({ account, harness: "codex", taskDirPrefix: sandboxDataRoot(), except: t.id }, db))) return null;
  return `${t.ai_account ? "고른 AI 계정" : `실행 멤버(${t.requester})`}의 codex 판이 이미 돌고 있다 — 토큰 갱신 충돌을 피해 한 번에 하나씩`;
}
/**
 * 중앙 샌드박스에서 쓸 로그인. 접수 때 고른 AI 계정이 있으면 그 계정의 토큰이고(#6830), 없으면 의뢰자가 맡겨 둔 것(own)이다. solo = 한 번에 한 판만 도는 로그인 — 접근 토큰만 준 판은 갱신하지 않으므로 함께 돌 수 있다.
 *  쓸 수 없으면 그 까닭을 답으로 준다. 자격이 없으면 **지금** 끝낸다 — 기다려도 안 풀리고, 종전엔 이 경우가 10분 뒤 «적합 노드 없음» 으로만 드러났다. 실패로 닫으면 증류 «판정함» 기록도 되돌아가(markFinished) 자료가 인박스로 돌아온다.
 *  (#5999) 토큰을 뒤에서 갱신하는 중이면 끝내지 않는다 — 기다리면 풀리는 것이라 배압이다(다음 틱이 새 토큰을 읽는다).
 */
export async function sandboxLogin(t: DelegateTask, own?: Record<string, string>): Promise<{ env: Record<string, string>; solo: string | null } | AssignResult> {
  const codex = t.harness === "codex";
  if (t.ai_account) {
    const duty = await (await import("../ai-accounts/duty-live.js")).leaseDuty(t.ai_account, { runner: t.requester, agentKey: t.agent_key ?? null });
    if (duty.state === "ready") return { env: duty.env, solo: codex && duty.harvest ? t.ai_account : null };
    if (duty.state === "later") return { assigned: false, code: "capacity", reason: "고른 AI 계정의 토큰을 새로 받는 중 — 끝나면 이어서 배정한다" };
    const reason = "접수한 뒤 고른 AI 계정의 로그인이 풀렸거나, 이 업무에 쓸 수 없게 됐거나, 실행 멤버가 비활성이 됐다 — 다음 차례에 다시 고른다";
    await markFinished(t.id, false, { reason: "account_lost", last_assign: { code: "no_credential", reason } }, reason);
    logger.warn({ task: t.id, harness: t.harness }, "고른 AI 계정으로 돌 수 없게 됨 — 이 판은 실패로 닫는다");
    return { assigned: false, code: "no_credential", reason };
  }
  if (own) return { env: own, solo: codex ? `login:openai:${t.requester}` : null };
  if (t.harness === "claude" && await sessionLeasePending(t.requester).catch(() => false)) {
    return { assigned: false, code: "capacity", reason: `실행 멤버(${t.requester})의 Claude 로그인 토큰을 갱신하는 중 — 끝나면 이어서 배정한다` };
  }
  const cred = Object.hasOwn(SANDBOX_CREDS, t.harness) ? SANDBOX_CREDS[t.harness] : undefined;
  const reason = cred
    ? `실행 멤버(${t.requester})의 ${t.harness} 자격(${cred.kind}${t.harness === "claude" ? " · Claude 세션 로그인" : ""})이 없거나 멤버가 비활성이다 — 그 멤버가 [내 설정 ▸ AI 계정]에서 로그인하거나 연결하세요`
    : `${t.harness} 는 중앙 샌드박스 자격이 없는 하네스다 — 맥락 잡 실행 하네스를 claude·codex 로 두세요`;
  await markFinished(t.id, false, { reason: "no_credential", last_assign: { code: "no_credential", reason } }, reason);
  logger.warn({ task: t.id, requester: t.requester, harness: t.harness }, "맥락 잡 자격 없음 — 접수 즉시 실패");
  //  #4051 — 그 멤버 **화면으로** 올린다. 잡 겉상태는 초록이라(증류·분류·관리 액션은 ok 를 돌려준다) 알리지 않으면 아무도 모른다.
  //   하네스가 판 자격 표에 없는 경우는 관리자 설정 문제라 멤버에게 보내지 않는다. 던지지 않는다.
  if (cred) await notifyHeadless({ memberId: t.requester, harness: t.harness, reason: "no_credential" });
  return { assigned: false, code: "no_credential", reason };
}

/** 새 위탁의 배치만 판정한다. 계정의 등록 여부만 보고 자격을 읽거나 발급하지 않는다. */
export async function previewDelegatePlace(t: TaskDraft) {
  const {refusal,takesDelegated}=await import("../agent-runtime/delegated-live.js");
  const reason=await refusal({requester:t.requester}) ||
    (t.agent_binding && await (await import("../v6/record/task-agent.js")).taskAgentBlock(t));
  if (reason) return {ok:false as const,reason};
  const spec=LEASE_SECRET[t.harness];
  const [counts,requiresRunner,credential]=await Promise.all([
    runningCountByNode(),takesDelegated(t.harness),
    spec ? getMemberSecretPublic(memberOwner(t.requester),spec.kind,"").catch(()=>null) : null,
  ]);
  const canLease=!!credential?.has_secret && (await getMember(t.requester))?.state==="active";
  const {nodes}=await candidatesFor(t,counts,new Map(),canLease);
  const pick=matchNode(t,nodes,requiresRunner);
  if (!pick) return {ok:false as const,reason:capacityReason(t,nodes,requiresRunner).text};
  return {ok:true as const, node:pick.id, canLease};
}

async function assignOne(t: DelegateTask, counts: Map<string, number>, extra: Map<string, number>): Promise<AssignResult> {
  const r = await withAssignClaim(t.id, async () => (await getTask(t.id))?.status === "queued", async (): Promise<AssignResult> => {
    if (t.agent_binding) {
      const reason = await (await import("../v6/record/task-agent.js")).taskAgentBlock(t);
      if (reason) {
        if (!(await markFinished(t.id,false,{reason:"binding_changed"},reason,"queued"))) return NOT_QUEUED;
        if (t.agent_run) await (await import("../agent-runtime/delegated-live.js")).followClosed(t.id);
        return {assigned:false,code:"binding_changed",reason};
      }
    }
    const { nodes, env: own } = await candidatesFor(t, counts, extra);
    //  #4012 T3 — 맥락 잡은 멤버·워커 고정(node_pref)을 따르지 않는다: 기본 제공 잡은 중앙에서 돈다(상민님 결정).
    const sandboxJob = sandboxAvailable() && isContextJob(t);
    //  #6830 — 고른 AI 계정으로 도는 판은 중앙 샌드박스에서만 돈다. 접수한 뒤 샌드박스가 잠깐 사라졌다고 의뢰자의 로그인으로 다른 자리에서 돌리지 않는다.
    if (t.ai_account && !sandboxJob) return { assigned: false, code: "capacity", reason: "중앙 샌드박스를 기다리는 중 — 고른 AI 계정으로 도는 위탁은 그 자리에서만 돈다" };
    //  #6830 — 계정 때문에 다시 선 위탁은 앞 판이 돈 컴퓨터에서 다음 계정으로 돈다. 어느 계정인지는 여기서 다시 고른다 — 줄에 있는 사이 한도가 차거나 승격이 풀렸을 수 있다.
    const again = !sandboxJob && movesOf(t.result).length > 0, on = sandboxJob ? { ...t, node_pref: null } : again ? { ...t, node_pref: String(t.result?.retry_on ?? "") || t.node_pref } : t;
    const pick = matchNode(on, nodes);
    if (!pick) { const why = capacityReason(on, nodes); return { assigned: false, code: why.code, reason: why.text }; }
    const next = again ? await (await import("../ai-accounts/delegate-live.js")).nextAccount(t, accountPlace(pick.id), { first: own }) : null;
    if (next?.state === "later") return { assigned: false, code: "capacity", reason: "다음 AI 계정의 토큰을 새로 받는 중 — 끝나면 이어서 돈다" };
    if (next?.state === "none") {
      //  앞 판이 막힌 자격으로 또 돌리지 않는다. 정기 작업은 멈추지 않는다 — 다음 차례가 종전 규칙으로 다시 본다.
      const reason = "줄에 있는 사이 이어서 쓸 AI 계정이 없어졌다(한도 · 로그인 · 할당이나 승격이 풀림)", said = movesOf(t.result).at(-1)?.said;
      if (!(await markFinished(t.id, false, { reason: "account_lost", ...movedNote(t), last_assign: { code: "no_credential", reason } }, [reason, said].filter(Boolean).join(" — "), "queued"))) return NOT_QUEUED;
      logger.warn({ task: t.id, node: pick.id }, "이어 갈 AI 계정이 없어짐 — 위탁을 실패로 닫는다");
      await tellHalted(t, movesOf(t.result).at(-1)!);
      return { assigned: false, code: "no_credential", reason };
    }
    //  #6830 — 에이전트의 실행으로 도는 위탁이면 여기까지(어느 컴퓨터에서 어느 계정으로)만 정한다. 띄우고 끝맺는 것은 그쪽이 한다.
    if (t.agent_run) {
      const r = sandboxJob ? await (await import("../agent-runtime/delegated-sandbox.js")).startSandboxed(t, pick, own) : await (await import("../agent-runtime/delegated-live.js")).startDelegated(t, pick, next, own);
      if (r.assigned) extra.set(pick.id, (extra.get(pick.id) ?? 0) + 1);
      return r;
    }
    const login = sandboxJob ? await sandboxLogin(t, own) : null;
    if (login && "assigned" in login) return login;
    const env = next ? next.env : login ? login.env : own;
    const { prompt, as } = await promptOf(t,pick.id);
    const runArgs: Record<string, unknown> = {
      user: { userId: t.requester }, taskId: t.id, rootKey: "shared", subpath: t.subpath,
      prompt, harness: t.harness, repo: t.repo, gitRef: t.git_ref, flags: t.flags ?? {}, env,
      //  #4012 T5 — 판이 붙을 곳을 **보내는 쪽이** 정한다. 이 호출은 withTenant 안이라 둘 다 이 워크스페이스 값이다.
      //   실패해도 배정을 막지 않는다 — 없으면 안 싣고(노드는 자기 게이트웨이로 폴백) 종전대로 간다.
      gatewayUrl: await gatewayUrl().catch(() => null),
      tenantSlug: tenantSlug(),
      ...(await effectiveStoragePolicy(loadStoragePolicy).then((sp) => ({ maxFileGb: sp.session_max_file_gb, freezableScope: sp.session_disk_freeze_enabled }))),
    };
    //  #6114 — 위탁에 실행 인자가 적혀 있으면 붙인다. 증류 배치는 하네스 기본 도구 중 증류와 무관한 것을 이것으로 닫는다(claude `--disallowedTools` · 그 밖의 하네스는 같은 축이 없어 빈 배열).
    //   판정을 못 하면(조회 실패) 붙이지 않는다 — 종전 그대로 돈다. 라이블리 도구는 게이트웨이가 판의 머리글(x-lively-task)로 좁힌다.
    const toolArgs = await taskHarnessArgs(t);
    if (toolArgs.length) runArgs.extraFlags = toolArgs;
    let r: RunTaskResult;
    //  #4422 — 판·노드가 돌려준 오류 문장은 last_assign·위탁 응답·크론 요약·게이트웨이 로그로 나간다. 이번 위탁이 실은 값(리스·레포 자격)을
    //   **리터럴로** 가린 뒤 던진다. 새 번들은 스폰 쪽에서 이미 가리지만, 구 번들 노드는 "Command failed: <argv 전체>" 원문을 그대로
    //   돌려준다(2026-09-22 윈도우 노드 — 토큰 평문이 delegate_status 로 읽혔다). 값을 아는 곳은 여기뿐이다.
    try {
      if (t.exec_profile === ACTION_PROFILE) {
        //  #6097 노드 작업 — 노드에 runAction(caps 선언 노드만). 접수 거절(kit_outdated · disk_full 등)은 백오프 재시도로 돌리지 않고
        //   **즉시 실패로 닫는다** — 기다려도 안 풀리고, 그 10분 동안 queued 행이 유니크 인덱스로 그 노드의 다른 노드 작업을 막는다.
        try {
          const params = JSON.parse(t.prompt || "{}") as Record<string, unknown>;
          r = await nodeRpc<RunTaskResult>(pick.id, "runAction", {
            user: { userId: t.requester }, taskId: t.id, action: String(t.flags?.action ?? ""), params,
            gatewayUrl: runArgs.gatewayUrl, tenantSlug: runArgs.tenantSlug, taskDirs: await openTaskDirsOn(pick.id),
          } as never);
        } catch (e) {
          const msg = String((e as Error)?.message ?? e).slice(0, 500);
          const code = /^kit_outdated:/.test(msg) ? "kit_outdated" : /^disk_full:/.test(msg) ? "disk_full" : "spawn_error";
          //  보냈지만 답을 못 받았다(sent) — 노드가 판을 띄웠을 수 있다. 재배정하지 않는다(재시도 없음 · max_attempts=1).
          //   떴다면 러너가 기계 잠금을 쥔 채 끝나고, 다음 회차가 그 잠금을 보고 «건너뜀» 이 된다(낡으면 탈취).
          await markFinished(t.id, false, { reason: code, node: pick.id }, msg);
          void notifyNodeActionOutcome({ task: t, nodeId: pick.id, ok: false, reason: code, message: msg });
          return { assigned: false, code: "spawn_error", reason: msg };
        }
      } else if (pick.id === CENTRAL_NODE_ID && sandboxJob) {
        const wait = login?.solo && (await soloBusy(t, login.solo));
        if (wait) return { assigned: false, code: "capacity", reason: wait };
        try {
          r = await spawnSandboxTask({ ...(runArgs as object), attempt: t.attempt + 1, timeoutSec: t.timeout_sec } as never);
        } catch (e) {
          if (e instanceof SandboxBusyError) return { assigned: false, code: "capacity", reason: e.message };
          throw e;
        }
      } else if (pick.id === CENTRAL_NODE_ID) {
        r = await spawnTaskSession(runArgs as never);   // 중앙 = 게이트웨이 프로세스 → DB 를 직접 읽는다(주입 불필요)
      } else {
        const n = await getNode(pick.id);
        if (!n || !n.enabled) return { assigned: false, code: "node_disabled", reason: `선정 노드 ${pick.id} 비활성` };
        // 🔴 원격 노드엔 **DB 가 없다**(#905 C4) — 레포 정보를 여기서 해소해 실어 보내지 않으면, 노드의
        //  ensureBaseClone 이 getRepo() 로 localhost:5432 에 붙으려다 실패하고 409 "레포의 git 주소가 레지스트리에
        //  없습니다" 라는 **오진**을 낸다(레포는 멀쩡한데 사용자를 헛다리 짚게 한다 — 오늘 라이브 버그).
        if (t.repo) runArgs.repoAuth = await resolveRepoInject(String(t.repo), t.requester, n.kind);
        r = await nodeRpc<RunTaskResult>(pick.id, "runTask", runArgs as never);
      }
    } catch (e) {
      const git = (runArgs.repoAuth as RepoProvisionAuth | undefined)?.secret;
      throw redactTaskError(e, taskSecretValues(env, { t: git?.https_token, k: git?.ssh_private_key }));
    }
    if (!(await markRunning(t.id, pick.id, r.sessionId, r.taskDir, next ? { account: next.account, from: next.from } : null))) {
      await discardRacedSpawn({ node_id: pick.id, session_id: r.sessionId, requester: t.requester, task_dir: r.taskDir });
      logger.warn({ task: t.id, node: pick.id, session: r.sessionId }, "위탁 배정 경합 — 행이 이미 queued 가 아니라 방금 띄운 판을 거둔다");
      return NOT_QUEUED;
    }
    if (as) await (await import("../v6/record/task-agent.js")).attachTaskAgent(r.sessionId, t.requester, as);
    //  #6097 노드 작업은 하네스 위탁 슬롯을 쓰지 않는다(runningCountByNode 와 같은 규칙) — 같은 tick 의 위탁 배정을 막지 않게.
    if (t.exec_profile !== ACTION_PROFILE) extra.set(pick.id, (extra.get(pick.id) ?? 0) + 1);
    logger.info({ task: t.id, node: pick.id, session: r.sessionId }, "위탁 태스크 배정");
    return { assigned: true, nodeId: pick.id };
  });
  return r ?? IN_FLIGHT;
}

// delegate_run 이 생성 직후 즉시 호출 — 배치 판정+실행을 그 자리에서(스케줄러 tick 을 안 기다림).
//  이게 "요청→즉답" 계약의 핵심: 배치되면 running, 안 되면 reason 을 하네스에게 바로 준다(무한 큐 방지).
export async function tryAssignNow(t: DelegateTask): Promise<AssignResult> {
  const counts = await runningCountByNode();
  try { return await assignOne(t, counts, new Map()); }
  //  이 reason 이 곧 위탁 응답(delegate_run)과 크론 요약(_headless)이다 — 모양 가림을 한 겹 더(#4422, 리터럴은 assignOne 이 했다).
  catch (err) { return { assigned: false, code: "spawn_error", reason: `배치 오류: ${redactTaskText((err as Error)?.message ?? err)}` }; }
}

/**
 * 배정이 **예외로** 실패한 태스크의 다음 시도까지 기다릴 시간(순수, 지수 백오프).
 *
 * ⚠ 용량 부족(`assigned:false`)에는 안 건다 — 그건 값싼 판정이고 자리가 나면 즉시 가야 한다.
 *  거는 것은 **던져서** 실패한 경우뿐이다: 그 경로는 세션 생성까지 갔다가 중간에 깨진 것이라
 *  재시도마다 대가가 있다.
 *
 * 실측 2026-09-07(매니지드): tick 5초 × 큐 상한 10분 = 태스크당 **약 120회** 재시도가 그대로 돌았다.
 *  게이트웨이 로그에 «위탁 배정 실패» 693건(6분에 200건), 그 사이 태스크 하나가 시도마다 새 세션 id 를
 *  만들어 대장에 유령 행을 쌓았고, 2 vCPU 박스의 load average 가 6 을 넘었다.
 *  백오프를 걸면 같은 10분에 5~6회로 준다(15·30·60·120·120초).
 */
export function assignBackoffDelayMs(attempt: number): number {
  const base = 15_000, max = 120_000;
  return Math.min(max, base * 2 ** Math.max(0, attempt - 1));
}

/** 태스크 id → {연속 실패 수, 다음 시도 시각}. 오래 안 건드린 항목은 **시간으로** 잊는다(무한 증식 방지). */
const assignBackoff = new Map<number, { n: number; nextAt: number }>();

/** 백오프 표에서 잊을 때까지의 여유 — 큐 상한을 넘겨 살아 있는 태스크는 없으므로 그 두 배면 확실히 죽은 것이다. */
const ASSIGN_BACKOFF_FORGET_MS = Math.max(QUEUE_MAX_MS, 60_000) * 2;

/**
 * 백오프 표에서 **오래 안 건드린 항목**을 잊는다(순수).
 *
 * ⚠ «이번 큐에 없으면 지운다» 로 짜면 안 된다 — 이 배정 함수는 **워크스페이스마다** 불리고(#2418)
 *  그 큐엔 남의 워크스페이스 태스크가 없다. 그렇게 지우면 매 호출이 남의 카운터를 지워
 *  백오프가 사실상 사라진다(그리고 큐가 빈 워크스페이스 하나가 표 전체를 비운다).
 *  태스크는 큐 상한(QUEUE_MAX_MS)을 넘겨 큐에 살아 있을 수 없으므로 **시간**이 안전한 기준이다.
 */
export function pruneAssignBackoff(
  m: Map<number, { n: number; nextAt: number }>, now: number, horizonMs: number,
): void {
  for (const [k, v] of m) if (now - v.nextAt > horizonMs) m.delete(k);
}

/**
 * 큐 배정. `counts`(노드별 실행 중 수)·`extra`(이번 tick 배정 가산)를 **밖에서 받는다** — 워크스페이스를
 *  순회할 때 이 둘은 **전역**이어야 하기 때문이다(#2418). 테넌트마다 새로 세면 각 워크스페이스가
 *  "노드가 비어 있다"고 판단해 같은 노드에 몰아넣는다.
 */
async function assignQueuedWith(counts: Map<string, number>, extra: Map<string, number>): Promise<void> {
  const queued = await queuedTasks();
  const now = Date.now();
  pruneAssignBackoff(assignBackoff, now, ASSIGN_BACKOFF_FORGET_MS);
  if (!queued.length) return;
  for (const t of queued) {
    try {
      // 큐 대기 상한(⑤) — 적합 노드를 QUEUE_MAX 안에 못 얻으면 무한 대기 대신 no_capacity 실패.
      //  ★ 백오프보다 **먼저** 본다 — 백오프 중인 태스크도 제 시각에 끝나야 한다(상한이 미뤄지면 안 된다).
      if (QUEUE_MAX_MS > 0 && now - queuedAt(t) > QUEUE_MAX_MS) {
        // 마지막으로 **왜** 못 갔는지를 실패 문장에 싣는다(#3994 T5 · #968) — 종전 문구는 늘 «적합 노드 없음»
        //  이라, 그 10분 동안 하네스를 보고한 노드가 없었는지·스폰이 죽었는지가 어디에도 안 남았다.
        //  기록은 noteAssignFailure 가 매 시도마다 해 둔다(없으면 종전 문구 그대로).
        const last = (t.result as { last_assign?: { code?: string; reason?: string } } | null)?.last_assign ?? null;
        //  줄에 있을 때만 닫는다 — 이 목록을 읽은 뒤 다른 게이트웨이가 띄웠으면 그 판의 것이다.
        const closed = await markFinished(t.id, false, { reason: "no_capacity_timeout", ...movedNote(t), ...(last ? { last_assign: last } : {}) },
          `대기 시간 초과(${Math.round(QUEUE_MAX_MS / 60000)}분) — ${last?.reason || "적합 노드 없음"}`, "queued");
        if (closed) logger.info({ task: t.id }, "큐 대기 초과 — no_capacity 실패");
        assignBackoff.delete(t.id);
        continue;
      }
      const bo = assignBackoff.get(t.id);
      if ((bo && now < bo.nextAt) || now < Date.parse(relaunchOf(t.result)?.next ?? "")) continue;   // 아직 백오프 중 — 이 tick 은 건너뛴다
      const r = await assignOne(t, counts, extra); // 실패해도 큐 유지(다음 tick 재시도, 상한까지)
      //  못 간 이유를 그 태스크에 적어 둔다(#3994 T5) — 상한으로 죽을 때 이 값이 곧 실패 문장이 된다.
      if (!r.assigned) await noteAssignFailure(t.id, r.code ?? null, r.reason ?? null);
      assignBackoff.delete(t.id);        // 던지지 않았으면 연속이 끊긴다(용량 부족 포함 — 백오프 대상 아님)
    } catch (err) {
      const n = (assignBackoff.get(t.id)?.n ?? 0) + 1;
      const wait = assignBackoffDelayMs(n);
      assignBackoff.set(t.id, { n, nextAt: now + wait });
      await noteAssignFailure(t.id, "spawn_error", (err as Error)?.message ?? String(err));
      logger.warn({ err: redactTaskText((err as Error)?.message ?? err), task: t.id, attempt: n, retryInMs: wait },   // #4422 — 게이트웨이 로그
        "위탁 배정 실패 — 백오프 뒤 재시도");
    }
  }
}

/** 단일 테넌트 경로(종전) — 용량 맵을 스스로 만든다. */
async function assignQueued(): Promise<void> {
  await assignQueuedWith(await runningCountByNode(), new Map());
}

// 워크스페이스 순회 (#2418) — org_task 도 테넌트별로 갈리는 표라, 컨텍스트 밖에서 읽으면 primary 것만 보인다.
//  ⚠ 용량(counts)만은 **전 워크스페이스 합**이어야 한다 → 먼저 한 바퀴 돌아 합산하고, 그 맵을 순회 전체가 공유한다.
/** 한 번의 배차 tick — 대상 테넌트를 스스로 열거해 각각을 `withTenant` 로 감싼다.
 *  ⚠ **테넌트 단위로 쪼갤 수 없다**: 노드 용량을 테넌트 가로질러 집계한 뒤 배차하므로,
 *   한 테넌트만 보고 배정하면 남의 부하를 못 봐 노드를 초과 배정한다.
 *  ⓘ 밖으로 연 이유(#2246): 매니지드에서는 `startTaskScheduler` 가 `gate:"scheduler"` 에 막혀 안 돈다.
 *   요청에 얹은 정비가 이 tick 을 **전역 스코프**로 부른다 — 대상 열거는 여기가 하므로 안전하다. */
export async function tickTasksAllTenants(): Promise<void> {
  const targets = await schedulerTargets();
  if (targets === null) {   // 단일 테넌트 배포 — 종전 경로
    await watchRunning(); await followRuns(); await assignQueued(); await reapFailedSessions();
    return;
  }
  const counts = new Map<string, number>();
  for (const t of targets) {
    try {
      for (const [node, n] of await withTenant(t, () => runningCountByNode())) {
        counts.set(node, (counts.get(node) ?? 0) + n);
      }
    } catch (err) { logger.warn({ err, workspace: t.slug }, "위탁 용량 집계 실패(그 워크스페이스만 건너뜀)"); }
  }
  const extra = new Map<string, number>();
  for (const t of targets) {
    try {
      await withTenant(t, async () => {
        await watchRunning();
        await followRuns();
        await assignQueuedWith(counts, extra);
        await reapFailedSessions();
      });
    } catch (err) { logger.warn({ err, workspace: t.slug }, "위탁 스케줄러 tick 오류(워크스페이스)"); }
  }
}

/** 무출력으로 끊은 판의 사유 — **그 하네스** 기준으로(#1884). 리스 시크릿이 있는 하네스만 그 등록을 말한다(codex 잡에 셋업토큰 안내는 헛다리다). */
export function stallError(t: Pick<DelegateTask, "harness" | "ai_account" | "requester" | "node_id" | "task_dir">, stallMs: number): string {
  const lease = LEASE_SECRET[t.harness];
  return `무출력 stall(${Math.round(stallMs / 1000)}s) — 워커(${t.harness})가 한 바이트도 내지 않았습니다. `
    + (t.ai_account ? `고른 AI 계정의 로그인이나 ${isSandboxTaskDir(t.task_dir) ? "중앙 샌드박스" : "그 컴퓨터"}의 네트워크를 확인하세요.` : lease
      ? `의뢰자(${t.requester})의 ${lease.kind} 미등록/만료로 인증이 안 됐을 수 있습니다(격리 박스엔 공유 로그인 폴백이 없습니다).`
      : `의뢰자(${t.requester})가 그 박스(${t.node_id ?? "?"})에서 ${t.harness} 에 로그인돼 있지 않을 수 있습니다(이 하네스는 env 리스가 없어 워커 로컬 로그인에만 의존합니다).`);
}

/** #6830 에이전트의 실행으로 도는 위탁을 틱마다 맞춘다 — 뜨지 않은 판, 접수 기록만 닫힌 실행. */
const followRuns = async (): Promise<void> => (await import("../agent-runtime/delegated-live.js")).sweepDelegated();

async function watchRunning(): Promise<void> {
  const running = await runningTasks();
  const now = Date.now();
  // tick 당 1회만 읽는다(30s 캐시 + DB 실패 시 마지막 값 폴백 — stall 판정이 정책 조회로 막히지 않게).
  const STALL_MS = (await effectiveDelegatePolicy(loadDelegatePolicy)).stall_ms;
  for (const t of running) {
    try {
      // 타임아웃(모든 노드 공통) — 세션 kill 후 실패 확정.
      if (t.started_at && now - new Date(t.started_at).getTime() > t.timeout_sec * 1000) {
        await killTaskAnywhere(t);
        await finish(t, false, null, undefined, `timeout(${t.timeout_sec}s)`);
        continue;
      }
      // liveness 가드(#1101) — 무출력으로 매달린 작업을 timeout_sec 까지 기다리지 않고 조기 종결한다.
      //  진행이 한 번이라도 확인되면 이후 tick 에선 재지 않는다(liveSeen).
      if (STALL_MS > 0 && liveSeen.get(t.id) !== t.attempt && t.started_at && now - new Date(t.started_at).getTime() > STALL_MS) {
        const bytes = await progressBytes(t).catch(() => 1);   // 조회 실패 = 진행 있음으로 간주(오탐 방지)
        if (isStalled({ startedAt: t.started_at, now, bytes, stallMs: STALL_MS })) {
          await killTaskAnywhere(t);
          // 재큐하지 않는다 — 자격 부재·init 실패는 재시도해도 같은 결과다(타임아웃 경로와 같은 판단).
          await finish(t, false, null, undefined, `${stallError(t, STALL_MS)} 레포 준비가 오래 걸리는 박스면 LIVELY_TASK_STALL_MS 를 늘리세요.`);
          logger.warn({ task: t.id, node: t.node_id, requester: t.requester, stallMs: STALL_MS }, "위탁 태스크 무출력 stall — 조기 종결");
          continue;
        }
        liveSeen.set(t.id, t.attempt);
      }
      if (t.node_id === CENTRAL_NODE_ID) {
        // 중앙(내장 노드)은 스케줄러가 직접 감시 — 원격은 에이전트가 taskdone 을 push.
        //  샌드박스 판(#4012)은 종료 줄(nonce)·op 상태로 판정하고, 폴더는 게이트웨이가 직접 읽는다.
        const out = isSandboxTaskDir(t.task_dir)
          ? await checkSandboxTask({ taskId: t.id, taskDir: t.task_dir ?? "", harness: t.harness ?? null })
          : await checkTask({ taskId: t.id, sessionId: t.session_id ?? "", taskDir: t.task_dir ?? "", harness: t.harness ?? undefined, osUser: await requesterOsUser(t.requester) });   // #1710 — 하네스별 결과 스키마
        if (out) await finish(t, out.ok, out.exit, out.summary, out.error, out.metrics, out.failure);
        continue;
      }
      // 원격 노드 생존 처리(③) — 오프라인이면 grace, 복귀면 감시 재장전.
      const online = t.node_id ? nodeOnline(t.node_id) : false;
      if (!online) {
        if (!t.node_lost_at) { await setNodeLost(t.id, true); logger.info({ task: t.id, node: t.node_id }, "노드 연결 끊김 — 복귀 대기"); continue; }
        if (now - new Date(t.node_lost_at).getTime() > OFFLINE_GRACE_MS) {
          if (t.attempt < t.max_attempts) {
            // ⚠ 여기서 kill 을 시도해도 소용없다 — 이 분기는 `!online` 이라 원격 kill 이 구조적으로 닿지 않는다.
            //  (최초 구현이 그 자리에 kill 을 넣었다가 리뷰에서 no-op 임이 드러났다.)
            //  재큐하면 session_id 가 NULL 이 되어 **그 세션을 다시는 못 찾는다** — 노드가 돌아왔을 때 남아 있으면
            //  영구 고아다. 그래서 좌표를 결과에 남겨 노드 복귀 후 추적할 수 있게 한다(회수는 노드 자체의
            //  부팅 스윕/사람 정리 몫 — 중앙이 닿지 못하는 남의 머신을 장부만으로 지웠다고 할 수는 없다).
            await requeue(t.id, { node: t.node_id, session: t.session_id }, { dropAccount: !!t.ai_account });   // #6830 — 구성원의 컴퓨터에서 계정이 적힌 판은 넘어간 것이다. 첫 자격부터 다시다
            logger.warn({ task: t.id, node: t.node_id, attempt: t.attempt }, "노드 유실 — 재큐");
          } else {
            await finish(t, false, null, undefined, `node-lost(${t.node_id})`);
          }
        }
        continue;
      }
      if (t.node_lost_at) {
        // 복귀 — 에이전트 재시작으로 감시 목록이 비었을 수 있어 재장전(멱등).
        await nodeRpc(t.node_id!, "watchTask", { taskId: t.id, sessionId: t.session_id, taskDir: t.task_dir, harness: t.harness }).catch(() => { /* 다음 tick */ });
        await setNodeLost(t.id, false);
        logger.info({ task: t.id, node: t.node_id }, "노드 복귀 — 작업 계속");
      }
    } catch (err) {
      logger.warn({ err: (err as Error)?.message, task: t.id }, "위탁 감시 오류(비치명)");
    }
  }
}

export function startTaskScheduler(): void {
  armTaskDoneHook();
  keepCodexRunsSwept();   // 셀프호스팅의 중앙에서 돈 위탁의 폴더는 게이트웨이의 홈에 있다
  setInterval(() => {
    if (ticking) return;
    ticking = true;
    void (async () => {
      // 회수는 tick 에도 둔다(#1675 ①) — finish 훅만으로는 **TTL 이 영원히 안 걸린다**: 실패가 멎으면
      //  훅이 안 불리고, 마지막 남은 세션들이 TTL 을 한참 넘겨도 아무도 안 걷는다.
      try { await tickTasksAllTenants(); }
      catch (err) { logger.warn({ err }, "위탁 스케줄러 tick 오류"); }
      finally { ticking = false; }
    })();
  }, TICK_MS).unref();
  logger.info({ capCentral: capCentral(), capMember: defaultTaskSlots("member"), capWorker: defaultTaskSlots("worker") }, "위탁 태스크 스케줄러 시작(P2)");
}
