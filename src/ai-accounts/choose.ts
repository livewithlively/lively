// AI 계정 고르기 — 순수 규칙(#6745 · 상민 2026-12-22). 대화 · 에이전트의 정기 업무 · 앱의 AI 실행이 이 규칙 하나를 함께 쓴다.
//  업무는 분명한 요청자가 있으면 요청형, 없으면 자율형이다.
//   요청형  요청자의 계정 → 이 에이전트에 할당된 개인 계정 → 워크스페이스 계정
//   자율형  이 에이전트에 할당된 개인 계정 → 워크스페이스 계정
//  앞 계정이 없거나 쓸 수 없으면(한도 · 로그인 끊김) 다음 계정을 쓰고, 하나도 없으면 멈추고 까닭을 말한다.
//  계정 주인은 비용을 내는 사람일 뿐이다. 이 규칙은 도구 권한 · 실행 신원 · 개인 자료를 다루지 않는다.
//  증류 · 카테고리 붙이기 · 관리기도 자율형의 차례를 따르고, 그 뒤에 돌리기로 정해 둔 사람의 로그인을 예비로 둔다(duty.ts — 매니지드의 중앙 샌드박스만, #6830).
//  위탁(agent_headless 정기 작업 · 코드 분류 포함)의 첫 판은 시킨 사람의 자격으로 돈다. 계정 탓에 끝나면 이 차례로 잇는다(delegate.ts, #6830).
//  셀프호스팅의 정리 업무는 정해 둔 사람의 로그인으로 시작하고, 막혔을 때 이 차례로 잇는다(delegate-live).

export type Provider = "anthropic" | "openai";
/** 모델에 로그인하는 것 하나. login 의 id 는 구성원 id(그 사람이 중앙에 해 둔 로그인)이거나 따로 등록한 로그인의 이름표다. key 의 id 는 그 API 키의 이름표다. */
export interface Account { kind: "login" | "key"; provider: Provider; id: string }
/** 워크스페이스에 등록한 API 키(관리자가 연결 설정에 넣은 것). */
export const WORKSPACE_KEY = "workspace";
/** 왜 이 계정인가. */
export type Why = "requester" | "assigned" | "workspace";
export const accountId = (a: Account): string => `${a.kind}:${a.provider}:${a.id}`;
/** accountId 를 되돌린다. 모르는 꼴이면 null. */
export function parseAccount(v: unknown): Account | null {
  const m = /^(login|key):(anthropic|openai):(.{1,200})$/.exec(typeof v === "string" ? v : "");
  return m ? { kind: m[1] as Account["kind"], provider: m[2] as Provider, id: m[3]! } : null;
}
export const sameLogin = (a: Account | null | undefined, b: Account | null | undefined): boolean => !!a && !!b && accountId(a) === accountId(b);

/** 에이전트에 지정한 모델이 어느 회사의 것인가. 지정하지 않았으면 Claude 로 돈다. */
export const providerOf = (model: string | null | undefined): Provider => (/^gpt-/i.test(model ?? "") ? "openai" : "anthropic");
/** 실행기(하네스)가 어느 회사의 것인가. */
export const providerOfHarness = (harness: string | null | undefined): Provider => (harness === "codex" ? "openai" : "anthropic");
export const BRAND: Readonly<Record<Provider, string>> = Object.freeze({ anthropic: "Claude", openai: "ChatGPT" });

/**
 * 이 일을 시킨 쪽. person = 분명한 요청자가 있다(요청형) — memberId 는 그 사람의 계정을 써도 될 만큼 확인된 구성원일 때만 채운다.
 *  none = 요청자가 없다(자율형) · outsider = 구성원이 아닌 사람이 시켰다.
 */
export type Asker = { kind: "person"; memberId: string | null } | { kind: "none" } | { kind: "outsider" };

