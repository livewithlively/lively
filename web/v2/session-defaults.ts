// v2/session-defaults.ts — 컴포저 [⚙] 「새 세션 기본값」 창(#3778 안 C, 원준 2026-09-09).
//
//  홈·프로젝트의 [시키기]로 여는 **모든** 새 세션에 적용되는 값 셋을 한 창에서 고친다 — 라이블리 모드 ·
//  실행 승인 · 기록 범위. 자주 안 바꾸는 값이라 줄에서 빼고(줄엔 실행 컴퓨터·AI·모델·추론강도가 선다), «이번 세션만 다르게»는
//  두지 않는다 — 머릿속 모델을 «⚙ 는 설정, 줄은 지금 값» 하나로 유지하기 위해서다. 하나만 다르게 열려면 클래식 「새 AI 세션」 폼.
//  ⚠ 실행 컴퓨터는 1·2판에 이 창에 있다가 줄로 돌아갔다(원준 2026-09-19 «자주 바꾸는데 매번 들어가기 귀찮다» — run-picker.ts 머리말).
//
//  ── 2판(원준 2026-09-09 «모달 안 디자인이 엉망») ──
//  · 항목마다 제목 옆 (?) — 누르면 그 자리에 설명이 펼쳐진다. 비개발자가 읽는 말로, 비유 없이 무엇이 어떻게 되는지만 적는다.
//  · 선택지가 두셋인 축(모드·승인)은 드롭다운 대신 **나란한 단추**(무엇을 고를 수 있는지가 안 눌러도 보인다).
//  · confirmDialog 를 쓰지 않고 같은 겉모습(ov-back/ov-box)으로 직접 만든다 — 폭·머리·발 구성이 확인 창과 다르다.
import { el, visAxisOn } from '../core.js';
import { APPROVE_OPTS, MODE_OPTS, WRITE_VIS_OPTS, saveSessionDefaults, sessionDefaults, type ApproveMode, type LivelyMode, type SessionDefaults } from './run-prefs.js';

/** 툴팁·요약용 한 줄 — «일반 · 확인 후 실행 · 기록 자동». 실행 컴퓨터는 줄의 칸이 이미 보여 주므로 넣지 않는다. */
export function defaultsSummary(d: SessionDefaults): string {
  const mode = (MODE_OPTS.find((m) => m.key === d.mode) || MODE_OPTS[0]).lbl;
  const parts = [mode, (APPROVE_OPTS.find((o) => o.v === d.approve) || APPROVE_OPTS[1]).t];
  if (d.mode === 'normal' && visAxisOn('session_cap')) parts.push('기록 ' + ((WRITE_VIS_OPTS.find((o) => o.v === d.writeVis) || WRITE_VIS_OPTS[0]).t));
  return parts.join(' · ');
}

// (?) 설명 — 쉬운 말, 비유 없이. 각 문단은 «무엇을 정하나 → 선택지마다 무슨 일이 생기나 → 언제 무엇을 고르나» 순서.
//  ⚠ 이 문구는 **코드에서 확인한 것만** 적는다(원준 2026-09-10 «제대로 검증해서 다시 달아»). 1판은 클래식 폼의
//   문구를 옮겨 적었는데, 기록 범위는 그 문구가 실제 동작과 달랐다 — «그 팀만 봅니다» 라고 적어 두고 실제로는
//   보는 사람이 아니라 **기록할 수 있는 곳**을 제한하고 있었다(테스트 defaults-help.test.ts 가 이 어긋남을 잠근다).
//   근거 좌표 — mode: capabilities/index.ts registerMcpCapabilities(인코그니토는 즉시 return, 읽기전용은 쓰기 툴 미등록) ·
//   approve: terminal/sessions.ts 가 자동 승인이면 harness.autoApproveFlag, 오토모드(@auto_mode=1)면 autoModeArgv,
//    확인 후 실행(@auto_mode=0)이면 askModeArgv 를 argv 에 넣는다(#5321 — 세 칸 모두 argv 로 말해 기기 설정이 이기지 못한다) ·
//   vis: capabilities/activity.ts 가 유일한 강제 지점(작업 기록을 프로젝트에 붙일 때만).
const HELP = {
  mode: [
    '이 세션의 AI 가 라이블리에 쌓인 회사 자료(지식·프로젝트·작업 기록)를 쓸 수 있는지 정해요.',
    '「일반」은 읽기와 쓰기가 모두 됩니다. 「읽기전용」은 읽기만 되고, 라이블리에 무언가를 저장하는 기능이 그 세션에서 아예 사라져요 — AI 는 그런 기능이 있는 줄도 모릅니다. 「인코그니토」는 라이블리 기능이 하나도 연결되지 않아, 회사 자료를 읽지도 쓰지도 못해요.',
    '보통은 「일반」입니다. 회사에 남기면 안 되는 내용을 다룰 때 「읽기전용」, 라이블리와 완전히 분리해 AI 만 쓰고 싶을 때 「인코그니토」를 고르세요.',
  ],
  approve: [
    'AI 가 파일을 고치거나 명령을 실행하기 전에 나에게 물어볼지 정해요. 고른 값은 Claude·Codex 어느 AI 로 열어도 똑같이 적용돼요.',
    '「확인 후 실행」은 실행할 때마다 먼저 물어보고, 내가 허락해야 진행해요. 「오토모드」는 AI 가 스스로 검토해서 진행하고, 위험해 보이는 일만 막아요 — 나에게는 묻지 않아요. 「자동 승인」은 검토 없이 전부 바로 실행해요.',
    '보통은 「오토모드」를 권해요. 자동 승인은 가장 빠르지만 잘못된 명령도 그대로 실행돼요. 여러 사람이 함께 쓰는 폴더에서 하나하나 보고 싶다면 「확인 후 실행」을 고르세요.',
  ],
  vis: [
    'AI 가 내 확인 없이 남기는 작업 기록을, 어떤 프로젝트에까지 붙일 수 있는지 정해요.',
    '「제한 없음」이면 어느 프로젝트에나 기록해요. 「공개 프로젝트 제외」로 두면, 회사 누구나 볼 수 있는 프로젝트에 기록하려 할 때 막히고 오류가 납니다 — 볼 사람을 지정해 둔 프로젝트에만 기록할 수 있어요. 「자동」은 세션이 열린 폴더를 보고 둘 중 하나로 정해요.',
    '이 설정은 작업 기록에만 적용돼요. AI 가 저장하는 지식은 이 설정을 따르지 않습니다. 그리고 「공개 프로젝트 제외」와 그 아래 항목은 지금 동작이 같아요.',
    '읽기전용·인코그니토에서는 기록을 남기지 않으니 이 항목은 고를 수 없어요.',
  ],
};

