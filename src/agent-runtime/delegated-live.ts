// 위탁을 에이전트의 실행으로 돌린다(#6830) — delegated.ts 의 규칙을 저장소 · 컴퓨터 · 계정에 잇는다. 정리 업무(증류 · 카테고리 · 관리기)도 같은 길이다.
//  접수    createTask 가 접수 기록과 실행을 한 거래로 만든다(acceptDelegated). 앞 버전에서 접수해 아직 줄에 있는 것은 배정할 때 실행을 만들어 잇는다(takeSeat).
//  띄우기  스케줄러가 컴퓨터와 계정을 고르면 자리를 잡고 그 컴퓨터에 판을 부탁한다(startDelegated). 그 뒤로는 판이 스스로 말한다(agent-jobs/service 의 seat) —
//          첫 말에 지시와 자격을 받아 가고(bootDelegated), 박동으로 토큰을 갈고(renewDelegated), 끝을 알린다. 중앙 샌드박스의 판은 말하지 못해 게이트웨이가 지켜본다(delegated-sandbox.ts).
//  끝      작업이 끝나면 접수 기록 · 실행 · 구간을 한 거래로 맞춘다(delegatedEnded). 접수 기록만 닫힌 것(취소 · 대기 상한 · 이을 계정이 없어짐)은 틱이 뒤따라 닫는다(followClosed).
//  ⚠ 거래 안에서는 그 연결만 쓴다. 풀을 쓰는 함수를 부르면 연결을 둘 쥐어, 위탁이 몰릴 때 서로를 기다린다.
import { dataStores } from "../db/data-stores.js";
import { readFile } from "node:fs/promises";
import crypto from "node:crypto";
import { liveAgentJobDeps } from "../agent-jobs/live.js";
import { TICK_MS, isEnded, isWatched, type WorkMark } from "../agent-jobs/plan.js";
import { reapJob, stopAgentJob, stoppedReason } from "../agent-jobs/service.js";
import { bootAgentJob, finishAgentJob, getAgentJob, insertWorkJob, newJobSecret, type AgentJobAuthRow, type AgentJobRow } from "../agent-jobs/store.js";
import type { WorkJob, WorkReport } from "../agent-jobs/work-runner.js";
import { parseAccount, type Why } from "../ai-accounts/choose.js";
import { leaseChosen, type NextAccount } from "../ai-accounts/delegate-live.js";
import { BOOT_WAIT_MS, TICK_WAIT_MS } from "../ai-accounts/logins.js";
import { itemsPool, one, q, withTx, type Db } from "../db/client.js";
import { execTopology } from "../exec-topology.js";
import { gatewayUrl, loopbackUrl } from "../gateway-url.js";
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import type { AssignFailCode } from "../node/assign-outcome.js";
import { codexRunHome } from "../node/codex-run-home.js";
import { HEADLESS } from "../node/headless.js";
import { remoteDelegateAllowed } from "../node/node-access.js";
import { nodeOnline, nodeRpc } from "../node/registry.js";
import { sandboxCoordsOfDir } from "../node/sandbox-task.js";
import { getNode } from "../node/store.js";
import { cronJobIdFromMarker } from "../node/task-failure.js";
import { taskHarnessArgs } from "../node/task-rules.js";
import {
  accountPlace, assignBackoffDelayMs, CENTRAL_NODE_ID, finish, leaseEnvFor, loadDelegatePolicy, promptOf, queueCentralWorktreeReclaim, stallError, type AssignResult, type TaskHands,
} from "../node/task-scheduler.js";
import { redactTaskError, redactTaskText, taskSecretValues } from "../node/task-secrets.js";
import {
  afterClosed, closeTask, getTask, markCanceled, movedNote, assignmentFailure, queuedAt, requeue, requeueOnAccount, runningCountByNode, type ClosedTask, type DelegateTask, type SchedulableNode,
} from "../node/task-store.js";
import { harnessFlagArgs } from "../node/tasks.js";
import type { WorkPaneInput } from "../node/work-pane.js";
import { effectiveDelegatePolicy } from "../org/policies/delegate-policy.js";
import { loadStoragePolicy } from "../org/policies/runtime-loaders.js";
import { effectiveStoragePolicy } from "../org/policies/storage-policy.js";
import { getMember } from "../org/store/members.js";
import { currentTenant } from "../org/tenant-context.js";
import { PRIMARY_TENANT_ID, setSessionWorkspace } from "../org/tenancy/registry.js";
import { resolveRepoInject } from "../project/project-provision.js";
import { tenantSlug } from "../terminal/catalog.js";
import { CODEX_APPS_OFF_ARGV } from "../terminal/claude-ai-connectors-off.js";
import { sessionPrefix } from "../terminal/session-id.js";
import { attachTaskAgent } from "../v6/record/task-agent.js";
import { endOf, endedAs, nextRelaunch, relaunchOf, WORK_EXECUTOR, type WorkEnd } from "./delegated.js";
import type { SegmentOutcome } from "./executor.js";
import * as store from "./store.js";
import { personHere } from "./work.js";

/** 부탁한 컴퓨터가 이 안에 답하지 않으면 뜨지 못한 것으로 본다. 받았다고 하면 저장소를 받을 동안 PREPARE_MS 까지 기다린다. */
const START_LEASE_SEC = 90;
const PREPARE_MS = 10 * 60_000;

// ── 접수 ──────────────────────────────────────────────────────────────────────

