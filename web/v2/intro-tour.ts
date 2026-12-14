// v2/intro-tour.ts — 처음 설정의 소개 카드(#6066, 원준 2026-12-10~11).
//
//  ── 무엇을 ──────────────────────────────────────────────────────────────────
//   처음 설정(가져오기 페이지, #/welcome)에 처음 들어온 사람에게 «라이블리가 무엇이고 왜 앱을 연결하고 파일을 올리나» 를 7장으로 보인다.
//   마지막 장의 [연결 시작하기] 를 누르면 카드가 걷히고 그 뒤의 가져오기 페이지가 그대로 이어진다. 끝까지 넘기면 서버에 표식을
//   남겨(liv_profile.intro_seen_at) 어느 브라우저 · 앱에서도 다시 자동으로 뜨지 않는다.
//
//  ── 앱 안에서는 «이 컴퓨터 준비» 와 겹친다 ──────────────────────────────────────
//   앱을 처음 켜 워크스페이스에 들어오면 앱이 뒤에서 이 컴퓨터를 준비한다(라이블리 명령어 · 작업 폴더 · 웹에서 이 컴퓨터 쓰기 —
//   desktop/main/auto-tool.mjs). 수백 MB 를 받는 몇 분짜리 일이라, 그 시간을 이 카드가 채운다. 카드 맨 아래 띠에 진행(1/3~3/3)을 보인다.
//   ★ 준비가 끝나기 전에는 마지막 장의 [연결 시작하기] 가 눌리지 않는다(#6173 2026-12-13 Windows 실측 «컴퓨터 세팅 끝나기 전까지는
//    모달에서 다음 AI 세팅 온보딩 화면으로 못 넘어가게»). 장은 계속 넘길 수 있고, 끝나면 단추가 저절로 열린다(«준비 완료»).
//    실패 · 진행을 못 읽음(옛 앱) · 너무 오래 걸림이면 막지 않는다 — 사람을 가두지 않는다(판정은 lib/intro-tour-rules.ts introStartGate).
//   카드가 열려 있는 동안 화면 오른쪽 아래 줄(구석 줄)은 서지 않는다. 구석 줄은 카드가 뜨지 않는 사람(웹에서 이미 본 사람)과,
//    너무 오래 걸려 단추를 열어 준 채 카드를 닫은 판에만 쓴다.
//
//  ── 웹에서는 앱을 받는 동안 ────────────────────────────────────────────────────
//   12-07 에 정한 흐름은 «앱 받기 → [다운로드 중] 라이블리 소개 → 온보딩 이어서 하기» 다(2026-12-12 원준 «다운 받는 도중에 그 모달 보여주려 했었는데»).
//   웹의 앱 받기 화면(app-gate.ts)이 [앱 받기] 를 누른 사람에게 이 카드를 띄우고, 아래 줄에는 준비 대신 받기의 진행과 «받은 파일을 열어 설치» 를
//   보인다(line). 거기서 끝까지 넘기면 같은 표식이 남아 앱에서는 다시 뜨지 않는다 — 그때 앱의 준비는 구석 줄로만 보인다(maybeOpenIntroTour).
//
//  ── 웹에서 보다가 앱이 열리면 — 보던 장부터 잇는다(#6152 · 2026-12-12 원준 «다운로드 기다리는 순간부터 띄우고 컴퓨터 세팅까지 한 번에») ──
//   장을 넘길 때마다 지금 장을 서버에 남긴다(liv_profile.intro_step). 앱이 열리면 웹의 카드는 표식 없이 걷히고(closeIntroTour),
//   앱의 처음 설정이 그 장부터 카드를 다시 연다. 줄의 번호는 웹은 받기(app-gate-rules introLine)의 것, 앱은 이 컴퓨터 준비 1/3~3/3 이다(#6173).
//
//  그림 · 글 · 움직임은 시안(intro-tour-markup.ts · 58-intro-tour.css — 생성물)이고, 여기는 넘기기 · 소리 · 준비 줄을 잇는다.
import { api } from '../core.js';
import { IT_CARD, IT_SPRITE, IT_STEPS } from './intro-tour-markup.js';
import { introDue, introStartGate, introStepOf, prepAside, prepText, prepView, readPrepProgress, PREP_GATE_MAX_MS, PREP_RETRY_WHERE, type PrepView, type RowStatus, type StartGate } from '../lib/intro-tour-rules.js';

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

