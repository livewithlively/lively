// 위탁(delegate) capability(P2 #869) — 세션(하네스)이 무거운 1회성 작업을 컨트롤플레인에 위탁한다.
//  delegate_run: 예상 소모량(need_*)을 함께 신고 → 스케줄러가 노드 상시 리소스와 대조해 배치(§10).
//  결과 회수: delegate_status(요약 + 세션/디렉터리 참조) — 전문은 워크스페이스 .lively-task/<id>/ 에.
//  알림: notify_session(tmux 세션 id, 보통 $TMUX 의 자기 세션)을 주면 시작/종결이 그 세션에 주입된다.
import { z } from "zod";
import { HttpError } from "./rest-util.js";
import type { Capability, CapabilityCtx } from "./types.js";
import { logger } from "../log.js";
import { createTask, getTask as getTaskRow, listTasks as listTaskRows, markCanceled, type DelegateStatus } from "../node/task-store.js";
import { redactTaskRow } from "../node/task-secrets.js";
import { getNode } from "../node/store.js";
import { nodeOpenTo } from "../node/node-access.js";
import { nodeOnline, nodeRpc } from "../node/registry.js";
import { killTaskSession, tailTask, type TailResult } from "../node/tasks.js";
import { CENTRAL_NODE_ID, tryAssignNow } from "../node/task-scheduler.js";
import { delegateRunNext } from "../node/assign-outcome.js";
import { HEADLESS_KEYS, resolveHeadlessHarness } from "../node/headless-harness.js"; // #1884 실행 하네스
import { canMove } from "../ai-accounts/delegate.js";   // #6830
import { taskAssignment, agentsOf } from "../v6/record/task-agent.js";   // #6830 — 위탁을 맡은 에이전트
import { originSessionOf } from "../node/task-origin.js";   // #4551 — 시킨 세션을 적어 둔다(목록이 그 세션의 프로젝트 아래에 워커를 세운다)

// 밖으로 나가는 태스크 행은 **읽는 순간** 가린다(#4422) — 결과·오류에 남은 자격 리스가 delegate_status·list 응답으로 새지 않게.
//  저장 직전 가림(markFinished·noteAssignFailure)이 들어가기 전에 쌓인 옛 행(2026-09-22 #4074 처럼)도 DB 를 건드리지 않고 여기서 가려진다.
//  이 파일의 조회는 전부 이 두 함수를 탄다(권한 판정은 requester·status 만 보므로 가린 사본으로 충분하다).
//  #6830 — 맡은 에이전트는 가리기 전에 이름으로 바꿔 싣는다(agent: {key, name} | null).
const listTasks = async (o: Parameters<typeof listTaskRows>[0]) => { const rows = await listTaskRows(o), agents = await agentsOf(rows); return rows.map((t, i) => ({ ...redactTaskRow(t), agent: agents[i] ?? null })); };
const getTask = async (id: number) => { const row = await getTaskRow(id); return row && { ...redactTaskRow(row), agent: (await agentsOf([row]))[0] ?? null }; };

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const DEFAULT_WAIT_SEC = 120; // wait 모드 기본 — 대부분의 위탁이 이 안에 끝난다. 초과분은 백그라운드 계속 + 폴백 안내.

const uid = (user: any): string => String(user?.userId || user?.email || "");
const isAdmin = (user: any): boolean => Array.isArray(user?.scopes) && user.scopes.includes("admin");

