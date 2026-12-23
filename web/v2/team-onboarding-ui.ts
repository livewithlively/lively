// v2/team-onboarding-ui.ts — 팀 랜딩 온보딩(#6584)의 화면 부품: 리브 얼굴 · «리브가 화면을 움직여요» 안내 · 끝 흐름(사원증 → 유입 설문 → 무료 제공량).
//
//  원준 2026-12-21(Viktor 화면과 나란히 놓고 본 뒤):
//   · «리브가 해요 의 아이콘이 옛 라이블리 로고다 — 홈페이지의 귀여운 리브를 보여 줘»
//   · «AI 가 알아서 화면을 조작하는 걸 처음 보는 사람은 당황한다 — 미리 작은 모달로 안내»
//   · «끝 화면이 빅터에 비해 너무 구리다 — 한국 사원증 디자인을 참고 · 내가 뭘 완료했는지 리스트가 왜 필요한가»
//   · «유입 설문도 넣어 줘 · 기본 제공 크레딧을 적는 창도 하나»
//  차례 · 상태 판정은 connect-hub.ts 에 있다. 여기는 그림과 그 안의 걸음(끝 흐름의 세 장)만 안다.
import { el } from '../core.js';
import { svcTile } from '../svc-icons.js';
import { AI_BRAND, AI_LOGO } from '../lib/ai-logos.js';

/** 홈페이지(lvly.io/team)의 리브 — public/media/liv-mascot.webp. */
export const LIV_FACE_SRC = 'media/liv-mascot.webp';

/** 리브 얼굴. 그림이 안 뜨면(옛 정적 자산) 민트 동그라미가 그 자리에 남는다(.cnh-liv 의 바탕). */
export function livFace(cls = ''): HTMLElement {
  const img = el('img', { src: LIV_FACE_SRC, alt: '', width: '64', height: '64', decoding: 'async', draggable: 'false' }) as HTMLImageElement;
  img.onerror = () => { img.remove(); };
  return el('span', { class: ('cnh-liv ' + cls).trim(), 'aria-hidden': 'true' }, img) as HTMLElement;
}
/** 손을 흔드는 리브(원준 2026-12-23) — 같은 그림을 몸과 손으로 나눠 겹치고 손만 손목을 축으로 움직인다(57-connect-hub.css .cnh-wave). */
export function livWave(cls = ''): HTMLElement {
  const part = (k: 'hand' | 'body'): HTMLElement => {
    const img = el('img', { class: 'cnh-wave-' + k, src: LIV_FACE_SRC, alt: '', width: '364', height: '364', decoding: 'async', draggable: 'false' }) as HTMLImageElement;
    img.onerror = () => { img.remove(); };
    return img;
  };
  return el('span', { class: ('cnh-wave ' + cls).trim(), 'aria-hidden': 'true' }, part('hand'), part('body')) as HTMLElement;
}

