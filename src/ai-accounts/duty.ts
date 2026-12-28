// 사람 없이 도는 정리 업무(증류 · 카테고리 붙이기 · 관리기)의 계정 고르기(#6830). 순수 — 실제 의존은 duty-live.ts 가 잇는다.
//  차례: 맡은 에이전트에 할당된 개인 계정 → 워크스페이스 계정(자율형 업무의 규칙 — choose.ts) → 이 업무를 돌리기로 정해 둔 사람의 로그인.
//   · 셋째는 예비다. 할당하거나 승격한 계정이 없는 워크스페이스는 지금까지처럼 이 로그인으로 돈다. 그 사람이 이 일에 내준 것은 기본 로그인 둘(Claude · ChatGPT)이다 — 나중에 더한 계정은 할당하거나 승격해야 쓴다.
//   · API 키는 쓰지 않는다. 이 업무는 양이 많아 쓴 만큼 나가는 돈이 크다(2026-12-17~23 우리 워크스페이스는 API 가격으로 하루 61~155달러).
//  고르는 것은 비용을 낼 계정뿐이다 — 누구의 권한으로 자료를 읽는지는 위탁의 의뢰자(정해 둔 사람)가 정하고, 계정이 바뀌어도 그대로다.
//   그래서 정해 둔 사람이 활동하지 않으면 고르지 않는다. 나간 사람의 이름으로는 도구가 모두 거절돼 남의 한도만 쓰고, 운영 계정의 이름이면 관리자 권한으로 남의 글을 읽는다.
//  에이전트의 실행과 다른 점 둘:
//   · 도는 중에 토큰을 바꾸지 못한다. 지금 끝까지 버틸 토큰을 줄 수 있는 계정만 고른다(ready).
//   · 정기 작업이 몇 분마다 부른다. 막힌 계정의 로그인은 보러 가지 않는다 — 보는 것만으로 그 사람의 자리가 켜질 수 있다.
import { accountId, LOGIN_RETRY_MS, stuckOwners, stuckText, type Account, type AccountBlock, type Candidate, type Listed, type Passed, type PassedCode, type Pools, type Provider, type StuckOwner } from "./choose.js";
import { primaryLogins } from "./pick.js";

export type DutyHarness = "claude" | "codex";
export const harnessOf = (p: Provider): DutyHarness => (p === "openai" ? "codex" : "claude");

export interface DutyAsk {
  /** 이 업무를 돌리기로 정해 둔 사람(구성원 id). */
  runner: string;
  /** 업무를 맡은 에이전트. 없으면 할당된 계정이 없다. */
  agentKey: string | null;
  /** 업무가 정한 AI. 정하지 않았으면 차례에 있는 것을 쓴다. */
  harness: DutyHarness | null;
}
/** 로그인이 어디 있나 — stored 는 따로 연결한 것, home 은 중앙 컴퓨터의 로그인. */
export type LoginSource = "stored" | "home";
export interface DutyDeps {
  active(memberId: string): Promise<boolean>;
  /** 정해 둔 사람이 고른 기본 AI 와, 막히면 자기의 다른 AI 로 넘어가도 되나. */
  pref(memberId: string): Promise<{ default: DutyHarness | null; fallback: boolean }>;
  /** 맡은 에이전트에 할당된 계정과 워크스페이스 계정. */
  pools(agentKey: string | null): Promise<Pick<Pools, "assigned" | "workspace">>;
  /** again = 거절된 뒤 다시 해 봤는데 또 거절됐다. */
  block(a: Account): Promise<AccountBlock & { again: boolean }>;
  /**
   * 지금 쓸 로그인이 어디 있나. own = 정해 둔 사람 자신의 것(예비)으로 보는 자리다 — 중앙 로그인을 쓰지 않기로 한 곳이면 그보다 먼저 따로 연결해 둔 것이라도 쓴다.
   *  할당 · 승격한 계정은 그렇게 물러나지 않는다. 내놓은 것은 지금 로그인한 그 계정이지, 예전에 연결해 둔 다른 계정이 아니다.
   */
  source(a: Account, own: boolean): Promise<LoginSource | null>;
  /** 할당 · 승격할 때 적어 둔 표지와 견줄 지금 로그인의 표지. 모르면 null. */
  refOf(a: Account): Promise<string | null>;
  /** 이 업무를 끝까지 버틸 토큰을 지금 줄 수 있나. later = 갱신을 기다리는 중 · login = 다시 로그인해야 한다. */
  ready(a: Account, src: LoginSource): Promise<"yes" | "later" | "login">;
  now(): number;
}
/** 어느 자리의 계정인가 — runner 는 돌리기로 정해 둔 사람의 로그인(예비)이다. */
export type DutyFrom = "assigned" | "workspace" | "runner";
export interface DutyPick { use: (Candidate & { harness: DutyHarness; from: DutyFrom }) | null; passed: Passed[] }

