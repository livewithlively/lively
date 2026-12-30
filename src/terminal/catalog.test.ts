import { strict as assert } from "node:assert";
import test from "node:test";
import { readFileSync, mkdtempSync, writeFileSync, chmodSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { AUTOMATION_DEFAULTS, HARNESSES, flagAccepts, knowsModel, harnessSettingsArgv, harnessThemeArgv, harnessThemeEnvArgs, paneLaunchArgv, installTenantSlugResolver, roots, sharedRoot, REGISTRY_PRIMARY_SLUG, harnessLaunchArgv, launchProbeLines, harnessStateEnvArgs, CODEX_SQLITE_HOME_IN_CONTAINER } from "./catalog.js";
import { newestModel, splitModel } from "../node/model-line.js";

//  2026-12-30 에 각 도구가 «지금 쓸 수 있다» 고 답한 목록이다(codex 0.180.0 · antigravity 1.6.6 · grok 1.0.60 · opencode 1.19.0).
const LISTED: Record<string, string[]> = {
  codex: ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-luna"],
  antigravity: ["gemini-helium-high", "gemini-helium-xhigh", "gemini-helium-medium", "gemini-helium-low", "gemini-4-hydrogen-high", "gemini-4-hydrogen-xhigh", "gemini-4-hydrogen-medium", "gemini-4-hydrogen-low"],
  grok: ["grok-4.6", "grok-4.5"],
  opencode: ["big-pickle", "cat-jam-free", "deepseek-v4.1-flash-free", "mimo-v2.6-flash-free", "muse-spark-1.3-contributor-free", "nemotron-3-ultra-free", "nemotron-3.5-lightning-free", "nemotron-3.5-super-vl-free"].map((m) => `opencode/${m}`),
};
const modelsOf = (key: string): string[] => HARNESSES.find((h) => h.key === key)!.flags.find((f) => f.name === "--model")!.choices!.filter(Boolean);

//  #6830 — 적어 둔 버전은 번번이 뒤처졌다(6.1 · 6.2 를 그때마다 손으로 넣었다). 회사가 없앤 이름이 무인 작업의 기본값이던 동안에는 그 작업이 모두 실패했다.
test("★ 모델을 버전에 묶지 않는다 — 카탈로그와 무인 기본값에 버전이 든 이름이 없다", () => {
  let seen = 0;
  for (const h of HARNESSES) {
    const model = h.flags.find((f) => f.name === "--model");
    for (const name of [...(model?.choices ?? []), model?.default ?? "", ...Object.keys(h.effortsByModel ?? {}), AUTOMATION_DEFAULTS[h.key]?.model ?? ""]) {
      assert.deepEqual(splitModel(name).version, [], `${h.key} 의 ${name}`); if (name) seen++;
    }
  }
  assert.ok(seen > 20, "검사가 헛돈다");
});

test("★ 적어 둔 계열마다 지금 쓸 수 있는 모델이 있다 — 버전은 거기서 고른다", () => {
  for (const [key, listed] of Object.entries(LISTED)) for (const name of [...modelsOf(key), ...(AUTOMATION_DEFAULTS[key] ? [AUTOMATION_DEFAULTS[key]!.model] : [])]) assert.ok(listed.includes(newestModel(name, listed)), `${key} 의 ${name}`);
  const now = (key: string, name: string): string => newestModel(name, LISTED[key]!);
  assert.deepEqual(modelsOf("codex").map((m) => now("codex", m)), ["gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"]);
  assert.equal(now("antigravity", "gemini-hydrogen-high"), "gemini-4-hydrogen-high");
  assert.equal(now("grok", "grok"), "grok-4.6");
});

test("Codex 는 계열마다 다른 추론강도를 보존하고, 모델과 강도를 한 줄로 바꾼다", () => {
  const c = HARNESSES.find((h) => h.key === "codex")!, five = ["low", "medium", "high", "xhigh", "max"];
  assert.deepEqual(c.effortsByModel, { "gpt-sol": [...five, "ultra"], "gpt-terra": [...five, "ultra"], "gpt-luna": five });
  assert.deepEqual(Object.keys(c.effortsByModel!), modelsOf("codex"), "모든 모델이 강도 목록을 갖는다 — 없으면 화면이 강도 칸을 못 좁힌다");
  assert.equal(c.runtimeCmd?.both?.("gpt-6.2-sol", "ultra"), "/model gpt-6.2-sol --reasoning=ultra");
});

test("★ 받는 모델 — 버전만 다른 이름은 받고, 처음 보는 이름과 다른 회사의 이름은 받지 않는다", () => {
  const knows = (key: string, name: string, listed?: string[]): boolean => knowsModel(HARNESSES.find((h) => h.key === key)!, name, listed);
  for (const [key, names] of Object.entries({ codex: ["gpt-sol", "gpt-6.2-sol", "gpt-5.6-sol", "gpt-9-luna"], antigravity: ["gemini-4-hydrogen-high"], grok: ["grok-4.6"], opencode: ["opencode/muse-spark-1.3-contributor-free"], claude: ["opus"] }))
    for (const n of names) { assert.ok(knows(key, n), `${key} ${n}`); assert.ok(flagAccepts(key, "--model", n), `${key} ${n}`); }
  for (const [key, names] of Object.entries({ codex: ["opus", "gpt-6.3-astra", "gpt-6.2-sol ", "gpt", "sol", "constructor", "__proto__", "toString"], antigravity: ["gemini-3.8-flash-high"], grok: ["grok-4-fast"], claude: ["claude-opus-5-5", "gpt-6.2-sol", "opus-5"] }))
    for (const n of [...names, ""]) { assert.ok(!flagAccepts(key, "--model", n), `🔴 ${key} ${n}`); if (n) assert.ok(!knows(key, n), `🔴 ${key} ${n}`); }
  assert.ok(knows("codex", "gpt-6.3-astra", LISTED.codex) && knows("codex", "gpt-7-astra", LISTED.codex), "그 컴퓨터의 목록에 있는 계열이면 받는다");
  assert.ok(!knows("codex", "gpt-7-nova", LISTED.codex));
  assert.ok(!knows("shell", "gpt-sol"), "모델 칸이 없는 하네스");
  assert.ok(flagAccepts("codex", "--effort", "high") && !flagAccepts("codex", "--effort", "bogus") && !flagAccepts("nope", "--model", "opus") && !flagAccepts("codex", "--nope", "x"));
});

test("#5332 Codex 는 떠 있는 세션에서 /model 한 줄로 바꾼다 — 강도는 --reasoning= 로만", () => {
  const c = HARNESSES.find((h) => h.key === "codex")!;
  assert.equal(c.runtimeCmd?.model?.("gpt-6-luna"), "/model gpt-6-luna");
  assert.equal(c.runtimeCmd?.effort?.("xhigh"), "/model --reasoning=xhigh");
  assert.equal(c.runtimeCmd?.both?.("gpt-5.6-terra", "high"), "/model gpt-5.6-terra --reasoning=high");
  //  치워 두기 키는 없다 — Ctrl+C 는 빈 입력칸이면 codex 를 끈다(실측). 키를 붙이면 그 사고가 난다.
  assert.equal(c.runtimeDraftStash, undefined);
});

test("#6276 Codex 터미널은 도구 내역을 접어서 연다 — 새 세션과 이어 열기에 적용한다", () => {
  const c = HARNESSES.find((h) => h.key === "codex")!;
  assert.deepEqual(c.tuiArgv, ["-c", "tui.collapse_turn_details=true", "-c", "tui.copy_on_select=never"]);
  assert.equal(HARNESSES.find((h) => h.key === "claude")!.tuiArgv, undefined);
});

test("#5332 Codex 는 공유 백그라운드 서버 없이 뜬다 — 판이 알 때만 --no-daemon (매니지드 시작 창 실측)", () => {
  const c = HARNESSES.find((h) => h.key === "codex")!;
  assert.deepEqual(c.tuiProbeArgv, ["--no-daemon"]);
  assert.equal(HARNESSES.find((h) => h.key === "claude")!.tuiProbeArgv, undefined);
  //  스크립트에 그대로 적히므로 모양이 다른 값은 버린다(셸 문자가 못 들어온다).
  assert.deepEqual(launchProbeLines(["--no-daemon", "--x'; rm -rf /", "-n", "--A"]).length, 1);
  //  하네스 자신을 띄울 때만 끼운다 — 대역 명령(`sh -c …`)·다른 하네스엔 안 붙는다. 인자 자리(nres = argv[6])는 그대로다.
  const tui = harnessLaunchArgv("codex", ["codex", "--no-alt-screen"], "linux");
  assert.ok(tui[2]!.includes("grep -qF -- '--no-daemon'"));
  assert.deepEqual(tui.slice(3), ["lively-launch", tui[4], tui[5], "codex", "--no-alt-screen"]);
  assert.ok(!harnessLaunchArgv("codex", ["sh", "-c", "exit 0"], "linux")[2]!.includes("--no-daemon"));
  assert.ok(!harnessLaunchArgv("claude", ["claude"], "linux")[2]!.includes("--help"));
  const stop = harnessLaunchArgv("codex", ["codex", "resume", "abc", "--no-alt-screen"], "linux", { stopRule: true, resumeArgc: 2 });
  assert.ok(stop[2]!.includes("quick_sec") && stop[2]!.includes("'--no-daemon'"));
  assert.equal(stop[6], "2");
  assert.deepEqual(harnessLaunchArgv("codex", ["codex"], "win32"), ["codex"]);
});

test("#5332 런처의 판 확인을 실제 셸로 — 아는 판엔 끝에 붙고, 모르는 판(≤0.155)엔 안 붙는다", { skip: process.platform === "win32" }, () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "probe-"));
  try {
    //  가짜 codex — `--help` 에 그 낱말을 넣을지는 환경 변수로, 실행되면 받은 인자를 한 줄로 찍는다.
    writeFileSync(path.join(dir, "codex"), [
      "#!/bin/sh",
      'if [ "$1" = "--help" ]; then [ -n "$HELP_HAS" ] && echo "      --no-daemon  Run without the shared background server"; echo "Usage: codex"; exit 0; fi',
      'echo "ARGS:$*"',
      "exit 0",
    ].join("\n"));
    chmodSync(path.join(dir, "codex"), 0o755);
    const run = (argv: string[], helpHas: boolean): string => {
      const [bin, ...rest] = argv;
      const r = spawnSync(bin!, rest, { encoding: "utf8", env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, HELP_HAS: helpHas ? "1" : "", SHELL: "/bin/sh", ENV: "" } });
      return String(r.stdout || "");
    };
    const plain = ["codex", "resume", "abc", "--no-alt-screen", "--model", "gpt-6-sol"];
    assert.match(run(harnessLaunchArgv("codex", plain, "linux"), true), /^ARGS:resume abc --no-alt-screen --model gpt-6-sol --no-daemon$/m);
    assert.match(run(harnessLaunchArgv("codex", plain, "linux"), false), /^ARGS:resume abc --no-alt-screen --model gpt-6-sol$/m);
    assert.match(run(harnessLaunchArgv("codex", plain, "linux", { stopRule: true, resumeArgc: 2 }), true), /^ARGS:resume abc --no-alt-screen --model gpt-6-sol --no-daemon$/m);
    assert.match(run(harnessLaunchArgv("codex", plain, "linux", { stopRule: true, resumeArgc: 2 }), false), /^ARGS:resume abc --no-alt-screen --model gpt-6-sol$/m);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("코덱스 시작과 이어 열기는 자기 tmux 세션의 마우스를 먼저 켠다", { skip: process.platform === "win32" }, () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "codex-mouse-"));
  try {
    const log = path.join(dir, "order");
    writeFileSync(path.join(dir, "tmux"), '#!/bin/sh\nprintf "tmux:%s\\n" "$*" >> "$ORDER_LOG"\n', { mode: 0o755 });
    for (const bin of ["codex", "claude"]) {
      writeFileSync(path.join(dir, bin), '#!/bin/sh\n[ "$1" = "--help" ] && exit 0\nprintf "harness:%s\\n" "$*" >> "$ORDER_LOG"\n', { mode: 0o755 });
    }
    const run = (harness: string, args: string[], stopRule: boolean, pane: string) => {
      writeFileSync(log, "");
      const [bin, ...rest] = harnessLaunchArgv(harness, [harness, ...args], "linux", { stopRule, resumeArgc: args.length });
      const result = spawnSync(bin!, rest, {
        encoding: "utf8",
        env: { PATH: `${dir}:/usr/bin:/bin`, ORDER_LOG: log, TMUX_PANE: pane },
      });
      assert.equal(result.status, 0, result.stderr);
      return readFileSync(log, "utf8").trim().split("\n");
    };
    const mouse = "tmux:set-option -t %7 mouse on";
    assert.deepEqual(run("codex", [], false, "%7"), [mouse, "harness:"]);
    assert.deepEqual(run("codex", ["resume", "abc"], true, "%7"), [mouse, "harness:resume abc"]);
    assert.deepEqual(run("codex", [], false, ""), ["harness:"]);
    assert.deepEqual(run("claude", [], true, "%7"), ["harness:"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("모든 AI 하네스는 상단 전환에 쓸 제공자와 모델 선택지를 가진다", () => {
  for (const h of HARNESSES.filter((x) => x.key !== "shell")) {
    assert.ok(h.provider?.label, `${h.key}: 제공자 이름 없음`);
    assert.ok(h.flags.some((f) => f.name === "--model"), `${h.key}: 모델 선택지 없음`);
  }
});

// ── ★★ 루트는 상수가 아니라 호출 시점 값이다 ────────────────────────────────
// 종전엔 `export const ROOTS` 라 모듈 로드 때 env 한 번 읽고 끝이었다 — 즉 "프로세스 하나 =
//  워크스페이스 하나" 가정이 상수에 굳어 있었다. 게이트웨이 하나가 여러 워크스페이스를 서비스하면
//  파일 탐색기·세션 생성·디스크 가드가 전부 **첫 로드 시점 테넌트**의 경로를 본다 = 남의 파일이 보인다.

test("★ 템플릿이 없으면 종전과 완전히 같다(OSS 무회귀)", () => {
  const saved = { t: process.env.LIVELY_TENANT_ROOT_TEMPLATE, s: process.env.TERMINAL_ROOT_SHARED };
  delete process.env.LIVELY_TENANT_ROOT_TEMPLATE;
  process.env.TERMINAL_ROOT_SHARED = "/srv/ws";
  installTenantSlugResolver(() => "acme");     // 슬러그가 있어도 템플릿이 없으면 무시한다
  try {
    assert.equal(sharedRoot().base, "/srv/ws");
  } finally {
    installTenantSlugResolver(() => null);
    if (saved.t === undefined) delete process.env.LIVELY_TENANT_ROOT_TEMPLATE; else process.env.LIVELY_TENANT_ROOT_TEMPLATE = saved.t;
    if (saved.s === undefined) delete process.env.TERMINAL_ROOT_SHARED; else process.env.TERMINAL_ROOT_SHARED = saved.s;
  }
});

test("★★ 템플릿 + 컨텍스트가 있으면 테넌트 경로를 준다", () => {
  process.env.LIVELY_TENANT_ROOT_TEMPLATE = "/var/lib/lvly/tenants/{slug}/work";
  installTenantSlugResolver(() => "acme-1a2b");
  try {
    assert.equal(sharedRoot().base, "/var/lib/lvly/tenants/acme-1a2b/work/shared");
    assert.equal(roots().find((r) => r.key === "personal")!.base, "/var/lib/lvly/tenants/acme-1a2b/work/personal");
  } finally {
    installTenantSlugResolver(() => null);
    delete process.env.LIVELY_TENANT_ROOT_TEMPLATE;
  }
});

// ★★★ 같은 프로세스에서 테넌트가 바뀌면 경로도 바뀌어야 한다 — 이게 상수를 없앤 이유 전부다.
test("★★★ 요청마다 다른 테넌트면 다른 경로다(값이 굳지 않는다)", () => {
  process.env.LIVELY_TENANT_ROOT_TEMPLATE = "/t/{slug}";
  let who = "a";
  installTenantSlugResolver(() => who);
  try {
    assert.equal(sharedRoot().base, "/t/a/shared");
    who = "b";
    assert.equal(sharedRoot().base, "/t/b/shared", "값이 굳었다 — 남의 파일을 보게 된다");
  } finally {
    installTenantSlugResolver(() => null);
    delete process.env.LIVELY_TENANT_ROOT_TEMPLATE;
  }
});

// ★ 슬러그는 경로에 들어간다. 형식을 못 믿을 때는 **테넌트 경로를 쓰지 않는다** — 폴백이 아니라
//  무시다. 이상한 슬러그로 경로를 만들면 그게 곧 경로 탈출이다.
test("★ 안전하지 않은 슬러그는 테넌트 경로를 만들지 않는다", () => {
  process.env.LIVELY_TENANT_ROOT_TEMPLATE = "/t/{slug}";
  process.env.TERMINAL_ROOT_SHARED = "/srv/ws";
  try {
    for (const bad of ["../etc", "a/b", "A-UP", "", "a b", ".hidden"]) {
      installTenantSlugResolver(() => bad);
      assert.equal(sharedRoot().base, "/srv/ws", `허용되면 안 됨: ${bad}`);
    }
  } finally {
    installTenantSlugResolver(() => null);
    delete process.env.LIVELY_TENANT_ROOT_TEMPLATE;
    delete process.env.TERMINAL_ROOT_SHARED;
  }
});

// ★ 템플릿에 {slug} 가 없으면 모든 테넌트가 **같은 디렉터리**를 쓴다 — 그건 격리가 0 이다.
test("★ {slug} 없는 템플릿은 무시한다(전 테넌트 공유가 되면 안 된다)", () => {
  process.env.LIVELY_TENANT_ROOT_TEMPLATE = "/var/lib/lvly/work";
  process.env.TERMINAL_ROOT_SHARED = "/srv/ws";
  installTenantSlugResolver(() => "acme");
  try {
    assert.equal(sharedRoot().base, "/srv/ws");
  } finally {
    installTenantSlugResolver(() => null);
    delete process.env.LIVELY_TENANT_ROOT_TEMPLATE;
    delete process.env.TERMINAL_ROOT_SHARED;
  }
});

// ★ registry 의 primary — 요청은 이름 없이 오고(tenant-middleware) 정비 타이머는 이름 «primary» 를 달고 온다(tenant-fanout).
//  둘이 같은 폴더를 봐야 한다(#5082 실측: 정비가 다시 띄운 작업이 ~/lively/workspaces/primary/apps 를 만들려다 실패).
test("★ registry 에선 이름 «primary» 도 종전 경로다 — 다른 워크스페이스는 그대로 제 자리 · registry 가 아니면 종전 그대로", () => {
  const saved = { m: process.env.LIVELY_TENANCY_MODE, t: process.env.LIVELY_TENANT_ROOT_TEMPLATE, s: process.env.TERMINAL_ROOT_SHARED, a: process.env.TERMINAL_ROOT_APPS, i: process.env.LIVELY_APPS_DIR };
  let who: string | null = null;
  installTenantSlugResolver(() => who);
  try {
    process.env.LIVELY_TENANCY_MODE = "registry";
    process.env.TERMINAL_ROOT_SHARED = "/srv/ws";
    process.env.TERMINAL_ROOT_APPS = "/srv/apps";
    process.env.LIVELY_APPS_DIR = "/srv/iso-apps";
    delete process.env.LIVELY_TENANT_ROOT_TEMPLATE;
    const apps = () => roots().find((r) => r.key === "apps")!;
    for (const primary of [null, "primary"]) {
      who = primary;
      assert.equal(sharedRoot().base, "/srv/ws", `primary(${primary}) 의 공유 자리`);
      assert.equal(apps().base, "/srv/apps", `primary(${primary}) 의 앱 폴더`);
      assert.equal(apps().isolatedBase, "/srv/iso-apps", `primary(${primary}) 의 격리 앱 폴더`);
    }
    who = "acme-1a2b";
    assert.equal(sharedRoot().base, path.join(os.homedir(), "lively", "workspaces", "acme-1a2b", "shared"), "다른 워크스페이스는 제 자리");
    assert.equal(apps().isolatedBase, path.join(os.homedir(), "lively", "workspaces", "acme-1a2b", "apps"));
    who = "primary-x";
    assert.equal(sharedRoot().base, path.join(os.homedir(), "lively", "workspaces", "primary-x", "shared"), "이름이 primary 로 시작할 뿐인 워크스페이스는 제 자리");
    //  템플릿을 직접 준 registry 도 같다.
    process.env.LIVELY_TENANT_ROOT_TEMPLATE = "/t/{slug}";
    who = "primary"; assert.equal(sharedRoot().base, "/srv/ws");
    who = "acme-1a2b"; assert.equal(sharedRoot().base, "/t/acme-1a2b/shared");
    //  registry 가 아니면(매니지드 · 고정) 이름 그대로 템플릿 자리 — 종전과 같다.
    delete process.env.LIVELY_TENANCY_MODE;
    who = "primary"; assert.equal(sharedRoot().base, "/t/primary/shared");
  } finally {
    installTenantSlugResolver(() => null);
    for (const [k, v] of [["LIVELY_TENANCY_MODE", saved.m], ["LIVELY_TENANT_ROOT_TEMPLATE", saved.t], ["TERMINAL_ROOT_SHARED", saved.s], ["TERMINAL_ROOT_APPS", saved.a], ["LIVELY_APPS_DIR", saved.i]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});

test("★ catalog 의 primary 이름은 등록부의 것과 같다(번들 경계로 import 하지 못해 따로 적었다)", () => {
  const src = readFileSync(path.join(process.cwd(), "src", "org", "tenancy", "registry.ts"), "utf8");
  assert.match(src, new RegExp(`^export const PRIMARY_SLUG = "${REGISTRY_PRIMARY_SLUG}";`, "m"));
});

test("★ Windows psmux pane 명령은 -- 뒤에서 직접 실행해 공백·따옴표를 셸 명령으로 재해석하지 않는다(#3982)", () => {
  const launch = ["powershell", "-NoExit", "-Command", "Write-Host '대화 창'"];
  assert.deepEqual(paneLaunchArgv(launch, "win32"), ["--", ...launch]);
});

test("pane 명령 구분자는 Windows에만 붙고, 빈 명령에는 붙지 않는다", () => {
  assert.deepEqual(paneLaunchArgv(["sh", "-l"], "linux"), ["sh", "-l"]);
  assert.deepEqual(paneLaunchArgv(["zsh", "-l"], "darwin"), ["zsh", "-l"]);
  assert.deepEqual(paneLaunchArgv([], "win32"), []);
});

test("createSession의 실제 new-session 조립도 pane 실행 경계를 한 관문에서 쓴다", () => {
  const src = readFileSync(new URL("../../src/terminal/sessions.ts", import.meta.url), "utf8");
  //  #6137 — Windows 는 첫 칸을 실행 파일 절대 경로로 푼 argv(paneArgv)를 같은 관문에 넘긴다(win-launch.test ⑫).
  assert.match(src, /args\.push\(\.\.\.paneLaunchArgv\(paneArgv, process\.platform\)\)/);
});

// harnessSettingsArgv — claude 스폰의 --settings(theme+statusLine) 병합 seam. 이 함수가 회귀하면 statusLine 이
//  사람 세션에 새거나(managed 게이트 붕괴) 같은 플래그 2회로 theme·statusLine 이 서로 덮을 수 있다(미검증 동작).
test("harnessSettingsArgv: claude theme-only 는 기존 theme argv 와 동일(무회귀)", () => {
  assert.deepEqual(harnessSettingsArgv("claude", { theme: "dark" }), harnessThemeArgv("claude", "dark"));
});

test("harnessSettingsArgv: 옮겨 온 자동 승인 세션만 «Bypass Permissions» 확인을 건너뛴다 (#6704)", () => {
  assert.deepEqual(harnessSettingsArgv("claude", { accepted: true }), ["--settings", JSON.stringify({ skipDangerousModePermissionPrompt: true })]);
  assert.deepEqual([harnessSettingsArgv("claude", { accepted: false }), harnessSettingsArgv("codex", { accepted: true })], [[], []]);
});

test("harnessSettingsArgv: 그대로 이어 여는 세션은 오래된 대화를 줄일지 묻지 않는다. 다른 값과 함께여도 플래그는 하나다 (#6706)", () => {
  const env = { CLAUDE_CODE_RESUME_THRESHOLD_MINUTES: "100000000" };
  assert.deepEqual(harnessSettingsArgv("claude", { asIs: true }), ["--settings", JSON.stringify({ env })]);
  const all = harnessSettingsArgv("claude", { theme: "dark", accepted: true, blockMemberAiConnectors: true, asIs: true });
  assert.deepEqual([all.length, JSON.parse(all[1])], [2, { theme: "dark", env: { ENABLE_CLAUDEAI_MCP_SERVERS: "false", ...env }, skipDangerousModePermissionPrompt: true }]);
  assert.deepEqual([harnessSettingsArgv("claude", { asIs: false }), harnessSettingsArgv("codex", { asIs: true })], [[], []]);
});

test("harnessSettingsArgv: claude managed-only → statusLine 만 든 단일 --settings", () => {
  const argv = harnessSettingsArgv("claude", { managed: true });
  assert.equal(argv[0], "--settings");
  const s = JSON.parse(argv[1]);
  assert.equal(s.statusLine.type, "command");
  assert.equal("theme" in s, false);
});

test("harnessSettingsArgv: claude theme+managed → 한 --settings 에 두 키(플래그 1회)", () => {
  const argv = harnessSettingsArgv("claude", { theme: "dark", managed: true });
  assert.equal(argv.filter((a) => a === "--settings").length, 1);
  const s = JSON.parse(argv[1]);
  assert.equal(s.theme, "dark");
  assert.equal(s.statusLine.type, "command");
});

test("harnessSettingsArgv: claude 둘 다 없으면 빈 argv", () => {
  assert.deepEqual(harnessSettingsArgv("claude", {}), []);
});

test("harnessSettingsArgv: 사람 세션(managed 아님)엔 statusLine 안 새어나간다", () => {
  const s = JSON.parse(harnessSettingsArgv("claude", { theme: "dark", managed: false })[1]);
  assert.equal("statusLine" in s, false);
});

test("harnessSettingsArgv: 비claude(codex)는 statusLine 무시하고 theme argv 로 위임(무회귀)", () => {
  assert.deepEqual(harnessSettingsArgv("codex", { theme: "dark", managed: true }), harnessThemeArgv("codex", "dark"));
});

// ── #4427(#4213 T6) — 구성원 AI 계정 커넥터를 막은 워크스페이스: claude 는 claude.ai 커넥터를 싣지 않는 env 가 같은 --settings 에 든다. ──
//  H1 claude+block → --settings 하나 · env 값 "false"   H2 theme+managed+block → 한 객체에 셋
//  H3 block 없음(새 인자 부재) → env 키 없음(종전과 같다)   H4 codex+block → env 가 아니라 ChatGPT 앱 끄기 argv(#6302 — 아래 H5~H8)
test("harnessSettingsArgv H1: claude + 막음 → --settings 하나에 env.ENABLE_CLAUDEAI_MCP_SERVERS=\"false\"", () => {
  const argv = harnessSettingsArgv("claude", { blockMemberAiConnectors: true });
  assert.equal(argv.filter((a) => a === "--settings").length, 1);
  assert.deepEqual(JSON.parse(argv[1]).env, { ENABLE_CLAUDEAI_MCP_SERVERS: "false" });
});

test("harnessSettingsArgv H2: claude theme+managed+막음 → 한 --settings 에 theme·statusLine·env 셋(플래그 1회)", () => {
  const argv = harnessSettingsArgv("claude", { theme: "dark", managed: true, blockMemberAiConnectors: true });
  assert.equal(argv.filter((a) => a === "--settings").length, 1);
  const s = JSON.parse(argv[1]);
  assert.equal(s.theme, "dark");
  assert.equal(s.statusLine.type, "command");
  assert.equal(s.env.ENABLE_CLAUDEAI_MCP_SERVERS, "false");
});

test("harnessSettingsArgv H3: 막음 인자가 없거나 false 면 env 키가 없다(종전과 같다)", () => {
  assert.deepEqual(harnessSettingsArgv("claude", {}), []);
  assert.deepEqual(harnessSettingsArgv("claude", { blockMemberAiConnectors: false }), []);
  assert.equal("env" in JSON.parse(harnessSettingsArgv("claude", { theme: "dark", managed: true, blockMemberAiConnectors: false })[1]), false);
});

test("harnessSettingsArgv H4: codex 는 막음이어도 claude 의 --settings·env 를 싣지 않는다(claude 의 플래그다)", () => {
  const argv = harnessSettingsArgv("codex", { theme: "dark", blockMemberAiConnectors: true });
  assert.equal(argv.includes("--settings"), false);
  assert.equal(argv.some((a) => a.includes("ENABLE_CLAUDEAI_MCP_SERVERS")), false);
});

// ── #6302 — 같은 정책이 codex 의 ChatGPT 앱(codex_apps)도 막는다: `-c features.apps=false`(실측 근거는 claude-ai-connectors-off.ts 머리말). ──
//  H5 codex+block → 테마 argv 뒤에 그 한 쌍   H6 테마 없이 막음 → 그 한 쌍만   H7 안 막음 → 종전 테마 argv 그대로
//  H8 끌 값이 없는 하네스(grok 등)는 막음이어도 종전 그대로 — 모르는 `-c` 를 붙여 판을 죽이지 않는다
test("harnessSettingsArgv H5: codex + 막음 → 테마 argv 뒤에 -c features.apps=false", () => {
  assert.deepEqual(harnessSettingsArgv("codex", { theme: "dark", blockMemberAiConnectors: true }),
    [...harnessThemeArgv("codex", "dark"), "-c", "features.apps=false"]);
});

test("harnessSettingsArgv H6: codex + 막음(테마 없음) → -c features.apps=false 한 쌍만", () => {
  assert.deepEqual(harnessSettingsArgv("codex", { blockMemberAiConnectors: true }), ["-c", "features.apps=false"]);
});

test("harnessSettingsArgv H7: codex + 안 막음(없음·false) → 종전 테마 argv 그대로(무회귀)", () => {
  assert.deepEqual(harnessSettingsArgv("codex", { theme: "light" }), harnessThemeArgv("codex", "light"));
  assert.deepEqual(harnessSettingsArgv("codex", { theme: "light", blockMemberAiConnectors: false }), harnessThemeArgv("codex", "light"));
  assert.deepEqual(harnessSettingsArgv("codex", {}), []);
});

test("harnessSettingsArgv H8: 끌 값이 없는 하네스는 막음이어도 종전 테마 argv 그대로", () => {
  for (const k of ["grok", "antigravity", "opencode", "cursor", "shell"]) {
    assert.deepEqual(harnessSettingsArgv(k, { theme: "dark", blockMemberAiConnectors: true }), harnessThemeArgv(k, "dark"), k);
  }
});

// ── #3982 — `--` 직접 실행 경계가 pane의 JSON/공백 인자를 보존한다. Windows도 테마 인자를 잃지 않는다. ──
test("harnessSettingsArgv: win32도 pane argv 테마를 싣되 POSIX statusLine은 제외한다(#3982)", () => {
  assert.deepEqual(harnessSettingsArgv("claude", { theme: "dark", platform: "win32" }), harnessThemeArgv("claude", "dark"));
  const managed = JSON.parse(harnessSettingsArgv("claude", { theme: "dark", managed: true, platform: "win32" })[1]);
  assert.equal(managed.theme, "dark");
  assert.equal("statusLine" in managed, false);
  assert.deepEqual(harnessSettingsArgv("codex", { theme: "dark", platform: "win32" }), harnessThemeArgv("codex", "dark"));
});

test("harnessSettingsArgv: win32 가 아니면 종전 그대로(무회귀)", () => {
  assert.deepEqual(harnessSettingsArgv("claude", { theme: "dark", platform: "darwin" }), harnessThemeArgv("claude", "dark"));
  assert.deepEqual(harnessSettingsArgv("claude", { theme: "dark", platform: "linux" }), harnessThemeArgv("claude", "dark"));
});

test("harnessThemeEnvArgs: win32 에서는 JSON env(opencode)만 빼고 단순 env(codex)는 보존한다", () => {
  assert.ok(harnessThemeEnvArgs("opencode", "dark").length > 0, "다른 표면에선 종전대로 나간다");
  assert.deepEqual(harnessThemeEnvArgs("opencode", "dark", "win32"), []);
  assert.deepEqual(harnessThemeEnvArgs("codex", "light", "win32"), ["-e", "FORCE_COLOR=1"]);
});

// ── #5648 — Codex 의 SQLite 자리는 세션 컨테이너 안(컨테이너마다 따로)으로 ─────────────────────────────
//  매니지드 실측(2026-11-21): 멤버 홈(~/.codex)은 세션 컨테이너마다 9p 로 붙은 **공유** 저장소다. codex 0.157.1 은 거기에
//  WAL SQLite(thread_history_1·logs_2·state_5 …)를 두는데, 다른 샌드박스의 codex 들이 같은 파일을 동시에 쓰면 WAL 공유 메모리
//  (-shm)가 샌드박스를 건너 맞지 않아 파일이 깨진다(quick_check: thread_history_1·logs_2 «malformed»). 그 뒤 이어 열기는
//  «thread/resume failed … database disk image is malformed» 로 죽고, 런처 ②가 새 대화로 떨어진다(사람 눈엔 «내 세션이 아님»).
//  같은 자리에서 CODEX_SQLITE_HOME 만 컨테이너 안 빈 폴더로 주면 rollout 파일로부터 대화를 다시 세워 이어 열기가 된다(실측).
//  엣지 표 — 하네스 × 세션 컨테이너 안인가:
test("harnessStateEnvArgs (#5648): codex 세션 컨테이너 → 컨테이너 안 SQLite 자리 · 그 밖 → 아무것도 안 싣는다", () => {
  const rows: Array<[string, boolean, string[]]> = [
    ["codex", true, ["-e", `CODEX_SQLITE_HOME=${CODEX_SQLITE_HOME_IN_CONTAINER}`]],   // 매니지드 세션 컨테이너 — 공유 홈 밖으로
    ["codex", false, []],        // 셀프호스트·노드 — 로컬 파일시스템이라 SQLite 잠금이 선다 · 종전대로 홈에 둔다(무회귀)
    ["claude", true, []],        // SQLite 를 안 쓴다(대화 = jsonl)
    ["opencode", true, []],      // 이 결함의 범위 밖(종료 규칙도 제외 하네스) — 실측 없이 얹지 않는다
    ["antigravity", true, []],
    ["grok", true, []],
    ["shell", true, []],
    ["", true, []],
  ];
  for (const [h, inside, want] of rows) {
    assert.deepEqual(harnessStateEnvArgs(h, { inSessionContainer: inside }), want, `${h || "(빈 하네스)"} inside=${inside}`);
  }
  //  자리는 **컨테이너마다 따로**인 곳이어야 한다 — 홈·공유 폴더(/home · /work)면 같은 결함이 그대로 남는다.
  assert.match(CODEX_SQLITE_HOME_IN_CONTAINER, /^\/tmp\//);
});

test("harnessStateEnvArgs (#5648): sessions.ts 가 세션 컨테이너 판정(inside)으로 실제로 싣는다(배선)", () => {
  const src = readFileSync(new URL("../../src/terminal/sessions.ts", import.meta.url), "utf8");
  assert.match(src, /args\.push\(\.\.\.harnessStateEnvArgs\(harness\.key, \{ inSessionContainer: inside \}\)\)/,
    "createSession 이 harnessStateEnvArgs 를 inside 로 부르지 않는다 — 새 codex 세션이 여전히 공유 홈의 SQLite 를 쓴다");
});

