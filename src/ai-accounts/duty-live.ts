// 정리 업무의 계정(#6830) — duty.ts 의 규칙을 저장소 · 로그인 · 구성원 표에 잇는다.
//  접수(scheduler/actions/_headless)가 고르고, 배정과 종결(node/task-scheduler)이 토큰을 빌리고 결과를 적는다. 그 사이에는 위탁 행의 ai_account(계정의 id)와 agent_key(맡은 에이전트)만 남는다.
//  도는 자리는 매니지드의 중앙 샌드박스다. 셀프호스팅의 정리 업무는 정해 둔 사람의 로그인으로 시작하고, 계정 탓에 시작하지 못하면 위탁과 같이 다음 계정으로 잇는다(delegate-live.ts).
import { itemsPool, one } from "../db/client.js";
import { logger } from "../log.js";
import { blockFrom } from "../agent-runtime/account-plan.js";
import { SHORT_OUTPUT_CAP } from "../node/task-failure.js";
import { accessOnlyCodexAuth, parseCodexAuth } from "../org/credentials/codex-auth.js";
import { accountId, candidates, LOGIN_RETRY_MS, parseAccount, type Account, type Listed, type Provider } from "./choose.js";
import { dutyStillOpen, dutyTurn, harnessOf, pickDuty, resting, type DutyAsk, type DutyDeps, type DutyFrom, type DutyHarness, type DutyStop, type DutyTurn, type LoginSource } from "./duty.js";
import { perTenantState } from "../org/tenant-context.js";
import { activeHuman, isAdmin, livePicker } from "./live.js";
import { BOOT_WAIT_MS, isLoginTag, logins, needMsOf } from "./logins.js";
import * as store from "./store.js";

/** 판 하나의 시간 상한(위탁의 기본값) — ChatGPT 토큰은 이만큼 버텨야 준다. */
const RUN_SEC = 3600;
const KIND = { anthropic: "claude_setup_token", openai: "codex_auth_json" } as const;
async function storedSecret(a: Account): Promise<string | null> {
  const { getMemberSecret, memberOwner } = await import("../org/credentials/member-secret-store.js");
  return (await getMemberSecret(memberOwner(a.id), KIND[a.provider], ""))?.secret?.trim() || null;
}
/** 관리자가 «중앙 컴퓨터의 로그인을 자료 정리에 사용» 을 켜 두었나. 껐으면 따로 연결한 것만 쓴다. */
const homeAllowed = async (): Promise<boolean> => (await import("../node/sandbox-credentials.js")).sessionLoginLeaseAllowed();
/**
 * 로그인이 어디 있나(own 은 duty.ts DutyDeps.source). 중앙 홈을 읽는 일은 그 사람의 자리를 켤 수 있다 — 정기 작업이 몇 분마다 부르므로,
 *  따로 연결한 것도 중앙에서 로그인한 기록도 없으면 홈을 열기 전에 로그인 파일이 있는지부터 본다(unrecorded).
 */
export async function source(a: Account, own: boolean): Promise<LoginSource | null> {
  if (isLoginTag(a.id)) return (await logins.loggedIn(a)) ? "stored" : null;
  const [{ centralLoginAt }, { getMemberSecretPublic, memberOwner }] = await Promise.all([import("../org/credentials/headless-choice.js"), import("../org/credentials/member-secret-store.js")]);
  const [pub, at] = await Promise.all([getMemberSecretPublic(memberOwner(a.id), KIND[a.provider], ""), centralLoginAt(a.id, harnessOf(a.provider))]), stored = !!pub?.has_secret;
  const src = stored || at ? await logins.sourceOf(a) : await unrecorded(a);
  return src !== "home" || (await homeAllowed()) ? src : own && stored ? "stored" : null;
}

/** 언제 로그인했는지 적혀 있지 않은 중앙 로그인 — 기록을 남기기 전이나 터미널에서 로그인한 것이다. 있는지는 자리를 켜지 않고 본다. */
async function unrecorded(a: Account): Promise<LoginSource | null> {
  if (a.provider === "anthropic") return (await (await import("../terminal/session-login-lease.js")).claudeSessionLoginPresent(a.id)) ? "home" : null;
  const seen = (await (await import("../org/credentials/headless-connect.js")).sessionLoginsOf(a.id)).codex;
  //  없다고 답하면 로그인해 둔 사람에게 «연결해 주세요» 를 보내고 업무를 끈다.
  if (seen === null) throw new Error("중앙 컴퓨터의 ChatGPT 로그인을 확인하지 못했다");
  return seen ? logins.sourceOf(a) : null;
}

