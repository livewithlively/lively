import { el } from '@lively/ui';
import { lab, sel } from './atoms.js';

export interface Chain {
  depends_on?: string | null;
  mapping?: Record<string, string> | null;
  dedupe_fields?: string[] | null;
  dedupe_seconds?: number | null;
  max_depth?: number;
  priority?: number;
}

const validKey = (key: string) => /^[a-z][a-z0-9_-]{0,63}$/.test(key) && !['constructor', 'prototype', '__proto__'].includes(key);
const field = (name: string, value: string) =>
  el('input', { class: 'ag-in', type: 'text', value, 'aria-label': name }) as HTMLInputElement;
const number = (name: string, value: number | null, min: number, max: number, required = true) =>
  el('input', { class: 'ag-in', type: 'number', value: value === null ? '' : String(value), min, max,
    required, 'aria-label': name }) as HTMLInputElement;
const button = (label: string) =>
  el('button', { class: 'ag-btn', type: 'button', text: label }) as HTMLButtonElement;

export function chainOptions(before: Chain | undefined, tasks: Array<{ key: string; title: string }>, duty: HTMLSelectElement,
  changed: () => void) {
  const choices = [{ value: '', label: '선행 업무 없음' }, ...tasks.map(task => ({ value: task.key, label: task.title }))];
  if (before?.depends_on && !tasks.some(t => t.key === before.depends_on))
    choices.push({ value: before.depends_on, label: '이전 업무를 확인할 수 없습니다.' });
  const depends = sel(choices, before?.depends_on || '', '선행 업무');
  const depth = number('최대 연쇄 단계', before?.max_depth ?? 8, 1, 8);
  const priority = number('호출 우선순위', before?.priority ?? 0, -10, 10);
  const changeDuty = () => {
    for (const option of depends.options) option.disabled = !!option.value && option.value === duty.value;
  };
  changeDuty();
  duty.addEventListener('change', changeDuty);
  const dedupe = field('중복 기준 항목', before?.dedupe_fields?.join(', ') || '');
  dedupe.placeholder = '쉼표로 구분해 입력하세요.';
  const seconds = number('중복 확인 시간', before?.dedupe_seconds ?? null, 1, 604800, false);
  const pass = sel([
    { value: 'all', label: '모두 전달' }, { value: 'pick', label: '직접 연결' }, { value: 'none', label: '전달 안 함' },
  ], before?.mapping == null ? 'all' : Object.keys(before.mapping).length ? 'pick' : 'none', '전달할 항목');
  const add = button('연결 추가');
  const rows = new Set<{ target: HTMLInputElement; original: HTMLInputElement }>();
  const list = el('div', { class: 'ag-rts' });
  const put = (to: string, from: string) => {
    const record = { target: field('받을 항목', to), original: field('원본 항목', from) };
    const remove = button('연결 지우기');
    const line = el('div', { class: 'ag-f-row' }, lab('원본 항목', record.original), lab('받을 항목', record.target), remove);
    rows.add(record);
    list.append(line);
    add.disabled = rows.size >= 32;
    remove.onclick = () => {
      rows.delete(record);
      line.remove();
      add.disabled = false;
      changed();
    };
  };
  for (const [to, from] of Object.entries(before?.mapping || {})) put(to, from);
  add.onclick = () => { put('', ''); changed(); };
  const mapping = el('div', {}, list, add);
  mapping.hidden = pass.value !== 'pick';
  pass.onchange = () => { mapping.hidden = pass.value !== 'pick'; };

  const summary = el('summary', {}, '업무 연결과 중복 처리');
  const dependency = lab('선행 업무', depends);
  const duplicates = el('div', { class: 'ag-f-row' }, lab('중복 기준 항목', dedupe), lab('중복 확인 시간(초)', seconds));
  const view = el('details', { class: 'ag-chain' }, summary,
    el('div', { class: 'ag-rts' },
      el('div', { class: 'ag-f-row' }, dependency, lab('최대 연쇄 단계', depth), lab('우선순위', priority)),
      duplicates,
      lab('전달할 항목', pass), mapping));
  const eventOnly = (event: boolean) => {
    depends.disabled = dedupe.disabled = seconds.disabled = !event;
    dependency.hidden = duplicates.hidden = !event;
    summary.textContent = event ? '업무 연결과 중복 처리' : '전달할 항목과 우선순위';
  };
  const read = (): Partial<Chain> | null => {
    if (!depth.validity.valid || !priority.validity.valid) return null;
    const preceding = depends.disabled ? '' : depends.value;
    if (preceding && preceding === duty.value) return null;
    const fields = dedupe.disabled ? [] : dedupe.value.split(/[,\s]+/).filter(Boolean);
    const dedupeWindow = seconds.disabled ? '' : seconds.value;
    if (!seconds.disabled && !seconds.validity.valid || !!fields.length !== !!dedupeWindow ||
      fields.some(key => !validKey(key)) || new Set(fields).size !== fields.length) return null;
    const selected: Record<string, string> = {};
    if (pass.value === 'pick') {
      if (!rows.size) return null;
      for (const r of rows) {
        const target = r.target.value.trim(), original = r.original.value.trim();
        if (!validKey(target) || !validKey(original) || Object.hasOwn(selected, target)) return null;
        selected[target] = original;
      }
    }
    const values: Required<Chain> = {
      depends_on: preceding || null, mapping: pass.value === 'all' ? null : selected,
      dedupe_fields: fields.length ? fields : null, dedupe_seconds: dedupeWindow ? Number(dedupeWindow) : null,
      max_depth: Number(depth.value), priority: Number(priority.value),
    };
    // 기본값을 명시하지 않은 이전 규칙을 열었다는 이유만으로 변경 요청을 만들지 않는다.
    const initial = { max_depth: 8, priority: 0, ...before };
    return Object.fromEntries(Object.entries(values).filter(([k, v]) =>
      JSON.stringify(v) !== JSON.stringify(initial[k as keyof Chain] ?? null)));
  };
  return { view, read, eventOnly };
}
