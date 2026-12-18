// The existing onboarding film also covers a returning account's unprepared computer.
// Its footer has exactly the original three steps; AI installation stays in the import page.
import { api, state } from '../core.js';
import { readComputerState, type ComputerState } from '../lib/computer-rules.js';
import { openFilmNotice, openWelcomeFilm, WELCOME_FILM } from './welcome-film.js';
import { markNewDeviceGuide } from './new-device-guide.js';
import { onboardingDone } from './welcome-state.js';
import { filmCloseGate, filmDue, needsSetupFilm, prepReady, prepText, prepView, readPrepProgress, FILM_WAIT, PREP_CHECK_MAX_MS, PREP_GATE_MAX_MS, type PrepView, type RowStatus } from '../lib/setup-film-rules.js';

interface ComputerBridge {
  state(): Promise<unknown>;
  onChange(cb: (s: unknown) => void): () => void;
  onProgress(cb: (p: unknown) => void): () => void;
  nodeStart?(): Promise<unknown>;
}
const bridgeOf = (): ComputerBridge | null => {
  const c = (window as unknown as { livelyDesktop?: { computer?: ComputerBridge } }).livelyDesktop?.computer;
  return c && typeof c.state === 'function' && typeof c.onChange === 'function' && typeof c.onProgress === 'function' ? c : null;
};
interface Prep {
  initial: Promise<void>;
  view(): PrepView;
  needsSetup(): boolean;
  canReconnect(): boolean;
  verify(): Promise<boolean>;
  retry(): Promise<void>;
  subscribe(fn: () => void): () => void;
  stop(): void;
}
function watchPrep(): Prep {
  const bridge = bridgeOf();
  const rows: Record<string, RowStatus> = {};
  let state: ComputerState | null = null, readError = false, stopped = false, version = 0;
  let readTask: Promise<boolean> | null = null;
  let initialDone = (): void => {};
  const initial = new Promise<void>((r) => { initialDone = r; });
  const subs = new Set<() => void>();
  const emit = (): void => { if (!stopped) subs.forEach((f) => { try { f(); } catch { /* A detached view must not invalidate a valid snapshot. */ } }); };
  const accept = (raw: unknown): boolean => {
    if (stopped) return false;
    state = readComputerState(raw); readError = !state;
    // A later successful snapshot supersedes failed CLI/node progress. Workroot failures
    // need their own successful progress event because the snapshot cannot attest to that step.
    if (prepReady(state, location.origin)) { delete rows.cli; delete rows.node; }
    emit(); return !!state;
  };
  const read = (): Promise<boolean> => {
    if (stopped) return Promise.resolve(false);
    if (readTask) return readTask;
    const generation = version;
    readTask = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        if (!bridge) throw new Error('missing bridge');
        const raw = await Promise.race([bridge.state(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), PREP_CHECK_MAX_MS); })]);
        if (generation !== version) return false;
        return accept(raw);
      } catch {
        if (!stopped && generation === version) { state = null; readError = true; emit(); }
        return false;
      } finally { clearTimeout(timer); initialDone(); }
    })().finally(() => { readTask = null; });
    return readTask;
  };
  const offs: Array<() => void> = [];
  if (bridge) {
    offs.push(bridge.onChange((raw) => { version++; accept(raw); }));
    offs.push(bridge.onProgress((p) => {
      const row = readPrepProgress(p); if (!row) return;
      version++;
      if (row.id === 'cli' && row.status === 'run') Object.keys(rows).forEach((k) => {
        if (k !== 'workroot' || rows[k] !== 'fail') delete rows[k];
      });
      if (row.id === 'workroot' && rows.workroot === 'fail' && row.status !== 'done') return;
      rows[row.id] = row.status; emit();
    }));
  }
  const view = (): PrepView => {
    if (!bridge || readError) return { kind: 'fail', label: bridge ? '설치 상태 확인' : '앱 업데이트' };
    return prepView({ inDesktop: true, busy: state?.busy || null, rows, ready: prepReady(state, location.origin), step: state?.setup.done ? 3 : 1 });
  };
  const canReconnect = (): boolean => {
    if (!bridge?.nodeStart || !state?.setup.done || !state.cli.found || state.cli.broken || state.cli.outdated || state.busy) return false;
    try { return new URL(state.gatewayUrl || '').origin === location.origin && state.node.connected !== true; } catch { return false; }
  };
  const poll = setInterval(() => { void read(); }, 2000);
  void read();
  return {
    initial, view, needsSetup: () => needsSetupFilm(state, location.origin),
    canReconnect,
    verify: async () => { if (readTask) await readTask; return await read() && view().kind === 'done'; },
    retry: async () => {
      if (canReconnect()) {
        rows.node = 'run'; emit();
        try {
          const result = await bridge!.nodeStart!() as { ok?: boolean; cancelled?: boolean };
          if (result?.ok === false && !result.cancelled) rows.node = 'fail';
          else delete rows.node;
        } catch { rows.node = 'fail'; }
      }
      if (readTask) await readTask;
      await read();
    },
    subscribe: (fn) => { subs.add(fn); return () => { subs.delete(fn); }; },
    stop: () => { stopped = true; clearInterval(poll); offs.forEach((f) => f()); subs.clear(); },
  };
}

