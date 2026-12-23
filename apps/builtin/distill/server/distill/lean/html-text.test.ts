// #6126 HTML 자료에서 글만 뽑기 — 순수(html-text.ts). 행 번호(H)는 사양 엣지 표의 행이다.
import "../../core.test.js";
import test from "node:test";
import assert from "node:assert/strict";
import { htmlToText, looksLikeHtml, pageText } from "./html-text.js";

test("H1 — style · script · 주석은 통째로 빠지고 글만 남는다", () => {
  const out = htmlToText("<html><head><style>.a{color:red}</style><script>var x = '<p>아님</p>';</script></head><body><!-- 메모 --><h1>제목</h1><p>본문 한 줄</p></body></html>");
  assert.equal(out, "제목\n본문 한 줄");
});

test("H2 — base64 데이터는 남지 않는다(속성 안 · 글 속 모두)", () => {
  const b64 = "A".repeat(5000);
  const out = htmlToText(`<p>앞</p><img src="data:image/png;base64,${b64}"><p>붙여 넣은 data:font/woff2;base64,${b64} 뒤</p>`);
  assert.ok(!out.includes("AAAA"), "글꼴 · 그림 데이터가 자료 상한을 차지하면 안 된다");
  assert.ok(out.includes("앞") && out.includes("뒤"));
  assert.ok(out.length < 60);
});

test("H3 — 블록 경계는 줄바꿈 · 표 칸은 | 로 갈린다", () => {
  const out = htmlToText("<div>가</div><div>나</div><table><tr><td>칸1</td><td>칸2</td></tr><tr><td>칸3</td><td>칸4</td></tr></table><ul><li>항목</li></ul>");
  assert.deepEqual(out.split("\n"), ["가", "나", "칸1 | 칸2 |", "칸3 | 칸4 |", "항목"]);
});

test("H4 — 인라인 태그는 글을 끊지 않고 엔티티는 글자로 돌아온다", () => {
  assert.equal(htmlToText("<p>구성원이 <span class=\"hl\">스스로 AX</span>를 &amp; 해낸다&nbsp;&lt;끝&gt; &#8212;</p>"), "구성원이 스스로 AX 를 & 해낸다 <끝> —");
});

test("H5 — 빈 입력 · 태그만 있는 입력은 빈 글", () => {
  assert.equal(htmlToText(""), "");
  assert.equal(htmlToText("<div><br><hr></div>"), "");
});

test("H6 — HTML 판정: 본문이 태그로 시작해야 한다 · 이름만 .html 이거나 마크다운 속 태그 한 줄은 HTML 이 아니다", () => {
  assert.equal(looksLikeHtml("장표.html", "<div>아무 글</div>"), true);
  assert.equal(looksLikeHtml("장표.HTM", "\uFEFF\n<!-- 저장한 주소 -->\n<table><tr>"), true);
  assert.equal(looksLikeHtml("장표.html", "<?xml version=\"1.0\"?><!DOCTYPE html>"), true);
  for (const body of ["아무 글", "", "<@U0ABC123> 이 링크 <https://acme.com/a|보고서> 확인해 주세요 index.html", "<https://acme.com/index.html>", "<kim@acme.com> 님이 보냄", "< 3 은 하트다"]) assert.equal(looksLikeHtml("고쳐 주세요 index.html", body), false, body);
  assert.equal(looksLikeHtml("붙여넣은 글", "  <!DOCTYPE html><html>"), true);
  assert.equal(looksLikeHtml("메모.md", "# 제목\n<details>접힘</details>"), false);
  assert.equal(looksLikeHtml(null, "평문"), false);
});

test("H7 — 닫히지 않은 것이 많아도 길이만큼만 걸린다", () => {
  const n = 1_000_000, many = (unit: string) => "<html>" + unit.repeat(Math.ceil(n / unit.length));
  for (const unit of ["a < b ", "<!-- x ", "<a ", "<style>a ", "<script>", "</", "<p", "&lt;", "data:a;base64 ", "<b>글</b>\n", "x\t \t"]) {
    const t = process.hrtime.bigint(); htmlToText(many(unit)); const ms = Number(process.hrtime.bigint() - t) / 1e6;
    assert.ok(ms < 1_500, `${JSON.stringify(unit)} 100만 자에 ${ms.toFixed(0)}ms`);
  }
});

test("H8 — 닫히지 않은 표시 때문에 뒤의 글을 잃지 않는다", () => {
  assert.equal(htmlToText("<p>앞</p><!-- 닫지 않은 메모 <p>뒤</p>"), "앞\n닫지 않은 메모\n뒤");
  assert.equal(htmlToText("<p>앞</p><style>a{} <p>뒤</p>"), "앞\na{}\n뒤");
  assert.equal(htmlToText("<p>값은 1 < 2 다</p><p>끝 <b"), "값은 1 < 2 다\n끝 <b");
  assert.equal(htmlToText("<p>앞</p><!--><p>빈 주석 뒤</p>"), "앞\n빈 주석 뒤");
  assert.equal(htmlToText("<script>a()</scripting> b()</script><p>글</p>"), "글");
});

test("H9 — 16진수로 적은 글자와 겹쳐 적은 글자", () => {
  assert.equal(htmlToText("<p>It&#x27;s &#x1F600; &amp;lt; &#1;</p>"), "It's \u{1F600} &lt; &#1;");
});

test("H10 — 제목 말고는 글이 없는 웹 문서는 null 이다", () => {
  for (const html of [
    "<html><body><div id=\"root\"></div><script>{\"글\":\"본문\"}</script></body></html>",
    "<!doctype html><html><head><title>흐름지도</title></head><body><div id=\"root\"></div><script>{\"글\":\"본문\"}</script></body></html>",
    "<html><head><title lang=\"ko\">\n 가 &amp; 나 </title></head><body></body></html>",
  ]) assert.equal(pageText(html), null, html);
  assert.equal(pageText("<html><head><title>흐름지도</title></head><body><p>본문</p></body></html>"), "흐름지도\n본문");
  assert.equal(pageText("<p>제목이 없는 문서</p>"), "제목이 없는 문서");
  const t = process.hrtime.bigint(); pageText("<html>" + "<title ".repeat(150_000) + ">"); const ms = Number(process.hrtime.bigint() - t) / 1e6;
  assert.ok(ms < 1_500, `닫지 않은 제목 100만 자에 ${ms.toFixed(0)}ms`);
});
