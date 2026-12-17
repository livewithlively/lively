// v6 스키마 조각 — project core: 프로젝트/태스크 본체. project(위계 project▸task▸subtask) + 태스크 필드
//  보강(§5b)·status 정규화(§5c #177)·task_assignee(§5d)·external_outbox(§5e)·external_base(§5f 3-way 머지)·
//  fields/raw 무손실 백스톱(§5g #541).
// #1313 R19c: 구 단일 initV6Schema(v6/schema.ts, ~1,270줄)에서 **verbatim 이동**한 조각 — DDL·시드 SQL 무변경.
//  실행(await) 순서는 v6/schema.ts 오케스트레이터가 소유한다(분할 전 시퀀스 그대로 — SCHEMA_SQL_LOG
//  스냅샷 diff 0 이 계약, scripts/schema-init.itest.mjs 헤더 참조). 블록을 옮기려면 그 증명을 다시 떠라.
import type { Pool } from "pg";
import { ensureCheck, redefineCheck } from "../../org/schema/ddl-util.js";

export async function initV6ProjectCore(pool: Pool): Promise<void> {
  // ── 5) project — 1급 엔티티. 위계 project▸task▸subtask(parent_id self-FK). 구 org_project 확장. ──
  //  task = 구 W ku 대체(별도 엔티티 아님). external_* = ClickUp 미러 좌표(부분유니크 멱등 upsert).
  //  level↔parent 불변식(task.parent=project, subtask.parent=task)은 쓰기경로가 강제(CHECK 는 타행 참조 불가).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS project(
      id SERIAL PRIMARY KEY,
      level TEXT NOT NULL DEFAULT 'project',
      parent_id INT REFERENCES project(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      folder TEXT,
      created_by TEXT,
      external_system TEXT, external_instance TEXT, external_id TEXT, external_url TEXT,
      sort INT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      completed_at TIMESTAMPTZ);
    ${ensureCheck("project", {
      project_level_chk: "level IN ('project','task','subtask')",
      project_status_chk: "status IN ('active','done')",
    })}
    CREATE UNIQUE INDEX IF NOT EXISTS project_external_uidx ON project(external_system, external_instance, external_id) WHERE external_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS project_parent_idx ON project(parent_id);
    CREATE INDEX IF NOT EXISTS project_level_idx ON project(level);
  `);

  // ── 5b) 태스크 필드 보강(2026-06-24) — 프로젝트 탭의 클릭업형 리스트뷰: 우선순위·담당자·기간. ──
  //  가산(ADD COLUMN IF NOT EXISTS) — task/subtask 행만 의미(project 행은 NULL 유지). assignee=member_id(org_member).
  //  기간(start_date/due_date)은 DATE 아닌 **TEXT 'YYYY-MM-DD'** — node-pg 의 DATE→JS Date 파싱이 KST 에서 하루
  //   밀리는 footgun 회피. 사전식 정렬=시간순이라 정렬도 무손실. 형식 검증은 쓰기경로(projects-v6) 파서가 담당.
  //  status 다단계화: project=active|done 유지, task/subtask=todo|in_progress|done. **합집합 CHECK** 로 완화 —
  //   클릭업 커넥터 미러가 task 를 status='active' 로 적재(connector-mirror.ts:152, 정규화 후속)하므로 active 도 계속
  //   허용해 미러 적재가 깨지지 않게 한다. 기존 행은 전부 합집합 안 → 비파괴(이관 UPDATE 불필요). 제약 재정의는
  //   기존 idiom(knowledge_lifecycle, 위)처럼 DROP+ADD(멱등). 원 project_status_chk(active|done)는 이 블록이 대체.
  await pool.query(`
    ALTER TABLE project ADD COLUMN IF NOT EXISTS priority TEXT;
    ALTER TABLE project ADD COLUMN IF NOT EXISTS assignee TEXT;
    ALTER TABLE project ADD COLUMN IF NOT EXISTS start_date TEXT;
    ALTER TABLE project ADD COLUMN IF NOT EXISTS due_date TEXT;
    ${redefineCheck("project", "project_status_chk", "status IN ('active','done','todo','in_progress')")}
    ${redefineCheck("project", "project_priority_chk", "priority IS NULL OR priority IN ('urgent','high','normal','low')")}
    CREATE INDEX IF NOT EXISTS project_assignee_idx ON project(assignee) WHERE assignee IS NOT NULL;
    CREATE INDEX IF NOT EXISTS project_status_idx ON project(status);
  `);

  // ── 5c) status 정규화(2026-06-26, #177 다툴 일반화) — 폐쇄 enum 위에 두 축을 **가산**. 비파괴. ──
  //  외부 PM툴(ClickUp/Jira/Linear/Notion)은 per-workspace 커스텀 상태(개방 어휘)라, 기존 status enum
  //  (active/done/todo/in_progress)으로는 무손실 보존이 불가능하다. 두 컬럼을 더한다(기존 status·CHECK·UI 전부 불변):
  //   · status_raw      = 소스의 **원문 상태명**(개방 어휘, CHECK 없음). 네이티브 행은 NULL(=status 가 표시값).
  //   · status_category = **정규 카테고리**(크로스툴 공통분모): backlog|unstarted|started|done|canceled.
  //  status 는 당분간 'CHECK 유효 네이티브 투영'으로 유지(UI 호환) — 커넥터는 카테고리→네이티브로 투영해 status 를 채우고,
  //  원문은 status_raw, 정규값은 status_category 에 둔다. 소비자(UI·done 집계) 이행은 후속 인크리먼트.
  //  백필은 멱등(WHERE status_category IS NULL) — 매 부팅, 신규 NULL 행(아직 미설정 쓰기경로)도 함께 수렴한다.
  await pool.query(`
    ALTER TABLE project ADD COLUMN IF NOT EXISTS status_raw TEXT;
    ALTER TABLE project ADD COLUMN IF NOT EXISTS status_category TEXT;
    ${redefineCheck("project", "project_status_category_chk", "status_category IS NULL OR status_category IN ('backlog','unstarted','started','done','canceled')")}
    UPDATE project SET status_category = CASE
        WHEN status='done' THEN 'done'
        WHEN status='in_progress' THEN 'started'
        WHEN status='active' THEN 'started'
        WHEN status='todo' THEN 'unstarted'
        ELSE 'unstarted' END
      WHERE status_category IS NULL;
    CREATE INDEX IF NOT EXISTS project_status_category_idx ON project(status_category);
  `);

  // ── 5e) 아카이브(#1851, 2026-08-23) — 프로젝트를 **통째로 보관**하는 표식. 삭제가 아니라 '평소 화면에서 뺀다'. ──
  //  archived_at 이 있으면 목록(project_list_v6)은 기본으로 그 행을 빼고(archived=include|only 로 본다), 새 셸은
  //  사이드바에서 감추고 「아카이브」 화면에서 그 프로젝트와 그 아래 세션을 보여 준다. 되돌리면(NULL) 그대로 복귀.
  //  클래식 프로젝트 탭의 '아카이브 폴더'(#1067, project_folder.settings.kind='archive')와는 별개 표식 — 그쪽은 이동(리스트
  //  소속 변경)이고, 이쪽은 프로젝트 자신의 상태라 원래 리스트를 잃지 않는다.
  await pool.query(`
    ALTER TABLE project ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
    CREATE INDEX IF NOT EXISTS project_archived_idx ON project(archived_at) WHERE archived_at IS NOT NULL;
  `);
  // ── 5f) 휴지통(#1851, 원준 2026-08-24) — 프로젝트를 **폴더처럼 통째로** 버린 표식. 행은 남는다(복원 가능) — 하드 삭제(project_delete_v6,
  //  감사 스냅샷)와 다르다. 버릴 때 그 아래 세션도 같은 묶음(org_session_trash.project_id)으로 휴지통에 들어가고, 복원하면 함께 돌아온다.
  //  완전 삭제(project_purge_v6)가 그 뒤의 하드 삭제다. 목록은 기본으로 이 행을 뺀다(trashed=include|only).
  await pool.query(`
    ALTER TABLE project ADD COLUMN IF NOT EXISTS trashed_at TIMESTAMPTZ;
    CREATE INDEX IF NOT EXISTS project_trashed_idx ON project(trashed_at) WHERE trashed_at IS NOT NULL;
  `);

  // ── 5h) 이름 걸쇠(#2031, 원준 2026-08-26) — 프로젝트 이름을 **누가 지었나**(rule|agent|human). ──
  //  자동 생성 껍데기의 이름은 지시문 첫 줄을 자른 기계값이라 보드에 문장 토막이 걸린다. 그걸 세션이 첫 턴에
  //  스스로 다듬게 하되(project_rename_v6), **한 번만** 다듬어지고 사람이 지은 이름은 절대 안 덮이도록
  //  순위표를 컬럼으로 고정한다. 판정표는 v6/project-name.ts(RANK)와 **같은 값**이어야 한다.
  //  기본값은 NULL 이고 코드가 NULL 을 `human` 으로 읽는다 — 사람이 만든 것·커넥터 미러가 이 컬럼 이전부터
  //  쌓여 있어서, 낮은 쪽으로 가정하면 남이 지은 이름을 에이전트가 갈아치운다(세션 쪽 기본값과 반대인 이유).
  //  백필은 **자동 생성 표식이 본문에 있는 행만** rule 로 — 그 이름들만 '아직 기계값'이라는 근거가 있다.
  //  멱등(WHERE name_source IS NULL): 이미 지어진 이름은 다시 손대지 않는다.
  await pool.query(`
    ALTER TABLE project ADD COLUMN IF NOT EXISTS name_source TEXT;
    ${redefineCheck("project", "project_name_source_chk", "name_source IS NULL OR name_source IN ('rule','session','agent','human')")}
    UPDATE project SET name_source='rule'
      WHERE name_source IS NULL AND level='project'
        AND description LIKE '%lively:auto-created-from-first-prompt%';
  `);

  // ── 5i) 초안(#4170, 상민·원준 2026-09-21 회의) — 세션 첫 지시로 **기계가 막 만든** 프로젝트인가. ──
  //  GitHub 의 Draft PR 처럼, 첫 지시로 생긴 껍데기는 목록 기본 뷰에서 따로 뺀다(실측 2026-09-30: 자동 생성 403건 중
  //  217건이 이름은 기계값·본문은 첫 지시뿐인 채로 '진행 중'에 쌓여 있었다). 제목이나 본문을 **직접 고치면**(사람이든
  //  AI 든 project_update_v6) 초안에서 나온다 — 판정·해제는 v6/project-store.ts(createProject·updateProject·완료).
  //  세션 이름이 자동으로 옮겨 붙는 것(claimProjectName)만으로는 안 나온다: 그건 첫 턴에 거의 늘 일어난다.
  //  ⚠ NULL = **아직 안 따져 본 행**(이 컬럼 이전 행·INSERT 를 직접 하는 커넥터 미러)이다. 코드는 NULL 을 false 로 읽고,
  //   백필은 NULL 인 행만 한 번 따진다 — 한 번 올린(false) 프로젝트를 다음 부팅이 다시 초안으로 되돌리지 않는다.
  //   '컬럼이 방금 생겼을 때만' 으로 한 번을 거는 대신 행마다 거는 이유: 공용 DB 에선 이 init 이 테넌트마다 돈다.
  //  초안의 조건 = 표식이 있고 · 표식 뒤에 보탠 글이 없고 · 완료가 아니고 · 사람이 이름을 고치지 않았다(human).
  await pool.query(`
    ALTER TABLE project ADD COLUMN IF NOT EXISTS draft BOOLEAN;
    UPDATE project SET draft = (
        description LIKE '%<!-- lively:auto-created-from-first-prompt -->%'
        AND btrim(split_part(description, '<!-- lively:auto-created-from-first-prompt -->', 2), E' \\t\\r\\n') = ''
        AND status <> 'done'
        AND COALESCE(name_source, 'human') <> 'human')
      WHERE draft IS NULL AND level='project';
  `);

  // ── 5j) 초대제(#5598, 상민 2026-11-18) — 이 프로젝트는 **만든 사람과 팀원만** 보는가. ──
  //  세션이 초대제(#1876)인데 프로젝트는 전원 공개가 기본이라, 프로젝트에 적은 것이 «부지불식간에 공유된다» 는 불안이 있었다.
  //  워크스페이스의 «새 프로젝트 공개 방식»(org_runtime_config.project_access · v6/project-access.ts)이 초대제(기본값)면
  //  사람이 만드는 프로젝트가 이 표시를 달고 태어난다(createProject). 판정은 v6/visibility.ts privateProjectSql — 초안과 한 술어다.
  //  ⚠ 백필하지 않는다. 기본값 false = «종전대로 리스트 공개범위만 탄다» 라, 이 컬럼이 생겨도 이미 있는 프로젝트는 누구에게서도
  //   사라지지 않는다. 표시는 생성 때와 만든 사람의 «공개 범위 바꾸기»(setProjectAccess) 두 자리에서만 바뀐다.
  //  커넥터 미러(INSERT 를 직접 하는 길)는 이 컬럼을 안 채워 false 로 태어난다 — 만든 사람이 없는 행을 닫으면 아무도 못 본다.
  await pool.query(`
    ALTER TABLE project ADD COLUMN IF NOT EXISTS invite_only BOOLEAN NOT NULL DEFAULT false;
  `);

  // ── 5d) task_assignee(2026-06-26, #177) — 단일 assignee 컬럼 → n:n **가산**. 멀티담당자(ClickUp/Notion people) 무손실용. ──
  //  전환기: 기존 `assignee` 컬럼이 primary(UI·리스트뷰 호환), task_assignee 는 가산 섀도(쓰기경로가 동기, 백필로 시드).
  //  member_id = org_member.id 또는 외부 신원(FK 없음 — 미러/외부 담당자 허용, project_member·assignee 관례와 동일).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS task_assignee(
      task_id INT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
      member_id TEXT NOT NULL,
      sort INT NOT NULL DEFAULT 0,
      added_at TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY(task_id, member_id));
    CREATE INDEX IF NOT EXISTS task_assignee_member_idx ON task_assignee(member_id);
    -- 백필: 기존 단일 assignee 컬럼 → n:n(멱등, ON CONFLICT skip). 매 부팅 안전(이미 시드면 no-op).
    --  ⚠ JSON 배열 문자열('["a","b"]' — UI 다중담당 규약)은 제외(#541) — 통째 복사 시 member_id 오염.
    --   배열 값의 섀도 동기는 쓰기경로(syncTaskAssignees·connector-mirror)가 담당.
    INSERT INTO task_assignee(task_id, member_id, sort)
      SELECT id, assignee, 0 FROM project
      WHERE assignee IS NOT NULL AND assignee <> '' AND assignee NOT LIKE '[%'
      ON CONFLICT (task_id, member_id) DO NOTHING;
    -- 과거 부팅이 복사해 둔 JSON 배열 오염 행 정리(멱등 — 정상 member_id 는 '[' 로 시작하지 않음).
    DELETE FROM task_assignee WHERE member_id LIKE '[%';
  `);

  // ── 5e) external_outbox(2026-06-26, #177 아웃바운드 write-through) — 로컬 편집(web/MCP)→외부 PM(ClickUp) 푸시 큐. ──
  //  우리 DB=master 라 로컬 변경을 외부로 흘린다. 커넥터(인바운드)는 project-store 를 우회(connector-mirror 직접 INSERT)하므로
  //  여기 적재되지 않는다 → 인바운드→아웃바운드 루프 원천 차단(이중 방어로 enqueue 가 source='connector' skip).
  //  pending(done_at IS NULL)은 (system, entity_id)당 1행 coalesce — 여러 편집이 한 번의 푸시로 수렴(드레인이 현재 project 행 재읽기, 멱등).
  //  op='delete' 는 ext_id_snapshot(삭제 전 external_id)을 실어 행 CASCADE 삭제 후에도 외부 삭제 가능.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS external_outbox(
      id BIGSERIAL PRIMARY KEY,
      entity_id INT NOT NULL,                 -- project.id(project/task/subtask 행). FK 미설정(delete 후에도 행 남아야 외부 삭제 가능).
      system TEXT NOT NULL DEFAULT 'clickup',
      op TEXT NOT NULL CHECK (op IN ('upsert','delete')),
      ext_id_snapshot TEXT,                   -- delete 용: enqueue 시점 external_id.
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      done_at TIMESTAMPTZ,                     -- 푸시 성공 시각(NULL=pending).
      attempts INT NOT NULL DEFAULT 0,
      last_error TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS external_outbox_pending_uidx ON external_outbox(system, entity_id) WHERE done_at IS NULL;
    CREATE INDEX IF NOT EXISTS external_outbox_pending_idx ON external_outbox(system, created_at) WHERE done_at IS NULL;
  `);

  // 닫힘 근거(close_note) — 열림→닫힘 전이 시 쓰는 쪽이 싣는 {category, reason, actor, source, at}. 드레인이 ClickUp 코멘트로 보낸다.
  await pool.query(`ALTER TABLE external_outbox ADD COLUMN IF NOT EXISTS close_note JSONB;`);

  // ── 5f) external_base(2026-06-26, #177 #6d 3-way 머지) — 마지막 양측 합의값(공통조상) JSONB. ──
  //  {name, description, status_category}. 인바운드 머지의 base: INSERT=theirs, 아웃바운드 푸시 후=ours, 인바운드 머지 후=merged.
  //  merge3(base, ours, theirs): theirs==base→ours유지(외부불변), ours==base→theirs채택(우리불변), 양쪽변경→ours(우리 DB master 타이브레이크).
  await pool.query(`ALTER TABLE project ADD COLUMN IF NOT EXISTS external_base JSONB;`);

  // ── 5g) 무손실 백스톱(#541) — 커넥터가 typed 컬럼으로 못 옮기는 소스 고유 데이터 전체 보존. ──
  //  knowledge(schema.ts §14 fields+raw)·source(§14-c raw) 미러처럼 project 도 fields(구조화 소스필드)+raw(원본 전체 JSON)
  //  백스톱을 갖는다 — 이게 없어서 ClickUp attachment/custom_field/watchers/points/orderindex/time 등 미모델 데이터가
  //  쓰기 시점에 영구 소실됐다(#541 무손실 이관 감사). 커넥터 미러가 typed 컬럼 + 이 백스톱을 함께 채운다(무손실 fallback).
  await pool.query(`
    ALTER TABLE project ADD COLUMN IF NOT EXISTS fields JSONB;
    ALTER TABLE project ADD COLUMN IF NOT EXISTS raw JSONB;
  `);

  // ── 5k) 옛 상태 값 active 이주(#6549, 원준 2026-12-18) — 저장 값을 todo|in_progress|done 셋으로 맞춘다. ──
  //  active 는 «진행 중» 의 옛 이름이다(categoryOf 도 started). 새로 쓰는 길은 없다 — project-store 가 normalizeStatus 로 바꿔 쓴다.
  //  · 라이블리 행(external_id 없음): active → in_progress. status_category(started)는 그대로다.
  //  · 외부 미러 행(external_id 있음): status 는 투영일 뿐이고 정본은 status_raw · status_category 다(커넥터가 소스 상태에서 정한다).
  //    옛 미러는 태스크를 카테고리와 상관없이 active 로 적재했다(위 5b 주석) — in_progress 로 일괄 바꾸면 저쪽이 «to do» 인 행이
  //    진행 중이 된다. 그래서 커넥터와 같은 투영(mirror/clickup-fields.ts nativeStatusOf)으로 옮긴다. status_raw · status_category 는 그대로.
  //  ⚠ 바깥으로 밀지 않는다: SQL 로 직접 바꾸므로 external_outbox 에 안 들어가고(ClickUp 푸시 없음) 감사 행도 남지 않는다
  //   (완전 삭제가 감사 행으로 «세션이 끝난 뒤 고쳐짐» 을 가린다 — session-footprint-store). updated_at 도 그대로 둔다(최근 수정 순서).
  //   미러 머지(mirror/mirror-project.ts)는 status 가 아니라 status_category 를 비교하고, 같으면 지금 status 를 그대로 두므로
  //   다음 싱크가 active 를 되살리지 않는다.
  //  멱등(WHERE status='active') — 다 옮긴 뒤의 부팅은 project_status_idx 로 0행을 보고 끝난다. 롤링 배포 중 옛 판이 쓴 active 는
  //   다음 부팅이 옮기고, 그 사이에는 읽는 쪽이 active 를 in_progress 로 읽는다(v6/project-status.ts).
  //  열 기본값도 in_progress 로 바꾼다(status 를 빼고 INSERT 하는 길이 생겨도 active 가 다시 생기지 않게). CHECK 는 active 를 계속
  //   허용한다 — 배포가 도는 동안 옛 판이 active 를 써도 깨지지 않게.
  await pool.query(`
    ALTER TABLE project ALTER COLUMN status SET DEFAULT 'in_progress';
    UPDATE project SET status = 'in_progress'
      WHERE status = 'active' AND external_id IS NULL;
    UPDATE project SET status = CASE
        WHEN status_category IN ('done','canceled') THEN 'done'
        WHEN status_category IN ('unstarted','backlog') THEN 'todo'
        ELSE 'in_progress' END
      WHERE status = 'active' AND external_id IS NOT NULL;
  `);
}
