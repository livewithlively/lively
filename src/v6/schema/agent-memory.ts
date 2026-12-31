// #7052 개인 기억은 지식 저장소의 비공개 문서다. 일반 지식의 전체 색인·위키·내보내기·
//  이전 검색 기록에는 제목도 남기지 않는다. 기존 knowledge.owner_agent는 팀 문서에도 있다.
//  다른 record 표처럼 부팅 때 tenant_id와 테넌트별 제약이 붙는다.
import type { Pool } from "pg";

export async function initV6AgentMemory(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS knowledge_agent_memory (
      id BIGSERIAL PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      owner_agent BIGINT NOT NULL REFERENCES agent(id),
      author TEXT NOT NULL,
      personal_member TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      body_md TEXT NOT NULL,
      derived_from BIGINT[] NOT NULL DEFAULT '{}',
      version INT NOT NULL DEFAULT 1,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS knowledge_agent_memory_owner
      ON knowledge_agent_memory(owner_agent, personal_member, updated_at DESC);
    ALTER TABLE knowledge_agent_memory ADD COLUMN IF NOT EXISTS origin TEXT NOT NULL DEFAULT 'memory';
    ALTER TABLE knowledge_agent_memory ADD COLUMN IF NOT EXISTS origin_ref BIGINT;
    ALTER TABLE knowledge_agent_memory ADD COLUMN IF NOT EXISTS pinned BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE knowledge_agent_memory ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE knowledge_agent_memory ADD COLUMN IF NOT EXISTS history JSONB NOT NULL DEFAULT '[]';

    CREATE TABLE IF NOT EXISTS agent_memory_leadership (
      key TEXT PRIMARY KEY CHECK (key='leader'),
      leader_id BIGINT NOT NULL REFERENCES agent(id),
      target_ids BIGINT[],
      version INT NOT NULL,
      updated_by TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    -- 관리자가 책임자가 다른 담당의 업무 결과까지 열어 준 리더. 지금 리더와 다르면 닫혀 있다.
    ALTER TABLE agent_memory_leadership ADD COLUMN IF NOT EXISTS results_leader_id BIGINT;

    CREATE TABLE IF NOT EXISTS agent_memory_review (
      id BIGSERIAL PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('save','policy','review','feedback','reply')),
      actor TEXT NOT NULL,
      requester TEXT,
      agent_id BIGINT REFERENCES agent(id),
      target_id BIGINT REFERENCES agent(id),
      run_id TEXT,
      purpose TEXT NOT NULL,
      memory_id BIGINT REFERENCES knowledge_agent_memory(id),
      memory_version INT,
      parent_id BIGINT REFERENCES agent_memory_review(id),
      detail JSONB NOT NULL DEFAULT '{}',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS agent_memory_review_target
      ON agent_memory_review(target_id, kind, id DESC);
    CREATE INDEX IF NOT EXISTS agent_memory_review_parent ON agent_memory_review(parent_id);
  `);
}

/**
 * 구판과 공존하거나 일시 복귀할 때만 필요한 호환 처리다. 기존 판도 본문을 쓴 뒤 같은 거래에서
 * change_request를 확정한다. 그때의 실제 본문과 승인자만 가져온다. 제안·반려·전사 원칙은 제외한다.
 * 담당이 낸 판단 기준은 채택한 글을 고정하지 않고 저장하고, 폐기하거나 다른 담당의 글로 바뀌면 보관한다(guidance-memory.ts adoptBelief 와 같다).
 * 새 판은 이미 같은 문서를 저장했으므로 중복 판이 생기지 않는다. 호출자의 행 보안은 그대로 적용한다.
 */
export async function prepareAgentGuidance(pool: Pool):Promise<void> {
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS knowledge_agent_memory_origin
      ON knowledge_agent_memory(tenant_id,owner_agent,origin,origin_ref) WHERE origin_ref IS NOT NULL;
    CREATE OR REPLACE FUNCTION public.agent_guidance_from_release() RETURNS trigger
    LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $fn$
    DECLARE
      entry record;
    BEGIN
      FOR entry IN
        SELECT a.id AS owner_agent,'instruction' AS origin,a.id AS origin_ref,'일하는 방식' AS title,
          CASE WHEN a.instructions_md ~ '[^[:space:]]' THEN a.instructions_md ELSE '' END AS body_md,
          coalesce(a.instructions_md ~ '[^[:space:]]',false) AS pinned,
          NOT coalesce(a.instructions_md ~ '[^[:space:]]',false) AS archived,ARRAY[]::bigint[] AS sources
        FROM public.agent a
        WHERE NEW.kind='agent_change' AND NEW.target_kind='agent' AND a.tenant_id=NEW.tenant_id AND a.id=NEW.target_id
          AND ((NEW.payload->'patch') ? 'instructions_md' OR (NEW.payload->'create') ? 'instructions_md')
        UNION ALL
        SELECT p.agent_id,'principle',p.id,'업무 원칙',p.statement,p.status='active',p.status<>'active',ARRAY[]::bigint[]
        FROM public.principle p
        WHERE NEW.kind='principle_change' AND p.tenant_id=NEW.tenant_id AND p.agent_id=NEW.agent_id
          AND (p.change_request_id=NEW.id OR (p.status='retired' AND p.id::text IN (
            SELECT r->>'id' FROM jsonb_array_elements(NULLIF(NEW.payload->'retire','null'::jsonb)) r
            UNION ALL SELECT a->>'supersedes_id' FROM jsonb_array_elements(NULLIF(NEW.payload->'add','null'::jsonb)) a
          )))
        UNION ALL
        SELECT coalesce(b.id,m.owner_agent),'belief',NEW.target_id,coalesce(b.title,m.title),coalesce(b.claim,m.body_md),false,b.id IS NULL,coalesce(b.sources,ARRAY[]::bigint[])
        FROM (SELECT a.id,left(b.question,120) AS title,v.claim,
              ARRAY(SELECT DISTINCT e.source_id::bigint FROM public.belief_evidence e
                WHERE e.tenant_id=b.tenant_id AND e.belief_id=b.id AND e.source_id IS NOT NULL AND e.status='active') AS sources
            FROM public.belief b JOIN public.belief_version v ON v.tenant_id=b.tenant_id AND v.belief_id=b.id AND v.valid_to IS NULL
              JOIN public.belief_candidate c ON c.tenant_id=b.tenant_id AND c.id=v.candidate_id AND c.status='adopted'
              JOIN public.agent a ON a.tenant_id=b.tenant_id AND c.created_by='agent:'||a.key
            WHERE b.tenant_id=NEW.tenant_id AND b.id=NEW.target_id AND b.kind IN ('criterion','fact') AND b.status='active'
              AND v.state='claim' AND v.claim ~ '[^[:space:]]') b
          FULL JOIN (SELECT d.owner_agent,d.title,d.body_md FROM public.knowledge_agent_memory d
            WHERE d.tenant_id=NEW.tenant_id AND d.origin='belief' AND d.origin_ref=NEW.target_id AND NOT d.archived) m ON m.owner_agent=b.id
        WHERE NEW.kind IN ('belief_add','belief_decision','belief_deprecate') AND NEW.target_kind='belief'
      LOOP
        -- 같은 출처 두 건이 처음 승인되는 경우에도 기존 판을 잃지 않는다.
        -- 중재자를 명시하지 않아 단일 웍스와 공용 저장소에서 같은 구문을 사용한다.
        INSERT INTO public.knowledge_agent_memory
          (tenant_id,name,owner_agent,origin,origin_ref,title,body_md,pinned,archived,derived_from,author)
        SELECT NEW.tenant_id,'memory:'||gen_random_uuid(),entry.owner_agent,entry.origin,
          entry.origin_ref,entry.title,entry.body_md,entry.pinned,entry.archived,entry.sources,NEW.reviewed_by
        WHERE NOT EXISTS (SELECT 1 FROM public.knowledge_agent_memory d
          WHERE d.tenant_id=NEW.tenant_id AND d.owner_agent=entry.owner_agent
            AND d.origin=entry.origin AND d.origin_ref=entry.origin_ref)
        ON CONFLICT DO NOTHING;
        IF NOT FOUND THEN
          UPDATE public.knowledge_agent_memory m
          SET body_md=entry.body_md,archived=entry.archived,
              -- 판단 기준은 사람이 고정해 둔 상태를 유지한다.
              pinned=entry.pinned OR (entry.origin='belief' AND m.pinned AND NOT m.archived AND NOT entry.archived),
              derived_from=ARRAY(SELECT DISTINCT s FROM unnest(m.derived_from||entry.sources) s ORDER BY s),
              author=NEW.reviewed_by,updated_at=now(),version=m.version+1,
              history=m.history||jsonb_build_array(to_jsonb(m)-'history'-'tenant_id')
          WHERE m.tenant_id=NEW.tenant_id AND m.owner_agent=entry.owner_agent
            AND m.origin=entry.origin AND m.origin_ref=entry.origin_ref AND m.personal_member=''
            AND ((m.body_md,m.archived) IS DISTINCT FROM (entry.body_md,entry.archived)
              OR (entry.origin<>'belief' AND m.pinned<>entry.pinned) OR NOT m.derived_from @> entry.sources);
        END IF;
      END LOOP;
      RETURN NULL;
    END
    $fn$;
  `);
}

/** 에이전트 앱은 확정한 변경만 지식 저장소에 넘긴다. 기존 표의 구판 읽기 보정은 처음 한 번만 실행한다. */
export async function registerAgentGuidanceBridge(pool: Pool):Promise<void> {
  await pool.query(`
    DO $install$
    DECLARE
      installed text := (SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid='public.change_request'::regclass
        AND tgname='agent_guidance_from_release');
    BEGIN
      IF installed IS NULL OR installed NOT LIKE '%belief_decision%' THEN
        DROP TRIGGER IF EXISTS agent_guidance_from_release ON public.change_request;
        CREATE TRIGGER agent_guidance_from_release AFTER UPDATE OF status ON public.change_request
          FOR EACH ROW WHEN (NEW.status='applied' AND OLD.status IS DISTINCT FROM NEW.status
            AND NEW.kind IN ('agent_change','principle_change','belief_add','belief_decision','belief_deprecate'))
          EXECUTE FUNCTION public.agent_guidance_from_release();
      END IF;
      IF installed IS NULL THEN
        -- 중간 판을 이미 쓴 웍스만 보정한다. 원문과 연결이 확실한 이전 지침·문서 이름에 한정한다.
        UPDATE public.agent a SET instructions_md=CASE WHEN m.pinned AND NOT m.archived THEN m.body_md END
          FROM public.knowledge_agent_memory m
          WHERE m.tenant_id=a.tenant_id AND m.owner_agent=a.id AND m.personal_member=''
            AND m.origin='instruction' AND m.origin_ref=a.id
            AND (a.instructions_md IS NULL OR a.instructions_md=m.history->0->>'body_md')
            AND a.instructions_md IS DISTINCT FROM CASE WHEN m.pinned AND NOT m.archived THEN m.body_md END;
        UPDATE public.principle p SET statement=m.body_md FROM public.knowledge_agent_memory m
          WHERE m.tenant_id=p.tenant_id AND m.owner_agent=p.agent_id AND m.personal_member=''
            AND m.origin='principle' AND m.origin_ref=p.id AND p.statement=m.name;
      END IF;
    END
    $install$;
  `);
}

/** 테넌트 격리를 설치한 뒤 실행한다. 기존 원문과 승인·근거 이력은 건드리지 않는다.
 *  전사 원칙, 계량 지표, 결정권은 담당 개인에게 복사하지 않는다. 동일한 출처는 해제·보관한 뒤에도 다시 살리지 않는다. */
export async function migrateAgentGuidance(pool: Pool):Promise<void> {
  await pool.query(`WITH originals AS (
    SELECT a.tenant_id,a.id AS owner_agent,'instruction' AS origin,a.id AS origin_ref,
      a.created_by AS author,'일하는 방식' AS title,a.instructions_md AS body_md,true AS pinned,
      ARRAY[]::bigint[] AS sources,a.updated_at AS changed
    FROM agent a WHERE btrim(coalesce(a.instructions_md,''))<>''
    UNION ALL
    SELECT p.tenant_id,p.agent_id,'principle',p.id,p.created_by,'업무 원칙',p.statement,true,
      ARRAY[]::bigint[],p.valid_from
    FROM principle p WHERE p.agent_id IS NOT NULL AND p.status='active'
    UNION ALL
    SELECT b.tenant_id,a.id,'belief',b.id,c.created_by,left(b.question,120),v.claim,false,
      ARRAY(SELECT DISTINCT e.source_id::bigint FROM belief_evidence e
        WHERE e.tenant_id=b.tenant_id AND e.belief_id=b.id AND e.source_id IS NOT NULL AND e.status='active'),v.valid_from
    FROM belief b JOIN belief_version v ON v.tenant_id=b.tenant_id AND v.belief_id=b.id AND v.valid_to IS NULL
      JOIN belief_candidate c ON c.tenant_id=b.tenant_id AND c.id=v.candidate_id AND c.status='adopted'
      JOIN agent a ON a.tenant_id=b.tenant_id AND c.created_by='agent:'||a.key
    WHERE b.kind IN ('criterion','fact') AND b.status='active' AND v.state='claim' AND btrim(v.claim)<>''
    )
    INSERT INTO knowledge_agent_memory (tenant_id,name,owner_agent,author,title,body_md,origin,origin_ref,pinned,derived_from,updated_at)
    SELECT x.tenant_id,'memory:'||gen_random_uuid(),x.owner_agent,x.author,x.title,x.body_md,x.origin,x.origin_ref,x.pinned,
      x.sources,COALESCE(x.changed,now())
    FROM originals x WHERE NOT EXISTS (
      SELECT 1 FROM knowledge_agent_memory m WHERE m.tenant_id=x.tenant_id AND m.owner_agent=x.owner_agent
        AND m.origin=x.origin AND m.origin_ref=x.origin_ref) ON CONFLICT DO NOTHING`);
}
