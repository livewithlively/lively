// hands.ts — 「에이전트」 설정의 «손발» 칸(#5827 · #6666 · #6818). 실행이 쓸 라이블리 도구를 정한다.
//   · 구성원과 같은 기본 도구   새로 들어온 구성원의 AI 세션이 기본으로 쓰는 것을 똑같이 쓴다. 모든 에이전트가 켜진 채로 시작하고, 책임자가 통째로 끄거나 하나씩 체크를 풀어 뺀다.
//                        목록은 서버가 그때그때 센다 — 워크스페이스에 새로 켜지는 것도 따라온다.
//   · 고르기                스위치를 끄면 고른 것만 쓴다. 기록 도구는 늘 켜져 있어 보이지 않는다.
//   · 배정이 정한 것         관리자가 배정에서 켜거나 금지한 도구는 체크가 잠기고 까닭이 보인다. 체크보다 앞서기 때문이다.
//  무엇이 어느 묶음에 서고 체크가 무엇을 바꾸는지는 access-model.ts 의 handGroups · setHands 에 있다(값으로 잰다).
import { el, sayInto, replaceKids } from '@lively/ui';
import { toolNeedsGrant, type SpecLike } from './model.js';
import { handGroups, handOn, handsCount, handsOver, handUsed, MEMBER_TOOLS_TEXT, setHands, type HandGroup, type HandRow } from './access-model.js';
import { chip, empty, head, tile } from './atoms.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;

