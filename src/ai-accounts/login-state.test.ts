// #6999 — 세션이 쓰는 ChatGPT 로그인의 상태. 코덱스에 묻는 일 · 시계 · 컴퓨터 목록이 가짜다.
//  이게 틀리면: 격리 실행에서 로그인하라고 시켜 중앙의 로그인을 덮는다 · 로그인을 마쳤는데 «끊겼습니다» 라고 한다 · 화면이 물을 때마다 코덱스를 새로 띄운다 ·
//  다른 사람이나 다른 워크스페이스의 상태를 보인다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { LivelyUser } from "../context.js";
import type { AiLoginAlive } from "../terminal/codex-login-probe.js";
import { askInSeat, createLoginState, sessionLogin, type AskSeat, type SessionLoginDeps } from "./login-state.js";

const who = (userId: string): LivelyUser => ({ userId, email: "", scopes: [], projects: [] }) as unknown as LivelyUser;
const [me, other] = [who("me"), who("other")];
const guest = (lent?: Record<string, string>, caps = ["lendLogin"]) => ({ owner_member: "me", agent_caps: caps, guest: { device: "d", os: "darwin", state: "ready", reason: null, at: new Date().toISOString(), ...(lent ? { lent } : {}) } }) as never;
const pc = { owner_member: "me", agent_caps: ["lendLogin"], guest: null } as never;

function desk(nodes: Record<string, unknown> = {}, logins: Record<string, Record<string, boolean>> = {}) {
  const asked: Array<[string, string | null]> = [];
  const d: SessionLoginDeps = { node: async (id) => nodes[id] as never, logins: async (id) => logins[id], central: async (u, s) => { asked.push([u.userId, s]); return "dead"; } };
  return { d, asked };
}

test("S1 코덱스가 아닌 세션은 살피지 않는다", async () => {
  const w = desk();
  for (const harness of ["claude", "shell", "antigravity", ""]) assert.deepEqual(await sessionLogin({ id: "s", harness, node: null }, me, w.d), { ai: null });
  assert.deepEqual(w.asked, []);
});
test("S2 중앙 세션은 중앙의 로그인을 묻는다 — 떠 있는 그 세션의 자리에서", async () => {
  const w = desk();
  assert.deepEqual(await sessionLogin({ id: "s1", harness: "codex", node: null }, me, w.d), { ai: "codex", state: "dead", seat: "central" });
  assert.deepEqual(w.asked, [["me", "s1"]]);
});
test("S3 격리 실행이 중앙의 로그인을 빌려 쓰면(아직 모를 때도) 중앙의 로그인이다 — 그 세션은 중앙에 떠 있지 않다", async () => {
  for (const lent of [{ codex: "lent" }, { codex: "none" }, { claude: "own" }, undefined] as Array<Record<string, string> | undefined>) {
    const w = desk({ g: guest(lent) });
    assert.deepEqual(await sessionLogin({ id: "s", harness: "codex", node: "g" }, me, w.d), { ai: "codex", state: "dead", seat: "central" }, JSON.stringify(lent));
    assert.deepEqual(w.asked, [["me", null]]);
  }
});
test("S4 거기에 따로 로그인한 컴퓨터는 거기에 로그인해야 한다 — 파일이 없다는 것만 알고, 있으면 살아 있는지 모른다고 한다", async () => {
  const w = desk({ own: guest({ codex: "own" }), old: guest(undefined, []), pc, theirs: { owner_member: "boss", agent_caps: [], guest: null } }, { own: { codex: true }, pc: { codex: false }, theirs: { codex: false } });
  const ask = async (node: string) => sessionLogin({ id: "s", harness: "codex", node }, me, w.d);
  assert.deepEqual(await ask("own"), { ai: "codex", state: "unknown", seat: "device", node: "own" });
  assert.deepEqual(await ask("old"), { ai: "codex", state: "unknown", seat: "device", node: "old" }, "중앙의 것을 빌려 쓸 수 없는 옛 판");
  assert.deepEqual(await ask("pc"), { ai: "codex", state: "none", seat: "device", node: "pc" });
  assert.equal((await ask("theirs")).state, "unknown", "남의 컴퓨터가 알려 온 것은 그 주인의 로그인이다");
  assert.equal((await ask("gone")).state, "unknown", "없어진 컴퓨터");
  assert.deepEqual(w.asked, [], "중앙의 로그인으로 답하지 않는다");
});

