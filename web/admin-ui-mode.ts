// admin-ui-mode.ts: 구성원의 기본 화면(#1719). 새 화면(v2)이 기본이고 클래식은 고를 때만이다.
//  값의 집: org_runtime_config.ui_mode(팀 기본, 관리자만 저장) · localStorage[lively_ui_mode](이 브라우저, 누구나).
//  둘의 관계는 web/lib/state.ts uiMode() 한 곳이 해석한다(URL ?ui > 로컬 > 팀 기본 > 'v2').
//  #6702(원준 2026-12-24): 팀 기본이 클래식인 곳에서만 보인다. 되돌릴 길을 남기는 것이고, 나머지에서는 아무것도 그리지 않는다.
//   클래식 화면으로 보고 있는 브라우저에는 돌아갈 줄 하나를 남긴다(클래식에는 [나] 창이 없다).
import { api, setUiModeOverride, state, toast, uiMode, uiModeOverride } from './core.js';
import { sectionHead } from './admin-widgets.js';
import { ask, group, row, segment, select } from './settings-ui.js';

const MODES = [['v2', '새 화면'], ['classic', '클래식']] as const;

export function uiModeSection(detail: HTMLElement, data: any): void {
  const rc = data?.runtimeConfig;   // 관리자에게만 온다
  //  서버(uiModeSafe)와 같은 방향으로 접는다. classic 일 때만 classic 이고, 값이 비었으면 새 화면이다.
  const org = (rc ? rc.ui_mode : state.me?.ui_mode) === 'classic' ? 'classic' : 'v2';
  if (org !== 'classic' && uiMode() !== 'classic') { detail.replaceChildren(); return; }

  const save = async (v: string): Promise<boolean> => {
    if (!await ask({ title: '구성원의 기본 화면을 새 화면으로 바꿀까요?', body: '바꾼 뒤에는 이 설정이 사라지고, 클래식을 기본으로 다시 고를 수 없습니다.', yes: '바꾸기' })) return false;
    const r = await api('/api/ui/org/runtime-config', { method: 'POST', body: JSON.stringify({ ui_mode: v }) });
    if (r?.runtimeConfig) data.runtimeConfig = r.runtimeConfig;
    if (state.me) state.me.ui_mode = v;
    toast('구성원이 다음에 새로 열 때부터 새 화면으로 봅니다.');
    uiModeSection(detail, data);
    return true;
  };
  const mine = (v: string): void => {
    setUiModeOverride(v === 'v2' || v === 'classic' ? v : null);
    if (v) location.hash = v === 'v2' ? '#/' : '#/dashboard';
    location.reload();
  };
  detail.replaceChildren(sectionHead('화면', ''), group('', { cls: 'st-x-gen-a' },
    org === 'classic' ? row('구성원의 기본 화면', null, select(MODES, org, save, { disabled: !data?.canEdit || !rc })) : null,
    row('이 브라우저에서 볼 화면', null, segment([['', '기본 화면 따르기'], ...MODES], uiModeOverride() || '', mine))) as HTMLElement);
}
