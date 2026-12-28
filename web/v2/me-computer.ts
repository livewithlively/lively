// me-computer.ts — 설정 «내 컴퓨터»(#5965). 목록은 웹에서도, «이 PC 설정» 은 데스크톱 앱 안에서만 선다.
//
//  원준 2026-12-09 구성안(내컴퓨터_설정화면_구성안.html) 그대로: 이 계정으로 연결한 컴퓨터 목록(이름 바꾸기 · 연결 끊기) +
//   이 PC 설정(AI 도구마다 [연결] · [설치하고 연결], 웹에서 이 PC 쓰기 토글, 자동 시작, 점검 · 업데이트). 다 잘 될 때 초록 상자는 없다.
//
//  데스크톱 앱이 따로 띄우던 창(«웹에서 이 컴퓨터를 쓸 수 있습니다» — AI 도구 연결 · 웹에서 이 컴퓨터 쓰기 · 자동 시작 · 점검 · 업데이트)을
//  없애고, 그 일을 여기서 한다. 앱은 다리(window.livelyDesktop.computer — desktop/preload/web.cjs)를 내어 준다:
//   · 상태를 주고(state · onChange), 이름 붙은 고정 동작만 받는다(nodeStart · setupApply …). 화면이 명령 · 경로를 정하지 못한다.
//   · 무언가를 까는 동작(setupApply · kitUpdate)과 이 컴퓨터를 웹에 여는 동작(nodeStart)은 앱이 **네이티브 확인 창**을 띄운다 —
//     여기서 다시 묻지 않는다(두 번 묻게 된다). 사람이 그만두면 아무 일도 없다.
//  ★ 웹에서 이 PC 쓰기를 **끄는** 쪽은 앱이 묻지 않는다(좁히는 동작) — 그래도 시험 삼아 눌렀다가 갑자기 꺼지면 당황스럽다(원준 2026-12-09)
//   → 이 화면이 확인 창을 띄운다. 켜기 · 끄기 동안엔 CLI 가 찍는 글 대신 진행 막대 한 줄을 보인다.
//  ★ CLI 의 날 글(step "log" — «노드 데몬 해제(LaunchAgent)» · «웹/REST 로 노드 삭제» 같은 터미널용 문구)은 이 화면에 싣지 않는다.
//   그 글이 필요하면 [기록 보기] 가 있다. 기록 상자에는 설정의 걸음(줄)과 실패 사유만 쌓인다.
//  판정(머리말에 무엇을 말할까 · 무엇을 미리 고를까)은 lib/computer-rules.ts(순수)에 있다.
import { api, el, toast } from '../core.js';
import { confirmDialog } from '../ui-primitives.js';
import { TOOL_LOGO } from '../lib/ai-logos.js';
import {
  actionResult, appFacingText, boundElsewhere, computerHead, connectTools, defaultToolPicks, headShown, readComputerState, toolAction,
  type ComputerAction, type ComputerState,
} from '../lib/computer-rules.js';
import { awakeHelp, awakeOptions, awakeSetting, type AwakeMode, pcRowView, readMyComputers, sortMyComputers, type MyComputer } from '../lib/my-computers.js';
import { computerKind } from '../lib/computer-kind.js';
import { guestSection } from './me-guest.js';
import { howTo } from '../admin-nodes.js';
import { actions, button } from '../settings-ui.js';

/** 앱이 내어 주는 다리 — 구 앱 · 브라우저에는 없다(없으면 이 칸을 그리지 않는다). */
interface ComputerBridge {
  state(): Promise<unknown>;
  workspace?(action: 'add' | 'unlink' | 'folder'): Promise<unknown>;
  nodeStart(): Promise<unknown>; nodeStop(): Promise<unknown>;
  setAutolaunch(on: boolean): Promise<unknown>;
  setupApply(o: { tools: string[] }): Promise<unknown>; setupSkip(): Promise<unknown>;
  doctor(): Promise<unknown>; kitUpdate(): Promise<unknown>; checkUpdate(): Promise<unknown>; logTail(): Promise<unknown>;
  onChange(cb: (s: unknown) => void): () => void;
  onProgress(cb: (p: unknown) => void): () => void;
}
interface DesktopBridge { computer?: ComputerBridge; onOpenSettings?: (cb: (v: { section?: string }) => void) => () => void; update?: { apply?: () => unknown } }
const desktop = (): DesktopBridge | null => { try { return (window as unknown as { livelyDesktop?: DesktopBridge }).livelyDesktop ?? null; } catch (_) { return null; } };

