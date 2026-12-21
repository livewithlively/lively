// 에이전트 기록 — 목적 · 지표 · 결정 · 믿음 · 원칙 · 검토의 표(#5827).
//  설계: 지식 agent-record-schema-context-store-integration-2026-11-30 · agent-record-tools-api-screen-design-2026-11-30.
//  ⚠ 이 파일의 SQL 은 스키마 원본(판 0.3)을 문장 단위로 옮긴 것이다 — 표 · 색인은 IF NOT EXISTS, 뒤에 붙이는 외래키는 pg_constraint 프로브로 멱등.
//   칸을 더할 때는 CREATE TABLE 을 고치지 말고 맨 끝에 ADD COLUMN IF NOT EXISTS 를 더한다(이미 만든 표는 CREATE 를 다시 타지 않는다).
//  ⚠ 자연키 UNIQUE(agent.key · metric.key · goal_profile.key · record_op.op_key 등)는 부팅 끝의 테넌트 칸 붙이기(db/tenant-column.ts)가
//   (tenant_id, …) 로 다시 만든다 — 이름은 그대로라 다음 부팅의 IF NOT EXISTS 는 건너뛴다. 그래서 이 표들에 ON CONFLICT (자연키) 를 쓰지 않는다
//   (쓰려면 (tenant_id, 자연키) 로 적는다 — tenant-column.ts 머리말).
//  ⚠ 코어 표를 가리키는 외래키는 대리키(project.id · source.id · activity.id · category.id · team.id)뿐이다. 글자 자연키(knowledge.name · 구성원 id)는
//   외래키로 묶지 않았다 — 테넌트 칸이 붙은 뒤에는 (name) 만으로 가리킬 유일 제약이 없다.
import type { Pool } from "pg";

