// demo.ts — 팀 온보딩의 «움직이는 안내»(#6911 · 원준 2026-12-27).
//
//  브라우저를 열기 **전에**, 거기서 만날 화면과 누를 곳을 커서가 움직이며 차례로 보여 준다. 종전에는 코드 복사 안내가 사람이 이미 복사를 끝내고 돌아온 뒤에야
//  떴다(«2번 화면에 대한 안내가 보이는 시점은 막상 외부에서 복사하기를 누른 시점»). 다 보거나 [건너뛰기]를 누르면 onSeen 이 한 번 불리고, 그 뒤로는 되풀이해 돈다.
//
//  화면은 실제 화면을 옮긴 것이다(글 · 배치 · 색): Claude 승인(원준 캡처 2026-12-24) · 인증 코드(platform.claude.com 2026-12-27) ·
//   Claude 로그인, 슬랙 로그인, 슬랙 허용(QA 녹화 2026-12-25). 바뀌면 여기도 맞춘다.
//  그림일 뿐이다 — 누르는 것이 아니다. 화면 읽기 프로그램에는 그림 대신 걸음의 글만 준다(.sr-only).
import { el, svcTile } from '@lively/ui';
import { livFace } from './liv-face.js';

/** 한 박자 — 어느 화면의(scene) 어디를(at) 비추고, 누르는지(click), 누른 뒤 화면이 어떻게 되는지(set = data-st). */
export interface DemoBeat { step: number; scene: string; at: string; say: string; sub?: string; click?: boolean; set?: string; hold?: number }
interface DemoScene { app?: boolean; tab: string; host: string; logo: () => HTMLElement; page: () => HTMLElement }
export interface DemoPlan { steps: number; scenes: Record<string, DemoScene>; beats: readonly DemoBeat[] }
export interface DemoStage { node: HTMLElement; play(): void; stop(): void; skip(): void; readonly seen: boolean }
/** 시연 다음에 사람이 하는 차례 — 보는 중 · 이제 하기 · 브라우저에 다녀온 뒤. */
export type DemoPhase = 'watch' | 'do' | 'out';

/** 이 기기에서 이미 다 본 안내 — 새로고침 · 다시 고르기 뒤에는 기다리지 않게 한다. 저장이 막혀 있으면 매번 보여 준다. */
const SEEN_STORE = 'lively_team_demo';
const seenList = (): string[] => { try { return (localStorage.getItem(SEEN_STORE) ?? '').split(' ').filter(Boolean); } catch (_) { return []; } };
export const demoSeen = (id: string): boolean => seenList().includes(id);
export function markDemoSeen(id: string): void { if (demoSeen(id)) return; try { localStorage.setItem(SEEN_STORE, [...seenList(), id].join(' ')); } catch (_) { /* 비치명 */ } }

/** 무대의 크기 — 안의 자리는 모두 이 크기로 잡고, 놓이는 폭과 높이에 맞춰 통째로 줄인다. */
export const DEMO_W = 960, DEMO_H = 560;
const MOVE_MS = 750, PRESS_MS = 260, HOLD_MS = 900, FIRST_MS = 550, ZOOM = 1.5;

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
  el('div', { class: 'dm-cl-card' }, el('i', { class: 'dm-cl-b' }, art('dm-ic', G), 'Google로 계속하기'), el('i', { class: 'dm-cl-b' }, art('dm-ic', APPLE), 'Apple로 계속하기'), el('em', { text: '또는' }),
    el('i', { class: 'dm-cl-in', text: '이메일을 입력하세요' }), el('i', { class: 'dm-cl-go', 'data-at': 'mail', text: '이메일로 계속하기' }))) as HTMLElement;
