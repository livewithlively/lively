// AI 계정 고르기 — 목록과 형편을 모으는 자리의 시험(#6745). 저장소와 로그인 확인은 가짜로 두고, 무엇을 물었는지도 본다.
import assert from "node:assert/strict";
import { accountId, LOGIN_RETRY_MS, WORKSPACE_KEY, type Account, type Asker } from "./choose.js";
import { createPicker, type AccountPicker, type OldChoice, type PickAsk } from "./pick.js";
import type { AccountRow, AssignedRow } from "./store.js";

let n = 0;
const t = async (name: string, fn: () => Promise<void>): Promise<void> => { try { await fn(); n++; console.log(`ok  ${name}`); } catch (e) { console.error(`FAIL ${name}\n${(e as Error).message}`); process.exitCode = 1; } };

const NOW = Date.UTC(2026, 11, 23, 3);
const login = (id: string, provider: Account["provider"] = "anthropic"): Account => ({ kind: "login", provider, id });
const KEY: Account = { kind: "key", provider: "anthropic", id: WORKSPACE_KEY };
const row = (a: Account, o: Partial<AccountRow> = {}): AccountRow => ({ ...a, owner: null, name: null, mineSort: null, workspaceSort: null, sharedRef: null, sharedBy: null, sharedAt: null, ...o });
const given = (a: Account, owner: string, ref: string | null = null, agentKey = "liv"): AssignedRow => ({ ...a, agentKey, owner, ref, at: "2026-12-22T00:00:00.000Z" });

interface World {
  rows: AccountRow[]; assigned: AssignedRow[]; old: OldChoice | null; keys: Record<string, boolean>; active: Set<string>; seats: Set<string>;
  key: { has: boolean; since: number | null }; daily: number | null;
  /** 로그인이 없는 id · 지금 로그인의 표지 · 실행이 남긴 막힘 · 읽다가 던질 것 · 로그인을 물은 차례. */
  out: Set<string>; refs: Record<string, string>; blocks: Record<string, { limitedUntil?: number; refusedAt?: number; plan?: true }>; boom: Set<string>; asked: string[];
}
function world(o: Partial<World> = {}): World & { p: AccountPicker } {
  const w: World = { rows: [], assigned: [], old: null, keys: {}, active: new Set(["me", "other", "boss"]), seats: new Set(), key: { has: true, since: null }, daily: null, out: new Set(), refs: {}, blocks: {}, boom: new Set(), asked: [], ...o };
  const p = createPicker({
    workspaceRows: async () => w.rows.filter((r) => r.workspaceSort !== null).sort((a, b) => a.workspaceSort! - b.workspaceSort!), ownedRows: async (m) => w.rows.filter((r) => r.owner === m),
    assignedRows: async (k) => w.assigned.filter((r) => r.agentKey === k), oldChoice: async () => w.old, keysSetting: async (k) => w.keys[k] ?? null, activeHuman: async (m) => w.active.has(m), seatOn: async (m) => w.seats.has(m),
    workspaceKey: async () => w.key, dailyLimitUntil: async () => w.daily,
    loggedIn: async (a) => { w.asked.push(accountId(a)); if (w.boom.has(a.id)) throw new Error("못 읽음"); return !w.out.has(a.id); },
    refOf: async (a) => { if (w.boom.has("ref:" + a.id)) throw new Error("못 읽음"); return w.refs[a.id] ?? null; },
    block: async (a) => ({ limitedUntil: w.blocks[accountId(a)]?.limitedUntil ?? null, refusedAt: w.blocks[accountId(a)]?.refusedAt ?? null, ...(w.blocks[accountId(a)]?.plan ? { plan: true } : {}) }), now: () => NOW,
  });
  return Object.assign(w, { p });
}
const me: Asker = { kind: "person", memberId: "me" }, none: Asker = { kind: "none" };
const q = (o: Partial<PickAsk> = {}): PickAsk => ({ asker: me, agentKey: "liv", provider: "anthropic", ...o });
const used = async (w: { p: AccountPicker }, o: Partial<PickAsk> = {}): Promise<string | null> => { const r = await w.p.pick(q(o)); return r.use ? `${r.use.why}:${r.use.account.kind === "key" ? "key" : r.use.account.id}` : null; };
const ids = (xs: readonly Account[]): string[] => xs.map((x) => `${x.provider === "openai" ? "gpt:" : ""}${x.kind === "key" ? "key" : x.id}`);
const teamList = async (w: { p: AccountPicker }): Promise<string[]> => ids((await w.p.pools(q({ asker: none }))).pools.workspace);

