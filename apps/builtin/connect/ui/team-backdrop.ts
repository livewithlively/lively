// team-backdrop.ts — 팀 온보딩 창 뒤에 흐리게 깔리는 슬랙 그림(원준 2026-12-24 «이전처럼 블러처리한 슬랙»). 장식이다.
//  가입 창 뒤의 그림과 같다: 계정 서버(lvly-cloud control/src/landing.ts teamBackdrop · TEAM_CSS .lt-*)의 짜임 · 글 · 색 · 흐림을 그대로 옮겼다(connect.css .cnh-bk).
//   한쪽을 고치면 다른 쪽도 고친다 — 가입에서 앱으로 넘어온 사람이 같은 화면을 이어서 본다. 이름과 글은 지어낸 것이다.
import { el } from '@lively/ui';

const svg = (d: string): string => `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const RAIL = ([['홈', '<path d="M3.5 9 10 3.5 16.5 9v7.5h-4.500v-4h-4v4h-4.500z"/>'], ['DM', '<path d="M3.500 5h13v9h-6.500l-3.500 3v-3h-3z"/>'],
  ['내 활동', '<path d="M5.500 8.500a4.500 4.500 0 0 1 9 0c0 4 1.500 5 1.500 5h-12s1.500-1 1.500-5zM8.500 16a1.600 1.600 0 0 0 3 0"/>'], ['나중에', '<path d="M6 3.500h8v13l-4-3-4 3z"/>']] as const)
  .map(([t, d], i) => `<span class="cnh-bk-rl${i === 0 ? ' on' : ''}"><i>${svg(d)}</i>${t}</span>`).join('');
const row = (t: string, cls = ''): string => `<i class="${cls}">${t}</i>`;
const AT = '<em class="cnh-bk-at">@리브</em>';
const msg = (who: string, tone: 'a' | 'b' | 'liv', time: string, body: string): string => {
  const face = tone === 'liv' ? '<img src="media/liv-avatar.webp" alt="" draggable="false">'
    : '<svg viewBox="0 0 24 24"><circle cx="12" cy="9.200" r="4.100"/><path d="M3.600 24c.5-5.500 4-8 8.400-8s7.900 2.500 8.400 8z"/></svg>';
  return `<div class="cnh-bk-msg"><span class="cnh-bk-av ${tone}">${face}</span><div><p class="cnh-bk-who"><b>${who}</b>${tone === 'liv' ? '<u>앱</u>' : ''}<time>${time}</time></p>${body}</div></div>`;
};
const PICTURE = `<div class="cnh-bk-win">
  <div class="cnh-bk-top"><span class="cnh-bk-search">우리 팀 검색</span></div>
  <div class="cnh-bk-rail"><b>우</b>${RAIL}</div>
  <div class="cnh-bk-side"><b>우리 팀</b>
    <em>채널</em>${row('# 공지')}${row('# 고객문의', 'on')}${row('# 디자인')}${row('# 개발')}${row('# 마케팅', 'new')}${row('# 운영')}
    <em>다이렉트 메시지</em>${row('김지원', 'dm a')}${row('박서연', 'dm b')}
    <em>앱</em>${row('리브', 'liv')}</div>
  <div class="cnh-bk-main">
    <div class="cnh-bk-head"># 고객문의</div>
    <div class="cnh-bk-tabs"><span class="on">메시지</span><span>파일</span></div>
    <div class="cnh-bk-day"><span>오늘</span></div>
    ${msg('김지원', 'a', '오전 10:12', `<p>${AT} 지난주 환불 문의 몇 건이었고, 가장 많은 이유가 뭐였어?</p>`)}
    ${msg('리브', 'liv', '오전 10:12', `<p>지난주 환불 문의는 14건이에요. 이유는 세 가지로 모였어요.</p>
      <div class="cnh-bk-table"><span>배송 지연</span><span>6건</span><span>옵션 선택 실수</span><span>5건</span><span>중복 결제</span><span>3건</span></div>`)}
    ${msg('박서연', 'b', '오전 10:20', `<p>${AT} 배송 지연 6건 고객에게 보낼 안내 문구 초안 부탁해.</p>`)}
    ${msg('리브', 'liv', '오전 10:21', '<p>초안을 스레드에 올렸어요. 보내기 전에 확인해 주세요.</p><p class="cnh-bk-thread">댓글 2개</p>')}
    <div class="cnh-bk-input"><div class="cnh-bk-fmt"><b>B</b><i>I</i><s>S</s></div><p>#고객문의에 메시지 보내기</p><div class="cnh-bk-send"><span>+</span><span>Aa</span><span>@</span><i></i></div></div>
  </div>
</div>`;

/** 빈 자리를 돌려준다. fill 은 팀 창이 처음 펴질 때 한 번 부른다 — 일반 가져오기만 쓰는 사람에게는 그림을 만들지 않는다. */
export function teamBackdrop(): { node: HTMLElement; fill: () => void } {
  const node = el('div', { class: 'cnh-bk', 'aria-hidden': 'true' }) as HTMLElement;
  return { node, fill: () => { if (!node.firstChild) node.innerHTML = PICTURE; } };
}
