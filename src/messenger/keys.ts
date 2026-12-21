// 메신저 대화의 열쇠와 자리(#6668) — 순수. 어느 글이 어느 대화인가를 한 곳에서만 정한다.
//  · DM 은 자리 하나가 대화 하나다. DM 안에서 스레드가 여럿이어도 대화는 같다(답을 보일 스레드만 다르다).
//  · 채널 · 비공개 채널 · 그룹 DM 은 꼭대기 글 하나와 그 답글이 대화 하나다.
//  설치(installationId)와 워크스페이스는 열쇠에 넣지 않는다 — 실행 코어가 따로 받는 칸이고, 표도 (워크스페이스 · 설치 · 열쇠)로 가른다.
import type { Audience } from "../agent-runtime/contract.js";

export type ConversationScope = "dm" | "thread";
export interface ConversationPlace { system: string; scope: ConversationScope; channel: string; /** 스레드의 꼭대기 글. DM 은 null */ root: string | null }

const PART_RE = /^[A-Za-z0-9_.-]{1,80}$/;

/** 대화 열쇠 — `slack:dm:D…` · `slack:thread:C…:1700000000.000100`. 칸에 구분자가 섞이면 던진다(다른 대화의 열쇠를 흉내 내지 못하게). */
export function conversationKeyOf(p: ConversationPlace): string {
  const parts = p.scope === "dm" ? [p.system, "dm", p.channel] : [p.system, "thread", p.channel, p.root ?? ""];
  for (const x of parts) if (!PART_RE.test(x)) throw new Error(`대화 자리의 꼴이 아닙니다: ${String(x).slice(0, 40)}`);
  return parts.join(":");
}

/** 열쇠 → 자리. 우리 꼴이 아니면 null. */
export function parseConversationKey(key: string): ConversationPlace | null {
  const p = String(key ?? "").split(":");
  if (p.some((x) => !PART_RE.test(x))) return null;
  if (p.length === 3 && p[1] === "dm") return { system: p[0]!, scope: "dm", channel: p[2]!, root: null };
  if (p.length === 4 && p[1] === "thread") return { system: p[0]!, scope: "thread", channel: p[2]!, root: p[3]! };
  return null;
}

/** 답을 볼 수 있는 자리의 식별자 — 같은 채널의 스레드들은 같은 사람들이 보므로 채널까지만 적는다. */
export const placeKeyOf = (system: string, scope: Audience["scope"], channel: string): string => `${system}:${scope === "person" ? "dm" : "channel"}:${channel}`;
