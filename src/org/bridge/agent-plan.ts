// 다리 → 에이전트(#5827 2단계 · 대표 결정 2026-12-02) — 순수 판정. 행 · 실행 · 답 보내기는 agent.ts.
//  다리마다 «에이전트 경로» 목록을 둔다(n:m — 한 다리가 여러 에이전트를, 한 에이전트가 여러 다리를). 다리 판정(envelopeVerdict)을 지난 글에
//   경로를 앞에서부터 맞춰 처음 맞는 하나로 간다. 맞는 경로가 없으면 종전대로 다리의 앱 대상으로 간다.
//  경로마다 «바깥 사람 요청»(external)을 켠다 — 기본 꺼짐. 켜면 구성원으로 맞추지 못한 사람 · 봇의 글도 그 에이전트가 받는다(요청자 = 에이전트 구성원).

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
}
export interface AgentRoute { seq: number; agent_key: string; match: AgentRouteMatch; routine: string | null; external: boolean; enabled: boolean }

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
    if (match.on !== "message" && match.from_bot === true) { errors.push(`${at} — 봇 글(from_bot)은 on=message 에서만 고른다(봇은 멘션 · DM 으로 부르지 않는다)`); return; }
    const routine = x.routine == null || x.routine === "" ? null : typeof x.routine === "string" && KEY_RE.test(x.routine.trim()) ? x.routine.trim() : undefined;
    if (routine === undefined) { errors.push(`${at}.routine 은 그 에이전트의 리듬 key 다`); return; }
    if (x.external !== undefined && typeof x.external !== "boolean") { errors.push(`${at}.external 은 참 · 거짓이다`); return; }
    if (x.enabled !== undefined && typeof x.enabled !== "boolean") { errors.push(`${at}.enabled 는 참 · 거짓이다`); return; }
    routes.push({ seq: routes.length + 1, agent_key: key, match, routine, external: x.external === true, enabled: x.enabled !== false });
  });
  return { routes, errors };
}

/** (순수) 그 자리에 맞는 첫 경로 — 꺼진 경로는 건너뛴다. 없으면 null. */
export function matchAgentRoute(routes: readonly AgentRoute[], p: AgentPlace): AgentRoute | null {
  for (const r of [...routes].sort((a, b) => a.seq - b.seq)) {
    if (!r.enabled) continue;
    const m = r.match;
    if (m.on !== p.on) continue;
    if (m.places?.length && !m.places.includes(p.channel)) continue;
    if (m.from_bot !== undefined && m.from_bot !== p.from_bot) continue;
    if (m.top_level === true && !p.top_level) continue;
    if (m.text_has && !(p.match_text ?? p.text).toLowerCase().includes(m.text_has.toLowerCase())) continue;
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

/** 에이전트에게 보낼 말 — 누가 · 어디서 · 무엇을 · 스레드의 앞 글. 답은 그 스레드에 그대로 올라간다. */
export function bridgePrompt(o: {
  agentName: string; who: string; external: boolean; on: AgentRouteOn; text: string; thread: string[]; nowText: string; routine: string | null;
}): string {
  const how = o.on === "mention" ? "멘션으로 불렀다" : o.on === "dm" ? "DM 을 보냈다" : "글을 올렸다";
  const who = o.external ? `라이블리 구성원이 아닌 사람(${o.who})` : `라이블리 구성원 ${o.who}`;
  return [
    `슬랙에서 ${who}이(가) ${o.agentName}에게 ${how}. 지금 ${o.nowText}(KST).`,
    o.routine ? "이 글은 정해 둔 리듬의 신호다 — 이번 실행의 할 일을 한다." : "",
    `말: ${o.text.slice(0, 4000)}`,
    o.thread.length ? `\n이 스레드의 앞 글(오래된 것부터):\n${o.thread.join("\n")}` : "",
    "\n네 마지막 답은 이 스레드에 그대로 올라간다 — 슬랙 mrkdwn 으로, 받는 사람이 읽을 결과만 쓴다(작업 과정 · 도구 이름은 쓰지 않는다).",
    o.external ? "보낸 사람은 라이블리 구성원이 아니다 — 회사 안의 자료를 그대로 옮기지 말고, 그 사람에게 알려도 되는 것만 답한다." : "",
  ].filter(Boolean).join("\n");
}
