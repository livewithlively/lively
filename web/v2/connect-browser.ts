// 가져오기 브라우저 — 연결 탭은 고정하고, 메일과 인증 링크는 같은 브라우저의 임시 탭에서 연다.
import { el } from '../core.js';
import { destroyTab, ensureTab, getTab, onTabEvent } from './browser-tabs.js';
import { liveWebPart, type Part } from './panes-parts.js';

let extraSeq = 0;

interface Entry {
  key: string;
  opener?: string;
  part: Part;
  item: HTMLElement;
  button: HTMLButtonElement;
}

type Source = { url: string } | { handoff: (on: boolean) => void };

export function mountConnectBrowser(
  host: HTMLElement, bar: HTMLElement, primary: string, source: Source, nav: (url: string) => void,
): { destroy(): void } {
  const direct = 'url' in source;
  if (direct) {
    destroyTab(primary, true);
    ensureTab(primary, source.url);
  }
  const tabs: Entry[] = [];
  const list = el('div', { class: 'cnh-tabs-list' }) as HTMLElement;
  const plus = el('button', { type: 'button', class: 'cnh-tab-add', text: '＋ 새 탭',
    title: '연결 화면을 그대로 두고 메일 등을 새 탭에서 엽니다.', onclick: () => openExtra() });
  bar.replaceChildren(list, plus);
  host.replaceChildren();

  function select(tab: Entry): void {
    for (const t of tabs) {
      t.part.root.hidden = t !== tab;
      t.button.setAttribute('aria-pressed', String(t === tab));
    }
    if (tab.key !== primary) tab.item.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function close(tab: Entry): void {
    const i = tabs.indexOf(tab);
    if (i < 1) return;
    const active = !tab.part.root.hidden;
    tabs.splice(i, 1);
    tab.part.destroy?.();
    tab.part.root.remove();
    tab.item.remove();
    destroyTab(tab.key);
    if (active) {
      // 뒤에서 연 탭이 사이에 있어도 승인 링크를 눌렀던 메일로 돌아간다.
      const next = tabs.find((t) => t.key === tab.opener) ?? tabs[i - 1];
      select(next);
      next.button.focus();
    }
  }

  function add(key: string, opener?: string): Entry {
    const main = key === primary;
    const button = el('button', { class: 'cnh-tab-pick', type: 'button', text: main ? '연결 화면' : '새 탭',
      'aria-pressed': 'false', onclick: () => select(entry) }) as HTMLButtonElement;
    const item = el('div', { class: 'cnh-tab' }, button);
    const x = el('button', { type: 'button', class: 'cnh-tab-close', text: '×', title: '탭 닫기',
      'aria-label': '새 탭 닫기', onclick: () => close(entry) }) as HTMLButtonElement;
    if (!main) item.append(x);
    const part = liveWebPart({
      slotKey: () => key, paneRoot: () => host, onSession: () => () => {},
      setTabTitle: (name) => {
        if (main) return;
        button.textContent = button.title = name || '새 탭';
        x.setAttribute('aria-label', button.title + ' 닫기');
      },
    }, { keepAwake: true, temporary: !main || direct });
    const entry = { key, part, item, button, opener };
    tabs.push(entry);
    part.root.hidden = !main;
    if (main) bar.prepend(item);
    else list.append(item);
    host.append(part.root);
    return entry;
  }

  function openExtra(url = 'about:blank', background = false, from = tabs.find((t) => !t.part.root.hidden)): void {
    // 세션#번호는 도우미가 조작할 수 있다. 메일 탭은 세션 밖에 두고 주소도 저장하지 않는다.
    const key = 'connect-extra-' + (++extraSeq);
    ensureTab(key, url);
    const tab = add(key, from?.key);
    if (background) return;
    select(tab);
    if (url === 'about:blank') tab.part.root.querySelector<HTMLInputElement>('.pn-web-in')?.focus();
    else tab.button.focus();
  }

  select(add(primary));
  // 연결 결과와 사람에게 넘긴 상태는 원래 탭에서만 읽는다. 메일을 보는 동안에도 계속 받는다.
  function sync(): void {
    const t = getTab(primary);
    if ('handoff' in source) source.handoff(!!t?.handoff);
    nav(t?.url || '');
  }
  const off = onTabEvent((ev) => {
    if (ev.type === 'open' && ev.exact && !ev.claimed) {
      const from = tabs.find((t) => t.key === ev.from);
      const anchor = getTab(ev.from)?.anchor;
      if (!from || !anchor || !from.part.root.contains(anchor)) return;
      ev.claimed = true;
      openExtra(ev.url, ev.background || !!from.part.root.hidden, from);
    } else if (ev.type === 'tabs' || ((ev.type === 'handoff' || ev.type === 'nav') && ev.key === primary)) sync();
  });
  sync();
  return { destroy() {
    off();
    for (const t of tabs) {
      t.part.destroy?.();
      t.part.root.remove();
      if (t.key !== primary || direct) destroyTab(t.key, direct && t.key === primary);
    }
    bar.replaceChildren();
  } };
}
