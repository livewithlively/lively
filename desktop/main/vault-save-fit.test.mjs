// 암호 관리(#5918) 로그인 저장 창 높이 맞추기(vault-save-fit.mjs saveWindowHeight) — 원준 2026-12-07 «쓸데없이 그 팝업에서 진짜 개쪼금 스크롤 할 여지가 있더라».
//  창(렌더러)이 잰 내용 높이 h 와 그 창이 있는 화면의 작업영역 높이 area 로 창 내용 높이를 정한다.
//
//  표: h × area → 창 내용 높이
//   1 보통(h 430 · area 900)                 → 430(내용 그대로 — 스크롤 없음)
//   2 소수(430.2)                            → 431(올림 — 반 픽셀 모자라 스크롤이 생기지 않게)
//   3 숫자 글("430")                          → 430
//   4 아주 작음(100)                          → 최소(200)
//   5 최소 경계(200)                          → 200
//   6 화면보다 큼(1200 · area 900)            → 900 − 80 = 820(화면 안 — 넘친 만큼은 창 안에서 내려 본다)
//   7 최대 경계(820 · area 900) / 821          → 820 / 820
//   8 작업영역을 모름(0 · undefined · NaN)     → 위 한도 900
//   9 아주 작은 화면(area 250 · h 500)         → 최소 200(최소보다 작아지지 않는다)
//  10 h 가 말이 안 됨(0 · 음수 · NaN · 글 · null · Infinity) → null(창 크기를 건드리지 않는다)
import assert from "node:assert/strict";
import { saveWindowHeight, SAVE_WIN_MIN_H, SAVE_WIN_SCREEN_MARGIN, SAVE_WIN_FALLBACK_MAX } from "./vault-save-fit.mjs";

let n = 0;
const eq = (got, want, name) => { assert.equal(got, want, `${name}: ${want} 여야 하는데 ${got}`); n++; console.log(`ok  ${name}`); };

eq(SAVE_WIN_MIN_H, 200, "상수 최소 200");
eq(SAVE_WIN_SCREEN_MARGIN, 80, "상수 화면 여백 80");
eq(SAVE_WIN_FALLBACK_MAX, 900, "상수 모를 때 한도 900");
eq(saveWindowHeight(430, 900), 430, "1 보통 → 내용 그대로");
eq(saveWindowHeight(430.2, 900), 431, "2 소수 → 올림");
eq(saveWindowHeight("430", 900), 430, "3 숫자 글");
eq(saveWindowHeight(100, 900), 200, "4 아주 작음 → 최소");
eq(saveWindowHeight(200, 900), 200, "5 최소 경계");
eq(saveWindowHeight(1200, 900), 820, "6 화면보다 큼 → 작업영역 − 여백");
eq(saveWindowHeight(820, 900), 820, "7 최대 경계");
eq(saveWindowHeight(821, 900), 820, "7 최대 경계 + 1");
eq(saveWindowHeight(1000, 0), 900, "8 작업영역 0 → 한도 900");
eq(saveWindowHeight(1000, undefined), 900, "8 작업영역 undefined → 한도 900");
eq(saveWindowHeight(1000, NaN), 900, "8 작업영역 NaN → 한도 900");
eq(saveWindowHeight(430, undefined), 430, "8 작업영역을 몰라도 보통 높이는 그대로");
eq(saveWindowHeight(500, 250), 200, "9 아주 작은 화면 → 최소");
for (const bad of [0, -5, NaN, "abc", null, undefined, Infinity, -Infinity]) eq(saveWindowHeight(bad, 900), null, `10 말이 안 되는 h(${String(bad)}) → null`);

console.log(`\n${n} passed`);