export const TEAM_UI_COPY = {
  noticeT: '지금부터 리브가 이 화면을 직접 움직여요',
  noticeS: ['리브가 연결에 필요한 단추를 누르고 글자를 입력해요.', '로그인처럼 직접 해야 할 일이 생기면 멈추고 알려 드려요.'],
  noticeOk: '알겠어요',
  pct: '전체', pctTools: '도구 연결',
  waitT: '리브가 슬랙에 들어오고 있어요',
  slackAck: '라이블리에 가입하지 않은 팀원과 게스트도 슬랙에서 리브를 부를 수 있어요. 리브의 답에는 회사 자료가 포함될 수 있어요.',
  cardKicker: '축하합니다!',
  cardT: (ws: string): string => (ws ? `리브가 ${ws}에 입사했어요` : '리브가 우리 팀에 입사했어요'),
  cardS: '리브가 슬랙 DM으로 첫 인사를 보냈어요.',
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
  slackT: ['이제 슬랙에서 ', '@Lively', '를 불러 보세요'] as const,
  slackS: '채널에서 부르거나 DM을 보내면 리브가 답해요.',
  slackCh: 'Lively · DM', slackHi: '안녕하세요, 오늘부터 함께 일하게 된 리브예요. 필요한 일이 있으면 언제든 불러 주세요.',
  slackAskT: '슬랙에 Lively를 추가해 주세요', slackLinkT: '슬랙을 연결해 주세요', slackWaitT: '브라우저에서 허용을 눌러 주세요',
  slackAdd: '슬랙에 추가하기', slackLink: '슬랙 연결하기', slackOpening: '브라우저를 여는 중이에요', slackAgain: '브라우저 다시 열기', slackRetry: '다시 시도하기',
  slackHere: '여기를 눌러요',
  slackNextSeparate: '팀이 나눈 대화를 라이블리로 가져와요. 다음 단계에서 대화용 리브를 초대해요.',
  //  (원준 2026-12-23 «그다음에 대한 안내 말고 로그인 화면에 대한 안내를 해 줘 · 워크스페이스 URL 은 어디 있고 찾아야 하는 건지») 브라우저에서 만나는 두 화면을 차례대로 보인다.
  //   로그인 화면의 글은 slack.com/signin 의 글 그대로다(2026-12-23 확인).
  slackSteps: [['슬랙에 로그인하기', '우리 팀이 목록에 있으면 로그인하지 않고 열기를 눌러요.'], ['허용 누르기', '우리 팀 워크스페이스가 맞는지 확인해요.']] as ReadonlyArray<readonly [string, string]>,
  signT: '로그인하려면 이메일 주소를 입력하세요', signMail: 'name@work-email.com', signGo: '이메일로 로그인하기', signOr: '또는 다음으로 로그인', signIn: '이미 로그인하셨네요!', signWs: '우리 팀', signOpen: '열기',
  //  슬랙 허용 화면의 글 그대로(2026-12-22 캡처). «승인하지 않은 앱» 은 여기 그림에만 둔다 — 따로 설명하면 오히려 불안하다(원준 2026-12-22).
  slackWinT: 'Slack에 Lively 액세스 허용', slackWinFlag: 'Slack에서 승인하지 않은 앱', slackWinQ: '어디에서 Lively 앱을 사용하고 싶으세요?', slackWinWs: '우리 팀 워크스페이스',
  slackWinP: 'Lively 앱이 볼 수 있는 정보', slackWinPs: ['나에 관한 콘텐츠와 정보', '채널과 대화에 관한 콘텐츠와 정보', '내 워크스페이스에 관한 콘텐츠와 정보'],
  slackWinA: 'Lively 앱이 취할 수 있는 작업', slackWinAs: ['내 작업 수행', '채널과 대화에서 작업 수행', '내 워크스페이스에서 작업 수행'],
  //  (#6749) 내 Claude · ChatGPT 에 슬랙 연결. 창 그림의 글은 그 화면의 글 그대로다(2026-12-22 캡처).
  //  (원준 2026-12-23 «슬랙에 Claude 앱을 등록하는 것처럼 보인다 · 클로드에 슬랙을 등록하는 것이 필요하다») 그림은 늘 그 AI 의 슬랙 화면이다. 슬랙의 허용은 셋째 걸음의 말로만 둔다.
  linkAskT: (l: string): string => `라이블리에 로그인한 ${l} 계정에 슬랙을 연결해 주세요`, linkNowT: (l: string): string => `${l}에 슬랙을 연결해 주세요`, linkWaitT: (l: string, b: string): string => `${l}에서 Slack 옆의 ${b}을 눌러 주세요`,
  linkBtn: { claude: '연결', codex: '+ 연결' } as Record<string, string>,
  linkSteps: (l: string, b: string): readonly [string, string, string] => [`${l} 열기`, `Slack 옆의 ${b} 누르기`, '슬랙 확인 창에서 허용 누르기'],
  linkGo: (l: string): string => `${l} 열기`, linkDone: '연결했어요, 다음',
  linkBusy: '연결됐는지 확인하고 있어요', linkAuto: '연결되면 다음 단계로 저절로 넘어가요.', linkHand: '허용을 마쳤으면 다음으로 넘어가 주세요.',
  //  (원준 2026-12-23 «우리 채널 고르기 걸음 있어 · 도구 고르기도 만들어 놨잖아») 사원증 다음의 두 장.
  chT: '리브가 읽을 슬랙 채널을 골라 주세요', chS: '비공개 채널은 리브를 초대하기 전까지 그대로 비공개예요.',
  chFind: '채널 검색', chNone: '찾는 채널이 없어요.', chAll: '모두', chCount: (n: number): string => `${n}개 선택`, chGo: '계속', chSaving: '저장하는 중이에요',
  chLoading: '채널 목록을 불러오는 중이에요', chFail: '채널 목록을 불러오지 못했어요.', chRetry: '다시 불러오기', chSaveFail: '고른 채널을 저장하지 못했어요. 다시 눌러 주세요.', chSkip: '건너뛰기',
  tlT: '리브가 쓸 도구를 골라 주세요', tlS: '고른 도구를 이 창에서 바로 연결해요.', tlFind: '도구 검색', tlNone: '찾는 도구가 없어요.', tlGo: '연결하기', tlSkip: '건너뛰기',
  slackAsk: '이번 주 회의에서 정한 것 정리해 줘', slackGo: '슬랙 열기',
};

export type SlackGuidePhase = 'ask' | 'opening' | 'wait';
export interface SlackGuide { node: HTMLElement; paint(s: { phase: SlackGuidePhase; err: string; unified: boolean; team: boolean } | null): void }
const LOCK_SVG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="7" width="9" height="6.5" rx="1.6"/><path d="M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7"/></svg>';
/** 슬랙 허용 화면의 권한 줄 아이콘 — 나 · 채널과 대화 · 워크스페이스. */
const PERM_SVG = [
  '<svg viewBox="0 0 16 16"><circle cx="8" cy="5.2" r="2.4"/><path d="M3.6 13c.3-2.6 2-3.9 4.4-3.9s4.1 1.3 4.4 3.9z"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M8 2.6a5.4 5.4 0 1 0 0 10.8h5.1l-1.3-1.7A5.4 5.4 0 0 0 8 2.6z"/></svg>',
  '<svg viewBox="0 0 16 16"><path d="M2.8 2.8h4v4h-4zM9.2 2.8h4v4h-4zM2.8 9.2h4v4h-4zM9.2 9.2h4v4h-4z"/></svg>',
];
const svgIcon = (cls: string, svg: string): HTMLElement => { const n = el('span', { class: cls, 'aria-hidden': 'true' }) as HTMLElement; n.innerHTML = svg; return n; };   // 정적 문자열
/** 누를 곳 표시 — 손가락과 «여기를 눌러요». */
const hereMark = (): HTMLElement => el('span', { class: 'cnh-tbw-here' }, svgIcon('', '<svg viewBox="0 0 24 24"><path d="M5 3l14 8-6.2 1.6L10 19z"/></svg>'), el('em', { text: TEAM_UI_COPY.slackHere })) as HTMLElement;
/** 브라우저 창 그림의 머리 — 탭과 주소. */
const winHead = (logo: HTMLElement, tab: string, host: string): HTMLElement[] => [
  el('div', { class: 'cnh-tbw-bar' }, el('i'), el('i'), el('i'), el('span', { class: 'cnh-tbw-tab' }, logo, el('span', { text: tab }))) as HTMLElement,
  el('div', { class: 'cnh-tbw-addr' }, svgIcon('cnh-tbw-lock', LOCK_SVG), el('b', { text: host })) as HTMLElement];
