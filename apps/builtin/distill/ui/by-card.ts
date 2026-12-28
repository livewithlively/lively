// by-card.ts — 누가 증류하나(#6128): 업무 목록 위의 카드 한 장과, 업무 설정의 고르는 칸.
//  라이블리 AI를 쓸 수 없는 워크스페이스에서는 아무것도 그리지 않는다. 고를 것이 없기 때문이다(이미 라이블리 AI로 정해 둔 곳은 왜 쉬는지 보여 준다).
import { confirmDialog, el, toast } from '@lively/ui';
import { api, hasScope } from '@lively/shell';

export type By = 'lively' | 'account';
interface Use { state: 'open' | 'blocked' | 'none' | 'unknown'; reason: string | null; until: string | null; message: string | null; used: number | null; limit: number | null; priced: boolean }
/** base = 아무것도 정하지 않았을 때 증류하는 쪽 · from = base 가 라이블리 AI로 바뀔 날(#6131). 옛 서버의 답에는 없다. */
export interface ByView { workspace: By | null; base?: By; from?: string | null; others: By; use: Use; duties: Array<{ id: number; key: string; chosen: By | null; by: By }> }
/** 업무에서 따로 정하지 않으면 따르는 쪽. */
const common = (v: ByView): By => v.workspace ?? v.base ?? 'account';

export const BY_LABEL: Record<By, string> = { lively: '라이블리 AI', account: '연결한 AI 계정' };
const PATH = '/api/ui/org/distillers/by';
/**
 * 못 받으면 null — 이 카드가 없어도 업무 목록은 그대로 쓴다.
 *  서버가 이 답을 만들 때 계정 서버에 묻는다. 거기가 늦으면 ms 까지만 기다리고, 늦게 온 답은 late 로 준다.
 */
export function loadBy(ms: number, late?: (v: ByView | null) => void): Promise<ByView | null> {
  const got: Promise<ByView | null> = api(PATH).catch(() => null);
  return new Promise((done) => {
    const timer = setTimeout(() => { done(null); void got.then((v) => late?.(v)); }, ms);
    void got.then((v) => { clearTimeout(timer); done(v); });
  });
}
const setBy = (by: By | null, duty?: string): Promise<ByView> => api(PATH, { method: 'POST', body: JSON.stringify({ by, ...(duty ? { duty } : {}) }) });

const usesLively = (v: ByView): boolean => v.others === 'lively' || v.duties.some((d) => d.by === 'lively');
/** 보여 줄 것이 있나 — 고를 수 있거나, 이미 라이블리 AI로 정해 두었거나, 곧 라이블리 AI로 바뀐다. */
export const hasChoice = (v: ByView | null): v is ByView => !!v && (v.use.state === 'open' || v.use.state === 'blocked' || usesLively(v) || !!v.from);
const md = (day: string): string => `${Number(day.slice(5, 7))}월 ${Number(day.slice(8))}일`;
/** 라이블리 AI가 맡은 업무인데 지금은 쉬는 까닭. 돌고 있으면 null. */
export const restingWhy = (v: ByView | null, id: number): string | null => (v && v.use.state !== 'open' && v.duties.find((d) => d.id === Number(id))?.by === 'lively' ? v.use.message : null);

const n = (x: number): string => Math.round(x).toLocaleString();
/** 라이블리 AI로 바꾸기 전에 묻는다 — 자료의 본문이 나가고 크레딧을 쓰기 때문이다. */
const agree = (what: string, priced: boolean): Promise<boolean> => confirmDialog({
  title: `${what} 라이블리 AI로 돌릴까요?`,
  message: '자료의 본문이 라이블리 서버를 거쳐 AI 모델로 갑니다. 라이블리 서버는 본문을 보관하지 않습니다. '
    + (priced ? '쓴 만큼 이번 주 AI 크레딧에서 빠지고, 다 쓰면 다음 주까지 증류를 쉽니다. ' : '지금은 쓴 양을 세기만 하고 AI 크레딧에서 빼지 않습니다. ') + '연결한 AI 계정은 쓰지 않습니다.',
  confirmText: '라이블리 AI로 돌리기',
});

