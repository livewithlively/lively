// scripts/headless-chrome.mjs 의 **복제 끄기** 계약 — 시험용 크롬이 코드 서명 복제를 남기지 않는다.
//
// 무엇이 문제였나: 맥 크롬은 뜰 때마다 앱 번들 전체(파일 1,348개)를 사용자 임시 영역의 `X/com.google.Chrome.code_sign_clone/` 에
//  복제하고 정상 종료할 때만 지운다. 시험은 표지를 받으면 크롬을 죽이므로 복제가 남아, 맥미니에 12일 만에 8,520개
//  (파일 1,150만 개 · 디스크 전체 파일의 77%)가 쌓여 디스크가 찼다(2026-12-12).
//
// 표(행 = 시나리오):
//  C1 부르는 쪽이 --disable-features 를 안 주면 → 복제 끄기 하나만 실린다
//  C2 부르는 쪽 값이 있으면 → 한 줄로 합친다(크롬은 마지막 하나만 듣는다 — 따로 두면 부르는 쪽 값이 복제 끄기를 지운다)
//  C3 부르는 쪽이 여럿 주고 겹치면 → 한 줄 · 중복 없음
//  C4 다른 인자는 순서 그대로 남는다
//  C5 배선 — dumpDom 이 실제로 띄우는 인자에 그 한 줄이 실린다(가짜 크롬이 받은 argv 로 잰다)
//  C6 진짜 크롬(맥) — 한 번 띄우고 끝나도 복제 폴더에 새 복제가 생기지 않는다(스위치 이름이 틀리면 여기서 빨개진다)
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { dumpDom, findChrome, withCloneOff, CHROME_CLONE_FEATURE } from "./headless-chrome.mjs";

if (process.platform === "win32") { console.log("skip  가짜 크롬은 셔뱅 실행이라 POSIX 전용"); process.exit(0); }

let pass = 0;
const ok = (cond, name, detail = "") => { assert.ok(cond, `${name}${detail ? " — " + detail : ""}`); pass++; console.log(`ok  ${name}`); };
const featureSwitches = (argv) => argv.filter((a) => String(a).startsWith("--disable-features="));

// C1
{
  const out = withCloneOff(["--headless=old", "--no-sandbox"]);
  ok(featureSwitches(out).length === 1 && featureSwitches(out)[0] === `--disable-features=${CHROME_CLONE_FEATURE}`, "C1 부르는 쪽 값이 없으면 복제 끄기 하나만", JSON.stringify(out));
}
// C2
{
  const out = withCloneOff(["--window-size=1400,900", "--disable-features=IsolateOrigins,site-per-process"]);
  const sw = featureSwitches(out);
  ok(sw.length === 1, "C2 한 줄로 합친다", JSON.stringify(sw));
  const feats = sw[0].slice("--disable-features=".length).split(",");
  ok(["IsolateOrigins", "site-per-process", CHROME_CLONE_FEATURE].every((f) => feats.includes(f)), "C2 부르는 쪽 값과 복제 끄기가 모두 있다", sw[0]);
}
// C3
{
  const out = withCloneOff(["--disable-features=A,B", "--disable-features=B, C", `--disable-features=${CHROME_CLONE_FEATURE}`]);
  const sw = featureSwitches(out);
  const feats = sw[0].slice("--disable-features=".length).split(",");
  ok(sw.length === 1 && feats.length === new Set(feats).size && ["A", "B", "C", CHROME_CLONE_FEATURE].every((f) => feats.includes(f)), "C3 여럿·겹침 → 한 줄 · 중복 없음", sw[0]);
}
// C4
{
  const out = withCloneOff(["--a", "--disable-features=X", "--b", "--c=1"]);
  ok(JSON.stringify(out.filter((a) => !a.startsWith("--disable-features="))) === JSON.stringify(["--a", "--b", "--c=1"]), "C4 다른 인자는 순서 그대로", JSON.stringify(out));
}
// C5 — 가짜 크롬이 받은 argv
{
  const dir = mkdtempSync(path.join(tmpdir(), "hc-clone-"));
  try {
    const argvFile = path.join(dir, "argv.txt");
    const fake = path.join(dir, "fake-chrome.sh");
    writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$@" > "${argvFile}"\necho "<html><body>ENDRESULT</body></html>"\n`);
    chmodSync(fake, 0o755);
    await dumpDom(fake, { html: "<p>x</p>", prefix: "hc-clone-run-", args: ["--disable-features=IsolateSandboxedIframes"], timeoutMs: 5000 });
    const argv = readFileSync(argvFile, "utf8").split("\n").filter(Boolean);
    const sw = featureSwitches(argv);
    ok(sw.length === 1 && sw[0].includes(CHROME_CLONE_FEATURE) && sw[0].includes("IsolateSandboxedIframes"), "C5 dumpDom 이 띄우는 인자에 합친 한 줄이 실린다", JSON.stringify(sw));
    ok(/^file:\/\/|^http:\/\//.test(argv[argv.length - 1]), "C5 페이지 주소는 맨 끝 그대로", argv[argv.length - 1]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
// C6 — 진짜 크롬(맥)
{
  const chrome = findChrome();
  const cloneDir = path.join(path.dirname(path.resolve(tmpdir())), "X", "com.google.Chrome.code_sign_clone");
  if (process.platform !== "darwin" || !chrome) {
    console.log("skip  C6 진짜 크롬 복제 확인 — 맥에 크롬이 있을 때만");
  } else {
    const before = new Set(existsSync(cloneDir) ? readdirSync(cloneDir) : []);
    const dom = await dumpDom(chrome, { html: "<script>document.body.append('ENDRESULT')</script>", prefix: "hc-clone-real-", timeoutMs: 15000 });
    const after = existsSync(cloneDir) ? readdirSync(cloneDir) : [];
    const added = after.filter((n) => !before.has(n));
    //  다른 시험·세션이 같은 순간 크롬을 띄웠을 수 있다 — 그래서 이 판이 띄운 크롬이 쓴 프로필 경로로 거르는 대신,
    //   새 복제가 0 이어야 한다고 잰다(동시 실행이 겹치면 드물게 거짓 빨강이 날 수 있다 — 그땐 단독으로 다시 돌린다).
    ok(dom.includes("ENDRESULT"), "C6 진짜 크롬이 떠서 결과를 냈다(관측 장치가 산다)");
    ok(added.length === 0, "C6 진짜 크롬이 복제를 남기지 않는다", `새 복제 ${added.length}개`);
  }
}

console.log(`\n${pass} passed — 시험용 크롬 복제 끄기`);
