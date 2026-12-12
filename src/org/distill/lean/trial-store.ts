//  가벼운 증류 시험 실행의 기록(#6126) — org_distill_trial 한 표. 스키마는 org/schema/distill-trial.ts.
import { itemsPool, one, q } from "../../../db/client.js";
import type { LeanResult } from "./run.js";

export type TrialStatus = "queued" | "running" | "done" | "failed";
export interface TrialRow {
  id: number; status: TrialStatus; requester: string;
  input: Record<string, unknown>; result: LeanResult | null; error: string | null;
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
export async function finishTrial(id: number, o: { result?: LeanResult; error?: string }): Promise<void> {
  await q(itemsPool,
    `UPDATE org_distill_trial SET status=$2, result=$3::jsonb, error=$4, ended_at=now() WHERE id=$1 AND status IN ('queued','running')`,
    [id, o.error ? "failed" : "done", o.result ? JSON.stringify(o.result) : null, o.error ? o.error.slice(0, 2000) : null]);
}

export async function getTrial(id: number): Promise<TrialRow | undefined> {
  const r = await one(itemsPool, `SELECT ${COLS} FROM org_distill_trial WHERE id=$1`, [id]);
  return r ? shape(r) : undefined;
}

export async function listTrials(limit = 20): Promise<Array<Omit<TrialRow, "result">>> {
  const rows = await q(itemsPool, `SELECT id, status, requester, input, error, created_at, started_at, ended_at FROM org_distill_trial ORDER BY id DESC LIMIT $1`, [Math.min(Math.max(1, limit), 100)]);
  return rows.map((r) => ({ ...(r as Omit<TrialRow, "result">), id: Number(r.id) }));
}
