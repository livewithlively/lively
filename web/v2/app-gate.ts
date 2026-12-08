// app-gate.ts — 앱 문(#5965 · 2026-12-07 셀프서브 온보딩): 워크스페이스 홈 위의 모달.
//
//  한 줄: **가입과 워크스페이스 만들기는 웹에서, 그 뒤는 데스크톱 앱에서 잇는다.**
//   브라우저에서 — 아직 앱을 거치지 않은 사람에게 홈 위로 모달을 띄우고 뒤 화면을 잠근다(2026-12-08 원준 — 걸음을 다시 짰다):
//     ① 동료 초대(관리자만 · 건너뛸 수 있다)
//     ② 앱 받기(받기를 눌러야 넘어간다)
//     ③ 받는 중 — 왼쪽에 받은 양(퍼센트 고리), 오른쪽에 그동안 파일 올리기. 다 받으면 저절로 ④로.
//     ④ 설치 안내(맥 · 윈도우가 다르다) + [라이블리 앱 열기] — 누르면 **계정 서버 화면을 거치지 않고** 앱이 로그인된 채 열린다.
//     ⑤ 앱에서 이어 하기 — 앱이 열리기를 기다린다. 열린 것을 보면 «앱에서 열렸어요 · [브라우저에서 계속 쓰기]» 로 바뀐다(슬랙처럼).
//   앱에서 — 모달을 띄우지 않는다. 처음 오는 사람은 곧장 연결 화면(처음 설정)으로 간다(main.ts 부팅).
//  ⚠ 모달은 한 겹이다: 안에 자기 테두리 · 그림자를 가진 카드를 또 세우지 않는다(모달 안의 모달처럼 보였다).
//
//  ── 받은 양은 어디서 오나 ──
//   설치 파일은 GitHub 릴리스에 있고, GitHub 은 다른 사이트의 화면이 그 응답을 읽게 해 주지 않는다. 그래서 계정 서버가 파일을 중계해
//   내려보내며 보낸 양을 적어 두고(GET /dl/desktop/<os>?pid=), 이 화면은 그 양을 읽는다(GET /dl/progress?pid=). 주소는 서버가 준다
//   (gate.download). 옛 계정 서버면 주소가 없다 — 그때는 종전대로 원본에서 받고, 받은 양 대신 «브라우저의 내려받기 표시를 보세요» 라고 말한다.
//   받기는 숨긴 프레임으로 시작한다 — 이 화면이 다른 주소로 떠나지 않아야 올리기가 이어지고, 탭 닫기 경고도 뜨지 않는다.
//  ── 앱은 어떻게 열리나 ──
//   [라이블리 앱 열기] 는 이 탭을 계정 서버의 «바로 열기» 주소(gate.launch_url)로 보낸다. 계정 서버는 로그인을 확인하고 곧장 앱 주소
//   (lively://open?ws=&code=)로 돌려보낸다 — 브라우저는 보던 화면에 남고 앱이 열린다. 로그인 코드는 이 화면의 스크립트가 볼 수 없다.
//   옛 계정 서버면(launch_url 없음) 종전 «앱에서 열기» 화면(open_url)으로 간다.
//
//  판정은 lib/app-gate-rules.ts(순수), 문 상태는 서버(GET /api/ui/me/app-gate — 계정 서버의 멤버십 app_gate)가 준다.
//  ⚠ 이 잠금은 «앱을 쓰게 이끄는» 것이지 접근 통제가 아니다. 계정 서버는 웹 입장을 막지 않는다 — 사람은 이미 이 워크스페이스의 구성원이다.
//  ⚠ 못 읽으면 잠그지 않는다 — 계정 서버가 잠깐 죽었다고 화면이 통째로 막히면 안 된다.
import { api, el, state, sv, toast } from '../core.js';
import { confirmDialog } from '../ui-primitives.js';
import { desktopDownloader, desktopOs } from './connect-own-ai.js';
import { bgUploadAdd, bgUploadLeaveOnce, bgUploadOnChange, bgUploadState, uploadVerdict } from './bg-upload.js';
import { upDirSupported, upDropZone, upFromInput, type UpItem } from '../projects/files-upload.js';
import {
  dlFace, fmtBytes, gatePlan, gateProgress, installSteps, nextGateStep, parseInviteEmails, readGateSaved, readGateUpload, readPrior, PID_RE,
  type DlFace, type DlProgress, type GatePlan, type GateState, type GateStep, type GateUpload, type PriorProgress,
} from '../lib/app-gate-rules.js';

export interface AppGate {
  state: GateState;
  /** «앱에서 열기» 화면(계정 서버) — 바로 여는 주소가 없을 때의 길. */
  open_url: string | null;
  /** 앱을 바로 여는 주소(계정 서버가 앱 주소로 돌려보낸다). 옛 계정 서버면 null. */
  launch_url: string | null;
  /** 설치 파일 중계(base/<os>?pid=)와 받은 양 읽기(progress?pid=). 옛 계정 서버면 null. */
  download: { base: string; progress: string } | null;
  workspace: { id: string; name: string } | null;
  can_invite: boolean;
}
const NO_GATE: AppGate = { state: null, open_url: null, launch_url: null, download: null, workspace: null, can_invite: false };

