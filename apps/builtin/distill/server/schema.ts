// 증류 앱의 표와 칸. 증류기 · 카테고리 붙이기 · 관리기의 표는 코어의 스키마(src/org/schema/connectors-ingest.ts)에 있다.
//  tenant_id 는 다른 표처럼 ensureTenantColumn 이 붙인다.
import { itemsPool } from "./core.js";

/**
 * 담당 에이전트(#6744). 업무(증류기 · 카테고리 붙이기 행)마다 누가 맡았는지를 agent_key 에 적는다.
 *  ⚠ 배치를 고르고 내는 코드는 이 칸을 읽지 않는다 — 비어 있어도, 칸을 모르는 옛 버전에서도 똑같이 돈다. 읽는 자리는 in-charge.ts 뿐이다.
 *  mail_owner = 비어 있던 메일 업무의 requester 에 정비가 채운 사람. 상시 세션에 넣는 작업은 이 값을 빈칸으로 읽는다(jobs/distill.ts).
 *  org_distill_agent 한 줄 = 이 워크스페이스의 증류를 맡은 에이전트와, 마지막으로 업무를 이은 결과(joined).
 */
export async function initDistillAgent(): Promise<void> {
  await itemsPool.query(`
    ALTER TABLE org_distiller ADD COLUMN IF NOT EXISTS agent_key TEXT;
    ALTER TABLE org_distiller ADD COLUMN IF NOT EXISTS mail_owner TEXT;
    ALTER TABLE org_classifier ADD COLUMN IF NOT EXISTS agent_key TEXT;
    CREATE TABLE IF NOT EXISTS org_distill_agent(
      id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      agent_key TEXT,
      set_by TEXT,
      set_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      joined JSONB);
  `);
}

/**
 * 라이블리 AI로 증류하기(#6128). distill_by = 누가 증류하나(lively | account). 업무가 비었으면 워크스페이스 설정(org_distill_setting)을 따르고, 그것도 비었으면 base_by(계정 서버가 마지막으로 말한 기본값, #6131), 그것도 비었으면 account 다.
 *  org_distill_batch 한 줄 = 지금 도는 배치 하나. 끊기면 여기서 잇는다. reply 에 본문이 들어 있어 배치가 끝나면 줄을 지운다.
 *   saved = 저장한 글(reply.items 의 자리 → 지식 이름), offered = 이 배치에 보여 준 지식, tally = 한 일의 수, closing = 다 하고 닫기만 남은 결과.
 *  ⚠ ON CONFLICT 는 칸이 아니라 제약 이름으로 적는다. 열쇠에 tenant_id 가 붙는지가 표마다 다르다(distiller.ts markStrandedSeen 머리말).
 *  org_distill_trouble = 배치가 다루지 못한 자료. 세 번째에는 혼자 돌려 보고, 그래도 안 되면 넘긴다. 자료가 바뀌면 다시 센다.
 */
export async function initLivelyDistill(): Promise<void> {
  await itemsPool.query(`
    ALTER TABLE org_distiller ADD COLUMN IF NOT EXISTS distill_by TEXT;
    CREATE TABLE IF NOT EXISTS org_distill_setting(
      id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      distill_by TEXT,
      rest_until TIMESTAMPTZ,
      rest_why TEXT,
      set_by TEXT,
      set_at TIMESTAMPTZ NOT NULL DEFAULT now());
    ALTER TABLE org_distill_setting ADD COLUMN IF NOT EXISTS base_by TEXT;
    ALTER TABLE org_distill_setting ADD COLUMN IF NOT EXISTS base_from TEXT;
    CREATE TABLE IF NOT EXISTS org_distill_batch(
      task_id BIGINT PRIMARY KEY REFERENCES org_task(id) ON DELETE CASCADE,
      distiller_id INT,
      source_ids INT[] NOT NULL,
      audience TEXT NOT NULL,
      again BOOLEAN NOT NULL DEFAULT false,
      step INT NOT NULL DEFAULT 0,
      reply JSONB,
      offered TEXT[] NOT NULL DEFAULT '{}',
      saved JSONB NOT NULL DEFAULT '{}'::jsonb,
      tally JSONB NOT NULL DEFAULT '{}'::jsonb,
      closing JSONB);
    CREATE TABLE IF NOT EXISTS org_distill_trouble(
      source_id INT PRIMARY KEY REFERENCES source(id) ON DELETE CASCADE,
      fails INT NOT NULL,
      why TEXT,
      at TIMESTAMPTZ NOT NULL DEFAULT now());
  `);
}
