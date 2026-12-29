// ai-service-seat.ts — 앱 AI 공용 시트(#5081)의 상태 말과 본인 안내. 판정 · 저장은 서버(ai-runs/plan.serviceSeatChange · app_ai_service_seat_set)가 한다.
//  · 관리자 쪽(승인 · 빼기 · 어디에 쓰나 · 거는 일)은 [전체 설정 ▸ 로그인과 계정 ▸ AI 실행 계정] 이 그린다(admin-members.ts, #6702).
//  · 본인 안내(myServiceSeatNotice) — [내 AI 계정] 에 둔다: 내 계정이 지정됐을 때만 보이고, 동의 · 거두기를 받는다.
//  두 쪽 다 /api/ui/ai-account(seats · settings)를 읽고, 바꾸는 것은 /api/ui/ai-service-seats · /api/ui/ai-account 뿐이다.
//  ★ 켜는 데는 두 사람이 필요하다(관리자 승인 + 그 계정 본인 동의) — 한쪽만으로는 켜지지 않는다. 그래서 화면도 «기다리는 쪽» 을 말한다.
//  lib/ 는 페이지 층(core · ui-primitives)을 모른다(scripts/check-imports R28/R29) — 원 출처에서 직접 받는다.
import { api } from './net.js';
import { el } from './dom.js';
import { toast } from './overlay.js';
import { uiText } from './uitext.js';

interface SeatRow {
  member: string; on: boolean; state: string;
  admin_approved: { by: string; at: string } | null; member_consented: { at: string } | null;
}

/** 상태 → 한 줄(어미까지). 서버 ai-runs/plan.seatState 의 값과 짝이다. */
export const SEAT_STATE_TEXT: Record<string, string> = {
  on: '켜져 있습니다',
  admin_pending: '관리자 승인을 기다립니다',
  member_pending: '그 계정 본인의 동의를 기다립니다',
  elevated: '높은 권한(관리자 · 실행 · DB · 코드)이 있는 계정이라 공용으로 쓰지 않습니다',
  inactive: '활성 구성원이 아니라 쓰지 않습니다',
  unknown: '상태를 확인하지 못했습니다',
};

/** (순수) 이 시트를 실행 계정으로 건 자리들 — 워크스페이스 기본 · 앱 · 앱의 작업. */
export function seatPlaces(settings: any, member: string): string[] {
  const out: string[] = [];
  const isSeat = (a: any): boolean => !!a && a.kind === 'subscription' && a.member === member;
  if (isSeat(settings?.default)) out.push('워크스페이스 기본');
  for (const [appId, v] of Object.entries<any>(settings?.apps || {})) {
    if (isSeat(v?.default)) out.push(`앱 ${appId}`);
    for (const [job, a] of Object.entries<any>(v?.jobs || {})) if (isSeat(a)) out.push(`앱 ${appId} 작업 ${job}`);
  }
  return out;
}

const WARNINGS = [
  '한 구독으로 여러 사람의 요청을 처리하는 것은 Anthropic 약관상 Team · Enterprise 플랜에서 회색이고, Pro · Max 개인 구독에서는 금지 쪽입니다. 전용 팀플랜 시트에만 쓰세요.',
  '공용 시트로 도는 작업은 누구의 지시든 그 계정의 홈(Claude 로그인)에서 돕니다. 그래서 기본 권한(items · context · memory)만 가진 전용 계정만 지정할 수 있고, 그 계정으로 사람 세션을 열지 않아야 합니다(열면 그 홈에 그 계정의 라이블리 토큰이 심깁니다).',
  '에이전트 작업의 AI 는 그 홈의 Claude 로그인 자격 파일도 읽을 수 있습니다. 구성원 누구든 지시 한 줄로 그 구독의 로그인을 빼낼 수 있다는 뜻이니, 믿는 구성원만 있는 워크스페이스에서 쓰세요.',
  '공용 시트 실행은 앱 폴더에서만 돌고, 작업 AI 는 물은 사람의 라이블리 권한으로 움직입니다. 다만 앞 작업의 대화 기록이 같은 홈에 남으므로, 구성원마다 보이는 자료가 다른 앱에는 쓰지 마세요.',
];

