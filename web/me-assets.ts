// me-assets.ts: [내 스킬] 화면(배포받은 스킬 · 훅을 나에게 켜고 끈다)과, 컴퓨터마다의 라이블리 설정. 직접 받은 스킬은 my-skills.ts 가 그린다.
//  컴퓨터 설정(myMachineLinks · machineLinkEditor)은 [전체 설정 ▸ 내 컴퓨터](admin-nodes.ts)가 그린다(#6702).
//  클래식 화면에는 그 자리가 없어, 거기서는 이 화면 아래에 접어 둔다.
import { api, el, relTime, renderMarkdown, toast, uiMode } from './core.js';
import { sectionHead } from './admin-widgets.js';
import { loadMySkills, mineTab, pcControl, sharedTab, type MySkills } from './my-skills.js';
import {
  ask, button, clip, dialog, draft, failed, fold, group, input, item, loading, mono, none, notice, paint, row, search, segment, status, tabs, tag, toggle, value, when, type Kid,
} from './settings-ui.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
const KIND: Record<string, string> = { skill: '스킬', subagent: '서브에이전트', command: '커맨드', hook: '훅' };
const send = (path: string, body: unknown): Promise<any> => api(path, { method: 'POST', body: JSON.stringify(body) });

// ── 컴퓨터마다의 라이블리 설정 ──
/** 설치 기록 하나. host 는 컴퓨터가 보고한 이름, name 은 사람이 붙인 이름(없으면 host). raw 는 서버가 준 그대로이고, 편집기가 저장한 값을 여기에 되적는다. */
export interface MachineLink { id: string; host: string; name: string; seen: string | null; raw: any; /** 직접 받은 스킬. 못 읽었으면 null. */ skills: MySkills | null }
const linkOf = (skills: MySkills | null) => (m: any): MachineLink => ({ skills, id: m.machine_id, host: m.host || '', name: m.alias || m.host || '이름을 모르는 컴퓨터', seen: m.at || null, raw: m });
/** 내 설치 기록 목록. 30일 넘게 확인되지 않은 컴퓨터는 서버가 빼고, 최근 50대까지만 준다. */
export async function myMachineLinks(): Promise<MachineLink[]> {
  const d: any = await api('/api/ui/me/harness');
  return (d.machines || []).map(linkOf(await loadMySkills(d.machines || []).catch(() => null)));
}

