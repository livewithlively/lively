// my-skills.ts: [내 스킬] 화면의 «내가 받은 스킬» 과 «팀원이 공유한 스킬»(#7117).
//  팀 스킬과 훅, 컴퓨터마다의 설정은 me-assets.ts 가 그린다. 서버 쪽 짝은 capabilities/delivery/me-skills.ts 다.
import { api, el, state, toast } from './core.js';
import { area, ask, button, clip, dialog, draft, group, item, loading, mono, none, paint, row, search, status, tag, toggle, value, type Dialog, type Kid } from './settings-ui.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
const send = (path: string, body: unknown): Promise<any> => api(path, { method: 'POST', body: JSON.stringify(body) });
const update = (id: string, body: object): Promise<any> => send('/api/ui/me/skills/update', { id, ...body });
/** 팀 스킬로 올릴 수 있는 사람(서버의 runtime 권한과 같다). */
const canPromote = (): boolean => (state.me?.scopes || []).includes('runtime');

export interface Pc { id: string; name: string }
/** 화면이 한 번에 읽는 것. */
export interface MySkills { skills: any[]; shared: any[]; devices: any[]; pcs: Pc[]; /** 팀 스킬로 올린 뒤 팀 스킬 목록을 다시 읽는다. */ promoted?: () => Promise<void> }
const hostKey = (h: unknown): string => String(h || '').toLowerCase().replace(/\.local$/, '');
/** machines = /api/ui/me/harness 의 컴퓨터들. 사람이 붙인 이름이 먼저고, 없으면 [내 컴퓨터] 에 적힌 이름이다. */
export async function loadMySkills(machines: any[]): Promise<MySkills> {
  const [d, n] = await Promise.all([api('/api/ui/me/skills'), api('/api/ui/nodes').catch(() => null)]);
  const mine = (n?.nodes || []).filter((x: any) => x.owner_member === state.me?.userId), named = new Map<string, string>(mine.map((x: any) => [hostKey(x.host), x.name || x.id]));
  const pcs = machines.map((m) => ({ id: m.machine_id, name: m.alias || named.get(hostKey(m.host)) || m.host || '이름을 모르는 컴퓨터' }));
  for (const v of d.devices) if (!pcs.some((p) => p.id === v.machine_id)) pcs.push({ id: v.machine_id, name: named.get(hostKey(v.host)) || v.host || '이름을 모르는 컴퓨터' });
  return { skills: d.skills, shared: d.shared, devices: d.devices, pcs };
}

const WHY: Record<string, string> = { secret: '비밀번호나 키가 들어 있음', large: '저장할 수 있는 크기를 넘음', link: '다른 폴더의 파일과 연결됨', count: '저장할 수 있는 개수를 넘음', read: '파일을 읽지 못함', write: '설치하지 못함' };
const stateOn = (d: MySkills, pc: string, id: string): any => d.devices.find((v) => v.machine_id === pc)?.items?.[id];
const offOn = (s: any, pc: string): boolean => (s.off_machines || []).includes(pc);

/** 컴퓨터 한 대에서 이 스킬의 상태와 켜기/끄기. [내 컴퓨터 ▸ 라이블리 사용] 도 쓴다. */
export function pcControl(d: MySkills, s: any, pc: string, redraw: () => void): Kid {
  const on = !offOn(s, pc), v = stateOn(d, pc, s.id);
  const note = !on ? null
    : s.resolve?.[pc] ? value('다음에 AI를 열 때 바뀝니다', 'mut')
      : v?.s === 'diff' ? [status('내용이 다름', 'warn'), button('고르기', () => choose(d, s, pc, v, redraw), '', { label: s.id + ' 내용 고르기' })]
        : v?.s === 'blocked' ? status(WHY[v.why] || WHY.write, 'bad') : v?.s === 'ok' ? null : value('다음에 AI를 열 때 설치', 'mut');
  return [note, toggle(on, async (next) => {
    await update(s.id, { machine_id: pc, machine_on: next });
    s.off_machines = (s.off_machines || []).filter((x: string) => x !== pc).concat(next ? [] : [pc]);
    redraw();
  }, { label: s.id })];
}
function choose(d: MySkills, s: any, pc: string, v: any, redraw: () => void): void {
  const name = d.pcs.find((p) => p.id === pc)?.name || '이 컴퓨터';
  const pick = (use: 'account' | 'computer') => async (): Promise<void> => {
    await update(s.id, { machine_id: pc, use });
    s.resolve = { ...s.resolve, [pc]: use }; w.close(); redraw();
  };
  const w = dialog({ title: '어떤 내용으로 맞출까요?', kind: 'ask',
    body: el('p', { text: `${name}에 있는 ${s.id} 스킬이 저장된 내용과 다릅니다. 바꾸기 전의 내용은 그 컴퓨터에 30일 동안 보관합니다.` }),
    foot: () => [v.why === 'link' ? null : button('이 컴퓨터의 내용으로', pick('computer')), button('저장된 내용으로', pick('account'), 'primary')] });
}

