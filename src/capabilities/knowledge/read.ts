// 지식 조회 표면(#1313 R57) — 목록·상세(부분읽기)·grep·하이브리드 검색·유사도·그래프/트리 데이터.
//  전부 읽기 전용이다(쓰기는 authoring.ts, 분류·링크는 classification.ts).
//  ⚠ REST 마운트 순서 계약 — 정적 경로(/knowledge/search·semantic·similar)는 /knowledge/:name **앞**에
//   등록돼야 'search'가 :name 으로 안 잡힌다. 그래서 배열을 static/named 두 벌로 내보내고, 조립(순서)은
//   ../knowledge.ts 가 한다.
import { z } from "zod";
import { HttpError, clampPage } from "../rest-util.js";
import type { Capability, CapabilityCtx, RestMount } from "../types.js";
import type { LivelyUser } from "../../context.js";
import {
  listKnowledge, countKnowledge, getKnowledge, searchKnowledge, countKnowledgeGrep, hybridSearchKnowledge,
  findSimilarKnowledge, knowledgeGraphData, knowledgeTreeData,
} from "../../v6/knowledge-store.js";
// #783 인입 허용선 게이트 — 상세 조회는 '검토 대기 중인 수정이 있나'를 함께 알린다(덧쓰기 사고 방지).
import { pendingRevisionFor } from "../../v6/knowledge-revision-store.js";
import type { SearchRouteDiag } from "../../v6/knowledge-search.js";
import type { SimilarDiag } from "../../v6/knowledge-similar.js";
import { logKnowledgeSearch } from "../../v6/knowledge-search-log-store.js";   // #5201 세션의 지식 찾기 기록
import { latestQuery, type SqlExec } from "../../v6/latest-query.js";
import { canSeeKnowledge, type Viewer } from "../../v6/visibility.js";
import { contradictsWarning } from "../../v6/knowledge-links.js";
import { askApp } from "../../apps/builtin-servers.js";
import { isSessionCall, assertKnowledgeVisible, assertKnowledgeInAppContext, categoryArg, CATEGORY_ARG_DESC, knowledgeWritable } from "./shared.js";
import { isAdmin } from "../principal.js";
import { logger } from "../../log.js";
import { readStyleHint, type ReadStyleEditBlock } from "../writing-style.js";
import { knowledgeAnchors } from "./style-resolve.js";
import type { TimeAnchor } from "../../v6/writing-resolve.js";
import type { KnowledgeRow } from "../../v6/knowledge-store.js";
import type { WritingFormat } from "../../org/policies/writing-format.js";
import { getWritingFormat } from "../../org/store/runtime-config.js";
import { isRecentlyEdited } from "../../v6/writing-rewrite-gate.js";
import { appToolAllowed } from "../../apps/principal.js";

// MCP 필드명 = 핸들러가 읽는 이름(REST 는 query 'category'→categoryId, 'category=none'→uncategorized 로 매핑).
//  injection/provenance/lifecycle/orderBy/is_wiki 도 선택.
import { isMemoryName } from "../../v6/knowledge-memory.js";
import { getMemory, listMemories, memoryHits, parseMemoryOption } from "./memory.js";

