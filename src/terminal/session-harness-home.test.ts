import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { sessionHarnessHome, sessionHomeLaunch, prepareSessionHome, openSessionHome, closeSessionHome } from "./session-harness-home.js";

const write = (file: string, contents: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
  return file;
};
const skill = (source: string, name: string) => join(source, "skills", name, "SKILL.md");
const managed = "<!-- 라이블리가 materialize 한 사본입니다. -->";
const root = () => mkdtempSync(join(tmpdir(), "lively-harness-scope-"));
function fixture(home: string, harness: string, profile?: string) {
  const source = profile || join(home, "." + harness);
  const per = write(skill(source, "personal"), "내 스킬");
  const paired = write(skill(source, "paired"), managed);
  const legacy = write(skill(source, "legacy"), "이전 판");
  const unpaired = write(skill(source, "normal"), managed);
  write(skill(source, "lost"), managed);
  const command = harness === "claude" ? join(source, "commands", "run.md") : skill(source, "run");
  write(command, managed);
  const agent = harness === "claude" ? join(source, "agents", "worker.md") : join(source, "agents", "worker.toml");
  write(agent, "# 라이블리가 materialize 한 사본입니다. 이전 판");
  const entries = {
    paired: { kind: "skill", file: paired, paired: true, pairedHookId: "check", ws: "other" },
    legacy: { kind: "skill", file: legacy, paired: true, ws: "other" },
    normal: { kind: "skill", file: unpaired },
    run: { kind: "command", file: command },
    worker: { kind: "subagent", file: agent },
  };
  const manifest = write(join(home, ".lively", "managed-harness-assets.json"), JSON.stringify({ [harness]: entries }));
  if (harness === "codex") {
    write(join(source, "config.toml"), '[hooks.state."' + source + '/config.toml:PreToolUse:0:0"]\ntrusted_hash = "kept"\n');
  } else {
    write(join(source, "settings.json"), '{"hooks":{}}');
    write(join(profile || home, ".claude.json"), '{"hasCompletedOnboarding":true}');
  }
  const history = harness === "claude" ? "projects" : "sessions";
  write(join(source, history, "existing"), "이전 기록");
  const login = harness === "claude" ? ".credentials.json" : "auth.json";
  write(join(source, login), "원본");
  return { harness, home, source, profile, history, login, per, manifest };
}

test("이전 대화와 도구만 지정한 클로드 대화는 현재 설정과 실행 인자를 유지한다", () => {
  const input = { harness: "claude", home: "/tmp/sample" };
  assert.equal(sessionHarnessHome(input), null);
  assert.equal(sessionHarnessHome({ ...input, scope: {} }), null);
  const launch = ["sh", "-c", "exit"];
  assert.equal(sessionHomeLaunch(null, launch), launch);
  assert.throws(() => sessionHarnessHome({ ...input, harness: "unsupported", scope: { fileKinds: ["skill"] } }), /클로드나 코덱스/);
});

test("구형 코덱스의 도구 설정은 대화 안에서만 자격과 범위를 함께 전달한다", { skip: process.platform === "win32" }, async t => {
  const home = root();
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const f = fixture(home, "codex");
  const old = '[mcp_servers.lively]\ncommand = "lively"\nenv_vars = ["LIVELY_SESSION_ID","MY_SETTING"]\n'
    + '[mcp_servers.lively-local]\ncommand = "lively"\n[mcp_servers.personal]\ncommand = "other"\n';
  const file = write(join(f.source, "config.toml"), old);
  const view = sessionHarnessHome({ ...f, scope: {} })!;
  assert.ok(view);
  const close = await prepareSessionHome(view, null);
  const patched = readFileSync(join(view.dir, "config.toml"), "utf8");
  const keys = [...patched.matchAll(/^env_vars = (\[.*\])$/gm)].map(m => JSON.parse(m[1]));
  assert.equal(keys.length, 2);
  assert.ok(keys[0].includes("MY_SETTING"));
  for (const set of keys) {
    for (const key of ["LIVELY_SESSION_ID", "LIVELY_MCP_TOKEN", "LIVELY_SESSION_ASSET_FILE", "LIVELY_ASSET_SCOPE"]) {
      assert.equal(set.filter((item: string) => item === key).length, 1);
    }
  }
  assert.equal(readFileSync(file, "utf8"), old);
  assert.ok(existsSync(skill(view.dir, "paired")), "도구만 선택한 대화의 기존 스킬");
  await close();
  write(file, '[mcp_servers.lively]\nurl = "https://invalid.test"\n');
  const direct = sessionHarnessHome({ ...f, scope: {} })!;
  await assert.rejects(prepareSessionHome(direct, null), /도구 프록시/);
  assert.ok(!existsSync(direct.dir));
});

