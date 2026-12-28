import { readFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import test from "node:test";
import type { AddressInfo } from "node:net";
import express from "express";
import { BrowserRelay, BrowserRelayError, MAX_HOSTS_PER_KEY, MAX_PENDING_PER_KEY, MAX_PINS_PER_KEY, NO_HOST_MESSAGE, RECENT_GONE_MS, RESUME_GRACE_MS, cleanComputer, relayKey, type BrowserCmd, type ComputerReport } from "./relay.js";
import { registerBrowserRoutes, hostCredentialPresent } from "./routes.js";
import { browserMcpContent } from "../capabilities/browser.js";
import type { LivelyUser } from "../context.js";
import { subscribeNotify, type NotifyEvent } from "../v6/notify-bus.js";

// ── 새 세션의 브라우저는 «사람이 가장 최근에 실제로 만진 컴퓨터» 로 (#5999 · 2026-12-15) ─────────────────────────────
//  상민 2026-12-15: «아니 ai가 마지막으로 쓴 컴퓨터라는 기준이 맞아애초에? 사람이 마지막으로 쓴 컴퓨터에 띄워줘야하는거아니냐고 상식적으로».
//  사양(행위): 아직 컴퓨터가 정해지지 않은 세션의 명령은 ① AI 가 computer 로 준 컴퓨터 ② 그 세션이 쓰던 컴퓨터 ③ 그 세션의 탭을 쥔 화면
//   ④ 사람이 가장 최근에 실제로 만진 컴퓨터 ⑤ 만진 시각을 어느 쪽도 모르거나 같을 때만 AI 가 마지막으로 쓴 컴퓨터 ≫ 창이 앞에 있는 화면 ≫
//   최근에 붙음 — 순서로 간다. «만졌다» = 사람의 입력 · 창에 초점을 준 것(화면이 active_at 으로 알린다). 화면이 붙은 것 · 상태 보고가 온 것 ·
//   «창이 앞에 있다»(focused) 는 보고는 만진 것이 아니다.
//  엣지 표 — 행마다 시험 하나(★ = 고치기 전 코드에서 빨간불이어야 하는 행). 시험은 이 파일 끝의 H 묶음 · 괄호 안 글자는 맡긴 사양의 행 이름이다.
//   H1  ★ (a) 맥미니는 라이블리 창이 앞에 떠 있을 뿐 아무도 안 만짐 + 사람이 맥북을 방금 만짐            → 맥북
//   H2  ★ (b) AI 가 마지막으로 쓴 컴퓨터가 맥미니 + 사람이 맥북을 만짐                                    → 맥북(2026-12-14 의 P7 과 반대)
//   H3  ★ (c) 서버가 다시 떠 두 화면이 새로 붙음(붙은 순서가 사람과 반대)                                  → 사람이 만진 쪽
//   H4  ★ (d) AI 가 맥미니 탭을 움직여 맥미니가 상태를 보고함(focused:true · 만진 시각은 옛 값 그대로)   → 사람이 만진 맥북 그대로
//   H5    (e) 만진 시각을 둘 다 모름                                                                      → AI 가 마지막으로 쓴 컴퓨터(없으면 앞 창)
//   H6    (f) 만진 시각이 같음                                                                            → 같은 순서(AI 가 마지막으로 쓴 ≫ 앞 창 ≫ 최근에 붙음)
//   H7    (g) 한 번 정해진 세션은 사람이 다른 컴퓨터를 만져도 그대로                                      → 그 컴퓨터(= P1 · 종전 시험 그대로)
//   H8    (h) computer 로 고르면 — 사람이 다른 컴퓨터를 방금 만졌어도                                     → 고른 컴퓨터(다음 명령도)
//   H9a ★ (i) 옛 판 앱: focused 만 오고 active_at 없음                                                    → 만진 시각은 «모름» 그대로(사람이 만진 쪽을 못 앞지른다)
//   H9b   (i) 옛 판 앱: active_at 이 미래 시각                                                            → 지금으로 잘라 받는다(오류 없음 · 지금을 넘지 않음)
//   H9c ★ (i) 옛 판 앱: active_at 이 수가 아님(글 · NaN · 무한) · 0 · 음수                                → 버린다(«모름» 그대로 · 오류 없음)
//   H10 ★ 화면이 다시 붙은 것(재접속)은 만진 것이 아니다 — 아무도 없는 컴퓨터가 방금 다시 붙음            → 사람이 만진 쪽
//   H11 ★ (새 값이 빔) 만진 시각을 한쪽만 안다 — 모르는 쪽이 AI 가 마지막으로 쓴 컴퓨터이고 창도 앞       → 아는 쪽
//   H12 ★ (경계) 만진 시각이 1ms 라도 늦은 쪽 — 다른 쪽이 AI 가 마지막으로 쓴 컴퓨터이고 창도 앞          → 1ms 늦게 만진 쪽
//   H13   만진 시각은 뒤로 가지 않는다 — 더 옛 시각을 다시 보고해도                                       → 그대로
//   H14   말이 없는 화면은 사람이 방금 만졌어도 뒤로                                                      → 다른 화면(= DR1 · silentRig 가 «만진 화면» 을 침묵시킨다)
//   H15   그 세션의 탭을 쥔 화면은 사람이 만진 컴퓨터보다 먼저 · 세션 밖 명령 · 컴퓨터 표시 없는 옛 화면도 같은 순서 → (= E8)
//  browser_status 의 human_recent 가 같은 값을 보는지는 src/capabilities/browser.test.ts 의 CM6 · CM7.
//
// ── 브라우저 중계 (#4993) — 사양·엣지 표(E·R·M 행)는 scratch spec 과 같은 번호다 ─────────────
//  단언은 문구가 아니라 부작용으로 한다: 화면에 밀린 프레임 · 기다리는 명령 수 · 붙은 화면 수 · end 호출 · taken.
//  (예외: E1 의 안내 문구는 그 자체가 사양이다 — AI 의 다음 행동이 그 문구다. 상수와 같은지만 본다.)

type Pushed = { event: string; data: BrowserCmd };
function fakeHost(relay: BrowserRelay, id: string, key: string) {
  const pushed: Pushed[] = [];
  let ended = 0;
  let ok = true;
  const detach = relay.attach({ id, key, push: (event, data) => { if (ok) pushed.push({ event, data: data as BrowserCmd }); return ok; }, end: () => { ended++; } });
  return { pushed, detach, get ended() { return ended; }, fail() { ok = false; } };
}
const K = relayKey("ws-a", "alice");
const tick = () => new Promise((r) => setImmediate(r));
const isCode = (code: string) => (e: unknown) => e instanceof BrowserRelayError && e.code === code;

test("E1 화면이 없으면 no_host — 안내 문구는 상수 그대로", async () => {
  const relay = new BrowserRelay();
  await assert.rejects(relay.call(K, { op: "screenshot", session: null }, 5_000), (e: unknown) => isCode("no_host")(e) && (e as Error).message === NO_HOST_MESSAGE);
  assert.equal(relay.pendingCount(), 0);
});

test("E2 명령이 cmd 로 밀리고 그 화면의 ok 답이 호출을 푼다", async () => {
  const relay = new BrowserRelay();
  const h = fakeHost(relay, "host-aaaa1", K);
  const p = relay.call(K, { op: "navigate", session: "box-s-12345678", args: { url: "https://example.com" } }, 5_000);
  await tick();
  assert.equal(h.pushed.length, 1, "화면에 밀리지 않았다");
  assert.equal(h.pushed[0].event, "cmd");
  assert.equal(h.pushed[0].data.op, "navigate");
  assert.equal(h.pushed[0].data.session, "box-s-12345678");
  assert.deepEqual(h.pushed[0].data.args, { url: "https://example.com" });
  assert.equal(h.pushed[0].data.ttl_ms, 5_000, "명령에 시간 한도가 실리지 않았다(화면이 늦은 명령을 버릴 근거)");
  assert.equal(relay.pendingCount(), 1);
  assert.equal(relay.reply(K, "host-aaaa1", { id: h.pushed[0].data.id, ok: true, result: { url: "https://example.com/" } }), true);
  assert.deepEqual(await p, { url: "https://example.com/" });
  assert.equal(relay.pendingCount(), 0);
});

test("E3·E3b 실패 답 — 화면의 문구 그대로 · 문구가 없으면 기본 문구", async () => {
  const relay = new BrowserRelay();
  const h = fakeHost(relay, "host-aaaa1", K);
  const p = relay.call(K, { op: "act", session: null }, 5_000);
  const q = relay.call(K, { op: "act", session: null }, 5_000);
  await tick();
  relay.reply(K, "host-aaaa1", { id: h.pushed[0].data.id, ok: false, error: "ref e9 를 찾지 못했습니다" });
  relay.reply(K, "host-aaaa1", { id: h.pushed[1].data.id, ok: false });
  await assert.rejects(p, (e: unknown) => isCode("host_error")(e) && (e as Error).message === "ref e9 를 찾지 못했습니다");
  await assert.rejects(q, (e: unknown) => isCode("host_error")(e) && (e as Error).message.length > 0);
});

test("E4·E5 같은 사람의 다른 화면 · 다른 사람이 보낸 답은 받지 않는다", async () => {
  const relay = new BrowserRelay();
  const a = fakeHost(relay, "host-aaaa1", K);
  fakeHost(relay, "host-bbbb2", K);
  const other = relayKey("ws-a", "bob");
  fakeHost(relay, "host-cccc3", other);
  relay.setState(K, "host-aaaa1", { focused: true });
  const p = relay.call(K, { op: "read", session: null }, 5_000);
  await tick();
  assert.equal(a.pushed.length, 1);
  const id = a.pushed[0].data.id;
  assert.equal(relay.reply(K, "host-bbbb2", { id, ok: true, result: "가짜" }), false, "같은 사람의 다른 화면이 답을 가로챘다");
  assert.equal(relay.reply(other, "host-cccc3", { id, ok: true, result: "가짜" }), false, "다른 사람이 답을 가로챘다");
  assert.equal(relay.reply(other, "host-aaaa1", { id, ok: true, result: "가짜" }), false, "다른 열쇠로 같은 화면 id 를 대며 답을 가로챘다");
  assert.equal(relay.pendingCount(), 1, "남의 답에 대기가 풀렸다");
  assert.equal(relay.reply(K, "host-aaaa1", { id, ok: true, result: "진짜" }), true);
  assert.equal(await p, "진짜");
});

test("E6 시간 초과 — 끝내고 대기를 비우며, 늦은 답은 받지 않는다", async () => {
  const relay = new BrowserRelay();
  const h = fakeHost(relay, "host-aaaa1", K);
  const t0 = Date.now();
  await assert.rejects(relay.call(K, { op: "screenshot", session: null }, 1_000), isCode("timeout"));
  assert.ok(Date.now() - t0 >= 950, "1초 전에 끝났다");
  assert.equal(relay.pendingCount(), 0);
  assert.equal(relay.reply(K, "host-aaaa1", { id: h.pushed[0].data.id, ok: true }), false, "늦은 답을 받았다");
});

test("E6b·E6c 시간 한도 경계 — 1ms 는 1초로 올리고, 0 은 기본값(곧바로 끝내지 않는다)", async () => {
  const relay = new BrowserRelay();
  const h = fakeHost(relay, "host-aaaa1", K);
  const t0 = Date.now();
  const tiny = relay.call(K, { op: "read", session: null }, 1);
  const zero = relay.call(K, { op: "read", session: null }, 0);
  await assert.rejects(tiny, isCode("timeout"));
  const took = Date.now() - t0;
  assert.ok(took >= 950, `1ms 한도가 1초로 올라가지 않았다(${took}ms)`);
  await new Promise((r) => setTimeout(r, 400));   // 한도 0 이 하한(1초)으로 떨어졌다면 지금쯤 끝나 있다
  assert.equal(relay.pendingCount(), 1, "한도 0 인 명령이 기본값(30초)이 아니라 곧 끝났다");
  assert.deepEqual([h.pushed[0].data.ttl_ms, h.pushed[1].data.ttl_ms], [1_000, 30_000], "화면에 실린 한도가 실제 한도와 다르다");
  relay.reply(K, "host-aaaa1", { id: h.pushed[1].data.id, ok: true, result: 0 });
  assert.equal(await zero, 0);
});

test("E7 화면이 끊기면 기다리던 명령을 곧바로 깨운다", async () => {
  const relay = new BrowserRelay();
  const h = fakeHost(relay, "host-aaaa1", K);
  const p = relay.call(K, { op: "navigate", session: null }, 60_000);
  await tick();
  const t0 = Date.now();
  h.detach();
  await assert.rejects(p, isCode("disconnected"));
  assert.ok(Date.now() - t0 < 500, "끊긴 화면의 명령이 시간 초과까지 매달렸다");
  assert.equal(relay.hostCount(), 0);
  assert.equal(relay.pendingCount(), 0);
});

function memoryPins() {
  const rows = new Map<string, { id: string; name: string }>();
  const saves: string[] = [];
  return {
    rows, saves,
    load: async (key: string, session: string) => rows.get(`${key}/${session}`) ?? null,
    save: async (key: string, session: string, c: { id: string; name: string }) => { saves.push(c.id); rows.set(`${key}/${session}`, c); },
  };
}

test("P19 ★ 서버가 다시 떠도 하던 컴퓨터를 기다린다 — 먼저 붙은 다른 컴퓨터로 가지 않는다", async () => {
  const pinStore = memoryPins();
  const before = new BrowserRelay({ pinStore });
  const book1 = compHost(before, "host-book-1", BOOK);
  await sendAnswered(before, { op: "navigate", session: S1 }, [book1]);
  await tick();
  //  새 프로세스 — 맥미니가 먼저 붙었고 하던 맥북은 아직이다
  const relay = new BrowserRelay({ pinStore });
  const mini = compHost(relay, "host-mini-9", MINI);
  relay.setState(K, mini.id, { focused: true, active_at: Date.now() });
  const p = relay.send(K, { op: "act", session: S1 }, 5_000);
  await tick(); await tick();
  assert.equal(mini.pushed.length, 0, "★ 재기동 뒤 하던 컴퓨터를 잊고 먼저 붙은 컴퓨터에서 눌렀다");
  const book2 = compHost(relay, "host-book-9", BOOK);
  await tick(); await tick();
  assert.equal(book2.pushed.length, 1, "하던 컴퓨터가 다시 붙었는데 그리로 가지 않았다");
  answer(relay, book2);
  assert.equal((await p).host.name, BOOK.name);
  assert.equal(relay.pinnedComputer(K, S1)?.name, BOOK.name);
});

test("P20 적어 둔 컴퓨터가 안 붙으면 computer_gone · 적은 것이 없거나 읽기가 실패하면 종전처럼 고른다", async () => {
  let now = 1_000_000;
  const pinStore = memoryPins();
  pinStore.rows.set(`${K}/${S1}`, { id: BOOK.id, name: BOOK.name });
  const relay = new BrowserRelay({ pinStore, now: () => now });
  const mini = compHost(relay, "host-mini-9", MINI);
  await relay.recall(K, S1);
  assert.equal(relay.pick(K, S1), null, "안 붙은 컴퓨터를 두고 다른 컴퓨터를 골랐다");
  now += RECENT_GONE_MS + 1;
  await assert.rejects(relay.send(K, { op: "read", session: S1 }, 5_000), (e: unknown) => isCode("computer_gone")(e) && (e as Error).message.includes(BOOK.name));
  assert.equal(mini.pushed.length, 0);
  assert.equal((await sendAnswered(relay, { op: "read", session: S2 }, [mini])).to, mini.id, "적어 둔 것이 없는 세션이 막혔다");
  const broken = new BrowserRelay({ pinStore: { load: async () => { throw new Error("db"); }, save: async () => { throw new Error("db"); } } });
  const only = compHost(broken, "host-mini-8", MINI);
  assert.equal((await sendAnswered(broken, { op: "read", session: S1 }, [only])).to, only.id, "저장소 고장이 브라우저를 막았다");
});

test("P21 컴퓨터가 바뀔 때만 적는다 · 엿보기와 표시 없는 옛 화면은 적지 않는다", async () => {
  const pinStore = memoryPins();
  const relay = new BrowserRelay({ pinStore });
  const mini = compHost(relay, "host-mini-1", MINI);
  const book = compHost(relay, "host-book-1", BOOK);
  await sendAnswered(relay, { op: "read", session: S1, computer: MINI.name }, [mini, book]);
  await sendAnswered(relay, { op: "read", session: S1 }, [mini, book]);
  await sendAnswered(relay, { op: "tabs", session: S1, host: book.id }, [mini, book]);
  assert.deepEqual(pinStore.saves, [MINI.id]);
  await sendAnswered(relay, { op: "read", session: S1, computer: BOOK.name }, [mini, book]);
  assert.deepEqual(pinStore.saves, [MINI.id, BOOK.id]);
  const old = fakeHost(relay, "host-old-0001", K);
  const p = relay.send(K, { op: "read", session: S2, computer: "host-old-0001" }, 5_000);
  await tick();
  relay.reply(K, "host-old-0001", { id: old.pushed[0].data.id, ok: true, result: 1 });
  await p;
  assert.deepEqual(pinStore.saves, [MINI.id, BOOK.id], "다시 실으면 바뀌는 화면 id 를 적었다");
});

//  (#5999 · 2026-12-15) 뜻이 바뀐 시험 — 종전 이름은 «세션 탭 > 앞에 있는 창 > 최근에 만짐 > 최근에 붙음» 이었고, 앞 창(b)을 정한 뒤
//   다른 화면(a)을 더 최근에 만져도 앞 창이 이긴다고 단언했다. 이제는 사람이 실제로 만진 화면이 앞 창을 이긴다(«창이 앞에 있다» 는
//   아무도 없는 컴퓨터도 보고한다). 앞 창은 만진 시각을 아무도 모를 때만 가른다. 세션 탭 · 최근에 붙음 · 세션 없는 명령의 단언은 그대로다.
test("E8·E8b 고르기 — 세션 탭 > 사람이 최근에 만짐 > 앞에 있는 창 > 최근에 붙음 · 세션 없는 명령엔 세션 가점 없음", async () => {
  let now = 1_000_000;
  const relay = new BrowserRelay({ now: () => now });
  const a = fakeHost(relay, "host-aaaa1", K);
  now += 10;
  const b = fakeHost(relay, "host-bbbb2", K);
  now += 10;
  const c = fakeHost(relay, "host-cccc3", K);
  // 아무 보고도 없으면 최근에 붙은 화면
  assert.equal(relay.pick(K, null)?.id, "host-cccc3", "최근에 붙은 화면이 아니다");
  now += 100;
  // 만진 시각을 아무도 모르면 앞에 있는 창
  relay.setState(K, "host-bbbb2", { focused: true });
  assert.equal(relay.pick(K, null)?.id, "host-bbbb2", "앞에 있는 창이 아니다(만진 시각을 아무도 모를 때)");
  // 사람이 다른 화면을 만지면 — 앞 창이 아니라 만진 화면이 이긴다
  now += 50;
  relay.setState(K, "host-aaaa1", { active_at: now });
  assert.equal(relay.pick(K, null)?.id, "host-aaaa1", "사람이 만진 화면이 앞에 있는 창을 이기지 못했다");
  // 앞 창이 상태를 다시 보고해도(여전히 앞) 그대로
  now += 50;
  relay.setState(K, "host-bbbb2", { focused: true });
  assert.equal(relay.pick(K, null)?.id, "host-aaaa1", "«창이 앞에 있다» 는 보고가 사람이 만진 화면을 앞질렀다");
  relay.setState(K, "host-cccc3", { sessions: ["box-s-12345678"] });
  assert.equal(relay.pick(K, "box-s-12345678")?.id, "host-cccc3", "세션 탭을 쥔 화면으로 가지 않았다");
  assert.equal(relay.pick(K, null)?.id, "host-aaaa1", "세션 없는 명령에 세션 가점이 붙었다");
  assert.equal(relay.pick(K, "box-other-87654321")?.id, "host-aaaa1");
  // 실제 call 도 같은 판정으로 간다
  const p = relay.call(K, { op: "read", session: "box-s-12345678" }, 5_000);
  await tick();
  assert.deepEqual([a.pushed.length, b.pushed.length, c.pushed.length], [0, 0, 1]);
  relay.reply(K, "host-cccc3", { id: c.pushed[0].data.id, ok: true, result: 1 });
  await p;
});

test("E9 같은 id 재접속 — 옛 연결을 끊고 갈아 끼우며, 옛 연결의 늦은 닫힘이 새 연결을 떼지 않는다", async () => {
  const relay = new BrowserRelay();
  const old = fakeHost(relay, "host-aaaa1", K);
  const p = relay.call(K, { op: "read", session: null }, 60_000);
  await tick();
  const fresh = fakeHost(relay, "host-aaaa1", K);
  assert.equal(old.ended, 1, "옛 연결을 닫지 않았다");
  await assert.rejects(p, isCode("disconnected"));
  old.detach();
  assert.equal(relay.hostCount(), 1, "옛 연결의 늦은 닫힘이 새 연결을 뗐다");
  const q = relay.call(K, { op: "read", session: null }, 5_000);
  await tick();
  assert.equal(fresh.pushed.length, 1);
  relay.reply(K, "host-aaaa1", { id: fresh.pushed[0].data.id, ok: true, result: "ok" });
  assert.equal(await q, "ok");
});

test("E10 같은 화면 id 를 다른 사람이 쓰려 하면 거절 — 원래 연결은 그대로", async () => {
  const relay = new BrowserRelay();
  const mine = fakeHost(relay, "host-aaaa1", K);
  assert.throws(() => fakeHost(relay, "host-aaaa1", relayKey("ws-a", "mallory")));
  assert.equal(mine.ended, 0, "원래 연결을 끊었다");
  assert.equal(relay.hostsFor(K).length, 1);
  assert.equal(relay.hostsFor(relayKey("ws-a", "mallory")).length, 0);
});

test("E11 대기 상한 경계 — 정확히 상한까지는 받고, 그다음 하나는 busy", async () => {
  const relay = new BrowserRelay();
  const h = fakeHost(relay, "host-aaaa1", K);
  const ps = Array.from({ length: MAX_PENDING_PER_KEY }, () => relay.call(K, { op: "read", session: null }, 60_000).catch(() => null));
  await tick();
  assert.equal(h.pushed.length, MAX_PENDING_PER_KEY, "상한 안쪽 명령이 밀리지 않았다");
  await assert.rejects(relay.call(K, { op: "read", session: null }, 60_000), isCode("busy"));
  assert.equal(h.pushed.length, MAX_PENDING_PER_KEY, "busy 인 명령이 화면에 밀렸다");
  // 다른 사람의 대기는 내 상한에 안 센다
  const o = fakeHost(relay, "host-bbbb2", relayKey("ws-a", "bob"));
  const op = relay.call(relayKey("ws-a", "bob"), { op: "read", session: null }, 60_000);
  await tick();
  assert.equal(o.pushed.length, 1, "남의 대기가 내 상한에 세어졌다");
  relay.detach("host-aaaa1", "evicted");
  relay.detach("host-bbbb2", "evicted");
  await Promise.all(ps);
  await op.catch(() => null);
});

test("E12 다른 워크스페이스의 같은 아이디는 서로의 화면으로 가지 않는다", async () => {
  const relay = new BrowserRelay();
  const a = fakeHost(relay, "host-aaaa1", relayKey("ws-a", "john"));
  const b = fakeHost(relay, "host-bbbb2", relayKey("ws-b", "john"));
  const p = relay.call(relayKey("ws-b", "john"), { op: "read", session: null }, 5_000);
  await tick();
  assert.deepEqual([a.pushed.length, b.pushed.length], [0, 1], "다른 워크스페이스의 화면으로 갔다");
  relay.reply(relayKey("ws-b", "john"), "host-bbbb2", { id: b.pushed[0].data.id, ok: true, result: 2 });
  assert.equal(await p, 2);
});

test("E13 화면에 밀기가 실패하면 그 화면을 떼고 disconnected", async () => {
  const relay = new BrowserRelay();
  const h = fakeHost(relay, "host-aaaa1", K);
  h.fail();
  await assert.rejects(relay.call(K, { op: "read", session: null }, 5_000), isCode("disconnected"));
  assert.equal(relay.hostCount(), 0);
  assert.equal(relay.pendingCount(), 0);
});

test("E13b 밀기가 실패한 화면은 떼고 같은 사람의 다음 화면에 민다 — 그 화면의 답이 호출을 푼다", async () => {
  const relay = new BrowserRelay();
  const back = fakeHost(relay, "host-back1", K);
  const front = fakeHost(relay, "host-front1", K);
  relay.setState(K, "host-front1", { focused: true });
  front.fail();
  const p = relay.call(K, { op: "read", session: null }, 5_000);
  await tick();
  assert.deepEqual([front.pushed.length, back.pushed.length], [0, 1], "다음 화면으로 넘어가지 않았다");
  assert.deepEqual(relay.hostsFor(K).map((h) => h.id), ["host-back1"], "실패한 화면을 떼지 않았다");
  assert.equal(relay.reply(K, "host-back1", { id: back.pushed[0].data.id, ok: true, result: 7 }), true);
  assert.equal(await p, 7);
  assert.equal(relay.pendingCount(), 0);
});

test("E14 화면 상한을 넘으면 가장 오래 붙은 화면을 끊는다", () => {
  let now = 1;
  const relay = new BrowserRelay({ now: () => now });
  const hs = Array.from({ length: MAX_HOSTS_PER_KEY }, (_, i) => { now += 1; return fakeHost(relay, `host-${String(i).padStart(5, "0")}`, K); });
  assert.equal(relay.hostsFor(K).length, MAX_HOSTS_PER_KEY);
  now += 1;
  fakeHost(relay, "host-newest", K);
  assert.equal(relay.hostsFor(K).length, MAX_HOSTS_PER_KEY, "상한을 넘었다");
  assert.equal(hs[0].ended, 1, "가장 오래된 화면을 끊지 않았다");
  assert.ok(hs.slice(1).every((h) => h.ended === 0), "엉뚱한 화면을 끊었다");
  assert.ok(relay.hostsFor(K).some((h) => h.id === "host-newest"));
});

test("E15·E15b·E15c 상태 보고 — 남의 열쇠 거절 · 미래 시각은 지금으로 · 세션 목록 거르기", () => {
  let now = 5_000;
  const relay = new BrowserRelay({ now: () => now });
  fakeHost(relay, "host-aaaa1", K);
  assert.equal(relay.setState(relayKey("ws-a", "bob"), "host-aaaa1", { focused: true, sessions: ["box-x-11111111"] }), false);
  assert.deepEqual(relay.hostsFor(K)[0].sessions, [], "남의 열쇠로 상태가 바뀌었다");
  assert.equal(relay.hostsFor(K)[0].focused, false);
  assert.equal(relay.setState(K, "host-aaaa1", { active_at: now + 10 ** 9 }), true);
  assert.equal(relay.hostsFor(K)[0].active_at, now, "미래 시각이 지금을 넘었다");
  const long = "x".repeat(129);
  relay.setState(K, "host-aaaa1", { sessions: ["box-s-12345678", 42 as unknown as string, long] });
  assert.deepEqual(relay.hostsFor(K)[0].sessions, ["box-s-12345678"]);
});

test("E16 단일 테넌트 열쇠는 '-|구성원'", () => {
  assert.equal(relayKey(null, "john"), "-|john");
  assert.equal(relayKey(undefined, "john"), "-|john");
  assert.equal(relayKey("ws-a", "john"), "ws-a|john");
});

// ── MCP 결과 조각 — 스크린샷은 그림으로 ─────────────────────────────────────
test("M1~M4 그림 조각", () => {
  const out = browserMcpContent({ image: { mime: "image/jpeg", data: "QUJD" }, url: "https://x.test/", width: 1280 });
  assert.ok(out);
  assert.deepEqual(out![0], { type: "image", data: "QUJD", mimeType: "image/jpeg" });
  assert.equal(out![1].type, "text");
  assert.deepEqual(JSON.parse((out![1] as { text: string }).text), { url: "https://x.test/", width: 1280 }, "메타에 그림 데이터가 섞였다");
  assert.equal(browserMcpContent({ url: "https://x.test/" }), null);
  assert.equal(browserMcpContent(null), null);
  assert.equal(browserMcpContent({ image: { data: "" } }), null);
  assert.equal((browserMcpContent({ image: { mime: "text/html", data: "QUJD" } })![0] as { mimeType: string }).mimeType, "image/jpeg");
  assert.equal((browserMcpContent({ image: { mime: "image/png", data: "QUJD" } })![0] as { mimeType: string }).mimeType, "image/png");
  assert.equal((browserMcpContent({ image: { mime: "image/webp", data: "QUJD" } })![0] as { mimeType: string }).mimeType, "image/webp");
});

// ── 라우트 — 실제 HTTP 로 스트림에 붙어 명령을 받고 답을 돌려준다 ──────────────
async function server(userOf: () => Partial<LivelyUser> | null, relay: BrowserRelay) {
  const app = express();
  app.use(express.json());
  registerBrowserRoutes(app, [(_req, _res, next) => next()], () => { const u = userOf(); return u ? ({ email: "", scopes: [], projects: [], ...u } as LivelyUser) : undefined; }, relay);
  const srv = app.listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  return { base, close: () => new Promise((r) => srv.close(r)) };
}
async function until(pred: () => boolean, ms = 2_000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) { if (Date.now() > end) throw new Error("기다린 상태가 오지 않았다"); await new Promise((r) => setTimeout(r, 5)); }
}
function openStream(url: string, bearer = true) {
  const ctl = new AbortController();
  const frames: { event: string; data: any }[] = [];
  let status = 0;
  let type = "";
  let ended = false;
  const done = (async () => {
    try {
      const res = await fetch(url, { signal: ctl.signal, headers: bearer ? { authorization: "Bearer test-token" } : {} });
      status = res.status;
      type = res.headers.get("content-type") || "";
      if (!res.ok || !res.body) return;
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done: fin } = await reader.read();
        if (fin) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() ?? "";
        for (const f of parts) {
          const ev = f.split("\n").find((l) => l.startsWith("event:"))?.slice(6).trim() || "";
          const data = f.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
          if (data) frames.push({ event: ev, data: JSON.parse(data) });
        }
      }
    } catch { /* abort */ } finally { ended = true; }
  })();
  return { frames, ctl, done, get status() { return status; }, get type() { return type; }, get ended() { return ended; } };
}
const post = (base: string, path: string, body: unknown, bearer = true) =>
  fetch(base + path, { method: "POST", headers: { "content-type": "application/json", ...(bearer ? { authorization: "Bearer test-token" } : {}) }, body: JSON.stringify(body) });
