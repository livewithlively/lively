// personal.ts — 개인용 리브의 온보딩 창(#6584). 회사 슬랙에 앱을 설치하지 않고, 라이블리 슬랙의 비공개 채널에서 리브와 둘이 이야기한다.
//
//  원준 2026-12-31 «우리 슬랙 온보딩 마법사 디자인이랑 완전 다르고 리브도 한군데에도 없거든?» — 팀 온보딩(app.ts · team.ts)과 같은 창에 같은 부품으로 그린다:
//   흐린 슬랙(team-backdrop) 위의 창 · 머리의 세 칸 막대와 퍼센트 · 왼쪽의 지금 할 일과 목록 · 오른쪽의 움직이는 안내(demo.ts) · 끝의 사원증. 장마다 리브가 있다.
//  이 파일은 가져오기 앞뒤의 장(첫 카드 · AI 고르기 · 채널 초대 · 코드 확인 · 끝)을 맡는다. AI 로그인과 슬랙 대화 가져오기는 종전 창(app.ts)이 같은 모양으로 한다.
//  어디까지 왔는지는 서버의 phase 가 정본이다. 확인 코드만 이 화면이 들고 있다(서버는 코드의 해시만 안다).
import { confirmDialog, el } from '@lively/ui';
import { codeDemo, type DemoPlan, type DemoStage, demoStage, inviteDemo } from './demo.js';
import { livFace, livWave, teamConfetti, teamIdCard } from './team.js';
import { teamBackdrop } from './team-backdrop.js';

export type Provider = 'claude' | 'chatgpt';
export interface PersonalView {
  on: boolean;
  phase?: string;
  email?: string;
  connected?: Partial<Record<Provider, boolean>>;
  code?: string;
  error?: string;
  inviteReason?: string;
  inviteUncertain?: boolean;
  channelName?: string;
  channel?: string;
  slackTeam?: string;
  invitedTeam?: string;
  provider?: Provider;
  direct?: boolean;
  channelStep?: boolean;
  needsDisconnect?: boolean;
  statusUnavailable?: boolean;
  stopFailed?: boolean;
  sourceCount?: number;
  selected?: number[];
  listing?: {
    phase: 'idle' | 'checking' | 'listing' | 'choose' | 'saving' | 'error';
    review?: string; direct?: boolean; loginAgain?: boolean; rooms?: { id: number; name: string; private: boolean }[]; error?: string;
  };
  identifyUrl?: string;
  receiver?: { id: string; label: string; viaEmail?: boolean };
}
type Action = 'status' | 'prepare' | 'invite' | 'code' | 'disconnect' | 'useEmail' | 'findRooms' | 'roomStatus' | 'selectRooms';

/** 가져오기 창(app.ts)도 이 글을 쓴다 — 창 이름 · 막대 · 목록이 앞뒤 장과 같게. */
export const PERSONAL_COPY = {
  sheet: '내 슬랙에서 리브와 일하기',
  bar: ['AI 계정', '내 슬랙 대화', '리브 채널'],
  rowAi: 'AI 계정 연결', rowSlack: '내 슬랙 대화 가져오기', rowRoom: '리브와 쓸 채널 열기',
  mine: '내가 할 일', idle: '나머지는 리브가 합니다', chips: ['대화 확인', '먼저 제안하기', '결과물 완성'],
  askSafe: ['고른 것은 언제든 바꿀 수 있어요.', '회사에서 허용한 대화만 골라 주세요.'],
  manage: '개인용 리브',
  doneT: '슬랙 대화를 가져올 준비를 마쳤어요', doneS: '이제 리브와 둘이 쓸 채널을 만들어요.', doneGo: '다음',
  skipT: '아직 연결을 마치지 않았어요', skipS: '리브가 답하려면 AI 계정과 내 슬랙 대화가 모두 필요해요.', skipGo: 'AI 계정부터 다시 하기',
} as const;

