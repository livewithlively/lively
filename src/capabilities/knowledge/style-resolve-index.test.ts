// 지식 줄의 처음 판 시각 증분 색인(createFirstSeenIndex) 테스트.
//  감사 기록을 매번 처음부터 읽지 않고 직전 자리 뒤의 판만 이어 읽되, 답은 처음부터 읽은 것과 같아야 한다.
//  재구축 주기·지우기·파기 뒤 재구축·테넌트 격리·실패 시 불변·동시 호출 합치기·지식 수와 줄 키 합 상한(혼자 넘는 지식은 담지 않는다)을 지킨다.
import assert from "node:assert/strict";
import {
  createFirstSeenIndex,
  FIRST_SEEN_INDEX_DOCS,
  FIRST_SEEN_INDEX_KEYS,
  FIRST_SEEN_INDEX_REBUILD_MS,
  type AuditLineScan,
} from "./style-resolve.js";

type Call = { tenant: string | null; name: string; afterId: string | null };
type Respond = (name: string, afterId: string | null) => AuditLineScan | Promise<AuditLineScan>;

const t = (s: number) => new Date(s * 1000);
const lines = (o: Record<string, number>) => new Map(Object.entries(o).map(([k, s]) => [k, t(s)]));
const scanOf = (o: Record<string, number>, upto: string | null): AuditLineScan => ({ lines: lines(o), upto });
const nothingNew: AuditLineScan = { lines: new Map(), upto: null };

function harness(respond: Respond) {
  const h = { tenant: "t1" as string | null, now: 0, calls: [] as Call[], respond };
  const index = createFirstSeenIndex({
    scan: async (name, afterId) => {
      h.calls.push({ tenant: h.tenant, name, afterId });
      return h.respond(name, afterId);
    },
    tenant: () => h.tenant,
    now: () => h.now,
  });
  return { h, index, last: () => h.calls[h.calls.length - 1] };
}

// 행위 1: 처음 부르면 scan(name, null) 로 전부 읽고, 물은 키 중 색인에 있는 것만 돌려준다.
{
  const { h, index } = harness(() => scanOf({ a: 1, b: 2 }, "10"));
  const got = await index("k", ["a", "z"]);
  assert.deepEqual(got, lines({ a: 1 }));
  assert.deepEqual(h.calls, [{ tenant: "t1", name: "k", afterId: null }]);
}

// 행위 2: 다시 부르면 매번 scan 을 한 번 부르고 afterId 로 직전 upto 를 넘긴다.
{
  const uptos = ["10", "20", "30"];
  const { h, index } = harness(() => scanOf({}, uptos.shift()!));
  await index("k", []);
  await index("k", []);
  await index("k", []);
  assert.deepEqual(h.calls.map((c) => c.afterId), [null, "10", "20"]);
}

// 행위 3: 이어 읽은 줄은 더하되, 기존 키는 더 이른 시각일 때만 바뀐다.
{
  const { index } = harness((_n, after) => (after === null ? scanOf({ a: 5, b: 5 }, "10") : scanOf({ a: 3, b: 9, c: 7 }, "20")));
  await index("k", []);
  assert.deepEqual(await index("k", ["a", "b", "c"]), lines({ a: 3, b: 5, c: 7 }));
}

// 행위 4: 이어 읽기의 upto 가 null 이면 직전 upto 를 유지한다.
{
  const { h, index } = harness((_n, after) => (after === null ? scanOf({}, "10") : nothingNew));
  await index("k", []);
  await index("k", []);
  await index("k", []);
  assert.deepEqual(h.calls.map((c) => c.afterId), [null, "10", "10"]);
}

// 행위 5: 처음 만든 시각부터 주기 이상 지나면 처음부터 다시 만들고 이전 색인은 버린다. 이어 읽기는 주기를 늘리지 않는다.
{
  const { h, index, last } = harness((_n, after) => (after !== null ? nothingNew : h.now === 0 ? scanOf({ old: 1 }, "10") : scanOf({ fresh: 2 }, "30")));
  await index("k", []);
  h.now = FIRST_SEEN_INDEX_REBUILD_MS - 1;
  await index("k", []);
  assert.equal(last().afterId, "10");
  h.now = FIRST_SEEN_INDEX_REBUILD_MS;
  const got = await index("k", ["old", "fresh"]);
  assert.equal(last().afterId, null);
  assert.deepEqual(got, lines({ fresh: 2 }));
}