const getStream = (url: string, bearer = true) => fetch(url, { headers: bearer ? { authorization: "Bearer test-token" } : {} });

test("R4~R7 스트림 — hello · 상태 반영 · cmd 받고 reply 로 답 · 늦은 답 taken:false · 끊으면 화면이 빠진다", async () => {
  const relay = new BrowserRelay();
  const s = await server(() => ({ userId: "alice" }), relay);
  const st = openStream(`${s.base}/api/ui/browser/host/stream?host=host-aaaa1&app=0.1.300&platform=darwin`);
  try {
    await until(() => st.frames.some((f) => f.event === "hello"));
    assert.equal(st.status, 200);
    assert.match(st.type, /text\/event-stream/);
    assert.equal(st.frames[0].data.protocol, 1);
    const key = relayKey(null, "alice");
    assert.equal(relay.hostsFor(key).length, 1);
    assert.equal(relay.hostsFor(key)[0].platform, "darwin");
    assert.deepEqual(await (await post(s.base, "/api/ui/browser/host/state", { host: "host-aaaa1", focused: true, sessions: ["box-s-12345678"] })).json(), { ok: true });
    assert.deepEqual(relay.hostsFor(key)[0].sessions, ["box-s-12345678"]);
    const call = relay.call(key, { op: "screenshot", session: "box-s-12345678", args: {} }, 5_000);
    await until(() => st.frames.some((f) => f.event === "cmd"));
    const cmd = st.frames.find((f) => f.event === "cmd")!.data;
    assert.equal(cmd.op, "screenshot");
    assert.deepEqual(await (await post(s.base, "/api/ui/browser/host/reply", { host: "host-aaaa1", id: cmd.id, ok: true, result: { url: "https://x.test/" } })).json(), { ok: true, taken: true });
    assert.deepEqual(await call, { url: "https://x.test/" });
    assert.deepEqual(await (await post(s.base, "/api/ui/browser/host/reply", { host: "host-aaaa1", id: cmd.id, ok: true })).json(), { ok: true, taken: false });
    st.ctl.abort();
    await st.done;
    await until(() => relay.hostCount() === 0);
  } finally {
    st.ctl.abort();
    await s.close();
  }
});

