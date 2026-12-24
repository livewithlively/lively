// DB → 임시 디렉토리 materialize — 발행 시에만 org-content(DB)를 generator 가 기대하는 파일 트리로 굳힌다.
// 이렇게 하면 검증된 file-based generator(build-context.mjs)를 한 줄도 고치지 않고 재사용한다(D: 진실원천=DB,
// git/파일은 발행 순간의 임시 산물). generate() 규약(build-context.mjs:80-173):
//   - 필수: org/org-defaults.md (없으면 generator 가 종료) → 비어 있으면 최소 본문을 채운다.
//   - 선택: org/managed-policy.md, memory/knowledge-index.md(+ 링크된 memory/*.md, orgHas 가드로 누락은 스킵).
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getOrgProfile, getSection, getRuntimeConfig, listMembers } from "../store.js";
import { countKnowledge, listWikiPins, knowledgeVisWhere, PUBLIC_VIEWER, type KnowledgeRow } from "../../v6/knowledge-store.js";
import type { Viewer } from "../../v6/visibility.js";
import { redactString } from "../ingest/redact.js";
import { logger } from "../../log.js";

export interface Materialized {
  dir: string;
  orgName: string;
  cleanup: () => Promise<void>;
}

// ════════ V4-P3 주입 재설계 ════════
// v3 까지의 주입 = recalled-kind(K/H) 제목·요약 리스트 + 중요도 캡 + observed 제외 + distill 제외.
// v4 결정(plan §F·§J): **주입 = 검색(retrieval)**. 정적 랭킹/중요도/제목리스트 폐기.
//   (a) R(규칙) **전문 항상 주입**(enforced — 맥락무관 강제).
//   (b) **카테고리 지도** — 전 카테고리(key+name+active 유닛수)를 *작고 완전하게* 나열. 에이전트는 이 지도로
//       어떤 주제가 있는지 알고, 일에 맞춰 `카테고리+검색`(ctx_grep/memory_search/ctx_ls domain=)으로 그때 소환한다.
//   (c) **쓰기 가이드** — 언제/어디/무엇/분류/외부 를 헤더에 안내(지속지식이 생기면 in-flow 로 ctx_save).
// 제거: PER_KIND_CAP/TOTAL_CAP(중요도 캡)·recalled-kind 제목 리스트·observed 인덱스제외 필터·distill source_ref 제외절.
//   → K/H/W 는 정적 주입하지 않는다(카테고리 지도로 발견·검색으로 소환). importance 축 없음(맥락 상대적).
//   → observed 는 '주입 결정 안 함'으로 의미전환(주입은 출처 아닌 kind/검색이 결정) — overview observed_count·
//     팀메모리 구분은 별도로 유지(P5 정합).
// redact 게이트(assertNoHardSecrets 쓰기경로 + redactString 서빙경로)는 v4 에서도 유지(defense-in-depth).

// 카테고리 지도 한 항목 — v6 category(key/name) + knowledge_category(active 지식수). 모두 itemsPool 단일 DB.
export interface CategoryMapEntry {
  key: string;            // category.key(소환 시 domain= 인자)
  name: string;           // 사람용 표시명
  active_units: number;   // 이 카테고리에 매핑된 active knowledge 수(kc.state<>'rejected'). 발견용 메타.
  // ⚠ #1153 에서 한 줄 설명(category.description)을 여기 붙였다가 **철회**했다. 정의를 읽혀야 하는 건 맞지만,
  //  분류 판단이 필요한 순간은 '지식을 저장할 때'뿐인데 그 비용을 전 세션에 항상 물리는 건 낭비다
  //  (온톨로지 원칙 "전부 미리 읽지 않는다 — 그때 소환한다"에도 역행). 정의는 category_list/category_get 이
  //  이미 실어 주고, 오분류는 knowledge_save 응답의 분류 점검이 그 자리에서 잡는다. 윤상민 판단, 2026-07-27.
}


// ── (라이브 헬퍼) R(규칙) 전문 — kind='R', lifecycle='active'. enforced 주입 대상. sort, name 순. ──
//  buildKnowledgeIndex 는 순수함수라 units 인자에서 R 을 직접 필터한다(아래). 이 헬퍼는 호출자 편의용(미사용 가능).

