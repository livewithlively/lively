#!/usr/bin/env node
// 빌드·타입 검사의 컴파일러는 TypeScript 7(네이티브)이다 (#6122) — 5.9 는 라이브러리로만 남긴다.
//
//  왜: 코어 빌드의 tsc(5.9 · V8)가 메모리를 너무 많이 써서 힙 상한을 거듭 올려 왔다(옛 scripts/build-heap.test.mjs).
//   2026-09-17 792MB(굽기 러너 1.5GiB) 초과 → 1100 · 10-16 → 1300 → 러너 3GiB + 1600(#4795) ·
//   2026-12-11 GitHub CI(x64)가 1600 을 넘어 머지 큐가 막혔다 → 2000(#6120 · PR #1999). 2000 은 굽기 러너(3GiB 컨테이너)의
//   경계라 더 올릴 수 없었고, 맥 미니는 RAM 16GiB 를 VM 셋이 다 나눠 가져 러너를 키울 여유도 없었다.
//  실측(main 85cd51bd4 · 맥 미니 arm64): 코어 tsc 5.9 최대 2,152MB · 69~174초 / 7 병렬 2,043MB · 9초 /
//   7 --singleThreaded + GOMEMLIMIT 1,283MB · 57초. 타입 오류 0 = 0(웹 · 단독 설정도 0). 결과 JS 4,162개 바이트 동일 —
//   차이는 소스맵 mappings 826개뿐. 2027-01-01 7 병렬이 3GB 까지 커져 굽기 러너(3GiB)에서 죽었다 → 작은 곳에서는 줄여 띄운다(scripts/tsc.mjs).
//  왜 5.9 를 남기나: typescript@7 패키지에는 JS 라이브러리 기능이 없다(require 하면 version 두 칸뿐 — 새 API 는 아직 unstable).
//   시험 31개와 scripts/build-web.mjs 가 transpileModule · createSourceFile · readConfigFile 을 쓴다(운영 코드는 0).
//   그래서 `typescript` = 5.x(라이브러리 · 편집기), `typescript-native` = 7.x 별칭(빌드 · 타입 검사 명령).
//  ⚠ 두 패키지가 같은 명령 이름 `tsc` 를 갖는다 — node_modules/.bin/tsc(맨 `tsc` · `npx tsc`)가 어느 쪽인지는 설치 순서가 정한다
//   (실측: 새로 받은 폴더의 npm ci 는 5.9 · 별칭을 나중에 더한 폴더는 7). 그래서 스크립트는 경로를 못 박는다. 결과 JS 는 둘이 같다.
//  윈도에서도 도는 모양이어야 한다 — 환경변수 대입 없이 node 로 경로를 띄운다(`X=… tsc` 는 cmd 에서 안 된다).
//
//  실행: node scripts/build-compiler.test.mjs
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";

const root = new URL("../", import.meta.url);
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
const scripts = pkg.scripts ?? {};
const NATIVE = "node_modules/typescript-native/bin/tsc";
// 코어의 컴파일과 형식 검사는 메모리가 작은 곳인지 먼저 보고 7 을 띄운다(시험은 scripts/tsc.test.mjs).
const START = "scripts/tsc.mjs";
let passed = 0;
const ok = (msg) => { passed++; console.log(`ok  ${msg}`); };

// C1 — 코어 빌드는 7 로 시작한다(5.9 경로 · 맨 tsc 가 아니다).
const build = String(scripts.build ?? "");
assert.ok(build.startsWith(`node ${START} -p tsconfig.json && `), `build 의 첫 단계가 7 로 코어를 컴파일하지 않는다: ${build.slice(0, 120)}`);
assert.ok(readFileSync(new URL(START, root), "utf8").includes('await import("../node_modules/typescript-native/lib/tsc.js")'), `${START} 가 7 을 띄우지 않는다`);
ok("build 의 첫 단계는 TypeScript 7 로 코어를 컴파일한다");

// C2 · C5 — 빌드 · 타입 검사 명령의 tsc 는 모두 7 이고, 윈도에서도 도는 모양이다.
for (const name of ["build", "typecheck", "typecheck:web", "typecheck:standalone"]) {
  const line = String(scripts[name] ?? "");
  assert.ok(line, `${name} 스크립트가 없다`);
  const tscWords = line.match(/\S*\btsc\b(\.mjs)?/g) ?? [];
  for (const w of tscWords) assert.ok(w === NATIVE || w === START, `${name}: 7 이 아닌 tsc 호출 «${w}» — node_modules/typescript/bin/tsc 는 5.9 고, 맨 tsc 는 설치 순서에 따라 갈린다`);
  assert.doesNotMatch(line, /(^|&&\s*)[A-Z_]+=\S*\s/, `${name}: 환경변수 대입은 윈도 cmd 에서 안 된다`);
}
ok("build · typecheck · typecheck:web · typecheck:standalone 의 tsc 는 모두 7 이다(윈도에서도 도는 모양)");

