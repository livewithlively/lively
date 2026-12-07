// app-gate-rules.ts — 앱 문(#5965 · 2026-12-07 셀프서브 온보딩)의 **판정**. DOM · 네트워크를 모른다(표로 테스트한다).
//
//  한 줄: 가입과 워크스페이스 만들기는 웹에서, 그 뒤는 데스크톱 앱에서 잇는다.
//   · 브라우저 — 아직 앱을 거치지 않은 멤버십(state='pending')이면 홈 위에 모달을 띄우고 뒤 화면을 잠근다:
//       동료 초대(관리자만 · 건너뛸 수 있다) → 앱 받기(받기를 눌러야 넘어간다) → 소개(마지막에 [온보딩 이어서 하기]) → 앱에서 이어 하기
//   · 앱 — 처음 설정이 안 끝났고 소개를 아직 안 넘겼으면 홈 위에 소개 모달을 띄운다(웹에서 보던 장부터). 넘기면 처음 설정의 다음 장면으로 간다.
//  판정 재료는 서버가 준다 — 문 상태(GET /api/ui/me/app-gate), 하다 만 자리(GET /api/ui/me/welcome 의 progress.state.gate),
//   소개를 넘겼나(리브 프로필의 share_guide_seen_at). 이 브라우저에만 남는 표식으로는 판정하지 않는다(다른 기기 · 앱에서 이어야 한다).

/** 문 상태 — null = 대상 아님(셀프호스트 · 이 정책 전의 멤버십 · 스위치 꺼짐 · 못 읽음). */
export type GateState = 'pending' | 'done' | null;
/** 웹 모달의 장면. handoff = [온보딩 이어서 하기] 를 누른 뒤 — 앱에서 이어 하라고 서 있는 장면. */
export type GateStep = 'invite' | 'get' | 'intro' | 'handoff';
export const GATE_STEPS: readonly GateStep[] = ['invite', 'get', 'intro', 'handoff'];

export interface GateSaved { step: GateStep; slide: number }
export interface GateFacts {
  state: GateState;
  /** 데스크톱 앱 안인가(preload 가 livelyDesktop 을 내어 준다). */
  inDesktop: boolean;
  /** 서버가 «처음 설정으로 보낼 사람» 이라고 했나(me.first_run). */
  firstRun: boolean;
  /** 동료를 초대할 수 있나(관리자). */
  canInvite: boolean;
  /** 서버에 남은 하다 만 자리. 없으면 null. */
  saved: GateSaved | null;
  /** 소개 카드를 끝까지 넘긴 적이 있나. */
  introSeen: boolean;
  /** 소개 카드 장 수. */
  slides: number;
}
export type GatePlan =
  | { mode: 'none' }
  | { mode: 'web-lock'; step: GateStep; slide: number }
  | { mode: 'app-intro'; slide: number };

/** 저장된 자리를 읽는다 — 모르는 장면 · 숫자가 아닌 장 번호는 버린다(없던 것으로). */
export function readGateSaved(raw: unknown): GateSaved | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as { step?: unknown; slide?: unknown };
  if (typeof o.step !== 'string' || !(GATE_STEPS as readonly string[]).includes(o.step)) return null;
  const n = typeof o.slide === 'number' && Number.isFinite(o.slide) ? Math.floor(o.slide) : 0;
  return { step: o.step as GateStep, slide: n < 0 ? 0 : n };
}

/** 장 번호를 범위 안으로 — 카드가 줄었거나 값이 깨졌으면 첫 장. */
export function clampSlide(n: number, slides: number): number {
  return Number.isInteger(n) && n >= 0 && n < slides ? n : 0;
}

/**
 * 무엇을 띄울까.
 *  · 대상이 아니면(state=null) 아무것도 — 종전 흐름(#/welcome) 그대로다.
 *  · 브라우저 + pending → 잠근다. 설 장면은 저장된 자리, 없으면 관리자는 초대 · 아니면 앱 받기.
 *      저장된 자리가 «초대» 인데 지금은 초대할 수 없으면 앱 받기로. 소개를 이미 넘겼으면(다른 기기에서) 앱에서 이어 하기로.
 *  · 브라우저 + done → 아무것도(앱을 거쳤다 — 웹도 쓴다).
 *  · 앱 + 처음 설정 대상 + 소개를 아직 안 넘김 → 소개 모달(웹에서 보던 장부터). 웹에서 [온보딩 이어서 하기] 까지 눌렀으면 띄우지 않는다.
 */
