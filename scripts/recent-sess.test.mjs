// #6835 — «최근 세션» 의 순서(web/v2/recent-sess.ts). 원준 2026-12-24: «가장 최근에 완료되어서 알림이 뜬거나, 최근에 이 세션에서 무언가 시켰거나».
//
//  | 세션                                             | 서는 때                         |
//  | 도는 중 · 시킨 때를 안다                         | 시킨 때(«지금» 이 아니다)       |
//  | 도는 중 · 끝났다가 스스로 다시 돈다              | 직전에 끝난 때                  |
//  | 도는 중 · 시킨 때도 기록도 없다                  | 만든 때 · 마지막으로 연 때      |
//  | 끝났다                                           | 끝난 때(시킨 때보다 늦다)       |
//  | 답을 기다린다(도는 표식이 함께 와도)             | 기다리기 시작한 때              |
//  | 셸 · 프로그램이 계속 돈다                        | 내가 마지막으로 연 때           |
//  | 셸 · 멈췄다 / 안에서 띄운 AI 가 기다린다         | 멈춘 때 / 기다리기 시작한 때    |
//  | 구 서버(시킨 때가 안 온다) · 끝났다              | 종전 그대로(lastSeen)           |
import assert from "node:assert/strict";
import { recentAt, sortRecentSess } from "../public/app/v2/recent-sess.js";

const now = 1_790_000_000_000, MIN = 60_000, ago = (m) => now - m * MIN, sec = (m) => ago(m) / 1000;
const s = (id, seen, raw = {}, more = {}) => ({ id, lastSeen: ago(seen), createdAt: ago(9000), raw, ...more });
const at = (x) => (now - recentAt(x)) / MIN;

assert.equal(at(s("도는 중", 0, { working: true, lastPromptAt: sec(12) })), 12);
assert.equal(at(s("스스로 다시", 0, { working: true, lastPromptAt: sec(300) }, { logAt: ago(4) })), 4);
assert.equal(at(s("모르는 도는 중", 0, { working: true, lastViewed: sec(50) })), 50);
assert.equal(at(s("끝남", 3, { lastPromptAt: sec(40) })), 3);
assert.equal(at(s("기다림", 2, { working: true, awaiting: true, lastPromptAt: sec(40) })), 2);
assert.equal(at(s("셸", 0, { harness: "shell", working: true, lastAttached: sec(1060) })), 1060);
assert.equal(at(s("멈춘 셸", 1440, { harness: "shell" })), 1440, "지난주에 만들어 어제 쓴 셸은 어제 자리다");
assert.equal(at(s("셸 안 AI 가 기다림", 3, { harness: "shell", working: true, awaiting: true, lastAttached: sec(500) })), 3);
assert.equal(at(s("구 서버", 7)), 7);
assert.equal(at({ lastSeen: ago(7) }), 7, "raw 가 없는 기록 줄");

//  신고 재현 — 켜 둔 셸과 한참 전에 시킨 도는 세션 셋이 세 줄을 다 차지해, 방금 끝난 세션이 밀렸다.
const rows = [
  s("셸", 0, { harness: "shell", working: true, lastAttached: sec(1060) }),
  ...[90, 60, 30].map((m) => s("도는 " + m, 0, { working: true, lastPromptAt: sec(m) })),
  s("방금 끝남", 5, { lastPromptAt: sec(45) }),
  s("방금 시킴", 0, { working: true, lastPromptAt: sec(1) }),
];
const before = rows.map((x) => x.id);
assert.deepEqual(sortRecentSess(rows).map((x) => x.id), ["방금 시킴", "방금 끝남", "도는 30", "도는 60", "도는 90", "셸"]);
assert.deepEqual(rows.map((x) => x.id), before, "받은 목록의 차례는 건드리지 않는다");
console.log("ok  최근 세션은 시킨 때 · 끝난 때로 선다");
