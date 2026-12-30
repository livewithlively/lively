// 격리 실행(#6707)의 실행기를 만든다. 앱을 묶기 전에 그 운영체제의 러너에서 돌린다.
//   node guest-build.mjs [mac|win]      → desktop/guest-bin/<mac|win>/
//  맥은 스위프트, 윈도우는 고 소스가 이 레포에 있다. 만든 파일은 앱과 함께 서명된다(맥은 sign-mac.cjs, 윈도우는 electron-builder 가 extraResources 를 옮기며 서명한다).
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchSandbox, ORIGINAL_EXE, sha256, unpackQemu } from "./guest-qemu.mjs";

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
  run(process.execPath, ["tools-gen-icon.mjs"], { cwd: here });   // 아이콘은 레포에 두지 않고 만든다(npm run icon)
  const { Data, NtExecutable, NtExecutableResource, Resource } = await import("resedit"), lang = 1042, codepage = 1200;
  const version = JSON.parse(readFileSync(join(here, "package.json"), "utf8")).version;
  const icons = Data.IconFile.from(readFileSync(join(here, "build", "installer-helper.ico"))).icons.map((i) => i.data);
  /** 파일 끝의 COFF 기호표를 뗀다. 디버거만 읽는 표이고, 이것이 있으면 아래 도구가 파일을 열지 못한다. */
  const bare = (body) => {
    const at = body.readUInt32LE(0x3c), table = body.readUInt32LE(at + 12); if (!body.readUInt32LE(at + 16)) return body;   // 기호가 없다
    const cut = Buffer.from(body.subarray(0, table)); cut.writeUInt32LE(0, at + 12); cut.writeUInt32LE(0, at + 16); return cut;
  };
  /** 실행 파일에 이름과 아이콘을 넣는다. 윈도우의 관리자 승인 창과 작업 관리자, 보안 프로그램이 이것을 보인다. 없으면 파일 이름만 나와 무엇인지 알 수 없다. */
  const brand = (body, name, strings) => {
    const pe = NtExecutable.from(bare(body)), res = NtExecutableResource.from(pe), info = Resource.VersionInfo.createEmpty(), ICON = 3, ICON_GROUP = 14, VERSION = 16;
    res.entries = res.entries.filter((e) => ![ICON, ICON_GROUP, VERSION].includes(e.type));   // 만든 곳의 아이콘과 판 정보가 남으면 그쪽이 먼저 보인다
    info.setFileVersion(version, lang); info.setProductVersion(version, lang);   // 언어를 빼면 «언어 중립» 칸이 먼저 생기고, 윈도우는 그 칸만 읽어 아래 이름을 보이지 않는다
    info.setStringValues({ lang, codepage }, { ProductName: "라이블리", CompanyName: "라이블리", OriginalFilename: name, FileVersion: version, ProductVersion: version, ...strings });
    info.outputToResourceEntries(res.entries);
    Resource.IconGroupEntry.replaceIconsForResource(res.entries, 1, lang, icons);
    res.outputResource(pe); writeFileSync(join(out, name), Buffer.from(pe.generate()));
  };

  //  가상 머신 프로그램(QEMU)은 이미지와 함께 받지만 그 파일에는 라이블리의 이름도 서명도 없다. 국내 PC에 흔한 은행 보안 프로그램이 처음 보는 프로그램으로 여겨 인터넷 접속을
  //  허용할지 묻고(안랩 세이프 트랜잭션, 2026-12-23), 차단하면 준비가 끝나지 않는다. 그래서 이름과 아이콘을 넣은 것을 앱에 담는다. 서명은 electron-builder 가 앱과 함께 한다.
  //  앱에 담는 것은 이미지의 파일이 아니라, 연결 수의 한도를 늘리고 빈 메모리를 돌려주도록 빌드한 같은 판의 QEMU 다(#6837, guest-qemu.mjs).
  //  DLL 은 이미지에 있는 것을 쓴다. 그래서 어느 이미지와 맞는지를 실행기에 적어 두고, 받은 이미지의 원본이 그것일 때만 쓴다(guest-win/sandbox.go).
  const tmp = mkdtempSync(join(tmpdir(), "lively-qemu-"));
  let from;
  try {
    await unpackQemu(tmp);
    const ours = await fetchSandbox(); from = sha256(readFileSync(join(tmp, ORIGINAL_EXE)));
    brand(ours.body, "LivelySandbox.exe", { FileDescription: "라이블리 격리 실행", LegalCopyright: "QEMU: Copyright (c) Fabrice Bellard and the QEMU Project developers. GPL-2.0" });
    const papers = join(out, "LivelySandbox-licenses"); mkdirSync(papers);
    for (const f of ["COPYING", "COPYING.LIB", "LICENSE"]) copyFileSync(join(tmp, "licenses", "qemu", f), join(papers, f));
    writeFileSync(join(papers, "NOTICE.txt"), `LivelySandbox.exe 는 라이블리가 QEMU ${ours.version} 을 수정해 빌드한 것이다. 2026-12-29에 리눅스가 보고한 빈 메모리를 윈도우에 반환하는 기능을 추가했다. 윈도우에서 한 번에 살피는 연결 수(FD_SETSIZE)를 늘리고 쓰지 않는 기능을 뺐다. 거기에 파일 이름, 아이콘, 판 정보, 전자 서명을 더했다.\nQEMU 는 GNU GPL 2판을 따른다. 전문은 이 폴더에 있다. 빌드한 파일의 SHA-256: ${ours.sha256}\n소스 코드와 빌드 스크립트를 받는 곳: ${ours.source}\n\nLivelySandbox.exe is QEMU ${ours.version}, built by Lively with a larger FD_SETSIZE and without unused features. On 2026-12-29 Lively modified virtio-balloon.c to discard free pages reported by Linux on Windows. The file name, icon, version information and digital signature were added.\nQEMU is licensed under the GNU GPL version 2; see the files in this folder. Complete corresponding source and build script: ${ours.source}\n`);
  } finally { rmSync(tmp, { recursive: true, force: true }); }

  const exe = join(out, "lively-guest-win.exe");
  run("go", ["test", "./..."], { cwd, env: { ...env, GOOS: "", GOARCH: "" } });
  run("go", ["build", "-trimpath", "-ldflags", `-s -w -X main.sandboxFrom=${from}`, "-o", exe, "."], { cwd, env });
  brand(readFileSync(exe), "lively-guest-win.exe", { FileDescription: "라이블리" });
}
