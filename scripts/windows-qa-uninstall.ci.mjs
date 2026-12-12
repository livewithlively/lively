#!/usr/bin/env node
// 시험용 앱(Lively QA) 삭제 = 그 앱이 쓴 로그인만 지운다 — 진짜 QA 설치기로 설치 · 업데이트 · 삭제를 돌려 본다 (#6074).
//  desktop/installer/uninstall-logout.qa.nsh → uninstall-logout.nsh 의 시험용 갈래.
//
// 시험용 앱은 두 자리 중 하나를 쓴다(desktop/main/channel.mjs homeBoundElsewhere · channelHomeEnv):
//   · 운영 라이블리에 묶인 계정 → 따로 둔 홈 %USERPROFILE%\.lively-qa-home\.lively
//   · 그 밖(깨끗한 계정 · 이미 QA 에 묶인 계정) → 운영 앱과 같은 진짜 홈 %USERPROFILE%\.lively
// 삭제기는 따로 둔 홈은 늘, 진짜 홈은 그 gateway-url 이 QA 서버(그 서버 · 그 아래 워크스페이스)일 때만 로그아웃한다.
//  운영에 묶인 진짜 홈 · 운영 앱의 쿠키는 늘 남긴다.
//
// 왜 진짜로 도나: 진짜 홈 판정(gateway-url 의 호스트)과 CLI 에 주는 홈(LIVELY_HOME)은 NSIS 가 한다 — 맥의 단위 시험
//  (desktop/main/channel.test.mjs Q2)은 글자만 본다. 업데이트 때 건너뛰는지, 이름만 닮은 서버를 거르는지는 진짜로 돌려야 드러난다.
//
// ⚠ 이 PC 의 %APPDATA%·%USERPROFILE%\.lively·HKCU 설치 등록을 실제로 쓰고 지운다 — 버려지는 CI 러너에서만 돈다
//  (scripts/windows-uninstall-logout.ci.mjs 와 같은 네 조건). 개발자 PC 에서 돌리면 그 PC 의 라이블리 로그인이 지워진다.
//
// 사용: node scripts/windows-qa-uninstall.ci.mjs [설치기 경로]   (기본: desktop/release-qa/Lively-QA-Setup.exe)
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { STALE_QUERY_PS, parseStaleQuery, uninstallerPath } from "../desktop/main/win-stale-install.mjs";

const allowed = process.platform === "win32"
  && process.env.GITHUB_ACTIONS === "true"
  && process.env.RUNNER_OS === "Windows"
  && process.env.LIVELY_HOST_EFFECTS === "allow";
if (!allowed) {
  console.error("이 시험은 LIVELY_HOST_EFFECTS=allow 인 버려지는 GitHub windows 러너에서만 돕니다.");
  process.exit(2);
}

//  시험용 번들의 이름 · 홈 · 서버는 빌드 설정(채널 칸)에서 읽는다 — 이 파일에 옮겨 적지 않는다.
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const cfg = createRequire(import.meta.url)("../desktop/electron-builder.qa.cjs");
const CH = cfg.extraMetadata.lively;
const QA_HOST = new URL(CH.cloudUrl).hostname;
const PRODUCT = cfg.productName;
const UNINSTALLER = `Uninstall ${PRODUCT}.exe`;   // app-builder-lib common.nsh UNINSTALL_FILENAME
const installer = process.argv[2] ? resolve(process.argv[2])
  : join(ROOT, "desktop", cfg.directories.output, String(cfg.nsis.artifactName).replace("${ext}", "exe"));
if (!existsSync(installer)) { console.error(`QA 설치기를 찾지 못했습니다: ${installer}`); process.exit(1); }
console.log(`QA 설치기: ${installer} · 서버 ${QA_HOST} · 따로 둔 홈 ${CH.home}`);

const HOME = process.env.USERPROFILE;
const APPDATA = process.env.APPDATA;
const QA_DATA = join(APPDATA, cfg.extraMetadata.name);   // 시험용 앱의 데이터 폴더(lively-desktop-qa)
const PROD_DATA = join(APPDATA, "lively-desktop");        // 운영 앱의 데이터 폴더 — QA 삭제가 건드리면 안 된다
const QA_HOME = join(HOME, CH.home);
const lv = (home) => join(home, ".lively");
const cookiesOf = (dir) => [join(dir, "Network", "Cookies"), join(dir, "Network", "Cookies-journal")];

let fail = 0;
const chk = (ok, label, detail = "") => { console.log(`[${ok ? "PASS" : "FAIL"}] ${label}${detail ? "  — " + detail : ""}`); if (!ok) fail++; };
const has = (p) => existsSync(p);

