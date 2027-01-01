// org_cron 데이터 접근(#1313 R45) — 서버사이드 스케줄 잡 정의(웹 관리탭 CRUD)의 단일 SQL 지점.
//  capabilities/cron.ts 가 직접 itemsPool.query 하던 4개 쿼리를 원문 그대로 내렸다 — 스키마가 바뀌면
//  여기 한 파일만 고치면 되게(표면 계층은 '무엇을' 만 알고 '어떻게 저장되나'는 모른다).
//  ⚠ 실행 엔진(scheduler/engine.ts)의 상태 갱신(last_run_at·next_run_at)과 커넥터 자동싱크 잡 등록
//   (org/store/connectors.ts)은 여전히 각자 SQL 을 갖는다 — 관리 CRUD 와 다른 생명주기라 이 파일 범위 밖.
//  감사 없음: org_cron 은 org-content(org_content_audit 대상)가 아니라 게이트웨이 운영 설정이다.
import { dataStores } from "../db/data-stores.js";
import { itemsPool } from "../db/client.js";
import { TENANT_DEFAULT_EXPR } from "../db/tenant-column.js";
import { HttpError } from "../http-error.js";

// 잡 행은 스키마가 계속 붙는 운영 테이블(cron_expr·run_once·last_* 가 순차 추가됐다) — 표면이 그대로
//  통과시키는 값이라 열 목록을 타입으로 고정하지 않는다(SELECT * 원문 유지).
export type CronJobRow = Record<string, unknown>;

export interface CronJobInsert {
  id: string;
  label: string | null;
  action: string;
  params: string;          // JSON 문자열(호출부가 JSON.stringify 해서 넘긴다)
  interval_sec: number;
  cron_expr: string | null;
  enabled: boolean | null; // null=기본값(true)
  note: string | null;
  run_once: boolean | null; // null=기본값(false)
  /** #1675 ④ 연속 실패 자동 정지 임계. null=기본값(5), 0=이 잡은 브레이커 끔. */
  max_fail_streak?: number | null;
  actor: string | null;     // created_by/updated_by 동시 세팅($10 재사용)
}

export interface CronJobUpdate {
  id: string;
  label: string | null;
  action: string | null;
  params: string | null;    // null=보존(COALESCE)
  interval_sec: number | null;
  cron_provided: boolean;   // cron_expr 를 명시적으로 준 요청인가 — false 면 기존 값 보존
  cron_expr: string | null;
  enabled: boolean | null;
  note: string | null;
  run_once: boolean | null;
  /** #1675 ④ — null=변경 안 함(기존 유지). */
  max_fail_streak?: number | null;
  actor: string | null;
  /** 사람이 켬 · 끔을 정했다 — 저절로 멈춘 표시를 지운다. 앱 예약은 이 표시로 «다시 설치하면 켤 것» 과 «꺼 둔 것» 을 가른다(apps/deploy). */
  settled?: boolean;
}

// 전체 목록 — 관리탭 표시 순서(sort, id). 정의 전체를 그대로 싣는다(액션·주기·마지막 실행 상태).
export async function listCronJobs(): Promise<Array<CronJobRow & { id: string; action: string }>> {
  return (await itemsPool.query(`SELECT * FROM org_cron ORDER BY sort, id`)).rows;
}

// 존재 확인 — upsert 분기(신규 INSERT vs 기존 UPDATE) 판정용. 없으면 undefined.
export async function getCronJob(id: string): Promise<{ id: string; action: string; params: Record<string, unknown> | null } | undefined> {
  return (await itemsPool.query(`SELECT id, action, params FROM org_cron WHERE id=$1`, [id])).rows[0];
}

// 권한 확인·실행에 사용한 예약 정의. 결과와 점유 시각은 실행 중에도 바뀌므로 제외한다.
export interface CronDefinition {
  id: string;
  version: number;
  action: string;
  created_by: string | null;
  params: Record<string, unknown> | null;
  enabled: boolean;
  cron_expr: string | null;
  run_once: boolean;
}
const DEFINITION_FIELDS = "id, version, action, created_by, params, enabled, cron_expr, run_once";
export const CRON_DEFINITION = `jsonb_build_array(${DEFINITION_FIELDS})`;
export function cronDefinition(job: CronDefinition) {
  return JSON.stringify([job.id, job.version, job.action, job.created_by, job.params, job.enabled, job.cron_expr, job.run_once]);
}

