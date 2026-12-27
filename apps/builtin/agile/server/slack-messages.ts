// 슬랙 글에서 스크럼을 읽는 셈 가운데 서버에만 있는 것(#6081 · #5918). DB · 슬랙 없이 잰다(slack-messages.test.ts).
//  글 읽기 · 같은 일 알아보기 · 끝냄 · 넘겨 온 날은 화면과 같은 셈(shared/model.ts)을 쓴다 — 같은 글을 화면으로 가져오든 정기 작업으로 맞추든 같게 적힌다.
//   · 사람이 쓴 글인가(isPersonMessage) · 글의 날(dayOfTs) — «슬랙에서 가져오기»(slack-read.ts)와 슬랙 맞추기(slack-sync.ts)가 함께 쓴다.
//   · 자료 행 → 슬랙 글(slackMsgOfSource) — 수집기가 옮겨 둔 자료(source: kind slack · raw = 슬랙 글 원본 · fields)에서 글쓴이 · 스레드 · 날을 꺼낸다.
//   · 맞출 날(slackSyncPlan) — 빈 날만 채우는 화면과 달리 같은 채널에서 옮겨 온 날도 다시 센다. 주인이 이 앱에서 적었거나 손댄 날과
//     다른 곳에서 옮겨 온 날은 세지 않고 건너뛴다(그 날의 줄은 다음 날의 «넘겨 온 날» 을 셀 때만 읽는다).
import { addDays, prevBusinessDay, scrumPostOf, scrumPosts, slackScrumRows, weekdayOf, type Item, type Line, type SlackMsg } from "../shared/model.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SlackBody = Record<string, any>;

/** 슬랙 글의 시각(ts) → 그 워크스페이스 시간대의 날. */
export function dayOfTs(ts: string, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Number(ts) * 1000));
}
/** 사람이 쓴 글인가 — 봇 · 앱(리마인더 · 에이전트) · 입장 알림 같은 것은 스크럼이 아니다(스레드 답을 채널에도 함께 보낸 글 thread_broadcast 는 사람 글). */
export function isPersonMessage(m: SlackBody): boolean {
  return !!m && typeof m.user === "string" && !m.bot_id && !m.app_id && (!m.subtype || m.subtype === "thread_broadcast") && typeof m.text === "string" && !!m.text.trim();
}

const isBizDay = (d: string): boolean => { const w = weekdayOf(d); return w >= 1 && w <= 5; };
/** 다음 영업일 — 금요일 · 토요일이면 다음 월요일. */
export function nextBusinessDay(d: string): string {
  let x = addDays(d, 1);
  while (!isBizDay(x)) x = addDays(x, 1);
  return x;
}
/** d 까지 n 영업일의 첫날(d 가 영업일이면 d 를 하나로 센다) — 맞출 기간의 기본값(오늘까지 열 영업일). */
export function businessDaysBack(d: string, n: number): string {
  let x = d, k = isBizDay(d) ? 1 : 0;
  while (k < n) { x = addDays(x, -1); if (isBizDay(x)) k++; }
  return x;
}

/** 옮겨 온 날의 원문 표시 «슬랙 #채널 · 스레드 <스레드 ts> · 글 <글 ts>». 같은 채널에서 옮겨 온 날인지는 앞머리로 가른다 — 화면의 가져오기(«슬랙 #채널 · 글 <ts>»)와 같은 앞머리다. */
export const slackRefPrefix = (channelName: string): string => `슬랙 #${channelName} · `;
export const slackRef = (channelName: string, threadTs: string, ts: string): string => `${slackRefPrefix(channelName)}스레드 ${threadTs} · 글 ${ts}`;

/** 수집기가 옮겨 둔 슬랙 글 한 행(source) — 칸은 v6/mirror/mirror-source.ts 가 정한다(external_id '<채널>:<ts>' · 답글이면 parent_external_id '<채널>:<스레드 ts>'). */
export interface SlackSourceRow { external_id: string | null; parent_external_id?: string | null; body_md: string | null; raw?: unknown; fields?: unknown }
/** 맞추기가 다루는 글 — 화면의 글(SlackMsg)에 스레드(원문 표시에 싣는다)와 글쓴이를 반드시 단다. */
export interface SyncMsg extends SlackMsg { thread_ts: string; slack_user: string }

const bag = (x: unknown): SlackBody => (x && typeof x === "object" && !Array.isArray(x) ? (x as SlackBody) : {});
const tsOf = (x: unknown): string | null => (typeof x === "string" && /^\d{9,11}(\.\d{1,6})?$/.test(x) ? x : null);
const after = (s: unknown, prefix: string): string | null => (typeof s === "string" && s.startsWith(prefix) ? s.slice(prefix.length) : null);
/**
 * 자료 행 → 사람이 쓴 슬랙 글(아니면 null — 봇 · 앱 · 입장 알림 · 빈 글 · 파일 · 다른 채널). 글쓴이 · 스레드 · 봇 표시는 원본(raw)을 먼저 보고,
 *  원본이 없는 행(Claude 의 슬랙 연결로 모은 것 — org/collect/connector-parse)은 fields 로 본다. member 는 부르는 쪽이 신원으로 채운다.
 *  글의 날 = 스레드를 연 글의 날 — 그날 스크럼 스레드에 다음 날 새벽 단 답도 그날 스크럼이다(slack-read.ts collectMessages 와 같은 규칙).
 *  채널에도 함께 보낸 답(thread_broadcast)도 자료에는 한 행이라 한 번만 센다.
 */
