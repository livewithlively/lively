// v2/ai-account-pane.ts — [환경설정 ▸ AI 계정] (#6657 원준 2026-12-21).
//
//  AI 계정이 쓰이는 곳은 둘이고 로그인도 따로다. 그래서 화면도 둘로 가른다(같은 표에 나란히 두면 하나를 바꾸면 다른 하나도 바뀐다고 읽힌다):
//   · AI 세션 — 내가 여는 세션. 로그인은 컴퓨터마다 따로라 컴퓨터를 탭으로 고른다.
//   · 팀 워크스페이스 관리 · 자동 실행 업무 — 사람이 안 보는 동안 도는 일. 따로 연결한 계정으로 돈다.
//  ⚠ 이 창의 디자인 규칙(지식 settings-modal-design-rule-6657): 이름 · 상태 · 단추만 둔다. 설명 문장을 붙이지 않는다.
//    한 줄에 단추 하나([관리 ▾] 안에 나머지), 파란 채운 단추는 화면에 많아야 하나, 상태는 점 + 짧은 말.
//  로그인 절차(주소 · 코드 · 폴링)는 여기서 만들지 않는다 — 중앙 컴퓨터와 자동 실행은 lib/ai-login-inline, 다른 컴퓨터는 device-ai-panel 의 것을 부른다.
import { api, el, errorNote, state, toast } from '../core.js';
import { confirmDialog, skeleton } from '../ui-primitives.js';
import { aiLoginPanel, confirmSharedLogin } from '../ai-login-panel.js';
import { AI_BRAND, AI_LOGO } from '../lib/ai-logos.js';
import { startInlineAiLogin, type InlineLoginView } from '../lib/ai-login-inline.js';
import { showAiLogout } from '../lib/ai-account-view.js';
import { myServiceSeatNotice } from '../lib/ai-service-seat.js';
import { boundElsewhere, readComputerState, type ComputerState } from '../lib/computer-rules.js';
import { CENTRAL_DEVICE, deviceLogin, readImportDevices, type ImportDevice } from '../lib/import-devices.js';
import {
  limitText, movedIds, newSharedId, otherAi, PANE_AIS, SHARED_BASE, SHARED_CAUTION, sharedInUse, sharedName, workTabParts,
  type PaneAi, type SharedAccounts, type SharedSubscription, type TeamAccount, type WorkAccounts,
} from '../lib/ai-account-pane-view.js';
import { computerBridge } from './me-computer.js';
import { runOnDevice } from './device-ai-panel.js';
import type { AiAccountRow } from './onboarding-ai.js';

export type AiAccountTab = 'sessions' | 'work';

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
  i.innerHTML = AI_LOGO[key] || '';   // 정적 문자열(lib/ai-logos.ts)
  return i;
};
const status = (kind: 'on' | 'bad' | 'off', text: string): HTMLElement => el('span', { class: 'v2ac-st ' + kind, text });
const errText = (e: unknown): string => String((e as Error)?.message || e);
const DOWN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg>';

/** 줄 아래에 한 번에 하나만 펼쳐지는 칸(로그인 · 확인). 다시 그려도 같은 노드를 붙인다 — 받은 주소와 치던 코드를 지키려고. */
interface Open { id: string; node: HTMLElement; stop(): void }

