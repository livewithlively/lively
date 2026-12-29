// 앱 호출 규칙은 업무 한 건의 예약과 별도다. 앱과 사건·요청은 서버가 허용한 짝만 고른다.
import { api } from '@lively/shell';
import { confirmDialog, el, replaceKids, toast } from '@lively/ui';
import { empty, head, lab, sel, tile } from './atoms.js';
import { type SpecLike, type WorkApp, type WorkOptions } from './model.js';
import { executionSummary, workOptions, type Preview } from './work-options.js';

type Condition = string | number | boolean;
interface Signal { kind: 'event' | 'request'; app: string; name: string }
interface Spec extends Signal {
  execution?: WorkOptions;
  duty: string; match: Record<string, Condition>; delay_seconds: number; retries: number; daily_limit: number; enabled: boolean;
}
// locked는 사람이 중지해서 에이전트가 스스로 바꿀 때 승인이 필요하다는 뜻이다.
// 관리자와 책임자의 편집 여부는 editable, 승인 필요 여부는 서버의 판정을 따른다.
interface Rule { key: string; revision: number; spec: Spec; archived: boolean; locked: boolean }
interface Registry {
  agent: string; editable: boolean; triggers: Rule[];
  sources: { app: string; events: { key: string }[]; requests: { key: string }[] }[];
}
interface Duties {
  agent: string; editable: boolean; apply_allowed: boolean;
  duties: { key: string; title: string; enabled: boolean; execution?: WorkOptions }[];
  app_tools?: WorkApp[];
}
interface Result { decision: 'apply' | 'review' | 'unchanged'; reason?: string; change_request_id?: number; after?: Spec; revision: number; effective?: Preview | null }
const button = (text: string, primary = false) =>
  el('button', { class: 'ag-btn' + (primary ? ' primary' : ''), type: 'button' }, text) as HTMLButtonElement;
const field = (label: string, value: string) =>
  el('input', { class: 'ag-in', 'aria-label': label, value }) as HTMLInputElement;
function numberField(label: string, value: number, min: number, max: number) {
  const input = field(label, String(value));
  input.type = 'number';
  input.required = true;
  input.min = String(min);
  input.max = String(max);
  return input;
}
const describe = (s: Signal) => [s.app, s.kind === 'event' ? '사건' : '업무 요청', s.name].join(' · ');
const same = (s: Signal, t: Signal) => s.app === t.app && s.kind === t.kind && s.name === t.name;

function conditions(initial: Record<string, Condition>, changed: () => void) {
  const list = el('div', { class: 'ag-rts' }), add = button('조건 추가');
  const rows = new Set<() => [string, Condition] | null>();
  const insert = (name: string, value: Condition): void => {
    const key = field('조건 항목', name);
    const type = sel([{ label: '글', value: 'string' }, { label: '숫자', value: 'number' }, { label: '참과 거짓', value: 'boolean' }],
      typeof value, '조건 값의 종류');
    const literal = field('조건 값', String(value));
    const bool = sel([{ value: 'true', label: '참' }, { value: 'false', label: '거짓' }], value === false ? 'false' : 'true', '조건의 참과 거짓');
    const remove = button('조건 지우기');
    const line = el('div', { class: 'ag-f-row' }, lab('항목', key), lab('종류', type), lab('값', el('div', {}, literal, bool)), remove);
    const read = (): [string, Condition] | null => {
      const k = key.value.trim();
      if (!/^[a-z][a-z0-9_-]{0,63}$/.test(k) || ['constructor','prototype','__proto__'].includes(k)) return null;
      if (type.value === 'boolean') return [k, bool.value === 'true'];
      if (type.value === 'number') return literal.value.trim() && Number.isFinite(Number(literal.value)) ? [k, Number(literal.value)] : null;
      return literal.value.length <= 1024 ? [k, literal.value] : null;
    };
    const update = (): void => {
      bool.hidden = type.value !== 'boolean';
      literal.hidden = !bool.hidden;
      literal.type = type.value === 'number' ? 'number' : 'text';
    };
    type.onchange = () => { update(); changed(); };
    remove.onclick = () => { line.remove(); rows.delete(read); add.hidden = false; changed(); };
    update();
    rows.add(read);
    list.append(line);
    add.hidden = rows.size >= 32;
  };
  add.onclick = () => { insert('', ''); changed(); };
  for (const [key, value] of Object.entries(initial)) insert(key, value);
  return {
    view: el('div', { class: 'ag-rts' }, list, el('div', {}, add)),
    read: (): Record<string, Condition> | null => {
      const out: Record<string, Condition> = {};
      for (const row of rows) {
        const pair = row();
        if (!pair || Object.hasOwn(out, pair[0])) return null;
        out[pair[0]] = pair[1];
      }
      return JSON.stringify(out).length <= 4096 ? out : null;
    },
  };
}