const GOOGLE_SVG = '<svg viewBox="0 0 24 24"><path fill="#4285F4" d="M22.6 12.2c0-.8-.1-1.5-.2-2.2H12v4.300h5.900a5 5 0 0 1-2.200 3.300v2.700h3.500c2.100-1.900 3.400-4.700 3.400-8.100z"/><path fill="#34A853" d="M12 23c3 0 5.500-1 7.300-2.700l-3.500-2.700c-1 .7-2.300 1.100-3.800 1.100-2.900 0-5.300-1.900-6.200-4.600H2.200v2.800A11 11 0 0 0 12 23z"/><path fill="#FBBC05" d="M5.800 14.100a6.600 6.600 0 0 1 0-4.200V7.100H2.200a11 11 0 0 0 0 9.900z"/><path fill="#EA4335" d="M12 5.400c1.600 0 3.100.6 4.200 1.600l3.100-3.100A11 11 0 0 0 2.200 7.100l3.600 2.800C6.700 7.300 9.100 5.400 12 5.400z"/></svg>';
const APPLE_SVG = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M17 12.600c0-2.300 1.900-3.400 2-3.500-1.100-1.600-2.800-1.800-3.400-1.800-1.400-.1-2.800.9-3.500.9s-1.800-.8-3-.8c-1.500 0-2.900.9-3.700 2.200-1.600 2.700-.4 6.800 1.100 9 .8 1.100 1.700 2.300 2.900 2.300s1.600-.7 3-.7 1.800.7 3 .7c1.300 0 2.100-1.100 2.800-2.200.9-1.300 1.300-2.500 1.300-2.600 0 0-2.500-1-2.500-3.500zM14.700 5.700c.6-.8 1.100-1.800 1-2.900-.9 0-2 .6-2.700 1.400-.6.7-1.100 1.800-1 2.800 1 .1 2.100-.5 2.700-1.300z"/></svg>';
const slackBrand = (): HTMLElement => el('div', { class: 'cnh-sgw-logo' }, svcTile('slack', '슬랙', true), el('b', { text: 'slack' })) as HTMLElement;
/** 슬랙의 로그인 화면 그림 — 이메일 · Google · Apple, 이미 로그인한 워크스페이스 목록. 워크스페이스 주소를 묻는 화면이 아니다(시작 주소가 이 화면으로 보낸다). */
function slackSignInWin(): HTMLElement {
  const C = TEAM_UI_COPY;
  return el('div', { class: 'cnh-tbw cnh-sgw', 'data-k': 'sign', 'aria-hidden': 'true' },
    ...winHead(svcTile('slack', '슬랙', true) as HTMLElement, 'Slack', 'slack.com'),
    el('div', { class: 'cnh-sgw-sign' }, slackBrand(), el('b', { class: 'cnh-sgw-st', text: C.signT }),
      el('span', { class: 'cnh-sgw-in', text: C.signMail }), el('span', { class: 'cnh-sgw-mail', text: C.signGo }), el('span', { class: 'cnh-sgw-or', text: C.signOr }),
      el('span', { class: 'cnh-sgw-so' }, el('i', {}, svgIcon('', GOOGLE_SVG), 'Google'), el('i', {}, svgIcon('', APPLE_SVG), 'Apple')),
      el('span', { class: 'cnh-sgw-had', text: C.signIn }),
      el('span', { class: 'cnh-sgw-ws' }, el('i', { text: C.signWs.slice(0, 1) }), el('b', { text: C.signWs }), el('em', { text: C.signOpen })))) as HTMLElement;
}
/** 슬랙의 실제 허용 화면 그림 — 슬랙에 Lively 앱을 추가할 때 뜨는 화면이다. */
function slackConsentWin(): HTMLElement {
  const C = TEAM_UI_COPY;
  const perms = (title: string, rows: readonly string[]): HTMLElement => el('div', { class: 'cnh-sgw-ps' }, el('b', { text: title }),
    ...rows.map((t, i) => el('span', { class: 'cnh-sgw-p' }, svgIcon('', PERM_SVG[i] ?? ''), t, el('i')))) as HTMLElement;
  return el('div', { class: 'cnh-tbw cnh-sgw', 'data-k': 'allow', 'aria-hidden': 'true' },
    ...winHead(svcTile('slack', '슬랙', true) as HTMLElement, 'Slack', 'slack.com'),
    slackBrand(),
    el('div', { class: 'cnh-sgw-body' },
      el('div', { class: 'cnh-sgw-l' }, el('span', { class: 'cnh-sgw-app' }, el('i')), el('b', { class: 'cnh-sgw-t', text: C.slackWinT }),
        el('span', { class: 'cnh-sgw-flag' }, svgIcon('', '<svg viewBox="0 0 16 16"><path d="M3.5 14V2.8h9l-2 3 2 3h-9"/></svg>'), C.slackWinFlag, el('i', { text: '?' })),
        el('span', { class: 'cnh-sgw-q', text: C.slackWinQ }), el('span', { class: 'cnh-sgw-sel' }, el('i'), C.slackWinWs, el('em'))),
      el('div', { class: 'cnh-sgw-r' }, el('div', { class: 'cnh-sgw-box' }, perms(C.slackWinP, C.slackWinPs), perms(C.slackWinA, C.slackWinAs))),
      el('div', { class: 'cnh-sgw-btns' }, el('i', { text: '취소' }), el('i', { class: 'cnh-sgw-ok' }, '허용', hereMark())))) as HTMLElement;
}
/**
 * (#6748 · 원준 2026-12-22 «우리 모달 말고 클로드나 지피티 설치처럼 가이드 · 외부 기본 브라우저에서 열게») 슬랙 로그인과 허용 안내.
 *  그림은 브라우저에서 만나는 두 화면(로그인 · 허용)이고 누르는 것이 아니다. 끝났는지는 연결 상태를 읽는 쪽(connect-hub)이 안다.
 *  (원준 2026-12-23 «앱 안에서 여는 플로우를 전부 없애고 외부 브라우저로 여는 플로우만 둬») 여는 길은 기본 브라우저 하나다. 팀 랜딩 차례와 일반 가져오기가 같은 안내를 쓴다(team).
 */
