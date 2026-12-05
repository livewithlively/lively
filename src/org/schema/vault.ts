// 암호 관리(#5918) — 사이트 로그인 칸(vault_item) · 값을 받을 기기(vault_device) · 쓴 기록(vault_use).
//  ⚠ 값은 secret-box 로 잠근 _enc 칸에만 있다. 세 표 모두 db_query 에서 막는다(db/firewall.ts DENIED_TABLES).
//  tenant_id 는 다른 표처럼 ensureTenantColumn 이 붙인다(이 DDL 엔 적지 않는다).
import type pg from "pg";

export async function initVault(pool: pg.Pool): Promise<void> {
  //  vault_item — owner = member:<id>(나만) | team:<id>(그 팀). hosts = 넣어도 되는 사이트. ai_policy = always | ask | never.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vault_item(
      id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      title TEXT NOT NULL,
      hosts TEXT[] NOT NULL DEFAULT '{}'::text[],
      username_enc TEXT,
      password_enc TEXT,
      otp_enc TEXT,
      note TEXT,
      ai_policy TEXT NOT NULL DEFAULT 'ask',
      created_by TEXT,
      updated_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_used_at TIMESTAMPTZ
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS vault_item_owner_idx ON vault_item(owner);`);
  //  vault_device — 구성원의 데스크톱 앱 하나. 공개 열쇠 둘(값 받기 X25519 · 서명 Ed25519)만 — 개인 열쇠는 그 기기의 키체인에만 있다.
  //   key_id = 서명 공개 열쇠 지문 앞 24자(기기도 같은 식으로 제 번호를 안다).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vault_device(
      id TEXT PRIMARY KEY,
      member_id TEXT NOT NULL,
      key_id TEXT NOT NULL,
      label TEXT NOT NULL,
      enc_pub TEXT NOT NULL,
      sign_pub TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_seen_at TIMESTAMPTZ,
      revoked_at TIMESTAMPTZ,
      revoked_by TEXT
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS vault_device_member_idx ON vault_device(member_id, key_id);`);
  //  vault_use — AI 가 칸을 쓰려 한 기록(값은 없다). outcome = sent(기기로 보냄) · filled · declined(사람이 거절) · refused(규칙이 막음) · failed.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vault_use(
      id BIGSERIAL PRIMARY KEY,
      item_id TEXT NOT NULL,
      member_id TEXT NOT NULL,
      session_id TEXT,
      field TEXT NOT NULL,
      host TEXT,
      outcome TEXT NOT NULL,
      reason TEXT,
      at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS vault_use_item_idx ON vault_use(item_id, id DESC);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS vault_use_at_idx ON vault_use(at);`);
}
