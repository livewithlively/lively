// #6237 — AI 계정 목록의 «내 컴퓨터에서 로그인돼 있나»(pc 칸) 판정 표. 가져오기의 «연결됨» · 새 세션의 AI 기본값이 이 칸을 본다.
// 실행: npm run build && node dist/terminal/pc-login.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { pcLoginOf, type PcNode } from "./pc-login.js";

const N = (name: string, o: Partial<PcNode> = {}): PcNode =>
  ({ name, mine: true, online: true, harnesses: ["claude", "codex", "shell"], logins: { claude: true, codex: false }, ...o });

test("C1 켜 둔 내 컴퓨터에 그 AI 가 없으면 칸을 싣지 않는다(null) — 컴퓨터가 없음 · 꺼짐 · 그 AI 가 안 깔림", () => {
  assert.equal(pcLoginOf("claude", []), null);
  assert.equal(pcLoginOf("claude", [N("mac", { online: false })]), null, "꺼진 컴퓨터는 보지 않는다");
  assert.equal(pcLoginOf("claude", [N("mac", { harnesses: ["codex", "shell"] })]), null, "그 AI 가 깔리지 않았다");
});

test("C2 ★ 어느 내 컴퓨터에서든 로그인돼 있으면 참 — 그 컴퓨터 이름과 함께", () => {
  assert.deepEqual(pcLoginOf("claude", [N("win", { logins: { claude: false } }), N("mac")]), { loggedIn: true, node: "mac" });
});

test("C3 켜 둔 내 컴퓨터가 모두 «로그인 전» 이라고 알렸으면 거짓", () => {
  assert.deepEqual(pcLoginOf("codex", [N("mac"), N("win", { logins: { codex: false } })]), { loggedIn: false, node: "mac" });
});

test("C4 ★ 모르는 컴퓨터(구 번들 · 그 AI 를 잴 줄 모름)가 하나라도 있으면 모름 — «로그인 전» 으로 단정하지 않는다", () => {
  assert.deepEqual(pcLoginOf("codex", [N("mac"), N("old", { logins: null })]), { loggedIn: null, node: "old" });
  assert.deepEqual(pcLoginOf("codex", [N("mac", { logins: { claude: true } })]), { loggedIn: null, node: "mac" }, "표에 그 AI 가 없다");
});

test("C5 ★ 공유 컴퓨터의 로그인은 내 로그인이 아니다 — 보지 않는다", () => {
  assert.equal(pcLoginOf("claude", [N("shared", { mine: false })]), null);
  assert.deepEqual(pcLoginOf("claude", [N("shared", { mine: false }), N("mac", { logins: { claude: false } })]), { loggedIn: false, node: "mac" });
});
