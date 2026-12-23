// 애자일의 표 여섯 — 계획(주기 · 항목 · 항목의 실행) · 스크럼(하루 · 줄) · 회고.
//  부팅 때 에이전트 기록의 표(src/v6/schema/record.ts)가 선 다음 돈다 — 목적(goal) · 지표(goal_measure) · 프로젝트(project)를 가리킨다.
//  문장은 차례대로 돌고 여러 번 돌아도 같다. 칸을 더할 때는 CREATE TABLE 을 고치지 말고 맨 끝에 ADD COLUMN IF NOT EXISTS 를 더한다.
import type { Pool } from "pg";

export const AGILE_TABLES: readonly string[] = ["plan_cycle", "plan_item", "plan_item_project", "scrum_entry", "scrum_line", "retro_note"];

const AGILE_DDL: readonly string[] = [
  `-- =====================================================================
-- 계획 · 실행 연결 (#5975 · 대표 결정 2026-12-07 «목표와 계획은 코어에, 실행은 프로젝트 · 태스크에, 둘은 매핑으로»)
--   세 층이다 — 목표(goal — 에이전트 기록) → 계획(여기) → 실행(project · task — 세션이 저절로 만든다).
--   프로젝트 · 태스크는 «실행 기록»이다: 세션 하나가 태스크 하나이고(#4084), 소속 없는 세션은 프로젝트를 새로 만든다.
--     그래서 사람이 «이번 주에 무엇을 끝내기로 했나»를 인지하는 단위가 아니다(2026-12-07 실측 — 최근 28일 새 프로젝트 144개 중 사람이 이름 지은 것 20개).
--   계획은 사람과 에이전트가 직접 적는다 — 주기(plan_cycle) 안의 계획 항목(plan_item) · 날마다의 스크럼(scrum_entry · scrum_line) · 주기 끝의 회고(retro_note).
--   계획과 실행은 매핑(plan_item_project)으로만 잇는다 — 결정의 실행(decision_project)과 같은 꼴이다. 세션 없이 하는 일(미팅 · 서류)은 매핑이 0개다.
--   주인(owner) · 쓴 쪽(created_by · linked_by)은 이 기록의 주체 표기다 — 구성원 id 또는 'agent:<key>'(change_request.proposed_by · review.participants 와 같다).
--   공개범위를 따로 두지 않는다(열린 기록) — 이어진 목적이 잠겨 있으면 읽는 쪽이 그 목적의 글만 가린다.
--   유일 제약은 자연키라 부팅 끝에 (tenant_id, …) 로 다시 만들어진다 — ON CONFLICT (자연키) 를 쓰지 않는다(src/v6/schema/record.ts 머리말).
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

export async function initAgile(db: Pick<Pool, "query">): Promise<void> {
  for (const sql of AGILE_DDL) await db.query(sql);
}
