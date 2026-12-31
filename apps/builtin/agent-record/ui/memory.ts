import { api, openSessionRuns } from '@lively/shell';
import { confirmDialog, el, replaceKids, toast } from '@lively/ui';
import { empty, errText, head, lab, sel, tile } from './atoms.js';
import { dayLabel } from './model.js';

type Leader = { version: number; leader: string | null; targets: string[] | null; results: 'sponsor' | 'targets'; agents: { key: string; name: string }[] };
export const button = (label: string, primary = false) =>
  el('button', { type: 'button', class: 'ag-btn' + (primary ? ' primary' : '') }, label) as HTMLButtonElement;

export function panel(title: string, load: (host: HTMLElement, locked: (busy: boolean) => void) => Promise<void>) {
  const open = button('열기'), container = el('div', { hidden: true }) as HTMLElement;
  open.setAttribute('aria-expanded', 'false');
  open.onclick = async () => {
    container.hidden = !container.hidden;
    open.textContent = container.hidden ? '열기' : '닫기';
    open.setAttribute('aria-expanded', String(!container.hidden));
    // 새로 열 때마다 다시 확인한다. 닫은 뒤 도착한 응답은 이전 묶음 안에서만 처리된다.
    const host = el('div', { class: 'ag-rts' }, empty('불러오는 중입니다.'));
    replaceKids(container, container.hidden ? null : host);
    if (container.hidden) return;
    try {
      await load(host, value => { if (container.contains(host)) open.disabled = value; });
    } catch (error) {
      replaceKids(host, empty((error as { status?: number }).status === 403
        ? '볼 권한이 없습니다.' : '불러오지 못했습니다. 닫은 뒤 다시 열어 주세요.'));
    }
  };
  return tile('w3', head(title, 'note', '', open), container);
}

export const leaderManager = (): HTMLElement => panel('기억 검토', async (host, lock) => {
  const path = '/api/ui/record/memory/leader';
  const show = (data: Leader): void => {
    const options = data.agents.map(a => ({ label: a.name, value: a.key }));
    if (!data.leader) options.unshift({ value: '', label: '선택하세요' });
    const leader = sel(options, data.leader || '', '검토 리더');
    const scope = sel([{ value: 'all', label: '리더를 제외한 전체' }, { value: 'pick', label: '직접 선택' }],
      data.targets === null ? 'all' : 'pick', '검토 대상');
    const results = sel([{ value: 'sponsor', label: '책임자가 같은 담당만' }, { value: 'targets', label: '검토 대상 전체' }], data.results, '업무 결과');
    const save = button('저장', true), chosen = new Set(data.targets ?? []);
    const targets = el('div', { class: 'ag-list' });
    const status = el('div', { role: 'status', class: 'ag-mute' });
    const selected = () => scope.value === 'all' ? null : data.agents.filter(a => a.key !== leader.value && chosen.has(a.key)).map(a => a.key);
    const update = (): void => {
      save.disabled = !leader.value || (leader.value === data.leader && results.value === data.results && JSON.stringify(selected()) === JSON.stringify(data.targets));
      status.textContent = '';
    };
    const choices = (): void => {
      replaceKids(targets, scope.value === 'pick' ? data.agents.filter(a => a.key !== leader.value).map(a => {
        const check = el('input', { type: 'checkbox', 'aria-label': a.name }) as HTMLInputElement;
        check.checked = chosen.has(a.key);
        check.onchange = () => { if (check.checked) chosen.add(a.key); else chosen.delete(a.key); update(); };
        return el('label', { class: 'ag-li' }, check, a.name);
      }) : null);
      update();
    };
    // 열어 둔 결과 범위는 그 리더에게 준 것이다. 다른 리더를 고르면 좁은 값에서 다시 정한다.
    leader.onchange = () => { results.value = leader.value === data.leader ? data.results : 'sponsor'; choices(); };
    scope.onchange = choices;
    results.onchange = update;
    save.onclick = async () => {
      const setting = { version: data.version, leader: leader.value, targets: selected(), results: results.value };
      const fields = host.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>('input,button,select');
      fields.forEach(f => { f.disabled = true; });
      lock(true);
      try {
        const name = leader.selectedOptions[0].textContent;
        const who = setting.targets === null ? '리더를 제외한 모든 에이전트' : '선택한 에이전트 ' + setting.targets.length + '명';
        if (!await confirmDialog({ title: '기억 검토 설정을 바꿀까요?', message: '리더는 ' + name + '입니다. 검토 대상은 ' + who + '입니다. '
          + (setting.results === 'targets' ? '재확인할 때 검토 대상 전체의 업무 결과를 읽습니다.' : '재확인할 때 리더와 책임자가 같은 담당의 업무 결과만 읽습니다.'),
          confirmText: '저장', cancelText: '취소' })) return;
        const next = await api(path, { method: 'POST', body: JSON.stringify({ setting }) });
        show(next);
        toast('기억 검토 설정을 저장했습니다.');
      } catch (error) {
        const code = (error as { status?: number }).status;
        status.textContent = code === 409 ? '설정이 바뀌었습니다. 닫은 뒤 다시 열어 주세요.'
          : code === 403 ? '설정을 바꿀 권한이 없습니다.' : '저장하지 못했습니다. 다시 시도하세요.';
      } finally {
        fields.forEach(f => { f.disabled = false; });
        lock(false);
      }
    };
    replaceKids(host, el('div', { class: 'ag-f-row' }, lab('리더', leader), lab('검토 대상', scope), lab('업무 결과', results)),
      targets, status, el('div', { class: 'ag-duty-actions' }, save));
    choices();
  };
  show(await api(path, { cache: 'no-store' }));
});

