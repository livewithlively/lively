// 작업 컨테이너 실행기(#6667) — 대화 실행의 구간 하나를 작업(agent-jobs) 하나로 돌린다.
//  · 자리는 정책이 정한 실행 환경(RunSetup)을 따른다: 컴퓨터를 쓰는 실행(builtin)은 그 에이전트의 자기 홈이나 이 구간만의 빈 홈에서 셸 · 파일 · 코드 · 웹 · 브라우저를 쓰고,
//    아니면 빈 홈에서 라이블리 도구만 쓴다. 어느 쪽이든 설정 폴더는 비어 있고, 계정 주인의 홈 · 파일 · 라이블리 권한은 붙지 않는다(접근 토큰만 빌린다).
//  · 작업의 보낸 사람(requester)은 메신저 신원 글(«slack:U…»)이다 — 구성원 id 가 아니라 아무도 작업 목록에서 남의 지시 · 답을 열지 못하고, 동시 상한은 맡긴 사람마다 센다.
//  · 한 구간은 작업 하나다. 띄우다 죽어 다시 불러도 구간 번호로 같은 작업을 찾는다(org_agent_job.run_segment 유니크).
import { HttpError } from "../http-error.js";
import { agentHomeName, isEnded, appFolderCwd, timeoutSecOf, usedTools, LABEL_MAX } from "../agent-jobs/plan.js";
import { isEffort, JOB_DIR_PLACEHOLDER, MODEL_RE, type Effort } from "../agent-jobs/runner.js";
import { enqueueAgentJob, stopAgentJob, type AgentJobDeps } from "../agent-jobs/service.js";
import type { AgentJobRow } from "../agent-jobs/store.js";
import { NODE_OFF, NODE_OLD } from "../agent-jobs/launch-node.js";
import { troubleOf } from "./account-plan.js";
import { PLAIN_SETUP, type RunAccountRef } from "./contract.js";
import { SegmentStartError, type SegmentExecutor, type SegmentOutcome, type SegmentStart } from "./executor.js";
import { NODE_WAIT_ATTEMPTS } from "./plan.js";
import { actorKey } from "./store.js";

export interface JobExecutorDeps {
  jobs(): Promise<AgentJobDeps>;
  /** 그 구간을 돌리는 작업(없으면 null). */
  jobOfSegment(segmentId: number): Promise<number | null>;
  /** 그 사람의 Claude 로그인을 지금 빌릴 수 있나. pending = 갱신하는 중이라 곧 된다. */
  leaseState(memberId: string): Promise<"ready" | "pending" | "none">;
  /** 작업을 돌릴 앱 폴더(「에이전트」 앱) — 빈 홈에서 도는 작업의 자리다. */
  appId: string;
  /** 그 홈 안의 작업 폴더. */
  workDirOf(home: string): string;
  /** 에이전트 설정이 고른 컴퓨터(노드)에서 이 구간을 돌릴 수 있나 — 띄울 때마다 다시 본다. why = 못 돌릴 까닭(transient 면 곧 될 수 있다). */
  nodeCheck(nodeId: string, o: { sponsor: string | null; account: RunAccountRef }): Promise<{ why: string; transient: boolean } | null>;
}
/** 에이전트 설정의 모델 · 생각 깊이 — 하네스가 모르는 값이면 띄우지 않는다(말없이 기본값으로 바꾸지 않는다). */
function modelOf(model: string | null, effort: string | null): { model: string | null; effort: Effort | null } {
  if (model && !MODEL_RE.test(model)) throw new SegmentStartError("이 에이전트에 정한 모델 이름이 맞지 않아요. 에이전트 설정에서 다시 골라 주세요.", false, "start_failed");
  if (effort && !isEffort(effort)) throw new SegmentStartError("이 에이전트에 정한 생각 깊이가 맞지 않아요. 에이전트 설정에서 다시 골라 주세요.", false, "start_failed");
  return { model, effort: effort && isEffort(effort) ? effort : null };
}

const segmentIdOf = (key: string): number => Number(/^s([1-9][0-9]*)$/.exec(key)?.[1] ?? NaN);
const jobIdOf = (ref: string): number => (/^[1-9][0-9]*$/.test(ref) ? Number(ref) : NaN);
/** 작업 행 → 실행 계정. 공용 구독 표시는 행 밖 칸이라 부르는 쪽이 준다. */
export const accountOfJob = (j: Pick<AgentJobRow, "account_kind" | "account_member">, sharedSeat: boolean): RunAccountRef =>
  j.account_kind === "api_key" || !j.account_member ? { kind: "workspace_key", provider: "anthropic" } : { kind: sharedSeat ? "service_seat" : "member", provider: "anthropic", memberId: j.account_member };

