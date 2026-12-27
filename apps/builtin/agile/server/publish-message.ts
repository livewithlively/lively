import { createHash } from 'node:crypto';

export interface PublishConfig { computer: string; vault_item: string | null; channel: string }
export interface PublishLine { body: string; depth: number; done?: boolean }
export interface PublishEntry { day: string; plan: PublishLine[]; extra: PublishLine[]; note_md?: string | null }
export interface ReminderRow { external_id: string; external_url?: string | null; body_md?: string | null; raw?: unknown; fields?: Record<string, unknown> | null }
export interface ReminderTarget { channel: string; ts: string; team: string | null; url: string }
export interface ScrumMessage { html: string; text: string; editor_text: string; hash: string }
export class ScrumPublishError extends Error {
  constructor(public code: string, message: string) { super(message); }
}
export const slackUserId = (s: unknown): s is string => typeof s === 'string' && /^[UW][A-Z0-9]{6,}$/.test(s);
export const slackChannelId = (s: unknown): s is string => typeof s === 'string' && /^[CG][A-Z0-9]{6,}$/.test(s);
export const slackTs = (s: unknown): s is string => typeof s === 'string' && /^\d{9,11}\.\d{1,6}$/.test(s);
export function dayInZone(value: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(value);
  const part = (key: string) => parts.find(p => p.type === key)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}
export function previousBusinessDay(day: string): string {
  const d = new Date(day + 'T00:00:00Z');
  do { d.setUTCDate(d.getUTCDate() - 1); } while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return d.toISOString().slice(0, 10);
}
export function checkPublishDay(day: string, now: Date, tz: string): void {
  if (day !== dayInZone(now, tz)) throw new ScrumPublishError('not_today', '오늘 스크럼만 슬랙에 올릴 수 있습니다.');
  const weekday = new Date(day + 'T00:00:00Z').getUTCDay();
  if (weekday === 0 || weekday === 6) throw new ScrumPublishError('not_business_day', '스크럼은 영업일에 올릴 수 있습니다.');
}
const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
export function scrumMessage(previous: PublishEntry | undefined, current: PublishEntry | undefined): ScrumMessage {
  if (!current?.plan.some(l => l.body.trim())) throw new ScrumPublishError('empty_scrum', '오늘 할 일을 적은 뒤 슬랙에 올려 주세요.');
  const done = [...(previous?.plan ?? []).filter(l => l.done && !l.depth), ...(previous?.extra ?? []).filter(l => !l.depth)];
  const sections: Array<[string, PublishLine[]]> = [['직전 영업일 한 일', done], ['오늘 할 일', current.plan]];
  const text: string[] = [], html: string[] = [], editor: string[] = [];
  for (const [title, lines] of sections) {
    const rows = lines.filter(l => l.body.trim());
    text.push([title, ...(rows.length ? rows.map(l => (l.depth ? '    ◦ ' : '• ') + l.body) : ['• (없음)'])].join('\n'));
    editor.push([title, ...(rows.length ? rows.map(l => l.body) : ['(없음)'])].join('\n'));
    const groups: Array<{ body: string; subs: string[] }> = [];
    for (const line of rows) {
      if (line.depth && groups.length) groups[groups.length - 1].subs.push(line.body);
      else groups.push({ body: line.body, subs: [] });
    }
    const list = groups.length ? groups.map(g => `<li>${esc(g.body)}</li>${g.subs.map(s => `<li class="ql-indent-1">${esc(s)}</li>`).join('')}`).join('') : '<li>(없음)</li>';
    html.push(`<div><b>${esc(title)}</b></div><ul>${list}</ul>`);
  }
  const note = String(current.note_md ?? '').trim();
  if (note) { text.push('메모\n' + note); editor.push('메모\n' + note); html.push(`<div><b>메모</b></div><div>${esc(note).replace(/\n/g, '<br>')}</div>`); }
  const plain = text.join('\n\n');
  if (plain.length > 35000) throw new ScrumPublishError('too_long', '스크럼이 너무 길어 슬랙에 올릴 수 없습니다. 내용을 줄여 주세요.');
  return { text: plain, html: '<meta charset="utf-8">' + html.join('<div>&nbsp;</div>'), editor_text: editor.join('\n\n'), hash: createHash('sha256').update(plain).digest('hex') };
}
function object(raw: unknown): Record<string, unknown> {
  try { const value = typeof raw === 'string' ? JSON.parse(raw) : raw; return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}; } catch { return {}; }
}
const messageOf = (row: ReminderRow): Record<string, unknown> => { const envelope = object(row.raw); return object(envelope.raw ?? envelope); };
/** 댓글로 스크럼을 받는 리마인더인가 — 봇이 올린 «10:30까지 스크럼을 적어 주세요» 글. 올릴 글을 고를 때와 게시 단추를 보일지 정할 때 함께 쓴다. */
export function isScrumReminder(row: ReminderRow): boolean {
  const raw = messageOf(row), text = String(raw.text ?? row.body_md ?? '');
  return !!(row.fields?.bot_id || raw.bot_id) && text.includes('스크럼') && /10\s*:\s*30/.test(text);
}
export function reminderTarget(rows: ReminderRow[], channel: string, day: string, tz: string): ReminderTarget {
  const matches = new Map<string, ReminderTarget>();
  for (const row of rows) {
    const fields = row.fields ?? {}, raw = messageOf(row);
    const ts = fields.ts ?? raw.ts ?? row.external_id.split(':').at(-1);
    if (!slackTs(ts) || !row.external_id.startsWith(channel + ':') || dayInZone(new Date(Number(ts) * 1000), tz) !== day) continue;
    if (!isScrumReminder(row)) continue;
    const teamValue = raw.team ?? raw.team_id, team = typeof teamValue === 'string' && /^T[A-Z0-9]{6,}$/.test(teamValue) ? teamValue : null;
    let url: URL;
    try { url = new URL(String(row.external_url)); } catch { continue; }
    if (url.protocol !== 'https:' || !(url.hostname === 'slack.com' || url.hostname.endsWith('.slack.com')) || url.username || url.password || (url.port && url.port !== '443')) continue;
    if (!url.pathname.includes('/archives/' + channel + '/p' + ts.replace('.', ''))) continue;
    url.searchParams.set('thread_ts', ts); url.searchParams.set('cid', channel);
    matches.set(ts, { channel, ts, team, url: url.toString() });
  }
  if (!matches.size) throw new ScrumPublishError('reminder_missing', '오늘 #애자일 스크럼 리마인더를 찾지 못했습니다. 잠시 뒤 다시 확인해 주세요.');
  if (matches.size > 1) throw new ScrumPublishError('reminder_ambiguous', '오늘 스크럼 리마인더가 여러 개입니다. 슬랙에서 올릴 글을 먼저 확인해 주세요.');
  return [...matches.values()][0];
}

/** The browser's ten-second preparation lease must expire before a retry is unlocked. */
export function assertSlackRetrySafe(retryAfter: string | undefined, now = Date.now()): void {
  if (!retryAfter || !Number.isFinite(Date.parse(retryAfter)) || now < Date.parse(retryAfter)) throw new ScrumPublishError('send_pending', '직전 전송이 끝나는 것을 확인하고 있습니다. 12초 뒤 다시 선택해 주세요.');
}
