// #6126 2단계 건의 서버 검증 — 순수(verify.ts). 행 번호(V)는 사양 엣지 표의 행이다.
import "../../core.test.js";
import test from "node:test";
import assert from "node:assert/strict";
import type { Stage2Item } from "./schema.js";
import { applyDraft, offCandidateTargets, verifyItem, type VerifyCtx } from "./verify.js";

const item = (o: Partial<Stage2Item>): Stage2Item => ({
  action: "create", target_name: "", name: "new-knowledge", title: "제목", type: "decision", category: "", lifecycle: "active",
  body_md: "본문", edits: [], derived_from: [1], reason: "", ...o,
});
const BODIES: Record<string, string | null> = { existing: "첫 줄\n값은 30일이다\n끝 줄", twice: "같은 말\n같은 말", gone: null };
const ctx = (o: Partial<VerifyCtx> = {}): VerifyCtx => ({
  unitSourceIds: [1, 2], candidateNames: new Set(["existing", "twice"]),
  bodyOf: (n) => (n in BODIES ? BODIES[n] : undefined), nameExists: (n) => n === "existing", categoryKeys: new Set(["gtm"]), ...o,
});
const codes = (it: Stage2Item, c = ctx()): string[] => verifyItem(it, c).map((i) => i.code);

test("V1 — 문제 없는 새 지식 · 갱신 · skip 은 빈 목록", () => {
  assert.deepEqual(codes(item({})), []);
  assert.deepEqual(codes(item({ action: "append", target_name: "existing", name: "", body_md: "## 덧붙임" })), []);
  assert.deepEqual(codes(item({ action: "edit", target_name: "existing", name: "", body_md: "", edits: [{ old: "값은 30일이다", new: "값은 7일이다" }] })), []);
  assert.deepEqual(codes(item({ action: "link_only", target_name: "existing", name: "", body_md: "" })), []);
  assert.deepEqual(codes(item({ action: "skip", name: "", body_md: "", derived_from: [] })), [], "skip 은 아무것도 보지 않는다");
});

test("V2 — 후보 밖 갱신 대상: 있는 지식이면 target_not_candidate · 없는 지식이면 target_unknown · 이름이 없으면 target_missing", () => {
  const c = ctx({ candidateNames: new Set(["twice"]) });
  assert.deepEqual(codes(item({ action: "append", target_name: "existing", name: "", body_md: "절" }), c), ["target_not_candidate"]);
  assert.deepEqual(codes(item({ action: "append", target_name: "gone", name: "", body_md: "절" })), ["target_unknown"]);
  assert.deepEqual(codes(item({ action: "link_only", target_name: "", name: "" })), ["target_missing"]);
});

test("V3 — edit: 고칠 문장이 없으면 edit_not_found · 두 번 있으면 edit_ambiguous · 고칠 곳이 없으면 edit_empty", () => {
  assert.deepEqual(codes(item({ action: "edit", target_name: "existing", name: "", edits: [{ old: "값은 31일이다", new: "x" }] })), ["edit_not_found"]);
  assert.deepEqual(codes(item({ action: "edit", target_name: "twice", name: "", edits: [{ old: "같은 말", new: "x" }] })), ["edit_ambiguous"]);
  assert.deepEqual(codes(item({ action: "edit", target_name: "existing", name: "", edits: [] })), ["edit_empty"]);
});

test("V4 — 새 지식: 이름 꼴 · 이름 겹침 · 빈 제목 · 빈 본문 · 없는 유형", () => {
  assert.deepEqual(codes(item({ name: "Bad Name" })), ["name_invalid"]);
  assert.deepEqual(codes(item({ name: "trailing-" })), ["name_invalid"]);
  assert.deepEqual(codes(item({ name: "a".repeat(65) })), ["name_invalid"]);
  assert.deepEqual(codes(item({ name: "관측-고객사a-2026" })), [], "한글 이름은 저장 규칙이 받는다");
  assert.deepEqual(codes(item({ name: "existing" })), ["name_exists"]);
  assert.deepEqual(codes(item({ title: "", body_md: "  ", type: "memo" })), ["title_empty", "body_empty", "type_invalid"]);
});

test("V5 — 근거 자료: 이 단위 밖의 id · 하나도 없음", () => {
  assert.deepEqual(codes(item({ derived_from: [1, 9] })), ["derived_from_outside"]);
  assert.deepEqual(codes(item({ derived_from: [] })), ["derived_from_empty"]);
  assert.deepEqual(codes(item({ derived_from: [9] })), ["derived_from_outside", "derived_from_empty"]);
});

test("V6 — 없는 카테고리 · 덧붙일 절이 빈 append", () => {
  assert.deepEqual(codes(item({ category: "nope" })), ["category_unknown"]);
  assert.deepEqual(codes(item({ category: "gtm" })), []);
  assert.deepEqual(codes(item({ action: "append", target_name: "existing", name: "", body_md: " " })), ["body_empty"]);
});

test("V7 — 다시 물을 대상: 후보 밖 갱신 대상만(새 지식 · skip · 후보 안은 아니다) · 겹친 이름은 한 번", () => {
  const items = [item({}), item({ action: "skip" }), item({ action: "append", target_name: "existing" }), item({ action: "edit", target_name: "other" }), item({ action: "link_only", target_name: "other" })];
  assert.deepEqual(offCandidateTargets(items, new Set(["existing"])), ["other"]);
});

test("V8 — 저장되면 이렇게 된다: append 는 끝에 붙고 · edit 는 한 번 있는 문장만 바꾸고 · 바꿀 글의 $ 는 그대로 들어간다", () => {
  assert.equal(applyDraft(item({ action: "append", body_md: "## 절\n내용" }), "원문\n\n"), "원문\n\n## 절\n내용\n");
  assert.equal(applyDraft(item({ action: "edit", edits: [{ old: "값은 30일이다", new: "값은 $1 7일이다" }, { old: "없는 문장", new: "x" }] }), BODIES.existing!), "첫 줄\n값은 $1 7일이다\n끝 줄");
  assert.equal(applyDraft(item({ action: "edit", edits: [{ old: "같은 말", new: "x" }] }), BODIES.twice!), BODIES.twice, "두 번 있는 문장은 바꾸지 않는다");
  assert.equal(applyDraft(item({ action: "link_only" }), "원문"), "원문");
});
