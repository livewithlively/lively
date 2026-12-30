// 앱 호출 규칙은 업무 한 건의 예약과 별도다. 앱과 사건·요청은 서버가 허용한 짝만 고른다.
import { api, openRunPreview } from '@lively/shell';
import { confirmDialog, el, replaceKids, toast } from '@lively/ui';
import { empty, head, lab, sel, tile } from './atoms.js';
import { type SpecLike, type WorkApp, type WorkOptions } from './model.js';
import { chainOptions, type Chain } from './trigger-chain.js';
import { triggerTiming, type TriggerTiming } from './trigger-time.js';
import { connectionList, type Connection } from './connections.js';
import { executionSummary, managementLine, workApproval, workOptions, type Preview, type WorkManagement } from './work-options.js';

type Condition = string | number | boolean;
interface Signal { kind: 'event' | 'request'; app: string; name: string }
interface Declaration { key: string; title?: string }
interface Spec extends Signal, Chain, TriggerTiming {
  execution?: WorkOptions;
  duty: string; match: Record<string, Condition>; delay_seconds: number; retries: number; daily_limit: number; enabled: boolean;
}
// locked는 사람이 중지해서 에이전트가 스스로 바꿀 때 승인이 필요하다는 뜻이다.
// 관리자와 책임자의 편집 여부는 editable, 승인 필요 여부는 서버의 판정을 따른다.
interface Rule { key: string; revision: number; spec: Spec; archived: boolean; locked: boolean }
interface Registry {
  agent: string; editable: boolean; apply_allowed?: boolean; triggers: Rule[]; connections?: Connection[];
  connection_revision?: string;
  management?: WorkManagement;
  sources: { app: string; title?: string; events: Declaration[]; requests: Declaration[] }[];
}
interface Duties {
  agent: string; editable: boolean; apply_allowed: boolean;
  duties: { key: string; title: string; enabled: boolean; execution?: WorkOptions }[];
  app_tools?: WorkApp[];
}
interface Trial {
  matched: boolean; allowed: boolean; would_execute: boolean;
  sender_check?: 'verified' | 'denied' | 'product_event' | 'receipt_only';
  reasons: string[]; daily_remaining: number; fields?: Record<string, Condition>;
}
interface Result { simulation?: Trial; decision: 'apply' | 'review' | 'unchanged'; reason?: string; change_request_id?: number; after?: Spec; revision: number; effective?: Preview | null }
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
// 표시 이름은 선택과 미리보기에서만 쓴다. 저장할 호출에는 앱·종류·사건 키만 남긴다.
function sourceOptions(sources: Registry['sources'] = []) {
  const events: Signal[] = [];
  const labels = new Map<string, string>();
  const counts = new Map<string, number>();
  const key = (s: Signal) => JSON.stringify([s.app, s.kind, s.name]);
  const kindName = (kind: Signal['kind']) => kind === 'event' ? '사건' : '업무 요청';
  for (const source of sources) {
    for (const kind of ['event', 'request'] as const) {
      for (const item of kind === 'event' ? source.events : source.requests) {
        const signal = { kind, app: source.app, name: item.key };
        const title = [source.title?.trim() || source.app, kindName(kind), item.title?.trim() || item.key].join(' · ');
        events.push(signal);
        labels.set(key(signal), title);
        counts.set(title, (counts.get(title) || 0) + 1);
      }
    }
  }
  const describe = (s: Signal) => {
    const label = labels.get(key(s));
    if (!label) return [s.app, kindName(s.kind), s.name].join(' · ');
    return counts.get(label) === 1 ? label : label + ' (' + s.app + ', ' + s.name + ')';
  };
  return { events, describe };
}
const same = (s: Signal, t: Signal) => s.app === t.app && s.kind === t.kind && s.name === t.name;

