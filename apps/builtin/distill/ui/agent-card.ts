// agent-card.ts — 증류를 맡은 에이전트(#6744): 업무 목록 맨 위의 카드 한 장과 담당 바꾸기.
//  비어 있거나 물러난 담당을 바꿀 때만 새 담당 생성도 고를 수 있다. 조회·취소만으로 생성하지 않는다.
import { confirmDialog, el, toast } from '@lively/ui';
import { api, featureOn, hasScope, personFace } from '@lively/shell';

interface InCharge { key: string; name: string; stage: string; member: string | null }

const face = (a: { key: string; name: string; member?: string | null }): HTMLElement => personFace(a.member || 'agent-' + a.key, 'pava dsl-ag-face', a.name);

/** 담당 에이전트가 멈춰 기다리는 업무인가(서버가 적어 준다). 꺼진 업무가 아니다: 다시 일하게 하면 그대로 돈다. */
export const isWaiting = (duty: { waiting?: boolean } | null | undefined): boolean => duty?.waiting === true;

/**
 * 설정을 저장한다. 기다리는 업무를 켜 둔 채 저장하면 켜고 끔을 싣지 않는다(그대로 기다린다).
 *  끄는 저장은 끄라는 말을 한 번 더 보낸다 — 서버는 켜고 끔만 온 저장을 끄라는 말로 읽는다(agent/in-charge.ts takeOn).
 *  이 화면을 연 뒤에 에이전트가 멈췄을 수 있어, 화면이 아는 기다림(waiting)을 보지 않고 늘 보낸다.
 */
export async function saveDuty(path: string, duty: { id: number; waiting?: boolean } | null | undefined, body: Record<string, unknown>): Promise<any> {
  const { enabled, ...rest } = body, off = enabled === false;
  const saved = await api(path, { method: 'POST', body: JSON.stringify(isWaiting(duty) && !off ? rest : body) });
  if (duty && off) { await api(path, { method: 'POST', body: JSON.stringify({ id: duty.id, enabled: false }) }); duty.waiting = false; }
  return saved;
}

export function agentCard(agent: InCharge | null | undefined, rerender: () => void): HTMLElement | null {
  if (!agent || agent.stage === 'retired') {
    if (!featureOn('agent_record') || !hasScope('admin')) return null;
    return el('section', { class: 'dsl-ag', 'aria-label': '담당 에이전트' },
      el('div', { class: 'dsl-ag-main' },
        el('p', { class: 'dsl-ag-t' }, agent?.name || '담당 에이전트', el('span', { class: 'cxc-tag', text: agent ? '물러남' : '미지정' }))),
      el('div', { class: 'cxc-acts' },
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: agent ? '담당 변경' : '담당 지정',
          onclick: () => { void changeAgent(agent, rerender); } })));
  }
  const paused = agent.stage === 'paused';
  const page = '#/agents/' + encodeURIComponent(agent.key);
  return el('section', { class: 'dsl-ag' + (paused ? ' is-paused' : ''), 'aria-label': '담당 에이전트' }, face(agent),
    el('div', { class: 'dsl-ag-main' },
      el('p', { class: 'dsl-ag-t' }, el('a', { class: 'cxc-name', href: page, text: agent.name }), el('span', { class: 'cxc-tag', text: paused ? '멈춤' : '담당 에이전트' })),
      el('p', { class: 'dsl-ag-d', text: paused
        ? '이 에이전트가 멈춰 있어 증류도 기다리고 있습니다. 다시 일하게 하면 그동안 쌓인 자료부터 읽습니다.'
        : '아래 증류 업무를 맡고 있습니다. 이 에이전트를 멈추면 증류도 멈추고, 자료는 사라지지 않고 기다립니다.' })),
    el('div', { class: 'cxc-acts' },
      paused ? el('a', { class: 'btn btn-primary btn-sm', href: page + '?tab=settings', text: '다시 일하게 하기' }) : null,
      hasScope('admin') ? el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '담당 바꾸기', onclick: () => { void changeAgent(agent, rerender); } }) : null));
}