for (const harness of ["claude", "codex"]) {
  test(harness + " · 명시적으로 빈 스킬과 훅을 선택한 대화에 기존 웍스 스킬은 노출되지 않는다", async t => {
    const home = root();
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const f = fixture(home, harness);
    const view = sessionHarnessHome({ ...f, scope: { fileKinds: ["skill"], activeHookIds: [] } })!;
    const cleanup = await prepareSessionHome(view, null);
    assert.equal(lstatSync(view.dir).mode & 0o077, 0);
    const command = harness === "claude" ? join("commands", "run.md") : join("skills", "run", "SKILL.md");
    assert.ok(existsSync(join(view.dir, command)), "명령은 선택하지 않음");
    assert.equal(readFileSync(skill(view.dir, "personal"), "utf8"), "내 스킬");
    for (const name of ["paired", "legacy", "normal", "lost"]) {
      assert.equal(existsSync(skill(view.dir, name)), false, name);
      assert.ok(existsSync(skill(f.source, name)));
    }
    write(skill(f.source, "added-later"), managed);
    assert.equal(existsSync(skill(view.dir, "added-later")), false);
    assert.equal(readFileSync(join(view.dir, f.history, "existing"), "utf8"), "이전 기록");
    assert.ok(lstatSync(join(view.dir, f.login)).isSymbolicLink());
    assert.equal(readFileSync(join(view.dir, f.login), "utf8"), "원본");
    const config = readFileSync(join(view.dir, harness === "codex" ? "config.toml" : "settings.json"), "utf8");
    if (harness === "codex") {
      assert.ok(config.includes(view.dir + "/config.toml:PreToolUse:0:0"));
      assert.ok(readFileSync(join(f.source, "config.toml"), "utf8").includes(f.source));
    } else {
      assert.ok(config.includes("hooks"));
      assert.ok(readFileSync(join(view.dir, ".claude.json"), "utf8").includes("hasCompletedOnboarding"));
    }
    const launch = sessionHomeLaunch(view, [process.execPath, "-p", "process.env[" + JSON.stringify(view.key) + "]"]);
    const proc = spawnSync(launch[0], launch.slice(1), { encoding: "utf8" });
    assert.equal(proc.stdout.trim(), view.dir, "격리 경계 뒤 실제 실행 파일에 전달");
    await cleanup();
    assert.ok(!existsSync(view.dir));
    assert.equal(readFileSync(join(f.source, f.login), "utf8"), "원본");
    assert.ok(existsSync(join(f.source, f.history, "existing")));
    assert.ok(existsSync(f.per));
  });

  test(harness + " · 프로필에서 훅만 선택할 때 같은 웍스에서 짝훅이 확인된 스킬만 남긴다", async t => {
    const home = root();
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const profile = join(home, ".lively", "profiles", "다른 사람", harness);
    const f = fixture(home, harness, profile);
    const view = sessionHarnessHome({ ...f, workspace: "other", scope: { activeHookIds: ["check"] } })!;
    const close = await prepareSessionHome(view, null);
    assert.deepEqual(readdirSync(join(view.dir, "skills")).sort(), ["normal", "paired", "personal", ...(harness === "codex" ? ["run"] : [])]);
    const fresh = sessionHarnessHome({ ...f, workspace: "primary", scope: { activeHookIds: ["check"], fileKinds: ["subagent", "command"] } })!;
    const closeFresh = await prepareSessionHome(fresh, null);
    assert.deepEqual(readdirSync(join(fresh.dir, "skills")).sort(), ["normal", "personal"]);
    assert.deepEqual(readdirSync(join(fresh.dir, "agents")), []);
    if (harness === "claude") assert.deepEqual(readdirSync(join(fresh.dir, "commands")), []);
    await close();
    assert.ok(existsSync(skill(fresh.dir, "personal")));
    await closeFresh();
  });
}

