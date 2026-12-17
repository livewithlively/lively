// #6237 — AI 계정 목록의 «내 컴퓨터에서 로그인돼 있나»(pc 칸) 판정 표. 가져오기의 «연결됨» · 새 세션의 AI 기본값이 이 칸을 본다.
// 실행: npm run build && node dist/terminal/pc-login.test.js
import { test } from "node:test";
import assert from "node:assert/strict";
import { pcOperation, personalPc, pcLoginOf, pcDevicesOf, type PcNode } from "./pc-login.js";

const N = (name: string, o: Partial<PcNode> = {}): PcNode =>
  ({ name, mine: true, online: true, harnesses: ["claude", "codex", "shell"], logins: { claude: true, codex: false }, ...o });

test("D1 Import only exposes owned computers and measured installation, including offline and unknown", () => {
  const own = { id: "a", name: "A", owner_member: "me", enabled: true, agent_harnesses: null };
  const nodes = [own, { ...own, id: "other", owner_member: "someone" }, { ...own, id: "cut", enabled: false }];
  const live = [{ id: "a", online: true, logins: { claude: true } }, { id: "cut", online: true, logins: { claude: true } }];
  assert.deepEqual(pcDevicesOf("me", nodes, live), [
    { id: "a", name: "A", online: true, harnesses: null, logins: { claude: true } },
    { id: "cut", name: "A", online: false, harnesses: null, logins: null },
  ]);
  assert.deepEqual(pcDevicesOf("", nodes, live), []);
  assert.deepEqual(pcDevicesOf("me", [own], []), [{ id: "a", name: "A", online: false, harnesses: null, logins: null }]);
});

test("D2 (#6555) 가져오기에 그 컴퓨터의 배터리 · 덮개를 싣는다 — 잰 값만 · 꺼져 있어도 마지막 보고 · 못 쟀으면 칸 없음", () => {
  const own = { id: "a", name: "A", owner_member: "me", enabled: true, agent_harnesses: null };
  const hw = { battery: false, lid: false };
  assert.deepEqual(pcDevicesOf("me", [{ ...own, keep_awake: { hardware: hw } }], [])[0]?.hardware, hw, "꺼진 컴퓨터도 마지막에 잰 값을 싣는다");
  assert.deepEqual(pcDevicesOf("me", [{ ...own, keep_awake: { hardware: { battery: true, lid: true } } }], [{ id: "a", online: true }])[0]?.hardware, { battery: true, lid: true });
  assert.equal("hardware" in pcDevicesOf("me", [{ ...own, keep_awake: null }], [])[0]!, false, "보고가 없으면 칸이 없다");
  assert.equal("hardware" in pcDevicesOf("me", [{ ...own, keep_awake: {} }], [])[0]!, false, "옛 연결 프로그램(하드웨어 칸 없음)");
  assert.equal("hardware" in pcDevicesOf("me", [{ ...own, keep_awake: { hardware: { battery: "false", lid: false } } }], [])[0]!, false, "참·거짓이 아닌 값을 믿는다");
  assert.deepEqual(Object.keys(pcDevicesOf("me", [{ ...own, keep_awake: { hardware: { ...hw, extra: "x" } as never } }], [])[0]!.hardware!), ["battery", "lid"], "보고에 딸린 다른 칸까지 내보낸다");
});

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


test("remote AI management needs an enabled, connected personal PC owned by the caller", () => {
  const row = { kind: "member", owner_member: "me", enabled: true };
  const peer = { kind: "member", owner: "me", online: true };
  assert.ok(personalPc("me", row, peer, false));
  for (const bad of [null, { ...row, kind: "worker" }, { ...row, owner_member: "other" }, { ...row, enabled: false }])
    assert.equal(personalPc("me", bad, peer, false), false);
  for (const bad of [undefined, { ...peer, kind: "worker" }, { ...peer, owner: "other" }, { ...peer, online: false }])
    assert.equal(personalPc("me", row, bad, false), false);
  assert.equal(personalPc("me", row, peer, true), false);
});


test("shared computer access is distinct from host access and is checked on every operation", () => {
  const row = { id: "mac", name: "Mac", owner_member: "owner", shared: true, enabled: true, kind: "member", agent_harnesses: ["claude"] };
  const peer = { id: row.id, online: true, owner: "owner", kind: row.kind, logins: { claude: true } };
  assert.equal(pcOperation("owner", row, peer, false), "pcAi");
  assert.equal(pcOperation("guest", row, peer, false), "pcAiMember");
  assert.equal(pcOperation("guest", { ...row, kind: "worker" }, { ...peer, kind: "worker" }, false), "pcAiMember");
  for (const bad of [{ ...row, shared: false }, { ...row, enabled: false }, { ...row, owner_member: "new" }, { ...row, kind: "worker" }])
    assert.equal(pcOperation("guest", bad, peer, false), null);
  assert.equal(pcOperation("guest", row, peer, true), null);
  assert.equal(pcOperation("guest", row, { ...peer, online: false }, false), null);
  assert.equal(pcOperation("", row, peer, false), null);
  assert.equal(pcDevicesOf("guest", [row], [peer])[0]?.logins, null);
  assert.equal(pcDevicesOf("guest", [row], [])[0]?.online, false);
  assert.equal(pcDevicesOf("guest", [{ ...row, shared: false }], [peer]).length, 0);
});
