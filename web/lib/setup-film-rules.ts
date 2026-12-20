// lib/setup-film-rules.ts — 처음 설정의 «설치 영상»(v2/setup-film.ts)과 «이 컴퓨터 준비» 줄의 **판정**. DOM · 다리를 모른다(표로 시험한다).
//
//  왜: 앱을 처음 켠 사람은 온보딩 영상(기초)을 보는 동안 앱이 뒤에서 이 컴퓨터를 준비한다(라이블리 명령어 · 작업 폴더 ·
//   웹에서 이 컴퓨터 쓰기 — desktop/main/auto-tool.mjs firstRunRows). 영상 아래에 그 진행(1/3~3/3)을 보이고,
//   처음 설치할 때만 잠시 기다린다. 실패하거나 오래 걸리면 완료 처리 없이 영상을 닫을 수 있다.
import { boundElsewhere, type ComputerState } from './computer-rules.js';

/** 연결 상태나 프로필 응답 지연만으로 처음 설치라고 판단하지 않는다. */
export function needsSetupFilm(s: ComputerState | null, origin: string): boolean {
  if (!s || s.setup.done || s.setup.skipped || boundElsewhere(s.gatewayUrl, origin)) return false;
  return s.busy === 'tool-install' || (!s.cli.found && !s.kitVersion && !s.node.id);
}

/** 진행 알림의 «완료»와 별개로, 지금 이 컴퓨터가 실제로 연결됐는지 확인한다. AI 도구는 가져오기에서 다룬다. */
export function prepReady(s: ComputerState | null, origin: string): boolean {
  if (!s?.cli?.found || s.cli.outdated || s.cli.broken || !s.setup?.done || s.busy) return false;
  try { if (new URL(s.gatewayUrl || '').origin !== origin) return false; } catch { return false; }
  return !!s.node?.id && s.node.running === true && s.node.connected === true;
}

/** 이 사람에게 설치 영상을 띄울까 — 프로필을 읽었고 온보딩 영상을 아직 본 적이 없을 때만. 못 읽었으면 띄우지 않는다(본 사람에게 또 뜨는 쪽이 더 나쁘다). */
export function filmDue(profile: unknown): boolean {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return false;
  const at = (profile as { welcome_film_seen_at?: unknown }).welcome_film_seen_at;
  return !(typeof at === 'string' && at);
}

/** 앱이 밟는 준비 걸음 — 이름(id)은 앱의 줄 이름(auto-tool.firstRunRows)과 같다. 글은 사람에게 보일 짧은 이름이다. */
export const PREP_STEPS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'cli', label: '라이블리 도구 설치' },
  { id: 'workroot', label: '작업 폴더 등록' },
  { id: 'node', label: '이 컴퓨터 연결' },
];

export type RowStatus = 'run' | 'done' | 'fail';

/**
 * 앱의 진행 알림 한 줄({ step, text }) → 준비 걸음의 상태. 준비 걸음이 아니거나 상태를 못 읽으면 null.
 *  앱은 줄을 «이름 — 진행 중 | 완료 | 실패[: 사유]» 로 보낸다(computer-bridge progressOfRow).
 */
export function readPrepProgress(p: unknown): { id: string; status: RowStatus } | null {
  if (!p || typeof p !== 'object') return null;
  const o = p as { step?: unknown; text?: unknown };
  if (typeof o.step !== 'string' || typeof o.text !== 'string') return null;
  if (!PREP_STEPS.some((s) => s.id === o.step)) return null;
  //  건너뜀(그 걸음이 할 일이 없었다)은 끝난 것으로 읽는다 — 아니면 «진행 중» 에 머문다.
  const m = / — (진행 중|완료|실패|건너뜀)(?::|$)/.exec(o.text);
  if (!m) return null;
  return { id: o.step, status: m[1] === '완료' || m[1] === '건너뜀' ? 'done' : m[1] === '실패' ? 'fail' : 'run' };
}