// ── (라이브 헬퍼) 카테고리 지도 — v6 category(key/name) + knowledge_category(active 지식수). 단일 DB(itemsPool). ──
//  V6: domain/knowledge_unit_domain → category/knowledge_category. 한 DB라 메모리 조인 불필요 — 두 쿼리(전 카테고리 + 카운트)면 충분.
//  fail-open: 조회가 죽어도 인덱스 생성이 500 나면 안 된다(빈 지도 반환 → 헤더만, 안내문은 유지).
// (#4233: 팀 소유/이해관계 카테고리 표시(mine · ★ · 상단 정렬)는 분류 담당 개념과 함께 걷었다.)
// viewer(#1291)는 **필수 인자**다 — 이 지도는 매 세션 주입되는 인덱스의 일부고, 지식 수(N)는 "그 분류에 내가
//  못 보는 문서가 몇 건 있다"를 그대로 알려주는 카운트다(있는 줄도 몰라야 하는 게 잠금의 요점). 인자를 생략할 수
//  있게 두면 호출부 한 곳만 놓쳐도 조용히 샌다 → 조직 전체 배포물은 PUBLIC_VIEWER, 내부 특권 경로는 null 을 명시.
export async function categoryMapForIndex(viewer: Viewer): Promise<CategoryMapEntry[]> {
  try {
    const { itemsPool } = await import("../../db/client.js");
    // (1) 전 카테고리 — merged·deprecated 제외. key 부분유니크. cross_cutting 먼저(교차관심사 상위 노출).
    //  ⚠ 이 지도는 **분류 후보**다(에이전트가 여기서 골라 지식을 넣는다). 비활성 축은 «새로 넣지 마라» 는
    //   뜻이므로 여기서 뺀다. 소환(recall-router)에는 남는다 — 비활성은 지식이 0건일 때만 될 수 있어서
    //   (category-store.assertDeprecatable) 빼도 잃는 것이 없다.
    //  ⚠ 카테고리 자체는 거르지 않는다 — 분류체계는 조직의 뼈대(빈 분류도 보여야 어디에 쓸지 판단한다)라
    //   가시성 주체가 아니다. 잠기는 건 그 안의 **지식**이고, 그래서 아래 카운트만 뷰어 기준으로 센다.
    const catRows = (await itemsPool.query(
      `SELECT c.id, c.key, c.name, c.cross_cutting
         FROM category c
        WHERE c.state = 'active'
        ORDER BY c.cross_cutting DESC, c.key`,
    )).rows;
    // (2) active 지식수/category — knowledge_category(rejected 제외) ⋈ knowledge(active). category_id 로 집계 후 key 로 환원.
    const cntParams: unknown[] = [];
    const cntVis = await knowledgeVisWhere(viewer, cntParams);
    const cntRows = (await itemsPool.query(
      `SELECT kc.category_id, COUNT(DISTINCT k.name)::int AS n
         FROM knowledge_category kc
         JOIN knowledge k ON k.name = kc.name AND k.lifecycle = 'active'
        WHERE kc.state <> 'rejected' AND ${cntVis}
        GROUP BY kc.category_id`, cntParams,
    )).rows;
    const cnt = new Map<number, number>();
    for (const r of cntRows) cnt.set(Number(r.category_id), Number(r.n) || 0);
    return catRows.map((c) => ({
      key: c.key as string,
      name: (c.name as string) ?? (c.key as string),
      active_units: cnt.get(Number(c.id)) ?? 0,
    }));
  } catch (err) {
    logger.warn({ err }, "카테고리 지도 조회 실패 — 빈 지도로 폴백(인덱스는 R 전문·가이드만)");
    return [];
  }
}