/**
 * 거절된 로그인은 LOGIN_RETRY_MS 뒤에 한 번 더 해 본다 — 갱신이 겹쳐 잠깐 어긋난 것일 수 있다. 다시 해도 거절되면 풀린 것으로 보고 이만큼 쉰다.
 *  정기 작업은 30분 · 60분마다 돈다. 그보다 짧게만 쉬면 차례마다 죽은 로그인을 맨 앞에서 또 골라, 뒤에 멀쩡한 계정이 있어도 넘어가지 못한다.
 *  다시 로그인하거나 한 번 잘 돌면 막힘이 지워진다. 우리가 모르는 길(터미널)로 다시 로그인한 사람은 이만큼 뒤에 돌아온다(headless-choice.HOLD_RETRY_MS 와 같은 까닭 · 같은 길이).
 */
export const REFUSED_HOLD_MS = 6 * 60 * 60_000;

/** 지금은 건너뛸 계정인가 — 한도가 찼거나(limit) 로그인이나 구독 때문에 거절돼 쉰다(login · plan). 아니면 null. */
export function resting(b: AccountBlock & { again: boolean }, now: number): "limit" | "login" | "plan" | null {
  if (b.limitedUntil !== null && now < b.limitedUntil) return "limit";
  return b.refusedAt !== null && now - b.refusedAt < (b.again ? REFUSED_HOLD_MS : LOGIN_RETRY_MS) ? (b.plan ? "plan" : "login") : null;
}

/** 쓸 차례. 같은 계정이 두 자리에 있을 수 있다(정해 둔 사람이 그 계정을 승격도 했다). oneOwn = 정해 둔 사람의 로그인 가운데 하나만 쓴다. */
export async function dutyCandidates(d: Pick<DutyDeps, "active" | "pref" | "pools">, q: DutyAsk): Promise<{ list: Array<Candidate & { from: DutyFrom }>; oneOwn: boolean }> {
  if (!q.runner || !(await d.active(q.runner))) return { list: [], oneOwn: false };
  const want = q.harness === null ? null : q.harness === "codex" ? "openai" : "anthropic", list: Array<Candidate & { from: DutyFrom }> = [];
  const put = (x: Listed, from: DutyFrom): void => {
    if (x.kind !== "login" || (want && x.provider !== want)) return;
    list.push({ account: { kind: x.kind, provider: x.provider, id: x.id }, why: from === "workspace" ? "workspace" : "assigned", owner: x.owner ?? null, ref: x.ref ?? null, from });
  };
  const { assigned, workspace } = await d.pools(q.agentKey);
  //  예전 방식으로 지정해 둔 것(only)은 그 주인이 만든 에이전트의 정기 업무에만 허락한 것이다 — 이 업무에는 쓰지 않는다.
  for (const x of assigned) if (!x.only) put(x.account, "assigned");
  for (const x of workspace) put(x, "workspace");
  const p = await d.pref(q.runner), first: Provider = p.default === "codex" ? "openai" : "anthropic";
  for (const a of primaryLogins(q.runner).sort((x, y) => Number(y.provider === first) - Number(x.provider === first))) put({ ...a, owner: q.runner }, "runner");
  return { list, oneOwn: !p.fallback };
}

/**
 * 앞에서부터 보고 지금 끝까지 돌 수 있는 첫 계정을 고른다. 위탁의 계정 이어 가기(delegate-live)도 이것으로 고른다.
 *  own = 일을 시킨 사람 자신의 것으로 보는 자리인가(DutyDeps.source) · oneOwn = 그런 자리의 로그인은 하나만 쓴다.
 */