export interface PrepFacts {
  /** 앱 안인가(다리가 있나) — 브라우저에는 준비할 컴퓨터가 없다. */
  inDesktop: boolean;
  /** 앱이 지금 하는 일(ComputerState.busy). */
  busy: string | null;
  /** 이 화면이 받은 준비 걸음의 상태. */
  rows: Readonly<Record<string, RowStatus>>;
  /** 현재 상태를 다시 읽어 실제 준비 완료를 확인했나. 알림만으로 완료 처리하지 않는다. */
  ready?: boolean;
  /** 앞의 알림을 놓친 경우 현재 상태로 확인한 걸음. */
  step?: number;
}

export type PrepView =
  | { kind: 'none' }
  | { kind: 'run'; n: number; total: number; label: string }
  | { kind: 'done' }
  | { kind: 'fail'; label: string };

/**
 * 준비 줄에 무엇을 말할까.
 *  · 앱 밖 · 준비를 시작한 적 없음 → 말하지 않는다(none).
 *  · 걸음이 하나라도 실패 → fail(어느 걸음인지).
 *  · 앱이 준비 중(busy=tool-install)이거나 도는 걸음이 있다 → run. 몇 번째 걸음인지는 지금 도는 걸음, 없으면 마지막으로 끝난 걸음의 다음.
 *    (화면이 늦게 듣기 시작해 앞 걸음의 알림을 놓쳐도 1/3 에 머물지 않는다.)
 *  · 현재 상태로 실제 연결까지 확인했을 때만 done. 알림만 완료됐으면 마지막 걸음에서 확인을 기다린다.
 */
export function prepView(f: PrepFacts): PrepView {
  if (!f.inDesktop) return { kind: 'none' };
  const st = (id: string): RowStatus | undefined => f.rows[id];
  const failed = PREP_STEPS.find((s) => st(s.id) === 'fail');
  if (failed) return { kind: 'fail', label: failed.label };
  if (f.ready === true && !f.busy) return { kind: 'done' };
  const running = f.busy === 'tool-install' || Object.keys(f.rows).length > 0 || f.step !== undefined;
  if (running) {
    let at = PREP_STEPS.findIndex((s) => st(s.id) === 'run');
    if (at < 0) {
      const lastDone = PREP_STEPS.reduce((acc, s, i) => (st(s.id) === 'done' ? i : acc), -1);
      at = Math.min(Math.max(lastDone + 1, (f.step || 1) - 1), PREP_STEPS.length - 1);
    }
    return { kind: 'run', n: at + 1, total: PREP_STEPS.length, label: PREP_STEPS[at].label };
  }
  return { kind: 'none' };
}

/** 영상 창을 닫지 않고 상태 확인을 다시 할 수 있게 안내한다. */
export const PREP_RETRY_WHERE = '다시 시도하거나 영상을 닫고 설정에서 이 컴퓨터의 연결을 확인할 수 있어요.';

/** 준비 줄의 글 — 겹화살괄호 없이 짧게. */
export function prepText(v: PrepView): string {
  switch (v.kind) {
    case 'run': return `이 컴퓨터를 준비하고 있어요 · ${v.n}/${v.total} ${v.label}`;
    case 'done': return '이 컴퓨터 준비를 마쳤어요 · 3/3';
    case 'fail': return `이 컴퓨터 준비를 마치지 못했어요 · ${v.label}`;
    default: return '';
  }
}

//  잠금 시간(원준 2026-12-20 «강제하는 시간이 너무 짧아 … 오류가 없는데 오류 있어서 먼저 닫아야 할 것 같은 느낌» · «n분 단위로 훨씬 늘려야»).
//   처음 설치는 Node.js 와 라이블리 명령어를 받느라 몇 분 걸린다. 30초에 «길어지고 있어요» 와 [다시 확인] 을 띄우면 멀쩡한 설치가 고장처럼 보였다.
//   그래서 시간을 «연 뒤로» 재지 않고 «마지막으로 한 걸음 나아간 뒤로» 잰다 — 걸음이 넘어가는 동안은 잠그고, 한 걸음에 오래 머물 때만 푼다.
//   다만 앱을 무기한 잠그지는 않는다(#6450) — 전체 상한을 따로 둔다.
/** 한 걸음(1/3 · 2/3 · 3/3)에 이만큼 머물면 멈춘 것으로 보고 닫기를 연다. */
export const PREP_STALL_MS = 5 * 60_000;
/** 걸음이 계속 넘어가도 영상을 연 뒤 이만큼 지나면 닫기를 연다. */
export const PREP_GATE_MAX_MS = 10 * 60_000;
/** 상태 조회 한 번의 제한 시간이다. */
export const PREP_CHECK_MAX_MS = 15_000;
/** 설치 중에 상태 조회가 이만큼 내리 실패해야 실패를 알린다 — 앱이 설치로 바쁠 때 한 번 늦은 답을 고장으로 말하지 않는다. */
export const PREP_READ_FAIL_MS = 60_000;

