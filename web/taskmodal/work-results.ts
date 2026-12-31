// 과업에는 담당이 남긴 결과와 완료 판단만 표시한다. 연결한 실행의 대화나 비공개 본문은 읽지 않는다.
import { api, el, relTime } from '../core.js';

type Rule = 'review' | 'checklist';
type Result = {
  run_id: string;
  agent: string;
  state: string;
  ended_at: string;
  proof: 'recorded' | 'review' | 'completed' | 'failed' | 'restricted';
  checks: number;
  total: number;
};
type Page = { completion: Rule; can_configure: boolean; results: Result[]; more: boolean };

const proofLabel = {
  recorded: '결과 기록', review: '검토 필요', completed: '과업 완료', failed: '실행 실패',
  restricted: '담당에게 이 과업의 권한이 없거나 답변의 공개 범위가 달라 결과를 표시하지 않습니다.',
};
const rules = { review: '검토 후 직접 완료', checklist: '조건을 충족하면 자동 완료' };
const condition = '완료 권한이 있는 담당자가 결과를 남기고 체크리스트의 모든 항목을 확인하면 과업을 완료합니다. 확인할 항목이 하나 이상 있어야 합니다.';

function resultRow(row: Result) {
  if (row.proof === 'restricted') return el('div', { class: 'pjv-tm-work-row', text: proofLabel.restricted });
  return el('div', { class: 'pjv-tm-work-row' },
    el('span', { text: row.agent }),
    el('span', { text: proofLabel[row.proof] || '확인 필요' }),
    row.total ? el('span', { text: '확인 ' + row.checks + '/' + row.total }) : null,
    row.ended_at ? el('time', { datetime: row.ended_at, title: row.ended_at, text: relTime(row.ended_at) }) : null);
}

function completionRule(url: string, data: Page) {
  let current = data.completion;
  const name = el('span', { text: '완료 기준' });
  if (!data.can_configure) return el('div', { class: 'pjv-tm-work-row' }, name, el('span', { text: rules[current] }));
  const input: HTMLSelectElement = el('select', { class: 'pjv-tm-linktype-sel', 'aria-label': '완료 기준' },
    ...Object.entries(rules).map(([value, text]) => el('option', { value, text })));
  input.value = current;
  const hint = el('div', { class: 'pjv-tm-work-hint' });
  const message = el('div', { role: 'status' });
  const sync = () => {
    hint.textContent = input.value === 'checklist' ? condition : '';
    save.hidden = input.value === current;
    message.textContent = '';
  };
  const save: HTMLButtonElement = el('button', { type: 'button', class: 'pjv-tm-block-add', text: '저장', onclick: async () => {
    const completion = input.value as Rule;
    input.disabled = save.disabled = true;
    try {
      await api(url + '/completion-rule', { method: 'POST', body: JSON.stringify({ completion }) });
      current = completion;
      sync();
      message.textContent = '완료 기준을 저장했습니다.';
    } catch (e) {
      input.value = current;
      sync();
      message.textContent = e?.status === 403 ? '완료 기준을 변경할 권한이 없습니다.' : '완료 기준을 저장하지 못했습니다. 다시 시도하세요.';
    } finally {
      input.disabled = save.disabled = false;
      if (input.isConnected) input.focus();
    }
  } });
  input.addEventListener('change', sync);
  sync();
  return el('div', {}, el('div', { class: 'pjv-tm-work-row' }, name, input, save), hint, message);
}

export function taskWorkResults(taskId: number): HTMLElement {
  const url = '/api/ui/v6/tasks/' + taskId;
  const rule = el('div', {});
  const list = el('div', {});
  const next = el('div', {});
  const note = el('div', { role: 'status', text: '결과를 불러오는 중입니다.' });
  const section = el('section', { class: 'pjv-tm-block pjv-tm-work' },
    el('div', { class: 'pjv-tm-block-head' }, el('span', { class: 'pjv-tm-block-title', text: '에이전트 실행 결과' })),
    rule, list, note, next);
  const seen = new Set<string>();
  const load = async (page: number) => {
    next.replaceChildren();
    try {
      const data: Page = await api(url + '/work-results?page=' + page, { cache: 'no-store' });
      if (!section.isConnected) return;
      if (!Array.isArray(data?.results) || !['review', 'checklist'].includes(data.completion)) throw new Error();
      if (page === 1) rule.replaceChildren(completionRule(url, data));
      for (const row of data.results) {
        if (row.run_id && seen.has(row.run_id)) continue;
        if (row.run_id) seen.add(row.run_id);
        list.append(resultRow(row));
      }
      note.textContent = list.childNodes.length ? '' : '기록된 실행 결과가 없습니다.';
      if (data.more) next.append(el('button', { class: 'pjv-tm-block-add', type: 'button', text: '더 보기', onclick: () => load(page + 1) }));
    } catch (e) {
      if (e?.status === 403 || e?.status === 404) {
        section.remove();
        return;
      }
      note.textContent = '실행 결과를 불러오지 못했습니다.';
      next.append(el('button', { class: 'pjv-tm-block-add', type: 'button', text: '다시 시도', onclick: () => load(page) }));
    }
  };
  void load(1);
  return section;
}
