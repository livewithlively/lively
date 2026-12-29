// 세션 화면 맨 위의 ChatGPT 로그인 카드 (#6999 상민 2026-12-29 «로그인을 해야 한다는 사실을 알리는 것과 로그인하는 방법이 비개발자한테 너무 어렵다»).
//
//  Codex 는 로그인이 끊기면 시작하자마자 꺼진다. 남는 것은 터미널의 영어 오류뿐이었고, 로그인도 명령을 쳐야 했다.
//  이 카드는 그 사실을 세션 화면에서 말하고, 여기서 로그인을 받은 뒤, 하던 대화로 다시 연다.
//
//  언제 확인하나(서버 POST …/ai-login — 코덱스를 한 번 띄워 묻는다. src/ai-accounts/login-state.ts):
//   · AI 가 꺼져 있다. 시작하지 못했다고 서버가 적어 두었거나(launch_fail), 꺼진 채로 몇 초가 지났다. 확인하는 동안에도 카드를 보인다.
//   · AI 는 떠 있는데 터미널에 로그인 오류나 로그인 고르기가 떴다(standalone/login-lost.ts). 이때는 서버가 로그인이 없거나 끊겼다고 확인해 줄 때만 카드를 세운다.
//  로그인 칸은 새로 만들지 않는다. 중앙 컴퓨터는 ai-login-panel, 다른 컴퓨터는 v2/device-ai-panel 의 것이다.
import { api, el, replaceKids, toast } from './core.js';
import { aiLoginPanel, confirmSharedLogin, type AiLoginAccount, type AiLoginPanel } from './ai-login-panel.js';
import { AI_BRAND } from './lib/ai-logos.js';
import { readImportDevices } from './lib/import-devices.js';
import type { LoginSeen } from './standalone/login-lost.js';
import { devicePanel } from './v2/device-ai-panel.js';

export type LoginAlive = 'alive' | 'dead' | 'none' | 'unknown';
/** 서버의 답(src/ai-accounts/login-state.ts SessionLogin). */
interface Reply { ai: string | null; state?: LoginAlive | 'checking'; seat?: 'central' | 'device'; node?: string }

interface AccountList { accounts?: AiLoginAccount[]; devices?: unknown }

/** 세션 화면이 이 세션에 대해 아는 것. 볼 때마다 새로 읽는다. */
export interface LoginBarRow {
  id: string;
  harness: string;
  mine: boolean;
  /** 사용하는 컴퓨터를 바꾸는 중 — 그동안 꺼져 있는 것은 고장이 아니다. */
  moving: boolean;
  /** 세션이 떠 있나. AI 가 꺼져도 세션은 떠 있을 수 있다. */
  alive: boolean;
  agentState: string;
  endWhy: string;
  /** 이어 열 대화가 있나. */
  talk: boolean;
}

/** (순수) AI 가 꺼져 있나 — failed 는 시작하지 못했다고 서버가 적은 것, off 는 꺼진 모습만 보이는 것(켜지는 중일 수 있다). */
export function aiOff(r: LoginBarRow): '' | 'failed' | 'off' {
  if (r.harness !== 'codex' || !r.mine || r.moving) return '';
  if (r.alive && r.agentState !== 'exited') return '';
  return r.endWhy === 'launch_fail' ? 'failed' : r.alive ? 'off' : '';
}

export type LoginBarAct = 'reopen' | 'login' | 'cancel';
export interface LoginBarSay { head: string; text: string; acts: LoginBarAct[]; busy?: boolean }
const AI = 'Codex', BRAND = AI_BRAND.codex!;
/** (순수) 카드의 글과 단추. */
export function loginBarSay(s: LoginAlive | 'checking' | 'login' | 'opening' | 'failed', o: { talk: boolean; why?: string }): LoginBarSay {
  const goes = o.talk ? '이 대화를 이어서 엽니다.' : '이 세션을 다시 엽니다.', what = o.talk ? '이 대화를' : '이 세션을';
  switch (s) {
    case 'checking': return { head: `${AI}가 꺼져 있습니다.`, text: `${BRAND} 로그인 상태를 확인하고 있습니다.`, acts: [], busy: true };
    case 'dead': return { head: `${BRAND} 로그인이 끊겼습니다.`, text: `다시 로그인하면 ${goes}`, acts: ['login'] };
    case 'none': return { head: `${BRAND}에 로그인되어 있지 않습니다.`, text: `로그인하면 ${goes}`, acts: ['login'] };
    case 'alive': return { head: `${AI}가 꺼져 있습니다.`, text: `${BRAND} 로그인은 되어 있습니다. [다시 열기]를 누르면 ${goes}`, acts: ['reopen'] };
    case 'unknown': return { head: `${AI}가 꺼져 있습니다.`, text: `${BRAND} 로그인 상태는 확인하지 못했습니다. [다시 열기]를 누르세요. 그래도 꺼지면 ${BRAND}에 로그인하세요.`, acts: ['reopen', 'login'] };
    case 'login': return { head: `${BRAND}에 로그인하세요.`, text: `로그인을 마치면 ${goes}`, acts: ['cancel'] };
    case 'opening': return { head: `${what} 다시 열고 있습니다.`, text: '', acts: [], busy: true };
    case 'failed': return { head: `${what} 다시 열지 못했습니다.`, text: o.why || '', acts: ['reopen'] };
  }
}
const ACT: Readonly<Record<LoginBarAct, string>> = { reopen: '다시 열기', login: `${BRAND} 로그인`, cancel: '취소' };

