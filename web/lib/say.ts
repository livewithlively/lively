// lib/say.ts — 화면 문장 속의 단추 · 메뉴 이름을 굵은 글자로 그린다(#6894). 코드에는 «[이어서 열기]를 누르세요» 로 적고, 화면에는 대괄호 없이 굵게 보인다.
//  왜: 다른 서비스의 한국어 도움말(슬랙 · 구글 · 깃허브)은 단추 이름을 굵게만 쓴다. 대괄호를 글자로 보이는 곳은 없었다.
//  쓰는 법: el('p', { say: '[저장]을 누르세요.' }) — 우리가 쓴 문장과 서버가 보낸 오류 글에만 쓴다. 사람이 지은 이름 · 사람이 쓴 글은 text 로 그대로 보인다(«[긴급] 회의» 의 대괄호는 그 사람의 글자다).
//  ⚠ dom.ts(el)가 이 파일을 부른다 — 여기서 dom.ts 를 부르면 순환이 된다. DOM 은 document 로만 만든다.
import { toastTidy } from './toast-text.js';

/** 문장 하나를 조각으로 — name 이면 단추 · 메뉴 이름이다. JSON · 코드 예시(["Read"] · [x0, y0])와 링크([글](주소))는 이름이 아니다. */
export function sayParts(text: string): Array<{ t: string; name?: true }> {
  const out: Array<{ t: string; name?: true }> = [];
  let at = 0;
  for (const m of text.matchAll(/\[([^[\]"'{}\n]{1,40})\](?!\((?:https?:|mailto:|#|\/))/g)) {
    const name = m[1].trim(), i = m.index ?? 0;
    if (!/[가-힣A-Za-z+＋]/.test(name) || /^\w+(?:\s*,\s*\w+)+$/.test(name)) continue;
    if (i > at) out.push({ t: text.slice(at, i) });
    out.push({ t: name, name: true });
    at = i + m[0].length;
  }
  if (at < text.length) out.push({ t: text.slice(at) });
  return out;
}

/** 짧은 이름은 줄 끝에서 갈라지지 않게 한 덩어리로 둔다(uitext 의 칩과 같은 길이). */
const SOLID_MAX = 12;

/** 문장을 그릴 노드. 이름이 없으면 글자 하나다. 있으면 한 겹으로 싼다 — 부모가 flex 여도 문장이 토막 나 벌어지지 않는다. */
export function sayNode(text: unknown): Node {
  const parts = sayParts(sayTidy(text));
  if (!parts.some((p) => p.name)) return document.createTextNode(parts.map((p) => p.t).join(''));
  const box = document.createElement('say-text');
  for (const p of parts) {
    if (!p.name) { box.append(document.createTextNode(p.t)); continue; }
    const b = document.createElement('say-name');
    if (p.t.length <= SOLID_MAX) b.className = 'solid';
    b.textContent = p.t;
    box.append(b);
  }
  return box;
}

/** 굵게 그릴 수 없는 자리(title · aria-label · 운영체제 알림)의 글 — 이름을 작은따옴표로 묶는다. */
export function sayPlain(text: unknown): string { return sayParts(sayTidy(text)).map((p) => (p.name ? `‘${p.t}’` : p.t)).join(''); }

/** 이미 있는 요소의 글을 바꾼다 — node.textContent = … 대신. */
export function sayInto(node: Element, text: unknown): void { node.replaceChildren(sayNode(text)); }

/** 받침에 맞지 않는 조사(«을(를)»)와 영어 네트워크 오류는 알림과 같은 규칙으로 다듬는다. 줄바꿈과 앞뒤 공백은 그대로 둔다. */
function sayTidy(text: unknown): string {
  return String(text ?? '').split('\n').map((line) => {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(line)!;
    const body = m[2];
    if (!/\((?:를|는|가|와|과|으)\)|Failed to fetch|Load failed|NetworkError|Network request failed|요청 실패|[\]」] /.test(body)) return line;
    const tidy = toastTidy(body);
    return m[1] + (/[.!?…]$/.test(body) ? tidy : tidy.replace(/\.$/, '')) + m[3];
  }).join('\n');
}
