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

/** 테넌트 격리를 설치한 뒤 실행한다. 기존 원문과 승인·근거 이력은 건드리지 않는다.
 *  전사 원칙, 계량 지표, 결정권은 담당 개인에게 복사하지 않는다. 동일한 출처는 해제·보관한 뒤에도 다시 살리지 않는다. */
export async function migrateAgentGuidance(pool: Pool):Promise<void> {
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS knowledge_agent_memory_origin
    ON knowledge_agent_memory(tenant_id,owner_agent,origin,origin_ref) WHERE origin_ref IS NOT NULL`);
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