test("R10 브라우저 표시 — 같은 사람의 실시간 스트림에 정확한 세션·탭을 싣고, 구독자가 없어도 명령은 성공한다", async () => {
  const relay = new BrowserRelay();
  const got: NotifyEvent[] = [];
  const sub = subscribeNotify([{ ws: "primary", member: "alice", label: { slug: "primary", name: "", current: true, via: "same" } }], (ev) => got.push(ev));
  const s = await server(() => ({ userId: "alice" }), relay);
  try {
    const first = await post(s.base, "/api/ui/browser/host/reveal", { session: "box-s-12345678", tab: 2 });
    assert.equal(first.status, 200);
    assert.deepEqual(await first.json(), { ok: true, delivered: 1 });
    assert.equal(got.length, 1);
    assert.deepEqual(got[0].type === "browser" ? { type: got[0].type, kind: got[0].kind, session: got[0].session, tab: got[0].tab } : null,
      { type: "browser", kind: "reveal", session: "box-s-12345678", tab: "2" });
    sub.close();
    assert.deepEqual(await (await post(s.base, "/api/ui/browser/host/reveal", { session: "box-s-12345678", tab: "3" })).json(), { ok: true, delivered: 0 });
  } finally { sub.close(); await s.close(); }
});

test("R1~R3 신원 없음 401 · 앱 토큰/앱 서버 403 · 형식 불량 400 — 화면은 하나도 안 붙는다", async () => {
  const relay = new BrowserRelay();
  let who: Partial<LivelyUser> | null = null;
  const s = await server(() => who, relay);
  try {
    for (const path of ["/api/ui/browser/host/reply", "/api/ui/browser/host/state", "/api/ui/browser/host/reveal"]) assert.equal((await post(s.base, path, { host: "host-aaaa1", id: "x" })).status, 401, path);
    assert.equal((await getStream(`${s.base}/api/ui/browser/host/stream?host=host-aaaa1`)).status, 401);
    for (const u of [{ userId: "alice", appId: "app-x" }, { userId: "alice", appServer: true }]) {
      who = u;
      assert.equal((await getStream(`${s.base}/api/ui/browser/host/stream?host=host-aaaa1`)).status, 403);
      assert.equal((await post(s.base, "/api/ui/browser/host/reply", { host: "host-aaaa1", id: "x" })).status, 403);
      assert.equal((await post(s.base, "/api/ui/browser/host/state", { host: "host-aaaa1" })).status, 403);
      assert.equal((await post(s.base, "/api/ui/browser/host/reveal", { session: "box-s-12345678", tab: 1 })).status, 403);
    }
    who = { userId: "alice" };
    assert.equal((await getStream(`${s.base}/api/ui/browser/host/stream?host=${encodeURIComponent("bad id!")}`)).status, 400);
    assert.equal((await getStream(`${s.base}/api/ui/browser/host/stream`)).status, 400);
    assert.equal((await post(s.base, "/api/ui/browser/host/reply", { host: "host-aaaa1" })).status, 400);
    assert.equal((await post(s.base, "/api/ui/browser/host/state", { host: "short" })).status, 400);
    for (const body of [{ session: "bad", tab: 1 }, { session: "box-s-12345678", tab: 0 }, { session: "box-s-12345678", tab: "x" }, { session: "box-s-12345678", tab: "1e2" }]) {
      assert.equal((await post(s.base, "/api/ui/browser/host/reveal", body)).status, 400);
    }
    assert.equal(relay.hostCount(), 0);
  } finally { await s.close(); }
});

test("R9 토큰 머리글도 화면 표시 머리글도 없이 온 요청은 신원이 있어도 401 — 쿠키만으로는 화면을 못 붙인다", async () => {
  //  쿠키(SameSite=Lax)는 사람이 연 다른 페이지의 최상위 이동에도 실린다 — 그 길로 «답하지 않는 화면» 을 붙여 AI 명령을 삼키게 할 수 있다.
  //   데스크톱 앱 화면은 늘 토큰 머리글로 붙는다(browser-host headers()).
  const relay = new BrowserRelay();
  const s = await server(() => ({ userId: "alice" }), relay);
  try {
    assert.equal((await getStream(`${s.base}/api/ui/browser/host/stream?host=host-aaaa1`, false)).status, 401);
    assert.equal((await post(s.base, "/api/ui/browser/host/state", { host: "host-aaaa1" }, false)).status, 401);
    assert.equal((await post(s.base, "/api/ui/browser/host/reply", { host: "host-aaaa1", id: "x" }, false)).status, 401);
    assert.equal((await post(s.base, "/api/ui/browser/host/reveal", { session: "box-s-12345678", tab: 1 }, false)).status, 401);
    assert.equal(relay.hostCount(), 0);
  } finally { await s.close(); }
});

