// 앱이 이름으로 부른 에이전트 · 옛 다리가 넘긴 글의 실행(#6667) — 번호 · 보기 · 기다리기 · 취소는 앱 AI 실행(org_app_ai_run)의 것이고, 실제 일은 대화 실행 코어(agent-runtime)가 한다.
//  행은 그 실행을 가리키는 손잡이다(executor 'agent' · agent_run). 에이전트의 지시 · 도구 · 계정 · 폴더 · 누가 맡길 수 있나는 코어의 정책 하나로 정한다 — 여기서 다시 판정하지 않는다.
//  부르는 자리는 둘이다: 앱의 토큰으로 온 agent_key(service.submitRun) · 옛 다리(org/bridge/agent — 그 다리가 메신저 모듈로 옮겨 갈 때까지).
//  되물을 자리가 없는 일이다: 에이전트가 사람에게 물으려 하면 «물을 사람이 없다» 는 답을 받는다(runtime.askChoice).
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import type { AttachmentRef, Audience, ContextLine, RefusalCode, Requester, WorkRequest, WorkResult } from "../agent-runtime/contract.js";
import type { WorkLook } from "../agent-runtime/work.js";
import { isEndedRun, judgeOutput, retryInstruction, schemaInstruction } from "./plan.js";
import type * as Store from "./store.js";
import type { AiRunRow } from "./store.js";

export interface AgentHandleDeps {
  store: Pick<typeof Store, "insertAiRun" | "getAiRun" | "markAiRunRunning" | "finishAiRun" | "aiRunAgentRun" | "aiRunOfAgentRun" | "setAiRunAgentRun">;
  now(): number;
  agentWork: {
    start(w: Omit<WorkRequest, "v" | "workspaceId">): Promise<WorkResult>;
    look(runId: number): Promise<WorkLook | null>;
    again(runId: number, o: { eventId: string; text: string; context: ContextLine[] }): Promise<WorkResult>;
    stop(runId: number): Promise<void>;
  };
}
export interface AgentAsk {
  /** 손잡이의 앱 — 앱이 부르면 그 앱, 다리면 「에이전트」 앱. */
  appId: string; requester: string; requesterKind: "member" | "app_server"; source: string | null; label: string | null;
  agentKey: string; routine: string | null;
  /** 맡긴 쪽(서버가 확인한 것). */
  who: Requester; text: string; context?: ContextLine[]; attachments?: AttachmentRef[];
  handed: { audience: Audience; how: string };
  system?: string | null; schema?: Record<string, unknown> | null;
}

const STATUS: Readonly<Record<RefusalCode, number>> = {
  bad_input: 400, wrong_workspace: 400, off: 404, no_such_run: 404, not_requester: 403, not_allowed: 403, policy_denied: 409, account_unavailable: 409, limit: 429, policy_unavailable: 503,
};
/** 손잡이만 남고 일이 붙지 못한 것으로 보기까지 — 접수하던 게이트웨이가 꺼졌다. */
const ORPHAN_MS = 5 * 60_000;
const numOf = (ref: string): number => Number(/^r([1-9][0-9]*)$/.exec(ref)?.[1] ?? NaN);
/** 새 칸 · 새 값이 아직 없는 DB(배포 중) — 이관이 맨 끝에 돈다. */
const rolling = (e: unknown): boolean => ["42703", "23514", "42P01"].includes((e as { code?: string })?.code ?? "");
const NOT_YET = "에이전트의 실행을 받을 준비가 아직 안 됐습니다(배포 중). 잠시 뒤 다시 보내세요";

