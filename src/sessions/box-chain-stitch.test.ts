// 노드 세션 얇은 판의 옛 대화 이어 붙이기 + «앞이 잘렸나»(box-chain-stitch.ts, #6308) — 저장소 없이 의존을 갈아 끼워 잰다.
//
//  재현하는 사고(실측 2026-12-15 #6254): 박스가 옛 대화 P(77.7MB · 다른 박스도 가진 대화)에서 X 로 옮겨 갔다. 얇은 판은 P 를 빼고 X 만 담았는데
//   응답의 from 은 0 이라 화면이 «처음부터 다 있다» 고 믿었고, 콘솔 «처음 시킨 것» 이 X 의 첫 말 «안녕» 이었다.
//  사양: 스크래치 spec.md 의 F 표 — 이 파일은 F3 · F4 · F5 · F6 · F8 · F10 과 «붙이는 규칙은 종전 그대로» 를 잰다.
import assert from "node:assert/strict";
import { stitchBoxChain, STITCH_MAX_OLDER, type StitchDeps } from "./box-chain-stitch.js";

let pass = 0;
const t = async (name: string, fn: () => Promise<void> | void): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };

/** 대화마다 얇은 판 한 줄(그 대화 id 가 든) · from(0 = 앞까지 다 담음). 부른 대화를 적는다(배선 — 정말 읽었나). */
function deps(o: { taken?: string[]; hidden?: string[]; cut?: string[]; empty?: string[]; throws?: string[]; noLog?: string[] } = {}): StitchDeps & { read: string[] } {
  const read: string[] = [];
  return {
    read,
    taken: new Set(o.taken ?? []),
    viewable: async (c) => { if ((o.throws ?? []).includes(c)) throw new Error("db"); return !(o.hidden ?? []).includes(c); },
    readThin: async (c) => {
      read.push(c);
      if ((o.empty ?? []).includes(c) || (o.noLog ?? []).includes(c)) return { text: "", from: 0 };
      return { text: `{"conv":"${c}"}\n`, from: (o.cut ?? []).includes(c) ? 4096 : 0 };
    },
    //  기록이 한 바이트라도 있나 — 기록이 없는 대화(noLog)만 false. 빈 판(empty)은 기록은 있으나 얇은 판으로 남는 줄이 없는 대화다.
    hasLog: async (c) => !(o.noLog ?? []).includes(c),
  };
}
const convsOf = (heads: string): string[] => heads.split("\n").filter(Boolean).map((l) => JSON.parse(l).conv);

await t("[S0] 옛 대화가 없다 — 붙일 것 없음 · 판정은 지금 대화 창(종전)", async () => {
  const a = await stitchBoxChain([], 0, deps());
  const b = await stitchBoxChain([], 512, deps());
  assert.deepEqual([a.heads, a.headCut, a.headConv], ["", false, null]);
  assert.deepEqual([b.headCut, b.headConv], [true, null]);
});

await t("[S1] 다 볼 수 있고 다 앞까지 담았다 → 오래된 순으로 붙이고 안 잘림", async () => {
  const d = deps();
  const r = await stitchBoxChain(["c1", "c2"], 0, d);
  assert.deepEqual(convsOf(r.heads), ["c1", "c2"]);
  assert.deepEqual(d.read, ["c1", "c2"], "배선 — 두 대화를 실제로 읽었다");
  assert.deepEqual([r.headCut, r.headConv], [false, "c1"]);
});

await t("[F3] ★가장 오래된 대화가 다른 박스도 가진 대화라 빠졌다 → 잘림 · 그 대화는 읽지도 않는다", async () => {
  const d = deps({ taken: ["P"] });
  const r = await stitchBoxChain(["P"], 0, d);
  assert.deepEqual(d.read, [], "다른 박스 것은 읽지 않는다(종전 안전핀)");
  assert.deepEqual([r.heads, r.headCut, r.headConv], ["", true, "P"]);
});

await t("[F4] 가장 오래된 대화를 앞까지 담았다 · 지금 대화 창은 잘렸다 → 안 잘림(가운데가 잘린 것)", async () => {
  const r = await stitchBoxChain(["c1"], 4096, deps());
  assert.equal(r.headCut, false);
});

await t("[F5] 가장 오래된 대화를 담았지만 그 앞이 잘렸다(대화마다 상한) → 잘림", async () => {
  const r = await stitchBoxChain(["c1", "c2"], 0, deps({ cut: ["c1"] }));
  assert.deepEqual(convsOf(r.heads), ["c1", "c2"], "잘렸어도 붙이기는 한다(종전)");
  assert.equal(r.headCut, true);
});

