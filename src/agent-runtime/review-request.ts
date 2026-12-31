// 과업과 지식의 검토를 구성원이 담당에게 맡기고 답을 받는다. 접수와 시작은 앱의 요청과 같은 대기열에서 한다.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { itemsPool } from "../db/client.js";
import { HttpError } from "../http-error.js";
import { logger } from "../log.js";
import { cancelQueued, requestFrom, takersFor, type Queued, type Taker } from "./event-queue.js";
import { inId } from "./plan.js";
import type { Signal } from "./work-trigger.js";

/** 어느 앱의 무엇을 검토하는가. 필드는 그 과업이나 지식의 번호 하나다. */
export interface Review { app: string; name: string; fields: Signal["fields"] }
export type ReviewState = "waiting" | "running" | "asking" | "done" | "failed" | "canceled";
export interface ReviewRequest {
  id: string; agent: string; name: string; duty: string; state: ReviewState; requested_at: Date; ended_at: Date | null;
  /** 끝난 요청의 답. 보여 줄 수 없는 답이면 비우고 note에 까닭을 적는다. */
  result: string | null; note: string | null;
}
/** 맡길 담당과 업무. 비우면 하나뿐일 때 그것으로 정한다. */
type Choice = { agent?: string; duty?: string };

const signalOf = ({ name, fields }: Review, event_id = "review:look"): Signal => ({ kind: "request", name, fields, event_id });
const STOPPED: Record<string, string> = {
  sender: "요청을 취소했습니다.",
  expired: "담당이 제시간에 시작하지 못해 취소됐습니다. 다시 요청해 주세요.",
  changed: "담당의 업무나 호출 규칙이 바뀌어 취소됐습니다. 다시 요청해 주세요.",
  removed: "담당이 이 업무를 더 맡지 않아 취소됐습니다.",
  window: "담당의 업무 시간이 아니어서 취소됐습니다.",
  prerequisite: "먼저 끝나야 하는 업무를 마치지 못해 취소됐습니다.",
  access: "담당이나 요청한 사람이 볼 수 없는 자료가 되어 취소됐습니다.",
  busy: "담당이 같은 업무를 처리하고 있어 시작하지 못했습니다. 잠시 뒤 다시 요청해 주세요.",
  limit: "담당의 실행 한도에 도달해 시작하지 못했습니다. 잠시 뒤 다시 요청해 주세요.",
  account_unavailable: "담당이 사용할 AI 계정이 없거나 사용 한도에 도달해 시작하지 못했습니다. 에이전트 화면에서 계정을 확인해 주세요.",
};
const RUN_VIEW: Record<string, ReviewState> = {
  queued: "waiting", starting: "running", running: "running", resuming: "running", waiting: "asking", done: "done", failed: "failed", cancelled: "canceled",
};

export const reviewersFor = (sender: string, review: Review): Promise<Taker[]> => takersFor(review.app, sender, signalOf(review));

/** 이 사람이 같은 대상에 맡긴 마지막 요청. 답은 그 사람이 받아도 되는 것만 싣는다. */
export async function lastReview(sender: string, { app, name, fields }: Review, to: Choice = {}): Promise<ReviewRequest | null> {
  const row = (await itemsPool.query<Queued & { name: string; created_at: Date; updated_at: Date }>(`SELECT q.*,COALESCE(a.name,q.agent_key) AS name
    FROM agent_event_queue q LEFT JOIN agent a ON a.key=q.agent_key AND a.tenant_id=q.tenant_id
    WHERE q.sender=$1 AND q.signal->>'kind'='request' AND to_jsonb(q)->'origin'->>'source'='person' AND q.app_id=$2 AND q.signal->>'name'=$3
      AND q.signal->'fields'=$4::jsonb AND ($5::text IS NULL OR q.agent_key=$5) AND ($6::text IS NULL OR q.duty_key=$6)
    ORDER BY q.created_at DESC,q.id DESC LIMIT 1`, [sender, app, name, JSON.stringify(fields), to.agent ?? null, to.duty ?? null])).rows[0];
  if (!row) return null;
  const seen = { id: row.id, agent: row.agent_key, name: row.name, duty: row.duty_key, requested_at: row.created_at };
  if (row.state === "canceled" || row.state === "failed") return { ...seen, state: row.state, ended_at: row.updated_at, result: null,
    note: STOPPED[row.reason ?? ""] ?? "담당의 업무를 시작하지 못했습니다. 에이전트 화면에서 업무 설정을 확인해 주세요." };
  const n = row.state === "accepted" ? inId("r", row.run_id) : null;
  const run = n == null ? null : (await itemsPool.query(`SELECT state,result_text,visible_to,audience,ended_at,requester->'actor'->>'memberId' AS member
    FROM org_agent_run WHERE id=$1 AND source_event=$2`, [n, row.id])).rows[0];
  if (!run) return { ...seen, state: "waiting", ended_at: null, result: null, note: null };
  const state = RUN_VIEW[run.state] ?? "running";
  const open = state === "done" && run.member === sender && isDeepStrictEqual(run.visible_to, run.audience);
  return { ...seen, state, ended_at: run.ended_at, result: open ? run.result_text : null,
    note: state === "failed" ? "담당이 검토를 마치지 못했습니다. 다시 요청해 주세요."
      : state === "canceled" ? "검토를 중지했습니다."
      : state === "done" && !open ? "답의 공개 범위가 달라 여기에 표시하지 않습니다." : null };
}
const pending = (state?: ReviewState): boolean => state === "waiting" || state === "running" || state === "asking";