function clock(waitMs = 15) {
  const w = { now: 1_000, ws: "t1", runs: [] as Array<{ who: string; done: (s: AiLoginAlive) => void; fail: (e: Error) => void }> };
  const s = createLoginState({ workspace: () => w.ws, now: () => w.now, ask: (u) => new Promise((done, reject) => { w.runs.push({ who: u.userId, done, fail: reject }); }) }, { waitMs, keepMs: 20_000, unknownMs: 5_000 });
  return { w, s };
}
const tick = (): Promise<void> => new Promise((r) => { setImmediate(r); });

test("S5 오래 걸리면 «확인 중» 으로 답하고, 다시 물으면 같은 확인을 이어서 기다린다", async () => {
  const { w, s } = clock();
  assert.equal(await s.central(me, null), "checking");
  const again = s.central(me, null);
  w.runs[0]!.done("dead");
  assert.equal(await again, "dead");
  assert.equal(await s.central(me, null), "dead", "확인이 끝난 뒤에 물어도 그 답을 받는다");
  assert.equal(w.runs.length, 1, "코덱스는 한 번만 띄운다");
});
test("S6 확인하다 오류가 나면 모른다고 한다", async () => {
  const { w, s } = clock();
  const p = s.central(me, null);
  w.runs[0]!.fail(new Error("자리를 만들지 못했다"));
  assert.equal(await p, "unknown");
});
test("S7 답은 잠깐만 남긴다 — 모른다는 답은 더 짧게", async () => {
  for (const [state, keep] of [["dead", 20_000], ["alive", 20_000], ["none", 20_000], ["unknown", 5_000]] as const) {
    const { w, s } = clock();
    const p = s.central(me, null); w.runs[0]!.done(state); await p; await tick();
    w.now += keep - 1; assert.equal(await s.central(me, null), state);
    assert.equal(w.runs.length, 1, `${state} — 아직은 남은 답을 쓴다`);
    w.now += 1; void s.central(me, null);
    assert.equal(w.runs.length, 2, `${state} — 다시 묻는다`);
  }
});
test("S8 로그인하거나 로그아웃하면 앞의 답도, 그때 돌던 확인의 답도 쓰지 않는다", async () => {
  const { w, s } = clock();
  const before = s.central(me, null); s.forget("me");
  const after = s.central(me, null);
  assert.equal(w.runs.length, 2);
  w.runs[1]!.done("alive"); assert.equal(await after, "alive");
  w.runs[0]!.done("dead"); await before; await tick();
  assert.equal(await s.central(me, null), "alive", "늦게 온 앞의 답이 덮지 않는다");
  const src = readFileSync(new URL("../../src/org/credentials/headless-choice.ts", import.meta.url), "utf8");
  for (const fn of ["centralLoginDone", "centralLoggedOut"]) assert.match(src, new RegExp(`export async function ${fn}\\([\\s\\S]*?await forgetLoginState\\(memberId\\);[\\s\\S]*?\\n}`), `[배선] ${fn} 이 앞의 답을 버린다`);
});
test("S9 사람과 워크스페이스가 다르면 답을 섞지 않는다", async () => {
  const { w, s } = clock();
  const [a, b] = [s.central(me, null), s.central(other, null)]; w.ws = "t2"; const c = s.central(me, null);
  assert.deepEqual(w.runs.map((r) => r.who), ["me", "other", "me"]);
  w.runs[0]!.done("dead"); w.runs[1]!.done("alive"); w.runs[2]!.done("none");
  assert.deepEqual(await Promise.all([a, b, c]), ["dead", "alive", "none"]);
});
function seats(o: { here?: () => Promise<string | null>; at?: (seat: string) => Promise<string> } = {}) {
  const log: string[] = [], names: string[] = [];
  const nameOf = (seat: string): string => { if (!names.includes(seat)) names.push(seat); return `자리${names.indexOf(seat) + 1}`; };
  const d: AskSeat = {
    inSession: async (id) => { log.push(`세션 ${id}`); return o.here ? o.here() : null; },
    atSeat: async (seat) => { log.push(`${nameOf(seat)} 띄움`); const r = await (o.at ? o.at(seat) : Promise.resolve("답")); log.push(`${nameOf(seat)} 답`); return r; },
    drop: async (seat) => { log.push(`${nameOf(seat)} 치움`); },
  };
  return { d, log };
}
test("S11 떠 있는 세션에서 물었으면 자리를 만들지 않는다. 그 세션에서 묻지 못하면 자리를 만들고 쓴 다음 치운다", async () => {
  const a = seats({ here: async () => "여기서" }); assert.equal(await askInSeat(a.d, "s1", 1000), "여기서"); assert.deepEqual(a.log, ["세션 s1"]);
  for (const here of [async () => null, async () => { throw new Error("꺼졌다"); }]) { const b = seats({ here }); assert.equal(await askInSeat(b.d, "s1", 1000), "답"); assert.deepEqual(b.log, ["세션 s1", "자리1 띄움", "자리1 답", "자리1 치움"]); }
  const c = seats(); assert.equal(await askInSeat(c.d, null, 1000), "답"); assert.deepEqual(c.log, ["자리1 띄움", "자리1 답", "자리1 치움"]);
  const e = seats({ at: async () => { throw new Error("못 띄웠다"); } }); await assert.rejects(askInSeat(e.d, null, 1000)); assert.deepEqual(e.log, ["자리1 띄움", "자리1 치움"], "묻지 못해도 치운다");
});
test("S12 겹친 확인은 서로의 자리를 치우지 않는다 — 다시 로그인하면 앞의 확인이 도는 중에 새 확인을 시작한다", async () => {
  const open: Array<(v: string) => void> = [], w = seats({ at: () => new Promise((r) => { open.push(r); }) });
  const a = askInSeat(w.d, null, 1000), b = askInSeat(w.d, null, 1000); await tick();
  open[0]!("앞"); assert.equal(await a, "앞"); assert.deepEqual(w.log, ["자리1 띄움", "자리2 띄움", "자리1 답", "자리1 치움"]);
  open[1]!("뒤"); assert.equal(await b, "뒤"); assert.equal(w.log.at(-1), "자리2 치움");
});
test("S13 정한 시간이 지나면 모른다고 하고 — 그 뒤에 자리를 새로 만들지 않는다. 뜨는 중이던 자리는 뜬 다음에 치운다", async () => {
  let later = (_: string | null): void => undefined; const a = seats({ here: () => new Promise((r) => { later = r; }) });
  assert.equal(await askInSeat(a.d, "s1", 10), null); later(null); await tick(); assert.deepEqual(a.log, ["세션 s1"]);
  let up = (_: string): void => undefined; const b = seats({ at: () => new Promise((r) => { up = r; }) });
  assert.equal(await askInSeat(b.d, null, 10), null); assert.deepEqual(b.log, ["자리1 띄움"], "뜨기 전에 치우면 치울 것을 찾지 못해 남는다"); up("늦은 답"); await tick(); await tick(); assert.deepEqual(b.log, ["자리1 띄움", "자리1 답", "자리1 치움"]);
});
test("S10 [배선] 세션을 시작한 본인에게만 답한다 · 세션이 도는 컴퓨터를 넘긴다", () => {
  const src = readFileSync(new URL("../../src/terminal/routes.ts", import.meta.url), "utf8");
  const body = /app\.post\("\/api\/ui\/terminal\/sessions\/:id\/ai-login", auth,[\s\S]*?\n  \}\)\);/.exec(src)?.[0] ?? "";
  assert.ok(body.indexOf("st.owner !== idOf(userOf(req))") > 0 && body.indexOf("st.owner !== idOf(userOf(req))") < body.indexOf("sessionLogin("), "묻기 전에 주인인지 본다");
  assert.match(body, /node: relayNodeId\(st\.node_id, isSelfNode\) \|\| null/);
});