/** 실패 글(작업 행의 오류 + 하네스의 마지막 말). */
export const failureText = (j: Pick<AgentJobRow, "error" | "result">): string => {
  const r = j.result as { text?: unknown; is_error?: unknown } | null;
  return [r?.is_error === true ? String(r.text ?? "") : "", j.error ?? ""].filter(Boolean).join("\n");
};

/** 끝난 작업 → 구간의 끝. 문장은 맡긴 사람에게 보인다 — 하네스 · 컨테이너의 말은 싣지 않는다. */
export function outcomeOfJob(j: Pick<AgentJobRow, "status" | "error" | "result" | "ended_at" | "account_kind" | "account_member">): SegmentOutcome {
  const r = j.result as { text?: unknown; answers?: unknown } | null, answers = Array.isArray(r?.answers) ? { answers: r.answers.map(String) } : {};
  if (j.status === "done") return { status: "done", text: String(r?.text ?? ""), ...answers };
  if (j.status === "canceled") return { status: "cancelled", reason: j.error?.replace(/^더 돌릴 수 없게 돼 멈췄습니다 — /, "") ?? null };
  const fail = (code: string, message: string): SegmentOutcome => ({ status: "failed", code, message });
  if (j.status === "timeout") return fail("timeout", "정해진 시간 안에 끝내지 못해 멈췄어요. 일을 나눠서 다시 맡겨 주세요.");
  const text = failureText(j), trouble = troubleOf(text, j.ended_at ? +new Date(j.ended_at) : Date.now());
  const seat = trouble && j.account_kind === "subscription" && j.account_member ? { seat: j.account_member, ...answers } : {};
  if (trouble?.kind === "limit" || /오늘 토큰 상한/.test(text)) return { ...fail("limit_reached", "이 에이전트가 쓰는 계정의 사용 한도가 찼어요. 한도가 풀린 뒤 다시 맡겨 주세요."), ...seat };
  if (trouble?.kind === "login") return { ...fail("login_required", j.account_kind === "api_key" ? "이 에이전트가 쓰는 API 키가 맞지 않아요. 관리자가 키를 다시 등록해야 이어 갈 수 있어요." : "이 에이전트가 쓰는 계정의 로그인이 만료됐어요. 다시 로그인해야 이어 갈 수 있어요."), ...seat };
  if (text.includes(NODE_OFF) || text.includes(NODE_OLD)) return fail("executor_off", text.includes(NODE_OLD) ? "이 에이전트가 도는 컴퓨터의 라이블리를 새 판으로 올려야 해요. 올린 뒤 다시 맡겨 주세요." : "이 에이전트가 도는 컴퓨터가 꺼져 있어 시작하지 못했어요. 켜진 뒤 다시 맡겨 주세요.");
  if (/응답하지 않았습니다/.test(text)) return fail("executor_lost", "실행하던 컴퓨터와 연결이 끊겨 결과를 확인하지 못했어요. 어디까지 됐는지 확인한 뒤 다시 맡겨 주세요.");
  if (/자리가 .*나지 않았습니다|시작하지 못했습니다/.test(text)) return fail("start_failed", "지금은 시작하지 못했어요. 잠시 뒤 다시 맡겨 주세요.");
  return fail("job_failed", "일을 마치지 못했어요. 다시 맡겨 주세요.");
}