const C = {
  nowMe: '지금 할 일', nowAi: '리브가 하는 중', step: { done: '완료', turn: '내 차례', doing: '하는 중', wait: '대기' } as Record<string, string>,
  pct: '전체', prev: '이전', close: '닫기',
  introT: '내 슬랙에서 리브와 둘이 이야기해요', introS: '내가 할 일과 팀이 놓칠 수 있는 일을 찾아 내게만 먼저 알려줘요.', introGo: '시작하기',
  pickT: '리브가 쓸 AI 계정을 골라 주세요', pickS: '리브가 대화를 읽고 답할 때 써요. 슬랙 연결이 허용된 구독 계정을 골라 주세요.',
  pickH: '어느 AI 계정으로 일할까요?', pickP: '슬랙 대화를 가져오기 전에 공유 범위를 확인해 주세요.', pickGo: '동의하고 연결',
  plan: { claude: 'Pro, Max, Team 구독', chatgpt: 'Plus, Pro, Business 등' } as Record<Provider, string>,
  pickOk: [
    ['선택한 AI는', '내 권한으로 슬랙을 읽어요. 고른 채널의 대화는 주기적으로 개인 라이블리에 저장돼요.'],
    ['동료의 글도', '포함돼요. 회사가 허용한 채널만 고르세요. 팀 채널에는 가입 인사나 답변을 올리지 않아요.'],
    ['슬랙 관리자는', 'Claude나 ChatGPT를 설치하면 활동 로그에서 앱 이름과 설치한 사람의 이름, 이메일, 설치 시각을 볼 수 있어요.'],
    ['관리자나 승인 담당 채널에', '회사 설정에 따라 내 이름과 앱 정보가 담긴 승인 요청이 갈 수 있어요.'],
  ] as const,
  pickAgain: '이미 연결했어요', pickStill: '연결된 슬랙을 찾지 못했어요. 쓰는 AI 계정을 골라 다시 연결해 주세요.',
  askT: '리브와 쓸 채널을 만들어요', askS: (p: Provider): string => `리브가 ${p === 'chatgpt' ? 'ChatGPT' : 'Claude'}로 답해요. 동의하면 슬랙 초대를 보내요.`,
  askH: '누가 어떤 내용을 볼 수 있나요?', askGo: '동의하고 초대 받기',
  askOk: (mail: string, receiver?: string) => [
    ['초대받을 계정은', (receiver || mail) + '입니다. 수락하면 리브 운영팀에 내 이름과 소속이 보일 수 있어요.'],
    ['관리자나 승인 담당 채널에', '회사 승인이 필요할 때 초대 정보가 보여요. 질문과 답변은 보내지 않아요.'],
    ['나와 리브의 비공개 채널에만', '질문과 답변, 팀이 놓친 일을 올려요. 다른 사람이 들어오면 리브는 멈추지만 그 사람이 이전 글을 볼 수 있어요.'],
    ['라이블리 계정 서버는', '질문과 답변, 제안문을 암호화해 한 시간 보관해요. 실행을 요청하면 제안문 사본은 요청 시점부터 답변 준비까지 최대 한 시간 더 보관해요. 제안 종류와 근거 글 번호는 암호화 없이 두 시간 보관해요. 개인 공간 자료와 AI 작업 기록은 따로 남아요.'],
    ['양쪽 조직의 보관 정책과 권한에 따라', '비공개 대화도 내보내기 대상이 될 수 있어요.'],
    ['무료 슬랙은', '수락할 때 체험이나 요금제 변경이 필요할 수 있어요. 리브가 결제하거나 요금제를 바꾸지 않아요.'],
  ] as const,
  livA: '제품팀이 말한 출시일은 금요일인데, 공지에는 목요일로 적혀 있어요. 두 일정을 비교해 드릴게요.', app: '앱',
  roomName: 'liv-7f3a92c1', roomWho: '나와 리브의 대화 예시',
  makeT: '리브가 채널을 만들고 있어요', makeS: '잠시만 기다려 주세요.',
  getT: '슬랙에서 초대를 수락해 주세요', getS: (mail: string): string => `‘내 활동’에 초대가 안 보이면 ${mail} 메일함을 확인해 주세요. 수락한 뒤 여기로 돌아오세요.`,
  getH: '슬랙 ‘내 활동’에서 리브의 초대를 찾으세요', getGo: '초대를 수락했어요', getNs: '채널 이름을 그대로 두고 비공개로 수락하세요. 관리자 승인이 필요하면 승인 후 가져오기에서 개인용 리브를 열어 주세요.', getOut: '승인을 기다리는 동안 라이블리 쓰기', getAgain: '초대 다시 받기',
  codeT: '리브 채널에 코드를 보내 주세요', codeS: '내 슬랙 계정이 맞는지 확인하는 코드예요. 보내면 다음 화면으로 저절로 넘어가요.',
  codeH: '코드를 복사해 리브 채널에 보내세요', codeGo: '코드 복사', codeCopied: '복사했어요', codeNs: '리브와 둘만 있는 비공개 채널인지 확인해 주세요. 코드는 10분 동안 한 번만 쓸 수 있어요.', codeNew: '새 코드 받기', codeOld: '코드의 사용 시간이 지났어요. 새 코드를 받아 주세요.',
  codeCopyFail: '코드를 복사하지 못했어요. 코드를 직접 선택해 복사해 주세요.',
  checkT: '리브가 코드를 확인하고 있어요', checkS: '확인이 끝나면 바로 이야기할 수 있어요.',
  endK: '연결을 마쳤어요', endT: '리브가 슬랙에서 먼저 알려드려요',
  endS: (name?: string) => `내가 도울 일이나 팀이 놓친 일을 찾으면 ${name ? '비공개 채널 ' + name : '초대를 수락한 비공개 채널'}에 알려드려요. 제안 아래 단추를 누르면 결과를 답글로 받아요. 궁금한 점이나 ‘알림 설정 일정이 바뀌면 알려줘’처럼 원하는 조건도 적어 보세요.`,
  endGo: '시작하기', endRole: '나와 일하는 AI 동료',
  failT: '초대를 보내지 못했어요', failS: '슬랙 초대가 완료되지 않았어요. 받는 계정을 확인하고 다시 시도해 주세요.', failGo: '다시 시도하기',
  offT: '지금은 초대를 보낼 수 없어요', offS: '라이블리의 슬랙 초대 기능이 아직 켜지지 않았어요. 가져온 슬랙 대화는 라이블리에서 바로 쓸 수 있어요.', offGo: '다시 확인하기',
  stopT: '리브와의 대화를 멈췄어요', stopS: '채널에 있는 사람이나 소속이 처음과 달라져서, 내 자료가 다른 사람에게 보이지 않게 멈췄어요. 연결을 풀고 새 초대를 받아 주세요.', stopGo: '연결을 풀고 새로 시작하기',
  out: '라이블리로 가기', cut: '연결 해제', stopReading: '자료 가져오기 중단',
  newT: '초대를 새로 받을까요?', newL: ['지금 받은 초대와 개인용 리브의 자료 수집을 중단해요. 채널을 다시 고르고 동의하면 새 초대를 보내요.'], newGo: '새로 받기',
  cutT: '리브와의 연결을 풀까요?', cutL: ['리브가 답변과 알림을 멈춰요. 개인용 리브에서 새로 켠 채널은 더 가져오지 않아요. 기존 슬랙 채널, 이미 저장한 자료, 따로 연결한 앱은 그대로 남아요.'], cutGo: '연결 해제', cutBack: '그대로 두기',
  err: '연결 상태를 확인하지 못했어요. 잠시 후 다시 시도해 주세요.',
} as const;

type Screen = 'intro' | 'pick' | 'rooms' | 'ask' | 'making' | 'accept' | 'code' | 'check' | 'end' | 'failed' | 'off' | 'stopped';
/** 왼쪽 목록과 막대에서 지금 칸(0 AI 계정 · 1 내 슬랙 대화 · 2 리브 채널) · 그 칸이 찬 정도 · 전체 퍼센트. 가져오기 창(app.ts)의 두 칸은 40% 까지 센다. */
const AT: Record<Screen, readonly [number, number, number]> = {
  intro: [0, 0, 3], pick: [0, .2, 3], rooms: [1, .45, 32], ask: [2, .1, 45], making: [2, .25, 55], accept: [2, .4, 65], code: [2, .7, 82], check: [2, .9, 95],
  end: [3, 1, 100], failed: [2, .1, 45], off: [2, .1, 45], stopped: [2, .1, 45],
};
const FULL: ReadonlySet<Screen> = new Set(['end', 'failed', 'off', 'stopped']);
/** 서버를 다시 보는 간격 — 초대를 만드는 중 · 코드를 기다리는 중에만 본다. */
const LOOK_MS = 4000;
/** 코드의 수명(계정 서버 personal.ts 와 같다). 끝나기 조금 전에 새 코드를 권한다. */
const CODE_MS = 10 * 60_000 - 15_000;

