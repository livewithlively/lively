// 대화를 띄우는 명령이 관리형 서버의 중계를 지나는가(#6933). 진짜 createSession 을 가짜 중계로 돌리고, 중계가 받은 판의 명령도 끝까지 실제로 돌린다.
//  관리형의 브로커는 인자가 64개를 넘거나 한 인자가 4,096자를 넘는 명령을 거절한다(lvly-cloud control/src/sessionbroker.ts validateTmuxArgv).
//  자체 설치에는 이 한도가 없다. 그래서 명령이 길어지면 관리형에서만 대화가 열리지 않는다. 가짜 중계가 같은 한도로 거절해 그것을 여기서 드러낸다.
//
//  사양(«무엇을 × 어떻게» → 기대):
//   L0 가짜 중계에 인자 64 · 65개, 4,096 · 4,097자                        → 한도까지 받고 하나라도 넘으면 거절한다
//   L1 AI 도구마다 새 대화 · 이어 열기 · 복제, 고를 수 있는 것을 모두 고른 명령  → 중계가 받는다. tmux 가 끊어 읽는 인자도 없다
//   L2 대화별 설정이 있는 클로드 · 코덱스                               → 고른 값이 모두 전해지고, 끝나면 그 대화의 설정 폴더만 지운다
//   L3 같은 대화의 이어 열기가 곧바로 실패했다                            → 이어 열기 인자만 빼고 새 대화로 한 번 더 뜬다
//   L4 대화별 설정이 없는 대화                                        → 런처와 인자가 그대로다
//   L5 «-e 이름=값» 을 붙여 쓴 새 세션 명령                              → tmux 가 띄어 쓴 것과 같게 읽는다
//   L6 판의 명령에 든 같은 글자 · 새 세션이 아닌 명령                       → 그대로 둔다
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import type { LivelyUser } from "../context.js";
import type { CreateInput } from "./catalog.js";

const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "relay-argv-")), at = (...p: string[]): string => path.join(root, ...p);
const WHO = "member-with-longest-name", home = at("members", "box_" + WHO);   // 이름의 최대 길이 24자
const sent = at("sent.json"), got = at("got"), seen = at("seen"), fails = at("fails");
const write = (file: string, body: string, mode = 0o644): string => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body, { mode }); return file; };
const program = (name: string, body: string): string => write(at("tools", name), `#!/bin/sh\n${body}\n`, 0o755);
const inMember = program("member", `shift 2; HOME="${home}"; export HOME; exec "$@"`), relay = at("tools", "relay");
program("curl", "cat > /dev/null");
// 뜰 때마다 받은 인자를 한 줄로 적고, 그때 있던 설정 폴더도 적는다. 이어 열기를 실패시키라는 표시가 있으면 1로 끝난다.
for (const bin of ["claude", "codex"]) program(bin, `case "$1" in app-server|debug|--help) exit 1;; esac
printf '%s\\037' "$@" >> "${got}"; echo >> "${got}"
dir=$CLAUDE_CONFIG_DIR$CODEX_HOME; [ -d "$dir" ] && printf %s "$dir" > "${seen}"
[ -e "${fails}" ] && case "$1" in --resume|resume) exit 1;; esac
exit 0`);
write(relay, `#!${process.execPath}
const [, , slug, ...args] = process.argv, refuse = why => { process.stderr.write("lvly tmux-relay: " + why + "\\n"); process.exit(1); };
if (args.length > 64) refuse("args 가 너무 깁니다");
if (args.some(a => a.length > 4096)) refuse("인자가 너무 깁니다");
if (args[0] === "new-session") require("node:fs").writeFileSync(${JSON.stringify(sent)}, JSON.stringify(args));
`, 0o755);
Object.assign(process.env, {
  HOME: at("gateway"), TERMINAL_ROOT_SHARED: at("shared"), LIVELY_MULTIPROFILE: "0", LIVELY_MEMBER_HOME_BASE: at("members"), PATH: `${at("tools")}:/usr/bin:/bin`,
  LIVELY_TMUX_EXEC: relay + " {slug}", LIVELY_MEMBER_EXEC: inMember, LIVELY_SESSION_EXEC: inMember,
  LIVELY_SESSION_ENSURE: program("ensure", `exec node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.stringify({container:"c",created:true,attempt:JSON.parse(s).attempt})))'`),
});
for (const k of ["ITEMS_DATABASE_URL", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "LIVELY_NODE_TOKEN", "LIVELY_GUEST_MEMBER", "TMUX", "TMUX_PANE"]) delete process.env[k];
fs.symlinkSync(process.execPath, at("tools", "node"));
fs.mkdirSync(at("gateway")); fs.mkdirSync(at("shared"));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

