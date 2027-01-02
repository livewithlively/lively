// 대화 · 실행 코어의 표(#6647 · #6667) — 테넌트 스코프(tenant_id · 행 보안은 db/tenant-column 이 끝에서 붙인다).
//  대화 하나(org_agent_conversation)에 실행(org_agent_run)이 여러 번 생기고, 실행 하나가 프로세스를 여러 번 띄울 수 있다(org_agent_run_segment).
//  ⚠ 유니크 제약은 tenant_id 가 앞에 붙어 다시 만들어진다 — 코드는 대상 없는 ON CONFLICT DO NOTHING 만 쓴다.
import type { Pool } from "pg";

export async function initAgentRuntime(pool: Pool): Promise<void> {
  // #6686. 실행 위치를 바꿔도 같은 대화와 실행을 유지한다. payload에는 체크포인트 위치만 보관한다.
  // 한 실행은 한 계획만 진행 중일 수 있다. 실행 번호가 같은 다른 워크스페이스는 tenant_id가 가른다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_execution_transfer (
      id BIGSERIAL PRIMARY KEY,
      move_id TEXT NOT NULL UNIQUE,
      run_ref TEXT NOT NULL,
      from_attempt TEXT NOT NULL,
      to_attempt TEXT NOT NULL,
      stage TEXT NOT NULL CHECK (stage IN ('reserved','fenced','stopped','starting','running','aborted')),
      payload JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (run_ref, to_attempt));
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_execution_transfer_run_idx ON org_execution_transfer(run_ref, id DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_execution_transfer_pending_idx ON org_execution_transfer(updated_at) WHERE stage NOT IN ('running','aborted')`);

  // #6704. 왜 기다리는지, 어디까지 알렸는지. 화면과 안내에만 쓰고 단계 판정에는 쓰지 않는다.
  await pool.query(`ALTER TABLE org_execution_transfer ADD COLUMN IF NOT EXISTS note JSONB`);

  // 전송·쓰기 시작 전에 번호를 점유한다. 결과가 불명확한 채 프로세스가 죽으면 재시도하지 않고 보류한다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_execution_effect (
      id BIGSERIAL PRIMARY KEY,
      run_ref TEXT NOT NULL,
      op BIGINT NOT NULL,
      attempt TEXT NOT NULL,
      done_at TIMESTAMPTZ,
      UNIQUE (run_ref, op));
  `);
  await pool.query(`ALTER TABLE org_execution_effect ADD COLUMN IF NOT EXISTS intent_hash TEXT`);
  // #6704. 끊긴 시도에서 마지막 확정 지점 뒤에 시작한 동작. 되감은 대화가 같은 동작을 다시 시키면 이 표시로 막는다.
  await pool.query(`ALTER TABLE org_execution_effect ADD COLUMN IF NOT EXISTS replay_of TEXT`);
  // 사람 세션의 도구 호출 번호와 사람이 읽을 이름. settled_at은 되풀이하기 전에 결과를 확인했다는 표시다.
  await pool.query(`ALTER TABLE org_execution_effect ADD COLUMN IF NOT EXISTS call_id TEXT, ADD COLUMN IF NOT EXISTS label TEXT,
    ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ NOT NULL DEFAULT now(), ADD COLUMN IF NOT EXISTS settled_at TIMESTAMPTZ`);
  // 부르기 직전 승인 창이 떠 있던 동작. 아직 실행하지 않은 것이라 이어받은 자리에서 사람에게 다시 묻는다.
  await pool.query(`ALTER TABLE org_execution_effect ADD COLUMN IF NOT EXISTS asked_at TIMESTAMPTZ`);
  // 도구나 명령의 이름들. 이어받은 AI는 같은 일을 조금 다른 인자로 다시 시키곤 한다. warned는 그때 이 동작을 보여 주며 세운 때와 세운 호출이다.
  await pool.query(`ALTER TABLE org_execution_effect ADD COLUMN IF NOT EXISTS kinds TEXT[], ADD COLUMN IF NOT EXISTS warned_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS warned_call TEXT`);

  // #6704. 사람의 컴퓨터에서 도는 시도 하나의 임대. 그 컴퓨터가 스스로 갱신을 청한다.
  // 끝난 임대를 중앙이 거두면(revoked_at) 같은 시도는 다시 받지 못한다. 거두기와 갱신은 이 행 하나에서 순서가 정해진다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_execution_lease (
      id BIGSERIAL PRIMARY KEY,
      run_ref TEXT NOT NULL UNIQUE,
      attempt TEXT NOT NULL,
      node_id TEXT NOT NULL,
      lease_until TIMESTAMPTZ NOT NULL,
      renewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      revoked_at TIMESTAMPTZ,
      state JSONB NOT NULL DEFAULT '{}'::jsonb);
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_execution_lease_due_idx ON org_execution_lease(lease_until) WHERE revoked_at IS NULL`);

  // #6704. 턴이 끝날 때마다, 긴 턴이면 도는 도중에도 중앙 원본과 대조해 확정한 지점. 대화·파일 원문은 담지 않고 판의 지문과 위치만 둔다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_execution_confirm (
      id BIGSERIAL PRIMARY KEY,
      run_ref TEXT NOT NULL,
      attempt TEXT NOT NULL,
      checkpoint JSONB NOT NULL,
      confirmed_at TIMESTAMPTZ NOT NULL DEFAULT now());
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_execution_confirm_run_idx ON org_execution_confirm(run_ref, id DESC)`);

  // #6704. 작업 폴더의 판. 내용은 지문으로 org_app_blob에 두고 여기에는 목록만 둔다. org_execution_blob이 그 지문을 붙들어
  // 정리(gcBlobs)가 아직 필요한 파일을 지우지 않게 한다. 번호(id)는 재기 시작할 때 받는다. root는 잰 폴더의 표식, said는 그 판이 이어받은
  // 것이고, org_execution_folder.held는 자리마다 그 폴더가 지금까지 담아 본 것이다(agent-runtime/folder-versions.ts). 같은 폴더를 여러
  // 세션이 쓰고 되살린 세션은 번호가 바뀌므로 세션이 아니라 폴더로 적는다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_execution_files (
      id BIGSERIAL PRIMARY KEY,
      run_ref TEXT NOT NULL,
      attempt TEXT NOT NULL,
      folder TEXT,
      root TEXT,
      said JSONB,
      digest TEXT NOT NULL,
      manifest JSONB NOT NULL,
      side JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS org_execution_files_run_idx ON org_execution_files(run_ref, id DESC);
    CREATE INDEX IF NOT EXISTS org_execution_files_root_idx ON org_execution_files(folder, id DESC);
    CREATE TABLE IF NOT EXISTS org_execution_blob (
      id BIGSERIAL PRIMARY KEY,
      files_id BIGINT NOT NULL REFERENCES org_execution_files(id) ON DELETE CASCADE,
      sha256 TEXT NOT NULL,
      UNIQUE (files_id, sha256));
    CREATE INDEX IF NOT EXISTS org_execution_blob_sha_idx ON org_execution_blob(sha256);
    CREATE TABLE IF NOT EXISTS org_execution_folder (
      id BIGSERIAL PRIMARY KEY,
      folder TEXT NOT NULL,
      place TEXT NOT NULL,
      root TEXT NOT NULL,
      held JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (folder, place));
    CREATE TABLE IF NOT EXISTS org_execution_ticket (
      id BIGSERIAL PRIMARY KEY,
      hash TEXT NOT NULL UNIQUE,
      run_ref TEXT NOT NULL,
      attempt TEXT NOT NULL,
      place TEXT NOT NULL,
      mode TEXT NOT NULL CHECK (mode IN ('push','pull')),
      folder TEXT,
      files_id BIGINT,
      began JSONB,
      expires_at TIMESTAMPTZ NOT NULL);
  `);

  // ── 대화 — 메신저의 자리 하나(DM · 스레드)와 내부 번호를 잇는다. 이 행의 잠금이 그 대화의 모든 상태 바꾸기를 한 줄로 세운다.
  //  installation_id · conversation_key 는 메신저 모듈이 정한 글이고 여기서는 뜻을 풀지 않는다.
  //  deliver_lease — 사건을 내보내는 쪽이 하나만 되게 하는 임대(두 게이트웨이가 함께 돌아도 차례가 지켜진다).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_agent_conversation(
      id BIGSERIAL PRIMARY KEY,
      system TEXT NOT NULL,
      installation_id TEXT NOT NULL,
      conversation_key TEXT NOT NULL,
      agent_key TEXT,
      audience JSONB NOT NULL,
      deliver_lease TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (installation_id, conversation_key));
  `);

  // ── 받은 이벤트 — 같은 이벤트를 한 번만 처리한다. result 는 그때 돌려준 답이다(다시 온 이벤트에 같은 번호를 알려 준다).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_agent_inbound(
      id BIGSERIAL PRIMARY KEY,
      installation_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      conversation_id BIGINT,
      run_id BIGINT,
      result JSONB,
      received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (installation_id, event_id));
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_agent_inbound_at_idx ON org_agent_inbound(received_at)`);

  // ── 실행 — 맡긴 일 하나. 끝(ended_at)은 한 번만 적힌다.
  //  requester = 맡긴 쪽 · identity = 실제로 권한을 쓴 쪽 · account = 모델 비용을 낸 계정. 셋은 서로 다른 칸이고 서로에서 짐작하지 않는다.
  //  account 는 첫 구간이 뜰 때 굳는다 — 이어 갈 때 다른 계정으로 바뀌지 않는다.
  //  visible_to = 답을 볼 수 있는 범위(audience 보다 좁을 수 있다). last_seq = 마지막 사건 번호.
  //  held_text = 다 썼지만 아직 안 보낸 답 — 답을 쓰는 사이 이어서 보낸 말이 있어 다시 돌 때, 끝에 함께 보낸다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_agent_run(
      id BIGSERIAL PRIMARY KEY,
      conversation_id BIGINT NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','starting','running','waiting','resuming','done','failed','cancelled')),
      source_event TEXT,
      requester JSONB NOT NULL,
      requester_key TEXT NOT NULL,
      requester_member TEXT,
      mode TEXT NOT NULL CHECK (mode IN ('personal','shared','autonomous')),
      audience JSONB NOT NULL,
      asked_agent TEXT,
      prompt TEXT NOT NULL,
      attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
      context JSONB NOT NULL DEFAULT '[]'::jsonb,
      agent JSONB,
      identity JSONB,
      policy_version TEXT,
      account JSONB,
      visible_to JSONB,
      held_text TEXT,
      result_text TEXT,
      error_code TEXT,
      error_message TEXT,
      cancel_requested_at TIMESTAMPTZ,
      cancel_by TEXT,
      approvals INT NOT NULL DEFAULT 0,
      last_seq INT NOT NULL DEFAULT 0,
      policy_closed BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      started_at TIMESTAMPTZ,
      ended_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
  `);
  //  work — 대화의 말이 아니라 맡긴 일(정기 업무 · 깨우기 · 신호 · 앱의 부탁)이면 그 할 일 { agentKey, routine, title, text, timeoutMin }. 대화의 말이면 비어 있다. prompt 는 그 일에 덧붙은 말이다.
  await pool.query(`ALTER TABLE org_agent_run ADD COLUMN IF NOT EXISTS work JSONB`);
  await pool.query(`ALTER TABLE org_agent_run ADD COLUMN IF NOT EXISTS relay JSONB`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_agent_run_work_idx ON org_agent_run((work->>'agentKey'), id DESC) WHERE work IS NOT NULL`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_agent_run_task_proof_idx ON org_agent_run((work->'taskProof'->>'id'),ended_at DESC,id DESC) WHERE work ? 'taskProof' AND ended_at IS NOT NULL`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_agent_run_conv_idx ON org_agent_run(conversation_id, id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_agent_run_open_idx ON org_agent_run(conversation_id, state) WHERE ended_at IS NULL`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_agent_run_requester_idx ON org_agent_run(requester_member, id DESC) WHERE requester_member IS NOT NULL`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_agent_run_hourly_idx ON org_agent_run(requester_key, created_at)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_agent_run_unclosed_idx ON org_agent_run(id) WHERE ended_at IS NOT NULL AND NOT policy_closed`);

  // ── 구간 — 실행을 실제로 돌린 프로세스 한 번. exec_ref 는 실행기의 번호(작업 컨테이너면 org_agent_job.id).
  //  lease_until · attempts — 띄우는 중에 게이트웨이가 죽으면 다른 쪽이 이어 띄운다(실행기는 같은 구간 열쇠로 두 번 띄우지 않는다).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_agent_run_segment(
      id BIGSERIAL PRIMARY KEY,
      run_id BIGINT NOT NULL,
      n INT NOT NULL,
      why TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'starting' CHECK (state IN ('starting','running','ended')),
      executor TEXT NOT NULL,
      exec_ref TEXT,
      policy_version TEXT,
      identity JSONB,
      resumed_from TEXT,
      outcome JSONB,
      attempts INT NOT NULL DEFAULT 0,
      lease_until TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      ended_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (run_id, n));
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_agent_run_segment_ref_idx ON org_agent_run_segment(exec_ref) WHERE exec_ref IS NOT NULL`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_agent_run_segment_open_idx ON org_agent_run_segment(id) WHERE state <> 'ended'`);

  //  tools — 그 구간이 받은 도구 상한. 이어 갈 때 하나라도 줄었으면 앞 기록을 잇지 않는다.
  //  proxy_token_hash — 공용 API 키로 도는 구간의 LLM 프록시 토큰(ai-runs/routes). 구간이 닫히면 쓸 수 없다.
  await pool.query(`ALTER TABLE org_agent_run_segment ADD COLUMN IF NOT EXISTS tools JSONB`);
  await pool.query(`ALTER TABLE org_agent_run_segment ADD COLUMN IF NOT EXISTS proxy_token_hash TEXT`);
  //  moved — 다른 컴퓨터로 옮긴 실행의 구간이 도는 자리(#6704 executor.Placement). 옮긴 적이 없으면 비어 있고, 실행 환경의 설정대로 돈다.
  await pool.query(`ALTER TABLE org_agent_run_segment ADD COLUMN IF NOT EXISTS moved JSONB`);
  // 실행기에 보낸 시간과 수량만 기록한다. 준비 전 또는 구판에서 시작한 구간은 비워 둔다.
  await pool.query(`ALTER TABLE org_agent_run_segment ADD COLUMN IF NOT EXISTS applied_settings JSONB`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_agent_run_segment_proxy_idx ON org_agent_run_segment(proxy_token_hash) WHERE proxy_token_hash IS NOT NULL`);
  // ── 작업 컨테이너의 작업 ↔ 구간 — 한 구간은 작업 하나만 띄운다(띄우다 죽어 다시 해도 같은 행을 찾는다). 작업 행의 COLS 에 넣지 않고 따로 읽는다(롤 창 — agent-jobs/store).
  await pool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS run_segment BIGINT`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS org_agent_job_segment_idx ON org_agent_job(run_segment) WHERE run_segment IS NOT NULL`);
  // ── 프록시를 지난 모델 호출이 어느 대화 실행의 것인가(앱 AI 실행이면 run_id 가 그 자리다).
  await pool.query(`ALTER TABLE org_app_llm_call ADD COLUMN IF NOT EXISTS agent_run BIGINT`);

  // ── 실행에 더 들어갈 말 — 추가 지시 · 고른 답 · 승인 결과. read_at 은 모델이 실제로 읽은 때다(보낸 것과 읽은 것을 가른다).
  //  구간이 끝날 때 안 읽힌 것이 남아 있으면 같은 실행의 새 구간이 싣는다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_agent_run_input(
      id BIGSERIAL PRIMARY KEY,
      run_id BIGINT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('followup','choice','approval')),
      text TEXT NOT NULL,
      attachments JSONB NOT NULL DEFAULT '[]'::jsonb,
      sent_segment BIGINT,
      sent_at TIMESTAMPTZ,
      read_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now());
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_agent_run_input_unread_idx ON org_agent_run_input(run_id, id) WHERE read_at IS NULL`);

  // ── 사람을 기다리는 항목 — 선택과 승인. deciding 은 승인을 신원 모듈에 묻는 짧은 사이다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_agent_wait(
      id BIGSERIAL PRIMARY KEY,
      run_id BIGINT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('choice','approval')),
      state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','deciding','answered','expired','closed')),
      ask JSONB NOT NULL,
      approval_id TEXT,
      answer JSONB,
      answered_by TEXT,
      answer_by TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_agent_wait_run_idx ON org_agent_wait(run_id)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_agent_wait_open_idx ON org_agent_wait(answer_by) WHERE state IN ('open','deciding')`);

  // ── 내보낼 사건 — 상태를 바꾸는 트랜잭션 안에서 함께 적고, 커밋한 뒤 차례대로 메신저에 보낸다.
  //  delivered_at 이 비었으면 아직 못 보낸 것이다. dropped 는 보내지 못했지만 다시 보내지 않는 것(지난 진행 문구 · 기한 지남).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_agent_event(
      id BIGSERIAL PRIMARY KEY,
      conversation_id BIGINT NOT NULL,
      run_id BIGINT NOT NULL,
      seq INT NOT NULL,
      kind TEXT NOT NULL,
      payload JSONB NOT NULL,
      at TIMESTAMPTZ NOT NULL DEFAULT now(),
      delivered_at TIMESTAMPTZ,
      dropped BOOLEAN NOT NULL DEFAULT false,
      attempts INT NOT NULL DEFAULT 0,
      next_try_at TIMESTAMPTZ,
      last_error TEXT,
      UNIQUE (run_id, seq));
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_agent_event_pending_idx ON org_agent_event(conversation_id, id) WHERE delivered_at IS NULL AND NOT dropped`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_agent_event_at_idx ON org_agent_event(at)`);

  // ── 앱 → 앱 호출 — (부른 앱, 요청 번호) 하나에 행 하나. 입력의 내용은 남기지 않고 지문만 적는다(같은 번호로 다른 것을 부르는지 본다).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_app_function_call(
      id BIGSERIAL PRIMARY KEY,
      caller_app TEXT NOT NULL,
      member_id TEXT NOT NULL,
      target_app TEXT NOT NULL,
      capability TEXT NOT NULL,
      request_id TEXT NOT NULL,
      input_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      output JSONB,
      error JSONB,
      attempts INT NOT NULL DEFAULT 1,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      ended_at TIMESTAMPTZ,
      UNIQUE (caller_app, member_id, request_id));
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_app_function_call_recent_idx ON org_app_function_call(caller_app, member_id, created_at DESC)`);

  // ── 에이전트의 실행 계정(상민 2026-12-21) — 어느 계정으로 모델을 돌리나. 행이 없으면 워크스페이스 공용 API 키다.
  //  consent_uses 는 개인 계정 주인이 직접 허락한 쓰임이다(own_requests · own_schedules). 계정을 바꾸면 허락도 비운다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_agent_account(
      agent_key TEXT PRIMARY KEY,
      account JSONB NOT NULL,
      chosen_by TEXT NOT NULL,
      chosen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      consent_uses TEXT[] NOT NULL DEFAULT '{}',
      consent_at TIMESTAMPTZ,
      version INT NOT NULL DEFAULT 1,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
  `);
  // ── 계정에서 본 막힘 — 사용 한도 · 로그인 만료. 실행이 그 까닭으로 끝났을 때 적고, 다음 실행을 띄우기 전에 본다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_model_account_state(
      account_key TEXT PRIMARY KEY,
      limited_until TIMESTAMPTZ,
      login_failed_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
  `);
  //  #6830 — 거절된 뒤 다시 해 봤는데 또 거절됐다. 정리 업무가 적고 읽는다(ai-accounts/duty.ts).
  await pool.query(`ALTER TABLE org_model_account_state ADD COLUMN IF NOT EXISTS login_failed_again BOOLEAN NOT NULL DEFAULT false`);
  //  #6830 — 거절된 까닭. plan = 로그인은 되어 있는데 구독을 쓸 수 없다 · 비어 있으면 로그인이 풀렸다.
  await pool.query(`ALTER TABLE org_model_account_state ADD COLUMN IF NOT EXISTS login_failed_why TEXT`);

  // ── AI 계정 보관소(#6745 · 상민 2026-12-22) — 개인 계정과 워크스페이스 계정의 목록과 차례. 규칙은 ai-accounts/choose, 읽고 쓰는 것은 ai-accounts/store.
  //  (kind, provider, id) 가 계정 하나다. login 의 id 는 구성원 id(그 사람이 중앙에 해 둔 로그인)이거나 따로 등록한 로그인의 이름표다. 자격 자체는 여기 두지 않는다(member_secret · 그 사람의 홈).
  //  구성원이 중앙에 해 둔 로그인과 워크스페이스 API 키는 행이 없어도 있는 것으로 본다 — 행은 차례 · 이름 · 승격을 적을 때 생긴다. 그래서 이미 연결한 계정은 다시 로그인하지 않아도 쓰인다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_ai_account(
      kind TEXT NOT NULL,
      provider TEXT NOT NULL,
      id TEXT NOT NULL,
      owner_member TEXT,
      name TEXT,
      mine_sort INT,
      workspace_sort INT,
      shared_ref TEXT,
      shared_by TEXT,
      shared_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (kind, provider, id));
  `);
  //  할당 — 개인 계정의 주인이 «이 에이전트의 일은 나를 위한 일» 이라고 밝힌 것. ref 는 그때 로그인해 둔 계정의 표지다(다른 계정으로 바꾸면 다시 할당한다).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_ai_account_agent(
      agent_key TEXT NOT NULL,
      kind TEXT NOT NULL,
      provider TEXT NOT NULL,
      account_id TEXT NOT NULL,
      owner_member TEXT NOT NULL,
      ref TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (agent_key, kind, provider, account_id));
  `);
  //  에이전트마다 관리자가 정하는 것 — use_keys 는 워크스페이스 API 키를 써도 되나. 행이 없으면 정하지 않은 것이다(기본값은 ai-accounts/pick 이 정한다).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_ai_agent_setting(
      agent_key TEXT PRIMARY KEY,
      use_keys BOOLEAN NOT NULL,
      updated_by TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
  `);
  //  그 구간을 실제로 돌린 계정 · 고른 까닭 · 앞에서 넘긴 계정(ai-accounts/live 의 AccountNote).
  await pool.query(`ALTER TABLE org_agent_run_segment ADD COLUMN IF NOT EXISTS account JSONB`);
}
