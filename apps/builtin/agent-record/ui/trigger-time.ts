import { el } from '@lively/ui';
import { lab } from './atoms.js';

type Window = { start?: string; end?: string };
export interface TriggerTiming {
  description?: string | null;
  active_window?: Window | null;
  exceptions?: string[] | null;
  debounce_seconds?: number | null;
  queue_timeout_sec?: number;
}

function timestamp(label: string, original?: string) {
  const value = original && new Date(original);
  const local = value && Number.isFinite(value.getTime()) ? new Date(value.getTime() - value.getTimezoneOffset() * 60000).toISOString().slice(0, -1) : '';
  const field = el('input', { class: 'ag-in', type: 'datetime-local', step: 'any', value: local,
    'aria-label': label }) as HTMLInputElement;
  const initial = field.value;
  // 브라우저는 끝의 0초를 생략하고 서머타임 종료 시 같은 시각을 두 번 쓴다. 그대로면 서버가 준 값을 사용한다.
  const read = () => initial === field.value ? original : field.value ? new Date(field.value).toISOString() : undefined;
  return { field, read };
}

function calendarDay(text: string) {
  if (!/^\d{4}-\d\d-\d\d$/.test(text)) return false;
  const d = new Date(text + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === text;
}

export function triggerTiming(before?: TriggerTiming) {
  const description = el('textarea', { class: 'ag-in', rows: 2, maxlength: 500, 'aria-label': '호출 설명' },
    before?.description || '') as HTMLTextAreaElement;
  const start = timestamp('호출 시작 시각', before?.active_window?.start);
  const end = timestamp('호출 종료 시각', before?.active_window?.end);
  const exceptions = el('input', { class: 'ag-in', type: 'text', value: before?.exceptions?.join(', ') || '',
    placeholder: '2027-01-01, 2027-02-06', 'aria-label': '실행 제외일' }) as HTMLInputElement;
  const max = Math.min(3600, (before?.queue_timeout_sec ?? 86400) - 1);
  const hold = el('input', { class: 'ag-in', type: 'number', min: 1, max, value: before?.debounce_seconds ?? '',
    'aria-label': '같은 사건을 모을 시간' }) as HTMLInputElement;
  const wait = lab('같은 사건을 모을 시간(초)', hold, '보낸 사람과 내용이 같으면 마지막 사건만 실행합니다.');
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const view = el('details', { class: 'ag-chain' }, el('summary', {}, '설명과 호출 기간'),
    el('div', { class: 'ag-rts' }, lab('호출 설명', description),
      el('div', { class: 'ag-f-row' }, lab('시작 시각 (' + zone + ')', start.field), lab('종료 시각 (' + zone + ')', end.field)),
      lab('실행 제외일 (웍스 시간대)', exceptions), wait));
  const eventOnly = (event: boolean) => { wait.hidden = hold.disabled = !event; };
  let reason = '';
  const invalid = (message: string) => { reason = message; return null; };
  const read = (depends: boolean): TriggerTiming | null => {
    reason = '';
    const text = description.value.trim();
    if (text.length > 500) return invalid('호출 설명은 500자까지 입력하세요.');
    if ([start.field, end.field].some(field => !field.validity.valid || (field.value && !Number.isFinite(Date.parse(field.value))))) return invalid('시작 시각과 종료 시각을 확인하세요.');
    const from = start.read(), until = end.read();
    if (from && until && Date.parse(from) >= Date.parse(until)) return invalid('종료 시각은 시작 시각보다 늦어야 합니다.');
    const days = exceptions.value.split(/[,\s]+/).filter(Boolean);
    if (days.length > 100) return invalid('실행 제외일은 100일까지 입력하세요.');
    if (days.some(day => !calendarDay(day))) return invalid('실행 제외일의 날짜를 확인하세요. 예를 들어 2027-01-01처럼 입력합니다.');
    if (new Set(days).size !== days.length) return invalid('실행 제외일에 중복된 날짜가 있습니다.');
    if (!hold.disabled && !hold.validity.valid) return invalid('같은 사건을 모을 시간은 1초에서 ' + max + '초 사이로 입력하세요.');
    const seconds = !hold.disabled && hold.value ? Number(hold.value) : null;
    if (seconds && depends) return invalid('선행 업무와 같은 사건을 모을 시간 중 하나만 지정하세요.');
    const result: TriggerTiming = {};
    if (text !== (before?.description ?? '')) result.description = text || null;
    if (from !== before?.active_window?.start || until !== before?.active_window?.end)
      result.active_window = from || until ? { ...(from ? { start: from } : {}), ...(until ? { end: until } : {}) } : null;
    if (days.join() !== (before?.exceptions || []).join()) result.exceptions = days.length ? days : null;
    if (seconds !== (before?.debounce_seconds ?? null)) result.debounce_seconds = seconds;
    return result;
  };
  return { view, read, eventOnly, reason: () => reason };
}