const CHECK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.500l3 3 6-7"/></svg>';
const LOCK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.500" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.500" y="7" width="9" height="6.500" rx="1.600"/><path d="M5.500 7V5.200a2.500 2.500 0 0 1 5 0V7"/></svg>';
const svg = (cls: string, body: string): HTMLElement => { const n = el('span', { class: cls, 'aria-hidden': 'true' }) as HTMLElement; n.innerHTML = body; return n; };   // 정적 문자열

/** 막대 한 칸 — app.ts teamBar 와 같은 모양. */
export function personalBar(at: number, ratio: number): HTMLElement[] {
  return PERSONAL_COPY.bar.map((name, i) => {
    const st = i < at ? 'done' : i === at ? 'now' : 'todo';
    const bar = el('i', { 'aria-hidden': 'true' }) as HTMLElement;
    bar.style.setProperty('--w', `${st === 'done' ? 100 : st === 'now' ? Math.min(96, Math.max(6, Math.round(ratio * 100))) : 0}%`);
    return el('li', { class: 'cnh-tb', 'data-state': st, 'aria-current': st === 'now' ? 'step' : null }, el('span', { text: name }), bar) as HTMLElement;
  });
}
/** 왼쪽 아래의 리브 상자 — chip 앞은 끝난 일, chip 은 지금 하는 일(-1 이면 아직). */
export function personalLivBox(chip = -1): HTMLElement {
  return el('div', { class: 'cnh-tai-list' }, el('div', { class: 'cnh-tai cnh-plan-i', 'data-state': chip >= 0 && chip < 3 ? 'doing' : 'wait' },
    el('div', { class: 'cnh-tai-h' }, livFace('cnh-tai-mk'), el('b', { text: PERSONAL_COPY.idle })),
    el('div', { class: 'cnh-tai-cs' }, ...PERSONAL_COPY.chips.map((t, i) => {
      const n = el('span', { class: 'cnh-tai-c', 'data-state': i < chip ? 'done' : i === chip ? 'now' : 'wait' }) as HTMLElement;
      if (i < chip) n.innerHTML = CHECK;
      n.append(t); return n;
    })))) as HTMLElement;
}
/** 왼쪽 목록의 한 줄 — app.ts paintTeamPlan 의 줄과 같은 모양. */
export function personalRow(name: string, state: 'done' | 'turn' | 'doing' | 'wait'): HTMLElement {
  return el('li', { class: 'cnh-plan-i cnh-tp', 'data-state': state, 'aria-current': state === 'turn' || state === 'doing' ? 'step' : null },
    state === 'done' ? svg('cnh-tp-mk', CHECK) : el('span', { class: 'cnh-tp-mk', 'aria-hidden': 'true' }),
    el('span', { class: 'cnh-plan-txt' }, el('span', { class: 'cnh-plan-nm', text: name })), el('span', { class: 'cnh-plan-st', text: C.step[state] })) as HTMLElement;
}
/** 가운데 한 장 — 리브 · 큰 글 · 한 줄 · 단추. 막힌 까닭을 말할 때는 시무룩한 리브가 선다. */
export function personalCard(o: { sad?: boolean; t: string; s: string; go: string; onGo: () => void; skip?: string; onSkip?: () => void; extra?: HTMLElement | null; err?: string }): HTMLElement {
  const face = o.sad ? el('span', { class: 'cnh-liv cnh-tneed-liv', 'aria-hidden': 'true' }, el('img', { src: 'media/liv-sad.webp', alt: '', draggable: 'false' })) as HTMLElement : livFace('cnh-tneed-liv');
  return el('div', { class: 'cnh-tend cnh-tneed' }, face, el('h3', { class: 'cnh-tend-t', text: o.t }), el('p', { class: 'cnh-tend-s', text: o.s }),
    o.err ? el('p', { class: 'cnh-sg-err', role: 'alert', text: o.err }) : null,
    el('button', { class: 'cnh-tend-go', type: 'button', 'data-act': 'go', text: o.go, onclick: () => o.onGo() }),
    o.skip ? el('button', { class: 'cnh-tend-skip', type: 'button', 'data-act': 'skip', text: o.skip, onclick: () => o.onSkip?.() }) : null, o.extra ?? null) as HTMLElement;
}

export interface PersonalPanel {
  /** managed — 가져오기 화면의 단추로 연 창이다(닫을 수 있다). 처음 설정이면 끝까지 이어진다. */
  open(view: PersonalView, o: { managed: boolean; chooseAi?: boolean; pendingLogin?: Provider }): void;
  resumeLogin(confirmed: (provider: Provider) => boolean): Promise<void>;
  close(): void;
  readonly node: HTMLElement;
}