const MODES = [['normal', '읽고 기록'], ['readonly', '읽기만'], ['incognito', '사용 안 함']] as const;
/** 폴더 목록 하나(작업 폴더 · 제외 폴더). 팀이 정한 폴더는 지울 수 없어 이 컴퓨터에서만 끄고, 내가 넣은 폴더는 뺀다. */
function folders(m: MachineLink, anywhere: boolean, redraw: () => void): HTMLElement | null {
  const view = m.raw.scope_pref, noun = anywhere ? '제외 폴더' : '작업 폴더', used = (view.scope === 'anywhere') === anywhere;
  const op = anywhere ? { add: 'exclude_add', remove: 'exclude_remove' } : { add: 'add', remove: 'remove' };
  const save = async (body: Record<string, string[]>): Promise<void> => {
    const r = await send('/api/ui/me/local-scope', { machine_id: m.id, ...body });
    if (r?.preference) m.raw.scope_pref = r.preference;
    redraw();
  };
  let path = '';
  const add = async (): Promise<void> => {
    const v = path.trim();
    if (!v) return;
    await save({ [op.add]: [v] });
    toast(noun + '를 추가했습니다. 다음에 여는 AI부터 적용됩니다.');
  };
  const more = button('추가', add, '', { label: noun + ' 추가' });
  const entries: any[] = view.entries?.[anywhere ? 'exclude_roots' : 'work_roots'] || [];
  return group(noun, { note: used ? null : `적용 범위가 ${anywhere ? '모든 폴더' : '작업 폴더'}일 때 적용`,
    help: anywhere ? '이 폴더에서 여는 AI는 라이블리에 연결되지 않습니다. 그 폴더에서 연 AI에 /lively-disconnect 기억을 입력해도 추가됩니다.'
      : '이 폴더와 라이블리 프로젝트 폴더에서 여는 AI만 라이블리에 연결됩니다. 그 폴더에서 연 AI에 /lively-connect를 입력해도 추가됩니다.',
    foot: [input('', (v) => { path = v; }, { mono: true, placeholder: '폴더 경로', label: '추가할 ' + noun, enter: () => more.click() }), more] },
    entries.length ? entries.map((e) => (e.origin === 'org'
      ? row(mono(e.path), { sub: '팀이 정한 폴더' }, toggle(!!e.on, (on) => save({ [on ? op.add : op.remove]: [e.path] })))
      : row(mono(e.path), null, button('빼기', () => save({ [op.remove]: [e.path] }), '', { label: e.path + ' 빼기' })))) : none(noun + ' 없음'));
}
const KIT = new Set(['lively-connect', 'lively-disconnect', 'lively-mode']);
/** 한 대의 설정을 host 에 그린다. 이름이 바뀌거나 기록이 지워지면 changed 를 부른다(부른 쪽이 목록을 다시 읽는다). */
export function machineLinkEditor(host: HTMLElement, m: MachineLink, changed: () => void): void {
  const raw = m.raw, skills = m.skills?.skills || [];
  //  직접 받은 스킬은 바로 위에 따로 나오고, 라이블리가 까는 명령은 그 사람의 것이 아니다.
  const own: any[] = (raw.assets || []).filter((a: any) => a.overlap === 'local-only' && !KIT.has(a.id) && !(a.kind === 'skill' && skills.some((s) => s.id === a.id)));
  const d = draft(host, { alias: String(raw.alias || '') }, {
    save: async ({ alias = '' }) => { await send('/api/ui/me/harness/machine-alias', { machine_id: m.id, alias: alias.trim() }); raw.alias = alias.trim(); m.name = raw.alias || m.host || m.name; changed(); },
    redraw: () => draw(),
  });
  const draw = (): void => paint(host,
    group('', null,
      row('팀 자료', { help: '이 컴퓨터에서 여는 AI가 팀 자료를 읽고 기록할지 정합니다. 다음에 여는 AI부터 적용됩니다.' },
        segment(MODES, raw.mode_pref?.mode || raw.default_mode || 'normal', async (mode) => {
          await send('/api/ui/me/local-mode', { machine_id: m.id, mode });
          raw.mode_pref = { ...raw.mode_pref, mode };
        })),
      raw.scope_pref ? row('적용 범위', { help: '워크스페이스의 AI 대화 기록에서 관리자가 정합니다.' }, value(raw.scope_pref.scope === 'anywhere' ? '모든 폴더' : '작업 폴더에서만')) : null,
      row('설치 기록의 이름', { sub: raw.alias && m.host ? m.host : null }, input(d.cur.alias, (alias) => d.set({ alias }), { placeholder: m.host || '이름', width: 240 })),
      row('마지막 확인', null, when(m.seen, '기록 없음'))),
    raw.scope_pref ? [folders(m, false, draw), folders(m, true, draw)] : notice('warn', '적용 범위와 폴더를 불러오지 못했습니다. 잠시 뒤 다시 열어 주세요.'),
    m.skills ? group('내가 받은 스킬', null, skills.length ? clip(skills.map((s) => row(s.id, { sub: s.memo || null }, s.enabled ? pcControl(m.skills!, s, m.id, draw) : value('모든 컴퓨터에서 꺼짐', 'mut')))) : none()) : null,
    group('이 컴퓨터에만 있는 도구', null, own.length ? clip(own.map((a) => row(a.id, { sub: KIND[a.kind] || a.kind }, a.kind === 'hook'
      ? value('설정 파일에서 관리', 'mut')   // 훅은 설정 파일의 항목이라 여기서 끄면 되돌릴 자리가 없다
      : toggle(!a.disabled, async (on) => { await send('/api/ui/me/harness-local-pref', { machine_id: m.id, kind: a.kind, id: a.id, disabled: !on }); a.disabled = !on; })))) : none()),
    group('', null, row('설치 기록 지우기', null, button('지우기', async () => {
      if (!(await ask({ title: '설치 기록을 지울까요?', body: '컴퓨터에 설치된 스킬과 훅은 그대로 남습니다. 그 컴퓨터에서 AI를 다시 열면 기록이 다시 생길 수 있습니다.', yes: '지우기', danger: true }))) return;
      await send('/api/ui/me/harness/machine-remove', { machine_id: m.id });
      toast('설치 기록을 지웠습니다.'); changed();
    }, 'danger', { label: '설치 기록 지우기' }))));
  draw();
}

