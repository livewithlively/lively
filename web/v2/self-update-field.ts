// v2/self-update-field.ts: 라이블리 자동 업데이트 스위치 한 줄.
//  [AI 주입 문구] 발치 → [계정 · 보안](원준 2026-09-28) → [전체 설정 / 일반](#6702, 원준 2026-12-23)으로 옮겨 왔다.
//  값은 **워크스페이스 전체** 설정이다(org_runtime_config.hooks.self_update). 한 사람이 끄면 팀 전체가 꺼지므로 그 사실을 표지로 말한다.
//   정본은 [AI 주입 문구]와 같은 행이다(사본 없음).
import { api, el, toast } from '../core.js';

export function selfUpdateField(): HTMLElement {
  const b = el('button', { class: 'v2a-sw', type: 'button', 'aria-label': '켜짐', disabled: true }) as HTMLButtonElement;
  let hooks: any = {};
  void api('/api/ui/org').then((data: any) => {
    hooks = (data && data.runtimeConfig && data.runtimeConfig.hooks) || {};
    const on = hooks.self_update !== false;
    b.classList.toggle('off', !on); b.setAttribute('aria-label', on ? '켜짐' : '꺼짐'); b.disabled = false;
  }).catch(() => { b.title = '설정을 불러오지 못했습니다'; });
  b.addEventListener('click', async () => {
    const next = b.classList.contains('off');
    b.disabled = true;
    try {
      await api('/api/ui/org/runtime-config', { method: 'POST', body: JSON.stringify({ hooks: { ...hooks, self_update: next } }) });
      hooks = { ...hooks, self_update: next };
      b.classList.toggle('off', !next); b.setAttribute('aria-label', next ? '켜짐' : '꺼짐');
      toast(next ? '라이블리 자동 업데이트를 켰습니다.' : '라이블리 자동 업데이트를 껐습니다.');
    } catch (e: any) { toast((e && e.message) || '저장하지 못했습니다', true); }
    b.disabled = false;
  });
  return el('div', { class: 'field' },
    el('label', { class: 'field-label' }, '라이블리 자동 업데이트', el('span', { class: 'v2me-scope', text: '워크스페이스 전체 적용' })),
    el('div', { class: 'v2me-swr' },
      el('span', { class: 'v2me-swr-t' },
        el('span', { class: 'v2me-swr-l', text: '자동으로 최신 버전 사용' }),
        el('span', { class: 'v2me-swr-d', text: '라이블리의 새 버전을 확인하고, 다음 AI 세션부터 새 버전을 사용합니다.' })),
      b));
}
