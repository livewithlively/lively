//  HTML 자료에서 글만 뽑는다(#6126, #6131) — 증류가 웹 문서를 모델에 보낼 때 쓴다.
//
//  왜: 사람 · AI 가 올린 HTML(장표 · 기획서)은 글꼴 · 그림을 base64 로 품고 스타일이 앞에 길게 붙는다. 2026-12-12 시험에서 발표 장표 한 건이
//   365,232자였고 글은 5,687자였다 — 자료 상한이 전부 글꼴 데이터에 쓰여 모델이 장표의 글을 한 줄도 못 읽었다.
//  꼴은 «읽을 글» 이지 «렌더링 재현» 이 아니다 — 블록 경계는 줄바꿈으로, 나머지 태그는 빈칸으로 바꾼다.
//  ⚠ 앞에서 뒤로 한 번만 훑는다. 정규식 치환을 거듭하면 닫히지 않은 «<» 가 많은 글에서 시간이 길이의 제곱으로 늘어, 자료 하나가 게이트웨이 전체를 몇 초씩 세운다.

const NAMED: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };
const DROP = new Set(["style", "script", "svg", "noscript", "template"]);
const BLOCK = new Set(["p", "div", "section", "article", "header", "footer", "main", "aside", "nav", "li", "ul", "ol", "tr", "table", "thead", "tbody", "h1", "h2", "h3", "h4", "h5", "h6", "br", "hr", "blockquote", "pre", "figure", "figcaption", "dt", "dd"]);
const PAGE = /^\s*(?:<!doctype html|<html[\s>])/i, MARKUP = /^\s*<(?:!doctype|!--|\?xml|[a-z][a-z0-9-]*[\s/>])/i;

/**
 * 웹 문서로 보이나 — 본문이 doctype 이나 html 태그로 시작하거나, 이름이 .html · .htm 이면서 본문이 태그로 시작한다.
 *  이름만 보고 정하지 않는다. «… index.html» 로 끝나는 슬랙 글의 멘션(<@U…>)과 링크(<https://…>)까지 태그로 걷힌다.
 */
export function looksLikeHtml(title: string | null | undefined, body: string): boolean {
  const head = body.slice(0, 400);
  return PAGE.test(head) || (/\.html?$/i.test(String(title ?? "").trim()) && MARKUP.test(head));
}

/** (순수) HTML → 읽을 글. style · script · 주석 · base64 데이터를 걷고, 블록 태그는 줄바꿈으로 나머지 태그는 빈칸으로 바꾼다. */
export function htmlToText(html: string): string {
  const out: string[] = [], open = /<(?:!--|[!?]|\/?([a-z][a-z0-9-]*))/gi, gone = new Set<string>();
  /** from 뒤에서 닫는 자리의 끝. 한 번 없으면 뒤에도 없으므로 다시 찾지 않는다 — 여기가 제곱으로 늘지 않게 하는 자리다. */
  const after = (what: string, from: number): number => {
    if (gone.has(what)) return -1;
    let i: number;
    if (what === "-->" || what === ">") i = html.indexOf(what, from);
    else { const re = new RegExp(`</${what}(?![a-z0-9-])`, "gi"); re.lastIndex = from; i = re.exec(html)?.index ?? -1; }
    if (i < 0) gone.add(what);
    return i < 0 ? -1 : i + what.length;
  };
  let at = 0;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    out.push(html.slice(at, m.index));
    const name = m[1]?.toLowerCase() ?? "", close = html[m.index + 1] === "/";
    if (m[0] === "<!--") { const e = after("-->", m.index + 2); at = e < 0 ? m.index + 4 : e; out.push(" "); }   // 닫히지 않은 주석은 표시만 걷는다 — 뒤의 글을 잃지 않게
    else {
      const e = after(">", m.index); if (e < 0) { at = m.index; break; }   // 뒤에 닫는 꺾쇠가 없으면 남은 것은 글이다
      at = e;
      if (!close && DROP.has(name)) { const d = after(name, e); if (d >= 0) { const g = after(">", d); at = g < 0 ? html.length : g; } }
      out.push(BLOCK.has(name) ? "\n" : close && (name === "td" || name === "th") ? " | " : " ");
    }
    open.lastIndex = at;
  }
  out.push(html.slice(at));
  return out.join("")
    .replace(/data:[a-z0-9.+/-]{1,100};base64,[a-z0-9+/=]+/gi, "")   // 글 속에 붙여 넣은 것. 속성 안의 것은 태그와 함께 걷혔다
    .replace(/&(?:(nbsp|amp|lt|gt|quot|apos)|#(\d{2,7})|#x([0-9a-f]{2,6}));/gi, (all: string, n?: string, d?: string, x?: string) => {
      if (n) return NAMED[n.toLowerCase()] ?? all;
      const c = d ? Number(d) : parseInt(x!, 16); return c > 31 && c < 0x110000 && (c < 0xd800 || c > 0xdfff) ? String.fromCodePoint(c) : " ";
    })
    .replace(/[ \t\u00a0]+/g, " ").split("\n").map((l) => l.trim()).filter((l) => l && l !== "|").join("\n");
}

/** (순수) 웹 문서의 글. 제목 말고는 글이 없으면 null 이다 — 글이 스크립트 안에만 있는 문서라, 부르는 쪽이 원문을 그대로 쓴다. */
export function pageText(html: string): string | null {
  const text = htmlToText(html), title = htmlToText(/<title\b[^<>]{0,200}>([^<]{0,400})/i.exec(html)?.[1] ?? "");
  return text === title ? null : text;
}