export function handsTile(spec: J, now: SpecLike, dirty: () => void): HTMLElement {
  const count = el('span', {}) as HTMLElement, note = el('p', { class: 'ag-mute' }) as HTMLElement, list = el('div', {}) as HTMLElement, open = new Set<string>();
  const find = el('input', { class: 'ag-in', placeholder: '도구 이름이나 설명으로 찾기', 'aria-label': '도구 찾기' }) as HTMLInputElement, none = el('p', { class: 'ag-empty', hidden: 'true' }, '맞는 도구가 없어요.') as HTMLElement;
  const over = el('p', { class: 'ag-warn', role: 'status', hidden: 'true' }) as HTMLElement, switchable = typeof spec.like_member === 'boolean';
  let groups: HandGroup[] = [], refresh: Array<() => void> = [];
  const paint = (): void => { for (const f of refresh) f(); count.textContent = handsCount(groups, now); sayInto(over, handsOver(now) ?? ''); over.hidden = !over.textContent; };
  const changed = (): void => { paint(); dirty(); };

  const row = (r: HandRow): { node: HTMLElement; box: HTMLInputElement; text: string } => {
    const box = el('input', { type: 'checkbox', 'aria-label': r.why ? `${r.title} — ${r.why}` : r.title, ...(r.fixed ? { disabled: 'true' } : {}) }) as HTMLInputElement;
    box.addEventListener('change', () => { setHands([r], box.checked, now); changed(); });
    //  이름만 보인다 — 도구 설명은 AI 를 위한 글이라 사람이 읽기 어렵다. 설명은 마우스를 올리면 본다.
    //  #5827 1단계 — 데이터 조회 도구는 에이전트 신원에 데이터소스 권한이 있어야 돈다(관리자가 «권한» 에서 준다 · 격리 리뷰 R4 F7).
    const needs = r.why ?? toolNeedsGrant(r.name, spec.identity);
    return { box, text: `${r.name} ${r.title} ${r.about}`.toLowerCase(), node: el('label', { class: `ag-tool${r.fixed ? ' fixed' : ''}`, title: r.about }, box, el('span', {}, el('strong', {}, r.title), needs ? el('small', { class: 'ag-mute' }, needs) : null)) };
  };
  const section = (g: HandGroup): HTMLElement => {
    const rows = g.rows.map((r) => ({ r, ...row(r) })), free = g.rows.filter((r) => !r.fixed), used = chip(''), rest = el('small', { class: 'ag-mute' }) as HTMLElement;
    const all = el('button', { class: 'ag-link', type: 'button' }) as HTMLButtonElement;
    const box = el('details', { class: 'ag-asset-g' }, el('summary', {}, g.label, used, rest), g.note ? el('p', { class: 'ag-mute', say: g.note }) : null, el('div', { class: 'ag-tools' }, rows.map((x) => x.node)), g.key !== 'gone' && free.length > 1 ? all : null) as HTMLDetailsElement;
    box.open = open.has(g.key);
    //  찾는 동안 저절로 펼친 것은 사람이 연 것으로 치지 않는다 — 지우면 처음대로 접힌다.
    box.addEventListener('toggle', () => { if (find.value.trim()) return; if (box.open) open.add(g.key); else open.delete(g.key); });
    all.addEventListener('click', () => { setHands(free, !free.every((r) => handOn(r, now)), now); changed(); });
    refresh.push(() => {
      for (const x of rows) x.box.checked = handOn(x.r, now);
      const n = g.rows.filter((r) => handUsed(r, now)).length, q = find.value.trim().toLowerCase(), whole = free.every((r) => handOn(r, now));
      used.textContent = `${n}개 씀`; rest.textContent = n < g.rows.length ? `쓰지 않는 것 ${g.rows.length - n}개` : ''; all.textContent = whole ? '이 묶음 모두 빼기' : '이 묶음 모두 쓰기'; all.setAttribute('aria-label', `${g.label} 묶음 모두 ${whole ? '빼기' : '쓰기'}`);
      for (const x of rows) x.node.hidden = !!q && !x.text.includes(q);
      box.hidden = rows.every((x) => x.node.hidden); all.hidden = !!q; box.open = q ? !box.hidden : open.has(g.key);
    });
    return box;
  };
  const about = el('div', {}, el('p', { class: 'ag-mute' }, MEMBER_TOOLS_TEXT.who), el('p', { class: 'ag-mute' }, MEMBER_TOOLS_TEXT.not)) as HTMLElement;
  /** 스위치를 켜고 끌 때 목록을 새로 세운다 — 무엇이 기본이고 무엇이 고르는 것인지가 통째로 바뀐다. */
  const draw = (): void => {
    const like = now.like_member === true;
    groups = handGroups(spec, like); refresh = [];
    replaceKids(list, groups.length ? groups.map(section) : empty('고를 수 있는 도구가 없어요.'));
    refresh.push(() => { none.hidden = !groups.length || !find.value.trim() || Array.from(list.children).some((x) => !(x as HTMLElement).hidden); });
    find.hidden = groups.reduce((n, g) => n + g.rows.length, 0) < 9; about.hidden = !like;
    sayInto(note, like ? (spec.member_tools ? '빼려면 체크를 푸세요. 이 에이전트에서만 빠져요. 바꾼 것은 책임자가 판정해요.' : '함께 쓰는 도구의 개수를 세지 못했어요. 도구는 그대로 쓸 수 있어요. 잠시 뒤에 다시 열어 주세요.')
      : now.tools == null ? '아직 고르지 않았어요. 지금은 기록 도구(목적 · 결정 · 결과 · 질문을 적는 도구)만 써요. 앱이 부를 때는 그 앱이 작업마다 정해 둔 도구도 써요.'
        : `${MEMBER_TOOLS_TEXT.picked} 늘리려면 책임자가 승인해야 해요. 쓸 수 있는지는 아래 [권한]에서 정해요.`);
    paint();
  };
  let sw: HTMLElement | null = null;
  if (switchable) {
    const b = el('input', { type: 'checkbox', class: 'ag-sw', 'aria-label': '구성원과 같은 기본 도구 쓰기' }) as HTMLInputElement;
    b.checked = now.like_member === true;
    b.addEventListener('change', () => { now.like_member = b.checked; draw(); dirty(); });
    sw = el('label', { class: 'ag-tool' }, b, el('span', {}, el('strong', {}, '구성원과 같은 기본 도구 쓰기'), el('small', {}, MEMBER_TOOLS_TEXT.what)));
  }
  find.addEventListener('input', paint);
  draw();
  return tile('', head('손발', 'sliders', '', count), sw, about, note, over, find, list, none);
}
