import { api, el, sayInto } from '../core.js';
import { confirmDialog } from '../ui-primitives.js';
import type { ImportDevice } from '../lib/import-devices.js';
import { AI_GUIDE_STEPS, aiLoginCodeRow, type AiLoginPanel } from '../ai-login-panel.js';
import { AI_BRAND } from '../lib/ai-logos.js';
import { askGuestTool } from './me-guest.js';

type Reply = { state: 'running' | 'busy' | 'expired' | 'failed' | 'done'; url?: string; code?: string; paste?: boolean };
type Operation = 'install' | 'login' | 'logout';
const delay = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const POLL_RETRIES = 5;

// One immutable target per attempt. Switching cards never reuses a login URL or job ID.
export async function runOnDevice(device: ImportDevice, ai: string, operation: Operation, alive: () => boolean,
  challenge?: (r: Reply, submit: (code: string) => void) => void): Promise<void> {
  const id = crypto.randomUUID().replaceAll('-', '');
  const send = (action: string, code?: string): Promise<Reply> => api('/api/ui/me/ai-accounts/device',
    { method: 'POST', body: JSON.stringify({ node: device.id, memberProfile: !!device.memberProfile, ai, id, action, code }) });
  //  몇 분 걸리는 일이라 그사이 서버가 잠깐 답하지 못할 수 있다(배포, 회선). 어떻게 됐는지 묻는 말만 다시 한다. 시작과 코드 넣기는 되풀이하지 않는다.
  const poll = async (): Promise<Reply> => {
    for (let i = 1; ; i++) {
      try { return await send('poll'); }
      catch (e) { if (i > POLL_RETRIES || ((e as { status?: number }).status ?? 500) < 500 || !alive()) throw e; await delay(1000 * i); }
    }
  };
  let pending = '', finished = false;
  try {
    let r = await send(operation);
    for (;;) {
      if (r.state === 'done') { finished = true; return; }
      if (r.state === 'busy') throw Error('선택한 컴퓨터에서 다른 AI 설정을 진행하고 있어요. 잠시 후 다시 시도해 주세요.');
      if (r.state !== 'running') throw Error('선택한 컴퓨터에서 완료를 확인하지 못했어요. 연결 상태를 확인하고 다시 시도해 주세요.');
      if (!alive()) return;
      if (r.url) challenge?.(r, value => { pending = value; });
      await delay(1300);
      if (!alive()) return;
      const code = pending;
      pending = '';
      r = await (code ? send('submit', code) : poll());
    }
  } finally {
    if (!finished) void send('cancel').catch(() => {});
  }
}

export async function logoutOnDevice(device: ImportDevice, key: string): Promise<void> {
  await runOnDevice(device, key, 'logout', () => true);
}

/**
 * 다른 컴퓨터(가져오기에서 고른 기기)에 AI 를 설치 · 로그인하는 칸.
 *  (#6631 원준 2026-12-20 «내가 만든 적 없는 깨진 화면 · 버튼 · 입력창이 다른 팝업과 다르다 · 설명이 불친절하다»)
 *  이 컴퓨터 · 중앙 컴퓨터의 로그인 칸(ai-login-panel.ts paintGuide)과 같은 번호 붙은 걸음 · 같은 입력칸 · 같은 단추로 그린다.
 *  다른 점은 머리 한 줄뿐이다 — 어느 컴퓨터에 로그인하는지와, 왜 코드를 옮겨야 하는지를 적는다.
 */
