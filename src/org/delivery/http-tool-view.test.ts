// 응답 추리기 · 낱말 찾기(#6921) — 순수 규칙.
import assert from "node:assert/strict";
import { pickItem, readPath, matchesWords, runView, VIEW_SEARCH_BUDGET_MS, type HttpToolView, type ViewPage } from "./http-tool-view.js";

let pass = 0;
const t = async (name: string, fn: () => void | Promise<void>): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };
const page = (o: unknown, status = 200, truncated = false): ViewPage => ({ status, body: JSON.stringify(o), truncated });
const V: HttpToolView = { list: "tasks", keep: ["last_page"], fields: { id: "id", name: "name", due: { from: "due", time: true }, who: "as.*.n", d: { from: "text", clip: 3 } } };
const S: HttpToolView = { list: "tasks", fields: { id: "id" }, search: { arg: "q", in: ["name", "text", "tags.*.name"], pageArg: "page", lastKey: "last_page", maxPages: 3, enough: 2 } };

await t("V1 칸 고르기 — 배열 경로 · 시각 · 앞부분 자르기 · 빈 값은 빼고 0 과 false 는 남긴다", () => {
  assert.deepEqual(pickItem({ id: 1, name: "", due: "1700000000000", as: [{ n: "가" }, {}, { n: "나" }], text: "가나다라", junk: 1 }, V.fields),
    { id: 1, due: "2023-11-14T22:13:20.000Z", who: ["가", "나"], d: "가나다…" });
  assert.deepEqual(pickItem({ a: 0, b: false, c: [], d: null }, { a: "a", b: "b", c: "c", d: "d" }), { a: 0, b: false });
  assert.equal(pickItem({ due: "9e99" }, V.fields).due, "9e99", "시각이 아니면 온 값 그대로");
  assert.equal(pickItem({ due: "99999999999999999999" }, V.fields).due, "99999999999999999999", "Date 범위 밖에서 던지지 않는다");
  assert.equal(readPath({ a: { b: 1 } }, "a.b.c"), undefined);
});

await t("V2 낱말 — 모두 들어야 맞고, 대소문자와 한글 조합 방식을 가리지 않는다", () => {
  const it = { name: "ABC 견적서", text: null, tags: [{ name: "급함" }] };
  assert.equal(matchesWords(it, "abc 급함", S.search!.in), true);
  assert.equal(matchesWords(it, "견적서".normalize("NFD"), S.search!.in), true);
  assert.equal(matchesWords(it, "견적서 없음", S.search!.in), false);
  assert.equal(matchesWords(it, "  ", S.search!.in), true);
});

await t("V3 추리기 — 목록 밖은 keep 만 남고 JSON 이 온전하다", async () => {
  const r = await runView(V, { a: 1 }, async (a) => { assert.deepEqual(a, { a: 1 }); return page({ tasks: [{ id: 1, secret: "x" }], last_page: false, other: 1 }); });
  assert.deepEqual(JSON.parse(r.body), { last_page: false, tasks: [{ id: 1 }] });
});

await t("V4 상류의 실패 · 모르는 모양 · 잘린 답은 그대로 돌려준다", async () => {
  for (const p of [page({ err: "Token invalid" }, 401), page({ items: [] }), page([1]), { status: 200, body: "<html>", truncated: false }, page({ tasks: [] }, 200, true)]) {
    assert.deepEqual(await runView(V, {}, async () => p), p);
    assert.deepEqual(await runView(S, { q: "x" }, async () => p), p);
  }
});

await t("V5 상한을 넘으면 항목째 빼고 몇 개를 뺐는지 적는다", async () => {
  const r = await runView(V, {}, async () => page({ tasks: Array.from({ length: 100 }, (_, i) => ({ id: i, name: "가".repeat(30) })) }), 3000);
  const j = JSON.parse(r.body) as { tasks: unknown[]; dropped_for_size: number };
  assert.ok(Buffer.byteLength(r.body) <= 3000 && j.tasks.length > 0);
  assert.equal(j.tasks.length + j.dropped_for_size, 100);
});

const pages = (n: number, hit: (p: number) => string, seen: unknown[] = []) => async (a: Record<string, unknown>): Promise<ViewPage> => {
  seen.push(a); const p = Number(a.page); return page({ tasks: [{ id: p, name: hit(p) }, { id: `${p}b`, name: "다른 일" }], last_page: p === n - 1 });
};

await t("V6 찾기 — 낱말은 상류로 보내지 않고, 마지막 쪽까지 보면 complete", async () => {
  const seen: Array<Record<string, unknown>> = [];
  const j = JSON.parse((await runView(S, { q: "견적", team: "1" }, pages(2, (p) => (p === 1 ? "견적" : "-"), seen))).body);
  assert.deepEqual(j, { matched: 1, scanned: 4, complete: true, tasks: [{ id: 1 }] });
  assert.deepEqual(seen, [{ team: "1", page: 0 }, { team: "1", page: 1 }]);
});

await t("V7 찾기 — 쪽 상한 · 충분히 찾음 · 시간 상한이면 complete:false 와 이어 볼 쪽을 준다", async () => {
  const j = JSON.parse((await runView(S, { q: "견적" }, pages(9, () => "-"))).body);
  assert.deepEqual([j.complete, j.next_page, j.matched, j.scanned], [false, 3, 0, 6]);
  assert.match(j.note, /page=3/);
  assert.equal(JSON.parse((await runView(S, { q: "견적", page: 3 }, pages(9, () => "견적"))).body).next_page, 5, "둘을 찾으면 멈춘다");
  let clock = 0;
  const slow = await runView(S, { q: "견적" }, async (a) => { clock += VIEW_SEARCH_BUDGET_MS; return pages(9, () => "-")(a); }, undefined, () => clock);
  assert.equal(JSON.parse(slow.body).next_page, 1);
});

await t("V8 찾다가 중간 쪽이 실패하면 찾은 것을 버리지 않고 까닭을 적는다 · 첫 쪽의 예외는 그대로 던진다", async () => {
  const j = JSON.parse((await runView(S, { q: "견적" }, async (a) => (a.page === 1 ? page({ err: "x" }, 429) : pages(9, () => "견적")(a)))).body);
  assert.deepEqual([j.matched, j.complete, j.next_page], [1, false, 1]);
  assert.match(j.note, /429/);
  await assert.rejects(runView(S, { q: "x" }, async () => { throw new Error("시간 초과"); }), /시간 초과/);
});
console.log(`\nhttp-tool-view: ${pass} passed`);
