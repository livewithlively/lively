// 전체 설정의 기존 검색어와 주소는 유지한다. 편집은 각 앱에서만 한다.
import { el } from '../core.js';
import type { InjectionMoment } from '../admin-injection.js';
import { openRunSettings } from '../run-settings.js';
import { button, group, row } from '../settings-ui.js';

export function injectionShortcuts(close: () => void): HTMLElement {
  const link = (name: string, page: InjectionMoment) =>
    row(name, null, button('열기', () => {
      close();
      location.hash = '#/context/deliver/' + page + '?from=settings';
    }, '', { label: name + ' 열기' }));
  return el('div', {},
    group('에이전트', null, row('공통·목적별 실행 안내문', null,
      button('열기', openRunSettings, '', { label: '공통·목적별 실행 안내문 열기' }))),
    group('컴퍼니 브레인', null,
      link('세션 시작', 'start'), link('작업 중', 'work'), link('응답을 마칠 때', 'stop'),
      link('키트 자동 업데이트', 'kit'), link('기타 이벤트', 'events'))) as HTMLElement;
}
