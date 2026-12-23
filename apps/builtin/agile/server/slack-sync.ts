// =====================================================================
// 슬랙 맞추기(#6081) — 슬랙 채널의 스크럼 글로 「애자일」 스크럼을 채우고 고친다. 슬랙(모바일)에만 스크럼을 쓰는 사람의 날이 앱에서 비지 않게,
//  에이전트의 리듬(정기 작업)이 날마다 부르는 것을 겨냥한다.
//  · 읽기: 슬랙을 부르지 않는다. 수집기가 자료(source: kind slack · raw = 슬랙 글 원본 — v6/mirror/mirror-source.ts)로 옮겨 둔 그 채널의 글을
//    부른 쪽이 볼 수 있는 만큼만(코어의 자료 공개범위 술어 sourceVisWhere 그대로) 읽는다. 끝냄을 맞추려고 기간 끝의 다음 영업일 글까지 읽는다.
//  · 셈: slack-messages.ts — 화면의 «슬랙에서 가져오기» 와 같은 셈(할 일 · 끝냄 · 계획 밖에 한 일 · 넘겨 온 날)에 끝낸 때(다음 영업일 글의 시각)와
//    원문 표시(«슬랙 #채널 · 스레드 … · 글 …»)를 더한다. 슬랙 사람은 구성원에 이어진 신원(슬랙 · 확정)으로 맞춘다.
//  · 적기: 옮겨 적기의 몸통(plan.ts putImportedScrum)을 그대로 탄다 — 주인이 이 앱에서 적었거나 손댄 날 · 다른 곳에서 옮겨 온 날은 건드리지 않고,
//    같은 채널에서 옮겨 온 날은 셈이 달라졌을 때만 갈아 끼운다(같으면 unchanged — 날마다 돌아도 줄이 다시 적히지 않는다).
//  · 누가: 관리자(사람 · 관리자가 시킨 대화 세션)와 에이전트의 실행(그 에이전트의 신원). 관리자가 아닌 사람은 못 한다 — 남의 스크럼을 그 사람의 것으로
//    적는 길이다(관리자가 아닌 사람이 대화에서 에이전트로 일해도 막는다). 옮겨 적기(plan_import)와 달리 에이전트를 받는 까닭: 적는 것이 그 사람이
//    슬랙에 직접 쓴 글뿐이고(에이전트가 지은 글이 아니다), 사람이 앱에서 적은 날은 무엇으로도 덮지 않는다.
// =====================================================================
import type { Def, Row, ToolMeta } from "../../../../src/v6/record/service.js";
import { addDays, prevBusinessDay } from "../shared/model.js";
import { day, fail, lively, missing, steeredBy } from "./lively.js";
import { putImportedScrum, isDay, todayOf, LINES_MAX, LINE_BODY_MAX, IMPORT_NOTE_MAX, type ScrumImportJob } from "./plan.js";
import { businessDaysBack, nextBusinessDay, slackMsgOfSource, slackRefPrefix, slackSyncPlan,
  type SlackSourceRow, type StoredScrum, type SyncDay, type SyncMsg } from "./slack-messages.js";

const W: ToolMeta = { kind: 'write', surfaces: ['mcp', 'web'] };
/** 한 번에 맞추는 날 — 한 달(화면의 «슬랙에서 가져오기» 가 한 번에 읽는 만큼). 기본은 오늘까지 열 영업일. */
const RANGE_MAX_DAYS = 31, DEFAULT_BIZ_DAYS = 10;
/** 한 번에 읽는 자료 행 — 넘으면 일부만 읽은 셈(끝냄 · 넘겨 온 날이 빠진 셈)으로 고치지 않게 거절한다(기간을 좁혀 나눠 맞춘다). */
const SOURCE_MAX = 5000;
const CHANNEL_RE = /^[CG][A-Z0-9]{6,}$/;
const NOTE_OWN = '주인이 이 앱에서 적었거나 손댄 스크럼이다 — 덮지 않는다', NOTE_OTHER = '다른 곳에서 옮겨 온 스크럼이다 — 덮지 않는다';