await t("[F6] 가운데 옛 대화만 빠졌다(다른 박스 것 · 볼 수 없음 · 빈 기록) → 안 잘림", async () => {
  const r = await stitchBoxChain(["c1", "c2", "c3", "c4"], 0, deps({ taken: ["c2"], hidden: ["c3"], empty: ["c4"] }));
  assert.deepEqual(convsOf(r.heads), ["c1"]);
  assert.equal(r.headCut, false);
});

await t("[F8] (경계) 옛 대화 정확히 상한(11)개 → 다 붙이고 안 잘림 · 12개 → 가장 오래된 것을 버리고 잘림", async () => {
  const eleven = Array.from({ length: STITCH_MAX_OLDER }, (_, i) => `c${i + 1}`);
  const a = await stitchBoxChain(eleven, 0, deps());
  assert.equal(convsOf(a.heads).length, 11);
  assert.equal(a.headCut, false);
  const d = deps();
  const b = await stitchBoxChain(["c0", ...eleven], 0, d);
  assert.ok(!d.read.includes("c0"), "가장 오래된 것은 읽지 않는다(종전 상한)");
  assert.deepEqual([b.headCut, b.headConv], [true, "c0"]);
});

await t("[F10] 가장 오래된 대화를 볼 수 없다(열람 게이트 · 주인 없음 · 조회 오류) → 붙이지 않고 잘림", async () => {
  const a = await stitchBoxChain(["c1", "c2"], 0, deps({ hidden: ["c1"] }));
  assert.deepEqual(convsOf(a.heads), ["c2"]);
  assert.equal(a.headCut, true);
  const b = await stitchBoxChain(["c1", "c2"], 0, deps({ throws: ["c1"] }));
  assert.deepEqual([convsOf(b.heads), b.headCut], [["c2"], true]);
});

await t("[F17] ★가장 오래된 기록 대화에 기록이 없다(첫 말 전에 갈아탄 빈 대화 · 안 올라온 대화) → 건너뛰고 다음 대화가 «처음» · 안 잘림", async () => {
  //  격리 리뷰: 빈 대화를 가장 오래된 것으로 치면 앞을 다 담은 판도 늘 «잘렸다» 가 되어 콘솔이 발자취의 맞는 첫 말을 버린다.
  const r = await stitchBoxChain(["e0", "c1", "c2"], 0, deps({ noLog: ["e0"] }));
  assert.deepEqual(convsOf(r.heads), ["c1", "c2"]);
  assert.deepEqual([r.headCut, r.headConv], [false, "c1"]);
});

await t("[F17b] 기록 없는 대화만 있다 → «처음» 은 지금 대화(옛 대화 없음과 같다 — 종전 판정)", async () => {
  const a = await stitchBoxChain(["e0", "e1"], 0, deps({ noLog: ["e0", "e1"] }));
  const b = await stitchBoxChain(["e0"], 4096, deps({ noLog: ["e0"] }));
  assert.deepEqual([a.headCut, a.headConv, b.headCut, b.headConv], [false, null, true, null]);
});

await t("[F17c] 기록은 있는데 다른 박스도 가졌다(#6254 의 P) → 그게 «처음» 이고 빠졌으니 잘림 — 빈 대화와 다르다", async () => {
  const d = deps({ taken: ["P"] });
  const r = await stitchBoxChain(["P", "c1"], 0, d);
  assert.deepEqual([convsOf(r.heads), r.headCut, r.headConv], [["c1"], true, "P"]);
});

await t("[F17d] 기록이 있나 조회가 실패했다 → 있다고 본다(«처음» 을 건너뛰지 않는다)", async () => {
  const d = { ...deps({ taken: ["P"] }), hasLog: async () => { throw new Error("db"); } };
  const r = await stitchBoxChain(["P", "c1"], 0, d);
  assert.deepEqual([r.headCut, r.headConv], [true, "P"]);
});

await t("[F9] (빈 값) 기록에 빈 id 가 섞였다 → 건너뛰고 다음 것이 가장 오래된 대화다", async () => {
  const r = await stitchBoxChain(["", "c1"], 0, deps());
  assert.deepEqual([convsOf(r.heads), r.headCut, r.headConv], [["c1"], false, "c1"]);
});

console.log(`sessions/box-chain-stitch: ${pass} passed`);
