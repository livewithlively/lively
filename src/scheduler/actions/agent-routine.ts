// 에이전트의 리듬(#5827) — 에이전트 기록의 agent.routines 한 줄을 정한 때에 그 에이전트의 실행으로 돌린다(정기 작업 하나).
//  행은 에이전트 변경안의 반영만 만든다(v6/record/agent-run.syncRoutineCrons — id agent:<key>:<리듬>). 일반 크론 도구(cron_set)는 이 액션을 받지 않고
//   콜론 id 도 받지 않는다(capabilities/cron.ts) — 그래서 id 가 params 의 에이전트 · 리듬과 같아야 돈다(app-server-job 의 앵커와 같은 방식).
//  실행은 대화와 같은 길이다(#6667 agent-runtime startWork) — 신원은 그 에이전트의 구성원, 계정은 그 에이전트에 지정한 것, 할 일 · 제한 시간은 설정에 적힌 것이다.
//  돌리지 않음(skipped)과 고장(error)을 가른다 — 스위치 꺼짐 · 멈춘 에이전트 · 앞 실행이 아직 도는 중 · 쓸 수 없는 계정은 사람이 고칠 일이라 고장으로 세지 않는다
//   (연속 고장은 브레이커가 잡을 끈다 — 고친 뒤 사람이 다시 켜야 하는 일을 만들지 않게).
import { dataStores } from "../../db/data-stores.js";
import type { CronJob } from "../registry.js";

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** 에이전트 변경안이 깐 잡인가(머리말) — 아니면 까닭. */
export function routineJobError(job: Pick<CronJob, "id">, params: Record<string, unknown>): string | null {
  const agent = str(params.agent_key), routine = str(params.routine);
  if (!agent || !routine) return "params 에 agent_key · routine 이 없습니다 — 에이전트의 리듬이 깐 잡이 아닙니다";
  if (job.id !== `agent:${agent}:${routine}`) return `에이전트의 리듬이 깐 잡이 아닙니다(잡 id ${job.id}) — agent_routine 은 「에이전트」 화면의 리듬 설정으로만 만들어집니다`;
  return null;
}