// ── 컨텍스트 온톨로지 가이드(주입 골격) — buildKnowledgeIndex 가 굽는 Knowledge Index **전체 템플릿**. ──
//  06-23 재설계(윤상민): 3섹션으로 쪼개지 않고 **하나의 편집 가능한 템플릿**. 동적 데이터는 플레이스홀더로 주입:
//   `${categories}` = 카테고리 지도 항목('key — name (N)'), `${rules}` = 사용자-저작 강제 규칙(R) 전문.
//  편집값(섹션)이 비거나 DB 가 없으면 이 상수로 폴백 → 계약(온톨로지 골격) 안 깨짐. 기본값은 코드가 단일 출처
//  (쓰기 가이드는 이 템플릿의 «기록» 묶음으로 통합 — 별도 블록 없음. 06-23 재설계).
//  카테고리가 하나도 없는 워크스페이스(갓 만든 곳)에는 머리글도 싣지 않는다(#6320) — substituteBlocks 가 이 글자 그대로를 찾아 함께 걷는다.
const CATEGORY_HEAD = "## 카테고리\n지식을 찾을 때 좁히고 새 지식을 넣을 때 고르는 분류다.\n\n";
export const DEFAULT_CONTEXT_ONTOLOGY_GUIDE = [
  // ⚠ '# Knowledge Index' H1 은 두지 않는다(#906) — 이 템플릿은 주입 블록의 한 섹션일 뿐이라 문서 제목이 필요 없다.
  //
  // ★ 이 글은 모든 워크스페이스의 모든 세션에 실린다. 여기에는 «처음 행동하기 전에 알아야 하는 것» 만 둔다(#6320, 2026-12-24).
  //  하네스는 세션 시작 훅의 출력을 자른다 — Claude Code 는 10,000자를 넘으면 앞 2,000자만, Codex 는 10,000바이트를 넘으면 가운데를 지운다(#4503).
  //  종전 가이드는 혼자 14,054바이트라 아무것도 적지 않은 새 워크스페이스에서도 Codex 한도를 넘었고, 뒤에 오는 개인 규칙이 잘려 나갔다.
  //  도구 하나를 부를 때만 필요한 사용법(칸의 뜻 · 대체 · 연결 규칙 · REST 주소)은 **그 도구의 설명**에 적는다. 크기는 knowledge-index.test.ts 가 잰다.
  "## 라이블리 쓰는 법",
  "라이블리는 이 조직의 지식·프로젝트·원문 자료를 모아 둔 곳이고 lively MCP 도구로 읽고 쓴다. 자세한 사용법은 도구마다 그 설명에 있다.",
  "",
  "**찾기**",
  "- 회사 일은 `knowledge_search` 로 먼저 찾고 `knowledge_get` 으로 전문을 읽는다. 프로젝트와 할 일은 `project_search`, 아직 지식으로 정리되지 않은 메일·메신저 원문은 `source_list` 로 찾는다.",
  "- 사람들은 메신저·메일·문서에 먼저 쓴다. 라이블리에 없다고 조직에 없는 것은 아니니, 못 찾으면 외부 서비스를 직접 본다.",
  // #1242(고객사 A: claude.ai 슬랙 커넥터 사용) → #4427(#4213 T6): 이 줄은 워크스페이스 정책(allow_member_ai_connectors)에 따라
  //  두 벌 중 하나로 채워진다(아래 MEMBER_AI_CONNECTORS_GUIDE). 같은 서비스가 양쪽에 있으면 조직 연결 우선은 두 벌 모두 같다.
  "${member_ai_connectors}",
  "",
  // #4220·#4219(2026-09-30, 윤상민 확정) — «생기면 즉시 knowledge_save» 가 기록을 한 건씩 흩어 메인을 멈추게 했다(knowledge_save 1건
  //  메인 멈춤 p50 46초 · 세션당 쓰기 에피소드 p50 4개). 그래서 «그 턴 안, 보고 직전에» 로 바꾸고, 대화형은 대화 전체를 물려받는 fork 하나에
  //  넘긴다. 지시문은 **고정 한 줄** — 메인이 목록·요지를 쓰게 한 옛 기록 묶음 스킬은 지시문이 기록 본문만큼 길어져(p50 2,222자, 메인 멈춤
  //  p50 21초) 절감이 사라졌다. 이 고정 문장은 kit/hooks/record-nudge.mjs 의 RECORD_FORK_CALL 과 **글자 그대로 같아야** 한다(record-nudge.test.mjs 가 대조한다).
  //  Codex 의 호출은 여기 적지 않는다(#6320) — fork 를 쓸 수 있는 판인지 재서 세션 시작에 따로 알려 주는 훅(recordModeHint)이 있어 두 번 실리던 것이다.
  //  ⚠ 제목의 «기록» 은 세션 종료 안내(hook-defaults.ts)가 «세션 주입 «기록» 절» 로 가리키는 이름이다.
  "**기록**",
  "- 다시 쓸 결정·조사·설계·절차는 그 턴 안에, 사람에게 보고하기 직전에 `knowledge_save` 로 전문을 남긴다. 한 일은 `activity_log` 로 남기고, 할 일은 외부 도구가 아니라 `project_create_v6`·`task_create_v6` 로 만든다.",
  "- 외부 서비스에서 읽은 원문은 세션이 끝나면 사라진다. 다시 쓸 것이 라이블리에 없으면 `source_save` 로 남긴다.",
  "- 사람과 대화하는 세션에서 한두 줄을 넘는 기록은 fork 하나에 넘기고 곧바로 보고한다. Claude Code 는 이 호출을 그대로 쓴다: `Agent{subagent_type:\"fork\", description:\"기록: <주제>\", prompt:\"기록 전용 fork 다. 마지막 기록 이후 대화에서 라이블리에 남길 것을 네가 판단해 직접 기록하라(기존 지식은 append, 대화에 없는 사실은 쓰지 않는다, fork 를 다시 띄우지 않는다). 끝나면 저장한 이름·id 만 한 줄씩 남겨라.\"}`. Codex 는 세션 시작 때 받은 «라이블리 기록 방식» 안내를 따른다. 그런 안내가 없거나 사람이 대화하지 않는 실행이면 직접 쓴다.",
  "- 조직 지식은 레포의 `.md` 나 로컬 메모리가 아니라 라이블리에 남긴다. 로컬 메모리는 같은 폴더에서 연 세션만 읽으므로, 그 밖의 누구에게든 쓸모 있으면 지식이다.",
  "",
  "${categories}${wiki}",
].join("\n").replace("${categories}", () => `${CATEGORY_HEAD}\${categories}`);

