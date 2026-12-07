// me-computer.ts — 설정 «이 컴퓨터»(#5965 «창은 하나»). 데스크톱 앱 안에서만 선다.
//
//  데스크톱 앱이 따로 띄우던 창(«웹에서 이 컴퓨터를 쓸 수 있습니다» — AI 도구 연결 · 웹에서 이 컴퓨터 쓰기 · 자동 시작 · 점검 · 업데이트)을
//  없애고, 그 일을 여기서 한다. 앱은 다리(window.livelyDesktop.computer — desktop/preload/web.cjs)를 내어 준다:
//   · 상태를 주고(state · onChange), 이름 붙은 고정 동작만 받는다(nodeStart · setupApply …). 화면이 명령 · 경로를 정하지 못한다.
//   · 무언가를 까는 동작(setupApply · kitUpdate)과 이 컴퓨터를 웹에 여는 동작(nodeStart)은 앱이 **네이티브 확인 창**을 띄운다 —
//     여기서 다시 묻지 않는다(두 번 묻게 된다). 사람이 그만두면 아무 일도 없다.
//  판정(머리말에 무엇을 말할까 · 무엇을 미리 고를까)은 lib/computer-rules.ts(순수)에 있다.
import { el, toast } from '../core.js';
import {
  actionResult, computerHead, defaultToolPicks, readComputerState, toolBadge,
  type ComputerAction, type ComputerState,
} from '../lib/computer-rules.js';

