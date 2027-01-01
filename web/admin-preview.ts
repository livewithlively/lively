// admin-preview.ts: 미리보기(#6702). 아직 반영하지 않은 화면을 운영 화면 · 남의 작업과 따로 띄워 본다.
//  사람이 고르는 것은 무엇을 볼지(프로젝트 · 저장소)뿐이고 작업 폴더 준비와 빌드는 서버가 한다(비동기).
//  대개는 AI 가 일하다 저절로 만들고, 이 화면은 그것을 보고 열고 끄는 곳이다.
//  ⚠ 폴링 타이머(previewPollTimer)는 **이 모듈이 소유**한다. 다시 그릴 때 앞의 것을 지우는 계약이 있어
//   타이머 변수와 그것을 세우고 지우는 코드가 갈라지면 안 된다(ESM import 바인딩은 재할당 불가).
import { api, el, personSelect, relTime, toast } from './core.js';
import { actions, area, ask, button, check as tick, clip, dialog, draft, failed, group, input, item, loading, menu, mono, none, num, paint, row, search, segment, select, status, tabs, tag, toggle, value, type Opt } from './settings-ui.js';
import { openInAside } from './v2/aside-slot.js';

const post = (id: string, what: string): Promise<any> => api('/api/ui/preview-envs/' + encodeURIComponent(id) + '/' + what, { method: 'POST' });
const hrefOf = (p: any): string => '/preview/' + encodeURIComponent(p.id) + '/ui/';
let previewPollTimer: any = null;

const TABS = [['running', '실행 중'], ['error', '오류'], ['stopped', '꺼짐']] as const;
/** 준비 중인 것은 곧 볼 것이라 [실행 중] 에 둔다. */
const tabOf = (p: any): string => (p.status === 'running' || p.status === 'preparing' ? 'running' : p.status === 'error' ? 'error' : 'stopped');
interface View { tab: string; q: string; seen: string }

async function previewEnvsPanel(detail, _data?) { await drawPreviews(detail, { tab: 'running', q: '', seen: '' }); }
async function drawPreviews(detail: HTMLElement, view: View): Promise<void> {
  if (previewPollTimer) { clearTimeout(previewPollTimer); previewPollTimer = null; }
  if (!view.seen) detail.replaceChildren(loading());
  let envs: any[];
  try { envs = ((await api('/api/ui/preview-envs')) as any)?.envs || []; }
  catch (e) { view.seen = ''; paint(detail, failed(e, '미리보기를 불러오지 못했습니다', () => void drawPreviews(detail, view))); return; }
  const again = (): void => void drawPreviews(detail, view);
  //  준비 중인 것이 있으면 잠시 뒤 다시 본다(사람이 새로고침하지 않아도 되게). 달라진 것이 없으면 그리지 않는다.
  if (envs.some((x) => x.status === 'preparing')) previewPollTimer = setTimeout(() => { if (document.body.contains(detail)) again(); }, 5000);
  const now = JSON.stringify(envs);
  if (now === view.seen) return;
  view.seen = now;
  const line = (p: any): HTMLElement => {
    const name = p.label || p.id, at = tabOf(p), run = (text: string): HTMLElement => button(text, () => previewEnsure(p, again));
    const where = [p.project_name || (p.project_id ? '프로젝트 #' + p.project_id : ''), p.repo, p.kind === 'stage' ? '여러 작업을 합침' : ''].filter(Boolean).join(' · ');
    return item({ name: p.enabled ? name : [name, tag('사용 안 함')], one: true, open: () => void openPreview(p, again),
      sub: at === 'running' && p.last_error ? p.last_error : where,   // 떠 있어도 빠진 작업이 있으면 말한다
      right: at === 'running' ? (p.status === 'preparing' ? [status('준비 중'), menu([{ label: '끄기', run: () => previewStop(p, again) }], '', name)]
        : [el('span', { class: 'st-x-auto-hm' }, p.last_error ? status('일부 문제', 'warn') : status('실행 중', 'ok')), button('열기', () => previewOpen(p)),
          menu([{ label: '새 창에서 열기', run: () => { window.open(hrefOf(p), '_blank', 'noopener'); } }, { label: '다시 만들기', run: () => previewEnsure(p, again) }, { label: '끄기', run: () => previewStop(p, again) }], '', name)])
        : at === 'error' ? [status(/^빌드/.test(p.last_error || '') ? '빌드 실패' : '오류', 'bad'), run('다시 띄우기')] : run('띄우기') });
  };
  const list = (host: HTMLElement, key: string): void => {
    const box = el('div', {}) as HTMLElement, all = envs.filter((p) => tabOf(p) === key);
    const draw = (): void => {
      const q = view.q.trim().toLowerCase(), l = all.filter((p) => !q || [p.label, p.id, p.project_name, p.repo, p.project_id ? '#' + p.project_id : ''].join(' ').toLowerCase().includes(q));
      paint(box, group('', null, l.length ? clip(l.map(line), q ? 50 : 10) : none(q ? '찾는 미리보기가 없습니다' : key === 'error' ? '오류가 난 미리보기가 없습니다' : key === 'stopped' ? '꺼진 미리보기가 없습니다' : '실행 중인 미리보기가 없습니다')));
    };
    draw();
    paint(host, el('div', { class: 'st-bar' }, search('이름, 프로젝트로 찾기', (v) => { view.q = v; draw(); }, view.q)), box);
    actions(detail, button('미리보기 만들기', () => openPreview(null, again), 'primary'));
  };
  paint(detail, tabs(TABS.map(([key, label]) => ({ key, label: label + ' ' + envs.filter((p) => tabOf(p) === key).length, render: (h: HTMLElement) => list(h, key) })), view.tab, (k) => { view.tab = k; }));
}

