// 세션 복제(#4135, 원준 2026-09-27) — 문패 [세션 복제] · 세션 우클릭 「세션 복제」가 여는 확인 창과 실행.
//
// 무엇: 지금 세션의 대화를 그대로 아는 새 세션을 하나 더 만든다(서버 POST …/sessions/:id/fork — src/terminal/session-fork.ts).
//  원래 세션은 건드리지 않는다. 새 세션은 **새 탭**에 연다 — 원래 세션의 탭이 그대로 남아야 «하나 더 생겼다» 가 눈에 보인다.
// 왜 확인 창을 두나: 누르면 세션(= 돌아가는 AI 하나)이 새로 뜬다. 되돌릴 수는 있지만(닫으면 된다) 무엇이 생기는지
//  모르고 누르면 같은 이름의 세션이 둘인 이유를 알 수 없다. 창이 그 설명을 겸한다(처음 보는 사람이 읽는 자리).
// 이름: 「세션 복제」. 바로 옆 단추 「세션 옮기기」 와 같은 꼴(세션 + 하는 일)이고, 「복제」 는 원본이 남고 똑같은 것이
//  하나 더 생긴다는 뜻을 이미 갖고 있다. 개발 용어(브랜치·포크)는 쓰지 않는다.
'use strict';

import { anchoredPopover, api, el, toast } from '../core.js';
import { icon } from './icons.js';
import { rememberCreated } from './created-cache.js';
import { nodeLabel, nodesInOrder, nodeUsable, resolveNodeDefault, type RunNode } from './run-prefs.js';

/** 복제 수단이 실증된 AI(서버 catalog 의 Harness.forkArgv 와 같은 목록 — 서버가 최종 판정한다). */
const FORKABLE = new Set(['claude', 'codex']);
export function forkableHarness(h: unknown): boolean {
  return FORKABLE.has(String(h || '').trim());
}

export interface ForkTarget {
  id: string; name: string;
  /** 초대받은 사람이 누른 복제인가(#3870) — 창이 «복제본은 내 세션» 임을 먼저 말한다(#5925: 대화 기록을 내 자리로 복사해 내 이름으로 뜬다). */
  invited?: boolean;
  /**
   * #5925 — 이 세션을 함께 보던 사람 수(만든 사람 + 초대받은 사람, 나 빼고). 0 이면 «같이 초대» 칸을 세우지 않는다.
   *  복제본은 기본으로 **나만** 본다. 칸을 고르면 이 사람들을 복제본에 초대한다(서버 session-fork.forkInvites).
   */
  others?: number;
  /**
   * #5925 후속 — 복제본을 **어디서 띄울지** 고르는 재료(원준 «각자 노드에서 뜨게 … 어디에서 띄울지 사용자가 중간에 선택»).
   *  source = 원래 세션이 도는 곳('' = 중앙 · 노드 id) · mine = 내가 만든 세션인가 · harness = 그 AI(고른 PC 에 있어야 한다)
   *  nodes = 내가 쓸 수 있는 컴퓨터(새 세션 피커와 같은 목록) · pref = 내 «실행 컴퓨터» 설정(run-prefs nodeDefault).
   *  nodes 가 비었으면(노드가 없는 조직) 칸을 세우지 않고 중앙에서 띄운다.
   */
  source?: string; mine?: boolean; harness?: string; nodes?: RunNode[]; pref?: string;
}

/** 이 컴퓨터에서 복제본을 띄울 수 있나 — 켜져 있고 AI 를 띄울 수 있고, 그 PC 가 보고한 목록에 이 AI 가 있다(미보고 = 제한 없음). */
export function forkNodeUsable(n: RunNode, harness: string): boolean {
  return nodeUsable(n) && (!Array.isArray(n.harnesses) || !n.harnesses.length || n.harnesses.includes(harness));
}

/**
 * 복제본을 띄울 곳의 기본값('' = 중앙 · 노드 id).
 *  · 내 세션이고 원래 자리를 지금 쓸 수 있으면 **원래 자리** — 같은 폴더·같은 파일에서 이어 간다(종전 동작 그대로).
 *  · 그 밖(남의 세션 · 원래 PC 가 꺼짐)은 **내 새 세션이 열리는 곳**(실행 컴퓨터 설정 → 규칙: 켜진 내 PC > 켜진 공유 PC > 중앙).
 *    그 PC 에 이 AI 가 없으면 중앙.
 */
