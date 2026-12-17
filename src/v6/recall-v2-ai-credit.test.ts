// AI 크레딧(#6493) — 회상 쪽 사양(엣지 표 K1~K7 · K16~K19 · K23).
//  · 이 회상이 쓰는 크레딧: 넣는 모드(on)에서 읽는 모델이 성공해 골랐고 그 자격이 라이블리 AI(우리 키)일 때만 1.
//  · 막힌 워크스페이스에는 우리 키를 내주지 않는다(하루 상한도 세지 않는다). 워크스페이스 키는 그대로 · 상태 화면(peek)은 막힘을 보지 않는다 ·
//    운영 워크스페이스 자신은 묻지 않는다.
//  · 읽는 모델 없이 가면 그 까닭에 «AI 크레딧» 이 실린다.
import test from "node:test";
import assert from "node:assert/strict";
import { recallAiCredits, RECALL_AI_CREDITS } from "./recall-v2-logic.js";
import { type PlatformKeyDeps, platformQuotaUsed, resetPlatformKeyState, resolvePlatformKey } from "./recall-v2-platform-key.js";
import { type ReaderDeps, keySourceOf, planReader } from "./recall-v2-reader.js";

test("K1~K7 회상 1회가 쓰는 크레딧 — 우리 키로 넣는 모드에서 골랐을 때만 1", () => {
  assert.equal(RECALL_AI_CREDITS, 1);
  const rows: Array<[Parameters<typeof recallAiCredits>, number, string]> = [
    [["on", "ok", "platform"], 1, "K1 우리 키"],
    [["on", "ok", "workspace"], 0, "K2 워크스페이스 키는 그 워크스페이스가 낸다"],
    [["on", "ok", "member"], 0, "K3 본인 구독"],
    [["on", "failed", "platform"], 0, "K4 읽는 모델 실패 — 첫 단계 상위 2건을 넣었다"],
    [["on", "skipped", "platform"], 0, "K5 읽는 모델 없음"],
    [["shadow", "ok", "platform"], 0, "K6 그림자는 넣지 않는다"],
    [["on", "ok", null], 0, "K7 자격 출처 없음"],
    [["on", null, "platform"], 0, "상태 없음"],
  ];
  for (const [args, want, why] of rows) assert.equal(recallAiCredits(...args), want, why);
  //  계획 → 자격 출처: 우리 키 계획만 platform 이다(회상이 실제로 쓰는 변환).
  assert.equal(recallAiCredits("on", "ok", keySourceOf({ kind: "decision", key: "k", source: "platform" })), 1);
  assert.equal(recallAiCredits("on", "ok", keySourceOf({ kind: "api_key", apiKey: "k", workspaceId: null, source: "platform" })), 1);
  assert.equal(recallAiCredits("on", "ok", keySourceOf({ kind: "decision", key: "k" })), 0, "출처가 빠진 계획은 워크스페이스 것으로 본다");
  assert.equal(recallAiCredits("on", "ok", keySourceOf({ kind: "subscription", token: "t", bin: "claude" })), 0);
  assert.equal(recallAiCredits("on", "ok", keySourceOf({ kind: "none", why: "x" })), 0);
});

const OP = { id: "00000000-0000-4000-8000-00000000000a", slug: "lively-46e3" };
const CUST = { id: "00000000-0000-4000-8000-00000000000b", slug: "acme-1234" };
const DAY = Date.parse("2026-12-17T03:00:00Z");

function deps(o: { ws?: string | null; allowed?: boolean | "throw"; current?: typeof OP } = {}) {
  const asked = { ai: 0, op: 0 };
  const d: PlatformKeyDeps = {
    managed: true, current: o.current ?? CUST, operator: OP,
    workspaceSecret: async () => (o.ws ? { secret: o.ws, meta: {} } : null),
    operatorSecret: async () => { asked.op++; return { secret: "op-key", meta: {} }; },
    cap: 10, nowMs: DAY,
    aiAllowed: async () => { asked.ai++; if (o.allowed === "throw") throw new Error("못 물음"); return o.allowed ?? true; },
  };
  return { d, asked };
}

