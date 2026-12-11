// 「애자일」 스크럼 — 슬랙에서 가져오기(#5918). 슬랙 채널의 스크럼 글을 **부른 사람의 슬랙 자격으로** 읽어 그대로 돌려준다.
//  읽기만 한다 — 글을 줄로 나누고 끝냄 · 넘겨 온 날 · 계획 밖에 한 일을 맞추는 것은 화면(web/lib/agile-model.ts slackScrumRows)이,
//  적는 것은 옮겨 적기(plan_import · replace 없이 — 이미 적힌 날은 서버가 건너뛴다)가 한다. 슬랙을 부르는 동안 기록의 트랜잭션을 쥐지 않으려고 기록 도구 밖에 둔다.
//  슬랙은 조직 도구(slack_read_channel · slack_read_thread · slack_search_channels)를 그대로 탄다 — 그 사람의 슬랙 연결 · 채널별 열람 설정(#1226)이 똑같이 걸린다.
import { z } from "zod";
import type { Capability } from "./types.js";
import type { LivelyUser } from "../context.js";
import { HttpError } from "./rest-util.js";
import { agentRecordEnabled } from "../v6/record/enabled.js";
import { orgTimezone } from "../org/timezone.js";
import { getTool } from "../org/store/tools.js";
import { runHttpProxyTool } from "../mcp/dynamic-tools.js";
import { itemsPool } from "../db/client.js";

/** 한 번에 읽는 날 — 한 주와 그 다음 영업일(끝냄을 맞추려면 다음 글의 «직전 영업일 한 일» 이 있어야 한다)을 넉넉히 품는다. */
const RANGE_MAX_DAYS = 31;
const HISTORY_PAGES = 5, THREAD_PAGES = 3;

const isDay = (x: unknown): x is string => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) && new Date(`${x}T00:00:00Z`).toISOString().slice(0, 10) === x;
const addDays = (d: string, n: number): string => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SlackBody = Record<string, any>;
export interface SlackScrumMessage { ts: string; day: string; written_at: string; slack_user: string; member: string | null; text: string; in_thread: boolean }

/** 슬랙 글의 시각(ts) → 그 워크스페이스 시간대의 날. */
export function dayOfTs(ts: string, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Number(ts) * 1000));
}
/** 사람이 쓴 글인가 — 봇 · 앱(리마인더 · 라온 같은 에이전트) · 입장 알림 같은 것은 스크럼이 아니다. */
export function isPersonMessage(m: SlackBody): boolean {
  return !!m && typeof m.user === "string" && !m.bot_id && !m.app_id && (!m.subtype || m.subtype === "thread_broadcast") && typeof m.text === "string" && !!m.text.trim();
}
/**
 * 채널의 글과 스레드 답글 → 사람이 쓴 글. 답글의 날은 **스레드를 연 글의 날**이다 — 그날 스크럼 스레드(«10:30까지 스크럼을 적어주세요»)에 늦게 단 답도 그날 스크럼이다.
 *  스레드 답을 채널에도 함께 보낸 글(thread_broadcast)은 채널 목록과 스레드 답 목록 양쪽에 온다 — 그 스레드를 읽었으면 스레드 쪽에서 스레드의 날로 한 번만 센다.
 *  스레드를 연 글은 스레드 답 목록 맨 앞에도 오므로 거기서는 뺀다. 날이 [from, to] 밖이면 뺀다.
 */
export function collectMessages(top: SlackBody[], threads: ReadonlyMap<string, SlackBody[]>, tz: string, from: string, to: string): Array<Omit<SlackScrumMessage, "member">> {
  const out: Array<Omit<SlackScrumMessage, "member">> = [];
  const add = (m: SlackBody, day: string, inThread: boolean): void => {
    if (!isPersonMessage(m) || day < from || day > to) return;
    out.push({ ts: m.ts, day, written_at: new Date(Number(m.ts) * 1000).toISOString(), slack_user: m.user, text: m.text, in_thread: inThread });
  };
  for (const p of top) {
    if (p.thread_ts && p.thread_ts !== p.ts && threads.has(p.thread_ts)) continue;   // 함께 보낸 답 — 스레드 쪽에서 센다
    const day = dayOfTs(p.ts, tz);
    add(p, day, false);
    for (const r of threads.get(p.ts) ?? []) if (r.ts !== p.ts) add(r, day, true);
  }
  return out.sort((a, b) => Number(a.ts) - Number(b.ts));
}

const slackReadInput = {
  channel: z.string().optional().describe("슬랙 채널 id(C…) — 없으면 고를 수 있는 채널 목록만 돌려준다"),
  from: z.string().optional().describe("YYYY-MM-DD — 이 날부터(워크스페이스 시간대)"),
  to: z.string().optional().describe(`YYYY-MM-DD — 이 날까지(${RANGE_MAX_DAYS}일까지)`),
};
type SlackReadInput = { channel?: string; from?: string; to?: string };

async function slack(toolName: string, args: Record<string, unknown>, user: LivelyUser): Promise<SlackBody> {
  const tool = await getTool(toolName);
  if (!tool || !tool.enabled) throw new HttpError(409, `슬랙 도구(${toolName})가 없거나 꺼져 있습니다 — 관리 ▸ 외부 서비스 관리 ▸ Slack 에서 슬랙을 연결하세요`);
  let r;
  try { r = await runHttpProxyTool(tool, args, user.userId); }
  catch (e) { throw new HttpError(409, (e as Error).message || "슬랙을 읽지 못했습니다"); }
  let body: SlackBody;
  try { body = JSON.parse(r.body) as SlackBody; }
  catch { throw new HttpError(502, r.body?.startsWith("[") ? r.body.slice(0, 300) : "슬랙 응답을 읽지 못했습니다"); }
  if (!r.ok) throw new HttpError(502, `슬랙이 거절했습니다: ${String(body?.error ?? r.status)}`);
  return body;
}

