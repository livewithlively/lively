// v2/web-tabstrip.ts — 웹 탭 줄(#7109). 곁칸의 웹 칸 · 폰과 듀오의 서랍 · [웹 브라우저] 앱이 같은 것을 쓴다.
//  원준 2027-01-01: 어느 탭에 있는지 보이지 않는다 · 앞뒤 탭에 무엇이 있는지 모른다 · 많아지면 보이는 탭과 안 보이는 탭이 갈린다 ·
//   파비콘만 보여 줘도 된다 · AI 가 «몇 번 탭» 이라고 말하는데 그 번호가 없다 · 목록은 그림과 제목만 한 줄로.
//  탭이 무엇인지(이름 · 그림 · 번호)와 할 일(고르기 · 닫기 · 메뉴)은 부르는 쪽이 준다. 여기는 세우기만 한다.
import { anchoredPopover, el } from '../core.js';
import { pnIcon } from './panes-kit.js';
import { planWebTabs } from '../lib/web-tabs-plan.js';

/** 탭 하나. no = AI 가 부르는 번호(없는 화면이면 null). face 가 바뀌면 그림을 다시 그린다. */
export type WebTab = { key: string; no: number | null; name: string; face: string; fixed?: boolean };
export type WebTabsHost = {
  tabs(): WebTab[];
  active(): string | null;
  art(key: string): Node;
  pick(key: string): void;
  close(key: string): void;
  menu?(e: MouseEvent, key: string): void;
  move?(key: string, to: number): void;
  newTab(): void;
  /** 좁은 화면인가 — 켜진 탭과 바로 앞뒤 탭만 세운다. */
  near(): boolean;
  /** 다시 열 탭이 있으면 그 이름, 없으면 null. */
  reopen?: { hint(): string | null; run(): void };
};
export type WebTabs = { el: HTMLElement; sync(): void; focus(): void; destroy(): void };

const noText = (t: WebTab): string => (t.no === null ? '' : `${t.no}번 탭 `);