/** 표 41(에이전트 기록 35 + 계획 6 — ⑪) · 색인 · 뒤에 붙이는 제약과 칸 · 설명. 문장은 배열 차례대로 돈다. */
export const RECORD_DDL: readonly string[] = [
  `-- =====================================================================
-- 에이전트 기록 스키마 — 목적 · 지표 · 결정권 · 결정 · 믿음 · 원칙 · 검토 (PostgreSQL)
-- 무엇을 담나
--  사업 목표(KPI)를 맡아 의사결정하는 에이전트가 «같은 주체로 이어지고 나아지는 데» 필요한 기록이다.
--  모델은 실행할 때마다 새로 시작하므로, 이어지는 것은 전부 여기 쌓이는 행이다.
--
-- 어디에 두나 — 코어(public 스키마)다. 앱 표(app_<워크스페이스> 스키마)가 아니다.
--  · 앱 SQL 은 자기 앱의 표만 읽고 쓴다(앱별 DB 역할 · 스키마를 붙인 이름 거부 — src/apps/app-sql.ts).
--    그래서 앱 표에서는 지식 · 자료 · 프로젝트 · 세션과 조인하거나 외래키를 걸 수 없다.
--  · 라이블리가 함께 싣는 기본 앱은 자유 SQL 을 쓸 수 없다(src/capabilities/app-store.ts).
--    이 기록을 기본 앱의 표로 두면 후보 판정처럼 여러 표를 한 번에 고치는 일을 SQL 로 할 수 없다.
--  · 이 기록은 여러 에이전트와 사람이 같이 읽는다. 앱 표는 그 앱을 세션에 붙였거나 그 앱의 도구를 거쳐야만 읽힌다.
--  · 공개범위를 지키려면 자료 표와 조인해야 한다(아래 «공개범위»). 앱 표에서는 그 조인을 할 수 없다.
--    앱이 그려 올리는 지식은 공개범위를 직접 정할 수도 없다 — 지식 저장에 공개범위 입력이 없고 새 지식은 open 으로 들어간다
--    (src/v6/knowledge-store.ts). 코어의 그리기는 저장 함수에 공개범위를 넘길 수 있다.
--  · 업무별 운영 데이터(앱마다의 값 · 문의 · 질의 기록)는 지금처럼 앱 표에 둔다. 이 스키마가 그것을 대신하지 않는다.
--
-- 지키는 코어 관례
--  · 마이그레이션 파일이 아니라 부팅 때 도는 멱등 DDL 이다 — src/v6/schema/ 에 조각을 하나 더해 initV6Schema 맨 끝에 건다
--    (CREATE TABLE IF NOT EXISTS · ensureCheck — src/v6/schema.ts).
--  · tenant_id 는 적지 않는다. 부팅 때 public 의 모든 표에 붙고(ensureTenantColumn — src/db/tenant-column.ts),
--    글자 자연키(key · name · src_key)의 유일 제약은 (tenant_id, …) 로 다시 만들어진다.
--    숫자 대리키(bigserial)와 그것을 가리키는 외래키는 그대로다.
--  · 글자 키를 가진 표(org_app · knowledge · execution_session)를 가리키는 외래키에 ON DELETE SET NULL 을 쓰지 않는다.
--    그 외래키는 (tenant_id, 칸) 두 칸짜리로 다시 만들어지는데(같은 파일), SET NULL 은 tenant_id 까지 비우려다 실패한다.
--    그래서 앱 · 지식 · 세션은 외래키 없이 값만 적는다(코어의 org_session_app 도 같은 방식이다 — src/org/schema/apps.ts).
--  · 구성원 id 는 글자 칸이고 외래키를 걸지 않는다(코어의 다른 표와 같다 — assignee · updated_by).
--  · 바뀐 이력은 org_content_audit(entity · before · after)에 남긴다. 시간에 따라 값이 바뀌는 것(계산법 · 믿음 · 결정권)은
--    «닫힌 판이 이력»이다(따로 이력 표를 두지 않는다).
--  · db_query 로 읽게 하려면 허용 목록(src/db/self/self-source.ts ITEMS_CONTENT_TABLES)에 표 이름을 더한다.
--  · 표 이름은 구현 때 다시 정한다. 코어에서 agent 라는 말은 이미 하네스 이름(claude · codex)을 뜻하는 칸에 쓰인다
--    (activity.author_agent · knowledge_revision.agent · org_ingest_policy.match_agent).
--
-- 공개범위 — 코어의 규칙(open | members + 대상 목록)을 그대로 따른다
--  · 목적과 믿음의 자리에 공개범위를 둔다(goal.visibility · belief.visibility · record_audience).
--  · 목적에 달린 것(붙은 지표 · 결정 · 예상 · 결과 · 검토 · 평가)은 그 목적을 따른다. 목적이 없는 결정은 뽑아 온 자료를 따른다.
--  · 근거 줄(belief_evidence)이 가리키는 자료가 잠겨 있으면 그 줄은 그 자료를 볼 수 있는 사람만 읽는다
--    (source.visibility · source_member 와 조인해 거른다).
--  · 잠긴 자료만을 근거로 한 후보를 채택하면 믿음의 공개범위를 그 자료에 맞춘다
--    (증류한 지식이 원본 자료의 공개범위를 물려받는 코어 규칙과 같은 방향 — src/v6/knowledge-links.ts).
--  · 그린 문서는 같은 범위로 올린다(knowledge.visibility · knowledge_member).
--
-- 앱 표로 먼저 써 본 구조에서 가져온 것
--  · 사실은 «후보 → 채택된 판»으로만 바뀐다. 여기서는 믿음(belief_candidate → belief_version).
--    자료에서 나온 주장은 모두 후보로 들어오고, 기각된 후보도 이유와 함께 남아 같은 후보가 다시 오면 걸러진다.
--  · 변경안 = 판정 한 번(change_request). 에이전트는 후보와 변경안만 내고, 반영은 판정이 한다.
--  · 판정이 반영될 때마다 판 번호가 하나 오른다(db_release → state_release). 결정과 그린 문서는 «어느 판을 보고»를 적는다.
--  · 근거는 출처 좌표와 함께 남긴다(policy_note 의 source_kind · origin_ref · source_locator · source_id).
--  · 모르는 것을 행으로 남긴다(issuer_inquiry → open_question). 자리마다 열린 질문은 하나다.
--  · 정본은 표이고, 찾아 읽는 글은 표에서 그려 지식으로 올린다(agent_doc · agent_doc_line → record_doc · record_doc_line).
--    그린 글의 줄 이름으로 표의 행을 되찾는다. 본문의 지문이 같으면 다시 올리지 않는다.
--  · 답할 때 본 문서와 그때의 판을 남긴다(decision_ref · decision_belief).
--  · 열거값은 enum 대신 text + CHECK.
--
-- 조사에서 가져온 구조(원저자의 주장 — 에이전트에 옮긴 것은 이 설계의 해석이다)
--  · 목적과 지표를 다른 표에 둔다 — 지표는 목적의 불완전한 대리값이다(Baker · Gibbons · Murphy 1994).
--  · 지표의 뜻(metric)과 계산법(metric_def)을 떼고 계산법에 판을 둔다 — 아마존의 상품 구색 지표는 이름은 그대로인데 계산법이 여러 번 바뀌었다.
--  · 지표 사이 연결은 계산식(사실)과 가설(믿음)로 가른다. 투입 · 산출은 지표의 종류가 아니라 연결의 방향이다.
--  · 점수는 계산된 것과 판단한 것을 따로 둔다(OKR 채점의 보정).
--  · 하면 안 되는 것은 부정문으로 따로 적는다(Simons 의 경계 체계).
--  · 결정권은 결정 유형별 네 층이다 — 금지 · 사전 승인 · 사후 검증 · 단독 결정. 발의 · 승인 · 실행 · 감시를 나눠 적는다(Fama · Jensen 1983).
--    최적 위치는 지식이 있는 곳보다 중앙 쪽이다(Jensen · Meckling 1992).
--  · 결과를 믿음에 반영하기 전에 «그 결과가 행동 때문에 달라졌는가»를 먼저 적는다(Levitt · March 1988 의 미신적 학습).
--  · 같은 뿌리에서 나온 근거는 한 번만 센다(같은 논문 — 조직이 자기 지식을 다시 근거로 삼는 문제).
--
-- 읽는 법 — 표는 9묶음이다
--  ① 주체  ② 목적 · 지표  ③ 경계 · 결정권  ④ 결정  ⑤ 믿음 · 원칙  ⑥ 판단 · 검토  ⑦ 변경안 · 판  ⑧ 맥락 저장소 연결  ⑨ 도구 호출의 재시도 안전
-- =====================================================================


-- ---------------------------------------------------------------------
-- ① 주체: 에이전트
--   에이전트 하나 = 맡은 사업 목표 하나를 책임지는 주체. 대화 실행과 자율 실행은 같은 에이전트가 일하는 두 방식이다.
--   화면 · 도구 · 정기 작업은 앱이 맡는다(org_app). 앱의 판 관리 · 동의(org_app_grant) · 정기 작업(jobs → org_cron)을 그대로 쓴다.
--   사람이 그 앱을 세션에 붙이면(org_session_app) 그 세션은 이 에이전트와 일하는 세션이다 — 세션과 에이전트를 잇는 표를 따로 두지 않는다.
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS agent (
  id             bigserial PRIMARY KEY,
  key            text NOT NULL UNIQUE,              -- 'conversion' 처럼 고정된 짧은 이름
  name           text NOT NULL,
  app_id         text,                              -- 이 에이전트의 화면 · 도구 · 정기 작업을 담은 앱(org_app.id — 외래키 없이 값만)
  sponsor_member text NOT NULL,                     -- 책임지는 사람(구성원 id). 자율 실행은 이 사람의 권한 ∩ 앱 동의 안에서 돈다
  stage          text NOT NULL DEFAULT 'learning'
                 CHECK (stage IN ('learning','probation','working','paused','retired')),
                 -- 회사를 파악하는 중 · 수습(제안만 하고 사람이 정한다) · 일하는 중 · 멈춤 · 물러남
  charter_md     text,                              -- 맡은 역할을 적은 글
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
)`,
  `-- ---------------------------------------------------------------------
-- ⑦ 변경안 · 판 (다른 표가 가리키므로 먼저 만든다)
--   변경안 = 판정 한 번. 목적 · 목표치 · 계산법 · 경계 · 결정권 · 믿음 · 원칙은 변경안이 반영될 때만 바뀐다.
--   누가 판정하나 — 결정권(decision_right)이 정한다. 믿음의 채택 · 원칙 바꾸기도 결정 유형의 하나로 두어 같은 표가 다스린다.
--     처음에는 사람이 판정하고, 층이 바뀌면 다른 에이전트가 판정할 수 있다(reviewed_by 에 'agent:<key>').
--     제안한 주체와 판정한 주체는 달라야 한다.
--   사람이 처리할 일(담당자 · 기한 · 알림 · 논의)은 태스크가 맡는다(task_id). 코어에 다른 구성원에게 판정을 구조화해 묻는 도구가 없다
--     — 세션 요청(org_session_ask)은 요청을 건 본인만 보고 답한다(src/org/schema/session-ask.ts).
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS change_request (
  id            bigserial PRIMARY KEY,
  kind          text NOT NULL
                CHECK (kind IN ('goal_propose','goal_revise','goal_close','goal_objection',
                                'measure_set','metric_def_change','metric_link_change','metric_retire',
                                'boundary_change','right_change',
                                'belief_add','belief_decision','belief_deprecate',
                                'principle_change','principle_promote',
                                'decision_approval','agent_change','migration')),
                -- 목적 제안 · 고침 · 닫기 · 목적에 대한 이의 / 목표치 정하기 · 계산법 바꾸기 · 지표 연결 바꾸기 · 지표 내리기
                -- / 경계 바꾸기 · 결정권 바꾸기 / 믿음 자리 추가 · 후보 판정 · 믿음 자리 폐기 / 원칙 바꾸기 · 전사로 올리기
                -- / 결정 승인(사전 승인 층) / 에이전트 만들기 · 역할 · 단계 · 책임자 바꾸기 / 옮기기
  target_kind   text,                               -- 대상 표 이름(goal · goal_measure · metric · boundary · decision_right · belief · principle · decision)
  target_id     bigint,
  payload       jsonb NOT NULL,                     -- 제안 내용(판정할 후보 id · 새 목표치 · 바꿀 문장 …)
  reason        text,
  decision_note text,                               -- 판정 이유
  proposed_by   text NOT NULL,                      -- 구성원 id 또는 'agent:<key>'
  proposed_via  text NOT NULL CHECK (proposed_via IN ('agent','human','system','migration')),
  agent_id      bigint REFERENCES agent(id),        -- 에이전트가 냈으면
  decision_id   bigint,                             -- 어느 결정에서 나왔나(아래 FK)
  review_id     bigint,                             -- 어느 검토에서 나왔나(아래 FK)
  task_id       int REFERENCES project(id) ON DELETE SET NULL,   -- 사람이 처리할 태스크(담당자 · 기한 · 알림)
  status        text NOT NULL DEFAULT 'proposed'
                CHECK (status IN ('proposed','approved','rejected','applied','withdrawn')),
  reviewed_by   text,                               -- 구성원 id 또는 'agent:<key>'
  reviewed_at   timestamptz,
  applied_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  src_key       text UNIQUE,                        -- 옮기기가 연 변경안을 다시 찾는 고정 열쇠. 사람 · 에이전트가 연 것은 NULL
  CONSTRAINT cr_reviewed CHECK (status IN ('proposed','withdrawn') OR (reviewed_at IS NOT NULL AND reviewed_by IS NOT NULL)),
  CONSTRAINT cr_not_self_reviewed CHECK (reviewed_by IS NULL OR reviewed_by <> proposed_by OR proposed_via = 'human')
                -- 에이전트가 낸 변경안을 그 에이전트가 판정하지 못한다. 사람이 자기 제안을 바로 확정하는 것은 막지 않는다
)`,
  `CREATE INDEX IF NOT EXISTS change_request_open_idx ON change_request (target_kind, target_id) WHERE status = 'proposed'`,
  `-- 판: 변경안이 반영될 때마다 하나씩 쌓인다(판정 한 번 = 판 하나). 결정은 «어느 판을 보고 정했나»를, 그린 문서는 «어느 판 기준인가»를 적는다.
CREATE TABLE IF NOT EXISTS state_release (
  id                bigserial PRIMARY KEY,
  change_request_id bigint REFERENCES change_request(id),
  note              text,
  released_at       timestamptz NOT NULL DEFAULT now(),
  src_key           text UNIQUE
)`,
  `-- ---------------------------------------------------------------------
-- ② 목적 · 지표
--   목적(goal) — 이루려는 것(서술문)과 무엇을 보고 잘했다고 할지.
--   지표(metric) — 무엇을 재려 하는가. 계산법(metric_def) — 그것을 실제로 어떻게 재는가(판).
--   목적에 붙은 지표(goal_measure) — 이 지표가 이 목적을 대리한다고 보는 근거와 목표치.
--   연결(goal_link · metric_link) · 관측(metric_point).
--   KPI · OKR · 호신 칸리 같은 방식의 차이는 프로필(goal_profile)이 담는다 — 표는 하나다.
--   주기는 셋을 따로 적는다 — 계획 기간(goal.period_*) · 측정 빈도(metric_def.grain) · 검토 빈도(goal.review_every).
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS goal_profile (
  id          bigserial PRIMARY KEY,
  key         text NOT NULL UNIQUE,                 -- 'okr' · 'kpi' · 'hoshin' · 'bsc' · 'v2mom' · 'ogsm' · 'plain'
  label       text NOT NULL,
  terms       jsonb NOT NULL DEFAULT '{}'::jsonb,   -- 화면 용어: {"goal":"Objective","measure":"Key Result"}
  kinds       jsonb NOT NULL DEFAULT '[]'::jsonb,   -- 이 방식이 쓰는 목적 종류 · 지표 분류 이름
  limits      jsonb NOT NULL DEFAULT '{}'::jsonb,   -- 개수 상한: {"goals_per_owner":5,"measures_per_goal":3}
  cadence     jsonb NOT NULL DEFAULT '{}'::jsonb,   -- 기본 주기: {"plan":"quarter","review":"week","grade":"quarter"}
  scoring     jsonb NOT NULL DEFAULT '{}'::jsonb,   -- 채점 규칙: {"expected":{"committed":1.0,"aspirational":0.7}}
  builtin     boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
)`,
  `CREATE TABLE IF NOT EXISTS goal (
  id            bigserial PRIMARY KEY,
  profile_id    bigint REFERENCES goal_profile(id),
  kind          text,                               -- 프로필이 정한 종류 이름(objective · kpi · hoshin …)
  statement     text NOT NULL,                      -- 이루려는 것(서술문)
  criteria_md   text NOT NULL,                      -- 무엇을 보고 잘했다고 할지 — 숫자로 재지 못하는 목적도 이 칸은 채운다
  rationale_md  text,                               -- 이 목적을 정한 이유(에이전트가 목적에 이의를 낼 때 이것을 본다)
  expectation   text NOT NULL DEFAULT 'committed'
                CHECK (expectation IN ('committed','aspirational','learning')),
                -- 반드시 지킬 것 · 도전(다 이루지 못하는 것이 정상) · 배우려는 것 — 같은 점수의 뜻이 달라진다
  agent_id      bigint REFERENCES agent(id),        -- 주인: 에이전트 · 구성원 · 팀 가운데 하나
  owner_member  text,
  team_id       int REFERENCES team(id),            -- 목적을 가진 팀은 지우기 전에 목적의 주인을 옮긴다
  sponsor_member text,                              -- 이 목적을 책임지는 사람(주인이 에이전트일 때 꼭)
  period_start  date,                               -- 계획 기간(상시 지표만 보는 목적이면 비움)
  period_end    date,
  review_every  text CHECK (review_every IN ('day','week','month','quarter')),   -- 검토 빈도
  visibility    text NOT NULL DEFAULT 'open' CHECK (visibility IN ('open','members')),   -- members 면 record_audience 에 적힌 사람만
  status        text NOT NULL DEFAULT 'proposed'
                CHECK (status IN ('proposed','agreed','active','closed','dropped','carried_over')),
                -- 제안 · 합의됨 · 진행 중 · 닫음 · 버림 · 다음 기간으로 넘김
  proposed_by   text NOT NULL,                      -- 구성원 id 또는 'agent:<key>'
  agreed_at     timestamptz,
  closed_at     timestamptz,
  close_note    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT goal_one_owner CHECK (num_nonnulls(agent_id, owner_member, team_id) = 1),
  CONSTRAINT goal_agent_has_sponsor CHECK (agent_id IS NULL OR sponsor_member IS NOT NULL),
  CONSTRAINT goal_period CHECK (period_end IS NULL OR period_start IS NULL OR period_end >= period_start),
  CONSTRAINT goal_agreed CHECK (status IN ('proposed','dropped') OR agreed_at IS NOT NULL)
)`,
  `CREATE INDEX IF NOT EXISTS goal_agent_idx ON goal (agent_id) WHERE agent_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS metric (
  id          bigserial PRIMARY KEY,
  key         text NOT NULL UNIQUE,                 -- 'paid_conversion'
  label       text NOT NULL,
  concept_md  text NOT NULL,                        -- 무엇을 재려 하는가(계산법이 바뀌어도 이것은 그대로다)
  unit        text,
  class       text,                                 -- 프로필별 분류 이름(KRI · RI · PI · KPI 등) — 뜻은 프로필이 정한다
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','retired')),
  retired_note text,
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
)`,
  `-- 계산법(판): 지표마다 끝이 열린 판은 하나. 닫힌 판이 이력이다. 관측과 결과는 «어느 계산법으로 쟀나»를 이 id 로 가리킨다.
CREATE TABLE IF NOT EXISTS metric_def (
  id            bigserial PRIMARY KEY,
  metric_id     bigint NOT NULL REFERENCES metric(id),
  kind          text NOT NULL CHECK (kind IN ('numeric','completion','evidence')),   -- 수치 · 완료 여부 · 증거 제출
  source        text,                               -- 등록된 읽기 데이터소스 이름(db_query 가 쓰는 길 — 읽기 전용)
  query_sql     text,                               -- 저장해 둔 조회문(단일 SELECT)
  how_md        text,                               -- 사람이 재는 지표면 재는 방법
  grain         text CHECK (grain IN ('event','day','week','month','quarter')),   -- 측정 빈도
  measured_by   text NOT NULL DEFAULT 'system' CHECK (measured_by IN ('system','member','agent')),
  valid_from    timestamptz NOT NULL DEFAULT now(),
  valid_to      timestamptz,                        -- NULL = 지금 쓰는 계산법
  change_note   text,                               -- 왜 바꿨나
  change_request_id bigint REFERENCES change_request(id),
  audited_at    timestamptz,                        -- 계산법이 뜻대로 재는지 다른 사람이 확인한 때
  audited_by    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT md_valid_range CHECK (valid_to IS NULL OR valid_to > valid_from),
  CONSTRAINT md_system_has_query CHECK (measured_by <> 'system' OR (source IS NOT NULL AND query_sql IS NOT NULL)),
  CONSTRAINT md_audited CHECK ((audited_at IS NULL) = (audited_by IS NULL))
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS metric_def_open_uq ON metric_def (metric_id) WHERE valid_to IS NULL`,
  `-- ---------------------------------------------------------------------
-- ⑤ 믿음 · 원칙 (지표 연결이 믿음을 가리키므로 ②의 연결 표보다 먼저 만든다)
--   믿음의 자리(belief) = 질문 하나.
--   후보(belief_candidate) = 근거에서 나온 주장. 채택되면 판(belief_version)이 된다.
--   근거(belief_evidence) = 원문 발췌 · 결정의 결과 · 사람의 말과 그 출처.
--   열린 질문(open_question) = 모르는 것.
--   «상충»은 저장하지 않는다 — 지금 판과 다른 대기 후보가 있으면 계산으로 안다. 후보가 지금 판과 어떤 관계인지는 판단이라 저장한다.
--   믿음은 회사 공용이다 — 에이전트마다 따로 두지 않는다. 한 에이전트가 확인한 것을 다른 에이전트와 사람이 쓴다.
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS belief (
  id          bigserial PRIMARY KEY,
  question    text NOT NULL,                        -- 이 믿음이 답하는 질문 한 문장: «결제 전환을 가장 크게 깎는 단계는 어디인가»
  kind        text NOT NULL CHECK (kind IN ('causal','metric_relation','criterion','fact')),
              -- 무엇이 무엇을 움직이나 · 지표 사이 연결 가설 · 이 회사가 무엇을 중하게 보나(판단 기준) · 확인이 필요한 사실
  scope_md    text,                                 -- 어떤 조건에서의 이야기인가
  category_id int REFERENCES category(id) ON DELETE SET NULL,   -- 맥락 저장소의 분류축(그린 문서가 이 카테고리로 간다)
  metric_id   bigint REFERENCES metric(id),         -- 어느 지표에 관한 것인가(있으면)
  visibility  text NOT NULL DEFAULT 'open' CHECK (visibility IN ('open','members')),
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('proposed','active','deprecated')),
  created_by  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
)`,
  `CREATE TABLE IF NOT EXISTS belief_candidate (
  id            bigserial PRIMARY KEY,
  belief_id     bigint NOT NULL REFERENCES belief(id),
  state         text NOT NULL CHECK (state IN ('claim','unknown')),   -- 주장 있음 · 모름(명시)
  claim         text,                               -- 주장 한 문장
  confidence    numeric CHECK (confidence >= 0 AND confidence <= 1),  -- 낸 쪽이 매긴 확신(채택 때 고칠 수 있다)
  origin        text NOT NULL
                CHECK (origin IN ('decision_outcome','human_statement','human_override','source_extract','agent_inference','review','migration')),
                -- 결정의 결과 · 사람의 말 · 사람이 제안을 뒤집은 이유 · 자료에서 뽑음 · 에이전트의 추론 · 검토 · 옮기기
  origin_ref    text,                               -- 'decision:123' · 'source:456' · 'review:7'
  relation      text CHECK (relation IN ('conflict','more_detail','new','same')),
                -- 지금 판과의 관계(판단) — 상충 · 보강 · 새 내용 · 같음
  relation_by   text,
  relation_note text,
  status        text NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending','adopted','rejected','duplicate')),
  duplicate_of  bigint REFERENCES belief_candidate(id),
  decision_reason text,                             -- 채택 · 기각 이유
  decided_by    text,
  decided_at    timestamptz,
  change_request_id bigint REFERENCES change_request(id),
  created_by    text NOT NULL,                      -- 구성원 id 또는 'agent:<key>'
  created_at    timestamptz NOT NULL DEFAULT now(),
  src_key       text UNIQUE,
  CONSTRAINT bc_claim_has_text CHECK (state <> 'claim' OR claim IS NOT NULL),
  CONSTRAINT bc_decided CHECK (status = 'pending' OR decided_at IS NOT NULL),
  CONSTRAINT bc_relation_by CHECK (relation IS NULL OR relation_by IS NOT NULL)
)`,
  `CREATE INDEX IF NOT EXISTS belief_candidate_pending_idx ON belief_candidate (belief_id) WHERE status = 'pending'`,
  `CREATE INDEX IF NOT EXISTS belief_candidate_dup_idx ON belief_candidate (duplicate_of) WHERE duplicate_of IS NOT NULL`,
  `-- 판: 채택된 후보 하나가 판 하나. 자리마다 지금 유효한 판 하나, 닫힌 판이 이력.
--  주장이나 확신이 바뀌면 새 판이다. 한 번 채택한 판의 주장 · 확신은 고치지 않는다.
--  틀린 것으로 판정돼 닫힌 판(closed_as 'refuted')은 «틀렸던 것»으로 계속 읽힌다 — 같은 주장을 다시 하지 않게.
--  support_n · refute_n · last_tested_at 은 근거 표를 센 값을 적어 두는 칸이다(판의 내용이 아니다 — 근거가 붙을 때 고친다).
CREATE TABLE IF NOT EXISTS belief_version (
  id            bigserial PRIMARY KEY,              -- 판 번호 — 결정이 «그때 어느 판을 근거로 삼았나»로 가리킨다
  belief_id     bigint NOT NULL REFERENCES belief(id),
  candidate_id  bigint NOT NULL UNIQUE REFERENCES belief_candidate(id),
  state         text NOT NULL CHECK (state IN ('claim','unknown')),
  claim         text,                               -- 채택하며 고쳤으면 후보 글과 다를 수 있다
  confidence    numeric CHECK (confidence >= 0 AND confidence <= 1),
  support_n     int NOT NULL DEFAULT 0,             -- 서로 독립인 지지 근거 수(belief_evidence.lineage_key 로 한 번만 센 값)
  refute_n      int NOT NULL DEFAULT 0,
  last_tested_at timestamptz,                       -- 이 판을 시험한 결정의 결과가 마지막으로 나온 때
  valid_from    timestamptz NOT NULL DEFAULT now(),
  valid_to      timestamptz,                        -- NULL = 지금 판
  closed_as     text CHECK (closed_as IN ('superseded','refuted','stale')),
                -- 새 판으로 바뀜 · 틀린 것으로 판정 · 조건이 바뀌어 낡음
  close_note    text,
  change_request_id bigint REFERENCES change_request(id),
  created_by    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bv_claim_has_text CHECK (state <> 'claim' OR claim IS NOT NULL),
  CONSTRAINT bv_valid_range CHECK (valid_to IS NULL OR valid_to > valid_from),
  CONSTRAINT bv_closed CHECK ((valid_to IS NULL) = (closed_as IS NULL))
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS belief_version_open_uq ON belief_version (belief_id) WHERE valid_to IS NULL`,
  `-- 근거: 무엇에 묶였나로 셋이다 — 후보(그 후보의 근거 · 채택되면 그 판의 근거로 남는다) · 판(그 판을 설명) · 자리 전체.
--  ref_kind 가 가리키는 곳: 맥락 저장소의 자료(source_id) · 지식(knowledge_name) · 결정의 결과(outcome_id) · 관측(locator) · 사람 · 코드.
CREATE TABLE IF NOT EXISTS belief_evidence (
  id            bigserial PRIMARY KEY,
  belief_id     bigint NOT NULL REFERENCES belief(id),
  candidate_id  bigint REFERENCES belief_candidate(id),
  version_id    bigint REFERENCES belief_version(id),
  kind          text NOT NULL CHECK (kind IN ('excerpt','outcome','statement','rationale','case')),
                -- 원문 발췌(글자 그대로) · 결정의 결과 · 사람의 말 · 판단 경위 · 사례
  stance        text NOT NULL CHECK (stance IN ('support','refute','context')),
  body          text NOT NULL,
  ref_kind      text CHECK (ref_kind IN ('source','knowledge','decision_outcome','metric_point','member','code','url')),
  source_id     int REFERENCES source(id) ON DELETE SET NULL,   -- 맥락 저장소의 자료(원문 보관처)
  knowledge_name text,                              -- 맥락 저장소의 지식(외래키 없이 이름으로 — 지식이 지워져도 근거 기록은 남긴다)
  outcome_id    bigint,                             -- 결정의 결과(아래 FK)
  locator       jsonb,                              -- 기계가 다시 찾는 좌표: {metric_def_id, from, to} · {repo, commit, path, start, end}
  url           text,
  method        text CHECK (method IN ('experiment','before_after','observational','statement')),   -- 근거를 얻은 방법(근거의 세기)
  counted       boolean NOT NULL DEFAULT true,      -- 믿음을 고치는 근거로 세는가 — 결과가 행동 때문이라고 볼 수 없으면 false
  lineage_key   text,                               -- 같은 뿌리에서 나온 근거를 한 번만 세는 열쇠('decision:12' · 'source:34')
  stated_on     date,                               -- 근거에 적힌 날짜
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('pending','active','stale','retired')),
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  src_key       text UNIQUE,
  -- 지지 · 반박은 «어느 주장에 대해서인가»가 있어야 뜻이 있다 — 후보나 판에 묶는다. 자리 전체에 붙는 근거는 배경(context)뿐이다.
  --  같은 결과가 새 주장의 지지이면서 옛 판의 반박이면 줄을 둘로 적는다(뿌리는 같다).
  CONSTRAINT be_stance_bound CHECK (stance = 'context' OR num_nonnulls(candidate_id, version_id) >= 1),
  -- 자료(source)는 제약으로 묶지 않는다 — 자료는 사람이 지울 수 있어야 하고, 지워지면 source_id 만 비고 발췌(body)와 뿌리(lineage_key)는 남는다.
  CONSTRAINT be_ref CHECK (ref_kind IS NULL
     OR ref_kind IN ('source','member')
     OR (ref_kind = 'knowledge' AND knowledge_name IS NOT NULL)
     OR (ref_kind = 'decision_outcome' AND outcome_id IS NOT NULL)
     OR (ref_kind IN ('metric_point','code') AND locator IS NOT NULL)
     OR (ref_kind = 'url' AND url IS NOT NULL))
)`,
  `CREATE INDEX IF NOT EXISTS belief_evidence_belief_idx ON belief_evidence (belief_id) WHERE status IN ('active','stale')`,
  `CREATE INDEX IF NOT EXISTS belief_evidence_candidate_idx ON belief_evidence (candidate_id) WHERE candidate_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS belief_evidence_source_idx ON belief_evidence (source_id) WHERE source_id IS NOT NULL`,
  `-- 열린 질문: 자리마다 하나. 같은 것을 또 모르면 새로 만들지 않고 ask_count 를 올린다. 답이 오면 후보(origin human_statement)로 들어간다.
CREATE TABLE IF NOT EXISTS open_question (
  id            bigserial PRIMARY KEY,
  belief_id     bigint NOT NULL REFERENCES belief(id),
  question      text NOT NULL,                      -- 사람에게 그대로 물을 문장
  reason        text NOT NULL CHECK (reason IN ('unknown','conflict','stale')),   -- 모름 · 근거끼리 다름 · 낡음
  ask_whom      text,                               -- 물을 사람(구성원 id) 또는 역할
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open','asked','answered','closed')),
  ask_count     int NOT NULL DEFAULT 1,
  answer_candidate_id bigint REFERENCES belief_candidate(id),
  task_id       int REFERENCES project(id) ON DELETE SET NULL,
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  closed_at     timestamptz,
  close_note    text
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS open_question_open_uq ON open_question (belief_id) WHERE status IN ('open','asked')`,
  `-- ---------------------------------------------------------------------
-- ② (이어서) 목적에 붙은 지표 · 연결 · 관측
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS goal_measure (
  id            bigserial PRIMARY KEY,
  goal_id       bigint NOT NULL REFERENCES goal(id) ON DELETE CASCADE,
  metric_id     bigint NOT NULL REFERENCES metric(id),
  role          text NOT NULL DEFAULT 'primary' CHECK (role IN ('primary','guardrail','context')),
                -- 목적을 재는 지표 · 나빠지면 안 되는 지표 · 참고로만 보는 지표
  proxy_rationale_md text,                          -- 이 지표가 이 목적을 대리한다고 보는 근거
  baseline      numeric,
  target        numeric,                            -- 목표값(범위면 low · high)
  low           numeric,
  high          numeric,
  direction     text CHECK (direction IN ('up','down','hold')),
  due_on        date,
  milestones    jsonb,                              -- 중간값: [{"on":"2027-02-01","value":3.2}]
  target_rule_md text,                              -- 목표치를 언제 어떻게 고치나 — 직전 실적을 바짝 따라가게 두지 않는다
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active','dropped')),
  dropped_note  text,
  change_request_id bigint REFERENCES change_request(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gm_primary_has_target CHECK (role <> 'primary' OR status = 'dropped' OR target IS NOT NULL OR low IS NOT NULL OR high IS NOT NULL),
  CONSTRAINT gm_uq UNIQUE (goal_id, metric_id, role)
)`,
  `-- 목적 사이 연결 네 가지: 상위에서 끌어냄 · 상위의 측정이 하위의 목적이 됨 · 다른 팀의 목적에 기여함 · 인과 가설.
CREATE TABLE IF NOT EXISTS goal_link (
  id            bigserial PRIMARY KEY,
  from_goal_id  bigint NOT NULL REFERENCES goal(id) ON DELETE CASCADE,   -- 아래쪽 · 기여하는 쪽
  to_goal_id    bigint NOT NULL REFERENCES goal(id) ON DELETE CASCADE,   -- 위쪽 · 받는 쪽
  kind          text NOT NULL CHECK (kind IN ('derived','from_measure','contributes','causal')),
  measure_id    bigint REFERENCES goal_measure(id) ON DELETE SET NULL,   -- from_measure: 위쪽 목적의 이 측정
  belief_id     bigint REFERENCES belief(id),                            -- causal: 이 연결을 받치는 믿음
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gl_noself CHECK (from_goal_id <> to_goal_id),
  CONSTRAINT gl_causal_has_belief CHECK (kind <> 'causal' OR belief_id IS NOT NULL),
  CONSTRAINT gl_uq UNIQUE (from_goal_id, to_goal_id, kind)
)`,
  `-- 지표 사이 연결: 계산식(사실) · 가설(믿음) · 짝(반대 효과를 재는 지표).
--  투입 · 산출은 지표의 종류가 아니다 — 한 연결의 to 쪽 지표가 다른 연결에서는 from 쪽이 된다.
CREATE TABLE IF NOT EXISTS metric_link (
  id              bigserial PRIMARY KEY,
  from_metric_id  bigint NOT NULL REFERENCES metric(id),   -- 움직이는 쪽
  to_metric_id    bigint NOT NULL REFERENCES metric(id),   -- 움직여지는 쪽
  kind            text NOT NULL CHECK (kind IN ('formula','hypothesis','paired')),
  formula         text,                             -- formula: 'paid / trials'
  belief_id       bigint REFERENCES belief(id),     -- hypothesis: 기대 효과 · 근거 · 검증 이력은 그 믿음의 판과 근거에 있다
  expected_lag_days int,                            -- 움직임이 나타나기까지 기대하는 날 수
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','retired')),
  change_request_id bigint REFERENCES change_request(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ml_noself CHECK (from_metric_id <> to_metric_id),
  CONSTRAINT ml_formula CHECK ((kind = 'formula') = (formula IS NOT NULL)),
  CONSTRAINT ml_hypothesis_has_belief CHECK (kind <> 'hypothesis' OR belief_id IS NOT NULL),
  CONSTRAINT ml_uq UNIQUE (from_metric_id, to_metric_id, kind)
)`,
  `-- 관측: 계산법 하나가 한 때에 낸 값. 변동 판정(평소 범위 · 예외 · 조사 중)을 함께 적는다 — 평소 범위의 변동에는 반응하지 않는다.
--  정성 사례(고객의 말 · 예외 보고)는 여기가 아니라 맥락 저장소의 자료(source)로 두고 근거(belief_evidence) · 결정 참조(decision_ref)로 잇는다.
CREATE TABLE IF NOT EXISTS metric_point (
  id            bigserial PRIMARY KEY,
  metric_def_id bigint NOT NULL REFERENCES metric_def(id),
  at            timestamptz NOT NULL,               -- 값이 가리키는 때(구간이면 시작)
  segment       text NOT NULL DEFAULT '',           -- 나눠 본 축(없으면 빈 글)
  value         numeric,                            -- 수치 지표
  done          boolean,                            -- 완료 여부 지표
  evidence_ref  text,                               -- 증거 제출 지표: 지식 이름 · 자료 id · 주소
  variation     text CHECK (variation IN ('routine','exception','investigating')),
  note          text,
  measured_by   text,
  measured_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mp_has_value CHECK (num_nonnulls(value, done, evidence_ref) >= 1),
  CONSTRAINT mp_uq UNIQUE (metric_def_id, at, segment)
)`,
  `-- ---------------------------------------------------------------------
-- ③ 경계 · 결정권
--   경계(boundary) — 하면 안 되는 것. 부정문이나 최소 기준으로 적는다. 권한(할 수 있는 것)과 따로 둔다.
--   결정권(decision_right) — 결정 유형별 층. 에이전트 · 유형마다 끝이 열린 판은 하나, 닫힌 판이 이력(거둔 권한도 지우지 않는다).
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS boundary (
  id            bigserial PRIMARY KEY,
  agent_id      bigint REFERENCES agent(id),        -- NULL 이면 모든 에이전트에 걸린다
  goal_id       bigint REFERENCES goal(id) ON DELETE CASCADE,   -- 한 목적에만 걸리는 경계면
  statement     text NOT NULL,                      -- «고객 동의 없이 요금제를 바꾸지 않는다»처럼 부정문 · 최소 기준으로
  risk_md       text,                               -- 이 경계가 막으려는 위험
  severity      text NOT NULL DEFAULT 'block' CHECK (severity IN ('block','warn')),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('proposed','active','retired')),
  valid_from    timestamptz NOT NULL DEFAULT now(),
  valid_to      timestamptz,
  change_request_id bigint REFERENCES change_request(id),
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bd_valid_range CHECK (valid_to IS NULL OR valid_to > valid_from)
)`,
  `CREATE TABLE IF NOT EXISTS decision_right (
  id            bigserial PRIMARY KEY,              -- 판 번호 — 결정이 «어느 결정권으로 정했나»로 가리킨다
  agent_id      bigint NOT NULL REFERENCES agent(id),
  area          text NOT NULL,                      -- 결정 유형: 'copy' · 'pricing' · 'experiment' · 'budget' · 'belief_adopt' …
  tier          text NOT NULL CHECK (tier IN ('forbidden','pre_approval','post_review','sole')),
                -- 금지 · 사전 승인 · 사후 검증(정하고 실행한 뒤 사람이 본다) · 단독 결정
  ratifier      text,                               -- 승인하는 주체(구성원 id · 역할 · 'agent:<key>') — 사전 승인 층
  monitor       text,                               -- 결과를 재고 살피는 주체 — 사후 검증 층에서는 그 에이전트가 아니어야 한다
  limits        jsonb,                              -- 한도: {"amount_krw":300000,"scope":"landing"}
  basis_md      text NOT NULL,                      -- 이 층으로 정한 근거(그 유형의 지식 · 측정 가능성 · 최악의 결과 · 실적)
  valid_from    timestamptz NOT NULL DEFAULT now(),
  valid_to      timestamptz,
  change_request_id bigint REFERENCES change_request(id),
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dr_valid_range CHECK (valid_to IS NULL OR valid_to > valid_from),
  CONSTRAINT dr_pre_has_ratifier CHECK (tier <> 'pre_approval' OR ratifier IS NOT NULL),
  CONSTRAINT dr_post_has_monitor CHECK (tier <> 'post_review' OR monitor IS NOT NULL)
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS decision_right_open_uq ON decision_right (agent_id, area) WHERE valid_to IS NULL`,
  `-- ---------------------------------------------------------------------
-- ④ 결정
--   결정 하나 = 행 하나. 사람의 결정도 같은 표에 쌓는다(회의 · 슬랙에서 뽑은 결정은 예상 칸이 대부분 빈다).
--   예상(decision_prediction)은 실행 전에 적고 고치지 않는다 — UPDATE 경로를 만들지 않는다(코어의 org_content_audit 와 같은 방식).
--   결과(decision_outcome)는 따로다.
--   실행은 새로 만들지 않는다 — 프로젝트 · 태스크(decision_project)와 작업 기록(activity)이 맡는다.
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS decision (
  id             bigserial PRIMARY KEY,
  goal_id        bigint REFERENCES goal(id) ON DELETE SET NULL,
  actor_kind     text NOT NULL CHECK (actor_kind IN ('agent','member')),
  agent_id       bigint REFERENCES agent(id),
  actor_member   text,                              -- 사람이 내린 결정이면 그 구성원
  area           text NOT NULL,                     -- 결정 유형(decision_right.area 와 같은 말)
  weight         text NOT NULL DEFAULT 'significant'
                 CHECK (weight IN ('small_reversible','significant','hard_to_reverse')),
                 -- 작고 되돌리기 쉬움(예상 없이 무엇을 왜 했는지만 남긴다) · 보통 · 되돌리기 어려움
  title          text NOT NULL,
  situation_md   text,                              -- 무엇을 보고 시작했나
  chosen_md      text NOT NULL,                     -- 고른 것
  rationale_md   text,                              -- 그렇게 믿은 이유
  rationale_basis text CHECK (rationale_basis IN ('data','experience','principle','directive')),
                 -- 근거의 종류: 데이터 · 경험과 직관 · 원칙 · 윗선의 방침
  revert_md      text,                              -- 되돌리는 법
  exploratory    boolean NOT NULL DEFAULT false,    -- 확신이 낮은 믿음을 시험하려고 내린 결정
  right_id       bigint REFERENCES decision_right(id),   -- 이 결정에 쓴 결정권(그때의 판)
  tier_used      text CHECK (tier_used IN ('pre_approval','post_review','sole')),
  approver       text,                              -- 승인한 주체
  overridden     boolean NOT NULL DEFAULT false,    -- 사람이 제안과 다르게 정했다
  override_reason_md text,                          -- 그 이유 — «이 회사가 무엇을 중하게 보나»(belief kind criterion)의 재료
  status         text NOT NULL DEFAULT 'draft'
                 CHECK (status IN ('draft','proposed','decided','executing','awaiting_result','measured','reviewed','rejected','cancelled')),
  release_id     bigint REFERENCES state_release(id),    -- 결정할 때 본 판
  session_id     text,                              -- 대화에서 정했으면 그 세션(execution_session.id — 값만)
  agent_job_id   bigint,                            -- 자율 실행에서 정했으면 그 작업(org_agent_job.id — 작업 행은 정리돼 없어질 수 있어 값만)
  activity_id    int REFERENCES activity(id) ON DELETE SET NULL,   -- 작업 기록(activity.type 'decision')
  source_id      int REFERENCES source(id) ON DELETE SET NULL,     -- 회의 · 슬랙에서 뽑아 온 결정이면 그 자료
  decided_at     timestamptz,
  result_due_at  timestamptz,                       -- 결과를 볼 때 — 이때 에이전트를 깨운다
  reviewed_at    timestamptz,
  review_md      text,                              -- 돌아본 내용(과정이 옳았는지의 평가는 assessment 에)
  cancel_note    text,                              -- 접은 까닭(접은 결정도 «왜 접었나»와 함께 남는다)
  created_by     text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT decision_actor CHECK ((actor_kind = 'agent') = (agent_id IS NOT NULL) AND (actor_kind = 'member') = (actor_member IS NOT NULL)),
  CONSTRAINT decision_override CHECK (NOT overridden OR override_reason_md IS NOT NULL),
  CONSTRAINT decision_decided CHECK (status IN ('draft','proposed','rejected','cancelled') OR decided_at IS NOT NULL),
  CONSTRAINT decision_cancelled CHECK (status <> 'cancelled' OR cancel_note IS NOT NULL)
)`,
  `CREATE INDEX IF NOT EXISTS decision_goal_idx ON decision (goal_id)`,
  `CREATE INDEX IF NOT EXISTS decision_due_idx ON decision (result_due_at) WHERE status = 'awaiting_result'`,
  `DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'change_request_decision_fk') THEN
    ALTER TABLE change_request ADD CONSTRAINT change_request_decision_fk FOREIGN KEY (decision_id) REFERENCES decision(id) ON DELETE SET NULL;
  END IF;
END $$`,
  `CREATE TABLE IF NOT EXISTS decision_option (
  id            bigserial PRIMARY KEY,
  decision_id   bigint NOT NULL REFERENCES decision(id) ON DELETE CASCADE,
  seq           int NOT NULL,
  label         text NOT NULL,
  description_md text,
  chosen        boolean NOT NULL DEFAULT false,
  rejected_reason_md text,                          -- 버린 이유
  CONSTRAINT do_uq UNIQUE (decision_id, seq)
)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS decision_option_chosen_uq ON decision_option (decision_id) WHERE chosen`,
  `CREATE TABLE IF NOT EXISTS decision_prediction (
  id            bigserial PRIMARY KEY,
  decision_id   bigint NOT NULL REFERENCES decision(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('numeric','signal','none')),   -- 수치 · 관찰할 수 있는 신호 · 적지 않음
  metric_id     bigint REFERENCES metric(id),
  metric_def_id bigint REFERENCES metric_def(id),   -- 예상할 때의 계산법 — 결과를 잰 계산법(decision_outcome.metric_def_id)과 다르면 바로 견주지 않는다
  segment       text,                               -- 어느 축의 값에 대한 예상인가(실험 집단 'experiment:card-late' 등 · 비면 전체)
  delta_vs      text,                               -- 예상이 «차이»일 때 무엇과의 차이인가: 'baseline'(앞 값) 또는 견줄 축의 이름('control'). 비면 low · high 는 수준 그대로다
  low           numeric,
  high          numeric,
  signal_md     text,                               -- «영업팀 문의가 줄어든다»처럼 볼 수 있는 일
  due_at        timestamptz,
  confidence    numeric CHECK (confidence >= 0 AND confidence <= 1),
  falsify_md    text,                               -- 이러면 틀린 것으로 본다
  none_reason   text,                               -- 예상을 적지 않는 까닭
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dp_numeric CHECK (kind <> 'numeric' OR (metric_id IS NOT NULL AND (low IS NOT NULL OR high IS NOT NULL) AND due_at IS NOT NULL)),
  CONSTRAINT dp_signal CHECK (kind <> 'signal' OR (signal_md IS NOT NULL AND due_at IS NOT NULL)),
  CONSTRAINT dp_none CHECK (kind <> 'none' OR none_reason IS NOT NULL)
)`,
  `CREATE TABLE IF NOT EXISTS decision_outcome (
  id             bigserial PRIMARY KEY,
  prediction_id  bigint NOT NULL UNIQUE REFERENCES decision_prediction(id) ON DELETE CASCADE,
  metric_def_id  bigint REFERENCES metric_def(id),  -- 어느 계산법으로 쟀나
  baseline_value numeric,
  actual_value   numeric,
  locator        jsonb,                             -- 값을 읽은 관측의 좌표: {metric_def_id, actual:{from,to,segment,at}, baseline:{…}} — 시스템이 재는 지표는 서버가 관측에서 읽어 채운다
  in_range       boolean,                           -- 수치 예상: 예상 범위 안이었나
  signal_observed text CHECK (signal_observed IN ('yes','partly','no')),   -- 신호 예상
  method         text NOT NULL CHECK (method IN ('experiment','before_after','observational','judgment')),
  action_sensitive text NOT NULL DEFAULT 'unclear' CHECK (action_sensitive IN ('yes','no','unclear')),
                 -- 이 결과가 그 행동 때문에 달라졌다고 볼 수 있나 — 'yes' 가 아니면 믿음 · 원칙을 고치는 근거로 세지 않는다
  confounders_md text,                              -- 섞인 요인
  interpretation_md text,
  measured_by    text NOT NULL,                     -- 잰 주체(구성원 id · 'system' · 'agent:<key>')
  measured_at    timestamptz NOT NULL DEFAULT now()
)`,
  `-- 근거가 된 결과는 지우지 못한다(지우기 동작을 주지 않는다) — 근거로 쓰인 결정은 기록에서 빠지지 않는다.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'belief_evidence_outcome_fk') THEN
    ALTER TABLE belief_evidence ADD CONSTRAINT belief_evidence_outcome_fk FOREIGN KEY (outcome_id) REFERENCES decision_outcome(id);
  END IF;
END $$`,
  `-- 결정이 근거로 삼은 믿음 — 자리가 아니라 «그때의 판»을 가리킨다.
CREATE TABLE IF NOT EXISTS decision_belief (
  decision_id       bigint NOT NULL REFERENCES decision(id) ON DELETE CASCADE,
  belief_version_id bigint NOT NULL REFERENCES belief_version(id),
  role              text NOT NULL CHECK (role IN ('assumed','against','tested')),
                    -- 근거로 삼음 · 반대 근거인데 확인하고도 진행함 · 이 결정으로 시험함
  note              text,
  PRIMARY KEY (decision_id, belief_version_id, role)
)`,
  `-- 결정할 때 본 것 — 서버가 넣어 준 것 · 에이전트가 이름으로 꺼낸 것 · 검색으로 받은 것 · 인용한 것.
--  «못 찾아서 틀렸나 · 찾고도 틀렸나»를 가르는 재료다.
CREATE TABLE IF NOT EXISTS decision_ref (
  id            bigserial PRIMARY KEY,
  decision_id   bigint NOT NULL REFERENCES decision(id) ON DELETE CASCADE,
  how           text NOT NULL CHECK (how IN ('injected','fetched','searched','cited')),
  ref_kind      text NOT NULL CHECK (ref_kind IN ('knowledge','source','metric_def','decision','url')),
  knowledge_name text,
  source_id     int REFERENCES source(id) ON DELETE SET NULL,
  metric_def_id bigint REFERENCES metric_def(id),
  ref_decision_id bigint REFERENCES decision(id) ON DELETE SET NULL,
  url           text,
  query         text,                               -- 검색이면 검색어
  rank          int,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dref_knowledge CHECK (ref_kind <> 'knowledge' OR knowledge_name IS NOT NULL),
  CONSTRAINT dref_url CHECK (ref_kind <> 'url' OR url IS NOT NULL)
)`,
  `CREATE INDEX IF NOT EXISTS decision_ref_decision_idx ON decision_ref (decision_id)`,
  `CREATE TABLE IF NOT EXISTS decision_project (
  decision_id   bigint NOT NULL REFERENCES decision(id) ON DELETE CASCADE,
  project_id    int NOT NULL REFERENCES project(id) ON DELETE CASCADE,   -- 프로젝트 · 태스크 · 서브태스크 어느 것이든
  PRIMARY KEY (decision_id, project_id)
)`,
  `-- ---------------------------------------------------------------------
-- ⑤ (이어서) 원칙 — 에이전트가 일하는 방식. 에이전트별로 두고, 검증된 것은 전사(agent_id NULL)로 올린다.
--   원칙은 «교훈»만 담는다. 그 원칙이 나온 경험(principle_case)을 함께 남겨, 근거가 몇 건이었고 어떤 조건이었는지 되짚을 수 있게 한다.
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS principle (
  id            bigserial PRIMARY KEY,
  agent_id      bigint REFERENCES agent(id),        -- NULL = 전사 원칙
  statement     text NOT NULL,                      -- «가격을 건드리는 제안은 영업팀에 먼저 묻는다»
  rationale_md  text,
  status        text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','active','retired')),
  supersedes_id bigint REFERENCES principle(id),    -- 이 원칙이 대신하는 옛 원칙
  promoted_from_id bigint REFERENCES principle(id), -- 전사로 올린 것이면 원래 에이전트 원칙
  valid_from    timestamptz,
  valid_to      timestamptz,
  review_id     bigint,                             -- 어느 검토에서 나왔나(아래 FK)
  change_request_id bigint REFERENCES change_request(id),
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT principle_active_has_from CHECK (status <> 'active' OR valid_from IS NOT NULL)
)`,
  `CREATE INDEX IF NOT EXISTS principle_agent_idx ON principle (agent_id) WHERE status = 'active'`,
  `CREATE TABLE IF NOT EXISTS principle_case (
  principle_id  bigint NOT NULL REFERENCES principle(id) ON DELETE CASCADE,
  decision_id   bigint NOT NULL REFERENCES decision(id) ON DELETE CASCADE,
  role          text NOT NULL CHECK (role IN ('basis','counter','not_precedent')),
                -- 근거가 된 경험 · 반대되는 경험 · 선례로 치지 않는 경험(운이 크게 작용한 경우 등)
  note          text,
  PRIMARY KEY (principle_id, decision_id)
)`,
  `-- ---------------------------------------------------------------------
-- ⑥ 판단 · 검토
--   판단 평가(assessment) — 지표가 재지 못하는 것에 대한 평가, 계산된 점수를 고친 것, 결정의 과정이 옳았는지.
--     결과로 결정의 질을 재지 않는다 — 과정 평가(dimension 'process')를 결과(decision_outcome)와 따로 적는다.
--   검토(review) — 점검 · 채점 · 회고 · 감사 · 목적 정하기. 무엇을 다뤘고 무엇이 나왔는지는 review_item 에.
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS review (
  id            bigserial PRIMARY KEY,
  kind          text NOT NULL CHECK (kind IN ('goal_setting','checkin','grading','retro','audit')),
  agent_id      bigint REFERENCES agent(id),
  goal_id       bigint REFERENCES goal(id) ON DELETE SET NULL,
  period_start  date,
  period_end    date,
  held_at       timestamptz,
  session_id    text,                               -- 대화로 했으면 그 세션
  participants  text[] NOT NULL DEFAULT '{}',       -- 구성원 id · 'agent:<key>'
  summary_md    text,
  knowledge_name text,                              -- 회의록 지식(있으면)
  status        text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','held','skipped')),
  held_by       text,                               -- 열렸다고 확정한 주체. 사람이 참여한 검토는 사람(구성원 id)이 확정한다 — 확정 전의 평가는 실적으로 세지 않는다
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT review_held CHECK (status <> 'held' OR (held_at IS NOT NULL AND held_by IS NOT NULL))
)`,
  `DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'change_request_review_fk') THEN
    ALTER TABLE change_request ADD CONSTRAINT change_request_review_fk FOREIGN KEY (review_id) REFERENCES review(id) ON DELETE SET NULL;
  END IF;
END $$`,
  `DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'principle_review_fk') THEN
    ALTER TABLE principle ADD CONSTRAINT principle_review_fk FOREIGN KEY (review_id) REFERENCES review(id) ON DELETE SET NULL;
  END IF;
END $$`,
  `CREATE TABLE IF NOT EXISTS review_item (
  id            bigserial PRIMARY KEY,
  review_id     bigint NOT NULL REFERENCES review(id) ON DELETE CASCADE,
  kind          text NOT NULL
                CHECK (kind IN ('decision_review','belief_change','principle_change','right_change','goal_objection',
                                'target_change','metric_change','assumption_debate','org_feedback')),
                -- 결정 돌아보기 · 믿음 바꾸기 · 원칙 바꾸기 · 결정권 바꾸기 · 목적에 대한 이의
                -- · 목표치 바꾸기 · 지표 · 계산법 바꾸기 · 가정에 대한 토론 · 조직에 주는 피드백
  decision_id   bigint REFERENCES decision(id) ON DELETE SET NULL,
  change_request_id bigint REFERENCES change_request(id) ON DELETE SET NULL,   -- 이 안건에서 나온 변경안
  note_md       text,
  created_at    timestamptz NOT NULL DEFAULT now()
)`,
  `CREATE TABLE IF NOT EXISTS assessment (
  id            bigserial PRIMARY KEY,
  target_kind   text NOT NULL CHECK (target_kind IN ('goal','goal_measure','decision','agent')),
  target_id     bigint NOT NULL,
  dimension     text NOT NULL,                      -- 'attainment'(달성) · 'process'(과정이 옳았나) · '브랜드 신뢰'처럼 재지 못하는 차원
  computed_score numeric,                           -- 계산된 점수(있으면)
  judged_score  numeric,                            -- 사람이 고친 점수
  rating        text,                               -- 점수가 아니면: sound · partly · unsound 같은 등급
  rationale_md  text NOT NULL,                      -- 그렇게 본 이유
  assessor_kind text NOT NULL CHECK (assessor_kind IN ('member','agent')),
  assessor      text NOT NULL,
  review_id     bigint REFERENCES review(id) ON DELETE SET NULL,
  assessed_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT as_has_judgment CHECK (num_nonnulls(judged_score, rating) >= 1)
)`,
  `CREATE INDEX IF NOT EXISTS assessment_target_idx ON assessment (target_kind, target_id)`,
  `-- ---------------------------------------------------------------------
-- ⑧ 맥락 저장소 연결
--
--   (가) 공개범위 대상 — 코어의 knowledge_member · source_member 와 같은 꼴이다.
--        members 인데 대상이 비면 관리자만 본다(코어와 같은 닫힌 기본값 — src/v6/schema/ui-vis.ts).
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS record_audience (
  record_kind   text NOT NULL CHECK (record_kind IN ('goal','belief')),
  record_id     bigint NOT NULL,
  subject_kind  text NOT NULL DEFAULT 'member' CHECK (subject_kind IN ('member','team')),
  subject_id    text NOT NULL,                      -- 구성원 id 또는 팀 id
  added_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (record_kind, record_id, subject_kind, subject_id)
)`,
  `-- ---------------------------------------------------------------------
--   (나) 표에서 그려 지식으로 올리는 문서
--   정본은 위의 표이고, 에이전트와 사람이 찾아 읽는 글은 지식(knowledge)이다. 서버가 표에서 그려 올린다.
--   그린 지식은 검색 · 자동 소환 · 위키링크 · 카테고리 · 공개범위 · 댓글을 다른 지식과 똑같이 쓴다.
--
--   문서 단위(처음 판)
--    · 목적 문서 — 목적 하나: 서술문 · 평가 준거 · 붙은 지표와 목표치 · 경계 · 그 목적의 결정 목록(제목과 상태만).
--    · 결정 문서 — 보통 이상(weight significant · hard_to_reverse)의 결정 하나: 상황 · 선택지와 버린 이유 · 예상 · 결과 · 근거로 삼은 믿음.
--        작고 되돌리기 쉬운 결정은 따로 문서를 만들지 않는다(목적 문서의 목록에만 나온다) — 자동 소환을 작은 결정이 채우지 않게.
--    · 믿음 문서 — 믿음의 자리 하나: 질문 · 지금 판 · 근거 · 틀린 것으로 닫힌 판 · 대기 후보 · 열린 질문.
--    · 원칙 문서 — 에이전트 하나: 원칙 · 경계 · 결정권.
--   문서 단위는 나중에 바꿀 수 있다 — 문서는 표에서 다시 그리면 되고 표는 그대로다.
--   에이전트가 깨어날 때 받는 글(브리프)은 지식으로 올리지 않는다 — 열린 결정처럼 자주 바뀌는 것을 담으므로 요청 때 표에서 그린다.
--
--   올릴 때 함께 잇는 것(전부 코어에 이미 있는 표)
--    · 근거로 쓴 자료 → knowledge_source(relation 'cites'). 잠긴 자료를 더 넓게 열린 문서에서 잇는 것은 코어가 거절한다
--        (src/v6/knowledge-links.ts).
--    · 실행 프로젝트 → project_knowledge(relation 'required'). 그 프로젝트의 세션이 받는 AGENTS.md 의 «필요지식» 절에 결정 문서가 실린다
--        (src/v6/agents-md.ts). 실행하는 세션이 «왜 하는 일인가»를 처음부터 안다.
--    · 작업 기록 → activity_knowledge(relation 'decided').
--    · 문서 사이 연결 → 본문의 [[지식 이름]]. 저장할 때 knowledge_link 로 저절로 만들어진다(src/v6/knowledge-store.ts).
--
--   규칙
--    · 같은 입력이면 본문이 글자까지 같다 — 본문에 그린 시각 · 판 번호 · 자주 바뀌는 값(지금 지표 값)을 넣지 않는다.
--    · 본문의 지문이 같으면 다시 올리지 않는다 — 지식은 글이 바뀌면 벡터를 비우고 뒤에서 다시 채우므로
--      (src/v6/knowledge-store.ts · src/v6/embedding-backfill.ts) 그동안 뜻 검색에서 빠진다.
--    · 같은 사실이 두 문서에 실리면 한쪽은 검색 제외(knowledge.searchable = false)로 올린다.
--
--   줄 대응표(record_doc_line): 그린 문서의 «줄 이름» → 표의 행. 에이전트가 «지식 이름 + 줄 이름»으로 인용하면 서버가 행을 찾는다.
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS record_doc (
  name          text PRIMARY KEY,                   -- 지식 이름(knowledge.name). 올리기 전에도 행이 있을 수 있어 외래키를 두지 않는다
  kind          text NOT NULL CHECK (kind IN ('goal','decision','belief','principle_set')),
  target_kind   text NOT NULL CHECK (target_kind IN ('goal','decision','belief','agent')),
  target_id     bigint NOT NULL,
  release_id    bigint REFERENCES state_release(id),   -- 이 판 기준으로 본문이 맞다
  body_sha256   text NOT NULL,                      -- 올린 본문의 지문
  published_at  timestamptz,                        -- 지식으로 올린 시각(NULL = 아직)
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT rd_uq UNIQUE (kind, target_kind, target_id)
)`,
  `CREATE TABLE IF NOT EXISTS record_doc_line (
  doc_name      text NOT NULL REFERENCES record_doc(name) ON DELETE CASCADE,
  label         text NOT NULL,                      -- 줄 이름
  seq           int NOT NULL DEFAULT 1,             -- 묶은 줄이면 대상마다 1, 2, …
  record_kind   text NOT NULL
                CHECK (record_kind IN ('goal','goal_measure','metric_link','decision','decision_option','decision_prediction','decision_outcome',
                                       'belief_version','belief_candidate','belief_evidence','open_question',
                                       'principle','boundary','decision_right')),
  record_id     bigint NOT NULL,
  PRIMARY KEY (doc_name, label, seq)
)`,
  `CREATE INDEX IF NOT EXISTS record_doc_line_record_idx ON record_doc_line (record_kind, record_id)`,
  `-- ---------------------------------------------------------------------
--   (다) 지식 쪽에 더하는 칸 하나: 이 지식이 표에서 그려 올린 사본임을 적는다.
--   지금 코어에서 «여기서 고치면 덮인다»를 막아 주는 것은 외부 미러(external_system 이 있는 행)뿐이다
--   (src/capabilities/knowledge/mirror-guard.ts). 표에서 그려 올린 지식에는 표식이 없어 사람이 고치면 다음에 올릴 때 조용히 덮인다
--   이 칸이 있으면 본문 · 제목 쓰기를 같은 방식으로 거절하고 «고칠 곳은 표»라고 안내할 수 있다.
--   값: 'record:goal' · 'record:decision' · 'record:belief' · 'record:principle_set'  (앱이 그린 문서로 넓히면 'app:<앱 id>')
-- ---------------------------------------------------------------------
ALTER TABLE knowledge ADD COLUMN IF NOT EXISTS drawn_from text`,
  `-- ---------------------------------------------------------------------
-- ⑨ 도구 호출의 재시도 안전
--   쓰는 도구는 호출마다 열쇠(key)를 받을 수 있다. 같은 열쇠로 다시 부르면 처음의 응답을 그대로 돌려주고 아무것도 다시 쓰지 않는다.
--   연결이 끊겨 응답을 못 받은 에이전트가 같은 결정 · 같은 후보를 두 번 적는 것을 막는다.
--   코어에는 이 용도의 공용 장치가 없다(activity_log 의 external_system + external_id 처럼 도구마다 따로 있다).
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS record_op (
  op_key      text PRIMARY KEY,                     -- 부르는 쪽이 정한 열쇠(세션 id + 일련번호처럼)
  tool        text NOT NULL,
  actor       text NOT NULL,                        -- 그 호출을 낸 주체(구성원 id · 'agent:<key>' · 'system') — 처음의 응답은 이 주체에게만 돌려준다
  result      jsonb NOT NULL,                       -- 처음의 응답
  created_at  timestamptz NOT NULL DEFAULT now()
)`,
  `-- ---------------------------------------------------------------------
-- ⑩ 에이전트의 설정 — 일하는 방식 · 손발 · 리듬(#5827 · 대표 결정 2026-12-01 «앱 판을 올리지 않고 에이전트 설정을 바꾼다 · 권한도»)
--   바꾸는 길은 에이전트 변경안(agent_change) 하나다 — 사람이 화면에서 바꾸면 곧바로, 에이전트가 내면 사람이 판정한다(권한 유형).
--   실행은 늘 여기서 지시 · 도구 상한을 읽는다(ai-runs submitRun 의 agent_key) — 앱 매니페스트의 작업 선언을 고치지 않는다.
--   tools: null = 아직 정하지 않음(그 앱 작업의 선언 ai.tools 를 쓴다 — 옮기기 전 호환) · [] = 기본 기록 도구만 · 목록 = 기본 ∪ 목록.
--   routines: [{key, title, cron, task_md, enabled}] — 정기 작업 행(org_cron 'agent:<key>:<리듬>')을 반영 때 맞춘다.
-- ---------------------------------------------------------------------
ALTER TABLE agent ADD COLUMN IF NOT EXISTS instructions_md text`,
  `ALTER TABLE agent ADD COLUMN IF NOT EXISTS tools jsonb`,
  `ALTER TABLE agent ADD COLUMN IF NOT EXISTS routines jsonb NOT NULL DEFAULT '[]'::jsonb`,
  `-- 지표 계산법 실행기(#5827 3단계) — 계산법을 정한 신원(실행기는 그 신원의 권한으로 조회한다) · 마지막 고장(성공하면 지운다).
ALTER TABLE metric_def ADD COLUMN IF NOT EXISTS defined_by text`,
  `ALTER TABLE metric_def ADD COLUMN IF NOT EXISTS measure_error text`,
  `ALTER TABLE metric_def ADD COLUMN IF NOT EXISTS measure_error_at timestamptz`,
  `-- 에이전트 신원(#5827 1단계 · 대표 결정 2026-12-02) — 에이전트마다 워크스페이스 구성원 하나(org_member kind 'agent')로 일한다.
--   member_id: 이어진 구성원(커밋 뒤에 만들어 한 번만 잇는다 — v6/record/agent-member.ensureAgentMember). «에이전트 구성원» 판정은 이 연결이다(kind 가 아니라).
--   requesters: 일을 맡길 수 있는 쪽 [{kind:'all'} | {kind:'member',id} | {kind:'team',id} | {kind:'app',id}] · null = 정하기 전(종전 — 모두 + 그 에이전트를 돌리던 앱).
--   보기는 모두 · 고치기 제안은 누구나 · 책임자는 sponsor_member(늘 요청할 수 있다).
ALTER TABLE agent ADD COLUMN IF NOT EXISTS member_id text`,
  `CREATE UNIQUE INDEX IF NOT EXISTS agent_member_uq ON agent (member_id) WHERE member_id IS NOT NULL`,
  `ALTER TABLE agent ADD COLUMN IF NOT EXISTS requesters jsonb`,
  `-- #5827 2단계 — «바깥 앱에 쓰기» 손발(bridge_post)의 범위: [{bridge, places:[채널 id]}]. 관리자가 판정한다(수집기 채널 고르기와 같다). null · [] = 어디에도 쓰지 못한다.
ALTER TABLE agent ADD COLUMN IF NOT EXISTS writes jsonb`,
  `-- #6666 — 어떤 모델로 · 얼마나 깊이 · 어느 컴퓨터에서 도나 {model, effort, node}. null · 빠진 칸 = 계정과 워크스페이스의 기본값(v6/record/run-setup). node 는 셸이 그 컴퓨터에서 돌게 하는 일이라 관리자가 판정한다.
ALTER TABLE agent ADD COLUMN IF NOT EXISTS run_setup jsonb`,
  `-- #5827 4단계 — 사람이 대화(세션)에서 에이전트로 일하며 낸 변경안 · 결정의 그 사람(구성원 id). 이 기록은 결정권의 바로 확정을 쓰지 않고,
--   잇기 · 고치기 · 거두기는 그 사람만 한다(격리 리뷰 4단계 R1 F1 · F2). null = 에이전트가 스스로(실행) 냈거나 사람이 사람으로 냈다.
ALTER TABLE change_request ADD COLUMN IF NOT EXISTS steered_by text`,
  `ALTER TABLE decision ADD COLUMN IF NOT EXISTS steered_by text`,
  `-- 사람이 에이전트에게 남긴 말(방향 · 우선순위 · 잘한 점 · 고칠 점) — 다음 실행의 지시에 실리고, 실린 실행을 적는다(전달됨).
--   검토(review)와 다르다: 검토는 열고 · 참여하고 · 확정하는 모임이고, 이것은 한 사람이 언제든 남기는 한마디다.
CREATE TABLE IF NOT EXISTS agent_feedback (
  id            bigserial PRIMARY KEY,
  agent_id      bigint NOT NULL REFERENCES agent(id),
  author_member text NOT NULL,                        -- 남긴 사람(구성원 id) — 에이전트는 남기지 못한다
  body_md       text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  delivered_run bigint,                               -- 처음 실린 실행(org_agent_run.id · 2026-12-22 전의 것은 org_app_ai_run.id — 외래키 없이 값만)
  delivered_at  timestamptz
)`,
  `CREATE INDEX IF NOT EXISTS agent_feedback_agent_idx ON agent_feedback (agent_id, id DESC)`,
  `-- =====================================================================
-- 설명
-- =====================================================================
COMMENT ON TABLE agent IS '에이전트 — 맡은 사업 목표 하나를 책임지는 주체. 대화와 자율 실행은 같은 에이전트의 두 실행 방식'`,
  `COMMENT ON TABLE change_request IS '변경안 — 판정 한 번. 목적 · 목표치 · 계산법 · 경계 · 결정권 · 믿음 · 원칙은 변경안이 반영될 때만 바뀐다'`,
  `COMMENT ON TABLE state_release IS '판 — 변경안이 반영될 때마다 하나씩. 결정과 그린 문서가 어느 판 기준인지 가린다'`,
  `COMMENT ON TABLE goal_profile IS '프로필 — KPI · OKR · 호신 칸리 같은 방식별 용어 · 개수 상한 · 주기 · 채점 규칙'`,
  `COMMENT ON TABLE goal IS '목적 — 이루려는 것(서술문)과 무엇을 보고 잘했다고 할지. 지표와 따로 둔다'`,
  `COMMENT ON TABLE metric IS '지표 — 무엇을 재려 하는가. 계산법이 바뀌어도 그대로'`,
  `COMMENT ON TABLE metric_def IS '계산법(판) — 지표를 실제로 어떻게 재는가. 지표마다 지금 쓰는 판 하나, 닫힌 판이 이력'`,
  `COMMENT ON TABLE goal_measure IS '목적에 붙은 지표 — 이 지표가 이 목적을 대리한다고 보는 근거와 목표치'`,
  `COMMENT ON TABLE goal_link IS '목적 사이 연결 — 끌어냄 · 상위 측정이 하위 목적이 됨 · 기여 · 인과 가설'`,
  `COMMENT ON TABLE metric_link IS '지표 사이 연결 — 계산식(사실) · 가설(믿음) · 짝(반대 효과를 재는 지표)'`,
  `COMMENT ON TABLE metric_point IS '관측 — 계산법 하나가 한 때에 낸 값과 변동 판정'`,
  `COMMENT ON TABLE boundary IS '경계 — 하면 안 되는 것. 부정문이나 최소 기준으로 적는다'`,
  `COMMENT ON TABLE decision_right IS '결정권(판) — 결정 유형별 층(금지 · 사전 승인 · 사후 검증 · 단독 결정)과 승인 · 감시 주체'`,
  `COMMENT ON TABLE decision IS '결정 — 사람의 결정도 같은 표. 상황 · 고른 것 · 이유 · 쓴 결정권 · 그때 본 판'`,
  `COMMENT ON TABLE decision_option IS '선택지 — 검토한 것과 버린 이유'`,
  `COMMENT ON TABLE decision_prediction IS '예상 — 실행 전에 적고 고치지 않는다. 수치 · 관찰할 신호 · 적지 않음'`,
  `COMMENT ON TABLE decision_outcome IS '결과 — 잰 방법 · 섞인 요인 · 그 결과가 행동 때문이었는지'`,
  `COMMENT ON TABLE decision_belief IS '결정이 근거로 삼은 믿음 — 그때의 판을 가리킨다'`,
  `COMMENT ON TABLE decision_ref IS '결정할 때 본 것 — 넣어 준 것 · 꺼낸 것 · 검색으로 받은 것 · 인용한 것'`,
  `COMMENT ON TABLE decision_project IS '결정의 실행 — 프로젝트 · 태스크'`,
  `COMMENT ON TABLE belief IS '믿음의 자리 — 질문 하나. 회사 공용'`,
  `COMMENT ON TABLE belief_candidate IS '후보 — 근거에서 나온 주장. 채택되면 판이 되고, 기각도 이유와 함께 남는다'`,
  `COMMENT ON TABLE belief_version IS '판 — 채택된 후보 하나. 자리마다 지금 판 하나, 닫힌 판이 이력. 틀린 것으로 닫힌 판도 계속 읽힌다'`,
  `COMMENT ON TABLE belief_evidence IS '근거 — 원문 발췌 · 결정의 결과 · 사람의 말과 그 출처. 같은 뿌리의 근거는 한 번만 센다'`,
  `COMMENT ON TABLE open_question IS '열린 질문 — 모르는 것. 자리마다 하나, 답이 오면 후보로 들어간다'`,
  `COMMENT ON TABLE principle IS '원칙 — 에이전트가 일하는 방식. 에이전트별, 검증되면 전사로'`,
  `COMMENT ON TABLE principle_case IS '원칙이 나온 경험 — 근거 · 반대 · 선례로 치지 않음'`,
  `COMMENT ON TABLE review IS '검토 — 목적 정하기 · 점검 · 채점 · 회고 · 감사'`,
  `COMMENT ON TABLE review_item IS '검토 안건 — 다룬 결정과 거기서 나온 변경안'`,
  `COMMENT ON TABLE assessment IS '판단 평가 — 재지 못하는 것의 평가 · 계산 점수의 보정 · 결정 과정의 평가'`,
  `COMMENT ON TABLE record_audience IS '공개범위 대상 — 목적 · 믿음을 볼 수 있는 구성원 · 팀'`,
  `COMMENT ON TABLE record_doc IS '그린 문서 — 표에서 그려 지식으로 올리는 글. 본문의 지문으로 다시 올릴지 가린다'`,
  `COMMENT ON TABLE record_doc_line IS '줄 대응표 — 그린 문서의 줄 이름 → 표의 행'`,
  `COMMENT ON TABLE record_op IS '도구 호출 기록 — 같은 열쇠로 다시 부르면 처음의 응답을 돌려준다'`,
  `COMMENT ON COLUMN knowledge.drawn_from IS '이 지식은 표에서 그려 올린 사본이다 — 본문 · 제목은 여기서 고치지 않는다'`,
  `COMMENT ON TABLE agent_feedback IS '피드백 — 사람이 에이전트에게 남긴 한마디. 다음 실행의 지시에 실린다'`,
  `COMMENT ON COLUMN agent.tools IS '손발 — 실행이 쓸 수 있는 라이블리 도구(기본 기록 도구에 더한다). null 이면 그 앱 작업의 선언을 쓴다'`,
  `COMMENT ON COLUMN agent.routines IS '리듬 — 정기 실행 [{key, title, cron, task_md, enabled}]. 반영 때 정기 작업 행을 맞춘다'`,
  `-- =====================================================================
-- ⑪ 계획 · 실행 연결 (#5975 · 대표 결정 2026-12-07 «목표와 계획은 코어에, 실행은 프로젝트 · 태스크에, 둘은 매핑으로»)
--   세 층이다 — 목표(goal · 위 ②) → 계획(여기) → 실행(project · task — 세션이 저절로 만든다).
--   프로젝트 · 태스크는 «실행 기록»이다: 세션 하나가 태스크 하나이고(#4084), 소속 없는 세션은 프로젝트를 새로 만든다.
--     그래서 사람이 «이번 주에 무엇을 끝내기로 했나»를 인지하는 단위가 아니다(2026-12-07 실측 — 최근 28일 새 프로젝트 144개 중 사람이 이름 지은 것 20개).
--   계획은 사람과 에이전트가 직접 적는다 — 주기(plan_cycle) 안의 계획 항목(plan_item) · 날마다의 스크럼(scrum_entry · scrum_line) · 주기 끝의 회고(retro_note).
--   계획과 실행은 매핑(plan_item_project)으로만 잇는다 — 결정의 실행(decision_project)과 같은 꼴이다. 세션 없이 하는 일(미팅 · 서류)은 매핑이 0개다.
--   주인(owner) · 쓴 쪽(created_by · linked_by)은 이 기록의 주체 표기다 — 구성원 id 또는 'agent:<key>'(change_request.proposed_by · review.participants 와 같다).
--   공개범위를 따로 두지 않는다(열린 기록) — 이어진 목적이 잠겨 있으면 읽는 쪽이 그 목적의 글만 가린다.
--   유일 제약은 자연키라 부팅 끝에 (tenant_id, …) 로 다시 만들어진다 — ON CONFLICT (자연키) 를 쓰지 않는다(이 파일 머리말).
-- =====================================================================

-- 주기 — 스프린트 하나(보통 한 주). 계획 회의가 열고(planned_at), 회고가 닫는다(closed_at).
CREATE TABLE IF NOT EXISTS plan_cycle (
  id            bigserial PRIMARY KEY,
  title         text NOT NULL,                      -- «12월 2주»
  period_start  date NOT NULL,
  period_end    date NOT NULL,
  status        text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','active','closed')),   -- 계획 중 · 진행 중 · 닫음
  note_md       text,                               -- 이 주기에 집중할 것
  planned_at    timestamptz,                        -- 계획 회의를 마친 때(진행 중으로 넘긴 때)
  planned_by    text,
  closed_at     timestamptz,
  closed_by     text,
  close_note    text,                               -- 어떻게 끝났나
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plan_cycle_period CHECK (period_end >= period_start),
  CONSTRAINT plan_cycle_closed CHECK (status <> 'closed' OR (closed_at IS NOT NULL AND closed_by IS NOT NULL)),
  CONSTRAINT plan_cycle_start_uq UNIQUE (period_start)
)`,
  `-- 계획 항목 — 그 주기에 끝내기로 한 결과 한 줄. 주기가 없으면(cycle_id NULL) 아직 어느 주기에도 넣지 않은 후보다.
--   track: 스프린트(그 주기의 목표에 직접 걸린 일) · 펀더멘탈(운영 · 기반처럼 계속 해야 하는 일).
--   status: 제안(에이전트가 낸 초안 — 사람이 계획으로 받는다) · 계획 · 진행 · 끝냄 · 버림 · 다음 주기로 넘김.
--   끝냄은 주인이 적는다 — 붙은 실행이 다 끝났다고 저절로 끝나지 않는다(세션이 끝난 것과 결과를 낸 것은 다르다).
CREATE TABLE IF NOT EXISTS plan_item (
  id            bigserial PRIMARY KEY,
  cycle_id      bigint REFERENCES plan_cycle(id) ON DELETE SET NULL,
  statement     text NOT NULL,                      -- 끝내기로 한 결과(한 줄)
  detail_md     text,
  track         text NOT NULL DEFAULT 'sprint' CHECK (track IN ('sprint','fundamental')),
  goal_id       bigint REFERENCES goal(id) ON DELETE SET NULL,            -- 이어진 목적(없을 수 있다)
  measure_id    bigint REFERENCES goal_measure(id) ON DELETE SET NULL,    -- 그 목적의 어느 지표(핵심 결과)를 움직이려는가
  owner         text,                               -- 맡은 쪽: 구성원 id 또는 'agent:<key>'(후보는 비어 있을 수 있다)
  status        text NOT NULL DEFAULT 'planned'
                CHECK (status IN ('proposed','planned','active','done','dropped','carried_over')),
  priority      text CHECK (priority IS NULL OR priority IN ('urgent','high','normal','low')),   -- 프로젝트의 우선순위와 같은 말
  due_on        date,                               -- 주기 안의 기한(없으면 주기 끝)
  sort          int NOT NULL DEFAULT 0,
  carried_from_id bigint REFERENCES plan_item(id) ON DELETE SET NULL,     -- 넘겨 온 앞 주기의 항목
  closed_at     timestamptz,
  close_note    text,
  created_by    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT plan_item_closed CHECK (status NOT IN ('done','dropped','carried_over') OR closed_at IS NOT NULL)
)`,
  `CREATE INDEX IF NOT EXISTS plan_item_cycle_idx ON plan_item (cycle_id, sort, id)`,
  `CREATE INDEX IF NOT EXISTS plan_item_owner_idx ON plan_item (owner) WHERE owner IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS plan_item_goal_idx ON plan_item (goal_id) WHERE goal_id IS NOT NULL`,
  `-- 계획 항목의 실행 — 프로젝트 · 태스크 · 서브태스크 어느 것이든(같은 표다). 누가 어떤 길로 이었는지를 남긴다(사람이 고친 연결을 세기 위해).
CREATE TABLE IF NOT EXISTS plan_item_project (
  plan_item_id  bigint NOT NULL REFERENCES plan_item(id) ON DELETE CASCADE,
  project_id    int NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  linked_by     text NOT NULL,                      -- 구성원 id 또는 'agent:<key>'
  linked_via    text NOT NULL DEFAULT 'human' CHECK (linked_via IN ('human','agent','session')),   -- 사람이 · 에이전트가 · 계획 항목에서 연 세션이
  note          text,                               -- 왜 이 실행이 이 항목의 것인가(에이전트가 이었을 때)
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (plan_item_id, project_id)
)`,
  `CREATE INDEX IF NOT EXISTS plan_item_project_project_idx ON plan_item_project (project_id)`,
  `-- 스크럼 — 한 주체의 하루. 줄(scrum_line)이 그날 할 일(plan)과 계획 밖에 한 일(extra)이다.
--   «직전 영업일에 한 일»은 저장하지 않는다 — 직전 영업일의 줄 가운데 끝낸 것과 계획 밖에 한 일로 계산한다.
CREATE TABLE IF NOT EXISTS scrum_entry (
  id            bigserial PRIMARY KEY,
  owner         text NOT NULL,                      -- 구성원 id 또는 'agent:<key>'
  day           date NOT NULL,
  note_md       text,                               -- 그날의 메모(막힌 것 · 논의할 것)
  written_at    timestamptz,                        -- 그날 계획을 처음 쓴 때
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scrum_entry_owner_day_uq UNIQUE (owner, day)
)`,
  `CREATE INDEX IF NOT EXISTS scrum_entry_day_idx ON scrum_entry (day)`,
  `CREATE TABLE IF NOT EXISTS scrum_line (
  id            bigserial PRIMARY KEY,
  entry_id      bigint NOT NULL REFERENCES scrum_entry(id) ON DELETE CASCADE,
  section       text NOT NULL DEFAULT 'plan' CHECK (section IN ('plan','extra')),   -- 그날 할 일 · 계획 밖에 한 일
  seq           int NOT NULL DEFAULT 0,
  body          text NOT NULL,
  depth         smallint NOT NULL DEFAULT 0 CHECK (depth IN (0, 1)),               -- 1 = 윗줄을 쪼갠 세부 항목
  done          boolean NOT NULL DEFAULT false,
  done_at       timestamptz,
  first_day     date,                               -- 넘겨 온 일이면 처음 계획한 날
  plan_item_id  bigint REFERENCES plan_item(id) ON DELETE SET NULL,   -- 어느 계획 항목의 일인가(없을 수 있다)
  created_at    timestamptz NOT NULL DEFAULT now()
)`,
  `CREATE INDEX IF NOT EXISTS scrum_line_entry_idx ON scrum_line (entry_id, section, seq)`,
  `CREATE INDEX IF NOT EXISTS scrum_line_item_idx ON scrum_line (plan_item_id) WHERE plan_item_id IS NOT NULL`,
  `-- 회고 — 주기 하나에 주체마다 Keep · Problem · Try. Try 의 done 은 «다음 주기에 지켰다»이고, 못 지킨 Try 는 다음 주기로 이어 적는다(carried_from_id).
CREATE TABLE IF NOT EXISTS retro_note (
  id            bigserial PRIMARY KEY,
  cycle_id      bigint NOT NULL REFERENCES plan_cycle(id) ON DELETE CASCADE,
  author        text NOT NULL,                      -- 구성원 id 또는 'agent:<key>'
  kind          text NOT NULL CHECK (kind IN ('keep','problem','try')),
  seq           int NOT NULL DEFAULT 0,
  body          text NOT NULL,
  depth         smallint NOT NULL DEFAULT 0 CHECK (depth IN (0, 1)),
  done          boolean NOT NULL DEFAULT false,
  done_at       timestamptz,
  carried_from_id bigint REFERENCES retro_note(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
)`,
  `CREATE INDEX IF NOT EXISTS retro_note_cycle_idx ON retro_note (cycle_id, author, kind, seq)`,
  `COMMENT ON TABLE plan_cycle IS '주기 — 스프린트 하나. 계획 회의가 열고 회고가 닫는다'`,
  `COMMENT ON TABLE plan_item IS '계획 항목 — 그 주기에 끝내기로 한 결과 한 줄. 목적에 이어지고 실행(프로젝트 · 태스크)이 붙는다'`,
  `COMMENT ON TABLE plan_item_project IS '계획 항목의 실행 — 프로젝트 · 태스크. 누가 어떤 길로 이었는지 남긴다'`,
  `COMMENT ON TABLE scrum_entry IS '스크럼 — 한 주체의 하루'`,
  `COMMENT ON TABLE scrum_line IS '스크럼 줄 — 그날 할 일 · 계획 밖에 한 일. 계획 항목을 가리킬 수 있다'`,
  `COMMENT ON TABLE retro_note IS '회고 — 주기마다 주체별 Keep · Problem · Try'`,
  `-- 옮겨 온 스크럼 · 회고(#5975 · plan_import) — 다른 곳(슬랙 스레드 · 시트)에 적던 것을 관리자가 그 주인의 것으로 옮겨 적었다.
--   imported_from: 어디서(원문 주소 · 출처 이름) · imported_by: 옮긴 사람. 둘 다 null = 주인이 이 앱에서 직접 적었다 — 옮겨 적기는 그것을 덮지 않는다.
ALTER TABLE scrum_entry ADD COLUMN IF NOT EXISTS imported_from text`,
  `ALTER TABLE scrum_entry ADD COLUMN IF NOT EXISTS imported_by text`,
  `ALTER TABLE retro_note ADD COLUMN IF NOT EXISTS imported_from text`,
  `ALTER TABLE retro_note ADD COLUMN IF NOT EXISTS imported_by text`,
  `-- 계획 항목의 «함께 하는 쪽»과 «복사해 온 항목» (#6081 · 2026-12-11 회고 · 계획 회의 «이거 한 명밖에 지정이 안 되나?» · «이전 계획 복사해 오면 편할 듯»)
--   co_owners: 맡은 쪽 말고 같이 하는 주체들(구성원 id 또는 'agent:<key>' 의 배열) — 둘이 같이 하는 검수 같은 일. 맡은 쪽(owner)은 그대로 하나다(끝냄을 적는 쪽).
--   copied_from_id: 앞 주기 계획을 복사해 와서 만든 항목이면 그 원래 항목 — 주기를 닫으며 못 끝낸 일을 넘길 때, 넘겨받을 주기에 이미 복사해 온 일은 또 넘기지 않는다.
ALTER TABLE plan_item ADD COLUMN IF NOT EXISTS co_owners jsonb NOT NULL DEFAULT '[]'::jsonb`,
  `ALTER TABLE plan_item ADD COLUMN IF NOT EXISTS copied_from_id bigint REFERENCES plan_item(id) ON DELETE SET NULL`,
];

/** 표 이름 — 시험과 칸 자료형 읽기가 쓴다. */
export const RECORD_TABLES: readonly string[] = [
  "agent",
  "change_request",
  "state_release",
  "goal_profile",
  "goal",
  "metric",
  "metric_def",
  "belief",
  "belief_candidate",
  "belief_version",
  "belief_evidence",
  "open_question",
  "goal_measure",
  "goal_link",
  "metric_link",
  "metric_point",
  "boundary",
  "decision_right",
  "decision",
  "decision_option",
  "decision_prediction",
  "decision_outcome",
  "decision_belief",
  "decision_ref",
  "decision_project",
  "principle",
  "principle_case",
  "review",
  "review_item",
  "assessment",
  "record_audience",
  "record_doc",
  "record_doc_line",
  "record_op",
  "agent_feedback",
  "plan_cycle",
  "plan_item",
  "plan_item_project",
  "scrum_entry",
  "scrum_line",
  "retro_note",
];

export async function initV6Record(pool: Pool): Promise<void> {
  for (const sql of RECORD_DDL) await pool.query(sql);
}