export interface Listed extends Account {
  /** 로그인한 사람. 워크스페이스에 바로 등록한 로그인과 API 키에는 없다. */
  owner?: string | null;
  /** 할당 · 승격할 때 로그인해 둔 계정의 표지. 지금 로그인과 다르면 그 할당 · 승격으로는 쓰지 않는다. */
  ref?: string | null;
}
/** 에이전트에 할당된 개인 계정. only 가 있으면 예전 방식으로 지정해 둔 것이다 — 새로 할당하기 전까지는 주인이 그때 허락한 범위에서만 쓴다. */
export interface Assigned { account: Listed; only?: { owner: string; ownSchedules: boolean } }
export interface Pools { mine: readonly Listed[]; assigned: readonly Assigned[]; workspace: readonly Listed[] }
export interface Ask {
  asker: Asker;
  provider: Provider;
  /** 모델을 지정하지 않은 리브 대화는 요청자 본인의 Claude와 ChatGPT 로그인을 설정한 순서대로 본다. */
  autoPersonal?: boolean;
  /** 워크스페이스의 API 키를 여기서 써도 되나(관리자가 켠다). */
  keys: boolean;
  /** 정기 업무면 그 업무를 마지막으로 고친 사람 — 예전 방식으로 지정한 계정의 범위를 볼 때만 쓴다. */
  scheduleBy?: string | null;
  /** 사람의 컴퓨터(노드)에서 도는 일이면 그 컴퓨터의 주인. 토큰은 그 컴퓨터의 주인이 볼 수 있어, 주인이 있는 로그인은 그 사람의 컴퓨터로만 보낸다. */
  place?: { owner: string | null; ownerIsAdmin: boolean } | null;
  /** 그 밖에 이 실행이 도는 자리에서 쓸 수 있는 계정만 남긴다(앱의 AI 실행 — ai-runs/account). */
  usable?: (x: Listed) => boolean;
}
export interface Candidate { account: Account; why: Why; owner: string | null; ref: string | null }

/** 쓸 차례대로. 모델이 다른 회사의 것이거나 여기서 쓸 수 없는 계정은 들지 않는다. 같은 계정은 앞의 까닭 하나로만 든다. */
export function candidates(p: Pools, a: Ask): Candidate[] {
  const out: Candidate[] = [];
  const put = (x: Listed, why: Why): void => {
    const personal = a.autoPersonal && why === "requester" && x.kind === "login";
    if ((!personal && x.provider !== a.provider) || !sendable(x, a) || out.some((c) => sameLogin(c.account, x))) return;
    out.push({ account: { kind: x.kind, provider: x.provider, id: x.id }, why, owner: x.owner ?? null, ref: x.ref ?? null });
  };
  const shared = p.workspace.filter((x) => x.kind !== "key" || a.keys);
  //  구성원이 아닌 사람의 요청 — 구독은 구성원의 일에만 쓴다. 워크스페이스의 API 키만 남는다.
  if (a.asker.kind === "outsider") { for (const x of shared) if (x.kind === "key") put(x, "workspace"); return out; }
  if (a.asker.kind === "person" && a.asker.memberId) for (const x of p.mine) put(x, "requester");
  for (const x of p.assigned) if (inScope(x, a)) put(x.account, "assigned");
  for (const x of shared) put(x, "workspace");
  return out;
}
/** 그 컴퓨터로 보내도 되는 계정인가. API 키는 중계를 지나 키가 나가지 않는다. 주인이 없는 워크스페이스 로그인은 관리자의 컴퓨터로만 보낸다. */
const sendable = (x: Listed, a: Ask): boolean => (!a.place || x.kind === "key" || (x.owner ? x.owner === a.place.owner : a.place.ownerIsAdmin)) && (!a.usable || a.usable(x));
/** 예전 방식의 지정 — 주인이 직접 시킨 일은 «요청자의 계정» 으로 이미 앞에 있다. 여기서 남는 것은 주인이 만든 정기 업무뿐이다. */
const inScope = (x: Assigned, a: Ask): boolean => !x.only || (x.only.ownSchedules && a.asker.kind === "none" && !!a.scheduleBy && a.scheduleBy === x.only.owner);

/** 실행이 그 계정 탓에 끝나 적힌 막힘. */
export interface AccountBlock {
  /** 사용 한도가 풀리는 때(ms). */
  limitedUntil: number | null;
  /** 로그인 · 키 · 구독 때문에 마지막으로 거절된 때(ms). */
  refusedAt: number | null;
  /** 거절된 까닭이 구독이다(#6830) — 로그인은 되어 있지만 구독이 끝났거나, 결제가 밀렸거나, 조직이 사용을 껐다. 고르는 차례는 로그인이 풀린 것과 같고, 사람에게 할 말이 다르다. */
  plan?: boolean;
}
/** 지금 그 계정의 형편. null 은 «확인하지 못했다» 다. */
export interface AccountState extends AccountBlock {
  /** 로그인이나 키가 있나. */
  present: boolean | null;
  /** 할당 · 승격한 뒤 다른 계정으로 바꿔 로그인했다. */
  changed?: boolean;
}
/** 로그인 · 키가 틀려 실패한 뒤 다시 해 볼 때까지 — 다시 로그인했는지 알 길이 없어 잠시만 막는다. */
export const LOGIN_RETRY_MS = 10 * 60_000;
/** none = 로그인한 적이 없다 · changed = 할당 · 승격한 뒤 다른 계정으로 바뀌었다 · login = 로그인이 풀렸다 · plan = 구독을 쓸 수 없다 · limit = 한도가 찼다 · failed = 이 실행에서 이미 써 봤다 · unknown = 확인하지 못했다. */
export type PassedCode = "none" | "changed" | "login" | "plan" | "limit" | "failed" | "unknown";
export interface Passed extends Candidate { code: PassedCode; until: number | null }