const knowledgeListInput = {
  memory_of: z.string().min(1).max(128).optional().describe("사람의 개인 화면에서 자신과 대화한 담당을 고른다. 실행에서는 지정할 수 없다."),
  memory: z.boolean().optional().describe("true면 현재 담당이 이 대화에서 볼 수 있는 개인 기억만 나열한다."),
  categoryId: z.number().int().positive().optional(),
  //  #5100 — 검색 도구(grep · search · similar)와 같은 category 인자(key 또는 id). 세션 안내가 «knowledge_list category=» 로 부르라고 하는데
  //   종전엔 MCP 입력에 없어 말없이 버려졌다(전체 목록이 나왔다). categoryId 와 함께 주면 둘이 같아야 한다(다르면 400). REST 는 종전대로 ?category= 가 categoryId 다.
  category: z.string().min(1).max(64).optional().describe(CATEGORY_ARG_DESC),
  uncategorized: z.boolean().optional().describe("true 면 미분류(rejected 아닌 카테고리 매핑이 0건)인 지식만 — categoryId 와 배타(#1091). 본문 포함 목록이라 인박스 포인터만 필요하면 knowledge_unmapped."),
  light: z.boolean().optional().describe("true 면 본문(body_md)을 뺀 경량 행 — 제목·메타만 필요한 목록/트리용(#1091). 본문이 필요하면 knowledge_get."),
  injection: z.enum(["always", "recalled"]).optional(),
  provenance: z.enum(["authored", "observed"]).optional(),
  type: z.enum(["decision", "concept", "how-to", "reference", "research", "entity"]).optional(),
  lifecycle: z.enum(["active", "pending", "superseded", "archived"]).optional(),   // archived(#551): 외부 미러 원본 삭제/아카이브 전파 · pending(#638): 자동 인입 검토 큐
  q: z.string().optional(),
  orderBy: z.enum(["name", "updated_at"]).optional(),
  is_wiki: z.boolean().optional().describe("true 면 WIKI 인덱스 핀(is_wiki) 지식만 — 전체 카테고리에서 매 대화 첫머리에 깔리는 인덱스(#336)"),
  searchable: z.boolean().optional().describe("#5169 false 면 «검색 제외» 지식만(이름으로만 읽는 문서 — 검색·자동 소환에 안 나온다) · true 면 검색 대상만. 생략하면 둘 다"),
  limit: z.number().int().min(1).max(500).optional().describe("페이지 크기(1~500, 기본 200) — 구 200 하드캡 해제(#709)"),
  offset: z.number().int().min(0).optional().describe("페이지 오프셋(기본 0) — limit 과 함께 상한 너머 전량 순회(#709)"),
};
type KnowledgeListInput = z.infer<z.ZodObject<typeof knowledgeListInput>>;
export const knowledgeList: Capability = {
  name: "knowledge_list",
  title: "지식 목록",
  description: "지식을 카테고리/injection/provenance/q(grep 패턴 — knowledge_grep 과 동일 매칭)로 조회(맥락의 기록). is_wiki=true 면 WIKI 인덱스 핀(매 대화 첫머리에 깔리는 인덱스)만. uncategorized=true 면 미분류(어느 카테고리에도 안 뜨는 지식)만. limit(≤500, 기본 200)·offset 으로 페이지네이션 — 응답에 total·has_more 포함(#709). " +
    "목록은 검색이 아니라서 «검색 제외»(searchable=false — 검색·자동 소환에 안 나오는 문서) 지식도 나온다 — searchable=false 로 그것만 고를 수 있다.",
  scope: "memory",
  input: knowledgeListInput,
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/knowledge"],
      parse: (req) => {
        const query = (req.query ?? {}) as Record<string, unknown>;
        // category=none → 미분류(#1091). WIKI 사이드바의 '미분류' 노드가 카테고리 노드와 같은 경로를 타도록
        //  카테고리 축의 센티널 값으로 받는다(catVal·URL ?category=none·이 쿼리가 전부 같은 문자열).
        const cat = query.category != null ? String(query.category) : "";
        return {
          memory: parseMemoryOption(query.memory),
          memory_of: query.memory_of != null ? String(query.memory_of) : undefined,
          categoryId: cat && cat !== "none" ? Number(cat) : undefined,
          uncategorized: cat === "none" ? true : undefined,
          injection: query.injection ? String(query.injection) : undefined,
          provenance: query.provenance ? String(query.provenance) : undefined,
          type: query.type ? String(query.type) : undefined,
          lifecycle: query.lifecycle ? String(query.lifecycle) : undefined,
          q: query.q ? String(query.q) : undefined,
          orderBy: query.orderBy ? String(query.orderBy) : undefined,
          is_wiki: query.is_wiki != null ? (String(query.is_wiki) === "true" || String(query.is_wiki) === "1") : undefined,
          searchable: query.searchable != null ? (String(query.searchable) === "true" || String(query.searchable) === "1") : undefined,   // #5169
          light: query.light != null ? (String(query.light) === "true" || String(query.light) === "1") : undefined,
          limit: query.limit ? Number(query.limit) : undefined,
          offset: query.offset ? Number(query.offset) : undefined,
        };
      } }],
  },
  // #709 limit/offset 페이지네이션 + total/has_more. 구 200 하드캡(구 parse 가 limit/offset 미배선)을 해제.
  handler: async (input: KnowledgeListInput, _user: LivelyUser, ctx?: CapabilityCtx) => {
    const { limit, offset } = clampPage(input, 200, 500);
    if (input.memory || input.memory_of != null) return listMemories(_user, ctx, { ...input, limit, offset });
    // 공개범위(#1291) — 목록과 총계에 **같은 뷰어**를 준다(다르면 has_more 가 영원히 true 인 페이지가 나온다).
    const viewer = ctx?.viewer ?? null;
    const { category, ...rest } = input;
    const fromArg = category ? (await categoryArg(category))?.[0] : undefined;
    if (fromArg != null && rest.categoryId != null && rest.categoryId !== fromArg) {
      throw new HttpError(400, `category('${category}')와 categoryId(${rest.categoryId})가 다른 카테고리를 가리킵니다 — 하나만 주세요`);
    }
    const filter = fromArg != null ? { ...rest, categoryId: fromArg } : rest;
    const [entries, total] = await Promise.all([
      listKnowledge({ ...filter, limit, offset }, viewer),
      countKnowledge(filter, viewer),
    ]);
    return { entries, total, limit, offset, has_more: offset + entries.length < total };
  },
};

// grep — title/body_md 를 grep(정규식|토큰 AND) + 스니펫. injection/provenance 로 좁힐 수 있음. ⚠ 의미검색 아님(벡터는 추후 knowledge_search 로).
const knowledgeGrepInput = {
  q: z.string().min(1).describe("grep 패턴 — 한 토큰, 공백구분 다중토큰(AND), 또는 POSIX 정규식. 자연어 문장 금지."),
  injection: z.enum(["always", "recalled"]).optional(),
  provenance: z.enum(["authored", "observed"]).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  mode: z.enum(["snippets", "names", "count"]).optional().describe("snippets(기본)=매치 줄 스니펫 / names=name·title만 / count=총건수만"),
  context: z.number().int().min(0).max(3).optional().describe("스니펫에 매치 줄 ±N 컨텍스트 줄 포함(기본 0, ripgrep -C)"),
  plain: z.boolean().optional().describe("true 면 정규식으로 읽지 않고 글자 그대로 — 낱말마다 «그대로 또는 끝 조사를 뗀 꼴» 이 들어 있으면 맞음(AND), \"큰따옴표\" 는 구절. 화면 검색(⌘K)이 쓴다"),
  category: z.string().min(1).max(64).optional().describe(CATEGORY_ARG_DESC),
};
type KnowledgeGrepInput = z.infer<z.ZodObject<typeof knowledgeGrepInput>>;
// REST 쿼리 → grep 입력 — knowledge_grep 과 화면 찾기(knowledge_screen_search)가 같은 모양을 읽는다.
const parseGrepQuery = (req: Parameters<RestMount["parse"]>[0]) => {
  const query = (req.query ?? {}) as Record<string, unknown>;
  const q = String(query.q ?? "").trim();
  if (!q) throw new HttpError(400, "q(검색어)가 필요합니다");
  return {
    q,
    injection: query.injection ? String(query.injection) : undefined,
    provenance: query.provenance ? String(query.provenance) : undefined,
    limit: query.limit ? Number(query.limit) : undefined,
    mode: query.mode ? String(query.mode) : undefined,
    context: query.context ? Number(query.context) : undefined,
    ...(query.plain === "1" || query.plain === "true" ? { plain: true } : {}),
    category: query.category ? String(query.category) : undefined,
  };
};
export const knowledgeGrep: Capability = {
  name: "knowledge_grep",
  title: "지식 grep",
  meta: { "anthropic/alwaysLoad": true },   // 회수 진입점 — deferred 금지, 상시 로드(세션 첫 동작)
  description:
    "지식 이름/제목/본문을 **글자 그대로** 찾는다(grep) — 찾기의 기본은 knowledge_search 다. 이 도구는 **정규식 · «이 낱말이 전부 든 문서» · 건수(count)** 가 필요할 때 쓴다. " +
    "낱말이 글에 그대로 등장해야 잡힌다(대소문자 무시). 공백으로 나눈 낱말은 **모두** 들어 있어야 한다(AND, 순서무관) — 하나라도 없으면 0건이다. " +
    "POSIX 정규식도 된다(예: `task_\\w+`). 여러 낱말 중 아무거나 찾으려고 `a|b|c` 로 잇지 마라 — knowledge_search 는 낱말이 일부만 맞아도 맞은 만큼 순위를 매긴다. " +
    "자연어 문장은 넣지 마라(그 문장이 통째로 본문에 없으면 0건). 순서는 이름 정확일치 → 제목에 낱말 전부 → 낱말 점수(BM25). 결과는 **매치 줄 스니펫**(`L<n>: …`, 본문 전문 아님) — 전문은 결과의 name 으로 knowledge_get(부분읽기 offset/limit). " +
    "mode=names(이름·제목만 싸게 넓게)·count(총건수만)·snippets(기본). context=±N 줄(스니펫에 주변 줄 포함, ripgrep -C). " +
    "«검색 제외»(searchable=false — 이름으로만 읽는 문서) 지식은 잡히지 않는다 — 그 문서 안의 낱말 찾기는 knowledge_list(category, q).",
  scope: "memory",
  input: knowledgeGrepInput,
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/knowledge/search"], parse: parseGrepQuery }],
  },
  handler: async (input: KnowledgeGrepInput, user: LivelyUser, ctx?: CapabilityCtx) => {
    const t0 = Date.now();
    const viewer = ctx?.viewer ?? null;   // 공개범위(#1291) — 스니펫도 본문 조각이라 목록보다 더 셀 수 없다
    const plain = input.plain === true;   // #4530 화면 검색 — 글자 그대로(정규식 아님 · 조사 · 구절)
    const categories = await categoryArg(input.category);   // #5100 — 그 카테고리 안에서만(없는 카테고리는 400)
    if (input.mode === "count") {
      return { mode: "count", total: await countKnowledgeGrep(input.q, { injection: input.injection, provenance: input.provenance, plain, categories }, viewer) };
    }
    const route: SearchRouteDiag = {};
    const entries = await searchKnowledge(input.q, {
      injection: input.injection, provenance: input.provenance, limit: input.limit, mode: input.mode, context: input.context, plain, categories,
    }, viewer, route);
    if (isSessionCall(user, ctx)) void logKnowledgeSearch({ tool: "grep", member: user.userId, session: ctx?.session, route: route.route, q: input.q, names: entries.map((e) => e.name), n: entries.length, ms: Date.now() - t0 });
    return { mode: input.mode ?? "snippets", entries };
  },
};