// ── 내 스킬 ──
type Target = 'harness_asset' | 'org_hook';
/** 목록에 보일 한 줄. 관리자가 쓴 한 줄이 먼저고, 없으면 설명의 첫 문장이다(설명은 AI 가 언제 쓸지 고르는 글이라 길다). */
function summarize(it: any): string {
  const own = String(it.summary || '').trim();
  if (own) return own;
  const t = String(it.description || it.note || '').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim(), cut = t.search(/[.。!?]\s|—|\s·\s/);
  const head = (cut > 12 ? t.slice(0, cut) : t).trim();
  return head.length > 64 ? head.slice(0, 64) + '…' : head;
}
/** 본인이 바꿀 수 없는 까닭. 워크스페이스가 필수나 금지로 정했거나(policy), 늘 켜져 있는 제품 기본이다(locked). */
const fixed = (it: any): HTMLElement | null =>
  it.policy === 'require' ? status('필수') : it.policy ? status('금지', 'bad') : it.locked ? status('항상 켜짐') : null;
const isOn = (it: any): boolean => (it.policy ? it.policy === 'require' : it.locked ? true : it.override == null ? !!it.byDefault : !!it.override);
/** 켜고 끈다. 팀 기본값과 같아지면 내가 고른 값을 지운다. 그래야 «내가 바꿈» 이 남지 않는다. */
async function setMine(target: Target, it: any, on: boolean): Promise<void> {
  const same = on === !!it.byDefault;
  await send('/api/ui/me/asset-pref', { target_kind: target, ref_id: it.id, ...(same ? { clear: true } : { state: on }) });
  it.override = same ? null : on; it.effective = on;
}

/** 이 항목이 어느 컴퓨터에 깔렸나. 훅은 AI 가 맞는 컴퓨터 모두에서 돌고, 나머지는 컴퓨터가 보고한 파일과 견준다. */
function installs(it: any, target: Target, machines: any[]): Kid {
  if (!isOn(it)) return none('꺼져 있어 설치하지 않습니다');
  if (!machines.length) return none('아직 확인된 컴퓨터가 없습니다');
  const fits = (m: any): boolean => (it.harness || 'all') === 'all' || !m.harness || it.harness === m.harness;
  const rows = machines.map((m) => {
    const hit = target === 'org_hook' ? null : (m.assets || []).find((a: any) => a.kind === it.kind && a.id === it.id && a.overlap !== 'local-only');
    const s = hit?.overlap === 'managed' || (target === 'org_hook' && fits(m)) ? status('설치됨', 'ok')
      : hit?.overlap === 'shadow' ? status('같은 이름의 내 스킬이 있음', 'warn')
        : target !== 'org_hook' && fits(m) ? value('다음에 AI를 열 때 설치', 'mut') : null;
    return s ? row(m.alias || m.host || '이름을 모르는 컴퓨터', null, s) : null;
  }).filter((r): r is HTMLElement => !!r);
  return rows.length ? clip(rows) : none('해당하는 컴퓨터가 없습니다');
}
function openMine(target: Target, it: any, machines: any[], changed: () => void): void {
  const kind = target === 'org_hook' ? 'hook' : it.kind || 'skill', host = el('div', { class: 'st-x-c-b' }) as HTMLElement, text = el('div', {}, loading()) as HTMLElement;
  const set = async (on: boolean): Promise<void> => { await setMine(target, it, on); draw(); changed(); };
  const draw = (): void => paint(host, group('', null,
    row('사용', null, fixed(it) || toggle(isOn(it), set)),
    row('종류', null, value(KIND[kind] || kind)),
    target === 'org_hook' && it.event ? row('실행 시점', null, value(HOOK_EVENTS[it.event] || it.event)) : null,
    fixed(it) ? null : row('팀 기본값', null, value(it.byDefault ? '켜짐' : '꺼짐'), button('되돌리기', () => set(!!it.byDefault), '', { disabled: it.override == null, label: '팀 기본값으로 되돌리기' }))),
    group('설치된 컴퓨터', null, installs(it, target, machines)));
  draw();
  dialog({ title: it.label || it.id, kind: 'side', body: [host, text] });
  api(`/api/ui/me/harness/detail?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(it.id)}`).then((d: any) => {
    const md = (t: string): HTMLElement => el('div', { class: 'st-x-c-md md md-rendered' }, renderMarkdown(t)) as HTMLElement;
    paint(text, d.description ? group('설명', null, el('p', { class: 'st-x-c-tx', text: d.description })) : null, group('내용', null, d.body ? md(String(d.body)) : none('본문이 없습니다')));
  }).catch((e: unknown) => paint(text, failed(e, '내용을 불러오지 못했습니다.')));
}
/** 훅이 도는 때. 관리자 화면(admin-hooks-assets.ts)과 같은 말을 쓴다. */
export const HOOK_EVENTS: Readonly<Record<string, string>> = {
  SessionStart: '세션을 시작할 때', SessionEnd: '세션을 끝낼 때', UserPromptSubmit: '지시를 보낼 때', PreToolUse: '도구를 쓰기 전', PostToolUse: '도구를 쓴 뒤',
  Stop: '응답을 마칠 때', SubagentStop: '서브에이전트가 끝날 때', Notification: '알림을 보낼 때', PreCompact: '대화를 압축하기 전', PostCompact: '대화를 압축한 뒤',
};