export interface LoginBarDeps {
  row(): LoginBarRow;
  /** 세션을 끄고 하던 대화로 다시 연다. 못 열면 까닭을 던진다. */
  reopen(): Promise<void>;
}
export interface LoginBar {
  bar: HTMLElement;
  /** 세션의 상태가 바뀌었다. */
  row(): void;
  /** 터미널 화면이 달라졌다(standalone/login-lost.ts). */
  term(seen: LoginSeen): void;
  destroy(): void;
}

/** 꺼진 모습이 이만큼 이어져야 꺼진 것으로 본다. 켜지는 동안에도 잠깐 그렇게 보인다. */
const HOLD_MS = 6_000;
/** 막 다시 연 세션은 목록이 따라올 때까지 앞의 모습이 남아 있다. */
const REOPENED_MS = 12_000;
/** 확인을 다시 청하는 간격 · 이만큼 지나도 답이 없으면 모르는 것으로 본다(서버의 상한 70초보다 길다). */
const AGAIN_MS = 1_000, GIVE_UP_MS = 90_000;
/** 다른 창에서 로그인하고 돌아왔을 수 있다. 창으로 돌아오면 다시 확인하되 이보다 자주 하지 않는다. */
const RECHECK_MS = 15_000;
/** 다시 열면 이 화면이 새로 그려질 수 있어, 언제 다시 열었는지는 화면 밖에 둔다. */
const reopenedAt = new Map<string, number>();
const later = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function createLoginBar(d: LoginBarDeps): LoginBar {
  const dot = el('span', { 'aria-hidden': 'true' });
  const words = el('div', { class: 'sc-wait-t', role: 'status' });
  const acts = el('div', { class: 'sc-wait-acts' });
  const body = el('div', { class: 'sc-login-body', hidden: true });
  const bar = el('div', { class: 'sc-wait sc-login', hidden: true }, dot, words, acts, body) as HTMLElement;

  /** 무엇 때문에 보고 있나 — off: AI 가 꺼져 있다 · term: 터미널에 로그인 오류나 로그인 고르기가 떴다. */
  let why: '' | 'off' | 'term' = '';
  let phase: 'idle' | 'wait' | 'ask' | 'told' | 'login' | 'opening' | 'failed' = 'idle';
  let said: Reply | null = null, failed = '', askedAt = 0, shown = '', turn = 0, gone = false;
  /** 지금 터미널에 보이는 것. 그 터미널이 끝나면 버린다. */
  let seen: LoginSeen = '';
  /** 서버가 이 화면에서 살필 세션이 아니라고 답한 세션 — 다시 묻지 않는다. */
  let notOurs = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  let panel: AiLoginPanel | null = null;

  const sayNow = (): LoginBarSay | null => {
    const o = { talk: d.row().talk, why: failed };
    if (phase === 'login' || phase === 'opening' || phase === 'failed') return loginBarSay(phase, o);
    if (said?.state) return loginBarSay(said.state, { ...o, why: undefined });
    return phase === 'ask' && why === 'off' ? loginBarSay('checking', o) : null;
  };
  function paint(): void {
    const s = sayNow(), now = JSON.stringify(s);
    if (now === shown) return;                           // 볼 때마다 다시 그리면 누르려던 단추가 바뀐다
    shown = now;
    bar.hidden = !s;
    if (!s) return;
    dot.className = 'v2-dot ' + (s.busy ? 'busy' : 'wait');
    replaceKids(words, el('b', { text: s.head }), s.text ? ' ' + s.text : null);
    const main = s.acts.find((a) => a !== 'cancel');
    replaceKids(acts, ...s.acts.map((a) => el('button', { class: 'btn btn-sm ' + (a === main ? 'btn-primary' : 'btn-ghost'), type: 'button', text: ACT[a], onclick: () => run(a) })));
    acts.hidden = !s.acts.length;
  }
  const run = (a: LoginBarAct): void => { if (a === 'reopen') void reopen(); else if (a === 'login') void login(); else back(); };

  function closePanel(): void { panel?.dispose?.(); panel = null; body.replaceChildren(); body.hidden = true; }
  function stop(): void {
    turn++; clearTimeout(timer); closePanel();
    why = ''; phase = 'idle'; said = null; failed = '';
    paint();
  }
  /** 로그인하지 않고 돌아간다. 앞의 답을 보이면서 다시 확인한다. 코덱스는 로그인을 시작할 때 앞의 로그인을 지운다. */
  function back(): void { turn++; closePanel(); phase = 'told'; paint(); row(); if (phase === 'told') void ask(); }

  /** 서버의 답. 확인 중이라고 하면 이어서 묻는다. 그사이 다른 일로 넘어갔으면 null. */
  async function answer(mine: number): Promise<Reply | null> {
    for (const since = Date.now(); ; await later(AGAIN_MS)) {
      if (mine !== turn || gone) return null;
      let r: Reply;
      try { r = await api(`/api/ui/terminal/sessions/${encodeURIComponent(d.row().id)}/ai-login`, { method: 'POST', body: '{}' }) as Reply; }
      catch (e) {
        const st = (e as { status?: number }).status ?? 0;
        r = st === 403 || st === 404 ? { ai: null } : { ai: 'codex', state: 'unknown' };
      }
      if (mine !== turn || gone) return null;
      if (r.state !== 'checking') return r;
      if (Date.now() - since > GIVE_UP_MS) return { ...r, state: 'unknown' };
    }
  }
  /** 로그인을 확인해 카드에 적는다. 이미 답을 보이고 있으면 새 답이 올 때까지 그대로 둔다. */
  async function ask(): Promise<void> {
    clearTimeout(timer);
    if (phase !== 'told') phase = 'ask';
    paint();
    const r = await answer(++turn);
    if (!r) return;
    askedAt = Date.now();
    if (!r.ai || !r.state) { notOurs = d.row().id; stop(); return; }
    //  터미널의 오류 글만으로는 카드를 세우지 않는다. 끊겼다고 확인된 것만 말한다.
    if (why === 'term' && r.state !== 'dead' && r.state !== 'none') { stop(); return; }
    said = r; phase = 'told'; paint();
  }

  /** 이 화면이 보기에 꺼져 있나. 서버는 시작하지 못한 것까지만 안다 — 터미널에 입력칸이 떠 있으면 사람이 거기서 다시 켠 것이다. */
  function offNow(r: LoginBarRow): '' | 'failed' | 'off' {
    const off = notOurs === r.id ? '' : aiOff(r);
    return off === 'failed' && seen === 'on' ? '' : off;
  }
  function row(): void {
    if (gone || phase === 'opening') return;
    const r = d.row();
    if (!r.alive || r.moving) seen = '';
    const off = offNow(r);
    //  컴퓨터를 바꾸면 새 자리에서 새로 켜진다. 로그인하는 중이어도 걷는다. 마친 뒤에 다시 열면 옮기는 세션을 끄게 된다.
    if (r.moving) { if (why) stop(); return; }
    if (phase === 'login') return;
    if (!off) {
      //  AI 가 다시 켜졌다. 다시 열지 못한 까닭은 AI 가 실제로 켜질 때까지 남긴다.
      const on = r.alive && (r.agentState !== 'exited' || seen === 'on');
      if (why === 'off' && (phase !== 'failed' || on || !r.mine)) stop();
      //  새 답을 쓰고 있다. 그 턴도 끊기면 터미널이 다시 알린다.
      else if (why === 'term' && seen !== 'lost' && r.agentState === 'busy') stop();
      else if (why) paint();
      return;
    }
    if (why === 'off' && phase !== 'wait') { paint(); return; }
    if (why === 'term' && phase === 'told') { why = 'off'; paint(); return; }
    const quiet = (reopenedAt.get(r.id) ?? 0) + REOPENED_MS - Date.now(), wait = Math.max(quiet, off === 'failed' ? 0 : HOLD_MS);
    if (why === 'off' && off !== 'failed') return;       // 이미 기다리고 있다
    why = 'off'; phase = 'wait';
    clearTimeout(timer);
    timer = setTimeout(() => { if (gone) return; if (offNow(d.row())) void ask(); else stop(); }, wait);
  }

  function term(now: LoginSeen): void {
    seen = now;
    const r = d.row();
    if (gone || seen !== 'lost' || phase !== 'idle' || offNow(r)) { row(); return; }
    if (r.harness !== 'codex' || !r.mine || r.moving || notOurs === r.id) return;
    why = 'term';
    void ask();
  }

  async function login(): Promise<void> {
    const seat = said?.seat, node = said?.node, mine = ++turn;
    phase = 'login'; paint();
    const mineNow = (): boolean => mine === turn && !gone;
    const fail = (text: string): void => { body.replaceChildren(el('p', { class: 'sc-login-note', role: 'alert', text })); body.hidden = false; };
    let list: AccountList | null = null, err = '';
    try { list = await api('/api/ui/me/ai-accounts') as AccountList; } catch (e) { err = (e as Error)?.message || ''; }
    if (!mineNow()) return;
    if (seat !== 'device') {
      const a: AiLoginAccount = { key: 'codex', label: BRAND, scope: list?.accounts?.find((x) => x.key === 'codex')?.scope };
      if (!confirmSharedLogin(a)) { back(); return; }
      //  주소와 코드로 끝나면 onDone 이 온다. 로그인 칸이 터미널로 옮겨 간 판은 끝을 모르므로, 거기의 [상태 새로고침]을 누르면 서버에 확인한다.
      const refreshed = async (): Promise<void> => {
        if (!mineNow()) return;
        const r = await answer(mine);
        if (r?.state === 'alive') void reopen(); else if (r) toast(`${BRAND} 로그인을 확인하지 못했습니다. 로그인을 마친 뒤 [상태 새로고침]을 다시 누르세요.`, true);
      };
      show(aiLoginPanel(a, refreshed, { guide: true, central: true, onDone: () => { if (mineNow()) void reopen(); } }));
      body.append(el('p', { class: 'sc-login-note', text: `코드 입력 화면이 나오지 않으면 ${BRAND} 설정의 보안에서 기기 코드 로그인을 켜세요.` }));   // 꺼져 있으면 브라우저에서 막힌다. 다른 컴퓨터의 칸(device-ai-panel)에는 이미 있다
      return;
    }
    const dev = readImportDevices(list?.devices).find((x) => x.id === node);
    if (!dev?.online || !dev.remoteAi) {
      fail(!list ? `로그인 화면을 열지 못했습니다. ${err}`.trim()
        : dev && !dev.online ? `${dev.name}에 연결되어 있지 않습니다. 그 컴퓨터를 켠 뒤 [취소]를 누르고 다시 로그인하세요.`
        : `이 화면에서는 ${dev?.name || '그 컴퓨터'}에 로그인할 수 없습니다. 그 컴퓨터의 라이블리 앱을 업데이트한 뒤 다시 로그인하세요.`);
      return;
    }
    show(devicePanel(dev, 'codex', dev.harnesses?.includes('codex') === false, () => { if (mineNow()) back(); }, async () => { await reopen(); }, () => !gone));
  }
  function show(p: AiLoginPanel): void {
    panel = p;
    body.replaceChildren(p.panel); body.hidden = false;
    p.panel.hidden = false;
    p.run(true);
  }

  async function reopen(): Promise<void> {
    const mine = ++turn, id = d.row().id;
    clearTimeout(timer); closePanel();
    if (!why) why = 'off';
    phase = 'opening'; failed = ''; paint();
    reopenedAt.set(id, Date.now());
    try {
      await d.reopen();
      if (mine === turn && !gone) stop();
    } catch (e) {
      if (mine !== turn || gone) return;
      reopenedAt.delete(id);
      phase = 'failed'; failed = (e as Error)?.message || ''; said = null; paint();
    }
  }

  /** 창으로 돌아왔다. */
  const returned = (): void => { if (!gone && phase === 'told' && document.visibilityState === 'visible' && Date.now() - askedAt >= RECHECK_MS) void ask(); };
  window.addEventListener('focus', returned);
  document.addEventListener('visibilitychange', returned);
  return {
    bar, row, term,
    destroy() { gone = true; turn++; clearTimeout(timer); closePanel(); window.removeEventListener('focus', returned); document.removeEventListener('visibilitychange', returned); },
  };
}