let code: string | null = null;
/** 판에 보내는 본체의 글(scripts/build-work-runner.mjs 가 묶는다). 없으면 null. */
async function runnerCode(): Promise<string | null> {
  return (code ??= await readFile(new URL("../work-runner.js", import.meta.url), "utf8").catch(() => null));
}
let ready = false;
/** 이관이 끝났나 — 매니지드의 배포는 새 게이트웨이를 먼저 띄우고 이관을 맨 끝에 한다. */
async function migrated(): Promise<boolean> {
  if (!ready) {
    try { await itemsPool.query(`SELECT agent_run FROM org_task LIMIT 0`); ready = true; }
    catch (e) { if (!store.notMigrated(e)) throw e; }
  }
  return ready;
}
/** 이 서버가 위탁을 실행할 수 없으면 까닭을 던진다. */
export async function assertDelegateReady(harness?: string): Promise<void> {
  if (harness !== undefined && !Object.hasOwn(HEADLESS, harness)) throw new HttpError(400, `위탁을 지원하지 않는 하네스입니다: ${harness}(지원: ${Object.keys(HEADLESS).join(", ")})`);
  if (!(await runnerCode())) throw new HttpError(503, "이 서버에 위탁을 실행하는 파일(dist/work-runner.js)이 없습니다. 서버를 다시 빌드해야 합니다");
  if (!(await migrated())) throw new HttpError(503, "라이블리를 업데이트하는 중입니다. 잠시 뒤 다시 맡겨 주세요");
}
/** 접수 기록을 적으면서 그 일을 할 실행을 함께 만든다. 지시와 조건은 접수 기록에만 있다. 띄울 수 없는 것이면 적지 않고 까닭을 던진다 — 받아 두면 대기 상한까지 줄에 남는다. */
export async function acceptDelegated(harness: string, insert: (c: Db) => Promise<DelegateTask>): Promise<DelegateTask> {
  await assertDelegateReady(harness);
  return withTx(async (c) => attachRun(c, await insert(c)));
}

/** 새로 접수했거나, 앞 서버가 접수한 일을 이 거래에서 확보한 뒤에만 호출한다. */
async function attachRun(c: store.Tx, t: DelegateTask): Promise<DelegateTask> {
  const id = Number(t.id), audience = { scope: "person" as const, placeKey: `${store.DELEGATED_PLACE}${id}`, memberId: t.requester, hasExternal: false };
  const talk = await store.openConversation(c, { system: "lively", installationId: "lively-work", conversationKey: `task:${id}`, audience, kind: "work" });
  const run = await store.insertRun(c, {
    conversationId: talk.id, sourceEvent: null, mode: "personal", audience, askedAgent: t.agent_key ?? null, prompt: "", attachments: [], context: [],
    requester: { actor: personHere(t.requester), trigger: cronJobIdFromMarker(t.requester_session) ? "schedule" : "manual", createdBy: null, appId: null },
    work: { agentKey: "", routine: null, title: `위탁 #${id}`, text: "", timeoutMin: null, delegated: id },
  });
  //  시킨 사람의 권한으로 돌아 신원 모듈에 물은 것이 없다 — 끝나도 알릴 것이 없다.
  await dataStores.agents(c).query(`UPDATE org_agent_run SET policy_closed=true WHERE id=$1`, [run.id]);
  return (await one(dataStores.agents(c), `UPDATE org_task SET agent_run=$2, updated_at=now() WHERE id=$1 RETURNING *`, [id, run.id])) as DelegateTask;
}

/** 교대 전에 이미 뜬 격리 작업을 같은 세션과 시작 시각으로 이어 본다. 취소할 때도 행을 잠근 채 인계부터 한다.
 *  옛 서버의 배정이 먼저 끝났다면 그 판을 멈춰야 하고, 취소가 앞섰다면 배정 자체가 실패해야 한다. */
export async function claimRunningTask(id: number, cancel: boolean): Promise<DelegateTask | null> {
  return withTx(async (c) => {
    let t = await one(c, `SELECT * FROM org_task WHERE id=$1 AND status IN ('queued','running') FOR UPDATE`, [id]) as DelegateTask | undefined;
    if (!t) return null;
    const coords = !t.agent_run && t.status === "running" && t.node_id === CENTRAL_NODE_ID && sandboxCoordsOfDir(t.task_dir);
    if (coords) {
      if (coords.slug !== tenantSlug() || coords.taskId !== id || coords.attempt !== t.attempt || !t.session_id || !t.task_dir || !t.started_at) {
        throw new Error("기존 격리 작업의 세션이나 실행 위치를 확인할 수 없습니다");
      }
      const { session_id, task_dir, started_at } = t;
      t = await attachRun(c, t);
      const run = Number(t.agent_run), seg = await store.insertSegment(c, run, "start", WORK_EXECUTOR, START_LEASE_SEC);
      const boot = newJobSecret();
      const job = await insertWorkJob(c, { memberId: t.requester, harness: t.harness, label: `위탁 #${id}`, timeoutSec: t.timeout_sec,
        sessionId: session_id, segment: seg.id, node: CENTRAL_NODE_ID, bootHash: boot.hash, dir: task_dir });
      if (!(await bootAgentJob(job, boot.hash, newJobSecret().hash, c)) || !(await markUp(c, { job, segment: seg.id, run }))) {
        throw new Error("기존 격리 작업의 실행 기록을 잇지 못했습니다");
      }
      await dataStores.agents(c).query(`UPDATE org_agent_job SET started_at=$2 WHERE id=$1`, [job, started_at]);
    }
    if (cancel) await markCanceled(id, c);
    return t;
  });
}

