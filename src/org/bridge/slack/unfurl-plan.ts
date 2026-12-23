// 다리 — 슬랙에 붙은 라이블리 링크의 미리보기 카드. 순수 판정: 어느 이벤트에 · 어느 링크에 · 어떤 카드를.
//
// ── 왜 다리인가 ────────────────────────────────────────────────────────────────────────
//  화면 주소는 해시 라우트(`/ui/#/k/<이름>`)라 `#` 뒤가 서버로 오지 않고, 사내망 게이트웨이에는 슬랙이 닿지도 못한다 — og 태그로는 카드를 만들 수 없다.
//  그래서 슬랙이 앱에 알려 주는 link_shared 이벤트를 받아 chat.unfurl 로 답한다.
//
// ── 카드는 그 자리의 모두가 본다 ─────────────────────────────────────────────────────────
//  링크를 붙인 사람의 권한으로 그리면 그 채널의 다른 사람에게 새어 나간다. 같은 워크스페이스의 게스트는 이벤트로 가를 수 없다(저장할 때 경고 — capabilities/bridge.ts). 전원 공개(PUBLIC_VIEWER)인 것만 그리고(unfurl.ts),
//  다른 회사와 함께 쓰는 채널(Slack Connect)에는 그리지 않는다. 슬랙이 그 여부를 말하지 않으면 함께 쓰는 채널로 본다.
import type { BridgeRow } from "../plan.js";
import type { BotIdentity, SocketEnvelope } from "./plan.js";

export const LINK_SHARED = "link_shared";
export const UNFURL_MAX = 5;

export type LinkTarget = { kind: "knowledge"; name: string } | { kind: "project"; id: number };
/** url 은 슬랙이 준 그대로 — chat.unfurl 의 열쇠가 글 속 주소와 같아야 한다. */
export interface SharedLink { url: string; target: LinkTarget }

const objOf = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});
const sOf = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/**
 * 이 다리가 링크 카드를 스스로 다나. events 에 link_shared 를 적었고 넘길 앱이 없는 다리만이다 — 앱이 있으면 link_shared 도 다른 이벤트처럼 앱이 받는다.
 */
export const answersLinks = (bridge: Pick<BridgeRow, "events" | "app_id">): boolean => bridge.events.includes(LINK_SHARED) && !bridge.app_id;
export const isLinkShared = (env: SocketEnvelope): boolean => env.type === "events_api" && objOf(objOf(env.payload).event).type === LINK_SHARED;

/** 화면 주소 → 가리키는 것. 이 게이트웨이의 지식 · 프로젝트 · 태스크 화면이 아니면 null. */
export function linkTargetOf(raw: string, gateway: string): LinkTarget | null {
  let u: URL, g: URL;
  try { u = new URL(raw); g = new URL(gateway); } catch { return null; }
  if (u.host !== g.host || u.pathname.replace(/\/+$/, "") !== "/ui") return null;
  if (u.searchParams.has("lvly_ws")) return null;   // 워크스페이스를 적은 주소 — 다리는 제 워크스페이스에서만 찾아, 이름이 같은 다른 문서가 잡힌다
  const path = u.hash.split("?")[0]!;
  const p = /^#\/projects2\/[pt]\/(\d{1,15})\/?$/.exec(path);
  if (p) return { kind: "project", id: Number(p[1]) };
  const k = /^#\/k\/([^/]+)\/?$/.exec(path);
  if (!k) return null;
  try { return { kind: "knowledge", name: decodeURIComponent(k[1]!) }; } catch { return null; }
}

export type UnfurlPlan = { links: SharedLink[]; channel: string; ts: string } | { skip: string };

