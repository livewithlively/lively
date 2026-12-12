// app-gate-rules.ts — 앱 문(#5965 · 2026-12-07 셀프서브 온보딩)의 **판정**. DOM · 네트워크를 모른다(표로 테스트한다).
//
//  한 줄: 가입과 워크스페이스 만들기는 웹에서, 그 뒤는 데스크톱 앱에서 잇는다.
//   · 브라우저 — 아직 앱을 거치지 않은 멤버십(state='pending')이면 홈 위에 모달을 띄우고 뒤 화면을 잠근다:
//       동료 초대(관리자만 · 건너뛸 수 있다) → 앱 받기(받기를 눌러야 넘어간다) → 받는 중(받은 양 — 다 받으면 설치 안내로) →
//       설치 안내(운영체제별 · [라이블리 열기]) → 앱에서 이어 하기
//   · 앱 — 모달을 띄우지 않는다(2026-12-08 원준). 처음 오는 사람은 곧장 연결 화면(처음 설정)으로 간다 — 그 판정은 부팅(main.ts)이 한다.
//  판정 재료는 서버가 준다 — 문 상태(GET /api/ui/me/app-gate), 하다 만 자리(GET /api/ui/me/welcome 의 progress.state.gate).
//   이 브라우저에만 남는 표식으로는 «어디까지 했나» 를 판정하지 않는다(다른 기기 · 앱에서 이어야 한다).
//   ★ 하나만 예외 — «브라우저에서 사용» 을 누른 것(webChosen · 2026-12-08 원준: 슬랙처럼 «뜨기는 뜨게»). 그 탭 세션 동안만 잠그지 않는다.
//     진행이 아니라 «이번에는 웹으로 본다» 는 그 자리의 선택이라 서버에 남기지 않는다 — 새 탭 · 다른 기기에서는 다시 앱을 권한다.
//  ⚠ 2026-12-08 원준: «환영합니다 다음에 나오는 건 이 다음에 뭘 해야 하는지여야지 라이블리 설명일 수 없다» — 다섯 장 소개 카드(share-guide)를
//   이 모달에서 뺐다. 그래서 «소개를 넘겼나(share_guide_seen_at)» 는 더 판정 재료가 아니다 — 다른 곳에서 안내 카드를 본 사람도 설치 안내는 봐야 한다.
//   저장 꼴의 slide 는 옛 진행과 맞추려 남겨 둔 칸이다(늘 0 으로 쓰고, 읽어도 쓰지 않는다).

/** 문 상태 — null = 대상 아님(셀프호스트 · 이 정책 전의 멤버십 · 스위치 꺼짐 · 못 읽음). */
export type GateState = 'pending' | 'done' | null;
/** 웹 모달의 장면. recv = 받는 중(받은 양) · install = 설치 안내 · handoff = [라이블리 열기] 를 누른 뒤 — 앱이 열리기를 기다리는 장면. */
export type GateStep = 'invite' | 'get' | 'recv' | 'install' | 'handoff';
export const GATE_STEPS: readonly GateStep[] = ['invite', 'get', 'recv', 'install', 'handoff'];
/** 옛 저장 꼴의 장면 이름 → 지금 장면. 종전 «설치 안내(intro)» 는 받기를 이미 누른 자리라 설치 안내로 읽는다. */
const LEGACY_STEP: Record<string, GateStep> = { intro: 'install' };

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
  /** 이 탭 세션에서 «브라우저에서 사용» 을 골랐나. 안 주면 고르지 않은 것이다. */
  webChosen?: boolean;
}
export type GatePlan =
  | { mode: 'none' }
  | { mode: 'web-lock'; step: GateStep };

/** 저장된 자리를 읽는다 — 모르는 장면 · 숫자가 아닌 장 번호는 버린다(없던 것으로). */
export function readGateSaved(raw: unknown): GateSaved | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as { step?: unknown; slide?: unknown };
  if (typeof o.step !== 'string') return null;
  const step: GateStep | null = (GATE_STEPS as readonly string[]).includes(o.step) ? (o.step as GateStep)
    : Object.prototype.hasOwnProperty.call(LEGACY_STEP, o.step) ? LEGACY_STEP[o.step]! : null;
  if (!step) return null;
  const n = typeof o.slide === 'number' && Number.isFinite(o.slide) ? Math.floor(o.slide) : 0;
  return { step, slide: n < 0 ? 0 : n };
}

