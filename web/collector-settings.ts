// 브레인의 직접 만든 수집기와 가져오기에서 연결한 수집기가 같은 주기 값을 표현한다.
import { el } from './core.js';

const memberPeriods = [600, 1800, 3600, 10800, 86400];
export function intervalName(seconds: number): string {
  if (seconds === 86400) return '하루 한 번';
  if (seconds % 3600 === 0) return seconds / 3600 + '시간';
  return seconds % 60 === 0 ? seconds / 60 + '분' : seconds + '초';
}

export function collectorPeriod(seconds: number, onChange?: (seconds: number) => void): HTMLSelectElement {
  const intervals = onChange ? memberPeriods : [300, ...memberPeriods, 21600].sort((a, b) => a - b);
  const time = Number(seconds);
  const options = intervals.includes(time) ? intervals : [...intervals, time].sort((a, b) => a - b);
  const field: HTMLSelectElement = el('select', { class: 'cxc-in', 'aria-label': '수집 주기' },
    options.map(t => el('option', { value: String(t), text: intervalName(t) })));
  field.value = String(time);
  if (onChange) field.addEventListener('change', () => onChange(Number(field.value)));
  return field;
}

/** 서비스에 여러 계정이 연결되어 있을 수 있다. 식별자를 모르면 사람이 목록에서 고른다. */
export function collectorSettingsHref(service?: string, id?: number | null): string {
  const route = '#/context/sources';
  if (id && Number.isSafeInteger(id) && id > 0) return route + '?collector=' + id;
  return service ? route + '?service=' + encodeURIComponent(service) : route;
}