await t("1 ★ 아무것도 적지 않은 사람 — 중앙에 해 둔 Claude · ChatGPT 로그인이 그대로 그 사람의 계정이다(다시 로그인하지 않는다)", async () => {
  const w = world(); assert.deepEqual(ids((await w.p.pools(q())).pools.mine), ["me", "gpt:me"]);
  assert.equal(await used(w), "requester:me"); assert.equal(await used(w, { provider: "openai" }), "requester:me");
});
await t("2 차례를 정하면 그대로 · 정하지 않은 것은 뒤에 · 남의 계정은 들지 않는다", async () => {
  const w = world({ rows: [row(login("me"), { owner: "me", mineSort: 1 }), row(login("own-b"), { owner: "me", mineSort: 0 }), row(login("own-c"), { owner: "me" }), row(login("own-x"), { owner: "other", mineSort: 0 })] });
  assert.deepEqual(ids((await w.p.pools(q())).pools.mine), ["own-b", "me", "own-c", "gpt:me"]);
});
await t("3 ★ 활동하지 않는 구성원 — 그 사람의 계정 · 할당 · 승격 · 예전 지정이 모두 빠진다. 주인이 없는 것은 남는다", async () => {
  const w = world({ active: new Set(["me"]), key: { has: false, since: null }, assigned: [given(login("gone"), "gone")], rows: [row(login("gone2"), { owner: "gone2", workspaceSort: 0 }), row(login("shared-1"), { workspaceSort: 1 })], old: { kind: "member", provider: "anthropic", memberId: "gone", ownSchedules: true } });
  const { pools } = await w.p.pools(q({ asker: none })); assert.deepEqual([pools.assigned.length, ids(pools.workspace)], [0, ["shared-1"]]);
  assert.deepEqual((await w.p.pools(q({ asker: { kind: "person", memberId: "gone" } }))).pools.mine, []);
});
await t("4 워크스페이스 API 키 — 차례를 안 정했으면 맨 뒤 · 정했으면 그 자리에 한 번만 · 등록하지 않았으면 없다", async () => {
  const team = row(login("boss"), { owner: "boss", workspaceSort: 1 });
  assert.deepEqual(await teamList(world({ rows: [team] })), ["boss", "key"]);
  assert.deepEqual(await teamList(world({ rows: [team, row(KEY, { workspaceSort: 0 })] })), ["key", "boss"]);
  assert.deepEqual(await teamList(world({ rows: [team], key: { has: false, since: null } })), ["boss"]);
});
await t("5 예전 지정 — 개인 계정은 주인이 만든 정기 업무에만 · 공용 시트는 할당처럼 · 시트가 꺼졌으면 빠진다", async () => {
  const w = world({ key: { has: false, since: null }, old: { kind: "member", provider: "anthropic", memberId: "other", ownSchedules: true } });
  assert.equal(await used(w, { asker: none, scheduleBy: "other" }), "assigned:other"); assert.equal(await used(w, { asker: none, scheduleBy: "me" }), null); assert.equal(await used(w, { asker: none }), null);
  const seat = world({ key: { has: false, since: null }, old: { kind: "service_seat", provider: "anthropic", memberId: "seat", ownSchedules: false }, seats: new Set(["seat"]) });
  assert.equal(await used(seat, { asker: none }), "assigned:seat"); seat.seats.clear(); assert.equal(await used(seat, { asker: none }), null);
});
await t("6 할당은 그 에이전트에만 · 새로 할당했으면 예전 지정보다 먼저다", async () => {
  const w = world({ key: { has: false, since: null }, assigned: [given(login("other"), "other")], old: { kind: "service_seat", provider: "anthropic", memberId: "seat", ownSchedules: false }, seats: new Set(["seat"]) });
  assert.equal(await used(w, { asker: none }), "assigned:other"); w.old = null; assert.equal(await used(w, { asker: none, agentKey: "raon" }), null); assert.equal(await used(w, { asker: none, agentKey: null }), null);
});
await t("7 ★ 할당 · 승격한 뒤 다른 계정으로 바꿔 로그인했으면 쓰지 않는다 · 표지를 못 읽으면 확인하지 못한 것이다 · 표지를 안 남긴 것은 묻지 않는다", async () => {
  const w = world({ key: { has: false, since: null }, assigned: [given(login("other"), "other", "r1")], refs: { other: "r1" } });
  assert.equal(await used(w, { asker: none }), "assigned:other");
  w.refs["other"] = "r2"; const moved = await w.p.pick(q({ asker: none })); assert.equal(moved.refusal!.code, "login_required"); assert.deepEqual(moved.expired, [{ member: "other", why: "login" }], "다시 로그인하거나 할당할 사람"); assert.doesNotMatch(JSON.stringify(moved.refusal), /other/);
  delete w.refs["other"]; assert.equal((await w.p.pick(q({ asker: none }))).refusal!.code, "unknown"); w.boom.add("ref:other"); assert.equal((await w.p.pick(q({ asker: none }))).refusal!.code, "unknown");
  w.assigned = [given(login("other"), "other")]; assert.equal(await used(w, { asker: none }), "assigned:other");
  //  구독이 막힌 계정의 주인도 고칠 사람이다(#6830).
  w.blocks[accountId(login("other"))] = { refusedAt: NOW, plan: true }; assert.deepEqual((await w.p.pick(q({ asker: none }))).expired, [{ member: "other", why: "plan" }]); w.blocks = {};
  //  주인 본인의 요청에는 할당이 아니라 자기 계정으로 쓴다 — 표지와 상관없다.
  w.assigned = [given(login("me"), "me", "old")]; w.refs["me"] = "new"; assert.equal(await used(w), "requester:me");
});
await t("8 API 키 — 실패한 뒤에 바꾼 키는 다시 쓴다 · 하루 한도는 키에만 걸리고 더 늦은 때를 말한다 · 끄면 쓰지 않는다", async () => {
  const w = world({ blocks: { [accountId(KEY)]: { refusedAt: NOW - 1000 } } }), a = { asker: none };
  assert.equal(await used(w, a), null); w.key.since = NOW - 1000; assert.equal(await used(w, a), null, "같은 때면 바꾼 것이 아니다"); w.key.since = NOW - 999; assert.equal(await used(w, a), "workspace:key");
  w.blocks = { [accountId(KEY)]: { limitedUntil: NOW + 10 } }; w.daily = NOW + 5000; assert.equal((await w.p.pick(q(a))).refusal!.until, NOW + 5000); w.daily = NOW + 5; assert.equal((await w.p.pick(q(a))).refusal!.until, NOW + 10);
  assert.equal(await used(w), "requester:me", "키의 한도가 구독을 막았다"); w.blocks = {}; w.daily = null; w.keys["liv"] = false; assert.equal(await used(w, a), null); assert.equal(await used(w, { ...a, agentKey: "raon" }), "workspace:key");
});
await t("8b ★ API 키의 기본값 — 구독을 지정해 둔 에이전트는 관리자가 켜기 전까지 키로 넘어가지 않는다 · 지정한 적이 없으면 지금처럼 쓴다 · 관리자가 정했으면 그대로다", async () => {
  const olds: OldChoice[] = [{ kind: "shared" }, { kind: "member", provider: "anthropic", memberId: "other", ownSchedules: true }, { kind: "service_seat", provider: "anthropic", memberId: "seat", ownSchedules: false }];
  for (const old of olds) {
    const w = world({ old }), a: Partial<PickAsk> = { asker: none }; assert.equal(await used(w, a), null, old.kind); assert.equal((await w.p.pools(q(a))).keys, false, old.kind);
    w.keys["liv"] = true; assert.equal(await used(w, a), "workspace:key", old.kind);
  }
  const w = world(); assert.equal(await used(w, { asker: none }), "workspace:key"); w.keys["liv"] = false; assert.equal(await used(w, { asker: none }), null);
  assert.equal(await used(world({ old: { kind: "shared" }, rows: [row(login("boss"), { owner: "boss", workspaceSort: 0 })] }), { asker: none }), "workspace:boss", "공용 구독은 워크스페이스 계정이 대신한다");
});
await t("9 로그인 확인이 실패해도 던지지 않고 다음 계정으로 간다 · 차례가 온 계정만 묻는다", async () => {
  const w = world({ assigned: [given(login("other"), "other")], boom: new Set(["me"]) });
  assert.equal(await used(w), "assigned:other"); assert.deepEqual(w.asked, ["login:anthropic:me", "login:anthropic:other"]);
  w.asked.length = 0; w.boom.clear(); await used(w); assert.deepEqual(w.asked, ["login:anthropic:me"]);
});
await t("10 기록 — 고른 계정과 까닭, 앞에서 넘긴 계정과 까닭을 남긴다. 사람의 이름은 싣지 않는다", async () => {
  const w = world({ assigned: [given(login("other"), "other")], blocks: { [accountId(login("me"))]: { limitedUntil: NOW + 7000 }, [accountId(login("other"))]: { refusedAt: NOW - LOGIN_RETRY_MS + 1 } } });
  assert.deepEqual((await w.p.pick(q())).note, { account: KEY, why: "workspace", passed: [{ account: login("me"), why: "requester", code: "limit", until: NOW + 7000 }, { account: login("other"), why: "assigned", code: "login", until: null }] });
  const no = await w.p.pick(q({ tried: [accountId(KEY)] })); assert.equal(no.use, null); assert.equal(no.note, null); assert.ok(no.refusal);
});
await t("11 도는 동안 — 할당 · 승격이 거둬졌거나 주인이 나갔거나 키를 껐으면 자격이 없다. 한도와 로그인은 보지 않는다", async () => {
  const w = world({ assigned: [given(login("other"), "other")], rows: [row(login("boss"), { owner: "boss", workspaceSort: 0 })], blocks: { [accountId(login("other"))]: { limitedUntil: NOW + 1 } }, out: new Set(["boss"]) });
  const ok = (a: Account, o: Partial<PickAsk> = {}): Promise<boolean> => w.p.entitled(a, q({ asker: none, ...o }));
  assert.deepEqual([await ok(login("other")), await ok(login("boss")), await ok(KEY), await ok(login("me"), { asker: me }), await ok(login("me"))], [true, true, true, true, false]);
  assert.deepEqual(w.asked, []);
  w.assigned = []; w.rows = []; w.keys["liv"] = false; w.active.delete("me"); assert.deepEqual([await ok(login("other")), await ok(login("boss")), await ok(KEY), await ok(login("me"), { asker: me })], [false, false, false, false]);
});
await t("12 ★ 토큰을 주기 직전 — 할당 · 승격한 뒤 주인이 다른 계정으로 바꿔 로그인했으면 주지 않는다. 본인의 일이면 바꿔도 준다. 확인하지 못하면 던진다", async () => {
  const w = world({ assigned: [given(login("other"), "other", "r-1")], rows: [row(login("boss"), { owner: "boss", workspaceSort: 0, sharedRef: "b-1" })], refs: { other: "r-1", boss: "b-2", me: "m-9" } });
  const ok = (a: Account, o: Partial<PickAsk> = {}): Promise<boolean> => w.p.lendable(a, q({ asker: none, ...o }));
  assert.deepEqual([await ok(login("other")), await ok(login("boss")), await ok(login("me"), { asker: me }), await ok(login("stranger")), await ok(KEY)], [true, false, true, false, true]);
  assert.equal(await w.p.entitled(login("boss"), q({ asker: none })), true, "이미 준 토큰으로 도는 일은 끝까지 둔다"); delete w.refs.other; await assert.rejects(ok(login("other")), /확인하지 못했/);
});
console.log(`\n${n} 통과`);
