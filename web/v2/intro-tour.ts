// v2/intro-tour.ts — 처음 설정의 소개 카드(#6066, 원준 2026-12-10~11).
//
//  ── 무엇을 ──────────────────────────────────────────────────────────────────
//   처음 설정(가져오기 페이지, #/welcome)에 처음 들어온 사람에게 «라이블리가 무엇이고 왜 앱을 연결하고 파일을 올리나» 를 7장으로 보인다.
//   마지막 장의 [연결 시작하기] 를 누르면 카드가 걷히고 그 뒤의 가져오기 페이지가 그대로 이어진다. 끝까지 넘기면 서버에 표식을
//   남겨(liv_profile.intro_seen_at) 어느 브라우저 · 앱에서도 다시 자동으로 뜨지 않는다.
//
//  ── 앱 안에서는 «이 컴퓨터 준비» 와 겹친다 ──────────────────────────────────────
//   앱을 처음 켜 워크스페이스에 들어오면 앱이 뒤에서 이 컴퓨터를 준비한다(라이블리 명령어 · 작업 폴더 · 웹에서 이 컴퓨터 쓰기 —
//   desktop/main/auto-tool.mjs). 수백 MB 를 받는 몇 분짜리 일이라, 그 시간을 이 카드가 채운다. 카드 아래에 진행을 한 줄로 보이고,
//   다 넘겼는데 아직 준비 중이면 같은 줄이 화면 오른쪽 아래에 남아 끝날 때까지 보인다(판정은 lib/intro-tour-rules.ts).
//
//  그림 · 글 · 움직임은 시안(intro-tour-markup.ts · 58-intro-tour.css — 생성물)이고, 여기는 넘기기 · 소리 · 준비 줄을 잇는다.
import { api } from '../core.js';
import { IT_CARD, IT_SPRITE, IT_STEPS } from './intro-tour-markup.js';
import { finishNote, introDue, prepText, prepView, readPrepProgress, type PrepView, type RowStatus } from '../lib/intro-tour-rules.js';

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

function paintPrep(node: HTMLElement, v: PrepView): void {
  node.hidden = v.kind === 'none';
  node.dataset.kind = v.kind;
  const t = node.querySelector<HTMLElement>('.it-prep-t');
  if (t) t.textContent = prepText(v);
}
const prepNode = (cls: string): HTMLElement => {
  const n = document.createElement('div');
  n.className = cls; n.hidden = true; n.setAttribute('role', 'status'); n.setAttribute('aria-live', 'polite');
  n.innerHTML = '<span class="it-prep-i" aria-hidden="true"></span><span class="it-prep-t"></span>';
  return n;
};

