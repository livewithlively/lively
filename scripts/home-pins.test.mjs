// #4233 — 홈 사이드바 «V1 안 1 · 고정 카드» (원준 2026-09-25 «이번 v2보다 v1이 더 나은거같음 V1의 1안으로 하자»).
//
//  원칙: **고정한 단위가 그대로 움직인다** — 세션을 고정하면 그 한 줄이, 프로젝트를 고정하면 그 카드가 통째로 올라간다.
//   모든 세션 줄은 카드 안에 선다(두 축 모두). 한 세션은 한 자리에만 선다.
//  함께 고친 것: 세션별 축 둘째 줄에 `<agent-message …>` 원문이 뜨던 것(홈 사이드바 2판 진단) · 묶기 토글 아이콘.
//  V — 잣대(web/lib/home-pins.ts · web/lib/ask-text.ts)를 값으로.  W — 화면이 실제로 그 잣대를 지나는지 소스로.
//  행 번호(H · S · A · W)는 사양의 엣지 표 행이다. 단언을 끝까지 센다(첫 실패에서 멈추지 않는다).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const read = (p) => { try { return readFileSync(path.join(root, p), "utf8"); } catch { return ""; } };
//  주석은 빼고 본다 — 머리말에 적힌 낱말이 단언을 통과시키면 그 시험은 아무것도 안 잡는다.
const code = (src) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
const cut = (src, from, to) => { const a = src.indexOf(from); if (a < 0) return ""; const b = to ? src.indexOf(to, a + 1) : -1; return src.slice(a, b > a ? b : undefined); };

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; console.log(`ok  ${name}`); } else { fail++; console.error(`FAIL  ${name}`); } };
const eq = (got, want, name) => ok(JSON.stringify(got) === JSON.stringify(want), `${name}${JSON.stringify(got) === JSON.stringify(want) ? "" : ` — got ${JSON.stringify(got)}`}`);

// ───────────────────────── V. 잣대 ─────────────────────────
let pins = null, ask = null;
try {
  const out = mkdtempSync(path.join(tmpdir(), "home-pins-"));
  execFileSync(path.join(root, "node_modules/typescript/bin/tsc"),
    [path.join(root, "web/lib/home-pins.ts"), path.join(root, "web/lib/ask-text.ts"), "--rootDir", path.join(root, "web"),
     "--outDir", out, "--module", "esnext", "--target", "es2022", "--skipLibCheck"], { stdio: "ignore" });
  pins = await import(path.join(out, "lib/home-pins.js"));
  ask = await import(path.join(out, "lib/ask-text.js"));
} catch { /* 없으면 아래 V0 가 빨간불 */ }
ok(!!pins && !!ask, "V0 잣대가 잎 모듈(lib/home-pins · lib/ask-text)에 있다 — 화면 코드 안에 있으면 시험할 데가 없다");

