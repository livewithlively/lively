// 중앙 Claude 로그인의 만료 알림 발송 기록. 개인 자격은 저장하지 않는다.
import type { Pool } from "pg";
import { ensureCheck } from "./ddl-util.js";

export async function initAiLoginNotice(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS member_ai_login_notice(
      member_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      looked_at TIMESTAMPTZ NOT NULL,
      ends_at TIMESTAMPTZ,
      stage SMALLINT NOT NULL DEFAULT 0,
      PRIMARY KEY (member_id, provider));
    ALTER TABLE member_ai_login_notice ADD COLUMN IF NOT EXISTS sent_stages JSONB NOT NULL DEFAULT '{}'::jsonb;
    ALTER TABLE member_ai_login_notice ADD COLUMN IF NOT EXISTS stop_episode JSONB;
    ${ensureCheck("member_ai_login_notice", { member_ai_login_notice_stage_chk: "stage BETWEEN 0 AND 3" })}
  `);
}
