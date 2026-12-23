// #6126 HTML 자료에서 글만 뽑기 — 순수(html-text.ts). 행 번호(H)는 사양 엣지 표의 행이다.
import "../../core.test.js";
import test from "node:test";
import assert from "node:assert/strict";
import { htmlToText, looksLikeHtml } from "./html-text.js";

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

test("H6 — HTML 판정: 확장자 또는 본문 머리로 본다 · 마크다운 속 태그 한 줄은 HTML 이 아니다", () => {
  assert.equal(looksLikeHtml("장표.html", "아무 글"), true);
  assert.equal(looksLikeHtml("장표.HTM", ""), true);
  assert.equal(looksLikeHtml("붙여넣은 글", "  <!DOCTYPE html><html>"), true);
  assert.equal(looksLikeHtml("메모.md", "# 제목\n<details>접힘</details>"), false);
  assert.equal(looksLikeHtml(null, "평문"), false);
});
