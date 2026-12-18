// #6579 — 좁은 창에서 두 줄 이상으로 갈린 링크도 넓은 창과 똑같이 열리고 밑줄이 그어져야 한다(원준님 2026-12-18 «세션 창이
//  가로가 짧아서 두 줄로 보이는 링크들이 까맣게 표시되고 클릭이 안되다가 다시 가로를 늘리면 파랗게 바뀌고 클릭이 가능해진다»).
//  판정 기준(oracle)은 **같은 글을 넓은 창(한 줄)에 그렸을 때의 결과**다 — 클릭이 여는 주소, 밑줄이 덮는 링크 글자 수.
//  줄바꿈은 Claude Code 가 제 손으로 한다(Ink → wrap-ansi `{hard:true, trim:false}` — terminal.ts joinRows 머리말). 그 규칙을
//  그대로 옮겨(wrapLine) 한국어 답의 흔한 꼴 × 폭 30~140 × 오른쪽 여백 0·1칸을 다 그려 본다.
import assert from "node:assert/strict";
import { importTerminalModule } from "./standalone-terminal-env.mjs";

const { urlAtCell, underlineSegs } = await importTerminalModule();

const isWide = (c) => { const p = c.codePointAt(0); return (p >= 0x1100 && p <= 0x115F) || (p >= 0x2E80 && p <= 0x303E) || (p >= 0x3040 && p <= 0xA4CF) || (p >= 0xAC00 && p <= 0xD7A3) || (p >= 0xF900 && p <= 0xFAFF) || (p >= 0xFE30 && p <= 0xFE4F) || (p >= 0xFF00 && p <= 0xFF60) || (p >= 0xFFE0 && p <= 0xFFE6); };
const width = (s) => [...s].reduce((n, c) => n + (isWide(c) ? 2 : 1), 0);
const cells = (s) => [...s].map((c) => (isWide(c) ? c + "\0" : c)).join("");   // cellRow 와 같은 칸 정렬(넓은 글자 뒤 칸 '\0')

// wrap-ansi exec() 의 hard:true · trim:false · wordWrap:true 갈래(ANSI 없음) — 폭보다 긴 낱말만 폭에서 자르고, 꽉 찬 행 뒤의 빈칸은 다음 행 맨 앞에 둔다.
function wrapWord(rows, word, columns) {
  let visible = width(rows[rows.length - 1]);
  const chars = [...word];
  chars.forEach((ch, i) => {
    const len = width(ch);
    if (visible + len <= columns) rows[rows.length - 1] += ch; else { rows.push(ch); visible = 0; }
    visible += len;
    if (visible === columns && i < chars.length - 1) { rows.push(""); visible = 0; }
  });
  if (!visible && rows[rows.length - 1].length > 0 && rows.length > 1) rows[rows.length - 2] += rows.pop();
}
function wrapLine(text, columns) {
  const rows = [""];
  text.split(" ").forEach((word, index) => {
    let rowLength = width(rows[rows.length - 1]);
    if (index !== 0) {
      if (rowLength >= columns) { rows.push(""); rowLength = 0; }
      rows[rows.length - 1] += " "; rowLength++;
    }
    const len = width(word);
    if (len > columns) {
      const thisLine = 1 + Math.floor((len - (columns - rowLength) - 1) / columns);
      const nextLine = Math.floor((len - 1) / columns);
      if (nextLine < thisLine) rows.push("");
      wrapWord(rows, word, columns);
      return;
    }
    if (rowLength + len > columns && rowLength > 0 && len > 0) rows.push("");
    rows[rows.length - 1] += word;
  });
  return rows;
}
// 화면: 첫 행은 머리표(`⏺ ` · `  - ` · `  ⎿  `), 이어지는 행은 indent 칸 들여쓰기 · 오른쪽 여백 margin 칸.
const layout = (text, cols, mark, indent, margin) =>
  wrapLine(text, cols - indent - margin).map((r, i) => (i === 0 ? mark.padEnd(indent) : " ".repeat(indent)) + r);
