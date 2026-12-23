// v2/agents-place.ts — 도는 실행이 어느 컴퓨터에서 도는지 보이고 바꾼다(#6706). 세션 화면의 «컴퓨터 바꾸기» 와 같은 창(node-pick) · 같은 까닭의 말(session-place)이다.
//  볼 수 있는 사람은 맡긴 사람 · 책임자 · 관리자다. 서버가 거절하면 아무것도 그리지 않는다.
import { api, el, replaceKids, toast } from '../core.js';
import { openNodePick } from './node-pick.js';
import { canChangePlace, placeId, placeRows, runPlaceLine, type SessionPlace } from './session-place.js';

const LOOK_MS = 3_000;
export function runPlace(ref: string): HTMLElement {
  const slot = el('small', { class: 'ag-run-p', hidden: true }) as HTMLElement, url = `/api/ui/runs/${encodeURIComponent(ref)}/place`;
  let v: SessionPlace | null = null, look: ReturnType<typeof setTimeout> | null = null, shown = '', live: (() => void) | null = null;
  const button = (text: string, run: (b: HTMLElement) => Promise<void>): HTMLElement => {
    const b = el('button', { class: 'ag-link', type: 'button', text }) as HTMLButtonElement;
    b.addEventListener('click', () => { b.disabled = true; void run(b).finally(() => { b.disabled = false; }); });
    return b;
  };
  const ask = async (): Promise<void> => {
    if (look) clearTimeout(look);
    v = await api(url).catch(() => null) as SessionPlace | null;
    paint(); live?.();
    //  옮기는 동안만 다시 묻는다. 화면에서 떼어졌으면 그만둔다.
    if (v?.move) look = setTimeout(() => { if (slot.isConnected) void ask(); }, LOOK_MS);
  };
  const tell = async (body: Record<string, unknown>): Promise<void> => {
    try { await api(url, { method: 'POST', body: JSON.stringify(body) }); } catch (e) { toast((e as Error)?.message || '컴퓨터를 바꾸지 못했어요.', true); }
    await ask();
  };
  const change = async (b: HTMLElement): Promise<void> => {
    if (!v) return;
    const rowsOf = (x: SessionPlace): ReturnType<typeof placeRows> => placeRows(x, '지금 도는 자리'), rows = rowsOf(v);
    const to = await openNodePick(b, { title: '컴퓨터 바꾸기', name: '이 실행', label: '어느 컴퓨터에서 이어서 할까요', go: '바꾸기', rows, pick: rows.find((r) => !r.off)?.v ?? null,
      note: () => (rows.some((r) => !r.off) ? '대화와 에이전트의 작업 폴더가 함께 가요. 하던 도구가 끝나면 옮겨서 이어서 해요.' : '지금 바꿀 수 있는 컴퓨터가 없어요.'),
      live: (again) => { live = () => { if (v) again(rowsOf(v)); }; void ask(); return () => { live = null; }; } });
    if (to !== null) await tell({ to: to || 'central' });
  };
  function paint(): void {
    const line = v && runPlaceLine(v), now = JSON.stringify([line, v && canChangePlace(v)]);
    if (now === shown) return;
    shown = now; slot.hidden = !line;
    if (!line || !v) return;
    replaceKids(slot, el('span', { text: line.text }), line.act === 'cancel' ? button('취소', () => tell({ cancel: true })) : line.act === 'central' ? button('중앙에서 이어가기', () => tell({ to: 'central' }))
      : canChangePlace(v) ? button('바꾸기', change) : null);
    slot.dataset.place = placeId(v.place);
  }
  void ask();
  return slot;
}
