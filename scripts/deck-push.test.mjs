// 장표 수정 앱 · 판 올리기 스크립트(apps/builtin/deck-edit/bin/deck-push.mjs)의 순수 함수 (#4596).
//
//  왜 시험하나: 판은 머리 1행 + 장 N행 + 꼬리 1행으로 나뉘어 앱 표에 들어가고, 앱이 그것을 다시 이어 그린다. 나누기가
//   한 글자라도 어긋나면 장표가 깨지거나 글 줄이 어긋난다. 또 store_* 본문 상한(1MiB, 실측 #4593)을 넘는 조각이 생기면
//   올리기가 413 으로 멈춘다. 그래서 ① 나눈 것을 이으면 원본과 같다 ② 자원 조각은 990,000자 이하 ③ 글꼴 별칭이 걸린다
//   ④ 외부 참조를 잡는다 — 네 가지를 고정한다.
//  실행: node scripts/deck-push.test.mjs
import assert from "node:assert/strict";
import vm from "node:vm";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { assembleHtml } from "../apps/builtin/deck-edit/bin/deck-pull.mjs";
import { splitHtml, assetize, fontAlias, checkExternal, chunk, plan, usedFamilies, fpOf, CHUNK, WIRE_MAX, wireLen, uploadAssets } from "../apps/builtin/deck-edit/bin/deck-push.mjs";

let pass = 0;
const ok = (c, name, detail = "") => { assert.ok(c, detail ? `${name}\n${detail}` : name); pass++; console.log(`ok  ${name}`); };
const red = (fn, name) => { let threw = false; try { fn(); } catch { threw = true; } ok(threw, name); };

// ── S1 나누기: section.page 바깥 것만 장, 이으면 원본 ──
const bigFont = "data:font/woff2;base64," + "A".repeat(50_000);
const smallImg = "data:image/png;base64,iVBORw0KGgo=";
const deck = `<!doctype html><html><head><meta charset="utf-8"><title>덱</title>
<link rel="stylesheet" href="https://cdn.example.com/pretendard.css">
<style>@font-face{font-family:"Pretendard Variable";font-weight:45 920;src:url(${bigFont}) format("woff2")} :root{--font:Pretendard,-apple-system,sans-serif} body{font-family:var(--font)} .x{font-family:Georgia,serif}</style>
<style>.logo{background:url(${smallImg})}</style></head><body><main id="deck">
<div class="pw"><section class="page" id="s1" data-title="표지"><h1>제목 <b>굵게</b></h1><section class="inner page">안쪽</section></section></div>
<div class="note">노트</div>
<div class="pw"><section class="page" id="s2"><h2>둘째 장</h2><p>글</p></section></div>
</main></body></html>`;
{
  const sp = splitHtml(deck);
  ok(sp.mode === "slides" && sp.slides.length === 2, "S1a 바깥 section.page 둘만 장이다(안쪽 중첩 page 는 장이 아니다)", JSON.stringify(sp.slides.map((s) => s.slide_id)));
  ok(sp.slides[0].slide_id === "s1" && sp.slides[0].summary === "표지", "S1b 장 id 와 data-title");
  ok(sp.slides[1].summary === "둘째 장", "S1c data-title 이 없으면 h2 글이 요약");
  ok(sp.head + sp.slides.map((s) => s.body).join("") + sp.tail === deck, "S1d 머리 + 장들 + 꼬리를 이으면 원본과 글자까지 같다");
  ok(sp.slides[1].body.startsWith("</div>\n<div class=\"note\">"), "S1e 장 사이의 포장·노트는 다음 장에 딸린다(이어 붙이면 원본)");
  const doc = splitHtml("<!doctype html><html><head></head><body><h1>보고서</h1><p>본문</p></body></html>");
  ok(doc.mode === "doc" && doc.slides.length === 1 && doc.slides[0].slide_id === "doc" && doc.head.endsWith("<body>") && doc.tail === "</body></html>", "S1f section.page 가 없으면 body 안쪽이 장 하나");
}

