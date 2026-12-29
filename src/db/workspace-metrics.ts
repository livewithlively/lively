import { workspaceOperations } from "./workspace-operations.js";

// 웍스가 제공하는 읽기 전용 통계. 새 집계 기준은 기존 함수의 뜻을 바꾸지 않고 다음 판에 추가한다.
// 날짜 경계는 한국 시각, 구간은 [시작, 끝)이다. 원문·호출 인자·오류 문구는 결과에 포함하지 않는다.
/** 기계가 연 세션인가 — sessions/session-kind.ts isMachineSession 과 같은 네 종류. 표지가 없으면 사람 세션으로 본다.
 *  상시 · 보조 세션을 사람이 지우면 상자 기록과 함께 표지도 사라져, 그 대화는 그때부터 사람 세션으로 세어진다. */
const MACHINE = `(s.run_kind IS NOT DISTINCT FROM 'task' OR EXISTS (
   SELECT 1 FROM org_session_conv v JOIN org_session_state b ON b.tenant_id=v.tenant_id AND b.id=v.box_id
    WHERE v.tenant_id=s.tenant_id AND v.conv_uuid=s.session_id AND b.kind IN ('task','auxiliary','managed','collect')))`;

/**
 * AI 가 MCP 로 부른 것만 남긴다. 에이전트 작업, 앱 화면(app-ui · app-front), 앱의 REST 호출도 같은 표에 적는다.
 * 앱 화면은 열어 두기만 해도 도구를 거듭 부르는 것이 있다.
 */
const BY_AI = "source='mcp' AND agent_job IS NULL AND coalesce(harness,'') NOT IN ('app-ui','app-front','rest')";

/**
 * $1 테넌트. 지식은 가입할 때 넣어 주는 것(updated_by='system')과 세션 주입 문구(injection='always')를 뺀다.
 * 세션은 대화 하나를 한 번만 센다 — 다른 컴퓨터에서 이어 가면 같은 대화가 컴퓨터마다 한 줄씩 있다.
 */
const STOCK_SQL = `
SELECT metric,(at AT TIME ZONE 'Asia/Seoul')::date::text AS day,count(*) AS n FROM (
 SELECT 'knowledge' AS metric,created_at AS at FROM knowledge
  WHERE tenant_id=$1 AND lifecycle='active' AND injection<>'always' AND coalesce(updated_by,'')<>'system'
 UNION ALL
 SELECT 'source',created_at FROM source WHERE tenant_id=$1 AND lifecycle='active'
 UNION ALL
 SELECT 'project',created_at FROM project
  WHERE tenant_id=$1 AND level='project' AND trashed_at IS NULL AND folder IS DISTINCT FROM '__board_anchor__'
 UNION ALL
 SELECT 'session',min(s.first_seen) FROM session s
  WHERE s.tenant_id=$1 AND s.parent_session_id IS NULL AND NOT ${MACHINE} GROUP BY s.session_id
) made GROUP BY 1,2`;

/** $1 테넌트 · $2 이상 · $3 미만. 예약 작업의 호출은 가를 표지가 없어 들어간다. */
const TOOL_SQL = `
SELECT tool,(called_at AT TIME ZONE 'Asia/Seoul')::date::text AS day,count(*) AS n,count(*) FILTER (WHERE NOT ok) AS failed
 FROM mcp_call_log WHERE tenant_id=$1 AND called_at>=$2 AND called_at<$3 AND ${BY_AI}
 GROUP BY 1,2`;

/**
 * $1 테넌트 · $2 이상 · $3 미만. 10분 칸은 한국시간 자정과 맞물려 한 칸이 두 날짜에 걸치지 않는다.
 * opened 는 first_seen 을 보지 않는다 — 그 값은 처음 올라온 조각의 끝 시각이라 대화의 시작보다 늦다.
 * jobs 를 먼저 추린다 — 호출마다 그 사람의 예약 작업 이력을 전부 견주면 이력이 긴 곳에서 제한 시간을 넘긴다.
 */