const screen = (raw) => raw.map((r) => cells(r).replace(/ +$/, ""));

// 링크 글자들이 놓인 칸(행·열) — 줄바꿈 자리의 빈칸은 링크 글자가 아니다
function linkCells(raw, indent, link) {
  const chars = [];
  raw.forEach((r, ri) => { let col = 0; for (const ch of r) { if (col >= indent && ch !== " ") chars.push({ ri, col, ch }); col += width(ch); } });
  const at = chars.map((x) => x.ch).join("").indexOf(link);
  return at < 0 ? [] : chars.slice(at, at + [...link].length);
}
const covered = (segs, p) => segs.some((g) => g.row === p.ri && p.col >= g.c0 && p.col < g.c1);
// 넓은 창(한 줄) 기준값
function wide(mark, indent, text, link) {
  const raw = layout(text, 600, mark, indent, 0), rows = screen(raw);
  const pos = linkCells(raw, indent, link);
  assert.equal(raw.length, 1, "넓은 창 기준값이 한 줄이 아니다");
  const segs = underlineSegs(rows, [false], 0, 1, 600);
  return { url: urlAtCell(rows, [false], 0, pos[0].col, 600), cov: pos.filter((p) => covered(segs, p)).length };
}
// 좁은 창에서 링크가 걸친 행마다 첫 글자·가운데 글자를 눌러 보고, 밑줄이 덮는 글자 수를 잰다 — 넓은 창과 다르면 그 차이를 돌려준다.
function narrowDiff(text, link, { cols, margin = 0, mark = "⏺", indent = 2 }) {
  const raw = layout(text, cols, mark, indent, margin), rows = screen(raw), soft = rows.map(() => false);
  const pos = linkCells(raw, indent, link);
  assert.ok(pos.length, `시험 글에서 링크를 못 찾았다:\n${raw.join("\n")}`);
  const spread = [...new Set(pos.map((p) => p.ri))];
  const want = wide(mark, indent, text, link), bad = [];
  for (const ri of spread) {
    const on = pos.filter((p) => p.ri === ri);
    for (const p of [on[0], on[on.length >> 1]]) {
      const got = urlAtCell(rows, soft, ri, p.col, cols);
      if (got !== want.url) bad.push(`r${ri}c${p.col} 클릭 → ${JSON.stringify(got)}`);
    }
  }
  const segs = underlineSegs(rows, soft, 0, rows.length, cols);
  const cov = pos.filter((p) => covered(segs, p)).length;
  if (cov !== want.cov) bad.push(`밑줄 ${cov}/${pos.length}칸(넓은 창 ${want.cov})`);
  return { split: spread.length > 1, bad, raw, pos, want: want.url };
}
const show = (d, cols, margin) => `폭 ${cols} · 여백 ${margin}\n${d.raw.map((r) => "|" + r + "|").join("\n")}\n기대 ${JSON.stringify(d.want)}\n${d.bad.join("\n")}`;
// 갈렸고(split) 넓은 창과 같아야 한다 — 기대값이 링크 자체인지도 본다(넓은 창에서 링크가 아니면 시험이 아무것도 안 잰다)
function expectSame(text, link, o) {
  const d = narrowDiff(text, link, o);
  assert.ok(d.split, `시험 데이터가 두 행으로 갈리지 않았다(폭 ${o.cols}):\n${d.raw.join("\n")}`);
  assert.equal(d.want, link, `넓은 창에서도 이 링크가 아니다:\n${d.raw.join("\n")}`);
  assert.deepEqual(d.bad, [], show(d, o.cols, o.margin || 0));
  return d;
}

const PROJ = "https://lively-46e3.app.lvly.io/ui/#/projects2/p/6579";
const PR = "https://github.com/livewithlively/lively/pull/2180";
const WIN_KO = "C:\\Users\\USER\\workspace\\project\\6579\\링크-수정-검증-20261218.md";
const POSIX_KO = "/work/shared/project/6579/링크-수정-검증-20261218.md";
const PATCH = "/work/shared/project/6579/patches/links-after-2199.patch";

