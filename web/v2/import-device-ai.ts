import { api, el } from '../core.js';
import { aiLoginPanel, type AiLoginPanel } from '../ai-login-panel.js';
import { AI_BRAND, AI_LOGO, AI_ORDER } from '../lib/ai-logos.js';
import { boundElsewhere, readComputerState, type ComputerState } from '../lib/computer-rules.js';
import { CENTRAL_DEVICE, deviceLogin, readImportDevices, visibleImportDevices, type ImportDevice } from '../lib/import-devices.js';
import { computerBridge } from './me-computer.js';
import { openMeModal } from './me-modal.js';
import { mountAiList, type AiAccountRow, type AiList, type AiListHooks } from './onboarding-ai.js';

export interface DeviceAiList extends AiList {
  pcStatus(node: string, ai: string): { name: string; online: boolean; loggedIn: boolean | null; selected: boolean } | null | undefined;
  focusPcLogin(node: string, ai: string): Promise<void>;
  destroy(): void;
}

/** Lists and their panels stay mounted per device, so changing selection never restarts login. */
export function mountDeviceAiList(host: HTMLElement, selector: HTMLElement, hooks: AiListHooks & { onDeviceChange?(): void }): DeviceAiList {
  const central: ImportDevice = { id: CENTRAL_DEVICE, name: '중앙 컴퓨터', online: true, local: false, central: true, harnesses: null, logins: null };
  let devices: ImportDevice[] = [central], selected = '', accounts: AiAccountRow[] = [], stopped = false;
  let requestedCentral: string | null = null;
  let localNodeId: string | undefined;
  let loaded = false;
  let inflight: Promise<void> | null = null;
  let facts: Promise<void> | null = null;
  const lists = new Map<string, { host: HTMLElement; list: AiList; observer: MutationObserver }>();
  const alive = (): boolean => !stopped && hooks.alive();
  const manage = (): void => openMeModal({ tab: 'computer' });
  const add = (): void => {
    selector.querySelector('.cnh-device-menu')?.remove();
    const box = el('div', { class: 'cnh-device-menu', role: 'dialog', 'aria-label': '다른 컴퓨터 더하기' },
      el('b', { text: '다른 컴퓨터 더하기' }),
      el('p', { text: '그 컴퓨터에 Lively 앱을 설치하고 같은 계정으로 로그인하면 여기에 나타나요.' }),
      el('a', { class: 'btn btn-sm', href: 'https://app.lvly.io/download', target: '_blank', rel: 'noopener', text: '앱 받기' }),
      el('button', { type: 'button', class: 'btn btn-sm', text: '설치 링크 복사', onclick: () => { void navigator.clipboard.writeText('https://app.lvly.io/download'); } }),
      el('button', { type: 'button', class: 'btn btn-sm', text: '닫기', onclick: () => box.remove() }));
    selector.append(box);
  };
  const rowsFor = (d: ImportDevice): AiAccountRow[] => AI_ORDER.map((key) => {
    const a = accounts.find((r) => r.key === key);
    const installed = d.central ? a?.installed ?? null : d.harnesses ? d.harnesses.includes(key) : null;
    const loggedIn = d.central ? a?.loggedIn ?? null : deviceLogin(d, key);
    return { ...a, key, label: a?.label || AI_BRAND[key] || key, loggedIn, pc: null,
      scope: d.central ? a?.scope : undefined,
      pending: d.central ? a?.pending : false, disabled: !d.online || (d.central && (!a || installed === false)),
      loginRequired: !d.central && installed === true && loggedIn === false,
      statusText: !d.online ? '꺼져 있어요' : installed === false ? '설치가 필요해요' : loggedIn === null ? '연결 상태 확인 안 됨' : loggedIn ? '연결됨' : '',
    };
  });
  const guidance = (d: ImportDevice, a: AiAccountRow): AiLoginPanel => {
    const missing = d.harnesses?.includes(a.key) === false;
    const action = a.loginRequired ? '로그인' : '연결';
    const panel = el('div', { class: 'aiacct-login cnh-device-guide' },
      el('b', { text: `${d.name}에서 ${AI_BRAND[a.key] || a.label} ${action}하기` }),
      el('p', { text: !d.online ? '이 컴퓨터를 켜면 AI를 보고 연결할 수 있어요.' : d.local ? ['claude', 'codex'].includes(a.key) ? 'Lively 앱을 업데이트한 뒤 다시 연결해 주세요. 기기 관리에서 앱 업데이트를 확인할 수 있어요.' : '이 AI는 이 컴퓨터에서 앱 안의 간편 로그인을 아직 지원하지 않아요. 해당 AI 도구에서 직접 로그인해 주세요. 이 화면에서는 로그인 여부를 확인할 수 없어요.' : missing
        ? '그 컴퓨터에서 Lively 앱을 열고 가져오기에서 이 AI를 연결해 주세요. 설치 확인과 로그인은 그 컴퓨터에서 진행해요.'
        : `${d.name}에서 Lively 앱을 열고 [가져오기] → [이 컴퓨터]에서 ${AI_BRAND[a.key] || a.label}의 [${action}]을 눌러 주세요.` }),
      el('button', { type: 'button', class: 'btn btn-sm', text: '기기 관리', onclick: manage })) as HTMLElement;
    return { panel, run() { /* Guidance never runs a central login on behalf of another PC. */ } };
  };
  const current = (id: string): ImportDevice | undefined => devices.find((d) => d.id === id);
  const pcByNode = (node: string): ImportDevice | undefined => current(node === localNodeId ? '@this' : node);
  const show = (id: string): AiList | undefined => {
    const changed = selected !== id;
    selected = id;
    for (const [key, entry] of lists) { entry.host.hidden = key !== id; if (key !== id) entry.list.close?.(); }
    const d = current(id);
    if (!d) return;
    let entry = lists.get(id);
    if (!entry) {
      const listHost = el('div', { class: 'ob-opt-cards ob-ai cnh-device-cards', 'data-device': id }) as HTMLElement;
      host.append(listHost);
      const list = mountAiList(listHost, { ...hooks, fixedCards: true, probe: d.central, alive,
        loadRows: async () => { await loadFacts(); return rowsFor(current(id) || { ...d, online: false }); },
        createPanel: (a, reload) => {
          const target = current(id);
          if (!target?.online || a.disabled) return guidance(target || { ...d, online: false }, a);
          if (target.central) return aiLoginPanel(a, reload, { guide: true, central: true });
          const bridge = (window as unknown as { livelyDesktop?: { computer?: { aiPcLogin?: unknown } } }).livelyDesktop?.computer;
          if (target.local && ['claude', 'codex'].includes(a.key) && typeof bridge?.aiPcLogin === 'function') return aiLoginPanel(a, reload, { guide: true, headless: true, onCentral: () => { openCentral(a.key); } });
          return guidance(target, a);
        },
        onPanel: (key) => {
          const index = AI_ORDER.indexOf(key);
          listHost.style.setProperty('--ai-tail', `${(Math.max(0, index) + .5) * 20}%`);
          const panel = listHost.querySelector<HTMLElement>('.ob-ai-open > .aiacct-login');
          if (panel && !panel.querySelector('.cnh-ai-close')) panel.prepend(el('button', { type: 'button', class: 'cnh-ai-close', 'aria-label': '연결 창 닫기', text: '✕', onclick: () => list.close?.() }));
        },
        onRows: (ready) => { paintSelector(); hooks.onRows(ready); if (requestedCentral && id === CENTRAL_DEVICE) { const key = requestedCentral; requestedCentral = null; list.openCentral(key); } },
      });
      const observer = new MutationObserver(() => {
        const panel = listHost.querySelector<HTMLElement>('.ob-ai-open > .aiacct-login');
        if (panel && !panel.querySelector('.cnh-ai-close')) panel.prepend(el('button', { type: 'button', class: 'cnh-ai-close', 'aria-label': '연결 창 닫기', text: '✕', onclick: () => list.close?.() }));
      });
      observer.observe(listHost, { childList: true, subtree: true });
      entry = { host: listHost, list, observer }; lists.set(id, entry);
    }
    entry.host.hidden = false;
    entry.host.dataset.offline = String(!d.online);
    void entry.list.reload();
    paintSelector();
    if (changed) hooks.onDeviceChange?.();
    return entry.list;
  };
  const deviceButton = (d: ImportDevice): HTMLElement => {
    const keys = AI_ORDER.filter((k) => (d.central ? accounts.find((a) => a.key === k)?.loggedIn : deviceLogin(d, k)) === true);
    const unknown = d.online && rowsFor(d).some((a) => !a.disabled && a.loggedIn === null && (d.central ? a.installed !== false : d.harnesses === null || d.harnesses.includes(a.key)));
    const status = !d.online ? '꺼져 있어요' : keys.length ? `${keys.length}개 연결` : unknown ? '연결 상태 확인 안 됨' : '연결된 AI 없음';
    const logos = el('span', { class: 'cnh-device-logos', 'aria-hidden': 'true' }) as HTMLElement;
    for (const key of keys) { const logo = el('i') as HTMLElement; logo.innerHTML = AI_LOGO[key] || ''; logos.append(logo); }
    return el('button', { type: 'button', class: 'cnh-device', role: 'tab', 'aria-selected': String(d.id === selected), title: `${d.name} · ${status}`, onclick: () => show(d.id) },
      el('span', { class: 'cnh-device-dot', 'data-online': String(d.online), 'aria-hidden': 'true' }),
      el('span', { class: 'cnh-device-text' }, el('b', { text: d.local ? '이 컴퓨터' : d.name }),
        el('span', { class: 'cnh-device-status' }, logos, status)),
    ) as HTMLElement;
  };
  function paintSelector(): void {
    const visible = visibleImportDevices(devices, selected), hidden = devices.filter((d) => !visible.includes(d));
    const chosen = current(selected);
    const connected = chosen ? rowsFor(chosen).filter((a) => a.loggedIn === true).map((a) => AI_BRAND[a.key] || a.label) : [];
    host.dataset.deviceStatus = chosen ? !chosen.online ? `${chosen.name}이 꺼져 있어요` : connected.length ? `${chosen.local ? '이 컴퓨터' : chosen.name} · ${connected.join(' · ')}` : '하나만 있으면 됩니다' : '';
    const head = host.closest('[data-sec="ai"]')?.querySelector('.cnh-ph-r');
    if (head) head.textContent = host.dataset.deviceStatus || '';
    const row = el('div', { class: 'cnh-device-tabs', role: 'tablist', 'aria-label': 'AI를 연결할 기기' }, ...visible.map(deviceButton));
    selector.replaceChildren(row, el('button', { type: 'button', class: 'cnh-device-more', text: hidden.length ? `+${hidden.length}대 더` : '+', 'aria-label': '다른 기기 보기', onclick: () => {
      if (!hidden.length) { add(); return; }
      selector.querySelector('.cnh-device-menu')?.remove();
      const menu = el('div', { class: 'cnh-device-menu', role: 'dialog', 'aria-label': '다른 기기' }, ...hidden.map(deviceButton),
        el('button', { type: 'button', class: 'btn btn-sm', text: '다른 컴퓨터 더하기', onclick: add }),
        el('button', { type: 'button', class: 'btn btn-sm', text: '기기 관리', onclick: manage }),
        el('button', { type: 'button', class: 'btn btn-sm', text: '닫기', onclick: () => menu.remove() })); selector.append(menu);
    } }));
  }
  const loadFacts = (): Promise<void> => {
    if (facts) return facts;
    facts = (async () => {
      const data = await api('/api/ui/me/ai-accounts') as { accounts?: AiAccountRow[]; devices?: unknown };
      let pc: ComputerState | null = null;
      try { pc = readComputerState(await computerBridge()?.state()); } catch { /* Browser or old app. */ }
      if (!alive()) return;
      accounts = data.accounts || [];
      devices = readImportDevices(data.devices);
      localNodeId = undefined;
      if (pc && !boundElsewhere(pc.gatewayUrl, location.origin)) {
        localNodeId = pc.node.id || undefined;
        let local = devices.find((d) => d.id === localNodeId);
        if (!local) { local = { id: pc.node.id || '@this', name: '이 컴퓨터', online: true, local: true, central: false, harnesses: pc.tools.filter((t) => t.detected).map((t) => t.id), logins: null }; devices.unshift(local); }
        // Registration may assign a node id while installation/login is running.
        // Keep the current computer's UI identity stable; facts still come from its detected node.
        local.id = '@this'; local.local = true;
      }
      devices.push(central);
      loaded = true;
      if (!current(selected)) selected = devices.find((d) => d.local)?.id || CENTRAL_DEVICE;
    })().finally(() => { facts = null; });
    return facts;
  };
  const reload = (): Promise<void> => {
    if (inflight) return inflight;
    inflight = (async () => {
      await loadFacts();
      if (!alive()) return;
      for (const entry of lists.values()) await entry.list.reload();
      show(selected);
    })().catch(() => {
      if (!alive()) return;
      selector.replaceChildren(el('span', { text: '기기 상태를 불러오지 못했어요.' }), el('button', { type: 'button', class: 'btn btn-sm', text: '다시 시도', onclick: () => { void reload(); } }));
    }).finally(() => { inflight = null; });
    return inflight;
  };
  host.replaceChildren();
  const openCentral = (key: string): boolean => {
    requestedCentral = key;
    if (accounts.length) {
      show(CENTRAL_DEVICE);
      const list = lists.get(CENTRAL_DEVICE)?.list;
      if (list?.row(key)) { requestedCentral = null; return list.openCentral(key); }
    }
    return true;
  };
  const timer = setInterval(() => { if (alive()) void reload(); }, 8000);
  const unsub = computerBridge()?.onChange(() => { void reload(); });
  const keydown = (e: KeyboardEvent): void => { if (e.key === 'Escape') { lists.get(selected)?.list.close?.(); selector.querySelector('.cnh-device-menu')?.remove(); } };
  host.addEventListener('keydown', keydown);
  void reload();
  return { reload, row: (key) => accounts.find((a) => a.key === key) || null,
    close: () => lists.get(selected)?.list.close?.(),
    openCentral,
    pcStatus(node, ai) {
      if (!loaded) return undefined;
      const d = pcByNode(node);
      return d && !d.central ? { name: d.name, online: d.online, loggedIn: deviceLogin(d, ai), selected: selected === d.id } : null;
    },
    async focusPcLogin(node, ai) {
      const d = pcByNode(node);
      if (!d || d.central) return;
      const list = show(d.id);
      await list?.reload();
      if (alive() && selected === d.id) list?.focusAction?.(ai);
    },
    destroy() { stopped = true; for (const entry of lists.values()) entry.observer.disconnect(); clearInterval(timer); unsub?.(); host.removeEventListener('keydown', keydown); },
  };
}
