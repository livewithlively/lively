// v6 스키마 조각 ㉑(#6666) — 기본 에이전트 · 실행 정책 · 권한 요청과 허용 · 신원별 배정.
//  에이전트의 정의(이름 · 역할 · 손발 · 요청 관계 · 책임자)와 바뀐 이력은 기록 표(schema/record.ts — agent · change_request)가 갖는다. 여기 있는 것은 그 옆의 사실들이다:
//   agent_default          이 워크스페이스의 기본 에이전트가 «어느 에이전트인가» 한 줄. 이름 · key 로 알아보지 않는다 — 사람이 이름을 바꾸거나 같은 이름을 새로 만들어도 이 줄이 정한다.
//   agent_run_policy       실행 하나가 누구의 부탁으로 · 어느 신원으로 · 어디에서 도는가(접수 때 정해지고 바뀌지 않는다)와, 지금 답을 보일 수 있는 범위(개인 자료를 읽으면 좁아진다).
//   agent_access_request   에이전트가 부족한 권한을 청한 것. 판정은 한 번이다.
//   agent_access_grant     판정으로 생긴 허용 — 이 실행 또는 이 대화까지. 계속 허용은 여기 없다(기존 변경안 판정을 거쳐 agent 의 손발 · 쓰기 범위가 바뀐다).
//   agent_personal_use     «이 에이전트가 나와의 1:1 대화에서 내 권한으로 일해도 된다» 는 본인의 동의.
//   org_harness_rule       하네스 자산(시작 문구 · 스킬 · 서브에이전트 · 커맨드 · 훅 · 도구)을 어느 신원에게 어떻게 배정하는가.
//
//  권한 판정은 이 표를 부를 때마다 다시 읽는다(기억하지 않는다) — 거둔 직후의 다음 호출부터 막혀야 한다.
//  ⚠ 누가 어떤 비공개 자료를 열려 했나가 남으므로 agent_run_policy · agent_access_* · agent_personal_use 는 db_query 에서 막는다(db/firewall DENIED_TABLES).
import type { Pool } from "pg";
import { ensureCheck, redefineCheck } from "../../org/schema/ddl-util.js";

