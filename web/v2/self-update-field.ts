// v2/self-update-field.ts: 라이블리 자동 업데이트 스위치 한 줄.
//  [AI 주입 문구] 발치 → [계정 · 보안](원준 2026-09-28) → [전체 설정 / 일반](#6702, 원준 2026-12-23)으로 옮겨 왔다.
//  값은 **워크스페이스 전체** 설정이다(org_runtime_config.hooks.self_update). 한 사람이 끄면 팀 전체가 꺼진다.
//   정본은 [AI 주입 문구]와 같은 행이다(사본 없음). 고치는 것은 관리자만(서버도 같다). 구성원은 지금 값을 본다.
import { api, el } from '../core.js';
import { failed, group, row, toggle } from '../settings-ui.js';

export function selfUpdateField(): HTMLElement {
  const host = el('div') as HTMLElement;
  const draw = (hooks: Record<string, unknown> | null, canEdit: boolean): void => {
    host.replaceChildren(group('', null, row('라이블리 자동 업데이트', { help: '새 버전이 나오면 다음 AI 세션부터 새 버전을 씁니다. 모든 구성원에게 적용됩니다.' },
      toggle(!!hooks && hooks.self_update !== false, async (on) => {
        const next = { ...hooks, self_update: on };
        await api('/api/ui/org/runtime-config', { method: 'POST', body: JSON.stringify({ hooks: next }) });
        hooks = next;
      }, { disabled: !canEdit }))) as HTMLElement);
  };
  const load = (): void => {
    draw(null, false);   // 값을 받기 전에는 잠근다. 받지 못한 값을 다시 보내면 다른 스위치가 기본값으로 돌아간다
    void api('/api/ui/org').then((data: any) => {
      const rc = data?.runtimeConfig || data?.injectionConfig;
      draw(rc?.hooks || {}, !!data?.runtimeConfig);
    }).catch((e: unknown) => host.replaceChildren(failed(e, '자동 업데이트 설정을 불러오지 못했습니다', load)));
  };
  load();
  return host;
}
