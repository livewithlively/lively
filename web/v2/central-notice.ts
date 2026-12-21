// v2/central-notice.ts — «이 세션은 중앙 컴퓨터에서 열려요» 안내 창(#6543).
//
//  원준 2026-12-17: 웹에서 끝까지 온보딩한 사람은 앱을 깔지 않아 내 컴퓨터(노드)가 없다 → 홈에서 첫 세션이 중앙 컴퓨터에서 열리고
//   컴퓨팅 크레딧을 쓴다. 처음 [시키기] 를 누를 때 이것을 «컴퓨터를 모르는 사람» 에게 이해시키고, 그 자리에서 앱 설치로 이끈다.
//   «다시 보지 않기» 를 한 번 고르면 다시 뜨지 않는다.
//  시안 피드백(2026-12-17~18): 비유(PC방)는 넣지 않는다 · [앱 받기] 다음은 새 창이 아니라 처음 설정의 앱 문(app-gate.ts) 그
//   «받기를 누른 바로 다음» 장면이다 · 첫 문단은 원준님이 준 문장 그대로.
//
//  흐름(띄우는 자리는 run-picker.ts resolve() — 보내기 직전):
//   [중앙 컴퓨터로 시작] → 보낸다. [앱 받기] → 받기를 그 클릭 안에서 시작하고 앱 문을 연다 · 보내지 않는다(쓰던 글은 칸에 남는다).
//   Esc · 바깥 누르기 → 보내지 않는다. «다시 보지 않기» 는 단추를 눌렀을 때만 남는다(닫기는 «골랐다» 가 아니다 — session-actions 의 휴지통 확인과 같은 규칙).
//  판정은 lib/central-notice-rules.ts(순수).
import { closeOverlay, el, openOverlay, state, sv } from '../core.js';
import { desktopDownloader, desktopOs } from './desktop-download.js';
import { appGateOnce, inDesktopApp, managedWs, openAppGateFromNotice, type AppGate } from './app-gate.js';
import { fetchUsage } from './me-usage.js';
import { installOs, markNoticeSkip, noticeGetLabel, noticeMeter, readNoticeSkip, shouldShowCentralNotice, type NoticeNode } from '../lib/central-notice-rules.js';

/** 문구 — 바꿀 말은 여기 한 곳에. 첫 문단(lead)은 원준님 확정 문장(2026-12-18) 그대로다. */
export const CN_COPY = {
  title: '이 세션은 중앙 컴퓨터에서 열려요',
  leadA: '라이블리로 AI를 사용하려면 컴퓨터가 한 대 필요해요. 아직 이 컴퓨터에 라이블리 앱이 없어서, 라이블리의 ',
  leadB: '중앙 컴퓨터',
  leadC: '에서 작업합니다. 앱을 깔면 개인 컴퓨터에서 작업할 수 있어요.',
  centralTag: '지금', centralName: '중앙 컴퓨터', centralDesc: '설치 없이 바로 쓸 수 있어요',
  centralCost: '1시간에 컴퓨팅 크레딧 1이 나가요',
  meterLabel: '이번 주 남은 컴퓨팅 크레딧', meterNote: '매주 월요일에 다시 차요',
  mineTag: '추천', mineName: '내 컴퓨터', mineDesc: '앱을 깔면 이 컴퓨터가 일해요', mineDescPhone: '컴퓨터에 앱을 깔면 그 컴퓨터가 일해요',
  mineFree: '컴퓨팅 크레딧이 나가지 않아요', mineFreeApp: '앱 설치도 무료예요', mineNote: '컴퓨터가 켜져 있는 동안 일해요',
  skip: '다시 보지 않기', central: '중앙 컴퓨터로 시작',
};

