// 앱 자격 — 관리자가 금고 칸을 한 앱의 서버에 빌려준다(그 앱이 정한 호스트로만). 판정은 apps/app-credential/plan.ts · 행은 store.ts · 부르기는 call.ts.
//
//  ⚠ 자격 **값**은 이 표들에 없다 — 한 줄은 금고 칸의 참조(owner · kind · scope_key)와 그 값을 실을 헤더 이름 · 앞붙임만 갖는다. 값은 앱이 부를 때 금고에서 읽는다.
//  tenant_id 는 다른 표처럼 ensureTenantColumn 이 붙인다 — 자연키 UNIQUE 는 tenant_id 를 앞에 넣어 다시 만들고, 저장소(store.ts)의 upsert 는 그 꼴을 중재자로 쓴다.
//   ⚠ 이 파일(스키마 초기화)에는 tenant_id 중재자를 쓰지 않는다 — 신규 설치에선 이 DDL 이 그 칸보다 먼저 돈다(db/tenant-column.test 가 지킨다).
import type pg from "pg";

export async function initAppCredential(pool: pg.Pool): Promise<void> {
  //  org_app_credential — 자격 한 줄: 앱 하나 ↔ 금고 칸(헤더마다 하나) ↔ 부를 호스트들.
  //   hosts = "api.channel.io"(그 호스트만) · ".notion.com"(notion.com 과 그 아래). headers = [{ name, secret_ref:{owner,kind,scope_key}, prefix }].
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_app_credential(
      id TEXT PRIMARY KEY,
      app_id TEXT NOT NULL,
      enabled BOOLEAN NOT NULL DEFAULT true,
      hosts TEXT[] NOT NULL DEFAULT '{}'::text[],
      headers JSONB NOT NULL DEFAULT '[]'::jsonb,
      note TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_by TEXT
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_app_credential_app_idx ON org_app_credential(app_id);`);
  //  org_app_credential_call — 앱이 자격으로 부른 기록(app_credential_call). 메서드 · 호스트 · 경로(쿼리 없음) · 상태 · 결과만 — 보낸 본문 · 받은 본문은 적지 않는다.
  //   30일이 지나면 지운다(store.logCredentialCall 이 한 시간에 한 번 치운다).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_app_credential_call(
      id BIGSERIAL PRIMARY KEY,
      credential_id TEXT NOT NULL,
      app_id TEXT NOT NULL,
      member TEXT,
      job_id BIGINT,
      method TEXT NOT NULL,
      host TEXT NOT NULL,
      path TEXT NOT NULL,
      status INT,
      ok BOOLEAN NOT NULL DEFAULT false,
      error TEXT,
      ms INT,
      at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_app_credential_call_idx ON org_app_credential_call(credential_id, id DESC);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_app_credential_call_at_idx ON org_app_credential_call(at);`);
}