export function forkPlaceDefault(f: { nodes: RunNode[]; source: string; mine: boolean; pref: string; harness: string }): string {
  if (f.mine && (f.source === '' || f.nodes.some((n) => n.id === f.source && forkNodeUsable(n, f.harness)))) return f.source;
  const d = resolveNodeDefault(f.nodes, f.pref, { ai: f.harness, central: null });
  const n = d ? f.nodes.find((x) => x.id === d) : null;
  return n && forkNodeUsable(n, f.harness) ? d : '';
}

/** «띄울 컴퓨터» 칸의 선택지 — 중앙 + 내가 쓸 수 있는 컴퓨터. 지금 못 쓰는 곳은 잠그고 이유를 괄호로 붙인다(실행 컴퓨터 칸과 같은 말). */
export function forkPlaceOptions(nodes: RunNode[], harness: string, source: string): Array<{ v: string; t: string; off: boolean }> {
  //  «원래 자리» — 길게 쓰면(«원래 세션이 있는 곳») 공유 컴퓨터 이름 뒤에서 칸 밖으로 잘렸다(원준 2026-12-06 스크린샷).
  const here = (id: string) => (id === source ? ' · 원래 컴퓨터' : '');
  return [
    { v: '', t: '중앙 컴퓨터' + here(''), off: false },
    ...nodesInOrder(nodes).map((n) => ({
      v: n.id,
      t: '🖥 ' + nodeLabel(nodes, n) + (n.shared ? ' (공유)' : '') + here(n.id)
        + (!n.online ? ' (지금 꺼짐)' : !forkNodeUsable(n, harness) ? ' (이 AI 를 못 찾음)' : ''),
      off: !forkNodeUsable(n, harness),
    })),
  ];
}

/** 이 세션을 함께 보던 사람(만든 사람 + 초대받은 사람)에서 나를 뺀 수 — 서버 forkInvites 와 같은 셈(중복·빈 값 접기). */
export function forkOthers(owner: unknown, invites: unknown, me: unknown): number {
  const self = String(me || '').trim();
  const seen = new Set<string>();
  for (const raw of [owner, ...(Array.isArray(invites) ? invites : [])]) {
    const v = String(raw || '').trim();
    if (v && v !== self) seen.add(v);
  }
  return seen.size;
}

/** 실패를 사람 말로 — 서버의 거절 문장은 그대로, 요청이 서버에 닿지도 못한 경우(브라우저의 영문 오류)는 우리 말로 바꾼다. */
export function failText(e: unknown): string {
  const m = String((e && (e as { message?: unknown }).message) || e || '').trim();
  if (!m || /failed to fetch|networkerror|load failed|network request failed/i.test(m)) {
    return '서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.';
  }
  return m;
}