function run(file, args, { env, timeoutMs = 180_000 } = {}) {
  const r = spawnSync(file, args, { env: env || process.env, stdio: "inherit", timeout: timeoutMs, windowsHide: true });
  return { status: r.status, error: r.error ? String(r.error.message || r.error) : "" };
}

/** HKCU 에 등록된 시험용 앱 — 없으면 null. 운영 앱(Uninstall Lively.exe)은 집지 않는다. */
function installed() {
  const r = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", STALE_QUERY_PS], { encoding: "utf8" });
  const e = parseStaleQuery(r.stdout).find((x) => (x.hive === "HKEY_CURRENT_USER" || /^HKCU/i.test(x.hive)) && x.uninstall
    && uninstallerPath(x.uninstall).replace(/^.*[\\/]/, "").toLowerCase() === UNINSTALLER.toLowerCase());
  if (!e) return null;
  const uninst = uninstallerPath(e.uninstall);
  const dir = e.location || uninst.replace(/\\[^\\]+$/, "");
  return { uninst, dir, exe: join(dir, `${PRODUCT}.exe`) };
}

function install(label) {
  const r = run(installer, ["/S"]);
  const it = installed();
  chk(r.status === 0 && !!it && has(it.exe), `${label}: 설치`, `exit=${r.status} ${r.error} · ${it ? it.exe : "등록 없음"}`);
  return it;
}
/** 삭제기를 제자리에서(_?=) 돌린다 — 그래야 끝날 때까지 기다린다. */
const uninstall = (it, env) => run(it.uninst, ["/S", `_?=${it.dir}`], { env });

/** 한 홈의 .lively — 가짜 CLI 는 부른 인자와 그때의 LIVELY_HOME 을 적고, 진짜 CLI 처럼 토큰을 지운다. */
function seed(home, { gateway = null, token = true, cli = true } = {}) {
  const L = lv(home);
  rmSync(L, { recursive: true, force: true });
  mkdirSync(join(L, "bin"), { recursive: true });
  if (cli) {
    writeFileSync(join(L, "bin", "lively.cmd"), [
      "@echo off",
      '>>"%~dp0calls.log" echo %* LH=%LIVELY_HOME%',
      'if exist "%~dp0..\\token" del /q "%~dp0..\\token"',
    ].join("\r\n") + "\r\n");
  }
  if (token) writeFileSync(join(L, "token"), "ci-placeholder-not-a-secret\n");
  if (gateway !== null) writeFileSync(join(L, "gateway-url"), gateway);
  writeFileSync(join(L, "desktop-last-workspace.json"), JSON.stringify({ id: "ws-ci" }));
}
const unseed = (home) => rmSync(lv(home), { recursive: true, force: true });
function seedCookies() {
  for (const dir of [QA_DATA, PROD_DATA]) {
    mkdirSync(join(dir, "Network"), { recursive: true });
    for (const f of cookiesOf(dir)) writeFileSync(f, "ci-cookie");
  }
}
const calls = (home) => {
  const p = join(lv(home), "bin", "calls.log");
  return has(p) ? readFileSync(p, "utf8").split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
};
const loggedOut = (label, home, lh) => {
  //  LIVELY_HOME 은 삭제기가 $PROFILE 로 짓는다 — 대소문자만 다를 수 있어 낮춰 견준다.
  const got = calls(home).map((c) => c.toLowerCase());
  chk(JSON.stringify(got) === JSON.stringify([`logout lh=${lh}`.toLowerCase()]), `${label}: CLI 를 logout 으로 한 번 부름(LIVELY_HOME=${lh || "없음"})`, `calls=${JSON.stringify(calls(home))}`);
  chk(!has(join(lv(home), "token")), `${label}: 토큰 없음`);
  chk(!has(join(lv(home), "desktop-last-workspace.json")), `${label}: 지난 워크스페이스 기록 없음`);
};
const untouched = (label, home) => {
  chk(calls(home).length === 0, `${label}: CLI 를 부르지 않음`, `calls=${JSON.stringify(calls(home))}`);
  chk(has(join(lv(home), "token")), `${label}: 토큰 그대로`);
  chk(has(join(lv(home), "desktop-last-workspace.json")), `${label}: 지난 워크스페이스 기록 그대로`);
};
const prodCookiesKept = (label) => chk(cookiesOf(PROD_DATA).every(has), `${label}: 운영 앱 쿠키 그대로`);

// 처음 상태 — 러너에 남은 것이 없어야 시험이 무엇을 봤는지 말할 수 있다.
if (installed()) { console.error("러너에 이미 시험용 앱이 설치돼 있습니다 — 깨끗한 러너가 아닙니다."); process.exit(1); }