function conditions(initial: Record<string, Condition>, changed: () => void, prefix = '조건') {
  const list = el('div', { class: 'ag-rts' }), add = button(prefix === '시험' ? '시험 항목 추가' : '조건 추가');
  const rows = new Set<() => [string, Condition] | null>();
  const insert = (name: string, value: Condition): void => {
    const key = field(prefix + ' 항목', name);
    const type = sel([{ label: '글', value: 'string' }, { label: '숫자', value: 'number' }, { label: '참과 거짓', value: 'boolean' }],
      typeof value, prefix + ' 값의 종류');
    const literal = field(prefix + ' 값', String(value));
    const bool = sel([{ value: 'true', label: '참' }, { value: 'false', label: '거짓' }], value === false ? 'false' : 'true', prefix + '의 참과 거짓');
    const remove = button(prefix + ' 지우기');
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

export function triggerManager(agent: string, spec?: SpecLike, expanded = false): HTMLElement {
  const path = '/api/ui/record/agents/' + encodeURIComponent(agent);
  const open = button('열기'), body = el('div', { hidden: true });
  const root = tile('w3', head('앱 호출 규칙', 'bolt', '', open), body);
  let generation = 0, changed = false, busy = false;
  let previous: { key: string; id: number; archived: boolean } | null = null;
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
      const current = data.triggers.filter(t => !t.archived);
      const { events, describe } = sourceOptions(data.sources);
      const dutyTitle = (id: string) => tasks.duties.find(d => d.key === id)?.title ?? id;
      const title = (t: Rule) => dutyTitle(t.spec.duty) + ' · ' + describe(t.spec);
      const editor = { agent, revision: data.connection_revision };
      if (!data.editable || !tasks.editable) {
        // 일시 중지·은퇴 상태도 조회할 수 있는 연결과 중지 사유는 보인다. 등록된 호출을 두 번 나열하지 않는다.
        const entries = new Map((data.connections || []).map(c => [c.key, c]));
        for (const t of current) {
          const key = 'trigger:' + t.key;
          const previous = entries.get(key);
          entries.set(key, { kind: t.spec.kind, on: t.spec.enabled, reason: null, ...previous, key, label: title(t) });
        }
        replaceKids(body, connectionList([...entries.values()], editor), empty('지금은 앱 호출 규칙을 바꿀 수 없습니다.'));
        return;
      }
      const linked = connectionList(data.connections, editor);
      const connected = new Map(data.connections?.map(item => [item.key, item.on]));
      if (!current.length && !previous && (!events.length || !tasks.duties.length)) {
        replaceKids(body, linked, empty(!events.length ? '호출할 수 있는 앱이 없습니다.' : '먼저 업무를 등록하세요.'));
        return;
      }
      const show = (rule?: Rule): void => {
        changed = false;
        const before = rule?.spec;
        const choices = current.map(t => {
          const on = connected.get('trigger:' + t.key) ?? t.spec.enabled;
          return { value: t.key, label: title(t) + (on ? '' : ' · 중지') };
        });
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
        const canApply = data.apply_allowed ?? tasks.apply_allowed;
        const approval = workApproval(canApply === true);
        const preview = button('미리보기'), save = button(canApply ? '저장' : '승인 요청', true);
        const undo = button('되돌리기'), reload = button('다시 불러오기');
        const status = el('div', { class: 'ag-rt-s', role: 'status' });
        const archive = button('보관');
        const chain = chainOptions(before, tasks.duties, duty, () => { changed = true; update(); });
        const timing = triggerTiming(before);
        const trialId = field('시험 사건 번호', '');
        const trialLabel = lab('시험 사건 번호', trialId);
        const syncKind = () => {
          const event = (events[Number(source.value)]?.kind ?? before?.kind) === 'event';
          chain.eventOnly(event);
          timing.eventOnly(event);
          const name = event ? '시험 사건 번호' : '시험 요청 번호';
          trialId.setAttribute('aria-label', name);
          trialLabel.querySelector('span')!.textContent = name;
        };
        source.addEventListener('change', syncKind);
        syncKind();
        const trial = conditions({}, () => update(), '시험');
        const test = button('시험하기'), inspect = button('실행 전 확인');
        const inspectNote = el('div', { class: 'ag-rt-s', role: 'status' });
        const sample = el('details', { class: 'ag-chain' }, el('summary', {}, '호출 시험'),
          el('div', { class: 'ag-rts' }, trialLabel, trial.view,
            el('div', { class: 'ag-duty-actions' }, test, rule ? inspect : null), inspectNote));
        const match = conditions(before?.match ?? {}, () => { changed = true; update(); });
        const options = workOptions('호출', before?.execution, spec, tasks.app_tools,
          () => tasks.duties.find(d => d.key === duty.value)?.execution);
        duty.onchange = () => options.changeDuty(duty.value !== before?.duty);
        const patch = (): Partial<Spec> | null => {
          const event = events[Number(source.value)], values = match.read();
          const extra = chain.read();
          const predecessor = extra && 'depends_on' in extra ? extra.depends_on : before?.depends_on;
          const time = timing.read(!!predecessor);
          if (!options.valid() || !extra || !time || !values || ![delay, retries, limit].every(e => e.validity.valid)) return null;
          const proposed = { ...extra, ...time, ...options.changes(), ...(event ?? (before && { app: before.app, name: before.name, kind: before.kind })), duty: duty.value,
            delay_seconds: Number(delay.value), retries: Number(retries.value), daily_limit: Number(limit.value), enabled: enabled.checked, match: values };
          const diff = Object.fromEntries(Object.entries(proposed).filter(([k,v]) => JSON.stringify(v) !== JSON.stringify(before?.[k as keyof Spec])));
          if (before && !enabled.checked && Object.keys(diff).length === 1 && 'enabled' in diff) return { enabled: false };
          // 공개판에서 사라진 호출도 기존 판 그대로 보관할 수 있다. 발신 시험과 설정 변경에는 쓸 수 없다.
          if (before && !event && !Object.keys(diff).length) return {};
          if (!event || !tasks.duties.some(d => d.key === duty.value && (!enabled.checked || d.enabled))) return null;
          return diff;
        };
        const form = el('fieldset', { class: 'ag-trigger-form ag-rts' },
          managementLine(data.management),
          lab('호출 규칙', chosen), lab('앱과 호출', source), lab('실행할 업무', duty),
          el('div', { class: 'ag-f-row' }, lab('대기(초)', delay), lab('재시도(회)', retries), lab('하루 상한(회)', limit), lab('켜기', enabled)),
          match.view, timing.view, chain.view, options.view, sample, lab('변경 이유(필수)', reason), status,
          el('div', { class: 'ag-duty-actions' }, previous ? undo : null, rule ? archive : null, preview, save)) as HTMLFieldSetElement;
        const update = (clear = true): void => {
          const delta = patch();
          const edited = rule && (!delta || !!Object.keys(delta).length);
          form.disabled = open.disabled = busy;
          if (clear) status.replaceChildren();
          if (clear && !delta && options.valid()) status.textContent = timing.reason() || '사용 가능한 호출과 업무를 고르고 조건과 횟수를 확인하세요.';
          undo.disabled = !previous || !reason.value.trim() || !!edited || (!previous.archived && previous.key !== rule?.key);
          archive.disabled = !rule || !reason.value.trim() || !!edited;
          test.disabled = !events[Number(source.value)] || !delta || !trialId.value.trim() || !trial.read();
          inspect.disabled = test.disabled || !rule || !!edited;
          inspectNote.textContent = edited ? '변경한 규칙은 저장한 뒤 실행 설정을 확인할 수 있습니다.' : '';
          preview.disabled = !delta || !Object.keys(delta).length;
          save.textContent = approval.direct(delta) ? '저장' : '승인 요청';
          save.disabled = preview.disabled || !reason.value.trim();
        };
        const send = async (action: 'preview' | 'save' | 'undo' | 'test' | 'remove'): Promise<void> => {
          if (busy) return;
          const restore = action === 'undo' ? previous : null;
          const target = restore ? data.triggers.find(t => t.key === restore.key) : rule;
          const delta = patch();
          if (restore ? !target : !delta) return;
          const simulate = action === 'test';
          const previewing = action === 'preview' || simulate;
          const example = simulate ? trial.read() : undefined;
          if (simulate && (!trialId.value.trim() || !example)) return;
          busy = true;
          update();
          try {
            if (action === 'remove' && !await confirmDialog({
              title: '호출 규칙을 보관할까요?', message: '앞으로 이 규칙으로 업무를 시작하지 않습니다.',
              confirmText: '보관', cancelText: '취소', danger: true,
            })) return;
            const result: Result = await api(path + (previewing ? '/trigger/preview' : '/trigger'), {
              method: 'POST',
              body: JSON.stringify({ trigger: target?.key ?? trigger, revision: target?.revision ?? 0,
                reason: reason.value.trim(), apply: action === 'save' ? approval.direct(delta) : canApply,
                ...(restore ? { undo: restore.id } : action === 'remove' ? { remove: true } : { patch: delta }),
                ...(simulate ? { sample: { event_id: trialId.value.trim(), fields: example } } : {}),
                ...(previewing ? {} : { op_key: crypto.randomUUID() }),
              }),
            });
            if (simulate) {
              const resultTrial = result.simulation;
              if (!resultTrial || typeof resultTrial.would_execute !== 'boolean' || !Array.isArray(resultTrial.reasons)) throw new Error();
              const fields = Object.entries(resultTrial.fields || {}).map(([key, val]) => key + ' = ' + String(val));
              const sender = resultTrial.sender_check;
              const source = sender === 'verified' ? '발신 권한 확인' : sender === 'denied' ? '발신 권한 없음'
                : sender === 'product_event' ? '실제 변경 시 앱에서 발신' : sender === 'receipt_only' ? '수신 조건만 확인' : '';
              status.textContent = [
                source, resultTrial.matched ? '조건 일치' : '조건 불일치',
                resultTrial.allowed ? '호출 허용' : '호출 제한',
                resultTrial.would_execute ? '실행 가능' : '실행 안 함', '오늘 남은 횟수 ' + resultTrial.daily_remaining + '회',
                ...resultTrial.reasons, ...fields,
              ].filter(Boolean).join(' · ');
              return;
            }
            if (result.decision === 'unchanged') { status.textContent = '바뀐 항목이 없습니다.'; return; }
            if (result.decision !== 'apply' && result.decision !== 'review') throw new Error();
            if (action === 'preview') {
              approval.decided(delta, result.decision);
              const next = result.after;
              status.textContent = [result.decision === 'review' ? '승인 필요' : '바로 반영', result.reason,
                next && describe(next), next && dutyTitle(next.duty), next && (next.enabled ? '켜짐' : '중지'),
                next && next.delay_seconds + '초 대기', next && next.retries + '회 재시도', next && '하루 ' + next.daily_limit + '회',
                executionSummary(result.effective)].filter(Boolean).join(' · ');
              return;
            }
            const id = Number(result.change_request_id);
            if (result.decision === 'apply') previous = !restore && Number.isSafeInteger(id) && id > 0 ? { key: trigger, id, archived: action === 'remove' } : null;
            toast(result.decision === 'review' ? '승인을 요청했습니다.' : restore ? '호출 규칙 변경을 되돌렸습니다.' : action === 'remove' ? '호출 규칙을 보관했습니다.' : '호출 규칙을 저장했습니다.');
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
          if (!sample.contains(e.target as Node)) changed = true;
          update();
        });
        archive.onclick = () => { void send('remove'); };
        test.onclick = () => { void send('test'); };
        inspect.onclick = () => {
          const fields = trial.read();
          if (inspect.disabled || !rule || !fields) return;
          openRunPreview(rule.spec.kind === 'request' ? 'app' : 'event', {
            agent_key: agent, trigger: rule.key, sample: { event_id: trialId.value.trim(), fields },
          });
        };
        preview.onclick = () => { void send('preview'); };
        save.onclick = () => { void send('save'); };
        undo.onclick = () => { void send('undo'); };
        replaceKids(body, linked, form);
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
  if (expanded) {
    void read();
    requestAnimationFrame(() => {
      if (open.isConnected) {
        open.scrollIntoView({ block: 'center' });
        open.focus({ preventScroll: true });
      }
    });
  }
  return root;
}