const scrumSlackRead: Capability = {
  name: "scrum_slack_read",
  title: "스크럼 — 슬랙 글 읽기",
  description: "「애자일」 스크럼의 «슬랙에서 가져오기» 가 부른다. 부른 사람의 슬랙 자격 · 채널별 열람 설정으로 그 채널의 글과 스레드 답글 가운데 사람이 쓴 것을 [from, to] 만큼 돌려준다(답글의 날 = 스레드를 연 글의 날). "
    + "슬랙 사람은 구성원에 이어진 신원(슬랙 · 확정)으로 맞춘다. 읽기만 한다 — 적는 것은 plan_import. channel 이 없으면 채널 목록만 돌려준다.",
  scope: "memory",
  mutates: false,
  input: slackReadInput,
  gate: async () => { if (!(await agentRecordEnabled())) throw new HttpError(404, "이 워크스페이스에는 에이전트 기록이 켜져 있지 않습니다", { body: { code: "not_enabled" } }); },
  expose: { mcp: false, rest: [{ method: "GET", paths: ["/api/ui/record/scrum/slack"], parse: (req) => ({ channel: req.query.channel, from: req.query.from, to: req.query.to }) }] },
  handler: async (input: SlackReadInput, user: LivelyUser) => {
    if (!(await agentRecordEnabled())) throw new HttpError(404, "이 워크스페이스에는 에이전트 기록이 켜져 있지 않습니다", { body: { code: "not_enabled" } });
    const channel = typeof input?.channel === "string" ? input.channel.trim() : "";
    if (!channel) {
      const b = await slack("slack_search_channels", { types: "public_channel,private_channel", limit: 1000 }, user);
      const channels = ((b.channels ?? []) as SlackBody[]).filter((c) => !c.is_archived && c.is_member !== false)
        .map((c) => ({ id: String(c.id), name: String(c.name_normalized ?? c.name ?? c.id) }))
        .sort((a, b2) => a.name.localeCompare(b2.name));
      return { channels };
    }
    if (!/^[CG][A-Z0-9]{6,}$/.test(channel)) throw new HttpError(400, "channel 은 슬랙 채널 id(C…) 형식이어야 합니다");
    const { from, to } = input;
    if (!isDay(from) || !isDay(to) || to < from) throw new HttpError(400, "from · to 는 YYYY-MM-DD 이고 from ≤ to 여야 합니다");
    if (addDays(from, RANGE_MAX_DAYS) <= to) throw new HttpError(400, `한 번에 ${RANGE_MAX_DAYS}일까지 읽습니다`);
    const tz = await orgTimezone();
    //  시간대를 몰라도 그 날들을 다 품게 앞뒤로 14시간씩 넉넉히 읽고, 날은 글마다 시간대로 다시 가른다.
    const oldest = String(Date.parse(`${from}T00:00:00Z`) / 1000 - 14 * 3600), latest = String(Date.parse(`${addDays(to, 1)}T00:00:00Z`) / 1000 + 14 * 3600);
    const top: SlackBody[] = [];
    let cursor = "", truncated = false;
    for (let page = 0; ; page++) {
      if (page === HISTORY_PAGES) { truncated = true; break; }
      const b = await slack("slack_read_channel", { channel, oldest, latest, limit: 200, ...(cursor ? { cursor } : {}) }, user);
      top.push(...((b.messages ?? []) as SlackBody[]));
      cursor = String(b.response_metadata?.next_cursor ?? "");
      if (!b.has_more || !cursor) break;
    }
    const threads = new Map<string, SlackBody[]>();
    for (const p of top) {
      if (!(Number(p.reply_count) > 0) || dayOfTs(p.ts, tz) < from || dayOfTs(p.ts, tz) > to) continue;
      const replies: SlackBody[] = [];
      let tc = "";
      for (let page = 0; ; page++) {
        if (page === THREAD_PAGES) { truncated = true; break; }
        const b = await slack("slack_read_thread", { channel, ts: p.ts, limit: 200, ...(tc ? { cursor: tc } : {}) }, user);
        replies.push(...((b.messages ?? []) as SlackBody[]));
        tc = String(b.response_metadata?.next_cursor ?? "");
        if (!b.has_more || !tc) break;
      }
      threads.set(p.ts, replies);
    }
    const msgs = collectMessages(top, threads, tz, from, to);
    const users = [...new Set(msgs.map((m) => m.slack_user))];
    const rows = users.length
      ? (await itemsPool.query(
        `SELECT DISTINCT pi.external_id, om.id FROM person_identity pi JOIN org_member om ON om.id = pi.person_id
          WHERE pi.system = 'slack' AND pi.state = 'confirmed' AND om.state = 'active' AND pi.external_id = ANY($1::text[])`, [users])).rows as Array<{ external_id: string; id: string }>
      : [];
    const byUser = new Map(rows.map((r) => [r.external_id, r.id]));
    const messages: SlackScrumMessage[] = msgs.map((m) => ({ ...m, member: byUser.get(m.slack_user) ?? null }));
    return { channel, from, to, tz, truncated, messages, unknown_users: users.filter((u) => !byUser.has(u)) };
  },
};

export const agileSlackCapabilities: Capability[] = [scrumSlackRead];
