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