export function teamSlackGuide(o: { open(): void }): SlackGuide {
  const C = TEAM_UI_COPY;
  const steps = el('ol', { class: 'cnh-sg2' }, ...[slackSignInWin(), slackConsentWin()].map((win, i) => el('li', { class: 'cnh-sg2-c' },
    el('p', { class: 'cnh-sg2-h' }, el('i', { class: 'cnh-ts-n', 'aria-hidden': 'true', text: String(i + 1) }), el('b', { text: C.slackSteps[i][0] })),
    win, el('p', { class: 'cnh-sg2-s', text: C.slackSteps[i][1] })))) as HTMLElement;
  const title = el('h3', { class: 'cnh-tlh-do', role: 'status' }) as HTMLElement;
  const err = el('p', { class: 'cnh-sg-err', role: 'alert' }) as HTMLElement;
  const next = el('span', { text: C.slackNextSeparate }) as HTMLElement;
  const ack = el('span', { 'data-slack-ack': '', text: C.slackAck }) as HTMLElement;
  const notes = el('p', { class: 'cnh-sg-ns' }, next, ack) as HTMLElement;
  const goT = el('span') as HTMLElement;
  const go = el('button', { class: 'cnh-sg-go', type: 'button', onclick: () => o.open() }, svcTile('slack', '슬랙', true), goT) as HTMLButtonElement;
  const again = el('button', { class: 'cnh-sg-again', type: 'button', text: C.slackAgain, onclick: () => o.open() }) as HTMLButtonElement;
  const more = el('div', { class: 'cnh-sg-more' }, again) as HTMLElement;
  //  notes 를 본 사람이 [추가하기] 를 누르는 것이 바깥 사람 요청의 동의다(따로 묻지 않는다 · 원준 2026-12-22 «슬랙 앱 추가만»). 그래서 단추보다 위다 — 낮은 창에서 못 보고 누르지 않게.
  //  ds3 — 일반 가져오기의 창은 3판 토큰을 쓰지 않는다. 이 안내만 어디서나 같은 색으로 선다.
  const node = el('div', { class: 'cnh-sg ds3', role: 'group', hidden: true }, title, steps, err, notes, go, more) as HTMLElement;
  return { node, paint(s) {
    node.hidden = !s;
    if (!s) return;
    const waiting = s.phase === 'wait';
    node.dataset.phase = s.phase;
    node.setAttribute('aria-label', s.team ? C.slackAskT : C.slackLinkT);
    title.textContent = waiting ? C.slackWaitT : s.team ? C.slackAskT : C.slackLinkT;
    goT.textContent = s.phase === 'opening' ? C.slackOpening : s.err ? C.slackRetry : s.team ? C.slackAdd : C.slackLink;
    go.disabled = s.phase === 'opening';
    go.hidden = waiting;
    notes.hidden = waiting || !s.team;                 // 누르기 전에 읽고 누르는 것
    more.hidden = !waiting;
    err.hidden = !s.err; err.textContent = s.err;
    next.hidden = s.unified; ack.hidden = !s.unified;
  } };
}

/** 그 AI 의 슬랙 화면 그림 — 실제 화면(2026-12-22 캡처)의 자리와 글을 그대로 따랐다(원준 2026-12-23 «실제 화면하고 너무 다른 거 아니야»). 거기서 누를 단추([연결] · [+ 연결])에만 표시를 단다. */
function aiSlackPageWin(ai: string, logo: () => HTMLElement): HTMLElement {
  const slack = (): HTMLElement => svcTile('slack', '슬랙', true) as HTMLElement;
  const go = (t: string): HTMLElement => el('i', { class: 'cnh-alw-go' }, t, hereMark()) as HTMLElement;
  const gpt = ai === 'codex';
  const line = (d: string): string => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const head = (by: string, ...end: HTMLElement[]): HTMLElement => el('div', { class: 'cnh-alw-h' }, el('span', { class: 'cnh-alw-ic' }, slack()),
    el('span', { class: 'cnh-alw-n' }, el('b', { text: 'Slack' }), el('span', { text: by })), ...end) as HTMLElement;
  const ask = (t: string, hook = false): HTMLElement => el('span', { class: 'cnh-alw-ask' }, hook ? slack() : null, hook ? el('b', { text: 'Slack' }) : null, el('span', { text: t })) as HTMLElement;
  const info = (k: string, v: string): HTMLElement => el('p', {}, el('span', { text: k }), el('b', { text: v })) as HTMLElement;
  const body = gpt ? el('div', { class: 'cnh-alw-b' },
    el('div', { class: 'cnh-alw-side' }, el('b', { text: 'ChatGPT' }), ...([['새 채팅', '<path d="M5 5h7M5 5v14h14v-7M10 14l9-9"/>'], ['스페이스', '<rect x="5" y="8" width="11" height="11" rx="2"/><path d="M9 8V5h10v10h-3"/>'], ['플러그인', '<circle cx="12" cy="12" r="7.500"/><circle cx="12" cy="12" r="2.500"/>'], ['더 보기', '<circle cx="7.500" cy="7.500" r="2.500"/><circle cx="16.500" cy="7.500" r="2.500"/><circle cx="7.500" cy="16.500" r="2.500"/><circle cx="16.500" cy="16.500" r="2.500"/>']] as const)
      .map(([t, d]) => el('span', { 'data-on': t === '플러그인' ? 'true' : null }, svgIcon('', line(d)), t))),
    el('div', { class: 'cnh-alw-main' },
      el('span', { class: 'cnh-alw-path' }, '플러그인', el('i', { text: '›' }), el('b', { text: 'Slack' })),
      head('Slack 제공 • Read and manage Slack', el('span', { class: 'cnh-alw-dots', text: '···' }), go('+ 연결')),
      el('div', { class: 'cnh-alw-art' }, ask('Summarize what mattered most in [channel] over the last 7 days', true), ask('Draft a crisp reply in the same tone as the channel', true))))
    : el('div', { class: 'cnh-alw-b' },
      el('span', { class: 'cnh-alw-path' }, '← 플러그인'),
      head('제작: Slack · Send messages, create canvases, and fetch Slack data', el('span', { class: 'cnh-alw-add', text: '추가' })),
      el('div', { class: 'cnh-alw-2' },
        el('div', { class: 'cnh-alw-main' },
          el('p', { class: 'cnh-alw-say', text: 'Connect to Slack to share messages and create canvases directly to simplify collaboration and boost productivity.' }),
          el('div', { class: 'cnh-alw-art' }, el('div', {}, ask('Draft Sean a message about attending our next startup event')), el('div', {}, ask("Take last week's update and draft jerome a message recapping everything"))),
          el('b', { class: 'cnh-alw-k', text: '커넥터' }),
          el('div', { class: 'cnh-alw-row' }, slack(), el('b', { text: 'Slack' }), el('em', { text: '연결되지 않음' }), go('연결'))),
        el('div', { class: 'cnh-alw-info' }, info('개발자', 'Slack'), info('보안 및 액세스', 'Anthropic에서 검사함'), info('인증', '로그인 필요'), info('등록일', '2025년 11월'))));
  return el('div', { class: 'cnh-tbw cnh-alw', 'data-ai': ai, 'aria-hidden': 'true' }, ...winHead(logo(), AI_BRAND[ai] ?? '', gpt ? 'chatgpt.com' : 'claude.ai'), body) as HTMLElement;
}
export interface AiLinkGuide { node: HTMLElement; paint(s: { ai: string; wait: boolean; hand: boolean; busy: boolean } | null): void }
/** 브라우저 그림 아래의 걸음 카드 — 번호 · 할 일 한 줄 · (있으면) 그 자리의 단추. */
const stepCard = (n: number, text: string, state: 'on' | 'done' | 'wait', ...rest: Array<HTMLElement | null>): HTMLElement =>
  el('li', { class: 'cnh-ts-c', 'data-state': state }, el('i', { class: 'cnh-ts-n', 'aria-hidden': 'true', text: String(n) }), el('b', { text }), ...rest) as HTMLElement;