// ── S2 자원 분리: 큰 data: 만 자리표로, 글꼴은 family·weight 를 기억, 이으면 원본 ──
{
  const sp = splitHtml(deck);
  const { head, assets, fonts } = assetize(sp.head);
  ok(assets.length === 1 && fonts.length === 1 && fonts[0].family === "Pretendard Variable" && fonts[0].weight === "45 920", "S2a 큰 글꼴 하나만 자원(작은 그림은 그 자리에)", JSON.stringify(fonts));
  ok(/__ASSET:[0-9a-f]{64}__/.test(head) && head.includes(smallImg), "S2b 자리표가 들어가고 작은 data: 는 남는다");
  const re = head.replace(/__ASSET:([0-9a-f]{64})__/g, (m, sha) => assets.find((a) => a.sha === sha).body);
  ok(re === sp.head, "S2c 자리표를 자원으로 메우면 원본 머리와 같다");
  const twice = assetize(`<style>@font-face{font-family:A;src:url(${bigFont})} .a{background:url(${bigFont})}</style>`);
  ok(twice.assets.length === 1 && (twice.head.match(/__ASSET:/g) || []).length === 2, "S2d 같은 자원이 두 번 쓰이면 자원은 하나, 자리표는 둘");
}

// ── S3 조각: 990,000 이하, 이으면 원본 ──
{
  const s = "x".repeat(CHUNK * 2 + 17);
  const parts = chunk(s);
  ok(parts.length === 3 && parts.every((p) => p.length <= CHUNK) && parts.join("") === s, "S3a 조각은 상한 이하이고 이으면 원본");
  ok(chunk("").length === 1, "S3b 빈 문자열도 조각 하나(행이 0개가 되지 않게)");
  const p = plan(deck);
  ok(p.assets.every((r) => Buffer.byteLength(r.body) <= CHUNK), "S3c 자원 행마다 바이트 ≤ 990,000");
}

// ── S4 글꼴 별칭: 선언 없이 쓰이는 이름(Pretendard · Georgia)을 첫 글꼴 자원에 건다 ──
{
  const used = usedFamilies(deck);
  ok(used.includes("Pretendard") && used.includes("Georgia") && used.includes("Pretendard Variable") && !used.includes("sans-serif"), "S4a 쓰는 글꼴 이름을 모은다(일반 이름 제외)", JSON.stringify(used));
  const sp = splitHtml(deck); const { fonts } = assetize(sp.head);
  const alias = fontAlias(deck, fonts);
  ok(alias.includes('font-family:"Pretendard"') && alias.includes('font-family:"Georgia"') && !alias.includes('"Pretendard Variable"') && alias.includes(`__ASSET:${fonts[0].sha}__`), "S4b 별칭은 선언 없는 이름에만, 첫 글꼴 자원으로");
  ok(fontAlias(deck, []) === "", "S4c 글꼴 자원이 없으면 별칭도 없다");
  const p = plan(deck);
  ok(p.rows[0].kind === "head" && p.rows[0].body.includes('data-deck-edit="alias"') && p.rows[0].body.indexOf("</head>") > p.rows[0].body.indexOf('data-deck-edit="alias"'), "S4d 별칭 스타일은 머리 </head> 앞에");
}

// ── S5 외부 참조 경고 ──
{
  const ext = checkExternal(deck);
  ok(ext.length === 1 && ext[0].kind === "link" && ext[0].url.startsWith("https://cdn.example.com/"), "S5a CDN 스타일시트를 잡는다", JSON.stringify(ext));
  const ext2 = checkExternal('<style>@import url("https://a.b/c.css"); .x{background:url(https://a.b/i.png)}</style><img src="https://a.b/p.png">');
  ok(ext2.map((e) => e.kind).sort().join(",") === "@import,img,url()", "S5b @import · img · url() 도 잡는다", JSON.stringify(ext2));
  ok(plan(deck).warnings.some((w) => w.includes("cdn.example.com")), "S5c plan 의 경고에 들어간다");
}

// ── S6 plan 행 모양 ──
{
  const p = plan(deck, { variant: "" });
  ok(p.rows.length === 4 && p.rows[0].kind === "head" && p.rows[0].seq === 0 && p.rows[3].kind === "tail" && p.rows[3].seq === 3, "S6a 머리 0 · 장 1..N · 꼬리 N+1");
  ok(p.rows[1].slide_id === "s1" && p.rows[1].variant === "" && p.rows[2].summary === "둘째 장", "S6b 장 행에 slide_id · variant · summary");
  const v = plan(deck, { variant: "2안", slides: "s2" });
  ok(v.rows.length === 1 && v.rows[0].kind === "slide" && v.rows[0].slide_id === "s2" && v.rows[0].variant === "2안", "S6c 안(variant)은 고른 장 행만, 머리·꼬리 없이");
}

