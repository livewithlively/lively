// #6922 — 격리 실행에서 AI 작업이 도는 동안 앱을 끝내면: 창만 치우고 남아 있다가, 작업이 모두 끝나면 앱도 끝난다.
import test from "node:test";
import assert from "node:assert/strict";
import { createQuitter } from "./guest-quit.mjs";
import { STOP_ALL, stayBanner } from "./guest-bridge.mjs";
import { trayMenuModel } from "./tray-menu.mjs";

/** 앱을 끝내라는 말은 setImmediate 로 나간다. 컴퓨터가 바빠도 그것까지 끝난 다음에 본다. */
const tick = () => new Promise((r) => setTimeout(() => setImmediate(() => setImmediate(r)), 2));
/** 앱과 격리 실행을 흉내 낸다. on 이면 가상 머신이 켜져 있고 n 은 도는 작업 수다. log 에 앱이 한 일이 순서대로 쌓인다. */
function bench({ on = true, n = 0 } = {}) {
  const b = { on, n, starting: false, log: [], left: false, at: 0 };
  const guest = { running: () => b.on, busy: () => b.starting, sessions: () => b.n, quit: async ({ force }) => { await b.slow; if (b.breaks) throw Error("오류"); if (!force && b.n) return false; b.log.push(force && b.n ? "작업 멈춤" : "정리"); b.on = false; return true; } };
  //  앱을 끝내라는 말(app.quit)은 before 를 다시 거친다. 막지 않으면 앱이 끝난다.
  b.press = () => { if (b.q.before()) { b.left = true; b.log.push("앱 끝"); } };
  b.q = createQuitter({ guest: () => (b.none ? null : guest), clear: () => b.log.push("창 치움"), tell: (k) => b.log.push(`알림 ${k}`), restore: () => b.log.push("돌아옴"), quit: b.press, now: () => b.at });
  return b;
}