const MINUTES_SQL = `
WITH opened AS (
 SELECT s.node_id,s.session_id,s.owner,NOT ${MACHINE} AS human FROM session s
  WHERE s.tenant_id=$1 AND s.owner IS NOT NULL AND s.parent_session_id IS NULL AND s.last_seen>=$2
), talk AS (
 SELECT o.owner AS member,floor(extract(epoch FROM m.ts)/600)::bigint AS slot,bool_or(o.human) AS human
  FROM opened o JOIN session_msg m ON m.tenant_id=$1 AND m.node_id=o.node_id AND m.session_id=o.session_id
  WHERE m.ts>=$2 AND m.ts<$3 AND m.role IN ('user','assistant') GROUP BY 1,2
), jobs AS MATERIALIZED (
 SELECT requester,started_at,coalesce(finished_at,started_at+timeout_sec*interval '1 second') AS ended_at FROM org_task
  WHERE tenant_id=$1 AND started_at<$3 AND coalesce(finished_at,started_at+timeout_sec*interval '1 second')>=$2
), calls AS (
 SELECT DISTINCT l.actor AS member,floor(extract(epoch FROM l.called_at)/600)::bigint AS slot FROM mcp_call_log l
  WHERE l.tenant_id=$1 AND l.called_at>=$2 AND l.called_at<$3 AND ${BY_AI} AND l.actor IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.requester=l.actor AND l.called_at BETWEEN j.started_at AND j.ended_at)
), active AS (
 SELECT member,slot FROM talk WHERE human
 UNION
 SELECT member,slot FROM calls c WHERE NOT EXISTS (SELECT 1 FROM talk t WHERE t.member=c.member AND t.slot=c.slot)
)
SELECT (to_timestamp(slot*600) AT TIME ZONE 'Asia/Seoul')::date::text AS day,count(*)*10 AS n FROM active GROUP BY 1`;

// 서비스 계정과의 연결은 호출 측에서 한다. 웍스 내부 식별자와 신호 종류별 집계만 제공한다.
const SIGNAL_SQL = `
WITH hits(member,at,signal) AS (
 SELECT actor,called_at,CASE
   WHEN NOT ok THEN 'mcp.error'
   WHEN tool IN ('session_task','session_rename','whoami','browser_status','context_overview','project_rename_v6','project_set_repos_v6','activity_log') THEN 'mcp.meta'
   WHEN harness ILIKE '%claude%' THEN 'mcp.claude'
   WHEN harness ILIKE '%codex%' THEN 'mcp.codex'
   WHEN harness ILIKE '%gpt%' THEN 'mcp.gpt'
   WHEN harness IN ('antigravity','grok','opencode','cursor','cline','windsurf') THEN 'mcp.other'
   ELSE 'mcp.unknown' END
 FROM mcp_call_log WHERE tenant_id=$1 AND called_at >= $2 AND agent_job IS NULL AND source='mcp'
 UNION ALL
 SELECT owner,last_prompt_at,'prompt' FROM org_session_state WHERE tenant_id=$1 AND last_prompt_at >= $2 AND coalesce(kind,'human')='human'
 UNION ALL
 SELECT owner,last_seen,'session' FROM session WHERE tenant_id=$1 AND last_seen >= $2 AND run_kind='human' AND parent_session_id IS NULL
 UNION ALL
 SELECT requester,ended_at,CASE status WHEN 'done' THEN 'ai.done' ELSE 'ai.error' END FROM org_app_ai_run
  WHERE tenant_id=$1 AND ended_at >= $2 AND requester_kind='member' AND status IN ('done','failed')
 UNION ALL
 SELECT created_by,created_at,'collector' FROM org_collector WHERE tenant_id=$1 AND created_at >= $2
 UNION ALL
 SELECT started_by,finished_at,CASE status WHEN 'ok' THEN 'import.done' ELSE 'import.error' END FROM connector_run
  WHERE tenant_id=$1 AND finished_at >= $2 AND trigger <> 'cron' AND status IN ('ok','error')
)
SELECT member,signal,(at AT TIME ZONE 'Asia/Seoul')::date::text AS day,min(at) AS first_at,max(at) AS last_at,count(*) AS n
 FROM hits WHERE member IS NOT NULL AND at<=now() AND at<$3 GROUP BY 1,2,3`;

