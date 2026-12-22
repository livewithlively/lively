#!/usr/bin/env node
// 앱 삭제 = 로그아웃 — 진짜 설치기로 설치·업데이트·삭제를 돌려 본다 (#6004, desktop/installer/uninstall-logout.nsh).
//
// 왜 진짜로 도나: 삭제기 안의 일은 NSIS 가 한다 — 맥의 단위 시험은 글자만 볼 뿐, «업데이트 때는 건너뛴다»·
//  «CLI 가 멈춰도 끝난다»·«쿠키가 그 폴더에 있다» 는 진짜 Windows 에서 진짜 설치기를 돌려야만 드러난다.
//
// ⚠ 이 PC 의 %APPDATA%·%USERPROFILE%\.lively·HKCU 설치 등록을 실제로 쓰고 지운다 — 버려지는 CI 러너에서만 돈다
//  (scripts/windows-host-effects.ci.mjs 와 같은 네 조건). 개발자 PC 에서 돌리면 그 PC 의 라이블리 로그인이 지워진다.
//
// 사용: node scripts/windows-uninstall-logout.ci.mjs [설치기 경로]   (기본: desktop/release/Lively-Setup-*.exe)
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { STALE_QUERY_PS, parseStaleQuery, uninstallerPath, KEEP_LOGIN_ARG } from "../desktop/main/win-stale-install.mjs";

const allowed = process.platform === "win32"
  && process.env.GITHUB_ACTIONS === "true"
  && process.env.RUNNER_OS === "Windows"
  && process.env.LIVELY_HOST_EFFECTS === "allow";
if (!allowed) {
  console.error("이 시험은 LIVELY_HOST_EFFECTS=allow 인 버려지는 GitHub windows 러너에서만 돕니다.");
  process.exit(2);
}

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const installer = process.argv[2] ? resolve(process.argv[2]) : (() => {
  const dir = join(ROOT, "desktop", "release");
  const f = existsSync(dir) ? readdirSync(dir).find((n) => /^Lively-Setup-.*\.exe$/i.test(n)) : null;
  return f ? join(dir, f) : "";
})();
if (!installer || !existsSync(installer)) { console.error(`설치기를 찾지 못했습니다: ${installer || "(desktop/release 비어 있음)"}`); process.exit(1); }
console.log(`설치기: ${installer}`);

const HOME = process.env.USERPROFILE;
const APPDATA = process.env.APPDATA;
const APP_DATA_DIR = join(APPDATA, "lively-desktop");          // Electron 앱 이름 = desktop/package.json name
const COOKIES = join(APP_DATA_DIR, "Network", "Cookies");
const COOKIES_J = join(APP_DATA_DIR, "Network", "Cookies-journal");
const VAULT = join(APP_DATA_DIR, "vault-local.json");           // 이 컴퓨터에만 둔 개인 로그인 — 지우면 안 된다
const lv = (home) => join(home, ".lively");

let fail = 0;
const chk = (ok, label, detail = "") => { console.log(`[${ok ? "PASS" : "FAIL"}] ${label}${detail ? "  — " + detail : ""}`); if (!ok) fail++; };

function run(file, args, { env, timeoutMs = 180_000 } = {}) {
  const t0 = Date.now();
  const r = spawnSync(file, args, { env: env || process.env, stdio: "inherit", timeout: timeoutMs, windowsHide: true });
  return { status: r.status, error: r.error ? String(r.error.message || r.error) : "", ms: Date.now() - t0 };
}

/** HKCU 에 등록된 우리 설치본 — 없으면 null. */
function installed() {
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", STALE_QUERY_PS], { encoding: "utf8" });
  const rows = parseStaleQuery(r.stdout).filter((e) => e.hive === "HKEY_CURRENT_USER" || /^HKCU/i.test(e.hive));
  const e = rows.find((x) => x.uninstall);
  if (!e) return null;
  const uninst = uninstallerPath(e.uninstall);
  const dir = e.location || uninst.replace(/\\[^\\]+$/, "");
  return { uninst, dir, exe: join(dir, "Lively.exe") };
}

function install(label) {
  const r = run(installer, ["/S"]);
  const it = installed();
  chk(r.status === 0 && !!it && existsSync(it.exe), `${label}: 설치`, `exit=${r.status} ${r.error} · ${it ? it.exe : "등록 없음"}`);
  return it;
}

/** 삭제기를 제자리에서(_?=) 돌린다 — 그래야 끝날 때까지 기다린다(자기를 임시 폴더로 복사해 다시 띄우지 않게). */
function uninstall(it, extra = [], env) {
  return run(it.uninst, ["/S", ...extra, `_?=${it.dir}`], { env });
}