// 하이브리드 검색(벡터검색 #172) — 벡터 임베딩 + 낱말(BM25 #5201, 색인 전엔 grep) RRF 융합. 찾기의 기본 — grep 은 글자 그대로의 일치 · 정규식 · 건수용.
//  org/schema.ts 가 'knowledge_search' 이름을 이 벡터검색 도구로 예약해 둠(구 knowledge_search→grep 개명 후). MCP 전용.
//  임베딩 off(기본)면 자동으로 렉시컬(grep)로 폴백 → 켜기 전에도 안전하게 동작(동작 == grep).
const knowledgeSearchInput = {
  memory: z.boolean().optional().describe("true면 현재 담당의 개인 기억만, false면 팀 지식만 찾는다. 생략하면 이 대화에 허용된 지식과 기억을 함께 찾는다."),
  q: z.string().min(1).describe("자연어 질문 · 키워드 나열 · 식별자(이슈 번호 · 파일 · 함수 이름) — 문장도 낱말도 된다"),
  injection: z.enum(["always", "recalled"]).optional(),
  provenance: z.enum(["authored", "observed"]).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  mode: z.enum(["snippets", "names"]).optional().describe("snippets(기본)=스니펫 / names=name·title만"),
  context: z.number().int().min(0).max(3).optional().describe("스니펫에 매치 줄 ±N 컨텍스트 줄(grep 채널 매치 시, ripgrep -C)"),
  category: z.string().min(1).max(64).optional().describe(CATEGORY_ARG_DESC),
};
type KnowledgeSearchInput = z.infer<z.ZodObject<typeof knowledgeSearchInput>>;
export const knowledgeSearch: Capability = {
  name: "knowledge_search",
  title: "지식 검색(하이브리드)",
  meta: { "anthropic/alwaysLoad": true },   // 회수 진입점 — grep 과 함께 상시(의미검색이 #172 의 헤드라인 능력)
  description:
    "지식을 찾는 **기본 도구**다 — 낱말 검색(BM25)과 뜻 검색(벡터 임베딩)을 RRF 로 합친다. " +
    "**자연어 질문 · 키워드 나열 · 다른 표현** 모두 여기로 찾는다. 낱말이 일부만 맞아도 맞은 만큼 순위가 매겨지고, 낱말이 본문에 그대로 없어도 뜻으로 잡힌다. 조사는 떼고 맞춘다. " +
    "이슈 번호 · 파일 경로 · 함수 이름 같은 식별자가 들어 있으면 낱말 검색만 쓴다(뜻 검색은 식별자를 못 찾는다). 임베딩 미설정 환경에선 낱말 검색만 쓴다. " +
    "결과는 **스니펫**(본문 전문 아님) + RRF score 다. 뜻으로 맞으면 맞은 절을 `L<n>: «절 경로» 글` 꼴로 보여 준다 — 전문은 결과의 name 으로 knowledge_get(부분읽기 offset/limit, L<n> 을 그대로 offset 으로). " +
    "**글자 그대로의 일치 · 정규식 · 건수**가 필요할 때만 knowledge_grep 을 써라. mode=names(이름·제목만)·snippets(기본). " +
    "결과가 없거나 약하면(뜻도 멀고 낱말도 안 맞으면) 세션의 호출 응답에 collect_hint(가져올 곳)가 붙는다 — sources(아직 지식이 안 된 원문 자료 — source_get 으로 먼저 본다) " +
    "또는 그것도 없을 때 units(부르는 사람이 다 볼 수 있는 수집 단위 2~3개 · 마지막 수집 시각 · 그 커넥터 — 마지막 수집 이후의 새 글이 필요하면 그 커넥터로 직접 한번 찾아본다). " +
    "«검색 제외»(searchable=false — 이름으로만 읽는 문서) 지식은 나오지 않는다(knowledge_get 으로 이름을 불러 읽는다).",
  scope: "memory",
  input: knowledgeSearchInput,
  // MCP + REST(/api/ui/knowledge/semantic) — 웹 지식탭의 '의미검색' 토글이 소비. grep 은 /knowledge/search(불변).
  //  ⚠ restMounts 순서: knowledgeGet(/knowledge/:name) **앞**에 둬야 'semantic'이 :name 으로 안 잡힌다(배열 순서 보장).
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/knowledge/semantic"],
      parse: (req) => {
        const query = (req.query ?? {}) as Record<string, unknown>;
        const q = String(query.q ?? "").trim();
        if (!q) throw new HttpError(400, "q(검색어)가 필요합니다");
        return {
          memory: parseMemoryOption(query.memory),
          q,
          injection: query.injection ? String(query.injection) : undefined,
          provenance: query.provenance ? String(query.provenance) : undefined,
          limit: query.limit ? Number(query.limit) : undefined,
          mode: query.mode ? String(query.mode) : undefined,
          context: query.context ? Number(query.context) : undefined,
          category: query.category ? String(query.category) : undefined,
        };
      } }],
  },
  handler: async (input: KnowledgeSearchInput, user: LivelyUser, ctx?: CapabilityCtx) => {
    if (input.memory) return { entries: await memoryHits(user, ctx, input) };
    const t0 = Date.now();
    const viewer = ctx?.viewer ?? null;
    const categories = await categoryArg(input.category);   // #5100 — 그 카테고리 안에서만(두 채널 모두 후보부터)
    const route: SearchRouteDiag = {};
    const entries = await hybridSearchKnowledge(input.q, {
      injection: input.injection, provenance: input.provenance, limit: input.limit, mode: input.mode, context: input.context, categories,
    }, viewer, route);
    //  #4213 T12 #4744 검색 실패 보조 안내 — 결과가 없거나 약하면 «가져올 곳»(아직 지식이 안 된 원문 자료 → 그것도 없으면 질문한 사람이
    //   다 보는 수집 단위 2~3개와 마지막 수집 시각)을 함께 싣는다. 시간 상한 안에서만 — 넘기면 검색 결과만 돌려준다(검색을 늦추지 않게).
    //   **세션이 부른 검색에만**(허용 목록) — MCP, 또는 세션 헤더(x-lively-session)를 실은 REST. 웹 화면의 «의미검색» · 앱 화면 다리
    //   (app-ui · app-front — 세션이 아니다)에는 계산하지 않는다(리뷰 2026-10-17). 안내는 늘 질문한 사람 자신의 공개범위로만 찾는다
    //   (특권 열람 신원으로 찾지 않는다 — collectHintFor). 앱 세션 토큰(user.appId — 앱 서버 호출 포함)은 길(MCP · REST)을 가리지 않고 뺀다 —
    //   그 앱이 동의받은 도구는 knowledge_search 뿐일 수 있는데 안내는 자료 제목·단위 이름을 싣는다(앱 동의 경계 · 리뷰 2026-10-17).
    const mix = input.memory === false || input.category || input.injection === "always" || input.provenance === "observed"
      ? [] : await memoryHits(user, ctx, { ...input, limit: 2 }).catch(() => []);
    const found = mix.length ? [...mix, ...entries].slice(0, input.limit ?? entries.length + mix.length) : entries;
    if (!isSessionCall(user, ctx) || !user?.userId) return { entries: found };
    void logKnowledgeSearch({ tool: "search", member: user.userId, session: ctx?.session, route: route.route, q: input.q, names: entries.map((e) => e.name), n: entries.length, ms: Date.now() - t0 });
    const deadline = Date.now() + HINT_BUDGET_MS;
    const hint = await withinMs(HINT_BUDGET_MS, async () => {
      const { collectHintFor } = await import("../../org/collect/unit-find.js");
      return collectHintFor({ q: input.q, names: entries.map((e) => e.name), member: String(user.userId), isAdmin: isAdmin(user), deadline, chunkIndex: route.chunkIndex });
    });
    return hint ? { entries: found, collect_hint: hint } : { entries: found };
  },
};

