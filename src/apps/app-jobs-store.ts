// 앱 백그라운드 작업 행(org_app_job) — 읽고 쓰기만 한다 (#4486 앱 v2-7). 판정은 app-jobs-plan.ts, 흐름은 app-jobs.ts.
//  ⚠ 모든 조회는 요청 컨텍스트(RLS)의 테넌트로 좁혀진다 — 검사 층의 콜백도 워크스페이스 주소(LIVELY_API_URL)로 와서 앞단이 그 테넌트를 붙인다.
//  상태를 바꾸는 쓰기는 전부 «지금 상태가 이것일 때만» 조건을 단다 — 청/녹 두 슬롯 · 감시 · 검사 층 보고가 겹쳐도 한 번만 넘어간다.
import { dataStores } from "../db/data-stores.js";
import crypto from "node:crypto";
import type pg from "pg";
import { itemsPool, withTx } from "../db/client.js";
import { JOB_ERROR_MAX, type AppJobRowLike, type AppJobStatus, type JobResultView } from "./app-jobs-plan.js";

export interface AppJobRow extends AppJobRowLike {
  function_name: string;
  lambda_version: string;
  token_hash: string | null;
  body: string;
  source: string | null;
  call_hash: string | null;
  run_hash: string | null;
  last_tick_at: Date | null;
  created_at: Date;
  dispatched_at: Date | null;
  claimed_at: Date | null;
  ended_at: Date | null;
}

//  칸 묶음 셋 — 자주 도는 읽기(박동 · 돌기 신원 · 기다리기 · 감시)는 큰 칸(body 최대 700KB · result 최대 64KB)을 끌어오지 않는다(격리 리뷰).
//   LIGHT = 판정에 쓰는 칸(body 는 «» · result 는 없음) · VIEW = 보기(결과까지) · FULL = 부르기(이벤트에 본문을 싣는다).
const LIGHT = `id, app_id, status, requester, variant, alias, function_name, lambda_version, token_hash, route, body_bytes, label, timeout_s, source,
  parent_id, depth, call_hash, run_hash, attempts, cancel_requested, status_code, error, duration_ms, created_at, dispatched_at, claimed_at,
  last_tick_at, ended_at`;
const VIEW = `${LIGHT}, result`;
const FULL = `${VIEW}, body`;

const norm = (r: Record<string, unknown> | undefined): AppJobRow | null =>
  r ? ({ body: "", ...r, id: Number(r.id), parent_id: r.parent_id == null ? null : Number(r.parent_id) } as unknown as AppJobRow) : null;

// ── 비밀 — DB 엔 sha256 만(작업 컨테이너 #4490 · 로그인 판 #4067 과 같은 꼴) ──
export function newJobSecret(): { secret: string; hash: string } {
  const secret = crypto.randomBytes(32).toString("base64url");
  return { secret, hash: hashJobSecret(secret) };
}
export function hashJobSecret(secret: string): string {
  return crypto.createHash("sha256").update(String(secret), "utf8").digest("hex");
}
/** (순수) 비밀 대조 — 상수시간. 해시가 비었거나 모양이 다르면 늘 false(부재를 «통과» 로 접지 않는다). */
export function jobSecretMatches(hash: string | null | undefined, presented: string): boolean {
  const want = String(hash ?? "");
  if (!/^[0-9a-f]{64}$/.test(want) || !presented) return false;
  return crypto.timingSafeEqual(Buffer.from(hashJobSecret(presented), "hex"), Buffer.from(want, "hex"));
}

