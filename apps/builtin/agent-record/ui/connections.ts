import { api } from '@lively/shell';
import { confirmDialog, el, replaceKids } from '@lively/ui';
import { dot, empty, errText, lab, sel } from './atoms.js';

export interface Connection {
  kind: string;
  key: string;
  label: string;
  on: boolean;
  reason: string | null;
  href?: string;
  duty?: string;
  enabled?: boolean;
  editable?: boolean;
  external?: boolean;
  match?: { on?: string; places?: string[]; text_has?: string; from_bot?: boolean; bots?: string[] };
  handover?: boolean;
  blocks_retirement?: boolean;
}

/** 슬랙 규칙이 받는 범위. 무엇으로 불리는지(멘션·글·다이렉트 메시지)는 slackConditions 가 앞에 붙인다. */
export function slackScope(match: Connection['match'], external?: boolean): string {
  const channel = match?.places?.length ? '채널 ' + match.places.length + '개' : match?.on === 'dm' ? '' : '모든 채널';
  return [match && channel, match?.text_has && '“' + match.text_has + '”가 들어 있는 글',
    match?.from_bot && (match.bots?.length ? '선택한 봇의 요청에 컴퓨터를 사용할 수 있습니다.'
      : '봇의 요청에는 라이블리 도구만 사용합니다.'),
    external && '외부 요청 허용'].filter(Boolean).join(' · ');
}

export function slackConditions(match: Connection['match'], external?: boolean): string {
  const action = match?.on === 'mention' ? '멘션' : match?.on === 'dm' ? '다이렉트 메시지' : '글';
  return [match && action, slackScope(match, external)].filter(Boolean).join(' · ');
}

function validConnectionLink(href: string): boolean {
  if (!href.startsWith('#/s/')) return /^#\/(?:agents|connect|automation|context|system|app)(?:[/?]|$)/.test(href);
  const id = href.slice(4);
  // 세션 주소는 서버가 접근을 확인한 식별자 한 칸만 받는다.
  try { return !!id && encodeURIComponent(decodeURIComponent(id)) === id; }
  catch { return false; }
}

interface ConnectionEditor {
  agent: string;
  revision?: string;
  /** 바꾼 뒤 서버가 전체를 돌려줘도 이 목록에 보이던 종류만 다시 그린다. */
  only?: (item: Connection) => boolean;
  /** 다른 사람이 먼저 바꿨거나 결과를 모를 때 목록을 다시 읽는다. */
  reload?: () => void;
}

/** 켜고 끄는 연결이 아니라 지금 있는 일과 맡은 역할이다. 켜짐을 붙이지 않고, 담당이 멈춰 처리하지 않을 때만 중지와 까닭을 보인다. */
const COUNTED: ReadonlySet<string> = new Set(['session', 'delegation', 'queue', 'task', 'memory_review', 'default']);