// ── 스킬 하나 ──
function openFile(s: any, path: string, owner?: string): void {
  const host = el('div', {}, loading()) as HTMLElement;
  dialog({ title: path, body: host });
  api(`/api/ui/me/skills/file?id=${encodeURIComponent(s.id)}&path=${encodeURIComponent(path)}${owner ? '&owner=' + encodeURIComponent(owner) : ''}`)
    .then((r: any) => paint(host, r.text == null ? group('', null, none('글로 볼 수 없는 파일입니다')) : el('pre', { class: 'st-x-c-file', text: r.text })))
    .catch((e: any) => paint(host, group('', null, none(e?.message || '파일을 불러오지 못했습니다'))));
}
const fileRows = (s: any, owner?: string): HTMLElement | null =>
  group('파일', null, clip((s.paths || []).map((p: string) => row(mono(p), null, button('내용 보기', () => openFile(s, p, owner), 'link', { label: p + ' 내용 보기' })))));
const about = (s: any): HTMLElement | null => (s.description ? group('설명', null, el('p', { class: 'st-x-c-tx', text: s.description })) : null);

/** 관리자에게만 보인다. */
function promoteRow(d: MySkills, s: any, owner?: string): HTMLElement | null {
  if (!canPromote()) return null;
  const put = (replace: boolean): Promise<any> => send('/api/ui/org/skills/promote', { id: s.id, ...(owner ? { owner } : {}), ...(replace ? { replace } : {}) });
  return row('팀 스킬로 올리기', null, button('올리기', async () => {
    if (!(await ask({ title: s.id + ' 스킬을 팀 스킬로 올릴까요?', body: '모든 팀원의 컴퓨터에 설치됩니다.', yes: '올리기' }))) return;
    try { await put(false); }
    catch (e: any) {
      if (e?.body?.code !== 'team_skill_name') throw e;
      if (!(await ask({ title: '이름이 같은 팀 스킬이 있습니다', body: '지금 팀 스킬의 내용이 이 스킬로 바뀝니다.', yes: '바꾸기', danger: true }))) return;
      await put(true);
    }
    await d.promoted?.();
    toast('팀 스킬로 올렸습니다. 팀원이 AI를 새로 열면 설치됩니다.');
  }, '', { label: s.id + ' 팀 스킬로 올리기' }));
}

function share(s: any, done: () => void): void {
  let text = '';
  const host = el('div', {}) as HTMLElement;
  const draw = (): void => paint(host,
    group('팀원에게 보일 설명', { cls: 'st-x-c-memo', right: s.memo ? button('내 메모 가져오기', () => { text = s.memo; draw(); }, 'link') : null },
      area(text, (v) => { text = v; }, { rows: 3, placeholder: '예: 화면 배치를 점검합니다', label: '팀원에게 보일 설명' })),
    group('함께 공유되는 파일', null, clip((s.paths || []).map((p: string) => row(mono(p), null)))));
  draw();
  const w = dialog({ title: s.id + ' 팀에 공유', body: host, foot: (close) => [button('취소', close), button('공유', async () => {
    if (!text.trim()) { toast('팀원에게 보일 설명을 입력하세요.', true); return; }
    await update(s.id, { shared: true, note: text.trim() });
    s.shared_at = new Date().toISOString(); s.shared_note = text.trim();
    w.close(); done(); toast('팀에 공유했습니다.');
  }, 'primary')] });
}

