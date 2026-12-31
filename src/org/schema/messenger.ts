// 메신저 대화(#6668) — 바깥 메신저(슬랙 …)의 대화를 실행 코어(#6667 agent-runtime)와 잇는 표. 저장소는 messenger/store.ts · 흐름은 messenger/engine.ts.
//  실행의 정본은 실행 코어의 표다. 여기에는 «어디에 보였나 · 어디까지 보였나 · 무엇을 받아 두었나» 만 있다.
//  글(받은 말 · 보인 답)은 일이 끝나면 지운다. 토큰 값은 어디에도 없다(다리 한 줄의 금고 칸 참조로 읽는다).
//  installation_id 는 다리 id(org_slack_bridge.id)다. tenant_id 는 ensureTenantColumn 이 붙이고 UNIQUE 앞에 끼운다 — 이 파일에는 그 칸을 쓰지 않는다.
import type pg from "pg";

export async function initMessenger(pool: pg.Pool): Promise<void> {
  //  대화 하나 — 바깥 자리(DM · 채널의 꼭대기 글)와 실행 코어의 대화 번호. ahead_lines = 실행 코어가 아직 모르는 앞 글(부르지 않은 답글).
  //   lease_* = 이 대화의 받은 일을 차례대로 처리하는 프로세스 하나(게이트웨이가 둘이어도 순서가 섞이지 않게).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_messenger_conversation(
      id BIGSERIAL PRIMARY KEY,
      installation_id TEXT NOT NULL,
      conversation_key TEXT NOT NULL,
      runtime_id TEXT,
      ahead_lines JSONB NOT NULL DEFAULT '[]'::jsonb,
      last_requester TEXT,
      last_ended_at TIMESTAMPTZ,
      lease_until TIMESTAMPTZ,
      lease_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE(installation_id, conversation_key)
    );
  `);
  //  받은 일 — 메신저에 «받았다» 고 답하기 전에 적는다. signal(사람의 말)은 처리하면 지운다. 자리(channel · ts · root · scope)는 남겨 실행의 답할 자리를 찾는다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_messenger_inbox(
      id BIGSERIAL PRIMARY KEY,
      installation_id TEXT NOT NULL,
      event_key TEXT NOT NULL,
      conversation_key TEXT NOT NULL,
      channel TEXT NOT NULL,
      ts TEXT,
      root TEXT,
      scope TEXT,
      sender TEXT NOT NULL,
      signal JSONB,
      done_at TIMESTAMPTZ,
      outcome TEXT,
      attempts INT NOT NULL DEFAULT 0,
      next_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE(installation_id, event_key)
    );
  `);
  //  어느 호출 규칙이 고른 글인가 — 규칙의 하루 횟수를 센다(org/bridge/route-use.ts).
  await pool.query(`ALTER TABLE org_messenger_inbox ADD COLUMN IF NOT EXISTS agent_key TEXT, ADD COLUMN IF NOT EXISTS route_seq INT, ADD COLUMN IF NOT EXISTS route_uid TEXT`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_messenger_inbox_open_idx ON org_messenger_inbox(installation_id, conversation_key, id) WHERE done_at IS NULL;`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_messenger_inbox_at_idx ON org_messenger_inbox(created_at);`);
  //  실행 하나를 보이는 자리와 지금까지 보인 것. view = 실행 코어의 사건을 모은 모습 · finale = 끝에 보일 것 · shown = 메신저에 이미 보인 것(messenger/view.ts).
  //   rev = 다시 그릴 일이 생길 때마다 커지는 수 — 그리던 프로세스가 자리를 놓을 때 견줘, 그사이 온 사건을 놓치지 않는다.
  //   lease_* = 이 실행을 메신저에 그리는 프로세스 하나 · next_at = 다음에 깨울 때 · checked_at = 놓친 사건을 마지막으로 물은 때 · settled_at = 끝까지 보였다.
  //   scope · outside = 답을 볼 사람들의 범위(답의 visibleTo 가 이보다 좁으면 본인에게만 보낸다).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_messenger_run(
      id BIGSERIAL PRIMARY KEY,
      run_id TEXT NOT NULL,
      installation_id TEXT NOT NULL,
      conversation_key TEXT NOT NULL,
      channel TEXT NOT NULL,
      thread TEXT,
      source_ts TEXT,
      scope TEXT NOT NULL,
      outside BOOLEAN NOT NULL DEFAULT false,
      requester TEXT,
      title TEXT,
      ahead INT NOT NULL DEFAULT 0,
      stop_token TEXT NOT NULL,
      stage TEXT NOT NULL DEFAULT 'queued',
      view JSONB NOT NULL,
      finale JSONB,
      shown JSONB NOT NULL,
      caps_off JSONB NOT NULL DEFAULT '[]'::jsonb,
      rev BIGINT NOT NULL DEFAULT 0,
      attempts INT NOT NULL DEFAULT 0,
      error TEXT,
      next_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      checked_at TIMESTAMPTZ,
      lease_until TIMESTAMPTZ,
      lease_by TEXT,
      ended_at TIMESTAMPTZ,
      settled_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE(run_id)
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_messenger_run_open_idx ON org_messenger_run(installation_id, conversation_key) WHERE settled_at IS NULL;`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_messenger_run_stop_idx ON org_messenger_run(stop_token);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_messenger_run_at_idx ON org_messenger_run(created_at);`);
  //  사람에게 건 물음(선택 · 승인) 하나. 단추에는 token 만 실린다 — 무엇을 고르나(options) · 누가 답할 수 있나(answerers) · 언제까지는 여기에만 있다.
  //   posts = 올린 글들의 자리(승인은 승인자마다 하나) · tried_at = 올리려 한 때(있으면 다시 올리기 전에 먼저 찾아본다) · state: new(아직 안 올림) → open(답을 기다림) → sending(답을 넘기는 중) → answered · closed.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_messenger_prompt(
      id BIGSERIAL PRIMARY KEY,
      token TEXT NOT NULL,
      run_id TEXT NOT NULL,
      installation_id TEXT NOT NULL,
      conversation_key TEXT NOT NULL,
      kind TEXT NOT NULL,
      wait_id TEXT NOT NULL,
      approval_id TEXT,
      body JSONB,
      options JSONB NOT NULL DEFAULT '[]'::jsonb,
      multiple BOOLEAN NOT NULL DEFAULT false,
      allow_text BOOLEAN NOT NULL DEFAULT false,
      answerers TEXT[] NOT NULL DEFAULT '{}',
      private BOOLEAN NOT NULL DEFAULT false,
      thread TEXT,
      posts JSONB NOT NULL DEFAULT '[]'::jsonb,
      state TEXT NOT NULL DEFAULT 'new',
      answer TEXT,
      answered_by TEXT,
      expires_at TIMESTAMPTZ,
      tried_at TIMESTAMPTZ,
      drawn BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      closed_at TIMESTAMPTZ,
      UNIQUE(run_id, wait_id)
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_messenger_prompt_token_idx ON org_messenger_prompt(token);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_messenger_prompt_conv_idx ON org_messenger_prompt(installation_id, conversation_key) WHERE closed_at IS NULL;`);
  //  다른 앱이 맡긴 발송 하나(messenger/send.ts) — 같은 부름(call_id)은 한 번만 보낸다. 보낸 글은 적지 않는다.
  //   state: sending(보내는 중 — 여기서 죽었으면 보냈는지 모른다) → sent · failed(보내지 않았다) · unknown(답을 받지 못했다). 모르는 것은 다시 보내지 않는다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_messenger_send(
      id BIGSERIAL PRIMARY KEY,
      call_id TEXT NOT NULL,
      caller_app TEXT NOT NULL,
      requester TEXT NOT NULL,
      installation_id TEXT NOT NULL,
      recipient TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'sending',
      output JSONB,
      error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE(call_id)
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_messenger_send_at_idx ON org_messenger_send(created_at);`);
  //  받는 곳 주소록 — 채널(place)은 여기 적힌 곳으로만 보낸다. 사람(person)은 보통 신원 표 · 이메일로 찾고, 못 찾는 사람만 적는다.
  //   발송 자리로만 쓴다 — 누가 말했는지 가리는 데(신원)는 쓰지 않는다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_messenger_contact(
      id BIGSERIAL PRIMARY KEY,
      installation_id TEXT NOT NULL,
      key TEXT NOT NULL,
      kind TEXT NOT NULL,
      address TEXT NOT NULL,
      name TEXT,
      updated_by TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE(installation_id, key)
    );
  `);
  //  슬랙 사람 ↔ 구성원을 본인이 잇는 한 번짜리 확인. 링크의 글(token)은 해시로만 적는다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_messenger_link(
      id BIGSERIAL PRIMARY KEY,
      token_hash TEXT NOT NULL,
      installation_id TEXT NOT NULL,
      external_id TEXT NOT NULL,
      display_name TEXT,
      expires_at TIMESTAMPTZ NOT NULL,
      used_at TIMESTAMPTZ,
      member_id TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE(token_hash)
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_messenger_link_at_idx ON org_messenger_link(created_at);`);
  //  #6709 이메일이 다른 사람 — code_* 는 라이블리 화면에 보인 여섯 자리(해시 · 그 화면을 연 구성원 · 틀린 횟수).
  await pool.query(`
    ALTER TABLE org_messenger_link ADD COLUMN IF NOT EXISTS code_hash TEXT;
    ALTER TABLE org_messenger_link ADD COLUMN IF NOT EXISTS code_member TEXT;
    ALTER TABLE org_messenger_link ADD COLUMN IF NOT EXISTS code_tries INT NOT NULL DEFAULT 0;
  `);
}