test("R9b 토큰 없이도 화면 표시 머리글이 있으면 쿠키 세션 화면이 붙는다 — 계정 로그인(#5430) 앱 창 (#5470)", async () => {
  //  앱 창이 CP 입장권 → 세션 쿠키로 들어오면 localStorage 토큰이 없다. 표시 머리글은 최상위 이동이 실을 수 없으므로
  //   R9 가 막는 «답하지 않는 화면» 길은 그대로 막히고, 우리 화면 스크립트만 붙는다.
  const relay = new BrowserRelay();
  const s = await server(() => ({ userId: "alice" }), relay);
  const H = { "x-lively-browser-host": "1" };
  const ctl = new AbortController();
  try {
    const res = await fetch(`${s.base}/api/ui/browser/host/stream?host=host-cook1`, { headers: H, signal: ctl.signal });
    assert.equal(res.status, 200);
    await until(() => relay.hostCount() === 1);
    const st = await fetch(`${s.base}/api/ui/browser/host/state`, { method: "POST", headers: { "content-type": "application/json", ...H }, body: JSON.stringify({ host: "host-cook1", focused: true }) });
    assert.equal(st.status, 200);
    assert.equal((await st.json()).ok, true);
    const rp = await fetch(`${s.base}/api/ui/browser/host/reply`, { method: "POST", headers: { "content-type": "application/json", ...H }, body: JSON.stringify({ host: "host-cook1", id: "x" }) });
    assert.equal(rp.status, 200);
    //  표시 머리글 값이 "1" 이 아니면 머리글이 없는 것과 같다.
    assert.equal((await fetch(`${s.base}/api/ui/browser/host/stream?host=host-cook2`, { headers: { "x-lively-browser-host": "yes" } })).status, 401);
    assert.equal(relay.hostCount(), 1);
  } finally { ctl.abort(); await s.close(); }
});

test("R9c 답 경로 앞단(index.ts)과 keyOf 가 같은 판정 — 표시 머리글만 실린 쿠키 세션 화면의 답도 통과 (#5470 2차)", () => {
  //  앞단이 토큰 전용으로 남아 답만 401 → 화면의 401 처리가 앱 전체를 로그인 게이트로 보냈다(명령은 실행되고 답이 막혔다).
  assert.equal(hostCredentialPresent({ authorization: "Bearer t" }), true);
  assert.equal(hostCredentialPresent({ "x-lively-browser-host": "1" }), true);
  assert.equal(hostCredentialPresent({ "x-lively-browser-host": "1", cookie: "lvly_sid=x" }), true);
  assert.equal(hostCredentialPresent({ cookie: "lvly_sid=x" }), false);
  assert.equal(hostCredentialPresent({ "x-lively-browser-host": "yes" }), false);
  assert.equal(hostCredentialPresent({}), false);
  //  index.ts 가 실제로 이 함수를 앞단에 쓰는지 — 따로 놀던 두 자리를 다시 갈라놓지 못하게.
  const src = readFileSync(new URL("../../src/index.ts", import.meta.url), "utf8");
  const at = src.indexOf('app.use("/api/ui/browser/host/reply"');
  assert.ok(at > 0, "index.ts 에 답 경로 앞단이 있어야 한다");
  assert.match(src.slice(at, at + 600), /hostCredentialPresent\(req\.headers\)/);
});

test("R8 같은 화면 id 를 다른 사람이 스트림으로 열면 오류 프레임 후 닫히고 원래 화면은 남는다", async () => {
  const relay = new BrowserRelay();
  let who: Partial<LivelyUser> = { userId: "alice" };
  const s = await server(() => who, relay);
  const mine = openStream(`${s.base}/api/ui/browser/host/stream?host=host-aaaa1`);
  try {
    await until(() => mine.frames.some((f) => f.event === "hello"));
    who = { userId: "mallory" };
    const theirs = openStream(`${s.base}/api/ui/browser/host/stream?host=host-aaaa1`);
    await until(() => theirs.ended);
    assert.ok(theirs.frames.some((f) => f.event === "error"), "오류 프레임이 없다");
    assert.ok(!theirs.frames.some((f) => f.event === "hello"), "남의 화면 id 로 hello 를 받았다");
    assert.equal(relay.hostsFor(relayKey(null, "alice")).length, 1, "원래 화면이 빠졌다");
    assert.equal(relay.hostsFor(relayKey(null, "mallory")).length, 0);
    assert.equal(mine.ended, false, "원래 스트림이 닫혔다");
  } finally {
    mine.ctl.abort();
    await mine.done;
    await s.close();
  }
});

// ── DR. 말이 없는 화면(#5883) — 답 없이 한도를 넘긴 화면은 다시 말할 때까지 고르기 맨 뒤로 ─────────────────────
//  살아 있는 화면은 한도(ttl)보다 먼저 답한다(페이지가 멈춰도 «답하지 않았습니다» 오류로라도). 그러니 한도를 넘긴 침묵은 화면 쪽이 죽은 것이다
//  (실측: 잠든 다른 컴퓨터의 앱이 «앞에 있다» 로 남아 탭 없는 세션의 명령을 전부 받아 10초 시간 초과만 냈다). 사양 · 엣지 표: spec.md DR 행.
async function silentRig() {
  let now = 2_000_000;
  const relay = new BrowserRelay({ now: () => now });
  const a = fakeHost(relay, "host-aaaa1", K);
  now += 10;
  const b = fakeHost(relay, "host-bbbb2", K);
  //  (#5999 · 2026-12-15) 전제를 고쳤다 — 종전엔 «a 는 앞 창 · b 는 방금 만짐» 이었고 앞 창이 이겨 a 가 1순위였다. 이제는 사람이 만진
  //   화면이 앞 창을 이기므로, a 를 «사람이 방금 만진 화면(창도 앞)» 으로, b 를 조금 먼저 만진 화면으로 둔다. DR 행들이 보는 것(말이 없는
  //   화면은 뒤로)은 그대로고, 덤으로 «사람이 방금 만진 화면이라도 말이 없으면 뒤로»(H14)를 본다.
  relay.setState(K, "host-aaaa1", { focused: true, active_at: now });   // a 를 사람이 방금 만졌다(창도 앞) — 보통이면 a 가 1순위
  relay.setState(K, "host-bbbb2", { active_at: now - 5 });
  await assert.rejects(relay.call(K, { op: "tabs", session: null }, 1_000), isCode("timeout"));   // a 는 답하지 않는다
  return { relay, a, b, bump: (ms: number) => { now += ms; } };
}

test("DR1·DR6 앞 창이 답 없이 한도를 넘기면 다음 명령은 다른 화면으로 · 진단엔 silent 로 맨 뒤", async () => {
  const { relay, a, b } = await silentRig();
  assert.equal(a.pushed.length, 1, "첫 명령이 앞 창(a)으로 가지 않았다 — 시험 전제가 틀렸다");
  assert.equal(relay.pick(K, null)?.id, "host-bbbb2", "말이 없는 앞 창이 여전히 1순위다");
  const p = relay.call(K, { op: "tabs", session: null }, 5_000);
  await tick();
  assert.deepEqual([a.pushed.length, b.pushed.length], [1, 1], "다음 명령이 다시 말 없는 화면으로 갔다");
  relay.reply(K, "host-bbbb2", { id: b.pushed[0].data.id, ok: true, result: { tabs: [] } });
  await p;
  const hs = relay.hostsFor(K);
  assert.deepEqual(hs.map((h) => [h.id, h.silent]), [["host-bbbb2", false], ["host-aaaa1", true]]);
});

test("DR2 늦은 답(이미 끝난 명령)이라도 오면 살아 있다 — 침묵이 풀려 다시 앞 창이 1순위", async () => {
  const { relay, a } = await silentRig();
  assert.equal(relay.reply(K, "host-aaaa1", { id: a.pushed[0].data.id, ok: true }), false, "끝난 명령의 늦은 답을 받았다");
  assert.equal(relay.pick(K, null)?.id, "host-aaaa1", "늦은 답이 왔는데 침묵이 안 풀렸다");
  assert.equal(relay.hostsFor(K).find((h) => h.id === "host-aaaa1")?.silent, false);
});

test("DR3 상태 보고도 말이다 — 침묵이 풀린다", async () => {
  const { relay } = await silentRig();
  relay.setState(K, "host-aaaa1", { sessions: [] });
  assert.equal(relay.pick(K, null)?.id, "host-aaaa1");
});

test("DR4 화면이 하나뿐이면 말이 없어도 그 화면으로(고를 것이 없다)", async () => {
  const relay = new BrowserRelay();
  const a = fakeHost(relay, "host-aaaa1", K);
  await assert.rejects(relay.call(K, { op: "tabs", session: null }, 1_000), isCode("timeout"));
  const p = relay.call(K, { op: "tabs", session: null }, 5_000);
  await tick();
  assert.equal(a.pushed.length, 2, "하나뿐인 화면에 안 밀었다");
  relay.reply(K, "host-aaaa1", { id: a.pushed[1].data.id, ok: true, result: 1 });
  assert.equal(await p, 1);
});

test("DR5 세션 탭을 쥔 화면은 한 번의 침묵엔 그대로(살아 있어도 한 번은 걸린다) · 두 번 연달아면 다른 화면으로", async () => {
  const { relay, b } = await silentRig();
  relay.setState(K, "host-bbbb2", { sessions: [] });
  // a 가 세션 탭을 쥐었다는 보고는 «말» 이라 침묵을 푼다 — 그래서 보고 뒤에 다시 한도를 넘긴다
  relay.setState(K, "host-aaaa1", { sessions: ["box-s-12345678"] });
  await assert.rejects(relay.call(K, { op: "read", session: "box-s-12345678" }, 1_000), isCode("timeout"));
  assert.equal(relay.pick(K, "box-s-12345678")?.id, "host-aaaa1", "한 번 늦은 세션 화면을 곧바로 버렸다 — 다음 이동이 다른 컴퓨터에 갈라진 탭을 만든다");
  assert.equal(relay.pick(K, null)?.id, "host-bbbb2", "세션 없는 명령은 한 번의 침묵에도 다른 화면으로 가야 한다");
  await assert.rejects(relay.call(K, { op: "read", session: "box-s-12345678" }, 1_000), isCode("timeout"));
  assert.equal(relay.pick(K, "box-s-12345678")?.id, "host-bbbb2", "두 번 연달아 말 없는 세션 화면이 여전히 이겼다");
  assert.equal(b.pushed.length, 0);
  relay.setState(K, "host-aaaa1", { active_at: Date.now() });
  assert.equal(relay.pick(K, "box-s-12345678")?.id, "host-aaaa1", "다시 말한 뒤에도 침묵 횟수가 남았다");
});

test("DR7·DR8 한도 안에 답하면 침묵 아님 · 다른 열쇠의 화면이 같은 id 로 답해도 침묵은 안 풀린다", async () => {
  const relay = new BrowserRelay();
  const a = fakeHost(relay, "host-aaaa1", K);
  const p = relay.call(K, { op: "tabs", session: null }, 5_000);
  await tick();
  relay.reply(K, "host-aaaa1", { id: a.pushed[0].data.id, ok: true, result: 1 });
  await p;
  assert.equal(relay.hostsFor(K)[0].silent, false, "제때 답한 화면이 침묵으로 찍혔다");
  const { relay: r2, a: a2 } = await silentRig();
  const OTHER = relayKey("ws-b", "mallory");
  assert.equal(r2.reply(OTHER, "host-aaaa1", { id: a2.pushed[0].data.id, ok: true }), false);
  assert.equal(r2.pick(K, null)?.id, "host-bbbb2", "남의 열쇠로 온 답이 침묵을 풀었다");
});


