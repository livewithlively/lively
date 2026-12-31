import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import type { SessionAssetScope } from "../agent-runtime/session-asset-plan.js";
import { harnessLaunchArgv } from "./catalog.js";
import { sessionHarnessHome, sessionHomeEnv, sessionHomeLaunch, hookReportId, bindSessionHomeExit, prepareSessionHome, openSessionHome, closeSessionHome, closeEndedPsmuxHomes, expireMissingSessionHomes } from "./session-harness-home.js";

const fileHash = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");
const write = (file: string, contents: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
  return file;
};
const skill = (source: string, name: string) => join(source, "skills", name, "SKILL.md");
const managed = "<!-- 라이블리가 materialize 한 사본입니다. -->";
const requiredPair = {
  activeHookIds: ["check"], requiredHooks: ["check"], requiredEvents: ["PreToolUse"],
  requiredByEvent: { PreToolUse: ["check"] },
};
// macOS의 /var 같은 임시 경로 별칭이 정리 기록용 폴더의 링크 거절 조건에 걸리지 않게 한다.
const root = () => mkdtempSync(join(realpathSync(tmpdir()), "lively-harness-scope-"));
function fixture(home: string, harness: string, profile?: string, ws = "primary") {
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
    normal: { kind: "skill", file: unpaired, ws },
    run: { kind: "command", file: command, ws },
    worker: { kind: "subagent", file: agent, ws },
  };
  for (const entry of Object.values(entries)) Object.assign(entry, { materializedHash: fileHash(entry.file) });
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

test("실행별 설정이 없는 이전 대화는 현재 설정과 실행 인자를 유지한다", () => {
  const input = { harness: "claude", home: "/tmp/sample" };
  assert.equal(sessionHarnessHome(input), null);
  assert.ok(sessionHarnessHome({ ...input, scope: {} }), "도구만 선택한 대화도 격리한다");
  assert.equal(sessionHarnessHome({ ...input, scope: { sharedHome: true, ...requiredPair } }), null, "꼭 실행할 훅만 있는 대화는 구성원의 설정 폴더를 그대로 쓴다");
  const launch = ["sh", "-c", "exit"];
  assert.equal(sessionHomeLaunch(null, launch), launch);
  assert.throws(() => sessionHarnessHome({ ...input, harness: "unsupported", scope: { fileKinds: ["skill"] } }), /클로드나 코덱스/);
});

test("사용자 전환 뒤 이 대화의 자격 파일 표시와 시도 번호만 넘긴다", { skip: process.platform === "win32" }, () => {
  const view = sessionHarnessHome({ harness:"claude", home:"/tmp/member", scope:{} });
  const read = [process.execPath,"-p","JSON.stringify([process.env.LIVELY_SESSION_ASSET_FILE,process.env.LIVELY_SESSION_ATTEMPT,process.env.LIVELY_SESSION_REPORT_ID])"];
  const id = hookReportId("test-credential");
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.notEqual(id, hookReportId("new-credential"));
  assert.equal(hookReportId(null), "");
  for (const v of [view, null]) {
    const args = sessionHomeLaunch(v, read, "node-a:12", id);
    const child = spawnSync(args[0],args.slice(1),{ encoding:"utf8", env:{ PATH:process.env.PATH } });
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(JSON.parse(child.stdout), [v ? "1" : null,"node-a:12",id]);
    assert.ok(!args.some(arg=>arg.includes("test-credential")));
    assert.ok(!args.some(arg => /^LIVELY_(?:MCP_TOKEN|ASSET_SCOPE)=/.test(arg)));
  }
  assert.deepEqual(sessionHomeLaunch(null, [], "node-a:13"), [], "빈 실행 인자는 기존 로그인 셸을 연다");
  assert.throws(() => sessionHomeLaunch(view, [], "node-a:14"));
  assert.throws(() => sessionHomeLaunch(view, read, "잘못된 번호\n"));
  assert.throws(() => sessionHomeLaunch(view, read, "", "잘못된 공개 번호"));
  assert.ok(sessionHomeLaunch(null, read, "", id).includes("LIVELY_SESSION_REPORT_ID=" + id));
});