/** 문구 — 바꿀 말은 여기 한 곳에 모은다. */
export const AG_COPY = {
  inviteTitle: '함께 쓸 동료를 초대하세요',
  inviteBody: '이메일로 초대 메일을 보냅니다. 지금 건너뛰고 나중에 초대해도 됩니다.',
  inviteGo: '초대 메일 보내기', inviteSkip: '건너뛰기', inviteNext: '다음',
  getTitle: '앱을 받고 온보딩을 이어서 하세요',
  getBody: '라이블리는 데스크톱 앱에서 씁니다. 컴퓨터의 AI 도구와 파일을 잇는 일을 앱이 맡습니다. 받기를 누르면 내려받는 동안 회사 자료를 먼저 올려 둘 수 있어요.',
  recvTitle: '앱을 내려받고 있어요',
  recvBody: '다 받으면 설치 방법을 바로 알려 드릴게요. 기다리는 동안 회사 자료를 올려 두셔도 됩니다.',
  recvWaiting: '내려받기를 시작하고 있어요…',
  recvBlind: '브라우저의 내려받기 표시에서 얼마나 받았는지 볼 수 있어요.',
  recvStopped: '내려받기가 멈췄어요. 다시 받아 주세요.',
  recvDone: '다 받았어요',
  recvAgain: '다시 받기', recvNext: '다 받았어요 · 설치 방법 보기',
  upTitle: '받는 동안 회사 자료 올려 두기 (선택)',
  upBody: '올린 파일은 AI가 읽고 지식으로 정리합니다. 설치하는 동안에도 계속 올라갑니다.',
  upDrop: '파일이나 폴더를 여기로 끌어다 놓으세요',
  installTitle: '앱을 설치하고 여세요',
  installBody: '설치가 끝나면 아래 단추로 라이블리를 여세요. 로그인이 함께 넘어가 바로 이 워크스페이스가 열립니다.',
  installOpen: '라이블리 앱 열기', installAgain: '다시 받기',
  handTitle: '라이블리 앱을 열고 있어요',
  handBody: '앱이 열리면 로그인된 채로 이 워크스페이스가 열립니다. 이 탭은 그대로 두셔도 됩니다.',
  handOpen: '다시 열기', handBack: '설치 방법 다시 보기',
  handNote: '앱이 열리지 않으면 설치가 끝났는지 확인하고 [다시 열기]를 눌러 주세요.',
  openedTitle: '앱에서 열렸어요',
  openedBody: '라이블리는 앱에서 이어 쓰시면 됩니다. 이 탭은 닫으셔도 됩니다.',
  openedWeb: '브라우저에서 계속 쓰기',
} as const;

const inDesktopApp = (): boolean => { try { return !!(window as unknown as { livelyDesktop?: unknown }).livelyDesktop; } catch (_) { return false; } };
const withTimeout = <T,>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
  Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);

/** 문 상태를 읽는다. 계정 체계를 쓰지 않는 워크스페이스(셀프호스트)는 묻지 않는다. **던지지 않는다.** */
export async function fetchAppGate(): Promise<AppGate> {
  const hub = (state.me as { workspace?: { hub_url?: string | null } } | null)?.workspace?.hub_url;
  if (!hub) return NO_GATE;
  try {
    const r = (await api('/api/ui/me/app-gate')) as Partial<AppGate> | null;
    if (!r || (r.state !== 'pending' && r.state !== 'done')) return NO_GATE;
    const d = r.download;
    return {
      state: r.state,
      open_url: typeof r.open_url === 'string' ? r.open_url : null,
      launch_url: typeof r.launch_url === 'string' && r.launch_url ? r.launch_url : null,
      download: d && typeof d.base === 'string' && d.base && typeof d.progress === 'string' && d.progress ? { base: d.base, progress: d.progress } : null,
      workspace: r.workspace && typeof r.workspace.id === 'string' ? { id: r.workspace.id, name: String(r.workspace.name ?? '') } : null,
      can_invite: r.can_invite === true,
    };
  } catch (_) { return NO_GATE; }
}

/**
 * 이 화면이 읽어 둔 문 상태 — 부팅(planAppGate)과 처음 설정 화면이 같은 답을 쓴다(두 번 묻지 않는다).
 *  ⚠ «대상 아님» 으로 읽힌 답은 붙들지 않는다 — 계정 서버를 잠깐 못 읽은 것일 수 있다. 그때는 다시 묻는다
 *   (붙들면 그 사람은 이 창을 닫을 때까지 옛 처음 설정을 본다). 계정 체계가 없는 워크스페이스는 물어도 요청이 나가지 않는다.
 */
