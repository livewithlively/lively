// #6707 — 고객 기기의 격리 실행 환경: 상태 보고 읽기 · 깨울 수 있나 · 기기와 사람마다 다른 노드
import { test } from "node:test";
import assert from "node:assert/strict";
import { GUEST_FRESH_MS, GUEST_STATES, guestNodeId, guestOf, guestStarting, guestUnavailableText, guestWakeable, parseGuestReport, type GuestInfo } from "./guest.js";

const NOW = Date.parse("2026-12-22T05:00:00Z");
const g = (o: Partial<GuestInfo> = {}): GuestInfo => ({ device: "a".repeat(16), os: "darwin", state: "idle", reason: null, at: new Date(NOW - 1000).toISOString(), ...o });

test("앱이 살아 있고 꺼 두었거나 잠깐 끊긴 게스트만 깨운다", () => {
  for (const state of GUEST_STATES) assert.equal(guestWakeable(g({ state }), NOW), state === "idle" || state === "ready", state);
  assert.equal(guestWakeable(null, NOW), false);
  //  서버에 붙지 못해 쉬는 앱은 부르면 바로 다시 켠다. 사람이 껐거나 앱이 종료된 것, 고장 난 것은 아니다.
  for (const [reason, able] of [["server-unreachable", true], ["disabled", false], ["quit", false], ["signed-out", false], ["sleeping", false], ["start-failed", false], ["disk-damaged", false], [null, false]] as const) assert.equal(guestWakeable(g({ state: "off", reason }), NOW), able, String(reason));
  assert.equal(guestWakeable(g({ state: "off", reason: "server-unreachable", at: new Date(NOW - GUEST_FRESH_MS).toISOString() }), NOW), false);
});
test("켜지는 중인 것과 처음 내려받는 중인 것을 가른다", () => {
  const at = (ms: number) => new Date(NOW - ms).toISOString();
  assert.equal(guestStarting(g({ state: "preparing", reason: "starting" }), NOW), true); assert.equal(guestStarting(null, NOW), false);
  for (const o of [{ state: "preparing", reason: "download" }, { state: "preparing", reason: null }, { state: "off", reason: "starting" }, { state: "ready", reason: null }, { state: "preparing", reason: "starting", at: at(GUEST_FRESH_MS) }] as const) assert.equal(guestStarting(g(o), NOW), false, JSON.stringify(o));
});
test("앱이 두 번 넘게 소식이 없으면 깨울 수 없다", () => {
  assert.equal(guestWakeable(g({ at: new Date(NOW - GUEST_FRESH_MS + 1).toISOString() }), NOW), true);
  assert.equal(guestWakeable(g({ at: new Date(NOW - GUEST_FRESH_MS).toISOString() }), NOW), false);
  assert.equal(guestWakeable(g({ at: "깨진 값" }), NOW), false);
});
test("보고는 아는 상태와 정해진 꼴의 까닭만 받는다", () => {
  assert.deepEqual(parseGuestReport({ state: "preparing", reason: "download", percent: 40 }), { state: "preparing", reason: "download", percent: 40 });
  assert.deepEqual(parseGuestReport({ state: "ready", reason: "<b>", percent: 40 }), { state: "ready", reason: null });
  for (const percent of [-1, 101, 1.5, "40"]) assert.deepEqual(parseGuestReport({ state: "preparing", percent }), { state: "preparing", reason: null });
  for (const state of [undefined, "", "running", "READY", 1]) assert.throws(() => parseGuestReport({ state }), { status: 400 });
});
test("게스트가 아닌 노드와 깨진 값은 보통 노드로 본다", () => {
  for (const raw of [null, undefined, "x", {}, { state: "ready" }, { state: "running", at: "x" }]) assert.equal(guestOf(raw), null);
  assert.equal(guestOf(g())?.state, "idle");
});
test("같은 기기라도 사람이 다르면 다른 노드고, 같은 사람이면 늘 같은 노드다", () => {
  const d = "0123456789abcdef";
  assert.equal(guestNodeId(d, "kim"), guestNodeId(d, "kim"));
  assert.notEqual(guestNodeId(d, "kim"), guestNodeId(d, "lee"));
  assert.match(guestNodeId(d, "kim"), /^[a-z0-9][a-z0-9-]{1,63}$/);
  for (const bad of ["", "xyz", "0123", "../etc", d.toUpperCase()]) assert.throws(() => guestNodeId(bad, "kim"), { status: 400 });
});
test("못 쓰는 까닭은 상태마다 다르고 언제나 중앙에서 시작할 수 있다고 말한다", () => {
  const texts = (["preparing", "needs-consent", "needs-reboot", "unsupported", "off"] as const).map((state) => guestUnavailableText(g({ state }), NOW));
  texts.push(guestUnavailableText(g(), NOW), ...["disabled", "disk-damaged"].map((reason) => guestUnavailableText(g({ state: "off", reason }), NOW)));
  assert.equal(new Set(texts).size, texts.length);
  for (const t of texts) assert.match(t, /중앙 컴퓨터에서 시작할 수 있습니다\.$/);
});

test("첫 세션 전에 미리 심는다. 도구가 이어서 설치되면 한 번만 하고, 못 심었으면 다음에 다시 해 본다. 임시 자리는 늘 치운다", async () => {
  const { warmGuest } = await import("./guest-ai.js"); let seats = 0, drops = 0, fail = true; const d = { seat: async () => { seats++; if (fail) throw new Error("자리를 만들지 못했다"); return "box-1"; }, drop: async () => { drops++; }, waitMs: 20 }, wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  warmGuest(d); await wait(8); warmGuest(d); assert.equal(seats, 0); await wait(40); assert.deepEqual([seats, drops], [1, 1]); fail = false; warmGuest(d); await wait(40); assert.deepEqual([seats, drops], [2, 2]); warmGuest(d); await wait(40); assert.equal(seats, 2);
});