/** 컴퓨터를 켤 때 앱을 켜는 등록 — 앱이 AppUserModelID 를 이름으로 적는다(desktop/package.json build.appId). */
const RUN_KEYS = ["HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run"], RUN_NAME = "io.lvly.desktop";
const autorun = () => RUN_KEYS.filter((k) => spawnSync("reg", ["query", k, "/v", RUN_NAME]).status === 0).length;

/** 가짜 CLI — 부른 인자를 적는다. mode=record 는 진짜 CLI 처럼 토큰을 지우고, hang 은 멈춘다. */
function seed(home, { cli = "record", token = true } = {}) {
  const L = lv(home);
  mkdirSync(join(L, "bin"), { recursive: true });
  rmSync(join(L, "bin", "calls.log"), { force: true });
  if (cli) {
    const body = cli === "hang"
      ? ['@echo off', '>>"%~dp0calls.log" echo %*', 'ping -n 300 127.0.0.1 >nul']
      : ['@echo off', '>>"%~dp0calls.log" echo %*', 'if exist "%~dp0..\\token" del /q "%~dp0..\\token"'];
    writeFileSync(join(L, "bin", "lively.cmd"), body.join("\r\n") + "\r\n");
  } else {
    rmSync(join(L, "bin", "lively.cmd"), { force: true });
  }
  if (token) writeFileSync(join(L, "token"), "ci-placeholder-not-a-secret\n"); else rmSync(join(L, "token"), { force: true });
  writeFileSync(join(L, "gateway-url"), "https://example.invalid\n");
  writeFileSync(join(L, "desktop-last-workspace.json"), JSON.stringify({ id: "ws-ci", gateway: "https://example.invalid" }));
  mkdirSync(join(APP_DATA_DIR, "Network"), { recursive: true });
  writeFileSync(COOKIES, "ci-cookie-db");
  writeFileSync(COOKIES_J, "ci-cookie-journal");
  writeFileSync(VAULT, "{}");
  for (const k of RUN_KEYS) spawnSync("reg", ["add", k, "/v", RUN_NAME, "/t", "REG_SZ", "/d", "ci", "/f"]);
  chk(autorun() === 2, "준비: 자동 시작 등록 두 자리");
  //  격리 실행(#6707)의 파일 — 깊은 폴더 하나와 디스크 하나.
  mkdirSync(join(L, "guest", "files", "ci", "qemu"), { recursive: true }); mkdirSync(join(L, "guest", "data"), { recursive: true });
  writeFileSync(join(L, "guest", "files", "ci", "qemu", "a.dll"), "x"); writeFileSync(join(L, "guest", "data", "ci.qcow2"), "x");
}

const calls = (home) => {
  const p = join(lv(home), "bin", "calls.log");
  return existsSync(p) ? readFileSync(p, "utf8").split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
};
const has = (p) => existsSync(p);
function untouched(label, home) {
  const L = lv(home);
  chk(calls(home).length === 0, `${label}: CLI 를 부르지 않음`, `calls=${JSON.stringify(calls(home))}`);
  chk(has(join(L, "token")), `${label}: 토큰 그대로`);
  chk(has(COOKIES) && has(COOKIES_J), `${label}: 앱 로그인 쿠키 그대로`);
  chk(has(join(L, "desktop-last-workspace.json")), `${label}: 지난 워크스페이스 기록 그대로`);
  chk(has(join(L, "guest", "data", "ci.qcow2")), `${label}: 격리 실행의 디스크 그대로`);
  chk(autorun() === 2, `${label}: 자동 시작 등록 그대로`);
}

// 처음 상태 — 러너에 남은 것이 없어야 시험이 무엇을 봤는지 말할 수 있다.
if (installed()) { console.error("러너에 이미 라이블리가 설치돼 있습니다 — 깨끗한 러너가 아닙니다."); process.exit(1); }

// U2 업데이트 — 같은 설치기를 덮어 실행하면 옛 설치본의 삭제기가 --updated 로 돈다. 로그인은 지켜야 한다.
let it = install("U2");
seed(HOME);
{
  const r = run(installer, ["/S"]);
  chk(r.status === 0 && !!installed(), "U2: 덮어 설치(업데이트)", `exit=${r.status}`);
  untouched("U2 업데이트", HOME);
}

