#!/usr/bin/env node
// #6584 팀 랜딩 온보딩의 «어디까지 왔나» 퍼센트(apps/builtin/connect/ui/team-progress.ts). 순수 함수라 표로 돈다.
//
// ── 엣지 표 (행마다 단언 하나 이상) ──────────────────────────────────────────────
//  P1  아무것도 안 끝남 · 첫 칸이 지금          → 바닥 0 · 다음 바닥은 첫 칸의 한 걸음 몫
//  P2  첫 칸 끝 · 둘째 칸의 넷 중 둘 끝         → 바닥 = 20 + 25×0.5
//  P3  세 칸 다 끝 · 지금 칸 없음               → 바닥 = 다음 바닥 = 100
//  P4  지금 칸 값이 범위 밖(음수 · NaN · 2)     → 0~1 로 자른다
//  C1  지난 시간 0                              → 바닥 그대로
//  C2  시간이 흐른다                            → 단조 증가
//  C3  아주 오래 지남                           → 다음 바닥에 닿지 않는다
//  S1  보이는 값은 내려가지 않는다
//  S2  끝나기 전에는 99 를 넘지 않는다 · 끝나면 100
//  B1  보이기 시작하는 값 — 종전 3 · 슬랙이 먼저 끝난 차례는 슬랙 몫을 얹어 28(#6783)
//  T1  고른 도구 셋 중 하나 끝                → 바닥 33 · 다음 바닥 66 · 다 끝나도 99(설문이 남았다) · 도구 0 · 범위 밖은 자른다
//  A1  서버 걸음 없음 · 박자 0                  → 진행 0 · 첫 칩
//  A2  박자가 늘면 진행이 늘고 칩이 넘어간다 · 서버 걸음 없이 0.72 를 넘지 않는다
//  A3  서버 걸음 agent → 둘째 칩 넘어 셋째 · bridge → 0.85 · greeting(또는 인사 올림) → 1 · 칩 3
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const root = process.env.SRC_ROOT || path.resolve(import.meta.dirname, "..");
const out = mkdtempSync(path.join(tmpdir(), "team-progress-"));
execFileSync(path.join(path.resolve(import.meta.dirname, ".."), "node_modules/typescript/bin/tsc"),
  [path.join(root, "apps/builtin/connect/ui/team-progress.ts"), "--outDir", out, "--module", "esnext", "--target", "es2022", "--skipLibCheck", "--strict"],
  { stdio: "inherit" });
const { TEAM_SHARE, teamToolSpan, teamPercentSpan, teamPercentCreep, teamPercentShown, teamPercentStart, teamAgentProgress } = await import(path.join(out, "team-progress.js"));

test("P 바닥과 다음 바닥", () => {
  assert.equal(TEAM_SHARE.reduce((a, b) => a + b, 0), 100, "세 칸의 몫은 합 100");
  assert.deepEqual(teamPercentSpan([0, 0, 0], 0, 1), { floor: 0, ceil: 20 }, "P1");
  assert.deepEqual(teamPercentSpan([1, 0.5, 0], 1, 0.25), { floor: 32.5, ceil: 38.75 }, "P2");
  assert.deepEqual(teamPercentSpan([1, 1, 1], null, 0), { floor: 100, ceil: 100 }, "P3");
  assert.deepEqual(teamPercentSpan([-3, NaN, 2], 0, 9), { floor: 55, ceil: 75 }, "P4");
  assert.ok(teamPercentSpan([1, 1, 0.99], 2, 1).ceil <= 99, "끝나기 전의 다음 바닥은 99 를 넘지 않는다");
});

test("C 지난 시간만큼 다가간다", () => {
  const span = { floor: 20, ceil: 45 };
  assert.equal(teamPercentCreep(span, 0), 20, "C1");
  let prev = 20;
  for (const t of [1000, 5000, 20000, 60000, 300000]) { const v = teamPercentCreep(span, t); assert.ok(v > prev, `C2 ${t}`); prev = v; }
  assert.ok(teamPercentCreep(span, 1e12) < 45, "C3");
  assert.equal(teamPercentCreep(span, -50), 20, "음수 시간은 0 으로 본다");
  assert.equal(teamPercentCreep({ floor: 40, ceil: 40 }, 99999), 40, "남은 몫이 없으면 그대로");
});

test("S 보이는 값", () => {
  assert.equal(teamPercentShown(47, 32.5, false), 47, "S1");
  assert.equal(teamPercentShown(47, 51.9, false), 51);
  assert.equal(teamPercentShown(0, 120, false), 99, "S2");
  assert.equal(teamPercentShown(12, 12, true), 100, "S2 끝");
});

test("B 보이기 시작하는 값", () => {
  assert.equal(teamPercentStart(false), 3, "B1 종전");
  assert.equal(teamPercentStart(true), 28, "B1 슬랙이 먼저 끝났다");
  assert.ok(teamPercentStart(true) < teamPercentSpan([1, 1, 0], 2, 0.18).floor, "★ AI 로그인이 끝나면 앞으로 간다");
});

test("T 고른 도구를 이어서 연결하는 동안", () => {
  const near = (o) => [Math.round(o.floor), Math.round(o.ceil)];
  assert.deepEqual(near(teamToolSpan(0, 3)), [0, 33]);
  assert.deepEqual(near(teamToolSpan(1, 3)), [33, 67]);
  assert.deepEqual(near(teamToolSpan(3, 3)), [99, 99], "다 끝나도 100 이라 하지 않는다 — 설문이 남았다");
  assert.deepEqual(near(teamToolSpan(0, 0)), [0, 99]); assert.deepEqual(near(teamToolSpan(-2, 2)), [0, 50]); assert.deepEqual(near(teamToolSpan(9, 2)), [99, 99]);
});

test("A 리브 칸", () => {
  assert.deepEqual(teamAgentProgress([], false, 0), { ratio: 0, chip: 0 }, "A1");
  assert.deepEqual(teamAgentProgress([], false), { ratio: 0, chip: 0 }, "박자를 안 주면 0");
  const a1 = teamAgentProgress([], false, 1), a3 = teamAgentProgress([], false, 3), a9 = teamAgentProgress([], false, 9);
  assert.ok(a1.ratio > 0 && a1.chip === 1, "A2 한 박자");
  assert.ok(a3.ratio > a1.ratio && a3.chip === 2, "A2 세 박자");
  assert.equal(a9.ratio, 0.72, "A2 위쪽 끝");
  assert.deepEqual(teamAgentProgress(["agent_record", "agent"], false, 0), { ratio: 0.78, chip: 2 }, "A3 agent");
  assert.deepEqual(teamAgentProgress(["agent", "bridge"], false, 0), { ratio: 0.85, chip: 2 }, "A3 bridge");
  assert.deepEqual(teamAgentProgress(["greeting"], false, 0), { ratio: 1, chip: 3 }, "A3 greeting");
  assert.deepEqual(teamAgentProgress([], true, 0), { ratio: 1, chip: 3 }, "A3 인사 올림");
});
