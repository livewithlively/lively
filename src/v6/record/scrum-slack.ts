// 「애자일」 스크럼 — 슬랙 글 셈의 서버 쪽(#6081 · #5918). 슬랙 채널의 스크럼 글(«직전 영업일 한 일» · «오늘 할 일»)을 사람 · 날마다의 스크럼 줄로 바꾼다.
//  DB · 슬랙 없이 잰다(scrum-slack.test.ts). 자료를 읽고 적는 것은 슬랙 맞추기(tools-slack-sync.ts)가 한다.
//
//  ── 화면과 같은 셈 ──
//   글 읽기 · 같은 일 알아보기 · 끝냄 · 넘겨 온 날의 셈은 화면(apps/builtin/agile/shared/model.ts)의 «슬랙에서 가져오기» 와 같아야 한다 — 같은 글을 화면으로
//   가져오면 이렇게, 정기 작업으로 맞추면 저렇게 적히면 안 된다. 서버 빌드(rootDir src)는 web/ 을 부르지 못하므로 그 셈을 **글자 그대로** 옮겨 왔다.
//   아래 «화면에서 옮겨 온 셈» 구획은 여기서 고치지 않는다 — 화면 쪽을 고치고 여기로 다시 옮긴다(scrum-slack.test.ts 가 두 벌의 글자와
//   G1~G16 엣지 표의 결과가 같은지 잰다).
//
//  ── 서버에만 있는 것 ──
//   · 사람이 쓴 글인가(isPersonMessage) · 글의 날(dayOfTs) — «슬랙에서 가져오기» 의 서버 쪽(capabilities/agile-slack.ts)에 있던 것을 옮겨 와 두 길이 함께 쓴다.
//   · 자료 행 → 슬랙 글(slackMsgOfSource) — 수집기가 옮겨 둔 자료(source: kind slack · raw = 슬랙 글 원본 · fields)에서 글쓴이 · 스레드 · 날을 꺼낸다.
//   · 맞출 날(slackSyncPlan) — 빈 날만 채우는 화면과 달리 같은 채널에서 옮겨 온 날도 다시 센다. 주인이 이 앱에서 적었거나 손댄 날과
//     다른 곳에서 옮겨 온 날은 세지 않고 건너뛴다(그 날의 줄은 다음 날의 «넘겨 온 날» 을 셀 때만 읽는다).

// ═══ 화면에서 옮겨 온 셈(apps/builtin/agile/shared/model.ts — 여기서 고치지 않는다) ═══════════════════════════════════════

export interface Line { id?: number; body: string; depth?: number; done?: boolean; first_day?: string | null; plan_item_id?: number | null; carried_from_id?: number | null }

// ── 날짜 — 'YYYY-MM-DD' 글자로 다룬다 ──
const utc = (d: string): number => Date.parse(`${d}T00:00:00Z`);
export const addDays = (d: string, n: number): string => new Date(utc(d) + n * 86_400_000).toISOString().slice(0, 10);
export const weekdayOf = (d: string): number => new Date(utc(d)).getUTCDay();   // 0 일 … 6 토
/** 직전 영업일 — 월요일이면 지난 금요일. */
export function prevBusinessDay(d: string): string {
  const w = weekdayOf(d);
  return addDays(d, w === 1 ? -3 : w === 0 ? -2 : -1);
}

//  화면은 한 줄을 «항목» 으로 다룬다 — t 글 · l 들여쓰기(0 · 1) · d 끝냄 · c 처음 계획한 날.
export interface Item { t: string; l: number; d: boolean; c: string | null; id?: number | null; pi?: number | null; cf?: number | null; k?: string }

