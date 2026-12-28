// lib/glyph-icon.ts: 글자로 적은 아이콘(+ ✕ ⋯ ▾ › ⟳ 📎 …)을 선 아이콘으로 그린다(#6920).
//  글자 아이콘은 글꼴마다 크기 · 굵기 · 높이가 달라, 같은 줄의 단추끼리 어긋나 보였다(휴대폰 118 화면에서 120곳).
//  화면 코드는 el() 에 종전대로 글자를 적으면 되고(lib/dom.ts 가 부른다), 뒤에 바뀌는 글자는 setGlyph 로 바꾼다.
//  그림은 lib/icon-paths.ts 한 벌이다. 크기는 글자 크기를 따르되 14px 아래로 내려가지 않는다. CSS 없이 서야 해서(독립 화면) 모양은 인라인이다.
import { ICONS } from './icon-paths.js';

const NAME: Record<string, string> = {
  '✕': 'x', '×': 'x', '✖': 'x', '⨯': 'x', '+': 'plus', '＋': 'plus', '⋯': 'more', '···': 'more', '⋮': 'moreV',
  '▾': 'chevD', '▼': 'chevD', '⌄': 'chevD', '▴': 'chevU', '▲': 'chevU', '⌃': 'chevU', '▸': 'chevR', '›': 'chevR', '◂': 'chevL', '‹': 'chevL',
  '→': 'goto', '←': 'back', '↑': 'arrowU', '↓': 'arrowD', '↗': 'outward', '⤢': 'expand', '⛶': 'expand', '⟳': 'refresh', '↻': 'refresh', '↺': 'refresh',
  '⬆': 'upload', '⬇': 'download', '⏎': 'enter', '↵': 'enter', '▶': 'play', '►': 'play', '✎': 'pen', '⚙': 'gear', '⚙️': 'gear', '✓': 'check', '✔': 'check',
  '🔍': 'search', '📁': 'folder', '📄': 'doc', '🔗': 'link', '📎': 'clip', '🗑': 'trash', '🖥': 'pc', '💻': 'pc', '■': 'stop',
};
//  이름이 따로 없는 단추의 읽는 이름 — 글자가 그림이 되면 화면 낭독기가 읽을 것이 없다.
const SAY: Record<string, string> = { x: '닫기', plus: '추가', more: '더 보기', moreV: '더 보기', back: '뒤로', chevL: '이전', chevR: '다음', refresh: '새로고침', gear: '설정', pen: '편집', trash: '삭제', search: '찾기', stop: '멈추기', arrowU: '보내기' };
const HEAD = '[＋+←‹⬆⬇⚙✎🔗📎📁📄🖥💻🔍⟳↻▶▸▾🗑]';
const ANY = /[✕×✖⨯+＋⋯·⋮▾▼⌄▴▲⌃▸›◂‹→←↑↓↗⤢⛶⟳↻↺⬆⬇⏎↵▶►✎⚙✓✔🔍📁📄🔗📎🗑🖥💻]/u;
const LEAD = new RegExp(`^(${HEAD}\\uFE0F?)\\s?(?=[^\\s\\d])(.+)$`, 'su');
const TRAIL = /^(.*\S)\s([→↗▾›⏎])$/su;
const TAGS = new Set(['button', 'a', 'summary', 'span', 'i', 'b', 'em', 'strong', 'div', 'label']);
//  대화와 터미널을 흉내 낸 줄에서는 글자가 내용이다(프롬프트 · 진행 표시 · 단축키 안내).
const TEXT_ONLY = /(^|\s)(tui|livc|xterm|kbd|key|mono)/;

export function glyphIcon(ch: string): SVGElement | null {
  const name = NAME[ch];
  if (!name) return null;
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', 'gl-ic');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('style', 'display:inline-block;flex:none;width:max(1.15em,14px);height:max(1.15em,14px);fill:none;stroke:currentColor;stroke-width:var(--ic-stroke,1.7);stroke-linecap:round;stroke-linejoin:round;vertical-align:-.2em;pointer-events:none');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', ICONS[name]);
  if (name === 'more' || name === 'moreV') p.setAttribute('stroke-width', '2.6');
  s.append(p);
  return s;
}
const gap = (icon: SVGElement, side: 'left' | 'right'): SVGElement => { icon.style.setProperty('margin-' + side, '.3em'); return icon; };

/** 글자 하나를 아이콘으로 바꿔 넣는다. 아는 글자가 아니면 글자 그대로 둔다. 펼침 표시처럼 뒤에 바뀌는 자리가 쓴다. */
export function setGlyph(host: Element, text: string): void {
  const icon = glyphIcon(text.trim());
  if (icon) { host.replaceChildren(icon); return; }
  host.textContent = text;
  drawGlyphs(host, host.tagName.toLowerCase());
}

/** el() 이 만든 요소의 글자가 아이콘 글자거나, 단추 글의 앞뒤에 아이콘 글자가 붙었으면 그 자리만 선 아이콘으로 바꾼다. */
export function drawGlyphs(n: Element, tag: string): void {
  if (n.childNodes?.length !== 1 || n.firstChild!.nodeType !== 3 || !TAGS.has(tag)) return;
  const raw = (n.firstChild as Text).data;
  if (raw.length > 80 || !ANY.test(raw)) return;
  if (TEXT_ONLY.test(n.getAttribute('class') || '')) return;
  const text = raw.trim();
  const whole = glyphIcon(text);
  if (whole) {
    n.replaceChildren(whole);
    const say = n.getAttribute('title') || SAY[NAME[text]];
    if (tag === 'button' && !n.hasAttribute('aria-label') && say) n.setAttribute('aria-label', say);
    return;
  }
  if (tag !== 'button' && tag !== 'a' && tag !== 'summary' && tag !== 'span') return;
  const lead = LEAD.exec(text), icon = lead && glyphIcon(lead[1]);
  if (lead && icon) { n.replaceChildren(gap(icon, 'right'), document.createTextNode(lead[2])); return; }
  const trail = TRAIL.exec(text), tail = trail && glyphIcon(trail[2]);
  if (trail && tail) n.replaceChildren(document.createTextNode(trail[1]), gap(tail, 'left'));
}