test("열기 실패 · 종료 실패 · 같은 대화 재시작이 겹쳐도 해당 실행 폴더만 정리한다", async t => {
  const home = root();
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const f = fixture(home, "claude");
  const plan = () => sessionHarnessHome({ ...f, scope: { fileKinds: ["skill"] } })!;
  const first = plan(), second = plan(), failed = plan();
  const done = async () => undefined;
  await openSessionHome("first", first, null, done);
  await assert.rejects(openSessionHome("first", failed, null, async () => { throw Error("시작 실패"); }), /시작 실패/);
  assert.ok(!existsSync(failed.dir));
  await assert.rejects(closeSessionHome("first", async () => { throw Error("종료 실패"); }), /종료 실패/);
  assert.ok(existsSync(first.dir));
  await closeSessionHome("first", () => openSessionHome("first", second, null, done));
  assert.ok(!existsSync(first.dir));
  assert.ok(existsSync(second.dir));
  await closeSessionHome("first", done);
  assert.ok(!existsSync(second.dir));
  assert.ok(existsSync(f.per));
});

test("목록이 손상된 대화는 실행 전에 거절하고 바뀐 경로의 원본은 지우지 않는다", async t => {
  const home = root();
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const f = fixture(home, "codex");
  const view = sessionHarnessHome({ ...f, scope: { fileKinds: ["skill"] } })!;
  const remove = await prepareSessionHome(view, null);
  renameSync(view.dir, view.dir + ".moved");
  symlinkSync(f.source, view.dir, "dir");
  await remove();
  assert.ok(existsSync(f.per));
  assert.ok(lstatSync(view.dir).isSymbolicLink());
  write(f.manifest, "{");
  const broken = sessionHarnessHome({ ...f, scope: { fileKinds: ["skill"] } })!;
  await assert.rejects(openSessionHome("broken", broken, null, async () => { assert.fail("실행하면 안 됨"); }), /설치된 웍스/);
  assert.ok(!existsSync(broken.dir));
});

function fakeMemberRelay(t: { after: (fn: () => void) => void }, home: string) {
  const log = join(home, "seen"), relay = write(join(home, "fake-relay"), `#!/bin/sh
printf '%s %s\\n' "$1" "$2" >> '${log}'
[ "$3" = -- ] || exit 2
shift 3
exec "$@"
`);
  const member = process.env.LIVELY_MEMBER_EXEC, session = process.env.LIVELY_SESSION_EXEC;
  t.after(() => {
    if (member === undefined) delete process.env.LIVELY_MEMBER_EXEC; else process.env.LIVELY_MEMBER_EXEC = member;
    if (session === undefined) delete process.env.LIVELY_SESSION_EXEC; else process.env.LIVELY_SESSION_EXEC = session;
  });
  process.env.LIVELY_MEMBER_EXEC = "sh " + relay + " member";
  process.env.LIVELY_SESSION_EXEC = "sh " + relay + " session";
  return log;
}

test("구성원 격리와 세션 격리는 실행할 자리에서 열고 종료 후에는 구성원 홈에서 정리한다", { skip: process.platform === "win32" }, async t => {
  const home = root();
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const log = fakeMemberRelay(t, home);
  const f = fixture(home, "codex");
  const osUser = "box_test", sessionId = "box-test-12345678";
  for (const at of [osUser, { osUser, sessionId }]) {
    const view = sessionHarnessHome({ ...f, scope: { fileKinds: ["skill"] } })!;
    const close = await prepareSessionHome(view, at);
    assert.ok(!existsSync(skill(view.dir, "paired")));
    assert.ok(existsSync(skill(view.dir, "personal")));
    await close();
    assert.ok(!existsSync(view.dir));
  }
  assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"),
    ["member box_test", "member box_test", "session box-test-12345678", "member box_test"]);
});

