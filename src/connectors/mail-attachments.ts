// 메일 첨부 이름(#6921) — 지메일 · 아웃룩 수집기가 함께 쓴다.
//  첨부가 있던 메일인데 자료에 아무 흔적이 없으면, 읽는 AI 는 «붙인 공문» 이 무엇인지도 원본에 파일이 있는지도 알 수 없다.
//  내용은 싣지 않는다 — 이름만 본문 끝에 남겨 검색되고, 필요하면 원본 메일로 찾아가게 한다.
const MAX_NAMES = 50;

/** 이름을 다듬는다 — 빈 이름은 빼고 줄바꿈은 없앤다. 같은 이름 둘은 둘로 둔다(파일이 둘이다). */
export function attachmentNames(names: readonly unknown[]): string[] {
  return names.map((n) => (typeof n === "string" ? n.replace(/\s+/g, " ").trim().slice(0, 300) : "")).filter(Boolean).slice(0, MAX_NAMES);
}

/** 본문 끝에 «첨부파일: …» 한 줄. 첨부가 없으면 본문 그대로다(기존 자료의 내용이 바뀌지 않는다). */
export function withAttachmentLine(body: string | undefined, names: readonly string[]): string | undefined {
  if (!names.length) return body;
  const line = `첨부파일: ${names.join(", ")}`;
  return body ? `${body}\n\n${line}` : line;
}