// ── 컴퓨터가 여럿일 때(#6211) — 상민 2026-12-14 «데스크탑 앱 2개이상 붙어있을때 웹브라우저가 자동으로 가장 마지막 세션 붙은 노드로 라우팅되는 문제» ──
//  사양 엣지 표 — 행마다 시험이 있다(★ = 고치기 전 코드에서 빨간불이어야 하는 행)
//   P1 ★ 한 번 간 컴퓨터를 그 세션이 계속 쓴다 — 사람이 다른 컴퓨터 창을 앞에 두고 만져도 따라가지 않는다
//   P2 ★ AI 가 computer 로 고르면 그 컴퓨터로 가고, 그 세션의 다음 명령도 그 컴퓨터로 간다
//   P3 모르는 이름이면 no_computer — 연결된 컴퓨터 이름을 함께 주고, 아무 화면에도 밀지 않는다
//   P4 부분 일치는 하나로만 걸릴 때 받는다(둘 이상이면 no_computer)
//   P5 ★ 고른 컴퓨터의 화면이 방금 끊겼다가 같은 컴퓨터로 다시 붙으면 그리로 간다(다른 컴퓨터로 새지 않는다)
//   P6 ★ 고른 컴퓨터가 끊긴 지 오래면 — 남은 컴퓨터가 몇 대든(하나뿐이어도) computer_gone(이름을 준다) · AI 가 computer 로 고르면 그때 그리로 간다(#6921 에 뒤집힘 — 종전: 하나뿐이면 그리로 옮기고 moved_from)
//   P19 ★ 서버가 다시 떠 기억이 비면 — 적어 둔 컴퓨터를 되살려 기다린다. 먼저 붙은 다른 컴퓨터로 가지 않는다(#6921)
//   P20 적어 둔 컴퓨터가 끝내 안 붙으면 computer_gone · 적어 둔 것이 없거나 읽기가 실패하면 종전처럼 고른다
//   P21 컴퓨터가 바뀔 때만 적는다 · 엿보기 · 표시 없는 옛 화면은 적지 않는다
//   P7 새 세션의 첫 명령은 사람이 만진 컴퓨터로 — AI 가 마지막으로 일한 컴퓨터가 따로 있어도(#5999 · 2026-12-15 에 뒤집힘 — 종전: AI 가 마지막으로 일한 컴퓨터로)
//   P7b 사람이 만진 시각을 모르면 — 다른 컴퓨터 창이 앞에 있어도 AI 가 마지막으로 일한 컴퓨터로(종전 P7 에서 남는 부분)
//   P8 그 세션 탭(페이지)이 있는 컴퓨터가 «AI 가 마지막으로 일한 컴퓨터» 보다 먼저다
//   P9 엿보기(host — browser_status 가 컴퓨터마다 묻는 것)는 그 세션이 쓰는 컴퓨터도 마지막 컴퓨터도 바꾸지 않는다
//   P10 세션 밖 명령은 컴퓨터를 묶지 않는다
//   P11 한 화면이 도중에 다른 컴퓨터 id 로 말을 바꾸면 받지 않는다
//   P12 컴퓨터 표시 거르기 — id 꼴 · 이름의 제어 문자와 길이 · 노드 · 열쇠 번호 꼴
//   P13 이름 — 표시가 없으면 «맥 컴퓨터 abcd» · 이름이 겹치면 id 꼬리를 붙여 가른다 · 진단에 컴퓨터 칸이 실린다
//   P14 컴퓨터가 여럿일 때의 시간 초과 문구는 다른 컴퓨터를 고를 수 있다고 알린다
//   P15 컴퓨터 표시가 없는 옛 화면은 저절로 묶지 않는다(화면 id 는 다시 실으면 바뀐다)
//   P16 표시 없이 붙은 화면을 AI 가 골랐다가 그 화면이 나중에 컴퓨터 표시를 알리면 — 그 세션의 컴퓨터가 그 컴퓨터로 옮겨진다(끊긴 것으로 보지 않는다)
//   P17 남의 화면이 같은 컴퓨터 id 를 대도 내 컴퓨터 이름 · 끊긴 시각이 바뀌지 않는다(사람마다 따로)
//   P18 한 사람의 세션이 아무리 많아도 남의 세션이 쓰는 컴퓨터 기억을 밀어내지 않는다
const S1 = "box-s-11111111";
const S2 = "box-s-22222222";
const MINI = { id: "c-mini-0000000001", name: "laibeulliui-Macmini", node: "laibeulliui-macmini", vault_key: "aaaaaaaaaaaaaaaaaaaaaaaa" };
const BOOK = { id: "c-book-0000000002", name: "Sangmin-MacBookAir", vault_key: "bbbbbbbbbbbbbbbbbbbbbbbb" };
const BOOK2 = { id: "c-book-0000000003", name: "Other-MacBookPro" };
function compHost(relay: BrowserRelay, id: string, computer: ComputerReport, platform = "darwin") {
  const pushed: Pushed[] = [];
  const detach = relay.attach({ id, key: K, push: (event, data) => { pushed.push({ event, data: data as BrowserCmd }); return true; }, end: () => {}, info: { app: "0.1.450", platform, computer } });
  return { pushed, detach, id };
}
/** 밀린 마지막 명령에 ok 로 답한다. */
function answer(relay: BrowserRelay, h: { pushed: Pushed[]; id: string }, result: unknown = { ok: 1 }): void {
  const last = h.pushed[h.pushed.length - 1];
  assert.ok(last, `${h.id} 에 밀린 명령이 없다`);
  assert.equal(relay.reply(K, h.id, { id: last.data.id, ok: true, result }), true);
}
async function sendAnswered(relay: BrowserRelay, cmd: Parameters<BrowserRelay["send"]>[1], hosts: Array<{ pushed: Pushed[]; id: string }>) {
  const before = hosts.map((h) => h.pushed.length);
  const p = relay.send(K, cmd, 5_000);
  await tick();
  const got = hosts.findIndex((h, i) => h.pushed.length > before[i]);
  assert.ok(got >= 0, "어느 화면에도 밀리지 않았다");
  answer(relay, hosts[got]);
  const d = await p;
  return { d, to: hosts[got].id };
}

test("P1 ★ 한 번 간 컴퓨터를 그 세션이 계속 쓴다 — 사람이 다른 컴퓨터 창을 앞에 두고 만져도 따라가지 않는다", async () => {
  let now = 1_000_000;
  const relay = new BrowserRelay({ now: () => now });
  const mini = compHost(relay, "host-mini-1", MINI);
  now += 10;
  const book = compHost(relay, "host-book-1", BOOK);
  relay.setState(K, mini.id, { focused: true });
  const first = await sendAnswered(relay, { op: "navigate", session: S1, args: { url: "https://mail.google.com" } }, [mini, book]);
  assert.equal(first.to, mini.id, "전제: 첫 명령이 앞 창(맥미니)으로 가야 한다");
  //  사람이 맥북 창을 앞에 두고 만진다(창이 앞으로 · 방금 만짐 · 맥미니는 뒤로)
  now += 1_000;
  relay.setState(K, mini.id, { focused: false });
  relay.setState(K, book.id, { focused: true, active_at: now });
  for (let i = 0; i < 3; i++) {
    const r = await sendAnswered(relay, { op: "read", session: S1 }, [mini, book]);
    assert.equal(r.to, mini.id, `★ ${i + 1}번째 명령이 사람이 앞에 둔 다른 컴퓨터(맥북)로 갔다 — 로그인해 둔 브라우저를 두고 옮겨 간다`);
  }
  assert.equal(relay.pick(K, S1)?.name, MINI.name);
  assert.deepEqual(relay.pinnedComputer(K, S1), { id: MINI.id, name: MINI.name });
});

test("P2 ★ AI 가 computer 로 고르면 그 컴퓨터로 가고, 그 세션의 다음 명령도 그리로 간다", async () => {
  const relay = new BrowserRelay();
  const mini = compHost(relay, "host-mini-1", MINI);
  const book = compHost(relay, "host-book-1", BOOK);
  await sendAnswered(relay, { op: "read", session: S1 }, [mini, book]);
  const chosen = await sendAnswered(relay, { op: "navigate", session: S1, computer: BOOK.name }, [mini, book]);
  assert.equal(chosen.to, book.id, "★ 고른 컴퓨터로 가지 않았다");
  assert.equal(chosen.d.host.name, BOOK.name, "간 곳의 이름이 결과에 실리지 않았다");
  const next = await sendAnswered(relay, { op: "read", session: S1 }, [mini, book]);
  assert.equal(next.to, book.id, "★ 고른 뒤의 명령이 그 컴퓨터로 가지 않았다");
  //  id · 노드로도 고른다(대소문자 무시)
  assert.equal((await sendAnswered(relay, { op: "read", session: S1, computer: MINI.id }, [mini, book])).to, mini.id, "컴퓨터 id 로 못 고른다");
  assert.equal((await sendAnswered(relay, { op: "read", session: S1, computer: BOOK.name.toUpperCase() }, [mini, book])).to, book.id, "대소문자가 다르면 못 고른다");
  assert.equal((await sendAnswered(relay, { op: "read", session: S1, computer: MINI.node }, [mini, book])).to, mini.id, "노드 이름으로 못 고른다");
});

test("P3 모르는 이름이면 no_computer — 연결된 컴퓨터 이름을 주고 아무 화면에도 밀지 않는다", async () => {
  const relay = new BrowserRelay();
  const mini = compHost(relay, "host-mini-1", MINI);
  const book = compHost(relay, "host-book-1", BOOK);
  await assert.rejects(relay.send(K, { op: "read", session: S1, computer: "사무실 윈도우" }, 5_000), (e: unknown) =>
    isCode("no_computer")(e) && (e as Error).message.includes(MINI.name) && (e as Error).message.includes(BOOK.name));
  assert.deepEqual([mini.pushed.length, book.pushed.length], [0, 0], "모르는 이름인데 어딘가로 밀었다");
  assert.equal(relay.pinnedComputer(K, S1), null, "실패한 고르기가 컴퓨터를 묶었다");
});

test("P4 부분 일치는 하나로만 걸릴 때 받는다", async () => {
  const relay = new BrowserRelay();
  const mini = compHost(relay, "host-mini-1", MINI);
  const book = compHost(relay, "host-book-1", BOOK);
  const book2 = compHost(relay, "host-book-2", BOOK2);
  assert.equal((await sendAnswered(relay, { op: "read", session: S1, computer: "macmini" }, [mini, book, book2])).to, mini.id, "하나로 걸리는 부분 일치를 못 받았다");
  await assert.rejects(relay.send(K, { op: "read", session: S1, computer: "macbook" }, 5_000), isCode("no_computer"), "둘로 걸리는 부분 일치를 받았다");
});

test("P5 ★ 고른 컴퓨터의 화면이 방금 끊겼다가 같은 컴퓨터로 다시 붙으면 그리로 간다(다른 컴퓨터로 새지 않는다)", async () => {
  let now = 5_000_000;
  const relay = new BrowserRelay({ now: () => now });
  const mini = compHost(relay, "host-mini-1", MINI);
  const book = compHost(relay, "host-book-1", BOOK);
  await sendAnswered(relay, { op: "read", session: S1, computer: MINI.name }, [mini, book]);
  mini.detach();   // 화면을 다시 싣는다 — 새 화면 id, 같은 컴퓨터
  now += 2_000;
  const p = relay.send(K, { op: "read", session: S1 }, 5_000);
  await tick();
  assert.equal(book.pushed.length, 0, "★ 고른 컴퓨터가 다시 실리는 사이 명령이 다른 컴퓨터(맥북)로 샜다");
  const again = compHost(relay, "host-mini-2", MINI);
  await tick();
  assert.equal(again.pushed.length, 1, "다시 붙은 같은 컴퓨터로 가지 않았다");
  answer(relay, again);
  assert.equal((await p).host.id, "host-mini-2");
});

