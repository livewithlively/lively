// org 스키마 조각 — runtime-config: org_runtime_config(런타임 정책 단일행). 기본형(테이블+단일행 시드)과
//  정책 노브 ALTER 연발(화이트리스트·정책 jsonb·토글)을 한 파일로 응집하되, 진입점은 둘로 나눈다 —
//  원 파일에서 두 구획이 mcp-tools 조각을 사이에 두고 떨어져 있었다(순서 보존).
// #1313 R19b: 구 단일 initOrgSchema(org/schema.ts, ~1,500줄)에서 **verbatim 이동**한 조각 — DDL·시드 SQL 무변경.
//  실행(await) 순서는 org/schema.ts 오케스트레이터가 소유한다(분할 전 시퀀스 그대로 — SCHEMA_SQL_LOG
//  스냅샷 diff 0 이 계약, scripts/schema-init.itest.mjs 헤더 참조). 블록을 옮기려면 그 증명을 다시 떠라.
import type { Pool } from "pg";

export async function initRuntimeConfigTable(pool: Pool): Promise<void> {
  // ── org_runtime_config — 런타임(훅) 설정 단일행: 훅 on/off · work-roots · writeback 너지 문구. ──
  // 멤버 머신에 materialize → ~/.lively/hooks-config.json + work-roots. 훅이 런타임에 읽음(fail-open).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS org_runtime_config(
      id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      hooks JSONB NOT NULL DEFAULT '{"session_preload":true,"work_flag":true,"stop_writeback_gate":true,"self_update":true}'::jsonb,
      writeback_notice TEXT,
      work_roots JSONB NOT NULL DEFAULT '[]'::jsonb,
      version INT NOT NULL DEFAULT 1,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_by TEXT);
    -- 기존 웍스에는 새로운 안내문을 소급하지 않는다. 처음 만들어지는 행부터 새 기본값을 쓴다.
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS use_run_guide BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE org_runtime_config ALTER COLUMN use_run_guide SET DEFAULT true;
    -- 새 웍스의 첫 설치와 그 재시도에만 쓴다. 설치된 앱마다 사용자가 고른 값은 org_app에 있다.
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS optional_apps_start_disabled BOOLEAN NOT NULL DEFAULT false;
    ALTER TABLE org_runtime_config ALTER COLUMN optional_apps_start_disabled SET DEFAULT true;
    INSERT INTO org_runtime_config(id) VALUES(1) ON CONFLICT DO NOTHING;
  `);
}

export async function initRuntimeConfigPolicyColumns(pool: Pool): Promise<void> {
  // ── org_runtime_config 확장: http_proxy 안전 화이트리스트(B15). 둘 다 기본 빈 배열(deny-all). ──
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS allowed_auth_envs JSONB NOT NULL DEFAULT '[]'::jsonb;
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS url_allowlist JSONB NOT NULL DEFAULT '[]'::jsonb;
  `);

  // ── org_runtime_config 확장(#1245): 온톨로지 가이드(제품 소유 섹션) 주입 토글. 기본 TRUE — 기존 org 무회귀. ──
  //  본문은 코드가 단일 출처(DB 섹션 행 무시)라 이 플래그는 '주입할지'만 정한다.
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS inject_ontology_guide BOOLEAN NOT NULL DEFAULT TRUE;
  `);

  // ── org_runtime_config 확장: db 소스가 참조 가능한 시크릿 env '이름' 화이트리스트(deny-all 기본). ──
  // 인프라 시크릿(DATABASE_URL·ITEMS_DATABASE_URL 등)을 UI 로 참조해 게이트웨이 자기 DB 를 탈취하는 권한상승 차단.
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS allowed_db_secret_refs JSONB NOT NULL DEFAULT '[]'::jsonb;
  `);

  // ── org_runtime_config 확장: db 데이터소스가 접속 가능한 host 화이트리스트(deny-all 기본). ──
  // 웹 등록 소스는 SSRF 가드로 사설/localhost 를 막는다(브라우저 임의입력 신뢰 불가). 운영자가 admin 으로 여기에
  //  명시한 host 만 사설/내부 DB(예: localhost 의 items)를 db 소스로 접속 허용 — 신뢰경계를 운영자에 고정.
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS allowed_db_hosts JSONB NOT NULL DEFAULT '[]'::jsonb;
  `);

  // ── org_runtime_config 확장(#746 T1): MCP 프록시가 접속 가능한 '내부(사설/localhost)' host 화이트리스트(deny-all 기본). ──
  // 프록시 대상 remote MCP 는 기본 공인 https 만 — 사설/메타데이터/loopback 은 SSRF 로 차단. 격리 VPC 내부 MCP 서버처럼
  //  정당한 사설 대상은 운영자가 admin 으로 여기에 명시한 host 만 예외 허용(allowed_db_hosts 와 동형 — 신뢰경계를 운영자에 고정).
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS allowed_internal_hosts JSONB NOT NULL DEFAULT '[]'::jsonb;
  `);

  // ── org_runtime_config 확장: write_tools — work-flag 가 '기록함(writeback)'으로 인정할 lively MCP 툴 목록. ──
  // 비면(기본 '[]') 훅 내장 v6 기본목록 사용(writeback_notice 와 동형 오버라이드). 온톨로지 변경 시 재배포 없이 웹에서 갱신.
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS write_tools JSONB NOT NULL DEFAULT '[]'::jsonb;
  `);

  // ── org_runtime_config 확장: pull_tools — work-flag 가 '외부 맥락을 끌어왔다'로 볼 MCP 툴 이름 **prefix** 목록(#906). ──
  // write_tools 와 달리 **비면 끔**(기본값이 곧 on): 노브 하나로 on/off + 범위를 함께 잡는다. 훅 내장 폴백 없음 —
  //  게이트웨이 불가 시 pull_tools 부재 → 넛지 안 함(fail-safe: 넛지는 못 하는 쪽이 안전).
  // 기본 'mcp__lively__ext__' = 라이블리 MCP 프록시 전 호출(읽기·쓰기).
  //  ⚠ prefix 매칭이다(substring 아님) — 'ext__' 로 두면 서버명이 'context__…' 인 MCP 가 오탐된다.
  //  ⚠ 현재 훅 matcher 가 mcp__lively__.* 라 **다른 서버 prefix 를 넣어도 훅이 그 호출을 못 본다**(구성원 자체설치 MCP
  //   커버는 후속 — matcher 를 이 목록에서 파생시키는 설계가 선행돼야 한다. 넓히기만 하면 모든 MCP 호출마다 훅이 스폰된다).
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS pull_tools JSONB NOT NULL DEFAULT '["mcp__lively__ext__"]'::jsonb;
  `);

  // ── org_runtime_config 확장: embedding_config — 벡터검색(#172) 추론 seam 설정. config-over-code(고객 모델 스왑). ──
  // 기본 {"provider":"off"} = 벡터 비활성(현행 grep/ILIKE 그대로). 켜면 OpenAI-compatible /v1/embeddings 로 임베딩.
  // 시크릿 금지: auth_env_ref 는 환경변수 '이름'만(키 값 아님 — org_db_source.auth_ref idiom). 정규화/해석은 src/v6/embedding-provider.ts.
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS embedding_config JSONB NOT NULL DEFAULT '{"provider":"off"}'::jsonb;
  `);

  // ── org_runtime_config 확장: storage_policy — 박스 저장소 정책(#813). 로그 보관 상한 · 디스크 임계치. ──
  // 기본 '{}' = 미설정 → env 시드(LOG_MAX_MB·DISK_WARN_PCT…) → 코드 기본값 순으로 해석(src/org/policies/storage-policy.ts).
  // **관리탭이 단일 창구**: 고객 박스는 우리가 SSH 로 못 들어가므로 .env 전용 정책은 사실상 아무도 못 바꾼다.
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS storage_policy JSONB NOT NULL DEFAULT '{}'::jsonb;
  `);

  // ── org_runtime_config 확장: call_log_policy — MCP 호출 감사로그 보관 정책(#1082). 보존일수. ──
  // 기존엔 mcp_call_log 가 **무기한** 쌓였다(schema 주석에 'prune 은 성장 시 추가' 로 예고만 되고 미구현).
  //  호출 로그엔 누가 언제 무엇을 했는지가 사람 단위로 남으므로, 보관기간 없는 축적은 개인정보 최소보관 원칙에 어긋난다.
  // 기본 '{}' = 미설정 → env 시드(MCP_CALL_LOG_RETENTION_DAYS) → 코드 기본값(90일) 순(src/org/policies/call-log-policy.ts).
  // **관리탭이 단일 창구**: 고객 박스는 SSH 로 못 들어가므로 .env 전용 정책은 사실상 아무도 못 바꾼다(storage_policy 와 동일 교리).
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS call_log_policy JSONB NOT NULL DEFAULT '{}'::jsonb;
  `);

  // ── org_runtime_config 확장: session_memory_policy — per-session cgroup 메모리 격리(#1059 D). 세션당 MemoryHigh/Max(MB). ──
  // 기본 '{}' = 미설정 → env 시드(LIVELY_SESSION_MEM_HIGH_MB·_MAX_MB) → 0/0(무제한, 무회귀) 순으로 해석
  //  (src/sessions/session-memory-policy.ts). claude 는 네이티브라 힙제한이 안 통해 cgroup 이 유일 수단 — box-cgspawn 이
  //  systemd-run --scope 로 세션을 이 상한의 scope 에 가둬 폭주 세션 하나만 OOM-kill 되고 박스는 생존(#1059 고객사 A 다운).
  // **관리탭이 단일 창구**: 고객 박스는 SSH 로 못 들어가므로 .env 전용 정책은 사실상 아무도 못 바꾼다(storage_policy 와 동일 교리).
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS session_memory_policy JSONB NOT NULL DEFAULT '{}'::jsonb;
  `);

  // ── org_runtime_config 확장: collect_session_policy — 수집 실행 세션 크기(#4213 T11). 상한·예약(MB). ──
  // 기본 '{}' = 미설정 → env 시드(LIVELY_COLLECT_MEM_MB·_REQUEST_MB) → 1,024/640 순(src/sessions/session-memory-policy.ts).
  //  session_memory_policy 와 칸을 가른다 — 컨트롤플레인이 그 칸을 프로비저닝마다 통째로 다시 쓴다.
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS collect_session_policy JSONB NOT NULL DEFAULT '{}'::jsonb;
  `);

  // ── org_runtime_config 확장: session_reclaim_policy — idle 세션 자동 회수(reaper) 정책(#1059 F). idle TTL(분). ──
  // 기본 '{}' = 미설정 → env 시드(LIVELY_SESSION_IDLE_TTL_MIN) → 0(회수 끔, 무회귀) 순으로 해석
  //  (src/sessions/session-reclaim-policy.ts). 켜면 그 시간 넘게 idle 인 세션을 reaper 가 회수하되 desired-state
  //  (org_session_state)를 보존해 restorable 로 남긴다(#1059 E lazy resume). admission control 대신 채택된 근본대책.
  // **관리탭이 단일 창구**: 고객 박스는 SSH 로 못 들어가므로 .env 전용 정책은 사실상 아무도 못 바꾼다(storage/session-memory 와 동일 교리).
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS session_reclaim_policy JSONB NOT NULL DEFAULT '{}'::jsonb;
  `);

  // ── org_runtime_config 확장: delegate_policy — 위탁 태스크 정책(#1101). 무출력 stall 상한(ms). ──
  // 기본 '{}' = 미설정 → env 시드(LIVELY_TASK_STALL_MS) → 300000(5분) 순으로 해석(src/org/policies/delegate-policy.ts).
  //  워커가 시작 후 그 시간 동안 stream.jsonl 에 한 바이트도 못 쓰면 스케줄러가 조기 종결하고 원인을 에러에 담는다
  //  (자격 부재로 claude -p 가 hang 하면 timeout_sec 1h 까지 무출력으로 매달렸다 — #1101 고객사 A 실측 32분).
  // **관리탭이 단일 창구**: 고객 박스는 SSH 로 못 들어가므로 .env 전용 정책은 사실상 아무도 못 바꾼다(storage/session-reclaim 과 동일 교리).
  //  정작 이 노브가 필요한 곳이 그 박스다 — 레포 준비가 느리면 늘리고, 배치 드레인은 줄여서 빨리 실패를 본다.
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS delegate_policy JSONB NOT NULL DEFAULT '{}'::jsonb;
  `);

  // ── org_runtime_config 확장: hook_relay_decisions — 러너가 PreToolUse 에서 하네스로 전파할 결정값(#892). ──
  // 기본 '["deny","ask","defer"]' = 제한적 결정만 전파. **'allow' 는 기본 제외**가 핵심: allow 는 멤버의 권한
  //  프롬프트(동의 UI)를 건너뛰므로, 관리자 훅이 조용히 그걸 없애는 걸 기본값으로 두지 않는다. 넓히려면 명시 opt-in.
  //  (관리자는 이미 멤버 머신에서 임의 코드를 실행할 수 있어 기술적 새 권한은 아니지만, 동의 표면은 별개 문제다.)
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS hook_relay_decisions JSONB NOT NULL DEFAULT '["deny","ask","defer"]'::jsonb;
  `);

  // ── org_runtime_config 확장: session_share — 세션이력 캡처 정책(#905 C1). 관리탭 ▸ 세션 공유 에서 조절. ──
  //  기본 '{}' → resolveSessionShare 가 기본값(enabled=false)으로 접는다. **켜기 전엔 아무 세션도 캡처 안 함**(롤아웃 안전).
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS session_share JSONB NOT NULL DEFAULT '{}'::jsonb;
  `);

  // ── org_runtime_config 확장: hook_grace_ms — 커스텀 훅 런너(run-custom)가 게이트웨이 미도달 시 최근 성공 캐시를
  //  얼마나 오래 쓸지(ms). **NULL = 무제한**(마지막 접속 기준 영구 실행 — #1008 기본). 양수 = 그 ms 경과 후 fail-CLOSED.
  //  종전엔 런너에 10분이 하드코딩돼 오프라인 10분 후 로컬-자족 커스텀 훅(스킬 라우터·spec-blind 품질게이트)까지 죽었다.
  //  이 컬럼을 관리탭 노브로 승격 — 기본을 무제한으로 둬 오프라인에도 마지막 설정대로 돌게 한다. content_hash 무결성
  //  검증은 캐시에도 적용되므로 무제한이어도 변조 훅 실행 위험은 없고, 회수의 실질(재접속 시 캐시 교체)은 그대로다.
  //  DEFAULT NULL 이라 기존/신규 조직 전부 마이그레이션만으로 무제한이 된다. 보안상 짧은 회수창이 필요한 조직만 값을 준다.
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS hook_grace_ms BIGINT DEFAULT NULL;
  `);

  // ── org_runtime_config 확장: embedding_backfill_paused — 자동 임베딩 백필 스윕 일시중지(#1060). ──
  //  자동 백필(부팅 30초·10분 주기·connector_sync 완료 후·쓰기 nudge)은 느린/CPU 임베딩 백엔드에서 게이트웨이 성능을
  //  갉아먹을 수 있는데 종전엔 멈출 창구가 없었다. 이 플래그가 true 면 runAutoBackfillSweep 이 즉시 return(4개 트리거 전부
  //  차단) + 실행 중 잡은 shouldStop 으로 협조적 중단. **DB 영속** — 재시작에도 유지되어 부팅 스윕이 이 상태를 존중한다
  //  (성능 때문에 껐는데 재부팅으로 되살아나면 안 된다). 기본 false=평소대로 자동 백필. 관리탭 ▸ 의미 검색 에서 사람이 토글.
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS embedding_backfill_paused BOOLEAN NOT NULL DEFAULT false;
    -- #5204 지식 조각 검색 되돌리기. 끄면 찾기 · 자동 소환이 문서 벡터로 돌아간다(조각 색인과 임베딩은 계속 돈다).
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS knowledge_chunk_search BOOLEAN NOT NULL DEFAULT true;
    -- 지식 연결 루프 스위치(키별 boolean). 키가 없으면 꺼짐 — 머지된 코드가 일일 반영으로 바로 배포되므로 켜는 시점은 조직이 정한다.
    --  l2_autoresolve: 관리기(mismatch·outdated)가 실행 끝에 열린 발견을 다시 판정해 성립하지 않으면 닫는다.
    --  l3_derive: 커밋 작업 기록의 변경 파일로 activity_touch 를 유도한다(activity/derive-touches.ts).
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS ontology_loops JSONB NOT NULL DEFAULT '{}'::jsonb;
    -- #5827 · #6666 에이전트(기본 에이전트 리브 · 목적과 결정의 기록 · 「에이전트」 앱) 스위치. 기본 켜짐 — 기존 기본값은 테넌트 컬럼이 준비된 뒤 migrateAgentRecordDefault 에서 바꾼다.
    --  꺼진 워크스페이스에는 기록 도구 · 주소 · 앱이 없다. 읽기 · 쓰기는 v6/record/enabled.ts 가 따로 한다(이 표의 긴 읽기 · 쓰기 문장에 끼우지 않는다).
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS agent_record BOOLEAN NOT NULL DEFAULT true;
    -- #5975 · #6805 「애자일」(계획 · 스크럼 · 회고) 스위치. 기본 켜짐 — 기존 기본값은 테넌트 컬럼이 준비된 뒤 migrateAgileDefault 에서 바꾼다.
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS agile BOOLEAN NOT NULL DEFAULT true;
    -- #6107 관리자 세션의 바로 확정 스위치. 기본 꺼짐 — 켜면 관리자의 대화 세션에서 «바로 확정»(apply)으로 낸 변경안이 판정함을 거치지 않고 반영된다.
    --  에이전트의 실행 · 에이전트로 일하는 세션은 이 스위치와 상관없이 판정을 받는다. 사람이 화면에서만 켠다. 읽기 · 쓰기는 v6/record/enabled.ts 가 따로 한다.
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS record_session_apply BOOLEAN NOT NULL DEFAULT false;
    -- #6283 암호 관리는 기본으로 켜진다. 기존 기본값은 테넌트 컬럼이 준비된 뒤 migrateVaultDefault 에서 바꾼다.
    --  꺼진 워크스페이스에는 주소 · 도구 · 앱이 없다(저장한 칸은 남는다). 읽기 · 쓰기는 vault/enabled.ts 가 따로 한다.
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS vault BOOLEAN NOT NULL DEFAULT true;
    -- #1291 맥락 유형별 공개범위 켜기/끄기. 키가 없으면 '켜짐'(현행 동작) — 새 축이 추가돼도 자동으로 켜진 채 시작한다.
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS visibility_axes JSONB NOT NULL DEFAULT '{}'::jsonb;
    -- #5598 새 프로젝트 공개 방식 — 'invite'(초대제: 만든 사람과 초대한 사람만) | 'open'(전체 공개: 초안만 닫혔다가 풀리면 전원).
    --  NULL = 아직 안 고름 = 초대제(v6/project-access.ts PROJECT_ACCESS_DEFAULT). 새 프로젝트의 기본값일 뿐, 있는 프로젝트는 안 바뀐다.
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS project_access TEXT;
    -- #6183 자동 소환 v2 설정 {mode: off|shadow|on, reader: auto|api_key|subscription|none}. NULL = 꺼짐(v6/recall-v2-config.ts RECALL_V2_DEFAULT).
    --  읽기 · 쓰기는 v6/recall-v2-config.ts 가 따로 한다(이 표의 긴 읽기 · 쓰기 문장에 끼우지 않는다 — 칸이 아직 없는 DB 에서 다른 설정이 깨지지 않게).
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS recall_v2 JSONB;
  `);

  // ── org_runtime_config 확장(#1454 S2~S5): 매니지드 표면 노브 4종 — 전부 기본값이 '기존 동작 완전 불변'이라
  //  셀프호스트 조직은 이 컬럼이 생겨도 아무 변화가 없다(매니지드 컨트롤플레인만 org_runtime_update 로 값을 준다).
  //   · ui_nav(S2): 상단 탭 게이팅. '{}' = 전부 노출(현행). {tabs:{context:false}} 처럼 **명시적 false 인 탭만** 숨김.
  //   · announcement(S3): 조직 공지 배너 {text, href?, tone?:'info'|'warn'}. NULL = 미표시(현행).
  //   · ui_profile(S4): 관리탭 프로파일 'full'(현행 전체) | 'personal'(개인 워크스페이스 — 조직 운영 섹션 숨김).
  //   · usage_url(S5): 상단바 '사용량' 칩 링크. NULL = 칩 미노출(현행).
  //  넷 다 whoami(me) 응답에 실려 프론트가 부팅 때 한 번에 받는다 — 별도 조회 왕복 없음(vis_axes 와 동형).
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS ui_nav JSONB NOT NULL DEFAULT '{}'::jsonb;

    -- ── oidc_config — 외부 IdP 웹 로그인(#1520) 설정. embedding_config 와 같은 seam(DB 우선, 비면 env 시드). ──
    --  왜 DB 인가: 고객 실박스가 SSM 전용이면 .env 편집이 비현실적이라 관리탭이 유일한 창구가 된다
    --   (secret-box.ts 머리주석의 컨벤션 확장과 같은 사정). 에어갭·자동화 배포는 종전대로 env 로 굽는다.
    --  ⚠ client_secret 은 **암호문(secret-box, gcm$…)만** 넣는다 — 평문 시크릿은 DB 에 두지 않는다.
    --   그래서 이 컬럼은 '시크릿 금지' 원칙의 예외가 아니다(암호문은 키 없이는 쓸모없다).
    --  {} = 미설정 → OIDC 는 env(OIDC_*)로만 켜지고, env 도 없으면 로컬 로그인만 남는다.
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS oidc_config JSONB NOT NULL DEFAULT '{}'::jsonb;
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS announcement JSONB;
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS ui_profile TEXT NOT NULL DEFAULT 'full';
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS usage_url TEXT;
    -- ── ui_mode(#1719): 기본 화면 셸 — 'v2'(새 1탭 셸: 사이드바·리브 대화·위젯·런치패드) | 'classic'(종전 탭 셸).
    --  기본값 'v2' (대표 결정 2026-08-27, 원준: **클래식이 기본이 되는 상황을 하나도 두지 않는다** — 클래식은
    --   제한적으로만 쓰는 화면이라 '고른 사람'에게만 간다. 2026-08-20 의 '클래식 기본' 결정을 뒤집는다).
    --   클래식 코드는 그대로 남아 ?embed=1 로 새 셸의 런치패드 '앱'으로 실린다. 사람별로는 브라우저 로컬 오버라이드(web/lib/state.ts uiMode)가 우선.
    --  ⚠ 새 워크스페이스의 저장값을 정하는 것은 이 DEFAULT 가 아니라 store/runtime-config.ts uiModeSafe 다
    --   (workspace_create → updateRuntimeConfig 의 INSERT 가 값을 **명시적으로** 싣는다). 여기 DEFAULT 는
    --   그 경로를 타지 않는 직접 INSERT 를 위한 이중 안전장치다 — 둘을 같은 값으로 유지할 것.
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS ui_mode TEXT NOT NULL DEFAULT 'v2';
    -- 클래식 시대 닫기(2026-08-27) — **컬럼 기본값이 아직 'classic' 인 DB 에서 딱 한 번** 돈다.
    --  2026-08-20 ~ 08-27 사이에 만들어진 워크스페이스는 아무도 고르지 않았는데 행 값이 'classic' 으로
    --  굳었다(그때의 컬럼 기본값 + uiModeSafe 폴백). 기본값만 바꾸면 그 행들은 영영 클래식으로 남아
    --  "클래식이 기본인 상황"이 그대로 살아 있게 된다 — 그래서 그 시대의 행을 함께 올린다.
    --  ⚠ 조건 없는 UPDATE 로 두면 안 된다: 그러면 관리탭 [화면] 에서 클래식을 **고른** 조직이
    --   게이트웨이 재시작마다 v2 로 되살아난다(org_node.shared 이관 선례와 같은 함정). 컬럼 기본값이
    --   'classic' 인 순간은 이 전환을 처음 태우는 부팅 단 한 번뿐이라, 그 순간을 걸쇠로 쓴다.
    --  ⚠ 이 문장은 소유자 role 로(바인딩 없는 스키마 자식 프로세스) 돌아 **전 워크스페이스의 행**을 덮는다.
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_attribute a
                   JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                  WHERE a.attrelid = 'org_runtime_config'::regclass AND a.attname = 'ui_mode'
                    AND pg_get_expr(d.adbin, d.adrelid) LIKE '%classic%') THEN
        UPDATE org_runtime_config SET ui_mode='v2' WHERE ui_mode='classic';
        ALTER TABLE org_runtime_config ALTER COLUMN ui_mode SET DEFAULT 'v2';
      END IF;
    END $$;
    -- ── workspace_kind(#1750): 이 워크스페이스(=이 게이트웨이)의 종류 — 'team'(여러 사람이 쓰는 팀 워크스페이스) |
    --   'personal'(한 사람의 개인 워크스페이스). 기본 'team' = 기존 셀프호스트 박스는 무설정으로 팀 워크스페이스가 된다
    --   (상민님 결정 2026-08-18: "기존 셀프호스팅 단일 워크스페이스는 팀 워크스페이스"). 매니지드는 컨트롤플레인이 가입 시 personal 로 push.
    --   개인 워크스페이스에서만 '팀으로 올리기(승격)' 흐름이 기본 동선이다 — 팀 워크스페이스에서도 링크·승격은 막지 않는다(멤버 단위).
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS workspace_kind TEXT NOT NULL DEFAULT 'team';
    -- workspace_hub_url(#1750): 계정의 워크스페이스 목록·만들기가 있는 허브(매니지드 = app.lvly.io/home). 좌상단 스위처가
    --   '다른 워크스페이스·새로 만들기'를 여기로 보낸다. null = 허브 없음(셀프호스트 기본 — 스위처엔 이 워크스페이스와 연결한 팀만).
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS workspace_hub_url TEXT;
    -- worker_policy(#1780 Stage B): 앱 worker 의 조직 단위 예산 — 동시 실행 수(조직·멤버)·선언 메모리 합·
    --   worker 1개의 CPU 사용률·수명 상한. 각 값 0 = 무제한(감시 끔). 빈 객체면 코드 기본값
    --   (수·메모리는 폭주만 잡을 넉넉한 상한, CPU·수명은 0=끔 — 켜지 않은 조직에서 멀쩡한 worker 를 죽이지 않는다).
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS worker_policy JSONB NOT NULL DEFAULT '{}'::jsonb;
    -- context_job_policy(#4012 T1 · #3994 D1): 맥락관리 잡(증류·분류·관리 등 LLM 잡)을 **누구 자격으로** 돌리나.
    --   { runner_member: "<멤버 id>" } 한 칸. 빈 객체 = 미설정 → 종전 동작(잡 params.requester > created_by).
    --   왜 워크스페이스 축인가: 사람이 안 보는 자리에서 도는 잡의 과금·귀속이 «누가 마지막으로 그 잡을 저장했나»
    --   (created_by)로 정해지면 안 된다(상민님 2026-09-16). 레인·잡의 명시 지정은 더 구체적이므로 여전히 이긴다.
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS context_job_policy JSONB NOT NULL DEFAULT '{}'::jsonb;
    -- writing_format: AI 가 저장하는 서술(지식)의 형식 — 제목 길이·첫 줄 결론·강조 예산·금지어·문체 등.
    --   빈 객체 = 제품 기본값(꺼짐). 조직이 바꾼 칸만 담는다 — 기본값을 여기 굳히면 제품 기본값 개선이 안 먹는다.
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS writing_format JSONB NOT NULL DEFAULT '{}'::jsonb;
  `);
  // ── org_runtime_config 확장(#4481 앱 v2-2): 앱 판 묶음 상한 — 판 하나 · 파일 하나 · 파일 수 · 워크스페이스 전체(MiB·개수).
  //  비면 '{}' = env LIVELY_APP_BUNDLE_POLICY → 코드 기본값(apps/app-bundle-policy.ts). 관리자 도구 app_bundle_limits 가 이 칸만 쓴다
  //  (상민 2026-10-15 «상한도 동적으로 수정 가능하게»).
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS app_bundle_policy JSONB NOT NULL DEFAULT '{}'::jsonb;
  `);
  // ── org_runtime_config 확장(#4484 앱 v2-5): 앱 서버 상한 — 함수 메모리·시간 · 빌드 시간·메모리 바닥 · 자동 멈춤 기준 · 로그 보관.
  //  비면 '{}' = env LIVELY_APP_SERVER_POLICY → 코드 기본값(apps/app-server-policy.ts). 관리자 도구 app_server_limits_set 이 이 칸만 쓴다.
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS app_server_policy JSONB NOT NULL DEFAULT '{}'::jsonb;
  `);
  // ── org_runtime_config 확장(#4213 T6 #4427): 구성원 AI 계정(Claude) 커넥터를 이 워크스페이스에서 쓰나. 기본 TRUE(상민 2026-10-16
  //  «허용이 기본» — 연결·수집 To-Be 의 기본 연결이 구성원 Claude 커넥터다). 끄면 세션 안내문이 «ext__ 만» 으로 바뀌고, 라이블리가
  //  띄우는 claude 세션에 claude.ai 커넥터를 싣지 않으며, 구성원 AI 계정 수집이 돌지 않는다. 관리자 도구 member_ai_connectors_policy_set 이
  //  이 칸만 쓴다(org/member-ai-connectors.ts — app_bundle_policy 와 같은 «한 칸 전용 입구» 규약).
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS allow_member_ai_connectors BOOLEAN NOT NULL DEFAULT TRUE;
  `);
  // ── org_runtime_config 확장(#5999 · 윤상민 2026-12-10 «B 방식»): 사람 없이 도는 작업(증류·분류·관리)을 구성원의 Claude **세션 로그인**으로
  //  돌려도 되나. 기본 TRUE — 자료 정리 승인(setup-token)이 없어도 세션 로그인이 있으면 그것으로 돈다(구성원은 AI 로그인 한 번).
  //  끄면 종전대로 자료 정리 승인이 있어야 돈다. 관리 도구 org_context_job_session_login_set 이 이 칸만 쓴다.
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS context_job_session_login BOOLEAN NOT NULL DEFAULT TRUE;
  `);
  // ── org_runtime_config 확장(#5999 결정 6): 외부 앱의 구성원 토큰 길을 워크스페이스가 정한다 — {앱 키: "app" | "token"}.
  //  비면 '{}' = 정하지 않음(앱마다 지금 쓸 수 있는 길 중 앞선 것 하나가 보인다). 관리 도구 org_connect_route_set 이 이 칸만 쓴다.
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS connect_route_pref JSONB NOT NULL DEFAULT '{}'::jsonb;
  `);
  // ── org_runtime_config 확장(#4490 앱 v2-11): 작업 컨테이너 상한 — 워크스페이스 동시 · 실행 계정당 동시 · 공용 시트당 동시(#5081) · 대기열 · 대기 상한 · 실행 시간 ·
  //  판 무응답 · 시작 상한. 비면 '{}' = env 시드 → 코드 기본값(org/policies/agent-job-policy.ts — 상민 2026-10-16 동시 2 · 대기 20 · 30분 ·
  //  15/60분 · 90초). 관리자 도구 agent_job_limits_set 이 이 칸만 쓴다(앱 판 상한과 같은 꼴).
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS agent_job_policy JSONB NOT NULL DEFAULT '{}'::jsonb;
  `);
  // ── org_runtime_config 확장(#4488 앱 v2-9): 앱 AI 실행 — 상한(app_ai_policy: 사람당 동시 · 앱당 빈도 · 워크스페이스 동시 · 단발 시간 ·
  //  출력 토큰 · 앱당 하루 토큰 — org/policies/ai-run-policy.ts) · 실행 계정(app_ai_account: 워크스페이스 기본 실행 계정 + 앱별·작업별 덮어쓰기 ·
  //  기본 모델 · 공용 시트 지정 service_seats(#5081) — ai-runs/plan.ts AiAccountSettings). 비면 '{}'. 관리 도구 app_ai_limits_set · app_ai_account_set ·
  //  app_ai_service_seat_set 이 이 두 칸만 쓴다(app_ai_account 는 읽고 고쳐 쓰기를 한 트랜잭션 · 행 잠금으로 — ai-runs/store.updateAiAccountRow).
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS app_ai_policy JSONB NOT NULL DEFAULT '{}'::jsonb;
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS app_ai_account JSONB NOT NULL DEFAULT '{}'::jsonb;
  `);
  // ── org_runtime_config 확장: record_scope_policy — 조직 기록 범위(#5016 후속). {scope: work_folders|anywhere, exclude_roots: [경로]}.
  //  허용 목록은 종전 work_roots 칸이 그대로 맡는다(설치 때 ~/.lively/work-roots 로도 나간다). 비면 '{}' = 작업 폴더에서만 · 제외 목록 없음
  //  (= 이 칸이 생기기 전 동작). 구성원은 컴퓨터마다 목록만 덮어쓴다(org_member.local_scope_pref) — 방식은 못 바꾼다.
  //  관리자 도구 org_record_scope_set 이 이 칸과 work_roots 만 쓴다(store/runtime-config.ts — «한 칸 전용 입구» 규약).
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS record_scope_policy JSONB NOT NULL DEFAULT '{}'::jsonb;
  `);
  // ── org_runtime_config 확장: 하네스 자산 저장 시 위험 패턴 차단(org/harness-asset-risk.ts). 기본 FALSE — 끈 동안엔 저장 응답에
  //  경고(risk_findings)만 싣는다. 관리자 도구 org_harness_asset_risk_policy_set 이 이 칸만 쓴다(«한 칸 전용 입구» 규약).
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS block_risky_harness_assets BOOLEAN NOT NULL DEFAULT FALSE;
  `);
  // ── org_runtime_config 확장(#5999 · 설계 #4930 D9): 구성원의 ChatGPT 계정에 연결된 앱으로 모으는 길의 출시 스위치.
  //  **NULL 허용 · 기본 NULL = 코드 기본값**(org/store/member-ai-connectors.ts CHATGPT_COLLECT_DEFAULT — 지금 거짓). 참·거짓은 그
  //  워크스페이스가 명시한 값이다. BOOLEAN NOT NULL DEFAULT FALSE 로 두지 않는 까닭: 새 워크스페이스 행이 그 값으로 생겨, 뒤에 코드
  //  기본값을 참으로 올려도 켜는 사람이 없는 워크스페이스가 남는다. 명시 거짓은 판이 바뀌어도 남는다(워크스페이스별 되돌리기).
  //  세터는 아직 없다(코드 기본값을 올리는 판에서 연다 — 먼저 열면 관리자가 미리 켠다). 읽기는 chatgptCollectEnabled 가 이 칸만.
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS personal_liv_member TEXT;
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS personal_liv_rule TEXT;
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS personal_liv_saved_rule TEXT;
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS personal_liv_channel TEXT;
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS personal_liv_scope_id UUID;
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS personal_liv_sources INT[] NOT NULL DEFAULT '{}';
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS personal_liv_added INT[] NOT NULL DEFAULT '{}';
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS personal_liv_source_provider TEXT;
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS personal_liv_provider TEXT;
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS personal_liv_cursor BIGINT NOT NULL DEFAULT 0;
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS personal_liv_checked TIMESTAMPTZ;
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS collect_chatgpt_enabled BOOLEAN;
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS collect_claude_direct BOOLEAN;
  `);
  // ── org_runtime_config 확장(#6584): 팀 랜딩 온보딩의 **진행 기록** — 어느 걸음까지 했나 · 첫 인사를 올렸나 · 끝났나(org/team-onboarding/state.ts).
  //  ⚠ 이 칸은 «이 워크스페이스가 그 온보딩 대상인가» 가 아니다 — 그 표시는 계정 서버가 쥐고 코어에는 저장하지 않는다(org/team-onboarding/flag.ts).
  //   이 칸을 누가 고쳐도 열리는 문은 없다(문은 늘 계정 서버의 표시를 다시 묻는다). 세터 도구 · REST 는 없고 온보딩 도구만 쓴다.
  //  NULL = 시작한 적 없음.
  await pool.query(`
    ALTER TABLE org_runtime_config ADD COLUMN IF NOT EXISTS team_onboarding JSONB;
  `);
}

