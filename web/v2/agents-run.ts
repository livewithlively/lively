// v2/agents-run.ts — 「에이전트」 설정의 «모델과 컴퓨터» 칸(#6666). 어떤 모델로 · 얼마나 깊이 생각하며 · 어느 컴퓨터에서 도는지 고른다. 빈 값은 기본값이다.
//  컴퓨터는 서버가 준 목록(워크스페이스가 함께 쓰는 것 · 책임자의 것)에서만 고른다. 바꾸면 그 컴퓨터의 셸을 쓰게 되므로 관리자가 확정한다(서버가 판정을 돌린다).
import { el } from '../core.js';
import { RUN_EFFORTS, RUN_MODELS, withNow, type SpecLike } from '../lib/agents-model.js';
import { head, lab, sel, tile } from './agents-atoms.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;

export function runTile(spec: J, now: SpecLike, dirty: () => void): HTMLElement | null {
  if (!spec.run) return null;   // 옛 서버 — 이 설정을 모른다
  const pick = (k: 'model' | 'effort' | 'node', options: Array<{ value: string; label: string }>, label: string): HTMLSelectElement => {
    const s = sel(options, String(now[k] ?? ''), label);
    s.addEventListener('change', () => { now[k] = s.value; dirty(); });
    return s;
  };
  const nodes = [{ value: '', label: '워크스페이스의 실행 자리' }, ...(spec.run.nodes ?? []).map((n: J) => ({ value: String(n.id), label: `${n.name || n.id}${n.shared ? '(함께 쓰는 컴퓨터)' : '(책임자의 컴퓨터)'}` }))];
  return tile('', head('모델과 컴퓨터', 'term', ''),
    el('div', { class: 'ag-f-row' },
      lab('모델', pick('model', withNow(RUN_MODELS, String(now.model ?? '')), '모델')),
      lab('생각 깊이', pick('effort', withNow(RUN_EFFORTS, String(now.effort ?? '')), '생각 깊이')),
      lab('도는 컴퓨터', pick('node', withNow(nodes, String(now.node ?? ''), '(지금은 고를 수 없는 컴퓨터)'), '도는 컴퓨터'))),
    el('p', { class: 'ag-mute' }, '컴퓨터를 고르면 이 에이전트가 그 컴퓨터의 셸과 파일을 써요. 그래서 관리자가 확정해야 바뀌어요. 그 컴퓨터가 꺼지거나 연결이 끊기면 중앙 컴퓨터에서 이어서 하고, 그 컴퓨터에만 있는 것이 필요한 일은 남겨 두고 알려요.'));
}
