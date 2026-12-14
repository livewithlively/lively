// v2/setup-film.ts — 처음 설정의 설치 영상(원준 2026-12-14 «노드 연결하는 도중에 모달 대신 영상 · 설치가 끝나야 닫을 수 있게»).
//
//  ── 무엇을 ──────────────────────────────────────────────────────────────────
//   앱에서 처음 설정(가져오기 페이지, #/welcome)에 들어온 사람에게 온보딩 영상(기초)을 창으로 띄운다. 그 사이 앱이 뒤에서 이 컴퓨터를
//   준비한다(라이블리 명령어 · 작업 폴더 · 웹에서 이 컴퓨터 쓰기 — desktop/main/auto-tool.mjs). 영상 아래 줄이 그 진행(1/3~3/3)을 보이고,
//   준비가 끝나기 전에 닫으려 하면(✕ · Esc · 바깥) 설치 중이라고 알린다(판정은 lib/setup-film-rules.ts filmCloseGate).
//   닫으면 서버에 표식을 남겨(liv_profile.welcome_film_seen_at) 다시 자동으로 뜨지 않는다 — 처음 설정을 마칠 때도 영상은 띄우지 않는다.
//   (종전 #6066 의 소개 카드 7장과, 끝낸 뒤 홈에서 뜨던 영상은 걷었다.)
//
//  ── 영상이 뜨지 않는 사람 ────────────────────────────────────────────────────
//   이미 영상을 본 사람(다른 컴퓨터에서 다시 설치)은 화면 오른쪽 아래 줄로만 준비를 본다.
import { api } from '../core.js';
import { FIRST_FILM_HEAD } from './share-guide.js';
import { openFilmNotice, openWelcomeFilm, WELCOME_FILM } from './welcome-film.js';
import { filmCloseGate, filmDue, prepText, prepView, readPrepProgress, FILM_WAIT, PREP_CHECK_MAX_MS, PREP_GATE_MAX_MS, PREP_RETRY_WHERE, type CloseGate, type PrepView, type RowStatus } from '../lib/setup-film-rules.js';

interface ComputerBridge {
  state(): Promise<unknown>;
  onChange(cb: (s: unknown) => void): () => void;
  onProgress(cb: (p: unknown) => void): () => void;
}
const bridgeOf = (): ComputerBridge | null => {
  try {
    const c = (window as unknown as { livelyDesktop?: { computer?: ComputerBridge } }).livelyDesktop?.computer;
    return c && typeof c.state === 'function' && typeof c.onChange === 'function' && typeof c.onProgress === 'function' ? c : null;
  } catch (_) { return null; }
};
const busyOf = (raw: unknown): string | null => {
  const b = raw && typeof raw === 'object' ? (raw as { busy?: unknown }).busy : null;
  return typeof b === 'string' && b ? b : null;
};

// ── 이 컴퓨터 준비 — 영상이 열린 순간부터 듣고, 끝나면 놓는다 ─────────────────────────
interface Prep { view(): PrepView; known(): boolean; subscribe(fn: () => void): () => void; stop(): void }
function watchPrep(): Prep {
  const bridge = bridgeOf();
  const rows: Record<string, RowStatus> = {};
  let busy: string | null = null;
  let known = !bridge;   // 앱이 지금 상태를 한 번이라도 답했나(다리가 없으면 물을 곳이 없다)
  const subs = new Set<() => void>();
  const emit = (): void => { subs.forEach((f) => { try { f(); } catch (_) { /* 그리기 실패가 다른 구독을 막지 않는다 */ } }); };
  const offs: Array<() => void> = [];
  if (bridge) {
    offs.push(bridge.onChange((raw) => { busy = busyOf(raw); known = true; emit(); }));
    offs.push(bridge.onProgress((p) => { const r = readPrepProgress(p); if (r) { rows[r.id] = r.status; emit(); } }));
    void bridge.state().then((raw) => { busy = busyOf(raw); known = true; emit(); }).catch(() => { known = true; emit(); });
  }
  return {
    view: () => prepView({ inDesktop: !!bridge, busy, rows }),
    known: () => known,
    subscribe: (fn) => { subs.add(fn); return () => { subs.delete(fn); }; },
    stop: () => { offs.splice(0).forEach((f) => { try { f(); } catch (_) { /* noop */ } }); subs.clear(); },
  };
}