test("K16 AI 크레딧을 다 쓴 워크스페이스에는 우리 키를 내주지 않고 하루 상한도 세지 않는다", async () => {
  resetPlatformKeyState();
  const { d, asked } = deps({ allowed: false });
  assert.equal(await resolvePlatformKey("openrouter_api_key", d), null);
  assert.equal(asked.ai, 1);
  assert.equal(platformQuotaUsed("openrouter_api_key", CUST.id, DAY), 0, "못 쓴 몫을 세면 크레딧이 다시 찬 날 일찍 막힌다");
  //  열린 워크스페이스는 그대로 우리 키 · 세어진다.
  const open = deps({ allowed: true });
  assert.deepEqual(await resolvePlatformKey("openrouter_api_key", open.d), { key: "op-key", source: "platform", meta: {} });
  assert.equal(platformQuotaUsed("openrouter_api_key", CUST.id, DAY), 1);
  //  물음이 던지면 연다(못 물으면 막지 않는다).
  assert.equal((await resolvePlatformKey("openrouter_api_key", deps({ allowed: "throw" }).d))?.source, "platform");
});

test("K17 막혀도 워크스페이스가 등록한 키는 그대로 쓴다 — 물음도 하지 않는다", async () => {
  resetPlatformKeyState();
  const { d, asked } = deps({ ws: "ws-key", allowed: false });
  assert.deepEqual(await resolvePlatformKey("anthropic_api_key", d), { key: "ws-key", source: "workspace", meta: {} });
  assert.equal(asked.ai, 0);
});

test("K18 상태 화면(peek)은 «있나» 만 본다 — 막힘을 묻지 않는다", async () => {
  resetPlatformKeyState();
  const { d, asked } = deps({ allowed: false });
  assert.equal((await resolvePlatformKey("openrouter_api_key", d, { peek: true }))?.source, "platform");
  assert.equal(asked.ai, 0);
});

test("K19 운영 워크스페이스 자신은 우리 키 갈래로 가지 않는다 — 물음도 없다", async () => {
  resetPlatformKeyState();
  const { d, asked } = deps({ current: OP, allowed: false });
  assert.equal(await resolvePlatformKey("openrouter_api_key", d), null);
  assert.equal(asked.ai, 0);
});

test("K23 읽는 모델 없이 갈 때 — 우리 키가 AI 크레딧으로 막혔으면 그 까닭이 실린다", async () => {
  const base = (blocked: string | null): ReaderDeps => ({
    apiKey: async () => null, apiWorkspaceId: async () => null, memberToken: async () => null, claudeBin: () => null,
    decisionKey: async () => null, platformBlocked: async () => blocked,
  });
  for (const pref of ["decision", "auto", "api_key"] as const) {
    const p = await planReader(pref, "m", base("이번 주 AI 크레딧을 다 써서 라이블리 AI 를 쓰지 않았다"));
    assert.equal(p.kind, "none");
    assert.match((p as { why: string }).why, /^이번 주 AI 크레딧을 다 써서/, pref);
    const q = await planReader(pref, "m", base(null));
    assert.doesNotMatch((q as { why: string }).why, /AI 크레딧/, `${pref} — 막히지 않았으면 싣지 않는다`);
  }
  //  까닭을 못 읽어도 계획은 선다.
  const broken = await planReader("auto", "m", { ...base(null), platformBlocked: async () => { throw new Error("x"); } });
  assert.equal(broken.kind, "none");
  //  키가 있으면 묻지도 않는다(막힘은 키 해소가 거른다).
  let asked = 0;
  const withKey = await planReader("decision", "m", { ...base(null), decisionKey: async () => ({ key: "k", source: "workspace" }), platformBlocked: async () => { asked++; return "x"; } });
  assert.equal(withKey.kind, "decision");
  assert.equal(asked, 0);
});

test("배선 — 읽는 모델이 골라 닫는 자리(ok)마다 크레딧을 싣고, 실패 · 없음으로 닫는 자리에는 싣지 않는다", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./recall-v2.js", import.meta.url), "utf8");
  //  한 줄에 한 부름이다(글 안의 ${…} 때문에 괄호로 자르지 않는다).
  const calls = src.split("\n").filter((l) => l.includes("finishRecallAttempt(id, {"));
  assert.ok(calls.length >= 8, `부름을 못 찾았다(${calls.length})`);
  const ok = calls.filter((c) => /readerStatus: "ok"/.test(c));
  assert.equal(ok.length, 3, "요청 안 결정모델 · 뒤의 결정모델 · Haiku — 새 ok 자리가 생기면 여기서 크레딧을 정한다");
  for (const c of ok) assert.match(c, /aiCredits: credits/, c);
  for (const c of calls.filter((x) => !/readerStatus: "ok"/.test(x))) assert.doesNotMatch(c, /aiCredits/, c);
});
