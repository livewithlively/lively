// 슬랙 글 ↔ 표준 글(#6668) — 순수. 실행 코어와 에이전트에는 슬랙의 표기(<@U…> · <https://…|글자> · &amp;)를 넘기지 않는다.

/** 사람 · 봇을 부른 표시 — <@U123> 또는 <@U123|이름>. */
const MENTION = /<@([UWB][A-Z0-9]{1,30})(?:\|([^>]*))?>/g;

/** 글이 부른 사람 · 봇의 id(차례대로, 겹치지 않게). */
export function mentionedIds(text: string): string[] {
  return [...new Set([...String(text ?? "").matchAll(MENTION)].map((m) => m[1]!))];
}

/** 글이 부른 사람 · 봇의 id → 이름. 이름은 names, 없으면 글에 함께 적힌 이름이다. 둘 다 없으면 null. */
export function mentionedNames(text: string, names: ReadonlyMap<string, string>): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const [, id, label] of text.matchAll(MENTION)) out[id!] = names.get(id!) ?? (label || out[id!] || null);
  return out;
}

/** 부른 표시만 이름(mentionedNames 의 답)으로 바꾸고 나머지 글자는 그대로 둔다. 모르는 사람은 모른다고 적는다 — 번호만 남기면 읽는 AI 가 누구인지 짐작한다. */
export function nameMentions(text: string, names: Readonly<Record<string, string | null>>): string {
  return text.replace(MENTION, (_m, id: string) => `@${names[id] ?? `멘션된 사람(이름 모름 · ${id})`}`);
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
    .replace(MENTION, (_m, id: string, label?: string) => `@${o.names.get(id) ?? (label || "슬랙 사용자")}`)
    .replace(/<#[CG][A-Z0-9]{1,30}(?:\|([^>]*))?>/g, (_m, label?: string) => (label ? `#${label}` : "#채널"))
    .replace(/<!(channel|here|everyone)(?:\|[^>]*)?>/g, "@$1")
    .replace(/<!subteam\^[A-Z0-9]+(?:\|@?([^>]*))?>/g, (_m, label?: string) => (label ? `@${label}` : "@그룹"))
    .replace(/<!date\^[^>|]*\|([^>]*)>/g, "$1")
    .replace(/<((?:https?|mailto|tel):[^>|]+)(?:\|([^>]*))?>/g, (_m, url: string, label?: string) => (label && label !== url && !url.endsWith(label) ? `[${label}](${url})` : url.replace(/^mailto:/, "")))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").replaceAll(GLUE, "")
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
    .replace(MENTION, (_m, _id: string, label?: string) => (label ? `@${label}` : "@사용자"));
}

/** 보이지 않는 글자(WORD JOINER) — 문장 부호도 빈칸도 아니다. */
const GLUE = "\u2060";
const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]+`/g;
const MARK = /[!-/:-@[-`{-~]/;
/**
 * 굵은 글씨가 별표로 보이지 않게 한다. 마크다운은 닫는 별표 앞이 문장 부호이고 뒤가 글자면 굵게 읽지 않는다 — 띄어 쓰는 말에서는 드물지만 한국어는 조사가 붙어 늘 생긴다
 *  («**리브(Liv)**이고» · «**30%**로» · «**`파일`**을»). 별표와 문장 부호 사이에 보이지 않는 글자를 끼운다(슬랙의 Block Kit Builder 로 확인, 2026-12-21). 코드 안은 두고, 이미 끼운 글은 다시 바꾸지 않는다.
 *  앞에서부터 읽어 정하므로, 글의 앞부분이라도 모양이 정해진 데까지(firmPart)면 결과는 전체 결과의 앞부분이다 — 이어 쓰는 답에 쓸 수 있다.
 */
export function solidBold(md: string): string {
  const s = String(md ?? ""), code = [...s.matchAll(CODE)].map((m) => [m.index, m.index + m[0].length] as const);
  let k = 0, open = false, last = 0;
  return s.replace(/(?<!\*)\*\*(?!\*)/g, (run, at: number) => {
    while (k < code.length && code[k]![1] <= at) k++;
    if (k < code.length && code[k]![0] <= at) return run;
    const before = s[at - 1] ?? "", after = s[at + 2] ?? "";
    //  굵은 글씨는 줄을 넘기지 않는다고 본다 — 닫지 않은 별표 하나가 뒤의 짝을 모두 뒤집지 않게.
    if (s.slice(last, at).includes("\n")) open = false;
    last = at;
    if (open && before.trim()) { open = false; return MARK.test(before) ? `${GLUE}${run}` : run; }
    open = after === "" || after.trim() !== "";
    return before.trim() && !MARK.test(before) && MARK.test(after) ? `${run}${GLUE}` : run;
  });
}

/**
 * 뒤에 글이 더 올 때, 지금까지의 글에서 모양이 정해진 데까지. 끝의 별표와 그 줄에서 닫지 않은 코드 표시는 다음 글자에 따라 달리 읽히므로 남겨 둔다(줄이 바뀌면 정해진다).
 *  남기지 않으면 «**리브(Liv)*» 를 먼저 보인 뒤 «*이고» 가 왔을 때 앞 글이 달라져, 이어 쓰기가 끝날 때까지 멈춘다.
 */
export function firmPart(md: string): string {
  let end = 0;
  for (const m of md.matchAll(CODE)) end = m.index + m[0].length;
  const open = md.indexOf("`", Math.max(end, md.lastIndexOf("\n") + 1));
  return (open < 0 ? md : md.slice(0, open)).replace(/\*+$/, "");
}

/** 블록의 mrkdwn 칸에 넣을 글 — 슬랙이 뜻을 붙이는 세 글자를 바꾼다. */
export const escapeMrkdwn = (s: string): string => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