/** 확인 창을 연다. 복제가 끝나면 onOpen(새 세션 id) — 어디에 열지는 부르는 쪽(탭 규칙을 아는 셸)이 정한다. */
export function openForkPopover(anchor: HTMLElement, t: ForkTarget, onOpen: (newId: string) => void): void {
  let busy = false;
  const note = el('p', { class: 'fk-note', role: 'status', hidden: true }) as HTMLElement;
  const goText = el('span', { text: '복제해서 열기' }) as HTMLElement;
  const go = el('button', { class: 'btn btn-primary btn-sm fk-go', type: 'button', onclick: () => { void run(); } },
    icon('copy', 'pn-i sm'), goText) as HTMLButtonElement;
  const cancel = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => close() }, el('span', { text: '취소' })) as HTMLButtonElement;
  const li = (text: string): HTMLElement => el('li', {}, icon('check', 'pn-i sm'), el('span', { text })) as HTMLElement;
  //  #5925 — 복제본은 내 세션이고 처음엔 나만 본다. 함께 보던 사람이 있으면 그 사람들도 부를지 고르는 칸(기본 꺼짐).
  const others = Math.max(0, Math.floor(Number(t.others) || 0));
  const share = el('input', { type: 'checkbox', class: 'fk-share-cb' }) as HTMLInputElement;
  const shareRow = others > 0
    ? el('label', { class: 'fk-share' }, share, el('span', { text: `원래 함께 보던 사람도 초대 (${others}명)` })) as HTMLElement
    : null;
  //  #5925 후속 — 띄울 컴퓨터. 원래 자리와 다르면 그 자리에만 있던 파일은 없다 — 고를 때마다 그 줄을 바꿔 말한다.
  //   ⚠ 컴퓨터 목록이 비었으면(노드 없는 조직 · 목록을 못 받음) 칸도 안 세우고 node 도 **안 보낸다** — 서버가 종전 규칙(내 세션은 원래 자리)을 쓴다.
  //    '' 를 보내면 «중앙을 골랐다» 가 되어, 목록을 못 받은 것만으로 내 PC 세션의 복제가 중앙으로 옮겨 간다(격리 리뷰 2차).
  const source = String(t.source || '');
  const harness = String(t.harness || 'claude');
  const nodes = Array.isArray(t.nodes) ? t.nodes : [];
  //  목록이 없으면 서버의 종전 규칙과 같은 자리로 말한다(내 세션 = 원래 자리 · 남의 세션 = 중앙).
  let place = nodes.length ? forkPlaceDefault({ nodes, source, mine: !!t.mine, pref: String(t.pref || ''), harness }) : (t.mine ? source : '');
  const placeSel = el('select', { class: 'term-input ig-sel fk-place-sel', 'aria-label': '띄울 컴퓨터' },
    ...forkPlaceOptions(nodes, harness, source).map((o) => {
      const opt = el('option', { value: o.v }, o.t) as HTMLOptionElement;
      if (o.off) opt.disabled = true;
      return opt;
    })) as HTMLSelectElement;
  placeSel.value = place;
  const placeRow = nodes.length
    ? el('label', { class: 'fk-place' }, el('span', { text: '띄울 컴퓨터' }), placeSel) as HTMLElement
    : null;
  const folderText = el('span', {}) as HTMLElement;
  const folderLine = el('li', {}, icon('check', 'pn-i sm'), folderText) as HTMLElement;
  const paintFolder = (): void => {
    folderText.textContent = place === source
      ? '작업 폴더는 같습니다. 두 세션이 같은 파일을 동시에 고치지 않게 해 주세요.'
      : '원래 세션과 다른 컴퓨터라, 그 컴퓨터에만 있던 파일은 복제본에서 볼 수 없습니다.';
  };
  paintFolder();
  placeSel.addEventListener('change', () => { place = placeSel.value; paintFolder(); });
  const panel = el('div', { class: 'fk-pop', role: 'dialog', 'aria-label': '세션 복제' },
    el('div', { class: 'fk-h' }, el('b', { text: '세션 복제' })),
    el('p', { class: 'fk-name', title: t.name, text: t.name }),
    el('p', { class: 'fk-sub', text: '지금까지의 대화를 그대로 아는 새 세션을 하나 더 만듭니다.' }),
    placeRow,
    el('ul', { class: 'fk-list' },
      li('복제본은 내 세션이고, 처음엔 나만 봅니다.'),
      li('이 세션은 그대로 남습니다.'),
      li('복제한 뒤로 두 세션은 서로의 대화를 모릅니다.'),
      folderLine),
    shareRow,
    note,
    el('div', { class: 'fk-act' }, cancel, go)) as HTMLElement;
  const close = anchoredPopover(anchor, panel);

  async function run(): Promise<void> {
    if (busy) return;
    busy = true; go.disabled = true; cancel.disabled = true; share.disabled = true; placeSel.disabled = true;
    //  다른 자리로 띄우면 대화 기록을 옮긴다 — 긴 대화는 시간이 걸린다(멈춘 게 아니라는 걸 말해 둔다).
    goText.textContent = place === source && t.mine ? '복제하는 중…' : '대화를 옮기는 중…';
    note.hidden = true; note.classList.remove('bad');
    try {
      const r: any = await api('/api/ui/terminal/sessions/' + encodeURIComponent(t.id) + '/fork', { method: 'POST', body: JSON.stringify({ share: others > 0 && share.checked, ...(nodes.length ? { node: place } : {}) }) });
      const id = r && r.session && r.session.id ? String(r.session.id) : '';
      if (!id) throw new Error('복제된 세션 id 를 받지 못했습니다.');
      rememberCreated(r.session);   // 노드 세션은 목록에 한 박자 늦게 뜬다 — 라우트가 이 한 장으로 먼저 그린다
      close();
      toast('세션을 복제했습니다. 새 탭에 열었습니다.');
      onOpen(id);
    } catch (e: any) {
      //  서버의 거절 문장(누구 세션인지 · 아직 대화가 없는지 · 그 컴퓨터가 꺼져 있는지)을 그대로 보여 준다 — 창은 닫지 않는다.
      note.textContent = failText(e);
      note.classList.add('bad'); note.hidden = false;
      busy = false; go.disabled = false; cancel.disabled = false; share.disabled = false; placeSel.disabled = false;
      goText.textContent = '다시 시도';
    }
  }
}
