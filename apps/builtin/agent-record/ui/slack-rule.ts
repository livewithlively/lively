// 담당에게 배정된 슬랙 호출 한 건을 고친다. 새로 만들거나 받는 범위를 넓히는 일은 관리자가 슬랙 봇 설정에서 한다.
import { api } from '@lively/shell';
import { confirmDialog, el, replaceKids, toast } from '@lively/ui';
import { empty, head, lab, tile } from './atoms.js';
import { slackScope } from './connections.js';
import { type WorkEditor } from './duties.js';
import { triggerTiming, type TriggerTiming } from './trigger-time.js';
import { managementLine, workApproval, type WorkManagement } from './work-options.js';

interface Conditions { places: string[] | null; text_has: string | null; top_level: boolean; bots?: string[]; external: boolean }
interface Spec extends TriggerTiming {
  bridge: string; duty: string | null; enabled: boolean; daily_limit?: number;
  slack: Conditions & { on: 'mention' | 'dm' | 'message'; from_bot: boolean };
}
/** allowed는 지금 고를 수 있는 범위다. 서버가 저장할 때 다시 확인한다. */
export interface SlackRule {
  key: string; revision: number; spec: Spec; allowed: Conditions & { daily_limit: number };
  locked: boolean; editable: boolean; reason: string | null;
}
interface Trial { matched: boolean; would_execute: boolean; reasons: string[]; daily_remaining: number | null }
interface Result { decision: 'apply' | 'review' | 'unchanged'; reason?: string | null; revision: number; change_request_id?: number; after?: Spec; simulation?: Trial }

export const slackTitle = ({ spec: { slack } }: SlackRule): string =>
  '슬랙 ' + (slack.on === 'mention' ? '멘션' : slack.on === 'dm' ? '다이렉트 메시지' : slack.from_bot ? '봇의 새 글' : '새 글');
export const slackNote = ({ spec: { slack } }: SlackRule): string =>
  slackScope({ on: slack.on, places: slack.places ?? undefined, text_has: slack.text_has ?? undefined, from_bot: slack.from_bot, bots: slack.bots }, slack.external);

const button = (text: string, primary = false) =>
  el('button', { class: 'ag-btn' + (primary ? ' primary' : ''), type: 'button' }, text) as HTMLButtonElement;
const text = (label: string, value: string) => el('input', { class: 'ag-in', 'aria-label': label, value }) as HTMLInputElement;
const check = (label: string, on: boolean, cls = '') => {
  const box = el('input', { type: 'checkbox', class: cls, 'aria-label': label }) as HTMLInputElement;
  box.checked = on;
  return box;
};
const equal = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** 채널과 봇 — 허용된 것 가운데 고른다. 제한이 없으면 아무것도 고르지 않은 것이 «모두»다. */
function picks(rule: SlackRule, agent: string, changed: () => void) {
  const { places, bots } = rule.spec.slack, chosen = new Set(places ?? []), senders = new Set(bots ?? []);
  const list = el('div', { class: 'ag-tools' }), note = el('div', { class: 'ag-rt-s', role: 'status' });
  const count = () => chosen.size ? '채널 고르기 (' + chosen.size + '개)' : '채널 고르기 (모두)';
  const load = button(count());
  // 이름을 모르는 것은 번호로 나누고, 슬랙의 식별자는 마우스를 올렸을 때만 보인다.
  const option = (set: Set<string>, id: string, known: string | undefined, unknown: string) => {
    const name = known ?? unknown, box = check(name, set.has(id));
    box.onchange = () => { if (box.checked) set.add(id); else set.delete(id); load.textContent = count(); changed(); };
    return el('label', { class: 'ag-tool', title: known ? null : id }, box, el('span', {}, el('strong', {}, name)));
  };
  load.onclick = async () => {
    load.disabled = true;
    const names = new Map<string, string>();
    try {
      const found = await api('/api/ui/org/bridge/places?bridge=' + encodeURIComponent(rule.spec.bridge) + '&agent=' + encodeURIComponent(agent));
      for (const p of found?.places ?? []) names.set(p.id, '#' + p.name);
      note.textContent = '';
    } catch { note.textContent = '채널 이름을 불러오지 못했습니다.'; }
    const ids = rule.allowed.places ?? [...new Set([...chosen, ...names.keys()])];
    replaceKids(list, ids.map((id, i) => option(chosen, id, names.get(id), '이름을 볼 수 없는 채널 ' + (i + 1))));
    load.disabled = false;
  };
  return {
    view: el('div', { class: 'ag-rts' }, rule.spec.slack.on === 'dm' ? null : el('div', {}, load), list, note,
      rule.allowed.bots && rule.allowed.bots.length > 1
        ? el('div', { class: 'ag-tools' }, rule.allowed.bots.map((id, i) => option(senders, id, undefined, '봇 ' + (i + 1)))) : null),
    /** 하나도 고르지 않으면 «모두»가 되는데, 허용 범위에 목록이 있으면 모두를 고를 수 없다. */
    read: (): Pick<Conditions, 'places' | 'bots'> | null => {
      if ((rule.allowed.places && !chosen.size) || (rule.allowed.bots && !senders.size)) return null;
      return { places: chosen.size ? [...chosen] : null, ...(rule.allowed.bots ? { bots: [...senders] } : {}) };
    },
  };
}

