// 내 컴퓨터의 격리 실행에 중앙의 로그인을 빌려주기(#6745) — 시계 · 중앙의 파일 · 게스트가 가짜다.
//  이게 틀리면: 갱신한 뒤 새 토큰이 늦게 가 도는 세션이 «로그인하세요» 로 멈춘다 · 잠깐 못 읽었다고 로그인을 지운다 · 로그아웃했는데 내 컴퓨터에 남는다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { LentAi, LentState } from "../node/guest-login.js";
import { createGuestLogins, type GuestLoginDeps } from "./guest-login.js";
import type { Provider } from "./choose.js";

let n = 0;
const t = async (name: string, fn: () => Promise<void>): Promise<void> => { try { await fn(); n++; console.log(`ok  ${name}`); } catch (e) { console.error(`FAIL ${name}\n${(e as Error).stack}`); process.exitCode = 1; } };
const MIN = 60_000, H = 60 * MIN;
function world(o: { claude?: number | null; codex?: number | null } = {}) {
  const w = {
    now: 1_000_000_000, ws: "t1", online: true, own: new Set<LentAi>(), boom: false, hang: false, gate: null as Promise<void> | null, renewSec: 8, renews: 0,
    files: { anthropic: o.claude === null ? null : { v: 1, until: 0 }, openai: o.codex === null ? null : { v: 1, until: 0 } } as Record<Provider, { v: number; until: number } | null>,
    sent: [] as Array<[string, LentAi, string | null, number]>, kept: [] as Array<Partial<Record<LentAi, LentState>>>, reads: 0, asked: [] as Provider[], q: [] as Array<{ at: number; fn: () => Promise<void> }>,
  };
  if (w.files.anthropic) w.files.anthropic.until = w.now + (o.claude ?? 8 * H); if (w.files.openai) w.files.openai.until = w.now + (o.codex ?? 240 * H);
  //  실제 파일처럼 읽은 시각이 글에 섞인다(ChatGPT 의 last_refresh).
  const text = (p: Provider): { text: string; token: string; until: number } | null => { const f = w.files[p], token = `${p}-${f?.v}`; return f ? { text: p === "openai" ? JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: token, refresh_token: "" }, last_refresh: w.now }) : `${token}@${w.now}`, token, until: f.until } : null; };
  const d: GuestLoginDeps = {
    async file(_m, p, needMs) {
      w.reads++; w.asked.push(p); if (w.hang) return new Promise(() => { /* 답이 오지 않는다 */ }); if (w.boom) throw new Error("자리에 닿지 못했다");
      const f = w.files[p];
      if (f && f.until <= w.now + needMs) { w.renews++; await new Promise<void>((r) => { w.q.push({ at: w.now + w.renewSec * 1000, fn: async () => { f.v++; f.until = w.now + 8 * H; } }, { at: w.now + (w.renewSec + 4) * 1000, fn: async () => r() }); }); }   // 갱신은 8초, 도구가 끝나는 것은 그 4초 뒤
      return text(p);
    },
    async send(node, ai, file) { await w.gate; w.sent.push([node, ai, file, w.now]); return w.own.has(ai) ? "own" : file === null ? "none" : "lent"; },
    online: () => w.online, remember: async (_id, l) => { w.kept.push(l as never); }, workspace: () => w.ws, later: (fn, ms) => { w.q.push({ at: w.now + ms, fn }); }, now: () => w.now,
  };
  const flush = async (): Promise<void> => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  const pass = async (ms: number): Promise<void> => { const end = w.now + ms; for (;;) { w.q.sort((a, b) => a.at - b.at); const x = w.q[0]; if (!x || x.at > end) break; w.q.shift(); w.now = Math.max(w.now, x.at); void x.fn(); await flush(); } w.now = end; await flush(); };
  return Object.assign(w, { g: createGuestLogins(d), pass, flush, of: (ai: LentAi) => w.sent.filter((x) => x[1] === ai).map((x) => x[2] && (ai === "codex" ? (JSON.parse(x[2]) as { tokens: { access_token: string } }).tokens.access_token : x[2].replace(/@.*/, ""))) });
}