interface SegOpt { v: string; t: string; d?: string }
/**
 * 고르는 줄 — role=radiogroup. 둘·셋 중 하나를 고르는 축에 쓴다(안 눌러도 선택지가 다 보인다).
 *  2판(원준 2026-09-10 «가독성 영 엉망») — 가로 나란히에서 **세로 목록**으로. 창 안쪽이 490px 인데 셋을 나란히
 *  두면 한 칸이 158px 라 «라이블리를 읽고 씀» 같은 짧은 부제도 두 줄로 접혔다. 세로로 두면 한 줄에 다 들어가고,
 *  줄마다 점(●)이 있어 «지금 무엇이 골라져 있나» 가 색이 아니라 모양으로도 읽힌다.
 *  ↑↓ 로도 옮긴다(←→ 는 가로 시절 습관이라 함께 받는다).
 */
function segmented(label: string, opts: SegOpt[], value: string, onChange: (v: string) => void): { el: HTMLElement; set(v: string): void; disable(on: boolean): void } {
  let cur = value;
  const btns: HTMLButtonElement[] = [];
  const root = el('div', { class: 'v2-seg', role: 'radiogroup', 'aria-label': label });
  const paint = (): void => { for (const b of btns) { const on = b.dataset.v === cur; b.setAttribute('aria-checked', on ? 'true' : 'false'); b.tabIndex = on ? 0 : -1; } };
  for (const o of opts) {
    const b = el('button', { class: 'v2-seg-b', type: 'button', role: 'radio', 'data-v': o.v },
      el('span', { class: 'dot', 'aria-hidden': 'true' }),
      el('span', { class: 'tx' },
        el('span', { class: 't', text: o.t }),
        o.d ? el('span', { class: 'd', text: o.d }) : null)) as HTMLButtonElement;
    b.addEventListener('click', () => { if (b.disabled) return; cur = o.v; paint(); onChange(cur); });
    b.addEventListener('keydown', (e: KeyboardEvent) => {
      const fwd = e.key === 'ArrowDown' || e.key === 'ArrowRight';
      const back = e.key === 'ArrowUp' || e.key === 'ArrowLeft';
      if (!fwd && !back) return;
      e.preventDefault();
      const i = btns.indexOf(b); const j = (i + (fwd ? 1 : -1) + btns.length) % btns.length;
      btns[j].click(); btns[j].focus();
    });
    btns.push(b); root.append(b);
  }
  paint();
  return { el: root, set(v) { cur = v; paint(); }, disable(on) { for (const b of btns) b.disabled = on; } };
}

/** 항목 하나 — 제목 + (?) + (펼쳐지는 설명) + 컨트롤 + 아래 힌트. */
function field(title: string, help: string[], control: HTMLElement, hint?: HTMLElement | null): HTMLElement {
  const tip = el('div', { class: 'v2-def-tip', hidden: true, role: 'note' }, ...help.map((p) => el('p', { text: p })));
  const q = el('button', { class: 'v2-def-q', type: 'button', 'aria-expanded': 'false', 'aria-label': title + ' 설명', title: '이게 뭔가요?', text: '?' }) as HTMLButtonElement;
  q.addEventListener('click', () => { const open = tip.hidden; tip.hidden = !open; q.setAttribute('aria-expanded', open ? 'true' : 'false'); });
  return el('div', { class: 'v2-def-f' },
    el('div', { class: 'v2-def-t' }, el('span', { class: 'k', text: title }), q),
    tip, control, hint || null);
}