type RunFact = { run: string; state: string; duty: string | null; started_at: string; ended_at: string | null };
type Opinion = {
  id: number; memory_title: string; memory_version: number; leader_name: string; created_at: string;
  feedback: { observation: string; suggestion: string; recheck: string; evidence_run_id?: string | null };
  reply?: { state: string; reason: string } | null; replied_at?: string | null;
  follow_up?: { state: string; observation: string; evidence_run_id: string } | null; verified_at?: string | null;
};
type Check = { leader: { key: string; name: string } | null; targets: { key: string; name: string }[]; why: string | null };
const RUN_STATE: Record<string, string> = { queued: '대기', starting: '시작 중', running: '실행 중', waiting: '응답 대기', resuming: '재개 중',
  done: '완료', failed: '실패', cancelled: '취소' };
const ANSWER: Record<string, string> = { accept: '수용', hold: '보류', disagree: '다른 의견' };
const RESULT: Record<string, string> = { improved: '개선', unchanged: '변화 없음', regressed: '악화' };
const CHECK_STOP: Record<string, string> = {
  no_leader: '활동 중인 리더가 없습니다. 「공통 설정」의 «기억 검토»에서 정합니다.',
  not_target: '리더의 검토 대상이 아닙니다. 대상은 「공통 설정」의 «기억 검토»에서 정합니다.',
  not_sponsor: '점검은 리더의 책임자나 관리자가 시작합니다.',
  not_requester: '리더가 내 요청을 받지 않습니다. 리더의 설정에서 요청할 수 있는 사람에 더해야 시작할 수 있습니다.',
};

/** 의견 한 건과 그 답변·재확인·근거 실행. 실행 이력 창은 그 실행을 볼 수 있는 책임자에게만 단추를 준다. */
function opinionCard(o: Opinion, runs: Map<string, RunFact>, openable: boolean): HTMLElement {
  const evidence = (title: string, id?: string | null) => {
    if (!id) return null;
    const run = runs.get(id);
    return el('p', {}, title + ': ' + (run ? [run.duty, RUN_STATE[run.state] ?? run.state, dayLabel(run.ended_at ?? run.started_at)].filter(Boolean).join(' · ') : id) + ' ',
      openable && run ? el('button', { type: 'button', class: 'ag-link', 'aria-label': title + ' 열기', onclick: () => openSessionRuns({ run: id }) }, '열기') : null);
  };
  return el('div', { class: 'ag-note' },
    el('strong', {}, o.memory_title),
    el('p', {}, [o.leader_name, dayLabel(o.created_at), o.memory_version + '판'].filter(Boolean).join(' · ')),
    el('p', {}, '관찰: ' + o.feedback.observation),
    el('p', {}, '제안: ' + o.feedback.suggestion),
    el('p', {}, '다음에 확인할 것: ' + o.feedback.recheck),
    evidence('근거 실행', o.feedback.evidence_run_id),
    el('p', {}, o.reply ? '답변: ' + (ANSWER[o.reply.state] ?? o.reply.state) + ' · ' + dayLabel(o.replied_at) + ' · ' + o.reply.reason : '답변: 아직 없습니다.'),
    o.follow_up ? el('p', {}, '재확인: ' + (RESULT[o.follow_up.state] ?? o.follow_up.state) + ' · ' + dayLabel(o.verified_at) + ' · ' + o.follow_up.observation) : null,
    evidence('재확인한 실행', o.follow_up?.evidence_run_id));
}

