//  가벼운 증류 시험 실행의 기록(#6126) — org_distill_trial 한 표. 스키마는 org/schema/distill-trial.ts.
import { itemsPool, one, q } from "../../core.js";
import type { LeanResult } from "./run.js";

export type TrialStatus = "queued" | "running" | "done" | "failed";
export interface TrialRow {
  id: number; status: TrialStatus; requester: string;
  /** by=lively 로 돌린 시험의 결과는 모양이 다르다(lively-ai/trial.ts). */
  input: Record<string, unknown>; result: LeanResult | Record<string, unknown> | null; error: string | null;
  created_at: string; started_at: string | null; ended_at: string | null;
}

const COLS = "id, status, requester, input, result, error, created_at, started_at, ended_at";
const shape = (r: Record<string, unknown>): TrialRow => ({ ...(r as unknown as TrialRow), id: Number(r.id) });

export async function createTrial(requester: string, input: Record<string, unknown>): Promise<TrialRow> {
  return shape(await one(itemsPool, `INSERT INTO org_distill_trial(requester, input) VALUES ($1, $2::jsonb) RETURNING ${COLS}`, [requester, JSON.stringify(input)]));
}

export async function markTrialRunning(id: number): Promise<void> {
  await q(itemsPool, `UPDATE org_distill_trial SET status='running', started_at=now() WHERE id=$1 AND status='queued'`, [id]);
}

/** 끝맺는다 — 이미 끝난 행은 건드리지 않는다(같은 실행이 두 번 끝나도 처음 결과가 남는다). */
export async function finishTrial(id: number, o: { result?: LeanResult | Record<string, unknown>; error?: string }): Promise<void> {
  await q(itemsPool,
    `UPDATE org_distill_trial SET status=$2, result=$3::jsonb, error=$4, ended_at=now() WHERE id=$1 AND status IN ('queued','running')`,
    [id, o.error ? "failed" : "done", o.result ? JSON.stringify(o.result) : null, o.error ? o.error.slice(0, 2000) : null]);
}

/** 시험 실행 한 건 — **접수한 사람의 것만** 돌려준다. 결과에는 그 사람의 가시성으로 읽은 자료 · 지식 본문이 실려 있어,
 *   다른 관리자가 id 만 짚어 읽으면 잠긴 자료가 샌다(접수 때만 가시성을 거르면 조회가 우회로가 된다). 남의 실행은 «없음» 과 같게 답한다. */
export async function getTrial(id: number, requester: string): Promise<TrialRow | undefined> {
  const r = await one(itemsPool, `SELECT ${COLS} FROM org_distill_trial WHERE id=$1 AND requester=$2`, [id, requester]);
  return r ? shape(r) : undefined;
}

/** 최근 실행 목록 — 접수한 사람의 것만(input 에 자료 id 가 실려 있다). */
export async function listTrials(requester: string, limit = 20): Promise<Array<Omit<TrialRow, "result">>> {
  const rows = await q(itemsPool, `SELECT id, status, requester, input, error, created_at, started_at, ended_at FROM org_distill_trial WHERE requester=$1 ORDER BY id DESC LIMIT $2`, [requester, Math.min(Math.max(1, limit), 100)]);
  return rows.map((r) => ({ ...(r as Omit<TrialRow, "result">), id: Number(r.id) }));
}

/** 이 사람이 지금 돌리고 있는 실행 수 — staleMs 보다 오래된 것은 끊긴 실행으로 보고 세지 않는다. */
export async function countActiveTrials(requester: string, staleMs: number): Promise<number> {
  const r = await one(itemsPool,
    `SELECT count(*)::int AS n FROM org_distill_trial
      WHERE requester=$1 AND status IN ('queued','running') AND COALESCE(started_at, created_at) > now() - ($2::bigint * interval '1 millisecond')`,
    [requester, staleMs]);
  return Number(r?.n ?? 0);
}
