// 다리 → 에이전트(#5827 2단계 · 대표 결정 2026-12-02) — 순수 판정. 행 · 실행 · 답 보내기는 agent.ts.
//  다리마다 «에이전트 경로» 목록을 둔다(n:m — 한 다리가 여러 에이전트를, 한 에이전트가 여러 다리를). 다리 판정(envelopeVerdict)을 지난 글에
//   경로를 앞에서부터 맞춰 처음 맞는 하나로 간다. 맞는 경로가 없으면 종전대로 다리의 앱 대상으로 간다.
//  경로마다 «바깥 사람 요청»(external)을 켠다 — 기본 꺼짐. 켜면 구성원으로 맞추지 못한 사람의 글도 그 에이전트가 받는다(요청자 = 에이전트 구성원 ·
//   에이전트의 요청 관계에 «바깥 사람» 이 있어야 한다 — 책임자의 판정).
//  봇 글 경로(from_bot)는 «신호» 다 — 리마인더 · 워크플로 글이 리듬을 깨운다(요청자 = 에이전트 구성원 · 바깥 사람이 아니다). bots 로 그 봇만 고른다.

import { createHash } from "node:crypto";
import type { RouteItems } from "./route-rule.js";

export type AgentRouteOn = "mention" | "dm" | "message";
export interface AgentRouteMatch {
  on: AgentRouteOn;
  /** 이 채널들에서만(비면 모두) */
  places?: string[];
  /** 봇 · 워크플로가 쓴 글인가(주지 않으면 따지지 않는다 — on=message 에서만 뜻이 있다) */
  from_bot?: boolean;
  /** 스레드의 꼭대기 글만 */
  top_level?: boolean;
  /** 글에 이 말이 들어 있을 때만(대소문자 무시) */
  text_has?: string;
  /** 봇 글 경로(from_bot)에서 이 봇들만(슬랙 bot id · 사용자 id — 비면 채널의 어느 봇이든) */
  bots?: string[];
}
export interface AgentRoute {
  seq: number; agent_key: string; match: AgentRouteMatch; routine: string | null; external: boolean; enabled: boolean; retired?: true;
  /** 부르는 기간 · 제외일 · 하루 횟수 — 담당과 책임자가 agent_trigger_set 으로 정한다(route-rule.ts). 다리 설정에서는 읽기만 한다. */
  rule?: RouteItems;
}
/** 같은 순번으로 허용 대상만 바꾸거나, 삭제했다가 같은 조건으로 다시 만든 규칙도 구별한다.
 * DB에서 읽은 jsonb와 초 단위 원본 생성 시각을 쓴다. 수신함에는 매칭 문구·채널 목록을 복사하지 않는다. */
export function routeRevision(row: Record<string, unknown>): string {
  return createHash("sha256").update(JSON.stringify([row.bridge_id, row.seq, row.created_epoch,
    row.agent_key, row.match, row.routine, row.external, row.enabled, row.created_by])).digest("hex");
}

/** 들어온 글 한 개의 자리 — 받는 코드(슬랙)가 이벤트에서 꺼낸다. */
export interface AgentPlace {
  on: AgentRouteOn;
  channel: string;
  /** 그 글의 ts */
  ts: string;
  /** 답할 스레드(스레드 안의 글이면 그 꼭대기, 아니면 그 글) */
  thread_ts: string;
  /** 스레드 안의 글이었나(앞 글을 읽을지) */
  in_thread: boolean;
  text: string;
  /** 경로의 text_has 를 맞출 글 — 글 + 블록 · 첨부의 글(리마인더 · 워크플로 글은 본문이 블록에 있다). 없으면 text */
  match_text?: string;
  from_bot: boolean;
  top_level: boolean;
  /** 보낸 사람(슬랙 사용자 id · 봇이면 bot id) */
  sender: string | null;
  /** 붙인 파일 이름(파일 공유 글) */
  files?: string[];
  /** 비공개 채널 · DM 인가 — 받는 코드가 채널 종류로 정한다(모르면 비공개로 본다). 넘기기 전에 채운다. */
  private?: boolean;
  /** 다른 조직 사람이 함께 있는 자리인가 — 이벤트가 말해 준다(슬랙 is_ext_shared_channel). 말하지 않으면 비운다. */
  external?: boolean;
}