/** 리더의 점검을 대상과 목적을 정해 시작한다. 대상은 서버가 지금 시작할 수 있다고 답한 담당뿐이다. */
function checkForm(agent: string, check: Check, lock: (busy: boolean) => void): HTMLElement {
  if (check.why || !check.leader || !check.targets.length) return el('p', { class: 'ag-mute' }, CHECK_STOP[check.why ?? ''] ?? '지금은 점검을 시작할 수 없습니다.');
  const target = sel(check.targets.map(t => ({ value: t.key, label: t.name })), check.targets[0].key, '점검 대상');
  const purpose = el('input', { class: 'ag-in', maxlength: '500', 'aria-label': '점검 목적', placeholder: '예: 같은 실수가 되풀이되는지 확인' }) as HTMLInputElement;
  const start = button('점검 시작', true), status = el('div', { role: 'status', class: 'ag-mute' });
  start.disabled = true;
  purpose.oninput = () => { start.disabled = !purpose.value.trim(); };
  start.onclick = async () => {
    start.disabled = purpose.disabled = target.disabled = true;
    lock(true);
    status.textContent = '';
    try {
      const { run } = await api('/api/ui/record/memory/check', { method: 'POST',
        body: JSON.stringify({ agent, target: target.value, purpose: purpose.value.trim() }) });
      purpose.value = '';
      replaceKids(status, check.leader!.name + '의 점검을 시작했습니다. 끝난 뒤 이 화면을 다시 열면 의견이 보입니다. ',
        el('button', { type: 'button', class: 'ag-link', onclick: () => openSessionRuns({ run: run.id }) }, '실행 보기'));
    } catch (error) {
      status.textContent = (error as { status?: number }).status === 403 ? '점검을 시작할 권한이 없습니다.' : '점검을 시작하지 못했습니다. ' + errText(error);
    } finally {
      purpose.disabled = target.disabled = false;
      start.disabled = !purpose.value.trim();
      lock(false);
    }
  };
  return el('div', { class: 'ag-rts' },
    el('div', { class: 'ag-f-row' }, lab('점검 목적', purpose), lab('점검 대상', target), lab('리더', el('span', {}, check.leader.name))),
    status, el('div', { class: 'ag-duty-actions' }, start));
}

const reviewStatus = (agent: string): HTMLElement => panel('리더 검토 현황', async (host, lock) => {
  const query = new URLSearchParams({ agent });
  const progress = await api('/api/ui/record/memory/progress?' + query, { cache: 'no-store' });
  const names = { feedback: '의견', answered: '응답', verified: '재확인', improved: '개선', pending: '대기' };
  const form = el('div', {}), opinions = el('div', { class: 'ag-rts' }), more = button('더 보기');
  const status = el('div', { role: 'status', class: 'ag-mute' });
  replaceKids(host, el('div', { class: 'ag-list cols' }, Object.entries(names).map(([key, title]) =>
    el('div', { class: 'ag-li' }, el('strong', {}, title), el('span', {},
      Number.isSafeInteger(progress?.[key]) ? progress[key] + '건' : '확인 불가')))), form, opinions, status, more);
  let before = 0;
  const read = async () => {
    more.hidden = true;
    status.textContent = '의견을 불러오는 중입니다.';
    try {
      const page: { feedback: Opinion[]; next_feedback_before_id: number | null; runs: RunFact[]; runs_open: boolean } =
        await api('/api/ui/record/memory/opinions?' + new URLSearchParams({ agent, ...(before ? { before_id: String(before) } : {}) }), { cache: 'no-store' });
      const runs = new Map(page.runs.map(r => [r.run, r]));
      for (const o of page.feedback) opinions.append(opinionCard(o, runs, page.runs_open));
      before = page.next_feedback_before_id ?? 0;
      more.hidden = !before;
      const unseen = Number(progress?.feedback) - opinions.children.length;
      status.textContent = !before && unseen > 0 ? '근거 자료를 볼 권한이 없는 의견 ' + unseen + '건은 표시하지 않습니다.' : '';
    } catch {
      more.hidden = false;
      status.textContent = '의견을 불러오지 못했습니다. 「더 보기」를 눌러 다시 시도하세요.';
    }
  };
  more.onclick = () => { void read(); };
  await Promise.all([read(), api('/api/ui/record/memory/check?' + query, { cache: 'no-store' })
    .then((check: Check) => { replaceKids(form, checkForm(agent, check, lock)); })
    .catch(() => { replaceKids(form, el('p', { class: 'ag-mute' }, '점검을 시작할 수 있는지 확인하지 못했습니다. 닫은 뒤 다시 열어 주세요.')); })]);
});