// ── 이 컴퓨터 준비 — 카드가 열린 순간부터 듣고, 끝나면 놓는다 ─────────────────────────
interface Prep { view(): PrepView; subscribe(fn: () => void): () => void; stop(): void }
function watchPrep(): Prep {
  const bridge = bridgeOf();
  const rows: Record<string, RowStatus> = {};
  let busy: string | null = null;
  const subs = new Set<() => void>();
  const emit = (): void => { subs.forEach((f) => { try { f(); } catch (_) { /* 그리기 실패가 다른 구독을 막지 않는다 */ } }); };
  const offs: Array<() => void> = [];
  if (bridge) {
    offs.push(bridge.onChange((raw) => { busy = busyOf(raw); emit(); }));
    offs.push(bridge.onProgress((p) => { const r = readPrepProgress(p); if (r) { rows[r.id] = r.status; emit(); } }));
    void bridge.state().then((raw) => { busy = busyOf(raw); emit(); }).catch(() => { /* 다음 알림이 채운다 */ });
  }
  return {
    view: () => prepView({ inDesktop: !!bridge, busy, rows }),
    subscribe: (fn) => { subs.add(fn); return () => { subs.delete(fn); }; },
    stop: () => { offs.splice(0).forEach((f) => { try { f(); } catch (_) { /* noop */ } }); subs.clear(); },
  };
}

/** 이 컴퓨터 준비를 줄에 그린다 — 걸음 막대는 준비의 걸음 수(3)로 칸을 세운다(끝나면 다 찬 칸). aside 는 둘째 줄(덧말). */
function paintPrep(node: HTMLElement, v: PrepView, aside: string): void {
  const steps = v.kind === 'run' ? { n: v.n, total: v.total } : v.kind === 'done' ? { n: 3, total: 3 } : null;
  paintLine(node, v.kind === 'none' ? 'none' : v.kind, prepText(v), aside, steps);
}
/** 웹의 앱 받기 줄(바깥에서 준다)의 덧말 — 받기 · 설치는 카드와 따로 돈다(웹 판은 단추를 막지 않는다). */
export const PREP_ASIDE = '소개와 별개로 뒤에서 진행돼요. 카드는 계속 넘겨도 괜찮아요.';
/** 준비 줄 하나를 그린다 — 글 · 표시 · 덧말(빈 글이면 숨김) · 걸음 막대(steps, 없으면 글의 n/total 로 칸을 채운다). */
function paintLine(node: HTMLElement, kind: string, text: string, asideText: string, steps?: { n: number; total: number } | null): void {
  node.hidden = kind === 'none' || !text;
  node.dataset.kind = kind;
  const t = node.querySelector<HTMLElement>('.it-prep-t');
  if (t) t.textContent = text;
  const aside = node.querySelector<HTMLElement>('.it-prep-s');
  if (aside) { aside.hidden = !asideText; aside.textContent = asideText; }
  const bar = node.querySelector<HTMLElement>('.it-prep-bar');
  const m = steps === undefined ? /(\d+)\/(\d+)/.exec(text) : null;
  if (bar) {
    const n = steps ? steps.n : m ? Number(m[1]) : 0, total = steps ? steps.total : m ? Number(m[2]) : 0;
    bar.hidden = !(total > 1 && total <= 8) || kind === 'fail';
    if (!bar.hidden) bar.innerHTML = Array.from({ length: total }, (_, i) => `<i data-s="${kind === 'done' || i < n - 1 ? 'done' : i === n - 1 ? 'now' : 'todo'}"></i>`).join('');
  }
}
const prepNode = (cls: string): HTMLElement => {
  const n = document.createElement('div');
  n.className = cls; n.hidden = true; n.setAttribute('role', 'status'); n.setAttribute('aria-live', 'polite');
  n.innerHTML = '<span class="it-prep-i" aria-hidden="true"></span><span class="it-prep-b"><span class="it-prep-t"></span><span class="it-prep-s" hidden></span></span><span class="it-prep-bar" aria-hidden="true" hidden></span>';
  return n;
};

