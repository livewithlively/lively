// 에이전트의 실행 계정 — 순수 판정(#6667 · #6745). 대화의 요청을 계정 고르는 규칙(ai-accounts/choose)의 말로 옮기고, 그 답을 실행기와 사람의 말로 옮긴다.
//  어느 계정을 어떤 차례로 쓰는지는 여기서 정하지 않는다. 계정 주인은 비용을 내는 사람일 뿐이다 — 도구 권한 · 실행 신원 · 개인 자료는 신원 모듈의 몫이다.
import { accountId, WORKSPACE_KEY, type Account, type AccountBlock, type Asker, type Candidate, type Refusal } from "../ai-accounts/choose.js";
import type { AccountRef, ExecutionAvailability, Requester, RunAccountRef } from "./contract.js";
import { AUTH_FAIL_RE, LOGIN_UNAVAILABLE, PLAN_FAIL_RE, PLAN_STOPPED } from "../agent-jobs/plan.js";
import { quotaHoldUntil } from "../scheduler/actions/quota-hold.js";

export const accountKey = (a: AccountRef): string => ("memberId" in a ? `${a.kind}:${a.memberId}:${a.provider}` : `${a.kind}:${a.provider}`);
export const sameAccount = (a: AccountRef | null, b: AccountRef | null): boolean => !!a && !!b && accountKey(a) === accountKey(b);

/**
 * 이 일을 시킨 쪽 — 분명한 사람이 있으면 요청형, 없으면 자율형이다(상민 2026-12-22).
 *  · 대화와 «지금 깨우기» 는 이번에 말한 · 누른 사람. 본인으로 증명된 구성원일 때만 그 사람의 계정을 쓴다.
 *  · 예약과 앱의 부탁은 처음 시킨 사람(asker)이 적혀 있으면 그 사람. 없으면 자율형이다.
 *  · 신호(봇 글 …)와 정기 업무는 자율형이다. 구성원이 아닌 쪽이 대화에 쓴 글은 외부인의 요청이다.
 */
export function askerOf(r: Requester | null): Asker {
  if (!r || r.trigger === "event") return { kind: "none" };
  if (r.outside) return { kind: "outsider" };
  if (r.trigger === "schedule" || r.trigger === "app_call") return r.asker ? { kind: "person", memberId: r.asker } : { kind: "none" };
  if (r.actor.kind !== "person" || r.actor.standing !== "member") return { kind: "outsider" };
  return { kind: "person", memberId: r.actor.assurance === "proven" ? r.actor.memberId : null };
}

/** 고른 계정 → 실행기가 아는 꼴. member = 요청자 자신의 계정 · service_seat = 남의(할당 · 승격한) 로그인이나 워크스페이스 로그인 — 그 작업의 내용은 계정 주인에게 보이지 않는다. */
export const runRefOf = (c: Pick<Candidate, "account" | "why">): RunAccountRef => c.account.kind === "key"
  ? { kind: "workspace_key", provider: c.account.provider }
  : { kind: c.why === "requester" ? "member" : "service_seat", provider: c.account.provider, memberId: c.account.id };
export const aiAccountOf = (a: RunAccountRef): Account => a.kind === "workspace_key" ? { kind: "key", provider: a.provider, id: WORKSPACE_KEY } : { kind: "login", provider: a.provider, id: a.memberId };
/** 이 실행에서 이미 실패한 계정의 이름(구간의 끝에 적고, 다음 계정을 고를 때 뺀다). */
export const seatKey = (a: RunAccountRef): string => accountId(aiAccountOf(a));

const no = (code: Exclude<ExecutionAvailability["code"], "ready">, message: string, fix: ExecutionAvailability["fix"] = null, until: number | null = null): ExecutionAvailability =>
  ({ available: false, code, message, fix, until: until === null ? null : new Date(until).toISOString() });
export const READY: ExecutionAvailability = Object.freeze({ available: true, code: "ready", message: "지금 돌 수 있어요", fix: null, until: null }) as ExecutionAvailability;
export const UNSURE = no("unknown", "에이전트를 돌릴 계정이 준비됐는지 확인하지 못했어요. 잠시 뒤 다시 시도해 주세요.");
export const NO_SURFACE = no("executor_off", "이 워크스페이스에는 에이전트를 띄울 자리가 없어요.", { who: "admin", text: "관리자가 도커와 에이전트 실행 설정(LIVELY_AGENT_JOBS)을 확인해 주세요." });
export const refused = (r: Refusal): ExecutionAvailability => no(r.code, r.message, r.fix, r.until);

/** plan = 로그인은 되어 있는데 구독을 쓸 수 없다(agent-jobs/plan.PLAN_FAIL_RE). */
export type AccountTrouble = { kind: "limit"; until: number } | { kind: "login" | "plan" };
/** 실행이 끝났다 → 그 계정에 적을 막힘. 잘 돌았으면 null(적힌 막힘을 지운다), 계정 탓이 아닌 실패면 undefined(아무것도 적지 않는다). */
export function blockFrom(o: { ok: boolean; text: string | null | undefined }, atMs: number, localTz: string | null = null): AccountBlock | null | undefined {
  if (o.ok) return null;
  const t = troubleOf(o.text, atMs, localTz);
  if (!t) return undefined;
  return t.kind === "limit" ? { limitedUntil: t.until, refusedAt: null } : { limitedUntil: null, refusedAt: atMs, ...(t.kind === "plan" ? { plan: true } : {}) };
}
/** 크레딧이 떨어진 공용 키 — 언제 채워질지 모르니 한 시간마다 한 번 해 본다. */
const CREDIT_RETRY_MS = 60 * 60_000;
/** 실패 글에서 계정 때문에 난 실패를 읽는다. 계정 탓이 아니면 null. localTz = 그 실행이 돈 컴퓨터의 시간대(quota-hold — 모르면 비운다). */
export function troubleOf(text: string | null | undefined, atMs: number, localTz: string | null = null): AccountTrouble | null {
  if (!text) return null;
  if (text.includes("ChatGPT 사용 한도 초과") || /credit balance is too low/i.test(text)) return { kind: "limit", until: atMs + CREDIT_RETRY_MS };
  //  «You're out of extra usage» · «Your org is out of usage» — 한도 글과 달리 «hit your … limit» 이 없다. 풀리는 때가 적혀 있으면 그때까지, 없으면 한 시간 쉰다.
  const until = quotaHoldUntil(/\bout of (?:extra )?usage\b/i.test(text) ? `You've hit your limit · ${text}` : text, atMs, localTz);
  if (until !== null) return { kind: "limit", until };
  if (PLAN_FAIL_RE.test(text) || text.includes(PLAN_STOPPED)) return { kind: "plan" };
  return AUTH_FAIL_RE.test(text) || text.includes("AI 연결 필요") || text.includes(LOGIN_UNAVAILABLE) ? { kind: "login" } : null;
}