// ── 외부 서비스 MCP 줄 — 구성원 AI 계정(Claude) 커넥터 정책(#4213 T6 #4427)에 따라 두 벌 중 하나 ──
//  허용(기본 — 상민 2026-10-16): 조직 연결이 있으면 그것, 없으면 그 구성원 본인의 Claude 커넥터가 1순위다(연결·수집 To-Be 의
//   기본 연결이 구성원 Claude 커넥터다). 종전 #1242 문구의 «폴백 + 폴백했음을 밝힌다» 는 이 경로가 허용된 경로가 되면서 걷었다.
//  막음(관리자가 끔): ext__ 만 쓴다. 라이블리가 띄우는 claude 세션에는 claude.ai 커넥터 자체가 안 실린다
//   (terminal/catalog.ts harnessSettingsArgv 의 ENABLE_CLAUDEAI_MCP_SERVERS) — 이 줄은 그게 닿지 않는 자리(구성원 PC 의 CLI 등)를 위한 것이다.
//  ⚠ 두 벌 모두 «같은 서비스가 양쪽에 보이면 반드시 ext__» 는 같다(#1242 의 조직 통제 — 금융 고객이 계기였다).
//  #4213 T12 #4744 — 허용 줄 끝의 «가져올 곳이 있으면 그 커넥터로 직접 찾는다» 가 검색 실패 보조 안내의 세션 쪽 한 줄이다(약한 권유 —
//   정상 주기라면 새로 얻을 것은 마지막 수집 이후의 새 글 정도다). 막은 워크스페이스는 «가져올 곳» 단위를 아예 싣지 않는다(unit-find).
//  #6320 — 도구 이름을 `ext__*` 하나로만 적으면 기본 연결(slack_* · google_* …)만 쓰는 워크스페이스에는 없는 이름을 가리킨다. 두 꼴을 함께 적는다.
//   검색이 약할 때의 collect_hint · 단위 찾기는 knowledge_search · collect_unit_find 의 설명이 말한다.
export const MEMBER_AI_CONNECTORS_GUIDE = {
  allowed: "- 외부 서비스는 조직이 연결한 lively 도구(`slack_*`·`google_*`·`ext__*` 등)를 먼저 쓴다. 같은 서비스의 개인 커넥터가 함께 보여도 조직 연결을 쓴다. 조직 연결이 없거나 실패하면 이 구성원 본인의 Claude 커넥터(`mcp__claude_ai_*`)를 쓴다. 이 워크스페이스가 허용한 길이라 따로 묻지 않는다.",
  blocked: "- 외부 서비스는 조직이 연결한 lively 도구(`slack_*`·`google_*`·`ext__*` 등)만 쓴다(관리자 정책). 개인 커넥터(`mcp__claude_ai_*`·직접 설치한 MCP)는 보여도 쓰지 않는다. 조직 연결이 없거나 실패하면 사람에게 [가져오기]에서 연결해 달라고 하거나 관리자에게 알린다.",
} as const;

/** (순수) 템플릿의 `${member_ai_connectors}` 자리를 정책에 맞는 줄로 채운다. 관리 화면(sectionsPayload)이 원본 대신 이걸 보여 준다 — 화면 = 실제 주입. */
export function fillMemberAiConnectorsLine(template: string, allowed: boolean): string {
  return String(template ?? "").replace(/\$\{member_ai_connectors\}/g, () => (allowed ? MEMBER_AI_CONNECTORS_GUIDE.allowed : MEMBER_AI_CONNECTORS_GUIDE.blocked));
}

// 가이드 섹션 키(단일) — 웹 관리 '세션 주입' 탭에 보이는 제품 소유 문서. (#1245) 편집 불가 — 코드가 단일 출처.
export const CONTEXT_ONTOLOGY_GUIDE_SECTION = "context-ontology-guide";

// 섹션 키 → 코드 기본값. (#1245) 이 맵의 키 = **잠금(제품 소유) 섹션**: 본문은 항상 이 코드 값이 주입되고(릴리스 = 갱신),
//  DB 행 본문은 무시된다(#537/#1242 행 동결 드리프트 차단). org 는 주입 여부(inject_ontology_guide)만 정한다.
//  delivery 가 편집 차단·기본값 노출에, publish 가 렌더에 재사용.
export const GUIDE_SECTION_DEFAULTS: Record<string, string> = {
  [CONTEXT_ONTOLOGY_GUIDE_SECTION]: DEFAULT_CONTEXT_ONTOLOGY_GUIDE,
};

// (#1245) 잠금 섹션 판정 — 편집 차단(delivery)·잠금 렌더(publish)·웹 표시가 같은 판정을 쓴다.
export const isLockedSection = (section: string): boolean => GUIDE_SECTION_DEFAULTS[section] !== undefined;
/** 제품이 모든 세션에 싣는 짧은 안내의 이름. 워크스페이스가 같은 이름으로 문구를 적으면 그 글이 대신하고, 구성원마다 끌 수 있다. */
export const BUILTIN_OPENINGS: ReadonlySet<string> = new Set(["desktop-browser-default", "session-computer-default"]);