/** 준비가 시작되기를 기다리는 한도 — 앱이 워크스페이스에 들어가며 준비를 시작한다(그 사이 이 화면이 먼저 설 수 있다). */
const PREP_START_WAIT_MS = 120_000;
/**
 * 카드를 다 넘긴 뒤에도 준비가 돌면 — 화면 오른쪽 아래에 같은 줄을 남긴다. 끝나면 잠깐 보이고 걷힌다. 실패면 사람이 닫는다.
 *  waitRun: 아직 시작하지 않은 준비를 기다린다(카드를 웹에서 이미 본 사람 — 앱에서 카드가 다시 뜨지 않으니 준비는 이 줄로만 보인다).
 *   그 사이 «말할 것 없음» 은 끝이 아니다. 한도 안에 시작하지 않으면(준비할 것이 없다) 조용히 놓는다.
 */
function keepPrepChip(prep: Prep, o: { waitRun?: boolean } = {}): void {
  const chip = prepNode('it-chip');
  const x = document.createElement('button');
  x.type = 'button'; x.className = 'it-chip-x'; x.setAttribute('aria-label', '닫기'); x.textContent = '×';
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

// ── 소리 — 시안 그대로(파일 없이 Web Audio 로 합성). 장면이 sg-play 를 받으면 움직임 시각(--d)에 맞춰 예약한다 ─────────
const SOUND_KEY = 'lv:intro-sound';
function wireSound(root: HTMLElement): () => void {
  const btn = root.querySelector<HTMLButtonElement>('[data-sg="sound"]');
  if (!btn) return () => { /* 시안에 소리 단추가 없다 */ };
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let on = (() => { try { return localStorage.getItem(SOUND_KEY) !== 'off'; } catch (_) { return true; } })();
  type Ctx = AudioContext;
  let ctx: Ctx | null = null, bus: GainNode | null = null, noiseBuf: AudioBuffer | null = null;
  const paint = (): void => { btn.setAttribute('aria-pressed', String(on)); btn.classList.toggle('nx-off', !on); const s = btn.querySelector('span'); if (s) s.textContent = on ? '소리 켬' : '소리 끔'; };
  const ensure = (): Ctx | null => {
    if (!ctx) {
      const AC = (window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext
        ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  };
  const newBus = (c: Ctx): GainNode => {
    if (bus) { const old = bus; old.gain.setTargetAtTime(0, c.currentTime, 0.03); setTimeout(() => old.disconnect(), 300); }
    bus = c.createGain(); bus.gain.value = 0.9; bus.connect(c.destination);
    return bus;
  };
  const tone = (c: Ctx, b: GainNode, t: number, f: number, dur: number, o: { type?: OscillatorType; g?: number; to?: number | null; atk?: number } = {}): void => {
    const { type = 'sine', g = 0.06, to = null, atk = 0.005 } = o;
    const osc = c.createOscillator(), a = c.createGain();
    osc.type = type; osc.frequency.setValueAtTime(f, t);
    if (to) osc.frequency.exponentialRampToValueAtTime(to, t + dur * 0.7);
    a.gain.setValueAtTime(0.0001, t); a.gain.exponentialRampToValueAtTime(g, t + atk); a.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(a).connect(b); osc.start(t); osc.stop(t + dur + 0.05);
  };
  const whoosh = (c: Ctx, b: GainNode, t: number, g = 0.05): void => {
    if (!noiseBuf) return;
    const s = c.createBufferSource(), bp = c.createBiquadFilter(), a = c.createGain();
    s.buffer = noiseBuf; bp.type = 'bandpass'; bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(500, t); bp.frequency.exponentialRampToValueAtTime(2600, t + 0.28);
    a.gain.setValueAtTime(0.0001, t); a.gain.exponentialRampToValueAtTime(g, t + 0.08); a.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
    s.connect(bp).connect(a).connect(b); s.start(t); s.stop(t + 0.4);
  };
  const PENTA = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.5, 1567.98, 1760];
  type Sfx = (c: Ctx, b: GainNode, t: number, i: number) => void;
  const SFX: Record<string, Sfx> = {
    bloom: (c, b, t) => { tone(c, b, t, 220, 1.1, { g: 0.05, atk: 0.12 }); tone(c, b, t, 330, 1.1, { g: 0.035, atk: 0.15 }); tone(c, b, t, 440, 0.9, { g: 0.02, atk: 0.2 }); },
    arp: (c, b, t) => [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(c, b, t + i * 0.075, f, 0.6, { g: 0.04, type: 'triangle' })),
    send: (c, b, t) => tone(c, b, t, 520, 0.14, { g: 0.05, to: 880 }),
    recv: (c, b, t) => { tone(c, b, t, 659.25, 0.16, { g: 0.05 }); tone(c, b, t + 0.1, 987.77, 0.22, { g: 0.045 }); },
    chime: (c, b, t) => { tone(c, b, t, 1046.5, 0.7, { g: 0.04 }); tone(c, b, t, 1567.98, 0.6, { g: 0.025 }); },
    note: (c, b, t) => tone(c, b, t, 392, 0.22, { g: 0.05, type: 'triangle' }),
    whoosh: (c, b, t) => whoosh(c, b, t),
    drop: (c, b, t) => tone(c, b, t, 340, 0.16, { g: 0.07, to: 170 }),
    pop: (c, b, t, i) => tone(c, b, t, PENTA[i % PENTA.length], 0.12, { g: 0.035, to: PENTA[i % PENTA.length] * 1.25 }),
    tick: (c, b, t) => tone(c, b, t, 1400, 0.05, { g: 0.018, type: 'triangle' }),
  };
  const kind = (el: Element): string | null => {
    const c = el.classList;
    if (c.contains('nx-a-dot')) return 'bloom';
    if (c.contains('nx-a-wm')) return 'arp';
    if (c.contains('sg-me')) return 'send';
    if (c.contains('sg-ai')) return 'recv';
    if (c.contains('nx-klbl')) return 'chime';
    if (c.contains('sg-fnote')) return 'note';
    if (c.contains('nx-a-slide')) return 'whoosh';
    if (c.contains('nx-a-drop') || c.contains('nx-meh-tag')) return 'drop';   // 꼬리표(뻔한 말 …)는 내려앉는 소리
    if (c.contains('sg-i-pop')) return 'pop';
    if (c.contains('sg-i-rise')) return 'tick';
    return null;
  };
  const playScene = (scene: HTMLElement): void => {
    if (!on || reduce || !ctx) return;
    const c = ctx;
    if (c.state !== 'running') { void c.resume().then(() => { if (c.state === 'running') playScene(scene); }); return; }
    const b = newBus(c);
    const t0 = c.currentTime + 0.03, last: Record<string, number> = {};
    let popN = 0;
    scene.querySelectorAll<HTMLElement>('[class*="sg-i-"], [class*="nx-a-"], .sg-me, .sg-ai, .nx-klbl').forEach((el) => {
      const k = kind(el); if (!k) return;
      const d = parseFloat(el.style.getPropertyValue('--d')) || 0;
      if (last[k] !== undefined && Math.abs(last[k] - d) < (k === 'pop' || k === 'tick' ? 0.09 : 0.03)) return;   // 바짝 붙은 같은 소리는 한 번
      last[k] = d;
      SFX[k](c, b, t0 + d, k === 'pop' ? popN++ : 0);
    });
  };
  const mo = new MutationObserver((ms) => {
    new Set(ms.map((m) => m.target as HTMLElement)).forEach((s) => { if (s.classList.contains('sg-scene') && s.classList.contains('sg-play') && !s.hidden) playScene(s); });
  });
  mo.observe(root, { subtree: true, attributes: true, attributeFilter: ['class'] });
  const replayCur = (): void => {
    const cur = root.querySelector<HTMLElement>('.sg-scene:not([hidden])');
    if (!cur || !ctx) return;
    void ctx.resume().then(() => { cur.classList.remove('sg-play'); void cur.offsetWidth; cur.classList.add('sg-play'); });
  };
  //  브라우저는 사람이 한 번 누르기 전엔 소리를 못 낸다 — 첫 누름에 깨우고, 장면을 넘기는 누름이 아니면 지금 장면을 다시 튼다.
  let woke = false;
  const wake = (e: Event): void => {
    if (woke || !on) return;
    woke = true; ensure();
    const t = e.target as HTMLElement | null;
    if (t?.closest?.('[data-sg="sound"]')) return;
    if (!t?.closest?.('[data-sg="next"],[data-sg="prev"],[data-sg="dots"],[data-sg="replay"]')) replayCur();
  };
  root.addEventListener('pointerdown', wake, true);
  document.addEventListener('keydown', wake, true);
  btn.addEventListener('click', () => {
    on = !on;
    try { localStorage.setItem(SOUND_KEY, on ? 'on' : 'off'); } catch (_) { /* 저장 못 해도 이번엔 따른다 */ }
    paint();
    if (on) { ensure(); woke = true; replayCur(); }
    else if (bus && ctx) bus.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
  });
  paint();
  return () => { mo.disconnect(); document.removeEventListener('keydown', wake, true); if (ctx) void ctx.close().catch(() => { /* 이미 닫힘 */ }); };
}

// ── 카드 ────────────────────────────────────────────────────────────────────
let spriteMounted = false;
function ensureSprite(): void {
  if (spriteMounted && document.getElementById('it-i-know')) return;
  const holder = document.createElement('div');
  holder.innerHTML = IT_SPRITE;
  const svg = holder.firstElementChild;
  if (svg) document.body.appendChild(svg);
  spriteMounted = true;
}

/** 카드 아래 한 줄을 바깥에서 준다(웹의 앱 받기 — 받기의 진행). kind 는 표시(run 도는 · done 체크 · info 없음 · fail 멈춤). */
export interface IntroLineSource {
  now(): { kind: 'run' | 'done' | 'info' | 'fail'; text: string };
  subscribe(fn: () => void): () => void;
}
let openNow = false;
/** 지금 떠 있는 카드를 표식 없이 걷는 법(openIntroTour 가 채운다). */
let closeNow: (() => void) | null = null;
/** 이 사람이 마지막으로 보던 장 — introDueNow 가 프로필을 읽으며 채운다(웹의 앱 받기가 카드를 열 때 이 장부터). */
let savedStep = 0;
/** 지금 장을 서버에 남긴다 — 넘길 때마다 부르되 잠깐 모아 한 번만 보낸다. 못 남겨도 카드는 그대로 간다(앱이 처음 장부터 열 뿐이다). */
let stepT: ReturnType<typeof setTimeout> | null = null;
function saveStep(n: number, now = false): void {
  if (stepT) clearTimeout(stepT);
  const send = (): void => { stepT = null; void api('/api/ui/me/liv-profile', { method: 'POST', body: JSON.stringify({ intro_step: n }), ...(now ? { keepalive: true } : {}) }).catch(() => { /* 비치명 */ }); };
  if (now) send(); else stepT = setTimeout(send, 400);
}
/**
 * 소개 카드를 모달로 연다 — 처음 설정에서 한 번. 닫기(✕ · Esc · 바깥)는 없다 — 점으로 건너뛸 수 있고, 마지막 장의 단추로 닫힌다.
 *  onDone 은 카드가 걷힌 뒤에 부른다. 마지막 단추는 앱에서 [연결 시작하기](바로 뒤가 연결 화면), 웹에서는 finishLabel(앱 받기로 돌아간다).
 *  line 을 주면 카드 아래 줄은 앱의 준비 대신 그것을 말한다(준비를 듣지 않고, 다 넘겨도 구석 줄을 남기지 않는다).
 */
export function openIntroTour(o: { onDone?: () => void; finishLabel?: string; line?: IntroLineSource; startAt?: number } = {}): boolean {
  if (openNow) return false;
  openNow = true;
  ensureSprite();
  const prep = watchPrep();
  if (o.line) prep.stop();   // 웹 — 들을 준비가 없다
  const back = document.createElement('div');
  back.className = 'sg-back it-back';
  const root = document.createElement('div');
  root.className = 'sg-root it-tour';
  root.innerHTML = IT_CARD;
  back.appendChild(root);
  const q = <T extends HTMLElement = HTMLElement>(k: string): T | null => root.querySelector<T>(`[data-sg="${k}"]`);
  const card = q('card'), title = q('title'), lead = q('lead'), note = q('note'), eyebrow = q('eyebrow');
  const prev = q<HTMLButtonElement>('prev'), next = q<HTMLButtonElement>('next'), dots = q('dots');
  if (!card || !title || !lead || !prev || !next || !dots) { openNow = false; prep.stop(); return false; }   // 시안의 뼈대가 바뀌었다 — 그리지 않는다(처음 설정은 그대로 쓸 수 있다)
  const titleId = 'it-title-' + Math.random().toString(36).slice(2, 8);
  title.id = titleId; card.setAttribute('aria-labelledby', titleId);

  //  준비 줄 — 카드 맨 아래 띠(2026-12-12 원준 «진행 바가 중간에 끼어든 느낌»). 어느 장에서든 보인다.
  //   마지막 장에서는 단추 줄 아래에 [연결 시작하기] 를 왜 아직 못 누르는지 · 준비 완료를 말한다(fnote · introStartGate).
  const line = prepNode('it-prep');
  const fnote = document.createElement('p');
  fnote.className = 'it-fnote'; fnote.hidden = true;
  const actions = root.querySelector('.sg-actions');
  actions?.after(fnote);
  card.appendChild(line);

  //  보던 장부터(#6152) — 넘겨받은 장이 없으면 웹에서 읽어 둔 장. 범위를 벗어나면 처음 장.
  const want = typeof o.startAt === 'number' ? o.startAt : savedStep;
  let step = Number.isInteger(want) && want >= 0 && want < IT_STEPS.length ? want : 0;
  const last = (): boolean => step === IT_STEPS.length - 1;
  //  [연결 시작하기] 막기 — 앱 판만(웹의 앱 받기 판은 받기가 끝나기를 기다릴 까닭이 없다). 한도는 카드가 열린 때부터 센다.
  const openedAt = Date.now();
  const OPEN: StartGate = { enabled: true, kind: 'open', note: '' };
  const gateNow = (): StartGate => (o.line ? OPEN : introStartGate(prep.view(), Date.now() - openedAt));
  const fnId = 'it-fnote-' + Math.random().toString(36).slice(2, 8);
  fnote.id = fnId; fnote.setAttribute('role', 'status'); fnote.setAttribute('aria-live', 'polite');
  const paintPrepNow = (): void => {
    if (o.line) {
      const l = o.line.now();
      //  2026-12-12 원준 «다 끝나기 전에 넘기면 안 될 것 같은 느낌» — 받기 · 설치가 도는(할 일이 남은) 동안은 카드와 따로 돈다고 말한다.
      paintLine(line, l.kind, l.text, l.kind === 'run' || l.kind === 'info' ? PREP_ASIDE : '');
      return;
    }
    const v = prep.view();
    paintPrep(line, v, prepAside(v, last()));
    const g = last() ? gateNow() : OPEN;
    fnote.textContent = g.note; fnote.hidden = !g.note; fnote.dataset.kind = g.kind;
    next.disabled = !g.enabled;
    if (g.enabled) next.removeAttribute('aria-describedby'); else next.setAttribute('aria-describedby', fnId);
  };
  //  한도가 지나면 막지 않는다 — 그 순간 한 번 다시 그린다(준비 알림이 더 오지 않아도 단추가 열리게).
  const lateT = o.line ? null : setTimeout(paintPrepNow, PREP_GATE_MAX_MS + 50);
  const offPrep = o.line ? o.line.subscribe(paintPrepNow) : prep.subscribe(paintPrepNow);
  const finishLabel = o.finishLabel || '연결 시작하기';

  const play = (n: HTMLElement): void => { n.classList.remove('sg-play'); void n.offsetWidth; n.classList.add('sg-play'); };
  const showScene = (id: string): void => {
    root.querySelectorAll<HTMLElement>('.sg-scene').forEach((s) => { s.hidden = s.dataset.sg !== id; s.classList.remove('sg-play'); });
    const s = q(id); if (s) play(s);
  };
  const render = (): void => {
    const S = IT_STEPS[step];
    if (eyebrow) { eyebrow.textContent = S.eyebrow || ''; eyebrow.hidden = !S.eyebrow; }
    title.textContent = S.title;
    lead.innerHTML = S.lead;   // 시안의 고정 문장(<br> · <strong> 만) — 사람이 넣은 글이 아니다
    if (note) { note.textContent = S.note || ''; note.hidden = !S.note; }
    showScene(S.scene);
    prev.style.visibility = step === 0 ? 'hidden' : 'visible';
    next.textContent = last() ? finishLabel : '다음';
    dots.innerHTML = IT_STEPS.map((_, i) => `<button type="button" role="tab" aria-label="${i + 1}단계" aria-selected="${i === step}" ${i === step ? 'aria-current="step"' : ''} data-i="${i}"></button>`).join('');
    paintPrepNow();
  };
  const go = (i: number): void => { if (i < 0 || i >= IT_STEPS.length) return; step = i; savedStep = i; saveStep(i); render(); title.focus({ preventScroll: true }); };

  const stopSound = wireSound(root);
  const onKey = (e: KeyboardEvent): void => {
    if ((e.target as HTMLElement | null)?.closest?.('input, textarea, [contenteditable="true"]')) return;
    if (e.key === 'ArrowRight') go(step + 1);
    if (e.key === 'ArrowLeft') go(step - 1);
  };
  /** 걷는다 — 표식(intro_seen)과 뒷일(onDone · 구석 줄)은 부르는 쪽(finish)이 정한다. */
  const teardown = (): void => {
    document.removeEventListener('keydown', onKey);
    if (lateT) clearTimeout(lateT);
    offPrep(); stopSound(); back.remove(); openNow = false; closeNow = null;
  };
  //  앱이 열렸다(웹의 앱 받기) — 표식 없이 걷고 지금 장을 곧바로 남긴다. 앱이 그 장부터 잇는다.
  closeNow = (): void => { saveStep(step, true); teardown(); prep.stop(); };
  const finish = (): void => {
    if (stepT) { clearTimeout(stepT); stepT = null; }
    void api('/api/ui/me/liv-profile', { method: 'POST', body: JSON.stringify({ intro_seen: true }) }).catch(() => { /* 다음 접속에 한 번 더 볼 뿐이다 */ });
    //  진행과 실패는 카드 안에서 이미 보였다 — 구석 줄을 남기지 않는다(#6173 «이게 우하단에 같이 떠 있는데 이게 맞나»).
    //   너무 오래 걸려 단추를 열어 준 판(late)만 — 준비가 아직 돈다는 것을 끝날 때까지 구석에 남긴다.
    teardown();
    if (gateNow().kind === 'late') keepPrepChip(prep); else prep.stop();
    o.onDone?.();
  };
  prev.addEventListener('click', () => go(step - 1));
  next.addEventListener('click', () => { if (!last()) go(step + 1); else if (gateNow().enabled) finish(); });
  dots.addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>('button[data-i]'); if (b) go(Number(b.dataset.i)); });
  q('replay')?.addEventListener('click', () => showScene(IT_STEPS[step].scene));
  document.addEventListener('keydown', onKey);
  document.body.appendChild(back);
  render();
  next.focus({ preventScroll: true });
  return true;
}

