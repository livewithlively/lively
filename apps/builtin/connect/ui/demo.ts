// demo.ts — 팀 온보딩의 «움직이는 안내»(#6911 · 원준 2026-12-27).
//
//  브라우저에서 만날 화면과 누를 곳을 커서가 움직이며 차례로 보여 주고 되풀이한다. 할 일 단추와 코드 칸은 그림 아래에 늘 함께 있다
//  (원준 2026-12-27 «위에 모션, 아래에는 계속 있던 창에 붙여넣게»). 그림을 보느라 기다리게 하지 않는다.
//
//  화면은 실제 화면을 옮긴 것이다(글 · 배치 · 색): Claude 승인(원준 캡처 2026-12-24) · 인증 코드(platform.claude.com 2026-12-27) ·
//   Claude 로그인, 슬랙 로그인, 슬랙 허용(QA 녹화 2026-12-25). 바뀌면 여기도 맞춘다.
//  그림일 뿐이다 — 누르는 것이 아니다. 화면 읽기 프로그램에는 그림 대신 걸음의 글만 준다(.sr-only).
import { el, svcTile } from '@lively/ui';
import { livFace } from './liv-face.js';

/** 한 박자 — 어느 화면의(scene) 어디를(at) 비추고, 누르는지(click), 누른 뒤 화면이 어떻게 되는지(set = data-st). */
/** zone 을 주면 밝게 남길 자리는 zone, 커서가 설 자리는 at 이다. */
export interface DemoBeat { step: number; scene: string; at: string; zone?: string; say: string; sub?: string; click?: boolean; set?: string; hold?: number }
interface DemoScene { app?: boolean; tab: string; host: string; logo: () => HTMLElement; page: () => HTMLElement }
/** light — 볼 곳만 밝게 두고 나머지 화면은 어둡게 한다. */
export interface DemoPlan { w: number; h: number; steps: number; light?: boolean; scenes: Record<string, DemoScene>; beats: readonly DemoBeat[] }
export interface DemoStage { node: HTMLElement; play(): void; stop(): void }
/** 사람이 하는 차례 — 이제 하기 · 브라우저를 연 뒤. 안내 그림은 둘 다에서 그대로 돈다. */
export type DemoPhase = 'do' | 'out';

const MOVE_MS = 750, PRESS_MS = 260, HOLD_MS = 900, FIRST_MS = 550;

