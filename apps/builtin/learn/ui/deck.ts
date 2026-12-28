// 넘겨 보는 판(#6917). 단계와 원리가 함께 쓴다.
//  무대 하나(영상이나 그림) 아래에 큰 글 한 줄이 선다. 장면 수만큼 막대가 있고, 이전과 다음 단추로 넘긴다.
//  화살표 글쇠(왼쪽 · 오른쪽)로도 넘긴다. 무엇을 보여 줄지는 부르는 쪽이 정한다(onPick).
import { el, replaceKids } from '@lively/ui';
import { guideIcon } from './icon.js';
import { onRelease } from './media.js';

export interface DeckOpts {
  label: string;
  /** 장면마다의 글 한 줄. */
  says: string[];
  stage: HTMLElement;
  /** 마지막 장면을 넘기면 무대 위에 서는 카드. */
  end: HTMLElement;
  /** 장면을 골랐다(막대 · 이전 · 다음 · 글쇠). */
  onPick: (i: number) => void;
  /** 마지막 장면에서 다음을 눌렀다. */
  onEnd: () => void;
  /** 재생과 멈춤(영상일 때만). */
  onToggle?: () => void;
}
export interface Deck {
  root: HTMLElement;
  /** i 번째 장면을 보인다. part 는 그 장면이 얼마나 지났나(0~1). */
  show: (i: number, part?: number) => void;
  /** 끝 카드를 올리거나 내린다. */
  finish: (on: boolean) => void;
  playing: (on: boolean) => void;
}

/** 글 한 줄. [단추]와 「이름」은 화면의 단추와 이름 모양으로 그린다(대괄호와 낫표를 글자로 두지 않는다). */
function sayOf(text: string): HTMLElement {
  const out: Array<HTMLElement | string> = [];
  let at = 0;
  for (const m of text.matchAll(/\[([^[\]]+)\]|「([^「」]+)」/g)) {
    const i = m.index || 0;
    if (i > at) out.push(text.slice(at, i));
    out.push(el('span', { class: m[1] ? 'gd-say-btn' : 'gd-say-opt', text: m[1] || m[2] }));
    at = i + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return el('span', { class: 'gd-say-t' }, ...out);
}

export function deckOf(o: DeckOpts): Deck {
  const n = o.says.length;
  let cur = -1, ended = false;
  const fills = o.says.map(() => el('i'));
  const segs = fills.map((fill, i) => el('button', { class: 'gd-seg', type: 'button', 'aria-label': n + '장면 가운데 ' + (i + 1) + '번째', onclick: () => o.onPick(i) }, fill));
  const say = el('p', { class: 'gd-say', 'aria-live': 'polite' });
  const step = (d: number): void => {
    if (ended) { if (d < 0) o.onPick(n - 1); return; }
    const to = cur + d;
    if (to < 0) return;
    if (to >= n) o.onEnd(); else o.onPick(to);
  };
  const prev = el('button', { class: 'gd-arrow', type: 'button', 'aria-label': '이전 장면', onclick: () => step(-1) }, guideIcon('chevL', 'gd-arrow-ic')) as HTMLButtonElement;
  const next = el('button', { class: 'gd-arrow is-next', type: 'button', 'aria-label': '다음 장면', onclick: () => step(1) }, guideIcon('chevR', 'gd-arrow-ic')) as HTMLButtonElement;
  const toggle = o.onToggle ? el('button', { class: 'gd-playbtn', type: 'button', onclick: () => o.onToggle?.() }) : null;
  o.end.hidden = true;
  const root = el('section', { class: 'gd-deck', 'aria-label': o.label },
    el('div', { class: 'gd-deck-stage' }, o.stage, toggle, o.end),
    el('div', { class: 'gd-deck-bar' }, ...segs),
    el('div', { class: 'gd-deck-foot' }, prev, say, next));

  const show = (i: number, part = 1): void => {
    if (ended) return;   // 끝 카드가 떠 있는 동안에는 뒤늦게 온 영상 신호가 막대와 글을 되돌리지 못한다
    i = Math.max(0, Math.min(n - 1, i));
    if (i !== cur) {
      cur = i;
      replaceKids(say, sayOf(o.says[i]));
      segs.forEach((s, k) => { s.classList.toggle('on', k === i); s.classList.toggle('is-past', k < i); });
      fills.forEach((f, k) => { if (k !== i) f.style.width = k < i ? '100%' : '0%'; });
    }
    fills[i].style.width = Math.round(Math.max(0, Math.min(1, part)) * 1000) / 10 + '%';
    prev.disabled = !ended && i === 0;
  };
  const finish = (on: boolean): void => {
    ended = on;
    o.end.hidden = !on;
    root.classList.toggle('is-end', on);
    //  끝까지 봤으면 막대를 전부 채운다(마지막 장면의 막대가 덜 찬 채로 남지 않게).
    if (on) { fills.forEach((f) => { f.style.width = '100%'; }); segs.forEach((s) => { s.classList.remove('on'); s.classList.add('is-past'); }); cur = -1; }
    next.disabled = on;
    prev.disabled = !on && cur === 0;
  };
  const playing = (on: boolean): void => {
    root.classList.toggle('is-playing', on);
    if (!toggle) return;
    replaceKids(toggle, guideIcon(on ? 'stop' : 'play', 'gd-playbtn-ic'));
    toggle.setAttribute('aria-label', on ? '영상 멈추기' : '영상 재생');
  };
  playing(false);

  //  화살표 글쇠. 이 판이 화면에 보이고, 글을 적는 칸에 있지 않을 때만 듣는다.
  if (typeof document !== 'undefined') {
    const onKey = (e: KeyboardEvent): void => {
      if (!root.isConnected || root.offsetParent === null || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
      const t = e.target as HTMLElement | null;
      if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
      if (t && t !== document.body && !t.closest?.('.gd')) return;
      if (e.key === 'ArrowRight') { e.preventDefault(); step(1); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
    };
    document.addEventListener('keydown', onKey);
    onRelease(root, () => document.removeEventListener('keydown', onKey));
  }
  return { root, show, finish, playing };
}