/** 앱이 내어 주는 다리 — 구 앱 · 브라우저에는 없다(없으면 이 칸을 그리지 않는다). */
interface ComputerBridge {
  state(): Promise<unknown>;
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

const UPDATE_TEXT: Record<string, string> = {
  ready: '새 버전을 받아 두었습니다. 앱을 다시 시작하면 적용됩니다.',
  staging: '새 버전을 받았습니다. 설치를 준비하는 중입니다.',
  latest: '지금 버전이 최신입니다.',
  disabled: '이 앱은 자동 업데이트를 쓰지 않습니다.',
  error: '업데이트를 확인하지 못했습니다. 잠시 뒤 다시 해 보세요.',
};

/**
 * 설정 창의 한 칸. `pane` 은 설정 창의 화면 규격(제목 · 한 줄 설명 · 내용)을 만드는 함수다.
 *  init 은 처음 펼 때 한 번 — 상태를 읽고, 앱이 알려 오는 변화(onChange)와 진행(onProgress)을 받는다.
 */
export function computerPane(pane: (title: string, hint: string, ...kids: unknown[]) => HTMLElement): { node: HTMLElement; init: () => void } {
  const body = el('div', { class: 'v2mc' }) as HTMLElement;
  const node = pane('이 컴퓨터', '이 컴퓨터의 AI 도구를 라이블리에 잇고, 워크스페이스에서 이 컴퓨터를 쓰게 합니다.', body);
  const bridge = computerBridge();
  let cur: ComputerState | null = null;
  let picks: Set<string> | null = null;      // 사람이 고른 도구 — 한 번 고르면 상태가 바뀌어도 그대로 둔다
  let running: string | null = null;         // 이 화면이 시작한 작업(앱의 busy 가 오기 전에 버튼을 잠근다)
  const log = el('pre', { class: 'v2mc-log', 'aria-live': 'polite', hidden: true }) as HTMLElement;
  const logLines: string[] = [];
  const say = (line: string): void => {
    if (!line) return;
    logLines.push(line); if (logLines.length > 200) logLines.splice(0, logLines.length - 200);
    log.textContent = logLines.join('\n'); log.hidden = false; log.scrollTop = log.scrollHeight;
  };
  const report = el('pre', { class: 'v2mc-report', hidden: true }) as HTMLElement;
  const show = (text: string): void => { report.textContent = text; report.hidden = !text; };

  const locked = (): boolean => !!running || !!cur?.busy;
  /** 다리의 동작 하나를 돌린다 — 도는 동안 버튼을 잠그고, 끝나면 상태를 다시 읽는다. 그만둔 것은 조용히 지나간다. */
  async function run(name: string, fn: () => Promise<unknown>, done?: (r: { ok: boolean; text: string }) => void): Promise<void> {
    if (locked()) return;
    running = name; paint();
    let r: { ok: boolean; cancelled: boolean; text: string };
    try { r = actionResult(await fn()); }
    catch (e) { r = { ok: false, cancelled: false, text: String((e as { message?: string })?.message || e) }; }
    running = null;
    if (!r.cancelled) {
      if (done) done(r);
      else if (!r.ok) toast(r.text || `${name}을(를) 하지 못했습니다.`, true);
    }
    await refresh();
  }
  const act = (a: ComputerAction): void => {
    if (!bridge) return;
    if (a === 'setup') void startSetup();
    else if (a === 'node-start') void run('웹에서 이 컴퓨터 쓰기 켜기', () => bridge.nodeStart());
    else void run('라이블리 도구 업데이트', () => bridge.kitUpdate(), (r) => { show(r.text); if (!r.ok && !r.text) toast('업데이트하지 못했습니다.', true); });
  };
  async function startSetup(): Promise<void> {
    if (!bridge || !cur) return;
    const tools = [...(picks ?? new Set(defaultToolPicks(cur)))];
    if (!tools.length) { toast('연결할 AI 도구를 하나 이상 골라 주세요.', true); return; }
    logLines.length = 0; log.textContent = ''; log.hidden = true;
    await run('이 컴퓨터 설정', () => bridge.setupApply({ tools }), (r) => {
      if (r.ok) toast('이 컴퓨터 설정을 마쳤습니다.');
      else { say(r.text || '설정을 끝내지 못했습니다.'); toast('설정을 끝내지 못했습니다. 아래 기록을 확인해 주세요.', true); }
    });
  }

  const btn = (text: string, onclick: () => void, cls = 'btn btn-ghost btn-sm'): HTMLButtonElement => {
    const b = el('button', { class: cls, type: 'button', text, onclick }) as HTMLButtonElement;
    b.disabled = locked();
    return b;
  };
  const ACTION_LABEL: Record<ComputerAction, string> = { setup: '설정 시작', 'node-start': '켜기', 'kit-update': '업데이트' };

  function paint(): void {
    if (!bridge) { body.replaceChildren(el('p', { class: 'v2mc-none', text: '데스크톱 앱에서만 쓸 수 있는 설정입니다.' })); return; }
    if (!cur) { body.replaceChildren(el('p', { class: 'v2mc-none', text: '이 컴퓨터의 상태를 읽는 중입니다…' })); return; }
    const s = cur;
    const head = computerHead(s, location.origin);
    const chosen = picks ?? new Set(defaultToolPicks(s));

    const headEl = el('div', { class: 'v2mc-head v2mc-' + head.tone, role: 'status' },
      el('div', { class: 'v2mc-head-t' }, el('b', { text: head.title }), el('p', { text: head.body })),
      head.action ? btn(ACTION_LABEL[head.action], () => act(head.action!), 'btn btn-primary btn-sm') : null);

    const toolRows = s.tools.map((t) => {
      const box = el('input', { type: 'checkbox', class: 'v2mc-tool-in' }) as HTMLInputElement;
      box.checked = chosen.has(t.id); box.disabled = locked();
      //  지금 고른 것에서 하나만 바꾼다 — 그릴 때의 사본(chosen)에서 바꾸면 그 사이의 다른 선택이 사라진다
      box.onchange = () => { const n = new Set(picks ?? defaultToolPicks(s)); if (box.checked) n.add(t.id); else n.delete(t.id); picks = n; paint(); };
      const badge = toolBadge(t);
      return el('label', { class: 'v2mc-tool' }, box, el('span', { class: 'v2mc-tool-l', text: t.label }),
        el('span', { class: 'pill' + (badge.tone === 'ok' ? ' pill-ok' : ''), text: badge.text }));
    });
    const toolsSec = el('section', { class: 'v2me-sec' },
      el('div', { class: 'v2me-sec-h' }, el('h4', { class: 'v2me-sec-t', text: 'AI 도구 연결' })),
      el('p', { class: 'v2me-sec-d', text: '고른 AI 도구가 라이블리의 맥락(지식 · 프로젝트)을 받아 쓰게 합니다. 설정을 시작하면 앱이 한 번 더 확인합니다.' }),
      el('div', { class: 'v2mc-tools' }, ...toolRows),
      el('div', { class: 'v2mc-acts' },
        btn(s.setup.done ? '고른 도구로 다시 설정' : '설정 시작', () => { void startSetup(); }, 'btn btn-primary btn-sm'),
        !s.setup.done && !s.setup.skipped ? btn('나중에 하기', () => { void run('나중에 하기', () => bridge.setupSkip()); }) : null),
      log);

    const auto = el('input', { type: 'checkbox', class: 'v2me-sw-in', role: 'switch' }) as HTMLInputElement;
    auto.checked = s.autolaunch; auto.disabled = locked();
    auto.onchange = () => { const on = auto.checked; void run('자동 시작', () => bridge.setAutolaunch(on)); };
    const nodeSec = el('section', { class: 'v2me-sec' },
      el('div', { class: 'v2me-sec-h' }, el('h4', { class: 'v2me-sec-t', text: '웹에서 이 컴퓨터 쓰기' }),
        el('span', { class: 'pill' + (s.node.running && s.node.connected === true ? ' pill-ok' : ''),
          text: s.node.running ? (s.node.connected === true ? '연결됨' : '연결 중') : '꺼짐' })),
      el('p', { class: 'v2me-sec-d', text: '켜 두면 워크스페이스(브라우저 · 다른 기기)에서 이 컴퓨터의 AI 도구로 세션을 열 수 있습니다.' }),
      el('div', { class: 'v2mc-acts' },
        s.node.running ? btn('끄기', () => { void run('웹에서 이 컴퓨터 쓰기 끄기', () => bridge.nodeStop()); })
          : btn('켜기', () => act('node-start'), 'btn btn-primary btn-sm')),
      el('label', { class: 'v2me-sw' },
        el('span', { class: 'v2me-sw-txt' }, el('span', { class: 'v2me-sw-l', text: '컴퓨터를 켤 때 라이블리 앱 자동 시작' }),
          el('span', { class: 'v2me-sw-d', text: '로그인하면 앱이 조용히 떠서 이 컴퓨터를 워크스페이스에 이어 둡니다.' })), auto));

    const fixSec = el('section', { class: 'v2me-sec' },
      el('div', { class: 'v2me-sec-h' }, el('h4', { class: 'v2me-sec-t', text: '점검 · 업데이트' })),
      el('p', { class: 'v2me-sec-d', text: `앱 ${s.appVersion || '버전 모름'} · 라이블리 도구 ${s.kitVersion || '없음'}${s.account ? ` · ${s.account}` : ''}` }),
      el('div', { class: 'v2mc-acts' },
        btn('점검', () => { void run('점검', () => bridge.doctor(), (r) => show(r.text || (r.ok ? '문제를 찾지 못했습니다.' : '점검하지 못했습니다.'))); }),
        btn('라이블리 도구 업데이트', () => act('kit-update')),
        btn('앱 업데이트 확인', () => { void run('앱 업데이트 확인', () => bridge.checkUpdate().then((u) => {
          const st = String((u as { status?: unknown } | null)?.status ?? 'error');
          return { ok: st !== 'error', text: UPDATE_TEXT[st] ?? UPDATE_TEXT.error };
        }), (r) => show(r.text)); }),
        //  기록 보기는 결과 꼴이 아니라 **글 한 덩어리**로 답한다(계약 — desktop/main/ipc-contract.mjs). 결과 꼴로 읽으면 늘 빈 글이 된다.
        btn('기록 보기', () => { void run('기록 보기', () => bridge.logTail().then((t) => ({ ok: true, text: typeof t === 'string' ? t : '' })), (r) => show(r.text || '남은 기록이 없습니다.')); })),
      report);

    body.replaceChildren(headEl, toolsSec, nodeSec, fixSec);
  }

  async function refresh(): Promise<void> {
    if (!bridge) { paint(); return; }
    try { cur = readComputerState(await bridge.state()) ?? cur; } catch (_) { /* 못 읽었다 — 앞 상태를 둔다 */ }
    paint();
  }

  const init = (): void => {
    paint();
    if (!bridge) return;
    //  설정 창이 닫히면 이 칸은 문서에서 떨어진다 — 그 뒤에 온 알림에서 구독을 푼다(창이 닫힘을 알려 주지 않는다).
    const offs: Array<() => void> = [];
    const alive = (): boolean => { if (document.contains(node)) return true; offs.splice(0).forEach((f) => { try { f(); } catch (_) { /* noop */ } }); return false; };
    offs.push(bridge.onChange((raw) => { if (!alive()) return; const s = readComputerState(raw); if (s) { cur = s; paint(); } }));
    offs.push(bridge.onProgress((p) => { if (!alive()) return; const t = (p as { text?: unknown } | null)?.text; if (typeof t === 'string') say(t); }));
    void refresh();
  };
  return { node, init };
}