let lastGate: Promise<AppGate> | null = null;
export async function appGateOnce(): Promise<AppGate> {
  const g = lastGate ? await lastGate : null;
  if (g && g.state != null) return g;
  lastGate = fetchAppGate();
  return lastGate;
}

/** 부팅 때 읽은 처음 설정의 진행 — 자리를 남길 때 그 위에 얹는다(더 나아간 사람의 자리를 덮지 않게). */
let prior: PriorProgress | null = null;

/** 부팅 때 한 번 — 문 상태와 판정 재료를 모아 «무엇을 띄울까» 를 정한다. 기다리는 한도를 넘으면 아무것도 띄우지 않는다. */
export async function planAppGate(waitMs = 3500): Promise<{ gate: AppGate; plan: GatePlan }> {
  const none = { gate: NO_GATE, plan: { mode: 'none' } as GatePlan };
  return withTimeout((async () => {
    lastGate = fetchAppGate();   // 부팅은 늘 새로 묻는다 — 그 답을 처음 설정 화면이 이어 쓴다
    const gate = await lastGate;
    if (gate.state == null) return none;
    //  앱에서는 모달이 없다 · 앱을 거친 사람(done)은 브라우저에서도 잠그지 않는다 — 진행을 더 묻지 않는다.
    if (inDesktopApp() || gate.state !== 'pending') return { gate, plan: { mode: 'none' } as GatePlan };
    const firstRun = (state.me as { first_run?: boolean } | null)?.first_run === true;
    const w = await (api('/api/ui/me/welcome').catch(() => null) as Promise<{ progress?: unknown } | null>);
    prior = readPrior(w?.progress);
    const plan = gatePlan({ state: gate.state, inDesktop: false, firstRun, canInvite: gate.can_invite, saved: readGateSaved(prior?.state.gate) });
    return { gate, plan };
  })(), waitMs, none);
}

/** 하다 만 자리를 서버에 남긴다 — 앱에서 같은 자리부터 잇는다. 실패해도 삼킨다(화면은 그대로 간다). */
function saveGate(step: GateStep, up: GateUpload | null, keepalive = false): Promise<unknown> {
  return api('/api/ui/me/welcome/progress', Object.assign(
    { method: 'POST', body: JSON.stringify(gateProgress(step, prior, up)) }, keepalive ? { keepalive: true } : {})).catch(() => { /* 비치명 */ });
}

/** 받기 번호 — 이 탭이 고른 무작위 글자. 계정 서버는 이 번호를 아는 쪽에만 받은 양을 말해 준다. */
export function newPid(): string {
  const b = new Uint8Array(18);
  crypto.getRandomValues(b);
  let s = ''; for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const DL_KEY = 'lively-apg-dl';
interface DlMark { pid: string; at: number }
function loadDl(): DlMark | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(DL_KEY) || 'null') as Partial<DlMark> | null;
    return v && typeof v.pid === 'string' && PID_RE.test(v.pid) && typeof v.at === 'number' ? { pid: v.pid, at: v.at } : null;
  } catch (_) { return null; }
}
function saveDl(m: DlMark | null): void {
  try { if (m) sessionStorage.setItem(DL_KEY, JSON.stringify(m)); else sessionStorage.removeItem(DL_KEY); } catch (_) { /* 프라이빗 */ }
}

interface Shell { /** 뒤 화면(셸)을 잠그거나 푼다. */ lock(on: boolean): void }
export interface AppGateOpts {
  gate: AppGate; plan: GatePlan; shell: Shell; onUnlock?: () => void;
  /** 이 탭을 그 주소로 보내는 법 — 기본은 location.href. */
  go?: (url: string) => void;
  /** 중계 주소에서 받기를 시작하는 법 — 기본은 숨긴 프레임(이 화면이 떠나지 않는다). */
  download?: (url: string) => void;
  /** 받은 양을 읽는 법 — 기본은 fetch(쿠키 없이). */
  readProgress?: (url: string) => Promise<DlProgress | null>;
  /** 받은 양을 다시 읽는 간격(ms). */
  progressEveryMs?: number;
}

const frameDownload = (url: string): void => {
  let fr = document.getElementById('lively-dl-frame') as HTMLIFrameElement | null;
  if (!fr) {
    fr = document.createElement('iframe');
    fr.id = 'lively-dl-frame'; fr.hidden = true; fr.setAttribute('aria-hidden', 'true'); fr.tabIndex = -1;
    document.body.appendChild(fr);
  }
  fr.src = url;
};
const fetchProgress = async (url: string): Promise<DlProgress | null> => {
  try {
    const r = await fetch(url, { cache: 'no-store', credentials: 'omit' });
    if (!r.ok) return null;
    const j = await r.json() as Partial<DlProgress> | null;
    return j && typeof j.state === 'string' ? { state: j.state, sent: Number(j.sent) || 0, total: typeof j.total === 'number' ? j.total : null } : null;
  } catch (_) { return null; }
};

