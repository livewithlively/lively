// 격리 실행(#6707)의 실행기를 만든다. 앱을 묶기 전에 그 운영체제의 러너에서 돌린다.
//   node guest-build.mjs [mac|win]      → desktop/guest-bin/<mac|win>/
//  맥은 스위프트, 윈도우는 고 소스가 이 레포에 있다. 만든 파일은 앱과 함께 서명된다(맥은 sign-mac.cjs, 윈도우는 electron-builder 가 extraResources 를 옮기며 서명한다).
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  const exe = join(out, "lively-guest-win.exe");
  run("go", ["build", "-trimpath", "-ldflags", "-s -w", "-o", exe, "."], { cwd, env });
  //  윈도우의 관리자 승인 창은 여기 적은 이름을 보인다. 없으면 파일 이름이 나와 무엇을 승인하는지 알 수 없다.
  run(process.execPath, ["tools-gen-icon.mjs"], { cwd: here });   // 아이콘은 레포에 두지 않고 만든다(npm run icon)
  const { Data, NtExecutable, NtExecutableResource, Resource } = await import("resedit"), lang = 1042, codepage = 1200;
  const pe = NtExecutable.from(readFileSync(exe)), res = NtExecutableResource.from(pe), info = Resource.VersionInfo.createEmpty();
  const version = JSON.parse(readFileSync(join(here, "package.json"), "utf8")).version;
  info.setFileVersion(version); info.setProductVersion(version);
  info.setStringValues({ lang, codepage }, { FileDescription: "라이블리", ProductName: "라이블리", CompanyName: "라이블리", OriginalFilename: "lively-guest-win.exe", FileVersion: version, ProductVersion: version });
  info.outputToResourceEntries(res.entries);
  Resource.IconGroupEntry.replaceIconsForResource(res.entries, 1, lang, Data.IconFile.from(readFileSync(join(here, "build", "installer-helper.ico"))).icons.map((i) => i.data));
  res.outputResource(pe); writeFileSync(exe, Buffer.from(pe.generate()));
}