function openMine(d: MySkills, s: any, changed: (reload?: boolean) => void, focus = false): void {
  const memo = el('div', { class: 'st-x-c-b' }) as HTMLElement, host = el('div', { class: 'st-x-c-b' }) as HTMLElement;
  const m = draft(memo, { memo: s.memo as string }, {
    save: async ({ memo: t = '' }) => { await update(s.id, { memo: t.trim() }); s.memo = t.trim(); changed(); },
    redraw: () => drawMemo(),
  });
  const drawMemo = (): void => paint(memo, group('내 메모', { note: '나만 볼 수 있습니다', cls: 'st-x-c-memo' },
    area(m.cur.memo, (t) => m.set({ memo: t }), { rows: 3, placeholder: '언제 쓰는 스킬인지 적어 두세요', label: '내 메모' })));
  const again = (): void => { draw(); changed(); };
  const draw = (): void => paint(host,
    group('', null,
      row('사용', null, toggle(s.enabled, async (on) => { await update(s.id, { enabled: on }); s.enabled = on; again(); }, { label: s.id })),
      s.source ? null : row('팀에 공유', null, s.shared_at ? [status('공유 중', 'ok'), button('공유 중단', async () => {
        if (!(await ask({ title: '공유를 중단할까요?', body: '이미 받은 팀원은 계속 쓸 수 있습니다.', yes: '공유 중단', danger: true }))) return;
        await update(s.id, { shared: false }); s.shared_at = null; again();
      })] : button('공유', () => share(s, again))),
      promoteRow(d, s),
      s.source ? row('받은 방법', null, value((s.source.name || '팀원') + '의 공유'))
        : row('처음 받은 컴퓨터', null, value([d.pcs.find((p) => p.id === s.origin_machine)?.name || s.origin_host || '알 수 없음', new Date(s.created_at).toLocaleDateString('ko-KR', { dateStyle: 'long' })].join(', '))),
      row('사용할 수 있는 AI', null, value('Claude, Codex'))),
    group('설치된 컴퓨터', null, !s.enabled ? none('꺼져 있어 설치하지 않습니다') : d.pcs.length ? clip(d.pcs.map((p) => row(p.name, null, pcControl(d, s, p.id, again)))) : none('아직 확인된 컴퓨터가 없습니다')),
    about(s), fileRows(s),
    group('', null, row('모든 컴퓨터에서 지우기', null, button('지우기', async () => {
      if (!(await ask({ title: s.id + ' 스킬을 지울까요?', body: '내 모든 컴퓨터에서 다음에 AI를 열 때 지워집니다.' + (s.shared_at ? ' 팀 공유도 끝나며, 이미 받은 팀원은 계속 쓸 수 있습니다.' : ''), yes: '지우기', danger: true }))) return;
      await update(s.id, { deleted: true }); w.close(); changed(true); toast('스킬을 지웠습니다.');
    }, 'danger', { label: s.id + ' 지우기' }))));
  drawMemo(); draw();
  const w: Dialog = dialog({ title: s.id, kind: 'side', body: [memo, host] });
  if (focus) (memo.querySelector('textarea') as HTMLElement | null)?.focus();
}

/** 받기와 업데이트. 내 것과 부딪히면 묻고, 사람이 그만두면 false. */
async function take(s: any): Promise<boolean> {
  const put = (replace: boolean): Promise<any> => send('/api/ui/me/skills/take', { id: s.id, owner: s.owner, ...(replace ? { replace } : {}) });
  try { await put(false); }
  catch (e: any) {
    const code = e?.body?.code;
    if (code !== 'skill_name' && code !== 'skill_edited') throw e;
    if (!(await ask({ title: code === 'skill_name' ? '이름이 같은 스킬이 이미 있습니다' : '받은 뒤에 내용을 고친 스킬입니다', body: `내 ${s.id} 스킬의 내용이 ${s.owner_name}님이 공유한 내용으로 바뀝니다.`, yes: '바꾸기', danger: true }))) return false;
    await put(true);
  }
  toast(s.state === 'update' ? '업데이트했습니다. 내 컴퓨터에서 AI를 새로 열면 바뀝니다.' : '내가 받은 스킬에 추가했습니다. 내 컴퓨터에서 AI를 새로 열면 설치됩니다.');
  return true;
}
const takeCtl = (s: any, done: () => unknown, main = false): Kid => (s.state === 'taken' ? status('받음', 'ok')
  : button(s.state === 'update' ? '업데이트' : '받기', async () => { if (await take(s)) { s.state = 'taken'; await done(); } }, main ? 'primary' : '', { label: `${s.id} ${s.state === 'update' ? '업데이트' : '받기'}` }));