/** Keep the original film footer and its three segments. */
function paintPrep(node: HTMLElement, v: PrepView, asideText: string): void {
  node.dataset.kind = v.kind;
  node.querySelector<HTMLElement>('.sf-prep-t')!.textContent = prepText(v);
  const aside = node.querySelector<HTMLElement>('.sf-prep-s')!;
  aside.hidden = !asideText; aside.textContent = asideText;
  const bar = node.querySelector<HTMLElement>('.sf-prep-bar')!;
  const n = v.kind === 'run' ? v.n : v.kind === 'done' ? 4 : 0;
  bar.innerHTML = Array.from({ length: 3 }, (_, i) => `<i data-s="${i < n - 1 ? 'done' : i === n - 1 ? 'now' : 'todo'}"></i>`).join('');
}
/** 홈 꼴 주소 — 셸이 홈 탭을 켜며 '' 를 '#/' 로 바꾸므로(main.ts 탭 활성화) 셋 다 홈이다. */
const HOME_ROUTES = ['', '#', '#/'];
/**
 * 처음 설정 중인 계정인가 — 그 계정은 가져오기의 처음 설정 띠가 같은 일을 한다. 처음 설정 주소에 있거나, 이 기기에서 끝낸 적이 없고
 *  서버가 처음 온 사람(first_run) · 처음 설정이 남은 사람(welcome_pending)이라고 한다. 이 기기에서 끝냈으면 아니다(connect-hub.ts firstRunOf 와 같다).
 */
function firstRunAccount(): boolean {
  if (location.hash === '#/welcome') return true;
  if (onboardingDone()) return false;
  const me = state.me as { first_run?: boolean; welcome_pending?: boolean } | null | undefined;
  return !!me && (me.first_run === true || me.welcome_pending === true);
}
function markFilmSeen(): void {
  void api('/api/ui/me/liv-profile', { method: 'POST', body: JSON.stringify({ welcome_film_seen: true }) }).catch(() => { /* May repeat the film next time. */ });
}

