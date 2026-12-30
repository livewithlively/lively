// org 스키마 조각 — sessions-infra: 게이트웨이 실행 인프라. org_cron(스케줄 잡+시드)·org_managed_session
//  (상시 세션)·org_session_state(세션 desired-state 미러)·org_preview_env/org_stack_profile(프리뷰)·
//  org_node(분산 노드)·org_task(위탁 태스크).
// #1313 R19b: 구 단일 initOrgSchema(org/schema.ts, ~1,500줄)에서 **verbatim 이동**한 조각 — DDL·시드 SQL 무변경.
//  실행(await) 순서는 org/schema.ts 오케스트레이터가 소유한다(분할 전 시퀀스 그대로 — SCHEMA_SQL_LOG
//  스냅샷 diff 0 이 계약, scripts/schema-init.itest.mjs 헤더 참조). 블록을 옮기려면 그 증명을 다시 떠라.
import type { Pool } from "pg";
import { OLD_LIV_LABELS } from "../liv/labels.js";

/**
 * org_cron.action 허용목록 — **이 배열이 유일한 출처**다. 아래 CHECK 제약을 여기서 조립한다.
 *
 * ⚠ 왜 상수로 뺐나(#1419): 같은 목록이 여기(DB 제약)와 scheduler/registry.ts(CRON_ACTIONS — 화면
 *  드롭다운의 출처)에 **손으로 두 번** 적혀 있었다. 그래서 T5 가 registry 에 'run_managers' 를
 *  추가하고 이쪽을 안 고쳤고, 결과는 **화면이 제공하는 액션을 저장하면 제약 위반으로 실패**였다 —
 *  관리기 4종에 자동 실행 경로가 아예 없었는데, 실패가 크론 저장 시점에만 나므로 아무도 몰랐다.
 *  이제 scheduler/cron-action-allowlist.test.ts 가 두 목록의 일치를 잠근다(한쪽만 늘리면 red).
 *
 * 확장 절차: 이 배열에 키를 넣는다. 아래가 DROP+ADD 라 기존 박스도 다음 부팅에 제약이 갱신된다
 *  (ADD CONSTRAINT IF NOT EXISTS 만으론 라이브 제약이 안 바뀐다).
 */
export const CRON_ACTION_ALLOWLIST = [
  "refresh_all", "refresh_repo", "refresh_bases",
  "connector_sync", "connector_push", "wiki_push",
  "eval_domain_debt",
  "map_unmapped", "map_unmapped_headless",
  "classify_knowledge", "classify_knowledge_headless",
  "bootstrap_is",
  "distill_sources", "distill_sources_headless",
  "run_managers",          // #1419 T5 — 관리기 실행(어긋남·아웃데이티드·모순·코드괴리)
  "agent_inject", "agent_headless",
  "ensure_managed_sessions", "wikilink_sweep", "preview_reconcile",
  "run_canary",            // #1657 — 상류 회귀 자동탐지(카나리)
  "project_gc",            // 자동 생성 프로젝트 정리(방치·장기 미활동)
  "app_server_job",        // 앱 v2 #121 — 앱 매니페스트 정기 작업의 server 갈래(행은 앱 설치만 만든다 — 부팅이 시드하지 않는다: 아래 #1289 롤백 메모)
  "agent_routine",         // #5827 — 에이전트의 리듬(에이전트 기록 agent.routines). 행은 에이전트 변경안의 반영만 만든다(v6/record/agent-run.syncRoutineCrons — id agent:<key>:<리듬>).
  "metric_measure",        // #5827 3단계 — 시스템이 재는 지표의 계산법 실행기. 행은 지표 계산법이 연다(v6/record/measure.ensureMeasureCron — id record:metric_measure).
  "derive_activity_touches", // 커밋 작업 기록 → activity_touch 유도(ontology_loops.l3_derive)
  "node_action",           // #6097 — 노드 작업(노드에서 도는 등록 작업 · 첫 작업 저장소 정리). 행은 노드 화면만 만든다(cron_set 은 거절).
                           //  ⚠ 값 추가(이 줄)와 행을 만드는 화면은 **다른 릴리스**다 — 이 줄이 먼저 나가야 그 뒤 롤백이 구버전 부팅을 깨지 않는다(아래 #1289 메모).
] as const;

/**
 * 정적(shared-proxy) 프리뷰가 화면을 갖추기 위해 돌려야 하는 빌드 — **두 단계 다**여야 한다.
 *
 * `build:web` 은 SPA(`public/app/**`)만 만들고, `build-standalone.mjs` 가 `public/page-scrollbar.js`
 *  등 단독 페이지 번들을 만든다. index.html 은 그 둘을 모두 로드하는데, #2054 로 **양쪽 다 git 밖**이
 *  됐다. 그래서 `build:web` 하나만 돌리면 진입 모듈 하나가 빈 채로 서빙된다(#2143 실측).
 */
const WEB_BUILD_CMD = "npm run build:web && node scripts/build-standalone.mjs";

