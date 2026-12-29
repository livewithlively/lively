import { z } from 'zod';
import type { Capability, CapabilityCtx } from '../../../../src/capabilities/types.js';
import type { LivelyUser } from '../../../../src/context.js';
import { lively } from './lively.js';
import { scrumMessage, reminderTarget, isScrumReminder, checkPublishDay, previousBusinessDay, ScrumPublishError, type PublishConfig, type PublishEntry, type ReminderRow, type ScrumMessage } from './publish-message.js';
import { runSlackScrumPost, type SlackPageReply } from './publish-run.js';
import { resolveScrumSlackPost, beginScrumSlackPost, saveScrumSlackConfig, scrumSlackPreference, updateScrumSlackPost } from './publish-state.js';
import { slackScrumPageSource, type SlackPageInput } from './slack-page.js';

type ObjectValue = Record<string, unknown>;
const obj = (v: unknown): ObjectValue => v && typeof v === 'object' && !Array.isArray(v) ? v as ObjectValue : {};
const configInput = { computer: z.string().trim().min(1).max(100), vault_item: z.string().max(200).nullable().optional(), channel: z.string().regex(/^[CG][A-Z0-9]{6,}$/) };
const postInput = { day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), dry_run: z.boolean().optional() };
interface VaultChoice { id: string; title: string; ai: string; hosts: string[]; on_computers?: Array<{ computer: string; connected: boolean }> }
/** 암호 관리 앱의 도구를 이 사람의 이름으로 부른다. */
async function useVault(tool: 'vault_list' | 'browser_fill_secret', input: ObjectValue, user: LivelyUser): Promise<unknown> {
  const cap = await lively.tools.named(tool);
  if (!cap) throw lively.error(404, '암호 관리 앱이 이 게이트웨이에 없습니다.');
  return cap.handler(input, user);
}
export function assertScrumSlackAccess(user: LivelyUser, write = false): void {
  if (!user.userId || lively.isAppPrincipal(user) || user.toolCeiling) throw lively.error(403, '본인 계정으로만 슬랙에 올릴 수 있습니다.');
  if (!lively.permits(user, 'memory', { perm: 'session', level: write ? 'write' : 'read' }) || !lively.permits(user, 'memory', { perm: 'content', level: 'read' })) throw lively.error(403, '스크럼 읽기와 브라우저 사용 권한이 필요합니다.');
}
async function active(user: LivelyUser, write = false): Promise<void> {
  assertScrumSlackAccess(user, write);
  if (!(await lively.agileEnabled())) throw lively.error(404, '애자일 앱을 사용할 수 없습니다.');
  const r = await lively.db.query("SELECT id FROM org_member WHERE id=$1 AND state='active' AND kind='human'", [user.userId]);
  if (!r.rows.length) throw lively.error(403, '활성화된 본인 계정이 필요합니다.');
}
async function ids(user: LivelyUser): Promise<string[]> {
  const r = await lively.db.query("SELECT DISTINCT external_id FROM person_identity WHERE person_id=$1 AND system='slack' AND state='confirmed'", [user.userId]);
  const out = r.rows.map(r => String(r.external_id)).filter(id => /^[UW][A-Z0-9]{6,}$/.test(id));
  if (!out.length) throw new ScrumPublishError('identity_missing', '본인의 Slack 계정 연결을 먼저 확인해 주세요.');
  return out;
}
async function vaultChoices(user: LivelyUser): Promise<VaultChoice[]> {
  const out = obj(await useVault('vault_list', {}, user));
  const items = Array.isArray(out.items) ? out.items.map(obj) : [];
  return items.filter(i => Array.isArray(i.hosts) && i.hosts.some(h => /(^|\.)slack\.com$/i.test(String(h).replace(/^\./, ''))))
    .map(i => ({ id: String(i.id), title: String(i.title), ai: String(i.ai), hosts: i.hosts as string[], ...(Array.isArray(i.on_computers) ? { on_computers: i.on_computers as VaultChoice['on_computers'] } : {}) }));
}
function computers(user: LivelyUser) {
  const out = new Map<string, { id: string; name: string; node: string | null; connected: boolean }>();
  for (const h of lively.browser.computers(user.userId)) {
    const old = out.get(h.computer);
    out.set(h.computer, { id: h.computer, name: h.name, node: h.node, connected: !!old?.connected || !h.silent });
  }
  return [...out.values()];
}
async function channels(user: LivelyUser) {
  const args: unknown[] = [], visible = await lively.sources.sourceVisWhere(user.userId, args);
  const r = await lively.db.query(`SELECT external_id, fields FROM source s WHERE s.external_system='slack' AND s.kind='slack' AND ${visible} ORDER BY s.occurred_at DESC LIMIT 1000`, args);
  const out = new Map<string, { id: string; name: string }>();
  for (const row of r.rows) {
    const id = String(row.external_id).split(':')[0], name = String(obj(row.fields).container_name ?? '').replace(/^#/, '');
    if (/^[CG][A-Z0-9]{6,}$/.test(id) && name && !out.has(id)) out.set(id, { id, name });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}
async function targetFor(user: LivelyUser, channel: string, day: string, tz: string) {
  const lo = new Date(Date.parse(day + 'T00:00:00Z') - 14 * 3600e3).toISOString();
  const hi = new Date(Date.parse(day + 'T00:00:00Z') + 38 * 3600e3).toISOString();
  const args: unknown[] = [channel + ':', lo, hi], visible = await lively.sources.sourceVisWhere(user.userId, args);
  const r = await lively.db.query(`SELECT external_id, external_url, body_md, raw, fields FROM source s WHERE s.external_system='slack' AND s.kind='slack' AND s.parent_external_id IS NULL AND starts_with(s.external_id,$1) AND s.occurred_at >= $2::timestamptz AND s.occurred_at < $3::timestamptz AND ${visible} ORDER BY s.occurred_at DESC LIMIT 200`, args);
  return reminderTarget(r.rows as ReminderRow[], channel, day, tz);
}
/** 이 사람이 보는 채널에 최근 스크럼 리마인더가 올라왔나. 없으면 댓글을 달 글이 없어 화면이 게시 단추를 내지 않는다 — 리마인더를 쓰지 않는 워크스페이스가 대부분이다(#6805). */
async function hasReminder(user: LivelyUser): Promise<boolean> {
  const args: unknown[] = [], visible = await lively.sources.sourceVisWhere(user.userId, args);
  const r = await lively.db.query(`SELECT external_id, external_url, body_md, raw, fields FROM source s WHERE s.external_system='slack' AND s.kind='slack' AND s.parent_external_id IS NULL AND s.occurred_at > now() - interval '14 days' AND s.body_md LIKE '%스크럼%' AND ${visible} ORDER BY s.occurred_at DESC LIMIT 100`, args);
  return (r.rows as ReminderRow[]).some(isScrumReminder);
}
async function currentMessage(user: LivelyUser, day: string) {
  const prev = previousBusinessDay(day);
  const data = await lively.record.call('scrum_get', { surface: 'web', member: user.userId, admin: false }, { from: prev, to: day, owner: user.userId }) as { entries: PublishEntry[] };
  return scrumMessage(data.entries.find(e => e.day === prev), data.entries.find(e => e.day === day));
}
async function sendBrowser(user: LivelyUser, config: PublishConfig, op: string, args: ObjectValue, wait = 12_000): Promise<ObjectValue> {
  const r = await lively.browser.send(user.userId, { op, session: null, args, computer: config.computer }, wait);
  if (r.host.computer !== config.computer) throw new Error('wrong_computer');
  return obj(r.result);
}
function fieldRef(tree: string, pattern: RegExp, role = 'textbox'): string | null {
  for (const line of tree.split('\n')) if (line.includes(role) && pattern.test(line)) { const m = /\[([a-z]\d+)\]/i.exec(line); if (m) return m[1]; }
  return null;
}
async function login(user: LivelyUser, config: PublishConfig, tab: string, item: string): Promise<boolean> {
  const read = () => sendBrowser(user, config, 'read', { tab, filter: 'interactive', max_nodes: 150 });
  let view = await read(), tree = String(view.tree ?? '');
  const email = fieldRef(tree, /email|이메일|아이디/i);
  if (email) await useVault('browser_fill_secret', { item, field: 'username', ref: email, tab, computer: config.computer }, user);
  view = await read(); tree = String(view.tree ?? '');
  let password = fieldRef(tree, /password|비밀번호|암호/i);
  if (!password) {
    const usePassword = fieldRef(tree, /sign in with.*password|비밀번호로.*로그인/i, 'link') ?? fieldRef(tree, /sign in with.*password|비밀번호로.*로그인/i, 'button');
    if (usePassword) { await sendBrowser(user, config, 'act', { action: 'click', ref: usePassword, tab }); await new Promise(r => setTimeout(r, 400)); view = await read(); tree = String(view.tree ?? ''); password = fieldRef(tree, /password|비밀번호|암호/i); }
  }
  if (!password) return false;
  await useVault('browser_fill_secret', { item, field: 'password', ref: password, tab, computer: config.computer }, user);
  view = await read(); tree = String(view.tree ?? '');
  const submit = fieldRef(tree, /"(?:Sign in|Log in|로그인|계속)"/i, 'button');
  if (!submit) return false;
  await sendBrowser(user, config, 'act', { action: 'click', ref: submit, tab });
  for (let i = 0; i < 10; i++) { await new Promise(r => setTimeout(r, 500)); const status = await read(); if (String(status.url).startsWith('https://app.slack.com/client/')) return true; }
  return false;
}
async function execute(user: LivelyUser, config: PublishConfig, day: string, operation: string, existingTab: string | undefined, dryRun: boolean, message: ScrumMessage): Promise<void> {
  let mayHaveSent = false;
  try {
    const tz = await lively.org.orgTimezone(), users = await ids(user), target = await targetFor(user, config.channel, day, tz);
    const knownClients = new Set<string>();
    const result = await runSlackScrumPost({ users, target, message, operation, tab: existingTab, vault_item: config.vault_item, dry_run: dryRun }, {
      active: async () => { await active(user, true); checkPublishDay(day, new Date(), tz); },
      now: Date.now, wait: ms => new Promise(r => setTimeout(r, ms)),
      open: async (url, prior) => {
        if (prior) {
          const list = await sendBrowser(user, config, 'tabs', { action: 'list' });
          const old = (Array.isArray(list.tabs) ? list.tabs.map(obj) : []).find(t => t.tab === prior && /^https:\/\/[^/]*slack\.com\//.test(String(t.url)));
          if (old) { await sendBrowser(user, config, 'navigate', { tab: prior, url, timeout_ms: 20_000 }, 24_000); return prior; }
        }
        const made = await sendBrowser(user, config, 'tabs', { action: 'new', url }, 24_000);
        const tab = (Array.isArray(made.tabs) ? made.tabs.map(obj) : []).find(t => t.current)?.tab;
        if (typeof tab !== 'string') throw new Error('tab_missing');
        return tab;
      },
      page: async (tab, input: SlackPageInput): Promise<SlackPageReply> => {
        if (!knownClients.has(tab)) {
          const view = await sendBrowser(user, config, 'read', { tab, filter: 'interactive', max_nodes: 100 });
          const url = String(view.url ?? ''), tree = String(view.tree ?? '');
          if (fieldRef(tree, /email|이메일|password|비밀번호/i) || /\/(signin|login)(?:[/?#]|$)/i.test(url)) return { code: 'needs_login' };
          if (!url.startsWith('https://app.slack.com/client/')) return { code: 'loading' };
        }
        const out = await sendBrowser(user, config, 'eval', { tab, code: slackScrumPageSource(input) });
        const result = obj(out.value);
        if (typeof result.code !== 'string') throw new Error('invalid_reply');
        if (result.code !== 'needs_login') knownClients.add(tab);
        return result as unknown as SlackPageReply;
      },
      login: async (tab, item) => { const ok = await login(user, config, tab, item); knownClients.delete(tab); return ok; },
      phase: async (phase, tab) => { await updateScrumSlackPost(user.userId, operation, { phase, tab, url: target.url, ...(phase === 'sending' ? { retry_after: new Date(Date.now() + 12_000).toISOString() } : {}) }); if (phase === 'sending') mayHaveSent = true; },
    });
    mayHaveSent = result.status === 'sent' || result.status === 'unknown';
    await updateScrumSlackPost(user.userId, operation, { status: result.status, code: result.code, message: result.message, message_ts: result.message_ts, tab: result.keep_tab ? result.tab : undefined, url: target.url });
    if (result.tab && !result.keep_tab) await sendBrowser(user, config, 'tabs', { action: 'close', tab: result.tab }).catch(() => {});
  } catch (error) {
    const code = error instanceof ScrumPublishError ? error.code : 'connection_failed';
    const message = error instanceof ScrumPublishError ? error.message : '선택한 기기의 응답을 확인하지 못했습니다. 앱을 켜고 다시 눌러 주세요.';
    await updateScrumSlackPost(user.userId, operation, { status: mayHaveSent ? 'unknown' : 'failed', code, message: mayHaveSent ? '게시 결과를 저장하지 못했습니다. 중복해서 보내지 않았으니 Slack에서 확인해 주세요.' : message }).catch(() => {});
    lively.log.warn('스크럼 Slack 게시를 끝내지 못함', { code, operation });
  }
}
async function mapped<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) { if (e instanceof ScrumPublishError) throw lively.error(409, e.message, { code: e.code }); throw e; }
}
function checkedConfig(value: unknown): PublishConfig { const r = z.object(configInput).strict().safeParse(value); if (!r.success) throw new ScrumPublishError('not_configured', '슬랙 설정에서 계정과 기기를 먼저 연결해 주세요.'); return { ...r.data, vault_item: r.data.vault_item || null }; }
const base = { scope: 'memory' as const, gate: async () => { if (!(await lively.agileEnabled())) throw lively.error(404, '애자일 앱을 사용할 수 없습니다.'); } };
const getSettings: Capability = {
  ...base, name: 'agile_slack_publish_settings', title: '내 Slack 게시 설정', description: '내 스크럼 Slack 게시 설정과 기기를 본다.', mutates: false, input: {}, expose: { mcp: false, rest: [{ method: 'GET', paths: ['/api/ui/record/scrum/slack/publish'], parse: () => ({}) }] },
  handler: async (_input: unknown, user: LivelyUser) => mapped(async () => {
    await active(user);
    const [pref, logins, rooms, users, reminder] = await Promise.all([scrumSlackPreference(user.userId), vaultChoices(user).catch(() => []), channels(user), ids(user).catch(() => []), hasReminder(user).catch(() => false)]);
    return { ...pref, config: pref.config ? checkedConfig(pref.config) : null, computers: computers(user), logins, channels: rooms, slack_users: users, reminder };
  }),
};
const setSettings: Capability = {
  ...base, name: 'agile_slack_publish_settings_set', title: '내 Slack 게시 설정 저장', description: '내 스크럼을 게시할 개인 로그인과 기기를 정한다.', mutates: true, input: configInput, expose: { mcp: false, rest: [{ method: 'POST', paths: ['/api/ui/record/scrum/slack/publish/settings'], parse: req => req.body ?? {} }] },
  handler: async (input: unknown, user: LivelyUser) => mapped(async () => {
    await active(user, true); const i = z.object(configInput).strict().parse(input), previous = await scrumSlackPreference(user.userId);
    if (!computers(user).some(c => c.id === i.computer) && previous.config?.computer !== i.computer) throw new ScrumPublishError('computer_missing', '로그인에 쓸 기기의 라이블리 앱을 켜 주세요.');
    if (!(await channels(user)).some(c => c.id === i.channel)) throw new ScrumPublishError('channel_missing', '볼 수 있는 Slack 채널을 선택해 주세요.');
    if (i.vault_item) { const item = (await vaultChoices(user)).find(v => v.id === i.vault_item); if (!item || item.ai === 'never') throw new ScrumPublishError('login_unavailable', '암호 관리에서 이 Slack 로그인 사용을 허용해 주세요.'); }
    return saveScrumSlackConfig(user.userId, { computer: i.computer, channel: i.channel, vault_item: i.vault_item || null });
  }),
};
const publish: Capability = {
  ...base, name: 'agile_slack_publish', title: '내 스크럼 Slack 게시', description: '내 오늘 스크럼을 개인 계정으로 당일 리마인더의 답글에 올린다.', mutates: true, input: postInput, expose: { mcp: false, rest: [{ method: 'POST', paths: ['/api/ui/record/scrum/slack/publish'], parse: req => req.body ?? {} }] },
  handler: async (input: unknown, user: LivelyUser, _ctx?: CapabilityCtx) => mapped(async () => {
    await active(user, true); const i = z.object(postInput).strict().parse(input), tz = await lively.org.orgTimezone(); checkPublishDay(i.day, new Date(), tz);
    const pref = await scrumSlackPreference(user.userId); if (!pref.config) throw new ScrumPublishError('not_configured', '슬랙 설정에서 계정과 기기를 먼저 연결해 주세요.');
    pref.config = checkedConfig(pref.config); await ids(user); if (pref.config.vault_item) { const item = (await vaultChoices(user)).find(v => v.id === pref.config!.vault_item); if (!item || item.ai === 'never') throw new ScrumPublishError('login_unavailable', '암호 관리의 로그인 사용 설정을 확인해 주세요.'); }
    const message = await currentMessage(user, i.day), started = await beginScrumSlackPost(user.userId, i.day, message.hash);
    if (started.started && started.pref.post && started.pref.config) void execute(user, started.pref.config, i.day, started.pref.post.operation, started.pref.post.tab, !!i.dry_run, message).catch(error => lively.log.warn('스크럼 게시 작업 중단', { error: error instanceof Error ? error.name : 'unknown' }));
    return started.pref;
  }),
};
const getStatus: Capability = {
  ...base, name: 'agile_slack_publish_status', title: '내 Slack 게시 상태', description: '내 스크럼의 게시 상태를 확인한다.', mutates: false, input: {},
  expose: { mcp: false, rest: [{ method: 'GET', paths: ['/api/ui/record/scrum/slack/publish/status'], parse: () => ({}) }] },
  handler: async (_input: unknown, user: LivelyUser) => { await active(user); return scrumSlackPreference(user.userId); },
};
const resolvePost: Capability = {
  ...base, name: 'agile_slack_publish_resolve', title: '내 Slack 게시 결과 확인', description: '응답이 끊긴 게시 결과를 본인이 확인해 해결한다. 메시지를 보내지 않는다.', mutates: true,
  input: { operation: z.string().uuid(), published: z.boolean() },
  expose: { mcp: false, rest: [{ method: 'POST', paths: ['/api/ui/record/scrum/slack/publish/resolve'], parse: req => req.body ?? {} }] },
  handler: async (input: unknown, user: LivelyUser) => mapped(async () => {
    await active(user, true); const i = z.object({ operation: z.string().uuid(), published: z.boolean() }).strict().parse(input);
    return resolveScrumSlackPost(user.userId, i.operation, i.published);
  }),
};
export const agileSlackPublishCapabilities: Capability[] = [getSettings, setSettings, publish, getStatus, resolvePost];