/** 에이전트에게 맡긴다 — 손잡이 행을 돌려준다. 받지 않으면 손잡이를 실패로 닫고 까닭을 던진다. */
export async function askAgent(a: AgentAsk, d: AgentHandleDeps): Promise<AiRunRow> {
  const row = await d.store.insertAiRun({
    appId: a.appId, requester: a.requester, requesterKind: a.requesterKind, source: a.source, jobName: a.routine, kind: "agent", accountKind: "api_key", accountMember: null, executor: "agent", model: null, label: a.label,
    prompt: a.text, systemPrompt: a.system ?? null, schema: a.schema ?? null, status: "queued", sharedSeat: false, recordAgent: a.agentKey,
  }).catch((e) => { if (rolling(e)) throw new HttpError(503, NOT_YET, { body: { code: "policy_unavailable" } }); throw e; });
  let got: WorkResult;
  try {
    const text = [a.system ? `[앱이 정한 지시]\n${a.system}\n` : "", a.text, a.schema ? schemaInstruction(a.schema) : ""].filter(Boolean).join("\n");
    got = await d.agentWork.start({ eventId: `app-run:${row.id}`, agentKey: a.agentKey, routine: a.routine, requester: a.who, text, ...(a.context?.length ? { context: a.context } : {}), ...(a.attachments?.length ? { attachments: a.attachments } : {}), reply: null, handed: a.handed });
  } catch (e) {
    await d.store.finishAiRun(row.id, { status: "failed", result: null, error: "에이전트에게 맡기지 못했습니다" }).catch(() => null);
    throw e;
  }
  const ref = "runId" in got && got.runId && (got.status === "accepted" || got.status === "duplicate") ? numOf(got.runId) : NaN;
  if (Number.isSafeInteger(ref)) {
    if (!(await d.store.setAiRunAgentRun(row.id, ref, null))) {
      //  맡기는 사이에 취소됐거나 닫혔다 — 가리키는 번호 없이 도는 일이 남지 않게 방금 맡긴 것을 거둔다.
      await d.agentWork.stop(ref).catch((e) => logger.warn({ run: row.id, conversationRun: ref, err: (e as Error)?.message }, "[ai-run] 취소된 부탁의 일을 멈추지 못했다"));
      return (await d.store.getAiRun(row.id)) ?? row;
    }
    logger.info({ run: row.id, app: a.appId, agent: a.agentKey, conversationRun: ref, trigger: a.who.trigger }, "[ai-run] 에이전트에게 맡겼다");
    //  번호를 적기 전에 이미 끝났을 수 있다(그때의 알림은 손잡이를 못 찾아 버려졌다) — 한 번 맞춰 본다.
    return (await syncAgentRun((await d.store.getAiRun(row.id)) ?? row, d).catch(() => null)) ?? row;
  }
  const no = got.status === "refused" ? { status: STATUS[got.code], code: got.code as string, message: got.message }
    : got.status === "busy" ? { status: 409, code: "busy", message: `그 업무의 앞 실행(${got.runId})이 아직 끝나지 않았습니다. 끝난 뒤 다시 보내세요` } : { status: 500, code: "unknown", message: "에이전트에게 맡기지 못했습니다" };
  await d.store.finishAiRun(row.id, { status: "failed", result: null, error: no.message }).catch(() => null);
  const accountIssue = got.status === "refused" && got.accountIssue;
  throw new HttpError(no.status, no.message, { body: { code: no.code, run_id: row.id,
    ...(accountIssue ? { accountIssue } : {}) } });
}

