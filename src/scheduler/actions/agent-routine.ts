// 에이전트의 리듬(#5827) — 에이전트 기록의 agent.routines 한 줄을 정한 때에 그 에이전트의 실행으로 돌린다(정기 작업 하나).
//  행은 에이전트 변경안의 반영만 만든다(v6/record/agent-run.syncRoutineCrons — id agent:<key>:<리듬>). 일반 크론 도구(cron_set)는 이 액션을 받지 않고
//   콜론 id 도 받지 않는다(capabilities/cron.ts) — 그래서 ① id 가 params 의 에이전트 · 리듬과 같아야 돈다(app-server-job 의 앵커와 같은 방식).
//  누구로 도나: 그 에이전트의 책임자(sponsor) — 실행은 책임자 ∩ 그 앱의 동의 ∩ 그 에이전트의 손발이고, 사람 홈 없는 자리 · 워크스페이스 API 키다(ai-runs submitRun).
//  돌리지 않음(skipped)과 고장(error)을 가른다 — 스위치 꺼짐 · 멈춘 에이전트 · 앞 실행이 아직 도는 중 · 동의 없음 · 하루 상한은 사람이 고칠 일이라 고장으로 세지 않는다
//   (연속 고장은 브레이커가 잡을 끈다 — 고친 뒤 사람이 다시 켜야 하는 일을 만들지 않게).
import type { CronJob } from "../registry.js";
import { grantsField, effectiveScopes } from "../../auth/permissions.js";
import type { LivelyUser } from "../../context.js";

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** 에이전트 변경안이 깐 잡인가(머리말 ①) — 아니면 까닭. */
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
  const [{ itemsPool }, { agentRecordEnabled }, { getMember }, { runHostOf }] = await Promise.all([
    import("../../db/client.js"), import("../../v6/record/enabled.js"), import("../../org/store/members.js"), import("../../v6/record/agent-run.js"),
  ]);
  if (!(await agentRecordEnabled())) return { status: "skipped", summary: "이 워크스페이스에는 에이전트 기록이 켜져 있지 않습니다" };
  const a = (await itemsPool.query(`SELECT key, stage, app_id, sponsor_member FROM agent WHERE key = $1`, [agentKey])).rows[0] as
    { key: string; stage: string; app_id: string | null; sponsor_member: string } | undefined;
  if (!a) return { status: "skipped", summary: `에이전트 '${agentKey}' 가 없습니다` };
  if (a.stage === "paused" || a.stage === "retired") return { status: "skipped", summary: `에이전트 '${agentKey}' 는 ${a.stage === "paused" ? "멈춤" : "물러남"} 상태입니다` };
  //  같은 에이전트 · 같은 리듬의 앞 실행이 아직 줄에 있거나 돌고 있으면 건너뛴다(앞 실행이 길어져 쌓이지 않게).
  //   에이전트까지 본다 — 앱을 정하지 않은 에이전트는 기본 앱을 함께 쓰고 리듬 key(r1 …)가 겹친다(격리 리뷰 2026-12-01 막을 것 1).
  //   읽기가 깨지면 던진다(엔진이 고장으로 센다) — «도는 것 없음» 으로 접으면 같은 리듬이 겹쳐 돈다. 칸이 아직 없는 롤 창(42703)만 에이전트 없이 본다.
  const host = runHostOf(a);
  const OPEN = `SELECT id FROM org_app_ai_run WHERE app_id = $1 AND job_name = $2 AND status IN ('queued','running') AND source = 'schedule'`;
  let open: { id?: string | number } | undefined;
  try {
    open = (await itemsPool.query(`${OPEN} AND record_agent = $3 ORDER BY id DESC LIMIT 1`, [host, routine, agentKey])).rows[0];
  } catch (e) {
    if ((e as { code?: string })?.code !== "42703") throw e;
    open = (await itemsPool.query(`${OPEN} ORDER BY id DESC LIMIT 1`, [host, routine])).rows[0];
  }
  if (open?.id != null) return { status: "skipped", summary: { reason: `앞 실행(#${open.id})이 아직 끝나지 않았습니다`, run: Number(open.id) } };
  const m = await getMember(a.sponsor_member);
  if (!m || m.state !== "active") return { status: "skipped", summary: `책임자 '${a.sponsor_member}' 가 활성 구성원이 아닙니다 — 책임자를 바꿉니다` };
  const user: LivelyUser = { userId: m.id, email: m.email ?? "", scopes: effectiveScopes(m), ...grantsField(m), projects: ["*"] };
  try {
    const [{ submitRun }, { liveAiRunDeps }] = await Promise.all([import("../../ai-runs/service.js"), import("../../ai-runs/live.js")]);
    const out = await submitRun({ app_id: host, agent_key: agentKey, routine, prompt: "리듬에 따라 깨어났다. 이번 실행의 할 일을 한다." },
      user, { source: "schedule", agentTrigger: "schedule" }, await liveAiRunDeps());
    return { status: "ok", summary: { run: out.id ?? null, agent: agentKey, routine, run_as: m.id } };
  } catch (e) {
    const status = (e as { status?: number })?.status;
    const reason = (e as Error)?.message ?? String(e);
    if (status === 403 || status === 404 || status === 409 || status === 429 || status === 501 || status === 503) {
      return { status: "skipped", summary: { reason: `실행을 시작하지 않았습니다(${status}): ${reason}`, agent: agentKey, routine } };
    }
    return { status: "error", summary: { reason: `실행을 시작하지 못했습니다(${status ?? "?"}): ${reason}`, agent: agentKey, routine } };
  }
}