// C3 — 별칭은 typescript 7.x 다(비었거나 다른 판이면 빨간불).
const spec = String(pkg.devDependencies?.["typescript-native"] ?? "");
assert.match(spec, /^npm:typescript@7\.\d+\.\d+$/, `devDependencies.typescript-native 가 typescript 7 고정판이 아니다: «${spec}»`);
const nativePkg = new URL("node_modules/typescript-native/package.json", root);
if (existsSync(nativePkg)) {
  const v = JSON.parse(readFileSync(nativePkg, "utf8")).version;
  assert.match(String(v), /^7\./, `설치된 typescript-native 가 7 이 아니다: ${v}`);
  //  7 은 이 컴퓨터용 실행 파일을 선택 의존성 @typescript/typescript-<운영체제>-<CPU> 에서 찾는다(lib/getExePath.js).
  //   그 설치가 빠지면(--omit=optional 등) 빌드가 «실행 파일 없음» 으로 죽는다 — 여기서 먼저 알린다.
  const platformPkg = `@typescript/typescript-${process.platform}-${process.arch}`;
  const fromNative = createRequire(new URL("node_modules/typescript-native/lib/getExePath.js", root));
  assert.doesNotThrow(() => fromNative.resolve(`${platformPkg}/package.json`), `${platformPkg} 가 설치돼 있지 않다 — 7 이 이 컴퓨터에서 못 돈다`);
  ok(`typescript-native 는 TypeScript ${v} 다 · 이 컴퓨터용 실행 파일(${platformPkg})이 있다`);
} else {
  ok(`typescript-native 는 ${spec} 로 고정돼 있다(설치 전이라 판 확인은 건너뜀)`);
}

// C4 — 라이브러리 typescript 는 라이브러리 기능이 있는 판(5.x · 6.x)이어야 한다 — 7 로 올리면 시험 31개 · build-web 이 깨진다.
const require = createRequire(import.meta.url);
const ts = require("typescript");
assert.equal(typeof ts.transpileModule, "function", "require(\"typescript\") 에 transpileModule 이 없다 — 7 로 올리면 라이브러리 기능이 사라진다");
assert.equal(typeof ts.readConfigFile, "function", "require(\"typescript\") 에 readConfigFile 이 없다(scripts/build-web.mjs 가 쓴다)");
assert.ok(Number(String(ts.version).split(".")[0]) < 7, `라이브러리 typescript 가 ${ts.version} 다 — 7 에는 라이브러리 기능이 없다`);
ok(`라이브러리 typescript 는 ${ts.version}(transpileModule · readConfigFile 있음)`);

// C6 — 나머지 빌드 단계와 순서는 그대로다. 노드 에이전트의 묶음은 작업 폴더를 담는 묶음(workspace-pack)을 품으므로 그 뒤에 만든다(#6706).
assert.match(build, /&& node scripts\/build-web\.mjs && node node_modules\/typescript-native\/bin\/tsc -p web\/standalone\/tsconfig\.json && node scripts\/build-workspace-pack\.mjs && node scripts\/build-work-runner\.mjs && node scripts\/build-node-agent\.mjs && node scripts\/build-collect-runner\.mjs && node scripts\/build-standalone\.mjs && node scripts\/stamp-assets\.mjs$/);
ok("웹 · 단독 · 노드 에이전트 · 자산 도장 단계는 그대로다");

// C7 — 웹 빌드(scripts/build-web.mjs)가 띄우는 tsc 도 7 이다. 설정 읽기는 라이브러리 5.x 그대로다.
const buildWeb = readFileSync(new URL("scripts/build-web.mjs", root), "utf8");
assert.match(buildWeb, /const tsc = path\.join\(path\.dirname\(require\.resolve\("typescript-native\/package\.json"\)\), "bin", "tsc"\);/,
  "build-web.mjs 의 웹 컴파일이 7(typescript-native)이 아니다");
assert.ok(/spawn\(process\.execPath, \[tsc, "-p", project\]/.test(buildWeb) && buildWeb.includes('tscRun("web/tsconfig.json")'), "build-web.mjs 가 그 tsc 로 web/tsconfig.json 을 컴파일하지 않는다");
ok("웹 빌드의 컴파일도 TypeScript 7 이다(설정 읽기는 라이브러리 5.x)");

// C8 — 시험 · 스크립트는 node_modules/.bin/tsc 를 부르지 않는다. 그 연결은 설치 순서에 따라 5.9 일 수도 7 일 수도 있고,
//  7 은 파일을 명령줄로 주면서 tsconfig.json 이 옆에 있으면 TS5112 로 죽는다(5.9 는 설정을 무시하고 컴파일한다).
//  시험이 웹 파일을 그 자리에서 컴파일할 때는 5.9 경로(node_modules/typescript/bin/tsc)를 못 박는다 — 실측(#6122): 별칭을 나중에
//  더한 워크트리에서 .bin/tsc 가 7 이 되자 그렇게 부르던 시험 52개가 한꺼번에 죽었다.
const { readdirSync, statSync } = await import("node:fs");
const offenders = [];
for (const dir of ["scripts", "src", "kit"]) {
  const base = new URL(`${dir}/`, root);
  if (!existsSync(base)) continue;
  for (const rel of readdirSync(base, { recursive: true })) {
    const name = String(rel);
    if (name.includes("node_modules") || !/\.(m?js|ts)$/.test(name) || name.endsWith("build-compiler.test.mjs")) continue;
    const file = new URL(name, base);
    if (!statSync(file).isFile()) continue;
    if (readFileSync(file, "utf8").includes("node_modules/.bin/tsc")) offenders.push(`${dir}/${name}`);
  }
}
assert.deepEqual(offenders, [], `node_modules/.bin/tsc 를 부르는 파일 — 5.9 면 node_modules/typescript/bin/tsc 로 못 박는다: ${offenders.join(", ")}`);
ok("시험 · 스크립트는 .bin/tsc 를 부르지 않는다(5.9 · 7 이 설치 순서로 갈리는 이름)");

console.log(`\n${passed} passed — 빌드 컴파일러(#6122)`);