// ── 띄우기 ─────────────────────────────────────────────────────────────────────

const BUSY = (why: string): AssignResult => ({ assigned: false, code: "capacity", reason: why });
const GONE: AssignResult = { assigned: false, code: "in_flight", reason: "이미 띄웠거나 그 사이 취소됐다" };
/** 판에 줄 세션 번호. 시킨 사람의 세션과 같은 꼴이다. */
export const workSessionId = (memberId: string): string => `${sessionPrefix({ userId: memberId } as never)}${crypto.randomBytes(4).toString("hex")}`;

type TaskOpening = Awaited<ReturnType<typeof promptOf>>["opening"];

// 실제로 전달한 판만 구간에 남긴다. 프롬프트와 인증 정보는 실행 표에 복제하지 않는다.
async function noteTaskOpening(c: Db, run: number, segment: number, opening: TaskOpening) {
  if (!opening) return;
  const principal = JSON.stringify(opening.principal);
  const row = await one(dataStores.agents(c),`UPDATE org_agent_run_segment s SET identity=$2::jsonb,policy_version=$3
    WHERE id=$1 AND run_id=$4 RETURNING to_jsonb(s) ? 'applied_settings' AS supports`,
    [segment,principal,opening.version,run]);
  // 새 열을 만들기 전의 실행도 중단하지 않는다. 첫 인증된 응답까지는 준비 기록이다.
  if (row?.supports) await dataStores.agents(c).query(`UPDATE org_agent_run_segment SET applied_settings=$2::jsonb
    WHERE id=$1 AND applied_settings IS NULL`,[segment,JSON.stringify(opening.settings)]);
  const meta = {source:opening.purpose, guide:opening.included, role:opening.actor};
  await dataStores.agents(c).query(`UPDATE org_agent_run SET identity=$2::jsonb,policy_version=$3,
    work=jsonb_set(work,'{opening}',$4::jsonb) WHERE id=$1 AND work ? 'delegated'`,
    [run,principal,opening.version,JSON.stringify(meta)]);
}

interface SeatAsk {
  sessionId: string; bootHash: string;
  opening?: TaskOpening;
  /** 다음 AI 계정으로 넘어간 판이면 그 계정. */
  next: { account: string; from: Why } | null;
  /** 게이트웨이가 지켜보는 판 — 뜨기 전부터 폴더를 안다. wait = 자리가 있어도 기다려야 하는 까닭(거래 안에서 다시 본다). */
  box?: { dir: string; leaseSec: number; wait(c: Db): Promise<string | null> };
}
/** 자리를 잡는다 — 접수 기록 · 구간 · 작업을 한 거래로 적는다. 띄워 달라는 부탁은 그다음이다. */
export async function takeSeat(t: DelegateTask, pick: SchedulableNode, o: SeatAsk): Promise<{ seg: number; job: number } | AssignResult> {
  const id = Number(t.id), { next, box } = o;
  //  고를 때 센 수에서 이 워크스페이스의 것을 뺀 나머지 — 다른 워크스페이스가 그 컴퓨터에서 돌리는 위탁이다. 거래 안에서는 이 워크스페이스의 행만 보인다.
  const others = Math.max(0, pick.running - ((await runningCountByNode()).get(pick.id) ?? 0));
  const seat = await withTx(async (c) => {
    let runId = Number(t.agent_run);
    if (runId) {
      const run = await store.getRun(c, runId);
      if (!run || !(await store.lockConversation(c, run.conversation_id))) return GONE;
    }
    //  마지막 한 자리를 두 위탁이 함께 가져가지 않게 컴퓨터마다 줄을 세우고 다시 센다. 물러나지 않고 기다린다 — 줄을 서지 않는 위탁(queue:false)은 물러나면 취소된다.
    await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('delegate-node:' || $1::text, 0))`, [pick.id]);
    const busy = others + Number((await one(c, `SELECT count(*)::int AS n FROM org_task WHERE status='running' AND node_id=$1 AND id<>$2 AND COALESCE(exec_profile,'') NOT IN ('action','app')`, [pick.id, id]))!.n);
    if (busy >= pick.capacity) return BUSY(`${pick.id}: 슬롯 만석(${busy}/${pick.capacity})`);
    const wait = box && (await box.wait(c));
    if (wait) return BUSY(wait);
    //  attempt 까지 같아야 한다 — 읽은 뒤 다른 게이트웨이가 띄웠다가 줄로 돌려놓은 위탁이면 계정과 폴더가 낡은 것이다.
    if (!(await one(dataStores.agents(c),
      `UPDATE org_task SET status='running', node_id=$2, session_id=$3, task_dir=$4, attempt=attempt+$5, node_lost_at=NULL, started_at=now(), updated_at=now()${next ? ", ai_account=$8, result=COALESCE(result,'{}'::jsonb) || $9::jsonb" : ""}
        WHERE id=$1 AND status='queued' AND attempt=$6 AND agent_run IS NOT DISTINCT FROM $7::bigint RETURNING id`,
      [id, pick.id, box ? o.sessionId : null, box?.dir ?? null, box ? 1 : 0, t.attempt, t.agent_run ?? null, ...(next ? [next.account, JSON.stringify({ account_from: next.from })] : [])]))) return GONE;
    //  앞 서버가 queued 상태에서 먼저 배정할 수 있다. 자리를 잡은 거래 안에서만 실행을 붙인다.
    if (!runId) runId = Number((await attachRun(c, t)).agent_run);
    const seg = await store.insertSegment(c, runId, next ? "continue" : "start", WORK_EXECUTOR, box?.leaseSec ?? START_LEASE_SEC);
    const job = await insertWorkJob(c, { memberId: t.requester, harness: t.harness, label: `위탁 #${id}`, timeoutSec: t.timeout_sec, sessionId: o.sessionId, segment: seg.id, node: pick.id, bootHash: o.bootHash, dir: box?.dir });
    if (o.opening) await noteTaskOpening(c,runId,seg.id,o.opening);
    await store.setRunState(c, runId, "starting");
    return { seg: seg.id, job };
  });
  const used = "seg" in seat && next && parseAccount(next.account);
  if (used) await store.noteAccount(seat.seg, { account: used, why: next.from, passed: [] });
  return seat;
}

