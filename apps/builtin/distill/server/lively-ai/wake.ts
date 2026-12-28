// 로그인이 끊겨 멈춘 증류를, 라이블리 AI가 맡으면 다시 켠다(#6131). 10분 정비가 부른다.
//  AI 계정의 로그인이 끊기면 코어가 증류의 정기 작업이나 그 계정의 업무를 끈다(src/node/auth-failure-response.ts). 라이블리 AI는 그 로그인을 쓰지 않으므로 끈 까닭이 사라진다.
//  정기 작업이 꺼져 있으면 기본값을 듣고 알리는 차례(pick.ts turnOf)도 오지 않는다. 여기서 대신 듣는다. 그러지 않으면 기본값이 바뀐 뒤에도 아무 말 없이 멈춰 있다.
//  사람이 끈 것, 거듭 실패해 멈춘 것, 담당 에이전트가 멈춰 쉬는 것은 그대로 둔다.
import { pausedAgent } from "../agent/in-charge.js";
import { audit, itemsPool, lively, withTx } from "../core.js";
import { bumpCoverageVersion } from "../distill/coverage-version.js";
import { byOf, choice, hear, RECENT_DAYS } from "./use.js";

/** 코어가 적는 까닭의 모양 — «위탁 #12 자격 실패: …». */
const LOGIN = "'위탁 #% 자격 실패:%'";
const JOB = `NOT enabled AND action = 'distill_sources_headless' AND auto_disabled_reason LIKE ${LOGIN}`;
const DUTY = `NOT enabled AND last_summary->'auto_disabled' = 'true'::jsonb AND last_summary->>'auto_disabled_reason' LIKE ${LOGIN}`;

/** 멈춘 것이 없으면 조회 한 번이다. 다시 켜지 못해도 정비의 나머지는 돈다. */
export async function wake(): Promise<void> {
  try {
    if (!(await itemsPool.query(`SELECT 1 FROM org_cron WHERE ${JOB} UNION ALL SELECT 1 FROM org_distiller WHERE ${DUTY} LIMIT 1`)).rows.length) return;
    const c = await choice(), ours = (duty: number | null): boolean => byOf(c, duty) === "lively";
    if ((await hear(c))?.state !== "open" || await pausedAgent()) return;
    const woke = await withTx(async (tx) => {
      const duties = ((await tx.query(`SELECT id FROM org_distiller WHERE ${DUTY} ORDER BY id FOR UPDATE`)).rows as Array<{ id: unknown }>).map((d) => Number(d.id)).filter(ours);
      await tx.query(`UPDATE org_distiller SET enabled = true, updated_at = now(), last_summary = last_summary - 'auto_disabled' - 'auto_disabled_reason' WHERE id = ANY($1::int[])`, [duties]);
      const on = ((await tx.query(`SELECT id, key FROM org_distiller WHERE enabled`)).rows as Array<{ id: unknown; key: string }>).map((d) => ({ id: Number(d.id), key: d.key }));
      //  이 작업이 내는 배치가 모두 라이블리 AI의 몫일 때만 켠다. 하나라도 AI 계정으로 나가면 같은 로그인으로 또 실패해, 끄고 켜기를 되풀이한다.
      const jobs = ((await tx.query(`SELECT id, btrim(COALESCE(params->>'distiller', '')) AS only FROM org_cron WHERE ${JOB} ORDER BY id FOR UPDATE`)).rows as Array<{ id: string; only: string }>)
        .filter(({ only }) => (only ? on.some((d) => (d.key === only || String(d.id) === only) && ours(d.id)) : ours(null) && on.every((d) => ours(d.id)))).map((j) => j.id);
      await tx.query(`UPDATE org_cron SET enabled = true, fail_streak = 0, auto_disabled_at = NULL, auto_disabled_reason = NULL, updated_at = now() WHERE id = ANY($1::text[])`, [jobs]);
      return [...duties.map((id) => ["org_distiller", String(id)] as const), ...jobs.map((id) => ["org_cron", id] as const)];
    });
    if (!woke.length) return;
    bumpCoverageVersion();
    for (const [table, id] of woke) await audit(table, id, "update", { enabled: false }, { enabled: true, why: "라이블리 AI가 맡아 다시 켰다" }, undefined, "distill-wake");
    await lively.notifyAdmins({ appId: "distill", href: "#/context/distill", dedupe_key: "distill-wake", cooldownMs: 0, title: "멈춰 있던 증류를 다시 켰습니다",
      body: `AI 계정의 로그인이 끊겨 멈춰 있던 증류를 라이블리 AI가 이어서 합니다. 기간을 정하지 않은 업무는 최근 ${RECENT_DAYS}일의 자료만 봅니다.` });
  } catch (err) { lively.log.warn("로그인이 끊겨 멈춘 증류를 다시 켜지 못했다", { err: (err as Error)?.message }); }
}