// Q1 업데이트(덮어 설치) — 옛 설치본의 삭제기가 --updated 로 돈다. 어느 자리의 로그인도 지키고 CLI 를 부르지 않는다.
let it = install("Q1");
seed(HOME, { gateway: `https://acme.${QA_HOST}` });
seed(QA_HOME);
seedCookies();
{
  const r = run(installer, ["/S"]);
  chk(r.status === 0 && !!installed(), "Q1: 덮어 설치(업데이트)", `exit=${r.status}`);
  untouched("Q1 업데이트 · 진짜 홈", HOME);
  untouched("Q1 업데이트 · 따로 둔 홈", QA_HOME);
  chk(cookiesOf(QA_DATA).every(has), "Q1: 시험용 앱 쿠키 그대로");
}

// Q2 깨끗한 계정에서 쓴 시험용 앱 — 진짜 홈이 QA 워크스페이스에 묶여 있다. 진짜 홈을 홈 돌리기 없이 로그아웃한다.
it = installed();
seed(HOME, { gateway: `https://acme.${QA_HOST}\n` });
unseed(QA_HOME);
seedCookies();
{
  const r = uninstall(it);
  chk(r.status === 0 && !installed(), "Q2: 삭제기 종료(앱은 지워짐)", `exit=${r.status} ${r.error}`);
  loggedOut("Q2 진짜 홈", HOME, "");
  chk(has(join(lv(HOME), "gateway-url")), "Q2: gateway-url 은 남음(앱 [로그아웃]과 같다)");
  chk(!cookiesOf(QA_DATA).some(has), "Q2: 시험용 앱 쿠키 없음");
  prodCookiesKept("Q2");
}

// Q3 운영에 묶인 계정에서 쓴 시험용 앱 — 따로 둔 홈만 로그아웃하고(CLI 에도 그 홈), 운영 로그인은 그대로.
it = install("Q3");
seed(HOME, { gateway: "https://lively-46e3.app.lvly.io" });
seed(QA_HOME);
seedCookies();
{
  const r = uninstall(it);
  chk(r.status === 0 && !installed(), "Q3: 삭제기 종료(앱은 지워짐)", `exit=${r.status} ${r.error}`);
  loggedOut("Q3 따로 둔 홈", QA_HOME, QA_HOME);
  untouched("Q3 운영 진짜 홈", HOME);
  prodCookiesKept("Q3");
}

// Q4 이름만 닮은 서버 · 주소 없는 토큰 — 진짜 홈은 QA 의 것이 아니다. 건드리지 않는다.
for (const [label, gateway] of [
  ["Q4a 뒤에 다른 도메인이 붙은 주소", `https://${QA_HOST}.example.com`],
  ["Q4b 앞이 붙어 이름만 닮은 호스트", `https://evil${QA_HOST}`],
  ["Q4c 경로에만 QA 호스트", `https://lively-46e3.app.lvly.io/x.${QA_HOST}`],
  ["Q4d 주소 없이 토큰만", null],
]) {
  it = install(label);
  seed(HOME, { gateway });
  unseed(QA_HOME);
  const r = uninstall(it);
  chk(r.status === 0 && !installed(), `${label}: 삭제기 종료`, `exit=${r.status} ${r.error}`);
  untouched(label, HOME);
}

// Q5 계정 서버 자신 · 대문자 · 끝 슬래시 · CRLF — 그래도 QA 서버다.
it = install("Q5");
seed(HOME, { gateway: `HTTPS://${QA_HOST.toUpperCase()}/\r\n` });
unseed(QA_HOME);
{
  const r = uninstall(it);
  chk(r.status === 0 && !installed(), "Q5: 삭제기 종료", `exit=${r.status} ${r.error}`);
  loggedOut("Q5 진짜 홈(계정 서버 · 대문자)", HOME, "");
}

// Q6 LIVELY_HOME 이 지정된 삭제(시험 · 샌드박스) — 그 홈 하나만. 진짜 홈(QA 에 묶였어도) · 따로 둔 홈은 그대로.
it = install("Q6");
seed(HOME, { gateway: `https://acme.${QA_HOST}` });
seed(QA_HOME);
const ALT = mkdtempSync(join(tmpdir(), "lv-qa-home-"));
seed(ALT);
{
  const r = uninstall(it, { ...process.env, LIVELY_HOME: ALT });
  chk(r.status === 0 && !installed(), "Q6: 삭제기 종료", `exit=${r.status} ${r.error}`);
  loggedOut("Q6 LIVELY_HOME", ALT, ALT);
  untouched("Q6 진짜 홈", HOME);
  untouched("Q6 따로 둔 홈", QA_HOME);
}

console.log(fail ? `\n실패 ${fail}건` : "\n전부 통과");
process.exit(fail ? 1 : 0);
