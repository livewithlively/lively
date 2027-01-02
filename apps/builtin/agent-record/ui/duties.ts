// 담당의 업무와 일정을 여기서만 편집한다. 예약을 부탁할 때는 본인의 계정만 지정한다.
import { api, openRunPreview } from '@lively/shell';
import { confirmDialog, el, replaceKids, toast } from '@lively/ui';
import { empty, head, lab, meId, sel, tile, who } from './atoms.js';
import { CRON_PRESETS, cronLabel, nextRoutineKey, type Booking, type Routine, type SpecLike, type WorkApp } from './model.js';
import { executionSummary, managementLine, workApproval, workOptions, type Preview, type WorkManagement } from './work-options.js';

export interface DutyList {
  agent: string;
  revision: string;
  duties: Routine[];
  schedule?: Record<string, Booking>;
  app_tools?: WorkApp[];
  /** 앱의 추천으로 만든 업무와 그 앱. 지운 앱은 이름이 없다. */
  offers?: Record<string, { title: string | null }>;
  editable: boolean;
  apply_allowed: boolean;
  management?: WorkManagement;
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

/** 업무 목록이 여는 편집 칸. key가 없으면 첫 업무, null이면 새 업무를 연다. */
export interface WorkEditor { root: HTMLElement; open(key?: string | null): Promise<void> }

/** 고른 업무만 편집한다. 열기 전에는 화면에 나타나지 않고, 저장하면 목록에 알린다. */
export function dutyManager(agent: string, spec?: SpecLike, run?: (button: HTMLButtonElement, key: string) => void,
  changed?: () => void): WorkEditor {
  const base = '/api/ui/record/agents/' + encodeURIComponent(agent);
  const close = action('닫기');
  const body = el('div', {}) as HTMLElement;
  const root = tile('w3', head('업무 편집', 'clock', '', close), body);
  root.hidden = true;
  let edited = false, busy = false, generation = 0;
  let previous: { id: number; key: string; title: string } | null = null;

  const mayLeave = async (): Promise<boolean> => !edited || await confirmDialog({
    title: '저장하지 않은 변경을 버릴까요?', message: '고친 업무와 변경 이유가 사라집니다.',
    confirmText: '버리기', cancelText: '돌아가기', danger: true,
  });
  const read = async (key?: string | null): Promise<void> => {
    const seq = ++generation;
    edited = false;
    replaceKids(body, empty('업무를 불러오는 중입니다.'));
    try {
      const data: DutyList = await api(base + '/duties', { cache: 'no-store' });
      if (seq !== generation) return;
      if (data?.agent !== agent || typeof data.revision !== 'string' || !Array.isArray(data.duties)) throw new Error('업무 조회 오류');
      show(data, key === null ? undefined : data.duties.find(d => d.key === key) || data.duties[0]);
    } catch (error) {
      if (seq !== generation) return;
      const status = (error as { status?: number })?.status;
      if (status === 403 || status === 401) {
        replaceKids(body, empty(status === 403 ? '업무를 볼 권한이 없습니다.' : '로그인이 만료됐습니다. 다시 로그인하세요.'));
      } else if (status === 404) {
        replaceKids(body, empty('이 담당의 업무를 찾을 수 없습니다.'));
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
    const asked = current?.asked_by, other = asked && asked !== meId() ? asked : null;
    const initialAsker = other ? 'current' : asked ? 'me' : 'none';
    let requested = initialAsker;
    const asker = sel([
      ...(other ? [{ value: 'current', label: who(other) + ' 님이 부탁한 일' }] : []),
      { value: 'none', label: '지정 안 함' }, { value: 'me', label: '내가 부탁한 일' },
    ], initialAsker, '부탁한 사람');
    const askerRow = lab('부탁한 사람', asker);
    const priorAsker = asker.querySelector<HTMLOptionElement>('[value="current"]');
    const timeout = input('실행 시간 상한(분)', current?.timeout_min == null ? '' : String(current.timeout_min), 'number');
    timeout.min = '1'; timeout.max = '180'; task.maxLength = 4000;
    const link = input('연결할 과업 번호', current?.task_id ? String(current.task_id) : '', 'number');
    link.min = '1'; link.step = '1';
    const inspect = action('실행 전 확인');
    inspect.onclick = () => openRunPreview('manual', { agent_key: agent, duty: key });
    const regular = action('정기 실행 확인');
    regular.onclick = () => openRunPreview('schedule', { agent_key: agent, duty: key });
    const start = action('이 업무 실행');
    start.onclick = () => { if (current && !start.disabled) run?.(start, key); };
    const reason = input('업무 변경 이유', '');
    const options = workOptions('업무', current?.execution, spec, data.app_tools);
    const approval = workApproval(data.apply_allowed === true);
    const note = el('small', { class: 'ag-rt-s ag-asker-note', role: 'status' }) as HTMLElement;
    const feedback = el('div', { class: 'ag-rt-s', role: 'status' }) as HTMLElement;
    const preview = action('미리보기'), save = action(data.apply_allowed ? '저장' : '승인 요청', true), remove = action('보관');
    const undo = action('변경 되돌리기');
    const reload = action('다시 불러오기');
    reload.onclick = async () => { if (await mayLeave()) void read(key); };
    const fields = [title, task, enabled, schedule, cron, timeout, link, reason];
    const interval = (): string => schedule.value === 'custom' ? cron.value.trim() : schedule.value;
    const keepAsker = (changes: Record<string, unknown>): boolean =>
      !['task_md', 'cron', 'execution', 'timeout_min', 'task_id'].some(key => key in changes);
    const patch = (): Record<string, unknown> => {
      const values = {
        title: title.value.trim(), task_md: task.value.trim(), enabled: enabled.checked,
        cron: interval(),
        task_id: link.value ? Number(link.value) : null,
        timeout_min: timeout.value ? Number(timeout.value) : null,
      };
      const changes: Record<string, unknown> = { ...Object.fromEntries(Object.entries(values).filter(([name, value]) =>
        (current?.[name as keyof Routine] ?? null) !== value)), ...options.changes() };
      // 직접 고른 값만 보낸다. 지시나 시각 변경에 따른 해제는 서버가 원래 요청자와 대조해 처리한다.
      if (values.cron && requested !== initialAsker) changes.asked_by = requested === 'me' ? 'me' : null;
      return changes;
    };
    const update = (): void => {
      const changes = patch(), hasChanges = !!Object.keys(changes).length;
      const valid = options.valid() && !!(title.value.trim() && task.value.trim() && link.validity.valid && (!link.value || Number.isSafeInteger(Number(link.value))) && timeout.validity.valid && (schedule.value !== 'custom' || cron.value.trim()));
      edited = editable && (current ? hasChanges : !!(title.value || task.value || link.value || timeout.value || schedule.value || !enabled.checked || 'execution' in changes || 'asked_by' in changes));
      undo.disabled = busy || !editable || edited || !reason.value.trim();
      edited ||= !!reason.value;
      custom.hidden = schedule.value !== 'custom';
      close.disabled = chosen.disabled = busy;
      fields.forEach(f => { f.disabled = busy || !editable; });
      options.fields.disabled = busy || !editable;
      inspect.disabled = busy || hasChanges || !valid;
      regular.disabled = inspect.disabled;
      start.disabled = busy || hasChanges || !valid || !current?.enabled;
      preview.disabled = busy || !editable || !valid || !hasChanges;
      save.textContent = approval.direct(changes) ? '저장' : '승인 요청';
      save.disabled = preview.disabled || !reason.value.trim();
      remove.disabled = busy || !editable || !reason.value.trim();
      askerRow.hidden = !interval();
      asker.disabled = busy || !editable || !meId() || askerRow.hidden;
      if (priorAsker) priorAsker.disabled = !keepAsker(changes);
      const released = askerRow.hidden || (requested === 'current' && priorAsker?.disabled);
      asker.value = released ? 'none' : requested;
      note.textContent = asker.value === 'me' ? '예약 시각에 내 AI 계정을 먼저 사용합니다.'
        : other && asker.value === 'current' ? who(other) + ' 님의 AI 계정을 먼저 사용합니다. 업무 내용이나 실행 조건을 바꾸면 해제됩니다.'
        : other ? '저장하면 이 업무에 ' + who(other) + ' 님의 계정을 쓰지 않습니다.' : '';
      note.hidden = !note.textContent;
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
        const delta = patch();
        const result: Result = await api(base + (kind === 'preview' ? '/duty/preview' : '/duty'), {
          method: 'POST',
          body: JSON.stringify({
            duty: restoring?.key || key, revision: data.revision, reason: reason.value.trim(),
            apply: kind === 'save' ? approval.direct(delta) : data.apply_allowed === true,
            ...(restoring ? { undo: restoring.id } : kind === 'remove' ? { remove: true } : { patch: delta }),
          }),
        });
        if (result.decision === 'unchanged') { feedback.textContent = '변경된 항목이 없습니다.'; return; }
        if (result.decision !== 'apply' && result.decision !== 'review') throw new Error('업무 응답 오류');
        if (kind === 'preview') {
          approval.decided(delta, result.decision);
          const next = result.after;
          feedback.textContent = [result.decision === 'review' ? '승인 필요' : '바로 반영',
            result.reason, next?.title, next?.enabled === false ? '꺼짐' : next ? next.cron ? cronLabel(next.cron) : '정해 둔 시간 없음' : null,
            next?.task_id ? '과업 #' + next.task_id : null, executionSummary(result.effective),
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
        close.disabled = false;
        changed?.();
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
        else close.disabled = false;
      }
    };
    fields.forEach(field => field.addEventListener('input', () => { feedback.replaceChildren(); update(); }));
    asker.onchange = () => { requested = asker.value; feedback.replaceChildren(); update(); };
    for (const event of ['input', 'change']) options.fields.addEventListener(event, () => { feedback.replaceChildren(); update(); });
    schedule.onchange = () => { feedback.replaceChildren(); update(); };
    preview.onclick = () => { void request('preview'); };
    save.onclick = () => { void request('save'); };
    remove.onclick = () => { void request('remove'); };
    undo.onclick = () => { void request('undo'); };
    const offer = current && data.offers?.[current.key];
    replaceKids(body, el('div', { class: 'ag-rts' },
      managementLine(data.management),
      offer ? el('div', { class: 'ag-rt-s' }, '추천한 앱: ' + (offer.title || '지운 앱')) : null,
      el('div', { class: 'ag-f-row' }, lab('업무 선택', chosen), current ? inspect : null,
        current && run ? start : null),
      el('div', { class: 'ag-f-row' }, lab('이름', title), lab('실행 시간 상한(분)', timeout), lab('켜기', enabled)),
      el('div', { class: 'ag-f-row' }, lab('일정', schedule), current?.cron ? regular : null),
      custom, askerRow, note, lab('연결할 과업 번호', link), lab('할 일', task), options.view,
      editable ? lab('변경 이유(필수)', reason) : empty('읽기 전용입니다.'),
      editable && previous ? el('div', { class: 'ag-li ag-grant' }, el('span', {}, previous.title), undo) : null,
      feedback,
      editable ? el('div', { class: 'ag-duty-actions' }, current ? remove : null, preview, save) : null));
    update();
  }
  close.onclick = async () => {
    if (busy || !await mayLeave()) return;
    generation++;
    edited = false;
    root.hidden = true;
    body.replaceChildren();
  };
  return {
    root,
    open: async (key) => {
      if (busy || !await mayLeave()) return;
      root.hidden = false;
      await read(key);
      root.scrollIntoView({ block: 'nearest' });
      body.querySelector<HTMLElement>('select, input')?.focus({ preventScroll: true });
    },
  };
}