/**
 * 고른 컴퓨터에 판을 부탁한다. next = 다음 AI 계정으로 넘어간 판이면 그 계정 · own = 시킨 사람이 등록해 둔 자격.
 *  접수 기록 · 구간 · 작업을 먼저 한 거래로 적고 그다음에 부탁한다 — 부탁한 뒤 게이트웨이가 내려가도 판이 첫 말을 할 곳이 있다.
 */
export async function startDelegated(t: DelegateTask, pick: SchedulableNode, next: Extract<NextAccount, { state: "ready" }> | null, own?: Record<string, string>): Promise<AssignResult> {
  const id = Number(t.id), here = pick.id === CENTRAL_NODE_ID, node = here ? null : await getNode(pick.id);
  if (!here && !node?.enabled) return { assigned: false, code: "node_disabled", reason: `선정 노드 ${pick.id} 비활성` };
  const sp = await effectiveStoragePolicy(loadStoragePolicy), url = await gatewayUrl().catch(() => null);
  if (!here && !url) return { assigned: false, code: "spawn_error", reason: "이 라이블리의 주소를 알 수 없어 다른 컴퓨터에서 실행할 수 없습니다. 조직 정보의 게이트웨이 주소나 서버의 PUBLIC_URL 로 정합니다" };
  const boot = newJobSecret(), sessionId = workSessionId(t.requester);
  //  연결한 컴퓨터에는 DB 가 없다 — 저장소의 주소와 자격을 실어 보낸다(#905).
  const repoAuth = node && t.repo ? await resolveRepoInject(t.repo, t.requester, node.kind) : undefined;
  const seat = await takeSeat(t, pick, { sessionId, bootHash: boot.hash, next });
  if ("assigned" in seat) return seat;

  const ask: WorkPaneInput = {
    user: { userId: t.requester } as WorkPaneInput["user"], taskId: id, jobId: seat.job, sessionId, boot: boot.secret, subpath: t.subpath, harness: t.harness, repo: t.repo, gitRef: t.git_ref, repoAuth,
    report: here ? await loopbackUrl(execTopology().agentJobsPort) : url!, gatewayUrl: url, tenantSlug: tenantSlug(), maxFileGb: sp.session_max_file_gb, freezableScope: sp.session_disk_freeze_enabled,
    borrowed: !!(next?.env ?? own)?.CLAUDE_CODE_OAUTH_TOKEN,
  };
  try {
    if (here) (await import("../node/work-pane.js")).startWork(ask);
    else await nodeRpc(pick.id, "runWork", ask as never);
    await store.postponeSegment(seat.seg, PREPARE_MS);
  } catch (e) {
    const git = repoAuth?.secret, err = redactTaskError(e, taskSecretValues({ b: boot.secret, t: git?.https_token, k: git?.ssh_private_key }));
    //  보냈는데 답을 못 들었으면 띄우고 있을 수 있다 — 판의 첫 말을 기다린다. 오지 않으면 임대가 끝낸다(sweepDelegated).
    if ((e as { sent?: boolean }).sent && /^node-(rpc-timeout|offline)$/.test(err.message)) logger.info({ task: id, node: pick.id, job: seat.job, err: err.message }, "위탁의 판을 부탁했지만 답을 듣지 못했다 — 첫 말을 기다린다");
    else { await notUp(seat.job, "spawn_error", `배치 오류: ${err.message}`); return { assigned: false, code: "spawn_error", reason: `배치 오류: ${err.message}` }; }
  }
  logger.info({ task: id, node: pick.id, session: sessionId, job: seat.job }, "위탁 태스크 배정");
  return { assigned: true, nodeId: pick.id };
}

/** 뜨지 못한 작업을 닫는다 — 접수 기록은 줄로 돌아가 잠시 뒤 다시 뜬다. */
export async function notUp(jobId: number, why: AssignFailCode, error: string): Promise<void> {
  const row = await finishAgentJob(jobId, { status: "failed", error: redactTaskText(error).slice(0, 600), result: { unlaunched: { code: why } } satisfies WorkMark, from: ["starting"] });
  if (row) await reapJob(row, await liveAgentJobDeps());
}

// ── 판의 말(agent-jobs/service 의 seat) ─────────────────────────────────────────────