// 대화의 설정 폴더는 끝나면 지운다. 거기에만 저장한 로그인과 플러그인은 함께 사라지므로 원래 자리에 남아야 한다.
test("로그인할 자리 · 프로필이 있으면 프로필, 맥의 기본 자리는 빈 값, 그 밖에는 원래 폴더", () => {
  const home = "/tmp/member", profile = join(home, "프로필", "claude");
  const place = (platform: NodeJS.Platform, own?: string, harness = "claude") => sessionHomeEnv(sessionHarnessHome({ harness, home, profile: own, platform, scope: {} })!)
    .filter(v => v.startsWith("CLAUDE_SECURESTORAGE_CONFIG_DIR=")).map(v => v.slice(v.indexOf("=") + 1));
  assert.deepEqual(place("linux"), [join(home, ".claude")]);
  assert.deepEqual(place("win32"), [join(home, ".claude")]);
  assert.deepEqual(place("darwin"), [""], "맥의 클로드는 기본 폴더를 적으면 다른 키체인 항목을 찾는다");
  assert.deepEqual([place("linux", profile), place("darwin", profile)], [[profile], [profile]]);
  assert.deepEqual(place("linux", undefined, "codex"), []);
});

for (const [name, own] of [["기본 폴더", false], ["프로필", true]] as const) {
  test("클로드가 대화 안에서 갱신한 로그인은 원래 자리에 남는다 · " + name, { skip: process.platform === "win32" }, async t => {
    const home = root();
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const f = fixture(home, "claude", own ? join(home, "profile", "claude") : undefined);
    const view = sessionHarnessHome({ ...f, platform: "linux", scope: {} })!;
    const close = await prepareSessionHome(view, null);
    // 클로드 2.1.358의 저장 방식이다. 새 파일을 만들어 바꿔 넣으므로 링크를 따라가지 않는다.
    const save = 'const fs=require("fs"),e=process.env,p=require("path").join(e.CLAUDE_SECURESTORAGE_CONFIG_DIR||e.CLAUDE_CONFIG_DIR,".credentials.json");'
      + 'fs.writeFileSync(p+".tmp","갱신한 로그인");fs.renameSync(p+".tmp",p)';
    const args = sessionHomeLaunch(view, [process.execPath, "-e", save]);
    assert.equal(spawnSync(args[0], args.slice(1), { env: { PATH: process.env.PATH, HOME: home } }).status, 0);
    assert.equal(readFileSync(join(view.dir, f.login), "utf8"), "갱신한 로그인", "이 대화도 바뀐 로그인을 읽는다");
    await close();
    assert.equal(readFileSync(join(f.source, f.login), "utf8"), "갱신한 로그인");
  });
}

test("처음 쓰는 계정이 대화 안에서 한 로그인과 받은 플러그인은 원래 자리에 남는다", { skip: process.platform === "win32" }, async t => {
  const home = root();
  t.after(() => rmSync(home, { recursive: true, force: true }));
  for (const [harness, saved] of [["codex", "auth.json"], ["codex", "sessions/첫 대화"], ["claude", "plugins/market"], ["claude", "projects/첫 대화"]] as const) {
    const source = join(home, saved.replace(/\W/g, "-"), "." + harness);
    mkdirSync(source, { recursive: true });
    const view = sessionHarnessHome({ harness, home, profile: source, scope: {} })!;
    const close = await prepareSessionHome(view, null);
    assert.equal(existsSync(join(source, saved)), false);
    writeFileSync(join(view.dir, saved), "새로 저장한 것");
    await close();
    assert.ok(!existsSync(view.dir));
    assert.equal(readFileSync(join(source, saved), "utf8"), "새로 저장한 것", harness + " · " + saved);
  }
});