/** 준비 줄 하나를 그린다 — 글 · 표시 · 덧말(빈 글이면 숨김) · 걸음 막대 3칸(끝나면 다 찬 칸). */
function paintPrep(node: HTMLElement, v: PrepView, asideText: string): void {
  const text = prepText(v);
  node.hidden = v.kind === 'none';
  node.dataset.kind = v.kind;
  const t = node.querySelector<HTMLElement>('.sf-prep-t');
  if (t) t.textContent = text;
  const aside = node.querySelector<HTMLElement>('.sf-prep-s');
  if (aside) { aside.hidden = !asideText; aside.textContent = asideText; }
  const bar = node.querySelector<HTMLElement>('.sf-prep-bar');
  if (bar) {
    const n = v.kind === 'run' ? v.n : v.kind === 'done' ? 3 : 0, total = v.kind === 'run' ? v.total : v.kind === 'done' ? 3 : 0;
    bar.hidden = !total;
    bar.innerHTML = Array.from({ length: total }, (_, i) => `<i data-s="${v.kind === 'done' || i < n - 1 ? 'done' : i === n - 1 ? 'now' : 'todo'}"></i>`).join('');
  }
}
const prepNode = (cls: string): HTMLElement => {
  const n = document.createElement('div');
  n.className = cls; n.hidden = true; n.setAttribute('role', 'status'); n.setAttribute('aria-live', 'polite');
  n.innerHTML = '<span class="sf-prep-i" aria-hidden="true"></span><span class="sf-prep-b"><span class="sf-prep-t"></span><span class="sf-prep-s" hidden></span></span><span class="sf-prep-bar" aria-hidden="true" hidden></span>';
  return n;
};

/** 준비가 시작되기를 기다리는 한도 — 앱이 워크스페이스에 들어가며 준비를 시작한다(그 사이 이 화면이 먼저 설 수 있다). */
const PREP_START_WAIT_MS = 120_000;
/**
 * 영상이 없는데 준비가 돌면 — 화면 오른쪽 아래에 같은 줄을 남긴다. 끝나면 잠깐 보이고 걷힌다. 실패면 사람이 닫는다.
 *  waitRun: 아직 시작하지 않은 준비를 기다린다(영상을 이미 본 사람). 그 사이 «말할 것 없음» 은 끝이 아니다.
 *   한도 안에 시작하지 않으면(준비할 것이 없다) 조용히 놓는다.
 */
function keepPrepChip(prep: Prep, o: { waitRun?: boolean } = {}): void {
  const chip = prepNode('sf-chip');
  const x = document.createElement('button');
  x.type = 'button'; x.className = 'sf-chip-x'; x.setAttribute('aria-label', '닫기'); x.textContent = '×';
  chip.appendChild(x);
  document.body.appendChild(chip);
  let doneT: ReturnType<typeof setTimeout> | null = null;
  let seen = !o.waitRun;   // 도는 것(또는 실패)을 한 번이라도 봤나
  const giveUp = o.waitRun ? setTimeout(() => { if (!seen) end(); }, PREP_START_WAIT_MS) : null;
  const end = (): void => { if (doneT) clearTimeout(doneT); if (giveUp) clearTimeout(giveUp); off(); prep.stop(); chip.remove(); };
  x.addEventListener('click', end);
  const paint = (): void => {
    const v = prep.view();
    if (v.kind === 'run' || v.kind === 'fail') seen = true;
    if (!seen) { chip.hidden = true; return; }   // 아직 시작 전 — 끝난 준비(지난번 것)도 말하지 않는다
    paintPrep(chip, v, v.kind === 'fail' ? PREP_RETRY_WHERE : '');
    x.hidden = v.kind !== 'fail';
    if (v.kind === 'done' && !doneT) doneT = setTimeout(end, 4000);
    if (v.kind === 'none') end();
  };
  const off = prep.subscribe(paint);
  paint();
}