/** 목록 하나. 켜고 끌 때는 그 줄만 바꾼다. 통째로 다시 그리면 펼친 목록이 접혀 보던 자리를 잃는다(#1635). */
function mine(host: HTMLElement, target: Target, list: any[], machines: any[]): void {
  const box = el('div', {}) as HTMLElement;
  const line = (it: any): HTMLElement => {
    const again = (focus = false): void => { const n = line(it); r.replaceWith(n); if (focus) (n.querySelector('.st-sw') as HTMLElement | null)?.focus({ preventScroll: true }); };
    const r: HTMLElement = item({ name: it.label || it.id, sub: summarize(it), one: true, open: () => openMine(target, it, machines, () => { if (r.isConnected) again(); else draw(); }),
      right: [target === 'harness_asset' && it.kind && it.kind !== 'skill' ? tag(KIND[it.kind] || it.kind) : null, fixed(it) || [it.override == null ? null : value('내가 바꿈', 'mut'), toggle(isOn(it), async (on) => { await setMine(target, it, on); again(true); })]] });
    return r;
  };
  let q = '';
  const draw = (): void => {
    const hit = q ? list.filter((it) => [it.id, it.label, it.summary, it.description].some((t) => String(t || '').toLowerCase().includes(q))) : list;
    paint(box, group('', null, hit.length ? (q ? hit.map(line) : clip(hit.map(line))) : none(q ? '찾는 이름이 없습니다' : '없음')));
  };
  draw();
  host.replaceChildren(el('div', { class: 'st-bar' }, search('이름으로 찾기', (v) => { q = v.trim().toLowerCase(); draw(); }), el('span', { class: 'st-tx mut', text: list.length + '개' })), box);
}

/** [내 스킬] 화면. */
export async function myAssetsSection(detail: HTMLElement): Promise<void> {
  const head = sectionHead('내 스킬', ''), body = el('div', {}, loading()) as HTMLElement;
  let tab = 'mine';
  const load = async (): Promise<void> => {
    let d: any;
    try { d = await api('/api/ui/me/harness'); } catch (e) { paint(body, failed(e, '스킬과 훅을 불러오지 못했습니다.', () => { void load(); })); return; }
    const machines: any[] = d.machines || [];
    let own: MySkills | null = null, bad: unknown = null;
    const promoted = async (): Promise<void> => { try { d.lively = (await api('/api/ui/me/harness')).lively; } catch { /* 올리기는 됐다. 목록은 다음에 열 때 읽는다 */ } };
    const read = async (): Promise<void> => { try { own = { ...await loadMySkills(machines), promoted }; bad = null; } catch (e) { own = null; bad = e; } };
    await read();
    const mySkills = (draw: (h: HTMLElement, s: MySkills) => void) => (h: HTMLElement): void => {
      if (own) draw(h, own); else paint(h, failed(bad, '받은 스킬을 불러오지 못했습니다.', () => { void load(); }));
    };
    paint(body, tabs([
      { key: 'mine', label: '내가 받은 스킬', render: mySkills((h, s) => mineTab(h, s, () => { void load(); })) },
      { key: 'shared', label: '팀원이 공유한 스킬', render: mySkills((h, s) => sharedTab(h, s, read)) },
      { key: 'skill', label: '팀 스킬', render: (h) => mine(h, 'harness_asset', d.lively?.skills || [], machines) },
      { key: 'hook', label: '자동 실행(훅)', render: (h) => mine(h, 'org_hook', d.lively?.hooks || [], machines) },
    ], tab, (k) => { tab = k; }),
    uiMode() === 'v2' ? null : el('div', { class: 'st-x-c-pcs' }, el('h3', { text: '컴퓨터별 라이블리 설정' }), machines.length ? null : group('', null, none('아직 확인된 컴퓨터가 없습니다. 내 컴퓨터에서 AI를 한 번 열면 나타납니다.')),
      machines.map(linkOf(own)).map((m) => fold(m.name, m.seen ? relTime(m.seen) + ' 확인' : '', () => { const h = el('div', { class: 'st-x-c-in' }) as HTMLElement; machineLinkEditor(h, m, () => { void load(); }); return h; }))));
  };
  detail.replaceChildren(head, body);
  await load();
}
