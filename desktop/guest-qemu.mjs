// 윈도우 격리 실행이 쓰는 QEMU 묶음(#6707)을 배포 명세(main/guest-release.json)대로 받아 푼다. 앱을 묶을 때(guest-build.mjs)와 묶인 앱을 확인할 때(guest-verify.mjs)만 쓴다.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const ORIGINAL_EXE = "qemu-system-x86_64.exe";
export const sha256 = (b) => createHash("sha256").update(b).digest("hex");

/** dir 에 푼다. 해시가 명세와 다르면 멈춘다. 돌려주는 notices 는 원본과 소스 코드를 받는 곳을 적은 글의 주소다. */
export async function unpackQemu(dir) {
  const release = JSON.parse(readFileSync(new URL("main/guest-release.json", import.meta.url), "utf8")), pack = release.platforms["win32-x64"].files.find((f) => f.unpack === "qemu");
  const url = new URL(pack.asset ?? pack.name, release.base).href;
  let body;
  for (let i = 1; !body; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(180_000) });
      if (!r.ok) throw Error(`http ${r.status}`);
      body = Buffer.from(await r.arrayBuffer());
    } catch (e) {
      if (i >= 4) throw Error(`QEMU 묶음을 받지 못했다: ${url} ${e.message}`);
      await new Promise((ok) => setTimeout(ok, 5000 * i));
    }
  }
  if (sha256(body) !== pack.sha256) throw Error("QEMU 묶음이 배포 명세의 해시와 다르다");
  writeFileSync(join(dir, "qemu.tar.gz"), body);
  //  윈도우 러너의 PATH 앞에는 Git 의 tar 가 있고, 그것은 C: 를 원격 주소로 읽는다. 폴더로 가서 이름만 넘기면 어느 tar 든 된다.
  execFileSync("tar", ["-xzf", "qemu.tar.gz"], { cwd: dir, stdio: "inherit" });
  return { notices: new URL("NOTICES.txt", release.base).href };
}
