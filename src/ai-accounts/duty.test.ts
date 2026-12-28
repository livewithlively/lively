// 정리 업무의 계정 고르기(#6830) — 차례와 건너뛰는 까닭. 틀렸을 때 나쁜 두 방향: 한도가 찬 계정으로 계속 내는 것 · 쓰라고 한 적 없는 계정의 한도를 쓰는 것.
import test from "node:test";
import assert from "node:assert/strict";
import { LOGIN_RETRY_MS, type Account, type Assigned, type Listed } from "./choose.js";
import { dutyStillOpen, dutyStop, dutyTurn, pickDuty, REFUSED_HOLD_MS, type DutyAsk, type DutyDeps, type LoginSource } from "./duty.js";

const NOW = Date.UTC(2026, 11, 24, 6), H = 3_600_000;
const acct = (id: string, provider: Account["provider"] = "anthropic"): Account => ({ kind: "login", provider, id });
const team = (id: string, o: Partial<Listed> = {}): Listed => ({ ...acct(id), owner: id, ...o });
interface World {
  src: Record<string, LoginSource | null>; /** 중앙 로그인을 쓰지 않기로 한 곳에 남아 있는, 그보다 먼저 따로 연결해 둔 것. */ old: string[]; blocks: Record<string, { limitedUntil?: number; refusedAt?: number; plan?: boolean; again?: boolean }>; refs: Record<string, string | null>;
  ready: Record<string, "yes" | "later" | "login">; assigned: Assigned[]; workspace: Listed[]; pref: { default: "claude" | "codex" | null; fallback: boolean }; inactive: string[]; boom: string[];
  /** 로그인을 물은 계정 · 할당을 물은 에이전트. */
  looked: string[]; askedFor: Array<string | null>;
}
function world(o: Partial<World> = {}): World & { d: DutyDeps } {
  const w: World = { src: {}, old: [], blocks: {}, refs: {}, ready: {}, assigned: [], workspace: [], pref: { default: null, fallback: true }, inactive: [], boom: [], looked: [], askedFor: [], ...o };
  const of = (a: Account): string => (a.provider === "openai" ? "gpt:" : "") + a.id;
  return Object.assign(w, { d: {
    active: async (m: string) => !w.inactive.includes(m), pref: async () => w.pref, pools: async (k: string | null) => { w.askedFor.push(k); return { assigned: w.assigned, workspace: w.workspace }; },
    block: async (a: Account) => ({ limitedUntil: w.blocks[of(a)]?.limitedUntil ?? null, refusedAt: w.blocks[of(a)]?.refusedAt ?? null, ...(w.blocks[of(a)]?.plan ? { plan: true } : {}), again: w.blocks[of(a)]?.again ?? false }),
    source: async (a: Account, own: boolean) => { w.looked.push(of(a)); if (w.boom.includes(of(a))) throw new Error("못 읽음"); return w.src[of(a)] ?? (own && w.old.includes(of(a)) ? "stored" : null); },
    refOf: async (a: Account) => w.refs[of(a)] ?? null, ready: async (a: Account, src: LoginSource) => { assert.ok(src); return w.ready[of(a)] ?? "yes"; }, now: () => NOW,
  } satisfies DutyDeps });
}
const ask = (o: Partial<DutyAsk> = {}): DutyAsk => ({ runner: "won", agentKey: "knowledge-keeper", harness: null, ...o });
const run = async (w: { d: DutyDeps }, o: Partial<DutyAsk> = {}): Promise<string> => {
  const r = await pickDuty(w.d, ask(o));
  return [r.use ? `${r.use.harness}:${r.use.account.id}` : "-", ...r.passed.map((x) => `${x.account.provider === "openai" ? "gpt:" : ""}${x.account.id}=${x.code}`)].join(" ");
};
const BOTH = { won: "stored", "gpt:won": "stored" } as const, LIMIT = { limitedUntil: NOW + 40 * H }, OFF = { default: null, fallback: false } as const;

