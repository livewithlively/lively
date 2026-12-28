// v2/computer-full.ts — 고른 컴퓨터의 격리 실행에 메모리가 남지 않아 세션을 열지 못했을 때의 창(#6824).
//  종전에는 서버의 오류 글만 토스트로 보였다. 이제 쉬고 있는 세션 하나를 종료하고 이어서 열거나, 중앙 컴퓨터에서 열거나, 그만두게 한다.
//  · 서버가 body.code 로 말할 때만 선다(src/node/rpc-error.ts COMPUTER_FULL). 다른 실패는 부르는 쪽이 종전대로 말한다.
//  · 고르게 하는 것은 쉬고 있는 내 세션뿐이다. 일하는 중이거나 답을 기다리거나 예약한 일이 있는 세션은 보이지 않는다.
//  · 종료는 되살릴 수 있는 종료다(session-actions.ts retireSession). 사람이 누른 다음에만 한다.
import { api, closeOverlay, el, openOverlay } from '../core.js';
import { retireSession } from '../session-actions.js';
import { lastViewedAt, sessStateKey, type SessLike } from '../session-status.js';
import { agoText } from '../lib/my-computers.js';
import { sessNameFace } from '../lib/sess-name.js';
import { readGuestState } from '../lib/guest-rules.js';
import { guestBridge, guestNodeHere } from './me-guest.js';
import { refreshNodes } from './run-picker.js';
import { nodeLabel } from './run-prefs.js';

/** (순수) 서버가 «그 컴퓨터에 세션을 열 메모리가 없다» 고 답했으면 그 컴퓨터의 번호, 아니면 빈 글. */
export function fullNode(e: unknown): string {
  const b = (e as { body?: { code?: unknown; node?: unknown } } | null | undefined)?.body;
  return b?.code === 'computer-full' && typeof b.node === 'string' ? b.node : '';
}

/** 세션 목록의 한 줄에서 여기가 읽는 칸(서버 SessionInfo). */
export interface FullRow extends SessLike {
  id: string; label?: string; title?: string; labelSource?: string; owned?: boolean; starting?: boolean; trashedAt?: string | null; created?: number;
  node?: { id?: string } | null; lastReport?: { wake?: number; cron?: number } | null;
}
export interface Resting { id: string; name: string; tag: string }
const REST: ReadonlySet<string> = new Set(['idle', 'offline', 'done', 'shell']);
/** (순수) 그 컴퓨터에서 쉬고 있는 내 세션. 오래 쉰 것이 앞이다. */
export function restingOn(rows: readonly FullRow[], node: string, now: number): Resting[] {
  //  한 번도 일하거나 열어 보지 않은 세션은 연 때부터 쉰 것이다. 빼먹으면 방금 연 세션이 맨 앞에 서서 먼저 골라진다.
  const at = (s: FullRow): number => Math.max(Number(s.lastActive) || 0, lastViewedAt(s), Number(s.created) || 0);
  return rows.filter((s) => s.owned === true && s.node?.id === node && s.observed !== false && !s.starting && !s.working && !s.trashedAt
    && !s.lastReport?.wake && !s.lastReport?.cron && REST.has(sessStateKey(s, now)))
    .sort((a, b) => at(a) - at(b))
    .map((s) => {
      const ago = at(s) ? agoText(new Date(at(s) * 1000).toISOString(), now) : null;
      return { id: s.id, name: sessNameFace({ id: s.id, label: s.label, work: s.title, harness: s.harness, labelSource: s.labelSource, human: s.labelSource === 'human' }, '').main,
        tag: [sessStateKey(s, now) === 'done' ? '결과를 아직 안 봄' : '', ago].filter(Boolean).join(' · ') };
    });
}

/** (순수) 창의 글. again 은 하나를 종료했는데도 모자랄 때다. more 는 이 컴퓨터의 설정에서 메모리를 더 줄 수 있을 때다. */
export function fullCopy(o: { name: string; rows: number; again: boolean; more: boolean }): { title: string; msg: string; line: string } {
  return {
    title: o.again ? '메모리가 아직 부족합니다' : '세션을 열 메모리가 없습니다',
    msg: o.rows ? `${o.name}에서 쉬고 있는 세션을 ${o.again ? '하나 더 ' : '하나 '}종료하면 이어서 엽니다. 종료한 세션은 목록에 남고, 나중에 다시 계속할 수 있습니다.`
      : `${o.name}의 세션이 모두 작업 중입니다. 중앙 컴퓨터에서 열거나, 작업이 끝난 뒤 다시 열어 주세요.`,
    line: o.more ? '설정의 [내 컴퓨터]에서 분리된 공간이 쓸 메모리를 늘릴 수 있습니다.' : '',
  };
}

