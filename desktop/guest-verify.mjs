// 묶인 앱 안의 격리 실행기(#6707)를 확인한다.   node guest-verify.mjs <묶인 폴더: release | release-qa> [--signed]
//  실행기가 들어 있나 · 앱 안의 그 파일이 정말 돌고 답하나 · 맥은 가상화 권한이 실행기에만 있나 · --signed 면 우리 서명인가(윈도우 서명은 win-signing.mjs 가 본다).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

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
const r = spawnSync(runner, ["readiness"], { encoding: "utf8", input: "", timeout: 60_000 });
let host = null; try { host = JSON.parse(r.stdout.trim().split("\n").pop()).host; } catch { /* 아래에서 말한다 */ }
if (host?.event !== "readiness" || !host.state) fail(`실행기가 답하지 않는다: exit ${r.status} ${r.stdout} ${r.stderr}`);
console.log(`✓ 격리 실행기: ${runner}\n  이 러너의 답: ${JSON.stringify(host)}`);
