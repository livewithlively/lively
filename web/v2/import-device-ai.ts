import { devicePanel } from './device-ai-panel.js';
import { api, el } from '../core.js';
import { aiLoginPanel, type AiLoginPanel } from '../ai-login-panel.js';
import { AI_BRAND, AI_LOGO, AI_ORDER } from '../lib/ai-logos.js';
import { boundElsewhere, readComputerState, type ComputerState } from '../lib/computer-rules.js';
import { CENTRAL_DEVICE, deviceLogin, firstImportDevice, readImportDevices, visibleImportDevices, type ImportDevice } from '../lib/import-devices.js';
import { computerKind } from '../lib/computer-kind.js';
import { computerBridge } from './me-computer.js';
import { openMeModal } from './me-modal.js';
import { deviceTabSlider } from './import-device-slider.js';
import { accountDrawer, type AccountUsage } from './import-account-drawer.js';
import { showAiLogout } from '../lib/ai-account-view.js';
import { mountAiList, type AiAccountRow, type AiList, type AiListHooks } from './onboarding-ai.js';

export interface DeviceAiList extends AiList {
  pcStatus(node: string, ai: string): { name: string; online: boolean; loggedIn: boolean | null; selected: boolean } | null | undefined;
  focusPcLogin(node: string, ai: string): Promise<void>;
  updateUsage(): void;
  destroy(): void;
}

let deviceListCount = 0;