/**
 * (#6749) 내 AI 계정에 슬랙 연결 안내 — 위는 그 AI 의 슬랙 화면 그림, 아래는 걸음 셋(그 AI 열기 · 연결 누르기 · 슬랙 확인 창에서 허용).
 *  그림은 여는 동안에도 바뀌지 않는다: 슬랙을 그 AI 에 등록하는 일이라는 것이 보여야 한다(슬랙의 허용 화면을 크게 세우면 반대로 읽힌다 — 원준 2026-12-23).
 *  hand — 이 화면이 연결을 확인할 수 없거나 아직 못 봤다: 사람이 [연결했어요, 다음] 으로 넘긴다.
 */
export function teamAiLinkGuide(o: { open(): void; done(): void }): AiLinkGuide {
  const C = TEAM_UI_COPY;
  const node = el('div', { class: 'cnh-sg cnh-al', role: 'group', hidden: true }) as HTMLElement;
  let drawn = '';
  let act: { done: HTMLElement; say: HTMLElement } | null = null;
  const draw = (ai: string, wait: boolean): void => {
    const label = AI_BRAND[ai] ?? '';
    const btn = C.linkBtn[ai] ?? C.linkBtn.claude;
    const logo = (): HTMLElement => svgIcon('cnh-al-logo', AI_LOGO[ai] ?? '');
    node.dataset.phase = wait ? 'wait' : 'ask';
    node.dataset.ai = ai;
    node.setAttribute('aria-label', C.linkAskT(label));
    const [s1, s2, s3] = C.linkSteps(label, btn);
    const go = wait ? el('button', { class: 'cnh-sg-again cnh-ts-b', type: 'button', text: C.slackAgain, onclick: () => o.open() })
      : el('button', { class: 'cnh-sg-go cnh-ts-b', type: 'button', onclick: () => o.open() }, logo(), el('span', { text: C.linkGo(label) }));
    const steps = el('ol', { class: 'cnh-ts' }, stepCard(1, s1, wait ? 'done' : 'on', go as HTMLElement), stepCard(2, s2, wait ? 'on' : 'wait'), stepCard(3, s3, wait ? 'on' : 'wait'));
    act = !wait ? null : { say: el('p', { class: 'cnh-sg-ns', role: 'status' }) as HTMLElement,
      done: el('button', { class: 'cnh-sg-go cnh-al-done', type: 'button', text: C.linkDone, onclick: () => o.done() }) as HTMLElement };
    node.replaceChildren(el('h3', { class: 'cnh-tlh-do', role: 'status', text: wait ? C.linkWaitT(label, btn) : C.linkAskT(label) }), aiSlackPageWin(ai, logo), steps, ...(act ? [act.say, act.done] : []));
  };
  return { node, paint(s) {
    node.hidden = !s;
    if (!s) return;
    const key = `${s.ai}:${s.wait}`;
    if (key !== drawn) { drawn = key; draw(s.ai, s.wait); }   // 같은 그림은 다시 그리지 않는다(누르려던 단추가 바뀌지 않게)
    if (!act) return;
    act.done.hidden = !s.hand;
    act.say.textContent = s.busy ? C.linkBusy : s.hand ? C.linkHand : C.linkAuto;
  } };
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

/** 서버가 리브 설치를 마치는 동안의 오른쪽 칸. 리브가 화면을 조작하지 않으므로 빈 브라우저 창을 세우지 않는다(원준 2026-12-23). */
export function teamWaitPanel(): HTMLElement {
  return el('div', { class: 'cnh-twait', role: 'status', hidden: true }, livWave(), el('b', { text: TEAM_UI_COPY.waitT })) as HTMLElement;
}
/** 축하 색종이 — 아래 양쪽에서 한 번 터지고 끝난다(되풀이하지 않는다 · 움직임 줄이기 설정이면 세우지 않는다). */
export function teamConfetti(): HTMLElement {
  const COLORS = ['#16C79A', '#15233B', '#FFB020', '#FF6B6B', '#7C6CF2', '#8CE3CB'];
  const bits = Array.from({ length: 72 }, (_, i) => {
    const side = i % 2 ? 1 : -1;
    const u = (k: number): number => { const v = Math.sin((i + 1) * 127.1 + k * 311.7) * 43758.5453; return v - Math.floor(v); };   // 정해진 흩어짐 — 그릴 때마다 같은 모양이다
    const x = -side * (6 + u(1) * 44), up = -(38 + u(2) * 56), w = 6 + Math.round(u(3) * 5);
    return el('i', { 'data-side': side > 0 ? 'r' : 'l', style: `--x:${x.toFixed(1)}cqw;--u:${up.toFixed(1)}cqh;--r:${Math.round(360 + u(4) * 900) * (u(5) > .5 ? 1 : -1)}deg;--t:${Math.round(u(6) * 380)}ms;width:${w}px;height:${Math.round(w * (u(7) > .6 ? 1 : 1.8))}px;background:${COLORS[i % COLORS.length]};border-radius:${u(8) > .7 ? '50%' : '2px'}` });
  });
  return el('div', { class: 'cnh-conf', 'aria-hidden': 'true' }, ...bits) as HTMLElement;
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

export type TeamEndStage = 'card' | 'channels' | 'tools' | 'survey' | 'slack';
export interface TeamChannel { id: string; label: string; hint?: string }
/** 채널 목록을 읽은 답 — skip: 고를 것이 없다(이미 골랐다 · 채널이 없다 · 내 슬랙 로그인이 없다) · fail: 못 읽었다. */
export type TeamChannelsSeen = { list: ReadonlyArray<TeamChannel> } | 'skip' | 'fail';
/** 도구 한 칸 — pick: 고를 수 있다 · on: 이미 연결됐다 · off: 지금은 못 고른다. */
export interface TeamTool { key: string; label: string; sub: string; state: 'pick' | 'on' | 'off'; icon: HTMLElement }
export interface TeamToolGroup { title: string; items: TeamTool[] }
export interface TeamEndFlow { node: HTMLElement; stage(): TeamEndStage; go(s: TeamEndStage): void; picks(): string[] }

const CHECK = '<svg viewBox="0 0 16 16"><path d="M3.4 8.4l3 3 6.2-6.6"/></svg>';
/** 검색어로 줄을 거른다 — 낱말이 그대로 든 줄만 남기고, 하나도 없으면 none 을 보인다. */
function filterRows(rows: ReadonlyArray<HTMLElement>, q: string, none: HTMLElement): void {
  const w = q.trim().toLowerCase().replace(/^#/, '');
  for (const r of rows) r.hidden = !!w && !(r.dataset.find ?? '').includes(w);
  none.hidden = rows.some((r) => !r.hidden);
}

/**
 * 끝 흐름 — 사원증 → 읽을 채널 → 쓸 도구 → 유입 설문 → 슬랙에서 부르기. 한 번 만들면 같은 노드를 계속 쓴다(다시 그려도 걸음이 처음으로 돌아가지 않게).
 *  · 채널 — 처음에는 모두 골라 둔다(서버가 연결 직후 공개 채널을 모으기 시작하므로 그것이 지금 상태다). 모두면 null 로 저장한다(나중에 생긴 채널도 읽는다).
 *    고를 것이 없으면 이 장은 서지 않는다. 못 읽었으면 까닭과 [다시 불러오기] · [건너뛰기] 를 낸다.
 *  · 도구 — 가져오기 화면의 줄 그대로다. [연결하기] 를 누르면 같은 창에서 이어서 연결한다(connect). 다 끝나면 설문부터 이어진다(원준 2026-12-23).
 *  · 설문은 누르면 바로 넘어간다(확인 단추 없음). 저장이 실패해도 넘어간다 — 설문 때문에 사람을 붙잡지 않는다.
 */
export function teamEndFlow(o: {
  ws: string; date?: Date; survey(id: string, label: string): void; close(): void; connect?(picks: string[]): Promise<unknown>; start?: TeamEndStage;
  channels?: { load(): Promise<TeamChannelsSeen>; save(ids: string[] | null): Promise<void> };
  tools?(): TeamToolGroup[];
}): TeamEndFlow {
  const C = TEAM_UI_COPY;
  let stage: TeamEndStage = o.start ?? 'card';
  let seen: TeamChannelsSeen | 'loading' = o.channels ? 'loading' : 'skip';
  const chosen = new Set<string>();   // 고른 채널
  const tools = new Set<string>();    // 고른 도구
  const node = el('div', { class: 'cnh-tend' }) as HTMLElement;
  const col = (...kids: unknown[]): HTMLElement => el('div', { class: 'cnh-tend-col' }, ...kids) as HTMLElement;
  const art = (kind: string, ...kids: unknown[]): HTMLElement => el('div', { class: 'cnh-tart', 'data-art': kind, 'aria-hidden': 'true' }, ...kids) as HTMLElement;
  const head = (t: readonly [string, string, string], sub: string): HTMLElement[] => [
    el('h3', { class: 'cnh-tend-t' }, t[0], el('em', { text: t[1] }), t[2]) as HTMLElement, el('p', { class: 'cnh-tend-s', text: sub }) as HTMLElement];
  const groups = (): TeamToolGroup[] => (o.tools?.() ?? []).filter((g) => g.items.length);
  const stages = (): TeamEndStage[] => ['card', ...(seen === 'skip' ? [] : ['channels' as const]), ...(groups().some((g) => g.items.some((t) => t.state === 'pick')) ? ['tools' as const] : []), 'survey', 'slack'];
  const after = (s: TeamEndStage): TeamEndStage => { const all: TeamEndStage[] = ['card', 'channels', 'tools', 'survey', 'slack']; const live = stages(); return all.slice(all.indexOf(s) + 1).find((x) => live.includes(x)) ?? 'slack'; };
  const dots = (): HTMLElement => el('ol', { class: 'cnh-tend-dots', 'aria-hidden': 'true' }, ...stages().map((s) => el('li', { 'data-on': s === stage ? 'true' : 'false' }))) as HTMLElement;
  const find = (label: string): HTMLInputElement => el('input', { class: 'cnh-tpk-find', type: 'search', placeholder: label, 'aria-label': label, autocomplete: 'off' }) as HTMLInputElement;
  const box = (): HTMLElement => svgIcon('cnh-tpk-box', CHECK);

  function readChannels(): void {
    if (!o.channels) return;
    seen = 'loading';
    void o.channels.load().catch(() => 'fail' as const).then((r) => {
      seen = r !== 'skip' && r !== 'fail' && !r.list.length ? 'skip' : r;
      if (seen !== 'skip' && seen !== 'fail') { chosen.clear(); for (const c of (seen as { list: ReadonlyArray<TeamChannel> }).list) chosen.add(c.id); }
      if (stage === 'channels') { if (seen === 'skip') go(after('channels')); else paint(); }
    });
  }
  function paintChannels(): void {
    const title = [el('h3', { class: 'cnh-tend-t', text: C.chT }), el('p', { class: 'cnh-tend-s', text: C.chS })];
    const skip = (): HTMLElement => el('button', { class: 'cnh-tend-skip', type: 'button', 'data-act': 'skip', text: C.chSkip, onclick: () => go(after('channels')) }) as HTMLElement;
    if (seen === 'loading' || seen === 'fail' || seen === 'skip') {
      const bad = seen === 'fail';
      node.replaceChildren(col(...title, el('p', { class: 'cnh-tpk-say', role: 'status', 'data-bad': String(bad), text: bad ? C.chFail : C.chLoading }),
        bad ? el('button', { class: 'cnh-tend-go', type: 'button', 'data-act': 'retry', text: C.chRetry, onclick: () => { readChannels(); paint(); } }) : null, skip(), dots()));
      return;
    }
    const list = seen.list;
    const n = el('b', { 'aria-live': 'polite' }) as HTMLElement;
    const all = el('button', { class: 'cnh-tpk-all', type: 'button', role: 'checkbox' }, el('span', { text: C.chAll }), box()) as HTMLButtonElement;
    const none = el('p', { class: 'cnh-tpk-none', text: C.chNone, hidden: true }) as HTMLElement;
    const err = el('p', { class: 'cnh-tpk-err', role: 'alert', hidden: true, text: C.chSaveFail }) as HTMLElement;
    const go1 = el('button', { class: 'cnh-tend-go', type: 'button', 'data-act': 'next', text: C.chGo }) as HTMLButtonElement;
    const rows = list.map((c) => {
      const r = el('button', { class: 'cnh-tpk-r', type: 'button', role: 'checkbox', 'data-id': c.id, 'data-find': c.label.toLowerCase() },
        el('b', { text: c.label }), el('span', { text: c.hint ?? '' }), box()) as HTMLButtonElement;
      r.onclick = () => { if (chosen.has(c.id)) chosen.delete(c.id); else chosen.add(c.id); sync(); };
      return r;
    });
    const live = (): HTMLButtonElement[] => rows.filter((r) => !r.hidden);
    const sync = (): void => {
      for (const r of rows) r.setAttribute('aria-checked', String(chosen.has(r.dataset.id!)));
      const vis = live();
      all.setAttribute('aria-checked', String(vis.length > 0 && vis.every((r) => chosen.has(r.dataset.id!))));
      all.hidden = !vis.length;
      n.textContent = C.chCount(chosen.size);
      go1.disabled = chosen.size === 0;
    };
    const q = find(C.chFind);
    q.oninput = () => { filterRows(rows, q.value, none); sync(); };
    all.onclick = () => { const vis = live(); const want = !vis.every((r) => chosen.has(r.dataset.id!)); for (const r of vis) if (want) chosen.add(r.dataset.id!); else chosen.delete(r.dataset.id!); sync(); };
    const later = skip(); later.hidden = true;   // 저장이 막혔을 때만 — 그 밖에는 [계속] 하나다
    go1.onclick = () => {
      go1.disabled = true; go1.textContent = C.chSaving; err.hidden = true;
      const ids = list.filter((c) => chosen.has(c.id)).map((c) => c.id);
      void o.channels!.save(ids.length === list.length ? null : ids).then(() => { if (stage === 'channels') go(after('channels')); },
        () => { go1.disabled = false; go1.textContent = C.chGo; err.hidden = false; later.hidden = false; });
    };
    node.replaceChildren(col(...title, q, el('div', { class: 'cnh-tpk' }, el('div', { class: 'cnh-tpk-h' }, n, all), el('div', { class: 'cnh-tpk-l', role: 'group', 'aria-label': C.chT }, ...rows, none)), err, go1, later, dots()));
    sync();
  }
  function paintTools(): void {
    const none = el('p', { class: 'cnh-tpk-none', text: C.tlNone, hidden: true }) as HTMLElement;
    const go1 = el('button', { class: 'cnh-tend-go', type: 'button', 'data-act': 'next', text: C.tlGo, onclick: async () => {
      go1.disabled = true;
      try { await o.connect?.([...tools]); } catch (_) { /* 시작하지 못했으면 다음 장으로 간다 — 가져오기에서 다시 고를 수 있다 */ }
      tools.clear();
      if (stage === 'tools') go(after('tools'));
    } }) as HTMLButtonElement;
    const n = el('p', { class: 'cnh-ttl-n', 'aria-live': 'polite' }) as HTMLElement;
    const names = new Map<string, string>();
    const sync = (): void => { go1.disabled = tools.size === 0; n.textContent = tools.size ? `${C.chCount(tools.size)} · ${[...tools].map((k) => names.get(k) ?? '').filter(Boolean).join(' · ')}` : ''; };
    const secs = groups().map((g) => {
      const items = g.items.map((t) => {
        names.set(t.key, t.label);
        const pick = t.state === 'pick';
        const b = el('button', { class: 'cnh-ttl-c', type: 'button', role: pick ? 'checkbox' : null, 'data-key': t.key, 'data-state': t.state, disabled: pick ? null : true, 'data-find': `${t.label} ${t.sub}`.toLowerCase(),
          'aria-checked': pick ? String(tools.has(t.key)) : null }, t.icon, el('b', { text: t.label }), el('span', { text: t.sub }), pick ? box() : null) as HTMLButtonElement;
        if (pick) b.onclick = () => { if (tools.has(t.key)) tools.delete(t.key); else tools.add(t.key); b.setAttribute('aria-checked', String(tools.has(t.key))); sync(); };
        return b;
      });
      return { items, node: el('section', { class: 'cnh-ttl-g' }, el('p', { class: 'cnh-ttl-t', text: g.title }), el('div', { class: 'cnh-ttl' }, ...items)) as HTMLElement };
    });
    const q = find(C.tlFind);
    q.oninput = () => { filterRows(secs.flatMap((s) => s.items), q.value, none); for (const s of secs) s.node.hidden = s.items.every((i) => i.hidden); };
    const c = col(el('h3', { class: 'cnh-tend-t', text: C.tlT }), el('p', { class: 'cnh-tend-s', text: C.tlS }), q, ...secs.map((s) => s.node), none,
      el('div', { class: 'cnh-ttl-f' }, n, el('button', { class: 'cnh-tend-skip', type: 'button', 'data-act': 'skip', text: C.tlSkip, onclick: () => { tools.clear(); go(after('tools')); } }), go1), dots());
    c.dataset.wide = 'true';
    node.replaceChildren(c);
    sync();
  }
  function paint(): void {
    node.dataset.stage = stage;
    if (stage === 'card') {
      node.replaceChildren(
        el('div', { class: 'cnh-tend-stage' }, el('span', { class: 'cnh-tend-glow', 'aria-hidden': 'true' }), teamIdCard({ ws: o.ws, date: o.date ?? new Date() })),
        el('h3', { class: 'cnh-tend-t cnh-plan-end-t' }, el('em', { text: C.cardKicker }), ' ', el('span', { text: C.cardT(o.ws) })),
        el('p', { class: 'cnh-tend-s cnh-plan-end-s', text: C.cardS }),
        el('button', { class: 'cnh-tend-go', type: 'button', 'data-act': 'next', text: C.cardGo, onclick: () => go(after('card')) }),
        dots(), teamConfetti());
    } else if (stage === 'channels') paintChannels();
    else if (stage === 'tools') paintTools();
    else if (stage === 'survey') {
      //  (원준 2026-12-22 «고도화 수준 끔찍 · 앞이랑 통일성도 엉망») 설문 · 슬랙 안내는 첫 카드와 같은 틀이다: 그림 칸 · 큰 제목 · 한 줄 · 내용 · 단추 하나.
      node.replaceChildren(col(
        art('survey', livFace('cnh-liv-xl'), el('span', { class: 'cnh-tart-q', text: '?' }),
          ...([['linkedin', '링크드인'], ['friend', '지인 추천'], ['search', '검색'], ['youtube', '유튜브']] as const).map(([k, t], i) => el('span', { class: 'cnh-tart-chip', 'data-n': String(i), style: `--i:${i}` }, surveyLogo(k), t))),
        head(C.surveyT, C.surveyS),
        el('div', { class: 'cnh-tsv', role: 'group', 'aria-label': C.surveyT.join('') }, ...C.surveyOpts.map(([id, label]) =>
          el('button', { class: 'cnh-tsv-o', type: 'button', 'data-id': id, onclick: () => { try { o.survey(id, label); } catch (_) { /* 비치명 */ } go('slack'); } },
            surveyLogo(id), el('span', { text: label }), el('i', { 'aria-hidden': 'true' })))),
        el('button', { class: 'cnh-tend-skip', type: 'button', text: C.surveySkip, onclick: () => go('slack') }),
        dots()));
    } else {
      node.replaceChildren(col(
        art('slack', el('div', { class: 'cnh-tart-sl' },
          el('p', { class: 'cnh-tart-ch', text: C.slackCh }),
          el('div', { class: 'cnh-tart-msg' }, livFace('cnh-tmark'), el('p', {}, el('b', {}, C.cardName, el('em', { text: '앱' })), el('span', { text: C.slackHi }))),
          el('div', { class: 'cnh-tart-in' }, el('em', { text: C.slackT[1] }), el('span', { text: ' ' + C.slackAsk }), el('i', {})))),
        head(C.slackT, C.slackS),
        //  슬랙을 열면 처음 설정도 끝난다. 주소는 링크가 연다 — 창을 닫는 일은 그 뒤에 한다(닫으면서 링크를 걷으면 앱이 안 열린다).
        el('a', { class: 'cnh-tend-go cnh-plan-fin', href: 'slack://open', 'data-act': 'slack', text: C.slackGo, onclick: () => { setTimeout(() => o.close(), 300); } }),
        dots()));
    }
  }
  function go(s: TeamEndStage): void { stage = s; paint(); }
  readChannels();   // 사원증을 보는 동안 미리 읽는다
  paint();
  return { node, stage: () => stage, go, picks: () => (stage === 'tools' ? [...tools] : []) };
}