// ── S7 ★한 행 상한(요청 본문 1MiB)을 넘는 판도 올라간다 — 거절하지 않고 자원으로 덜어 낸다(2.2.1) ──
//  틀렸을 때 나는 일: 「slide doc 가 1016589B 로 한 행 상한(990000B)을 넘습니다 — … 장을 나누세요」 로 불러오기가 막힌다
//   (원준 2026-12-06 · 경영전략 팀플 워크스페이스 · 6.5MB 장표). 그 고침(워크스페이스 판 38)이 코드에 없어 다른 워크스페이스는 전부 막혀 있었다.
//  보는 것: ① 상한 경고 0 ② 모든 행 · 자원 조각이 날 바이트 ≤ CHUNK 이고 JSON 바이트 ≤ WIRE_MAX(요청 본문 1,048,576B 아래) ③ 올림 → 받음 = 원본.
{
  const MIB = 1_048_576;
  const roundTrip = (html) => {
    const p = plan(html);
    const assets = new Map(); for (const r of p.assets) assets.set(r.sha, (assets.get(r.sha) || "") + r.body);
    return { p, back: assembleHtml(p.rows, assets) };
  };
  const fits = (r) => Buffer.byteLength(r.body) <= CHUNK && wireLen(r.body) <= WIRE_MAX && Buffer.byteLength(JSON.stringify(r)) < MIB;
  const check = (html, name) => {
    const { p, back } = roundTrip(html);
    const hard = p.warnings.filter((w) => w.includes("한 행 상한"));
    ok(hard.length === 0, `${name} — 상한 경고 없음`, hard.join("\n"));
    const over = [...p.rows, ...p.assets].filter((r) => !fits(r));
    ok(over.length === 0, `${name} — 모든 행 · 자원 조각이 요청 상한 아래`, over.map((r) => `${r.kind || "asset"} ${Buffer.byteLength(r.body)}B / JSON ${wireLen(r.body)}B`).join("\n"));
    ok(back === html, `${name} — 올림 → 받음 = 원본(글자까지)`);
    return p;
  };
  const b64 = (n, ch = "B") => ch.repeat(n);
  //  ① 장 안의 큰 그림 하나
  check(deck.replace("<p>글</p>", `<p><img src="data:image/png;base64,${b64(CHUNK + 10)}"></p>`), "S7a 장 안 큰 그림");
  //  ② ★실제 실패 모양 — section.page 가 없는 문서(장 하나 = slide doc)에 자원 기준(20,000자)보다 작은 그림이 많아 1,016,589B
  const smalls = Array.from({ length: 60 }, (_, i) => `<img alt="${i}" src="data:image/png;base64,${b64(16_900, String.fromCharCode(65 + (i % 26)))}">`).join("\n");
  const docHtml = `<!doctype html><html><head><meta charset="utf-8"><title>OpenAI vs Anthropic</title></head><body><h1>장표</h1>\n${smalls}\n</body></html>`;
  const pd = check(docHtml, "S7b ★문서 하나가 장 하나(slide doc) · 작은 그림이 많아 1MB 를 넘는다");
  ok(pd.rows.some((r) => r.kind === "slide" && r.slide_id === "doc" && /^__ASSET:[0-9a-f]{64}__$/.test(r.body)), "S7b' 덜어 낼 큰 덩이가 없으면 장 글을 통째로 자원 하나로 옮긴다");
  //  ③ 큰 <style> · 큰 인라인 <svg> · 꼬리의 큰 <script>
  const css = `.a{color:red}\n`.repeat(80_000), svg = `<svg xmlns="http://www.w3.org/2000/svg">${'<rect width="1" height="1"/>'.repeat(40_000)}</svg>`;
  check(deck.replace("</head>", `<style>${css}</style></head>`).replace("<p>글</p>", `<p>${svg}</p>`).replace("</body>", `<script>var x=${JSON.stringify("y".repeat(1_200_000))};</script></body>`),
    "S7c 머리 큰 스타일 · 장 안 큰 SVG · 꼬리 큰 스크립트");
  //  ④ 따옴표 · 줄바꿈이 많은 글 — 날 바이트는 상한 안인데 JSON 에 실으면 넘는다
  const quoted = `<p>${'"\\\n'.repeat(320_000)}</p>`;
  ok(Buffer.byteLength(quoted) < CHUNK && wireLen(quoted) > WIRE_MAX, "(전제) 날 바이트는 상한 안 · JSON 바이트는 상한 밖");
  check(deck.replace("<p>글</p>", quoted), "S7d JSON 으로 부푸는 글");
  //  ⑤ 한글만 3MB 인 장(덜어 낼 블록 없음)
  check(deck.replace("<p>글</p>", `<p>${"가나다라마바사 ".repeat(140_000)}</p>`), "S7e 한글 글이 3MB 인 장");
  //  ⑥ 상한 안의 판은 예전과 같은 행 · 자원 — 이미 올린 판의 지문이 바뀌지 않는다
  const small = plan(deck);
  ok(small.rows.every((r) => !r.body.startsWith("__ASSET:")) && small.assets.length === 1, "S7f 상한 안의 판은 손대지 않는다(행을 옮기지 않는다)");
}

