// guest-rules.ts — «이 컴퓨터에서 격리 실행»(#6707)의 판정. DOM 과 앱의 다리를 모른다(표로 시험한다 — scripts/me-guest.test.mjs).
//  앱(desktop/main/guest.mjs state)이 준 값을 읽고, 지금 무엇을 말하고 무엇을 권할지 정한다. 준비가 끝나지 않았으면 끝났다고 말하지 않고,
//  쓸 수 없을 때는 언제나 중앙 컴퓨터에서 일할 수 있다고 함께 말한다.

const PHASES = ['ready', 'idle', 'preparing', 'needs-consent', 'needs-reboot', 'unsupported', 'off'] as const;
export type GuestPhase = typeof PHASES[number];
export interface GuestTool { id: string; name: string; vendor: string; bytes: number; wanted: boolean; installing: boolean; installed: boolean }
export interface GuestFolder { id: string; name: string; write: boolean; ok: boolean; reason: string | null }
export interface GuestState {
  state: GuestPhase; reason: string | null; text: string; percent: number | null;
  enabled: boolean; lan: boolean; sessions: number; bytes: number;
  size: { cpus: number; memoryGb: number } | null;
  /** 격리 실행이 쓸 메모리(GB) 고르기. gb 는 고른 값이고, 켜져 있는 동안 고쳤으면 다음에 켤 때의 값이다. 옛 앱이면 null 이다. */
  memory: { usual: number; gb: number; choices: number[] } | null;
  folders: GuestFolder[]; tools: GuestTool[];
  /** 이 컴퓨터에서 «나중에» 라고 답한 때(ms). 어느 워크스페이스에서 답했든 같다. 앱이 주지 않으면 null. */
  laterAt: number | null;
  /** 라이블리를 처음 설치한 컴퓨터라 앱이 묻지 않고 준비를 시작했다. */
  quiet: boolean;
  /** 이 컴퓨터가 받는 묶음의 오픈소스 고지 주소. 앱이 주지 않으면 빈 글. */
  notices: string;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(obj).filter((x) => str(x.id)) : []);

/** 앱이 준 값 → 화면이 쓸 모양. 이 앱에 격리 실행이 없거나(옛 앱 · 리눅스) 모르는 상태면 null 이고, 그 칸을 그리지 않는다. */
export function readGuestState(raw: unknown): GuestState | null {
  const o = obj(raw);
  const state = PHASES.find((p) => p === o.state);
  if (!state || (o.available !== true && state !== 'unsupported')) return null;
  const size = obj(o.size), cpus = num(size.cpus), mem = num(size.memoryMb);
  const memory = obj(o.memory), choices = Array.isArray(memory.choices) ? memory.choices.map(num).filter(Boolean) : [];
  return {
    state, reason: str(o.reason) || null, text: str(o.text), percent: typeof o.percent === 'number' && o.percent >= 0 && o.percent <= 100 ? Math.floor(o.percent) : null,
    laterAt: num(o.laterAt) || null, quiet: o.quiet === true, notices: /^https:\/\//.test(str(o.notices)) ? str(o.notices) : '', enabled: o.enabled === true, lan: o.lan === true, sessions: num(o.sessions), bytes: num(o.bytes),
    size: cpus && mem ? { cpus, memoryGb: Math.round(mem / 1024) } : null,
    memory: choices.includes(num(memory.gb)) ? { usual: num(memory.usual), gb: num(memory.gb), choices } : null,
    folders: list(o.folders).map((f) => ({ id: str(f.id), name: str(f.name) || '폴더', write: f.write === true, ok: f.ok !== false, reason: str(f.reason) || null })),
    tools: list(o.harnesses).map((h) => ({ id: str(h.id), name: str(h.name) || str(h.id), vendor: str(h.vendor), bytes: num(h.bytes), wanted: h.wanted === true, installing: h.installing === true, installed: h.installed === true })),
  };
}