export interface Link { job: number; segment: number; /** 아직 닫지 않은 구간인가. */ open: boolean; run: number; conversation: number; task: number }
const LINK = `SELECT j.id AS job, s.id AS segment, s.state<>'ended' AS open, r.id AS run, r.conversation_id AS conversation, (r.work->>'delegated')::bigint AS task
  FROM org_agent_job j JOIN org_agent_run_segment s ON s.id=j.run_segment JOIN org_agent_run r ON r.id=s.run_id`;
export async function linkOf(jobId: number): Promise<Link | null> {
  const r = await one(itemsPool, `${LINK} WHERE j.id=$1 AND r.work ? 'delegated'`, [jobId]);
  return r ? { job: Number(r.job), segment: Number(r.segment), open: r.open === true, run: Number(r.run), conversation: Number(r.conversation), task: Number(r.task) } : null;
}
const ended410 = (): HttpError => new HttpError(410, "끝난 위탁입니다");

/** 시킨 사람이 더는 구성원이 아니면 그 까닭. 명단에 없는 이름은 가리지 않는다(셀프호스트의 로컬 관리자). */
export async function refusal(job: Pick<AgentJobRow, "requester">): Promise<string | null> {
  const m = await getMember(job.requester.replace(/^lively:/, ""));
  return m && m.state !== "active" ? "시킨 사람이 활성 구성원이 아닙니다" : null;
}

type Login = { env: Record<string, string>; until: number | null };
/** 이 판에 줄 자격 — 넘어간 판은 고른 계정의 것, 첫 판은 시킨 사람이 등록해 둔 것이다. null = 그 컴퓨터의 로그인으로 돈다. */
async function loginOf(t: DelegateTask, waitMs: number): Promise<Login | "later" | "login" | null> {
  if (t.ai_account) {
    const l = await leaseChosen(t, accountPlace(t.node_id!), waitMs);
    return l.state === "ready" ? { env: l.env, until: l.until ?? null } : l.state;
  }
  const env = await leaseEnvFor(t);
  //  자리를 준비하는 사이 공유나 자격이 거둬졌으면 그 컴퓨터 주인의 로그인으로 돌게 된다 — 고를 때와 같은 판정을 다시 지난다.
  const node = t.node_id === CENTRAL_NODE_ID ? null : await getNode(t.node_id!);
  if (t.node_id !== CENTRAL_NODE_ID && !(node?.enabled && remoteDelegateAllowed(node, t.requester, !!env))) return "login";
  return env ? { env, until: null } : null;
}

/** 판이 떴다 — 구간과 실행을 도는 것으로 적는다. false = 구간이 이미 닫혔다. */
export async function markUp(c: store.Tx, l: Pick<Link, "job" | "segment" | "run">): Promise<boolean> {
  if (!(await one(dataStores.agents(c), `UPDATE org_agent_run_segment SET state='running', exec_ref=$2, lease_until=NULL, updated_at=now() WHERE id=$1 AND state='starting' RETURNING id`, [l.segment, String(l.job)]))) return false;
  await store.setRunState(c, l.run, "running");
  return true;
}

async function checkDelegatedAccess(jobId: number, t: DelegateTask): Promise<void> {
  const changed = t.agent_binding ? await (await import("../v6/record/task-agent.js")).taskAgentBlock(t) : null;
  const reason = changed ?? await refusal({ requester: t.requester });
  if (!reason) return;
  await stopAgentJob(jobId, stoppedReason(reason), await liveAgentJobDeps());
  throw ended410();
}