/** «가져올 곳» 을 만드는 데 쓰는 시간 상한 — 원문 자료 찾기는 DB 쪽에서도 이보다 짧게 끊는다(unit-find LOOSE_TIMEOUT_MS). */
const HINT_BUDGET_MS = 1500;
/** fn 을 ms 안에서만 기다린다 — 넘기거나 실패하면 null(fn 은 뒤에서 끝나되, 마감 시각을 받아 그 뒤로는 더 묻지 않는다 — collectHintFor). */
async function withinMs<T>(ms: number, fn: () => Promise<T | null>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fn().catch(() => null),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); }),
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

// 유사 지식(벡터검색 #172) — 코사인 유사도(0~1) 기반 최근접. dedup(저장 전 확인)·관련패널의 프리미티브.
//  search/grep 과 직교: 이건 "이 지식/텍스트와 가까운 것" 자체를 절대 유사도로 돌려준다(랭크 아님 → 임계 비교 가능).
//  임베딩 off / 대상 임베딩 없음이면 빈 결과(검색은 knowledge_search). MCP + REST(/api/ui/knowledge/similar).
const knowledgeSimilarInput = {
  name: z.string().min(1).max(64).optional().describe("기준 지식 이름(저장된 임베딩 재사용, 자기 제외) — text 와 택일"),
  text: z.string().min(1).max(8000).optional().describe("기준 텍스트(즉시 임베딩) — name 과 택일"),
  limit: z.number().int().min(1).max(50).optional(),
  min_score: z.number().min(0).max(1).optional().describe("이 코사인 유사도(0~1) 이상만(기본 0)"),
  injection: z.enum(["always", "recalled"]).optional(),
  provenance: z.enum(["authored", "observed"]).optional(),
  category: z.string().min(1).max(64).optional().describe(CATEGORY_ARG_DESC),
};
type KnowledgeSimilarInput = z.infer<z.ZodObject<typeof knowledgeSimilarInput>>;
export const knowledgeSimilar: Capability = {
  name: "knowledge_similar",
  title: "유사 지식",
  description:
    "주어진 지식(name) 또는 텍스트(text)와 **의미적으로 가장 가까운** 지식을 코사인 유사도(0~1)로 찾는다. " +
    "신규 저장 전 **중복 확인**이나 관련 지식 탐색용. name 을 주면 그 지식의 저장된 임베딩을 재사용(자기 자신 제외), text 를 주면 즉시 임베딩한다(택일). " +
    "min_score(0~1) 이상만, 유사도 내림차순. **임베딩이 꺼져 있거나 대상에 임베딩이 없으면 빈 결과**(자연어/키워드 검색은 knowledge_search, 정확매칭은 knowledge_grep). " +
    "knowledge_save 는 신규 저장 시 비슷한 지식이 있으면 응답 similar 로 자동 경고한다 — 이 도구는 저장 전에 미리 확인할 때. " +
    "«검색 제외»(searchable=false) 지식은 후보에서 빠지고, 기준(name)으로 주면 벡터가 없어 빈 결과다.",
  scope: "memory",
  input: knowledgeSimilarInput,
  // REST 마운트는 knowledgeGet(/knowledge/:name) **앞**에 둬야 'similar'가 :name 으로 안 잡힌다(배열 순서 — semantic 과 동형).
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/knowledge/similar"],
      parse: (req) => {
        const query = (req.query ?? {}) as Record<string, unknown>;
        const name = query.name ? String(query.name) : undefined;
        const text = query.text ? String(query.text) : undefined;
        if (!name && !text) throw new HttpError(400, "name 또는 text 가 필요합니다");
        return {
          name, text,
          limit: query.limit ? Number(query.limit) : undefined,
          min_score: query.min_score != null && query.min_score !== "" ? Number(query.min_score) : undefined,
          injection: query.injection ? String(query.injection) : undefined,
          provenance: query.provenance ? String(query.provenance) : undefined,
          category: query.category ? String(query.category) : undefined,
        };
      } }],
  },
  handler: async (input: KnowledgeSimilarInput, user: LivelyUser, ctx?: CapabilityCtx) => {
    const t0 = Date.now();
    if (!input.name && !input.text) throw new Error("name 또는 text 중 하나가 필요합니다");
    const viewer = ctx?.viewer ?? null;
    // 기준 문서(name)도 볼 수 있어야 한다 — 안 보이는 문서의 임베딩으로 이웃을 훑는 건 그 문서를 지렛대 삼아
    //  "무엇에 대한 문서인가"를 역추적하는 우회로다(recall 훅이 매 세션 때리는 경로라 특히).
    //  #5100 — 앱 맥락 범위 밖 문서를 기준으로 삼는 것도 같은 우회로다: 거절하고 기록한다(knowledge_get 과 같은 판정).
    if (input.name) await assertKnowledgeInAppContext(input.name, viewer, user, ctx, "knowledge_similar");
    await assertKnowledgeVisible(input.name, viewer);
    const categories = await categoryArg(input.category);   // #5100 — 그 카테고리 안에서만(후보부터)
    //  빈 결과의 까닭을 함께 싣는다(#4530) — embeddings:"off"(꺼짐) · degraded:true(이번엔 못 물어봄). 없으면 «관련 없음».
    const diag: SimilarDiag = {};
    const entries = await findSimilarKnowledge({
      name: input.name, text: input.text, limit: input.limit, minScore: input.min_score,
      injection: input.injection, provenance: input.provenance, categories,
    }, viewer, diag);
    //  글로 찾은 것만 남긴다(자동 소환 훅이 이 길이다). name 기준은 저장 전 중복 확인 · 관련 패널이다.
    if (input.text && isSessionCall(user, ctx)) void logKnowledgeSearch({ tool: "similar", member: user.userId, session: ctx?.session, route: "vector", names: entries.map((e) => e.name), n: entries.length, ms: Date.now() - t0 });
    return { entries, ...diag };
  },
};

