import { api, el } from '../core.js';
import { ask, button, group, input, none, notice, row, select, value } from '../settings-ui.js';
import type { Recommendation } from './app-recommendations.js';

export interface Plan {
  duty: string;
  patch: { title: string; task_md: string; cron: string; enabled: boolean };
  triggers?: { trigger: string; revision: number; patch: { name: string; kind: 'event' | 'request'; app: string; duty: string } }[];
}
type Agent = { key: string; name: string };
export interface Signal { kind: 'event' | 'request'; name: string; duty: string; title?: string }
/** 사건의 내부 이름은 보이지 않는다. */
export const signalText = (s: Pick<Signal, 'kind' | 'title'>): string => (s.kind === 'event' ? '앱 사건' : '업무 요청') + (s.title ? ' · ' + s.title : '');

export function suggestedDuties(template: Recommendation, connected: Agent[], signal: AbortSignal, preferred?: string): HTMLElement | null {
  const plans = template.plans?.filter(plan => plan?.duty && plan.patch?.title && plan.patch.task_md &&
    (!plan.triggers || plan.triggers.every(t => t.patch?.app === template.app && t.patch?.duty === plan.duty)));
  if (!plans?.length || !connected.length) return null;
  let busy = false;
  let reviewed: { body: Record<string, unknown>; now: boolean } | undefined;
  const target = select([['', '선택'], ...connected.map(a => [a.key, a.name] as const)],
    connected.some(a => a.key === preferred) ? preferred! : '', reset, { label: '업무를 맡을 에이전트' });
  const plan = select(plans.map((p, i) => [String(i), p.patch.title]), '0', reset, { label: '추천 업무' });
  const reason = input('', reset, { label: '업무 제안 이유', max: 500, full: true });
  const details = el('div', {});
  const info = el('div', { role: 'status' });
  const preview = button('업무 미리보기', () => submit(false));
  const save = button('저장', () => submit(true), 'primary');
  const current = () => plans[Number(plan.value)];
  function update() {
    target.disabled = plan.disabled = reason.disabled = busy;
    preview.disabled = busy || !target.value || !reason.value.trim();
    save.hidden = !reviewed;
    save.disabled = busy || !reviewed || !reason.value.trim();
    save.textContent = reviewed?.now ? '저장' : '승인 요청';
  }
  function reset() {
    if (busy) return;
    reviewed = undefined;
    info.replaceChildren();
    const p = current();
    const tasks = (p.triggers || []).map(({ patch }) => signalText(template.subscriptions?.find(s =>
      s.kind === patch.kind && s.name === patch.name && s.duty === patch.duty) ?? { kind: patch.kind }));
    details.replaceChildren(
      row('할 일', { wide: true }, value(p.patch.task_md)),
      row('일정', null, value(p.patch.cron || '정해진 시간 없음')),
      row('상태', null, value(p.patch.enabled ? '켜짐' : '꺼짐')),
      ...tasks.map(text => row('호출', null, value(text))));
    update();
  }

  async function submit(saving: boolean): Promise<void> {
    if (busy || !target.value || !reason.value.trim() || (saving && !reviewed)) return;
    busy = true;
    update();
    const p = current();
    const base = '/api/ui/record/agents/' + encodeURIComponent(target.value);
    try {
      let body = reviewed?.body;
      if (saving) {
        const ok = await ask({
          title: reviewed?.now ? '추천 업무를 저장할까요?' : '추천 업무의 승인을 요청할까요?',
          body: target.selectedOptions[0].text + '에게 ‘' + p.patch.title + '’ 업무를 맡깁니다. 도구 권한은 그대로 유지됩니다.',
          yes: reviewed?.now ? '저장' : '승인 요청',
        });
        if (!ok || signal.aborted) return;
      } else {
        reviewed = undefined;
        const current = await api(base + '/duties', { cache: 'no-store', signal });
        if (signal.aborted) return;
        if (current.agent !== target.value || !current.revision) throw new Error('업무 조회 오류');
        if (!current.editable) {
          info.replaceChildren(notice('warn', '이 에이전트의 업무를 바꿀 권한이 없습니다.'));
          return;
        }
        body = { duty: p.duty, patch: p.patch, triggers: p.triggers, revision: current.revision,
          reason: reason.value.trim(), apply: current.apply_allowed === true,
          recommendation: { app: template.app, revision: template.revision, template: template.key } };
      }
      if (!body || signal.aborted) return;
      const result = await api(base + (saving ? '/duty' : '/duty/preview'), {
        method: 'POST', body: JSON.stringify(body), signal,
      });
      if (signal.aborted) return;
      if (result.decision === 'unchanged') {
        reviewed = undefined;
        info.replaceChildren(none('이미 같은 업무와 호출 조건이 있습니다.'));
        return;
      }
      if (result.decision !== 'apply' && result.decision !== 'review') throw new Error('업무 응답 오류');
      const now = result.decision === 'apply';
      if (saving) {
        panel.replaceChildren(none(now ? '추천 업무를 저장했습니다.' : '승인을 요청했습니다.'));
        return;
      }
      if (result.revision !== body.revision) {
        info.replaceChildren(notice('warn', '업무가 바뀌었습니다. 미리보기를 다시 확인하세요.'));
        return;
      }
      reviewed = { body: { ...body, apply: now && body.apply }, now };
      info.replaceChildren(notice('', result.reason || (now ? '저장하면 바로 적용됩니다.' : '승인이 필요합니다.')));
    } catch (e) {
      reviewed = undefined;
      if (signal.aborted) return;
      // 서버가 거절한 이유를 그대로 보인다. 그사이 바뀐 것만 다시 열게 한다.
      info.replaceChildren(notice('bad', e?.body?.code === 'stale'
        ? '추천이나 업무가 바뀌었습니다. 앱 속성을 다시 열어 확인하세요.'
        : e?.status === 403 ? '업무를 바꿀 권한이 없습니다.'
        : e?.status === 400 || e?.status === 409 ? e.message || '추천 업무와 호출 조건을 확인하세요.'
        : saving ? '저장 결과를 확인할 수 없습니다. 에이전트에서 업무를 확인하세요.'
        : '업무를 불러오지 못했습니다. 다시 시도하세요.'));
    } finally {
      busy = false;
      update();
    }
  }
  const panel = group('추천 업무', null, row('담당', null, target), row('업무', null, plan), details,
    row('제안 이유(필수)', { wide: true }, reason), info, row('', null, preview, save))!;
  reset();
  return panel;
}
