// 앱이 게이트웨이 안에서 스스로 돌리는 작업의 행(#6128).
//
//  도는 것은 앱의 코드다. 노드도 하네스도 쓰지 않는다. 그래도 위탁 표(org_task)에 행을 둔다 — 같은 업무의 겹침 막기, 실패한 배치의 판정 되돌리기,
//   자동 실행 기록, 정기 작업의 결과 표시가 모두 이 표를 본다.
//  ⚠ 자료나 지식의 본문은 이 행에 적지 않는다. 관리자가 작업 목록(delegate_list)에서 행을 그대로 읽는다. 앱의 표에 둔다.
//
//  행은 처음부터 running 이다. 배정할 것이 없어서다. 스케줄러의 조회는 이 종류를 뺀다(task-store.ts).
//  node_id 를 central 로 적는 까닭은 이 종류를 모르는 옛 게이트웨이다. 비워 두면 «노드를 잃었다» 고 보고 다시 줄 세워 사람의 컴퓨터로 보낸다.
//   central 이면 그대로 두었다가 시간이 지나면 실패로 닫고, 그 배치의 자료는 대기열로 돌아간다.
//
//  주인(flags.owner) — 게이트웨이가 교대되는 동안 두 프로세스가 같은 행을 돌리지 않게 한다. 걸음마다 holdAppTask 로 «아직 내 것인가» 를 묻는다.
//   아니면(취소됐거나 다른 프로세스가 이어받았으면) 멈춰야 한다. 이 물음이 살아 있다는 표시(updated_at)를 겸한다.
import { dataStores } from "../db/data-stores.js";
import { itemsPool, withTx } from "../db/client.js";
import { currentTenant } from "../org/tenant-context.js";
import { APP_PROFILE, markFinished } from "./task-store.js";

/** 이만큼 표시가 없으면 돌리던 프로세스가 사라진 것으로 본다. 표시를 남기는 간격(걸음 · 30초)보다 넉넉히 길다. */
export const APP_TASK_STALE_MS = 2 * 60_000;
/** task-scheduler 의 CENTRAL_NODE_ID 와 같은 값이다(시험이 지킨다). 거기서 가져오면 앱 등록부까지 도는 순환이 생긴다. */
const CENTRAL = "central";
/** 앱이 꺼졌거나 이어받지 못한 행을 실패로 닫기까지의 시간(closeLostAppTasks). 이 종류를 모르는 옛 게이트웨이도 이 값(timeout_sec)에 닫는다. */
const LOST_SEC = 6 * 3600;

/** 이만큼 이어받고도 끝나지 않은 행은 더 넘기지 않는다. 표시가 끊긴 채로 남아 closeLostAppTasks 가 닫는다. 앱이 스스로 두는 상한보다 넉넉하다. */
const MAX_TAKES = 10;

type Db = { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> };
const MINE = `id = $1 AND status = 'running' AND exec_profile = '${APP_PROFILE}' AND flags->>'owner' = $2`;

/**
 * 새 행을 연다. 같은 표식의 일이 대기하거나 돌고 있으면 열지 않고 그 번호를 준다(busy).
 *  busyMarkers = 같은 일을 다른 정기 작업이 낼 때의 표식들. 묻고 넣는 사이에 다른 프로세스가 끼지 않게 워크스페이스마다 한 줄로 선다.
 *  also = 이 행과 함께 확정할 앱의 기록. 던지면 행도 남지 않는다. 따로 쓰면 그 사이에 게이트웨이가 꺼졌을 때 돌릴 것이 없는 행이 남아 같은 일을 몇 시간 막는다.
 */
