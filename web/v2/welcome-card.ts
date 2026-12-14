// v2/welcome-card.ts — 홈의 «처음 설정 이어서 하기» 카드(#2171 · #6207).
//
//  왜 홈에 있나: 자동 진입은 하루까지만이다(first-run.ts). 그 뒤에는 끌고 가지 않는 대신 **길을 남긴다.**
//  카드는 설명하지 않는다(원준 2026-12-14 «멘트가 AI 밤티») — 제목 한 줄과 [가져오기] 처음 설정 띠의 세 걸음을
//  지금 상태 그대로 보여 주면 무엇이 남았는지가 읽힌다. 걸음의 셈은 띠와 같다(welcomeSteps → welcomeFace).
//  `?resume=1` 을 붙이는 이유는 main.ts 부팅부에 있다 — 주소에 남은 `#/welcome` 은 딥링크로 인정하지 않는데,
//  **사람이 스스로 누른 것**은 그 차단을 통과해야 한다.
import { api, el, sv, state, toast } from '../core.js';
import { HUB_COPY, welcomeSteps } from './connect-hub.js';

type Step = 'done' | 'cur' | '';
/** 지난번에 읽은 걸음 — 홈은 자주 다시 그려진다. 이걸 먼저 칠하고 30초가 지났을 때만 새로 읽는다. */
let last: { who: string; at: number; steps: Step[] } | null = null;
const FRESH_MS = 30_000;

function paint(row: HTMLElement, steps: Step[] | null): void {
  row.replaceChildren(...HUB_COPY.wChecks.map((label, i) => {
    const st: Step = steps?.[i] ?? '';
    const mark = el('i', { 'aria-hidden': 'true' },
      st === 'done' ? sv('svg', { viewBox: '0 0 16 16' }, sv('path', { d: 'm3.5 8.5 3 3 6-7' })) : String(i + 1));
    return el('span', { class: 'v2-resume-step', 'data-state': st, role: 'listitem', 'aria-label': st === 'done' ? `${label} 완료` : null }, mark, label,
      st !== 'done' && i > 0 ? el('em', { text: HUB_COPY.wOpt }) : null);
  }));
}

export function welcomeResumeRow(): HTMLElement | null {
  const me = state.me as { welcome_pending?: boolean; welcome_card_hidden?: boolean; userId?: unknown } | null | undefined;
  if (!me || me.welcome_pending !== true || me.welcome_card_hidden === true) return null;
  const who = location.host + ':' + String(me.userId || '');
  const cached = last && last.who === who ? last : null;
  const steps = el('span', { class: 'v2-resume-steps', role: 'list' });
  paint(steps, cached?.steps ?? null);
  if (!cached || Date.now() - cached.at > FRESH_MS) {
    void welcomeSteps().then((s) => { if (!s) return; last = { who, at: Date.now(), steps: s }; paint(steps, s); });
  }
  //  [닫기] — 화면에서 바로 걷고 계정에 남긴다(다른 기기에서도 안 뜬다). 처음 설정은 [가져오기] 에서 이어 할 수 있다.
  const close = el('button', { class: 'v2-resume-close', type: 'button', text: '닫기' }) as HTMLButtonElement;
  const row = el('div', { class: 'v2-home-resume' },
    el('span', { class: 'v2-resume-mark', 'aria-hidden': 'true' }),
    el('span', { class: 'v2-resume-body' },
      el('b', { class: 'v2-resume-t', text: '처음 설정이 끝나지 않았어요' }),
      steps),
    el('span', { class: 'v2-resume-acts' },
      close,
      el('a', { class: 'v2-resume-go', href: '#/welcome?resume=1', text: '이어서 하기' }))) as HTMLElement;
  close.onclick = () => {
    me.welcome_card_hidden = true;
    row.remove();
    void api('/api/ui/me/liv-profile', { method: 'POST', body: JSON.stringify({ welcome_card_hidden: true }) })
      .catch(() => { toast('닫은 것을 저장하지 못했어요. 다음에 열면 다시 보일 수 있어요.', true); });
  };
  return row;
}