export type NoticeChoice = 'central' | 'app' | null;
export interface NoticeView {
  /** [앱 받기] 단추의 말 — null 이면 단추를 두지 않는다(휴대폰 · 리눅스). */
  getLabel: string | null;
  /** 이번 주 남은 컴퓨팅 크레딧 — null 이면 막대를 그리지 않는다. */
  meter: { left: number; limit: number; pct: number } | null;
  /** [앱 받기] 를 누른 그 클릭 안에서 동기로 부른다(받기는 사용자 제스처 안에서만 열린다). */
  onGetApp?: () => void;
  /** «다시 보지 않기» 를 고르고 단추를 눌렀다. */
  onSkip?: () => void;
}

const ico = (d: string, w = '1.8'): SVGElement => sv('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
  sv('path', { d })) as SVGElement;
/** 서버(중앙 컴퓨터) — 위아래 두 칸. */
const SERVER_D = 'M5 3h14a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM5 14h14a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2zM7 6.5h.01M7 17.5h.01';
/** 노트북(내 컴퓨터) — me-computer.ts PC_ICON 과 같은 꼴. */
const LAPTOP_D = 'M20 16V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v9m16 0H4m16 0 1.28 2.55a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45L4 16';
const CLOCK_D = 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2';
const CHECK_D = 'M5 12.5l4.5 4.5L19 7.5';
const DOWN_D = 'M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 20h14';

/** 창을 띄우고 고른 것을 돌려준다. 고르지 않고 닫으면 null. */
export function askCentralNotice(v: NoticeView): Promise<NoticeChoice> {
  return new Promise((resolve) => {
    let done = false;
    const opener = document.activeElement as HTMLElement | null;
    const skip = el('input', { type: 'checkbox', 'data-act': 'skip' }) as HTMLInputElement;
    const finish = (c: NoticeChoice): void => {
      if (done) return; done = true;
      //  «다시 보지 않기» 는 단추로 골랐을 때만 남긴다 — Esc · 바깥 누르기는 그냥 닫은 것이다.
      if (c && skip.checked) v.onSkip?.();
      //  [앱 받기] 는 닫기 전에(같은 클릭 안에서) 받기를 시작한다 — 닫는 동작 뒤로 미루면 제스처가 풀린다.
      if (c === 'app') v.onGetApp?.();
      closeOverlay(back); document.removeEventListener('keydown', onKey);
      //  그냥 닫았으면 부른 자리(입력 칸)로 초점을 돌려준다 — 쓰던 글을 고치거나 다시 보낼 수 있게.
      if (c === null && opener && document.contains(opener)) opener.focus();
      resolve(c);
    };
    const meter = v.meter ? el('div', { class: 'cn-meter' },
      el('div', { class: 'cn-meter-l' }, el('span', { text: CN_COPY.meterLabel }), el('b', { text: `${v.meter.left.toLocaleString('ko-KR')} / ${v.meter.limit.toLocaleString('ko-KR')}` })),
      el('div', { class: 'cn-bar', role: 'img', 'aria-label': `${CN_COPY.meterLabel} ${v.meter.left} / ${v.meter.limit}` }, el('i', { style: `width:${v.meter.pct}%` })),
      el('div', { class: 'cn-note', text: CN_COPY.meterNote })) as HTMLElement : null;
    const central = el('div', { class: 'cn-card', 'data-card': 'central' },
      el('div', { class: 'cn-top' }, el('span', { class: 'cn-ico' }, ico(SERVER_D)), el('span', { class: 'cn-tag', text: CN_COPY.centralTag })),
      el('div', { class: 'cn-name', text: CN_COPY.centralName }),
      el('div', { class: 'cn-desc', text: CN_COPY.centralDesc }),
      el('div', { class: 'cn-fact cn-cost' }, ico(CLOCK_D, '2'), CN_COPY.centralCost),
      meter ? el('div', { class: 'cn-meta' }, meter) : null) as HTMLElement;
    const mine = el('div', { class: 'cn-card cn-rec', 'data-card': 'mine' },
      el('div', { class: 'cn-top' }, el('span', { class: 'cn-ico' }, ico(LAPTOP_D)), el('span', { class: 'cn-tag', text: CN_COPY.mineTag })),
      el('div', { class: 'cn-name', text: CN_COPY.mineName }),
      el('div', { class: 'cn-desc', text: v.getLabel ? CN_COPY.mineDesc : CN_COPY.mineDescPhone }),
      el('div', { class: 'cn-fact cn-free' }, ico(CHECK_D, '2.4'), CN_COPY.mineFree),
      el('div', { class: 'cn-fact cn-free' }, ico(CHECK_D, '2.4'), CN_COPY.mineFreeApp),
      el('div', { class: 'cn-meta' }, el('div', { class: 'cn-note', text: CN_COPY.mineNote }))) as HTMLElement;
    const goCentral = el('button', { class: 'btn btn-ghost', type: 'button', 'data-act': 'central', text: CN_COPY.central, onclick: () => finish('central') }) as HTMLButtonElement;
    const getApp = v.getLabel ? el('button', { class: 'btn btn-primary', type: 'button', 'data-act': 'app', onclick: () => finish('app') },
      ico(DOWN_D, '2.2'), v.getLabel) as HTMLButtonElement : null;
    const box = el('div', { class: 'ov-box ov-confirm cn-box', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'cnTitle' },
      el('div', { class: 'ov-head' }, el('h3', { id: 'cnTitle', text: CN_COPY.title })),
      el('p', { class: 'cn-lead' }, CN_COPY.leadA, el('b', { text: CN_COPY.leadB }), CN_COPY.leadC),
      el('div', { class: 'cn-cmp' }, central, mine),
      el('div', { class: 'cn-foot' },
        el('label', { class: 'cn-skip' }, skip, CN_COPY.skip),
        el('div', { class: 'cn-acts' }, goCentral, getApp))) as HTMLElement;
    const back = el('div', { class: 'ov-back ov-confirm-back' }, box) as HTMLElement;
    back.addEventListener('click', (e) => { if (e.target === back) finish(null); });
    const onKey = (ev: KeyboardEvent): void => { if (ev.key === 'Escape') finish(null); };
    document.addEventListener('keydown', onKey);
    openOverlay(back);
    document.body.append(back);
    (getApp ?? goCentral).focus();
  });
}

