// 글자 그대로 찾기의 비교식 PG 통합 테스트(#6820) — **실제 Postgres 필요**(기본 npm test 체인 밖).
//  CI 의 postgres 잡에서, 또는 로컬에서 수동 실행: npm run build && ITEMS_DATABASE_URL=… node src/v6/search-word.pg-test.mjs
//
// 왜 이 계층인가: grepWhere 는 빠르게 하려고 ILIKE 대신 `strpos(lower(글 COLLATE "C"), 낱말)` 을 쓴다. 지킬 약속은 «빨라져도 고르는 글은 종전과 같다» 이고,
//  그것은 대소문자를 바꾸는 DB 만 안다. 그래서 같은 글 묶음에 종전 비교(ILIKE)와 지금 비교를 나란히 대어 고른 행을 견준다.
//
//  W1 대표 글 × 대표 낱말 — 영문 대소문자 · 한글 · 와일드카드 글자(% _ \) · 기호 · 이모지 · 줄바꿈 · 빈 글 · NULL · 영문 밖의 대소문자(é Д ẞ Ａ)
//  W2 고른 행이 실제로 맞는 행인가(두 비교가 함께 틀리는 경우를 막는다)
//  W3 plain — «그대로 또는 조사 뗀 꼴» 을 뗀 꼴 하나로 대어도 같다
//  W4 마구 섞은 글 400개 × 글에서 떼어 낸 낱말 240개(대소문자를 뒤집어)
//  W5 여러 낱말(AND) · 여러 칸(OR)
const DIST = new URL("../../dist", import.meta.url).href.replace(/\/$/, "");
const { itemsPool } = await import(`${DIST}/db/client.js`);
const { grepWhere, likeEscape, parseGrep, parsePlainGrep } = await import(`${DIST}/v6/search-util.js`);