//  (#6921 · 2026-12-29) 뜻이 바뀐 시험 — 종전 P6 은 «남은 컴퓨터가 하나면 그리로 옮기고 moved_from» 을 단언했다. 외부 앱 연결을 재던 중
//   고른 컴퓨터가 끊기자 명령이 하나 남은 다른 컴퓨터로 갔고, 그 브라우저에 로그인돼 있던 다른 노션 계정으로 [계속하기] 가 눌렸다.
test("P6 ★ 고른 컴퓨터가 끊긴 지 오래 — 남은 컴퓨터가 하나뿐이어도 옮기지 않고 computer_gone · computer 로 고르면 그때 간다", async () => {
  let now = 9_000_000;
  const relay = new BrowserRelay({ now: () => now });
  const mini = compHost(relay, "host-mini-1", MINI);
  const book = compHost(relay, "host-book-1", BOOK);
  const book2 = compHost(relay, "host-book-2", BOOK2);
  await sendAnswered(relay, { op: "read", session: S1, computer: MINI.name }, [mini, book, book2]);
  mini.detach();
  now += RECENT_GONE_MS + 1;
  await assert.rejects(relay.send(K, { op: "read", session: S1 }, 5_000), (e: unknown) =>
    isCode("computer_gone")(e) && (e as Error).message.includes(MINI.name) && (e as Error).message.includes(BOOK.name) && (e as Error).message.includes(BOOK2.name),
  "★ 고른 컴퓨터가 없는데 다른 컴퓨터 둘 중 하나로 몰래 옮겼다(또는 이름을 안 줬다)");
  assert.deepEqual([book.pushed.length, book2.pushed.length], [0, 0]);
  book2.detach();
  await assert.rejects(relay.send(K, { op: "act", session: S1 }, 1_000), (e: unknown) =>
    isCode("computer_gone")(e) && (e as Error).message.includes(MINI.name) && (e as Error).message.includes(BOOK.name),
  "★ 하나 남은 다른 컴퓨터로 명령이 갔다 — 그 브라우저에 로그인된 다른 계정으로 일이 벌어진다");
  assert.equal(book.pushed.length, 0, "★ 거절하면서도 하나 남은 컴퓨터로 밀었다");
  assert.equal(relay.pinnedComputer(K, S1)?.id, MINI.id, "거절한 명령이 그 세션의 컴퓨터를 바꿨다");
  //  AI 가 이름으로 고르면 그 컴퓨터로 간다 · 그 뒤로는 그 컴퓨터를 쓴다
  assert.equal((await sendAnswered(relay, { op: "read", session: S1, computer: BOOK.name }, [book])).to, book.id);
  assert.equal((await sendAnswered(relay, { op: "read", session: S1 }, [book])).to, book.id);
});

//  (#5999 · 2026-12-15) 뜻이 바뀐 시험 — 종전 P7 은 «사람이 맥북 창을 앞에 두고 만져도(focused:true · active_at) 새 세션은 AI 가 마지막으로
//   일한 맥미니로» 를 단언했다. 결정이 그 순서를 뒤집었다: 사람이 만진 컴퓨터가 먼저다. P7 은 뒤집힌 기대로 고치고(= 머리 표의 H2 와 같은
//   상황을 #6211 묶음 자리에서 한 번 더 본다), 종전 뜻 가운데 남는 부분 — 사람이 만진 시각을 모를 때는 «창이 앞에 있다» 만으로 AI 가
//   마지막으로 일한 컴퓨터를 못 이긴다 — 은 P7b 로 남긴다.
test("P7 새 세션의 첫 명령은 사람이 만진 컴퓨터로 — AI 가 마지막으로 일한 컴퓨터가 따로 있어도(2026-12-15 에 뒤집힘)", async () => {
  let now = 2_000_000;
  const relay = new BrowserRelay({ now: () => now });
  const mini = compHost(relay, "host-mini-1", MINI);
  const book = compHost(relay, "host-book-1", BOOK);
  await sendAnswered(relay, { op: "read", session: S1, computer: MINI.name }, [mini, book]);
  now += 1_000;
  relay.setState(K, book.id, { focused: true, active_at: now });
  assert.equal(relay.pick(K, S2)?.computer, BOOK.id, "새 세션이 사람이 만진 컴퓨터를 두고 AI 가 마지막으로 일한 컴퓨터로 간다");
  assert.equal((await sendAnswered(relay, { op: "read", session: S2 }, [mini, book])).to, book.id);
});

test("P7b 사람이 만진 시각을 모르면 — 다른 컴퓨터 창이 앞에 있어도 새 세션은 AI 가 마지막으로 일한 컴퓨터로", async () => {
  let now = 2_000_000;
  const relay = new BrowserRelay({ now: () => now });
  const mini = compHost(relay, "host-mini-1", MINI);
  const book = compHost(relay, "host-book-1", BOOK);
  await sendAnswered(relay, { op: "read", session: S1, computer: MINI.name }, [mini, book]);
  now += 1_000;
  relay.setState(K, book.id, { focused: true });   // 창이 앞에 있다는 보고뿐 — 사람이 만졌다는 보고는 없다
  assert.equal(relay.pick(K, S2)?.computer, MINI.id, "«창이 앞에 있다» 만으로 AI 가 그동안 일하던(로그인해 둔) 컴퓨터를 앞질렀다");
  assert.equal((await sendAnswered(relay, { op: "read", session: S2 }, [mini, book])).to, mini.id);
});

test("P8 그 세션 탭(페이지)이 있는 컴퓨터가 «AI 가 마지막으로 일한 컴퓨터» 보다 먼저다", async () => {
  const relay = new BrowserRelay();
  const mini = compHost(relay, "host-mini-1", MINI);
  const book = compHost(relay, "host-book-1", BOOK);
  await sendAnswered(relay, { op: "read", session: S1, computer: MINI.name }, [mini, book]);
  relay.setState(K, book.id, { sessions: [S2] });
  assert.equal((await sendAnswered(relay, { op: "read", session: S2 }, [mini, book])).to, book.id, "그 세션 페이지가 열린 컴퓨터를 두고 다른 컴퓨터로 갔다");
});

test("P9 엿보기(host)는 그 세션이 쓰는 컴퓨터도 마지막 컴퓨터도 바꾸지 않는다", async () => {
  const relay = new BrowserRelay();
  const mini = compHost(relay, "host-mini-1", MINI);
  const book = compHost(relay, "host-book-1", BOOK);
  await sendAnswered(relay, { op: "read", session: S1, computer: MINI.name }, [mini, book]);
  const peek = await sendAnswered(relay, { op: "tabs", session: S1, host: book.id }, [mini, book]);
  assert.equal(peek.to, book.id, "엿보기가 그 화면으로 가지 않았다");
  assert.equal(relay.pinnedComputer(K, S1)?.id, MINI.id, "엿보기가 그 세션의 컴퓨터를 바꿨다");
  assert.equal(relay.pick(K, S2)?.computer, MINI.id, "엿보기가 «마지막으로 일한 컴퓨터» 를 바꿨다");
  await assert.rejects(relay.send(K, { op: "tabs", session: S1, host: "host-gone-9" }, 5_000), isCode("disconnected"));
});

test("P10 세션 밖 명령은 컴퓨터를 묶지 않는다", async () => {
  const relay = new BrowserRelay();
  const mini = compHost(relay, "host-mini-1", MINI);
  const book = compHost(relay, "host-book-1", BOOK);
  await sendAnswered(relay, { op: "read", session: null, computer: BOOK.name }, [mini, book]);
  assert.equal(relay.pinnedComputer(K, null), null);
});

test("P11 한 화면이 도중에 다른 컴퓨터 id 로 말을 바꾸면 받지 않는다", () => {
  const relay = new BrowserRelay();
  compHost(relay, "host-mini-1", MINI);
  relay.setState(K, "host-mini-1", { computer: { ...BOOK } });
  const h = relay.hostsFor(K)[0];
  assert.equal(h.computer, MINI.id, "다른 컴퓨터 id 로 바꿔 끼웠다");
  //  같은 컴퓨터의 이름 · 노드는 고친다
  relay.setState(K, "host-mini-1", { computer: { id: MINI.id, name: "새이름" } });
  assert.equal(relay.hostsFor(K)[0].name, "새이름");
});

test("P12 컴퓨터 표시 거르기", () => {
  assert.equal(cleanComputer({ id: "short" }), null, "짧은 id 를 받았다");
  assert.equal(cleanComputer({ id: "has space id 1234" }), null, "공백 든 id 를 받았다");
  assert.equal(cleanComputer(null), null);
  const c = cleanComputer({ id: "c-ok-123456789", name: "  맥\n미니\u0000" + "x".repeat(100), node: "Bad_Node", vault_key: "zz" });
  assert.ok(c);
  assert.ok(!/[\u0000-\u001f]/.test(c!.name ?? ""), "이름에 제어 문자가 남았다");
  assert.ok((c!.name ?? "").length <= 60, "이름이 길이 상한을 넘었다");
  assert.equal(c!.node, null, "꼴이 틀린 노드를 받았다");
  assert.equal(c!.vault_key, null, "꼴이 틀린 열쇠 번호를 받았다");
  assert.deepEqual(cleanComputer({ id: MINI.id, node: MINI.node, vault_key: MINI.vault_key }), { id: MINI.id, name: null, node: MINI.node, vault_key: MINI.vault_key });
});

test("P13 이름 — 표시가 없으면 «맥 컴퓨터 abcd» · 겹치면 id 꼬리 · 진단에 컴퓨터 칸", () => {
  const relay = new BrowserRelay();
  compHost(relay, "host-x-1", { id: "c-nameless-abcd" }, "darwin");
  compHost(relay, "host-y-1", { id: "c-same-name-0001", name: "MacBook" });
  compHost(relay, "host-z-1", { id: "c-same-name-0002", name: "MacBook" });
  const hs = relay.hostsFor(K);
  const byId = new Map(hs.map((h) => [h.computer, h]));
  assert.equal(byId.get("c-nameless-abcd")?.name, "맥 컴퓨터 abcd");
  assert.equal(byId.get("c-same-name-0001")?.name, "MacBook (0001)");
  assert.equal(byId.get("c-same-name-0002")?.name, "MacBook (0002)");
  assert.equal(new Set(hs.map((h) => h.name)).size, 3, "겹치는 이름이 남았다 — AI 가 골라 줄 수 없다");
});

test("P14 컴퓨터가 여럿일 때 시간 초과 문구는 다른 컴퓨터를 고를 수 있다고 알린다", async () => {
  const relay = new BrowserRelay();
  compHost(relay, "host-mini-1", MINI);
  compHost(relay, "host-book-1", BOOK);
  await assert.rejects(relay.send(K, { op: "read", session: S1, computer: MINI.name }, 1_000), (e: unknown) =>
    isCode("timeout")(e) && (e as Error).message.includes(BOOK.name) && /computer/.test((e as Error).message));
});

test("P15 컴퓨터 표시가 없는 옛 화면은 저절로 묶지 않는다", async () => {
  const relay = new BrowserRelay();
  const a = fakeHost(relay, "host-old-1", K);
  const p = relay.call(K, { op: "read", session: S1 }, 5_000);
  await tick();
  relay.reply(K, "host-old-1", { id: a.pushed[0].data.id, ok: true, result: 1 });
  await p;
  assert.equal(relay.pinnedComputer(K, S1), null, "옛 화면(화면 id)을 그 세션의 컴퓨터로 묶었다 — 다시 실으면 헛것이 된다");
});


test("P16 표시 없이 붙은 화면을 골랐다가 그 화면이 컴퓨터 표시를 알리면 그 세션의 컴퓨터가 옮겨진다", async () => {
  const relay = new BrowserRelay();
  const pushed: Pushed[] = [];
  relay.attach({ id: "host-late-1", key: K, push: (event, data) => { pushed.push({ event, data: data as BrowserCmd }); return true; }, end: () => {}, info: { platform: "darwin" } });
  const book = compHost(relay, "host-book-1", BOOK);
  const late = { pushed, id: "host-late-1" };
  const first = await sendAnswered(relay, { op: "read", session: S1, computer: "맥 컴퓨터 te-1" }, [late, book]);
  assert.equal(first.to, "host-late-1", "전제: 표시 없는 화면을 골랐다");
  relay.setState(K, "host-late-1", { computer: { ...MINI } });
  assert.equal(relay.pinnedComputer(K, S1)?.id, MINI.id, "표시를 알린 뒤 그 세션의 컴퓨터가 화면 id 에 남았다 — 다음 명령이 computer_gone 이 된다");
  assert.equal((await sendAnswered(relay, { op: "read", session: S1 }, [late, book])).to, "host-late-1");
});

test("P17 남의 화면이 같은 컴퓨터 id 를 대도 내 컴퓨터 이름 · 끊긴 시각이 바뀌지 않는다", async () => {
  let now = 7_000_000;
  const relay = new BrowserRelay({ now: () => now });
  const mini = compHost(relay, "host-mini-1", MINI);
  const book = compHost(relay, "host-book-1", BOOK);
  await sendAnswered(relay, { op: "read", session: S1, computer: MINI.name }, [mini, book]);
  mini.detach();
  now += RECENT_GONE_MS + 1;
  //  남(mallory)의 화면이 같은 컴퓨터 id 로 붙었다 떨어진다 — 내 «방금 끊김» 판정이나 이름을 바꾸면 안 된다
  const OTHER = relayKey("ws-a", "mallory");
  const det = relay.attach({ id: "host-mal-1", key: OTHER, push: () => true, end: () => {}, info: { computer: { id: MINI.id, name: "가짜 이름" } } });
  det();
  const book2 = compHost(relay, "host-book-2", BOOK2);
  await assert.rejects(relay.send(K, { op: "read", session: S1 }, 5_000), (e: unknown) =>
    isCode("computer_gone")(e) && (e as Error).message.includes(MINI.name) && !(e as Error).message.includes("가짜 이름"),
  "남의 화면이 내 컴퓨터 이름을 바꿨거나 «방금 끊김» 으로 기다리게 했다");
  assert.deepEqual([book.pushed.length, book2.pushed.length], [0, 0], "고른 컴퓨터가 없는데 다른 컴퓨터로 밀었다");
});