/**
 * harvest = 갱신 토큰까지 주었나 — 그런 판은 로그인마다 하나씩 돌고, 갱신한 것을 되받는다(node/sandbox-credentials.harvestSandboxReturn).
 *  until = 곧 끝나는 Claude 토큰이 끝나는 때(ms). 없으면 오래가거나, 판의 시간 상한만큼 버티는 것만 준 것이다.
 */
export type DutyLease = { state: "ready"; env: Record<string, string>; harvest: boolean; until?: number | null } | { state: "later" | "login" };
/** 접수할 때 고른 계정으로 판 하나를 돌릴 자격. 큐에서 기다리는 동안 바뀐 것을 다시 본다. 던지지 않는다. */
export async function leaseDuty(account: string, q: Pick<DutyAsk, "runner" | "agentKey">): Promise<DutyLease> {
  const a = parseAccount(account);
  if (!a || a.kind !== "login") return { state: "login" };
  try {
    const src = await dutyStillOpen(live(q.runner), { ...q, harness: null }, a);
    return src === "later" || src === "login" ? { state: src } : await lease(a, src, a.id === q.runner);
  } catch (e) {
    logger.warn({ account, err: (e as Error)?.message }, "[ai-accounts] 정리 업무에 토큰을 빌려주지 못했다");
    return { state: "later" };
  }
}
/** waitMs = ChatGPT 토큰의 갱신을 기다리는 시간 · sec = 판의 시간 상한(그만큼 버틸 토큰만 준다). */
export async function lease(a: Account, src: LoginSource, own: boolean, o: { waitMs?: number; sec?: number } = {}): Promise<DutyLease> {
  const raw = src === "stored" ? await storedSecret(a) : null;
  if (a.provider === "anthropic") {
    if (src === "stored") return raw ? { state: "ready", env: { CLAUDE_CODE_OAUTH_TOKEN: raw }, harvest: false } : { state: "login" };
    const [{ claudeSessionLease }, { sessionLeaseKey }] = await Promise.all([import("../terminal/session-login-lease.js"), import("../node/sandbox-credentials.js")]);
    const l = await claudeSessionLease(a.id, undefined, await sessionLeaseKey(a.id), { background: true });
    return l.token !== null ? { state: "ready", env: { CLAUDE_CODE_OAUTH_TOKEN: l.token }, harvest: false, until: l.until } : { state: l.why === "wait" ? "later" : "login" };
  }
  //  의뢰자가 이 업무에 쓰라고 따로 연결해 둔 자기 ChatGPT 는 종전처럼 파일째 준다 — 갱신은 판 안의 Codex 가 하고, 갱신한 것을 되받는다.
  if (src === "stored" && own) return raw ? { state: "ready", env: { CODEX_AUTH_JSON: raw }, harvest: parseCodexAuth(raw)?.mode === "chatgpt" } : { state: "login" };
  //  남의 계정 · 중앙 로그인 · 더한 계정은 에이전트의 실행과 같이 접근 토큰만 준다. 갱신은 중앙이 한다.
  const needMs = needMsOf("openai", o.sec ?? RUN_SEC);
  //  중앙 로그인을 쓰지 않기로 한 곳 — 따로 연결한 것에 시간이 남아 있을 때만 준다. 아래 길은 모자라면 그 사람의 중앙 로그인에서 빌린다.
  if (src === "stored" && !isLoginTag(a.id) && !(await homeAllowed())) {
    const lent = raw && (parseCodexAuth(raw)?.accessExp ?? 0) > Date.now() + needMs ? accessOnlyCodexAuth(raw) : null;
    return lent ? { state: "ready", env: { CODEX_AUTH_JSON: lent }, harvest: false } : { state: "login" };
  }
  const l = await logins.lease(a, needMs, o.waitMs);
  const auth = l.state === "ready" ? accessOnlyCodexAuth(l.env.CODEX_AUTH_JSON) : null;
  return auth ? { state: "ready", env: { CODEX_AUTH_JSON: auth }, harvest: false } : { state: l.state === "pending" ? "later" : "login" };
}

