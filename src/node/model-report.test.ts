// #6830 — 노드가 제 도구들에게 모델을 물어 게이트웨이에 알린다(model-report.ts). 가짜 도구를 진짜 프로세스로 띄우고, 보낸 글과 부른 횟수를 본다.
//  지키는 것: 연결(hello)이 도구의 답을 기다리지 않는다. 자주 묻지 않는다. 답을 못 들으면 앞의 목록을 지킨다. 표의 행 = 아래 시험(G1~G9).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import test, { type TestContext } from "node:test";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "model-report-")), bin = path.join(root, "bin"), log = path.join(root, "calls"), home = path.join(root, "home");
for (const d of [bin, home]) fs.mkdirSync(d);
Object.assign(process.env, { HOME: home, PATH: `${bin}:/usr/bin:/bin` });
for (const k of ["CODEX_HOME", "LIVELY_GUEST_MEMBER"]) delete process.env[k];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { reportNodeModels } = await import("./model-report.js");
const { withTenant } = await import("../org/tenant-context.js");
const HOUR = 60 * 60_000, hello = { t: "hello", ver: 1, node: "test", platform: "linux" } as const;
const tool = (name: string, body: string): void => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\n${body}\n`, { mode: 0o755 });
const calls = (): string[] => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").sort() : []);
const until = async (ok: () => boolean, why: string): Promise<void> => { for (let i = 0; !ok(); i++) { assert.ok(i < 500, why); await wait(10); } };
let n = 0;
/** 시험마다 묻지 않은 컴퓨터에서 시작한다. 시계와 1분 간격은 손으로 돌리고, 도구는 진짜로 돈다. */
const it = (name: string, fn: (t: TestContext, link: () => { readyState: 1 | 3; got: Array<{ t: string; models?: Record<string, { models: string[] }> }>; send: (s: unknown) => void }) => Promise<void>): void => {
  test(name, { skip: process.platform === "win32" }, (t) => {
    for (const f of fs.readdirSync(bin)) fs.rmSync(path.join(bin, f));
    fs.rmSync(log, { force: true }); fs.rmSync(path.join(home, ".codex"), { recursive: true, force: true });
    t.mock.timers.enable({ apis: ["setInterval", "Date"], now: Date.UTC(2026, 11, 30) });
    const link = () => { const got: never[] = []; return { readyState: 1 as 1 | 3, got, send: (s: unknown) => { got.push(JSON.parse(String(s)) as never); } }; };
    return withTenant({ id: `00000000-0000-0000-0002-${String(++n).padStart(12, "0")}`, slug: `r${n}` }, () => fn(t, link));
  });
};
const models = (...names: string[]) => ({ models: names, efforts: {} });

it("G1 · G2 · G7 ★ hello 를 먼저 보내고, 깔린 도구에게만 물어 이어서 알린다", async (_t, link) => {
  tool("agy", "sleep 0.5; echo gemini-4-hydrogen-high"); tool("grok", "echo grok-4.6");
  const ws = link(), timer = await reportNodeModels(ws, hello, { installed: () => ["claude", "antigravity"] });
  assert.deepEqual(ws.got, [hello], "🔴 도구가 답할 때까지 연결을 미뤘다");
  await until(() => ws.got.length > 1, "묻지 않았다");
  assert.deepEqual(ws.got[1], { t: "models", models: { antigravity: models("gemini-4-hydrogen-high") } });
  assert.deepEqual(calls(), ["agy models"], "🔴 깔리지 않은 도구를 불렀다"); clearInterval(timer!);
});
it("G3 · G5 · G6 ★ 6시간마다 한 번만 묻고, 바뀐 것만 보내고, 답을 못 들으면 앞의 목록을 지킨다", async (t, link) => {
  tool("agy", "echo gemini-helium-high");
  const ws = link(), timer = await reportNodeModels(ws, hello, { installed: () => ["antigravity"] });
  await until(() => ws.got.length > 1, "묻지 않았다");
  t.mock.timers.tick(6 * HOUR - 60_000); await wait(100);
  assert.deepEqual([calls().length, ws.got.length], [1, 2], "🔴 6시간이 안 됐는데 다시 물었거나, 같은 목록을 다시 보냈다");
  tool("agy", "exit 1"); t.mock.timers.tick(60_000); await until(() => calls().length === 2, "6시간이 지났는데 묻지 않았다"); await wait(100);
  assert.equal(ws.got.length, 2, "🔴 실패한 답으로 목록을 지웠다");
  tool("agy", "echo gemini-helium-high; echo gemini-5-hydrogen-high"); t.mock.timers.tick(6 * HOUR); await until(() => ws.got.length === 3, "새 목록을 보내지 않았다");
  assert.deepEqual(ws.got[2], { t: "models", models: { antigravity: models("gemini-helium-high", "gemini-5-hydrogen-high") } }); clearInterval(timer!);
});
it("G4 ★ 끊겼다 이어지면 다시 묻지 않고, 들은 목록을 hello 에 싣는다", async (_t, link) => {
  tool("agy", "echo gemini-helium-high"); const o = { installed: () => ["antigravity"] };
  const first = link(), a = await reportNodeModels(first, hello, o); await until(() => first.got.length > 1, "묻지 않았다"); clearInterval(a!);
  const second = link(), b = await reportNodeModels(second, hello, o); await wait(100);
  assert.deepEqual(second.got, [{ ...hello, models: { antigravity: models("gemini-helium-high") } }]); assert.equal(calls().length, 1); clearInterval(b!);
});
it("G3-1 나중에 깔린 도구는 다음 1분에 묻는다", async (t, link) => {
  const installed: string[] = [], ws = link(), timer = await reportNodeModels(ws, hello, { installed: () => installed });
  await wait(50); assert.deepEqual(calls(), []);
  tool("grok", "echo grok-4.6"); installed.push("grok"); t.mock.timers.tick(60_000); await until(() => ws.got.length > 1, "묻지 않았다");
  assert.deepEqual(ws.got[1]!.models, { grok: models("grok-4.6") }); clearInterval(timer!);
});
it("G7-1 ★ codex 는 답하면서 새로 쓴 파일이 정본이다 — 오래 켜지 않은 컴퓨터의 없어진 모델이 사라진다. 받은 때는 보내지 않는다", async (_t, link) => {
  const file = path.join(home, ".codex", "models_cache.json"), list = (slug: string) => JSON.stringify({ fetched_at: "2026-12-30T00:00:00Z", models: [{ slug, visibility: "list", supported_reasoning_levels: [{ effort: "high" }] }] });
  fs.mkdirSync(path.dirname(file)); fs.writeFileSync(file, list("gpt-5.6-sol")); fs.utimesSync(file, 1, 1);
  tool("codex", `cat > "${file}" <<'END'\n${list("gpt-6.2-sol")}\nEND\ncat "${file}"`);
  const ws = link(), timer = await reportNodeModels(ws, { ...hello, harnesses: ["codex"] }); await until(() => ws.got.length > 1, "묻지 않았다");
  const sent = (slug: string) => ({ codex: { models: [slug], efforts: { [slug]: ["high"] } } });
  assert.deepEqual(ws.got.map((m) => m.models), [sent("gpt-5.6-sol"), sent("gpt-6.2-sol")]); assert.deepEqual(calls(), ["codex debug models"]); clearInterval(timer!);
});
it("G8 닫힌 연결에는 보내지 않고, 닫힌 채 시작하면 타이머도 세우지 않는다", async (t, link) => {
  tool("agy", "sleep 0.2; echo gemini-helium-high"); const ws = link(), timer = await reportNodeModels(ws, hello, { installed: () => ["antigravity"] });
  ws.readyState = 3; await until(() => calls().length === 1, "묻지 않았다"); await wait(400); t.mock.timers.tick(60_000); await wait(50); assert.equal(ws.got.length, 1); clearInterval(timer!);
  const closed = link(); closed.readyState = 3; assert.equal(await reportNodeModels(closed, hello, {}), null); assert.deepEqual(closed.got, []);
});
it("G9 격리 실행은 관리 프로그램의 자리에서 묻지 않는다", async (_t, link) => {
  tool("codex", "exit 0"); process.env.LIVELY_GUEST_MEMBER = "kim";
  try { const ws = link(), timer = await reportNodeModels(ws, hello, { run: () => Promise.reject(new Error("unavailable")), installed: () => ["codex"] }); await wait(100); assert.deepEqual([ws.got, calls()], [[hello], []]); clearInterval(timer!); }
  finally { delete process.env.LIVELY_GUEST_MEMBER; }
});
