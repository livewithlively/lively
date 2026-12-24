// me-guest.ts — «이 컴퓨터에서 격리 실행»(#6707). 설정 «내 컴퓨터» 의 한 칸과, 새 컴퓨터에서 한 번 묻는 창. 데스크톱 앱 안에서만 선다.
//  앱의 다리(window.livelyDesktop.guest — desktop/preload/web.cjs)는 이름 붙은 고정 동작만 받는다. 내려받기, 폴더 열어 주기, 지우기는
//  앱이 네이티브 확인 창으로 묻는다. 그래서 여기서는 그 동작들을 또 묻지 않는다. 판정은 lib/guest-rules.ts.
import { el, toast } from '../core.js';
import { confirmDialog } from '../ui-primitives.js';
import { TOOL_LOGO } from '../lib/ai-logos.js';
import { readComputerState } from '../lib/computer-rules.js';
import { defaultTools, folderNote, followText, guestSwitch, guestView, KEEP_USING, memoryNote, quietStarted, QUIET_TEXT, readGuestState, shouldPromptGuest, shouldPromptPlatform, toolsOf, type GuestAction, type GuestState } from '../lib/guest-rules.js';
import { connectedAi, onConnectedAi } from './ai-connected.js';

interface GuestBridge {
  state(): Promise<unknown>;
  enable(o: { harnesses: string[]; accounts: string[] | null }): Promise<unknown>; platform(): Promise<unknown>; tool(id: string): Promise<unknown>;
  accounts?(ids: string[]): Promise<unknown>;   // 옛 앱에는 없다
  disable(): Promise<unknown>; resume(): Promise<unknown>; remove(): Promise<unknown>;
  addFolder(): Promise<unknown>; removeFolder(id: string): Promise<unknown>; setLan(on: boolean): Promise<unknown>;
  setMemory?(gb: number, restart?: boolean): Promise<unknown>;   // 옛 앱에는 없다
  onChange(cb: (s: unknown) => void): () => void;
}
interface Desktop { guest?: GuestBridge; computer?: { state?: () => Promise<unknown> } }
const desktop = (): Desktop | null => { try { return (window as unknown as { livelyDesktop?: Desktop }).livelyDesktop ?? null; } catch (_) { return null; } };
export function guestBridge(): GuestBridge | null {
  const g = desktop()?.guest;
  return g && typeof g.state === 'function' && typeof g.enable === 'function' ? g : null;
}

/** 이 컴퓨터의 격리 실행이 쓰는 노드 번호. 앱이 아니거나 아직 준비하지 않았으면 빈 글이다. */
export async function guestNodeHere(): Promise<string> {
  try { const s = await guestBridge()?.state() as { node?: unknown } | null | undefined; return typeof s?.node === 'string' ? s.node : ''; } catch (_) { return ''; }
}

/** 준비할 때 앱에 넘길, 연결한 계정. 읽지 못했으면 null 이다. 없다고 하면 앱이 사람이 뺀 도구를 나중에 받는다. */
const accountsOf = (s: GuestState, connected: string[] | null | undefined): string[] | null => (connected ? toolsOf(s, connected) : null);

/** 다리의 답을 읽는다. 그만둔 것은 실패가 아니다. */
async function ask(fn: () => Promise<unknown>): Promise<{ ok: boolean; cancelled: boolean; text: string }> {
  try {
    const r = (await fn() ?? {}) as { ok?: unknown; cancelled?: unknown; text?: unknown };
    return { ok: r.ok === true, cancelled: r.cancelled === true, text: typeof r.text === 'string' ? r.text : '' };
  } catch (e) { return { ok: false, cancelled: false, text: String((e as { message?: string })?.message || e) }; }
}