const art = (cls: string, svg: string): HTMLElement => { const n = el('span', { class: cls }) as HTMLElement; n.innerHTML = svg; return n; };
const G = '<svg viewBox="0 0 18 18"><path fill="#4285F4" d="M17.6 9.2c0-.6 0-1.200-.2-1.800H9v3.500h4.800a4.100 4.100 0 0 1-1.800 2.700v2.200h2.900c1.700-1.600 2.700-3.900 2.700-6.600z"/><path fill="#34A853" d="M9 18c2.400 0 4.500-.8 6-2.200l-2.900-2.200a5.400 5.400 0 0 1-8.100-2.900H1v2.300A9 9 0 0 0 9 18z"/><path fill="#FBBC05" d="M4 10.700a5.400 5.400 0 0 1 0-3.400V5H1a9 9 0 0 0 0 8l3-2.300z"/><path fill="#EA4335" d="M9 3.600c1.300 0 2.500.5 3.400 1.300L15 2.300A9 9 0 0 0 1 5l3 2.300A5.400 5.400 0 0 1 9 3.600z"/></svg>';
const APPLE = '<svg viewBox="0 0 16 16"><path fill="currentColor" d="M11.200 8.400c0-1.500 1.200-2.200 1.300-2.300-.7-1-1.800-1.200-2.200-1.200-.9-.1-1.800.6-2.300.6s-1.200-.6-2-.5c-1 0-2 .6-2.500 1.500-1.100 1.900-.3 4.600.7 6.100.5.700 1.100 1.600 1.900 1.500.8 0 1.100-.5 2-.5s1.200.5 2 .5 1.400-.7 1.900-1.500c.6-.8.8-1.600.8-1.700 0 0-1.600-.6-1.600-2.500zM9.700 3.900c.4-.5.700-1.200.6-1.900-.6 0-1.300.4-1.700.9-.4.4-.7 1.100-.6 1.800.6.1 1.300-.3 1.700-.8z"/></svg>';
const TICK = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.500 11.200 7 16 17.500 3.800"/></svg>';
const COPY = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.600" stroke-linejoin="round"><rect x="3" y="3" width="10" height="10" rx="2"/><path d="M15.500 7.500H16A1.500 1.500 0 0 1 17.500 9v7a1.500 1.500 0 0 1-1.500 1.500H9A1.500 1.500 0 0 1 7.500 16v-.5"/></svg>';
const FLAG = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.400" stroke-linejoin="round" stroke-linecap="round"><path d="M3.500 14V2.800h9l-2 3 2 3h-9"/></svg>';
const LOCK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.500" stroke-linecap="round" stroke-linejoin="round"><rect x="3.500" y="7" width="9" height="6.500" rx="1.600"/><path d="M5.500 7V5.200a2.500 2.500 0 0 1 5 0V7"/></svg>';
const ICON: Record<string, string> = {
  me: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.300"><circle cx="8" cy="5.500" r="2.700"/><path d="M3.500 13.500c0-2.500 2-3.800 4.500-3.800s4.500 1.300 4.500 3.800z"/></svg>',
  talk: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.300"><path d="M8 2.200a5.800 5.800 0 1 0 2.600 11l2.700.5-.5-2.600A5.800 5.800 0 0 0 8 2.200z"/></svg>',
  ws: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.300"><rect x="2.200" y="2.200" width="4.600" height="4.600" rx="1"/><rect x="9.200" y="2.200" width="4.600" height="4.600" rx="1"/><rect x="2.200" y="9.200" width="4.600" height="4.600" rx="1"/><rect x="9.200" y="9.200" width="4.600" height="4.600" rx="1"/></svg>',
};
const CURSOR = '<svg viewBox="0 0 16 22" width="30" height="41"><path d="M1.500 1.500v16.200l3.900-3.600 2.600 6 2.900-1.300-2.600-5.800h5.400z" fill="#111" stroke="#fff" stroke-width="1.400" stroke-linejoin="round"/></svg>';

const slackMark = (): HTMLElement => svcTile('slack', '슬랙', true) as HTMLElement;
const slackWord = (): HTMLElement => el('div', { class: 'dm-slack' }, slackMark(), el('b', { text: 'slack' })) as HTMLElement;
const sampleCode = 'x7KpR2mVb9TqLw4nZs8D#9fQ2hYc5JtXe';

// ── Claude ──
const claudeLogin = (logo: () => HTMLElement): HTMLElement => el('div', { class: 'dm-p dm-cl' },
  el('div', { class: 'dm-cl-brand' }, logo(), el('b', { text: 'Claude' })), el('strong', { text: '로그인' }), el('span', { class: 'dm-cl-s', text: '계속하려면 Claude 계정을 사용하세요' }),
  el('div', { class: 'dm-cl-card', 'data-at': 'ways' }, el('i', { class: 'dm-cl-b' }, art('dm-ic', G), 'Google로 계속하기'), el('i', { class: 'dm-cl-b' }, art('dm-ic', APPLE), 'Apple로 계속하기'), el('em', { text: '또는' }),
    el('i', { class: 'dm-cl-in', text: '이메일을 입력하세요' }), el('i', { class: 'dm-cl-go', text: '이메일로 계속하기' }))) as HTMLElement;
const USES = ['Anthropic 프로필 정보에 접근', 'Claude 구독 사용량에 기여', 'Claude Code 세션 액세스', '커넥터 사용 및 관리', '사용자를 대신하여 파일을 업로드합니다', '플러그인 액세스 및 관리', '코딩 세션에 개인정보 보호 설정 적용'];
const claudeAsk = (): HTMLElement => el('div', { class: 'dm-p dm-ask' },
  el('div', { class: 'dm-ask-card' }, el('b', { text: 'Claude Code 앱이 Claude 채팅 계정에 연결하려고 합니다' }),
    el('div', { class: 'dm-ask-uses' }, el('span', { text: '계정은 다음 용도로 사용됩니다:' }), ...USES.map((t) => el('p', {}, art('dm-ic', TICK), t))),
    el('i', { class: 'dm-ask-ok', 'data-at': 'ok', text: '승인' }), el('i', { class: 'dm-ask-no', text: '거절' }))) as HTMLElement;
