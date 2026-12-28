// AI 계정 고르기 — 순수 규칙 시험(#6745). 설계의 표(knowledge ai-account-and-distill-agent-design-6731 1부)를 행마다 본다.
import assert from "node:assert/strict";
import { accountId, candidates, choose, LOGIN_RETRY_MS, providerOf, refusalOf, stuckOwners, stuckText, troubleNow, troubleShown, WORKSPACE_KEY, type Account, type AccountState, type Ask, type Asker, type Candidate, type Listed, type Passed, type PassedCode, type Pools } from "./choose.js";

let n = 0;
const t = async (name: string, fn: () => void | Promise<void>): Promise<void> => { try { await fn(); n++; console.log(`ok  ${name}`); } catch (e) { console.error(`FAIL ${name}\n${(e as Error).message}`); process.exitCode = 1; } };

const NOW = Date.UTC(2026, 11, 23, 3);
const login = (id: string, provider: Account["provider"] = "anthropic"): Account => ({ kind: "login", provider, id });
const KEY: Account = { kind: "key", provider: "anthropic", id: WORKSPACE_KEY };
const MINE = login("me"), MINE2 = login("own-2"), OTHER = login("other"), TEAM = login("team"), MY_GPT = login("me", "openai"), TEAM_GPT = login("team", "openai");
const pools = (o: Partial<Pools> = {}): Pools => ({ mine: [MINE, MINE2, MY_GPT], assigned: [{ account: OTHER }], workspace: [TEAM, TEAM_GPT, KEY], ...o });
const EMPTY: Pools = { mine: [], assigned: [], workspace: [] };
const me: Asker = { kind: "person", memberId: "me" }, unproven: Asker = { kind: "person", memberId: null }, none: Asker = { kind: "none" }, outsider: Asker = { kind: "outsider" };
const ask = (o: Partial<Ask> = {}): Ask => ({ asker: me, provider: "anthropic", keys: true, ...o });
const order = (p: Pools, a: Ask): string[] => candidates(p, a).map((c) => `${c.why}:${c.account.kind === "key" ? "key" : c.account.id}`);
const fine: AccountState = { present: true, limitedUntil: null, refusedAt: null };
const states = (o: Record<string, Partial<AccountState>>) => async ({ account: a }: Candidate): Promise<AccountState> => ({ ...fine, ...(o[a.kind === "key" ? "key" : a.id] ?? {}) });