export function slackManager(agent: string, saved?: () => void): WorkEditor {
  const path = '/api/ui/record/agents/' + encodeURIComponent(agent);
  const close = button('닫기'), body = el('div', {}), root = tile('w3', head('슬랙 호출 편집', 'bolt', '', close), body);
  root.hidden = true;
  let generation = 0, changed = false, busy = false, previous: { key: string; id: number } | null = null;
  const leave = async () => !changed || await confirmDialog({ title: '저장하지 않은 변경을 버릴까요?', message: '고친 슬랙 호출과 변경 이유가 사라집니다.',
    confirmText: '버리기', cancelText: '계속 편집', danger: true });

  const show = (rule: SlackRule, canApply: boolean, management?: WorkManagement): void => {
    changed = false;
    const { spec, allowed } = rule, now = spec.slack;
    const enabled = check('슬랙 호출 켜기', spec.enabled, 'ag-sw'), limit = text('하루 상한', String(spec.daily_limit ?? ''));
    Object.assign(limit, { type: 'number', min: '1', max: String(allowed.daily_limit), placeholder: '제한 없음' });
    const timing = triggerTiming(spec);
    timing.eventOnly(false);
    const word = text('호출하는 말', now.text_has ?? ''), top = check('새 글만 받기', now.top_level), outside = check('외부 사람의 요청 받기', now.external);
    top.disabled = allowed.top_level;
    const sources = picks(rule, agent, () => { changed = true; update(); });
    const reason = text('슬랙 호출 변경 이유', ''), status = el('div', { class: 'ag-rt-s', role: 'status' });
    const trial = text('시험할 글', ''), test = button('시험하기');
    const approval = workApproval(canApply), preview = button('미리보기'), save = button(canApply ? '저장' : '승인 요청', true), undo = button('되돌리기'), reload = button('다시 불러오기');
    const patch = (): Record<string, unknown> | null => {
      const time = timing.read(false), from = sources.read();
      if (!time || !from || !limit.validity.valid || word.value.length > 100) return null;
      const slack = { ...from, text_has: word.value.trim() || null, top_level: top.checked, external: outside.checked };
      const differs = Object.fromEntries(Object.entries(slack).filter(([k, v]) => !equal(v, now[k as keyof Conditions])));
      const daily = limit.value ? Number(limit.value) : null;
      return { ...time, ...(enabled.checked !== spec.enabled ? { enabled: enabled.checked } : {}),
        ...(daily !== (spec.daily_limit ?? null) ? { daily_limit: daily } : {}), ...(Object.keys(differs).length ? { slack: differs } : {}) };
    };
    const line = (box: HTMLElement, name: string) => el('label', { class: 'ag-tool' }, box, el('span', {}, el('strong', {}, name)));
    const form = el('fieldset', { class: 'ag-trigger-form ag-rts' }, managementLine(management),
      el('strong', {}, slackTitle(rule)),
      el('div', { class: 'ag-f-row' }, lab('하루 상한(회)', limit), lab('켜기', enabled)),
      timing.view,
      el('details', { class: 'ag-chain' }, el('summary', {}, '받는 글'), el('div', { class: 'ag-rts' }, sources.view, lab('호출하는 말', word),
        el('div', { class: 'ag-tools' }, now.on === 'dm' ? null : line(top, '새 글만 받기'), allowed.external ? line(outside, '외부 사람의 요청 받기') : null))),
      el('details', { class: 'ag-chain' }, el('summary', {}, '호출 시험'), el('div', { class: 'ag-rts' }, lab('시험할 글', trial), el('div', { class: 'ag-duty-actions' }, test))),
      lab('변경 이유(필수)', reason), status,
      el('div', { class: 'ag-duty-actions' }, previous?.key === rule.key ? undo : null, preview, save)) as HTMLFieldSetElement;
    const update = (clear = true): void => {
      const delta = patch(), edited = !delta || !!Object.keys(delta).length;
      form.disabled = close.disabled = busy;
      if (clear) status.textContent = delta ? '' : timing.reason() || (!sources.read() ? '채널과 봇을 하나 이상 고르세요.' : '하루 상한과 호출하는 말을 확인하세요.');
      preview.disabled = !delta || !edited;
      test.disabled = !delta;
      save.textContent = approval.direct(delta) ? '저장' : '승인 요청';
      save.disabled = preview.disabled || !reason.value.trim();
      undo.disabled = edited || !reason.value.trim();
    };
    const send = async (action: 'preview' | 'test' | 'save' | 'undo'): Promise<void> => {
      const delta = patch();
      if (busy || !delta) return;
      busy = true;
      update();
      try {
        const looking = action === 'preview' || action === 'test';
        const result: Result = await api(path + (looking ? '/trigger/preview' : '/trigger'), { method: 'POST', body: JSON.stringify({
          trigger: rule.key, revision: rule.revision, reason: reason.value.trim(), apply: action === 'save' ? approval.direct(delta) : canApply,
          ...(action === 'undo' ? { undo: previous!.id } : { patch: delta }),
          ...(action === 'test' ? { sample: { event_id: 'try', fields: { text: trial.value } } } : {}),
          ...(looking ? {} : { op_key: crypto.randomUUID() }),
        }) });
        if (action === 'test') {
          const t = result.simulation;
          if (!t || !Array.isArray(t.reasons)) throw new Error();
          status.textContent = [t.would_execute ? '실행 가능' : '실행 안 함', t.daily_remaining === null ? '' : '남은 횟수 ' + t.daily_remaining + '회', ...t.reasons].filter(Boolean).join(' · ');
          return;
        }
        if (result.decision === 'unchanged') { status.textContent = '바뀐 항목이 없습니다.'; return; }
        if (result.decision !== 'apply' && result.decision !== 'review') throw new Error();
        if (action === 'preview') {
          approval.decided(delta, result.decision);
          status.textContent = [result.decision === 'review' ? '승인 필요' : '바로 반영', result.reason].filter(Boolean).join(' · ');
          return;
        }
        const id = Number(result.change_request_id);
        if (result.decision === 'apply') previous = action === 'save' && Number.isSafeInteger(id) && id > 0 ? { key: rule.key, id } : null;
        toast(result.decision === 'review' ? '승인을 요청했습니다.' : action === 'undo' ? '슬랙 호출 변경을 되돌렸습니다.' : '슬랙 호출을 저장했습니다.');
        busy = false;
        saved?.();
        await read(rule.key);
      } catch (error) {
        const e = error as { status?: number; message?: string; body?: { code?: string } };
        const stale = e.status === 409 || e.body?.code === 'stale';
        replaceKids(status, stale ? '슬랙 호출이 바뀌었습니다. 입력값을 확인하고 다시 불러오세요.'
          : e.status === 403 ? '슬랙 호출을 바꿀 권한이 없습니다.'
          : e.status === 400 && e.message ? e.message : '결과를 확인할 수 없습니다. 목록을 다시 불러오세요.', e.status === 400 && !stale ? null : reload);
      } finally {
        busy = false;
        close.disabled = false;
        if (body.contains(form)) update(false);
      }
    };
    for (const event of ['input', 'change']) form.addEventListener(event, e => { if (e.target !== trial) changed = true; update(); });
    preview.onclick = () => { void send('preview'); };
    test.onclick = () => { void send('test'); };
    save.onclick = () => { void send('save'); };
    undo.onclick = () => { void send('undo'); };
    reload.onclick = async () => { if (await leave()) await read(rule.key); };
    replaceKids(body, form);
    update();
  };

  const read = async (key: string): Promise<void> => {
    const mine = ++generation;
    changed = false;
    replaceKids(body, empty('슬랙 호출을 불러오는 중입니다.'));
    try {
      const data = await api(path + '/triggers', { cache: 'no-store' });
      if (mine !== generation) return;
      const rule = (data?.agent === agent ? data.slack as SlackRule[] | undefined : undefined)?.find(r => r.key === key);
      if (!rule || !data.editable) { replaceKids(body, empty('지금은 이 슬랙 호출을 바꿀 수 없습니다.')); return; }
      show(rule, data.apply_allowed === true, data.management);
    } catch (error) {
      if (mine !== generation) return;
      replaceKids(body, empty((error as { status?: number }).status === 403 ? '슬랙 호출을 볼 권한이 없습니다.' : '슬랙 호출을 불러오지 못했습니다. 닫은 뒤 다시 열어 주세요.'));
    }
  };
  close.onclick = async () => {
    if (busy || !await leave()) return;
    generation++;
    changed = false;
    root.hidden = true;
    body.replaceChildren();
  };
  return { root, open: async (key) => {
    if (busy || !key || !await leave()) return;
    root.hidden = false;
    await read(key);
    root.scrollIntoView({ block: 'nearest' });
    (body.querySelector('input') as HTMLElement | null)?.focus({ preventScroll: true });
  } };
}
