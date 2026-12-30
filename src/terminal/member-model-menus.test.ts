// #6830 — 세션이 뜰 자리의 모델 목록(member-model-menus.ts). 가짜 도구를 진짜 프로세스로 띄워, 무엇이 어느 자리에서 불렸는지 본다.
//  지키는 것: 아는 목록이 새것이면 도구를 부르지 않는다. 묵었으면 묻는다. 도구가 없거나 답하지 않아도 여는 일을 막지 않는다. 남의 자리에서 묻지 않는다.
//  codex 는 서버에 닿으면 목록 파일을 새로 쓰고, 닿지 못하면 파일은 두고 프로그램에 든 옛 목록을 답한다(실측 0.180.0). 가짜 codex 도 그렇게 한다.
//  표의 행 = 아래 시험(F1~F15).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "model-menus-")), bin = path.join(root, "bin"), log = path.join(root, "calls"), host = path.join(root, "host"), members = path.join(root, "it's homes");
for (const d of [bin, host, members]) fs.mkdirSync(d);
Object.assign(process.env, { HOME: host, PATH: `${bin}:/usr/bin:/bin`, LIVELY_MEMBER_HOME_BASE: members });
for (const k of ["CODEX_HOME", "LIVELY_NODE_TOKEN", "LIVELY_GUEST_MEMBER", "LIVELY_MEMBER_EXEC", "LIVELY_SESSION_EXEC"]) delete process.env[k];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { askModelMenu, canAskModels, knownMenu, memberModelMenus, menuAtSeat, toldMenus } = await import("./member-model-menus.js"), { cleanModelMenus, menuIsFresh, tellsGone } = await import("./harness-models.js");
const { withTenant } = await import("../org/tenant-context.js");
const DAY = 24 * 60 * 60_000, codex = { key: "codex", bin: "codex" }, agy = { key: "antigravity", bin: "agy" };
const skip = process.platform === "win32", seatOnly = process.platform !== "linux" && "구성원의 자리는 리눅스에만 있다";

const program = (file: string, body: string): void => fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
/** 가짜 도구 — 불린 것을 적고 body 를 돌린다. */
const tool = (name: string, body: string): void => program(path.join(bin, name), `printf '%s\\n' "${name} $* | HOME=$HOME CODEX_HOME=$CODEX_HOME" >> "${log}"\n${body}`);
const calls = (): string[] => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : []);
const listed = (...slugs: string[]) => ({ models: slugs.map((slug, i) => ({ slug, visibility: "list", priority: i, supported_reasoning_levels: [{ effort: "high" }] })) });
const cached = (home: string, age: number | null, ...slugs: string[]): void => {
  const dir = path.join(home, ".codex"); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "models_cache.json"), JSON.stringify({ ...(age === null ? {} : { fetched_at: new Date(Date.now() - age).toISOString() }), ...listed(...slugs) }));
};
/** 서버에 닿지 못한 codex 의 답 — 종료 코드 0 이고 파일은 그대로다. */
const offline = (...slugs: string[]): string => `cat <<'END'\n${JSON.stringify(listed(...slugs))}\nEND`;
/** 서버에 닿은 codex 의 답 — 목록 파일도 새로 쓴다. */
const answers = (...slugs: string[]): string => `f="\${CODEX_HOME:-$HOME/.codex}"; mkdir -p "$f"; cat > "$f/models_cache.json" <<'END'\n${JSON.stringify({ fetched_at: new Date().toISOString(), ...listed(...slugs) })}\nEND\n${offline(...slugs)}`;
let n = 0;
/** 시험마다 기억이 빈 자리에서 시작한다(기억은 워크스페이스마다 따로다). */
const it = (name: string, fn: () => Promise<void>, o: { skip?: boolean | string } = {}): void => { test(name, { skip: skip || o.skip }, () => {
  for (const f of fs.readdirSync(bin)) fs.rmSync(path.join(bin, f));
  fs.rmSync(log, { force: true }); fs.rmSync(path.join(host, ".codex"), { recursive: true, force: true });
  return withTenant({ id: `00000000-0000-0000-0000-${String(++n).padStart(12, "0")}`, slug: `t${n}` }, fn);
}); };