//  [열기] 는 지금 화면 오른쪽 곁칸에 띄운다(원준 2026-08-20). 곁칸은 껍데기가 연다(v2/aside-slot.ts). 껍데기가 없으면
//   openInAside 가 false 를 돌려주므로 새 창으로 간다. 누름과 같은 틱이라 팝업 차단에 안 걸린다.
function previewOpen(p: any): void {
  const url = hrefOf(p);
  if (!openInAside({ key: 'preview:' + p.id, title: p.label || p.id, url })) window.open(url, '_blank', 'noopener');
}
async function previewEnsure(p: any, again: () => void): Promise<void> {
  const r = await post(p.id, 'ensure'), s = r?.status;
  if (s === 'running') toast('준비됐습니다. [열기]로 볼 수 있습니다.');
  else if (s === 'preparing') toast('준비하고 있습니다. 끝나면 [실행 중]에서 열 수 있습니다.');
  else toast('미리보기를 띄우지 못했습니다. ' + (r?.error || ''), true);
  again();
}
async function previewStop(p: any, again: () => void): Promise<void> { await post(p.id, 'stop'); toast('껐습니다.'); again(); }

interface Form {
  label: string; project: string; repo: string; owner: string; note: string; on: boolean;
  backing: string; url: string; stack: string; folder: string; ttl: string;
  kind: string; base: string; trigger: string; branches: string[];
}
/** 실행 설정의 이름에 붙은 내부 말을 사람 말로. 직접 지은 이름은 그대로 둔다. */
const stackName = (s: any): string => { const n = String(s.label || s.id); return /프론트|풀스택/.test(n) ? n.replace(/\s*\([^)]*\)\s*$/, '').replace('프론트', '화면만').replace('풀스택', '서버까지') : n; };

