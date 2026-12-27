// 암호 관리(#5918) — 사이트 로그인 칸(vault_item) · 값을 받을 기기(vault_device) · 쓴 기록(vault_use) · 공유 그룹(vault_group · vault_group_member).
//  ⚠ 값은 secret-box 로 잠근 _enc 칸에만 있다. 다섯 표 모두 db_query 에서 막는다(src/db/firewall.ts DENIED_TABLES).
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
  //  이 컴퓨터에만 두는 개인 로그인(2026-12-06 · local.ts) — store = server(값이 _enc 칸에) | device(값은 그 컴퓨터에만 · _enc 칸은 늘 비었다).
  //   device_key = 값을 가진 컴퓨터의 열쇠 번호(vault_device.key_id) · device_fields = 그 컴퓨터가 알려 준 칸 종류(값 없음).
  //   deleted_at = 무덤표 — 컴퓨터 보관 칸을 지우면 행을 남겨 그 컴퓨터의 동기화가 되살리지 않게 한다(목록 · 넣기에는 안 나온다).
  await pool.query(`ALTER TABLE vault_item ADD COLUMN IF NOT EXISTS store TEXT NOT NULL DEFAULT 'server';`);
  await pool.query(`ALTER TABLE vault_item ADD COLUMN IF NOT EXISTS device_key TEXT;`);
  await pool.query(`ALTER TABLE vault_item ADD COLUMN IF NOT EXISTS device_fields TEXT[] NOT NULL DEFAULT '{}'::text[];`);
  await pool.query(`ALTER TABLE vault_item ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE vault_item ADD COLUMN IF NOT EXISTS device_ts BIGINT;`);
  //  people = 이 계정에 붙인 사람(2026-12-28 원준 «사람이름 좀 붙일 수 있게») — member:<구성원 id> 또는 name:<적은 이름>. 화면의 얼굴 · 이름표일 뿐
  //   누가 볼 수 있나(owner)와는 상관이 없다. 값이 아니라서 잠그지 않는다.
  await pool.query(`ALTER TABLE vault_item ADD COLUMN IF NOT EXISTS people TEXT[] NOT NULL DEFAULT '{}'::text[];`);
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
  //  vault_group — 공유 그룹(2026-12-06 원준 «누구 맘대로 근로팀 금고라고 돼있어?»). 사람이 직접 만들고 이름 짓고 사람을 고른다 —
  //   조직 팀에서 저절로 생기지 않는다. 그룹의 로그인은 owner = group:<id>. 그룹 사람이면 누구나 이름 · 사람을 고친다(공유 폴더처럼).
  //   ⚠ 충돌 대상을 적지 않는다(ON CONFLICT DO NOTHING) — 멀티테넌트 배포에서 PK 가 (tenant_id, …) 로 바뀐다(db/tenant-column.ts).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vault_group(
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_by TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vault_group_member(
      group_id TEXT NOT NULL,
      member_id TEXT NOT NULL,
      added_by TEXT,
      added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (group_id, member_id)
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS vault_group_member_member_idx ON vault_group_member(member_id);`);
  //  다른 컴퓨터 승인(pair.ts) — 2026-12-06 원준 «다른 컴퓨터 접근 … 코드 보고 확인 가능한 방식으로».
  //   서버는 나르기만 한다: 두 컴퓨터의 CPace 값(y_a · y_b · mac_b)과 잠긴 꾸러미(bundle). 번호 · 값은 오지 않는다. 10분 뒤 끝 · 하루 뒤 지운다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vault_pair(
      id TEXT PRIMARY KEY,
      member_id TEXT NOT NULL,
      new_key TEXT NOT NULL,
      old_key TEXT,
      state TEXT NOT NULL,
      y_a TEXT,
      y_b TEXT,
      mac_b TEXT,
      bundle JSONB,
      reason TEXT,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS vault_pair_member_idx ON vault_pair(member_id, created_at DESC);`);
  //  믿는 컴퓨터끼리의 잠긴 우편 — 받는 컴퓨터의 열쇠로 잠기고 보낸 컴퓨터가 서명했다(서버는 열지 못한다). 받은 컴퓨터가 지운다(ack).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vault_mail(
      id TEXT PRIMARY KEY,
      member_id TEXT NOT NULL,
      to_key TEXT NOT NULL,
      from_key TEXT NOT NULL,
      box JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS vault_mail_to_idx ON vault_mail(member_id, to_key, created_at);`);
  //  우편을 놓친 컴퓨터 — 받는 컴퓨터 앞이 꽉 차 건너뛰었거나 30일 지나 지운 적이 있다. 그 컴퓨터 화면에 «다시 가져오기» 를 띄우고,
  //   새 컴퓨터로서 꾸러미를 받아 넣으면(finish received) 지운다. 값 · 우편 내용은 없다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vault_mail_gap(
      member_id TEXT NOT NULL,
      to_key TEXT NOT NULL,
      since TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY(member_id, to_key)
    );
  `);
  //  승인으로 값을 받은 다른 컴퓨터들(값 없음 — 그 컴퓨터가 서명한 메타로만 더해진다). device_key 는 처음 저장한 컴퓨터.
  await pool.query(`ALTER TABLE vault_item ADD COLUMN IF NOT EXISTS device_keys TEXT[] NOT NULL DEFAULT '{}'::text[];`);
}