/**
 * 꺼짐이 기본이던 스위치 하나를 켜짐으로 바꾼다. 이미 있던 워크스페이스도 켜되, 감사 이력에 관리자가 직접 끈 기록이 있는 곳은 그대로 둔다.
 *  기본값이 이미 켜짐이면(새 DB · 두 번째 부팅) 아무것도 하지 않는다 — 그 뒤에 끈 것을 다음 부팅이 되돌리지 않는다.
 */
async function turnOnByDefault(pool: Pool, column: "agent_record" | "agile" | "vault"): Promise<void> {
  await pool.query(`
    DO $$ BEGIN
      -- 스키마 초기화가 겹쳐도 기본값 판정과 이전이 한 번에 끝나야 한다.
      LOCK TABLE org_runtime_config IN ACCESS EXCLUSIVE MODE;
      IF EXISTS (SELECT 1 FROM pg_attribute a
                   JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
                  WHERE a.attrelid = 'org_runtime_config'::regclass AND a.attname = '${column}'
                    AND pg_get_expr(d.adbin, d.adrelid) = 'false') THEN
        UPDATE org_runtime_config AS config SET ${column} = true
         WHERE config.${column} = false
           AND NOT EXISTS (SELECT 1 FROM org_content_audit AS audit
                            WHERE audit.tenant_id = config.tenant_id
                              AND audit.entity = 'org_runtime_config' AND audit.entity_key = '1' AND audit.op = 'update'
                              AND audit.after->'${column}' = 'false'::jsonb);
        ALTER TABLE org_runtime_config ALTER COLUMN ${column} SET DEFAULT true;
      END IF;
    END $$;
  `);
}
/** 에이전트를 모든 워크스페이스에 켠다(#6666 · 대표 결정 2026-12-21). */
export const migrateAgentRecordDefault = (pool: Pool): Promise<void> => turnOnByDefault(pool, "agent_record");
/** 「애자일」 을 기본 앱으로 켠다(#6805 · 대표 결정 2026-12-24). 에이전트를 끈 워크스페이스에서는 이 값과 상관없이 보이지 않는다(v6/record/enabled.agileEnabled). */
export const migrateAgileDefault = (pool: Pool): Promise<void> => turnOnByDefault(pool, "agile");
/** 암호 관리를 켠다(#6283). */
export const migrateVaultDefault = (pool: Pool): Promise<void> => turnOnByDefault(pool, "vault");