const run: Capability = {
  name: "delegate_run",
  title: "작업 위탁 실행",
  description:
    "무거운 1회성 작업(풀빌드·대량 테스트·장기 스크립트 등)을 워커 노드나 중앙에 위탁한다. " +
    "⚠ 위탁은 이 MCP 툴이 아니라 `lively delegate` CLI 를 Bash(run_in_background) 로 실행하라(이 툴은 기본 비활성). " +
    "MCP 동기 호출은 하네스에서 인라인 블로킹이라, 긴 wait 는 게이트웨이 long-poll 이 transport keepalive 를 넘겨 응답을 잃는다 — 서버측 작업은 완주하지만 결과를 받아오지 못한다. " +
    "CLI 는 wait=false 로 접수 후 진행을 미러링해 그 함정이 없다(런북 delegate-background-cli-not-mcp-wait). " +
    "가용 노드 없으면 {no_capacity:true, reason} 즉시 반환(무한 대기 안 함), queue:true=적합 노드 날 때까지 대기 등록(장기 잡). " +
    "위탁 대상은 중앙 + **본인이 등록한 노드** + 관리자가 공유 노드로 지정한 노드뿐이다(남의 노드엔 안 간다 — 공유 노드는 내 셋업토큰 등록이 필요). " +
    "repo=대상 레포명(주면 게이트웨이가 공유 base clone→worktree 자동 준비해 워커 cwd 로 — 프롬프트 클론 지시 불필요), ref=기준 브랜치(예 main), " +
    "prompt=작업 지시(전문), need_ram_mb/need_disk_mb/need_cpu=예상 소모량(노드 리소스 대조), needs_docker·node(지정)·subpath, wait_sec=완료 대기 상한(기본 120s). " +
    "harness=실행 하네스(claude|codex|antigravity|grok) — 비우면 내가 로그인한 하네스 기준 자동(둘 이상이면 claude). " +
    "이 세션에 붙인 에이전트가 맡아 그 에이전트로 일하고, 없으면 기본 에이전트가 맡는다. 돌던 AI 계정의 한도가 차거나 로그인이 풀리면 같은 컴퓨터에서 다음 AI 계정으로 이어서 한다.",
  scope: "context",
  input: {
    prompt: z.string().min(1).max(20000),
    harness: z.string().max(32).optional(),   // #1884 — 비우면 의뢰자 로그인 기준 자동. 헤드리스 불가 하네스는 400.
    subpath: z.string().max(300).optional(),
    repo: z.string().max(100).optional(),   // 지정 시 게이트웨이가 공유 base clone→worktree 자동 준비, 워커 cwd=worktree
    ref: z.string().max(100).optional(),    // worktree 분기 기준 브랜치(origin/<ref>, 예 main) — 없으면 base HEAD
    node: z.string().max(64).optional(),
    need_cpu: z.number().min(0).max(64).optional(),
    need_ram_mb: z.number().int().min(0).max(512000).optional(),
    need_disk_mb: z.number().int().min(0).max(1024000).optional(),
    needs_docker: z.boolean().optional(),
    flags: z.record(z.string()).optional(),
    timeout_sec: z.number().int().min(60).max(21600).optional(),
    max_attempts: z.number().int().min(1).max(5).optional(),
    wait: z.boolean().optional(),       // 기본 true — 완료까지 대기 후 결과 반환(서브에이전트 동형). false=즉시 task 반환.
    wait_sec: z.number().int().min(5).max(1800).optional(), // wait 상한(기본 120s)
    queue: z.boolean().optional(),      // 배치 불가 시 즉시 no_capacity(기본) 대신 대기 등록(장기 잡)
  },
  expose: {
    mcp: true,
    rest: [{ method: "POST", paths: ["/api/ui/delegate"], parse: (req) => (req.body ?? {}) }],
  },
  handler: async (input: any, user: any, ctx?: CapabilityCtx) => {
    const requester = uid(user);
    if (!requester) throw new HttpError(403, "사용자 신원이 없습니다");
    if (input.node && input.node !== CENTRAL_NODE_ID) {
      const n = await getNode(String(input.node));
      if (!n || !n.enabled) throw new HttpError(404, `노드 없음: ${input.node}`);
      // 🔴 지정 노드 소유·공유 게이트(#1540) — 종전엔 존재·활성만 봤다. 스케줄러 후보 필터가 뒤에서 한 번 더
      //  막지만(방어 2겹), 거기까지 가면 사용자는 '가용 노드 없음(no_capacity)'이라는 **엉뚱한 사유**를 받는다.
      //  권한 문제는 권한 문제로 말한다. 리스 유무는 여기서 보지 않는다 — 그건 '왜 안 도는지'(자격)라서
      //  스케줄러 사유로 설명하는 게 맞고, 여기서 요구하면 자격 등록 여부가 403 으로 새어 나간다.
      if (!nodeOpenTo(n, requester)) {
        throw new HttpError(403, `노드 '${input.node}' 에는 위탁할 수 없습니다 — 본인이 등록한 노드이거나 관리자가 공유 노드로 지정한 노드여야 합니다.`);
      }
    }
    // 실행 하네스(#1884) — 명시는 여기서 400 으로 말한다(스케줄러까지 가면 '지원 노드 없음'이라는 엉뚱한 사유가 된다).
    //  비우면 내가 로그인한 하네스 기준(둘 이상이면 claude · 확인 안 되면 claude = 종전 동작).
    const explicitHarness = input.harness === undefined ? null : String(input.harness).trim() || null;
    if (explicitHarness && !HEADLESS_KEYS.includes(explicitHarness)) {
      throw new HttpError(400, `위탁을 지원하지 않는 하네스: ${explicitHarness}(지원: ${HEADLESS_KEYS.join(", ")})`);
    }
    const harness = await resolveHeadlessHarness(requester, explicitHarness);
    //  #4551 — 이 위탁을 **시킨 세션**(요청의 x-lively-session). 세션 밖에서 부른 위탁(터미널에서 직접 등)은 null 그대로다.
    const session = originSessionOf(ctx?.session);
    const task = await createTask({
      requester, requesterSession: session, ...await taskAssignment({ requester, session }), prompt: String(input.prompt), harness,
      subpath: input.subpath, repo: input.repo ?? null, gitRef: input.ref ?? null, flags: input.flags,
      needCpu: input.need_cpu ?? null, needRamMb: input.need_ram_mb ?? null, needDiskMb: input.need_disk_mb ?? null,
      needsDocker: !!input.needs_docker, nodePref: input.node ?? null,
      timeoutSec: input.timeout_sec, maxAttempts: input.max_attempts,
    });
    // 요청→즉답 계약: 지금 배치 가능한지 그 자리에서 판정한다(스케줄러 tick 안 기다림).
    const r = await tryAssignNow(task);
    if (r.code === "binding_changed") throw new HttpError(409,r.reason ?? "담당 확인이 필요합니다.");
    const next = delegateRunNext(r, !!input.queue);
    if (next !== "proceed") {
      if (next === "cancel") {
        // 큐잉 안 함(기본) — 가용 노드 없음을 즉시 알린다. 하네스는 로컬에서 직접 실행하면 된다.
        await markCanceled(task.id);
        return { no_capacity: true, reason: r.reason, hint: "지금 위탁 가능한 노드가 없습니다 — 로컬에서 직접 실행하거나, queue:true 로 대기 등록하세요." };
      }
      return { task: await getTask(task.id), queued: true, reason: r.reason, hint: `대기 등록됨 — 적합 노드가 나면 자동 시작(상한 초과 시 no_capacity 실패). delegate_status ${task.id}` };
    }
    // 배치됨. wait=false 면 즉시 반환, 기본은 완료까지 대기(상한 내).
    if (input.wait === false) return { task: await getTask(task.id), hint: `실행 시작(node=${r.nodeId ?? "배정 중"}). 진행: delegate_status ${task.id}` };
    const deadline = Date.now() + (input.wait_sec ?? DEFAULT_WAIT_SEC) * 1000;
    while (Date.now() < deadline) {
      await sleep(2000);
      const cur = await getTask(task.id);
      if (cur && ["done", "failed", "canceled"].includes(cur.status)) return { task: cur, done: true };
    }
    const last = await getTask(task.id);
    //  in_flight 로 들어왔는데 선점한 쪽(tick)이 못 띄웠으면 행은 아직 queued 다 — «실행 중» 이라 하면 거짓이다.
    //   대기 상한까지 tick 이 다시 시도하므로 위의 대기 등록 응답과 같은 결로 답한다(queue:false 계약 자체는 여기서 바꾸지 않는다).
    if (last?.status === "queued") return { task: last, queued: true, hint: `아직 배정 전(대기 중) — 적합 노드가 나면 자동 시작(상한 초과 시 no_capacity 실패). delegate_status ${task.id}` };
    return { task: last, still_running: true, hint: `아직 실행 중 — 백그라운드로 계속됩니다. delegate_status ${task.id} 로 확인하세요(또는 wait_sec 를 늘리세요).` };
  },
};