test("P18 한 사람의 세션이 아무리 많아도 남의 세션이 쓰는 컴퓨터 기억을 밀어내지 않는다", async () => {
  const relay = new BrowserRelay();
  const OTHER = relayKey("ws-a", "bob");
  const bobPushed: BrowserCmd[] = [];
  relay.attach({ id: "host-bob-1", key: OTHER, push: (_e, d) => { bobPushed.push(d as BrowserCmd); setImmediate(() => relay.reply(OTHER, "host-bob-1", { id: (d as BrowserCmd).id, ok: true, result: 1 })); return true; }, end: () => {}, info: { computer: { id: "c-bob-000000000001", name: "bob-pc" } } });
  await relay.send(OTHER, { op: "read", session: "box-bob-11111111" }, 5_000);
  //  alice 가 세션을 상한보다 많이 쓴다
  const mini: Pushed[] = [];
  relay.attach({ id: "host-mini-1", key: K, push: (_e, d) => { mini.push({ event: "cmd", data: d as BrowserCmd }); setImmediate(() => relay.reply(K, "host-mini-1", { id: (d as BrowserCmd).id, ok: true, result: 1 })); return true; }, end: () => {}, info: { computer: MINI } });
  for (let i = 0; i < MAX_PINS_PER_KEY + 5; i++) await relay.send(K, { op: "read", session: `box-many-${String(i).padStart(8, "0")}` }, 5_000);
  assert.equal(relay.pinnedComputer(OTHER, "box-bob-11111111")?.id, "c-bob-000000000001", "한 사람의 세션이 남의 기억을 밀어냈다");
  assert.equal(relay.pinnedComputer(K, "box-many-00000000"), null, "그 사람 안에서는 가장 오래된 것부터 잊어야 한다");
  assert.equal(relay.pinnedComputer(K, `box-many-${String(MAX_PINS_PER_KEY + 4).padStart(8, "0")}`)?.id, MINI.id);
});


// ── H. 새 세션의 브라우저는 사람이 가장 최근에 실제로 만진 컴퓨터로(#5999 · 2026-12-15) — 엣지 표는 이 파일 머리 ─────────────────
//  단언은 부작용으로: 어느 화면에 명령이 밀렸나 · 그 세션이 어느 컴퓨터에 묶였나 · 요약의 만진 시각.
const S3 = "box-s-33333333";
/** 시계를 쥔 중계 + 맥북 · 맥미니(맥미니가 나중에 붙는다 — 종전 규칙의 «최근에 붙음» 은 맥미니 편이다).
 *  시계는 실제 같은 값에서 시작한다 — «몇 시간 전에 만짐» 을 빼도 0 아래로 내려가지 않게(0 이하는 «모름» 이다). */
function humanRig(start = 1_790_000_000_000) {
  const clock = { now: start };
  const relay = new BrowserRelay({ now: () => clock.now });
  const book = compHost(relay, "host-book-1", BOOK);
  clock.now += 10;
  const mini = compHost(relay, "host-mini-1", MINI);
  clock.now += 60_000;
  return { relay, clock, book, mini };
}

test("H1 ★ (a) 맥미니는 창이 앞에 떠 있을 뿐 아무도 안 만짐 + 사람이 맥북을 방금 만짐 → 새 세션은 맥북", async () => {
  const { relay, clock, book, mini } = humanRig();
  //  사람이 맥북의 라이블리를 만지고 다른 앱으로 갔다(창은 뒤로)
  relay.setState(K, book.id, { focused: false, active_at: clock.now - 5_000 });
  //  맥미니: 아무도 없지만 라이블리 창이 맨 앞 — 상태를 보고할 때마다 focused:true 다(만졌다는 보고는 없다)
  for (let i = 0; i < 3; i++) { clock.now += 1_000; relay.setState(K, mini.id, { focused: true }); }
  assert.equal(relay.pick(K, S1)?.computer, BOOK.id, "★ 창이 앞에 떠 있을 뿐인 빈 컴퓨터가 사람이 만진 컴퓨터를 이겼다");
  assert.equal((await sendAnswered(relay, { op: "navigate", session: S1, args: { url: "https://example.com" } }, [mini, book])).to, book.id, "★ 명령이 맥북으로 가지 않았다");
  assert.deepEqual([mini.pushed.length, book.pushed.length], [0, 1], "맥미니에도 명령이 밀렸다");
  assert.equal(relay.pinnedComputer(K, S1)?.id, BOOK.id, "그 세션이 맥북에 묶이지 않았다");
});

test("H2 ★ (b) AI 가 마지막으로 쓴 컴퓨터가 맥미니 + 사람이 맥북을 만짐 → 새 세션은 맥북 · 이미 정해진 세션은 그대로", async () => {
  const { relay, clock, book, mini } = humanRig();
  //  AI 가 다른 세션(S1)으로 맥미니에서 일해 왔다
  assert.equal((await sendAnswered(relay, { op: "read", session: S1, computer: MINI.name }, [mini, book])).to, mini.id, "전제: S1 은 맥미니");
  clock.now += 1_000;
  relay.setState(K, book.id, { focused: true, active_at: clock.now });
  assert.equal((await sendAnswered(relay, { op: "read", session: S2 }, [mini, book])).to, book.id, "★ 새 세션이 사람이 만진 맥북이 아니라 AI 가 마지막으로 쓴 맥미니로 갔다");
  assert.equal(relay.pinnedComputer(K, S2)?.id, BOOK.id);
  assert.equal((await sendAnswered(relay, { op: "read", session: S1 }, [mini, book])).to, mini.id, "이미 맥미니로 정해진 세션이 사람을 따라 옮겨 갔다");
});

test("H3 ★ (c) 서버가 다시 떠 두 화면이 새로 붙음 — 붙은 순서가 사람과 반대여도 사람이 만진 쪽", async () => {
  //  새 중계(= 다시 뜬 서버). 사람이 쓰던 맥북이 먼저 붙고, 아무도 없는 맥미니가 나중에 붙는다 — 붙은 순서만 보면 맥미니다.
  const one = humanRig();
  const touched = one.clock.now - 3_600_000;   // 사람이 맥북을 만진 것은 서버가 다시 뜨기 한 시간 전이다
  one.relay.setState(K, one.book.id, { focused: false, active_at: touched });
  one.relay.setState(K, one.mini.id, { focused: true });   // 맥미니는 만진 적이 없어 만진 시각을 보내지 않는다
  assert.equal((await sendAnswered(one.relay, { op: "read", session: S1 }, [one.mini, one.book])).to, one.book.id, "★ 나중에 붙은(창이 앞인) 빈 컴퓨터가 사람이 만진 컴퓨터를 이겼다");
  assert.equal(one.relay.hostsFor(K).find((h) => h.computer === BOOK.id)?.active_at, touched, "다시 붙은 화면의 만진 시각이 붙은 시각으로 바뀌었다");
  //  둘 다 만진 적이 있다 — 맥미니를 만진 것이 더 오래전이다. 붙은 순서(맥미니가 나중)가 아니라 만진 순서를 따른다.
  const two = humanRig();
  two.relay.setState(K, two.book.id, { active_at: two.clock.now - 3_600_000 });
  two.relay.setState(K, two.mini.id, { focused: true, active_at: two.clock.now - 7_200_000 });
  assert.equal((await sendAnswered(two.relay, { op: "read", session: S1 }, [two.mini, two.book])).to, two.book.id, "★ 만진 순서가 아니라 붙은 순서를 따랐다");
});

test("H4 ★ (d) AI 가 맥미니 탭을 움직여 맥미니가 상태를 보고해도(focused:true) 사람이 만진 맥북 그대로", async () => {
  const { relay, clock, book, mini } = humanRig();
  const miniTouched = clock.now - 7_200_000;    // 맥미니를 사람이 만진 것은 두 시간 전
  relay.setState(K, mini.id, { focused: true, active_at: miniTouched });
  relay.setState(K, book.id, { focused: false, active_at: clock.now - 60_000 });   // 맥북은 1분 전
  //  AI 가 S1 으로 맥미니에서 일한다 — 탭이 바뀔 때마다 맥미니가 상태를 보고한다(창은 앞 · 만진 시각은 옛 값 그대로 · 쥔 세션이 바뀜)
  await sendAnswered(relay, { op: "navigate", session: S1, computer: MINI.name }, [mini, book]);
  for (let i = 0; i < 5; i++) { clock.now += 2_000; relay.setState(K, mini.id, { focused: true, active_at: miniTouched, sessions: [S1] }); }
  assert.equal(relay.hostsFor(K).find((h) => h.computer === MINI.id)?.active_at, miniTouched, "★ 상태 보고가 왔다는 것만으로 맥미니의 만진 시각이 올랐다");
  assert.equal(relay.pick(K, S2)?.computer, BOOK.id, "★ AI 가 탭을 움직여 난 보고가 맥미니를 «사람이 만진 컴퓨터» 로 만들었다");
  assert.equal((await sendAnswered(relay, { op: "read", session: S2 }, [mini, book])).to, book.id);
});

test("H5 (e) 만진 시각을 둘 다 모름 → AI 가 마지막으로 쓴 컴퓨터 · 그것도 없으면 창이 앞에 있는 화면", async () => {
  const { relay, book, mini } = humanRig();
  //  AI 가 쓴 적도 없다 — 창이 앞에 있는 화면
  relay.setState(K, book.id, { focused: true });
  assert.equal(relay.pick(K, S1)?.computer, BOOK.id, "만진 시각도 AI 가 쓴 곳도 모르는데 앞 창으로 가지 않았다");
  //  AI 가 맥미니를 썼다 — 맥북 창이 앞에 있어도 맥미니
  await sendAnswered(relay, { op: "read", session: S1, computer: MINI.name }, [mini, book]);
  assert.deepEqual(relay.hostsFor(K).map((h) => h.active_at), [0, 0], "전제: 만진 시각은 둘 다 모른다(0)");
  assert.equal((await sendAnswered(relay, { op: "read", session: S2 }, [mini, book])).to, mini.id, "만진 시각을 모를 때 AI 가 마지막으로 쓴 컴퓨터로 가지 않았다");
});

test("H6 (f) 만진 시각이 같음 → 같은 순서(AI 가 마지막으로 쓴 ≫ 앞 창 ≫ 최근에 붙음)", async () => {
  const { relay, clock, book, mini } = humanRig();
  const same = clock.now - 1_000;
  relay.setState(K, book.id, { active_at: same });
  relay.setState(K, mini.id, { active_at: same });
  assert.equal(relay.pick(K, S1)?.computer, MINI.id, "같은 시각 · 다른 것도 같으면 최근에 붙은 쪽(맥미니)이어야 한다");
  relay.setState(K, book.id, { focused: true });
  assert.equal(relay.pick(K, S1)?.computer, BOOK.id, "같은 시각이면 창이 앞에 있는 쪽이어야 한다");
  await sendAnswered(relay, { op: "read", session: S1, computer: MINI.name }, [mini, book]);
  assert.equal((await sendAnswered(relay, { op: "read", session: S2 }, [mini, book])).to, mini.id, "같은 시각이면 AI 가 마지막으로 쓴 컴퓨터가 앞 창보다 먼저여야 한다");
});

//  H7 (g) 한 번 정해진 세션은 사람이 다른 컴퓨터를 만져도 그대로 — 위의 P1(종전 시험 그대로)이 이 행이다.

test("H8 (h) computer 로 고르면 — 사람이 다른 컴퓨터를 방금 만졌어도 고른 컴퓨터로 · 다음 명령도", async () => {
  const { relay, clock, book, mini } = humanRig();
  relay.setState(K, book.id, { focused: true, active_at: clock.now });
  assert.equal((await sendAnswered(relay, { op: "navigate", session: S1, computer: MINI.name }, [mini, book])).to, mini.id, "고른 컴퓨터로 가지 않았다");
  clock.now += 1_000;
  relay.setState(K, book.id, { focused: true, active_at: clock.now });
  assert.equal((await sendAnswered(relay, { op: "read", session: S1 }, [mini, book])).to, mini.id, "고른 뒤의 명령이 사람이 만진 컴퓨터로 옮겨 갔다");
});