export function devicePanel(d: ImportDevice, ai: string, install: boolean, close: () => void,
  reload: () => Promise<void>, selected: () => boolean): AiLoginPanel & { dispose(): void } {
  const label = AI_BRAND[ai] || ai;
  const head = el('div', { class: 'cnh-remote-head' });
  const body = el('div', { class: 'cnh-remote-body' });
  const failEl = el('p', { class: 'ob-gs-fail', role: 'alert', hidden: true });
  const noteEl = el('span', { class: 'aiacct-note', role: 'status' });
  const retry = el('button', { type: 'button', class: 'ob-linkbtn', text: '다시 시도', onclick: () => { void start(); } });
  const panel = el('div', { class: 'aiacct-login ob-guide cnh-remote-login', 'data-device': d.id, 'data-ai': ai },
    head, body, failEl, el('div', { class: 'aiacct-foot' }, retry, noteEl)) as HTMLElement;
  let disposed = false, challenge = '', attempt = 0;
  const active = () => !disposed && panel.isConnected && selected();
  const note = (text: string) => { sayInto(noteEl, text); };
  const fail = (text: string) => { sayInto(failEl, text); failEl.hidden = !text; };
  const header = (title: string, lead: string) => head.replaceChildren(el('b', { class: 'cnh-remote-title', text: title }), el('p', { class: 'ob-gs-hint', say: lead }));
  const steps = () => el('ol', { class: 'ob-guide-steps' }) as HTMLElement;
  const step = (list: HTMLElement, text: string, ...rest: (Node | null)[]): HTMLElement => {
    const n = list.children.length + 1;
    const li = el('li', { class: 'ob-gs', 'data-step': String(n) },
      el('span', { class: 'ob-gs-n', 'aria-hidden': 'true', text: String(n) }),
      el('div', { class: 'ob-gs-b' }, el('span', { class: 'ob-gs-t', text }), ...rest)) as HTMLElement;
    list.append(li);
    return li;
  };

  /** 로그인 걸음 — 이 컴퓨터의 로그인 칸과 같은 세 걸음. Claude 는 받은 코드를 넣고, ChatGPT 는 보여 준 코드를 브라우저에 넣는다. */
  let paint: { url(u: string): void; code(c: string): void; paste(submit: (code: string) => void): void } | null = null;
  function paintLogin(): void {
    const list = steps();
    const paste = ai === 'claude';
    const wait = el('span', { class: 'ob-gs-wait', text: '로그인 주소를 받는 중이에요…' });
    const open = el('a', { class: 'btn btn-ghost btn-sm ob-gs-open', target: '_blank', rel: 'noopener noreferrer', glyph: '브라우저 열기 ↗', hidden: true });
    const code = aiLoginCodeRow();
    const inp = el('input', { class: 'input ob-gs-in', type: 'text', placeholder: '인증 코드', 'aria-label': label + ' 인증 코드', autocomplete: 'off', spellcheck: 'false' }) as HTMLInputElement;
    const clip = el('button', { type: 'button', class: 'btn btn-ghost btn-sm ob-gs-clip', text: '붙여넣기' }) as HTMLButtonElement;
    const put = el('button', { type: 'button', class: 'btn btn-primary btn-sm ob-gs-put', text: '넣기', disabled: true }) as HTMLButtonElement;
    let submitCode: ((value: string) => void) | null = null;
    const submit = () => {
      const v = inp.value.trim();
      if (!v) { inp.focus(); return; }
      if (!submitCode) return;
      submitCode(v); submitCode = null;
      inp.disabled = true; clip.disabled = true; put.disabled = true; put.textContent = '확인 중…';
      fail(''); note(d.name + '에서 로그인을 확인하고 있어요.');
    };
    clip.onclick = async () => {
      try {
        const t = String(await navigator.clipboard.readText()).trim();
        if (!t) throw new Error('빈 클립보드');
        inp.value = t; put.focus();
      } catch (_) {
        inp.placeholder = (/Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent) ? '⌘V' : 'Ctrl+V') + '로 붙여넣어 주세요';
        inp.focus();
      }
    };
    put.onclick = submit;
    inp.onkeydown = (ev) => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); submit(); } };
    header(d.name + '에서 ' + label + ' 로그인하기',
      paste ? `내 ${label} 계정으로 ${d.name}에 로그인해요. 로그인은 지금 쓰는 이 컴퓨터의 브라우저에서 하고, 마지막에 받은 코드를 아래 칸에 입력하면 ${d.name}에 전달돼요.`
        : `내 ${label} 계정으로 ${d.name}에 로그인해요. 로그인은 지금 쓰는 이 컴퓨터의 브라우저에서 하고, 아래에 나오는 코드를 브라우저에 입력하면 ${d.name}에 연결돼요.`);
    const s = AI_GUIDE_STEPS[paste ? 'paste' : 'code'];
    step(list, s[0]!, el('div', { class: 'ob-gs-row' }, wait, open));
    if (paste) {
      step(list, s[1]!);
      step(list, s[2]!, el('div', { class: 'ob-gs-paste' }, inp, clip, put));
    } else {
      step(list, s[1]!, code.row);
      step(list, s[2]!, el('span', { class: 'ob-gs-hint', text: '코드 입력 화면이 나오지 않으면 ChatGPT 설정의 보안에서 기기 코드 로그인을 켜 주세요.' }));
    }
    body.replaceChildren(list);
    paint = {
      url: (u) => { open.setAttribute('href', u); open.hidden = false; wait.hidden = true; },
      code: (c) => code.set(c),
      paste: (fn) => { submitCode = fn; put.disabled = false; inp.disabled = false; clip.disabled = false; put.textContent = '넣기'; },
    };
  }

  /** 설치 걸음 — 설치가 끝나면 칸을 닫고 카드가 [로그인] 으로 바뀐다(설치와 로그인은 따로 누른다). */
  function paintInstall(): void {
    const list = steps();
    header(d.name + '에 ' + label + ' 설치하기', `${d.name}에만 설치해요. 설치가 끝나면 이 카드의 [로그인]으로 바로 로그인할 수 있어요.`);
    step(list, d.name + '에 설치', el('span', { class: 'ob-gs-wait', text: '설치하는 중이에요. 몇 분 걸릴 수 있어요.' }));
    body.replaceChildren(list);
    paint = null;
  }

  function authorize(r: Reply, submit: (code: string) => void) {
    const key = JSON.stringify([r.url, r.code, r.paste]);
    if (challenge === key || !r.url || !paint) return;
    challenge = key;
    paint.url(r.url);
    if (r.code) paint.code(r.code);
    if (r.paste) paint.paste(submit);
    note('');
  }
  async function start() {
    const mine = ++attempt, app = install ? await askGuestTool(d.id, ai) : null;
    if (app === 'cancelled') { close(); return; }
    if (install && !app && !await confirmDialog({ title: d.name + '에 ' + label + '를 설치할까요?',
      message: '선택한 컴퓨터에만 설치해요. 설치가 끝나면 여기서 로그인할 수 있어요.', confirmText: '설치' })) { close(); return; }
    if (!install && d.memberProfile && !await confirmDialog({ title: d.name + '에서 ' + label + '에 로그인할까요?',
      message: '이 공유 기기에 내 로그인 정보가 저장돼요. 기기 관리자나 같은 컴퓨터 계정을 쓰는 사람이 접근할 수 있으니 신뢰하는 기기에서만 로그인해 주세요.', confirmText: '로그인' })) { close(); return; }
    if (!active() || mine !== attempt) return;
    challenge = ''; fail(''); note('');
    if (install) paintInstall(); else paintLogin();
    try {
      await runOnDevice(d, ai, install ? 'install' : 'login', () => active() && mine === attempt, authorize);
      if (!disposed && mine === attempt) { close(); await reload(); }
    } catch (error) {
      if (!active() || mine !== attempt) return;
      note('');
      fail(((error as Error).message || '완료하지 못했어요.') + ' 아래 [다시 시도]를 눌러 주세요.');
    }
  }
  return { panel, run() { void start(); }, dispose() { disposed = true; body.replaceChildren(); } };
}
