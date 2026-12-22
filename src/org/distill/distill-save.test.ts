// #6112 · #6113 증류 배치 세션의 저장 규약 — 순수 함수(distill-save.ts). 핸들러 · DB 를 지나는 판정은 distill-save.pg-test.mjs.
//  행 번호(D · E)는 사양 엣지 표의 행이다.
import test from "node:test";
import assert from "node:assert/strict";
import { distillReplaceRefusal, slimDistillSaveResponse } from "./distill-save.js";

test("D1 · E11 — 거절 문장: 이름 · 판 · 줄과 고치는 길(append · edit · 다른 name)을 담는다 · 모르면 괄호 없이", () => {
  const m = distillReplaceRefusal({ label: "증류 배치", name: "node-automation-infra-design-6097", version: 3, lines: 120 });
  assert.match(m, /'node-automation-infra-design-6097'\(판 3 · 120줄\)/);
  assert.match(m, /mode='append'/);
  assert.match(m, /mode='edit'/);
  assert.match(m, /edits=\[\{old, new\}\]/);
  assert.match(m, /아무것도 저장하지 않았습니다/, "모델이 «저장됐나» 를 다시 확인하러 가지 않게");
  assert.match(m, /derived_from/, "다시 저장할 때 연결을 빠뜨리지 않게");
  assert.match(m, /다른 name/, "이름이 우연히 겹친 새 지식이면 다른 이름으로");
  const bare = distillReplaceRefusal({ label: "증류 배치", name: "x", version: null, lines: null });
  assert.match(bare, /지식 'x' 을/, "E11 판·줄을 모르면 괄호를 비워 두지 않는다");
  assert.ok(!bare.includes("()"));
});

// 종전 응답의 모양 — authoring.ts 신규 저장 분기(지식 행 전체 + 분류 점검 + 링크 결과 + 근거 연결).
const knowledgeRow = {
  name: "deploy-retry-rule", title: "결정: 배포 재시도는 3회", body_md: "본문 ".repeat(800), injection: "recalled", provenance: "authored",
  lifecycle: "active", supersedes: null, superseded_by: null, confidence: "ai", source: "authored", external_system: null, external_instance: null,
  external_id: null, external_url: null, occurred_at: null, last_synced_at: null, as_of: null, parent_name: null, summary: null, author: null,
  source_ref: null, sort: 0, is_wiki: false, searchable: true, type: "decision", is_folder: false, visibility: "open", version: 1,
  created_at: "2026-12-11T10:00:00.000Z", updated_at: "2026-12-11T10:00:00.000Z", updated_by: "wonjoon-jang",
};
const full = {
  knowledge: knowledgeRow,
  wikilinks: { linked: ["deploy-runbook", "ci-policy"], unmatched: ["no-such-doc"] },
  wikilink_warning: "⚠ 본문의 [[링크]] 중 1건이 실재하지 않는 지식을 가리켜 …",
  derived: { linked: 2, visibility: "open", audience: 0 },
  warning: "자료 #12 는 이미 다른 지식에 증류돼 있습니다 …",
  classification: { category: { key: "runtime-ops", name: "실행 인프라", should: "정의 ".repeat(300) }, nearer: null, note: "저장된 분류 [실행 인프라] 의 정의입니다 …" },
  seed_warning: "⚠ 시딩 런북 …",
  style: { findings: [{ rule: "lead_missing" }], introduced: ["lead_missing"], legacy: [], note: "형식 …", guide_md: "가이드" },
  capped: { title: { from: 250, to: 200 } },
  similar: [{ name: "deploy-retry", title: "배포 재시도", score: 0.8 }],
  similar_note: "⚠ 비슷한 기존 지식이 있습니다 …",
  future_field: "새로 생긴 칸",
};

