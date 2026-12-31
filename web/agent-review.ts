// 과업 창과 지식 화면에서 연결된 담당에게 검토를 맡기고 답을 본다. 맡길 담당이 없고 맡긴 적도 없으면 보이지 않는다.
//  누가 맡는지는 에이전트 화면의 업무와 호출 규칙이 정한다. 여기서는 고르고 맡기기만 한다.
import { api, el, relTime, renderMarkdown } from './core.js';

type State = 'waiting' | 'running' | 'asking' | 'done' | 'failed' | 'canceled';
interface Taker { agent: string; name: string; duty: string; title: string }
interface Latest { id: string; name: string; state: State; requested_at: string; ended_at: string | null; result: string | null; note: string | null }
interface View { agents: Taker[]; latest: Latest | null }

const STATES: Record<State, string> = {
  waiting: '시작 대기', running: '검토 중', asking: '승인 · 답변 대기', done: '검토 완료', failed: '실패', canceled: '취소됨',
};
const OPEN: readonly State[] = ['waiting', 'running', 'asking'];
const LOOKS = {
  task: { box: 'pjv-tm-block pjv-tm-review', head: 'pjv-tm-block-head', title: 'pjv-tm-block-title' },
  knowledge: { box: 'kn-projlinks', head: 'sec-label sec-label-row', title: '' },
};
const POLL_MS = 5000;

/** url = 그 과업이나 지식의 검토 주소. ended = 맡긴 검토가 끝났을 때(과업의 실행 결과를 다시 읽는다). */
export function agentReview(url: string, look: keyof typeof LOOKS, ended?: () => void): HTMLElement {
  const css = LOOKS[look];
  const button: HTMLButtonElement = el('button', { type: 'button', class: 'btn btn-ghost btn-sm' });
  const body = el('div', { class: 'agent-review' });
  const message = el('div', { class: 'agent-review-note', role: 'status' });
  const box = el('section', { class: css.box, hidden: true },
    el('div', { class: css.head }, el('span', { class: css.title, text: '에이전트 검토' }), button), body, message);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting = false;
  let picked = '';

  const show = (view: View) => {
    const { agents, latest } = view, open = !!latest && OPEN.includes(latest.state);
    if (waiting && !open) ended?.();
    waiting = open;
    box.hidden = !agents.length && !latest;
    const keys = agents.map((a) => JSON.stringify([a.agent, a.duty]));
    if (!keys.includes(picked)) picked = keys[0] ?? '';
    const pick = agents.length > 1 && !open
      ? el('select', { class: 'pjv-tm-linktype-sel', 'aria-label': '맡길 담당', onchange: (e: Event) => { picked = (e.target as HTMLSelectElement).value; } },
        ...agents.map((a, i) => el('option', { value: keys[i], text: a.name + ' · ' + a.title })))
      : null;
    if (pick) pick.value = picked;
    const at = latest?.ended_at || latest?.requested_at;
    body.replaceChildren(...[
      pick || (!latest && agents[0] ? el('div', { class: 'agent-review-row' }, el('span', { text: agents[0].name }), el('span', { text: agents[0].title })) : null),
      latest ? el('div', { class: 'agent-review-row' }, el('span', { text: latest.name }), el('span', { text: STATES[latest.state] || '확인 필요' }),
        at ? el('time', { datetime: at, title: at, text: relTime(at) }) : null) : null,
      latest?.result ? el('div', { class: 'agent-review-text' }, renderMarkdown(latest.result)) : null,
      latest?.note ? el('div', { class: 'agent-review-note', text: latest.note }) : null,
    ].filter(Boolean));
    button.hidden = !open && !agents.length;
    button.textContent = open ? '요청 취소' : latest ? '다시 요청' : '검토 요청';
    clearTimeout(timer);
    if (open) timer = setTimeout(() => void load(), POLL_MS);
  };
  const load = async () => {
    if (waiting && !box.isConnected) return;
    if (waiting && document.hidden) { timer = setTimeout(() => void load(), POLL_MS); return; }
    try {
      const view: View = await api(url, { cache: 'no-store' });
      if (!Array.isArray(view?.agents)) throw new Error();
      show(view);
    } catch (e: any) {
      if (e?.status === 403 || e?.status === 404) { box.remove(); return; }
      // 처음부터 읽지 못했으면 없는 듯 두지 않고 다시 읽을 수 있게 한다.
      box.hidden = false;
      button.hidden = !waiting;
      message.replaceChildren('검토 상태를 불러오지 못했습니다. ', el('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '다시 시도', onclick: () => { message.textContent = ''; void load(); } }));
    }
  };
  button.addEventListener('click', async () => {
    const [agent, duty] = picked ? JSON.parse(picked) as [string, string] : [];
    button.disabled = true;
    message.textContent = '';
    try {
      show(await api(url, { method: 'POST', body: JSON.stringify(waiting ? { cancel: true } : { agent, duty }) }));
    } catch (e: any) {
      const why = e?.message || (waiting ? '요청을 취소하지 못했습니다.' : '검토를 요청하지 못했습니다.');
      await load();
      message.textContent = why;
    } finally {
      button.disabled = false;
      if (button.isConnected && !button.hidden) button.focus();
    }
  });
  void load();
  return box;
}