export function troubleNow(s: AccountState, now: number): { code: PassedCode; until: number | null } | null {
  if (s.present === false) return { code: "none", until: null };
  if (s.changed) return { code: "changed", until: null };
  if (s.refusedAt !== null && now - s.refusedAt < LOGIN_RETRY_MS) return { code: s.plan ? "plan" : "login", until: null };
  if (s.limitedUntil !== null && now < s.limitedUntil) return { code: "limit", until: s.limitedUntil };
  return s.present === null ? { code: "unknown", until: null } : null;
}
/** 화면에 보일 형편 — 고르는 쪽은 10분마다 다시 해 보지만, 사람에게는 다시 로그인하거나 한 번 잘 돌 때까지 막힌 까닭이 보인다(알림을 보고 늦게 들어와도 무엇을 고칠지 안다). */
export const troubleShown = (s: AccountState, now: number): { code: PassedCode; until: number | null } | null => troubleNow(s.refusedAt === null ? s : { ...s, refusedAt: now }, now);

export interface Choice { use: Candidate | null; passed: Passed[] }
/** 앞에서부터 보고 지금 쓸 수 있는 첫 계정을 고른다. tried = 이 실행에서 이미 실패한 계정(accountId). 형편은 차례가 온 것만 묻는다. */
export async function choose(list: readonly Candidate[], stateOf: (c: Candidate) => Promise<AccountState>, o: { now: number; tried?: readonly string[] }): Promise<Choice> {
  const passed: Passed[] = [];
  for (const c of list) {
    const bad = troubleNow(await stateOf(c), o.now) ?? (o.tried?.includes(accountId(c.account)) ? { code: "failed" as const, until: null } : null);
    if (!bad) return { use: c, passed };
    passed.push({ ...c, ...bad });
  }
  return { use: null, passed };
}

/** 주인이 고쳐야 다시 쓰는 계정의 주인 — login = 로그인이 풀렸거나 다른 계정으로 바뀌었다 · plan = 구독을 쓸 수 없다. 알림을 보내는 데만 쓰고 다른 사람에게 보이지 않는다(stopped.ts). */
export interface StuckOwner { member: string; why: "login" | "plan" }
/** 앞 차례에 있던 계정부터 본다 — 한 사람의 계정이 여럿 막혔으면 앞의 것을 말한다. */
export function stuckOwners(passed: readonly Passed[]): StuckOwner[] {
  const out = new Map<string, StuckOwner["why"]>();
  for (const x of passed) if (x.owner && !out.has(x.owner) && (x.code === "login" || x.code === "changed" || x.code === "plan")) out.set(x.owner, x.code === "plan" ? "plan" : "login");
  return [...out].map(([member, why]) => ({ member, why }));
}
/** 주인이 고쳐야 하는 까닭 한 문장. 그런 것이 없으면 null. */
export function stuckText(passed: readonly Passed[]): string | null {
  const login = passed.some((x) => x.code === "login" || x.code === "changed"), plan = passed.some((x) => x.code === "plan");
  if (plan) return login ? "AI 계정의 로그인이 풀렸거나 구독을 쓸 수 없어요." : "AI 계정의 구독을 쓸 수 없어요.";
  return login ? "AI 계정의 로그인이 풀렸어요." : null;
}
/** 구독을 쓸 수 없을 때 주인이 확인할 것. */
export const PLAN_CHECK = "구독이 끝났거나 결제가 밀렸는지, 조직에서 사용을 껐는지 확인해 주세요.";
/** 주인에게 하는 말 전부 — 고친 것은 다시 로그인해야 바로 안다. 그러지 않으면 쉬는 시간이 지나야 다시 해 본다(LOGIN_RETRY_MS · duty.REFUSED_HOLD_MS). */
export const PLAN_FIX = `${PLAN_CHECK} 고친 뒤에는 환경설정의 AI 계정에서 다시 로그인해 주세요. 다른 계정으로 로그인해도 돼요.`;