// #5169 사람이 화면에서 글로 찾을 때(⌘K · 링크 고르기 · 프로젝트 지식 고르기) — 검색 제외 지식도 찾고 행에 searchable 을 싣는다
//  (상민님 2026-10-30 «사람 화면엔 남긴다»). 글자 찾기는 knowledge_grep, semantic 은 knowledge_search 와 같은 순위 · 공개범위 · 앱 맥락 범위다.
//  knowledge_grep · knowledge_search 에 인자를 더하지 않고 화면 전용 op 로 둔다(expose.mcp:false — knowledge_graph 와 같은 꼴): 그 둘은 에이전트가
//  세션마다 읽는 상시 로드 도구라 스키마에 칸이 생기면 에이전트 길이 열린다. REST 어댑터는 입력 스키마와 같은 칸만 싣는 것이 규약이다(mcp-input-schema R4).
const knowledgeScreenSearchInput = {
  ...knowledgeGrepInput,
  semantic: z.boolean().optional().describe("true 면 뜻으로도 찾는다(knowledge_search 와 같은 하이브리드) · 생략하면 글자만(knowledge_grep 과 같다)"),
};
type KnowledgeScreenSearchInput = z.infer<z.ZodObject<typeof knowledgeScreenSearchInput>>;
/** ⌘K(plain) 는 글자마다 다시 묻고 앞 요청을 버린다 — 같은 사람의 앞선 검색·건수 문장을 DB 에서 끊는다. 다른 화면은 앞 요청을 버리지 않으므로 끊지 않는다.
 *  워크스페이스는 latestQuery 가 가른다(구성원 id 만으로는 워크스페이스가 갈리지 않는다). */
