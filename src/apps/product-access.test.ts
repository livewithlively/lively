import { test } from "node:test";
import assert from "node:assert/strict";
import { keptTools, productAccess, productPick, type ProductOffer, type ProductPick } from "./product-access.js";

const offer: ProductOffer = {
  tools: [{ name: "note_read", title: "읽기", write: false }, { name: "note_save", title: "저장", write: true }],
  assets: [{ kind: "hook", id: "recall", title: "소환" }, { kind: "skill", id: "memo", title: "정리" }],
};
const show = (pick: ProductPick | null, over: Partial<Parameters<typeof productAccess>[0]> = {}) => {
  const now = { ...offer, ...over };
  const keys = [...now.tools.map(t => t.name), ...now.assets.map(a => a.kind + ":" + a.id)];
  return productAccess({ available: true, sameInstall: true, provides: key => keys.includes(key), pick, ...now });
};

test("일반 설정, 직접 선택, 제외는 모두 다시 고를 수 있고 앱이나 담당이 멈췄을 때만 고를 수 없다", () => {
  const picks: [string, ProductPick | null][] = [["inherit", null],
    ["pick", productPick({ allow: true, tools: ["note_read"], assets: [] }, offer)], ["exclude", productPick({ allow: false }, offer)]];
  for (const [name, pick] of picks) {
    const on = show(pick), off = show(pick, { available: false });
    assert.equal(on.disabled, false, name);
    assert.equal(on.stale, false, name);
    assert.equal(on.reason, undefined, name);
    assert.equal(on.inherited, name === "inherit");
    assert.equal(on.allowed, name !== "exclude");
    assert.equal(off.disabled, true, name);
    assert.equal(off.allowed, false, name);
    assert.match(off.reason!, /설치 상태/);
  }
});

test("저장한 뒤 새로 생긴 기능, 쓰기로 바뀐 기능, 없어진 기능을 따로 알리고 나머지 선택은 유지한다", () => {
  const pick = productPick({ allow: true, tools: ["note_read"], assets: ["hook:recall"] }, offer);
  assert.deepEqual(pick.left, ["note_save", "skill:memo"]);
  const grown = show(pick, { tools: [...offer.tools, { name: "note_share", title: "공유", write: true }] });
  assert.deepEqual(grown.review, { added: ["note_share"], changed: [], removed: [] });
  assert.deepEqual([grown.allowed, grown.stale, grown.selected_tools, grown.selected_assets], [true, true, ["note_read"], ["hook:recall"]]);
  const other = show(pick, { tools: [{ name: "note_read", title: "읽기", write: true }], assets: [] });
  assert.deepEqual(other.review, { added: [], changed: ["note_read"], removed: ["hook:recall"] });
  assert.deepEqual([other.allowed, other.selected_tools, other.selected_assets], [true, [], []]);
});

test("웍스에서 꺼 둔 기능은 앱에서 없어진 기능으로 알리지 않는다", () => {
  const pick = productPick({ allow: true }, offer);
  const hidden = show(pick, { tools: [offer.tools[1]], provides: () => true });
  assert.equal(hidden.stale, false);
  assert.deepEqual(hidden.selected_tools, ["note_save"]);
});

test("다시 설치한 앱의 선택은 확인할 때까지 적용하지 않고 예전에 저장한 기록에서는 새 기능을 추측하지 않는다", () => {
  const pick = productPick({ allow: true, tools: ["note_read"], assets: [] }, offer);
  const again = show(pick, { sameInstall: false });
  assert.deepEqual([again.allowed, again.stale, again.disabled, again.review], [false, true, false, undefined]);
  const before = show({ mode: "limit", tools: ["note_read"], assets: [] });
  assert.deepEqual([before.allowed, before.stale], [true, false]);
});

test("읽기였던 도구만 쓰기로 바뀌었을 때 빼고 처음부터 쓰기로 고른 도구는 유지한다", () => {
  const pick: ProductPick = { mode: "limit", tools: ["a", "b", "c"], reads: ["a", "b"] };
  assert.deepEqual(keptTools(pick, name => name !== "b"), ["b", "c"]);
  assert.deepEqual(keptTools({ mode: "limit", tools: ["a"] }, () => true), ["a"]);
});

test("다른 앱의 기능이나 겹친 이름은 저장하지 않는다", () => {
  for (const tools of [["other"], ["note_read", "note_read"]]) assert.throws(() => productPick({ allow: true, tools }, offer), { status: 400 });
  assert.throws(() => productPick({ allow: true, assets: ["skill:other"] }, offer), { status: 400 });
});
