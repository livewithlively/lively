#!/usr/bin/env node
// 설치 묶음(/install)에 든 파일의 이름은 ASCII 로만 짓는다 (#6879).
//  왜: 윈도우에 들어 있는 tar.exe 3.8.9 는 시스템 코드페이지로 적을 수 없는 이름을 만나면 그 파일을 건너뛰고 종료 코드 1 로 끝난다.
//   안내 문서 둘의 이름이 한글이라 영어(1252)·일본어(932) 윈도우에서 `lively install` 과 자동 업데이트가 통째로 실패했다.
//   이름을 UTF-8 로 밝혀 적는 pax 형식(src/org/delivery/bundle-tar.ts)으로도 막지 못한다 — 읽는 쪽이 쓰지 못해서 나는 실패다.
//  윈도우 CI 도 이걸 보지 못했다. 시험용 묶음(testlib/os-sandbox.mjs writeTgz)은 이름을 형식 표시 없이 바이트로만 적어, 이름이 깨질 뿐 풀기는 된다.
//  그래서 묶음을 실제로 조립해 이름만 본다 — 어느 OS 에서든 잡힌다.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize, sep } from "node:path";
import { buildKitBundle } from "./build-context.mjs";

const box = mkdtempSync(join(tmpdir(), "kit-bundle-names-"));
const unsafe = (rel) => !/^[\x20-\x7e]+$/.test(rel);
const names = (dir) => readdirSync(dir, { recursive: true }).map((r) => String(r).split(sep).join("/"));

try {
  // 재는 자가 살아 있는가 — 한글이 폴더에 있든 파일에 있든 잡아야 한다.
  assert.deepEqual(["setup/user-guide.ko.md", "setup/사용가이드.md", "안내/readme.md", "setup/caf\u00e9.md"].map(unsafe), [false, true, true, true]);

  // 조직 이름이 한글이어도 파일 이름으로 새지 않아야 한다 — 게이트웨이는 조직이 지은 이름을 그대로 넘긴다.
  const opts = { orgName: "주식회사 라이블리", orgLabel: "라이블리" };
  for (const harness of ["claude", "claude,codex,opencode,antigravity,grok,cursor"]) {
    const stage = join(box, harness.replaceAll(",", "-"));
    buildKitBundle(stage, { ...opts, harness });
    const all = names(stage);
    assert.ok(all.includes("setup/user-install.mjs") && all.length > 40, `묶음이 조립되지 않았다(${all.length}개)`);
    assert.deepEqual(all.filter(unsafe), [], `${harness}: ASCII 가 아닌 이름이 묶음에 있다 — 영어·일본어 윈도우에서 설치와 자동 업데이트가 실패한다`);

    // 안내 문서는 원본이 없으면 조용히 빠진다. 이름을 바꾸다 놓치지 않게 들어 있는지와 서로의 링크를 본다.
    for (const guide of ["setup/user-guide.ko.md", "setup/onboarding.ko.md"]) {
      assert.ok(all.includes(guide), `안내 문서가 묶음에서 빠졌다: ${guide}`);
      const links = [...readFileSync(join(stage, guide), "utf8").matchAll(/\]\(([^()\s]+\.md)(?:#[^)]*)?\)/g)].map((m) => m[1]).filter((l) => !l.includes("://"));
      assert.ok(links.length > 0, `${guide}: 링크를 하나도 못 읽었다`);
      for (const l of links) assert.ok(existsSync(join(stage, normalize(join(dirname(guide), l)))), `${guide}: 묶음에 없는 문서를 가리킨다 — ${l}`);
    }
  }
  console.log("ok — kit-bundle-names (#6879 설치 묶음의 이름은 ASCII)");
} finally {
  rmSync(box, { recursive: true, force: true });
}