export interface Refusal {
  code: "no_account" | "use_not_allowed" | "login_required" | "limit_reached" | "unsupported" | "unknown";
  /** 사람에게 그대로 보인다. 계정 주인의 이름 · id 는 싣지 않는다(대화에 다른 사람이 있을 수 있다). */
  message: string;
  fix: { who: "admin" | "account_owner"; text: string } | null;
  until: number | null;
}
/** 쓸 계정이 없을 때의 까닭과, 누가 무엇을 하면 되는지. */
export function refusalOf(p: Pools, a: Ask, passed: readonly Passed[]): Refusal {
  const brand = BRAND[a.provider], asked = a.asker.kind === "person";
  const connect: Refusal["fix"] = asked
    ? { who: "account_owner", text: `환경설정의 AI 계정에서 ${a.autoPersonal ? "Claude 또는 ChatGPT" : brand}에 로그인하면 바로 쓸 수 있어요.` }
    : { who: "admin", text: "이 에이전트에 계정을 할당하거나, 관리자가 워크스페이스 계정을 등록하면 돌 수 있어요." };
  //  구독이 막힌 것은 다시 로그인하는 것만으로는 그대로다. 사람이 시키지 않은 일은 다른 계정을 할당하거나 등록하면 되므로 위의 말이 맞다.
  const renew: Refusal["fix"] = asked ? { who: "account_owner", text: PLAN_FIX } : connect;
  const no = (code: Refusal["code"], message: string, fix: Refusal["fix"] = null, until: number | null = null): Refusal => ({ code, message, fix, until });
  //  자리 때문에 빠진 계정이 있으면 그것부터 말한다 — 남은 후보가 모두 로그인한 적 없는 것일 때도(로그인하면 되는 것은 fix 가 말한다).
  if (a.usable && passed.every((x) => x.code === "none") && candidates(p, { ...a, usable: undefined }).some((c) => !passed.some((x) => sameLogin(x.account, c.account)))) {
    return no("use_not_allowed", "이 실행이 도는 자리에서 쓸 수 있는 AI 계정이 없어요. 프로젝트 폴더에서 도는 실행에는 본인의 로그인과 API 키만 써요.", connect);
  }
  if (!passed.length) {
    if (a.asker.kind === "outsider") return no("use_not_allowed", "구성원이 아닌 분의 요청을 처리할 계정이 없어요.", { who: "admin", text: "관리자가 워크스페이스 API 키를 등록하고 사용을 켜야 합니다." });
    if (a.place && candidates(p, { ...a, place: null }).length) return no("use_not_allowed", "이 에이전트가 도는 컴퓨터에서 쓸 수 있는 AI 계정이 없어요. 개인 계정은 그 주인의 컴퓨터에서만 써요.", { who: "admin", text: "에이전트 설정에서 도는 컴퓨터를 바꾸거나, 그 컴퓨터 주인의 계정을 할당해 주세요." });
    const other = [...(asked ? p.mine : []), ...p.assigned.filter((x) => inScope(x, a)).map((x) => x.account), ...p.workspace].some((x) => x.provider !== a.provider);
    if (other) return no("unsupported", `이 모델에 맞는 ${brand} 계정이 없어요.`, { who: "admin", text: `${brand} 계정을 연결하거나 모델을 바꿔 주세요.` });
    return no("no_account", "쓸 수 있는 AI 계정이 없어요.", connect);
  }
  const has = (...codes: PassedCode[]): boolean => passed.some((x) => codes.includes(x.code));
  if (has("unknown", "failed")) return no("unknown", "AI 계정이 준비됐는지 확인하지 못했어요. 잠시 뒤 다시 시도해 주세요.");
  if (has("limit")) {
    const until = passed.map((x) => x.until).filter((x): x is number => x !== null), when = until.length ? Math.min(...until) : null;
    const login = has("login", "changed"), plan = has("plan");
    const mix = login && plan ? "한도가 찬 것, 로그인이 풀린 것, 구독을 쓸 수 없는 것이" : login ? "한도가 찬 것과 로그인이 풀린 것이" : "한도가 찬 것과 구독을 쓸 수 없는 것이";
    return login || plan ? no("limit_reached", `지금 쓸 수 있는 AI 계정이 없어요. ${mix} 있어요.`, login ? connect : renew, when) : no("limit_reached", "쓸 수 있는 AI 계정의 한도가 찼어요.", null, when);
  }
  const stuck = stuckText(passed);
  return stuck ? no("login_required", stuck, has("login", "changed") ? connect : renew) : no("no_account", "쓸 수 있는 AI 계정이 없어요.", connect);
}
