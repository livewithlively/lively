// 기존 위탁과 정기·대화 업무는 기존 실행 번호를 유지한다. 한 요청의 여러
// 구간을 합칠 때 인증값, 지시문, 답변, 개인 계정 번호와 파일 위치는 조회하지 않는다.
import { z } from "zod";
import { delegatedSettings } from "../agent-runtime/task-report.js";
import { receivedJobSettings } from "../agent-jobs/prepared.js";
import { itemsPool } from "../db/client.js";
import { openingTask } from "../node/task-origin.js";
import { HttpError } from "./rest-util.js";
import type { Capability } from "./types.js";
import type { LivelyUser } from "../context.js";

const shape = {
  agent: z.string().trim().min(1).max(40).regex(/^[^\x00-\x1f]+$/).optional(),
  session: z.string().trim().min(1).max(128).optional(),
  run: z.string().regex(/^[sr][1-9][0-9]{0,17}$/).optional(),
  source: z.string().trim().regex(/^[a-z][a-z0-9_-]{0,39}$/).optional()
    .describe("목록의 시작 경로로 거릅니다. 예를 들어 슬랙 실행은 messenger, 정기 실행은 schedule입니다."),
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).max(1000000).optional(),
};
function parse(raw: unknown) {
  const v = z.object(shape).strict().safeParse(raw);
  if (!v.success) throw new HttpError(400, "조회할 세션이나 실행 번호, 개수를 확인하세요.");
  return v.data;
}
export async function visibleSessionRuns(user: LivelyUser, input: unknown) {
  if (!user.userId || user.appId || user.appServer || (user.toolCeiling != null && !user.run) || user.run?.grant) {
    throw new HttpError(403, "자신이 담당하거나 요청한 실행만 확인할 수 있습니다.");
  }
  const p = parse(input);
  // 위탁이 연 대화의 요청은 위탁의 업무 실행에 적는다. 그 대화의 번호로 물으면 그 업무를 찾는다.
  const task = p.session ? await openingTask((await itemsPool.query("SELECT id,dir,owner FROM org_session_state WHERE id=$1 AND owner=$2",
    [p.session,user.userId])).rows[0] ?? { id: p.session }) : null;
  // 대화에 붙인 에이전트는 구성원 권한으로 본인의 것만 본다. 별도 실행 토큰으로는
  // 본인의 실행 한 건만 열 수 있다. 자동 업무의 책임자는 공개 대상이 없는 경우만 본다.
  const { rows } = await itemsPool.query(`
    WITH visible AS (
      SELECT 's' AS kind,r.id, 's'||r.id AS run,r.session_id AS session,r.state,r.agent_key AS agent,
        r.source,'member' AS identity,r.revision,r.supplements,r.approvals,
        CASE WHEN r.source='schedule' THEN r.settings->>'invocation' ELSE r.source END AS invocation,
        CASE WHEN r.source='schedule' THEN 'schedule' ELSE 'member' END AS authority,
        -- 갈라져 나온 대화가 업무 실행과 겹치게 적힌 기록이면 그 업무를 가리킨다
        COALESCE((SELECT 'r'||(p.settings->>'delegated') FROM session_run p WHERE p.id=r.parent_run),'s'||r.parent_run) AS parent,r.started_at,r.ended_at,r.settings
      FROM session_run r WHERE r.owner=$1 AND $2::text IS NULL
        AND NOT COALESCE(r.settings,'{}'::jsonb) ? 'delegated' -- 업무 실행과 겹치게 적힌 옛 기록(settleDelegatedRuns)
        AND ($3::text IS NULL OR r.session_id=COALESCE(
          (SELECT origin_id FROM session_entry e WHERE e.session_id=$3 AND e.owner=$1),$3))
        AND ($4::text IS NULL OR 's'||r.id=$4)
        AND ($7::text IS NULL OR r.agent_key=$7)
      UNION ALL
      SELECT 'r' AS kind,r.id, 'r'||r.id,'c'||r.conversation_id,r.state,COALESCE(r.agent->>'key',r.asked_agent),
        CASE WHEN r.work->>'delegated' IS NOT NULL THEN COALESCE(r.work->'opening'->>'source','delegate')
          WHEN r.requester->>'trigger'='schedule' AND r.source_event LIKE 'wake:%'
            AND r.requester->>'createdBy' IS NULL AND r.requester->>'asker' IS NOT NULL
            AND r.requester->'actor'->>'kind'='automation' THEN 'manual'
          WHEN r.requester->>'trigger'='message' THEN 'messenger'
          WHEN r.requester->>'appId'='distill' THEN 'collect'
          ELSE r.requester->>'trigger' END,
        CASE WHEN r.work->>'delegated' IS NOT NULL THEN 'member' ELSE r.identity->>'kind' END,
        r.policy_version, (SELECT count(*)::int FROM org_agent_run_input i WHERE i.run_id=r.id AND i.kind='followup'),
        r.approvals,r.requester->>'invocation',r.requester->>'trigger',NULL,COALESCE(r.started_at,r.created_at),r.ended_at,
        (SELECT p.settings FROM agent_run_policy p WHERE p.tenant_id=r.tenant_id AND p.run_id='r'||r.id)
      FROM org_agent_run r WHERE
        (($2::text IS NULL AND ((r.requester_member=$1 AND r.requester->'actor'->>'assurance'='proven')
          OR (r.mode='autonomous' AND r.audience->>'placeKey' LIKE 'lively:work:%'
              AND COALESCE(r.agent->>'key',r.asked_agent) IN (SELECT key FROM agent WHERE sponsor_member=$1))))
        OR ('r'||r.id=$2 AND r.identity->>'memberId'=$1 AND r.ended_at IS NULL))
        AND ($3::text IS NULL OR 'c'||r.conversation_id=$3 OR r.id=(SELECT t.agent_run FROM org_task t WHERE t.id=$9 AND t.requester=$1))
        AND ($4::text IS NULL OR 'r'||r.id=$4)
        AND ($7::text IS NULL OR COALESCE(r.agent->>'key',r.asked_agent)=$7)
    ), mine AS (
      SELECT * FROM visible WHERE $8::text IS NULL OR source=$8
      ORDER BY started_at DESC, kind, id DESC LIMIT $5 OFFSET $6
    )
    SELECT run,session,state,agent,(SELECT a.name FROM agent a WHERE a.key=mine.agent) AS agent_name,source,identity,revision,supplements,approvals,
       CASE WHEN authority='schedule' AND source<>'manual' THEN invocation ELSE COALESCE(invocation,source) END AS invocation,
       authority,parent,started_at,ended_at,settings,
      COALESCE(CASE WHEN kind='s' THEN (SELECT jsonb_agg(jsonb_build_object(
          'n',s.n,'reason',s.reason,'harness',s.harness,'node',s.node_id,'started_at',s.started_at,
          'ended_at',s.ended_at,'settings',to_jsonb(s)->'applied_settings') ORDER BY s.n) FROM session_run_segment s WHERE s.run_id=mine.id)
        ELSE (SELECT jsonb_agg(jsonb_build_object('n',s.n,'reason',s.why,'executor',s.executor,
          'identity',s.identity->>'kind','revision',s.policy_version,'account',COALESCE(s.account->'account'->>'kind',s.account->>'kind'),
          'started_at',s.created_at,'ended_at',s.ended_at,
          'settings',to_jsonb(s)->'applied_settings') ORDER BY s.n) FROM org_agent_run_segment s WHERE s.run_id=mine.id)
        END,'[]'::jsonb) AS segments,
      -- 본인이 지금 열 수 있는 대화만 싣는다. 위탁은 마지막으로 배정한 대화다. 이어진 대화가 있으면 그쪽이다. 지웠거나 휴지통에 있으면 싣지 않는다.
      (WITH RECURSIVE seat AS (
          SELECT o.id,o.owner,o.superseded_by,1 AS n FROM org_session_state o
            WHERE o.id=CASE WHEN mine.kind='s' THEN (SELECT s.session_id FROM session_run_segment s WHERE s.run_id=mine.id ORDER BY s.n DESC LIMIT 1)
              ELSE (SELECT t.session_id FROM org_task t WHERE t.agent_run=mine.id AND t.requester=$1) END
          UNION ALL SELECT o.id,o.owner,o.superseded_by,seat.n+1 FROM seat JOIN org_session_state o ON o.id=seat.superseded_by WHERE seat.n<50)
        SELECT id FROM seat WHERE superseded_by IS NULL AND owner=$1
          AND NOT EXISTS (SELECT 1 FROM org_session_trash t WHERE t.session_id=seat.id)) AS open_session
    FROM mine ORDER BY started_at DESC, kind,id DESC`,
    [user.userId,user.run?.run ?? null,p.session ?? null,p.run ?? null,p.limit ?? 25,p.offset ?? 0,p.agent ?? null,p.source ?? null,task]);
  for (const row of rows) {
    if (row.open_session === null) delete row.open_session;
    if (row.agent_name === null) delete row.agent_name;
    if (!row.run.startsWith("r")) {
      const {delivery,closed}=row.settings ?? {};
      if(row.settings) { delete row.settings.told; delete row.settings.outbox; delete row.settings.counted; }
      if(delivery==="accepted" || delivery==="delivered" || delivery==="received") row.delivery=delivery;
      if(typeof closed==="string") row.closed=closed; // 끝났다는 보고 없이 닫은 까닭(turn-life ClosedWhy)
      continue;
    }
    // 구판 저장소·준비 전 구간은 비어 있다. 앞 구간의 수량을 대신 표시하지 않는다.
    for (const segment of row.segments) {
      const actual = segment.settings?.received === true ? segment.settings : null;
      const parsed = actual?.kind === "delegated" ? delegatedSettings.safeParse(actual) : receivedJobSettings.safeParse(actual);
      if (parsed.success) segment.settings = parsed.data;
      else delete segment.settings;
    }
    // 구판의 배정 수가 실행기에 전달된 수량으로 표시되지 않도록 한다.
    // 앱 배정과 허용 도구 수는 최초 정책의 판정이다.
    if (row.settings?.applied) {
      const { apps, tools } = row.settings.applied;
      row.settings.applied = typeof apps === "number" ? { apps } : {};
      if (typeof tools === "number") row.settings.allowedTools = tools;
    }
    const latest = row.segments.at(-1)?.settings;
    if (latest?.kind === "delegated") row.settings = latest;
    else if (latest) row.settings = {
      ...row.settings, timeoutSec: latest.timeoutSec,
      applied: { ...row.settings?.applied, ...latest.applied },
    };
  }
  return { runs: rows };
}

export const sessionRunsCapability: Capability = {
  name: "session_runs", title: "세션 실행 이력", scope: "memory", mutates: false,
  description: "내 대화와 맡긴 업무의 실행을 조회한다. 세션마다 독립 요청은 각각 한 건이며 승인·보충·재시도·이동은 같은 실행에서 확인한다. 구간의 configuredModel은 지정한 모델이고 reportedModel은 실제로 답한 모델이다. tokensIn은 캐시를 뺀 입력이며, 확인하지 못한 값은 싣지 않는다.",
  input: shape, strictInput: true, expose: { mcp: true, rest: [
    { method: "GET", paths: ["/api/ui/session-runs"], parse: req => {
      const q = req.query ?? {};
      return parse({ ...q, limit: q.limit === undefined ? undefined : Number(q.limit), offset: q.offset === undefined ? undefined : Number(q.offset) });
    } },
  ] },
  handler: (input, user) => visibleSessionRuns(user, input),
};
