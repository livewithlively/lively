// 중앙 Claude 로그인의 만료 알림 발송 기록. 개인 자격은 저장하지 않는다.
import type { Pool } from "pg";

export async function initAiLoginNotice(pool: Pool): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS member_ai_login_notice(
      member_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      looked_at TIMESTAMPTZ NOT NULL,
      sent_stages JSONB NOT NULL DEFAULT '{}'::jsonb,
      stop_episode JSONB,
      PRIMARY KEY (member_id, provider));
  `);
}