const claudeCode = (): HTMLElement => el('div', { class: 'dm-p dm-code' },
  el('b', { text: '인증 코드' }), el('span', { text: '다음 내용을 Claude Code 앱에 붙여넣으세요:' }), el('code', { text: sampleCode }),
  el('i', { class: 'dm-code-b', 'data-at': 'copy' }, art('dm-ic', COPY), '코드 복사')) as HTMLElement;
/** 라이블리 창의 코드 칸 — 실제 칸과 같은 글이다(web/ai-login-panel.ts paintGuide). */
const pasteBack = (): HTMLElement => el('div', { class: 'dm-p dm-back' },
  el('div', { class: 'dm-back-card' }, el('p', {}, el('b', { text: '인증 코드' })),
    el('div', { class: 'dm-back-row' }, el('i', { class: 'dm-back-in', 'data-at': 'paste' }, el('s', { text: '복사한 코드를 여기에 붙여넣으세요' }), el('code', { text: sampleCode })), el('i', { class: 'dm-back-put', 'data-at': 'put', text: '확인' })),
    el('span', { class: 'dm-back-ok' }, art('dm-ic', TICK), 'Claude가 연결됐습니다'))) as HTMLElement;

/** Claude 로그인 — 로그인 → 승인 → 코드 복사 → 라이블리에 붙여넣기. title 은 붙여넣을 창의 이름이다(팀 온보딩 · 개인용 리브가 다르다). */
export function claudeDemo(logo: () => HTMLElement, title = '슬랙에 리브 초대하기'): DemoPlan {
  return { w: 700, h: 500, steps: 4,
    scenes: {
      login: { tab: '로그인', host: 'claude.ai', logo, page: () => claudeLogin(logo) },
      ask: { tab: 'Claude', host: 'claude.ai', logo, page: claudeAsk },
      code: { tab: 'Claude', host: 'platform.claude.com', logo, page: claudeCode },
      back: { app: true, tab: title, host: '', logo: () => livFace(), page: pasteBack },
    },
    beats: [
      { step: 1, scene: 'login', at: 'ways', say: 'Google, Apple, 이메일 중 쓰던 방법으로 로그인하세요', hold: 1700 },
      { step: 2, scene: 'ask', at: 'ok', say: '[승인]을 누르세요', click: true },
      { step: 3, scene: 'code', at: 'copy', say: '[코드 복사]를 누르세요', click: true },
      { step: 4, scene: 'back', at: 'paste', say: '라이블리로 돌아와 아래 칸에 코드를 붙여넣으세요', click: true, set: 'done', hold: 1900 },
    ] };
}

// ── ChatGPT ── 로그인 · 계정 고르기는 실제 화면(2026-12-24 캡처)을 옮겼다. 코드를 넣는 화면은 실제 계정으로만 볼 수 있어 단추와 칸만 그린다.
const MS = '<svg viewBox="0 0 18 18"><path fill="#f25022" d="M1 1h7.500v7.500H1z"/><path fill="#7fba00" d="M9.500 1H17v7.500H9.500z"/><path fill="#00a4ef" d="M1 9.500h7.500V17H1z"/><path fill="#ffb900" d="M9.500 9.500H17V17H9.500z"/></svg>';
const TEL = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.400" stroke-linejoin="round"><path d="M3 2.500h2.500l1.200 3-1.500 1.200a8 8 0 0 0 4.100 4.100l1.200-1.500 3 1.200V13a1 1 0 0 1-1 1A10.500 10.500 0 0 1 2 3.500a1 1 0 0 1 1-1z"/></svg>';
const gptSign = (): HTMLElement => el('div', { class: 'dm-p dm-gp' }, el('strong', { text: '다시 오신 걸 환영합니다' }),
  el('div', { class: 'dm-gp-ways', 'data-at': 'ways' }, el('i', { class: 'dm-gp-in', text: '이메일 주소' }), el('i', { class: 'dm-gp-go', text: '계속' }), el('em', { text: '또는' }),
    el('i', {}, art('dm-ic', G), 'Google 계정으로 계속하기'), el('i', {}, art('dm-ic', APPLE), 'Apple 계정으로 계속하기'), el('i', {}, art('dm-ic', MS), 'Microsoft 계정으로 계속하기'), el('i', {}, art('dm-ic', TEL), '휴대 전화 번호로 계속하기'))) as HTMLElement;
