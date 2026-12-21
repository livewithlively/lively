// 메일 본문의 HTML → 글(#5999 에서 gmail.ts 에서 떼어 냄) — 순수 · import 0. 구글 API 커넥터(gmail.ts)와 ChatGPT 지메일 풀이(org/collect/chatgpt-parse.ts)가
//  같은 규칙을 쓴다. 따로 둔 까닭: gmail.ts 는 설정 · 로그인(DB)을 끌어와 수집 러너 묶음(dist/collect-runner.mjs)에 실을 수 없다.

// text/html 폴백용 최소 태그 스트립(text/plain 이 없을 때만). 완전한 HTML 파싱은 목표 아님 — 본문 텍스트 근사.
export function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
