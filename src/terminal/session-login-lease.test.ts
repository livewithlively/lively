// 세션 로그인에서 접근 토큰 빌리기(#5999 «B 방식») — 순수 판정 + 가짜 읽기·갱신으로 본 흐름. 실제 로그인으로 재는 끝단은 여기 없다.
//
// 사양: 구성원의 Claude 정식 로그인에서 **접근 토큰만** 빌린다. 갱신 토큰은 이 모듈 밖으로 나가지 않는다.
//  남은 시간이 모자라면 그 사람 자리에서 갱신을 한 번 시도하고 다시 읽는다. 그래도 모자라면 빌려 주지 않는다.
// 엣지 표:
//  P1 로그인 파일 → 접근 토큰 · 만료 시각만(갱신 토큰은 결과에 없다) · 모양이 아니면 null
//  V1 넉넉함 → ok · 모자람 → refresh · 만료 시각 모름 → refresh · 없음 → none
//  S1 읽기 셸은 접근 토큰 · 만료 시각만 추려 내보낸다(refreshToken 을 내보내는 글이 없다 · 파일을 통째로 읽는 길로 물러나지 않는다)
//  S2 갱신 셸은 토큰 env 를 비우고 정식 로그인으로 claude 를 한 번 돌린다(라이블리 훅 끔)
//  L1 넉넉한 토큰 → 그대로 빌려 준다 · 갱신하지 않는다
//  L2 모자란 토큰 → 갱신 한 번 → 새 토큰
//  L3 갱신해도 그대로(만료) → null · 그 뒤 15분은 다시 갱신하지 않는다
//  L4 갱신은 안 됐지만 아직 10분 넘게 남은 토큰 → 빌려 준다
//  L5 로그인 없음 → null · 갱신하지 않는다
//  L6 읽기가 던져도 던지지 않는다 → null
//  L7 같은 사람의 요청이 겹쳐도 갱신은 한 번
//  L11 못 빌린 까닭 — 로그인 없음 · 갱신 실패(다시 갱신하는 동안에도) · 기다리면 됨(갱신 중 · 아직 때가 아님 · 읽지 못함)
//  L12 갱신을 해 보지도 못했으면(그 사람의 자리가 뜨지 않음) 갱신 실패가 아니라 «기다리면 됨» — 그래도 15분은 다시 띄우지 않는다 · 앞서 갱신 실패로 본 로그인은 그대로 실패다
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  LEASE_MIN_MS, LEASE_WANT_MS, REFRESH_BACKOFF_MS, _resetLeaseStateForTest, _settleLeaseRefreshForTest, claudeSessionAccessToken, claudeSessionLease,
  claudeSessionLoginPresent, leaseVerdict, parseClaudeLogin, readLoginScript, refreshLoginScript, sessionLeaseRefreshing, sessionLeaseSoon, REFRESHABLE_MS, SOON_MS,
} from "./session-login-lease.js";

const NOW = 1_800_000_000_000;
const file = (accessToken: string, leftMs: number | null, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ claudeAiOauth: { accessToken, refreshToken: "rt-SECRET", ...(leftMs == null ? {} : { expiresAt: NOW + leftMs }), scopes: ["user:inference"], ...extra } });

test("P1 로그인 파일에서 접근 토큰과 만료 시각만 읽는다 — 갱신 토큰은 결과에 없다", () => {
  const p = parseClaudeLogin(file("at-1", 3_600_000));
  assert.deepEqual(p, { accessToken: "at-1", expiresAt: NOW + 3_600_000 });
  assert.ok(!JSON.stringify(p).includes("rt-SECRET"));
  assert.deepEqual(parseClaudeLogin(file("at-1", null)), { accessToken: "at-1", expiresAt: null });
  for (const bad of ["", "not json", "{}", JSON.stringify({ claudeAiOauth: {} }), JSON.stringify({ claudeAiOauth: { accessToken: "a b" } }), JSON.stringify({ claudeAiOauth: { accessToken: 3 } })]) {
    assert.equal(parseClaudeLogin(bad), null, bad);
  }
});

test("V1 빌려 줘도 되나 — 넉넉함 · 모자람 · 만료 시각 모름 · 없음", () => {
  assert.equal(leaseVerdict({ accessToken: "a", expiresAt: NOW + LEASE_WANT_MS }, NOW), "ok");
  assert.equal(leaseVerdict({ accessToken: "a", expiresAt: NOW + LEASE_WANT_MS - 1 }, NOW), "refresh");
  assert.equal(leaseVerdict({ accessToken: "a", expiresAt: NOW - 1 }, NOW), "refresh");
  assert.equal(leaseVerdict({ accessToken: "a", expiresAt: null }, NOW), "refresh", "모르는 것을 넉넉하다고 읽지 않는다");
  assert.equal(leaseVerdict(null, NOW), "none");
});

