// ui-primitives.ts — 앱 전역 UI 프리미티브(#1313 R27). admin.ts(관리탭)·learn.ts(사용 가이드)에
//  홈스테드돼 있던 셸 조각들을 **verbatim 으로** 꺼내 한 곳에 모았다. 도메인 로직 0, 의존은 lib/ 뿐.
//  왜: 이 조각들은 관리·가이드 화면의 것이 아니라 **앱 전역의 것**인데 두 페이지 파일이 소유하고 있어서
//   29개 파일이 페이지 모듈을 역방향으로 import 했고, admin↔learn 상호 import(순환)까지 만들었다.
//  계약: admin.ts·learn.ts 가 이 심볼들을 **그대로 재수출**한다 — 기존 호출부의 import 문은 무변경.
import { el } from './lib/dom.js';
import { closeOverlay, openOverlay } from './lib/overlay.js';

// ── 필드(라벨 + 컨트롤) ──
export function field(label, control) {
  return el('div', { class: 'field' }, el('label', { class: 'field-label', text: label }), control);
}
// 필드 라벨 바로 옆에 '이게 뭐예요?' 트리거를 붙이는 변형(필드 단위 설명용).
export function fieldWithHelp(label, control, m) {
  return el('div', { class: 'field' },
    el('div', { class: 'field-label-row' }, el('label', { class: 'field-label', text: label })),
    control);
}

// 클립보드 복사는 lib/clipboard.ts 로 내렸다(#6759 — 앱 화면이 core 없이 쓴다). 옛 경로로 가져가던 곳을 위해 그대로 재수출한다.
export { copyButton, copyText } from './lib/clipboard.js';

// ── 모달 오버레이 ──
//  구 admin.overlay() 와 구 learn.overlayBox() 는 **닫기 버튼 class 하나만** 다른 같은 셸이었다
//  (마크업·ESC/배경클릭 닫기·document.body 부착·반환값 전부 동일). 그래서 셸을 하나로 합치고
//  두 이름을 얇은 래퍼로 남긴다 — 버튼 생김새 차이는 호출부에 보이는 사실이라 이름으로 보존한다.
function overlayShell(title, content: any[], closeClass: string) {
  const close = el('button', { class: closeClass, text: '닫기' });
  const box = el('div', { class: 'ov-box' }, el('div', { class: 'ov-head' }, el('h3', { text: title }), close), ...content);
  const back = el('div', { class: 'ov-back' }, box);
  close.addEventListener('click', () => closeOverlay(back));
  back.addEventListener('click', (e) => { if (e.target === back) closeOverlay(back); });
  document.addEventListener('keydown', function esc(ev) { if (ev.key === 'Escape') { closeOverlay(back); document.removeEventListener('keydown', esc); } });
  openOverlay(back);
  document.body.append(back);
  return back;
}
// 닫기 = 버튼 스타일(관리·터미널·대시보드 계열 모달).
export function overlay(title, ...content) {
  return overlayShell(title, content, 'btn btn-ghost btn-sm');
}
// 닫기 = 텍스트 링크(가이드·지식·프로젝트 계열 모달).
export function overlayBox(title, ...content) {
  return overlayShell(title, content, 'btn-text');
}

