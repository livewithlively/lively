// org 스키마 조각 — member-skill(#7117): 구성원이 직접 받은 스킬. 계정에 폴더째 저장해 그 사람의 모든 컴퓨터에 설치한다.
//  · member_skill         사람 × 스킬 한 줄. 지운 줄도 남긴다(deleted_at). 꺼져 있던 컴퓨터가 나중에 켜졌을 때 지워야 할 것을 알 수 있다.
//  · member_skill_device  사람 × 컴퓨터가 마지막으로 알린 설치 상태.
//  팀 스킬(org_harness_asset)과 표를 나눈 까닭은 주인만 보는 내용이기 때문이다. 관리자 화면과 db_query 에서도 읽지 못한다(db/firewall).
//  org_member 로의 FK 는 걸지 않는다(형제 표 member-ai-connector 와 같은 이유: tenant-column 이 PK 를 다시 쓴다).
import type { Pool } from "pg";

export async function initMemberSkill(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS member_skill(
      member_id TEXT NOT NULL,
      id TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      files JSONB NOT NULL DEFAULT '[]'::jsonb,        -- [{path, data(base64), x?}]
      content_hash TEXT NOT NULL,
      memo TEXT NOT NULL DEFAULT '',                   -- 본인만 본다
      enabled BOOLEAN NOT NULL DEFAULT true,
      off_machines JSONB NOT NULL DEFAULT '[]'::jsonb, -- 이 스킬을 쓰지 않는 컴퓨터(machine_id)
      resolve JSONB NOT NULL DEFAULT '{}'::jsonb,      -- 내용이 다른 컴퓨터에서 어느 쪽을 쓸지: machine_id → account | computer
      origin_machine TEXT,
      origin_host TEXT,
      shared_at TIMESTAMPTZ,
      shared_note TEXT NOT NULL DEFAULT '',            -- 팀원에게 보일 설명
      source_member TEXT,                              -- 팀원이 공유한 것을 받았으면 그 사람
      source_hash TEXT,                                -- 받은 때의 내용
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      deleted_at TIMESTAMPTZ,
      PRIMARY KEY (member_id, id));
    CREATE INDEX IF NOT EXISTS member_skill_shared_idx ON member_skill(shared_at) WHERE shared_at IS NOT NULL AND deleted_at IS NULL;
    CREATE TABLE IF NOT EXISTS member_skill_device(
      member_id TEXT NOT NULL,
      machine_id TEXT NOT NULL,
      host TEXT,
      items JSONB NOT NULL DEFAULT '{}'::jsonb,        -- 스킬 id → {s: ok|diff|blocked, why?, hash?}
      at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (member_id, machine_id));
  `);
}
