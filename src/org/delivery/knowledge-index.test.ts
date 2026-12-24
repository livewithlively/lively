// buildKnowledgeIndex / substituteBlocks 단위 체크 — DB 불요(순수 함수). 테스트 러너 없이 node:assert 로 자급.
// 실행: npm run build && node dist/org/delivery/knowledge-index.test.js
// #335 재작성: 항상-주입의 '강제 규칙(R/${rules})' 경로는 폐기됐다(항상-주입 = 섹션 문서뿐). 이 파일은 남은
//  동적 치환(${team}/${categories}/${wiki})·발견 지도·마스킹·멱등(WYSIWYG byte-identical)을 검증한다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { sessionComputerNote } from "./computer-note.js";
import { buildKnowledgeIndex, substituteBlocks, effectiveSectionTemplate, isLockedSection, DEFAULT_CONTEXT_ONTOLOGY_GUIDE, CONTEXT_ONTOLOGY_GUIDE_SECTION, MEMBER_AI_CONNECTORS_GUIDE, fillMemberAiConnectorsLine, type CategoryMapEntry } from "./knowledge-index.js";
import type { KnowledgeRow } from "../../v6/knowledge-store.js";

let pass = 0;
const t = (name: string, fn: () => void): void => {
  fn();
  pass++;
  console.log(`ok  ${name}`);
};

// 최소 KnowledgeRow 팩토리(v6) — buildKnowledgeIndex/buildWikiBlock 가 읽는 필드만 명시 채움.
const unit = (over: Partial<KnowledgeRow>): KnowledgeRow => ({
  name: "u",
  injection: "recalled",
  provenance: "authored",
  title: null,
  body_md: "",
  lifecycle: "active",
  confidence: "human",
  source: "authored",
  version: 1,
  updated_at: "",
  sort: 0,
  ...over,
  summary: over.summary ?? null,
  is_wiki: over.is_wiki ?? false,
  is_folder: over.is_folder ?? false,   // #592 폴더 노드 — 인덱스 조립엔 무관(기본 false)
  searchable: over.searchable ?? true,  // #5169 검색 제외 — 인덱스 조립엔 무관(기본 검색 대상)
});

const category = (over: Partial<CategoryMapEntry>): CategoryMapEntry =>
  ({ key: "k", name: "n", active_units: 0, ...over });

// ── (a) #335: always 지식(비-섹션)은 더 이상 인덱스에 전문 주입되지 않는다(${rules} 폐기). 항상-주입은 섹션 문서뿐. ──
t("a: always 지식의 전문/제목은 인덱스에 주입되지 않는다('## 강제 규칙' 폐기)", () => {
  const idx = buildKnowledgeIndex([
    unit({ name: "rule-1", injection: "always", title: "푸시 전 빌드·린트", body_md: "push 전 반드시 빌드 + 린트 확인." }),
  ]);
  assert.ok(!idx.includes("## 강제 규칙"), "강제 규칙(R) 섹션은 더 이상 없음");
  assert.ok(!idx.includes("### 푸시 전 빌드·린트"), "always 지식 제목 미주입");
  assert.ok(!idx.includes("push 전 반드시 빌드 + 린트 확인"), "always 지식 전문 미주입");
});

// ── (rules-stale) 편집본 템플릿에 잔존한 ${rules} 는 리터럴로 노출되지 않고 빈 문자열로 정리된다. ──
t("rules-stale: 잔존 ${rules} 플레이스홀더는 빈 문자열로 제거(리터럴 노출 없음)", () => {
  const out = substituteBlocks("# 고정\n\n${rules}본문", {});
  assert.ok(!out.includes("${rules}"), "${rules} 리터럴이 남지 않음");
  assert.ok(out.includes("# 고정") && out.includes("본문"), "주변 텍스트는 보존");
});