// ── U 자원 올리기(uploadAssets) — 올리다 끊긴 자원을 «있다» 로 건너뛰지 않는다(2.2.1) ──
//  틀렸을 때 나는 일: 큰 장을 통째로 옮긴 자원이 올리다 끊기면 앞 조각만 남고, 다음 올리기가 «있다» 로 건너뛰어
//   그 장이 영영 비거나 잘린다(화면 fill 은 없는 자원을 '' 로, deck-pull 은 잘린 글로 잇는다). 다시 올려도 안 고쳐진다.
//  가짜 표: (sha, seq) 유일 — 실제 표의 유일 색인과 같다. 같은 칸에 두 번 넣으면 던진다.
{
  const mkStore = (rows = []) => {
    const t = rows.slice();
    const match = (r, m) => Object.entries(m).every(([k, v]) => String(r[k]) === String(v));
    const io = {
      log: [],
      q: async (table, m, limit) => t.filter((r) => match(r, m)).slice(-limit).reverse(),
      ins: async (table, r) => { if (t.some((x) => x.sha === r.sha && Number(x.seq) === Number(r.seq))) throw new Error(`유일 색인 (sha, seq) 위반 ${r.seq}`); t.push({ ...r }); io.log.push("ins"); },
      del: async (table, m) => { for (let i = t.length - 1; i >= 0; i--) if (match(t[i], m)) t.splice(i, 1); io.log.push("del"); },
    };
    return { t, io, joined: (sha) => t.filter((r) => r.sha === sha).sort((a, b) => a.seq - b.seq).map((r) => r.body).join("") };
  };
  const big = "가".repeat(700_000) + "x".repeat(900_000);              // 한글이 섞여 조각이 여럿
  const p = plan(`<!doctype html><html><head></head><body><p>${big}</p></body></html>`);
  const sha = p.assets[0].sha, parts = p.assets.filter((r) => r.sha === sha), whole = parts.map((r) => r.body).join("");
  ok(parts.length >= 3, "(전제) 자원 하나가 조각 여럿", String(parts.length));
  {
    const s = mkStore(); const n = await uploadAssets(p.assets, s.io);
    ok(n === 1 && s.joined(sha) === whole, "U1 처음이면 다 올린다");
    const again = await uploadAssets(p.assets, s.io);
    ok(again === 0 && s.io.log.filter((x) => x === "ins").length === parts.length, "U2 끝 조각까지 있으면 건너뛴다(같은 글꼴 · 그림을 두 번 넣지 않는다)");
  }
  {
    const s = mkStore(parts.slice(0, 2).map((r) => ({ ...r })));    // 올리다 끊김 — 앞 두 조각만
    const n = await uploadAssets(p.assets, s.io);
    ok(n === 1 && s.io.log[0] === "del" && s.joined(sha) === whole, "U3 ★올리다 끊긴 자원(끝 조각 없음)은 지우고 다시 올린다 — 유일 색인에 걸리지 않고 원본과 같아진다");
  }
  {
    const old = chunk(whole, Math.floor(CHUNK * 1.4)).map((b, i) => ({ sha, seq: i, body: b, bytes: Buffer.byteLength(b), mime: "text/html" }));
    ok(old.length < parts.length && old.map((r) => r.body).join("") === whole, "(전제) 예전 나누기로 든 같은 자원 — 조각 수가 다르다");
    const s = mkStore(old);
    await uploadAssets(p.assets, s.io);
    ok(s.joined(sha) === whole && s.t.filter((r) => r.sha === sha).length === parts.length, "U4 예전 조각 나누기로 다 든 자원은 지금 나누기로 다시 든다(섞이지 않는다)");
  }
  {
    const s = mkStore(parts.map((r, i) => (i === parts.length - 1 ? { ...r, body: r.body.slice(0, 10), bytes: 10 } : { ...r })));
    await uploadAssets(p.assets, s.io);
    ok(s.joined(sha) === whole, "U5 끝 조각의 크기가 다르면(잘린 조각) 다시 올린다");
  }
}

