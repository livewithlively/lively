// v2/team-onboarding-ui.ts — 팀 랜딩 온보딩(#6584)의 화면 부품: 리브 얼굴 · «리브가 화면을 움직여요» 안내 · 끝 흐름(사원증 → 유입 설문 → 무료 제공량).
//
//  원준 2026-12-21(Viktor 화면과 나란히 놓고 본 뒤):
//   · «리브가 해요 의 아이콘이 옛 라이블리 로고다 — 홈페이지의 귀여운 리브를 보여 줘»
//   · «AI 가 알아서 화면을 조작하는 걸 처음 보는 사람은 당황한다 — 미리 작은 모달로 안내»
//   · «끝 화면이 빅터에 비해 너무 구리다 — 한국 사원증 디자인을 참고 · 내가 뭘 완료했는지 리스트가 왜 필요한가»
//   · «유입 설문도 넣어 줘 · 기본 제공 크레딧을 적는 창도 하나»
//  차례 · 상태 판정은 connect-hub.ts 에 있다. 여기는 그림과 그 안의 걸음(끝 흐름의 세 장)만 안다.
import { el } from '../core.js';

/** 홈페이지(lvly.io/team)의 리브 — public/media/liv-mascot.webp. */
export const LIV_FACE_SRC = 'media/liv-mascot.webp';

/** 리브 얼굴. 그림이 안 뜨면(옛 정적 자산) 민트 동그라미가 그 자리에 남는다(.cnh-liv 의 바탕). */
export function livFace(cls = ''): HTMLElement {
  const img = el('img', { src: LIV_FACE_SRC, alt: '', width: '64', height: '64', decoding: 'async', draggable: 'false' }) as HTMLImageElement;
  img.onerror = () => { img.remove(); };
  return el('span', { class: ('cnh-liv ' + cls).trim(), 'aria-hidden': 'true' }, img) as HTMLElement;
}

export const TEAM_UI_COPY = {
  noticeT: '지금부터 리브가 이 화면을 직접 움직여요',
  noticeS: ['화면이 저절로 눌리고 글자가 채워져도 놀라지 마세요. 리브가 슬랙을 설정하는 모습이에요.', '로그인처럼 직접 해야 할 일이 생기면 멈추고 알려 드려요.'],
  noticeOk: '알겠어요',
  pct: '전체',
  cardKicker: '새 팀원이 들어왔어요',
  cardT: (ws: string): string => (ws ? `리브가 ${ws}에 입사했어요` : '리브가 우리 팀에 입사했어요'),
  cardS: '고른 슬랙 채널에 리브가 첫 인사를 올렸어요. 슬랙에서 @리브 로 부르면 답해요.',
  cardBrand: 'Lively', cardName: '리브', cardNameEn: 'Liv', cardRole: 'AI 팀원 · 신입',
  cardRows: ['소속', '입사일', '사번'] as const, cardNo: 'LIV-0001', cardWs: '우리 팀',
  cardGo: '계속',
  surveyT: ['리브를 ', '어디서', ' 알게 되셨나요?'] as const, surveyS: '하나만 골라 주세요. 누르면 바로 넘어가요.',
  surveySkip: '건너뛰기',
  surveyOpts: [
    ['friend', '지인 · 동료 추천'], ['linkedin', '링크드인'], ['x', 'X(트위터)'], ['threads', '스레드'],
    ['youtube', '유튜브'], ['instagram', '인스타그램'], ['search', '검색(구글 · 네이버)'], ['ai', 'AI에게 물어봄'],
    ['community', '커뮤니티 · 오픈채팅'], ['newsletter', '뉴스레터 · 블로그'], ['event', '행사 · 데모데이'], ['other', '기타'],
  ] as ReadonlyArray<readonly [string, string]>,
  creditT: ['리브는 매주 ', '20시간', ' 무료로 일해요'] as const,
  creditS: '카드 등록 없이 시작해요. 다 쓰면 다음 월요일 0시에 다시 차요.',
  creditRows: [
    ['중앙 컴퓨터', '주 20시간', '리브가 일하는 클라우드 컴퓨터'],
    ['저장 공간', '5GB', '슬랙 대화와 문서를 모아 두는 자리'],
    ['생각하는 AI', '내 구독', '연결한 Claude · ChatGPT'],
  ] as ReadonlyArray<readonly [string, string, string]>,
  creditDays: ['월', '화', '수', '목', '금', '토', '일'] as const, creditRefill: '매주 월요일에 다시 차요',
  creditNote: '내 컴퓨터의 Lively 앱에서 하는 작업은 이 시간에서 빠지지 않아요.',
  creditGo: '계속',
  slackT: ['이제 슬랙에서 ', '@리브', '를 불러 보세요'] as const,
  slackS: '리브가 첫 인사를 올린 채널에서 바로 말을 걸 수 있어요.',
  slackCh: '# 우리 팀', slackHi: '안녕하세요, 오늘부터 함께 일하게 된 리브예요. 필요한 일이 있으면 @리브 로 불러 주세요.',
  slackAsk: '이번 주 회의에서 정한 것 정리해 줘', slackGo: '슬랙 열기', slackDone: '라이블리 둘러보기',
};