export const AGENT_ROUTES_MAX = 30;
const ON: ReadonlySet<string> = new Set(["mention", "dm", "message"]);
const KEY_RE = /^[a-z][a-z0-9-]{1,39}$/;
const PLACE_RE = /^[A-Z0-9]{6,20}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** (순수) 경로 입력을 받는 꼴로 — 틀린 것은 전부 모아 돌려준다. seq 는 차례대로 1부터. */
export function normalizeAgentRoutes(v: unknown): { routes: AgentRoute[]; errors: string[] } {
  if (!Array.isArray(v)) return { routes: [], errors: ["agent_routes 는 [{agent, match:{on, places?, from_bot?, top_level?, text_has?}, routine?, external?, enabled?}] 배열이다"] };
  const errors: string[] = [];
  const routes: AgentRoute[] = [];
  if (v.length > AGENT_ROUTES_MAX) errors.push(`에이전트 경로는 ${AGENT_ROUTES_MAX}개까지다(${v.length}개)`);
  v.forEach((x, n) => {
    const at = `agent_routes[${n}]`;
    if (!isObj(x)) { errors.push(`${at} 는 객체다`); return; }
    const key = typeof x.agent === "string" ? x.agent.trim() : "";
    if (!KEY_RE.test(key)) { errors.push(`${at}.agent 는 에이전트 key 다`); return; }
    const m = isObj(x.match) ? x.match : null;
    if (!m || typeof m.on !== "string" || !ON.has(m.on)) { errors.push(`${at}.match.on 은 mention · dm · message 가운데 하나다`); return; }
    const match: AgentRouteMatch = { on: m.on as AgentRouteOn };
    if (m.places !== undefined) {
      if (!Array.isArray(m.places) || m.places.some((p) => typeof p !== "string" || !PLACE_RE.test(p.trim()))) { errors.push(`${at}.match.places 는 슬랙 채널 id 배열이다`); return; }
      const places = [...new Set(m.places.map((p) => String(p).trim()))];
      if (places.length) match.places = places;
    }
    if (m.from_bot !== undefined) { if (typeof m.from_bot !== "boolean") { errors.push(`${at}.match.from_bot 은 참 · 거짓이다`); return; } match.from_bot = m.from_bot; }
    if (m.top_level !== undefined) { if (typeof m.top_level !== "boolean") { errors.push(`${at}.match.top_level 은 참 · 거짓이다`); return; } match.top_level = m.top_level; }
    if (m.text_has !== undefined) {
      const t = typeof m.text_has === "string" ? m.text_has.trim() : "";
      if (!t || t.length > 100) { errors.push(`${at}.match.text_has 는 1~100자 글이다`); return; }
      match.text_has = t;
    }
    if (m.bots !== undefined) {
      if (!Array.isArray(m.bots) || m.bots.some((b) => typeof b !== "string" || !PLACE_RE.test(b.trim()))) { errors.push(`${at}.match.bots 는 슬랙 봇 id 배열이다`); return; }
      //  봇 글에 실리는 것은 bot_id(B…)뿐이다 — 슬랙 화면의 앱 사용자 id(U…)를 적으면 저장은 되고 영영 맞지 않는다(격리 리뷰 2단계 R3 F5).
      const notBot = m.bots.map((b) => String(b).trim()).filter((b) => !/^B[A-Z0-9]{2,}$/.test(b));
      if (notBot.length) { errors.push(`${at}.match.bots 에는 봇 글의 bot_id(B…)를 적는다 — ${notBot.join(", ")} 는 봇 글에 실리지 않는다(앱의 사용자 id U… 가 아니다)`); return; }
      const bots = [...new Set(m.bots.map((b) => String(b).trim()))];
      if (bots.length) match.bots = bots;
    }
    if (match.on !== "message" && match.from_bot === true) { errors.push(`${at} — 봇 글(from_bot)은 on=message 에서만 고른다(봇은 멘션 · DM 으로 부르지 않는다)`); return; }
    if (match.bots && match.from_bot !== true) { errors.push(`${at}.match.bots 는 봇 글 경로(from_bot: true)에서만 고른다`); return; }
    const routine = x.routine == null || x.routine === "" ? null : typeof x.routine === "string" && KEY_RE.test(x.routine.trim()) ? x.routine.trim() : undefined;
    if (routine === undefined) { errors.push(`${at}.routine 은 그 에이전트의 리듬 key 다`); return; }
    if (x.external !== undefined && typeof x.external !== "boolean") { errors.push(`${at}.external 은 참 · 거짓이다`); return; }
    if (x.external === true && match.from_bot === true) { errors.push(`${at} — 봇 글 경로는 신호다(바깥 사람 요청이 아니다) · external 을 켜지 않는다`); return; }
    if (x.enabled !== undefined && typeof x.enabled !== "boolean") { errors.push(`${at}.enabled 는 참 · 거짓이다`); return; }
    routes.push({ seq: routes.length + 1, agent_key: key, match, routine, external: x.external === true, enabled: x.enabled !== false });
  });
  return { routes, errors };
}