function openShared(d: MySkills, s: any, changed: () => Promise<void>): void {
  const host = el('div', {}) as HTMLElement;
  const draw = (): void => paint(host, group('', null,
    row('공유한 사람', null, value(s.owner_name)),
    row('내 스킬로 받기', null, takeCtl(s, () => { draw(); return changed(); }, true)),
    promoteRow(d, s, s.owner)),
  s.note ? group('공유한 사람의 설명', null, el('p', { class: 'st-x-c-tx', text: s.note })) : null, about(s), fileRows(s, s.owner));
  draw(); dialog({ title: s.id, kind: 'side', body: host });
}

// ── 목록 ──
/** 찾기 칸이 있는 목록. 줄 하나가 바뀔 때는 그 줄만 다시 그린다. */
function list(host: HTMLElement, all: any[], line: (s: any) => HTMLElement, words: (s: any) => unknown[], hint: string, empty: string, after: Kid = null): void {
  const box = el('div', {}) as HTMLElement;
  let q = '';
  const draw = (): void => {
    const hit = all.filter((s) => words(s).some((t) => String(t || '').toLowerCase().includes(q)));
    paint(box, group('', null, hit.length ? (q ? hit.map(line) : clip(hit.map(line))) : none(q ? '찾는 스킬이 없습니다' : empty)));
  };
  draw();
  paint(host, all.length ? el('div', { class: 'st-bar' }, search(hint, (v) => { q = v.trim().toLowerCase(); draw(); }), el('span', { class: 'st-tx mut', text: all.length + '개' })) : null, box, after);
}
export function mineTab(host: HTMLElement, d: MySkills, reload: () => void): void {
  const line = (s: any): HTMLElement => {
    const again = (): void => { const n = line(s); r.replaceWith(n); r = n; };
    const open = (focus = false): void => openMine(d, s, (gone) => { if (gone) reload(); else again(); }, focus);
    const odd = d.pcs.some((p) => s.enabled && !offOn(s, p.id) && !s.resolve?.[p.id] && ['diff', 'blocked'].includes(stateOn(d, p.id, s.id)?.s));
    let r = item({ name: s.id, one: !!s.memo, sub: s.memo || button('메모 추가', () => open(true), 'link', { label: s.id + ' 메모 추가' }), open: () => open(),
      right: [odd ? status('확인 필요', 'warn') : null, s.source ? tag((s.source.name || '팀원') + ' 공유') : s.shared_at ? tag('공유 중') : null,
        toggle(s.enabled, async (on) => { await update(s.id, { enabled: on }); s.enabled = on; again(); }, { label: s.id })] });
    return r;
  };
  //  계정에 저장하지 못해 그 컴퓨터에만 있는 것.
  const left = d.devices.flatMap((v) => Object.entries(v.items as Record<string, any>).filter(([id, x]) => x.s !== 'ok' && !d.skills.some((s) => s.id === id))
    .map(([id, x]) => row(id, { sub: d.pcs.find((p) => p.id === v.machine_id)?.name }, status(x.s === 'diff' ? 'Claude와 Codex의 내용이 다름' : WHY[x.why] || WHY.read, 'warn'))));
  list(host, d.skills, line, (s) => [s.id, s.memo, s.description], '이름이나 메모로 찾기', '직접 받은 스킬이 없습니다', left.length ? group('저장하지 못한 스킬', null, clip(left)) : null);
}
export function sharedTab(host: HTMLElement, d: MySkills, taken: () => Promise<void>): void {
  const line = (s: any): HTMLElement => {
    const again = (): Promise<void> => { const n = line(s); r.replaceWith(n); r = n; return taken(); };
    let r = item({ name: s.id, one: true, sub: s.note || s.description, open: () => openShared(d, s, again), right: [tag(s.owner_name), takeCtl(s, again)] });
    return r;
  };
  list(host, d.shared.filter((s) => s.state !== 'own'), line, (s) => [s.id, s.note, s.description, s.owner_name], '이름이나 설명으로 찾기', '공유된 스킬이 없습니다');
}