export function triggerManager(agent: string, spec?: SpecLike): HTMLElement {
  const path = '/api/ui/record/agents/' + encodeURIComponent(agent);
  const open = button('열기'), body = el('div', { hidden: true });
  const root = tile('w3', head('앱 호출 규칙', 'bolt', '', open), body);
  let generation = 0, changed = false, busy = false;
  let previous: { key: string; id: number } | null = null;
  const leave = async () => !changed || await confirmDialog({
    title: '저장하지 않은 변경을 버릴까요?', message: '고친 호출 규칙과 변경 이유가 사라집니다.',
    confirmText: '버리기', cancelText: '계속 편집', danger: true,
  });
  const read = async (key?: string): Promise<void> => {
    const mine = ++generation;
    changed = false;
    body.hidden = false;
    open.textContent = '닫기';
    open.setAttribute('aria-expanded', 'true');
    replaceKids(body, empty('호출 규칙을 불러오는 중입니다.'));
    try {
      const [data, tasks]: [Registry, Duties] = await Promise.all([
        api(path + '/triggers', { cache: 'no-store' }), api(path + '/duties', { cache: 'no-store' }),
      ]);
      if (mine !== generation) return;
      if (data.agent !== agent || tasks.agent !== agent || !Array.isArray(data.triggers) || !Array.isArray(tasks.duties)) throw new Error();
      if (!data.editable || !tasks.editable) { replaceKids(body, empty('지금은 호출 규칙을 바꿀 수 없습니다.')); return; }
      const current = data.triggers.filter(t => !t.archived);
      const events: Signal[] = data.sources.flatMap(s => [
        ...s.events.map(e => ({ kind: 'event' as const, app: s.app, name: e.key })),
        ...s.requests.map(e => ({ kind: 'request' as const, app: s.app, name: e.key })),
      ]);
      if (!current.length && !previous && (!events.length || !tasks.duties.length)) {
        replaceKids(body, empty(!events.length ? '호출할 수 있는 앱이 없습니다.' : '먼저 업무를 등록하세요.'));
        return;
      }
      const show = (rule?: Rule): void => {
        changed = false;
        const before = rule?.spec;
        const dutyTitle = (id: string) => tasks.duties.find(d => d.key === id)?.title ?? id;
        const choices = current.map(t => ({ value: t.key, label: dutyTitle(t.spec.duty) + ' · ' + describe(t.spec) + (t.spec.enabled ? '' : ' · 중지') }));
        if (events.length && tasks.duties.length) choices.push({ value: '', label: '새 호출 규칙' });
        const chosen = sel(choices, rule?.key ?? '', '호출 규칙 선택');
        chosen.onchange = async () => {
          if (await leave()) show(current.find(t => t.key === chosen.value));
          else chosen.value = rule?.key ?? '';
        };
        let n = 1;
        while (data.triggers.some(t => t.key === 'signal-' + n)) n++;
        const trigger = rule?.key ?? 'signal-' + n;
        const sources = events.map((e,i) => ({ value: String(i), label: describe(e) }));
        const pos = before ? events.findIndex(e => same(e, before)) : 0;
        if (pos < 0) sources.unshift({ value: '-1', label: '사용할 수 없는 호출' });
        const source = sel(sources, String(pos), '앱과 호출');
        const duties = tasks.duties.map(d => ({ value: d.key, label: d.title + (d.enabled ? '' : ' · 중지') }));
        if (before && !duties.some(d => d.value === before.duty)) duties.unshift({ value: before.duty, label: '사용할 수 없는 업무' });
        const duty = sel(duties, before?.duty ?? duties[0]?.value ?? '', '실행할 업무');
        const delay = numberField('대기 시간', before?.delay_seconds ?? 0, 0, 86400);
        const retries = numberField('재시도 횟수', before?.retries ?? 2, 0, 5);
        const limit = numberField('하루 실행 상한', before?.daily_limit ?? 24, 1, 24);
        const enabled = el('input', { type: 'checkbox', class: 'ag-sw', 'aria-label': '호출 규칙 켜기' }) as HTMLInputElement;
        enabled.checked = before?.enabled ?? true;
        const reason = field('호출 규칙 변경 이유', '');
        const preview = button('미리보기'), save = button(tasks.apply_allowed ? '저장' : '승인 요청', true);
        const undo = button('되돌리기'), reload = button('다시 불러오기');
        const status = el('div', { class: 'ag-rt-s', role: 'status' });
        const match = conditions(before?.match ?? {}, () => { changed = true; update(); });
        const options = workOptions('호출', before?.execution, spec, tasks.app_tools,
          () => tasks.duties.find(d => d.key === duty.value)?.execution);
        duty.onchange = () => options.changeDuty(duty.value !== before?.duty);
        const patch = (): Partial<Spec> | null => {
          const event = events[Number(source.value)], values = match.read();
          if (!values || ![delay, retries, limit].every(e => e.validity.valid)) return null;
          const proposed = { ...options.changes(), ...(event ?? (before && { app: before.app, name: before.name, kind: before.kind })), duty: duty.value,
            delay_seconds: Number(delay.value), retries: Number(retries.value), daily_limit: Number(limit.value), enabled: enabled.checked, match: values };
          const diff = Object.fromEntries(Object.entries(proposed).filter(([k,v]) => JSON.stringify(v) !== JSON.stringify(before?.[k as keyof Spec])));
          if (before && !enabled.checked && Object.keys(diff).length === 1 && 'enabled' in diff) return { enabled: false };
          if (!event || !tasks.duties.some(d => d.key === duty.value && (!enabled.checked || d.enabled))) return null;
          return diff;
        };
        const form = el('fieldset', { class: 'ag-trigger-form ag-rts' },
          lab('호출 규칙', chosen), lab('앱과 호출', source), lab('실행할 업무', duty),
          el('div', { class: 'ag-f-row' }, lab('대기(초)', delay), lab('재시도(회)', retries), lab('하루 상한(회)', limit), lab('켜기', enabled)),
          match.view, options.view, lab('변경 이유(필수)', reason), status,
          el('div', { class: 'ag-duty-actions' }, previous ? undo : null, preview, save)) as HTMLFieldSetElement;
        const update = (clear = true): void => {
          const delta = patch();
          const edited = rule && (!delta || !!Object.keys(delta).length);
          form.disabled = open.disabled = busy;
          if (clear) status.replaceChildren();
          if (clear && !delta) status.textContent = '사용 가능한 호출과 업무를 고르고 조건과 횟수를 확인하세요.';
          undo.disabled = !previous || !reason.value.trim() || !!edited || previous.key !== rule?.key;
          preview.disabled = !delta || !Object.keys(delta).length;
          save.disabled = preview.disabled || !reason.value.trim();
        };
        const send = async (action: 'preview' | 'save' | 'undo'): Promise<void> => {
          if (busy) return;
          const restore = action === 'undo' ? previous : null;
          const target = restore ? data.triggers.find(t => t.key === restore.key) : rule;
          const delta = patch();
          if (restore ? !target : !delta) return;
          busy = true;
          update();
          try {
            const result: Result = await api(path + (action === 'preview' ? '/trigger/preview' : '/trigger'), {
              method: 'POST',
              body: JSON.stringify({ trigger: target?.key ?? trigger, revision: target?.revision ?? 0,
                reason: reason.value.trim(), apply: tasks.apply_allowed,
                ...(restore ? { undo: restore.id } : { patch: delta }),
                ...(action === 'preview' ? {} : { op_key: crypto.randomUUID() }),
              }),
            });
            if (result.decision === 'unchanged') { status.textContent = '바뀐 항목이 없습니다.'; return; }
            if (result.decision !== 'apply' && result.decision !== 'review') throw new Error();
            if (action === 'preview') {
              const next = result.after;
              status.textContent = [result.decision === 'review' ? '승인 필요' : '바로 반영', result.reason,
                next && describe(next), next && dutyTitle(next.duty), next && (next.enabled ? '켜짐' : '중지'),
                next && next.delay_seconds + '초 대기', next && next.retries + '회 재시도', next && '하루 ' + next.daily_limit + '회',
                executionSummary(result.effective)].filter(Boolean).join(' · ');
              return;
            }
            const id = Number(result.change_request_id);
            if (result.decision === 'apply') previous = !restore && Number.isSafeInteger(id) && id > 0 ? { key: trigger, id } : null;
            toast(result.decision === 'review' ? '승인을 요청했습니다.' : restore ? '호출 규칙 변경을 되돌렸습니다.' : '호출 규칙을 저장했습니다.');
            // 읽어 온 설정으로 새 입력란을 그리기 전에 이전 요청의 잠금을 푼다.
            busy = false;
            await read(restore?.key ?? trigger);
          } catch (error) {
            const e = error as { status?: number; body?: { code?: string } };
            const stale = e.status === 409 || e.body?.code === 'stale';
            replaceKids(status, stale ? '호출 규칙이 바뀌었습니다. 입력값을 확인하고 다시 불러오세요.'
              : e.status === 403 ? '호출 규칙을 바꿀 권한이 없습니다.'
              : e.status === 400 ? '호출 규칙과 앱의 연결 상태를 확인하세요.'
              : '결과를 확인할 수 없습니다. 목록을 다시 불러오세요.', reload);
          } finally {
            busy = false;
            open.disabled = false;
            if (body.contains(form)) update(false);
          }
        };
        reload.onclick = async () => { if (await leave()) await read(rule?.key); };
        for (const event of ['input','change']) form.addEventListener(event, e => {
          if (e.target === chosen) return;
          changed = true;
          update();
        });
        preview.onclick = () => { void send('preview'); };
        save.onclick = () => { void send('save'); };
        undo.onclick = () => { void send('undo'); };
        replaceKids(body, form);
        update();
      };
      show(current.find(t => t.key === key) ?? current[0]);
    } catch (error) {
      if (mine !== generation) return;
      replaceKids(body, empty((error as { status?: number }).status === 403
        ? '호출 규칙을 볼 권한이 없습니다.' : '호출 규칙을 불러오지 못했습니다. 닫은 뒤 다시 열어 주세요.'));
    }
  };
  open.setAttribute('aria-expanded','false');
  open.onclick = async () => {
    if (busy) return;
    if (body.hidden) return read();
    if (!await leave()) return;
    generation++;
    open.setAttribute('aria-expanded','false');
    open.textContent = '열기';
    body.hidden = true;
    body.replaceChildren();
  };
  return root;
}