function screenSearchLane(input: KnowledgeScreenSearchInput, ctx?: CapabilityCtx): SqlExec | undefined {
  if (input.plain !== true || input.semantic === true || !ctx?.actor) return undefined;
  return latestQuery(`knowledge-screen:${input.mode === "count" ? "count" : "rows"}:${ctx.actor}`);
}
export const knowledgeScreenSearch: Capability = {
  name: "knowledge_screen_search",
  title: "지식 찾기(사람 화면)",
  description: "사람이 화면에서 글로 지식을 찾는다(⌘K · 링크 고르기 · 프로젝트 지식 고르기 전용). 에이전트 검색과 달리 «검색 제외» 지식도 나오고 행에 searchable 이 실린다. 검색 제외 지식은 글자로만 찾는다(벡터가 없다).",
  scope: "memory",
  input: knowledgeScreenSearchInput,
  expose: {
    mcp: false,
    rest: [{ method: "GET", paths: ["/api/ui/knowledge-screen/search"],
      parse: (req) => {
        const query = (req.query ?? {}) as Record<string, unknown>;
        return { ...parseGrepQuery(req), ...(query.semantic === "1" || query.semantic === "true" ? { semantic: true } : {}) };
      } }],
  },
  handler: async (input: KnowledgeScreenSearchInput, user: LivelyUser, ctx?: CapabilityCtx) => {
    //  expose.mcp:false 는 MCP 등록만 막는다 — REST 는 스코프와 앱 권한(knowledge_* 글롭 포함)만 보므로 앱 토큰 · 세션 호출(에이전트)은 여기서 막는다
    //   (knowledge_search 의 forSession 과 같은 구분). 웹 화면은 둘 다 싣지 않는다. 권한 경계가 아니라 에이전트 잡음을 막는 울타리다 —
    //   검색 제외 문서는 같은 사람이 knowledge_list · knowledge_get 으로 이미 읽는다.
    if (user?.appId || ctx?.session) throw new HttpError(403, "knowledge_screen_search 는 사람 화면 전용입니다 — 에이전트는 knowledge_search · knowledge_grep 을 쓰세요.");
    const exec = screenSearchLane(input, ctx);   // await 앞에서 — 도착 순서대로 차례를 받는다
    const viewer = ctx?.viewer ?? null;
    const opts = {
      injection: input.injection, provenance: input.provenance, plain: input.plain === true,
      categories: await categoryArg(input.category), includeUnsearchable: true,
    };
    if (input.mode === "count") return { mode: "count", total: await countKnowledgeGrep(input.q, { ...opts, exec }, viewer) };
    const find = input.semantic === true ? hybridSearchKnowledge : searchKnowledge;
    return { mode: input.mode ?? "snippets", entries: await find(input.q, { ...opts, limit: input.limit, mode: input.mode, context: input.context, exec }, viewer) };
  },
};

// #290 그래프뷰 데이터(UI 전용, REST) — 활성 지식 노드(+단일 카테고리) + 지식↔지식 엣지. 전역/로컬 그래프를 클라가 그린다.
const knowledgeGraphInput = { limit: z.number().int().min(1).max(2000).optional() };
type KnowledgeGraphInput = z.infer<z.ZodObject<typeof knowledgeGraphInput>>;
export const knowledgeGraph: Capability = {
  name: "knowledge_graph",
  title: "지식 그래프",
  description: "활성 지식 노드(+단일 카테고리·type)와 지식↔지식 링크 엣지를 반환한다(그래프뷰 전용).",
  scope: "memory",
  input: knowledgeGraphInput,
  expose: {
    mcp: false,
    rest: [{ method: "GET", paths: ["/api/ui/knowledge-graph"],
      parse: (req) => ({ limit: req.query?.limit ? Number(req.query.limit) : undefined }) }],
  },
  handler: async (input: KnowledgeGraphInput, _user: LivelyUser, ctx?: CapabilityCtx) => await knowledgeGraphData(input.limit, ctx?.viewer ?? null),
};

// #551 페이지 트리(외부 미러) — 얕은 스켈레톤(name/title/parent/sort/lifecycle/kind) 전량. UI 전용(REST).
//  목록 cap(500) 우회: 본문 미포함이라 수천 행도 가볍다. 클라이언트(WIKI 탭 트리)가 조립.
const knowledgeTreeInput = {
  system: z.string().min(1).max(40).optional(),
  limit: z.number().int().min(1).max(50000).optional(),
};
type KnowledgeTreeInput = z.infer<z.ZodObject<typeof knowledgeTreeInput>>;
export const knowledgeTree: Capability = {
  name: "knowledge_tree",
  title: "지식 페이지 트리",
  description: "외부 미러(system)의 페이지 트리 스켈레톤(parent_name/sort 기반)을 반환한다(트리 뷰 전용).",
  scope: "memory",
  input: knowledgeTreeInput,
  expose: {
    mcp: false,
    rest: [{ method: "GET", paths: ["/api/ui/knowledge-tree"],
      parse: (req) => {
        const n = req.query?.limit ? Number(req.query.limit) : NaN;
        return {
          system: req.query?.system ? String(req.query.system) : undefined,
          limit: Number.isFinite(n) && n > 0 ? Math.trunc(n) : undefined, // NaN/음수 → 기본값(SQL LIMIT 오류 방지)
        };
      } }],
  },
  handler: async (input: KnowledgeTreeInput, _user: LivelyUser, ctx?: CapabilityCtx) => ({ entries: await knowledgeTreeData(input.system ?? "notion", input.limit, ctx?.viewer ?? null) }),
};

const knowledgeGetInput = {
  memory_of: z.string().min(1).max(128).optional().describe("사람의 개인 화면에서 자신의 대화 상대를 고를 때만 지정한다."),
  name: z.string().min(1).max(64),
  offset: z.number().int().min(1).optional().describe("부분읽기 시작 줄(1-based). offset/limit 둘 다 생략 시 전문"),
  limit: z.number().int().min(1).max(2000).optional().describe("부분읽기 줄 수(기본 200)"),
};
type KnowledgeGetInput = z.infer<z.ZodObject<typeof knowledgeGetInput>>;

// 상세 조회가 바깥에 묻는 조회 — **테스트 seam** 이다(운영 경로는 이 기본값을 그대로 쓴다).
//  형식 신호의 배선(검토 대기 제안이면 신호를 빼는 것 · 쓰기 게이트 · 최근 편집 판정)은 DB 없이는 핸들러째 돌려 볼 수 없어
//  갈아 끼울 자리를 둔다(read-get-handler.test.ts).
const getDeps = {
  assertInAppContext: assertKnowledgeInAppContext,
  canSee: canSeeKnowledge,
  get: getKnowledge,
  pendingRevision: pendingRevisionFor,
  writable: knowledgeWritable,
  loadFormat: getWritingFormat,
  now: (): number => Date.now(),
  //  모순 경고 · 검토 힌트 조회(knowledgeGetFlags) — 핸들러 시험이 DB 없이 돌게 같은 자리에서 갈아 끼운다.
  contradicts: contradictsWarning,
  reviewHints: async (name: string) => (await askApp("knowledge.reviewHints", { name })) ?? [],
};

/** 시험 전용 — 조회를 갈아 끼우고, 되돌리는 함수를 돌려준다. */
export function _setKnowledgeGetDepsForTest(over: Partial<typeof getDeps>): () => void {
  const prev = { ...getDeps };
  Object.assign(getDeps, over);
  return () => { Object.assign(getDeps, prev); };
}