/** 손잡이를 실제 실행에 맞춘다 — 몇 번 불러도 같다(끝내기는 조건부 쓰기). 결과 형식이 어긋나면 앞 답과 까닭을 실어 한 번만 다시 맡긴다(cancelled — 취소하는 중이면 다시 맡기지 않고 취소로 닫는다). */
export async function syncAgentRun(run: AiRunRow, d: AgentHandleDeps, o: { cancelled?: boolean } = {}): Promise<AiRunRow | null> {
  if (isEndedRun(run.status)) return run;
  const ref = await d.store.aiRunAgentRun(run.id), fail = (error: string, result: Record<string, unknown> | null = null): Promise<AiRunRow | null> => d.store.finishAiRun(run.id, { status: "failed", result, error });
  if (ref === null) return d.now() - +new Date(run.created_at) > ORPHAN_MS ? fail("에이전트에게 맡기지 못했습니다. 다시 보내세요") : run;
  const now = await d.agentWork.look(ref);
  if (!now) return fail("에이전트의 실행 기록이 없습니다");
  if (now.state === "queued") return run;
  if (now.state === "running") { if (run.status === "queued") await d.store.markAiRunRunning(run.id); return d.store.getAiRun(run.id); }
  const text = now.text ?? "", tokens = { inputTokens: now.usage?.input_tokens ?? null, outputTokens: now.usage?.output_tokens ?? null };
  const result = { text, model: now.model, usage: now.usage, cost_usd: now.costUsd, duration_ms: now.durationMs, retries: run.retries, truncated: false };
  if (now.state !== "done") return d.store.finishAiRun(run.id, { status: now.state, result: text ? result : null, error: now.error ?? (now.state === "canceled" ? "취소했습니다" : "에이전트가 끝내지 못했습니다"), ...tokens });
  const judged = judgeOutput(text, run.schema);
  if (judged.ok) return d.store.finishAiRun(run.id, { status: "done", result: { ...result, ...(judged.json !== undefined ? { json: judged.json } : {}) }, error: null, ...tokens });
  //  취소는 다른 프로세스가 받았을 수도 있다 — 코어에 적힌 것도 본다.
  if (o.cancelled || now.cancelRequested) return d.store.finishAiRun(run.id, { status: "canceled", result, error: "취소했습니다", ...tokens });
  if (run.schema && run.retries === 0) {
    const again = await d.agentWork.again(ref, { eventId: `app-run:${run.id}:again`, text: retryInstruction(judged.errors, run.schema), context: [{ who: "앞 답", standing: "self", text }] }).catch((e) => { logger.warn({ run: run.id, err: (e as Error)?.message }, "[ai-run] 형식에 맞게 다시 맡기지 못했다"); return null; });
    const next = again && "runId" in again && again.runId ? numOf(again.runId) : NaN;
    //  두 프로세스가 함께 봐도 같은 번호로 맡겨 한 번이고, 갈아 끼우는 것도 한 번이다. 그 사이 취소됐으면 방금 맡긴 것을 거둔다.
    if (Number.isSafeInteger(next)) { if (!(await d.store.setAiRunAgentRun(run.id, next, ref)) && isEndedRun((await d.store.getAiRun(run.id))?.status ?? "")) await d.agentWork.stop(next); return d.store.getAiRun(run.id); }
  }
  return fail(`답이 결과 형식에 맞지 않습니다(${judged.errors.slice(0, 3).join(" · ")}) — 원문은 result.text 에`, result);
}

/** 그 실행이 끝났다(코어가 알린다) — 손잡이가 있으면 곧바로 맞춘다. 던지지 않는다(정비가 다시 본다). */
export async function onAgentRunEnded(runId: string, d: AgentHandleDeps): Promise<void> {
  try { const run = await d.store.aiRunOfAgentRun(numOf(runId)); if (run) await syncAgentRun(run, d); }
  catch (e) { logger.warn({ conversationRun: runId, err: (e as Error)?.message }, "[ai-run] 에이전트의 끝을 반영하지 못했다(정비가 다시 본다)"); }
}

/**
 * 취소 — 누가 취소할 수 있는지는 부르는 쪽(service.cancelRunFor)이 봤다. 도는 일은 멈춘 뒤에 끝난다.
 *  «형식에 맞게 다시» 와 겹칠 수 있다(다른 프로세스가 앞 일의 끝을 보고 새 일을 맡긴다) — 가리키는 번호가 그 사이 바뀌었으면 그것도 멈춘다.
 */
export async function cancelAgentRun(run: AiRunRow, d: AgentHandleDeps): Promise<AiRunRow | null> {
  const stopped = new Set<number>();
  const stopAll = async (): Promise<boolean> => {
    for (;;) { const ref = await d.store.aiRunAgentRun(run.id); if (ref === null) return false; if (stopped.has(ref)) return true; stopped.add(ref); await d.agentWork.stop(ref); }
  };
  if (!(await stopAll())) return d.store.finishAiRun(run.id, { status: "canceled", result: null, error: "취소했습니다" });
  const after = await syncAgentRun((await d.store.getAiRun(run.id)) ?? run, d, { cancelled: true });
  await stopAll();
  return after;
}