export async function runAgentRoutine(params: Record<string, unknown>, job: CronJob): Promise<{ status: string; summary: unknown }> {
  const bad = routineJobError(job, params);
  if (bad) return { status: "error", summary: bad };
  const agentKey = str(params.agent_key), routine = str(params.routine);
  const { itemsPool } = await import("../../db/client.js");
  //  정해 둔 때가 없는 리듬(바깥 앱 신호 · 깨우기로만 도는)이나 없어진 리듬의 정기 행은 돌리지 않고 끈다 — 빈 cron 을 간격(10분)으로 읽는 옛 행이 하루 종일 깨우지 않게.
  const a = (await itemsPool.query(`SELECT to_jsonb(a)->'routines' AS routines FROM agent a WHERE key = $1`, [agentKey]).catch((e) => { if ((e as { code?: string })?.code === "42P01") return { rows: [] }; throw e; })).rows[0] as { routines: unknown } | undefined;
  if (!a) return { status: "skipped", summary: `에이전트 '${agentKey}' 가 없습니다` };
  const rt = Array.isArray(a.routines) ? (a.routines as Array<{ key?: unknown; cron?: unknown; asked_by?: unknown }>).find((x) => x?.key === routine) : undefined;
  if (!rt || !String(rt.cron ?? "").trim()) {
    // 같은 이름의 예약을 새로 만든 경우에는 이전 차례가 새 행을 끄지 않는다.
    const disabled = await dataStores.agents(itemsPool).query(
      `UPDATE org_cron c SET enabled=false WHERE id=$1 AND action='agent_routine'
         AND params->>'agent_key'=$2 AND params->>'routine'=$3
         AND ($4::int IS NULL OR c.version=$4) AND ($5::text IS NULL OR c.claim_id::text=$5 AND c.claim_until>clock_timestamp())
         AND NOT EXISTS (SELECT FROM agent a, jsonb_array_elements(a.routines) r
                         WHERE a.key=$2 AND r->>'key'=$3 AND btrim(r->>'cron')<>'')`,
      [job.id, agentKey, routine, job.version ?? null, job.claimToken ?? null]);
    if (!disabled.rowCount) return { status: "skipped", summary: "예약이 변경되어 실행하지 않았습니다." };
    return { status: "skipped", summary: `리듬 '${routine}' 은 ${rt ? "정해 둔 때가 없는(바깥 앱 신호로만 도는)" : "없어진"} 리듬이라 정기로 돌리지 않는다 — 이 정기 행을 껐다` };
  }
  const scheduleClaim = job.claimToken && job.version !== undefined && job.cron_expr
    ? { version: job.version, cron: job.cron_expr, token: job.claimToken } : undefined;
  if (job.claimToken && !scheduleClaim) return { status: "skipped", summary: "점유한 예약 정보를 확인하지 못했습니다." };
  //  개인 계정을 지정한 에이전트는 그 계정의 주인이 만든 정기 업무만 돈다 — 마지막으로 고친 사람이 지금 모양을 만든 사람이다.
  const row = (await itemsPool.query(`SELECT COALESCE(updated_by, created_by) AS by FROM org_cron WHERE id = $1`, [job.id])).rows[0] as { by?: string | null } | undefined;
  //  에이전트가 낸 변경(agent:<key>)은 사람이 확정해 이 행이 됐다. 만든 «사람» 은 없다 — 그 에이전트 자신의 리듬이다(policy.mayAsk). 그대로 넘기면 그런 구성원이 없다고 매번 거절된다.
  const createdBy = row?.by && !row.by.startsWith("agent:") ? row.by : null;
  try {
    const { startAgentWork } = await import("../../agent-runtime/work.js");
    //  이 차례의 번호 — 앞 차례의 시각이다(엔진은 이 차례를 마친 뒤에 새 시각을 적는다). 배포 중에 두 게이트웨이가 같은 차례를 함께 불러도 한 번만 시작한다.
    const out = await startAgentWork({ agentKey, routine, scheduleClaim, trigger: "schedule", createdBy, asker: str(rt.asked_by) || null, eventId: `cron:${job.id}:${job.last_run_at ? +new Date(job.last_run_at) : "first"}` });
    if (out.status === "accepted") return { status: "ok", summary: { run: `conversation:${out.runId}`, agent: agentKey, routine } };
    if (out.status === "duplicate") return { status: "ok", summary: { run: out.runId ? `conversation:${out.runId}` : null, agent: agentKey, routine, note: "이 차례는 이미 시작했습니다" } };
    if (out.status === "busy") return { status: "skipped", summary: { reason: "앞 실행이 아직 끝나지 않았습니다", run: `conversation:${out.runId}`, agent: agentKey, routine } };
    //  아직 준비가 안 됐다(배포 중 — 이관 전 · 모듈을 꽂기 전) — 이 차례를 쓴 것으로 치지 않는다. 다음 틱이 같은 차례를 다시 본다(엔진의 deferred). 하루 한 번 도는 업무가 배포에 걸려 그날을 거르지 않게.
    if (out.status === "refused" && out.code === "policy_unavailable") return { status: "deferred", summary: { reason: out.message, agent: agentKey, routine } };
    //  부르는 쪽이 틀린 것은 고장이다 — 건너뜀으로 적으면 아무도 모른 채 영영 돌지 않는다(연속 고장은 브레이커가 끄고 알린다).
    if (out.status === "refused" && (out.code === "bad_input" || out.code === "wrong_workspace")) return { status: "error", summary: { reason: out.message, agent: agentKey, routine } };
    return { status: "skipped", summary: { reason: `실행을 시작하지 않았습니다: ${"message" in out ? out.message : out.status}`, agent: agentKey, routine } };
  } catch (e) {
    return { status: "error", summary: { reason: `실행을 시작하지 못했습니다: ${(e as Error)?.message ?? String(e)}`, agent: agentKey, routine } };
  }
}