let pass = 0, fail = 0;
const chk = (n, c, why = "") => { if (c) { pass++; console.log(`ok  ${n}`); } else { fail++; console.error(`FAIL ${n} — ${why}`); } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 글 묶음에서 술어에 맞는 자리(1부터). 술어는 `t.x` 한 칸에 댄다. */
const picked = async (texts, where, params) => (await itemsPool.query(
  `SELECT t.i::int AS i FROM unnest($${params.length + 1}::text[]) WITH ORDINALITY AS t(x, i) WHERE ${where} ORDER BY 1`, [...params, texts])).rows.map((r) => r.i);
const now = (texts, plan) => { const params = []; const where = grepWhere(["t.x"], plan, params); return picked(texts, where, params); };
/** 종전 비교 — 낱말마다 꼴끼리 OR, 낱말끼리 AND. */
const was = (texts, groups) => {
  const params = [];
  const where = groups.map((g) => "(" + g.map((w) => { params.push(`%${likeEscape(w)}%`); return `t.x ILIKE $${params.length} ESCAPE '\\'`; }).join(" OR ") + ")").join(" AND ");
  return picked(texts, where, params);
};

const TEXTS = [
  "markUsed() 를 부른다", "MARKUSED", "mark used", "마크다운 안의 markUsed를", "연결이 부족하다", "재연결", "연 결", "DB연결 20개", "db연결", "100% 완료", "1000 완료",
  "a_b", "aXb", "A_B", "c\\d", "c\\\\d", "통합검색(⌘K)", "통합검색(⌘k)", "#6820", "#68201", "src/v6/Knowledge-Store.ts", "[[Some-Key]]", "", null, " ", "줄\n바꿈", "탭\t사이",
  "É clair", "é clair", "ДОМ", "дом", "ＡＢ", "ａｂ", "Straße", "STRASSE", "ẞ", "😀 이모지", "日本語の文書", "カナ", "ｶﾅ", "각 (첫가끝)", "각 (완성형)", "ㄱㄱ", "«말»·—…",
];
const WORDS = ["markused", "markUsed", "MARK", "연결", "db연결", "DB연결", "100%", "%", "_", "a_b", "\\", "c\\d", "(⌘K)", "#6820", "KNOWLEDGE-store", "[[some-key]]", "", " ", "바꿈", "\n", "\t",
  "é", "É", "дом", "ДОМ", "ＡＢ", "ß", "ẞ", "😀", "日本", "カナ", "각", "각", "ㄱㄱ", "»·", "없는말"];
{
  const diff = [];
  for (const w of WORDS) { const a = await now(TEXTS, { mode: "tokens", tokens: [w] }), b = await was(TEXTS, [[w]]); if (!same(a, b)) diff.push(`«${w}» 지금 ${a} · 종전 ${b}`); }
  chk(`W1 대표 낱말 ${WORDS.length}개 × 글 ${TEXTS.length}개 — 종전 비교와 같은 글`, !diff.length, diff.join(" / "));
}
{
  const at = async (w) => (await now(TEXTS, { mode: "tokens", tokens: [w] })).map((i) => TEXTS[i - 1]);
  chk("W2 영문은 대소문자를 가리지 않는다", same(await at("markUSED"), ["markUsed() 를 부른다", "MARKUSED", "마크다운 안의 markUsed를"]), JSON.stringify(await at("markUSED")));
  chk("W2 한글 낱말은 글자 그대로", same(await at("연결"), ["연결이 부족하다", "재연결", "DB연결 20개", "db연결"]), JSON.stringify(await at("연결")));
  chk("W2 % · _ · \\ 는 와일드카드가 아니다", same([await at("100%"), await at("a_b"), await at("c\\d")], [["100% 완료"], ["a_b", "A_B"], ["c\\d"]]), JSON.stringify([await at("100%"), await at("a_b"), await at("c\\d")]));
}
{
  const diff = [];
  for (const q of ["연결을", "검색(⌘K)", "markUsed를", "이가", "연결이 부족은", "\"연결이 부족\"", "é는", "%로"]) {
    const plan = parsePlainGrep(q);
    const a = await now(TEXTS, plan), b = await was(TEXTS, plan.terms.map((x) => (x.stem !== x.t && x.stem.length >= 2 ? [x.t, x.stem] : [x.t])));
    if (!same(a, b)) diff.push(`«${q}» 지금 ${a} · 종전 ${b}`);
  }
  chk("W3 plain — 조사 뗀 꼴 하나로 대도 «그대로 또는 뗀 꼴» 과 같은 글", !diff.length, diff.join(" / "));
}
{
  //  씨앗을 박은 난수 — 실패하면 같은 글로 다시 돌릴 수 있다. 소문자가 영문이 되는 두 글자(U+212A · U+0130)는 넣지 않는다(containsWord 주석의 알려진 차이).
  //  곱셈은 Math.imul 로 한다 — 그냥 곱하면 2^53 을 넘어 아래 비트가 사라지고, 한 글자 낱말만 나온다.
  let seed = 6820; const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 16) % n; };
  const ABC = [..."aAbBkKiIsSzZ019 _%\\-./#()[]{}\"'가각힣연결검색을를은는éÉñÑдДßẞａＡⓐⒶφΦ日カ😀·—\n"];
  const texts = Array.from({ length: 400 }, () => Array.from({ length: 3 + rnd(40) }, () => ABC[rnd(ABC.length)]).join(""));
  const flip = (s) => [...s].map((c) => (rnd(2) ? c.toUpperCase() : c.toLowerCase())).join("");
  const words = Array.from({ length: 240 }, () => { const cs = [...texts[rnd(texts.length)]], i = rnd(cs.length); return flip(cs.slice(i, i + 1 + rnd(4)).join("")); });
  const kinds = { 서로_다른: new Set(words).size, 여러_글자: words.filter((w) => [...w].length > 1).length, 대문자: words.filter((w) => w !== w.toLowerCase()).length, 새_식: words.filter((w) => grepWhere(["x"], { mode: "tokens", tokens: [w] }, []).includes("strpos")).length };
  chk("W4 낱말이 고루 섞였다 — 여러 글자 · 대문자 · 새 식과 ILIKE 로 가는 것이 모두 넉넉하다",
    kinds.서로_다른 > 150 && kinds.여러_글자 > 120 && kinds.대문자 > 50 && kinds.새_식 > 60 && words.length - kinds.새_식 > 60, JSON.stringify(kinds));
  const diff = []; let hits = 0;
  await Promise.all(Array.from({ length: 6 }, async (_, k) => {
    for (let j = k; j < words.length; j += 6) {
      const w = words[j], a = await now(texts, { mode: "tokens", tokens: [w] }), b = await was(texts, [[w]]);
      hits += b.length; if (!same(a, b)) diff.push(`${JSON.stringify(w)} 지금 ${a.length} · 종전 ${b.length}`);
    }
  }));
  chk(`W4 마구 섞은 글 ${texts.length}개 × 낱말 ${words.length}개(맞은 자리 ${hits}) — 종전 비교와 같은 글`, !diff.length && hits > words.length, diff.slice(0, 6).join(" / "));
}
{
  const params = []; const where = grepWhere(["t.name", "t.body"], parseGrep("KEY 연결"), params);
  const rows = (await itemsPool.query(`SELECT t.name FROM (VALUES ('some-key', '연결'), ('연결', 'Key'), ('key', NULL), (NULL, 'KEY 재연결'), ('x', 'y')) AS t(name, body) WHERE ${where} ORDER BY t.name COLLATE "C" NULLS LAST`, params)).rows.map((r) => r.name);
  chk("W5 낱말끼리 AND · 칸끼리 OR — 한 칸이 비어도 다른 칸으로 맞는다", same(rows, ["some-key", "연결", null]), JSON.stringify(rows));
}

console.log(`\n${pass} 통과 · ${fail} 실패`);
await itemsPool.end();
process.exit(fail ? 1 : 0);
