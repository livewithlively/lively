// v2/ai-account-pane.ts — [환경설정 ▸ AI 계정] (#6657 원준 2026-12-21 · #6745 상민 2026-12-22 · #6830 상민 2026-12-24).
//
//  중앙에 한 번 로그인해 두면 세션 · 에이전트 · 앱이 함께 쓴다. 그래서 화면도 누구의 계정인가로 가른다:
//   · 내 계정 — 위에서부터 쓰고, 한도가 차거나 로그인이 풀리면 다음 것을 쓴다. 할당 · 승격은 여기서 내가 누른다. 아래의 «내 컴퓨터의 로그인» 은 그 컴퓨터에서 여는 세션만 쓴다.
//     예전에 «자동 실행 업무» 칸에서 따로 연결한 로그인도 여기 한 줄이다(#6830 에서 그 칸을 없앴다). 그 줄의 단추는 그 로그인만 바꾸고, 중앙 컴퓨터의 로그인은 그대로 둔다.
//     중앙 컴퓨터의 로그인을 자료 정리에 쓰지 않는 곳에서만 «자료 정리용 로그인» 줄이 더 선다 — 거기서는 위의 계정에 로그인해도 정리가 돌지 않는다.
//   · 워크스페이스 계정 — 모든 에이전트가 쓰는 계정과 API 키. 차례는 관리자가 정한다. 그 아래 «자료 정리 담당» 은 계정이 아니라 사람이다 — 팀 자료를 그 사람의 권한으로 읽는다.
//  ⚠ 이 창의 디자인 규칙(지식 settings-modal-design-rule-6657): 이름 · 상태 · 단추만 둔다. 설명 문장을 붙이지 않는다.
//    한 줄에 단추 하나([관리 ▾] 안에 나머지), 파란 채운 단추는 화면에 많아야 하나, 상태는 점 + 짧은 말.
//  로그인 절차(주소 · 코드 · 폴링)는 여기서 만들지 않는다 — 중앙 컴퓨터와 계정 추가는 lib/ai-login-inline, 다른 컴퓨터는 device-ai-panel 의 것을 부른다.
import { api, el, errorNote, hasScope, relTime, sayInto, state, toast } from '../core.js';
import { confirmDialog, skeleton } from '../ui-primitives.js';
import { button, group, none, paint, row as setRow, status as dot, toggle } from '../settings-ui.js';   // #6702 맨 아래 묶음
import { CLAUDE_CONNECTOR_STATUS_LABEL, scanErrorText } from '../lib/claude-connectors.js';
import { aiLoginPanel, confirmSharedLogin } from '../ai-login-panel.js';
import { AI_BRAND, AI_LOGO } from '../lib/ai-logos.js';
import { startInlineAiLogin, type InlineLoginView } from '../lib/ai-login-inline.js';
import { showAiLogout } from '../lib/ai-account-view.js';
import { myServiceSeatNotice } from '../lib/ai-service-seat.js';
import { boundElsewhere, readComputerState, type ComputerState } from '../lib/computer-rules.js';
import { CENTRAL_DEVICE, deviceLogin, readImportDevices, type ImportDevice } from '../lib/import-devices.js';
import {
  ACCOUNTS, accountName, aiOf, assignNote, BRAND, connectedText, countText, dutyTrouble, inUse, mineStatus, movedIds, otherAi, PANE_AIS, promoteNote, providerOf, separateTrouble, takeNote, troubleText,
  type AccountItem, type AccountsView, type PaneAi, type TeamAccount, type WorkAccounts, type WorkspaceItem,
} from '../lib/ai-account-pane-view.js';
import { computerBridge } from './me-computer.js';
import { runOnDevice } from './device-ai-panel.js';
import type { AiAccountRow } from './onboarding-ai.js';

export type AiAccountTab = 'mine' | 'workspace';

interface PcLogin {
  aiPcLogin?(o: { harness: string }): Promise<{ ok: boolean; cancelled?: boolean; error?: string }>;
  aiPcLogout?(o: { harness: string }): Promise<{ ok: boolean; cancelled?: boolean; error?: string }>;
  aiLoginCancel?(): Promise<unknown>;
}
const pcLogin = (): PcLogin | null => (window as unknown as { livelyDesktop?: { computer?: PcLogin } }).livelyDesktop?.computer ?? null;

const btn = (text: string, onclick: () => void, cls = 'btn-ghost', id = ''): HTMLButtonElement =>
  el('button', { type: 'button', class: 'btn btn-sm ' + cls, text, onclick, ...(id ? { 'data-f': id } : {}) }) as HTMLButtonElement;
const logo = (key: string): HTMLElement => {
  const i = el('span', { class: 'v2ac-lg', 'aria-hidden': 'true' });
  i.innerHTML = OWN_LOGO[key] || AI_LOGO[key] || '';   // 정적 문자열(lib/ai-logos.ts)
  return i;
};
const isPane = (key: string): key is PaneAi => (PANE_AIS as readonly string[]).includes(key);
/** 목록을 받지 못한 까닭. 서버는 이 목록을 사람의 화면에만 준다 — AI 가 함께 쓰는 웹 칸에서 열면 권한 탓을 하지 않고 어디서 여는지 알린다. */
const viewNote = (e: unknown): HTMLElement => (e as { body?: { code?: string } } | null)?.body?.code === 'human_only'
  ? el('div', { class: 'note', text: '여기서는 AI 계정을 볼 수 없습니다. 라이블리 앱의 환경설정에서 열거나, 브라우저에서 라이블리 계정으로 로그인해 열어 주세요.' })
  : errorNote(e, 'AI 계정을 불러오지 못했습니다');
const status = (kind: 'on' | 'bad' | 'off', text: string): HTMLElement => el('span', { class: 'v2ac-st ' + kind, text });
const errText = (e: unknown): string => String((e as Error)?.message || e);
const DOWN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg>';
/** 회사의 로고가 아닌 둘 — API 키와 사람. */
const OWN_LOGO: Readonly<Record<string, string>> = Object.fromEntries([
  ['key', '<circle cx="8" cy="15.5" r="4"/><path d="M11 12.5 19.5 4M16 7.5l2.5 2.5M13.5 10l1.8 1.8"/>'],
  ['person', '<circle cx="12" cy="8.2" r="3.7"/><path d="M4.8 19.6c.9-3.4 3.7-5.2 7.2-5.2s6.3 1.8 7.2 5.2"/>'],
].map(([k, d]) => [k, `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`]));
const KEY_KIND = 'anthropic_api_key';

/** 줄 아래에 한 번에 하나만 펼쳐지는 칸(로그인 · 확인). 다시 그려도 같은 노드를 붙인다 — 받은 주소와 치던 코드를 지키려고. */
interface Open { id: string; node: HTMLElement; stop(): void; who?: Who }
/** 칸의 계정. 제 줄이 없는 맨 아래의 단추(계정 추가 · 내 계정 승격 · API 키 추가)에서 열면 칸 위에 이 줄을 그린다 — 없으면 바로 윗줄의 계정을 묻는 것처럼 보인다. */
interface Who { key: string; name: string; mail?: HTMLElement }