// 대화별 설정은 설치된 키트가 맞을 때만 만든다. 확인하는 파일과 훅 연결만 갖춘다.
const files: Record<string, string> = {};
for (const name of ["hooks/run-custom.mjs", "hooks/work-flag.mjs", "hooks/sync-harness-assets.mjs", "lib/session-mcp.mjs", "lib/lively-mcp-gateway.mjs", "lib/lively-mcp-local.mjs"]) {
  write(path.join(home, ".lively", name), name);
  files[name] = createHash("sha256").update(name).digest("hex");
}
const events = ["SessionStart", "SessionEnd"], hooks = Object.fromEntries(events.map((e) => [e, [{ hooks: [{ type: "command", command: "test-runner " + e }] }]]));
const blocks = Object.fromEntries(events.map((e) => [e, `[[hooks.${e}]]\ncommand = "test-runner ${e}"`]));
write(path.join(home, ".lively", "lib", "session-kit.json"), JSON.stringify({ version: 2, files, runners: { claude: hooks, codex: blocks } }));
write(path.join(home, ".claude", "settings.json"), JSON.stringify({ hooks }));
write(path.join(home, ".codex", "config.toml"), "\n" + Object.values(blocks).join("\n") + "\n");

const { createSession } = await import("./sessions.js"), { installTenantSlugResolver, HARNESS_EXIT } = await import("./catalog.js"), { relayArgv } = await import("./tmux-exec.js");
installTenantSlugResolver(() => "long-workspace-name-9f2c");
const skip = process.platform === "win32" && "관리형 서버는 리눅스에만 있다";
const TALK = "01a2c094-1b4a-7360-970a-000000000001", user = { userId: WHO } as LivelyUser, views = path.join(home, ".lively", "session-views");
const isolates = (harness: string): boolean => harness === "claude" || harness === "codex";
let n = 0;

/** 고를 수 있는 것을 모두 고르고 대화를 열어, 중계가 받은 명령을 돌려준다. */
async function opened(harness: string, more: Partial<CreateInput> = {}) {
  fs.rmSync(sent, { force: true });
  const id = `box-${WHO}-${(++n).toString(16).padStart(8, "0")}`;
  await createSession(user, {
    kind: "human", label: "시험", rootKey: "personal", subpath: "", harness, autoApprove: false, theme: "light", readOnly: true, trackEffects: true, resumeAsIs: true,
    flags: { "@auto_mode": "0", ...(harness === "claude" ? { "--model": "opus", "--effort": "xhigh" } : harness === "codex" ? { "--model": "gpt-sol", "--effort": "ultra" } : {}) },
    seat: { attempt: "gateway-7f3c9d:1767170000123", reservation: "r-1" },
    preissued: { id, hookToken: "fixture-hook", mcpToken: "fixture-mcp", secrets: true },
    ...(isolates(harness) ? { assetScope: { sessionId: id, runId: "run", revision: "1", requiredEvents: [], requiredHooks: [], fileKinds: ["skill"],
      files: [{ path: "plugin/skills/greet/SKILL.md", body: "---\nname: greet\n---\n인사", mode: 0o644 }] } } : {}),
    ...more,
  } as CreateInput);
  const args = JSON.parse(fs.readFileSync(sent, "utf8")) as string[];
  return { id, args, pane: args.slice(args.findIndex((a) => a.endsWith("/box-spawn")) + 3) };
}

