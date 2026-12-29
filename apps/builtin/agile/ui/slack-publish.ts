import { api } from '@lively/shell';
import { toast } from '@lively/ui';

interface Config { computer: string; vault_item: string | null; channel: string }
interface Post { operation: string; day: string; status: 'working' | 'sent' | 'failed' | 'unknown' | 'preview'; message?: string; url?: string }
interface Settings {
  config: Config | null; post: Post | null;
  computers: Array<{ id: string; name: string; connected: boolean }>;
  logins: Array<{ id: string; title: string; ai: string }>;
  channels: Array<{ id: string; name: string }>;
  slack_users: string[];
  reminder: boolean;
}
const endpoint = '/api/ui/record/scrum/slack/publish';
function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag); el.className = className; if (text) el.textContent = text; return el;
}
function button(label: string, action: () => void, primary = false): HTMLButtonElement {
  const el = element('button', 'aj-chip' + (primary ? ' aj-primary' : ''), label); el.type = 'button'; el.onclick = action; return el;
}
function message(error: unknown): string { return error instanceof Error ? error.message : '슬랙에 연결하지 못했습니다. 잠시 뒤 다시 눌러 주세요.'; }

/** Both responsive placements share one posting state; nothing posts until the user presses the button. */
export function scrumSlackControls(day: string, beforeSend: () => Promise<void>) {
  let data: Settings | null = null, pending = false, disposed = false, timer: ReturnType<typeof setTimeout> | undefined;
  const views: Array<{ root: HTMLElement; post: HTMLButtonElement; configure: HTMLButtonElement; copy: HTMLButtonElement; status: HTMLElement }> = [];
  let dialog: HTMLDialogElement | null = null;
  function schedule() {
    clearTimeout(timer);
    if (!disposed && data?.post?.status === 'working') timer = setTimeout(() => { void load(true).catch(() => schedule()); }, 2000);
  }
  function paint() {
    const post = data?.post?.day === day ? data.post : null;
    //  댓글을 달 리마인더가 없는 워크스페이스에는 복사만 남긴다. 설정해 둔 사람에게는 늘 보인다.
    const usable = !!data?.config || !!data?.reminder;
    for (const view of views) {
      view.post.hidden = view.configure.hidden = !usable; view.copy.classList.toggle('aj-primary', !usable);
      view.post.textContent = pending || post?.status === 'working' ? '올리고 있습니다…' : post?.status === 'sent' ? '슬랙에 올렸습니다' : post?.status === 'unknown' ? '게시 결과 확인' : '슬랙에 올리기';
      view.post.disabled = pending || post?.status === 'working' || post?.status === 'sent';
      view.status.replaceChildren();
      if (post?.message && post.status !== 'working') view.status.append(document.createTextNode(post.message + ' '));
      if (post?.url && ['sent', 'unknown', 'failed'].includes(post.status)) {
        const link = element('a', '', '슬랙에서 보기'); link.href = post.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; view.status.append(link);
      }
      view.status.hidden = !view.status.textContent;
    }
    schedule();
  }
  async function load(statusOnly = false) {
    if (disposed) return;
    if (statusOnly && data) { const state = await api(endpoint + '/status') as { config: Config | null; post: Post | null }; data = { ...data, ...state }; }
    else data = await api(endpoint) as Settings;
    if (!disposed) paint();
  }
  async function settings() {
    if (pending || disposed) return;
    try { await load(); } catch (error) { toast('슬랙 설정을 불러오지 못했습니다. ' + message(error)); return; }
    if (!data || disposed) return;
    if (dialog?.isConnected) { dialog.showModal(); return; }
    const d = dialog = element('dialog', 'aj-slack-dialog');
    const title = element('h2', '', '슬랙 게시 설정'); title.id = 'aj-slack-settings-title'; d.setAttribute('aria-labelledby', title.id);
    const desc = element('p', 'aj-slack-help', '이 기기의 본인 계정으로 오늘 스크럼 리마인더에 댓글을 올립니다.');
    const form = element('form', 'aj-slack-form'); form.method = 'dialog';
    const field = (label: string) => { const wrap = element('label', 'aj-slack-field'); wrap.append(element('span', '', label)); const select = element('select', ''); wrap.append(select); form.append(wrap); return select; };
    const option = (select: HTMLSelectElement, value: string, text: string, disabled = false) => { const o = element('option', '', text); o.value = value; o.disabled = disabled; select.append(o); };
    const computer = field('게시할 기기'); option(computer, '', '기기를 선택하세요');
    for (const c of data.computers) option(computer, c.id, c.name + (c.connected ? '' : ' · 연결 끊김'));
    if (data.config?.computer && !data.computers.some(c => c.id === data!.config!.computer)) option(computer, data.config.computer, '저장한 기기 · 연결 끊김');
    computer.value = data.config?.computer ?? '';
    const login = field('사용할 로그인'); option(login, '', '기기에 로그인된 내 슬랙 계정');
    for (const item of data.logins) option(login, item.id, item.title + (item.ai === 'never' ? ' · 사용 안 함' : ''), item.ai === 'never');
    login.value = data.config?.vault_item ?? '';
    const help = element('p', 'aj-slack-help', '로그인이 풀리면 암호 관리에 저장한 계정으로 연결합니다.');
    const vault = element('a', '', '암호 관리 열기'); vault.href = '#/passwords'; help.append(' ', vault); form.append(help);
    const channel = field('댓글을 올릴 채널'); option(channel, '', '채널을 선택하세요');
    for (const room of data.channels) option(channel, room.id, '#' + room.name);
    channel.value = data.config?.channel ?? data.channels.find(c => c.name === '애자일')?.id ?? '';
    const error = element('p', 'aj-slack-error'); error.setAttribute('role', 'alert');
    if (!data.slack_users.length) {
      error.append('본인 슬랙 계정 연결을 먼저 확인해 주세요. '); const link = element('a', '', '연결 설정 열기'); link.href = '#/connect'; error.append(link);
    }
    const close = () => d.close();
    const save = button('설정 저장', () => {}, true); save.type = 'submit'; save.disabled = !data.slack_users.length;
    const actions = element('div', 'aj-slack-dialog-actions'); actions.append(button('닫기', close), save);
    form.append(error, actions); d.append(title, desc, form);
    form.onsubmit = async event => {
      event.preventDefault();
      if (!computer.value || !channel.value) { error.textContent = '기기와 채널을 선택해 주세요.'; return; }
      save.disabled = true; error.textContent = '';
      try {
        const pref = await api(endpoint + '/settings', { method: 'POST', body: JSON.stringify({ computer: computer.value, vault_item: login.value || null, channel: channel.value }) }) as { config: Config; post: Post | null };
        data = { ...data!, ...pref }; paint(); d.close(); toast('슬랙 게시 설정을 저장했습니다.');
      } catch (e) { error.textContent = message(e); } finally { save.disabled = false; }
    };
    d.addEventListener('close', () => { d.remove(); if (dialog === d) dialog = null; });
    views[0]?.root.closest('.aj-page')?.append(d); d.showModal();
  }
  function resolve(post: Post) {
    if (dialog?.isConnected) return;
    const d = dialog = element('dialog', 'aj-slack-dialog');
    const title = element('h2', '', '슬랙 게시 결과 확인');
    const explanation = element('p', 'aj-slack-help', '응답이 끊겨 게시 여부를 확인하지 못했습니다. 슬랙의 리마인더 댓글을 확인한 뒤 선택해 주세요. 이 선택으로 글을 보내지는 않습니다.');
    const link = element('a', 'aj-slack-result-link', '슬랙에서 댓글 확인'); link.href = post.url || 'https://app.slack.com/'; link.target = '_blank'; link.rel = 'noopener noreferrer';
    const error = element('p', 'aj-slack-error'); error.setAttribute('role', 'alert');
    const actions = element('div', 'aj-slack-dialog-actions');
    async function choose(published: boolean) {
      for (const b of actions.querySelectorAll('button')) b.disabled = true;
      try {
        const pref = await api(endpoint + '/resolve', { method: 'POST', body: JSON.stringify({ operation: post.operation, published }) }) as {config: Config; post: Post};
        data = {...data!, ...pref}; paint(); d.close();
      } catch (e) { error.textContent = message(e); for (const b of actions.querySelectorAll('button')) b.disabled = false; }
    }
    actions.append(button('이미 올렸어요', () => { void choose(true); }), button('게시되지 않았어요', () => { void choose(false); }));
    const close = button('닫기', () => d.close());
    d.append(title, explanation, link, error, actions, close);
    d.addEventListener('close', () => { d.remove(); if (dialog === d) dialog = null; });
    views[0]?.root.closest('.aj-page')?.append(d); d.showModal();
  }
  async function publish() {
    if (pending || disposed) return;
    pending = true; paint();
    try {
      await load();
      if (!data?.config) { pending = false; paint(); await settings(); return; }
      if (data.post?.day === day && data.post.status === 'unknown') { resolve(data.post); return; }
      if (data.post?.day === day && ['sent', 'working'].includes(data.post.status)) return;
      await beforeSend();
      const pref = await api(endpoint, { method: 'POST', body: JSON.stringify({ day }) }) as { config: Config; post: Post | null };
      data = { ...data, ...pref };
    } catch (e) { toast('슬랙에 올리지 못했습니다. ' + message(e)); } finally { pending = false; if (!disposed) paint(); }
  }
  return {
    mount(position: 'head' | 'foot', copy: HTMLButtonElement) {
      const root = element('div', 'aj-slack-controls aj-copy-' + position);
      const row = element('div', 'aj-slack-actions');
      const post = button('슬랙에 올리기', () => { void publish(); }, true); post.classList.add('aj-slack-post');
      copy.classList.remove('aj-copy-head', 'aj-copy-foot');
      const configure = button('슬랙 설정', () => { void settings(); }); configure.classList.add('aj-slack-settings');
      const status = element('p', 'aj-slack-status'); status.setAttribute('role', 'status'); status.hidden = true;
      row.append(post, copy, configure); root.append(row, status); views.push({ root, post, configure, copy, status }); paint(); return root;
    },
    start() { void load().catch(() => {}); },
    dispose() { disposed = true; clearTimeout(timer); dialog?.close(); },
  };
}
