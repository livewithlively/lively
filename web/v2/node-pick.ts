// v2/node-pick.ts — «어느 컴퓨터에서 열까요» 창(#6023 · #6024, 원준 2026-12-10 «세션이 바로 열리는 모든 경로에서 노드를 고를 수 있게»).
//
// 무엇: 한 번 눌러 곧바로 세션이 뜨던 자리(태스크 «세션 열기» · 계획 항목 · 앱 세션 · 앱 고치기 · 다중 선택 실행 · AI 전환)에서
//  세션을 띄우기 직전에 컴퓨터를 고르게 한다. 홈 입력창의 «실행 컴퓨터» 칸과 **같은 목록 · 같은 기본값 규칙**이다
//  (run-prefs resolveNodeChoice — 켜진 내 PC > 켜진 공유 PC > 중앙, 사람이 고른 설정이 있으면 그것).
// 언제 묻지 않나: 고를 컴퓨터가 중앙 하나뿐이면(노드가 없는 조직 · 노드가 다 꺼짐) 창을 세우지 않고 undefined 를 돌려준다 —
//  부르는 쪽은 node 를 **싣지 않는다**(서버의 종전 규칙 그대로: 새 세션은 중앙, 전환은 원래 자리). 노드가 없는 조직에서
//  클릭 하나가 늘지 않게 하려는 것이다(미리보기 1번 «실행할 컴퓨터가 중앙 하나뿐이면 이 창 없이 바로 열려요»).
// 고른 값은 기억하지 않는다 — 기본값(홈의 «실행 컴퓨터» 설정)을 바꾸는 자리는 홈 칸 한 곳이다. 여기는 이번 한 번의 자리다.
'use strict';

import { anchoredPopover, el } from '../core.js';
import { refreshNodes } from './run-picker.js';
import { nodeLabel, nodesInOrder, nodeUsable, resolveNodeDefault, runPrefs, type RunNode } from './run-prefs.js';

/** 이 AI 를 그 컴퓨터에서 띄울 수 있나 — 켜져 있고 AI 를 띄울 수 있고, 보고한 목록에 그 AI 가 있다(미보고 = 제한 없음). */
export function nodeRunsHarness(n: RunNode, harness?: string): boolean {
  if (!nodeUsable(n)) return false;
  const h = String(harness || '').trim();
  return !h || !Array.isArray(n.harnesses) || !n.harnesses.length || n.harnesses.includes(h);
}

const isMine = (n: RunNode): boolean => (typeof n.mine === 'boolean' ? n.mine : !n.shared);

export interface NodePickRow { v: string; name: string; tag: string; ok: boolean; off: boolean }
/**
 * 창의 줄 — 지금 세션 자리(here) → 내 PC → 공유 PC → 중앙 → 지금 못 쓰는 컴퓨터(잠금) 순.
 *  here: 전환처럼 «원래 자리» 가 있는 경우의 그 자리('' = 중앙 · 노드 id) · 없으면 null.
 */
export function nodePickRows(nodes: RunNode[], o: { harness?: string; here?: string | null } = {}): NodePickRow[] {
  const here = o.here === undefined ? null : o.here;
  const tagOf = (n: RunNode): string => {
    const who = n.id === here ? '지금 이 세션이 있는 컴퓨터' : isMine(n) ? '내 PC' : '공유 PC';
    if (!n.online) return who + ' · 꺼져 있음';
    if (!nodeUsable(n)) return who + ' · AI 를 못 찾음';
    if (!nodeRunsHarness(n, o.harness)) return who + ' · 이 AI 가 없음';
    return n.id === here ? who : who + ' · 켜짐';
  };
  const row = (n: RunNode): NodePickRow => {
    const ok = nodeRunsHarness(n, o.harness);
    return { v: n.id, name: '🖥 ' + nodeLabel(nodes, n), tag: tagOf(n), ok, off: !ok };
  };
  const live = nodesInOrder(nodes).filter((n) => nodeRunsHarness(n, o.harness));
  const rank = (n: RunNode): number => (n.id === here ? 0 : isMine(n) ? 1 : 2);
  const central: NodePickRow = { v: '', name: '중앙 컴퓨터', tag: here === '' ? '지금 이 세션이 있는 컴퓨터' : '서버', ok: true, off: false };
  const rows = live.slice().sort((a, b) => rank(a) - rank(b)).map(row);
  //  원래 자리가 중앙이면 중앙이 맨 앞이다(«지금 이 세션 자리» 가 늘 첫 줄).
  const out = here === '' ? [central, ...rows] : [...rows, central];
  return [...out, ...nodes.filter((n) => !nodeRunsHarness(n, o.harness)).map(row)];
}