if (pins) {
  const { splitHomePins, pinnedFirst, splitSessAxis, planSessAxis } = pins;
  const PINNED = new Set([7]);
  const isP = (id) => PINNED.has(id);
  const R = (id, o = {}) => ({ id, pinned: false, project: { id: 1 }, group: "오늘", ...o });
  const ids = (xs) => xs.map((x) => x.id);

  const h = splitHomePins([R("a", { pinned: true }), R("b")], isP);
  eq([ids(h.pinnedRows), ids(h.rest)], [["a"], ["b"]], "H1 고정 세션(프로젝트 고정 안 함)은 세션 카드로, 프로젝트 카드에서 빠진다");
  const h2 = splitHomePins([R("n", { pinned: true, project: { id: 7 } })], isP);
  eq([ids(h2.pinnedRows), ids(h2.rest)], [[], ["n"]], "H2 ★고정한 프로젝트 안에서 또 고정한 세션은 프로젝트 카드에 남는다(세션 카드에 두 번 서지 않는다)");
  const h3 = splitHomePins([R("u", { project: { id: 7 } })], isP);
  eq([ids(h3.pinnedRows), ids(h3.rest)], [[], ["u"]], "H3 고정한 프로젝트의 고정 안 한 세션은 카드와 함께 간다");
  const h4 = splitHomePins([R("x", { pinned: true, project: null }), R("z", { pinned: true, project: { id: 0 } })], () => true);
  eq(ids(h4.pinnedRows), ["x", "z"], "H4 경계: 프로젝트 없음(null · id 0)은 고정할 수 없다 — 그 안의 고정 세션은 세션 카드로");
  ok(splitHomePins([], isP).pinnedRows.length === 0 && splitHomePins(null, isP).rest.length === 0, "H5 행이 없거나 null 이면 빈 결과");
  const h6 = splitHomePins([R("1"), R("2", { pinned: true }), R("3"), R("4", { pinned: true }), R("5")], isP);
  eq([ids(h6.pinnedRows), ids(h6.rest)], [["2", "4"], ["1", "3", "5"]], "H6 순서는 들어온 그대로(시간축이 정한 순서를 지어내지 않는다)");
  eq(ids(pinnedFirst([R("1"), R("2", { pinned: true }), R("3"), R("4", { pinned: true })])), ["2", "4", "1", "3"], "H7 카드 안: 고정한 줄이 맨 위, 나머지는 순서 그대로");

  const s = splitSessAxis([R("p1", { pinned: true, group: "고정" }), R("q", { project: { id: 7 }, group: "오늘" }), R("q2", { pinned: true, project: { id: 7 }, group: "고정" }),
    R("t1"), R("t2"), R("y1", { group: "어제" })], isP);
  eq([ids(s.pinnedRows), ids(s.pinnedProjRows), s.dated.map((d) => [d.group, ids(d.rows)])],
    [["p1"], ["q", "q2"], [["오늘", ["t1", "t2"]], ["어제", ["y1"]]]],
    "S1 ★세션별 축: 고정한 프로젝트의 줄은 고정 여부와 무관하게 카드째 · 다른 고정 줄은 세션 카드 · 나머지는 날짜 카드");
  eq(splitSessAxis([R("a"), R("b", { group: "어제" }), R("c")], isP).dated.map((d) => d.group), ["오늘", "어제", "오늘"],
    "S2 경계: 같은 묶음 이름이 떨어져 나오면 두 구간이다(순서를 새로 짓지 않는다)");
  eq(splitSessAxis([R("a", { group: undefined })], isP).dated.map((d) => [d.group, ids(d.rows)]), [["", ["a"]]], "S3 묶음 이름이 없으면 이름 없는 구간 하나");
  const s4 = splitSessAxis(null, isP);
  ok(!s4.pinnedRows.length && !s4.pinnedProjRows.length && !s4.dated.length, "S4 행이 없으면 셋 다 빈 배열");

  //  P — 세션별 축의 그림 설계(planSessAxis). 자기 화면 줄 = project.self(#3870).
  const self = (r) => !!(r.project && r.project.self);
  const plan = planSessAxis([R("a"), R("pg", { project: { id: 7, self: true }, group: "오늘" }), R("q", { project: { id: 7 } }),
    R("b"), R("pin", { pinned: true, group: "고정" }), R("y", { group: "어제" })], isP, self);
  eq([ids(plan.pinRows), ids(plan.cardRows), plan.dated.map((d) => [d.group, ids(d.rows)])],
    [["pin"], ["q"], [["오늘", ["a", "pg", "b"]], ["어제", ["y"]]]],
    "P1 ★고정한 프로젝트의 자기 화면 줄은 카드에 안 들어가고, 날짜 카드의 원래 자리로 돌아간다(세션별 축에서 걷지 않는다 · #3870 E9)");
  const plan2 = planSessAxis([R("pg", { pinned: true, project: { id: 7, self: true }, group: "고정" }), R("q", { project: { id: 7 } })], isP, self);
  eq([ids(plan2.pinRows), ids(plan2.cardRows), plan2.dated.length], [["pg"], ["q"], 0], "P2 사람이 꽂은 자기 화면 줄은 「고정」 세션 카드로(카드 안에는 안 넣는다)");
  const plan3 = planSessAxis([R("a"), R("pg", { project: { id: 7, self: true } }), R("b", { group: "어제" }), R("c")], isP, self);
  eq(plan3.dated.map((d) => [d.group, ids(d.rows)]), [["오늘", ["a", "pg"]], ["어제", ["b"]], ["오늘", ["c"]]], "P3 경계: 되돌린 뒤에도 떨어진 같은 이름은 두 구간(순서를 새로 짓지 않는다)");
  const plan4 = planSessAxis([R("a"), R("q", { project: { id: 7 } })], isP, self);
  eq([ids(plan4.cardRows), plan4.dated.map((d) => ids(d.rows))], [["q"], [["a"]]], "P4 자기 화면 줄이 없으면 나누기 그대로");
  const plan5 = planSessAxis(null, isP, self);
  ok(!plan5.pinRows.length && !plan5.cardRows.length && !plan5.dated.length, "P5 행이 없으면 셋 다 빈 배열");

  //  N — 프로젝트별 축의 카드 나누기(planNowCards · #4551, 원준 2026-10-04 «지금 볼 것만 올리고 나머지는 아래에»).
  //   「지금 볼 것」 줄만 프로젝트별 조각 카드(now:p:<id>)로 올라가고, 그 프로젝트의 나머지 줄은 제 날짜 카드(p:<id>)에 남는다.
  const { planNowCards } = pins;
  ok(typeof planNowCards === "function", "N0 카드 나누기 잣대(planNowCards)가 잎 모듈에 있다");
  if (typeof planNowCards === "function") {
    const NOW = "지금 볼 것";
    const shape = (cs) => cs.map((c) => [c.key, c.now, c.fold, ids(c.rows)]);
    const n1 = planNowCards([R("w", { group: NOW }), R("a"), R("b"), R("c", { group: "어제" })], isP, NOW);
    eq(shape(n1), [["now:p:1", true, false, ["w"]], ["p:1", false, true, ["a", "b", "c"]]],
      "N1 ★★ 볼 일 있는 한 줄만 「지금 볼 것」 조각 카드로 — 같은 프로젝트의 나머지는 제 카드에 남는다(카드째 올라가지 않는다)");
    const n2 = planNowCards([R("w1", { group: NOW }), R("x", { group: NOW, project: { id: 2 } }), R("w2", { group: NOW }), R("a")], isP, NOW);
    eq(shape(n2), [["now:p:1", true, false, ["w1", "w2"]], ["now:p:2", true, true, ["x"]], ["p:1", false, true, ["a"]]],
      "N2 ★ 같은 프로젝트의 「지금 볼 것」 줄 여럿은 한 카드에 묶인다 · 카드 순서는 처음 나온 순서");
    const n3 = planNowCards([R("w", { group: NOW })], isP, NOW);
    eq(shape(n3), [["now:p:1", true, true, ["w"]]], "N3 ★ 줄이 전부 「지금 볼 것」이면 조각 카드 하나뿐 — 「지난 세션」 접힘은 이 카드가 든다(안 그러면 그 세션들이 어디에도 없다)");
    const n4 = planNowCards([R("a"), R("b", { group: "어제" })], isP, NOW);
    eq(shape(n4), [["p:1", false, true, ["a", "b"]]], "N4 볼 일이 없는 프로젝트는 종전 그대로 카드 하나");
    const n5 = planNowCards([R("w", { group: NOW, project: { id: 7 } }), R("q", { project: { id: 7 } })], isP, NOW);
    eq(shape(n5), [["p:7", false, true, ["w", "q"]]], "N5 ★ 고정한 프로젝트는 나누지 않는다 — 고정한 단위가 그대로 움직인다");
    const n6 = planNowCards([R("w", { group: NOW, project: null }), R("z", { project: { id: 0 } })], () => true, NOW);
    eq(shape(n6), [["now:p:0", true, false, ["w"]], ["p:0", false, true, ["z"]]], "N6 경계: 「프로젝트 없음」(null · id 0)도 같은 규칙으로 나눈다(고정할 수 없으므로 늘 나눈다)");
    eq(n1.map((c) => [c.pkey, c.id]), [["p:1", 1], ["p:1", 1]], "N7 두 조각 모두 프로젝트 키(pkey)는 같다 — 압정 · 「지난 세션」 통은 프로젝트 단위");
    ok(planNowCards(null, isP, NOW).length === 0 && planNowCards([], isP, NOW).length === 0, "N8 행이 없거나 null 이면 빈 결과");
    const n9 = planNowCards([R("a"), R("w", { group: NOW }), R("b")], isP, NOW);
    eq(shape(n9), [["p:1", false, true, ["a", "b"]], ["now:p:1", true, false, ["w"]]], "N9 경계: 정렬이 안 된 입력도 줄을 잃지 않는다(순서를 지어내지 않는다 — 줄 세우기는 orderCards 의 몫)");
    for (const [name, cs] of [["N1", n1], ["N2", n2], ["N3", n3], ["N4", n4], ["N5", n5], ["N6", n6], ["N9", n9]]) {
      const per = new Map();
      for (const c of cs) per.set(c.pkey, (per.get(c.pkey) || 0) + (c.fold ? 1 : 0));
      ok([...per.values()].every((n) => n === 1), `N10·${name} ★★ 「지난 세션」 접힘을 드는 카드는 프로젝트마다 정확히 한 장(두 번도 0번도 아니다)`);
    }
  }

  //  K — 프로젝트별 축의 「고정」 조각 카드(planPinCards · #6650, 원준 2026-12-21 «고정 란에 있는 애들 한해서 프로젝트 단위로 묶어서»).
  //   고정한 세션을 프로젝트마다 조각 카드(pin:p:<id>)로 묶는다. 묶을 머리가 없는 줄(프로젝트 없음 · 자기 화면)은 loose 로 남는다.
  //   fail-first(2026-12-21): 고치기 전 잎 모듈(origin/main)에는 planPinCards 가 없어 K0 가 빨강이고 K1~K9 는 돌지 못한다.
  const { planPinCards } = pins;
  ok(typeof planPinCards === "function", "K0 「고정」 조각 카드 잣대(planPinCards)가 잎 모듈에 있다");
  if (typeof planPinCards === "function" && typeof planNowCards === "function") {
    const P = (id, pid, o = {}) => R(id, { pinned: true, group: "고정", project: pid === null ? null : { id: pid }, ...o });
    const pshape = (p) => [p.cards.map((c) => [c.key, ids(c.rows)]), ids(p.loose)];
    const k1 = planPinCards([P("a", 1), P("b", 1), P("c", 2)], self);
    eq(pshape(k1), [[["pin:p:1", ["a", "b"]], ["pin:p:2", ["c"]]], []],
      "K1 ★★ 고정한 세션은 프로젝트마다 조각 카드 한 장으로 묶인다(같은 프로젝트의 고정 세션 둘은 한 카드)");
    const k2 = planPinCards([P("a", 1), P("c", 2), P("b", 1)], self);
    eq(pshape(k2), [[["pin:p:1", ["a", "b"]], ["pin:p:2", ["c"]]], []],
      "K2 같은 프로젝트의 줄이 떨어져 나와도 한 카드 · 카드 순서는 처음 나온 순서(순서를 지어내지 않는다)");
    const k3 = planPinCards([P("x", null), P("a", 1), P("z", 0)], self);
    eq(pshape(k3), [[["pin:p:1", ["a"]]], ["x", "z"]],
      "K3 ★ 경계: 프로젝트가 없는 고정 줄(null · id 0)은 묶을 머리가 없다 — 머리 없는 카드(loose)에 남는다(걷히지 않는다)");
    const k4 = planPinCards([P("pg", 5, { project: { id: 5, self: true } }), P("s", 5)], self);
    eq(pshape(k4), [[["pin:p:5", ["s"]]], ["pg"]],
      "K4 ★ 경계: 프로젝트 자신의 화면 줄은 카드 안에 안 선다(#3870) — 꽂은 자리(loose)에 남고, 같은 프로젝트의 세션은 조각 카드로");
    eq(k1.cards.map((c) => [c.pkey, c.id, c.pin, c.now, c.fold, c.liv]), [["p:1", 1, true, false, false, false], ["p:2", 2, true, false, false, false]],
      "K5 ★ 조각 카드는 「지난 세션」 접힘을 들지 않는다(fold 거짓 — «고정 란에 있는 애들 한해서») · 프로젝트 키는 그 프로젝트(압정 · 새 세션)");
    const k6a = planPinCards(null, self), k6b = planPinCards([], self);
    ok(!k6a.cards.length && !k6a.loose.length && !k6b.cards.length && !k6b.loose.length, "K6 행이 없거나 null 이면 빈 결과");
    eq(pshape(planPinCards([P("x", null), P("z", 0)], self)), [[], ["x", "z"]], "K6b 경계: 고정 줄이 전부 프로젝트 없음이면 조각 카드가 없다(빈 카드를 만들지 않는다)");
    const k7in = [P("x", 0), P("a", 1), P("y", null), P("b", 2)];
    const k7before = ids(k7in).join(",");
    eq([ids(planPinCards(k7in, self).loose), ids(k7in).join(",") === k7before], [["x", "y"], true], "K7 loose 의 순서는 들어온 그대로 · 들어온 배열을 건드리지 않는다");
    ok(planNowCards([R("a"), R("w", { group: "지금 볼 것" })], isP, "지금 볼 것").every((c) => c.pin === false),
      "K8 「지금 볼 것」 조각 · 날짜 카드는 「고정」 조각이 아니다(pin 거짓 — 두 조각의 접힘 · 자리 규칙이 섞이지 않는다)");
    //  K9 — 화면이 부르는 순서 그대로(splitHomePins → planPinCards · planNowCards). 프로젝트 7 은 카드째 고정.
    const k9rows = [P("a", 1), P("n", 7), P("x", null), R("q1"), R("q7", { project: { id: 7 } }), R("w", { group: "지금 볼 것" })];
    const k9cut = splitHomePins(k9rows, isP);
    const k9pin = planPinCards(k9cut.pinnedRows, self);
    const k9rest = planNowCards(k9cut.rest, isP, "지금 볼 것");
    const k9all = [...k9pin.loose, ...k9pin.cards.flatMap((c) => c.rows), ...k9rest.flatMap((c) => c.rows)];
    eq([pshape(k9pin), k9rest.map((c) => [c.key, ids(c.rows)]), ids(k9all).sort().join(","), new Set(k9all).size],
      [[[["pin:p:1", ["a"]]], ["x"]], [["p:7", ["n", "q7"]], ["p:1", ["q1"]], ["now:p:1", ["w"]]], "a,n,q1,q7,w,x", 6],
      "K9 ★★ 한 줄은 한 자리에만 선다 — 고정 세션은 조각 카드에, 그 프로젝트의 나머지는 제 카드에 · 고정한 프로젝트 안의 고정 세션은 그 카드 안에 남는다");
  }
}

