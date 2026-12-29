// 멤버 홈 키트 시딩(member-kit-seed.ts) — 가짜 중계(argv 로그+실행)로 사양 엣지 표 K1~K7 전수 (#1437 §21-3).
//  MEMBER_HOME_BASE 는 로드 시점 상수라 env 를 먼저 놓고 **동적 import** 한다.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kit-"));
process.env.LIVELY_MEMBER_HOME_BASE = path.join(tmp, "homes");
fs.mkdirSync(process.env.LIVELY_MEMBER_HOME_BASE, { recursive: true });

const relayLog = path.join(tmp, "relay.log");
const failOnce = path.join(tmp, "fail-once");
const relay = path.join(tmp, "fake-relay.mjs");
fs.writeFileSync(relay, [
  "import { spawn } from 'node:child_process'; import fs from 'node:fs';",
  "const [osUser, dash, ...argv] = process.argv.slice(2);",
  `const fault = ${JSON.stringify(failOnce)};`,
  "if (fs.existsSync(fault) && argv.join(' ').includes(fs.readFileSync(fault,'utf8'))) { fs.unlinkSync(fault); process.exit(42); }",
  `fs.appendFileSync(${JSON.stringify(relayLog)}, JSON.stringify({ osUser, dash, argv }) + '\\n');`,
  "const c = spawn(argv[0], argv.slice(1), { stdio: ['inherit','inherit','inherit'] });",
  "c.on('exit', (code) => process.exit(code ?? 1));",
].join("\n"));
const calls = (): Array<{ osUser: string; argv: string[] }> =>
  fs.existsSync(relayLog) ? fs.readFileSync(relayLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const resetLog = (): void => { fs.rmSync(relayLog, { force: true }); };

// #3668 T2 — 세션 경계 가짜 중계(계약이 같다: `<중계> <sessionId> -- <argv…>`). 로그만 따로 받는다.
const sessionLog = path.join(tmp, "session-relay.log");
const sessionRelay = path.join(tmp, "fake-session-relay.mjs");
fs.writeFileSync(sessionRelay, fs.readFileSync(relay, "utf8").replace(JSON.stringify(relayLog), JSON.stringify(sessionLog)));
const sessionCalls = (): Array<{ osUser: string; argv: string[] }> =>
  fs.existsSync(sessionLog) ? fs.readFileSync(sessionLog, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const resetSessionLog = (): void => { fs.rmSync(sessionLog, { force: true }); };

process.env.LIVELY_MEMBER_EXEC = `${process.execPath} ${relay}`;
const { installTenantSlugResolver } = await import("./catalog.js");
installTenantSlugResolver(() => "acme");
const { ensureMemberKitSeeded, installScript } = await import("./member-kit-seed.js");
type Deps = import("./member-kit-seed.js").KitSeedDeps;

let pass = 0;
const t = async (name: string, fn: () => Promise<void> | void): Promise<void> => { await fn(); pass++; console.log(`ok  ${name}`); };

// 가짜 번들 — user-install/register-clients 가 센티널 파일을 남긴다(실 키트의 부작용 자리만 흉내).
function fakeBundle(mode: "current" | "old" | "damaged" | "http" = "current"): Buffer {
  const stage = fs.mkdtempSync(path.join(tmp, "bundle-"));
  fs.mkdirSync(path.join(stage, "setup"), { recursive: true });
  fs.writeFileSync(path.join(stage, "setup", "user-install.mjs"),
    "import fs from 'node:fs'; import path from 'node:path';\n" +
    "const h = process.env.HOME; fs.mkdirSync(path.join(h, '.claude'), { recursive: true });\n" +
    "fs.writeFileSync(path.join(h, '.claude', 'settings.json'), JSON.stringify({ hooks: 'sentinel', token: process.env.LIVELY_TOKEN }));\n" +
    "import crypto from 'node:crypto'; const files = {}; const root = path.join(h, '.lively');\n" +
    "for (const name of ['hooks/run-custom.mjs','hooks/work-flag.mjs','hooks/sync-harness-assets.mjs'," +
    "'lib/session-mcp.mjs','lib/lively-mcp-gateway.mjs','lib/lively-mcp-local.mjs']) {\n" +
    "  fs.mkdirSync(path.dirname(path.join(root, name)), {recursive:true}); fs.writeFileSync(path.join(root,name), name);\n" +
    "  files[name] = crypto.createHash('sha256').update(name).digest('hex');\n}\n" +
    (mode === "old" ? "delete files['hooks/work-flag.mjs'];\n" :
      mode === "damaged" ? "fs.writeFileSync(path.join(root, 'hooks/work-flag.mjs'), 'prior');\n" : "") +
    "fs.writeFileSync(path.join(root, 'lib/session-kit.json'), JSON.stringify({version:2,files}));\n");
  if (mode === "http") {
    for (const name of ["register-clients.sh", "mcp-register.mjs"])
      fs.copyFileSync(new URL(`../../kit/setup/${name}`, import.meta.url), path.join(stage, "setup", name));
  } else {
    fs.writeFileSync(path.join(stage, "setup", "register-clients.sh"),
      "#!/bin/sh\nprintf %s \"$STORE_URL\" > \"$HOME/.mcp-registered\"\n");
  }
  const tar = execFileSync("tar", ["-czf", "-", "-C", stage, "setup"], { maxBuffer: 16 * 1024 * 1024 });
  return zlib.gunzipSync(tar).length >= 0 ? tar : tar;   // (검증 겸 — gzip 이어야 한다)
}

const okDeps = (memberOk = true): { deps: Deps; minted: string[] } => {
  const minted: string[] = [];
  return {
    minted,
    deps: {
      getMember: async () => (memberOk ? { scopes: ["knowledge"] } : null),
      mintToken: async (m, _s, slug) => { const tk = `tok-${m}-${slug}-SECRET`; minted.push(tk); return tk; },
      buildBundle: async () => fakeBundle(),
    },
  };
};
const user = (id: string): { userId: string } => ({ userId: id });

await t("[K1] 중계 미설정 — exec 0회(no-op)", async () => {
  const saved = process.env.LIVELY_MEMBER_EXEC;
  delete process.env.LIVELY_MEMBER_EXEC;
  resetLog();
  const { deps } = okDeps();
  await ensureMemberKitSeeded(user("u-k1") as never, "box_u-k1", deps);
  assert.equal(calls().length, 0);
  process.env.LIVELY_MEMBER_EXEC = saved;
});

await t("[K3] 첫 시딩 — 토큰은 stdin 으로만(argv 무노출)·gateway-url·설치 부작용·마커", async () => {
  resetLog();
  const { deps, minted } = okDeps();
  await ensureMemberKitSeeded(user("u-k3") as never, "box_u-k3", deps);
  const home = path.join(process.env.LIVELY_MEMBER_HOME_BASE!, "box_u-k3");
  assert.equal(fs.readFileSync(path.join(home, ".lively", "token"), "utf8"), minted[0], "토큰 파일");
  assert.equal(fs.readFileSync(path.join(home, ".lively", "gateway-url"), "utf8"), "http://localhost:8080");
  const st = JSON.parse(fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8"));
  assert.equal(st.hooks, "sentinel", "user-install 이 돌았다");
  assert.equal(st.token, minted[0], "설치가 토큰을 env 로 받았다(.lively/token 경유)");
  assert.equal(fs.readFileSync(path.join(home, ".mcp-registered"), "utf8"), "http://localhost:8080/mcp", "register-clients 가 돌았다");
  assert.ok(fs.existsSync(path.join(home, ".lively", ".kit-seeded-v3")), "마커");
  assert.ok(!fs.existsSync(path.join(home, ".lively", "kit-bundle.tgz")), "번들 임시파일 정리");
  for (const c of calls()) assert.ok(!c.argv.join(" ").includes("SECRET"), "토큰이 argv 에 노출되면 안 된다");
});

await t("[K2] 마커 존재(새 프로세스 상태 가정 = 다른 osUser 로 흉내) — stat 1회, 민팅·설치 0회", async () => {
  const home = path.join(process.env.LIVELY_MEMBER_HOME_BASE!, "box_u-k2");
  fs.mkdirSync(path.join(home, ".lively"), { recursive: true });
  fs.writeFileSync(path.join(home, ".lively", ".kit-seeded-v3"), "ok");
  resetLog();
  const { deps, minted } = okDeps();
  await ensureMemberKitSeeded(user("u-k2") as never, "box_u-k2", deps);
  assert.equal(minted.length, 0, "민팅 없음");
  assert.equal(calls().length, 1, "stat 1회뿐");
  assert.ok(calls()[0]!.argv.join(" ").includes("node"), "stat 은 node one-liner");
});

await t("[K2b] 이전 설치 마커만 있는 홈은 새 하네스 배선을 다시 설치한다", async () => {
  const home = path.join(process.env.LIVELY_MEMBER_HOME_BASE!, "box_u-k2b");
  fs.mkdirSync(path.join(home, ".lively"), { recursive: true });
  fs.writeFileSync(path.join(home, ".lively", ".kit-seeded"), "ok");
  const { deps, minted } = okDeps();
  await ensureMemberKitSeeded(user("u-k2b") as never, "box_u-k2b", deps);
  assert.equal(minted.length, 1, "기존 멤버도 재설치한다");
  assert.ok(fs.existsSync(path.join(home, ".lively", ".kit-seeded-v3")), "새 설치 마커");
});

await t("[K2c] 실행별 보고 번호가 없는 설치본은 로그인과 주소를 보존하고 실행 파일을 한 번 갱신한다", async () => {
  const home = path.join(process.env.LIVELY_MEMBER_HOME_BASE!, "box_u-upgrade");
  const kit = path.join(home, ".lively");
  fs.mkdirSync(kit, { recursive: true });
  fs.writeFileSync(path.join(kit, ".kit-seeded-v2"), "ok");
  fs.writeFileSync(path.join(kit, "token"), "before");
  const prior = "https://kit.example.test:8443/mcp/\n";
  fs.writeFileSync(path.join(kit, "gateway-url"), prior);
  fs.writeFileSync(path.join(kit, "mcp-transport"), "http");
  const { deps, minted } = okDeps();
  deps.buildBundle = async () => fakeBundle("http");
  await ensureMemberKitSeeded(user("u-upgrade") as never, "box_u-upgrade", deps);
  assert.ok(fs.existsSync(path.join(kit, ".kit-seeded-v3")));
  assert.equal(minted.length, 0);
  assert.equal(fs.readFileSync(path.join(kit, "token"), "utf8"), "before");
  assert.equal(fs.readFileSync(path.join(kit, "gateway-url"), "utf8"), prior);
  const entry = JSON.parse(fs.readFileSync(path.join(home, ".claude.json"), "utf8")).mcpServers.lively;
  assert.equal(entry.type, "http");
  assert.equal(entry.url, "https://kit.example.test:8443/mcp");
  assert.ok(calls().every(c => !c.argv.join(" ").includes("kit.example.test")));
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8")).token, "before");
  resetLog();
  await ensureMemberKitSeeded(user("u-upgrade") as never, "box_u-upgrade", deps);
  assert.equal(calls().length, 0);
});

await t("[K2d] 갱신 전 서버의 번들이나 섞인 설치본은 완료 표시를 남기지 않고 다음 시작에 다시 받는다", async () => {
  const who = "box_u-recheck", account = user("u-recheck") as never;
  const kit = path.join(process.env.LIVELY_MEMBER_HOME_BASE!, who, ".lively");
  const { deps, minted } = okDeps();
  for (const mode of ["old", "damaged"] as const) {
    await assert.rejects(ensureMemberKitSeeded(account, who, { ...deps, buildBundle: async () => fakeBundle(mode) }));
    assert.equal(fs.existsSync(path.join(kit, ".kit-seeded-v3")), false, mode);
  }
  await ensureMemberKitSeeded(account, who, deps);
  assert.ok(fs.existsSync(path.join(kit, ".kit-seeded-v3")));
  assert.equal(minted.length, 1, "설치 재시도는 처음 발급한 로그인을 유지한다");
  assert.equal(fs.readFileSync(path.join(kit, "hooks/work-flag.mjs"), "utf8"), "hooks/work-flag.mjs");
});

await t("[K2e] 설치 확인 중 중계가 끊기면 기존 로그인을 유지하고 다음 접속에 다시 확인한다", async () => {
  for (const [name, version, probe] of [
    ["marker", 2, ".kit-seeded-v2"], ["token", 2, ".lively/token"],
    ["guest", 3, 'cat "'], ["guest-old", 2, 'cat "'],
  ] as const) {
    const who = "box_u-" + name, account = user("u-" + name) as never;
    const kit = path.join(process.env.LIVELY_MEMBER_HOME_BASE!, who, ".lively");
    fs.mkdirSync(kit, { recursive: true });
    fs.writeFileSync(path.join(kit, ".kit-seeded-v" + version), "ok");
    fs.writeFileSync(path.join(kit, "token"), "before");
    fs.writeFileSync(path.join(kit, "gateway-url"), "https://before.example.test");
    const { deps, minted } = okDeps(), asked: string[] = [];
    if (name.startsWith("guest")) deps.alive = async token => { asked.push(token); return token === "before"; };
    fs.writeFileSync(failOnce, probe);
    await assert.rejects(ensureMemberKitSeeded(account, who, deps), /42/);
    assert.equal(fs.existsSync(failOnce), false);
    assert.deepEqual(asked, []);
    assert.equal(minted.length, 0);
    assert.equal(fs.existsSync(path.join(kit, ".kit-seeded-v3")), version === 3);
    await ensureMemberKitSeeded(account, who, deps);
    assert.deepEqual(asked, deps.alive ? ["before"] : []);
    assert.equal(minted.length, 0);
    assert.equal(fs.readFileSync(path.join(kit, "token"), "utf8"), "before");
    assert.equal(fs.readFileSync(path.join(kit, "gateway-url"), "utf8"), "https://before.example.test");
    assert.ok(fs.existsSync(path.join(kit, ".kit-seeded-v3")));
  }
});

await t("[K2f] 설치 파일 상태 확인 오류는 파일 부재로 해석하지 않는다", async () => {
  if (process.platform === "win32") return;
  const who = "box_u-loop", account = user("u-loop") as never;
  const kit = path.join(process.env.LIVELY_MEMBER_HOME_BASE!, who, ".lively");
  fs.mkdirSync(kit, { recursive: true });
  fs.writeFileSync(path.join(kit, ".kit-seeded-v2"), "ok");
  fs.symlinkSync("token", path.join(kit, "token"));
  const { deps, minted } = okDeps();
  await assert.rejects(ensureMemberKitSeeded(account, who, deps));
  assert.equal(minted.length, 0);
  assert.equal(fs.existsSync(path.join(kit, ".kit-seeded-v3")), false);
});

await t("[K4] 동시 2회 — 시딩 1회 공유(민팅 1회·마커 1개)", async () => {
  resetLog();
  const { deps, minted } = okDeps();
  await Promise.all([
    ensureMemberKitSeeded(user("u-k4") as never, "box_u-k4", deps),
    ensureMemberKitSeeded(user("u-k4") as never, "box_u-k4", deps),
  ]);
  assert.equal(minted.length, 1);
});

await t("[K5] 설치 실패(가짜 번들에 user-install 없음) — 던지고 마커 없음(다음 생성이 재시도)", async () => {
  resetLog();
  const empty = fs.mkdtempSync(path.join(tmp, "empty-"));
  fs.mkdirSync(path.join(empty, "setup"));
  const badTar = execFileSync("tar", ["-czf", "-", "-C", empty, "setup"], { maxBuffer: 1024 * 1024 });
  const { deps } = okDeps();
  deps.buildBundle = async () => badTar;
  await assert.rejects(() => ensureMemberKitSeeded(user("u-k5") as never, "box_u-k5", deps));
  const home = path.join(process.env.LIVELY_MEMBER_HOME_BASE!, "box_u-k5");
  assert.ok(!fs.existsSync(path.join(home, ".lively", ".kit-seeded-v3")), "실패엔 마커 없음");
});

await t("[K6] 비멤버(getMember null) — 민팅·설치 없음(stat 만)", async () => {
  resetLog();
  const { deps, minted } = okDeps(false);
  await ensureMemberKitSeeded(user("u-k6") as never, "box_u-k6", deps);
  assert.equal(minted.length, 0);
  assert.equal(calls().length, 1, "마커 stat 1회뿐");
});

await t("[K7] installScript(순수) — set -e · 번들 검사 · user-install --harness claude · register-clients · 마커 순서", () => {
  const s = installScript("/home/box_x");
  const idx = (needle: string): number => { const i = s.indexOf(needle); assert.ok(i >= 0, `누락: ${needle}`); return i; };
  assert.ok(s.startsWith("set -e"));
  const a = idx("user-install.mjs\" --allow-host-effects --harness claude");
  const b = idx("register-clients.sh");
  const c = idx(".kit-seeded-v3");
  assert.ok(a < b && b < c, "설치 → MCP 등록 → 마커 순서");
});

await t("[K8] claude 첫 실행 안내를 미리 넘긴다 — 로그인은 끝났는데 그 화면이 «또 로그인하라» 로 보인다", () => {
  // 실측 2026-08-28(매니지드): 화면에서 인라인 로그인을 마쳐 oauthAccount 가 붙고 자격도 유효한데,
  //  세션의 Claude Code 가 첫 실행 순서(글자 스타일 → 로그인 방법 → 보안 안내)를 처음부터 보여 줬다.
  //  ⚠ 문자열 존재만 보지 않는다 — 그 한 줄을 **실제로 돌려** 병합 규칙(있는 값은 안 덮는다)을 검사한다.
  const s = installScript("/home/box_x");
  const line = s.split("\n").find((l) => l.includes(".claude.json"));
  assert.ok(line, "첫 실행 시딩 줄이 없다");
  const snippet = /node -e '([^]*?)' \|\| true/.exec(line as string)?.[1];
  assert.ok(snippet, "node -e 한 줄을 못 뽑았다");

  const run = (home: string): Record<string, unknown> => {
    execFileSync(process.execPath, ["-e", snippet as string], { env: { ...process.env, HOME: home } });
    return JSON.parse(fs.readFileSync(path.join(home, ".claude.json"), "utf8")) as Record<string, unknown>;
  };
  // ① 파일이 없어도 만든다(첫 세션 전에는 claude 가 아직 안 돌았다).
  const h1 = fs.mkdtempSync(path.join(tmp, "h1-")); 
  const a = run(h1);
  assert.equal(a.hasCompletedOnboarding, true);
  assert.equal(a.theme, "dark");
  // ② 있는 값은 **안 덮는다** — 사람이 고른 테마와 계정 정보를 건드리면 안 된다.
  const h2 = fs.mkdtempSync(path.join(tmp, "h2-"));
  fs.writeFileSync(path.join(h2, ".claude.json"), JSON.stringify({ theme: "light", oauthAccount: { emailAddress: "x@y" }, numStartups: 3 }));
  const b = run(h2);
  assert.equal(b.theme, "light", "사람이 고른 테마를 덮었다");
  assert.deepEqual(b.oauthAccount, { emailAddress: "x@y" }, "계정 정보를 건드렸다");
  assert.equal(b.numStartups, 3);
  assert.equal(b.hasCompletedOnboarding, true, "없던 것만 채운다");
  // ③ 폴더 신뢰는 **손대지 않는다** — 사람이 할 보안 판단이다.
  assert.equal(b.projects, undefined);
  assert.ok(!/hasTrustDialogAccepted/.test(snippet as string), "폴더 신뢰를 대신 눌렀다");
});

// ── #3668 T2 — 자리가 둘이다: 설치 스크립트만 세션 컨테이너, 나머지는 파일 op(멤버 경계) ──
await t("[K9] ★★ 세션 자리를 주면 **설치 스크립트만** 세션 컨테이너에서 돈다 — 토큰·번들·마커는 파일 op 자리", async () => {
  resetLog(); resetSessionLog();
  process.env.LIVELY_SESSION_EXEC = `${process.execPath} ${sessionRelay}`;
  const sid = "box-u-k9-4b6ca04d";
  const { deps, minted } = okDeps();
  await ensureMemberKitSeeded(user("u-k9") as never, { osUser: "box_u-k9", sessionId: sid }, deps);

  const inSession = sessionCalls();
  assert.equal(inSession.length, 1, "★ 배선 — 세션 중계가 정확히 한 번(설치) 불려야 한다");
  assert.equal(inSession[0]!.osUser, sid, "세션 중계 계약의 두 번째 자리는 **세션 id** 다");
  const script = inSession[0]!.argv.join(" ");
  assert.ok(script.includes("user-install.mjs") && script.includes("register-clients.sh"),
    "세션 컨테이너로 가야 하는 것은 «조직 번들이 정하는 코드» 다");

  const onMember = calls();
  assert.ok(onMember.length >= 3, "★ 배선 — 파일 op 는 멤버 중계로 가야 한다(마커 stat·토큰·gateway-url·번들)");
  for (const c of onMember) {
    assert.equal(c.osUser, "box_u-k9", "파일 op 의 두 번째 자리는 osUser 다");
    assert.ok(!c.argv.join(" ").includes("user-install.mjs"), "설치가 파일 op 자리로 새면 T3 에서 gVisor 밖에서 돈다");
  }
  for (const c of [...onMember, ...inSession]) assert.ok(!c.argv.join(" ").includes("SECRET"), "토큰이 argv 에 노출되면 안 된다");
  assert.ok(minted.length === 1);

  // 산출물의 자리·내용은 한 글자도 안 바뀐다(세션 컨테이너에도 같은 홈이 마운트돼 있다는 전제).
  const home = path.join(process.env.LIVELY_MEMBER_HOME_BASE!, "box_u-k9");
  assert.ok(fs.existsSync(path.join(home, ".lively", ".kit-seeded-v3")), "마커");
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8")).hooks, "sentinel");
  delete process.env.LIVELY_SESSION_EXEC;
});

await t("[K10] 문자열 osUser(세션 없음) — 세션 중계가 켜져 있어도 전부 멤버 경계다(무회귀)", async () => {
  resetLog(); resetSessionLog();
  process.env.LIVELY_SESSION_EXEC = `${process.execPath} ${sessionRelay}`;
  const { deps } = okDeps();
  await ensureMemberKitSeeded(user("u-k10") as never, "box_u-k10", deps);
  assert.equal(sessionCalls().length, 0, "세션 자리를 안 줬는데 세션 컨테이너로 가면 세션 없는 시딩이 죽는다");
  assert.ok(calls().some((c) => c.argv.join(" ").includes("user-install.mjs")), "설치는 멤버 경계에서 돌았어야 한다");
  delete process.env.LIVELY_SESSION_EXEC;
});

// ── #5352 — 중앙 게이트웨이 하나가 여러 워크스페이스를 서비스한다. osUser(box_<slug>)는 워크스페이스마다 같다 ──
await t("[K11] ★ 같은 사람이 워크스페이스 B 에서 처음 세션을 열면 — A 에서 심은 기록으로 건너뛰지 않고 B 홈에 심는다", async () => {
  const { withTenant } = await import("../org/tenant-context.js");
  const home = path.join(process.env.LIVELY_MEMBER_HOME_BASE!, "box_u-k11");
  resetLog();
  const a = okDeps();
  await withTenant({ id: "t-a", slug: "ws-a" }, () => ensureMemberKitSeeded(user("u-k11") as never, "box_u-k11", a.deps));
  assert.equal(a.minted.length, 1, "A 첫 시딩");
  // B 의 홈은 물리적으로 다른 자리라 비어 있다 — 이 테스트에선 같은 경로이므로 마커를 지워 흉내 낸다.
  fs.rmSync(path.join(home, ".lively"), { recursive: true, force: true });
  resetLog();
  const b = okDeps();
  await withTenant({ id: "t-b", slug: "ws-b" }, () => ensureMemberKitSeeded(user("u-k11") as never, "box_u-k11", b.deps));
  assert.ok(calls().length > 0, "B 에서 마커조차 안 봤다 — A 의 «이미 심었다» 기록을 B 에 그대로 썼다");
  assert.equal(b.minted.length, 1, "B 홈에도 토큰을 심어야 한다");
  assert.ok(fs.existsSync(path.join(home, ".lively", ".kit-seeded-v3")), "B 마커");
  // 같은 워크스페이스 안에서는 여전히 프로세스 내 1회다(무회귀).
  resetLog();
  const b2 = okDeps();
  await withTenant({ id: "t-b", slug: "ws-b" }, () => ensureMemberKitSeeded(user("u-k11") as never, "box_u-k11", b2.deps));
  assert.equal(calls().length, 0, "같은 워크스페이스 두 번째는 exec 0회");
  assert.equal(b2.minted.length, 0);
});

// ── #6707 — 고객 기기의 게스트. 연결을 끊으면 심어 둔 토큰을 서버가 회수한다 ──
await t("[K12] ★ 마커가 있어도 심어 둔 토큰이 거절되면 새 토큰으로 다시 심는다 · 통하면 건드리지 않는다", async () => {
  const home = path.join(process.env.LIVELY_MEMBER_HOME_BASE!, "box_u-k12"), file = path.join(home, ".lively", "token");
  fs.mkdirSync(path.join(home, ".lively"), { recursive: true });
  fs.writeFileSync(path.join(home, ".lively", ".kit-seeded-v3"), "ok"); fs.writeFileSync(file, "tok-old");
  const asked: string[] = [], live = okDeps();
  await ensureMemberKitSeeded(user("u-k12") as never, "box_u-k12", { ...live.deps, alive: async (tk) => { asked.push(tk); return true; } });
  assert.deepEqual(asked, ["tok-old"]); assert.equal(live.minted.length, 0); assert.equal(fs.readFileSync(file, "utf8"), "tok-old");
  const { withTenant } = await import("../org/tenant-context.js"), dead = okDeps();   // 다른 워크스페이스로 물어 «이미 심었다» 는 기억을 비켜 간다
  await withTenant({ id: "t-k12", slug: "ws-k12" }, () => ensureMemberKitSeeded(user("u-k12") as never, "box_u-k12", { ...dead.deps, alive: async () => false }));
  assert.equal(dead.minted.length, 1); assert.equal(fs.readFileSync(file, "utf8"), dead.minted[0]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, ".claude", "settings.json"), "utf8")).token, dead.minted[0], "설정도 새 토큰으로 다시 만든다");
});

