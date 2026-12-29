// 한 업무와 그 업무를 부르는 규칙에서 이어받을 값과 직접 고른 값을 구별한다.
import { el } from '@lively/ui';
import { handGroups, handUsed } from './access-model.js';
import { lab, sel } from './atoms.js';
import { RUN_MODELS, RUN_EFFORTS, withNow, type SpecLike, type WorkOptions } from './model.js';

type Scope = '업무' | '호출';
export interface Preview { values?: WorkOptions }

/** 미리보기에서 실제로 계산한 값만 표시한다. 권한이나 최종 도구의 수를 여기서 추정하지 않는다. */
export function executionSummary(info?: Preview | null): string {
  const v = info?.values;
  if (!v) return '';
  return [v.model, RUN_EFFORTS.find(x => x.value && x.value === v.effort)?.label,
    v.readOnly && '읽기 전용', v.completion && '완료 기준 · ' + v.completion].filter(Boolean).join(' · ');
}

export function workOptions(scope: Scope, before: WorkOptions = {}, spec: SpecLike = {}) {
  const duty = scope === '업무';
  const withDefault = (values: typeof RUN_MODELS, value?: string) =>
    withNow(values, value ?? '').map(x => x.value ? x : { value: '', label: '기본값' });
  const model = sel(withDefault(RUN_MODELS, before.model), before.model ?? '', '업무 모델');
  const effort = sel(withDefault(RUN_EFFORTS, before.effort), before.effort ?? '', '추론 강도');
  const completion = el('textarea', { class: 'ag-why', rows: '2', 'aria-label': '완료 기준', maxlength: '500' },
    before.completion ?? '') as HTMLTextAreaElement;
  const readonly = el('input', { type: 'checkbox', class: 'ag-sw', 'aria-label': scope + ' 읽기 전용' }) as HTMLInputElement;
  readonly.checked = before.readOnly === true;
  const mode = sel([{ value: 'default', label: '기본값' }, { value: 'pick', label: '도구 선택' }],
    before.tools === undefined ? 'default' : 'pick', scope + ' 도구');
  const selection = new Set(before.tools ?? []);
  const picks = el('div', { class: 'ag-work-picks' }) as HTMLElement;
  function draw(): void {
    picks.hidden = mode.value !== 'pick';
    if (picks.hidden || picks.childElementCount) return;
    const seen = new Set<string>();
    const list = el('div', { class: 'ag-tools' }) as HTMLElement;
    for (const group of handGroups(spec, spec.like_member === true)) {
      for (const row of group.rows) {
        if (seen.has(row.name) || !handUsed(row, spec) || row.fixed) continue;
        seen.add(row.name);
        const checkbox = el('input', { type: 'checkbox', 'aria-label': row.name }) as HTMLInputElement;
        checkbox.checked = selection.has(row.name);
        checkbox.oninput = () => { if (checkbox.checked) selection.add(row.name); else selection.delete(row.name); };
        list.append(el('label', { class: 'ag-tool' }, checkbox, el('span', {}, row.title, el('small', {}, row.name))));
      }
    }
    picks.append(el('small', { class: 'ag-rt-s' }, seen.size
      ? '고른 도구와 필수 도구만 사용합니다.' : '지금 선택할 수 있는 도구가 없습니다.'), list);
  }
  mode.onchange = draw;
  draw();
  const fields = el('fieldset', { class: 'ag-trigger-form ag-rts' },
    el('div', { class: 'ag-f-row' }, duty ? lab('모델', model) : lab('도구', mode),
      duty ? lab('추론 강도', effort) : null, lab('읽기 전용', readonly)),
    duty ? lab('완료 기준', completion) : null, duty ? lab('도구', mode) : null, picks) as HTMLFieldSetElement;
  const view = el('details', { class: 'ag-asset-g ag-work-options' }, el('summary', {}, '고급 실행 옵션'), fields) as HTMLElement;
  const changes = (): { execution?: WorkOptions | null } => {
    // 화면에 없는 자산 · 목표 · 응답 방식과 아직 목록에 없는 기존 선택도 그대로 보낸다.
    const next = { ...before };
    if (duty) {
      if (model.value) next.model = model.value; else delete next.model;
      if (effort.value) next.effort = effort.value; else delete next.effort;
      if (completion.value.trim()) next.completion = completion.value.trim(); else delete next.completion;
    }
    if (readonly.checked) next.readOnly = true; else delete next.readOnly;
    if (mode.value === 'default') delete next.tools;
    else if (!before.tools || before.tools.length !== selection.size || !before.tools.every(n => selection.has(n))) next.tools = [...selection];
    if (JSON.stringify(next) === JSON.stringify(before)) return {};
    return { execution: duty && !Object.keys(next).length ? null : next };
  };
  return { view, fields, changes };
}
