// 하네스 표(#6830) — 셸로 띄우는 명령(run)과 셸 없이 띄우는 인자(argv)는 같은 명령을 두 번 적은 것이다. 한쪽만 고치면 위탁과 새 판이 하네스를 다르게 부른다.
//  글을 견주지 않는다. 받은 인자와 표준 입력을 그대로 남기는 실행 파일을 sh 로 띄워, 그 인자가 argv 와 한 글자도 다르지 않은지 본다.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HEADLESS } from "./headless.js";

const root = mkdtempSync(path.join(tmpdir(), "headless-")), bin = path.join(root, "harness"), at = path.join(root, "prompt.txt"), got = path.join(root, "got.json");
writeFileSync(bin, `#!${process.execPath}\nconst fs = require("fs");\nfs.writeFileSync(${JSON.stringify(got)}, JSON.stringify({ argv: process.argv.slice(2), stdin: fs.readFileSync(0, "utf8") }));\n`);
chmodSync(bin, 0o755);
/** 셸로 띄워 하네스가 받은 것. */
const viaShell = (key: string, flags: string[], text: string, bypass: boolean): { argv: string[]; stdin: string } => {
  const spec = HEADLESS[key]!;
  writeFileSync(at, text); rmSync(got, { force: true });
  execFileSync("sh", ["-c", spec.run(bin, flags.join(" "), at, bypass ? ` ${spec.bypassFlag}` : "")], { input: "" });
  return JSON.parse(readFileSync(got, "utf8")) as { argv: string[]; stdin: string };
};

const text = "첫 줄 'a' \"b\" $HOME `id` \\ * ?\n둘째 줄\t끝  \n\n", sets = [["--model", "opus-5.6", "--config", "model_reasoning_effort=max"], []];
let seen = 0;
for (const key of Object.keys(HEADLESS)) {
  const spec = HEADLESS[key]!;
  for (const flags of sets) for (const bypass of [true, false]) {
    const h = viaShell(key, flags, text, bypass);
    // [H1] 인자가 글자까지 같다 — 지시의 따옴표 · $ · 줄바꿈도.
    assert.deepEqual(spec.argv(flags, at, text, bypass ? [spec.bypassFlag] : []), h.argv, `${key} · 인자 ${flags.length} · 우회 ${bypass}`);
    // [H2] 표준 입력으로 받는다고 적은 하네스만 지시를 표준 입력으로 받는다. 나머지는 아무것도 받지 않는다.
    assert.equal(h.stdin, spec.stdin ? text : "", `${key} 의 표준 입력`);
    seen++;
  }
}
rmSync(root, { recursive: true, force: true });
assert.equal(seen, 5 * 4);   // 하네스 다섯. 표에 더하면 여기서 다시 세게 한다
console.log(`ok  하네스 ${Object.keys(HEADLESS).length}개: 셸로 띄운 인자와 argv 가 같다(${seen}가지)`);
