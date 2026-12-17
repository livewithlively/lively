import { logoutOnDevice } from './device-ai-panel.js';
import { api, el, toast } from '../core.js';
import { confirmDialog } from '../ui-primitives.js';
import { AI_BRAND, AI_LOGO } from '../lib/ai-logos.js';
import { aiLogoutConfirm, showAiLogout } from '../lib/ai-account-view.js';
import type { ImportDevice } from '../lib/import-devices.js';
import type { AiAccountRow } from './onboarding-ai.js';

type Result = { ok: boolean; cancelled?: boolean; error?: string };
type PcActions = {
  aiPcLogout?(o: { harness: string }): Promise<Result>;
  aiPcLogin?(o: { harness: string }): Promise<Result>;
  aiLoginCancel?(): Promise<unknown>;
};
export type AccountUsage = { apps: string[] | null; distill: string };

export function accountDrawer(opts: {
  host: HTMLElement; device: ImportDevice; account: AiAccountRow;
  identity(): Promise<string | null>;
  usage(): AccountUsage; current(): Promise<boolean>; refresh(): Promise<void>;
  all(): void; changeCentral(): void; update(): void;
}): { close(): void; updateUsage(): void } {
  const { device, account } = opts;
  const key = account.key, brand = AI_BRAND[key] || account.label;
  const name = device.central ? '중앙 컴퓨터' : device.local ? '이 컴퓨터' : device.name;
  const bridge = (window as unknown as { livelyDesktop?: { computer?: PcActions } }).livelyDesktop?.computer;
  const remote = !device.central && !device.local && device.remoteAi === true && (key === 'claude' || key === 'codex');
  const supported = remote || device.local && bridge?.aiPcLogout && bridge.aiPcLogin;
  const actionable = device.online && (device.central ? account.scope !== 'shared' && showAiLogout(account) : !!supported);
  const opener = document.activeElement as HTMLElement | null;
  const layer = el('div', { class: 'cnh-account-layer' }) as HTMLElement;
  const panel = el('div', { class: 'cnh-account-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': brand + ' 계정 관리' }) as HTMLElement;
  const button = (text: string, cb: () => void, cls = '') => el('button', { type: 'button', class: 'btn ' + cls, text, onclick: cb }) as HTMLButtonElement;
  const row = (title: string, value: string | HTMLElement) => el('div', { class: 'cnh-account-row' }, el('span', { text: title }),
    typeof value === 'string' ? el('b', { text: value }) : value);
  const group = (...nodes: HTMLElement[]) => el('div', { class: 'cnh-account-group' }, ...nodes);
  const note = el('div', { class: 'cnh-account-note', role: 'status' }) as HTMLElement;
  let busy = false, disposed = false, waiting = false;
  function close(): void {
    if (disposed) return;
    disposed = true;
    layer.remove();
    if (opener?.isConnected) opener.focus();
  }
  const quit = button('×', () => { if (!busy) close(); }, 'btn-ghost');
  quit.setAttribute('aria-label', '계정 관리 닫기');
  const icon = el('span', { class: 'cnh-account-logo', 'aria-hidden': 'true' }) as HTMLElement;
  icon.innerHTML = AI_LOGO[key] || '';
  const identity = key === 'claude' || key === 'codex' ? el('b', { text: '확인 중', 'aria-live': 'polite' }) : null;
  panel.append(el('div', { class: 'cnh-account-row' }, el('h2', { text: 'AI 계정 관리' }), quit),
    el('div', { class: 'cnh-account-id' }, icon, el('strong', { text: brand })),
    group(row('기기', name), row('로그인 상태', device.online ? '연결됨' : '확인할 수 없어요'),
      ...(identity ? [row('로그인 계정', identity)] : [])));
  if (identity) void opts.identity().catch(() => null).then(value => {
    if (!disposed) identity.textContent = value || '확인할 수 없어요';
  });
  const usageBox = group();
  const updateUsage = (): void => {
    if (!device.central || disposed) return;
    const usage = opts.usage();
    usageBox.replaceChildren(row('자료 수집', usage.apps === null ? '확인 중' : usage.apps.join(' · ') || '연결된 앱 없음'), row('자료 증류', usage.distill));
  };
  if (device.central) { panel.append(el('h3', { text: '이 계정을 쓰는 곳' }), usageBox); updateUsage(); }
  note.textContent = !device.online ? '이 컴퓨터를 켜고 다시 확인해 주세요.'
    : device.central ? !actionable ? '이 계정은 여기에서 변경하거나 로그아웃할 수 없어요.'
      : '이 로그인으로 자료를 수집하거나 정리하고 있다면 계정을 바꾼 뒤 권한을 다시 확인해 주세요.'
    : device.memberProfile ? name + '에서 내 계정만 로그아웃해요. 다른 사람의 연결은 유지돼요.'
    : remote ? name + '에서만 로그아웃해요. 다른 기기의 로그인은 유지돼요.'
    : !device.local ? '해당 컴퓨터의 라이블리 앱에서 계정을 관리해 주세요.'
    : !supported ? '이 컴퓨터의 계정을 바꾸려면 라이블리 앱을 업데이트해 주세요.'
    : '이 컴퓨터에서만 변경해요. 중앙 컴퓨터의 로그인은 유지돼요.';
  panel.append(note);
  const cancel = button('로그인 취소', () => { if (waiting) void bridge?.aiLoginCancel?.().catch(() => {}); });
  cancel.hidden = true;
  async function act(change: boolean): Promise<void> {
    if (busy || !actionable || disposed) return;
    busy = true;
    const buttons = Array.from(panel.querySelectorAll('button'));
    buttons.forEach(b => { b.disabled = b !== cancel; });
    try {
      if (device.central) {
        const answer = await confirmDialog(change ? {
          title: '중앙 컴퓨터의 ' + brand + ' 계정을 바꿀까요?',
          message: '다른 계정으로 로그인하면 이 계정으로 하던 자료 수집이나 증류가 멈출 수 있어요.',
          note: '이 컴퓨터의 로그인은 그대로 유지돼요.', confirmText: '다른 계정으로 로그인',
        } : { ...aiLogoutConfirm({ label: brand }), title: '중앙 컴퓨터의 ' + brand + '에서 로그아웃할까요?', danger: true });
        if (!answer || disposed) return;
      }
      if (remote && !await confirmDialog({ title: name + '에서 ' + brand + ' 계정을 로그아웃할까요?',
        message: '선택한 컴퓨터에서 다시 사용하려면 로그인해야 해요.', confirmText: '로그아웃', danger: true })) return;
      if (!await opts.current() || disposed) { note.textContent = '연결 상태가 달라졌어요. 닫고 다시 확인해 주세요.'; return; }
      if (remote) {
        await logoutOnDevice(device, key);
      } else if (device.central) {
        if (change) { close(); opts.changeCentral(); return; }
        await api('/api/ui/me/ai-accounts/logout', { method: 'POST', body: JSON.stringify({ harness: key }) });
      } else {
        const out = await bridge!.aiPcLogout!({ harness: key });
        if (disposed || out.cancelled) return;
        if (!out.ok) { note.textContent = out.error || '로그아웃하지 못했어요.'; return; }
        if (change) {
          waiting = true;
          cancel.hidden = !bridge?.aiLoginCancel;
          note.textContent = '브라우저에서 다른 계정으로 로그인해 주세요.';
          const result = await bridge!.aiPcLogin!({ harness: key });
          if (disposed) return;
          if (!result.ok) {
            close(); toast('로그아웃했어요. 다시 연결하려면 로그인을 눌러 주세요.'); return;
          }
        }
      }
      if (!disposed) { close(); toast(change ? '로그인을 마쳤어요.' : brand + '에서 로그아웃했어요.'); }
    } catch {
      note.textContent = waiting ? '로그인을 마치지 못했어요. 창을 닫고 다시 로그인해 주세요.' : '계정 상태를 확인하지 못했어요. 다시 시도해 주세요.';
    } finally {
      waiting = false; busy = false; cancel.hidden = true;
      buttons.forEach(b => { b.disabled = false; });
      await opts.refresh();
    }
  }
  if (actionable) panel.append(el('div', { class: 'cnh-account-actions' },
    remote ? null : button('계정 변경', () => { void act(true); }, 'btn-primary'),
    button('로그아웃', () => { void act(false); }, 'btn-ghost cnh-account-out'), cancel));
  else if (!device.central) panel.append(button('기기 관리', () => { close(); opts.update(); }));
  panel.append(button('전체 AI 연결 관리', () => { close(); opts.all(); }, 'btn-ghost cnh-account-all'));
  layer.append(panel);
  layer.addEventListener('click', e => { if (!busy && e.target === layer) close(); });
  layer.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.stopPropagation(); if (!busy) close(); }
    if (e.key === 'Tab') {
      const controls = Array.from(panel.querySelectorAll<HTMLButtonElement>('button:not(:disabled):not([hidden])'));
      const first = controls[0], last = controls[controls.length - 1];
      if (!first || (e.shiftKey ? document.activeElement === first : document.activeElement === last)) {
        e.preventDefault(); (e.shiftKey ? last : first)?.focus();
      }
    }
  });
  opts.host.append(layer); quit.focus();
  return { close, updateUsage };
}
