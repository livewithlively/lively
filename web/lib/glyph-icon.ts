// lib/glyph-icon.ts: 글자로 적은 아이콘(+ ✕ ⋯ ▾ › ⟳ 📎 …)을 선 아이콘으로 그린다(#6920).
//  글자 아이콘은 글꼴마다 크기 · 굵기 · 높이가 달라, 같은 줄의 단추끼리 어긋나 보였다(휴대폰 118 화면에서 120곳).
//  ⚠ el() 의 text 는 바꾸지 않는다. 사람이 쓴 글(파일 이름 · 문서의 굵은 글 · 링크)에도 이 글자가 있고, 문서 편집기는 화면의 글을 다시 저장하므로
//   그림으로 바꾸면 저장할 때 글자가 사라진다. 아이콘으로 쓰려고 코드에 적은 글자만 el() 의 glyph 로 적는다.
//     el('button', { glyph: '✕' })            글자 하나
//     el('button', { glyph: '＋ 추가' })       코드에 박힌 글의 앞뒤에 붙은 아이콘
//     el('span', { glyph: [이름, '▾'] })       사람이 쓴 글과 섞이면 배열로 나눈다. 아이콘 글자 하나로만 된 칸이 그림이 된다
//   뒤에 바뀌는 글자는 setGlyph 로 바꾼다. text 에 아이콘 글자를 적으면 scripts/glyph-literals.test.mjs 가 막는다.
//  그림은 lib/icon-paths.ts 한 벌이다. 크기는 글자 크기를 따르되 14px 아래로 내려가지 않는다. CSS 없이 서야 해서(독립 화면) 모양은 인라인이다.
import { ICONS } from './icon-paths.js';

const NAME: Record<string, string> = {
  '✕': 'x', '×': 'x', '✖': 'x', '⨯': 'x', '+': 'plus', '＋': 'plus', '⋯': 'more', '···': 'more', '⋮': 'moreV',
  '▾': 'chevD', '▼': 'chevD', '⌄': 'chevD', '▴': 'chevU', '▲': 'chevU', '⌃': 'chevU', '▸': 'chevR', '›': 'chevR', '◂': 'chevL', '‹': 'chevL',
  '→': 'goto', '←': 'back', '↑': 'arrowU', '↓': 'arrowD', '↗': 'outward', '⤢': 'expand', '⛶': 'expand', '⟳': 'refresh', '↻': 'refresh', '↺': 'refresh',
  '⬆': 'upload', '⬇': 'download', '⏎': 'enter', '↵': 'enter', '▶': 'play', '►': 'play', '✎': 'pen', '⚙': 'gear', '⚙️': 'gear', '✓': 'check', '✔': 'check',
  '🔍': 'search', '📁': 'folder', '📄': 'doc', '🔗': 'link', '📎': 'clip', '🗑': 'trash', '🖥': 'pc', '💻': 'pc', '■': 'stop', '🔒': 'lock', '👥': 'people', '⌂': 'home',
  '👤': 'person', '🗓': 'cal', '⚑': 'flag', '🏷': 'label', '⏱': 'clock', '◎': 'status', '🗂': 'list',
};
//  이름이 따로 없는 단추의 읽는 이름 — 글자가 그림이 되면 화면 낭독기가 읽을 것이 없다.
const SAY: Record<string, string> = { x: '닫기', plus: '추가', more: '더 보기', moreV: '더 보기', back: '뒤로', chevL: '이전', chevR: '다음', refresh: '새로고침', gear: '설정', pen: '편집', trash: '삭제', search: '찾기', stop: '멈추기', arrowU: '보내기' };
const HEAD = '[＋+←‹⬆⬇⚙✎🔗📎📁📄🖥💻🔍⟳↻▶▸▾🗑]';
const LEAD = new RegExp(`^(${HEAD}\\uFE0F?)\\s?(?=[^\\s\\d])(.+)$`, 'su');
const TRAIL = /^(.*\S)\s([→↗▾▴›⏎])$/su;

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

export type Glyph = string | Array<string | null | undefined | false>;
/** 우리가 붙인 읽는 이름 — 글자가 바뀌면 함께 바꾸거나 거둔다. */
const named = new WeakSet<Element>();

/** 아이콘 글자가 든 글을 넣는다. 아는 글자가 아니면 글자 그대로 둔다. 펼침 표시처럼 뒤에 바뀌는 자리도 이 함수를 쓴다. */
export function setGlyph(host: Element, value: Glyph): void {
  const parts = typeof value === 'string' ? split(value) : value.filter((p): p is string => typeof p === 'string' && p !== '');
  const icons = parts.map((p) => glyphIcon(p.trim()));
  host.replaceChildren(...parts.map((p, i) => icons[i] ? (i < parts.length - 1 ? gap(icons[i]!, 'right') : i ? gap(icons[i]!, 'left') : icons[i]!) : document.createTextNode(p)));
  if (named.has(host)) { host.removeAttribute('aria-label'); named.delete(host); }
  if (parts.length !== 1 || !icons[0] || host.tagName !== 'BUTTON' || host.hasAttribute('aria-label')) return;
  const say = host.getAttribute('title') || SAY[NAME[parts[0].trim()]];
  if (say) { host.setAttribute('aria-label', say); named.add(host); }
}
/** 코드에 박힌 글 하나를 아이콘과 글로 나눈다. */
function split(raw: string): string[] {
  const text = raw.trim();
  if (!text || NAME[text]) return text ? [text] : [];
  const lead = LEAD.exec(text);
  if (lead && NAME[lead[1]]) return [lead[1], lead[2]];
  const trail = TRAIL.exec(text);
  return trail ? [trail[1], trail[2]] : [raw];
}
