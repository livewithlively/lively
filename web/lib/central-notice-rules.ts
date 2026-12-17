// lib/central-notice-rules.ts — «이 세션은 중앙 컴퓨터에서 열려요» 안내 창의 판정(순수 · #6543).
//
//  원준 2026-12-17: 웹에서 끝까지 온보딩한 사람은 기기에 앱을 깔지 않아 노드(내 컴퓨터)가 없다. 그래서 홈에서 첫 세션을 돌리면
//   중앙 컴퓨터에서 열리고 컴퓨팅 크레딧을 쓴다. 보내기 직전에 이것을 «컴퓨터를 모르는 사람» 도 알게 말하고, 앱 설치로 이끈다.
//   «다시 보지 않기» 를 한 번 고르면 다시 뜨지 않는다.
//  창은 v2/central-notice.ts, 띄우는 자리는 v2/run-picker.ts resolve()(보내기 직전).

/** 이 판정이 읽는 컴퓨터 한 대 — run-prefs RunNode 의 부분. */
export interface NoticeNode { mine?: boolean; shared?: boolean }

export interface NoticeFacts {
  /** 이번 세션이 열릴 컴퓨터 — '' 는 중앙 컴퓨터. */
  nodeId: string;
  /** 이 사람이 볼 수 있는 컴퓨터 목록(내 것 · 공유). */
  nodes: readonly NoticeNode[];
  /** 계정 체계를 쓰는 워크스페이스(매니지드)인가 — 컴퓨팅 크레딧은 매니지드에만 있다. */
  managed: boolean;
  /** 데스크톱 앱 안인가 — 앱 안에서는 «이 컴퓨터에 앱이 없다» 가 거짓이다. */
  inDesktop: boolean;
  /** «다시 보지 않기» 를 골랐나. */
  skipped: boolean;
}

/** 내 소유인가 — 구 게이트웨이(mine 미보고)면 «공유가 아니면 내 것»(run-prefs nodeIsMine 과 같은 폴백). */
const isMine = (n: NoticeNode): boolean => (typeof n.mine === 'boolean' ? n.mine : !n.shared);

/**
 * 안내 창을 띄우나 — 매니지드 · 브라우저 · 중앙 컴퓨터에서 열림 · **내 컴퓨터가 한 대도 없음** · 다시 보지 않기를 고르지 않음.
 *  내 컴퓨터가 있는데(꺼져 있어서) 중앙에서 열리는 사람에게는 띄우지 않는다 — «아직 이 컴퓨터에 앱이 없다» 가 거짓이다.
 */
export function shouldShowCentralNotice(f: NoticeFacts): boolean {
  if (f.nodeId !== '' || !f.managed || f.inDesktop || f.skipped) return false;
  return !f.nodes.some(isMine);
}

/** 이 기기의 저장소 — localStorage 의 부분(시험이 바꾼다). */
export interface NoticeStore { getItem(k: string): string | null; setItem(k: string, v: string): void }
export const CENTRAL_NOTICE_SKIP_KEY = 'lively-central-notice-skip';
/** 사람마다 따로 — 한 브라우저를 여럿이 쓰면 남이 고른 «다시 보지 않기» 를 물려받지 않는다. */
const skipKey = (me: string | number | null | undefined): string => `${CENTRAL_NOTICE_SKIP_KEY}:${me ?? ''}`;
/** «다시 보지 않기» 를 골랐나. 못 읽으면 false(다시 보인다). */
export function readNoticeSkip(store: NoticeStore | null | undefined, me: string | number | null | undefined): boolean {
  try { return !!store && store.getItem(skipKey(me)) === '1'; } catch (_) { return false; }
}
/** 골랐다고 남긴다. 못 남기면 false — 다음 보내기에 다시 묻는다. */
export function markNoticeSkip(store: NoticeStore | null | undefined, me: string | number | null | undefined): boolean {
  try { if (!store) return false; store.setItem(skipKey(me), '1'); return true; } catch (_) { return false; }
}

/**
 * 앱을 깔 수 있는 기기인가 — 맥 · 윈도우만. desktop-download desktopOs 는 글자만 보므로 아이폰(«like Mac OS X») · 아이패드(데스크톱 꼴
 *  «Macintosh» 에 손가락 입력)도 mac 으로 읽는다 — 그 둘과 안드로이드는 여기서 걸러 null.
 */
export function installOs(os: 'mac' | 'win' | 'linux' | null, ua: string, touchPoints: number): 'mac' | 'win' | null {
  if (/iphone|ipad|ipod|android/i.test(ua)) return null;
  if (os === 'mac' && touchPoints > 1) return null;
  return os === 'mac' || os === 'win' ? os : null;
}
/** [앱 받기] 단추의 말 — 앱을 깔 수 있는 운영체제(맥 · 윈도우)만. 그 밖(휴대폰 · 리눅스)은 null — 단추를 두지 않는다. */
export function noticeGetLabel(os: 'mac' | 'win' | 'linux' | null): string | null {
  return os === 'mac' ? 'Mac용 앱 받기' : os === 'win' ? 'Windows용 앱 받기' : null;
}

/** 플랜의 이번 주 컴퓨팅 크레딧(me-usage PlanMeterView 의 부분). */
export interface NoticeMeterIn { used: number; limit: number | null }
/**
 * 남은 컴퓨팅 크레딧 막대 — 한도가 있을 때만. 남은 양은 0 아래로 내려가지 않는다(넘어 쓴 만큼 음수로 보이지 않게).
 *  한도가 없거나(무제한 · 옛 계정 서버) 못 읽었으면 null — 막대를 그리지 않는다.
 */
export function noticeMeter(m: NoticeMeterIn | null | undefined): { left: number; limit: number; pct: number } | null {
  if (!m || typeof m.limit !== 'number' || !(m.limit > 0) || typeof m.used !== 'number' || !Number.isFinite(m.used)) return null;
  const left = Math.max(0, Math.round((m.limit - m.used) * 10) / 10);
  return { left, limit: m.limit, pct: Math.max(0, Math.min(100, Math.round((left / m.limit) * 100))) };
}