const picker = livePicker({ dailyLimitUntil: async () => null });
const live = (runner: string): DutyDeps => ({
  active: activeHuman,
  pref: async (m) => (await import("../org/credentials/headless-choice.js")).getHeadlessPref(m),
  pools: async (agentKey) => (await picker.pools({ asker: { kind: "none" }, agentKey })).pools,
  block: (a) => store.blockOf(a), source, refOf: (a) => logins.refOf(a),
  //  접수는 넉넉히 기다린다. 갱신이 실패한 까닭은 기다린 쪽만 듣는다 — 그 전에 돌아서면 죽은 로그인도 차례마다 «곧 된다» 로 읽힌다.
  ready: async (a, src) => { const l = await lease(a, src, a.id === runner, { waitMs: BOOT_WAIT_MS }); return l.state === "ready" ? "yes" : l.state; },
  now: () => Date.now(),
});
/**
 * 이 사람이 자료 정리를 맡으면, 그 사람의 로그인(using = 그 로그인의 회사, 하나도 없으면 null) 말고 이어서 쓸 수 있는 워크스페이스 로그인들.
 *  맡을 수 있나 · 화면에 보일 담당의 형편(headless-connect)과 로그인이 없을 때 어느 AI 로 낼지(spareHarness)가 이것 하나를 본다. 로그인이 지금 살아 있는지는 보지 않는다.
 *   매니지드        차례(duty.ts)에 든 것 모두다.
 *   직접 설치한 곳  그 사람의 자리에서 돌고 같은 AI 안에서만 잇는다(delegate.ts). 다른 사람이 승격한 로그인은 그리로 보내지 않는다(choose.ts sendable).
 */
export async function spareLogins(runner: string, using: Provider | null): Promise<Account[]> {
  const { workspace } = (await picker.pools({ asker: { kind: "none" }, agentKey: null })).pools, { sandboxAvailable } = await import("../node/sandbox-task.js");
  const list = workspace.filter((x) => x.kind === "login" && !(x.id === runner && (using === null || x.provider === using)));
  const bare = (l: readonly Listed[]): Account[] => l.map(({ kind, provider, id }) => ({ kind, provider, id }));
  if (sandboxAvailable()) return bare(list);
  const place = { owner: runner, ownerIsAdmin: await isAdmin(runner) }, fit = new Set<string>();
  for (const provider of using ? [using] : ["anthropic", "openai"] as const) for (const c of candidates({ mine: [], assigned: [], workspace: list }, { asker: { kind: "none" }, provider, keys: false, place })) fit.add(accountId(c.account));
  return bare(list.filter((x) => fit.has(accountId(x))));
}
/** 로그인이 하나도 없는 사람의 정리 업무를 낼 AI — 이어서 쓸 계정 가운데 쉬지 않는 첫째의 것이다. 모두 쉬면 맨 앞의 것, 하나도 없으면 null. */
export async function spareHarness(runner: string): Promise<DutyHarness | null> {
  const list = await spareLogins(runner, null), now = Date.now();
  for (const a of list) if (!resting(await store.blockOf(a), now)) return harnessOf(a.provider);
  return list[0] ? harnessOf(list[0].provider) : null;
}

/** 이만큼 내내 확인하지 못했으면 멈춘 것으로 보고 알린다 — 로그인을 읽을 자리가 뜨지 않으면 «곧 된다» 만 되풀이되고, 정기 작업은 정상으로 끝나 아무도 모른다. */
export const UNSURE_MS = 2 * 60 * 60_000;
const unsure = perTenantState(() => new Map<string, number>());
/** 이번 차례를 어느 계정으로 돌릴까. 쓸 계정이 없으면 고칠 수 있는 사람에게 알린다. 고르다 실패하면 던진다. */
export async function takeDutyTurn(q: DutyAsk, now = Date.now()): Promise<DutyTurn> {
  const t = dutyTurn(await pickDuty(live(q.runner), q)), unsureSince = unsure(), k = [q.agentKey ?? "", q.runner, q.harness ?? ""].join("|");
  const since = t.do === "wait" && t.stop.code === "unknown" ? unsureSince.get(k) ?? now : null;
  if (since === null) unsureSince.delete(k); else unsureSince.set(k, since);
  if (t.do === "wait") await tellDutyStopped(q, since !== null && now - since >= UNSURE_MS ? { ...t.stop, code: "login_required", message: "AI 계정의 로그인을 두 시간 넘게 확인하지 못했어요." } : t.stop);
  return t;
}