const restart = async () => {
  // 새 프로세스를 흉내 내려고 모듈을 다시 읽는다. 이전 프로세스의 정리 함수는 접근할 수 없다.
  const ext = import.meta.url.endsWith(".ts") ? "ts" : "js";
  return import(new URL("./session-harness-home." + ext + "?restart=" + Math.random(), import.meta.url).href) as Promise<typeof import("./session-harness-home.js")>;
};

function restartCase(t: { after: (fn: () => void) => void }) {
  const home = root();
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const f = fixture(home, "claude");
  const id = "box-test-aa123456", workspace = "other";
  const newView = () => sessionHarnessHome({ ...f, sessionId: id, workspace, scope: { fileKinds: ["skill"] } })!;
  const control = join(home, "service");
  mkdirSync(control, { mode: 0o700 });
  let runtime = "", generation = 0;
  const recovery = {
    workspace, control,
    observe: async (nonce?: string) => {
      if (nonce) runtime = id + ":12:$" + (++generation) + ":1234567890:" + nonce;
      return runtime;
    },
    identity: async () => ({ home, actor: null }),
  };
  const ok = async () => true;
  const view = newView();
  const open = () => openSessionHome(id, view, null, ok, recovery);
  return { home, f, id, view, newView, recovery, open, ok, control };
}

test("재시작 · 확인된 실행의 종료 후에만 자기 설정을 정리한다", { skip: process.platform === "win32" }, async t => {
  const { f, id, view, newView, recovery, open, ok } = restartCase(t);
  await open();
  const after = await restart();
  assert.ok(existsSync(view.dir));
  await assert.rejects(after.closeSessionHome(id, async () => { throw Error("종료 실패"); }, recovery), /종료 실패/);
  await after.closeSessionHome(id, async () => false, recovery); // 판이 사라져 종료를 확인하지 못함
  assert.ok(existsSync(view.dir));
  const replacement = newView();
  await after.closeSessionHome(id, async () => {
    await after.openSessionHome(id, replacement, null, ok, recovery);
    return true;
  }, recovery);
  assert.ok(!existsSync(view.dir));
  assert.ok(existsSync(replacement.dir));
  assert.ok(existsSync(f.per));
  assert.equal(readFileSync(join(f.source, f.login), "utf8"), "원본");
  await (await restart()).closeSessionHome(id, ok, recovery);
  assert.ok(!existsSync(replacement.dir));
});

test("재시작 · 같은 이름으로 바뀐 폴더와 원본 링크를 따라 지우지 않는다", { skip: process.platform === "win32" }, async t => {
  const { id, view, recovery, open, ok, f } = restartCase(t);
  await open();
  const after = await restart();
  const original = lstatSync(view.dir);
  renameSync(view.dir, view.dir + ".moved");
  const mine = write(join(view.dir, "keep"), "내 파일");
  const replaced = lstatSync(view.dir);
  assert.notDeepEqual([original.dev, original.ino], [replaced.dev, replaced.ino]);
  await after.closeSessionHome(id, ok, recovery);
  assert.equal(readFileSync(mine, "utf8"), "내 파일");
  renameSync(view.dir, view.dir + ".keep");
  symlinkSync(f.source, view.dir, "dir");
  await after.closeSessionHome(id, ok, recovery);
  assert.ok(lstatSync(view.dir).isSymbolicLink());
  assert.ok(existsSync(f.per));
});