// ── 같은 일 알아보기(규칙 — AI 를 쓰지 않는다) ──
export const SIM = 0.6;
/** 견줄 알맹이 — 맨 앞 (태그) · 끝의 (w/ 사람) · 끝의 (덧말) · 주소 · 빈칸과 문장부호를 뺀다. */
export function coreText(t: string): string {
  let s = String(t || '');
  s = s.replace(/^\s*(?:[(\[][^()\[\]]{1,12}[)\]]\s*)+/, '');
  s = s.replace(/\s*,?\s*(?:\(\s*w\/[^()]*\)|\bw\/\s*\S+)\s*$/i, '');
  for (let k = 0; k < 3; k++) { const s2 = s.replace(/\s*\([^()]*\)\s*$/, ''); if (s2 === s || s2.trim().length < 2) break; s = s2; }
  return s.toLowerCase().replace(/https?:\/\/\S+/g, '').replace(/[\s.,·:;!?~"'“”‘’()\[\]\-_/]+/g, '');
}
function bigrams(s: string): { g: Record<string, number>; n: number } {
  const g: Record<string, number> = {};
  let n = 0;
  for (let i = 0; i < s.length - 1; i++) { const k = s.substr(i, 2); g[k] = (g[k] || 0) + 1; n++; }
  return { g, n };
}
/** 두 글이 같은 일인 정도(0~1) — 알맹이가 같으면 1, 네 글자 이상이 다른 쪽에 들어 있으면 0.9, 아니면 두 글자씩 겹친 비율. */
export function simText(a: string, b: string): number {
  const x = coreText(a), y = coreText(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const s = x.length <= y.length ? x : y, l = s === x ? y : x;
  if (s.length >= 4 && l.indexOf(s) >= 0) return 0.9;
  const A = bigrams(x), B = bigrams(y);
  if (!A.n || !B.n) return 0;
  let inter = 0;
  for (const k of Object.keys(A.g)) if (B.g[k]) inter += Math.min(A.g[k], B.g[k]);
  return 2 * inter / (A.n + B.n);
}

// ── 붙여 넣은 글 읽기 — 슬랙의 • ◦ - 1. [ ] 와 «직전 영업일 한 일» 같은 제목을 알아본다 ──
const HEADS: ReadonlyArray<[RegExp, string]> = [
  [/^(직[전접]\s*영업일\s*(에\s*)?한\s*일|어제\s*한\s*일|지난\s*영업일\s*한\s*일)\s*:?$/, 'done'],
  [/^(오늘\s*(의\s*)?할\s*일|금일\s*할\s*일)\s*:?$/, 'plan'],
  [/^(메모|막힌\s*것|공유)\s*:?$/, 'note'],
  [/^keep(\s*[—–-].*)?\s*:?$/i, 'keep'],
  [/^problem(\s*[—–-].*)?\s*:?$/i, 'problem'],
  [/^try(\s*[—–-].*)?\s*:?$/i, 'try'],
];
const headOf = (s: string): string | null => { const t = s.replace(/[*_~`]/g, '').trim(); for (const [re, k] of HEADS) if (re.test(t)) return k; return null; };
/** 슬랙 글에서 복사하면 딸려 오는 *굵게* _기울임_ ~취소~ 표시와 줄 끝 쉼표를 걷는다. */
export function cleanSlack(s: string): string {
  const B = '(^|[\\s(\\[])', E = '(?=$|[\\s)\\].,:;!?])';
  for (const m of ['\\*', '_', '~']) s = s.replace(new RegExp(`${B}${m}(?=\\S)([^\\n]*?\\S)${m}${E}`, 'g'), '$1$2');
  return s.replace(/\s*[,，]\s*$/, '');
}
export interface Pasted { t: string; l: number; d: boolean; head: string | null }
/** 붙여 넣은 여러 줄 → 항목(제목 줄은 head 로 표시해 두고, 부르는 쪽이 칸을 나눈다). */
export function parseLines(text: string): Pasted[] {
  const out: Pasted[] = [];
  for (const raw of String(text).replace(/\r\n?/g, '\n').split('\n')) {
    if (!raw.trim()) continue;
    const ind = (/^[ \t ]*/.exec(raw)?.[0] ?? '').replace(/\t/g, '    ').length;
    let s = raw.trim().replace(/^>\s?/, '').trim(), l = ind >= 2 ? 1 : 0, d = false;
    const bm = /^([-*•·◦▪▫○●–]|\d{1,2}[.)])\s+/.exec(s);
    if (bm) { if (/[◦○▫]/.test(bm[1])) l = 1; s = s.slice(bm[0].length); }
    const cm = /^\[( |x|X)?\]\s*/.exec(s);
    if (cm) { d = /x/i.test(cm[1] || ''); s = s.slice(cm[0].length); }
    s = cleanSlack(s);
    if (!s.trim()) continue;
    out.push({ t: s, l, d, head: cm ? null : headOf(s) });   // 슬랙 KPT 틀은 제목도 «• Keep — …» 처럼 글머리가 붙어 있다
  }
  return out;
}

// ── 슬랙에서 가져오기 — 슬랙 채널의 스크럼 글로 빈 날을 채운다 ──
/** 글 하나 — day 는 스레드를 연 글의 날(워크스페이스 시간대). */
export interface SlackMsg { ts: string; day: string; written_at: string; member: string | null; text: string; slack_user?: string }
/** 슬랙 원문의 표기(사람 · 채널 · 주소 · &amp;)를 글로 푼다. */
export function slackPlain(s: string): string {
  return String(s || '')
    .replace(/<@[UW][A-Z0-9]+\|([^>]+)>/g, '@$1').replace(/<@[UW][A-Z0-9]+>/g, '')
    .replace(/<#[CG][A-Z0-9]+\|([^>]*)>/g, '#$1').replace(/<!(?:here|channel|everyone)[^>]*>/g, '')
    .replace(/<((?:https?|mailto):[^|>]+)\|([^>]+)>/g, '$2').replace(/<((?:https?|mailto):[^>]+)>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
export interface ScrumPost { member: string; day: string; ts: string; written_at: string; prev: Pasted[]; today: Pasted[]; note: string }
/** 슬랙 글 하나 → 스크럼(«오늘 할 일» 제목과 그 아래 줄이 있어야 스크럼이다). 들여쓰기는 제목이 아닌 줄 가운데 가장 얕은 것을 0 으로 잰다 — 줄마다 앞에 빈칸 하나를 둔 글이 통째로 세부 항목이 되지 않게. */
export function scrumPostOf(text: string): { prev: Pasted[]; today: Pasted[]; note: string } | null {
  const lines = slackPlain(text).replace(/\r\n?/g, '\n').split('\n');
  const indOf = (l: string): number => (/^[ \t ]*/.exec(l)?.[0] ?? '').replace(/\t/g, '    ').length;
  const body = lines.filter((l) => l.trim() && !headOf(cleanSlack(l.trim().replace(/^>\s?/, '').trim())));
  const min = body.length ? Math.min(...body.map(indOf)) : 0;
  const out = { prev: [] as Pasted[], today: [] as Pasted[], note: [] as string[] };
  let sec: string | null = null;
  for (const x of parseLines(lines.map((l) => (l.trim() ? l.slice(Math.min(min, indOf(l))) : l)).join('\n'))) {
    if (x.head) { sec = x.head; continue; }
    if (sec === 'done') out.prev.push(x); else if (sec === 'plan') out.today.push(x); else if (sec === 'note') out.note.push(x.t);
  }
  if (!out.today.length) return null;
  for (const xs of [out.prev, out.today]) if (xs[0]?.l) xs[0] = { ...xs[0], l: 0 };
  return { prev: out.prev, today: out.today, note: out.note.join('\n') };
}
/** 글들 → 사람 · 날마다 스크럼 글 하나(같은 날 둘이면 나중 글). 구성원과 이어지지 않은 사람의 글은 뺀다. */
export function scrumPosts(msgs: readonly SlackMsg[]): ScrumPost[] {
  const by = new Map<string, ScrumPost>();
  for (const m of [...msgs].sort((a, b) => Number(a.ts) - Number(b.ts))) {
    if (!m.member) continue;
    const p = scrumPostOf(m.text);
    if (p) by.set(`${m.member}|${m.day}`, { member: m.member, day: m.day, ts: m.ts, written_at: m.written_at, ...p });
  }
  return [...by.values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.member.localeCompare(b.member)));
}
export interface SlackRow { owner: { member: string }; day: string; plan: Line[]; extra: Line[]; note_md?: string; written_at: string; ref: string }
/**
 * 빈 날을 채울 스크럼 — [from, to] 안의 날 가운데 그 사람의 스크럼이 아직 없는 날만(existing 이 null). 이미 있으면(빈 스크럼이라도) 건너뛰고 셈만 한다.
 *  끝냄은 그 사람의 바로 다음 영업일 글의 «직전 영업일 한 일» 로 맞추고(한 줄은 가장 닮은 할 일 하나에만), 맞지 않은 줄은 계획 밖에 한 일로 둔다.
 *  넘겨 온 날은 직전 영업일 스크럼(이번에 채울 것 · 이미 있던 것)의 안 끝낸 윗줄과 같은 일이면 단다.
 */
export function slackScrumRows(msgs: readonly SlackMsg[], existing: (member: string, day: string) => readonly Item[] | null, from: string, to: string, ref: (p: ScrumPost) => string):
  { rows: SlackRow[]; skipped: Array<{ member: string; day: string }>; unknown: number } {
  const posts = scrumPosts(msgs);
  const made = new Map<string, Item[]>(), rows: SlackRow[] = [], skipped: Array<{ member: string; day: string }> = [];
  const unknown = new Set(msgs.filter((m) => !m.member && scrumPostOf(m.text)).map((m) => m.slack_user ?? m.ts)).size;
  for (const p of posts) {
    if (p.day < from || p.day > to) continue;
    if (existing(p.member, p.day) !== null) { skipped.push({ member: p.member, day: p.day }); continue; }
    const plan: Item[] = p.today.map((x) => ({ t: x.t, l: x.l, d: x.d, c: null }));
    const extra: Item[] = [];
    //  끝냄 — 바로 다음 영업일 글만 이 날을 말한다(사이에 쓴 글이 없는 날을 건너뛰면 그 글의 «직전 영업일» 은 이 날이 아니다).
    const nx = posts.find((q) => q.member === p.member && q.day > p.day);
    if (nx && prevBusinessDay(nx.day) === p.day) {
      const used = new Set<number>();
      for (const x of nx.prev) {
        let best = -1, score = SIM;
        plan.forEach((it, i) => { if (used.has(i)) return; const s = simText(x.t, it.t); if (s >= score) { best = i; score = s; } });
        if (best >= 0) { used.add(best); plan[best].d = true; } else extra.push({ t: x.t, l: extra.length ? x.l : 0, d: false, c: null });
      }
    }
    //  넘겨 온 날 — 직전 영업일의 안 끝낸 윗줄(이번에 채운 줄이 먼저 · 없으면 이미 있던 줄).
    const pd = prevBusinessDay(p.day), before = made.get(`${p.member}|${pd}`) ?? existing(p.member, pd) ?? [];
    for (const it of plan) {
      if (it.l) continue;
      const hit = before.find((b) => !b.l && !b.d && simText(b.t, it.t) >= SIM);
      if (hit) it.c = hit.c || pd;
    }
    made.set(`${p.member}|${p.day}`, plan);
    const line = (x: Item): Line => ({ body: x.t, depth: x.l ? 1 : 0, ...(x.d ? { done: true } : {}), ...(x.c ? { first_day: x.c } : {}) });
    rows.push({ owner: { member: p.member }, day: p.day, plan: plan.map(line), extra: extra.map(line), ...(p.note ? { note_md: p.note } : {}), written_at: p.written_at, ref: ref(p) });
  }
  return { rows, skipped, unknown };
}

// ═══ 서버에만 있는 것 ═════════════════════════════════════════════════════════════════════════════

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
 *  글의 날 = 스레드를 연 글의 날 — 그날 스크럼 스레드에 다음 날 새벽 단 답도 그날 스크럼이다(capabilities/agile-slack collectMessages 와 같은 규칙).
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
