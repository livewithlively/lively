/** 운영 화면이 쓰는 최소 항목. 세션 제목과 종료 사유는 권한을 확인한 자원 상세에서만 쓴다.
 * 집계, 청구, 휴면 판정은 이 상세 함수를 호출하지 않는다. */
export const workspaceOperations = [
  {
    key: "visit", args: "uuid", columns: "last_visit timestamptz",
    select: `SELECT greatest(max(s.last_used_at),max(s.created_at)) AS last_visit
      FROM web_session s JOIN org_member m ON m.tenant_id=s.tenant_id AND m.id=s.member_id
      WHERE s.tenant_id=$1 AND m.kind='human'`,
  },
  {
    key: "session_kinds", args: "uuid,text[]", columns: "id text,kind text",
    select: "SELECT id,kind FROM org_session_state WHERE tenant_id=$1 AND id=ANY($2::text[])",
  },
  {
    key: "runtime", args: "uuid",
    columns: "id text,label text,harness text,node_id text,session_host boolean,created_at timestamptz,start_requested_sec bigint,last_busy bigint,last_seen timestamptz,exited_at timestamptz,exit_reason text",
    select: `SELECT s.id,s.label,s.harness,s.node_id,n.session_host,s.created_at,s.created,s.last_busy,s.last_seen,s.exited_at,s.exit_reason
      FROM org_session_state s LEFT JOIN org_node n ON n.tenant_id=s.tenant_id AND n.id=s.node_id
      WHERE s.tenant_id=$1`,
  },
  {
    key: "embedding_settings", args: "uuid", columns: "configured boolean,model text,dimensions text,paused boolean",
    select: `SELECT lower(coalesce(embedding_config->>'provider','off'))='http',
        CASE WHEN jsonb_typeof(embedding_config->'model')='string' THEN embedding_config->>'model' END,
        CASE WHEN jsonb_typeof(embedding_config->'dimensions') IN ('string','number') THEN embedding_config->>'dimensions' END,
        embedding_backfill_paused
      FROM org_runtime_config WHERE tenant_id=$1 AND id=1`,
  },
  {
    key: "embedding_counts", args: "uuid", columns: "target text,total integer,pending integer",
    // 벡터 기능이 없는 표만 건너뛴다. 표 이름과 필터는 입력으로 받지 않는다.
    select: [
      ["knowledge", "t.lifecycle='active'"],
      ["project", "t.folder IS DISTINCT FROM '__board_anchor__'"],
      ["category", "t.state<>'merged' AND t.should IS NOT NULL AND btrim(t.should)<>''"],
    ].map(([table, filter]) => `SELECT '${table}'::text,count(*)::int,
      count(*) FILTER (WHERE t.embedding_vector IS NULL)::int FROM ${table} t WHERE t.tenant_id=$1 AND ${filter}`),
  },
] as const;