/**
 * 처음 골라 둘 줄 — 원래 자리(here)를 지금 쓸 수 있으면 그것(전환은 같은 컴퓨터에서 잇는 게 기본이다).
 *  아니면 홈의 «실행 컴퓨터» 설정을 규칙으로 푼 값. 그 컴퓨터에 이 AI 가 없으면 중앙.
 */
export function nodePickDefault(nodes: RunNode[], o: { pref: string; harness?: string; here?: string | null }): string {
  const here = o.here === undefined ? null : o.here;
  if (here === '') return '';
  if (here) { const n = nodes.find((x) => x.id === here); if (n && nodeRunsHarness(n, o.harness)) return here; }
  const d = resolveNodeDefault(nodes, o.pref, o.harness ? { ai: o.harness, central: null } : null);
  const n = d ? nodes.find((x) => x.id === d) : null;
  return n && nodeRunsHarness(n, o.harness) ? d : '';
}

/** 창을 세울 까닭이 있나 — 중앙 말고 지금 이 AI 를 띄울 컴퓨터가 하나라도 있다. 없으면 묻지 않는다(머리말). */
export function nodePickNeeded(nodes: RunNode[], harness?: string): boolean {
  return nodes.some((n) => nodeRunsHarness(n, harness));
}

export interface NodePickOpts {
  /** 창 제목 — 무엇을 하려는지(«이 태스크로 세션 열기» · «Codex 로 이어 열기»). */
  title: string;
  /** 제목 아래 작은 글 — 대상의 이름(태스크 이름 · 세션 이름). */
  name?: string;
  /** 한 줄 설명(없어도 된다). */
  sub?: string;
  /** 확인 단추 글. 기본 «세션 열기». */
  go?: string;
  /** 띄울 AI — 그 AI 가 없는 컴퓨터는 잠근다. 모르면 비운다(제한 없음). */
  harness?: string;
  /** 원래 자리('' = 중앙 · 노드 id) — 전환처럼 이어 여는 경우. 새 세션이면 비운다. */
  here?: string | null;
  /** 창 아래 알림 글(없으면 기본 문장). */
  note?: string;
}

/** 창 하나의 재료 — 줄과 말은 부르는 쪽이 정한다(새 세션을 열 자리 · #6706 도는 세션의 컴퓨터 바꾸기). */
export interface NodePickPanel {
  title: string;
  name?: string;
  sub?: string;
  /** 목록 위 이름표 — 무엇을 고르는지. */
  label: string;
  /** 확인 단추 글. */
  go: string;
  rows: NodePickRow[];
  /** 처음 골라 둘 줄. null 이면 고를 때까지 확인 단추가 잠긴다. */
  pick: string | null;
  /** 창 아래 알림 글 — 고른 줄에 따라 바뀐다. */
  note: (pick: string | null) => string;
  /** 떠 있는 동안 줄을 새로 받는다 — 그리는 함수를 넘겨받고, 창이 닫힐 때 부를 함수를 돌려준다. */
  live?: (paint: (rows: NodePickRow[]) => void) => () => void;
}

/** 창을 띄워 고르게 한다 → 고른 자리('' = 중앙 · 노드 id) · 그만두면 null.
 *  anchor 가 없으면(단축키 · 프로그램이 부른 자리) 지금 초점이 있는 요소에, 그것도 없으면 화면 위쪽 가운데에 붙인다. */