/** Lists and their panels stay mounted per device, so changing selection never restarts login. */
export function mountDeviceAiList(host: HTMLElement, selector: HTMLElement, hooks: AiListHooks & {
  onDeviceChange?(): void;
  usage?(key: string): AccountUsage;
  changeCentral?(key: string): void;
}): DeviceAiList {
  let drawer: ReturnType<typeof accountDrawer> | undefined;
  const central: ImportDevice = { id: CENTRAL_DEVICE, name: '중앙 컴퓨터', online: true, local: false, central: true, harnesses: null, logins: null };
  let devices: ImportDevice[] = [central], selected = CENTRAL_DEVICE, accounts: AiAccountRow[] = [], stopped = false;
  let firstFacts = true;
  let picked = false, follow: string | null = null;   // 사람이 기기를 고르거나 로그인을 시작하면 picked. 그 뒤로는 기기를 스스로 바꾸지 않는다(#6707)
  type CentralOpts = Parameters<AiList['openCentral']>[1];
  let requestedCentral: { key: string; options: CentralOpts } | null = null;
  let localNodeId: string | undefined;
  let inflight: Promise<void> | null = null;
  let facts: Promise<void> | null = null;
  const lists = new Map<string, { host: HTMLElement; list: AiList; observer: MutationObserver }>();
  const alive = (): boolean => !stopped && hooks.alive();
  const tabId = (id: string): string => tabsId + '-' + encodeURIComponent(id);
  const tabsId = 'import-ai-' + (++deviceListCount);
  const row = el('div', { class: 'cnh-device-tabs', role: 'tablist', 'aria-label': 'AI를 연결할 기기' }) as HTMLElement;
  const more = el('button', { type: 'button', class: 'cnh-device-more', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }) as HTMLButtonElement;
  const slider = deviceTabSlider(row);
  let menu: HTMLElement | null = null;
  let menuDevices: string | null = null;
  const closeMenu = (focus = false): void => {
    menu?.remove();
    menu = null;
    menuDevices = null;
    more.setAttribute('aria-expanded', 'false');
    if (focus) more.focus();
  };
  const openMenu = (box: HTMLElement): void => {
    closeMenu();
    menu = box;
    selector.append(box);
    more.setAttribute('aria-expanded', 'true');
    (box.querySelector<HTMLElement>('[data-device-id]') || box.querySelector<HTMLElement>('button, a'))?.focus({ preventScroll: true });
  };
  const manage = (): void => openMeModal({ tab: 'computer' });
  const add = (): void => {
    const box = el('div', { class: 'cnh-device-menu', role: 'dialog', 'aria-label': '다른 컴퓨터 더하기' },
      el('b', { text: '다른 컴퓨터 더하기' }),
      el('p', { text: '그 컴퓨터에 Lively 앱을 설치하고 같은 계정으로 로그인하면 여기에 나타나요.' }),
      el('a', { class: 'btn btn-sm', href: 'https://app.lvly.io/download', target: '_blank', rel: 'noopener', text: '앱 받기' }),
      el('button', { type: 'button', class: 'btn btn-sm', text: '설치 링크 복사', onclick: () => { void navigator.clipboard.writeText('https://app.lvly.io/download'); } }),
      el('button', { type: 'button', class: 'btn btn-sm', text: '닫기', onclick: () => closeMenu(true) })) as HTMLElement;
    openMenu(box);
  };
  const rowsFor = (d: ImportDevice): AiAccountRow[] => AI_ORDER.map((key) => {
    const a = accounts.find((r) => r.key === key);
    const soon = key !== 'claude' && key !== 'codex';
    const installed = d.central ? a?.installed ?? null : d.harnesses ? d.harnesses.includes(key) : null;
    const loggedIn = d.central ? a?.loggedIn ?? null : deviceLogin(d, key);
    return { ...a, key, label: a?.label || AI_BRAND[key] || key, installed, loggedIn: soon ? false : loggedIn, pc: null, soon,
      // Only an explicit central deep link may open an installed legacy provider.
      // Its ordinary card still has no login or management action.
      pending: d.central ? a?.pending : false, disabled: !d.online || (d.central ? !a || installed === false || (soon && !installed) : soon),
      statusText: soon ? '' : !d.online ? '꺼져 있어요' : loggedIn === true ? '연결됨' : '',
      scope: d.central ? a?.scope : undefined,
    };
  });
  const guidance = (d: ImportDevice, a: AiAccountRow): AiLoginPanel => {
    const action = a.installed === false ? '설치' : '로그인';
    const panel = el('div', { class: 'aiacct-login cnh-device-guide' },
      el('b', { text: `${d.name}에서 ${AI_BRAND[a.key] || a.label} ${action}하기` }),
      el('p', { text: !d.online ? '이 컴퓨터를 켜면 AI를 보고 연결할 수 있어요.' : d.local ? ['claude', 'codex'].includes(a.key) ? 'Lively 앱을 업데이트한 뒤 다시 연결해 주세요. 기기 관리에서 앱 업데이트를 확인할 수 있어요.' : '이 AI는 이 컴퓨터에서 앱 안의 간편 로그인을 아직 지원하지 않아요. 해당 AI 도구에서 직접 로그인해 주세요. 이 화면에서는 로그인 여부를 확인할 수 없어요.' : `${d.name}의 라이블리가 아직 이 기능을 지원하지 않아요. 기기 관리에서 업데이트를 확인해 주세요.` }),
      el('button', { type: 'button', class: 'btn btn-sm', text: '기기 관리', onclick: manage })) as HTMLElement;
    return { panel, run() { /* Guidance never runs a central login on behalf of another PC. */ } };
  };
  const current = (id: string): ImportDevice | undefined => devices.find((d) => d.id === id);
  const pcByNode = (node: string): ImportDevice | undefined => current(node === localNodeId ? '@this' : node);
  const show = (id: string, previous?: DOMRect): AiList | undefined => {
    const changed = selected !== id;
    const d = current(id);
    if (!d) return;
    if (changed) drawer?.close();
    selected = id;
    for (const [key, entry] of lists) { entry.host.hidden = key !== id; if (key !== id) entry.list.close?.(); }
    let entry = lists.get(id);
    if (!entry) {
      const listHost = el('div', { class: 'ob-opt-cards ob-ai cnh-device-cards', id: tabId(id) + '-cards', role: 'tabpanel', 'aria-labelledby': tabId(id), 'data-device': id }) as HTMLElement;
      host.append(listHost);
      let firstPaint = true;
      //  팝업의 ✕. (#6324) 가져오기의 큰 창 안(.cnh-login)에서는 칸이 창의 한 칸이라 ✕ 를 보이지 않는다(57-connect-hub.css) — 목록이 창과 페이지를
      //   오가므로 단추는 그대로 두고 보이기만 가른다(창에서 돌아온 팝업에 ✕ 가 없지 않게).
      const addClose = (): void => {
        const panel = listHost.querySelector<HTMLElement>('.ob-ai-open > .aiacct-login');
        if (panel && !panel.querySelector('.cnh-ai-close')) panel.prepend(el('button', { type: 'button', class: 'cnh-ai-close', 'aria-label': '연결 창 닫기', text: '✕', onclick: () => list.close?.() }));
      };
      const list = mountAiList(listHost, { ...hooks, fixedCards: true, probe: d.central, alive,
        onOpen: (key) => {
          const device = current(id), account = list.row(key);
          if (!device || !account?.loggedIn || selected !== id || !alive()) return;
          const node = device.local ? localNodeId : device.id;
          drawer?.close();
          drawer = accountDrawer({
            host: host.closest<HTMLElement>('.cnh') || host, device, account,
            identity: async () => {
              if (!device.online || (!device.central && !node)) return null;
              const params = new URLSearchParams({ ai: key });
              if (node && !device.central) {
                params.set('node', node);
                if (device.memberProfile) params.set('memberProfile', 'true');
              }
              const data = await api('/api/ui/me/ai-accounts/identity?' + params);
              return typeof data?.identity === 'string' ? data.identity : null;
            },
            usage: () => hooks.usage?.(key) ?? { apps: null, distill: '확인 중' },
            current: async () => {
              await loadFacts();
              const target = current(id);
              if (!alive() || selected !== id || !target?.online || device.memberProfile !== target.memberProfile) return false;
              const latest = rowsFor(target).find(a => a.key === key);
              if (!latest?.loggedIn || latest.disabled) return false;
              return target.central ? latest.scope !== 'shared' && showAiLogout(latest) : target.local || target.remoteAi === true;
            },
            refresh: async () => { if (alive()) await reload(); },
            all: () => hooks.onOpen?.(key), update: manage,
            changeCentral: () => { if (hooks.changeCentral) hooks.changeCentral(key); else openCentral(key, { again: true }); },
          });
        },
        onLogin: (key, central) => hooks.onLogin?.(key, central || d.central, !central) ?? false,
        loadRows: async () => {
          // The selector already has device facts when a tab first opens.
          if (firstPaint) firstPaint = false;
          else await loadFacts();
          return rowsFor(current(id) || { ...d, online: false });
        },
        createPanel: (a, reload) => {
          const target = current(id);
          if (!target?.online || a.disabled) return guidance(target || { ...d, online: false }, a);
          //  (#6324) 로그인을 마치면 같은 칸에서 서버가 더 필요하다는 것(이 PC 로그인 뒤 서버 로그인 · 자료 정리 승인)을 잇는다 — 나중에 다른 창에서 다시 묻지 않게.
          const then = hooks.afterLogin ? (x: { pc: boolean; peek?: boolean }) => hooks.afterLogin!(a.key, x) : undefined;
          if (target.central) return aiLoginPanel(a, reload, { guide: true, central: true, then });
          const bridge = (window as unknown as { livelyDesktop?: { computer?: { aiPcLogin?: unknown } } }).livelyDesktop?.computer;
          if (target.local && ['claude', 'codex'].includes(a.key) && typeof bridge?.aiPcLogin === 'function') return aiLoginPanel(a, reload, {
            guide: true, headless: true, then, onCentral: () => { if (!hooks.onLogin?.(a.key, true)) openCentral(a.key); },
          });
          if (!target.local && target.remoteAi && (a.key === 'claude' || a.key === 'codex')) {
            return devicePanel(target, a.key, a.installed === false, () => list.close?.(), reload,
              () => alive() && selected === id && current(id)?.online === true && target.memberProfile === current(id)?.memberProfile);
          }
          return guidance(target, a);
        },
        onPanel: (key) => {
          picked = true;
          const index = AI_ORDER.indexOf(key);
          listHost.style.setProperty('--ai-tail', `${(Math.max(0, index) + .5) * 20}%`);
          addClose();
        },
        onRows: (ready) => {
          paintSelector(); hooks.onRows(ready);
          if (!requestedCentral || id !== CENTRAL_DEVICE) return;
          const { key, options } = requestedCentral;
          requestedCentral = null;
          list.openCentral(key, options);
        },
      });
      const observer = new MutationObserver(addClose);
      observer.observe(listHost, { childList: true, subtree: true });
      entry = { host: listHost, list, observer }; lists.set(id, entry);
    } else {
      void entry.list.reload();
    }
    entry.host.hidden = false;
    entry.host.dataset.offline = String(!d.online);
    paintSelector(previous);
    if (changed) hooks.onDeviceChange?.();
    return entry.list;
  };
  const deviceButton = (d: ImportDevice, inMenu = false): HTMLButtonElement => {
    const keys = rowsFor(d).filter(a => a.loggedIn === true).map(a => a.key);
    const unknown = d.online && rowsFor(d).some((a) => !a.disabled && a.loggedIn === null && (d.central ? a.installed !== false : d.harnesses === null || d.harnesses.includes(a.key)));
    const status = !d.online ? '꺼져 있어요' : keys.length ? `${keys.length}개 연결` : unknown ? '연결 상태 확인 안 됨' : '연결된 AI 없음';
    const logos = el('span', { class: 'cnh-device-logos', 'aria-hidden': 'true' }) as HTMLElement;
    for (const key of keys) { const logo = el('i') as HTMLElement; logo.innerHTML = AI_LOGO[key] || ''; logos.append(logo); }
    const icon = el('span', { class: 'cnh-device-icon', 'aria-hidden': 'true' }) as HTMLElement;
    //  #6555 — 노트북 · 데스크톱은 연결 프로그램이 잰 배터리로 가른다(내 컴퓨터와 같은 판정 lib/computer-kind.ts · 못 쟀을 때만 이름).
    //   맥미니 그림은 더보기에서 데스크톱을 이름으로 한 번 더 나눌 때만 쓴다(배터리로는 맥미니 · 아이맥을 가를 수 없다).
    const form = d.central ? null : computerKind(d.battery, d.name + ' ' + d.id);
    const kind = !form ? 'server' : form === 'desktop' && inMenu && /mac[ -]?mini|맥미니/i.test(d.name) ? 'mini' : form;
    const shapes = { mini: '<rect x="2" y="6" width="20" height="12" rx="3"/><path d="M6 14h.1M14 14h4"/>', server: '<rect x="4" y="3" width="16" height="7" rx="2"/><rect x="4" y="14" width="16" height="7" rx="2"/><path d="M8 6.5h.01M8 17.5h.01M12 6.5h5M12 17.5h5"/>', laptop: '<rect x="5" y="4" width="14" height="12" rx="1.5"/><path d="M5 16 2 20h20l-3-4M10 20h4"/>', desktop: '<rect x="3" y="3" width="18" height="13" rx="2"/><path d="M12 16v5M8 21h8"/>' };
    icon.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" data-kind="${kind}">${shapes[kind]}</svg>`;
    const button = el('button', { type: 'button', class: inMenu ? 'cnh-choice' : 'cnh-device', 'data-device-id': d.id, role: inMenu ? null : 'tab',
      id: inMenu ? null : tabId(d.id), 'aria-controls': !inMenu && lists.has(d.id) ? tabId(d.id) + '-cards' : null,
      'aria-selected': inMenu ? null : String(d.id === selected), tabindex: inMenu || d.id === selected ? '0' : '-1', title: `${d.name} · ${status}`,
      onclick: (event: MouseEvent) => {
        if (d.id === selected) return;
        const previous = event.detail > 0 ? slider.beforePointerSelection() : undefined;
        if (inMenu) closeMenu();
        picked = true;
        show(d.id, previous);
        if (inMenu) row.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
      } },
      inMenu ? null : el('span', { class: 'cnh-device-dot', 'data-online': String(d.online), 'aria-hidden': 'true' }),
      icon,
      inMenu ? el('span', { class: 'cnh-choice-name', text: d.local ? '이 컴퓨터' : d.name }) : el('span', { class: 'cnh-device-text' }, el('b', { text: d.local ? '이 컴퓨터' : d.name }),
        el('span', { class: keys.length ? 'cnh-device-status cnh-device-connected' : 'cnh-device-status' }, logos, el('span', { class: 'cnh-device-status-label', text: status }))),
    ) as HTMLButtonElement;
    if (inMenu && d.shared) {
      const badge = el('span', { class: 'cnh-share-badge', text: d.mine ? '공유 중' : '공유받음' });
      badge.prepend(menuIcon('<circle cx="9" cy="8" r="4"/><path d="M2 21v-2c0-6 14-6 14 0v2M16 4a4 4 0 0 1 0 8M18 15q4 1 4 6"/>'));
      button.append(badge);
    }
    if (inMenu && d.online) button.append(menuIcon('<path d="m9 5 7 7-7 7"/>'));
    return button;
  };
  function menuIcon(shape: string) {
    const icon = el('span', { class: 'cnh-choice-icon', 'aria-hidden': 'true' });
    icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + shape + '</svg>';
    return icon;
  }
  function deviceMenu(hidden: ImportDevice[]) {
    const groups = el('div', { class: 'cnh-choice-groups' });
    for (const online of [true, false]) {
      const list = hidden.filter(d => d.online === online);
      if (!list.length) continue;
      const label = online ? '온라인' : '오프라인';
      groups.append(el('div', { role: 'group', 'aria-label': label, 'data-online': String(online) },
        el('div', { class: 'cnh-choice-label' }, label, el('span', { text: String(list.length) })),
        ...list.map(d => deviceButton(d, true))));
    }
    return el('div', { class: 'cnh-device-menu cnh-choices', role: 'dialog', 'aria-label': '다른 기기' },
      el('div', { class: 'cnh-choice-head' }, el('b', { text: '다른 기기' }),
        el('button', { type: 'button', 'aria-label': '닫기', onclick: () => closeMenu(true) }, menuIcon('<path d="m5 5 14 14M5 19 19 5"/>'))),
      groups,
      el('div', { class: 'cnh-choice-foot' },
        el('button', { type: 'button', onclick: add }, menuIcon('<path d="M12 3v18M3 12h18"/>'), '기기 추가'),
        el('button', { type: 'button', onclick: () => { closeMenu(); manage(); } },
          menuIcon('<path d="m10 2 4 0 1 3 3 1 3-1 2 4-3 2v2l3 2-2 4-3-1-3 1-1 3h-4l-1-3-3-1-3 1-2-4 3-2v-2L1 9l2-4 3 1 3-1Z"/><circle cx="12" cy="12" r="3"/>'), '기기 관리'))) as HTMLElement;
  }
  function paintSelector(previous?: DOMRect): void {
    const candidates = visibleImportDevices(devices, selected);
    const width = selector.clientWidth;
    const capacity = width >= 530 ? 4 : width >= 405 ? 3 : width >= 270 ? 2 : 1;
    const visible = candidates.slice(0, capacity);
    const selectedDevice = current(selected);
    if (selectedDevice && !visible.includes(selectedDevice)) visible[visible.length - 1] = selectedDevice;
    const hidden = devices.filter(d => !visible.includes(d));
    const menuVersion = JSON.stringify(hidden.map(d => [d.id, d.name, d.online, d.shared, d.mine, d.harnesses, d.logins]));
    if (menuDevices !== null && menuDevices !== menuVersion) closeMenu(menu?.contains(document.activeElement));
    const buttons = visible.map(d => {
      const fresh = deviceButton(d);
      const prior = row.querySelector<HTMLButtonElement>(`[data-device-id="${CSS.escape(d.id)}"]`);
      if (!prior) return fresh;
      prior.setAttribute('aria-selected', String(d.id === selected));
      if (lists.has(d.id)) prior.setAttribute('aria-controls', tabId(d.id) + '-cards');
      prior.tabIndex = d.id === selected ? 0 : -1;
      prior.title = fresh.title;
      if (prior.innerHTML !== fresh.innerHTML) prior.replaceChildren(...fresh.childNodes);
      return prior;
    });
    if (!row.isConnected) selector.replaceChildren(row, more);
    const focused = row.contains(document.activeElement) ? document.activeElement : null;
    const old = Array.from(row.querySelectorAll<HTMLButtonElement>('.cnh-device'));
    let cursor: Element | null = old[0] || null;
    for (const button of buttons) {
      if (button !== cursor) row.insertBefore(button, cursor);
      cursor = button.nextElementSibling;
    }
    for (const button of old) if (!buttons.includes(button)) button.remove();
    const selectedTab = buttons.find(button => button.dataset.deviceId === selected) || null;
    if (focused && document.activeElement !== focused) {
      const nextFocus = buttons.find(button => button === focused) || selectedTab;
      nextFocus?.focus({ preventScroll: true });
    }
    more.textContent = hidden.length ? `+${hidden.length}대 더` : '+';
    more.setAttribute('aria-label', hidden.length ? `다른 기기 ${hidden.length}대 보기` : '다른 컴퓨터 더하기');
    more.onclick = () => {
      if (menu) { closeMenu(true); return; }
      if (!hidden.length) { add(); return; }
      openMenu(deviceMenu(hidden));
      menuDevices = menuVersion;
    };
    slider.select(selectedTab, previous);
  }
  const resize = new ResizeObserver(() => { if (alive() && row.isConnected) paintSelector(); });
  resize.observe(selector);
  const menuKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && menu) { event.stopPropagation(); closeMenu(true); }
  };
  selector.addEventListener('keydown', menuKeydown);
  row.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const tabs = Array.from(row.querySelectorAll<HTMLButtonElement>('.cnh-device'));
    const index = tabs.findIndex(button => button === event.target);
    if (index < 0) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : (index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
    const id = tabs[next].dataset.deviceId;
    if (id && id !== selected) show(id);
    tabs[next].focus({ preventScroll: true });
  });
  const loadFacts = (): Promise<void> => {
    if (facts) return facts;
    facts = (async () => {
      const data = await api('/api/ui/me/ai-accounts') as { accounts?: AiAccountRow[]; devices?: unknown };
      let pc: ComputerState | null = null;
      try { pc = readComputerState(await computerBridge()?.state()); } catch { /* Browser or old app. */ }
      if (!alive()) return;
      const previousDevice = current(selected), previousLocalNodeId = localNodeId;
      accounts = data.accounts || [];
      devices = readImportDevices(data.devices);
      localNodeId = undefined;
      // Legacy servers omit devices. Once a list is available, a missing registered ID can mean revoked access.
      const localAllowed = !pc?.node.id || !Array.isArray(data.devices) ||
        devices.some(d => d.id === pc.node.id && !d.memberProfile && d.mine !== false);
      if (pc && localAllowed && !boundElsewhere(pc.gatewayUrl, location.origin)) {
        localNodeId = pc.node.id || undefined;
        let local = devices.find((d) => d.id === localNodeId);
        if (!local) { local = { id: pc.node.id || '@this', name: '이 컴퓨터', online: true, local: true, central: false, harnesses: pc.tools.filter((t) => t.detected).map((t) => t.id), logins: null }; devices.unshift(local); }
        // Registration may assign a node id while installation/login is running.
        // Keep the current computer's UI identity stable; facts still come from its detected node.
        // Old apps can omit tool probes. Keep the node's measured facts until the app reports tools.
        if (pc.tools.length) local.harnesses = pc.tools.filter((t) => t.detected).map((t) => t.id);
        local.id = '@this'; local.local = true;
        for (const d of devices) if (localNodeId && d.hostNode === localNodeId) d.name = '이 컴퓨터 (격리)';
      }
      devices.push(central);
      const selectedDevice = current(selected);
      if (!selectedDevice || selectedDevice.memberProfile !== previousDevice?.memberProfile ||
          (previousDevice?.online && !selectedDevice.online) || (selectedDevice.local && localNodeId !== previousLocalNodeId)) drawer?.close();
      const first = firstImportDevice(devices, localNodeId);
      if (firstFacts || !current(selected)) selected = first;
      else if (first !== selected) follow = first;   // 보고 있는 사이에 격리 실행의 준비가 끝났다
      firstFacts = false;
    })().finally(() => { facts = null; });
    return facts;
  };
  const reload = (): Promise<void> => {
    if (inflight) return inflight;
    inflight = (async () => {
      await loadFacts();
      if (!alive()) return;
      loadError.hidden = true;
      for (const entry of lists.values()) await entry.list.reload();
      const to = !picked && follow && current(follow) ? follow : selected;
      follow = null;
      show(to);
    })().catch(() => {
      if (!alive()) return;
      closeMenu();
      paintSelector(); loadError.hidden = false;
    }).finally(() => { inflight = null; });
    return inflight;
  };
  host.replaceChildren();
  const loadError = el('p', { class: 'ob-q-help', role: 'status', hidden: true }, '기기 상태를 불러오지 못했어요. ',
    el('button', { type: 'button', class: 'btn btn-sm', text: '다시 시도', onclick: () => { void reload(); } })) as HTMLElement;
  host.append(loadError);
  const openCentral = (key: string, options?: CentralOpts): boolean => {
    picked = true;
    requestedCentral = { key, options };
    if (accounts.length) {
      show(CENTRAL_DEVICE);
      const list = lists.get(CENTRAL_DEVICE)?.list;
      if (list?.row(key)) { requestedCentral = null; return list.openCentral(key, options); }
    }
    return true;
  };
  const timer = setInterval(() => { if (alive()) void reload(); }, 8000);
  const unsub = computerBridge()?.onChange(() => { void reload(); });
  const keydown = (e: KeyboardEvent): void => { if (e.key === 'Escape') { lists.get(selected)?.list.close?.(); closeMenu(); } };
  host.addEventListener('keydown', keydown);
  paintSelector();
  void reload();
  return { reload, row: (key) => accounts.find((a) => a.key === key) || null,
    close: () => lists.get(selected)?.list.close?.(),
    //  (#6324) 남은 걸음을 받는 칸이 있는 기기 칸으로 옮겨 그 칸을 편다(다른 기기를 보고 있을 수 있다).
    show: (key: string) => {
      const all = [...lists];
      const hit = all.find(([, e]) => !!e.host.querySelector(`.ob-ai-item[data-ai="${key}"] > .aiacct-login[data-chain]`))
        ?? all.find(([, e]) => e.list.busy?.() === key);
      if (!hit) { lists.get(selected)?.list.show?.(key); return; }
      if (hit[0] !== selected) show(hit[0]);
      hit[1].list.show?.(key);
    },
    busy: () => { for (const e of lists.values()) { const k = e.list.busy?.(); if (k) return k; } return null; },
    openCentral,
    pcStatus(node, ai) {
      if (firstFacts) return undefined;
      const d = pcByNode(node);
      return d && !d.central ? { name: d.name, online: d.online, loggedIn: deviceLogin(d, ai), selected: selected === d.id } : null;
    },
    async focusPcLogin(node, ai) {
      const d = pcByNode(node);
      if (!d || d.central) return;
      picked = true;
      const list = show(d.id);
      await list?.reload();
      if (alive() && selected === d.id) list?.focusAction?.(ai);
    },
    updateUsage() { drawer?.updateUsage(); },
    destroy() { stopped = true; for (const e of lists.values()) e.list.close?.(); drawer?.close(); resize.disconnect(); selector.removeEventListener('keydown', menuKeydown); closeMenu(); slider.destroy(); for (const entry of lists.values()) entry.observer.disconnect(); clearInterval(timer); unsub?.(); host.removeEventListener('keydown', keydown); },
  };
}
