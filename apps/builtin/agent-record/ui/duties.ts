// 기존 설정의 리듬과 같은 업무를 한 건씩 다룬다. 요청자나 실행 계정은 이 편집기에서 바꾸지 않는다.
import { api } from '@lively/shell';
import { confirmDialog, el, replaceKids, toast } from '@lively/ui';
import { empty, head, lab, meId, sel, tile, who } from './atoms.js';
import { CRON_PRESETS, cronLabel, nextRoutineKey, type Routine, type SpecLike, type WorkApp } from './model.js';
import { executionSummary, workOptions, type Preview } from './work-options.js';

interface DutyList {
  agent: string;
  revision: string;
  duties: Routine[];
  app_tools?: WorkApp[];
  editable: boolean;
  apply_allowed: boolean;
}
interface Result {
  decision: 'apply' | 'review' | 'unchanged';
  reason?: string | null;
  before?: Routine | null;
  after?: Routine | null;
  effective?: Preview | null;
  revision: string;
  change_request_id?: number;
}

const action = (text: string, primary = false): HTMLButtonElement =>
  el('button', { class: 'ag-btn' + (primary ? ' primary' : ''), type: 'button' }, text) as HTMLButtonElement;
const input = (label: string, value: string, type = 'text'): HTMLInputElement =>
  el('input', { class: 'ag-in', type, value, 'aria-label': label }) as HTMLInputElement;