export function byCard(v: ByView | null, rerender: () => void): HTMLElement | null {
  if (!hasChoice(v)) return null;
  const { use } = v, on = usesLively(v), rest = on && use.state !== 'open';
  const pick = el('select', { class: 'dst-in dst-in-sm', 'aria-label': '증류하는 AI', ...(hasScope('admin') ? {} : { disabled: true }) },
    ...(['account', 'lively'] as const).map((b) => el('option', { value: b, text: BY_LABEL[b], ...(b === 'lively' && (use.state === 'none' || use.state === 'unknown') ? { disabled: true } : {}) }))) as HTMLSelectElement;
  pick.value = common(v);
  pick.addEventListener('change', async () => {
    const by = pick.value as By;
    pick.disabled = true;
    try {
      if (by === 'lively' && !(await agree('증류를', use.priced))) { pick.value = common(v); return; }
      await setBy(by);
      toast(`이제 ${BY_LABEL[by]}${by === 'lively' ? '가' : '으로'} 증류합니다. 다음 증류부터 적용됩니다.`); rerender();
    } catch (e) { pick.value = common(v); toast('증류 방식을 바꾸지 못했습니다. ' + (e as Error).message, true); }
    finally { pick.disabled = !hasScope('admin'); }
  });
  //  바뀌기 전에 막을 길이 있어야 한다. 고르는 칸에는 이미 «연결한 AI 계정» 이 골라져 있어 그것만으로는 정할 수 없다.
  const keep = v.from && hasScope('admin') ? el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '연결한 AI 계정 계속 쓰기' }) as HTMLButtonElement : null;
  keep?.addEventListener('click', async () => {
    keep.disabled = true;
    try { await setBy('account'); toast(`${md(v.from!)} 뒤에도 연결한 AI 계정으로 증류합니다.`); rerender(); }
    catch (e) { keep.disabled = false; toast('증류 방식을 정하지 못했습니다. ' + (e as Error).message, true); }
  });
  const own = v.duties.filter((d) => d.chosen && d.chosen !== common(v)).length;
  const used = on && use.used !== null ? el('div', { class: 'dsl-by-use' },
    el('span', { class: 'num', text: use.limit ? `이번 주 ${n(use.used)} / ${n(use.limit)} 크레딧` : `이번 주 ${n(use.used)} 크레딧` }),
    use.limit ? el('span', { class: 'dsl-by-bar' + (use.used >= use.limit * 0.8 ? ' is-high' : ''), 'aria-hidden': 'true' }, el('i', { style: `width:${Math.min(100, use.used / use.limit * 100)}%` })) : null,
    use.priced ? null : el('span', { class: 'dsl-by-note', text: '지금은 쓴 양을 세기만 하고 빼지 않습니다' })) : null;
  return el('section', { class: 'dsl-ag' + (rest ? ' is-paused' : ''), 'aria-label': '증류하는 AI' },
    el('div', { class: 'dsl-ag-main' },
      el('p', { class: 'dsl-ag-t' }, el('span', { class: 'cxc-name', text: '증류하는 AI' }), rest ? el('span', { class: 'cxc-tag', text: '쉬는 중' }) : null),
      el('p', { class: 'dsl-ag-d', text: rest ? `${use.message}. 라이블리 AI가 맡은 업무는 그동안 쉬고, 모은 자료는 그대로 기다립니다.`.replace(/\.\./g, '.')
        : common(v) === 'lively' ? '라이블리가 알맞은 모델을 골라 돌립니다.' + (use.priced ? ' 쓴 만큼 AI 크레딧에서 빠집니다.' : '') : '워크스페이스에 연결한 AI 계정으로 돌립니다.' + (v.from ? '' : ' 라이블리 AI를 고르면 계정을 연결하지 않아도 됩니다.') }),
      v.from ? el('p', { class: 'dsl-ag-d', text: `${md(v.from)}부터 라이블리 AI가 증류합니다. 자료의 본문이 라이블리 서버를 거쳐 AI 모델로 갑니다.` }) : null,
      own ? el('p', { class: 'dsl-ag-d', text: `업무 ${own}개는 따로 정했습니다. 업무의 고급 설정에서 바꿉니다.` }) : null,
      used),
    el('div', { class: 'cxc-acts' }, keep, v.from && use.state === 'none' ? null : pick));
}

/** 업무 설정의 «누가 증류하나» 칸. 고를 것이 없는 워크스페이스면 null. */
export interface ByField { sel: HTMLSelectElement; now: () => By; changed: () => boolean; save: (duty: string) => Promise<void> }
export function byField(v: ByView | null, dutyId: number | null): ByField | null {
  if (!hasChoice(v)) return null;
  let chosen: By | null = v.duties.find((d) => d.id === Number(dutyId))?.chosen ?? null;
  const base = common(v), off = v.use.state === 'none' || v.use.state === 'unknown';
  const sel = el('select', { class: 'dst-in', ...(hasScope('admin') ? {} : { disabled: true }) },
    el('option', { value: '', text: `워크스페이스 설정 따르기(지금은 ${BY_LABEL[base]})` }),
    el('option', { value: 'lively', text: BY_LABEL.lively, ...(off && chosen !== 'lively' ? { disabled: true } : {}) }), el('option', { value: 'account', text: BY_LABEL.account })) as HTMLSelectElement;
  sel.value = chosen ?? '';
  sel.addEventListener('change', async () => {
    const was = chosen ?? '';
    if (sel.value === 'lively' && was !== 'lively' && !(await agree('이 업무를', v.use.priced))) { sel.value = was; sel.dispatchEvent(new Event('change', { bubbles: true })); }
  });
  const value = (): By | null => (sel.value || null) as By | null;
  return { sel, now: () => value() ?? base, changed: () => value() !== chosen, 
    save: async (duty) => {
      if (value() === chosen) return;
      //  업무는 이미 저장됐다. «실패» 라고만 하면 아무것도 안 바뀐 줄 안다.
      try { await setBy(value(), duty); chosen = value(); }
      catch (e) { throw new Error(`업무는 저장했지만 [누가 증류하나]는 바꾸지 못했습니다. ${(e as Error).message}`); }
    } };
}
