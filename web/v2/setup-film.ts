// The existing onboarding film also covers a returning account's unprepared computer.
// Its footer has exactly the original three steps; AI installation stays in the import page.
import { api, state } from '../core.js';
import { readComputerState, type ComputerState } from '../lib/computer-rules.js';
import { teamLandingOn } from '../lib/connect-shared.js';
import { teamMaybe } from '../lib/team-boot-rules.js';
import { openWelcomeFilm, WELCOME_FILM } from './welcome-film.js';
import { onboardingDone } from './welcome-state.js';
import { filmDue, needsSetupFilm, prepNote, prepReady, prepText, prepView, readFailShown, readPrepProgress, FILM_CLOSED_KEY, PREP_CHECK_MAX_MS, PREP_LONG_MS, PREP_STALL_MS, type PrepView, type RowStatus } from '../lib/setup-film-rules.js';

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
  /** 앱이 정말 설치를 시작했나 — 도는 중이거나 진행을 알려 온 적이 있다. */
  started(): boolean;
  aiMissing(): boolean;
  canReconnect(): boolean;
  retry(): Promise<void>;
  subscribe(fn: () => void): () => void;
  stop(): void;
}
function watchPrep(): Prep {
  const bridge = bridgeOf();
  const rows: Record<string, RowStatus> = {};
  let state: ComputerState | null = null, readError = false, stopped = false, version = 0;
  //  설치 중에 상태 조회가 내리 실패하기 시작한 때 — 한 번 늦은 답으로 «마치지 못했어요» 를 띄우지 않는다(readFailShown).
  let failingSince: number | null = null;
  const installing = (): boolean => state?.busy === 'tool-install' || Object.values(rows).includes('run');
  let began = false;
  const started = (): boolean => (began ||= installing() || Object.keys(rows).length > 0);
  let readTask: Promise<boolean> | null = null;
  let initialDone = (): void => {};
  const initial = new Promise<void>((r) => { initialDone = r; });
  const subs = new Set<() => void>();
  const emit = (): void => { if (!stopped) subs.forEach((f) => { try { f(); } catch { /* A detached view must not invalidate a valid snapshot. */ } }); };
  const accept = (raw: unknown): boolean => {
    if (stopped) return false;
    state = readComputerState(raw); readError = !state; if (state) failingSince = null;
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
        if (!stopped && generation === version) {
          failingSince ??= Date.now();
          if (readFailShown({ bridge: !!bridge, installing: installing(), failingMs: Date.now() - failingSince })) { state = null; readError = true; }
          emit();
        }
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
    //  (#6707) 앱이 설치를 시작하지 않는 판이 있다 — 회사 서버에 직접 로그인했거나 사람이 설정을 거절했다. 그때 «준비하고 있어요» 라고
    //   하면 없는 일을 있다고 하는 것이다. 시작한 흔적이 있을 때만 진행 중으로 본다. 늦게라도 시작하면 그때부터 진행을 보인다.
    return prepView({ inDesktop: true, busy: state?.busy || null, rows, ready: prepReady(state, location.origin), step: state?.setup.done ? 3 : started() ? 1 : undefined });
  };
  const canReconnect = (): boolean => {
    if (!bridge?.nodeStart || !state?.setup.done || !state.cli.found || state.cli.broken || state.cli.outdated || state.busy) return false;
    try { return new URL(state.gatewayUrl || '').origin === location.origin && state.node.connected !== true; } catch { return false; }
  };
  const poll = setInterval(() => { void read(); }, 2000);
  void read();
  return {
    initial, view, started, needsSetup: () => needsSetupFilm(state, location.origin),
    aiMissing: () => !!state && !state.tools.some((t) => t.detected && t.installed),
    canReconnect,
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
function markFilmSeen(): void {
  void api('/api/ui/me/liv-profile', { method: 'POST', body: JSON.stringify({ welcome_film_seen: true }) }).catch(() => { /* May repeat the film next time. */ });
}

function openWithPrep(prep: Prep, goToImport: boolean): boolean {
  const foot = document.createElement('div');
  foot.className = 'sf-prep'; foot.setAttribute('role', 'status'); foot.setAttribute('aria-live', 'polite');
  foot.innerHTML = '<span class="sf-prep-i" aria-hidden="true"></span><span class="sf-prep-b"><span class="sf-prep-t"></span><span class="sf-prep-s" hidden></span></span><span class="sf-prep-bar" aria-hidden="true"></span>';
  const retry = document.createElement('button'); retry.type = 'button'; retry.className = 'sf-retry'; retry.hidden = true; foot.append(retry);
  const openedAt = Date.now(), initialRoute = location.hash;
  let retrying = false;
  //  마지막으로 한 걸음 나아간 때 — «오래 걸린다» 는 이것으로 잰다(prepNote stalledMs). 걸음이 바뀌거나 실패 · 완료로 바뀌면 다시 잰다.
  let movedAt = openedAt, lastStep = '';
  const stepOf = (v: PrepView): string => v.kind + (v.kind === 'run' ? ':' + v.n : '');
  //  «오래 걸린다» 고 말할 때에 다시 그린다 — 한 걸음의 상한 · 전체 상한 중 먼저 오는 것.
  let noteTimer: ReturnType<typeof setTimeout> | undefined;
  const arm = (): void => {
    clearTimeout(noteTimer);
    const due = Math.min(movedAt + PREP_STALL_MS, openedAt + PREP_LONG_MS) - Date.now();
    if (due > 0) noteTimer = setTimeout(paint, due + 5);
  };
  const paint = (): void => {
    const v = prep.view(), key = stepOf(v), now = Date.now();
    if (key !== lastStep) { lastStep = key; movedAt = now; }
    const note = prepNote(v, { waitedMs: now - openedAt, stalledMs: now - movedAt });
    paintPrep(foot, v, note.aside); arm();
    retry.hidden = note.kind !== 'failed' && note.kind !== 'late' && !prep.canReconnect();
    retry.textContent = prep.canReconnect() ? '다시 연결' : '다시 확인'; retry.disabled = retrying;
  };
  retry.onclick = async () => { if (retrying) return; retrying = true; paint(); try { await prep.retry(); } finally { retrying = false; paint(); } };
  const off = prep.subscribe(paint);
  const release = (): void => { clearTimeout(noteTimer); off(); prep.stop(); };
  const opened = openWelcomeFilm(WELCOME_FILM, {
    first: true, foot,
    onClose: () => {
      const kind = prep.view().kind, completed = kind === 'done', importNeeded = completed && goToImport && prep.aiMissing(), began = prep.started();
      release();
      if (kind === 'fail' && began) return;   // 마치지 못했다 — 다음에 앱을 켜면 다시 해 보고 그 진행을 보인다
      markFilmSeen();
      //  설치가 남아 있어도 닫을 수 있다. 앱이 뒤에서 이어 하고, 실패하면 앱이 알린다(desktop reportAutoToolFail).
      if (kind === 'run') { try { localStorage.setItem(FILM_CLOSED_KEY, new Date().toISOString()); } catch { /* 다음에 한 번 더 뜬다 */ } }
      if (importNeeded && location.hash === initialRoute && ['', '#', '#/'].includes(initialRoute)) location.hash = '#/connect/ai';
    },
  });
  if (!opened) { release(); return false; }
  paint(); return true;
}
export function openSetupFilm(): boolean { return openWithPrep(watchPrep(), false); }

/**
 * (#6783) 리브는 들어왔는데 처음 설정이 아직 끝나지 않은 사람 — 사원증부터 «슬랙에서 부르기» 까지의 장이 남았다. 이때 새로고침하면 영상이 그 창 위에 겹쳐 떴다(QA 실측 2026-12-25).
 *  서버가 늦어 못 읽었으면(null) whoami 의 사실로 정한다 — 팀 온보딩으로 처음 설정을 하는 중이면 띄우지 않는다(영상은 다음에도 볼 수 있다).
 */
function teamEnding(team: unknown): boolean {
  const me = state.me as { welcome_done?: unknown; first_run?: unknown; team_first_run?: unknown } | null | undefined;
  if (onboardingDone() || me?.welcome_done === true) return false;
  if (team === null) return me?.first_run === true && teamMaybe(me);
  return (team as { mine?: unknown }).mine === true;
}

let checked = false;
/** Same film, also for a previously onboarded account on a computer that still needs preparing. */
export async function maybeOpenSetupFilm(wsSwitched = false): Promise<void> {
  if (checked) return;
  checked = true;
  if (wsSwitched || !(window as unknown as { livelyDesktop?: unknown }).livelyDesktop) return;
  const first = state.me as { first_run?: unknown; personal_first_run?: unknown } | null | undefined;
  if (first?.first_run === true && first.personal_first_run === true && !onboardingDone()) return;   // (#6584) 개인용 리브의 온보딩 창 위에 영상을 겹치지 않는다. 준비는 앱이 뒤에서 한다
  const prep = watchPrep();
  let profileTimer: ReturnType<typeof setTimeout> | undefined;
  const profile = Promise.race([api('/api/ui/me/liv-profile').catch(() => null), new Promise<null>((r) => { profileTimer = setTimeout(() => r(null), 1500); })])
    .finally(() => { clearTimeout(profileTimer); });
  let wait: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([prep.initial, new Promise<void>((r) => { wait = setTimeout(r, 400); })]);
  clearTimeout(wait);
  //  (#6584 원준 2026-12-22) 팀 랜딩으로 온 사람은 앱을 깐 뒤 곧바로 «슬랙에 리브 초대하기» 차례로 간다 — 설치 영상도 소개 영상도 그 앞을 막지 않는다.
  //   그 차례는 중앙 컴퓨터의 도우미가 돌리므로 이 컴퓨터의 준비를 기다릴 까닭이 없다. 준비는 앱이 뒤에서 그대로 한다. 못 읽으면(옛 서버 · 끊김) 종전대로다.
  if (prep.needsSetup() || prep.view().kind === 'done') {
    let teamTimer: ReturnType<typeof setTimeout> | undefined;
    const team = await Promise.race([api('/api/ui/me/team-onboarding').catch(() => null), new Promise<null>((r) => { teamTimer = setTimeout(() => r(null), 1500); })]);
    clearTimeout(teamTimer);
    if (teamLandingOn(team) || teamEnding(team)) { prep.stop(); return; }
  }
  if (prep.needsSetup()) {
    let closed: string | null = null;
    try { closed = localStorage.getItem(FILM_CLOSED_KEY); } catch { /* 못 읽으면 띄운다 */ }
    if (closed) { prep.stop(); return; }
    //  앱은 화면에 들어온 직후 설치를 시작한다. 잠깐 기다려도 시작하지 않으면 설치가 없는 판이다 — 이미 본 영상을 켤 때마다 다시 띄우지 않는다(#6707).
    for (let i = 0; i < 12 && !prep.started(); i++) await new Promise((r) => setTimeout(r, 250));
    if (!prep.started() && !filmDue(await profile)) { prep.stop(); return; }
    openWithPrep(prep, true); return;
  }
  if (prep.view().kind !== 'done') { prep.stop(); return; }
  const previous = await profile;
  const showWelcome = prep.view().kind === 'done' && filmDue(previous);
  prep.stop();
  if (showWelcome) openWelcomeFilm(WELCOME_FILM, {
    first: true,
    onClose: markFilmSeen,
  });
}