/**
 * 이 컴퓨터의 격리 실행에 AI 도구를 받을지 앱의 창으로 묻는다. 무엇을 어디서 얼마나 받는지와 약관은 그 창이 말하므로, 화면이 먼저 묻지 않는다(확인은 한 번, 상민 2026-12-23).
 *  다른 컴퓨터거나 앱 안이 아니거나 앱이 답하지 못했으면 null 이다. 그때는 부르는 쪽이 묻는다.
 */
export async function askGuestTool(node: string, id: string): Promise<'ok' | 'cancelled' | null> {
  const bridge = guestBridge();
  if (!bridge || !node || await guestNodeHere() !== node) return null;
  const r = await ask(() => bridge.tool(id));
  return r.cancelled ? 'cancelled' : r.ok ? 'ok' : null;
}

const logo = (id: string): HTMLElement => { const s = el('span', { class: 'v2mc-logo' }) as HTMLElement; s.innerHTML = TOOL_LOGO[id] || ''; return s; };
/** 준비할 AI 도구 고르기. 고른 값은 picks 에 담는다. */
function toolPicks(s: GuestState, picks: Set<string>): HTMLElement {
  return el('div', { class: 'v2mc-tools' }, ...s.tools.map((t) => {
    const box = el('input', { type: 'checkbox', 'data-guest-pick': t.id }) as HTMLInputElement;
    box.checked = picks.has(t.id);
    box.onchange = () => { if (box.checked) picks.add(t.id); else picks.delete(t.id); };
    return el('label', { class: 'v2mc-tool' }, logo(t.id), el('span', { class: 'v2mc-tool-l', text: t.name }), box);
  }));
}