/** 옮겨 적기의 상한(줄 수 · 줄 길이 · 메모 길이)을 넘는 날 — 그 날만 건너뛴다(한 사람의 긴 글 때문에 나머지를 못 맞추지 않게). */
function tooBig(d: SyncDay): string | null {
  if (d.plan.length > LINES_MAX || d.extra.length > LINES_MAX) return `한 칸에 ${LINES_MAX}줄을 넘는다 — 건너뛴다`;
  if ([...d.plan, ...d.extra].some((l) => l.body.length > LINE_BODY_MAX)) return `${LINE_BODY_MAX.toLocaleString()}자를 넘는 줄이 있다 — 건너뛴다`;
  if ((d.note_md ?? '').length > IMPORT_NOTE_MAX) return `메모가 ${IMPORT_NOTE_MAX.toLocaleString()}자를 넘는다 — 건너뛴다`;
  return null;
}

export function registerSlackSync(def: Def): void {
  def('scrum_slack_sync', W, async (q, c, i) => {
    if (!c.admin && (!c.agent || steeredBy(c))) fail('forbidden', '슬랙 맞추기는 관리자 · 에이전트의 실행이 한다 — 남의 스크럼을 그 사람의 것으로 적는 길이다');
    const viewer = c.member ?? fail('forbidden', '구성원으로 부른 호출만 자료를 읽는다');
    const m = missing();
    m.req(typeof i.channel === 'string' && CHANNEL_RE.test(i.channel.trim()), 'channel', '슬랙 채널 id(C… · G…)');
    if (i.from !== undefined) m.req(isDay(i.from), 'from', 'YYYY-MM-DD');
    if (i.to !== undefined) m.req(isDay(i.to), 'to', 'YYYY-MM-DD');
    m.stop('슬랙 글로 스크럼을 맞추려면');
    const channel = String(i.channel).trim(), dry = !!i.dry_run;
    const to: string = i.to ?? await todayOf(c);
    const from: string = i.from ?? businessDaysBack(to, DEFAULT_BIZ_DAYS);
    if (to < from) fail('invalid', `from(${from}) 이 to(${to}) 보다 뒤다`);
    if (addDays(from, RANGE_MAX_DAYS) <= to) fail('invalid', `한 번에 ${RANGE_MAX_DAYS}일까지 맞춘다(${from} ~ ${to}) — 나눠서 부른다`);
    const tz = await lively.org.orgTimezone();
    const readTo = nextBusinessDay(to);

    //  읽기 — 시간대를 몰라도 그 날들을 다 품게 앞뒤로 14시간씩 넉넉히 읽고, 날은 글마다(스레드를 연 글의 날로) 다시 가른다.
    //   스레드에 늦게 단 답(읽은 끝 뒤에 쓴 것)도 그 스레드의 날 스크럼이다 — 읽은 글이 연 스레드의 답을 한 번 더 읽는다.
    const lo = new Date(Date.parse(`${from}T00:00:00Z`) - 14 * 3600e3).toISOString(), hi = new Date(Date.parse(`${addDays(readTo, 1)}T00:00:00Z`) + 14 * 3600e3).toISOString();
    const COLS = 's.id, s.external_id, s.parent_external_id, s.body_md, s.raw, s.fields';
    const p1: unknown[] = [`${channel}:`, lo, hi];
    const vis1 = await lively.sources.sourceVisWhere(viewer, p1);
    const top: Row[] = await q.all(`SELECT ${COLS} FROM source s
       WHERE s.external_system = 'slack' AND s.kind = 'slack' AND starts_with(s.external_id, $1) AND s.occurred_at >= $2::timestamptz AND s.occurred_at < $3::timestamptz AND ${vis1}
       ORDER BY s.occurred_at, s.id LIMIT ${SOURCE_MAX + 1}`, p1);
    const roots = top.filter((r) => !r.parent_external_id).map((r) => String(r.external_id));
    const p2: unknown[] = [roots, hi];
    const vis2 = await lively.sources.sourceVisWhere(viewer, p2);
    const late: Row[] = roots.length ? await q.all(`SELECT ${COLS} FROM source s
       WHERE s.external_system = 'slack' AND s.kind = 'slack' AND s.parent_external_id = ANY($1::text[]) AND s.occurred_at >= $2::timestamptz AND ${vis2}
       ORDER BY s.occurred_at, s.id LIMIT ${SOURCE_MAX + 1}`, p2) : [];
    if (top.length > SOURCE_MAX || late.length > SOURCE_MAX) fail('invalid', `${from} ~ ${to} 의 슬랙 글이 ${SOURCE_MAX.toLocaleString()}건을 넘는다 — 기간을 좁혀 나눠 맞춘다`);
    const msgs: SyncMsg[] = [], seen = new Set<string>();
    let name = channel;
    for (const r of [...top, ...late]) {
      const cn = typeof r.fields?.container_name === 'string' ? r.fields.container_name.replace(/^#/, '').trim() : '';
      if (cn) name = cn;   // 채널 이름은 가장 나중 글의 것(이름을 바꿨으면 지금 이름)
      const x = slackMsgOfSource(r as SlackSourceRow, channel, tz);
      if (!x || x.day < from || x.day > readTo || seen.has(x.ts)) continue;
      seen.add(x.ts);
      msgs.push(x);
    }

    //  슬랙 사람 → 구성원(신원 · 확정 · 사람). 못 맞춘 사람의 글은 적지 않고 unknown_slack_users 로 돌려준다.
    const users = [...new Set(msgs.map((x) => x.slack_user))];
    const ids = users.length ? await q.all(`SELECT DISTINCT pi.external_id, om.id FROM person_identity pi JOIN org_member om ON om.id = pi.person_id
       WHERE pi.system = 'slack' AND pi.state = 'confirmed' AND om.state = 'active' AND om.kind = 'human' AND pi.external_id = ANY($1::text[])`, [users]) : [];
    const memberOf = new Map<string, string>(ids.map((r: Row): [string, string] => [String(r.external_id), String(r.id)]));
    for (const x of msgs) x.member = memberOf.get(x.slack_user) ?? null;

    //  이미 적힌 날 — 직전 영업일까지(첫날의 «넘겨 온 날» 을 센다). 어디서 옮겨 왔나로 셀 날 · 건너뛸 날을 가른다(slackSyncPlan).
    const members = [...new Set(memberOf.values())];
    const entries = members.length ? await q.all(`SELECT id, owner, day, imported_from FROM scrum_entry WHERE owner = ANY($1::text[]) AND day BETWEEN $2::date AND $3::date`,
      [members, prevBusinessDay(from), to]) : [];
    const lines = entries.length ? await q.all(`SELECT entry_id, body, depth, done, first_day FROM scrum_line WHERE section = 'plan' AND entry_id = ANY($1::bigint[]) ORDER BY entry_id, seq, id`,
      [entries.map((e: Row) => Number(e.id))]) : [];
    const stored: StoredScrum[] = entries.map((e: Row) => ({ owner: String(e.owner), day: String(day(e.day)), imported_from: e.imported_from ?? null,
      plan: lines.filter((l: Row) => Number(l.entry_id) === Number(e.id)).map((l: Row) => ({ body: String(l.body), depth: Number(l.depth), done: !!l.done, first_day: day(l.first_day) })) }));

    const plan = slackSyncPlan(msgs, stored, from, to, name);
    const prefix = slackRefPrefix(name);
    const skipped: Row[] = plan.skipped.map((s) => ({ ...s, note: s.why === 'own' ? NOTE_OWN : NOTE_OTHER }));
    const jobs: ScrumImportJob[] = [];
    for (const d of plan.days) {
      const big = tooBig(d);
      if (big) skipped.push({ owner: d.owner, day: d.day, why: 'too_long', note: big });
      else jobs.push({ owner: d.owner, x: d });
    }
    //  적기 — 잠근 뒤 그 날을 다시 읽어 가른다(셈과 적기 사이에 주인이 적었으면 그 날은 주인의 것이다).
    const w = await putImportedScrum(q, c, jobs, { source: `슬랙 #${name}`, dry, keepSame: true,
      holdImported: (src) => (src.startsWith(prefix) ? null : { why: 'other_source', note: NOTE_OTHER }) });
    return {
      dry_run: dry, channel, channel_name: name, window: { from, to, read_to: readTo, tz },
      created: w.created, replaced: w.replaced, unchanged: w.unchanged,
      skipped: [...skipped, ...w.skipped].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : String(a.owner).localeCompare(String(b.owner)))),
      unknown_slack_users: plan.unknown_users, messages: msgs.length,
      ...(dry ? { note: '세어 보기만 했다 — 아무것도 적지 않았다(dry_run)' } : {}),
    };
  });
}