export const knowledgeGet: Capability = {
  name: "knowledge_get",
  title: "지식 상세",
  meta: { "anthropic/alwaysLoad": true },   // 회수 진입점 — deferred 금지, 상시 로드(grep→get 루프 왕복 0)
  description: "지식 1건 + 매핑된 카테고리. **부분읽기**: offset(시작 줄,1-based)·limit(줄 수)로 본문을 줄 범위만 받는다(로컬 Read 패리티 — grep 스니펫의 L<n>: 를 그대로 조회). 둘 다 생략 시 전문. 응답 body_range 로 총줄수·다음 범위 파악. 조직 서술 형식에 어긋난 지식이면 style(count·findings·note — 지금 고치면 안 되는 글이면 edit_blocked 도)이 함께 오고, 다음 행동은 note 를 따른다. 조직이 형식 적용에서 뺀 지식(용어집·참조표 등)이면 style.exempt=true 가 오고, 그 글은 형식을 고치거나 나누지 않는다. " +
    "links.superseded 는 대체된 이웃(후속 superseded_by 포함)이다. 응답에 contradicts_warning(이 지식과 모순으로 이어진 지식)이나 review_hint(근거·코드가 바뀌어 다시 읽어 볼 발견)가 있으면 근거로 쓰기 전에 확인하라. knowledge.confidence 는 마지막으로 저장한 채널(human·ai·observed)이지 내용의 신뢰도가 아니다.",
  scope: "memory",
  input: knowledgeGetInput,
  expose: {
    mcp: true,
    rest: [{ method: "GET", paths: ["/api/ui/knowledge/:name"],
      parse: (req) => ({
        name: String(req.params?.name ?? ""),
        memory_of: req.query?.memory_of != null ? String(req.query.memory_of) : undefined,
        offset: req.query?.offset ? Number(req.query.offset) : undefined,
        limit: req.query?.limit ? Number(req.query.limit) : undefined,
      }) }],
  },
  handler: async (input: KnowledgeGetInput, user: LivelyUser, ctx?: CapabilityCtx) => {
    if (isMemoryName(input.name) || input.memory_of != null) {
      return knowledgeGetResult(await getMemory(user, ctx, input.name, input.memory_of), input, {}, { staged: true });
    }
    //  #5100 앱 맥락 범위 — 공개범위로는 보이는데 이 앱이 선언한 범위 밖이면 거절하고 기록한다(«없음» 과 다른 문구 — 범위를 잘못 적었는지 알게).
    await getDeps.assertInAppContext(String(input.name), ctx?.viewer ?? null, user, ctx, "knowledge_get");
    // 공개범위(#1291) — 전문을 돌려주는 자리라 **본문을 읽기 전에** 막는다(없는 문서와 같은 문구 = 존재 은닉).
    if (!(await getDeps.canSee(String(input.name), ctx?.viewer ?? null))) throw new Error(`지식 '${input.name}' 없음`);
    const knowledge = await getDeps.get(input.name, ctx?.viewer ?? null);
    if (!knowledge) throw new Error(`지식 '${input.name}' 없음`);
    if (isSessionCall(user, ctx)) void logKnowledgeSearch({ tool: "get", member: user.userId, session: ctx?.session, names: [input.name], versions:[knowledge.version] });
    // #783 이 지식에 검토 대기 중인 수정이 있으면 함께 알린다 — staged 면 "지금 보는 본문은 옛 승인본"이라는 뜻이라
    //  사람·에이전트가 그 사실을 모르고 덧쓰면 안 된다(웹 문서화면은 이 값으로 배너를 띄운다).
    const pendingRev = await getDeps.pendingRevision(input.name);
    const revInfo = pendingRev
      ? {
        pending_revision: {
          id: pendingRev.id, mode: pendingRev.mode, proposed_by: pendingRev.proposed_by,
          actor_kind: pendingRev.actor_kind, agent: pendingRev.agent, edits: pendingRev.edits,
          updated_at: pendingRev.updated_at,
          note: pendingRev.mode === "staged"
            ? "이 지식에는 검토 대기 중인 수정 제안이 있습니다 — 아래 본문은 아직 옛 승인본입니다(승인 시 교체)."
            : "이 지식의 최근 수정이 사람 검토 대기 중입니다 — 본문은 반영돼 있으나 되돌려질 수 있습니다.",
        },
      }
      : {};
    //  모순 경고 · 검토 힌트는 조립(knowledgeGetResult — DB 를 다시 읽지 않는다)과 따로 조회해 응답 끝에 붙인다.
    const flags = await knowledgeGetFlags(input.name, ctx?.viewer ?? null);
    const result = await knowledgeGetResult(knowledge, input, revInfo, {
      staged: pendingRev?.mode === "staged",
      editBlock: () => readEditBlock(knowledge, user, ctx),
      // 시점 표현 줄의 기준 날짜 — 그 줄이 처음 저장된 판의 날(감사 기록). 시점 위반이 있을 때만 조회한다.
      anchorsOf: () => knowledgeAnchors({ name: knowledge.name, body: knowledge.body_md ?? "", updatedAt: knowledge.updated_at }),
    }, getDeps.loadFormat);
    return { ...result, ...flags };
  },
};

/**
 * knowledge_get 에만 싣는 주의 표시 두 가지 — 검색 결과에는 싣지 않는다(검색은 후보를 훑는 단계고, 근거로 삼는 단계가 get 이다).
 *  · contradicts_warning: 이 지식과 contradicts 로 이어진 active 이웃(해제된 관리기 링크 제외). recheck=링크 이후 두 문서가 모두 고쳐짐.
 *  · review_hint: 이 지식에 열린 outdated · code_drift 발견.
 *  없으면 키를 싣지 않는다 — knowledge_get 은 세션마다 상시 불리므로 빈 키도 소음이다.
 */