// 라이블리 확인 다이얼로그 — 브라우저 confirm() 대체(#1062). 파괴적 동작(종료·삭제) 확인은 전부 이걸 쓴다.
//  왜: 브라우저 기본 confirm 은 디자인시스템 밖이고(OS 팝업), 줄바꿈·강조·위험도 표현이 안 되며,
//   포커스가 확인 버튼에 잡혀 엔터 연타로 실수하기 쉽다. 여기선 기본 포커스를 '취소'에 둔다.
//  반환: Promise<boolean> — 확인=true, 취소·Esc·바깥클릭=false. 호출부는 `if (!await confirmDialog(...)) return;`.
//  extra: 안내문 아래에 붙는 임의 노드(세션 종료창의 「📜 세션 기록 열어보기」 링크처럼, **말로 하는 약속을
//   그 자리에서 확인시켜 주는** 것). 확인창을 닫지 않는 컨트롤만 넣을 것 — 닫아야 하면 호출부가 직접 만든다.
export function confirmDialog(opts: {
  title: string; message?: string; lines?: string[]; note?: string; extra?: any;
  confirmText?: string; cancelText?: string; danger?: boolean;
  /** Prefer continuing the task when the alternative ends an unfinished flow. */
  primary?: 'confirm' | 'cancel';
  /** extra 에서 먼저 골라야 할 것이 있을 때 — 받은 함수에 false 를 주면 확인 단추를 막고 true 를 주면 푼다(#7109). */
  hold?: (ready: (ok: boolean) => void) => void;
  /** 이 창에만 줄 class. */
  cls?: string;
}): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    //  닫으면 초점은 부른 자리로 돌아간다(안 그러면 body 로 떨어져 Tab 이 화면 맨 앞부터 다시 돈다 — 프로필 창은 이미 이렇게 한다, me-modal.ts).
    const opener = document.activeElement as HTMLElement | null;
    const finish = (v: boolean) => {
      if (done) return; done = true;
      closeOverlay(back); document.removeEventListener('keydown', onKey);
      if (opener && document.contains(opener)) opener.focus();
      resolve(v);   // 답은 닫는 그 순간에 돌려준다 — 나가는 190ms 를 기다리지 않는다
    };
    const body = el('div', { class: 'ov-confirm-body' });
    if (opts.message) body.append(el('p', { class: 'ov-confirm-msg', say: opts.message }));
    for (const l of opts.lines || []) body.append(el('p', { class: 'ov-confirm-line', say: l }));
    if (opts.note) body.append(el('p', { class: 'ov-confirm-note', say: opts.note }));
    if (opts.extra) body.append(el('div', { class: 'ov-confirm-extra' }, opts.extra));
    const cancelPrimary = opts.primary === 'cancel';
    const cancel = el('button', { class: 'btn ' + (cancelPrimary ? 'btn-primary' : 'btn-ghost'), type: 'button', text: opts.cancelText || '취소', onclick: () => finish(false) });
    const ok = el('button', { class: 'btn ' + (opts.danger ? 'btn-danger' : cancelPrimary ? 'btn-ghost' : 'btn-primary'), type: 'button', text: opts.confirmText || '확인', onclick: () => finish(true) });
    opts.hold?.((v) => { (ok as HTMLButtonElement).disabled = !v; });
    const box = el('div', { class: 'ov-box ov-confirm' + (opts.danger ? ' danger' : '') + (opts.cls ? ' ' + opts.cls : ''), 'data-primary': opts.primary || 'confirm' },
      el('div', { class: 'ov-head' }, el('h3', { text: opts.title })),
      body, el('div', { class: 'ov-confirm-acts' }, cancel, ok));
    const back = el('div', { class: 'ov-back ov-confirm-back' }, box);
    back.addEventListener('click', (e) => { if (e.target === back) finish(false); });
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') finish(false);
      // 엔터는 '포커스된 버튼'을 누른다 — 기본 포커스가 취소라, 무심코 엔터를 쳐도 파괴적 동작이 안 일어난다.
      if (ev.key === 'Enter' && document.activeElement === ok) finish(true);
    };
    document.addEventListener('keydown', onKey);
    openOverlay(back);
    document.body.append(back);
    cancel.focus();   // 붙인 그 틱에 초점 — 전환이 끝나기를 기다리지 않는다
  });
}

/** 이름 하나를 받는 창 — 브라우저 prompt() 대신 쓴다(#6565). 확인 = 다듬은 글(빈 글이면 닫히지 않는다), 취소 · Esc · 바깥 누르기 = null. */
export function promptDialog(opts: { title: string; value?: string; label?: string; confirmText?: string; maxLength?: number }): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    const opener = document.activeElement as HTMLElement | null;
    const finish = (v: string | null) => {
      if (done) return; done = true;
      closeOverlay(back); document.removeEventListener('keydown', onKey, true);
      if (opener && document.contains(opener)) opener.focus();
      resolve(v);
    };
    const input = el('input', { class: 'ov-prompt-in', type: 'text', value: opts.value || '', maxlength: String(opts.maxLength || 200), 'aria-label': opts.label || opts.title,
      autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false', 'data-1p-ignore': 'true', 'data-lpignore': 'true', 'data-bwignore': 'true' }) as HTMLInputElement;
    const send = () => { const v = input.value.trim(); if (v) finish(v); else input.focus(); };
    const box = el('div', { class: 'ov-box ov-confirm', role: 'dialog', 'aria-modal': 'true', 'aria-label': opts.title },
      el('div', { class: 'ov-head' }, el('h3', { text: opts.title })),
      el('div', { class: 'ov-confirm-body' }, input),
      el('div', { class: 'ov-confirm-acts' },
        el('button', { class: 'btn btn-ghost', type: 'button', text: '취소', onclick: () => finish(null) }),
        el('button', { class: 'btn btn-primary', type: 'button', text: opts.confirmText || '저장', onclick: send })));
    const back = el('div', { class: 'ov-back ov-confirm-back' }, box);
    back.addEventListener('click', (e) => { if (e.target === back) finish(null); });
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(null); }
      else if (ev.key === 'Enter' && !ev.isComposing && ev.keyCode !== 229 && document.activeElement === input) { ev.preventDefault(); ev.stopPropagation(); send(); }
    };
    document.addEventListener('keydown', onKey, true);
    openOverlay(back);
    document.body.append(back);
    input.focus(); input.select();
  });
}

// ── 로딩 스켈레톤 ──
export function skeleton(caption) {
  return el('div', {}, el('p', { class: 'loading-caption', text: caption + '…' }),
    el('div', { class: 'skel-stack' }, el('div', { class: 'skel' }), el('div', { class: 'skel' }), el('div', { class: 'skel' })));
}
export function skeletonRows(n) {
  const box = el('div', {});
  for (let i = 0; i < n; i++) box.append(el('div', { class: 'row' }, el('div', { class: 'skel', style: 'min-height:18px;border:none;background:var(--bg-tint)' })));
  return box;
}