await t("1 요청형 — 요청자의 계정(정한 순서) → 할당된 계정 → 워크스페이스 계정(정한 순서)", () => {
  assert.deepEqual(order(pools(), ask()), ["requester:me", "requester:own-2", "assigned:other", "workspace:team", "workspace:key"]);
  assert.deepEqual(order(pools({ mine: [MINE2, MINE], workspace: [KEY, TEAM] }), ask()), ["requester:own-2", "requester:me", "assigned:other", "workspace:key", "workspace:team"]);
});
await t("2 자율형 — 할당된 계정 → 워크스페이스 계정. 누구의 개인 계정도 앞에 서지 않는다", () => {
  assert.deepEqual(order(pools(), ask({ asker: none })), ["assigned:other", "workspace:team", "workspace:key"]);
});
await t("3 구성원이지만 본인 확인이 안 됐으면 그 사람의 계정은 쓰지 않는다", () => {
  assert.deepEqual(order(pools(), ask({ asker: unproven })), ["assigned:other", "workspace:team", "workspace:key"]);
});
await t("4 ★ 구성원이 아닌 사람의 요청 — 워크스페이스 API 키만. 껐거나 없으면 아무것도 없다", () => {
  assert.deepEqual(order(pools(), ask({ asker: outsider })), ["workspace:key"]);
  assert.deepEqual(order(pools(), ask({ asker: outsider, keys: false })), []); assert.deepEqual(order(pools({ workspace: [TEAM] }), ask({ asker: outsider })), []);
});
await t("5 ★ API 키는 켠 곳에서만 — 끄면 요청형 · 자율형 어디에도 들지 않는다. 순서를 맨 앞에 둬도 같다", () => {
  for (const asker of [me, unproven, none]) assert.ok(!order(pools({ workspace: [KEY, TEAM] }), ask({ asker, keys: false })).includes("workspace:key"));
  assert.deepEqual(order(pools({ workspace: [KEY, TEAM], assigned: [] }), ask({ asker: none })), ["workspace:key", "workspace:team"]);
});
await t("6 모델이 정한 회사의 계정만 고른다", () => {
  assert.deepEqual(order(pools(), ask({ provider: "openai" })), ["requester:me", "workspace:team"]);
  assert.deepEqual([providerOf("gpt-6.2-sol"), providerOf("GPT-5"), providerOf("claude-opus-5-5"), providerOf(null), providerOf("")], ["openai", "openai", "anthropic", "anthropic", "anthropic"]);
});
await t("7 승격한 내 계정은 내 요청에서 한 번만 든다(앞의 까닭으로) · 남의 요청에서는 워크스페이스 계정이다", () => {
  const p = pools({ assigned: [{ account: MINE }], workspace: [MINE, TEAM] });
  assert.deepEqual(order(p, ask()), ["requester:me", "requester:own-2", "workspace:team"]);
  assert.deepEqual(order({ ...p, assigned: [], mine: [OTHER] }, ask()), ["requester:other", "workspace:me", "workspace:team"]);
});
await t("8 ★ 예전에 지정해 둔 개인 계정 — 주인이 만든 정기 업무에만", () => {
  const old = (ownSchedules: boolean): Pools => pools({ mine: [], assigned: [{ account: OTHER, only: { owner: "other", ownSchedules } }], workspace: [] });
  const by = (scheduleBy: string | null | undefined, asker: Asker = none, ok = true): string[] => order(old(ok), ask({ asker, scheduleBy }));
  assert.deepEqual(by("other"), ["assigned:other"]);
  for (const [name, got] of Object.entries({ "남이 만든 업무": by("me"), "만든 사람을 모름": by(null), "정기 업무가 아님": by(undefined), "허락하지 않은 쓰임": by("other", none, false), "남의 요청": by("other", me), "확인 안 된 사람": by("other", unproven), "외부인": by("other", outsider) })) assert.deepEqual(got, [], name);
});

await t("9 한도 · 로그인 없음 · 로그인 끊김이면 다음 계정으로 넘어가고, 넘긴 까닭을 남긴다", async () => {
  const c = await choose(candidates(pools(), ask()), states({ me: { limitedUntil: NOW + 5000 }, "own-2": { present: false }, other: { refusedAt: NOW - 1 } }), { now: NOW });
  assert.equal(accountId(c.use!.account), accountId(TEAM)); assert.equal(c.use!.why, "workspace");
  assert.deepEqual(c.passed.map((x) => [x.why, x.account.id, x.code, x.until]), [["requester", "me", "limit", NOW + 5000], ["requester", "own-2", "none", null], ["assigned", "other", "login", null]]);
});
await t("10 · 11 경계 — 한도는 정확히 풀리는 때부터, 로그인 실패는 정확히 정한 시간이 지난 때부터 다시 해 본다", () => {
  const code = (o: Partial<AccountState>): string | null => troubleNow({ ...fine, ...o }, NOW)?.code ?? null;
  assert.deepEqual([code({ limitedUntil: NOW + 1 }), code({ limitedUntil: NOW }), code({ limitedUntil: NOW - 1 })], ["limit", null, null]);
  assert.deepEqual([code({ refusedAt: NOW - LOGIN_RETRY_MS + 1 }), code({ refusedAt: NOW - LOGIN_RETRY_MS })], ["login", null]); assert.equal(LOGIN_RETRY_MS, 600_000);
  //  화면은 다시 로그인하거나 한 번 잘 돌 때까지(적은 것이 지워질 때까지) 풀렸다고 말한다. 나머지는 고르는 쪽과 같다.
  const shown = (o: Partial<AccountState>): string | null => troubleShown({ ...fine, ...o }, NOW)?.code ?? null;
  assert.deepEqual([shown({ refusedAt: NOW - LOGIN_RETRY_MS }), shown({ refusedAt: NOW - 5 * 86_400_000 }), shown({}), shown({ limitedUntil: NOW + 1 }), shown({ limitedUntil: NOW }), shown({ present: false, refusedAt: NOW - 1 })], ["login", "login", null, "limit", null, "none"]);
  assert.deepEqual([code({ present: null }), code({ present: null, limitedUntil: NOW + 1 }), code({ present: false, limitedUntil: NOW + 1 })], ["unknown", "limit", "none"]);
});
await t("12 · 14 이 실행에서 이미 실패한 계정은 다시 고르지 않는다 · 차례가 온 계정의 형편만 묻는다", async () => {
  const asked: string[] = [], look = async (c: Candidate): Promise<AccountState> => { asked.push(c.account.id); return fine; };
  const c = await choose(candidates(pools(), ask()), look, { now: NOW, tried: [accountId(MINE)] });
  assert.equal(c.use!.account.id, "own-2"); assert.equal(c.passed[0]!.code, "failed"); assert.deepEqual(asked, ["me", "own-2"]);
  const gpt = await choose(candidates(pools(), ask({ provider: "openai" })), look, { now: NOW, tried: [accountId(MINE)] });
  assert.deepEqual([gpt.use!.account.id, gpt.use!.account.provider], ["me", "openai"], "이름이 같아도 회사가 다르면 다른 계정이다");
});
await t("13 확인하지 못한 계정은 건너뛰되, 뒤에 쓸 것이 없으면 «없다» 가 아니라 «확인하지 못했다» 고 말한다", async () => {
  const p = pools({ assigned: [], workspace: [], mine: [MINE] }), a = ask(), c = await choose(candidates(p, a), states({ me: { present: null } }), { now: NOW });
  assert.equal(c.use, null); assert.equal(refusalOf(p, a, c.passed).code, "unknown");
  assert.equal((await choose(candidates(pools(), a), states({ me: { present: null } }), { now: NOW })).use!.account.id, "own-2");
});

