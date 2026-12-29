// lib/native-segment.ts: 아이폰 앱 안에서는 선택 탭 자리에 애플의 선택 탭(UISegmentedControl)을 세운다(#6920).
//  아이폰 앱이 livelySegments 통로를 열어 둔 때만 돈다. 브라우저 · 구형 앱 · 안드로이드에서는 웹이 그린 것이 그대로 선다.
//  자리 잡기: 묶음 위에 세로로 밀리는 빈 상자를 겹쳐 둔다. iOS 는 이런 상자마다 네이티브 스크롤 뷰를 만들고, 앱은 그 속 높이(code)로 상자를 찾아
//   안에 애플 부품을 넣는다. 그래서 화면을 밀거나 위에 창이 떠도 웹 요소와 똑같이 따라 움직이고 가려진다(mobile/ios/App/App/LivelySegments.swift).
type Channel = { postMessage(message: unknown): void };
type Entry = { code: number; host: HTMLElement; sent: string; ready: boolean; tries: number; pick: (index: number) => void };
const channel = (win: Window): Channel | undefined => (win as Window & { webkit?: { messageHandlers?: { livelySegments?: Channel } } }).webkit?.messageHandlers?.livelySegments;
const BASE = 20000;
/** 애플 부품이 설 상자의 번호. 유리판(native-glass.ts)도 같은 번호표를 쓴다 — 앱은 번호로 상자를 찾는다. */
export function nextCode(win: Window): number {
  let w = win as Window & { __lvSegments?: number };
  try { const t = win.top as typeof w; void t.document; w = t; } catch { /* 다른 출처의 틀 안 */ }
  w.__lvSegments = (w.__lvSegments || 0) + 1;
  return BASE + w.__lvSegments;
}
/** 단추의 이름 — 그림만 있는 단추가 하나라도 있으면 애플 부품으로 옮기지 않는다(그림이 사라진다). */
function titleOf(node: HTMLElement): string { return (node.innerText || '').replace(/\s+/g, ' ').trim(); }

export class NativeSegments {
  private entries = new Map<HTMLElement, Entry>();
  private readonly out: Channel | undefined;
  constructor(private readonly win: Window) {
    this.out = channel(win);
    if (!this.out) return;
    win.addEventListener('lively:native-segment', (event) => {
      const d = (event as CustomEvent).detail as { code?: number; type?: string; index?: number } | null;
      const hit = [...this.entries].find(([, e]) => e.code === d?.code);
      if (!hit || !d) return;
      const [group, entry] = hit;
      if (d.type === 'ready') { entry.ready = true; group.classList.add('is-native'); }
      else if (d.type === 'select' && Number.isInteger(d.index)) entry.pick(d.index!);
      else if (d.type === 'lost') { this.drop(group); if (entry.tries < 3) this.retry.set(group, entry.tries + 1); }
    });
  }
  private retry = new Map<HTMLElement, number>();
  get on(): boolean { return !!this.out; }

  sync(group: HTMLElement, items: HTMLElement[], selected: number, from: number | null, pick: (index: number) => void): void {
    if (!this.out) return;
    const titles = items.map(titleOf), box = group.getBoundingClientRect();
    if (items.length > 8 || titles.some((t) => !t || t.length > 40) || box.width < 60) { this.drop(group); return; }
    let entry = this.entries.get(group);
    if (entry && entry.host.parentElement !== group) { this.drop(group); entry = undefined; }
    if (!entry) {
      const doc = group.ownerDocument, host = doc.createElement('div'), code = nextCode(this.win);
      host.className = 'lv-native-seg'; host.setAttribute('aria-hidden', 'true');
      const inner = doc.createElement('div'); inner.style.height = code + 'px'; host.append(inner);
      group.append(host);
      entry = { code, host, sent: '', ready: false, tries: this.retry.get(group) || 0, pick };
      this.entries.set(group, entry);
    }
    entry.pick = pick;
    const theme = group.ownerDocument.documentElement.dataset.theme;
    const dark = theme ? theme === 'dark' : this.win.matchMedia('(prefers-color-scheme: dark)').matches;
    const message = {
      version: 1, type: 'set', code: entry.code, width: Math.round(box.width * 2) / 2, height: Math.round(box.height * 2) / 2, dark, selected,
      font: parseFloat(this.win.getComputedStyle(items[0]).fontSize) || 15,
      items: items.map((n, i) => ({ title: titles[i], width: Math.round(n.getBoundingClientRect().width * 2) / 2, dot: !!n.querySelector('.aj-nudge') })),
    };
    const sent = JSON.stringify(message);
    if (sent === entry.sent) return;
    //  새로 그려진 묶음이면 직전에 골라져 있던 자리에서 미끄러져 온다.
    this.out.postMessage({ ...message, from: entry.sent || from === null ? null : from });
    entry.sent = sent;
  }
  drop(group: HTMLElement): void {
    const entry = this.entries.get(group);
    if (!entry) return;
    this.entries.delete(group);
    entry.host.remove();
    group.classList.remove('is-native');
    this.out?.postMessage({ version: 1, type: 'remove', code: entry.code });
  }
  /** 화면에서 빠졌거나 접힌 묶음의 자리를 거둔다. */
  sweep(alive: Set<HTMLElement>): void { for (const group of [...this.entries.keys()]) if (!alive.has(group) || !group.isConnected) this.drop(group); }
}