const withTimeout = <T,>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
  Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);
const localStore = (): Storage | null => { try { return window.localStorage; } catch (_) { return null; } };
const meId = (): string | number | null => (state.me as { userId?: string | number } | null)?.userId ?? null;

/**
 * 보내기 직전 — 띄울 사람이면 창을 띄우고, 보내도 되면 true. 띄울 사람이 아니면 곧바로 true.
 *  nodeId 는 이번 세션이 열릴 컴퓨터('' = 중앙), nodes 는 방금 읽은 컴퓨터 목록.
 */
export async function centralNoticeGate(nodeId: string, nodes: readonly NoticeNode[]): Promise<boolean> {
  const store = localStore(), me = meId();
  if (!shouldShowCentralNotice({ nodeId, nodes, managed: managedWs(), inDesktop: inDesktopApp(), skipped: readNoticeSkip(store, me) })) return true;
  const os = installOs(desktopOs(), navigator.userAgent || '', navigator.maxTouchPoints || 0);
  //  받기 주소 · 문 상태는 창을 띄우기 **전에** 마련한다 — [앱 받기] 를 누른 순간에 물으면 제스처가 풀려 받기가 막힌다.
  const getFile = os ? desktopDownloader() : null;
  const [gate, usage] = await Promise.all([
    withTimeout<AppGate | null>(appGateOnce(), 2500, null),
    withTimeout(fetchUsage(), 2500, null),
  ]);
  const choice = await askCentralNotice({
    getLabel: noticeGetLabel(os),
    meter: noticeMeter(usage?.plan?.compute),
    onSkip: () => { markNoticeSkip(store, me); },
    //  문 상태가 있으면 앱 문을 받기 다음 장면부터 연다(받기도 그 안에서). 없으면(못 읽음) 받기만 — 받기 도우미가 «내려받기를 시작했어요» 를 띄운다.
    onGetApp: () => { if (!(gate && openAppGateFromNotice(gate, getFile ?? undefined))) getFile?.(); },
  });
  return choice === 'central';
}
