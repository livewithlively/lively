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

// ── 받는 중 — 받은 양을 무엇으로 보일까 ──────────────────────────────────────────

/** 계정 서버가 말해 주는 내려받기 상태(GET /dl/progress). */
export interface DlProgress { state: string; sent: number; total: number | null }
/**
 * 화면에 보일 모양.
 *  · progress — 받은 양과 전체를 안다(퍼센트).  · counting — 받고 있는데 전체를 모른다(받은 양만).
 *  · waiting — 아직 시작을 못 봤다(잠깐).        · blind — 브라우저가 원본에서 직접 받는다 · 계정 서버가 모른다(브라우저의 내려받기 표시를 보라고 한다).
 *  · done — 다 받았다.                           · stopped — 받다가 끊겼다(다시 받기).
 */
export type DlFace =
  | { kind: 'progress'; pct: number; sent: number; total: number }
  | { kind: 'counting'; sent: number }
  | { kind: 'waiting' } | { kind: 'blind' } | { kind: 'done' } | { kind: 'stopped' };
/** «시작을 못 봤다» 를 이만큼 기다린 뒤에는 모른다고 말한다. */
export const DL_WAIT_MS = 8000;
/**
 * 받은 양 → 화면 모양. waitedMs 는 받기를 누른 뒤 지난 시간.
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
 *  ★ «한참 모름» 은 끝이 아니다 — 시작을 늦게 본 것일 수 있어 계속 묻는다(2026-12-12 원준 «10초면 받는데 계속 내려받는 중»:
 *   종전엔 8초 동안 못 보면 묻기를 멈춰, 그 뒤에 받기가 잡혀도 화면은 끝까지 «모름» 으로 돌았다).
 */
export function dlFinal(p: DlProgress | null): boolean {
  const st = p?.state;
  return st === 'done' || st === 'aborted' || st === 'direct';
}
/** 다 받은 뒤 설치 안내로 넘어가기 전에 100% 를 보이는 시간(ms). 받는 화면에는 할 일이 없어(올리기는 앱으로 갔다) 사람을 붙들 까닭이 없다. */
export const DL_DONE_ADVANCE_MS = 1200;
/** 바이트 → «63 MB» · «1.2 GB». 10 MB 아래는 소수 한 자리. */
export function fmtBytes(n: number): string {
  const v = Number.isFinite(n) && n > 0 ? n : 0;
  const mb = v / (1024 * 1024);
  if (mb >= 1024) return (mb / 1024).toFixed(1) + ' GB';
  return (mb >= 10 ? String(Math.floor(mb)) : mb.toFixed(1)) + ' MB';
}
/** 진행 번호(pid) — 계정 서버가 받는 꼴(영숫자 · _ · - 16~64자). */
export const PID_RE = /^[A-Za-z0-9_-]{16,64}$/;

// ── 설치 안내 — 운영체제별 ───────────────────────────────────────────────────────

/** 한 걸음 = 한 줄. 화면이 번호를 붙인다. */
export interface InstallStep { t: string }
/**
 * 내려받은 뒤 할 일 — 운영체제마다 **두 줄**. 세 번째 걸음(앱 열기)은 화면의 단추가 맡는다.
 *  · 맥: 설치 파일(.dmg)을 열면 뜨는 창에서 앱을 Applications 폴더로 끌어다 놓는다 — 화면은 그 창을 그림(installArt)으로 보인다.
 *    폴더 이름은 그 창에 적힌 대로 쓴다(Applications — 설치 창의 바로 가기는 한글 맥에서도 이 이름이다).
 *  · 윈도우: 설치기는 한 번 실행하면 끝난다(desktop/package.json nsis.oneClick) — «설치 창의 안내를 따라» 같은 걸음이 없다.
 *  · 그 밖(리눅스 · 모름): 받는 곳에서 고른 파일을 설치한다.
 *  · 첫 줄은 파일이 **어디 있는지**(브라우저의 다운로드 목록) 말한다 — 웹 화면은 받은 파일을 대신 실행해 줄 수 없다(2026-12-10 원준).
 */
export function installSteps(os: 'mac' | 'win' | 'linux' | null): InstallStep[] {
  if (os === 'mac') return [
    { t: '브라우저의 다운로드 목록에서 Lively .dmg 파일을 엽니다.' },
    { t: 'Lively를 Applications 폴더로 끌어다 놓습니다.' },
  ];
  if (os === 'win') return [
    { t: '브라우저의 다운로드 목록에서 Lively-Setup 파일을 엽니다.' },
    { t: '설치가 끝나면 아래 버튼을 누릅니다.' },
  ];
  return [
    { t: '열린 페이지에서 이 컴퓨터에 맞는 설치 파일을 받습니다.' },
    { t: '받은 파일로 설치한 뒤 아래 버튼을 누릅니다.' },
  ];
}
/**
 * 설치 안내에 곁들일 그림 — 맥은 «설치 창»(앱 → Applications), 윈도우는 «브라우저의 다운로드 목록»(받은 Lively-Setup 파일).
 *  ★ 윈도우(2026-12-12 원준 «파란 [라이블리 열기] 를 누르고 싶지, 받은 파일을 열어 설치해야겠다는 느낌이 안 든다»): 웹 화면은 받은 파일을
 *   대신 실행할 수 없다(브라우저가 막는다). 그래서 그 파일이 **어디에 어떤 모습으로** 있는지를 그림으로 보인다. 나머지는 그림이 없다.
 */
export function installArt(os: 'mac' | 'win' | 'linux' | null): 'dmg' | 'dl' | null {
  return os === 'mac' ? 'dmg' : os === 'win' ? 'dl' : null;
}
/**
 * 설치 안내의 머리를 «다운로드 완료» 로 세우나 — 이 화면의 [앱 받기] 가 이 컴퓨터의 설치 파일을 받은 운영체제(맥 · 윈도우)일 때만.
 *  그 밖(리눅스 · 모름)은 받는 곳 페이지를 열었을 뿐이라 «받았다» 고 말할 수 없다 — 종전 «앱 설치» 머리 그대로.
 */
export function installDone(os: 'mac' | 'win' | 'linux' | null): boolean {
  return os === 'mac' || os === 'win';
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
