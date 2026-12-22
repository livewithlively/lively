// 격리 실행(#6707)의 실행기를 만든다. 앱을 묶기 전에 그 운영체제의 러너에서 돌린다.
//   node guest-build.mjs [mac|win]      → desktop/guest-bin/<mac|win>/
//  맥은 스위프트, 윈도우는 고 소스가 이 레포에 있다. 만든 파일은 앱과 함께 서명된다(맥은 sign-mac.cjs, 윈도우는 electron-builder 가 extraResources 를 옮기며 서명한다).
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url)), which = process.argv[2] ?? (process.platform === "win32" ? "win" : "mac");
const out = join(here, "guest-bin", which), run = (cmd, args, o = {}) => execFileSync(cmd, args, { stdio: "inherit", ...o });
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
if (which === "mac") {
  //  앱이 universal 하나라 실행기도 두 아키텍처를 합친다. 인텔 맥에서는 준비 확인에서 «쓸 수 없음» 으로 끝난다.
  const parts = ["arm64", "x86_64"].map((arch) => { const f = join(out, arch); run("swiftc", ["-O", "-target", `${arch}-apple-macos13.0`, "-framework", "Virtualization", join(here, "guest-mac", "main.swift"), "-o", f]); return f; });
  run("lipo", ["-create", ...parts, "-output", join(out, "lively-guest-mac")]);
  for (const f of parts) rmSync(f);
} else {
  const cwd = join(here, "guest-win"), env = { ...process.env, GOOS: "windows", GOARCH: "amd64", CGO_ENABLED: "0", GOFLAGS: "-mod=readonly" };
  run("go", ["build", "-trimpath", "-ldflags", "-s -w", "-o", join(out, "lively-guest-win.exe"), "."], { cwd, env });
}