// U1 진짜 삭제 — CLI 로그아웃 1번, 로그인 흔적은 사라지고, 로그아웃이 지우지 않는 것은 남는다.
it = installed();
{
  const r = uninstall(it);
  const L = lv(HOME);
  chk(r.status === 0, "U1: 삭제기 종료", `exit=${r.status} ${r.error}`);
  chk(JSON.stringify(calls(HOME)) === JSON.stringify(["logout"]), "U1: CLI 를 logout 으로 한 번 부름", `calls=${JSON.stringify(calls(HOME))}`);
  chk(!has(join(L, "token")), "U1: 토큰 없음");
  chk(!has(COOKIES) && !has(COOKIES_J), "U1: 앱 로그인 쿠키 없음");
  chk(!has(join(L, "desktop-last-workspace.json")), "U1: 지난 워크스페이스 기록 없음");
  chk(!has(join(L, "guest")), "U1: 격리 실행의 파일과 디스크 없음");
  chk(autorun() === 0, "U1: 자동 시작 등록 없음", `남은 자리 ${autorun()}`);
  chk(has(join(L, "bin", "lively.cmd")), "U1: .lively 의 나머지는 남음");
  chk(has(VAULT), "U1: 이 컴퓨터의 개인 로그인(vault-local.json)은 남음");
  chk(has(join(L, "gateway-url")), "U1: gateway-url 은 남음(앱 [로그아웃]과 같다)");
  chk(!installed() && !has(it.exe), "U1: 앱 제거됨");
}

// U3 CLI 없이 토큰만 — 삭제기가 직접 지운다.
it = install("U3");
seed(HOME, { cli: null });
{
  const r = uninstall(it);
  chk(r.status === 0, "U3: 삭제기 종료", `exit=${r.status}`);
  chk(!has(join(lv(HOME), "token")), "U3: CLI 없어도 토큰 없음");
  chk(!has(COOKIES), "U3: 앱 로그인 쿠키 없음");
}

// U6 CLI 는 있는데 토큰이 없다(이미 로그아웃) — CLI 를 부를 까닭이 없다.
it = install("U6");
seed(HOME, { token: false });
{
  const r = uninstall(it);
  chk(r.status === 0, "U6: 삭제기 종료", `exit=${r.status}`);
  chk(calls(HOME).length === 0, "U6: 토큰이 없으면 CLI 를 부르지 않음", `calls=${JSON.stringify(calls(HOME))}`);
}

// U4 옛 설치본 정리 — 지금 쓰는 앱이 따로 있다(--keep-login). 로그인은 지켜야 한다.
it = install("U4");
seed(HOME);
{
  const r = uninstall(it, [KEEP_LOGIN_ARG]);
  chk(r.status === 0 && !installed(), "U4: 삭제기 종료(앱은 지워짐)", `exit=${r.status}`);
  untouched("U4 옛 설치본 정리", HOME);
}

// U7 LIVELY_HOME — 앱과 같은 자리를 본다. 홈의 .lively 는 건드리지 않는다.
it = install("U7");
seed(HOME, { cli: null });
const ALT = mkdtempSync(join(tmpdir(), "lv-home-"));
seed(ALT);
{
  const r = uninstall(it, [], { ...process.env, LIVELY_HOME: ALT });
  chk(r.status === 0, "U7: 삭제기 종료", `exit=${r.status}`);
  chk(JSON.stringify(calls(ALT)) === JSON.stringify(["logout"]), "U7: LIVELY_HOME 의 CLI 를 부름", `calls=${JSON.stringify(calls(ALT))}`);
  chk(!has(join(lv(ALT), "token")), "U7: LIVELY_HOME 의 토큰 없음");
  chk(has(join(lv(HOME), "token")), "U7: 홈의 토큰은 그대로");
}

// U5 CLI 가 멈춤 — 삭제는 제한 시간(60초) 안에 끝나고, 토큰은 삭제기가 지운다. 마지막에 둔다(멈춘 가짜 CLI 가 파일을 잡고 있을 수 있다).
it = install("U5");
seed(HOME, { cli: "hang" });
{
  const r = uninstall(it, [], undefined);
  chk(r.status === 0, "U5: 삭제기 종료", `exit=${r.status} ${r.error}`);
  chk(calls(HOME).length === 1, "U5: CLI 를 불렀다", `calls=${JSON.stringify(calls(HOME))}`);
  chk(r.ms < 100_000, "U5: 멈춘 CLI 를 오래 기다리지 않음", `${Math.round(r.ms / 1000)}초`);
  chk(!has(join(lv(HOME), "token")), "U5: 그래도 토큰 없음");
}

console.log(fail ? `\n실패 ${fail}건` : "\n전부 통과");
process.exit(fail ? 1 : 0);