const gptPick = (): HTMLElement => el('div', { class: 'dm-p dm-gp' }, el('strong', { text: '다시 오신 걸 환영합니다' }), el('span', { text: 'Codex에서 계속하려면 계정을 선택하세요' }),
  el('div', { class: 'dm-gp-ways' }, el('i', { class: 'dm-gp-me', 'data-at': 'me' }, el('u', { text: '나' }), el('p', {}, el('b', { text: '내 계정' }), el('span', { text: 'name@work-email.com' }))), el('em', { text: '또는' }), el('i', { text: '다른 계정 사용' }))) as HTMLElement;
const gptCode = (logo: () => HTMLElement, personal: boolean): HTMLElement => el('div', { class: 'dm-p dm-gp dm-gp-code' }, logo(), el('strong', { text: '코드 입력' }),
  el('div', { class: 'dm-gp-cells', 'data-at': 'cells' }, ...Array.from(personal ? '••••-••••' : 'K7QD-93LM', (c) => el(c === '-' ? 'em' : 'i', {}, el('s', { text: c })))),
  el('div', { class: 'dm-gp-btns' }, el('i', { text: '취소' }), el('i', { class: 'dm-gp-go', 'data-at': 'ok', text: personal ? '계속' : '허용' }))) as HTMLElement;

/** ChatGPT 로그인 — 로그인(또는 계정 고르기) → 라이블리에 보이는 코드 입력 → 허용. */
export function chatgptDemo(logo: () => HTMLElement, personal = false): DemoPlan {
  return { w: 700, h: 500, steps: 3,
    scenes: {
      sign: { tab: 'ChatGPT', host: 'auth.openai.com', logo, page: gptSign },
      pick: { tab: 'ChatGPT', host: 'auth.openai.com', logo, page: gptPick },
      code: { tab: 'ChatGPT', host: 'auth.openai.com', logo, page: () => gptCode(logo, personal) },
    },
    beats: [
      { step: 1, scene: 'sign', at: 'ways', say: '이메일, Google, Apple 등 쓰던 방법으로 로그인하세요', hold: 1700 },
      { step: 1, scene: 'pick', at: 'me', say: '이미 로그인했으면 내 계정을 누르세요', click: true },
      { step: 2, scene: 'code', at: 'cells', say: personal ? '코드 입력 칸에 복사한 코드를 붙여넣으세요' : '아래에 보이는 코드를 복사해 입력하세요', click: true, set: 'typed', hold: 1500 },
      { step: 3, scene: 'code', at: 'ok', say: personal ? '[계속]을 누르고 승인한 뒤 돌아오세요' : '[허용]을 누르세요', click: true, hold: 1200 },
    ] };
}

// ── 슬랙 ──
/** 로그인 화면의 두 갈래에 붙이는 이름표 — 둘 다 늘 보이고 지금 설명하는 쪽이 민트다(원준 2026-12-27). */
const slackCase = (zone: string, t: string): HTMLElement => el('span', { class: 'dm-case', 'data-zone': zone, text: t }) as HTMLElement;
const slackSign = (): HTMLElement => el('div', { class: 'dm-p dm-sl' }, slackWord(), el('strong', { text: '로그인하려면 이메일 주소를 입력하세요' }), el('span', { class: 'dm-sl-s', text: '또는 다른 방식을 선택해서 로그인하세요.' }),
  el('div', { class: 'dm-sl-form', 'data-at': 'form' }, slackCase('form', '로그인하지 않았을 때'), el('i', { class: 'dm-sl-in', text: 'name@work-email.com' }), el('i', { class: 'dm-sl-go', text: '이메일로 로그인하기' }),
    el('em', { text: '또는 다음으로 로그인' }), el('div', { class: 'dm-sl-two' }, el('i', {}, art('dm-ic', G), 'Google'), el('i', {}, art('dm-ic', APPLE), 'Apple'))),
  el('div', { class: 'dm-sl-mine', 'data-at': 'mine' }, slackCase('mine', '이미 로그인했을 때'), el('b', { class: 'dm-sl-had', text: '이미 로그인하셨네요!' }),
    el('div', { class: 'dm-sl-ws' }, el('u', { text: '우' }), el('p', {}, el('b', { text: '우리 팀' }), el('span', { text: 'our-team.slack.com' })), el('i', { 'data-at': 'open', text: '열기' })))) as HTMLElement;
