// admin-nodes.ts: 컴퓨터(노드) 화면 **두 개**(#6702 새 모양). 축이 다른 두 일을 한 화면에 두지 않는다.
//
//   ① [내 컴퓨터] (myNodesPanel): 전 구성원. 내가 연결한 컴퓨터를 내가 관리한다. 팀에 열지 말지도 주인이 정한다(#4004).
//   ② [컴퓨터] (orgNodesPanel): 관리자. 팀이 함께 쓰는 컴퓨터만 다룬다. 구성원 개인 컴퓨터는 보이지 않는다(#1558).
//
//  두 화면 모두 한 대가 한 줄이고, 누르면 옆 창에서 상태 · 라이블리 사용 · 자동 종료 · 저장 공간을 본다.
//  라이블리 사용(설치 기록)은 me-assets.ts, 저장 공간은 admin-node-storage.ts 가 그린다.
//  서버가 값을 주지 않으면 모른다고 적는다. 모르는 것을 정상이라고 말하지 않는다(#1713 · #1849 · #2127).
//  남의 컴퓨터를 공유로 올리는 길은 없다(서버가 400). 관리자는 아직 연결하지 않은 공용 서버의 자리를 미리 등록한다.
import { api, el, state as app, toast } from './core.js';
import { sectionHead } from './admin-widgets.js';
import { installCmd } from './admin-install.js';
import { nodeStorageTab } from './admin-node-storage.js';   // #6097
import { nodeStopPanel } from './admin-storage.js';   // 자동 종료 기본값(#5043). 저장하는 자리가 서버 설정이라 [서버] 화면과 한 코드를 쓴다
import { machineLinkEditor, myMachineLinks, type MachineLink } from './me-assets.js';
import { computerKind } from './lib/computer-kind.js';
import { agoText, awakeHelp, awakeOptions, awakeSetting, pcRowView, platformLabel, readMyComputers, sortMyComputers, type AwakeMode, type MyComputer } from './lib/my-computers.js';
import { desktopDownloader, desktopOs } from './v2/desktop-download.js';
import { SETTINGS_ICONS } from './v2/settings-icons.js';
import {
  actions, ask, button, copy, dialog, draft, failed, group, ico, input, isDirty, item, loading, menu, mono, none, notice, num, paint, row, segment, select, status, tabs, tag, toggle, value,
  type Dialog, type Kid, type Opt,
} from './settings-ui.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
const GUIDE = '#/learn/docs/nodes';   // 사용 가이드 «내 컴퓨터 연결». 자세한 설명은 문서가 갖는다.
const DAEMON = 'lively node --daemon';
const meId = (): string => String((app.me && (app.me.userId || app.me.email)) || '');
const nameOf = (n: any): string => n.name || n.id;
const post = (n: any, path: string, body: unknown): Promise<any> => api('/api/ui/nodes/' + encodeURIComponent(n.id) + path, { method: 'POST', body: JSON.stringify(body) });
/** 서버가 만든 안내 문장을 화면의 글로 옮긴다(줄표 · 코드 따옴표 · 꺾쇠를 뺀다). */
const plain = (s: unknown): string => String(s || '').replace(/\s*—\s*/g, '. ').replace(/`/g, '').replace(/«/g, '“').replace(/»/g, '”');

// ── 한 대를 읽는 법 ──
const pcOf = (n: any): MyComputer => readMyComputers({ nodes: [n] })[0];
const viewOf = (n: any) => pcRowView(pcOf(n), { thisId: null, now: Date.now() });
const stateOf = (n: any): HTMLElement => { const v = viewOf(n); return status(v.pill, v.tone === 'ok' ? 'ok' : v.tone === 'cut' ? 'warn' : ''); };
const iconOf = (n: any): SVGElement => ico(SETTINGS_ICONS[computerKind(awakeSetting(n.keep_awake)?.battery, nameOf(n) + ' ' + n.id) === 'desktop' ? 'nodes' : 'pc']);
const AI: Record<string, string> = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', cursor: 'Cursor', grok: 'Grok', opencode: 'OpenCode', antigravity: 'Antigravity' };
const aiOf = (n: any): string => (n.harnesses || []).filter((h: string) => h && h !== 'shell').map((h: string) => AI[h] || h).join(', ');
/** 목록에서 한마디로 알릴 문제. 가장 먼저 손볼 것 하나만 말한다. */
const trouble = (n: any): string | null => (n.self ? '라이블리 서버와 같은 컴퓨터' : n.stale_note ? '연결 프로그램 응답 없음' : n.online && n.agent_latest === false ? '연결 프로그램 업데이트 필요'
  : n.link_note ? (n.link_diag?.suspected === 'sleep' ? '최근 잠자기로 끊김' : '최근 연결이 자주 끊김') : null);
const dots = (...parts: Array<string | null | undefined | false>): string => parts.filter(Boolean).join(' · ');
/** 최근 끊김 진단(#1849). 잰 수치와 서버가 준 할 일을 함께 적는다. */
const linkNote = (n: any): string | null => (n.link_note ? plain([String(n.link_note_short || '').split(' — ')[0], n.link_note].filter(Boolean).join('. ')) : null);

// ── 켜짐 상태 유지 ──
const AWAKE = (battery: boolean | null): Opt[] => (battery === false ? [['ac', '사용'], ['off', '사용 안 함']] : [['ac', '충전 중일 때만'], ['always', '항상'], ['off', '사용 안 함']]);
const awakeName = (n: any): string => { const a = awakeSetting(n.keep_awake); return a ? AWAKE(a.battery).find(([k]) => k === awakeOptions(a).selected)?.[1] || '' : ''; };
/** 컴퓨터가 켜져 있고, 연결 프로그램이 이 설정을 알 때만 고를 수 있다(서버도 같은 조건으로 막는다). */
const awakeReady = (n: any): boolean => n.enabled !== false && !!n.online && (n.platform === 'darwin' || n.platform === 'win32') && !!awakeSetting(n.keep_awake);
async function setAwake(n: any, mode: AwakeMode): Promise<boolean> {
  if (mode === 'always' && !await ask({ title: '배터리를 쓸 때도 켜 둘까요?', body: '배터리가 더 빨리 닳습니다. 덮개를 닫거나 직접 잠자기를 선택하면 연결이 끊길 수 있습니다.', yes: '항상 켜 두기' })) return false;
  const got = (await post(n, '/keep-awake', { mode }))?.keep_awake, s = awakeSetting(got);
  if (!s || s.mode !== mode) throw new Error('바뀐 설정을 확인하지 못했습니다. 잠시 뒤 다시 확인해 주세요.');
  n.keep_awake = { ...got, hardware: got.hardware ?? n.keep_awake?.hardware };   // 하드웨어를 다시 재는 중이면 앞서 알던 값을 둔다
  toast(s.failed ? '저장했지만 켜짐 상태를 유지하지 못하고 있습니다. 다시 시도해 주세요.' : '저장했습니다.', s.failed);
  return true;
}
const awakeSelect = (n: any, done: () => unknown, small = false): HTMLElement => {
  const a = awakeSetting(n.keep_awake)!;
  return select(AWAKE(a.battery), awakeOptions(a).selected, async (v) => { if (!await setAwake(n, v as AwakeMode)) return false; await done(); return true; }, { plain: small, label: nameOf(n) + ' 켜짐 상태 유지' });
};
function awakeHints(n: any): Kid {
  const a = awakeSetting(n.keep_awake) || { mode: 'off' as AwakeMode, battery: null, lid: null, standby: null }, h = awakeHelp(a, n.platform || null), names = new Map(AWAKE(a.battery));
  return [el('p', { text: '다른 기기에서 접속하려면 컴퓨터가 켜져 있어야 합니다.' }), h.items.map((i) => el('p', {}, el('b', { text: names.get(i.value) || i.title }), ' ' + i.text)), h.notes.map((t) => el('p', { text: plain(t) }))];
}
/** 켜 두기로 했는데 걸리지 않은 까닭(서버의 판정 값). */
const awakeFail = (n: any): string => (n.keep_awake?.reason === 'unsupported-platform' ? '이 운영체제는 지원하지 않습니다' : n.keep_awake?.reason === 'tool-missing' ? '필요한 시스템 도구를 찾지 못했습니다' : '시작하지 못했습니다');

// ── 안 쓰는 AI 자동 종료 ──
const MINUTES = [
  ['done', 'done_minutes', 'doneMin', '작업이 끝난 뒤', null],
  ['asking', 'asking_minutes', 'askingMin', '답을 기다린 뒤', null],
  ['unknown', 'unknown_minutes', 'unknownMin', '상태를 모를 때', 'AI가 작업을 마쳤는지 알리지 않은 세션에 적용합니다.'],
  ['stale', 'stale_minutes', 'staleMin', '오래 남은 세션 확인', '뒤에서 도는 작업이 있다고 알렸거나 대화 기록이 연결되지 않은 세션에 적용합니다. 도는 작업이 없으면 끄고, 있으면 AI에게 아직 필요한지 묻습니다. AI가 한 번 답하므로 사용량이 듭니다.'],
] as const;
type MinKey = typeof MINUTES[number][0];
const minHelp = (...more: string[]): Kid => ['아무도 보지 않는 세션의 AI를 시간이 지나면 끕니다. 대화는 남고, 말을 걸면 이어집니다. 0이면 끄지 않습니다.',
  '누군가 보고 있거나 작업 중인 세션, 다시 깨우기나 사용량 한도가 풀리기를 기다리는 세션은 끄지 않습니다.', ...more].map((text) => el('p', { text }));
const minOf = (v: string): number | null => (v.trim() === '' ? null : Number(v));
const minCheck = (c: Record<MinKey, string>): string | null => (MINUTES.every(([k]) => { const m = minOf(c[k]); return m === null || (Number.isInteger(m) && m >= 0 && m <= 43200); }) ? null : '분은 0에서 43,200 사이의 정수로 적어 주세요.');
const minRows = (cur: Record<MinKey, string>, set: (p: Partial<Record<MinKey, string>>) => void, base: Record<string, unknown>): Kid =>
  MINUTES.map(([k, , b, name, help]) => row(name, { help }, num(cur[k], (v) => set({ [k]: v }), { unit: '분', max: 43200, placeholder: typeof base[b] === 'number' ? String(base[b]) : '-' })));
const minText = (v: unknown): string => (typeof v === 'number' ? String(v) : '');
/** 이 컴퓨터에 실제로 적용되는 상태(#5043). 켰어도 판정하지 않는 컴퓨터(윈도우 · 옛 연결 프로그램 · 중앙 자리)는 켜졌다고 하지 않는다. */
const stopText = (n: any): string => { const e = n.stop_rule_effective; return !e ? '' : !e.enabled ? '꺼짐' : n.stop_rule_note ? '적용 안 됨' : '켜짐'; };

/** 옆 창이 다루는 한 대. again 은 목록을 다시 읽고, 그 사이 바뀐 값을 n 에 담는다. 목록에서 빠졌으면 창을 닫는다. */
interface Pane { n: any; own: boolean; who: (id: string) => string; links: () => MachineLink[]; again: () => Promise<void>; close: () => void }

function stopTab(c: Pane): HTMLElement {
  const host = el('div', {}) as HTMLElement;
  const build = (): void => {
    const n = c.n, own = n.stop_rule || {}, ws = n.stop_rule_workspace || {}, now = stopText(n);
    const d = draft(host, { use: own.enabled === true ? 'on' : own.enabled === false ? 'off' : '', done: minText(own.done_minutes), asking: minText(own.asking_minutes), unknown: minText(own.unknown_minutes), stale: minText(own.stale_minutes) }, {
      check: minCheck, redraw: build,
      save: async (_p, cur) => {
        const r = await post(n, '/stop-rule', { enabled: cur.use === '' ? null : cur.use === 'on', done_minutes: minOf(cur.done), asking_minutes: minOf(cur.asking), unknown_minutes: minOf(cur.unknown), stale_minutes: minOf(cur.stale) });
        for (const k of ['stop_rule', 'stop_rule_effective', 'stop_rule_workspace', 'stop_rule_note']) if (r && k in r) c.n[k] = r[k];
        void c.again();
      },
    });
    const note = n.stop_rule_note ? plain(n.stop_rule_note) : n.platform === 'win32' ? 'Windows 컴퓨터는 아직 지원하지 않습니다.' : null;
    paint(host, group('안 쓰는 AI 자동 종료', { help: minHelp('칸을 비우면 팀 기본값을 따릅니다.') },
      row('사용', { sub: note }, now ? value('지금 ' + now, 'mut') : null,
        select([['', '팀 기본값' + (typeof ws.enabled === 'boolean' ? ` (${ws.enabled ? '켜짐' : '꺼짐'})` : '')], ['on', '켜기'], ['off', '끄기']], d.cur.use, (use) => d.set({ use }))),
      minRows(d.cur, (p) => d.set(p), ws)));
  };
  build();
  return host;
}

// ── 상태 ──
function statTab(c: Pane): HTMLElement {
  const host = el('div', {}) as HTMLElement;
  const d = draft(host, { name: nameOf(c.n), slots: typeof c.n.task_slots === 'number' ? String(c.n.task_slots) : '' }, {
    check: (x) => (x.name.trim() ? null : '이름을 적어 주세요.'), redraw: () => draw(),
    save: async (p, x) => {
      if ('name' in p) { const r = await post(c.n, '/name', { name: x.name.trim() }); c.n.name = typeof r?.name === 'string' ? r.name : x.name.trim(); }
      if ('slots' in p) { const slots = x.slots === '' ? null : Number(x.slots); await post(c.n, '/task-slots', { slots }); c.n.task_slots = slots; }
      await c.again();
    },
  });
  /** 바꾸고 나서 목록과 이 화면을 다시 그린다. */
  const did = async (text: string): Promise<void> => { toast(text); await c.again(); draw(); };
  async function share(on: boolean): Promise<boolean> {
    const n = c.n, ok = on
      ? await ask({ title: nameOf(n) + ' 컴퓨터를 팀에 공유할까요?', body: '팀원 누구나 이 컴퓨터에서 세션을 열고 파일과 도구를 쓸 수 있게 됩니다. 개인 자료가 있는 컴퓨터는 공유하지 않는 것이 좋습니다.', yes: '공유' })
      : await ask({ title: nameOf(n) + ' 컴퓨터의 공유를 끝낼까요?', body: '연결한 사람만 쓸 수 있게 됩니다. 이미 열린 팀원의 세션은 끝날 때까지 남습니다.', yes: '공유 끝내기' });
    if (!ok) return false;
    const r = await post(n, '/share', { shared: on });
    n.shared = on;
    await did(on ? '팀에 공유했습니다.' : '공유를 끝냈습니다.' + (r?.disabled_jobs?.length ? ` 이 컴퓨터에서 실행하던 팀의 자동 실행 ${r.disabled_jobs.length}개를 껐습니다.` : ''));
    return true;
  }
  async function rotate(): Promise<void> {
    if (!await ask({ title: '접속 열쇠를 다시 발급할까요?', body: '지금 열쇠는 바로 못 쓰게 됩니다. 그 컴퓨터에서 연결 명령을 다시 실행해야 다시 연결됩니다.', yes: '다시 발급' })) return;
    await post(c.n, '/rotate', {});
    //  새 열쇠는 화면에 띄우지 않는다. 아래 명령이 그 컴퓨터의 로그인으로 직접 받아 간다.
    command('접속 열쇠를 다시 발급했습니다', '그 컴퓨터의 터미널에서 실행하면 다시 연결됩니다.', DAEMON + ' --id ' + c.n.id);
    await c.again(); draw();
  }
  async function remove(): Promise<void> {
    if (!await ask({ title: nameOf(c.n) + ' 컴퓨터를 지울까요?', body: '연결을 끊고 목록에서 뺍니다. 컴퓨터의 파일은 남습니다. 다시 연결하려면 그 컴퓨터에서 연결 명령을 실행하세요.', yes: '지우기', danger: true })) return;
    await api('/api/ui/nodes/' + encodeURIComponent(c.n.id), { method: 'DELETE' });
    toast('컴퓨터를 지웠습니다.'); c.close(); await c.again();
  }
  function draw(): void {
    const n = c.n, cut = n.enabled === false, on = !!n.online, pc = pcOf(n), v = viewOf(n), a = awakeSetting(n.keep_awake), sleepy = n.link_diag?.suspected === 'sleep', seen = agoText(pc.lastSeen, Date.now());
    const old = on && !n.stale_note && n.agent_latest !== true;
    const awake: Kid = !on || cut ? value('확인할 수 없음', 'mut')
      : !a ? value(n.platform === 'linux' ? '지원하지 않음' : '연결 프로그램을 업데이트하면 정할 수 있음', 'mut')
        : [a.failed ? value(awakeFail(n), 'warn') : null, a.failed && c.own && awakeReady(n) ? button('다시 시도', async () => { if (await setAwake(n, awakeOptions(a).selected)) draw(); }) : null, c.own && awakeReady(n) ? awakeSelect(n, () => { draw(); void c.again(); }) : value(awakeName(n))];
    paint(host,
      group('', null,
        c.own ? row('이름', null, input(d.cur.name, (name) => d.set({ name }), { max: 40, width: 240 })) : null,
        row('연결', { sub: sleepy ? null : linkNote(n) }, value(dots(pc.guest ? v.meta.split(' · ')[0] : platformLabel(pc.platform), on ? `세션 ${n.sessions || 0}개` : seen ? '마지막 연결 ' + seen : '연결한 적 없음'), 'mut'), stateOf(n)),
        row('연결 프로그램', { sub: n.stale_note ? ['이 컴퓨터의 AI를 찾지 못해 세션 목록에서 빠질 수 있습니다. 그 컴퓨터에서 ', mono(DAEMON), ' 명령을 다시 실행해 주세요.'] : old ? ['그 컴퓨터에서 ', mono(DAEMON), ' 명령을 다시 실행하면 최신 버전을 받습니다.'] : null },
          value(!on ? '연결되지 않아 확인할 수 없음' : n.agent_latest === true ? '최신 버전' : n.agent_latest === false ? '옛 버전' : '버전을 확인할 수 없음', on && n.agent_latest != null ? '' : 'mut'),
          !on ? null : n.stale_note ? status('응답 없음', 'bad') : old ? status('업데이트 필요', 'warn') : status('정상', 'ok')),
        row('켜짐 상태 유지', { help: awakeHints(n), sub: sleepy ? linkNote(n) : null }, awake),
        row('쓸 수 있는 AI', null, value(aiOf(n) || '없음', aiOf(n) ? '' : 'mut')),
        row('연결한 사람', null, value(c.who(n.owner_member))),
        row('라이블리 서버와 같은 컴퓨터', { sub: n.self ? '이 컴퓨터는 따로 연결할 필요가 없어 연결을 받지 않습니다. 세션은 중앙 컴퓨터에서 열어 주세요.' : null }, n.self ? status('맞음', 'warn') : value('아님'))),
      group('', null,
        row('팀에 공유', { help: '팀원이 이 컴퓨터에서 세션을 열고 파일과 도구를 쓸 수 있게 됩니다. 바꿔도 열려 있던 세션은 끊기지 않습니다.' }, toggle(!!n.shared, share)),
        row('새 작업 받기', { help: '끄면 이 컴퓨터의 연결을 막습니다. 등록은 그대로 남고, 언제든 다시 켤 수 있습니다.' }, toggle(!cut, (next) => setEnabled(n, next, did))),
        row('동시에 받는 작업 수', { help: 'AI가 이 컴퓨터에 맡긴 작업을 동시에 몇 개까지 실행할지 정합니다. 비우면 기본값을 따르고, 0이면 받지 않습니다. 사람이 연 세션은 세지 않습니다. 이미 실행 중인 작업은 멈추지 않습니다.' },
          num(d.cur.slots, (slots) => d.set({ slots }), { unit: '개', max: 16, placeholder: String(n.task_slots_default ?? 1), label: '동시에 받는 작업 수' })),
        row('접속 열쇠', { help: '열쇠가 유출됐을 때 다시 발급합니다.' }, button('다시 발급', rotate, '', { label: '접속 열쇠 다시 발급' }))),
      group('', null, row('컴퓨터 지우기', null, button('지우기', remove, 'danger', { label: '컴퓨터 지우기' }))));
  }
  draw();
  return host;
}
async function setEnabled(n: any, on: boolean, did: (text: string) => Promise<void>): Promise<boolean> {
  if (!on && !await ask({ title: nameOf(n) + ' 컴퓨터의 연결을 끊을까요?', body: '다른 기기에서 이 컴퓨터의 AI를 쓸 수 없게 됩니다. 등록은 남아 언제든 다시 연결할 수 있습니다.', yes: '연결 끊기', danger: true })) return false;
  await post(n, '/enable', { enabled: on });
  n.enabled = on;
  await did(on ? '다시 연결할 수 있습니다.' : '연결을 끊었습니다.');
  return true;
}

// ── 라이블리 사용(설치 기록) ──
//  컴퓨터와 설치 기록을 잇는 번호가 없어, 두 쪽이 보고한 컴퓨터 이름(호스트)이 같은 것으로 짝짓는다.
const hostKey = (h: unknown): string => String(h || '').toLowerCase().replace(/\.local$/, '');
const linksOf = (n: any, links: MachineLink[]): MachineLink[] => (hostKey(n.host) ? links.filter((m) => hostKey(m.host) === hostKey(n.host)) : []);
function linkTab(c: Pane): HTMLElement {
  const host = el('div', {}) as HTMLElement, mine = linksOf(c.n, c.links());
  const one = (m: MachineLink): HTMLElement => {
    const h = el('div', {}) as HTMLElement;
    machineLinkEditor(h, m, () => { void c.again().then(() => { if (!c.links().some((x) => x.id === m.id)) h.replaceChildren(group('', null, none('설치 기록 없음')) as Node); }); });
    return h;
  };
  host.append(...(!mine.length ? [group('', null, none('설치 기록 없음')) as Node] : mine.length === 1 ? [one(mine[0])] : [tabs(mine.map((m) => ({ key: m.id, label: dots(m.name, m.seen && agoText(m.seen, Date.now()) + ' 확인'), render: (h: HTMLElement) => { h.append(one(m)); } })), mine[0].id)]));
  return host;
}
function openLink(m: MachineLink, links: () => MachineLink[], again: () => Promise<void>): void {
  const h = el('div', {}) as HTMLElement;
  const w = dialog({ title: m.name, kind: 'side', body: h });
  machineLinkEditor(h, m, () => { retitle(w, m.name); void again().then(() => { if (!links().some((x) => x.id === m.id)) w.close(); }); });
}

// ── 연결 안내 ──
const cmdBox = (text: string): HTMLElement => el('pre', { class: 'st-x-d-cmd' }, mono(text)) as HTMLElement;
/** 명령 하나를 보여 주는 작은 창. */
function command(title: string, note: string, text: string, closed?: () => void): void {
  dialog({ title, kind: 'small', closed, body: [el('p', { class: 'st-x-d-p', text: note }), cmdBox(text)],
    foot: (close) => [button('연결 방법', () => howTo(), 'link'), el('span', { class: 'st-x-d-gap' }), copy(text, '명령 복사'), button('닫기', close, 'primary')] });
}
/** 컴퓨터 연결 방법. [나] 창의 내 컴퓨터도 같은 창을 연다. */
export function howTo(): void {
  let os = desktopOs() === 'win' ? 'windows' : 'mac';
  const host = el('div', {}) as HTMLElement, get = desktopDownloader(), lines = (): string => installCmd(location.origin, os) + '\n' + DAEMON;
  const draw = (): void => paint(host,
    group('데스크톱 앱', null, row('연결할 컴퓨터에 앱을 설치하고 로그인하세요', null, button('앱 받기', get))),
    group('터미널 명령', { right: segment([['mac', 'Mac, Linux'], ['windows', 'Windows']], os, (v) => { os = v; draw(); }, { label: '운영체제' }) },
      el('div', { class: 'st-x-d-in' }, cmdBox(lines()), el('p', { class: 'st-x-d-p', text: '첫 줄을 실행하면 브라우저에서 승인을 받습니다. 둘째 줄은 새 터미널을 열고 실행하세요.' }))));
  draw();
  dialog({ title: '컴퓨터 연결 방법', body: host, foot: (close) => [el('a', { class: 'st-lk', href: GUIDE, text: '사용 가이드', onclick: close }), el('span', { class: 'st-x-d-gap' }), button('명령 복사', async (b) => { await navigator.clipboard.writeText(lines()); b.textContent = '복사함'; setTimeout(() => { b.textContent = '명령 복사'; }, 1400); })] });
}
/** 공유 컴퓨터 등록. 아직 연결하지 않은 공용 서버의 자리를 먼저 만들고, 그 컴퓨터에서 연결 명령을 실행하면 이어진다. */
function addShared(reload: () => Promise<void>): void {
  let name = '', id = '';
  const go: HTMLButtonElement = button('등록', async () => {
    const key = id.trim();
    if (!key) throw new Error('영문 이름을 적어 주세요.');
    const r = await api('/api/ui/nodes', { method: 'POST', body: JSON.stringify({ id: key, name: name.trim() || key, shared: true }) });
    w.close(); toast('공유 컴퓨터를 등록했습니다.'); void reload();
    //  등록은 자리를 만든 것뿐이라 다음 할 일을 바로 준다. 접속 열쇠는 띄우지 않는다. 아래 명령이 관리자 로그인으로 받아 간다.
    command('연결 명령', '공유할 컴퓨터의 터미널에서 관리자 계정으로 실행하세요. 연결되면 목록에 온라인으로 나타납니다.', 'lively login\n' + DAEMON + ' --id ' + (r?.node ? r.node.id : key));
  }, 'primary');
  const w = dialog({ title: '공유 컴퓨터 등록', kind: 'small', help: '여럿이 함께 쓸 컴퓨터를 등록합니다. 팀원 누구나 쓸 수 있게 되니 개인 노트북이 아닌 공용 서버에만 쓰세요. 이미 연결한 내 컴퓨터는 내 컴퓨터 화면에서 공유할 수 있습니다.',
    body: group('', null,
      row('이름', null, input('', (v) => { name = v; }, { placeholder: '예: 빌드 서버 1호', max: 40, enter: () => go.click() })),
      row('영문 이름', { help: '영문 소문자, 숫자, 하이픈을 쓸 수 있습니다. 연결 명령에 그대로 들어갑니다.' }, input('', (v) => { id = v; }, { placeholder: 'build-server-1', mono: true, max: 64, enter: () => go.click() }))),
    foot: (close) => [button('설치 방법', () => howTo(), 'link'), el('span', { class: 'st-x-d-gap' }), button('취소', close), go] });
}

// ── 목록 ──
const retitle = (w: Dialog, name: string): void => { const h = w.root.querySelector('.st-dh h3'); if (h) h.textContent = name; };
/** 한 대의 옆 창. find 는 다시 읽은 목록에서 그 한 대를 찾는다(목록에서 빠졌으면 undefined). */
function openNode(n0: any, o: { own: boolean; who: (id: string) => string; links: () => MachineLink[]; load: () => Promise<boolean>; find: (id: string) => any }): void {
  const c: Pane = { n: n0, own: o.own, who: o.who, links: o.links, close: () => w.close(),
    again: async () => { if (!await o.load()) return; const f = o.find(n0.id); if (f) { c.n = f; retitle(w, nameOf(f)); } else w.close(); } };
  const w = dialog({ title: nameOf(n0), kind: 'side', tabs: [
    { key: 'stat', label: '상태', body: () => statTab(c) },
    o.own ? { key: 'link', label: '라이블리 사용', body: () => linkTab(c) } : null,
    { key: 'stop', label: '자동 종료', body: () => stopTab(c) },
    { key: 'disk', label: '저장 공간', body: () => nodeStorageTab(c.n, () => { void c.again(); }) },
  ] });
}
/** 두 목록을 합친다. 기본 목록은 내가 관리하는 것(관리자면 전체), usable=1 은 내가 쓸 수 있는 것(내 것과 공유).
 *  기본만 쓰면 구성원에게 공유 컴퓨터가 안 보이고, usable 만 쓰면 내가 막아 둔 내 컴퓨터가 사라져 다시 켤 방법이 없어진다. */
async function loadNodes(): Promise<any[]> {
  const [own, usable] = await Promise.all([api('/api/ui/nodes'), api('/api/ui/nodes?usable=1')]);
  const byId = new Map<string, any>();
  for (const n of [...(own?.nodes || []), ...(usable?.nodes || [])]) byId.set(n.id, n);
  return [...byId.values()];
}
const sorted = (l: any[]): any[] => { const by = new Map(l.map((n) => [n.id, n])); return sortMyComputers(readMyComputers({ nodes: l }), null).map((p) => by.get(p.id)); };
const whoIn = (data: any) => (id: string): string => { const m = (data?.members || []).find((x: any) => x.id === id); return (m && (m.display_name || m.id)) || id || '알 수 없음'; };

/** [내 컴퓨터]. */
export async function myNodesPanel(detail: HTMLElement, data: any): Promise<void> {
  const me = meId(), who = whoIn(data), body = el('div', {}, loading()) as HTMLElement;
  let nodes: any[] = [], links: MachineLink[] = [], linkErr: unknown = null;
  detail.replaceChildren(sectionHead('내 컴퓨터', ''), body);
  const mine = (): any[] => nodes.filter((n) => n.owner_member === me);
  /** 다시 읽고 그린다. 못 읽었으면 보던 목록을 두고 false. */
  const load = async (first = false): Promise<boolean> => {
    const [a, b] = await Promise.allSettled([loadNodes(), myMachineLinks()]);
    if (a.status === 'rejected') { if (first) paint(body, failed(a.reason, '연결한 컴퓨터를 불러오지 못했습니다.', () => { void load(true); })); else toast('목록을 다시 불러오지 못했습니다.', true); return false; }
    nodes = a.value; linkErr = b.status === 'rejected' ? b.reason || true : null;
    if (b.status === 'fulfilled') links = b.value;
    draw(); return true;
  };
  const open = (n: any): void => openNode(n, { own: true, who, links: () => links, load, find: (id) => mine().find((x) => x.id === id) });
  const did = async (text: string): Promise<void> => { toast(text); await load(); };
  const line = (n: any): HTMLElement => {
    const cut = n.enabled === false, v = viewOf(n);
    return item({ icon: iconOf(n), name: nameOf(n), open: () => open(n),
      sub: [dots(v.meta, n.shared && '팀에 공유 중', cut && '새 작업을 받지 않음', trouble(n)), awakeReady(n) ? [' · 켜짐 상태 유지 ', awakeSelect(n, draw, true)] : null],
      right: [stateOf(n), menu([{ label: '자세히', run: () => open(n) }, cut ? { label: '다시 연결 허용', run: () => setEnabled(n, true, did) } : { label: '연결 끊기', danger: true, run: () => setEnabled(n, false, did) }], '', nameOf(n))] });
  };
  const draw = (): void => {
    const own = sorted(mine()), team = sorted(nodes.filter((n) => n.owner_member !== me && n.shared)), used = new Set(own.flatMap((n) => linksOf(n, links)).map((m) => m.id)), lone = links.filter((m) => !used.has(m.id));
    paint(body,
      group('', null, own.length ? own.map(line) : none('연결한 컴퓨터 없음')),
      group('팀이 공유한 컴퓨터', null, team.length ? team.map((n) => item({ icon: iconOf(n), name: nameOf(n), sub: dots(who(n.owner_member), n.online && `세션 ${n.sessions || 0}개`, aiOf(n), trouble(n)), right: stateOf(n) })) : none()),
      linkErr ? notice('warn', '설치 기록을 불러오지 못했습니다. ', button('다시 불러오기', () => load(), 'link')) : group('스킬만 설치된 컴퓨터', { help: '스킬과 훅을 설치한 기록은 있지만 내가 라이블리에 연결하지 않은 컴퓨터입니다.' },
        lone.length ? lone.map((m) => item({ icon: ico(SETTINGS_ICONS.pc), name: m.name, sub: dots(m.name !== m.host && m.host, m.seen ? '마지막 확인 ' + agoText(m.seen, Date.now()) : '확인 기록 없음'), open: () => openLink(m, () => links, async () => { await load(); }) })) : none()));
    actions(body, button('컴퓨터 연결 방법', () => howTo()));
  };
  await load(true);
}

/** [컴퓨터]. 팀이 함께 쓰는 컴퓨터와, 구성원이 연결한 모든 컴퓨터가 따르는 자동 종료 기본값. */
export async function orgNodesPanel(detail: HTMLElement, data: any): Promise<void> {
  const who = whoIn(data), body = el('div', { class: 'st-x-d-pt' }, loading()) as HTMLElement, base = el('div', { class: 'st-x-d-pt' }, loading()) as HTMLElement;
  let nodes: any[] = [];
  detail.replaceChildren(sectionHead('컴퓨터', ''), body, base);
  const shared = (): any[] => nodes.filter((n) => n.shared);
  const load = async (first = false): Promise<boolean> => {
    try { nodes = (await api('/api/ui/nodes'))?.nodes || []; }
    catch (e) { if (first) paint(body, failed(e, '공유 컴퓨터를 불러오지 못했습니다.', () => { void load(true); })); else toast('목록을 다시 불러오지 못했습니다.', true); return false; }
    draw(); return true;
  };
  const draw = (): void => {
    const l = sorted(shared());
    paint(body, group('공유 컴퓨터', null, l.length ? l.map((n) => item({ icon: iconOf(n), name: nameOf(n), sub: dots(who(n.owner_member), n.online && `세션 ${n.sessions || 0}개`, trouble(n)),
      right: [stopText(n) ? el('span', { class: 'st-x-d-hm' }, tag('자동 종료 ' + stopText(n))) : null, stateOf(n)],
      open: () => openNode(n, { own: false, who, links: () => [], load, find: (id) => shared().find((x) => x.id === id) }) })) : none('공유 컴퓨터 없음')));
    actions(body, button('공유 컴퓨터 등록', () => addShared(async () => { await load(); }), 'primary'));
  };
  nodeStopPanel(base, data);
  //  기본값을 저장하면 그 값을 따르는 컴퓨터의 자동 종료 표시도 달라진다. 저장 줄이 사라질 때 한 번 다시 읽는다.
  let was = false;
  base.addEventListener('st-dirty', () => { const d = isDirty(base); if (was && !d) void load(); was = d; });
  await load(true);
}
