// old-records.ts — 더 만들지 않는 기록. 믿음과 원칙은 에이전트의 기억으로 모았다(#6933). 남아 있는 것만 보여 주고, 웍스 공통 원칙은 관리자가 내린다.
import { api } from '@lively/shell';
import { el, replaceKids, toast } from '@lively/ui';
import { dot, empty, errText, head, tile } from './atoms.js';
import { button, panel } from './memory.js';
import { dayLabel } from './model.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;   // 읽기 응답 — 꼴은 서버(v6/record/tools-read)가 정한다

const group = (title: string, rows: HTMLElement[]): HTMLElement | null =>
  rows.length ? el('section', { class: 'ag-sec' }, el('h4', {}, title), el('div', { class: 'ag-list cols' }, rows)) : null;

/** 에이전트의 옛 믿음과 원칙. 하나도 없으면 그리지 않는다. 믿음을 누르면 근거와 앞 판이 열린다. */
export function oldRecords(o: J, openB: (id: number) => void, opened: boolean): HTMLElement | null {
  const beliefs: J[] = o.beliefs ?? [], principles: J[] = o.principles ?? [];
  if (!beliefs.length && !principles.length) return null;
  const box = panel('옛 기록', async (host) => replaceKids(host,
    group('믿음', beliefs.map((b) => el('button', { class: 'ag-li', type: 'button', onclick: () => openB(b.id) },
      dot((b.history ?? []).some((h: J) => h.closed_as === 'refuted') ? 'watch' : 'live'),
      el('span', {}, el('strong', {}, b.current ? (b.current.state === 'unknown' ? '모름' : b.current.claim) : b.question),
        el('small', {}, `${b.question}${(b.history ?? []).length ? ` · ${b.history.length}번 고침` : ''}`))))),
    group('원칙', principles.map((p) => el('div', { class: 'ag-li' }, dot(p.status === 'active' && p.held !== false ? 'live' : 'off'),
      el('span', {}, el('span', { class: 'ag-memory-text' }, p.statement), el('small', {}, [p.company ? '웍스 공통' : '', p.status !== 'active' ? `${dayLabel(p.until)}에 내림` : p.held === false ? '고정 해제' : '',
        (p.cases ?? []).length ? `결정 ${p.cases.length}건에서 나옴` : p.rationale_md].filter(Boolean).join(' · '))))))));
  if (opened) (box.querySelector('.ag-btn') as HTMLElement | null)?.click();
  return box;
}

type Principle = { id: number; statement: string; rationale_md: string | null };

/** 모든 에이전트에게 싣는 웍스 공통 원칙. 남아 있을 때만 보이고, 관리자가 이유를 적어 하나씩 내린다. */
export function companyPrinciples(): HTMLElement {
  const box = tile('w3');
  box.hidden = true;
  const show = (...kids: unknown[]): void => { box.hidden = false; replaceKids(box, head('웍스 공통 원칙', 'note', ''), ...kids); };
  const load = async (): Promise<void> => {
    try {
      const rows: Principle[] = (await api('/api/ui/record/agents', { cache: 'no-store' }))?.company_principles ?? [];
      if (rows.length) show(el('div', { class: 'ag-list' }, rows.map(row)));
      else box.hidden = true;
    } catch { show(empty('불러오지 못했습니다. 화면을 다시 열어 주세요.')); }
  };
  const row = (p: Principle): HTMLElement => {
    const down = button('내리기'), cancel = button('취소'), go = button('원칙 내리기', true), status = el('div', { role: 'status', class: 'ag-mute' });
    const why = el('input', { class: 'ag-in', maxlength: '500', 'aria-label': '내리는 이유', placeholder: '내리는 이유' }) as HTMLInputElement;
    const form = el('div', { class: 'ag-rts', hidden: true }, el('p', { class: 'ag-mute' }, '다음 실행부터 모든 에이전트에게 공통으로 싣지 않습니다. 에이전트의 업무 기억에 따로 있는 글과 지난 이력은 그대로 남습니다.'),
      why, status, el('div', { class: 'ag-duty-actions' }, cancel, go)) as HTMLElement;
    const open = (on: boolean): void => { form.hidden = !on; down.hidden = on; why.value = status.textContent = ''; go.disabled = true; (on ? why : down).focus(); };
    down.onclick = () => open(true);
    cancel.onclick = () => open(false);
    why.oninput = () => { go.disabled = !why.value.trim(); };
    go.onclick = async () => {
      why.disabled = cancel.disabled = go.disabled = true;
      try {
        await api(`/api/ui/record/principles/${p.id}/retire`, { method: 'POST', body: JSON.stringify({ note: why.value.trim() }) });
        toast('웍스 공통 원칙을 내렸습니다.');
        await load();
      } catch (error) {
        const code = (error as { status?: number }).status;
        if (code === 404 || code === 409) { toast('이미 내린 원칙입니다.'); await load(); return; }
        status.textContent = code === 403 ? '원칙을 내릴 권한이 없습니다.' : '원칙을 내리지 못했습니다. ' + errText(error);
        why.disabled = cancel.disabled = go.disabled = false;
      }
    };
    return el('div', { class: 'ag-li ag-grant ag-memory-row' }, el('span', {}, el('strong', {}, p.statement), p.rationale_md ? el('small', {}, p.rationale_md) : null), down, form);
  };
  void load();
  return box;
}