await t("[K13] 대화별 실행은 실행 계정에 설치된 파일을 확인한다. 구판의 훅 캐시로 통과할 수 없다", async () => {
  const { sessionKitReady } = await import("./member-kit-seed.js");
  const { createHash } = await import("node:crypto");
  const home = path.join(tmp, "user-kit"), kit = path.join(home, ".lively");
  for (const dir of ["lib", "hooks"]) fs.mkdirSync(path.join(kit, dir), { recursive:true });
  const runner = path.join(kit, "hooks/run-custom.mjs");
  fs.writeFileSync(runner, "old");
  const file = path.join(kit, "lib/session-kit.json");
  let harness = "claude";
  const source = path.join(home,"actual-profile");
  fs.mkdirSync(source);
  const request = () => ({ harness, source, scope:{requiredEvents:[], profileEvents:["PreToolUse"]} });
  const check = async (expected: boolean) => {
    assert.equal(await sessionKitReady(home, null, request()), expected);
    assert.equal(await sessionKitReady(home, { osUser:"box_u-k13", sessionId:"box-u-k13-4b6ca04d" }, request()), expected);
  };
  process.env.LIVELY_SESSION_EXEC = `${process.execPath} ${sessionRelay}`;
  resetLog(); resetSessionLog();
  try {
    await check(false);
    fs.writeFileSync(path.join(kit, "hooks-config.json"), JSON.stringify({ hooks: ["prior"] }));
    await check(false);
    fs.writeFileSync(file, "bad json");
    await check(false);
    const files: Record<string,string> = {};
    for (const f of ["hooks/run-custom.mjs","hooks/work-flag.mjs","hooks/sync-harness-assets.mjs","lib/session-mcp.mjs",
        "lib/lively-mcp-gateway.mjs","lib/lively-mcp-local.mjs"]) {
      fs.writeFileSync(path.join(kit, f), "installed-" + f);
      files[f] = createHash("sha256").update("installed-" + f).digest("hex");
    }
    fs.writeFileSync(file, JSON.stringify({ version:1, files }));
    await check(false);
    const events = ["SessionStart","SessionEnd","PreToolUse"];
    const claude = Object.fromEntries(events.map(event => [event, [
      { hooks:[{ type:"command",command:'"node" "$HOME/.lively/hooks/run-custom.mjs" ' + event }] }
    ]]));
    const codex = Object.fromEntries(events.map(event => [event, [
      "[[hooks."+event+"]]", "[[hooks."+event+".hooks]]", 'type = "command"',
      "command = " + JSON.stringify('env LIVELY_HARNESS=codex "node" "' + runner + '" ' + event), 'timeout = 10'
    ].join("\n")]));
    fs.writeFileSync(file, JSON.stringify({ version:2, files, runners:{claude, codex} }));
    await check(false); // 설치했지만 아직 이 프로필에 연결하지 않았다.
    const settings = path.join(source,"settings.json");
    const writeClaude = (hooks: unknown, disabled=false) => fs.writeFileSync(settings, JSON.stringify({ hooks, disableAllHooks:disabled }));
    writeClaude(claude,true);
    await check(false);
    writeClaude({...claude,PreToolUse:[]});
    await check(false);
    writeClaude(claude);
    fs.writeFileSync(settings, fs.readFileSync(settings,"utf8").replaceAll("run-custom.mjs","old-custom.mjs"));
    await check(false);
    writeClaude(claude);
    await check(true);
    harness = "codex";
    await check(false);
    const config = path.join(source,"config.toml");
    const toml = Object.values(codex).join("\n\n")+"\n";
    fs.writeFileSync(config, toml.replaceAll("run-custom.mjs","old-custom.mjs"));
    await check(false);
    fs.writeFileSync(config, "[features]\nhooks = false\n"+toml);
    await check(false);
    fs.writeFileSync(config, toml.replace(codex.PreToolUse, ""));
    await check(false);
    fs.writeFileSync(config, toml);
    await check(true);
    for (const f of Object.keys(files)) {
      fs.writeFileSync(path.join(kit,f), "old");
      await check(false);
      fs.writeFileSync(path.join(kit,f), "installed-" + f);
    }
    assert.equal(calls().length, 0);
    assert.ok(sessionCalls().length >= 10 && sessionCalls().every(c => c.osUser === "box-u-k13-4b6ca04d"));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(kit, "hooks-config.json"), "utf8")), { hooks:["prior"] });
  } finally {
    delete process.env.LIVELY_SESSION_EXEC;
  }
});

installTenantSlugResolver(() => null);
delete process.env.LIVELY_MEMBER_EXEC;
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`member-kit-seed: ${pass} passed`);