/** 판의 첫 말 — 제 자리(작업 폴더)를 알리고 할 일을 받아 간다. 503 이면 판이 조금 뒤 다시 묻는다(부트 비밀을 아직 쓰지 않았다). */
export async function bootDelegated(auth: AgentJobAuthRow, said: unknown): Promise<WorkJob> {
  const l = await linkOf(auth.id), t = l?.open ? await getTask(l.task) : undefined, runner = await runnerCode();
  if (!l || t?.status !== "running" || !t.node_id) throw ended410();
  if (!runner) throw new HttpError(503, "판의 본체가 아직 없습니다");
  const at = said as { task_dir?: unknown; workspace?: unknown } | null, dir = String(at?.task_dir ?? "").slice(0, 2000);
  if (!/^([A-Za-z]:[\\/]|\/)[^\u0000-\u001f]+$/.test(dir)) throw new HttpError(400, "작업 폴더의 꼴이 아닙니다");
  await checkDelegatedAccess(auth.id, t);
  const login = await loginOf(t, BOOT_WAIT_MS);
  if (login === "later") throw new HttpError(503, "AI 계정의 토큰을 새로 받는 중입니다");
  if (login === "login") { await notUp(auth.id, "no_credential", "자리를 준비하는 사이 이 위탁에 쓸 AI 계정이 없어졌습니다"); throw ended410(); }
  const { CLAUDE_CODE_OAUTH_TOKEN: claude, CODEX_AUTH_JSON: codex, ...env } = login?.env ?? {};
  const [{ prompt, as, opening }, extra, policy] = await Promise.all([promptOf(t), taskHarnessArgs(t), effectiveDelegatePolicy(loadDelegatePolicy)]);
  // 로그인 갱신과 지시 준비 중 담당이나 요청자의 권한이 바뀌면 지시도 자격도 전달하지 않는다.
  await checkDelegatedAccess(auth.id, t);
  const flags = [...harnessFlagArgs(t.harness, t.flags ?? {}), ...extra, ...(codex ? ["-c", 'cli_auth_credentials_store="file"', ...CODEX_APPS_OFF_ARGV] : [])];
  const callback = newJobSecret(), sessionId = auth.session_id!;
  await withTx(async (c) => {
    await store.lockConversation(c, l.conversation);
    if (!(await bootAgentJob(auth.id, auth.boot_hash!, callback.hash, c))) throw new HttpError(409, "이미 시작한 작업입니다");
    //  시간 상한은 하네스가 뜬 때부터 잰다 — 저장소를 받는 데 걸린 시간은 세지 않는다.
    const row = await one(dataStores.agents(c), `UPDATE org_task SET session_id=$2, task_dir=$3, attempt=attempt+1, started_at=now(), result=COALESCE(result,'{}'::jsonb) - 'relaunch', updated_at=now() WHERE id=$1 AND status='running' RETURNING id`, [l.task, sessionId, dir]);
    if (!row || !(await markUp(c, l))) throw ended410();
    await noteTaskOpening(c,l.run,l.segment,opening);
  });
  //  판의 라이블리 호출이 이 워크스페이스로 오게 묶는다(task-store.markRunning 과 같다). 하네스는 아직 뜨지 않았다.
  const ws = currentTenant()?.id;
  if (ws && ws !== PRIMARY_TENANT_ID) await setSessionWorkspace(sessionId, ws).catch((e) => logger.warn({ task: l.task, session: sessionId, err: (e as Error)?.message }, "위탁 세션의 워크스페이스를 적지 못했다"));
  if (as) await attachTaskAgent(sessionId, t.requester, as);
  logger.info({ task: l.task, job: auth.id, node: t.node_id, session: sessionId, account: t.ai_account ?? null }, "위탁의 판이 시작했다");
  return {
    id: auth.id, secret: callback.secret, code: runner, tickMs: TICK_MS,
    work: {
      harness: t.harness, flags, prompt, timeoutMs: t.timeout_sec * 1000, stallMs: policy.stall_ms, env,
      ...(claude ? { claude: { token: claude, until: login!.until } } : {}),
      ...(codex ? { codex: { login: codex, ...codexRunHome(crypto.randomBytes(8).toString("hex")) } } : {}),
    },
  };
}

/** 도는 판의 토큰이 끝나 간다 — 같은 계정의 새 토큰. 아직이면 null, 더 빌려줄 수 없으면 던진다. */
export async function renewDelegated(jobId: number): Promise<{ token: string; until: number | null } | null> {
  const l = await linkOf(jobId), t = l?.open ? await getTask(l.task) : undefined;
  if (!t?.ai_account || !t.node_id) return null;
  const got = await loginOf(t, TICK_WAIT_MS);
  if (got === "later") return null;
  if (!got || got === "login" || !got.env.CLAUDE_CODE_OAUTH_TOKEN) throw new HttpError(410, "이 위탁에 쓰던 AI 계정을 더는 쓸 수 없습니다");
  return { token: got.env.CLAUDE_CODE_OAUTH_TOKEN, until: got.until };
}

/** 실패로 끝난 판의 세션은 남긴다. 다시 줄을 섰거나 성공했으면 걷는다. 중앙 샌드박스의 유닛은 늘 비운다(남길 것은 폴더다 — closePane). */
export async function keepsPane(jobId: number): Promise<boolean> {
  return !!(await one(itemsPool, `${LINK} JOIN org_task t ON t.agent_run=r.id WHERE j.id=$1 AND j.cwd NOT LIKE '/%' AND t.status='failed' AND t.session_id=j.session_id`, [jobId]));
}

/** 판을 닫는다 — 판이 하네스까지 거둔다. 그 컴퓨터에 닿지 못하면 던진다(감시가 다시 한다). 위탁의 실행에 이어진 작업의 것만 닫는다 — 사람의 세션도 id 의 꼴이 같다. */
export async function closePane(sessionId: string): Promise<void> {
  const j = await one(itemsPool, `SELECT id, node_id, cwd FROM org_agent_job WHERE session_id=$1 ORDER BY id DESC LIMIT 1`, [sessionId]), l = j && (await linkOf(Number(j.id)));
  if (!l) { logger.error({ session: sessionId }, "위탁의 판이 아니다 — 닫지 않는다"); return; }
  if (isWatched({ session_id: sessionId, cwd: String(j.cwd) })) { await (await import("./delegated-sandbox.js")).clearSandboxed(String(j.cwd), sessionId, await getTask(l.task)); return; }
  if (j.node_id !== CENTRAL_NODE_ID) { await nodeRpc(String(j.node_id), "stopWork", { sessionId }); return; }
  await (await import("../node/work-pane.js")).stopWork(sessionId);
  //  이 컴퓨터에서 잘 끝난 위탁의 저장소 폴더를 거둔다. 판이 닫힌 뒤여야 한다 — 그 안에 세션이 있으면 두는 규칙이다(task-worktree-reclaim).
  const t = await getTask(l.task);
  if (t?.status === "done") queueCentralWorktreeReclaim(t);
}

// ── 끝 ───────────────────────────────────────────────────────────────────────

