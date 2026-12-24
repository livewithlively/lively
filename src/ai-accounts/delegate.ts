// 위탁의 계정 이어 가기(#6830) — 계정 탓에 아무 일도 하지 못한 위탁을 다음 AI 계정으로 잇는 규칙. 순수 — 저장소 · 로그인 · 컴퓨터 표는 delegate-live.ts 가 잇는다.
//  첫 판은 지금까지처럼 시킨 사람의 자격으로 돈다(맡겨 둔 토큰이나 그 컴퓨터의 로그인). 그 판이 한도나 로그인 때문에 도구를 하나도 쓰지 못하고 끝났을 때만, 같은 컴퓨터에서 다음 계정으로 처음부터 다시 돈다.
//  차례는 에이전트의 실행과 같다(choose.ts).
//   사람이 시킨 것      시킨 사람의 계정 → 맡은 에이전트에 할당된 계정 → 워크스페이스 계정
//   정기 작업이 낸 것   할당된 계정 → 워크스페이스 계정 → 돌리기로 정해 둔 사람의 기본 로그인(예비 — duty.ts 와 같다)
//  API 키는 쓰지 않는다(duty.ts 와 같은 까닭). 고르는 것은 비용을 낼 계정뿐이다 — 누구의 권한으로 일하는지는 그대로 시킨 사람이다.
import { candidates, type Ask, type Candidate, type Listed, type Pools, type Provider } from "./choose.js";
import { primaryLogins } from "./pick.js";

/** 한 위탁이 넘어가는 횟수의 상한. */
export const MAX_MOVES = 4;
/** 이어 갈 수 있는 하네스 — AI 계정 목록에 있는 두 회사의 것. */
const HARNESSES: readonly string[] = ["claude", "codex"];

/** 넘어간 까닭 하나. 위탁의 결과(account_moves)에 남아 시킨 사람이 본다 — 누구의 계정이었는지는 적지 않는다. */
export interface Move { code: "limit" | "login"; /** 한도가 풀리는 때(ISO). */ until: string | null; /** 하네스가 한 말. */ said: string | null }
export function movesOf(result: unknown): Move[] {
  const v = (result as { account_moves?: unknown } | null | undefined)?.account_moves;
  return Array.isArray(v) ? v as Move[] : [];
}

/**
 * 다음 계정으로 이을 수 있는 위탁인가. ai_account 칸이 없는 행이면 계정을 적을 데가 없다 — 배포 중에는 새 게이트웨이가 스키마보다 먼저 뜬다.
 *  정리 업무(context)도 잇는다. 중앙 샌드박스에서 돈 판(sandboxed)은 접수할 때 계정을 고른 것이라 다음 차례가 다시 고른다. 앱의 실행과 노드 작업은 이 길이 아니다.
 */
export const canMove = (t: { harness: string; exec_profile?: string | null; ai_account?: string | null; result?: unknown }, sandboxed: boolean): boolean =>
  !sandboxed && (!t.exec_profile || t.exec_profile === "context") && t.ai_account !== undefined && HARNESSES.includes(t.harness) && movesOf(t.result).length < MAX_MOVES;

/**
 * 끝난 판이 계정 탓에 아무 일도 하지 못했나. 아니면 null. block = 그 계정에 적을 막힘(duty-live.dutyBlock) · tools = 쓴 도구의 수(재지 못했으면 null).
 *  도구를 하나라도 썼으면 넘어가지 않는다 — 처음부터 다시 하면 이미 한 일(커밋 · 보낸 메시지)을 되풀이한다.
 *  재지 못했으면 하네스가 한 줄도 내지 않은 판(요약이 빈 글)만 넘어간다. 로그인하지 않은 Codex 가 그렇게 끝난다. 시간 상한 · 무출력 · 노드 유실로 닫는 판에는 요약이 아예 없다.
 */
export function moveCause(o: { block: { limitedUntil: number | null; refusedAt: number | null } | null | undefined; tools: number | null; summary: string | null | undefined }): Pick<Move, "code" | "until"> | null {
  if (!o.block || (o.tools === null ? o.summary !== "" : o.tools > 0)) return null;
  return o.block.limitedUntil !== null ? { code: "limit", until: new Date(o.block.limitedUntil).toISOString() } : { code: "login", until: null };
}

export interface DelegateAsk {
  /** 시킨 사람. 정기 작업이 낸 것이면 돌리기로 정해 둔 사람. */
  requester: string;
  /** 정기 작업이 냈나 — 요청자가 없는 일이다. */
  cron: boolean;
  provider: Provider;
  /** 판이 도는 컴퓨터. */
  place: NonNullable<Ask["place"]>;
}
/** 이어 갈 차례. 정기 작업이면 같은 로그인이 두 자리에 있을 수 있다(할당도 해 둔 예비) — 고르는 쪽(duty.firstReady)이 한 번만 본다. */
export function delegateCandidates(p: Pools, q: DelegateAsk): Candidate[] {
  const ask = { provider: q.provider, keys: false, place: q.place, usable: (x: Listed) => x.kind === "login" }, person = { ...ask, asker: { kind: "person" as const, memberId: q.requester } };
  if (!q.cron) return candidates(p, person);
  //  그 사람이 이 일에 내준 것은 기본 로그인뿐이다 — 나중에 더한 계정은 할당하거나 승격해야 쓴다.
  const own = primaryLogins(q.requester).map((a) => ({ ...a, owner: q.requester }));
  return [...candidates(p, { ...ask, asker: { kind: "none" } }), ...candidates({ mine: own, assigned: [], workspace: [] }, person)];
}