const slackRow = (icon: string, t: string): HTMLElement => el('p', {}, art('dm-ic', ICON[icon]), t, el('s')) as HTMLElement;
const slackAllow = (): HTMLElement => el('div', { class: 'dm-p dm-al' }, el('header', {}, slackWord()),
  el('section', {},
    el('div', { class: 'dm-al-l' }, el('span', { class: 'dm-al-app' }, el('i')), el('strong', { text: 'Slack에 Lively 액세스 허용' }), el('span', { class: 'dm-al-flag' }, art('dm-ic', FLAG), 'Slack에서 승인하지 않은 앱', el('u', { text: '?' })),
      el('b', { text: '어디에서 Lively 앱을 사용하고 싶으세요?' }), el('span', { class: 'dm-al-sel', 'data-at': 'team' }, el('i'), '우리 팀', el('em'))),
    el('div', { class: 'dm-al-r' }, el('div', { class: 'dm-al-box' },
      el('b', { text: 'Lively 앱이 볼 수 있는 정보' }), slackRow('me', '나에 관한 콘텐츠와 정보'), slackRow('talk', '채널과 대화에 관한 콘텐츠와 정보'), slackRow('ws', '내 워크스페이스에 관한 콘텐츠와 정보'),
      el('b', { text: 'Lively 앱이 취할 수 있는 작업' }), slackRow('me', '내 작업 수행'), slackRow('talk', '채널과 대화에서 작업 수행')),
      el('div', { class: 'dm-al-btns' }, el('i', { text: '취소' }), el('i', { class: 'dm-al-ok', 'data-at': 'ok', text: '허용' }))))) as HTMLElement;
/** [허용] 뒤 브라우저에 뜨는 라이블리의 결과 화면(web/lib/relay-return.ts). */
const slackDone = (): HTMLElement => el('div', { class: 'dm-p dm-done' }, livFace(), el('strong', { text: '슬랙 연결을 마쳤어요' }), el('span', { text: '앱으로 돌아가면 다음 단계로 이어져요.' }), el('i', { 'data-at': 'app', text: '앱으로 돌아가기' })) as HTMLElement;

/** 슬랙에 Lively 추가 — 로그인(두 갈래를 같은 무게로) → 허용 → 앱으로 돌아가기. */
export function slackDemo(): DemoPlan {
  return { w: 960, h: 560, steps: 3, light: true,
    scenes: {
      sign: { tab: '로그인 | Slack', host: 'slack.com', logo: slackMark, page: slackSign },
      allow: { tab: 'Slack', host: 'slack.com', logo: slackMark, page: slackAllow },
      done: { tab: 'Lively', host: 'lvly.io', logo: () => livFace(), page: slackDone },
    },
    beats: [
      { step: 1, scene: 'sign', at: 'form', say: '로그인하지 않았으면 위쪽에서 로그인하세요', hold: 2000 },
      { step: 1, scene: 'sign', at: 'open', zone: 'mine', say: '이미 로그인했으면 아래쪽 우리 팀의 [열기]를 누르세요', click: true, hold: 1900 },
      { step: 2, scene: 'allow', at: 'team', say: '우리 팀 슬랙이 맞는지 확인하세요', hold: 700 },
      { step: 2, scene: 'allow', at: 'ok', say: '[허용]을 누르세요', click: true },
      { step: 3, scene: 'done', at: 'app', say: '[앱으로 돌아가기]를 누르세요', click: true, hold: 1300 },
    ] };
}