// ── 영상 창 ──────────────────────────────────────────────────────────────────
/** 설치 영상을 연다 — 처음 설정에서 한 번. 준비가 끝나기 전에는 닫히지 않는다. 다른 영상 창이 떠 있으면 false. */
export function openSetupFilm(): boolean {
  const prep = watchPrep();
  const foot = prepNode('sf-prep');
  const openedAt = Date.now();
  const gateNow = (): CloseGate => filmCloseGate(prep.view(), { waitedMs: Date.now() - openedAt, known: prep.known() });
  let shutNotice: (() => void) | null = null;
  const paint = (): void => {
    const g = gateNow();
    paintPrep(foot, prep.view(), g.aside);
    //  기다리라는 안내가 떠 있는 사이 설치가 끝났다 — 안내를 걷는다(더 기다릴 것이 없다).
    if (g.enabled && shutNotice) { shutNotice(); shutNotice = null; }
  };
  //  알림이 더 오지 않아도 한도가 지나면 한 번 다시 그린다.
  const timers = [PREP_CHECK_MAX_MS, PREP_GATE_MAX_MS].map((ms) => setTimeout(paint, ms + 50));
  const off = prep.subscribe(paint);
  const release = (): void => { timers.forEach(clearTimeout); off(); };
  const opened = openWelcomeFilm(WELCOME_FILM, FIRST_FILM_HEAD, {
    foot,
    canClose: () => gateNow().enabled,
    //  안내가 이미 떠 있으면 새로 띄우지 않는다(null) — 떠 있는 것을 걷을 길은 지킨다.
    onBlocked: () => { shutNotice = openFilmNotice(FILM_WAIT) ?? shutNotice; },
    onClose: () => {
      const kind = gateNow().kind;
      release();
      void api('/api/ui/me/liv-profile', { method: 'POST', body: JSON.stringify({ welcome_film_seen: true }) }).catch(() => { /* 다음 접속에 한 번 더 볼 뿐이다 */ });
      //  너무 오래 걸려 열어 준 판 — 준비가 아직 돈다는 것을 끝날 때까지 구석에 남긴다.
      if (kind === 'late') keepPrepChip(prep);
      //  아직 시작하지 않은 채 닫았다(창이 가려져 있었다 · 앱이 상태를 늦게 읽었다) — 뒤늦게 시작하면 구석에 보인다.
      else if (kind === 'open') keepPrepChip(prep, { waitRun: true });
      else prep.stop();
    },
  });
  if (!opened) { release(); prep.stop(); return false; }
  paint();
  return true;
}

let checked = false;
/** 처음 설정(가져오기 페이지)이 선 뒤 한 번 — 이 사람이 온보딩 영상을 아직 보지 않았으면 띄운다. 프로필을 못 읽으면 띄우지 않는다. */
export async function maybeOpenSetupFilm(): Promise<void> {
  if (checked) return;
  checked = true;
  //  앱 안에서만 — 이 영상은 앱이 이 컴퓨터를 준비하는 몇 분을 채운다(브라우저엔 그 준비가 없다).
  if (!(window as unknown as { livelyDesktop?: unknown }).livelyDesktop) return;
  let p: unknown = null;
  try { p = await api('/api/ui/me/liv-profile'); } catch (_) { return; }
  //  이미 봤다 — 다시 띄우지 않고, 앱의 준비만 구석 줄로 보인다(시작하면).
  if (!filmDue(p)) { keepPrepChip(watchPrep(), { waitRun: true }); return; }
  if (!/^#\/welcome(?:[/?]|$)/.test(location.hash)) return;   // 읽는 사이 다른 곳으로 갔다
  openSetupFilm();
}