test("S1 읽기 셸은 접근 토큰과 만료 시각만 내보낸다 · S2 갱신 셸은 정식 로그인으로만 돈다", () => {
  const r = readLoginScript("/home/box_kim");
  assert.match(r, /\/home\/box_kim\/\.claude\/\.credentials\.json/);
  assert.match(r, /accessToken:o\.accessToken,expiresAt:o\.expiresAt/);
  assert.ok(!/refreshToken/.test(r), "★ 갱신 토큰을 내보내는 글이 있다");
  assert.ok(!/\bcat\b/.test(r), "★ 파일을 통째로 읽는 길이 있다");
  const f = refreshLoginScript("/home/box_kim");
  for (const k of ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"]) assert.match(f, new RegExp(`-u ${k}`));
  assert.match(f, /LIVELY_OFF=1/);
  assert.match(f, /claude \$S -p ok --max-turns 1/);
  assert.match(readLoginScript("/home/o'neil"), /o'\\''neil/, "홈 경로는 따옴표로 감싼다");
});

function deps(files: string[], o: { refreshThrows?: boolean; readThrows?: boolean; now?: () => number } = {}) {
  const calls = { read: 0, refresh: 0 };
  let i = 0;
  return {
    calls,
    d: {
      now: o.now ?? (() => NOW),
      read: async () => { calls.read++; if (o.readThrows) throw new Error("relay down"); return files[Math.min(i, files.length - 1)] ?? null; },
      refresh: async () => { calls.refresh++; i++; if (o.refreshThrows) throw new Error("no seat"); },
    },
  };
}

test("L1 넉넉한 토큰은 그대로 빌려 준다 — 갱신하지 않는다", async () => {
  _resetLeaseStateForTest();
  const { d, calls } = deps([file("at-fresh", LEASE_WANT_MS + 60_000)]);
  assert.equal(await claudeSessionAccessToken("kim", d), "at-fresh");
  assert.deepEqual(calls, { read: 1, refresh: 0 });
});

test("L2 모자란 토큰은 그 사람 자리에서 갱신을 한 번 시도하고 새 토큰을 빌려 준다", async () => {
  _resetLeaseStateForTest();
  const { d, calls } = deps([file("at-old", 60_000), file("at-new", 8 * 3_600_000)]);
  assert.equal(await claudeSessionAccessToken("kim", d), "at-new");
  assert.deepEqual(calls, { read: 2, refresh: 1 });
});

test("L3 갱신해도 만료된 그대로면 빌려 주지 않는다 — 그 뒤 15분은 다시 갱신하지 않는다", async () => {
  _resetLeaseStateForTest();
  let now = NOW;
  const { d, calls } = deps([file("at-dead", -1000)], { now: () => now });
  assert.equal(await claudeSessionAccessToken("kim", d), null);
  assert.equal(calls.refresh, 1);
  now += REFRESH_BACKOFF_MS - 1000;
  assert.equal(await claudeSessionAccessToken("kim", d), null);
  assert.equal(calls.refresh, 1, "★ 배치마다 자리를 띄운다");
  now += 2000;
  assert.equal(await claudeSessionAccessToken("kim", d), null);
  assert.equal(calls.refresh, 2, "쉬는 시간이 지나면 다시 시도한다");
});

test("L4 아직 넉넉히 살아 있는 토큰은 그대로 빌려 준다 — 갱신될 때가 아니라 갱신도 시도하지 않는다", async () => {
  _resetLeaseStateForTest();
  const { d, calls } = deps([file("at-ok", LEASE_MIN_MS + 60_000)], { refreshThrows: true });
  assert.equal(await claudeSessionAccessToken("kim", d), "at-ok");
  assert.equal(calls.refresh, 0);
  const short = deps([file("at-short", LEASE_MIN_MS - 1000)]);
  _resetLeaseStateForTest();
  assert.equal(await claudeSessionAccessToken("kim", short.d), null, "판이 뜨자마자 만료될 토큰은 주지 않는다");
});

test("L5 로그인이 없으면 null — 갱신하지 않는다 · L6 읽기가 던져도 던지지 않는다", async () => {
  _resetLeaseStateForTest();
  const none = deps([""]);
  assert.equal(await claudeSessionAccessToken("kim", none.d), null);
  assert.equal(none.calls.refresh, 0);
  const boom = deps([file("x", 1)], { readThrows: true });
  assert.equal(await claudeSessionAccessToken("lee", boom.d), null);
});

test("L7 같은 사람의 요청이 겹쳐도 갱신은 한 번이다", async () => {
  _resetLeaseStateForTest();
  const { d, calls } = deps([file("at-old", 60_000), file("at-new", 8 * 3_600_000)]);
  const [a, b] = await Promise.all([claudeSessionAccessToken("kim", d), claudeSessionAccessToken("kim", d)]);
  assert.equal(a, "at-new"); assert.equal(b, "at-new");
  assert.equal(calls.refresh, 1);
});

test("S1b ★ 읽기 셸을 실제로 돌려도 갱신 토큰이 나오지 않는다 — 접근 토큰과 만료 시각만", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "lease-home-"));
  try {
    mkdirSync(path.join(home, ".claude"));
    writeFileSync(path.join(home, ".claude", ".credentials.json"), file("at-REAL", 3_600_000, { subscriptionType: "max" }));
    const out = execFileSync("sh", ["-c", readLoginScript(home)], { encoding: "utf8" });
    assert.ok(!out.includes("rt-SECRET"), "★ 출력에 갱신 토큰이 있다");
    assert.deepEqual(JSON.parse(out), { claudeAiOauth: { accessToken: "at-REAL", expiresAt: NOW + 3_600_000 } });
    assert.deepEqual(parseClaudeLogin(out), { accessToken: "at-REAL", expiresAt: NOW + 3_600_000 });
    //  파일이 없거나 깨졌으면 빈 출력(로그인 없음으로 접힌다) — 오류로 끝나지 않는다.
    assert.equal(execFileSync("sh", ["-c", readLoginScript(path.join(home, "nope"))], { encoding: "utf8" }), "");
    writeFileSync(path.join(home, ".claude", ".credentials.json"), "{not json");
    assert.equal(execFileSync("sh", ["-c", readLoginScript(home)], { encoding: "utf8" }), "");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("L8 배차 경로(background)는 갱신을 기다리지 않는다 — 뒤에서 갱신하고, 그동안 «갱신 중» 이다", async () => {
  _resetLeaseStateForTest();
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => { release = r; });
  const calls = { read: 0, refresh: 0 };
  let fresh = false;
  const d = {
    now: () => NOW,
    read: async () => { calls.read++; return fresh ? file("at-new", 8 * 3_600_000) : file("at-dead", -1000); },
    refresh: async () => { calls.refresh++; await gate; fresh = true; },
  };
  assert.equal(await claudeSessionAccessToken("kim", d, "t|kim", { background: true }), null, "만료된 토큰은 주지 않는다 — 기다리지도 않는다");
  assert.equal(sessionLeaseRefreshing("t|kim"), true, "★ 뒤에서 갱신 중이라고 말하지 않으면 배차가 «자격 없음» 으로 끝낸다");
  assert.equal(await claudeSessionAccessToken("kim", d, "t|kim", { background: true }), null);
  assert.equal(calls.refresh, 1, "갱신이 도는 동안 또 시작하지 않는다");
  release(); await _settleLeaseRefreshForTest("t|kim");
  assert.equal(sessionLeaseRefreshing("t|kim"), false);
  assert.equal(await claudeSessionAccessToken("kim", d, "t|kim", { background: true }), "at-new", "갱신이 끝난 뒤의 판정은 새 토큰을 읽는다");
  //  아직 넉넉히 살아 있는 토큰은 갱신을 걸어 두고 그대로 빌려 준다.
  _resetLeaseStateForTest();
  const ok = deps([file("at-ok", LEASE_MIN_MS + 60_000)]);
  assert.equal(await claudeSessionAccessToken("lee", ok.d, "t|lee", { background: true }), "at-ok");
  await _settleLeaseRefreshForTest("t|lee");
});

test("L10 ★ 갱신될 때가 아니면 돌리지 않고 기다리게 하고, 때가 되면 갱신한다 — 앞의 헛수고가 그때를 막지 않는다(#6745)", async () => {
  for (const background of [false, true]) {
    _resetLeaseStateForTest(); let now = NOW, fresh = false; const calls = { refresh: 0 }, key = `t|kim${background}`;
    const d = { now: () => now, read: async () => (fresh ? file("at-new", 9 * 3_600_000) : file("at-old", 20 * 60_000)), refresh: async () => { calls.refresh++; fresh = true; } };
    const ask = async (): Promise<string | null> => { const v = await claudeSessionAccessToken("kim", d, key, { background }); await _settleLeaseRefreshForTest(key); return v; };
    assert.equal(await ask(), null, "20분 남은 토큰은 판 하나를 못 버틴다"); assert.equal(calls.refresh, 0, "★ 모델만 부르고 갱신되지 않는다"); assert.equal(sessionLeaseSoon(key, now), false, "★ 대기열이 기다리는 10분 안에 생기지 않는다 — 기다리게 하면 알림도 없이 실패한다");
    now = NOW + 20 * 60_000 - REFRESHABLE_MS - SOON_MS - 1; assert.equal(await ask(), null); assert.equal(sessionLeaseSoon(key, now), false); now += 1; assert.equal(sessionLeaseSoon(key, now), true, "★ 배차가 «자격 없음» 으로 끝낸다");
    now = NOW + 20 * 60_000 - REFRESHABLE_MS - 1000; assert.equal(await ask(), null); assert.equal(calls.refresh, 0);
    now += 1000; const at = await ask(); assert.equal(calls.refresh, 1, "때가 됐는데 갱신하지 않았다"); assert.equal(background ? await ask() : at, "at-new"); assert.equal(sessionLeaseSoon(key, now), false);
  }
});

test("L11 ★ 못 빌린 까닭 — 죽은 로그인을 15분보다 뜸하게 물어도 «곧 된다» 만 되풀이하지 않는다. 그러면 정리 업무가 멈춰도 그 사람에게 알리는 이가 없다(#6830)", async () => {
  _resetLeaseStateForTest(); let now = NOW, left = -1000; const calls = { refresh: 0 }, key = "t|kim";
  const d = { now: () => now, read: async () => file("at", now + left - NOW), refresh: async () => { calls.refresh++; } };
  const ask = async (background = true): Promise<string> => { const v = await claudeSessionLease("kim", d, key, { background }); await _settleLeaseRefreshForTest(key); return v.token ?? v.why; };
  assert.equal(await ask(), "wait", "처음 묻는 것은 아직 모른다 — 뒤에서 갱신하고 있다");
  assert.equal(await ask(), "failed", "갱신해 봤는데 새 토큰이 없다");
  now += REFRESH_BACKOFF_MS + 60_000; assert.equal(await ask(), "failed", "★ 다시 갱신을 시작했다고 «곧 된다» 고 하면 이 물음이 끝없이 되풀이된다"); assert.equal(calls.refresh, 2, "그래도 갱신은 다시 해 본다");
  left = 8 * 3_600_000; assert.equal(await ask(), "at", "다시 로그인했다"); left = -1000; assert.equal(await ask(), "wait", "★ 그 로그인이 처음 만료된 것을, 지난 로그인이 풀렸던 일로 읽지 않는다");
  left = 20 * 60_000; assert.equal(await ask(), "wait", "갱신될 때가 아니다 — 기다리면 된다");
  left = -1000; assert.equal(await ask(), "wait", "★ 앞의 실패는 지난 로그인의 일이다 — 새 로그인이 만료된 것까지 풀렸다고 하지 않는다");
  _resetLeaseStateForTest(); assert.equal(await ask(false), "failed", "기다리는 쪽은 그 자리에서 안다");
  assert.deepEqual(await claudeSessionLease("lee", deps([""]).d, "t|lee"), { token: null, why: "none" });
  assert.deepEqual(await claudeSessionLease("park", deps([file("x", 1)], { readThrows: true }).d, "t|park"), { token: null, why: "wait" }, "읽지 못한 것을 풀렸다고 하지 않는다");
});

test("L12 ★ 갱신을 해 보지도 못한 것을 로그인이 풀렸다고 하지 않는다 — 자리가 잠깐 안 떴을 뿐인데 멀쩡한 사람에게 다시 로그인하라고 알린다(#6830)", async () => {
  for (const background of [true, false]) {
    _resetLeaseStateForTest(); let now = NOW, seat = false; const calls = { refresh: 0 }, key = `t|kim${background}`;
    const d = { now: () => now, read: async () => file("at", -1000), refresh: async () => { calls.refresh++; if (!seat) throw new Error("no seat"); } };
    const ask = async (): Promise<string> => { const v = await claudeSessionLease("kim", d, key, { background }); await _settleLeaseRefreshForTest(key); return v.token ?? v.why; };
    assert.deepEqual([await ask(), await ask(), calls.refresh], ["wait", "wait", 1], "15분은 자리를 다시 띄우지 않는다");
    seat = true; now += REFRESH_BACKOFF_MS; await ask(); assert.deepEqual([await ask(), calls.refresh], ["failed", 2], "이번에는 해 봤는데 새 토큰이 없다");
    seat = false; now += REFRESH_BACKOFF_MS; await ask(); assert.deepEqual([await ask(), calls.refresh], ["failed", 3], "풀린 것을 이미 안다 — 다시 못 해 봤다고 모르는 것이 되지 않는다");
  }
});

test("L9 «있나» 확인은 읽기만 한다 — 갱신을 일으키지 않는다(만료된 로그인도 «있다»)", async () => {
  _resetLeaseStateForTest();
  const dead = deps([file("at-dead", -1000)]);
  assert.equal(await claudeSessionLoginPresent("kim", dead.d), true);
  assert.equal(dead.calls.refresh, 0);
  assert.equal(await claudeSessionLoginPresent("kim", deps([""]).d), false);
  assert.equal(await claudeSessionLoginPresent("kim", deps([file("x", 1)], { readThrows: true }).d), false);
});