/** 중계가 받은 판의 명령을 끝까지 돌린다. AI 도구가 받은 인자를 뜬 순서대로, 그때 있던 설정 폴더와 함께 돌려준다. */
function ran({ args, pane }: { args: string[]; pane: string[] }) {
  for (const f of [got, seen]) fs.rmSync(f, { force: true });
  const env = Object.fromEntries(args.filter((a) => a.startsWith("-e")).map((a) => [a.slice(2, a.indexOf("=")), a.slice(a.indexOf("=") + 1)]));
  const run = spawnSync(pane[0]!, pane.slice(1), { encoding: "utf8", timeout: 20_000, env: { ...env, HOME: home, PATH: process.env.PATH, SHELL: "/bin/true" } });
  assert.equal(run.status, 0, run.stderr);
  return { env, turns: fs.readFileSync(got, "utf8").split("\n").slice(0, -1).map((l) => l.split("\x1f").slice(0, -1)), dir: fs.existsSync(seen) ? fs.readFileSync(seen, "utf8") : "" };
}

test("L0 가짜 중계는 브로커와 같은 자리에서 거절한다", { skip }, () => {
  const ask = (...args: string[]): number | null => spawnSync(relay, ["slug", ...args], { stdio: "ignore" }).status, many = (count: number): string[] => Array<string>(count).fill("a");
  assert.deepEqual([ask(...many(64)), ask(...many(65)), ask("a".repeat(4096)), ask("a".repeat(4097))], [0, 1, 0, 1]);
});

test("L1 ★ 고를 수 있는 것을 모두 골라도 중계의 한도 안이다", { skip }, async (t) => {
  for (const harness of ["claude", "codex", "antigravity", "opencode", "cursor", "grok"]) {
    for (const [how, more] of [["새 대화", {}], ["이어 열기", { resume: TALK }], ...(isolates(harness) ? [["복제", { fork: TALK }]] : [])] as [string, Partial<CreateInput>][]) {
      const { args } = await opened(harness, more), bytes = Buffer.byteLength(args.join("\0"));
      t.diagnostic(`${harness} · ${how} — 인자 ${args.length}개, 가장 긴 인자 ${Math.max(...args.map((a) => a.length))}자, 모두 ${bytes}바이트`);
      assert.deepEqual(args.filter((a) => a.endsWith(";")), [], `${harness} · ${how} — tmux 가 «;» 로 끝나는 인자를 명령의 끝으로 읽는다`);
      assert.ok(bytes < 16_000, `${harness} · ${how} — tmux 는 16,384바이트를 넘는 명령을 받지 않는다: ${bytes}`);
    }
  }
});

for (const harness of ["claude", "codex"] as const) {
  const resumed = harness === "claude" ? ["--resume", TALK] : ["resume", TALK], effort = harness === "claude" ? "xhigh" : "model_reasoning_effort=ultra";
  test(`L2 ★ ${harness} — 중계가 받은 명령으로 뜨고, 끝나면 그 대화의 설정 폴더만 지운다`, { skip }, async () => {
    await opened(harness);
    const others = fs.readdirSync(views), made = await opened(harness, { resume: TALK });
    assert.equal(fs.readdirSync(views).length, others.length + 1, "대화별 설정 폴더를 만들지 않았다 — 시험이 헛돈다");
    const { env, turns, dir } = ran(made);
    assert.deepEqual([env.LIVELY_SESSION_ID, env.COLORFGBG?.includes(";"), env.LIVELY_MODE], [made.id, true, "readonly"]);
    assert.equal(turns.length, 1);
    assert.deepEqual([turns[0]!.slice(0, 2), turns[0]!.includes(effort)], [resumed, true], turns[0]!.join(" "));
    assert.deepEqual([path.dirname(dir), fs.existsSync(dir)], [views, false], "대화별 설정 폴더로 뜨고, 끝나면 지운다");
    assert.deepEqual(fs.readdirSync(views), others, "다른 대화의 설정 폴더는 그대로다");
    assert.ok(fs.existsSync(path.join(home, harness === "claude" ? ".claude/settings.json" : ".codex/config.toml")), "사람의 설정은 그대로다");
  });
  test(`L3 ★ ${harness} — 이어 열기가 곧바로 실패하면 이어 열기 인자만 빼고 새 대화로 한 번 더 뜬다`, { skip }, async () => {
    const made = await opened(harness, { resume: TALK });
    fs.writeFileSync(fails, "");
    try {
      const { turns, dir } = ran(made), cut = harness === "claude" ? 2 : 4;   // 코덱스는 «--cd .» 까지 이어 열기 인자다
      assert.deepEqual([turns.length, turns[0]!.slice(0, 2)], [2, resumed]);
      assert.deepEqual(turns[1], turns[0]!.slice(cut));
      assert.equal(fs.existsSync(dir), false, "두 번째로 뜬 대화가 끝나도 설정 폴더를 지운다");
    } finally { fs.rmSync(fails); }
  });
}