// ── #4592 앱 화면도 같은 나누기를 쓴다(사람이 폴더의 HTML 을 눌러 바로 올린다) ──
//  틀렸을 때 나는 일: 앱에서 올린 판과 세션 스크립트가 올린 판이 다르게 나뉜다 → 같은 글꼴이 다른 sha 로 두 번 들거나(자원 중복),
//   장 경계가 달라 의견이 다른 장에 붙는다. 그래서 ① 두 파일의 블록이 같은 글인지 ② 화면의 sha256 이 node 와 같은 값인지
//   ③ 화면 쪽 블록을 그대로 돌린 plan() 이 스크립트의 plan() 과 같은지 본다.
{
  const here = dirname(fileURLToPath(import.meta.url));
  const PUSH = readFileSync(join(here, "../apps/builtin/deck-edit/bin/deck-push.mjs"), "utf8");
  const UI = readFileSync(join(here, "../apps/builtin/deck-edit/ui/index.html"), "utf8");
  const cutBlock = (src) => { const i = src.indexOf("// ⟦deck-split⟧ —"), j = src.indexOf("// ⟦/deck-split⟧"); return i < 0 || j < 0 ? null : src.slice(src.indexOf("\n", src.indexOf("\n", i) + 1) + 1, src.lastIndexOf("\n", j)); };
  const pb = cutBlock(PUSH), ub = cutBlock(UI);
  ok(!!pb && !!ub && pb.length > 4000, "P1a 두 파일에 ⟦deck-split⟧ 블록이 있다");
  const dedent = (t) => t.split("\n").map((l) => (l.startsWith("  ") ? l.slice(2) : l)).join("\n");
  ok(dedent(ub) === pb, "P1b ★ 화면(ui/index.html)의 블록 = 스크립트(deck-push.mjs)의 블록 — 들여쓰기 두 칸만 다르다",
    (() => { const A = dedent(ub || "").split("\n"), B = (pb || "").split("\n"); const k = A.findIndex((l, i) => l !== B[i]); return k < 0 ? `줄 수 ${A.length} vs ${B.length}` : `첫 차이 ${k + 1}번째 줄\n  화면: ${A[k]}\n  스크립트: ${B[k]}`; })());
  ok(!/<\/script/i.test(ub) && !ub.includes("<!--"), "P1c 블록 안에 스크립트를 닫는 글자열이 없다(HTML 안의 <script> 에 그대로 실린다)");
  // 화면의 sha256 · byteLen 을 떼어 node 에서 돌린다
  const shaSrc = UI.slice(UI.indexOf("  var byteLen = function"), UI.indexOf("  // ⟦deck-split⟧ —"));
  const box = vm.createContext({ TextEncoder, Uint8Array, Int32Array, DataView, Math, String, console });
  vm.runInContext(shaSrc + "\n" + ub + "\nthis.__api = { sha256: sha256, byteLen: byteLen, plan: plan };", box);
  const api = box.__api;
  const node = (x) => createHash("sha256").update(x).digest("hex");
  const cases = ["", "abc", "한글 문장입니다", "a".repeat(55), "a".repeat(56), "a".repeat(63), "a".repeat(64), "a".repeat(65), "가".repeat(1000), "data:font/woff2;base64," + "Qk1".repeat(400_000), "😀 이모지 𝒳"];
  const bad = cases.filter((c) => api.sha256(c) !== node(c));
  ok(bad.length === 0, "P2 ★ 화면의 sha256 이 node 와 같은 값이다(빈 글 · 한글 · 55/56/63/64/65 바이트 경계 · 1.2MB · 이모지)", bad.map((c) => `${c.slice(0, 12)}…(${c.length})`).join(", "));
  ok(api.byteLen("가a😀") === Buffer.byteLength("가a😀"), "P2b 화면의 byteLen = UTF-8 바이트 수");
  const a1 = JSON.parse(JSON.stringify(api.plan(deck))), a2 = JSON.parse(JSON.stringify(plan(deck)));
  ok(JSON.stringify(a1) === JSON.stringify(a2) && a1.rows.length > 2 && a1.assets.length > 0, "P3 ★ 화면에서 돌린 plan() = 스크립트의 plan() (행 · 자원 조각 · sha · 경고 · 별칭까지)");
}