await t("1 ★ 붙으면 둘 다 준다. 그대로면 다시 보내지 않고, 끝나 갈 때까지 중앙을 자주 읽지 않는다", async () => {
  const w = world(); await w.g.attached("n1", "kim"); assert.deepEqual([w.of("claude"), w.of("codex")], [["anthropic-1"], ["openai-1"]]); assert.deepEqual(w.kept.at(-1), { claude: "lent", codex: "lent" });
  const r = w.reads; await w.pass(7 * H); assert.equal(w.sent.length, 2); assert.ok(w.reads - r <= 2, `${w.reads - r}번 읽었다`);
});
await t("1b ★ 하나가 끝나 가는 동안 다른 하나는 읽지도 보내지도 않는다 — 파일에 섞인 시각을 바뀐 것으로 보지 않는다", async () => {
  const w = world(); await w.g.attached("n1", "kim"); await w.pass(8 * H); assert.deepEqual([w.of("claude"), w.of("codex")], [["anthropic-1", "anthropic-2"], ["openai-1"]]); await w.g.changed("kim"); assert.equal(w.sent.length, 3); assert.equal(w.asked.filter((p) => p === "openai").length, 2);
});
await t("2 ★ 끝나 가면 중앙에서 갱신을 한 번 시키고, 도구가 끝나기를 기다리지 않고 새 토큰을 2초 안에 보낸다", async () => {
  const w = world({ codex: null }); await w.g.attached("n1", "kim"); const end = w.files.anthropic!.until; await w.pass(8 * H); assert.deepEqual(w.of("claude"), ["anthropic-1", "anthropic-2"]); assert.equal(w.renews, 1);
  const at = w.sent.at(-1)![3], renewed = w.files.anthropic!.until - 8 * H; assert.ok(at < end - 4 * MIN, "앞 토큰이 끝나기 전에 바꿨다"); assert.ok(at - renewed <= 2000, `갱신되고 ${at - renewed}ms 뒤에 보냈다`);
  await w.pass(8 * H); assert.deepEqual(w.of("claude").length, 3, "그다음에도 이어서 돌본다");
});
await t("3 ★ 그 사람의 중앙 세션이 먼저 갱신해도(5분 남았을 때) 곧바로 보낸다", async () => {
  const w = world({ codex: null }); await w.g.attached("n1", "kim"); await w.pass(8 * H - 5 * MIN); w.files.anthropic = { v: 7, until: w.now + 8 * H }; const at = w.now; await w.pass(3000); assert.deepEqual(w.of("claude"), ["anthropic-1", "anthropic-7"]); assert.ok(w.sent.at(-1)![3] - at <= 2000); assert.equal(w.renews, 0);
});
await t("4 ★ 잠깐 읽지 못했으면 있던 것을 지우지 않고 조금 뒤 다시 본다", async () => {
  const w = world({ codex: null }); w.boom = true; await w.g.attached("n1", "kim"); assert.deepEqual(w.sent, []); w.boom = false; await w.pass(MIN); assert.deepEqual(w.of("claude"), ["anthropic-1"]);
  w.boom = true; await w.g.changed("kim"); assert.equal(w.of("claude").length, 1);
});
await t("5 ★ 중앙에서 로그아웃하면 지우고, 다시 로그인하면 준다. 다른 사람 · 다른 워크스페이스의 일에는 움직이지 않는다", async () => {
  const w = world({ codex: null }); await w.g.attached("n1", "kim"); w.files.anthropic = null; w.ws = "t2"; await w.g.changed("kim"); w.ws = "t1"; await w.g.changed("lee"); assert.equal(w.of("claude").length, 1); await w.g.changed("kim"); assert.deepEqual(w.of("claude"), ["anthropic-1", null]); assert.equal(w.kept.at(-1)!.claude, "none");
  w.files.anthropic = { v: 3, until: w.now + 8 * H }; await w.g.changed("kim"); assert.equal(w.of("claude").at(-1), "anthropic-3"); assert.equal(w.kept.at(-1)!.claude, "lent");
});
await t("6 거기서 직접 로그인했으면 그대로 두고 돌보지 않는다", async () => { const w = world({ codex: null }); w.own.add("claude"); await w.g.attached("n1", "kim"); assert.equal(w.kept.at(-1)!.claude, "own"); const r = w.reads; await w.pass(9 * H); assert.equal(w.reads, r); assert.equal(w.renews, 0); });
await t("7 꺼지면 그만 본다 — 다시 붙으면 처음부터 준다", async () => { const w = world({ codex: null }); await w.g.attached("n1", "kim"); w.online = false; await w.pass(8 * H); const r = w.reads; await w.pass(8 * H); assert.equal(w.reads, r); w.online = true; w.files.anthropic = { v: 5, until: w.now + 8 * H }; await w.g.attached("n1", "kim"); assert.equal(w.of("claude").at(-1), "anthropic-5"); });
await t("8 ★ 세션을 만들기 직전 — 같은 것이라도 다시 두고(지워졌을 수 있다), 끝나 가면 갱신해 준다", async () => {
  const w = world({ claude: 2 * MIN, codex: null }); const p = w.g.beforeSession("n1", "kim"); await w.flush(); await w.pass(13_000); await p; assert.deepEqual(w.of("claude"), ["anthropic-2"]); await w.g.beforeSession("n1", "kim"); assert.deepEqual(w.of("claude"), ["anthropic-2", "anthropic-2"]);
});
await t("9 못 줘도 세션을 막지 않는다 · 받을 줄 모르는 게스트면 중앙을 읽지도 않는다", async () => { const w = world(); w.boom = true; await w.g.beforeSession("n1", "kim"); assert.deepEqual(w.sent, []); const old = world(); old.online = false; await old.g.beforeSession("n1", "kim"); assert.equal(old.reads, 0); });
await t("10 ★ ChatGPT 로그인은 코덱스가 제 것으로 여기지 않는 모양으로 준다(#6999) — 제 것으로 여기면 거기서 로그아웃하거나 다른 계정으로 로그인을 시작할 때 중앙의 로그인까지 OpenAI 에서 거둔다. 나머지 칸과 Claude 는 그대로다", async () => {
  const w = world(); await w.g.attached("n1", "kim"); const at = w.now, sent = (ai: LentAi): string => w.sent.find((x) => x[1] === ai)![2]!;
  assert.deepEqual(JSON.parse(sent("codex")), { auth_mode: "chatgptAuthTokens", tokens: { access_token: "openai-1", refresh_token: "" }, last_refresh: at }); assert.equal(sent("claude"), `anthropic-1@${at}`);
});
await t("11 ★ 다른 계정으로 로그인하려다 그만두면(도구가 빌려준 것을 지웠다) 다음 세션을 기다리지 않고 되돌린다(#6999) — 없어진 것만 읽고 보낸다. 되돌리지 못했으면 조금 뒤 다시 한다", async () => {
  const w = world(); await w.g.attached("n1", "kim"); const r = w.reads; await w.g.reported("n1", "kim", { claude: true, codex: true }); assert.equal(w.sent.length, 2);
  await w.g.reported("n1", "kim", { claude: true, codex: false }); assert.deepEqual([w.of("claude"), w.of("codex")], [["anthropic-1"], ["openai-1", "openai-1"]]); assert.equal(w.reads - r, 1);
  w.boom = true; await w.g.reported("n1", "kim", { codex: false }); assert.equal(w.of("codex").length, 2); w.boom = false; await w.pass(MIN); assert.equal(w.of("codex").length, 3);
});
await t("12 ★ 되돌리지 않는 것 — 거기서 직접 로그인한 것 · 빌려준 적이 없는 것 · 남의 게스트 · 꺼진 게스트. 그 사람이 로그아웃한 것은 다음 세션에 다시 준다", async () => {
  const w = world({ claude: null }); w.own.add("codex"); await w.g.attached("n1", "kim"); const n1 = w.sent.length; await w.g.reported("n1", "kim", { claude: false, codex: false }); assert.equal(w.sent.length, n1);
  const x = world({ claude: null }); await x.g.reported("n1", "kim", { codex: false }); assert.equal(x.reads, 0); await x.g.attached("n1", "kim"); await x.g.reported("n1", "lee", { codex: false }); x.online = false; await x.g.reported("n1", "kim", { codex: false }); assert.deepEqual(x.of("codex"), ["openai-1"]); x.online = true;
  x.g.signedOut("n1", "codex"); await x.g.reported("n1", "kim", { codex: false }); assert.deepEqual(x.of("codex"), ["openai-1"]); await x.g.beforeSession("n1", "kim"); assert.deepEqual(x.of("codex"), ["openai-1", "openai-1"]); await x.g.reported("n1", "kim", { codex: false }); assert.equal(x.of("codex").length, 3);
});
const code = (rel: string): string => readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../..", rel), "utf8").replace(/^\s*\/\/.*$/gm, "");
await t("13 배선 — 게스트의 알림과, 화면에서 그만두거나 실패한 로그인이 되돌리기로 간다. 로그아웃은 보내기 전에 적는다", async () => {
  const reg = code("src/node/registry.ts"), said = reg.slice(reg.indexOf('m.t === "logins"')); assert.match(said.slice(0, said.indexOf("return;\n  }")), /c\.node\.guest && c\.caps\.has\("lendLogin"\)[\s\S]*\.reported\(c\.node\.id, c\.node\.owner_member, next\)/);
  const all = code("src/terminal/routes.ts"), at = all.indexOf('"/api/ui/me/ai-accounts/device"'), device = all.slice(at, all.indexOf("app.post(", at));
  const out = device.indexOf(".signedOut(node, ai)"), rpc = device.indexOf("await nodeRpc<{state"), back = device.indexOf(".reported(node, me, { [ai]: false })"); assert.ok(out > 0 && rpc > out && back > rpc, JSON.stringify({ out, rpc, back }));
});
await t("14 ★ 중앙에서 다시 로그인하자마자 세션을 열면, 새 로그인이 게스트에 간 다음에 연다(#6999) — 끊긴 로그인으로 켜면 코덱스가 곧바로 꺼진다", async () => {
  const w = world({ claude: null }); await w.g.attached("n1", "kim"); w.files.openai = { v: 2, until: w.now + 240 * H };
  let arrive = (): void => undefined; w.gate = new Promise((r) => { arrive = r; });
  const told = w.g.changed("kim"); let opened = false; const ready = w.g.beforeSession("n1", "kim").then(() => { opened = true; }); await w.flush(); assert.equal(opened, false, "로그인이 가기 전에 열었다");
  arrive(); await told; await ready; assert.equal(w.of("codex").at(-1), "openai-2");
});
await t("15 배선 — 새로 여는 길도, 꺼진 세션을 다시 여는 길도 로그인을 준 다음에 띄운다", async () => {
  const launch = code("src/terminal/session-launch.ts"), gate = launch.slice(launch.indexOf("export async function requireCreatableNode("), launch.indexOf("export async function prepareRemoteAppSession(")); assert.match(gate, /if \(await ensureGuestAwake\(n\)\) \{ await lendLogins\(n, harness\); return; \}/);
  const all = code("src/terminal/routes.ts"), restore = all.slice(all.indexOf('"/api/ui/terminal/sessions/:id/restore"')), gone = restore.indexOf('nodeRpc<boolean>(nodeId, "gone", { id })'), lend = restore.indexOf("await lendLogins(home, input.harness);"), create = restore.indexOf("relayNodeOp<SessionInfo>(nodeId, op,");
  assert.ok(gone > 0 && lend > gone && create > lend, JSON.stringify({ gone, lend, create }));
});

