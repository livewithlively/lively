// v2/welcome-card.ts — 홈의 «처음 설정 이어서 하기» 카드(#2171 · #6207).
//
//  왜 홈에 있나: 자동 진입은 하루까지만이다(first-run.ts). 그 뒤에는 끌고 가지 않는 대신 **길을 남긴다.**
//  카드는 설명하지 않는다(원준 2026-12-14 «멘트가 AI 밤티») — 제목 한 줄과 [가져오기] 처음 설정 띠의 세 걸음을
//  지금 상태 그대로 보여 주면 무엇이 남았는지가 읽힌다. 걸음의 셈은 띠와 같다(가져오기 앱에 묻는다 — setupSteps).
//  `?resume=1` 을 붙이는 이유는 main.ts 부팅부에 있다 — 주소에 남은 `#/welcome` 은 딥링크로 인정하지 않는데,
//  **사람이 스스로 누른 것**은 그 차단을 통과해야 한다.
import { el, sv, state, toast } from '../core.js';
import { confirmDialog } from '../ui-primitives.js';
import { askAppUi } from '../app-ui.js';
import { SETUP_OPTIONAL, SETUP_STEPS } from '../lib/connect-shared.js';

type Step = 'done' | 'cur' | '';
const CLOSE_COPY = {
  title: '이 안내를 다시 띄우지 않을까요?',
  lines: ['AI 연결, 파일 올리기, 앱 연결은 왼쪽 가져오기에서 언제든 할 수 있어요.'],
  ok: '다시 안 보기', cancel: '취소',
} as const;
/** 지난번에 읽은 걸음 — 홈은 자주 다시 그려진다. 이걸 먼저 칠하고 30초가 지났을 때만 새로 읽는다. */
let last: { who: string; at: number; steps: Step[] } | null = null;
const FRESH_MS = 30_000;

function paint(row: HTMLElement, steps: Step[] | null): void {
  row.replaceChildren(...SETUP_STEPS.map((label, i) => {
    const st: Step = steps?.[i] ?? '';
    const mark = el('i', { 'aria-hidden': 'true' },
      st === 'done' ? sv('svg', { viewBox: '0 0 16 16' }, sv('path', { d: 'm3.5 8.5 3 3 6-7' })) : String(i + 1));
    return el('span', { class: 'v2-resume-step', 'data-state': st, role: 'listitem', 'aria-label': st === 'done' ? `${label} 완료` : null }, mark, label,
      st !== 'done' && i > 0 ? el('em', { text: SETUP_OPTIONAL }) : null);
  }));
}

async function dismiss(close: HTMLButtonElement): Promise<void> {
  close.disabled = true;   // 두 번 눌러 창이 둘 뜨지 않게
  const ok = await confirmDialog({ title: CLOSE_COPY.title, lines: [...CLOSE_COPY.lines], confirmText: CLOSE_COPY.ok, cancelText: CLOSE_COPY.cancel });
  if (!ok) { close.disabled = false; return; }
  try {
    await askAppUi('finishSetup');
  } catch (_) {
    close.disabled = false;
    toast('저장하지 못했어요. 잠시 뒤 다시 눌러 주세요.', true);
    return;
  }
  //  창을 띄운 사이 홈이 다시 그려졌을 수 있다 — 지금 화면에 선 카드를 모두 걷는다.
  document.querySelectorAll('.v2-home-resume').forEach((n) => n.remove());
}

export function welcomeResumeRow(): HTMLElement | null {
  const me = state.me as { welcome_pending?: boolean; welcome_card_hidden?: boolean; userId?: unknown } | null | undefined;
  //  welcome_card_hidden — 확인 창이 없던 첫 [닫기] 가 남긴 표식. 지금은 쓰지 않지만, 그때 닫은 사람에게는 계속 안 보인다.
  if (!me || me.welcome_pending !== true || me.welcome_card_hidden === true) return null;
  const who = location.host + ':' + String(me.userId || '');
  const cached = last && last.who === who ? last : null;
  const steps = el('span', { class: 'v2-resume-steps', role: 'list' });
  paint(steps, cached?.steps ?? null);
  if (!cached || Date.now() - cached.at > FRESH_MS) {
    void askAppUi('setupSteps').then((s) => { if (!s) return; last = { who, at: Date.now(), steps: s }; paint(steps, s); }, () => { /* 앱을 받지 못했다. 걸음 표시 없이 둔다 */ });
  }
  //  [닫기] — 확인 창에서 한 번 더 누르면 처음 설정을 마친 것으로 남긴다. 그 뒤로는 이 카드가 다시 안 뜬다.
  const close = el('button', { class: 'v2-resume-close', type: 'button', text: '닫기' }) as HTMLButtonElement;
  const row = el('div', { class: 'v2-home-resume' },
    el('span', { class: 'v2-resume-mark', 'aria-hidden': 'true' }),
    el('span', { class: 'v2-resume-body' },
      el('b', { class: 'v2-resume-t', text: '처음 설정이 끝나지 않았어요' }),
      steps),
    el('span', { class: 'v2-resume-acts' },
      close,
      el('a', { class: 'v2-resume-go', href: '#/welcome?resume=1', text: '이어서 하기' }))) as HTMLElement;
  close.onclick = () => { void dismiss(close); };
  return row;
}