export interface CloseGate {
  /** 영상을 닫을 수 있나. */
  enabled: boolean;
  /** ready일 때만 설치 후 다음 단계로 이동한다. */
  kind: 'open' | 'check' | 'wait' | 'ready' | 'failed' | 'late';
  /** 진행 줄의 둘째 줄 — 빈 글이면 말하지 않는다. */
  aside: string;
}
/** 설치가 돌고 있는 동안의 둘째 줄 — 몇 분 걸린다는 것을 먼저 말한다(빨리 안 끝나도 고장이 아니다). */
export const PREP_WAIT_ASIDE = '처음 설치는 몇 분 걸려요. 끝나면 영상을 닫을 수 있어요.';
/** 한 걸음에 오래 머물렀거나 전체 상한을 넘겼을 때 — 닫아도 설치는 멈추지 않는다(영상 창은 앱의 설치를 지켜보기만 한다). */
export const PREP_LATE_ASIDE = '설치가 예상보다 오래 걸리고 있어요. 영상을 닫아도 설치는 멈추지 않아요.';
/**
 * 설치 영상을 닫을 수 있나.
 *  · 정상적인 첫 설치가 도는 동안 막는다 — 한 걸음에 PREP_STALL_MS 넘게 머물거나(stalledMs), 연 뒤 PREP_GATE_MAX_MS 가 지나면(waitedMs) 연다.
 *  · stalledMs 를 모르면 waitedMs 로 잰다(연 뒤로 한 걸음도 안 나아간 것과 같다).
 */
export function filmCloseGate(v: PrepView, o: { waitedMs?: number; stalledMs?: number } = {}): CloseGate {
  const waited = Number.isFinite(o.waitedMs) ? (o.waitedMs as number) : 0;
  const stalled = Number.isFinite(o.stalledMs) ? (o.stalledMs as number) : waited;
  switch (v.kind) {
    case 'run':
      return waited >= PREP_GATE_MAX_MS || stalled >= PREP_STALL_MS
        ? { enabled: true, kind: 'late', aside: PREP_LATE_ASIDE }
        : { enabled: false, kind: 'wait', aside: PREP_WAIT_ASIDE };
    case 'done': return { enabled: true, kind: 'ready', aside: '이제 영상을 닫고 시작할 수 있어요' };
    case 'fail': return { enabled: true, kind: 'failed', aside: PREP_RETRY_WHERE };
    default:
      return { enabled: true, kind: 'check', aside: '이 컴퓨터의 준비 상태를 확인하고 있어요' };
  }
}

/** 설치 중에 닫으려 할 때의 안내. */
export const FILM_WAIT = {
  title: '아직 설치 중이에요',
  body: '처음 설치는 몇 분 걸려요. 설치가 끝나면 닫을 수 있어요.',
  ok: '확인',
} as const;

/**
 * 상태 조회가 실패했을 때 실패로 말할까.
 *  · 다리가 없다 → 곧바로(앱을 새로 받아야 한다).
 *  · 설치가 도는 중이라고 마지막으로 읽었다 → 내리 실패한 시간이 PREP_READ_FAIL_MS 를 넘을 때만.
 *  · 그 밖(설치가 끝났거나 아직 안 읽었다) → 곧바로 — 닫기 직전 확인(verify)은 지금 상태를 봐야 한다.
 */
export function readFailShown(o: { bridge: boolean; installing: boolean; failingMs: number }): boolean {
  if (!o.bridge || !o.installing) return true;
  return Number.isFinite(o.failingMs) && o.failingMs >= PREP_READ_FAIL_MS;
}
