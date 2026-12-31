#!/usr/bin/env node
// 코어 컴파일을 시작하는 자리(scripts/tsc.mjs)의 시험. 메모리가 작은 곳에서만 상한과 검사기 수를 정하고, 넉넉한 곳에서는 그대로 띄운다.
//  실행: node scripts/tsc.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { memoryLimit, memoryPlan } from "./tsc.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
let passed = 0;
const ok = (msg) => { passed++; console.log(`ok  ${msg}`); };
const same = { env: {}, args: [] };

assert.deepEqual(memoryPlan(3072), { env: { GOMEMLIMIT: "2200MiB" }, args: ["--checkers", "1"] });
ok("M1 상한 3GiB 인 굽기 러너에서는 2,200MiB 와 검사기 하나로 띄운다");

assert.deepEqual(memoryPlan(4096), same);
assert.deepEqual(memoryPlan(16384), same);
assert.equal(memoryPlan(4095.9).env.GOMEMLIMIT, "3223MiB");
ok("M2 4GiB 부터는 그대로 띄우고, 조금이라도 작으면 줄인다");

for (const unknown of [0, NaN, Infinity, undefined]) assert.deepEqual(memoryPlan(unknown), same);
ok("M3 메모리를 알 수 없으면 그대로 띄운다");

assert.equal(memoryPlan(1024).env.GOMEMLIMIT, "600MiB");
ok("M4 아주 작은 곳에서도 600MiB 아래로는 낮추지 않는다");

assert.deepEqual(memoryPlan(3072, [], { GOMEMLIMIT: "1GiB" }), { env: {}, args: ["--checkers", "1"] });
for (const own of [["--checkers", "2"], ["--singleThreaded"]]) assert.deepEqual(memoryPlan(3072, own).args, []);
ok("M5 직접 정한 상한과 검사기 수는 바꾸지 않는다");

const limit = memoryLimit();
assert.ok(limit > 0 && Number.isFinite(limit), `이 컴퓨터의 메모리를 읽지 못했다: ${limit}`);
ok(`M6 이 컴퓨터의 메모리를 읽는다(${Math.round(limit)}MiB)`);

const dir = mkdtempSync(join(tmpdir(), "tsc-start-"));
try {
  // 컴파일러 자리에 받은 값을 적는 가짜를 두고, 실제 시작 파일을 메모리만 바꿔 띄운다.
  const lib = join(dir, "node_modules/typescript-native/lib");
  mkdirSync(join(dir, "scripts"), { recursive: true });
  mkdirSync(lib, { recursive: true });
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  copyFileSync(join(root, "scripts/tsc.mjs"), join(dir, "scripts/tsc.mjs"));
  writeFileSync(join(lib, "tsc.js"), "console.log(JSON.stringify([process.env.GOMEMLIMIT ?? null, process.argv.slice(2)]));");
  const start = (memory) => {
    const preload = join(dir, "memory.mjs");
    writeFileSync(preload, `import os from "node:os"; import { syncBuiltinESMExports } from "node:module";
      process.constrainedMemory = () => ${memory}; os.totalmem = () => ${16 * 2 ** 30}; syncBuiltinESMExports();`);
    const { GOMEMLIMIT: _, ...env } = process.env;
    const r = spawnSync(process.execPath, ["--import", pathToFileURL(preload).href, join(dir, "scripts/tsc.mjs"), "-p", "tsconfig.json"], { env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  assert.deepEqual(start(3 * 2 ** 30), ["2200MiB", ["-p", "tsconfig.json", "--checkers", "1"]]);
  assert.deepEqual(start(0), [null, ["-p", "tsconfig.json"]]);
  ok("M7 정한 값이 실제 컴파일러에 전해지고, 상한이 없으면 원래 인자 그대로다");

  if (existsSync(join(root, "node_modules/typescript-native/lib/tsc.js"))) {
    const project = join(dir, "project");
    mkdirSync(project);
    writeFileSync(join(project, "tsconfig.json"), '{"compilerOptions":{"outDir":"out","module":"nodenext","types":[]},"files":["a.ts"]}');
    const compile = (source) => {
      writeFileSync(join(project, "a.ts"), source);
      return spawnSync(process.execPath, [join(root, "scripts/tsc.mjs"), "-p", project], { encoding: "utf8" });
    };
    const good = compile("export const n: number = 1;\n");
    assert.equal(good.status, 0, good.stdout + good.stderr);
    assert.match(readFileSync(join(project, "out/a.js"), "utf8"), /n = 1/);
    const bad = compile('export const n: number = "글";\n');
    assert.ok(bad.status > 0 && /TS2322/.test(bad.stdout), "형식 오류가 있으면 실패로 끝나야 한다");
    ok("M8 실제 컴파일러로 결과를 만들고, 형식 오류는 실패로 끝난다");
  }
} finally { rmSync(dir, { recursive: true, force: true }); }

console.log(`\n${passed} passed — 코어 컴파일의 시작`);