/** 이 화면이 «이 컴퓨터» 를 다룰 수 있나 — 앱이 다리를 내어 줬을 때만. */
export function computerBridge(): ComputerBridge | null {
  const c = desktop()?.computer;
  return c && typeof c.state === 'function' ? c : null;
}
/** 앱의 «이 컴퓨터 설정…»(트레이 · 메뉴)을 눌렀을 때 — 구독 해제 함수를 돌려준다. 다리가 없으면 아무것도 하지 않는다. */
export function onOpenComputerSettings(cb: () => void): () => void {
  const sub = desktop()?.onOpenSettings;
  if (typeof sub !== 'function') return () => { /* 다리 없음 */ };
  return sub((v) => { if (v && v.section === 'computer') cb(); });
}

/** 켜기 · 끄기 진행 막대를 적어도 이만큼은 보인다. */
const NODE_OP_MIN_MS = 900;
/** 켜기 · 끄기가 끝났는데 앱이 아직 옛 상태를 말하면 이만큼 더 기다린다 — 앱의 주기 실측(30초)이 한 번은 돌 만큼. */
const NODE_SETTLE_MS = 35_000;

const UPDATE_TEXT: Record<string, string> = {
  ready: '새 버전을 받아 두었습니다. 앱을 다시 시작하면 적용됩니다.',
  staging: '새 버전을 받았습니다. 설치를 준비하는 중입니다.',
  latest: '지금 버전이 최신입니다.',
  disabled: '이 앱은 자동 업데이트를 쓰지 않습니다.',
  error: '업데이트를 확인하지 못했습니다. 잠시 뒤 다시 해 보세요.',
};

/** 줄 앞 그림 — 노트북 · 모니터. 가져오기와 같은 판정(#6555 lib/computer-kind.ts — 잰 배터리, 못 쟀으면 이름). */
const PC_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16"/></svg>';
const DESKTOP_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8M12 17v4"/></svg>';
const PENCIL = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>';
const MORE = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>';
const iconBtn = (svg: string, label: string, onclick: (e: Event) => void, extra: Record<string, string> = {}): HTMLButtonElement => {
  const b = el('button', { class: 'v2mc-ibtn', type: 'button', 'aria-label': label, title: label, onclick, ...extra }) as HTMLButtonElement;
  b.innerHTML = svg;
  return b;
};

/**
 * 설정 창의 한 칸. `pane` 은 설정 창의 화면 규격(제목 · 한 줄 설명 · 내용)을 만드는 함수다.
 *  init 은 처음 펼 때 한 번 — 내 컴퓨터 목록을 읽고, 앱이면 이 PC 상태를 읽고 앱이 알려 오는 변화(onChange)와 진행(onProgress)을 받는다.
 */