async function openPreview(p0: any, again: () => void): Promise<void> {
  let p = p0, renew = false, tab = 'b', findProject = '', findBranch = '';
  const isNew = !p0, host = el('div', {}) as HTMLElement;
  let projects: any[] = [], repos: any[] = [], stacks: any[] = [];
  let branches: any[] = [], branchOf = '', branchAt: 'wait' | 'ok' | 'fail' = 'ok';
  const formOf = (): Form => ({
    label: p?.label || '', project: p?.project_id ? String(p.project_id) : '', repo: p?.repo || '', owner: p?.owner_member || '', note: p?.note || '', on: p ? !!p.enabled : true,
    backing: p?.backing_mode || 'shared-proxy', url: p?.backing_ref || '', stack: p?.stack_profile || '', folder: p?.worktree_path || '', ttl: p?.ttl_idle_sec == null ? '' : String(p.ttl_idle_sec),
    kind: p?.kind || 'work', base: p?.base_ref || '', trigger: p?.merge_trigger || 'manual', branches: Array.isArray(p?.member_branches) ? [...p.member_branches] : [],
  });
  const lack = (c: Form): [string, string] | null => (!c.repo ? ['코드 저장소를 골라 주세요.', 'b']
    : c.kind === 'work' && !c.project && !c.folder.trim() ? ['프로젝트를 골라 주세요.', 'b']
      : c.kind === 'stage' && !c.branches.length ? ['합칠 작업을 한 개 이상 골라 주세요.', 'j']
        : c.kind === 'work' && c.backing === 'existing-ref' && !c.url.trim() ? ['연결할 주소를 적어 주세요.', 'm'] : null);
  /** 모자란 것이 있으면 그 칸이 있는 탭으로 옮기고 말한다. */
  const check = (c: Form): string | null => { const l = lack(c); if (l && l[1] !== tab) { tab = l[1]; draw(); } return l ? l[0] : null; };
  const send = async (c: Form): Promise<any> => {
    const body = {
      ...(p ? { id: p.id } : {}), kind: c.kind, backing_mode: c.backing, repo: c.repo, project_id: c.project ? Number(c.project) : null,
      label: c.label.trim() || null, owner_member: c.owner || null, worktree_path: c.folder.trim() || null, ttl_idle_sec: c.ttl ? Number(c.ttl) : null,
      enabled: c.on, note: c.note.trim() || null, stack_profile: c.stack || null, backing_ref: c.url.trim() || null,
      ...(c.kind === 'stage' ? { member_branches: c.branches, base_ref: c.base || null, merge_trigger: c.trigger } : {}),
    };
    return ((await api('/api/ui/preview-envs', { method: 'POST', body: JSON.stringify(body) })) as any)?.env;
  };
  const seed = (): { readonly cur: Form; set: (x: Partial<Form>) => void } => {
    if (!isNew) return draft(host, formOf(), { check, save: async (_x, c) => { p = { ...p, ...await send(c) }; renew = true; again(); },
      redraw: () => { if (renew) { renew = false; box = seed(); } draw(); } });
    let cur = formOf();
    return { get cur() { return cur; }, set: (x) => { cur = { ...cur, ...x }; } };
  };
  let box = seed();

  //  가지는 여러 작업을 합칠 때만 쓴다. 그때(또는 저장소를 바꿀 때)만 읽는다.
  const loadBranches = (): void => {
    const { repo, kind } = box.cur;
    if (kind !== 'stage' || !repo || repo === branchOf) return;
    branchOf = repo; branchAt = 'wait'; branches = [];
    void api('/api/ui/repos/' + encodeURIComponent(repo) + '/branches').then((r: any) => { if (branchOf === repo) { branches = r?.branches || []; branchAt = 'ok'; } }, () => { if (branchOf === repo) branchAt = 'fail'; })
      .then(() => { if (branchOf === repo && host.isConnected && tab === 'j') draw(); });
  };
  const basic = (): unknown[] => {
    const c = box.cur, pick = el('span', { class: 'st-x-auto-pick' }) as HTMLElement;
    const options = (): void => {
      const q = findProject.trim().toLowerCase(), cur = box.cur.project, name = (x: any): string => x.name + ' #' + x.id;
      const l = projects.filter((x) => String(x.id) === cur || !q || name(x).toLowerCase().includes(q)).slice(0, 500);
      const opts: Opt[] = [['', q && !l.some((x) => String(x.id) !== cur) ? '결과 없음' : '고르기'], ...l.map((x) => [String(x.id), name(x)] as const)];
      if (cur && !l.some((x) => String(x.id) === cur)) opts.push([cur, p?.project_name || '프로젝트 #' + cur]);
      pick.replaceChildren(select(opts, cur, (v) => box.set({ project: v }), { width: 250, label: '프로젝트' }));
    };
    options();
    const names = repos.map((r) => r.name).filter(Boolean);
    return [
      p?.last_error ? group(p.status === 'error' ? '빌드 기록' : '알림', null, el('pre', { class: 'st-x-auto-log', text: String(p.last_error).replace(/ — | \/ (?=>|\[)/g, '\n') })) : null,
      group('', null,
        row('이름', null, input(c.label, (v) => box.set({ label: v }), { placeholder: '비우면 자동으로 정함', max: 200 })),
        row('프로젝트', { help: '작업 폴더가 없으면 자동으로 만듭니다.' }, input(findProject, (v) => { findProject = v; options(); }, { placeholder: '찾기', width: 110, label: '프로젝트 찾기' }), pick),
        row('코드 저장소', null, select([['', '고르기'], ...(c.repo && !names.includes(c.repo) ? [c.repo, ...names] : names).map((n) => [n, n] as const)], c.repo, (v) => { box.set({ repo: v }); loadBranches(); }, { width: 260 })),
        row('담당자', null, el('div', { class: 'st-x-auto-who' }, personSelect({ value: c.owner, label: '담당자', emptyText: '정하지 않음', placeholder: '이름으로 찾기', onChange: (v) => box.set({ owner: v }) }).el)),
        row('주소', { help: '이 주소를 보내면 팀원도 볼 수 있습니다.' }, p ? mono('/preview/' + p.id + '/') : value('저장하면 정해짐', 'mut')),
        row('메모', { wide: true }, area(c.note, (v) => box.set({ note: v }), { rows: 2 })),
        row('사용', null, toggle(c.on, (v) => box.set({ on: v })))),
      isNew ? null : group('', null, row('미리보기 삭제', null, button('삭제', async () => {
        if (!await ask({ title: '미리보기를 삭제할까요?', body: '작업 폴더와 코드는 그대로 남습니다.', yes: '삭제', danger: true })) return;
        await post(p.id, 'delete');
        toast('미리보기를 삭제했습니다.'); win.close(); again();
      }, 'danger'))),
    ];
  };
  const running = (): unknown[] => {
    const c = box.cur, known = stacks.map((s) => [s.id, stackName(s)] as const);
    return [group('', null,
      row('띄우는 방식', { help: '서버 동작까지 확인해야 하면 전용 서버를 띄웁니다. 이미 띄워 둔 것이 있으면 그 주소를 씁니다.' },
        select([['shared-proxy', '화면만 (기본)'], ['throwaway', '전용 서버까지'], ['existing-ref', '이미 떠 있는 주소']], c.backing, (v) => { box.set({ backing: v }); draw(); }, { width: 200 })),
      row('연결할 주소', null, input(c.url, (v) => box.set({ url: v }), { placeholder: 'http://localhost:8081', disabled: c.backing !== 'existing-ref', mono: true })),
      row('실행 설정', { help: '저장소를 어떤 명령으로 빌드하고 띄울지 정합니다.' }, select([['', '저장소에 맞춰 자동'], ...known, ...(c.stack && !known.some(([k]) => k === c.stack) ? [[c.stack, c.stack] as const] : [])], c.stack, (v) => box.set({ stack: v }), { width: 260 })),
      row('작업 폴더', null, input(c.folder, (v) => box.set({ folder: v }), { placeholder: '비우면 자동으로 만듦' })),
      row('안 보면 끄기', { help: '이 시간 동안 아무도 열지 않으면 끕니다. 0이면 계속 켜 둡니다.' }, num(c.ttl, (v) => box.set({ ttl: v }), { unit: '초', placeholder: '0' })))];
  };
  const join = (): unknown[] => {
    const c = box.cur, many = c.kind === 'stage', l = el('div', { class: 'st-x-auto-brs' }) as HTMLElement;
    const say = (text: string): void => { l.replaceChildren(el('p', { class: 'st-x-auto-say', say: text })); };
    const names = branches.map((b) => b.name);
    const fill = (): void => {
      if (!many) return say('여러 작업을 합쳐서 볼 때 고릅니다.');
      if (!c.repo) return say('[기본]에서 코드 저장소를 먼저 골라 주세요.');
      if (branchAt === 'wait') return say('불러오는 중');
      if (branchAt === 'fail') return say('작업 목록을 불러오지 못했습니다. 저장소 연결을 확인해 주세요.');
      const q = findBranch.trim().toLowerCase(), on = box.cur.branches;
      //  골라 둔 것은 지금 목록에 없어도 남긴다. 조용히 빠지면 저장할 때 합칠 작업이 줄어든다.
      const all = [...on.filter((n) => !names.includes(n)).map((name) => ({ name, gone: true })), ...branches].filter((b) => !q || b.name.toLowerCase().includes(q)) as any[];
      if (!all.length) return say(q ? '찾는 작업이 없습니다.' : '이 저장소에 작업이 없습니다.');
      l.replaceChildren(...all.slice(0, 300).map((b) => {
        const more = [b.gone ? '지금 목록에 없음' : '', b.updated_at ? relTime(b.updated_at) : '', b.author].filter(Boolean).join(' · ');
        const r = tick(mono(b.name), on.includes(b.name), (v) => box.set({ branches: v ? [...box.cur.branches, b.name] : box.cur.branches.filter((n) => n !== b.name) }));
        if (more) r.append(el('span', { class: 'st-x-auto-by', text: more }));
        return r;
      }), ...(all.length > 300 ? [el('p', { class: 'st-x-auto-say', text: '나머지 ' + (all.length - 300) + '개는 이름으로 찾아 주세요.' })] : []));
    };
    fill();
    const bases: Opt[] = [['', '기본 (origin/main)'], ...names.map((n) => ['origin/' + n, 'origin/' + n] as const)];
    if (c.base && !bases.some(([v]) => v === c.base)) bases.push([c.base, c.base]);
    return [
      group('', null,
        row('보여 줄 작업', null, segment([['work', '내 작업 하나'], ['stage', '여러 작업을 합쳐서']], c.kind, (v) => { box.set({ kind: v }); loadBranches(); draw(); })),
        row('합치는 기준', { help: '이 위에 고른 작업을 더합니다.' }, select(bases, c.base, (v) => box.set({ base: v }), { width: 240, disabled: !many })),
        row('다시 합치는 때', null, select([['manual', '내가 누를 때'], ['auto', '작업이 바뀔 때마다']], c.trigger, (v) => box.set({ trigger: v }), { width: 180, disabled: !many }))),
      group('합칠 작업', { help: '서로 충돌하는 작업은 빼고 나머지를 합칩니다.' },
        el('div', { class: 'st-x-auto-find' }, input(findBranch, (v) => { findBranch = v; fill(); }, { placeholder: '작업 찾기', label: '작업 찾기', full: true, disabled: !many })), l),
    ];
  };

  //  세 탭이 한 번에 저장된다. 탭을 옮겨도 고친 것이 남도록 창의 탭 대신 여기서 그린다.
  const bar = el('div', { class: 'st-tabs', role: 'tablist' }) as HTMLElement;
  const draw = (): void => {
    bar.replaceChildren(...[['b', '기본'], ['m', '실행 방식'], ['j', '작업 합치기']].map(([k, label]) => el('button', { type: 'button', role: 'tab', text: label, 'aria-selected': String(k === tab), onclick: () => {
      if (k === tab) return;
      tab = k; draw(); win.body.scrollTop = 0; (bar.querySelector('[aria-selected="true"]') as HTMLElement | null)?.focus();
    } })));
    paint(host, (tab === 'b' ? basic() : tab === 'm' ? running() : join()) as Node[]);
  };
  const win = dialog({ kind: 'side', title: isNew ? '미리보기 만들기' : p.label || p.id, body: host, foot: !isNew ? undefined : (close) => [button('취소', () => close()), button('저장하고 띄우기', async () => {
    const why = check(box.cur);
    if (why) { toast(why, true); return; }
    const id = (await send(box.cur))?.id;
    //  만들자마자 준비를 시작한다. 사람이 [띄우기] 를 한 번 더 누르지 않아도 되게.
    const ok = !!id && await post(id, 'ensure').then((r) => r?.status === 'running' || r?.status === 'preparing', () => false);
    toast(ok ? '만들었습니다. 화면을 준비하고 있습니다.' : '만들었지만 띄우지 못했습니다. 목록에서 다시 띄워 주세요.', !ok);
    close(); again();
  }, 'primary')] });
  win.body.before(bar);
  draw(); loadBranches();
  //  목록을 읽지 못해도 창은 열린다. 고르는 칸에 지금 값만 남는다.
  const [a, b, c] = await Promise.all([api('/api/ui/v6/projects'), api('/api/ui/repos'), api('/api/ui/stack-profiles')].map((x) => x.catch(() => null))) as any[];
  projects = a?.projects || []; repos = b?.domainmapRepos || []; stacks = c?.profiles || [];
  if (host.isConnected) draw();
}

export {
  previewEnvsPanel,
};