/** 권한이 있는 사람이 직접 열 때만 전체 지시를 가져온다. 주소를 바꾸거나 다른 탭을 다시 그리지 않는다. */
export function dutyManager(agent: string, spec?: SpecLike): HTMLElement {
  const base = '/api/ui/record/agents/' + encodeURIComponent(agent);
  const open = action('열기');
  const body = el('div', { hidden: true }) as HTMLElement;
  const root = tile('w3', head('업무 설정', 'clock', '', open), body);
  let edited = false, busy = false, generation = 0;
  let previous: { id: number; key: string; title: string } | null = null;

  const mayLeave = async (): Promise<boolean> => !edited || await confirmDialog({
    title: '저장하지 않은 변경을 버릴까요?', message: '고친 업무와 변경 이유가 사라집니다.',
    confirmText: '버리기', cancelText: '돌아가기', danger: true,
  });
  const read = async (key?: string): Promise<void> => {
    const seq = ++generation;
    edited = false;
    open.textContent = '닫기';
    open.setAttribute('aria-expanded', 'true');
    body.hidden = false;
    replaceKids(body, empty('업무를 불러오는 중입니다.'));
    try {
      const data: DutyList = await api(base + '/duties', { cache: 'no-store' });
      if (seq !== generation) return;
      if (data?.agent !== agent || typeof data.revision !== 'string' || !Array.isArray(data.duties)) throw new Error('업무 조회 오류');
      show(data, data.duties.find(d => d.key === key) || data.duties[0]);
    } catch (error) {
      if (seq !== generation) return;
      const status = (error as { status?: number })?.status;
      if (status === 403 || status === 401) {
        replaceKids(body, empty(status === 403 ? '업무를 볼 권한이 없습니다.' : '로그인이 만료됐습니다. 다시 로그인하세요.'));
      } else if (status === 404) {
        replaceKids(body, el('a', { class: 'ag-btn', href: '#/agents/' + encodeURIComponent(agent) + '?tab=settings' }, '설정에서 리듬 열기'));
      } else {
        const retry = action('다시 시도');
        retry.onclick = () => { void read(key); };
        replaceKids(body, empty('업무를 불러오지 못했습니다.'), el('div', {}, retry));
      }
    }
  };
  function show(data: DutyList, current?: Routine): void {
    edited = false;
    const editable = data.editable === true;
    if (!current && !editable) { replaceKids(body, empty('등록된 업무가 없습니다.')); return; }
    const choices = data.duties.map(d => ({ value: d.key, label: d.title }));
    if (editable && choices.length < 12) choices.push({ value: '', label: '새 업무' });
    const chosen = sel(choices, current?.key || '', '업무 선택');
    chosen.onchange = async () => {
      const key = chosen.value;
      if (await mayLeave()) show(data, data.duties.find(d => d.key === key));
      else chosen.value = current?.key || '';
    };
    const key = current?.key ?? nextRoutineKey(data.duties.map(d => d.key));
    const title = input('업무 이름', current?.title || '');
    title.maxLength = 60;
    const task = el('textarea', { class: 'ag-why', rows: '4', 'aria-label': '업무 내용' }, current?.task_md || '') as HTMLTextAreaElement;
    const enabled = el('input', { type: 'checkbox', class: 'ag-sw', 'aria-label': '업무 켜기' }) as HTMLInputElement;
    enabled.checked = current?.enabled !== false;
    const cron = input('직접 정한 일정', current?.cron || '');
    const schedule = sel([...CRON_PRESETS.map(x => ({ value: x.cron, label: x.label })), { value: 'custom', label: '직접 정하기' }],
      CRON_PRESETS.some(x => x.cron === cron.value) ? cron.value : 'custom', '업무 일정');
    const custom = el('div', {}, lab('직접 정한 일정', cron)) as HTMLElement;
    custom.hidden = schedule.value !== 'custom';
    const timeout = input('실행 시간 상한(분)', current?.timeout_min == null ? '' : String(current.timeout_min), 'number');
    timeout.min = '1'; timeout.max = '180'; task.maxLength = 4000;
    const reason = input('업무 변경 이유', '');
    const options = workOptions('업무', current?.execution, spec, data.app_tools);
    const note = el('small', { class: 'ag-rt-s', role: 'status' }) as HTMLElement;
    const feedback = el('div', { class: 'ag-rt-s', role: 'status' }) as HTMLElement;
    const preview = action('미리보기'), save = action(data.apply_allowed ? '저장' : '승인 요청', true), remove = action('보관');
    const undo = action('변경 되돌리기');
    const reload = action('다시 불러오기');
    reload.onclick = async () => { if (await mayLeave()) void read(key); };
    const fields = [title, task, enabled, schedule, cron, timeout, reason];
    const patch = (): Record<string, unknown> => {
      const values = {
        title: title.value.trim(), task_md: task.value.trim(), enabled: enabled.checked,
        cron: schedule.value === 'custom' ? cron.value.trim() : schedule.value,
        timeout_min: timeout.value ? Number(timeout.value) : null,
      };
      return { ...Object.fromEntries(Object.entries(values).filter(([name, value]) =>
        (current?.[name as keyof Routine] ?? null) !== value)), ...options.changes() };
    };
    const update = (): void => {
      const changes = patch(), hasChanges = !!Object.keys(changes).length;
      const valid = !!(title.value.trim() && task.value.trim() && timeout.validity.valid && (schedule.value !== 'custom' || cron.value.trim()));
      edited = editable && (current ? hasChanges : !!(title.value || task.value || timeout.value || schedule.value || !enabled.checked || 'execution' in changes));
      undo.disabled = busy || !editable || edited || !reason.value.trim();
      edited ||= !!reason.value;
      custom.hidden = schedule.value !== 'custom';
      open.disabled = chosen.disabled = busy;
      fields.forEach(f => { f.disabled = busy || !editable; });
      options.fields.disabled = busy || !editable;
      preview.disabled = busy || !editable || !valid || !hasChanges;
      save.disabled = preview.disabled || !reason.value.trim();
      remove.disabled = busy || !editable || !reason.value.trim();
      const asked = current?.asked_by;
      note.textContent = asked && asked !== meId() && ('task_md' in changes || 'cron' in changes || 'execution' in changes)
        ? '저장하면 이 업무에 ' + who(asked) + ' 님의 계정을 쓰지 않습니다.' : '';
    };

    const request = async (kind: 'preview' | 'save' | 'remove' | 'undo'): Promise<void> => {
      if (busy || !editable) return;
      const restoring = kind === 'undo' ? previous : null;
      if (kind === 'undo' && !restoring) return;
      busy = true;
      update();
      feedback.replaceChildren();
      try {
        if (kind === 'remove' && !await confirmDialog({
          title: '이 업무를 보관할까요?', message: '업무를 보관하면 다음 실행부터 목록에서 빠집니다.',
          danger: true, confirmText: '보관', cancelText: '취소',
        })) return;
        const result: Result = await api(base + (kind === 'preview' ? '/duty/preview' : '/duty'), {
          method: 'POST',
          body: JSON.stringify({
            duty: restoring?.key || key, revision: data.revision, reason: reason.value.trim(), apply: data.apply_allowed === true,
            ...(restoring ? { undo: restoring.id } : kind === 'remove' ? { remove: true } : { patch: patch() }),
          }),
        });
        if (result.decision === 'unchanged') { feedback.textContent = '변경된 항목이 없습니다.'; return; }
        if (result.decision !== 'apply' && result.decision !== 'review') throw new Error('업무 응답 오류');
        if (kind === 'preview') {
          const next = result.after;
          feedback.textContent = [result.decision === 'review' ? '승인 필요' : '바로 반영',
            result.reason, next?.title, next?.enabled === false ? '꺼짐' : next ? cronLabel(next.cron) : null,
            executionSummary(result.effective),
          ].filter(Boolean).join(' · ');
          return;
        }
        const id = Number(result.change_request_id);
        if (result.decision === 'apply') {
          previous = !restoring && Number.isSafeInteger(id) && id > 0
            ? { id, key, title: kind === 'remove' ? current!.title : title.value } : null;
        }
        toast(result.decision === 'review' ? '승인을 요청했습니다.' : restoring ? '업무 변경을 되돌렸습니다.'
          : kind === 'remove' ? '업무를 보관했습니다.' : '업무를 저장했습니다.');
        busy = false;
        open.disabled = false;
        await read(restoring?.key || key);
      } catch (error) {
        const e = error as { status?: number; body?: { code?: string } };
        if (e?.status === 409 || e?.body?.code === 'stale') {
          replaceKids(feedback, '업무가 바뀌었습니다. 작성한 글을 복사한 뒤 다시 불러오세요.', reload);
        } else if (e?.status === 403 || e?.status === 401) {
          feedback.textContent = e.status === 403 ? '업무를 바꿀 권한이 없습니다.' : '로그인이 만료됐습니다. 다시 로그인하세요.';
        } else {
          feedback.textContent = e?.status === 400 ? '입력한 업무 내용과 일정을 확인하세요.'
            : kind === 'preview' ? '미리보기를 불러오지 못했습니다. 다시 시도하세요.'
            : '저장 결과를 확인할 수 없습니다. 목록을 다시 불러오세요.';
          if (e?.status !== 400 && kind !== 'preview') feedback.append(reload);
        }
      } finally {
        busy = false;
        if (body.contains(chosen)) update();
        else open.disabled = false;
      }
    };
    fields.forEach(field => field.addEventListener('input', () => { feedback.replaceChildren(); update(); }));
    for (const event of ['input', 'change']) options.fields.addEventListener(event, () => { feedback.replaceChildren(); update(); });
    schedule.onchange = () => { feedback.replaceChildren(); update(); };
    preview.onclick = () => { void request('preview'); };
    save.onclick = () => { void request('save'); };
    remove.onclick = () => { void request('remove'); };
    undo.onclick = () => { void request('undo'); };
    replaceKids(body, el('div', { class: 'ag-rts' },
      lab('업무 선택', chosen),
      el('div', { class: 'ag-f-row' }, lab('이름', title), lab('실행 시간 상한(분)', timeout), lab('켜기', enabled)),
      lab('일정', schedule), custom, lab('할 일', task), options.view, note,
      editable ? lab('변경 이유(필수)', reason) : empty('읽기 전용입니다.'),
      editable && previous ? el('div', { class: 'ag-li ag-grant' }, el('span', {}, previous.title), undo) : null,
      feedback,
      editable ? el('div', { class: 'ag-duty-actions' }, current ? remove : null, preview, save) : null));
    update();
  }
  open.setAttribute('aria-expanded', 'false');
  open.onclick = async () => {
    if (busy) return;
    if (body.hidden) { void read(); return; }
    if (!await mayLeave()) return;
    generation++;
    edited = false;
    body.hidden = true;
    body.replaceChildren();
    open.textContent = '열기';
    open.setAttribute('aria-expanded', 'false');
  };
  return root;
}