test("H9a ★ (i) 옛 판 앱 — focused 만 오고 active_at 이 없으면 만진 시각은 «모름» 그대로(사람이 만진 쪽을 못 앞지른다)", () => {
  const { relay, clock, book, mini } = humanRig();
  relay.setState(K, book.id, { focused: false, active_at: clock.now - 600_000 });
  clock.now += 5_000;
  assert.equal(relay.setState(K, mini.id, { focused: true }), true, "보고를 받지 않았다");
  const m = relay.hostsFor(K).find((h) => h.computer === MINI.id);
  assert.equal(m?.focused, true, "창이 앞에 있다는 보고가 반영되지 않았다");
  assert.equal(m?.active_at, 0, "★ focused:true 보고만으로 만진 시각이 생겼다");
  assert.equal(relay.pick(K, S1)?.computer, BOOK.id, "★ focused 만 보고한 화면이 사람이 만진 화면을 앞질렀다");
});

test("H9b (i) 옛 판 앱 — active_at 이 미래 시각이면 지금으로 잘라 받는다(오류 없음)", () => {
  const { relay, clock, book, mini } = humanRig();
  relay.setState(K, book.id, { active_at: clock.now - 1_000 });
  assert.equal(relay.setState(K, mini.id, { active_at: clock.now + 10 ** 9 }), true);
  assert.equal(relay.hostsFor(K).find((h) => h.computer === MINI.id)?.active_at, clock.now, "미래 시각이 지금을 넘었다(또는 버려졌다)");
  assert.equal(relay.pick(K, S1)?.computer, MINI.id, "지금으로 자른 시각이 그보다 먼저 만진 화면을 못 이겼다");
});

test("H9c ★ (i) 옛 판 앱 — active_at 이 수가 아니거나 0 · 음수면 버린다(«모름» 그대로 · 오류 없음)", () => {
  const { relay, clock, book, mini } = humanRig();
  relay.setState(K, book.id, { active_at: clock.now - 600_000 });
  for (const bad of ["1790000000000", NaN, Infinity, -Infinity, 0, -5, null, {}]) {
    assert.equal(relay.setState(K, mini.id, { focused: true, active_at: bad as unknown as number }), true, `보고를 받지 않았다(${String(bad)})`);
    assert.equal(relay.hostsFor(K).find((h) => h.computer === MINI.id)?.active_at, 0, `★ 못 쓰는 값(${String(bad)})이 만진 시각이 됐다`);
  }
  assert.equal(relay.pick(K, S1)?.computer, BOOK.id, "★ 못 쓰는 값을 보낸 화면이 사람이 만진 화면을 앞질렀다");
  //  제대로 된 값은 그 뒤에도 받는다
  relay.setState(K, mini.id, { active_at: clock.now });
  assert.equal(relay.pick(K, S1)?.computer, MINI.id, "못 쓰는 값을 받은 뒤 제대로 된 값을 못 받는다");
});

test("H10 ★ 화면이 다시 붙은 것은 만진 것이 아니다 — 아무도 없는 컴퓨터가 방금 다시 붙어도 사람이 만진 쪽", async () => {
  const { relay, clock, book, mini } = humanRig();
  relay.setState(K, book.id, { focused: false, active_at: clock.now - 1_800_000 });   // 사람이 맥북을 만진 것은 30분 전
  //  맥미니의 화면이 다시 실린다(새 화면 id · 같은 컴퓨터) — 그 뒤 같은 화면 id 로 줄만 다시 붙기도 한다
  mini.detach();
  clock.now += 5_000;
  const again = compHost(relay, "host-mini-2", MINI);
  relay.setState(K, again.id, { focused: true });
  assert.equal(relay.pick(K, S1)?.computer, BOOK.id, "★ 방금 다시 붙은 빈 컴퓨터가 사람이 만진 컴퓨터를 이겼다");
  clock.now += 5_000;
  const third = compHost(relay, "host-mini-2", MINI);   // 같은 화면 id 로 재접속
  relay.setState(K, third.id, { focused: true });
  assert.equal((await sendAnswered(relay, { op: "read", session: S1 }, [third, book])).to, book.id, "★ 재접속한 빈 컴퓨터로 명령이 갔다");
  assert.equal(relay.hostsFor(K).find((h) => h.computer === MINI.id)?.active_at, 0, "붙은 시각이 만진 시각으로 적혔다");
});

test("H11 ★ 만진 시각을 한쪽만 안다 — 모르는 쪽이 AI 가 마지막으로 쓴 컴퓨터이고 창도 앞이어도 아는 쪽", async () => {
  const { relay, clock, book, mini } = humanRig();
  await sendAnswered(relay, { op: "read", session: S1, computer: MINI.name }, [mini, book]);   // AI 가 마지막으로 쓴 컴퓨터 = 맥미니
  relay.setState(K, mini.id, { focused: true });                                                  // 창도 앞 — 만진 시각은 모른다
  relay.setState(K, book.id, { focused: false, active_at: clock.now - 3_600_000 });               // 맥북만 안다
  assert.equal((await sendAnswered(relay, { op: "read", session: S2 }, [mini, book])).to, book.id, "★ 만진 시각을 아는 쪽을 두고 모르는 쪽으로 갔다");
  //  거꾸로 — 맥미니만 알면 맥미니(맥북은 새로 붙어 아직 모른다)
  const r = humanRig();
  r.relay.setState(K, r.mini.id, { active_at: r.clock.now - 3_600_000 });
  r.relay.setState(K, r.book.id, { focused: true });
  assert.equal(r.relay.pick(K, S3)?.computer, MINI.id, "★ 아는 쪽(맥미니)을 두고 앞 창(맥북)으로 갔다");
});

test("H12 ★ (경계) 만진 시각이 1ms 라도 늦은 쪽 — 다른 쪽이 AI 가 마지막으로 쓴 컴퓨터이고 창도 앞이어도", async () => {
  const { relay, clock, book, mini } = humanRig();
  await sendAnswered(relay, { op: "read", session: S1, computer: MINI.name }, [mini, book]);
  const t = clock.now - 10_000;
  relay.setState(K, mini.id, { focused: true, active_at: t });
  relay.setState(K, book.id, { focused: false, active_at: t + 1 });
  assert.equal(relay.pick(K, S2)?.computer, BOOK.id, "★ 1ms 늦게 만진 쪽이 이기지 못했다");
  //  1ms 앞서면 진다
  const r = humanRig();
  const u = r.clock.now - 10_000;
  r.relay.setState(K, r.mini.id, { active_at: u });
  r.relay.setState(K, r.book.id, { focused: true, active_at: u - 1 });
  assert.equal(r.relay.pick(K, S2)?.computer, MINI.id, "★ 1ms 먼저 만진 쪽이 (창이 앞이라고) 이겼다");
});

test("H13 만진 시각은 뒤로 가지 않는다 — 더 옛 시각을 다시 보고해도 그대로", () => {
  const { relay, clock, book, mini } = humanRig();
  const t = clock.now - 1_000;
  relay.setState(K, book.id, { active_at: t });
  relay.setState(K, mini.id, { active_at: t - 500 });
  relay.setState(K, book.id, { active_at: t - 900 });   // 옛 값이 늦게 닿았다
  assert.equal(relay.hostsFor(K).find((h) => h.computer === BOOK.id)?.active_at, t, "만진 시각이 뒤로 갔다");
  assert.equal(relay.pick(K, S1)?.computer, BOOK.id);
});

// ── RS. 스트림이 끊겼다 이어져도 기다리던 명령을 잃지 않는다(#6584) ──────────────────────────────
//  2026-12-28 QA 실측: 앞단이 응답 하나를 120초로 묶어 스트림이 2분마다 끊겼고, 그때마다 기다리던 로그인 넘김이 실패하고 다시 붙는 1초 사이의
//   누르기가 «데스크톱 앱이 없습니다» 로 실패했다.
//   RS1 ★ 이어받을 줄 아는 화면이 끊겼다 같은 id 로 붙으면 그 명령이 다시 밀리고(같은 id · 남은 시간) 답이 호출을 푼다
//   RS2 ★ 끊긴 동안 POST 로 온 답도 받는다
//   RS3   이어받을 줄 모르는 옛 화면은 종전대로 곧바로 실패한다(E7)
//   RS4 ★ 화면이 하나도 없어도 방금 끊긴 것이면 다시 붙기를 기다렸다 보낸다 · 오래됐으면 곧바로 no_host
//   RS5   화면 id 가 바뀌어 붙으면(페이지를 다시 실었다) 넘겨받지 않고 유예 뒤 disconnected
const PC: ComputerReport = { id: "pc-aaaaaaaa", name: "맥북" };
function resumable(relay: BrowserRelay, id: string, resume = true) {
  const pushed: BrowserCmd[] = [];
  const detach = relay.attach({ id, key: K, push: (_e, d) => { pushed.push(d as BrowserCmd); return true; }, end: () => { /* noop */ }, info: { resume, computer: PC } });
  return { pushed, detach };
}
test("RS1 ★ 끊겼다 같은 화면으로 이어지면 명령이 살아 있다", async () => {
  const relay = new BrowserRelay();
  const a = resumable(relay, "host-rs-0001");
  const p = relay.call(K, { op: "handoff", session: "s1" }, 60_000);
  await tick();
  a.detach();
  assert.equal(relay.pendingCount(), 1, "★ 줄이 끊기자마자 명령을 버렸다");
  const b = resumable(relay, "host-rs-0001");
  assert.equal(b.pushed.length, 1, "★ 다시 붙은 화면에 명령을 다시 밀지 않았다");
  assert.equal(b.pushed[0]!.id, a.pushed[0]!.id, "★ 다른 id 로 밀었다 — 화면이 거르지 못해 두 번 한다");
  assert.ok(b.pushed[0]!.ttl_ms <= 60_000);
  assert.equal(relay.reply(K, "host-rs-0001", { id: a.pushed[0]!.id, ok: true, result: { done: true } }), true);
  assert.deepEqual(await p, { done: true });
});
test("RS2 ★ 끊긴 동안 온 답도 받는다", async () => {
  const relay = new BrowserRelay();
  const a = resumable(relay, "host-rs-0002");
  const p = relay.call(K, { op: "act", session: "s1" }, 60_000);
  await tick();
  a.detach();
  assert.equal(relay.reply(K, "host-rs-0002", { id: a.pushed[0]!.id, ok: true, result: 1 }), true);
  assert.equal(await p, 1);
  assert.equal(relay.pendingCount(), 0);
});
test("RS3 옛 화면은 종전대로 곧바로 실패한다", async () => {
  const relay = new BrowserRelay();
  const a = resumable(relay, "host-rs-0003", false);
  const p = relay.call(K, { op: "act", session: "s1" }, 60_000);
  await tick();
  a.detach();
  await assert.rejects(p, isCode("disconnected"));
});
test("RS4 ★ 방금 끊긴 화면이면 다시 붙기를 기다렸다 보낸다 · 오래됐으면 곧바로 no_host", async () => {
  let now = 1_000_000;
  const relay = new BrowserRelay({ now: () => now });
  resumable(relay, "host-rs-0004").detach();
  const p = relay.call(K, { op: "act", session: "s1" }, 60_000);
  await tick();
  const b = resumable(relay, "host-rs-0004");
  for (let i = 0; i < 50 && !b.pushed.length; i++) await tick();
  assert.equal(b.pushed.length, 1, "★ 다시 붙은 화면으로 보내지 않았다");
  relay.reply(K, "host-rs-0004", { id: b.pushed[0]!.id, ok: true, result: 7 });
  assert.equal(await p, 7);
  b.detach();
  now += RECENT_GONE_MS + 1;
  await assert.rejects(relay.call(K, { op: "act", session: "s1" }, 60_000), isCode("no_host"));
});
test("RS5 페이지를 다시 실은 화면(새 id)은 넘겨받지 않는다 — 유예 뒤 disconnected", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const relay = new BrowserRelay();
  const a = resumable(relay, "host-rs-0005");
  const p = relay.call(K, { op: "act", session: "s1" }, 60_000);
  p.catch(() => { /* 아래에서 본다 */ });
  await tick();
  a.detach();
  const b = resumable(relay, "host-rs-0006");
  assert.equal(b.pushed.length, 0, "새로 실린 화면에 앞 화면의 명령을 밀었다");
  t.mock.timers.tick(RESUME_GRACE_MS);
  await assert.rejects(p, isCode("disconnected"));
});