// ── #4592 받기(deck-pull): 올린 것을 다시 이으면 원본이다 ──
{
  const p = plan(deck);
  const assets = new Map(); for (const r of p.assets) assets.set(r.sha, (assets.get(r.sha) || "") + r.body);
  ok(assembleHtml(p.rows, assets) === deck, "L1 ★ 올림(plan) → 받음(assembleHtml) = 원본과 글자까지 같다(자원 메움 · 글꼴 별칭 스타일은 뺀다)");
  ok(p.alias === true && p.rows[0].body.includes('data-deck-edit="alias"') && !assembleHtml(p.rows, assets).includes('data-deck-edit="alias"'), "L1b 시험 덱은 별칭이 걸리는 덱이고, 받은 파일에는 별칭이 없다");
  const shuffled = p.rows.slice().reverse();
  ok(assembleHtml(shuffled, assets) === deck, "L2 행 순서가 뒤섞여 와도(seq 로 다시 세운다) 같다");
  //  자원 안에 자리표가 또 있는 판(옛 판 · 통째로 옮긴 장 안의 자원)도 끝까지 메운다 — 한 번만 메우면 장 안에 «__ASSET:…__» 글이 그대로 보인다.
  const inner = "f".repeat(64), outer = "e".repeat(64);
  const nested = assembleHtml([{ kind: "head", seq: 0, body: "<head>" }, { kind: "slide", seq: 1, slide_id: "doc", variant: "", body: `__ASSET:${outer}__` }, { kind: "tail", seq: 2, body: "</html>" }],
    new Map([[outer, `<p>장 <img src="__ASSET:${inner}__"></p>`], [inner, "data:image/png;base64,QQ=="]]));
  ok(nested === `<head><p>장 <img src="data:image/png;base64,QQ=="></p></html>`, "L2b 자원 안의 자리표까지 메운다", nested);
  const first = p.rows.find((r) => r.kind === "slide");
  const alt = { ...first, variant: "2안", body: first.body.replace(/<h[12][^>]*>/, (m) => m + "[2안] ") };
  ok(alt.body !== first.body, "(전제) 안의 본문이 기본과 다르다");
  ok(assembleHtml([...p.rows, alt], assets) === deck, "L3 고른 안이 없으면 기본 안으로 잇는다");
  ok(assembleHtml([...p.rows, alt], assets, { [first.slide_id]: "2안" }).includes("[2안] "), "L4 사람이 고른 안이 있으면 그 안으로 잇는다");
  ok(assembleHtml([...p.rows, alt], assets, { [first.slide_id]: "없는 안" }) === deck, "L5 고른 안이 그 판에 없으면 기본 안");
  const some = new Map(); 
  ok(/__ASSET:[0-9a-f]{64}__/.test(assembleHtml(p.rows, some)), "L6 자원 조각이 없으면 자리표를 남긴다(조용히 빈 글꼴로 바꾸지 않는다 — 스크립트가 세어 경고한다)");
}