/** 자료를 가져오는 앱과 슬랙에서 답하는 리브는 별개다. 설치 의사를 확인한 뒤에만 슬랙 동의 화면을 연다. */
export function teamSlackCard(onAdd: () => void): HTMLElement {
  const title = '슬랙에 Lively 앱을 추가해 주세요';
  return el('div', { class: 'cnh-tnotice cnh-slack-add', role: 'group', 'aria-label': title, hidden: true },
    el('div', { class: 'cnh-tnotice-c' },
      el('b', { class: 'cnh-tnotice-t', text: title }),
      el('p', { class: 'cnh-tnotice-s', text: '팀이 나눈 대화를 라이블리로 가져와요. 슬랙에서 워크스페이스와 요청 권한을 확인하고 허용해 주세요.' }),
      el('p', { class: 'cnh-tnotice-s', 'data-slack-next': 'separate', text: '다음 단계에서 같은 워크스페이스에 대화용 리브를 초대해요.' }),
      el('p', { class: 'cnh-tnotice-s', 'data-slack-next': 'unified', hidden: true, text: '자료 가져오기와 리브 대화 권한을 함께 요청해요. 허용한 뒤 리브와 대화할 채널을 고를 수 있어요.' }),
      el('button', { class: 'cnh-tnotice-ok', type: 'button', text: 'Lively 앱 추가', onclick: onAdd }))) as HTMLElement;
}

/** 오른쪽 브라우저 창 한가운데의 작은 안내 — AI 가 화면을 조작하기 시작할 때 한 번. */
export function teamNoticeCard(onOk: () => void): HTMLElement {
  const C = TEAM_UI_COPY;
  return el('div', { class: 'cnh-tnotice', role: 'dialog', 'aria-label': C.noticeT },
    el('div', { class: 'cnh-tnotice-c' },
      el('div', { class: 'cnh-tnotice-art', 'aria-hidden': 'true' }, livFace('cnh-liv-lg'),
        el('span', { class: 'cnh-tnotice-cur' }), el('span', { class: 'cnh-tnotice-btn' })),
      el('b', { class: 'cnh-tnotice-t', text: C.noticeT }),
      ...C.noticeS.map((t) => el('p', { class: 'cnh-tnotice-s', text: t })),
      el('button', { class: 'cnh-tnotice-ok', type: 'button', text: C.noticeOk, onclick: onOk }))) as HTMLElement;
}

const two = (n: number): string => String(n).padStart(2, '0');
export const idCardDate = (d: Date): string => `${d.getFullYear()}.${two(d.getMonth() + 1)}.${two(d.getDate())}`;

