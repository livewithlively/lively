// 대화가 끝났는데 끝 보고를 받지 못한 요청을 찾는다. 닫는 쪽(session-ledger)과 정비를 돌릴지 정하는 쪽(sweep-targets)이 같은 조건을 쓴다.
//  10분 안에 다시 열거나 새 번호로 이으면 하던 요청에 이어 적으므로 그만큼 기다린다. 답을 기다리다 시스템이 끈 대화는 화면이 이레 동안 답을 받으므로(web/session-status.ts) 그만큼 기다린다.
//  끝난 기록이 있고 그 뒤로 보고가 없을 때만 고른다. 끝난 기록이 없으면 아직 하고 있을 수 있다. 끝난 뒤에 받은 요청은 같은 창에서 다시 띄운 AI의 것이다.
//  기동 직후의 오류(prov)는 셸이 남아 이어질 수 있어 근거로 삼지 않는다.
/** over는 대화가 실제로 끝난 때다. 그 기록이 없거나 그 뒤에도 보고가 왔으면 마지막으로 보고한 때다. */
export const ENDED_TURNS = `SELECT s.session_id AS seat,r.id::text AS id,r.session_id AS root,r.current_event AS event,r.state,r.updated_at::text AS at,
    (CASE WHEN r.updated_at<=d.ended+interval '1 minute' THEN d.ended ELSE r.updated_at END)::text AS over,
    CASE WHEN e.why IN ('stop','harness_exit') OR (e.why IS NULL AND o.exited_at IS NOT NULL) THEN 'cancelled'
      WHEN e.why IN ('harness_crash','launch_fail') THEN 'failed' ELSE 'interrupted' END AS result
  FROM session_run r JOIN session_run_segment s ON s.run_id=r.id AND s.ended_at IS NULL
    JOIN org_session_state o ON o.id=s.session_id AND o.owner=r.owner
    LEFT JOIN LATERAL (SELECT o.end_note->>'why' AS why,(o.end_note->>'at')::float8 AS at
      WHERE o.end_note->>'why' IS NOT NULL AND o.end_note->>'prov' IS DISTINCT FROM 'true') e ON true
    CROSS JOIN LATERAL (SELECT COALESCE(to_timestamp(e.at),o.exited_at) AS ended) d
  WHERE r.ended_at IS NULL AND COALESCE(r.settings->>'delivery','received')='received' AND (
    (r.updated_at<=d.ended+interval '1 minute' AND s.started_at<=d.ended+interval '5 seconds' AND d.ended<=clock_timestamp()-
      CASE WHEN 'asking' IN (o.stop_note->>'why',o.last_run_state->>'run') AND COALESCE(e.why,'reclaim')='reclaim' THEN interval '7 days' ELSE interval '10 minutes' END)
    OR (o.superseded_by IS NOT NULL AND GREATEST(r.updated_at,o.updated_at)<=clock_timestamp()-interval '10 minutes'))`;
