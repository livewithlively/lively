// 윈도우 격리 실행이 쓰는 QEMU(#6707). 앱을 묶을 때(guest-build.mjs)와 묶인 앱을 확인할 때(guest-verify.mjs)만 쓴다.
//  받는 것은 둘이다. 이미지와 함께 고객이 받는 묶음(main/guest-release.json)과, 연결 수의 한도를 늘리고 빈 메모리를 윈도우에 돌려주도록 빌드한 프로그램(guest-sandbox.json, #6837).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const ORIGINAL_EXE = "qemu-system-x86_64.exe";
export const sha256 = (b) => createHash("sha256").update(b).digest("hex");

/** 받아서 해시를 본다. 다르면 멈춘다. */
async function fetchPinned(url, sum, what) {
  for (let i = 1; ; i++) {
    let body;
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(180_000) });
      if (!r.ok) throw Error(`http ${r.status}`);
      body = Buffer.from(await r.arrayBuffer());
    } catch (e) {
      if (i >= 4) throw Error(`${what}을 받지 못했다: ${url} ${e.message}`);
      await new Promise((ok) => setTimeout(ok, 5000 * i));
      continue;
    }
    if (sha256(body) !== sum) throw Error(`${what}의 해시가 적어 둔 것과 다르다: ${url}`);
    return body;
  }
}
const pinned = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const bundle = (release = pinned("main/guest-release.json")) => ({ ...release.platforms["win32-x64"].files.find((f) => f.unpack === "qemu"), base: release.base });

/** 이미지의 QEMU 묶음을 dir 에 푼다. */
export async function unpackQemu(dir) {
  const pack = bundle();
  writeFileSync(join(dir, "qemu.tar.gz"), await fetchPinned(new URL(pack.asset ?? pack.name, pack.base).href, pack.sha256, "QEMU 묶음"));
  //  윈도우 러너의 PATH 앞에는 Git 의 tar 가 있고, 그것은 C: 를 원격 주소로 읽는다. 폴더로 가서 이름만 넘기면 어느 tar 든 된다.
  execFileSync("tar", ["-xzf", "qemu.tar.gz"], { cwd: dir, stdio: "inherit" });
}

/**
 * 앱에 넣을 QEMU 의 자리. MSYS2 가 배포하는 것은 윈도우에서 연결을 한 번에 64개까지만 살핀다. 세션을 여럿 열어 그 수를 넘으면 이름 찾기와 오래된 연결이 말없이 멈춘다(#6837).
 *  같은 판의 소스에서 그 수를 늘리고, 리눅스가 더 쓰지 않는다고 보고한 메모리의 반환을 지원한다. DLL 은 이미지의 묶음에 있는 것을 쓰므로, 함께 시험한 묶음(bundles)이 아니면 멈춘다.
 */
export function sandboxFor(pack = bundle(), spec = pinned("guest-sandbox.json")) {
  if (/^0+$/.test(spec.sha256)) throw Error("guest-sandbox.json 에 빌드한 파일의 해시를 아직 적지 않았다");
  if (!spec.bundles.includes(pack.sha256)) throw Error("이미지의 QEMU 묶음이 바뀌었다. lvly-cloud 의 guest-qemu 워크플로로 그 판을 빌드해 새 묶음의 DLL 과 함께 시험한 다음 guest-sandbox.json 을 고친다");
  return spec;
}
export async function fetchSandbox() {
  const spec = sandboxFor();
  return { ...spec, body: await fetchPinned(spec.url, spec.sha256, "앱에 넣을 QEMU 프로그램") };
}