export interface NewAppJob {
  originRun?:string;
  assignment?:import("./app-dispatch-grant.js").AppAssignment;
  appId: string; requester: string; variant: "pub" | "draft"; alias: "cur" | "pub"; functionName: string; lambdaVersion: string; tokenHash: string | null;
  route: string; body: string; bodyBytes: number; label: string | null; timeoutS: number; source: string | null; parentId: number | null; depth: number;
  /** #5053 앱 선언 MCP 도구가 시작한 작업의 권한 상한(부른 연결의 권한 ∩ 그 사람의 앱 동의) — 돌기 신원이 그보다 넓어지지 않게. 다른 작업은 없다(NULL). */
  scopeCeiling?: string[] | null;
  /** #1639 사람 신원이 사람이 보지 않는 자리에서 왔다 — 그 돌기 신원으로는 구독을 쓰지 못한다(ai-runs/service.callerUnattended). 아니면 생략. */
  unattended?: boolean;
  /** #1782 사람이 시키지 않은 작업(슬랙 다리의 run_as · 앱 v2 #121 앱 정기 작업) — 그 돌기 신원으로는 개인 구독을 쓰지 못한다(공용 시트 · API 키만 — ai-runs/plan.subscriptionRefusal). 아니면 생략. */
  automation?: boolean;
}

/** 부르기로 넘긴 줄과 그 부르기 비밀 — 비밀 값은 고른 호출만 안다(DB 엔 sha256 만). */
export interface ClaimedAppJob { row: AppJobRow; secret: string }
/** 동시 상한 — app = 앱 하나의 동시 상한(이미 워크스페이스 상한까지로 깎은 값). */
export interface DispatchCaps { workspace: number; app: number }

/**
 * 줄을 세운다 — 앱의 대기 줄 · 최근 24시간 수를 같은 트랜잭션 · 앱 자문 락 안에서 세고(두 요청이 함께 와도 상한을 넘지 않게) 넣는다.
 *  admit 이 까닭을 돌려주면 넣지 않고 그 까닭을 돌려준다.
 *  세기 전에 같은 트랜잭션에서 빈 동시 자리를 먼저 채운다(claimDispatchableIn) — 앞 요청이 받아 두고 그 요청의 부르기가 아직 넘기지 못한 작업
 *   (queued)이 «기다리는 작업» 으로 세어지면, 동시에 온 요청이 상한(동시 + 대기)보다 적게 받는다(app-jobs.pg-test C6 — 부름 1 + 줄 2 가 부름 1 + 줄 1).
 *   여기서 넘긴 줄(claimed)은 거절이어도 트랜잭션이 끝난 뒤 부르는 쪽이 부른다.
 *  잠금은 늘 앱 → 워크스페이스 차례다 — 부르기 고르기(claimDispatchable)는 워크스페이스 잠금만 쥐어서 거꾸로 쥐는 길이 없다.
 */
