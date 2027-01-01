// 지표 계산법 실행기(#5827 3단계) — 시스템이 재는 지표(metric_def.measured_by='system')의 계산법을 정해진 때 돌려 지표값을 남긴다.
//  행은 지표 계산법이 연다(v6/record/measure.ensureMeasureCron — id record:metric_measure). 일반 크론 도구(cron_set)는 이 액션을 받지 않는다.
//  ★ 누구의 권한으로 도나: 그 계산법을 정한 신원(defined_by — 없으면 변경안을 낸 쪽 · 지표를 만든 쪽). 시스템 권한으로 돌리지 않는다 —
//   첫 계산법은 판정 없이 들어가므로, 시스템 권한이면 계산법 하나로 자기가 못 보는 데이터를 지표값으로 꺼낼 수 있다.
//   조회는 db_query 와 같은 길(tools/db.runReadQuery — 소스 권한 · self 제한 · 언마스크 · 정책 · 안전 SELECT · 마스킹 · 접근 기록)이다.
//  한 계산법의 고장(권한 없음 · 결과 모양)은 사람이 고칠 일이라 잡의 고장으로 세지 않는다 — 계산법에 measure_error 로 남기고 요약에 적는다.
import { dataStores } from "../../db/data-stores.js";
import type { CronJob } from "../registry.js";
import type { LivelyUser } from "../../context.js";

const MAX_DEFS = 50;

interface DefRow {
  id: string | number; kind: string; source: string | null; query_sql: string | null; grain: string;
  change_request_id: string | number | null; defined_by: string | null; proposed_by: string | null;
  metric_key: string; created_by: string | null;
}

/** 그 계산법을 정한 신원(구성원 id · 'agent:<key>' · 'system'). */
export function definerOf(d: Pick<DefRow, "defined_by" | "change_request_id" | "proposed_by" | "created_by">): string | null {
  if (d.defined_by) return d.defined_by;
  if (d.change_request_id != null) return d.proposed_by ?? null;
  return d.created_by ?? null;
}