/** 사원증 — 목걸이 줄 · 집게 · 카드(회사 띠 · 사진 · 이름 · 소속/입사일/사번 · 바코드). */
export function teamIdCard(o: { ws: string; date: Date }): HTMLElement {
  const C = TEAM_UI_COPY;
  const vals = [o.ws || C.cardWs, idCardDate(o.date), C.cardNo];
  const bars = el('span', { class: 'cnh-idc-bar', 'aria-hidden': 'true' }) as HTMLElement;
  //  바코드 줄 — 굵기만 다른 막대(뜻 없는 장식).
  for (const w of [2, 1, 3, 1, 1, 2, 1, 3, 2, 1, 1, 3, 1, 2, 2, 1, 3, 1, 1, 2, 3, 1, 2, 1]) { const i = el('i') as HTMLElement; i.style.width = `${w}px`; bars.append(i); }
  return el('div', { class: 'cnh-idc', role: 'img', 'aria-label': `${C.cardName} 사원증 · ${vals[0]} · ${C.cardRole}` },
    el('span', { class: 'cnh-idc-strap', 'aria-hidden': 'true' }),
    el('span', { class: 'cnh-idc-clip', 'aria-hidden': 'true' }),
    el('div', { class: 'cnh-idc-card' },
      el('div', { class: 'cnh-idc-top' }, el('span', { class: 'cnh-idc-hole', 'aria-hidden': 'true' }),
        el('b', { text: C.cardBrand }), el('span', { text: vals[0] })),
      el('div', { class: 'cnh-idc-photo' }, livFace('cnh-liv-xl')),
      el('b', { class: 'cnh-idc-name' }, C.cardName, el('i', { text: C.cardNameEn })),
      el('span', { class: 'cnh-idc-role', text: C.cardRole }),
      el('dl', { class: 'cnh-idc-rows' }, ...C.cardRows.flatMap((k, i) => [el('dt', { text: k }), el('dd', { text: vals[i] })])),
      el('div', { class: 'cnh-idc-foot' }, bars, el('span', { text: '@' + C.cardName })))) as HTMLElement;
}

/** 유입 설문 선택지 앞의 표시(원준 2026-12-22 «빅터처럼 앞에 로고 좀 붙여서»). 서비스는 그 서비스의 마크, 나머지는 선 그림이다. 정적 문자열. */
const SV_LINE = (d: string): string => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const SURVEY_LOGO: Record<string, readonly [string, boolean]> = {
  linkedin: ['<svg viewBox="0 0 24 24"><rect width="24" height="24" fill="#0A66C2"/><circle cx="7.4" cy="7.3" r="1.7" fill="#fff"/><path fill="#fff" d="M5.9 10.2h3v8.4h-3zM10.9 10.2h2.9v1.2c.5-.9 1.5-1.5 2.9-1.5 2.5 0 3.3 1.6 3.3 4.0v4.7h-3v-4.2c0-1.1-.2-2.0-1.4-2.0s-1.7.9-1.7 2.0v4.2h-3z"/></svg>', false],
  x: ['<svg viewBox="0 0 24 24"><rect width="24" height="24" fill="#000"/><path fill="#fff" transform="translate(5 5) scale(.583)" d="M18.244 2.250h3.308l-7.227 8.260 8.502 11.240H16.170l-5.214-6.817L4.990 21.750H1.680l7.730-8.835L1.254 2.250H8.080l4.713 6.231zm-1.161 17.520h1.833L7.084 4.126H5.117z"/></svg>', false],
  threads: ['<svg viewBox="0 0 24 24"><rect width="24" height="24" fill="#000"/><text x="12" y="17.2" text-anchor="middle" font-family="Inter, system-ui, sans-serif" font-size="15" font-weight="700" fill="#fff">@</text></svg>', false],
  youtube: ['<svg viewBox="0 0 24 24"><rect width="24" height="24" fill="#fff"/><rect x="2.5" y="5.5" width="19" height="13" rx="4" fill="#FF0000"/><path fill="#fff" d="M10 9l5.2 3-5.2 3z"/></svg>', false],
  instagram: ['<svg viewBox="0 0 24 24"><defs><linearGradient id="cnh-ig" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#FEDA75"/><stop offset=".35" stop-color="#FA7E1E"/><stop offset=".6" stop-color="#D62976"/><stop offset=".85" stop-color="#962FBF"/><stop offset="1" stop-color="#4F5BD5"/></linearGradient></defs><rect width="24" height="24" fill="url(#cnh-ig)"/><rect x="6" y="6" width="12" height="12" rx="3.6" fill="none" stroke="#fff" stroke-width="1.7"/><circle cx="12" cy="12" r="2.9" fill="none" stroke="#fff" stroke-width="1.7"/><circle cx="15.6" cy="8.4" r=".9" fill="#fff"/></svg>', false],
  friend: [SV_LINE('<circle cx="9" cy="8.5" r="3"/><path d="M3.5 19c.4-3.2 2.7-5 5.5-5s5.1 1.8 5.5 5"/><circle cx="17" cy="9.5" r="2.3"/><path d="M16.5 14.2c2.2.2 3.7 1.7 4 4.3"/>'), true],
  search: [SV_LINE('<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.6-4.6"/>'), true],
  ai: [SV_LINE('<path d="M12 4l1.7 4.8L18.5 10.5l-4.8 1.7L12 17l-1.7-4.8L5.5 10.5l4.8-1.7z"/><path d="M18.5 16.5v3M17 18h3"/>'), true],
  community: [SV_LINE('<path d="M4.5 6.5h11a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H10l-3.5 3v-3h-2a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2z"/>'), true],
  newsletter: [SV_LINE('<rect x="3.5" y="5.5" width="17" height="13" rx="2.5"/><path d="M4 7.5l8 5.5 8-5.5"/>'), true],
  event: [SV_LINE('<rect x="4" y="5.5" width="16" height="14" rx="2.5"/><path d="M4 10h16M8.5 3.5v4M15.5 3.5v4"/>'), true],
  other: [SV_LINE('<circle cx="6.5" cy="12" r=".6"/><circle cx="12" cy="12" r=".6"/><circle cx="17.5" cy="12" r=".6"/>'), true],
};
function surveyLogo(id: string): HTMLElement {
  const [svg, plain] = SURVEY_LOGO[id] ?? SURVEY_LOGO.other;
  const n = el('span', { class: 'cnh-tsv-lg', 'aria-hidden': 'true' }) as HTMLElement;
  if (plain) n.setAttribute('data-plain', '');
  n.innerHTML = svg;   // 정적 문자열
  return n;
}

