// 지표 계산법 실행기(#5827 3단계)의 기록 쪽 — 계산법을 정한 신원을 남기고, 시스템 계산법이 열리면 실행기 정기 작업 행을 깐다.
//  실행 자체는 scheduler/actions/metric-measure.ts(액션 metric_measure · 잡 id record:metric_measure).
import type { Q, Row } from "./service.js";

/** 실행기 정기 작업 행의 id — 콜론 id 라 일반 크론 도구(cron_set)로는 만들거나 고치지 못한다. */
export const MEASURE_JOB_ID = "record:metric_measure";

/**
 * 계산법 판 하나를 넣는다 — 정한 신원(defined_by)과 함께. 칸이 아직 없는 롤 창(42703)이면 그 칸 없이 넣는다
 *  (그 판은 실행기가 «변경안을 낸 쪽 · 지표를 만든 쪽» 으로 정한 신원을 찾는다).
 */
export async function insertMetricDef(q: Q, row: Row): Promise<Row> {
  await q.all(`SAVEPOINT metric_def_ins`);
  try {
    const d = await q.ins("metric_def", row);
    await q.all(`RELEASE SAVEPOINT metric_def_ins`);
    return d;
  } catch (e) {
    if ((e as { code?: string })?.code !== "42703" || !("defined_by" in row)) throw e;
    await q.all(`ROLLBACK TO SAVEPOINT metric_def_ins`);
    const { defined_by: _omit, ...rest } = row;
    return q.ins("metric_def", rest);
  }
}

/**
 * 시스템이 재는 계산법이 열리면 실행기 정기 작업 행을 깐다(없을 때만 · 같은 트랜잭션). 한 시간마다 돌고, 처음은 깐 뒤 한 시간 안에 돈다.
 *  정기 작업의 액션 제약에 metric_measure 가 아직 없는 롤 창(23514)이면 행 없이 넘어간다 — 계산법 저장은 막지 않는다(다음 시스템 계산법이 깐다).
 */
export async function ensureMeasureCron(q: Q, actor: string): Promise<void> {
  await q.all(`SAVEPOINT measure_cron`);
  try {
    await q.all(`INSERT INTO org_cron(id, label, action, params, interval_sec, cron_expr, enabled, note, created_by, updated_by, last_run_at)
                 VALUES($1, '지표 계산법 실행', 'metric_measure', '{}'::jsonb, 3600, NULL, true,
                        '시스템이 재는 지표의 계산법을 정해진 때 돌린다 — 지표 계산법이 깐다', $2, $2, now())
                 ON CONFLICT DO NOTHING`, [MEASURE_JOB_ID, actor]);   // 키는 (워크스페이스, id) — 워크스페이스는 칸 기본값이 채운다
    await q.all(`RELEASE SAVEPOINT measure_cron`);
  } catch (e) {
    const err = e as { code?: string; constraint?: string };
    await q.all(`ROLLBACK TO SAVEPOINT measure_cron`);
    if (err?.code === "23514" && /action/.test(String(err.constraint ?? ""))) return;
    if (err?.code === "42P01") return;                       // 정기 작업 표가 없는 배포(시험 DB 등)
    throw e;
  }
}