/** 실행을 끝난 것으로. 답할 자리가 없어 사건을 적지 않는다(store.endRun 은 대화의 것이다). */
const endRow = (c: Db, runId: number, state: "done" | "failed" | "cancelled", why: string | null): Promise<unknown> =>
  dataStores.agents(c).query(`UPDATE org_agent_run SET state=$2, error_code=$3, ended_at=now(), updated_at=now() WHERE id=$1 AND ended_at IS NULL`, [runId, state, why]);

type Change = "queued" | "resuming" | "cancelled" | ClosedTask;
/**
 * 구간을 닫으면서 접수 기록과 실행을 함께 바꾼다. 구간을 닫은 쪽만 바꾼다 — 같은 끝을 두 번 듣거나 두 게이트웨이가 함께 봐도 한 번이다.
 *  접수 기록이 이미 닫혔으면(취소) 그 상태를 따른다. false = 바꾸지 않았다.
 */
async function settle(l: Link, outcome: SegmentOutcome, change: (c: Db, t: DelegateTask) => Promise<Change>): Promise<boolean> {
  const to = await withTx(async (c): Promise<Change | null> => {
    await store.lockConversation(c, l.conversation);
    const t = (await one(c, `SELECT * FROM org_task WHERE id=$1 FOR UPDATE`, [l.task])) as DelegateTask | undefined;
    if (!(await store.endSegment(c, l.segment, outcome))) return null;
    if (t?.status !== "running") { await endRow(c, l.run, (t && endedAs(t.status)) ?? "cancelled", null); return null; }
    const r = await change(c, t);
    if (r === "queued" || r === "resuming") await store.setRunState(c, l.run, r);
    else await endRow(c, l.run, r === "cancelled" ? r : r.ok ? "done" : "failed", r === "cancelled" || r.ok ? null : outcome.status === "failed" ? outcome.code : "failed");
    return r;
  });
  if (to && typeof to === "object") await afterClosed(to);
  return to !== null;
}
const failed = (why: string, message: string | null | undefined): SegmentOutcome => ({ status: "failed", code: why, message: redactTaskText(message ?? "").slice(0, 500) });

const settling = new Map<number, Promise<void>>();
/** 작업이 끝났다. 도중에 또 불리면 앞의 것을 함께 기다린다 — 다음 계정을 찾는 동안 걷기가 앞질러 판을 닫지 않게. */
export function delegatedEnded(jobId: number): Promise<void> {
  const now = settling.get(jobId) ?? conclude(jobId).finally(() => settling.delete(jobId));
  settling.set(jobId, now);
  return now;
}
async function conclude(jobId: number): Promise<void> {
  const l = await linkOf(jobId);
  if (!l?.open) return;
  const [job, t] = await Promise.all([getAgentJob(jobId), getTask(l.task)]);
  if (!job || !isEnded(job.status)) return;
  if (t?.status !== "running") { await settle(l, { status: "cancelled", reason: null }, async () => "cancelled"); return; }
  const { stall_ms } = await effectiveDelegatePolicy(loadDelegatePolicy), work = (job.result as WorkMark | null)?.work ?? null, was = relaunchOf(t.result), boxed = isWatched(job);
  const end = endOf(job, t, { online: t.node_id === CENTRAL_NODE_ID || nodeOnline(t.node_id ?? ""), stall: stallError(t, stall_ms) });
  const close = (c: Db, reason: string, why: string): Promise<Change> => closeTask(c, l.task, false, { reason, node: t.node_id, session: t.session_id, ...movedNote(t) }, why).then((x) => x!);
  const refuse = (why: string): Promise<boolean> => settle(l, failed("start_failed", why), (c) => close(c, "start_failed", why));
  if (end.do === "finish") return finish(t, end.ok, end.exit, end.summary, end.error, end.metrics, end.failure, handsOf(l, t, end, work));
  if (end.do === "stopped") await settle(l, { status: "cancelled", reason: end.why }, async (c) => (end.why ? close(c, "stopped", end.why) : (await markCanceled(l.task, c), "cancelled")));
  else if (end.do === "refuse") await refuse(end.why);
  else if (end.do === "again") await settle(l, failed("lost", job.error), async (c) => (await requeue(l.task, { node: t.node_id, session: t.session_id }, { dropAccount: !!t.ai_account }, c), "queued"));
  else {
    //  시도 수를 쓰지 않는다. 다음 계정으로 넘어간 기록은 남긴다 — 다시 뜰 때 그 자리에서 계정을 또 고른다. 중앙 샌드박스의 정리 업무는 접수할 때 고른 계정을 그대로 쓴다.
    const again = nextRelaunch(was, { queuedAt: queuedAt(t), startedAt: new Date(t.started_at ?? Date.now()).getTime() }, Date.now(), assignBackoffDelayMs);
    if (!again) await refuse(`${end.why}. ${was!.n + 1}번 띄워 봤습니다`);
    // 대기 상태와 마지막 실패 사유가 함께 보여야 한다. 다음 배정이 먼저 시작해도 누락되지 않게 한다.
    else await settle(l, failed(end.code, end.why), async (c) => {
      await dataStores.agents(c).query(`UPDATE org_task SET status='queued', node_id=NULL, session_id=NULL, task_dir=NULL, node_lost_at=NULL,${boxed ? "" : " ai_account=NULL,"} result=COALESCE(result,'{}'::jsonb) || $2::jsonb, updated_at=now() WHERE id=$1`, [l.task, JSON.stringify({...again,...assignmentFailure(end.code,end.why)})]);
      return "queued";
    });
  }
  logger.info({ task: l.task, job: jobId, node: t.node_id, end: end.do, err: job.error }, "위탁의 판이 끝까지 돌지 못했다");
}
const handsOf = (l: Link, t: DelegateTask, end: Extract<WorkEnd, { do: "finish" }>, work: WorkReport | null): TaskHands => ({
  cut: end.cut, tz: work?.tz ?? null,
  close: (ok, result, error) => settle(l, ok ? { status: "done", text: "" } : failed("failed", error), async (c) => (await closeTask(c, l.task, ok, result, error))!),
  move: {
    trace: { conversation: work?.conversation ?? null, stop: work?.said ?? "" },
    requeue: (move, node, use) => settle(l, failed(move.code, move.said), async (c) => (await requeueOnAccount(l.task, { session: t.session_id, node, move, use }, c), "resuming")),
  },
  //  판을 걷는 것은 작업의 걷기(agent-jobs/service.reapJob)가 한다 — 실패한 판은 남긴다(keepsPane).
  clear: async () => undefined,
});