type Entry = {
  name: string; title: string; body_md?: string; version?: number; pinned?: boolean; origin?: string; can_pin?: boolean;
};
/** 승인을 거쳐 기억으로 옮긴 글의 종류. 담당이 스스로 남긴 기억에는 붙이지 않는다. */
const ORIGIN: Record<string, string> = { instruction: '업무 지침', principle: '업무 원칙', belief: '판단 기준' };
/** 기억 목록이 읽는 곳. 찾기·읽기·수정 이력·고정은 두 목록이 같다. */
interface MemorySource {
  list: (page: { q: string; limit: string; offset: string }) => Promise<{ entries: Entry[]; has_more: boolean }>;
  read: (name: string) => Promise<string | undefined>;
  shows: (item: Entry) => boolean;
  mayPin: (item: Entry) => boolean;
}

/** 책임자와 관리자에게만 여는 두 판 — 담당의 독립 업무 기억과 리더의 검토. app.ts 가 «기억과 성장» 에서 부른다. */
export const memoryProgress = (agent: string): HTMLElement[] => {
  const path = '/api/ui/record/memory/work?';
  return [memoryList('업무 기억', agent, {
    list: ({ q, offset }) => api(path + new URLSearchParams({ agent, offset, ...(q ? { q } : {}) }), { cache: 'no-store' }),
    read: async name => (await api(path + new URLSearchParams({ agent, name }), { cache: 'no-store' }))?.entries?.[0]?.body_md,
    shows: () => true, mayPin: item => item.can_pin === true,
  }), reviewStatus(agent)];
};

/** stopped = 멈추거나 물러난 담당. 읽기만 한다. */
export const personalMemory = (agent: string, stopped = false): HTMLElement => {
  const query = new URLSearchParams({ memory_of: agent });
  return memoryList('나와 대화하며 남긴 기억', agent, {
    list: ({ q, limit, offset }) => api('/api/ui/knowledge?' + new URLSearchParams({ memory_of: agent, memory: 'true', light: 'true', limit, offset,
      ...(q ? { q } : {}) }), { cache: 'no-store' }),
    read: async name => (await api('/api/ui/knowledge/' + encodeURIComponent(name) + '?' + query, { cache: 'no-store' }))?.knowledge?.body_md,
    shows: item => !item.origin || item.origin === 'memory', mayPin: item => item.origin === 'memory' && !stopped,
  });
};