await t("새 격리에서 코덱스가 처음 연결될 때 중앙 확인 중 갱신된 로그인까지 전달한다", async () => {
  const w = world();
  await w.g.beforeSession("n", "kim", async () => {
    w.files.openai!.v++;
    return "alive";
  });
  assert.equal(w.of("codex").at(-1), "openai-2");
  await assert.rejects(w.g.beforeSession("n", "kim", async () => "dead"), /다시 로그인/);
  w.own.add("codex");
  let asked = false;
  await w.g.beforeSession("n", "kim", async () => { asked = true; return "dead"; });
  assert.equal(asked, false);
  w.own.clear();
  w.boom = true;
  await assert.rejects(w.g.beforeSession("n", "kim", async () => "alive"), /전달/);
});

await t("확인 중이면 완료까지 기다리고, 끝내 답이 없으면 첫 메시지를 보내지 않는다", async () => {
  const w = world();
  await assert.rejects(w.g.beforeSession("n", "kim", async () => "checking"), /확인/);
  await assert.rejects(w.g.beforeSession("n", "kim", async () => "unknown"), /확인/);
  let turns = 0;
  await w.g.beforeSession("n", "kim", async () => ++turns === 1 ? "checking" : "alive");
  assert.equal(turns, 2);
});

console.log(`\n${n} 통과`);