export type TeamEndStage = 'card' | 'survey' | 'credit' | 'slack';

/**
 * 끝 흐름 — 사원증 → 유입 설문 → 무료 제공량 → 슬랙에서 부르기. 한 번 만들면 같은 노드를 계속 쓴다(다시 그려도 걸음이 처음으로 돌아가지 않게).
 *  설문은 누르면 바로 넘어간다(확인 단추 없음). 저장이 실패해도 넘어간다 — 설문 때문에 사람을 붙잡지 않는다.
 */
export function teamEndFlow(o: { ws: string; date?: Date; survey(id: string, label: string): void; close(): void; start?: TeamEndStage }): { node: HTMLElement; stage(): TeamEndStage; go(s: TeamEndStage): void } {
  const C = TEAM_UI_COPY;
  let stage: TeamEndStage = o.start ?? 'card';
  const node = el('div', { class: 'cnh-tend' }) as HTMLElement;
  const col = (...kids: unknown[]): HTMLElement => el('div', { class: 'cnh-tend-col' }, ...kids) as HTMLElement;
  const art = (kind: string, ...kids: unknown[]): HTMLElement => el('div', { class: 'cnh-tart', 'data-art': kind, 'aria-hidden': 'true' }, ...kids) as HTMLElement;
  const head = (t: readonly [string, string, string], sub: string): HTMLElement[] => [
    el('h3', { class: 'cnh-tend-t' }, t[0], el('em', { text: t[1] }), t[2]) as HTMLElement, el('p', { class: 'cnh-tend-s', text: sub }) as HTMLElement];
  const dots = (): HTMLElement => el('ol', { class: 'cnh-tend-dots', 'aria-hidden': 'true' },
    ...(['card', 'survey', 'credit', 'slack'] as const).map((s) => el('li', { 'data-on': s === stage ? 'true' : 'false' }))) as HTMLElement;
  function paint(): void {
    node.dataset.stage = stage;
    if (stage === 'card') {
      node.replaceChildren(
        el('div', { class: 'cnh-tend-stage' }, el('span', { class: 'cnh-tend-glow', 'aria-hidden': 'true' }), teamIdCard({ ws: o.ws, date: o.date ?? new Date() })),
        el('p', { class: 'cnh-tend-k', text: C.cardKicker }),
        el('h3', { class: 'cnh-tend-t cnh-plan-end-t', text: C.cardT(o.ws) }),
        el('p', { class: 'cnh-tend-s cnh-plan-end-s', text: C.cardS }),
        el('button', { class: 'cnh-tend-go', type: 'button', 'data-act': 'next', text: C.cardGo, onclick: () => go('survey') }),
        dots());
    } else if (stage === 'survey') {
      //  (원준 2026-12-22 «고도화 수준 끔찍 · 앞이랑 통일성도 엉망») 설문 · 제공량 · 슬랙 안내 세 장은 첫 카드와 같은 틀이다: 그림 칸 · 큰 제목 · 한 줄 · 내용 · 단추 하나.
      node.replaceChildren(col(
        art('survey', livFace('cnh-liv-xl'), el('span', { class: 'cnh-tart-q', text: '?' }),
          ...([['linkedin', '링크드인'], ['friend', '지인 추천'], ['search', '검색'], ['youtube', '유튜브']] as const).map(([k, t], i) => el('span', { class: 'cnh-tart-chip', 'data-n': String(i), style: `--i:${i}` }, surveyLogo(k), t))),
        head(C.surveyT, C.surveyS),
        el('div', { class: 'cnh-tsv', role: 'group', 'aria-label': C.surveyT.join('') }, ...C.surveyOpts.map(([id, label]) =>
          el('button', { class: 'cnh-tsv-o', type: 'button', 'data-id': id, onclick: () => { try { o.survey(id, label); } catch (_) { /* 비치명 */ } go('credit'); } },
            surveyLogo(id), el('span', { text: label }), el('i', { 'aria-hidden': 'true' })))),
        el('button', { class: 'cnh-tend-skip', type: 'button', text: C.surveySkip, onclick: () => go('credit') }),
        dots()));
    } else if (stage === 'credit') {
      node.replaceChildren(col(
        art('credit', el('div', { class: 'cnh-tart-week' },
          el('p', {}, el('b', { text: '20' }), el('span', { text: '시간' }), el('em', { text: C.creditRefill })),
          el('ol', {}, ...C.creditDays.map((d, i) => el('li', { style: `--i:${i}` }, el('i', {}), el('span', { text: d })))))),
        head(C.creditT, C.creditS),
        el('dl', { class: 'cnh-tcr' }, ...C.creditRows.map(([k, v, d]) => el('div', { class: 'cnh-tcr-r' }, el('dt', { text: k }), el('dd', {}, el('b', { text: v }), el('span', { text: d }))))),
        el('p', { class: 'cnh-tcr-n', text: C.creditNote }),
        el('button', { class: 'cnh-tend-go', type: 'button', 'data-act': 'next', text: C.creditGo, onclick: () => go('slack') }),
        dots()));
    } else {
      node.replaceChildren(col(
        art('slack', el('div', { class: 'cnh-tart-sl' },
          el('p', { class: 'cnh-tart-ch', text: C.slackCh }),
          el('div', { class: 'cnh-tart-msg' }, livFace('cnh-tmark'), el('p', {}, el('b', {}, C.cardName, el('em', { text: '앱' })), el('span', { text: C.slackHi }))),
          el('div', { class: 'cnh-tart-in' }, el('em', { text: '@' + C.cardName }), el('span', { text: ' ' + C.slackAsk }), el('i', {})))),
        head(C.slackT, C.slackS),
        el('a', { class: 'cnh-tend-go', href: 'slack://open', 'data-act': 'slack', text: C.slackGo }),
        el('button', { class: 'cnh-tend-skip cnh-plan-fin', type: 'button', 'data-act': 'close', text: C.slackDone, onclick: () => o.close() }),
        dots()));
    }
  }
  function go(s: TeamEndStage): void { stage = s; paint(); }
  paint();
  return { node, stage: () => stage, go };
}