export function computerPane(pane: (title: string, hint: string, ...kids: unknown[]) => HTMLElement): { node: HTMLElement; init: () => void } {
  const body = el('div', { class: 'v2mc' }) as HTMLElement;
  //  제목 옆 ? 의 글(#6702) — 켜 두어야 하는 까닭과, 이 목록에서 바꿀 수 없는 것이 어디 있는지. 웹에서는 이 PC 설정이 서지 않아 두 번째 문장이 그 안내다.
  const node = pane('내 컴퓨터', '다른 기기에서 접속하려면 컴퓨터가 절전 상태가 되지 않게 해 두세요. AI 도구 연결과 자동 시작은 그 컴퓨터의 라이블리 앱에서 바꿉니다.', body);
  const bridge = computerBridge();
  const guest = guestSection(() => paint());   // #6707 이 컴퓨터에서 격리 실행 — 상태를 스스로 읽고 그린다. 여기서는 자리만 준다
  let cur: ComputerState | null = null;
  let pcs: MyComputer[] | null = null;       // 내 컴퓨터 목록 — null = 아직 못 읽음
  let pcsErr = '';
  let renaming: string | null = null;        // 이름을 바꾸는 줄
  let menuFor: string | null = null;         // ⋯ 메뉴가 열린 줄
  let running: string | null = null;         // 이 화면이 시작한 작업(앱의 busy 가 오기 전에 버튼을 잠근다)
  let nodeOp: 'on' | 'off' | null = null;    // 웹에서 이 PC 쓰기를 켜거나 끄는 중 — 토글 아래 진행 막대
  let nodeErr = '';                          // 그동안 앱이 알려 온 실패 사유(기록 상자 대신 알림으로)
  let nodeWork = false;                      // 그동안 앱이 진행을 알려 왔나 — 실제로 명령이 돌았다는 표시(앱 확인 창 [취소] 면 오지 않는다)
  const log = el('pre', { class: 'v2mc-log', 'aria-live': 'polite', hidden: true }) as HTMLElement;
  const logLines: string[] = [];
  const say = (line: string): void => {
    if (!line) return;
    logLines.push(line); if (logLines.length > 200) logLines.splice(0, logLines.length - 200);
    log.textContent = logLines.join('\n'); log.hidden = false; log.scrollTop = log.scrollHeight;
  };
  const report = el('pre', { class: 'v2mc-report', hidden: true }) as HTMLElement;
  const show = (text: string): void => { report.textContent = text; report.hidden = !text; };

  const busyNow = (): boolean => !!running || !!cur?.busy;
  /** 버튼 · 토글을 잠글까 — 도는 작업이 있거나, 켜기 · 끄기 뒤 앱이 그 상태를 알려 오기를 기다리는 중. */
  const locked = (): boolean => busyNow() || !!nodeOp;
  /** 다리의 동작 하나를 돌린다 — 도는 동안 버튼을 잠그고, 끝나면 상태를 다시 읽는다. 그만둔 것은 조용히 지나간다. */
  async function run(name: string, fn: () => Promise<unknown>, done?: (r: { ok: boolean; text: string }) => void): Promise<void> {
    if (busyNow()) return;   // nodeOp 은 보지 않는다 — setNode 가 nodeOp 을 세운 뒤 이걸 부른다
    running = name; paint();
    let r: { ok: boolean; cancelled: boolean; text: string };
    try { r = actionResult(await fn()); }
    catch (e) { r = { ok: false, cancelled: false, text: String((e as { message?: string })?.message || e) }; }
    running = null;
    if (!r.cancelled) {
      if (done) done(r);
      else if (!r.ok) toast(`${name}을(를) 하지 못했습니다. ` + r.text, true);
    }
    await refresh();
  }
  function workspace(action: 'add' | 'unlink' | 'folder'): void {
    if (!bridge?.workspace) { toast('데스크톱 앱을 업데이트해 주세요.', true); return; }
    const result = { add: '이 워크스페이스에 연결했습니다.', unlink: '이 워크스페이스에서 연결을 해제했습니다.', folder: '선택한 폴더에서 새로 여는 세션에 적용됩니다.' };
    void run('워크스페이스 연결', () => bridge!.workspace!(action), r => toast(r.ok ? result[action] : '설정을 저장하지 못했습니다. ' + r.text, !r.ok));
  }
  const act = (a: ComputerAction): void => {
    if (!bridge) return;
    if (a === 'link') workspace('add');
    else if (a === 'setup') void applyTools(cur ? defaultToolPicks(cur) : []);
    else if (a === 'node-start') void setNode(true);
    else void run('라이블리 도구 업데이트', () => bridge.kitUpdate(), (r) => { show(r.text); if (!r.ok && !r.text) toast('업데이트하지 못했습니다.', true); });
  };
  /**
   * 웹에서 이 PC 쓰기 켜기 · 끄기. 끄기 전에 확인을 받는다(켜기는 앱이 네이티브 확인 창으로 묻는다 — 여기서 또 묻지 않는다).
   *  도는 동안 토글 아래 진행 막대를 보이고, 끝나면 바뀐 상태로 한 줄 알린다. 상태가 안 바뀌고 사유도 없으면(앱 확인 창의 [취소]) 조용히 지나간다.
   */
  async function setNode(on: boolean): Promise<void> {
    if (!bridge || locked()) { paint(); return; }
    if (!on) {
      const yes = await confirmDialog({
        title: '웹에서 이 PC 쓰기를 끌까요?', danger: true, confirmText: '끄기',
        message: '끄면 다른 컴퓨터에서 이 PC의 AI를 쓸 수 없고, 이 PC에서 돌던 세션에도 웹으로 들어갈 수 없습니다.',
        note: '다시 켜면 그대로 쓸 수 있습니다.',
      });
      if (!yes) { paint(); return; }
    }
    nodeOp = on ? 'on' : 'off'; nodeErr = ''; nodeWork = !on;   // 끄기는 앱이 묻지 않는다 — 늘 돈다
    const t0 = Date.now();
    await run(on ? '웹에서 이 PC 쓰기 켜기' : '웹에서 이 PC 쓰기 끄기', async () => {
      const r = await (on ? bridge.nodeStart() : bridge.nodeStop());
      //  끄기는 1초도 안 걸린다 — 막대가 번쩍하고 사라지면 무슨 일이 있었는지 모른다. 잠깐은 보이게 둔다.
      const wait = NODE_OP_MIN_MS - (Date.now() - t0);
      if (wait > 0) await new Promise((z) => setTimeout(z, wait));
      return r;
    }, (r) => { if (!r.ok && r.text) nodeErr = r.text; });
    //  ★ 끝났다고 다 켜진(꺼진) 게 아니다 — 앱이 에이전트를 띄우는 건 명령이 끝난 뒤라, 막 읽은 상태는 옛 값일 수 있다(원준 2026-12-09
    //   «켜기 눌러서 다 켜져도 토글이 on 이 안 되고 나갔다 들어와야 반영»). 앱이 그 상태를 알려 올 때까지 막대를 둔 채 기다린다.
    //   앱 확인 창에서 [취소] 했으면 답이 «사유 없음 + 안 바뀜» 으로 같다 — 진행 알림이 한 줄도 없었으면(nodeWork) 그건 취소다, 기다리지 않는다.
    if (!nodeErr && nodeWork && cur && cur.node.running !== on && document.contains(node)) await settle(on);
    nodeOp = null;
    paint();
    //  (#6095) 위 «내 컴퓨터» 목록도 다시 읽는다 — 처음 펼 때 한 번만 읽어서, 켜도 «아직 연결한 컴퓨터가 없습니다» 로 남았다.
    if (nodeWork) void loadPcs();
    if (nodeErr) toast(nodeErr, true);
    else if (cur && cur.node.running === on) toast(on ? '웹에서 이 PC를 쓸 수 있게 켰습니다.' : '웹에서 이 PC 쓰기를 껐습니다.');
    nodeErr = '';
  }
  let settled: (() => void) | null = null;
  /** 앱이 노드가 그 상태라고 알려 올 때까지(onChange · 다시 읽기) 기다린다. 상한이 지나면 그냥 끝낸다. */
  function settle(on: boolean): Promise<void> {
    return new Promise((done) => {
      let left = Math.ceil(NODE_SETTLE_MS / 2500);
      const finish = (): void => { clearInterval(tick); settled = null; done(); };
      settled = () => { if (cur?.node.running === on) finish(); };
      const tick = setInterval(() => {
        if (!document.contains(node) || --left <= 0) { finish(); return; }
        void bridge!.state().then((raw) => { const s = readComputerState(raw); if (s) { cur = s; paint(); settled?.(); } }).catch(() => { /* 다음 틱 */ });
      }, 2500);
    });
  }
  /** 토글 아래 진행 한 줄 — 이 화면이 켜고 끄는 중이거나, 앱(트레이 메뉴)이 켜고 끄는 중일 때. */
  function nodeProgressEl(s: ComputerState): HTMLElement | null {
    const op = nodeOp ?? (s.busy === 'node-start' ? 'on' : s.busy === 'node-stop' ? 'off' : null);
    if (!op) return null;
    return el('div', { class: 'v2mc-prog', role: 'status', 'data-node-op': op },
      el('span', { class: 'v2mc-prog-t', text: op === 'on' ? '켜는 중입니다…' : '끄는 중입니다…' }),
      el('div', { class: 'v2mc-prog-bar', 'aria-hidden': 'true' }, el('i')));
  }
  /** 설정 — 넘긴 도구를 (없으면 깔고) 라이블리와 잇는다. 앱이 무엇을 까는지 확인 창으로 한 번 더 묻는다. */
  async function applyTools(tools: string[]): Promise<void> {
    if (!bridge || !cur) return;
    if (!tools.length) { toast('이 PC에서 AI 도구를 찾지 못했습니다. 아래에서 설치할 도구를 골라 주세요.', true); return; }
    logLines.length = 0; log.textContent = ''; log.hidden = true;
    await run('이 PC 설정', () => bridge.setupApply({ tools }), (r) => {
      if (r.ok) toast('연결했습니다.');
      else { say(r.text || '설정을 끝내지 못했습니다.'); toast('설정을 끝내지 못했습니다. 아래 기록을 확인해 주세요.', true); }
    });
  }

  // ── 내 컴퓨터 목록(웹 · 앱 공통) ──
  async function loadPcs(): Promise<void> {
    try { pcs = readMyComputers(await api('/api/ui/nodes?mine=1')); pcsErr = ''; }
    catch (e) { pcsErr = String((e as { message?: string })?.message || '목록을 불러오지 못했습니다.'); }
    paint();
  }
  async function rename(id: string, name: string): Promise<void> {
    const v = name.trim();
    const was = pcs?.find((p) => p.id === id);
    renaming = null;
    if (!v || !was || v === was.name) { paint(); return; }
    try {
      const r = await api('/api/ui/nodes/' + encodeURIComponent(id) + '/name', { method: 'POST', body: JSON.stringify({ name: v }) });
      was.name = typeof r?.name === 'string' ? r.name : v;
      toast('이름을 바꿨습니다.');
    } catch (e) { toast('이름을 바꾸지 못했습니다. ' + String((e as { message?: string })?.message || '이름을 바꾸지 못했습니다.'), true); }
    paint();
  }
  async function setEnabled(p: MyComputer, enabled: boolean): Promise<void> {
    menuFor = null;
    if (!enabled) {
      const yes = await confirmDialog({
        title: `${p.name}의 연결을 끊을까요?`, danger: true, confirmText: '연결 끊기',
        message: '다른 컴퓨터에서 이 컴퓨터의 AI를 쓸 수 없게 됩니다. 그 컴퓨터의 앱과 AI 도구 설정은 지워지지 않습니다. 나중에 다시 허용할 수 있습니다.',
      });
      if (!yes) { paint(); return; }
    }
    try {
      await api('/api/ui/nodes/' + encodeURIComponent(p.id) + '/enable', { method: 'POST', body: JSON.stringify({ enabled }) });
      p.enabled = enabled;
      toast(enabled ? '다시 연결할 수 있습니다.' : '연결을 끊었습니다.');
    } catch (e) { toast('연결 설정을 바꾸지 못했습니다. ' + String((e as { message?: string })?.message || '바꾸지 못했습니다.'), true); }
    paint();
  }

  const changingPower = new Set<string>();
  async function setPower(p: MyComputer, mode: AwakeMode): Promise<void> {
    if (!p.awake || changingPower.has(p.id)) return;
    changingPower.add(p.id);
    paint();
    try {
      if (mode === 'always' && !await confirmDialog({
        title: p.name + '에서 배터리 사용 중에도 잠자기를 막을까요?',
        message: '화면이 꺼져도 컴퓨터가 계속 작동해 배터리가 더 빨리 닳을 수 있습니다.',
        note: '덮개를 닫거나 직접 잠자기를 선택하면 연결이 끊길 수 있습니다.',
        confirmText: '항상 잠자기 방지',
      })) return;
      const r = await api('/api/ui/nodes/' + encodeURIComponent(p.id) + '/keep-awake', {
        method: 'POST', body: JSON.stringify({ mode }),
      });
      const setting = awakeSetting(r?.keep_awake);
      if (!setting || setting.mode !== mode) throw new Error('잠자기 설정을 확인하지 못했습니다.');
      //  응답에 하드웨어가 빠졌으면(재는 중) 앞서 알던 값을 둔다 — 선택지가 노트북으로 되돌아가 출렁이지 않게.
      if (setting.battery === null && p.awake) { setting.battery = p.awake.battery; setting.lid = p.awake.lid; setting.standby = p.awake.standby; }
      const item = pcs?.find((c) => c.id === p.id);
      if (item) item.awake = setting;
      if (setting.failed) toast('설정을 저장했지만 잠자기 방지를 시작하지 못했습니다. 다시 시도해 주세요.', true);
      else toast('잠자기 설정을 저장했습니다.');
    } catch (e) {
      toast('잠자기 설정을 바꾸지 못했습니다. ' + ((e as Error).message || ''), true);
      await loadPcs();
    } finally {
      changingPower.delete(p.id);
      paint();
    }
  }

  const openHelp = new Set<string>();
  function powerControl(p: MyComputer): { control: HTMLElement; tip: HTMLElement } | null {
    if (!p.enabled || !p.online || (p.platform !== 'darwin' && p.platform !== 'win32')) return null;
    const control = el('div', { class: 'v2mc-power' });
    const help = el('button', {
      class: 'v2-def-q', type: 'button', text: '?', 'aria-label': p.name + ' 잠자기 설정 설명',
      'aria-expanded': String(openHelp.has(p.id)), 'aria-controls': 'v2mc-help-' + p.id,
    });
    const tip = el('div', { class: 'v2-def-tip', id: 'v2mc-help-' + p.id, role: 'note', hidden: !openHelp.has(p.id) });
    help.onclick = () => {
      tip.hidden = !tip.hidden;
      if (tip.hidden) openHelp.delete(p.id);
      else openHelp.add(p.id);
      help.setAttribute('aria-expanded', String(!tip.hidden));
    };
    if (!p.awake) {
      control.append(el('span', { text: '잠자기 설정 업데이트 필요' }), help);
      tip.textContent = '이 컴퓨터에서 라이블리 연결 프로그램을 업데이트한 뒤 설정해 주세요.';
      return { control, tip };
    }

    //  #6555 — 이름표 없이 선택지가 상태를 말한다(데스크톱: 잠자기 방지 / 잠자기 허용 · 노트북: 셋). 판정은 lib/my-computers.ts.
    //  물음표 설명 — 왜 · 선택지마다 한 줄(지금 설정 표시) · 그 기기만의 주의(원준 2026-12-18).
    const h = awakeHelp(p.awake, p.platform);
    tip.classList.add('v2mc-help');
    tip.append(el('p', { class: 'v2mc-help-intro', text: h.intro }),
      el('ul', { class: 'v2mc-help-opts' }, ...h.items.map((i) => el('li', { 'data-opt': i.value, ...(i.current ? { 'aria-current': 'true' } : {}) },
        el('span', { class: 'v2mc-help-name' }, el('b', { text: i.title }), i.current ? el('span', { class: 'v2mc-help-now', text: '지금 설정' }) : null),
        el('span', { class: 'v2mc-help-what', text: i.text })))));
    if (h.notes.length) tip.append(el('div', { class: 'v2mc-help-notes' }, ...h.notes.map((text) => el('p', { text }))));
    const pending = changingPower.has(p.id);
    const { options, selected } = awakeOptions(p.awake);
    const sel = el('select', { 'aria-label': p.name + ' 잠자기 설정', 'data-awake': p.id },
      ...options.map((o) => el('option', { value: o.value, text: o.text }))) as HTMLSelectElement;
    sel.value = selected;
    sel.disabled = pending || locked();
    sel.onchange = () => { void setPower(p, sel.value as AwakeMode); };
    control.append(sel, help);
    if (pending) control.append(el('span', { role: 'status', text: '변경 중입니다…' }));
    //  다시 시도는 보이는 값으로 — 데스크톱에 남은 «항상» 은 «방지»(ac)로 보내야 배터리 확인 창이 뜨지 않는다.
    else if (p.awake.failed) control.append(btn('잠자기 방지 다시 시도', () => { void setPower(p, selected); }));
    return { control, tip };
  }

  function pcRow(p: MyComputer): HTMLElement {
    const v = pcRowView(p, { thisId: bridge ? cur?.node.id ?? null : null, thisConnected: cur?.node.connected ?? null, now: Date.now() });
    const li = el('li', { class: 'v2mc-pc' + (v.isThis ? ' is-this' : ''), 'data-pc': p.id }) as HTMLElement;
    const ic = el('span', { class: 'v2mc-pc-ic' }); ic.innerHTML = computerKind(p.awake?.battery, p.name + ' ' + p.id) === 'desktop' ? DESKTOP_ICON : PC_ICON;
    if (renaming === p.id) {
      const input = el('input', { class: 'v2mc-ren-in', value: p.name, maxlength: '40', 'aria-label': '컴퓨터 이름' }) as HTMLInputElement;
      const form = el('form', { class: 'v2mc-ren' }, input,
        el('button', { class: 'btn btn-primary btn-sm', type: 'submit', text: '저장' }),
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '취소', onclick: () => { renaming = null; paint(); } })) as HTMLFormElement;
      form.onsubmit = (e) => { e.preventDefault(); void rename(p.id, input.value); };
      input.onkeydown = (e) => { if (e.key === 'Escape') { e.stopPropagation(); renaming = null; paint(); } };
      li.append(ic, form);
      queueMicrotask(() => { input.focus(); input.select(); });
      return li;
    }
    const name = el('div', { class: 'v2mc-pc-name' }, el('b', { text: p.name }),
      v.isThis ? el('span', { class: 'v2mc-tag', text: '이 PC' }) : null,
      iconBtn(PENCIL, '이름 바꾸기', () => { renaming = p.id; menuFor = null; paint(); }, { 'data-rename': p.id }));
    const power = powerControl(p);
    const meta = v.meta ? el('div', { class: 'v2mc-pc-meta' }, v.meta, power?.control) : null;
    const txt = el('div', { class: 'v2mc-pc-txt' }, name, meta);
    const pill = el('span', { class: 'pill' + (v.tone === 'ok' ? ' pill-ok' : v.tone === 'cut' ? ' pill-warn' : ''), text: v.pill });
    const more = iconBtn(MORE, '더 보기', (e) => { e.stopPropagation(); menuFor = menuFor === p.id ? null : p.id; paint(); },
      { 'data-menu': p.id, 'aria-expanded': String(menuFor === p.id), 'aria-haspopup': 'menu' });
    li.append(ic, txt, pill, more);
    if (power) li.append(power.tip);
    if (menuFor === p.id) {
      li.append(el('div', { class: 'v2mc-menu', role: 'menu' },
        p.enabled
          ? el('button', { class: 'v2mc-menu-danger', type: 'button', role: 'menuitem', text: '연결 끊기', 'data-cut': p.id, onclick: () => { void setEnabled(p, false); } })
          : el('button', { type: 'button', role: 'menuitem', text: '다시 연결 허용', 'data-allow': p.id, onclick: () => { void setEnabled(p, true); } })));
    }
    return li;
  }
  function listEl(): HTMLElement {
    if (!pcs) return el('p', { class: 'v2mc-none', text: pcsErr || '불러오는 중' });
    if (!pcs.length) return el('p', { class: 'v2mc-none', text: '연결한 컴퓨터 없음' });
    const list = el('ul', { class: 'v2mc-pcs' }, ...sortMyComputers(pcs, bridge ? cur?.node.id ?? null : null).map(pcRow));
    return list;
  }

  const btn = (text: string, onclick: () => void, cls = 'btn btn-ghost btn-sm'): HTMLButtonElement => {
    const b = el('button', { class: cls, type: 'button', text, onclick }) as HTMLButtonElement;
    b.disabled = locked();
    return b;
  };
  const ACTION_LABEL: Record<ComputerAction, string> = { link: '이 PC를 여기에도 연결', setup: '설정 시작', 'node-start': '켜기', 'kit-update': '업데이트' };
  const toggle = (label: string, desc: string, on: boolean, onchange: (on: boolean) => void, key: string, title = false): HTMLElement => {
    const sw = el('input', { type: 'checkbox', class: 'cn-sw', role: 'switch', 'aria-label': label, 'data-sw': key }) as HTMLInputElement;
    sw.checked = on; sw.disabled = locked();
    sw.onchange = () => onchange(sw.checked);
    return el('label', { class: 'v2mc-sw' + (title ? ' v2mc-sw-top' : '') },
      el('span', { class: 'v2mc-sw-t' }, title ? el('h4', { class: 'v2me-sec-t', text: label }) : el('b', { text: label }), el('span', { text: desc })), sw);
  };

  /** 이 PC 설정(앱 안에서만) */
  function mineEl(s: ComputerState): HTMLElement[] {
    const thisRow = s.node.id && pcs ? pcs.find((p) => p.id === s.node.id) : null;
    let head: HTMLElement | null = null;
    if (thisRow && !thisRow.enabled) {
      //  이 PC 를 끊었다 — 앱은 다시 붙으려 해도 거절된다. «연결하는 중» 을 띄우지 않고 그 사실과 되돌리는 문을 준다.
      head = el('div', { class: 'v2mc-head v2mc-warn', role: 'status' },
        el('div', { class: 'v2mc-head-t' }, el('b', { text: '연결을 끊은 PC입니다' }), el('p', { text: '다른 컴퓨터에서 이 PC의 AI를 쓸 수 없습니다.' })),
        btn('다시 연결 허용', () => { void setEnabled(thisRow, true); }, 'btn btn-primary btn-sm'));
    } else {
      const h = computerHead(s, location.origin);
      if (headShown(h)) {
        head = el('div', { class: 'v2mc-head v2mc-' + h.tone, role: 'status' },
          el('div', { class: 'v2mc-head-t' }, el('b', { text: h.title }), el('p', { text: h.body })),
          h.action ? btn(ACTION_LABEL[h.action], () => act(h.action!), 'btn btn-primary btn-sm') : null,
          h.action === 'setup' && !s.setup.done && !s.setup.skipped ? btn('나중에 하기', () => { void run('나중에 하기', () => bridge!.setupSkip()); }) : null);
      }
    }

    const toolRows = s.tools.map((t) => {
      const a = toolAction(t);
      const logo = el('span', { class: 'v2mc-logo' }); logo.innerHTML = TOOL_LOGO[t.id] || '';
      return el('div', { class: 'v2mc-tool', 'data-tool': t.id }, logo, el('span', { class: 'v2mc-tool-l', text: t.label }),
        a === 'linked' ? el('span', { class: 'pill pill-ok', text: '연결됨' })
          : btn(a === 'connect' ? '연결' : '설치하고 연결', () => { void applyTools(connectTools(s, t.id)); }, a === 'connect' ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm'));
    });
    const toolsSec = el('section', { class: 'v2me-sec' },
      el('div', { class: 'v2me-sec-h' }, el('h4', { class: 'v2me-sec-t', text: 'AI 도구 연결' })),
      el('p', { class: 'v2me-sec-d', text: '연결한 AI는 라이블리의 지식과 프로젝트를 보고 일합니다.' }),
      el('div', { class: 'v2mc-tools' }, ...toolRows), log);

    const controls = s.multiple && bridge?.workspace ? el('section', { class: 'v2me-sec' },
      el('h4', { class: 'v2me-sec-t', text: '이 워크스페이스에서 쓸 폴더' }),
      el('p', { class: 'v2me-sec-d', text: '선택한 폴더와 그 안에서 새로 시작하는 대화를 여기에 기록합니다. 여러 곳에서 허용한 폴더는 선택할 때까지 기록하지 않습니다.' }),
      btn('폴더 선택', () => workspace('folder')),
      btn('이 워크스페이스 연결 해제', () => workspace('unlink'))) : null;
    const nodeSec = el('section', { class: 'v2me-sec' },
      toggle('웹에서 이 PC 쓰기', '켜 두면 다른 컴퓨터에서 로그인해도 이 PC의 AI를 쓸 수 있습니다.', nodeOp ? nodeOp === 'on' : s.node.running,
        (on) => { void setNode(on); }, 'node', true),
      nodeProgressEl(s),
      toggle('컴퓨터를 켤 때 라이블리 앱 자동 시작', '로그인하면 앱이 조용히 떠서 워크스페이스에 이어 둡니다.', s.autolaunch,
        (on) => { void run('자동 시작', () => bridge!.setAutolaunch(on)); }, 'auto'));

    const fixSec = el('section', { class: 'v2me-sec' },
      el('div', { class: 'v2me-sec-h' }, el('h4', { class: 'v2me-sec-t', text: '점검 · 업데이트' })),
      el('p', { class: 'v2me-sec-d', text: `앱 ${s.appVersion || '버전 모름'} · 라이블리 도구 ${s.kitVersion || '없음'}` }),
      el('div', { class: 'v2mc-acts' },
        btn('점검', () => { void run('점검', () => bridge!.doctor(), (r) => show(r.text || (r.ok ? '문제를 찾지 못했습니다.' : '점검하지 못했습니다.'))); }),
        btn('라이블리 도구 업데이트', () => act('kit-update')),
        btn('앱 업데이트 확인', () => { void run('앱 업데이트 확인', () => bridge!.checkUpdate().then((u) => {
          const st = String((u as { status?: unknown } | null)?.status ?? 'error');
          return { ok: st !== 'error', text: UPDATE_TEXT[st] ?? UPDATE_TEXT.error };
        }), (r) => show(r.text)); }),
        //  기록 보기는 결과 꼴이 아니라 **글 한 덩어리**로 답한다(계약 — desktop/main/ipc-contract.mjs). 결과 꼴로 읽으면 늘 빈 글이 된다.
        btn('기록 보기', () => { void run('기록 보기', () => bridge!.logTail().then((t) => ({ ok: true, text: typeof t === 'string' ? t : '' })), (r) => show(r.text || '남은 기록이 없습니다.')); })),
      report);

    //  앱과 웹에서 여는 세션의 기본 자리라, 쓸 수 있는 컴퓨터면 격리 실행을 먼저 보인다.
    const guestFirst = guest.usable();
    return [el('div', { class: 'v2mc-grp' }, el('div', { class: 'v2mc-grp-l', text: '이 PC 설정' }), ...(guestFirst ? [guest.node] : []), ...(head ? [head] : []),
      ...(s.workspaceLink === 'available' || boundElsewhere(s.gatewayUrl, location.origin)
        ? [] : [toolsSec, nodeSec, ...(controls ? [controls] : [])]), ...(guestFirst ? [] : [guest.node]), fixSec)];
  }

  function paint(): void {
    const kids: HTMLElement[] = [listEl()];
    if (bridge) kids.push(...(cur ? mineEl(cur) : [el('p', { class: 'v2mc-none v2mc-grp', text: '이 PC의 상태를 읽는 중' })]));
    body.replaceChildren(...kids);
  }

  async function refresh(): Promise<void> {
    if (!bridge) { paint(); return; }
    try { cur = readComputerState(await bridge.state()) ?? cur; } catch (_) { /* 못 읽었다 — 앞 상태를 둔다 */ }
    paint();
  }

  const init = (): void => {
    paint();
    actions(body, button('컴퓨터 연결 방법', () => howTo()));
    void loadPcs();
    //  ⋯ 메뉴 밖을 누르면 닫는다
    body.addEventListener('click', (e) => { if (menuFor && !(e.target as HTMLElement).closest('.v2mc-menu, [data-menu]')) { menuFor = null; paint(); } });
    if (!bridge) return;
    guest.init();
    //  설정 창이 닫히면 이 칸은 문서에서 떨어진다 — 그 뒤에 온 알림에서 구독을 푼다(창이 닫힘을 알려 주지 않는다).
    const offs: Array<() => void> = [];
    const alive = (): boolean => { if (document.contains(node)) return true; offs.splice(0).forEach((f) => { try { f(); } catch (_) { /* noop */ } }); return false; };
    offs.push(bridge.onChange((raw) => { if (!alive()) return; const s = readComputerState(raw); if (s) { cur = s; paint(); settled?.(); } }));
    offs.push(bridge.onProgress((p) => {
      if (!alive()) return;
      const o = (p ?? {}) as { step?: unknown; text?: unknown };
      if (typeof o.text !== 'string') return;
      //  (#6535) 옛 앱은 CLI 의 «`lively login` 을 실행하세요» 를 그대로 보낸다 — 화면에는 앱의 말로(computer-rules appFacingText).
      const text = appFacingText(o.text);
      //  켜기 · 끄기 중 — 실패 사유만 받아 두고(끝나면 알림) 기록 상자는 건드리지 않는다.
      if (nodeOp) { nodeWork = true; if (o.step === 'error') nodeErr = text; return; }
      if (o.step === 'log') return;   // CLI 의 날 글 — 화면에 싣지 않는다(머리말 ★)
      say(text);
    }));
    void refresh();
  };
  return { node, init };
}