it("F1 ★ 받은 지 하루가 안 된 목록이 있으면 도구를 부르지 않는다", async () => {
  cached(host, DAY - 60_000, "gpt-6.2-sol"); tool("codex", answers("gpt-9-sol"));
  assert.deepEqual((await menuAtSeat(codex, {}, "gpt-sol"))?.models, ["gpt-6.2-sol"]);
  assert.deepEqual(calls(), []);
});
it("F2 하루의 경계", async () => {
  const at = Date.UTC(2026, 11, 30), menu = (age: number) => ({ models: ["a"], efforts: {}, at: at - age });
  assert.equal(menuIsFresh(menu(DAY - 1), at), true); assert.equal(menuIsFresh(menu(DAY), at), false);
  for (const none of [null, undefined, { models: ["a"], efforts: {} }, { models: ["a"], efforts: {}, at: 0 }]) assert.equal(menuIsFresh(none, at), false);
  //  없어졌다고 보는 것은 다르다 — 다른 컴퓨터가 알린 목록에는 때가 없고, 그것은 지금의 목록이다
  assert.equal(tellsGone(menu(DAY - 1), at), true); assert.equal(tellsGone(menu(DAY), at), false); assert.equal(tellsGone({ models: ["a"], efforts: {} }, at), true);
  for (const none of [null, undefined, { models: [], efforts: {} }, { models: ["a"], efforts: {}, at: 0 }, { ...menu(0), builtin: true }]) assert.equal(tellsGone(none, at), false);
});
it("F3 · F6 ★ 하루가 지났거나 받은 때를 모르는 목록이면 묻고, 그 답을 쓴다", async () => {
  tool("codex", answers("gpt-6.3-sol", "gpt-6-luna"));
  for (const age of [DAY + 60_000, null]) {
    cached(host, age, "gpt-5.6-sol");
    const menu = await menuAtSeat(codex, {}, "gpt-sol");
    assert.deepEqual([menu?.models, menu?.efforts["gpt-6.3-sol"], menuIsFresh(menu)], [["gpt-6.3-sol", "gpt-6-luna"], ["high"], true]);
  }
  assert.deepEqual(calls().map((c) => c.split(" |")[0]), ["codex debug models", "codex debug models"]);
});
it("F3-1 codex 가 답하면서 새로 쓴 파일을 다음에 읽는다 — 세션마다 묻지 않는다", async () => {
  cached(host, 2 * DAY, "gpt-5.6-sol"); tool("codex", answers("gpt-6.2-sol"));
  for (let i = 0; i < 3; i++) assert.deepEqual((await menuAtSeat(codex, {}, "gpt-sol"))?.models, ["gpt-6.2-sol"]);
  assert.equal(calls().length, 1, "🔴 세션을 열 때마다 물었다");
});
it("F13 ★ 서버에 닿지 못한 codex 의 답은 새 목록이 아니다 — 받아 둔 파일이 있으면 그것을, 없을 때만 그 답을 쓴다", async () => {
  tool("codex", offline("gpt-5.6-sol")); cached(host, 2 * DAY, "gpt-6.2-sol");
  for (let i = 0; i < 2; i++) {
    const menu = await menuAtSeat(codex, {}, "gpt-sol");
    assert.deepEqual([menu?.models, menu?.builtin, menuIsFresh(menu)], [["gpt-6.2-sol"], undefined, false], "🔴 프로그램에 든 옛 목록을 새것으로 다뤘다");
  }
  assert.equal(calls().length, 2, "묵은 목록이라 다음에 또 묻는다");
  fs.rmSync(path.join(host, ".codex"), { recursive: true });
  const own = await askModelMenu(codex);
  assert.deepEqual([own?.models, own?.builtin, menuIsFresh(own)], [["gpt-5.6-sol"], true, false]);
});
it("F4 · F5 ★ 물어도 답이 없으면 묵은 목록이라도 쓰고, 그것도 없으면 모른다고 한다", async () => {
  const fails = ["exit 1", "echo broken; exit 0", `${offline("gpt-6.3-sol")}\nexit 3`, `printf '{"models":['`];
  for (const body of [null, ...fails]) {
    if (body) tool("codex", body);
    fs.rmSync(path.join(host, ".codex"), { recursive: true, force: true });
    await withTenant({ id: `00000000-0000-0000-0001-${String(++n).padStart(12, "0")}`, slug: "x" }, async () => {
      assert.equal(await menuAtSeat(codex, {}, "gpt-sol"), null, `아무것도 없다 — ${body}`);
      cached(host, 2 * DAY, "gpt-6.1-sol");
      assert.deepEqual((await menuAtSeat(codex, {}, "gpt-sol"))?.models, ["gpt-6.1-sol"], `묵은 목록 — ${body}`);
    });
  }
  assert.equal(calls().length, 2 * fails.length);
});
it("F7 · F14 ★ 표준 입력을 기다리는 도구에 매달리지 않고, 답하지 않는 도구와 중계는 상한에서 그만둔다", async () => {
  process.env.LIVELY_MEMBER_EXEC = path.join(root, "relay7");   // 진짜 중계는 입력의 끝을 전하지 않는다(terminal-member-fs nodeJsonAt)
  program(process.env.LIVELY_MEMBER_EXEC, `[ "$1" = box_stuck ] && exec sleep 18\nshift 2; p="${root}/open.$$"; mkfifo "$p"; exec 9<>"$p"; rm "$p"; exec "$@" <&9`);
  try {
    tool("agy", "cat >/dev/null; echo gemini-4-hydrogen-high"); tool("codex", "sleep 40"); tool("grok", "sleep 40");
    const at = Date.now(), seats = seatOnly ? [{}] : [{}, { osUser: "box_slow" }];
    for (const seat of seats) assert.deepEqual((await askModelMenu(agy, seat))?.models, ["gemini-4-hydrogen-high"]);
    assert.ok(Date.now() - at < 5_000, "🔴 표준 입력을 닫지 않았다");
    const stuck = seatOnly ? [] : [askModelMenu(codex, { osUser: "box_stuck" })];
    assert.deepEqual(await Promise.all([...seats.flatMap((seat) => [askModelMenu(codex, seat), askModelMenu({ key: "grok", bin: "grok" }, seat)]), ...stuck]), [...seats.flatMap(() => [null, null]), ...stuck.map(() => null)]);
    assert.ok(Date.now() - at < 17_500, "🔴 끝날 때까지 기다렸다");
  } finally { delete process.env.LIVELY_MEMBER_EXEC; }
});
it("F8 ★ 목록 파일이 없는 도구는 물어 들은 것을 기억한다", async () => {
  tool("agy", "echo gemini-helium-high; echo gemini-4-hydrogen-high");
  assert.equal(await knownMenu("antigravity", {}, "gemini-hydrogen-high"), null); assert.deepEqual(toldMenus(), {});
  for (let i = 0; i < 2; i++) assert.deepEqual((await menuAtSeat(agy, {}, "gemini-hydrogen-high"))?.models, ["gemini-helium-high", "gemini-4-hydrogen-high"]);
  assert.deepEqual(calls().map((c) => c.split(" |")[0]), ["agy models"]);
  assert.deepEqual(toldMenus("box_kim"), {}, "🔴 다른 사람의 자리에 섞였다");
  assert.deepEqual(Object.keys((await memberModelMenus(null))!), ["antigravity"]);
  cached(host, 0, "gpt-6.2-sol"); assert.deepEqual(Object.keys((await memberModelMenus(null, { fresh: true }))!).sort(), ["antigravity", "codex"], "codex 의 파일과 함께 준다");
  tool("agy", "exit 1"); assert.equal(await askModelMenu(agy), null); assert.equal((await knownMenu("antigravity", {}, ""))?.models.length, 2, "🔴 실패한 답이 들은 것을 지웠다");
});
it("F15 ★ 답이 길어도 자르지 않는다 — 잘린 자리의 모델을 없어졌다고 하게 된다. 다른 컴퓨터로 보낼 때만 자른다", async () => {
  tool("opencode", "i=0; while [ $i -lt 300 ]; do i=$((i+1)); echo openrouter/m-a$i; done");
  const menu = await menuAtSeat({ key: "opencode", bin: "opencode" }, {}, "openrouter/m-a300");
  assert.deepEqual([menu?.models.length, menu?.models[299], toldMenus().opencode?.models.length], [300, "openrouter/m-a300", 300]);
  assert.equal(cleanModelMenus(toldMenus())?.opencode?.models.length, 64);
});
it("F8-1 아무것도 모르면 null 이다(화면은 카탈로그로 그린다)", async () => { assert.equal(await memberModelMenus(null), null); });
it("F9 ★ 구성원의 자리 — 세션을 주면 그 세션 안에서, 안 주면 그 사람의 자리에서 묻는다. 홈은 그 사람의 것이다", async () => {
  const relay = (name: string): string => { const f = path.join(root, name); program(f, `printf '%s\\n' "${name} $1" >> "${log}"; shift 2; HOME=/elsewhere exec "$@"`); return f; };
  process.env.LIVELY_MEMBER_EXEC = relay("member"); process.env.LIVELY_SESSION_EXEC = relay("session");
  try {
    const home = path.join(members, "box_kim"); cached(home, 2 * DAY, "gpt-5.6-sol"); tool("codex", answers("gpt-6.2-sol"));
    assert.deepEqual((await menuAtSeat(codex, { osUser: "box_kim", sessionId: "box-kim-1" }, "gpt-sol"))?.models, ["gpt-6.2-sol"]);
    assert.deepEqual(calls(), ["member box_kim", "session box-kim-1", `codex debug models | HOME=${home} CODEX_HOME=`], "파일은 그 사람의 자리에서 읽고, 도구는 그 세션 안에서 부른다");
    fs.rmSync(log); await askModelMenu(codex, { osUser: "box_kim" });
    assert.deepEqual(calls().slice(0, 1), ["member box_kim"]);
    tool("codex", offline("gpt-5.4-sol")); cached(home, 2 * DAY, "gpt-6.2-sol"); const seat = { osUser: "box_kim", sessionId: "box-kim-1" }, kept = await askModelMenu(codex, seat);
    assert.deepEqual([kept?.models, kept?.builtin, menuIsFresh(kept)], [["gpt-6.2-sol"], undefined, false], "F13 — 서버에 닿지 못한 답보다 받아 둔 파일이 먼저다");
    fs.rmSync(path.join(home, ".codex"), { recursive: true }); const own = await askModelMenu(codex, seat); assert.deepEqual([own?.models, own?.builtin], [["gpt-5.4-sol"], true]);
    cached(home, 2 * DAY, "gpt-5.6-sol"); program(process.env.LIVELY_SESSION_EXEC, "exit 1"); await memberModelMenus("box_kim", { fresh: true });
    assert.deepEqual((await menuAtSeat(codex, { osUser: "box_kim", sessionId: "box-kim-1" }, "gpt-sol"))?.models, ["gpt-5.6-sol"], "세션에 닿지 못하면 아는 것을 쓴다");
  } finally { delete process.env.LIVELY_MEMBER_EXEC; delete process.env.LIVELY_SESSION_EXEC; }
}, { skip: seatOnly });
it("F10 ★ 여럿이 쓰는 컴퓨터는 그 사람의 codex 홈을 읽고 그 환경으로 묻는다", async () => {
  cached(host, 0, "gpt-6.1-sol"); const own = path.join(root, "own"), env = { ...process.env, CODEX_HOME: path.join(own, ".codex") };
  cached(own, 0, "gpt-6.2-sol"); assert.deepEqual((await menuAtSeat(codex, { env }, "gpt-sol"))?.models, ["gpt-6.2-sol"], "🔴 그 컴퓨터 주인의 목록을 썼다");
  cached(own, 2 * DAY, "gpt-6.2-sol"); tool("codex", answers("gpt-6.3-sol"));
  assert.deepEqual((await menuAtSeat(codex, { env }, "gpt-sol"))?.models, ["gpt-6.3-sol"]);
  assert.deepEqual(calls(), [`codex debug models | HOME=${host} CODEX_HOME=${env.CODEX_HOME}`]);
});
it("F11 목록을 물을 수 없는 하네스는 부르지 않는다", async () => {
  for (const key of ["claude", "cursor", "nope"]) {
    tool(key, "echo a-1"); assert.equal(canAskModels(key), false);
    assert.equal(await menuAtSeat({ key, bin: key }, {}, "opus"), null, key);
  }
  for (const key of ["constructor", "__proto__"]) assert.equal(canAskModels(key), false, key);
  assert.deepEqual(calls(), []);
});
it("F12 ★ 이 프로세스의 자리는 기억하지 않는다 — 목록이 그새 바뀌었으면 다음 세션부터 새 목록이다", async () => {
  cached(host, 0, "gpt-6.2-sol"); assert.deepEqual((await menuAtSeat(codex, {}, "gpt-6.2-sol"))?.models, ["gpt-6.2-sol"]);
  cached(host, 0, "gpt-6.3-sol"); for (const want of ["gpt-6.2-sol", "gpt-sol", ""]) assert.deepEqual((await menuAtSeat(codex, {}, want))?.models, ["gpt-6.3-sol"], `🔴 없어진 모델이 아직 있다고 했다 — ${want}`);
  fs.rmSync(path.join(host, ".codex"), { recursive: true }); assert.equal(await knownMenu("codex", {}, "gpt-sol"), null); assert.deepEqual(calls(), []);
});
it("F12-1 ★ 구성원의 자리는 왕복이 있어 기억한 것을 쓴다. 거기 원하는 이름이 없으면 다시 읽는다 — 계열 이름이면 같은 계열이 있는지 본다", async () => {
  process.env.LIVELY_MEMBER_EXEC = path.join(root, "member12"); program(process.env.LIVELY_MEMBER_EXEC, 'shift 2; exec "$@"');
  try {
    const home = path.join(members, "box_lee"), want = async (name: string) => (await knownMenu("codex", { osUser: "box_lee" }, name))?.models.length;
    cached(home, 0, "gpt-6.2-sol"); await want("gpt-sol"); cached(home, 0, "gpt-6.2-sol", "gpt-7-nova");
    assert.equal(await want("gpt-sol"), 1, "있는 계열이면 기억을 쓴다"); assert.equal(await want("gpt-6.2-sol"), 1); assert.equal(await want(""), 1, "고른 모델이 없다");
    assert.equal(await want("gpt-nova"), 2, "🔴 방금 생긴 계열을 모른다고 했다");
    cached(home, 0, "gpt-6.2-sol", "gpt-7-nova", "gpt-8-nova"); assert.equal(await want("gpt-8-nova"), 3, "🔴 방금 생긴 모델을 모른다고 했다");
  } finally { delete process.env.LIVELY_MEMBER_EXEC; }
}, { skip: seatOnly });