export async function runMetricMeasure(_params: Record<string, unknown>, job: CronJob): Promise<{ status: string; summary: unknown }> {
  const [{ MEASURE_JOB_ID }, plan] = await Promise.all([import("../../v6/record/measure.js"), import("../../v6/record/measure-plan.js")]);
  if (job.id !== MEASURE_JOB_ID) return { status: "error", summary: `지표 계산법이 깐 잡이 아닙니다(잡 id ${job.id}) — metric_measure 는 시스템이 재는 계산법이 깔면 저절로 생깁니다` };
  const [{ itemsPool }, { agentRecordEnabled }, { orgTimezone }, { getMember }, { grantsField, effectiveScopes }, { runReadQuery }] = await Promise.all([
    import("../../db/client.js"), import("../../v6/record/enabled.js"), import("../../org/timezone.js"), import("../../org/store/members.js"),
    import("../../auth/permissions.js"), import("../../tools/db.js"),
  ]);
  if (!(await agentRecordEnabled())) return { status: "skipped", summary: "이 워크스페이스에는 에이전트 기록이 켜져 있지 않습니다" };
  const tz = await orgTimezone();
  const now = new Date();
  //  정한 신원은 칸이 없는 롤 창에도 읽히게 to_jsonb 로 꺼낸다.
  const defs = (await itemsPool.query(
    `SELECT d.id, d.kind, d.source, d.query_sql, d.grain, d.change_request_id, to_jsonb(d)->>'defined_by' AS defined_by,
            cr.proposed_by, m.key AS metric_key, m.created_by
       FROM metric_def d JOIN metric m ON m.id = d.metric_id LEFT JOIN change_request cr ON cr.id = d.change_request_id
      WHERE d.valid_to IS NULL AND d.measured_by = 'system' AND m.status = 'active' AND d.grain = ANY($1)
      ORDER BY d.id LIMIT $2`, [[...plan.SCHEDULED_GRAINS], MAX_DEFS])).rows as DefRow[];
  const setError = async (id: DefRow["id"], msg: string | null): Promise<void> => {
    try {
      await dataStores.agents(itemsPool).query(`UPDATE metric_def SET measure_error = $2, measure_error_at = CASE WHEN $2::text IS NULL THEN NULL ELSE now() END WHERE id = $1`, [id, msg]);
    } catch (e) { if ((e as { code?: string })?.code !== "42703") throw e; }   // 롤 창 — 요약에만 남긴다
  };
  let measured = 0, skipped = 0;
  const failed: Array<{ metric: string; reason: string }> = [];
  const notes: Array<{ metric: string; reason: string }> = [];
  for (const d of defs) {
    const period = plan.previousPeriod(d.grain, now, tz);
    if (!period || !d.source || !d.query_sql) { skipped++; continue; }
    const had = (await itemsPool.query(`SELECT 1 FROM metric_point WHERE metric_def_id = $1 AND at = $2 LIMIT 1`, [d.id, period.from])).rows.length > 0;
    if (had) { skipped++; continue; }
    const definer = definerOf(d);
    let memberId: string | null = null;
    if (!definer || definer === "system") {
      skipped++; notes.push({ metric: d.metric_key, reason: "정한 신원이 없는 계산법이라 돌리지 않습니다" }); continue;
    }
    if (definer.startsWith("agent:")) {
      //  에이전트가 정한 계산법은 그 에이전트 구성원의 권한으로 돈다(1단계 — 에이전트 신원). 그 신원이 아직 없으면 건너뛴다.
      let mid: string | null = null;
      try {
        mid = ((await itemsPool.query(`SELECT to_jsonb(a)->>'member_id' AS mid FROM agent a WHERE a.key = $1`, [definer.slice("agent:".length)])).rows[0] as { mid?: string | null } | undefined)?.mid ?? null;
      } catch (e) { if ((e as { code?: string })?.code !== "42P01") throw e; }
      if (!mid) { skipped++; notes.push({ metric: d.metric_key, reason: `에이전트(${definer})의 신원이 아직 없어 돌리지 않습니다` }); continue; }
      memberId = mid;
    } else {
      memberId = definer;
    }
    const m = await getMember(memberId);
    if (!m || m.state !== "active") {
      const reason = `계산법을 정한 신원(${memberId})이 활성 구성원이 아닙니다 — 계산법을 다시 정합니다`;
      failed.push({ metric: d.metric_key, reason }); await setError(d.id, reason); continue;
    }
    const user: LivelyUser = { userId: m.id, email: m.email ?? "", scopes: effectiveScopes(m), ...grantsField(m), projects: ["*"] };
    try {
      const r = await runReadQuery(user, plan.fillPeriod(d.query_sql, period.from, period.to), d.source, null, "metric");
      const out = plan.pointsOf(d.kind, r.columns, r.rows);
      if ("error" in out) { failed.push({ metric: d.metric_key, reason: out.error }); await setError(d.id, out.error); continue; }
      for (const p of out.points) {
        await dataStores.agents(itemsPool).query(
          `INSERT INTO metric_point(metric_def_id, at, segment, value, done, evidence_ref, measured_by, note)
           VALUES($1, $2, $3, $4, $5, $6, 'system', '계산법 실행기') ON CONFLICT (metric_def_id, at, segment) DO NOTHING`,
          [d.id, period.from, p.segment, p.value ?? null, p.done ?? null, p.evidence_ref ?? null]);
      }
      await setError(d.id, null);
      measured++;
    } catch (e) {
      const reason = `조회하지 못했습니다: ${String((e as Error)?.message ?? e).slice(0, 300)}`;
      failed.push({ metric: d.metric_key, reason }); await setError(d.id, reason);
    }
  }
  return { status: "ok", summary: { measured, skipped, failed: failed.length, failures: failed.slice(0, 10), notes: notes.slice(0, 10), timezone: tz } };
}
