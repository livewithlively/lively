// 조직 서술 형식 블록(buildWritingGuideBlock)이 적용 표면(apply_to)을 보는가 — 2026-10-14 리뷰 G.
//  실행: npm run build && node dist/org/policies/writing-format.test.js
//
//  회귀 대상: 표면을 전부 끈 조직(apply_to: [])이나 지식을 뺀 조직에도 세션 주입·증류 프롬프트에 «저장 거부» 예고가 실리는 것.
//   그 조직에서 그 저장은 판정조차 하지 않으므로 예고는 거짓 안내다 — 에이전트는 걸리지도 않는 규칙에 맞추느라 글을 고친다.
//
//  엣지 표(입력 조합 × 기대):
//   G1 | 꺼짐(enabled=false) · 표면 무관                       | "" (켜지 않은 조직의 주입은 바이트 그대로)
//   G2 | 켜짐 · apply_to=[] · 표면 안 줌(세션 주입)             | ""
//   G3 | 켜짐 · apply_to=[] · knowledge                         | ""
//   G4 | 켜짐 · apply_to=[activity, project] · knowledge        | "" (증류기는 지식을 저장한다)
//   G5 | 켜짐 · apply_to=[activity] · 표면 안 줌                | 블록(세션은 작업기록도 쓴다)
//   G6 | 켜짐 · apply_to=[knowledge] · knowledge                | 블록 — 가이드 · 거부 규칙 · 금지어
//   G7 | 켜짐 · apply_to 기본(전부) · 표면 안 줌 / knowledge    | 같은 블록(표면 인자는 거르기만 하고 글을 바꾸지 않는다)
import assert from "node:assert/strict";
import { buildWritingGuideBlock, inExemptList, isExemptKnowledge, mergeWritingFormatRaw, resolveWritingFormat } from "./writing-format.js";

let pass = 0;
const t = (name: string, fn: () => void): void => { fn(); pass++; console.log(`ok  ${name}`); };

const RULES = { local_path: "reject" as const };
const TERMS = ["review-gate"];
const on = (apply_to?: string[]) => resolveWritingFormat({ enabled: true, rules: RULES, forbid_terms: TERMS, ...(apply_to ? { apply_to } : {}) });

t("G1 꺼진 조직은 표면과 상관없이 빈 글", () => {
  const off = resolveWritingFormat({ enabled: false, rules: RULES, forbid_terms: TERMS });
  assert.equal(buildWritingGuideBlock(off), "");
  assert.equal(buildWritingGuideBlock(off, "knowledge"), "");
});

t("G2 표면을 전부 끈 조직(apply_to: [])은 세션 주입에도 블록이 없다", () => {
  assert.equal(on([]).apply_to.length, 0, "전제: 빈 표면이 그대로 해석된다");
  assert.equal(buildWritingGuideBlock(on([])), "");
});

t("G3 표면을 전부 끈 조직은 증류 프롬프트(knowledge)에도 블록이 없다", () => {
  assert.equal(buildWritingGuideBlock(on([]), "knowledge"), "");
});

t("G4 지식을 뺀 조직은 knowledge 표면 블록이 없다", () => {
  assert.equal(buildWritingGuideBlock(on(["activity", "project"]), "knowledge"), "");
});

t("G5 작업기록만 켠 조직도 세션 주입(표면 안 줌)에는 블록이 실린다", () => {
  const b = buildWritingGuideBlock(on(["activity"]));
  assert.ok(b.startsWith(on(["activity"]).guide_md.trim()), b);
});

t("G6 지식을 켠 조직의 knowledge 블록 — 가이드 · 거부 규칙 · 금지어", () => {
  const fmt = on(["knowledge"]);
  const b = buildWritingGuideBlock(fmt, "knowledge");
  assert.ok(b.startsWith(fmt.guide_md.trim()));
  assert.match(b, /저장 거부.*local_path/);
  assert.match(b, /review-gate/);
});

t("G7 표면 인자는 거르기만 한다 — 전부 켠 조직은 세션 블록과 knowledge 블록이 같다", () => {
  const fmt = on();
  assert.deepEqual(fmt.apply_to, ["knowledge", "activity", "project"], "전제: 기본 표면은 전부");
  const session = buildWritingGuideBlock(fmt);
  assert.notEqual(session, "");
  assert.equal(buildWritingGuideBlock(fmt, "knowledge"), session);
  assert.equal(buildWritingGuideBlock(fmt, "project"), session);
});