const USES = ['Anthropic 프로필 정보에 접근', 'Claude 구독 사용량에 기여', 'Claude Code 세션 액세스', '커넥터 사용 및 관리', '사용자를 대신하여 파일을 업로드합니다', '플러그인 액세스 및 관리', '코딩 세션에 개인정보 보호 설정 적용'];
const claudeAsk = (): HTMLElement => el('div', { class: 'dm-p dm-ask' },
  el('div', { class: 'dm-ask-card' }, el('b', { text: 'Claude Code 앱이 Claude 채팅 계정에 연결하려고 합니다' }),
    el('div', { class: 'dm-ask-uses' }, el('span', { text: '계정은 다음 용도로 사용됩니다:' }), ...USES.map((t) => el('p', {}, art('dm-ic', TICK), t))),
    el('i', { class: 'dm-ask-ok', 'data-at': 'ok', text: '승인' }), el('i', { class: 'dm-ask-no', text: '거절' }))) as HTMLElement;
const claudeCode = (): HTMLElement => el('div', { class: 'dm-p dm-code' },
  el('b', { text: '인증 코드' }), el('span', { text: '다음 내용을 Claude Code 앱에 붙여넣으세요:' }), el('code', { text: sampleCode }),
  el('i', { class: 'dm-code-b', 'data-at': 'copy' }, art('dm-ic', COPY), '코드 복사')) as HTMLElement;
/** 라이블리 창의 3번 칸 — 붙여넣기 · 넣기는 실제 단추와 같은 이름이다(web/ai-login-panel.ts paintGuide). */
const pasteBack = (): HTMLElement => el('div', { class: 'dm-p dm-back' },
  el('div', { class: 'dm-back-card' }, el('p', {}, el('u', { text: '3' }), el('b', { text: '코드를 복사해 여기에 붙여넣기' })),
    el('div', { class: 'dm-back-row' }, el('i', { class: 'dm-back-in' }, el('s', { text: '인증 코드' }), el('code', { text: sampleCode })), el('i', { class: 'dm-back-paste', 'data-at': 'paste', text: '붙여넣기' }), el('i', { class: 'dm-back-put', 'data-at': 'put', text: '넣기' })),
    el('span', { class: 'dm-back-ok' }, art('dm-ic', TICK), 'Claude를 연결했어요'))) as HTMLElement;

/** Claude 로그인 — 로그인 → 승인 → 코드 복사 → 라이블리에 붙여넣기. */
export function claudeDemo(logo: () => HTMLElement): DemoPlan {
  return { steps: 4,
    scenes: {
      login: { tab: '로그인', host: 'claude.ai', logo, page: () => claudeLogin(logo) },
      ask: { tab: 'Claude', host: 'claude.ai', logo, page: claudeAsk },
      code: { tab: 'Claude', host: 'platform.claude.com', logo, page: claudeCode },
      back: { app: true, tab: '슬랙에 리브 초대하기', host: '', logo: () => livFace(), page: pasteBack },
    },
    beats: [
      { step: 1, scene: 'login', at: 'mail', say: 'Claude에 로그인해요', sub: '이미 로그인돼 있으면 이 화면은 나오지 않아요.', click: true },
      { step: 2, scene: 'ask', at: 'ok', say: '승인을 눌러요', click: true },
      { step: 3, scene: 'code', at: 'copy', say: '코드 복사를 눌러요', click: true },
      { step: 4, scene: 'back', at: 'paste', say: '라이블리로 돌아와 붙여넣기를 눌러요', click: true, set: 'filled', hold: 500 },
      { step: 4, scene: 'back', at: 'put', say: '넣기를 누르면 끝나요', click: true, set: 'done', hold: 1500 },
    ] };
}

