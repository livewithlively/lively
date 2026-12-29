// 데스크톱 앱 코어 (#1541 T2) — Electron 없이 도는 층 전부.
//  CLI 탐색 · NDJSON 파싱 · CLI 구동(스텁 spawn) · 진행 리듀서 · IPC argv · 트레이 메뉴 모델.
//  실행: node desktop/main/desktop-core.test.mjs
//
// ⚠ 여기가 앱 로직의 **유일한 검증 지점**이다: Electron 을 띄우는 건 CI 에서 못 하고 사람 손이 필요하다.
//  그래서 Electron API 의존을 main.mjs 한 파일에 가두고, 판단이 있는 코드는 전부 이쪽에 둔다.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readdirSync, readFileSync, existsSync as existsSyncReal, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep, delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import { cliCandidates, locateCli, cliShimName, cliMissingHelp, bootstrapOneLiner, cliLaunchSpec } from "./cli-locate.mjs";
import { bootstrapCommand, bootstrapScriptUrl, bootstrapPreview, bootstrapManualHint, runBootstrap } from "./bootstrap.mjs";
import { createNdjsonParser, runCli, reduceProgress, lastError, cliContractVerdict } from "./cli-runner.mjs";
import { argvFor, RUN_KINDS, IPC, IPC_WEB, cloudUrl, DEFAULT_CLOUD_URL, INTERNAL_KINDS, harnessList, workRootPath } from "./ipc-contract.mjs";
import { s256, deviceLabel, deviceStart, devicePoll, normGateway, fetchProfile } from "./device-login.mjs";
import { detectHarnesses, HARNESS_ORDER, HARNESS_BIN, HARNESS_LABEL } from "./harness-detect.mjs";
import { createHash, randomBytes } from "node:crypto";
import { normalizeGatewayInput, gatewayAdvice, isControlPlane, CONTROL_PLANE_HOSTS } from "./gateway-input.mjs";
import { trayMenuModel, statusLabel } from "./tray-menu.mjs";
import { TRAY_ICON_1X, TRAY_ICON_2X } from "./tray-icon.mjs";
import { shouldCheckForUpdates, updateFailureNote, updateCheckDelayMs, UPDATE_INTERVAL_MS, UPDATE_RETRY_DELAYS_MS, UPDATE_CHECK_JITTER_MS, UPDATE_OPT_OUT_ENV, shouldAutoApplyUpdate, updateReadyNote, AUTO_APPLY_DELAY_MS, downloadProgressNote, PROGRESS_NOTE_MIN_MS, webUpdateState, updateApplyReady, updateStagingNote, updateNotStagedNote, macUpdateHandoffAction, MAC_UPDATE_HANDOFF_MS } from "./update-policy.mjs";
import { STALE_QUERY_PS, parseStaleQuery, pickStaleInstalls, uninstallerPath, uninstallerArgs, staleCleanupPs, staleInstallNote, psQuote, APP_ID, APP_GUID, UNINSTALLER_NAME, KEEP_LOGIN_ARG, uuidV5 } from "./win-stale-install.mjs";
import { createRequire } from "node:module";
import { normalizeBounds, pickBounds, MIN_SIZE, DEFAULT_SIZE, MIN_VISIBLE } from "./window-bounds.mjs";
import { hideWindow, LEAVE_FULLSCREEN_TIMEOUT_MS } from "./window-hide.mjs";
import { LOG_VIEWS, resolveLogPath, tailText } from "./log-view.mjs";
import { manifestRefs, manifestProblems, GITHUB_SAFE } from "../verify-update-manifest.mjs";
import { versionLabel } from "./tray-menu.mjs";
import { NOTIFY, snapshotSessions, diffSessions, bannerFor, planBanners, sessionHash, pickPersonEvents, rememberSeen, personLink, planPersonBanners, SEEN_MAX, phaseEventKind, streamEvent, parseSse, reconnectDelay, stableStream, keepBanner, BANNER_KEEP_MAX, wsLabelOf, digestFor, clickTarget, bannerHome, shouldFollowGateway, enterUrlWith, tenantUrlWith, streamUrl, WEB_WORKSPACE_KEY, READ_WEB_WORKSPACE_JS, WS_NAME_MAX } from "./notify.mjs";
import { createHashNav } from "./web-shell.mjs";
import { computerHandler, computerSenderOk, accountSwitchConfirmSpec, NOT_GATEWAY, COMPUTER_BUSY, SETTINGS_WAIT_MS, openSettingsPlan, computerStateOf, nodeRegistrationParts, harnessWiredFrom, parseSetupTools, parseAutolaunch, setupTargetOf, setupRows, setupConfirmSpec, kitUpdateConfirmSpec, nodeStartConfirmSpec, promptFallback, cliPromptSpec, progressOfCliEvent, progressOfRow, progressOfLog, progressOfError, logTailOf, setupResultOf, doctorReport, kitUpdateReport, updateCheckStatus } from "./computer-bridge.mjs";
import { DESKTOP_ACCOUNT_PURPOSE } from "./device-login.mjs";
import { updateStatusNote } from "./update-policy.mjs";
import { posix as pposix } from "node:path";

let pass = 0;
const t = (n, fn) => { fn(); pass++; console.log(`ok  ${n}`); };
const ta = async (n, fn) => { await fn(); pass++; console.log(`ok  ${n}`); };

// ── A. CLI 탐색 ──────────────────────────────────────────────────────────────
const WENV = { USERPROFILE: "C:\\Users\\yoon", LOCALAPPDATA: "C:\\Users\\yoon\\AppData\\Local" };

t("A1 설치 규약이 정한 자리(~/.lively/bin)가 1순위 — GUI 앱은 PATH 가 빈약하다", () => {
  assert.equal(cliCandidates("darwin", { HOME: "/Users/yoon" })[0], "/Users/yoon/.lively/bin/lively");
  assert.equal(cliCandidates("win32", WENV)[0], "C:\\Users\\yoon\\.lively\\bin\\lively.cmd");
});

t("A2 윈도우 심 이름은 .cmd, 경로 구분자도 진짜 Windows 것", () => {
  assert.equal(cliShimName("win32"), "lively.cmd");
  assert.equal(cliShimName("darwin"), "lively");
  for (const p of cliCandidates("win32", WENV)) {
    assert.ok(!p.includes("/"), `POSIX 구분자가 섞였다: ${p}`);
    assert.ok(p.endsWith("lively.cmd"), p);
  }
});

t("A3 LIVELY_CLI 가 있으면 그것만 본다(개발·테스트의 지목을 폴백이 덮지 않게)", () => {
  assert.deepEqual(cliCandidates("darwin", { HOME: "/Users/yoon", LIVELY_CLI: "/tmp/build/lively" }), ["/tmp/build/lively"]);
});

t("A4 LIVELY_HOME 을 홈으로 존중(샌드박스 계약)", () => {
  assert.equal(cliCandidates("darwin", { HOME: "/Users/yoon", LIVELY_HOME: "/tmp/box" })[0], "/tmp/box/.lively/bin/lively");
});

t("A5 env 가 비어도 throw 하지 않고 목록을 낸다", () => {
  for (const plat of ["darwin", "linux", "win32"]) {
    const c = cliCandidates(plat, {});
    assert.ok(Array.isArray(c), plat);
    assert.ok(c.every((p) => typeof p === "string" && p.length), `빈 항목: ${plat}`);
  }
});

t("A6 locateCli 는 존재하는 첫 후보 — 없으면 null(추측한 경로를 반환하지 않는다)", () => {
  const env = { HOME: "/Users/yoon" };
  assert.equal(locateCli((p) => p === "/usr/local/bin/lively", "darwin", env), "/usr/local/bin/lively");
  // 1순위가 있으면 그게 이긴다
  assert.equal(locateCli(() => true, "darwin", env), "/Users/yoon/.lively/bin/lively");
  assert.equal(locateCli(() => false, "darwin", env), null);
});

t("A7 CLI 부재 안내는 **다음 행동**을 준다(플랫폼별 부트스트랩 한 줄)", () => {
  assert.equal(bootstrapOneLiner("https://dev.lvly.io", "darwin"), "curl -fsSL https://dev.lvly.io/cli | sh");
  assert.equal(bootstrapOneLiner("https://dev.lvly.io/", "win32"), "irm https://dev.lvly.io/cli.ps1 | iex");
  assert.match(cliMissingHelp("https://dev.lvly.io", "darwin"), /curl -fsSL https:\/\/dev\.lvly\.io\/cli \| sh/);
  // 주소를 모르면 명령을 지어내지 않는다 — 주소부터 물어야 한다고 말한다.
  assert.equal(bootstrapOneLiner("", "darwin"), null);
  assert.ok(!/curl|irm/.test(cliMissingHelp("", "darwin")));
});

t("A8 ★ 부트스트랩 URL 이 웹 관리화면이 주는 한 줄과 같다(다르면 사람은 404 를 받는다)", () => {
  // 진실원천: 게이트웨이 라우트(src/web.ts `/cli`·`/cli.ps1`)와 그걸 복붙시키는 화면(web/admin-install.ts).
  //  앱이 그와 다른 주소를 안내하면 아무도 그 사실을 모른 채 설치가 막힌다.
  //  ⚠ 화면 쪽은 **소스(web/*.ts)를 읽는다** — 종전엔 컴파일 산출물(public/app/admin-install.js)을 읽었는데,
  //   그건 그 파일이 커밋돼 있어서 가능했던 것이다(#2054 로 산출물이 git 밖으로 나가며 깨졌다: 윈도우 잡은
  //   빌드를 안 돌아 파일이 아예 없다). 애초에 검사하려는 '진실원천'은 소스지 산출물이 아니다.
  const repo = fileURLToPath(new URL("../../", import.meta.url));
  const web = readFileSync(join(repo, "src", "web.ts"), "utf8");
  assert.match(web, /app\.get\("\/cli",\s*serveBootstrap\("bootstrap\.sh"\)\)/, "게이트웨이 라우트가 바뀌었다");
  assert.match(web, /app\.get\("\/cli\.ps1",\s*serveBootstrap\("bootstrap\.ps1"\)\)/, "게이트웨이 라우트가 바뀌었다");
  const admin = readFileSync(join(repo, "web", "admin-install.ts"), "utf8");
  const gw = "https://gw.example";
  for (const [plat, needle] of [["darwin", `curl -fsSL ${gw}/cli | sh`], ["win32", `irm ${gw}/cli.ps1 | iex`]]) {
    const mine = bootstrapOneLiner(gw, plat);
    assert.equal(mine, needle, plat);
    // 화면 코드가 같은 모양의 템플릿을 쓰는지(경로 조각으로 확인 — 변수명·따옴표는 자유).
    assert.ok(admin.includes(plat === "win32" ? "/cli.ps1 | iex" : "/cli | sh"), `admin-install.js 와 어긋남: ${plat}`);
  }
});

// ── B. NDJSON 파서 ───────────────────────────────────────────────────────────
t("B1 청크가 줄 중간에서 잘려도 이벤트가 유실되지 않는다", () => {
  const got = [];
  const p = createNdjsonParser((e) => got.push(e));
  p.push('{"v":1,"t":"start"');
  p.push(',"cmd":"setup"}\n{"v":1,"t":"st');
  p.push('ep","id":"a","status":"start"}\n');
  assert.deepEqual(got.map((e) => e.t), ["start", "step"]);
  assert.equal(got[0].cmd, "setup");
});

t("B2 이벤트가 아닌 줄(비-JSON·배열·t 없음)은 raw 로 넘어간다 — 조용히 버리지 않는다", () => {
  const got = [], raw = [];
  const p = createNdjsonParser((e) => got.push(e), (l) => raw.push(l));
  for (const l of ["쓰레기\n", "[1,2]\n", '{"no":"type"}\n', '"str"\n']) p.push(l);
  assert.equal(got.length, 0);
  assert.deepEqual(raw, ["쓰레기", "[1,2]", '{"no":"type"}', '"str"']);
});

t("B3 flush 는 개행 없이 끝난 마지막 줄까지 흘린다", () => {
  const got = [];
  const p = createNdjsonParser((e) => got.push(e));
  p.push('{"v":1,"t":"end","ok":true}');
  assert.equal(got.length, 0, "개행 전엔 안 나간다");
  p.flush();
  assert.equal(got.length, 1);
  assert.equal(got[0].t, "end");
});

// ── C. CLI 구동 — 스텁 spawn 으로 부작용 관측 ────────────────────────────────
/** 가짜 자식 프로세스. script(child) 로 원하는 시나리오를 연출한다. */
function stubSpawn(script) {
  const calls = [];
  const spawn = (cli, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stdout.setEncoding = () => {};
    child.stderr = new EventEmitter(); child.stderr.setEncoding = () => {};
    child.stdin = { written: [], write(s) { this.written.push(s); }, end() { this.ended = true; } };
    child.killed = null;
    child.kill = (sig) => { child.killed = sig || "SIGTERM"; };
    calls.push({ cli, args, opts, child });
    setImmediate(() => script(child));
    return child;
  };
  return { spawn, calls };
}
const ev = (o) => JSON.stringify(o) + "\n";

await ta("C1 정상 실행 — 이벤트·result 를 모으고 ok=true", async () => {
  const s = stubSpawn((c) => {
    c.stdout.emit("data", ev({ v: 1, t: "start", cmd: "status" }));
    c.stdout.emit("data", ev({ v: 1, t: "result", data: { cli: "0.1.0" } }));
    c.stdout.emit("data", ev({ v: 1, t: "end", ok: true, code: 0 }));
    c.emit("close", 0, null);
  });
  const r = await runCli({ cli: "/bin/lively", args: ["status", "--json"], spawn: s.spawn });
  assert.equal(r.ok, true);
  assert.deepEqual(r.result, { cli: "0.1.0" });
  assert.equal(r.error, null);
  // --json-events 를 **구동기가** 붙인다(호출자가 잊어도 계약이 지켜진다).
  assert.deepEqual(s.calls[0].args, ["status", "--json", "--json-events"]);
});

await ta("C2 ★ end 를 못 받으면 종료코드 0 이어도 실패다", async () => {
  // CLI 가 중간에 죽으면(크래시·강제종료) 이벤트는 그럴싸하게 몇 개 와 있다. 종료코드만 보면 성공으로 읽힌다.
  const s = stubSpawn((c) => {
    c.stdout.emit("data", ev({ v: 1, t: "start", cmd: "install" }));
    c.stdout.emit("data", ev({ v: 1, t: "step", id: "kit-download", status: "start" }));
    c.emit("close", 0, null);
  });
  const r = await runCli({ cli: "/bin/lively", args: ["install"], spawn: s.spawn });
  assert.equal(r.ok, false);
  assert.match(r.error, /완료 신호/);
});

await ta("C3 실패는 마지막 error notice 문구를 이유로 준다", async () => {
  const s = stubSpawn((c) => {
    c.stdout.emit("data", ev({ v: 1, t: "notice", level: "error", message: "게이트웨이 주소가 없습니다" }));
    c.stdout.emit("data", ev({ v: 1, t: "end", ok: false, code: 1 }));
    c.emit("close", 1, null);
  });
  const r = await runCli({ cli: "/bin/lively", args: ["login"], spawn: s.spawn });
  assert.equal(r.ok, false);
  assert.equal(r.error, "게이트웨이 주소가 없습니다");
});

await ta("C4 강제 종료(signal)는 성공으로 위장하지 않는다", async () => {
  const s = stubSpawn((c) => {
    c.stdout.emit("data", ev({ v: 1, t: "end", ok: true, code: 0 }));   // end 는 왔지만
    c.emit("close", null, "SIGKILL");                                    // 시그널로 끝났다
  });
  const r = await runCli({ cli: "/bin/lively", args: ["install"], spawn: s.spawn });
  assert.equal(r.ok, false);
  assert.match(r.error, /강제 종료/);
});

await ta("C5 prompt 에 답하면 stdin 으로 한 줄이 나간다(같은 id)", async () => {
  const s = stubSpawn((c) => {
    c.stdout.emit("data", ev({ v: 1, t: "prompt", id: "confirm-1", kind: "confirm", label: "계속?" }));
    setTimeout(() => { c.stdout.emit("data", ev({ v: 1, t: "end", ok: true, code: 0 })); c.emit("close", 0, null); }, 20);
  });
  const asked = [];
  const r = await runCli({ cli: "/bin/lively", args: ["login"], spawn: s.spawn, onPrompt: (p) => { asked.push(p); return true; } });
  assert.equal(r.ok, true);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].id, "confirm-1");
  assert.deepEqual(s.calls[0].child.stdin.written.map((l) => JSON.parse(l)), [{ t: "answer", id: "confirm-1", value: true }]);
});

await ta("C6 통지형 prompt(device-code)엔 답하지 않는다 — undefined 를 주면 조용히 넘어간다", async () => {
  const s = stubSpawn((c) => {
    c.stdout.emit("data", ev({ v: 1, t: "prompt", id: "device-code", kind: "device-code", user_code: "AB-12" }));
    setTimeout(() => { c.stdout.emit("data", ev({ v: 1, t: "end", ok: true, code: 0 })); c.emit("close", 0, null); }, 20);
  });
  const r = await runCli({ cli: "/bin/lively", args: ["login"], spawn: s.spawn, onPrompt: () => undefined });
  assert.equal(r.ok, true);
  assert.deepEqual(s.calls[0].child.stdin.written, [], "답할 게 없는 프롬프트에 답하면 CLI 가 오독한다");
});

await ta("C7 stderr 는 버리지 않는다(줄 단위 + 전문 보존)", async () => {
  const s = stubSpawn((c) => {
    c.stderr.emit("data", "✗ 토큰이 거부됐습니다\n두 번째 줄\n");
    c.stdout.emit("data", ev({ v: 1, t: "end", ok: false, code: 1 }));
    c.emit("close", 1, null);
  });
  const lines = [];
  const r = await runCli({ cli: "/bin/lively", args: ["login"], spawn: s.spawn, onStderr: (l) => lines.push(l) });
  assert.deepEqual(lines, ["✗ 토큰이 거부됐습니다", "두 번째 줄"]);
  assert.match(r.stderr, /토큰이 거부/);
});

await ta("C8 spawn 자체가 실패해도(실행파일 없음) throw 하지 않고 이유를 준다", async () => {
  const r = await runCli({ cli: "/nope", args: ["status"], spawn: () => { throw new Error("ENOENT"); } });
  assert.equal(r.ok, false);
  assert.match(r.error, /실행하지 못했습니다/);
});

await ta("C9 취소 손잡이는 stdin 을 닫는다(대기 중 프롬프트를 fail-closed 로 푼다)", async () => {
  let handle = null;
  const s = stubSpawn((c) => {
    c.stdout.emit("data", ev({ v: 1, t: "prompt", id: "confirm-1", kind: "confirm" }));
    setTimeout(() => c.emit("close", 1, null), 30);
  });
  await runCli({ cli: "/bin/lively", args: ["login"], spawn: s.spawn, onHandle: (h) => { handle = h; setTimeout(() => h.cancel(), 10); } });
  assert.ok(handle, "취소 손잡이가 없으면 사용자가 멈출 방법이 없다");
  assert.equal(s.calls[0].child.stdin.ended, true, "stdin 을 안 닫으면 CLI 가 영원히 기다린다");
});

// ── C2. 부트스트랩(새 PC — CLI 자체가 없을 때) ──────────────────────────────
t("H1 플랫폼별 부트스트랩 명령 — 게이트웨이가 서빙하는 그 스크립트를 그대로 실행한다", () => {
  const mac = bootstrapCommand("https://dev.lvly.io", "darwin");
  assert.equal(mac.cmd, "/bin/sh");
  assert.deepEqual(mac.args, ["-c", "curl -fsSL https://dev.lvly.io/cli | sh"]);
  // 윈도우는 그 스크립트를 받아 둔 파일로 돈다 — 받는 주소는 웹·CLI 가 사람에게 주는 한 줄과 같아야 한다.
  assert.equal(bootstrapScriptUrl("https://dev.lvly.io/", "win32"), "https://dev.lvly.io/cli.ps1");
  assert.ok(bootstrapOneLiner("https://dev.lvly.io/", "win32").includes(bootstrapScriptUrl("https://dev.lvly.io/", "win32")), "안내 한 줄과 받는 주소가 갈렸다");
  assert.equal(bootstrapScriptUrl("https://dev.lvly.io", "darwin"), null, "맥·리눅스는 셸이 직접 받는다");
  const win = bootstrapCommand("https://dev.lvly.io/", "win32", "C:\\T\\lively-bootstrap-x\\cli.ps1");
  assert.equal(win.cmd, "powershell.exe");
  assert.ok(win.args.includes("-NoProfile"), "프로필이 출력·PATH 를 오염시킨다");
  assert.deepEqual(win.args.slice(-2), ["-File", "C:\\T\\lively-bootstrap-x\\cli.ps1"]);
  assert.throws(() => bootstrapCommand("https://dev.lvly.io", "win32"), /스크립트/, "받아 둔 파일 없이 명령을 만들었다");
});

t("H1b ★ 윈도우 명령줄에 «내려받아 실행» 한 줄이 없다 — 디펜더가 Commando.A!ml 로 막는다(#4940)", () => {
  const line = bootstrapCommand("https://dev.lvly.io", "win32", "C:\\T\\cli.ps1").args.join(" ");
  assert.ok(!/\biex\b|Invoke-Expression|\birm\b|Invoke-RestMethod|Invoke-WebRequest|-Command\b|-EncodedCommand\b/i.test(line), `명령줄: ${line}`);
  // 로그에 찍는 '지금 실행할 한 줄' 도 실제로 하는 일과 같아야 한다(숨기지 않는다).
  assert.match(bootstrapPreview("https://dev.lvly.io", "win32"), /-File cli\.ps1/);
  assert.ok(bootstrapPreview("https://dev.lvly.io/", "win32").includes(bootstrapScriptUrl("https://dev.lvly.io/", "win32")), "로그에 적은 주소와 실제로 받는 주소가 갈렸다");
  assert.ok(!/\biex\b/.test(bootstrapPreview("https://dev.lvly.io", "win32")), "로그엔 여전히 irm | iex 를 실행한다고 적는다");
  assert.equal(bootstrapPreview("https://dev.lvly.io", "darwin"), bootstrapOneLiner("https://dev.lvly.io", "darwin"));
});

t("H2 ★ 셸 문자열에 주소가 들어간다 — 셸 메타문자는 절대 통과시키지 않는다", () => {
  // 여기가 뚫리면 게이트웨이 주소 입력칸이 곧 임의 명령 실행이다(`sh -c` 문자열 안이니까).
  for (const bad of [
    "https://a.io; rm -rf /", "https://a.io && curl evil", "https://a.io | sh", "https://a.io`id`",
    "https://a.io$(id)", "https://a.io'x'", 'https://a.io"x"', "https://a.io\\x", "http://a.io >out", "ftp://a.io",
    "", "   ",
  ]) {
    assert.throws(() => bootstrapCommand(bad, "darwin"), /형식/, `통과해버림: ${JSON.stringify(bad)}`);
    assert.throws(() => bootstrapScriptUrl(bad, "win32"), /형식/, `윈도우가 받을 주소로 통과해버림: ${JSON.stringify(bad)}`);
  }
});

await ta("H3 출력은 줄 단위로 흘리고, 실패는 실패로 보고한다", async () => {
  const lines = [];
  const s = stubSpawn((c) => {
    c.stdout.emit("data", "  ✓ Node 준비 완료\n  · lively 설치");
    c.stdout.emit("data", " 중…\n");
    c.emit("close", 1, null);
  });
  const r = await runBootstrap({ gatewayUrl: "https://a.io", platform: "darwin", spawn: s.spawn, onLine: (l) => lines.push(l) });
  assert.deepEqual(lines, ["  ✓ Node 준비 완료", "  · lively 설치 중…"], "청크 경계에서 줄이 깨졌다");
  assert.equal(r.ok, false);
  assert.match(r.error, /실패/);
});

await ta("H4 stdio 는 파이프다 — TTY 를 주면 스크립트가 `lively setup` 으로 인계해 흐름이 갈라진다", async () => {
  const s = stubSpawn((c) => c.emit("close", 0, null));
  await runBootstrap({ gatewayUrl: "https://a.io", platform: "darwin", spawn: s.spawn });
  assert.deepEqual(s.calls[0].opts.stdio, ["ignore", "pipe", "pipe"]);
});

// ── C2-w. 윈도우 부트스트랩 — 받아서 파일로 실행(#4940) ──────────────────────
//  관측 장치: 가짜 fetch 의 URL 로그 · 스텁 spawn 의 argv/opts · 띄운 순간의 파일 바이트 · 임시 루트의 남은 항목.
const fakeFetch = (respond) => {
  const urls = [];
  return { urls, fn: async (url) => { urls.push(url); return respond(url); } };
};
const okBody = (body) => ({ ok: true, status: 200, text: async () => body });
const bootRoot = () => mkdtempSync(join(tmpdir(), "lively-boot-test-"));
// 스텁 spawn 이 띄우는 순간 `-File` 파일을 읽어 둔다(끝난 뒤엔 지워져 있어야 하므로 그때만 볼 수 있다).
const winStub = (code = 0) => {
  const seen = {};
  const s = stubSpawn((c) => {
    const args = s.calls[s.calls.length - 1].args;
    seen.file = args[args.indexOf("-File") + 1];
    seen.bytes = existsSyncReal(seen.file) ? readFileSync(seen.file) : null;
    c.stdout.emit("data", "  ✓ lively CLI 준비 완료\n");
    c.emit("close", code, null);
  });
  return { s, seen };
};

await ta("BW1 ★ 윈도우: 받은 스크립트를 BOM·UTF-8 출력으로 파일에 써서 -File 로 띄우고, 끝나면 그 폴더를 지운다", async () => {
  const root = bootRoot();
  try {
    const body = "Write-Host '라이블리 설치'\nWrite-Host \"끝\"\n";
    const f = fakeFetch(() => okBody(body));
    const { s, seen } = winStub(0);
    const env = { LIVELY_HOME: "C:\\sandbox", PATH: "x" };
    const lines = [];
    const r = await runBootstrap({ gatewayUrl: "https://acme.app.lvly.io/", platform: "win32", spawn: s.spawn, fetch: f.fn, tmpDir: root, env, onLine: (l) => lines.push(l) });
    assert.deepEqual(f.urls, ["https://acme.app.lvly.io/cli.ps1"], "받는 주소가 안내 한 줄과 다르다");
    assert.equal(s.calls.length, 1, "PowerShell 을 한 번 띄워야 한다");
    const call = s.calls[0];
    assert.equal(call.cli, "powershell.exe");
    assert.ok(!call.args.some((a) => /\biex\b|\birm\b|-Command\b/i.test(a)), `명령줄에 내려받아 실행 한 줄이 남았다: ${call.args.join(" ")}`);
    assert.equal(call.args[call.args.length - 2], "-File");
    assert.deepEqual(call.opts.stdio, ["ignore", "pipe", "pipe"], "윈도우도 stdio 는 파이프여야 한다");
    assert.equal(call.opts.windowsHide, true);
    assert.equal(call.opts.env, env, "샌드박스 env 를 안 물려줬다");
    // 띄운 순간의 파일 — BOM + (본문 앞) 출력 UTF-8 + 받은 본문 그대로.
    assert.ok(seen.bytes, "띄운 순간 -File 파일이 없었다");
    assert.deepEqual([...seen.bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], "UTF-8 BOM 이 없다 — 5.1 이 ANSI 로 읽어 한글이 깨진다");
    const text = seen.bytes.toString("utf8").slice(1);
    const enc = text.search(/\[Console\]::OutputEncoding\s*=\s*\[System\.Text\.UTF8Encoding\]/);
    assert.ok(enc >= 0 && enc < text.indexOf(body), "본문보다 앞에서 출력을 UTF-8 로 바꾸지 않는다");
    assert.ok(text.endsWith(body), "받은 본문이 바뀌었다");
    assert.ok(seen.file.startsWith(root), "임시 폴더 밖에 썼다");
    // 끝난 뒤 — 임시 루트에 아무것도 안 남는다.
    assert.deepEqual(readdirSync(root), [], "받아 둔 스크립트 폴더가 남았다");
    assert.equal(r.ok, true);
    assert.deepEqual(lines, ["  ✓ lively CLI 준비 완료"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

await ta("BW2 윈도우: 받은 본문이 BOM 으로 시작해도 파일의 BOM 은 하나다", async () => {
  const root = bootRoot();
  try {
    const { s, seen } = winStub(0);
    await runBootstrap({ gatewayUrl: "https://a.io", platform: "win32", spawn: s.spawn, fetch: fakeFetch(() => okBody("\uFEFFWrite-Host 1\n")).fn, tmpDir: root });
    assert.deepEqual([...seen.bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    assert.ok(!seen.bytes.toString("utf8").slice(1).includes("\uFEFF"), "BOM 이 두 번 들어갔다 — 둘째 BOM 은 파서까지 간다");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

await ta("BW3 ★ 윈도우: 스크립트를 못 받으면 띄우지 않는다 — error 를 비워 호출자가 경로별 다음 행동을 말하게", async () => {
  for (const [why, respond, reason] of [
    ["404", () => ({ ok: false, status: 404, text: async () => "Not Found" }), /404/],
    ["네트워크 예외", () => { throw Object.assign(new Error("fetch failed"), { cause: new Error("getaddrinfo ENOTFOUND a.io") }); }, /ENOTFOUND/],
  ]) {
    const root = bootRoot();
    try {
      const s = stubSpawn((c) => c.emit("close", 0, null));
      const lines = [];
      const r = await runBootstrap({ gatewayUrl: "https://a.io", platform: "win32", spawn: s.spawn, fetch: fakeFetch(respond).fn, tmpDir: root, onLine: (l) => lines.push(l) });
      assert.equal(s.calls.length, 0, `${why}: 받지도 못했는데 PowerShell 을 띄웠다`);
      assert.equal(r.ok, false, why);
      assert.equal(r.error, null, `${why}: error 를 채우면 main 이 bootstrapFailNote(다음 행동) 대신 그걸 보인다`);
      assert.equal(lines.length, 1, `${why}: 이유가 로그에 안 남았다`);
      assert.ok(lines[0].includes("https://a.io/cli.ps1") && reason.test(lines[0]), `${why}: 로그 줄에 URL·이유가 없다: ${lines[0]}`);
      assert.deepEqual(readdirSync(root), [], `${why}: 임시 폴더를 만들었다`);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

await ta("BW4 윈도우: 실패로 끝나도·띄우지 못해도 받아 둔 폴더는 지운다", async () => {
  const root = bootRoot();
  try {
    const { s } = winStub(1);
    const r1 = await runBootstrap({ gatewayUrl: "https://a.io", platform: "win32", spawn: s.spawn, fetch: fakeFetch(() => okBody("x")).fn, tmpDir: root });
    assert.equal(r1.ok, false);
    assert.match(r1.error, /실패/);
    assert.deepEqual(readdirSync(root), [], "실패 뒤 폴더가 남았다");
    const throwing = () => { throw new Error("spawn EACCES"); };
    const r2 = await runBootstrap({ gatewayUrl: "https://a.io", platform: "win32", spawn: throwing, fetch: fakeFetch(() => okBody("x")).fn, tmpDir: root });
    assert.equal(r2.ok, false);
    assert.match(r2.error, /실행하지 못했습니다/);
    assert.deepEqual(readdirSync(root), [], "띄우지 못한 뒤 폴더가 남았다");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

await ta("BW5 형식이 틀린 주소는 아무것도 받지 않는다 · 맥은 앱이 따로 받지 않는다", async () => {
  const f = fakeFetch(() => okBody("x"));
  const s = stubSpawn((c) => c.emit("close", 0, null));
  const bad = await runBootstrap({ gatewayUrl: "https://a.io; rm -rf /", platform: "win32", spawn: s.spawn, fetch: f.fn });
  assert.match(bad.error, /형식/);
  await runBootstrap({ gatewayUrl: "https://a.io", platform: "darwin", spawn: s.spawn, fetch: f.fn });
  assert.deepEqual(f.urls, [], "앱이 직접 받았다");
  assert.equal(s.calls.length, 1);
  assert.deepEqual([s.calls[0].cli, s.calls[0].args], ["/bin/sh", ["-c", "curl -fsSL https://a.io/cli | sh"]]);
});

await ta("BW6 윈도우: tmpDir·fetch 를 안 주면 OS 임시 폴더와 전역 fetch 를 쓴다(앱의 실제 호출 꼴)", async () => {
  const realFetch = globalThis.fetch;
  const f = fakeFetch(() => okBody("Write-Host 1\n"));
  globalThis.fetch = f.fn;
  try {
    const { s, seen } = winStub(0);
    const r = await runBootstrap({ gatewayUrl: "https://a.io", platform: "win32", spawn: s.spawn });
    assert.deepEqual(f.urls, ["https://a.io/cli.ps1"], "전역 fetch 를 안 썼다");
    assert.ok(seen.bytes, "띄운 순간 파일이 없었다");
    assert.ok(seen.file.startsWith(join(tmpdir(), "lively-bootstrap-")), `OS 임시 폴더 밖: ${seen.file}`);
    assert.equal(existsSyncReal(seen.file), false, "끝난 뒤 파일이 남았다");
    assert.equal(r.ok, true);
  } finally { globalThis.fetch = realFetch; }
});

await ta("BW7 경계: 200 인데 빈 본문이어도 띄운다 — 성공 판정은 호출자가 'CLI 가 생겼나' 로 한다", async () => {
  const root = bootRoot();
  try {
    const { s, seen } = winStub(0);
    await runBootstrap({ gatewayUrl: "https://a.io", platform: "win32", spawn: s.spawn, fetch: fakeFetch(() => okBody("")).fn, tmpDir: root });
    assert.equal(s.calls.length, 1);
    assert.deepEqual([...seen.bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

await ta("BW8 ★ 윈도우: 임시 폴더에 못 쓰면 던지지 않고 실패로 돌려준다 — 던지면 앱이 «진행 중» 에 멈춘다(main.ensureCli 는 await 만 한다)", async () => {
  const root = bootRoot();
  try {
    const s = stubSpawn((c) => c.emit("close", 0, null));
    let r = null, threw = null;
    try {
      r = await runBootstrap({ gatewayUrl: "https://a.io", platform: "win32", spawn: s.spawn, fetch: fakeFetch(() => okBody("x")).fn, tmpDir: join(root, "없는 폴더", "더 안") });
    } catch (e) { threw = e; }
    assert.equal(threw, null, `던졌다: ${threw?.message}`);
    assert.equal(r.ok, false);
    assert.ok(r.error, "error 가 비면 main 이 주소 안내(bootstrapFailNote)를 보인다 — 주소 문제가 아니다");
    assert.equal(s.calls.length, 0, "스크립트 없이 PowerShell 을 띄웠다");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// BW9 — **실제** Windows PowerShell 로 돌린다(윈도우 러너·윈도우 PC 에서만). BW1 은 바이트만 본다 — «5.1 이 BOM 붙은 UTF-8 을
//  읽는다»·«프렐류드가 파이프 출력을 UTF-8 로 만든다» 는 여기서만 실제로 확인된다. CI 러너는 코드페이지가 1252/437 이라
//  둘 중 하나만 빠져도 한글이 깨져 빨간불이 난다(한국어판 949 에서도 깨지는 것을 실측했다 — bootstrap.mjs psScriptFile).
if (process.platform === "win32") {
  await ta("BW9 ★ 실제 powershell.exe — 받은 한글 스크립트가 앱 로그(UTF-8)에 그대로 나온다", async () => {
    const root = bootRoot();
    try {
      const lines = [];
      const r = await runBootstrap({ gatewayUrl: "https://a.io", platform: "win32", tmpDir: root, timeoutMs: 120_000,
        fetch: fakeFetch(() => okBody('Write-Host "라이블리 설치 확인 한글"\nWrite-Output "둘째 줄"\n')).fn,
        onLine: (l) => lines.push(l.replace(/\r$/, "")) });
      assert.equal(r.ok, true, `종료 ${r.code} · ${r.error} · ${r.output}`);
      assert.ok(lines.includes("라이블리 설치 확인 한글"), `한글이 깨졌다: ${JSON.stringify(lines)}`);
      assert.ok(lines.includes("둘째 줄"), JSON.stringify(lines));
      assert.deepEqual(readdirSync(root), [], "받아 둔 폴더가 남았다");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
} else console.log("skip BW9 실제 PowerShell 실행 — 윈도우에서만 돈다");

t("BW10 윈도우에서 CLI 가 안 생기면 손으로 하는 한 줄을 붙인다 — 안내 문구와 같은 한 줄 · 맥·리눅스는 없음", () => {
  const hint = bootstrapManualHint("https://acme.example.com/", "win32");
  assert.ok(hint && hint.includes(bootstrapOneLiner("https://acme.example.com/", "win32")), `한 줄이 없다: ${hint}`);
  assert.equal(bootstrapManualHint("https://acme.example.com", "darwin"), null);
  assert.equal(bootstrapManualHint("https://acme.example.com", "linux"), null);
  // 배선 — CLI 가 아예 안 생긴 실패에만 붙인다(있는데 옛 버전인 실패엔 그 한 줄이 답이 아니다).
  const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
  const ens = main.slice(main.indexOf("async function ensureCli("), main.indexOf("function bootstrapFailNote("));
  assert.match(ens, /cli \? null : bootstrapManualHint\(src\.url\)/, "CLI 가 안 생긴 실패에 손 설치 한 줄을 안 붙인다");
});

// ── D. 진행 리듀서 ───────────────────────────────────────────────────────────
t("D1 같은 id 의 step 은 줄을 늘리지 않고 갱신한다", () => {
  let s;
  s = reduceProgress(s, { t: "start", cmd: "install" });
  s = reduceProgress(s, { t: "step", id: "kit", label: "키트", status: "start", i: 1, n: 3 });
  s = reduceProgress(s, { t: "step", id: "kit", label: "키트", status: "done", i: 1, n: 3 });
  assert.equal(s.steps.length, 1);
  assert.equal(s.steps[0].status, "done");
  assert.equal(s.i, 1); assert.equal(s.n, 3);
});

t("D2 진행률을 모르면 null — 0% 로 그리면 멈춘 것처럼 보인다", () => {
  const s = reduceProgress(undefined, { t: "step", id: "x", status: "start" });
  assert.equal(s.i, null); assert.equal(s.n, null);
});

t("D3 end 는 done/ok 를 확정하고 남은 프롬프트를 지운다", () => {
  let s = reduceProgress(undefined, { t: "prompt", id: "q", kind: "confirm" });
  assert.ok(s.prompt);
  s = reduceProgress(s, { t: "end", ok: false, code: 1 });
  assert.equal(s.done, true); assert.equal(s.ok, false);
  assert.equal(s.prompt, null, "끝난 뒤에도 프롬프트가 떠 있으면 사용자가 답을 기다린다");
});

t("D4 리듀서는 이전 상태를 변형하지 않는다(렌더러가 스냅샷을 보관한다)", () => {
  const a = reduceProgress(undefined, { t: "step", id: "x", status: "start" });
  const b = reduceProgress(a, { t: "step", id: "y", status: "start" });
  assert.equal(a.steps.length, 1);
  assert.equal(b.steps.length, 2);
});

t("D5 lastError 는 **마지막** error notice", () => {
  assert.equal(lastError([{ t: "notice", level: "error", message: "첫" }, { t: "notice", level: "info", message: "중간" }, { t: "notice", level: "error", message: "끝" }]), "끝");
  assert.equal(lastError([{ t: "notice", level: "info", message: "x" }]), null);
});

// ── E. IPC argv — 렌더러가 argv 를 만들지 못하게 ─────────────────────────────
t("E1 작업 종류별 argv 는 여기서만 만든다", () => {
  assert.deepEqual(argvFor("setup"), ["setup"]);
  assert.deepEqual(argvFor("install"), ["install"]);
  assert.deepEqual(argvFor("node-start"), ["node", "--daemon"]);
  assert.deepEqual(argvFor("node-stop"), ["node", "stop"]);
  assert.deepEqual(argvFor("status"), ["status", "--json"]);
  assert.deepEqual(argvFor("login", { gateway: "https://dev.lvly.io" }), ["login", "--gateway", "https://dev.lvly.io"]);
  assert.deepEqual(argvFor("login", {}), ["login"]);
});

t("E6 하네스 인자(#2255) — 온보딩이 고른 AI 를 실어 보낸다", () => {
  assert.deepEqual(argvFor("install", { harness: "grok" }), ["install", "--harness", "grok"]);
  assert.deepEqual(argvFor("setup", { harness: "codex" }), ["setup", "--harness", "codex"]);
  assert.deepEqual(argvFor("setup", { gateway: "https://dev.lvly.io", harness: "antigravity" }),
    ["setup", "--gateway", "https://dev.lvly.io", "--harness", "antigravity"]);
  assert.deepEqual(argvFor("setup-cloud", { harness: "claude" }), ["setup", "--cloud", "--harness", "claude"]);
  // 값이 없으면 **안 붙인다** — 그때는 CLI 가 게이트웨이에서 온보딩 선택을 직접 읽는다(정본은 CLI 다).
  for (const empty of [{}, { harness: "" }, { harness: "   " }]) assert.deepEqual(argvFor("install", empty), ["install"]);
  assert.deepEqual(argvFor("install", { harness: " GROK " }), ["install", "--harness", "grok"]);
});

t("E7 ★ 하네스는 허용목록만 — 아니면 argv 를 안 만든다", () => {
  // gateway(E2)와 같은 이유다: 이 값도 렌더러가 준다. 자유문자열이면 그게 곧 인자 주입면이다.
  for (const bad of ["claude --gateway http://evil", "--token", "../../x", "claud", "all", "shell", "claude;rm -rf /"]) {
    assert.throws(() => argvFor("install", { harness: bad }), /알 수 없는 AI/, `통과해버림: ${JSON.stringify(bad)}`);
  }
});

ta("E8 ★ 앱의 하네스 목록이 키트의 표와 같다", async () => {
  // 앱은 패키징 경계가 달라 harness-registry.mjs 를 import 하지 못해 **사본**을 든다.
  //  사본이 어긋나면 «웹에선 고를 수 있는데 앱으로 설치하면 거절되는» 상태가 조용히 생긴다.
  const { HARNESS_IDS: appIds } = await import("./ipc-contract.mjs");
  const { HARNESS_IDS: kitIds } = await import("../../kit/hooks/harness-registry.mjs");
  assert.deepEqual([...appIds].sort(), [...kitIds].sort());
});

t("E2 ★ 게이트웨이 주소는 http(s) 만 — 아니면 argv 를 안 만든다", () => {
  // 여기서 안 막으면 렌더러(웹 컨텐츠) 한 방이 임의 인자 주입으로 승격된다.
  //  ⚠ 플래그처럼 생긴 값(`--token`)이 특히 위험하다 — `--gateway --token` 이 되면 다음 인자가 토큰으로 먹힌다.
  for (const bad of ["--token", "-x", "file:///etc/passwd", "javascript:alert(1)", "https://a b", "https://ok --token X", "https://ok\n--token X"]) {
    assert.throws(() => argvFor("login", { gateway: bad }), /형식/, `통과해버림: ${JSON.stringify(bad)}`);
  }
  // 빈 값·공백만 = **미입력**이다(형식 오류가 아니다) → --gateway 없이 저장된 주소를 쓴다.
  for (const empty of ["", "  ", "\t\n"]) assert.deepEqual(argvFor("login", { gateway: empty }), ["login"], JSON.stringify(empty));
});

t("E3 알 수 없는 작업은 거부한다(화이트리스트)", () => {
  assert.throws(() => argvFor("rm-rf", {}), /알 수 없는 작업/);
  for (const k of RUN_KINDS) assert.doesNotThrow(() => argvFor(k, { gateway: "https://x.io" }), k);
});

t("E4 IPC 채널 이름은 유일하다(오타·중복이 조용한 무동작을 만든다)", () => {
  const vals = Object.values(IPC);
  assert.equal(new Set(vals).size, vals.length, "중복 채널");
  assert.ok(vals.every((v) => v.startsWith("lively:")), "네임스페이스 없는 채널");
});

// ── F. 트레이 메뉴 모델 ──────────────────────────────────────────────────────
const ids = (m) => m.filter((x) => x.id).map((x) => x.id);
const find = (m, id) => m.find((x) => x.id === id);
// 이 컴퓨터 설정까지 끝난 사람(회사 서버에 직접 로그인 — 토큰 + 주소). #5965 2026-12-07 «창은 하나» 부터 트레이는 **로그인 여부**를
//  먼저 본다(web-shell.signedInOf) — 주소 없는 토큰은 쓸 수 있는 로그인이 아니라서, 종전 픽스처(주소 없음)는 «로그인 필요» 로 읽힌다.
const SET_UP = { cliFound: true, loggedIn: true, kitInstalled: true, gatewayUrl: "https://gw.example" };
// 계정으로만 로그인한 사람 — 이 컴퓨터엔 아직 아무것도 없다(CLI·토큰·키트).
const ACCOUNT_ONLY = { accountLoggedIn: true, cliFound: false, loggedIn: false, kitInstalled: false };

t("F1 로그인 안 된 사람에겐 «로그인…» 하나 — 설치·노드 제어를 보여주지 않는다", () => {
  const m = trayMenuModel({ cliFound: false });
  assert.ok(ids(m).includes("signin"), "로그인 항목이 없다 — 로그인 안 된 사람이 할 일은 그것 하나다");
  assert.ok(!ids(m).includes("setup"), "로그인 전에 «이 컴퓨터 설정» 을 권한다 — 그 칸은 워크스페이스 화면 안에 있다");
  assert.ok(!ids(m).includes("node-start") && !ids(m).includes("node-stop"));
  assert.ok(!ids(m).includes("settings"), "로그인 전엔 «설치·노드 설정…» 이 열 화면이 없다");
  assert.equal(find(m, "status").label, "로그인 필요");
  assert.equal(find(m, "signin").label, "로그인…");
  assert.equal(find(m, "open").label, "창 열기");
  // CLI 까지 다 깔려 있어도 로그인이 없으면(토큰 없음) 같은 메뉴다 — 로그인이 먼저다.
  const m2 = trayMenuModel({ cliFound: true, kitInstalled: true, gatewayUrl: "https://gw.example", loggedIn: false });
  assert.ok(ids(m2).includes("signin") && !ids(m2).includes("setup") && !ids(m2).includes("node-start"));
});

t("F1b ★ 로그인은 됐는데 이 컴퓨터 설정 전 — «이 컴퓨터 설정…» 을 권하고, «로그인 필요» · «CLI 없음» 이라 말하지 않는다", () => {
  const m = trayMenuModel(ACCOUNT_ONLY);
  assert.equal(find(m, "status").label, "이 컴퓨터 설정 전");
  assert.ok(!ids(m).includes("signin"), "로그인된 사람에게 로그인을 권한다");
  assert.equal(find(m, "setup").label, "이 컴퓨터 설정…");
  assert.ok(!ids(m).includes("node-start") && !ids(m).includes("node-stop"), "설정 전엔 켤 노드가 없다");
  assert.equal(find(m, "open").label, "라이블리 열기");
  // 같은 문(«이 컴퓨터 설정» 칸)을 두 번 그리지 않는다 — «설치·노드 설정…» 은 갖춰진 뒤에만.
  assert.ok(!ids(m).includes("settings"));
  assert.ok(ids(trayMenuModel(SET_UP)).includes("settings"), "갖춰진 사람에게 «설치·노드 설정…» 이 없다");
  assert.ok(!ids(trayMenuModel(SET_UP)).includes("setup"));
  // 작업 중엔 잠근다 — 설치 도중 또 누르면 겹친다.
  assert.equal(find(trayMenuModel({ ...ACCOUNT_ONLY, busy: true }), "setup").enabled, false);
});

t("F2 ★ 노드가 도는 중이면 '시작' 이 아니라 '정지' 가 보인다", () => {
  const on = trayMenuModel({ ...SET_UP, nodeRegistered: true, nodeRunning: true });
  assert.ok(ids(on).includes("node-stop") && !ids(on).includes("node-start"));
  const off = trayMenuModel({ ...SET_UP, nodeRegistered: true, nodeRunning: false });
  assert.ok(ids(off).includes("node-start") && !ids(off).includes("node-stop"));
});

t("F3 자동 시작 체크박스는 등록된 뒤에만 켤 수 있다", () => {
  const m = trayMenuModel({ ...SET_UP, nodeRegistered: false });
  assert.equal(find(m, "node-autostart").enabled, false, "등록 전엔 켤 대상이 없다");
  const m2 = trayMenuModel({ ...SET_UP, nodeRegistered: true, nodeDaemon: true });
  assert.equal(find(m2, "node-autostart").enabled, true);
  assert.equal(find(m2, "node-autostart").checked, true);
});

t("F4 실행 중(busy)이면 상태를 바꾸는 항목을 전부 잠근다", () => {
  const m = trayMenuModel({ ...SET_UP, nodeRegistered: true, nodeRunning: true, busy: true });
  for (const id of ["node-stop", "node-autostart"]) assert.equal(find(m, id).enabled, false, id);
  // 반대로 '창 열기'·'종료' 는 언제나 눌린다 — 잠그면 사용자가 갇힌다.
  assert.notEqual(find(m, "open").enabled, false);
  assert.notEqual(find(m, "quit").enabled, false);
  // 로그인 안 된 사람의 «로그인…» 도 작업 중엔 잠근다(로그인 흐름이 두 번 돌지 않게).
  assert.equal(find(trayMenuModel({ busy: true }), "signin").enabled, false);
});

t("F7 ★ 노드 자동시작과 앱 자동시작은 **다른 축**이다(문구·상태가 안 섞인다)", () => {
  const base = { ...SET_UP, nodeRegistered: true };
  const m = trayMenuModel({ ...base, nodeDaemon: true, appAutoLaunch: false });
  assert.equal(find(m, "node-autostart").checked, true, "노드 데몬은 켜짐");
  assert.equal(find(m, "app-autolaunch").checked, false, "앱 자동시작은 꺼짐 — 두 축이 섞이면 안 된다");
  assert.ok(/노드/.test(find(m, "node-autostart").label) && !/노드/.test(find(m, "app-autolaunch").label), "문구가 축을 구분해야 한다");
});

t("F8 앱 자동시작을 지원 못 하는 플랫폼(null)이면 항목 자체를 안 보여준다", () => {
  // Electron 의 로그인 항목은 Linux 미지원이다. 눌러도 아무 일 없는 체크박스를 보여주면 그건 거짓말이다.
  const m = trayMenuModel({ ...SET_UP, nodeRegistered: true, appAutoLaunch: null });
  assert.equal(find(m, "app-autolaunch"), undefined);
});

t('GQ1 ★ 배선(#6922) — 앱을 끝내는 길은 모두 quitter 를 거치고, 업데이트는 격리 실행의 작업을 켜 둔 채 떠난다', () => {
  const main = readFileSync(fileURLToPath(new URL('./main.mjs', import.meta.url)), 'utf8');
  assert.match(main, /app\.on\("before-quit", \(event\) => \{ if \(!quitter\.before\(\)\) event\.preventDefault\(\); \}\);\s*\n\s*app\.on\("before-quit", \(\) => \{ if \(quitter\.asking\(\)\) return; quitting = true;/, '작업이 도는지 보기 전에 앱을 끝낸다');
  assert.match(main, /powerMonitor\.on\("shutdown", \(\) => quitter\.shutdown\(\)\)/, '컴퓨터를 끄는데 앱이 버틴다');
  assert.match(main, /if \(id === "quit-all"\) \{ quitting = true; return quitter\.stopAll\(\); \}/, '작업까지 멈추는 항목이 이어지지 않았다');
  assert.match(main, /changed: \(s\) => \{[^\n]*quitter\.changed\(\); \}/, '작업이 끝난 것을 듣지 못해 앱이 끝나지 않는다');
  for (const fn of ['showSignIn', 'showApp', 'enterWorkspaceInApp', 'openWorkspace']) assert.match(main, new RegExp(`function ${fn}\\([^\\n]*\\{\\n(?:  if \\(!signedInOf\\(state\\)\\) return [^\\n]*\\n)?  quitter\\.back\\(\\);\\n`), `${fn} 으로 창을 다시 열어도 종료한 앱으로 남는다 — 다음 종료가 도는 작업까지 멈춘다`);
  assert.ok(!/\.on\("show",[^;]*quitter\.back/.test(main), 'show 알림에 맡긴다 — 맥은 화면이 잠겼거나 창이 가려져 있으면 그 알림을 주지 않는다');
  assert.equal(main.match(/!appWin\.isDestroyed\(\)[^;]*!quitter\.staying\(\)\) appWin\.show\(\);/g)?.length, 2, '앱을 종료한 뒤에 늦게 준비된 빈 창이 뜬다');
  const clear = main.slice(main.indexOf('const quitter = createQuitter('), main.indexOf('//  도는 작업이 있으면 이 컴퓨터가 저절로 잠들지 않게 한다.'));
  assert.ok(clear.indexOf('quitting = false;') > 0 && clear.indexOf('quitting = false;') < clear.indexOf('dropAppPage()'), '남아 있는 앱이 끝나는 중이라고 여긴다 — 창을 닫으면 정말 닫히고 알림 통로가 다시 붙지 않는다');
  assert.ok(clear.includes('aiLoginSlot.abort();'), '종료한 뒤 브라우저에서 AI 로그인을 마치면 빈 창이 뜬다');
  assert.match(clear, /app\.dock\?\.hide\(\)[\s\S]*restore:[\s\S]*app\.dock\?\.show\(\)/, '독 아이콘을 치우거나 되돌리지 않는다');
  const ap = main.slice(main.indexOf('async function applyUpdate'), main.indexOf('function scheduleAutoApply'));
  assert.ok(ap.indexOf('guest.handOver()') > 0 && ap.indexOf('guest.handOver()') < ap.indexOf('u.quitAndInstall('), '가상 머신을 넘겨 두지 않고 다시 시작한다');
  assert.equal(ap.match(/quitting = false;[^\n]*void guest\?\.comeBack\(\);/g)?.length, 2, '적용하지 못하고 남은 앱이 켜 둔 가상 머신을 다시 맡지 않는다');
  assert.match(main, /busy: [^\n]*guest\?\.busy\(\) \|\| quitter\.staying\(\)/, '종료를 누르고 남아 있는 앱이 업데이트하며 다시 뜬다');
});

t("F5 앱 종료 문구가 '노드는 계속 실행' 을 말한다(상시성의 주체는 OS 데몬)", () => {
  assert.match(find(trayMenuModel({ ...SET_UP, nodeDaemon: true, nodeRegistered: true }), "quit").label, /노드는 계속 실행/);
  assert.equal(find(trayMenuModel({ cliFound: false }), "quit").label, "앱 종료");
});

t("F6 상태 문구는 가장 급한 것부터(로그인→이 컴퓨터 설정→노드)", () => {
  // ① 로그인 — 가장 먼저. 토큰이 거부됐으면(만료·회수) 그 사실을 말한다.
  assert.equal(statusLabel({ cliFound: true, loggedIn: false }), "로그인 필요");
  assert.equal(statusLabel({ cliFound: true, kitInstalled: true, gatewayUrl: "https://gw.example", loggedIn: false }), "로그인 필요");
  assert.equal(statusLabel({ ...SET_UP, tokenRejected: true }), "로그인 만료 — 다시 로그인 필요");
  // ② 이 컴퓨터 설정 — 로그인된 사람에게만 말한다. CLI 없음 · 키트 없음은 한 문구다(사람이 할 일이 같다: 설정 칸에서 [설정하기]).
  //  종전의 «라이블리 CLI 없음» · «키트 설치 필요» 는 설치 창의 단계 이름이었다 — 그 창이 없어져 사라진 문구다.
  assert.equal(statusLabel(ACCOUNT_ONLY), "이 컴퓨터 설정 전");
  assert.equal(statusLabel({ ...SET_UP, kitInstalled: false }), "이 컴퓨터 설정 전");
  assert.equal(statusLabel({ ...ACCOUNT_ONLY, cliFound: true, kitInstalled: true }), "이 컴퓨터 설정 전", "계정으로 로그인했지만 이 컴퓨터의 연결(토큰)이 없다");
  //  계정 세션은 살아 있는데 이 컴퓨터의 토큰만 거부됐다 — 로그인이 아니라 «연결» 을 다시 해야 한다.
  assert.equal(statusLabel({ ...SET_UP, accountLoggedIn: true, tokenRejected: true }), "이 컴퓨터 연결 만료 — 다시 설정 필요");
  // ③ 노드
  assert.equal(statusLabel({ ...SET_UP, nodeRegistered: true, nodeRunning: true, nodeDaemon: true }), "노드 실행 중 (자동 시작 켜짐)");
  assert.equal(statusLabel({ ...SET_UP, nodeRegistered: true, nodeRunning: true }), "노드 실행 중 (이 세션만)");
  // #2215 — 실행 여부를 **모를 때**(nodeRunning 미측정)는 «정지됨» 이라 말하지 않는다. 종전엔 이 줄이
  //  "노드 정지됨" 을 계약으로 박고 있었고, 그게 곧 화면의 거짓말이었다(실측: 게이트웨이엔 붙어 있는데 «정지됨»).
  assert.equal(statusLabel({ ...SET_UP, nodeRegistered: true }), "노드 상태 확인 중");
  assert.equal(statusLabel({ ...SET_UP, nodeRegistered: true, nodeRunning: false }), "노드 정지됨",
    "0 개라는 확답일 때만 «정지됨»");
  // ★ 프로브가 «없다» 해도 게이트웨이가 «연결됨» 이면 실행 중이다 — 그쪽이 더 강한 증거다.
  assert.equal(statusLabel({ ...SET_UP, nodeRegistered: true, nodeRunning: false, nodeConnected: true }),
    "노드 실행 중 (이 세션만)");
  assert.equal(statusLabel(SET_UP), "노드 미등록");
});

// ── G. 구조 가드 — 검증 가능성이 설계다 ─────────────────────────────────────
// Electron 을 띄우는 검증은 CI 에서 못 한다. 그래서 "Electron 의존은 main.mjs 한 파일에만" 이 곧 계약이고,
//  그게 무너지면 로직이 조용히 검증 사각지대로 흘러든다. 정적으로 못박는다.
t("G1 Electron import 는 main.mjs 에만 있다(나머지는 Electron 없이 검증된다)", () => {
  const dir = fileURLToPath(new URL(".", import.meta.url));
  const offenders = readdirSync(dir)
    .filter((f) => f.endsWith(".mjs") && f !== "main.mjs")
    .filter((f) => /from\s+["']electron["']|require\(["']electron["']\)/.test(readFileSync(join(dir, f), "utf8")));
  assert.deepEqual(offenders, [], `Electron 의존이 샜다 — 이 파일들은 테스트에서 import 조차 못 한다: ${offenders}`);
});

t("G2 preload 의 채널 문자열이 ipc-contract 와 정확히 일치한다", () => {
  // preload 는 sandbox 라 모듈을 import 할 수 없어 문자열을 인라인한다 → 두 곳이 갈라질 수 있다.
  //  갈라지면 렌더러 버튼이 **조용히 아무 일도 안 한다**(에러도 안 난다). 그래서 여기서 맞춘다.
  const src = readFileSync(fileURLToPath(new URL("../preload/preload.cjs", import.meta.url)), "utf8");
  const found = new Set((src.match(/"lively:[a-z-]+"/g) || []).map((s) => s.slice(1, -1)));
  for (const ch of Object.values(IPC)) assert.ok(found.has(ch), `preload 에 없는 채널: ${ch}`);
  for (const ch of found) assert.ok(Object.values(IPC).includes(ch), `contract 에 없는 채널: ${ch}`);
});

t("G3 preload 는 ipcRenderer 를 통째로 노출하지 않는다(임의 채널 호출 차단)", () => {
  const src = readFileSync(fileURLToPath(new URL("../preload/preload.cjs", import.meta.url)), "utf8");
  const bridge = src.slice(src.indexOf("exposeInMainWorld"));
  assert.ok(!/exposeInMainWorld\([^)]*ipcRenderer\s*[,)]/.test(src), "ipcRenderer 자체를 노출했다");
  assert.ok(!/ipcRenderer\s*:/.test(bridge), "브리지에 ipcRenderer 를 실었다");
});

t("G4 창은 렌더러를 신뢰하지 않는다(contextIsolation·sandbox 켜짐 · nodeIntegration 꺼짐)", () => {
  const src = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
  assert.match(src, /contextIsolation:\s*true/);
  assert.match(src, /nodeIntegration:\s*false/);
  assert.match(src, /sandbox:\s*true/);
});

t("G5 ★ 창을 다 닫아도 앱이 죽지 않는다(트레이 상주 — 기본 동작을 덮어야 한다)", () => {
  // Electron 기본은 win/linux 에서 앱 종료다. 안 덮으면 창을 닫는 순간 노드 리모컨이 사라진다.
  const src = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
  assert.match(src, /app\.on\("window-all-closed"/);
  assert.ok(!/window-all-closed[\s\S]{0,120}app\.quit\(\)/.test(src), "window-all-closed 에서 quit 하면 트레이 상주가 아니다");
});

t("G6 트레이 아이콘 데이터가 진짜 PNG 다(1x·2x, 정사각, 알파 있음)", () => {
  // `new Tray(잘못된 이미지)` 는 던지거나 **빈 아이콘으로 조용히 뜬다** — 후자면 아무도 못 찾는다.
  //  Electron 없이 검증하려고 data URL 의 바이트를 직접 읽는다(재생성기는 desktop/tools-gen-icon.mjs).
  for (const [name, url, want] of [["1x", TRAY_ICON_1X, 22], ["2x", TRAY_ICON_2X, 44]]) {
    assert.match(url, /^data:image\/png;base64,/, name);
    const b = Buffer.from(url.split(",")[1], "base64");
    assert.equal(b.subarray(1, 4).toString("ascii"), "PNG", `${name}: PNG 시그니처 아님`);
    assert.equal(b.readUInt32BE(16), want, `${name}: 너비`);
    assert.equal(b.readUInt32BE(20), want, `${name}: 높이`);
    assert.equal(b[25], 6, `${name}: 알파 없는 컬러타입 — 메뉴바에서 검은 사각형이 된다`);
  }
});

// ── U. 자동 업데이트 정책(#1541 T6) ─────────────────────────────────────────
// 이 판단이 틀리면 증상이 **조용하다** — 개발 중에 릴리스를 두드리거나, 서명 안 된 mac 빌드가 6시간마다
//  같은 오류 팝업을 반복하거나, 꺼 뒀는데 계속 확인한다. 전부 로그를 봐야 아는 부류라 표로 못박는다.
const UOK = { packaged: true, platform: 'win32', hasPublishConfig: true, macSigned: true };

t('U1 정상 조건이면 확인한다', () => {
  assert.deepEqual(shouldCheckForUpdates(UOK), { ok: true, reason: 'ok' });
});

t('U2 개발 실행(electron .)에서는 확인하지 않는다', () => {
  // 로컬 빌드가 남의 릴리스로 덮이려 하면 개발이 통째로 이상해진다.
  assert.equal(shouldCheckForUpdates({ ...UOK, packaged: false }).ok, false);
  assert.equal(shouldCheckForUpdates({ ...UOK, packaged: false }).reason, 'dev-run');
});

t('U3 배포처 설정이 없으면 확인하지 않는다(볼 곳이 없다)', () => {
  assert.equal(shouldCheckForUpdates({ ...UOK, hasPublishConfig: false }).reason, 'no-publish-config');
});

t('U4 ★ mac 미서명은 구조적 불가 — 시도조차 하지 않는다', () => {
  // Squirrel.Mac 은 서명을 요구한다. 시도하면 매번 같은 오류가 나고 사용자는 그걸 6시간마다 본다.
  assert.equal(shouldCheckForUpdates({ ...UOK, platform: 'darwin', macSigned: false }).reason, 'mac-unsigned');
  assert.equal(shouldCheckForUpdates({ ...UOK, platform: 'darwin', macSigned: true }).ok, true);
  // 다른 OS 는 서명과 무관하다.
  assert.equal(shouldCheckForUpdates({ ...UOK, platform: 'win32', macSigned: false }).ok, true);
  assert.equal(shouldCheckForUpdates({ ...UOK, platform: 'linux', macSigned: false }).ok, true);
});

t('U5 순간 실패는 구조적 차단 사유가 아니다 — 다음 예약에서 다시 확인한다', () => {
  assert.deepEqual(shouldCheckForUpdates({ ...UOK, failedBefore: true }), { ok: true, reason: 'ok' });
});

t('U6 opt-out 은 무엇보다 먼저 이긴다 · 0 은 opt-out 이 아니다', () => {
  assert.equal(shouldCheckForUpdates({ ...UOK, optOut: '1' }).reason, 'opt-out');
  assert.equal(shouldCheckForUpdates({ ...UOK, optOut: 'yes' }).reason, 'opt-out');
  assert.equal(shouldCheckForUpdates({ ...UOK, optOut: '0' }).ok, true, '0 을 opt-out 으로 읽으면 끌 수가 없다');
  assert.equal(shouldCheckForUpdates({ ...UOK, optOut: '' }).ok, true);
  assert.equal(UPDATE_OPT_OUT_ENV, 'LIVELY_DESKTOP_NO_UPDATE');
});

t('U7 실패 문구는 원인별로 다르고, 앱을 못 쓰게 됐다고 말하지 않는다', () => {
  assert.match(updateFailureNote(new Error('Could not get code signature')), /서명되지 않/);
  assert.match(updateFailureNote(new Error('getaddrinfo ENOTFOUND github.com')), /네트워크/);
  for (const e of [new Error('Could not get code signature'), new Error('ENOTFOUND')]) {
    assert.ok(!/설치|재설치|중단/.test(updateFailureNote(e)), '자동 업데이트 실패는 치명이 아니다');
  }
  assert.equal(UPDATE_INTERVAL_MS, 5 * 60 * 1000, '정상 확인은 5분마다여야 한다');
});

t('U7b 확인 실패는 5→15→60분으로 백오프하고, 각 예약에 30초 이하 지터를 더한다', () => {
  assert.deepEqual(UPDATE_RETRY_DELAYS_MS, [5 * 60 * 1000, 15 * 60 * 1000, 60 * 60 * 1000]);
  assert.equal(UPDATE_CHECK_JITTER_MS, 30_000);
  assert.equal(updateCheckDelayMs(0, 0), 5 * 60 * 1000, '정상 뒤 다음 확인');
  assert.equal(updateCheckDelayMs(1, 0), 5 * 60 * 1000, '첫 실패 뒤 재시도');
  assert.equal(updateCheckDelayMs(2, 0), 15 * 60 * 1000, '두 번째 연속 실패 뒤 재시도');
  assert.equal(updateCheckDelayMs(3, 0), 60 * 60 * 1000, '세 번째 연속 실패 뒤 재시도');
  assert.equal(updateCheckDelayMs(99, 0), 60 * 60 * 1000, '백오프 상한');
  assert.equal(updateCheckDelayMs(0, 1), 5 * 60 * 1000 + 30_000, '최대 지터');
  assert.equal(updateCheckDelayMs(2, 0.5), 15 * 60 * 1000 + 15_000, '결정적 지터');
});

t('U7c ★ 예약 배선 — setInterval 고정 루프가 아니라 결과 기반 setTimeout이고 실패 영구 래치가 없다', () => {
  const main = readFileSync(fileURLToPath(new URL('./main.mjs', import.meta.url)), 'utf8');
  assert.ok(!/\bupdateFailed\b|failedBefore:/.test(main), '한 번 실패하면 앱 재시작까지 영구 정지하는 래치가 남아 있다');
  assert.ok(!/setInterval\(\(\) => void checkUpdates\(\), UPDATE_INTERVAL_MS\)/.test(main), '고정 간격은 실패 백오프를 표현하지 못한다');
  assert.match(main, /updateCheckDelayMs\(updateCheckFailures, Math\.random\(\)\)/, '확인 결과·지터 기반 다음 간격 계산이 없다');
  assert.match(main, /updateCheckTimer\s*=\s*setTimeout\(/, '다음 확인을 동적 타이머로 예약하지 않는다');
  assert.match(main, /if \(result\?\.downloadPromise\) await result\.downloadPromise/, '설치기 다운로드가 끝나기 전에 다음 5분 타이머를 시작하면 중복 확인이 겹친다');
});

t('U8 빌드 설정 — 배포처·아이콘·무인 설치 계약', () => {
  // electron-builder 설정이 빠지면 **빌드는 성공하는데** 자동 업데이트가 조용히 죽는다(볼 곳이 없어서).
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
  assert.equal(pkg.build.publish?.[0]?.provider, 'github', '배포처가 없으면 electron-updater 는 어디도 안 본다');
  assert.ok(pkg.dependencies?.['electron-updater'], 'electron-updater 는 런타임 의존성이어야 한다(devDep 이면 번들에서 빠진다)');
  assert.equal(pkg.build.icon, 'build/icon.png');
  assert.ok(pkg.scripts.dist.includes('icon'), '아이콘 생성 없이 빌드하면 기본 Electron 아이콘이 나간다');
  assert.equal(pkg.build.mac.hardenedRuntime, true, '공증(notarization)의 전제');
});

t('U9 ★ 설치기 없는 빌드(app-update.yml 부재)는 확인하지 않는다 — 실기기가 잡은 결함', () => {
  // Windows 실기기 실측: `--dir` 빌드에서 electron-updater 가 'Checking for update' 후
  //  ENOENT app-update.yml 로 죽었다. 그 파일이 곧 '이 빌드에 배포처가 박혔다'의 증거다.
  //  상수 true 로 두면 포터블·개발 빌드가 매번 같은 오류를 낸다.
  assert.equal(shouldCheckForUpdates({ ...UOK, hasPublishConfig: false }).ok, false);
  assert.equal(shouldCheckForUpdates({ ...UOK, hasPublishConfig: false }).reason, 'no-publish-config');
  // 배선 확인 — main.mjs 가 상수가 아니라 **파일 존재**로 판정하는가.
  const main = readFileSync(fileURLToPath(new URL('./main.mjs', import.meta.url)), 'utf8');
  const line = main.split('\n').find((l) => l.includes('hasPublishConfig:'));
  assert.ok(line && /existsSync/.test(line), `상수로 되돌아갔다: ${line}`);
  assert.ok(line.includes('app-update.yml'), line);
});

// ── U10~U12. 받은 업데이트의 **적용** — 앱이 스스로 닫고·설치하고·다시 뜬다 (#1541) ──────────────
// 실측(2026-08-18, 사용자 Windows 0.1.320→0.1.324): "두 번 재시작해야 했고, 바로가기가 사라졌다고 나왔고,
//  트레이에서 껐다 켜는 게 불편하다." 셋 다 한 원인 — 종전 안내("앱을 다시 켜면 적용")는 사람과 설치기를
//  경쟁시켰다: 설치기(--updated)는 떠 있는 앱을 묻지 않고 죽이고(app-builder-lib CHECK_APP_RUNNING), 조용한
//  설치(/S)는 --force-run 없이는 앱을 다시 띄우지 않는다. 그래서 적용은 앱이 quitAndInstall(true,true) 로 한다.
t('U10 자동 적용 판정 — 엣지 표(창이 안 보일 때만 · 작업 중/질문 대기 중 금지 · 받은 게 없으면 금지)', () => {
  const R = { ready: true, busy: false, windowVisible: false, promptsPending: 0 };
  assert.equal(shouldAutoApplyUpdate(R), true, '트레이 상주(창 안 보임)·한가함 → 자동 적용');
  assert.equal(shouldAutoApplyUpdate({ ...R, windowVisible: true }), false, '창을 보고 있으면 자동으로 사라지면 안 된다(버튼으로)');
  assert.equal(shouldAutoApplyUpdate({ ...R, busy: true }), false, 'CLI 작업 중엔 재시작하면 작업이 끊긴다');
  assert.equal(shouldAutoApplyUpdate({ ...R, promptsPending: 1 }), false, '사람의 답을 기다리는 질문이 있으면 금지');
  assert.equal(shouldAutoApplyUpdate({ ...R, ready: false }), false, '받아 둔 게 없으면 적용할 게 없다');
  // 새 헬퍼의 빈 입력 — undefined/빈 객체는 "하지 않는다"(안전측)
  assert.equal(shouldAutoApplyUpdate(undefined), false);
  assert.equal(shouldAutoApplyUpdate({}), false);
  // 경계: promptsPending 0 은 허용, 1 부터 금지 · 지연은 '방금 닫은 창을 곧 다시 여는' 경우를 흡수할 만큼
  assert.equal(shouldAutoApplyUpdate({ ...R, promptsPending: 0 }), true);
  assert.ok(AUTO_APPLY_DELAY_MS >= 3000 && AUTO_APPLY_DELAY_MS <= 30_000, `지연이 비상식적: ${AUTO_APPLY_DELAY_MS}`);
  // 문구: 종전의 함정 문구("다시 켜면")를 다시 쓰지 않는다 — 사람이 켜는 순간 설치기와 경쟁한다.
  assert.match(updateReadyNote('0.1.325'), /0\.1\.325/);
  assert.ok(!/다시 켜면/.test(updateReadyNote('0.1.325')), '사람에게 직접 켜라고 하면 종전 경쟁이 재현된다');
  assert.match(updateReadyNote(''), /준비됨/);
});

t('U11 트레이 — 받아 둔 업데이트가 있으면 적용 항목이 **가장 위**에, 작업 중엔 잠긴다', () => {
  const base = { ...SET_UP, nodeRegistered: true, nodeRunning: true };
  const none = trayMenuModel(base);
  assert.ok(!none.some((m) => m.id === 'apply-update'), '받은 게 없으면 항목이 없어야 한다');
  const m = trayMenuModel({ ...base, updateReady: '0.1.325' });
  const i = m.findIndex((x) => x.id === 'apply-update');
  assert.ok(i >= 0, '적용 항목이 없다 — 트레이만 보는 사람에겐 유일한 입구다');
  assert.ok(i < m.findIndex((x) => x.id === 'node-stop' || x.id === 'node-start'), '노드 항목보다 위여야 눈에 띈다');
  assert.match(m[i].label, /0\.1\.325/, '어느 버전인지 적는다');
  assert.notEqual(m[i].enabled, false);
  assert.equal(trayMenuModel({ ...base, updateReady: '0.1.325', busy: true })[i].enabled, false, '작업 중엔 잠근다');
  // 로그인 안 된 사람에게도 가장 위다 — 로그인 창만 띄워 둔 앱도 업데이트는 받는다.
  const out = trayMenuModel({ updateReady: '0.1.325' });
  assert.ok(out.findIndex((x) => x.id === 'apply-update') < out.findIndex((x) => x.id === 'signin'), '로그인 항목보다 위여야 한다');
});

t('U12 ★ 배선 — 적용은 quitAndInstall(조용히+다시 띄우기)이고, "종료하면 설치" OS 알림은 쓰지 않는다', () => {
  const main = readFileSync(fileURLToPath(new URL('./main.mjs', import.meta.url)), 'utf8');
  // isSilent=true, isForceRunAfter=true — 둘 중 하나라도 빠지면 종전 경쟁이 그대로다(설치기가 앱을 안 띄우거나 UI 를 띄운다).
  assert.match(main, /quitAndInstall\(\s*true\s*,\s*true\s*\)/, 'quitAndInstall(true, true) 가 아니다');
  // checkForUpdatesAndNotify 는 "종료하면 설치됩니다" 알림을 띄워 사람을 종전 함정으로 부른다.
  const code = main.split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');   // 주석 제외 — 코드만 본다
  assert.ok(!/checkForUpdatesAndNotify/.test(code), 'checkForUpdatesAndNotify 를 다시 쓰고 있다');
  // 리스너는 한 번만 — 확인할 때마다 on() 을 걸면 누적돼 같은 문구가 n 번 찍힌다.
  const onCount = (main.match(/autoUpdater\.on\("update-downloaded"/g) || []).length;
  assert.equal(onCount, 1, `update-downloaded 리스너 등록이 ${onCount}곳`);
  assert.ok(/updater\s*=\s*autoUpdater/.test(main) && /if \(updater\) return updater/.test(main), '업데이터 인스턴스를 재사용하지 않는다');
  // 창 숨김 → 자동 적용 예약 · 창 표시 → 취소 (사람이 보고 있으면 사라지지 않는다) — 두 창(로그인 창 · 워크스페이스 창) 다
  assert.match(main, /\bwin\.on\("hide",\s*\(\)\s*=>\s*scheduleAutoApply\(\)\)/, '로그인 창을 숨길 때 자동 적용을 예약하지 않는다');
  assert.match(main, /\bwin\.on\("show"/, '로그인 창을 다시 열 때 예약을 취소하지 않는다');
  assert.match(main, /appWin\.on\("hide",\s*\(\)\s*=>\s*scheduleAutoApply\(\)\)/, '워크스페이스 창을 숨길 때 자동 적용을 예약하지 않는다');
  assert.match(main, /appWin\.on\("show", \(\) => \{\s*\n\s*if \(autoApplyTimer\) \{ clearTimeout\(autoApplyTimer\)/, '워크스페이스 창을 다시 열 때 예약을 취소하지 않는다');
  // 적용의 입구 — 트레이 항목과 워크스페이스 화면의 다리(U15) 둘이 같은 applyUpdate 로 간다.
  //  #5965 2026-12-07 «창은 하나»: 설치 창의 [업데이트 적용] 단추(IPC.APPLY_UPDATE · preload applyUpdate)는 그 창과 함께 없앴다 —
  //  로그인 창에는 업데이트 통로가 없다.
  assert.match(main, /if \(id === "apply-update"\) return applyUpdate\(\);/, '트레이의 적용 항목이 applyUpdate 로 안 간다');
  assert.equal(IPC.APPLY_UPDATE, undefined, '로그인 창 계약에 업데이트 적용 채널이 남아 있다');
  const preload = readFileSync(fileURLToPath(new URL('../preload/preload.cjs', import.meta.url)), 'utf8');
  assert.doesNotMatch(preload, /applyUpdate/, '로그인 창 preload 가 업데이트 적용을 노출한다');
});

t('U13 받는 동안의 문구 — 확인이 끝난 뒤 침묵하지 않는다(진행률·양·속도)', () => {
  // 실측: 확인은 1초 만에 끝났고 3분 넘게 100MB 를 받는 중이었는데 화면은 "업데이트를 확인합니다." 그대로였다.
  const n = downloadProgressNote('0.1.326', { percent: 42.7, transferred: 41.9 * 1048576, total: 99.9 * 1048576, bytesPerSecond: 1.2 * 1048576 });
  assert.match(n, /0\.1\.326/); assert.match(n, /42%/); assert.match(n, /41\.9\/99\.9MB/); assert.match(n, /1\.2MB\/s/);
  // 새 헬퍼의 빈 입력 — 필드가 없어도(초기 이벤트) 크래시 없이 '받는 중' 만
  assert.match(downloadProgressNote('0.1.326', undefined), /받는 중/);
  assert.match(downloadProgressNote('', {}), /받는 중/);
  // 경계: percent 는 0~100 으로 자르고 정수로, total 0 이면 양을 적지 않는다
  assert.match(downloadProgressNote('v', { percent: 100.4 }), /100%/);
  assert.match(downloadProgressNote('v', { percent: -3 }), /0%/);
  assert.ok(!/MB\b.*\//.test(downloadProgressNote('v', { percent: 5, transferred: 10, total: 0 })), '총량 0 인데 양을 적었다');
  // 확인 단계의 문구는 '확인 중' 이어야 한다 — 종전 "확인합니다" 는 결과처럼 읽혀 사람이 3분을 기다렸다
  assert.match(updateStatusNote('ok'), /확인 중/);
  assert.ok(!/확인합니다\./.test(updateStatusNote('ok')));
  assert.ok(PROGRESS_NOTE_MIN_MS >= 200 && PROGRESS_NOTE_MIN_MS <= 2000, '스로틀이 비상식적');
  // 배선: 메인이 download-progress·update-available·checking-for-update 를 다 듣는다
  const main = readFileSync(fileURLToPath(new URL('./main.mjs', import.meta.url)), 'utf8');
  for (const ev of ['checking-for-update', 'update-available', 'download-progress']) assert.match(main, new RegExp(`autoUpdater\\.on\\("${ev}"`), `${ev} 리스너가 없다`);
  assert.match(main, /PROGRESS_NOTE_MIN_MS/, '진행률 스로틀이 없다(초당 수십 번 다시 그린다)');
  //  #5965 2026-12-07: 설치 창의 [업데이트 확인] 단추와 그 문구 칸(upd-note)은 창과 함께 없앴다 — 확인은 워크스페이스 화면의
  //   «이 컴퓨터 설정» 이 다리(computer.checkUpdate)로 하고, 답은 문구가 아니라 상태({ status, version })다(CB 절 updateCheckStatus).
  //   종전 단언(렌더러가 IPC 응답 문구로 진행 문구를 덮지 않는다)은 그 단추가 없어져 빈 글을 보며 늘 통과하고 있었다 — 지웠다.
});

// ── U14~U15. 받아 둔 업데이트를 **메인 화면(웹 UI)에서** 알리고 반영한다 (#1838) ────────────────
// 실측(2026-08-20 상민님): "트레이에서 설치 노드 설정 들어가서 업데이트 확인을 눌러야 되는데, 유저가 명시적으로
//  업데이트해야 하는 게 너무 복잡하고 현실성 낮다." — 받기는 이미 자동이었다(켤 때 + 6시간 · autoDownload).
//  빠진 건 **알리는 자리**다: 입구가 트레이·마법사뿐이라 라이블리 화면을 띄워 두고 일하는 사람에겐 신호가 없었고,
//  창이 보이는 동안엔 자동 적용도 하지 않으므로(U10) 업데이트가 그 창이 닫힐 때까지 앉아 있었다.
t('U14 웹에 넘기는 상태 — 세 값뿐이고, 받는 중인 버전을 준비된 것처럼 말하지 않는다', () => {
  assert.deepEqual(webUpdateState({ ready: true, version: ' 0.1.331 ', busy: false }), { ready: true, version: '0.1.331', busy: false });
  // ⚠ 아직 안 받았으면 버전을 비운다 — 화면이 '준비됨' 을 앞서 말하는 유일한 경로를 여기서 막는다.
  assert.deepEqual(webUpdateState({ ready: false, version: '0.1.331', busy: false }), { ready: false, version: '', busy: false });
  assert.deepEqual(webUpdateState({ ready: true, version: null, busy: true }), { ready: true, version: '', busy: true });
  assert.deepEqual(webUpdateState(undefined), { ready: false, version: '', busy: false });
  assert.deepEqual(Object.keys(webUpdateState({ ready: true, version: 'v' })), ['ready', 'version', 'busy'], '웹에 넘기는 값이 늘었다 — 원격 페이지에 주는 면은 최소로');
});

t('U15 ★ 배선 — 웹 창이 상태를 받고(밀기+물어보기) 그 자리에서 적용하며, 두 셸 모두 그 자리를 가진다', () => {
  const main = readFileSync(fileURLToPath(new URL('./main.mjs', import.meta.url)), 'utf8');
  // 채널 셋 — 이름은 계약 한 곳에서만 온다
  assert.equal(IPC_WEB.UPDATE_STATE, 'lively-web:update-state');
  assert.equal(IPC_WEB.UPDATE_APPLY, 'lively-web:update-apply');
  assert.equal(IPC_WEB.UPDATE, 'lively-web:update');
  // 메인: 두 핸들러 모두 **게이트웨이 출처**에서 온 요청만 — 창이 잠깐 남의 사이트를 싣고 있을 수 있다
  const st = main.slice(main.indexOf('ipcMain.handle(IPC_WEB.UPDATE_STATE'), main.indexOf('ipcMain.handle(IPC_WEB.LOGOUT'));
  assert.match(st, /fromGateway\(e\)/, 'UPDATE_STATE 가 출처를 안 본다');
  assert.match(st, /ipcMain\.handle\(IPC_WEB\.UPDATE_APPLY/, 'UPDATE_APPLY 핸들러가 없다');
  assert.match(st, /if \(!fromGateway\(e\)\) return \{ ok: false/, 'UPDATE_APPLY 가 출처를 안 본다');
  assert.match(st, /return applyUpdate\(\)/, '웹의 적용이 트레이와 다른 경로를 탄다 — quitAndInstall 한 자리(U12)로 모아야 한다');
  // 밀기: 상태가 바뀔 때마다(refreshState) 웹 창들에 보내고, **게이트웨이 출처를 실은 창에만** 보낸다
  //  #5965 2026-12-07: 밀기는 publishState 한 자리다(트레이 · 업데이트 · «이 컴퓨터 설정»). 설치 창으로 보내던 IPC.STATE 는 창과 함께 없앴다.
  assert.match(main, /function publishState\(\) \{ renderTray\(\); pushWebUpdate\(\); pushComputerChange\(\); \}/, '상태 밀기가 트레이 · 웹 업데이트 · 이 컴퓨터 설정 중 하나를 빠뜨린다');
  const rs = main.slice(main.indexOf('async function refreshState('), main.indexOf('function publishState()'));
  assert.ok(rs.length > 0 && /\n  publishState\(\);\n/.test(rs), 'refreshState 가 웹에 밀지 않는다');
  assert.equal(IPC.STATE, undefined, '로그인 창 계약에 설치 창의 상태 채널이 남아 있다');
  const sw = main.slice(main.indexOf('function sendWeb'), main.indexOf('function sendWeb') + 900);
  assert.match(sw, /new URL\(u\)\.origin !== origin/, 'sendWeb 이 창의 출처를 안 본다');
  assert.match(main, /webUpdateSent/, '같은 값을 반복해 밀고 있다(30초 폴링마다 재렌더)');
  // preload: 세 다리(get·apply·onChange) + **구독 해제**. 인자를 받는 자리가 없어야 한다(페이지가 정할 값이 없다).
  const web = readFileSync(fileURLToPath(new URL('../preload/web.cjs', import.meta.url)), 'utf8');
  assert.match(web, /get: \(\) => ipcRenderer\.invoke\("lively-web:update-state"\)/);
  assert.match(web, /apply: \(\) => ipcRenderer\.invoke\("lively-web:update-apply"\)/, '적용에 인자가 붙었다');
  assert.match(web, /removeListener\("lively-web:update", h\)/, 'onChange 가 구독 해제를 안 준다 — 리스너가 쌓인다');
  // 웹: 다리의 유무로만 능력을 판정하고, **받아 둔 게 있을 때만** 그린다
  const ui = readFileSync(fileURLToPath(new URL('../../web/desktop-update.ts', import.meta.url)), 'utf8');
  assert.match(ui, /livelyDesktop/, '웹이 데스크톱 다리를 안 본다');
  // 조건이 늘어날 수 있으므로(#2203 의 '나중에 하기') **'받아 둔 게 없으면 접는다' 라는 항만** 본다.
  assert.match(ui, /if \(!cur\.ready(\s*\|\||\))/, '받아 두지 않았는데도 무언가 그린다');
  assert.match(ui, /다시 시작하여 반영하기/, '사람이 누를 문구가 없다');
  assert.ok(!/다시 켜|직접 켜/.test(ui), '사람에게 앱을 켜라고 말하면 종전 경쟁(U10 머리말)이 재현된다');
  // 두 셸 모두 그 자리를 가진다 — v2 가 제품 기본이고(web/lib/state.ts uiMode) 거기선 사이드바 발치,
  //  클래식은 고른 사람에게만 뜨지만 그 셸에도 자리가 있어야 한다.
  const classic = readFileSync(fileURLToPath(new URL('../../web/main.ts', import.meta.url)), 'utf8');
  assert.match(classic, /mountDesktopUpdate\(deskUp, 'bar'\)/, '클래식 셸에 자리가 없다');
  const side = readFileSync(fileURLToPath(new URL('../../web/v2/side.ts', import.meta.url)), 'utf8');
  assert.match(side, /mountDesktopUpdate\(host, 'row'\)/, '새 셸 사이드바에 자리가 없다');
  const html = readFileSync(fileURLToPath(new URL('../../public/index.html', import.meta.url)), 'utf8');
  assert.match(html, /id="desktop-update" hidden/, '클래식 셸의 자리가 문서에 없다(기본은 접힘)');
  assert.match(html, /44-desktop-update\.css/, '스타일이 문서에 안 걸렸다');
});

// ── U16. 배너가 뜨는 순간 = 눌러서 되는 순간 이어야 한다 (#2203) ────────────────────────────────
// 실측(2026-08-27 원준): "다시 시작하여 반영하기를 수십 번 눌렀는데 사라지질 않는다." 릴리스도 게이트웨이도 정상이었다.
//  맥의 업데이트가 **두 단계**인데(① 우리가 zip 을 받는다 → ② 애플 설치기가 그 zip 을 다시 넘겨받는다, 수 분)
//  ①에서 배너를 띄웠다. ② 전에 부른 quitAndInstall 은 MacUpdater 가 조용히 무시한다 — 예외도 오류 이벤트도 없다.
//  재현 시간축: 배너 → 클릭 → **6분 무반응** → ②완료 → 그제서야 앱이 닫히고 설치·재시작.
//  win·linux 에는 ② 단계가 없다(받으면 곧바로 적용 가능) — 그쪽에 이 조건을 걸면 배너가 영영 안 뜬다.
t('U16 적용 가능 판정 — 맥만 설치기 인계를 기다린다', () => {
  const V = '0.1.358';
  // 표 1·2 — 이번 사고의 그 자리. 인계 전/후가 갈려야 한다.
  assert.equal(updateApplyReady({ downloadedVersion: V, platform: 'darwin', squirrelReady: false }), false,
    '맥에서 인계 전인데 준비됨 — 배너가 앞서 뜨고 사람은 죽은 버튼을 누른다(#2203)');
  assert.equal(updateApplyReady({ downloadedVersion: V, platform: 'darwin', squirrelReady: true }), true,
    '인계가 끝났는데 안 뜬다 — 업데이트가 영영 앉아 있는다');
  // 표 3·4·8 — 맥 조건이 다른 플랫폼으로 새면 그쪽 배너가 영영 안 뜬다(그 신호 자체가 없으므로)
  assert.equal(updateApplyReady({ downloadedVersion: V, platform: 'win32', squirrelReady: false }), true,
    'win 에 ② 단계를 요구했다 — 그 신호는 win 에서 오지 않는다');
  assert.equal(updateApplyReady({ downloadedVersion: V, platform: 'linux', squirrelReady: false }), true,
    'linux(AppImage)에 ② 단계를 요구했다');
  assert.equal(updateApplyReady({ downloadedVersion: V, platform: 'win32', squirrelReady: true }), true);
  // 표 5·6·7 — 이번에 새로 도입한 값이 **비었거나 부재**인 경우(인계 신호만으로 준비됨이 되면 안 된다)
  assert.equal(updateApplyReady({ downloadedVersion: null, platform: 'darwin', squirrelReady: true }), false,
    '받아 둔 게 없는데 인계 신호만으로 준비됨이 됐다');
  assert.equal(updateApplyReady({ downloadedVersion: '   ', platform: 'win32', squirrelReady: true }), false,
    '빈 버전 문자열을 받아 둔 것으로 셌다');
  assert.equal(updateApplyReady(undefined), false, '인자 부재에서 터지거나 참이 된다');
  assert.equal(updateApplyReady({}), false);
});

t('U16 문구 — 아직 못 누르는 구간을 "실패" 가 아니라 "아직" 으로 말한다', () => {
  // 실패로 읽히면 사람은 다시 누르거나 앱을 손으로 껐다 켠다 — 그게 U10 머리말에서 이미 고친 함정이다.
  const staging = updateStagingNote('0.1.358');
  assert.match(staging, /0\.1\.358/, '어느 버전을 준비 중인지 안 말한다');
  assert.ok(!/실패|오류|없습니다/.test(staging), '준비 중을 실패로 말한다 — 사람이 손으로 개입하게 만든다');
  const notStaged = updateNotStagedNote('0.1.358');
  assert.match(notStaged, /아직/, "'아직' 이 없으면 사람은 다시 누른다(눌러도 소용없는 구간이다)");
  assert.ok(!/실패|오류/.test(notStaged), '아직을 실패로 말한다');
  // 버전이 없어도 문장이 깨지지 않는다(update-policy 의 다른 문구들과 같은 규약 — 버전 뒤에 조사를 안 붙인다)
  assert.equal(typeof updateStagingNote(null), 'string');
  assert.equal(typeof updateNotStagedNote(undefined), 'string');
});

t('U17 나중에 하기 — 닫는 길이 있고, 닫아도 다음 버전은 다시 뜬다 (#2203)', () => {
  // 실측(원준): "저거에 X버튼 없는 상황도 이해가 안 가네." 종전엔 이 띠를 접는 길이 **재시작뿐**이었다.
  //  지금 재시작할 수 없는 사정(작업 중·회의 중)은 늘 있는데 화면이 그걸 인정하지 않았다.
  const ui = readFileSync(fileURLToPath(new URL('../../web/desktop-update.ts', import.meta.url)), 'utf8');
  assert.match(ui, /class: 'deskup-x'/, '닫기 컨트롤이 없다 — 재시작 말고는 이 띠를 접을 길이 없다');
  // 아이콘 하나만 두는 자리라 **이름**이 반드시 있어야 한다(스크린리더·툴팁 모두 '×' 만 읽으면 뜻이 없다)
  assert.match(ui, /'aria-label': '나중에 하기'/, '닫기 버튼에 이름이 없다');
  // ⚠ 닫기가 자동 업데이트를 영구히 꺼 버리면 보안 픽스까지 막힌다 — **그 버전에 한해서만** 접혀야 한다
  assert.match(ui, /dismissed === dismissKey\(cur\)/, '닫힘 판정이 버전 단위가 아니다 — 다음 버전이 와도 안 뜬다');
  assert.match(ui, /s\.version \|\| 'unknown'/, '버전을 못 받은 판에서 닫기가 동작하지 않는다');
  // 저장이 막힌 환경(프라이빗 창·사이트 데이터 차단)에서 터지면 배너 전체가 안 그려진다
  const dz = ui.slice(ui.indexOf('function readDismissed'), ui.indexOf('export function mountDesktopUpdate'));
  assert.equal((dz.match(/catch/g) || []).length, 2, 'localStorage 읽기·쓰기 양쪽을 감싸지 않았다 — 저장이 막힌 창에서 터진다');
  // 스타일: 아이콘만 있는 컨트롤이라 누를 면적을 글자보다 크게 잡아야 한다
  const css = readFileSync(fileURLToPath(new URL('../../public/styles/44-desktop-update.css', import.meta.url)), 'utf8');
  assert.match(css, /\.deskup-x\s*\{/, '닫기 버튼 스타일이 없다');
  assert.match(css, /\.deskup-x:focus-visible/, '키보드로 왔을 때 어디 있는지 안 보인다');
});

t('U16 ★ 배선 — 인계 신호를 직접 듣고, 아직인 요청에 성공으로 답하지 않는다', () => {
  const main = readFileSync(fileURLToPath(new URL('./main.mjs', import.meta.url)), 'utf8');
  // W1 — 파일을 받은 사실만으로 '준비됨' 을 세우지 않는다(그게 이번 결함의 뿌리다)
  const dl = main.slice(main.indexOf('autoUpdater.on("update-downloaded"'), main.indexOf('function settleUpdateReady'));
  assert.ok(dl.length > 0, 'update-downloaded 핸들러나 승격 함수가 사라졌다');
  assert.ok(!/\bupdateReady\s*=/.test(dl), 'zip 을 받자마자 준비됨으로 세운다 — 맥에서 배너가 앞서 뜬다(#2203)');
  // W2 — 인계 신호를 직접 듣는다. electron-updater 는 이 사실을 밖으로 알려 주지 않는다.
  //  그리고 그 구독은 **맥에서만** 걸어야 한다(다른 OS 에선 native autoUpdater 를 건드릴 이유가 없다).
  assert.match(main, /autoUpdater as nativeAutoUpdater/, 'native autoUpdater 를 안 들여왔다 — 인계 시점을 알 길이 없다');
  const nat = main.indexOf('nativeAutoUpdater.on(');
  assert.ok(nat > 0, '인계 신호를 안 듣는다 — 맥 배너가 영영 안 뜬다');
  assert.match(main.slice(Math.max(0, nat - 400), nat), /platform === "darwin"/, '맥 밖에서도 native autoUpdater 를 건드린다');
  assert.match(main, /squirrelReady = true/, '인계 신호를 듣고도 상태를 안 바꾼다');
  // W3 — 아직인 상태의 적용 요청에 성공으로 답하지 않는다(성공으로 답하면 화면이 '다시 시작하는 중' 으로 굳는다)
  const ap = main.slice(main.indexOf('async function applyUpdate'), main.indexOf('function scheduleAutoApply'));
  assert.ok(ap.length > 0, 'applyUpdate 를 못 찾았다');
  assert.match(ap, /ok: false, error: updateNotStagedNote/, '아직인 요청을 성공으로 답한다 — 버튼이 굳는 그 경로(#2203)');
  // W4 — 재시작이 실제로 안 일어났을 때 '종료해도 된다' 표시를 되돌린다
  //  안 되돌리면 그 뒤 사람이 창을 닫을 때 트레이로 숨는 대신 창이 진짜 닫히고, 창 숨김에 달린 자동 적용까지 사라진다.
  assert.match(ap, /quitting = false/, 'quitting 안전망이 없다 — 실패 뒤 창 닫기가 트레이 상주를 깬다');
  // W5 — 재확인 억제 기준은 '준비됨' 이 아니라 '받았음' 이다(인계를 기다리는 몇 분 사이 확인이 또 돌면 프록시가 겹친다)
  //  #5965: checkUpdates 는 이제 결과({ enabled, failed })를 돌려준다(«이 컴퓨터 설정» 의 [업데이트 확인] 이 쓴다) — 억제의 기준은 그대로 updateDownloaded 다.
  const ck = main.slice(main.indexOf('async function checkUpdates'), main.indexOf('function recordUpdateError'));
  assert.match(ck, /if \(updateDownloaded\) return \{ enabled: true, failed: false \};/, '재확인 억제 기준이 준비됨이다 — 인계 대기 중 확인이 또 돈다');
  assert.ok(ck.indexOf('checkForUpdates()') > 0, 'checkUpdates 본문을 못 찾았다');
  assert.ok(ck.indexOf('if (updateDownloaded)') < ck.indexOf('checkForUpdates()'), '받아 둔 뒤에도 확인을 먼저 돌린다');
});

t('U18 맥 업데이트 교체 중 옛 앱 재실행을 막고, 성공·기한 만료 뒤에는 연다', () => {
  const marker = { version: '0.1.411', startedAt: 1000 };
  assert.equal(macUpdateHandoffAction(marker, '0.1.410', 1000), 'exit');
  assert.equal(macUpdateHandoffAction(marker, '0.1.410', 1000 + MAC_UPDATE_HANDOFF_MS - 1), 'exit');
  assert.equal(macUpdateHandoffAction(marker, '0.1.411', 1001), 'clear');
  assert.equal(macUpdateHandoffAction(marker, '0.1.410', 1000 + MAC_UPDATE_HANDOFF_MS), 'clear');
  assert.equal(macUpdateHandoffAction(marker, '0.1.410', 999), 'clear');
  assert.equal(macUpdateHandoffAction(null, '0.1.410', 1000), 'clear');
});

// ── S. Windows: 다른 자리에 남은 옛 설치본 (#1541 · win-stale-install.mjs) ────────────────────
// 실측: "라이블리 바로가기로 열면 0.1.325 를 설치한 뒤에도 0.1.320 이 열린다" — 0.1.320 은 '모든 사용자'(Program Files/HKLM),
//  그 뒤 업데이트는 사용자 자리(HKCU). 사용자 설치기는 HKLM 옛 설치본을 못 지운다 → 옛 바로가기가 옛 exe 를 연다.
{
  const ownExe = "C:\\Users\\a\\AppData\\Local\\Programs\\Lively\\Lively.exe";
  // ⚠ DisplayName 은 electron-builder 기본값 `${productName} ${version}` 이다("Lively 0.1.320") — v0.1.326 은 `-eq 'Lively'` 로 걸어
  //  **전부 놓쳤다**(실측: 카드가 안 떴다). 픽스처는 실제 값으로 둔다. 미끼("Lively Wallpaper" — 실재하는 남의 제품)도 넣는다.
  const rows = [
    { key: APP_GUID, hive: "HKLM", name: "Lively 0.1.320", version: "0.1.320", location: "C:\\Program Files\\Lively", uninstall: '"C:\\Program Files\\Lively\\Uninstall Lively.exe" /allusers', quiet: "" },
    { key: APP_GUID, hive: "HKCU", name: "Lively 0.1.326", version: "0.1.326", location: "C:\\Users\\a\\AppData\\Local\\Programs\\Lively", uninstall: '"C:\\Users\\a\\AppData\\Local\\Programs\\Lively\\Uninstall Lively.exe" /currentuser', quiet: "" },
    { key: "{9c1b-other}", hive: "HKLM", name: "Lively Wallpaper 2.0", version: "2.0", location: "C:\\Program Files\\Lively Wallpaper", uninstall: '"C:\\Program Files\\Lively Wallpaper\\Uninstall Lively Wallpaper.exe"', quiet: "" },
  ];
  t('S1 감지 — 우리 자리(HKCU)는 빼고 다른 자리(HKLM 옛 설치본)만 잡는다', () => {
    const st = pickStaleInstalls(parseStaleQuery("\uFEFF" + JSON.stringify(rows)), ownExe);
    assert.equal(st.length, 1); assert.equal(st[0].version, "0.1.320");
    assert.equal(st[0].uninstaller, "C:\\Program Files\\Lively\\Uninstall Lively.exe");
    assert.deepEqual(st[0].uninstallArgs, ["/allusers"], '등록된 모드 토큰(/allusers)을 그대로 넘겨야 같은 컨텍스트로 지운다');
    // 우리 자리만 있으면 아무것도 없다(정상 상태에서 카드가 뜨면 안 된다) — 대소문자·구분자 차이도 같은 자리
    assert.deepEqual(pickStaleInstalls(parseStaleQuery(JSON.stringify([rows[1]])), ownExe), []);
    assert.deepEqual(pickStaleInstalls(parseStaleQuery(JSON.stringify([{ ...rows[1], location: "c:/users/a/appdata/local/programs/lively/" }])), ownExe), []);
    // 단일 객체 출력(ConvertTo-Json 이 원소 하나면 배열을 안 만든다)·빈 출력·쓰레기 출력
    assert.equal(pickStaleInstalls(parseStaleQuery(JSON.stringify(rows[0])), ownExe).length, 1);
    assert.deepEqual(parseStaleQuery(""), []); assert.deepEqual(parseStaleQuery("not json"), []); assert.deepEqual(parseStaleQuery(undefined), []);
    // ★ 우리 제품 판정은 GUID 키(정본) 또는 언인스톨러 파일명 — 이름만 비슷한 남의 제품(Lively Wallpaper)은 제외
    assert.ok(!st.some((e) => /Wallpaper/.test(e.location)), '남의 제품(Lively Wallpaper)을 옛 설치본으로 잡았다 — 지우면 사고다');
    // 키가 없어도(구버전 레코드) 언인스톨러 파일명이 우리 것이면 잡는다
    assert.equal(pickStaleInstalls(parseStaleQuery(JSON.stringify([{ ...rows[0], key: "" }])), ownExe).length, 1);
    // 키도 파일명도 다르면 이름이 'Lively 0.1.1' 이어도 제외
    assert.deepEqual(pickStaleInstalls(parseStaleQuery(JSON.stringify([{ ...rows[0], key: "x", uninstall: '"C:\\z\\Remove.exe"' }])), ownExe), []);
    // ★ GUID 는 electron-builder 가 실제로 쓰는 값과 같아야 한다 — 그 라이브러리(builder-util-runtime)로 직접 대조한다
    const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
    assert.equal(APP_ID, pkg.build.appId, 'APP_ID 가 package.json build.appId 와 다르다 — GUID 가 다른 앱을 가리킨다');
    // ★ 고정값 = **실기기 레지스트리에서 확인한 실제 키**(hammurabi HKLM, 2026-08-18). 종전엔 NS 끝자리를 틀리게
    //  옮겨 적은 값(…360a5f6d0d1a)으로 계산해 GUID 가 통째로 달랐고, 그 틀린 값끼리 맞춰 본 대조는 초록불이었다.
    //  이제 NS 는 app-builder-lib NsisTarget.js 소스에서 **직접 읽어** 대조한다(있을 때만 — 루트 잡은 desktop 의존성 없음).
    assert.equal(uuidV5("io.lvly.desktop", "50e065bc-3134-11e6-9bab-38c9862bdaf3"), "c70fc652-f177-5d81-a865-695715b3f6c0");
    assert.equal(APP_GUID, "c70fc652-f177-5d81-a865-695715b3f6c0", 'GUID 가 실기기 레지스트리 키와 다르다');
    try {
      const nsisSrc = readFileSync(fileURLToPath(new URL('../node_modules/app-builder-lib/out/targets/nsis/NsisTarget.js', import.meta.url)), 'utf8');
      const ns = /ELECTRON_BUILDER_NS_UUID = [^"]*"([0-9a-f-]{36})"/.exec(nsisSrc);
      assert.ok(ns, 'NsisTarget.js 에서 NS 상수를 못 찾았다(구조 변경 — 파싱을 고칠 것)');
      assert.equal(uuidV5(pkg.build.appId, ns[1]), APP_GUID, 'app-builder-lib 의 NS 로 계산한 GUID 가 우리 상수와 다르다');
      const { UUID } = createRequire(import.meta.url)("builder-util-runtime");
      assert.equal(APP_GUID, UUID.v5(pkg.build.appId, UUID.parse(ns[1])), 'GUID 가 electron-builder 계산과 다르다');
    } catch (e) { if (!/Cannot find module|ENOENT/.test(String(e?.message))) throw e; }
    assert.ok(!pkg.build.nsis.guid, 'nsis.guid 를 박으면 여기 계산과 갈린다 — 박을 거면 APP_GUID 도 그 값으로');
    assert.equal(UNINSTALLER_NAME, `Uninstall ${pkg.build.productName}.exe`);
    // 쿼리는 GUID 키로도 잡는다(이름은 보조) — DisplayName -eq 'Lively' 는 다시는 안 된다
    assert.ok(STALE_QUERY_PS.includes(`PSChildName -eq '${APP_GUID}'`), '쿼리가 GUID 키를 안 본다');
    assert.ok(!/DisplayName -eq 'Lively'/.test(STALE_QUERY_PS), "DisplayName -eq 'Lively' 는 제품명+버전 형식을 전부 놓친다(v0.1.326 실측)");
    // 지울 수단이 없는 항목은 감지해도 목록에 안 넣는다(버튼을 줘도 할 게 없다)
    assert.deepEqual(pickStaleInstalls(parseStaleQuery(JSON.stringify([{ ...rows[0], uninstall: "", quiet: "" }])), ownExe), []);
    // 파서 보조
    assert.equal(uninstallerPath('"C:\\P F\\U.exe" /S'), "C:\\P F\\U.exe"); assert.equal(uninstallerPath("C:\\x\\u.exe /a"), "C:\\x\\u.exe");
    assert.deepEqual(uninstallerArgs('"C:\\P F\\U.exe"'), []);
  });
  t('S2 ★ 정리 스크립트 — 권한상승·조용히·모드 토큰 유지·끝나면 우리를 다시 띄운다 (옛 언인스톨러가 우리를 죽이므로)', () => {
    const st = pickStaleInstalls(parseStaleQuery(JSON.stringify(rows)), ownExe);
    const ps = staleCleanupPs({ stale: st, ownExe });
    assert.match(ps, /Start-Process -Verb RunAs -Wait -FilePath 'C:\\Program Files\\Lively\\Uninstall Lively\.exe' -ArgumentList @\('\/S','\/allusers','--keep-login'\)/);
    // ★ 옛 설치본 정리는 로그인을 지켜야 한다(#6004) — 지금 쓰는 앱이 따로 있다. 레지스트리에 같은 인자가 있어도 한 번만.
    assert.match(staleCleanupPs({ stale: [{ uninstaller: "C:\\u.exe", uninstallArgs: ["--keep-login"] }], ownExe: "C:\\a.exe" }), /@\('\/S','--keep-login'\)/);
    assert.ok(ps.indexOf("Uninstall Lively.exe") < ps.indexOf("Start-Process -FilePath 'C:\\Users\\a"), '언인스톨 뒤에 우리를 띄워야 한다');
    assert.match(ps, /try \{[^}]*RunAs[^}]*\} catch/, 'UAC 거절(예외)해도 스크립트가 끝까지 가서 앱을 다시 띄워야 한다');
    // 인용부호 안전 — 값의 따옴표는 두 배로(레지스트리 값이 스크립트를 깨지 못한다)
    assert.equal(psQuote("it's"), "'it''s'");
    assert.match(staleCleanupPs({ stale: [{ uninstaller: "C:\\o'k\\u.exe" }], ownExe: "C:\\a.exe" }), /'C:\\o''k\\u\.exe'/);
    // 빈 목록이면 언인스톨 줄 없이 재실행만(호출자가 막지만 크래시는 없어야 한다)
    assert.ok(!/RunAs/.test(staleCleanupPs({ stale: [], ownExe: "C:\\a.exe" })));
    // 문구
    assert.match(staleInstallNote(st), /0\.1\.320/); assert.equal(staleInstallNote([]), "");
    // 쿼리 상수: 네 자리(HKLM 네이티브·WOW6432Node·HKCU)를 다 보고, 보간이 없다(인젝션 표면 없음)
    assert.match(STALE_QUERY_PS, /HKLM:\\SOFTWARE\\Microsoft/); assert.match(STALE_QUERY_PS, /WOW6432Node/); assert.match(STALE_QUERY_PS, /HKCU:/);
    assert.ok(!/\$\{/.test(STALE_QUERY_PS), '쿼리에 JS 보간 흔적이 있다(GUID 는 이미 치환된 hex 상수여야 한다)');
    assert.match(STALE_QUERY_PS, /ConvertTo-Json/);
  });
  t('S4 ★ 앱 삭제 = 로그아웃 (#6004) — 삭제기 약속이 앱·CLI·정리 스크립트와 맞물린다 (실물은 CI test-windows-uninstall)', () => {
    const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
    const incRel = pkg.build?.nsis?.include;
    assert.equal(incRel, 'installer/uninstall-logout.nsh', '설치기 설정이 삭제 시 로그아웃 파일을 포함하지 않는다');
    const nsh = readFileSync(fileURLToPath(new URL('../' + incRel, import.meta.url)), 'utf8');
    const code = nsh.split(/\r?\n/).filter((l) => !/^\s*;/.test(l)).join('\n');   // 주석 말고 실제 줄만
    // A1 삭제기 매크로 이름 — 설치기 템플릿(app-builder-lib uninstaller.nsh)이 이 이름만 부른다
    assert.match(code, /!macro customUnInstall\b/);
    // A2 업데이트·옛 설치본 정리는 건너뛴다 — 두 판정이 지우는 줄보다 먼저 나온다
    const firstDelete = code.indexOf('Delete ');
    assert.ok(code.indexOf('${isUpdated}') > 0 && code.indexOf('${isUpdated}') < firstDelete, '업데이트 판정이 지우기보다 앞에 없다');
    assert.ok(code.indexOf(`"${KEEP_LOGIN_ARG}"`) > 0 && code.indexOf(`"${KEEP_LOGIN_ARG}"`) < firstDelete, '옛 설치본 정리 표시를 지우기 전에 읽지 않는다');
    // A3 쿠키 폴더 = Electron 앱 이름 = package.json name. productName 을 넣는 순간 앱 데이터 폴더가 바뀌어 이 줄이 헛돈다
    assert.equal(pkg.productName, undefined, 'package.json 에 productName 이 생겼다 — 앱 데이터 폴더가 바뀐다(삭제기 쿠키 경로를 함께 고칠 것)');
    assert.match(code, /Delete "\$APPDATA\\\$\{APP_PACKAGE_NAME\}\\Network\\Cookies"/);
    // A4 .lively 자리는 앱과 같다(LIVELY_HOME 또는 홈) · 지난 워크스페이스 파일 이름도 앱과 같다
    const main = readFileSync(fileURLToPath(new URL('./main.mjs', import.meta.url)), 'utf8');
    assert.match(main, /const LIVELY_DIR = join\(process\.env\.LIVELY_HOME \|\| homedir\(\), "\.lively"\)/);
    assert.match(code, /ReadEnvStr \$1 LIVELY_HOME/);
    const lastWs = /LAST_WORKSPACE_FILE = join\(LIVELY_DIR, "([^"]+)"\)/.exec(main)?.[1];
    assert.ok(lastWs && code.includes(`Delete "$1\\${lastWs}"`), `지난 워크스페이스 파일(${lastWs})을 지우지 않는다`);
    // A5 CLI 가 있으면 logout 에 맡기고(노드 연결까지 끊는다) 시간 제한을 둔다 · 그 뒤 토큰은 무조건 지운다
    assert.match(code, /nsExec::ExecToLog \/TIMEOUT=\d+ '"\$SYSDIR\\cmd\.exe" \/d \/s \/c ""\$1\\bin\\lively\.cmd" logout"'/);
    assert.ok(code.indexOf('lively.cmd" logout') < code.indexOf('Delete "$1\\token"'), '토큰을 CLI 로그아웃보다 먼저 지운다 — 서버 회수를 못 한다');
    // A6 CLI 심 이름·자리가 설치 규약과 같다
    assert.equal(cliShimName('win32'), 'lively.cmd');
    // A7 지우면 안 되는 것 — 이 컴퓨터에만 둔 개인 로그인, 앱 데이터 폴더 통째
    assert.doesNotMatch(code, /vault-local/i, '삭제기가 개인 로그인을 지운다');
    //  폴더째 지우는 자리는 격리 실행이 쓰던 .lively\guest 하나뿐이다(#6707). $1 은 그 .lively 폴더다.
    assert.deepEqual(code.match(/^\s*RMDir.*$/gim)?.map((l) => l.trim()), ['RMDir /r "$1\\guest"'], '삭제기가 앱 데이터 폴더를 통째로 지운다');
  });
  t('S3 배선 — 시작 때 감지·트레이 항목, 정리는 사람이 누를 때만', () => {
    const main = readFileSync(fileURLToPath(new URL('./main.mjs', import.meta.url)), 'utf8');
    assert.match(main, /detectStaleInstall\(\{ force: true \}\)/, '시작 때 감지하지 않는다');
    assert.match(main, /platform !== "win32" \|\| !app\.isPackaged\) return/, 'Windows 패키지 앱에서만 감지해야 한다');
    assert.match(main, /-EncodedCommand/, '정리 스크립트를 EncodedCommand 로 넘기지 않는다(인용부호가 argv 에 실린다)');
    // ★ 정리 런처는 **보이는 콘솔**이어야 한다 — 숨김 프로세스의 승격 요청은 작업 표시줄에 최소화돼 사람이 못 본다
    //  (실기기: UAC 를 5분 뒤에야 발견). cleanupStaleInstall 구간만 본다(감지 execFile 의 windowsHide 는 별개).
    const cl = main.slice(main.indexOf('async function cleanupStaleInstall'), main.indexOf('async function cleanupStaleInstall') + 2200);
    assert.ok(!/WindowStyle",\s*"Hidden"/.test(cl), '정리 런처가 -WindowStyle Hidden 이다 — UAC 가 작업 표시줄에 숨는다');
    assert.ok(!/windowsHide:\s*true/.test(cl) && !/detached:\s*true/.test(cl), '정리 런처가 숨김/분리다 — UAC 가 작업 표시줄에 숨는다');
    assert.match(staleCleanupPs({ stale: [], ownExe: "C:\\a.exe" }), /방패 아이콘/, '콘솔 안내 문구가 없다');
    assert.match(main, /shell\.writeShortcutLink/, '바탕화면 바로가기를 이 버전으로 잇지 않는다');
    assert.match(main, /setLoginItemSettings\(\{ openAtLogin: true/, '로그인 자동 시작을 이 버전으로 잇지 않는다');
    assert.ok(!/void cleanupStaleInstall\(\)/.test(main), '정리를 자동으로 돌리면 UAC 창이 느닷없이 뜬다 — 사람이 눌러야 한다');
    //  누르는 자리는 트레이 항목 하나다. #5965 2026-12-07: 설치 창의 «이전 버전» 카드(IPC.CLEANUP_STALE · preload cleanupStale ·
    //   stale-card)는 그 창과 함께 없앴다 — 로그인 창에는 이 통로가 없다.
    assert.match(main, /if \(id === "cleanup-stale"\) return cleanupStaleInstall\(\);/, '트레이의 정리 항목이 정리로 안 간다');
    assert.equal(IPC.CLEANUP_STALE, undefined, '로그인 창 계약에 정리 채널이 남아 있다');
    const preload = readFileSync(fileURLToPath(new URL('../preload/preload.cjs', import.meta.url)), 'utf8');
    assert.doesNotMatch(preload, /cleanupStale/, '로그인 창 preload 가 정리를 노출한다');
    const m = trayMenuModel({ cliFound: true, loggedIn: true, kitInstalled: true, nodeRegistered: true, nodeRunning: true, staleVersions: "0.1.320" });
    const i = m.findIndex((x) => x.id === 'cleanup-stale');
    assert.ok(i >= 0, '트레이에 정리 항목이 없다'); assert.match(m[i].label, /0\.1\.320/);
    assert.ok(!trayMenuModel({ cliFound: true, loggedIn: true, kitInstalled: true }).some((x) => x.id === 'cleanup-stale'), '옛 설치본이 없으면 항목이 없어야 한다');
    // 새 설치는 바탕화면 바로가기를 만든다(사용자는 바로가기로 앱을 연다 — 실측). 업데이트 땐 keep 메커니즘이라 늘지 않는다.
    const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8'));
    assert.notEqual(pkg.build.nsis.createDesktopShortcut, false, 'createDesktopShortcut:false 면 옛 바로가기를 지운 뒤 아무 바로가기도 없다');
  });
}

// ── N. 노드 '붙어 있는가' 축 — 프로세스는 도는데 게이트웨이엔 안 붙은 좀비를 '실행 중' 이라 그리지 않는다 (#1541) ──
t('N1 트레이 — running 인데 connected=false 면 "연결 끊김" + 다시 시작 항목, 모름(null)이면 종전대로 실행 중', () => {
  const base = { ...SET_UP, nodeRegistered: true, nodeRunning: true, nodeDaemon: true };
  assert.match(statusLabel({ ...base, nodeConnected: false }), /연결 끊김/);
  assert.match(statusLabel({ ...base, nodeConnected: true }), /실행 중/);
  assert.match(statusLabel({ ...base, nodeConnected: null }), /실행 중/, '모름은 종전대로 — 게이트웨이에 못 물었다고 끊김이라 하면 거짓말');
  // #1849 — 원인을 아는 끊김은 '다시 시작 필요'라고 하면 안 된다(자는 PC 는 재시작해도 또 잔다).
  assert.match(statusLabel({ ...base, nodeConnected: false, nodeSleepNote: '…잠자기로 보입니다…' }), /잠자기/,
    '잠자기로 추정되면 그 사실을 먼저 말한다');
  assert.doesNotMatch(statusLabel({ ...base, nodeConnected: false, nodeSleepNote: '…' }), /다시 시작 필요/,
    '자는 PC 에 재시작을 시키면 사용자는 같은 일을 반복하게 된다');
  assert.match(statusLabel({ ...base }), /실행 중/, '축이 아예 없어도(구 CLI) 종전대로');
  const z = trayMenuModel({ ...base, nodeConnected: false });
  const i = z.findIndex((m) => m.id === 'node-start');
  assert.ok(i >= 0 && /다시 시작/.test(z[i].label), '좀비면 다시 시작 항목이 있어야 한다');
  assert.ok(z.some((m) => m.id === 'node-stop'), '정지도 남긴다');
  assert.ok(!trayMenuModel({ ...base, nodeConnected: true }).some((m) => m.id === 'node-start'), '정상 실행 중엔 시작 항목이 없다');
  // 배선: 메인이 status 의 connected 를 상태로 옮기고(boolean 만), 잠자기 원인 문구도 옮긴다(#1849 — 위의 트레이 문구가 쓴다)
  const main = readFileSync(fileURLToPath(new URL('./main.mjs', import.meta.url)), 'utf8');
  assert.match(main, /nodeConnected: typeof n\.connected === "boolean" \? n\.connected : null/, 'connected 를 boolean 일 때만 옮기지 않는다');
  assert.match(main, /nodeSleepNote:/, 'main 이 status 의 sleep.note 를 앱 상태로 옮기지 않는다(#1849)');
  // #5965 2026-12-07 «창은 하나»: 설치 창(renderer)의 좀비 문구 · [다시 연결하기] 단추 · 잠자기 문구는 그 창과 함께 없앴다.
  //  워크스페이스 화면의 «이 컴퓨터 설정» 이 같은 사실을 ComputerState.node 로 받는다 — 좀비는 running:true · connected:false 로 갈린다
  //  (웹이 «연결 끊김» 을 그린다). 잠자기 원인 문구는 ComputerState 에 칸이 없다 — 트레이만 말한다(보고서의 열린 결정).
  const link = { id: 'b'.repeat(24), gateway: 'https://b.test', active: true };
  assert.deepEqual(nodeRegistrationParts([link], link.gateway), ['workspace-links', link.id, '.lively', 'node-agent.env']);
  assert.equal(nodeRegistrationParts([link], 'https://a.test'), null);
  assert.deepEqual(nodeRegistrationParts(null, ''), ['node-agent.env']);
  assert.equal(nodeRegistrationParts([{ ...link, id: '..' }], link.gateway), null);
  assert.deepEqual(computerStateOf({ state: { ...base, nodeConnected: false } }).node, { running: true, connected: false, id: null }, '좀비를 «연결됨» 으로 보낸다');
  assert.deepEqual(computerStateOf({ state: { ...base, nodeConnected: true } }).node, { running: true, connected: true, id: null });
  assert.deepEqual(computerStateOf({ state: { ...base, nodeConnected: null } }).node, { running: true, connected: null, id: null }, '모름(null)을 끊김으로 보낸다');
  assert.deepEqual(computerStateOf({ state: { ...base, nodeConnected: 'false' } }).node.connected, null, 'boolean 이 아닌 값을 그대로 넘긴다');
  //  #5965 — 이 PC 의 노드 id(설정 «내 컴퓨터» 가 목록에서 이 PC 를 찾는 열쇠). 글자가 아니거나 비면 null(모름).
  assert.equal(computerStateOf({ state: { ...base, nodeId: 'mbp-wonjoon' } }).node.id, 'mbp-wonjoon', '이 PC 의 노드 id 를 안 싣는다');
  for (const v of ['', 3, null, undefined]) assert.equal(computerStateOf({ state: { ...base, nodeId: v } }).node.id, null, `id ${String(v)} 를 그대로 싣는다`);
});

t('U14 업데이트 적용 재시작 후 창 복원 — 창에서 눌렀으면 창을 되돌려주고, 창을 닫아 둔 사이의 자동 적용이면 띄우지 않는다 (#1541 실측: 트레이에만 떠 손으로 열었다 · #6922)', () => {
  const main = readFileSync(fileURLToPath(new URL('./main.mjs', import.meta.url)), 'utf8');
  // applyUpdate: 어느 창을 보고 있었는지 적는다. 아무 창도 안 보였으면 "hidden" — 자동 적용(창 숨김) 뒤에 안 보는 사람 앞으로 창이 튀어나오지 않게
  // ⚠ 슬라이스는 **함수 경계**로 자른다 — 고정 길이(+1600자)로 자르면 주석 한 줄만 늘어도 quitAndInstall 이
  //  범위 밖으로 밀려 '못 찾음' 이 조용히 통과로 둔갑한다(#2203 에서 실제로 이 자리가 빨간불이 됐다).
  const ap = main.slice(main.indexOf('async function applyUpdate'), main.indexOf('function scheduleAutoApply'));
  //  ⚠ 찾는 건 **실제 호출**(`u.quitAndInstall(`)이다 — 맨 이름으로 찾으면 머리말 주석의 언급이 먼저 걸려
  //   순서 단언이 엉뚱한 자리를 재게 된다(#2203 에서 실제로 그랬다).
  const qi = ap.indexOf('u.quitAndInstall(');
  assert.ok(qi > 0, 'applyUpdate 슬라이스가 quitAndInstall 호출을 못 담았다 — 아래 순서 단언이 무의미해진다');
  assert.match(main, /const REOPEN_FILE = join\(LIVELY_DIR, "desktop-reopen"\)/);
  const mk = ap.indexOf('writeFileSync(REOPEN_FILE');
  assert.ok(mk >= 0, 'applyUpdate 가 재열기 마커를 안 남긴다');
  //  #5965 2026-12-07 «창은 하나»: 창이 둘(워크스페이스 창 · 로그인 창)이다 — **어느 쪽이든** 보고 있었으면 남긴다(종전엔 설치 창 win 하나만 봤다).
  //   워크스페이스 화면에서 [업데이트 적용](livelyDesktop.update.apply)을 누른 사람이 가장 흔한데, 그 창을 안 보면 재시작 뒤 트레이에만 뜬다.
  const near = ap.slice(Math.max(0, mk - 200), mk + 160);
  assert.match(near, /writeFileSync\(REOPEN_FILE, appWinVisible\(\) \? "app" : signinVisible\(\) \? "signin" : "hidden"\)/, '창 표시 여부 확인 없이(또는 한 창만 보고) 마커를 남긴다');
  assert.equal(ap.match(/quitting = false; rmSync\(REOPEN_FILE, \{ force: true \}\);/g)?.length, 2, '적용하지 못했는데 마커가 남는다 — 다음에 사람이 켠 앱이 창 없이 뜬다');
  assert.ok(mk < qi, '마커는 quitAndInstall 전에 남겨야 한다(후엔 프로세스가 죽는다)');
  // 시작: 마커가 있으면 지우고 창을 연다(지우지 않으면 다음 시작마다 창이 뜬다). 어느 창인지는 그때의 로그인 여부가 정한다(showMain).
  const bootAt = main.indexOf('app.whenReady');
  const boot = main.slice(bootAt, main.indexOf('started = true;', bootAt));
  const bm = boot.indexOf('REOPEN_FILE');
  assert.ok(bm >= 0, '시작 경로가 마커를 확인하지 않는다');
  assert.ok(bm < boot.indexOf('startupWindow('), '어느 창을 띄울지 정한 다음에 마커를 읽는다 — 자동 적용 뒤에 창이 튀어나온다');
  //  그 줄을 그대로 돌려 본다: 마커마다 [창을 되돌려주나, 숨겨 뜨나, 마커가 남나]
  const line = boot.slice(boot.lastIndexOf('try {', bm), boot.indexOf('\n', bm));
  const read = (said, ago = 1000) => { let left = said !== null; return new Function('REOPEN_FILE', 'REOPEN_HIDDEN_MS', 'existsSync', 'readTrim', 'statSync', 'rmSync', `let reopen = false, startedHidden = false; ${line} return [reopen, startedHidden];`)('m', 600_000, () => left, () => said, () => ({ mtimeMs: Date.now() - ago }), () => { left = false; }).concat(left); };
  assert.deepEqual(['app', 'signin', 'hidden', null].map((x) => read(x)), [[true, false, false], [true, false, false], [false, true, false], [false, false, false]], '마커를 잘못 읽거나 지우지 않는다(안 지우면 다음 시작에도 남는다)');
  assert.deepEqual(read('hidden', 3_600_000), [false, false, false], '적용하지 못하고 남은 옛 마커를 따라 창 없이 뜬다');
  //  위 시험은 파일 함수를 가짜로 넣는다. 진짜 앱이 그 함수들을 불러오는지 따로 본다 — 빠지면 try 가 삼켜 조용히 마커를 못 읽는다.
  const fsNames = main.match(/import \{([^}]*)\} from "node:fs";/)[1];
  for (const fn of ['existsSync', 'statSync', 'rmSync', 'writeFileSync']) assert.match(fsNames, new RegExp(`\\b${fn}\\b`), `${fn} 을 불러오지 않는다`);
  assert.match(boot, /else if \(first === "app" \|\| reopen\) showMain\(\);/, '마커를 보고도 창을 안 연다(숨겨 떴을 때)');
});

// D6 · D6b 는 지웠다(#5965 2026-12-07 «창은 하나») — 설치 창의 질문 카드가 그 창과 함께 없어졌다
//  (IPC.ANSWER · IPC.PROGRESS · 렌더러의 answeredPrompts). 카드가 되살아나거나(D6) 답한 id 기억이 다음 실행까지 남는(D6b) 문제는
//  생길 자리가 없다: CLI 의 질문은 이제 질문마다 네이티브 창 하나로 묻고(main askUser → askNative), 그 답이 곧 CLI 의 답이다.
//  그 창의 꼴과 배선은 CB11 이 본다.

// ── J. 어떻게 띄우나 — Windows `.cmd` 는 그대로 spawn 하면 EINVAL (#1541 실기기) ──
// 실측: Windows 심은 `lively.cmd` 배치인데 Node 는 CVE-2024-27980 이후 shell 없는 배치 실행을 거부한다.
//  → 앱이 CLI 를 **한 번도** 못 불렀다(`spawn EINVAL` 반복). 스텁 spawn 단위테스트도, mac 실동작 검증도 못 본다.
{
  const WIN = "C:\\Users\\yoon";
  const LV = WIN + "\\.lively";
  const has = (...ps) => (p) => ps.includes(p);
  const rd = (map) => (d) => map[d] || [];

  t("J1 ★ Windows — 번들 런타임의 node.exe 로 lively.mjs 를 직접 띄운다(셸 미경유)", () => {
    const spec = cliLaunchSpec({
      platform: "win32", cliPath: LV + "\\bin\\lively.cmd", livelyDir: LV, args: ["node", "--daemon"],
      exists: has(LV + "\\lib\\lively.mjs", LV + "\\runtime\\node-v22.11.0-win-x64\\node.exe"),
      readdir: rd({ [LV + "\\runtime"]: ["node-v22.11.0-win-x64"] }),
    });
    assert.equal(spec.cmd, LV + "\\runtime\\node-v22.11.0-win-x64\\node.exe");
    assert.deepEqual(spec.args, [LV + "\\lib\\lively.mjs", "node", "--daemon"]);
    assert.equal(spec.shell, false, "셸을 거치면 값이 cmd.exe 파서에 들어간다");
    assert.equal(spec.via, "runtime");
  });

  t("J2 런타임이 여럿이면 **최신**을 고른다(심의 `dir /o-n` 과 같은 규칙이라 둘이 안 갈린다)", () => {
    const spec = cliLaunchSpec({
      platform: "win32", cliPath: LV + "\\bin\\lively.cmd", livelyDir: LV, args: [],
      exists: () => true,
      readdir: rd({ [LV + "\\runtime"]: ["node-v20.1.0-win-x64", "node-v22.11.0-win-x64", "other"] }),
    });
    assert.match(spec.cmd, /node-v22\.11\.0-win-x64/);
  });

  t("J3 번들 런타임이 없으면 심 + shell 로 폴백한다(그래야 EINVAL 을 안 맞는다)", () => {
    const spec = cliLaunchSpec({
      platform: "win32", cliPath: LV + "\\bin\\lively.cmd", livelyDir: LV, args: ["status", "--json"],
      exists: has(LV + "\\lib\\lively.mjs"), readdir: rd({}),
    });
    assert.equal(spec.cmd, LV + "\\bin\\lively.cmd");
    assert.equal(spec.shell, true);
    assert.deepEqual(spec.args, ["status", "--json"]);
  });

  t("J4 POSIX 는 종전 그대로 — 심이 셰방 스크립트라 셸이 필요 없다", () => {
    const spec = cliLaunchSpec({
      platform: "darwin", cliPath: "/Users/yoon/.lively/bin/lively", livelyDir: "/Users/yoon/.lively",
      args: ["setup"], exists: () => true, readdir: rd({}),
    });
    assert.deepEqual(spec, { cmd: "/Users/yoon/.lively/bin/lively", args: ["setup"], shell: false, via: "shim" });
  });

  t("J5 readdir 이 throw 해도 죽지 않고 폴백한다(권한 없는 폴더 등)", () => {
    const spec = cliLaunchSpec({
      platform: "win32", cliPath: LV + "\\bin\\lively.cmd", livelyDir: LV, args: [],
      exists: () => true, readdir: () => { throw new Error("EACCES"); },
    });
    assert.equal(spec.shell, true);
  });

  await ta("J6 ★ runCli 는 launch 스펙을 그대로 쓴다 — 찾은 경로를 다시 spawn 하지 않는다", async () => {
    const s = stubSpawn((c) => { c.stdout.emit("data", ev({ v: 1, t: "end", ok: true })); c.emit("close", 0, null); });
    await runCli({ cli: "IGNORED.cmd", launch: { cmd: "C:\\node.exe", args: ["C:\\lively.mjs", "status"], shell: false }, spawn: s.spawn });
    assert.equal(s.calls[0].cli, "C:\\node.exe", "launch.cmd 가 아니라 cli 를 띄웠다");
    assert.deepEqual(s.calls[0].args, ["C:\\lively.mjs", "status", "--json-events"]);
    assert.equal(s.calls[0].opts.shell, false);
  });

  t("J7 못 띄운 CLI 는 '멀쩡함' 이 아니다 — 화면이 그 사실을 말해야 한다", () => {
    const st = { ...SET_UP, cliBroken: "CLI 를 실행하지 못했습니다: spawn EINVAL" };
    assert.match(statusLabel(st), /실행할 수 없음/);
    const setup = trayMenuModel(st).find((m) => m.id === "setup");
    assert.ok(setup, "다시 설치로 이끄는 항목이 없다 — 사용자는 빠져나갈 길이 없다");
    assert.match(setup.label, /다시 설치/);
  });
}

// ── J8. ★ **진짜로 띄워 본다** — 이 층이 없어서 EINVAL 이 실기기까지 나갔다 ─────────
// 위 J1~J7 은 전부 스텁이라 '계획' 만 본다. `.cmd` 를 Node 가 거부하는지는 **실제로 spawn 해야** 안다.
//  그래서 여기서 심을 진짜로 만들고 진짜로 돌린다. Windows CI 에서 이 파일이 도는 게 이 케이스의 존재 이유다.
await ta("J8 ★ 설치된 모양 그대로의 심을 실제로 실행한다(Windows 면 .cmd — EINVAL 이 나면 안 된다)", async () => {
  const { mkdtempSync, mkdirSync: mkd, writeFileSync: wf, chmodSync: chm } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const box = mkdtempSync(join(tmpdir(), "lively-launch-"));
  const lv = join(box, ".lively");
  mkd(join(lv, "bin"), { recursive: true });
  mkd(join(lv, "lib"), { recursive: true });
  // 진짜 CLI 처럼 계약대로 한 줄 뱉는 최소 구현.
  wf(join(lv, "lib", "lively.mjs"), 'process.stdout.write(JSON.stringify({v:1,t:"end",ok:true,code:0})+"\\n");\n');

  const win = process.platform === "win32";
  const shim = join(lv, "bin", win ? "lively.cmd" : "lively");
  if (win) {
    // user-install.mjs 의 CLI_SHIM_CMD 와 같은 모양(배치가 node 로 lively.mjs 를 넘긴다).
    wf(shim, `@echo off\r\n"${process.execPath}" "${join(lv, "lib", "lively.mjs")}" %*\r\n`, "ascii");
  } else {
    wf(shim, `#!/bin/sh\nexec "${process.execPath}" "${join(lv, "lib", "lively.mjs")}" "$@"\n`);
    chm(shim, 0o755);
  }

  // ① 번들 런타임이 없는 상태 → 폴백 경로(Windows 면 심 + shell). **여기가 EINVAL 이 터지던 자리다.**
  const fb = cliLaunchSpec({ cliPath: shim, livelyDir: lv, args: ["status"], exists: (p) => existsSyncReal(p), readdir: () => [] });
  const r1 = await runCli({ cli: shim, launch: fb, env: { ...process.env } });
  assert.equal(r1.error, null, `폴백 경로 실행 실패: ${r1.error}`);
  assert.equal(r1.ok, true, "심을 실제로 실행하지 못했다");

  // ② 번들 런타임이 있는 상태 → 직접 경로(셸 미경유). 실제 설치가 쓰는 경로다.
  const rtDir = join(lv, "runtime", "node-v22.0.0-test");
  mkd(rtDir, { recursive: true });
  const fakeNode = join(rtDir, win ? "node.exe" : "node");
  // 번들 런타임 자리에 **진짜 node** 를 놓는다(복사 대신 심는 건 플랫폼마다 다르니 실행파일을 그대로 쓴다).
  const spec = cliLaunchSpec({
    cliPath: shim, livelyDir: lv, args: ["status"],
    exists: (p) => (p === fakeNode ? true : existsSyncReal(p)),
    readdir: (d) => (d === join(lv, "runtime") ? ["node-v22.0.0-test"] : []),
  });
  if (win) {
    assert.equal(spec.via, "runtime");
    assert.equal(spec.shell, false, "직접 경로는 셸을 거치지 않는다");
  }
  // 실제 실행은 **진짜 node 경로**로 바꿔 확인한다(위 fakeNode 는 존재 판정만 흉내낸 것).
  const real = { ...spec, cmd: win ? process.execPath : spec.cmd };
  const r2 = await runCli({ cli: shim, launch: real, env: { ...process.env } });
  assert.equal(r2.ok, true, `직접 경로 실행 실패: ${r2.error}`);

  try { (await import("node:fs")).rmSync(box, { recursive: true, force: true }); } catch { /* */ }
});

// ── K. '있다' 와 '쓸 수 있다' 는 다르다 — 구 CLI 판정 (#1541) ──────────────────
// 실측(2026-08-11): #1541 이전 CLI 에 `--json-events` 를 주면 **조용히 무시하고 exit 0**, 평범한 JSON 을
//  stdout 에 뱉고 NDJSON 이벤트는 0개다. 앱은 "성공한 것 같은데 아무 일도 안 일어남" 이 된다.
//  앱보다 먼저 CLI 를 깔아 둔 PC(=지금까지 CLI 로 쓰던 모든 사람)가 전부 여기 걸린다.
t("K1 우리 말을 한 마디라도 했으면 계약을 안다", () => {
  assert.equal(cliContractVerdict({ events: [{ t: "start" }], code: 0 }), "ok");
  assert.equal(cliContractVerdict({ events: [{ t: "end", ok: false }], code: 1 }), "ok", "실패해도 '말은 통한다'");
});

t("K2 ★ 깨끗이 끝났는데 한 마디도 안 했다 = 플래그를 모른다(구 CLI)", () => {
  assert.equal(cliContractVerdict({ events: [], code: 0, error: "CLI 가 완료 신호(end) 없이 끝났습니다." }), "too-old");
});

t("K3 ★ 죽은 것은 '오래됨' 이 아니다 — 실패를 오래됨으로 읽으면 멀쩡한 CLI 를 오류마다 재설치한다", () => {
  assert.equal(cliContractVerdict({ events: [], code: 1 }), "failed");
  assert.equal(cliContractVerdict({ events: [], code: 0, signal: "SIGKILL" }), "failed");
  assert.equal(cliContractVerdict({ events: [], code: null }), "failed", "종료코드를 모르면 단정하지 않는다");
});

t("K4 아예 못 띄웠으면 unusable(재설치가 아니라 경로·권한 문제다)", () => {
  assert.equal(cliContractVerdict({ events: [], code: null, error: "CLI 를 실행하지 못했습니다: ENOENT" }), "unusable");
});

t("K5 입력이 없거나 망가져도 throw 하지 않는다", () => {
  for (const bad of [null, undefined, {}, { events: null }]) {
    const v = cliContractVerdict(bad);
    assert.ok(["ok", "too-old", "failed", "unusable"].includes(v), `${JSON.stringify(bad)} → ${v}`);
  }
});

t("K6 ★ 구 CLI 는 화면이 '설치 완료' 라고 말하면 안 된다", () => {
  const st = { ...SET_UP, cliOutdated: true };
  assert.match(statusLabel(st), /업데이트/);
  const model = trayMenuModel(st);
  const setup = model.find((m) => m.id === "setup");
  assert.ok(setup, "업데이트로 이끄는 항목이 없다 — 사용자는 빠져나갈 길이 없다");
  assert.match(setup.label, /업데이트/);
});

// ── W. 창 배치 기억 (#1541 갭) ────────────────────────────────────────────────
// 이게 틀리면 증상이 **"앱이 안 열린다"** 다 — 실제로는 보이지 않는 좌표에 떠 있다. 표로 못박는다.
const D1 = { x: 0, y: 0, width: 1440, height: 900 };            // 주 디스플레이
const D2 = { x: 1440, y: 0, width: 1920, height: 1080 };        // 오른쪽 보조

t("W1 저장값 없음 → 기본 크기 · 좌표는 **주지 않는다**(0,0 은 '모른다'가 아니라 '좌상단'이다)", () => {
  const b = normalizeBounds(null, [D1]);
  assert.deepEqual(b, { width: DEFAULT_SIZE.width, height: DEFAULT_SIZE.height });
  assert.ok(!("x" in b) && !("y" in b));
});

t("W2 저장값이 그 디스플레이 안 → 그대로 복원", () => {
  assert.deepEqual(normalizeBounds({ x: 100, y: 80, width: 900, height: 640 }, [D1]),
    { width: 900, height: 640, x: 100, y: 80 });
});

t("W3 ★ 화면 밖 좌표(뺀 모니터 자리) → 크기만 살리고 위치는 버린다", () => {
  const b = normalizeBounds({ x: 2000, y: 200, width: 900, height: 640 }, [D1]);
  assert.deepEqual(b, { width: 900, height: 640 });
});

t("W4 경계에 걸쳐 있어도 충분히 보이면 유지 — 완전 포함을 요구하면 멀쩡한 배치를 매번 되돌린다", () => {
  const b = normalizeBounds({ x: 1440 - 300, y: 0, width: 900, height: 640 }, [D1]);
  assert.equal(b.x, 1140);
});

t("W5 살짝만 걸치면(잡을 수 없다) 버린다", () => {
  const x = 1440 - (MIN_VISIBLE.width - 10);
  assert.ok(!("x" in normalizeBounds({ x, y: 0, width: 900, height: 640 }, [D1])), "잡을 수 없는 배치를 유지했다");
});

t("W6 최소 크기 밑으로는 못 내려간다", () => {
  const b = normalizeBounds({ x: 10, y: 10, width: 100, height: 50 }, [D1]);
  assert.equal(b.width, MIN_SIZE.width); assert.equal(b.height, MIN_SIZE.height);
});

t("W7 디스플레이보다 큰 창은 작업영역으로 제한", () => {
  const small = { x: 0, y: 0, width: 1024, height: 700 };
  const b = normalizeBounds({ x: 0, y: 0, width: 5000, height: 4000 }, [small]);
  assert.equal(b.width, 1024); assert.equal(b.height, 700);
});

t("W8 디스플레이를 모르면(빈 목록) 좌표를 믿지 않는다", () => {
  assert.deepEqual(normalizeBounds({ x: 100, y: 100, width: 900, height: 640 }, []), { width: 900, height: 640 });
});

t("W9 값이 망가져도(NaN·문자열·빈 객체) throw 없이 기본으로 접힌다", () => {
  for (const bad of [{}, { x: NaN, y: 1, width: "800", height: null }, { x: "a", y: "b" }, undefined]) {
    const b = normalizeBounds(bad, [D1]);
    assert.equal(b.width, DEFAULT_SIZE.width, JSON.stringify(bad));
    assert.ok(!("x" in b), JSON.stringify(bad));
  }
});

t("W10 두 번째 디스플레이의 배치도 유효하다(멀티모니터에서 매번 주화면으로 끌려오면 안 된다)", () => {
  const b = normalizeBounds({ x: 1600, y: 100, width: 800, height: 600 }, [D1, D2]);
  assert.equal(b.x, 1600);
});

t("W11 pickBounds — 네 값이 다 있어야 저장한다(부분 저장은 다음 복원을 망친다)", () => {
  assert.deepEqual(pickBounds({ x: 1, y: 2, width: 3, height: 4, extra: 9 }), { x: 1, y: 2, width: 3, height: 4 });
  assert.equal(pickBounds({ x: 1, y: 2, width: 3 }), null);
  assert.equal(pickBounds(null), null);
});

// ── L. 로그 보기 (#1541 갭) ───────────────────────────────────────────────────
t("L1 화이트리스트된 id 만 경로가 된다 — 렌더러가 경로를 정하면 임의 파일 읽기가 된다", () => {
  assert.equal(resolveLogPath(pposix.join, "/home/u/.lively", "node"), "/home/u/.lively/logs/node-agent.log");
  for (const bad of ["../../etc/passwd", "node-agent.log", "", null, "NODE", "logs/node"]) {
    assert.equal(resolveLogPath(pposix.join, "/home/u/.lively", bad), null, `열려서는 안 되는 id: ${String(bad)}`);
  }
  assert.equal(resolveLogPath(pposix.join, "", "node"), null, "livelyDir 이 없으면 경로를 지어내지 않는다");
});

t("L2 목록은 id·label·file 을 모두 갖는다(화면이 고를 수 있어야 한다)", () => {
  assert.ok(LOG_VIEWS.length >= 1);
  for (const v of LOG_VIEWS) {
    assert.ok(v.id && v.label && v.file, JSON.stringify(v));
    assert.ok(!v.file.includes("/") && !v.file.includes("\\"), `파일명에 경로가 섞였다: ${v.file}`);
  }
});

t("L3 짧은 로그는 그대로 — 자르지 않았으면 truncated=false", () => {
  const r = tailText("a\nb\nc\n");
  assert.equal(r.text, "a\nb\nc");
  assert.equal(r.truncated, false);
  assert.equal(r.lines, 3, "끝 개행을 한 줄로 세면 안 된다");
});

t("L4 줄 수를 넘으면 **뒤에서** 남긴다(최신이 뒤에 있다)", () => {
  const src = Array.from({ length: 50 }, (_, i) => `L${i}`).join("\n");
  const r = tailText(src, { maxLines: 5 });
  assert.equal(r.text, "L45\nL46\nL47\nL48\nL49");
  assert.equal(r.truncated, true);
});

t("L5 ★ 한 줄이 거대해도 바이트 상한을 지킨다(스택트레이스 한 줄로 창이 얼면 안 된다)", () => {
  const r = tailText("x".repeat(500_000), { maxLines: 400, maxBytes: 1000 });
  assert.ok(Buffer.byteLength(r.text, "utf8") <= 1000, `상한 초과: ${Buffer.byteLength(r.text, "utf8")}`);
  assert.equal(r.truncated, true);
});

t("L6 빈 입력·null 에도 throw 하지 않는다", () => {
  for (const v of ["", null, undefined]) {
    const r = tailText(v);
    assert.equal(r.text, ""); assert.equal(r.truncated, false); assert.equal(r.lines, 0);
  }
});

// ── V. 버전 표시 · 재시도 화이트리스트 · 업데이트 문구 (#1541 갭) ───────────────
t("V1 버전은 앱과 키트를 **따로** 적는다 — 합치면 어느 쪽이 낡았는지 못 가린다", () => {
  assert.equal(versionLabel({ appVersion: "0.1.317", kitVersion: "abc123" }), "앱 0.1.317 · 키트 abc123");
  assert.equal(versionLabel({ appVersion: "0.1.317" }), "앱 0.1.317 · 키트 미설치");
  assert.equal(versionLabel({}), "앱 알 수 없음 · 키트 미설치");
});

t("V2 트레이에 버전 줄이 있고 **누를 수 없다**(정보 항목)", () => {
  const item = trayMenuModel({ cliFound: true, loggedIn: true, kitInstalled: true, appVersion: "1.2.3" })
    .find((m) => m.id === "version");
  assert.ok(item, "버전 항목이 없다");
  assert.equal(item.enabled, false);
  assert.match(item.label, /1\.2\.3/);
});

// V3 는 지웠다(#5965 2026-12-07 «창은 하나») — 재시도 목록(RETRYABLE_KINDS)은 설치 창의 [다시 시도] 단추를 위한 것이었고 그 창과 함께 없어졌다.
//  실패한 작업은 워크스페이스 화면의 «이 컴퓨터 설정» 에서 사람이 같은 단추를 다시 누른다(채널마다 고정 동작 하나 — CB13).

t("V4 로그아웃·키트 업데이트 argv — 로그아웃은 게이트웨이 인자를 받지 않는다", () => {
  assert.deepEqual(argvFor("logout", { gateway: "https://x.example" }), ["logout"]);
  assert.deepEqual(argvFor("update", {}), ["update"]);
});

t("V5 업데이트 상태 문구 — reason 마다 다르고, '구조적 불가'와 '지금은 안 함'을 갈라 말한다", () => {
  const seen = new Set();
  for (const r of ["ok", "opt-out", "dev-run", "no-publish-config", "mac-unsigned"]) {
    const s = updateStatusNote(r);
    assert.ok(s && s.length > 5, r);
    assert.ok(!seen.has(s), `문구가 겹친다: ${r}`);
    seen.add(s);
  }
  assert.match(updateStatusNote("mac-unsigned"), /서명/);
  assert.match(updateStatusNote("dev-run"), /개발/);
  assert.ok(updateStatusNote("듣도보도못한값").length > 0, "모르는 reason 도 문구를 준다");
});

// ── Z. 릴리스 배선 — 자동 업데이트가 조용히 죽는 두 자리 (#1541) ──────────────────
// 둘 다 "빌드는 성공하고 설치도 되는데 그 뒤로 아무도 새 버전을 못 받는" 부류라 실행으로는 안 드러난다.
//  릴리스를 낸 뒤 몇 달 있다 알게 되는 종류의 고장이므로 여기서 못박는다.
{
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"));
  const wf = readFileSync(fileURLToPath(new URL("../../.github/workflows/release-desktop.yml", import.meta.url)), "utf8");

  t("Z1 ★ publish 대상이 실제 레포다 — 개명된 옛 이름이면 업데이터가 없는 곳을 본다", () => {
    const pub = (pkg.build && pkg.build.publish) || [];
    assert.equal(pub.length, 1, "publish 항목이 정확히 하나여야 한다");
    assert.equal(pub[0].provider, "github");
    assert.equal(pub[0].owner, "livewithlively");
    // 레포는 2026-08-02 공개 전환 때 context-ontology → lively 로 개명됐다. 옛 이름이 남아 있으면
    //  electron-updater 가 존재하지 않는 레포의 릴리스를 조회한다(실제로 그 상태로 있었다).
    assert.equal(pub[0].repo, "lively", "레포 개명(context-ontology→lively)이 반영되지 않았다");
  });

  t("Z3 ★ 빈 서명 시크릿을 electron-builder 에 넘기지 않는다 — mac 빌드가 통째로 실패한다", () => {
    // GitHub Actions 는 없는 시크릿을 **빈 문자열 env** 로 넘긴다. electron-builder 는 CSC_LINK 가 정의돼
    //  있으면 인증서 '파일 경로' 로 보고 열려 하므로 빈 값이면 projectDir 을 가리켜 `not a file` 로 죽는다.
    //  실측 A/B(같은 맥): 빈 문자열 → EXIT 1 · unset → EXIT 0. 시크릿이 없어도 미서명으로 빌드되는 게 계약이다.
    const macStep = wf.split("빌드 (mac)")[1].split("- name: 서명 유효성")[0];
    assert.match(macStep, /unset "\$v"/, "빈 서명 env 를 unset 하지 않는다");
    for (const v of ["CSC_LINK", "APPLE_API_KEY", "APPLE_ID"]) {
      assert.ok(macStep.includes(v), `${v} 가 정리 대상 목록에 없다`);
    }
    // 러너에 남의 인증서가 있어도 그걸로 서명하지 않는다 — 종전엔 키체인 자동탐색을 꺼서 지켰고,
    //  지금은 **신원을 ad-hoc 으로 명시 고정**해 지킨다(Z4). 둘 중 하나는 반드시 있어야 한다.
    assert.ok(/CSC_IDENTITY_AUTO_DISCOVERY=false/.test(macStep) || /-c\.mac\.identity=-/.test(macStep),
      "인증서 부재 시 서명 신원이 열려 있다 — 러너의 아무 인증서로 서명될 수 있다");
  });

  t("Z4 ★ 인증서가 없어도 mac 은 ad-hoc 으로 **다시 봉인**한다 — 안 하면 '손상됨' 하드블록", () => {
    // 실측(2026-08-11, v0.1.321): identity 미설정 + 인증서 부재 → electron-builder 가 서명을 통째로 스킵한다
    //  (ad-hoc 자동 폴백 없음). 그러면 Electron 바이너리의 linker-signed 서명이 그대로 남아 무효가 되고
    //  (app.asar 주입 + 실행파일 개명으로 봉인이 깨진다), 내려받은 사용자는 우회 버튼조차 없는
    //  "손상되었기 때문에 열 수 없습니다" 를 본다. ad-hoc 재봉인 후엔 단순 rejected(우클릭▸열기 가능).
    const macStep = wf.split("빌드 (mac)")[1].split("- name: 서명 유효성")[0];
    assert.match(macStep, /-c\.mac\.identity=-/, "인증서 없을 때 ad-hoc 재봉인을 하지 않는다");
    // ad-hoc + hardenedRuntime 은 라이브러리 검증에 걸려 앱이 안 뜬다 — 그 조합을 만들면 안 된다.
    assert.match(macStep, /-c\.mac\.hardenedRuntime=false/, "ad-hoc 인데 hardenedRuntime 을 끄지 않는다");
    // 배포 의도는 package.json 에 남아 있어야 한다(진짜 인증서가 들어오면 그 경로로 간다).
    assert.equal(pkg.build.mac.hardenedRuntime, true, "package.json 의 배포 설정까지 낮추면 공증 때 되돌려야 한다");
    assert.ok(!("identity" in pkg.build.mac), "identity 를 package.json 에 박으면 진짜 인증서를 무시하게 된다");
    // 그리고 **유효한지 실제로 확인**하는 스텝이 있어야 한다 — 빌드 성공은 서명 유효를 뜻하지 않는다.
    assert.match(wf, /codesign --verify --deep --strict/, "서명 유효성 검증 스텝이 없다");
  });

  t("Z2 ★ 릴리스 버전은 태그에서 온다 — package.json 에 박힌 값이 산출물로 나가면 안 된다", () => {
    // electron-builder 는 package.json.version 으로 산출물 이름과 latest*.yml 을 만든다. 그 값이 고정이면
    //  릴리스를 몇 번을 내도 업데이터가 보는 버전이 안 올라가 '이미 최신'으로 판정한다.
    assert.match(wf, /GITHUB_REF_NAME#v/, "태그에서 버전을 뽑는 스텝이 없다");
    assert.match(wf, /j\.version = process\.argv\[1\]/, "뽑은 버전을 package.json 에 쓰지 않는다");
    // 순서 불변식: npm ci 뒤여야 한다(먼저 바꾸면 package-lock 과 어긋나 npm ci 가 거부한다).
    assert.ok(wf.indexOf("npm ci") < wf.indexOf("GITHUB_REF_NAME#v"), "버전 스탬프가 npm ci 보다 앞에 있다");
    // 스탬프 스텝보다 빌드가 뒤여야 한다 — 앞이면 옛 버전으로 굽는다.
    assert.ok(wf.indexOf("GITHUB_REF_NAME#v") < wf.indexOf("electron-builder --win"), "빌드가 버전 스탬프보다 앞에 있다");
  });
}

// ── Z5/Z6. 업데이트 자산 이름 — 매니페스트와 실제 자산이 **같은 이름**이어야 한다 (#1541) ────────
// 실측(2026-08-18, 사용자 Windows · 앱 0.1.320): "Cannot download …/Lively-Setup-0.1.323.exe, status 404".
//  자산은 있었다 — `Lively.Setup.0.1.323.exe` 로. NSIS 기본 이름(공백)을 우리가 action-gh-release 로 그대로 올리면
//  GitHub 이 공백을 점으로 바꾸고, electron-updater 는 latest.yml 의 이름에서 공백을 하이픈으로 바꿔 요청한다.
//  둘은 영영 못 만난다 → 그 사용자는 영영 업데이트를 못 받는다. 이번엔 그 업데이트가 EINVAL(0.1.321) 수정이라 잠금이었다.
{
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"));
  const wf = readFileSync(fileURLToPath(new URL("../../.github/workflows/release-desktop.yml", import.meta.url)), "utf8");
  // 패턴 → 예시 이름(electron-builder 매크로 치환). 검사 대상은 리터럴 부분이다.
  const expand = (pat) => String(pat).replace(/\$\{productName\}/g, "Lively").replace(/\$\{version\}/g, "0.1.0")
    .replace(/\$\{ext\}/g, "exe").replace(/\$\{arch\}/g, "x64").replace(/\$\{[a-zA-Z]+\}/g, "x");

  t("Z5 ★ NSIS 산출물 이름을 명시한다 — 기본값(공백)이면 GitHub 자산과 latest.yml 이 갈려 404", () => {
    const name = pkg.build && pkg.build.nsis && pkg.build.nsis.artifactName;
    assert.ok(name, "nsis.artifactName 이 없다 — electron-builder 기본값은 `${productName} Setup ${version}.${ext}`(공백)이다");
    assert.ok(!/\s/.test(name), `nsis.artifactName 에 공백: ${name}`);
    assert.match(expand(name), GITHUB_SAFE, `치환 후 이름에 GitHub 이 바꾸는 문자: ${expand(name)}`);
    assert.match(expand(name), /\.exe$/, "확장자는 ${ext} 로 끝나야 업데이터가 설치기로 인식한다");
    // Setup 이 이름에 남아야 한다 — 사람이 릴리스 페이지에서 '설치기'를 알아보는 단서다(mac zip·dmg 와 구분).
    assert.match(name, /Setup/, "설치기 이름에 Setup 표기가 없다");
    // mac/linux 는 electron-builder 기본값이 이미 공백 없음(`${productName}-${version}-${arch}.${ext}`) — 덮어썼다면 그것도 안전해야 한다.
    for (const k of ["mac", "linux", "dmg", "appImage"]) {
      const v = pkg.build && pkg.build[k] && pkg.build[k].artifactName;
      if (v) assert.match(expand(v), GITHUB_SAFE, `${k}.artifactName 이 GitHub-불안전: ${v}`);
    }
  });

  t("Z6 매니페스트 검증기 — 엣지 표", () => {
    const files = ["Lively-Setup-0.1.324.exe", "Lively-Setup-0.1.324.exe.blockmap", "latest.yml", "Lively-0.1.324-arm64-mac.zip", "Lively-0.1.324-arm64.dmg"];
    // ① 정상: 이름 일치 + 안전 → 문제 없음
    assert.deepEqual(manifestProblems("version: 0.1.324\nfiles:\n  - url: Lively-Setup-0.1.324.exe\n    sha512: x\npath: Lively-Setup-0.1.324.exe\n", files), []);
    // ② ★ 이번 사고: 로컬엔 파일이 **있는데** 이름에 공백 — GitHub 이 바꾼다 → 반드시 잡아야 한다
    const spaced = manifestProblems("path: Lively Setup 0.1.324.exe\n", ["Lively Setup 0.1.324.exe", "Lively Setup 0.1.324.exe.blockmap"]);
    assert.equal(spaced.length, 1, `공백 이름을 못 잡았다: ${JSON.stringify(spaced)}`);
    assert.match(spaced[0], /공백/);
    // ③ 매니페스트가 없는 파일을 가리킴(빌드 산출물 이름 ≠ 매니페스트 이름 — 정확히 0.1.323 의 상태)
    const missing = manifestProblems("path: Lively-Setup-0.1.324.exe\n", ["Lively Setup 0.1.324.exe"]);
    assert.ok(missing.some((p) => /release\/ 에 없다/.test(p)), JSON.stringify(missing));
    // ④ 새 헬퍼의 빈 입력: 참조가 0건이면 그 자체가 문제(업데이터가 받을 게 없다) — 통과시키면 안 된다
    assert.ok(manifestProblems("", files).length >= 1, "빈 매니페스트를 통과시켰다");
    assert.ok(manifestProblems("version: 0.1.324\n", files).length >= 1, "url/path 없는 매니페스트를 통과시켰다");
    // ⑤ GitHub 이 바꾸는 다른 문자(괄호·한글) — 공백이 아니어도 잡는다
    assert.ok(manifestProblems("path: Lively(1).exe\n", ["Lively(1).exe"]).length >= 1);
    // ⑥ 여러 파일(mac: zip + dmg) 전부 있으면 통과 · 하나만 빠져도 실패
    const mac = "files:\n  - url: Lively-0.1.324-arm64-mac.zip\n  - url: Lively-0.1.324-arm64.dmg\npath: Lively-0.1.324-arm64-mac.zip\n";
    assert.deepEqual(manifestProblems(mac, files), []);
    assert.ok(manifestProblems(mac, files.filter((f) => !/dmg$/.test(f))).length >= 1, "dmg 누락을 못 잡았다");
    // ⑦ ★ 차등 다운로드 재료 — Windows 설치기 옆에 .blockmap 이 없으면 업데이트마다 100MB 전체를 받는다(실측 3분+ 침묵). 실패로 막는다.
    const noBm = manifestProblems("path: Lively-Setup-0.1.324.exe\n", ["Lively-Setup-0.1.324.exe"]);
    assert.ok(noBm.some((p) => /blockmap/.test(p)), `exe 옆 blockmap 부재를 못 잡았다: ${JSON.stringify(noBm)}`);
    // mac zip 은 강제하지 않는다(미서명이라 mac 자동 업데이트가 꺼져 있다) — zip 만 있고 blockmap 없어도 통과
    assert.deepEqual(manifestProblems("path: Lively-0.1.324-arm64-mac.zip\n", ["Lively-0.1.324-arm64-mac.zip"]), []);
    // 워크플로가 blockmap 을 **올린다** — 검사만 하고 안 올리면 업데이터는 여전히 404 를 받는다
    assert.match(wf, /desktop\/release\/\*\.blockmap/, "릴리스 업로드 목록에 *.blockmap 이 없다");
    // 파서: url/path 만 읽고 sha512·size 같은 다른 키는 무시한다
    assert.deepEqual(manifestRefs("path: a.exe\nsha512: b\nfiles:\n  - url: c.exe\n    size: 1\n"), ["a.exe", "c.exe"]);
    // 배선: 워크플로에 검증 스텝이 **빌드 뒤·업로드 앞**에 있어야 한다 — 없으면 이 함수는 CI 에서 아무것도 안 본다
    assert.match(wf, /verify-update-manifest\.mjs/, "워크플로에 매니페스트 검증 스텝이 없다");
    assert.ok(wf.indexOf("electron-builder --win") < wf.indexOf("verify-update-manifest.mjs"), "검증이 빌드보다 앞이다");
    assert.ok(wf.indexOf("verify-update-manifest.mjs") < wf.indexOf("softprops/action-gh-release"), "검증이 업로드보다 뒤다 — 막을 수 없다");
    const step = wf.split("verify-update-manifest.mjs")[0].split("- name:").pop();
    assert.ok(!/continue-on-error:\s*true/.test(step), "검증 스텝이 continue-on-error 라 실패해도 릴리스가 나간다");
  });
}

// ── Z7. 윈도우 코드서명 (#3940 · win-signing.mjs) — «서명이 유효한가» 와 «설치된 앱이 다음 업데이트를 받아들이는가» ──────
// 서명판부터 resources/app-update.yml 에 publisherName 이 박히고, electron-updater 는 **다음** 설치기의 서명자를 그 이름과
//  대조한다. 비면 검사가 조용히 꺼지고, 틀리면 첫 서명판을 깐 사용자는 그 뒤 업데이트를 영영 못 받는다. 우리 CN 은 한글이라
//  실제 대조는 Windows 러너에서 electron-updater 의 함수로 하고(verify), 여기선 판정 규칙과 배선을 못박는다.
{
  const { withAzureSigning, signatureProblems, publisherProblems, signingTargets, gateMode } = await import("../win-signing.mjs");
  const wf = readFileSync(fileURLToPath(new URL("../../.github/workflows/release-desktop.yml", import.meta.url)), "utf8");
  const WANT = "CN=라이블리, O=라이블리";
  const CREDS = { AZURE_TENANT_ID: "tenant", AZURE_CLIENT_ID: "client", AZURE_CLIENT_SECRET: "secret" };
  const SIGN = { WIN_SIGN_ENDPOINT: "https://krc.codesigning.azure.net", WIN_SIGN_ACCOUNT: "lively", WIN_SIGN_PROFILE: "livelydesktop", WIN_SIGN_PUBLISHER: WANT };
  const basePkg = () => ({ name: "lively-desktop", version: "0.1.0", build: { appId: "io.lvly.desktop", productName: "Lively", win: { target: ["nsis"], signtoolOptions: {} }, nsis: { oneClick: true } } });

  t("Z7a 설정 끼우기 — 자격이 전부 있을 때만, 값은 그대로, 입력은 안 건드린다", () => {
    // A1 전부 있음 → 4필드가 값 그대로 · signtool 설정 빠짐 · 나머지 보존 · 입력 불변
    const pkg = basePkg();
    const before = JSON.stringify(pkg);
    const next = withAzureSigning(pkg, { ...CREDS, ...SIGN });
    assert.deepEqual(next.build.win.azureSignOptions, { endpoint: "https://krc.codesigning.azure.net", codeSigningAccountName: "lively", certificateProfileName: "livelydesktop", publisherName: WANT });
    assert.ok(!("signtoolOptions" in next.build.win), "signtool 설정이 남았다 — azureSignOptions 와 같이 쓰지 않는다");
    assert.deepEqual(next.build.win.target, ["nsis"], "win 의 다른 설정이 사라졌다");
    assert.deepEqual(next.build.nsis, { oneClick: true }, "win 밖의 설정이 바뀌었다");
    assert.equal(next.build.productName, "Lively");
    assert.equal(JSON.stringify(pkg), before, "입력 package.json 을 바꿨다");
    // A2 자격 env 자체가 없음(포크·로컬 빌드) → 끼우지 않는다
    assert.equal(withAzureSigning(basePkg(), { ...SIGN }), null);
    // A3 ★ GitHub 은 없는 시크릿을 빈 문자열로 넘긴다 — 빈 값·공백은 «없음» 이다
    assert.equal(withAzureSigning(basePkg(), { AZURE_TENANT_ID: "", AZURE_CLIENT_ID: "", AZURE_CLIENT_SECRET: "  ", ...SIGN }), null);
    // A4 일부만 → 실패(조용히 무서명으로 나가면 안 된다)
    assert.throws(() => withAzureSigning(basePkg(), { ...CREDS, AZURE_CLIENT_SECRET: "", ...SIGN }), /일부만/);
    // A5 자격은 있는데 서명 대상 설정이 빠짐 → 실패
    assert.throws(() => withAzureSigning(basePkg(), { ...CREDS, ...SIGN, WIN_SIGN_PUBLISHER: "" }), /WIN_SIGN_PUBLISHER/);
    assert.throws(() => withAzureSigning(basePkg(), { ...CREDS, ...SIGN, WIN_SIGN_ENDPOINT: undefined }), /WIN_SIGN_ENDPOINT/);
    // A6 값을 정규화하지 않는다 — 들어온 그대로가 app-update.yml 에 박혀야 게이트가 차이를 본다
    const nfd = WANT.normalize("NFD");
    assert.equal(withAzureSigning(basePkg(), { ...CREDS, ...SIGN, WIN_SIGN_PUBLISHER: nfd }).build.win.azureSignOptions.publisherName, nfd);
  });

  t("Z7b 서명 판독 — Valid 이고 타임스탬프가 있어야 통과", () => {
    const good = { Status: "Valid", StatusMessage: "Signature verified.", Timestamped: true };
    assert.deepEqual(signatureProblems(good), []);                                                               // B1
    assert.ok(signatureProblems({ Status: "NotSigned", StatusMessage: "", Timestamped: false }).length >= 1, "무서명을 통과시켰다");  // B2
    assert.ok(signatureProblems({ ...good, Status: "HashMismatch" }).length >= 1, "해시 불일치를 통과시켰다");        // B3
    // B4 ★ 타임스탬프가 없으면 막는다 — Artifact Signing 인증서는 3일짜리라 사흘 뒤 그 서명은 무효가 된다
    const noTs = signatureProblems({ ...good, Timestamped: false });
    assert.equal(noTs.length, 1, JSON.stringify(noTs));
    assert.match(noTs[0], /타임스탬프/);
    assert.ok(signatureProblems(null).length >= 1, "판독 실패를 통과시켰다");                                        // B5
    assert.ok(signatureProblems({}).length >= 1, "상태가 빈 판독을 통과시켰다");
  });

  t("Z7c 게시자 이름 — 비었거나 끼운 값과 한 글자라도 다르면 막는다", () => {
    assert.deepEqual(publisherProblems([WANT], WANT), []);                                                       // C1
    assert.deepEqual(publisherProblems(WANT, WANT), [], "문자열 하나로 적혀도 같은 이름이다");                        // C2
    // C3 ★ 비면 설치된 앱이 다음 업데이트의 서명을 **검사하지 않는다**(NsisUpdater: publisherName == null → 건너뜀)
    assert.match(publisherProblems(undefined, WANT).join(" "), /검사하지 않는다/);
    assert.ok(publisherProblems(null, WANT).length >= 1, "null 을 통과시켰다");
    assert.ok(publisherProblems([], WANT).length >= 1, "빈 목록을 통과시켰다");                                        // C4
    assert.ok(publisherProblems([""], WANT).length >= 1, "빈 이름을 통과시켰다");
    assert.ok(publisherProblems(["CN=라이블리,O=라이블리"], WANT).length >= 1, "공백 차이를 같은 이름으로 봤다");         // C5
    assert.ok(publisherProblems([WANT.normalize("NFD")], WANT).length >= 1, "NFD 자모 분리를 같은 이름으로 봤다");      // C6
    assert.deepEqual(publisherProblems(["CN=옛 이름", WANT], WANT), [], "여러 이름 중 하나면 된다");                  // C7
    assert.deepEqual(publisherProblems(["CN=아무거나"], ""), [], "끼운 값이 없으면 존재만 본다");                      // C8
  });

  t("Z7d 검사 대상 — 설치기와 앱 exe 를 보고, blockmap·언인스톨러·다른 제품은 섞지 않는다", () => {
    const rel = ["Lively-Setup-0.1.0.exe", "Lively-Setup-0.1.0.exe.blockmap", "latest.yml", "__uninstaller-nsis-lively-desktop.exe", "Other-Setup-1.0.0.exe", "win-unpacked"];
    assert.deepEqual(signingTargets(rel, ["Lively.exe", "resources", "ffmpeg.dll"], "Lively"), { installers: ["Lively-Setup-0.1.0.exe"], app: ["win-unpacked/Lively.exe"] });  // D1·D2
    assert.deepEqual(signingTargets(rel, ["resources"], "Lively").app, [], "앱 exe 가 없는데 대상에 넣었다");          // D3
    assert.deepEqual(signingTargets(undefined, undefined, "Lively"), { installers: [], app: [] });               // D4
  });

  t("Z7e 게이트 모드 — 자격은 있는데 설정이 안 끼워졌으면 통과시키지 않는다", () => {
    const opts = { publisherName: WANT };
    for (const clientId of [undefined, "", "   "]) {
      assert.equal(gateMode({ clientId, azureSignOptions: undefined }), "skip", `clientId=${JSON.stringify(clientId)} 인데 건너뛰지 않았다`);  // E1
    }
    assert.equal(gateMode({ clientId: "client", azureSignOptions: opts }), "verify");                            // E2
    assert.equal(gateMode({ clientId: "client", azureSignOptions: undefined }), "misconfigured", "무서명 설치본이 서명된 척 나간다");  // E3
    assert.equal(gateMode({ clientId: undefined, azureSignOptions: opts }), "verify", "설정이 끼워졌으면 자격과 무관하게 본다");      // E4
  });

  t("Z7f ★ 배선 — 끼우기는 빌드 직전 같은 스텝, 게이트는 빌드 뒤·업로드 앞에서 실패하면 막는다", () => {
    // F1 package.json 에 박으면 자격 없는 빌드(포크·로컬 dist:win)가 서명 단계에서 죽는다
    const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8"));
    assert.ok(!(pkg.build.win && pkg.build.win.azureSignOptions), "package.json 에 azureSignOptions 가 박혀 있다");
    // F2 ⚠ 존재를 먼저 단언한다 — 위치만 비교하면 스텝이 없을 때 indexOf 가 -1 이라 통과한다(CL5 교훈)
    const at = (s) => { const i = wf.indexOf(s); assert.ok(i >= 0, `워크플로에 «${s}» 가 없다`); return i; };
    const configureAt = at("node win-signing.mjs configure");
    const buildAt = at("electron-builder --win");
    const verifyAt = at("node win-signing.mjs verify");
    const uploadAt = at("softprops/action-gh-release");
    assert.ok(configureAt < buildAt && buildAt < verifyAt && verifyAt < uploadAt, "순서가 끼우기 → 빌드 → 게이트 → 업로드가 아니다");
    assert.ok(!wf.slice(configureAt, buildAt).includes("- name:"), "끼우기가 빌드와 다른 스텝이다");
    // F3 게이트 스텝은 실패를 삼키지 않는다
    const gateStep = wf.slice(0, verifyAt).split("- name:").pop();
    assert.match(gateStep, /^\s*서명 유효성 \(win\)/, "게이트가 «서명 유효성 (win)» 스텝에 있지 않다");
    assert.ok(!/continue-on-error:\s*true/.test(gateStep), "게이트가 continue-on-error 라 실패해도 릴리스가 나간다");
    // F4 빌드 스텝 env — 비밀 전달 · 엔드포인트는 계정 리전 · 게시자 이름은 인증서 주체의 CN·O 만
    const buildStep = wf.slice(0, buildAt).split("- name:").pop();
    assert.match(buildStep, /AZURE_CLIENT_SECRET:\s*\$\{\{\s*secrets\.AZURE_CLIENT_SECRET\s*\}\}/, "빌드 스텝에 서비스 주체 비밀이 안 간다");
    assert.match(buildStep, /WIN_SIGN_ENDPOINT:\s*https:\/\/krc\.codesigning\.azure\.net\s*$/m, "엔드포인트가 계정 리전(Korea Central)과 다르다 — 403");
    const pub = /WIN_SIGN_PUBLISHER:\s*"([^"]*)"/.exec(buildStep);
    assert.ok(pub, "빌드 스텝에 WIN_SIGN_PUBLISHER 가 없다");
    // 인증서 주체(Certificate Subject Preview)에서 옮긴 값이다. 바꾸려면 인증서 주체를 다시 확인하고 이 단언도 같이 바꿔라.
    assert.equal(pub[1], WANT, "게시자 이름이 인증서 주체의 CN·O 와 다르다 — 서명판 사용자의 업데이트가 끊긴다");
  });
}
{
  const { powershellEnv } = await import("../win-signing.mjs");

  t("Z7g PowerShell 판독 환경 — PSModulePath 를 물려주지 않는다(대소문자 무관), 나머지는 그대로", () => {
    // 실측 run 34820230010: pwsh 스텝에서 powershell.exe(5.1)를 부르자 7 의 모듈 경로를 물려받아 Get-AuthenticodeSignature 를 못 실었다
    const env = { PSModulePath: "C:\\Program Files\\PowerShell\\7\\Modules", Path: "C:\\Windows\\System32", SystemRoot: "C:\\Windows" };
    const before = JSON.stringify(env);
    assert.deepEqual(powershellEnv(env), { Path: "C:\\Windows\\System32", SystemRoot: "C:\\Windows" });              // G1
    assert.deepEqual(powershellEnv({ psmodulepath: "a", PSMODULEPATH: "b", Other: "z" }), { Other: "z" }, "대소문자가 다른 키가 남았다");  // G2
    assert.equal(JSON.stringify(env), before, "입력 env 를 바꿨다");                                                  // G3
    // G4 배선 — 함수만 있고 판독이 안 쓰면 CI 에서 같은 실패가 난다
    const src = readFileSync(fileURLToPath(new URL("../win-signing.mjs", import.meta.url)), "utf8");
    assert.match(src, /execFileSync\("powershell\.exe"[^)]*env:\s*powershellEnv\(process\.env\)/, "서명 판독이 PSModulePath 를 뺀 환경으로 powershell.exe 를 부르지 않는다");
  });
}

// ── Z7h. 산출물 실행 검증 (#3938 · verify-packaged.mjs) — «만든 앱이 실제로 뜨는가» ──────────────────────────────
// 이 검증은 도입 뒤 넉 달 동안 릴리스에서 한 번도 돌지 않았다: 잡이 깔지 않는 모듈(루트의 ws)을 찾다 죽었고, 스텝이
//  continue-on-error 라 초록으로 찍혔다. 안 도는 사이 판정 하나(cliFound)는 앱이 더는 주지 않는 값이 됐다.
//  그래서 세 가지를 PR 에서 못박는다 — 판정이 틀린 것을 잡는가 · 판정이 읽는 값을 지금 앱이 주는가 · 릴리스를 실제로 막는가.
{
  const { judgePackaged, findPackagedApp } = await import("../verify-packaged.mjs");
  const { mkdirSync, writeFileSync, symlinkSync } = await import("node:fs");
  const { dirname } = await import("node:path");
  const { spawnSync } = await import("node:child_process");
  const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8").replace(/\r\n/g, "\n");
  const V = "0.1.460";
  const good = () => ({ title: "라이블리", bg: "rgb(255, 255, 255)", preload: "function", signin: { screen: "start", appVersion: V }, ver: `버전 ${V}` });
  const codeOnly = (s) => s.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
  const failed = (facts, v = V) => judgePackaged(facts, v).filter((c) => !c.ok).map((c) => c.id);

  t("Z7h1 ★ 판정 — 멀쩡하면 전부 통과, 하나가 깨지면 그 하나를 짚는다", () => {
    assert.deepEqual(failed(good()), []);
    assert.deepEqual(failed({ ...good(), title: "" }), ["html"], "렌더러 HTML 이 빠진 앱");
    assert.deepEqual(failed({ ...good(), bg: "rgba(0, 0, 0, 0)" }), ["css"], "CSS 가 빠진 앱");
    assert.deepEqual(failed({ ...good(), preload: "undefined" }), ["preload"]);
    assert.deepEqual(failed({ ...good(), signin: null }), ["ipc"], "메인이 답하지 않는 앱");
    assert.deepEqual(failed({ ...good(), signin: { screen: "start", appVersion: "0.1.459" } }), ["ipc"], "다른 판을 재고 통과했다");
    assert.deepEqual(failed({ ...good(), ver: "" }), ["screen"], "렌더러 JS 가 안 돈 앱(화면에 버전이 안 그려진다)");
    assert.deepEqual(failed({ ...good(), ver: "버전 0.1.4600" }), ["screen"], "버전이 앞부분만 같다");
  });

  t("Z7h2 ★ 못 읽은 것은 통과가 아니다 — 값이 없거나 빈 판정은 전부 실패다", () => {
    for (const nothing of [null, undefined, {}]) assert.equal(failed(nothing).length, judgePackaged(good(), V).length, JSON.stringify(nothing));
    assert.ok(failed({ ...good(), signin: { screen: "start" }, ver: "버전 undefined" }, undefined).includes("ipc"), "견줄 버전이 없는데 통과했다");
  });

  t("Z7h3 산출물 찾기 — 세 OS 의 폴더 꼴, 없으면 null", () => {
    const dir = mkdtempSync(join(tmpdir(), "rel-"));
    const put = (p) => { mkdirSync(dirname(join(dir, p)), { recursive: true }); writeFileSync(join(dir, p), ""); };
    try {
      assert.equal(findPackagedApp(join(dir, "없는-폴더")), null);
      for (const [os, p] of [["mac", "mac-universal/Lively.app/Contents/MacOS/Lively"], ["win", "win-unpacked/Lively.exe"], ["linux", "linux-unpacked/lively-desktop"]]) {
        const rel = join(dir, os);
        mkdirSync(rel, { recursive: true }); writeFileSync(join(rel, "latest.yml"), "");
        assert.equal(findPackagedApp(rel), null, `${os}: 앱이 없는데 찾았다고 한다`);
        put(`${os}/${p}`);
        assert.equal(findPackagedApp(rel), join(rel, ...p.split("/")));
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  t("Z7h4 ★ 판정이 읽는 값을 지금 앱이 준다 — 앱을 바꾸면 릴리스 날이 아니라 여기서 안다", () => {
    const html = read("../renderer/index.html"), js = read("../renderer/app.js"), main = read("./main.mjs"), pre = read("../preload/preload.cjs");
    const title = /<title>([^<]*)<\/title>/.exec(html);
    assert.ok(title && !failed({ ...good(), title: title[1] }).length, "창 제목이 판정과 다르다");
    assert.match(html, /id="ver"/, "버전 칸(#ver)이 없다");
    assert.ok(js.includes('$("ver").textContent = view.appVersion ? `버전 ${view.appVersion}` : "";'), "버전을 그리는 줄이 바뀌었다 — verify-packaged.mjs 의 screen 판정도 함께 고칠 것");
    assert.match(pre, /getState: \(\) => ipcRenderer\.invoke\(IPC\.GET_STATE\)/);
    assert.match(main, /ipcMain\.handle\(IPC\.GET_STATE, \(\) => \(\{ signin: signinPayload\(\) \}\)\)/, "getState 의 꼴이 바뀌었다 — verify-packaged.mjs 의 ipc 판정도 함께 고칠 것");
    assert.match(main, /const signinPayload = \(\) => \(\{ \.\.\.signinView, appVersion: safeAppVersion\(\)/);
    assert.match(main, /let signinView = \{ screen: "start"/);
  });

  t("Z7h5 ★ 배선 — 빌드 뒤 · 업로드 앞에서 돌고, 실패를 삼키지 않고, 잡이 깔지 않는 모듈을 찾지 않는다", () => {
    const wf = read("../../.github/workflows/release-desktop.yml");
    const at = (s) => { const i = wf.indexOf(s); assert.ok(i >= 0, `워크플로에 «${s}» 가 없다`); return i; };
    const runAt = at("run: node verify-packaged.mjs");
    assert.ok(at("electron-builder --mac") < runAt && at("electron-builder --win") < runAt && runAt < at("softprops/action-gh-release"), "순서가 빌드 → 실행 검증 → 업로드가 아니다");
    // 스텝은 다음 스텝 앞까지 통째로 본다 — run 줄 **뒤**에 온 설정도 같은 스텝이다. 설명 주석은 뺀다.
    const step = codeOnly(wf.slice(wf.lastIndexOf("      - name:", runAt)).split(/\n      - /)[0]);
    assert.match(step, /^      - name: 산출물 실행 검증/);
    assert.ok(!/continue-on-error/.test(step), "실행 검증이 실패를 삼킨다 — 안 뜨는 앱이 초록으로 나간다");
    assert.match(step, /\n        run: node verify-packaged\.mjs\s*(?:\n|$)/, "run 줄에 다른 것이 붙었다(예: || true) — 끝값이 가려진다");
    assert.deepEqual(step.match(/^\s+if:.*$/gm).map((l) => l.trim()), ["if: matrix.name != 'linux'"], "맥 · 윈도우에서 도는 조건이 바뀌었다");
    assert.match(step, /timeout-minutes: \d+/, "앱이 멈추면 잡이 6시간 붙잡힌다");
    // 잡은 desktop/ 의 의존성만 깐다. Node 내장만 쓰면 무엇을 깔았는지와 무관하게 돈다.
    const src = read("../verify-packaged.mjs");
    const specs = [...src.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]);
    assert.ok(specs.length > 0 && specs.every((x) => x.startsWith("node:")), `Node 내장이 아닌 모듈을 쓴다: ${specs.filter((x) => !x.startsWith("node:"))}`);
    assert.ok(!/createRequire|\brequire\(/.test(src), "require 로 모듈을 찾는다");
  });

  t("Z7h6 ★ 실행하면 정말 판정까지 간다 — 산출물이 없으면 끝값 2, 링크 너머로 불러도 같다", () => {
    // 진입 가드가 어긋나면 스크립트는 아무 말 없이 0 으로 끝난다 — 릴리스에서는 «통과» 다.
    const dir = mkdtempSync(join(tmpdir(), "vp-"));
    try {
      const real = join(dir, "real"), link = join(dir, "link");
      mkdirSync(real);
      for (const f of ["verify-packaged.mjs", "package.json"]) writeFileSync(join(real, f), read(`../${f}`));
      symlinkSync(real, link, "junction");   // 윈도우에서 관리자 권한 없이 만들 수 있는 링크. 다른 OS 는 이 인자를 보지 않는다
      for (const at of [real, link]) {
        const r = spawnSync(process.execPath, [join(at, "verify-packaged.mjs")], { encoding: "utf8", timeout: 20_000 });
        assert.equal(r.status, 2, `${at === link ? "링크 너머" : "바로"}: 끝값 ${r.status} · ${r.stdout}${r.stderr}`);
        assert.match(r.stderr, /::error::.*패키지된 앱이 없다/);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
}

// ── Z8. 첫 설치 SmartScreen 경고 (#4066) — «서명 없는 DLL 도 서명한다» 와 «첫 설치는 고정된 설치 도우미로 받는다» ──────
// 버전별 설치 파일은 릴리스마다 바뀌어 SmartScreen 평판이 쌓이지 않는다(서명은 정상이었다). 첫 설치용 도우미는 한 번 만들어
//  계속 쓰는 파일이고(installer-helper/Program.cs), 받은 설치 파일을 설치된 앱의 자동 업데이트와 **같은 기준**으로 확인한다.
//  그 기준(서명자 DN 대조)은 C#(도우미)과 JS(서명 게이트) 두 벌이라, 같은 사례 표(selftest-cases.tsv)로 둘 다 묶는다.
//  행 번호(A1…J5)는 사양 엣지 표의 행이다.
{
  const W = await import("../win-signing.mjs");
  const { dibImage, icoFile } = await import("../ico.mjs");
  const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
  const helperSrc = read("../installer-helper/Program.cs");
  const helperProj = read("../installer-helper/LivelySetup.csproj");
  const helperManifest = read("../installer-helper/app.manifest");
  const cases = read("../installer-helper/selftest-cases.tsv");
  const relWf = read("../../.github/workflows/release-desktop.yml");
  const helperWf = read("../../.github/workflows/desktop-installer-helper.yml");
  const WANT = "CN=라이블리, O=라이블리";

  /** PE 머리 한 벌 — magic(PE32 0x10b / PE32+ 0x20b) · 데이터 디렉터리 수 · 인증서 테이블 크기 · PE 서명. */
  const peHead = ({ magic = 0x20b, dirs = 16, secSize = 0, len = 1024, sig = "PE\0\0" } = {}) => {
    const b = Buffer.alloc(len);
    b.write("MZ", 0, "latin1");
    const pe = 0x80;
    b.writeUInt32LE(pe, 0x3c);
    b.write(sig, pe, "latin1");
    b.writeUInt16LE(magic, pe + 24);
    const dirBase = pe + 24 + (magic === 0x10b ? 96 : 112);
    b.writeUInt32LE(dirs, dirBase - 4);
    b.writeUInt32LE(secSize ? 0x4000 : 0, dirBase + 32);
    b.writeUInt32LE(secSize, dirBase + 36);
    return b;
  };

  t("Z8a PE 서명 자리 판독 — 인증서 칸이 차 있으면 서명됨, 비었으면 서명 대상, PE 로 못 읽으면 모름", () => {
    assert.equal(W.peHasSignature(peHead({ secSize: 15608 })), true);                                             // A1 (v0.1.369 설치기의 실제 크기)
    assert.equal(W.peHasSignature(peHead()), false);                                                               // A2
    assert.equal(W.peHasSignature(peHead({ magic: 0x10b, secSize: 8 })), true, "PE32(32비트) 머리를 잘못 읽었다"); // A3
    assert.equal(W.peHasSignature(peHead({ magic: 0x10b })), false);
    assert.equal(W.peHasSignature(peHead({ dirs: 4, secSize: 99 })), false, "데이터 디렉터리가 4개면 인증서 칸(5번째)이 없다");  // A4
    assert.equal(W.peHasSignature(peHead({ dirs: 5, secSize: 99 })), true, "데이터 디렉터리가 5개면 인증서 칸이 있다");         // A5
    for (const [why, buf] of [                                                                                    // A6
      ["MZ 아님", Buffer.from("not a pe file at all, just some text bytes ......................")],
      ["PE 서명 없음", peHead({ secSize: 99, sig: "NE\0\0" })],
      ["모르는 magic", peHead({ magic: 0x107, secSize: 99 })],
      ["잘린 머리", peHead({ secSize: 99 }).subarray(0, 0xa0)],
      ["버퍼 아님", undefined],
    ]) assert.equal(W.peHasSignature(buf), null, `${why} — 서명 여부로 판정했다`);
  });

  t("Z8b 서명할 DLL — 서명 자리가 빈 DLL 만, 이름순. 이미 서명된 것·exe·판독 불가는 넣지 않는다", () => {
    // B1 Electron 43.3.0 win32-x64 배포본 실측(2026-09-17): DLL 8개 중 d3dcompiler_47·dxil 만 Microsoft 서명이 있다.
    const dist = [
      ["d3dcompiler_47.dll", true], ["dxcompiler.dll", false], ["dxil.dll", true], ["electron.exe", false],
      ["ffmpeg.dll", false], ["libEGL.dll", false], ["libGLESv2.dll", false], ["vk_swiftshader.dll", false],
      ["vulkan-1.dll", false], ["LICENSES.chromium.html", null], ["broken.dll", null],
    ].map(([name, signed]) => ({ name, signed }));
    assert.deepEqual(W.unsignedDlls(dist), ["dxcompiler.dll", "ffmpeg.dll", "libEGL.dll", "libGLESv2.dll", "vk_swiftshader.dll", "vulkan-1.dll"]);
    assert.deepEqual(W.unsignedDlls([...dist].reverse()), W.unsignedDlls(dist), "읽은 순서에 따라 설정이 달라진다 — 이름순이 아니다");
    const picked = W.unsignedDlls(dist);                                                                           // B2
    for (const no of ["d3dcompiler_47.dll", "dxil.dll", "electron.exe", "broken.dll"]) assert.ok(!picked.includes(no), `${no} 를 넣었다`);
    assert.deepEqual(W.unsignedDlls([{ name: "UPPER.DLL", signed: false }]), ["UPPER.DLL"], "대문자 확장자를 놓쳤다");  // B3
    assert.deepEqual(W.unsignedDlls(null), []);                                                                    // B4
    assert.deepEqual(W.unsignedDlls([null, { signed: false }]), []);
  });

  t("Z8c signExts 끼우기 — electron-builder 규칙으로 봐도 서명 없는 DLL 만 서명되고 Microsoft DLL 은 안 건드린다", () => {
    const pkg = { name: "d", build: { productName: "Lively", win: { target: ["nsis"], azureSignOptions: { publisherName: WANT } }, nsis: { oneClick: true } } };
    const before = JSON.stringify(pkg);
    const names = ["ffmpeg.dll", "libEGL.dll"];
    const next = W.withSignExts(pkg, names);
    assert.deepEqual(next.build.win.signExts, names);
    assert.deepEqual(next.build.win.azureSignOptions, { publisherName: WANT }, "서명 설정이 사라졌다");
    assert.deepEqual(next.build.nsis, { oneClick: true });
    assert.equal(W.withSignExts(null, names), null, "무서명 빌드에 끼웠다");                                        // C1
    assert.equal(W.withSignExts(pkg, []), pkg, "이름이 없는데 바꿨다");                                               // C2
    assert.equal(W.withSignExts(pkg, undefined), pkg, "이름 목록이 없는데 바꿨다");
    const merged = W.withSignExts({ build: { win: { signExts: [".node", "ffmpeg.dll"] } } }, names);                 // C3
    assert.deepEqual(merged.build.win.signExts, [".node", "ffmpeg.dll", "libEGL.dll"], "기존 항목을 지우거나 겹쳐 넣었다");
    assert.equal(JSON.stringify(pkg), before, "입력을 바꿨다");                                                       // C4
    // C5 app-builder-lib 26.16.1 winPackager.shouldSignFile 을 그대로 옮긴 참조 — 이름 전체를 «확장자» 자리에 넣어도 되는 근거.
    const shouldSignFile = (file, signExts) => {
      const isExe = file.endsWith(".exe");
      if (!signExts?.length) return isExe;
      if (signExts.some((ext) => file.endsWith(ext))) return true;
      if (signExts.some((ext) => ext.startsWith("!") && file.endsWith(ext.substring(1)))) return false;
      return isExe;
    };
    const exts = next.build.win.signExts;
    assert.equal(shouldSignFile("ffmpeg.dll", exts), true);
    assert.equal(shouldSignFile("libEGL.dll", exts), true);
    assert.equal(shouldSignFile("d3dcompiler_47.dll", exts), false, "Microsoft 서명 DLL 을 우리 서명으로 갈아 끼운다");
    assert.equal(shouldSignFile("dxil.dll", exts), false, "Microsoft 서명 DLL 을 우리 서명으로 갈아 끼운다");
    assert.equal(shouldSignFile("Lively.exe", exts), true, "앱 exe 서명이 빠졌다");
    // «.dll» 을 통째로 넣으면 이 규칙에선 긍정이 부정 패턴(!d3dcompiler_47.dll)보다 먼저라 막을 수 없다 — 이름으로 넣는 이유.
    assert.equal(shouldSignFile("d3dcompiler_47.dll", [".dll", "!d3dcompiler_47.dll"]), true);
  });

  t("Z8d ★ 서명자 대조 — JS(서명 게이트)와 C#(설치 도우미)이 같은 사례 표를 같은 답으로 통과한다", () => {
    const unescape = (s) => s.replace(/\\(.)/g, (_, c) => (c === "n" ? "\n" : c === "t" ? "\t" : c));
    const rows = cases.split("\n").filter((l) => l && !l.startsWith("#")).map((l) => l.split("\t").map(unescape));
    const kinds = rows.reduce((m, r) => ({ ...m, [r[0]]: (m[r[0]] || 0) + 1 }), {});
    // D2 표가 비거나 한 종류가 통째로 빠지면 양쪽 점검이 «0건 통과» 로 초록이 된다 — 개수를 먼저 못박는다.
    assert.ok(kinds.dn >= 10 && kinds.manifest >= 8 && kinds.tag >= 5 && kinds.feed >= 5, `사례 표가 줄었다: ${JSON.stringify(kinds)}`);
    assert.deepEqual(Object.keys(kinds).sort(), ["dn", "feed", "manifest", "tag"], "C# 자가 점검이 모르는 종류가 섞였다");
    for (const kind of Object.keys(kinds)) assert.match(helperSrc, new RegExp(`case "${kind}":`), `C# 자가 점검이 «${kind}» 행을 돌리지 않는다`);
    let checked = 0;
    for (const [, subject, publisher, want, note] of rows.filter((r) => r[0] === "dn")) {                          // D1
      assert.equal(String(W.subjectMatches(subject, publisher)), want, `${note} — ${subject} / ${publisher}`);
      checked++;
    }
    assert.equal(checked, kinds.dn, "dn 행을 다 돌지 않았다");
    assert.deepEqual([...W.parseDn('CN="라이블리, 주식회사", O=라이블리')], [["CN", "라이블리, 주식회사"], ["O", "라이블리"]]);
    assert.equal(W.subjectMatches(null, WANT), false);                                                              // D3
    assert.equal(W.subjectMatches("CN=라이블리", ""), false, "게시자 이름이 비었는데 맞다고 했다");
  });

  t("Z8e 서명 판정 — 도우미는 우리 서명·타임스탬프 필수, 앱 폴더는 전부 유효 + 우리 것은 타임스탬프", () => {
    const ours = { Status: "Valid", Timestamped: true, Subject: "CN=라이블리, O=라이블리, L=구로구, S=Seoul, C=KR" };
    assert.deepEqual(W.ownSignatureProblems(ours, WANT), []);                                                      // E1
    assert.match(W.ownSignatureProblems({ ...ours, Subject: "CN=Other, O=Other" }, WANT).join(" "), /게시자/);     // E2
    assert.match(W.ownSignatureProblems({ ...ours, Timestamped: false }, WANT).join(" "), /타임스탬프/);
    assert.ok(W.ownSignatureProblems({ ...ours, Status: "NotSigned", Subject: "" }, WANT).length >= 2, "무서명·서명자 없음을 둘 다 잡지 않았다");
    assert.ok(W.ownSignatureProblems(null, WANT).length >= 1);

    const ms = { Status: "Valid", Timestamped: false, Subject: "CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US" };
    const files = [
      { file: "win-unpacked/Lively.exe", ...ours },
      { file: "win-unpacked/ffmpeg.dll", ...ours },
      { file: "win-unpacked/d3dcompiler_47.dll", ...ms },
    ];
    assert.deepEqual(W.appFilesProblems(files, WANT), [], "남의 유효한 서명(타임스탬프 없음)을 막았다");          // F1
    const unsigned = W.appFilesProblems([...files, { file: "win-unpacked/vulkan-1.dll", Status: "NotSigned", Subject: "" }], WANT);
    assert.equal(unsigned.length, 1);                                                                               // F2
    assert.match(unsigned[0], /vulkan-1\.dll.*NotSigned/, "서명 없는 DLL 을 통과시켰다");
    assert.match(W.appFilesProblems([{ file: "win-unpacked/libEGL.dll", ...ours, Timestamped: false }], WANT).join(" "), /libEGL\.dll: 타임스탬프/);  // F3
    assert.match(W.appFilesProblems([{ file: "x.dll", ...ours, Status: "HashMismatch" }], WANT).join(" "), /HashMismatch/);  // F4
    assert.equal(W.appFilesProblems([], WANT).length, 1, "PE 가 하나도 없는데 통과시켰다");                          // F5
    assert.equal(W.appFilesProblems(undefined, WANT).length, 1);
    assert.equal(W.appFilesProblems([null], WANT).length, 1, "판독 실패를 통과시켰다");                                // F6
    assert.equal(W.isPeName("resources/app.node"), true);                                                          // F7
    assert.equal(W.isPeName("LIVELY.EXE"), true);
    assert.equal(W.isPeName("resources/app.asar"), false);
  });

  t("Z8f ★ 게이트 배선 — configure 가 서명 없는 DLL 을 끼우고, verify 가 앱 폴더를 전수로 막고, verify-files 가 있다", () => {
    const src = read("../win-signing.mjs");
    const between = (a, b) => {
      const i = src.indexOf(a), j = src.indexOf(b);
      assert.ok(i >= 0 && j > i, `win-signing.mjs 에서 «${a}» ~ «${b}» 구간을 못 찾았다`);
      return src.slice(i, j);
    };
    const configure = between("function configure()", "function readSignatures(");                                // G1
    assert.match(configure, /electronDistFiles\(\)/, "Electron 배포본을 읽지 않는다");
    assert.match(configure, /withSignExts\(next,\s*dlls\)/, "서명 없는 DLL 을 signExts 에 끼우지 않는다");
    assert.ok(configure.indexOf("withSignExts(") < configure.indexOf("writeFileSync(PKG"), "package.json 을 쓴 뒤에 끼운다");
    assert.match(configure, /if \(!dist\)[^\n]*return 1/, "배포본이 없을 때 조용히 넘어간다");
    const dist = between("function electronDistFiles()", "function configure()");
    assert.match(dist, /join\(pkgDir, "dist"\)/);
    assert.match(dist, /join\(HERE, "node_modules", "electron"\)/);
    assert.match(dist, /peHasSignature\(/);
    // Electron 43 은 npm ci 때 실행 파일을 받지 않는다(postinstall 없음) — 없으면 공식 install.js 로 받아야 한다(run 35188494233 실측).
    assert.match(dist, /if \(!existsSync\(dist\) && existsSync\(join\(pkgDir, "install\.js"\)\)\)/, "배포본이 없을 때 받지 않는다 — 러너에서 configure 가 멈춘다");
    assert.match(dist, /execFileSync\(process\.execPath, \[join\(pkgDir, "install\.js"\)\]/);
    const iInstall = dist.indexOf("install.js\")]"), iReaddir = dist.indexOf("readdirSync(dist)");
    assert.ok(iInstall >= 0 && iReaddir > iInstall, "받기 전에 폴더를 읽는다");
    const verify = between("async function verify()", "function verifyFiles(");                                  // G2
    assert.match(verify, /peFilesUnder\(unpacked\)/, "앱 폴더 전수 판독이 없다");
    assert.match(verify, /appFilesProblems\(reports,\s*azure\.publisherName\)/, "앱 폴더 판독 결과로 막지 않는다");
    assert.match(src, /cmd === "verify-files"\) process\.exit\(verifyFiles\(/, "도우미용 verify-files 가 없다");
    assert.match(between("function verifyFiles(", "if (process.argv[1]"), /ownSignatureProblems\(report,\s*publisher\)/);
  });

  t("Z8g ★ 설치 도우미 — 게시자·저장소가 릴리스와 같고, 확인한 뒤에만 실행하고, 권한을 요구하지 않는다", () => {
    const constant = (name) => {
      const m = new RegExp(`const string ${name} = "([^"]*)"`).exec(helperSrc);
      assert.ok(m, `Program.cs 에 ${name} 상수가 없다`);
      return m[1];
    };
    // H1 게시자 — 설치된 앱이 업데이트를 받아들이는 이름(release-desktop 의 WIN_SIGN_PUBLISHER)과 같아야 한다.
    const relPub = /WIN_SIGN_PUBLISHER:\s*"([^"]*)"/.exec(relWf);
    const helperPub = /WIN_SIGN_PUBLISHER:\s*"([^"]*)"/.exec(helperWf);
    assert.ok(relPub && helperPub, "워크플로에 WIN_SIGN_PUBLISHER 가 없다");
    assert.equal(constant("Publisher"), relPub[1], "도우미의 게시자가 릴리스 서명과 다르다 — 도우미가 모든 설치 파일을 거부한다");
    assert.equal(helperPub[1], relPub[1], "도우미 서명 확인의 게시자가 릴리스와 다르다");
    // H2 저장소 — 앱이 업데이트를 받는 곳(package.json publish)과 같은 곳의 최신 릴리스에서 받는다.
    const pub = JSON.parse(read("../package.json")).build.publish[0];
    assert.equal(constant("Owner"), pub.owner);
    assert.equal(constant("Repo"), pub.repo);
    assert.match(helperSrc, /LatestUrl = RepoUrl \+ "\/releases\/latest"/, "최신 릴리스가 아닌 곳을 본다");
    // H3 버전별 값이 없다 — 다시 빌드하지 않고 계속 쓰는 파일이다(주석은 빼고 본다).
    assert.ok(!/Lively-Setup-\d/.test(helperSrc.replace(/^\s*\/\/.*$/gm, "")), "도우미 코드에 특정 버전의 설치 파일 이름이 박혀 있다");
    // H8 최신 릴리스에 윈도우 자산이 아직 없으면(태그 직후 수 분) 직전 릴리스로 받는다 — 404 일 때만, 피드에서, 개수 상한을 두고.
    assert.match(helperSrc, /FeedUrl = RepoUrl \+ "\/releases\.atom"/);
    const fallback = helperSrc.slice(helperSrc.indexOf("static async Task<(string Tag, string Yml)> FetchManifestAsync"), helperSrc.indexOf("public static string NewWorkDir"));
    assert.ok(fallback.length > 0, "직전 릴리스로 거슬러 가는 길이 없다 — 태그 직후 실행한 사람은 설치가 실패한다");
    assert.match(fallback, /catch \(HttpStatusException first\) when \(first\.Status == 404\)/, "404 가 아닌 오류(망·서버)에서도 옛 판으로 간다");
    assert.match(fallback, /Rules\.TagsFromFeed\(feed\.Body, latest\)/);
    assert.match(fallback, /i < Config\.MaxFallbackReleases/, "거슬러 볼 개수에 상한이 없다");
    assert.match(fallback, /when \(e\.Status == 404\)/);
    assert.match(fallback, /\n\s+throw;\n/, "거슬러 볼 곳이 없을 때 처음 오류를 내지 않는다");
    assert.match(helperSrc, /MaxFallbackReleases = [1-9];/);
    assert.match(helperSrc.slice(helperSrc.indexOf("public static async Task<Prepared> PrepareAsync")), /await FetchManifestAsync\(fetcher, latest, log, ct\)/, "준비 단계가 거슬러 가는 길을 쓰지 않는다");
    // H4 받기 → sha512 대조(다르면 멈춤) → 서명 확인. 실행은 준비가 끝난 뒤다.
    const prepare = helperSrc.slice(helperSrc.indexOf("public static async Task<Prepared> PrepareAsync"), helperSrc.indexOf("public static string NewWorkDir"));
    const iDownload = prepare.indexOf("fetcher.DownloadAsync(");
    const iCompare = prepare.indexOf("string.Equals(sha, manifest.Sha512, StringComparison.Ordinal)");
    const iCheck = prepare.indexOf("Authenticode.Check(file, Config.Publisher)");
    assert.ok(iDownload >= 0 && iCompare > iDownload && iCheck > iCompare, `준비 순서가 받기 → 대조 → 서명 확인이 아니다: ${iDownload}/${iCompare}/${iCheck}`);
    assert.match(prepare.slice(iCompare, iCheck), /throw new MismatchException/, "sha512 가 달라도 멈추지 않는다");
    const start = helperSrc.slice(helperSrc.indexOf("async void Start()"), helperSrc.indexOf("void ShowError("));
    const iPrepare = start.indexOf("Pipeline.PrepareAsync(");
    const iNoInstall = start.indexOf("if (noInstall)");
    const iRun = start.indexOf("Process.Start(");
    assert.ok(iPrepare >= 0 && iNoInstall > iPrepare && iRun > iNoInstall, "확인 → 점검 모드 분기 → 실행 순서가 아니다");   // H4·H5
    assert.match(start.slice(iNoInstall, iRun), /return;/, "점검 모드가 실행 전에 끝나지 않는다");
    assert.match(start.slice(iRun), /UseShellExecute = false/, "설치 파일을 셸로 실행한다(CreateProcess 가 아니다)");     // H6
    // H7 권한·형식·자가 점검 표·DLL 검색 범위
    assert.match(helperManifest, /requestedExecutionLevel level="asInvoker"/, "관리자 권한을 요구하거나 설치 프로그램 추정(UAC)에 걸린다");
    assert.match(helperProj, /<TargetFramework>net48<\/TargetFramework>/);
    assert.match(helperProj, /<OutputType>WinExe<\/OutputType>/);
    assert.match(helperProj, /<AssemblyName>Lively-Setup<\/AssemblyName>/);
    assert.match(helperProj, /EmbeddedResource Include="selftest-cases\.tsv" LogicalName="selftest-cases\.tsv"/, "자가 점검 표가 exe 에 안 들어간다");
    assert.match(helperSrc, /GetManifestResourceStream\("selftest-cases\.tsv"\)/);
    assert.match(helperSrc, /\[assembly: DefaultDllImportSearchPaths\(DllImportSearchPath\.System32\)\]/, "옆에 놓인 DLL 을 실을 수 있다");
    assert.match(helperSrc, /SetDefaultDllDirectories\(LOAD_LIBRARY_SEARCH_SYSTEM32\)/);
  });

  t("Z8h ★ 도우미 워크플로 — 수동 실행만, 덮어쓰기는 명시, 점검을 다 통과해야 사전 릴리스에 올린다", () => {
    const on = helperWf.slice(helperWf.indexOf("\non:"), helperWf.indexOf("\npermissions:"));
    assert.ok(on.length > 0, "on: 블록을 못 찾았다");
    assert.match(on, /workflow_dispatch:/);                                                                         // I1
    assert.ok(!/\n\s+(push|pull_request|pull_request_target|schedule|release|merge_group|workflow_run|repository_dispatch):/.test(on), "수동 실행 말고도 돈다 — 다시 빌드되면 평판이 0 이 된다");
    assert.match(helperWf, /\n\s+RELEASE_TAG: win-installer\n/);                                                    // I2
    assert.match(helperWf, /\n\s+ASSET_NAME: Lively-Setup\.exe\n/);
    for (const k of ["WIN_SIGN_ENDPOINT", "WIN_SIGN_ACCOUNT", "WIN_SIGN_PROFILE"]) {                                // I3
      const a = new RegExp(`${k}:\\s*(\\S+)`).exec(relWf), b = new RegExp(`${k}:\\s*(\\S+)`).exec(helperWf);
      assert.ok(a && b && a[1] === b[1], `${k} 가 release-desktop 과 다르다: ${a && a[1]} ≠ ${b && b[1]}`);
    }
    const at = (s) => { const i = helperWf.indexOf(s); assert.ok(i >= 0, `도우미 워크플로에 «${s}» 가 없다`); return i; };
    const steps = ["- name: 게시 자리 확인", "dotnet build", "'--self-test'", "Invoke-TrustedSigning", "verify-files", "'--dry-run'", "'--no-install'", "gh release upload", "- name: 게시 확인"];
    const order = steps.map(at);                                                                                    // I4
    assert.deepEqual([...order].sort((x, y) => x - y), order, "순서가 자리 확인 → 빌드 → 자가 점검 → 서명 → 서명 확인 → 받기 점검 → 화면 점검 → 게시 → 게시 확인이 아니다");
    assert.ok(!/continue-on-error:\s*true/.test(helperWf.slice(0, at("gh release upload"))), "게시 전 점검 중 실패를 삼키는 스텝이 있다");  // I5
    for (const probe of ["'--self-test'", "'--dry-run'", "'--no-install'"]) {
      const step = helperWf.slice(at(probe), helperWf.indexOf("- name:", at(probe)));
      assert.match(step, /ExitCode -ne 0\) \{ throw/, `${probe} 점검이 종료 코드로 막지 않는다`);
    }
    const guard = helperWf.slice(at("- name: 게시 자리 확인"), at("- name: 아이콘"));                                // I6
    assert.match(guard, /if: inputs\.publish/);
    assert.match(guard, /REPLACE" != "true" \][\s\S]*?exit 1/, "이미 있는 도우미를 replace 없이 덮는다");
    const publish = helperWf.slice(at("- name: 게시 (사전 릴리스"), at("- name: 게시 확인"));
    assert.match(publish, /if: inputs\.publish/);
    assert.match(publish, /if \[ "\$REPLACE" = "true" \]; then clobber=\(--clobber\); fi/, "replace 가 아닌데도 덮을 수 있다");
    assert.equal((publish.match(/--clobber/g) || []).length, 1, "clobber 가 조건 밖에서도 쓰인다");
    const releaseCmds = [...publish.matchAll(/gh release (create|edit) [^\n]*/g)];                                  // I7
    assert.equal(releaseCmds.length, 2, "create·edit 가 둘 다 있지 않다");
    for (const m of releaseCmds) assert.match(m[0], /--prerelease/, `«최신 릴리스»가 될 수 있다: ${m[0]}`);
    assert.match(helperWf.slice(at("- name: 서명 (Azure"), at("- name: 서명 확인")), /throw "서명 자격/, "서명 자격이 없어도 계속 간다");  // I8
    assert.ok(!/installer-helper/.test(relWf), "태그 릴리스가 도우미를 건드린다");                                  // I9
  });

  t("Z8j ★ PR 마다 C# 판정 규칙도 본다 — 윈도우 CI 가 도우미를 빌드해 자가 점검하고, 서명·게시는 하지 않는다", () => {
    const testWf = read("../../.github/workflows/test.yml");
    const job = testWf.slice(testWf.indexOf("\n  test-windows:"));
    assert.ok(testWf.indexOf("\n  test-windows:") > 0, "test.yml 에 test-windows 잡이 없다");
    const i = job.indexOf("- name: 설치 도우미 빌드·자가 점검");
    assert.ok(i >= 0, "윈도우 CI 가 도우미 자가 점검을 하지 않는다 — C#·JS 규칙이 갈라져도 PR 이 초록이 된다");       // I10
    const next = job.indexOf("- name:", i + 1);
    const step = job.slice(i, next < 0 ? undefined : next);
    assert.match(step, /working-directory: desktop\/installer-helper/);
    assert.match(step, /dotnet build/);
    assert.match(step, /if \(\$LASTEXITCODE -ne 0\) \{ throw/, "빌드 실패를 막지 않는다");
    assert.match(step, /'--self-test'/);
    assert.match(step, /if \(\$p\.ExitCode -ne 0\) \{ throw/, "자가 점검 실패를 막지 않는다");
    assert.ok(!/continue-on-error:\s*true/.test(step), "자가 점검 실패를 삼킨다");
    assert.ok(!/Invoke-TrustedSigning|gh release|AZURE_|secrets\./.test(step), "PR CI 가 도우미를 서명하거나 게시한다");
  });

  t("Z8i 도우미 아이콘 — DIB 머리·픽셀 순서·마스크 경계, .ico 머리·항목·크기 경계", () => {
    const rgba = Buffer.from([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 1, 2, 3, 4]);   // 2x2: 빨강·초록 / 파랑·기타
    const dib = dibImage(2, rgba);
    assert.deepEqual([dib.readUInt32LE(0), dib.readInt32LE(4), dib.readInt32LE(8), dib.readUInt16LE(12), dib.readUInt16LE(14)], [40, 2, 4, 1, 32], "DIB 머리(높이는 XOR+AND 두 배)");  // J1
    assert.deepEqual([...dib.subarray(40, 48)], [255, 0, 0, 0, 3, 2, 1, 4], "아래 줄(원본 둘째 줄)부터 BGRA 가 아니다");
    assert.deepEqual([...dib.subarray(48, 56)], [0, 0, 255, 255, 0, 255, 0, 128]);
    assert.equal(dib.length, 40 + 2 * 2 * 4 + 4 * 2, "크기 2 의 AND 마스크가 줄마다 4바이트가 아니다");            // J2
    assert.equal(dibImage(32, Buffer.alloc(32 * 32 * 4)).length, 40 + 32 * 32 * 4 + 4 * 32, "크기 32 경계");
    assert.equal(dibImage(33, Buffer.alloc(33 * 33 * 4)).length, 40 + 33 * 33 * 4 + 8 * 33, "크기 33 은 줄마다 8바이트(32비트 경계를 넘는다)");
    assert.throws(() => dibImage(3, rgba), /맞지 않는다/);                                                          // J3
    const png = Buffer.from("89504e470d0a1a0a", "hex");
    const ico = icoFile([{ size: 2, data: dib }, { size: 256, data: png }]);                                         // J4
    assert.deepEqual([ico.readUInt16LE(0), ico.readUInt16LE(2), ico.readUInt16LE(4)], [0, 1, 2]);
    assert.deepEqual([ico[6], ico[7], ico.readUInt16LE(10), ico.readUInt16LE(12), ico.readUInt32LE(14), ico.readUInt32LE(18)], [2, 2, 1, 32, dib.length, 6 + 32]);
    assert.deepEqual([ico[22], ico[23], ico.readUInt32LE(30), ico.readUInt32LE(34)], [0, 0, png.length, 6 + 32 + dib.length], "256px 는 폭·높이 0 으로 적는다");
    assert.deepEqual(ico.subarray(6 + 32, 6 + 32 + dib.length), dib);
    assert.deepEqual(ico.subarray(6 + 32 + dib.length), png);
    assert.throws(() => icoFile([]), /없다/);                                                                        // J5
    assert.throws(() => icoFile([{ size: 0, data: png }]), /1~256/);
    assert.throws(() => icoFile([{ size: 257, data: png }]), /1~256/);
    assert.equal(icoFile([{ size: 1, data: png }])[6], 1, "크기 1 은 받아야 한다");
  });
}


// ── H. 웹 UI 셸 (#1541 · web-shell.mjs) — 앱 창에 게이트웨이의 /ui/ 를 그대로 싣는다(화면 코드 두 벌 금지) ─────────
{
  const { appReady, nodeStateOf, webUiUrl, webOrigin, openTargetFor, workspaceDriftFrom, startupWindow, startedHiddenFrom, AUTOLAUNCH_ARGS, isTokenRejection, tokenWatchFilter, webBootPayload, APP_WINDOW_DEFAULT, APP_WINDOW_MIN, signedInOf, windowSyncPlan, shownUrl } = await import("./web-shell.mjs");
  const { IPC_WEB } = await import("./ipc-contract.mjs");
  const GW = "https://dev.lvly.io";
  const okState = { cliFound: true, cliOutdated: false, cliBroken: null, loggedIn: true, kitInstalled: true };

  t("H1 준비 판정은 한 자리 — 다섯 축 중 하나라도 빠지면 false, 토큰 거부도 false", () => {
    assert.equal(appReady(okState), true);
    for (const k of ["cliFound", "loggedIn", "kitInstalled"]) assert.equal(appReady({ ...okState, [k]: false }), false, k);
    assert.equal(appReady({ ...okState, cliOutdated: true }), false, "구 CLI 인데 준비됐다고 한다");
    assert.equal(appReady({ ...okState, cliBroken: "spawn EINVAL" }), false, "못 띄우는 CLI 인데 준비됐다고 한다");
    assert.equal(appReady({ ...okState, tokenRejected: true }), false, "게이트웨이가 토큰을 거부했는데 준비됐다고 한다");
    // #5650 — 계정 쿠키만 있고 이 PC 에 아무것도 안 깔렸으면 준비가 아니다(마법사가 떠야 설치할 길이 있다).
    assert.equal(appReady({ accountLoggedIn: true }), false, "계정 로그인만으로 준비됐다고 한다 — 이 PC 에 CLI·키트가 없는데 마법사가 안 뜬다");
    assert.equal(appReady({ ...okState, accountLoggedIn: true }), true, "로컬이 갖춰졌는데 계정 로그인 때문에 준비가 아니라고 한다");
    assert.equal(appReady(null), false); assert.equal(appReady({}), false);
    // ★ 세 곳(메인·트레이·«이 컴퓨터 설정»)이 각자 식을 적지 않는다 — 트레이와 설정 칸의 다리는 appReady 를 import 한다
    const tray = readFileSync(fileURLToPath(new URL("./tray-menu.mjs", import.meta.url)), "utf8");
    // import 목록은 늘어난다(#2215 에 nodeStateOf 가 붙었다) — 계약은 «appReady 를 web-shell 에서 가져오는가» 다.
    assert.match(tray, /import \{[^}]*\bappReady\b[^}]*\} from "\.\/web-shell\.mjs"/, "트레이가 appReady 를 안 쓴다");
    assert.ok(!/!s\.cliFound \|\| s\.cliOutdated \|\| s\.cliBroken \|\| !s\.loggedIn \|\| !s\.kitInstalled/.test(tray), "트레이에 준비 식이 따로 남아 있다");
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    assert.match(main, /next\.ready = appReady\(next\)/, "메인이 state.ready 를 안 채운다");
    assert.ok(!/if \(!state\.cliFound \|\| state\.cliOutdated \|\| state\.cliBroken \|\| !state\.loggedIn \|\| !state\.kitInstalled\) showWindow\(\)/.test(main), "메인 시작 경로에 옛 준비 식이 남아 있다");
    //  #5965 2026-12-07 «창은 하나»: 종전 셋째 자리(설치 창 렌더러의 state.ready)는 창과 함께 없어졌다. 그 자리를 이제
    //   워크스페이스 화면의 «이 컴퓨터 설정» 이 받는다(ComputerState.setup.done) — 그 값도 같은 판정이어야 한다(식을 다시 적지 않는다).
    const cb = readFileSync(fileURLToPath(new URL("./computer-bridge.mjs", import.meta.url)), "utf8");
    assert.match(cb, /import \{[^}]*\bappReady\b[^}]*\} from "\.\/web-shell\.mjs"/, "설정 칸의 다리가 appReady 를 안 쓴다");
    for (const s of [okState, { ...okState, cliOutdated: true }, { ...okState, cliBroken: "x" }, { ...okState, tokenRejected: true }, { ...okState, kitInstalled: false }, { accountLoggedIn: true }, {}]) {
      assert.equal(computerStateOf({ state: s }).setup.done, appReady(s), `설정 칸의 «끝났다» 가 판정과 다르다: ${JSON.stringify(s)}`);
    }
  });

  // ── 노드 상태 판정 한 자리(#2215) ─────────────────────────────────────────
  //  사양: 두 축(도는가 running · 붙어 있는가 connected)을 섞지 않는다. 못 잰 것을 «정지됨» 이라
  //   말하지 않고, 게이트웨이가 «연결됨» 이라 보면 로컬 프로브가 못 봐도 «실행 중» 이다.
  //  엣지 표 B1~B7 전수.
  t("H1-n1 B1 등록 전이면 unregistered — 다른 축을 보기 전에 갈린다", () => {
    assert.equal(nodeStateOf({ nodeRegistered: false, nodeRunning: true, nodeConnected: true }), "unregistered");
    assert.equal(nodeStateOf({}), "unregistered");
    assert.equal(nodeStateOf(null), "unregistered");
  });

  t("H1-n2 B2 돌고 붙어 있으면 running", () => {
    assert.equal(nodeStateOf({ nodeRegistered: true, nodeRunning: true, nodeConnected: true }), "running");
    assert.equal(nodeStateOf({ nodeRegistered: true, nodeRunning: true, nodeConnected: null }), "running");
  });

  t("H1-n3 B3 도는데 게이트웨이엔 안 붙어 있으면 zombie(#1541 절전 좀비)", () => {
    assert.equal(nodeStateOf({ nodeRegistered: true, nodeRunning: true, nodeConnected: false }), "zombie");
  });

  t("H1-n4 ★ B4 프로브가 «없다» 해도 게이트웨이가 «연결됨» 이면 running — 그쪽이 더 강한 증거다", () => {
    assert.equal(nodeStateOf({ nodeRegistered: true, nodeRunning: false, nodeConnected: true }), "running");
  });

  t("H1-n5 ★ B5 프로브를 못 쟀고 게이트웨이가 «연결됨» 이면 running (이번 신고 그 모양)", () => {
    assert.equal(nodeStateOf({ nodeRegistered: true, nodeRunning: null, nodeConnected: true }), "running");
  });

  t("H1-n6 ★ B6 못 쟀고 연결도 모르면 unknown — «정지됨» 이라 말하지 않는다", () => {
    assert.equal(nodeStateOf({ nodeRegistered: true, nodeRunning: null, nodeConnected: null }), "unknown");
    assert.equal(nodeStateOf({ nodeRegistered: true, nodeRunning: null, nodeConnected: false }), "unknown");
    assert.equal(nodeStateOf({ nodeRegistered: true, nodeConnected: null }), "unknown", "running 이 아예 없으면(undefined) 모름이다");
  });

  t("H1-n7 B7 «정지됨» 은 프로브가 0 을 확답하고 연결도 아닐 때만", () => {
    assert.equal(nodeStateOf({ nodeRegistered: true, nodeRunning: false, nodeConnected: false }), "stopped");
    assert.equal(nodeStateOf({ nodeRegistered: true, nodeRunning: false, nodeConnected: null }), "stopped");
  });

  t("H1-n8 ★ 판정은 한 자리 — 배지·상세·트레이가 각자 식을 적지 않는다", () => {
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    assert.match(main, /nodeState = nodeStateOf\(/, "메인이 state.nodeState 를 안 채운다");
    // patchState 와 refreshState 두 경로가 **둘 다** 채워야 한다(하나만 채우면 옛 판정이 남는다).
    assert.ok((main.match(/nodeStateOf\(/g) || []).length >= 2, "state 를 쓰는 두 경로 중 하나가 빠졌다");
    const tray = readFileSync(fileURLToPath(new URL("./tray-menu.mjs", import.meta.url)), "utf8");
    assert.match(tray, /s\.nodeState === "running"/, "트레이가 nodeState 를 안 쓴다");
    assert.ok(!/if \(s\.nodeRunning\) return s\.nodeDaemon/.test(tray), "트레이에 옛 판정 식이 남아 있다");
    //  #5965 2026-12-07 «창은 하나»: 설치 창의 배지는 그 창과 함께 없어졌다. 그 자리의 «이 컴퓨터 설정»(ComputerState.node)도
    //   같은 한 자리에서 나와야 한다 — 다리가 프로브 값(nodeRunning)을 직접 읽어 자기 식을 적지 않는다.
    const cb = readFileSync(fileURLToPath(new URL("./computer-bridge.mjs", import.meta.url)), "utf8");
    assert.match(cb, /const ns = nodeStateOf\(st\);/, "설정 칸이 nodeStateOf 를 안 쓴다");
    assert.ok(!/st\.nodeRunning/.test(cb), "설정 칸이 프로브 값으로 자기 식을 적는다");
    //  행동으로도: B4 · B5(게이트웨이가 «연결됨»)면 프로브가 못 봐도 실행 중, B7 만 정지다.
    const nodeOf = (s) => computerStateOf({ state: { nodeRegistered: true, ...s } }).node.running;
    assert.equal(nodeOf({ nodeRunning: false, nodeConnected: true }), true, "B4 — 붙어 있는 노드를 정지로 보낸다");
    assert.equal(nodeOf({ nodeRunning: null, nodeConnected: true }), true, "B5 — 못 잰 노드를 정지로 보낸다");
    assert.equal(nodeOf({ nodeRunning: false, nodeConnected: false }), false, "B7 — 정지를 실행 중으로 보낸다");
    //  ⚠ B6(unknown)은 ComputerState 에 «모름» 칸이 없어 running:false 로 간다 — 열린 결정(보고서). 여기서 못박지 않는다.
  });

  t("H2 웹 UI 주소·출처 — 뒤 슬래시 정리·경로 접두 보존·형식 아니면 null", () => {
    assert.equal(webUiUrl("https://dev.lvly.io"), "https://dev.lvly.io/ui/");
    assert.equal(webUiUrl("https://dev.lvly.io///"), "https://dev.lvly.io/ui/");
    assert.equal(webUiUrl("http://localhost:8080"), "http://localhost:8080/ui/");
    assert.equal(webUiUrl("https://corp.example.com/lively"), "https://corp.example.com/lively/ui/", "경로 접두가 있는 게이트웨이를 잘랐다");
    for (const bad of ["", null, "dev.lvly.io", "ftp://x", "https://a b", "https://x;rm -rf"]) assert.equal(webUiUrl(bad), null, String(bad));
    assert.equal(webOrigin("https://dev.lvly.io/lively/"), "https://dev.lvly.io");
    assert.equal(webOrigin("http://localhost:8080"), "http://localhost:8080");
    assert.equal(webOrigin("nope"), null);
  });

  // ── 워크스페이스 어긋남 감지(#2215) ───────────────────────────────────────
  //  사양: 계정 1 : 워크스페이스 N 인데 로컬 상태는 한 벌이다. 사람이 웹에서 워크스페이스를 바꾸면
  //   웹뷰만 옮겨가고 로컬(토큰·노드·MCP)은 그대로라 조용히 어긋난다 — 앱이 그걸 알아채는 자리.
  //  엣지 표: ①같은 곳(=null) ②다른 워크스페이스 /ui ③CP 홈·로그인(=워크스페이스 아님) ④경로 접두 게이트웨이
  //   ⑤스킴/포트만 다른 곳 ⑥http(s) 아님 ⑦로컬 주소를 모를 때 ⑧'/ui' 로 시작하는 남의 경로(/uifoo)
  t("H3-a 같은 워크스페이스면 아무 일도 없다(기준선 — 여기서 물으면 매번 묻는다)", () => {
    assert.equal(workspaceDriftFrom("https://dev.lvly.io/ui/#/s/box-1", GW), null);
    assert.equal(workspaceDriftFrom("https://dev.lvly.io/ui/", GW), null);
  });

  t("H3-b ★ 다른 워크스페이스의 웹 UI 로 가면 두 출처를 돌려준다", () => {
    assert.deepEqual(
      workspaceDriftFrom("https://lively-46e3.app.lvly.io/ui/#/home", GW),
      { from: "https://dev.lvly.io", to: "https://lively-46e3.app.lvly.io" },
    );
  });

  t("H3-c ★ CP 홈·승인 화면은 워크스페이스가 아니다 — 로그인 흐름 중에 묻지 않는다", () => {
    assert.equal(workspaceDriftFrom("https://app.lvly.io/home", GW), null);
    assert.equal(workspaceDriftFrom("https://app.lvly.io/cli/device", GW), null);
    assert.equal(workspaceDriftFrom("https://accounts.google.com/o/oauth2", GW), null);
  });

  t("H3-d 경로 접두가 있는 게이트웨이도 출처로 가른다(경로가 아니라 출처가 워크스페이스다)", () => {
    assert.equal(workspaceDriftFrom("https://corp.example.com/lively/ui/", "https://corp.example.com/lively"), null);
  });

  t("H3-e 스킴·포트만 달라도 다른 워크스페이스다", () => {
    assert.deepEqual(workspaceDriftFrom("http://dev.lvly.io/ui/", GW), { from: GW, to: "http://dev.lvly.io" });
    assert.deepEqual(workspaceDriftFrom("https://dev.lvly.io:444/ui/", GW), { from: GW, to: "https://dev.lvly.io:444" });
  });

  t("H3-f http(s) 가 아니거나 주소가 아니면 묻지 않는다", () => {
    for (const bad of ["", null, "nope", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,x"]) {
      assert.equal(workspaceDriftFrom(bad, GW), null, String(bad));
    }
  });

  t("H3-g 로컬이 어디에 매였는지 모르면 묻지 않는다 — 비교 기준이 없다", () => {
    assert.equal(workspaceDriftFrom("https://lively-46e3.app.lvly.io/ui/", null), null);
    assert.equal(workspaceDriftFrom("https://lively-46e3.app.lvly.io/ui/", "nope"), null);
  });

  t("H3-h ★ '/ui' 로 시작하기만 하는 남의 경로는 게이트웨이 UI 가 아니다(세그먼트 경계)", () => {
    assert.equal(workspaceDriftFrom("https://other.example.com/uifoo", GW), null);
    // 반대로 '/ui' 딱 그것과 '/ui/...' 는 게이트웨이 UI 다.
    assert.ok(workspaceDriftFrom("https://other.example.com/ui", GW));
    assert.ok(workspaceDriftFrom("https://other.example.com/ui/x", GW));
  });

  t("H3 ★ 창 열기 규칙 — 같은 출처는 앱 안 새 창, 다른 출처는 브라우저, http(s) 아니면 거부", () => {
    assert.equal(openTargetFor("https://dev.lvly.io/ui/terminal.html?session=abc", GW), "child");
    assert.equal(openTargetFor("https://dev.lvly.io/ui/#/k/foo", GW), "child");
    assert.equal(openTargetFor("https://www.notion.so/page", GW), "external");
    assert.equal(openTargetFor("https://accounts.google.com/o/oauth2", GW), "external");
    assert.equal(openTargetFor("http://dev.lvly.io/ui/", GW), "external", "스킴이 다르면 다른 출처다");
    assert.equal(openTargetFor("https://dev.lvly.io:444/ui/", GW), "external", "포트가 다르면 다른 출처다");
    for (const bad of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "about:blank", "", null]) assert.equal(openTargetFor(bad, GW), "deny", String(bad));
    assert.equal(openTargetFor("https://dev.lvly.io/ui/", null), "external", "게이트웨이를 모르면 아무것도 앱 안에 열지 않는다");
    // 배선: 모든 웹 컨텐츠에 같은 규칙 — window.open(child/external/deny) + 최상위 이동(will-navigate)
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    assert.match(main, /app\.on\("web-contents-created"/, "web-contents-created 훅이 없다 — 자식 창은 규칙 밖이 된다");
    assert.match(main, /setWindowOpenHandler/, "window.open 을 다루지 않는다 — 터미널 새 창이 시스템 브라우저로 나간다");
    assert.match(main, /wc\.on\("will-navigate"/, "최상위 이동을 막지 않는다 — 앱 창이 남의 사이트로 넘어갈 수 있다");
    // ⚠ 앵커는 **웹 UI 쪽** 핸들러다. #1829 로 같은 훅 안에 브라우저 서피스(webview 게스트)용 핸들러가
    //  하나 더 생겼고 그게 먼저 온다(게스트를 먼저 갈라 조기 return 해야 서피스가 안 죽는다 — browser-surface.test.mjs F1).
    //  indexOf 로 잡으면 게스트 쪽이 잡혀 여기 단언이 통째로 엉뚱한 코드를 본다 → 마지막 것을 잡는다.
    //  끝은 웹 UI 의 최상위 이동 훅, 시작은 그 **앞의** 마지막 setWindowOpenHandler — 파일 뒤쪽의 따로 지은 창(#5918 암호 관리 저장 창 등)이
    //   제 창에 거는 핸들러가 잡히지 않게 범위를 묶는다.
    const navAt = main.lastIndexOf('wc.on("will-navigate"');
    const seg = main.slice(main.lastIndexOf("setWindowOpenHandler", navAt), navAt);
    assert.match(seg, /openTargetFor\(url, selectedGatewayUrl \|\| state\.gatewayUrl\)/, "핸들러가 현재 앱 창의 출처를 쓰지 않는다");
    assert.match(seg, /shell\.openExternal\(url\); return \{ action: "deny" \}/, "외부 링크를 브라우저로 넘긴 뒤 거부하지 않는다");
    assert.match(seg, /preload: WEB_PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true/, "자식 창에 같은 preload·격리를 안 준다");
  });

  //  #5965 2026-12-07 «창은 하나»: 시작 창은 **로그인 여부만** 본다(종전 ready — 이 컴퓨터 설정이 끝났나 — 는 창을 고르지 않는다).
  //   로그인된 사람은 설정 전에도 워크스페이스 화면을 보고, 설치 창(setup)은 없다.
  t("H4 시작 창 — 로그인 안 됐으면 로그인 창(숨겨 떴어도), 로그인됐으면 사람이 켰을 때만 워크스페이스 화면", () => {
    assert.equal(startupWindow({ signedIn: false, startedHidden: false }), "signin");
    assert.equal(startupWindow({ signedIn: false, startedHidden: true }), "signin", "로그인할 사람이 숨겨 뜨면 '앱이 안 켜진다' 로 보인다");
    assert.equal(startupWindow({ signedIn: true, startedHidden: false }), "app");
    assert.equal(startupWindow({ signedIn: true, startedHidden: true }), "none", "로그인 자동시작마다 창이 뜨면 방해다");
    //  설정이 끝났다는 값이 와도 창은 로그인 여부로만 고른다 — 로그인 안 된 사람에게 워크스페이스 창을 열지 않는다.
    assert.equal(startupWindow({ signedIn: false, startedHidden: false, ready: true }), "signin", "설정 상태가 창을 고른다");
    // 숨겨 떴나 — Windows 는 우리가 넣은 --hidden, macOS 는 로그인 항목 신호. 못 재면 false(창을 띄우는 쪽이 안전)
    assert.equal(startedHiddenFrom({ platform: "win32", argv: ["Lively.exe", "--hidden"] }), true);
    assert.equal(startedHiddenFrom({ platform: "win32", argv: ["Lively.exe"] }), false);
    assert.equal(startedHiddenFrom({ platform: "darwin", argv: [], loginItem: { wasOpenedAsHidden: true } }), true);
    assert.equal(startedHiddenFrom({ platform: "darwin", argv: [], loginItem: { wasOpenedAtLogin: true } }), true);
    assert.equal(startedHiddenFrom({ platform: "darwin", argv: [], loginItem: {} }), false);
    assert.equal(startedHiddenFrom({ platform: "linux", argv: [] }), false);
    assert.deepEqual(AUTOLAUNCH_ARGS, ["--hidden"]);
    // 배선: 등록·조회 둘 다 같은 인자(Windows 는 조회에도 args 를 줘야 openAtLogin 을 제대로 읽는다) + 시작 경로가 startupWindow 를 쓴다
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    assert.match(main, /setLoginItemSettings\(\{ openAtLogin: !!on, openAsHidden: true, args: AUTOLAUNCH_ARGS \}\)/, "등록에 --hidden 이 없다");
    assert.match(main, /getLoginItemSettings\(\{ args: AUTOLAUNCH_ARGS \}\)\.openAtLogin/, "조회에 args 를 안 준다(Windows 에서 항상 꺼짐으로 읽힌다)");
    const bootAt = main.indexOf("app.whenReady");
    const boot = main.slice(bootAt, main.indexOf("started = true;", bootAt));
    assert.match(boot, /const first = startupWindow\(\{ signedIn: signedInOf\(state\), startedHidden \}\);/, "시작 경로가 로그인 여부로 창을 고르지 않는다");
    assert.match(boot, /if \(first === "signin"\) showSignIn\(\); else if \(first === "app" \|\| reopen\) showMain\(\);/, "시작 창 판정을 따르지 않는다");
    //  #5965 — 앱 주소(lively://)를 들고 온 두 번째 실행만 그 길로 가고(openLink), 그 밖엔 showMain(로그인 여부로 창을 고른다)이다.
    assert.match(main, /app\.on\("second-instance", \(_e, argv\) => \{ const link = deepLinkFromArgv\(argv\); if \(link\) openLink\(link\); else showMain\(\); \}\)/, "두 번째 실행이 창을 고르는 한 자리(showMain)를 안 거친다");
    assert.match(main, /app\.on\("activate", \(\) => showMain\(\)\)/, "dock 클릭이 창을 고르는 한 자리(showMain)를 안 거친다");
    assert.match(main, /tray\.on\("click", \(\) => showMain\(\)\)/, "트레이 클릭이 창을 고르는 한 자리(showMain)를 안 거친다");
  });

  // ── WS. 로그인 여부와 창(#5965 2026-12-07 «창은 하나») — web-shell.signedInOf · windowSyncPlan ───────────
  //  | #   | 상태                                                   | signedInOf |
  //  | WS1 | 계정 세션(lvly_sid) 있음 — 토큰이 거부됐어도               | true  |
  //  |     | 이 컴퓨터의 토큰 + 주소 · 거부 안 됨                      | true  |
  //  |     | 토큰만(주소 없음) · 토큰 + 주소인데 거부됨 · 설치만 됨 · 빈 | false |
  t("WS1 ★ 로그인됐나 — 계정 세션이거나, 거부되지 않은 이 컴퓨터의 로그인(토큰 + 주소)일 때만. 설치 여부는 보지 않는다", () => {
    assert.equal(signedInOf({ accountLoggedIn: true }), true, "계정으로 로그인한 사람(CLI 없음)을 로그인 안 됐다고 본다 — 로그인 창에 갇힌다");
    assert.equal(signedInOf({ accountLoggedIn: true, tokenRejected: true }), true, "이 컴퓨터의 토큰 거부가 계정 로그인까지 지운다");
    assert.equal(signedInOf({ loggedIn: true, gatewayUrl: GW }), true);
    assert.equal(signedInOf({ loggedIn: true, gatewayUrl: GW, tokenRejected: true }), false, "거부된 토큰으로 워크스페이스 창을 연다 — 401 화면만 남는다");
    assert.equal(signedInOf({ loggedIn: true }), false, "주소 없는 토큰으로 로그인됐다고 본다 — 열 화면이 없다");
    assert.equal(signedInOf({ gatewayUrl: GW }), false);
    assert.equal(signedInOf({ ...okState, nodeRegistered: true, nodeRunning: true, loggedIn: false }), false, "설치 · 노드가 있다고 로그인됐다고 본다");
    for (const none of [{}, null, undefined]) assert.equal(signedInOf(none), false);
  });

  //  windowSyncPlan — 바뀌었을 때만 움직인다. 아래 둘 말고는 전부 "none"(사람이 닫아 둔 창을 되살리지 않는다).
  //  | #   | was → now | 보고 있는 창 · 흐름                  | 기대 |
  //  | WS2 | 참 → 거짓 | 워크스페이스 창이 보인다              | to-signin |
  //  | WS2 | 참 → 거짓 | 워크스페이스 창이 안 보인다           | none(트레이 — 로그인 창을 느닷없이 띄우지 않는다) |
  //  | WS3 | 거짓 → 참 | 로그인 창이 보이고 앱의 로그인 흐름이 아니다 | to-app |
  //  | WS3 | 거짓 → 참 | 로그인 창이 안 보이거나 · 흐름이 도는 중 | none(흐름이 직접 연다) |
  //  | WS4 | 그대로     | 무엇이든                             | none |
  const sync = (was, now, appVisible, signinVisible, flowBusy) => windowSyncPlan({ was, now, appVisible, signinVisible, flowBusy });
  const B = [false, true];
  t("WS2 로그인이 풀렸다 — 워크스페이스 창을 보고 있었을 때만 로그인 창으로(안 보고 있었으면 아무 창도 안 띄운다)", () => {
    for (const sv of B) for (const fb of B) {
      assert.equal(sync(true, false, true, sv, fb), "to-signin", `signin=${sv} flow=${fb}`);
      assert.equal(sync(true, false, false, sv, fb), "none", `안 보던 사람 앞에 로그인 창을 띄운다(signin=${sv} flow=${fb})`);
    }
  });
  t("WS3 ★ 밖에서 로그인됐다 — 로그인 창을 보고 있고 앱의 로그인 흐름이 아닐 때만 워크스페이스로(흐름이 돌면 그 흐름이 연다)", () => {
    for (const av of B) {
      assert.equal(sync(false, true, av, true, false), "to-app", `app=${av}`);
      assert.equal(sync(false, true, av, true, true), "none", `흐름이 도는데 또 연다 — 계정 홈과 워크스페이스가 겹쳐 실린다(app=${av})`);
      assert.equal(sync(false, true, av, false, false), "none", `안 보던 사람 앞에 창을 띄운다(app=${av})`);
      assert.equal(sync(false, true, av, false, true), "none");
    }
  });
  t("WS4 바뀐 게 없으면 아무 창도 건드리지 않는다(16 조합 전부)", () => {
    for (const v of B) for (const av of B) for (const sv of B) for (const fb of B) assert.equal(sync(v, v, av, sv, fb), "none", `${v} ${av} ${sv} ${fb}`);
  });
  //  WS5 배선 — 로그인 창을 여는 자리는 전부 «로그인 안 됨» 을 확인한 뒤다. 로그인된 사람 앞에 로그인 창이 뜨는 길이 없다.
  t("WS5 ★ 배선 — showSignIn 을 부르는 자리는 하나하나가 로그인 여부를 본 뒤이고, 옛 설치 창(showWindow)은 없다", () => {
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    assert.ok(!/\bshowWindow\(/.test(main), "설치 창을 여는 자리가 남아 있다");
    const lines = main.split("\n");
    const sites = [];
    lines.forEach((ln, i) => { if (ln.includes("showSignIn()") && !/^function showSignIn\(\)/.test(ln)) sites.push(i); });
    //  허용하는 판정(그 줄이나 바로 위 세 줄): 로그인 안 됨 · 창 맞추기의 to-signin · 시작 창 signin · 앱 주소 판정 signin.
    const GUARD = /!signedInOf\(state\)|plan === "to-signin"|first === "signin"|plan\.do === "signin"/;
    for (const i of sites) {
      const ctx = lines.slice(Math.max(0, i - 3), i + 1).join("\n");
      if (GUARD.test(ctx)) continue;
      //  그 밖은 loginStart 안(브라우저 승인을 기다리는 화면)뿐이고, 그 함수는 맨 앞에서 로그인된 사람을 돌려보낸다.
      const fnAt = main.lastIndexOf("\nasync function ", main.split("\n").slice(0, i).join("\n").length);
      const fnName = /^\nasync function (\w+)/.exec(main.slice(fnAt))?.[1];
      assert.equal(fnName, "loginStart", `로그인 여부를 안 보고 로그인 창을 연다: ${i + 1}행 ${lines[i].trim()}`);
      const body = main.slice(fnAt, main.indexOf("\n}\n", fnAt));
      const guardAt = body.indexOf("if (signedInOf(state)) { hideSignIn(); showMain(); return { ok: true }; }");
      assert.ok(guardAt > 0 && guardAt < body.indexOf("showSignIn()"), "loginStart 가 로그인된 사람에게 로그인 창을 띄운다");
    }
    assert.ok(sites.length >= 8, `showSignIn 자리를 못 셌다(${sites.length}) — 위 판정이 공허해진다`);
    //  트레이의 «로그인…» 도 곧장 로그인 창을 열지 않는다 — 메뉴는 그려 둔 뒤에 눌린다(그 사이 로그인됐을 수 있다).
    assert.match(main, /if \(id === "signin"\) return showMain\(\);/, "트레이의 로그인 항목이 로그인 여부를 다시 안 본다");
    //  showMain 이 그 한 자리다 — 맨 앞에서 로그인 여부로 가른다.
    assert.match(main, /function showMain\(\) \{\n  if \(!signedInOf\(state\)\) return showSignIn\(\);/);
  });

  t("WS6 ★ 못 실은 주소는 출처 + 경로만 보인다 — 세션 교환 주소의 일회용 코드가 대화상자 · 기록 · 화면으로 새지 않는다", () => {
    const EXCH = ["https://acme.app.lvly.io/api/ui/session/exchange?code=", "Zx9", "-secret-one-time"].join("");
    assert.equal(shownUrl(EXCH), "https://acme.app.lvly.io/api/ui/session/exchange");
    assert.equal(shownUrl("https://acme.app.lvly.io/ui/#token=abc&x=1"), "https://acme.app.lvly.io/ui/", "# 뒤를 싣는다");
    assert.equal(shownUrl("http://127.0.0.1:9001/ui/?a=1"), "http://127.0.0.1:9001/ui/");
    assert.equal(shownUrl("https://user:pw@acme.app.lvly.io/ui/"), "https://acme.app.lvly.io/ui/", "주소에 박힌 계정정보를 싣는다");
    for (const bad of ["", null, undefined, "not a url", "javascript:alert(1)", "file:///etc/passwd", "lively://open?code=x"]) assert.equal(shownUrl(bad), "", String(bad));
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    const fl = main.slice(main.indexOf('appWin.webContents.on("did-fail-load"'), main.indexOf("void loadFailed(line);"));
    assert.ok(fl.length > 0, "못 실은 창의 처리를 못 찾았다");
    assert.match(fl, /const line = `라이블리 화면을 열지 못했습니다 — \$\{desc \|\| code\} \(\$\{shownUrl\(failedUrl \|\| appLoaded\.url\)\}\)`;/, "못 실은 주소를 그대로 대화상자 · 기록에 싣는다");
    assert.ok(!/\$\{failedUrl/.test(fl), "못 실은 주소를 가리지 않고 쓰는 자리가 있다");
  });

  t("H5 ★ 토큰 거부 감지 — 그 게이트웨이의 /api/ui/* 401 만, /api/ui/login 은 제외, 다른 출처는 무시", () => {
    assert.equal(isTokenRejection({ url: GW + "/api/ui/me", statusCode: 401 }, GW), true);
    assert.equal(isTokenRejection({ url: GW + "/api/ui/v6/projects?mine=1", statusCode: 401 }, GW), true);
    assert.equal(isTokenRejection({ url: GW + "/api/ui/login", statusCode: 401 }, GW), false, "비밀번호 틀림은 토큰과 무관하다");
    assert.equal(isTokenRejection({ url: GW + "/api/ui/login?x=1", statusCode: 401 }, GW), false);
    assert.equal(isTokenRejection({ url: GW + "/api/ui/me", statusCode: 200 }, GW), false);
    assert.equal(isTokenRejection({ url: GW + "/api/ui/me", statusCode: 403 }, GW), false, "403 은 권한이지 로그인이 아니다");
    assert.equal(isTokenRejection({ url: "https://other.example/api/ui/me", statusCode: 401 }, GW), false);
    assert.equal(isTokenRejection({ url: GW + "/ui/", statusCode: 401 }, GW), false);
    assert.equal(isTokenRejection(null, GW), false);
    assert.deepEqual(tokenWatchFilter(GW + "/"), { urls: [GW + "/api/ui/*"] });
    assert.equal(tokenWatchFilter(""), null);
    // 배선: 응답을 바꾸지 않고 보기만(cb({})) · 401 은 **후보**일 뿐 — 메인이 /api/ui/me 재검증으로 확정(#1541 오탐 루프)
    //  · 거부된 **그 토큰**을 기억 · 파일 토큰이 바뀌거나 재로그인 성공(start ok)하면 풀림 · 준비 판정에 반영
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    const w = main.slice(main.indexOf("function watchTokenRejection"), main.indexOf('app.on("web-contents-created"'));
    assert.match(w, /webRequest\.onHeadersReceived\(filter/, "onHeadersReceived 를 안 건다");
    assert.match(w, /cb\(\{\}\);/, "응답을 그대로 통과시키지 않는다");
    assert.match(w, /void verifyTokenAfter401\(gatewayUrl\)/, "401 을 재검증 없이 그대로 믿는다(무인증 요청 401 오탐 → 만료 루프)");
    assert.match(w, /\/api\/ui\/me/, "재검증이 /api/ui/me 를 안 친다");
    assert.match(w, /if \(res\.status !== 401\) return;/, "멀쩡한 토큰(401 아님)을 거부로 눕힌다");
    assert.match(w, /rejectedToken = tok;/, "거부된 토큰을 기억하지 않는다");
    assert.ok(w.indexOf("res.status !== 401") < w.indexOf("rejectedToken = tok;"), "재검증 확인보다 먼저 거부를 기록한다");
    // 회복: 재로그인(setup·login) 성공 시 해제 — CLI 는 토큰이 먹히면 재발급 없이 끝나(파일 불변) 파일 비교만으론 안 풀린다
    assert.match(main, /if \(r\.ok && \(kind === "setup" \|\| kind === "login"( \|\| kind === "login-token")?\)\) rejectedToken = null;/, "재로그인 성공이 오판 플래그를 안 푼다(만료 화면 무한 루프)");
    assert.match(main, /next\.tokenRejected = !!\(rejectedToken && readTrim\(join\(LIVELY_DIR, "token"\)\) === rejectedToken\)/, "파일 토큰과 비교하지 않는다(재로그인해도 안 풀린다)");
    // 트레이 문구 — 만료를 '로그인 필요' 와 구분한다. #5965 2026-12-07 «창은 하나»: 거부된 토큰만 가진 사람은 로그인 안 된 사람이라
    //  트레이의 할 일이 «다시 로그인…»(signin — 로그인 창) 하나다. 종전 설치 창의 만료 문구(renderer)는 그 창과 함께 없앴다.
    const rejected = { ...okState, gatewayUrl: GW, tokenRejected: true };
    assert.match(statusLabel(rejected), /로그인 만료 — 다시 로그인/);
    assert.ok(trayMenuModel(rejected).some((m) => m.id === "signin" && m.label === "다시 로그인…"), "트레이에 '다시 로그인…' 이 없다");
    assert.ok(!trayMenuModel(rejected).some((m) => m.id === "setup"), "로그인이 만료된 사람에게 설치를 권한다");
    //  계정으로는 로그인돼 있고 이 컴퓨터의 토큰만 거부됐으면 — 로그인은 살아 있다. 할 일은 이 컴퓨터를 다시 잇는 것이다.
    const acct = { ...rejected, accountLoggedIn: true };
    assert.match(statusLabel(acct), /이 컴퓨터 연결 만료/);
    assert.ok(trayMenuModel(acct).some((m) => m.id === "setup" && m.label === "이 컴퓨터 다시 연결…"), "계정 로그인이 살아 있는 사람에게 다시 로그인을 시킨다");
  });

  t("H6 preload 부팅 값 — 출처·토큰(공백은 없음으로)·버전·플랫폼. 토큰은 출처와 함께 가야 남의 사이트에 안 샌다", () => {
    assert.deepEqual(webBootPayload({ gatewayUrl: GW + "/", token: " abc ", appVersion: "0.1.330", platform: "darwin" }), { origin: GW, token: "abc", appVersion: "0.1.330", platform: "darwin" });
    assert.deepEqual(webBootPayload({ gatewayUrl: "bad", token: "  ", appVersion: null, platform: null }), { origin: null, token: null, appVersion: null, platform: null });
    assert.deepEqual(webBootPayload({}), { origin: null, token: null, appVersion: null, platform: null });
  });

  t("H7 ★ 웹 preload — 채널이 IPC_WEB 과 정확히 같고, 로그인 창 채널 · 날 채널(CLI 실행 통로)은 하나도 없다, ipcRenderer 를 안 넘긴다, 출처를 본다", () => {
    const src = readFileSync(fileURLToPath(new URL("../preload/web.cjs", import.meta.url)), "utf8");
    //  #5965 — 채널 이름에 쌍점이 하나 더 들어간다(lively-web:computer:state). 종전 정규식은 그 채널을 못 봐 «없는 채널» 로 셌다.
    const found = new Set((src.match(/"lively-web:[a-z:-]+"/g) || []).map((s) => s.slice(1, -1)));
    for (const ch of Object.values(IPC_WEB)) assert.ok(found.has(ch), `web preload 에 없는 채널: ${ch}`);
    for (const ch of found) assert.ok(Object.values(IPC_WEB).includes(ch), `contract 에 없는 채널: ${ch}`);
    assert.ok(!/"lively:[a-z-]+"/.test(src), "웹 preload 에 마법사 채널이 있다 — 원격 페이지가 CLI 를 돌릴 수 있게 된다");
    assert.ok(!/exposeInMainWorld\([^)]*ipcRenderer\s*[,)]/.test(src) && !/ipcRenderer\s*:/.test(src.slice(src.indexOf("exposeInMainWorld"))), "ipcRenderer 를 노출했다");
    assert.match(src, /window\.location\.origin === boot\.origin/, "출처를 안 보고 토큰을 넣는다");
    assert.match(src, /localStorage\.setItem\(TOKEN_KEY, boot\.token\)/, "토큰을 localStorage 에 안 넣는다");
    assert.match(src, /"lively_ui_token"/, "웹이 보는 키(web/lib/net.ts TOKEN_KEY)와 다르다");
    // 두 접두는 서로 겹치지 않는다(로그인 창 preload 계약 검사 G2 가 웹 채널을 오인하지 않게)
    for (const ch of Object.values(IPC_WEB)) assert.ok(ch.startsWith("lively-web:") && !Object.values(IPC).includes(ch));
    //  ★ 모든 invoke · send · sendSync 의 채널은 **글자 그대로**다 — 페이지가 채널 이름을 넘겨 아무 처리기나 부르는 함수가 없다.
    const calls = [...src.matchAll(/ipcRenderer\.(invoke|send|sendSync)\(\s*([^,)]+)/g)];
    assert.ok(calls.length >= 20, `부르는 자리를 못 셌다(${calls.length})`);
    for (const m of calls) assert.match(m[2].trim(), /^"lively-web:[a-z:-]+"$/, `채널이 글자가 아니다(날 채널): ${m[0]}`);
    //  «이 컴퓨터 설정»(livelyDesktop.computer) — 계약의 함수 그대로, 더도 덜도 없이(함수 하나 = 고정 동작 하나).
    const cAt = src.indexOf("  computer: {");
    assert.ok(cAt > 0, "웹 preload 에 computer 다리가 없다");
    const comp = src.slice(cAt, src.indexOf("\n  },", cAt));
    assert.deepEqual([...comp.matchAll(/^ {4}(\w+): /gm)].map((m) => m[1]).sort(),
      //  aiTool(#6220) — 가져오기의 Claude [연결] 이 Claude Code 를 이 PC 에 있게 한다(AI id 한 칸 · 없으면 메인이 네이티브 확인 뒤에만 깐다 — ai-login-local.test.mjs T8).
      //  aiPcLogin(#6237) — 가져오기의 [연결] 이 이 PC 의 평소 자리에 로그인한다(AI id 한 칸 · 서버로 올리지 않는다 — ai-login-local.test.mjs P 행).
      ["aiLogin", "aiLoginCancel", "aiLoginReopen", "aiPcLogin", "aiPcLogout", "aiTool", "checkUpdate", "doctor", "kitUpdate", "logTail", "nodeStart", "nodeStop", "onChange", "onProgress", "setAutolaunch", "setupApply", "setupSkip", "state", "workspace"],
      "computer 다리의 함수가 계약과 다르다");
    //  페이지가 주는 값은 그 칸만 골라 넘긴다 — 켬/끔은 boolean 이 아니면 null(메인이 거절), 도구는 id 글자 목록만.
    assert.match(comp, /setAutolaunch: \(on\) => ipcRenderer\.invoke\("lively-web:computer:set-autolaunch", \{ on: typeof on === "boolean" \? on : null \}\)/);
    assert.match(comp, /setupApply: \(opts\) => ipcRenderer\.invoke\("lively-web:computer:setup-apply", \{\s*tools: opts && Array\.isArray\(opts\.tools\) \? opts\.tools\.slice\(0, 32\)\.map\(\(t\) => \(typeof t === "string" \? t\.slice\(0, 64\) : ""\)\) : null,\s*\}\)/, "setupApply 가 도구 목록 말고 다른 칸도 넘긴다");
    //  트레이의 «이 컴퓨터 설정…» — 고정 꼴만 통과시킨다(다른 section 을 여는 통로가 아니다).
    assert.match(src, /const settingsOf = \(p\) => \(p && p\.section === "computer" \? \{ section: "computer" \} : null\);/, "설정 열기 알림이 아무 값이나 통과시킨다");
    assert.match(src, /onOpenSettings: \(cb\) => \{/, "설정 열기 구독이 없다");
    // 메인: BOOT 는 동기 응답, LOGOUT 은 CLI logout, 둘 다 게이트웨이 출처에서 온 요청에만
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    assert.match(main, /ipcMain\.on\(IPC_WEB\.BOOT, \(e\) => \{[\s\S]*?e\.returnValue = \{\s*\.\.\.webBootPayload\(/, "BOOT 가 동기 응답이 아니다(비동기면 웹이 토큰 없이 부팅해 로그인 화면이 깜빡인다)");
    assert.match(main, /frameless: framelessOn\(process\.platform\)/, "BOOT 가 frameless 를 안 준다 — preload 가 타이틀바를 언제 그릴지 모른다");
    const bootSeg = main.slice(main.indexOf("ipcMain.on(IPC_WEB.BOOT"), main.indexOf("ipcMain.handle(IPC_WEB.LOGOUT"));
    assert.match(bootSeg, /fromGateway\(e\)/, "BOOT 가 보내는 프레임의 출처를 안 본다");
    const loAt = main.indexOf("ipcMain.handle(IPC_WEB.LOGOUT");
    const lo = main.slice(loAt, main.indexOf("\n});\n", loAt));
    assert.ok(loAt > 0 && lo.length > 200, "로그아웃 처리기를 못 잘랐다");
    assert.match(lo, /fromGateway\(e\)/); assert.match(lo, /start\("logout", \{\}\)/, "웹 로그아웃이 CLI 로그아웃으로 안 이어진다");
    //  #5965 2026-12-07 «창은 하나»: 계정 세션 · 워크스페이스 웹 세션 · 지난번 곳 기록을 지우고, 끝은 로그인 창이다(실려 있던 화면은 내린다).
    assert.match(lo, /await dropCloudCookies\(\[ACCOUNT_COOKIE, "lively_sess"\]\);/, "로그아웃이 계정 · 워크스페이스 세션을 남긴다");
    assert.match(lo, /forgetLastWorkspace\(\);/, "다음 사람이 앞사람의 지난번 워크스페이스를 두드린다");
    assert.match(lo, /if \(!signedInOf\(state\)\) \{ dropAppPage\(\); showSignIn\(\); \}/, "로그아웃의 끝이 로그인 창이 아니다(또는 로그인 없는 화면을 숨긴 창에 남긴다)");
    assert.ok(lo.indexOf("await refreshState();") < lo.indexOf("if (!signedInOf(state))"), "로그인 여부를 되읽기 전에 창을 고른다");
    // 웹 쪽 다리: core.ts logout 이 데스크톱 안이면 먼저 앱을 부른다(브라우저에선 없는 다리 — 그대로 지나간다)
    const core = readFileSync(fileURLToPath(new URL("../../web/core.ts", import.meta.url)), "utf8");
    assert.match(core, /window as any\)\.livelyDesktop/, "web/core.ts 가 데스크톱 다리를 모른다");
    assert.match(core, /desk\.logout\(\)/, "웹 logout 이 데스크톱 logout 을 안 부른다");
    assert.match(src, /logout: \(\) => ipcRenderer\.invoke\("lively-web:logout"\)/, "preload 가 logout 다리를 안 준다");
  });

  //  #5965 2026-12-07 «창은 하나»: 워크스페이스 창은 **로그인된 사람**에게 열린다(종전: 이 컴퓨터 설정이 끝났을 때만 · 아니면 설치 창).
  //   못 실었을 때의 사유는 설치 창의 카드(webError · IPC.OPEN_APP)가 아니라 이 창 위의 대화상자(loadFailed)가 말한다.
  t("H8 웹 창 배선 — 로그인됐을 때만·/ui/·전용 preload·격리·주소/토큰 바뀌면 다시 싣기·실패는 그 창에서·닫아도 트레이", () => {
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    const a = main.slice(main.indexOf("function showApp"), main.indexOf("async function loadFailed"));
    assert.ok(a.length > 200, "showApp 을 못 잘랐다");
    assert.match(a, /^function showApp\(\) \{\n  if \(!signedInOf\(state\)\) return \{ ok: false, error: "로그인이 필요합니다\." \};/, "로그인 안 된 사람에게 워크스페이스 창을 연다");
    assert.ok(!/state\.ready|appReady|webOnly/.test(a), "워크스페이스 창이 이 컴퓨터 설정에 묶여 있다 — 로그인된 사람이 설정 전에 화면을 못 본다");
    assert.match(a, /webUiUrl\(displayGateway\)/, "선택한 워크스페이스 주소를 webUiUrl 로 안 만든다");
    assert.match(a, /if \(appLoaded\.url !== url \|\| appLoaded\.token !== token\)/, "재로그인·다른 게이트웨이에서 다시 싣지 않는다");
    assert.match(a, /if \(token\) watchTokenRejection\(state\.gatewayUrl\)/, "401 감시를 안 건다");
    const cw = main.slice(main.indexOf("function createAppWindow"), main.indexOf("function showApp"));
    assert.match(cw, /preload: WEB_PRELOAD/, "웹 창이 로그인 창 preload 를 쓴다");
    assert.match(cw, /contextIsolation: true, nodeIntegration: false, sandbox: true/, "웹 창 격리가 빠졌다");
    assert.match(cw, /appWin\.webContents\.on\("did-fail-load"/, "못 실었을 때를 다루지 않는다(빈 창이 남는다)");
    assert.match(cw, /if \(!isMainFrame \|\| code === -3\) return;/, "ERR_ABORTED(또는 하위 프레임)를 실패로 오인한다");
    assert.match(cw, /void loadFailed\(line\);/, "못 실은 사유를 그 창에서 말하지 않는다");
    assert.match(cw, /appWin\.on\("close", \(e\) => \{ saveAppBounds\(\); if \(!quitting\) \{ e\.preventDefault\(\); hideWindow\(appWin\); \} \}\)/, "웹 창을 닫으면 앱이 죽거나 자리를 잃는다(숨기기는 hideWindow — #5791 전체화면)");
    assert.match(cw, /appWin\.webContents\.on\("did-stop-loading", \(\) => \{[\s\S]*?flushSettings\(\);/, "다 실린 뒤 «이 컴퓨터 설정» 칸을 펴지 않는다");
    assert.match(cw, /if \(accountLoginNavigation\(navUrl, webOrigin\(cloudUrl\(\)\)\)\) \{ void accountSessionLost\(\); return; \}/, "계정 세션이 죽었다는 신호(로그인 화면 도착)를 못 듣는다");
    const lf = main.slice(main.indexOf("async function loadFailed"), main.indexOf("async function accountSessionLost"));
    assert.match(lf, /if \(loadFailAsking\) return;/, "싣기가 여러 번 실패하면 대화상자가 겹쳐 뜬다");
    assert.match(lf, /if \(r\.response === 0\) showMain\(\);/, "[다시 시도] 가 창을 고르는 한 자리를 안 거친다");
    assert.match(main, /const WEB_PRELOAD = join\(HERE, "\.\.", "preload", "web\.cjs"\)/);
    // 로그인 창과 같은 자리를 쓰고(#6914 — 로그인이 끝나면 같은 자리에서 이어진다), 크기 기본이 웹 셸에 맞다
    assert.match(main, /APP_BOUNDS_FILE = join\(LIVELY_DIR, "desktop-app-window\.json"\)/);
    assert.ok(APP_WINDOW_DEFAULT.width >= 1200 && APP_WINDOW_MIN.width >= 800, "웹 3열 셸이 접히는 크기다");
    const nb = normalizeBounds(null, [{ x: 0, y: 0, width: 1920, height: 1080 }], { defaultSize: APP_WINDOW_DEFAULT, minSize: APP_WINDOW_MIN });
    assert.deepEqual(nb, { width: 1280, height: 840 });
    assert.deepEqual(normalizeBounds({ width: 100, height: 100 }, [], { defaultSize: APP_WINDOW_DEFAULT, minSize: APP_WINDOW_MIN }), { width: 900, height: 600 }, "웹 창 최소치가 안 먹는다");
    assert.deepEqual(normalizeBounds(null, []), { width: DEFAULT_SIZE.width, height: DEFAULT_SIZE.height }, "옵션 없으면 마법사 기본 그대로");
    // 로그인 상태 전이 → 창 전환(syncWindows): 판정은 windowSyncPlan(WS2~WS4), 여기는 배선. 로그인이 풀리면 실린 화면을 **보이든 말든** 내린다.
    const sy = main.slice(main.indexOf("function syncWindows"), main.indexOf("function dropAppPage"));
    assert.match(sy, /const plan = windowSyncPlan\(\{ was: wasSignedIn, now, appVisible: appWinVisible\(\), signinVisible: signinVisible\(\), flowBusy: signingIn \|\| linkBusy \}\);/, "창 맞추기가 판정 함수를 안 쓴다");
    assert.match(sy, /if \(wasSignedIn && !now\) dropAppPage\(\);/, "로그인 없는 화면을 숨긴 창에 살려 둔다(그 화면도 다리를 부를 수 있다)");
    assert.match(sy, /if \(plan === "to-signin"\) \{ showSignIn\(\); return; \}/);
    assert.match(sy, /if \(plan === "to-app"\) \{ showMain\(\); hideSignIn\(\); \}/);
    assert.match(main, /const wasSignedIn = signedInOf\(state\);/); assert.match(main, /syncWindows\(wasSignedIn\);/, "refreshState 가 전이를 안 본다");
    const dp = main.slice(main.indexOf("function dropAppPage"), main.indexOf("async function refreshNodeStatus"));
    assert.match(dp, /appLoaded = \{ url: null, token: null \};/); assert.match(dp, /pendingSettings = null;/);
    assert.match(dp, /appWin\.loadURL\("about:blank"\)/, "내린 화면이 창에 그대로 남는다");
    // 업데이트 자동 적용의 '보고 있나' 는 두 창 다
    assert.match(main, /windowVisible: anyWindowVisible\(\)/, "웹 창을 보는 중에도 자동 적용된다");
    assert.match(main, /const anyWindowVisible = \(\) => signinVisible\(\) \|\| appWinVisible\(\);/);
    // 설치 창의 카드 · 단추(app-card · openApp · webError · IPC.OPEN_APP)는 그 창과 함께 없앴다.
    assert.equal(IPC.OPEN_APP, undefined, "로그인 창 계약에 워크스페이스 창을 여는 채널이 남아 있다");
    assert.ok(!/webError/.test(main), "없앤 카드의 상태(webError)가 남아 있다");
    // 트레이: 로그인 + 설정까지 끝났으면 '라이블리 열기' + '설치·노드 설정…'(→ 워크스페이스 화면의 «이 컴퓨터 설정» 칸)
    const ready = trayMenuModel({ ...okState, nodeRunning: true, nodeRegistered: true, gatewayUrl: GW });
    assert.ok(ready.some((m) => m.id === "open" && m.label === "라이블리 열기"));
    assert.ok(ready.some((m) => m.id === "settings"), "갖춰진 뒤 설정 칸으로 가는 문이 없다");
    const not = trayMenuModel({ ...okState, loggedIn: false });
    assert.ok(not.some((m) => m.id === "open" && m.label === "창 열기") && !not.some((m) => m.id === "settings"));
    assert.match(main, /if \(id === "settings" \|\| id === "setup"\) return openComputerSettings\(\);/, "트레이의 설정 항목이 설정 칸으로 안 간다");
    const oc = main.slice(main.indexOf("function openComputerSettings"), main.indexOf("function flushSettings"));
    assert.match(oc, /if \(!signedInOf\(state\)\) return showSignIn\(\);/, "로그인 안 된 사람에게 워크스페이스 화면을 연다");
    assert.ok(oc.indexOf("pendingSettings = { at: Date.now() };") < oc.indexOf("showMain();") && oc.indexOf("showMain();") < oc.indexOf("flushSettings();"), "설정 칸 알림을 들고 화면을 연 뒤 보내는 순서가 아니다");
  });
}


// ── P. 로그인 셸 PATH 보강 (#1541 · login-path.mjs) — GUI 최소 PATH 로 CLI 를 몰던 근본 원인 ─────────
{
  const { mergePath, extractPath, loginShellCmds, enrichPathFromLoginShell } = await import("./login-path.mjs");
  t("P1 합집합 — 로그인 셸 우선·중복/빈 조각 제거·현재 PATH 성분 보존", () => {
    assert.equal(mergePath("/a:/b:/usr/bin", "/usr/bin:/bin:/c", ":"), "/a:/b:/usr/bin:/bin:/c");
    assert.equal(mergePath("", "/usr/bin:/bin", ":"), "/usr/bin:/bin");
    assert.equal(mergePath("/a::/a", "", ":"), "/a");
  });
  t("P2 마커 추출 — 셸 rc 잡음(모트·에코)에 안 속는다", () => {
    assert.equal(extractPath("Welcome!\n<<<LIVELY_PATH:/a:/b>>>"), "/a:/b");
    assert.equal(extractPath("no marker"), null);
    assert.equal(extractPath(""), null);
  });
  t("P3 질의 명령 — SHELL 존중, GUI(미설정)는 darwin=zsh 폴백, -lc + -ilc 두 프로브(.zshrc 커버)", () => {
    const cmds = loginShellCmds({ SHELL: "/bin/bash" }, "darwin");
    assert.equal(cmds.length, 2, "-lc 와 -ilc 두 번 물어야 한다(.zshrc 에만 PATH 를 넣는 nvm 설치 커버)");
    assert.ok(cmds.every(([sh]) => sh === "/bin/bash"), "SHELL 을 존중하지 않는다");
    assert.equal(loginShellCmds({}, "darwin")[0][0], "/bin/zsh");
    assert.equal(loginShellCmds({}, "linux")[0][0], "/bin/sh");
    assert.deepEqual(cmds.map(([, argv]) => argv[0]), ["-lc", "-ilc"],
      "-lc(안전·검증됨) 먼저 -ilc 다음이어야 한다 — 결과 순서가 곧 PATH 우선순위");
  });
  t("P4 ★ enrich — 두 프로브 합집합으로 env.PATH 를 덮고, 프로브별 격리, win32/실패는 무해", () => {
    // 표1·2·10: 합집합(-ilc 에만 있는 nvm 경로 포함) + 프로브 2회 호출 배선
    const env = { SHELL: "/bin/zsh", PATH: "/usr/bin:/bin" };
    const calls = [];
    const got = enrichPathFromLoginShell(env, "darwin", (_sh, argv) => {
      calls.push(argv[0]);
      return argv[0] === "-lc" ? "<<<LIVELY_PATH:/opt/homebrew/bin:/usr/bin>>>"
                               : "<<<LIVELY_PATH:/Users/u/.nvm/versions/node/v20/bin:/usr/bin>>>";
    });
    assert.equal(got, "/opt/homebrew/bin:/usr/bin:/Users/u/.nvm/versions/node/v20/bin:/bin",
      "대화형(-ilc)에서만 나오는 nvm 경로가 합집합에 빠졌다");
    assert.equal(env.PATH, got, "env.PATH 에 심지 않으면 자식이 못 물려받는다");
    assert.deepEqual(calls, ["-lc", "-ilc"], "프로브가 2회 다 불리지 않았다(관측 장치 죽음)");
    // 표3: -ilc 실패(예외/타임아웃)여도 -lc 결과는 살린다
    const e1 = { PATH: "/usr/bin" };
    const g1 = enrichPathFromLoginShell(e1, "darwin", (_sh, argv) => {
      if (argv[0] === "-ilc") throw new Error("대화형 rc 죽음");
      return "<<<LIVELY_PATH:/opt/homebrew/bin>>>";
    });
    assert.equal(g1, "/opt/homebrew/bin:/usr/bin", "-ilc 실패가 -lc 결과까지 죽였다(프로브 격리 위반)");
    // 표8: 한 프로브가 마커 없는 출력이면 그 프로브만 무시
    const e8 = { PATH: "/usr/bin" };
    const g8 = enrichPathFromLoginShell(e8, "darwin", (_sh, argv) =>
      argv[0] === "-ilc" ? "rc 잡음만 있고 마커 없음" : "<<<LIVELY_PATH:/opt/homebrew/bin>>>");
    assert.equal(g8, "/opt/homebrew/bin:/usr/bin", "마커 없는 프로브를 무시하지 못했다");
    // 표5: win32 는 프로브 호출 0건
    const w = { PATH: "C:\\x" };
    assert.equal(enrichPathFromLoginShell(w, "win32", () => { throw new Error("호출되면 안 된다"); }), null);
    assert.equal(w.PATH, "C:\\x");
    // 표4: 전 프로브 실패 = null, PATH 불변
    const e2 = { PATH: "/usr/bin" };
    assert.equal(enrichPathFromLoginShell(e2, "darwin", () => { throw new Error("셸 실패"); }), null);
    assert.equal(e2.PATH, "/usr/bin", "실패가 PATH 를 건드렸다");
    // 표6: 변화 없음 = null
    assert.equal(enrichPathFromLoginShell({ PATH: "/a" }, "darwin", () => "<<<LIVELY_PATH:/a>>>"), null, "변화 없음 = null");
  });
  t("P5 배선 — 메인이 whenReady 초입(첫 refreshState 전)에 보강한다", () => {
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    const boot = main.slice(main.indexOf("app.whenReady"), main.indexOf("app.whenReady") + 1200);
    const at = boot.indexOf("enrichPathFromLoginShell");
    assert.ok(at >= 0, "whenReady 에서 PATH 를 보강하지 않는다");
    assert.ok(at < boot.indexOf("refreshState"), "첫 CLI 실행(refreshState deep)보다 앞서야 한다");
  });
}

// ── N. 설치 후 노드 자동 시작 (#1541 · web-shell.nextAfterSetup) — 설치의 끝은 '노드가 돈다'까지 ─────────
{
  const { nextAfterSetup } = await import("./web-shell.mjs");
  t("N1 판정 — 노드가 돌고 있으면 null(재시작 금지), 아니면·모르면 node-start(daemon 은 멱등)", () => {
    assert.equal(nextAfterSetup({ nodeRunning: true }), null, "멀쩡한 노드를 재시작하려 한다");
    assert.equal(nextAfterSetup({ nodeRunning: false }), "node-start");
    assert.equal(nextAfterSetup({ nodeRunning: null }), "node-start", "모름(null)은 시작 쪽 — 안 돌면 시작이 맞고 돌면 멱등");
    assert.equal(nextAfterSetup({}), "node-start");
    assert.equal(nextAfterSetup(null), "node-start");
  });
  t("N4 ★ 이 컴퓨터가 게이트웨이 박스면 노드를 세우지 않는다 (#2592) — 확답일 때만", () => {
    // 그 박스에 노드를 세우면 그 노드는 게이트웨이와 같은 tmux 를 보고 중앙 세션을 자기 것으로 보고한다
    //  (접속이 노드 릴레이로 새고 목록에 거짓 좌표가 붙는다 — dev 실측 2026-09-03).
    assert.equal(nextAfterSetup({ nodeSelfBox: true, nodeRunning: false }), null, "게이트웨이 박스에 노드를 세우려 한다");
    assert.equal(nextAfterSetup({ nodeSelfBox: true }), null);
    // 🔴 반대 방향이 더 비싸다 — «모름» 을 건너뛰기로 읽으면 **멀쩡한 멤버 PC 가 설치를 마쳐도 노드가 안 선다.**
    //  그래서 확답(=== true)일 때만 건너뛴다. null·undefined·false 는 전부 종전대로 시작 쪽이다.
    assert.equal(nextAfterSetup({ nodeSelfBox: null, nodeRunning: false }), "node-start", "모름을 건너뛰기로 읽었다");
    assert.equal(nextAfterSetup({ nodeSelfBox: undefined, nodeRunning: false }), "node-start");
    assert.equal(nextAfterSetup({ nodeSelfBox: false, nodeRunning: false }), "node-start");
    // 경계 — 문자열 "true" 같은 느슨한 값에 넘어가면 안 된다(status --json 이 3상을 그대로 나른다는 계약).
    assert.equal(nextAfterSetup({ nodeSelfBox: "true", nodeRunning: false }), "node-start", "불리언이 아닌 값을 확답으로 읽었다");
  });
  t("N3 ★ 배포 모양으로 분기하지 않는다(#2044 결정) — 매니지드든 셀프호스트든 설치의 끝은 노드다", () => {
    // 상태에 어떤 배포 힌트가 실려 와도 판정이 흔들리면 안 된다. 매니지드에서 노드가 조용히 실패하던 원인은
    //  코어(노드 WS 가 테넌트 컨텍스트 밖)였고, 여기에 조건을 붙여 증상을 가리는 쪽으로 가면 안 된다.
    for (const extra of [{ gatewayUrl: "https://acme.app.lvly.io" }, { gatewayUrl: "https://dev.lvly.io" }, { managed: true }, { managed: false }]) {
      assert.equal(nextAfterSetup({ nodeRunning: false, ...extra }), "node-start", JSON.stringify(extra));
    }
    // 소스에도 배포 분기가 없어야 한다 — 위 표는 우리가 아는 힌트만 덮는다.
    const src = readFileSync(fileURLToPath(new URL("./web-shell.mjs", import.meta.url)), "utf8");
    const fn = src.slice(src.indexOf("export function nextAfterSetup("));
    const body = fn.slice(0, fn.indexOf("\n}") + 2);
    assert.ok(!/managed|lvly\.io|tenant|gatewayUrl/i.test(body), "배포 모양을 보고 갈라진다: " + body);
  });
  //  #5965 2026-12-07 «창은 하나»: 설치는 설치 창의 onboard(`setup`)가 아니라 «이 컴퓨터 설정» 의 applySetup 이 한다. 규약은 같다 —
  //   명령어 확보 · 로그인 저장이 실패하면 그 자리에서 결과를 돌려주고, 노드는 그 둘이 성공한 뒤에만 판정(nextAfterSetup) · 시작한다.
  t("N2 배선 — applySetup 이 명령어 · 로그인 저장 **성공 후에만** node-start 를 잇고, 실패면 그 자리에서 결과를 돌려준다", () => {
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    const fn = main.slice(main.indexOf("async function applySetup("), main.indexOf("async function computerSetupApply("));
    assert.ok(fn.length > 500, "applySetup 을 못 잘랐다");
    const at = (k) => { const i = fn.indexOf(k); assert.ok(i >= 0, `applySetup 에 없다: ${k}`); return i; };
    //  #6015 — 로그인 걸음(토큰 받기 · 화면의 워크스페이스와 서버의 답이 같은가)은 workspaceLogin 으로 나왔다(AI 로그인도 같이 쓴다).
    //   멈추는 자리는 그대로다: 토큰을 못 받았거나 주소가 다르면 그 사유로 실패를 답하고, applySetup 은 그 자리에서 결과를 돌려준다.
    const wl = main.slice(main.indexOf("async function workspaceLogin(target) {"), main.indexOf("async function applySetup("));
    assert.ok(wl.length > 300, "workspaceLogin 을 못 잘랐다");
    const wat = (k) => { const i = wl.indexOf(k); assert.ok(i >= 0, `workspaceLogin 에 없다: ${k}`); return i; };
    const grantFail = wat('if (!g.ok) return { ok: false, error: g.error || "로그인 정보를 받지 못했습니다." };');
    const gwFail = wat('if (normGateway(g.gateway) !== normGateway(target.gateway)) return { ok: false, error: "워크스페이스 주소가 화면과 다릅니다. 워크스페이스를 다시 연 뒤 시도하세요." };');
    const grantOk = wat("return { ok: true, cloud: true, gateway: g.gateway, token: g.token, workspace: g.workspace };");
    assert.ok(grantFail < gwFail && gwFail < grantOk, "주소를 견주기 전에 토큰을 내준다");
    const loginStop = at('if (!login.ok) { markRow("cli", "fail", { reason: login.error }); return finish(); }');
    assert.ok(at("const login = await workspaceLogin(target);") < loginStop, "로그인 걸음을 밟기 전에 결과를 본다");
    const cliFail = at('if (!c.ok) { markRow("cli", "fail", { reason: c.error }); return finish(); }');
    const loginFail = at('if (!lr.ok) { markRow("cli", "fail", { reason: lr.error || "로그인 정보를 저장하지 못했습니다." }); return finish(); }');
    const chainAt = at("if (!nextAfterSetup(state))");
    const nodeAt = at('await start("node-start", {})');
    assert.ok(loginStop < cliFail && cliFail < loginFail, "멈추는 자리의 순서가 틀렸다");
    assert.ok(loginFail < chainAt && chainAt < nodeAt, "실패 가드보다 먼저 노드를 시작하려 한다");
  });
}

// ── 앱 알림 판정 (#1842) ─────────────────────────────────────────────────────
{
  const S = (over) => ({ id: "box-jang-1", label: "세션", harness: "claude", owned: true, agentState: "idle", awaiting: false, working: false, ...over });
  const snap = (arr) => snapshotSessions(arr);
  const kinds = (evs) => evs.map((e) => e.kind);

  t("A1 콜드스타트 — 앱을 켠 첫 폴은 **아무것도 알리지 않는다**(과거가 배너로 되살아나면 안 된다)", () => {
    assert.deepEqual(diffSessions(null, snap([S({ awaiting: true })])), []);
  });
  t("A2 대기 진입 — awaiting false→true 에서만 뜬다(계속 대기 중이면 다시 안 뜬다)", () => {
    const a = snap([S({ awaiting: false })]), b = snap([S({ awaiting: true })]);
    assert.deepEqual(kinds(diffSessions(a, b)), [NOTIFY.WAITING]);
    assert.deepEqual(diffSessions(b, b), [], "같은 대기가 폴링마다 반복되면 30초마다 같은 배너가 된다");
  });
  t("A3 ★ 탭이 없어도(agentState=offline) 대기는 알린다 — 이 프로젝트의 핵심 함정", () => {
    // catalog.ts: agentState 는 탭이 없으면 busy·waiting 을 offline 으로 덮는다. 그 값으로 판정하면
    //  화면을 열어 둔 사람에게만 알림이 가고, 자리를 뜬 사람(=알림이 필요한 사람)에겐 안 뜬다.
    const a = snap([S({ agentState: "offline", awaiting: false })]);
    const b = snap([S({ agentState: "offline", awaiting: true })]);
    assert.deepEqual(kinds(diffSessions(a, b)), [NOTIFY.WAITING]);
    //  #6197 — 판정 본문은 공유 코어(kit/client-core/notify.mjs)로 옮겼다. 본문을 못 찾으면 이 단언은 빈 글을 보고 통과해 버린다 —
    //   그래서 «찾았다» 를 먼저 단언한다(옮겨 간 뒤에도 이 가드가 실제로 그 본문을 본다).
    const src = readFileSync(fileURLToPath(new URL("../../kit/client-core/notify.mjs", import.meta.url)), "utf8");
    const at = src.indexOf("export function diffSessions");
    assert.ok(at >= 0, "diffSessions 본문을 못 찾았다 — 가드가 빈 글을 보고 있다");
    const body = src.slice(at);
    assert.ok(!/\.state\s*===\s*"waiting"|agentState\s*===\s*"waiting"/.test(body), "waiting 판정에 agentState 를 쓰고 있다");
  });
  t("A4 완료 — working true→false", () => {
    assert.deepEqual(kinds(diffSessions(snap([S({ working: true })]), snap([S({ working: false })]))), [NOTIFY.DONE]);
  });
  t("A5 완료와 대기가 같은 순간이면 **대기가 이긴다**(질문은 완료가 아니다)", () => {
    const a = snap([S({ working: true })]), b = snap([S({ working: false, awaiting: true })]);
    assert.deepEqual(kinds(diffSessions(a, b)), [NOTIFY.WAITING]);
  });
  t("A6 ★ 세션이 끝나는 것은 알리지 않는다 (원준 2026-08-24) — 정상·강제 어느 쪽도", () => {
    // 끝난 세션은 목록에서 확인하면 되고, 배너로 부를 만큼 지금 해야 할 일이 없다.
    //  ⚠ working 이 돌던 세션이 exited 로 가면 '완료'로는 잡힌다 — 그건 작업이 끝난 것이라 맞다.
    const idle = snap([S({ agentState: "idle" })]);
    assert.deepEqual(diffSessions(idle, snap([S({ agentState: "exited" })])), []);
    assert.deepEqual(diffSessions(idle, snap([S({ agentState: "exited", oomKilled: true })])), [], "강제 종료도 알리지 않는다");
    assert.ok(!("EXITED" in NOTIFY), "종료 알림 종류가 되살아났다");
  });
  t("A7 새 세션 — 곧장 승인을 물으면 알리고, 그냥 생긴 것은 안 알린다", () => {
    const before = snap([]);
    assert.deepEqual(kinds(diffSessions(before, snap([S({ awaiting: true })]))), [NOTIFY.WAITING]);
    assert.deepEqual(diffSessions(before, snap([S({})])), []);
  });
  t("A8 사라진 세션(회수·정리)은 사건이 아니다", () => {
    assert.deepEqual(diffSessions(snap([S({ working: true })]), snap([])), []);
  });
  t("A9 남의 세션(owned=false)·셸 세션(harness=shell)은 스냅샷에서 빠진다", () => {
    assert.equal(snap([S({ owned: false, awaiting: true })]).size, 0);
    assert.equal(snap([S({ harness: "shell", awaiting: true })]).size, 0);
  });
  t("A10 유형별 끄기 — 끈 종류는 만들지 않는다", () => {
    const a = snap([S({ awaiting: false })]), b = snap([S({ awaiting: true })]);
    assert.deepEqual(diffSessions(a, b, { [NOTIFY.WAITING]: false }), []);
    assert.deepEqual(kinds(diffSessions(a, b, { [NOTIFY.DONE]: false })), [NOTIFY.WAITING], "다른 종류를 꺼도 대기는 산다");
  });
  t("A11 이름 폴백 — title 없으면 label, 둘 다 없으면 '이름 없는 세션'", () => {
    assert.equal(snap([S({ title: "지금 하는 일" })]).get("box-jang-1").name, "지금 하는 일");
    assert.equal(snap([S({ title: "", label: "라벨" })]).get("box-jang-1").name, "라벨");
    assert.equal(snap([S({ title: "", label: "" })]).get("box-jang-1").name, "이름 없는 세션");
  });
  t("A12 배너 계획 — 적으면 개별, 많으면 한 장으로 묶는다(알림 폭탄 방지)", () => {
    const ev = (i) => ({ kind: NOTIFY.WAITING, id: "s" + i, name: "세션" + i });
    assert.equal(planBanners([ev(1), ev(2)]).length, 2);
    const many = planBanners([ev(1), ev(2), ev(3), ev(4)]);
    assert.equal(many.length, 1);
    assert.equal(many[0].event, null, "묶음 배너는 특정 세션으로 보내지 않는다");
    assert.match(many[0].body, /4개/);
  });
  t("A13 문구 — 본문은 어미까지 끝맺는다(ui-copy-complete-sentence-endings)", () => {
    for (const k of [NOTIFY.WAITING, NOTIFY.DONE]) {
      const b = bannerFor({ kind: k, name: "테스트 세션" });
      assert.ok(b.title && b.body, k + " 문구가 비었다");
      assert.ok(b.body.includes("테스트 세션"), k + " 본문에 세션 이름이 없다");
    }
  });
  t("A14 세션 해시 — 형식이 아닌 id 는 주소로 만들지 않는다(응답을 그대로 믿지 않는다)", () => {
    assert.equal(sessionHash("box-jang-8abcdb3b"), "#/s/box-jang-8abcdb3b");
    for (const bad of ["", null, "a b", "../../etc", "javascript:alert(1)", "x".repeat(200)]) assert.equal(sessionHash(bad), null, String(bad));
  });
  // ── #3896 알림을 눌러도 그 화면으로 안 가던 두 자리 — 배너 수명(keepBanner) · 이동 대기(createHashNav) ──
  //  실동작(GC·액자 로딩)은 Electron 이 있어야 재므로 verify-notify-click.mjs 가 대조군과 함께 잰다. 여기는 판정과 배선이다.
  t("A14a ★ 배너를 쥔다 — 상한까지는 그대로, 넘으면 가장 먼저 쥔 것만 놓아 돌려준다(경계: 상한 · 상한+1)", () => {
    const kept = new Set();
    const a = { id: "a" }, b = { id: "b" }, c = { id: "c" };
    assert.deepEqual(keepBanner(kept, a, 2), [], "K1 첫 배너에서 무언가를 놓았다");
    assert.ok(kept.has(a), "K1 쥐지 않았다 — GC 가 가져가면 그 뒤의 클릭이 사라진다");
    assert.deepEqual(keepBanner(kept, b, 2), [], "K2 크기가 상한과 같을 뿐인데 놓았다");
    assert.deepEqual(keepBanner(kept, c, 2), [a], "K3 상한을 넘었는데 가장 먼저 쥔 것을 놓지 않았다");
    assert.deepEqual([...kept], [b, c], "K3 방금 쥔 배너가 밀려났다");
    assert.deepEqual(keepBanner(kept, c, 2), [], "K4 이미 쥔 배너를 다시 넣었더니 무언가를 놓았다");
    assert.equal(kept.size, 2, "K4");
  });
  t("A14b 배너 쥐기 — 빈 입력엔 아무것도 안 하고, 이상한 상한은 기본 상한으로 본다(전부 놓아 버리지 않는다)", () => {
    const kept = new Set();
    assert.deepEqual(keepBanner(kept, null), [], "K5");
    assert.equal(kept.size, 0, "K5 없는 배너를 쥐었다");
    assert.deepEqual(keepBanner(null, { id: "x" }), [], "K5 쥘 자리가 없을 때");
    for (const bad of [0, -1, NaN, 1.5, "3"]) {
      const s = new Set([{ i: 1 }]);
      assert.deepEqual(keepBanner(s, { i: 2 }, bad), [], `K6 상한 ${String(bad)} 에 쥔 배너를 놓았다`);
      assert.equal(s.size, 2, `K6 상한 ${String(bad)}`);
    }
    const full = new Set(Array.from({ length: BANNER_KEEP_MAX }, (_, i) => ({ i })));
    assert.equal(keepBanner(full, { i: "new" }).length, 1, "K6 기본 상한이 BANNER_KEEP_MAX 가 아니다");
  });
  //  가짜 webContents — 보낸 코드를 가짜 location 에 실제로 돌려 **창의 해시가 무엇이 되는지**로 단언한다(코드 문자열 모양을 보지 않는다).
  const fakeWc = ({ loading = false, mainLoading = false, destroyed = false, noMainFrameApi = false, throws = false, rejects = false } = {}) => {
    const wc = {
      state: { loading, mainLoading, destroyed },
      hashes: [],
      isDestroyed: () => wc.state.destroyed,
      isLoading: () => wc.state.loading,
      executeJavaScript: (code) => {
        const loc = { hash: "" };
        new Function("location", code)(loc);
        wc.hashes.push(loc.hash);
        if (throws) throw new Error("창이 사라졌다");
        return rejects ? Promise.reject(new Error("문서가 바뀌었다")) : Promise.resolve();
      },
    };
    if (!noMainFrameApi) wc.isLoadingMainFrame = () => wc.state.mainLoading;
    return wc;
  };
  t("A14c ★ 알림 클릭 이동 — 액자만 싣는 중이면 기다리지 않고 지금 간다(종전: 다시 오지 않을 did-finish-load 를 기다렸다)", () => {
    const idle = fakeWc();
    assert.equal(createHashNav().open(idle, "#/s/a"), "now", "N1");
    assert.deepEqual(idle.hashes, ["#/s/a"], "N1 한가한 창인데 이동하지 않았다");
    const frameOnly = fakeWc({ loading: true, mainLoading: false });
    assert.equal(createHashNav().open(frameOnly, "#/s/b"), "now", "N2 액자만 싣는 중인데 기다리기로 했다");
    assert.deepEqual(frameOnly.hashes, ["#/s/b"], "N2 이동하지 않았다");
  });
  t("A14d 본문을 싣는 중이면 한 곳만 기억했다가 다 실린 뒤 한 번 간다 — 여러 번 누르면 마지막 것", () => {
    const nav = createHashNav();
    const wc = fakeWc({ loading: true, mainLoading: true });
    assert.equal(nav.open(wc, "#/s/a"), "pending", "N3");
    assert.deepEqual(wc.hashes, [], "N3 싣는 도중에 보냈다 — 새 문서가 그 해시를 지운다");
    assert.equal(nav.open(wc, "#/s/b"), "pending", "N4");
    wc.state.loading = wc.state.mainLoading = false;
    assert.equal(nav.loaded(wc), true, "N3 다 실렸는데 기다리던 이동을 하지 않았다");
    assert.deepEqual(wc.hashes, ["#/s/b"], "N4 마지막 클릭 한 번만 가야 한다");
    assert.equal(nav.loaded(wc), false, "N7 같은 클릭이 두 번 쓰였다");
    assert.deepEqual(wc.hashes, ["#/s/b"], "N7");
    assert.equal(createHashNav().loaded(wc), false, "N6 기다리는 게 없는데 이동했다");
  });
  t("A14e 기다리던 클릭은 로드 실패와 «지금 가는 클릭» 이 지운다 — 나중 로드가 옛 화면으로 끌고 가지 않는다", () => {
    const nav = createHashNav();
    const wc = fakeWc({ loading: true, mainLoading: true });
    nav.open(wc, "#/s/old");
    nav.failed();
    wc.state.loading = wc.state.mainLoading = false;
    assert.equal(nav.loaded(wc), false, "N5 실패한 로드의 클릭이 다음 로드에서 되살아났다");
    assert.deepEqual(wc.hashes, [], "N5");
    const nav2 = createHashNav();
    const wc2 = fakeWc({ loading: true, mainLoading: true });
    nav2.open(wc2, "#/s/old");
    wc2.state.loading = wc2.state.mainLoading = false;
    assert.equal(nav2.open(wc2, "#/s/new"), "now", "N8");
    assert.equal(nav2.loaded(wc2), false, "N8 지금 간 뒤에 옛 클릭이 다시 튀어나왔다");
    assert.deepEqual(wc2.hashes, ["#/s/new"], "N8");
  });
  t("A14f 알림 클릭 이동 — 입력이 이상하거나 창이 사라졌으면 아무것도 안 하고, 실패가 새어 나오지 않는다", () => {
    const nav = createHashNav();
    const wc = fakeWc({ loading: true, mainLoading: true });
    for (const bad of ["", null, undefined]) assert.equal(nav.open(wc, bad), "skip", `N9 hash=${String(bad)}`);
    assert.equal(nav.open(null, "#/s/a"), "skip", "N9 창 없음");
    const gone = fakeWc({ destroyed: true });
    assert.equal(nav.open(gone, "#/s/a"), "skip", "N9 파괴된 창");
    wc.state.loading = wc.state.mainLoading = false;
    assert.equal(nav.loaded(wc), false, "N9 건너뛴 클릭이 기다림으로 남았다");
    assert.deepEqual([...wc.hashes, ...gone.hashes], [], "N9 이동이 일어났다");
    assert.equal(createHashNav().open(fakeWc({ loading: true, noMainFrameApi: true }), "#/s/a"), "pending", "N10 isLoadingMainFrame 이 없으면 종전 판정(isLoading)으로 물러서야 한다");
    assert.doesNotThrow(() => createHashNav().open(fakeWc({ throws: true }), "#/s/a"), "N11 executeJavaScript 예외가 새어 나왔다");
    assert.doesNotThrow(() => createHashNav().open(fakeWc({ rejects: true }), "#/s/a"), "N11 거절이 새어 나왔다(처리 안 된 거절은 프로세스를 죽인다)");
  });
  t("A14g 배선 — 띄운 배너를 쥐고 누를 때만 놓으며, 창의 로드 이벤트가 이동 대기를 잇는다", () => {
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    const banner = main.slice(main.indexOf("function showBanner("), main.indexOf("function openHashInApp("));
    assert.ok(/keepBanner\(liveBanners, n\)/.test(banner), "W1 띄운 배너를 쥐지 않는다 — GC 뒤의 클릭이 사라진다");
    assert.ok(/n\.on\("click", \(\) => \{\s*liveBanners\.delete\(n\)/.test(banner), "W2 누른 배너를 놓지 않는다");
    assert.ok(!/on\("close"/.test(banner), "W3 close 로 놓는다 — Windows 는 배너가 알림 센터로 들어갈 때도 close 를 낸다");
    assert.ok(!/\.close\(\)/.test(banner), "W4 놓는 배너에 close() 를 부른다 — 실측(Electron 43.3.0): close() 한 배너는 GC 되지 않아 상한이 울타리 구실을 못 한다");
    const open = main.slice(main.indexOf("function openHashInApp("), main.indexOf("function loadInApp("));
    assert.ok(/hashNav\.open\(appWin\.webContents, hash\)/.test(open), "W5 알림 클릭 이동을 createHashNav 로 하지 않는다");
    assert.ok(!/isLoading\(\)|once\("did-finish-load"/.test(open), "W5 종전 대기(isLoading → did-finish-load)가 남아 있다");
    const on = (ev) => { const i = main.indexOf(`appWin.webContents.on("${ev}"`); return i < 0 ? "" : main.slice(i, main.indexOf("});", i)); };
    assert.ok(/hashNav\.loaded\(/.test(on("did-finish-load")), "W6 다 실린 뒤 기다리던 이동을 하지 않는다");
    assert.ok(/hashNav\.loaded\(/.test(on("did-stop-loading")), "W7 did-stop-loading 에서 기다리던 이동을 안 푼다 — did-finish-load 시점엔 본문이 아직 싣는 중으로 보여 그 틈의 클릭이 사라진다(#4054 실측)");
    const fail = on("did-fail-load");
    assert.ok(fail.indexOf("code === -3") >= 0 && fail.indexOf("hashNav.failed()") > fail.indexOf("code === -3"), "W6 본문 로드 실패(ERR_ABORTED 제외)에서 기다리던 클릭을 버리지 않는다");
    assert.ok(/appWin\.on\("closed", \(\) => \{[^\n]*hashNav\.failed\(\)/.test(main), "W6 창이 닫혀도 기다리던 클릭이 남는다");
  });
  t("A15 배선 — main.mjs 가 알림 폴러를 실제로 걸고 Notification 을 띄운다", () => {
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    assert.ok(/from "\.\/notify\.mjs"/.test(main), "notify.mjs 를 쓰지 않는다");
    assert.ok(/new Notification\(/.test(main), "OS 알림을 띄우지 않는다");
    assert.ok(/setAppUserModelId/.test(main), "Windows 는 AppUserModelId 가 없으면 배너가 안 뜬다");
  });
  t("A16 ★ 트레이엔 알림 설정이 없다 — 설정 자리는 [내 정보 ▸ 알림] 한 곳이다", () => {
    // 두 자리에서 끄고 켜면 저장소가 갈라져 "껐는데 뜬다"가 난다. 사람 단위(서버)로 한 곳에 모은다.
    const ready = { cliFound: true, loggedIn: true, kitInstalled: true, nodeRegistered: true };
    assert.ok(!trayMenuModel(ready).some((m) => m.id === "notify" || String(m.id || "").startsWith("notify:")),
      "트레이에 알림 토글이 남아 있다");
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    assert.ok(!/notify-prefs-local|desktop-notify\.json/.test(main), "앱이 아직 기기별 설정 파일을 본다 — 서버가 정본이다");
  });
  t("A18 사람 알림 — 콜드스타트는 기준선만(지난 24시간이 배너로 쏟아지면 안 된다)", () => {
    const items = [{ key: "comment:1", link: "#/projects2/p/7", text: { title: "밥이 나를 언급했어요", body: "확인해 주세요" } }];
    assert.deepEqual(pickPersonEvents(items, null), [], "seen 이 null(첫 폴)인데 배너를 만들었다");
    assert.equal(pickPersonEvents(items, new Set()).length, 1);
  });
  t("A19 사람 알림 — 이미 띄운 것은 다시 안 띄운다(커서만으로는 폴 경계 중복을 못 막는다)", () => {
    const items = [{ key: "comment:1", link: "#/projects2/p/7", text: { title: "t", body: "b" } }];
    const seen = new Set();
    const first = pickPersonEvents(items, seen);
    assert.equal(first.length, 1);
    rememberSeen(seen, first);
    assert.deepEqual(pickPersonEvents(items, seen), [], "같은 key 가 두 번 떴다");
  });
  t("A20 사람 알림 — 끄면 안 뜨고, key 기억은 상한에서 오래된 것부터 잊는다", () => {
    const items = [{ key: "k1", text: { title: "t", body: "b" } }];
    assert.deepEqual(pickPersonEvents(items, new Set(), { [NOTIFY.PERSON]: false }), []);
    const seen = new Set();
    rememberSeen(seen, Array.from({ length: SEEN_MAX + 50 }, (_, i) => ({ key: "k" + i })));
    assert.equal(seen.size, SEEN_MAX);
    assert.ok(!seen.has("k0"), "가장 오래된 key 가 남아 있다 — 상한이 안 먹었다");
    assert.ok(seen.has("k" + (SEEN_MAX + 49)), "가장 최근 key 가 사라졌다");
  });
  t("A21 사람 알림 링크 — 해시 형태만 통과시킨다(서버가 준 값이라도 다시 본다)", () => {
    assert.equal(personLink("#/projects2/p/7"), "#/projects2/p/7");
    assert.equal(personLink("#/open/talk?ch=5&m=30&t=1792563307441"), "#/open/talk?ch=5&m=30&t=1792563307441", "#4769 앱 알림은 물음표 뒤 값으로 자리를 가리킨다");
    for (const bad of ["", null, "https://evil.example/x", "javascript:alert(1)", "#/a b", "#/" + "x".repeat(300)]) {
      assert.equal(personLink(bad), null, String(bad));
    }
    assert.equal(pickPersonEvents([{ key: "k", link: "https://evil.example", text: { title: "t", body: "b" } }], new Set())[0].link, null,
      "바깥 주소가 알림 클릭 대상으로 살아남았다");
  });
  t("A22 사람 알림 — 많으면 한 장으로 묶고, 묶음은 특정 화면으로 보내지 않는다", () => {
    const ev = Array.from({ length: 5 }, (_, i) => ({ key: "k" + i, title: "t" + i, body: "b", link: "#/x" }));
    const plan = planPersonBanners(ev);
    assert.equal(plan.length, 1);
    assert.equal(plan[0].event, null);
    assert.match(plan[0].body, /5개/);
  });
  t("A23 배선 — 앱이 사람 알림 피드를 폴링하고, 실패하면 커서를 전진시키지 않는다", () => {
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    const fn = main.slice(main.indexOf("async function pollPersonFeed("));
    assert.ok(/\/api\/ui\/notify\/feed/.test(fn), "알림 피드를 부르지 않는다");
    const guardAt = fn.indexOf("if (!res.ok) return;");
    const cursorAt = fn.indexOf("personSince =");
    assert.ok(guardAt >= 0 && guardAt < cursorAt, "실패 가드보다 먼저 커서를 전진시킨다 — 그 사이 알림이 영영 사라진다");
    assert.ok(/personSeen = null/.test(main), "로그아웃에서 기준선을 버리지 않는다 — 다시 로그인하면 과거가 쏟아진다");
  });
  t("A24 실시간 전이표 — 병렬 세션에서 가장 자주 기다리는 신호는 busy→idle(끝났다)", () => {
    assert.equal(phaseEventKind("busy", "idle"), NOTIFY.DONE);
    assert.equal(phaseEventKind("idle", "waiting"), NOTIFY.WAITING);
    assert.equal(phaseEventKind("busy", "waiting"), NOTIFY.WAITING);
    assert.equal(phaseEventKind(null, "waiting"), NOTIFY.WAITING, "첫 보고가 대기면 알린다");
    assert.equal(phaseEventKind(null, "idle"), null, "첫 보고가 idle 인 건 '끝난 것'이 아니라 그냥 쉬는 것이다");
    assert.equal(phaseEventKind("idle", "busy"), null, "일을 시작한 건 알릴 일이 아니다");
    assert.equal(phaseEventKind("waiting", "waiting"), null);
  });
  t("A25 스트림 사건 — 끈 종류·이미 본 key·모르는 형식은 배너가 되지 않는다", () => {
    const ev = { type: "session", id: "box-jang-1", name: "빌드", prev: "busy", phase: "idle", key: "s:1:idle:100" };
    assert.equal(streamEvent(ev, new Set()).kind, NOTIFY.DONE);
    assert.equal(streamEvent(ev, new Set([ev.key])), null, "재연결 직후 같은 사건이 다시 떴다");
    assert.equal(streamEvent(ev, new Set(), { [NOTIFY.DONE]: false }), null);
    assert.equal(streamEvent({ type: "other", id: "x" }, new Set()), null);
    assert.equal(streamEvent({ type: "session", prev: "busy", phase: "idle" }, new Set()), null, "id 없는 사건은 갈 곳이 없다");
    assert.equal(streamEvent({ ...ev, name: "" }, new Set()).name, "이름 없는 세션");
  });
  t("A26 SSE 파싱 — 미완성 프레임은 버퍼에 남긴다(반쪽 JSON 을 파싱하면 사건을 잃는다)", () => {
    const a = parseSse("event: session\ndata: {\"id\":1}\n\n: ping\n\nevent: session\ndata: {\"id\":2");
    assert.deepEqual(a.events, [{ id: 1 }], "ping 주석이 사건으로 잡히거나 반쪽 프레임이 파싱됐다");
    assert.ok(a.rest.includes("\"id\":2"), "미완성 프레임이 버려졌다 — 다음 조각과 이어지지 못한다");
    const b = parseSse(a.rest + "}\n\n");
    assert.deepEqual(b.events, [{ id: 2 }], "이어붙인 프레임이 복원되지 않았다");
    assert.deepEqual(parseSse("data: {깨진\n\n").events, [], "깨진 프레임 하나가 예외로 스트림을 끊으면 안 된다");
  });
  t("A27 재연결 — 지수 백오프에 상한(게이트웨이 재시작 중 초당 재접속 금지)", () => {
    assert.equal(reconnectDelay(0), 1000);
    assert.equal(reconnectDelay(1), 2000);
    assert.ok(reconnectDelay(3) < reconnectDelay(4));
    assert.equal(reconnectDelay(99), 30_000, "상한이 없다");
  });
  t("A28 배선 — 스트림이 살아 있으면 폴링은 배너를 만들지 않되 기준선은 늘 갱신한다", () => {
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    assert.ok(/fetch\(streamUrl\(gw\)/.test(main), "실시간 스트림에 붙지 않는다(주소는 notify.streamUrl — A45)");
    const poll = main.slice(main.indexOf("async function pollNotifications("), main.indexOf("async function pollPersonFeed("));
    const snapAt = poll.indexOf("notifySnapshot = next;");
    const gateAt = poll.indexOf("if (!streamAlive)");
    assert.ok(snapAt >= 0 && gateAt > snapAt, "게이팅이 기준선 갱신보다 앞이다 — 연결이 끊기면 폴링이 못 이어받는다");
    assert.ok(/streamAlive = true/.test(main) && /streamAlive = false/.test(main), "연결 상태를 갱신하지 않는다");
    assert.ok(/finally\s*{[^}]*streamAlive = false/s.test(main), "끊길 때 상태를 되돌리지 않는다 — 영영 폴링 배너가 막힌다");
    assert.ok(/scheduleStreamRetry/.test(main), "재연결이 배선되지 않았다");
  });
  // #2041 — 웹 셸에서 같은 코드 모양이 실제로 재접속 폭주를 냈다(브라우저 실측: 20초에 19번).
  //  '붙었나'로 카운터를 되돌리면, 서버가 붙자마자 끊는 상황에서 백오프가 매번 첫 칸으로 돌아가
  //  지수 백오프를 써 놓고 없는 것과 같아진다. 그래서 '붙어서 얼마나 살았나'로 판정한다.
  t("A29 ★백오프는 '붙었나'가 아니라 '붙어서 살았나'로 되돌린다 — 즉시 끊기는 서버에 초당 재접속 금지", () => {
    assert.equal(stableStream(0), false, "붙자마자 끊긴 연결은 실패의 한 종류다");
    assert.equal(stableStream(9_999), false, "경계 직전 — 아직 아니다");
    assert.equal(stableStream(10_000), true, "10초를 버텼으면 정상 연결");
    assert.equal(stableStream(undefined), false, "값이 없으면 되돌리지 않는다(안전한 쪽)");
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    const conn = main.slice(main.indexOf("async function connectNotifyStream("), main.indexOf("function scheduleStreamRetry("));
    assert.ok(!/streamAlive = true;\s*streamTries = 0;/.test(conn),
      "★붙는 순간 카운터를 0 으로 되돌린다 — 즉시 끊기는 서버에 초당 한 번씩 재접속한다(#2041 실측)");
    assert.ok(/stableStream\(/.test(conn), "안정연결 판정을 쓰지 않는다");
  });

  // ── #4054 알림의 워크스페이스 — 배너 윗줄(D1~D8) · 누르면 어디로 가나(K1~K12) ──────────────────
  //  신고(상민님 2026-09-17): 보고 있지 않은 워크스페이스의 작업완료 알림을 누르면 전환되지 않고 지금 워크스페이스에서
  //  세션을 열려다 실패한다 · 모든 알림 윗줄에 어느 워크스페이스인지 적어야 한다.
  const CP_ORIGINS = ["https://app.lvly.io"];
  const GW = "https://lively-46e3.app.lvly.io";
  const WS_ID = "244ae282-255c-4cdb-843c-26c250e366a8";
  const ENTER = `https://app.lvly.io/ws/${WS_ID}/enter`;
  const HERE = { slug: "lively-46e3", name: "Lively", current: true, via: "same" };
  const OTHER = { slug: "soltimal-adce", name: "NCEO", current: false, via: "enter", enter: ENTER };
  const REG = (slug, name) => ({ slug, name, current: false, via: "header" });
  t("A30 D1 ★ 이름을 알면 윗줄(제목)이 워크스페이스 — macOS 는 무슨 일을 부제로, 그 밖은 본문 앞에", () => {
    const ev = { kind: NOTIFY.DONE, id: "box-a-1", name: "빌드 고치기", ws: OTHER };
    assert.deepEqual(bannerFor(ev, "darwin"), { title: "NCEO", subtitle: "작업을 마쳤어요", body: "빌드 고치기" });
    assert.deepEqual(bannerFor(ev, "win32"), { title: "NCEO", body: "작업을 마쳤어요 — 빌드 고치기" });
    assert.deepEqual(bannerFor(ev, "linux"), { title: "NCEO", body: "작업을 마쳤어요 — 빌드 고치기" });
    assert.ok(!("subtitle" in bannerFor(ev, "win32")), "부제는 macOS 전용이다 — 다른 OS 에선 버려져 무슨 일인지가 사라진다");
  });
  t("A31 D2 확인 대기 — 윗줄은 워크스페이스, 무슨 일은 «확인을 기다려요»", () => {
    const ev = { kind: NOTIFY.WAITING, id: "box-a-2", name: "배포 승인", ws: HERE };
    const mac = bannerFor(ev, "darwin");
    assert.equal(mac.title, "Lively");
    assert.equal(mac.subtitle, "확인을 기다려요");
    assert.ok(mac.body.includes("배포 승인"));
    assert.deepEqual(bannerFor(ev, "win32"), { title: "Lively", body: "확인을 기다려요 — 배포 승인" });
  });
  t("A32 D3·D8 이름이 없거나(구 게이트웨이) 공백뿐이면 종전 모양 그대로", () => {
    const legacyDone = { title: "작업을 마쳤어요", body: "빌드" };
    assert.deepEqual(bannerFor({ kind: NOTIFY.DONE, name: "빌드" }, "darwin"), legacyDone);
    assert.deepEqual(bannerFor({ kind: NOTIFY.DONE, name: "빌드", ws: { ...HERE, name: "   " } }, "darwin"), legacyDone);
    assert.deepEqual(bannerFor({ kind: NOTIFY.DONE, name: "빌드", ws: { slug: "Bad Slug", name: "X" } }, "darwin"), legacyDone, "형식 아닌 표시를 믿었다");
    assert.deepEqual(bannerFor({ kind: NOTIFY.WAITING, name: "승인" }), { title: "확인을 기다려요", body: "승인 — 눌러서 이어가세요." });
  });
  t("A33 D4 사람 알림 — 윗줄 워크스페이스, 무슨 일 = 서버 제목, 본문 = 서버 본문(매인 워크스페이스 표시가 붙는다)", () => {
    const items = [{ key: "p1", link: "#/projects2/p/7", text: { title: "장원준님이 댓글을 남겼어요", body: "확인 부탁드려요." } }];
    const evs = pickPersonEvents(items, new Set(), undefined, HERE);
    assert.deepEqual(evs[0].ws, HERE, "사람 알림에 매인 워크스페이스 표시가 안 붙었다");
    const [b] = planPersonBanners(evs, undefined, "darwin");
    assert.deepEqual({ title: b.title, subtitle: b.subtitle, body: b.body }, { title: "Lively", subtitle: "장원준님이 댓글을 남겼어요", body: "확인 부탁드려요." });
    const [w] = planPersonBanners(evs, undefined, "win32");
    assert.deepEqual({ title: w.title, body: w.body }, { title: "Lively", body: "장원준님이 댓글을 남겼어요 — 확인 부탁드려요." });
    const [old] = planPersonBanners(pickPersonEvents(items, new Set()), undefined, "win32");
    assert.deepEqual({ title: old.title, body: old.body }, { title: "장원준님이 댓글을 남겼어요", body: "확인 부탁드려요." }, "표시 없는 사람 알림이 종전 모양이 아니다");
    // 폴링 사건에도 매인 워크스페이스 표시가 붙는다
    const a = new Map([["s1", { id: "s1", name: "x", awaiting: false, working: true }]]);
    const bb = new Map([["s1", { id: "s1", name: "x", awaiting: false, working: false }]]);
    assert.deepEqual(diffSessions(a, bb, undefined, HERE)[0].ws, HERE);
    assert.equal(diffSessions(a, bb)[0].ws, null);
  });
  t("A34 D5·D6 묶음 — 한 워크스페이스면 그 이름이 윗줄, 섞이면 «라이블리» + 워크스페이스 수", () => {
    const ev = (i, ws) => ({ kind: NOTIFY.DONE, id: "s" + i, name: "세션" + i, ws });
    const same = planBanners([1, 2, 3, 4].map((i) => ev(i, OTHER)), undefined, "darwin");
    assert.equal(same.length, 1);
    assert.deepEqual({ title: same[0].title, subtitle: same[0].subtitle, event: same[0].event }, { title: "NCEO", subtitle: "작업을 마쳤어요", event: null });
    assert.match(same[0].body, /4개/);
    const mixed = digestFor([ev(1, OTHER), ev(2, HERE), ev(3, OTHER), ev(4, HERE)], "darwin");
    assert.equal(mixed.title, "라이블리");
    assert.match(mixed.body, /워크스페이스 2곳/);
    assert.match(mixed.body, /4개/);
    // 사람 알림 묶음은 부제로 쓸 «무슨 일» 이 없다 — 빈 말(«라이블리»)을 부제로 올리지 않는다
    const people = digestFor([1, 2, 3, 4].map((i) => ({ kind: NOTIFY.PERSON, key: "k" + i, title: "t", body: "b", ws: HERE })), "darwin");
    assert.deepEqual(people, { title: "Lively", body: "새 알림이 4개 있어요." });
    // 표시가 하나라도 없으면 종전 묶음 문구
    assert.equal(digestFor([ev(1, OTHER), ev(2, null)], "darwin").title, "작업을 마쳤어요");
  });
  t("A35 D7 이름 상한 — 60자에서 자르고 한 줄로 접는다", () => {
    const long = "가".repeat(WS_NAME_MAX + 5);
    assert.equal(WS_NAME_MAX, 60);
    assert.equal(bannerFor({ kind: NOTIFY.DONE, name: "x", ws: { ...HERE, name: long } }, "win32").title, "가".repeat(60));
    assert.equal(wsLabelOf({ ...HERE, name: " 라이블리\n  팀 " }).name, "라이블리 팀");
  });
  t("A36 표시 검증(wsLabelOf) — slug 모양·가는 길 셋만, 입장 주소는 enter 일 때만 싣는다", () => {
    for (const bad of [null, undefined, "x", 3, {}, { slug: "" }, { slug: "Has Space" }, { slug: "../x" }, { slug: "-a" }]) assert.equal(wsLabelOf(bad), null, JSON.stringify(bad));
    assert.deepEqual(wsLabelOf({ slug: "A-1", name: "n", current: "yes", via: "weird", enter: ENTER }), { slug: "a-1", name: "n", current: false, via: "same" });
    assert.deepEqual(wsLabelOf(OTHER), OTHER);
    assert.equal(wsLabelOf({ ...HERE, url: "https://x.app.lvly.io/ui/" }).url, undefined, "same 표시에 주소를 실었다");
    assert.equal(wsLabelOf({ ...OTHER, url: "https://soltimal-adce.app.lvly.io/ui/" }).url, "https://soltimal-adce.app.lvly.io/ui/");
    assert.equal(wsLabelOf({ ...OTHER, enter: 42 }).enter, undefined);
    assert.deepEqual(streamEvent({ type: "session", id: "box-a-1", name: "n", prev: "busy", phase: "idle", key: "k", ws: OTHER }, new Set()).ws, OTHER, "스트림 사건의 표시를 버렸다");
    assert.equal(streamEvent({ type: "session", id: "box-a-1", name: "n", prev: "busy", phase: "idle", key: "k2" }, new Set()).ws, null);
  });
  t("A37 K1 갈 곳이 없으면(묶음·형식 아닌 id·바깥 링크) 앱 창만 연다", () => {
    for (const ev of [null, undefined, { kind: NOTIFY.DONE, id: "a b", ws: HERE }, { kind: NOTIFY.PERSON, link: "https://evil.example", ws: OTHER }]) {
      assert.deepEqual(clickTarget(ev, { gatewayUrl: GW, windowUrl: GW + "/ui/", cpOrigins: CP_ORIGINS }), { how: "app" }, JSON.stringify(ev));
    }
  });
  t("A38 K2 표시 없는 사건(구 게이트웨이)은 종전처럼 지금 창의 해시", () => {
    assert.deepEqual(clickTarget({ id: "box-a-1" }, { gatewayUrl: GW, windowUrl: "https://elsewhere.example/ui/", cpOrigins: CP_ORIGINS }), { how: "hash", hash: "#/s/box-a-1" });
  });
  t("A39 K3·K9 매인 워크스페이스 사건 + 창이 그 주소(또는 창 없음) → 해시", () => {
    const ctx = { gatewayUrl: GW, cpOrigins: CP_ORIGINS };
    assert.deepEqual(clickTarget({ id: "box-a-1", ws: HERE }, { ...ctx, windowUrl: GW + "/ui/#/home" }), { how: "hash", hash: "#/s/box-a-1" });
    assert.deepEqual(clickTarget({ id: "box-a-1", ws: HERE }, { ...ctx, windowUrl: null }), { how: "hash", hash: "#/s/box-a-1" });
    assert.deepEqual(clickTarget({ link: "#/projects2/p/7", ws: HERE }, { ...ctx, windowUrl: GW + "/ui/" }), { how: "hash", hash: "#/projects2/p/7" });
  });
  t("A40 K4·K11 ★ 창이 다른 출처를 싣고 있으면 해시를 거기 꽂지 않고 매인 곳을 다시 싣는다(스킴·포트만 달라도 다른 곳)", () => {
    const ctx = { gatewayUrl: GW, cpOrigins: CP_ORIGINS };
    const want = { how: "load", url: GW + "/ui/#/s/box-a-1" };
    assert.deepEqual(clickTarget({ id: "box-a-1", ws: HERE }, { ...ctx, windowUrl: "https://soltimal-adce.app.lvly.io/ui/#/home" }), want);
    assert.deepEqual(clickTarget({ id: "box-a-1", ws: HERE }, { ...ctx, windowUrl: "http://lively-46e3.app.lvly.io/ui/" }), want);
    assert.deepEqual(clickTarget({ id: "box-a-1", ws: HERE }, { ...ctx, windowUrl: "https://lively-46e3.app.lvly.io:8443/ui/" }), want);
  });
  t("A41 K5 ★ 다른 워크스페이스(enter) → 앱 창은 두고 브라우저로 계정 서버 입장 주소 + 착지 해시", () => {
    for (const windowUrl of [null, GW + "/ui/"]) {
      assert.deepEqual(clickTarget({ id: "box-sangmin-yoon-b0b0", ws: OTHER }, { gatewayUrl: GW, windowUrl, cpOrigins: CP_ORIGINS }),
        { how: "external", url: `${ENTER}?to=%23%2Fs%2Fbox-sangmin-yoon-b0b0` });
    }
    // 착지 해시는 사람 링크도 같다
    assert.deepEqual(clickTarget({ link: "#/projects2/p/7", ws: OTHER }, { gatewayUrl: GW, cpOrigins: CP_ORIGINS }),
      { how: "external", url: `${ENTER}?to=%23%2Fprojects2%2Fp%2F7` });
  });
  t("A41b K5b ★ 워크스페이스 웹 화면 주소가 있고 믿을 만하면 그것을 먼저 연다(브라우저 로그인이 없어도 게이트가 되돌려 준다)", () => {
    const withUrl = { ...OTHER, url: "https://soltimal-adce.app.lvly.io/ui/" };
    assert.deepEqual(clickTarget({ id: "box-sangmin-yoon-b0b0", ws: withUrl }, { gatewayUrl: GW, windowUrl: GW + "/ui/", cpOrigins: CP_ORIGINS }),
      { how: "external", url: "https://soltimal-adce.app.lvly.io/ui/#/s/box-sangmin-yoon-b0b0" });
    // 못 믿을 주소면 입장 주소로 물러난다
    const bad = [
      "https://evil.example/ui/", "https://soltimal-adce.app.lvly.io.evil.example/ui/", "https://other-ws.app.lvly.io/ui/",
      "http://soltimal-adce.app.lvly.io/ui/", "https://soltimal-adce.app.lvly.io:8443/ui/", "https://soltimal-adce.app.lvly.io/ui/x",
      "https://soltimal-adce.app.lvly.io/", "https://soltimal-adce.app.lvly.io/ui/?a=1", "https://soltimal-adce.app.lvly.io/ui/#/home",
      "https://u:p@soltimal-adce.app.lvly.io/ui/", "https://soltimal-adce.lvly.io/ui/", "javascript:alert(1)", 42,
    ];
    for (const url of bad) {
      assert.deepEqual(clickTarget({ id: "box-a-1", ws: { ...OTHER, url } }, { gatewayUrl: GW, cpOrigins: CP_ORIGINS }),
        { how: "external", url: `${ENTER}?to=%23%2Fs%2Fbox-a-1` }, String(url));
    }
    // 매인 게이트웨이를 모르거나 상위 도메인이 한 칸이면 형제를 가를 수 없다 → 입장 주소
    assert.equal(tenantUrlWith(withUrl.url, "soltimal-adce", "#/s/x", null), null);
    assert.equal(tenantUrlWith("https://soltimal-adce.lvly.io/ui/", "soltimal-adce", "#/s/x", "https://lvly.io"), null);
    // 매인 곳 자신을 다른 워크스페이스로 싣지 않는다
    assert.equal(tenantUrlWith(GW + "/ui/", "lively-46e3", "#/s/x", GW), null);
    assert.equal(tenantUrlWith(withUrl.url, "soltimal-adce", "#/a b", GW), null, "해시 모양이 아닌데 실었다");
    assert.equal(tenantUrlWith(withUrl.url, "Bad Slug", "#/s/x", GW), null);
    // 주소도 입장 주소도 못 믿으면 어디로도 안 보낸다
    assert.deepEqual(clickTarget({ id: "box-a-1", ws: { ...OTHER, url: "https://evil.example/ui/", enter: "https://evil.example/ws/x/enter" } }, { gatewayUrl: GW, cpOrigins: CP_ORIGINS }), { how: "app" });
  });
  t("A42 K6·K10 입장 주소가 아는 계정 서버가 아니거나 형식이 아니면 어디로도 보내지 않고 앱 창만 연다", () => {
    const bad = [
      undefined, "", "nope",
      `https://evil.example/ws/${WS_ID}/enter`,
      `https://app.lvly.io.evil.example/ws/${WS_ID}/enter`,
      `http://app.lvly.io/ws/${WS_ID}/enter`,
      `https://app.lvly.io:444/ws/${WS_ID}/enter`,
      `https://u:p@app.lvly.io/ws/${WS_ID}/enter`,
      `${ENTER}?to=%23%2Fhome`,
      `${ENTER}#/x`,
      `https://app.lvly.io/ws/${WS_ID}/leave`,
      `https://app.lvly.io/ws/${WS_ID.slice(1)}/enter`,
      `javascript:alert(1)`,
    ];
    for (const enter of bad) {
      assert.deepEqual(clickTarget({ id: "box-a-1", ws: { ...OTHER, enter } }, { gatewayUrl: GW, windowUrl: GW + "/ui/", cpOrigins: CP_ORIGINS }), { how: "app" }, String(enter));
    }
    assert.deepEqual(clickTarget({ id: "box-a-1", ws: OTHER }, { gatewayUrl: GW, cpOrigins: [] }), { how: "app" }, "아는 계정 서버가 없는데 열었다");
    assert.equal(enterUrlWith(ENTER, "#/a b", CP_ORIGINS), null, "해시 모양이 아닌데 실었다");
    assert.equal(enterUrlWith(ENTER, "#/s/x", CP_ORIGINS), `${ENTER}?to=%23%2Fs%2Fx`);
    // 개발용 계정 서버(http) 는 그 출처를 아는 경우에만
    assert.equal(enterUrlWith(`http://127.0.0.1:9000/ws/${WS_ID}/enter`, "#/s/x", ["http://127.0.0.1:9000"]), `http://127.0.0.1:9000/ws/${WS_ID}/enter?to=%23%2Fs%2Fx`);
  });
  t("A43 K7 셀프호스트 다중: 창이 고른 워크스페이스가 사건의 것과 같으면 해시(비었으면 primary)", () => {
    const ctx = { gatewayUrl: "https://olddev.lvly.io", windowUrl: "https://olddev.lvly.io/ui/#/home", cpOrigins: CP_ORIGINS };
    assert.deepEqual(clickTarget({ id: "box-a-1", ws: REG("haru", "하루") }, { ...ctx, windowWs: "HARU " }), { how: "hash", hash: "#/s/box-a-1" });
    assert.deepEqual(clickTarget({ id: "box-a-1", ws: REG("primary", "본사") }, { ...ctx, windowWs: "" }), { how: "hash", hash: "#/s/box-a-1" });
  });
  t("A44 K8 ★ 셀프호스트 다중: 고른 것이 다르거나 모르면 매인 주소를 ?lvly_ws= 로 다시 싣는다", () => {
    const base = { gatewayUrl: "https://olddev.lvly.io", cpOrigins: CP_ORIGINS };
    const want = (slug) => ({ how: "load", url: `https://olddev.lvly.io/ui/?lvly_ws=${slug}#/s/box-a-1` });
    assert.deepEqual(clickTarget({ id: "box-a-1", ws: REG("haru", "하루") }, { ...base, windowUrl: "https://olddev.lvly.io/ui/", windowWs: "" }), want("haru"));
    assert.deepEqual(clickTarget({ id: "box-a-1", ws: REG("haru", "하루") }, { ...base, windowUrl: "https://olddev.lvly.io/ui/", windowWs: null }), want("haru"), "모르는데 해시로 꽂았다");
    assert.deepEqual(clickTarget({ id: "box-a-1", ws: REG("primary", "본사") }, { ...base, windowUrl: "https://olddev.lvly.io/ui/", windowWs: "haru" }), want("primary"));
    assert.deepEqual(clickTarget({ id: "box-a-1", ws: REG("haru", "하루") }, { ...base, windowUrl: "https://other.example/ui/", windowWs: "haru" }), want("haru"), "다른 출처의 선택값을 믿었다");
    // 경로 접두가 있는 게이트웨이도 그 접두를 살린다
    assert.deepEqual(clickTarget({ id: "box-a-1", ws: REG("haru", "하루") }, { gatewayUrl: "https://corp.example.com/lively", windowUrl: null, windowWs: null }),
      { how: "load", url: "https://corp.example.com/lively/ui/?lvly_ws=haru#/s/box-a-1" });
  });
  t("A44b K13 경로 접두 게이트웨이 — 같은 출처의 다른 앱을 싣고 있으면 «이미 매인 곳» 으로 읽지 않는다(#4054 리뷰)", () => {
    const gw = "https://corp.example.com/lively";
    const own = { id: "box-a-1", ws: HERE };
    assert.deepEqual(clickTarget(own, { gatewayUrl: gw, windowUrl: "https://corp.example.com/lively/ui/#/home" }), { how: "hash", hash: "#/s/box-a-1" });
    assert.deepEqual(clickTarget(own, { gatewayUrl: gw, windowUrl: "https://corp.example.com/other-app/" }),
      { how: "load", url: "https://corp.example.com/lively/ui/#/s/box-a-1" }, "같은 출처의 다른 앱에 해시를 꽂았다");
    assert.deepEqual(clickTarget(own, { gatewayUrl: gw, windowUrl: "https://corp.example.com/lively-old/ui/" }),
      { how: "load", url: "https://corp.example.com/lively/ui/#/s/box-a-1" }, "경로 접두의 경계(lively vs lively-old)를 못 갈랐다");
    const reg = { id: "box-a-1", ws: REG("haru", "하루") };
    assert.deepEqual(clickTarget(reg, { gatewayUrl: gw, windowUrl: "https://corp.example.com/other-app/", windowWs: "haru" }),
      { how: "load", url: "https://corp.example.com/lively/ui/?lvly_ws=haru#/s/box-a-1" }, "다른 앱의 선택값을 믿었다");
    assert.deepEqual(clickTarget(reg, { gatewayUrl: gw, windowUrl: "https://corp.example.com/lively/ui/", windowWs: "haru" }), { how: "hash", hash: "#/s/box-a-1" });
  });
  t("A45 K12 스트림은 다른 워크스페이스까지 청한다(all=1) · 웹이 고른 워크스페이스 저장소 키는 웹과 같다", () => {
    assert.equal(streamUrl("https://gw.example/"), "https://gw.example/api/ui/notify/stream?all=1");
    assert.equal(streamUrl(""), null);
    const net = readFileSync(fileURLToPath(new URL("../../web/lib/net.ts", import.meta.url)), "utf8");
    const key = /const WORKSPACE_KEY = '([^']+)'/.exec(net)?.[1];
    assert.equal(key, WEB_WORKSPACE_KEY, "웹의 워크스페이스 선택 키가 바뀌었다 — 앱이 엉뚱한 값을 읽고 매번 다시 싣는다");
    assert.ok(READ_WEB_WORKSPACE_JS.includes(JSON.stringify(WEB_WORKSPACE_KEY)));
  });
  t("A46 배선 — 스트림 주소·배너 모양·클릭 경로·매인 곳 이동 시 초기화가 main.mjs 에 실제로 걸려 있다", () => {
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    const conn = main.slice(main.indexOf("async function connectNotifyStream("), main.indexOf("function scheduleStreamRetry("));
    assert.ok(/fetch\(streamUrl\(gw\)/.test(conn), "스트림이 다른 워크스페이스를 청하지 않는다");
    assert.ok(/bannerFor\(hit, process\.platform\)/.test(conn), "실시간 배너에 플랫폼(부제 여부)을 안 넘긴다");
    const banner = main.slice(main.indexOf("function showBanner("), main.indexOf("async function openFromBanner("));
    assert.ok(/new Notification\(\{ title, body, \.\.\.\(subtitle \? \{ subtitle \} : \{\}\) \}\)/.test(banner), "부제(워크스페이스 아래 줄)를 버린다");
    assert.ok(/void openFromBanner\(event\)/.test(banner), "클릭이 새 경로 판정을 안 탄다");
    const open = main.slice(main.indexOf("async function openFromBanner("), main.indexOf("function cpOrigins("));
    assert.ok(/clickTarget\(event, \{ gatewayUrl: home, windowUrl, windowWs, cpOrigins: cpOrigins\(\) \}\)/.test(open), "클릭 판정에 창·그곳(#5701 받아 온 곳)·계정 서버를 안 넘긴다");
    assert.ok(/t\.how === "external"\) \{ await shell\.openExternal\(t\.url\)/.test(open), "다른 워크스페이스를 브라우저로 안 연다");
    assert.ok(/t\.how === "load"\) \{ await loadGatewayInApp\(home, t\.url\)/.test(open), "매인 곳을 다시 싣지 않는다");
    assert.ok(/READ_WEB_WORKSPACE_JS/.test(open) && /ws\.via === "header"/.test(open), "셀프호스트 다중에서 창의 선택을 안 묻는다");
    const load = main.slice(main.indexOf("function loadInApp("), main.indexOf("function resetNotifyBinding("));
    assert.ok(load.indexOf("hashNav.failed()") >= 0 && load.indexOf("hashNav.failed()") < load.indexOf("loadURL(url)"), "다시 싣기 전에 기다리던 해시를 안 버린다");
    const poll = main.slice(main.indexOf("async function pollNotifications("), main.indexOf("async function pollPersonFeed("));
    assert.ok(/diffSessions\(notifySnapshot, next, prefs, boundWs\)/.test(poll), "폴링 배너에 매인 워크스페이스 표시가 없다");
    const feed = main.slice(main.indexOf("async function pollPersonFeed("));
    const wsAt = feed.indexOf("boundWs = wsLabelOf(data.workspace)"), pickAt = feed.indexOf("pickPersonEvents(");
    assert.ok(wsAt >= 0 && wsAt < pickAt, "피드의 워크스페이스 표시를 사람 알림보다 먼저 받지 않는다");
    assert.ok(/pickPersonEvents\(data && data\.items, personSeen, notifyPrefs\(\), boundWs\)/.test(feed));
    const refresh = main.slice(main.indexOf("async function refreshState("), main.indexOf("function syncWindows("));
    assert.ok(/if \(state\.gatewayUrl\) resetNotifyBinding\(\)/.test(refresh), "매인 곳이 바뀌어도 옛 스트림·기준선을 안 버린다");
    const reset = main.slice(main.indexOf("function resetNotifyBinding("), main.indexOf("async function connectNotifyStream("));
    for (const k of ["notifyGen++", "notifySnapshot = null", "personSeen = null", "personSince = null", "boundWs = null",
      "notifyPrefsCache = { ...NOTIFY_DEFAULTS }", "streamSeen.clear()", "streamCtl.abort()", "setTimeout(() => void pollNotifications(), 0)"]) {
      assert.ok(reset.includes(k), `초기화에 ${k} 가 없다`);
    }
  });
  await ta("★ 매인 곳이 정해지면 기다리던 재시도를 앞당기고, 답이 시작되지 않는 연결은 끊고 다시 붙는다 (#6707 — 그동안은 서버가 이 컴퓨터를 깨우지 못한다)", async () => {
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8"), take = (head) => { const at = main.indexOf(head); return main.slice(at, main.indexOf("\n}\n", at) + 2); };
    const reset = (timer) => new Function("calls", "streamTimer", `let notifyGen = 0, notifySnapshot, personSeen, personSince, boundWs, notifyPrefsCache, streamCtl = null, streamTries = 4;
      const NOTIFY_DEFAULTS = {}, streamSeen = new Set(), setTimeout = (f) => f(), clearTimeout = (x) => calls.push("지움 " + x), pollNotifications = () => calls.push("폴"), connectNotifyStream = () => calls.push("붙음 " + streamTries);
      ${take("function resetNotifyBinding(")} resetNotifyBinding(); return [calls, streamTimer];`)([], timer);
    assert.deepEqual(reset("예약"), [["폴", "지움 예약", "붙음 0"], null]); assert.deepEqual(reset(null), [["폴"], null], "이미 붙어 있거나 붙는 중인데 또 붙었다");
    const connect = (fetch, openMs) => new Function("fetch", "STREAM_OPEN_MS", "seen", `let streamCtl = null, streamAlive = false, streamTries = 0, notifyGen = 0; const streamUrl = (g) => g, guest = null, streamSeen = new Set(), stableStream = () => false, parseSse = (b) => ({ events: [], rest: b }), notifyPrefs = () => ({}),
      notifyConnection = async () => ({ gw: "https://gw", headers: {} }), scheduleStreamRetry = () => { seen.retry = Date.now(); }; ${take("async function connectNotifyStream(")} return connectNotifyStream().then(() => seen);`)(fetch, openMs, {});
    const t0 = Date.now(), stuck = await connect((_u, o) => new Promise((_ok, no) => o.signal.addEventListener("abort", () => no(new Error("aborted")))), 40);
    assert.ok(stuck.retry - t0 >= 35 && stuck.retry - t0 < 2000, "막힌 연결을 끊고 다시 예약하지 않았다");
    let cut = null; await connect(async (_u, o) => ({ ok: true, body: { getReader: () => ({ read: async () => { await new Promise((ok) => setTimeout(ok, 120)); cut = o.signal.aborted; return { done: true }; } }) } }), 40);
    assert.equal(cut, false, "잘 붙은 연결을 끊었다");
  });
  t("A47 배선 — 옛 매인 곳으로 떠난 폴·스트림은 초기화 뒤에 상태를 되써 넣지 않는다(세대 가드, #4054)", () => {
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    const poll = main.slice(main.indexOf("async function pollNotifications("), main.indexOf("async function pollPersonFeed("));
    const genAt = poll.indexOf("const gen = notifyGen;");
    const guards = [...poll.matchAll(/if \(gen !== notifyGen\) return;/g)].map((m) => m.index);
    const snapAt = poll.indexOf("notifySnapshot = next;");
    assert.ok(genAt >= 0 && genAt < poll.indexOf("await fetch("), "폴이 떠날 때의 세대를 쥐지 않는다");
    assert.ok(guards.length >= 2 && guards.every((g) => g < snapAt), "기준선을 쓰기 전에 세대를 다시 보지 않는다(두 await 뒤 모두)");
    assert.ok(/pollPersonFeed\(gw, auth\.headers, gen\)/.test(poll), "사람 알림 폴에 세대를 넘기지 않는다");
    assert.ok(/finally \{[\s\S]*?if \(gen !== notifyGen\) setTimeout\(\(\) => void pollNotifications\(\), 0\)/.test(poll),
      "옛 폴이 끝난 뒤 새 곳 폴을 다시 부르지 않는다 — 초기화가 부른 폴이 이 폴에 막혀 건너뛰었을 수 있다");
    const feed = main.slice(main.indexOf("async function pollPersonFeed("), main.indexOf("// ── 라이블리 화면 = 웹 UI 창"));
    const fGuard = feed.indexOf("if (gen !== notifyGen) return;");
    for (const k of ["notifyPrefsCache =", "boundWs = wsLabelOf", "rememberSeen(", "personSince ="]) {
      assert.ok(fGuard >= 0 && fGuard < feed.indexOf(k), `사람 알림 폴이 세대를 보기 전에 ${k} 를 쓴다`);
    }
    const conn = main.slice(main.indexOf("async function connectNotifyStream("), main.indexOf("function scheduleStreamRetry("));
    const sGen = conn.indexOf("const gen = notifyGen;"), sGuard = conn.indexOf("if (gen !== notifyGen) break;");
    assert.ok(sGen >= 0 && sGen < conn.indexOf("await fetch(") && sGuard > 0 && sGuard < conn.indexOf("showBanner("), "끊기 직전 들어온 옛 곳 사건을 띄운다");
  });

  // ── #5701 배너의 «그곳» = 받아 온 게이트웨이 ────────────────────────────────────────────────────
  //  원준(2026-11-22): «내가 지금 접속해있는 다른 워크스페이스 작업 끝났다고 알림이 라이블리에서 뜨는데 그거 눌러도 그 워크스페이스로 안가».
  //  앱 안 워크스페이스 전환(bd0af759) 뒤 알림은 지금 보는 워크스페이스(selected)에 붙는데, 클릭 판정은 처음 로그인한 곳(bound)을 매인으로 썼다.
  //  | #  | 배너의 gw          | selected        | bound | 그곳     |
  //  |----|--------------------|-----------------|-------|----------|
  //  | H1 | B                  | C               | A     | B        |
  //  | H2 | 없음               | B(워크스페이스) | A     | B        |
  //  | H3 | 없음               | 계정 서버       | A     | A        |
  //  | H4 | 없음               | 없음(토큰 판)   | A     | A        |
  //  | H5 | 형식 아님(스킴·자격·해시) | B        | A     | B        |
  //  | H6 | 끝 '/' · 경로 접두  | —               | —     | 끝 '/' 만 뗀다 |
  //  | H7 | 없음               | 없음            | 없음  | null     |
  const GW_A = "https://lively-46e3.app.lvly.io", GW_B = "https://soltimal-adce.app.lvly.io", GW_C = "https://hbinit14-2341.app.lvly.io", CLOUD = "https://app.lvly.io";
  t("A48 H1~H7 배너의 그곳(bannerHome) — 받아 온 곳 › 보는 워크스페이스 › 처음 로그인한 곳", () => {
    assert.equal(bannerHome({ id: "box-a-1", gw: GW_B }, { selected: GW_C, bound: GW_A, cloud: CLOUD }), GW_B, "H1");
    assert.equal(bannerHome({ id: "box-a-1" }, { selected: GW_B, bound: GW_A, cloud: CLOUD }), GW_B, "H2");
    assert.equal(bannerHome({ id: "box-a-1" }, { selected: CLOUD, bound: GW_A, cloud: CLOUD }), GW_A, "H3 계정 서버 화면은 워크스페이스가 아니다");
    assert.equal(bannerHome({ id: "box-a-1" }, { selected: null, bound: GW_A, cloud: CLOUD }), GW_A, "H4");
    for (const bad of ["javascript:alert(1)", "https://u:p@x.app.lvly.io", "https://x.app.lvly.io/#/s/1", "https://x.app.lvly.io/?a=1", "not a url", 7]) {
      assert.equal(bannerHome({ id: "box-a-1", gw: bad }, { selected: GW_B, bound: GW_A, cloud: CLOUD }), GW_B, "H5 " + bad);
    }
    assert.equal(bannerHome({ gw: GW_B + "/" }, {}), GW_B, "H6 끝 '/'");
    assert.equal(bannerHome({ gw: "https://corp.example.com/lively/" }, {}), "https://corp.example.com/lively", "H6 경로 접두는 지킨다");
    assert.equal(bannerHome(null, {}), null, "H7");
    assert.equal(bannerHome(undefined, undefined), null, "H7 인자 없음");
  });
  t("A49 ★ 앱에서 B 를 보는 중 B 의 «작업을 마쳤어요» — 그 자리 해시로 간다(종전: 처음 곳 A 를 다시 실었다)", () => {
    const HERE_B = { slug: "soltimal-adce", name: "NCEO", current: true, via: "same" };
    const ev = { kind: NOTIFY.DONE, id: "box-b-9", name: "빌드", ws: HERE_B, gw: GW_B };
    const ctx = { windowUrl: GW_B + "/ui/#/home", windowWs: null, cpOrigins: CP_ORIGINS };
    const home = bannerHome(ev, { selected: GW_B, bound: GW_A, cloud: CLOUD });
    assert.deepEqual(clickTarget(ev, { ...ctx, gatewayUrl: home }), { how: "hash", hash: "#/s/box-b-9" });
    //  종전 배선(gatewayUrl = 처음 로그인한 곳) — 이 판정이 B 의 세션을 A 에서 찾게 했다(원인 기록).
    assert.deepEqual(clickTarget(ev, { ...ctx, gatewayUrl: GW_A }), { how: "load", url: GW_A + "/ui/#/s/box-b-9" });
    //  B 의 배너를 받아 둔 뒤 C 로 옮겼다 — 그 배너는 B 를 다시 싣는다(그곳 = 받아 온 곳). 앱 화면은 B 세션이 있으면 B 로 옮겨 적는다(A49b · A50).
    assert.deepEqual(clickTarget(ev, { ...ctx, windowUrl: GW_C + "/ui/", gatewayUrl: bannerHome(ev, { selected: GW_C, bound: GW_A, cloud: CLOUD }) }), { how: "load", url: GW_B + "/ui/#/s/box-b-9" });
  });
  t("A49b F1~F5 다시 실을 때 «보는 워크스페이스» 도 옮겨 적나(shouldFollowGateway) — 그곳 세션이 있을 때만", () => {
    assert.equal(shouldFollowGateway(GW_B, { selected: null, hasSession: true }), false, "F1 토큰 판은 손대지 않는다");
    assert.equal(shouldFollowGateway(GW_B, { selected: GW_B + "/", hasSession: true }), false, "F2 이미 그곳");
    assert.equal(shouldFollowGateway(GW_B, { selected: GW_C, hasSession: true }), true, "F3 다른 워크스페이스 · 세션 있음");
    assert.equal(shouldFollowGateway(GW_B, { selected: CLOUD, hasSession: true }), true, "F3 계정 서버 화면에서도");
    assert.equal(shouldFollowGateway(GW_B, { selected: GW_C, hasSession: false }), false, "F4 세션이 없으면 창만 싣는다(알림을 끊지 않는다)");
    assert.equal(shouldFollowGateway(GW_B, { selected: GW_C }), false, "F4 모르면 옮기지 않는다");
    assert.equal(shouldFollowGateway(null, { selected: GW_C, hasSession: true }), false, "F5 그곳을 모른다");
  });
  t("A50 배선 — 배너는 받아 온 곳을 달고 · 클릭은 그곳으로 판정 · 다른 워크스페이스 입장 실패를 삼키지 않는다(#5701)", () => {
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    const conn = main.slice(main.indexOf("async function connectNotifyStream("), main.indexOf("function scheduleStreamRetry("));
    assert.ok(/showBanner\(\{ \.\.\.bannerFor\(hit, process\.platform\), event: \{ \.\.\.hit, gw \} \}\)/.test(conn), "실시간 배너에 받아 온 곳이 없다");
    const poll = main.slice(main.indexOf("async function pollNotifications("), main.indexOf("async function pollPersonFeed("));
    assert.ok(/planBanners\(events\.map\(\(e\) => \(\{ \.\.\.e, gw \}\)\), undefined, process\.platform\)/.test(poll), "폴링 배너에 받아 온 곳이 없다");
    const feed = main.slice(main.indexOf("async function pollPersonFeed("), main.indexOf("// ── 라이블리 화면 = 웹 UI 창"));
    assert.ok(/planPersonBanners\(events\.map\(\(e\) => \(\{ \.\.\.e, gw \}\)\), undefined, process\.platform\)/.test(feed), "사람 알림 배너에 받아 온 곳이 없다");
    assert.ok(feed.indexOf("rememberSeen(personSeen, events)") >= 0, "본 것 기억은 원래 사건으로");
    const open = main.slice(main.indexOf("async function openFromBanner("), main.indexOf("function cpOrigins("));
    assert.ok(/const home = bannerHome\(event, \{ selected: selectedGatewayUrl, bound: state\.gatewayUrl, cloud: cloudUrl\(\) \}\);/.test(open), "그곳을 받아 온 곳·보는 워크스페이스로 안 정한다");
    assert.ok(!/gatewayUrl: state\.gatewayUrl/.test(open), "클릭 판정이 아직 처음 로그인한 곳을 매인으로 쓴다");
    assert.ok(/try \{ await enterWorkspaceInApp\(enter\.id, hash\); \}\s*catch \(err\) \{ await enterFailed\(err, t\.how === "external" \? t\.url : null\); \}/.test(open), "앱 안 입장 실패를 삼킨다(눌러도 아무 일 없음)");
    const fail = main.slice(main.indexOf("async function enterFailed("), main.indexOf("async function hasGatewaySession("));
    assert.ok(!/계정 연결을 취소/.test(fail), "아무도 던지지 않는 문구로 실패를 거른다(리뷰 #1)");
    //  #5965 — 뒤의 입장에 밀린 입장(code "superseded" — 앱 주소 · 지난번 곳 · 배너가 겹칠 때)도 실패가 아니다. 띄우면 성공한 화면 위에 오류 창이 뜬다.
    assert.ok(/if \(\(err && err\.code === "superseded"\) \|\| \/ERR_ABORTED\|\\\(-3\\\)\/\.test\(msg\)\) return;/.test(fail), "밀린 싣기(-3) · 밀린 입장까지 실패로 띄운다");
    assert.ok(/appWin\.isVisible\(\) && !appWin\.isMinimized\(\) \? appWin : null/.test(fail), "숨은 창에 대화상자를 붙인다(macOS 에서 안 보인다, 리뷰 #2)");
    assert.ok(/dialog\.showMessageBox\(/.test(fail) && /브라우저에서 열기/.test(fail) && /shell\.openExternal\(browserUrl\)/.test(fail), "실패 사유·브라우저 길을 안 준다");
    const go = main.slice(main.indexOf("async function loadGatewayInApp("), main.indexOf("async function accountCookie("));
    assert.ok(/shouldFollowGateway\(gw, \{ selected: selectedGatewayUrl, hasSession: gw \? await hasGatewaySession\(gw\) : false \}\)/.test(go), "옮겨 적기 판정이 그곳 세션을 안 본다(리뷰 #3)");
    const startAt = go.indexOf("if (!loadInApp(url) || !follow) return;");
    assert.ok(startAt > 0, "창이 싣기 시작했는지 안 본다(리뷰 #4)");
    for (const k of ["selectedGatewayUrl = gw;", "lastGen = null;", "appLoaded = { url: webUiUrl(gw), token: null };", "resetNotifyBinding();"]) {
      assert.ok(go.indexOf(k) > startAt, `${k} 가 없거나 싣기 시작 전에 적는다`);
    }
    const load = main.slice(main.indexOf("function loadInApp("), main.indexOf("function resetNotifyBinding("));
    assert.ok(/return false;/.test(load) && /return true;/.test(load), "loadInApp 이 싣기 시작 여부를 안 알린다");
  });
}


// ── GW. 주소 입력 해석 (#2044) — 마법사가 묻는 값의 유일한 해석기 ────────────────
// 사양 엣지 표(입력 조합 × 기대). 행마다 테스트 1개:
//  정규화 GW1 스킴없음 · N2 말미 슬래시 · N3 브라우저 복사(/ui/#해시) · N4 말미 /mcp ·
//         N5 경로 접두 게이트웨이 보존(경계) · N6 평문·포트 보존 · N7 빈 입력(새 값이 빈 경우)
//  안내   A1 mac · A2 win · A3 클라우드 로그인 주소 거절 · A4 그 서브도메인은 통과(경계) ·
//         A5 셸 메타문자 거절 · A6 빈 입력은 조용
//  통합   J-G1 argv 에 정규화가 실린다 · J-G2 메타문자는 여전히 throw · J-G3 빈 값은 종전대로
t("GW1 스킴 없이 넣어도 받는다 — 사람이 아는 주소엔 https:// 가 안 붙어 있다", () => {
  assert.equal(normalizeGatewayInput("acme.app.lvly.io"), "https://acme.app.lvly.io");
  assert.equal(normalizeGatewayInput("  acme.app.lvly.io  "), "https://acme.app.lvly.io");
});
t("GW2 말미 슬래시는 떼어낸다(부트스트랩 URL 이 // 로 갈라지지 않게)", () => {
  assert.equal(normalizeGatewayInput("https://acme.app.lvly.io/"), "https://acme.app.lvly.io");
  assert.equal(normalizeGatewayInput("https://acme.app.lvly.io///"), "https://acme.app.lvly.io");
});
t("GW3 브라우저 주소창에서 복사한 값(/ui/ + 해시)도 받는다", () => {
  assert.equal(normalizeGatewayInput("https://acme.app.lvly.io/ui/#/home"), "https://acme.app.lvly.io");
  assert.equal(normalizeGatewayInput("https://acme.app.lvly.io/ui"), "https://acme.app.lvly.io");
});
t("GW4 말미 /mcp 는 게이트웨이 주소가 아니라 엔드포인트다 — 떼어낸다(코어 normalizeGatewayUrl 과 같은 흡수)", () => {
  assert.equal(normalizeGatewayInput("https://gw.example.com/mcp"), "https://gw.example.com");
  assert.equal(normalizeGatewayInput("https://gw.example.com/mcp/"), "https://gw.example.com");
});
t("GW5 ★ 경계: 경로 접두 게이트웨이는 **보존**한다 — 임의 경로를 자르면 그 배포가 통째로 못 붙는다", () => {
  assert.equal(normalizeGatewayInput("https://dev.lvly.io/preview/p1541"), "https://dev.lvly.io/preview/p1541");
  assert.equal(normalizeGatewayInput("https://dev.lvly.io/preview/p1541/ui/"), "https://dev.lvly.io/preview/p1541");
});
t("GW6 평문·포트는 그대로 — 로컬 게이트웨이(http://127.0.0.1:8080)를 https 로 덮지 않는다", () => {
  assert.equal(normalizeGatewayInput("http://127.0.0.1:8080"), "http://127.0.0.1:8080");
});
t("GW7 빈 입력은 빈 문자열 — 던지지 않는다(칸이 비어 있는 것은 오류가 아니다)", () => {
  assert.equal(normalizeGatewayInput(""), "");
  assert.equal(normalizeGatewayInput("   "), "");
  assert.equal(normalizeGatewayInput(null), "");
  assert.equal(normalizeGatewayInput(undefined), "");
});
t("GW7b ★ 경계: 호스트로 안 보이는 값엔 스킴을 보태지 않는다 — 안 그러면 플래그가 '올바른 주소'가 된다", () => {
  // 이 가드가 없으면 `--token` 이 `https://--token` 이 되어 형식 강제를 통과한다(E2 가 잡는 그 부류).
  for (const bad of ["--token", "-x", "acme", "  --gateway  "]) {
    assert.ok(!normalizeGatewayInput(bad).startsWith("https://"), `스킴을 붙였다: ${JSON.stringify(bad)}`);
  }
  // 진짜 호스트의 최소 조건 — 점이 있거나, 포트가 붙었거나, localhost.
  assert.equal(normalizeGatewayInput("acme.app.lvly.io"), "https://acme.app.lvly.io");
  assert.equal(normalizeGatewayInput("localhost:8080"), "https://localhost:8080");
  assert.equal(normalizeGatewayInput("gw.example.com/preview/x"), "https://gw.example.com/preview/x");
});
t("GW8 안내는 그 플랫폼이 실제로 실행할 한 줄을 준다(웹 관리화면·CLI 안내와 같은 URL)", () => {
  const mac = gatewayAdvice("acme.app.lvly.io", "darwin");
  assert.equal(mac.error, "");
  assert.equal(mac.cmd, "curl -fsSL https://acme.app.lvly.io/cli | sh");
  assert.equal(mac.cmd, bootstrapOneLiner("https://acme.app.lvly.io", "darwin"), "cli-locate 와 갈라졌다");
  const win = gatewayAdvice("acme.app.lvly.io", "win32");
  assert.equal(win.cmd, "irm https://acme.app.lvly.io/cli.ps1 | iex");
});
t("GW9 ★ 라이블리 클라우드 **로그인** 주소는 진행을 막는다 — 매니지드에서 가장 흔한 막다른 길", () => {
  for (const h of CONTROL_PLANE_HOSTS) {
    const a = gatewayAdvice(h, "darwin");
    assert.ok(a.error, `${h} 를 통과시켰다 — 부트스트랩이 404 를 받고 엉뚱한 진단이 남는다`);
    assert.equal(a.cmd, "", "막아야 하는데 실행할 한 줄을 보여줬다");
    assert.equal(a.error, "라이블리 클라우드의 로그인 주소입니다. 관리자에게 받은 회사 서버 주소를 입력하세요.", "무엇이 틀렸는지 · 무엇을 넣을지(원준 2026-12-27)");
  }
  assert.ok(gatewayAdvice("https://app.lvly.io/home", "darwin").error, "경로가 붙어도 같은 호스트다");
});
t("GW10 ★ 경계: 그 호스트의 **서브도메인**은 워크스페이스다 — 막으면 정상 사용자가 못 붙는다", () => {
  assert.equal(isControlPlane("https://app.lvly.io"), true);
  assert.equal(isControlPlane("https://acme.app.lvly.io"), false);
  assert.equal(gatewayAdvice("acme.app.lvly.io", "darwin").error, "");
  // 뒤에 붙은 문자열이 우연히 호스트를 포함해도 안 걸린다(부분일치 금지).
  assert.equal(isControlPlane("https://not-app.lvly.io.evil.example"), false);
});
t("GW11 셸 메타문자는 안내 단계에서 이미 거절한다(형식 강제는 ipc-contract 가 다시 한다)", () => {
  for (const bad of ["https://a b", "https://a;rm", "https://a`x`", "https://a|b", "https://a$(x)"]) {
    const a = gatewayAdvice(bad, "darwin");
    assert.equal(a.error, "주소 형식이 올바르지 않습니다. 예: lively.우리회사.com", `통과시켰다: ${bad}`);
    assert.equal(a.cmd, "");
  }
});
t("GW12 빈 입력은 조용하다 — 아직 아무 판단도 하지 않는다(타이핑 시작 전에 빨간 글씨를 띄우지 않는다)", () => {
  const a = gatewayAdvice("", "darwin");
  assert.equal(a.error, "");
  assert.equal(a.cmd, "");
  assert.equal(a.url, "");
});
t("GW13 ★ 통합: 정규화된 값이 실제 argv 에 실린다 — 미리보기와 [연결]이 같은 값을 쓴다", () => {
  assert.deepEqual(argvFor("setup", { gateway: "acme.app.lvly.io" }), ["setup", "--gateway", "https://acme.app.lvly.io"]);
  assert.deepEqual(argvFor("login", { gateway: "https://acme.app.lvly.io/ui/" }), ["login", "--gateway", "https://acme.app.lvly.io"]);
});
t("GW14 통합: 셸 메타문자는 여전히 throw · 빈 값은 종전대로 인자 없음(보호 무회귀)", () => {
  assert.throws(() => argvFor("setup", { gateway: "https://a;rm -rf /" }));
  assert.deepEqual(argvFor("setup", {}), ["setup"]);
  assert.deepEqual(argvFor("setup", { gateway: "   " }), ["setup"]);
});
t("GW15 배선 — 메인·preload·렌더러가 같은 채널을 보고, 렌더러는 자기 정규식으로 판정하지 않는다", () => {
  const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
  assert.match(main, /ipcMain\.handle\(IPC\.GATEWAY_ADVICE/, "메인에 핸들러가 없다");
  const preload = readFileSync(fileURLToPath(new URL("../preload/preload.cjs", import.meta.url)), "utf8");
  assert.match(preload, /gatewayAdvice:/, "preload 가 노출하지 않는다");
  const app = readFileSync(fileURLToPath(new URL("../renderer/app.js", import.meta.url)), "utf8");
  //  #5965 — 로그인 창 렌더러는 다리를 `api` 로 묶어 부른다(const api = window.lively). 부르는 것이 그 다리인지까지 본다.
  assert.match(app, /const api = window\.lively;/, "렌더러의 다리가 window.lively 가 아니다");
  assert.match(app, /\bapi\.gatewayAdvice\(\$\("gw"\)\.value\)/, "렌더러가 주소칸의 값을 메인에 묻지 않는다");
  assert.ok(!/\^https\?:\\\/\\\//.test(app), "렌더러가 주소 형식을 자기 정규식으로 다시 판정한다(정본이 둘)");
  // 로그인이 그 판정을 실제로 쓰는가 — #5965 2026-12-07: [회사 서버 주소로 연결] 은 onboard(설치) 가 아니라 loginStart(로그인만)로 간다.
  //  판정이 틀렸으면 그 서버에 묻지도 않고 주소칸 화면으로 사유를 돌려보낸다. 물을 곳도 판정이 정규화한 주소다.
  const ls = main.slice(main.indexOf("async function loginStart("), main.indexOf("function saveGatewayLogin("));
  const adv = ls.indexOf("const advice = gatewayAdvice(url);");
  assert.ok(adv > 0, "로그인이 판정을 안 쓴다");
  assert.match(ls, /if \(advice\.error\) return fail\(advice\.error\);/, "판정 결과로 막지 않는다");
  assert.match(ls, /base = advice\.url;/, "판정이 정규화한 주소가 아니라 사람이 친 글을 그대로 쓴다");
  assert.ok(adv < ls.indexOf("deviceStart("), "판정보다 먼저 서버에 묻는다");
});


// ── CL. 클라우드 로그인 경로 (#2044) — 주소를 묻지 않는 시작 ──────────────────
// 사양(spec-funnel.md): 셀프서브는 주소를 알 길이 없다 → 기본은 '클라우드로 로그인',
//  주소 입력은 그게 실제로 필요한 쪽(회사에 직접 설치)으로 내린다. 셀프호스팅은 무회귀.
t("CL1 ★ 클라우드 설치 argv 엔 주소가 없다 — 이 경로의 요지가 '아무도 주소를 모른다' 이다", () => {
  const prev = process.env.LIVELY_CLOUD_URL;
  delete process.env.LIVELY_CLOUD_URL;
  try {
    assert.deepEqual(argvFor("setup-cloud", {}), ["setup", "--cloud"]);
    // 렌더러가 주소를 끼워 넣어도 무시된다 — argv 는 메인이 만든다(이 파일의 E 절과 같은 원칙).
    assert.deepEqual(argvFor("setup-cloud", { gateway: "https://evil.example" }), ["setup", "--cloud"]);
  } finally { if (prev === undefined) delete process.env.LIVELY_CLOUD_URL; else process.env.LIVELY_CLOUD_URL = prev; }
});

t("CL2 개발용 덮어쓰기는 env 로만 — 그리고 그 값도 형식을 강제한다", () => {
  const prev = process.env.LIVELY_CLOUD_URL;
  try {
    process.env.LIVELY_CLOUD_URL = "http://127.0.0.1:9999";
    assert.deepEqual(argvFor("setup-cloud", {}), ["setup", "--cloud", "http://127.0.0.1:9999"]);
    for (const bad of ["--token", "https://a b", "https://a;rm", "file:///etc/passwd"]) {
      process.env.LIVELY_CLOUD_URL = bad;
      assert.throws(() => argvFor("setup-cloud", {}), /형식/, `통과해버림: ${bad}`);
    }
  } finally { if (prev === undefined) delete process.env.LIVELY_CLOUD_URL; else process.env.LIVELY_CLOUD_URL = prev; }
});

//  #5965 2026-12-07: 재시도 목록(RETRYABLE_KINDS)은 설치 창의 [다시 시도] 와 함께 없앴다(V3 자리의 주석). 남은 계약은 화이트리스트다 —
//   클라우드 설치를 부르는 자리(워크스페이스 옮기기 offerWorkspaceRebind)가 메인 안에 아직 있다.
t("CL3 클라우드 설치는 화이트리스트에 있다(워크스페이스 옮기기가 조용히 무동작이 되지 않게)", () => {
  assert.ok(RUN_KINDS.includes("setup-cloud"), "메인이 자기 요청을 거절한다");
  const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
  const rb = main.slice(main.indexOf("async function offerWorkspaceRebind("), main.indexOf("async function start(kind"));
  assert.match(rb, /if \(response === 0\) await start\("setup-cloud", \{\}\);/, "워크스페이스 옮기기가 클라우드 설치를 안 부른다");
});

t("CL4 ★ 화면은 배타다 — 로그인 창은 여는 중 · 시작(클라우드 우선 · 회사 서버) · 주소칸 · 로그인 대기 넷 중 하나만", () => {
  const app = readFileSync(fileURLToPath(new URL("../renderer/app.js", import.meta.url)), "utf8");
  //  #5965 2026-12-07 «창은 하나»: 화면 이름은 메인이 정해 준다(IPC.SIGNIN 의 screen) — 렌더러는 그 하나만 보이고, 모르는 이름이면 시작이다.
  //   종전 설치 창의 «고치기 카드»(gw-card)와 설치 · 진행 · 완료 화면은 그 창과 함께 없앴다.
  assert.match(app, /const SCREENS = \["opening", "start", "server", "wait"\];/, "로그인 창의 화면이 넷이 아니다");
  assert.match(app, /const scr = SCREENS\.includes\(view\.screen\) \? view\.screen : "start";/, "모르는 화면 이름을 그대로 쓴다");
  assert.match(app, /for \(const s of SCREENS\) \$\(`scr-\$\{s\}`\)\.classList\.toggle\("hidden", s !== scr\);/, "여러 화면이 동시에 보일 수 있다");
  const html = readFileSync(fileURLToPath(new URL("../renderer/index.html", import.meta.url)), "utf8");
  for (const s of ["opening", "start", "server", "wait"]) assert.match(html, new RegExp(`class="screen hidden" id="scr-${s}"`), `${s} 화면이 처음부터 보인다(그리기 전에 두 화면이 겹친다)`);
  assert.match(html, /id="go-cloud"/, "클라우드 버튼이 없다");
  // 셀프호스팅 경로가 사라지면 안 된다 — 그쪽엔 클라우드가 없다.
  assert.match(html, /id="go-server"/, "회사 서버 입구가 없다");
  assert.match(html, /id="gw"[^>]*>/, "회사 서버 주소칸이 없다");
});

// #5965 2026-12-08 원준 «회사 서버 주소로 연결하는 건 일반적인 경우가 아닌데, 헷갈려하는 사람을 위해서» — 시작 화면의 두 갈래가 같은 무게의
//  단추 둘로 서 있어, 클라우드로 가입한 사람이 «회사 서버 주소» 를 눌러 주소칸 앞에서 멈췄다. 자체 서버 입구는 남기되(CL4) 단추가 아닌 작은 글로 내린다.
//  #6914 2026-12-27 원준 — 온보딩과 같은 모양 · 새 글. 입구의 글은 [회사 서버 주소로 연결] 이고 앞의 물음은 뺐다.
//   D1  시작 화면의 단추 꼴은 [로그인하기] 하나뿐이다
//   D2  자체 서버 입구는 링크 꼴이고 카드 맨 아래에 있다(.lnk.foot) — 단추 꼴(.btn)이 아니다
//   D3  링크 꼴이어도 단추다 — 누르면 주소칸 화면으로 가고, 바쁜 동안 같이 막힌다
//   D4  주소칸 화면이 «자체 서버에 설치한 경우에만» 임을 말한다
t("CL4b ★ 로그인 창 시작 화면 — 주 단추는 하나. 자체 서버 입구는 작은 글 링크로 내려가 있고 그 길은 살아 있다", () => {
  const html = readFileSync(fileURLToPath(new URL("../renderer/index.html", import.meta.url)), "utf8");
  const app = readFileSync(fileURLToPath(new URL("../renderer/app.js", import.meta.url)), "utf8");
  const css = readFileSync(fileURLToPath(new URL("../renderer/style.css", import.meta.url)), "utf8");
  const a = html.indexOf('id="scr-start"'), b = html.indexOf('id="scr-server"'), c = html.indexOf('id="scr-wait"');
  assert.ok(a > 0 && b > a && c > b, "전제: 화면이 시작 · 주소칸 · 대기 차례로 있다");
  const start = html.slice(a, b), server = html.slice(b, c);
  // D1
  assert.deepEqual(start.match(/<button class="btn[^"]*"[^>]*>/g), ['<button class="btn" id="go-cloud" type="button">'], "★ 시작 화면의 단추 꼴이 [로그인하기] 하나가 아니다 — 두 갈래가 같은 무게로 보인다");
  // D2
  assert.match(start, /<button class="lnk foot" id="go-server" type="button">회사 서버 주소로 연결<\/button>/, "★ 자체 서버 입구가 맨 아래 작은 링크가 아니다");
  assert.match(css, /\n\.lnk\.foot \{[^}]*position: absolute;[^}]*bottom: 26px;[^}]*\}/);
  // D3
  assert.match(app, /\$\("go-server"\)\.addEventListener\("click", \(\) => \{ apply\(\{ screen: "server", error: null \}\); \$\("gw"\)\.focus\(\); \}\);/, "링크를 눌러도 주소칸 화면으로 가지 않는다");
  assert.match(app, /for \(const id of \["go-cloud", "go-server", "gw-go"\]\) \$\(id\)\.disabled = busy;/, "바쁜 동안 자체 서버 링크가 눌린다");
  assert.match(css, /\n\.lnk \{[^}]*background: none;[^}]*cursor: pointer;[^}]*\}/, "링크 꼴 스타일이 없다 — 기본 단추 꼴로 보인다");
  assert.match(css, /\n\.btn:disabled, \.lnk:disabled \{[^}]*\}/, "막힌 링크가 눌릴 것처럼 보인다");
  // D4
  assert.match(server, /<h1 id="server-h">회사 서버 주소를 입력하세요<\/h1>\s*<p class="p">회사가 라이블리를 자체 서버에 설치한 경우에만 사용합니다\.\n주소를 모르면 관리자에게 문의하세요\.<\/p>/, "주소칸 화면이 누구를 위한 것인지 말하지 않는다");
});

// #6004 2026-12-11 원준(윈도우 실기 캡처 «승인을 기다리는 중입니다») — «위에 동그란 로딩이 계속 움직이는 거 거슬린다 · 여백이 말이 안 된다 · 줄바꿈 좀».
// #6914 2026-12-27 원준 — 온보딩과 같은 모양 · 새 글(글은 browser-login.test SW 가 못박는다).
//   L1  기다리는 화면에는 도는 표시가 없다. 도는 것은 «여는 중» 하나이고(몇 초면 끝나거나 대기 화면으로 바뀐다), 리브의 손은 정해진 횟수만 흔들고 멈춘다
//   L3  단추는 글 바로 아래 — 기한 안내 → [브라우저 다시 열기] → 취소(글 링크)
//   L5  글은 낱말 중간에서 끊기지 않고(keep-all) 글 속 줄바꿈을 따른다(pre-line)
t("CL4c ★ 로그인 대기 화면 — 도는 표시 없음 · 단추는 글 바로 아래", () => {
  const html = readFileSync(fileURLToPath(new URL("../renderer/index.html", import.meta.url)), "utf8");
  const css = readFileSync(fileURLToPath(new URL("../renderer/style.css", import.meta.url)), "utf8");
  const at = html.indexOf('id="scr-wait"'), wait = html.slice(at, html.indexOf("</section>", at));
  assert.ok(at > 0 && wait.length > 100, "전제: 대기 화면이 있다");
  // L1
  assert.ok(!/class="[^"]*\bspin\b/.test(wait), "★ 대기 화면에 도는 표시가 있다");
  assert.equal(html.split('class="spin"').length - 1, 1);
  assert.ok(html.indexOf('class="spin"') > html.indexOf('id="scr-opening"') && html.indexOf('class="spin"') < html.indexOf('id="scr-start"'), "도는 표시가 «여는 중» 밖에 있다");
  const forever = css.split("\n").filter((l) => /animation:[^;]*infinite/.test(l));
  assert.ok(forever.length === 1 && forever[0].startsWith(".spin {"), `★ 끝없이 움직이는 것이 «여는 중» 표시 말고 또 있다: ${forever}`);
  // L3
  const iTtl = wait.indexOf('id="wait-ttl"'), iRe = wait.indexOf('<button class="btn" id="wait-reopen" type="button">브라우저 다시 열기</button>'), iCx = wait.indexOf('<button class="lnk" id="wait-cancel" type="button">취소</button>');
  assert.ok(iTtl > 0 && iRe > iTtl && iCx > iRe, "단추 차례가 기한 안내 → 다시 열기 → 취소(글 링크)가 아니다");
  assert.match(wait, /id="wait-ttl">코드는 15분 뒤에 만료됩니다\.</);
  // L5
  assert.match(css, /\nbody \{[^}]*word-break: keep-all;[^}]*\}/, "★ 낱말 중간에서 줄이 끊긴다(«닫힙 ⏎ 니다»)");
  assert.match(css, /\n\.p \{[^}]*white-space: pre-line;[^}]*\}/, "글 속 줄바꿈을 따르지 않는다");
});

// #6914 2026-12-27 원준 «온보딩 플로우랑 같이 떠야 하는 창인데 너무 이질적» · «처음 열릴 때에는 회원가입 하니까 자동으로 로그인되어 있는 것 감안해서».
t("CL4d ★ 로그인 창은 온보딩 창과 같은 크기 · 같은 자리 · 같은 배경색이고, 처음 연 앱만 로그인을 저절로 시작한다", async () => {
  const { startupLogin, SIGNIN_TOP, SIGNIN_OPENING_MS, titlebarOverlayPatch } = await import("./web-shell.mjs");
  //  판정 표 — 처음 연 사람 하나만 참이다.
  const base = { first: "signin", openedBefore: false, startedHidden: false, own: false };
  assert.equal(startupLogin(base), true, "처음 연 사람에게 로그인하라고 묻는다");
  assert.equal(startupLogin({ ...base, openedBefore: true }), false, "★ 앱을 켤 때마다 브라우저가 열린다");
  assert.equal(startupLogin({ ...base, startedHidden: true }), false, "★ 컴퓨터를 켤 때 저절로 뜬 앱이 브라우저를 연다");
  assert.equal(startupLogin({ ...base, own: true }), false, "회사 서버를 쓰는 사람에게 계정 서버의 로그인 화면을 연다");
  for (const first of ["app", "none"]) assert.equal(startupLogin({ ...base, first }), false, "로그인된 사람의 브라우저를 연다");
  assert.ok(SIGNIN_OPENING_MS >= 5000 && SIGNIN_OPENING_MS <= 10000);
  assert.ok(titlebarOverlayPatch({ color: SIGNIN_TOP.color, symbol: SIGNIN_TOP.symbolColor }), "윈도우가 받지 않는 색 꼴이다");
  const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
  const boot = main.slice(main.indexOf("app.whenReady"), main.indexOf("const poll = setInterval", main.indexOf("app.whenReady")));
  const i = (k) => { const n = boot.indexOf(k); assert.ok(n >= 0, `없음: ${k}`); return n; };
  assert.match(boot, /const autoLogin = !linkDecides && startupLogin\(\{ first, openedBefore: existsSync\(openedFile\) \|\| existsSync\(APP_BOUNDS_FILE\), startedHidden, own: usesOwnServer\(\) \}\);/, "예전부터 쓰던 앱을 처음 연 것으로 본다");
  assert.ok(i("const autoLogin =") < i('writeFileSync(openedFile, "")'), "적고 나서 처음인지 본다 — 늘 두 번째가 된다");
  assert.match(boot, /if \(link0\) openLink\(link0\);\s*else if \(autoLogin\) void loginStart\(\{ mode: "cloud" \}\)/, "앱 주소로 뜬 앱이 로그인을 두 번 시작한다");
  //  창 — 워크스페이스 창과 같은 기록으로 크기와 자리를 정하고 적는다.
  const si = main.slice(main.indexOf("function showSignIn()"), main.indexOf("function hideSignIn()"));
  assert.match(si, /\.\.\.loadAppBounds\(\), \.\.\.frame, \.\.\.\(frame\.titleBarOverlay \? \{ titleBarOverlay: \{ \.\.\.frame\.titleBarOverlay, \.\.\.SIGNIN_TOP \} \} : \{\}\),/, "윈도우의 창 단추 자리가 흰 네모로 남는다");
  assert.match(si, /minWidth: APP_WINDOW_MIN\.width, minHeight: APP_WINDOW_MIN\.height/);
  assert.match(si, /backgroundColor: SIGNIN_TOP\.color,/);
  assert.match(si, /win\.on\("moved", \(\) => saveBoundsOf\(win\)\);\s*win\.on\("resized", \(\) => saveBoundsOf\(win\)\);/, "로그인 창을 옮기면 온보딩이 다른 자리에 선다");
  const css = readFileSync(fileURLToPath(new URL("../renderer/style.css", import.meta.url)), "utf8");
  assert.ok(css.includes(`background: ${SIGNIN_TOP.color};`), "창 배경색과 화면 배경색이 다르다");
  assert.ok(readFileSync(fileURLToPath(new URL("../../public/styles/41-onboarding.css", import.meta.url)), "utf8").includes(SIGNIN_TOP.color), "온보딩 창의 맨 윗줄 색과 다르다");
  //  로그인이 풀리면 왜 이 창이 떴는지 말한다.
  assert.match(main, /if \(wasSignedIn && !now && !signingIn\) setSignin\(\{ screen: "start", error: null, code: "", gw: "", out: true, own: usesOwnServer\(\) \}\);/);
  assert.match(main, /signinView = \{ \.\.\.signinView, checking: false, failedAt: "login", out: false, \.\.\.patch \};/, "앞 화면의 표시가 다음 화면에 남는다");
});

// ── #5520 — 준비 전 첫 화면이 클라우드 로그인으로 직행해 셀프호스팅 입구(주소 입력)가 사라졌던 것 ──────────
// 실측(2026-11-11): #5430 뒤 앱을 처음 켜면 곧장 app.lvly.io/login 이 떴다 — «회사에 직접 설치했어요» 를 누를 화면이 없다.
//  #5965 2026-12-07 «창은 하나»: «준비 전 = 설치 창» 이 «로그인 전 = 로그인 창» 으로 바뀌었다. 두 갈래(클라우드 · 회사 서버)는 그 창에 그대로 있다(CL4).
//   지운 것: onboard 의 셀프호스팅 갈래(앞서 눌러 본 클라우드 선택을 지우던 줄) — 회사 서버 연결은 이제 loginStart 가 하고, 계정 선택
//   (selectedGatewayUrl)은 계정 세션이 있을 때만 refreshState 가 세운다(세션이 없으면 거기서 지운다).
t("CL12 ★ 로그인 전엔 로그인 창 — showMain 은 로그인 여부로만 가르고 클라우드로 직행하지 않는다, 셀프호스팅 입구는 그대로", () => {
  const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
  const smAt = main.indexOf("function showMain()");
  assert.ok(smAt >= 0, "showMain 이 없다");
  const sm = main.slice(smAt, main.indexOf("\n}\n", smAt));
  assert.ok(!/selectedGatewayUrl\s*=[^=]/.test(sm), "showMain 이 클라우드 로그인으로 직행한다 — 셀프호스팅 입구가 사라진다");
  assert.match(sm, /^function showMain\(\) \{\n  if \(!signedInOf\(state\)\) return showSignIn\(\);/, "로그인 전에 로그인 창을 안 연다");
  assert.ok(!/state\.ready|webOnly|appReady/.test(sm), "showMain 이 이 컴퓨터 설정 상태로 창을 고른다");
  // 앱 안에서 계정 로그인 화면만 여는 길(웹 화면 로그인)은 없다 — 로그인은 브라우저에서 한다.
  assert.ok(main.indexOf("function openAccountLogin()") < 0, "클라우드 버튼이 다시 웹 화면 로그인만 하는 길이 남아 있다");
  assert.ok(!/IPC\.ACCOUNT_LOGIN/.test(main), "계정 로그인만 하는 IPC 가 남아 있다");
  assert.equal(IPC.ACCOUNT_LOGIN, undefined);
  // 계정 선택은 계정 세션에 묶인다 — 세션이 없으면 지운다(회사 서버로 로그인한 사람의 화면이 계정 홈으로 바뀌지 않는다).
  assert.match(main, /if \(!next\.accountLoggedIn && selectedGatewayUrl\) \{ selectedGatewayUrl = null;/, "계정 세션이 없어도 계정 선택이 남는다");
});

//  #5965 2026-12-07 «창은 하나»: [설정하고 시작] 은 설치 창이 아니라 워크스페이스 화면의 «이 컴퓨터 설정»(livelyDesktop.computer.setupApply)에 있다.
//   지운 것: 설치 창의 화면 상태(setupPayload) · 날 실행 통로(IPC.RUN — onboardCloud) · 구 게이트웨이를 CLI 설치 흐름(onboard)으로 넘기던 갈래
//   (브라우저 로그인을 모르는 옛 회사 서버는 이제 앱으로 로그인할 수 없다 — 서버를 올리라고 말한다. 보고서의 열린 결정).
t("CL5 ★ 배선 — 로그인 단추는 로그인만, 설치는 «이 컴퓨터 설정» 의 setupApply 에서만(#5650)", () => {
  const app = readFileSync(fileURLToPath(new URL("../renderer/app.js", import.meta.url)), "utf8");
  // ★ 0.1.414~0.1.423 은 로그인 버튼이 웹 화면 로그인만 해서 PC 에 아무것도 안 깔렸다. 이제 로그인 → 워크스페이스 화면 → 설정 칸에서 고른 것 설치.
  const cg = app.slice(app.indexOf('$("go-cloud").addEventListener'), app.indexOf("\n", app.indexOf('$("go-cloud").addEventListener')));
  assert.match(cg, /\(\) => login\("cloud"\)\);$/, "클라우드 단추가 로그인을 안 부른다");
  assert.match(app, /const r = await api\.loginStart\(mode, url\);/, "로그인 함수가 메인의 로그인을 안 부른다");
  assert.ok(!/applySetup|install|run\(/.test(app), "로그인 창이 설치를 부른다");
  const pre = readFileSync(fileURLToPath(new URL("../preload/preload.cjs", import.meta.url)), "utf8");
  assert.ok(!/applySetup|"lively:run"|skipSetup/.test(pre), "로그인 창 preload 에 설치 통로가 남아 있다");
  assert.equal(IPC.RUN, undefined, "로그인 창 계약에 날 실행 통로가 남아 있다");
  const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
  // 로그인은 아무것도 깔지 않는다 — 명령어 확보 · 설치 · 클라우드 설치를 부르지 않는다. 브라우저 로그인을 모르는 옛 서버는 사유를 말하고 끝낸다.
  const ls = main.slice(main.indexOf("async function loginStart("), main.indexOf("function saveGatewayLogin("));
  assert.ok(!/ensureCli\(|start\("|onboard/.test(ls), "로그인 단추가 설치를 돌린다");
  assert.match(ls, /return fail\(cloud && !s0\.unsupported \? "서버에 연결하지 못했습니다\. 네트워크를 확인하고 다시 시도하세요\." : s0\.error\);/, "옛 서버에 무엇을 해야 하는지(s0.error) 말하지 않는다");
  assert.match(ls, /logLine\(\{ stream: "raw", line: `로그인 시작 실패 — \$\{s0\.detail\}` \}\);/, "원래 오류를 기록에 남기지 않는다");
  const ap = main.slice(main.indexOf("async function applySetup("), main.indexOf("async function computerSetupApply("));
  // 순서: 명령어 확보 → 로그인 저장(토큰은 env) → 도구 설치·연결 → 작업 폴더 → 노드
  const at = (k) => { const i = ap.indexOf(k); assert.ok(i >= 0, `applySetup 에 ${k} 가 없다`); return i; };
  assert.ok(at("ensureCli(") < at('start("login-token"'), "명령어보다 로그인 저장을 먼저 한다");
  assert.ok(at('start("login-token"') < at('start("install-multi"'), "로그인 전에 설치한다");
  assert.ok(at('start("install-multi"') < at('start("work-root-add"'), "작업 폴더 순서가 틀렸다");
  assert.ok(at('start("work-root-add"') < at('start("node-start"'), "노드를 먼저 세운다");
  assert.match(ap, /env: \{\s*LIVELY_TOKEN: login\.token, LIVELY_LINK_NAME: login\.workspace \|\| "" \}/, "토큰을 env 로 넘기지 않는다");
  assert.ok(!/argv.*login\.token|login\.token.*argv/.test(ap), "토큰이 argv 로 샌다");
  assert.match(ap, /if \(!c\.ok\) \{ markRow\("cli", "fail"/, "명령어 확보 실패에서 멈추지 않는다");
  // 웹(원격 페이지)으로 가는 진행 줄엔 토큰이 없다 — 줄은 setupRows 의 글과 사유뿐이고, 토큰은 env 로만 간다.
  assert.ok(!/webProgress\([^\n]*token|markRow\([^\n]*token/.test(ap), "진행 줄에 토큰을 싣는다");
  assert.equal(ap.split("login.token").length - 1, 1, "토큰이 env 말고 다른 데로도 간다");
});

// ── #3968 — 클라우드 경로가 **CLI 없는 PC** 에서 시작될 수 있어야 한다 ────────────
// 실측(2026-09-14 · 매니지드 최초 설치 · 앱 0.1.367 · 키트 미설치): [라이블리 클라우드로 로그인] 을 누르면
//  «라이블리 CLI 를 찾지 못했습니다. 먼저 게이트웨이 주소를 입력하면 앱이 설치를 진행합니다.» 로 끝났다.
//  start() 의 CLI 가드가 **모든** 작업에 걸려 있었고, 클라우드 경로만은 그 앞에서 CLI 를 쥐었어야 했다.
//  #2044 가 없앤 닭-달걀(주소는 로그인해야 보이고, 로그인하려면 앱이 설치돼 있어야 한다)이 그대로 돌아온 자리다.
//  ⚠ main.mjs 는 Electron 을 import 해 실행할 수 없다 — 이 파일 머리말의 원칙대로 **배선은 소스 구조로** 단언한다
//   (기존 CL5·N2·GW15 와 같은 방식). 판단이 순수 모듈에 있는 축(E8~E12)은 아래에서 실제로 호출해 잰다.
//  #5965 2026-12-07 «창은 하나»: 클라우드 흐름(onboardCloud)과 주소 흐름(onboard)은 설치 창과 함께 없어졌고, 설치는 «이 컴퓨터 설정» 의
//   applySetup 한 곳이 한다(계정으로 들어온 워크스페이스 = 클라우드 · 회사 서버에 직접 로그인 = 그 서버). 지키는 것은 같다 —
//   CLI 없는 PC 에서도 시작되고(CLI 가 필요한 어떤 start 보다 확보가 먼저), 받아 오는 곳은 경로가 정한다(새 PC 엔 저장된 주소가 없다).
function setupFlow(main) {
  const at = main.indexOf("async function applySetup(");
  assert.ok(at >= 0, "설치 흐름(applySetup)이 없다");
  const end = main.indexOf("async function computerSetupApply(", at);
  assert.ok(end > at, "흐름의 끝을 못 찾았다(테스트가 보는 경계가 깨졌다)");
  return main.slice(at, end);
}

t("CL6 ★ 설치는 CLI 가 필요한 어떤 작업보다 먼저 CLI 를 확보한다 — CLI 없는 PC 의 막다른 길이 없게 [E1·E4]", () => {
  const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
  const fn = setupFlow(main);
  const ensureAt = fn.indexOf("ensureCli(");
  const firstStart = fn.search(/\bstart\("/);
  assert.ok(ensureAt >= 0, "CLI 확보 단계가 없다 — CLI 없는 PC(=모든 최초 설치)에서 설치는 무조건 실패한다");
  assert.ok(firstStart >= 0, "설치가 CLI 를 부르지 않는다");
  assert.ok(ensureAt < firstStart, "CLI 작업을 먼저 몬다 — 그러면 start() 의 CLI 가드가 먼저 튕긴다");
  assert.match(fn, /if \(!c\.ok\) \{ markRow\("cli", "fail", \{ reason: c\.error \}\); return finish\(\); \}/, "CLI 확보 실패에서 멈추지 않는다 — 없는 CLI 위에 설치를 올린다");
});

t("CL7 ★ 부트스트랩 출처는 경로가 정한다 — 계정(클라우드)이면 클라우드, 회사 서버면 그 서버. 저장된 게이트웨이 주소를 보지 않는다 [E1·E3]", () => {
  const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
  const fn = setupFlow(main);
  assert.match(fn, /ensureCli\(\{ url: login\.cloud \? cloudUrl\(\) : login\.gateway, cloud: login\.cloud \}\)/, "클라우드 경로가 클라우드에서 받지 않는다(또는 출처를 명시하지 않는다)");
  //  #6015 — 경로를 정하는 자리(계정이면 클라우드 · 회사 서버면 그 서버)는 workspaceLogin 으로 나왔다. 설치 흐름은 그 답(login)을 그대로 쓴다.
  const wl = main.slice(main.indexOf("async function workspaceLogin(target) {"), main.indexOf("async function applySetup("));
  assert.ok(wl.length > 300, "workspaceLogin 을 못 잘랐다");
  assert.match(fn, /const login = await workspaceLogin\(target\);/, "설치 흐름이 로그인 걸음의 답을 쓰지 않는다");
  assert.match(wl, /return \{ ok: true, cloud: true, gateway: g\.gateway, token: g\.token, workspace: g\.workspace \};/, "계정 경로를 클라우드로 표시하지 않는다");
  assert.match(wl, /return \{ ok: true, cloud: false, gateway: target\.gateway, token \};/, "회사 서버 경로가 그 서버 주소를 안 쓴다 [E5]");
  assert.ok(!/state\.gatewayUrl/.test(fn) && !/state\.gatewayUrl/.test(wl), "저장된 게이트웨이 주소를 본다 — 새 PC 엔 그 값이 null 이라 제자리다");
  // 확보 단계는 **한 벌**이어야 한다(두 벌이 되면 한쪽만 낡는다) — 부르는 자리도 설치 흐름 하나뿐이다.
  assert.equal(main.split("ensureCli(").length - 1, 2, "CLI 확보를 부르는 자리가 둘 이상이다(선언 + 설치 흐름 하나여야 한다)");
  // '쓸 수 있는 CLI' 판정(P2)은 확보 단계 안에 한 자리로 있어야 한다.
  //  ⚠ 함수 전체에서 낱말만 찾으면 **공허하다** — `cliOutdated` 는 라벨 계산·재측정에도 나온다(실측 mutation M3:
  //   건너뛰기 조건을 `if (existing)` 으로 깎았는데 GREEN 이었다). 건너뛰는 **그 조건식**만 본다.
  const ens = main.slice(main.indexOf("async function ensureCli("), main.indexOf("function bootstrapFailNote("));
  const guard = /if \(([^)]*)\) return \{ ok: true, cli: existing \};/.exec(ens);
  assert.ok(guard, "쓸 수 있는 CLI 가 있어도 매번 다시 받는다 [E2]");
  assert.match(guard[1], /cliOutdated/, "구버전 CLI 를 그냥 쓴다 — 앱이 진행 상황을 하나도 못 듣는다 [E3]");
  assert.match(guard[1], /cliBroken/, "못 띄우는 CLI 를 그냥 쓴다 [E3]");
});

t("CL8 ★ 클라우드 CLI 는 워크스페이스를 몰라도 받아진다 — 그 한 줄에 테넌트 주소가 없다 [E1·E8]", () => {
  const prev = process.env.LIVELY_CLOUD_URL;
  delete process.env.LIVELY_CLOUD_URL;
  try {
    assert.equal(cloudUrl(), DEFAULT_CLOUD_URL);
    // 실제로 spawn 될 명령을 잰다(문구가 아니라 argv). 여기에 워크스페이스 주소가 들어갈 자리가 없다.
    assert.deepEqual(bootstrapCommand(cloudUrl(), "darwin"),
      { cmd: "/bin/sh", args: ["-c", "curl -fsSL https://app.lvly.io/cli | sh"] });
    assert.equal(bootstrapScriptUrl(cloudUrl(), "win32"), "https://app.lvly.io/cli.ps1");
    // env 미설정이면 argv 에도 주소를 안 붙인다 — CLI 의 기본값이 정본이다.
    assert.deepEqual(argvFor("setup-cloud", {}), ["setup", "--cloud"]);
  } finally { if (prev === undefined) delete process.env.LIVELY_CLOUD_URL; else process.env.LIVELY_CLOUD_URL = prev; }
});

t("CL9 클라우드 기본 주소는 CLI 의 것과 같아야 한다 — 두 자리가 갈리면 로그인과 설치가 다른 곳을 본다 [E8]", () => {
  // 앱은 kit/cli/lively.mjs 를 import 할 수 없다(패키징 경계) — HARNESS_IDS 와 같은 사정이라 글자로 대조한다.
  const cli = readFileSync(fileURLToPath(new URL("../../kit/cli/lively.mjs", import.meta.url)), "utf8");
  const m = /export const DEFAULT_CLOUD_URL = "([^"]+)"/.exec(cli);
  assert.ok(m, "kit/cli/lively.mjs 에서 DEFAULT_CLOUD_URL 을 못 찾았다(이름이 바뀌었나)");
  assert.equal(DEFAULT_CLOUD_URL, m[1], "앱과 CLI 의 클라우드 주소가 갈렸다");
});

t("CL10 env 덮어쓰기는 argv 와 부트스트랩이 **같은 값**을 본다 [E9·E10]", () => {
  const prev = process.env.LIVELY_CLOUD_URL;
  try {
    process.env.LIVELY_CLOUD_URL = "http://127.0.0.1:9999";
    assert.deepEqual(argvFor("setup-cloud", {}), ["setup", "--cloud", "http://127.0.0.1:9999"]);
    assert.equal(cloudUrl(), "http://127.0.0.1:9999");
    assert.deepEqual(bootstrapCommand(cloudUrl(), "darwin").args,
      ["-c", "curl -fsSL http://127.0.0.1:9999/cli | sh"]);
    // 말미 슬래시는 두 자리가 같게 다듬는다(주소 입력과 같은 규약).
    process.env.LIVELY_CLOUD_URL = "http://127.0.0.1:9999/";
    assert.equal(cloudUrl(), "http://127.0.0.1:9999");
    for (const bad of ["--token", "https://a b", "https://a;rm", "file:///etc/passwd", "app.lvly.io"]) {
      process.env.LIVELY_CLOUD_URL = bad;
      assert.throws(() => cloudUrl(), /형식/, `통과해버림: ${bad}`);
      assert.throws(() => argvFor("setup-cloud", {}), /형식/, `argv 만 통과해버림: ${bad}`);
    }
  } finally { if (prev === undefined) delete process.env.LIVELY_CLOUD_URL; else process.env.LIVELY_CLOUD_URL = prev; }
});

t("CL11 ★ CLI 를 못 찾았을 때의 안내가 **주소를 모르는 사람**에게 막다른 길이 아니다 [E11·E12]", () => {
  const help = cliMissingHelp("", "darwin");
  assert.match(help, /클라우드로 로그인/, "주소 없이 시작되는 문을 안 가리킨다 — 그게 닭-달걀을 되살린 문장이었다");
  assert.ok(!/먼저 게이트웨이 주소를 입력하면/.test(help),
    "옛 문장 그대로다 — 매니지드 셀프서브에겐 물어볼 수 없는 값을 묻는다");
  assert.match(help, /회사에 직접 설치/, "자가호스팅 안내가 사라졌다");
  // E12 무회귀 — 주소를 알면 종전대로 그 플랫폼의 한 줄을 준다(GW8 과 같은 축).
  assert.match(cliMissingHelp("https://acme.app.lvly.io", "win32"), /irm https:\/\/acme\.app\.lvly\.io\/cli\.ps1 \| iex/);
});

// ── SU. 새 시작 흐름 (#5650) — 로그인은 로그인만, 설치는 고른 것만 ─────────────────────
const jres = (status, body) => ({ status, ok: status >= 200 && status < 300, text: async () => (typeof body === "string" ? body : JSON.stringify(body)), json: async () => body });

await ta("SU1 디바이스 시작 — 지원 서버면 코드, 구 서버(404·501·500·비-JSON·device_code 없음)면 unsupported", async () => {
  let sent = null;
  const ok = await deviceStart({ base: "https://g", label: "lively-desktop@mac", randomBytes, createHash,
    fetchImpl: async (u, o) => { sent = { u, body: JSON.parse(o.body) }; return jres(200, { device_code: "d", user_code: "ABCD-EFGH", verification_uri: "https://g/activate", interval: 5, expires_in: 900 }); } });
  assert.equal(ok.ok, true); assert.equal(sent.u, "https://g/cli/device/start");
  assert.equal(sent.body.code_challenge, s256(ok.verifier, createHash), "PKCE S256 가 verifier 와 안 맞는다");
  assert.ok(!JSON.stringify(sent.body).includes(ok.verifier), "verifier 원문을 시작 요청에 싣는다");
  for (const [st, body] of [[404, "nf"], [501, {}], [500, {}], [200, "<html>"], [200, { user_code: "x" }]]) {
    const r = await deviceStart({ base: "https://g", label: "x", randomBytes, createHash, fetchImpl: async () => jres(st, body) });
    assert.equal(r.ok, false); assert.equal(r.unsupported, true, `${st} ${JSON.stringify(body)}`);
    assert.equal(r.error, "이 서버는 브라우저 로그인을 지원하지 않습니다. 관리자에게 서버 업데이트를 요청하세요."); assert.equal(r.detail, `HTTP ${st}`);
  }
  const net = await deviceStart({ base: "https://g", label: "x", randomBytes, createHash, fetchImpl: async () => { throw new Error("ENOTFOUND"); } });
  assert.equal(net.ok, false); assert.ok(!net.unsupported, "연결 실패를 구 서버로 오판하면 엉뚱한 종전 흐름으로 간다");
  assert.equal(net.error, "서버에 연결하지 못했습니다. 주소와 네트워크를 확인하세요."); assert.equal(net.detail, "ENOTFOUND", "원래 오류가 기록에도 안 남는다");
});

await ta("SU2 승인 대기 — 202 계속·429 늦추기·전송 오류 계속·200 토큰, 403 거부·410/401 만료·취소", async () => {
  const seq = (list) => { let i = 0; return async () => { const x = list[Math.min(i++, list.length - 1)]; if (x instanceof Error) throw x; return jres(x[0], x[1]); }; };
  const slept = [];
  const base = { base: "https://g", start: { device_code: "d", interval: 2, expires_in: 900 }, verifier: "v", sleep: async (ms) => { slept.push(ms); } };
  const ok = await devicePoll({ ...base, fetchImpl: seq([[202, {}], new Error("reset"), [429, { interval: 3 }], [200, { token: "T", gateway_url: "https://ws.app.lvly.io", workspace: "acme" }]]) });
  assert.deepEqual(ok, { ok: true, token: "T", gateway: "https://ws.app.lvly.io", workspace: "acme" });
  assert.equal(slept[3], 8000, "429 뒤에 간격을 늘리지 않는다");
  assert.match((await devicePoll({ ...base, fetchImpl: seq([[403, {}]]) })).error, /거부/);
  assert.match((await devicePoll({ ...base, fetchImpl: seq([[410, {}]]) })).error, /만료/);
  assert.match((await devicePoll({ ...base, fetchImpl: seq([[401, {}]]) })).error, /만료/);
  const ctl = new AbortController(); ctl.abort();
  assert.equal((await devicePoll({ ...base, signal: ctl.signal, fetchImpl: seq([[202, {}]]) })).cancelled, true);
  let t0 = 0; const exp = await devicePoll({ ...base, now: () => (t0 += 600000), fetchImpl: seq([[202, {}]]) });
  assert.match(exp.error, /만료/, "기한이 지나도 끝나지 않는다");
});

await ta("SU3 프로필·주소·기기 이름", async () => {
  let auth = null;
  const p = await fetchProfile({ gateway: "https://g", token: "T", fetchImpl: async (u, o) => { auth = o.headers.authorization; return jres(200, { email: "a@b.c", display_name: "A" }); } });
  assert.deepEqual(p, { ok: true, email: "a@b.c", name: "A" }); assert.equal(auth, "Bearer T");
  assert.equal((await fetchProfile({ gateway: "https://g", token: "T", fetchImpl: async () => jres(401, {}) })).rejected, true);
  assert.equal(normGateway("https://x.io/ui/"), "https://x.io"); assert.equal(normGateway("https://x.io///"), "https://x.io");
  assert.match(deviceLabel("내-맥북.local"), /^lively-desktop@[\w .@-]*$/, "서버가 거르는 글자를 기기 이름에 싣는다");
  assert.equal(deviceLabel(""), "lively-desktop@PC");
});

t("SU4 AI 도구 찾기 — PATH·공급사 설치 자리·Cursor 홈 폴더, 화면 순서 그대로", () => {
  // 경로는 이 OS 의 join·구분자로 만든다(harness-detect 가 node:path 를 그대로 쓴다 — 윈도우 CI 에서 «/» 표기는 안 맞는다).
  const home = join(sep, "h"), opt = join(sep, "opt", "bin"), usr = join(sep, "usr", "bin");
  const have = (set) => (p) => set.has(p);
  assert.deepEqual(detectHarnesses({ exists: have(new Set()), env: { PATH: usr }, home, platform: "darwin" }), []);
  const r = detectHarnesses({ exists: have(new Set([join(opt, "codex"), join(home, ".local", "bin", "agy"), join(home, ".opencode", "bin", "opencode"), join(home, ".grok", "bin", "grok"), join(home, ".local", "bin", "claude"), join(home, ".cursor")])), env: { PATH: [usr, opt].join(delimiter) }, home, platform: "darwin" });
  assert.deepEqual(r, ["claude", "codex", "antigravity", "cursor", "grok", "opencode"]);
  assert.deepEqual(HARNESS_ORDER, ["claude", "codex", "antigravity", "cursor", "grok", "opencode"], "사람이 정한 순서가 바뀌었다");
  for (const id of HARNESS_ORDER) assert.ok(HARNESS_LABEL[id], `${id} 이름이 없다`);
});

await ta("SU5 ★ 실행 파일 이름은 레지스트리와 한 벌 — 어긋나면 «설치 안 됨» 으로 보이고 이미 있는 도구를 또 깐다", async () => {
  const reg = await import("../../kit/hooks/harness-registry.mjs");
  assert.deepEqual([...HARNESS_ORDER].sort(), [...reg.HARNESS_IDS].sort(), "화면의 도구 목록과 레지스트리 목록이 다르다");
  for (const id of HARNESS_ORDER) {
    const h = reg.harness(id);
    assert.ok(h, `레지스트리에 ${id} 가 없다`);
    assert.equal(HARNESS_BIN[id], h.bin, `${id} 실행 파일 이름이 다르다`);
    assert.ok(h.install?.posix?.cmd, `${id} 는 설치 방법이 없다 — 화면에서 고를 수 있으면 안 된다`);
  }
});

t("SU6 ★ 내부 작업은 렌더러가 못 부른다 · 도구 목록은 허용 목록만 · 작업 폴더는 절대경로만", () => {
  for (const k of INTERNAL_KINDS) assert.ok(!RUN_KINDS.includes(k), `${k} 를 렌더러가 직접 부를 수 있다(토큰 env·임의 도구 설치)`);
  assert.deepEqual(argvFor("install-multi", { harnesses: ["codex", "claude", "codex"] }), ["install", "--harness", "codex,claude", "--only", "--yes"]);
  assert.throws(() => argvFor("install-multi", { harnesses: [] }), /하나 이상/);
  for (const bad of [["codex;rm -rf /"], ["--token"], ["vim"]]) assert.throws(() => harnessList(bad), undefined, JSON.stringify(bad));
  assert.deepEqual(harnessList("codex"), [], "배열이 아닌 값은 빈 목록(→ 설치 거절)이어야 한다");
  assert.deepEqual(argvFor("login-token", { gateway: "https://acme.app.lvly.io" }).slice(-1), ["--use-env-token"]);
  assert.ok(!argvFor("login-token", { gateway: "https://acme.app.lvly.io" }).some((a) => /token=|^T$/.test(a)), "토큰이 argv 에 실린다");
  assert.equal(workRootPath("/Users/a/workspace"), "/Users/a/workspace");
  assert.equal(workRootPath("C:\\Users\\a\\workspace"), "C:\\Users\\a\\workspace");
  for (const bad of ["workspace", "~/workspace", "/a\nb", '/a"b', "/" + "x".repeat(1100), ""]) assert.throws(() => workRootPath(bad), undefined, JSON.stringify(bad));
  const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
  assert.match(main, /if \(!RUN_KINDS\.includes\(kind\) && !\(internal && INTERNAL_KINDS\.includes\(kind\)\)\) return \{ ok: false/, "start() 가 내부 작업을 외부 요청에서 막지 않는다");
});

//  #5965 2026-12-07 «창은 하나»: 로그인 창에 남은 채널은 로그인뿐이다. 설치 화면의 채널(LOGIN_RESET · REDETECT · PICK_FOLDER ·
//   APPLY_SETUP · SKIP_SETUP · SETUP)과 화면(scr-setup · running · done · partial · home) · 도구 로고는 그 화면과 함께 없앴다 —
//   도구를 고르는 일은 워크스페이스 화면의 «이 컴퓨터 설정» 이 한다(웹 쪽 자산).
t("SU7 ★ 배선 — 로그인 창의 채널은 로그인뿐이고, 메인 · preload · 렌더러가 같은 것을 본다(설치 화면의 채널 · 함수는 없다)", () => {
  const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
  const pre = readFileSync(fileURLToPath(new URL("../preload/preload.cjs", import.meta.url)), "utf8");
  const SIGNIN = ["GATEWAY_ADVICE", "GET_STATE", "LOGIN_CANCEL", "LOGIN_REOPEN", "LOGIN_START", "SIGNIN"];
  assert.deepEqual(Object.keys(IPC).sort(), SIGNIN, "로그인 창 계약에 로그인 말고 다른 채널이 있다");
  for (const k of SIGNIN) {
    assert.ok(pre.includes(`${k}: "${IPC[k]}"`), `preload 에 ${k} 채널이 없다(또는 값이 계약과 다르다)`);
    if (k === "SIGNIN") assert.match(main, /send\(IPC\.SIGNIN, signinPayload\(\)\)/, "메인이 로그인 창에 화면 상태를 안 민다");
    else assert.match(main, new RegExp(`ipcMain\\.handle\\(IPC\\.${k},`), `메인에 ${k} 핸들러가 없다`);
  }
  //  노출 함수는 정확히 여섯 — 하나라도 늘면 이 창(로컬 화면이지만)에서 CLI 로 가는 길이 생길 수 있다.
  const exp = pre.slice(pre.indexOf('exposeInMainWorld("lively"'));
  assert.deepEqual([...exp.matchAll(/^ {2}(\w+): /gm)].map((m) => m[1]).sort(),
    ["gatewayAdvice", "getState", "loginCancel", "loginReopen", "loginStart", "onSignin"], "로그인 창 preload 의 함수가 계약과 다르다");
  for (const k of ["LOGIN_RESET", "REDETECT", "PICK_FOLDER", "APPLY_SETUP", "SKIP_SETUP", "SETUP", "RUN", "ANSWER", "STATE", "OPEN_APP", "APPLY_UPDATE", "CLEANUP_STALE"]) {
    assert.ok(!new RegExp(`\\bIPC\\.${k}\\b`).test(main), `메인에 없앤 채널 IPC.${k} 가 남아 있다`);
  }
  //  렌더러가 찾는 요소는 전부 html 에 있다 — 없으면 그 줄에서 던져 로그인 창이 빈 화면이 된다.
  const html = readFileSync(fileURLToPath(new URL("../renderer/index.html", import.meta.url)), "utf8");
  const app = readFileSync(fileURLToPath(new URL("../renderer/app.js", import.meta.url)), "utf8");
  const ids = new Set([...app.matchAll(/\$\("([\w-]+)"\)/g)].map((m) => m[1]));
  for (const s of ["start", "server", "wait"]) ids.add(`scr-${s}`);
  assert.ok(ids.size >= 15, `렌더러가 찾는 요소를 못 셌다(${ids.size})`);
  for (const id of ids) assert.match(html, new RegExp(`id="${id}"`), `로그인 창 html 에 ${id} 가 없다`);
  assert.ok(!existsSyncReal(fileURLToPath(new URL("../renderer/logos", import.meta.url))), "없앤 설치 화면의 도구 로고가 남아 있다");
});

// ── 창 숨기기 (#5791) — ⌘W 로 닫으면 까만 화면만 남던 것 ──────────────────────────────
//  | #   | 창                                     | 기대 |
//  | WH1 | 전체화면 아님                           | 바로 숨긴다 · 전체화면은 건드리지 않는다 |
//  | WH2 | 전체화면                               | 먼저 풀고(setFullScreen(false)) · leave-full-screen 뒤에 숨긴다(그 전엔 안 숨긴다) |
//  | WH3 | 전체화면 · leave-full-screen 이 안 온다  | 시한 뒤에 그냥 숨긴다(숨기기를 영영 미루지 않는다) |
//  | WH4 | 알림도 오고 시한도 지난다               | 한 번만 숨긴다 · 듣개를 떼고 시한을 지운다 |
//  | WH5 | 이미 없는 창 · 전환 중에 없어진 창        | 아무것도 안 한다(던지지 않는다) |
//  | WH6 | 배선 — main.mjs 의 창 숨기기가 전부 이 함수를 거친다 |
function fakeWin({ fullscreen = false } = {}) {
  const w = new EventEmitter();
  Object.assign(w, {
    destroyed: false, fs: fullscreen, hides: 0, fsCalls: [],
    isDestroyed() { return this.destroyed; }, isFullScreen() { return this.fs; },
    setFullScreen(v) { this.fsCalls.push(v); }, hide() { this.hides++; },
  });
  return w;
}
function fakeTimers() {
  const q = [];
  return {
    setTimeout: (fn, ms) => { const h = { fn, ms, cleared: false }; q.push(h); return h; },
    clearTimeout: (h) => { if (h) h.cleared = true; },
    fire() { for (const h of q) if (!h.cleared) { h.cleared = true; h.fn(); } },
    q,
  };
}

t("WH1 전체화면이 아니면 바로 숨긴다", () => {
  const w = fakeWin();
  assert.equal(hideWindow(w), "hidden");
  assert.equal(w.hides, 1);
  assert.deepEqual(w.fsCalls, [], "전체화면을 건드렸다");
});

t("WH2 전체화면이면 먼저 풀고, 풀린 뒤에 숨긴다", () => {
  const w = fakeWin({ fullscreen: true }); const T = fakeTimers();
  assert.equal(hideWindow(w, T), "leaving-fullscreen");
  assert.deepEqual(w.fsCalls, [false], "전체화면을 안 풀고 숨긴다 — 까만 Space 가 남는다");
  assert.equal(w.hides, 0, "풀리기 전에 숨겼다 — 그 Space 가 까맣게 남는다");
  w.fs = false; w.emit("leave-full-screen");
  assert.equal(w.hides, 1);
  assert.equal(T.q[0].ms, LEAVE_FULLSCREEN_TIMEOUT_MS);
  assert.ok(T.q[0].cleared, "시한을 안 지웠다");
});

t("WH3 풀렸다는 알림이 안 오면 시한 뒤에 숨긴다", () => {
  const w = fakeWin({ fullscreen: true }); const T = fakeTimers();
  hideWindow(w, T);
  assert.equal(w.hides, 0);
  T.fire();
  assert.equal(w.hides, 1, "알림이 안 오면 영영 안 숨는다");
  assert.equal(w.listenerCount("leave-full-screen"), 0, "듣개가 남았다 — 다음 전체화면 해제 때 엉뚱하게 숨는다");
});

t("WH4 알림과 시한이 둘 다 와도 한 번만 숨긴다", () => {
  const w = fakeWin({ fullscreen: true }); const T = fakeTimers();
  hideWindow(w, T);
  w.emit("leave-full-screen");
  T.q[0].fn();   // 지워졌어도 이미 떠난 시한이 불린 경우
  w.emit("leave-full-screen");
  assert.equal(w.hides, 1);
});

t("WH5 없는 창 · 전환 중에 없어진 창은 건드리지 않는다", () => {
  assert.equal(hideWindow(null), "gone");
  const gone = fakeWin(); gone.destroyed = true;
  assert.equal(hideWindow(gone), "gone");
  assert.equal(gone.hides, 0);
  const w = fakeWin({ fullscreen: true }); const T = fakeTimers();
  hideWindow(w, T);
  w.destroyed = true;
  w.emit("leave-full-screen");
  assert.equal(w.hides, 0, "없어진 창에 hide — Electron 은 여기서 던진다");
});

//  #5965 2026-12-07 «창은 하나»: 설치 창(마법사)이 로그인 창으로 바뀌었다. 로그인 창은 크기를 바꾸지 않는 작은 창이라 자리를 기억하지 않는다
//   (saveBounds 를 뺐다 — 없앤 동작). 숨기기 규약은 그대로다.
t("WH6 배선 — 워크스페이스 창 · 로그인 창 숨기기가 전부 hideWindow 를 거친다(⌘W 의 close 포함)", () => {
  const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
  assert.match(main, /import \{ hideWindow \} from "\.\/window-hide\.mjs";/);
  assert.doesNotMatch(main, /\b(win|appWin)\.hide\(\)/, "전체화면을 안 풀고 바로 숨기는 자리가 남았다");
  assert.match(main, /appWin\.on\("close", \(e\) => \{ saveAppBounds\(\); if \(!quitting\) \{ e\.preventDefault\(\); hideWindow\(appWin\); \} \}\);/,
    "워크스페이스 창 close(⌘W)가 hideWindow 를 안 거친다");
  assert.match(main, /\bwin\.on\("close", \(e\) => \{ if \(!quitting\) \{ e\.preventDefault\(\); hideWindow\(win\); \} \}\);/,
    "로그인 창 close 가 hideWindow 를 안 거친다");
  assert.match(main, /function hideSignIn\(\) \{ if \(win && !win\.isDestroyed\(\) && win\.isVisible\(\)\) hideWindow\(win\); \}/, "로그인 창을 내리는 자리가 hideWindow 를 안 거친다");
});

// ── TM. 트레이 — 로그인 축 × 이 컴퓨터 설정 축 (#5965 2026-12-07 «창은 하나») ─────────────────────
//  두 축을 섞지 않는다: 로그인 안 된 사람의 할 일은 로그인 하나, 로그인된 사람은 설정 → 노드.
//  | #   | 상태                                                    | 할 일 항목                         | open        | settings |
//  | TM1 | 로그인 안 됨(빈 · 설치만 됨 · 노드가 돈다 · 주소 없는 토큰) | signin «로그인…»                   | 창 열기      | 없음 |
//  | TM2 | 로그인 안 됨 · 이 컴퓨터의 토큰이 거부됨                    | signin «다시 로그인…»              | 창 열기      | 없음 |
//  | TM3 | 로그인됨 · 설정 전 / 구 CLI / 못 띄우는 CLI / 연결 거부      | setup(문구가 진단)                  | 라이블리 열기 | 없음 |
//  | TM4 | 로그인됨 · 설정 끝 · 노드 실행 / 정지 / 좀비                 | node-stop / node-start / 다시 시작+정지 | 라이블리 열기 | 있음 |
//  | TM5 | 작업 중                                                  | 할 일 항목이 전부 잠긴다              |             |      |
{
  const ACTIONS = ["signin", "setup", "node-start", "node-stop"];
  const acts = (m) => m.filter((x) => ACTIONS.includes(x.id)).map((x) => x.id);
  const item = (m, id) => m.find((x) => x.id === id);
  const GWX = "https://acme.app.lvly.io";
  const READY = { accountLoggedIn: true, cliFound: true, loggedIn: true, kitInstalled: true, gatewayUrl: GWX, nodeRegistered: true };
  const SIGNED_OUT = [{}, { cliFound: true, kitInstalled: true }, { cliFound: true, kitInstalled: true, nodeRegistered: true, nodeRunning: true, nodeConnected: true, nodeDaemon: true }, { loggedIn: true, cliFound: true, kitInstalled: true }];
  const NOT_READY = [
    [{ accountLoggedIn: true }, "이 컴퓨터 설정…", "이 컴퓨터 설정 전"],
    [{ loggedIn: true, gatewayUrl: GWX }, "이 컴퓨터 설정…", "이 컴퓨터 설정 전"],
    [{ accountLoggedIn: true, cliFound: true, cliOutdated: true }, "라이블리 업데이트…", "라이블리 CLI 업데이트 필요"],
    [{ accountLoggedIn: true, cliFound: true, cliBroken: "spawn EINVAL" }, "라이블리 다시 설치…", "라이블리 CLI 를 실행할 수 없음"],
    [{ ...READY, tokenRejected: true }, "이 컴퓨터 다시 연결…", "이 컴퓨터 연결 만료 — 다시 설정 필요"],
  ];
  const READY_ROWS = [
    [{ ...READY, nodeRunning: true, nodeConnected: true }, ["node-stop"], null],
    [{ ...READY, accountLoggedIn: false, nodeRunning: true, nodeConnected: true }, ["node-stop"], null],
    [{ ...READY, nodeRunning: false, nodeConnected: false }, ["node-start"], "노드 시작"],
    [{ ...READY, nodeRunning: true, nodeConnected: false }, ["node-start", "node-stop"], "노드 다시 시작"],
  ];

  t("TM1 ★ 로그인 안 된 사람 — 할 일은 «로그인…» 하나뿐이다(설치 · 노드 · 설정 칸 문이 없다), 이 PC 에 무엇이 깔려 있든", () => {
    for (const s of SIGNED_OUT) {
      const m = trayMenuModel(s);
      assert.deepEqual(acts(m), ["signin"], JSON.stringify(s));
      assert.equal(item(m, "signin").label, "로그인…");
      assert.equal(item(m, "open").label, "창 열기");
      assert.ok(!item(m, "settings"), `로그인 안 된 사람에게 설정 칸 문을 준다: ${JSON.stringify(s)}`);
      assert.equal(m[0].label, "로그인 필요", JSON.stringify(s));
    }
  });

  t("TM2 거부된 토큰만 가진 사람 — «다시 로그인…» 이고 상태는 만료라고 말한다", () => {
    const m = trayMenuModel({ loggedIn: true, gatewayUrl: GWX, tokenRejected: true, cliFound: true, kitInstalled: true, nodeRegistered: true, nodeRunning: true });
    assert.deepEqual(acts(m), ["signin"]);
    assert.equal(item(m, "signin").label, "다시 로그인…");
    assert.equal(m[0].label, "로그인 만료 — 다시 로그인 필요");
    assert.ok(!item(m, "settings"));
  });

  t("TM3 ★ 로그인됐지만 이 컴퓨터 설정 전 — 할 일은 설정 하나(문구가 곧 진단), 로그인을 다시 시키지 않는다", () => {
    for (const [s, label, status] of NOT_READY) {
      const m = trayMenuModel(s);
      assert.deepEqual(acts(m), ["setup"], JSON.stringify(s));
      assert.equal(item(m, "setup").label, label, JSON.stringify(s));
      assert.equal(m[0].label, status, JSON.stringify(s));
      assert.equal(item(m, "open").label, "라이블리 열기", "로그인된 사람에게 '창 열기'(로그인 창)라고 한다");
      assert.ok(!item(m, "settings"), "같은 문(설정 칸)을 두 번 그린다 — 설정 전엔 위의 할 일 항목이 그 문이다");
    }
  });

  t("TM4 로그인 · 설정 끝 — 노드 항목(실행 / 정지 / 좀비) + 설정 칸 문, 로그인 · 설치 항목은 없다", () => {
    for (const [s, want, startLabel] of READY_ROWS) {
      const m = trayMenuModel(s);
      assert.deepEqual(acts(m), want, JSON.stringify(s));
      if (startLabel) assert.equal(item(m, "node-start").label, startLabel);
      assert.equal(item(m, "settings")?.label, "설치·노드 설정…", "갖춰진 뒤 설정 칸으로 가는 문이 없다");
      assert.equal(item(m, "open").label, "라이블리 열기");
    }
  });

  t("TM5 작업 중엔 할 일 항목이 전부 잠긴다(어느 칸이든) — 설치 도중 또 누르면 CLI 두 개가 겹친다", () => {
    for (const s of [...SIGNED_OUT, ...NOT_READY.map((r) => r[0]), ...READY_ROWS.map((r) => r[0])]) {
      const m = trayMenuModel({ ...s, busy: true });
      for (const x of m.filter((y) => ACTIONS.includes(y.id))) assert.equal(x.enabled, false, `${x.id} 가 작업 중에 눌린다: ${JSON.stringify(s)}`);
      for (const x of trayMenuModel(s).filter((y) => ACTIONS.includes(y.id))) assert.equal(x.enabled, true, `${x.id} 가 평소에 잠겨 있다`);
    }
  });
}

// ── CB. «이 컴퓨터 설정» 다리 (#5965 2026-12-07 «창은 하나» · computer-bridge.mjs) ─────────────────
//  원격 페이지(워크스페이스 화면)에 이 컴퓨터를 움직이는 다리를 준다 — 규칙은 셋: ① 출처가 먼저 ② 페이지가 주는 값은 둘뿐이고 꼴을 강제
//  ③ 까는 동작 · 여는 동작은 네이티브 확인([취소] 가 기본) ④ 돌려주는 글에 토큰 · 세션 · 경로가 없다.
{
  const GWX = "https://acme.app.lvly.io";
  const TOK = ["lvt", "ABCDEFGHIJKLmnop_1234"].join("_");   // 토큰 꼴(시험값 — 조각으로 이어 시크릿 스캔의 오인을 피한다)
  const MASK = "lv…(가림)";

  await ta("CB1 ★ 출처 확인이 먼저다 — 게이트웨이 출처가 아니면(참이 아닌 값 · 판정 예외 포함) 동작을 부르기도 전에 거절한다", async () => {
    let calls = 0;
    const fn = (a) => { calls++; return { got: a }; };
    for (const verdict of [false, undefined, null, 1, "true", {}]) {
      const seen = [];
      const h = computerHandler((e) => { seen.push(e); return verdict; }, fn);
      await assert.rejects(() => h({ sender: "x" }, { tools: ["claude"] }), (e) => e.message === NOT_GATEWAY, String(verdict));
      assert.deepEqual(seen, [{ sender: "x" }], "보낸 프레임으로 판정하지 않는다");
    }
    await assert.rejects(() => computerHandler(() => { throw new Error("boom"); }, fn)({}, null));
    assert.equal(calls, 0, "출처가 아닌데 동작을 불렀다");
    assert.deepEqual(await computerHandler(() => true, fn)({}, { on: true }), { got: { on: true } });
    assert.equal(calls, 1);
  });

  t("CB2 ★ 설정할 도구 목록 — 허용 목록만. 모르는 id 가 하나라도 있으면 통째로 거절, 32개 초과 · 글자 아님 · 빈 목록도 거절, 순서는 화면 순서", () => {
    assert.deepEqual(parseSetupTools({ tools: ["codex", "claude", "claude"] }), { ok: true, tools: ["claude", "codex"] });
    assert.deepEqual(parseSetupTools({ tools: [...HARNESS_ORDER].reverse() }), { ok: true, tools: [...HARNESS_ORDER] });
    const r = parseSetupTools({ tools: ["claude", "rm -rf /"] });
    assert.equal(r.ok, false); assert.ok(!("tools" in r), "모르는 id 를 빼고 나머지를 통과시켰다");
    assert.match(r.error, /알 수 없는 AI/);
    assert.equal(parseSetupTools({ tools: ["claude", ""] }).ok, false, "preload 가 글자 아닌 값을 바꾼 빈 글을 빼고 통과시켰다");
    for (const bad of [{ tools: Array(33).fill("claude") }, { tools: ["claude", 1] }, { tools: ["claude", null] }, { tools: [["claude"]] }, { tools: "claude" }, { tools: null }, {}, null, undefined, "claude", ["claude"], 42]) {
      assert.deepEqual(parseSetupTools(bad), { ok: false, error: "연결할 AI 도구 목록이 올바르지 않습니다." }, JSON.stringify(bad));
    }
    assert.deepEqual(parseSetupTools({ tools: Array(32).fill("claude") }), { ok: true, tools: ["claude"] }, "32개(경계)를 거절했다");
    assert.deepEqual(parseSetupTools({ tools: [] }), { ok: false, error: "연결할 AI 도구를 하나 이상 고르세요." });
    assert.deepEqual(parseSetupTools({ tools: ["claude"], path: "/etc", cmd: "rm" }), { ok: true, tools: ["claude"] }, "다른 칸을 읽었다");
  });

  t("CB3 ★ 자동 시작 값 — boolean 그 값만. \"false\" · 1 · null 을 참 · 거짓으로 읽지 않는다", () => {
    assert.deepEqual(parseAutolaunch({ on: true }), { ok: true, on: true });
    assert.deepEqual(parseAutolaunch({ on: false }), { ok: true, on: false });
    for (const bad of [{ on: "false" }, { on: "true" }, { on: 1 }, { on: 0 }, { on: null }, {}, null, undefined, true, "true", [true], { on: [true] }]) {
      assert.equal(parseAutolaunch(bad).ok, false, JSON.stringify(bad));
    }
  });

  t("CB4 ★ 페이지로 가는 상태(ComputerState) — 계약의 칸뿐이고 토큰 · 세션 · 파일 경로가 없다", () => {
    const st = {
      cliPath: "/Users/someone/.lively/bin/lively", cliFound: true, cliBroken: "spawn /Users/someone/.lively/bin/lively EINVAL", loggedIn: true, kitInstalled: true,
      gatewayUrl: GWX, token: TOK, accountSession: "SESSION-SECRET-0002", appVersion: "0.1.500", kitVersion: "1.2.3",
      harnessWired: { claude: true, codex: "yes", evil: true }, nodeRegistered: true, nodeRunning: true, nodeConnected: true, appAutoLaunch: true, setupSkipped: true, cliAccount: "x",
    };
    const cs = computerStateOf({ state: st, detected: ["claude", "cursor", "evil"], busy: "setup", account: "me@x.co" });
    assert.deepEqual(Object.keys(cs).sort(), ["account", "appVersion", "autolaunch", "busy", "cli", "gatewayUrl", "kitVersion", "node", "setup", "tools"]);
    const json = JSON.stringify(cs);
    for (const secret of [TOK, "SESSION-SECRET", "/Users/someone", ".lively"]) assert.ok(!json.includes(secret), `상태에 실렸다: ${secret}`);
    assert.deepEqual(cs.cli, { found: true, outdated: false, broken: true }, "못 띄우는 CLI 의 사유(경로가 든 글)를 그대로 싣는다");
    assert.deepEqual(cs.setup, { done: false, skipped: true });
    assert.deepEqual(cs.tools.map((x) => x.id), HARNESS_ORDER, "모르는 도구가 끼었다(또는 화면 순서가 아니다)");
    assert.deepEqual(cs.tools.find((x) => x.id === "claude"), { id: "claude", label: HARNESS_LABEL.claude, detected: true, installed: true });
    assert.deepEqual(cs.tools.find((x) => x.id === "codex"), { id: "codex", label: HARNESS_LABEL.codex, detected: false, installed: false }, "참이 아닌 연결을 연결됐다고 한다");
    assert.equal(cs.tools.find((x) => x.id === "cursor").detected, true);
    assert.deepEqual([cs.gatewayUrl, cs.account, cs.busy, cs.autolaunch, cs.appVersion, cs.kitVersion], [GWX, "me@x.co", "setup", true, "0.1.500", "1.2.3"]);
    //  끝났으면 «건너뜀» 이 아니다 · 모르는 값은 지어내지 않는다
    assert.deepEqual(computerStateOf({ state: { ...st, cliBroken: null } }).setup, { done: true, skipped: false });
    assert.deepEqual(computerStateOf({ state: {} }), {
      appVersion: "", kitVersion: null, cli: { found: false, outdated: false, broken: false }, setup: { done: false, skipped: false },
      tools: HARNESS_ORDER.map((id) => ({ id, label: HARNESS_LABEL[id], detected: false, installed: false })),
      node: { running: false, connected: null, id: null }, autolaunch: false, gatewayUrl: null, account: null, busy: null,
    });
  });

  t("CB5 ★ 네이티브 확인 창 — 셋 다 기본 단추는 [취소], 설정 창은 밟을 걸음을 전부 적는다(페이지가 준 글은 없다)", () => {
    const rows = setupRows({ tools: ["claude", "codex"], detected: ["claude"], cliUsable: false, workRoot: "~/workspace", node: true });
    const specs = [setupConfirmSpec({ rows, target: "acme.app.lvly.io" }), kitUpdateConfirmSpec({ kitVersion: "1.2.3" }), nodeStartConfirmSpec({ target: "acme.app.lvly.io" })];
    for (const s of specs) {
      assert.equal(s.type, "question"); assert.equal(s.buttons.length, 2);
      assert.equal(s.buttons[1], "취소"); assert.equal(s.defaultId, 1, "엔터 한 번으로 설치가 시작된다"); assert.equal(s.cancelId, 1);
      assert.match(s.detail, /직접 누른 것이 아니라면 \[취소\] 를 누르세요\.$/, "페이지가 청한 일이라는 말이 없다");
    }
    for (const r of rows) assert.ok(specs[0].detail.includes(`· ${r.label}`), `확인 창에 안 적은 걸음: ${r.label}`);
    assert.match(specs[0].detail, /^연결할 워크스페이스: acme\.app\.lvly\.io\n/);
    assert.match(specs[1].detail, /지금 버전: 1\.2\.3/); assert.doesNotMatch(kitUpdateConfirmSpec({ kitVersion: null }).detail, /지금 버전/);
    //  노드 켜기 문구 — 원준 2026-12-09 지정 그대로
    assert.equal(specs[2].message, "라이블리에서 이 PC를 사용할 수 있게 할까요?");
    assert.equal(specs[2].detail, "켜 두어야 라이블리의 워크스페이스에서 이 PC를 사용할 수 있습니다.\n\n워크스페이스 화면이 요청한 작업입니다. 직접 누른 것이 아니라면 [취소] 를 누르세요.");
    assert.deepEqual(specs[2].buttons, ["켜기", "취소"]);
  });

  t("CB6 설정의 걸음(setupRows) — 없는 도구만 설치 줄, 연결 · 작업 폴더 · (노드) 순, 처음엔 전부 대기", () => {
    const rows = setupRows({ tools: ["claude", "codex", "cursor"], detected: ["codex"], cliUsable: true, workRoot: "~/workspace", node: true });
    assert.deepEqual(rows.map((r) => r.id), ["cli", "install:claude", "install:cursor", "connect", "workroot", "node"]);
    assert.ok(rows.every((r) => r.status === "wait"));
    assert.equal(rows[0].label, "라이블리 명령어 확인 · 로그인 저장");
    assert.equal(setupRows({ tools: ["claude"], detected: [], cliUsable: false, workRoot: "~/w", node: false })[0].label, "라이블리 명령어 설치 · 로그인 저장");
    assert.deepEqual(rows.filter((r) => r.harness).map((r) => r.harness), ["claude", "cursor"]);
    assert.equal(rows.find((r) => r.id === "connect").label, `AI 도구 연결 · ${["claude", "codex", "cursor"].map((h) => HARNESS_LABEL[h]).join(", ")}`);
    assert.equal(rows.find((r) => r.id === "workroot").label, "작업 폴더 등록 · ~/workspace");
    assert.deepEqual(setupRows({ tools: ["claude"], detected: ["claude"], cliUsable: true, workRoot: "~/w", node: false }).map((r) => r.id), ["cli", "connect", "workroot"], "노드를 안 켜는데 노드 줄을 그린다");
  });

  t("CB7 ★ 웹으로 가는 글은 전부 토큰 꼴을 가린다 — 진행 줄 · 걸음 사유 · 로그 · 실패 사유 · 결과 · 로그 꼬리", () => {
    const step = progressOfCliEvent({ t: "step", id: "login", label: `토큰 ${TOK} 저장`, status: "done" });
    assert.deepEqual(step, { step: "login", text: `토큰 ${MASK} 저장 — 완료` });
    assert.deepEqual(progressOfCliEvent({ t: "notice", message: `x ${TOK}` }), { step: "notice", text: `x ${MASK}` });
    for (const e of [{ t: "prompt", id: "p" }, { t: "start" }, { t: "end", ok: true }, { t: "result", result: { token: TOK } }, { t: "notice" }, null, "x"]) assert.equal(progressOfCliEvent(e), null, JSON.stringify(e));
    assert.equal(progressOfCliEvent({ t: "step", id: "x".repeat(200) }).step.length, 80);
    assert.deepEqual(progressOfRow({ id: "cli", label: "명령어", status: "fail", reason: `401 ${TOK}` }), { step: "cli", text: `명령어 — 실패: 401 ${MASK}` });
    assert.deepEqual(progressOfRow({ id: "cli", label: "명령어", status: "done", reason: TOK }), { step: "cli", text: "명령어 — 완료" }, "실패가 아닌 줄에 사유를 싣는다");
    for (const r of [null, { label: "x" }]) assert.equal(progressOfRow(r), null);
    assert.deepEqual(progressOfLog({ line: `Bearer ${TOK}` }), { step: "log", text: `Bearer ${MASK}` });
    assert.deepEqual(progressOfLog(TOK), { step: "log", text: MASK });
    for (const l of ["  ", "", null, { line: 3 }]) assert.equal(progressOfLog(l), null);
    assert.equal(progressOfLog("xy ".repeat(1700)).text.length, 2000, "한 줄의 길이를 안 줄인다");   // 띄어 쓴 긴 줄(한 덩어리면 비밀 꼴로 가려진다 — 아래)
    assert.equal(progressOfLog("lv_short is fine").text, "lv_short is fine", "토큰이 아닌 짧은 글까지 가린다");
    assert.deepEqual(progressOfError(`login failed ${TOK}`), { step: "error", text: `login failed ${MASK}` });
    assert.deepEqual(progressOfError(new Error(`boom ${TOK}`)), { step: "error", text: `boom ${MASK}` });
    assert.deepEqual(progressOfError(COMPUTER_BUSY), { step: "error", text: COMPUTER_BUSY });
    //  접두 없는 긴 비밀(계정 세션 서명 · 1회용 넘김 코드 = base64url 43자 이상) — 가린다. 43자 미만(커밋 40자 · uuid)은 그대로.
    const LONG = ["Q2xhdWRl", "U2Vzc2lvbl9zaWduYXR1cmVf", "MTIzNDU2Nzg5MA_-x"].join("");   // 49자(시험값 — 조각으로 이어 시크릿 스캔 오인을 피한다)
    assert.equal(LONG.length, 49);
    assert.equal(progressOfLog(`exchange failed code=${LONG} end`).text, "exchange failed code=(가림) end");
    assert.equal(progressOfError(`sid ${LONG.slice(0, 43)}`).text, "sid (가림)");
    const SHA = "0123456789abcdef0123456789abcdef01234567", UUID = "b86cf057-e355-4f3d-b3e0-59fed04e883d";
    assert.equal(progressOfLog(`commit ${SHA} ws ${UUID}`).text, `commit ${SHA} ws ${UUID}`, "짧은 식별자까지 가린다");
    assert.equal(progressOfLog(`x ${LONG.slice(0, 42)}`).text, `x ${LONG.slice(0, 42)}`, "42자를 가린다(경계)");
    for (const e of ["", "  ", null, undefined, {}]) assert.equal(progressOfError(e), null, String(e));
    assert.deepEqual(setupResultOf([{ label: "A", status: "fail", reason: `x ${TOK}` }, { label: "B", status: "fail" }, { label: "C", status: "done" }]), { ok: false, error: `A: x ${MASK}\nB: 실패했습니다.` });
    assert.deepEqual(setupResultOf([{ status: "done" }, { status: "skip" }]), { ok: true });
    const tail = `line1\nauth ${TOK}\n${"y ".repeat(1500)}`;   // 띄어 쓴 긴 꼬리(한 덩어리면 비밀 꼴로 가려진다)
    assert.equal(logTailOf(tail), `line1\nauth ${MASK}\n${"y ".repeat(1500)}`, "로그 꼬리의 토큰을 안 가리거나 · 꼬리를 또 자른다");
    assert.equal(logTailOf(null), "");
  });

  t("CB8 점검 · 키트 업데이트 결과 — 권고는 실패가 아니다, CLI 가 실패라 하면 실패, 사유는 가린다", () => {
    const r = { ok: true, result: { checks: [{ name: "CLI", pass: true }, { name: "PATH", pass: false, advisory: true, detail: "d", fix: "f" }, null] } };
    assert.deepEqual(doctorReport(r), { ok: true, text: "✓ CLI\n! PATH — d\n    → f" });
    //  고치는 법 줄의 토큰도 가린다. (#6535 부터 `lively login` 안내는 앱의 말로 바뀐다 — 그 행은 cli-login.test.mjs E. 가림만 보려고 다른 명령을 쓴다.)
    const bad = doctorReport({ ok: true, result: { checks: [{ name: "노드", pass: false, fix: `lively node --daemon ${TOK}` }] } });
    assert.equal(bad.ok, false); assert.equal(bad.text, `✗ 노드\n    → lively node --daemon ${MASK}`);
    assert.equal(doctorReport({ ok: false, result: { checks: [{ name: "a", pass: true }] } }).ok, false, "CLI 가 실패라 했는데 통과로 그린다");
    assert.deepEqual(doctorReport({ ok: false, error: `x ${TOK}` }), { ok: false, text: `x ${MASK}` });
    assert.deepEqual(doctorReport(null), { ok: false, text: "점검 결과를 읽지 못했습니다." });
    assert.deepEqual(kitUpdateReport({ ok: true }, "1.2.3"), { ok: true, text: "키트를 업데이트했습니다. (버전 1.2.3)" });
    assert.deepEqual(kitUpdateReport({ ok: true }, null), { ok: true, text: "키트를 업데이트했습니다." });
    assert.deepEqual(kitUpdateReport({ ok: false, error: `x ${TOK}` }, "1.2.3"), { ok: false, text: `x ${MASK}` });
    assert.deepEqual(kitUpdateReport(null), { ok: false, text: "키트를 업데이트하지 못했습니다." });
  });

  t("CB9 앱 업데이트 확인의 답 — 받아 둠(ready) > 설치 준비 중(staging) > 끔(disabled) > 실패(error) / 최신(latest)", () => {
    assert.deepEqual(updateCheckStatus({ enabled: true, ready: "0.1.9", downloaded: "0.1.9", failed: true }), { status: "ready", version: "0.1.9" });
    assert.deepEqual(updateCheckStatus({ enabled: false, ready: "0.1.9" }), { status: "ready", version: "0.1.9" }, "받아 둔 것이 있는데 끔이라고 한다");
    assert.deepEqual(updateCheckStatus({ enabled: true, ready: null, downloaded: "0.2.0", failed: true }), { status: "staging", version: "0.2.0" });
    assert.deepEqual(updateCheckStatus({ enabled: false, failed: true }), { status: "disabled" });
    assert.deepEqual(updateCheckStatus({ enabled: true, failed: true }), { status: "error" });
    assert.deepEqual(updateCheckStatus({ enabled: true, failed: false }), { status: "latest" });
    assert.deepEqual(updateCheckStatus({}), { status: "disabled" });
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    assert.match(main, /updateCheckStatus\(\{ enabled: !!\(r && r\.enabled\), failed: !!\(r && r\.failed\), ready: updateReady, downloaded: updateDownloaded \}\)/, "확인 결과를 판정에 그대로 안 넘긴다");
  });

  t("CB10 트레이의 «이 컴퓨터 설정…» 알림 — 그 워크스페이스 화면이 다 실렸을 때만 보내고, 오래된 알림은 버린다", () => {
    const base = { pendingAt: 1000, now: 2000, loading: false, pageUrl: `${GWX}/ui/#/home`, gatewayOrigin: GWX, onAccountHome: false };
    assert.equal(openSettingsPlan(base), "send");
    assert.equal(openSettingsPlan({ ...base, now: 1000 + SETTINGS_WAIT_MS }), "send", "경계(정확히 기다린 시간)에서 버렸다");
    for (const [o, why] of [[{ loading: true }, "싣는 중"], [{ onAccountHome: true }, "계정 홈 — 설정 칸이 없다"], [{ gatewayOrigin: null }, "출처를 모른다"],
      [{ pageUrl: "https://evil.example/ui/" }, "다른 사이트"], [{ pageUrl: "http://acme.app.lvly.io/ui/" }, "스킴이 다르다"], [{ pageUrl: "not a url" }, "주소 아님"], [{ pageUrl: "" }, "빈 주소"]]) {
      assert.equal(openSettingsPlan({ ...base, ...o }), "wait", why);
    }
    for (const o of [{ now: 1000 + SETTINGS_WAIT_MS + 1 }, { pendingAt: NaN }, { pendingAt: null }, { pendingAt: undefined }, { now: undefined }, { now: 1000 + SETTINGS_WAIT_MS + 1, loading: true }]) {
      assert.equal(openSettingsPlan({ ...base, ...o }), "drop", JSON.stringify(o));
    }
  });

  t("CB11 ★ CLI 의 질문 — 네이티브 예/아니오(기본은 CLI 가 말한 쪽), 물을 수 없는 종류는 아니오 · 빈 글로 답해 CLI 가 매달리지 않는다", () => {
    const yes = cliPromptSpec({ kind: "confirm", label: "계속할까요?", default: true });
    assert.deepEqual(yes, { type: "question", buttons: ["예", "아니오"], defaultId: 0, cancelId: 1, noLink: true, message: "계속할까요?" });
    assert.equal(cliPromptSpec({ kind: "confirm", label: "x" }).defaultId, 1, "기본값을 안 준 질문에 «예» 가 기본이다");
    assert.equal(cliPromptSpec({ kind: "confirm", label: "x", default: false }).defaultId, 1);
    assert.equal(cliPromptSpec({}).message, "계속할까요?");
    assert.equal(cliPromptSpec({ label: "가".repeat(700) }).message.length, 600);
    assert.equal(promptFallback({ kind: "secret" }), "");
    for (const p of [{ kind: "confirm" }, { kind: "choice" }, {}, null]) assert.equal(promptFallback(p), false, JSON.stringify(p));
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    const au = main.slice(main.indexOf("async function askUser("), main.indexOf("async function confirmOnApp("));
    assert.match(au, /if \(p\.kind === "device-code"\) \{[\s\S]*?shell\.openExternal\([\s\S]*?return undefined;/, "통지형 질문(브라우저 열기)에 답한다");
    assert.match(au, /if \(p\.kind !== "confirm"\) return promptFallback\(p\);/, "물을 수 없는 질문에 답하지 않아 CLI 가 매달린다");
    assert.match(au, /promptsOpen\+\+;\s*\n\s*try \{ return await askNative\(cliPromptSpec\(p\)\); \} finally \{ promptsOpen--; scheduleAutoApply\(\); \}/, "질문이 떠 있는 동안 자동 업데이트를 막지 않는다");
    assert.match(au, /return r\.response === 0;/, "첫 단추가 아닌 답을 «예» 로 읽는다");
    assert.match(main, /onPrompt: \(p\) => askUser\(p\),/);
  });

  t("CB12 설정을 어디에 걸지 — 계정으로 연 워크스페이스는 계정 세션으로, 회사 서버 로그인은 그 토큰으로, 모르면 걸지 않는다", () => {
    const C = "https://app.lvly.io", ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const o = { account: true, selected: GWX, cloud: C, workspaceId: ID, gatewayUrl: "https://other.example", hasToken: true };
    assert.deepEqual(setupTargetOf(o), { mode: "account", gateway: GWX, workspaceId: ID }, "화면이 보는 워크스페이스가 아니라 이 PC 가 매인 곳에 건다");
    assert.deepEqual(setupTargetOf({ ...o, selected: C }), { error: "워크스페이스를 먼저 연 뒤에 설정하세요." }, "계정 홈에서 엉뚱한 곳에 건다");
    assert.deepEqual(setupTargetOf({ ...o, account: false }), { error: "다시 로그인한 뒤에 설정하세요." });
    assert.deepEqual(setupTargetOf({ ...o, workspaceId: null }), { error: "이 워크스페이스를 다시 연 뒤에 설정하세요." });
    assert.deepEqual(setupTargetOf({ ...o, selected: null, account: false }), { mode: "token", gateway: "https://other.example" });
    assert.deepEqual(setupTargetOf({ ...o, selected: null, hasToken: false }), { error: "먼저 로그인하세요." });
    assert.deepEqual(setupTargetOf({ ...o, selected: null, gatewayUrl: null }), { error: "먼저 로그인하세요." });
  });

  t("CB13 ★ 배선 — computer 채널은 **전부** onComputer(출처 먼저)로 등록하고, 날 등록 · 날 채널 글자는 없다", () => {
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    assert.match(main, /const onComputer = \(channel, fn\) => ipcMain\.handle\(channel, computerHandler\(fromWorkspace, fn\)\);/);
    //  CB17 — computer 채널의 출처는 «워크스페이스 화면» 판정(computerSenderOk)이다. 지금 보는 곳 · 계정 서버 주소를 그대로 넘긴다.
    const fw = main.slice(main.indexOf("const fromWorkspace = (e) => {"), main.indexOf("const onComputer ="));
    assert.ok(fw.length > 0, "fromWorkspace 가 onComputer 앞에 없다");
    assert.match(fw, /return computerSenderOk\(\{ sender, gateway: selectedGatewayUrl \|\| state\.gatewayUrl, cloud \}\);/, "출처 판정에 지금 보는 곳 · 계정 서버 주소를 넘기지 않는다");
    assert.match(fw, /const cloud = cloudOrNull\(\);/, "계정 서버 주소를 판정에 넣지 않는다");
    assert.match(main, /const cloudOrNull = \(\) => \{ try \{ return cloudUrl\(\); \} catch \{ return null; \} \};/, "계정 서버 주소를 읽는 자리가 바뀌었다");
    assert.match(main, /const fromGateway = \(e\) => \{ const o = webOrigin\(selectedGatewayUrl \|\| state\.gatewayUrl\); try \{ return !!o && new URL\(e\.senderFrame\?\.url \|\| e\.sender\.getURL\(\)\)\.origin === o; \} catch \{ return false; \} \};/, "출처 판정이 보낸 프레임 · 지금 화면의 출처를 안 본다");
    assert.ok(main.indexOf("const fromGateway =") < main.indexOf("const onComputer ="), "판정이 선언되기 전에 등록한다");
    const PUSH = ["COMPUTER_CHANGE", "COMPUTER_PROGRESS"];
    const invoke = Object.keys(IPC_WEB).filter((k) => k.startsWith("COMPUTER_") && !PUSH.includes(k));
    assert.equal(invoke.length, 17, `computer 호출 채널 수가 계약과 다르다: ${invoke}`);   // #6355 — AI_PC_LOGOUT
    for (const k of invoke) {
      assert.equal(main.split(`onComputer(IPC_WEB.${k},`).length - 1, 1, `${k} 가 onComputer 로 한 번 등록되지 않았다`);
      assert.ok(!new RegExp(`ipcMain\\.(handle|on|once|handleOnce)\\(IPC_WEB\\.${k}\\b`).test(main), `${k} 를 출처 확인 없이 등록했다`);
    }
    for (const k of PUSH) assert.ok(!new RegExp(`ipcMain\\.\\w+\\(IPC_WEB\\.${k}\\b`).test(main), `알림 채널 ${k} 에 처리기가 있다`);
    assert.ok(!/ipcMain\.\w+\(\s*["'`]lively-web:computer/.test(main), "computer 채널을 글자로 따로 등록했다");
  });

  t("CB14 ★ 배선 — 까는 동작(setupApply · kitUpdate)과 여는 동작(nodeStart)은 네이티브 확인 뒤에만, [취소] 는 계약대로 답한다", () => {
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    const handler = (k) => { const at = main.indexOf(`onComputer(IPC_WEB.${k},`); assert.ok(at > 0, k); return main.slice(at, main.indexOf("\n});", at) + 4); };
    const order = (src, a, b, why) => { const i = src.indexOf(a), j = src.indexOf(b); assert.ok(i >= 0 && j >= 0 && i < j, why); };
    const link = handler("COMPUTER_WORKSPACE");
    order(link, 'await ask("여기에도 연결"', 'await workspaceLogin(', "추가 연결 전 사람이 승인해야 한다");
    order(link, 'await ask("연결 해제"', 'return start("logout", {}, internal)', "이 연결을 해제하기 전에 확인해야 한다");
    order(link, 'await dialog.showOpenDialog(', 'start("remember-workspace"', "기억할 경로는 사람이 골라야 한다");
    const ns = handler("COMPUTER_NODE_START");
    order(ns, "if (!(await confirmOnApp(nodeStartConfirmSpec({ target: hostOf(presentGateway()), loginTo: cliLoginTo(plan) })))) return { ok: false };", 'const r = await start("node-start", {});', "노드를 확인 없이 켠다");
    //  (#6535) 켜기 전의 CLI 로그인도 확인 뒤다 — 로그인할 판이면 확인 창에 그 주소가 적힌다(cli-login.test.mjs H3 · F3).
    order(ns, "loginTo: cliLoginTo(plan)", "await syncCliLogin(plan, { consent: true })", "확인 전에 CLI 로그인을 바꾼다");
    //  켜기 · 끄기 뒤엔 그 상태가 될 때까지 다시 잰다 — 안 그러면 30초 폴링까지 화면이 옛 상태로 남는다(원준 2026-12-09)
    order(ns, 'const r = await start("node-start", {});', "if (r.ok) await settleNode(true);", "켠 뒤 다시 재지 않는다");
    order(handler("COMPUTER_NODE_STOP"), 'const r = await start("node-stop", {});', "if (r.ok) await settleNode(false);", "끈 뒤 다시 재지 않는다");
    const ku = handler("COMPUTER_KIT_UPDATE");
    order(ku, 'if (!(await confirmOnApp(kitUpdateConfirmSpec({ kitVersion: state.kitVersion, loginTo })))) return { ok: false, cancelled: true, text: "취소했습니다." };', 'await start("update", {})', "키트를 확인 없이 바꾼다(또는 [취소] 의 답이 계약과 다르다)");
    //  (#6535) 앱의 로그인으로 CLI 로그인을 맞추는 것도 확인 뒤다 — 새 워크스페이스에 로그인하는 일이 될 수 있다(cli-login.test.mjs H1).
    order(ku, "kitUpdateConfirmSpec({ kitVersion: state.kitVersion, loginTo })", "await syncCliLogin(plan, { consent: true })", "확인 전에 CLI 로그인을 바꾼다");
    assert.match(main, /onComputer\(IPC_WEB\.COMPUTER_SETUP_APPLY, \(arg\) => computerSetupApply\(arg\)\);/);
    const sa = main.slice(main.indexOf("async function computerSetupApply("), main.indexOf("async function computerRun("));
    order(sa, "const v = parseSetupTools(arg);", "if (running || computerBusy || signingIn) return fail(COMPUTER_BUSY);", "입력을 거르기 전에 다른 판단을 한다");
    order(sa, "const target = setupTargetOf({", "await confirmOnApp(setupConfirmSpec({ rows, target: hostOf(target.gateway) }))", "걸 곳을 정하기 전에 묻는다");
    order(sa, 'out = { ok: false, cancelled: true, error: "취소했습니다." };', "else out = await applySetup({ tools: v.tools, target, rows });", "설치를 확인 없이 한다(또는 [취소] 의 답이 계약과 다르다)");
    assert.match(sa, /return \{ \.\.\.out, state: computerState\(\) \};/, "답에 새 상태를 안 싣는다");
    //  그 동작들을 부르는 다른 길이 없다 — 설치는 확인 뒤 한 곳, 키트 업데이트는 다리 한 곳.
    //  #6015 — AI 로그인이 그 도구가 없을 때 도구만 깐다(computerAiLogin). 그 자리도 확인 뒤다(ai-login-local.test.mjs L21 이 순서를 동작으로 본다).
    //   #6220 — 그 두 걸음(확인 → 설치)은 aiToolSteps 한 곳이고, 가져오기의 Claude [연결](computerAiTool)도 그것을 쓴다(ai-login-local.test.mjs T3 · T4 · T8).
    //  #6015 — 새 PC 에서 앱이 먼저 권하는 «라이블리 도구 설치»(auto-tool.mjs). 그 자리도 네이티브 확인 뒤다(auto-tool.test.mjs B1 · B10 · B11 이 순서를 동작으로 보고, D2 가 묻는 창을 본다).
    assert.equal(main.split("applySetup(").length - 1, 4, "applySetup 을 확인 없이 부르는 자리가 있다(선언 + 설정 + AI 도구 설치의 공용 걸음(aiToolSteps) + 앱이 권한 도구 설치여야 한다)");
    const at = main.indexOf("const autoTool = createAutoTool({"); assert.ok(at > 0);
    const auto = main.slice(at, main.indexOf("\n});\n", at));
    order(auto, "confirm: () => dialog.showMessageBox(appWin, autoToolConfirmSpec(", "await applySetup(", "앱이 권한 설치가 확인 창 없이 깐다");
    assert.equal(main.split('start("update"').length - 1, 2, "키트 업데이트를 부르는 자리가 확인된 설치 복구와 다리 말고도 있다");
    const setup = main.slice(main.indexOf("async function applySetup("), main.indexOf("async function computerSetupApply("));
    assert.ok(setup.includes('await start("update", {}, { internal: true })'), "설치 복구는 확인을 받은 설정 안에서만 실행한다");
    //  추가 연결도 별도 네이티브 확인을 거친다. 노드 시작은 네 곳뿐이다 — 트레이(사람이 이 컴퓨터에서 직접 누른다) · 다리(확인 뒤) · 설치의 끝(설치 확인 창에 «웹에서 이 컴퓨터 쓰기 켜기» 로 적었다).
    //  자리마다 그 줄을 품은 최상위 구문(0열에서 시작하는 주석 아닌 줄)을 찾아 이름을 댄다.
    const lines = main.split("\n");
    const owner = (lineNo) => { for (let j = lineNo; j >= 0; j--) if (/^\S/.test(lines[j]) && !/^(\/\/|\/\*|\*)/.test(lines[j])) return lines[j]; return ""; };
    const where = lines.flatMap((ln, i) => (ln.includes('start("node-start"') ? [owner(i)] : [])).map((h) =>
      /^function onMenu\(/.test(h) ? "tray" : /^onComputer\(IPC_WEB\.COMPUTER_NODE_START,/.test(h) ? "bridge" : /^async function applySetup\(/.test(h) ? "setup" : /^onComputer\(IPC_WEB\.COMPUTER_WORKSPACE,/.test(h) ? "workspace" : h.slice(0, 60));
    assert.deepEqual(where.sort(), ["bridge", "setup", "tray", "workspace"], `노드를 켜는 자리가 넷(트레이 · 다리 · 설치의 끝 · 추가 연결)이 아니다: ${where}`);
    //  확인은 사람이 보고 있는 워크스페이스 창에 붙여서만 — 숨겼거나 내렸으면 묻지도 않고 거절한다(첫 단추만 «예»).
    const co = main.slice(main.indexOf("async function confirmOnApp("), main.indexOf("// ── 로그인(#5650"));
    assert.match(co, /if \(!appWinVisible\(\) \|\| appWin\.isMinimized\(\)\) return false;/, "아무도 안 보는 화면의 요청에 확인 창을 띄운다");
    assert.match(co, /dialog\.showMessageBox\(appWin, spec\)/); assert.match(co, /return r\.response === 0;/);
  });

  t("CB14b ★ 배선 — 격리 실행(#6707) 채널도 전부 onComputer(출처 먼저)로, 채널마다 정해진 동작 하나로만 등록한다", () => {
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8"), preload = readFileSync(fileURLToPath(new URL("../preload/web.cjs", import.meta.url)), "utf8");
    const at = main.indexOf("for (const [channel, name] of [[IPC_WEB.GUEST_STATE"), loop = main.slice(at, main.indexOf(";", at));
    assert.ok(at > 0 && /onComputer\(channel, async \(arg\) => \(guest \? guest\.bridge\[name\]\(arg\) : \{ available: false \}\)\)$/.test(loop), "출처를 보지 않고 등록한다");
    for (const [k, ch] of Object.entries(IPC_WEB).filter(([k]) => k.startsWith("GUEST_"))) {
      if (k !== "GUEST_CHANGE") assert.equal(loop.split(`IPC_WEB.${k},`).length - 1, 1, `${k} 가 한 번 등록되지 않았다`);
      assert.equal(main.split(`IPC_WEB.${k}`).length - 1, k === "GUEST_CHANGE" ? 2 : 1, `${k} 를 다른 자리에서도 쓴다`);
      assert.ok(!main.includes(ch), `${ch} 를 글자로 적었다`); assert.ok(preload.includes(`"${ch}"`), `${ch} 가 다리에 없다`);
    }
  });

  t("CB15 ★ 배선 — 상태 변화 · 진행 줄은 지금 화면(워크스페이스 창)의 출처로만 가고, 진행 줄은 전부 가림 규칙을 거친다", () => {
    const main = readFileSync(fileURLToPath(new URL("./main.mjs", import.meta.url)), "utf8");
    assert.match(main, /function publishState\(\) \{ renderTray\(\); pushWebUpdate\(\); pushComputerChange\(\); \}/);
    assert.match(main, /if \(key === computerSent\) return;[^\n]*\n\s*computerSent = key;\s*\n\s*sendWeb\(IPC_WEB\.COMPUTER_CHANGE, payload\);/, "상태 변화를 웹에 안 민다");
    assert.match(main, /const webProgress = \(p\) => \{ if \(p\) sendWeb\(IPC_WEB\.COMPUTER_PROGRESS, p\); \};/);
    assert.match(main, /const logLine = \(l\) => webProgress\(progressOfLog\(l\)\);/);
    //  두 채널 이름은 보내는 자리 하나 + «워크스페이스 화면에만» 거르는 목록(COMPUTER_PUSH) 하나에만 나온다.
    assert.match(main, /const COMPUTER_PUSH = new Set\(\[IPC_WEB\.COMPUTER_CHANGE, IPC_WEB\.COMPUTER_PROGRESS, IPC_WEB\.GUEST_CHANGE\]\);/);
    assert.equal(main.split("IPC_WEB.COMPUTER_PROGRESS").length - 1, 2, "진행 줄을 webProgress 말고도 보낸다");
    assert.equal(main.split("IPC_WEB.COMPUTER_CHANGE").length - 1, 2, "상태 변화를 pushComputerChange 말고도 보낸다");
    const sw = main.slice(main.indexOf("function sendWeb("), main.indexOf("const webUpdate ="));
    assert.match(sw, /const origin = webOrigin\(selectedGatewayUrl \|\| state\.gatewayUrl\);/, "지금 화면의 출처로 보내지 않는다");
    assert.match(sw, /if \(!u \|\| new URL\(u\)\.origin !== origin\) continue;/, "다른 사이트를 실은 창에도 보낸다");
    //  ★ 이 컴퓨터의 상태 · 진행은 계정 서버 화면(계정 홈)에 보내지 않는다 — 받는 쪽(computerSenderOk)과 같은 규칙.
    assert.match(sw, /if \(COMPUTER_PUSH\.has\(ch\) && !computerSenderOk\(\{ sender: u, gateway: selectedGatewayUrl \|\| state\.gatewayUrl, cloud: cloudOrNull\(\) \}\)\) continue;/, "계정 서버 화면에도 이 컴퓨터의 상태를 보낸다");
    assert.ok(sw.indexOf("COMPUTER_PUSH.has(ch)") < sw.indexOf("w.webContents.send(ch, payload)"), "거르기 전에 보낸다");
    //  진행 줄의 재료는 가림 규칙을 거친 것이거나, 메인이 지은 고정 글뿐이다.
    //  인자는 괄호 짝으로 자른다(한 줄에 끝나지 않거나 뒤에 다른 호출이 붙은 자리도 있다).
    const args = [];
    for (let i = main.indexOf("webProgress("); i >= 0; i = main.indexOf("webProgress(", i + 1)) {
      let d = 0, j = i + "webProgress".length;
      for (; j < main.length; j++) { if (main[j] === "(") d++; else if (main[j] === ")" && --d === 0) break; }
      args.push(main.slice(i + "webProgress(".length, j));
    }
    assert.ok(args.length >= 7, `webProgress 자리를 못 셌다(${args.length})`);
    for (const a of args) {
      //  #6015 — AI 로그인이 브라우저 로그인을 띄웠다는 알림도 메인이 지은 고정 글이다(CLI 가 찍은 글 · 주소를 싣지 않는다).
      assert.ok(/^progressOf(CliEvent|Row|Log|Error)\(/.test(a) || /^\{ step: "(bootstrap|cli)", text: (`\$\{label\}…`|why === "provisioning" \? "[^"]+" : "[^"]+") \}/.test(a)
        || a === '{ step: "ai-login", text: "브라우저에서 로그인을 기다리는 중입니다." }',
        `가림 규칙을 안 거친 진행 줄: webProgress(${a})`);
    }
    assert.match(main, /onEvent: \(e\) => \{ webProgress\(progressOfCliEvent\(e\)\);/, "CLI 이벤트가 웹으로 안 간다");
    assert.match(main, /onStderr: \(line\) => logLine\(\{ stream: "stderr", line \}\),/);
    assert.match(main, /return logTailOf\(tailText\(readFileSync\(p, "utf8"\)\)\.text\);/, "로그 꼬리를 가리지 않고 보낸다");
  });

  t("CB16 «연결됐나» 는 status 의 wired 가 참일 때만 — 아는 도구만, 모르면 전부 거짓", () => {
    assert.deepEqual(harnessWiredFrom({ harness: { claude: { wired: true }, codex: { wired: "yes" }, evil: { wired: true } } }),
      Object.fromEntries(HARNESS_ORDER.map((id) => [id, id === "claude"])));
    for (const r of [null, {}, { harness: null }, { harness: "x" }]) assert.deepEqual(harnessWiredFrom(r), Object.fromEntries(HARNESS_ORDER.map((id) => [id, false])));
  });

  t("CB18 ★ 앱 주소로 다른 계정이 들어올 때의 확인 창 — 기본은 [취소], 새 계정 이메일을 보이고, 지금 계정을 모르면 «다른 계정»", () => {
    const s = accountSwitchConfirmSpec({ current: "victim@x.com", next: "attacker@x.com" });
    assert.equal(s.type, "question"); assert.equal(s.buttons.length, 2); assert.equal(s.buttons[1], "취소");
    assert.equal(s.defaultId, 1, "엔터 한 번으로 계정이 바뀐다"); assert.equal(s.cancelId, 1);
    assert.match(s.message, /attacker@x\.com/, "바뀔 계정을 말하지 않는다"); assert.match(s.detail, /victim@x\.com/, "지금 계정을 말하지 않는다");
    const u = accountSwitchConfirmSpec({ current: null, next: "a@x.com" });
    assert.match(u.detail, /다른 계정/); assert.doesNotMatch(u.detail, /null|undefined/);
    assert.doesNotMatch(accountSwitchConfirmSpec({ current: "a@x.com", next: undefined }).message, /undefined/);
    assert.ok(accountSwitchConfirmSpec({ current: "a@x.com", next: "b".repeat(1000) }).message.length < 400, "새 계정 글을 자르지 않는다");
  });

  //  CB17 표 — 보낸 화면(sender) × 지금 보는 곳(gateway) × 계정 서버(cloud)
  //   1 워크스페이스 화면 · 경로가 달라도 같은 출처            → 참
  //   2 ★ 계정 홈을 보이는 중(gateway = 계정 서버) · 계정 서버 화면 → 거짓
  //   3 워크스페이스를 보는 중인데 계정 서버 화면이 보냄       → 거짓
  //   4 다른 사이트 · 포트만 다름 · 스킴만 다름                 → 거짓
  //   5 빈 값 · 깨진 주소 · http(s) 아님(file: · data:)        → 거짓
  //   6 계정 서버 주소를 모름(null · 깨짐) · 회사 서버 직접 로그인 → 같은 출처면 참
  t("CB17 ★ computer 다리는 워크스페이스 화면만 — 계정 서버 화면(계정 홈)은 지금 보는 곳이어도 거절한다", () => {
    const WS = "https://acme.app.lvly.io", CLOUD = "https://app.lvly.io";
    assert.equal(computerSenderOk({ sender: WS + "/ui/#/me", gateway: WS + "/", cloud: CLOUD }), true, "1 워크스페이스 화면");
    assert.equal(computerSenderOk({ sender: CLOUD + "/home", gateway: CLOUD, cloud: CLOUD }), false, "2 ★ 계정 홈의 계정 서버 페이지가 이 컴퓨터를 다룬다");
    assert.equal(computerSenderOk({ sender: CLOUD + "/home", gateway: WS, cloud: CLOUD }), false, "3 계정 서버 화면");
    for (const sender of ["https://evil.example/ui/", "https://acme.app.lvly.io:8443/ui/", "http://acme.app.lvly.io/ui/"])
      assert.equal(computerSenderOk({ sender, gateway: WS, cloud: CLOUD }), false, `4 ${sender}`);
    for (const [sender, gateway] of [["", WS], [WS, ""], [WS, null], ["::", WS], [WS, "::"], ["file:///x/index.html", "file:///x/"], ["data:text/html,x", "data:text/html,x"]])
      assert.equal(computerSenderOk({ sender, gateway, cloud: CLOUD }), false, `5 ${sender} · ${gateway}`);
    assert.equal(computerSenderOk(), false, "5 인자 없음");
    for (const cloud of [null, undefined, "", "::"]) assert.equal(computerSenderOk({ sender: "https://lively.corp.example/ui/", gateway: "https://lively.corp.example", cloud }), true, `6 계정 서버 모름: ${cloud}`);
    assert.equal(computerSenderOk({ sender: "http://127.0.0.1:18086/ui/", gateway: "http://127.0.0.1:18086", cloud: "http://127.0.0.1:9599" }), true, "6 개발 — 같은 호스트의 다른 포트");
  });
}

// ── DLG. 디바이스 로그인의 계정 갈래 (#5965 · device-login.mjs) ─────────────────────────────
await ta("DLG1 ★ 계정 로그인 청하기 — purpose 를 준 그대로 싣고, 안 주면 그 칸 자체가 없다(회사 서버는 그 값을 모른다)", async () => {
  const sent = [];
  const fetchImpl = async (_u, o) => { sent.push(JSON.parse(o.body)); return jres(200, { device_code: "d", user_code: "ABCD-EFGH", verification_uri: "https://g/activate", interval: 5, expires_in: 900 }); };
  assert.equal(DESKTOP_ACCOUNT_PURPOSE, "desktop_account");
  await deviceStart({ base: "https://g", label: "x", purpose: DESKTOP_ACCOUNT_PURPOSE, fetchImpl, randomBytes, createHash });
  for (const purpose of [undefined, "", null]) await deviceStart({ base: "https://g", label: "x", purpose, fetchImpl, randomBytes, createHash });
  await deviceStart({ base: "https://g", label: "x", fetchImpl, randomBytes, createHash });
  assert.deepEqual(Object.keys(sent[0]).sort(), ["code_challenge", "label", "purpose"]);
  assert.equal(sent[0].purpose, "desktop_account");
  for (const b of sent.slice(1)) assert.ok(!("purpose" in b), `청하지 않은 계정 로그인을 실었다: ${JSON.stringify(b)}`);
});

await ta("DLG2 ★ 승인 답이 계정 세션이면 그것만 돌려준다 — 토큰과 섞지 않는다, 빈 값 · 글 아님 · 200 이 아닌 답의 세션은 받지 않는다", async () => {
  const seq = (list) => { let i = 0; return async () => { const x = list[Math.min(i++, list.length - 1)]; if (x instanceof Error) throw x; return jres(x[0], x[1]); }; };
  const base = { base: "https://g", start: { device_code: "d", interval: 2, expires_in: 900 }, verifier: "v", sleep: async () => {} };
  assert.deepEqual(await devicePoll({ ...base, fetchImpl: seq([[202, {}], [200, { account_session: "SES-1", token: "T", gateway_url: "https://ws" }]]) }), { ok: true, accountSession: "SES-1" });
  assert.deepEqual(await devicePoll({ ...base, fetchImpl: seq([[200, { account_session: "", token: "T" }]]) }), { ok: true, token: "T", gateway: null, workspace: null }, "빈 세션을 계정 세션으로 받았다");
  assert.deepEqual(await devicePoll({ ...base, fetchImpl: seq([[200, { account_session: 42, token: "T" }]]) }), { ok: true, token: "T", gateway: null, workspace: null }, "글이 아닌 세션을 받았다");
  const early = await devicePoll({ ...base, fetchImpl: seq([[202, { account_session: "SES-EARLY" }], [403, {}]]) });
  assert.equal(early.ok, false); assert.ok(!JSON.stringify(early).includes("SES-EARLY"), "승인 전 답(202)에 실린 세션을 받았다");
});

console.log(`\n${pass} passed`);
