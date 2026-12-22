// 대화 · 실행의 꽂는 자리(#6647) — 신원과 승인(A) · 메신저(C) · 공개 기능을 등록하고 찾는다. 꽂지 않은 자리는 닫혀 있다.
//  A 와 C 는 자기 폴더에서 구현을 내보내고, 등록은 B 의 연결 파일 한 곳에서만 한다(각 모듈이 스스로 꽂지 않는다 — 어느 판이 붙었는지 한눈에 보이게).
import { SINGLE_TENANT_ID } from "../db/tenant-column.js";
import { currentTenant } from "../org/tenant-context.js";
import type { AppFunction, MessengerPort, PolicyPort } from "./contract.js";

/** 지금 요청의 워크스페이스 id. 워크스페이스가 하나뿐인 배포는 고정값이다(DB 의 tenant_id 와 같은 값). */
export const currentWorkspaceId = (): string => currentTenant()?.id ?? SINGLE_TENANT_ID;

const UNAVAILABLE = "에이전트의 권한을 확인하는 기능이 준비되지 않아 시작하지 않았습니다";
/** 꽂기 전의 판정 — 전부 막는다. 정책 없이 도는 실행이 생기지 않게. */
export const closedPolicy: PolicyPort = {
  resolvePolicy: async () => ({ ok: false, code: "policy_unavailable", message: UNAVAILABLE }),
  outputNow: async () => null,
  authorize: async () => ({ effect: "deny", code: "policy_unavailable", message: UNAVAILABLE }),
  decide: async () => ({ status: "not_allowed", message: UNAVAILABLE }),
  mintRunToken: async () => { throw new Error(UNAVAILABLE); },
  runSkills: async () => [],
  workBrief: async () => ({ ok: false, code: "policy_unavailable", message: UNAVAILABLE }),
  workTaken: async () => undefined,
  closeRun: async () => undefined,
  onApprovalRequested: () => undefined,
};

let policy: PolicyPort = closedPolicy;
export const policyPort = (): PolicyPort => policy;
export function registerPolicy(p: PolicyPort): void { policy = p; }

const messengers = new Map<string, MessengerPort>();
/** 메신저 종류(system)마다 하나. 같은 이름을 다시 꽂으면 바꾼다. */
export function registerMessenger(m: MessengerPort): void { messengers.set(m.system, m); }
export const messengerFor = (system: string): MessengerPort | null => messengers.get(system) ?? null;

const functions = new Map<string, AppFunction>();
const fnKey = (appId: string, capability: string): string => `${appId}\u0000${capability}`;
/** 게이트웨이 안에서 도는 공개 기능. 같은 앱 · 같은 이름이 둘이면 던진다(어느 쪽이 불릴지 모르게 두지 않는다). */
export function registerAppFunction(f: AppFunction): void {
  const k = fnKey(f.appId, f.capability);
  if (functions.has(k)) throw new Error(`공개 기능이 이미 있습니다: ${f.appId}.${f.capability}`);
  functions.set(k, f);
}
export const appFunction = (appId: string, capability: string): AppFunction | null => functions.get(fnKey(appId, capability)) ?? null;
export const appFunctions = (): AppFunction[] => [...functions.values()];

/** 시험이 꽂은 것을 걷는다. */
export function resetPortsForTest(): void { policy = closedPolicy; messengers.clear(); functions.clear(); }
