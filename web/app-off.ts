// 앱이나 앱 안의 기능이 꺼져 있을 때 누가 어디서 켜는지 알린다(#6933). 켤 수 있는 사람에게는 앱 속성을 연다.
import { hasScope } from './core.js';
import { josa } from './lib/studio-flow.js';
import { openAppProperties } from './v2/app-properties.js';

/** 예약을 막고 있는 앱(cron_list의 stopped_by). module이면 app 안에서 끈 기능이고 title은 그 기능의 이름이다. */
export interface StoppedBy { app: string; title: string; module?: boolean }

export const whyStopped = (by: StoppedBy): string => josa(by.title, '이') + ' 꺼져 있어 실행하지 않습니다.';

/** 앱 전체는 앱을 켤 권한이 있는 구성원이, 앱 안의 기능은 관리자만 켠다. 서버가 켤 때 보는 권한과 같다. where는 다른 앱의 속성을 가리킬 때 그 이름이다. */
export function turnOn(app: string, module: boolean, where = ''): { how: string; open: (() => void) | null } {
  const can = hasScope(module ? 'admin' : 'memory');
  return { how: (can ? '' : module ? '워크스페이스 관리자가 ' : '‘지식과 메모리’ 권한이 있는 구성원이 ') + (where ? where + '의 ' : '') + '앱 속성에서 켤 수 있습니다.',
    open: can ? () => openAppProperties({ kind: 'installed', id: app }) : null };
}