// 재전개가 지켜야 할 사람 조작(앱 v2 #121 — server 정기 작업의 run_as · 켜고 끔)까지 — 없으면 undefined.
export interface CronJobState extends CronDefinition {
  interval_sec: number; last_run_at: string | null; last_status: string | null; last_summary: unknown; auto_disabled_at: string | null;
}
export async function getCronJobState(id: string): Promise<CronJobState | undefined> {
  return (await itemsPool.query(
    `SELECT ${DEFINITION_FIELDS}, interval_sec, last_run_at, last_status, last_summary, auto_disabled_at
     FROM org_cron WHERE id=$1 AND tenant_id=${TENANT_DEFAULT_EXPR}`, [id])).rows[0];
}

/** 수동 수집은 요청한 순서대로, 자동 수집은 반복 예약만 고른다. 수집이 끝날 때까지 이 판을 보존한다. */
export async function cronJobsForCollection(actions: ReadonlySet<string>, ids?: readonly string[]): Promise<CronDefinition[]> {
  const target = ids ? "AND id = ANY($2::text[]) ORDER BY array_position($2::text[], id)" : "AND NOT run_once";
  return (await itemsPool.query<CronDefinition>(
    `SELECT ${DEFINITION_FIELDS} FROM org_cron
     WHERE tenant_id=${TENANT_DEFAULT_EXPR} AND enabled AND action = ANY($1::text[]) ${target}`,
    ids ? [[...actions], ids] : [[...actions]])).rows;
}

export const cronChanged = () => new HttpError(409, "확인한 뒤 예약이 바뀌었습니다. 최신 설정을 확인하고 다시 시도해 주세요.");

export async function insertCronJob(v: CronJobInsert): Promise<CronJobRow> {
  const r = await dataStores.agents(itemsPool).query(
    `INSERT INTO org_cron(id,label,action,params,interval_sec,cron_expr,enabled,note,run_once,max_fail_streak,created_by,updated_by)
     VALUES($1,$2,$3,$4,$5,$6,COALESCE($7,true),$8,COALESCE($9,false),COALESCE($11,5),$10,$10) RETURNING *`,
    [v.id, v.label, v.action, v.params,
     v.interval_sec, v.cron_expr, v.enabled, v.note, v.run_once, v.actor, v.max_fail_streak ?? null]);
  return r.rows[0];
}

// 없을 때만 만든다(#4052) — 같은 id 가 이미 있으면 **아무것도 바꾸지 않고** null. 기본값 시딩용:
//  사람이 꺼 둔 잡·주기를 바꾼 잡을 되살리거나 덮지 않는다(upsert 와 다른 점). 충돌 대상은 테넌트 복합 키라 비워 둔다.
export async function insertCronJobIfAbsent(v: CronJobInsert): Promise<CronJobRow | null> {
  const r = await dataStores.agents(itemsPool).query(
    `INSERT INTO org_cron(id,label,action,params,interval_sec,cron_expr,enabled,note,run_once,created_by,updated_by)
     VALUES($1,$2,$3,$4,$5,$6,COALESCE($7,true),$8,COALESCE($9,false),$10,$10)
     ON CONFLICT DO NOTHING RETURNING *`,
    [v.id, v.label, v.action, v.params,
     v.interval_sec, v.cron_expr, v.enabled, v.note, v.run_once, v.actor]);
  return r.rows[0] ?? null;
}

