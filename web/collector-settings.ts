// 브레인의 직접 만든 수집기와 가져오기에서 연결한 수집기가 같은 주기 · 종류 · 기간 값을 표현한다.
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

/** 앱이 고르게 하는 종류. id 는 수집기 설정의 키이고, dflt 는 저장한 값이 없을 때의 값이다(커넥터 기본값과 같다. 비면 'on'). */
export interface CollectKind { id: string; label: string; dflt?: 'on' | 'off' }
export const COLLECT_KINDS: Readonly<Record<string, { always: string; opts: readonly CollectKind[] }>> = {
  github: { always: '이슈 대화', opts: [{ id: 'include_prs', label: 'PR 리뷰 대화' }, { id: 'include_releases', label: '릴리스 노트' }] },
  gitlab: { always: '이슈 대화', opts: [{ id: 'include_mrs', label: 'MR 리뷰 대화' }, { id: 'include_releases', label: '릴리스 노트' }] },
  linear: { always: '이슈·댓글', opts: [{ id: 'include_documents', label: 'Linear 문서' }] },
  zotero: { always: '서지·초록·손으로 단 태그', opts: [
    { id: 'include_annotations', label: '하이라이트·코멘트' }, { id: 'include_notes', label: '노트' },
    { id: 'include_fulltext', label: '본문 색인', dflt: 'off' }, { id: 'include_auto_tags', label: '자동 태그', dflt: 'off' }] },
};
export const kindOn = (kind: CollectKind, config?: Record<string, unknown> | null): boolean => String(config?.[kind.id] || kind.dflt || 'on') !== 'off';

/** «언제부터»의 눈금. 저장하는 값은 날짜(YYYY-MM-DD)이고 «전부»는 빈 값이다. */
export const SINCE_OPTS = [{ id: '30', label: '최근 30일' }, { id: '90', label: '90일' }, { id: '365', label: '1년' }, { id: '', label: '전부' }];
export function sinceValue(id: string): string {
  return id ? new Date(Date.now() - Number(id) * 86400000).toISOString().slice(0, 10) : '';
}