export async function initSessionsInfra(pool: Pool): Promise<void> {
  // ── org_cron — 서버사이드 스케줄 잡(웹 관리). is 신선화·커넥터 sync 등을 게이트웨이 프로세스가 주기 실행. ──
  //  트리거 표준화: git push 웹훅(도달성+repo당 등록 필요)을 대체 — 게이트웨이가 바깥으로 fetch 하므로 직원 0·repo셋업 0.
  //  보안: action 은 allowlist enum(임의 셸 금지 — org_hook 은 멤버 머신, 이건 게이트웨이 권한이라 블래스트 반경↑).
  //  params = 액션 인자(예: {repo} / {system}). interval_sec = 폴 주기(최소 60 앱 강제). 단일 프로세스 전제(리더선출 불요).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_cron(
      id TEXT PRIMARY KEY,
      label TEXT,
      action TEXT NOT NULL,
      params JSONB NOT NULL DEFAULT '{}'::jsonb,
      interval_sec INT NOT NULL DEFAULT 600,
      cron_expr TEXT,
      enabled BOOLEAN NOT NULL DEFAULT true,
      last_run_at TIMESTAMPTZ,
      last_status TEXT,
      last_summary JSONB,
      next_run_at TIMESTAMPTZ,
      note TEXT,
      sort INT NOT NULL DEFAULT 0,
      version INT NOT NULL DEFAULT 1,
      created_by TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_by TEXT);
    DO $$ BEGIN
      -- action allowlist — 확장 시 DROP+ADD(IF NOT EXISTS 만으론 라이브 제약이 안 바뀜).
      --  목록은 CRON_ACTION_ALLOWLIST 에서 조립한다(이 파일 상단 — 손으로 두 번 적지 않는다).
      ALTER TABLE org_cron DROP CONSTRAINT IF EXISTS org_cron_action_chk;
      ALTER TABLE org_cron ADD CONSTRAINT org_cron_action_chk
        CHECK (action IN (${CRON_ACTION_ALLOWLIST.map((a) => `'${a}'`).join(",")}));
    END $$;
    -- cron_expr(절대 벽시계 스케줄, 5필드). NULL=interval_sec 상대 모드. 기존 테이블 비파괴 추가.
    ALTER TABLE org_cron ADD COLUMN IF NOT EXISTS cron_expr TEXT;
    -- run_once = 1회 실행 후 자동 비활성(반복 안 함). 부트스트랩 등 일회성 잡용. 비파괴 추가.
    ALTER TABLE org_cron ADD COLUMN IF NOT EXISTS run_once BOOLEAN NOT NULL DEFAULT false;
    -- 여러 시계가 같은 실행을 시작하지 않게 한다. 실행 결과와 별도로 점유하므로 중단 후 재시도할 수 있다.
    ALTER TABLE org_cron ADD COLUMN IF NOT EXISTS claim_id UUID;
    ALTER TABLE org_cron ADD COLUMN IF NOT EXISTS claim_until TIMESTAMPTZ;
    -- ── 연속 실패 서킷 브레이커(#1675 ④) ──
    --  어니스트 2026-08-12: 증류 크론이 **200건 넘게 연속 실패**하는 동안 아무 제동이 없었다. 잡 하나가
    --  10분마다 계속 실패하는 상태는 그 자체로 고장이지, 다음 주기에 나아질 일이 아니다.
    --  fail_streak = 연속 실패 횟수(성공 1회로 0 리셋) · max_fail_streak = 이 값에 닿으면 자동 정지(0=끔).
    --  잡별 컬럼인 이유: 적정 임계가 잡마다 다르다(증류는 짧게, 외부 API 커넥터는 일시 장애를 견디게 길게).
    ALTER TABLE org_cron ADD COLUMN IF NOT EXISTS fail_streak INT NOT NULL DEFAULT 0;
    ALTER TABLE org_cron ADD COLUMN IF NOT EXISTS max_fail_streak INT NOT NULL DEFAULT 5;
    -- 자동 정지 흔적 — 관리탭이 "누가 껐나"를 사람 손과 구분해 보여줘야 재개 버튼을 낼 수 있다.
    ALTER TABLE org_cron ADD COLUMN IF NOT EXISTS auto_disabled_at TIMESTAMPTZ;
    ALTER TABLE org_cron ADD COLUMN IF NOT EXISTS auto_disabled_reason TEXT;
  `);
  // 기본 잡 시드(최초 1회만 — 운영자 변경 보존).
  //  refresh_all: 커밋→is 자동 반영(결정적, LLM 없음). map_unmapped: 미매핑→도메인 LLM 분류(라이블리 시드 에이전트) — 토큰 설정 전이라 기본 OFF.
  await pool.query(`
    INSERT INTO org_cron(id, label, action, interval_sec, enabled, note) VALUES
      ('refresh-all-domainmap','도메인맵 is 신선화 (전 repo)','refresh_all',600,true,
       'last_refreshed_sha→origin/HEAD 증분 diff 를 결정적 refresh 엔진에 먹인다(LLM 없음). 멱등.'),
      ('refresh-provision-bases','작업 base 레포 확보·최신화 (워크트리 원본)','refresh_bases',1800,true,
       '관리탭 등록 레포를 이 호스트 workspace/repos 에 없으면 clone·있으면 FF — 워크트리 셀프서비스(lively_local_repo_worktree)의 최신 원본을 무인 보장. 도메인맵 스캐너 클론(refresh_all, stateDir/repos)과 대상이 다르다.'),
      ('map-unmapped-domains','미매핑 코드유닛 LLM 분류 (상시 세션 주입)','map_unmapped',1800,false,
       '상시 LLM 세션(라이블리 시드, 팀플랜 과금)에 분류 태스크를 tmux send-keys 로 주입 → 세션이 도메인 should+DDD 로 분류(propose+근거→audit). 활성화 전 params.session 에 타깃 세션 id 설정 필요 → 기본 enabled=false.'),
      ('classify-unmapped-knowledge','카테고리 붙이기 (상시 세션 주입, #982)','classify_knowledge',3600,false,
       '카테고리 붙이기(옛 분류) — 카테고리 0건 지식(노션 미러 등 인입분)을 상시 세션에 주입해 카테고리 전체에서 골라 붙인다(propose+근거→proposed). 미분류=recall INNER JOIN 에서 소환 불가라 편입의 핵심. 활성화 전 params.session 설정 필요 → 기본 enabled=false.'),
      ('keepalive-managed-sessions','상시 세션 keep-alive','ensure_managed_sessions',120,true,
       'enabled 상시 세션(org_managed_session)의 tmux 세션을 보장 — 죽었으면 격리 워크스페이스에 재생성. 등록된 상시 세션 없으면 no-op.')
    ON CONFLICT DO NOTHING;
  `);
  // #4194 — 옛 «분류» 기본 이름을 새 말(증류기의 카테고리 붙이기)로. **옛 기본값 그대로일 때만** 바꾼다 — 사람이 고친
  //  이름·설명은 안 건드린다. 잡 id·action 은 그대로다(컨트롤플레인이 이 id 로 심고, 옛 이미지로 롤백해도 행이 유효해야 한다).
  //  이름만 바꾸는 것이라 롤백해도 해가 없다(옛 화면이 새 이름을 보일 뿐).
  await pool.query(`
    UPDATE org_cron SET label='카테고리 붙이기 (미분류 지식→카테고리, 헤드리스)'
     WHERE id='classify-knowledge-headless' AND label='미분류 지식 분류 (헤드리스)';
    UPDATE org_cron SET note='켜진 카테고리 붙이기 증류기별로 미분류 지식 배치를 헤드리스 AI 세션에 접수. 켜진 것이 없으면 전 지식 공통 기본 기준.'
     WHERE id='classify-knowledge-headless' AND note IN (
       '켜진 분류기별로 미분류 지식 배치를 헤드리스 AI 세션에 접수. 분류기가 없으면 전역 기본 분류.',
       '켜진 분류기별로 미분류 지식 배치를 헤드리스 AI 세션에 접수. 분류기가 없으면 전역 기본 분류. 새 워크스페이스는 켠 채로 시작(#4052).');
    UPDATE org_cron SET label='카테고리 붙이기 (상시 세션 주입, #982)'
     WHERE id='classify-unmapped-knowledge' AND label='미분류 지식 LLM 분류 (상시 세션 주입, #982)';
  `);
  // #177 아웃바운드 푸시 잡 — external_outbox(우리 편집)→ClickUp. 우리 DB=master 반영. params.system='clickup'(run-push 는 clickup 전용).
  //  검증 전이라 기본 enabled=false — 수동 run-push 1회 확인 후 관리탭/DB 로 활성화. 별도 INSERT(params 컬럼 포함).
  await pool.query(`
    INSERT INTO org_cron(id, label, action, params, interval_sec, enabled, note) VALUES
      ('push-clickup','ClickUp 아웃바운드 푸시 (우리 편집→ClickUp)','connector_push','{"system":"clickup"}'::jsonb,120,false,
       'external_outbox(pending) 드레인 → ClickUp create/update/delete. 로컬 편집을 미러에 반영(멱등, 부모 미푸시면 다음 틱 수렴). 검증 후 enabled=true.'),
      ('push-wiki-notion','위키 아웃바운드 푸시 (산출 지식→노션 피드, #976)','wiki_push','{}'::jsonb,600,false,
       '등록 노션 feed_target(category_feed N:M 매핑)으로 정본·authored 지식을 피드 카드로 투영. 옵트인: 매핑 없으면 무동작. 멱등(content_hash skip). 피드 DB 부트스트랩+exclude_pages 등록·라이브 E2E 검증 후 enabled=true.')
    ON CONFLICT DO NOTHING;
  `);
  // #177 #6d 인바운드 싱크 잡 — ClickUp→우리, external_base 3-way 머지(name/desc/status_category). 충돌=우리 DB master.
  //  검증 전 기본 enabled=false. 아웃바운드(push-clickup)와 함께 가동하면 <5분 양방향 항상 싱크.
  await pool.query(`
    INSERT INTO org_cron(id, label, action, params, interval_sec, enabled, note) VALUES
      ('sync-clickup','ClickUp 인바운드 싱크 (ClickUp→우리, 3-way 머지)','connector_sync','{"system":"clickup"}'::jsonb,240,false,
       'run-sync clickup — 컨테이너 Task 당겨 external_base 3-way 머지(theirs==base→ours, ours==base→theirs, 충돌→ours). 검증 후 enabled=true.')
    ON CONFLICT DO NOTHING;
  `);
  // #1289 자료 증류 잡 — ⚠ **여기서 시드하지 않는다.** 이 잡이 어느 박스에도 없어서 증류가 0이었으니(고객사 A 실측:
  //  10,900건 중 13건) 시드가 자연스러워 보이지만, 그러면 이 릴리스가 **롤백 불가**가 된다:
  //  시드 행의 action('distill_sources_headless')은 구버전 코드의 org_cron_action_chk 허용목록에 없다 →
  //  구버전으로 되돌려 기동하면 위 DROP+ADD CONSTRAINT 가 그 행을 검증하다 실패해 **게이트웨이가 아예 안 뜬다**.
  //  (신규 enum 값을 참조하는 행을 마이그레이션이 만들면 항상 이 성질이 생긴다 — 값 추가와 행 생성을 같은 배포에 묶지 마라.)
  //  대신 발견성은 UI 가 맡는다: 관리탭 [AI 맥락 ▸ 자료 증류기]에 '증류 잡 만들기' 버튼이 있어 증류기를 설정한
  //  그 자리에서 한 번에 만든다 — 숨어 있는 비활성 시드보다 오히려 눈에 띄고, 사람이 만든 행이라 롤백도 사람 몫이 된다.

  // ── org_managed_session — 상시 에이전트 세션의 desired state(관리탭 CRUD). keep-alive(ensure_managed_sessions 크론)가 ──
  //  실제 tmux box-* 세션을 보장(없으면 재생성). account = 어떤 라이블리 계정/프로필(=클로드 로그인)으로 띄울지 —
  //  지금 맥미니 단일 프로필, 멀티프로필 대비 필드. session_id = 현재 살아있는 tmux 세션(provision 시 기록).
  //  격리 워크스페이스(공유폴더 managed/<id>)·하네스·플래그·자동승인은 프로젝트 터미널 생성(createSession) 그대로 재사용.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_managed_session(
      id TEXT PRIMARY KEY,
      label TEXT,
      account TEXT,
      workspace_subpath TEXT,
      harness TEXT NOT NULL DEFAULT 'claude',
      flags JSONB NOT NULL DEFAULT '{}'::jsonb,
      auto_approve BOOLEAN NOT NULL DEFAULT true,
      enabled BOOLEAN NOT NULL DEFAULT true,
      session_id TEXT,
      note TEXT,
      sort INT NOT NULL DEFAULT 0,
      version INT NOT NULL DEFAULT 1,
      created_by TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_by TEXT);
  `);

  // ── org_session_state — 웹터미널 세션의 desired-state DB 미러(#1059 E). ──
  //  왜(#1059): 세션 메타(owner·label·harness·dir·flags·invites·project·mode)의 SoT 는 tmux @box_* user-option 인데
  //   **재부팅 = tmux 서버 사망 = 그 메타 전부 증발** → 어떤 세션이 있었는지조차 알 수 없어 복원 진입점이 사라진다.
  //   이 테이블이 그 desired-state 를 DB 에 미러해, 재부팅 후에도 세션이 '복원 가능(restorable)' 목록으로 살아남고,
  //   사용자가 '열 때' lazy 하게 createSession(resume=<id>)로 재생성된다(부팅 시 전부 자동 spawn 은 OOM 재현이라 금물).
  //  ⚠ **미러지 SoT 아님**(storage_policy 교리와 달리 여긴 tmux 가 SoT): tmux 가 살아있으면 tmux 가 진실,
  //   DB 는 재부팅 백업 + F(reaper)의 desired-state 보존처. listSessions 병합이 tmux 우선(라이브)·DB 폴백(offline).
  //  root_key/subpath = 재생성 좌표(createSession 입력). last_busy = F(reaper)의 idle 판정 기준(@box_last_busy 미러).
  //  last_seen = 마지막으로 라이브(tmux)로 관측된 시각 — 오래 안 보이면 stale 정리 후보(도그푸드; 지금은 조회만).
  //  managed 세션(org_managed_session)은 여기 넣지 않는다 — keep-alive 가 그 영속을 소유하므로(createSession managed 플래그가 upsert skip).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_session_state(
      id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      label TEXT,
      harness TEXT NOT NULL DEFAULT 'claude',
      dir TEXT,
      root_key TEXT,
      subpath TEXT,
      flags JSONB NOT NULL DEFAULT '{}'::jsonb,
      auto_approve BOOLEAN NOT NULL DEFAULT false,
      invites JSONB NOT NULL DEFAULT '[]'::jsonb,
      project_id INT,
      project_src TEXT,
      read_only BOOLEAN NOT NULL DEFAULT false,
      incognito BOOLEAN NOT NULL DEFAULT false,
      created BIGINT,
      last_busy BIGINT,
      last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
  `);
  // owner 로 자주 조회(복원 목록 = 이 사용자의 tmux 에 없는 레코드) — 인덱스로 스캔 회피.
  await pool.query(`CREATE INDEX IF NOT EXISTS org_session_state_owner_idx ON org_session_state(owner);`);
  // #1059 정밀 복원 — 이 box 세션이 **현재 도는 claude 자신의 세션 UUID**(box-id ≠ claude UUID). work-flag 훅이 세션
  //  활동 시 (box-id, claude session_id)를 보고해 last-write-wins 로 갱신(한 box 안에서 branch·resume·/clear 로 UUID 가
  //  바뀔 수 있으므로 최신만 유지). 복원 시 이 값으로 `claude --resume <uuid>` 정밀 이어받기. null=미상(셸·코덱스·미보고)→picker 폴백.
  await pool.query(`ALTER TABLE org_session_state ADD COLUMN IF NOT EXISTS claude_session_id TEXT;`);
  // 대화 uuid 로 그 박스를 찾는 길(#4553 — 기록의 프로젝트 · 지어진 이름을 대화마다 읽는다). 값이 있는 행만 담는다.
  await pool.query(`CREATE INDEX IF NOT EXISTS org_session_state_conv_idx ON org_session_state(claude_session_id) WHERE claude_session_id IS NOT NULL;`);
  // #1746 — 하네스 대화 파일의 절대경로(훅 보고). 대화창이 하네스 무관하게 그 파일을 읽는 근거(harness-io/locate.ts).
  await pool.query(`ALTER TABLE org_session_state ADD COLUMN IF NOT EXISTS transcript_path TEXT;`);
  // #1059 — **사용자 정상 종료** 표시(exited_at). claude SessionEnd 훅이 reason=prompt_input_exit(/exit·Ctrl-D)·logout
  //  일 때 보고 → 이 box 가 tmux 에서 사라진 뒤 복원목록에서 '종료됨(대화 이어보기)'으로 뜬다. NULL 이면(재부팅·강제kill·
  //  reaper 회수 — 훅이 프로세스 사망으로 못 뜸) '복원 가능(중단됨)'. exit_reason 은 진단용(어떤 사유였나).
  await pool.query(`ALTER TABLE org_session_state ADD COLUMN IF NOT EXISTS exited_at TIMESTAMPTZ;`);
  await pool.query(`ALTER TABLE org_session_state ADD COLUMN IF NOT EXISTS exit_reason TEXT;`);
  // #1791 — **노드 세션도 이 표에 산다.** node_id = 그 세션이 도는 노드(멤버 PC·워커·매니지드 실행환경). NULL = 게이트웨이 박스.
  //  왜: 노드 세션은 노드 에이전트가 만드는데 노드엔 DB 가 없어 행이 없었고, 그 tmux/psmux 가 죽으면 흔적 없이 사라졌다
  //   (2026-08-18 hammurabi — 세션 5개가 동시에 "세션을 찾을 수 없어요", 복원 카드조차 없음). 이제 **게이트웨이가**
  //   노드 create 릴레이 직후 행을 쓴다(정본 = DB, 노드 = 실행 표면). 복원(restore)은 node_id 의 노드에 create 를 다시 릴레이한다.
  //  ⚠ 소비자는 이 컬럼을 보고 갈라야 한다 — 복원 목록은 그 노드의 것으로 표시하고, reaper·백필(중앙 tmux 만 훑는다)은
  //   라이브 목록에 없는 id 라 원래 건드리지 않는다. 종전 node-session-map.ts 헤더의 "INSERT 기각" 근거가 이 컬럼으로 해소된다.
  await pool.query(`ALTER TABLE org_session_state ADD COLUMN IF NOT EXISTS node_id TEXT;`);
  // #2197 — 사람이 **마지막으로 시킨 말**(work-flag 훅이 UserPromptSubmit 순간 보고, 서버가 300자로 다듬음). 사이드바 세션 행
  //  둘째 줄의 정본 — 종전엔 화면이 대화 꼬리를 세션마다 받아 찾았고(비용), 노드 세션은 기록이 턴 끝에만 올라와 실시간이 아니었다.
  //  last_prompt_at = 그 보고 시각(진단·정렬용). 박스·노드 세션 공통(#1791 행) — 노드로 릴레이하지 않는다.
  await pool.query(`ALTER TABLE org_session_state ADD COLUMN IF NOT EXISTS last_prompt TEXT;`);
  await pool.query(`ALTER TABLE org_session_state ADD COLUMN IF NOT EXISTS last_prompt_at TIMESTAMPTZ;`);
  // #1291 v2 — 세션 **기록 범위**(write cap)와 read 축소의 desired-state 미러.
  //  tmux user-option 이 권위지만 tmux 가 죽으면(재부팅·회수) 그 값이 사라진다 → 복원 때 캡이 넓어지지 않게 여기 남긴다.
  //  write_vis: 'open'|'audience'|'private' (NULL=미설정 → 실행 폴더에서 재파생). restrict: read 축소(owner∪invites) 여부.
  await pool.query(`ALTER TABLE org_session_state ADD COLUMN IF NOT EXISTS write_vis TEXT;`);
  await pool.query(`ALTER TABLE org_session_state ADD COLUMN IF NOT EXISTS restrict_read BOOLEAN NOT NULL DEFAULT false;`);
  // #1979 — 이 이름을 **누가 지었나**(id|rule|agent|human). 세션 이름이 한 번만 지어지고 그대로 가게 하는 걸쇠다:
  //  낮은 쪽이 높은 쪽을 못 덮는다(session-label-source.ts 의 표가 정본). NULL = 이 컬럼 이전 행 → `rule` 로 읽는다.
  await pool.query(`ALTER TABLE org_session_state ADD COLUMN IF NOT EXISTS label_source TEXT;`);
  // #2162 — 세션의 종류(human|task|managed|app|login). 종전엔 이 축이 없어 서버와 훅의 종류 신호가
  //  갈라져 있었고 새 기계 세션 경로가 말없이 '사람 세션'이 됐다. NULL = 이 컬럼 이전 행 → `human`.
  await pool.query(`ALTER TABLE org_session_state ADD COLUMN IF NOT EXISTS kind TEXT;`);
  // #2022 — 이 행을 **어떻게 알게 됐나**. false(기본) = 게이트웨이가 만들거나 create 를 릴레이하며 쓴 행(좌표를 안다).
  //  true = 게이트웨이가 **노드 스냅샷에서 발견해** 적은 행 — 그 컴퓨터에서 직접 띄운 세션이라 게이트웨이는
  //  그 세션의 workspace 좌표(root_key·subpath)를 모른다. 노드는 dir(제 파일시스템의 절대경로)만 보고하고,
  //  그 경로를 좌표로 되돌리려면 **그 노드의 루트 설정**을 알아야 하는데 게이트웨이엔 없다.
  //  ⚠ 그래서 이 행은 '보이게' 하되 '되살릴 수 있다'고 말하지 않는다 — 복원이 좌표를 추측하면(root_key||'shared')
  //   그 세션이 **엉뚱한 폴더에서** 되살아난다. 복원 경로가 이 표식을 보고 거절한다(terminal/routes.ts).
  await pool.query(`ALTER TABLE org_session_state ADD COLUMN IF NOT EXISTS discovered BOOLEAN NOT NULL DEFAULT false;`);
  // #4418 — 좌표(root_key)를 아는 발견 행은 **게이트웨이가 만든 세션**이다: root_key 를 쓰는 자리는 생성·복원 기록(upsertSessionState)
  //  하나뿐인데, 노드의 상태 보고가 그보다 먼저 닿으면 발견 표식이 남았다(그 기록이 표식을 안 거뒀다 — 지금은 거둔다). 그 표식이 남은
  //  행은 이어서 열기·토큰 되채우기·주인 확인에서 «그 컴퓨터에서 직접 띄운 세션» 으로 잘못 다뤄진다. 멱등(이미 거둔 행엔 안 맞는다).
  //  이름 출처는 되살리지 못한다(누가 지었는지 모른다 — 비어 있는 채로 둔다).
  await pool.query(`UPDATE org_session_state SET discovered=false WHERE discovered AND root_key IS NOT NULL;`);
  // #6921 — 이 세션의 AI 가 브라우저를 쓰는 컴퓨터 { by, id, name }(browser/pin-store.ts). 메모리에만 두면 서버가 다시 뜰 때 잊어
  //  하던 일의 다음 누르기가 다른 컴퓨터의 다른 계정에 적용됐다. NULL = 아직 브라우저를 안 썼다.
  await pool.query(`ALTER TABLE org_session_state ADD COLUMN IF NOT EXISTS browser_computer JSONB;`);
  // #2231 — **이 세션은 어느 새 세션으로 이어졌나**(복원 성공 시 새 id). NULL = 아직 이어지지 않은 살아있는 desired-state.
  //  왜: 종전엔 복원이 성공하면 옛 행을 **지웠다**. 그러면 그 옛 id 는 서버에서 통째로 모르는 값이 되어, 이미 열려 있던
  //   화면·탭·북마크·다른 칸이 그 id 를 계속 가리킨 채 "중단된 세션이에요 — 이어받을 수 있어요"를 띄우고, 누르면
  //   `복원할 세션 상태가 없습니다`(404) 로 끝났다 — 정작 그 대화는 새 id 로 멀쩡히 돌고 있는데 갈 길이 없었다
  //   (실측 2026-08-27 장원준 신고: box-jang-b830d01a → box-jang-fa34ad1e 로 이어진 뒤 옛 화면이 막다른 길).
  //  그래서 지우는 대신 **이어진 곳을 적어 남긴다**: 목록에서는 빠지고(listAllSessionStates 가 거른다 — 종전 DELETE 와 같은
  //   가시성), 옛 id 로 오는 복원·메타 조회는 이 값을 따라가 새 세션으로 **안내**한다. 행 하나는 수백 바이트라 남겨 두는
  //   비용보다 '옛 링크가 영원히 산다'는 값이 크다(그래서 만료 삭제도 두지 않는다).
  await pool.query(`ALTER TABLE org_session_state ADD COLUMN IF NOT EXISTS superseded_by TEXT;`);
  // 이 세션이 앞서 쓰던 번호를 거슬러 찾는다(agent-runtime/box-live.ts의 boxRow, #6706). 이어진 행만 담는다.
  await pool.query(`CREATE INDEX IF NOT EXISTS org_session_state_superseded_idx ON org_session_state(superseded_by) WHERE superseded_by IS NOT NULL;`);
  // #6408 — creation identity survives restore and node snapshots, independently of delegate records.
  await pool.query(`ALTER TABLE org_session_state ADD COLUMN IF NOT EXISTS creation_origin JSONB;`);
  // #4695 T5 — **하네스를 끄기 전에 남긴 쪽지**(하네스 종료 규칙 — 완료+안 봄 N분 · 질의+안 봄 M분). JSON 하나:
  //  { at(끈 시각 epoch초) · why(done|asking|exited) · harness · draft?(하네스 입력창에 쓰다 만 글) · question?(답을 기다리던 질문·선택지) }.
  //  왜 DB 인가: 끄는 순간 그 화면(tmux)이 사라진다. 질문은 대화 파일에도 안 남는다(실측 claude 2.1.300 3/3 — 질문 창이 떠 있을 때 끄면
  //   그 AI 메시지가 파일에 없다). 다음에 열 때 대화창이 이 쪽지로 입력칸을 채우고 답을 기다리던 질문을 다시 보여 준다.
  //  수명: 끌 때 쓰고(덮어쓴다) · 다음 턴이 돌기 시작하면(훅 busy 보고) 지운다. NULL = 쪽지 없음.
  await pool.query(`ALTER TABLE org_session_state ADD COLUMN IF NOT EXISTS stop_note JSONB;`);
  // #4783 — **이 판이 왜 끝났나**(sessions/session-end.ts). JSON 하나: { v:1(판 시작 표식) · at · why(reclaim|stop|harness_exit|
  //  harness_crash|launch_fail|lost) · code?(하네스 종료코드) · by?(멈춘 사람) · seen?(끌 때 안 본 결과가 남았나) }.
  //  왜: 사유를 남기는 자리가 셋뿐이라(T5 쪽지 · /exit 의 exited_at · 셀프호스트 OOM) 나머지는 전부 사유 없는 «중단됨» 이 됐고,
  //   화면은 «사람이 끝냄 / 시스템이 끔 / 고장» 을 가를 수 없었다. 수명: 판이 설 때(생성·같은 id 복원) {v:1} · 끝낸 자리가 why 를 적는다(첫 사실이 이긴다).
  //  NULL = 이 칸 이전에 태어난 판(사유를 모른다 — 화면은 종전처럼 그린다).
  await pool.query(`ALTER TABLE org_session_state ADD COLUMN IF NOT EXISTS end_note JSONB;`);

  // #4783 후속(상민님 2026-10-16 «사유 모름이 왜 이렇게 많냐 — 유저 행동이 필요한 세션을 숨기는 꼴») —
  //  **마지막으로 관측한 실행 상태**. { at(관측 epoch초) · run(working|done|asking|bg|scheduled) }.
  //  왜: end_note 는 끝낸 **자리가 적는다**(사람 /exit · 시스템 회수 · 런처 종료코드). 그런데 세션은 그 세 자리를 안 거치고도 꺼진다
  //   (노드 죽음 · 게이트웨이·노드 재시작 · PC 꺼짐 · 고장 · 브로커 정리). 그때 end_note 가 비어 화면이 «사유 모름» 으로 떨어졌고,
  //   그 안에 **답을 기다리던 세션·작업 도중 끊긴 세션**이 숨었다(실측: unknown 205 — 사람이 끝낸 게 아니다).
  //  해결: 종료 규칙 sweep(session-stop-rule)이 매 틱 **관측한** 세션마다 그 순간의 실행 상태를 여기 적는다. 세션이 어떤 길로 꺼지든
  //   이 칸은 마지막 관측값으로 남아, 화면이 «꺼질 때 무슨 상태였나» 를 그린다(working 에서 끊김=고장 · asking=확인 필요 · done=완료).
  //  수명: sweep 이 관측할 때마다 덮어쓴다(관측 못 한 세션은 **안 건드린다** — 모름을 덮으면 안다가 모름이 된다). 판이 새로 서면(upsert) 지운다.
  //  우선순위: end_note.why 가 있으면 그게 이긴다(끝낸 자리가 적은 확정 사실). 이 칸은 end_note 가 빌 때의 폴백이다. NULL = 아직 한 번도 관측 못 함.
  await pool.query(`ALTER TABLE org_session_state ADD COLUMN IF NOT EXISTS last_run_state JSONB;`);
  // #6915 — 서버가 붙인 리브 세션의 옛 이름을 지금 이름으로. 글자가 똑같은 것만 고친다(사람이 지은 이름은 안 맞는다). 멱등.
  for (const [was, now] of Object.entries(OLD_LIV_LABELS)) await pool.query("UPDATE org_session_state SET label=$2 WHERE label=$1", [was, now]);

  // ── org_session_trash — 세션 휴지통(#1851). ──
  //  왜: 새 셸의 '지난 세션'에서 ×(완전 삭제)를 누르면 desired-state 행이 곧바로 사라졌다 — 되돌릴 길이 없고, 중앙 기록(uuid)
  //   행은 남아 '기록' 세션으로 다시 떠올랐다(같은 대화가 지웠는데도 목록에 돌아온다). 그래서 **두 단계**로 나눈다:
  //   휴지통으로(trashed_at) → 거기서 되돌리기 / 완전 삭제(purged_at). 목록 응답은 trashed 행에 표식만 얹고(화면이 가른다),
  //   purged 행은 아예 빼서(desired-state 는 지우고, 중앙 기록은 조직 보존정책대로 남되 이 사람 목록에선 안 보인다) '지웠는데
  //   돌아오는' 일을 막는다. 세션 하나가 두 id(박스 id·대화 uuid)로 잡히므로 **둘 다** 행으로 둔다(한쪽만 두면 다른 쪽으로 되살아난다).
  //  owner 게이트 — 자기 세션만(복원·되살리기와 같은 규칙).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_session_trash(
      session_id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      trashed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      purged_at TIMESTAMPTZ);
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_session_trash_owner_idx ON org_session_trash(owner);`);
  // #1851 — 프로젝트를 통째로 버릴 때 함께 들어간 세션의 **묶음 표식**(project_id). NULL = '지난 세션'에서 따로 버린 것.
  //  휴지통 화면이 둘을 갈라 그리고, 프로젝트 [복원]은 이 묶음의 세션만 되돌린다(따로 버린 건 그대로).
  await pool.query(`ALTER TABLE org_session_trash ADD COLUMN IF NOT EXISTS project_id INT;`);

  // ── org_session_outbox — 세션 프롬프트 아웃박스(#1719 #1753). ──
  //  왜: send-keys 는 ack 가 없는 통로 — 로그인·대화상자에 멈춘 세션에 밀어 넣은 프롬프트가 조용히 사라졌다(실측).
  //   보내기는 여기 쌓고, 박스별 배달자가 준비 판정(입력창 표식) 후 넣고 트랜스크립트 에코로 delivered 를 확정한다
  //   (src/sessions/session-outbox.ts). 화면은 queued·failed 를 그대로 보여 새로고침에도 안 사라진다.
  //  status: queued(대기) · sending(배달 중) · delivered(에코 확인) · sent(보냈으나 에코 미확인 — 재전송 금지) · failed(사유 last_error).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_session_outbox(
      id BIGSERIAL PRIMARY KEY,
      session_id TEXT NOT NULL,
      seq INT NOT NULL,
      text TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      attempts INT NOT NULL DEFAULT 0,
      trust_ok BOOLEAN NOT NULL DEFAULT false,
      last_error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      delivered_at TIMESTAMPTZ);
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_session_outbox_session_idx ON org_session_outbox(session_id, status);`);
  //  kind: prompt(사람이 보낸 말 — 대화창에 말풍선으로 뜬다) · control(설정 슬래시 명령 — 모델·추론강도 바꾸기, #1758).
  //   control 은 ⓐ 대화창 목록에서 빠지고(사람이 친 말이 아니다) ⓑ 에코 확인을 건너뛴다 — 슬래시 명령은
  //   트랜스크립트에 친 글자 그대로가 아니라 `<command-name>` 형태로 적혀 그 바늘로는 영영 못 찾는다.
  //   같은 큐를 타는 이유는 순서다: 모델 바꾸기가 그 다음 프롬프트보다 먼저 들어가야 하고, 배달자는 세션당 직렬이다.
  await pool.query(`ALTER TABLE org_session_outbox ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'prompt';`);
  //  #3689 — **언제부터** 못 닿고 있나(unreachable·session-gone-restorable 로 큐가 들고 있기 시작한 시각). updated_at 은 마지막
  //   시도 시각이라 «언제부터» 가 아니다. 화면이 «N분째 못 닿고 있어요 — 복원이 필요할 수 있어요» 를 말하는 근거(session-chat.ts).
  //   닿아서 배달되거나(delivered) 사람이 다시 보내면(retry) 비운다.
  await pool.query(`ALTER TABLE org_session_outbox ADD COLUMN IF NOT EXISTS stalled_since TIMESTAMPTZ;`);
  // 끝난 행(delivered·sent)은 하루 지나면 청소 대상 — resumeOutbox 가 부팅 때 지운다(무한 적재 방지).

  // ── org_preview_env — 프리뷰 환경(작업자별 격리 미리보기)의 desired state (#1036). 관리탭 CRUD. ──
  //  kind=work: 작업 워크트리(project/<id>)를 게이트웨이가 /preview/<id>/ 서브패스로 정적 서빙(shared-proxy — /api 는 게이트웨이 자신).
  //   프론트가 API 를 root-relative(/api/ui)로 부르므로 페이지가 서브패스에서 로드돼도 진짜 API 로 간다 → 별도 프로세스·포트·프록시 불필요.
  //  worktree_path = 서빙할 워크트리 절대경로(비우면 project_id+repo 로 canonical 슬롯 workspace/project/<id>/<repo> 계산).
  //  kind=stage(2단계): 여러 브랜치를 base 위에 merge 한 통합 워크트리. backing_mode·backing_ref 는 3단계(throwaway·existing-ref) 확장 대비.
  //  포트·pid 컬럼은 3단계에서 별도 백엔드 프로세스를 띄울 때 ALTER ADD(shared-proxy 는 불요). §설계 preview-environment-design-1036.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_preview_env(
      id TEXT PRIMARY KEY,
      label TEXT,
      kind TEXT NOT NULL DEFAULT 'work',
      owner_member TEXT,
      project_id INT,
      repo TEXT NOT NULL,
      branch TEXT,
      worktree_path TEXT,
      backing_mode TEXT NOT NULL DEFAULT 'shared-proxy',
      backing_ref TEXT,
      status TEXT NOT NULL DEFAULT 'stopped',
      last_error TEXT,
      last_active_at TIMESTAMPTZ,
      ttl_idle_sec INT NOT NULL DEFAULT 0,
      enabled BOOLEAN NOT NULL DEFAULT true,
      note TEXT,
      sort INT NOT NULL DEFAULT 0,
      version INT NOT NULL DEFAULT 1,
      created_by TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_by TEXT);
  `);
  // #1036 2단계 stage 통합 — 여러 작업 브랜치를 base 위에 merge 한 통합 워크트리. 기존 org_preview_env 에 비파괴 추가.
  //  member_branches = 통합할 브랜치 목록(project/<id> 등). base_ref = merge base(비면 origin/main). merge_trigger = auto(reconcile 재-merge)|manual.
  //  merge_status = 브랜치별 결과(merged|conflict|missing|invalid) — 충돌 표면화.
  await pool.query(`
    ALTER TABLE org_preview_env ADD COLUMN IF NOT EXISTS member_branches JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE org_preview_env ADD COLUMN IF NOT EXISTS base_ref TEXT;
    ALTER TABLE org_preview_env ADD COLUMN IF NOT EXISTS merge_trigger TEXT NOT NULL DEFAULT 'manual';
    ALTER TABLE org_preview_env ADD COLUMN IF NOT EXISTS merge_status JSONB NOT NULL DEFAULT '{}'::jsonb;
    ALTER TABLE org_preview_env ADD COLUMN IF NOT EXISTS port INT;          -- throwaway: 할당된 백엔드 포트
    ALTER TABLE org_preview_env ADD COLUMN IF NOT EXISTS pid INT;           -- throwaway: 백엔드 프로세스 PID
    ALTER TABLE org_preview_env ADD COLUMN IF NOT EXISTS stack_profile TEXT; -- 어떻게 띄우나(org_stack_profile.id) — throwaway 필수
  `);
  // #1036 3단계 — org_stack_profile: '어떻게 띄우나'(start_cmd·포트env·env·헬스체크)를 데이터로. throwaway backing 프로세스가 참조.
  //  비개발자는 프리셋을 드롭다운으로 고르기만(제로 입력 회피). Heroku Procfile / devcontainer.json / .gitpod.yml 모델.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_stack_profile(
      id TEXT PRIMARY KEY,
      label TEXT,
      repo TEXT,
      static_only BOOLEAN NOT NULL DEFAULT false,
      start_cmd TEXT,
      port_env TEXT NOT NULL DEFAULT 'PORT',
      env_json JSONB NOT NULL DEFAULT '{}'::jsonb,
      healthcheck_path TEXT,
      note TEXT,
      sort INT NOT NULL DEFAULT 0,
      version INT NOT NULL DEFAULT 1,
      created_by TEXT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_by TEXT);
  `);
  // build_cmd — 미리보기를 띄우기 전에 워크트리에서 실행할 빌드(예: 프론트 번들). 사람이 터미널을 안 열어도 되게 하는 핵심.
  await pool.query(`ALTER TABLE org_stack_profile ADD COLUMN IF NOT EXISTS build_cmd TEXT;`);
  await pool.query(`
    INSERT INTO org_stack_profile(id,label,repo,static_only,start_cmd,build_cmd,port_env,env_json,healthcheck_path,note) VALUES
      ('co-frontend','context-ontology 프론트 (정적·shared-proxy)','context-ontology',true,NULL,'npm run build:web','PORT','{}'::jsonb,'/',
       '프론트(public/)만 서빙 — /api 는 게이트웨이 자신. 별도 프로세스·포트 없음(가장 싸고 안전).'),
      ('co-fullstack','context-ontology 풀스택 (throwaway 게이트웨이)','context-ontology',false,'node dist/index.js','npm run build','PORT','{"LIVELY_NO_SCHEDULER":"1"}'::jsonb,'/healthz',
       '자체 게이트웨이 프로세스를 워크트리에서 기동 — 백엔드 변경까지 격리 확인. DB 등 backing 은 env 로 지정(라이브 DB 쓰기 금지).'),
      ('lively-frontend','lively 프론트 (정적·shared-proxy)','lively',true,NULL,$1,'PORT','{}'::jsonb,'/',
       '프론트(public/)만 서빙 — /api 는 게이트웨이 자신. repo 이름이 lively 로 바뀐 뒤 자동매칭이 co-frontend(옛 이름 context-ontology)에 안 걸려, 빌드가 통째로 생략되고 화면이 하얗게 뜨던 것을 메운다(#2143).')
    ON CONFLICT DO NOTHING;
  `, [WEB_BUILD_CMD]);
  // 기존 프리셋 보정 — 위 INSERT 는 ON CONFLICT DO NOTHING 이라 이미 있던 행엔 build_cmd 가 안 들어간다.
  //  운영자가 직접 채운 값은 건드리지 않는다(IS NULL 조건).
  await pool.query(`
    UPDATE org_stack_profile SET build_cmd='npm run build:web' WHERE id='co-frontend' AND build_cmd IS NULL;
    UPDATE org_stack_profile SET build_cmd='npm run build'     WHERE id='co-fullstack' AND build_cmd IS NULL;
  `);
  // 정적 프리셋의 빌드는 **단독 페이지 번들까지** 돌아야 한다 — #2054 로 public/app 뿐 아니라
  //  public/page-scrollbar.js 도 git 밖으로 나갔고, index.html 은 그 둘을 다 로드한다. build:web 만으로는
  //  진입 모듈 하나가 빈 채 서빙된다. 종전 기본값 그대로인 행만 올린다(운영자가 고친 값은 그대로 둔다).
  await pool.query(
    `UPDATE org_stack_profile SET build_cmd=$1 WHERE id='co-frontend' AND build_cmd='npm run build:web';`,
    [WEB_BUILD_CMD]);

  // ── org_node — 분산 노드 레지스트리(#869). 멤버 PC(member)/워커(worker)에 도는 노드 에이전트의 desired state. ──
  //  연결은 항상 노드→게이트웨이 아웃바운드 WSS(/node/ws) — 노드는 포트를 열지 않는다(단일 정문 유지).
  //  token_hash = 이 노드 전용 auth_token(scopes=[] — REST/MCP 표면 접근 불가, 노드 채널 전용)의 해시.
  //   재발급 시 교체(구 토큰 revoke). 인증 = org_node⋈auth_token(revoked_at IS NULL)⋈org_member(active) — 멤버
  //   비활성/토큰 회수/노드 비활성 어느 하나로도 즉시 차단. platform/agent_ver/host/last_seen 은 hello 시 갱신(관측 필드).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_node(
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'member' CHECK (kind IN ('member','worker')),
      owner_member TEXT NOT NULL,
      token_hash TEXT,
      enabled BOOLEAN NOT NULL DEFAULT true,
      -- 공유 노드(#1540) — '전체 구성원이 쓸 수 있나'의 **유일한 근거**. 관리자만 켠다.
      --  기본은 비공유 = 등록한 사람 것. 판정은 src/node/node-access.ts 단일 술어(kind 는 자격·용량 축이지
      --  개방 축이 아니다 — 종전엔 kind='worker' 가 개방을 겸해서 위탁이 그 경계를 우회했다).
      shared BOOLEAN NOT NULL DEFAULT false,
      platform TEXT,
      agent_ver TEXT,
      -- 노드가 hello 로 선언한 op 목록(#905 C4). 오프라인 노드의 능력도 관리탭에서 보이게 저장한다.
      --  NULL = 아직 선언한 적 없음(구 에이전트) → 코드가 v1 기준선으로 해석(protocol.nodeCaps).
      agent_caps TEXT[],
      agent_harnesses TEXT[],
      host TEXT,
      last_seen TIMESTAMPTZ,
      created_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
  
    -- 기존 테이블에도 붙인다(#905 C4) — CREATE TABLE IF NOT EXISTS 는 이미 있는 테이블을 안 고친다.
    ALTER TABLE org_node ADD COLUMN IF NOT EXISTS agent_caps TEXT[];
    -- #1713 — 이 노드에서 실제로 띄울 수 있는 하네스(번들 카탈로그 ∩ PATH). 미보고(구 번들)면 NULL → 기준선으로 본다.
    ALTER TABLE org_node ADD COLUMN IF NOT EXISTS agent_harnesses TEXT[];
    -- #1849 — 이 PC 가 자지 않게 붙잡고 있나(에이전트 hello 보고: {active, method, gaps, reason}).
    --  NULL = **모름**(구 번들은 안 보낸다)이지 '안 걸림'이 아니다 — 그 구분을 화면이 해야 사용자를 오도하지 않는다.
    ALTER TABLE org_node ADD COLUMN IF NOT EXISTS keep_awake JSONB;
    -- #2600 T2 — 이 노드는 **그 워크스페이스의 세션 호스트로 선언**됐나.
    --  왜 별도 축인가: kind 는 «자격·용량» 축이지 다른 뜻을 겸하면 안 된다 — 종전에 kind='worker' 가
    --  «전체 개방» 을 겸했다가 위탁이 그 경계를 우회했고, 그래서 shared 를 따로 뺐다(#1540). 같은 실수를
    --  반복하지 않는다.
    --  무엇을 뜻하나: 이 노드는 게이트웨이와 **같은 tmux 를 보는 것이 정상**이다(그게 존재 이유다).
    --  그래서 #2592 의 겹침 판정(셀프 노드)에서 **면제**된다 — 사고로 생긴 셀프 노드와 갈리는 유일한 근거가
    --  이 선언이다. 그러므로 **관리자만** 켠다(routes 의 admin 게이트). 기본은 false = 종전 그대로.
    ALTER TABLE org_node ADD COLUMN IF NOT EXISTS session_host BOOLEAN NOT NULL DEFAULT false;
    -- #5043 — 이 컴퓨터의 하네스 종료 규칙 값({enabled, done_minutes, asking_minutes, unknown_minutes}). NULL·빈 칸 = 워크스페이스 기본값
    --  (session_reclaim_policy.node_stop_*)을 따른다. 판정은 sessions/node-stop-rule-policy.ts 한 곳이다.
    ALTER TABLE org_node ADD COLUMN IF NOT EXISTS stop_rule JSONB;
    -- #6097 — 이 노드에 노드 작업 기본 켬(저장소 자동 정리 · 상민님 D1)을 깐 시각. NULL = 아직. 한 번 깔면 다시 깔지 않는다 —
    --  사람이 끄거나 지운 잡을 hello 마다 되살리지 않게(기본 켬은 부팅 시드가 아니라 이 «한 번» 의 사건이다).
    ALTER TABLE org_node ADD COLUMN IF NOT EXISTS action_defaults_at TIMESTAMPTZ;
    -- #6707 — 고객 기기의 격리 실행 환경이면 그 상태(node/guest.ts GuestInfo). NULL = 보통 노드.
    ALTER TABLE org_node ADD COLUMN IF NOT EXISTS guest JSONB;
    -- #6707 — 같은 기기에서 직접 도는 노드. 화면이 둘을 한 기기로 묶는 근거다. 그 노드가 없으면 NULL.
    ALTER TABLE org_node ADD COLUMN IF NOT EXISTS host_node TEXT;
    -- #6830 — 이 컴퓨터가 한꺼번에 맡는 위탁의 수(node/task-slots.ts). NULL = 기본값을 따른다 · 0 = 받지 않는다.
    ALTER TABLE org_node ADD COLUMN IF NOT EXISTS task_slots INTEGER;

    -- shared 이관(#1540) — **컬럼을 방금 만든 경우에만** 백필한다.
    --  ⚠ 조건 없이 UPDATE 로 두면, 관리자가 공유를 끈 worker 노드가 게이트웨이 재시작마다 다시 공유로
    --   되살아난다(정책이 코드에 의해 조용히 되돌려지는 최악의 형태). 그래서 컬럼 부재를 조건으로 1회만 돈다.
    --  구 모델에서 kind='worker' 는 **admin 만** 등록할 수 있는 조직 공용 실행기였고(node/routes.ts) 접근 게이트가
    --   그 종류를 전원 개방으로 취급했다 → '관리자가 공유로 등록한 노드'와 동의. 그 행만 옮겨 무회귀를 만든다.
    --   멤버 노드는 전부 비공유로 시작한다(= 이 프로젝트가 닫으려는 구멍).
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='org_node' AND column_name='shared') THEN
        ALTER TABLE org_node ADD COLUMN shared BOOLEAN NOT NULL DEFAULT false;
        UPDATE org_node SET shared=true WHERE kind='worker';
      END IF;
    END $$;
  `);

  // ── org_task — 위탁 태스크(P2 #869). 의뢰자가 delegate_run 으로 넣고, 태스크 스케줄러가 리소스-적합 노드에 ──
  //  배치(§10: 예상 소모량 vs 노드 상시 리소스 push). 노드 사망 시 grace 후 재큐(attempt<max) 또는 실패+알림.
  //  결과 전문은 워크스페이스 .lively-task/<id>/ 에, 여기엔 요약(result jsonb)만.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_task(
      id BIGSERIAL PRIMARY KEY,
      requester TEXT NOT NULL,
      requester_session TEXT,
      prompt TEXT NOT NULL,
      harness TEXT NOT NULL DEFAULT 'claude',
      subpath TEXT NOT NULL DEFAULT '',
      repo TEXT,
      git_ref TEXT,
      flags JSONB NOT NULL DEFAULT '{}'::jsonb,
      need_cpu REAL,
      need_ram_mb INT,
      need_disk_mb INT,
      needs_docker BOOLEAN NOT NULL DEFAULT false,
      node_pref TEXT,
      env_lease BOOLEAN NOT NULL DEFAULT false,
      status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','done','failed','canceled')),
      node_id TEXT,
      session_id TEXT,
      task_dir TEXT,
      attempt INT NOT NULL DEFAULT 0,
      max_attempts INT NOT NULL DEFAULT 2,
      timeout_sec INT NOT NULL DEFAULT 3600,
      node_lost_at TIMESTAMPTZ,
      result JSONB,
      error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      started_at TIMESTAMPTZ,
      finished_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
  `);
  // 레포 자동 provision(#869 P2 후속) — 기존 org_task 테이블에도 소급(CREATE IF NOT EXISTS 는 컬럼 추가 안 함).
  await pool.query(`ALTER TABLE org_task ADD COLUMN IF NOT EXISTS repo TEXT`);
  await pool.query(`ALTER TABLE org_task ADD COLUMN IF NOT EXISTS git_ref TEXT`);
  // #4012 T3 — 실행 프로필. 'context' = 기본 제공 맥락 잡(증류·분류·관리). 샌드박스 op 가 있는 박스(매니지드)에서는
  //  이 표지가 붙은 태스크만 중앙 샌드박스로 가고, 멤버 PC·워커 노드로 나가지 않는다(상민님 2026-09-16 결정).
  //  NULL = 종전 위탁(사람의 delegate_run 등).
  await pool.query(`ALTER TABLE org_task ADD COLUMN IF NOT EXISTS exec_profile TEXT`);
  // #6744 — 이 위탁의 판에 거는 규칙(부를 수 있는 도구 · 실행 인자 · 지식 저장 규약). 모양과 읽는 법은 node/task-rules.ts.
  //  NULL = 규칙 없음, 또는 이 칸이 생기기 전에 접수된 행.
  await pool.query(`ALTER TABLE org_task ADD COLUMN IF NOT EXISTS run_rules JSONB`);
  // #6830 — 지금 판이 쓰는 AI 계정(ai-accounts/choose.accountId). 의뢰자(누구의 권한으로 읽고 쓰나)와 따로다.
  //  NULL = 의뢰자 자신의 자격으로 돈다. 매니지드의 정리 업무는 접수할 때, 그 밖의 위탁은 다음 계정으로 넘어갔을 때 적힌다.
  await pool.query(`ALTER TABLE org_task ADD COLUMN IF NOT EXISTS ai_account TEXT`);
  //  이 위탁을 맡은 에이전트. 다음 계정으로 이을 때 이 에이전트에 할당된 계정을 보고, 그 에이전트의 실행 기록에 실린다. 매니지드의 정리 업무는 배정할 때 위 계정이 아직 이 에이전트의 것인지 다시 본다.
  //   NULL = 맡은 에이전트를 모른다(에이전트 기록을 끈 워크스페이스 · 노드 작업 · 앱의 실행 · 이 칸이 생기기 전에 접수된 행).
  await pool.query(`ALTER TABLE org_task ADD COLUMN IF NOT EXISTS agent_key TEXT`);
  // 기본 담당 표기만 있는 옛 위탁은 그대로 둔다. 맡길 때 명시한 관계만 실행할 때 다시 확인한다.
  await pool.query(`ALTER TABLE org_task ADD COLUMN IF NOT EXISTS agent_binding TEXT`);
  // #6830 — 이 위탁을 실제로 하는 에이전트의 실행(org_agent_run.id). 값이 있으면 이 행은 «무엇을 시켰나» 와 결과를 적는 접수 기록이고, 띄우고 지켜보고 끝내는 일은 agent-runtime/delegated-live 가 한다.
  //   NULL = 위탁 스케줄러(node/task-scheduler)가 직접 띄운다. 실행 하나에 접수 기록은 하나다.
  await pool.query(`ALTER TABLE org_task ADD COLUMN IF NOT EXISTS agent_run BIGINT`);
  await pool.query(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='org_task' AND column_name='tenant_id' AND table_schema = current_schema()) THEN
        CREATE UNIQUE INDEX IF NOT EXISTS org_task_agent_run_uniq ON org_task(tenant_id, agent_run) WHERE agent_run IS NOT NULL;
      ELSE
        CREATE UNIQUE INDEX IF NOT EXISTS org_task_agent_run_uniq ON org_task(agent_run) WHERE agent_run IS NOT NULL;
      END IF;
    END $$;`);
  // #6097 — 노드 작업(exec_profile='action')은 노드당 동시에 하나. 메모리 카운터·잡당 SELECT→INSERT 가드는 수동 [정리]·자동 잡·
  //  청/녹 이중 발사를 서로 못 보므로 DB 가 지킨다. **tenant_id 를 선두에** — 부팅마다 도는 ensureTenantColumn 이 tenant_id 없는
  //  부분 유니크를 DROP→재생성으로 바꿔 쓰며 org_task 를 잠근다(db/tenant-column.ts). 다만 새 DB 의 첫 부팅엔 tenant_id 가
  //  이 스키마 **뒤**에 붙으므로(boot/schemas.ts) 그땐 node_pref 만으로 만들고, ensureTenantColumn 이 한 번 바꿔 쓴다.
  //  INSERT 는 대상 없는 ON CONFLICT DO NOTHING 을 쓴다(task-store.createActionTask). 인덱스 추가는 구버전 롤백에 무해하다.
  await pool.query(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='org_task' AND column_name='tenant_id' AND table_schema = current_schema()) THEN
        CREATE UNIQUE INDEX IF NOT EXISTS org_task_action_node_uniq ON org_task(tenant_id, node_pref)
          WHERE exec_profile = 'action' AND status IN ('queued','running');
      ELSE
        CREATE UNIQUE INDEX IF NOT EXISTS org_task_action_node_uniq ON org_task(node_pref)
          WHERE exec_profile = 'action' AND status IN ('queued','running');
      END IF;
    END $$;`);
  // #1675 리뷰 — '내 로그인' 화면이 매 렌더마다 그 사람의 마지막 자격 실패를 찾는다(lastAuthFailureFor).
  //  org_task 는 지우는 경로가 없어 계속 자라는 테이블이라(증류 크론만으로 하루 ~1,300행), 인덱스 없이
  //  seq scan 하면 그 조회가 곧 부하다 — 이미 Postgres 타임아웃을 겪은 박스에서는 특히.
  //  ⚠ 반드시 org_task DDL **뒤**에 둔다(같은 초기화 안에서 순차 실행이라, 앞에 두면 테이블이 없어 실패한다).
  await pool.query(`CREATE INDEX IF NOT EXISTS org_task_requester_finished_idx ON org_task(requester, finished_at DESC)`);
  // #4551 — 세션 목록이 판마다 «이 세션이 위탁 워커인가» 를 session_id 로 찾는다(src/node/task-origin.ts taskOriginsBySession).
  //  위와 같은 사유로 인덱스 없이는 그 조회가 곧 부하다. 배정 전 행(session_id NULL)은 찾을 일이 없어 뺀다.
  await pool.query(`CREATE INDEX IF NOT EXISTS org_task_session_idx ON org_task(session_id) WHERE session_id IS NOT NULL`);

  // #6830 — 에이전트 화면이 그 에이전트가 맡은 위탁을 최근 것부터 찾는다(v6/record/agent-run.ts taskRunsOf).
  await pool.query(`CREATE INDEX IF NOT EXISTS org_task_agent_idx ON org_task(agent_key, id DESC) WHERE agent_key IS NOT NULL AND exec_profile IS NULL`);

  // ── org_login_job — 하네스 로그인 **판**(#4012 T13 · #4067). CP 일시 유닛이 CLI 를 돌리고 이 행으로 게이트웨이와 주고받는다.
  //  청/녹 교대·다른 슬롯이 받아도 같은 작업을 보게 DB 에 둔다(게이트웨이 메모리에 두면 교대 한 번에 작업이 사라진다).
  //  ⚠ 자격 **값**은 여기에 없다 — secret_hash 는 판의 일회용 비밀의 sha256, paste 는 사람이 넣은 일회용 코드(암호화)이고
  //   판이 가져가는 즉시 지운다. screen 은 판과 게이트웨이가 두 번 가린 화면이다(login-job-script.redactSecrets).
  //  admin_basis — 헤드리스 결과는 사용자 토큰 없이(판의 콜백으로) 도착한다. 시작 요청의 토큰으로 «관리자 판정의 근거» 를
  //   적어 두고 결과 때 그 근거로 잰다(headless-connect.headlessAdminBasis — 정적·앱 토큰은 none).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_login_job(
      id BIGSERIAL PRIMARY KEY,
      member_id TEXT NOT NULL,
      harness TEXT NOT NULL,
      purpose TEXT NOT NULL CHECK (purpose IN ('login','headless')),
      status TEXT NOT NULL DEFAULT 'starting' CHECK (status IN ('starting','running','done','failed','cancelled','expired')),
      secret_hash TEXT NOT NULL,
      admin_basis TEXT NOT NULL DEFAULT 'none' CHECK (admin_basis IN ('none','token','member')),
      screen TEXT NOT NULL DEFAULT '',
      exit_code INT,
      paste TEXT,
      error TEXT,
      unit TEXT,
      reaped BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      ui_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      unit_seen_at TIMESTAMPTZ,
      finished_at TIMESTAMPTZ);
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_login_job_member_idx ON org_login_job(member_id, purpose, harness, id DESC)`);
  //  정리 감시가 보는 것 — 아직 도는 작업과 판 폴더를 안 치운 작업만(끝나고 치운 행은 안 본다).
  await pool.query(`CREATE INDEX IF NOT EXISTS org_login_job_open_idx ON org_login_job(id) WHERE status IN ('starting','running') OR reaped = false`);

  // ── org_agent_job — 작업 컨테이너의 작업(#4490 앱 v2-11 · #3994 1단계 공동). 작업 1건 = 세션 노드 gVisor 컨테이너 1개(세션 id `job-…`).
  //  청/녹 교대·다른 슬롯이 받아도 같은 작업을 보게 DB 에 둔다. 대기열 = status 'queued' 행 — 워크스페이스 동시 상한은 배차가
  //  테넌트 잠금 안에서 센다(agent-jobs/store.claimAgentJobs).
  //  ⚠ 비밀 **값**은 여기 없다 — boot_hash 는 판 첫 말의 일회용 비밀(쓰면 지운다), secret_hash 는 판 콜백 비밀, mcp_token_hash 는 작업 AI 에 준
  //   라이블리 토큰(끝나면 폐기)의 sha256 이다. prompt 는 보낸 사람이 쓴 지시 원문 그대로다(기록 — 상민 2026-10-16 «프롬프트 원문은 작업 기록에»).
  //   API 로는 보낸 사람 본인만 본다(관리자는 상태·오류만) · 도구 호출 기록(mcp_call_log)에도 지시 값은 남기지 않는다(길이만).
  //  account_kind: 'subscription'(보낸 사람 본인 구독) · 'api_key'(워크스페이스 키 — #4488 v2-9: 보낸 사람 자리에서 돌되 하네스는 빈 설정 폴더 + 우리 프록시 토큰).
  //  bare(#4488): 단발 실행 — 도구 없이(`--tools ""` · MCP 없음) 글만 받는다.
  //  attempts: 자리를 받은 횟수(띄우기 시도) — 일시 실패로 되돌릴 때 상한(service.MAX_LAUNCH_ATTEMPTS)을 본다.
  //  cancel_reason: 사람이 아닌 쪽이 멈춘 사유(앱 동의를 거둠 등) — 취소로 끝날 때 오류 문장이 된다(없으면 «취소했습니다»).
  //  reaped: «걷기를 마쳤다» = 종료 신호(kill-session 성공 또는 이미 없다는 확답)를 보냈고 작업 토큰을 폐기했다. 컨테이너 철거 자체는
  //   브로커(#4696 — 안이 비면 곧바로)가 한다 — reaped 는 철거를 증명하지 않는다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_agent_job(
      id BIGSERIAL PRIMARY KEY,
      status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','starting','running','done','failed','timeout','canceled')),
      requester TEXT NOT NULL,
      account_kind TEXT NOT NULL DEFAULT 'subscription' CHECK (account_kind IN ('subscription','api_key')),
      account_member TEXT,
      app_id TEXT,
      project_id BIGINT,
      cwd TEXT NOT NULL,
      harness TEXT NOT NULL DEFAULT 'claude',
      model TEXT,
      label TEXT,
      prompt TEXT NOT NULL,
      resume_conversation TEXT,
      resume_job_id BIGINT,
      timeout_sec INT NOT NULL,
      session_id TEXT,
      boot_hash TEXT,
      secret_hash TEXT,
      mcp_token_hash TEXT,
      conversation_id TEXT,
      output_tail TEXT NOT NULL DEFAULT '',
      result JSONB,
      exit_code INT,
      error TEXT,
      cancel_requested BOOLEAN NOT NULL DEFAULT false,
      cancel_reason TEXT,
      attempts INT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      claimed_at TIMESTAMPTZ,
      started_at TIMESTAMPTZ,
      last_tick_at TIMESTAMPTZ,
      ended_at TIMESTAMPTZ,
      reaped BOOLEAN NOT NULL DEFAULT false,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
  `);
  //  새 칸이 CREATE 뒤에 생긴 것이라 이미 만든 표에도 붙인다(같은 표 정의를 두 번 적는 것은 다른 표들과 같은 규약).
  await pool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS cancel_reason TEXT`);
  await pool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS attempts INT NOT NULL DEFAULT 0`);
  await pool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS bare BOOLEAN NOT NULL DEFAULT false`);
  //  #4829 fail_hash — 판의 시작 실패 보고(boot-failed)를 여는 비밀의 sha256. 부트 비밀과 같은 값이라 자리 줄 때 함께 달고, 부트가 지워도
  //   남는다 — 첫 말의 응답을 못 받은 판(401)도 실패를 알릴 수 있게. 첫 박동 · 되돌리기 · 끝내기가 지운다(store.failBootAgentJob — 박동한 판은 못 끝낸다).
  await pool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS fail_hash TEXT`);
  //  #4891 homeless — 사람 홈 없는 작업 컨테이너에서 도는 작업(앱 서버가 보낸 API 키 에이전트 작업). 그 작업 폴더는 앱 폴더뿐이고
  //   브로커는 멤버 홈을 붙이지 않는다(agent-jobs/launch.ts). 접수 때 정해지고 바뀌지 않는다.
  await pool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS homeless BOOLEAN NOT NULL DEFAULT false`);
  //  #5081 shared_seat — 공용 시트로 도는 작업(앱 AI 실행이 접수). 자리(홈 · Claude 로그인)는 시트 계정 · 작업 AI 의 라이블리 신원은 보낸 사람.
  //   접수 때 정해지고 바뀌지 않는다. ⚠ 코드는 이 칸을 COLS 에 넣지 않고 따로 읽는다 — 롤 창에서 칸이 아직 없을 때(agent-jobs/store.ts SHARED_SEAT_COL).
  await pool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS shared_seat BOOLEAN NOT NULL DEFAULT false`);
  //  #1639 app_server_own — 앱 서버가 보낸, 물은 사람 본인의 구독 작업(앱 AI 실행이 접수). 자리는 그 사람의 홈 · 앱 폴더만 · 작업 AI 토큰은 앱 서버 급.
  //   접수 때 정해지고 바뀌지 않는다. ⚠ 코드는 이 칸을 COLS 에 넣지 않고 따로 읽는다 — 롤 창에서 칸이 아직 없을 때(agent-jobs/store.ts APP_SERVER_OWN_COL).
  await pool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS app_server_own BOOLEAN NOT NULL DEFAULT false`);
  //  #5082 app_instructions — 앱 판 지시(ai.instructions)의 글. 앱 AI 실행이 접수 때 부른 사람(주소)의 판에서 읽어 작업 행과 함께 적고, 판이 받아
  //   하네스 시스템 지시로 싣는다(작업 폴더 지시는 읽지 않는다). 접수 때 정해지고 바뀌지 않는다 — 형식 재시도도 같은 글을 싣는다.
  //   ⚠ 코드는 이 칸을 COLS 에 넣지 않고 따로 읽는다 — 롤 창에서 칸이 아직 없을 때(agent-jobs/store.ts APP_INSTRUCTIONS_COL).
  await pool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS app_instructions TEXT`);
  //  mcp_only — 앱이 «라이블리 MCP 만» 으로 선언한 작업(ai.mcp_only). 판이 내장 도구를 끄고 앱 토큰의 MCP 만 싣는다(runner.claudeJobArgv).
  //   접수 때 정해지고 바뀌지 않는다 — 이어받기 · 형식 재시도도 같은 값. ⚠ 코드는 이 칸을 COLS 에 넣지 않고 따로 읽는다(agent-jobs/store.ts MCP_ONLY_COL).
  await pool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS mcp_only BOOLEAN NOT NULL DEFAULT false`);
  //  tool_allowlist — 앱이 그 작업의 에이전트가 쓸 라이블리 도구를 좁힌 목록(ai.tools · JSON 글 배열). 판이 뜰 때 작업 토큰의 도구 상한으로 싣는다
  //   (agent-jobs/service.onBoot → auth_token.tool_ceiling). NULL = 좁히지 않음.
  await pool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS tool_allowlist JSONB`);
  //  도구 호출 단계 — 판이 박동 · 결과에 싣는 최근 도구 호출(이름 · 입력 앞머리 · 시작 · 끝 · 오류 — agent-jobs/plan.ts AgentJobStep). 자기 작업 · 실행 보기가 준다.
  //   ⚠ 코드는 이 칸을 COLS 에 넣지 않고 따로 읽고 쓴다 — 롤 창에서 칸이 아직 없을 때(agent-jobs/store.ts STEPS_COL).
  await pool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS steps JSONB`);
  //  effort — 앱 AI 실행이 준 하네스 생각 깊이(`claude -p --effort` · agent-jobs/runner.EFFORT_LEVELS). 판이 하네스 인자로 싣는다(runner.claudeJobArgv).
  //   NULL = 하네스 기본. 접수 때 정해지고 바뀌지 않는다 — 이어받기 · 형식 재시도는 앞 작업의 값을 잇는다.
  //   ⚠ 코드는 이 칸을 COLS 에 넣지 않고 따로 읽는다 — 롤 창에서 칸이 아직 없을 때(agent-jobs/store.ts EFFORT_COL).
  await pool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS effort TEXT`);
  //  #5827 record_agent — 이 작업이 어느 에이전트의 실행인가(실행 행 org_app_ai_run.record_agent 와 같은 값). 판이 뜰 때 금지 도구를 그 에이전트 기준으로 빼고
  //   (v6/record/denied-tools.deniedToolsOfJob), 작업 토큰이 기록 도구를 부르면 그 에이전트로 적는다(capabilities/record-identity). 없으면 종전(앱 기준).
  await pool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS record_agent TEXT`);
  //  #6667 node_id — 도는 컴퓨터(노드). 없으면 이 배포의 실행 자리.
  await pool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS node_id TEXT`);
  //  #5101 transcript — API 키 작업의 하네스 대화 기록(gzip). API 키 작업은 이 작업만의 빈 설정 폴더에서 돌고 그 폴더는 끝나면 지워져, 그 대화를
  //   이어받는 작업(형식 재시도 · 앱의 이어받기)이 읽을 기록이 남지 않는다 — 판이 끝에 올리고 이어받는 작업의 첫 말이 돌려받는다(agent-jobs/plan.TRANSCRIPT_GZ_MAX).
  //   transcript_conv = 그 기록의 대화 id · transcript_bytes = 풀었을 때 크기. 보존은 정책 transcript_keep_days(지나면 비운다 · 행은 남는다).
  //   ⚠ 이 칸들도 COLS 에 넣지 않는다(agent-jobs/store.setAgentJobTranscript 머리말 — 롤 창).
  await pool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS transcript BYTEA`);
  await pool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS transcript_conv TEXT`);
  await pool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS transcript_bytes INT`);
  //  #5806 작업의 권한 상한 — 좁힌 토큰으로 시작한 작업만 적는다(agent-jobs/store.ts SCOPE_CEILING_COL · 롤 창에 COLS 밖).
  await pool.query(`ALTER TABLE org_agent_job ADD COLUMN IF NOT EXISTS scope_ceiling TEXT[]`);
  //  감시가 보는 것 — 열린 작업과, 끝났는데 아직 걷지 않은 작업만.
  await pool.query(`CREATE INDEX IF NOT EXISTS org_agent_job_open_idx ON org_agent_job(id) WHERE status IN ('queued','starting','running') OR reaped = false`);
  //  내 작업 · 그 앱의 작업 목록(최근 것부터).
  await pool.query(`CREATE INDEX IF NOT EXISTS org_agent_job_requester_idx ON org_agent_job(requester, id DESC)`);
  await pool.query(`CREATE INDEX IF NOT EXISTS org_agent_job_app_idx ON org_agent_job(app_id, id DESC) WHERE app_id IS NOT NULL`);
  //  #4828 보존 정리가 보는 것 — 걷기를 마친 작업을 끝난 때 순으로(agent-jobs/store.pruneAgentJobs).
  await pool.query(`CREATE INDEX IF NOT EXISTS org_agent_job_ended_idx ON org_agent_job(ended_at) WHERE reaped = true`);
}
