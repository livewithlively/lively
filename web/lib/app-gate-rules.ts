// app-gate-rules.ts — 앱 문(#5965)과 처음 설정 진행의 **순수 판정**. DOM · 네트워크를 모른다(표로 테스트한다).
//
//  ★ #6055(2026-12-10 원준 «홈 위에 뒤 비치는 모달은 싹 없애 · 전체 화면 연결 화면으로 통일») — 브라우저의 홈 위 모달
//   (동료 초대 → 앱 받기 → 받는 중 → 설치 안내 → 앱에서 이어 하기)을 걷었다. 그 모달만 쓰던 판정(무엇을 띄울까 · 다음 장면 · 풀린 뒤 갈 곳 ·
//   받은 양 · 설치 안내 · 초대 주소 읽기 · «브라우저에서 사용»)도 함께 지웠다. 브라우저와 앱은 같은 처음 설정(연결 화면)을 본다.
//  남은 것:
//   · 문 상태의 꼴(GateState) — 처음 설정이 연결 화면을 세울지 정한다(v2/app-gate.ts · main.ts).
//   · 옛 모달이 남긴 자리 읽기(readGateSaved) — 종전 처음 설정이 «앱으로 이어 하기» 를 다시 묻지 않게(v2/onboarding.ts). 새로 쓰는 곳은 없다.
//   · 처음 설정 진행에 올린 파일 수를 얹는 규칙(readPrior · readGateUpload · uploadProgress · laterUpload) — 연결 화면의 파일 올리기 단계.

/** 문 상태 — null = 대상 아님(셀프호스트 · 이 정책 전의 멤버십 · 스위치 꺼짐 · 못 읽음). */
export type GateState = 'pending' | 'done' | null;
/** 옛 웹 모달(#6055 에서 걷음)이 남긴 장면 이름. recv = 받는 중 · install = 설치 안내 · handoff = [라이블리 열기] 를 누른 뒤. */
export type GateStep = 'invite' | 'get' | 'recv' | 'install' | 'handoff';
export const GATE_STEPS: readonly GateStep[] = ['invite', 'get', 'recv', 'install', 'handoff'];
/** 옛 저장 꼴의 장면 이름 → 지금 장면. 종전 «설치 안내(intro)» 는 받기를 이미 누른 자리라 설치 안내로 읽는다. */
const LEGACY_STEP: Record<string, GateStep> = { intro: 'install' };

export interface GateSaved { step: GateStep; slide: number }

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

/** 처음 설정의 진행 — 장면과 상태. */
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
 * 앱의 처음 설정(파일 올리기 단계)이 서버에 남길 진행 — **올린 파일 칸만** 얹는다(2026-12-10 원준 «파일 올리는 것도 앱에 들어가서»).
 *  앞선 진행의 장면과 다른 칸(옛 웹 모달의 자리 gate 등)은 그대로 둔다. 앞선 진행이 없으면 이름 장면(name)으로 적는다.
 *  ⚠ 올린 파일 수는 **줄이지 않는다** — 이 화면이 모르는 올리기(다른 탭 · 새로고침 전)가 이미 적혀 있으면 큰 쪽을 지키고, 그 «끝» 도 큰 쪽 것을 따른다.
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
