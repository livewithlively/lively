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
import test from "node:test";
import assert from "node:assert/strict";
import {
  LEASE_MIN_MS, LEASE_WANT_MS, REFRESH_BACKOFF_MS, _resetLeaseStateForTest, claudeSessionAccessToken, leaseVerdict, parseClaudeLogin,
  readLoginScript, refreshLoginScript,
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

test("L4 갱신은 안 됐지만 아직 넉넉히 살아 있는 토큰은 빌려 준다(갱신이 던져도)", async () => {
  _resetLeaseStateForTest();
  const { d, calls } = deps([file("at-ok", LEASE_MIN_MS + 60_000)], { refreshThrows: true });
  assert.equal(await claudeSessionAccessToken("kim", d), "at-ok");
  assert.equal(calls.refresh, 1);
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