let pass = 0;
const t = (name, fn) => { fn(); pass++; console.log(`ok  ${name}`); };

// ── 엣지 표의 행마다 ─────────────────────────────────────────────────────
t("E1 ★ 주소 바로 뒤 조사(`…/p/6579에`)가 붙은 채 두 행으로 잘린 링크 — 두 행 어디를 눌러도 전체 주소 · 밑줄도 두 행 다", () => {
  for (const cols of [40, 50, 56]) for (const margin of [0, 1]) expectSame(`검증 결과는 ${PROJ}에 정리했습니다.`, PROJ, { cols, margin });
});
t("E2 ★ 괄호로 감싼 주소 + 조사(`프로젝트(https://…)에서`) — 앞의 한글까지 한 낱말로 잘려도 잇는다", () => {
  for (const cols of [30, 45, 59]) for (const margin of [0, 1]) expectSame(`프로젝트(${PR})에서 확인하세요.`, PR, { cols, margin });
});
t("E3 ★ 세 행 이상에 걸친 한글 경로 — 가운데 행(경로의 시작이 없는 조각)도 잇는다", () => {
  let three = 0;
  for (const link of [WIN_KO, POSIX_KO]) for (let cols = 30; cols <= 40; cols++) for (const margin of [0, 1]) {
    const text = `검증 결과는 ${link} 에 정리했습니다.`;
    if (new Set(linkCells(layout(text, cols, "⏺", 2, margin), 2, link).map((p) => p.ri)).size < 3) continue;
    three++;
    expectSame(text, link, { cols, margin });
  }
  assert.ok(three >= 4, `세 행에 걸친 경우를 ${three}번만 만났다`);
});
t("E4 ★ 한글 글자가 행 끝 한 칸에 못 들어가 행이 한 칸 짧아도(오른쪽 여백 1칸과 겹쳐도) 빈칸을 지어 넣지 않는다", () => {
  let shortRows = 0;
  for (let cols = 30; cols <= 80; cols++) for (const margin of [0, 1]) {
    const raw = layout(`검증 결과는 ${POSIX_KO} 에 정리했습니다.`, cols, "⏺", 2, margin);
    //  링크 글자가 이어지는 행이 한글로 시작하고 앞 행이 폭−여백보다 한 칸 짧은 자리만 고른다
    const k = raw.findIndex((r, i) => i > 0 && /^ {2}[가-힣]/.test(r) && width(raw[i - 1]) === cols - margin - 1 && linkCells(raw, 2, POSIX_KO).some((p) => p.ri === i));
    if (k < 1) continue;
    shortRows++;
    expectSame(`검증 결과는 ${POSIX_KO} 에 정리했습니다.`, POSIX_KO, { cols, margin });
  }
  assert.ok(shortRows >= 4, `한 칸 짧은 행을 ${shortRows}번만 만났다 — 시험이 그 자리를 재지 않는다`);
});
t("E5 확장자 안에서 잘리고 조사가 붙은 조각(`.pa` / `tch에`) — 확장자를 온전히 잇는다", () => {
  let found = 0;
  for (let cols = 30; cols <= 90; cols++) for (const margin of [0, 1]) {
    const text = `${PATCH}에 정리했습니다.`;
    const raw = layout(text, cols, "⏺", 2, margin);
    const k = raw.findIndex((r, i) => i > 0 && /^ {2}[a-z]{1,5}에/.test(r) && /\.[a-z]{0,4}$/.test(raw[i - 1]));
    if (k < 1) continue;
    found++;
    expectSame(text, PATCH, { cols, margin });
  }
  assert.ok(found >= 2, `확장자 안에서 잘린 자리를 ${found}번만 만났다`);
});
t("E6 꽉 찬 행 끝에서 링크가 끝나고 다음 행이 빈칸 + 영문 낱말(`   PR을`)로 시작 — 그 낱말을 주소에 붙이지 않는다", () => {
  //  wrap-ansi(trim:false)는 꽉 찬 행 뒤의 빈칸을 다음 행 맨 앞에 둔다 → 다음 행이 글 시작 칸보다 한 칸 더 들어간다.
  let seen = 0;
  for (const link of [PROJ, PR, WIN_KO, POSIX_KO, PATCH]) for (let cols = 30; cols <= 140; cols++) for (const margin of [0, 1]) {
    const text = `확인: ${link} PR을 main에 머지했고 API는 그대로입니다.`;
    const raw = layout(text, cols, "⏺", 2, margin);
    if (raw.findIndex((r) => /^ {3}PR을/.test(r)) < 1) continue;
    seen++;
    const d = narrowDiff(text, link, { cols, margin });
    assert.deepEqual(d.bad, [], show(d, cols, margin));
  }
  assert.ok(seen >= 3, `꽉 찬 행 뒤 빈칸 꼴을 ${seen}번만 만났다 — 시험이 그 자리를 재지 않는다`);
});
t("E7 앞 행이 0칸에서 머리표·들여쓰기 없이 시작하면 들여쓰기 비교를 하지 않는다 — 종전대로 잇는다", () => {
  const A = cells("/w/project/7/원준수정원준수정"), B = cells("  검토판.html");
  assert.equal(urlAtCell([A, B], [false, false], 1, 3, A.length), "/w/project/7/원준수정원준수정검토판.html");
  const U = "https://a.io/" + "z".repeat(60);
  assert.equal(urlAtCell([U.slice(0, 50), "  " + U.slice(50)], [false, false], 1, 3, 50), U);
});
t("E8 경계 — 여백 1칸 화면에서 두 조각의 합이 정확히 그 행 폭 + 1 이면 잇는다", () => {
  //  `⏺ 검증 결과는 https://…/#/pro` | `  jects2/p/6579 에 …` — 폭 55 · 여백 1: 글 폭 52, 주소 53자
  const d = expectSame(`검증 결과는 ${PROJ} 에 정리했습니다.`, PROJ, { cols: 55, margin: 1 });
  assert.equal(d.raw.length, 2);
});
t("E9 경계 — 이어지는 행 들여쓰기 8칸이면 잇고 9칸이면 잇지 않는다(종전)", () => {
  const T = "https://a.io/" + "q".repeat(150);
  const rows = (indent) => { const w = 100 - indent, out = []; for (let i = 0; i < T.length; i += w) out.push(" ".repeat(indent) + T.slice(i, i + w)); return out; };
  assert.equal(urlAtCell(rows(8), [false, false], 1, 20, 100), T);
  assert.notEqual(urlAtCell(rows(9), [false, false], 0, 20, 100), T);
});
t("E10 외부 URL 바로 뒤 조사가 잘린 채 — 한 줄일 때와 같은 주소(외부 주소는 한글 경로가 정당해 한 줄에서도 조사를 떼지 않는다 · #6460)", () => {
  const link = "https://example.com/docs/guide/getting-started";
  for (const cols of [30, 36, 41]) for (const margin of [0, 1]) {
    const d = narrowDiff(`안내는 ${link}에서 보세요.`, link, { cols, margin });
    assert.ok(d.split, `시험 데이터가 두 행으로 갈리지 않았다(폭 ${cols})`);
    assert.ok(d.want.startsWith(link), `넓은 창에서도 링크가 아니다: ${d.want}`);
    assert.deepEqual(d.bad, [], show(d, cols, margin));
  }
});
t("E11 폭을 우연히 채운 행 끝의 짧은 URL + 다음 행 보통 낱말 — 붙이지 않는다(종전)", () => {
  const rows = ["  see the doc at " + "x".repeat(46) + " https://a.io/abc", "  output and more words"];
  assert.equal(rows[0].length, 80);
  assert.equal(urlAtCell(rows, [false, false], 0, 70, 80), "https://a.io/abc");
});