// ── 개인용 리브(#6584) ── 슬랙 초대를 수락하고(내 활동 → 워크스페이스 고르기 → 확인), 리브와 둘이 쓰는 채널에 확인 코드를 보낸다.
//  순서는 슬랙 도움말 «Slack Connect 채널 초대 수락» 을 따랐다. 메일과 슬랙의 글은 언어와 회사 설정마다 달라 배치만 그린다.
const lockIc = (): HTMLElement => art('dm-ic', LOCK);
const inviteNotice = (channel: string): HTMLElement => el('div', { class: 'dm-p dm-ml' },
  el('div', { class: 'dm-ml-card' }, slackWord(), el('strong', { text: 'Liv가 채널에 초대했습니다' }),
    el('p', { class: 'dm-ml-ch' }, lockIc(), el('b', { text: channel }), el('span', { text: '나와 리브만 있는 비공개 채널' })),
    el('i', { class: 'dm-ml-ok', 'data-at': 'ok', text: '수락' }))) as HTMLElement;
const inviteTeam = (): HTMLElement => el('div', { class: 'dm-p dm-cx' }, slackWord(), el('strong', { text: '채널을 넣을 워크스페이스를 고르세요' }),
  el('div', { class: 'dm-cx-ws', 'data-at': 'team' }, el('i'), el('u', { text: '우' }), el('p', {}, el('b', { text: '우리 회사' }), el('span', { text: 'our-company.slack.com' }))),
  el('span', { class: 'dm-cx-s', text: '회사 설정에 따라 관리자가 승인한 뒤 채널이 열립니다' }),
  el('i', { class: 'dm-cx-ok', 'data-at': 'ok', text: '다음' })) as HTMLElement;
const invitePrivacy = (channel: string): HTMLElement => el('div', { class: 'dm-p dm-cx' },
  slackWord(), el('strong', { text: '초대 수락' }),
  el('p', { class: 'dm-ml-ch' }, lockIc(), el('b', { text: channel })),
  el('div', { class: 'dm-cx-ws', 'data-at': 'privacy' }, el('i'),
    el('p', {}, el('b', { text: '비공개' }), el('span', { text: '특정 사람만 참여 가능' }))),
  el('span', { class: 'dm-cx-s', text: '무료 슬랙에서는 체험을 시작할지 먼저 확인하세요.' }),
  el('i', { class: 'dm-cx-ok', 'data-at': 'ok', text: '수락' })) as HTMLElement;
const livRoom = (channel: string): HTMLElement => el('div', { class: 'dm-p dm-rm' },
  el('div', { class: 'dm-rm-side' }, el('b', { text: '우리 회사' }), el('em', { text: '채널' }), el('i', { text: '# 공지' }), el('i', { text: '# 업무' }),
    el('em', { text: '외부 연결' }), el('i', { class: 'dm-rm-on', 'data-at': 'room' }, lockIc(), channel)),
  el('div', { class: 'dm-rm-main' }, el('div', { class: 'dm-rm-h' }, lockIc(), el('b', { text: channel }), livFace(), el('span', { text: '나와 리브' })),
    el('div', { class: 'dm-rm-msg' }, el('u', { text: '나' }), el('p', {}, el('b', { text: '나' }), el('span', { text: 'LIV-3c9e…a71f' }))),
    el('div', { class: 'dm-rm-in', 'data-at': 'in' }, el('s', { text: '메시지 보내기' }), el('i', { 'data-at': 'send', text: '보내기' })))) as HTMLElement;