// ── 슬랙 ──
const slackSign = (): HTMLElement => el('div', { class: 'dm-p dm-sl' }, slackWord(), el('strong', { text: '로그인하려면 이메일 주소를 입력하세요' }), el('span', { class: 'dm-sl-s', text: '또는 다른 방식을 선택해서 로그인하세요.' }),
  el('div', { class: 'dm-sl-form', 'data-at': 'form' }, el('i', { class: 'dm-sl-in', text: 'name@work-email.com' }), el('i', { class: 'dm-sl-go', text: '이메일로 로그인하기' }),
    el('em', { text: '또는 다음으로 로그인' }), el('div', { class: 'dm-sl-two' }, el('i', {}, art('dm-ic', G), 'Google'), el('i', {}, art('dm-ic', APPLE), 'Apple'))),
  el('b', { class: 'dm-sl-had', text: '이미 로그인하셨네요!' }),
  el('div', { class: 'dm-sl-ws' }, el('u', { text: '우' }), el('p', {}, el('b', { text: '우리 팀' }), el('span', { text: 'our-team.slack.com' })), el('i', { 'data-at': 'open', text: '열기' }))) as HTMLElement;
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
  return { steps: 3,
    scenes: {
      sign: { tab: '로그인 | Slack', host: 'slack.com', logo: slackMark, page: slackSign },
      allow: { tab: 'Slack', host: 'slack.com', logo: slackMark, page: slackAllow },
      done: { tab: 'Lively', host: 'lvly.io', logo: () => livFace(), page: slackDone },
    },
    beats: [
      { step: 1, scene: 'sign', at: 'form', say: '슬랙에 로그인해요', sub: '평소 슬랙에 쓰는 이메일로 로그인해요.', hold: 1500 },
      { step: 1, scene: 'sign', at: 'open', say: '우리 팀이 보이면 열기를 눌러요', sub: '이미 로그인돼 있으면 아래에 우리 팀이 나와요.', click: true },
      { step: 2, scene: 'allow', at: 'team', say: '우리 팀이 맞는지 봐요', hold: 700 },
      { step: 2, scene: 'allow', at: 'ok', say: '허용을 눌러요', click: true },
      { step: 3, scene: 'done', at: 'app', say: '앱으로 돌아가기를 누르면 끝나요', click: true, hold: 1300 },
    ] };
}

/** 한 바퀴에 걸리는 시간(ms) — 시험이 너무 길어지지 않게 지킨다. */
export const demoLength = (p: DemoPlan): number => p.beats.reduce((n, b) => n + FIRST_MS + MOVE_MS + (b.click ? PRESS_MS : 0) + (b.hold ?? HOLD_MS), 0);

/**
 * 무대를 세운다. 문서에 붙은 뒤 play() 를 부른다 — 떼면 스스로 멈춘다.
 *  움직임 줄이기 설정이면 커서가 미끄러지지 않고 누를 곳에 바로 선다(connect.css).
 */
