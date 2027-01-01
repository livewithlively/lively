// v6 스키마 조각 — knowledge: 지식 본체와 그 정션. knowledge(구 knowledge_unit 대체)·knowledge_revision(#783
//  수정 검토 큐)·#335 항상-주입 섹션 시드·knowledge_category(단일-home 정션)·knowledge_publication(#976 발행
//  표식)·feed_target+category_feed(#976 아웃바운드 라우팅).
// #1313 R19c: 구 단일 initV6Schema(v6/schema.ts, ~1,270줄)에서 **verbatim 이동**한 조각 — DDL·시드 SQL 무변경.
//  실행(await) 순서는 v6/schema.ts 오케스트레이터가 소유한다(분할 전 시퀀스 그대로 — SCHEMA_SQL_LOG
//  스냅샷 diff 0 이 계약, scripts/schema-init.itest.mjs 헤더 참조). 블록을 옮기려면 그 증명을 다시 떠라.
import type { Pool } from "pg";
import { ensureCheck, redefineCheck } from "../../org/schema/ddl-util.js";
import { TENANT_DEFAULT_EXPR } from "../../db/tenant-column.js";

export async function initV6Knowledge(pool: Pool): Promise<void> {
  // ── 3) knowledge — 구 knowledge_unit 대체. kind(R/K/H/W) **폐기**(직교축으로 분리). ──
  //  injection=always(구 kind=R 규칙·페르소나 — 항상 주입, materialize 의 급소) | recalled(검색 소환).
  //  provenance=authored(저작) | observed(외부 미러 — 구 confidence='observed'). confidence 는 저작신뢰로 유지.
  //  외부좌표/스레드/원본보존 컬럼은 구 knowledge_unit 동형(커넥터 미러 흡수) — 구 테이블은 v6 드랍됨.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS knowledge(
      name TEXT PRIMARY KEY,
      title TEXT,
      body_md TEXT NOT NULL DEFAULT '',
      injection TEXT NOT NULL DEFAULT 'recalled',
      provenance TEXT NOT NULL DEFAULT 'authored',
      lifecycle TEXT NOT NULL DEFAULT 'active',
      supersedes TEXT,
      confidence TEXT NOT NULL DEFAULT 'human',
      source TEXT NOT NULL DEFAULT 'authored',
      external_system TEXT, external_instance TEXT, external_id TEXT, external_url TEXT,
      sync_state JSONB NOT NULL DEFAULT '{}'::jsonb,
      occurred_at TIMESTAMPTZ, last_synced_at TIMESTAMPTZ, as_of TIMESTAMPTZ,
      parent_external_id TEXT, parent_name TEXT,
      fields JSONB NOT NULL DEFAULT '{}'::jsonb,
      raw JSONB,
      summary TEXT,
      author TEXT, source_ref TEXT,
      sort INT NOT NULL DEFAULT 0, version INT NOT NULL DEFAULT 1,
      is_wiki BOOLEAN NOT NULL DEFAULT false,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_by TEXT);
    ${ensureCheck("knowledge", {
      knowledge_injection_chk: "injection IN ('always','recalled')",
      knowledge_provenance_chk: "provenance IN ('authored','observed')",
      knowledge_confidence_chk: "confidence IN ('ai','rule','human','observed')",
    })}
    -- lifecycle 단순화(2026-06-23): rejected 폐기 — 제거는 삭제(휴지통, 복원가능)로 통일. 가역 숨김(반려) 개념 삭제.
    --  기존 rejected 행은 active 복귀(비파괴). 제약은 redefine 이라 DROP+ADD(멱등). superseded 는 버전 교체 축이라 유지.
    -- archived 추가(2026-07-04 #551): 외부 미러의 원본 아카이브/휴지통/삭제 전파 자리 — 하드삭제 대신 보존(기본 목록에선 lifecycle='active' 필터로 숨음).
    -- pending 추가(2026-07-07 #638): 자동 인입(distill/mirror)이 인입정책상 human-confirm 대상일 때의 '검토 대기' 격리 상태.
    --  목록·검색·grep·벡터·similar·recall·always주입이 이미 lifecycle='active' 필터라 pending 은 자동 격리(라이브 노출 0). 승인=set_lifecycle(active).
    --  rejected(가역 숨김, 2026-06-23 폐기)와 성격 다름 — 그건 '판정 후 숨김', pending 은 '판정 전 대기'.
    UPDATE knowledge SET lifecycle='active' WHERE lifecycle='rejected';
    ${redefineCheck("knowledge", "knowledge_lifecycle_chk", "lifecycle IN ('active','pending','superseded','archived')")}
    -- WIKI 핀(2026-06-23): is_wiki=true 인 지식의 제목+메타만 가이드 위키섹션으로 항상-주입(본문 제외, 인덱스).
    --  injection(always/recalled)과 직교 — recalled 지식이되 인덱스엔 핀. 멱등 ADD COLUMN(기존 테이블 보강).
    ALTER TABLE knowledge ADD COLUMN IF NOT EXISTS is_wiki BOOLEAN NOT NULL DEFAULT false;
    -- 검색 제외(#5169 · 이슈 #1619): searchable=false 인 지식은 이름(knowledge_get)·목록·트리·링크로만 읽히고
    --  검색(grep·하이브리드·유사·추천)·자동 소환·임베딩에서 빠진다(사람 화면의 글자 찾기만 표시를 달고 남긴다). 앱이 DB 에서 그려 올리는 재집계 문서·색인처럼
    --  같은 사실이 검색용 문서에 이미 있는 것이 대상이다. lifecycle(살아 있나)·injection(항상 주입)과 직교.
    --  기본 true 라 기존 행은 그대로다(값 없는 ADD — 재작성 없음).
    ALTER TABLE knowledge ADD COLUMN IF NOT EXISTS searchable BOOLEAN NOT NULL DEFAULT true;
    -- superseded_by: 대체된(superseded) 옛 지식이 가리키는 후속 지식의 name. 후속 쪽 supersedes 는 한 칸이라 후속 하나가
    --  옛 지식 여럿을 대체하는 경우를 못 담는다 — 옛 지식 쪽에 두면 N→1 이 그대로 된다. lifecycle='superseded' 일 때만 뜻이 있다.
    --  «superseded 면 후속이 있다» 는 CHECK 가 아니라 앱 검증(setKnowledgeLifecycle)이다 — 무중단 배포 중 아직 도는 옛 버전은
    --  후속 없이 superseded 로 바꾸는데, CHECK 면 그 UPDATE 가 23514 로 죽는다. FK 도 두지 않는다(supersedes 와 같은 소프트 참조) —
    --  후속을 지우는 길은 deleteKnowledge 가 막는다. 값 없는 ADD 라 재작성 없음.
    ALTER TABLE knowledge ADD COLUMN IF NOT EXISTS superseded_by TEXT;
    CREATE INDEX IF NOT EXISTS knowledge_superseded_by_idx ON knowledge(superseded_by) WHERE superseded_by IS NOT NULL;
    -- type(2026-06-30 #290): page-type facet — 엔터프라이즈 표준 합성(DITA Concept/Reference + Diátaxis How-to/Explanation + ADR Decision + LLM위키 Entity).
    --  6종: decision|concept|how-to|reference|research|entity. NULL 허용(미분류). 옛 kind(R/K/H/W)는 폐기 — 무관. 비파괴 ADD COLUMN.
    ALTER TABLE knowledge ADD COLUMN IF NOT EXISTS type TEXT;
    ${ensureCheck("knowledge", { knowledge_type_chk: "type IS NULL OR type IN ('decision','concept','how-to','reference','research','entity')" })}
    CREATE INDEX IF NOT EXISTS knowledge_type_idx ON knowledge(type) WHERE type IS NOT NULL;
    -- created_at(2026-06-30 #290): 최초 작성 시점. 비파괴 ADD COLUMN(NULL) → 기존 행은 updated_at 으로 1회 백필(WHERE NULL, 멱등) → 이후 DEFAULT now().
    --  주의: 백필값은 '마지막 갱신' 기준 근사(편집된 지식은 실제 생성보다 늦을 수 있음 — 더 정확한 출처가 없음). 신규 INSERT 는 DEFAULT now(), ON CONFLICT 갱신은 created_at 미변경(보존).
    ALTER TABLE knowledge ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ;
    UPDATE knowledge SET created_at = updated_at WHERE created_at IS NULL;
    ALTER TABLE knowledge ALTER COLUMN created_at SET DEFAULT now();
    -- body_updated_at: 본문(body_md)이 마지막으로 바뀐 시각. updated_at 은 제목·분류·속성·렌더링 갱신에도 오르므로
    --  «근거가 바뀌었는데 본문은 그대로» 를 재는 관리기(outdated)가 본문 수정과 메타 수정을 가르지 못했다.
    --  앱 코드가 아니라 트리거로 채운다 — 본문을 쓰는 길이 upsert 말고도 미러·세션 되돌리기·섹션·시드로 여럿이고,
    --  무중단 배포 중 아직 도는 옛 버전은 이 칸을 모른다. 기존 행은 아래 별도 쿼리가 updated_at 으로 채운다(읽는 쪽은 COALESCE(body_updated_at, updated_at)).
    --  INSERT 는 값이 없을 때만 now() — 가져오기·되살리기가 실은 값을 덮지 않는다. 트리거는 CREATE TRIGGER 에 IF NOT EXISTS 가 없어
    --  pg_trigger 로 있는지 보고 만든다(db-access.ts 와 같은 멱등 방식).
    ALTER TABLE knowledge ADD COLUMN IF NOT EXISTS body_updated_at TIMESTAMPTZ;
    CREATE OR REPLACE FUNCTION knowledge_touch_body_updated_at() RETURNS trigger AS $fn$
      BEGIN
        IF TG_OP = 'INSERT' THEN
          IF NEW.body_updated_at IS NULL THEN NEW.body_updated_at := now(); END IF;
        ELSIF NEW.body_md IS DISTINCT FROM OLD.body_md THEN
          NEW.body_updated_at := now();
        END IF;
        RETURN NEW;
      END
    $fn$ LANGUAGE plpgsql;
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname='knowledge_body_updated_at_trg' AND tgrelid='knowledge'::regclass) THEN
        CREATE TRIGGER knowledge_body_updated_at_trg BEFORE INSERT OR UPDATE OF body_md ON knowledge
          FOR EACH ROW EXECUTE FUNCTION knowledge_touch_body_updated_at();
      END IF;
    END $$;
    -- sync_state(#4059): 수집기 표식(seen_by)·비게 된 시각(unclaimed_since) — 노션 전체 점검 스윕이 자기 몫만 정리하는 근거.
    --  위 CREATE 에 원래 있던 칸이지만, 그 줄이 들어가기 전에 만든 DB 에선 미러 쓰기가 통째로 실패하므로 멱등 보강(값 없는 추가 = 재작성 없음).
    ALTER TABLE knowledge ADD COLUMN IF NOT EXISTS sync_state JSONB NOT NULL DEFAULT '{}'::jsonb;
    CREATE UNIQUE INDEX IF NOT EXISTS knowledge_external_uidx ON knowledge(external_system, external_instance, external_id) WHERE external_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS knowledge_injection_idx ON knowledge(injection);
    CREATE INDEX IF NOT EXISTS knowledge_wiki_idx ON knowledge(is_wiki) WHERE is_wiki;
    CREATE INDEX IF NOT EXISTS knowledge_unsearchable_idx ON knowledge(name) WHERE NOT searchable;
    CREATE INDEX IF NOT EXISTS knowledge_provenance_idx ON knowledge(provenance);
    CREATE INDEX IF NOT EXISTS knowledge_lifecycle_idx ON knowledge(lifecycle);
    CREATE INDEX IF NOT EXISTS knowledge_parent_idx ON knowledge(parent_name);
  `);
  //  #5827 4단계 — 지식의 주인 에이전트(주입 대상만 가른다 — 읽기 · 쓰기 권한 · 공개범위는 바꾸지 않는다). 에이전트의 작업 · 에이전트를 붙인 세션이
  //   새로 만든 지식에 적는다. 그 에이전트가 붙은 세션 · 그 에이전트의 실행에 «내 기억» 으로 실린다.
  await pool.query(`ALTER TABLE knowledge ADD COLUMN IF NOT EXISTS owner_agent TEXT;`);
  //  body_updated_at 백필은 위 블록과 떼어 둔다 — 한 번에 보내는 여러 문장은 한 트랜잭션이라, 같이 두면 ALTER 의 배타 잠금을 쥔 채
  //   전 행 UPDATE 를 돈다. 트리거가 새 행·본문 변경을 채우므로 두 번째 부팅부터는 바꿀 행이 없다(WHERE 가 NULL 만 본다).
  await pool.query(`UPDATE knowledge SET body_updated_at = updated_at WHERE body_updated_at IS NULL`);

  // ── knowledge_lex_doc · knowledge_lex_posting — 지식 낱말 색인(BM25 · #5201). 언제든 knowledge 에서 다시 만들 수 있는 파생 표다. ──
  //  규칙은 v6/knowledge-lex.ts, 쓰기는 v6/knowledge-lex-store.ts(정비 스윕 · 저장 뒤 그 문서)가 맡는다. 활성 · 검색 대상 지식만 들어간다.
  //  doc_id 를 쓰는 까닭 — 지식 이름을 낱말 행마다 두면 표와 인덱스가 곱절이 된다(문서 2,760개에 낱말 행 189만).
  //  ⚠ tenant_id 를 표에 직접 적는 까닭 — 자동으로 붙이면 기본키가 (term, doc_id) 로 남아, 공용 DB 에서 낱말 하나를 찾을 때 모든 워크스페이스의 행을 훑는다.
  //   INCLUDE(tf) 는 인덱스만 읽고 끝내기 위해서다. 외래키는 두지 않는다 — 낱말 행 수만큼 검사가 붙고, 이 표는 지우고 다시 만들어도 된다.
  //  source_updated_at = 색인할 때의 knowledge.updated_at. 스윕은 이 값으로 밀린 문서를 가른다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS knowledge_lex_doc(
      tenant_id uuid NOT NULL DEFAULT ${TENANT_DEFAULT_EXPR},
      id BIGSERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      doc_len INT NOT NULL,
      content_hash TEXT NOT NULL,
      rules_version INT NOT NULL DEFAULT 1,
      source_updated_at TIMESTAMPTZ NOT NULL,
      UNIQUE (tenant_id, name));
    CREATE TABLE IF NOT EXISTS knowledge_lex_posting(
      tenant_id uuid NOT NULL DEFAULT ${TENANT_DEFAULT_EXPR},
      term TEXT NOT NULL,
      doc_id BIGINT NOT NULL,
      tf INT NOT NULL,
      PRIMARY KEY (tenant_id, term, doc_id) INCLUDE (tf));
    CREATE INDEX IF NOT EXISTS knowledge_lex_posting_doc_idx ON knowledge_lex_posting(doc_id);
    ALTER TABLE knowledge_lex_doc ADD COLUMN IF NOT EXISTS chunk_key TEXT;   -- 조각을 맞춘 글과 규칙의 판(content_hash:판, #5203) — 비어 있으면 아직 안 나눈 문서

    -- knowledge_chunk — 지식의 절 조각과 그 벡터(#5203). 규칙은 v6/knowledge-chunk.ts, 맞추는 것은 v6/knowledge-lex-store.ts 다. 벡터 칸은 ui-vis 의 임베딩 스키마 보장이 붙인다.
    --  이름 + 순서로 유일하게 묶지 않는다 — 조각이 앞뒤로 밀릴 때 같은 문서 안에서 순서를 맞바꾼다(문서별 잠금이 동시 쓰기를 막는다).
    CREATE TABLE IF NOT EXISTS knowledge_chunk(
      tenant_id uuid NOT NULL DEFAULT ${TENANT_DEFAULT_EXPR},
      id BIGSERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      seq INT NOT NULL,
      start_line INT NOT NULL,
      path TEXT NOT NULL DEFAULT '',
      prefix TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      text_hash TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS knowledge_chunk_doc_idx ON knowledge_chunk(tenant_id, name);
  `);

  // ── knowledge_search_log — 에이전트 · 세션의 지식 찾기 기록(#5201). 무엇을 찾았고 무엇이 나왔고 무엇을 열었나. ──
  //  서버에 이 기록이 없어 지금까지는 맥 한 대의 세션 파일로만 검색 품질을 쟀다. 사람 화면 ⌘K 는 search_log 가 따로 있다 — 그쪽은 «한 번의 찾기에
  //  한 줄» 이고 이쪽은 «호출 한 번에 한 줄» 이다. 쓰는 곳은 v6/knowledge-search-log-store.ts. 보존 기간이 지난 줄은 session-log-reap 박자로 지운다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS knowledge_search_log(
      id BIGSERIAL PRIMARY KEY,
      ts TIMESTAMPTZ NOT NULL DEFAULT now(),
      member TEXT,
      session_id TEXT,
      tool TEXT NOT NULL,      -- 'search' · 'grep' · 'similar' · 'recall' · 'get'
      route TEXT,              -- 어떤 길로 찾았나 — v6/knowledge-search.ts KnowledgeSearchRoute · similar 는 'vector' · recall 은 'chunk' 또는 'vector'
      q TEXT,                  -- 검색어(200자까지). get 은 비어 있다
      names TEXT[],            -- 돌려준 지식 앞 10건(get 은 연 지식 1건)
      n INT,                   -- 돌려준 건수
      ms INT);
    ALTER TABLE knowledge_search_log ADD COLUMN IF NOT EXISTS versions INT[];
    CREATE INDEX IF NOT EXISTS knowledge_search_log_member_idx ON knowledge_search_log(member,ts DESC) WHERE session_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS knowledge_search_log_ts_idx ON knowledge_search_log(ts);
    CREATE INDEX IF NOT EXISTS knowledge_search_log_session_idx ON knowledge_search_log(session_id, ts) WHERE session_id IS NOT NULL;
  `);

  // ── knowledge_recall_log — 자동 소환 v2 의 회수 기록(#6183). 한 요청에 한 줄 — 무엇을 후보로 건졌고, 읽는 모델이 몇 점을 줬고, 무엇을 골라 언제 넣었나. ──
  //  쓰는 곳은 v6/recall-v2-store.ts. 프롬프트 원문 · 대화는 남기지 않는다(knowledge_search_log 와 같은 원칙) — 이름 · 점수 · 시간만 있으면 잰다.
  //  «넣은 뒤 열었나» 는 같은 session_id 의 knowledge_search_log(tool='get') 줄과 이어 잰다. 보존 기간이 지난 줄은 session-log-reap 박자로 지운다.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS knowledge_recall_log(
      id BIGSERIAL PRIMARY KEY,
      ts TIMESTAMPTZ NOT NULL DEFAULT now(),
      member TEXT,
      session_id TEXT,
      mode TEXT NOT NULL,          -- 'shadow'(지금 소환을 넣고 v2 는 기록만) · 'on'(v2 를 넣는다)
      status TEXT NOT NULL,        -- 'pending' · 'done' · 'failed'
      v1_names TEXT[],             -- 같은 요청에 지금 소환이 넣은(shadow) · 넣었을(on — 뒤에서 계산만) 것 — 견주기용
      cands JSONB,                 -- 첫 단계 후보(순서 = 첫 단계 순위) [{name, chunk_id, score, vec, bm25}]
      pieces SMALLINT,             -- 요청 조각 수
      stage1_ms INT,
      stage1_note TEXT,            -- 첫 단계가 덜 선 사유(낱말 채널 실패 등) — 실험의 성적은 두 채널을 전제로 쟀다
      reader TEXT,                 -- 'api_key' · 'subscription' · 'none'
      reader_status TEXT,          -- 'ok' · 'failed' · 'skipped'
      reader_error TEXT,
      reader_ms INT,
      reader_usage JSONB,          -- {input_tokens, output_tokens}
      scores SMALLINT[],           -- 읽는 모델 점수(cands 순서)
      picked TEXT[],               -- v2 가 고른 것
      done_at TIMESTAMPTZ,
      delivered TEXT[],            -- on: 실제로 넣은 것(이 대화에 이미 넣은 것은 훅이 뺀다)
      delivered_at TIMESTAMPTZ);
    CREATE INDEX IF NOT EXISTS knowledge_recall_log_ts_idx ON knowledge_recall_log(ts);
    CREATE INDEX IF NOT EXISTS knowledge_recall_log_session_idx ON knowledge_recall_log(session_id, ts) WHERE session_id IS NOT NULL;
    -- 두 단계 전달(#6183, 2026-12-14): on 은 요청 즉시 첫 단계 상위 2건을 넣고, 읽는 모델이 고른 나머지는 첫 도구 결과 뒤나 턴 끝에 넣는다.
    ALTER TABLE knowledge_recall_log ADD COLUMN IF NOT EXISTS delivered_versions INT[];
    CREATE INDEX IF NOT EXISTS knowledge_recall_log_member_idx ON knowledge_recall_log(member,ts DESC) WHERE session_id IS NOT NULL;
    ALTER TABLE knowledge_recall_log ADD COLUMN IF NOT EXISTS immediate TEXT[];      -- on: 요청 즉시 넣은 것(첫 단계 상위 2건)
    ALTER TABLE knowledge_recall_log ADD COLUMN IF NOT EXISTS delivered_via TEXT;    -- on: 나중 전달 자리 — 'tool'(도구 결과 뒤) · 'stop'(턴 끝)
    -- 세 방식 나란히 기록(#6183, 2026-12-14): 방식마다 고른 것 · 시간 · 사용량 {v1, haiku, decision} · 표본 판정(Sonnet) 점수 {model, scores:{이름: 0~100}}.
    ALTER TABLE knowledge_recall_log ADD COLUMN IF NOT EXISTS arms JSONB;
    ALTER TABLE knowledge_recall_log ADD COLUMN IF NOT EXISTS judge JSONB;
    -- AI 크레딧(#6493): 이 회상이 쓴 크레딧 — 라이블리 AI(매니지드 «우리 키»)로 골라 넣은 회상이면 1, 아니면 비운다.
    --  이 칸의 KST 날짜별 합이 계정 서버로 가는 장부다(capabilities/delivery/ai-credit.ts). 칸을 더한 뒤의 회상만 센다(소급하지 않는다).
    ALTER TABLE knowledge_recall_log ADD COLUMN IF NOT EXISTS ai_credits SMALLINT;
  `);

  // ── knowledge_revision — 지식 '수정' 검토 큐(#783). 신규 지식은 lifecycle='pending' 으로 격리되지만, ──
  //  기존 active 지식의 수정은 그렇게 못 한다(pending 으로 내리면 이미 승인된 라이브 지식이 검색·주입에서 사라진다).
  //  그래서 수정은 본문과 분리된 이 테이블로 검토한다 — 인입정책 action_update(org_ingest_policy)가 mode 를 정한다:
  //   · mode='staged'  (action_update=stage)  = 본문 **미반영**. 승인해야 knowledge.body_md 에 적용(라이브는 옛 승인본 유지).
  //   · mode='applied' (action_update=review) = 본문 **이미 반영**(라이브 유지). 사람은 사후에 diff 를 보고 확인(ack) 또는 되돌리기(revert).
  //  base_* = 수정 전 스냅샷(diff 기준 + applied 되돌리기 원본), new_* = 에이전트가 제안/적용한 내용.
  //  coalesce: (name) 당 pending 1행 — 에이전트가 같은 지식을 5번 저장해도 큐는 1건(base 는 최초 것 보존, new 는 최신 갱신)
  //   → 큐 홍수 방지. 승인/반려로 pending 이 비워지면 다음 수정이 새 행을 연다.
  //  FK 없음(지식이 삭제돼도 검토 이력 보존 — org_content_audit 와 같은 원칙).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS knowledge_revision(
      id BIGSERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      mode TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      base_version INT,
      base_title TEXT,
      base_body_md TEXT,
      base_confidence TEXT,
      new_title TEXT,
      new_body_md TEXT NOT NULL,
      new_summary TEXT,
      new_type TEXT,
      proposed_by TEXT,
      actor_kind TEXT,
      agent TEXT,
      rule_id BIGINT,
      note TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      reviewed_by TEXT,
      reviewed_at TIMESTAMPTZ,
      edits INT NOT NULL DEFAULT 1);
    ${ensureCheck("knowledge_revision", {
      knowledge_revision_mode_chk: "mode IN ('staged','applied')",
      knowledge_revision_status_chk: "status IN ('pending','approved','rejected')",
    })}
    CREATE UNIQUE INDEX IF NOT EXISTS knowledge_revision_pending_uq ON knowledge_revision(name) WHERE status='pending';
    CREATE INDEX IF NOT EXISTS knowledge_revision_status_idx ON knowledge_revision(status, updated_at DESC);
  `);

  // (#335) 항상-주입 섹션 N개화 — 정렬 시드 + 팀블록 위치 보존. 1회성: 두 기본 섹션이 모두 pristine(sort=0)일 때만 실행
  //  → 한 번 정렬(0,1)되면 조건 거짓이라 재실행 안 됨(관리자 재정렬·${team} 제거를 덮어쓰지 않음).
  await pool.query(`
    DO $$
    BEGIN
      IF (SELECT COUNT(*) FROM knowledge
            WHERE injection='always' AND lifecycle='active'
              AND name IN ('org-defaults','context-ontology-guide') AND sort=0) = 2 THEN
        UPDATE knowledge SET sort=0 WHERE name='org-defaults' AND injection='always';
        UPDATE knowledge SET sort=1 WHERE name='context-ontology-guide' AND injection='always';
        -- 팀블록 위치 보존 — 이전 조립은 org-defaults 직후 team 블록. org-defaults 말미에 \${team} 플레이스홀더로 시드(1회).
        UPDATE knowledge SET body_md = body_md || E'\n\n\${team}'
          WHERE name='org-defaults' AND injection='always' AND lifecycle='active' AND body_md NOT LIKE '%\${team}%';
      END IF;
    END $$;
  `);

  // ── 4) knowledge_category — 지식↔카테고리 정션(구 knowledge_unit_domain). #290 knowledge_category_single_uq 로 지식당 단일-home(0/1). 진짜 FK(같은 DB). ──
  //  빈 정션 = '카테고리 없음(general)' 허용(센티넬 행 회피). state/mapped_by enum 은 구 조인과 동일.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS knowledge_category(
      name TEXT NOT NULL REFERENCES knowledge(name) ON DELETE CASCADE,
      category_id INT NOT NULL REFERENCES category(id) ON DELETE CASCADE,
      mapped_by TEXT NOT NULL DEFAULT 'rule',
      confidence REAL,
      state TEXT NOT NULL DEFAULT 'proposed',
      evidence TEXT,
      created_at TIMESTAMPTZ DEFAULT now(),
      PRIMARY KEY(name, category_id));
    ${ensureCheck("knowledge_category", {
      knowledge_category_state_chk: "state IN ('proposed','confirmed','rejected')",
      knowledge_category_mappedby_chk: "mapped_by IN ('rule','llm','manual','declared')",
    })}
    CREATE INDEX IF NOT EXISTS knowledge_category_cat_idx ON knowledge_category(category_id);
    CREATE INDEX IF NOT EXISTS knowledge_category_state_idx ON knowledge_category(state);
  `);

  // ── 4b) knowledge_publication — 지식→외부 피드 발행표식(#976/#984). authored 지식을 외부 피드(노션 등)에 투영한 좌표. ──
  //  ⚠ external_*(인바운드 미러 좌표)와 **직교** — 여기 좌표는 '우리가 낸 사본의 위치(발행)'지 '출처'가 아니다.
  //   그래서 provenance 는 authored 로 유지되고(#984 결정), connector-mirror 의 observed 강제 경로에 애초에 안 걸린다
  //   (발행 대상 피드 DB 는 exclude_pages 로 인바운드 스코프에서 제외 → 재수집 자체가 없음). 미러 좌표 재사용 금지.
  //  멱등 좌표 = (name, system, target_id): 지식당·대상피드(DB)당 1행. content_hash 로 무변경 재푸시 skip.
  //  page_id = 발행된 노션 페이지 id(최초 create 성공 후 채움 — 이후 update). 지식 삭제 시 CASCADE(외부 삭제는 아웃박스 스냅샷으로, #976 후속).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS knowledge_publication(
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL REFERENCES knowledge(name) ON DELETE CASCADE,
      system TEXT NOT NULL,
      instance TEXT,
      target_id TEXT NOT NULL,
      page_id TEXT,
      url TEXT,
      content_hash TEXT,
      state TEXT NOT NULL DEFAULT 'pending',
      last_error TEXT,
      published_at TIMESTAMPTZ,
      published_by TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
    ${ensureCheck("knowledge_publication", { knowledge_publication_state_chk: "state IN ('pending','published','failed')" })}
    CREATE UNIQUE INDEX IF NOT EXISTS knowledge_publication_uq ON knowledge_publication(name, system, target_id);
    CREATE INDEX IF NOT EXISTS knowledge_publication_name_idx ON knowledge_publication(name);
    CREATE INDEX IF NOT EXISTS knowledge_publication_page_idx ON knowledge_publication(system, page_id) WHERE page_id IS NOT NULL;
  `);

  // ── 4c) feed_target + category_feed — 위키 아웃바운드 라우팅(#976). 피드 목적지 레지스트리 + 카테고리↔피드 N:M. ──
  //  feed_target = 등록된 피드 목적지(노션 DB 1개 = target_id). data_source_id 는 2025-09-03 페이지 부모(해소 캐시).
  //   exclude_registered = 이 DB 를 exclude_pages 에 넣었는지(#984 — 안 넣으면 우리 발행물이 재수집돼 observed 로 뒤집힘).
  //  category_feed = 카테고리 N:M feed_target — 한 도메인이 여러 피드로, 한 피드가 여러 도메인을 받는다(발행 게이트 = 옵트인 매핑).
  //   drain 은 feed_target 별로 매핑된 카테고리의 active 정본 지식을 그 타깃에 발행(knowledge_publication 이 타깃별 1행으로 멱등).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS feed_target(
      id SERIAL PRIMARY KEY,
      system TEXT NOT NULL,
      instance TEXT,
      target_id TEXT NOT NULL,
      data_source_id TEXT,
      parent_page_id TEXT,
      title TEXT,
      exclude_registered BOOLEAN NOT NULL DEFAULT false,
      all_categories BOOLEAN NOT NULL DEFAULT false,
      state TEXT NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
    -- all_categories = 매핑 무시하고 모든 authored 정본 지식을 이 피드로(새 카테고리 자동 포함). 기존 테이블 비파괴 추가.
    ALTER TABLE feed_target ADD COLUMN IF NOT EXISTS all_categories BOOLEAN NOT NULL DEFAULT false;
    ${ensureCheck("feed_target", { feed_target_state_chk: "state IN ('active','paused')" })}
    -- (system, target_id) 유니크 — target_id(노션 DB id)는 전역 유니크라 instance 불요. instance 를 넣으면 NULL-distinct 로
    --  instance=NULL 일 때 유니크가 안 걸려 ON CONFLICT 가 안 터지고 upsert 가 항상 insert 가 된다(중복 등록).
    CREATE UNIQUE INDEX IF NOT EXISTS feed_target_uq ON feed_target(system, target_id);

    CREATE TABLE IF NOT EXISTS category_feed(
      category_id INT NOT NULL REFERENCES category(id) ON DELETE CASCADE,
      feed_target_id INT NOT NULL REFERENCES feed_target(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      PRIMARY KEY(category_id, feed_target_id));
    CREATE INDEX IF NOT EXISTS category_feed_target_idx ON category_feed(feed_target_id);
  `);
}