/** 호출 규칙의 작성 중인 내용과 별도로, 관리자에게 허용한 슬랙 원본만 바꾼다. */
export function connectionList(items: Connection[] = [], editor?: ConnectionEditor) {
  if (!items.length) return null;
  const list = el('div', { class: 'ag-list' });
  const action = (name: string) => el('button', { type: 'button', class: 'ag-btn' }, name) as HTMLButtonElement;
  const path = editor && '/api/ui/record/agents/' + encodeURIComponent(editor.agent);
  const draw = (rows: Connection[], revision?: string) => {
    const controls: HTMLButtonElement[] = [];
    const lock = (value: boolean) => { for (const b of controls) b.disabled = value; };
    replaceKids(list, rows.map(item => {
      const writable = item.kind === 'slack' && item.editable === true && typeof item.enabled === 'boolean'
        && path && revision;
      const link = !writable && item.href && validConnectionLink(item.href);
      const differs = typeof item.enabled === 'boolean' && item.enabled !== item.on;
      const state = [differs ? '원본 ' + (item.enabled ? '켜짐' : '꺼짐') : '',
        item.on ? COUNTED.has(item.kind) ? '' : '켜짐' : '중지', item.reason].filter(Boolean).join(' · ');
      const line = el(link ? 'a' : 'div', { class: 'ag-li' + (writable ? ' ag-grant' : ''), ...(link ? { href: item.href } : {}) },
        dot(item.on ? 'live' : 'off'), el('span', {}, el('strong', {}, item.label),
          item.kind === 'slack' && (item.match || item.external) ? el('small', {}, slackConditions(item.match, item.external)) : null,
          state ? el('small', {}, state) : null));
      if (!writable) return line;
      const toggle = action(item.enabled ? '끄기' : '켜기');
      controls.push(toggle);
      line.append(toggle);
      const box = el('div', {});
      toggle.onclick = () => {
        lock(true);
        const reason = el('input', { class: 'ag-in', type: 'text', 'aria-label': '슬랙 연결 변경 이유' }) as HTMLInputElement;
        const save = action('변경'), cancel = action('취소');
        const status = el('div', { class: 'ag-rt-s', role: 'status' });
        save.disabled = true;
        reason.oninput = () => {
          const text = reason.value.trim();
          save.disabled = !text || text.length > 500;
          status.textContent = text.length > 500 ? '변경 이유를 500자 이내로 적어 주세요.' : '';
        };
        cancel.onclick = () => { box.replaceChildren(); lock(false); toggle.focus(); };
        const enabled = !item.enabled;
        replaceKids(box,
          enabled && item.external ? el('p', { class: 'ag-mute' }, '이 연결을 켜면 워크스페이스 밖에서 보낸 요청도 받습니다.') : null,
          el('div', { class: 'ag-f-row' }, lab('슬랙 연결 ' + (enabled ? '켜는' : '끄는') + ' 이유', reason),
          cancel, save), status);
        reason.focus();
        save.onclick = async () => {
          if (save.disabled || !reason.value.trim() || reason.value.trim().length > 500) return;
          save.disabled = cancel.disabled = reason.disabled = true;
          try {
            const result = await api(path + '/connection', { method: 'POST', body: JSON.stringify({
              connection: item.key, revision, enabled, reason: reason.value.trim(),
            }) });
            if (result?.connection !== item.key || result.enabled !== enabled || !result.revision ||
                !Array.isArray(result.connections)) throw new Error();
            draw(editor?.only ? result.connections.filter(editor.only) : result.connections, result.revision);
          } catch (error: any) {
            cancel.disabled = false;
            if (error?.status === 400) {
              reason.disabled = false;
              status.textContent = error.message || '변경 이유를 확인하세요.';
            } else {
              const again = action('다시 불러오기');
              again.onclick = () => editor?.reload?.();
              const denied = error?.status === 403;
              replaceKids(status, denied ? '이 연결을 바꿀 권한이 없습니다.'
                : error?.status === 409 ? '연결 상태가 바뀌었습니다.' : '변경 여부를 확인하지 못했습니다.',
              !denied && editor?.reload ? again : null);
            }
          }
        };
      };
      return [line, box];
    }));
  };
  draw(items, editor?.revision);
  return list;
}

interface Impact {
  agent: string;
  revision: string;
  can_handover: boolean;
  connections: Connection[];
}
interface Successor { key: string; name: string; stage: string }