export type FullChoice = { end: string } | 'central' | null;
function askFull(o: { name: string; rows: Resting[]; again: boolean; more: boolean }): Promise<FullChoice> {
  const c = fullCopy({ ...o, rows: o.rows.length });
  return new Promise((resolve) => {
    let done = false, pick = o.rows[0]?.id ?? '';
    const opener = document.activeElement as HTMLElement | null;
    const finish = (v: FullChoice): void => {
      if (done) return; done = true;
      closeOverlay(back); document.removeEventListener('keydown', onKey);
      if (v === null && opener && document.contains(opener)) opener.focus();
      resolve(v);
    };
    const list = el('div', { class: 'nkp-opts cf-opts', role: 'radiogroup', 'aria-label': '종료할 세션' }, ...o.rows.map((r) => {
      const input = el('input', { type: 'radio', class: 'nkp-radio', name: 'cf-end', value: r.id }) as HTMLInputElement;
      input.checked = r.id === pick;
      input.onchange = () => { pick = r.id; list.querySelectorAll('.nkp-opt').forEach((x) => x.classList.toggle('on', x.contains(input))); };
      return el('label', { class: 'nkp-opt' + (r.id === pick ? ' on' : '') }, input, el('span', { class: 'nkp-name', text: r.name }), el('span', { class: 'nkp-tag', text: r.tag }));
    })) as HTMLElement;
    const cancel = el('button', { class: 'btn btn-ghost', type: 'button', text: '취소', onclick: () => finish(null) }) as HTMLButtonElement;
    const central = el('button', { class: o.rows.length ? 'btn btn-ghost' : 'btn btn-primary', type: 'button', 'data-act': 'central', text: '중앙 컴퓨터에서 열기', onclick: () => finish('central') }) as HTMLButtonElement;
    const end = o.rows.length ? el('button', { class: 'btn btn-primary', type: 'button', 'data-act': 'end', text: '종료하고 열기', onclick: () => finish({ end: pick }) }) as HTMLButtonElement : null;
    const box = el('div', { class: 'ov-box ov-confirm cl-box', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'cfTitle' },
      el('div', { class: 'ov-head' }, el('h3', { id: 'cfTitle', text: c.title })),
      el('div', { class: 'ov-confirm-body' }, el('p', { class: 'ov-confirm-msg', text: c.msg }), o.rows.length ? list : null, c.line ? el('p', { class: 'ov-confirm-line', text: c.line }) : null),
      el('div', { class: 'ov-confirm-acts' }, cancel, central, end)) as HTMLElement;
    const back = el('div', { class: 'ov-back ov-confirm-back' }, box) as HTMLElement;
    back.addEventListener('click', (e) => { if (e.target === back) finish(null); });
    const onKey = (ev: KeyboardEvent): void => { if (ev.key === 'Escape') finish(null); };
    document.addEventListener('keydown', onKey);
    openOverlay(back);
    document.body.append(back);
    cancel.focus();   // 엔터를 눌러도 세션이 종료되지 않는다
  });
}

const nameOf = async (node: string): Promise<string> => {
  try { const ns = await refreshNodes(60_000), n = ns.find((x) => x.id === node); return n ? nodeLabel(ns, n) : '그 컴퓨터'; } catch (_) { return '그 컴퓨터'; }
};
/** 지금 쓰는 컴퓨터이고, 설정에서 메모리를 더 줄 수 있나. */
const canGrow = async (node: string): Promise<boolean> => {
  if (await guestNodeHere() !== node) return false;
  const m = readGuestState(await guestBridge()?.state().catch(() => null))?.memory;
  return !!m && m.gb < Math.max(...m.choices);
};

/**
 * 세션을 연다. 고른 컴퓨터가 꽉 찼으면 창으로 묻고 고른 대로 다시 연다.
 *  open 의 node 는 다시 열 자리다. 처음과 같은 자리면 undefined, 중앙 컴퓨터면 '' 이다. 사람이 그만두면 null 을 돌려준다. 다른 실패는 그대로 던진다.
 */
export async function openWithRoom<T>(open: (node?: '') => Promise<T>, o: { waitMs?: number; tries?: number } = {}): Promise<T | null> {
  let ended = false;
  for (let left = 0;;) {
    try { return await open(); }
    catch (e) {
      const node = fullNode(e);
      if (!node) throw e;
      //  종료한 세션이 쓰던 메모리는 조금 뒤에 돌아온다. 곧바로 또 묻지 않고 몇 번 다시 열어 본다.
      if (left > 0) { left--; await new Promise((r) => setTimeout(r, o.waitMs ?? 1500)); continue; }
      const [rows, name, more] = await Promise.all([
        api('/api/ui/terminal/sessions?includeProjects=1').then((r: { sessions?: FullRow[] }) => restingOn(r.sessions ?? [], node, Date.now()), () => []), nameOf(node), canGrow(node)]);
      const pick = await askFull({ name, rows, again: ended, more });
      if (pick === null) return null;
      if (pick === 'central') return open('');
      await retireSession({ id: pick.end, node: { id: node } });
      ended = true; left = o.tries ?? 5;
    }
  }
}
