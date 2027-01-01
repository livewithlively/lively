// 업무와 호출은 같은 실행 설정을 고친다. 업무의 시간 상한은 기존 timeout_min 한 칸만, 실행 위치는 업무에서만 정한다.
import { api, hasScope } from '@lively/shell';
import { el } from '@lively/ui';
import { lab, sel } from './atoms.js';
import type { SpecLike, WorkOptions } from './model.js';

interface NodeRow {
  id: string;
  name?: string;
  enabled: boolean;
  session_host: boolean;
  shared: boolean;
  owner_member?: string;
}

const number = (name: string, max: number, initial?: number) => el('input', {
  type: 'number', min: '1', max: String(max), step: '1', class: 'ag-in', placeholder: '기본값',
  value: initial == null ? '' : String(initial), 'aria-label': name,
}) as HTMLInputElement;

export function workLimits(scope: '업무' | '호출', before: WorkOptions, spec: SpecLike,
  inherited: () => WorkOptions | undefined, readonly: HTMLInputElement) {
  const duty = scope === '업무';
  const groupBy = sel([
    { value: '', label: '기본값' }, { value: 'request', label: '요청별' }, { value: 'duty', label: '업무별' },
  ], before.groupBy ?? '', scope + ' 묶기');
  const target = sel([
    { value: '', label: '기본값' }, { value: 'record', label: '실행 이력' }, { value: 'sponsor', label: '책임자에게 이력 알림' },
  ], before.resultTarget ?? '', scope + ' 결과 전달');
  const memory = number(scope + ' 메모리 상한(MB)', 65536, before.resources?.memoryMb);
  const timeout = number('호출 시간 상한(분)', 180, before.timeoutSec == null ? undefined : before.timeoutSec / 60);
  const node = sel([
    { value: '', label: '기본값' }, { value: 'workspace', label: '웍스' },
    ...(before.node && before.node !== 'workspace' ? [{ value: 'saved', label: '지정한 컴퓨터' }] : []),
  ], before.node && before.node !== 'workspace' ? 'saved' : before.node ?? '', '업무 실행 위치');
  const status = el('div', { class: 'ag-rt-s', role: 'status' });
  const nodeStatus = el('div', { class: 'ag-rt-s', role: 'status' });
  const selectedNode = () => node.value === 'saved' ? before.node : node.value;
  if (duty && hasScope('admin')) {
    // 권한·호스트 여부를 알 수 없는 컴퓨터는 표시하지 않는다. 조회 도중 고른 웍스·기본값은 바꾸지 않는다.
    void api('/api/ui/nodes', { cache: 'no-store' }).then(({ nodes }: { nodes: NodeRow[] }) => {
      if (!Array.isArray(nodes)) throw new Error();
      for (const n of nodes) {
        if (!n.id || n.enabled !== true || n.session_host !== false ||
          !(n.shared === true || spec.sponsor_member && n.owner_member === spec.sponsor_member)) continue;
        const value = 'node:' + n.id;
        const label = n.name && n.name !== n.id ? n.name + ' (' + n.id + ')' : n.id;
        const same = node.value === 'saved' && before.node === value;
        node.append(el('option', { value }, label));
        if (before.node === value) {
          node.querySelector('option[value="saved"]')?.remove();
          if (same) node.value = value;
        }
      }
    }).catch(() => { nodeStatus.textContent = '컴퓨터 목록을 불러오지 못했습니다. 업무를 다시 여세요.'; });
  }
  const view = el('div', { class: 'ag-rts' },
    el('div', { class: 'ag-f-row' }, lab('실행 묶기', groupBy), lab('결과 전달', target)),
    el('div', { class: 'ag-f-row' }, duty ? lab('실행 위치', node) : lab('시간 상한(분)', timeout),
      lab('메모리 상한(MB)', memory)), duty ? nodeStatus : null, status);
  function valid() {
    const position = (duty ? selectedNode() : inherited()?.node) || spec.node;
    const remote = !!position?.startsWith('node:');
    const issue = !memory.validity.valid ? '메모리는 1~65,536MB 사이의 정수로 입력하세요.'
      : !duty && !timeout.validity.valid ? '시간 상한은 1~180분 사이의 정수로 입력하세요.'
      : remote && (memory.value || readonly.checked)
        ? '메모리 상한이나 읽기 전용을 지정하려면 업무의 실행 위치를 웍스로 바꾸세요.' : '';
    status.textContent = issue;
    return !issue;
  }
  function apply(next: WorkOptions) {
    if (groupBy.value) next.groupBy = groupBy.value as WorkOptions['groupBy']; else delete next.groupBy;
    if (target.value) next.resultTarget = target.value as WorkOptions['resultTarget']; else delete next.resultTarget;
    if (duty) {
      const position = selectedNode();
      if (position) next.node = position; else delete next.node;
    } else if (timeout.value) next.timeoutSec = Number(timeout.value) * 60;
    else delete next.timeoutSec;
    if (memory.value) next.resources = { ...before.resources, memoryMb: Number(memory.value) };
    else if (before.resources?.memoryMb != null) {
      const rest = { ...before.resources };
      delete rest.memoryMb;
      if (Object.keys(rest).length) next.resources = rest;
      else delete next.resources;
    }
  }
  return { view, valid, apply };
}
