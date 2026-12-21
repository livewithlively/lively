// 에이전트의 실행 계정 — 순수 판정(#6667 · 상민 2026-12-21). 어느 계정으로 모델을 돌리나 · 이 요청에 지금 쓸 수 있나 · 막힌 까닭을 실패 글에서 읽는다.
//  지정한 계정을 쓸 수 없으면 멈추고 까닭을 말한다. 다른 계정으로 넘어가지 않는다. 하나뿐인 예외가 «공용 구독» 이다 — 관리자가 순서를 정해 둔 구독들 안에서만 다음 것으로 넘어간다
//   (상민 2026-12-21). API 키와 개인 계정은 «대신» 이 되지 않는다.
//  계정 주인은 비용을 내는 사람일 뿐이다. 이 판정은 도구 권한 · 실행 신원 · 개인 자료를 다루지 않는다(그것은 신원 모듈의 몫이다).
//
//  개인 구독을 남의 요청에 쓰지 않는 까닭 — 제공사가 본인 사용만 허용한다(2026-12-21 확인).
//   · Anthropic: 제3자가 사용자를 대신해 Free · Pro · Max 자격으로 요청을 보내는 것을 허용하지 않는다(code.claude.com/docs/en/legal-and-compliance).
//   · OpenAI: 계정은 만든 사람만 쓴다(help.openai.com/en/articles/10471989).
//   그래서 주인이 허락해도 «주인이 직접 시킨 일» 과 «주인이 만든 정기 업무» 까지다. 여럿이 부르는 에이전트에는 공용 키나 공용 구독을 지정한다.
import type { AccountRef, AccountUse, AvailabilityCode, ExecutionAvailability, Requester, RunAccountRef } from "./contract.js";
import { AUTH_FAIL_RE } from "../agent-jobs/plan.js";
import { quotaHoldUntil } from "../scheduler/actions/quota-hold.js";

/** 사람이 지정하지 않은 에이전트 — 워크스페이스 공용 API 키(종전 등록 에이전트와 같다). */
export const DEFAULT_ACCOUNT: RunAccountRef = Object.freeze({ kind: "workspace_key", provider: "anthropic" }) as RunAccountRef;
export const ACCOUNT_USES: readonly AccountUse[] = Object.freeze(["own_requests", "own_schedules"]) as readonly AccountUse[];
/** 공용 구독 — 관리자가 정한 순서대로 쓴다. */
export const SHARED_ACCOUNT: AccountRef = Object.freeze({ kind: "shared", provider: "anthropic" }) as AccountRef;
export const accountKey = (a: AccountRef): string => a.kind === "workspace_key" ? `workspace:${a.provider}` : a.kind === "shared" ? `shared:${a.provider}` : `${a.kind}:${a.memberId}:${a.provider}`;
export const sameAccount = (a: AccountRef | null, b: AccountRef | null): boolean => !!a && !!b && accountKey(a) === accountKey(b);

export function accountRefError(a: unknown): string | null {
  const x = a && typeof a === "object" && !Array.isArray(a) ? (a as Record<string, unknown>) : null;
  if (!x) return "계정을 고르세요";
  if (x.provider !== "anthropic" && x.provider !== "openai") return "provider 는 anthropic 이나 openai 입니다";
  if (x.kind === "workspace_key" || x.kind === "shared") return x.memberId === undefined ? null : "공용 키와 공용 구독에는 구성원을 적지 않습니다";
  if (x.kind !== "member" && x.kind !== "service_seat") return "kind 는 workspace_key · shared · service_seat · member 가운데 하나입니다";
  return typeof x.memberId === "string" && x.memberId.trim() ? null : "계정의 주인(memberId)이 필요합니다";
}

/** 이 요청이 주인에게 어떤 쓰임인가. 주인이 직접 시킨 것도 주인이 만든 정기 업무도 아니면 null — 그 계정을 쓸 수 없다. */
export function useOf(owner: string, r: Requester): AccountUse | null {
  if (r.trigger === "schedule") return r.createdBy === owner ? "own_schedules" : null;
  //  신호 — createdBy 는 경로를 만든 사람이지 글을 쓴 사람이 아니다. 주인이 허락한 것은 «내가 만든 정기 업무» 이고 남의 봇 글이 아니라서, 그 계정으로 돌리지 않는다(#6666 — 도구 · 컴퓨터와 같은 자다).
  if (r.trigger === "event") return null;
  //  앱 · 다른 에이전트가 주인의 이름으로 부른 것은 주인이 직접 시킨 일이 아니다.
  if (r.trigger === "app_call") return null;
  return r.actor.kind === "person" && r.actor.assurance === "proven" && r.actor.memberId === owner ? "own_requests" : null;
}