test("1 ★ 맡은 에이전트에 할당된 계정 → 워크스페이스 계정 → 돌리기로 정해 둔 사람의 로그인", async () => {
  const w = world({ src: { ...BOTH, kim: "stored", sang: "home" }, assigned: [{ account: team("kim") }], workspace: [team("sang")] }), got = [await run(w)];
  w.assigned = []; got.push(await run(w)); w.workspace = []; got.push(await run(w));
  assert.deepEqual(got, ["claude:kim", "claude:sang", "claude:won"]);
});
test("2 ★ 앞이 한도에 닿으면 다음으로 — 2026-12-24 의 증류는 정해 둔 사람의 둘이 막히자 멈췄다. 워크스페이스 계정에는 한도가 남아 있었다", async () => {
  const w = world({ src: { ...BOTH, kim: "stored", sang: "home" }, blocks: { kim: LIMIT }, assigned: [{ account: team("kim") }], workspace: [team("sang")] });
  assert.equal(await run(w), "claude:sang kim=limit"); w.blocks.sang = LIMIT; assert.equal(await run(w), "claude:won kim=limit sang=limit");
  w.blocks.won = LIMIT; assert.equal(await run(w), "codex:won kim=limit sang=limit won=limit"); w.blocks["gpt:won"] = LIMIT; assert.equal(await run(w), "- kim=limit sang=limit won=limit gpt:won=limit");
});
test("3 ★ 막힌 계정의 로그인은 보러 가지 않는다 — 보는 것만으로 그 사람의 자리가 켜질 수 있다", async () => {
  const w = world({ src: { ...BOTH, sang: "home" }, blocks: { sang: LIMIT, won: { refusedAt: NOW - 1000 } }, workspace: [team("sang")] });
  await run(w); assert.deepEqual(w.looked, ["gpt:won"]);
});
test("4 한도가 풀리는 때부터 다시 쓴다", async () => {
  assert.equal(await run(world({ src: BOTH, blocks: { won: { limitedUntil: NOW } } })), "claude:won");
  assert.equal(await run(world({ src: BOTH, blocks: { won: { limitedUntil: NOW + 1 } } })), "codex:won won=limit");
});
test("5 ★ API 키는 쓰지 않는다 · 정해 둔 사람이 나중에 더한 계정은 할당하거나 승격해야 쓴다", async () => {
  assert.equal(await run(world({ src: { "own-claude-1": "stored", workspace: "stored" }, workspace: [{ kind: "key", provider: "anthropic", id: "workspace" }] })), "- won=none gpt:won=none");
});
test("6 업무가 AI 를 정했으면 그 회사의 계정만 — 넘어가기를 껐어도 그 AI 는 쓴다", async () => {
  const w = world({ src: { ...BOTH, sang: "stored", "gpt:sang": "stored" }, workspace: [team("sang"), team("sang", acct("sang", "openai"))] });
  assert.equal(await run(w, { harness: "codex" }), "codex:sang"); w.blocks["gpt:sang"] = LIMIT; assert.equal(await run(w, { harness: "codex" }), "codex:won gpt:sang=limit");
  assert.equal(await run(world({ src: BOTH, pref: { default: "claude", fallback: false } }), { harness: "codex" }), "codex:won");
});
test("7 ★ 예비로 쓰는 정해 둔 사람의 로그인 — 기본 AI 부터. 다른 AI 로 넘어가기를 껐으면 하나만 쓴다(로그인한 것이 하나뿐이면 그것)", async () => {
  assert.equal(await run(world({ src: BOTH, pref: { default: "codex", fallback: true } })), "codex:won");
  assert.equal(await run(world({ src: BOTH, pref: OFF, blocks: { won: LIMIT } })), "- won=limit");
  assert.equal(await run(world({ src: { "gpt:won": "stored" }, pref: OFF })), "codex:won won=none");
});
test("7b ★ 넘어가기를 껐어도 승격해 둔 AI 는 워크스페이스 차례에 쓴다 · 승격한 것이 막혔다고 그 사람의 다른 AI 로 넘어가지 않는다", async () => {
  assert.equal(await run(world({ src: BOTH, pref: OFF, workspace: [team("won", acct("won", "openai"))] })), "codex:won");
  assert.equal(await run(world({ src: BOTH, pref: OFF, blocks: { won: LIMIT }, workspace: [team("won")] })), "- won=limit");
  assert.equal(await run(world({ src: { "gpt:won": "stored" }, pref: OFF, workspace: [team("won")] })), "codex:won won=none won=none", "로그인하지 않은 것은 센 것이 아니다");
});
test("8 ★ 정해 둔 사람이 활동하지 않거나 없으면 남의 계정으로도 돌지 않는다 — 판은 그 사람의 권한으로 읽고 쓴다. 나간 사람이면 도구가 모두 거절돼 한도만 쓴다", async () => {
  const w = world({ src: { ...BOTH, kim: "stored", sang: "stored" }, assigned: [{ account: team("kim") }], workspace: [team("sang")], inactive: ["won"] });
  assert.deepEqual([await run(w), await run(w, { runner: "" })], ["-", "-"]); assert.deepEqual([w.looked, w.askedFor], [[], []], "로그인도 보러 가지 않는다");
  assert.deepEqual(dutyTurn(await pickDuty(w.d, ask())), { do: "connect" }, "그 사람에게 연결을 부탁하는 종전 길로 간다");
});
test("8b 예전 방식의 지정은 이 업무에 허락한 것이 아니다", async () => {
  assert.equal(await run(world({ src: { kim: "stored" }, assigned: [{ account: team("kim"), only: { owner: "kim", ownSchedules: true } }] })), "- won=none gpt:won=none");
});
test("9 ★ 승격한 뒤 다른 계정으로 바꿔 로그인했으면 쓰지 않는다 · 표지를 읽지 못해도 쓰지 않는다", async () => {
  const w = world({ src: { sang: "stored" }, workspace: [team("sang", { ref: "a" })], refs: { sang: "b" } });
  assert.equal(await run(w), "- sang=changed won=none gpt:won=none");
  w.refs = {}; assert.match(await run(w), /sang=unknown/); w.refs = { sang: "a" }; assert.equal(await run(w), "claude:sang");
  assert.equal(await run(world({ src: BOTH, workspace: [team("won", { ref: "a" })], refs: { won: "b" } })), "claude:won won=changed", "정해 둔 사람 자신의 로그인이면 예비 자리에서는 쓴다");
});
test("9b ★ 중앙 로그인을 쓰지 않기로 한 곳 — 할당 · 승격한 계정을 그보다 먼저 따로 연결해 둔 다른 계정으로 바꿔 쓰지 않는다. 정해 둔 사람 자신의 것만 그렇게 물러난다", async () => {
  const w = world({ old: ["kim", "sang", "won"], assigned: [{ account: team("kim", { ref: "a" }) }], workspace: [team("sang"), team("won", { ref: "a" })], refs: { kim: "a", won: "a" } });
  assert.equal(await run(w), "claude:won kim=none sang=none won=none"); assert.deepEqual(await Promise.all(["kim", "sang", "won"].map((id) => dutyStillOpen(w.d, ask(), acct(id)))), ["login", "login", "stored"]);
});
test("10 ★ 거절된 로그인은 10분 뒤 한 번 더 해 보고, 또 거절되면 여섯 시간 쉰다 — 30분마다 도는 업무가 죽은 로그인만 되풀이하지 않고 다음 계정으로 넘어간다", async () => {
  for (const src of ["home", "stored"] as const) {
    const at = (ago: number, again: boolean) => world({ src: { won: src, "gpt:won": "stored" }, blocks: { won: { refusedAt: NOW - ago, again } } });
    assert.deepEqual([await run(at(LOGIN_RETRY_MS - 1, false)), await run(at(LOGIN_RETRY_MS, false))], ["codex:won won=login", "claude:won"], src);
    assert.deepEqual([await run(at(LOGIN_RETRY_MS, true)), await run(at(REFUSED_HOLD_MS - 1, true)), await run(at(REFUSED_HOLD_MS, true))], ["codex:won won=login", "codex:won won=login", "claude:won"], src);
    const w = at(LOGIN_RETRY_MS, true); await run(w); assert.deepEqual(w.looked, ["gpt:won"], "쉬는 동안 그 사람의 자리를 켜지 않는다");
  }
});
test("11 ★ 끝까지 버틸 토큰을 줄 수 없으면 다음 계정 · 하나를 읽지 못해도 나머지를 본다", async () => {
  assert.equal(await run(world({ src: BOTH, ready: { won: "later" } })), "codex:won won=unknown");
  assert.equal(await run(world({ src: BOTH, ready: { won: "login" } })), "codex:won won=login");
  assert.equal(await run(world({ src: BOTH, boom: ["won"] })), "codex:won won=unknown");
});
test("12 같은 계정이 두 자리에 있으면 앞자리 하나로만 본다", async () => {
  assert.equal(await run(world({ src: BOTH, blocks: { won: LIMIT, "gpt:won": LIMIT }, workspace: [team("won")] })), "- won=limit gpt:won=limit");
});
test("13 멈춘 까닭 — 로그인한 것이 없으면 null · 기다리면 되는 것이 있으면 멈췄다고 하지 않는다 · 가장 먼저 풀리는 때", async () => {
  const stop = async (o: Partial<World>) => dutyStop((await pickDuty(world(o).d, ask())).passed);
  assert.equal(await stop({}), null);
  assert.deepEqual(await stop({ src: BOTH, blocks: { won: { limitedUntil: NOW + 2 * H }, "gpt:won": { limitedUntil: NOW + H } } }), { code: "limit_reached", message: "쓸 수 있는 AI 계정의 한도가 찼어요.", until: NOW + H, expired: [] });
  assert.equal((await stop({ src: BOTH, blocks: { won: LIMIT }, ready: { "gpt:won": "later" } }))?.code, "unknown");
  assert.deepEqual(await stop({ src: BOTH, ready: { won: "login", "gpt:won": "login" } }), { code: "login_required", message: "AI 계정의 로그인이 풀렸어요.", until: null, expired: [{ member: "won", why: "login" }] });
  assert.deepEqual((await stop({ src: { ...BOTH, sang: "stored" }, workspace: [team("sang")], ready: { sang: "login" }, blocks: { won: LIMIT, "gpt:won": LIMIT } }))?.expired, [{ member: "sang", why: "login" }], "한도와 로그인이 섞이면 로그인 주인도 안다");
});
test("13b ★ 구독이 막힌 계정 — 2026-12-28 의 증류는 목록의 첫 계정이 구독 때문에 거절되는데도 매번 그 계정으로만 냈다. 둘째 계정은 멀쩡했다", async () => {
  const PLAN = { refusedAt: NOW - 1, plan: true }, w = world({ src: { ...BOTH, kim: "stored", sang: "home" }, blocks: { kim: PLAN }, workspace: [team("kim"), team("sang")] });
  assert.equal(await run(w), "claude:sang kim=plan"); assert.ok(!w.looked.includes("kim"));
  //  쉬는 시간은 로그인이 풀린 것과 같다 — 10분 뒤 한 번 더, 또 거절되면 여섯 시간.
  const at = (ago: number, again: boolean) => run(world({ src: BOTH, blocks: { won: { refusedAt: NOW - ago, plan: true, again } } }));
  assert.deepEqual([await at(LOGIN_RETRY_MS - 1, false), await at(LOGIN_RETRY_MS, false), await at(REFUSED_HOLD_MS - 1, true), await at(REFUSED_HOLD_MS, true)], ["codex:won won=plan", "claude:won", "codex:won won=plan", "claude:won"]);
});
test("13c 멈춘 까닭에 구독이 있으면 그렇게 말하고, 주인마다 무엇을 고칠지 안다", async () => {
  const stop = async (o: Partial<World>) => dutyStop((await pickDuty(world(o).d, ask())).passed), PLAN = { refusedAt: NOW, plan: true };
  assert.deepEqual(await stop({ src: { won: "stored" }, blocks: { won: PLAN } }), { code: "login_required", message: "AI 계정의 구독을 쓸 수 없어요.", until: null, expired: [{ member: "won", why: "plan" }], plan: true });
  const both = await stop({ src: { won: "stored", sang: "stored" }, blocks: { won: PLAN }, workspace: [team("sang")], ready: { sang: "login" } });
  assert.deepEqual([both?.message, both?.expired, both?.plan], ["AI 계정의 로그인이 풀렸거나 구독을 쓸 수 없어요.", [{ member: "sang", why: "login" }, { member: "won", why: "plan" }], true]);
  const part = await stop({ src: BOTH, blocks: { won: PLAN, "gpt:won": LIMIT } }); assert.deepEqual([part?.code, part?.expired], ["limit_reached", [{ member: "won", why: "plan" }]]);
});
test("14 이번 차례에 할 일 — 위탁에 적을 계정과, 요약에 남길 출처(누구의 것인지는 적지 않는다)", async () => {
  const turn = async (o: Partial<World>) => dutyTurn(await pickDuty(world(o).d, ask()));
  assert.deepEqual(await turn({ src: { won: "stored" } }), { do: "run", account: "login:anthropic:won", harness: "claude", from: "runner" });
  assert.deepEqual(await turn({ src: { won: "stored" }, assigned: [{ account: team("won") }] }), { do: "run", account: "login:anthropic:won", harness: "claude", from: "assigned" });
  assert.deepEqual(await turn({ src: { "gpt:sang": "stored" }, workspace: [team("sang", acct("sang", "openai"))] }), { do: "run", account: "login:openai:sang", harness: "codex", from: "workspace" });
  assert.deepEqual(await turn({}), { do: "connect" }); assert.equal((await turn({ src: BOTH, blocks: { won: LIMIT, "gpt:won": LIMIT } })).do, "wait");
});
test("15 맡은 에이전트가 없으면 할당을 남의 이름으로 묻지 않는다", async () => {
  const w = world({ src: BOTH }); await run(w); await run(w, { agentKey: null }); assert.deepEqual(w.askedFor, ["knowledge-keeper", null]);
});
test("16 ★ 접수한 계정을 배정할 때도 쓸 수 있나 — 고를 때와 같은 목록으로 본다. 다르면 고르고 버리기를 되풀이하거나, 거둔 계정으로 돈다", async () => {
  const w = world({ src: { ...BOTH, kim: "stored", sang: "home", none: "stored" }, assigned: [{ account: team("kim", { ref: "a" }) }], workspace: [team("sang")], refs: { kim: "a" } }), open = (...ids: string[]) => Promise.all(ids.map((id) => dutyStillOpen(w.d, ask(), acct(id))));
  assert.deepEqual(await open("kim", "sang", "won", "none"), ["stored", "home", "stored", "login"]); assert.deepEqual([...new Set(w.askedFor)], ["knowledge-keeper"], "맡은 에이전트의 할당만 본다"); assert.deepEqual(w.looked, ["kim", "sang", "won"], "다른 계정의 로그인은 보러 가지 않는다");
  w.refs.kim = "b"; assert.deepEqual(await open("kim"), ["login"], "주인이 다른 계정으로 바꿔 로그인했다"); w.refs = {}; assert.deepEqual(await open("kim"), ["later"], "확인하지 못한 것을 거뒀다고 하지 않는다");
  w.src.kim = null; assert.deepEqual(await open("kim"), ["login"], "로그아웃했다 — 표지를 읽지 못한 것과 다르다"); w.boom = ["kim"]; await assert.rejects(open("kim"), /못 읽음/); w.boom = []; w.src.kim = "stored";
  w.workspace.push(team("kim")); assert.deepEqual(await open("kim"), ["stored"], "다른 자리로도 내놓았다");
  w.assigned = [{ account: team("kim"), only: { owner: "kim", ownSchedules: true } }]; w.workspace = []; assert.deepEqual(await open("kim", "sang", "won"), ["login", "login", "stored"]); w.inactive = ["won"]; assert.deepEqual(await open("won"), ["login"]);
});