export function mountAiAccountPane(host: HTMLElement, o: { tab?: AiAccountTab } = {}): { show(tab: AiAccountTab): void } {
  let tab: AiAccountTab = o.tab ?? 'mine';
  let devices: ImportDevice[] = [];
  let accounts: AiAccountRow[] = [];
  let localNode: string | undefined;
  let device = '';
  let view: AccountsView | null = null, work: WorkAccounts | null = null;
  let viewErr: unknown = null, sessionsErr: unknown = null, workErr: unknown = null, sessionsRead = false;
  let open: Open | null = null, menu = '', busy = false;
  /** 자료 정리를 맡으려다가 쓸 로그인이 없어 «내 계정» 으로 왔다. */
  let asked = false;
  let seat: HTMLElement | null = null;
  const mails = new Map<string, string | null>();
  const alive = (): boolean => host.isConnected;
  const closeOpen = (): void => { open?.stop(); open = null; };

  // ── 읽기 ────────────────────────────────────────────────────────────────
  async function loadSessions(): Promise<void> {
    const data = await api('/api/ui/me/ai-accounts') as { accounts?: AiAccountRow[]; devices?: unknown };
    let pc: ComputerState | null = null;
    try { pc = readComputerState(await computerBridge()?.state()); } catch (_) { /* 브라우저 · 옛 앱 */ }
    const list = readImportDevices(data.devices);
    localNode = undefined;
    //  이 앱이 이 워크스페이스에 붙어 있을 때만 «이 컴퓨터» 다(가져오기의 기기 목록과 같은 판정 — apps/builtin/connect/ui/device-ai.ts loadFacts).
    const allowed = !pc?.node.id || !Array.isArray(data.devices) || list.some((d) => d.id === pc!.node.id && !d.memberProfile && d.mine !== false);
    if (pc && allowed && !boundElsewhere(pc.gatewayUrl, location.origin)) {
      localNode = pc.node.id || undefined;
      const tools = pc.tools.filter((t) => t.detected).map((t) => t.id);
      let local = list.find((d) => d.id === localNode);
      if (!local) { local = { id: '@this', name: '이 컴퓨터', online: true, local: true, central: false, harnesses: tools, logins: null }; list.unshift(local); }
      if (pc.tools.length) local.harnesses = tools;
      local.id = '@this'; local.local = true; local.online = true;
    }
    const rank = (d: ImportDevice): number => (d.local ? 0 : d.online ? 1 : 2);
    list.sort((a, b) => rank(a) - rank(b));
    accounts = data.accounts || [];
    //  중앙 컴퓨터의 로그인은 «내 계정» 이 보인다. 구성원마다 홈이 따로 없는 서버만 예외다 — 거기 로그인은 모두가 함께 쓰는 것이라 내 계정이 아니다.
    devices = accounts.some((a) => isPane(a.key) && a.scope === 'shared') ? [...list, { id: CENTRAL_DEVICE, name: '중앙 컴퓨터', online: true, local: false, central: true, harnesses: null, logins: null }] : list;
    if (!devices.some((d) => d.id === device)) device = devices.find((d) => d.local)?.id ?? devices[0]?.id ?? '';
  }
  async function loadWork(): Promise<void> {
    work = await api('/api/ui/me/headless?detail=1') as WorkAccounts;
    const me = String((state.me as { userId?: string } | null)?.userId || '');
    seat = await myServiceSeatNotice(me, () => { void reload(); }).catch(() => null);
  }
  /** 다시 읽기 — 저마다 온 대로 그린다(내 계정은 그 사람의 자리에 물어봐야 해서 늦을 수 있다). */
  async function reload(focus = ''): Promise<void> {
    mails.clear();
    const put = (ok: () => void): void => { ok(); if (alive() && !open) draw(focus); };
    await Promise.all([
      (api(ACCOUNTS) as Promise<AccountsView>).then((v) => put(() => { view = v; viewErr = null; }), (e) => put(() => { viewErr = e; })),
      loadSessions().then(() => put(() => { sessionsRead = true; sessionsErr = null; }), (e) => put(() => { sessionsRead = true; sessionsErr = e; })),
      loadWork().then(() => put(() => { workErr = null; }), (e) => put(() => { workErr = e; })),
    ]);
    if (alive()) draw(open ? '' : focus);
  }
  /** 바꾸고, 서버가 준 새 목록으로 다시 그린다. */
  const change = async (path: string, body: unknown, focus: string): Promise<void> => { view = await api(ACCOUNTS + path, { method: 'POST', body: JSON.stringify(body) }) as AccountsView; closeOpen(); if (alive()) draw(focus); };
  const tryChange = (path: string, body: unknown, focus: string): void => { void change(path, body, focus).catch((e) => { toast('계정 설정을 바꾸지 못했습니다. ' + errText(e), true); void reload(focus); }); };
  /** kept = 중앙 컴퓨터의 로그인이 아니라 따로 연결해 둔 것의 이메일. */
  function readMail(d: ImportDevice, key: PaneAi, to: HTMLElement | ((v: string) => void), kept = false): void {
    const say = (v: string): void => { if (typeof to === 'function') to(v); else to.textContent = v; };
    const id = (kept ? 'kept' : d.id) + ':' + key;
    if (mails.has(id)) { say(mails.get(id) || ''); return; }
    const q = new URLSearchParams({ ai: key, ...(kept ? { stored: 'true' } : {}) });
    if (!d.central) {
      const node = d.local ? localNode : d.id;
      if (!node) return;
      q.set('node', node);
      if (d.memberProfile) q.set('memberProfile', 'true');
    }
    void api('/api/ui/me/ai-accounts/identity?' + q).then((r) => (typeof r?.identity === 'string' ? r.identity as string : null), () => null)
      .then((v) => { mails.set(id, v); say(v || ''); });
  }

  // ── 펼침 칸 ──────────────────────────────────────────────────────────────
  function openAs(id: string, node: HTMLElement, stop: () => void = () => { /* 멈출 것 없음 */ }, who?: Who): void {
    closeOpen(); menu = '';
    open = { id, node, stop, ...(who ? { who } : {}) };
    draw();
    node.querySelector<HTMLElement>('input:not(:disabled), button:not(:disabled), a')?.focus({ preventScroll: true });
    node.scrollIntoView({ block: 'nearest' });   // 창의 맨 아래에서 열면 단추가 화면 밖에 있다
  }
  const cancel = (focus: string): HTMLButtonElement => btn('취소', () => { closeOpen(); draw(focus); });
  /** 확인 한 번 — 묻는 말, (있으면) 달라지는 것 한 줄, 단추 둘. */
  function ask(id: string, focus: string, title: string, note: string, yes: string, run: () => Promise<unknown>, danger = true, o: { no?: string; onNo?: () => void; body?: HTMLElement; /** run 이 새 목록까지 그린다(change) — 다시 읽지 않는다. */ drawn?: true; who?: Who } = {}): void {
    const go = btn(yes, () => {
      if (busy) return;
      busy = true; go.disabled = true;
      run().then(() => { if (o.drawn) return; closeOpen(); return reload(focus); }, (e) => { go.disabled = false; toast('처리하지 못했습니다. ' + errText(e), true); }).finally(() => { busy = false; });
    }, danger ? 'btn-danger' : 'btn-primary');
    const no = cancel(focus);
    if (o.no) no.textContent = o.no;
    if (o.onNo) no.addEventListener('click', o.onNo);
    openAs(id, el('div', { class: 'v2ac-sub' }, el('b', { text: title }), o.body ?? null, note ? el('p', { text: note }) : null, el('div', { class: 'v2ac-end' }, no, go)), undefined, o.who);
  }
  /**
   * 로그인 한 줄 — Claude 는 받아 온 코드를 넣고, ChatGPT 는 보여 준 코드를 브라우저에 넣는다. start 가 절차를 돌리고 이 칸의 자리를 채운다.
   *  leave = 이 칸을 떠날 때(취소) 더 할 일 — 없으면 멈추기만 한다. done = 끝났을 때 다시 읽기 대신 할 일.
   */
  function flow(id: string, focus: string, key: PaneAi, start: (v: InlineLoginView) => { paste(code: string): Promise<void>; stop(): void; leave?(): void }, other?: () => void, done?: () => void): void {
    const page = el('a', { class: 'btn btn-ghost btn-sm', target: '_blank', rel: 'noopener noreferrer', text: '로그인 페이지 열기', 'aria-disabled': 'true' }) as HTMLAnchorElement;
    const say = el('p', { class: 'v2ac-say', role: 'status' });
    const retry = btn('다시 시도', () => run());
    const another = other ? btn('다른 방법으로 로그인', other) : null;
    const code = el('input', { class: 'input', type: 'text', placeholder: '로그인 후 나온 코드', 'aria-label': '로그인 후 나온 코드', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
    const put = btn('연결', () => { void submit(); }, 'btn-primary');
    const shown = el('code', { text: '…' });
    const copy = btn('복사', () => { void navigator.clipboard?.writeText(shown.textContent || '').then(() => toast('코드를 복사했습니다.'), () => toast('복사하지 못했습니다.', true)); });
    let handle: ReturnType<typeof start> | null = null;
    const fail = (m: string): void => { sayInto(say, m); retry.hidden = !m; if (another) another.hidden = !m; };
    async function submit(): Promise<void> {
      const v = code.value.trim();
      if (!v) { code.focus(); return; }
      put.disabled = true; put.textContent = '확인 중';
      try { await handle?.paste(v); } catch (e) { put.disabled = false; put.textContent = '연결'; fail(errText(e)); }
    }
    code.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void submit(); } };
    function run(): void {
      handle?.stop(); fail('');
      page.removeAttribute('href'); page.setAttribute('aria-disabled', 'true');
      code.value = ''; put.disabled = true; put.textContent = '연결'; copy.disabled = true; shown.textContent = '…';
      handle = start({
        url: (u) => { page.href = u; page.removeAttribute('aria-disabled'); if (key === 'claude') put.disabled = false; },
        code: (c) => { shown.textContent = c; copy.disabled = false; },
        needsPaste: () => { put.disabled = false; },
        done: () => { closeOpen(); toast(AI_BRAND[key] + '에 로그인했습니다.'); if (done) done(); else void reload(focus); },
        failed: (m) => { put.disabled = false; put.textContent = '연결'; fail(m); },
        stalled: () => { say.textContent = '로그인 페이지를 준비하고 있습니다.'; },
      });
    }
    const line = key === 'claude' ? [page, code, put] : [shown, copy, page];
    openAs(id, el('div', { class: 'v2ac-sub' }, el('div', { class: 'v2ac-fl' }, ...line, cancel(focus)), el('div', { class: 'v2ac-fl' }, say, retry, another)), () => (handle?.leave ? handle.leave() : handle?.stop()), brand(key));
    run();
  }

  // ── 줄 ──────────────────────────────────────────────────────────────────
  type Item = [string, () => void, 'red'?];
  function manage(id: string, name: string, items: Item[]): HTMLElement {
    const on = menu === id;
    const b = el('button', { type: 'button', class: 'btn btn-ghost btn-sm v2ac-mb', 'data-f': 'menu:' + id, 'aria-haspopup': 'menu', 'aria-expanded': String(on), 'aria-label': name + ' 관리',
      onclick: () => { menu = on ? '' : id; draw(); (on ? b0() : host.querySelector<HTMLElement>('.v2ac-mp button'))?.focus({ preventScroll: true }); } }, '관리');
    b.insertAdjacentHTML('beforeend', DOWN);
    const b0 = (): HTMLElement | null => host.querySelector(`[data-f="menu:${id}"]`);
    return el('div', { class: 'v2ac-mn' }, b, on ? el('div', { class: 'v2ac-mp', role: 'menu' },
      ...items.map(([text, run, red]) => el('button', { type: 'button', role: 'menuitem', class: red || '', text, onclick: () => { menu = ''; run(); } }))) : null);
  }
  function row(key: string, name: string, sub: HTMLElement | null, st: HTMLElement | null, acts: (HTMLElement | null)[], id = ''): HTMLElement {
    const on = !!id && open?.id === id;
    return el('li', {}, el('div', { class: 'v2ac-rw' }, logo(key), el('div', { class: 'v2ac-tx' }, el('div', {}, el('b', { text: name }), sub), st),
      el('div', { class: 'v2ac-ac' }, ...(on ? [] : acts))), on ? open!.node : null);
  }
  const brand = (key: PaneAi): Who => ({ key, name: AI_BRAND[key]! });
  /** 상자의 맨 아래 — 평소에는 단추들. 그 단추로 연 칸이 있으면 단추 대신 그 계정의 줄과 칸을 둔다. 어느 계정인지 고르는 중이면 칸만 선다. */
  function footRow(id: string, ...foot: (HTMLElement | null)[]): HTMLElement {
    if (open?.id !== id) return el('li', {}, el('div', { class: 'v2ac-ft' }, ...foot));
    const who = open.who;
    return who ? row(who.key, who.name, who.mail ?? null, null, [], id) : el('li', { class: 'v2ac-new' }, open.node);
  }

  // ── 내 계정(#6745) ────────────────────────────────────────────────────────
  const meId = (): string => String((state.me as { userId?: string } | null)?.userId || '');
  const CENTRAL: ImportDevice = { id: CENTRAL_DEVICE, name: '중앙 컴퓨터', online: true, local: false, central: true, harnesses: null, logins: null };
  /** 이 AI 의 중앙 로그인이 내 것인가 — 구성원마다 홈이 따로 없는 서버에서는 모두의 것이다. */
  const ownCentral = (key: PaneAi): boolean => accounts.find((a) => a.key === key)?.scope !== 'shared';
  /** 로그인을 마쳤다 — 새 목록을 읽고, 워크스페이스 계정이 하나도 없으면 승격할지 묻는다. 더한 계정이면 이름을 붙이는 칸으로 잇는다. */
  function loggedIn(find: (x: AccountItem) => boolean, added: boolean): void {
    void reload().then(() => {
      const x = view?.mine.find(find);
      if (!x || open || !alive()) return;
      const name = added ? (): void => rename(x, true) : undefined;
      if (view!.first && x.state === 'ready') promote(x, true, name); else name?.();
    });
  }
  /** 중앙 컴퓨터에 로그인한다 — 세션과 에이전트가 함께 쓰는 로그인이다. */
  function centralLogin(key: PaneAi, box: string): void {
    const p = providerOf(key);
    //  칸의 자리(box)는 내 목록의 줄이다 — 중앙 컴퓨터 탭의 줄과 헷갈리지 않게 그 이름으로 연다.
    sessionLogin({ ...CENTRAL, id: box }, key, box, true, () => loggedIn((x) => x.primary && x.provider === p, false));
  }
  /** 계정을 하나 더 둔다(x 가 있으면 그 계정에 다시 로그인한다). 중앙 컴퓨터의 로그인은 바뀌지 않는다. */
  function extraLogin(key: PaneAi, box: string, focus: string, x?: AccountItem): void {
    const at: Record<string, string> = { provider: providerOf(key), ...(x ? { id: x.id } : {}) };
    let tries = 0;
    const done = (): void => loggedIn((y) => y.id === at.id, !x);
    flow(box, focus, key, (v) => {
      const h = startInlineAiLogin(key, { ...v, manual: () => tokenBox(key, at, box, focus, done) }, { restart: tries++ > 0, purpose: 'headless', to: { base: ACCOUNTS + '/login', at, leaving: x ? {} : { fresh: true } }, alive });
      return { paste: h.paste, stop: h.stop, leave: () => h.settle?.() };   // 그만두면 서버의 로그인도 멈춘다 — 새로 더하던 것이면 흔적이 남지 않는다
    }, undefined, done);
  }
  /** 로그인을 대신 돌릴 자리가 없는 서버 — 로그인 도구가 준 것을 직접 받는다. */
  function tokenBox(key: PaneAi, at: Record<string, string>, box: string, focus: string, done: () => void): void {
    const claude = key === 'claude', label = claude ? 'claude setup-token 이 준 토큰' : 'auth.json 의 내용';
    const token = (claude ? el('input', { class: 'input', type: 'password', placeholder: 'sk-ant-oat01-…', 'aria-label': label, autocomplete: 'off', spellcheck: 'false' })
      : el('textarea', { class: 'input', rows: '3', placeholder: '{ "auth_mode": "chatgpt", … }', 'aria-label': label, spellcheck: 'false' })) as HTMLInputElement;
    const put = btn('연결', () => {
      if (!token.value.trim()) { token.focus(); return; }
      put.disabled = true;
      api(ACCOUNTS + '/login/token', { method: 'POST', body: JSON.stringify({ id: at.id, token: token.value.trim() }) }).then(() => { closeOpen(); toast(AI_BRAND[key] + '에 로그인했습니다.'); done(); }, (e) => { put.disabled = false; toast('로그인하지 못했습니다. ' + errText(e), true); });
    }, 'btn-primary');
    const how = claude ? ['터미널에서 ', el('code', { text: 'claude setup-token' }), '을 실행해 나온 토큰을 넣어 주세요.'] : ['터미널에서 ', el('code', { text: 'codex login' }), '을 마친 뒤 ', el('code', { text: '~/.codex/auth.json' }), '의 내용을 붙여넣어 주세요.'];
    openAs(box, el('div', { class: 'v2ac-sub' }, el('p', {}, ...how), el('div', { class: 'v2ac-fl' }, token, put, cancel(focus))), undefined, brand(key));
  }
  const addLogin = (key: PaneAi, box: string): void => { if (ownCentral(key) && !view?.mine.some((x) => x.primary && aiOf(x.provider) === key && x.state !== 'none')) centralLogin(key, box); else extraLogin(key, box, box); };
  function rename(x: Pick<AccountItem, 'id' | 'provider' | 'name'>, fresh = false, id = 'a:' + x.id): void {
    const focus = 'menu:' + id;
    const name = el('input', { class: 'input', type: 'text', maxlength: '60', placeholder: '예: 개인 Max', 'aria-label': BRAND[x.provider] + ' 계정의 이름', autocomplete: 'off', value: x.name ?? '' }) as HTMLInputElement;
    const save = btn('이름 저장', () => { save.disabled = true; change('/rename', { id: x.id, name: name.value }, focus).catch((e) => { save.disabled = false; toast('이름을 바꾸지 못했습니다. ' + errText(e), true); }); }, 'btn-primary');
    name.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); save.click(); } };
    const no = cancel(focus);
    if (fresh) no.textContent = '나중에';
    openAs(id, el('div', { class: 'v2ac-sub' }, el('div', { class: 'v2ac-fl' }, name, save, no)));
  }
  /** 승격 — 누르는 순간이 동의다. first = 워크스페이스 계정이 하나도 없어 로그인한 김에 묻는다. */
  function promote(x: AccountItem, first = false, then?: () => void, at = 'a:' + x.id): void {
    const ai = BRAND[x.provider], focus = at.startsWith('a:') ? 'menu:' + at : at, mail = el('span', { class: 'v2ac-ml' });
    if (!at.startsWith('a:')) readWhose(x, (t) => { mail.textContent = t; });
    ask(at, focus, first ? `이 ${ai}를 워크스페이스 계정으로도 쓸까요?` : `내 ${ai}를 워크스페이스 계정으로 승격할까요?`, promoteNote(x.provider), '승격',
      () => change('/share', { id: x.id }, focus).then(() => { toast(`내 ${ai}를 워크스페이스 계정으로 승격했습니다.`); then?.(); }), false, { drawn: true, who: { key: aiOf(x.provider), name: x.name || ai, mail }, ...(first ? { no: '나만 쓰기', ...(then ? { onNo: then } : {}) } : {}) });
  }
  const picker = (label: string, list: ReadonlyArray<{ value: string; text: string }>): HTMLSelectElement => el('select', { class: 'input', 'aria-label': label }, ...list.map((x) => el('option', { value: x.value, text: x.text }))) as HTMLSelectElement;
  function assign(x: AccountItem, agents: AccountsView['agents']): void {
    const id = 'a:' + x.id, pick = picker('에이전트', agents.map((a) => ({ value: a.key, text: a.name })));
    ask(id, 'menu:' + id, `내 ${BRAND[x.provider]}를 어느 에이전트에 할당할까요?`, assignNote(x.provider), '할당',
      () => change('/assign', { id: x.id, agent: pick.value }, 'menu:' + id).then(() => toast(`${agents.find((a) => a.key === pick.value)?.name ?? '에이전트'}에 할당했습니다.`)), false, { drawn: true, body: el('div', { class: 'v2ac-fl v2ac-pick' }, pick) });
  }
  /** 따로 연결해 둔 로그인이 무엇인지 — 이메일, 없으면(Claude 의 토큰에는 없다) 연결한 날. */
  function readKept(key: PaneAi, say: (v: string) => void): void {
    const since = connectedText(work?.harnesses.find((h) => h.key === key)?.connected_at);
    if (key === 'claude') say(since); else readMail(CENTRAL, key, (v) => say(v || since), true);
  }
  /** 이름 옆에 붙는 말 — 이름을 지은 계정이면 어느 AI 인지, 아니면 그 로그인의 이메일. */
  function readWhose(x: AccountItem, say: (v: string) => void): void {
    const key = aiOf(x.provider);
    if (x.name) say(BRAND[x.provider]); else if (x.via === 'stored') readKept(key, say); else if (x.primary && x.state !== 'none') readMail(CENTRAL, key, say);
  }
  /** 따로 해 두는 로그인만 새로 한다. */
  const keptLogin = (key: PaneAi, box: string, focus: string, done?: () => void): void => flow(box, focus, key, (v) => startInlineAiLogin(key, v, { restart: true, purpose: 'headless', alive }), undefined, done);
  /** 따로 연결해 둔 로그인만 지운다. 무엇을 지울지 읽지 못했으면 던진다 — 아무것도 바꾸지 않고 알린다. */
  async function dropKept(key: PaneAi): Promise<void> {
    if (!work) await loadWork();
    await api('/api/ui/me/credential/delete', { method: 'POST', body: JSON.stringify({ kind: work!.harnesses.find((h) => h.key === key)?.kind, scope_key: '' }) });
  }
  /** 따로 연결해 둔 것을 지우고 중앙 컴퓨터의 로그인을 쓴다. 서로 다른 계정일 수 있어 승격 · 할당은 서버가 다시 누르게 한다. */
  function toCentral(x: AccountItem): void {
    const id = 'a:' + x.id;
    ask(id, 'menu:' + id, `중앙 컴퓨터의 ${BRAND[x.provider]} 로그인으로 바꿀까요?`, '따로 연결해 둔 로그인은 지웁니다.' + (x.shared || x.agents.length ? ' 승격하거나 할당해 둔 것은 다시 해야 합니다.' : ''), '바꾸기', () => dropKept(aiOf(x.provider)));
  }
  /** 로그아웃 — 더한 계정은 목록에서 없앤다. 기본 로그인이면 중앙 컴퓨터의 것과 따로 연결해 둔 것을 모두 지운다(하나만 지우면 남은 것으로 계속 돈다). */
  function signOut(x: AccountItem): void {
    const id = 'a:' + x.id, key = aiOf(x.provider), ai = BRAND[x.provider];
    const used = [x.agents.length ? `${x.agents.map((a) => a.name).join(' · ')}에 할당한 것` : null, x.shared ? '워크스페이스 계정으로 승격한 것' : null].filter(Boolean).join('과 ');
    ask(id, 'menu:' + id, `${x.name || ai}에서 로그아웃할까요?`, [used ? `${used}도 풀립니다.` : '', x.primary ? '이 계정으로 하던 세션과 자료 정리도 멈춥니다.' : '이 계정으로 하던 일이 멈춥니다.'].filter(Boolean).join(' '), '로그아웃', async () => {
      if (!x.primary) { await change('/remove', { id: x.id }, 'add'); return; }
      if (!work) await loadWork();   // 따로 연결해 둔 것이 있는지 모른 채 지우지 않는다 — 읽지 못하면 아무것도 바꾸지 않고 알린다
      const use = work!.mine.ai[key], kept = use.state !== 'none' && !use.via_login;
      for (const a of x.agents) await api(ACCOUNTS + '/unassign', { method: 'POST', body: JSON.stringify({ id: x.id, agent: a.key }) });
      if (x.shared) await api(ACCOUNTS + '/unshare', { method: 'POST', body: JSON.stringify({ id: x.id }) });
      if (ownCentral(key) && (accounts.find((a) => a.key === key)?.loggedIn ?? x.via === 'home')) await api('/api/ui/me/ai-accounts/logout', { method: 'POST', body: JSON.stringify({ harness: key }) });
      if (kept) await dropKept(key);
    });
  }
  function mineRow(x: AccountItem, i: number, n: number, using: boolean): HTMLElement {
    const id = 'a:' + x.id, focus = 'menu:' + id, key = aiOf(x.provider), name = x.name || BRAND[x.provider], ids = view!.mine.map((y) => y.id);
    const kept = x.via === 'stored', central = ownCentral(key);
    const login = (): void => { if (!x.primary) extraLogin(key, id, focus, x); else if (central && !kept) centralLogin(key, id); else keptLogin(key, id, focus); };
    const mail = el('span'), sub = el('span', { class: 'v2ac-ml' }, n > 1 ? `${i + 1}순위` : '', mail);
    readWhose(x, (t) => { mail.textContent = t ? (n > 1 ? ' · ' : '') + t : ''; });
    const s = mineStatus(x, using), out = x.state === 'login' || x.state === 'none', free = view!.agents.filter((a) => a.provider === x.provider && !x.agents.some((b) => b.key === a.key && !b.changed));
    const items: Item[] = [];
    if (i > 0) items.push(['순서 올리기', () => tryChange('/order', { list: 'mine', ids: movedIds(ids, i, -1) }, focus)]);
    if (i < n - 1) items.push(['순서 내리기', () => tryChange('/order', { list: 'mine', ids: movedIds(ids, i, 1) }, focus)]);
    if (!out && free.length) items.push(['에이전트에 할당', () => assign(x, free)]);
    for (const a of x.agents) items.push([`${a.name} 할당 해제`, () => tryChange('/unassign', { id: x.id, agent: a.key }, focus)]);
    if (x.shared) items.push(['워크스페이스 계정에서 빼기', () => ask(id, focus, `내 ${BRAND[x.provider]}를 워크스페이스 계정에서 뺄까요?`, '이 계정으로 하던 다른 사람의 일이 멈춥니다.', '빼기', () => change('/unshare', { id: x.id }, focus), true, { drawn: true })]);
    else if (!out) items.push(['워크스페이스 계정으로 승격', () => promote(x)]);
    if (!x.primary) items.push(['이름 바꾸기', () => rename(x)]);
    if (!out) items.push(['계정 바꾸기', login]);
    //  중앙 로그인을 자료 정리에 쓰지 않는 곳이면 권하지 않는다 — 따로 해 둔 것을 지우면 정리가 멈춘다.
    if (kept && central && work?.session_login_allowed && accounts.find((a) => a.key === key)?.loggedIn === true) items.push(['중앙 컴퓨터의 로그인으로 바꾸기', () => toCentral(x)]);
    items.push(['로그아웃', () => signOut(x), 'red']);
    const pulled = out ? btn('다시 로그인', login, open ? 'btn-ghost' : 'btn-primary') : x.shared_changed ? btn('다시 승격', () => promote(x)) : x.agents.some((a) => a.changed) ? btn('다시 할당', () => assign(x, free)) : null;
    return row(key, name, sub, s ? status(s.tone, s.text) : null, [pulled, manage(id, name, items)], id);
  }
  /** 한도가 차도 다른 AI 로 넘어가지 않게 꺼 둔 사람에게만 — 넘어가는 것이 기본이라 다시 켜는 길만 남긴다(#6830). 켜면 없어진다. */
  function fallRow(): HTMLElement | null {
    const m = work?.mine;
    if (!m || m.fallback || PANE_AIS.some((k) => m.ai[k].state === 'none')) return null;
    const other = AI_BRAND[otherAi(m.default)];
    const sw = el('button', { type: 'button', role: 'switch', class: 'v2a-sw off', 'data-f': 'fall', 'aria-checked': 'false', 'aria-labelledby': 'v2ac-fall', onclick: () => {
      sw.disabled = true;
      void api('/api/ui/me/headless/prefs', { method: 'POST', body: JSON.stringify({ fallback: true }) }).then(() => { toast(`이제 자료 정리 중 한도가 차면 ${other}(으)로 바꿔 계속합니다.`); return reload('tab:mine'); }, (e) => { toast('설정을 저장하지 못했습니다. ' + errText(e), true); draw('fall'); });
    } }) as HTMLButtonElement;
    return el('div', { class: 'v2ac-swr' }, el('b', { id: 'v2ac-fall', text: `자료 정리 중 한도 초과 시 ${other} 사용` }), sw);
  }
  function separateRow(): HTMLElement | null {
    const bad = separateTrouble(work, view?.workspace ?? null, asked), id = 'own';
    if (!bad) return null;
    const choose = (): void => openAs(id, el('div', { class: 'v2ac-sub' }, el('b', { text: '어느 계정으로 로그인할까요?' }), el('div', { class: 'v2ac-end' }, cancel(id), ...PANE_AIS.map((k) => btn(AI_BRAND[k]!, () => keptLogin(k, id, id, () => { void reload('tab:mine'); }))))));
    return row('person', '자료 정리용 로그인', null, status('bad', bad), [btn('로그인', choose, 'btn-ghost', id)], id);
  }
  function mineView(): HTMLElement {
    if (viewErr) return viewNote(viewErr);
    if (!view) return skeleton('AI 계정을 불러오는 중');
    const list = view.mine, using = inUse(list), none = PANE_AIS.filter((k) => !list.some((x) => aiOf(x.provider) === k));
    const rows = list.map((x, i) => mineRow(x, i, list.length, i === using));
    //  로그인한 적이 없는 AI — 줄에서 바로 로그인한다.
    none.forEach((k, i) => { const id = 'new:' + k; rows.push(row(k, AI_BRAND[k]!, null, null, [btn('로그인', () => addLogin(k, id), !list.length && i === 0 && !open ? 'btn-primary' : 'btn-ghost', id)], id)); });
    const choose = (): void => openAs('add', el('div', { class: 'v2ac-sub' }, el('b', { text: '어느 계정을 추가할까요?' }), el('div', { class: 'v2ac-end' }, cancel('add'), ...PANE_AIS.map((k) => btn(AI_BRAND[k]!, () => addLogin(k, 'add'))))));
    const foot = list.length ? footRow('add', btn('계정 추가', choose, 'btn-ghost', 'add')) : null;
    return el('div', { class: 'v2ac-bx' }, el('ul', {}, ...rows, separateRow(), foot), fallRow());
  }

  // ── 내 컴퓨터의 로그인 ─────────────────────────────────────────────────────
  function sessionRow(d: ImportDevice, key: PaneAi): HTMLElement {
    const id = d.id + ':' + key, name = AI_BRAND[key]!, focus = 'menu:' + id;
    const a = accounts.find((r) => r.key === key);
    const installed = d.central ? a?.installed !== false : d.harnesses ? d.harnesses.includes(key) : true;
    const on = d.central ? a?.loggedIn ?? null : deviceLogin(d, key);
    const pc = d.local ? pcLogin() : null;
    const can = d.central ? !!a && installed : d.local ? typeof pc?.aiPcLogin === 'function' : d.remoteAi === true;
    if (!d.online) return row(key, name, null, status('off', '꺼져 있음'), []);
    const login = (): void => sessionLogin(d, key, id, installed);
    //  내 컴퓨터의 격리 실행 — 따로 로그인하지 않아도 위의 내 계정으로 돈다. 다른 계정을 쓰고 싶을 때만 여기서 로그인한다.
    if (installed && d.lent?.includes(key)) return row(key, name, el('span', { class: 'v2ac-ml', text: '중앙 컴퓨터의 내 로그인을 사용합니다' }), null, [can ? manage(id, name, [['다른 계정으로 로그인', login]]) : null], id);
    if (on === true) {
      const mail = el('span', { class: 'v2ac-ml' });
      if (d.central && a?.scope === 'shared') mail.textContent = '이 서버 공용 계정'; else readMail(d, key, mail);
      const items: Item[] = [];
      if (can && (d.central || d.local)) items.push(['계정 바꾸기', login]);
      if (d.central ? showAiLogout(a) : d.local ? typeof pc?.aiPcLogout === 'function' : can) items.push(['로그아웃', () => logout(d, key, id), 'red']);
      return row(key, name, mail, null, [items.length ? manage(id, name, items) : null], id);
    }
    if (!can) return row(key, name, null, status('off', installed ? '로그인 안 됨' : '설치 안 됨'), []);
    return row(key, name, null, null, [btn(installed ? '로그인' : '설치', login, 'btn-ghost', focus)], id);
  }
  function logout(d: ImportDevice, key: PaneAi, id: string): void {
    const name = AI_BRAND[key]!;
    ask(id, 'menu:' + id, `${d.local ? '이 컴퓨터' : d.name}의 ${name}에서 로그아웃할까요?`, d.central ? '이 로그인으로 하던 자료 가져오기와 정리도 멈춥니다.' : '', '로그아웃', async () => {
      if (d.central) { await api('/api/ui/me/ai-accounts/logout', { method: 'POST', body: JSON.stringify({ harness: key }) }); return; }
      if (!d.local) { await runOnDevice(d, key, 'logout', () => true); return; }
      const r = await pcLogin()!.aiPcLogout!({ harness: key });
      if (!r.ok && !r.cancelled) throw new Error(r.error || '로그아웃하지 못했습니다.');
    });
  }
  function sessionLogin(d: ImportDevice, key: PaneAi, id: string, installed: boolean, done?: () => void): void {
    const focus = 'menu:' + id;
    if (d.central) {
      const a = accounts.find((r) => r.key === key) ?? { key, label: AI_BRAND[key]!, loggedIn: null } as AiAccountRow;
      if (!confirmSharedLogin(a)) return;
      //  화면 안 로그인이 막히면(주소가 안 옴 · 이 서버에서 못 돌림) 터미널까지 있는 종전 칸으로 옮긴다 — 막다른 자리를 만들지 않는다.
      const classic = (): void => { const p = aiLoginPanel(a, () => { closeOpen(); if (done) { done(); return Promise.resolve(); } return reload(focus); }, { guide: true, central: true }); openAs(id, el('div', { class: 'v2ac-sub' }, p.panel, el('div', { class: 'v2ac-end' }, cancel(focus))), undefined, brand(key)); p.run(true); };
      flow(id, focus, key, (v) => startInlineAiLogin(key, v, { restart: true, purpose: 'login', alive }), classic, done);
      return;
    }
    if (d.local && !installed) {
      const p = aiLoginPanel({ key, label: AI_BRAND[key]!, loggedIn: false } as AiAccountRow, () => { closeOpen(); return reload(focus); }, { guide: true });
      openAs(id, el('div', { class: 'v2ac-sub' }, p.panel, el('div', { class: 'v2ac-end' }, cancel(focus)))); p.run(true);
      return;
    }
    if (d.local) {
      const pc = pcLogin()!;
      let stopped = false;
      openAs(id, el('div', { class: 'v2ac-sub' }, el('div', { class: 'v2ac-fl' }, el('p', { class: 'v2ac-say', role: 'status', text: '열린 브라우저에서 로그인해 주세요.' }), cancel(focus))),
        () => { stopped = true; void pc.aiLoginCancel?.().catch(() => { /* 이미 끝남 */ }); });
      pc.aiPcLogin!({ harness: key }).then((r) => {
        if (stopped) return;
        stopped = true; open = null;
        if (r.ok) toast(AI_BRAND[key] + '에 로그인했습니다.'); else if (!r.cancelled) toast('로그인하지 못했습니다. ' + (r.error || ''), true);
        void reload(focus);
      }, (e) => { if (!stopped) { stopped = true; open = null; toast('로그인하지 못했습니다. ' + errText(e), true); void reload(focus); } });
      return;
    }
    void (async () => {
      //  공유 기기 — 내 로그인이 남의 손이 닿는 컴퓨터에 저장된다. 이것만은 먼저 묻는다.
      if (d.memberProfile && !await confirmDialog({ title: `${d.name}에 로그인할까요?`, message: '내 로그인 정보가 이 공유 컴퓨터에 저장됩니다. 이 컴퓨터의 관리자가 접근할 수 있습니다.', confirmText: '로그인' })) return;
      if (!alive()) return;
      if (!installed) { deviceInstall(d, key, id); return; }
      deviceLoginFlow(d, key, id);
    })();
  }
  function deviceInstall(d: ImportDevice, key: PaneAi, id: string): void {
    const focus = 'menu:' + id;
    let on = true;
    openAs(id, el('div', { class: 'v2ac-sub' }, el('div', { class: 'v2ac-fl' }, el('p', { class: 'v2ac-say', role: 'status', text: '설치하고 있습니다.' }), cancel(focus))), () => { on = false; });
    runOnDevice(d, key, 'install', () => on && alive()).then(() => reload().then(() => { if (on && alive()) deviceLoginFlow(d, key, id); }),
      (e) => { if (!on) return; closeOpen(); toast('설치하지 못했습니다. ' + errText(e), true); draw(focus); });
  }
  function deviceLoginFlow(d: ImportDevice, key: PaneAi, id: string): void {
    flow(id, 'menu:' + id, key, (v) => {
      let on = true, send: ((code: string) => void) | null = null;
      runOnDevice(d, key, 'login', () => on && alive(), (r, submit) => { if (r.url) v.url(r.url); if (r.code) v.code(r.code); if (r.paste) { send = submit; v.needsPaste(); } })
        .then(() => { if (on) v.done(); }, (e) => { if (on) v.failed(errText(e)); });
      return { paste: async (code) => { if (!send) throw new Error('잠시 후 다시 눌러 주세요.'); send(code); }, stop: () => { on = false; } };
    });
  }
  function devicesView(): HTMLElement | null {
    if (sessionsErr) return errorNote(sessionsErr, '컴퓨터를 불러오지 못했습니다');
    const d = devices.find((x) => x.id === device);
    if (!d) return sessionsRead ? null : skeleton('컴퓨터를 불러오는 중');
    const pick = (id: string): void => { closeOpen(); menu = ''; device = id; draw('pc:' + id); };
    const tabs = el('div', { class: 'v2ac-pcs', role: 'tablist', 'aria-label': '컴퓨터' }, ...devices.map((x) => el('button', {
      type: 'button', role: 'tab', class: x.online ? '' : 'off', 'data-f': 'pc:' + x.id, 'aria-selected': String(x.id === device), tabindex: x.id === device ? '0' : '-1',
      text: x.local ? '이 컴퓨터' : x.name, onclick: () => pick(x.id) })));
    arrows(tabs, devices.map((x) => () => pick(x.id)));
    const hint = d.hostNode
      ? '중앙 컴퓨터에서 로그인한 AI는 여기서 다시 로그인할 필요가 없습니다. 이 격리 환경에서 따로 로그인하면 그 계정을 우선 사용합니다.'
      : '이 컴퓨터에서 직접 실행할 때는 AI마다 따로 로그인해야 합니다.';
    return el('div', {}, tabs,
      d.central || d.memberProfile ? null : el('p', { class: 'v2ac-guide', text: hint }),
      el('div', { class: 'v2ac-bx', role: 'tabpanel' }, el('ul', {}, ...PANE_AIS.map((k) => sessionRow(d, k)))));
  }
  function mineTab(): HTMLElement {
    const pcs = devicesView();
    return el('div', {}, el('section', { class: 'v2ac-sec' }, el('h4', { text: '내 계정' }), mineView()), pcs ? el('section', { class: 'v2ac-sec' }, el('h4', { text: '내 컴퓨터의 로그인' }), pcs) : null);
  }

  // ── 자료 정리 담당 ────────────────────────────────────────────────────────
  function dutySection(w: WorkAccounts): HTMLElement {
    const off = !w.is_admin, mine = PANE_AIS.filter((k) => w.mine.ai[k].state !== 'none');
    const take = (): void => {
      //  쓸 로그인이 하나도 없으면 맡아도 일이 멈춘다(서버도 거절한다 — headless-connect NO_LOGIN). 로그인할 자리로 보낸다.
      if (!mine.length && !w.mine.spares?.length) {
        asked = true; show('mine', true);
        const own = host.querySelector<HTMLElement>('[data-f="own"]');
        own?.focus({ preventScroll: true });
        toast(own ? '먼저 자료 정리용 계정에 로그인해 주세요.' : '먼저 Claude나 ChatGPT에 로그인해 주세요.', true);
        return;
      }
      //  관리 권한이 없는 로그인(데스크톱 앱)은 빈 자리를 채우는 것까지만 된다.
      ask('duty', 'duty', '자료 정리에 내 계정을 쓸까요?', takeNote(mine), '내가 맡기', () => api('/api/ui/me/headless/runner' + (w.can_change_runner ? '/replace' : ''), { method: 'POST', body: '{}' }), false);
    };
    const line = (t: TeamAccount, act: HTMLElement | null, id: string): HTMLElement => {
      const bad = view || viewErr ? dutyTrouble(t, view?.workspace ?? null) : null;
      return row('person', `${t.name}님`, t.partial ? el('span', { class: 'v2ac-ml', text: '일부 작업' }) : null, bad ? status('bad', bad) : null, [act], id);
    };
    const main = w.team.find((t) => !t.partial), can = w.can_change_runner || (w.is_admin && w.runner.source === 'default');
    const act = can && !w.runner.is_me ? btn('내가 맡기', take, 'btn-ghost', 'duty') : null;
    const rows = [main ? line(main, act, 'duty') : row('person', '정하지 않음', null, null, [act], 'duty'), ...w.team.filter((t) => t.partial).map((t) => line(t, null, ''))];
    return el('section', { class: 'v2ac-sec' + (off ? ' off' : '') }, el('h4', {}, '자료 정리 담당', off ? el('span', { class: 'v2ac-only', text: '관리자만' }) : null), el('div', { class: 'v2ac-bx' }, el('ul', {}, ...rows)), seat);
  }
  // ── 워크스페이스 계정(#6745) ─────────────────────────────────────────────────
  function keyForm(has: boolean, box: string, focus: string): void {
    const key = el('input', { class: 'input', type: 'password', placeholder: 'sk-ant-…', 'aria-label': 'Anthropic API 키', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
    const put = btn(has ? '바꾸기' : '추가', () => {
      if (!key.value.trim()) { key.focus(); return; }
      put.disabled = true;
      void (async () => {
        //  저장은 이름과 덧붙은 값(Anthropic 워크스페이스 ID)까지 통째로 바꾼다 — 키만 바꾸는 것이라 적혀 있던 것을 다시 싣는다.
        const old = has ? ((await api('/api/ui/org/credentials') as { credentials?: Array<{ kind: string; scope_key?: string; member?: string | null; label?: string | null; meta?: unknown }> }).credentials ?? []).find((c) => c.kind === KEY_KIND && !c.scope_key && !c.member) : null;
        await api('/api/ui/org/credential', { method: 'POST', body: JSON.stringify({ kind: KEY_KIND, scope_key: '', secret: key.value.trim(), ...(old ? { label: old.label ?? '', meta: old.meta ?? {} } : {}) }) });
      })().then(() => { closeOpen(); toast(has ? 'API 키를 바꿨습니다.' : 'API 키를 추가했습니다.'); return reload(focus); }, (e) => { put.disabled = false; toast('API 키를 저장하지 못했습니다. ' + errText(e), true); });
    }, 'btn-primary');
    key.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); put.click(); } };
    openAs(box, el('div', { class: 'v2ac-sub' }, el('div', { class: 'v2ac-fl' }, key, put, cancel(focus))), undefined, { key: 'key', name: 'API 키' });
  }
  function workspaceRow(x: WorkspaceItem, i: number, v: AccountsView, using: boolean): HTMLElement {
    const icon = x.kind === 'key' ? 'key' : aiOf(x.provider);
    if (!v.is_admin) return row(icon, accountName(x), null, null, []);
    const id = 'w:' + x.id, focus = 'menu:' + id, n = v.workspace.length, ids = v.workspace.map((y) => y.id!), name = accountName(x), key = x.kind === 'key';
    const sub = [n > 1 ? `${i + 1}순위` : null, x.owner_name ? x.name : null, key && v.daily_tokens ? `앱마다 하루 ${countText(v.daily_tokens)} 토큰까지` : null].filter(Boolean).join(' · ');
    const bad = troubleText(x.state, x.until), st = bad ? status(x.state === 'unknown' ? 'off' : 'bad', bad) : using ? status('on', '사용 중') : null;
    const items: Item[] = [];
    if (i > 0) items.push(['순서 올리기', () => tryChange('/order', { list: 'workspace', ids: movedIds(ids, i, -1) }, focus)]);
    if (i < n - 1) items.push(['순서 내리기', () => tryChange('/order', { list: 'workspace', ids: movedIds(ids, i, 1) }, focus)]);
    if (key) {
      if (hasScope('admin')) items.push(['키 바꾸기', () => keyForm(true, id, focus)], ['키 지우기', () => ask(id, focus, 'API 키를 지울까요?', '이 키로 하던 일이 멈춥니다.', '지우기', () => api('/api/ui/org/credential/delete', { method: 'POST', body: JSON.stringify({ kind: KEY_KIND, scope_key: '' }) })), 'red']);
    } else {
      if (!x.owner || x.owner === meId()) items.push(['이름 바꾸기', () => rename({ id: x.id!, provider: x.provider, name: x.name }, false, id)]);
      items.push(['목록에서 빼기', () => ask(id, focus, `${name}를 워크스페이스 계정에서 뺄까요?`, x.owner ? '이 계정으로 하던 다른 사람의 일이 멈춥니다.' : '이 계정으로 하던 일이 멈추고, 저장해 둔 로그인도 지워집니다.', '빼기', () => change('/unshare', { id: x.id }, 'ws:add'), true, { drawn: true }), 'red']);
    }
    return row(icon, name, sub ? el('span', { class: 'v2ac-ml', text: sub }) : null, st, [items.length ? manage(id, name, items) : null], id);
  }
  function workspaceSection(): HTMLElement {
    const off = view ? !view.is_admin : work ? !work.is_admin : false, title = el('h4', {}, '워크스페이스 계정', off ? el('span', { class: 'v2ac-only', text: '관리자만' }) : null);
    const wrap = (body: HTMLElement): HTMLElement => el('section', { class: 'v2ac-sec' + (off ? ' off' : '') }, title,
      view?.is_admin && !viewErr ? el('p', { class: 'v2ac-guide', text: '내 계정을 승격하면 다시 로그인할 필요가 없습니다. 다른 구성원의 작업도 이 계정의 한도를 사용합니다.' }) : null, body);
    if (viewErr) return wrap(viewNote(viewErr));
    if (!view) return wrap(skeleton('AI 계정을 불러오는 중'));
    const v = view, list = v.workspace, using = inUse(list), rows = list.map((x, i) => workspaceRow(x, i, v, i === using));
    if (!v.is_admin) return wrap(el('div', { class: 'v2ac-bx' }, el('ul', {}, ...(rows.length ? rows : [row('', '없음', null, null, [])]))));
    const free = v.mine.filter((x) => !x.shared && x.state === 'ready'), box = 'ws:add', label = (x: AccountItem): string => `내 ${x.name || BRAND[x.provider]}`;
    const mine = (): void => {
      if (free.length === 1) { promote(free[0]!, false, undefined, box); return; }
      openAs(box, el('div', { class: 'v2ac-sub' }, el('b', { text: '어느 계정을 승격할까요?' }), el('div', { class: 'v2ac-end' }, cancel(box), ...free.map((x) => btn(label(x), () => promote(x, false, undefined, box))))));
    };
    const foot = [free.length ? btn('내 계정 승격', mine, 'btn-ghost', box) : null, hasScope('admin') && !list.some((x) => x.kind === 'key') ? btn('API 키 추가', () => keyForm(false, box, box)) : null].filter((b): b is HTMLButtonElement => !!b);
    return wrap(el('div', { class: 'v2ac-bx' }, el('ul', {}, ...rows, list.length && !foot.length ? null : footRow(box, list.length ? null : el('b', { text: '워크스페이스 계정 없음' }), ...foot))));
  }
  function workspaceTab(): HTMLElement {
    return el('div', {}, workspaceSection(), workErr ? errorNote(workErr, '자료 정리 담당을 불러오지 못했습니다') : work ? dutySection(work) : skeleton('자료 정리 담당을 불러오는 중'));
  }

  // ── 그리기 ────────────────────────────────────────────────────────────────
  function arrows(list: HTMLElement, go: (() => void)[]): void {
    list.addEventListener('keydown', (e) => {
      const at = Array.from(list.children).indexOf(e.target as Element);
      if (at < 0 || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
      e.preventDefault();
      go[(at + (e.key === 'ArrowRight' ? 1 : go.length - 1)) % go.length]!();
    });
  }
  function show(next: AiAccountTab, focus = false): void {
    if (next !== tab) { closeOpen(); menu = ''; }
    tab = next; draw(focus ? 'tab:' + next : '');
  }
  function draw(focus = ''): void {
    const admin = view ? view.is_admin : work ? work.is_admin : true;
    const one = (k: AiAccountTab, text: string, off = false): HTMLElement => el('button', { type: 'button', role: 'tab', 'data-f': 'tab:' + k, 'aria-selected': String(tab === k), tabindex: tab === k ? '0' : '-1', onclick: () => show(k, true) }, el('span', { class: off ? 'off' : '', text }));
    const tabs = el('div', { class: 'v2ac-tabs', role: 'tablist', 'aria-label': '누구의 계정인가' }, one('mine', '내 계정'), one('workspace', '워크스페이스 계정', !admin));
    arrows(tabs, [() => show('mine', true), () => show('workspace', true)]);
    host.replaceChildren(tabs, tab === 'mine' ? mineTab() : workspaceTab());
    if (focus) (host.querySelector<HTMLElement>(`[data-f="${CSS.escape(focus)}"]`))?.focus({ preventScroll: true });
  }
  host.classList.add('v2ac');
  const outside = (e: Event): void => {
    if (!alive()) { document.removeEventListener('mousedown', outside); return; }
    if (menu && !(e.target as Element | null)?.closest?.('.v2ac-mn')) { menu = ''; draw(); }
  };
  document.addEventListener('mousedown', outside);
  //  초점이 메뉴 밖에 있어도(마우스로 연 뒤) Escape 는 메뉴부터 닫는다 — 창은 메뉴가 열려 있으면 넘긴다(me-modal onKey).
  const esc = (e: KeyboardEvent): void => {
    if (!alive()) { document.removeEventListener('keydown', esc); return; }
    if (e.key === 'Escape' && menu) { const f = 'menu:' + menu; menu = ''; draw(f); }
  };
  document.addEventListener('keydown', esc);
  const off = computerBridge()?.onChange(() => { if (!alive()) { off?.(); return; } if (!open && !busy && !menu) void reload(); });
  draw();
  void reload();
  return { show: (t) => show(t) };
}