test("코덱스 훅의 윈도우 경로와 작은따옴표를 세션 설정 사본으로 옮긴다", async t => {
  const base = root();
  t.after(() => rmSync(base, { recursive: true, force: true }));
  // 윈도우 밖에서도 TOML의 이중 역슬래시와 작은따옴표 리터럴을 모두 거친다.
  const home = join(base, process.platform === "win32" ? "사용자 폴더" : "C:\\Users\\사용자 폴더");
  const profile = join(home, "코덱스 프로필");
  const block = (dir: string) => {
    const key = join(dir, "config.toml");
    return "[hooks.state." + JSON.stringify(key + ":PreToolUse:0:0") + "]\r\n"
      + 'trusted_hash = "first"\r\n'
      + "  [ hooks . state . '" + key + ":Stop:1:0' ]\t# 비활성 유지\r\n"
      + "enabled = false\r\n";
  };
  const unrelated = "[hooks.state." + JSON.stringify(join(profile + "-other", "config.toml") + ":Stop:1:0") + "]\r\n"
    + 'trusted_hash = "other"\r\n';
  const original = block(profile) + unrelated;
  const file = write(join(profile, "config.toml"), original);
  const view = sessionHarnessHome({ home, profile, harness: "codex", scope: {} })!;
  const close = await prepareSessionHome(view, null);
  try {
    assert.equal(readFileSync(join(view.dir, "config.toml"), "utf8"), block(view.dir) + unrelated);
    assert.equal(readFileSync(file, "utf8"), original);
  } finally { await close(); }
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
  assert.ok(!existsSync(skill(view.dir, "paired")), "도구만 선택해도 다른 웍스 스킬은 보이지 않는다");
  await close();
  write(file, '[mcp_servers.lively]\nurl = "https://invalid.test"\n');
  const direct = sessionHarnessHome({ ...f, scope: {} })!;
  await assert.rejects(prepareSessionHome(direct, null), /도구 프록시/);
  assert.ok(!existsSync(direct.dir));
});