test("L4 대화별 설정이 없는 대화의 런처와 인자는 그대로다", { skip }, async () => {
  const made = await opened("claude", { assetScope: undefined }), body = made.pane.findIndex((a) => a.includes(HARNESS_EXIT));
  assert.ok(body > 0 && made.pane[body + 1] === "lively-launch", "끝날 때 정리할 것이 없으면 원래 런처를 쓴다");
  assert.match(made.pane[body + 2]!, /종료|끝/, "런처의 첫 값은 안내문이다");
  assert.equal(made.args.some((a) => a.includes("session-views")), false);
  const { turns, dir } = ran(made);
  assert.deepEqual([turns.length, dir], [1, ""]);
});

const tmux = process.platform === "win32" ? "" : spawnSync("sh", ["-c", "command -v tmux"], { encoding: "utf8", env: { PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" } }).stdout.trim();
test("L5 ★ 진짜 tmux 가 붙여 쓴 환경값을 띄어 쓴 것과 같게 읽는다", { skip: !tmux && "tmux 가 없다" }, async () => {
  // 사람의 tmux 서버와 섞이지 않게 소켓 폴더와 홈을 따로 둔다. 판의 명령이 끝나면 서버도 스스로 끝난다.
  const env = { HOME: at("gateway"), PATH: "/usr/bin:/bin", TMUX_TMPDIR: fs.mkdtempSync(at("s-")), LANG: "C.UTF-8" };
  const read = async (name: string, shape: (args: string[]) => string[]): Promise<string> => {
    const out = at("tmux-" + name);
    const r = spawnSync(tmux, shape(["new-session", "-d", "-s", name, "-e", "A=가나 다;라", "-e", "B=", "-x", "90", "-y", "20", "sh", "-c", `printf '%s|%s|%s' "$A" "\${B-없음}" "$1" > '${out}.part'; mv '${out}.part' '${out}'`, "-e", "C=1"]), { encoding: "utf8", env, timeout: 15_000 });
    assert.equal(r.status, 0, r.stderr);
    for (let i = 0; i < 100 && !fs.existsSync(out); i++) await wait(50);
    return fs.readFileSync(out, "utf8");
  };
  const apart = await read("apart", (a) => a);
  assert.equal(apart, "가나 다;라||C=1");
  assert.equal(await read("joined", relayArgv), apart);
});

test("L6 새 세션의 옵션만 붙이고 판의 명령과 다른 명령은 그대로 둔다", () => {
  assert.deepEqual(relayArgv(["new-session", "-d", "-s", "box-a", "-e", "A=1", "-x", "-e", "-e", "B=", "/box-spawn", "--cwd", "/w", "sh", "-e", "C=1", "-c", "x"]),
    ["new-session", "-d", "-s", "box-a", "-eA=1", "-x", "-e", "-eB=", "/box-spawn", "--cwd", "/w", "sh", "-e", "C=1", "-c", "x"]);
  assert.deepEqual(relayArgv(["new-session", "-d", "--", "-e", "A=1"]), ["new-session", "-d", "--", "-e", "A=1"]);
  assert.deepEqual(relayArgv(["new-session", "-e"]), ["new-session", "-e"], "값이 없으면 tmux 가 직접 거절하게 둔다");
  for (const args of [["send-keys", "-t", "box-a", "-e", "A=1"], ["set-option", "-t", "box-a", "@x", "1"], []]) assert.deepEqual(relayArgv(args), args);
});