/** 모달이 풀린 까닭과 그때의 사정. hadBoot = 부팅 때 주소에 갈 화면이 있었다(딥링크 · 이어 가던 대화). */
export interface UnlockFacts { why: 'web' | 'opened'; firstRun: boolean; onboardingDone: boolean; hadBoot: boolean; wsSwitched: boolean }
/**
 * 모달이 풀린 뒤 어디에 세울까 — «브라우저에서 사용» 을 고른 처음 오는 사람만 처음 설정(#/welcome)으로 보낸다.
 *  문이 없었다면 부팅이 그 사람을 보냈을 자리와 같아야 한다: 주소에 갈 화면이 있었거나 워크스페이스를 막 바꿔 온 사람은 그 자리에 둔다.
 *  앱을 거친 뒤 푼 사람(opened)은 처음 설정을 앱에서 했거나 하고 있다 — 그 자리에 둔다. 사실이 비어 있으면 옮기지 않는다.
 */
export function unlockDest(f: UnlockFacts): 'welcome' | 'stay' {
  return f.why === 'web' && f.firstRun === true && f.onboardingDone !== true && f.hadBoot !== true && f.wsSwitched !== true ? 'welcome' : 'stay';
}

/**
 * 무엇을 띄울까.
 *  · 대상이 아니면(state=null) 아무것도 — 종전 흐름(#/welcome) 그대로다.
 *  · 브라우저 + pending → 잠근다. 설 장면은 저장된 자리, 없으면 처음 오는 관리자는 초대 · 그 밖은 앱 받기.
 *      저장된 자리가 «초대» 인데 지금은 초대할 수 없으면 앱 받기로. [라이블리 열기] 를 이미 눌렀으면 앱에서 이어 하기로.
 *  · 브라우저 + pending + «브라우저에서 사용» 을 고른 탭 → 아무것도(저장된 자리가 무엇이든 — 고른 것이 이긴다).
 *  · 브라우저 + done → 아무것도(앱을 거쳤다 — 웹도 쓴다).
 *  · 앱 → 아무것도. 앱에서는 모달 없이 곧장 연결 화면으로 간다(부팅이 정한다).
 */