// (#1245) 섹션의 유효 템플릿 결정(순수) — 잠금 키는 DB 행 본문을 무시하고 항상 코드 기본값, 주입 토글 off 면 null(미주입).
//  일반 섹션은 행 본문 그대로. null 반환 = 그 섹션을 렌더하지 않는다.
export function effectiveSectionTemplate(section: string, bodyMd: string | null | undefined, guideOn: boolean): string | null {
  const locked = GUIDE_SECTION_DEFAULTS[section];
  if (locked !== undefined) return guideOn ? locked : null;
  return bodyMd ?? null;
}

// (#1245) loadGuideTemplate(DB 행 로드) 삭제 — 가이드는 코드 단일 출처가 되어 DB 를 읽지 않는다.
//  발행물·라이브 주입·미리보기 전부 GUIDE_SECTION_DEFAULTS/DEFAULT_CONTEXT_ONTOLOGY_GUIDE 로 수렴.

// ── 항상-주입 지식 인덱스(Knowledge Index — 본문 헤더 '# Knowledge Index') — 가이드 템플릿 + 동적 플레이스홀더(${rules}/${categories}/${wiki}). ──
//  입력 units = v6 listWikiPins()(활성 핀 전량) — ${wiki} 인덱스에 실을 대상 자체다(#1247. 구 계약은 'listKnowledge
//  활성 전체'였는데 실제로는 500건 페이지가 넘어와 창 밖 핀이 조용히 누락됐다). recalled 지식은 정적 주입하지
//  않는다(카테고리 지도로 발견·검색 소환). 비-링크 텍스트(본문 follow 차단 불변식 유지).
// H1-b 시크릿 출력게이트: 이 인덱스가 **항상-주입**(훅·정적 context.md·preview·web)의 단일 소스이므로 평문 시크릿이
//  섞이면 유출된다. 쓰기경로(ctx_save/org section)는 assertNoHardSecrets 로 hard-block 하지만 그 전 적재 레거시는
//  통과 못 했다. 서빙 경로에선 throw(전면 거부) 대신 **조립 결과 전체**를 emit 직전 redactString 으로 마스킹한다
//  (defense-in-depth·fail-open — 편집 가능해진 템플릿·동적 블록 모두 단일 choke-point 통과).
// categoryMap 인자는 호출자가 categoryMapForIndex() 로 라이브 조회해 넘긴다(non-stale·두 DB 조인). 생략 시 빈 지도.
// guideTemplate(편집값) 생략/공백이면 DEFAULT_CONTEXT_ONTOLOGY_GUIDE 폴백(순수함수·결정적 단위테스트 유지).
//
// (#335) ${rules}/buildRulesBlock·SECTION_R_NAMES 폐기 — 항상-주입은 '섹션 문서'(injection='always' 행, publish.buildSectionBlocks)뿐이다.
//  비-섹션 지식의 injection=always 경로는 제거됨(사용자 노출 X). 섹션 본문은 substituteBlocks 로 ${team}/${categories}/${wiki} 만 치환.

// ${categories} 치환 블록 — 전 카테고리를 'key — name (N)' 평면 목록. 없으면 "". 뒤따르는 ## 와 분리되게 \n\n 종결.
//  ⚠ #1631 이전엔 space(사업/제품/시스템) 소제목으로 묶었다. 그 축을 걷어냈으므로 묶음도 없앴다 —
//   축이 없는데 소제목만 남기면 없는 위계를 읽는 쪽에 가르치게 된다.
function buildCategoryBlock(categoryMap: CategoryMapEntry[]): string {
  if (!categoryMap.length) return "";
  //  순서는 들어온 순서(교차관심사→key) 그대로다. (#4233 전에는 우리 팀 카테고리를 위로 올리고 ★ 를 붙였다.)
  const out = categoryMap.map((a) => {
    const n = a.active_units > 0 ? ` (${a.active_units})` : "";
    return `- ${a.key} — ${a.name}${n}`;
  });
  return out.join("\n").trimEnd() + "\n\n";
}