/** 설정 «내 컴퓨터» 의 칸. 다리가 없거나 이 앱에 격리 실행이 없으면 빈 채로 숨는다. */
export function guestSection(moved?: () => void): { node: HTMLElement; usable: () => boolean; init: () => void } {
  const node = el('section', { class: 'v2me-sec', 'data-guest-section': '', hidden: true }) as HTMLElement;
  const bridge = guestBridge();
  let cur: GuestState | null = null, busy = false;
  let picks: Set<string> | null = null;   // 준비 전에 고른 AI 도구. 화면을 다시 그려도 남는다
  let connected: string[] | null | undefined, reading: Promise<void> | null = null;   // 연결한 AI 계정. 읽기 전(undefined)에는 준비 단추를 그리지 않는다. 맞지 않는 도구가 골라져 보인다

  async function run(what: string, fn: () => Promise<unknown>, done = ''): Promise<void> {
    if (busy) return;
    busy = true; paint();
    const r = await ask(fn);
    busy = false;
    if (r.ok && done) toast(done);
    else if (!r.ok && !r.cancelled) toast(r.text || `${what}을(를) 하지 못했습니다.`, true);
    await refresh();
  }
  const btn = (text: string, onclick: () => void, cls = 'btn btn-ghost btn-sm', key = ''): HTMLButtonElement => {
    const b = el('button', { class: cls, type: 'button', text, onclick, ...(key ? { 'data-guest-act': key } : {}) }) as HTMLButtonElement;
    b.disabled = busy;
    return b;
  };
  const sw = (label: string, desc: string, on: boolean, onchange: (on: boolean) => void, key: string): HTMLElement => {
    const input = el('input', { type: 'checkbox', class: 'cn-sw', role: 'switch', 'aria-label': label, 'data-guest-sw': key }) as HTMLInputElement;
    input.checked = on; input.disabled = busy; input.onchange = () => onchange(input.checked);
    return el('label', { class: 'v2mc-sw' }, el('span', { class: 'v2mc-sw-t' }, el('b', { text: label }), el('span', { text: desc })), input) as HTMLElement;
  };
  const act = (a: GuestAction): void => {
    if (a === 'enable') {
      const harnesses = [...(picks ?? [])];
      if (!harnesses.length) { toast('준비할 AI 도구를 하나 이상 골라 주세요.', true); return; }
      void run('준비', () => bridge!.enable({ harnesses, accounts: accountsOf(cur!, connected) }));
    } else if (a === 'platform') void run('Windows 기능 켜기', () => bridge!.platform());
    else void run('켜기', () => bridge!.resume());
  };
  async function power(on: boolean): Promise<void> {
    if (!on && cur?.sessions) {
      const yes = await confirmDialog({ title: '격리 실행을 끌까요?', danger: true, confirmText: '끄기',
        message: `지금 돌고 있는 작업 ${cur.sessions}개가 멈춥니다.`, note: '다시 켜면 멈춘 작업을 이어서 열 수 있습니다.' });
      if (!yes) { paint(); return; }
    }
    await run(on ? '켜기' : '끄기', () => (on ? bridge!.resume() : bridge!.disable()));
  }

  /** 켜져 있는 채로 고른 메모리를 지금 바꾼다. 다시 켜야 해서 도는 작업이 멈춘다. */
  async function memoryNow(gb: number): Promise<void> {
    if (cur?.sessions && !await confirmDialog({ title: '격리 실행을 다시 켤까요?', danger: true, confirmText: '다시 켜기',
      message: `지금 돌고 있는 작업 ${cur.sessions}개가 멈춥니다.`, note: '다시 켜지면 멈춘 작업을 이어서 열 수 있습니다.' })) return;
    await run('메모리 변경', () => bridge!.setMemory!(gb, true));
  }

  let usable = false;
  function paint(): void {
    node.hidden = !cur;
    const now = !!cur && cur.state !== 'unsupported';
    if (now !== usable) { usable = now; moved?.(); }
    if (!cur) { node.replaceChildren(); return; }
    const s = cur, view = guestView(s), on = guestSwitch(s), wait = view.action === 'enable' && connected === undefined, v = wait ? { ...view, action: null } : view;
    if (wait) reading ??= connectedAi().then((ids) => { connected = ids; paint(); });
    const kids: (HTMLElement | null)[] = [
      el('div', { class: 'v2me-sec-h' }, el('h4', { class: 'v2me-sec-t', text: '이 컴퓨터에서 격리 실행' }),
        el('span', { class: 'pill' + (v.tone === 'ok' ? ' pill-ok' : v.tone === 'warn' ? ' pill-warn' : ''), text: v.pill, 'data-guest-pill': s.state })),
      el('p', { class: 'v2me-sec-d', text: 'AI가 이 컴퓨터 안의 전용 공간에서만 일합니다. 이 컴퓨터의 파일은 직접 연결한 폴더만 볼 수 있습니다. 준비하면 앱과 웹에서 이 컴퓨터에 여는 세션은 여기서 실행합니다.' }),
      el('p', { class: 'v2mg-now', role: 'status', text: v.text }),
    ];
    if (v.progress !== undefined) {
      const bar = el('i');
      if (v.progress !== null) { bar.style.width = `${v.progress}%`; bar.className = 'is-known'; }
      kids.push(el('div', { class: 'v2mc-prog' }, el('div', { class: 'v2mc-prog-bar', 'aria-hidden': 'true' }, bar)));
    }
    if (v.action === 'enable') { picks ??= new Set(defaultTools(s, connected ?? null)); kids.push(toolPicks(s, picks)); }
    if (v.action) kids.push(el('div', { class: 'v2mc-acts' }, btn(v.actionText, () => act(v.action!), 'btn btn-primary btn-sm', v.action)));
    if (on !== null) {
      kids.push(sw('이 컴퓨터에서 실행', s.size ? `켜져 있는 동안 CPU ${s.size.cpus}개와 메모리를 최대 ${s.size.memoryGb}GB까지 씁니다.` : '끄면 새 세션은 격리하지 않고 열거나 중앙 컴퓨터에서 엽니다.', on, (x) => { void power(x); }, 'power'));
      if (on) kids.push(...settings(s));
      kids.push(el('div', { class: 'v2mc-acts' }, btn('이 컴퓨터에서 지우기', () => { void run('지우기', () => bridge!.remove(), '격리 실행을 지웠습니다.'); }, 'btn btn-ghost btn-sm', 'remove')));
    }
    if (s.notices) kids.push(el('p', { class: 'v2mg-foot' }, el('a', { href: s.notices, target: '_blank', rel: 'noopener', text: '오픈소스 고지' })));
    node.replaceChildren(...kids.filter((k): k is HTMLElement => !!k));
  }
  function settings(s: GuestState): HTMLElement[] {
    const tools = el('div', { class: 'v2mc-tools' }, ...s.tools.map((t) => el('div', { class: 'v2mc-tool', 'data-guest-tool': t.id }, logo(t.id), el('span', { class: 'v2mc-tool-l', text: t.name }),
      t.installing ? el('span', { class: 'pill', text: '설치 중' }) : t.installed ? el('span', { class: 'pill pill-ok', text: '사용' })
        : t.wanted && !['ready', 'idle'].includes(s.state) ? el('span', { class: 'pill', text: '설치 예정' })   // 한 번도 켜지 않았으면 아직 받을 차례가 아니다
        : btn(t.wanted ? '다시 받기' : '설치', () => { void run(`${t.name} 설치`, () => bridge!.tool(t.id)); }, 'btn btn-ghost btn-sm', 'tool'))));
    const folders = s.folders.map((f) => el('li', { class: 'v2mg-folder' + (f.ok ? '' : ' is-off'), 'data-guest-folder': f.id },
      el('span', { class: 'v2mg-folder-t' }, el('b', { text: f.name }), el('span', { text: folderNote(f) })),
      btn('연결 해제', () => { void run('연결 해제', () => bridge!.removeFolder(f.id), '폴더 연결을 해제했습니다. AI가 더는 이 폴더를 볼 수 없습니다.'); }, 'btn btn-ghost btn-sm', 'folder-remove')));
    const m = bridge!.setMemory && s.memory, note = memoryNote(s);
    const pick = m && el('select', { class: 'term-input ig-sel', 'aria-label': '격리 실행이 쓸 메모리', 'data-guest-memory': '' },
      ...m.choices.map((gb) => el('option', { value: String(gb), text: `${gb}GB${gb === m.usual ? ' (기본)' : ''}` }))) as HTMLSelectElement;
    if (m && pick) { pick.value = String(m.gb); pick.disabled = busy; pick.onchange = () => { void run('메모리 변경', () => bridge!.setMemory!(Number(pick.value))); }; }
    return [
      ...(m && pick ? [el('div', { class: 'v2mg-part' }, el('div', { class: 'v2mg-mem' }, el('b', { class: 'v2mg-part-t', text: '메모리' }), pick), el('p', { class: 'v2me-sec-d', text: note.text }),
        note.later ? el('div', { class: 'v2mc-acts' }, btn('지금 바꾸기', () => { void memoryNow(m.gb); }, 'btn btn-ghost btn-sm', 'memory')) : null)] : []),
      el('div', { class: 'v2mg-part' }, el('b', { class: 'v2mg-part-t', text: 'AI 도구' }), tools),
      el('div', { class: 'v2mg-part' }, el('b', { class: 'v2mg-part-t', text: '연결한 폴더' }),
        folders.length ? el('ul', { class: 'v2mg-folders' }, ...folders) : el('p', { class: 'v2me-sec-d', text: '아직 연결한 폴더가 없습니다. 프로젝트의 파일은 연결하지 않아도 쓸 수 있습니다.' }),
        el('div', { class: 'v2mc-acts' }, btn('폴더 연결', () => { void run('폴더 연결', () => bridge!.addFolder(), '폴더를 연결했습니다.'); }, 'btn btn-ghost btn-sm', 'folder-add'))),
      sw('사내 네트워크 접속 허용', '사내 저장소나 데이터베이스처럼 이 컴퓨터가 닿는 사설망의 서버에 AI가 접속할 수 있습니다.', s.lan, (x) => { void run('네트워크 설정', () => bridge!.setLan(x)); }, 'lan'),
    ];
  }
  async function refresh(): Promise<void> {
    if (!bridge) return;
    try { cur = readGuestState(await bridge.state()); } catch (_) { /* 못 읽었으면 앞 값을 둔다 */ }
    paint();
  }
  return { node, /** 이 컴퓨터에서 쓸 수 있거나 준비할 수 있나. 바뀌면 moved 를 부른다. */ usable: () => usable, init: () => {
    if (!bridge) return;
    //  설정 창이 닫히면 이 칸은 문서에서 떨어진다. 한 번 붙었던 칸이 떨어졌을 때만 구독을 푼다(처음엔 아직 안 붙어 있을 수 있다).
    let shown = false;
    const off = bridge.onChange((raw) => {
      if (document.contains(node)) shown = true; else if (shown) { off(); return; }
      cur = readGuestState(raw); if (!busy) paint();
    });
    void refresh();
  } };
}