if (ask) {
  const { isInjectedPrompt, cleanAskText } = ask;
  eq([isInjectedPrompt('<agent-message from="a0643242">'), isInjectedPrompt('  \n<agent-message from="x">'), isInjectedPrompt("머지하고 다음 롤 로그까지 확인해줘"), isInjectedPrompt("이 글에 <agent-message 가 섞여 있다")],
    [true, true, false, false], "A1 ★하네스가 끼운 글(`<agent-message …>`)은 앞머리로 가른다 — 앞 공백도 · 사람 말 가운데 태그는 사람 말");
  eq([cleanAskText('어 최종 질문지 보내줄게. <pasted_content id="3bf5">질문 순서</pasted_content> 봐줘'), cleanAskText('보내줄게 <pasted_content id="x">잘린 꼬리'),
    cleanAskText('<agent-message from="x">hi'), cleanAskText("   ")],
    ["어 최종 질문지 보내줄게. (붙여 넣은 글) 봐줘", "보내줄게 (붙여 넣은 글)", null, null],
    "A2 붙여 넣은 글 태그는 «(붙여 넣은 글)»로 줄인다(닫는 태그가 잘렸으면 끝까지) · 끼운 글 · 빈 값은 null");
}

// ───────────────────────── W. 배선 ─────────────────────────
const SIDE = code(read("web/v2/side.ts"));
const kids = cut(SIDE, "function projListKids(", "function projGrpCard(");
//  #6650 — 고정한 세션은 프로젝트마다 조각 카드로 서고(planPinCards), 머리 없는 세션 카드(pinCard)에는 묶을 프로젝트가 없는 줄만 남는다.
ok(/const pins = splitHomePins\(shown, projPinnedId\);/.test(kids) && /const rest = projCardRows\(pins\.rest\);/.test(kids)
  && /const pinPlan = planPinCards\(pinnedRows, \(r\) => projCardRows\(\[r\]\)\.length === 0\);/.test(kids)
  && /if \(pinPlan\.loose\.length\) kids\.push\(pinCard\(pinPlan\.loose, o\)\);/.test(kids) && !/pinCard\(pinnedRows, o\)/.test(kids),
  "W1a ★프로젝트별 축: 잎 모듈로 나누고, 묶을 프로젝트가 없는 고정 줄만 머리 없는 세션 카드(pinCard)에 선다 — 카드 밖 줄이 없다");
