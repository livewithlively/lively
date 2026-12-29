// 로그인이 끊겨 멈춘 증류를, 라이블리 AI가 맡으면 다시 켠다(#6131). 10분 정비가 부른다.
//  AI 계정을 쓸 수 없게 되면 코어가 증류의 정기 작업이나 그 계정의 업무를 끈다(src/node/auth-failure-response.ts). 라이블리 AI는 그 계정을 쓰지 않으므로 끈 까닭이 사라진다.
//  정기 작업이 꺼져 있으면 기본값을 듣고 알리는 차례(pick.ts turnOf)도 오지 않는다. 여기서 대신 듣는다. 그러지 않으면 기본값이 바뀐 뒤에도 아무 말 없이 멈춰 있다.
//  사람이 끈 것, 거듭 실패해 멈춘 것, 담당 에이전트가 멈춰 쉬는 것은 그대로 둔다.
import { pausedAgent } from "../agent/in-charge.js";
import { audit, itemsPool, lively, withTx } from "../core.js";
import { bumpCoverageVersion } from "../distill/coverage-version.js";
import { dedicatedDistillerKeys, type DistillJobRow, pinnedTo, runBy } from "../distill/ensure-job.js";
import { byOf, choice, hear, RECENT_DAYS } from "./use.js";

/** 코어가 적는 까닭의 모양 — «위탁 #12 자격 실패: …». */
const LOGIN = "'위탁 #% 자격 실패:%'";
const JOB = `(NOT enabled AND auto_disabled_reason IS NOT NULL AND auto_disabled_reason LIKE ${LOGIN})`;
const DUTY = `(NOT enabled AND COALESCE(last_summary->'auto_disabled' = 'true'::jsonb AND last_summary->>'auto_disabled_reason' LIKE ${LOGIN}, false))`;
const JOBS = `FROM org_cron WHERE action = 'distill_sources_headless'`;

/** 멈춘 것이 없으면 조회 한 번이다. 다시 켜지 못해도 정비의 나머지는 돈다. */
export async function wake(): Promise<void> {
  try {
    if (!(await itemsPool.query(`SELECT 1 ${JOBS} AND ${JOB} UNION ALL SELECT 1 FROM org_distiller WHERE ${DUTY} LIMIT 1`)).rows.length) return;
    const c = await choice(), ours = (d: { id: unknown } | null): boolean => byOf(c, d && Number(d.id)) === "lively";
    if ((await hear(c))?.state !== "open" || await pausedAgent()) return;
    const agentsOn = await lively.agents.agentRecordEnabled();
    const woke = await withTx(async (tx) => {
      const duties = ((await tx.query(`SELECT id, key, enabled, ${DUTY} AND NOT ($1::boolean AND EXISTS (SELECT 1 FROM agent a WHERE a.key = d.agent_key AND a.stage = 'paused')) AS stopped FROM org_distiller d ORDER BY id FOR UPDATE OF d`, [agentsOn])).rows as Array<{ id: number; key: string; enabled: boolean; stopped: boolean }>)
        .filter((d) => d.enabled || (d.stopped && ours(d)));
      const jobs = (await tx.query(`SELECT id, enabled, params, ${JOB} AS stopped ${JOBS} ORDER BY id FOR UPDATE`)).rows as Array<DistillJobRow & { stopped: boolean }>;
      //  그 작업이 내는 배치가 모두 라이블리 AI의 몫일 때만 켠다. 하나라도 AI 계정으로 나가면 같은 계정으로 또 실패해, 끄고 켜기를 되풀이한다.
      const runs = (j: DistillJobRow): typeof duties => runBy(j, duties, dedicatedDistillerKeys(jobs));
      for (const j of jobs) if (j.stopped) j.enabled = (pinnedTo(j) ? runs(j).length > 0 : ours(null)) && runs(j).every(ours);
      const on = { org_cron: jobs.filter((j) => j.stopped && j.enabled).map((j) => j.id), org_distiller: duties.filter((d) => d.stopped && jobs.some((j) => j.enabled && runs(j).includes(d))).map((d) => String(d.id)) };
      await tx.query(`UPDATE org_cron SET enabled = true, fail_streak = 0, auto_disabled_at = NULL, auto_disabled_reason = NULL, updated_at = now() WHERE id = ANY($1::text[])`, [on.org_cron]);
      await tx.query(`UPDATE org_distiller SET enabled = true, updated_at = now(), last_summary = last_summary - 'auto_disabled' - 'auto_disabled_reason' WHERE id = ANY($1::int[])`, [on.org_distiller]);
      return Object.entries(on).flatMap(([table, ids]) => ids.map((id) => [table, id] as const));
    });
    if (!woke.length) return;
    bumpCoverageVersion();
    await lively.notifyAdmins({ appId: "distill", href: "#/context/distill", dedupe_key: "distill-wake", cooldownMs: 0, title: "멈춰 있던 증류를 다시 켰습니다",
      body: `연결한 AI 계정을 쓸 수 없어 멈춰 있던 증류를 라이블리 AI가 이어서 합니다. 기간을 정하지 않은 업무는 최근 ${RECENT_DAYS}일의 자료만 봅니다.` });
    for (const [table, id] of woke) await audit(table, id, "update", { enabled: false }, { enabled: true, why: "라이블리 AI가 맡아 다시 켰다" }, undefined, "distill-wake");
  } catch (err) { lively.log.warn("로그인이 끊겨 멈춘 증류를 다시 켜지 못했다", { err: (err as Error)?.message }); }
}