/** 슬랙의 초대 수락 — 내 활동 → 워크스페이스 고르기 → 확인. */
export function inviteDemo(channel = 'liv-7f3a92c1'): DemoPlan {
  return { w: 960, h: 560, steps: 3, light: true,
    scenes: {
      privacy: { tab: 'Slack', host: 'app.slack.com', logo: slackMark, page: () => invitePrivacy(channel) },
      mail: { tab: '내 활동', host: 'app.slack.com', logo: slackMark, page: () => inviteNotice(channel) },
      team: { tab: 'Slack', host: 'slack.com', logo: slackMark, page: inviteTeam },
    },
    beats: [
      { step: 1, scene: 'mail', at: 'ok', say: '내 활동에서 수락을 누르세요', click: true, hold: 1200 },
      { step: 2, scene: 'team', at: 'team', say: '내가 쓰는 회사 슬랙을 고르세요', hold: 1300 },
      { step: 2, scene: 'team', at: 'ok', say: '채널 이름을 그대로 두고 다음을 누르세요', click: true, hold: 1300 },
      { step: 3, scene: 'privacy', at: 'privacy', say: '비공개인지 확인하세요', hold: 1300 },
      { step: 3, scene: 'privacy', at: 'ok', say: '초대를 수락하고 이 화면으로 돌아오세요', click: true, hold: 1300 },
    ] };
}

/** 확인 코드 보내기 — 새로 생긴 리브 채널 → 코드 붙여넣기 → 보내기. */
export function codeDemo(channel = 'liv-7f3a92c1'): DemoPlan {
  return { w: 960, h: 560, steps: 2, light: true,
    scenes: { room: { tab: 'Slack', host: 'slack.com', logo: slackMark, page: () => livRoom(channel) } },
    beats: [
      { step: 1, scene: 'room', at: 'room', say: '슬랙에 새로 생긴 리브 채널을 여세요', click: true, hold: 1300 },
      { step: 2, scene: 'room', at: 'in', say: '아래 코드를 붙여넣고 보내세요', click: true, set: 'sent', hold: 2000 },
    ] };
}

/** 한 바퀴에 걸리는 시간(ms) — 시험이 너무 길어지지 않게 지킨다. */
export const demoLength = (p: DemoPlan): number => p.beats.reduce((n, b) => n + FIRST_MS + MOVE_MS + (b.click ? PRESS_MS : 0) + (b.hold ?? HOLD_MS), 0);

/**
 * 무대를 세운다. 화면은 확대하거나 줄이지 않고 가만히 둔다. 커서와 누를 곳의 테두리만 움직인다(원준 2026-12-27 «확대 축소 정신사나워»).
 *  문서에 붙은 뒤 play() 를 부른다 — 떼면 스스로 멈춘다.
 *  움직임 줄이기 설정이면 커서가 미끄러지지 않고 누를 곳에 바로 선다(connect.css).
 */
