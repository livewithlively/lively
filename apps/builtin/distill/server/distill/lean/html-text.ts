//  HTML 자료에서 글만 뽑는다(#6126) — 가벼운 증류의 2단계가 자료 전문을 넣을 때 쓴다.
//
//  왜: 사람 · AI 가 올린 HTML(장표 · 기획서)은 글꼴 · 그림을 base64 로 품고 스타일이 앞에 길게 붙는다. 2026-12-12 시험에서 발표 장표 한 건이
//   365,232자였고 글은 5,687자였다 — 자료 상한(6만 자)이 전부 글꼴 데이터에 쓰여 모델이 장표의 글을 한 줄도 못 읽었다.
//  꼴은 «읽을 글» 이지 «렌더링 재현» 이 아니다 — 블록 경계는 줄바꿈으로, 나머지 태그는 빈칸으로 바꾼다. 파서 의존성 없이 정규식으로 한다
//   (모델이 읽을 글이라 조금 어긋나도 뜻이 남는다 · 잘못 뽑아도 원문은 자료에 그대로 있다).

const ENTITIES: Record<string, string> = { "&nbsp;": " ", "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#39;": "'", "&apos;": "'" };

/** HTML 로 보이나 — 파일 이름(.html · .htm)이나 본문 머리(doctype · html 태그)로 본다. */
export function looksLikeHtml(title: string | null | undefined, body: string): boolean {
  if (/\.html?$/i.test(String(title ?? "").trim())) return true;
  return /^\s*(?:<!doctype html|<html[\s>])/i.test(body.slice(0, 400));
}

/** (순수) HTML → 읽을 글. style · script · 주석 · base64 데이터를 걷고, 블록 태그는 줄바꿈으로 나머지 태그는 빈칸으로 바꾼다. */
export function htmlToText(html: string): string {
  let h = html;
  h = h.replace(/<(style|script|svg|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ");
  h = h.replace(/<!--[\s\S]*?-->/g, " ");
  //  태그 밖에 남은 data URI(인라인 style 속성은 아래 태그 제거가 지운다 — 이 줄은 본문 글에 붙여 넣은 것을 걷는다).
  h = h.replace(/data:[a-z0-9.+/-]+;base64,[a-z0-9+/=]+/gi, "");
  h = h.replace(/<\/?(?:p|div|section|article|header|footer|main|aside|nav|li|ul|ol|tr|table|thead|tbody|h[1-6]|br|hr|blockquote|pre|figure|figcaption|dt|dd)\b[^>]*>/gi, "\n");
  h = h.replace(/<\/(?:td|th)\s*>/gi, " | ");
  h = h.replace(/<[^>]+>/g, " ");
  h = h.replace(/&(?:nbsp|amp|lt|gt|quot|apos|#39);/g, (m) => ENTITIES[m] ?? m);
  h = h.replace(/&#(\d{2,6});/g, (_m, d: string) => { const n = Number(d); return n > 31 && n < 0x110000 ? String.fromCodePoint(n) : " "; });
  h = h.replace(/[ \t ]+/g, " ");
  return h.split("\n").map((l) => l.trim()).filter((l) => l && l !== "|").join("\n").trim();
}