/** 떠 있는 카드를 표식 없이 걷는다(웹의 앱 받기 — 앱이 열렸다). 떠 있지 않으면 아무것도 하지 않는다. */
export function closeIntroTour(): void { closeNow?.(); }

/** 이 사람이 소개 카드를 아직 끝까지 넘기지 않았나 — 프로필을 못 읽으면 false(본 사람에게 또 뜨는 쪽이 더 나쁘다). 보던 장도 읽어 둔다. */
export async function introDueNow(): Promise<boolean> {
  try { const p = await api('/api/ui/me/liv-profile'); savedStep = introStepOf(p); return introDue(p); } catch (_) { return false; }
}

let checked = false;
/** 처음 설정(가져오기 페이지)이 선 뒤 한 번 — 이 사람이 아직 소개 카드를 끝까지 넘기지 않았으면 띄운다. 프로필을 못 읽으면 띄우지 않는다. */
export async function maybeOpenIntroTour(): Promise<void> {
  if (checked) return;
  checked = true;
  //  앱 안에서만 — 이 카드는 앱이 이 컴퓨터를 준비하는 몇 분을 채운다(브라우저엔 그 준비가 없다).
  if (!(window as unknown as { livelyDesktop?: unknown }).livelyDesktop) return;
  let p: unknown = null;
  try { p = await api('/api/ui/me/liv-profile'); } catch (_) { return; }
  //  이미 넘겼다(웹의 앱 받기에서 본 사람이 대부분이다) — 카드는 다시 띄우지 않고, 앱의 준비만 구석 줄로 보인다(시작하면).
  if (!introDue(p)) { keepPrepChip(watchPrep(), { waitRun: true }); return; }
  if (!/^#\/welcome(?:[/?]|$)/.test(location.hash)) return;   // 읽는 사이 다른 곳으로 갔다
  openIntroTour({ startAt: introStepOf(p) });   // 웹의 앱 받기에서 보던 장부터(#6152)
}