function openWithPrep(prep: Prep, goToImport: boolean): boolean {
  const foot = document.createElement('div');
  foot.className = 'sf-prep'; foot.setAttribute('role', 'status'); foot.setAttribute('aria-live', 'polite');
  foot.innerHTML = '<span class="sf-prep-i" aria-hidden="true"></span><span class="sf-prep-b"><span class="sf-prep-t"></span><span class="sf-prep-s" hidden></span></span><span class="sf-prep-bar" aria-hidden="true"></span>';
  const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'sf-retry'; retry.hidden = true; foot.append(retry);
  const openedAt = Date.now();
  let retrying = false, shutNotice: (() => void) | null = null;
  const gateNow = () => filmCloseGate(prep.view(), { waitedMs: Date.now() - openedAt });
  const paint = (): void => {
    const gate = gateNow(); paintPrep(foot, prep.view(), gate.aside);
    retry.hidden = gate.kind !== 'failed' && gate.kind !== 'late' && !prep.canReconnect();
    retry.textContent = prep.canReconnect() ? '다시 연결' : '다시 확인'; retry.disabled = retrying;
    if (gate.enabled && shutNotice) { shutNotice(); shutNotice = null; }
  };
  retry.onclick = async () => { if (retrying) return; retrying = true; paint(); try { await prep.retry(); } finally { retrying = false; paint(); } };
  const timer = setTimeout(paint, PREP_GATE_MAX_MS);
  const off = prep.subscribe(paint);
  const release = (): void => { clearTimeout(timer); off(); prep.stop(); };
  const opened = openWelcomeFilm(WELCOME_FILM, {
    first: true, foot,
    canClose: () => {
      const gate = gateNow();
      return gate.kind === 'ready' ? prep.verify() : gate.enabled;
    },
    onBlocked: () => {
      const copy = prep.view().kind === 'fail' ? { title: '설정을 마치지 못했어요', body: gateNow().aside, ok: '확인' } : FILM_WAIT;
      shutNotice = openFilmNotice(copy) ?? shutNotice;
    },
    onClose: () => {
      const completed = prep.view().kind === 'done';
      release();
      if (!completed) return;
      markFilmSeen();
      if (!goToImport) return;
      //  (#6583 · 원준 2026-12-18 «새 기기에서도 처음에 가져오기로 보내야») 새 컴퓨터 준비를 마치면 AI 도구가 이미 깔려 있어도 가져오기의 AI 칸으로 보낸다.
      //   이 컴퓨터의 AI 로그인 · 파일 올리기 안내는 가져오기가 표식을 보고 세운다. 처음 설정 중인 계정은 처음 설정 띠가 그 자리라 표식을 적지 않는다.
      //   보내는 것은 닫는 순간 주소가 홈일 때뿐이다(처음 설정 · 딥링크 세션은 그 자리에 둔다).
      if (!firstRunAccount()) markNewDeviceGuide();
      if (HOME_ROUTES.includes(location.hash)) location.hash = '#/connect/_ai';
    },
  });
  if (!opened) { release(); return false; }
  paint(); return true;
}
export function openSetupFilm(): boolean { return openWithPrep(watchPrep(), false); }

let checked = false;
/** Same film, also for a previously onboarded account on a computer that still needs preparing. */
export async function maybeOpenSetupFilm(wsSwitched = false): Promise<void> {
  if (checked) return;
  checked = true;
  if (wsSwitched || !(window as unknown as { livelyDesktop?: unknown }).livelyDesktop) return;
  const prep = watchPrep();
  let profileTimer: ReturnType<typeof setTimeout> | undefined;
  const profile = Promise.race([api('/api/ui/me/liv-profile').catch(() => null), new Promise<null>((r) => { profileTimer = setTimeout(() => r(null), 1500); })])
    .finally(() => { clearTimeout(profileTimer); });
  let wait: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([prep.initial, new Promise<void>((r) => { wait = setTimeout(r, 400); })]);
  clearTimeout(wait);
  if (prep.needsSetup()) { openWithPrep(prep, true); return; }
  if (prep.view().kind !== 'done') { prep.stop(); return; }
  const previous = await profile;
  const showWelcome = prep.view().kind === 'done' && filmDue(previous);
  prep.stop();
  // An introduction on a prepared device must never turn into an installation lock.
  if (showWelcome) openWelcomeFilm(WELCOME_FILM, {
    first: true,
    onClose: markFilmSeen,
  });
}