export function mountAiAccountPane(host: HTMLElement, o: { tab?: AiAccountTab } = {}): { show(tab: AiAccountTab): void } {
  let tab: AiAccountTab = o.tab ?? 'sessions';
  let devices: ImportDevice[] = [];
  let accounts: AiAccountRow[] = [];
  let localNode: string | undefined;
  let device = '';
  let work: WorkAccounts | null = null;
  let sessionsErr: unknown = null, workErr: unknown = null, loaded = false;
  let open: Open | null = null, menu = '', busy = false;
  let seat: HTMLElement | null = null;
  let shared: SharedAccounts | null = null, sharedErr: unknown = null;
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
    //  이 앱이 이 워크스페이스에 붙어 있을 때만 «이 컴퓨터» 다(가져오기의 기기 목록과 같은 판정 — import-device-ai loadFacts).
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
    devices = [...list, { id: CENTRAL_DEVICE, name: '중앙 컴퓨터', online: true, local: false, central: true, harnesses: null, logins: null }];
    if (!devices.some((d) => d.id === device)) device = devices.find((d) => d.local)?.id ?? CENTRAL_DEVICE;
  }
  async function loadWork(): Promise<void> {
    work = await api('/api/ui/me/headless?detail=1') as WorkAccounts;
    const me = String((state.me as { userId?: string } | null)?.userId || '');
    seat = await myServiceSeatNotice(me, () => { void reload(); }).catch(() => null);
    shared = null; sharedErr = null;
    if (work.is_admin) await api(SHARED_BASE).then((r) => { shared = r as SharedAccounts; }, (e) => { sharedErr = (e as { status?: number })?.status === 403 ? null : e; });
  }
  async function reload(focus = ''): Promise<void> {
    mails.clear();
    const [s, w] = await Promise.allSettled([loadSessions(), loadWork()]);
    sessionsErr = s.status === 'rejected' ? s.reason : null;
    workErr = w.status === 'rejected' ? w.reason : null;
    loaded = true;
    if (alive()) draw(focus);
  }
  function readMail(d: ImportDevice, key: PaneAi, put: HTMLElement): void {
    const id = d.id + ':' + key;
    if (mails.has(id)) { put.textContent = mails.get(id) || ''; return; }
    const q = new URLSearchParams({ ai: key });
    if (!d.central) {
      const node = d.local ? localNode : d.id;
      if (!node) return;
      q.set('node', node);
      if (d.memberProfile) q.set('memberProfile', 'true');
    }
    void api('/api/ui/me/ai-accounts/identity?' + q).then((r) => (typeof r?.identity === 'string' ? r.identity as string : null), () => null)
      .then((v) => { mails.set(id, v); if (put.isConnected) put.textContent = v || ''; });
  }

  // ── 펼침 칸 ──────────────────────────────────────────────────────────────
  function openAs(id: string, node: HTMLElement, stop: () => void = () => { /* 멈출 것 없음 */ }): void {
    closeOpen(); menu = '';
    open = { id, node, stop };
    draw();
    node.querySelector<HTMLElement>('input:not(:disabled), button:not(:disabled), a')?.focus({ preventScroll: true });
  }
  const cancel = (focus: string): HTMLButtonElement => btn('취소', () => { closeOpen(); draw(focus); });
  /** 확인 한 번 — 묻는 말, (있으면) 달라지는 것 한 줄, 단추 둘. */
  function ask(id: string, focus: string, title: string, note: string, yes: string, run: () => Promise<unknown>, danger = true): void {
    const go = btn(yes, () => {
      if (busy) return;
      busy = true; go.disabled = true;
      run().then(() => { closeOpen(); return reload(focus); }, (e) => { go.disabled = false; toast(errText(e), true); }).finally(() => { busy = false; });
    }, danger ? 'btn-danger' : 'btn-primary');
    openAs(id, el('div', { class: 'v2ac-sub' }, el('b', { text: title }), note ? el('p', { text: note }) : null, el('div', { class: 'v2ac-end' }, cancel(focus), go)));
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
    const fail = (m: string): void => { say.textContent = m; retry.hidden = !m; if (another) another.hidden = !m; };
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
    openAs(id, el('div', { class: 'v2ac-sub' }, el('div', { class: 'v2ac-fl' }, ...line, cancel(focus)), el('div', { class: 'v2ac-fl' }, say, retry, another)), () => (handle?.leave ? handle.leave() : handle?.stop()));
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

  // ── AI 세션 ──────────────────────────────────────────────────────────────
  function sessionRow(d: ImportDevice, key: PaneAi): HTMLElement {
    const id = d.id + ':' + key, name = AI_BRAND[key]!, focus = 'menu:' + id;
    const a = accounts.find((r) => r.key === key);
    const installed = d.central ? a?.installed !== false : d.harnesses ? d.harnesses.includes(key) : true;
    const on = d.central ? a?.loggedIn ?? null : deviceLogin(d, key);
    const pc = d.local ? pcLogin() : null;
    const can = d.central ? !!a && installed : d.local ? typeof pc?.aiPcLogin === 'function' : d.remoteAi === true;
    if (!d.online) return row(key, name, null, status('off', '꺼져 있음'), []);
    const login = (): void => sessionLogin(d, key, id, installed);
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
  function sessionLogin(d: ImportDevice, key: PaneAi, id: string, installed: boolean): void {
    const focus = 'menu:' + id;
    if (d.central) {
      const a = accounts.find((r) => r.key === key)!;
      if (!confirmSharedLogin(a)) return;
      //  화면 안 로그인이 막히면(주소가 안 옴 · 이 서버에서 못 돌림) 터미널까지 있는 종전 칸으로 옮긴다 — 막다른 자리를 만들지 않는다.
      const classic = (): void => { const p = aiLoginPanel(a, () => { closeOpen(); return reload(focus); }, { guide: true, central: true }); openAs(id, el('div', { class: 'v2ac-sub' }, p.panel, el('div', { class: 'v2ac-end' }, cancel(focus)))); p.run(true); };
      flow(id, focus, key, (v) => startInlineAiLogin(key, v, { restart: true, purpose: 'login', alive }), classic);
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
        if (r.ok) toast(AI_BRAND[key] + '에 로그인했습니다.'); else if (!r.cancelled) toast(r.error || '로그인하지 못했습니다.', true);
        void reload(focus);
      }, (e) => { if (!stopped) { stopped = true; open = null; toast(errText(e), true); void reload(focus); } });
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
      (e) => { if (!on) return; closeOpen(); toast(errText(e), true); draw(focus); });
  }
  function deviceLoginFlow(d: ImportDevice, key: PaneAi, id: string): void {
    flow(id, 'menu:' + id, key, (v) => {
      let on = true, send: ((code: string) => void) | null = null;
      runOnDevice(d, key, 'login', () => on && alive(), (r, submit) => { if (r.url) v.url(r.url); if (r.code) v.code(r.code); if (r.paste) { send = submit; v.needsPaste(); } })
        .then(() => { if (on) v.done(); }, (e) => { if (on) v.failed(errText(e)); });
      return { paste: async (code) => { if (!send) throw new Error('잠시 후 다시 눌러 주세요.'); send(code); }, stop: () => { on = false; } };
    });
  }
  function sessionsView(): HTMLElement {
    if (sessionsErr) return errorNote(sessionsErr, 'AI 계정을 불러오지 못했습니다');
    const d = devices.find((x) => x.id === device)!;
    const pick = (id: string): void => { closeOpen(); menu = ''; device = id; draw('pc:' + id); };
    const tabs = el('div', { class: 'v2ac-pcs', role: 'tablist', 'aria-label': '컴퓨터' }, ...devices.map((x) => el('button', {
      type: 'button', role: 'tab', class: x.online ? '' : 'off', 'data-f': 'pc:' + x.id, 'aria-selected': String(x.id === device), tabindex: x.id === device ? '0' : '-1',
      text: x.local ? '이 컴퓨터' : x.name, onclick: () => pick(x.id) })));
    arrows(tabs, devices.map((x) => () => pick(x.id)));
    return el('section', { class: 'v2ac-sec' }, tabs, el('div', { class: 'v2ac-bx', role: 'tabpanel' }, el('ul', {}, ...PANE_AIS.map((k) => sessionRow(d, k)))));
  }

  // ── 자동 실행 업무 ────────────────────────────────────────────────────────
  const savePref = (patch: Record<string, unknown>, said: string, focus: string): void => {
    void api('/api/ui/me/headless/prefs', { method: 'POST', body: JSON.stringify(patch) }).then(() => { if (said) toast(said); return reload(focus); }, (e) => { toast(errText(e), true); draw(focus); });
  };
  function canPromote(w: WorkAccounts, key: PaneAi): boolean {
    const u = w.mine.ai[key];
    return !!shared && w.is_admin && !u.via_login && (u.state === 'ok' || u.state === 'limit') && !shared.items.some((x) => x.mine && x.source === key);
  }
  function promote(key: PaneAi, id: string, focus: string): void {
    ask(id, focus, `내 ${AI_BRAND[key]} 구독을 팀용으로 승격할까요?`,
      '공용 구독을 쓰는 에이전트가 팀원 요청과 자동 실행 업무에 내 구독 한도를 씁니다. 개인 연결은 유지됩니다. 제공사가 이 계정의 팀 사용을 허용했는지 확인하세요.',
      '팀 사용 권한을 확인하고 승격', () => sharedPost('/link', { source: key, confirm: true }), false);
  }
  function mineSection(w: WorkAccounts): HTMLElement {
    const m = w.mine;
    const connected = PANE_AIS.filter((k) => m.ai[k].state !== 'none');
    const rows = [m.default, otherAi(m.default)].map((key, i) => {
      const u = m.ai[key], id = 'w:' + key, focus = 'menu:' + id, name = AI_BRAND[key]!;
      const h = w.harnesses.find((x) => x.key === key);
      const login = (): void => flow(id, focus, key, (v) => startInlineAiLogin(key, v, { restart: true, purpose: 'headless', alive }));
      const st = u.state === 'limit' ? status('bad', limitText(u.until)) : u.state === 'expired' ? status('bad', '로그인 만료')
        : m.using === key ? status('on', u.via_login ? '중앙 컴퓨터 로그인으로 사용 중' : '사용 중') : null;
      if (u.state === 'none' || u.via_login) return row(key, name, null, st, [btn('연결', login, !connected.length && i === 0 && !open ? 'btn-primary' : 'btn-ghost', focus)], id);
      const items: Item[] = [];
      if (key !== m.default) items.push(['기본으로 쓰기', () => savePref({ default: key }, `${name}를 기본으로 씁니다.`, focus)]);
      if (canPromote(w, key)) items.push(['팀용으로 승격', () => promote(key, id, focus)]);
      if (u.state === 'ok') items.push(['계정 바꾸기', login]);
      items.push(['연결 끊기', () => {
        const last = connected.every((k) => k === key);
        ask(id, focus, `${name} 연결을 끊을까요?`, last && w.runner.is_me ? '팀 워크스페이스 관리도 멈춥니다.' : '', '연결 끊기',
          () => api('/api/ui/me/credential/delete', { method: 'POST', body: JSON.stringify({ kind: h?.kind, scope_key: '' }) }));
      }, 'red']);
      const pulled = u.state === 'limit' ? btn('계정 바꾸기', login) : u.state === 'expired' ? btn('다시 연결', login, open ? 'btn-ghost' : 'btn-primary') : null;
      return row(key, name, null, st, [pulled, manage(id, name, items)], id);
    });
    const sw = el('button', { type: 'button', role: 'switch', class: 'v2a-sw' + (m.fallback ? '' : ' off'), 'data-f': 'fall', 'aria-checked': String(m.fallback), 'aria-labelledby': 'v2ac-fall',
      onclick: () => { sw.disabled = true; savePref({ fallback: !m.fallback }, '', 'fall'); } }) as HTMLButtonElement;
    return el('section', { class: 'v2ac-sec' }, el('h4', { text: '자동 실행 업무' }), el('div', { class: 'v2ac-bx' }, el('ul', {}, ...rows),
      connected.length > 1 ? el('div', { class: 'v2ac-swr' }, el('b', { id: 'v2ac-fall', text: `한도 초과 시 ${AI_BRAND[otherAi(m.default)]} 사용` }), sw) : null));
  }

  // ── 팀 워크스페이스 관리 ───────────────────────────────────────────────────
  function teamSection(w: WorkAccounts): HTMLElement {
    const off = !w.is_admin;
    const change = (): void => {
      const key = w.mine.using ?? PANE_AIS.find((k) => w.mine.ai[k].state !== 'none');
      if (!key) { toast('자동 실행 업무에서 먼저 연결해 주세요.', true); return; }
      const claim = !w.can_change_runner;   // 관리 권한이 없는 로그인(데스크톱 앱) — 빈 자리를 채우는 것까지만 된다
      ask('team', 'team', `내 ${AI_BRAND[key]}로 ${w.runner.member ? '바꿀까요' : '정할까요'}?`, key === 'claude' ? '개인 요금제는 팀 작업에 쓰면 Claude 약관에 어긋날 수 있습니다.' : '', w.runner.member ? '바꾸기' : '정하기',
        () => api('/api/ui/me/headless/runner' + (claim ? '' : '/replace'), { method: 'POST', body: '{}' }), false);
    };
    const line = (t: TeamAccount, act: HTMLElement | null, id: string): HTMLElement => {
      const st = off ? null : t.state === 'limit' ? status('bad', limitText(t.until ?? null)) : t.state === 'expired' ? status('bad', '로그인 만료') : t.state === 'none' ? status('bad', '연결 안 됨')
        : status('on', t.partial ? '일부 작업에 사용 중' : '사용 중');
      return row(t.key ?? 'claude', t.key ? `${t.name}님의 ${AI_BRAND[t.key]}` : `${t.name}님`, null, st, [act], id);
    };
    const mainTeam = w.team.find((t) => !t.partial);
    const can = w.can_change_runner || (w.is_admin && w.runner.source === 'default');
    const act = can && !w.runner.is_me ? btn(w.runner.member ? '바꾸기' : '정하기', change, 'btn-ghost', 'team') : null;
    const rows = [mainTeam ? line(mainTeam, act, 'team') : row('', '정하지 않음', null, null, [act], 'team'), ...w.team.filter((t) => t.partial).map((t) => line(t, null, ''))];
    return el('section', { class: 'v2ac-sec' + (off ? ' off' : '') }, el('h4', {}, '팀 워크스페이스 관리', off ? el('span', { class: 'v2ac-only', text: '관리자만' }) : null), el('div', { class: 'v2ac-bx' }, el('ul', {}, ...rows)), seat);
  }
  // ── 공용 구독(#6667) — 에이전트가 함께 쓰는 Claude 구독. 위에서부터 쓰고, 막히면 다음 것을 쓴다. 관리자에게만 보인다. ──
  const sharedPost = (path: string, body: unknown): Promise<unknown> => api(SHARED_BASE + path, { method: 'POST', body: JSON.stringify(body) });
  function sharedLogin(id: string, box: string, focus: string, added: boolean): void {
    //  새로 더한 것은 이름을 붙이는 칸으로 잇는다 — 어느 계정으로 로그인했는지는 서버가 알 수 없다.
    const after = (): void => { void reload(focus).then(() => { const i = shared?.items.findIndex((x) => x.id === id) ?? -1; if (added && i >= 0) sharedRename(shared!.items[i]!, i); }); };
    let tries = 0;
    flow(box, focus, 'claude', (v) => {
      const h = startInlineAiLogin('claude', { ...v, manual: () => sharedToken(id, box, focus, after) }, { restart: tries++ > 0, purpose: 'headless', to: { base: SHARED_BASE + '/login', extra: { id } }, alive });
      return { paste: h.paste, stop: h.stop, leave: () => h.settle?.() };   // 취소하면 서버의 로그인도 멈춘다 — 새로 더하던 것이면 흔적이 남지 않는다
    }, undefined, after);
  }
  /** 로그인을 대신 돌릴 자리가 없는 서버 — 토큰을 직접 받는다. */
  function sharedToken(id: string, box: string, focus: string, after: () => void): void {
    const token = el('input', { class: 'input', type: 'password', placeholder: 'sk-ant-oat01-…', 'aria-label': 'claude setup-token 이 준 토큰', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
    const put = btn('연결', () => {
      if (!token.value.trim()) { token.focus(); return; }
      put.disabled = true;
      sharedPost('/token', { id, token: token.value.trim() }).then(() => { closeOpen(); toast('Claude에 로그인했습니다.'); after(); }, (e) => { put.disabled = false; toast(errText(e), true); });
    }, 'btn-primary');
    openAs(box, el('div', { class: 'v2ac-sub' }, el('p', {}, '터미널에서 ', el('code', { text: 'claude setup-token' }), '을 실행해 나온 토큰을 넣어 주세요.'), el('div', { class: 'v2ac-fl' }, token, put, cancel(focus))));
  }
  function sharedRename(x: SharedSubscription, i: number): void {
    const id = 's:' + x.id, focus = 'menu:' + id;
    const name = el('input', { class: 'input', type: 'text', maxlength: '60', placeholder: '예: 운영팀 Max', 'aria-label': sharedName(x, i) + '의 이름', autocomplete: 'off', value: x.name ?? '' }) as HTMLInputElement;
    const save = btn('이름 저장', () => { save.disabled = true; sharedPost('/rename', { id: x.id, name: name.value }).then(() => { closeOpen(); return reload(focus); }, (e) => { save.disabled = false; toast(errText(e), true); }); }, 'btn-primary');
    name.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); save.click(); } };
    openAs(id, el('div', { class: 'v2ac-sub' }, el('div', { class: 'v2ac-fl' }, name, save, cancel(focus))));
  }
  function sharedSection(s: SharedAccounts | null, w: WorkAccounts): HTMLElement | null {
    if (sharedErr) return el('section', { class: 'v2ac-sec' }, el('h4', { text: '공용 구독' }), errorNote(sharedErr, '공용 구독을 불러오지 못했습니다'));
    if (!s) return null;
    const using = sharedInUse(s), move = (i: number, by: -1 | 1, focus: string): void => { void sharedPost('/order', { ids: movedIds(s.items, i, by) }).then(() => reload(focus), (e) => { toast(errText(e), true); void reload(focus); }); };
    const rows = s.items.map((x, i) => {
      const id = 's:' + x.id, focus = 'menu:' + id, name = sharedName(x, i), login = (): void => sharedLogin(x.id, id, focus, false);
      const st = x.state === 'limit' ? status('bad', limitText(x.until)) : x.state === 'expired' ? status('bad', '로그인 만료') : i === using ? status('on', '사용 중') : null;
      const items: Item[] = [];
      if (i > 0) items.push(['순서 올리기', () => move(i, -1, focus)]);
      if (i < s.items.length - 1) items.push(['순서 내리기', () => move(i, 1, focus)]);
      items.push(['이름 바꾸기', () => sharedRename(x, i)]);
      if (x.source) {
        items.push(['팀용 해제', () => ask(id, focus, `${name}의 팀 사용을 해제할까요?`, '이 구독으로 실행 중인 팀 업무가 멈춥니다. 개인 연결은 유지됩니다.', '팀용 해제', () => sharedPost('/remove', { id: x.id })), 'red']);
        const linked = x.state === 'expired' ? status('bad', '팀용 해제 후 다시 승격하세요') : st;
        return row(x.source, name, el('span', { class: 'v2ac-ml', text: `${i + 1}순위 · ${AI_BRAND[x.source]}` }), linked, [manage(id, name, items)], id);
      }
      if (x.state !== 'expired') items.push(['계정 바꾸기', login]);
      items.push(['연결 끊기', () => ask(id, focus, `${name} 연결을 끊을까요?`, s.agents.length ? '이 구독으로 하던 일이 멈춥니다.' : '', '연결 끊기', () => sharedPost('/remove', { id: x.id })), 'red']);
      return row('claude', name, el('span', { class: 'v2ac-ml', text: `${i + 1}순위` }), st, [x.state === 'expired' ? btn('다시 연결', login) : null, manage(id, name, items)], id);
    });
    //  맨 아랫줄 — 이 구독으로 도는 에이전트와 [구독 추가]. 하나도 없으면 연결해 둬도 쓰이지 않으니, 기본 에이전트는 여기서 바로 바꾼다.
    const box = 's:new', on = open?.id === box, b = s.basic;
    const use = b && s.items.length ? btn(`${b.name}에 쓰기`, () => {
      use!.disabled = true;
      api(`/api/ui/record/agents/${encodeURIComponent(b.key)}/account`, { method: 'POST', body: JSON.stringify({ account: { kind: 'shared', provider: 'anthropic' }, expected_version: b.version }) })
        .then(() => { toast(`${b.name}의 실행 계정을 공용 구독으로 바꿨습니다.`); return reload(box); }, (e) => { toast(errText(e), true); return reload('s:use'); });
    }, 'btn-ghost', 's:use') : null;
    const said = !s.items.length ? '연결된 구독 없음' : s.agents.length ? `쓰는 에이전트: ${s.agents.map((a) => a.name).join(' · ')}` : '쓰는 에이전트 없음';
    const buttons = PANE_AIS.filter((key) => canPromote(w, key)).map((key) =>
      btn(`내 ${AI_BRAND[key]} 승격`, () => promote(key, box, 'promote:' + key), 'btn-ghost', 'promote:' + key));
    const foot = el('li', {}, el('div', { class: 'v2ac-ft' }, el('b', { text: said }), ...(on ? [] : [use, btn(s.items.length ? '구독 추가' : '구독 연결', () => sharedLogin(newSharedId(), box, box, true), 'btn-ghost', box)])),
      on ? open!.node : buttons.length ? el('div', { class: 'v2ac-ft' }, ...buttons) : null);
    return el('section', { class: 'v2ac-sec' }, el('h4', { text: '공용 구독' }), el('div', { class: 'v2ac-bx' }, el('ul', {}, ...rows, foot)), el('p', { class: 'v2ac-note', text: '자동 실행 업무에서 연결한 내 Claude와 ChatGPT를 팀용으로 승격할 수 있습니다. 새로 로그인하는 구독 연결은 Claude만 지원합니다. ' + SHARED_CAUTION }));
  }
  function workView(): HTMLElement {
    if (workErr || !work) return errorNote(workErr, 'AI 계정을 불러오지 못했습니다');
    return el('div', {}, teamSection(work), sharedSection(shared, work), mineSection(work));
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
    const admin = work ? work.is_admin : true;
    const one = (k: AiAccountTab, ...kids: (string | HTMLElement)[]): HTMLElement => el('button', { type: 'button', role: 'tab', 'data-f': 'tab:' + k, 'aria-selected': String(tab === k), tabindex: tab === k ? '0' : '-1', onclick: () => show(k, true) }, ...kids);
    const [team, rest] = workTabParts();
    const tabs = el('div', { class: 'v2ac-tabs', role: 'tablist', 'aria-label': 'AI를 쓰는 곳' }, one('sessions', 'AI 세션'), one('work', el('span', { class: admin ? '' : 'off', text: team }), rest));
    arrows(tabs, [() => show('sessions', true), () => show('work', true)]);
    host.replaceChildren(tabs, !loaded ? skeleton('AI 계정을 불러오는 중') : tab === 'sessions' ? sessionsView() : workView());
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

/** [고급 설정 ▸ AI 계정] — 자주 쓰지 않는 것 둘: 토큰 직접 넣기 · (관리자) 중앙 컴퓨터 로그인을 팀 작업에 빌려 쓰기. */
export function aiAccountAdvanced(pasteToken: (h: { key: string; label: string; kind: string }) => void): HTMLElement {
  const box = el('div', { class: 'v2ac v2ac-adv' });
  const load = async (): Promise<void> => {
    let w: WorkAccounts;
    try { w = await api('/api/ui/me/headless?detail=1') as WorkAccounts; } catch (_) { box.replaceChildren(); return; }   // 이 칸이 없어도 아래 목록은 그대로 쓴다
    const on = w.session_login_allowed;
    const sw = el('button', { type: 'button', role: 'switch', class: 'v2a-sw' + (on ? '' : ' off'), 'aria-checked': String(on), 'aria-labelledby': 'v2ac-borrow', onclick: () => {
      sw.disabled = true;
      void api('/api/ui/org/context-job/session-login', { method: 'POST', body: JSON.stringify({ allowed: !on }) }).catch((e) => toast(errText(e), true)).then(load);
    } }) as HTMLButtonElement;
    box.replaceChildren(el('div', { class: 'v2me-more-k', text: 'AI 계정' }), el('div', { class: 'v2ac-bx' },
      ...w.harnesses.map((h) => el('div', { class: 'v2ac-swr' }, el('b', { text: `${AI_BRAND[h.key]} 로그인 정보 직접 넣기` }), btn('넣기', () => pasteToken(h)))),
      w.can_change_runner ? el('div', { class: 'v2ac-swr' }, el('b', { id: 'v2ac-borrow', text: '중앙 컴퓨터의 Claude 로그인을 팀 작업에 사용' }), sw) : null));
  };
  void load();
  return box;
}