/** 검토를 맡긴다. 같은 업무에 맡긴 요청이 끝나지 않았으면 새로 만들지 않는다. 동시에 두 번 눌러도 번호가 같아 한 건만 받는다. */
export async function requestReview(sender: string, review: Review, pick: Choice = {}) {
  const all = await reviewersFor(sender, review);
  const chosen = all.filter((r) => (!pick.agent || r.agent === pick.agent) && (!pick.duty || r.duty === pick.duty));
  if (!chosen.length) throw new HttpError(409, all.length ? "고른 담당은 이 검토를 맡을 수 없습니다. 다른 담당을 골라 주세요."
    : "이 검토를 맡을 담당이 없습니다. 에이전트 화면에서 담당의 업무와 호출 규칙을 확인해 주세요.");
  if (chosen.length > 1) throw new HttpError(409, "맡길 수 있는 업무가 여럿입니다. 담당과 업무를 골라 주세요.", { body: { choices: chosen } });
  const [to] = chosen, last = await lastReview(sender, review, to);
  if (last && pending(last.state)) return { id: last.id, replayed: true };
  const event_id = "review:" + createHash("sha256").update(JSON.stringify([sender, review.fields, to.agent, to.duty, last?.id ?? null])).digest("hex");
  const { ids, replayed } = await requestFrom(review.app, sender, signalOf(review, event_id), to);
  if (!ids.length) throw new HttpError(409, "같은 내용의 요청을 방금 받았습니다. 잠시 뒤 다시 요청해 주세요.");
  return { id: ids[0], replayed };
}

/** 아직 끝나지 않은 내 요청을 취소한다. */
export async function cancelReview(sender: string, review: Review, to: Choice = {}) {
  const last = await lastReview(sender, review, to);
  if (!last || !pending(last.state)) throw new HttpError(409, "취소할 요청이 없습니다.");
  const done = await cancelQueued((await itemsPool.query<Queued>("SELECT id,state,run_id FROM agent_event_queue WHERE id=$1 AND sender=$2", [last.id, sender])).rows[0]);
  if (done.cancellation === "refused") throw new HttpError(409, "검토를 멈추지 못했습니다. 잠시 뒤 다시 시도해 주세요.");
  return { id: done.id };
}

/** 맡긴 사람에게 알린다. 같은 끝을 다시 알려도 사건 번호가 같아 한 번만 남는다. */
async function tell(where: string, id: string | number, event: string, ending: (state: string) => string): Promise<void> {
  const row = (await itemsPool.query<{ sender: string; app: string; fields: Signal["fields"]; state: string; name: string }>(`
    SELECT q.sender,q.app_id AS app,q.signal->'fields' AS fields,COALESCE(r.state,q.state) AS state,COALESCE(a.name,q.agent_key) AS name
    FROM agent_event_queue q LEFT JOIN org_agent_run r ON r.source_event=q.id LEFT JOIN agent a ON a.key=q.agent_key AND a.tenant_id=q.tenant_id
    WHERE q.signal->>'kind'='request' AND to_jsonb(q)->'origin'->>'source'='person' AND ${where}`, [id])).rows[0];
  if (!row) return;
  const { canRequestProductReview } = await import("../apps/product-events.js");
  const { getNotifyPrefs } = await import("../v6/notify-pref-store.js");
  // 맡긴 뒤 볼 수 없게 된 과업과 지식은 있는지도 알리지 않는다.
  if (!(await getNotifyPrefs(row.sender)).session_done || !await canRequestProductReview(row.app, row.fields, row.sender)) return;
  const { josa } = await import("../v6/record/access-spec.js");
  const { notifyMember } = await import("../apps/notify.js");
  await notifyMember({ appId: "ai-session", memberId: row.sender, kind: "session", event_id: "review:" + event,
    title: `${row.name}${josa(row.name, "이", "가")} 검토를 ${ending(row.state)}`,
    href: row.app === "projects" ? "#/projects2/p/" + Number(row.fields.task_id) : "#/k/" + encodeURIComponent(String(row.fields.knowledge_id)) });
}

/** 끝난 검토를 알린다. */
export async function notifyReviewEnded(runId: string): Promise<void> {
  const id = inId("r", runId);
  if (id !== null) await tell("r.id=$1 AND r.state IN ('done','failed')", id, runId, (state) => state === "done" ? "마쳤습니다." : "마치지 못했습니다.");
}
/** 시작하지 못하고 끝난 요청을 알린다. 까닭은 과업과 지식의 검토 칸에 있다. 맡긴 사람이 취소한 것은 알리지 않는다. */
export const notifyReviewStopped = (id: string): Promise<void> =>
  tell("q.id=$1 AND q.state IN ('canceled','failed') AND q.reason IS DISTINCT FROM 'sender'", id, id, () => "시작하지 못했습니다.");
/** 담당이나 규칙을 바꾸는 저장이 확정된 뒤에 알린다. 저장이 되돌려졌으면 요청이 그대로 남아 있어 알리지 않는다. */
export function tellStoppedLater(ids: readonly string[]): void {
  setTimeout(() => void (async () => { for (const id of ids) await notifyReviewStopped(id); })()
    .catch((e) => logger.warn({ err: (e as Error).message }, "취소된 검토를 알리지 못했습니다.")), 2_000).unref();
}