// is_wiki 핀 지식의 name→대표 category.key(confirmed 우선) 라이브 조회 — buildWikiBlock 의 category 칩 소스.
//  categoryMapForIndex 와 동형(itemsPool dynamic import·fail-open 빈 맵). 호출자가 buildKnowledgeIndex 4번째 인자로 넘긴다.
//  ⚠ 여기엔 viewer 가 없다(의도) — 이 맵은 **열거되지 않는다**. buildWikiBlock 이 이미 걸러진 핀 목록을 돌며
//   name 으로 조회만 하므로(wikiCats.get), 안 보이는 문서의 항목은 애초에 조회되지 않아 출력에 닿지 못한다.
//   즉 잠금은 핀 목록(listWikiPins) 한 곳에서 걸린다 — 같은 규칙을 두 군데 두면 한쪽만 고치는 사본 결함이 생긴다.
export async function wikiCategoryMap(): Promise<Map<string, string>> {
  try {
    const { itemsPool } = await import("../../db/client.js");
    const rows = (await itemsPool.query(
      `SELECT DISTINCT ON (kc.name) kc.name, c.key
         FROM knowledge_category kc
         JOIN category c ON c.id = kc.category_id
         JOIN knowledge k ON k.name = kc.name AND k.is_wiki AND k.lifecycle = 'active'
        WHERE kc.state <> 'rejected' AND c.state <> 'merged'
        ORDER BY kc.name, (kc.state = 'confirmed') DESC, c.cross_cutting DESC, kc.category_id`)).rows;
    const m = new Map<string, string>();
    for (const r of rows) m.set(r.name as string, r.key as string);
    return m;
  } catch (err) {
    logger.warn({ err }, "wiki category 맵 조회 실패 — 빈 맵 폴백(wiki 블록은 category 칩 없이 렌더)");
    return new Map();
  }
}

// ${wiki} 치환 블록 — is_wiki 핀 지식의 '소환키 — 제목 · category' 한 줄씩(본문 제외, 인덱스). 없으면 "". 뒤 ## 와 \n\n 분리.
//  wikiCats = name→대표 category.key(wikiCategoryMap 라이브 조회). 정렬은 sort,name. 본문 follow 차단 위해 비-링크.
//  ⚠ units 에는 **핀 전량**(listWikiPins)을 넘겨라 — 일반 목록의 한 페이지를 넘기면 아래 is_wiki 필터가
//   그 페이지 안에서만 골라, 창 밖 핀이 인덱스에서 조용히 빠진다(#1247 의 원인. 여기 필터는 방어용 멱등).
//  제목은 앞부분만 싣는다(#6320) — 제목 칸은 200자까지라 핀 21개가 5KB 를 넘긴 워크스페이스가 있었다. 핀은 하나도 빼지 않는다.
const WIKI_TITLE_MAX = 60;
const clipTitle = (title: string): string => {
  const chars = [...title];
  return chars.length > WIKI_TITLE_MAX ? chars.slice(0, WIKI_TITLE_MAX).join("").trimEnd() + "…" : title;
};
function buildWikiBlock(units: KnowledgeRow[], wikiCats: Map<string, string>): string {
  const wiki = units
    .filter((u) => u.is_wiki && u.lifecycle === "active")
    .sort((a, b) => (Number(a.sort) - Number(b.sort)) || a.name.localeCompare(b.name));
  if (!wiki.length) return "";
  const out: string[] = ["## WIKI 인덱스 (늘 알아야 한다고 고정한 지식 — 본문은 `knowledge_get`)", ""];
  for (const u of wiki) {
    const cat = wikiCats.get(u.name);
    out.push(`- ${u.name} — ${clipTitle(u.title?.trim() || u.name)}${cat ? ` · ${cat}` : ""}`);
  }
  return out.join("\n").trimEnd() + "\n\n";
}

// 동적 블록 치환 — ${team}/${categories}/${wiki} + ${member_ai_connectors}(#4427 정책 한 줄). (#335 ${rules} 폐기: 항상-주입은 섹션 문서뿐.)
//  단일 소스: 섹션 조립(publish.buildSectionBlocks)·가이드 미리보기(org_guide_preview) 공용. 함수형 replacement($ 특수해석 회피).
//  consumedTeam.v 는 ${team} 가 실제 치환됐는지 호출자에 알린다(어느 섹션도 안 쓰면 팀블록 말미 폴백 부착용).
export function substituteBlocks(
  template: string,
  opts: {
    team?: string; categoryMap?: CategoryMapEntry[]; wikiUnits?: KnowledgeRow[];
    wikiCats?: Map<string, string>; consumedTeam?: { v: boolean };
    /** #4427 — 구성원 AI 계정 커넥터 정책(org_runtime_config.allow_member_ai_connectors). 생략 = 허용(기본값과 같은 쪽). */
    memberAiConnectorsAllowed?: boolean;
  } = {},
): string {
  const tpl = typeof template === "string" ? template : "";
  const assembled = fillMemberAiConnectorsLine(opts.categoryMap?.length ? tpl : tpl.replace(`${CATEGORY_HEAD}\${categories}`, ""), opts.memberAiConnectorsAllowed !== false)
    .replace(/\$\{team\}/g, () => { if (opts.consumedTeam) opts.consumedTeam.v = true; return (opts.team ?? "").trim(); })
    .replace(/\$\{categories\}/g, () => buildCategoryBlock(opts.categoryMap ?? []))
    .replace(/\$\{wiki\}/g, () => buildWikiBlock(opts.wikiUnits ?? [], opts.wikiCats ?? new Map()))
    .replace(/\$\{rules\}/g, ""); // (#335) 폐기된 ${rules} — 편집본에 잔존 시 리터럴 노출 방지(빈 문자열로 정리).
  // 빈 플레이스홀더로 생긴 과잉 공백/트레일링 정리 + 마스킹(편집 가능 템플릿·동적 블록 모두 단일 choke-point).
  return redactString(assembled).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trimEnd();
}

