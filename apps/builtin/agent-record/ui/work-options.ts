// 한 업무와 그 업무를 부르는 규칙에서 이어받을 값과 직접 고른 값을 구별한다.
import { el } from '@lively/ui';
import { handGroups, handUsed } from './access-model.js';
import { lab, sel, who } from './atoms.js';
import { workLimits } from './work-limits.js';
import { RUN_MODELS, RUN_EFFORTS, distinctAppTitles, withNow, type SpecLike, type WorkApp, type WorkOptions } from './model.js';

type Scope = '업무' | '호출';
export interface Preview { values?: WorkOptions }
export interface WorkManagement { independent: boolean; requested_by: string | null }

export function managementLine(info?: WorkManagement): HTMLElement | null {
  const text = [info?.independent && '독립 실행', info?.requested_by && '변경 요청자 · ' + who(info.requested_by)]
    .filter(Boolean).join(' · ');
  return text ? el('small', { class: 'ag-rt-s', text }) : null;
}

// 미리보기에서 추가 승인이 필요한 경우에는 같은 변경을 곧바로 저장할 수 있다고 표시하지 않는다.
export function workApproval(allowed: boolean) {
  let reviewed: string | undefined;
  return {
    direct: (patch: unknown) => allowed && reviewed !== JSON.stringify(patch),
    decided(patch: unknown, decision: 'apply' | 'review') {
      reviewed = decision === 'review' ? JSON.stringify(patch) : undefined;
    },
  };
}

/** 미리보기에서 실제로 계산한 값만 표시한다. 권한이나 최종 도구의 수를 여기서 추정하지 않는다. */
export function executionSummary(info?: Preview | null): string {
  const v = info?.values;
  if (!v) return '';
  return [v.model, RUN_EFFORTS.find(x => x.value && x.value === v.effort)?.label,
    v.readOnly && '읽기 전용', v.groupBy === 'request' ? '요청별' : v.groupBy === 'duty' ? '업무별' : '',
    v.resultTarget === 'record' ? '실행 이력' : v.resultTarget === 'sponsor' ? '책임자에게 이력 알림' : '',
    v.node === 'workspace' ? '웍스' : v.node?.startsWith('node:') ? '컴퓨터 ' + v.node.slice(5) : '',
    v.resources?.memoryMb ? '메모리 ' + v.resources.memoryMb + 'MB' : '',
    v.timeoutSec ? '시간 상한 ' + v.timeoutSec + '초' : '',
    v.completion && '완료 기준 · ' + v.completion].filter(Boolean).join(' · ');
}