const status: Capability = {
  name: "delegate_status",
  title: "위탁 작업 상태/결과",
  description: "위탁 작업 1건의 상태·배치 노드·세션·맡은 에이전트(agent)·결과 요약. 결과 전문은 task_dir(.lively-task/<id>/result.json)에 있다.",
  scope: "context",
  input: { id: z.number().int().positive() },
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/delegate/:id"], parse: (req) => ({ id: Number(req.params?.id) }) }],
  },
  handler: async (input: any, user: any) => {
    const t = await getTask(Number(input.id));
    if (!t) throw new HttpError(404, "위탁 작업 없음");
    if (t.requester !== uid(user) && !isAdmin(user)) throw new HttpError(403, "본인 위탁만 조회할 수 있습니다");
    return { task: t };
  },
};

const list: Capability = {
  name: "delegate_list",
  title: "위탁 작업 목록",
  description: "내 위탁 작업 목록(최신순, admin 은 all=true 로 전체). 건마다 맡은 에이전트(agent)를 함께 준다. status 필터(queued|running|done|failed|canceled) 선택.",
  scope: "context",
  input: {
    status: z.enum(["queued", "running", "done", "failed", "canceled"]).optional(),
    all: z.boolean().optional(),
    limit: z.number().int().min(1).max(200).optional(),
  },
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/delegate"], parse: (req) => ({
      status: req.query?.status || undefined, all: req.query?.all === "1", limit: req.query?.limit ? Number(req.query.limit) : undefined,
    }) }],
  },
  handler: async (input: any, user: any) => {
    const mineOnly = !(input.all && isAdmin(user));
    return { tasks: await listTasks({ requester: mineOnly ? uid(user) : undefined, status: input.status as DelegateStatus | undefined, limit: input.limit }) };
  },
};

