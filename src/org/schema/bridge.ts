// 다리(#1782 슬랙 다리 → 2026-12-02 공통 다리) — 게이트웨이가 바깥 서비스의 이벤트를 받아(슬랙 소켓 모드 · 웹훅) 앱 백그라운드 작업으로 넘긴다.
//  판정은 org/bridge/plan.ts(+ slack/plan.ts · webhook/plan.ts) · 행은 org/bridge/store.ts · 받기 공통 코어는 core.ts · 맞추기는 manager.ts.
//  ⚠ 표 이름은 예전 그대로다(org_slack_bridge …) — 롤 창 · 셀프호스트 겹침에서 표를 못 찾지 않게(store.ts 머리말). 칸 transport · config 로 넓혔다.
//
//  ⚠ 토큰 **값**은 이 표들에 없다 — 다리 한 줄은 금고 칸의 참조(owner · kind · scope_key)만 갖는다. 값은 연결할 때 · 앱이 부를 때 금고에서 읽는다.
//  tenant_id 는 다른 표처럼 ensureTenantColumn 이 붙인다 — 자연키 UNIQUE 는 tenant_id 를 앞에 넣어 다시 만들고, 저장소(store.ts)의 upsert 는 그 꼴을 중재자로 쓴다.
//   ⚠ 이 파일(스키마 초기화)에는 tenant_id 중재자를 쓰지 않는다 — 신규 설치에선 이 DDL 이 그 칸보다 먼저 돈다(db/tenant-column.test 가 지킨다).
import type pg from "pg";
import { initMessenger } from "./messenger.js";

