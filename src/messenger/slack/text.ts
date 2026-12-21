// 슬랙 글 ↔ 표준 글(#6668) — 순수. 실행 코어와 에이전트에는 슬랙의 표기(<@U…> · <https://…|글자> · &amp;)를 넘기지 않는다.

/** 글이 부른 사람 · 봇의 id(차례대로, 겹치지 않게). */
export function mentionedIds(text: string): string[] {
  return [...new Set([...String(text ?? "").matchAll(/<@([UWB][A-Z0-9]{2,30})(?:\|[^>]*)?>/g)].map((m) => m[1]!))];
}

/**
 * 슬랙 글 → 표준 글. 이 봇을 부른 표시는 앞뒤에서 떼고, 남을 부른 것은 이름으로, 채널 · 링크 · 날짜는 읽을 수 있는 글로 바꾼다.
 *  names — id → 이름. 모르는 사람은 «@슬랙 사용자» 로 적는다(id 를 이름처럼 넘기지 않는다).
 */
export function fromSlackText(text: string, o: { botUserId: string | null; names: ReadonlyMap<string, string> }): string {
  let s = String(text ?? "");
  if (o.botUserId) {
    const me = `<@${o.botUserId}(?:\\|[^>]*)?>`;
    s = s.replace(new RegExp(`^(?:\\s*${me}[\\s,:]*)+`), "").replace(new RegExp(`(?:\\s*${me})+\\s*$`), "");
  }
  return s
    .replace(/<@([UWB][A-Z0-9]{2,30})(?:\|([^>]*))?>/g, (_m, id: string, label?: string) => `@${o.names.get(id) ?? (label || "슬랙 사용자")}`)
    .replace(/<#[CG][A-Z0-9]{2,30}(?:\|([^>]*))?>/g, (_m, label?: string) => (label ? `#${label}` : "#채널"))
    .replace(/<!(channel|here|everyone)(?:\|[^>]*)?>/g, "@$1")
    .replace(/<!subteam\^[A-Z0-9]+(?:\|@?([^>]*))?>/g, (_m, label?: string) => (label ? `@${label}` : "@그룹"))
    .replace(/<!date\^[^>|]*\|([^>]*)>/g, "$1")
    .replace(/<((?:https?|mailto|tel):[^>|]+)(?:\|([^>]*))?>/g, (_m, url: string, label?: string) => (label && label !== url && !url.endsWith(label) ? `[${label}](${url})` : url.replace(/^mailto:/, "")))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .trim();
}

/**
 * 답 글에서 슬랙이 알림으로 읽는 표기를 끈다 — 에이전트의 글은 인용한 자료에 휘둘릴 수 있어, 채널 전체 알림 · 사람 부르기를 그대로 내보내지 않는다.
 *  마크다운으로 보내도 슬랙은 <!channel> · <@U…> 를 읽을 수 있어 여는 꺾쇠를 뺀다.
 */
export function quiet(text: string): string {
  return String(text ?? "")
    .replace(/<!(channel|here|everyone)(?:\|[^>]*)?>/gi, (_m, w: string) => `@${w.toLowerCase()}`)
    .replace(/<!subteam\^[A-Z0-9]+(?:\|@?([^>]*))?>/gi, (_m, label?: string) => (label ? `@${label}` : "@그룹"))
    .replace(/<@([UWB][A-Z0-9]{2,30})(?:\|([^>]*))?>/g, (_m, _id: string, label?: string) => (label ? `@${label}` : "@사용자"));
}

/** 블록의 mrkdwn 칸에 넣을 글 — 슬랙이 뜻을 붙이는 세 글자를 바꾼다. */
export const escapeMrkdwn = (s: string): string => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