/**
 * #6174 — 노드에 배치되지 않은(로그 파일이 없는) 위탁의 로그 응답. **종결(done·failed·canceled)이면 done 을 싣는다.**
 *  종전엔 이 갈래가 늘 `done:false` 였다 — 배치 전에 실패(«대기 시간 초과 — 가용 노드 없음»)하거나 취소된 위탁을 기다리는 `lively delegate` 가
 *  영영 안 끝났다(2026-12-13 운영: 그런 위탁 6,303건 · 그 명령을 백그라운드로 건 세션 컨테이너가 20일 남았다). exit 는 모른다(null) —
 *  CLI 는 그때 위탁 레코드에서 사유를 읽어 실패로 끝낸다.
 */
export function unplacedLogsReply(status: DelegateStatus, from: number, attempt = 0): { status: DelegateStatus; pending: boolean; attempt: number; chunk: string; next: number; done: boolean; exit: null } {
  const done = status === "done" || status === "failed" || status === "canceled";
  return { status, pending: status === "queued", attempt, chunk: "", next: from, done, exit: null };
}

// 진행 로그 tail(§11) — CLI(lively delegate)가 from 오프셋으로 폴링해 워커 진행을 stdout 미러.
//  아직 배정 전이면 대기 신호(pending), 종결이면 done+exit. 결과 전문은 delegate_status.
const logs: Capability = {
  name: "delegate_logs",
  title: "위탁 진행 로그(tail)",
  description: "위탁 작업의 진행 로그(claude stream-json)를 from 바이트 오프셋부터 tail 한다. 반환 {chunk,next,done,exit,pending,attempt}. attempt(몇 번째 시도)가 바뀌면 다시 배치된 것이다 — 로그 파일이 새로 시작됐으니 from 을 0 으로 되돌려 다시 읽는다. CLI 미러링·자동화용.",
  scope: "context",
  input: { id: z.number().int().positive(), from: z.number().int().min(0).optional() },
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/delegate/:id/logs"], parse: (req) => ({ id: Number(req.params?.id), from: req.query?.from ? Number(req.query.from) : 0 }) }],
  },
  handler: async (input: any, user: any) => {
    const t = await getTask(Number(input.id));
    if (!t) throw new HttpError(404, "위탁 작업 없음");
    if (t.requester !== uid(user) && !isAdmin(user)) throw new HttpError(403, "본인 위탁만 조회할 수 있습니다");
    const from = Number(input.from) || 0;
    // 아직 배정 전(queued) — 로그 파일이 없다. CLI 가 '대기 중'을 알 수 있게 상태를 실어 준다.
    if (t.status === "queued" || !t.task_dir || !t.node_id) return unplacedLogsReply(t.status, from, t.attempt);
    let tail: TailResult;
    const sandboxed = (await import("../node/sandbox-task.js")).isSandboxTaskDir(t.task_dir);
    if (t.node_id === CENTRAL_NODE_ID) {
      if (sandboxed) {
        //  샌드박스 판(#4012)의 폴더는 게이트웨이가 **직접** 읽는다 — 멤버 경계 감옥에는 그 자리가 없다.
        tail = await tailTask(t.task_dir, from, null);
      } else {
        //  중앙 작업 폴더는 **요청자의 격리 경계**로 읽는다(저장소 분리 배포의 게이트웨이는 그 폴더를 직접 못 본다).
        const { ensureMemberOsUser } = await import("../terminal/profiles.js");
        tail = await tailTask(t.task_dir, from, await ensureMemberOsUser({ userId: t.requester } as never).catch(() => null));
      }
    }
    else if (nodeOnline(t.node_id)) tail = await nodeRpc<TailResult>(t.node_id, "tailTask", { taskDir: t.task_dir, from });
    else tail = { chunk: "", next: from, done: false, exit: null }; // 노드 오프라인 — 스케줄러 grace 가 처리, CLI 는 계속 폴링
    // DB 상 종결(스케줄러가 이미 수집)이면 tail 이 놓쳐도 done 을 확정한다(경합 방지).
    const doneByDb = t.status === "done" || t.status === "failed" || t.status === "canceled";
    //  attempt(#6174) — 시도마다 로그 파일이 새로 시작된다(prepareTaskDir 가 stream.jsonl 을 지운다 · 다른 노드면 폴더도 다르다). 따라 읽는 쪽은
    //   앞 시도에서 센 from 을 그대로 들고 있으니, 시도가 바뀐 것을 알려 0 부터 다시 읽게 한다(안 그러면 새 로그의 앞 from 바이트를 건너뛴다).
    //  #6830 — 실패로 끝난 판이라도 위탁이 아직 닫히지 않았으면 끝이라고 하지 않는다. 계정 탓이면 다음 AI 계정으로 이어지고(시도가 바뀐다), 아니면 곧 실패로 닫힌다.
    //   지금 행을 다시 읽는다 — 로그를 읽는 사이 이미 넘어갔을 수 있고, 가린 사본(getTask)에는 계정 칸이 없다.
    const cur = t.status === "running" && tail.done && tail.exit !== 0 ? await getTaskRow(t.id) : undefined;
    if (cur && (cur.status === "queued" || cur.attempt !== t.attempt || (cur.status === "running" && canMove(cur, sandboxed)))) return { status: t.status, pending: false, attempt: t.attempt, ...tail, done: false, exit: null };
    return { status: t.status, pending: false, attempt: t.attempt, ...tail, done: tail.done || doneByDb };
  },
};