// 하위호환 — 가이드 단일 템플릿 렌더(org_guide_preview·offline materializeOrgContent·테스트). 시그니처 유지(소비자 무수정).
//  units = ${wiki} 블록에 실을 **핀 전량**(listWikiPins) — 일반 목록 페이지가 아니다(#1247, buildWikiBlock 주석 참조).
export function buildKnowledgeIndex(
  units: KnowledgeRow[],
  categoryMap: CategoryMapEntry[] = [],
  guideTemplate?: string,
  wikiCats: Map<string, string> = new Map(),
  opts: { memberAiConnectorsAllowed?: boolean } = {},   // #4427 — 생략 = 허용(substituteBlocks 와 같은 기본)
): string {
  const tpl = (typeof guideTemplate === "string" && guideTemplate.trim()) ? guideTemplate : DEFAULT_CONTEXT_ONTOLOGY_GUIDE;
  return substituteBlocks(tpl, { categoryMap, wikiUnits: units, wikiCats, memberAiConnectorsAllowed: opts.memberAiConnectorsAllowed }) + "\n";
}

// YAML 스칼라 안전화 — load-bindings 미니 파서는 "..."/'...' 인용 스칼라를 받지만 \" 언이스케이프는 안 한다.
//  따라서 개행/따옴표를 제거 후 큰따옴표로 감싼다(인젝션·줄깨짐 방지). 빈 값 → "".
const yv = (s: string | undefined | null): string => '"' + String(s ?? "").replace(/[\r\n"]+/g, " ").trim() + '"';

// 구성원 frontmatter — load-bindings 미니 파서가 읽는 고정 스키마(identities 객체 리스트). 값은 전부 인용(안전).
function memberFrontmatter(m: {
  id: string; kind: string; display_name: string | null;
  identities: { system: string; external_id: string; email?: string; instance?: string; display_name?: string }[];
}): string {
  const out = ["---", `id: ${yv(m.id)}`, `kind: ${yv(m.kind)}`, `display_name: ${yv(m.display_name ?? m.id)}`];
  if (m.identities.length) {
    out.push("identities:");
    for (const idn of m.identities) {
      out.push(`  - system: ${yv(idn.system)}`);
      out.push(`    external_id: ${yv(idn.external_id)}`);
      if (idn.email) out.push(`    email: ${yv(idn.email)}`);
      if (idn.instance) out.push(`    instance: ${yv(idn.instance)}`);
      if (idn.display_name) out.push(`    display_name: ${yv(idn.display_name)}`);
    }
  }
  out.push("---", "");
  return out.join("\n");
}

export async function materializeOrgContent(): Promise<Materialized> {
  const dir = await mkdtemp(join(tmpdir(), "lively-org-"));
  const profile = await getOrgProfile();
  const orgName = profile.display_name?.trim() || profile.name?.trim() || "조직";

  await mkdir(join(dir, "org"), { recursive: true });
  await mkdir(join(dir, "members"), { recursive: true });
  await mkdir(join(dir, "memory"), { recursive: true });

  // org/org-defaults.md — 필수. generator 의 strip()(frontmatter/HTML주석 제거) 후 빈 본문이면
  //  AGENTS.md 가 거의 빈 채로 발행되므로, '의미 있는 본문'이 남는지(strip 후 비어있지 않은지)로 판정.
  const stripMd = (md: string): string =>
    md.replace(/^<!--[\s\S]*?-->\s*/, "").replace(/^---[\s\S]*?---\s*/, "").trim();
  const defaults = await getSection("org-defaults");
  const defaultsBody = defaults?.body_md && stripMd(defaults.body_md)
    ? defaults.body_md
    : `# ${orgName} 공통 컨텍스트\n\n(아직 작성되지 않음 — 관리 UI에서 회사 맥락·페르소나·업무방식을 채우세요.)\n`;
  await writeFile(join(dir, "org", "org-defaults.md"), defaultsBody);

  // (#335) managed-policy 폐기 — 데이터 없는 死섹션이라 발행 제외. 항상-주입 섹션은 buildKnowledgeIndex 가 가이드로 단일 발행.

  // memory/knowledge-index.md — v4 인덱스(R 전문 + 카테고리 지도 + 쓰기 가이드)만 발행. **본문 파일은 디스크에 안 쓴다** —
  //  K/H/W 본문은 ctx_cat(게이트웨이 pull)로 가져온다. 인덱스가 비-링크라 generator 의 본문 follow 도 안 걸림.
  //  buildKnowledgeIndex 가 단일 소스(previewMemberContext 와 공유) — 카테고리 지도는 라이브 조회(categoryMapForIndex).
  // ${wiki} 소스 = 핀 전량(#1247 — 일반 목록 500건 창에서 메모리 필터하던 구 경로는 창 밖 핀을 조용히 잃었다).
  //  발행 가드는 '지식이 하나라도 있나'를 묻는 축이라 핀 수가 아니라 활성 총계(countKnowledge)로 판정한다
  //  — 핀 0건이어도 카테고리 지도·쓰기 가이드는 발행 가치가 있으므로 기존 판정을 그대로 보존한다.
  // 공개범위(#1291) — 이 발행물은 **조직 전체(그리고 고객 박스)로 나가는 파일**이라 특정 멤버의 시야로 구우면 안 된다.
  //  PUBLIC_VIEWER = 아무 대상 지정에도 안 걸리는 뷰어 → 공개(open) 맥락만 담긴다. 아무도 안 잠근 조직에선 종전과 동일.
  const wikiPins = await listWikiPins(PUBLIC_VIEWER);
  const activeKnowledgeCount = await countKnowledge({ lifecycle: "active" }, PUBLIC_VIEWER);
  const categoryMap = await categoryMapForIndex(PUBLIC_VIEWER);
  // (#1245) 가이드는 코드 단일 출처 — DB 섹션 행을 읽지 않는다(행 동결 드리프트 #537/#1242 차단). buildKnowledgeIndex 는
  //  guideTemplate 미전달 시 DEFAULT 로 굽는다(라이브 주입 publish.buildSectionBlocks 와 동일 수렴). 주입 토글 off 면
  //  발행물에서도 인덱스를 뺀다(라이브 주입과 일치). 조회 실패는 켜짐(fail-open — 가이드는 시스템 사용법의 골격).
  let guideOn = true;
  try { guideOn = (await getRuntimeConfig()).inject_ontology_guide; } catch { /* fail-open */ }
  // R 전문이 있거나(규칙) 카테고리 지도가 있으면 인덱스 발행(쓰기 가이드는 템플릿에 항상 동반). 둘 다 없어도 가이드는
  //  의미가 있으나, 완전 빈 DB 에선 인덱스를 생략한다(기존 관례 — knowledge.length 가드).
  if (guideOn && (activeKnowledgeCount || categoryMap.length)) {
    //  #4427 — 발행물도 라이브 주입과 같은 정책 줄을 싣는다(조회 실패는 허용 — memberAiConnectorsAllowed 머리말).
    const { memberAiConnectorsAllowed } = await import("../store/member-ai-connectors.js");
    await writeFile(join(dir, "memory", "knowledge-index.md"), buildKnowledgeIndex(wikiPins, categoryMap, undefined, await wikiCategoryMap(),
      { memberAiConnectorsAllowed: await memberAiConnectorsAllowed() }));
  }

  // members/_template.md — 개인 레이어 견본(발행물에 복사됨). 실제 멤버 파일도 함께 쓰되(게이트웨이 신원용)
  //  publish 는 _template 만 아티팩트에 포함하고 실제 멤버 파일은 제외한다(프라이버시).
  // ⚠ 구 견본은 "members/local.md 로 복사해 채우세요" 였는데 **local.md 를 읽는 코드가 없다**(#837).
  //  개인 레이어의 진실 출처는 org_member.body_md 하나뿐 — 내 프로필 창 [AI 개인화] 탭이 쓰고
  //  (관리탭의 규칙 폼은 그 창으로 옮겨 갔다 — #1843·#1898),
  //  buildPersonalBlock() 이 읽어 매 세션 주입한다. 그래서 견본은 파일이 아니라 그 화면을 가리킨다.
  await writeFile(join(dir, "members", "_template.md"),
    "# 개인 레이어 (견본 — 이 파일을 편집하지 마세요)\n\n"
    + "개인 규칙은 화면 왼쪽 아래 내 이름을 눌러 열리는 내 프로필 창의 **[AI 개인화]** 에서 저장합니다. 저장하면 내 AI 세션 첫머리에 자동으로 실립니다.\n"
    + "(이 폴더의 `<멤버id>.md` 는 게이트웨이가 신원용으로 내보낸 사본입니다 — 손으로 고쳐도 반영되지 않습니다.)\n\n"
    + "담는 것 — 역할 / 호칭·말투 선호 / 그 밖에 나에게만 적용할 규칙\n");
  for (const m of await listMembers()) {
    if (m.state !== "active") continue;
    const body = (m.body_md ?? "").trim();
    await writeFile(join(dir, "members", `${m.id}.md`),
      memberFrontmatter(m) + (body ? body + "\n" : ""));
  }

  return {
    dir,
    orgName,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}
