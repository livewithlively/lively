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
  await pool.query(`
    CREATE TABLE IF NOT EXISTS agent_default(
      id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      agent_id BIGINT NOT NULL REFERENCES agent(id),
      source TEXT NOT NULL,                  -- created = 기본 에이전트로 새로 만들었다 · onboarding = 팀 온보딩이 만든 에이전트를 그대로 쓴다
      change_request_id BIGINT,              -- 만들어진 변경안(누가 · 왜)
      set_by TEXT NOT NULL,
      set_at TIMESTAMPTZ NOT NULL DEFAULT now());
    ${ensureCheck("agent_default", { agent_default_source_chk: "source IN ('created','onboarding')" })}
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