export function slackMsgOfSource(r: SlackSourceRow, channel: string, tz: string): SyncMsg | null {
  const raw = bag(r.raw), f = bag(r.fields), pre = `${channel}:`;
  const own = after(r.external_id, pre);
  if (own === null) return null;
  const ts = tsOf(raw.ts) ?? tsOf(f.ts) ?? tsOf(own);
  if (!ts) return null;
  const thread = tsOf(raw.thread_ts) ?? tsOf(f.thread_ts) ?? tsOf(after(r.parent_external_id, pre)) ?? ts;
  const m: SlackBody = {
    user: typeof raw.user === "string" ? raw.user : f.author_is_bot === true || f.is_bot === true ? undefined : f.author_external_id,
    bot_id: raw.bot_id ?? f.bot_id, app_id: raw.app_id, subtype: raw.subtype ?? f.subtype,
    text: typeof r.body_md === "string" && r.body_md.trim() ? r.body_md : raw.text,
  };
  if (!isPersonMessage(m)) return null;
  return { ts, thread_ts: thread, day: dayOfTs(thread, tz), written_at: new Date(Number(ts) * 1000).toISOString(), member: null, text: m.text, slack_user: m.user };
}

/** 이미 적힌 하루 — 그날 할 일 줄과 어디서 옮겨 왔나(없으면 주인이 이 앱에서 적었거나 손댄 날이다). */
export interface StoredScrum { owner: string; day: string; imported_from: string | null; plan: readonly Line[] }
/** 적을 하루 — 옮겨 적기(plan_import)의 scrum[] 한 칸과 같은 꼴이다(owner 는 구성원 id). 끝낸 줄에는 끝낸 때(다음 영업일 글의 시각)를 단다. */
export interface SyncDay { owner: string; day: string; plan: Array<Line & { done_at?: string }>; extra: Line[]; note_md?: string; written_at: string; ref: string }
export interface SyncSkip { owner: string; day: string; why: "own" | "other_source" }

/**
 * 맞출 날 — [from, to] 안에서 구성원의 스크럼 글이 있는 날마다 그 날의 줄을 센다(화면의 slackScrumRows 그대로).
 *  · 세는 날: 아직 적힌 것이 없는 날 · 같은 채널(channelName)에서 옮겨 온 날(적을지는 적힌 것과 견줘 쓰는 쪽이 정한다).
 *  · 건너뛰는 날: 주인이 이 앱에서 적었거나 손댄 날(own) · 다른 곳에서 옮겨 온 날(other_source) — 그 날의 줄은 다음 날의 «넘겨 온 날» 을 셀 때만 읽는다.
 *  · 끝낸 줄의 끝낸 때 = 다음 영업일 글을 쓴 때 · 원문 표시 = slackRef(스레드 · 글).
 *  · 구성원과 이어지지 않은 슬랙 사람 가운데 [from, to] 에 스크럼 글을 쓴 사람은 unknown_users 로 돌려준다(끝냄만 맞추려고 더 읽은 다음 영업일 글은 세지 않는다).
 */
export function slackSyncPlan(msgs: readonly SyncMsg[], stored: readonly StoredScrum[], from: string, to: string, channelName: string):
  { days: SyncDay[]; skipped: SyncSkip[]; unknown_users: string[] } {
  const prefix = slackRefPrefix(channelName);
  const byKey = new Map(stored.map((s) => [`${s.owner}|${s.day}`, s]));
  const posts = scrumPosts(msgs);
  const posted = new Set(posts.map((p) => `${p.member}|${p.day}`));
  const ours = (s: StoredScrum | undefined): boolean => !s || (!!s.imported_from && s.imported_from.startsWith(prefix));
  //  화면의 «이미 있는 날» 과 같은 물음이되, 같은 채널에서 옮겨 온 날은 «없다»(null)로 답해 다시 센다. 글이 없는 날은 적힌 줄을 그대로 준다(넘겨 온 날의 셈).
  const existing = (member: string, d: string): Item[] | null => {
    const s = byKey.get(`${member}|${d}`);
    if (d >= from && d <= to && posted.has(`${member}|${d}`) && ours(s)) return null;
    return s ? s.plan.map((l) => ({ t: String(l.body ?? ""), l: l.depth ? 1 : 0, d: !!l.done, c: l.first_day ?? null })) : null;
  };
  const threadOf = new Map(msgs.map((m) => [m.ts, m.thread_ts]));
  const res = slackScrumRows(msgs, existing, from, to, (p) => slackRef(channelName, threadOf.get(p.ts) ?? p.ts, p.ts));
  const doneAt = (member: string, d: string): string | null => {
    const nx = posts.find((q) => q.member === member && q.day > d);
    return nx && prevBusinessDay(nx.day) === d ? nx.written_at : null;
  };
  const days = res.rows.map((r): SyncDay => {
    const at = doneAt(r.owner.member, r.day);
    return { owner: r.owner.member, day: r.day, plan: r.plan.map((l) => (l.done && at ? { ...l, done_at: at } : l)), extra: r.extra,
      ...(r.note_md ? { note_md: r.note_md } : {}), written_at: r.written_at, ref: r.ref };
  });
  const skipped = res.skipped.map((s): SyncSkip => ({ owner: s.member, day: s.day, why: byKey.get(`${s.member}|${s.day}`)?.imported_from ? "other_source" : "own" }));
  const unknown_users = [...new Set(msgs.filter((m) => !m.member && m.day >= from && m.day <= to && scrumPostOf(m.text)).map((m) => m.slack_user))].sort();
  return { days, skipped, unknown_users };
}
