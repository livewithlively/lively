import { api, el } from '../core.js';
import { confirmDialog } from '../ui-primitives.js';
import type { ImportDevice } from '../lib/import-devices.js';
import type { AiLoginPanel } from '../ai-login-panel.js';
import { AI_BRAND } from '../lib/ai-logos.js';

type Reply = { state: 'running' | 'busy' | 'expired' | 'failed' | 'done'; url?: string; code?: string; paste?: boolean };
type Operation = 'install' | 'login' | 'logout';
const delay = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

// One immutable target per attempt. Switching cards never reuses a login URL or job ID.
async function perform(device: ImportDevice, ai: string, operation: Operation, alive: () => boolean,
  challenge?: (r: Reply, submit: (code: string) => void) => void): Promise<void> {
  const id = crypto.randomUUID().replaceAll('-', '');
  const send = (action: string, code?: string): Promise<Reply> => api('/api/ui/me/ai-accounts/device',
    { method: 'POST', body: JSON.stringify({ node: device.id, memberProfile: !!device.memberProfile, ai, id, action, code }) });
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
      r = await (code ? send('submit', code) : send('poll'));
    }
  } finally {
    if (!finished) void send('cancel').catch(() => {});
  }
}

export async function logoutOnDevice(device: ImportDevice, key: string): Promise<void> {
  await perform(device, key, 'logout', () => true);
}

export function devicePanel(d: ImportDevice, ai: string, install: boolean, close: () => void,
  reload: () => Promise<void>, selected: () => boolean): AiLoginPanel & { dispose(): void } {
  const label = AI_BRAND[ai] || ai;
  const title = el('b', { text: d.name + ' · ' + label });
  const status = el('p', { role: 'status' });
  const controls = el('div', { class: 'cnh-pc-actions' });
  const panel = el('div', { class: 'aiacct-login cnh-device-guide' }, title, status, controls) as HTMLElement;
  let disposed = false, challenge = '';
  const active = () => !disposed && panel.isConnected && selected();
  const button = (text: string, click: () => void) => el('button', { class: 'btn btn-sm', type: 'button', text, onclick: click });
  function authorize(r: Reply, submit: (code: string) => void) {
    const key = JSON.stringify([r.url, r.code, r.paste]);
    if (challenge === key || !r.url) return;
    challenge = key;
    const open = el('a', { class: 'btn btn-primary btn-sm', href: r.url, target: '_blank', rel: 'noopener noreferrer', text: label + ' 로그인' });
    controls.replaceChildren(open);
    status.textContent = '이 화면에서 인증을 마치면 ' + d.name + '의 연결을 확인해요.';
    if (r.code) {
      status.textContent = 'ChatGPT 로그인 화면에 아래 코드를 입력해 주세요. 기기 코드 로그인이 꺼져 있다면 ChatGPT 보안 설정에서 켜 주세요.';
      controls.prepend(el('strong', { text: r.code }));
    }
    if (r.paste) {
      status.textContent = 'Claude 로그인 후 받은 코드를 여기에 붙여넣어 주세요.';
      const input = el('input', { type: 'password', autocomplete: 'off', 'aria-label': 'Claude 인증 코드', placeholder: '인증 코드' }) as HTMLInputElement;
      const send = () => {
        if (!input.value.trim()) return;
        submit(input.value.trim()); input.value = '';
        controls.replaceChildren(); status.textContent = '선택한 컴퓨터에서 로그인을 확인하고 있어요.';
      };
      input.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); send(); } };
      controls.append(input, button('확인', send));
    }
  }
  async function start() {
    if (install && !await confirmDialog({ title: d.name + '에 ' + label + '를 설치할까요?',
      message: '선택한 컴퓨터에만 설치해요. 설치가 끝나면 여기서 로그인할 수 있어요.', confirmText: '설치' })) { close(); return; }
    if (!install && d.memberProfile && !await confirmDialog({ title: d.name + '에서 ' + label + '에 로그인할까요?',
      message: '이 공유 기기에 내 로그인 정보가 저장돼요. 기기 관리자나 같은 컴퓨터 계정을 쓰는 사람이 접근할 수 있으니 신뢰하는 기기에서만 로그인해 주세요.', confirmText: '로그인' })) { close(); return; }
    if (!active()) return;
    controls.replaceChildren(); challenge = '';
    status.textContent = install ? '선택한 컴퓨터에 설치하고 있어요.' : '로그인 화면을 준비하고 있어요.';
    try {
      await perform(d, ai, install ? 'install' : 'login', active, authorize);
      if (!disposed) { close(); await reload(); }
    } catch (error) {
      if (!active()) return;
      status.textContent = (error as Error).message || '다시 시도해 주세요.';
      controls.replaceChildren(button('다시 시도', () => { void start(); }));
    }
  }
  return { panel, run() { void start(); }, dispose() { disposed = true; controls.replaceChildren(); } };
}