// ── 형식 제외 지식(exempt_knowledge) — 용어집·참조표처럼 길이·구성이 그 문서의 쓰임인 글(신고 2026-11-30) ──
//  엣지 표(입력 × 기대):
//   X1 | 목록 없음(기본)                                  | 어떤 이름도 제외 아님 · 주입 블록은 목록 없는 조직과 글자까지 같다
//   X2 | 목록에 든 이름 · 켜짐 · 지식 적용                 | 제외
//   X3 | 목록에 든 이름 · 꺼짐 / 지식 미적용               | isExemptKnowledge=false(판정이 없으니 «뺐다» 도 없다) · inExemptList=true
//   X4 | 이름의 앞뒤 공백 · 대소문자 · 부분일치            | 공백은 걷고 견준다 · 대소문자·부분일치는 다른 이름
//   X5 | 잡값(문자열 아님 · 빈 값 · 65자 · 중복 · 배열 아님) | 버린다 — 배열이 아니면 기본값(빈 목록)
//   X6 | patch 로 넣기 · 다른 칸만 patch · 빈 배열 patch    | 전체 교체 · 보존 · 비움
//   X7 | 주입 블록 — 목록 있음 / 30개 초과 / 지식 미적용    | 이름과 «나누지 않는다» · 넘는 몫은 건수 · 안 싣는다
t("X1 목록이 없으면 어떤 지식도 제외가 아니고 주입 블록도 그대로다", () => {
  const fmt = on();
  assert.deepEqual(fmt.exempt_knowledge, []);
  assert.equal(isExemptKnowledge(fmt, "terminology"), false);
  assert.equal(buildWritingGuideBlock(fmt), buildWritingGuideBlock(resolveWritingFormat({ enabled: true, rules: RULES, forbid_terms: TERMS, exempt_knowledge: [] })));
  assert.doesNotMatch(buildWritingGuideBlock(fmt), /형식 적용에서 뺐다/);
});
t("X2 목록에 든 이름은 제외다 — 켜져 있고 지식에 형식을 적용하는 조직에서", () => {
  const fmt = resolveWritingFormat({ enabled: true, exempt_knowledge: ["terminology", "code-table"] });
  assert.equal(isExemptKnowledge(fmt, "terminology"), true);
  assert.equal(isExemptKnowledge(fmt, "code-table"), true);
  assert.equal(isExemptKnowledge(fmt, "deploy-note"), false);
  assert.equal(isExemptKnowledge(fmt, null), false);
  assert.equal(isExemptKnowledge(fmt, ""), false);
});
t("X3 꺼진 조직·지식에 형식을 적용하지 않는 조직은 isExemptKnowledge 가 false 다(목록에는 든 채로)", () => {
  const off = resolveWritingFormat({ exempt_knowledge: ["terminology"] });
  const noKnowledge = resolveWritingFormat({ enabled: true, apply_to: ["activity"], exempt_knowledge: ["terminology"] });
  for (const fmt of [off, noKnowledge]) {
    assert.equal(isExemptKnowledge(fmt, "terminology"), false);
    assert.equal(inExemptList(fmt, "terminology"), true);
  }
});
t("X4 이름은 글자 그대로 견준다 — 앞뒤 공백만 걷는다", () => {
  const fmt = resolveWritingFormat({ enabled: true, exempt_knowledge: ["  terminology  "] });
  assert.deepEqual(fmt.exempt_knowledge, ["terminology"]);
  assert.equal(isExemptKnowledge(fmt, " terminology "), true);
  assert.equal(isExemptKnowledge(fmt, "Terminology"), false);
  assert.equal(isExemptKnowledge(fmt, "terminology-v2"), false);
  assert.equal(isExemptKnowledge(fmt, "term"), false);
});
t("X5 잡값은 버리고, 배열이 아니면 빈 목록이다", () => {
  const fmt = resolveWritingFormat({ enabled: true, exempt_knowledge: ["a", 3, "", "  ", "a", "x".repeat(65), "x".repeat(64), null] });
  assert.deepEqual(fmt.exempt_knowledge, ["a", "x".repeat(64)]);
  assert.deepEqual(resolveWritingFormat({ enabled: true, exempt_knowledge: "terminology" }).exempt_knowledge, []);
  assert.equal(resolveWritingFormat({ exempt_knowledge: Array.from({ length: 700 }, (_, i) => `k${i}`) }).exempt_knowledge.length, 500);
});
t("X6 patch — 넣으면 전체 교체 · 다른 칸만 바꾸면 보존 · 빈 배열이면 비운다", () => {
  const a = mergeWritingFormatRaw({ enabled: true }, { exempt_knowledge: ["terminology"] });
  assert.deepEqual(a.exempt_knowledge, ["terminology"]);
  const b = mergeWritingFormatRaw(a, { exempt_knowledge: ["code-table"] });
  assert.deepEqual(b.exempt_knowledge, ["code-table"], "병합이 아니라 전체 교체");
  const c = mergeWritingFormatRaw(b, { register: "polite" });
  assert.deepEqual(c.exempt_knowledge, ["code-table"], "다른 칸의 patch 가 목록을 지우면 안 된다");
  assert.deepEqual(mergeWritingFormatRaw(c, { exempt_knowledge: [] }).exempt_knowledge, []);
  assert.equal("exempt_knowledge" in mergeWritingFormatRaw({ enabled: true }, { register: "polite" }), false, "안 건드린 칸을 원본에 굳히지 않는다");
});
t("X7 주입 블록 — 제외 지식의 이름과 «고치거나 나누지 않는다» 를 싣고, 30개를 넘는 몫은 건수로, 지식 미적용 조직엔 안 싣는다", () => {
  const few = buildWritingGuideBlock(resolveWritingFormat({ enabled: true, exempt_knowledge: ["terminology", "code-table"] }));
  assert.match(few, /terminology, code-table/);
  assert.match(few, /형식을 고치거나 나누지 않는다/);
  const many = buildWritingGuideBlock(resolveWritingFormat({ enabled: true, exempt_knowledge: Array.from({ length: 33 }, (_, i) => `k${i}`) }));
  assert.match(many, /k29 외 3건/);
  assert.doesNotMatch(many, /k30/);
  const noKnowledge = buildWritingGuideBlock(resolveWritingFormat({ enabled: true, apply_to: ["activity"], exempt_knowledge: ["terminology"] }));
  assert.notEqual(noKnowledge, "");
  assert.doesNotMatch(noKnowledge, /terminology/);
});

console.log(`writing-format: ${pass} passed`);