export async function initBridge(pool: pg.Pool): Promise<void> {
  //  org_slack_bridge — 다리 한 줄: 슬랙 앱 하나(앱 수준 토큰) ↔ 라이블리 앱 하나의 라우트.
  //   events · channels · bot_messages · bot_ids = 거르기(받은 것 중 무엇을 넘기나 — bot_ids 는 넘길 봇 · 워크플로, 비면 모든 봇) ·
  //   run_as = 사람이 쓰지 않은 글(워크플로 · 봇)을 돌릴 구성원 · react = 넘긴 글에 다는 반응.
  //   status = 연결을 쥔 게이트웨이가 적는 마지막 상태(연결 여부 · 받은/넘긴/거른 수 · 마지막 오류) — 여러 프로세스가 같은 다리를 쥐면 마지막에 적은 것이 남는다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_slack_bridge(
      id TEXT PRIMARY KEY,
      app_id TEXT NOT NULL,
      route TEXT NOT NULL,
      enabled BOOLEAN NOT NULL DEFAULT true,
      app_token_ref JSONB NOT NULL,
      bot_token_ref JSONB NOT NULL,
      events TEXT[] NOT NULL DEFAULT ARRAY['message','app_mention','block_actions']::text[],
      channels TEXT[] NOT NULL DEFAULT '{}'::text[],
      bot_messages BOOLEAN NOT NULL DEFAULT false,
      bot_ids TEXT[] NOT NULL DEFAULT '{}'::text[],
      run_as TEXT,
      react TEXT,
      note TEXT,
      status JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_by TEXT
    );
  `);
  //  run_as_human — run_as 로 도는 워크플로 · 봇 글을 «사람이 낸 질문»으로 본다: 그 작업에 자동화 표시를 달지 않아 run_as 구성원의 요청으로
  //   공용 시트(구독)를 쓸 수 있다. 사람이 양식을 내고 답을 기다리는 워크플로를 bot_ids 로 골랐을 때만 켠다(plan.ts — bot_ids 없이 켜지 못한다).
  await pool.query(`ALTER TABLE org_slack_bridge ADD COLUMN IF NOT EXISTS run_as_human BOOLEAN NOT NULL DEFAULT false;`);
  //  #5827 2단계 — 에이전트만 받는 다리: 에이전트 경로에 맞지 않는 글은 앱 대상으로 넘기지 않고 거른다(앱이 슬랙을 받지 않게 된 뒤 — 앱 → 에이전트 이전).
  await pool.query(`ALTER TABLE org_slack_bridge ADD COLUMN IF NOT EXISTS agent_only BOOLEAN NOT NULL DEFAULT false;`);
  //  공통 다리(2026-12-02) — 받는 방식(transport: slack_socket · webhook)과 웹훅의 검증 · 모양(config). 슬랙 다리는 토큰 칸 둘을 그대로 쓰고,
  //   웹훅 다리는 토큰 칸이 비고 config.verify.secret_ref 가 검증 비밀 칸을 가리킨다(값은 금고에만).
  //   ★ 순서: NOT NULL 을 먼저 풀고 칸을 더한다 — 새 코드는 transport 칸이 보이면 웹훅 행(토큰 칸 빔)을 적는다. 칸이 있는데 NOT NULL 이 남은 반쪽 상태가 없게.
  //   옛 코드(셀프호스트의 옛 컨테이너가 이 사이 몇 초 서빙)는 칸 이름으로 읽고 적으므로 새 칸 · 풀린 NOT NULL 과 함께 돌아도 깨지지 않는다.
  //   그 몇 초 사이에 웹훅 다리가 생기면 옛 맞추기는 그 행(토큰 칸 빔)을 슬랙 다리로 보고 «토큰 없음» 상태를 한 번 적는다(옛 refOf 는 null 을 빈 칸으로 읽는다) —
  //   새 코드가 다음 이벤트 · 맞추기에서 그 상태를 덮는다. 연결 · 작업은 생기지 않는다.
  await pool.query(`ALTER TABLE org_slack_bridge ALTER COLUMN app_token_ref DROP NOT NULL;`);
  await pool.query(`ALTER TABLE org_slack_bridge ALTER COLUMN bot_token_ref DROP NOT NULL;`);
  await pool.query(`ALTER TABLE org_slack_bridge ADD COLUMN IF NOT EXISTS transport TEXT NOT NULL DEFAULT 'slack_socket';`);
  await pool.query(`ALTER TABLE org_slack_bridge ADD COLUMN IF NOT EXISTS config JSONB NOT NULL DEFAULT '{}'::jsonb;`);
  //  org_slack_bridge_event — 한 번만 넘기기(받는 방식 무관). 슬랙은 같은 이벤트를 다시 보내고(retry_attempt · 다시 연결) 웹훅 보낸 쪽은 실패하면 다시 보낸다 —
  //   열쇠(슬랙 event_id · trigger_id · envelope_id / 웹훅 shape.key 의 값 · 본문 sha256)를 먼저 적은 쪽만 작업을 만든다. 본문은 적지 않는다(무엇이 · 언제 · 어떻게 끝났나만). 7일이 지나면 지운다(정비 pruneBridgeRecords).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_slack_bridge_event(
      id BIGSERIAL PRIMARY KEY,
      bridge_id TEXT NOT NULL,
      event_key TEXT NOT NULL,
      kind TEXT NOT NULL,
      received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      outcome TEXT,
      job_id BIGINT,
      UNIQUE(bridge_id, event_key)
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_slack_bridge_event_at_idx ON org_slack_bridge_event(received_at);`);
  //  org_slack_bridge_call — 앱이 다리의 봇 토큰으로 슬랙을 부른 기록(낡은 slack_bridge_call — 앱 자격 호출의 기록은 org_app_credential_call). 메서드 · 채널 · ts · 결과만 — 보낸 글은 적지 않는다.
  //   30일이 지나면 지운다(정비 pruneBridgeRecords).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_slack_bridge_call(
      id BIGSERIAL PRIMARY KEY,
      bridge_id TEXT NOT NULL,
      app_id TEXT NOT NULL,
      member TEXT,
      job_id BIGINT,
      method TEXT NOT NULL,
      channel TEXT,
      ts TEXT,
      ok BOOLEAN NOT NULL,
      error TEXT,
      at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_slack_bridge_call_idx ON org_slack_bridge_call(bridge_id, id DESC);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_slack_bridge_call_at_idx ON org_slack_bridge_call(at);`);
  //  #5827 2단계 — 다리의 에이전트 경로(n:m). 다리 판정을 지난 글을 앞에서부터 맞춰 처음 맞는 경로의 에이전트에게 넘긴다(org/bridge/agent-plan.ts).
  //   맞는 경로가 없으면 종전대로 다리의 앱 대상. external = 구성원으로 맞추지 못한 사람 · 봇의 글도 받는다(기본 꺼짐).
  //   경로는 관리자가 다리 설정(org_bridge_set agent_routes)에서 통째로 갈아 끼운다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_bridge_agent_route(
      bridge_id TEXT NOT NULL,
      seq INT NOT NULL,
      agent_key TEXT NOT NULL,
      match JSONB NOT NULL DEFAULT '{}'::jsonb,
      routine TEXT,
      external BOOLEAN NOT NULL DEFAULT false,
      enabled BOOLEAN NOT NULL DEFAULT true,
      created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (bridge_id, seq)
    );
  `);
  // 담당 은퇴로 멈춘 규칙은 일반 꺼짐과 구분한다. 다른 대상이나 기본 에이전트로 흘러가지 않게 한다.
  await pool.query(`ALTER TABLE org_bridge_agent_route ADD COLUMN IF NOT EXISTS retired_at TIMESTAMPTZ`);
  // 부르는 기간 · 제외일 · 하루 횟수와 조건을 바꿀 수 있는 범위(org/bridge/route-rule.ts). 조건과 켬은 위의 칸이 정본이다.
  await pool.query(`ALTER TABLE org_bridge_agent_route ADD COLUMN IF NOT EXISTS rule JSONB`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_bridge_agent_route_agent_idx ON org_bridge_agent_route(agent_key);`);
  //  #5827 2단계 — 다리가 에이전트에게 넘긴 실행과 답할 자리. 실행이 끝나면 받는 쪽이 replied_at 을 조건부로 잡고(한 번만) 그 스레드에 답을 보낸다.
  //   보내다 슬랙이 잠깐 막으면(속도 · 5xx · 시간 초과) 보낸 조각 수(sent_chunks)를 적고 잡기를 풀어 next_try_at 뒤에 이어 보낸다(attempts 다섯 번까지).
  //   reply_ts 는 보낸 답 글의 ts — 스레드를 다시 읽을 때 어느 에이전트의 답인지 가른다. sender 는 사람마다의 상한, route_uid(옛 기록은 route_seq)는 경로마다의 하루 횟수를 센다.
  //   private — 비공개 채널 · DM 에서 온 실행(책임자에게 원문을 보이지 않는다 · 열린 기록에 옮기지 않는다).
  //   정비(pruneBridgeRecords)가 30일 지난 행을 지운다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_bridge_agent_run(
      run_id BIGINT PRIMARY KEY,
      bridge_id TEXT NOT NULL,
      agent_key TEXT NOT NULL,
      event_key TEXT,
      channel TEXT NOT NULL,
      thread_ts TEXT,
      external BOOLEAN NOT NULL DEFAULT false,
      signal BOOLEAN NOT NULL DEFAULT false,
      private BOOLEAN NOT NULL DEFAULT false,
      sender TEXT,
      route_seq INT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      replied_at TIMESTAMPTZ,
      reply_error TEXT,
      reply_ts TEXT[] NOT NULL DEFAULT '{}',
      sent_chunks INT NOT NULL DEFAULT 0,
      attempts INT NOT NULL DEFAULT 0,
      next_try_at TIMESTAMPTZ
    );
  `);
  await pool.query(`ALTER TABLE org_bridge_agent_run ADD COLUMN IF NOT EXISTS route_uid TEXT`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_bridge_agent_run_open_idx ON org_bridge_agent_run(bridge_id) WHERE replied_at IS NULL;`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_bridge_agent_run_thread_idx ON org_bridge_agent_run(bridge_id, channel, thread_ts);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_bridge_agent_run_sender_idx ON org_bridge_agent_run(bridge_id, sender, created_at);`);
  //  #6668 — 메신저 대화(다리로 받은 글을 대화 · 실행으로 잇고 진행 · 선택 · 중단 · 답을 보인다).
  await initMessenger(pool);
  // 차례를 바꾸거나 조건을 고쳐도 같은 규칙임을 안다 — 하루 횟수를 이 값으로 센다(org/bridge/route-use.ts). 기록할 칸(route_uid)을 모두 만든 다음에 더한다: 규칙에 이 값이 있으면 기록할 칸도 있다.
  await pool.query(`ALTER TABLE org_bridge_agent_route ADD COLUMN IF NOT EXISTS uid TEXT NOT NULL DEFAULT gen_random_uuid()::text`);
}