for (const harness of ["claude", "codex"]) {
  test(harness + " · 도구만 선택해도 다른 웍스와 실제로 켜지지 않은 짝훅을 가린다", async t => {
    const home = root();
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const f = fixture(home, harness);
    const view = sessionHarnessHome({ ...f, workspace: "other", scope: {} })!;
    const close = await prepareSessionHome(view, null);
    assert.deepEqual(readdirSync(join(view.dir, "skills")), ["personal"]);
    await close();
  });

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
      assert.equal(lstatSync(join(view.dir, "settings.json")).isSymbolicLink(), false);
      write(join(f.source, "settings.json"), '{"disableAllHooks":true}');
      assert.equal(readFileSync(join(view.dir, "settings.json"), "utf8"), config);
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

  test(harness + " · 도구만 고른 대화에 필수임을 확인할 수 없는 짝훅의 스킬은 복제하지 않는다", async t => {
    const home = root();
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const f = fixture(home, harness, undefined, "other");
    const scopes: Partial<SessionAssetScope>[] = [
      { activeHookIds: ["check"], requiredHooks: [], requiredEvents: [], requiredByEvent: {} },
      { activeHookIds: ["check"] },
      { ...requiredPair, activeHookIds: [] },
      { ...requiredPair, requiredHooks: ["other"], requiredByEvent: { PreToolUse: ["other"] } },
      { ...requiredPair, requiredByEvent: { PreToolUse: ["other"] } },
      { ...requiredPair, requiredByEvent: undefined, requiredEvents: ["PreToolUse", "Stop"], requiredHooks: ["check", "finish"] },
    ];
    for (const scope of scopes) {
      const view = sessionHarnessHome({ ...f, workspace: "other", scope })!;
      const close = await prepareSessionHome(view, null);
      assert.ok(!existsSync(skill(view.dir, "paired")), JSON.stringify(scope));
      assert.equal(readFileSync(skill(view.dir, "normal"), "utf8"), managed);
      assert.equal(readFileSync(skill(view.dir, "personal"), "utf8"), "내 스킬");
      await close();
    }
  });

  test(harness + " · 프로필에서 필수 짝훅을 선택할 때 같은 웍스의 해당 스킬만 남긴다", async t => {
    const home = root();
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const profile = join(home, ".lively", "profiles", "다른 사람", harness);
    const f = fixture(home, harness, profile);
    const view = sessionHarnessHome({ ...f, workspace: "other", scope: requiredPair })!;
    const close = await prepareSessionHome(view, null);
    assert.deepEqual(readdirSync(join(view.dir, "skills")).sort(), ["paired", "personal"]);
    const old = sessionHarnessHome({ ...f, workspace: "other", scope: { ...requiredPair, requiredByEvent: undefined } })!;
    const closeOld = await prepareSessionHome(old, null);
    assert.equal(readFileSync(skill(old.dir, "paired"), "utf8"), managed);
    await closeOld();
    const empty = sessionHarnessHome({ ...f, workspace: "other", scope: { ...requiredPair, fileKinds: ["skill"] } })!;
    const closeEmpty = await prepareSessionHome(empty, null);
    assert.deepEqual(readdirSync(join(empty.dir, "skills")), ["personal"]);
    await closeEmpty();
    const fresh = sessionHarnessHome({ ...f, workspace: "primary", scope: { ...requiredPair, fileKinds: ["subagent", "command"] } })!;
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

test("같은 홈에서 같은 번호를 다시 써도 다른 웍스의 실행 설정과 종료 기록은 유지한다", { skip: process.platform === "win32" }, async t => {
  const { f, id, view, recovery, open, ok } = restartCase(t);
  const workspace = "another-workspace";
  const second = sessionHarnessHome({ ...f, sessionId: id, workspace, scope: { fileKinds: ["skill"] } })!;
  let observed = "";
  const elsewhere = { ...recovery, workspace, observe: async (nonce?: string) => {
    if (nonce) observed = id + ":14:$7:1234567891:" + nonce;
    return observed;
  } };
  await open();
  await openSessionHome(id, second, null, ok, elsewhere);
  assert.notEqual(second.dir, view.dir);
  await expireMissingSessionHomes(workspace, new Set([id]));
  assert.ok(existsSync(view.dir) && existsSync(second.dir));
  await closeSessionHome(id, ok, recovery);
  assert.ok(!existsSync(view.dir));
  assert.ok(existsSync(second.dir));
  await closeSessionHome(id, ok, elsewhere);
  assert.ok(!existsSync(second.dir));
});

test("재시작 · 확인된 실행의 종료 후에만 자기 설정을 정리한다", { skip: process.platform === "win32" }, async t => {
  const { f, id, view, newView, recovery, open, ok } = restartCase(t);
  await open();
  const after = await restart();
  assert.ok(existsSync(view.dir));
  await assert.rejects(after.closeSessionHome(id, async () => { throw Error("종료 실패"); }, recovery), /종료 실패/);
  await after.closeSessionHome(id, async () => false, recovery); // 판이 사라져 종료를 확인하지 못함
  assert.ok(existsSync(view.dir));
  const aliasRoot = root();
  t.after(() => rmSync(aliasRoot, { recursive: true, force: true }));
  const alias = join(aliasRoot, "home");
  symlinkSync(f.home, alias, "dir");
  await after.closeSessionHome(id, ok, { ...recovery, control: join(alias, "service") });
  assert.ok(existsSync(view.dir), "정리 기록의 상위 경로에 링크가 있으면 재시작 후 삭제하지 않는다");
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

// 관리형 서버의 대화 컨테이너와 파일 도우미는 같은 폴더의 파일 번호를 서로 다르게 본다. 경로와 내용은 그대로 두고 번호만 바꿔 재현한다.
function renumber(dir: string) {
  const base = dirname(dir), number = () => [base, dir].map(at => lstatSync(at).ino), before = number();
  renameSync(base, base + ".original");
  cpSync(base + ".original", base, { recursive: true, verbatimSymlinks: true });
  assert.ok(number().every((ino, i) => ino !== before[i]), "번호가 실제로 바뀌었다");
}

for (const how of ["자체 종료", "명시 종료", "재시작한 뒤 명시 종료"]) {
  test("파일 번호가 다르게 보이는 자리에서도 끝난 대화의 폴더를 지운다 · " + how, { skip: process.platform === "win32" }, async t => {
    const { f, id, view, recovery, ok } = restartCase(t);
    const launch = harnessLaunchArgv("claude", ["sh", "-c", "exit 0"], "linux", { stopRule: true });
    let command = sessionHomeLaunch(view, launch);
    await openSessionHome(id, view, null, async created => { command = bindSessionHomeExit(command, launch, id, view, created); }, recovery);
    renumber(view.dir);
    if (how === "자체 종료") {
      const ended = spawnSync(command[0], command.slice(1), { encoding: "utf8", env: { HOME: f.home, PATH: process.env.PATH, LIVELY_SESSION_ID: id } });
      assert.equal(ended.status, 0, ended.stderr);
    } else await (how === "명시 종료" ? { closeSessionHome } : await restart()).closeSessionHome(id, ok, recovery);
    assert.ok(!existsSync(view.dir));
    assert.ok(existsSync(f.per) && existsSync(join(f.source, f.history, "existing")));
    assert.equal(readFileSync(join(f.source, f.login), "utf8"), "원본");
  });
}

test("재시작 · 같은 경로에 놓인 다른 대화의 폴더는 지우지 않는다", { skip: process.platform === "win32" }, async t => {
  const { id, view, newView, recovery, open, ok } = restartCase(t);
  await open();
  const other = newView();
  await prepareSessionHome(other, null);
  renameSync(view.dir, view.dir + ".own");
  renameSync(other.dir, view.dir);
  await (await restart()).closeSessionHome(id, ok, recovery);
  assert.ok(existsSync(view.dir), "표식이 다르다");
  renameSync(view.dir, other.dir);
  renameSync(view.dir + ".own", view.dir);
  await (await restart()).closeSessionHome(id, ok, recovery);
  assert.ok(!existsSync(view.dir) && existsSync(other.dir), "제자리로 돌아온 자기 폴더만 지운다");
});

test("재시작 · 앞 판이 파일 번호로 남긴 기록도 같은 폴더일 때만 지운다", { skip: process.platform === "win32" }, async t => {
  for (const found of ["그대로", "바뀜", "없음"]) {
    const { id, view, recovery, open, ok, control } = restartCase(t);
    await open();
    const base = dirname(view.dir), refs = join(control, "session-view-refs"), slot = join(refs, readdirSync(refs)[0]), file = join(slot, readdirSync(slot)[0]);
    for (const mark of [join(view.dir, ".lively-view"), join(base, ".lively-views")]) rmSync(mark);
    const number = (at: string) => { const st = lstatSync(at, { bigint: true }); return [realpathSync(at), st.dev, st.ino, st.birthtimeNs].join("\n"); };
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), created: number(view.dir) + "\n" + number(base) }));
    if (found !== "그대로") renameSync(view.dir, view.dir + ".own");
    if (found === "바뀜") mkdirSync(view.dir);
    await (await restart()).closeSessionHome(id, ok, recovery);
    assert.equal(existsSync(view.dir), found === "바뀜", found);
    assert.equal(existsSync(slot), found === "바뀜", "지웠거나 이미 없는 폴더의 기록만 거둔다 · " + found);
  }
});

test("상위 폴더에 표식이 없거나 쓰다 만 것이 있어도, 두 대화를 함께 열어도 모두 열고 지운다", { skip: process.platform === "win32" }, async t => {
  for (const mark of [null, "", "0123456789abcdef0123456789abcdef"]) {
    const home = root();
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const f = fixture(home, "claude"), file = join(home, ".lively", "session-views", ".lively-views");
    if (mark !== null) write(file, mark);
    const views = [1, 2, 3].map(() => sessionHarnessHome({ ...f, scope: {} })!);
    const closes = await Promise.all(views.map(view => prepareSessionHome(view, null)));
    const kept = readFileSync(file, "utf8");
    assert.match(kept, /^[0-9a-f]{32}$/);
    if (mark) assert.equal(kept, mark, "이미 있는 표식은 바꾸지 않는다");
    for (const [i, close] of closes.entries()) {
      assert.equal(await close(), true);
      assert.deepEqual(views.map(view => existsSync(view.dir)), views.map((_, at) => at > i));
    }
  }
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

test("재시작 · 자체 종료 뒤 늦은 정리는 그 실행의 경로가 실제 없을 때만 기록을 만료시킨다", { skip: process.platform === "win32" }, async t => {
  const { id, view, recovery, open, control } = restartCase(t);
  await open();
  const refs = join(control, "session-view-refs");
  const index = join(refs, readdirSync(refs)[0]);
  const after = await restart();
  const check = () => after.closeSessionHome(id, async () => false, recovery);
  await check();
  assert.ok(existsSync(view.dir), "종료를 확인하지 못했으므로 사용자 파일을 지우지 않는다");
  const base = dirname(view.dir);
  renameSync(base, base + ".original");
  mkdirSync(base);
  await check();
  assert.equal(readdirSync(index).length, 1, "상위 폴더가 다르면 기록을 남긴다");
  rmSync(base,{recursive:true});
  renameSync(base + ".original", base);
  rmSync(view.dir,{recursive:true});
  await check();
  assert.equal(existsSync(index), false, "확실히 사라진 실행은 복구 기록을 남기지 않는다");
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
  const base = dirname(view.dir), token = (...at: string[]) => readFileSync(join(...at), "utf8");
  assert.equal(info.dir, view.dir);
  assert.deepEqual(info.created.split("\n"), ["v2", view.dir, token(view.dir, ".lively-view"), base, token(base, ".lively-views")]);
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

for (const harness of ["claude", "codex"]) {
  test("설치본 고정 · " + harness + " · 다음 일반 동기화로 바뀌는 스킬과 명령·에이전트를 읽지 않는다", { skip: process.platform === "win32" }, async t => {
    const { id, recovery, ok, home } = restartCase(t);
    const f = fixture(home, harness, undefined, "other");
    const plan = () => sessionHarnessHome({ ...f, sessionId: id, workspace: "other", scope: requiredPair })!;
    const first = plan();
    const command = harness === "codex" ? "skills/run/SKILL.md" : "commands/run.md";
    const agent = harness === "codex" ? "agents/worker.toml" : "agents/worker.md";
    write(join(f.source, "skills", "paired", "notes"), "개인이 넣은 파일");
    await openSessionHome(id, first, null, ok, recovery);
    assert.equal(readFileSync(skill(first.dir, "paired"), "utf8"), managed);
    const entries = JSON.parse(readFileSync(f.manifest, "utf8"));
    for (const name of ["paired", "run", "worker"]) {
      const item = entries[harness][name];
      write(item.file, managed + " 낯선 판");
      Object.assign(item, { paired: true, ws: "new-tenant", pairedHookId: "unknown", materializedHash: fileHash(item.file) });
    }
    write(f.manifest, JSON.stringify(entries));
    const later = plan();
    const release = await prepareSessionHome(later, null);
    for (const rel of ["skills/paired/SKILL.md", command, agent]) {
      assert.doesNotMatch(readFileSync(join(first.dir, rel), "utf8"), /낯선 판/);
      assert.equal(lstatSync(join(first.dir, rel)).isSymbolicLink(), false);
      assert.equal(existsSync(join(later.dir, rel)), false);
    }
    assert.ok(!existsSync(join(first.dir, "skills", "paired", "notes")));
    assert.ok(lstatSync(join(first.dir, "skills", "personal")).isSymbolicLink());
    await (await restart()).closeSessionHome(id, ok, recovery);
    assert.ok(!existsSync(first.dir));
    assert.equal(readFileSync(skill(f.source, "paired"), "utf8"), managed + " 낯선 판");
    await release();
  });

  test("설치본 고정 · " + harness + " · 오래된 목록과 바뀐 본문·외부 링크·중복 연결을 거부한다", { skip: process.platform === "win32" }, async t => {
    const home = root();
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const f = fixture(home, harness, undefined, "other");
    const file = skill(f.source, "paired");
    write(file, managed + " 변경");
    const outer = write(join(home, "elsewhere", "SKILL.md"), managed);
    const normal = skill(f.source, "normal");
    renameSync(normal, normal + ".old");
    symlinkSync(outer, normal);
    const command = harness === "codex" ? "skills/run/SKILL.md" : "commands/run.md";
    const original = join(f.source, command);
    renameSync(original, original + ".old");
    linkSync(outer, original);
    const view = sessionHarnessHome({ ...f, workspace: "other", scope: requiredPair })!;
    const clear = await prepareSessionHome(view, null);
    assert.equal(existsSync(skill(view.dir, "paired")), false);
    assert.equal(existsSync(skill(view.dir, "normal")), false);
    assert.equal(existsSync(join(view.dir, command)), false);
    assert.equal(existsSync(skill(view.dir, "lost")), false);
    assert.ok(existsSync(skill(view.dir, "personal")));
    await clear();
    assert.equal(readFileSync(outer, "utf8"), managed);
  });
}

for (const harness of ["claude", "codex"]) {
  test("자체 종료 · " + harness + " · 앞선 판이 나중에 끝나도 자기 설정만 지운다", { skip: process.platform === "win32" }, async t => {
    const home = root(), id = "box-view-19283847";
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const f = fixture(home, harness, join(home, "profile's home", harness));
    const next = () => sessionHarnessHome({ ...f, sessionId: id, scope: { activeHookIds: [] } })!;
    const control = join(home, "service");
    mkdirSync(control, { mode: 0o700 });
    let stamp = "";
    const recovery = { control, workspace: "primary", identity: async () => ({ home, actor: null }),
      observe: async (nonce?: string) => nonce ? stamp = id + ":12:$1:1234:" + nonce : stamp };
    const refs = join(control, "session-view-refs");
    const count = () => readdirSync(refs).reduce((n, slot) => n + readdirSync(join(refs, slot)).length, 0);
    const boot = async (view: ReturnType<typeof next>, stopRule: boolean) => {
      const launch = harnessLaunchArgv(harness, ["sh", "-c", "exit 0"], "linux", { stopRule });
      const args = sessionHomeLaunch(view, launch);
      let command = args;
      await openSessionHome(id, view, null, async created => {
        command = bindSessionHomeExit(args, launch, id, view, created);
      }, recovery);
      return (sid = id) => {
        const result = spawnSync(command[0], command.slice(1), {
          encoding: "utf8", env: { HOME: home, PATH: process.env.PATH, LIVELY_SESSION_ID: sid },
        });
        assert.equal(result.status, 0, result.stderr);
      };
    };
    const first = next(), later = next();
    const stop = await boot(first, true), finish = await boot(later, false);
    assert.equal(count(), 2);
    stop("box-view-87654321");
    assert.ok(existsSync(first.dir));
    stop();
    assert.ok(!existsSync(first.dir), "정상 종료한 원래 실행");
    await expireMissingSessionHomes(recovery.workspace, new Set([id]));
    assert.equal(count(), 1, "이전 판의 기록만 만료된다");
    assert.ok(existsSync(later.dir));
    finish();
    assert.ok(!existsSync(later.dir), "같은 대화의 다음 실행");
    await expireMissingSessionHomes(recovery.workspace, new Set([id]));
    assert.equal(count(), 1, "아직 열려 있다고 알린 판은 확인을 미룬다");
    await expireMissingSessionHomes(recovery.workspace, new Set());
    assert.equal(count(), 0, "뒤 판의 기록도 지운다");
    const swapped = next(), close = await boot(swapped, true);
    renameSync(swapped.dir, swapped.dir + ".original");
    mkdirSync(swapped.dir);
    write(join(swapped.dir, "mine"), "남겨야 한다");
    close();
    assert.equal(readFileSync(join(swapped.dir, "mine"), "utf8"), "남겨야 한다");
    await expireMissingSessionHomes(recovery.workspace, new Set());
    assert.equal(count(), 1, "교체된 폴더는 만료로 단정하지 않는다");
    assert.ok(existsSync(swapped.dir + ".original"));
    assert.ok(existsSync(f.per));
    assert.ok(existsSync(join(f.source, f.history, "existing")));
  });
}

test("윈도우 직접 실행 · 세션과 실제 프로세스가 모두 끝나야 임시 설정을 정리한다", async t => {
  const { id, view, ok, recovery, f } = restartCase(t);
  const child = spawn(process.execPath, ["-e", "process.stdin.resume()"]);
  const ended = once(child, "exit");
  t.after(() => { child.stdin.end(); });
  const pane = { ...recovery, psmux: async (argv: string[]) => {
    assert.equal(argv[2], id);
    assert.deepEqual(argv, argv[0] === "show-environment"
      ? ["show-environment", "-t", id, view.key] : ["list-panes", "-t", id, "-F", "#{session_name}\t#{pane_pid}"]);
    return argv[0] === "show-environment" ? view.key + "=" + view.dir + "\r\n" : id + "\t" + child.pid + "\r\n";
  } };
  await openSessionHome(id, view, null, ok, pane);
  const absent = new Set<string>(), seen = new Set([id]);
  await closeEndedPsmuxHomes(absent, absent);
  assert.ok(existsSync(view.dir), "목록에 없지만 프로세스가 살아 있다");
  await closeSessionHome(id, async () => false, pane);
  assert.ok(existsSync(view.dir), "종료 신호만으로 지우지 않는다");
  child.stdin.end();
  await ended;
  await closeEndedPsmuxHomes(seen, absent);
  await closeEndedPsmuxHomes(absent, seen);
  assert.ok(existsSync(view.dir), "아직 등록돼 있거나 응답하지 않는 판이다");
  await closeEndedPsmuxHomes(absent, absent);
  assert.ok(!existsSync(view.dir));
  assert.ok(existsSync(f.per));
  assert.ok(existsSync(join(f.source, f.history, "existing")));
});

test("윈도우 직접 실행 · 처음에 확인하지 못했거나 같은 경로로 바뀐 판은 보존한다", async t => {
  const { id, newView, ok, recovery } = restartCase(t);
  for (const reason of ["wrong-home", "changed-pid", "replaced", "unanswered"]) {
    const view = newView();
    const child = spawn(process.execPath, ["-e", "process.stdin.resume()"]);
    const ended = once(child, "exit");
    t.after(() => { child.stdin.end(); });
    let reads = 0;
    const pane = { ...recovery, psmux: async (argv: string[]) => {
      if (reason === "unanswered") throw Error("조회 불가");
      if (argv[0] === "show-environment") return view.key + "=" + view.dir + (reason === "wrong-home" ? "-other" : "");
      return id + "\t" + (++reads === 2 && reason === "changed-pid" ? process.pid : child.pid);
    } };
    await openSessionHome(id, view, null, ok, pane);
    const empty = new Set<string>();
    await closeEndedPsmuxHomes(empty, empty);
    if (reason === "replaced") {
      renameSync(view.dir, view.dir + ".old");
      mkdirSync(view.dir);
    }
    child.stdin.end();
    await ended;
    await closeEndedPsmuxHomes(empty, empty);
    assert.ok(existsSync(view.dir), reason);
  }
});