/** 내가 Claude 에 연결한 앱(#4213) — 내 기록만 읽는다. 읽지 못하면 그리지 않는다. */
async function connectedApps(host: HTMLElement): Promise<void> {
  interface Mine { member_id?: string; scan?: { scanned_at?: string; ok?: boolean; error?: string | null } | null; connectors?: Array<{ app: string; status: string }> }
  const me = String((state.me as { userId?: string } | null)?.userId || '');
  let r: { policy?: { allowed?: boolean; state?: string }; members?: Mine[] } | null = null;
  try { r = await api('/api/ui/member-ai-connectors?member_id=' + encodeURIComponent(me)); } catch (_) { /* 아래에서 접는다 */ }
  if (!Array.isArray(r?.members)) { host.replaceChildren(); return; }
  const m = r.members.find((x) => String(x.member_id) === me), scan = m?.scan ?? null, list = (m?.connectors ?? []).filter((c) => c.status !== 'removed');
  const policy = r.policy?.state ?? (r.policy?.allowed === false ? 'blocked' : 'allowed');
  const check = button('새로 확인', async () => {
    const out = await api('/api/ui/me/ai-connectors/refresh', { method: 'POST', body: '{}' }) as { skipped?: string; record?: { scan?: { ok?: boolean; error?: string } } }, s = out?.record?.scan;
    toast(out?.skipped === 'recent' ? '조금 전에 확인한 결과입니다.' : out?.skipped ? '설정을 읽지 못해 확인하지 않았습니다. 잠시 뒤 다시 시도하세요.' : s?.ok === false ? scanErrorText(s.error) : '연결한 앱을 새로 확인했습니다.', s?.ok === false);
    await connectedApps(host);
  }, '', { disabled: policy !== 'allowed' });
  paint(host, group('Claude에 연결한 앱', { note: scan?.scanned_at ? relTime(scan.scanned_at) + ' 확인' : null, right: check, help: policy === 'blocked' ? '관리자가 Claude에 연결한 앱을 쓰지 않도록 설정했습니다.' : null },
    list.map((c) => setRow(c.app, null, c.status === 'connected' ? null : dot(CLAUDE_CONNECTOR_STATUS_LABEL[c.status] || '상태 모름', 'warn'))),
    scan?.ok === false ? none(scanErrorText(scan.error)) : list.length ? null : none(scan ? '연결한 앱 없음' : '아직 확인하지 않음')));
}