/** 받은 양 고리 — 한 바퀴가 100%. 모르는 동안은 돈다(apg-spin). */
const RING_R = 52;
const RING_C = 2 * Math.PI * RING_R;
function ringNode(): { node: HTMLElement; set(face: DlFace): void } {
  const arc = sv('circle', { class: 'apg-ring-arc', cx: '60', cy: '60', r: String(RING_R), 'stroke-dasharray': String(RING_C), 'stroke-dashoffset': String(RING_C) }) as SVGElement;
  const svg = sv('svg', { class: 'apg-ring-svg', viewBox: '0 0 120 120', 'aria-hidden': 'true' },
    sv('circle', { class: 'apg-ring-bg', cx: '60', cy: '60', r: String(RING_R) }), arc) as SVGElement;
  const big = el('b', { class: 'apg-ring-pct' }) as HTMLElement;
  const sub = el('span', { class: 'apg-ring-sub' }) as HTMLElement;
  const node = el('div', { class: 'apg-ring', role: 'progressbar', 'aria-label': '앱 내려받기', 'aria-valuemin': '0', 'aria-valuemax': '100' },
    svg, el('div', { class: 'apg-ring-mid' }, big, sub)) as HTMLElement;
  return {
    node,
    set(face: DlFace): void {
      node.dataset.face = face.kind;
      const pct = face.kind === 'done' ? 100 : face.kind === 'progress' ? face.pct : null;
      node.classList.toggle('apg-spin', face.kind === 'waiting' || face.kind === 'blind' || face.kind === 'counting');
      arc.setAttribute('stroke-dashoffset', String(pct == null ? RING_C * 0.72 : RING_C * (1 - pct / 100)));
      if (pct == null) node.removeAttribute('aria-valuenow'); else node.setAttribute('aria-valuenow', String(pct));
      big.textContent = pct == null ? (face.kind === 'stopped' ? '멈춤' : face.kind === 'counting' ? fmtBytes(face.sent) : '') : pct + '%';
      sub.textContent = face.kind === 'progress' ? `${fmtBytes(face.sent)} / ${fmtBytes(face.total)}`
        : face.kind === 'done' ? AG_COPY.recvDone : face.kind === 'counting' ? '받는 중' : '';
    },
  };
}

