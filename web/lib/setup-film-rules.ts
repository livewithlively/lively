// lib/setup-film-rules.ts — 처음 설정의 «설치 영상»(v2/setup-film.ts)과 «이 컴퓨터 준비» 줄의 **판정**. DOM · 다리를 모른다(표로 시험한다).
//
//  왜: 앱을 처음 켠 사람은 온보딩 영상(기초)을 보는 동안 앱이 뒤에서 이 컴퓨터를 준비한다(라이블리 명령어 · 작업 폴더 ·
//   웹에서 이 컴퓨터 쓰기 — desktop/main/auto-tool.mjs firstRunRows). 영상 아래에 그 진행(1/3~3/3)을 보이고,
//   ★ 준비가 끝나기 전에는 영상을 닫지 못한다 — 닫으려 하면 «조금만 기다려 주세요» 를 알린다(원준 2026-12-14).
//   실패 · 못 읽음(옛 앱) · 너무 오래 걸림이면 막지 않는다(filmCloseGate) — 사람을 가두지 않는다.
//   영상이 뜨지 않는 사람(이미 본 사람)에게만 같은 줄이 화면 구석에 남는다. 그 «무엇을 말할까» 가 여기다.

/** 이 사람에게 설치 영상을 띄울까 — 프로필을 읽었고 온보딩 영상을 아직 본 적이 없을 때만. 못 읽었으면 띄우지 않는다(본 사람에게 또 뜨는 쪽이 더 나쁘다). */
export function filmDue(profile: unknown): boolean {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return false;
  const at = (profile as { welcome_film_seen_at?: unknown }).welcome_film_seen_at;
  return !(typeof at === 'string' && at);
}

/** 앱이 밟는 준비 걸음 — 이름(id)은 앱의 줄 이름(auto-tool.firstRunRows)과 같다. 글은 사람에게 보일 짧은 이름이다. */
export const PREP_STEPS: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'cli', label: '라이블리 명령어 설치' },
  { id: 'workroot', label: '작업 폴더 등록' },
  { id: 'node', label: '웹에서 이 컴퓨터 쓰기 켜기' },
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
 *  · 준비가 끝났고 명령어나 마지막 걸음이 완료 → done. 확인 창에서 [취소] 했으면(걸음이 하나도 안 왔다) none 이다.
 */
export function prepView(f: PrepFacts): PrepView {
  if (!f.inDesktop) return { kind: 'none' };
  const st = (id: string): RowStatus | undefined => f.rows[id];
  const failed = PREP_STEPS.find((s) => st(s.id) === 'fail');
  if (failed) return { kind: 'fail', label: failed.label };
  const running = f.busy === 'tool-install' || PREP_STEPS.some((s) => st(s.id) === 'run');
  if (running) {
    let at = PREP_STEPS.findIndex((s) => st(s.id) === 'run');
    if (at < 0) {
      const lastDone = PREP_STEPS.reduce((acc, s, i) => (st(s.id) === 'done' ? i : acc), -1);
      at = Math.min(lastDone + 1, PREP_STEPS.length - 1);
    }
    return { kind: 'run', n: at + 1, total: PREP_STEPS.length, label: PREP_STEPS[at].label };
  }
  if (st('cli') === 'done' || st('node') === 'done') return { kind: 'done' };
  return { kind: 'none' };
}

/** 준비를 다시 할 곳 — 왼쪽 아래 내 프로필(환경설정 창)의 «내 컴퓨터» 칸(web/v2/me-modal.ts COMPUTER_SEC · [설정 시작]). */
export const PREP_RETRY_WHERE = '왼쪽 아래 내 프로필 › 내 컴퓨터에서 다시 할 수 있어요';

/** 준비 줄의 글 — 겹화살괄호 없이 짧게. */
export function prepText(v: PrepView): string {
  switch (v.kind) {
    case 'run': return `이 컴퓨터를 준비하고 있어요 · ${v.n}/${v.total} ${v.label}`;
    case 'done': return '이 컴퓨터 준비를 마쳤어요';
    case 'fail': return `이 컴퓨터 준비를 마치지 못했어요 · ${v.label}`;
    default: return '';
  }
}

/** 준비가 이만큼 돌아도 안 끝나면 영상 닫기를 더 막지 않는다(멈춘 준비에 사람이 갇히지 않게). 영상이 열린 때부터 센다. */
export const PREP_GATE_MAX_MS = 10 * 60_000;
/** 앱이 지금 상태를 답하기 전 — 이만큼은 «아직 모른다» 로 보고 닫기를 막는다(답이 끝내 없으면 막지 않는다). */
export const PREP_CHECK_MAX_MS = 15_000;

export interface CloseGate {
  /** 영상을 닫을 수 있나. */
  enabled: boolean;
  /** open 말할 것 없음 · check 상태 확인 중(막음) · wait 설치 중(막음) · ready 준비 완료 · failed 실패(열어 줌) · late 너무 오래(열어 줌). */
  kind: 'open' | 'check' | 'wait' | 'ready' | 'failed' | 'late';
  /** 진행 줄의 둘째 줄 — 빈 글이면 말하지 않는다. */
  aside: string;
}
/**
 * 설치 영상을 닫을 수 있나.
 *  · 준비 중(run) → 막는다. 단, 영상이 열린 지 PREP_GATE_MAX_MS 가 지나면 열어 준다(late).
 *  · 끝남(done) → 연다. · 실패(fail) → 연다 — 기다려도 끝나지 않는다. 다시 할 곳을 말한다.
 *  · 말할 것 없음(none) — 앱의 답을 아직 못 받았으면(known=false) 잠깐 막는다(설치가 이미 돌고 있을 수 있다).
 *    답을 받았거나 PREP_CHECK_MAX_MS 가 지나면 연다(준비할 것 없음 · 진행을 못 읽는 옛 앱 · 확인 창에서 [취소]).
 */
export function filmCloseGate(v: PrepView, o: { waitedMs?: number; known?: boolean } = {}): CloseGate {
  const waited = Number.isFinite(o.waitedMs) ? (o.waitedMs as number) : 0;
  switch (v.kind) {
    case 'run':
      return waited >= PREP_GATE_MAX_MS
        ? { enabled: true, kind: 'late', aside: '준비가 길어지고 있어요. 닫아도 계속 진행돼요' }
        : { enabled: false, kind: 'wait', aside: '설치가 끝나면 영상을 닫을 수 있어요' };
    case 'done': return { enabled: true, kind: 'ready', aside: '이제 영상을 닫고 시작할 수 있어요' };
    case 'fail': return { enabled: true, kind: 'failed', aside: PREP_RETRY_WHERE };
    default:
      return o.known === false && waited < PREP_CHECK_MAX_MS
        ? { enabled: false, kind: 'check', aside: '' }
        : { enabled: true, kind: 'open', aside: '' };
  }
}

/** 설치 중에 닫으려 할 때의 안내. */
export const FILM_WAIT = {
  title: '아직 설치 중이에요',
  body: '조금만 더 기다려 주세요. 설치가 끝나면 닫을 수 있어요.',
  ok: '확인',
} as const;