// 정의 upsert — **실행 이력(last_run_at·next_run_at)을 보존**하며 정의만 갈아 끼운다(#1780 v2 §7-1, 설계 R2-O5).
//  앱 재설치/업그레이드의 크론 재전개가 종전엔 delete+insert 라 last_run_at 이 사라져 interval 잡이 **즉시 due**
//  가 됐다(예정 외 실행). enabled 는 INSERT 와 같은 규칙(null=true) 이고, 켜는 방향이면 사람이 켤 때(updateCronJob)
//  와 같이 브레이커를 초기화한다 — 재전개는 사람의 "다시 켬" 과 같은 의도.
//  ⚠ 충돌 키는 (tenant_id, id) — CREATE TABLE 은 `id PRIMARY KEY` 지만 부팅 체인이 테넌트 복합 PK 로 다시 쓴다
//   (connectors.ts 의 org_cron upsert 와 동일; `ON CONFLICT (id)` 는 실-DB 에서 "no unique constraint" 로 죽는다 — itest 실측).
//  stopped — 켜지 않고 까는 까닭. 자동화 목록이 «멈춤» 과 함께 보이고, 사람이 켜면 지워진다.
export async function upsertCronJob(v: CronJobInsert & { stopped?: string | null }): Promise<CronJobRow> {
  const r = await dataStores.agents(itemsPool).query(
    `INSERT INTO org_cron(id,label,action,params,interval_sec,cron_expr,enabled,note,run_once,created_by,updated_by,auto_disabled_at,auto_disabled_reason)
     VALUES($1,$2,$3,$4,$5,$6,COALESCE($7,true),$8,COALESCE($9,false),$10,$10,CASE WHEN $11::text IS NOT NULL THEN now() END,$11)
     ON CONFLICT (tenant_id, id) DO UPDATE SET
       label=EXCLUDED.label, action=EXCLUDED.action, params=EXCLUDED.params,
       interval_sec=EXCLUDED.interval_sec, cron_expr=EXCLUDED.cron_expr, enabled=EXCLUDED.enabled,
       note=EXCLUDED.note, run_once=EXCLUDED.run_once,
       fail_streak = CASE WHEN EXCLUDED.enabled THEN 0 ELSE org_cron.fail_streak END,
       auto_disabled_at = CASE WHEN EXCLUDED.enabled THEN NULL ELSE COALESCE(EXCLUDED.auto_disabled_at,org_cron.auto_disabled_at) END,
       auto_disabled_reason = CASE WHEN EXCLUDED.enabled THEN NULL ELSE COALESCE(EXCLUDED.auto_disabled_reason,org_cron.auto_disabled_reason) END,
       version=org_cron.version + CASE WHEN
         (org_cron.action,org_cron.params,org_cron.interval_sec,org_cron.cron_expr,org_cron.enabled,org_cron.run_once)
         IS DISTINCT FROM (EXCLUDED.action,EXCLUDED.params,EXCLUDED.interval_sec,EXCLUDED.cron_expr,EXCLUDED.enabled,EXCLUDED.run_once)
         THEN 1 ELSE 0 END, updated_at=now(), updated_by=EXCLUDED.updated_by
     RETURNING *`,
    [v.id, v.label, v.action, v.params,
     v.interval_sec, v.cron_expr, v.enabled, v.note, v.run_once, v.actor, v.stopped ?? null]);
  return r.rows[0];
}

// 부분 수정 — COALESCE($n, col) 로 미제공 키는 보존. cron_expr 만 3상태(미제공=보존 / ""=해제 / 값=설정)라
//  $6(제공 여부) 플래그로 CASE 분기한다(COALESCE 로는 '명시적 NULL' 을 표현할 수 없다).
export async function updateCronJob(v: CronJobUpdate, checked: CronJobState): Promise<CronJobRow & CronJobState> {
  const r = await dataStores.agents(itemsPool).query(
    `UPDATE org_cron SET
       label=COALESCE($2,label), action=COALESCE($3,action),
       params=COALESCE($4,params), interval_sec=COALESCE($5,interval_sec),
       cron_expr = CASE WHEN $6::boolean THEN $7::text ELSE cron_expr END,
       enabled=COALESCE($8,enabled), note=COALESCE($9,note), run_once=COALESCE($11,run_once),
       max_fail_streak=COALESCE($12,max_fail_streak),
       -- #1675 ④ — **사람이 다시 켜면 서킷 브레이커를 초기화한다.** 안 그러면 streak 가 임계 직전인 채로
       --  재개되어 한 번만 더 실패해도 즉시 다시 꺼진다(사람 눈엔 "켜도 안 켜진다"로 보인다).
       --  끄는 방향(enabled=false)에는 손대지 않는다 — 자동 정지 흔적을 사람 조작이 지우면 안 된다(settled 를 준 앱 예약만 지운다).
       fail_streak = CASE WHEN $8::boolean IS TRUE THEN 0 ELSE fail_streak END,
       auto_disabled_at = CASE WHEN $8::boolean IS TRUE OR $14::boolean THEN NULL ELSE auto_disabled_at END,
       auto_disabled_reason = CASE WHEN $8::boolean IS TRUE OR $14::boolean THEN NULL ELSE auto_disabled_reason END,
       -- 실행이 달라지는 경우만 새 판을 만든다. 제목이나 메모를 쓴 뒤에도 이미 시작한 1회 작업의 완료가 남아야 한다.
       version=version + CASE WHEN (action,params,interval_sec,cron_expr,enabled,run_once,max_fail_streak)
         IS DISTINCT FROM (COALESCE($3,action),COALESCE($4,params),COALESCE($5,interval_sec),
           CASE WHEN $6::boolean THEN $7::text ELSE cron_expr END,COALESCE($8,enabled),
           COALESCE($11,run_once),COALESCE($12,max_fail_streak)) THEN 1 ELSE 0 END,
       updated_at=now(), updated_by=$10
     WHERE id=$1 AND tenant_id=${TENANT_DEFAULT_EXPR} AND ${CRON_DEFINITION}=$13::jsonb RETURNING *`,
    [v.id, v.label, v.action,
     v.params,
     v.interval_sec, v.cron_provided, v.cron_expr,
     v.enabled, v.note, v.actor, v.run_once, v.max_fail_streak ?? null, cronDefinition(checked), v.settled === true]);
  if (!r.rowCount) throw cronChanged();
  return r.rows[0];
}