/** [나 ▸ AI 계정] 맨 아래(#6702 — 종전 [고급 설정] 맨 위) — 자주 쓰지 않는 것: 로그인 정보 직접 넣기 · (관리자) 중앙 컴퓨터의 로그인을 자료 정리에도 쓰기 · Claude 에 연결한 앱. */
export function aiAccountAdvanced(pasteToken: (h: { key: string; label: string; kind: string }) => void): HTMLElement {
  const login = el('div') as HTMLElement, apps = el('div') as HTMLElement;
  void (api('/api/ui/me/headless?detail=1') as Promise<WorkAccounts>).then((w) => paint(login,
    group('로그인 정보 직접 넣기', { help: '브라우저 로그인이 안 될 때만 씁니다.' },
      (w.harnesses ?? []).map((h) => setRow(AI_BRAND[h.key] || h.key, null, button('넣기', () => pasteToken(h), '', { label: `${AI_BRAND[h.key] || h.key} 로그인 정보 넣기` })))),
    group('', null, w.can_change_runner ? setRow('중앙 컴퓨터의 로그인을 자료 정리에 사용', { sub: '끄면 자료 정리 담당자가 별도로 로그인해야 할 수 있습니다.' },
      toggle(!!w.session_login_allowed, (allowed) => api('/api/ui/org/context-job/session-login', { method: 'POST', body: JSON.stringify({ allowed }) }))) : null)),
  () => { /* 이 칸이 없어도 위 계정 목록은 그대로 쓴다 */ });
  void connectedApps(apps);
  return el('div', { class: 'v2ac-adv' }, login, apps);
}
