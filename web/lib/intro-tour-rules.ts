// lib/intro-tour-rules.ts — 처음 설정의 소개 카드(#6066)와 «이 컴퓨터 준비» 줄의 **판정**. DOM · 다리를 모른다(표로 시험한다).
//
//  왜 한 자리에: 앱을 처음 켠 사람은 소개 카드를 넘기는 동안 앱이 뒤에서 이 컴퓨터를 준비한다(라이블리 명령어 · 작업 폴더 ·
//   웹에서 이 컴퓨터 쓰기 — desktop/main/auto-tool.mjs firstRunRows). 카드는 그 진행을 아래에 한 줄로 보이고,
//   카드를 다 넘겼는데 아직 준비 중이면 같은 줄이 화면 구석에 남아 끝날 때까지 보인다. 그 «무엇을 말할까» 가 여기다.

/** 이 사람에게 소개 카드를 띄울까 — 프로필을 읽었고 아직 끝까지 넘긴 적이 없을 때만. 못 읽었으면 띄우지 않는다(본 사람에게 또 뜨는 쪽이 더 나쁘다). */
export function introDue(profile: unknown): boolean {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return false;
  const at = (profile as { intro_seen_at?: unknown }).intro_seen_at;
  return !(typeof at === 'string' && at);
}

/** 이 사람이 마지막으로 보던 장(0부터 · liv_profile.intro_step) — 없거나 이상하면 0(처음 장). 범위는 카드가 따로 본다. */
export function introStepOf(profile: unknown): number {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return 0;
  const n = (profile as { intro_step?: unknown }).intro_step;
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : 0;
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
 *  · 앱이 준비 중(busy=tool-install)이거나 도는 걸음이 있다 → run(몇 번째 걸음인지 — 끝나지 않은 첫 걸음).
 *  · 준비가 끝났고 명령어 걸음이 완료 → done. 확인 창에서 [취소] 했으면(걸음이 하나도 안 왔다) none 이다.
 */
export function prepView(f: PrepFacts): PrepView {
  if (!f.inDesktop) return { kind: 'none' };
  const st = (id: string): RowStatus | undefined => f.rows[id];
  const failed = PREP_STEPS.find((s) => st(s.id) === 'fail');
  if (failed) return { kind: 'fail', label: failed.label };
  const running = f.busy === 'tool-install' || PREP_STEPS.some((s) => st(s.id) === 'run');
  if (running) {
    const i = PREP_STEPS.findIndex((s) => st(s.id) !== 'done');
    const at = i < 0 ? PREP_STEPS.length - 1 : i;
    return { kind: 'run', n: at + 1, total: PREP_STEPS.length, label: PREP_STEPS[at].label };
  }
  if (st('cli') === 'done') return { kind: 'done' };
  return { kind: 'none' };
}

/** 준비 줄의 글 — 겹화살괄호 없이 짧게. */
export function prepText(v: PrepView): string {
  switch (v.kind) {
    //  번호는 앱 받기부터 센다(#6152) — 1 은 웹의 «앱 설치»(app-gate-rules introLine), 앱의 준비는 2 부터.
    case 'run': return `이 컴퓨터를 준비하고 있어요 · ${v.n + 1}/${v.total + 1} ${v.label}`;
    case 'done': return '이 컴퓨터 준비를 마쳤어요';
    case 'fail': return `이 컴퓨터 준비를 마치지 못했어요 · ${v.label}. 설정의 내 컴퓨터에서 다시 할 수 있어요`;
    default: return '';
  }
}

/**
 * 마지막 장의 [연결 시작하기] 아래 한 줄 — 준비가 아직 돌면, 연결을 눌러도 준비가 끝난 뒤 이어진다고 말한다.
 *  단추는 막지 않는다: 앱은 AI 연결을 받으면 준비가 끝나길 기다렸다가 잇는다(main computerAiLogin → autoTool.wait).
 */
export function finishNote(v: PrepView): string {
  return v.kind === 'run' ? '준비가 아직 끝나지 않았어요. 연결을 눌러 두면 끝나는 대로 이어서 해요' : '';
}