async function postSeat(member: string, on: boolean): Promise<void> {
  await api('/api/ui/ai-service-seats', { method: 'POST', body: JSON.stringify({ member, on }) });
}

/**
 * 본인 안내 — [내 AI 계정]. 내 계정이 지정됐을 때만 보인다(없으면 null). 동의 · 거두기를 받는다.
 *  meId = 지금 로그인한 구성원 id. 못 읽으면 조용히 빠진다(이 화면의 부가 정보다).
 */
export async function myServiceSeatNotice(meId: string, reload: () => void): Promise<HTMLElement | null> {
  if (!meId) return null;
  let snap: any;
  try { snap = await api('/api/ui/ai-account'); } catch { return null; }
  const s: SeatRow | undefined = ((snap && snap.seats) || []).find((x: SeatRow) => x.member === meId);
  if (!s) return null;
  const btn = (label: string, on: boolean, ok: string, primary = false): HTMLElement => {
    const b = el('button', { class: primary ? 'btn btn-primary btn-sm' : 'btn btn-ghost btn-sm', text: label }) as HTMLButtonElement;
    b.addEventListener('click', async () => {
      if (!on && !confirm('내 계정을 공용 시트에서 뺄까요? 관리자 승인도 함께 지워집니다.')) return;
      b.disabled = true;
      try { await postSeat(meId, on); toast(ok); reload(); }
      catch (e: any) { b.disabled = false; toast('공용 계정 설정을 바꾸지 못했습니다. ' + ((e && e.message) || ''), true); }
    });
    return b;
  };
  const by = s.admin_approved ? s.admin_approved.by : '';
  let text: string;
  const acts: HTMLElement[] = [];
  if (s.state === 'member_pending') {
    text = `관리자(${by})가 내 계정을 앱 AI 공용 시트로 지정하려 합니다. 동의하면 워크스페이스 구성원 누구의 앱 AI 요청이든 내 Claude 구독과 내 홈에서 돕니다. 이 계정이 개인 계정이라면 동의하지 마세요.`;
    acts.push(btn('동의하기', true, '동의했습니다. 이제 공용 시트가 켜졌습니다.', true), btn('거절하기', false, '거절했습니다'));
  } else if (s.state === 'admin_pending') {
    text = '내 동의는 적혔고, 관리자 승인을 기다립니다. 관리자가 승인하면 공용 시트가 켜집니다.';
    acts.push(btn('동의 거두기', false, '동의를 거두었습니다'));
  } else if (s.state === 'on') {
    text = '내 계정은 앱 AI 공용 시트로 쓰이고 있습니다. 워크스페이스 구성원 누구의 앱 AI 요청이든 내 Claude 구독과 내 홈에서 돕니다.';
    acts.push(btn('공용 시트 그만두기', false, '공용 시트에서 빠졌습니다'));
  } else {
    text = `내 계정은 공용 시트로 지정됐지만 ${SEAT_STATE_TEXT[s.state] || s.state}.`;
    acts.push(btn('지정 지우기', false, '지정을 지웠습니다'));
  }
  return el('div', { class: 'card', style: 'padding:10px 12px; margin-top:10px;' },
    el('div', { class: 'field-label', style: 'margin-bottom:6px', text: '앱 AI 공용 시트' }),
    el('p', { class: 'admin-hint', style: 'margin:0 0 6px' }, ...uiText(text)),
    ...WARNINGS.slice(0, 3).map((w) => el('p', { class: 'admin-hint', style: 'margin:0 0 6px' }, ...uiText('⚠ ' + w))),
    el('div', { class: 'admin-actions', style: 'margin-top:8px' }, ...acts));
}
