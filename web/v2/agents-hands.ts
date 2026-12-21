// v2/agents-hands.ts — 「에이전트」 설정의 «손발» 칸(#5827 · #6666). 실행이 쓸 라이블리 도구를 정한다.
//   · 기본 에이전트  일반 구성원의 AI 가 기본으로 쓰는 도구를 함께 쓴다(켜고 끈다). 목록은 서버가 그때그때 센다 — 워크스페이스에 새로 켜지는 것도 따라온다.
//   · 고르기        게이트웨이 도구 가운데 고른 것을 더한다. 기록 도구는 늘 켜져 있어 보이지 않는다.
import { el } from '../core.js';
import { toolNeedsGrant, type SpecLike } from '../lib/agents-model.js';
import { MEMBER_TOOLS_TEXT, memberToolGroups, toolLabel } from '../lib/agents-access.js';
import { empty, head, tile } from './agents-atoms.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;

export function handsTile(spec: J, now: SpecLike, dirty: () => void): HTMLElement {
  const choices: J[] = spec.tool_choices ?? [], mine = spec.member_tools as { own: string[]; shared: J[] } | null, has = new Set<string>(mine?.own ?? []);
  const extra = (spec.tools ?? []).filter((t: string) => !choices.some((c) => c.name === t)).map((t: string) => ({ name: t, title: t, description: '지금은 고를 수 없는 도구예요', group: '고를 수 없음', off: true }));
  const count = el('span', {}) as HTMLElement, note = el('p', { class: 'ag-mute' }) as HTMLElement;
  const find = el('input', { class: 'ag-in', placeholder: '도구 찾기 — 이름 · 설명', 'aria-label': '도구 찾기' }) as HTMLInputElement;
  const rows = [...choices, ...extra].map((c: J) => {
    const box = el('input', { type: 'checkbox', 'aria-label': c.title || c.name }) as HTMLInputElement;
    box.checked = Array.isArray(now.tools) && now.tools.includes(c.name);
    box.addEventListener('change', () => {
      const cur = new Set(now.tools ?? []);
      if (box.checked) cur.add(c.name); else cur.delete(c.name);
      now.tools = [...cur];
      paint(); dirty();
    });
    //  이름만 보인다 — 도구 설명은 AI 를 위한 글이라 사람이 읽기 어렵다. 설명은 마우스를 올리면 본다.
    //  #5827 1단계 — 데이터 조회 도구는 에이전트 신원에 데이터소스 권한이 있어야 돈다(관리자가 «권한» 에서 준다 · 격리 리뷰 R4 F7).
    const needsGrant = toolNeedsGrant(String(c.name), spec.identity);
    const node = el('label', { class: `ag-tool${c.off ? ' off' : ''}`, title: c.off ? '지금은 고를 수 없는 도구예요' : String(c.description ?? '').replace(/\*\*/g, '') }, box,
      el('span', {}, el('strong', {}, toolLabel(c)), needsGrant ? el('small', { class: 'ag-mute' }, needsGrant) : null));
    return { c, node };
  });
  const groups = [...new Set(rows.map((r) => String(r.c.group ?? '그 밖')))];
  const box = el('div', { class: 'ag-tool-groups' }, groups.map((g) => el('div', { class: 'ag-tool-g', 'data-group': g },
    el('small', { class: 'ag-mute' }, g), el('div', { class: 'ag-tools' }, rows.filter((r) => String(r.c.group ?? '그 밖') === g).map((r) => r.node))))) as HTMLElement;
  const pick = el('div', {}, find, box) as HTMLElement;
  /** 보일 것을 맞춘다 — 구성원과 같은 기본 도구를 켜 두었으면 거기 든 것은 고를 것이 없어 숨긴다. */
  const paint = (): void => {
    const like = now.like_member === true, qv = find.value.trim().toLowerCase();
    for (const r of rows) r.node.hidden = (like && has.has(r.c.name)) || (!!qv && !`${r.c.name} ${r.c.title ?? ''} ${r.c.description ?? ''}`.toLowerCase().includes(qv));
    for (const g of Array.from(box.querySelectorAll('.ag-tool-g'))) (g as HTMLElement).hidden = !Array.from(g.querySelectorAll('.ag-tool')).some((x) => !(x as HTMLElement).hidden);
    find.hidden = like && rows.filter((r) => !has.has(r.c.name)).length < 9;
    count.textContent = like ? '구성원과 같음' : spec.tools == null && now.tools == null ? '아직 고르지 않음' : `${(now.tools ?? []).length}개`;
    note.textContent = like ? '아래는 저절로 켜지지 않는 도구예요. 고르면 위의 기본 도구에 더해져요. 넓히는 것은 책임자가 판정해요.'
      : spec.tools == null ? '아직 고르지 않았어요 — 지금은 기록 도구(목적 · 결정 · 결과 · 질문을 적는 도구)만 써요. 앱이 부를 때는 그 앱이 작업마다 정해 둔 도구도 써요.'
        : '고른 도구와 기록 도구(목적 · 결정 · 결과 · 질문을 적는 도구)만 써요. 넓히는 것은 책임자가 판정해요. 쓸 수 있는지는 아래 «권한» 이 정해요.';
    if (detail) detail.hidden = !like;
  };
  let detail: HTMLElement | null = null, sw: HTMLElement | null = null;
  if (mine) {
    const b = el('input', { type: 'checkbox', class: 'ag-sw', 'aria-label': '구성원과 같은 기본 도구 쓰기' }) as HTMLInputElement;
    b.checked = now.like_member === true;
    b.addEventListener('change', () => { now.like_member = b.checked; paint(); dirty(); });
    const all = memberToolGroups(mine, choices);
    sw = el('label', { class: 'ag-tool' }, b, el('span', {}, el('strong', {}, '구성원과 같은 기본 도구 쓰기'), el('small', {}, MEMBER_TOOLS_TEXT.what)));
    detail = el('div', {}, el('details', { class: 'ag-asset-g' }, el('summary', {}, `지금 함께 쓰는 도구 ${all.reduce((n, g) => n + g.names.length, 0)}개`),
      ...all.map((g) => el('p', { class: 'ag-mute' }, el('strong', {}, g.group), ` — ${g.names.join(' · ')}`))),
    el('p', { class: 'ag-mute' }, MEMBER_TOOLS_TEXT.who), el('p', { class: 'ag-mute' }, MEMBER_TOOLS_TEXT.ask), el('p', { class: 'ag-mute' }, MEMBER_TOOLS_TEXT.not), el('p', { class: 'ag-mute' }, MEMBER_TOOLS_TEXT.one));
  }
  find.addEventListener('input', paint);
  paint();
  return tile('', head('손발', 'sliders', '', count), sw, detail, note, choices.length || extra.length ? pick : empty('고를 수 있는 도구가 없어요.'));
}
