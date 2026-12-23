// Runs in the chosen user's Slack web tab. It never reads Slack tokens or passwords.
// Keep the send branch synchronous and fail closed unless account, thread and draft still match.
export const SLACK_SCRUM_PAGE = String.raw`(input) => {
  const normal = s => String(s || '').replace(/[\s\u00a0]+/g, ' ').trim();
  const userId = () => {
    const button = document.querySelector('[data-qa="user-button"]');
    const sources = [...(button?.querySelectorAll('img') || [])].map(e => e.getAttribute('src') || '');
    for (const src of sources) { const m = /-([UW][A-Z0-9]{6,})-/.exec(src); if (m) return m[1]; }
    return null;
  };
  if (location.protocol !== 'https:' || !(location.hostname === 'app.slack.com' || location.hostname.endsWith('.slack.com'))) return { code: 'wrong_site' };
  const me = userId();
  if (!me) return { code: location.pathname.startsWith('/client/') ? 'loading' : 'needs_login' };
  if (!input.users.includes(me)) return { code: 'wrong_account' };
  const label = document.querySelector('[data-qa="user-button"]')?.getAttribute('aria-label') || '';
  if (input.action === 'profile') return { code: 'ok', user: me, label };
  const target = input.target;
  if (!target) return { code: 'loading' };
  if (!location.href.includes(target.channel)) {
    const team = /^\/client\/(T[A-Z0-9]{6,})(?:\/|$)/.exec(location.pathname)?.[1];
    return team ? { code: 'navigate_thread', team } : { code: 'loading' };
  }
  const threadLocation = () => { const team = /^\/client\/(T[A-Z0-9]{6,})(?:\/|$)/.exec(location.pathname)?.[1]; return team ? { code: 'navigate_thread', team } : { code: 'loading' }; };
  const selectors = '[data-qa="thread_view_column"],[data-qa="threads_flexpane"],[data-qa="thread_view"],.p-thread_view,[data-qa="thread_flexpane"],.p-thread_flexpane';
  const isTargetThread = scope => {
    const options = scope.querySelector('.ql-editor[contenteditable="true"]')?.closest('.ql-container')?.__quill?.clipboard?.options;
    return typeof options?.getChannelId === 'function' && typeof options?.getThreadTs === 'function' && options.getChannelId() === target.channel && options.getThreadTs() === target.ts;
  };
  const panes = [...document.querySelectorAll(selectors)].filter(isTargetThread);
  const pane = panes.find(e => e.querySelector('.ql-editor[contenteditable="true"]'));
  if (!pane) {
    if (input.action !== 'open') return { code: 'thread_missing' };
    const row = document.querySelector('[data-item-key="' + target.ts + '"]');
    if (!row) return threadLocation();
    let button = row.querySelector('[data-qa="reply_bar_count"],[data-qa="reply_in_thread"],[data-qa="start_thread"]');
    if (!button) {
      row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      button = row.querySelector('[data-qa="reply_in_thread"],[data-qa="start_thread"]');
    }
    if (button) { button.click(); return { code: 'opening_thread' }; }
    return threadLocation();
  }
  const editor = pane.querySelector('.ql-editor[contenteditable="true"]');
  const q = editor?.closest('.ql-container')?.__quill;
  if (!q || !q.clipboard?.convert) return { code: 'editor_missing' };
  const body = input.message;
  if (!body || !normal(body.editor_text)) return { code: 'empty_scrum' };
  const matchingReply = () => {
    const rows = [...pane.querySelectorAll('[data-item-key]')];
    for (const row of rows) {
      const ts = row.getAttribute('data-item-key');
      if (!/^\d{9,11}\.\d{1,6}$/.test(ts || '') || ts === target.ts) continue;
      const text = row.querySelector('[data-qa="message-text"],.p-rich_text_block,.c-message__body')?.innerText || '';
      if (normal(text) !== normal(body.editor_text)) continue;
      const avatars = [...row.querySelectorAll('img')].map(e => e.getAttribute('src') || '');
      const author = avatars.map(s => /-([UW][A-Z0-9]{6,})-/.exec(s)?.[1]).find(Boolean);
      if (author === me) return ts;
    }
    return null;
  };
  const found = matchingReply();
  if (found) return { code: 'posted', ts: found, user: me };
  if (input.action === 'open') return { code: 'ready', user: me, label };
  if (input.action === 'check') return { code: 'waiting' };
  if (input.action === 'prepare') {
    const current = q.getText();
    if (current.trim() && normal(current) !== normal(body.editor_text)) return { code: 'draft_exists' };
    if (!current.trim()) q.setContents(q.clipboard.convert(body.html), 'user');
    if (normal(q.getText()) !== normal(body.editor_text)) return { code: 'content_mismatch' };
    editor.dataset.livelyScrumOperation = input.operation;
    editor.dataset.livelyScrumExpires = String(performance.now() + 10_000);
    return { code: 'prepared', user: me };
  }
  if (input.action !== 'send') return { code: 'invalid_action' };
  const expires = Number(editor.dataset.livelyScrumExpires);
  if (!Number.isFinite(expires) || !expires || performance.now() > expires) return { code: 'expired' };
  if (editor.dataset.livelyScrumOperation !== input.operation || normal(q.getText()) !== normal(body.editor_text)) return { code: 'draft_changed' };
  if (userId() !== me || !isTargetThread(pane)) return { code: 'context_changed' };
  const send = pane.querySelector('[data-qa="texty_send_button"]');
  if (!send || send.disabled || send.getAttribute('aria-disabled') === 'true') return { code: 'send_unavailable' };
  if (performance.now() > expires) return { code: 'expired' };
  delete editor.dataset.livelyScrumOperation;
  delete editor.dataset.livelyScrumExpires;
  send.click();
  return { code: 'sending', user: me };
}`;

export interface SlackPageInput {
  action: 'profile' | 'open' | 'prepare' | 'send' | 'check';
  users: string[];
  target?: { channel: string; ts: string };
  message?: { html: string; editor_text: string };
  operation?: string;
}
export function slackScrumPageSource(input: SlackPageInput): string {
  return `(${SLACK_SCRUM_PAGE})(${JSON.stringify(input)})`;
}