/** 잡의 params 에서 칸 하나만 뺀다 — 나머지 설정은 그대로다. */
export async function dropCronJobParam(id: string, param: string, actor: string | null): Promise<void> {
  await dataStores.agents(itemsPool).query(
    `UPDATE org_cron SET params = COALESCE(params,'{}'::jsonb) - $3::text, updated_at=now(), updated_by=$2
      WHERE id=$1`, [id, actor, param]);
}

// 삭제 — 지운 행이 있었으면 true(없는 id 도 에러가 아니다: 관리탭은 멱등 삭제).
export async function deleteCronJob(id: string, checked?: CronJobState): Promise<boolean> {
  const r = await dataStores.agents(itemsPool).query(`DELETE FROM org_cron WHERE id=$1 AND tenant_id=${TENANT_DEFAULT_EXPR}
    AND ($2::jsonb IS NULL OR ${CRON_DEFINITION}=$2::jsonb)`, [id, checked ? cronDefinition(checked) : null]);
  if (!r.rowCount && checked) throw cronChanged();
  return (r.rowCount ?? 0) > 0;
}

// 정기 작업의 변경은 예약 저장소만 맡는다. 앱은 자기 종류와 바꿀 글, 자신이 멈춘 작업 번호를 준다.
type CronDb = Pick<typeof itemsPool,"query">;
/** 앱이 심은 글이 글자 그대로 남아 있는 행만 새 글로 바꾼다. */
export async function retextCronJobs(db:CronDb,column:"label"|"note",actions:readonly string[],was:readonly string[],next:readonly string[]) {
  if(was.length!==next.length) throw new Error("바꿀 정기 작업의 설명 개수가 맞지 않습니다.");
  const col=column==="note" ? "note" : "label";
  return (await dataStores.agents(db).query(`UPDATE org_cron c SET ${col}=m.now FROM unnest($1::text[],$2::text[]) AS m(old,now)
    WHERE c.${col}=m.old AND c.action=ANY($3::text[])`,[was,next,actions])).rowCount??0;
}

/** AI 계정을 쓸 수 없어 서버가 멈춘 행만 다시 켠다. 사람이 끈 것과 거듭 실패해 멈춘 것은 그대로 둔다. */
export async function resumeLoginStoppedJobs(db:CronDb,actions:readonly string[],ids:readonly string[]) {
  if(!ids.length) return;
  await dataStores.agents(db).query(`UPDATE org_cron SET enabled=true,fail_streak=0,auto_disabled_at=NULL,
    auto_disabled_reason=NULL,updated_at=now()
    WHERE action=ANY($2::text[]) AND NOT enabled AND auto_disabled_reason LIKE '위탁 #% 자격 실패:%'
      AND id=ANY($1::text[])`,[ids,actions]);
}
