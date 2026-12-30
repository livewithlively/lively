// #6830 — 위탁의 모델(tasks.ts spawnTaskSession). 띄우기 직전에 그 컴퓨터의 도구가 답한 목록에서 정한다.
//  가짜 도구가 실제로 받은 인자로 본다. 표의 행 = 아래 시험(T1~T7).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "task-model-")), bin = path.join(root, "bin"), log = path.join(root, "calls"), pane = path.join(root, "pane"), home = path.join(root, "home");
for (const d of [bin, home, path.join(root, "shared")]) fs.mkdirSync(d);
Object.assign(process.env, { HOME: home, PATH: `${bin}:/usr/bin:/bin`, TMUX_BIN: path.join(bin, "tmux"), TERMINAL_ROOT_SHARED: path.join(root, "shared"), LIVELY_MULTIPROFILE: "0" });
for (const k of ["ITEMS_DATABASE_URL", "CODEX_HOME", "LIVELY_MEMBER_EXEC", "LIVELY_SESSION_EXEC", "LIVELY_GUEST_MEMBER"]) delete process.env[k];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const { spawnTaskSession } = await import("./tasks.js");
const { withTenant } = await import("../org/tenant-context.js");
const program = (name: string, body: string): void => fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
//  tmux 는 판의 명령(마지막 인자)만 적어 둔다. 뒤이은 set-option 들은 지나간다.
program("tmux", `[ "$1" = new-session ] || exit 0\nfor a in "$@"; do case "$a" in ";") break;; esac; last=$a; done; printf %s "$last" > "${pane}"`);
const listed = (...slugs: string[]): string => JSON.stringify({ fetched_at: new Date().toISOString(), models: slugs.map((slug, i) => ({ slug, visibility: "list", priority: i, supported_reasoning_levels: [{ effort: "high" }] })) });
/** 그 도구가 목록을 물으면 answer 를 답하고, 일을 시키면 받은 인자를 적는다. */
const tool = (name: string, ask: string, answer: string | null): void => program(name, `printf '%s\\n' "${name} $*" >> "${log}"\ncase "$*" in "${ask}") ${answer === null ? "exit 1" : `cat <<'END'\n${answer}\nEND\n`} ;; esac`);
let n = 0;
/** 위탁 하나를 띄워 그 판의 명령을 돌리고, 도구가 불린 것을 준다. known 은 codex 가 받아 둔 목록이다. */
async function run(harness: string, flags: Record<string, string>, known: string[] = []): Promise<{ asked: string[]; worked: string }> {
  fs.rmSync(log, { force: true }); fs.rmSync(path.join(home, ".codex"), { recursive: true, force: true });
  if (known.length) { fs.mkdirSync(path.join(home, ".codex")); fs.writeFileSync(path.join(home, ".codex/models_cache.json"), listed(...known)); }
  const taskId = 910000 + ++n;
  await withTenant({ id: `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`, slug: `t${n}` }, () =>
    spawnTaskSession({ user: { userId: "probe" }, rootKey: "shared", subpath: "", prompt: "ping", harness, flags, taskId } as unknown as Parameters<typeof spawnTaskSession>[0]));
  const before = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [];
  spawnSync("sh", ["-c", fs.readFileSync(pane, "utf8")], { env: process.env, timeout: 20_000 });
  const after = fs.readFileSync(log, "utf8").trim().split("\n").slice(before.length);
  assert.equal(after.length, 1, `도구가 한 번 돌지 않았다: ${after.join(" / ")}`);
  return { asked: before, worked: after[0]! };
}
const modelOf = (cmd: string): string => / --model (\S+)/.exec(cmd)?.[1] ?? "";
const it = (name: string, fn: () => Promise<void>): void => { test(name, { skip: process.platform === "win32" }, fn); };

it("T1 ★ 버전 없는 이름과 없어진 버전은 그 컴퓨터의 가장 새 것으로 돈다. 있는 버전은 그대로다", async () => {
  tool("codex", "debug models", null); const known = ["gpt-6.1-sol", "gpt-6.2-sol", "gpt-6.1-terra"];
  for (const [want, got] of [["gpt-sol", "gpt-6.2-sol"], ["gpt-5.6-sol", "gpt-6.2-sol"], ["gpt-6.1-sol", "gpt-6.1-sol"], ["gpt-terra", "gpt-6.1-terra"]]) {
    const r = await run("codex", { "--model": want!, "--effort": "high" }, known);
    assert.equal(modelOf(r.worked), got, want); assert.match(r.worked, /model_reasoning_effort=high/); assert.deepEqual(r.asked, [], "새 목록이 있는데 물었다");
  }
});
it("T2 ★ 그 계열이 없으면 모델을 정하지 않는다 — 도구가 모르는 이름으로 부르면 그 위탁은 통째로 실패한다", async () => {
  tool("codex", "debug models", null);
  const r = await run("codex", { "--model": "gpt-luna", "--effort": "high" }, ["gpt-6.2-sol"]);
  assert.equal(modelOf(r.worked), ""); assert.match(r.worked, /model_reasoning_effort=high/);
});
it("T3 ★ 목록이 없으면 도구에게 묻는다", async () => {
  tool("codex", "debug models", listed("gpt-6.2-sol"));
  const r = await run("codex", { "--model": "gpt-sol" }); assert.deepEqual(r.asked, ["codex debug models"]); assert.equal(modelOf(r.worked), "gpt-6.2-sol");
});
it("T4 물어도 모르면 버전 없는 이름은 넘기지 않고, 버전이 든 이름은 적힌 대로 넘긴다", async () => {
  tool("codex", "debug models", null);
  assert.equal(modelOf((await run("codex", { "--model": "gpt-sol" })).worked), ""); assert.equal(modelOf((await run("codex", { "--model": "gpt-6.2-sol" })).worked), "gpt-6.2-sol");
});
it("T5 모델을 정하지 않은 위탁은 묻지도 정하지도 않는다", async () => {
  tool("codex", "debug models", listed("gpt-6.2-sol"));
  for (const flags of [{}, { "--effort": "high" }, { "--model": "" }] as Record<string, string>[]) { const r = await run("codex", flags); assert.deepEqual(r.asked, []); assert.equal(modelOf(r.worked), ""); }
});
it("T6 별칭을 스스로 푸는 Claude 는 묻지 않고 그대로 넘긴다", async () => {
  tool("claude", "models", "claude-sonnet-9"); const r = await run("claude", { "--model": "sonnet" });
  assert.deepEqual(r.asked, []); assert.equal(modelOf(r.worked), "sonnet");
});
it("T7 ★ 목록 파일이 없는 도구는 물어서 정한다", async () => {
  tool("agy", "models", "gemini-helium-high\ngemini-4-hydrogen-high"); const r = await run("antigravity", { "--model": "gemini-hydrogen-high" });
  assert.deepEqual(r.asked, ["agy models"]); assert.equal(modelOf(r.worked), "gemini-4-hydrogen-high");
});
