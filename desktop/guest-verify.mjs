// 묶인 앱 안의 격리 실행기(#6707)를 확인한다.   node guest-verify.mjs <묶인 폴더: release | release-qa> [--signed]
//  실행기가 들어 있나 · 앱 안의 그 파일이 정말 돌고 답하나 · 맥은 가상화 권한이 실행기에만 있나 · --signed 면 우리 서명인가(윈도우 서명은 win-signing.mjs 가 본다).
//  윈도우는 앱에 넣은 가상 머신 프로그램(LivelySandbox.exe)이 고객이 받는 DLL 과 함께 정말 돌고, 라이선스가 함께 있나.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { unpackQemu } from "./guest-qemu.mjs";

const [dir, ...flags] = process.argv.slice(2), signed = flags.includes("--signed"), fail = (m) => { console.error(`::error::${m}`); process.exit(1); };
const mac = process.platform === "darwin";
const app = mac ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).flatMap((d) => readdirSync(join(dir, d.name)).filter((f) => f.endsWith(".app")).map((f) => join(dir, d.name, f)))[0] : join(dir, "win-unpacked");
if (!app || !existsSync(app)) fail(`묶인 앱을 찾지 못했다: ${dir}`);
const runner = mac ? join(app, "Contents/Resources/guest/lively-guest-mac") : join(app, "resources/guest/lively-guest-win.exe");
if (!existsSync(runner)) fail(`앱에 격리 실행기가 없다: ${runner}`);
if (mac) {
  const rights = (f) => String(spawnSync("codesign", ["-d", "--entitlements", "-", "--xml", f], { encoding: "utf8" }).stdout), KEY = "com.apple.security.virtualization";
  execFileSync("codesign", ["--verify", "--strict", runner], { stdio: "inherit" });
  if (!rights(runner).includes(KEY)) fail("실행기에 가상화 권한이 없다. 고객의 맥에서 가상 머신을 켤 수 없다");
  if (rights(app).includes(KEY)) fail("앱 본체에 가상화 권한이 있다. 실행기에만 있어야 한다");
  const arch = execFileSync("lipo", ["-archs", runner], { encoding: "utf8" }).trim().split(/\s+/).sort().join();
  if (arch !== "arm64,x86_64") fail(`실행기의 아키텍처가 다르다: ${arch}`);
  if (signed) {
    const info = String(spawnSync("codesign", ["-dv", "--verbose=2", runner], { encoding: "utf8" }).stderr);
    if (!/Authority=Developer ID Application/.test(info) || !/flags=.*runtime/.test(info)) fail(`실행기의 서명이 배포용이 아니다\n${info}`);
  }
}
const call = (cmd, input = "") => {
  const r = spawnSync(runner, [cmd], { encoding: "utf8", input, timeout: 120_000 });
  try { return JSON.parse(r.stdout.trim().split("\n").pop()).host; } catch { return fail(`실행기가 답하지 않는다(${cmd}): exit ${r.status} ${r.stdout} ${r.stderr}`); }
};
const host = call("readiness");
if (host?.event !== "readiness" || !host.state) fail(`실행기의 답이 다르다: ${JSON.stringify(host)}`);
//  다시 붙는 명령(#6922)을 아는가. 켜져 있는 것이 없는 폴더에서는 바로 1 로 끝난다. 모르는 실행기는 64 로 끝난다. 모르면 앱을 업데이트할 때마다 도는 작업이 끊긴다.
{ const empty = mkdtempSync(join(tmpdir(), "lively-attach-")), r = spawnSync(resolve(runner), ["attach"], { cwd: empty, timeout: 30_000 }); rmSync(empty, { recursive: true, force: true }); if (r.status !== 1) fail(`실행기가 다시 붙는 명령을 모른다: ${r.status}`); }
if (!mac) {
  const guest = dirname(runner), sandbox = resolve(guest, "LivelySandbox.exe"), papers = join(guest, "LivelySandbox-licenses");
  if (!existsSync(sandbox)) fail(`앱에 가상 머신 프로그램이 없다: ${sandbox}`);
  for (const f of ["NOTICE.txt", "COPYING", "COPYING.LIB", "LICENSE"]) if (!existsSync(join(papers, f))) fail(`가상 머신 프로그램의 라이선스가 빠졌다: ${f}`);
  const dir = mkdtempSync(join(tmpdir(), "lively-qemu-"));
  try {
    await unpackQemu(dir);
    const said = call("warm", `${JSON.stringify({ dir, sandbox })}\n`);
    //  이름이 다르면 받은 원본으로 켰다는 뜻이다. 고객에게는 돌지만 보안 프로그램이 낯선 이름으로 묻는다.
    if (!said?.ok || said.program !== "LivelySandbox.exe") fail(`앱에 넣은 가상 머신 프로그램이 돌지 않는다: ${JSON.stringify(said)}`);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); }
  //  윈도우가 이 이름을 읽지 못하면 관리자 승인 창과 작업 관리자, 보안 프로그램에 파일 이름만 나온다. 파일에 글이 있는 것만으로는 알 수 없다.
  for (const [file, name] of [[sandbox, "라이블리 격리 실행"], [resolve(runner), "라이블리"]]) {
    const r = spawnSync("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding=[Text.Encoding]::UTF8; $v=(Get-Item -LiteralPath $env:FILE).VersionInfo; \"$($v.FileDescription)|$($v.CompanyName)|$($v.ProductName)\""], { encoding: "utf8", env: { ...process.env, FILE: file }, timeout: 60_000 });
    if (r.stdout?.trim() !== `${name}|라이블리|라이블리`) fail(`윈도우가 프로그램의 이름을 읽지 못한다: ${file} «${r.stdout?.trim()}» ${r.stderr ?? ""}`);
  }
  console.log(`✓ 가상 머신 프로그램: ${sandbox}`);
}
console.log(`✓ 격리 실행기: ${runner}\n  이 러너의 답: ${JSON.stringify(host)}`);