export async function openAppTask(o: { requester: string; marker: string; busyMarkers?: readonly string[]; label: string; owner: string; also?: (db: Db, id: number) => Promise<void> }): Promise<{ id: number } | { busy: number }> {
  return withTx(async (db) => {
    await db.query(`SELECT pg_advisory_xact_lock(hashtext('app-task'), hashtext($1))`, [currentTenant()?.id ?? ""]);
    const busy = await db.query(`SELECT id FROM org_task WHERE requester_session = ANY($1::text[]) AND status IN ('queued','running') ORDER BY id DESC LIMIT 1`,
      [[o.marker, ...(o.busyMarkers ?? [])]]);
    if (busy.rows.length) return { busy: Number(busy.rows[0].id) };
    const r = await dataStores.agents(db).query(
      `INSERT INTO org_task(requester, requester_session, prompt, harness, exec_profile, flags, node_id, status, started_at, attempt, max_attempts, timeout_sec)
       VALUES ($1, $2, $3, '${APP_PROFILE}', '${APP_PROFILE}', jsonb_build_object('owner', $4::text), $5, 'running', now(), 1, 1, $6) RETURNING id`,
      [o.requester, o.marker, o.label, o.owner, CENTRAL, LOST_SEC]);
    const id = Number(r.rows[0].id);
    await o.also?.(db, id);
    return { id };
  });
}

/** 아직 내가 돌리는 행인가. 맞으면 살아 있다는 표시도 남긴다. db 를 주면 그 트랜잭션 안에서 묻는다(저장과 함께 확정하려고). */
export async function holdAppTask(id: number, owner: string, db: Db = itemsPool): Promise<boolean> {
  return (await dataStores.agents(db).query(`UPDATE org_task SET updated_at = now() WHERE ${MINE} RETURNING id`, [id, owner])).rows.length > 0;
}

/** 돌리던 프로세스가 사라진 행들. */
export async function staleAppTasks(staleMs: number = APP_TASK_STALE_MS): Promise<Array<{ id: number; marker: string; requester: string }>> {
  const r = await itemsPool.query(
    `SELECT id, requester_session AS marker, requester FROM org_task
      WHERE exec_profile = '${APP_PROFILE}' AND status = 'running' AND updated_at < now() - $1::int * interval '1 millisecond' ORDER BY id`, [staleMs]);
  return (r.rows as Array<{ id: unknown; marker: string; requester: string }>).map((x) => ({ ...x, id: Number(x.id) }));
}

/** 사라진 프로세스의 행을 이어받는다. 그 사이 되살아났거나 남이 먼저 받았거나, 너무 여러 번 이어받은 행이면 false. */
export async function takeAppTask(id: number, owner: string, staleMs: number = APP_TASK_STALE_MS, maxTakes: number | null = MAX_TAKES): Promise<boolean> {
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_task SET flags = flags || jsonb_build_object('owner', $2::text), attempt = attempt + 1, updated_at = now()
      WHERE id = $1 AND exec_profile = '${APP_PROFILE}' AND status = 'running' AND ($4::int IS NULL OR attempt <= $4) AND updated_at < now() - $3::int * interval '1 millisecond' RETURNING id`, [id, owner, staleMs, maxTakes]);
  return r.rows.length > 0;
}

/** 행을 닫는다. 내 것이 아니면 손대지 않고 false. 실패로 닫으면 그 배치의 판정 기록이 지워져 자료가 대기열로 돌아간다(markFinished). */
export async function closeAppTask(id: number, owner: string, ok: boolean, result: Record<string, unknown>, error?: string | null): Promise<boolean> {
  return markFinished(id, ok, result, error ?? null, { owner });
}

/** 아무도 이어받지 않은 채 오래된 행을 실패로 닫는다. 앱이 꺼져 있으면 이어받을 쪽이 없어 «도는 중» 으로 남기 때문이다. 10분 정비가 부른다. */
export async function closeLostAppTasks(lostMs: number = LOST_SEC * 1000): Promise<number> {
  let closed = 0;
  for (const t of await staleAppTasks(lostMs)) {
    if (await takeAppTask(t.id, "core", lostMs, null) && await closeAppTask(t.id, "core", false, {}, "이어받아 돌릴 앱이 없어 닫았습니다")) closed++;
  }
  return closed;
}