/** 사람이 확인한 연결만 이관한다. 이관과 은퇴는 별도 작업이며, 이관이 끝나면 영향을 다시 확인한다. */
export function retirementReview(agent: string, update: () => void) {
  const base = '/api/ui/record/agents/' + encodeURIComponent(agent);
  const view = el('div', { class: 'ag-rts', hidden: true }) as HTMLElement;
  let generation = 0, ready = false;
  const refresh = async (message?: string) => {
    const seq = ++generation;
    ready = false;
    update();
    view.replaceChildren(empty('남아 있는 업무와 호출을 확인하는 중입니다.'));
    try {
      const impact: Impact = await api(base + '/retirement', { cache: 'no-store' });
      if (generation !== seq) return;
      if (impact.agent !== agent || !impact.revision || !Array.isArray(impact.connections)) throw new Error();
      const items = impact.connections;
      const blocking = items.filter(c => c.blocks_retirement);
      const movable = items.filter(c => c.handover);
      const result = el('div', { class: 'ag-rt-s', role: 'status' }, message || '');
      replaceKids(view, el('strong', {}, '남아 있는 업무와 호출'),
        blocking.length ? empty('물러나기 전에 연결 ' + blocking.length + '건을 해제하거나 이관하세요.')
          : empty('은퇴를 막는 연결이 없습니다.'),
        connectionList(items.filter(c => !c.handover || !impact.can_handover)), result);
      ready = !blocking.length;
      update();
      if (!impact.can_handover || !movable.length) return;
      const candidates = await api('/api/ui/record/agents', { cache: 'no-store' });
      if (generation !== seq) return;
      const successors: Successor[] = (candidates?.agents || []).filter((a: Successor) =>
        a.key && a.key !== agent && ['working', 'probation', 'learning'].includes(a.stage));
      if (!successors.length) {
        view.append(connectionList(movable), empty('업무를 인수할 수 있는 에이전트가 없습니다.'));
        return;
      }
      const next = sel([{ label: '선택하세요', value: '' }, ...successors.map(a => ({ label: a.name, value: a.key }))], '', '후임 에이전트');
      const reason = el('input', { type: 'text', class: 'ag-in', 'aria-label': '인수인계 이유' }) as HTMLInputElement;
      const accept = el('button', { class: 'ag-btn', type: 'button', text: '인수인계', disabled: true }) as HTMLButtonElement;
      const selected = new Set<string>();
      const sync = () => { accept.disabled = !(selected.size && next.value && reason.value.trim()); };
      reason.oninput = next.onchange = sync;
      const list = movable.map(c => {
        const check = el('input', { type: 'checkbox', 'aria-label': c.label }) as HTMLInputElement;
        check.onchange = () => { if (check.checked) selected.add(c.key); else selected.delete(c.key); sync(); };
        return el('label', { class: 'ag-li' }, check, el('span', {}, el('strong', {}, c.label),
          el('small', {}, [c.on ? '켜짐' : '중지', c.blocks_retirement ? '처리 필요' : '', c.reason].filter(Boolean).join(' · '))));
      });
      view.append(el('div', { class: 'ag-list' }, list),
        el('div', { class: 'ag-f-row' }, lab('후임 에이전트', next), lab('인수인계 이유', reason), accept));
      accept.onclick = async () => {
        if (accept.disabled || generation !== seq || !view.isConnected) return;
        const request = { revision: impact.revision, successor: next.value, reason: reason.value.trim(), connections: [...selected] };
        const successor = successors.find(candidate => candidate.key === request.successor);
        if (!successor) return;
        const detail = movable.filter(c => selected.has(c.key)).map(c => c.label).join(', ');
        view.inert = true;
        const before = ready;
        ready = false;
        update();
        try {
          if (!await confirmDialog({
            title: successor.name + '에게 이관할까요?',
            message: '선택한 연결 ' + request.connections.length + '건을 옮깁니다. 업무에 연결된 앱 호출도 함께 옮깁니다. 대화와 개인 기억, 계정은 옮기지 않습니다.\n' + detail,
            confirmText: '이관', cancelText: '취소',
          }) || generation !== seq || !view.isConnected) return;
          const response = await api(base + '/handover', { method: 'POST', body: JSON.stringify(request) });
          if (generation !== seq) return;
          if (!Array.isArray(response?.moved)) throw new Error();
          await refresh('연결 ' + response.moved.length + '건을 이관했습니다.');
        } catch (error) {
          if (generation !== seq) return;
          const { status, body } = error as { status?: number; body?: { code?: string } };
          // 서버가 거절한 이유를 그대로 보인다. 그사이 목록이 바뀐 것만 다시 고르게 한다.
          await refresh(body?.code === 'stale' ? '연결이 바뀌었습니다. 목록을 확인하고 다시 선택하세요.'
            : [400, 403, 409].includes(Number(status)) ? errText(error) : '이관 결과를 확인하지 못했습니다. 남아 있는 연결을 확인하세요.');
        } finally {
          view.inert = false;
          if (generation === seq) { ready = before; update(); }
        }
      };
    } catch (error) {
      if (generation !== seq) return;
      ready = false;
      update();
      const retry = el('button', { class: 'ag-btn', type: 'button', text: '다시 확인', onclick: () => { void refresh(); } });
      const denied = (error as { status?: number }).status === 403;
      replaceKids(view, empty(denied ? '은퇴에 영향을 받는 연결을 볼 권한이 없습니다.' : '연결 목록을 불러오지 못했습니다.'), denied ? null : retry);
    }
  };
  return { view, ready: () => ready, show(active: boolean) {
    view.hidden = !active;
    if (active) { void refresh(); return; }
    generation++;
    ready = false;
    view.replaceChildren();
    update();
  } };
}