export async function insertAppJob(j: NewAppJob, admit: (have: { queuedApp: number; dailyApp: number }) => string | null, caps: DispatchCaps):
  Promise<({ row: AppJobRow } | { denied: string }) & { claimed: ClaimedAppJob[] }> {
  return withTx(async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtext(coalesce(current_setting('app.tenant_id', true),'') || '|lvly-app-job|' || $1))`, [j.appId]);
    const claimed = await claimDispatchableIn(c, caps);
    const n = (await c.query(
      `SELECT count(*) FILTER (WHERE status = 'queued')::int AS queued, count(*) FILTER (WHERE created_at > now() - interval '24 hours')::int AS daily
         FROM org_app_job WHERE app_id = $1`, [j.appId])).rows[0] as { queued: number; daily: number } | undefined;
    const why = admit({ queuedApp: Number(n?.queued ?? 0), dailyApp: Number(n?.daily ?? 0) });
    if (why) return { denied: why, claimed };
    const r = await dataStores.apps(c).query(
      `INSERT INTO org_app_job(app_id, requester, variant, alias, function_name, lambda_version, token_hash, route, body, body_bytes, label, timeout_s, source, parent_id, depth)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING ${LIGHT}`,
      [j.appId, j.requester, j.variant, j.alias, j.functionName, j.lambdaVersion, j.tokenHash, j.route, j.body, j.bodyBytes, j.label, j.timeoutS, j.source, j.parentId, j.depth]);
    const row = norm(r.rows[0] as Record<string, unknown>)!;
    //  #5053 권한 상한은 그 칸을 쓰는 작업만 따로 적는다 — 위 INSERT · 칸 묶음(LIGHT)은 그대로라, 이 칸이 생기기 전(롤 창)에도 다른 작업은 깨지지 않는다.
    if (j.scopeCeiling) await dataStores.apps(c).query(`UPDATE org_app_job SET scope_ceiling=$2::text[] WHERE id=$1`, [row.id, j.scopeCeiling]);
    //  #1639 사람이 보지 않는 자리 표시도 그 작업만 따로 적는다(같은 까닭 · 롤 창에 이 표시를 달 작업은 실패한다 — 닫힌 쪽).
    if (j.unattended === true) await dataStores.apps(c).query(`UPDATE org_app_job SET unattended=true WHERE id=$1`, [row.id]);
    //  #1782 사람이 시키지 않은 작업 표시도 같은 규칙(롤 창에 이 표시를 달 작업은 실패한다 — 닫힌 쪽).
    if (j.automation === true) await dataStores.apps(c).query(`UPDATE org_app_job SET automation=true WHERE id=$1`, [row.id]);
    if (j.originRun) await dataStores.apps(c).query(`UPDATE org_app_job SET origin_run=$2 WHERE id=$1`, [row.id,j.originRun]);
    if (j.assignment) await dataStores.apps(c).query(`UPDATE org_app_job SET agent_assignment=$2::jsonb WHERE id=$1`, [row.id,JSON.stringify(j.assignment)]);
    return { row, claimed };
  });
}

/** 작업 한 줄 — 판정에 쓰는 칸만(body · result 없음). 보기(결과까지)는 view:true. */
export async function getAppJob(id: number, o: { view?: boolean } = {}): Promise<AppJobRow | null> {
  if (!Number.isSafeInteger(id) || id < 1) return null;
  const r = await itemsPool.query(`SELECT ${o.view ? VIEW : LIGHT} FROM org_app_job WHERE id=$1`, [id]);
  return norm(r.rows[0] as Record<string, unknown> | undefined);
}

/** #1639 이 작업의 사람 신원이 사람이 보지 않는 자리에서 왔나 — 칸이 아직 없으면(42703 · 롤 창) 아니다(칸이 없으면 그 표시를 단 행도 없다). */
export async function appJobUnattended(id: number): Promise<boolean> {
  try {
    const r = await itemsPool.query(`SELECT unattended FROM org_app_job WHERE id=$1`, [id]);
    return (r.rows[0] as { unattended?: unknown } | undefined)?.unattended === true;
  } catch (e) {
    if ((e as { code?: string })?.code === "42703") return false;
    throw e;
  }
}

/** #1782 이 작업이 사람이 시키지 않은 작업(슬랙 다리의 run_as)인가 — 칸이 아직 없으면(42703 · 롤 창) 아니다(같은 까닭 — 그 표시를 단 행이 없다). */
export async function appJobAutomation(id: number): Promise<boolean> {
  try {
    const r = await itemsPool.query(`SELECT automation FROM org_app_job WHERE id=$1`, [id]);
    return (r.rows[0] as { automation?: unknown } | undefined)?.automation === true;
  } catch (e) {
    if ((e as { code?: string })?.code === "42703") return false;
    throw e;
  }
}

/**
 * 작업의 권한 상한(없으면 null) — #5053 앱 선언 MCP 도구가 시작한 작업 · #5806 좁힌 주체가 시작한 작업(그 안에서 시작한 작업). 칸 묶음(LIGHT) 밖이라 따로 읽는다.
 *  칸이 아직 없으면(42703 · 롤 창) null — 칸이 없으면 상한을 단 행도 없다(상한을 달 작업은 접수가 «없는 칸» 으로 실패한다 — 닫힌 쪽). 도구 작업은 부르는 쪽이 null 을 닫힘으로 읽는다.
 */
export async function jobScopeCeiling(id: number): Promise<string[] | null> {
  try {
    const r = await itemsPool.query(`SELECT scope_ceiling FROM org_app_job WHERE id=$1`, [id]);
    const v = (r.rows[0] as { scope_ceiling?: unknown } | undefined)?.scope_ceiling;
    return Array.isArray(v) ? v.map(String) : null;
  } catch (e) {
    if ((e as { code?: string })?.code === "42703") return null;
    throw e;
  }
}

/** 같은 이름 · 출처의 열린(줄 · 보냄 · 도는 중) 작업 하나의 번호 — 없으면 null(앱 v2 #121 정기 작업이 앞 실행이 아직 열려 있는지 본다). */
export async function openAppJobWithLabel(appId: string, label: string, source: string): Promise<number | null> {
  const r = await itemsPool.query(
    `SELECT id FROM org_app_job WHERE app_id = $1 AND label = $2 AND source = $3 AND status IN ('queued', 'dispatched', 'running') ORDER BY id DESC LIMIT 1`,
    [appId, label, source]);
  return r.rows[0] ? Number(r.rows[0].id) : null;
}

/** 목록 — 결과 본문은 싣지 않는다(작업 하나에 64KB 까지라 목록이 무거워진다 — app_job_get 으로 본다). */
export async function listAppJobs(f: { appId?: string | null; requester?: string | null; status?: AppJobStatus | null; limit: number }): Promise<AppJobRow[]> {
  const r = await itemsPool.query(
    `SELECT ${LIGHT} FROM org_app_job
      WHERE ($1::text IS NULL OR app_id = $1) AND ($2::text IS NULL OR requester = $2) AND ($3::text IS NULL OR status = $3)
      ORDER BY id DESC LIMIT $4`,
    [f.appId ?? null, f.requester ?? null, f.status ?? null, Math.max(1, Math.min(100, f.limit))]);
  return r.rows.map((x) => norm(x as Record<string, unknown>)!);
}

/**
 * 부를 작업을 고른다 — 워크스페이스 · 앱 동시 상한 안에서 오래 기다린 것부터. 고른 줄은 그 자리에서 dispatched 로 넘기고 새 부르기 비밀을 단다
 *  (워크스페이스 자문 락 안 — 청/녹 두 슬롯 · 감시가 함께 골라도 상한을 넘지 않는다). 비밀 값은 이 호출만 안다(돌려준다).
 *  appCap = 앱 하나의 동시 상한(이미 워크스페이스 상한까지로 깎은 값).
 */
export async function claimDispatchable(caps: DispatchCaps, limit = 20): Promise<ClaimedAppJob[]> {
  return withTx((c) => claimDispatchableIn(c, caps, limit));
}

/** claimDispatchable 의 몸통 — 주어진 트랜잭션 안에서 고른다(줄 세우기 insertAppJob 이 세기 전에 같은 트랜잭션으로 부른다). */
async function claimDispatchableIn(c: pg.PoolClient, caps: DispatchCaps, limit = 20): Promise<ClaimedAppJob[]> {
  await c.query(`SELECT pg_advisory_xact_lock(hashtext(coalesce(current_setting('app.tenant_id', true),'') || '|lvly-app-job-dispatch'))`);
  const busy = (await c.query(`SELECT app_id, count(*)::int AS n FROM org_app_job WHERE status IN ('dispatched','running') GROUP BY app_id`)).rows as Array<{ app_id: string; n: number }>;
  const perApp = new Map(busy.map((b) => [b.app_id, Number(b.n)]));
  let wsBusy = busy.reduce((s, b) => s + Number(b.n), 0);
  if (wsBusy >= caps.workspace) return [];
  //  후보는 앱마다 남은 자리만큼만 — 상한에 닿은 앱의 긴 줄이 앞을 채워 다른 앱이 굶지 않게(격리 리뷰). 고른 뒤 아래에서 한 번 더 센다.
  const queued = (await c.query(
    `WITH busy AS (SELECT app_id, count(*)::int AS n FROM org_app_job WHERE status IN ('dispatched','running') GROUP BY app_id)
     SELECT q.id, q.app_id FROM (
       SELECT id, app_id, row_number() OVER (PARTITION BY app_id ORDER BY id) AS rn FROM org_app_job WHERE status = 'queued' AND NOT cancel_requested
     ) q LEFT JOIN busy b ON b.app_id = q.app_id
      WHERE q.rn <= $1::int - COALESCE(b.n, 0)
      ORDER BY q.id LIMIT $2`, [caps.app, Math.max(1, Math.min(limit, caps.workspace - wsBusy))])).rows as Array<{ id: string; app_id: string }>;
  const out: ClaimedAppJob[] = [];
  for (const q of queued) {
    if (out.length >= limit || wsBusy >= caps.workspace) break;
    const n = perApp.get(q.app_id) ?? 0;
    if (n >= caps.app) continue;
    const s = newJobSecret();
    const r = await dataStores.apps(c).query(
      `UPDATE org_app_job SET status='dispatched', call_hash=$2, dispatched_at=now(), attempts=attempts+1, updated_at=now()
        WHERE id=$1 AND status='queued' AND NOT cancel_requested RETURNING ${FULL}`, [Number(q.id), s.hash]);
    const row = norm(r.rows[0] as Record<string, unknown> | undefined);
    if (!row) continue;
    perApp.set(q.app_id, n + 1);
    wsBusy++;
    out.push({ row, secret: s.secret });
  }
  return out;
}

/** 부르기가 확실히 실패했다 — 그 부르기의 비밀일 때만 줄로 되돌린다(새 비밀로 다시 부른다 · 늦게 온 옛 부르기는 claim 에서 틀린다). */
export async function requeueAppJob(id: number, callHash: string | null): Promise<boolean> {
  const r = await dataStores.apps(itemsPool).query(
    `UPDATE org_app_job SET status='queued', call_hash=NULL, updated_at=now()
      WHERE id=$1 AND status='dispatched' AND call_hash IS NOT DISTINCT FROM $2`, [id, callHash]);
  return (r.rowCount ?? 0) > 0;
}

/**
 * 시작(claim) — 부른 작업이고 · 그 부르기의 비밀이고 · 취소되지 않았을 때만 running 으로 넘기고 돌기 신원(run_hash)을 단다. 넘겼으면 그 줄.
 *  못 넘기면 null — 까닭은 부르는 쪽이 줄을 다시 읽어 가른다(없음 · 비밀 틀림 · 이미 시작 · 끝남 · 취소).
 *  요청 본문은 이때 비운다 — 시작한 작업은 다시 부르지 않고(AWS 가 다시 보내는 이벤트엔 본문이 실려 있다) 보기에도 싣지 않으니, 앱 자료를 보존 기간 동안
 *  쥐고 있을 까닭이 없다(크기 body_bytes 는 남긴다 · 격리 리뷰).
 */
export async function claimAppJob(id: number, callHash: string, runHash: string): Promise<AppJobRow | null> {
  const r = await dataStores.apps(itemsPool).query(
    `UPDATE org_app_job SET status='running', claimed_at=now(), last_tick_at=now(), run_hash=$3, body='', updated_at=now()
      WHERE id=$1 AND status='dispatched' AND call_hash=$2 AND NOT cancel_requested RETURNING ${LIGHT}`, [id, callHash, runHash]);
  return norm(r.rows[0] as Record<string, unknown> | undefined);
}

/** 박동 — 도는 작업이고 그 돌기 신원일 때만. 취소가 걸렸나를 돌려준다(null = 도는 그 작업이 아니다). */
export async function tickAppJob(id: number, runHash: string): Promise<{ cancel: boolean } | null> {
  const r = await dataStores.apps(itemsPool).query(
    `UPDATE org_app_job SET last_tick_at=now(), updated_at=now() WHERE id=$1 AND status='running' AND run_hash=$2 RETURNING cancel_requested`, [id, runHash]);
  const row = r.rows[0] as { cancel_requested?: boolean } | undefined;
  return row ? { cancel: row.cancel_requested === true } : null;
}

/** 끝 — 지금 상태가 from 중 하나일 때만(그리고 runHash 를 주면 그 돌기 신원일 때만). 끝냈으면 그 줄. 요청 본문은 비운다(시작하지 못하고 끝난 줄도 — 다시 부르지 않는다). */
export async function endAppJob(id: number, from: readonly AppJobStatus[], end: {
  status: "done" | "failed" | "canceled"; error: string | null; statusCode?: number | null; result?: JobResultView | null; durationMs?: number | null;
}, runHash?: string): Promise<AppJobRow | null> {
  const r = await dataStores.apps(itemsPool).query(
    `UPDATE org_app_job SET status=$3, error=$4, status_code=$5, result=$6::jsonb, duration_ms=$7, body='', ended_at=now(), updated_at=now()
      WHERE id=$1 AND status = ANY($2::text[]) AND ($8::text IS NULL OR run_hash = $8) RETURNING ${LIGHT}`,
    [id, from, end.status, end.error ? end.error.slice(0, JOB_ERROR_MAX) : null, end.statusCode ?? null, end.result ? JSON.stringify(end.result) : null,
      end.durationMs ?? null, runHash ?? null]);
  return norm(r.rows[0] as Record<string, unknown> | undefined);
}

/** 취소 요청 — 열린 작업에만 표시한다. 기다리는 작업은 감시 · 배차가 곧바로 끝내고, 도는 작업은 검사 층이 다음 박동에 알아챈다. */
export async function requestCancelAppJob(id: number): Promise<AppJobRow | null> {
  const r = await dataStores.apps(itemsPool).query(
    `UPDATE org_app_job SET cancel_requested=true, updated_at=now() WHERE id=$1 AND status IN ('queued','dispatched','running') RETURNING ${LIGHT}`, [id]);
  return norm(r.rows[0] as Record<string, unknown> | undefined);
}

/** 감시가 볼 열린 작업 한 판(오래된 것부터 · afterId 다음부터) — 감시가 판을 이어 끝까지 훑는다(앞 200줄만 보면 뒤의 죽은 작업이 자리를 붙잡는다 · 격리 리뷰). */
export async function openAppJobs(afterId = 0, limit = 200): Promise<AppJobRow[]> {
  const r = await itemsPool.query(
    `SELECT ${LIGHT} FROM org_app_job WHERE status IN ('queued','dispatched','running') AND id > $1 ORDER BY id LIMIT $2`, [afterId, limit]);
  return r.rows.map((x) => norm(x as Record<string, unknown>)!);
}

/** 앱의 열린 작업을 한꺼번에 끝낸다(앱 · 서버를 지울 때). 끝낸 수. */
export async function endOpenAppJobsForApp(appId: string, status: "failed" | "canceled", error: string): Promise<number> {
  const r = await dataStores.apps(itemsPool).query(
    `UPDATE org_app_job SET status=$2, error=$3, body='', ended_at=now(), updated_at=now() WHERE app_id=$1 AND status IN ('queued','dispatched','running')`, [appId, status, error]);
  return r.rowCount ?? 0;
}

/** 열린 작업이 붙잡은 함수 판 · 토큰(배포가 정리 · 회수에서 뺀다). */
export async function openJobPins(appId: string): Promise<{ versions: string[]; tokens: string[] }> {
  const r = await itemsPool.query(
    `SELECT DISTINCT lambda_version, token_hash FROM org_app_job WHERE app_id=$1 AND status IN ('queued','dispatched','running')`, [appId]);
  const rows = r.rows as Array<{ lambda_version: string | null; token_hash: string | null }>;
  return { versions: [...new Set(rows.map((x) => x.lambda_version).filter((v): v is string => !!v))], tokens: [...new Set(rows.map((x) => x.token_hash).filter((v): v is string => !!v))] };
}

/** 끝난 지 days 일이 지난 작업 행을 지운다(한 판 limit 줄). 지운 수. */
export async function pruneAppJobs(limit: number, days: number): Promise<number> {
  const r = await dataStores.apps(itemsPool).query(
    `DELETE FROM org_app_job WHERE id IN (SELECT id FROM org_app_job WHERE ended_at IS NOT NULL AND ended_at < now() - make_interval(days => $2) ORDER BY ended_at LIMIT $1)`,
    [limit, days]);
  return r.rowCount ?? 0;
}