test("재시작 · 실행 번호·계정·웍스·기록이 바뀌면 정리 권한을 얻지 못한다", { skip: process.platform === "win32" }, async t => {
  const { id, view, recovery, open, ok, home, control } = restartCase(t);
  await open();
  const after = await restart(), before = await recovery.observe();
  for (const altered of [
    { observe: async () => "" },
    { observe: async () => before.replace(":12:", ":13:") },
    { observe: async () => before.replace(/[^:]+$/, "../another") },
    { identity: async () => null },
    { identity: async () => ({ home, actor: "box_someone-else" }) },
    { workspace: "someone-else" },
  ]) {
    await after.closeSessionHome(id, ok, { ...recovery, ...altered });
    assert.ok(existsSync(view.dir));
  }
  const refs = join(control, "session-view-refs");
  const index = join(refs, readdirSync(refs)[0]);
  const [receipt] = readdirSync(index);
  write(join(index, receipt), JSON.stringify({ dir: home, actor: "box_other" }));
  await after.closeSessionHome(id, ok, recovery);
  assert.ok(existsSync(view.dir));
});

test("재시작 · 정리 기록이 없는 대화는 다른 대화가 열려 있어도 터미널과 계정을 조회하지 않는다", { skip: process.platform === "win32" }, async t => {
  const { view, recovery, open, ok } = restartCase(t);
  await open();
  let probes = 0;
  await (await restart()).closeSessionHome("box-test-ff123456", ok, {
    ...recovery,
    observe: async () => { probes++; return ""; },
    identity: async () => { probes++; return null; },
  });
  assert.equal(probes, 0);
  assert.ok(existsSync(view.dir));
});

test("재시작 · 시작한 프로세스의 기억이 남아도 다른 판의 종료는 이 폴더를 지우지 않는다", { skip: process.platform === "win32" }, async t => {
  const { id, view, recovery, open, ok } = restartCase(t);
  await open();
  const current = await recovery.observe();
  await closeSessionHome(id, ok, { ...recovery, observe: async () => current.replace(":12:", ":71:") });
  assert.ok(existsSync(view.dir));
  await (await restart()).closeSessionHome(id, ok, recovery);
  assert.ok(!existsSync(view.dir));
});

test("재시작 · 실행기가 보호할 수 없는 위치와 사용자가 바꾼 정리 기록을 신뢰하지 않는다", { skip: process.platform === "win32" }, async t => {
  const { id, view, recovery, open, ok, control } = restartCase(t);
  await open();
  const after = await restart();
  chmodSync(control, 0o777);
  await after.closeSessionHome(id, ok, recovery);
  assert.ok(existsSync(view.dir));
  chmodSync(control, 0o700);
  const refs = join(control, "session-view-refs");
  const slot = join(refs, readdirSync(refs)[0]);
  const file = join(slot, readdirSync(slot)[0]);
  const info = JSON.parse(readFileSync(file, "utf8"));
  const stat = lstatSync(view.dir, { bigint: true });
  assert.equal(info.dir, view.dir);
  assert.deepEqual(info.created.split("\n").slice(1, 3), [String(stat.dev), String(stat.ino)]);
  assert.equal(info.actor, undefined);
  renameSync(file, file + ".moved");
  symlinkSync(file + ".moved", file);
  await after.closeSessionHome(id, ok, recovery);
  assert.ok(existsSync(view.dir));
  assert.ok(lstatSync(file).isSymbolicLink());
});

test("재시작 · 다른 사용자로 중계를 호출하지 않고 원래 사용자로만 정리한다", { skip: process.platform === "win32" }, async t => {
  const { id, home, view, recovery, ok } = restartCase(t);
  const log = fakeMemberRelay(t, home);
  const history = () => readFileSync(log, "utf8").trim().split("\n");
  const osUser = "box_test";
  const who = (actor: string | null) => ({ ...recovery, identity: async () => ({ home, actor }) });
  await openSessionHome(id, view, { osUser, sessionId: id }, ok, who(osUser));
  const after = await restart();
  await after.closeSessionHome(id, ok, who("box_other"));
  await after.closeSessionHome(id, ok, who(null));
  assert.deepEqual(history(), ["session " + id]);
  assert.ok(existsSync(view.dir));
  await after.closeSessionHome(id, ok, who(osUser));
  assert.deepEqual(history(), ["session " + id, "member " + osUser]);
  assert.ok(!existsSync(view.dir));
});