// ── F 판의 지문(fpOf) — 파일이 어느 판과 같은지는 경로 · 시각이 아니라 이 값으로 가린다(#4629 «판을 제대로 인식 못 한다») ──
{
  const p = plan(deck), fp = fpOf(p.rows);
  ok(/^[0-9a-f]{64}$/.test(fp) && fp === fpOf(plan(deck).rows), "F1 같은 HTML 은 같은 지문");
  //  표에서 읽은 행은 순서가 뒤집혀 오고(최신 id 순) seq 가 글자로 오며 시스템 칸이 붙는다 — 그래도 같은 값이어야 앱이 옛 판의 지문을 다시 셀 수 있다.
  const stored = p.rows.slice().reverse().map((r, i) => ({ id: String(900 - i), tenant_id: "t", created_at: "x", doc: "d", ver: "3", session: "s", ...r, seq: String(r.seq) }));
  ok(fpOf(stored) === fp, "F2 표에서 읽은 행(순서 뒤집힘 · seq 글자 · 시스템 칸)으로 세어도 같은 지문");
  const alt = { ...p.rows.find((r) => r.kind === "slide"), variant: "2안", body: "<section>다른 안</section>" };
  ok(fpOf([...p.rows, alt]) === fp, "F3 안(variant) 행은 지문에 들지 않는다(안을 얹어도 같은 판)");
  ok(fpOf(plan(deck.replace("둘째 장", "둘째 쟝")).rows) !== fp, "F4 글자 하나가 바뀌면 다른 지문");
  ok(fpOf(plan(deck.replace("A".repeat(50_000), "B".repeat(50_000))).rows) !== fp, "F5 자원(글꼴 · 그림)만 바뀌어도 다른 지문(머리의 자리표가 바뀐다)");
}

// ── D 앱 화면의 함수 이름이 겹치지 않는다 — 같은 자리에 같은 이름의 function 이 둘이면 뒤의 것이 앞의 것을 조용히 덮는다.
//    16판 사고(2026-10-11): 파일 견주기 줄의 pump() 가 저장 줄의 pump(key) 를 덮어 고친 글 · 의견 저장이 통째로 멎었다.
{
  const ui = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../apps/builtin/deck-edit/ui/index.html"), "utf8");
  const seen = {}, dup = [];
  for (const m of ui.matchAll(/^  (?:async )?function ([A-Za-z_$][\w$]*)\s*\(/gm)) { if (seen[m[1]]) dup.push(m[1]); seen[m[1]] = 1; }
  ok(Object.keys(seen).length > 200 && !dup.length, "D1 앱 화면의 최상위 함수 이름이 겹치지 않는다", dup.join(", "));
  ok(/^  function pump\(key\) \{/m.test(ui), "D2 저장 줄의 pump(key) 가 그대로 있다");
  // 글 칸(pre-wrap)의 Enter 는 글자 \n 으로 들어온다 — 장표로 옮기는 fromEditor 가 <br> 로 바꾸지 않으면 글 칸에서만 줄이 나뉘고 장표에는 한 줄로 붙는다
  ok(/function fromEditor[\s\S]{0,400}\.split\('\\n'\)\.forEach\(function \(part, i\) \{ if \(i\) into\.appendChild\(document\.createElement\('br'\)\)/.test(ui), "D3 글 칸의 줄 나눔이 장표에 <br> 로 옮겨진다");
  ok(/c\.scope === 'del'\) \{ o\.x\+\+/.test(ui) && /c\.slide_id !== sid \|\| c\.scope === 'del'/.test(ui), "D4 장 지우기 한 줄은 보내기에 따로 세고 의견 수에는 넣지 않는다");
  ok(/\$\('stage'\)\.addEventListener\('scroll', function \(\) \{\n    if \(st\.pin\) return;/.test(ui), "D5 장을 골라 고정했으면 무대를 밀어도 보이는 장을 따라가지 않는다");
  ok(/if \(c\.scope === 'pick'\) \{ o\.k\+\+/.test(ui) && /function scanOldVars/.test(ui), "D6 앞 판의 안을 찾아 보이고, 고른 것은 보내기에 따로 센다");
}

// ── 빨간불 확인: 나누기가 어긋나면 S1d 가 잡는다(변이 1발) ──
red(() => { const sp = splitHtml(deck); assert.equal(sp.head + sp.slides.map((s) => s.body.slice(1)).join("") + sp.tail, deck); }, "R1 장 body 를 한 글자 깎으면 S1d 식 비교가 빨간불");

console.log(`\n${pass} passed`);