const why = async (p: Pools, a: Ask, s: Record<string, Partial<AccountState>> = {}) => refusalOf(p, a, (await choose(candidates(p, a), states(s), { now: NOW })).passed);
await t("15 멈추는 까닭 — 목록이 빔 · 로그인한 적 없음 · 끊김 · 한도(가장 이른 때) · 섞임 · 모델 불일치 · 외부인", async () => {
  const one = pools({ assigned: [], workspace: [TEAM], mine: [MINE] });
  const a = await why(EMPTY, ask()); assert.equal(a.code, "no_account"); assert.equal(a.fix!.who, "account_owner"); assert.match(a.fix!.text, /환경설정의 AI 계정에서 Claude에 로그인/);
  assert.equal((await why(one, ask(), { me: { present: false }, team: { present: false } })).code, "no_account");
  assert.equal((await why(EMPTY, ask({ asker: none }))).fix!.who, "admin");
  assert.equal((await why(one, ask(), { me: { refusedAt: NOW }, team: { present: false } })).code, "login_required");
  const lim = await why(one, ask(), { me: { limitedUntil: NOW + 9000 }, team: { limitedUntil: NOW + 5000 } }); assert.deepEqual([lim.code, lim.until, lim.fix], ["limit_reached", NOW + 5000, null]);
  const mix = await why(one, ask(), { me: { limitedUntil: NOW + 9000 }, team: { refusedAt: NOW } }); assert.deepEqual([mix.code, mix.until, !!mix.fix], ["limit_reached", NOW + 9000, true]);
  const model = await why(pools({ mine: [MY_GPT], assigned: [], workspace: [] }), ask()); assert.equal(model.code, "unsupported"); assert.match(model.message, /Claude/);
  assert.equal((await why(pools(), ask({ asker: outsider, keys: false }))).code, "use_not_allowed");
});
await t("16 자율형에서 남의 개인 계정만 있으면 «없다» 고 한다 — 그 계정이 있다는 것을 말하지 않는다", async () => {
  assert.equal((await why(pools({ mine: [MY_GPT], assigned: [], workspace: [] }), ask({ asker: none }))).code, "no_account");
  assert.equal((await why(pools({ mine: [], assigned: [{ account: login("x", "openai"), only: { owner: "x", ownSchedules: true } }], workspace: [] }), ask({ asker: none, scheduleBy: "me" }))).code, "no_account");
});
await t("17 ★ 멈추는 모든 문장에 계정 주인의 id 가 없다", async () => {
  const id = "secret-owner", p: Pools = { mine: [login(id)], assigned: [{ account: login(id + "2") }], workspace: [login(id + "3"), login(id, "openai")] };
  let seen = 0;
  for (const asker of [me, unproven, none, outsider]) for (const provider of ["anthropic", "openai"] as const) for (const s of [{ present: false }, { present: null }, { refusedAt: NOW }, { limitedUntil: NOW + 1 }]) {
    const a = ask({ asker, provider, keys: false }), c = await choose(candidates(p, a), async () => ({ ...fine, ...s }), { now: NOW });
    assert.equal(c.use, null); const r = refusalOf(p, a, c.passed); assert.ok(!JSON.stringify(r).includes("secret"), JSON.stringify(r)); assert.ok(r.message.length > 0); seen++;
  }
  assert.equal(seen, 32);
});
await t("18 세 목록이 모두 비어도 던지지 않는다 · 예전 지정 칸이 없으면 보통 할당이다", async () => {
  for (const asker of [me, unproven, none, outsider]) { assert.deepEqual(order(EMPTY, ask({ asker })), []); assert.equal((await choose([], states({}), { now: NOW })).use, null); assert.ok(refusalOf(EMPTY, ask({ asker }), []).message); }
  assert.deepEqual(order(pools({ mine: [], workspace: [] }), ask({ asker: none, scheduleBy: "someone" })), ["assigned:other"]);
});
await t("19 ★ 사람의 컴퓨터에서 도는 일 — 주인이 있는 로그인은 그 사람의 컴퓨터로만, 주인이 없는 것은 관리자의 컴퓨터로만. API 키는 어디서나", async () => {
  const own = (id: string, owner: string | null): Listed => ({ ...login(id), owner });
  const p: Pools = { mine: [own("me", "me")], assigned: [{ account: own("other", "other") }], workspace: [own("boss", "boss"), own("shared-1", null), KEY] };
  const at = (owner: string | null, ownerIsAdmin: boolean): string[] => order(p, ask({ place: { owner, ownerIsAdmin } }));
  assert.deepEqual(at("me", false), ["requester:me", "workspace:key"]); assert.deepEqual(at("other", false), ["assigned:other", "workspace:key"]);
  assert.deepEqual(at("boss", true), ["workspace:boss", "workspace:shared-1", "workspace:key"]); assert.deepEqual(at(null, false), ["workspace:key"]);
  assert.deepEqual(order(p, ask({ place: null })), ["requester:me", "assigned:other", "workspace:boss", "workspace:shared-1", "workspace:key"]);
  const no = await why({ ...p, workspace: [] }, ask({ place: { owner: "x", ownerIsAdmin: false } })); assert.equal(no.code, "use_not_allowed"); assert.match(no.message, /컴퓨터/);
  assert.equal((await why(EMPTY, ask({ place: { owner: "x", ownerIsAdmin: true } }))).code, "no_account");
});
await t("20 할당 · 승격한 뒤 다른 계정으로 바꿨으면 그 할당으로는 쓰지 않는다 — 다음 계정으로 가고, 표지가 함께 전해진다", async () => {
  const p = pools({ mine: [], assigned: [{ account: { ...OTHER, owner: "other", ref: "r1" } }], workspace: [TEAM] }), a = ask({ asker: none });
  assert.deepEqual(candidates(p, a).map((c) => [c.owner, c.ref]), [["other", "r1"], [null, null]]);
  const c = await choose(candidates(p, a), states({ other: { changed: true } }), { now: NOW }); assert.equal(c.use!.account.id, "team"); assert.equal(c.passed[0]!.code, "changed");
  assert.equal((await why({ ...p, workspace: [] }, a, { other: { changed: true } })).code, "login_required"); assert.equal(troubleNow({ ...fine, present: false, changed: true }, NOW)!.code, "none");
});
await t("21 ★ 구독을 쓸 수 없는 계정 — 고르는 차례와 쉬는 시간은 로그인이 풀린 것과 같고, 까닭만 다르다(#6830)", async () => {
  const code = (o: Partial<AccountState>): string | null => troubleNow({ ...fine, ...o }, NOW)?.code ?? null, shown = (o: Partial<AccountState>): string | null => troubleShown({ ...fine, ...o }, NOW)?.code ?? null;
  assert.deepEqual([code({ refusedAt: NOW - LOGIN_RETRY_MS + 1, plan: true }), code({ refusedAt: NOW - LOGIN_RETRY_MS, plan: true }), code({ refusedAt: NOW, plan: false }), code({ plan: true })], ["plan", null, "login", null]);
  assert.deepEqual([shown({ refusedAt: NOW - 5 * 86_400_000, plan: true }), shown({ plan: true }), shown({ present: false, refusedAt: NOW, plan: true })], ["plan", null, "none"]);
  //  운영에서 난 꼴(2026-12-28) — 목록의 첫 계정이 구독 때문에 막혔고 둘째는 멀쩡했다.
  const c = await choose(candidates(pools({ assigned: [], workspace: [OTHER, TEAM] }), ask({ asker: none })), states({ other: { refusedAt: NOW - 1, plan: true } }), { now: NOW });
  assert.equal(c.use!.account.id, "team"); assert.deepEqual(c.passed.map((x) => [x.account.id, x.code]), [["other", "plan"]]);
});
await t("22 ★ 멈추는 까닭에 구독이 섞이면 그대로 말한다 · 구독만 막힌 사람에게는 구독부터 확인하라고 한다(#6830)", async () => {
  const p = pools({ assigned: [], workspace: [TEAM], mine: [MINE] }), PLAN = { refusedAt: NOW, plan: true }, LOGIN = { refusedAt: NOW }, LIMIT = { limitedUntil: NOW + 9000 };
  const only = await why(p, ask(), { me: PLAN, team: PLAN }); assert.equal(only.code, "login_required"); assert.match(only.message, /구독을 쓸 수 없/); assert.doesNotMatch(only.message, /로그인/);
  assert.equal(only.fix!.who, "account_owner"); assert.match(only.fix!.text, /^구독이 끝났거나 결제가 밀렸는지.*고친 뒤에는 .*다시 로그인.*다른 계정으로 로그인/);
  const both = await why(p, ask(), { me: PLAN, team: LOGIN }); assert.equal(both.code, "login_required"); assert.match(both.message, /로그인이 풀렸거나 구독을 쓸 수 없/);
  const part = await why(p, ask(), { me: PLAN, team: LIMIT }); assert.deepEqual([part.code, part.until, !!part.fix], ["limit_reached", NOW + 9000, true]); assert.match(part.message, /한도.*구독/); assert.doesNotMatch(part.message, /로그인/); assert.match(part.fix!.text, /결제/, "할 일도 구독이다");
  const all = await why(pools({ assigned: [{ account: OTHER }], workspace: [TEAM], mine: [MINE] }), ask(), { me: PLAN, team: LIMIT, other: LOGIN }); assert.match(all.message, /한도.*로그인.*구독/);
  assert.equal((await why(p, ask(), { me: PLAN, team: { present: null } })).code, "unknown");
  //  사람이 시키지 않은 일은 다른 계정을 더하는 것이 답이다 — 주인의 결제를 말하지 않는다.
  const auto = await why(p, ask({ asker: none }), { team: PLAN }); assert.equal(auto.code, "login_required"); assert.match(auto.message, /구독을 쓸 수 없/); assert.doesNotMatch(auto.fix!.text, /결제/);
});
await t("23 주인이 고쳐야 하는 계정의 주인 — 한 사람에 한 번, 앞 차례의 까닭으로. 한도 · 확인 못 함 · 주인 없는 계정은 없다", () => {
  const x = (owner: string | null, code: PassedCode): Passed => ({ account: TEAM, why: "workspace", owner, ref: null, code, until: null });
  assert.deepEqual(stuckOwners([x("a", "limit"), x("a", "plan"), x("a", "login"), x("b", "changed"), x("b", "plan"), x(null, "plan"), x("c", "unknown"), x("d", "none"), x("e", "failed")]), [{ member: "a", why: "plan" }, { member: "b", why: "login" }]);
  assert.deepEqual([stuckText([x("a", "limit")]), stuckText([])], [null, null]);
});
console.log(`\n${n} 통과`);