export function gatePlan(f: GateFacts): GatePlan {
  if (f.state == null) return { mode: 'none' };
  if (!f.inDesktop) {
    if (f.state !== 'pending') return { mode: 'none' };
    if (f.introSeen || f.saved?.step === 'handoff') return { mode: 'web-lock', step: 'handoff', slide: 0 };
    const first: GateStep = f.canInvite ? 'invite' : 'get';
    const step = !f.saved ? first : f.saved.step === 'invite' && !f.canInvite ? 'get' : f.saved.step;
    return { mode: 'web-lock', step, slide: step === 'intro' ? clampSlide(f.saved?.slide ?? 0, f.slides) : 0 };
  }
  if (!f.firstRun || f.introSeen || f.saved?.step === 'handoff') return { mode: 'none' };
  return { mode: 'app-intro', slide: f.saved?.step === 'intro' ? clampSlide(f.saved.slide, f.slides) : 0 };
}

/** 다음 장면 — 웹 모달에서 한 걸음. 끝(handoff)에서는 그대로다. */
export function nextGateStep(cur: GateStep): GateStep {
  const i = GATE_STEPS.indexOf(cur);
  return GATE_STEPS[Math.min(i + 1, GATE_STEPS.length - 1)]!;
}

/** 처음 설정에서 **아직 아무것도 답하지 않은** 장면 — 여기 머문 진행은 덮어써도 잃는 것이 없다(v2/onboarding.ts BEFORE_ANSWER 와 같은 뜻). */
const BEFORE_ANSWER: readonly string[] = ['intro', 'name'];
export interface PriorProgress { scene: string; state: Record<string, unknown> }
/** 서버가 준 진행(GET /api/ui/me/welcome 의 progress)에서 장면과 상태만 — 모양이 아니면 null. */
export function readPrior(raw: unknown): PriorProgress | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as { scene?: unknown; state?: unknown };
  if (typeof o.scene !== 'string' || !o.scene || !o.state || typeof o.state !== 'object' || Array.isArray(o.state)) return null;
  return { scene: o.scene, state: o.state as Record<string, unknown> };
}

/**
 * 서버에 남길 «하다 만 자리». 처음 설정(#/welcome)의 진행 저장과 같은 칸을 쓴다 — 앱에서 처음 설정을 열면 그 장면부터 선다.
 *  소개까지는 인사 장면(intro), [온보딩 이어서 하기] 를 누른 뒤는 그다음 장면(name)이다.
 *  ⚠ 이미 처음 설정을 **더 나아간** 사람(prior 가 파일 올리기 · AI 연결 …)의 자리는 건드리지 않는다 — 문 자리(gate)만 얹는다.
 *   덮어쓰면 그 사람은 앱에서 이름부터 다시 묻는다.
 */
export function gateProgress(step: GateStep, slide: number, prior?: PriorProgress | null): { scene: string; state: Record<string, unknown> } {
  const gate = { step, slide };
  if (prior && !BEFORE_ANSWER.includes(prior.scene)) return { scene: prior.scene, state: { ...prior.state, gate } };
  const scene = step === 'handoff' ? 'name' : 'intro';
  return { scene, state: { ...(prior?.state ?? {}), scene, gate } };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/**
 * 초대 칸에 적은 글에서 주소를 꺼낸다 — 쉼표 · 공백 · 줄바꿈 · 세미콜론으로 나눈다. 소문자로, 중복은 한 번만.
 *  bad = 이메일 모양이 아닌 조각(그대로 보여 주고 보내지 않는다). mine = 내 주소(나를 초대할 수 없다).
 */
export function parseInviteEmails(text: string, mine: string | null | undefined): { ok: string[]; bad: string[]; self: boolean } {
  const me = String(mine ?? '').trim().toLowerCase();
  const seen = new Set<string>(); const ok: string[] = []; const bad: string[] = []; let self = false;
  for (const raw of String(text ?? '').split(/[\s,;]+/)) {
    const v = raw.trim().toLowerCase();
    if (!v || seen.has(v)) continue;
    seen.add(v);
    if (!EMAIL_RE.test(v)) bad.push(v);
    else if (me && v === me) self = true;
    else ok.push(v);
  }
  return { ok, bad, self };
}