// 행위 6: 테넌트나 이름이 다르면 별개 색인이다.
{
  const { h, index, last } = harness((name, after) => (after !== null ? nothingNew : scanOf({ [`${h.tenant}/${name}`]: 1 }, "10")));
  await index("k", []);
  h.tenant = "t2";
  assert.deepEqual(await index("k", ["t1/k", "t2/k"]), lines({ "t2/k": 1 }));
  assert.equal(last().afterId, null);
  h.tenant = "t1";
  await index("other", []);
  assert.equal(last().afterId, null);
  assert.deepEqual(await index("k", ["t1/k", "t2/k"]), lines({ "t1/k": 1 }));
  assert.equal(last().afterId, "10");
}

// 행위 7: scan 실패는 reject 로 나가고 색인을 바꾸지 않는다(처음 만들기는 다시 null 부터, 이어 읽기는 같은 afterId 로).
{
  let fail = true;
  const { h, index, last } = harness((_n, after) => {
    if (fail) throw new Error("scan down");
    return after === null ? scanOf({ a: 1 }, "10") : nothingNew;
  });
  await assert.rejects(index("k", ["a"]), /scan down/);
  fail = false;
  assert.deepEqual(await index("k", ["a"]), lines({ a: 1 }));
  assert.equal(last().afterId, null);
  fail = true;
  await assert.rejects(index("k", ["a"]), /scan down/);
  assert.equal(last().afterId, "10");
  fail = false;
  assert.deepEqual(await index("k", ["a"]), lines({ a: 1 }));
  assert.equal(last().afterId, "10");
  assert.equal(h.calls.length, 4);
}

// 행위 8: 같은 지식을 동시에 부르면 scan 은 한 번만 불리고 결과를 함께 쓴다. 끝난 뒤엔 다시 scan 한다.
{
  let release!: (s: AuditLineScan) => void;
  const { h, index, last } = harness((_n, after) =>
    after === null ? new Promise<AuditLineScan>((r) => { release = r; }) : nothingNew,
  );
  const p1 = index("k", ["a"]);
  const p2 = index("k", ["b"]);
  await new Promise((r) => setImmediate(r));
  assert.equal(h.calls.length, 1);
  release(scanOf({ a: 1, b: 2 }, "10"));
  assert.deepEqual(await p1, lines({ a: 1 }));
  assert.deepEqual(await p2, lines({ b: 2 }));
  await index("k", []);
  assert.equal(h.calls.length, 2);
  assert.equal(last().afterId, "10");
}

// 행위 9: 지식 수가 FIRST_SEEN_INDEX_DOCS 를 넘으면 가장 오래 쓰지 않은 지식부터 버린다.
{
  const { index, last } = harness((_n, after) => (after === null ? scanOf({ x: 1 }, "10") : nothingNew));
  for (let i = 0; i < FIRST_SEEN_INDEX_DOCS; i++) await index(`d${i}`, []);
  await index("d0", []);
  assert.equal(last().afterId, "10");
  await index(`d${FIRST_SEEN_INDEX_DOCS}`, []);
  await index("d0", []);
  assert.equal(last().afterId, "10");
  await index(`d${FIRST_SEEN_INDEX_DOCS}`, []);
  assert.equal(last().afterId, "10");
  await index("d1", []);
  assert.equal(last().afterId, null);
}

// 행위 10: 줄 키 합이 FIRST_SEEN_INDEX_KEYS 를 넘으면 오래 쓰지 않은 지식부터 버린다(혼자 넘는 지식은 행위 12).
{
  const many = (n: number): AuditLineScan => {
    const m = new Map<string, Date>();
    for (let i = 0; i < n; i++) m.set(`k${i}`, t(1));
    return { lines: m, upto: "10" };
  };
  const { index, last } = harness((name, after) =>
    after !== null ? nothingNew : name === "big" ? many(FIRST_SEEN_INDEX_KEYS - 1) : scanOf({ x: 1 }, "10"),
  );
  await index("a", []);
  await index("b", []);
  assert.equal((await index("big", ["k0"])).size, 1);
  await index("b", []);
  assert.equal(last().afterId, "10");
  await index("a", []);
  assert.equal(last().afterId, null);
}