export function demoStage(plan: DemoPlan): DemoStage {
  const tab = el('span', { class: 'dm-tab' }) as HTMLElement, host = el('b') as HTMLElement;
  const chrome = el('div', { class: 'dm-chrome' }, el('div', { class: 'dm-bar' }, el('i'), el('i'), el('i'), tab), el('div', { class: 'dm-addr' }, art('dm-ic', LOCK), host)) as HTMLElement;
  const page = el('div', { class: 'dm-page' }) as HTMLElement, spot = el('span', { class: 'dm-spot' }) as HTMLElement, cur = art('dm-cur', CURSOR);
  const cam = el('div', { class: 'dm-cam' }, chrome, page, spot, cur) as HTMLElement;
  const box = el('div', { class: 'dm-box', 'data-app': 'false', 'data-light': plan.light ? 'true' : 'false', style: `width:${plan.w}px;height:${plan.h}px` }, cam) as HTMLElement;
  const dots = el('div', { class: 'dm-dots' }, ...Array.from({ length: plan.steps }, (_, n) => el('button', { type: 'button', 'aria-label': `${n + 1}단계 안내 보기`, onclick: () => jump(n + 1) }))) as HTMLElement;
  const fit = el('div', { class: 'dm-fit', style: `aspect-ratio:${plan.w} / ${plan.h}` }, box) as HTMLElement;
  const say = el('p', { class: 'dm-say' }) as HTMLElement;
  const art0 = el('div', { class: 'dm-art', }, el('div', { class: 'dm-pic', 'aria-hidden': 'true' }, say, fit), dots) as HTMLElement;
  const node = el('div', { class: 'dm' }, el('ol', { class: 'sr-only' }, ...plan.beats.map((b) => el('li', { say: b.sub ? `${b.say}. ${b.sub}` : b.say }))), art0) as HTMLElement;
  let run = 0, shown = '', timer: ReturnType<typeof setTimeout> | undefined;
  const scale = (): void => { const w = fit.clientWidth, h = fit.clientHeight; if (w && h) box.style.setProperty('--dm-k', String(Math.min(w / plan.w, h / plan.h, 1.3))); };
  //  창 크기뿐 아니라 아래 칸(코드 · 오류 글)이 늦게 서도 자리가 바뀐다 — 그림의 자리를 직접 본다.
  const seen = typeof ResizeObserver === 'function' ? new ResizeObserver(() => scale()) : null;
  const show = (name: string): void => {
    if (shown === name) return;
    const s = plan.scenes[name]; shown = name;
    box.dataset.app = s.app ? 'true' : 'false';
    tab.replaceChildren(s.logo(), el('span', { text: s.tab })); host.textContent = s.host;
    delete page.dataset.st; delete page.dataset.zone; page.replaceChildren(s.page());
    spot.style.transition = 'none'; spot.dataset.on = 'false';   // 앞 화면에서 비추던 자리가 새 화면 위에 남지 않게
  };
  /** 비출 곳의 자리 — 줄인 배율을 되돌려 무대 좌표로 읽는다. */
  const seat = (at: string): { x: number; y: number; w: number; h: number } | null => {
    const t = page.querySelector<HTMLElement>(`[data-at="${at}"]`); if (!t) return null;
    const b = cam.getBoundingClientRect(), r = t.getBoundingClientRect(), k = b.width / plan.w || 1;
    return { x: (r.left - b.left) / k, y: (r.top - b.top) / k, w: r.width / k, h: r.height / k };
  };
  const aim = (b: DemoBeat): void => {
    const z = seat(b.zone ?? b.at), c = seat(b.at), pad = 7; if (!z || !c) return;
    page.dataset.zone = b.zone ?? b.at;
    Object.assign(spot.style, { left: `${z.x - pad}px`, top: `${z.y - pad}px`, width: `${z.w + pad * 2}px`, height: `${z.h + pad * 2}px` });
    cur.style.transform = `translate(${c.x + c.w * 0.62}px, ${c.y + c.h * 0.58}px)`;
  };
  const step = (i: number, my: number): void => {
    const wait = (ms: number, f: () => void): void => { timer = setTimeout(() => { if (my !== run) return; if (!node.isConnected) { stop(); return; } f(); }, ms); };
    if (i >= plan.beats.length) { shown = ''; cur.dataset.on = 'false'; wait(500, () => step(0, my)); return; }
    const b = plan.beats[i]; show(b.scene); scale();
    say.replaceChildren(el('i', { text: String(b.step) }), el('b', { say: b.say }), el('span', { say: b.sub ?? '' }));
    node.dataset.beat = String(i);
    Array.from(dots.children).forEach((d, n) => { (d as HTMLElement).dataset.st = n + 1 < b.step ? 'done' : n + 1 === b.step ? 'now' : ''; });
    if (!plan.light) spot.dataset.on = 'false';   // 같은 화면 안에서는 밝은 자리가 옮겨 갈 뿐 꺼졌다 켜지지 않는다
    delete cur.dataset.press;
    wait(FIRST_MS, () => { scale(); cur.dataset.on = 'true'; spot.style.transition = ''; spot.dataset.on = 'true'; aim(b); wait(MOVE_MS, () => {
      const after = (): void => { delete cur.dataset.press; if (b.set) page.dataset.st = b.set; wait(b.hold ?? HOLD_MS, () => step(i + 1, my)); };
      if (!b.click) { after(); return; }
      cur.dataset.press = 'true'; wait(PRESS_MS, after);
    }); });
  };
  /** 진행 막대를 누르면 그 단계의 처음부터 다시 보여 준다. */
  function jump(n: number): void { clearTimeout(timer); run += 1; shown = ''; cur.dataset.on = 'false'; step(plan.beats.findIndex((b) => b.step === n), run); }
  function stop(): void { run += 1; clearTimeout(timer); seen?.disconnect(); window.removeEventListener('resize', scale); }
  return { node, stop,
    play() { stop(); shown = ''; seen?.observe(fit); window.addEventListener('resize', scale); step(0, run); } };
}