export async function firstReady<C extends Candidate>(d: Pick<DutyDeps, "block" | "source" | "refOf" | "ready" | "now">, list: readonly C[], isOwn: (c: C) => boolean, oneOwn = false): Promise<{ use: C | null; passed: Passed[] }> {
  const passed: Passed[] = [], now = d.now();
  /** 이미 본 계정 → 로그인해 둔 것이었나. */
  const seen = new Map<string, boolean>();
  let ownSeen = false;
  for (const c of list) {
    const a = c.account, id = accountId(a), own = isOwn(c), before = seen.get(id);
    const pass = (code: PassedCode, until: number | null = null): void => { passed.push({ ...c, code, until }); };
    if (own && oneOwn && ownSeen) continue;
    if (before !== undefined) { ownSeen ||= own && before; continue; }
    const mark = (loggedIn: boolean): void => { seen.set(id, loggedIn); ownSeen ||= own && loggedIn; };
    const b = await d.block(a), rest = resting(b, now);
    if (rest) { mark(true); pass(rest, rest === "limit" ? b.limitedUntil : null); continue; }
    const src = await d.source(a, own).catch(() => undefined);
    mark(!!src);
    //  내놓은 로그인이 없는 것이다 — 정해 둔 사람 자신의 것이면 예비 자리에서 다시 본다.
    if (src === null) seen.delete(id);
    if (!src) { pass(src === null ? "none" : "unknown"); continue; }
    if (c.ref !== null) {
      const cur = await d.refOf(a).catch(() => null);
      //  할당 · 승격이 뜻을 잃은 것이지 로그인이 막힌 것이 아니다 — 정해 둔 사람 자신의 로그인이면 예비 자리에서 다시 본다.
      if (cur !== c.ref) { seen.delete(id); pass(cur === null ? "unknown" : "changed"); continue; }
    }
    const r = await d.ready(a, src).catch(() => "later" as const);
    if (r === "yes") return { use: c, passed };
    pass(r === "later" ? "unknown" : "login");
  }
  return { use: null, passed };
}
/** 이번 차례에 쓸 계정. */
export async function pickDuty(d: DutyDeps, q: DutyAsk): Promise<DutyPick> {
  const { list, oneOwn } = await dutyCandidates(d, q), { use, passed } = await firstReady(d, list, (c) => c.from === "runner", oneOwn);
  return { use: use && { ...use, harness: harnessOf(use.account.provider) }, passed };
}

/**
 * 접수할 때 고른 계정을 지금도 이 업무에 쓸 수 있나 — 쓸 수 있으면 그 로그인이 어디 있나. 큐에서 기다리는 동안 할당 · 승격을 거뒀거나, 계정의 주인이나 정해 둔 사람이 나갔거나,
 *  주인이 다른 계정으로 바꿔 로그인했을 수 있다. 고를 때와 같은 목록을 같은 눈으로 본다. 한도는 보지 않는다. later = 지금 로그인을 확인하지 못했다. 로그인이 있는 곳을 읽지 못하면 던진다.
 */
export async function dutyStillOpen(d: Pick<DutyDeps, "active" | "pref" | "pools" | "source" | "refOf">, q: DutyAsk, a: Account): Promise<LoginSource | "later" | "login"> {
  let no: "later" | "login" = "login";
  for (const c of (await dutyCandidates(d, q)).list) {
    const src = accountId(c.account) === accountId(a) ? await d.source(a, c.from === "runner") : null;
    if (!src) continue;
    const cur = c.ref === null ? null : await d.refOf(a);
    if (cur === c.ref) return src;
    if (cur === null) no = "later";
  }
  return no;
}

/** 이번 차례에 할 일 — run 은 이 계정으로 낸다 · wait 는 쉰다 · connect 는 로그인한 계정이 하나도 없어 연결을 부탁해야 한다. from 은 기록에 남길 출처다(누구의 것인지는 적지 않는다). */
export type DutyTurn = { do: "run"; account: string; harness: DutyHarness; from: DutyFrom } | { do: "wait"; stop: DutyStop } | { do: "connect" };
export function dutyTurn(p: DutyPick): DutyTurn {
  if (p.use) return { do: "run", account: accountId(p.use.account), harness: p.use.harness, from: p.use.from };
  const stop = dutyStop(p.passed);
  return stop ? { do: "wait", stop } : { do: "connect" };
}

export interface DutyStop { code: "limit_reached" | "login_required" | "unknown"; message: string; until: number | null; /** 주인이 고쳐야 하는 계정의 주인들. */ expired: StuckOwner[]; /** 구독을 쓸 수 없는 계정이 있다. */ plan?: true }
/** 쓸 계정이 없을 때의 까닭. 로그인한 계정이 하나도 없으면 null — 그때는 부르는 쪽이 «연결해 주세요» 로 끝낸다. */
export function dutyStop(passed: readonly Passed[]): DutyStop | null {
  const real = passed.filter((x) => x.code !== "none");
  if (!real.length) return null;
  const expired = stuckOwners(real);
  //  곧 다시 볼 것이 하나라도 있으면 멈췄다고 말하지 않는다.
  if (real.some((x) => x.code === "unknown")) return { code: "unknown", message: "AI 계정이 준비됐는지 확인하는 중", until: null, expired: [] };
  const until = real.flatMap((x) => (x.until === null ? [] : [x.until]));
  return until.length ? { code: "limit_reached", message: "쓸 수 있는 AI 계정의 한도가 찼어요.", until: Math.min(...until), expired } : { code: "login_required", message: stuckText(real) ?? "AI 계정의 로그인이 풀렸어요.", until: null, expired, ...(real.some((x) => x.code === "plan") ? { plan: true as const } : {}) };
}