// 행위 10(이어 읽기로 늘 때): 이어 읽은 키도 합에 들어가, 그 때문에 상한을 넘으면 오래 쓰지 않은 지식을 버린다.
{
  const many = (n: number, upto: string): AuditLineScan => {
    const m = new Map<string, Date>();
    for (let i = 0; i < n; i++) m.set(`k${i}`, t(1));
    return { lines: m, upto };
  };
  const { index, last } = harness((name, after) =>
    name === "big" ? many(FIRST_SEEN_INDEX_KEYS - 1, "10") : after === null ? scanOf({ x: 1 }, "10") : scanOf({ y: 2 }, "20"),
  );
  await index("big", []);
  await index("small", []);
  await index("small", []);
  await index("big", []);
  assert.equal(last().afterId, null, "이어 읽기로 키 합이 상한을 넘었는데 오래된 지식이 남았다");
}

// 행위 11: 이어 읽기가 지우기·파기(reset)를 보면 이어 붙이지 않고 처음부터 다시 만든다 — 파기가 비운 옛 판의 줄이 남지 않는다.
{
  const { h, index } = harness((_n, after) =>
    after !== null ? { ...scanOf({ fresh: 5 }, "30"), reset: true } : h.calls.length === 1 ? scanOf({ old: 1 }, "10") : scanOf({ fresh: 5 }, "30"),
  );
  await index("k", []);
  assert.deepEqual(await index("k", ["old", "fresh"]), lines({ fresh: 5 }));
  assert.deepEqual(h.calls.map((c) => c.afterId), [null, "10", null]);
}

// 행위 12: 혼자 FIRST_SEEN_INDEX_KEYS 를 넘는 지식은 이번 답만 맞게 돌려주고 색인에 담지 않는다 — 다음 호출은 다시 처음부터 읽고,
//  다른 지식을 밀어내지 않으며, 그 키가 줄 키 합에 남지 않는다. 이어 읽기로 혼자 넘게 된 지식도 같다.
{
  const many = (n: number, upto: string): AuditLineScan => {
    const m = new Map<string, Date>();
    for (let i = 0; i < n; i++) m.set(`k${i}`, t(1));
    return { lines: m, upto };
  };
  let grown = false;
  const { index, last } = harness((name, after) => {
    if (name === "huge") return many(FIRST_SEEN_INDEX_KEYS + 1, "10");
    if (name === "big") return after === null ? many(FIRST_SEEN_INDEX_KEYS - 1, "10") : nothingNew;
    if (name === "grow") {
      if (after === null) return grown ? many(FIRST_SEEN_INDEX_KEYS + 1, "20") : many(FIRST_SEEN_INDEX_KEYS - 1, "10");
      grown = true;
      return { lines: lines({ g1: 2, g2: 2 }), upto: "20" };
    }
    return after === null ? scanOf({ x: 1 }, "10") : nothingNew;
  });
  await index("a", []);
  const top = `k${FIRST_SEEN_INDEX_KEYS}`;
  assert.deepEqual(await index("huge", [top, "nope"]), new Map([[top, t(1)]]));
  await index("huge", []);
  assert.equal(last().afterId, null, "혼자 상한을 넘는 지식이 색인에 남았다");
  await index("a", []);
  assert.equal(last().afterId, "10", "담지 않을 지식이 다른 지식을 밀어냈다");
  await index("big", []);   // a(1) + big(상한-1) = 상한 — 넘지 않으므로 a 가 남는다. 버린 지식의 키가 합에 남았으면 a 가 밀려난다.
  await index("a", []);
  assert.equal(last().afterId, "10", "버린 지식의 줄 키가 합에 남았다");

  await index("grow", []);   // 상한-1 로 담긴다(합이 넘어 big 이 밀려난다)
  assert.deepEqual(await index("grow", ["g1", "k0"]), lines({ g1: 2, k0: 1 }));
  assert.equal(last().afterId, "10");
  await index("grow", []);
  assert.equal(last().afterId, null, "이어 읽기로 혼자 상한을 넘은 지식이 색인에 남았다");
  await index("big", []);
  await index("a", []);
  assert.equal(last().afterId, "10", "이어 읽기로 버린 지식의 줄 키가 합에 남았다");
}

console.log("style-resolve-index: ok");