ok(/const pinSlices = pinSliceGroups\(pinPlan\.cards\);/.test(kids)
  && /kids\.push\(pinCard\(pinPlan\.loose, o\)\);\s*for \(const g of pinSlices\) kids\.push\(projGrpCard\(g, ro, false, standingSess\)\);\s*for \(const g of pinnedGrps\) kids\.push\(projGrpCard\(g, ro, false, standingSess\)\);/.test(kids)
  //  #6692 — 프로젝트 카드는 고정 칸 옵션(ro)을 받는다 · 머리 없는 카드(pinCard)는 두 축이 같이 쓰는 부품이라 o 그대로다.
  && /const ro: RowOpts = \{ \.\.\.o, pinnedMenu: true \};/.test(kids),
  "W8a ★★ 프로젝트별 축의 「고정」 층: 머리 없는 카드 → 고정 세션 조각 카드(프로젝트마다) → 카드째 고정한 프로젝트 순서로 선다(#6650)");
{
  const psg = cut(SIDE, "function pinSliceGroups(", "\n}\n");
  ok(/g\.open = !grpClosed\.has\(g\.key\);/.test(psg) && !/cardOpenVerdict|stepCardHold|cardHolds|orderCards|pastPeek/.test(psg),
    "W8b 「고정」 조각 카드는 기본이 펴짐 — 사람이 접은 것만 접힌다(끝난 세션만 든 카드도 · 자리 자물쇠 · 줄 세우기를 타지 않는다)");
  ok(/if \(key\.startsWith\(PIN_CARD\)\) \{\s*if \(wasOpen\) grpClosed\.add\(key\); else grpClosed\.delete\(key\);\s*saveSet\(GRPCLOSED_STORE, grpClosed\);\s*repaintList\(\);\s*return;\s*\}/.test(cut(SIDE, "function toggleGrp(", "\n}\n")),
    "W8c 「고정」 조각 카드를 접고 편 것은 남는다(grpClosed) — 끝난 세션만 든 카드여도 페이지 수명 엿보기(pastPeek)로 새지 않는다");
  ok(!/planPinCards|pinSliceGroups/.test(cut(SIDE, "function sessAxisKids(", "\n}\n")),
    "W8d 세션별 축은 그대로 — 고정한 세션은 머리 없는 세션 카드 한 장에 선다(묶기를 켠 축에서만 묶는다)");
}
const card = cut(SIDE, "function projGrpCard(", "function cardPastHead(");
ok(/const pinIn = pinnedFirst\(g\.rows\)\.filter\(\(r\) => r\.pinned\);/.test(card) && /foldCardRows\(g\.rows\.filter\(\(r\) => !r\.pinned\)/.test(card)
  && /\.\.\.pinIn\.map\(row\),\s*\.\.\.fold\.now\.map\(row\)/.test(card),
  "W1b ★카드 안 고정 줄은 맨 위에 서고 「지난 세션」 뒤로 접히지 않는다");
const pc = cut(SIDE, "function pinCard(", "\n}");
//  #3870(원준 2026-10-17) — 둘째 줄은 자리와 무관하게 늘 소속 프로젝트(projLineEl). 종전 projLine 옵션은 걷혔다.
ok(/one: false/.test(pc) && /v2-pg--pins/.test(pc) && !/v2-pg-row/.test(pc) && !/projLine: true/.test(pc)
  && /inst\.icon === 'chat'\s*\?\s*projLineEl\(inst\)/.test(cut(SIDE, "function appRowEl(", "\n}\n")),
  "W1c 「고정」 세션 카드는 머리가 없고, 줄 둘째 칸이 소속 프로젝트다(모든 두 줄 세션 줄과 같은 붓 projLineEl)");
const al = cut(SIDE, "function appListKids(", "\n}\n");
const sx = cut(SIDE, "function sessAxisKids(", "\n}\n");
ok(/groupProj \? projListKids\(shown, o\) : sessAxisKids\(shown, o\)/.test(al) && /if \(kids\.length\) return kids;/.test(al),
  "W2a 세션별 축은 sessAxisKids 로 그린다 · 빈 화면은 그린 것으로 가른다(#3870 E2 그대로)");
ok(/const plan = planSessAxis\(shown, projPinnedId, \(r\) => projCardRows\(\[r\]\)\.length === 0\);/.test(sx) && /text: PINNED_BUCKET/.test(sx) && /kids\.push\(pinCard\(plan\.pinRows, o\)\)/.test(sx)
  && /projGroups\(plan\.cardRows, false, false\)/.test(sx) && /projGrpCard\(g, o, false, standingSess\)/.test(sx) && /into\.push\(dayCard\(d\.group, d\.rows, o, i\)\)/.test(sx)
  && (sx.match(/projCardRows/g) || []).length === 1,
  "W2b ★세션별 축도 같은 「고정」 층(세션 카드 + 고정한 프로젝트 카드, 자리 기억은 안 건드림) · 나머지는 날짜 카드");
//  #5319(원준 2026-11-04 v2 확정안) — 어제와 그 앞 날짜는 두 축 모두 「이전 날짜 n」 한 줄 뒤로 접힌다.
{
  const pl = cut(SIDE, "function projListKids(", "\n}\n");
  ok(/const into = past \? older : kids;/.test(sx) && /olderFold\(kids, older, olderN, `세션 \$\{olderN\}개`\)/.test(sx)
    && /const past = isPastDay\(g\.bucket\);/.test(pl) && /olderFold\(kids, older, olderN, `프로젝트 \$\{olderN\}개`\)/.test(pl),
    "W2c 세션별 · 프로젝트별 축 모두 지난 날짜 묶음을 「이전 날짜 n」 뒤로 접는다");
  const of = cut(SIDE, "function olderFold(", "\n}\n");
  ok(/const open = olderOpen \|\| !kids\.length;/.test(of) && /if \(open\) kids\.push\(\.\.\.older\);/.test(of) && /'aria-expanded': String\(open\)/.test(of),
    "W2d 위에 선 것이 없으면 펴 두고, 펼침은 aria-expanded 로 말한다");
}
const dc = cut(SIDE, "function dayCard(", "\n}");
ok(dc.length > 0 && !/projCardRows|filter\(/.test(dc) && /data-anch': `day:\$\{seq\}:\$\{group\}`/.test(dc),
  "W2c 날짜 카드는 받은 줄을 거르지 않고 다 그린다 · 앵커에 구간 순번(같은 이름 두 구간이 겹치지 않게)");
const LA = code(read("web/v2/last-ask.ts")), ST = code(read("web/v2/sess-tail.ts"));
const lastAskFn = cut(LA, "export function lastAsk(", "\n}");
ok(/shorten\(s\.raw\.lastPrompt\)/.test(lastAskFn) && !/cleanAskText/.test(lastAskFn) && /\(cleanAskText\(t\) \|\| ''\)/.test(cut(LA, "function shorten(", "\n}"))
  && /const INJ_RE = INJECTED_RE;/.test(ST),
  "W3 ★서버 칸(lastPrompt)과 꼬리 조회가 같은 식(lib/ask-text)으로 끼운 글을 거른다 · 서버 칸은 shorten 안에서 한 번만");
const IC = read("web/lib/icon-paths.ts"), CSS40 = read("public/styles/40-v2.css");
ok(/\n  projGroup: 'M5\.18 1\.61 A4\.93 4\.93 0 1 0 10\.11 6\.54 /.test(IC) && !/\n  folderRows:/.test(IC)
  && /icon\('projGroup', 'v2-axisbtn-ic'\)/.test(cut(SIDE, "function axisBtn(", "\n}\n"))
  && /\.v2-axisbtn-ic \{ width: 15px; height: 15px;[^}]*stroke-width: 1\.9;/.test(CSS40),
  "W4 묶기 토글 아이콘 = 작은 과녁과 아래 줄 둘(projGroup · #4233 2026-10-04 고른 그림 · 15px · 1.9 선)");
//  #4551 — 「지금 볼 것」 조각 카드 배선.
const pgs = cut(SIDE, "function projGroups(", "function grpSums(");
ok(/planNowCards\(rest, projPinnedId, PRIORITY_GROUP\)/.test(pgs), "W7a ★프로젝트 카드 묶기는 잎 모듈(planNowCards)이 한다 — 「지금 볼 것」 줄만 조각 카드로");
ok(/if \(hold\) for \(const k of \[\.\.\.nowClosed\]\) if \(!byKey\.has\(k\)\) nowClosed\.delete\(k\);/.test(pgs),
  "W7f 조각 카드의 접힘은 프로젝트별 축의 판에서만 정리한다 — 세션별 축을 다녀와도 접은 것이 남는다");
ok(/if \(g\.now\) \{ g\.open = searching \|\| !nowClosed\.has\(g\.key\); continue; \}/.test(pgs),
  "W7b 조각 카드는 기본이 펴짐 — 올라온 줄이 곧 그 카드의 내용이다(사람이 접은 것만 이 페이지 동안 접힘)");
ok(/if \(key\.startsWith\(NOW_CARD\)\) \{ if \(wasOpen\) nowClosed\.add\(key\); else nowClosed\.delete\(key\); repaintList\(\); return; \}\s*if \(allPast\)/.test(cut(SIDE, "function toggleGrp(", "\n}\n")),
  "W7c 조각 카드 접기·펴기는 페이지 수명(nowClosed)만 — 영속 기억(grpClosed·grpOpened)에 안 적힌다");
ok(/pinBtn\(g\.pkey,/.test(cut(SIDE, "function projGrpHead(", "function grpFacesEl(")) && !/pinBtn\(g\.key,/.test(SIDE),
  "W7d 압정은 프로젝트 키(pkey)로 — 조각 카드에서 눌러도 그 프로젝트가 고정된다");
ok(/g\.now \? \{ now: [^}]*folded: \[\], open: false \}/.test(card) && /const extra = !g\.fold \? \{ rows: \[\], total: 0 \}/.test(card)
  && /pastSet\.has\(g\.pkey\)/.test(card) && !/pastSet\.has\(g\.key\)/.test(card) && /cardPastHead\(g\.pkey,/.test(card),
  "W7e ★조각 카드는 줄을 접지 않고, 「지난 세션」은 잎 모듈이 고른 카드(fold)만 든다(한 프로젝트에 접힘은 한 번)");
const tp = cut(SIDE, "function togglePin(", "\n}\n");
ok(/repaintList\(\);/.test(tp) && !/if \(groupProj\) repaintList\(\);/.test(tp), "W5 프로젝트 압정은 두 축 모두 다시 그린다(세션별 축도 이 핀을 쓴다)");
const CSS = read("public/styles/47-v2-rail.css");
ok(/\.v2-home-cards \.v2-app-group \{ padding: 16px 8px 6px; \}/.test(CSS) && /\.v2-home-cards \.v2-pg \+ \.v2-pg[^{]*\{ margin-top: 8px; \}/.test(CSS)
  && /grid-template-rows: 22px 16px;/.test(CSS) && /\.v2-home-cards \.v2-app-inst \{ padding-left: 8px; \}/.test(CSS) && /\.v2-home-cards \.v2-app-inst-open \{ gap: 7px; \}/.test(CSS),
  "W6 홈 목록 간격 한 벌 — 이름표 16/6 · 카드 사이 8 · 두 줄 22+16 · 기둥(아이콘 28 · 제목 52)");

console.log(`\n#4233 홈 사이드바 고정 카드: ${pass} passed${fail ? `, ${fail} FAILED` : ""}`);
process.exit(fail ? 1 : 0);