/** link_shared 이벤트 하나에서 카드를 그릴 링크를 고른다. */
export function unfurlPlan(env: SocketEnvelope, bridge: Pick<BridgeRow, "places">, bot: BotIdentity, gateway: string): UnfurlPlan {
  const payload = objOf(env.payload), ev = objOf(payload.event);
  const team = sOf(payload.team_id);
  if (bot.team_id && team && team !== bot.team_id) return { skip: "다른 슬랙 워크스페이스의 이벤트" };
  const channel = sOf(ev.channel), ts = sOf(ev.message_ts);
  //  글을 쓰는 중(composer)에는 어느 채널로 나갈지 모른다 — 보낸 뒤 다시 오는 이벤트에서 그린다.
  if (!channel || !ts || channel === "COMPOSER" || ev.source === "composer") return { skip: "아직 보내지 않은 글의 링크" };
  if (bridge.places.length && !bridge.places.includes(channel)) return { skip: `고르지 않은 채널(${channel})` };
  if (payload.is_ext_shared_channel !== false) {
    return { skip: payload.is_ext_shared_channel === true ? "다른 회사와 함께 쓰는 채널의 링크" : "다른 회사와 함께 쓰는 채널인지 알 수 없는 링크" };
  }
  const links = new Map<string, SharedLink>();
  for (const l of Array.isArray(ev.links) ? ev.links : []) {
    const url = sOf(objOf(l).url);
    const target = url ? linkTargetOf(url, gateway) : null;
    if (url && target) links.set(url, { url, target });
  }
  return links.size ? { links: [...links.values()].slice(0, UNFURL_MAX), channel, ts } : { skip: "미리보기가 없는 화면의 링크" };
}

// ── 카드 ────────────────────────────────────────────────────────────────────────────────
const TITLE_MAX = 200, EXCERPT_MAX = 280;
//  표식을 걷는 정규식은 닫히지 않은 괄호가 이어지면 길이의 제곱으로 느려진다(10만 자에 18초) — 그동안 게이트웨이의 이벤트 루프가 통째로 멈춘다. 카드에 실리는 것은 앞 몇백 자라 앞부분만 본다.
const INLINE_SCAN = 4000;
const cut = (s: string, max: number): string => { const c = [...s]; return c.length > max ? c.slice(0, max - 1).join("").trimEnd() + "…" : s; };
const escapeMrkdwn = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();
const inlineText = (s: string): string => oneLine(s.slice(0, INLINE_SCAN)
  .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
  .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
  .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
  .replace(/\[\[([^\]]+)\]\]/g, "$1")
  .replace(/\*\*|`/g, ""));

/** 본문의 첫 문단 — 제목 · 인용 · 표 · 코드 · 주석을 건너뛴다. 없으면 빈 글. */
export function excerptOf(md: string): string {
  const body = md.replace(/^---\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/, "").replace(/<!--[\s\S]*?(?:-->|$)/g, "").replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, "");
  const para: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || /^(#{1,6}\s|>|\||[-*_]{3,}$)/.test(t)) { if (para.length) break; continue; }
    const text = inlineText(t.replace(/^(?:[-*+]|\d+\.)\s+/, ""));
    if (text) para.push(text);
    if ([...para.join(" ")].length > EXCERPT_MAX) break;
  }
  return cut(para.join(" "), EXCERPT_MAX);
}

export interface CardSource { title: string; body: string; label: string }

/** 카드 하나. 발췌는 plain_text 로 둔다 — 본문 속 `<!channel>` · `<@U…>` 가 부르기로 읽히지 않게. */
export function cardOf(url: string, c: CardSource): Record<string, unknown> {
  const excerpt = excerptOf(c.body);
  const href = url.replace(/&/g, "&amp;").replace(/</g, "%3C").replace(/>/g, "%3E").replace(/\|/g, "%7C");
  return {
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: `*<${href}|${escapeMrkdwn(cut(inlineText(c.title) || c.label, TITLE_MAX))}>*` } },
      ...(excerpt ? [{ type: "section", text: { type: "plain_text", text: excerpt, emoji: false } }] : []),
      { type: "context", elements: [{ type: "plain_text", text: c.label, emoji: false }] },
    ],
  };
}
