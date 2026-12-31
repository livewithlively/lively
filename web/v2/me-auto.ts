// 전체 설정의 기존 검색어와 주소는 유지한다. 편집은 각 앱에서만 한다.
import { el, featureOn } from '../core.js';
import type { InjectionMoment } from '../admin-injection.js';
import { openRunSettings } from '../run-settings.js';
import { button, group, row } from '../settings-ui.js';

export function injectionShortcuts(close: () => void): HTMLElement {
  const open = (name: string, href: string) =>
    row(name, null, button('열기', () => { close(); location.hash = href; }, '', { label: name + ' 열기' }));
  const link = (name: string, page: InjectionMoment) => open(name, '#/context/deliver/' + page + '?from=settings');
  return el('div', {},
    //  에이전트를 끈 워크스페이스에는 공통 설정 화면이 없어 편집 창을 바로 연다.
    group('에이전트', null, featureOn('agent_record') ? open('실행 안내문', '#/agents?tab=defaults&from=settings')
      : row('실행 안내문', null, button('열기', openRunSettings, '', { label: '실행 안내문 열기' }))),
    group('컴퍼니 브레인', null,
      link('세션 시작', 'start'), link('작업 중', 'work'), link('응답을 마칠 때', 'stop'),
      open('지식 소환', '#/context/recall?from=settings'), link('기타 이벤트', 'events'))) as HTMLElement;
}