/** 모달을 세운다. plan.mode 가 none 이면 아무것도 하지 않는다. */
export function startAppGate(o: AppGateOpts): { destroy(): void } | null {
  if (o.plan.mode === 'none') return null;
  const goTo = o.go ?? ((u: string): void => { location.href = u; });
  const startRelay = o.download ?? frameDownload;
  const readProgress = o.readProgress ?? fetchProgress;
  const back = el('div', { class: 'apg-back', 'data-in': 'web', role: 'dialog', 'aria-modal': 'true' }) as HTMLElement;
  const card = el('div', { class: 'apg-card' }) as HTMLElement;
  back.appendChild(card);
  document.body.appendChild(back);
  o.shell.lock(true);

  let step: GateStep = o.plan.step;
  /** 앱으로 들어온 것을 봤다 — 마지막 얼굴(앱에서 열렸어요). 저장하는 자리가 아니다(문이 이미 닫혔다). */
  let opened = false;
  let pollT: ReturnType<typeof setTimeout> | null = null;
  let fastUntil = 0;
  let dlT: ReturnType<typeof setInterval> | null = null;
  let gone = false;
  const legacyGet = desktopDownloader();   // 받기 주소를 지금 물어 둔다 — 누른 순간에 물으면 사용자 제스처가 풀려 막힌다
  /** 이 탭이 시작한 받기(번호 · 누른 시각). 새로고침해도 같은 탭이면 이어 본다. */
  let dl: DlMark | null = loadDl();
  /** 받는 동안 올린 파일 — 서버에 남은 값에서 시작한다. page 는 이 화면이 직접 줄 세운 수(«다 올라갔나» 를 재는 근거). */
  let up: GateUpload = readGateUpload(prior?.state);
  let pageUploads = 0;

  const relayBase = (): string | null => {
    const os = desktopOs();
    return o.gate.download && (os === 'mac' || os === 'win') ? `${o.gate.download.base}/${os}` : null;
  };
  /** 받기를 시작한다. 중계 주소가 있으면 숨긴 프레임으로(받은 양을 읽을 수 있다), 없으면 종전대로 원본에서. */
  const startDownload = (): void => {
    const base = relayBase();
    if (!base) { dl = null; saveDl(null); bgUploadLeaveOnce(); legacyGet(); return; }
    dl = { pid: newPid(), at: Date.now() };
    saveDl(dl);
    startRelay(`${base}?pid=${encodeURIComponent(dl.pid)}`);
  };

  //  Esc · 바깥 누르기로 닫히지 않는다 — «그 화면에서는 워크스페이스를 조작할 수 없다». Tab 은 모달 안에서 돈다.
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Tab') return;
    if (document.querySelector('.ov-back')) return;   // 이 위에 확인창이 떠 있다 — 초점은 그 창의 것이다
    const f = Array.from(back.querySelectorAll<HTMLElement>('button, [href], input, textarea, select, [tabindex]:not([tabindex="-1"])')).filter((x) => !x.hasAttribute('disabled') && x.offsetParent !== null);
    if (!f.length) { e.preventDefault(); return; }
    const first = f[0]!, last = f[f.length - 1]!;
    if (!back.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  document.addEventListener('keydown', onKey, true);

  const stopDl = (): void => { if (dlT) clearInterval(dlT); dlT = null; };
  const offUploads = bgUploadOnChange(() => { onUploads(); });
  const destroy = (): void => {
    if (gone) return; gone = true;
    if (pollT) clearTimeout(pollT);
    stopDl(); offUploads();
    document.removeEventListener('keydown', onKey, true);
    back.remove();
    o.shell.lock(false);
  };

  const steps = (): HTMLElement => {
    const names: Array<[GateStep, string]> = o.gate.can_invite
      ? [['invite', '동료 초대'], ['get', '앱 받기'], ['install', '설치'], ['handoff', '앱에서 열기']]
      : [['get', '앱 받기'], ['install', '설치'], ['handoff', '앱에서 열기']];
    const shown: GateStep = step === 'recv' ? 'get' : step;
    const at = opened ? names.length : names.findIndex(([k]) => k === shown);
    return el('ol', { class: 'apg-steps', 'aria-label': '진행' }, ...names.map(([, t], i) =>
      el('li', { class: i < at ? 'apg-done' : i === at ? 'apg-on' : '', ...(i === at ? { 'aria-current': 'step' } : {}) }, el('span', { class: 'apg-n', text: i < at ? '✓' : String(i + 1) }), el('span', { text: t })))) as HTMLElement;
  };
  const head = (title: string, body: string): HTMLElement[] => [
    el('h2', { class: 'apg-title', id: 'apg-title', text: title }) as HTMLElement,
    el('p', { class: 'apg-body', text: body }) as HTMLElement,
  ];
  const go = (next: GateStep): void => { step = next; void saveGate(step, up); paint(); };

  function paintInvite(): HTMLElement[] {
    const ws = o.gate.workspace;
    const box = el('textarea', { class: 'apg-emails', rows: '3', placeholder: 'name@company.com, name2@company.com', 'aria-label': '초대할 이메일 주소' }) as HTMLTextAreaElement;
    const note = el('p', { class: 'apg-note', 'aria-live': 'polite' }) as HTMLElement;
    const sent = el('ul', { class: 'apg-sent' }) as HTMLElement;
    const send = el('button', { class: 'btn btn-primary', type: 'button', text: AG_COPY.inviteGo }) as HTMLButtonElement;
    const skip = el('button', { class: 'btn btn-ghost', type: 'button', text: AG_COPY.inviteSkip }) as HTMLButtonElement;
    let sentAny = false; let confirmed = false;
    skip.onclick = () => go(nextGateStep('invite'));
    send.onclick = async () => {
      const p = parseInviteEmails(box.value, (state.me as { email?: string } | null)?.email);
      if (p.bad.length) { note.textContent = '이메일 형식이 아니에요: ' + p.bad.join(', '); return; }
      if (p.self && !p.ok.length) { note.textContent = '내 주소는 넣을 수 없어요.'; return; }
      if (!p.ok.length) { note.textContent = '이메일을 넣어 주세요.'; box.focus(); return; }
      if (!ws) { note.textContent = '워크스페이스 정보를 읽지 못했어요. 건너뛰고 나중에 초대해 주세요.'; return; }
      //  개인 → 팀은 되돌릴 수 없다 — 첫 초대 한 번만 확인한다(구성원 창 ws-people.ts 의 확인과 같은 글 · 원준 2026-09-09).
      if (!confirmed) {
        const kind = await api('/api/ui/me/workspaces/people?slug=' + encodeURIComponent(ws.id)).then((d: any) => d?.kind_effective).catch(() => null);
        if (kind === 'personal') {
          const ok = await confirmDialog({
            title: `'${ws.name}' 에 다른 사람을 초대하면 팀 워크스페이스가 됩니다`,
            lines: [
              `${p.ok.join(', ')} 님이 초대를 수락하면 이 워크스페이스는 팀 워크스페이스가 되고, 여기 있는 자료·프로젝트를 초대받은 사람이 볼 수 있습니다.`,
              '한 번 공유하면 그분이 본 것은 되돌릴 수 없어요.',
            ],
            confirmText: '초대 메일 보내기', cancelText: '그만두기', danger: true });
          if (!ok) return;
        }
        confirmed = true;
      }
      send.disabled = true; skip.disabled = true; note.textContent = '보내는 중…';
      const failed: string[] = [];
      for (const email of p.ok) {
        try {
          const r: any = await api('/api/ui/me/workspaces/invite', { method: 'POST', body: JSON.stringify({ slug: ws.id, email, role: 'member' }) });
          const mailed = r?.invite?.delivery === 'email';
          //  메일이 못 나갔으면 링크를 그대로 보여 준다 — «보냈어요» 라고 말하지 않는다(우리가 안 보냈다).
          sent.appendChild(el('li', {}, el('b', { text: email }), el('span', { text: mailed ? ' — 초대 메일을 보냈어요' : ' — 메일을 보내지 못했어요. 아래 링크를 직접 전해 주세요' }),
            !mailed && r?.invite?.url ? el('code', { class: 'apg-link', text: String(r.invite.url) }) : null));
          sentAny = true;
        } catch (e: any) { failed.push(`${email} — ${e?.message || e}`); }
      }
      send.disabled = false; skip.disabled = false;
      if (sentAny) { box.value = failed.length ? p.ok.filter((m) => failed.some((f) => f.startsWith(m + ' '))).join(', ') : ''; skip.textContent = AG_COPY.inviteNext; skip.className = 'btn btn-primary'; send.className = 'btn btn-ghost'; }
      note.textContent = failed.length ? '못 보냈어요: ' + failed.join(' · ') : '';
    };
    return [...head(AG_COPY.inviteTitle, AG_COPY.inviteBody), box, note, sent, el('div', { class: 'apg-acts' }, skip, send) as HTMLElement];
  }


  function paintGet(): HTMLElement[] {
    const os = desktopOs();
    const label = os === 'mac' ? '앱 받기 (Mac)' : os === 'win' ? '앱 받기 (Windows)' : '앱 받는 곳 열기';
    const get = el('button', { class: 'btn btn-primary apg-get', type: 'button', text: label }) as HTMLButtonElement;
    //  받기를 **눌러야** 다음으로 간다 — 건너뛰는 길을 두지 않는다(앱 없이 이어 할 수 있는 다음 장면이 없다).
    get.onclick = () => { startDownload(); go(nextGateStep('get')); };
    const warn = os === 'mac' || os === 'win' ? null
      : el('p', { class: 'apg-warn', text: '이 기기에는 앱을 설치할 수 없어요. Mac 또는 Windows 컴퓨터에서 이 주소를 다시 열어 주세요.' });
    return [...head(AG_COPY.getTitle, AG_COPY.getBody), warn as HTMLElement, el('div', { class: 'apg-acts' }, get) as HTMLElement].filter(Boolean);
  }

  /* ── 받는 중 — 왼쪽: 받은 양 · 오른쪽: 그동안 파일 올리기 ── */
  let upStat: HTMLElement | null = null;
  const upLine = (): string => {
    if (!up.uploaded) return '';
    const s = bgUploadState();
    const n = up.uploaded.toLocaleString('ko-KR');
    if (s.running) return `${n}개를 올리고 있어요. 설치하는 동안에도 계속 올라가요.`;
    if (s.failed > 0) return `${n}개 중 ${s.failed.toLocaleString('ko-KR')}개를 올리지 못했어요. 화면 구석의 올리기 표시에서 다시 시도할 수 있어요.`;
    return `${n}개를 받아 두었어요.`;
  };
  /** 올리기가 바뀔 때마다 — 글을 고치고, 고른 것이 다 올라갔으면 그 사실을 서버에 남긴다(앱의 연결 화면과 리브가 읽는다). */
  function onUploads(): void {
    if (gone) return;
    if (upStat && upStat.isConnected) upStat.textContent = upLine();
    if (!pageUploads || up.uploadDone) return;
    if (uploadVerdict(bgUploadState(), pageUploads) !== 'done') return;
    up = { uploaded: up.uploaded, uploadDone: true };
    void saveGate(step, up);
    //  처음 설정을 이미 끝낸 사람이면(앱에서 먼저 끝냈다) 진행 저장은 거절된다 — 정리(리브 2턴)가 기다리는 신호는 이쪽이다. 서버는 처음 시각을 지킨다.
    void api('/api/ui/me/liv-profile', { method: 'POST', body: JSON.stringify({ upload_done: true }) }).catch(() => { /* 비치명 */ });
  }
  const takeFiles = (items: UpItem[]): void => {
    if (!items.length) { toast('올릴 파일을 찾지 못했어요.'); return; }
    const r = bgUploadAdd(items.map((u) => ({ file: u.file as File, rel: u.rel })));
    pageUploads += r.added + r.skipped;
    up = { uploaded: up.uploaded + r.added + r.skipped, uploadDone: false };
    void saveGate(step, up);
    onUploads();
  };
  function uploadPane(): HTMLElement {
    const pick = (dir: boolean): void => {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.multiple = true; inp.hidden = true;
      if (dir) inp.setAttribute('webkitdirectory', '');
      inp.addEventListener('change', () => { takeFiles(upFromInput(inp)); inp.remove(); });
      document.body.append(inp); inp.click();
    };
    const drop = el('div', { class: 'apg-up-drop' },
      el('p', { class: 'apg-up-hint', text: AG_COPY.upDrop }),
      el('div', { class: 'apg-up-btns' },
        el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '파일 고르기', 'data-up': 'files', onclick: () => pick(false) }),
        upDirSupported() ? el('button', { class: 'btn btn-ghost btn-sm', type: 'button', text: '폴더 고르기', 'data-up': 'dir', onclick: () => pick(true) }) : null)) as HTMLElement;
    upDropZone(drop, drop, (items) => takeFiles(items));
    upStat = el('p', { class: 'apg-note apg-up-stat', 'aria-live': 'polite', text: upLine() }) as HTMLElement;
    return el('section', { class: 'apg-up', 'aria-label': AG_COPY.upTitle },
      el('b', { class: 'apg-pane-t', text: AG_COPY.upTitle }), el('p', { class: 'apg-pane-d', text: AG_COPY.upBody }), drop, upStat) as HTMLElement;
  }

  function paintRecv(): HTMLElement[] {
    const ring = ringNode();
    const say = el('p', { class: 'apg-note apg-dl-say', 'aria-live': 'polite' }) as HTMLElement;
    const again = el('button', { class: 'btn btn-ghost', type: 'button', text: AG_COPY.recvAgain, 'data-act': 'again' }) as HTMLButtonElement;
    const next = el('button', { class: 'btn btn-ghost', type: 'button', text: AG_COPY.recvNext, 'data-act': 'next', onclick: () => go('install') }) as HTMLButtonElement;
    let lastKind = '';
    const show = (face: DlFace): void => {
      ring.set(face);
      say.textContent = face.kind === 'waiting' ? AG_COPY.recvWaiting : face.kind === 'blind' ? AG_COPY.recvBlind : face.kind === 'stopped' ? AG_COPY.recvStopped : '';
      if (face.kind === lastKind) return;
      lastKind = face.kind;
      //  받은 양을 모르는 동안에는 «다 받았어요» 가 앞에 선다 — 사람이 직접 넘어가야 한다. 멈췄으면 [다시 받기] 가 앞에 선다.
      next.className = face.kind === 'blind' ? 'btn btn-primary' : 'btn btn-ghost';
      again.className = face.kind === 'stopped' ? 'btn btn-primary' : 'btn btn-ghost';
    };
    const tick = async (): Promise<void> => {
      if (gone || step !== 'recv') { stopDl(); return; }
      const mark = dl;
      if (!mark || !o.gate.download) { show({ kind: 'blind' }); stopDl(); return; }
      const p = await readProgress(`${o.gate.download.progress}?pid=${encodeURIComponent(mark.pid)}`);
      if (gone || step !== 'recv' || dl !== mark) return;
      const face = dlFace(p, Date.now() - mark.at);
      show(face);
      if (face.kind === 'done') { stopDl(); setTimeout(() => { if (!gone && step === 'recv') go('install'); }, 700); }
      else if (face.kind === 'blind' || face.kind === 'stopped') stopDl();
    };
    const watch = (): void => { stopDl(); lastKind = ''; show(dl && o.gate.download ? { kind: 'waiting' } : { kind: 'blind' }); dlT = setInterval(() => { void tick(); }, o.progressEveryMs ?? 700); void tick(); };
    again.onclick = () => { startDownload(); watch(); };
    watch();
    const left = el('section', { class: 'apg-dl', 'aria-label': '내려받기' }, ring.node, say) as HTMLElement;
    return [...head(AG_COPY.recvTitle, AG_COPY.recvBody),
      el('div', { class: 'apg-two' }, left, uploadPane()) as HTMLElement,
      el('div', { class: 'apg-acts' }, again, next) as HTMLElement];
  }

  /** 앱을 연다 — 이 탭을 «바로 열기» 주소로 보낸다(계정 서버가 앱 주소로 돌려보낸다 · 화면은 그대로 남는다). */
  const launch = (): void => {
    const url = o.gate.launch_url || o.gate.open_url;
    if (!url) return;
    step = 'handoff';
    void saveGate('handoff', up, true);   // 옛 길(«앱에서 열기» 화면)이면 곧 이 화면을 떠난다 — 끝까지 가게 keepalive
    paint();
    fastUntil = Date.now() + 120_000;
    schedulePoll(1500);
    bgUploadLeaveOnce();   // 앱 주소로 가는 이동은 탭을 떠나는 것이 아니다 — 올리는 중이어도 묻지 않는다
    goTo(url);
  };
  const canLaunch = (): boolean => !!(o.gate.launch_url || o.gate.open_url);

  function paintInstall(): HTMLElement[] {
    const list = el('ol', { class: 'apg-next' }, ...installSteps(desktopOs()).map((x, i) =>
      el('li', {}, el('span', { class: 'apg-next-n', 'aria-hidden': 'true', text: String(i + 1) }),
        el('div', {}, el('b', { class: 'apg-next-t', text: x.t }), el('p', { class: 'apg-next-d', text: x.d }))))) as HTMLElement;
    const open = el('button', { class: 'btn btn-primary', type: 'button', text: AG_COPY.installOpen, 'data-act': 'open', onclick: () => launch() }) as HTMLButtonElement;
    open.disabled = !canLaunch();
    const again = el('button', { class: 'btn btn-ghost', type: 'button', text: AG_COPY.installAgain, 'data-act': 'again', onclick: () => { startDownload(); go('recv'); } }) as HTMLButtonElement;
    upStat = el('p', { class: 'apg-note apg-up-stat', 'aria-live': 'polite', text: upLine() }) as HTMLElement;
    return [...head(AG_COPY.installTitle, AG_COPY.installBody), list, upStat, el('div', { class: 'apg-acts' }, again, open) as HTMLElement];
  }

  function paintHandoff(): HTMLElement[] {
    const open = el('button', { class: 'btn btn-primary', type: 'button', text: AG_COPY.handOpen, 'data-act': 'open', onclick: () => launch() }) as HTMLButtonElement;
    open.disabled = !canLaunch();
    const backBtn = el('button', { class: 'btn btn-ghost', type: 'button', text: AG_COPY.handBack, 'data-act': 'install', onclick: () => go('install') }) as HTMLButtonElement;
    upStat = el('p', { class: 'apg-note apg-up-stat', 'aria-live': 'polite', text: upLine() }) as HTMLElement;
    return [...head(AG_COPY.handTitle, AG_COPY.handBody), el('p', { class: 'apg-note', text: AG_COPY.handNote }) as HTMLElement, upStat,
      el('div', { class: 'apg-acts' }, backBtn, open) as HTMLElement];
  }

  /** 앱으로 들어온 것을 봤다 — 슬랙처럼: 앱에서 이어 쓰라고 말하고, 브라우저에서 계속 쓰는 길은 작게 둔다. 누르면 풀린다. */
  function paintOpened(): HTMLElement[] {
    const web = el('button', { class: 'btn btn-ghost', type: 'button', text: AG_COPY.openedWeb, 'data-act': 'web', onclick: () => { destroy(); o.onUnlock?.(); } }) as HTMLButtonElement;
    upStat = el('p', { class: 'apg-note apg-up-stat', 'aria-live': 'polite', text: upLine() }) as HTMLElement;
    return [...head(AG_COPY.openedTitle, AG_COPY.openedBody), upStat, el('div', { class: 'apg-acts' }, web) as HTMLElement];
  }

  function paint(): void {
    if (step !== 'recv') stopDl();
    upStat = null;
    card.replaceChildren();
    card.dataset.step = opened ? 'opened' : step;
    card.appendChild(steps());
    const body = opened ? paintOpened()
      : step === 'invite' ? paintInvite() : step === 'get' ? paintGet() : step === 'recv' ? paintRecv() : step === 'install' ? paintInstall() : paintHandoff();
    for (const n of body) if (n) card.appendChild(n);
    back.setAttribute('aria-labelledby', 'apg-title');
    (card.querySelector('.btn-primary:not([disabled])') as HTMLElement | null)?.focus({ preventScroll: true });
  }
  //  받는 중인데 이 탭이 시작한 받기가 없다(다른 탭 · 새 창에서 이어 열었다) — 받은 양을 알 길이 없으니 설치 안내부터 선다.
  if (step === 'recv' && !dl) step = 'install';
  paint();

  //  앱으로 한 번 들어오면 계정 서버가 문을 닫는다 — 그걸 보고 «앱에서 열렸어요» 로 바뀐다(브라우저를 새로 고치지 않아도).
  //   [라이블리 앱 열기] 를 누른 뒤 2분 동안은 자주(2초) 묻는다 — 사람이 앱이 열리는 것을 보고 있는 동안이다.
  function schedulePoll(ms?: number): void {
    if (gone || opened) return;
    if (pollT) clearTimeout(pollT);
    pollT = setTimeout(() => {
      pollT = null;
      if (gone || opened) return;
      if (document.visibilityState === 'hidden' && Date.now() > fastUntil) { schedulePoll(); return; }
      void fetchAppGate().then((g) => {
        if (gone || opened) return;
        if (g.state === 'done') { opened = true; paint(); return; }
        schedulePoll();
      });
    }, ms ?? (Date.now() < fastUntil ? 2000 : 8000));
  }
  schedulePoll();
  return { destroy };
}