export function openNodePick(anchor: HTMLElement | null, o: NodePickPanel): Promise<string | null> {
  let pick = o.pick;
  const group = 'nkp-' + Math.random().toString(36).slice(2, 8);
  return new Promise((resolve) => {
    let settled = false;
    let close: () => void = () => {};
    let mo: MutationObserver | null = null;
    let fallback: HTMLElement | null = null;
    let offLive: () => void = () => {};
    const finish = (v: string | null): void => {
      if (settled) return;
      settled = true; offLive(); mo?.disconnect(); close(); fallback?.remove(); resolve(v);
    };
    const choose = (): void => { if (pick !== null) finish(pick); };
    const note = el('p', { class: 'fk-note nkp-note' }) as HTMLElement;
    const list = el('div', { class: 'nkp-opts', role: 'radiogroup', 'aria-label': o.label }) as HTMLElement;
    const go = el('button', { class: 'btn btn-primary btn-sm fk-go', type: 'button', onclick: choose },
      el('span', { text: o.go })) as HTMLButtonElement;
    const cancel = el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => finish(null) }, el('span', { text: '취소' })) as HTMLButtonElement;
    const focusList = (): void => { ((list.querySelector('input:checked') || list.querySelector('input:not(:disabled)') || cancel) as HTMLElement).focus(); };
    const paintPick = (): void => {
      list.querySelectorAll('.nkp-opt').forEach((x) => x.classList.toggle('on', (x as HTMLElement).dataset.v === pick));
      go.disabled = pick === null;
      note.textContent = o.note(pick);
    };
    let shown = '';
    const paintRows = (rows: NodePickRow[]): void => {
      const now = JSON.stringify(rows);
      if (now === shown) return;                          // 같은 줄을 다시 그리면 키보드로 고르던 자리를 잃는다
      shown = now;
      const focused = list.contains(document.activeElement);
      if (!rows.some((r) => r.v === pick && !r.off)) pick = null;   // 고른 컴퓨터가 그새 꺼졌다 — 다른 것으로 슬쩍 바꾸지 않는다
      list.replaceChildren(...rows.map((r) => {
        const input = el('input', { type: 'radio', name: group, value: r.v, class: 'nkp-radio' }) as HTMLInputElement;
        input.checked = r.v === pick && !r.off;
        if (r.off) input.disabled = true;
        input.addEventListener('change', () => { if (input.checked) { pick = r.v; paintPick(); } });
        return el('label', { class: 'nkp-opt' + (r.off ? ' off' : ''), 'data-v': r.v },
          input, el('span', { class: 'nkp-name', text: r.name, title: r.name }), el('span', { class: 'nkp-tag' + (r.ok && !r.off ? ' ok' : ''), text: r.tag }));
      }));
      paintPick();
      if (focused) focusList();
    };
    paintRows(o.rows);
    const panel = el('div', { class: 'fk-pop nkp-pop', role: 'dialog', 'aria-label': o.title },
      el('div', { class: 'fk-h' }, el('b', { text: o.title })),
      o.name ? el('p', { class: 'fk-name', title: o.name, text: o.name }) : null,
      o.sub ? el('p', { class: 'fk-sub', text: o.sub }) : null,
      el('div', { class: 'nkp-lbl', text: o.label }),
      list, note,
      el('div', { class: 'fk-act' }, cancel, go)) as HTMLElement;
    //  단추에서 누른 Enter 는 그 단추의 것이다 — [취소] 에서 누른 Enter 가 고르기로 넘어가지 않게.
    panel.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && !(e.target instanceof HTMLButtonElement)) { e.preventDefault(); choose(); } });
    const at = anchor && anchor.isConnected ? anchor
      : (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null);
    if (!at) { fallback = el('span', { class: 'nkp-anchor', style: 'position:fixed;left:50%;top:96px;width:0;height:0' }) as HTMLElement; document.body.append(fallback); }
    close = anchoredPopover(at || fallback!, panel);
    //  바깥을 누르거나 Esc 로 닫히면(anchoredPopover 가 패널을 뗀다) «그만두기» 다 — 떼어진 것을 보고 알아챈다.
    mo = new MutationObserver(() => { if (!panel.isConnected) finish(null); });
    mo.observe(document.body, { childList: true });
    focusList();
    if (o.live) offLive = o.live(paintRows);
  });
}

/** 새로 여는 세션의 자리를 고르게 한다 → 고른 자리('' = 중앙 · 노드 id) · 그만두면 null · **물을 까닭이 없으면 undefined**(머리말 — node 를 싣지 않는다). */
export async function pickRunNode(anchor: HTMLElement | null, o: NodePickOpts): Promise<string | null | undefined> {
  const nodes = await refreshNodes(5000).catch(() => [] as RunNode[]);
  if (!nodePickNeeded(nodes, o.harness)) return undefined;
  const here = o.here === undefined ? null : o.here;
  return openNodePick(anchor, {
    title: o.title, name: o.name, sub: o.sub, label: '어느 컴퓨터에서 열까요', go: o.go || '세션 열기',
    rows: nodePickRows(nodes, { harness: o.harness, here: o.here }),
    pick: nodePickDefault(nodes, { pref: String(runPrefs().nodeDefault || ''), harness: o.harness, here: o.here }),
    note: (pick) => o.note || (here !== null && pick !== here
      ? '원래 세션과 다른 컴퓨터입니다. 그 컴퓨터에만 있던 파일은 새 세션에서 볼 수 없습니다.'
      : '기본값은 홈 입력창의 [실행 컴퓨터]와 같은 규칙입니다(켜진 내 컴퓨터, 공유 컴퓨터, 중앙 컴퓨터 순서).' + (nodes.some((n) => n.guest) ? ' 분리된 공간을 준비한 컴퓨터가 있으면 그 공간을 먼저 씁니다.' : '')),
  });
}