export type GuestAction = 'enable' | 'platform' | 'resume';
export interface GuestView {
  pill: string; tone: 'ok' | 'warn' | 'none'; text: string;
  action: GuestAction | null; actionText: string;
  /** undefined = 막대 없음 · null = 끝을 모르는 막대 · 0~100 = 그만큼 */
  progress?: number | null;
}
const CENTRAL = '작업은 중앙 컴퓨터에서 계속할 수 있습니다.';
const sizeText = (bytes: number): string => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)}GB` : `${Math.max(1, Math.round(bytes / 1e6))}MB`);

export function guestView(s: GuestState): GuestView {
  const none = { action: null, actionText: '' } as const;
  switch (s.state) {
    case 'unsupported':
      return { pill: '쓸 수 없음', tone: 'none', text: `${s.text || '이 컴퓨터에서는 쓸 수 없습니다.'} ${CENTRAL}`, ...none };
    case 'needs-consent':
      if (s.enabled && s.reason === 'platform-off') return { pill: '승인 필요', tone: 'warn', text: `${s.text} ${CENTRAL}`, action: 'platform', actionText: '기능 켜기' };
      return { pill: '준비 전', tone: 'none', action: 'enable', actionText: '준비하기',
        text: `준비하면 이 컴퓨터에서도 AI가 일합니다.${s.bytes ? ` 약 ${sizeText(s.bytes)}를 내려받습니다.` : ''}${s.reason === 'platform-off' ? ' Windows 기능을 켜는 관리자 승인이 한 번 필요합니다.' : ''}` };
    case 'needs-reboot':
      return { pill: '재시작 필요', tone: 'warn', text: `컴퓨터를 다시 시작하고 로그인하면 남은 준비를 이어갑니다. ${CENTRAL}`, ...none };
    case 'preparing':
      return { pill: s.percent === null ? '준비 중' : `준비 중 ${s.percent}%`, tone: 'none', text: `${s.text || '준비하고 있습니다.'} ${CENTRAL}`, ...none, progress: s.percent };
    case 'ready':
      return { pill: '켜짐', tone: 'ok', text: s.sessions ? `작업 ${s.sessions}개가 돌고 있습니다.` : '바로 쓸 수 있습니다. 작업이 없으면 10분 뒤에 꺼서 메모리를 돌려줍니다.', ...none };
    case 'idle':
      return { pill: '쉬는 중', tone: 'ok', text: '작업을 시작하면 자동으로 켜집니다. 지금은 메모리를 쓰지 않습니다.', ...none };
    default: {
      const failed = ['start-failed', 'download-failed', 'server-unreachable'].includes(s.reason ?? '');
      if (failed) return { pill: '문제 있음', tone: 'warn', text: `${s.text} 「다시 시도」를 눌러 주세요. ${CENTRAL}`, action: 'resume', actionText: '다시 시도' };
      if (s.reason === 'disk-damaged') return { pill: '문제 있음', tone: 'warn', text: `${s.text} ${CENTRAL}`, ...none };
      if (s.reason === 'elsewhere') return { pill: '다른 워크스페이스에서 사용 중', tone: 'none', text: `${s.text} ${CENTRAL}`, ...none };
      if (s.reason === 'cut') return { pill: '연결 끊음', tone: 'warn', text: `${s.text} ${CENTRAL}`, ...none };
      return { pill: '꺼짐', tone: 'none', text: `${s.text || '꺼져 있습니다.'} ${CENTRAL}`, ...none };
    }
  }
}

/** 켜짐 · 꺼짐 스위치가 보일 값. 준비를 허락하기 전에는 스위치를 그리지 않는다(null). */
export function guestSwitch(s: GuestState): boolean | null {
  if (!s.enabled) return s.state === 'off' && s.reason === 'disabled' ? false : null;
  return true;
}

/** 메모리 고르기 아래의 글. later 는 켜져 있는 크기와 고른 크기가 달라 다시 켜야 바뀔 때다. */
export function memoryNote(s: GuestState): { text: string; later: boolean } {
  const now = s.state === 'ready' ? s.size?.memoryGb : undefined, gb = s.memory?.gb;
  return now && gb && now !== gb ? { later: true, text: `지금은 ${now}GB로 켜져 있습니다. 다음에 켤 때 ${gb}GB로 바뀝니다.` }
    : { later: false, text: '크게 잡을수록 세션을 더 많이 열 수 있습니다. 쓴 메모리는 작업이 모두 끝나 꺼질 때 돌려줍니다.' };
}

export const folderNote = (f: GuestFolder): string => (f.ok ? (f.write ? '읽기와 쓰기' : '읽기만')
  : f.reason === 'folder-changed' ? '다른 폴더로 바뀌어 열지 않았습니다' : '지금 열 수 없습니다. 장치가 연결되어 있는지 확인해 주세요');

/**
 * 준비할 때 미리 골라 둘 AI 도구. 이미 고른 것이 있으면 그대로, 없으면 연결한 AI 계정에 맞는 것이다.
 *  맞는 계정이 없거나 읽지 못했으면(null) 전부 골라 두고 사람이 뺀다.
 */
export function defaultTools(s: GuestState, connected: readonly string[] | null): string[] {
  const chosen = s.tools.filter((t) => t.wanted).map((t) => t.id), mine = toolsOf(s, connected);
  return chosen.length ? chosen : mine.length ? mine : s.tools.map((t) => t.id);
}
/** 연결한 AI 계정 가운데 격리 실행에서 쓸 수 있는 도구의 것. */
export const toolsOf = (s: GuestState, connected: readonly string[] | null): string[] => s.tools.map((t) => t.id).filter((id) => connected?.includes(id));

/** [나중에] 뒤에 이만큼은 먼저 묻지 않는다. 설정 «내 컴퓨터» 에서는 언제든 준비할 수 있다. */
export const GUEST_PROMPT_SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;
interface PromptFacts { guest: GuestState | null; snoozedAt: unknown; now: number }
const saidLater = (o: PromptFacts): boolean =>
  [o.snoozedAt, o.guest?.laterAt].some((at) => typeof at === 'number' && Number.isFinite(at) && at <= o.now && o.now - at < GUEST_PROMPT_SNOOZE_MS);
/**
 * 앱에 들어왔을 때 먼저 물을까. 앱과 웹에서 여는 세션은 격리 실행이 기본이라(상민 2026-12-23), 쓸 수 있는 컴퓨터면 모두 한 번 묻는다.
 *  라이블리를 처음 설치한 컴퓨터는 앱이 묻지 않고 준비하므로(quiet) 여기에 걸리지 않는다.
 */
export const shouldPromptGuest = (o: PromptFacts): boolean => o.guest?.state === 'needs-consent' && !o.guest.enabled && !saidLater(o);
/** 준비는 시작했고 Windows 기능의 관리자 승인만 남았다. 이 승인은 운영체제가 요구해서 묻지 않을 수 없다. */
export const shouldPromptPlatform = (o: PromptFacts): boolean => o.guest?.state === 'needs-consent' && o.guest.enabled && o.guest.reason === 'platform-off' && !saidLater(o);
/** 묻지 않고 시작한 준비를 알릴 때. 받기 시작한 다음이다. 그 전에는 Windows 의 승인이 필요한지 아직 모른다. */
export const quietStarted = (s: GuestState): boolean => s.quiet && s.state === 'preparing' && s.reason === 'download';
/** 뒤에서 하는 일을 알리는 글의 끝 문장. 붙임 빈칸이라 좁은 알림에서도 이 문장이 통째로 한 줄에 선다. */
export const KEEP_USING = '계속\u00a0쓰셔도\u00a0돼요.';
/** 묻지 않고 시작한 준비를 알리는 글. 용량과 «격리 실행» 은 말하지 않는다(원준 2026-12-24 «너무 어렵고 쓸데없다»). 자세한 것은 [진행 보기] 에 있다. */
export const QUIET_TEXT = `필요한 파일을 받고 있어요. ${KEEP_USING}`;
/** 묻지 않고 준비한 컴퓨터에서, 방금 연결한 AI 계정의 도구를 받는다고 알리는 글. 준비하기 창을 본 사람은 거기서 들었다. 받을 것이 없으면 빈 글. */
export function followText(s: GuestState, ids: readonly string[]): string {
  const more = s.quiet ? s.tools.filter((t) => ids.includes(t.id) && !t.wanted) : [];
  return more.map((t) => `${t.name} 프로그램을 ${t.vendor}에서 받아요. ${t.vendor}의 약관이 적용돼요.`).join(' ');
}
