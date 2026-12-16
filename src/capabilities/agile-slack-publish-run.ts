import type { ReminderTarget, ScrumMessage } from '../v6/record/scrum-slack-publish.js';
import type { SlackPageInput } from '../browser/slack-scrum-page.js';

export interface SlackPageReply { code: string; ts?: string; user?: string; label?: string; team?: string }
export interface SlackRunInput { users: string[]; target: ReminderTarget; message: ScrumMessage; operation: string; tab?: string; vault_item?: string | null; dry_run?: boolean }
export interface SlackRunDeps {
  open(url: string, tab?: string): Promise<string>;
  page(tab: string, input: SlackPageInput): Promise<SlackPageReply>;
  login(tab: string, item: string): Promise<boolean>;
  active(): Promise<void>;
  phase(phase: 'opening' | 'preparing' | 'sending', tab: string): Promise<void>;
  wait(ms: number): Promise<void>;
  now(): number;
}
export interface SlackRunResult { status: 'sent' | 'preview' | 'failed' | 'unknown'; code?: string; message?: string; message_ts?: string; tab?: string; keep_tab: boolean }
export const SLACK_POST_MESSAGES: Record<string, string> = {
  needs_login: '선택한 기기에서 본인 Slack 계정으로 로그인한 뒤 다시 눌러 주세요.',
  wrong_account: '선택한 기기의 Slack이 다른 사람 계정입니다. 본인 계정으로 바꿔 주세요.',
  wrong_site: '선택한 기기의 Slack 화면을 확인해 주세요.',
  thread_missing: '리마인더의 댓글 입력창을 찾지 못했습니다. 기기에서 Slack 화면을 확인해 주세요.',
  editor_missing: 'Slack 댓글 입력창에 연결하지 못했습니다.',
  draft_exists: '그 스레드에 작성 중인 글이 있습니다. 기기에서 먼저 확인해 주세요.',
  content_mismatch: 'Slack에 준비한 내용이 스크럼과 달라 게시를 멈췄습니다.',
  draft_changed: 'Slack에서 내용이 바뀌어 게시를 멈췄습니다.',
  context_changed: 'Slack 계정이나 스레드가 바뀌어 게시를 멈췄습니다.',
  expired: '게시 요청 시간이 지났습니다. 다시 눌러 주세요.',
  send_unavailable: 'Slack 보내기 버튼을 사용할 수 없습니다. 기기에서 화면을 확인해 주세요.',
  loading: 'Slack 화면을 불러오는 시간이 길어졌습니다. 기기 연결을 확인해 주세요.',
};
export async function runSlackScrumPost(input: SlackRunInput, deps: SlackRunDeps): Promise<SlackRunResult> {
  let tab: string | undefined, mayHaveSent = false;
  const deadline = deps.now() + 100_000;
  const args = { users: input.users, target: input.target, message: input.message, operation: input.operation };
  try {
    await deps.active();
    const threadUrl = (team: string) => 'https://app.slack.com/client/' + team + '/' + input.target.channel + '/thread/' + input.target.channel + '-' + input.target.ts;
    tab = await deps.open(input.target.team ? threadUrl(input.target.team) : 'https://app.slack.com/client/', input.tab);
    await deps.phase('opening', tab);
    let ready = false, triedLogin = false, navigated = false;
    for (let i = 0; i < 24 && deps.now() < deadline; i++) {
      const r = await deps.page(tab, { ...args, action: 'open' });
      if (r.code === 'posted' && r.ts) return { status: 'sent', message_ts: r.ts, tab, keep_tab: false };
      if (r.code === 'ready') { ready = true; break; }
      if (r.code === 'navigate_thread' && !navigated && /^T[A-Z0-9]{6,}$/.test(r.team ?? '')) {
        navigated = true; tab = await deps.open(threadUrl(r.team!), tab); await deps.wait(700); continue;
      }
      if (r.code === 'needs_login' && input.vault_item && !triedLogin) {
        triedLogin = true;
        if (await deps.login(tab, input.vault_item)) { await deps.wait(800); continue; }
      }
      if (!['loading', 'opening_thread', 'thread_missing', 'navigate_thread'].includes(r.code)) throw new Error(r.code);
      await deps.wait(700);
    }
    if (!ready) throw new Error('thread_missing');
    await deps.phase('preparing', tab);
    const prepared = await deps.page(tab, { ...args, action: 'prepare' });
    if (prepared.code === 'posted' && prepared.ts) return { status: 'sent', message_ts: prepared.ts, tab, keep_tab: false };
    if (prepared.code !== 'prepared') throw new Error(prepared.code);
    if (input.dry_run) return { status: 'preview', tab, code: 'preview_ready', message: '선택한 기기의 Slack 입력창에 미리보기를 준비했습니다.', keep_tab: true };
    await deps.active();
    await deps.phase('sending', tab);
    mayHaveSent = true;
    const sent = await deps.page(tab, { ...args, action: 'send' });
    if (sent.code === 'posted' && sent.ts) return { status: 'sent', message_ts: sent.ts, tab, keep_tab: false };
    if (sent.code !== 'sending') { mayHaveSent = false; throw new Error(sent.code); }
    for (let i = 0; i < 20 && deps.now() < deadline; i++) {
      await deps.wait(700);
      const r = await deps.page(tab, { ...args, action: 'check' });
      if (r.code === 'posted' && r.ts) return { status: 'sent', message_ts: r.ts, tab, keep_tab: false };
      if (!['waiting', 'loading', 'thread_missing'].includes(r.code)) break;
    }
    throw new Error('confirmation_missing');
  } catch (error) {
    const rawCode = error instanceof Error ? error.message : '';
    const code = Object.hasOwn(SLACK_POST_MESSAGES, rawCode) || rawCode === 'confirmation_missing' ? rawCode : 'connection_failed';
    return {
      status: mayHaveSent ? 'unknown' : 'failed', code,
      message: mayHaveSent ? '게시 결과를 확인하지 못했습니다. 중복해서 보내지 않았으니 Slack에서 확인해 주세요.' : SLACK_POST_MESSAGES[code] ?? '선택한 기기에 연결하지 못했습니다. 데스크톱 앱과 Slack 로그인을 확인해 주세요.',
      tab, keep_tab: mayHaveSent || ['needs_login', 'wrong_account', 'draft_exists', 'draft_changed', 'content_mismatch', 'expired', 'send_unavailable'].includes(code),
    };
  }
}
