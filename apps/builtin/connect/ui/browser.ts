// 가져오기 브라우저 — 연결 탭은 고정하고, 메일과 인증 링크는 같은 브라우저의 임시 탭에서 연다.
import { blankTab, destroyTab, ensureTab, forgetUrl, getTab, type HandoffReply, liveWebPart, onTabEvent, type Part, primeTab, sessionOfKey, storedUrls, tabsOfSession } from '@lively/shell';
import { el } from '@lively/ui';

let extraSeq = 0;

/**
 * 도우미에게 다른 일을 맡긴다 — 앞 일이 그 세션의 탭에 남긴 화면을 걷는다(2026-12-17 상민 «앱이 바뀌면 상태가 그대로 유지되면 안 되는 거 아닌가»).
 *  연결 도우미는 사람마다 하나라(서버 connect-run) 조테로를 맡겨도 같은 세션의 탭에 앞서 하던 RDS 의 구글 로그인 화면이 그대로 떠 있었다.
 *  · 맡긴 뒤(since) AI 가 이미 쓴 탭은 건드리지 않는다 — 새 일의 화면이다(뒤늦게 세션을 안 때 · 화면 시계끼리 견준다).
 *  · 첫 탭(연결 화면이 붙는 탭)과 사람의 칸이 쥔 탭은 비운다(빈 페이지 · 주소 잊기 · 걸린 부탁은 거절로 끝 — blankTab). 그 밖의 탭은 없앤다.
 *  · 아직 안 연 탭(저장된 주소만 있는 탭)의 주소도 잊는다 — 다음에 열 때 앞 일의 화면이 다시 실리지 않게.
 *  사람이 연 새 탭(메일 · 인증 링크)은 세션의 탭이 아니라 그대로 둔다.
 */
export function resetConnectTabs(session: string, since: number): void {
  if (!session) return;
  for (const t of tabsOfSession(session)) {
    if (t.aiAt >= since) continue;
    if (t.key === session || t.anchor) blankTab(t);
    else destroyTab(t.key, true);
  }
  for (const k of Object.keys(storedUrls())) if (sessionOfKey(k) === session && !getTab(k)) forgetUrl(k);
}

/** (#6584) 도우미가 오기 전에 그 세션의 첫 탭에 앱의 첫 화면을 연다 — since 뒤에 AI 가 쓴 탭은 건드리지 않는다. */
export function primeConnectTab(session: string, url: string, since: number): boolean {
  return !!session && primeTab(session, url, since);
}

interface Entry {
  key: string;
  opener?: string;
  part: Part;
  item: HTMLElement;
  button: HTMLButtonElement;
}

/** handoff — 넘김이 떴나(on) · 사람이 방금 답했으면 그 답(#6509 — [못 해요] 의 까닭을 가져오기 화면이 받아 차례를 잇는다). */
type Source = { url: string } | { handoff: (on: boolean, answer?: HandoffReply) => void };

export function mountConnectBrowser(
  host: HTMLElement, bar: HTMLElement, primary: string, source: Source, nav: (url: string) => void,
): { destroy(): void } {
  const direct = 'url' in source;
  if (direct) {
    destroyTab(primary, true);
    ensureTab(primary, source.url);
  }
  // 고정 칸에 붙일 실제 탭. 도우미가 둘째 탭에서 로그인을 부탁하면 그 탭을 다시 열지 않고 옮겨 붙인다.
  const requestedTab = () => direct ? undefined : tabsOfSession(primary).find((t) => t.handoff);
  let current = requestedTab()?.key || primary;
  let adopt: (() => void) | undefined;
  const tabs: Entry[] = [];
  const list = el('div', { class: 'cnh-tabs-list' }) as HTMLElement;
  const plus = el('button', { type: 'button', class: 'cnh-tab-add', glyph: '＋ 새 탭',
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
    const x = el('button', { type: 'button', class: 'cnh-tab-close', glyph: '×', title: '탭 닫기',
      'aria-label': '새 탭 닫기', onclick: () => close(entry) }) as HTMLButtonElement;
    if (!main) item.append(x);
    const part = liveWebPart({
      slotKey: () => main ? current : key, paneRoot: () => host,
      onSession: (fn) => {
        if (main) adopt = () => fn(primary);
        return () => { if (main) adopt = undefined; };
      },
      setTabTitle: (name) => {
        if (main) return;
        button.textContent = button.title = name || '새 탭';
        x.setAttribute('aria-label', button.title + ' 닫기');
      },
      //  새 탭에서도 도우미의 부탁([완료] · [못 해요])이 보인다 — 메일에서 인증 번호를 찾는 동안 막대가 사라지지 않게(2026-12-17 상민).
      //   부탁이 걸린 탭을 그때그때 다시 찾는다(둘째 탭의 부탁 · 부탁이 끝나 첫 탭으로 돌아옴 — 고정 칸이 붙는 탭과 같은 판정).
      ...(main ? {} : { handoffKey: () => requestedTab()?.key || primary }),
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
  // 메일을 보는 동안에도 연결 결과와 부탁은 고정 칸에 붙은 탭에서 계속 받는다.
  function sync(answer?: HandoffReply): void {
    const request = requestedTab();
    const next = request?.key || primary;
    if (current !== next) { current = next; adopt?.(); }
    if ('handoff' in source) source.handoff(!!request, answer);
    nav(getTab(current)?.url || '');
  }
  const off = onTabEvent((ev) => {
    if (ev.type === 'open' && ev.exact && !ev.claimed) {
      const from = ev.from === current ? tabs[0] : tabs.find((t) => t.key === ev.from);
      const anchor = getTab(ev.from)?.anchor;
      if (!from || !anchor || !from.part.root.contains(anchor)) return;
      ev.claimed = true;
      openExtra(ev.url, ev.background || !!from.part.root.hidden, from);
    } else if (ev.type === 'handoff') sync(!direct && ev.answer && sessionOfKey(ev.key) === primary ? ev.answer : undefined);   // 이 도우미 세션의 탭에서 온 답만
    else if (ev.type === 'tabs') sync();
    else if (ev.type === 'nav' && ev.key === current) nav(getTab(current)?.url || '');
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