// ── (team) ${team} 플레이스홀더가 팀 블록으로 치환되고, consumedTeam 으로 사용 여부를 알린다. ──
t("team: ${team} 치환 + consumedTeam 신호", () => {
  const consumedTeam = { v: false };
  const out = substituteBlocks("앞\n\n${team}\n\n뒤", { team: "## 우리 팀\n- 팀: 근로팀", consumedTeam });
  assert.ok(out.includes("## 우리 팀") && out.includes("- 팀: 근로팀"), "팀 블록 치환");
  assert.equal(consumedTeam.v, true, "consumedTeam.v=true (한 섹션이 ${team} 소비)");
  // 미사용 시 false 유지.
  const c2 = { v: false };
  substituteBlocks("팀 없음", { team: "## 우리 팀", consumedTeam: c2 });
  assert.equal(c2.v, false, "${team} 없는 템플릿이면 consumedTeam.v=false");
});

// ── (b) recalled 지식은 정적 주입하지 않는다(area 지도로 발견·검색 소환). 제목/본문/name 모두 미노출. ──
t("b: recalled 지식은 정적 주입 안 됨(제목·본문·name 미노출)", () => {
  const idx = buildKnowledgeIndex([
    unit({ name: "fixK1", injection: "recalled", title: "픽스처제목ZZK", body_md: "지식 본문" }),
    unit({ name: "fixH1", injection: "recalled", title: "픽스처제목ZZH", body_md: "절차 본문" }),
  ]);
  assert.ok(!idx.includes("fixK1") && !idx.includes("픽스처제목ZZK"), "recalled 는 정적 주입 안 됨");
  assert.ok(!idx.includes("픽스처제목ZZH"), "recalled 는 정적 주입 안 됨");
});