// ── 전수: 모든 꼴 × 폭 30~140 × 오른쪽 여백 0·1칸 ─────────────────────────
const LINKS = [PROJ, PR, "https://lively-46e3.app.lvly.io/ui/#/f?root=shared&path=project%2F6579%2Freport.html", WIN_KO,
  "C:\\Users\\USER\\workspace\\project\\6579\\verification-report-20261218.md", POSIX_KO, PATCH, "project/6579/patches/links-all.patch"];
const CONTEXTS = {
  "문단 · 빈칸 뒤 조사": ["⏺", 2, (L) => `검증 결과는 ${L} 에 정리했습니다.`],
  "문단 · 바로 붙은 조사": ["⏺", 2, (L) => `검증 결과는 ${L}에 정리했습니다.`],
  "문단 · 링크만": ["⏺", 2, (L) => L],
  "문단 · 괄호 + 조사": ["⏺", 2, (L) => `프로젝트(${L})에서 확인하세요.`],
  "문단 · 마침표": ["⏺", 2, (L) => `결과 파일은 ${L}.`],
  "문단 · 뒤에 영문으로 시작하는 낱말": ["⏺", 2, (L) => `확인: ${L} PR을 main에 머지했고 API는 그대로입니다.`],
  "문단 · 링크 둘": ["⏺", 2, (L) => `${L} 와 project/6579/a.md 를 비교하세요.`],
  "목록": ["  -", 4, (L) => `파일: ${L}`],
  "중첩 목록": ["    -", 6, (L) => L],
  "깊은 목록(8칸)": ["      -", 8, (L) => L],
  "도구 출력": ["  ⎿", 5, (L) => `Wrote 12 lines to ${L}`],
};
t("E13 ★ 좁은 창의 클릭·밑줄 = 넓은 창의 클릭·밑줄 (링크 8종 × 문맥 11종 × 폭 30~140 × 여백 0·1)", () => {
  let split = 0, skipped = 0;
  const fails = [];
  for (const link of LINKS) for (const [ctx, [mark, indent, f]] of Object.entries(CONTEXTS)) for (const margin of [0, 1]) for (let cols = 30; cols <= 140; cols++) {
    if (cols - indent - margin < 10) continue;
    const d = narrowDiff(f(link), link, { cols, margin, mark, indent });
    if (!d.split) continue;
    split++;
    if (!d.bad.length) continue;
    //  E12 화면만으로는 가를 수 없는 자리: 여백 0칸 화면에서 링크가 폭−1 칸에서 끝나고(빈칸이 마지막 칸) 다음 행이 영문으로 시작.
    //   여백 1칸 화면에서는 똑같은 모양이 «낱말을 자른 자리» 라, 여백 1칸을 받아들이는 한 잇는다(영문만인 낱말은 종전부터 그랬다).
    const end = d.pos.at(-1);
    if (margin === 0 && end.col + width(end.ch) === cols - 1 && width(d.raw[end.ri].replace(/ +$/, "")) === cols - 1 && /^ +[A-Za-z]/.test(d.raw[end.ri + 1] || "")) { skipped++; continue; }
    fails.push(`${ctx} · ${link}\n${show(d, cols, margin)}`);
  }
  assert.ok(split > 4000, `두 행 이상으로 갈린 경우가 ${split}건뿐 — 시험이 줄바꿈을 재지 않는다`);
  assert.ok(skipped <= 12, `가를 수 없는 자리가 ${skipped}건 — 너무 많다`);
  assert.equal(fails.length, 0, `${fails.length}건이 넓은 창과 다르다. 첫 건:\n${fails[0]}`);
  console.log(`    두 행 이상 ${split}건 · 가를 수 없는 자리 ${skipped}건 제외`);
});

console.log(`terminal-narrow-wrap: ${pass} passed`);