// ── 뒤따라 맞추기 ───────────────────────────────────────────────────────────────────

/** 접수 기록이 닫혔는데 아직 열려 있는 실행을 닫는다(취소 · 대기 상한 · 이을 계정이 없어짐). 도는 판이 있으면 멈추라고 하고, 실행은 그 판이 끝날 때 닫힌다. */
export async function followClosed(taskId: number | null = null): Promise<void> {
  const rows = await q(itemsPool,
    `SELECT t.id AS task, r.id AS run, r.conversation_id AS conversation, s.id AS segment, j.id AS job, j.cancel_requested AS asked FROM org_agent_run r JOIN org_task t ON t.agent_run=r.id
       LEFT JOIN org_agent_run_segment s ON s.run_id=r.id AND s.state<>'ended' LEFT JOIN org_agent_job j ON j.run_segment=s.id AND j.status IN ('starting','running')
      WHERE r.ended_at IS NULL AND t.status IN ('done','failed','canceled') AND ($1::bigint IS NULL OR t.id=$1)`, [taskId]);
  for (const r of rows) {
    if (r.job) { if (!r.asked) await stopAgentJob(Number(r.job), null, await liveAgentJobDeps()); continue; }
    if (r.segment) { await settle({ job: 0, segment: Number(r.segment), open: true, run: Number(r.run), conversation: Number(r.conversation), task: Number(r.task) }, { status: "cancelled", reason: null }, async () => "cancelled"); continue; }
    await withTx(async (c) => {
      await store.lockConversation(c, Number(r.conversation));
      const to = endedAs((await one(c, `SELECT status FROM org_task WHERE id=$1 FOR UPDATE`, [r.task]))!.status);
      if (to) await endRow(c, Number(r.run), to, null);
    });
  }
}

/** 끝난 지 이만큼 지났는데 맞춰지지 않은 판은 틱이 맞춘다. 보통은 끝을 들은 게이트웨이가 곧바로 맞추고, 밖에서 닫힌 판만 걷을 때까지(8초) 기다린다(agent-jobs/service.onWorkResult). */
const UNSETTLED_SEC = 10;
/** 하나를 맞추지 못해도 나머지는 맞춘다. 그 하나는 다음 틱에 다시 한다. */
async function eachJob(rows: Array<Record<string, unknown>>, fn: (id: number) => Promise<void>): Promise<void> {
  for (const r of rows) await fn(Number(r.id)).catch((e) => logger.warn({ job: Number(r.id), err: (e as Error)?.message }, "위탁의 판을 맞추지 못했다 — 다음 틱에 다시 한다"));
}
/** 틱마다 — 중앙 샌드박스의 판을 보고, 끝을 듣고 맞추지 못한 판을 맞추고(그 사이 게이트웨이가 내려갔다), 첫 말이 오지 않은 판을 거두고(그 위탁은 다시 뜬다), 접수 기록만 닫힌 실행을 닫는다. 던지지 않는다. */
export async function sweepDelegated(): Promise<void> {
  try {
    if (!(await migrated())) return;
    await (await import("./delegated-sandbox.js")).watchSandboxed();
    const jobs = `SELECT j.id FROM org_agent_run_segment s JOIN org_agent_job j ON j.run_segment=s.id WHERE s.executor=$1 AND`;
    await eachJob(await q(itemsPool, `${jobs} s.state<>'ended' AND j.status IN ('done','failed','timeout','canceled') AND j.ended_at<now()-make_interval(secs => $2) ORDER BY j.id`, [WORK_EXECUTOR, UNSETTLED_SEC]), delegatedEnded);
    //  지켜보는 판은 떴는지 확인하지 못했으면 그대로 둔다(watchSandboxed) — 떠 있는데 못 뜬 것으로 닫으면 둘이 함께 돈다.
    await eachJob(await q(itemsPool, `${jobs} s.state='starting' AND s.lease_until<now() AND j.status='starting' AND j.cwd NOT LIKE '/%' ORDER BY j.id`, [WORK_EXECUTOR]),
      (id) => notUp(id, "spawn_error", "고른 컴퓨터에서 실행이 시작되지 않았습니다(그 컴퓨터가 꺼졌거나 이 라이블리의 주소에 닿지 못했습니다)"));
    await followClosed();
  } catch (e) { logger.warn({ err: (e as Error)?.message }, "위탁의 실행을 맞추지 못했다 — 다음 틱에 다시 한다"); }
}