export function webTabs(host: WebTabsHost): WebTabs {
  const list = el('div', { class: 'wts-tabs', role: 'tablist', 'aria-label': '웹 탭' }) as HTMLElement;
  const count = el('span', { class: 'wts-n' }) as HTMLElement;
  const all = el('button', { class: 'wts-b wts-all', type: 'button', title: '탭 전체 보기', 'aria-haspopup': 'dialog', onclick: () => openList() }, count) as HTMLElement;
  const acts = el('div', { class: 'wts-acts' }, all,
    el('button', { class: 'wts-b wts-add', type: 'button', title: '새 탭', 'aria-label': '새 탭', onclick: () => host.newTab() }, pnIcon('plus', 'pn-i sm'))) as HTMLElement;
  const root = el('div', { class: 'wts' }, list, acts) as HTMLElement;
  let near = false, sig = '', shown: string | null = null, closeList: (() => void) | null = null, dragged = false;

  const noEl = (t: WebTab): HTMLElement | null => (t.no === null ? null : el('span', { class: 'wts-no', text: String(t.no) }) as HTMLElement);
  const xBtn = (t: WebTab): HTMLElement | null => (t.fixed ? null : el('button', { class: 'wts-x', type: 'button', tabindex: '-1', title: '탭 닫기', 'aria-label': `${noText(t)}${t.name} 닫기`,
    onclick: (e: Event) => { e.stopPropagation(); host.close(t.key); } }, pnIcon('x', 'pn-i xs')) as HTMLElement);

  function tile(t: WebTab, on: boolean, named: boolean, withX: boolean): HTMLElement {
    const b = el('button', { class: 'wts-pick', type: 'button', role: 'tab', tabindex: on ? '0' : '-1', 'aria-selected': String(on),
      title: `${noText(t)}${t.name}`, 'aria-label': `${noText(t)}${t.name}`,
      onclick: () => { if (dragged) { dragged = false; return; } host.pick(t.key); } },
      el('span', { class: 'wts-fav' }, host.art(t.key)), noEl(t), named ? el('span', { class: 'wts-t', text: t.name }) : null);
    const w = el('span', { class: 'wts-tab' + (on ? ' on' : '') + (named ? ' named' : ''), 'data-tab': t.key, role: 'presentation' }, b, withX ? xBtn(t) : null) as HTMLElement;
    w.addEventListener('contextmenu', (e: MouseEvent) => { if (!host.menu) return; e.preventDefault(); e.stopPropagation(); host.menu(e, t.key); });
    w.addEventListener('mousedown', (e: MouseEvent) => { if (e.button === 1) e.preventDefault(); });
    w.addEventListener('auxclick', (e: MouseEvent) => { if (e.button === 1 && !t.fixed) { e.preventDefault(); host.close(t.key); } });
    if (host.move && !near) w.addEventListener('pointerdown', (e: PointerEvent) => startDrag(e, t.key, w));
    return w;
  }

  /** 마우스로 끌어 차례를 바꾼다. 놓을 자리에 선 하나를 보인다. 손가락은 줄을 미는 데 쓰므로 끌지 않는다. */
  function startDrag(e: PointerEvent, key: string, w: HTMLElement): void {
    if (e.button !== 0 || e.pointerType === 'touch' || (e.target as HTMLElement).closest('.wts-x')) return;
    const x0 = e.clientX, y0 = e.clientY;
    let on = false, to = -1;
    const mark = (): void => { list.querySelectorAll('.drop-l, .drop-r').forEach((n) => n.classList.remove('drop-l', 'drop-r')); };
    const move = (m: PointerEvent): void => {
      if (!on && Math.hypot(m.clientX - x0, m.clientY - y0) < 6) return;
      on = true; w.classList.add('drag'); mark(); to = -1;
      const tiles = [...list.querySelectorAll('.wts-tab')] as HTMLElement[];
      const hit = tiles.findIndex((n) => { const r = n.getBoundingClientRect(); return m.clientX >= r.left - 2 && m.clientX <= r.right + 2 && m.clientY >= r.top - 2 && m.clientY <= r.bottom + 2; });
      if (hit < 0) return;
      const from = tiles.indexOf(w), r = tiles[hit].getBoundingClientRect(), after = m.clientX > r.left + r.width / 2;
      tiles[hit].classList.add(after ? 'drop-r' : 'drop-l');
      to = hit + (after ? 1 : 0); if (to > from) to--;
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
      mark(); w.classList.remove('drag');
      if (!on) return;
      dragged = true; window.setTimeout(() => { dragged = false; }, 0);
      if (to >= 0) host.move?.(key, to);
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
  }

  function sync(): void {
    near = host.near();
    const tabs = host.tabs(), act = host.active(), i = tabs.findIndex((t) => t.key === act), on = i >= 0 ? tabs[i] : null;
    //  한 줄 꼴의 폭 = 줄 전체에서 오른쪽 단추 둘과 여백을 뺀 것. 숨은 동안(0)은 그대로 두고, 보이면 ResizeObserver 가 다시 부른다.
    const width = root.clientWidth ? root.clientWidth - 24 - 76 : 0;
    const plan = near ? null : planWebTabs(tabs.length, i, width);
    const mode = near ? 'near' : plan!.mode;
    const next = JSON.stringify([mode, act, plan?.named, tabs]);
    if (next === sig) return;
    sig = next;
    root.dataset.mode = mode;
    count.textContent = String(tabs.length);
    all.setAttribute('aria-label', `탭 ${tabs.length}개 전체 보기`);
    if (near) {
      //  좁은 화면 — 켜진 탭을 가운데 두고 바로 앞과 바로 뒤를 양옆에 세운다. 끝이면 그 자리를 비워 가운데가 움직이지 않게 한다.
      const side = (t: WebTab | undefined): HTMLElement => (t ? tile(t, false, false, false) : el('span', { class: 'wts-tab none', 'aria-hidden': 'true' }) as HTMLElement);
      list.replaceChildren(...(on ? [side(tabs[i - 1]), tile(on, true, true, true), side(tabs[i + 1])] : tabs.slice(0, 3).map((t) => tile(t, false, false, false))));
    } else {
      const left = list.scrollLeft;
      list.replaceChildren(...tabs.map((t, k) => tile(t, k === i, plan!.named[k], plan!.named[k])));
      list.scrollLeft = left;
    }
    const sel = list.querySelector('.wts-tab.on') as HTMLElement | null;
    if (sel && !near) {
      //  켜진 탭을 줄 가운데로 — 앞뒤 탭이 함께 보인다.
      if (mode === 'line') list.scrollLeft = sel.offsetLeft - (list.clientWidth - sel.offsetWidth) / 2;
      else if (shown !== act) sel.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    shown = act;
  }

  function openList(): void {
    if (closeList) { closeList(); closeList = null; return; }
    const rows = el('div', { class: 'wts-l-rows', role: 'listbox', 'aria-label': '열린 탭' }) as HTMLElement;
    const head = el('b', { class: 'wts-l-h' }) as HTMLElement;
    const foot = el('div', { class: 'wts-l-foot' }) as HTMLElement;
    const done = (): void => { closeList?.(); closeList = null; };
    const fill = (): void => {
      const tabs = host.tabs(), act = host.active();
      if (!tabs.length) { done(); return; }
      head.textContent = `탭 ${tabs.length}개`;
      rows.replaceChildren(...tabs.map((t) => el('div', { class: 'wts-l-row' + (t.key === act ? ' on' : '') },
        el('button', { class: 'wts-l-pick', type: 'button', role: 'option', 'aria-selected': String(t.key === act), title: t.name, onclick: () => { done(); host.pick(t.key); } },
          noEl(t), el('span', { class: 'wts-fav' }, host.art(t.key)), el('span', { class: 'wts-t', text: t.name })),
        t.fixed ? null : el('button', { class: 'wts-x', type: 'button', title: '탭 닫기', 'aria-label': `${noText(t)}${t.name} 닫기`, onclick: () => { host.close(t.key); fill(); } }, pnIcon('x', 'pn-i xs')))) as HTMLElement[]);
      const back = host.reopen?.hint() ?? null;
      foot.replaceChildren(...[
        back === null ? null : el('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: back, text: '닫은 탭 다시 열기', onclick: () => { host.reopen!.run(); fill(); } }),
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '새 탭', onclick: () => { done(); host.newTab(); } }),
      ].filter(Boolean) as HTMLElement[]);
    };
    fill();
    const panel = el('div', { class: 'wts-list', role: 'dialog', 'aria-label': '탭 전체 보기' }, head, rows, foot) as HTMLElement;
    const shut = anchoredPopover(all, panel);
    closeList = shut;
    //  바깥을 눌러 닫힌 것도 안다 — 다음 누름이 다시 여는 것이 되게.
    new MutationObserver((_, o) => { if (!panel.isConnected) { o.disconnect(); if (closeList === shut) closeList = null; } }).observe(document.body, { childList: true });
    rows.querySelector('.wts-l-row.on')?.scrollIntoView({ block: 'center' });
  }

  //  키보드(WAI-ARIA 탭) — 좌우로 옮겨 켜고, Delete 로 닫는다.
  list.addEventListener('keydown', (e: KeyboardEvent) => {
    const key = (e.target as HTMLElement).closest<HTMLElement>('.wts-tab')?.dataset.tab;
    if (!key || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const tabs = host.tabs(), i = tabs.findIndex((t) => t.key === key);
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); if (!tabs[i]?.fixed) { host.close(key); focus(); } return; }
    const to = e.key === 'ArrowLeft' ? i - 1 : e.key === 'ArrowRight' ? i + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -2;
    if (to === -2) return;
    e.preventDefault();
    const t = tabs[(to + tabs.length) % tabs.length];
    if (t) { host.pick(t.key); focus(); }
  });
  list.addEventListener('wheel', (e: WheelEvent) => {
    if (root.dataset.mode !== 'line' || e.shiftKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    e.preventDefault(); list.scrollLeft += e.deltaY;
  }, { passive: false });
  const focus = (): void => { (list.querySelector('.wts-tab.on .wts-pick') as HTMLElement | null)?.focus({ preventScroll: true }); };
  const ro = new ResizeObserver(() => sync());
  ro.observe(root);
  return { el: root, sync, focus, destroy: () => { ro.disconnect(); closeList?.(); root.remove(); } };
}