// ── (categories) 카테고리 지도 — 전 카테고리를 'key — name (active수)' 평면 목록으로(발견용, 들어온 순서 유지). ──
//  #1631: space 소제목(### product 등)은 사라졌다 — 축이 없는데 소제목만 남기면 없는 위계를 읽는 쪽에 가르친다.
t("categories: 카테고리 지도가 key — name (N) 평면 목록으로 렌더(space 소제목 없음)", () => {
  const idx = buildKnowledgeIndex([], [
    category({ key: "agent-gateway", name: "에이전트 게이트웨이", active_units: 8 }),
    category({ key: "gtm", name: "GTM", active_units: 16 }),
    category({ key: "audit-history", name: "감사 이력", active_units: 0 }),
  ]);
  assert.ok(idx.includes("## 카테고리\n"), "카테고리 지도 헤더");
  assert.ok(!/^### (product|business|system)$/m.test(idx), "space 소제목이 남으면 없는 위계를 가르친다");
  assert.ok(idx.includes("- agent-gateway — 에이전트 게이트웨이 (8)"), "active>0 은 (N) 표기");
  assert.ok(idx.includes("- gtm — GTM (16)"), "옛 business 축도 같은 목록에 나온다");
  assert.ok(idx.includes("- audit-history — 감사 이력"), "active=0 축도 완전성 위해 나열");
  assert.ok(!idx.includes("- audit-history — 감사 이력 (0)"), "active=0 은 (0) 미표기");
  assert.ok(idx.indexOf("- agent-gateway") < idx.indexOf("- gtm"), "들어온 순서를 뒤집지 않는다(정렬은 stable)");
});

t("categories: 카테고리가 하나도 없으면 머리글도 싣지 않고 핀은 그대로 싣는다 — 조직이 직접 적은 머리글은 건드리지 않는다(#6320)", () => {
  const pin = [unit({ name: "p", title: "고정", is_wiki: true })];
  assert.ok(!buildKnowledgeIndex([], []).includes("## 카테고리"), "빈 카테고리의 머리글");
  assert.ok(!buildKnowledgeIndex(pin, []).includes("## 카테고리") && buildKnowledgeIndex(pin, []).includes("- p — 고정"), "핀은 남는다");
  assert.equal(substituteBlocks("## 분류표\n${categories}끝", {}), "## 분류표\n끝");
});

t("wiki: is_wiki 핀이 ${wiki} 블록에 소환키·제목·category 로 인덱스됨(본문 제외)", () => {
  const idx = buildKnowledgeIndex(
    [
      unit({ name: "service-pivot", injection: "recalled", title: "서비스 피벗 전략", body_md: "본문비밀", is_wiki: true }),
      unit({ name: "not-pinned", injection: "recalled", title: "안핀됨", body_md: "안나와야", is_wiki: false }),
    ],
    [], "# T\n\n${wiki}\n\n## 끝",
    new Map([["service-pivot", "strategy-research-gtm"]]),
  );
  assert.ok(idx.includes("## WIKI 인덱스"), "WIKI 인덱스 헤더");
  assert.ok(idx.includes("- service-pivot — 서비스 피벗 전략 · strategy-research-gtm"), "핀: 소환키 — 제목 · category");
  assert.ok(!idx.includes("본문비밀"), "핀이라도 본문 제외(인덱스만)");
  assert.ok(!idx.includes("not-pinned") && !idx.includes("안핀됨"), "미핀은 wiki 블록에 없음");
});

// ── (wiki-b) ${wiki} 미배치 템플릿이면 핀이 있어도 미출력(opt-in 배치). ──
t("wiki-b: ${wiki} 미배치면 핀 지식이 있어도 주입 안 됨(opt-in 배치)", () => {
  const idx = buildKnowledgeIndex(
    [unit({ name: "pinned", injection: "recalled", title: "핀된것", is_wiki: true })],
    [], "# 고정\n\n본문없음",
    new Map([["pinned", "k"]]),
  );
  assert.ok(!idx.includes("WIKI 인덱스") && !idx.includes("pinned"), "${wiki} 없으면 핀도 미출력");
});

// ── (wiki-c) 대표 category 없는 핀은 ' · category' 칩 없이 '소환키 — 제목' 만. ──
t("wiki-c: 대표 category 없는 핀은 칩 없이 소환키 — 제목", () => {
  const idx = buildKnowledgeIndex(
    [unit({ name: "no-cat", injection: "recalled", title: "분류없음", is_wiki: true })],
    [], "${wiki}", new Map(),
  );
  assert.ok(idx.includes("- no-cat — 분류없음"), "칩 없이 소환키 — 제목");
  assert.ok(!idx.includes("분류없음 ·"), "칩 구분자 미출력");
});

// ── (guide) 찾기 · 기록 안내는 기본 템플릿에 항상 박힌다(빈 입력에도). ──
t("guide: 찾기 · 기록 안내가 항상 주입된다(빈 입력에도)", () => {
  const idx = buildKnowledgeIndex([], []);
  assert.ok(idx.includes("## 라이블리 쓰는 법") && idx.includes("**찾기**") && idx.includes("**기록**"), "사용 안내의 두 묶음");
  for (const tool of ["knowledge_search", "knowledge_get", "source_list", "knowledge_save", "activity_log", "source_save"]) assert.ok(idx.includes(`\`${tool}\``), `처음 부를 도구의 이름: ${tool}`);
  // #533 의 REST 안내는 도구마다 그 설명 끝의 «REST 등가» 줄이 말한다(#6320 — 매 세션 싣던 것을 걷었다).
  assert.ok(!idx.includes("클릭업"), "쓰지 않는 고객이 있는 도구 이름을 기본 문구에 적지 않는다");
  assert.ok(!idx.includes("/api/ui/"), "REST 주소는 도구 설명에 있다 — 시작 문구에 다시 싣지 않는다");
});

// ── (mask) H1-b 시크릿 출력게이트: 동적 블록(카테고리 표시명)·템플릿 본문의 시크릿이 [REDACTED] 로 마스킹(서빙=throw 금지). ──
t("mask: 카테고리 표시명·템플릿 본문의 토큰이 [REDACTED] 로 마스킹", () => {
  const idx = buildKnowledgeIndex(
    [], [category({ key: "k", name: "area 이름 lvk_zyxwvutsrqponmlkjihgfedcba" })],
    "키 sk-ABCDEFGHIJKLMNOP1234 가 템플릿에\n\n${categories}",
  );
  assert.ok(!idx.includes("lvk_zyxwvutsrqponmlkjihgfedcba"), "카테고리 표시명 토큰 마스킹");
  assert.ok(!idx.includes("sk-ABCDEFGHIJKLMNOP1234"), "템플릿 본문 토큰 마스킹");
  assert.ok(idx.includes("[REDACTED]"), "마스킹 토큰");
});

t("mask: 시크릿 없는 정상 입력은 마스킹 없이 원문 유지", () => {
  const idx = buildKnowledgeIndex([], [category({ key: "billing", name: "결제" })]);
  assert.ok(!idx.includes("[REDACTED]"));
  assert.ok(idx.includes("- billing — 결제"));
});

// ── (idem) WYSIWYG 불변식: 같은 입력 → byte-identical, 헤더 중복 누적 0. ──
t("idem: 멱등 — 같은 입력 2회 호출 byte-identical(중복 누적 0)", () => {
  const amap = [category({ key: "k1", name: "n1", active_units: 3 })];
  const a = buildKnowledgeIndex([], amap);
  const b = buildKnowledgeIndex([], amap);
  assert.equal(a, b, "동일 입력은 동일 출력(결정적 = WYSIWYG byte-identical)");
  // #906: '# Knowledge Index' H1 제거 — 이 템플릿은 주입 블록의 한 섹션이라 문서 제목이 필요 없고, org DB 섹션엔
  //  원래 없어서 코드↔DB 드리프트의 한 축이었다. 0개로 못박아 무심코 되살아나는 걸 막는다(중복 누적 가드는 아래 3줄이 유지).
  assert.equal((a.match(/# Knowledge Index/g) ?? []).length, 0, "H1 헤더 없음(#906 — 코드↔DB 통일)");
  assert.equal((a.match(/## 강제 규칙/g) ?? []).length, 0, "강제 규칙 섹션은 폐기(0개)");
  assert.equal((a.match(/## 카테고리/g) ?? []).length, 1, "카테고리 지도 헤더 1개");
  assert.equal((a.match(/## 라이블리 쓰는 법/g) ?? []).length, 1, "사용 안내 헤더 1개");
});

// ── (#1245) 잠금(제품 소유) 섹션 — 사양: 본문은 항상 코드 기본값(행 무시), org 는 주입 여부만 정한다. ──
//  엣지 표(스크래치 spec.md)의 행 1~11 을 전부 시나리오로. GUIDE = 잠금 키(현재 유일).
const GUIDE = CONTEXT_ONTOLOGY_GUIDE_SECTION;
t("lock 표1-3: 잠금 키는 행 상태(스냅샷/빈 행/행 없음)와 무관하게 항상 코드 기본값 — 행 동결 드리프트(#537/#1242) 차단", () => {
  assert.equal(effectiveSectionTemplate(GUIDE, "## 옛날에 복사된 스냅샷 본문", true), DEFAULT_CONTEXT_ONTOLOGY_GUIDE, "표1: 스냅샷 행 무시");
  assert.equal(effectiveSectionTemplate(GUIDE, "", true), DEFAULT_CONTEXT_ONTOLOGY_GUIDE, "표2: 빈 행도 기본값");
  assert.equal(effectiveSectionTemplate(GUIDE, null, true), DEFAULT_CONTEXT_ONTOLOGY_GUIDE, "표3: 행 없음(null)도 기본값");
  assert.equal(effectiveSectionTemplate(GUIDE, undefined, true), DEFAULT_CONTEXT_ONTOLOGY_GUIDE, "표3: undefined 도 기본값");
});

t("lock 표4: 주입 토글 off 면 잠금 섹션은 null(미주입) — 행 본문이 있어도", () => {
  assert.equal(effectiveSectionTemplate(GUIDE, "무엇이든", false), null);
  assert.equal(effectiveSectionTemplate(GUIDE, null, false), null);
});

t("lock 표5-8: 일반 섹션은 행 본문 그대로(토글 무관) — 잠금은 가이드 키에만 국한", () => {
  assert.equal(effectiveSectionTemplate("org-defaults", "조직 본문", false), "조직 본문", "표5: 토글 off 여도 렌더");
  assert.equal(effectiveSectionTemplate("org-defaults", "조직 본문", true), "조직 본문", "표6");
  assert.equal(effectiveSectionTemplate("custom-sec", null, true), null, "표7: 행 없음 → 렌더 없음");
  const empty = effectiveSectionTemplate("custom-sec", "", true);
  assert.ok(!empty || !empty.trim(), "표8: 빈 행 → 렌더 없음(빈 값)");
});

t("lock 표9-10: 잠금 판정은 가이드 키 정확 일치만 — org-defaults·임의 키·대소문자 변형은 일반", () => {
  assert.ok(isLockedSection(GUIDE), "표9: 가이드 키는 잠금");
  assert.ok(!isLockedSection("org-defaults"), "표9: 조직 섹션은 잠금 아님(계속 편집 가능)");
  assert.ok(!isLockedSection("custom-sec"), "표9: 임의 키 아님");
  assert.ok(!isLockedSection(""), "표9: 빈 키 아님");
  assert.ok(!isLockedSection("Context-Ontology-Guide"), "표10: 대소문자 변형은 정확 일치 실패 → 일반 취급");
  assert.equal(effectiveSectionTemplate("Context-Ontology-Guide", "x", true), "x", "표10: 변형 키는 일반 규칙(행 본문)");
});

t("lock 표11: 코드 기본 가이드에 외부 MCP 라우팅 줄 자리(#1242 → #4427)·플레이스홀더가 실려 있다(릴리스=갱신의 내용 검증)", () => {
  assert.ok(DEFAULT_CONTEXT_ONTOLOGY_GUIDE.includes("${member_ai_connectors}"), "외부 서비스 MCP 줄 자리(정책으로 채운다)");
  assert.ok(DEFAULT_CONTEXT_ONTOLOGY_GUIDE.includes("${categories}"), "카테고리 플레이스홀더 보존");
  assert.ok(DEFAULT_CONTEXT_ONTOLOGY_GUIDE.includes("${wiki}"), "위키 플레이스홀더 보존");
});

// ── (#4427 · #4213 T6) 외부 서비스 MCP 줄 — 구성원 AI 계정(Claude) 커넥터 정책으로 두 벌 중 하나 ──
//  G1 기본 가이드: 자리 한 번 · 옛 «폴백했음을 밝힌다» 문장 없음   G2 정책 생략·true → 허용 줄   G3 false → 막음 줄 · 허용 줄 없음
//  G4 두 줄 모두 «같은 서비스면 ext__» 를 지킨다   G5 렌더 결과에 자리 문자열이 안 남는다   G6 buildKnowledgeIndex 가 정책을 넘긴다
//  G7 fill 은 다른 자리(${categories}·${wiki})를 건드리지 않는다
t("G1 기본 가이드에 외부 서비스 MCP 줄 자리가 정확히 한 번 · 옛 폴백 문장은 없다", () => {
  assert.equal(DEFAULT_CONTEXT_ONTOLOGY_GUIDE.split("${member_ai_connectors}").length - 1, 1);
  const rendered = substituteBlocks(DEFAULT_CONTEXT_ONTOLOGY_GUIDE, {});
  assert.ok(!rendered.includes("폴백했음을 답변에 밝힌다"), "허용이 기본이 되며 걷은 문장이 남아 있다");
});

t("G2 정책을 안 주거나 true 면 허용 줄 — 라이블리에 없으면 본인 Claude 커넥터 1순위", () => {
  for (const o of [{}, { memberAiConnectorsAllowed: true }]) {
    const r = substituteBlocks(DEFAULT_CONTEXT_ONTOLOGY_GUIDE, o);
    assert.ok(r.includes("본인의 Claude 커넥터(`mcp__claude_ai_*`)를 쓴다"), JSON.stringify(o));
    assert.ok(!r.includes("만 쓴다(관리자 정책)"), JSON.stringify(o));
  }
});

t("G3 정책이 false 면 막음 줄 — ext__ 만, 허용 줄은 없다", () => {
  const r = substituteBlocks(DEFAULT_CONTEXT_ONTOLOGY_GUIDE, { memberAiConnectorsAllowed: false });
  assert.ok(r.includes("만 쓴다(관리자 정책)"));
  assert.ok(r.includes("보여도 쓰지 않는다"));
  assert.ok(!r.includes("본인의 Claude 커넥터"), "막았는데 허용 줄이 남았다");
});

t("G4 두 줄 모두 «같은 서비스면 조직 연결» 을 지키고, 기본 연결(slack_* …)과 프록시(ext__*)의 이름을 함께 적는다(#1242 · #6320)", () => {
  assert.ok(MEMBER_AI_CONNECTORS_GUIDE.allowed.includes("개인 커넥터가 함께 보여도 조직 연결을 쓴다"));
  assert.ok(MEMBER_AI_CONNECTORS_GUIDE.blocked.includes("조직이 연결한 lively 도구"));
  for (const line of [MEMBER_AI_CONNECTORS_GUIDE.allowed, MEMBER_AI_CONNECTORS_GUIDE.blocked]) assert.ok(line.includes("`slack_*`") && line.includes("`ext__*`"), line);
});

t("G5 어느 정책이든 렌더 결과에 자리 문자열이 남지 않는다", () => {
  for (const allowed of [true, false, undefined]) {
    assert.ok(!substituteBlocks(DEFAULT_CONTEXT_ONTOLOGY_GUIDE, { memberAiConnectorsAllowed: allowed }).includes("${member_ai_connectors}"), String(allowed));
  }
});

t("G6 buildKnowledgeIndex 가 정책을 그대로 넘긴다(발행물·미리보기 경로)", () => {
  assert.ok(buildKnowledgeIndex([], [], undefined, new Map(), { memberAiConnectorsAllowed: false }).includes("만 쓴다(관리자 정책)"));
  assert.ok(buildKnowledgeIndex([], []).includes("본인의 Claude 커넥터"), "정책 생략 = 허용");
});

t("G7 fillMemberAiConnectorsLine 은 다른 자리를 건드리지 않는다(관리 화면은 그 둘을 자리 그대로 보여 준다)", () => {
  const f = fillMemberAiConnectorsLine(DEFAULT_CONTEXT_ONTOLOGY_GUIDE, false);
  assert.ok(f.includes("${categories}") && f.includes("${wiki}"));
  assert.ok(f.includes(MEMBER_AI_CONNECTORS_GUIDE.blocked) && !f.includes("${member_ai_connectors}"));
});

// ── (#6320) 크기 — 하네스가 세션 시작 훅의 출력을 자르므로(#4503 — Claude Code 10,000자 · Codex 10,000바이트) 기본 문구가 자리를 다 쓰면
//  뒤에 오는 조직 문구와 개인 규칙이 잘린다. 이 상한에 걸리면 숫자를 올리지 말고, 도구 하나에만 필요한 말을 그 도구의 설명으로 옮긴다. ──
const bytes = (s: string): number => Buffer.byteLength(s, "utf8");
t("size: 제품 기본 안내는 2,600바이트, 컴퓨터 안내는 700바이트를 넘지 않는다", () => {
  for (const allowed of [true, false]) {
    const n = bytes(buildKnowledgeIndex([], [], undefined, new Map(), { memberAiConnectorsAllowed: allowed }));
    assert.ok(n <= 2_600, `기본 안내(커넥터 ${allowed ? "허용" : "막음"}) ${n}바이트`);
  }
  assert.ok(bytes(sessionComputerNote(true)) <= 700, `컴퓨터 안내 ${bytes(sessionComputerNote(true))}바이트`);
});

t("size: 핀의 제목은 60자까지만 싣고 핀은 하나도 빼지 않는다 — 짧은 제목은 그대로", () => {
  const long = "가".repeat(200), exact = "나".repeat(60);
  const pins = Array.from({ length: 40 }, (_, i) => unit({ name: `pin-${i}`, title: i === 0 ? exact : long, is_wiki: true }));
  const idx = buildKnowledgeIndex(pins, []);
  for (let i = 0; i < 40; i++) assert.ok(idx.includes(`- pin-${i} — `), `핀 ${i} 이 빠졌다`);
  assert.ok(idx.includes(`- pin-0 — ${exact}\n`), "60자 제목은 자르지 않는다");
  assert.ok(idx.includes(`- pin-1 — ${"가".repeat(60)}…`) && !idx.includes("가".repeat(61)), "긴 제목은 앞 60자");
  assert.ok(buildKnowledgeIndex([unit({ name: "e", title: "😀".repeat(61), is_wiki: true })], []).includes(`${"😀".repeat(60)}…`), "글자를 반으로 자르지 않는다");
});

// ── (#1247 E9) ${wiki} 소스 배선 — 세 표면이 '핀 전량 조회'를 넘겨야 한다. ──
//  buildWikiBlock 의 is_wiki 필터는 **방어용**이지 선별 장치가 아니다. 여기에 일반 목록의 한 페이지를 넘기면
//  그 페이지 안에서만 골라, 창 밖 핀이 인덱스에서 조용히 빠진다 — 2026-07-29 실제 사고(고객사 A 실박스:
//  활성 1,173건 → 핀 3건 중 1건만 주입). 렌더는 순수함수라 이 오배선을 스스로 감지할 수 없고,
//  세 표면 중 하나만 되돌아가도 "미리보기는 맞는데 주입은 틀린" 상태가 되어 사람이 고쳐졌다고 오판한다.
//  그래서 배선을 텍스트로 못 박는다(선례: deploy/journal-access-order.test.mjs — 조용한 no-op 배치를 락).
{
  const here = dirname(fileURLToPath(import.meta.url));          // dist/org/delivery → 레포 루트
  const srcOf = (rel: string): string => readFileSync(join(here, "..", "..", "..", "src", rel), "utf8");
  const SURFACES: [string, string][] = [
    ["org/delivery/publish.ts", "세션 주입(previewMemberContext → SessionStart 훅)"],
    ["capabilities/delivery/org-content.ts", "관리탭 미리보기(org_guide_preview)"], // #1313 R26: delivery.ts 도메인 분할로 이동
    ["org/delivery/knowledge-index.ts", "발행물(knowledge-index.md)"],
  ];
  for (const [rel, what] of SURFACES) {
    t(`#1247 E9: ${what} 의 \${wiki} 소스 = 핀 전량(listWikiPins)`, () => {
      const src = srcOf(rel);
      assert.match(src, /listWikiPins\(/, `${rel}: 핀 전량 조회를 안 쓰면 창 밖 핀이 주입에서 빠진다`);
      assert.doesNotMatch(src, /listKnowledge\(\s*\{[^}]*limit:\s*500/,
        `${rel}: 일반 목록 500건 페이지를 다시 넘기면 #1247 로 되돌아간다`);
    });
  }
}

console.log(`\n${pass} checks passed`);