export function workOptions(scope: Scope, before: WorkOptions = {}, spec: SpecLike = {}, apps?: WorkApp[],
  inherited: () => WorkOptions | undefined = () => undefined) {
  const duty = scope === '업무';
  const withDefault = (values: typeof RUN_MODELS, value?: string) =>
    withNow(values, value ?? '').map(x => x.value ? x : { value: '', label: '기본값' });
  const model = sel(withDefault(RUN_MODELS, before.model), before.model ?? '', '업무 모델');
  const effort = sel(withDefault(RUN_EFFORTS, before.effort), before.effort ?? '', '추론 강도');
  const completion = el('textarea', { class: 'ag-why', rows: '2', 'aria-label': '완료 기준', maxlength: '500' },
    before.completion ?? '') as HTMLTextAreaElement;
  const readonly = el('input', { type: 'checkbox', class: 'ag-sw', 'aria-label': scope + ' 읽기 전용' }) as HTMLInputElement;
  readonly.checked = before.readOnly === true;
  const limits = workLimits(scope, before, spec, inherited, readonly);
  const mode = sel([{ value: 'default', label: '기본값' }, { value: 'pick', label: '도구 선택' }],
    before.tools === undefined ? 'default' : 'pick', scope + ' 도구');
  const selection = new Set(before.tools ?? []);
  const picks = el('div', { class: 'ag-work-picks' }) as HTMLElement;
  const appMode = sel([{ value: 'default', label: '기본값' }, { value: 'pick', label: '앱 선택' }],
    before.apps === undefined ? 'default' : 'pick', scope + ' 설치 앱');
  const appSelection = new Set(before.apps ?? []);
  const appPicks = el('div', { class: 'ag-work-picks' }) as HTMLElement;
  const namedApps = distinctAppTitles(apps ?? []);
  const appTools = new Map(namedApps.flatMap(app => app.tools.map(tool => [tool.name, app.id] as const)));
  const visibleApps = () => {
    const allowed = inherited()?.apps;
    return namedApps.filter(app => !allowed || allowed.includes(app.id));
  };
  const selectedApp = (id: string) => appMode.value === 'default' || appSelection.has(id);
  // 빈 목록을 직접 고르면 나중에 새로 허용한 앱도 이 업무에서는 쓰지 않는다.
  const appAvailable = apps !== undefined;
  let appChanged = false, dutyChanged = false;
  const option = (key: string, title: string, sub: string, write = false): HTMLElement => {
    const box = el('input', { type: 'checkbox', 'aria-label': key }) as HTMLInputElement;
    box.checked = selection.has(key);
    // 이전에 고른 쓰기 도구는 읽기 전용일 때에도 사용자가 직접 제외할 수 있다.
    const blocked = write && (readonly.checked || !!inherited()?.readOnly);
    box.disabled = blocked && !box.checked;
    box.oninput = () => {
      if (box.checked) selection.add(key); else selection.delete(key);
      box.disabled = blocked && !box.checked;
    };
    return el('label', { class: 'ag-tool' }, box,
      el('span', {}, title, el('small', {}, sub + (blocked ? ' · 읽기 전용에서 제외' : ''))));
  };
  function drawApps(): void {
    appPicks.hidden = appMode.value !== 'pick';
    if (appPicks.hidden) return;
    const visible = visibleApps();
    const list = el('div', { class: 'ag-tools' });
    for (const app of visible) {
      const key = scope + ' 앱 · ' + app.title;
      const box = el('input', { type: 'checkbox', 'aria-label': key }) as HTMLInputElement;
      box.checked = appSelection.has(app.id);
      box.oninput = () => {
        appChanged = true;
        if (box.checked) appSelection.add(app.id); else appSelection.delete(app.id);
        draw();
      };
      list.append(el('label', { class: 'ag-tool' }, box, el('span', {}, app.title)));
    }
    appPicks.replaceChildren(visible.length ? list : el('small', { class: 'ag-rt-s' }, '선택할 수 있는 앱이 없습니다.'));
  }
  function draw(): void {
    picks.hidden = mode.value !== 'pick';
    picks.replaceChildren();
    if (picks.hidden) return;
    const seen = new Set<string>();
    const list = el('div', { class: 'ag-tools' }) as HTMLElement;
    const allowed = inherited()?.tools;
    for (const group of handGroups(spec, spec.like_member === true)) {
      for (const row of group.rows) {
        if (seen.has(row.name) || !handUsed(row, spec) || row.fixed || appTools.has(row.name)
          || (allowed && !allowed.includes(row.name))) continue;
        seen.add(row.name);
        list.append(option(row.name, row.title, row.name));
      }
    }
    for (const app of visibleApps()) {
      if (!selectedApp(app.id)) continue;
      for (const tool of app.tools) {
        if (seen.has(tool.name) || (allowed && !allowed.includes(tool.name))) continue;
        seen.add(tool.name);
        list.append(option(tool.name, tool.title || tool.name,
          [app.title, tool.name, tool.write ? '쓰기' : '읽기'].join(' · '), tool.write));
      }
    }
    picks.append(el('small', { class: 'ag-rt-s' }, seen.size
      ? '고른 도구와 필수 도구만 사용합니다.' : '지금 선택할 수 있는 도구가 없습니다.'), list);
  }
  mode.onchange = draw;
  readonly.onchange = draw;
  const refresh = (): void => { drawApps(); draw(); };
  appMode.onchange = () => { appChanged = true; refresh(); };
  refresh();
  const fields = el('fieldset', { class: 'ag-trigger-form ag-rts' },
    el('div', { class: 'ag-f-row' }, duty ? lab('모델', model) : lab('도구', mode),
      duty ? lab('추론 강도', effort) : null, lab('읽기 전용', readonly)),
    limits.view, duty ? lab('완료 기준', completion) : null,
    appAvailable ? lab('설치 앱', appMode) : null, appAvailable ? appPicks : null,
    duty ? lab('도구', mode) : null, picks) as HTMLFieldSetElement;
  const view = el('details', { class: 'ag-asset-g ag-work-options' }, el('summary', {}, '고급 실행 옵션'), fields) as HTMLElement;
  const changes = (): { execution?: WorkOptions | null } => {
    // 화면에 없는 자산 · 목표 · 응답 방식과 아직 목록에 없는 기존 선택도 그대로 보낸다.
    const next = { ...before };
    limits.apply(next);
    if (duty) {
      if (model.value) next.model = model.value; else delete next.model;
      if (effort.value) next.effort = effort.value; else delete next.effort;
      if (completion.value.trim()) next.completion = completion.value.trim(); else delete next.completion;
    }
    if (readonly.checked) next.readOnly = true; else delete next.readOnly;
    // 앱과 업무를 그대로 두고 다른 항목만 고치면 예전 서버가 보관한 선택도 유지한다.
    const appScopeChanged = appChanged || dutyChanged;
    const visible = new Set(visibleApps().map(app => app.id));
    if (appAvailable && appScopeChanged) {
      if (appMode.value === 'default') delete next.apps;
      else next.apps = [...appSelection].filter(id => visible.has(id));
    }
    if (mode.value === 'default') delete next.tools;
    else {
      const allowed = inherited()?.tools;
      const tools = [...selection].filter(key => {
        // 같은 업무에 저장돼 있던 이름만 보존한다. 다른 업무에서 새로 고른 도구는 현재의 두 범위를 모두 지켜야 한다.
        const saved = !dutyChanged && before.tools?.includes(key);
        if (!saved && allowed && !allowed.includes(key)) return false;
        if (saved && !appChanged) return true;
        const owner = appTools.get(key);
        return !owner || (visible.has(owner) && selectedApp(owner));
      });
      if (!before.tools || before.tools.length !== tools.length || !before.tools.every(n => tools.includes(n))) next.tools = tools;
    }
    if (JSON.stringify(next) === JSON.stringify(before)) return {};
    return { execution: duty && !Object.keys(next).length ? null : next };
  };
  return { view, fields, changes, valid: limits.valid, changeDuty: (changed: boolean) => { dutyChanged = changed; refresh(); } };
}