/** (순수) 그 자리에 맞는 첫 경로 — 꺼진 경로는 건너뛴다. 없으면 null. */
export function matchAgentRoute<R extends AgentRoute>(routes: readonly R[], p: AgentPlace, keepRetired = false): R | null {
  for (const r of [...routes].sort((a, b) => a.seq - b.seq)) {
    // 수신 때는 은퇴로 중단한 규칙도 자리를 지킨다. 뒤에 있는 넓은 규칙이나 기본 담당에게 새지 않는다.
    if (!r.enabled && !(keepRetired && r.retired)) continue;
    const m = r.match;
    if (m.on !== p.on) continue;
    if (m.places?.length && !m.places.includes(p.channel)) continue;
    if (m.from_bot !== undefined && m.from_bot !== p.from_bot) continue;
    if (m.top_level === true && !p.top_level) continue;
    if (m.text_has && !(p.match_text ?? p.text).toLowerCase().includes(m.text_has.toLowerCase())) continue;
    if (m.bots?.length && !(p.sender && m.bots.includes(p.sender))) continue;
    return r;
  }
  return null;
}

/** 슬랙 한 글의 상한 안으로 나눈다 — 줄 경계에서 자르고, 한 줄이 너무 길면 그 줄을 자른다. 빈 글은 빈 목록. */
export const REPLY_CHUNK = 3500;
export function splitReply(text: string, n = REPLY_CHUNK): string[] {
  const s = String(text ?? "").trim();
  if (!s) return [];
  const out: string[] = [];
  let cur = "";
  for (const line of s.split("\n")) {
    let l = line;
    while (l.length > n) { if (cur) { out.push(cur); cur = ""; } out.push(l.slice(0, n)); l = l.slice(n); }
    if (cur && cur.length + 1 + l.length > n) { out.push(cur); cur = l; }
    else cur = cur ? `${cur}\n${l}` : l;
  }
  if (cur) out.push(cur);
  return out;
}

/** 스레드 앞 글 한 줄 — 누가(구성원 · 이 에이전트 · 다른 에이전트 · 바깥 사람 · 봇)와 글. 받는 코드가 채운다. */
export interface ThreadLine { kind: "member" | "self" | "agent" | "outside" | "bot"; who: string; text: string; /** 슬랙 사용자 id(사람이면 — 태그할 수 있게) */ id?: string }
/**
 * (순수) 답 · 글에서 채널 전체 알림을 끈다 — `<!channel>` · `<!here>` · `<!everyone>` · `<!subteam^…>` 는 그 글을 받는 모든 사람에게 알림이 간다.
 *  에이전트의 글은 인용 자료(바깥 사람 · 스레드 글)에 휘둘릴 수 있어 알림을 그대로 두지 않는다 — 평문 «@channel» 로 바꾼다(link_names 를 켜지 않으므로 알림이 없다).
 */
export function quietBroadcasts(text: string): string {
  return String(text ?? "")
    .replace(/<!(channel|here|everyone)(?:\|[^>]*)?>/gi, (_m, w: string) => `@${w.toLowerCase()}`)
    .replace(/<!subteam\^[A-Z0-9]+(?:\|([^>]*))?>/g, (_m, label?: string) => (label ? `@${label.replace(/^@/, "")}` : "@그룹"));
}

// ── 상한 · 다시 보내기 ──────────────────────────────────────────────────────────────────────
/** 슬랙 사람 한 명이 한 다리로 한 시간에 낼 수 있는 실행 */
export const SENDER_PER_HOUR = 20;
/** 경로 하나가 하루에 낼 수 있는 실행 — 바깥 사람 경로는 더 낮다 */
export const ROUTE_PER_DAY = 300;
export const EXTERNAL_ROUTE_PER_DAY = 50;
/** 답 보내기 — 다섯 번까지 · 기다림 15초부터 두 배씩 · 끝나고 하루가 지나면 버린다(기한 지남으로 닫는다) */
export const REPLY_MAX_ATTEMPTS = 5;
export const REPLY_EXPIRE_HOURS = 24;
export const replyBackoffMs = (attempt: number): number => 15_000 * 2 ** Math.max(0, Math.min(attempt, 6) - 1);
/** (순수) 다시 보낼 만한 실패인가 — 속도 제한 · 슬랙 쪽 고장 · 시간 초과 · 연결. 채널이 없음 · 봇이 없음 · 권한 · 토큰은 다시 보내도 같다. */
export function retryableReplyError(msg: string): boolean {
  const m = String(msg ?? "").toLowerCase();
  if (/(channel_not_found|not_in_channel|is_archived|msg_too_long|invalid_auth|account_inactive|token_revoked|missing_scope|no_permission|restricted_action|invalid_blocks|thread_not_found)/.test(m)) return false;
  return /(ratelimited|rate_limited|429|5\d\d|internal_error|service_unavailable|fatal_error|request_timeout|timeout|timed out|aborted|fetch failed|econn|enotfound|eai_again|socket)/.test(m);
}