export function jobExecutor(d: JobExecutorDeps): SegmentExecutor {
  const stop = async (id: number, why: string): Promise<void> => { if (Number.isSafeInteger(id)) await stopAgentJob(id, why, await d.jobs()); };
  return {
    name: "job",
    can: { liveInput: true },
    async resumable(ref) {
      const jobs = await d.jobs();
      const j = await jobs.store.getAgentJob(jobIdOf(ref));
      return !!j?.conversation_id && (await jobs.store.agentJobTranscriptConv(j.id)) === j.conversation_id;
    },
    async start(s: SegmentStart) {
      const segment = segmentIdOf(s.key);
      const had = await d.jobOfSegment(segment);
      if (had !== null) return { ref: String(had) };
      const jobs = await d.jobs();
      if (!(await jobs.available())) throw new SegmentStartError("이 워크스페이스에는 에이전트를 띄울 자리가 없어요.", false, "executor_off");
      const own = s.account.kind === "workspace_key" ? null : s.account.memberId;
      if (own) {
        const lease = await d.leaseState(own);
        if (lease === "pending") throw new SegmentStartError("지정한 계정의 로그인을 갱신하는 중", true, "login_required", own);
        if (lease === "none") throw new SegmentStartError("이 에이전트에 지정한 계정의 로그인이 없거나 만료됐어요.", false, "login_required", own);
      }
      const prev = s.resumeRef ? await jobs.store.getAgentJob(jobIdOf(s.resumeRef)) : null;
      const p = await jobs.policy(), setup = s.policy.setup ?? PLAIN_SETUP, use = modelOf(setup.model, setup.effort);
      //  다른 컴퓨터에서 도는 것은 셸을 쓰는 실행뿐이다 — 라이블리 도구만 쓰는 실행은 어디서 돌아도 같아 이 배포의 자리에서 돈다.
      const node = setup.builtin ? setup.node : null, no = node ? await d.nodeCheck(node, { sponsor: s.policy.agent.sponsor, account: s.account }) : null;
      if (no) throw new SegmentStartError(no.why, no.transient, "executor_off", null, s.requester.trigger === "schedule" ? NODE_WAIT_ATTEMPTS : null);
      const home = setup.builtin && setup.home !== "fresh" && (node || jobs.agentHomes === true) ? agentHomeName(s.policy.agent.key, setup.home === "conversation" ? s.conversationId : null) : null;
      try {
        const put = (home: string | null): Promise<AgentJobRow> => enqueueAgentJob({
          requester: actorKey(s.requester.actor), accountKind: own ? "subscription" : "api_key", accountMember: own, appId: d.appId, projectId: null, cwd: home ? (node ? JOB_DIR_PLACEHOLDER : d.workDirOf(home)) : appFolderCwd(d.appId), harness: "claude",
          model: use.model, label: (s.title ?? `대화 실행 ${s.runId}`).slice(0, LABEL_MAX), prompt: s.prompt, resumeConversation: prev?.conversation_id ?? null, resumeJobId: prev?.id ?? null, timeoutSec: timeoutSecOf(s.timeoutMin, p),
          homeless: !home, agentHome: home, nodeId: node, sharedSeat: s.account.kind === "service_seat", appServerOwn: false, appInstructions: s.policy.instructions, mcpOnly: !setup.builtin, toolAllowlist: s.policy.tools, effort: use.effort,
          recordAgent: s.policy.agent.key, runSegment: segment,
        }, p, jobs);
        //  이관 전(새 게이트웨이가 먼저 뜬 몇 분)에는 홈 칸이 없다 — 그동안은 이 구간만의 빈 홈에서 돈다. 정한 컴퓨터가 있으면 다른 곳에서 돌리지 않고 기다린다.
        const row = await put(home).catch((e) => { if (home && !node && (e as { code?: string })?.code === "42703") return put(null); throw e; });
        return { ref: String(row.id) };
      } catch (e) {
        //  같은 구간을 다른 쪽이 먼저 띄웠다 — 그 작업을 쓴다.
        if ((e as { code?: string })?.code === "23505") { const now = await d.jobOfSegment(segment); if (now !== null) return { ref: String(now) }; }
        if (e instanceof HttpError && e.status === 429) throw new SegmentStartError("대기열이 찼다", true, "start_failed");
        throw e;
      }
    },
    async look(ref) {
      const jobs = await d.jobs(), j = await jobs.store.getAgentJob(jobIdOf(ref));
      if (!j) return { state: "gone" };
      if (!isEnded(j.status)) return { state: "running" };
      const o = outcomeOfJob(j);
      if (o.status === "failed" && o.seat) o.touched = usedTools(j, await jobs.store.agentJobSteps(j.id));
      return { state: "ended", outcome: o };
    },
    cancel: (ref, why) => stop(jobIdOf(ref), why),
    async abandon(key) { const id = await d.jobOfSegment(segmentIdOf(key)); if (id !== null) await stop(id, "시작하지 못해 거뒀어요."); },
  };
}