const memoryList = (title: string, agent: string, source: MemorySource): HTMLElement => panel(title, async (host, lock) => {
  const list = el('div', { class: 'ag-list' });
  const more = button('더 보기'), search = button('검색');
  const field = el('input', { class: 'ag-in', type: 'search', 'aria-label': '기억 검색', placeholder: '이름이나 내용으로 찾기' }) as HTMLInputElement;
  const status = el('div', { role: 'status', class: 'ag-mute' });
  let offset = 0, word = '', serial = 0;
  let saving = false;
  const itemRow = (item: Entry) => {
    const read = button('읽기'), history = button('수정 이력'), pin = button(item.pinned ? '고정 해제' : '고정');
    const body = el('div', { class: 'ag-memory-text', hidden: true }) as HTMLElement;
    const known = Number.isSafeInteger(item.version) && Number(item.version) > 0;
    const own = source.mayPin(item);
    const note = [ORIGIN[item.origin ?? ''], item.pinned ? '고정됨' : ''].filter(Boolean).join(' · ');
    const box = el('div', {});
    let request = 0;
    const expand = async (past: boolean) => {
      const current = ++request;
      const active = past ? history : read;
      const show = active.getAttribute('aria-expanded') !== 'true';
      body.hidden = !show;
      body.replaceChildren();
      for (const b of [read, history]) {
        const opened = b === active && show;
        b.textContent = opened ? '닫기' : b === read ? '읽기' : '수정 이력';
        b.setAttribute('aria-expanded', String(opened));
      }
      if (!show) return;
      body.textContent = '불러오는 중입니다.';
      try {
        if (past) {
          const older = button('이전 판 더 보기'), versions = el('div', {});
          const load = async (before?: number): Promise<number> => {
            const data = await api('/api/ui/record/memory/history?' + new URLSearchParams({ agent, name: item.name,
              ...(before ? { before_version: String(before) } : {}) }), { cache: 'no-store' });
            if (data?.name !== item.name || !Array.isArray(data?.versions)) throw new Error();
            if (current !== request || !body.isConnected) return 0;
            versions.append(...data.versions.map((v: Entry & { updated_at: string }) => el('div', { class: 'ag-memory-version' },
              el('strong', {}, [v.title, String(v.version) + '판', v.pinned ? '고정' : '', v.updated_at?.slice(0, 10)].filter(Boolean).join(' · ')),
              el('div', {}, v.body_md))));
            const next = Number(data.next_before_version);
            older.hidden = !next;
            older.onclick = async () => {
              older.disabled = true;
              try { await load(next); } catch { toast('이전 판을 불러오지 못했습니다. 잠시 뒤 다시 누르세요.', true); }
              older.disabled = false;
            };
            return data.versions.length;
          };
          const count = await load();
          if (current !== request || !body.isConnected) return;
          if (count) body.replaceChildren(versions, older);
          else body.textContent = '수정 이력이 없습니다.';
        } else {
          const text = await source.read(item.name);
          if (current !== request || !body.isConnected) return;
          if (typeof text !== 'string') throw new Error();
          body.textContent = text;
        }
      } catch {
        if (current === request) body.textContent = past ? '이 기억의 이력을 읽을 수 없습니다.' : '이 기억을 읽을 수 없습니다.';
      }
    };
    read.onclick = () => { void expand(false); };
    history.onclick = () => { void expand(true); };
    read.setAttribute('aria-expanded', 'false');
    history.setAttribute('aria-expanded', 'false');
    pin.onclick = async () => {
      if (saving || !known || !own) return;
      saving = true;
      lock(true);
      pin.disabled = search.disabled = more.disabled = true;
      try {
        await api('/api/ui/record/memory/pin', {
          method: 'POST', body: JSON.stringify({ agent, name: item.name, expected_version: item.version, pinned: !item.pinned }),
        });
        await page(true);
      } catch (error) {
        const code = (error as { status?: number }).status;
        if (code === 403) list.replaceChildren();
        status.textContent = code === 409 ? '기억이 바뀌었습니다. 다시 검색한 뒤 확인하세요.'
          : code === 403 ? '이 기억을 고정할 권한이 없습니다.' : '고정 상태를 바꾸지 못했습니다. 다시 시도하세요.';
      } finally {
        pin.disabled = search.disabled = more.disabled = false;
        saving = false;
        lock(false);
      }
    };
    box.append(el('div', { class: 'ag-li ag-grant ag-memory-row' },
      el('span', {}, el('strong', {}, item.title), note ? el('small', {}, note) : null),
      el('div', { class: 'ag-duty-actions' }, read, known ? history : null, known && own ? pin : null)), body);
    return box;
  };
  const page = async (reset: boolean) => {
    const sequence = ++serial;
    if (reset) { offset = 0; list.replaceChildren(); }
    more.disabled = true;
    status.textContent = '기억을 불러오는 중입니다.';
    try {
      const data = await source.list({ q: word, limit: '10', offset: String(offset) });
      if (sequence !== serial || !host.isConnected) return;
      if (!Array.isArray(data?.entries)) throw new Error();
      for (const item of data.entries) if (source.shows(item)) list.append(itemRow(item));
      offset += data.entries.length;
      status.textContent = list.children.length ? '' : word ? '검색어에 맞는 기억이 없습니다.' : '아직 남긴 기억이 없습니다.';
      more.hidden = !data.has_more;
    } catch (error) {
      if (sequence !== serial) return;
      const code = (error as { status?: number }).status;
      if ([401, 403, 404].includes(code || 0)) {
        list.replaceChildren();
        more.hidden = true;
        status.textContent = '이 기억 목록을 볼 수 없습니다.';
      } else status.textContent = '기억 목록을 불러오지 못했습니다. 다시 검색하세요.';
    } finally { if (sequence === serial) more.disabled = false; }
  };
  more.hidden = true;
  more.onclick = () => { void page(false); };
  search.onclick = () => { word = field.value.trim(); void page(true); };
  field.onkeydown = e => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); search.click(); }
  };
  replaceKids(host, el('div', { class: 'ag-f-row ag-memory-search' }, field, search), status, list, more);
  await page(true);
});