/**
 * 등록 에이전트의 실행(지금 깨우기 · 정기 · 앱 · 다리)을 맡긴 쪽 — 접수하는 쪽이 아는 사실만으로 짓는다. 짐작이 섞이는 자리는 개인 계정을 쓰지 못하는 쪽으로 적는다:
 *  다리의 사람은 메신저 계정이 이메일로 이어진 것이라 matched, 앱이 부른 것은 app_call 이다.
 */
export function requesterOfAgentRun(o: { trigger: "now" | "schedule" | "bridge" | "app"; member: string | null; appId: string | null; createdBy: string | null; external?: boolean; signal?: boolean }): Requester {
  const person = (standing: "member" | "external", assurance: "proven" | "matched" | "none", system: string): Requester["actor"] =>
    ({ system, externalId: o.member ?? "unknown", kind: "person", memberId: standing === "member" ? o.member : null, standing, assurance });
  const machine: Requester["actor"] = { system: "lively", externalId: "schedule", kind: "automation", memberId: null, standing: "unknown", assurance: "none" };
  if (o.trigger === "schedule") return { actor: machine, trigger: "schedule", createdBy: o.createdBy, appId: null };
  if (o.trigger === "bridge" && o.signal) return { actor: { ...machine, externalId: "signal" }, trigger: "event", createdBy: null, appId: null };
  if (o.trigger === "bridge") return { actor: o.external || !o.member ? person("external", "none", "bridge") : person("member", "matched", "bridge"), trigger: "message", createdBy: null, appId: null };
  const actor = o.member ? person("member", "proven", "lively") : person("external", "none", "lively");
  return o.trigger === "app" ? { actor, trigger: "app_call", createdBy: null, appId: o.appId } : { actor, trigger: "manual", createdBy: null, appId: null };
}

/** 로그인 · 키가 틀려 실패한 뒤 다시 해 볼 때까지 — 다시 로그인했는지 알 길이 없어 잠시만 막는다. */
export const LOGIN_RETRY_MS = 10 * 60_000;

/** 판정에 쓰는 사실. null 은 «확인하지 못했다» 다. */
export interface AccountFacts {
  account: RunAccountRef;
  uses: readonly AccountUse[];
  /** null 이면 «준비돼 있나» 까지만 본다. */
  requester: Requester | null;
  surface: boolean | null;
  /** 공용 키가 있나 */
  key: boolean | null;
  /** 개인 계정 주인이 이 워크스페이스의 활성 사람인가 */
  ownerActive: boolean | null;
  /** 공용 구독이 관리자 승인 · 본인 동의 · 기본 권한을 갖췄나 */
  seatOn: boolean | null;
  login: boolean | null;
  limitedUntil: number | null;
  /** 이 계정이 로그인 · 키 때문에 마지막으로 실패한 때. 그 뒤에 키가 바뀌었으면 null 이다(부르는 쪽이 지운다). */
  loginFailedAt: number | null;
  now: number;
}

const ADMIN_KEY = "관리자가 워크스페이스 API 키를 등록하거나 다른 계정을 지정합니다";
const TEAM_ACCOUNT = "여럿이 쓰는 에이전트에는 관리자가 공용 키나 공용 구독을 지정합니다";
const no = (code: Exclude<AvailabilityCode, "ready">, message: string, fix: ExecutionAvailability["fix"] = null, until: number | null = null): ExecutionAvailability =>
  ({ available: false, code, message, fix, until: until === null ? null : new Date(until).toISOString() });
const UNKNOWN = no("unknown", "에이전트를 돌릴 계정이 준비됐는지 확인하지 못했어요. 잠시 뒤 다시 시도해 주세요.");
const READY: ExecutionAvailability = Object.freeze({ available: true, code: "ready", message: "지금 돌 수 있어요", fix: null, until: null }) as ExecutionAvailability;