/** 시작하지 못한 정리 업무를 이을 계정 — 접수할 때와 같은 차례에서 고른다. 모델과 인자를 그 AI 의 것으로 정해 두었으므로 같은 AI 안에서만 잇는다. 없으면 null 이고, 알리지 않는다(다음 접수가 알린다). */
export async function nextDuty(t: { requester: string; agent_key?: string | null; harness: string }): Promise<{ account: string; from: DutyFrom } | null> {
  const { use } = await pickDuty(live(t.requester), { runner: t.requester, agentKey: t.agent_key ?? null, harness: t.harness as DutyHarness });
  return use && { account: accountId(use.account), from: use.from };
}

/** 실행이 끝났다 → 계정에 적을 막힘(account-plan.blockFrom 과 같은 꼴). refused = 인증 거절로 판정했다(node/task-failure) · tz = 그 판이 돈 컴퓨터의 시간대(Codex 는 풀리는 때에 시간대를 적지 않는다). 모르면 null. */
export function dutyBlock(o: { ok: boolean; summary?: string | null; error?: string | null; refused?: boolean; tz?: string | null }, at: number): ReturnType<typeof blockFrom> {
  //  긴 요약은 AI 가 쓴 글이다 — 거기 나온 «한도» · «인증 실패» 는 이 실행의 일이 아니다. 하네스가 한도나 인증으로 멈추면 요약이 그 한 줄이다.
  const text = [(o.summary ?? "").length <= SHORT_OUTPUT_CAP ? o.summary : null, o.error].filter(Boolean).join("\n");
  const b = blockFrom({ ok: o.ok, text }, at, o.tz ?? null);
  return b === undefined && o.refused ? { limitedUntil: null, refusedAt: at } : b;
}
/**
 * 계정 탓이면 적어 다음 차례가 다른 계정을 고르게 하고, 잘 돌았으면 적힌 막힘을 지운다. startedAt = 이 판이 시작한 때 · worked = 도구를 쓴 판. 던지지 않는다.
 *  일을 하다 거절된 것은 적지 않는다 — 처음에는 통한 로그인이고, 중앙이 토큰을 새로 받으면 앞서 빌려준 토큰은 그 자리에서 끊긴다. 정말 풀렸으면 새 토큰으로 뜬 다음 판이 곧바로 거절되고 그때 적힌다.
 */
export async function noteDuty(account: string, o: Parameters<typeof dutyBlock>[0] & { startedAt: string | Date | null; worked?: boolean }): Promise<void> {
  try {
    const a = parseAccount(account), b = dutyBlock(o, Date.now());
    if (!a || b === undefined || (b?.refusedAt && o.worked)) return;
    const was = b?.refusedAt ? await store.blockOf(a) : null;
    await store.setBlock(a, b);
    //  쉬었다가 다시 해 본 판이 또 거절됐나 — 함께 돌던 판이나, 큐에 있다가 곧이어 뜬 판이 같이 거절된 것은 한 번이다.
    if (was) await store.markRefusedAgain(a, was.refusedAt !== null && (was.again || (!!o.startedAt && +new Date(o.startedAt) - was.refusedAt >= LOGIN_RETRY_MS)));
  } catch (e) { logger.warn({ account, err: (e as Error)?.message }, "[ai-accounts] 끝난 판의 결과를 계정에 적지 못했다"); }
}

/** 쓸 계정이 없어 멈췄다 — 맡은 에이전트의 책임자(없으면 돌리기로 정해 둔 사람)와, 로그인이 풀린 계정의 주인에게. 같은 까닭은 12시간에 한 번이다(stopped.ts). */
async function tellDutyStopped(q: Pick<DutyAsk, "runner" | "agentKey">, stop: DutyStop): Promise<void> {
  try {
    const a = q.agentKey ? await one(itemsPool, `SELECT name, sponsor_member FROM agent WHERE key=$1`, [q.agentKey]) as { name?: string; sponsor_member?: string } | undefined : undefined;
    await (await import("./stopped.js")).tellStopped({
      of: { kind: "agent", key: q.agentKey ?? "duty", name: a?.name ?? "자료 정리" }, title: "자료 정리", code: stop.code, message: stop.message,
      fix: stop.code === "login_required" ? `계정의 주인이 ${stop.plan ? "구독을 고치고 " : ""}다시 로그인하거나, 관리자가 워크스페이스 계정을 추가하면 다음 차례부터 실행해요.` : null,
      asker: a?.sponsor_member ? null : q.runner || null, sponsor: a?.sponsor_member ?? null, expired: stop.expired,
    });
  } catch (e) { logger.warn({ agent: q.agentKey, err: (e as Error)?.message }, "[ai-accounts] 멈춘 정리 업무를 알리지 못했다"); }
}