export function demoStage(plan: DemoPlan, o: { onSeen(): void }): DemoStage {
  const tab = el('span', { class: 'dm-tab' }) as HTMLElement, host = el('b') as HTMLElement;
  const chrome = el('div', { class: 'dm-chrome' }, el('div', { class: 'dm-bar' }, el('i'), el('i'), el('i'), tab), el('div', { class: 'dm-addr' }, art('dm-ic', LOCK), host)) as HTMLElement;
  const page = el('div', { class: 'dm-page' }) as HTMLElement, spot = el('span', { class: 'dm-spot' }) as HTMLElement, cur = art('dm-cur', CURSOR);
  const cam = el('div', { class: 'dm-cam' }, chrome, page, spot, cur) as HTMLElement;
  const box = el('div', { class: 'dm-box', 'data-app': 'false' }, cam) as HTMLElement;
  const dots = el('div', { class: 'dm-dots' }, ...Array.from({ length: plan.steps }, () => el('i'))) as HTMLElement;
  const fit = el('div', { class: 'dm-fit' }, box) as HTMLElement;
  const say = el('p', { class: 'dm-say' }) as HTMLElement;
  const art0 = el('div', { class: 'dm-art', 'aria-hidden': 'true' }, say, fit, dots) as HTMLElement;
  const node = el('div', { class: 'dm' }, el('ol', { class: 'sr-only' }, ...plan.beats.map((b) => el('li', { text: b.sub ? `${b.say}. ${b.sub}` : b.say }))), art0) as HTMLElement;
  let run = 0, seen = false, shown = '', timer: ReturnType<typeof setTimeout> | undefined;
  const scale = (): void => { const w = fit.clientWidth, h = fit.clientHeight; if (w && h) box.style.setProperty('--dm-k', String(Math.min(w / DEMO_W, h / DEMO_H, 1))); };
  const see = (): void => { if (!seen) { seen = true; node.dataset.seen = 'true'; o.onSeen(); } };
  const show = (name: string): void => {
    if (shown === name) return;
    const s = plan.scenes[name]; shown = name;
    box.dataset.app = s.app ? 'true' : 'false';
    tab.replaceChildren(s.logo(), el('span', { text: s.tab })); host.textContent = s.host;
    delete page.dataset.st; page.replaceChildren(s.page());
    spot.style.transition = 'none'; spot.dataset.on = 'false';   // 앞 화면에서 비추던 자리가 새 화면 위에 남지 않게
  };
  /** 비출 곳으로 다가간다 — 작은 창에서도 단추의 글이 읽히게 그 자리를 가운데 두고 키운다. 화면이 바뀔 때는 전체를 먼저 보인다. */
  const near = (x: number, y: number): void => {
    const at = (v: number, full: number): number => Math.min(0, Math.max(full * (1 - ZOOM), full / 2 - v * ZOOM));
    cam.style.transform = `translate(${at(x, DEMO_W)}px, ${at(y, DEMO_H)}px) scale(${ZOOM})`; cam.style.transformOrigin = '0 0';
  };
  const far = (): void => { cam.style.transform = 'none'; };
  /** 비출 곳의 자리 — 줄인 배율을 되돌려 무대 좌표로 읽는다. */
  const aim = (at: string): void => {
    const t = page.querySelector<HTMLElement>(`[data-at="${at}"]`); if (!t) return;
    const b = cam.getBoundingClientRect(), r = t.getBoundingClientRect(), k = b.width / DEMO_W || 1, pad = 7;
    const x = (r.left - b.left) / k, y = (r.top - b.top) / k, w = r.width / k, h = r.height / k;
    Object.assign(spot.style, { left: `${x - pad}px`, top: `${y - pad}px`, width: `${w + pad * 2}px`, height: `${h + pad * 2}px` });
    cur.style.transform = `translate(${x + w * 0.62}px, ${y + h * 0.58}px)`;
    near(x + w / 2, y + h / 2);
  };
  const step = (i: number, my: number): void => {
    const wait = (ms: number, f: () => void): void => { timer = setTimeout(() => { if (my !== run) return; if (!node.isConnected) { stop(); return; } f(); }, ms); };
    if (i >= plan.beats.length) { see(); shown = ''; cur.dataset.on = 'false'; wait(500, () => step(0, my)); return; }
    const b = plan.beats[i]; if (shown !== b.scene) far(); show(b.scene); scale();
    say.replaceChildren(el('i', { text: String(b.step) }), el('b', { text: b.say }), el('span', { text: b.sub ?? '' }));
    node.dataset.beat = String(i);
    Array.from(dots.children).forEach((d, n) => { (d as HTMLElement).dataset.st = n + 1 < b.step ? 'done' : n + 1 === b.step ? 'now' : ''; });
    spot.dataset.on = 'false'; delete cur.dataset.press;
    wait(FIRST_MS, () => { scale(); cur.dataset.on = 'true'; spot.style.transition = ''; spot.dataset.on = 'true'; aim(b.at); wait(MOVE_MS, () => {
      const after = (): void => { delete cur.dataset.press; if (b.set) page.dataset.st = b.set; wait(b.hold ?? HOLD_MS, () => step(i + 1, my)); };
      if (!b.click) { after(); return; }
      cur.dataset.press = 'true'; wait(PRESS_MS, after);
    }); });
  };
  function stop(): void { run += 1; clearTimeout(timer); window.removeEventListener('resize', scale); }
  return { node, stop, skip: see, get seen() { return seen; },
    play() { stop(); shown = ''; window.addEventListener('resize', scale); step(0, run); } };
}