// ── 새 컴퓨터에서 한 번 묻기 ──
/** 묻지 않고 시작한 준비를 이 컴퓨터에서 이미 알렸다. */
const TOLD_KEY = 'lively.guestPrompt.told';
const told = (): boolean => { try { return localStorage.getItem(TOLD_KEY) !== null; } catch (_) { return false; } };
const SNOOZE_KEY = 'lively.guestPrompt.snoozedAt';
const snoozed = (): number | null => { try { const v = localStorage.getItem(SNOOZE_KEY); return v === null ? null : Number(v); } catch (_) { return null; } };
let typedAt = 0;
if (typeof document !== 'undefined') document.addEventListener?.('keydown', () => { typedAt = Date.now(); }, true);
/** 지금 앱의 확인 창을 띄워도 되나. 사람이 이 창을 보고 있고, 글을 쓰는 중이 아닐 때다. 쓰던 글의 엔터가 확인 창을 누르지 않게 한다. */
const watching = (): boolean => document.visibilityState !== 'hidden' && document.hasFocus() && Date.now() - typedAt > 3000;
/** 이보다 빨리 닫힌 창은 사람이 읽고 답한 것이 아니다(창이 숨어 있어 앱이 묻지 않았거나, 쓰던 글의 엔터가 눌렀다). 다시 묻는다. */
const GLANCE_MS = 700;
/**
 * 앱과 웹에서 여는 세션은 격리 실행이 기본이다. 준비하지 않은 컴퓨터면 앱의 확인 창으로 한 번 묻고, 나머지는 뒤에서 한다(상민 2026-12-23).
 *  웹 창으로 먼저 묻지 않는다. 내려받기를 허락하는 창은 페이지가 대신 누를 수 없는 앱의 것 하나면 된다.
 *  라이블리를 처음 설치한 컴퓨터는 앱이 묻지 않고 준비를 시작한다(상민 2026-12-23). 여기서는 시작했다고 한 번 알리고, Windows 기능의 승인이 남았으면 그것만 묻는다.
 *  waitFree 는 다른 창이 닫히기를 기다린다(pc-link-prompt.ts 와 같은 규칙). 돌려주는 값은 시험이 본다.
 */