/** 카드를 다 넘긴 뒤에도 준비가 돌면 — 화면 오른쪽 아래에 같은 줄을 남긴다. 끝나면 잠깐 보이고 걷힌다. 실패면 사람이 닫는다. */
function keepPrepChip(prep: Prep): void {
  const chip = prepNode('it-chip');
  const x = document.createElement('button');
  x.type = 'button'; x.className = 'it-chip-x'; x.setAttribute('aria-label', '닫기'); x.textContent = '×';
  chip.appendChild(x);
  document.body.appendChild(chip);
  let doneT: ReturnType<typeof setTimeout> | null = null;
  const end = (): void => { if (doneT) clearTimeout(doneT); off(); prep.stop(); chip.remove(); };
  x.addEventListener('click', end);
  const paint = (): void => {
    const v = prep.view();
    paintPrep(chip, v);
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
    if (c.contains('nx-a-drop')) return 'drop';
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

let openNow = false;
/**
 * 소개 카드를 모달로 연다 — 처음 설정에서 한 번. 닫기(✕ · Esc · 바깥)는 없다 — 점으로 건너뛸 수 있고, 마지막 장의 [연결 시작하기] 로 닫힌다.
 *  onDone 은 카드가 걷힌 뒤에 부른다.
 */
export function openIntroTour(o: { onDone?: () => void } = {}): void {
  if (openNow) return;
  openNow = true;
  ensureSprite();
  const prep = watchPrep();
  const back = document.createElement('div');
  back.className = 'sg-back it-back';
  const root = document.createElement('div');
  root.className = 'sg-root it-tour';
  root.innerHTML = IT_CARD;
  back.appendChild(root);
  const q = <T extends HTMLElement = HTMLElement>(k: string): T | null => root.querySelector<T>(`[data-sg="${k}"]`);
  const card = q('card'), title = q('title'), lead = q('lead'), note = q('note'), eyebrow = q('eyebrow');
  const prev = q<HTMLButtonElement>('prev'), next = q<HTMLButtonElement>('next'), dots = q('dots');
  if (!card || !title || !lead || !prev || !next || !dots) { openNow = false; prep.stop(); return; }   // 시안의 뼈대가 바뀌었다 — 그리지 않는다(처음 설정은 그대로 쓸 수 있다)
  const titleId = 'it-title-' + Math.random().toString(36).slice(2, 8);
  title.id = titleId; card.setAttribute('aria-labelledby', titleId);

  //  준비 줄 — 단추 줄 바로 위. 마지막 장에서는 연결이 준비 뒤에 이어진다는 말을 단추 줄 아래에 붙인다.
  const line = prepNode('it-prep');
  const fnote = document.createElement('p');
  fnote.className = 'it-fnote'; fnote.hidden = true;
  const actions = root.querySelector('.sg-actions');
  actions?.before(line);
  actions?.after(fnote);

  let step = 0;
  const last = (): boolean => step === IT_STEPS.length - 1;
  const paintPrepNow = (): void => {
    const v = prep.view();
    paintPrep(line, v);
    const fn = last() ? finishNote(v) : '';
    fnote.textContent = fn; fnote.hidden = !fn;
  };
  const offPrep = prep.subscribe(paintPrepNow);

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
    next.textContent = last() ? '연결 시작하기' : '다음';
    dots.innerHTML = IT_STEPS.map((_, i) => `<button type="button" role="tab" aria-label="${i + 1}단계" aria-selected="${i === step}" ${i === step ? 'aria-current="step"' : ''} data-i="${i}"></button>`).join('');
    paintPrepNow();
  };
  const go = (i: number): void => { if (i < 0 || i >= IT_STEPS.length) return; step = i; render(); title.focus({ preventScroll: true }); };

  const stopSound = wireSound(root);
  const onKey = (e: KeyboardEvent): void => {
    if ((e.target as HTMLElement | null)?.closest?.('input, textarea, [contenteditable="true"]')) return;
    if (e.key === 'ArrowRight') go(step + 1);
    if (e.key === 'ArrowLeft') go(step - 1);
  };
  const finish = (): void => {
    void api('/api/ui/me/liv-profile', { method: 'POST', body: JSON.stringify({ intro_seen: true }) }).catch(() => { /* 다음 접속에 한 번 더 볼 뿐이다 */ });
    document.removeEventListener('keydown', onKey);
    offPrep(); stopSound(); back.remove(); openNow = false;
    //  준비가 아직 돌거나 실패했다 — 줄을 구석에 남긴다(돌면 끝까지, 실패면 사람이 닫을 때까지). 아니면 듣기를 놓는다.
    const k = prep.view().kind;
    if (k === 'run' || k === 'fail') keepPrepChip(prep); else prep.stop();
    o.onDone?.();
  };
  prev.addEventListener('click', () => go(step - 1));
  next.addEventListener('click', () => { if (last()) finish(); else go(step + 1); });
  dots.addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest<HTMLElement>('button[data-i]'); if (b) go(Number(b.dataset.i)); });
  q('replay')?.addEventListener('click', () => showScene(IT_STEPS[step].scene));
  document.addEventListener('keydown', onKey);
  document.body.appendChild(back);
  render();
  next.focus({ preventScroll: true });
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
  if (!introDue(p)) return;
  if (!/^#\/welcome(?:[/?]|$)/.test(location.hash)) return;   // 읽는 사이 다른 곳으로 갔다
  openIntroTour();
}