const cancel: Capability = {
  name: "delegate_cancel",
  title: "위탁 작업 취소",
  description: "대기/실행 중 위탁을 취소한다(실행 중이면 워커 세션 종료 시도). 종결된 작업은 취소 불가.",
  scope: "context",
  input: { id: z.number().int().positive() },
  expose: {
    mcp: true,
    rest: [{ method: "POST", paths: ["/api/ui/delegate/:id/cancel"], parse: (req) => ({ id: Number(req.params?.id) }) }],
  },
  handler: async (input: any, user: any) => {
    const t = await getTask(Number(input.id));
    if (!t) throw new HttpError(404, "위탁 작업 없음");
    if (t.requester !== uid(user) && !isAdmin(user)) throw new HttpError(403, "본인 위탁만 취소할 수 있습니다");
    if (t.status === "done" || t.status === "failed" || t.status === "canceled") throw new HttpError(409, `이미 종결됨(${t.status})`);
    //  판을 멈추기 전에 적는다 — 멈춘 판을 스케줄러가 먼저 보면 실패로 닫아 이 취소가 «이미 종결됨» 으로 거절된다.
    if (!(await markCanceled(t.id))) throw new HttpError(409, `이미 종결됨(${(await getTask(t.id))?.status ?? "?"})`);
    if (!t.agent_run && t.status === "running" && t.session_id && t.node_id) {
      if (t.node_id === CENTRAL_NODE_ID) {
        //  샌드박스 판(#4012)은 op 에 멈춤을 맡긴다 — 토큰 회수·폴더 정리는 실패 세션 회수기가 한다(취소 행도 그 대상이다).
        const { isSandboxTaskDir, stopSandboxTask } = await import("../node/sandbox-task.js");
        if (isSandboxTaskDir(t.task_dir)) await stopSandboxTask(String(t.task_dir)).catch(() => { /* noop */ });
        else await killTaskSession(t.session_id).catch(() => { /* noop */ });
      }
      else if (nodeOnline(t.node_id)) await nodeRpc(t.node_id, "kill", { user: { userId: t.requester }, id: t.session_id }).catch(() => { /* noop */ });
    }
    //  에이전트의 실행으로 도는 위탁(#6830)은 그 실행을 멈춘다. 닿지 못해도 취소는 된 것이다 — 틱이 다시 멈춘다.
    if (t.agent_run) await (await import("../agent-runtime/delegated-live.js")).followClosed(t.id).catch((e) => logger.warn({ task: t.id, err: (e as Error)?.message }, "취소한 위탁의 판을 아직 멈추지 못했다"));
    return { ok: true, id: t.id };
  },
};

export const delegateCapabilities: Capability[] = [run, status, list, logs, cancel];