export async function maybePromptGuest(o: { waitFree: () => Promise<boolean>; openComputer?: () => void; pollMs?: number; maxWaitMs?: number }): Promise<'none' | 'later' | 'started' | 'told'> {
  const bridge = guestBridge(), computer = desktop()?.computer, end = Date.now() + (o.maxWaitMs ?? 30 * 60_000);
  if (!bridge) return 'none';
  const later = (): 'later' => {
    try { localStorage.setItem(SNOOZE_KEY, String(Date.now())); } catch (_) { /* 다음에 또 묻는다 */ }
    toast('설정의 「내 컴퓨터」에서 언제든 준비할 수 있어요.');
    return 'later';
  };
  let glances = 0, said = false;
  for (;; await new Promise((r) => setTimeout(r, o.pollMs ?? 2000))) {
    if (!(await o.waitFree()) || Date.now() > end) return said ? 'told' : 'none';
    const guest = readGuestState(await bridge.state().catch(() => null));
    if (!guest) return said ? 'told' : 'none';
    //  로그인 직후에는 앱이 이 계정을 아직 따라오지 못해 «꺼짐» 으로 답한다. 앱이 다른 설치를 하는 중일 수도 있다. 그 답으로 «묻지 않는다» 고 정하지 않는다.
    if (guest.state === 'off') continue;
    const facts = { guest, snoozedAt: snoozed(), now: Date.now() }, platform = shouldPromptPlatform(facts), tell = quietStarted(guest) && !told();
    //  묻지 않고 시작한 준비는 Windows 의 승인이 필요한지 드러날 때까지 지켜본다. 앱은 그것을 확인하기 전에도 «준비 중» 이라고 답한다.
    if (!platform && !tell && !shouldPromptGuest(facts)) { if (guest.quiet && guest.state === 'preparing') continue; return said ? 'told' : 'none'; }
    if (readComputerState(await computer?.state?.().catch(() => null))?.busy) continue;
    const connected = platform || tell ? null : await connectedAi();
    if (!(await o.waitFree()) || !watching()) continue;
    const action = o.openComputer ? { label: '진행 보기', run: o.openComputer } : undefined;
    if (tell) {
      try { localStorage.setItem(TOLD_KEY, '1'); } catch (_) { /* 다음에 또 알린다 */ }
      toast(QUIET_TEXT, action ? { action } : {}); said = true;
      continue;
    }
    const asked = Date.now(), r = await ask(() => (platform ? bridge.platform() : bridge.enable({ harnesses: defaultTools(guest, connected), accounts: accountsOf(guest, connected) })));
    if (r.cancelled) { if (Date.now() - asked >= GLANCE_MS || ++glances > 2) return later(); continue; }
    if (!r.ok) { toast(r.text || (action ? '준비를 시작하지 못했어요. 「진행 보기」에서 다시 해 주세요.' : '준비를 시작하지 못했어요.'), { error: true, ...(action ? { action } : {}) }); return 'none'; }
    const reboot = readGuestState(await bridge.state().catch(() => null))?.state === 'needs-reboot';
    toast(reboot ? `컴퓨터를 다시 시작해 주세요. 그 전까지 ${KEEP_USING}` : `준비하고 있어요. ${KEEP_USING}`, action ? { action } : {});
    return 'started';
  }
}

/**
 * 연결한 AI 계정을 앱에 알린다. 준비한 뒤에 다른 계정을 연결하면 앱이 그 계정의 도구를 격리 실행에 받는다.
 *  앱은 켜지고 조금 뒤에야 이 계정을 따라온다. 그 전에 한 말은 사라지므로, 준비를 허락한 상태가 된 다음에 말한다.
 */
export function followAccounts(): void {
  const bridge = guestBridge();
  if (!bridge?.accounts) return;
  let ids: string[] | null = null, guest: GuestState | null = null, told = '';
  const tell = (): void => {
    const mine = guest?.enabled ? toolsOf(guest, ids).join() : '';
    if (mine && mine !== told) {
      const say = followText(guest!, mine.split(','));
      void ask(() => bridge.accounts!(mine.split(',')));
      if (say) toast(say);
    }
    told = mine;
  };
  const saw = (raw: unknown): void => { guest = readGuestState(raw); tell(); };
  bridge.onChange(saw);
  void bridge.state().then(saw, () => undefined);
  onConnectedAi((v) => { ids = v; tell(); });
  void connectedAi();
}