async function changeAgent(now: InCharge | null | undefined, rerender: () => void): Promise<void> {
  let agents: Array<{ key: string; name: string; stage: string; charter_md?: string | null }>;
  try { agents = ((await api('/api/ui/record/agents')).agents || []).filter((a) => a.stage !== 'retired'); }
  catch { toast('담당 후보를 불러오지 못했습니다. 다시 시도하세요.', true); return; }
  const current = now?.stage === 'retired' ? '' : now?.key ?? '';
  let picked: string | null = current; // null은 관리자가 새 담당 만들기를 직접 고른 경우만 쓴다.
  const list = el('div', { class: 'dsl-ag-list', role: 'radiogroup', 'aria-label': '증류를 맡을 에이전트' }, ...agents.map((a) => el('label', { class: 'dsl-ag-opt' + (a.stage === 'paused' ? ' is-off' : '') },
    el('input', { type: 'radio', name: 'dsl-agent', value: a.key, ...(a.key === current ? { checked: true } : {}), ...(a.stage === 'paused' && a.key !== current ? { disabled: true } : {}), onchange: () => { picked = a.key; } }),
    el('span', { 'aria-hidden': 'true' }, face(a)), el('span', { class: 'dsl-ag-opt-t' }, el('b', { text: a.name }),
      el('small', { text: a.stage === 'paused' ? '멈춰 있습니다. 다시 일하게 한 뒤에 맡길 수 있습니다' : a.key === current ? '지금 담당' : String(a.charter_md || '').split('\n')[0] })))));
  if (!current) list.prepend(el('label', { class: 'dsl-ag-opt' },
    el('input', { type: 'radio', name: 'dsl-agent', value: '', 'data-initial-setup': '1', onchange: () => { picked = null; } }),
    el('span', { class: 'dsl-ag-opt-t' }, el('b', { text: '지식 정리 담당 만들기' }),
      el('small', { text: '새 에이전트가 이 웍스의 증류 업무를 맡습니다.' }))));
  const create = el('a', { class: 'cxc-name', href: '#/agents', text: '에이전트 앱에서 새 담당 만들기' }) as HTMLAnchorElement;
  create.onclick = () => create.closest('.ov-confirm')?.querySelector<HTMLButtonElement>('.ov-confirm-acts .btn-ghost')?.click();
  const extra = el('div', { class: 'dsl-ag-choice' }, list, create);
  const ok = await confirmDialog({ title: '증류를 맡을 에이전트',
    message: !current ? '고른 에이전트가 아래 증류 업무를 모두 맡습니다. 업무의 기준과 실행 계정, 자동 실행 설정은 유지됩니다.'
      : agents.some(a => a.stage !== 'paused') ? '맡은 업무가 모두 고른 에이전트에게 넘어갑니다. 업무의 기준과 실행 계정, 자동 실행은 그대로라 증류 결과는 달라지지 않습니다.'
      : '지금 증류를 맡을 수 있는 에이전트가 없습니다. 에이전트 앱에서 담당을 추가하세요.',
    extra, confirmText: '이 에이전트에게 맡기기' });
  if (!ok || picked === '' || picked === current) return;
  const setup = picked === null;
  if (setup && (current || !await confirmDialog({
    title: '지식 정리 담당을 만들까요?',
    message: '에이전트를 만들고 이 웍스의 증류 업무와 분류 업무를 맡깁니다. 기존 업무 설정은 유지됩니다.',
    confirmText: '만들고 맡기기',
  }))) return;
  try {
    const r = await api('/api/ui/org/distillers/agent', { method: 'POST',
      body: JSON.stringify(setup ? { initial_setup: true } : { key: picked }) });
    toast(setup ? '새 담당에게 증류 업무를 맡겼습니다.' : `증류 담당을 [${r.agent?.name || picked}](으)로 바꿨습니다.`);
    rerender();
  } catch (e) {
    if (setup) {
      const status = (e as { status?: number }).status;
      toast(status === 403 ? '관리자 계정으로 로그인한 뒤 새 담당을 만들어 주세요.'
        : status === 409 ? '담당이나 에이전트 설정이 바뀌었습니다. 새로고침한 뒤 확인하세요.'
        : '새 담당을 지정했는지 확인하지 못했습니다. 새로고침한 뒤 담당을 확인하세요.', true);
    } else toast('증류 담당을 바꾸지 못했습니다. ' + (e as Error).message, true);
  }
}