/** 지금 이 에이전트를 이 요청으로 돌릴 수 있나. 문장에는 주인의 이름 · id 를 싣지 않는다(대화에 다른 사람이 있을 수 있다). */
export function judgeAccount(f: AccountFacts): ExecutionAvailability {
  if (f.surface === false) return no("executor_off", "이 워크스페이스에는 에이전트를 띄울 자리가 없어요.", { who: "admin", text: "관리자가 에이전트 작업(LIVELY_AGENT_JOBS=docker)을 켭니다" });
  if (f.account.provider !== "anthropic") return no("unsupported", "지금은 이 종류의 계정으로 에이전트를 돌릴 수 없어요.", { who: "admin", text: "관리자가 Claude 계정이나 워크스페이스 API 키를 지정합니다" });
  if (f.surface === null) return UNKNOWN;
  const limited = f.limitedUntil !== null && f.now < f.limitedUntil;
  const refused = f.loginFailedAt !== null && f.now - f.loginFailedAt < LOGIN_RETRY_MS;
  if (f.account.kind === "workspace_key") {
    if (f.key === null) return UNKNOWN;
    if (!f.key) return no("no_account", "이 에이전트를 돌릴 계정이 아직 없어요.", { who: "admin", text: ADMIN_KEY });
    if (refused) return no("login_required", "이 에이전트가 쓰는 워크스페이스 API 키가 맞지 않아요.", { who: "admin", text: "관리자가 워크스페이스 API 키를 다시 등록합니다" });
    return limited ? no("limit_reached", "이 에이전트의 공용 계정에 사용 한도가 찼어요.", { who: "admin", text: "관리자가 크레딧을 채우거나 한도를 올립니다" }, f.limitedUntil) : READY;
  }
  if (f.account.kind === "service_seat") {
    if (f.seatOn === null) return UNKNOWN;
    if (!f.seatOn) return no("consent_required", "이 에이전트의 공용 구독을 지금은 쓸 수 없어요.", { who: "admin", text: "관리자의 승인과 그 계정 주인의 동의가 모두 있어야 합니다" });
    //  공용 구독은 구성원의 요청과 자동화에만 쓴다(앱 AI 실행의 공용 시트와 같은 규칙).
    const r = f.requester;
    if (r && r.trigger !== "schedule" && r.trigger !== "event" && r.actor.standing !== "member") {
      return no("use_not_allowed", "이 에이전트의 공용 구독은 라이블리 구성원의 요청에만 쓸 수 있어요.", { who: "admin", text: "구성원이 아닌 사람도 쓰게 하려면 관리자가 워크스페이스 API 키를 지정합니다" });
    }
  } else {
    if (f.ownerActive === null) return UNKNOWN;
    if (!f.ownerActive) return no("no_account", "이 에이전트에 지정한 계정을 더는 쓸 수 없어요.", { who: "admin", text: "관리자가 다른 계정을 지정합니다" });
    if (!f.uses.length) return no("consent_required", "이 에이전트에 지정한 계정의 주인이 아직 허락하지 않았어요.", { who: "account_owner", text: "계정 주인이 에이전트 설정에서 사용을 허락합니다" });
    const use = f.requester ? useOf(f.account.memberId, f.requester) : null;
    if (f.requester && !use) return no("use_not_allowed", "이 에이전트는 계정 주인이 직접 시킨 일만 할 수 있어요.", { who: "admin", text: TEAM_ACCOUNT });
    if (use && !f.uses.includes(use)) {
      return no("use_not_allowed", use === "own_schedules" ? "계정 주인이 정기 업무에는 이 계정을 쓰지 않기로 했어요." : "계정 주인이 직접 시키는 일에는 이 계정을 쓰지 않기로 했어요.",
        { who: "account_owner", text: "계정 주인이 에이전트 설정에서 허락한 범위를 바꿉니다" });
    }
  }
  const who = f.account.kind === "member" ? "account_owner" as const : "admin" as const;
  const relogin = { who, text: "그 계정으로 Claude 에 다시 로그인합니다" };
  if (f.login === false || refused) return no("login_required", "이 에이전트에 지정한 계정의 로그인이 없거나 만료됐어요.", relogin);
  if (f.login === null) return UNKNOWN;
  if (limited) return no("limit_reached", "이 에이전트에 지정한 계정의 사용 한도가 찼어요.", null, f.limitedUntil);
  return READY;
}