//  조회 실패는 표시를 빼고 넘어간다 — 부가 표시 때문에 지식 본문을 못 읽게 되면 안 된다.
//  두 조회는 서로 기대지 않으므로 함께 띄운다 — 상시 로드 도구라 조회 하나만큼의 지연도 세션마다 쌓인다. 각자 catch 하므로 한쪽
//   실패가 다른 쪽을 버리지 않는다.
async function knowledgeGetFlags(name: string, viewer: Viewer | null): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  const [contra, hints] = await Promise.all([
    getDeps.contradicts(name, viewer).catch((e) => { logger.warn({ err: (e as Error)?.message, name }, "contradicts 경고 조회 실패 — 표시 없이 진행"); return []; }),
    getDeps.reviewHints(name).catch((e) => { logger.warn({ err: (e as Error)?.message, name }, "review_hint 조회 실패 — 표시 없이 진행"); return []; }),
  ]);
  if (contra.length) {
    out.contradicts_warning = {
      note: "이 지식과 모순으로 이어진 지식이 있다 — 근거로 쓰기 전에 양쪽을 대조하라. 모순이 아니면 links 의 각 링크를 그 from·to 그대로 knowledge_link(unlink, relation=contradicts) 로 해제하거나, 관리기 발견이면 반려한다. recheck=true 는 연결 뒤 두 문서가 모두 고쳐져 이미 풀렸을 수 있다는 뜻이다.",
      with: contra,
    };
  }
  if (hints.length) out.review_hint = hints;
  return out;
}

/**
 * 다른 편집자가 보호 창(24시간) 안에 고친 글인가. 마지막 저장이 같은 계정의 에이전트(MCP) 저장이면 아니다 — 자기가 방금 저장한
 *  글의 형식 안내를 받고 바로 고치는 게 기본 흐름이다. «내 마지막 저장» 은 updated_by 가 같고 confidence='ai'(upsertKnowledge 가
 *  저장 출처로 매번 덮는 값 — MCP 면 'ai')일 때다. 계정만 보면 그 사람이 웹에서 고치던 글을 자기 에이전트가 덮는다.
 *  형식 정리 저장(#1740 knowledge_save style_fix)의 보호 창과 같은 판정이다. 시각을 못 읽으면 최근으로 본다(isRecentlyEdited).
 */
export function editedByOtherRecently(
  k: { updated_at?: unknown; updated_by?: unknown; confidence?: unknown },
  actor: string | null | undefined,
  now: number | Date,
): boolean {
  const ownLast = !!actor && k.updated_by === actor && k.confidence === "ai";
  return !ownLast && isRecentlyEdited(k.updated_at as string | Date | null | undefined, now);
}

/**
 * 읽은 사람이 지금 이 지식의 형식을 고치면 안 되는 까닭(없으면 null) — 형식 신호의 note 가 «지금 고쳐라» 를 실을지 가른다.
 *  위반이 있을 때만 불린다(readStyleHint). 주입 문구(injection='always')는 readStyleHint 가 행으로 가른다.
 *  ① no_write — 안내를 따라도 막히는 사람: 읽기전용 세션(쓰기 도구가 등록조차 안 된다) · knowledge_save 가 도구 범위 밖인 앱·작업
 *     토큰 · 쓰기 게이트(assertKnowledgeWritable 과 같은 판정 — 공개범위, 주입 문구는 관리자만)를 못 넘는 사람.
 *  ② recently_edited — 다른 사람이 보호 창 안에 고친 글(editedByOtherRecently). 권한이 없으면 «나중에» 도 없으니 ①을 먼저 본다.
 */
async function readEditBlock(k: KnowledgeRow, user: LivelyUser, ctx: CapabilityCtx | undefined): Promise<ReadStyleEditBlock | null> {
  if (ctx?.readOnly) return "no_write";
  if (!(await appToolAllowed(user, "knowledge_save"))) return "no_write";
  if (!(await getDeps.writable(k.name, ctx?.viewer ?? null, user))) return "no_write";
  if (editedByOtherRecently(k, ctx?.actor ?? user?.userId ?? null, getDeps.now())) return "recently_edited";
  return null;
}

/** 조회한 지식으로 상세 응답을 조립한다(부분읽기·형식 신호). DB 를 다시 읽지 않는다. */
export async function knowledgeGetResult(
  knowledge: KnowledgeRow | Awaited<ReturnType<typeof getMemory>>,
  input: { offset?: number; limit?: number },
  revInfo: Record<string, unknown>,
  opts: { staged: boolean; editBlock?: () => Promise<ReadStyleEditBlock | null>; anchorsOf?: () => Promise<TimeAnchor[]> },
  loadFormat?: () => Promise<WritingFormat>,
): Promise<Record<string, unknown>> {
  // 형식 신호는 부분읽기로 자르기 전 전문으로 판정한다 — 잘린 범위만 보면 뒤쪽 위반을 놓친다. 그래서 부분읽기면 note 가
  //  «고치기 전에 전문을 읽어라» 를 더한다(위반 위치는 받은 줄 범위 밖일 수 있고, edit 의 앵커는 전문에서 찾는다).
  //  검토 대기 중인 수정 제안(staged)이 있으면 싣지 않는다. 그동안 edit·제목 변경이 409 로 막혀 안내를 따를 수 없다.
  const partial = input.offset != null || input.limit != null;
  const styleInfo = opts.staged || !("injection" in knowledge) ? {} : await readStyleHint(knowledge, loadFormat, { editBlock: opts.editBlock, partial, anchorsOf: opts.anchorsOf });
  if (!partial) return { knowledge, ...revInfo, ...styleInfo };
  // 부분읽기 — 본문을 줄 범위로 잘라 반환(전문 대신). body_range 로 위치·총량 표기.
  const lines = (knowledge.body_md ?? "").split("\n");
  const from = Math.max(1, input.offset ?? 1);
  const count = Math.min(input.limit ?? 200, 2000);
  const slice = lines.slice(from - 1, from - 1 + count);
  const to = from - 1 + slice.length;
  return {
    knowledge: { ...knowledge, body_md: slice.join("\n") },
    body_range: { from, to, returned: slice.length, total_lines: lines.length, has_more: to < lines.length },
    ...revInfo,
    ...styleInfo,
  };
}

// 정적 REST 경로(/knowledge/search·/knowledge/semantic·/knowledge/similar·/knowledge-graph·/knowledge-tree)
//  — /knowledge/:name 계열보다 **먼저** 마운트돼야 한다.
export const readStaticCapabilities: Capability[] = [
  knowledgeList, knowledgeGrep, knowledgeSearch, knowledgeSimilar, knowledgeGraph, knowledgeTree,
  knowledgeScreenSearch,   // #5169 화면 전용(맨 뒤 — 새 op 추가만이 표면 변화)
];
// /knowledge/:name — 위 정적 경로가 전부 등록된 뒤에 온다.
export const readNamedCapabilities: Capability[] = [knowledgeGet];
