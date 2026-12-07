// lib/hold-run.ts — 꾹 누르기 단추(Emil 레퍼런스 안 11). 확인창을 **대신**하는 것이지 더하는 것이 아니다.
//
//  어디에 쓰나 — 셋을 다 채울 때만:
//   ① 되돌릴 수 없다        (되돌릴 수 있으면 묻지도 붙잡지도 않는다 — 바로 하고, 되돌리는 길을 말한다)
//   ② 하나다 · 고를 것이 없다 (여럿이거나 함께 지울 것을 고르면 읽고 정할 자리가 필요하다 → 확인창)
//   ③ 잃는 것이 한 문장이다   (그 문장은 단추의 title 과 줄의 칩이 말한다)
//  빈도 — 한 번에 2초가 든다. 연달아 여럿을 지우는 길은 체크박스 + 선택 막대의 [완전 삭제](확인창 한 번)다.
//
//  접근성 — 누르는 과정 없이 온 click(화면 읽기 도구 · 음성 제어 · 스위치)과 움직임 줄이기는 ask(확인창)로 간다.
//   꾹 누를 수 없는 사람에게는 지금의 길이 그대로 남는다. 키보드는 Space · Enter 를 길게(같은 2초) — 떼거나 Esc 면 취소.
import { el } from './dom.js';

const reduced = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** 꾹 누르기 단추를 만든다. run = 다 찼을 때 · ask = 꾹 누를 수 없을 때의 길(확인창을 거쳐 같은 일을 한다). */
export function holdButton(opts: { text: string; title: string; cls?: string; run: () => void; ask: () => void }): HTMLElement {
  const fill = el('span', { class: 'hold-fill', 'aria-hidden': 'true', text: opts.text }) as HTMLElement;
  const btn = el('button', { class: 'hold ' + (opts.cls || 'btn-text danger'), type: 'button', title: `2초 동안 누르고 있으면 ${opts.title}` },
    el('span', { class: 'hold-l', text: opts.text }), el('span', { class: 'hold-h', 'aria-hidden': 'true', text: '꾹 누르기' }), fill) as HTMLElement;
  let held = false, fired = false, pressed = false, hintT = 0;
  const start = (): void => {
    if (held || fired || reduced()) return;
    pressed = true; held = true; clearTimeout(hintT); btn.classList.remove('hint'); btn.classList.add('holding');
  };
  const stop = (): void => { if (!held) return; held = false; btn.classList.remove('holding'); };
  const hint = (): void => { btn.classList.add('hint'); clearTimeout(hintT); hintT = window.setTimeout(() => btn.classList.remove('hint'), 1400); };
  btn.addEventListener('pointerdown', (e) => { if (e.button === 0) start(); });
  for (const t of ['pointerup', 'pointerleave', 'pointercancel', 'blur']) btn.addEventListener(t, stop);
  btn.addEventListener('contextmenu', (e) => { if (held) e.preventDefault(); });   // 손가락으로 길게 누를 때 뜨는 메뉴
  //  움직임 줄이기면 키를 가로채지 않는다 — 브라우저 기본 동작대로 click 이 나가 확인창(ask)으로 간다.
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { stop(); return; }
    if ((e.key !== ' ' && e.key !== 'Enter') || reduced()) return;
    e.preventDefault(); if (!e.repeat) start();
  });
  btn.addEventListener('keyup', (e) => {
    if ((e.key !== ' ' && e.key !== 'Enter') || reduced()) return;
    e.preventDefault(); if (held) { stop(); hint(); } pressed = false;
  });
  //  다 찼다 = 채움의 전환이 끝났다. 타이머를 따로 두지 않는다 — 눈에 보이는 것과 실행 시점이 어긋나지 않게.
  fill.addEventListener('transitionend', (e) => {
    if (e.propertyName !== 'clip-path' || !held) return;   // 되돌아간 끝은 held 가 아니다
    held = false; fired = true; opts.run();
  });
  btn.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    if (fired) return;
    if (pressed) { pressed = false; hint(); return; }   // 짧게 눌렀다 뗐다 → 「꾹 누르기」 를 1.4초 보인다
    opts.ask();                                          // 누르는 과정이 없었다 → 확인창
  });
  return btn;
}