test("E1 · E2 · E4 · E5 · E9 — 신규 저장 응답: 지식 행은 이름·판·생애주기만 · 다음 행동에 쓰이는 칸은 그대로 · 나머지는 뺀다", () => {
  const s = slimDistillSaveResponse(full) as Record<string, unknown>;
  assert.deepEqual(s.knowledge, { name: "deploy-retry-rule", version: 1, lifecycle: "active" }, "E1");
  for (const k of ["wikilink_warning", "derived", "warning", "style", "capped", "similar", "similar_note"] as const) {
    assert.deepEqual(s[k], (full as Record<string, unknown>)[k], `E5 ${k} 는 그대로`);
  }
  assert.equal("wikilinks" in s, false, "E4 정상 연결 목록은 뺀다");
  assert.equal("classification" in s, false, "E2 더 가까운 분류가 없으면 정의 전문째 뺀다");
  assert.equal("seed_warning" in s, false, "E9");
  assert.equal("future_field" in s, false, "E9 모르는 칸은 뺀다 — 넣으려면 목록에 적는다");
  assert.ok(JSON.stringify(s).length * 5 < JSON.stringify(full).length, "응답이 크게 준다(본문 · 정의 전문이 빠진다)");
});

test("E3 — «더 가까운 분류» 경고가 있으면 그 경고만 남긴다(정의 전문 없이)", () => {
  const nearer = { key: "context-distill", name: "증류", margin: 0.12 };
  const s = slimDistillSaveResponse({ ...full, classification: { ...full.classification, nearer, note: "⚠ 이 지식은 [실행 인프라] 보다 [증류] 의 정의에 더 가깝습니다" } }) as Record<string, unknown>;
  assert.deepEqual(s.classification, { nearer, note: "⚠ 이 지식은 [실행 인프라] 보다 [증류] 의 정의에 더 가깝습니다" });
});

test("E5 — 검토 대기 · 공개범위 · 검색 제외 · 주인 라벨 칸도 그대로", () => {
  const extra = {
    gate: { action: "confirm", state: "pending", rule_id: 7, note: "검토 대기(pending)로 저장됐습니다" },
    visibility: { level: "members", via_project_list: 3, note: "…" },
    searchable: { value: false, changed: true, note: "…" },
    owner_agent: "agile",
  };
  const s = slimDistillSaveResponse({ ...full, ...extra }) as Record<string, unknown>;
  for (const [k, v] of Object.entries(extra)) assert.deepEqual(s[k], v, k);
});

test("E6 — append 응답: 지식은 이름·판·생애주기만 · 증분 안내(appended)는 뺀다", () => {
  const { body_md: _b, ...rest } = knowledgeRow;
  const appendOut = { knowledge: { ...rest, version: 4 }, appended: { added_chars: 120, added_lines: 3, total_chars: 5000, total_lines: 90, version: 4, note: "본문 끝에 덧붙였습니다 …" } };
  assert.deepEqual(slimDistillSaveResponse(appendOut), { knowledge: { name: "deploy-retry-rule", version: 4, lifecycle: "active" } });
});

test("E7 — 수정 제안(stage) 응답은 knowledge:null 과 gate 를 남긴다", () => {
  const staged = { knowledge: null, gate: { action: "stage", state: "proposed", revision_id: 9, rule_id: 2, note: "수정 제안으로 접수됐습니다" }, seed_warning: "x" };
  assert.deepEqual(slimDistillSaveResponse(staged), { knowledge: null, gate: staged.gate });
});

test("E10 — 객체가 아닌 응답은 그대로", () => {
  assert.equal(slimDistillSaveResponse(null), null);
  assert.equal(slimDistillSaveResponse(undefined), undefined);
  assert.equal(slimDistillSaveResponse("x"), "x");
  const arr = [1];
  assert.equal(slimDistillSaveResponse(arr), arr);
});

test("A4(#6110 후속) — 거절 문장이 근거만 잇는 길(append 출처 한 줄 + derived_from)과 제목(같은 저장 · 제목만이면 set_title)을 알려 준다 · 기존 안내는 그대로", () => {
  const m = distillReplaceRefusal({ label: "증류 배치", name: "k", version: 3, lines: 120 });
  const one = (words: string[]): boolean => m.split(/(?<=[.。])\s+/).some((x) => words.every((w) => x.includes(w)));
  assert.ok(one(["mode='append'", "출처 한 줄", "derived_from"]), "근거만 잇는 길");
  assert.ok(one(["title", "knowledge_set_title"]), "제목");
  for (const w of ["판 3", "120줄", "mode='append'", "mode='edit'", "derived_from", "다른 name"]) assert.ok(m.includes(w), w);
});