const SHARED_FIX = { who: "admin" as const, text: "관리자가 환경설정의 AI 계정에서 공용 구독에 로그인합니다" };
/** 공용 구독 가운데 지금 쓸 수 있는 것이 하나도 없을 때의 까닭 — 차례대로 본 판정들에서 가장 쓸모 있는 것 하나. */
export function sharedRefusal(seen: readonly ExecutionAvailability[]): ExecutionAvailability {
  if (!seen.length) return no("no_account", "이 워크스페이스에 연결된 공용 구독이 없어요.", SHARED_FIX);
  //  구독마다 다르지 않은 까닭(띄울 자리 · 구성원이 아닌 사람의 요청)이면 그것이 답이다.
  const same = seen.find((x) => !["ready", "limit_reached", "login_required", "consent_required", "unknown"].includes(x.code));
  if (same) return same;
  //  ready = 쓸 수 있다고 나오지만 이 실행에서 이미 실패한 것 — 까닭을 모른다.
  if (seen.some((x) => x.code === "unknown" || x.code === "ready")) return UNKNOWN;
  const limited = seen.filter((x) => x.code === "limit_reached"), until = limited.map((x) => Date.parse(x.until ?? "")).filter(Number.isFinite);
  if (!limited.length) return no("login_required", seen.length > 1 ? "공용 구독의 로그인이 모두 풀렸어요." : "공용 구독의 로그인이 풀렸어요.", SHARED_FIX);
  const when = until.length ? Math.min(...until) : null;
  if (limited.length < seen.length) return no("limit_reached", "지금 쓸 수 있는 공용 구독이 없어요. 한도가 찬 것과 로그인이 풀린 것이 있어요.", SHARED_FIX, when);
  return no("limit_reached", seen.length > 1 ? "공용 구독의 사용 한도가 모두 찼어요." : "공용 구독의 사용 한도가 찼어요.", null, when);
}

/**
 * 도는 실행을 멈춰야 하나 — 멈춰야 하면 사람에게 보일 까닭. 지정이 바뀌었거나 허락이 사라진 것만 본다(한도 · 로그인은 실행이 스스로 실패한다).
 *  공용 키는 멈추지 않는다 — 키가 바뀌거나 지워지면 다음 모델 호출이 실패한다. inShared = 지금 공용 구독의 목록에 있나.
 */
export function stopReason(run: RunAccountRef, now: { account: AccountRef; uses: readonly AccountUse[]; ownerActive: boolean; seatOn: boolean; inShared: boolean }): string | null {
  if (run.kind === "workspace_key") return null;
  if (now.account.kind === "shared" && run.kind === "service_seat") return now.inShared ? null : "쓰던 공용 구독이 빠져 멈췄어요.";
  if (!sameAccount(run, now.account)) return "이 에이전트에 지정한 계정이 바뀌어 멈췄어요.";
  if (run.kind === "service_seat") return now.seatOn ? null : "이 에이전트의 공용 구독 사용이 거둬져 멈췄어요.";
  return now.ownerActive && now.uses.length ? null : "계정 주인이 사용 허락을 거둬 멈췄어요.";
}

export type AccountTrouble = { kind: "limit"; until: number } | { kind: "login" };
/** 크레딧이 떨어진 공용 키 — 언제 채워질지 모르니 한 시간마다 한 번 해 본다. */
const CREDIT_RETRY_MS = 60 * 60_000;
/** 실패 글에서 계정 때문에 난 실패를 읽는다. 계정 탓이 아니면 null. */
export function troubleOf(text: string | null | undefined, atMs: number): AccountTrouble | null {
  if (!text) return null;
  if (/credit balance is too low/i.test(text)) return { kind: "limit", until: atMs + CREDIT_RETRY_MS };
  //  «You're out of extra usage» · «Your org is out of usage» — 한도 글과 달리 «hit your … limit» 이 없다. 풀리는 때가 적혀 있으면 그때까지, 없으면 한 시간 쉰다.
  const until = quotaHoldUntil(/\bout of (?:extra )?usage\b/i.test(text) ? `You've hit your limit · ${text}` : text, atMs);
  if (until !== null) return { kind: "limit", until };
  return AUTH_FAIL_RE.test(text) || text.includes("AI 연결 필요") ? { kind: "login" } : null;
}