/**
 * 창을 열고, 저장했으면 true.
 *  caps = 지금 고른 AI 가 세 승인 방식을 argv 로 말할 수 있나(#5321). 못 하는 칸을 고르면 그 사실을 힌트로 적는다.
 */
export interface ApproveCaps { hasAutoApprove: boolean; hasAutoMode: boolean; hasAskMode: boolean }
export function openSessionDefaults(opts: { caps: ApproveCaps }): Promise<boolean> {
  return new Promise((resolve) => {
    const d = sessionDefaults();
    let done = false;
    const finish = (v: boolean): void => { if (done) return; done = true; back.remove(); document.removeEventListener('keydown', onKey); resolve(v); };

    // ── 라이블리 모드 ──
    let mode: LivelyMode = d.mode;
    const modeSeg = segmented('라이블리 모드', MODE_OPTS.map((m) => ({ v: m.key, t: m.lbl, d: m.sub })), mode, (v) => { mode = v as LivelyMode; syncVis(); });

    // ── 실행 승인 ── (#5321 세 칸 — run-prefs.ts APPROVE_OPTS)
    let approve: ApproveMode = d.approve;
    const okHint = el('div', { class: 'v2-def-hint' });
    const syncOk = (): void => {
      const a = opts.caps;
      //  고른 칸을 지금 AI 가 argv 로 말하지 못하면 사실대로 적는다(칸은 잠그지 않는다 — 기본값은 AI 를 바꿔도 남는 설정이다).
      const unsupported = approve === 'bypass' ? !a.hasAutoApprove : approve === 'auto' ? !a.hasAutoMode : !a.hasAskMode;
      okHint.textContent = unsupported
        ? '선택한 AI에서는 이 승인 방식을 쓸 수 없어요. 새 세션에는 해당 AI의 기본 승인 방식을 적용해요.'
        : approve === 'bypass' ? '자동 승인은 빠르지만 실수도 그대로 실행돼요. 보통은 「오토모드」를 권해요.'
          : approve === 'auto' ? '나에게 묻지 않고 진행해요. 위험해 보이는 명령은 AI 가 스스로 막아요.'
            : '명령마다 허락을 구해요. 오래 걸리는 일에는 자리를 지켜야 해요.';
    };
    const okSeg = segmented('실행 승인', APPROVE_OPTS.map((o) => ({ v: o.v, t: o.t, d: o.d })), approve, (v) => { approve = v as ApproveMode; syncOk(); });
    syncOk();

    // ── 기록 범위 ──
    const visSel = el('select', { class: 'term-input v2-def-sel', 'aria-label': '기록 범위' }) as HTMLSelectElement;
    visSel.replaceChildren(...WRITE_VIS_OPTS.map((o) => el('option', { value: o.v }, o.t + ' — ' + o.d)));
    visSel.value = d.writeVis;
    const visHint = el('div', { class: 'v2-def-hint' });
    const syncVis = (): void => {
      const locked = mode !== 'normal';
      visSel.disabled = locked;
      visHint.textContent = locked ? '읽기전용·인코그니토에서는 기록을 남기지 않아 고를 수 없어요.' : 'AI 가 내 확인 없이 남기는 작업 기록에만 적용돼요.';
    };
    syncVis();

    const cancel = el('button', { class: 'btn btn-ghost', type: 'button', text: '취소', onclick: () => finish(false) }) as HTMLButtonElement;
    const save = el('button', { class: 'btn btn-primary', type: 'button', text: '저장', onclick: () => {
      saveSessionDefaults({ mode, approve, writeVis: visSel.value });
      finish(true);
    } }) as HTMLButtonElement;
    const close = el('button', { class: 'v2-def-x', type: 'button', 'aria-label': '닫기', text: '✕', onclick: () => finish(false) });

    const box = el('div', { class: 'ov-box v2-def-box', role: 'dialog', 'aria-modal': 'true', 'aria-label': '새 세션 기본값' },
      el('div', { class: 'ov-head' }, el('h3', { text: '새 세션 기본값' }), close),
      el('div', { class: 'v2-def-body' },
        el('p', { class: 'v2-def-lead', text: '새 세션에 기본으로 적용할 실행 방식을 정해요.' }),
        field('라이블리 모드', HELP.mode, modeSeg.el),
        field('실행 승인', HELP.approve, okSeg.el, okHint),
        visAxisOn('session_cap') ? field('작업 기록 범위', HELP.vis, visSel, visHint) : null),
      el('div', { class: 'v2-def-acts' }, cancel, save));
    const back = el('div', { class: 'ov-back ov-confirm-back' }, box);
    back.addEventListener('click', (e) => { if (e.target === back) finish(false); });
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') finish(false);
      // 엔터는 '포커스된 저장 단추'만 누른다 — 기본 포커스는 취소라 무심코 엔터를 쳐도 값이 바뀌지 않는다(confirmDialog 와 같은 규약).
      if (ev.key === 'Enter' && document.activeElement === save) save.click();
    };
    document.addEventListener('keydown', onKey);
    document.body.append(back);
    cancel.focus();
  });
}