interface Metric {
  key: string;
  columns: string;
  select: string | readonly string[];
  args: string;
}

const metrics: readonly Metric[] = [
  { key: "stock", columns: "metric text,day text,n bigint", select: STOCK_SQL, args: "uuid" },
  { key: "tools", columns: "tool text,day text,n bigint,failed bigint", select: TOOL_SQL, args: "uuid,timestamptz,timestamptz" },
  { key: "minutes", columns: "day text,n bigint", select: MINUTES_SQL, args: "uuid,timestamptz,timestamptz" },
  { key: "signals", columns: "member text,signal text,day text,first_at timestamptz,last_at timestamptz,n bigint",
    select: SIGNAL_SQL, args: "uuid,timestamptz,timestamptz" },
  ...workspaceOperations,
];

// CREATE OR REPLACE는 이전 EXECUTE 권한을 보존한다. 관리 대상은 아래의 아홉 함수에
// 직접 부여된 실행 권한뿐이다. 함수의 소유자, 원본 표의 권한, 다른 함수는 바꾸지 않는다.
function revokeReaders(signature: string): string {
  return `DO $access$
DECLARE old_reader text;
BEGIN
  IF pg_catalog.to_regprocedure('${signature}') IS NULL THEN RETURN; END IF;
  REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC;
  FOR old_reader IN
    SELECT DISTINCT r.rolname
      FROM pg_catalog.pg_proc p
      CROSS JOIN LATERAL pg_catalog.aclexplode(p.proacl) acl
      JOIN pg_catalog.pg_roles r ON r.oid=acl.grantee
     WHERE p.oid=pg_catalog.to_regprocedure('${signature}')
       AND acl.grantee<>p.proowner AND acl.privilege_type='EXECUTE'
  LOOP
    EXECUTE pg_catalog.format('REVOKE EXECUTE ON FUNCTION ${signature} FROM %I', old_reader);
  END LOOP;
END;
$access$;`;
}

/** 설정 미공급은 관리하지 않는 DB, 빈 값 명시는 조회 권한 해제이다.
 * 회수와 새 역할 부여는 한 질의로 보낸다. 새 역할이 없으면 전체가 취소된다. */
export function workspaceMetricsDDL(reader?: string): string {
  if (reader === undefined) return "";
  if (reader !== "" && (!/^[a-z_][a-z0-9_]{0,62}$/.test(reader) || reader === "public")) {
    throw new Error("웍스 통계 조회 역할을 확인하세요.");
  }
  const scoped = (sql: string) => `SELECT $1, summary.* FROM (${sql}) AS summary
    WHERE $1=nullif(current_setting('app.tenant_id',true),'')::uuid`;
  return metrics.map(({ key, columns, select, args }) => {
    const signature = `public.lively_workspace_${key}_v1(${args})`;
    if (!reader) return revokeReaders(signature);
    const body = typeof select === "string" ? scoped(select) : `BEGIN
      ${select.map(sql => `BEGIN
        RETURN QUERY ${scoped(sql)};
      EXCEPTION WHEN undefined_column OR undefined_table THEN NULL;
      END;`).join("\n")}
    END;`;
    return `CREATE OR REPLACE FUNCTION ${signature}
RETURNS TABLE (tenant_id uuid,${columns})
LANGUAGE ${typeof select === "string" ? "sql" : "plpgsql"} STABLE SECURITY INVOKER
SET search_path=pg_catalog,public,pg_temp
SET row_security=on
AS $metric$
  ${body}
$metric$;
${revokeReaders(signature)}
GRANT EXECUTE ON FUNCTION ${signature} TO "${reader}";`;
  }).join("\n");
}