export function gatePlan(f: GateFacts): GatePlan {
  if (f.state == null) return { mode: 'none' };
  if (!f.inDesktop) {
    if (f.state !== 'pending') return { mode: 'none' };
    if (f.webChosen === true) return { mode: 'none' };
    if (f.saved?.step === 'handoff') return { mode: 'web-lock', step: 'handoff' };
    //  동료 초대는 처음 오는 사람에게만 먼저 묻는다 — 처음 설정을 (브라우저에서) 끝낸 사람이 다시 오면 앱 받기부터다.
    //   그 사람의 진행은 서버에 더 남지 않아, 이 구분이 없으면 올 때마다 초대부터 다시 선다.
    const first: GateStep = f.canInvite && f.firstRun ? 'invite' : 'get';
    const step = !f.saved ? first : f.saved.step === 'invite' && !f.canInvite ? 'get' : f.saved.step;
    return { mode: 'web-lock', step };
  }
  return { mode: 'none' };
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

/** 올린 파일 — 고른 수(새로 줄 선 것 + 이미 올려 건너뛴 것)와 «다 올라갔나». 앱의 처음 설정 첫 단계가 남기고(2026-12-10 — 종전엔 웹 모달), 끝낼 때 이 값으로 정리 지시의 갈래를 정한다. */
export interface GateUpload { uploaded: number; uploadDone: boolean }
/** 진행 상태에서 올린 파일 칸을 읽는다 — 모양이 아니면 «올린 것 없음». */
export function readGateUpload(state: unknown): GateUpload {
  const o = state && typeof state === 'object' ? (state as { uploaded?: unknown; uploadDone?: unknown }) : {};
  const n = typeof o.uploaded === 'number' && Number.isFinite(o.uploaded) && o.uploaded > 0 ? Math.floor(o.uploaded) : 0;
  return { uploaded: n, uploadDone: n > 0 && o.uploadDone === true };
}

/**
 * 서버에 남길 «하다 만 자리». 처음 설정(#/welcome)의 진행 저장과 같은 칸을 쓴다 — 앱에서 처음 설정을 열면 그 자리부터 선다.
 *  받기를 누르기 전까지는 인사 장면(intro), 누른 뒤는 그다음 장면(name)이다(옛 처음 설정으로 떨어져도 그 장면부터 선다).
 *  ⚠ 이미 처음 설정을 **더 나아간** 사람(prior 가 AI 연결 …)의 자리는 건드리지 않는다 — 문 자리(gate)와 올린 파일 수만 얹는다.
 *  ⚠ 올린 파일 수는 **줄이지 않는다** — 이 탭이 모르는 올리기(다른 탭 · 새로고침 전)가 이미 적혀 있으면 큰 쪽을 지킨다.
 */
export function gateProgress(step: GateStep, prior?: PriorProgress | null, up?: GateUpload | null): { scene: string; state: Record<string, unknown> } {
  const gate = { step, slide: 0 };
  const was = readGateUpload(prior?.state);
  const uploaded = Math.max(was.uploaded, up?.uploaded ?? 0);
  const upload = uploaded > 0 ? { uploaded, uploadDone: up && up.uploaded >= was.uploaded ? up.uploadDone : was.uploadDone } : {};
  if (prior && !BEFORE_ANSWER.includes(prior.scene)) return { scene: prior.scene, state: { ...prior.state, ...upload, gate } };
  const scene = step === 'invite' || step === 'get' ? 'intro' : 'name';
  return { scene, state: { ...(prior?.state ?? {}), ...upload, scene, gate } };
}

/**
 * 앱의 처음 설정(파일 올리기 단계)이 서버에 남길 진행 — **올린 파일 칸만** 얹는다(2026-12-10 원준 «파일 올리는 것도 앱에 들어가서»).
 *  앞선 진행의 장면과 다른 칸(웹 모달의 자리 gate 등)은 그대로 둔다. 앞선 진행이 없으면 받기를 누른 뒤의 장면(name)으로 적는다(gateProgress 와 같은 자리).
 *  ⚠ 올린 파일 수는 **줄이지 않는다**(gateProgress 와 같은 규칙) — 큰 쪽을 지키고, 그 «끝» 도 큰 쪽 것을 따른다.
 */
export function uploadProgress(prior: PriorProgress | null | undefined, up: GateUpload): { scene: string; state: Record<string, unknown> } {
  const was = readGateUpload(prior?.state);
  const uploaded = Math.max(was.uploaded, up.uploaded);
  const upload = uploaded > 0 ? { uploaded, uploadDone: up.uploaded >= was.uploaded ? up.uploadDone : was.uploadDone } : {};
  if (prior) return { scene: prior.scene, state: { ...prior.state, ...upload } };
  return { scene: 'name', state: { scene: 'name', ...upload } };
}
/** 두 «올린 파일» 가운데 더 나아간 쪽 — 수가 큰 쪽, 같으면 끝난 쪽(끝낼 때 이 화면이 아는 값과 서버에 적힌 값을 맞춘다). */
export function laterUpload(a: GateUpload, b: GateUpload): GateUpload {
  if (a.uploaded !== b.uploaded) return a.uploaded > b.uploaded ? a : b;
  return a.uploadDone ? a : b;
}

// ── 받는 중 — 무엇으로 보일까 ─────────────────────────────────────────────────────
//
//  ★ 2026-12-12 원준(#6152) — 받는 **파일**은 운영체제마다 하나다. 그 전엔 같은 [앱 받기] 가 계정 서버 중계(103MB) · GitHub 원본(103MB) ·
//   설치 도우미(90KB) 셋으로 갈렸다(받기 주소를 버린 #6051 버그가 겹쳐 사람마다 다른 파일을 받았다). 이제:
//   · 윈도우 — 늘 **설치 도우미**(win-installer/Lively-Setup.exe, 90KB · connect-own-ai.ts WIN_INSTALLER). 버전마다 바뀌는 설치 파일은
//     SmartScreen 평판이 쌓이지 않아 «Windows의 PC 보호» 경고가 뜬다 — 바뀌지 않는 도우미에 평판을 모은다(#4066). 진짜 설치 파일은 도우미가 받는다.
//     90KB 라 누르자마자 받아진다 — 잠깐 «받는 중» 을 보인 뒤 «다운로드 완료» 로 넘어간다(HELPER_READY_MS).
//   · 맥 — 늘 같은 .dmg(최신 릴리스). ★ 2026-12-12 원준 «다운 다 받았는지 감지를 못하고 계속 빙빙» — GitHub 은 다른 사이트의 화면이
//     응답을 읽게 해 주지 않아(CORS 없음) 화면이 끝을 알 길이 없다. 그래서 맥은 **계정 서버 중계**로 받는다: 같은 파일을 계정 서버가
//     내려보내며 보낸 양을 적어 두고(GET /dl/progress), 화면이 그 양으로 퍼센트를 그리고 끝나면 설치 안내(.dmg 그림)로 넘어간다.
//     중계를 못 타면(계정 로그인 없음 · 자리 없음 · 원본을 못 엶) 계정 서버가 원본으로 돌려보낸다(direct) — 그때는 끝을 모르니
//     돌지 않고 [다음] 을 앞세운다(blind).
//   판정: dlWay(어느 길로) · dlFaceFor(도우미 · 원본 — 시간으로) · dlFace(중계 — 계정 서버가 말한 양으로).

/** 계정 서버가 말해 주는 내려받기 상태(GET /dl/progress). */
export interface DlProgress { state: string; sent: number; total: number | null }
/**
 * 화면에 보일 모양.
 *  · progress — 받은 양과 전체를 안다(퍼센트).  · counting — 받고 있는데 전체를 모른다(받은 양만).
 *  · waiting — 아직 시작을 못 봤다(잠깐).        · blind — 브라우저가 받는 중이고 끝을 이 화면이 모른다(원본에서 직접).
 *  · done — 다 받았다.                           · stopped — 받다가 끊겼다(다시 받기).
 */
export type DlFace =
  | { kind: 'progress'; pct: number; sent: number; total: number }
  | { kind: 'counting'; sent: number }
  | { kind: 'waiting' } | { kind: 'blind' } | { kind: 'done' } | { kind: 'stopped' };
/** 받는 길 — helper(윈도우 설치 도우미) · relay(맥 · 계정 서버 중계 — 끝을 안다) · direct(원본 — 끝을 모른다). */
export type DlWay = 'helper' | 'relay' | 'direct';
/** 이 운영체제는 어느 길로 받나. relay — 계정 서버가 중계 주소를 줬나. 윈도우는 중계가 있어도 도우미다(평판). */
export function dlWay(os: 'mac' | 'win' | 'linux' | null, relay: boolean): DlWay {
  if (os === 'win') return 'helper';
  if (os === 'mac' && relay) return 'relay';
  return 'direct';
}
/**
 * [앱 받기] 를 누른 뒤 설 장면 — 윈도우(도우미)는 곧장 설치 안내(«다운로드 완료» 그림), 그 밖은 받는 중.
 *  ★ 2026-12-13(#6173 공동창업자 윈도우 실측 «다운로드 완료 · Lively-Setup.exe 파일 열기 그림이 먼저 떠야 한다») — 도우미는 90KB 라
 *   누르는 순간 받아진다. 그 사이에 «받는 중» 고리(1.5초)와 «100% 완료» 고리(1.2초)를 거치면 사람이 기다리는 것은 그림이 아니라 고리다.
 *   받는 중 장면은 받은 양을 아는 맥(중계)과 끝을 모르는 길에만 남는다. 저장된 자리가 받는 중이어도 윈도우는 설치 안내에 선다(app-gate.ts).
 */
export function afterGetStep(way: DlWay): GateStep {
  return way === 'helper' ? 'install' : 'recv';
}
/** 윈도우 설치 도우미(90KB)를 «다 받았다» 로 보기까지(ms) — 누른 뒤 브라우저가 받는 시간에 넉넉히. */
export const HELPER_READY_MS = 1500;
/** 도우미 · 원본 길 — 받기를 누른 뒤 지난 시간 → 화면 모양. 윈도우만 끝을 안다(받는 파일이 작고 늘 같다). */
export function dlFaceFor(os: 'mac' | 'win' | 'linux' | null, waitedMs: number, readyMs = HELPER_READY_MS): DlFace {
  if (os === 'win') return waitedMs >= readyMs ? { kind: 'done' } : { kind: 'waiting' };
  return { kind: 'blind' };
}
/** 중계 길 — «시작을 못 봤다» 를 이만큼 기다린 뒤에는 모른다고 말한다(묻기는 계속한다 — dlFinal). */
export const DL_WAIT_MS = 8000;
/**
 * 중계 길 — 계정 서버가 말한 양 → 화면 모양. waitedMs 는 받기를 누른 뒤 지난 시간.
 *  ⚠ 퍼센트는 내림한다 — 99.6% 를 100 으로 보이면 «다 받았다» 로 읽힌다. 100 은 상태가 done 일 때만이다.
 */
export function dlFace(p: DlProgress | null, waitedMs: number): DlFace {
  const st = p?.state;
  if (st === 'done') return { kind: 'done' };
  if (st === 'aborted') return { kind: 'stopped' };
  if (st === 'direct') return { kind: 'blind' };
  if (p && (st === 'starting' || st === 'sending')) {
    const sent = Number.isFinite(p.sent) && p.sent > 0 ? p.sent : 0;
    if (typeof p.total === 'number' && p.total > 0) return { kind: 'progress', pct: Math.min(99, Math.floor((sent / p.total) * 100)), sent: Math.min(sent, p.total), total: p.total };
    return { kind: 'counting', sent };
  }
  return waitedMs > DL_WAIT_MS ? { kind: 'blind' } : { kind: 'waiting' };
}
/**
 * 받은 양을 그만 물어도 되나 — 계정 서버가 끝을 말했을 때만(다 받음 · 끊김 · 원본으로 돌려보냄).
 *  ★ «한참 모름» 은 끝이 아니다 — 시작을 늦게 본 것일 수 있어 계속 묻는다.
 */
export function dlFinal(p: DlProgress | null): boolean {
  const st = p?.state;
  return st === 'done' || st === 'aborted' || st === 'direct';
}
/** 바이트 → «63 MB» · «1.2 GB». 10 MB 아래는 소수 한 자리. */
export function fmtBytes(n: number): string {
  const v = Number.isFinite(n) && n > 0 ? n : 0;
  const mb = v / (1024 * 1024);
  if (mb >= 1024) return (mb / 1024).toFixed(1) + ' GB';
  return (mb >= 10 ? String(Math.floor(mb)) : mb.toFixed(1)) + ' MB';
}
/** 진행 번호(pid) — 계정 서버가 받는 꼴(영숫자 · _ · - 16~64자). */
export const PID_RE = /^[A-Za-z0-9_-]{16,64}$/;
/** 다 받은 뒤 설치 안내로 넘어가기 전에 «다운로드 완료» 를 보이는 시간(ms). 받는 화면에는 할 일이 없어 사람을 붙들 까닭이 없다. */
export const DL_DONE_ADVANCE_MS = 1200;

// ── 설치 안내 — 운영체제별 ───────────────────────────────────────────────────────

/** 한 걸음 = 한 줄. 화면이 번호를 붙인다. */
export interface InstallStep { t: string }
/**
 * 내려받은 뒤 할 일 — 맥 · 그 밖은 **두 줄**(세 번째 걸음 · 앱 열기는 화면의 단추가 맡는다), 윈도우는 세 줄(아래).
 *  · 맥: 설치 파일(.dmg)을 열면 뜨는 창에서 앱을 Applications 폴더로 끌어다 놓는다 — 화면은 그 창을 그림(installArt)으로 보인다.
 *    폴더 이름은 그 창에 적힌 대로 쓴다(Applications — 설치 창의 바로 가기는 한글 맥에서도 이 이름이다).
 *  · 윈도우: 설치기는 한 번 실행하면 끝난다(desktop/package.json nsis.oneClick) — «설치 창의 안내를 따라» 같은 걸음이 없다.
 *    다만 받은 파일은 설치 도우미라 열면 앱을 더 받는다 — 그 걸음을 따로 말한다(#6173).
 *  · 그 밖(리눅스 · 모름): 받는 곳에서 고른 파일을 설치한다.
 *  · 첫 줄은 파일이 **어디 있는지**(브라우저의 다운로드 목록) 말한다 — 웹 화면은 받은 파일을 대신 실행해 줄 수 없다(2026-12-10 원준).
 */
export function installSteps(os: 'mac' | 'win' | 'linux' | null): InstallStep[] {
  if (os === 'mac') return [
    { t: '브라우저의 다운로드 목록에서 Lively .dmg 파일을 엽니다.' },
    { t: 'Lively를 Applications 폴더로 끌어다 놓습니다.' },
  ];
  //  윈도우는 세 걸음(#6173 2026-12-13 공동창업자 «그 다음에 exe로 200mb정도 추가로 받는 그림») — 받은 파일은 90KB 설치 도우미라,
  //   열면 도우미가 진짜 설치 파일(Lively-Setup-<판>.exe, 2026-12 기준 108,340,904바이트 · 도우미 창에는 «103MB» 로 보인다)을 더 받는다.
  //   그 몇 분을 모르면 «다 받았는데 왜 또 받지» 가 된다. 크기는 «약 100MB» 로 말한다(«200MB» 는 맥 .dmg 의 크기라 윈도우와 다르다).
  //   설치기는 끝나면 앱을 스스로 연다(desktop/package.json nsis.runAfterFinish) — 안 열릴 때는 아래 단추.
  if (os === 'win') return [
    { t: '브라우저의 다운로드 목록에서 Lively-Setup 파일을 열어요.' },
    { t: '설치 도우미가 앱(약 100MB)을 더 받아 설치해요.' },
    { t: '설치가 끝나면 라이블리가 열려요. 안 열리면 아래 버튼을 눌러요.' },
  ];
  return [
    { t: '열린 페이지에서 이 컴퓨터에 맞는 설치 파일을 받습니다.' },
    { t: '받은 파일로 설치한 뒤 아래 버튼을 누릅니다.' },
  ];
}
/**
 * 설치 안내 머리에 곁들일 그림 — 맥은 «설치 창»(앱 → Applications). 윈도우는 걸음마다 그림이 붙는다(installStepArt).
 *  ★ 윈도우(2026-12-12 원준 «파란 [라이블리 열기] 를 누르고 싶지, 받은 파일을 열어 설치해야겠다는 느낌이 안 든다»): 웹 화면은 받은 파일을
 *   대신 실행할 수 없다(브라우저가 막는다). 그래서 그 파일이 **어디에 어떤 모습으로** 있는지를 그림으로 보인다. 나머지는 그림이 없다.
 */
//  ★ 2026-12-13(#6173) 윈도우 그림은 걸음 안으로 들어갔다 — 1 다운로드 목록(받은 Lively-Setup 파일) · 2 설치 도우미 창(약 100MB 를 더 받는다).
//   걸음마다 그 걸음의 그림을 붙이면 «무엇을 열고 → 그 다음 무엇이 뜨는지» 가 순서대로 읽힌다. 머리 그림(이 함수)은 맥만 남는다.
export function installArt(os: 'mac' | 'win' | 'linux' | null): 'dmg' | null {
  return os === 'mac' ? 'dmg' : null;
}
/** 설치 안내 i 번째 걸음(0부터)에 붙일 그림 — 윈도우만: 0 = 다운로드 목록, 1 = 설치 도우미 창. 나머지는 없다. */
export function installStepArt(os: 'mac' | 'win' | 'linux' | null, i: number): 'dl' | 'helper' | null {
  if (os !== 'win') return null;
  return i === 0 ? 'dl' : i === 1 ? 'helper' : null;
}
/**
 * 설치 안내의 머리를 «다운로드 완료» 로 세우나 — 이 화면의 [앱 받기] 가 이 컴퓨터의 설치 파일을 받은 운영체제(맥 · 윈도우)일 때만.
 *  그 밖(리눅스 · 모름)은 받는 곳 페이지를 열었을 뿐이라 «받았다» 고 말할 수 없다 — 종전 «앱 설치» 머리 그대로.
 */
export function installDone(os: 'mac' | 'win' | 'linux' | null): boolean {
  return os === 'mac' || os === 'win';
}

/**
 * 받는 동안 띄우는 소개 카드(#6066) 아래의 한 줄 — 받기가 어디까지 왔고, 다 받았으면 무엇을 하면 되나.
 *  ★ 2026-12-12 원준 «다운 받는 도중에 우리 그 모달 보여주려 했었는데» — 12-07 에 정한 흐름은 «앱 받기 → [다운로드 중] 라이블리 소개 →
 *   온보딩 이어서 하기» 다. 카드가 받는 화면을 가리니, 할 일(받은 파일을 열어 설치)을 카드 아래 이 줄이 대신 말한다
 *   (카드를 넘기는 동안 설치를 시작해도 된다 — 설치 창은 카드와 따로 돈다).
 *  ★ 번호를 붙이지 않는다(#6173 2026-12-13) — 종전(#6152)엔 «1/4 앱 설치» 로 앱의 준비(2/4~4/4)와 한 번호로 셌는데, 앱의 준비 줄이
 *   제 걸음만 세게(1/3~3/3 · intro-tour-rules prepText) 바뀌어 «1/4» 는 어디에도 없는 넷째 걸음을 말하게 됐다. 이 줄은 «앱 설치 · …» 로 시작한다.
 *  kind: run(도는 표시) · info(표시 없음 — 사람이 할 일이 남았다 · 끝을 모르는 채 돌지 않는다).
 */
export interface IntroLine { kind: 'run' | 'done' | 'info' | 'fail'; text: string }
export function introLine(face: DlFace, os: 'mac' | 'win' | 'linux' | null): IntroLine {
  const head = '앱 설치';
  if (face.kind === 'waiting') return { kind: 'run', text: `${head} · 앱을 내려받고 있어요` };
  if (face.kind === 'progress') return { kind: 'run', text: `${head} · 앱을 내려받고 있어요 · ${face.pct}%` };
  if (face.kind === 'counting') return { kind: 'run', text: `${head} · 앱을 내려받고 있어요 · ${fmtBytes(face.sent)}` };
  if (face.kind === 'stopped') return { kind: 'fail', text: `${head} · 내려받기가 멈췄어요. 다시 받아 주세요` };
  if (os === 'win') return { kind: 'info', text: `${head} · 다운로드 목록에서 Lively-Setup 파일을 열어 주세요` };
  //  맥 — 다 받은 것을 안다(중계)면 «다 받았다» 를 먼저 말한다. 모르면(원본) 끝나면 열라고 한다.
  if (os === 'mac') return face.kind === 'done'
    ? { kind: 'info', text: `${head} · 다 받았어요. Lively 파일을 열어 설치해 주세요` }
    : { kind: 'info', text: `${head} · 다운로드가 끝나면 Lively 파일을 열어 설치해 주세요` };
  return { kind: 'info', text: `${head} · 받은 파일을 열어 설치해 주세요` };
}

// ── 얼굴의 머리 — 워크스페이스 타일과 제목 ─────────────────────────────────────────

/** 타일에 넣을 한 글자 — 이름의 첫 글자(영문은 대문자). 이름이 없으면 L(라이블리). 서로게이트 쌍은 가르지 않는다. */
export function wsInitial(name: string | null | undefined): string {
  const first = Array.from(String(name ?? '').trim())[0];
  return first ? first.toUpperCase() : 'L';
}
/** «<워크스페이스 이름> 시작» — 이름이 없으면 «라이블리 시작». */
export function gateTitle(name: string | null | undefined): string {
  const n = String(name ?? '').trim();
  return (n || '라이블리') + ' 시작';
}

// ── «브라우저에서 사용» 표식 — 그 탭 세션 동안만 ───────────────────────────────────

export const WEB_CHOSEN_KEY = 'lively-apg-web';
interface KV { getItem(k: string): string | null; setItem(k: string, v: string): void }
/** 이 탭 세션에서 «브라우저에서 사용» 을 골랐나. 저장소가 막혔으면(프라이빗 창) 고르지 않은 것으로 읽는다 — 던지지 않는다. */
export function readWebChosen(store: KV | null | undefined): boolean {
  try { return !!store && store.getItem(WEB_CHOSEN_KEY) === '1'; } catch (_) { return false; }
}
/** 골랐다고 남긴다. 못 남기면 false — 이번 화면은 그대로 풀리고, 새로 고치면 다시 묻는다. */
export function markWebChosen(store: KV | null | undefined): boolean {
  try { if (!store) return false; store.setItem(WEB_CHOSEN_KEY, '1'); return true; } catch (_) { return false; }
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

// ── 초대 칸 — 한 명씩 칩으로(#6173) ─────────────────────────────────────────────────
//  ★ 2026-12-13 공동창업자 «여러 명 초대할 때 어떻게 써야 하는지 — 너무 넓고 광활한 텍스트 입력칸이라 감이 안 옴».
//   큰 글 상자 대신 한 줄 칸에 주소를 적고 Enter(또는 쉼표 · 띄어쓰기)를 누르면 그 주소가 칩 하나가 된다. 여러 주소를 붙여 넣으면 한꺼번에 칩이 된다.
//   칩마다 그 자리에서 판정한다 — 모양이 아니면 빨간 칩, 내 주소면 회색 칩(보내지 않는다). 보낼 때는 칩의 주소를 parseInviteEmails 로 다시 고른다
//   (보내는 요청 · 몸통은 종전 그대로).

/** 칩 하나 — ok(보낸다) · bad(이메일 모양이 아니다) · self(내 주소 — 보내지 않는다). */
export type InviteChipKind = 'ok' | 'bad' | 'self';
export interface InviteChip { email: string; kind: InviteChipKind }
/** 칸을 나누는 글자 — parseInviteEmails 와 같다(쉼표 · 공백 · 줄바꿈 · 세미콜론). */
const INVITE_SEP = /[\s,;]+/;
/**
 * 칸에 적힌 글 → 칩이 될 조각(done)과 칸에 남길 글(rest).
 *  · final(Enter · 칸을 떠남 · 붙여 넣기 · 보내기) — 남은 글까지 전부 조각이 된다.
 *  · 적는 중 — 나누는 글자 **뒤에 오는 마지막 조각**은 아직 적는 중이라 칸에 남긴다(«a@x.com, b@» → 칩 a@x.com · 칸 «b@»).
 */
export function splitInviteDraft(text: string, final: boolean): { done: string[]; rest: string } {
  const s = String(text ?? '');
  const parts = s.split(INVITE_SEP);
  const last = parts.pop() ?? '';
  const done = parts.map((x) => x.trim()).filter(Boolean);
  if (final) { if (last.trim()) done.push(last.trim()); return { done, rest: '' }; }
  return { done, rest: last };
}
/**
 * 칩을 더한다 — 소문자로, 이미 있는 주소(대소문자 무관)는 다시 더하지 않는다. 모양이 아니면 bad, 내 주소면 self.
 *  ⚠ 판정은 parseInviteEmails 와 같은 규칙이다 — 칩이 ok 인데 보낼 때 빠지는 일이 없어야 한다.
 */
export function addInviteChips(chips: readonly InviteChip[], tokens: readonly string[], mine: string | null | undefined): InviteChip[] {
  const me = String(mine ?? '').trim().toLowerCase();
  const out = chips.slice();
  const seen = new Set(out.map((c) => c.email));
  for (const raw of tokens) {
    const v = String(raw ?? '').trim().toLowerCase();
    if (!v || seen.has(v)) continue;
    seen.add(v);
    out.push({ email: v, kind: !EMAIL_RE.test(v) ? 'bad' : me && v === me ? 'self' : 'ok' });
  }
  return out;
}

// ── 덮개 — 문 상태를 읽는 동안 셸을 가린다(#6173) ────────────────────────────────────
//  ★ 2026-12-13 공동창업자(윈도우 · 매니지드 운영) «동료 초대가 뜨기 바로 전에 잠깐 워크스페이스가 반짝하고 뜸».
//   까닭: 부팅(v2/main.ts bootV2)이 셸 뿌리를 곧바로 드러내고 골격(레일 · 사이드바)을 그린 **뒤에** 문 상태를 물었고(계정 서버까지 한 바퀴),
//   답을 받고도 목록(loadData) · 첫 화면까지 다 그린 뒤에야 모달을 띄웠다. 그동안 뒤의 워크스페이스가 그대로 보였다.
//   고침: 문이 설 수 있는 부팅이면 셸을 드러내는 그 자리에서 **같은 색의 불투명 덮개**를 동기로 깐다. 답이 «잠그지 않음» 이면 곧바로 걷고,
//   «잠금» 이면 모달이 그 위에 선 뒤 걷는다(같은 바탕이라 이음매가 없다). 못 읽으면(한도 · 오류) 걷는다 — 덮개도 잠금처럼 «못 읽으면 열린다».
//  덮지 않는 자리: 앱 안(모달이 없다) · 계정 체계가 없는 워크스페이스(묻지 않는다) · 이 탭에서 «브라우저에서 사용» 을 골랐다 ·
//   이 브라우저에서 이 사람의 문이 «잠그지 않음» 으로 읽힌 적이 있다(아래 표식 — 앱을 거친 사람은 매번 덮개를 보지 않는다).
export interface CoverFacts {
  /** 계정 체계가 있는 워크스페이스(매니지드 — me.workspace.hub_url)인가. */
  managed: boolean;
  inDesktop: boolean;
  webChosen: boolean;
  /** 이 브라우저에서 이 사람의 문이 마지막으로 «잠그지 않음» 으로 읽혔나(readGateClear). */
  knownClear: boolean;
}
export function coverAtBoot(f: CoverFacts): boolean {
  return f.managed === true && f.inDesktop !== true && f.webChosen !== true && f.knownClear !== true;
}
/** 덮개를 스스로 걷기까지(ms) — 부팅이 문 상태를 기다리는 한도(planAppGate 3.5초)에 여유를 더했다. 무슨 일이 있어도 이보다 오래 가리지 않는다. */
export const COVER_MAX_MS = 5000;
/** «이 사람의 문은 잠그지 않음» 표식 — 이 브라우저(워크스페이스 주소마다 저장소가 따로다)에 사람 id 로 남긴다. */
export const GATE_CLEAR_KEY = 'lively-apg-clear';
interface KVR { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }
/** 이 사람의 문이 «잠그지 않음» 으로 읽힌 적이 있나. 사람 id 를 모르거나 저장소가 막혔으면 false(덮는 쪽) — 던지지 않는다. */
export function readGateClear(store: Pick<KVR, 'getItem'> | null | undefined, userId: string | number | null | undefined): boolean {
  const id = userId == null ? '' : String(userId);
  if (!id) return false;
  try { return !!store && store.getItem(GATE_CLEAR_KEY) === id; } catch (_) { return false; }
}
/**
 * 계정 서버가 답한 문 상태를 남긴다 — pending 이면 표식을 지우고(다음 부팅은 덮는다), 그 밖(done · 대상 아님)이면 남긴다(덮지 않는다).
 *  ⚠ 답을 못 받은 부팅(한도 · 오류)은 부르지 않는다 — 모르는 것을 «잠그지 않음» 으로 적지 않는다. 던지지 않는다.
 */
export function noteGateClear(store: KVR | null | undefined, userId: string | number | null | undefined, st: GateState): void {
  const id = userId == null ? '' : String(userId);
  if (!store || !id) return;
  try { if (st === 'pending') store.removeItem(GATE_CLEAR_KEY); else store.setItem(GATE_CLEAR_KEY, id); } catch (_) { /* 프라이빗 창 */ }
}
