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