test("도는 작업이 없으면 정리하고 바로 끝난다 · 가상 머신이 꺼져 있거나 격리 실행이 없는 컴퓨터는 묻지도 않는다", async () => {
  const a = bench(); a.press(); assert.equal(a.left, false, "정리하기 전에 끝난다"); await tick(); assert.deepEqual(a.log, ["정리", "앱 끝"]);
  for (const set of [(b) => { b.on = false; }, (b) => { b.none = true; }]) { const b = bench({ n: 3 }); set(b); b.press(); assert.deepEqual(b.log, ["앱 끝"]); }
});
test("★ 작업이 돌고 있으면 앱을 끝내지 않고 창만 치운 채 남아 몇 개인지 알린다 · 모두 끝나 가상 머신이 꺼지면 앱도 끝난다", async () => {
  const b = bench({ n: 2 }); b.press(); await tick(); assert.deepEqual(b.log, ["창 치움", "알림 2"]); assert.equal(b.q.staying(), true); assert.equal(b.on, true, "작업을 끊었다");
  b.n = 1; b.q.changed(); await tick(); assert.equal(b.left, false, "작업이 남았는데 끝난다"); b.n = 0; b.q.changed(); await tick(); assert.equal(b.left, false, "가상 머신이 아직 켜져 있다");
  b.on = false; b.q.changed(); b.q.changed(); await tick(); assert.deepEqual(b.log.slice(2), ["정리", "앱 끝"], "서버에 앱이 끝났다고 알리고 한 번만 끝난다");
});
test("남아 있는 동안 가상 머신이 오류로 꺼져 다시 켜는 중이면 끝난 것이 아니다", async () => {
  const b = bench({ n: 2 }); b.press(); await tick(); b.on = false; b.q.changed(); b.starting = true;   // 꺼졌다고 알린 바로 다음 줄에서 다시 켠다(guest.mjs fell)
  await tick(); assert.equal(b.left, false); b.starting = false; b.on = true; b.q.changed(); await tick(); assert.equal(b.left, false);
});
test("★ 창을 다시 열면 평소로 돌아온다 · 그 뒤에는 작업이 끝나도 앱을 끝내지 않는다 · 다시 종료하면 다시 남는다", async () => {
  const b = bench({ n: 1 }); b.q.back(); assert.deepEqual(b.log, [], "남아 있지 않은데 돌아왔다고 한다"); b.press(); await tick(); b.log.length = 0; b.q.back(); b.q.back(); assert.deepEqual(b.log, ["돌아옴"]); assert.equal(b.q.staying(), false);
  b.on = false; b.q.changed(); await tick(); assert.equal(b.left, false, "쓰고 있는 앱이 저절로 꺼진다"); b.on = true; b.press(); await tick(); assert.deepEqual(b.log, ["돌아옴", "창 치움", "알림 1"]);
});
test("★ 작업까지 멈추라고 했거나, 컴퓨터를 끄는 중이거나, 남아 있는데 또 끝내라고 하면 정말 끝난다", async () => {
  const all = bench({ n: 2 }); all.q.stopAll(); await tick(); assert.deepEqual(all.log, ["작업 멈춤", "앱 끝"]);
  const off = bench({ n: 2 }); off.q.shutdown(); off.at = 60_000; off.press(); await tick(); assert.deepEqual(off.log, ["작업 멈춤", "앱 끝"]);
  const cancelled = bench({ n: 2 }); cancelled.q.shutdown(); cancelled.at = 180_000; cancelled.press(); await tick(); assert.deepEqual(cancelled.log, ["창 치움", "알림 2"], "컴퓨터 끄기를 취소했는데 한참 뒤의 종료가 작업을 멈춘다");
  for (const again of ["press", "stopAll"]) { const b = bench({ n: 2 }); b.press(); await tick(); b.log.length = 0; again === "press" ? b.press() : b.q.stopAll(); await tick(); assert.deepEqual(b.log, ["작업 멈춤", "앱 끝"], again); }
});
test("★ 도는 작업을 세는 사이에 작업까지 멈추라고 하거나 컴퓨터를 끄면 그 말을 따른다", async () => {
  for (const say of [(b) => b.q.stopAll(), (b) => { b.q.shutdown(); b.press(); }]) { let go; const b = bench({ n: 2 }); b.slow = new Promise((ok) => { go = ok; }); b.press(); say(b); go(); await tick(); assert.deepEqual(b.log, ["작업 멈춤", "앱 끝"]); }
});
test("★ 앱을 끝내라는 말은 지금의 종료 처리가 다 끝난 다음에 한다 — Electron 은 처리가 끝날 때 «끝내는 중» 을 거짓으로 되돌려, 그 안에서 한 말을 잊고 창 없이 남는다", async () => {
  for (const set of [() => {}, (b) => { b.breaks = true; }]) {
    const b = bench(); set(b); b.press(); for (let i = 0; i < 50; i++) await Promise.resolve();   // 기다릴 것이 없으면 여기까지가 첫 처리 안이다(그 처리가 끝나기 전에 쌓인 일이 모두 돈다)
    assert.equal(b.left, false, "첫 종료 처리 안에서 다시 끝내라고 한다"); await tick(); assert.equal(b.left, true);
  }
});
test("세는 동안 거듭 눌러도 한 번만 정한다 · 정리하다 오류가 나도 앱은 끝난다", async () => {
  let go; const b = bench({ n: 1 }); b.slow = new Promise((ok) => { go = ok; }); b.press(); assert.equal(b.q.asking(), true); b.press(); b.press(); go(); await tick(); assert.deepEqual(b.log, ["창 치움", "알림 1"]); assert.equal(b.q.asking(), false);
  const c = bench({ n: 1 }); c.breaks = true; c.press(); await tick(); assert.deepEqual(c.log, ["앱 끝"]);
});
test("메뉴 ★ 작업이 돌면 앱만 끄는 것과 작업까지 멈추는 것이 따로 있다 · 이미 종료해 남아 있으면 멈추는 것만 있다 · 작업이 없으면 종전 그대로", () => {
  const base = { cliFound: true, kitInstalled: true, loggedIn: true, gatewayUrl: "https://a.test", nodeRegistered: true, nodeDaemon: true, nodeState: "running" }, quits = (o) => trayMenuModel({ ...base, ...o }).filter((x) => /^quit/.test(x.id)).map((x) => [x.id, x.label]);
  assert.deepEqual(quits({ guestSessions: 2 }), [["quit", "앱 종료 (작업은 계속 실행)"], ["quit-all", STOP_ALL]]);
  assert.deepEqual(quits({ guestSessions: 2, staying: true }), [["quit-all", STOP_ALL]]); assert.deepEqual(quits({ guestSessions: 0, staying: true }), [["quit-all", STOP_ALL]], "세션이 막 끝난 사이에 끝낼 길이 없다");
  assert.deepEqual(quits({ guestSessions: 0 }), [["quit", "앱 종료 (노드는 계속 실행)"]]); assert.deepEqual(quits({ nodeDaemon: false }), [["quit", "앱 종료"]]);
});
test("남아 있다는 알림은 어디에 있고 언제 끝나고 어떻게 멈추는지 말한다", () => {
  for (const [platform, where] of [["darwin", "메뉴 막대의"], ["win32", "작업 표시줄 오른쪽의"]]) { const b = stayBanner(2, platform); assert.equal(b.title, "AI 작업 2개는 계속 실행합니다"); assert.ok(b.body.includes(where) && b.body.includes(`[${STOP_ALL}]`) && /모두 끝나면 앱도 종료됩니다/.test(b.body), b.body); }
});
