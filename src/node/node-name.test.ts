// 컴퓨터 이름 바꾸기(#5965 설정 «내 컴퓨터») — normalizeNodeName 엣지 표 + 라우트 배선.
//  | 입력                         | 기대                |
//  | "사무실 iMac"                | 그대로              |
//  | "  사무실  iMac  "           | "사무실 iMac"        |
//  | "사무실\niMac" · "\t"          | 제어 문자 → 공백 하나 |
//  | "" · "   " · "\n"            | null(거절)          |
//  | 숫자 · null · undefined · 객체 | null                |
//  | 정확히 40자(한글)             | 그대로(경계)         |
//  | 41자                         | null(자르지 않는다)  |
//  | 이모지 40개(서로게이트 쌍)    | 그대로(글자 단위)    |
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeNodeName, NODE_NAME_MAX } from "./node-access.js";

let pass = 0;
const ok = (n: string) => { pass++; console.log(`ok  ${n}`); };

assert.equal(normalizeNodeName("사무실 iMac"), "사무실 iMac"); ok("N1 그대로");
assert.equal(normalizeNodeName("  사무실  iMac  "), "사무실 iMac"); ok("N2 공백 정리");
assert.equal(normalizeNodeName("사무실\niMac"), "사무실 iMac"); assert.equal(normalizeNodeName("a\t\u0007b"), "a b"); ok("N3 제어 문자");
for (const v of ["", "   ", "\n"]) assert.equal(normalizeNodeName(v), null, JSON.stringify(v)); ok("N4 빈 이름 거절");
for (const v of [3, null, undefined, { name: "x" }]) assert.equal(normalizeNodeName(v), null); ok("N5 문자열 아님 거절");
assert.equal(NODE_NAME_MAX, 40);
assert.equal(normalizeNodeName("가".repeat(40)), "가".repeat(40)); ok("N6 정확히 40자 통과");
assert.equal(normalizeNodeName("가".repeat(41)), null); ok("N7 41자 거절");
assert.equal(normalizeNodeName("💻".repeat(40)), "💻".repeat(40)); ok("N8 이모지는 글자 단위로 센다");

//  배선 — 이름 창구는 주인 확인(requireOwn)을 지나고 정규화한 값만 저장한다. 목록의 mine=1 은 관리자 예외 없이 내 것만.
const routes = readFileSync(new URL("../../src/node/routes.ts", import.meta.url), "utf8");
const at = routes.indexOf('"/api/ui/nodes/:id/name"');
assert.ok(at > 0, "이름 창구가 없다");
const body = routes.slice(at, routes.indexOf("app.post(", at + 10));
assert.ok(body.indexOf("requireOwn(") > 0 && body.indexOf("requireOwn(") < body.indexOf("setNodeName("), "주인 확인 전에 이름을 바꾼다");
assert.match(body, /normalizeNodeName\(/, "정규화 없이 저장한다");
assert.match(body, /setNodeName\(n\.id, name\)/, "정규화한 값이 아니라 원문을 저장한다");
ok("N9 이름 창구 배선");
assert.match(routes, /mine \? n\.owner_member === me\s*\n\s*: \(isAdmin\(u\) \|\| n\.owner_member === me\)/, "mine=1 이 관리자에게 남의 것까지 준다");
ok("N10 mine=1 은 내 것만");
console.log(`node-name: ${pass} ok`);
