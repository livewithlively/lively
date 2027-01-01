// 자료나 과업을 저장할 때 같은 거래에 발행할 번호를 남긴다. 수신 권한은 접수와 실행 때 각각 다시 확인한다.
import type { Db } from "../db/client.js";
import { itemsPool } from "../db/client.js";
import { dataStores } from "../db/data-stores.js";
import type { Signal } from "../agent-runtime/work-trigger.js";
import type { WriteCtx } from "../v6/content-audit.js";
import { logger } from "../log.js";

type Product = "projects" | "company-brain";
type Origin = NonNullable<WriteCtx["origin"]>;
type Cause = {
  runId?: string;
  scheduled?: boolean;
  jobId?: number;
  user?: Pick<NonNullable<Origin["user"]>,"userId"|"appId"|"appServer"|"appAddress"|"appJobId"|"appCallId">;
};
// 사건을 기록하는 순간의 업무와 접수 직전 업무를 같은 표현으로 비교한다.
// t와 a는 각 조회의 호출 규칙과 담당이다. 본문은 웍스 데이터베이스를 벗어나지 않는다.
export const PRODUCT_DUTY_VERSION_SQL = `(
  SELECT encode(sha256(convert_to(duty::text,'UTF8')),'hex')
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(a.routines)='array' THEN a.routines ELSE '[]'::jsonb END) duty
  WHERE duty->>'key'=t.spec->>'duty' AND duty->>'enabled' IS DISTINCT FROM 'false'
  LIMIT 1
)`;

export type ProductRecipients = readonly [agent:string,key:string,revision:number,installation:string,duty:string|null][];

type Pending = {
  event_id: string;
  app_id: Product;
  signal: Signal;
  cause: Cause;
  recipients: ProductRecipients;
  attempts: number;
};

/** 임의의 사용자 객체나 실행 내용을 저장하지 않는다. 앱 호출의 부모는 서버쪽 번호로만 복원한다. */
function safeCause(origin: Origin): Cause {
  const u=origin.user;
  return {
    runId: origin.runId ?? u?.run?.run, jobId: origin.jobId, scheduled: origin.scheduled,
    user: u && { userId:u.userId, appId:u.appId, appServer:u.appServer, appAddress:u.appAddress,
      appJobId:u.appJobId, appCallId:u.appCallId },
  };
}

// 새 판이 표를 만들기 전에 요청을 받는 동안에는 알릴 것을 남기지 않고 저장만 한다.
const ready=async(db:Db)=>!!(await db.query("SELECT to_regclass('agent_event_outbox') IS NOT NULL AS ready")).rows[0]?.ready;

/** 같은 이름으로 다시 설치·재구독한 앱은 변경 전에 발행된 사실을 뒤늦게 받지 않는다.
 * 동기화는 바뀐 뒤에 도착하므로 바깥에서 바뀐 시각(changedAt)을 준다. 그보다 늦게 만든 구독에는 보내지 않는다.
 * 바깥 시계는 분 단위로 잘리기도 해 1분의 차이는 넘긴다. 담당(assignee)이 있는 사건은 그 담당 에이전트의 구독만 남긴다. */
export async function stageProductEvent(db:Db, app:Product, message:Signal|null, origin?:Origin, changedAt?:string):Promise<string | undefined> {
  if (!message || !origin || origin.user?.appAddress==="draft" ||
    !(origin.user?.userId || origin.runId || origin.jobId || origin.scheduled)) return;
  if (!await ready(db)) return;
  const result=await dataStores.agents(db).query(`
    INSERT INTO agent_event_outbox(event_id,app_id,signal,cause,recipients)
    SELECT $1,$2,$3::jsonb,$4::jsonb,
      jsonb_agg(jsonb_build_array(t.agent_key,t.key,t.revision,t.app_install,${PRODUCT_DUTY_VERSION_SQL}))
    FROM agent_work_trigger t JOIN agent a ON a.tenant_id=t.tenant_id AND a.key=t.agent_key
    WHERE NOT t.archived AND NOT t.locked AND t.spec->>'kind'='event' AND t.spec->>'enabled'='true'
      AND t.spec->>'app'=$2 AND t.spec->>'name'=$5
      AND ($6::timestamptz IS NULL OR t.updated_at<=$6::timestamptz+interval '1 minute')
      AND ($7::text IS NULL OR to_jsonb(a)->>'member_id'=$7)
    HAVING count(*)>0
    ON CONFLICT DO NOTHING RETURNING event_id`,
    [message.event_id,app,JSON.stringify(message),JSON.stringify(safeCause(origin)),message.name,changedAt ?? null,message.fields.assignee ?? null]);
  return result.rows[0]?.event_id;
}

/** 한 번에 일부만 맡는다. 외부 권한을 조회할 때는 연결을 붙들지 않는다.
 * 접수 직후 프로세스가 끊겨도 같은 사건 번호로 재접수해 기존 업무 번호를 받는다. */
export async function drainProductEvents(ids?: readonly string[]):Promise<void> {
  if (ids && !ids.length) return;
  try {
    const batch=await dataStores.agents(itemsPool).query<Pending>(`
      WITH ready AS (
        SELECT tenant_id,event_id FROM agent_event_outbox
        WHERE available_at<=now() AND ($1::text[] IS NULL OR event_id=ANY($1))
        ORDER BY available_at,event_id LIMIT 32 FOR UPDATE SKIP LOCKED
      )
      UPDATE agent_event_outbox o SET attempts=o.attempts+1,available_at=clock_timestamp()+interval '2 minutes'
      FROM ready r WHERE o.tenant_id=r.tenant_id AND o.event_id=r.event_id
      RETURNING o.event_id,o.app_id,o.signal,o.cause,o.recipients,o.attempts`,[ids ?? null]);
    if (!batch.rows.length) return;
    const {publishAppEvent}=await import("../agent-runtime/event-queue.js");
    for (const row of batch.rows) {
      try {
        await publishAppEvent(row.app_id,row.signal,row.cause,row.recipients);
        await dataStores.agents(itemsPool).query("DELETE FROM agent_event_outbox WHERE event_id=$1 AND attempts=$2",[row.event_id,row.attempts]);
      } catch (error) {
        const temporary=!(error instanceof Error && "status" in error && [400,403,404,409,410].includes(Number(error.status)));
        logger.warn({ app:row.app_id, name:row.signal.name, id:row.event_id, attempt:row.attempts, temporary,
          type:error instanceof Error ? error.name : "unknown" },
          temporary ? "앱 사건을 다음 정비에서 다시 보냅니다." : "앱 호출의 조건이 달라져 발행을 중단합니다.");
        if (!temporary) {
          await dataStores.agents(itemsPool).query("DELETE FROM agent_event_outbox WHERE event_id=$1 AND attempts=$2",[row.event_id,row.attempts]);
        } else {
          await dataStores.agents(itemsPool).query(`UPDATE agent_event_outbox SET available_at=clock_timestamp()+make_interval(secs=>least(900,5*power(2,least(attempts,8))))
            WHERE event_id=$1 AND attempts=$2`,[row.event_id,row.attempts]);
        }
      }
    }
  } catch (error) {
    // 원본 거래는 이미 끝났다. 접수 실패를 원본 저장 실패로 돌려주면 같은 업무가 새로 생긴다.
    logger.warn({type:error instanceof Error ? error.name : "unknown"}, "앱 사건 접수는 다음 정비에서 이어갑니다.");
  }
}

export const flushProductEvent=(id:string|undefined) => id ? drainProductEvents([id]) : Promise.resolve();
