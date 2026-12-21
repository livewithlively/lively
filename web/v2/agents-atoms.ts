// v2/agents-atoms.ts — 「에이전트」 앱의 화면 조각(판 · 점 · 이름표 · 단추 하나를 보내는 일). agents.ts 와 agents-access.ts 가 함께 쓴다.
import { api, el, personDisplayName, state, toast } from '../core.js';
import { icon } from './icons.js';
import { actorLabel, dayLabel as day } from '../lib/agents-model.js';

export const meId = (): string => String((state.me as { userId?: string } | null)?.userId ?? '');
export const who = (id: string | null | undefined): string => actorLabel(id, (x) => personDisplayName(x) || x);
export const dot = (tone: string): HTMLElement => el('i', { class: `ag-dot ${tone}` });
export const chip = (text: string, tone = ''): HTMLElement => el('span', { class: `ag-chip ${tone}` }, text);
export const empty = (text: string): HTMLElement => el('p', { class: 'ag-empty' }, text);
export const head = (name: string, ic: string, tone: string, right?: unknown): HTMLElement =>
  el('header', { class: 'ag-th' }, el('span', { class: `ag-tic ${tone}` }, icon(ic)), el('h3', {}, name), right ? el('span', { class: 'ag-th-r' }, right) : null);
export const tile = (cls: string, ...kids: unknown[]): HTMLElement => el('section', { class: `ag-tile ${cls}` }, ...kids);
export const errText = (e: unknown): string => String((e as { message?: string } | null)?.message || e || '하지 못했어요');
export const cardHead = (kind: string, from: string, since: string | null | undefined): HTMLElement =>
  el('div', { class: 'ag-judge-h' }, chip(kind), el('span', {}, [from, day(since)].filter(Boolean).join(' · ')));
export const lab = (text: string, input: unknown, hint?: string): HTMLElement => el('label', { class: 'ag-f' }, el('span', {}, text), input, hint ? el('small', {}, hint) : null);
export function sel(options: ReadonlyArray<{ value: string; label: string }>, value: string, label: string): HTMLSelectElement {
  const s = el('select', { class: 'ag-in', 'aria-label': label }, options.map((o) => el('option', { value: o.value }, o.label))) as HTMLSelectElement;
  s.value = value;
  return s;
}
/** 판정 하나를 보낸다 — 보내는 동안 그 단추를 잠가 두 번 보내지 않고, 되면 판정함을 다시 그린다. 서버가 돌려준 까닭은 그대로 보인다. */
export async function send(btn: HTMLButtonElement, path: string, body: Record<string, unknown>, done: string, redraw: () => void): Promise<void> {
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    await api(path, { method: 'POST', body: JSON.stringify(body) });
    toast(done);
    redraw();
  } catch (e) { btn.disabled = false; toast(errText(e), true); }
}