export function personalPanel(o: {
  host: HTMLElement;
  request(action: Action, provider: Provider, receiver?: string, selection?: { ids: number[]; review?: string }): Promise<PersonalView>;
  /** 고른 AI 계정으로 로그인하고 슬랙 대화를 가져오는 차례를 세운다(app.ts). */
  connect(provider: Provider, channelStep: boolean, loginAgain?: boolean): Promise<boolean>;
  /** 라이블리로 간다 — 처음 설정이면 마친 뒤 shut 으로 이 창을 걷는다. 못 마쳤으면 창이 그대로 남는다. */
  finish(shut: () => void): Promise<void>;
  aiMark(p: Provider): HTMLElement;
  ws(): string;
  /** 첫 카드를 본 사람인가 — 이 기기 · 이 사람. */
  seen: { get(): boolean; set(): void };
}): PersonalPanel {
  let view: PersonalView = { on: true }, picked: Provider = 'claude', managed = false, busy = false, leaving = false, err = '', note = '';
  let code = '', codeAt = 0, copied = false, celebrate = false, repick = false, looked = false;
  let choosing = false, query = '';
  let pendingLogin: Provider | undefined;
  let checking: symbol | undefined;
  let started = false;
  const chosen = new Set<number>();
  let shown = '', demo: DemoStage | null = null, tick: ReturnType<typeof setInterval> | undefined;

  const back = teamBackdrop();
  const steps = el('ol', { class: 'cnh-steps' }) as HTMLElement;
  const pct = el('span', { class: 'cnh-tpct', role: 'status' }) as HTMLElement;
  const shut = el('button', { class: 'cnh-psn-x', type: 'button', text: C.close, onclick: () => leave() }) as HTMLElement;
  const body = el('div', { class: 'cnh-sh-b' }) as HTMLElement;
  const sheet = el('section', { class: 'cnh-sheet ds3', role: 'dialog', 'aria-label': PERSONAL_COPY.sheet, 'data-team': 'true', 'data-personal': 'true' },
    el('div', { class: 'cnh-sh-h' }, el('span', { class: 'cnh-sh-ttl' }, el('span', { class: 'cnh-sh-logo' }, livFace('cnh-tmark')), el('span', { class: 'cnh-sh-name', text: PERSONAL_COPY.sheet })),
      steps, el('div', { class: 'cnh-sh-r' }, pct, shut)), body) as HTMLElement;
  const box = el('div', { class: 'cnh cnh-psn', 'data-cover': 'true' }, back.node, sheet) as HTMLElement;

  const linked = (): boolean => !!(view.connected?.claude || view.connected?.chatgpt);
  const mail = (): string => view.email || '가입한 이메일';
  const channelName = (): string | undefined => /^liv-[a-f0-9]{8}$/.test(view.channelName ?? '') ? view.channelName : undefined;
  const live = (): boolean => box.isConnected;
  const codeOk = (): boolean => !!code && Date.now() - codeAt < CODE_MS;
  function screen(): Screen {
    const p = view.phase || 'idle';
    if (p === 'active') return managed && view.channelStep && choosing ? 'rooms' : 'end';
    if (p === 'blocked') return 'stopped';
    if (p === 'creating') return 'making';
    if (p === 'confirming') return 'check';
    if (p === 'waiting') return code ? 'code' : 'accept';
    if (view.channelStep && !repick && view.provider && (choosing || !view.sourceCount)) return 'rooms';
    if (!linked() || repick || (view.channelStep && (!view.provider || !view.sourceCount))) return !repick && !managed && !started && !o.seen.get() && !linked() ? 'intro' : 'pick';
    return p === 'failed' ? 'failed' : p === 'unavailable' ? 'off' : 'ask';
  }

  function take(v: PersonalView): void {
    if (!v.on) throw new Error('off');
    const was = view.phase;
    view = { ...v, email: v.email || view.email, connected: v.connected || view.connected, channelStep:v.channelStep ?? view.channelStep };   // 초대 · 코드의 답에는 이메일과 연결 상태가 없을 수 있다
    if (v.code) { code = v.code; codeAt = Date.now(); copied = false; }
    if (v.phase !== 'waiting') code = '';
    if (v.phase === 'active' && was && was !== 'active') celebrate = true;
    if (v.provider && (v.channelStep || view.connected?.[v.provider])) picked = v.provider;
    if (!view.channelStep && !view.connected?.[picked] && linked()) picked = view.connected?.claude ? 'claude' : 'chatgpt';
    err = v.error || '';
  }
  async function run(action: Action, loginAgain=false): Promise<void> {
    if (busy) return;
    checking = undefined;
    pendingLogin = undefined;
    busy = true; err = ''; note = ''; paint();
    try {
      const v = await o.request(action, picked, action === 'invite' || action === 'useEmail' ? view.receiver?.id : undefined,
        action === 'selectRooms' ? { ids: [...chosen], review: view.listing?.review } : undefined);
      if (!live()) return;
      take(v);
      if (action === 'prepare' && err) repick = true;
      if (action === 'prepare' && !err) {
        if (await o.connect(picked, !!v.channelStep, loginAgain)) { close(); return; }
        repick = false; choosing = true; chosen.clear(); query = '';
      }
      if (action === 'selectRooms' && !err && v.sourceCount) { choosing = false; query = ''; }
      if (action === 'findRooms' || action === 'roomStatus') syncPicks(v);
      if (action === 'status' && !linked() && !err && looked) note = C.pickStill;
      if (action === 'invite' && !err) repick = false;
    } catch (_) {
      if (action === 'prepare' && view.channelStep) repick = true;
      err = C.err;
    } finally { busy = false; }
    if (live()) paint();
  }
  function syncPicks(v: PersonalView): void {
    if (v.listing?.phase !== 'choose') return;
    const available = new Set(v.listing.rooms?.map(x => x.id));
    chosen.clear();
    for (const n of v.selected ?? []) if (available.has(n)) chosen.add(n);
  }
  /** 뒤에서 상태만 다시 본다 — 바뀐 것이 있을 때만 다시 그린다(누르려던 단추와 움직이는 그림을 그대로 둔다). */
  async function look(): Promise<void> {
    if (!live()) { stopLook(); return; }
    if (busy || checking || document.hidden) return;
    const phase = screen(), previous = view;
    const listing = phase === 'rooms' && ['checking', 'listing', 'saving'].includes(view.listing?.phase ?? '');
    if (!listing && !['making', 'accept', 'code', 'check'].includes(phase)) return;
    if (phase === 'code' && !codeOk()) { paint(); return; }
    // 상태 조회 중에도 단추는 작동해야 한다. 사용자가 먼저 진행하면 늦게 온 답은 버린다.
    const id = checking = Symbol();
    const current = () => checking === id && live() && !busy && previous === view && screen() === phase;
    try {
      const v = await o.request(listing ? 'roomStatus' : 'status', picked);
      if (!current()) return;
      if (listing ? v.listing?.phase !== view.listing?.phase || v.error || v.listing?.error : v.on && v.phase !== view.phase) {
        take(v);
        if (listing) syncPicks(v);
        paint();
      }
    } catch {
      if (listing && current()) { err = C.err; paint(); }
    } finally { if (checking === id) checking = undefined; }
  }
  function stopLook(): void {
    checking = undefined;
    document.removeEventListener('visibilitychange', look);
    if (tick) { clearInterval(tick); tick = undefined; }
  }
  function close(): void { stopLook(); demo?.stop(); demo = null; shown = ''; box.remove(); document.body.classList.remove('cnh-cover'); }
  function leave(): void {
    if (leaving) return;
    leaving = true;
    void o.finish(close).finally(() => { leaving = false; });
  }
  // 채널 수집 동의는 초대 전에 받는다. 초대 실패나 대기 중에도 취소할 수 있어야 한다.
  const stopReading = () => view.sourceCount
    ? btn('cnh-psn-link', C.stopReading, () => void cut(), 'stopReading') : null;
  async function cut(again = false): Promise<void> {
    if (await confirmDialog({ title: again ? C.newT : C.cutT, lines: [...(again ? C.newL : C.cutL)], confirmText: again ? C.newGo : C.cutGo, cancelText: C.cutBack, primary: 'cancel' }) && live()) void run('disconnect');
  }

  const btn = (cls: string, text: string, onclick: () => void, act: string): HTMLButtonElement => {
    const b = el('button', { class: cls, type: 'button', 'data-act': act, text, onclick }) as HTMLButtonElement; b.disabled = busy; return b;
  };
  const oks = (rows: readonly (readonly [string, string])[]): HTMLElement =>
    el('ul', { class: 'cnh-psn-ok' }, ...rows.map(([who, detail]) =>
      el('li', {}, svg('', CHECK), el('span', {}, el('strong', { text: who }), ' ' + detail)))) as HTMLElement;
  const errLine = (): HTMLElement | null => (err || note ? el('p', { class: 'cnh-sg-err', role: 'alert', text: err || note }) as HTMLElement : null);
  const stage = (h: string, art: HTMLElement | null, ...rest: Array<HTMLElement | null>): HTMLElement =>
    el('div', { class: 'cnh-sg ds3 cnh-psn-sg' }, el('h3', { class: 'cnh-tlh-do', text: h }), art, ...rest.filter((x): x is HTMLElement => !!x)) as HTMLElement;
  const play = (plan: DemoPlan): HTMLElement => { demo = demoStage(plan); return demo.node; };

  /** 팀에서 놓칠 뻔한 일을 리브가 먼저 발견한 예시다. */
  function room(): HTMLElement {
    return el('div', { class: 'cnh-tart cnh-psn-art', 'data-art': 'slack', 'aria-hidden': 'true' }, el('div', { class: 'cnh-tart-sl' },
      el('p', { class: 'cnh-tart-ch' }, svg('cnh-psn-lock', LOCK), C.roomName, el('span', { text: C.roomWho })),
      el('div', { class: 'cnh-tart-msg' }, livFace('cnh-tmark'), el('p', {}, el('b', {}, 'Liv', el('em', { text: C.app })), C.livA,
        el('span', { class: 'cnh-psn-offer', text: '일정 비교하기' }))))) as HTMLElement;
  }
  function roomPicker(): HTMLElement {
    const info = view.listing, loaded = info?.phase === 'choose' && !!info.rooms?.length;
    const pending = ['checking', 'listing', 'saving'].includes(info?.phase ?? '');
    const name = picked === 'chatgpt' ? 'ChatGPT' : 'Claude';
    const href = picked === 'chatgpt' ? 'https://chatgpt.com/#settings/Connectors' : 'https://claude.ai/settings/connectors';
    const previous = btn('cnh-prev', view.sourceCount ? '기존 선택으로 돌아가기' : 'AI 다시 고르기', () => {
      choosing = false; repick = !view.sourceCount; err = ''; query = ''; paint();
    }, 'prev');
    const settings = el('a', { class: 'cnh-psn-link cnh-psn-direct', href, target: '_blank', rel: 'noopener noreferrer', text: name + ' 설정 열기' });
    const find = () => { query = ''; void run('findRooms'); };
    const refresh = btn('cnh-psn-link', '목록 새로 확인하기', find, 'refreshRooms');
    const block = el('div', { class: 'cnh-sg ds3 cnh-psn-sg cnh-psn-rooms' });
    if (!loaded) {
      const title = info?.loginAgain ? name + '에 다시 로그인해 주세요' : pending ? info?.phase === 'checking' ? '슬랙 연결을 확인하고 있어요' : info?.phase === 'saving' ? '선택한 채널을 저장하고 있어요' : '채널 이름을 가져오고 있어요'
        : name + '에서 Slack을 연결해 주세요';
      const hint = info?.loginAgain ? '로그인을 마치면 슬랙에서 가져올 채널을 고를 수 있어요.' : pending ? view.sourceCount ? '새로 저장할 때까지 기존에 고른 채널을 확인해요.' : '채널을 고르기 전에는 새 대화를 저장하지 않아요.' : '아래 설정에서 Slack을 찾아 회사 계정으로 연결하세요. 이미 연결했다면 바로 채널 목록을 확인하세요.';
      block.append(el('div', { class: 'cnh-psn-marks', 'aria-hidden': 'true' }, o.aiMark(picked), livFace('cnh-tmark')),
        el('h3', { class: 'cnh-tlh-do', text: title, role: 'status' }),
        el('p', { class: 'cnh-psn-detail', text: hint }));
      if (!pending && !info?.loginAgain) {
        block.append(el('div', { class:'cnh-psn-web' }, settings),
          el('p', { class: 'cnh-psn-detail', text: '목록에는 내가 볼 수 있는 공개 채널과 비공개 채널의 이름이 나와요. DM과 리브 전용 채널은 제외해요.' }));
      }
      if (info?.error || err) block.append(el('p', { class: 'cnh-sg-err', role: 'alert', text: info?.error || err }));
      const go = info?.loginAgain ? btn('cnh-sg-go', name + ' 다시 로그인', () => void run('prepare',true), 'loginAgain')
        : btn('cnh-sg-go', info?.error ? '다시 확인하기' : '슬랙 채널 확인하기', find, 'findRooms');
      block.append(el('div', { class: 'cnh-sg-acts' }, previous, pending ? null : go));
      return block;
    }
    const changing = view.phase === 'active';
    const rooms = info!.rooms!;
    const list = el('div', { class: 'cnh-psn-list', role: 'group', 'aria-label': '가져올 슬랙 채널' });
    const save = btn('cnh-sg-go', '채널을 선택해 주세요', () => void run('selectRooms'), 'selectRooms');
    const count = () => {
      save.disabled = busy || !chosen.size;
      save.textContent = chosen.size ? '동의하고 ' + chosen.size + (changing ? '개 채널로 변경하기' : '개 채널 가져오기') : '채널을 선택해 주세요';
    };
    const show = () => {
      const matching = rooms.filter(r => r.name.toLowerCase().includes(query.trim().replace(/^#/, '').toLowerCase()));
      list.replaceChildren(...matching.map(r => {
        const input = el('input', { type: 'checkbox', value: String(r.id) }) as HTMLInputElement;
        input.checked = chosen.has(r.id);
        input.onchange = () => { if (input.checked) chosen.add(r.id); else chosen.delete(r.id); count(); };
        return el('label', {}, input, el('span', { text: '#' + r.name.replace(/^#/, '') }),
          el('small', { text: r.private ? '비공개' : '공개' }));
      }));
      if (!matching.length) list.append(el('p', { class: 'cnh-psn-detail', text: '일치하는 채널이 없어요. 이름을 다시 확인해 주세요.' }));
    };
    const search = el('input', { type: 'search', class: 'cnh-psn-filter', placeholder: '채널 이름으로 찾기', 'aria-label': '채널 이름으로 찾기' }) as HTMLInputElement;
    search.value = query; search.oninput = () => { query = search.value; show(); };
    show(); count();
    block.append(el('h3', { class:'cnh-tlh-do', text:'어느 채널을 가져올까요?' }),
      el('p', { class:'cnh-psn-detail', text:(changing ? '선택에서 뺀 채널은 리브가 더 읽지 않아요. 이미 저장한 글과 따로 설정한 가져오기는 남아요. ' : '') +
        '처음 가져오는 채널은 보통 최근 14일간 동료가 쓴 글까지 내 개인 공간에 저장해요. ' +
        (info?.direct ? '새로 연결한 채널은 약 5분마다 최대 6개씩 확인해요. 기존 채널은 원래 주기를 유지해요. 질문하거나 제안 단추를 누르면 다시 읽어요. 사용량에 따라 늦어질 수 있어요.' : '새 글은 대화 빈도에 따라 주기적으로 확인해요. AI 구독 사용량이 소모돼요.') }),
      search, list, el('div', { class: 'cnh-psn-links' }, refresh, settings));
    if (err) block.append(errLine()!);
    block.append(el('div', { class: 'cnh-sg-acts' }, previous, save));
    return block;
  }
  function accept(): HTMLElement {
    // 슬랙 웹의 '내 활동'이 보이지 않는 기기에서도 메일이나 외부 연결 메뉴로 수락할 수 있다.
    const activity = view.direct && /^T[A-Z0-9]{7,}$/.test(view.invitedTeam ?? '')
      ? el('a', { class: 'cnh-sg-go cnh-psn-activity', 'data-act': 'activity',
          href: 'https://app.slack.com/client/' + view.invitedTeam + '/activity-inbox',
          target: '_blank', rel: 'noopener noreferrer', text: '슬랙에서 내 활동 열기' }) as HTMLElement : null;
    const check = btn(activity ? 'cnh-psn-link' : 'cnh-sg-go', C.getGo, () => void run('code'), 'code');
    const help = el('details', { class: 'cnh-psn-help' },
      el('summary', { text: '초대가 보이지 않아요' }),
      el('p', { text: '초대 메일을 열거나 컴퓨터에서 회사 슬랙의 홈에 있는 디렉터리에서 외부를 선택해 보세요. 외부 연결 메뉴가 따로 보이면 그곳에서 확인할 수 있어요.' }),
      el('p', { text: '휴대폰에서는 슬랙 앱의 프로필 사진을 누르고 슬랙 커넥트 초대를 확인해 주세요.' })) as HTMLElement;
    return stage(channelName() ? `슬랙 ‘내 활동’에서 ${channelName()} 초대를 수락하세요` : C.getH, play(inviteDemo(channelName())), errLine(),
      view.inviteUncertain ? el('p', { class: 'cnh-sg-err', role: 'alert', text: '초대 전송을 확인하지 못했어요. 슬랙과 메일에 초대가 도착했다면 수락해 주세요. 초대가 없을 때만 ‘초대 다시 받기’를 눌러 주세요.' }) as HTMLElement : null,
      el('p', { class: 'cnh-sg-ns', text: C.getNs }) as HTMLElement, help,
      el('div', { class: 'cnh-sg-acts' }, activity ?? check) as HTMLElement,
      el('div', { class: 'cnh-psn-links' }, activity ? check : null,
        btn('cnh-psn-link', C.getOut, () => leave(), 'out'), btn('cnh-psn-link', C.getAgain, () => void cut(true), 'cut'), stopReading()) as HTMLElement);
  }
  function recipient(): HTMLElement | null {
    const useEmail = view.receiver ? btn('cnh-psn-link', '가입한 이메일로 변경하기', () => void run('useEmail'), 'useEmail') : null;
    if (!view.identifyUrl || !/^https:\/\/[^/]+\/auth\/slack\?liv-receiver=1$/.test(view.identifyUrl)) return useEmail;
    return el('div', { class: 'cnh-psn-recipient' },
      el('p', { text: '슬랙은 이름, 이메일, 프로필 사진, 사용자 ID와 팀 ID를 라이블리에 알려줘요. 이메일은 최대 15분간 초대에 써요. 앱을 설치하거나 권한을 넓히면 회사 관리자가 활동 로그에서 앱 이름과 처리한 사람의 이름, 이메일, 처리 시각을 볼 수 있어요.' }),
      el('div', { class: 'cnh-psn-links' },
        el('a', { class: 'cnh-psn-link cnh-psn-direct', href: view.identifyUrl, 'data-act': 'identify', rel: 'noreferrer',
          text: view.receiver ? '다른 슬랙 계정 선택하기' : '이메일이 다르면 슬랙에서 내 계정 확인하기' }),
        useEmail)) as HTMLElement;
  }
  function right(s: Screen): HTMLElement {
    if (s === 'pick') return el('div', { class: 'cnh-tpick cnh-psn-pick' }, el('h3', { class: 'cnh-tpick-h', text: C.pickH }), el('p', { class: 'cnh-tpick-p', text: C.pickP }),
      oks(C.pickOk),
      el('div', { class: 'cnh-tpick-cs' }, ...(['claude', 'chatgpt'] as const).map((p, i) => {
        const b = el('button', { class: 'cnh-tpick-c', type: 'button', 'data-ai': p === 'chatgpt' ? 'codex' : p, 'data-lead': i === 0 ? 'true' : null, onclick: () => { picked = p; void run('prepare'); } },
          el('span', { class: 'cnh-tpick-top' }, o.aiMark(p), el('span', { class: 'cnh-tpick-go', text: C.pickGo })),
          el('b', { class: 'cnh-tpick-nm', text: p === 'claude' ? 'Claude' : 'ChatGPT' }), el('span', { class: 'cnh-tpick-pl', text: C.plan[p] })) as HTMLButtonElement;
        b.disabled = busy; return b;
      })),
      errLine(),
      el('div', { class: 'cnh-psn-links' }, repick && view.provider ? btn('cnh-prev', C.prev, () => { repick = false; paint(); }, 'prev') : !managed ? btn('cnh-prev', C.prev, () => { intro = true; paint(); }, 'prev') : null,
        btn('cnh-psn-link', C.pickAgain, () => { looked = true; void run('status'); }, 'again'), stopReading())) as HTMLElement;
    if (s === 'rooms') return roomPicker();
    if (s === 'ask') return stage(C.askH, null, oks(C.askOk(mail(), view.receiver?.label ? view.receiver.label + (view.receiver.viaEmail ? ' (슬랙 이메일)' : '') : undefined)),
      recipient(),
      errLine(), el('div', { class: 'cnh-sg-acts' },
      btn('cnh-prev', view.channelStep ? '채널 다시 고르기' : C.prev, () => {
        if (view.channelStep) { choosing = true; query = ''; void run('findRooms'); } else { repick = true; paint(); }
      }, 'prev'), btn('cnh-sg-go', C.askGo, () => void run('invite'), 'invite')) as HTMLElement, stopReading());
    if (s === 'accept') return accept();
    if (s === 'code') {
      const ok = codeOk();
      const val = el('code', { class: 'cnh-psn-code', text: code, 'data-old': ok ? null : 'true' }) as HTMLElement;
      const go = btn('cnh-sg-go', !ok ? C.codeNew : copied ? C.codeCopied : C.codeGo, () => {
        if (!codeOk()) { void run('code'); return; }
        void navigator.clipboard.writeText(code).then(() => { copied = true; err = ''; go.textContent = C.codeCopied; }).catch(() => { err = C.codeCopyFail; paint(); });
      }, ok ? 'copy' : 'new');
      return stage(channelName() ? `복사한 코드를 ${channelName()} 채널에 보내세요` : C.codeH, play(codeDemo(channelName())), el('div', { class: 'cnh-psn-pass' }, val, go) as HTMLElement, errLine(),
        el('p', { class: 'cnh-sg-ns', role: 'status', text: ok ? C.codeNs : C.codeOld }) as HTMLElement,
        el('div', { class: 'cnh-psn-links' }, btn('cnh-prev', C.prev, () => { code = ''; paint(); }, 'prev'), ok ? btn('cnh-psn-link', C.codeNew, () => void run('code'), 'new') : null) as HTMLElement);
    }
    return el('div', { class: 'cnh-sg ds3 cnh-psn-sg cnh-psn-wait', role: 'status' }, livWave(), el('b', { text: s === 'check' ? C.checkT : C.makeT }), errLine(), stopReading()) as HTMLElement;
  }
  function left(s: Screen): HTMLElement {
    const ai = s === 'making' || s === 'check';
    const [t, sub] = s === 'pick' ? [C.pickT, C.pickS] : s === 'rooms' ? ['함께 살펴볼 대화를 골라 주세요', '회사에서 허용한 채널만 선택하세요. 가져온 글은 내 개인 공간에 저장해요. 리브가 팀 채널에 글을 올리지 않아요.'] : s === 'ask' ? [C.askT, C.askS(picked)] : s === 'making' ? [C.makeT, C.makeS] : s === 'accept' ? [C.getT, view.direct ? '선택한 회사 슬랙에서 비공개 채널 초대를 수락하면 연결돼요. 리브가 채널에서 먼저 인사할게요.' : C.getS(mail())] : s === 'code' ? [C.codeT, C.codeS] : [C.checkT, C.checkS];
    const [at, , n] = AT[s];
    const bar = el('i', { 'aria-hidden': 'true' }) as HTMLElement; bar.style.setProperty('--p', `${n}%`);
    const names = [PERSONAL_COPY.rowAi, PERSONAL_COPY.rowSlack, PERSONAL_COPY.rowRoom];
    return el('aside', { class: 'cnh-sh-left' },
      el('div', { class: 'cnh-now', 'data-who': ai ? 'ai' : 'me' }, el('div', { class: 'cnh-now-h' }, ai ? el('span', { class: 'cnh-live', 'aria-hidden': 'true' }) : null, ai ? C.nowAi : C.nowMe),
        el('b', { class: 'cnh-now-t', text: t }), el('p', { class: 'cnh-now-s', text: sub.replace(/([.!?])\s+/g, '$1\n') }),
        el('div', { class: 'cnh-tprog', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(n), 'aria-label': C.pct, 'data-live': ai ? 'true' : 'false' }, el('span', {}, bar), el('b', { text: `${n}%` }))),
      el('div', { class: 'cnh-plan' }, el('div', { class: 'cnh-plan-h cnh-tp-h' }, el('p', { class: 'cnh-plan-t', text: PERSONAL_COPY.mine }), el('span', { class: 'cnh-tp-n', text: `${at} / 3 완료` })),
        el('ol', { class: 'cnh-plan-list cnh-tp-list' }, ...names.map((x, i) => personalRow(x, i < at ? 'done' : i === at ? (ai ? 'doing' : 'turn') : 'wait'))),
        personalLivBox(s === 'making' ? 0 : s === 'accept' || s === 'code' || s === 'check' ? 1 : -1)),
      s === 'ask' ? room() : null) as HTMLElement;
  }
  // 슬랙이 확인한 초대 수락자의 워크스페이스와 채널만 열어 준다.
  function slackChannel(): string | null {
    if (view.phase !== 'active' || !/^T[A-Z0-9]{7,}$/.test(view.slackTeam ?? '') ||
        !/^[CG][A-Z0-9]{7,}$/.test(view.channel ?? '')) return null;
    return 'https://slack.com/app_redirect?channel=' + view.channel + '&team=' + view.slackTeam;
  }
  function full(s: Screen): HTMLElement {
    const exit = { skip: C.out, onSkip: leave, extra: stopReading() };
    if (s === 'failed') return personalCard({ sad: true, t: C.failT, s: view.inviteReason || C.failS, go: C.failGo, onGo: () => {
      if (view.identifyUrl) { view.phase = 'idle'; paint(); } else void run('invite');
    }, ...(managed && !view.sourceCount ? { skip: C.cut, onSkip: () => void cut() } : exit), err });
    if (s === 'off') return personalCard({ sad: true, t: C.offT, s: C.offS, go: C.offGo, onGo: () => void run('status'), ...exit, err });
    if (s === 'stopped') {
      if (view.statusUnavailable) return personalCard({ sad: true, t: '슬랙 연결 상태를 확인할 수 없어요',
        s: '선택한 채널에서 자료를 계속 가져올 수 있어요. 여기서 중단하거나 잠시 뒤 다시 확인해 주세요.',
        go: C.stopReading, onGo: () => void cut(), skip: '다시 확인하기', onSkip: () => void run('status'), err });
      const t = view.stopFailed ? '연결을 해제하지 못했어요' : view.needsDisconnect ? '자료 가져오기와 답변을 멈췄어요' : C.stopT;
      const body = view.stopFailed ? '아직 연결이 남아 있어요.' : view.needsDisconnect
        ? '이전 슬랙 연결이 남아 있어요. 연결 해제를 마치면 다시 시작할 수 있어요.' : C.stopS;
      return personalCard({ sad: true, t, s: body, go: view.stopFailed || view.needsDisconnect ? '연결 해제 다시 시도하기' : C.stopGo,
        onGo: () => void run('disconnect'), skip: C.out, onSkip: leave, err });
    }
    const href = slackChannel();
    const endText = C.endS(channelName());
    return el('div', { class: 'cnh-tend', 'data-stage': 'card' }, el('div', { class: 'cnh-tcard' }, celebrate ? teamConfetti() : null, el('div', { class: 'cnh-tcard-x' },
      el('div', { class: 'cnh-tend-stage' }, teamIdCard({ ws: o.ws(), date: new Date(), role: C.endRole })),
      el('h3', { class: 'cnh-tend-t' }, el('em', { text: C.endK }), C.endT), el('p', { class: 'cnh-tend-s', text: endText }), errLine(),
      href ? el('a', { class: 'cnh-tend-go cnh-psn-open-slack', 'data-act': 'go', target: '_blank', rel: 'noreferrer noopener',
        href, text: '슬랙에서 리브 열기', onclick: () => leave() })
        : btn('cnh-tend-go', managed ? C.close : C.endGo, leave, 'go'),
      href && !managed ? btn('cnh-tend-skip', '라이블리에서 계속하기', leave, 'home') : null,
      managed && view.channelStep && view.sourceCount ? btn('cnh-tend-skip', '가져올 채널 바꾸기', () => {
        choosing = true; query = ''; void run('findRooms');
      }, 'editRooms') : null,
      managed ? el('button', { class: 'cnh-tend-skip', type: 'button', 'data-act': 'cut', text: C.cut, onclick: () => void cut() }) : null))) as HTMLElement;
  }

  let intro = false;
  function paint(): void {
    const s: Screen = intro && screen() === 'pick' ? 'intro' : screen();
    const key = [s, busy, err, note, repick, choosing, view.listing?.review, view.listing?.phase, view.listing?.error, managed, code, s === 'code' && !codeOk(), view.email, view.channelName, view.channel, view.slackTeam, view.invitedTeam, view.sourceCount, view.direct, view.inviteUncertain, view.receiver?.id, view.needsDisconnect, view.statusUnavailable, view.stopFailed, picked].join('|');
    if (key === shown && live()) return;
    //  같은 장에서 단추만 잠글 때는 다시 그리지 않는다 — 움직이는 그림이 처음부터 다시 돌지 않게.
    if (live() && busy && shown.startsWith(s + '|')) { sheet.querySelectorAll('button').forEach((b) => { (b as HTMLButtonElement).disabled = b !== shut; }); shown = ''; return; }
    shown = key;
    demo?.stop(); demo = null;
    const [at, ratio, n] = AT[s], wide = FULL.has(s);
    sheet.dataset.screen = s; sheet.dataset.intro = s === 'intro' ? 'true' : 'false'; sheet.dataset.pick = s === 'pick' ? 'true' : 'false'; sheet.dataset.fin = wide ? 'true' : 'false';
    steps.replaceChildren(...personalBar(at, ratio));
    pct.replaceChildren(C.pct + ' ', el('b', { text: `${n}%` })); pct.hidden = wide;
    shut.hidden = !managed;
    body.replaceChildren(...(s === 'intro' ? [el('div', { class: 'cnh-tintro' }, livWave('cnh-tintro-liv'), el('h3', { class: 'cnh-tintro-h', text: C.introT }), el('p', { class: 'cnh-psn-intro-s', text: C.introS }),
        el('button', { class: 'cnh-tintro-go', type: 'button', 'data-act': 'start', text: C.introGo, onclick: () => { intro = false; started = true; o.seen.set(); paint(); } })) as HTMLElement]
      : wide ? [el('aside', { class: 'cnh-sh-left' }, el('div', { class: 'cnh-plan' }, full(s))) as HTMLElement] : [left(s), right(s)]));
    if (!live()) { back.fill(); o.host.append(box); document.body.classList.add('cnh-cover'); }
    (demo as DemoStage | null)?.play();
    if (!tick) {
      tick = setInterval(() => void look(), LOOK_MS);
      document.addEventListener('visibilitychange', look);
    }
  }

  return {
    node: box, close,
    // 승인 화면에서 돌아왔을 때 로그인과 마지막에 고른 AI를 모두 확인한다.
    // 그 사이 사람이 다른 선택을 했으면 늦은 답으로 그 선택을 덮지 않는다.
    async resumeLogin(confirmed) {
      const provider = pendingLogin, previous = view;
      if (!provider || !live() || busy || leaving || !confirmed(provider)) return;
      const latest = await o.request('status', provider).catch(() => null);
      if (!live() || busy || leaving || pendingLogin !== provider || previous !== view || !confirmed(provider)) return;
      if (!latest?.on || !latest.channelStep || latest.provider !== provider || latest.error) return;
      pendingLogin = undefined;
      repick = false;
      take(latest); syncPicks(latest); paint();
    },
    open(v, how) {
      checking = undefined; started = false;
      pendingLogin = how.pendingLogin;
      managed = how.managed; busy = false; err = ''; note = ''; repick = false; looked = false; intro = false; celebrate = false; code = ''; shown = '';
      choosing = false; chosen.clear(); query = ''; view = { on: true }; take(v); repick = !!how.chooseAi; syncPicks(v); paint();
    },
  };
}