export async function initV6AgentPolicy(pool: Pool): Promise<void> {
  // 웍스·담당·업무·트리거 설정은 변경 판을 보존한다. tenant-column이 웍스 키와 행 격리를 붙인다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS session_entry(
      session_id TEXT PRIMARY KEY, owner TEXT NOT NULL, source TEXT NOT NULL, purpose TEXT NOT NULL,
      parent_id TEXT, parent_run BIGINT, app_id TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
    ALTER TABLE session_entry ADD COLUMN IF NOT EXISTS origin_id TEXT;
    ALTER TABLE session_entry ADD COLUMN IF NOT EXISTS continued_by TEXT;
    CREATE TABLE IF NOT EXISTS session_run(
      id BIGSERIAL PRIMARY KEY, session_id TEXT NOT NULL, owner TEXT NOT NULL, agent_key TEXT,
      source TEXT NOT NULL, revision TEXT NOT NULL, event_key TEXT UNIQUE NOT NULL, current_event TEXT NOT NULL,
      audience TEXT NOT NULL, parent_run BIGINT, state TEXT NOT NULL
        CHECK (state IN ('running','waiting','finishing','done','cancelled','failed','interrupted')),
      supplements INT NOT NULL DEFAULT 0, approvals INT NOT NULL DEFAULT 0,
      started_at TIMESTAMPTZ NOT NULL DEFAULT now(), ended_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
    ALTER TABLE session_run ADD COLUMN IF NOT EXISTS settings JSONB;
    CREATE INDEX IF NOT EXISTS session_run_owner_idx ON session_run(owner,started_at DESC,id DESC);
    CREATE INDEX IF NOT EXISTS session_run_session_idx ON session_run(session_id,id DESC);
    ALTER TABLE session_run ADD COLUMN IF NOT EXISTS request_ref TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS session_run_request_idx ON session_run(session_id,request_ref)
      WHERE request_ref IS NOT NULL;
    -- 접수의 유일성은 요청 번호가 맡는다. 열린 실행을 찾는 인덱스 이름은 그대로 두어
    -- 구판으로 복귀해도 같은 세션의 두 요청을 한 건으로 강제하거나 지우지 않는다.
    DO $active_runs$
    BEGIN
      IF EXISTS (SELECT 1 FROM pg_index WHERE indrelid='session_run'::regclass
        AND indexrelid=to_regclass('session_run_active_idx') AND indisunique) THEN
        DROP INDEX IF EXISTS session_run_active_idx;
      END IF;
    END $active_runs$;
    CREATE INDEX IF NOT EXISTS session_run_active_idx ON session_run(session_id,id DESC) WHERE ended_at IS NULL;
    CREATE INDEX IF NOT EXISTS session_run_ended_idx ON session_run(ended_at) WHERE ended_at IS NOT NULL;
    CREATE TABLE IF NOT EXISTS session_run_segment(
      id BIGSERIAL PRIMARY KEY, run_id BIGINT NOT NULL, session_id TEXT NOT NULL, n INT NOT NULL,
      harness TEXT NOT NULL, node_id TEXT, reason TEXT NOT NULL, events TEXT[] NOT NULL,
      started_at TIMESTAMPTZ NOT NULL DEFAULT now(), ended_at TIMESTAMPTZ, UNIQUE(run_id,n));
    ALTER TABLE session_run_segment ADD COLUMN IF NOT EXISTS attempt_ref TEXT;
    ALTER TABLE session_run_segment ADD COLUMN IF NOT EXISTS applied_settings JSONB;
    CREATE INDEX IF NOT EXISTS session_run_segment_session_idx ON session_run_segment(session_id,run_id);
    CREATE INDEX IF NOT EXISTS session_run_segment_events_idx ON session_run_segment USING gin(events);

    CREATE TABLE IF NOT EXISTS agent_run_settings(
      layer TEXT NOT NULL, subject TEXT NOT NULL, revision BIGINT NOT NULL CHECK (revision > 0),
      settings JSONB NOT NULL, updated_by TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY(layer,subject,revision));
    CREATE TABLE IF NOT EXISTS agent_work_trigger(
      agent_key TEXT NOT NULL, key TEXT NOT NULL, spec JSONB NOT NULL, revision INT NOT NULL,
      app_install TEXT NOT NULL, locked BOOLEAN NOT NULL DEFAULT false, archived BOOLEAN NOT NULL DEFAULT false,
      updated_by TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY(agent_key,key));
    CREATE INDEX IF NOT EXISTS agent_work_trigger_source_idx
      ON agent_work_trigger((spec->>'app'),(spec->>'name'),(spec->>'kind')) WHERE NOT archived;

    -- 원본을 저장한 거래와 구독별 접수 사이에만 남는 발행 기록. 처리 뒤에는 사건 번호가 실행 대기열에 남는다.
    CREATE TABLE IF NOT EXISTS agent_event_outbox(
      event_id TEXT PRIMARY KEY, app_id TEXT NOT NULL, signal JSONB NOT NULL, cause JSONB NOT NULL,
      recipients JSONB NOT NULL, attempts INT NOT NULL DEFAULT 0, available_at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS agent_event_outbox_ready_idx ON agent_event_outbox(available_at,event_id);
    CREATE TABLE IF NOT EXISTS agent_event_queue(
      id TEXT PRIMARY KEY, app_id TEXT NOT NULL, app_install TEXT NOT NULL, app_version TEXT NOT NULL, sender TEXT NOT NULL,
      agent_key TEXT NOT NULL, trigger_key TEXT NOT NULL, trigger_revision INT NOT NULL, duty_key TEXT NOT NULL,
      source_ref TEXT NOT NULL, signal JSONB NOT NULL, duty_version TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued', attempts INT NOT NULL DEFAULT 0, available_at TIMESTAMPTZ NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL, lease_until TIMESTAMPTZ, run_id TEXT, reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS agent_event_queue_ready_idx ON agent_event_queue(available_at) WHERE state IN ('queued','starting');
    CREATE INDEX IF NOT EXISTS agent_event_queue_source_idx ON agent_event_queue(app_id,source_ref);
    CREATE INDEX IF NOT EXISTS agent_event_queue_trigger_idx ON agent_event_queue(agent_key,trigger_key,created_at);
    ALTER TABLE agent_event_queue ADD COLUMN IF NOT EXISTS origin JSONB;
    ALTER TABLE agent_event_queue ADD COLUMN IF NOT EXISTS chain_root TEXT;
    ALTER TABLE agent_event_queue ADD COLUMN IF NOT EXISTS dedupe_key TEXT;
    ALTER TABLE agent_event_queue ADD COLUMN IF NOT EXISTS priority INT NOT NULL DEFAULT 0;
    CREATE INDEX IF NOT EXISTS agent_event_queue_chain_idx ON agent_event_queue(chain_root,agent_key,duty_key)
      WHERE chain_root IS NOT NULL;
    CREATE INDEX IF NOT EXISTS agent_event_queue_repeat_idx ON agent_event_queue(dedupe_key,created_at)
      WHERE dedupe_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS agent_event_queue_request_idx ON agent_event_queue(sender,created_at)
      WHERE signal->>'kind'='request';
    -- 상한이나 순환으로 시작하지 못한 호출. 규칙·이유·날짜마다 한 줄이고, events 에는 같은 사건을 다시 세지 않을 표식만 둔다.
    CREATE TABLE IF NOT EXISTS agent_event_blocked(
      agent_key TEXT NOT NULL, trigger_key TEXT NOT NULL, reason TEXT NOT NULL, day DATE NOT NULL,
      events TEXT[] NOT NULL, last_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY(agent_key,trigger_key,reason,day));
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS agent_default(
      id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      agent_id BIGINT NOT NULL REFERENCES agent(id),
      source TEXT NOT NULL,                  -- created = 기본 에이전트로 새로 만들었다 · onboarding = 팀 온보딩이 만든 에이전트를 그대로 쓴다 · chosen = 관리자가 골랐다
      change_request_id BIGINT,              -- 만들어진 변경안(누가 · 왜)
      set_by TEXT NOT NULL,
      set_at TIMESTAMPTZ NOT NULL DEFAULT now());
    ${redefineCheck("agent_default", "agent_default_source_chk", "source IN ('created','onboarding','chosen')")}
    -- 일반 구성원과 같은 기본 도구를 쓰는지는 모든 에이전트의 설정이 됐다(#6818 — agent.like_member). 이 칸은 앞 판의 게이트웨이가 읽는 자리라 함께 맞춰 둔다(service agent_change).
    ALTER TABLE agent_default ADD COLUMN IF NOT EXISTS like_member BOOLEAN NOT NULL DEFAULT true;
    -- 기본 에이전트에게 꺼 둔 것을 옮긴다. 새 칸을 아직 정하지 않았을 때만이라 다시 돌아도 바뀌는 것이 없다.
    UPDATE agent a SET like_member = false FROM agent_default d WHERE d.agent_id = a.id AND NOT d.like_member AND a.like_member IS NULL;
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS agent_run_policy(
      run_id TEXT PRIMARY KEY,               -- 실행 번호(agent-runtime 이 짓는다)
      conversation_id TEXT,
      agent_id BIGINT NOT NULL REFERENCES agent(id),
      mode TEXT NOT NULL,
      identity_kind TEXT NOT NULL,           -- 도구 호출 · 자료 접근의 기준. member = 본인 확인과 동의가 끝난 1:1 대화의 그 사람 · agent = 그 밖 전부
      identity_member TEXT NOT NULL,
      requester JSONB NOT NULL,              -- 접수 때의 요청자 그대로
      requester_key TEXT NOT NULL,           -- 같은 요청자인가를 재는 열쇠(서비스 · 그 안의 식별자)
      requester_member TEXT,                 -- 본인 확인이 된 구성원일 때만
      audience JSONB NOT NULL,               -- 답이 올라갈 자리
      output JSONB NOT NULL,                 -- 지금 답을 보일 수 있는 범위
      private_owner TEXT,                    -- 이 실행이 누구의 개인 자료를 읽었나 — 있으면 공용 기록에 쓰지 못한다
      version TEXT NOT NULL,
      opened_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      resolved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      closed_at TIMESTAMPTZ,
      closed_why TEXT);
    ${ensureCheck("agent_run_policy", {
      agent_run_policy_mode_chk: "mode IN ('personal','shared','autonomous')",
      agent_run_policy_identity_chk: "identity_kind IN ('member','agent')",
    })}
    ALTER TABLE agent_run_policy ADD COLUMN IF NOT EXISTS execution JSONB;
    ALTER TABLE agent_run_policy ADD COLUMN IF NOT EXISTS settings JSONB;
    CREATE INDEX IF NOT EXISTS agent_run_policy_agent_idx ON agent_run_policy(agent_id, opened_at DESC);
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS agent_access_request(
      id BIGSERIAL PRIMARY KEY,
      run_id TEXT NOT NULL,
      conversation_id TEXT,
      agent_id BIGINT NOT NULL REFERENCES agent(id),
      requester JSONB NOT NULL,
      requester_key TEXT NOT NULL,
      kind TEXT NOT NULL,                    -- tool 손발 하나 더 · sponsor 앞에 사람이 없는 실행의 되돌릴 수 없는 일 하나(책임자가 정한다) · data 요청한 사람이 볼 수 있는 자료 하나 · personal 그 사람의 계정 · 브라우저 · external_write 바깥 앱의 새 자리에 쓰기 · publish 개인 자료로 만든 답을 이 자리에 보이기
      capability TEXT NOT NULL,
      resource TEXT NOT NULL,
      audience JSONB NOT NULL,
      audience_key TEXT NOT NULL,
      title TEXT NOT NULL,
      what TEXT NOT NULL,                    -- 청한 것의 이름 — 허용한 뒤의 목록에 쓴다(«지식 «…» 읽기»)
      reason TEXT NOT NULL,
      approver TEXT NOT NULL,                -- 구성원 id 또는 'role:admin' — 누른 순간의 자격은 판정할 때 다시 본다
      choices JSONB NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      choice TEXT,
      decided_by TEXT,
      decided_at TIMESTAMPTZ,
      change_request_id BIGINT,              -- 계속 허용이면 그 변경안
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      expires_at TIMESTAMPTZ NOT NULL);
    ${ensureCheck("agent_access_request", {
      agent_access_request_status_chk: "status IN ('pending','granted','denied','expired')",
      agent_access_request_choice_chk: "choice IS NULL OR choice IN ('once','conversation','always','deny')",
      agent_access_request_decided_chk: "status NOT IN ('granted','denied') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL AND choice IS NOT NULL)",
    })}
    ${redefineCheck("agent_access_request", "agent_access_request_kind_chk", "kind IN ('tool','act','data','personal','external_write','publish','sponsor')")}
    -- 앞에 사람이 없는 실행이 되돌릴 수 없는 일을 청한 것(kind = 'sponsor' · #6818) — 실행이 끝나도 남고, 책임자가 허용하면 서버가 적어 둔 입력(input) 그대로 한 번 한다. outcome 은 하지 못한 까닭이다.
    --  mark 는 카드의 글로 다 적지 못한 대상의 지문(어느 줄들인가) — 정할 때 달라졌으면 하지 않는다.
    ALTER TABLE agent_access_request ADD COLUMN IF NOT EXISTS input JSONB;
    ALTER TABLE agent_access_request ADD COLUMN IF NOT EXISTS outcome TEXT;
    ALTER TABLE agent_access_request ADD COLUMN IF NOT EXISTS mark TEXT;
    -- 같은 실행이 같은 것을 두 번 청하면 하나로 합친다(동시에 청해도 하나만 남는다).
    CREATE UNIQUE INDEX IF NOT EXISTS agent_access_request_open_uidx ON agent_access_request(run_id, capability, resource, audience_key) WHERE status = 'pending';
    CREATE INDEX IF NOT EXISTS agent_access_request_approver_idx ON agent_access_request(approver) WHERE status = 'pending';
    CREATE INDEX IF NOT EXISTS agent_access_request_conv_idx ON agent_access_request(conversation_id, agent_id);
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS agent_access_grant(
      id BIGSERIAL PRIMARY KEY,
      request_id BIGINT NOT NULL REFERENCES agent_access_request(id),
      lifetime TEXT NOT NULL,                -- once = run_id 의 실행이 끝날 때까지 · conversation = conversation_id 의 대화에서 만료까지
      run_id TEXT,
      conversation_id TEXT,
      agent_id BIGINT NOT NULL REFERENCES agent(id),
      requester_key TEXT NOT NULL,
      kind TEXT NOT NULL,
      capability TEXT NOT NULL,
      resource TEXT NOT NULL,
      audience JSONB NOT NULL,
      audience_key TEXT NOT NULL,
      lender TEXT,                           -- 자기 열람권 · 계정을 빌려준 사람(data · personal · publish). 그 밖은 없다
      granted_by TEXT NOT NULL,
      granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      expires_at TIMESTAMPTZ NOT NULL,
      ended_at TIMESTAMPTZ,
      ended_by TEXT,
      ended_why TEXT,
      used_at TIMESTAMPTZ,
      used_n INT NOT NULL DEFAULT 0);
    ${ensureCheck("agent_access_grant", {
      agent_access_grant_lifetime_chk: "(lifetime = 'once' AND run_id IS NOT NULL) OR (lifetime = 'conversation' AND conversation_id IS NOT NULL)",
      agent_access_grant_lender_chk: "kind NOT IN ('data','personal','publish') OR lender IS NOT NULL",
    })}
    CREATE INDEX IF NOT EXISTS agent_access_grant_live_idx ON agent_access_grant(agent_id, requester_key) WHERE ended_at IS NULL;
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS agent_personal_use(
      agent_id BIGINT NOT NULL REFERENCES agent(id),
      member_id TEXT NOT NULL,
      granted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      revoked_at TIMESTAMPTZ,
      PRIMARY KEY (agent_id, member_id));
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_harness_rule(
      asset_kind TEXT NOT NULL,
      asset_id TEXT NOT NULL,
      subject_kind TEXT NOT NULL,            -- all 모두 · people 사람 전체 · agents 에이전트 전체 · team · member · agent(key)
      subject_id TEXT NOT NULL DEFAULT '',
      rule TEXT NOT NULL,                    -- forbid 금지 · require 필수 · on 기본 켬 · off 기본 끔(on · off 만 본인이 바꿀 수 있다)
      note TEXT,
      set_by TEXT,
      set_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY (asset_kind, asset_id, subject_kind, subject_id));
    ${ensureCheck("org_harness_rule", {
      org_harness_rule_kind_chk: "asset_kind IN ('opening','skill','subagent','command','hook','tool')",
      org_harness_rule_subject_chk: "subject_kind IN ('all','people','agents','team','member','agent') AND ((subject_kind IN ('all','people','agents')) = (subject_id = ''))",
      org_harness_rule_rule_chk: "rule IN ('forbid','require','on','off')",
    })}
  `);

  //  실행 토큰(#6666) — 이 토큰이 어느 워크스페이스의 어느 실행(· 어느 허용)인가. 칸은 그 토큰을 구울 때만 적는다(롤 창에 다른 토큰의 발급이 «없는 칸» 으로 깨지지 않게 —
  //   tool_ceiling 과 같은 규율). 읽는 쪽은 org/store/tokens.verifyDbToken 이 행에서 꺼낸다.
  await pool.query(`ALTER TABLE auth_token ADD COLUMN IF NOT EXISTS run_ref JSONB;`);
  await pool.query(`CREATE INDEX IF NOT EXISTS auth_token_run_idx ON auth_token((run_ref->>'run')) WHERE run_ref IS NOT NULL;`);
}

/** 위탁 하나가 업무 실행과 대화 실행에 한 번씩 적힌 옛 기록을 정리한다. 노드가 알려 온 위탁의 대화를 보통 대화로 보고 적은 것이다.
 *  지우지 않는다. 대화 실행에 업무 실행의 번호(settings.delegated)를 적어 조회에서 빼고, 열린 채 남은 것은 마지막 보고 시각으로 닫는다.
 *  위탁의 대화는 node/task-origin 과 같은 규칙으로 찾는다. 접수 기록이 있는 대화와 위탁이 끝난 뒤에 받은 요청은 사람이 이어서 한 것이라 그대로 둔다. 여러 번 돌아도 같다. */
export async function settleDelegatedRuns(pool: Pick<Pool, "query">): Promise<void> {
  // 위탁이 끝나고 1분이 지난 뒤에 받은 요청은 사람이 그 대화에서 이어서 한 것이다(saidByTask).
  const said = "(t.status NOT IN ('done','failed','canceled') OR t.finished_at IS NULL OR r.started_at<=t.finished_at+interval '1 minute')";
  await pool.query(`WITH twice AS (
      SELECT r.id,t.agent_run FROM org_task t JOIN session_run r ON r.tenant_id=t.tenant_id AND r.session_id=t.session_id AND r.owner=t.requester
        WHERE t.agent_run IS NOT NULL AND ${said}
      UNION
      SELECT r.id,t.agent_run FROM org_session_state o
        JOIN org_task t ON t.tenant_id=o.tenant_id AND t.requester=o.owner AND t.agent_run IS NOT NULL
          AND t.id=substring(o.dir from '(?:^|[\\\\/])delegated[\\\\/]task-([0-9]{1,15})(?:[\\\\/]|$)')::bigint
        JOIN session_run r ON r.tenant_id=o.tenant_id AND r.session_id=o.id AND r.owner=o.owner
        WHERE ${said}
    ), marked AS (
      UPDATE session_run r SET settings=COALESCE(r.settings,'{}'::jsonb)||jsonb_build_object('delegated',w.agent_run),
          state=CASE WHEN r.ended_at IS NULL THEN 'interrupted' ELSE r.state END,ended_at=COALESCE(r.ended_at,r.updated_at)
        FROM twice w WHERE r.id=w.id AND NOT COALESCE(r.settings,'{}'::jsonb) ? 'delegated'
          AND NOT EXISTS (SELECT 1 FROM session_entry e WHERE e.tenant_id=r.tenant_id AND e.session_id=r.session_id)
        RETURNING r.tenant_id,r.id,r.ended_at)
    UPDATE session_run_segment s SET ended_at=m.ended_at FROM marked m WHERE s.tenant_id=m.tenant_id AND s.run_id=m.id AND s.ended_at IS NULL`);
}
