// #7029. run-tests -j1은 성공한 시험의 파일 이름을 출력하지 않는다.
// --import로 러너에만 넣어 각 시험 전후 출력 파일의 바이트 수와 종료 상태를 따로 기록한다.
// 자식의 인수·출력·종료 상태·대기 시간은 그대로 유지한다.
import child from "node:child_process";
import { fstatSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { pathToFileURL } from "node:url";

export function serialLog(bytes, trace) {
  let previous = 0;
  const lines = [];
  for (const row of trace.trim().split("\n")) {
    const { file, from, to, status, signal, ms } = JSON.parse(row);
    // 러너가 대상 목록과 별도로 수행한 격리 사전 점검은 첫 절대 경로 한 건뿐이다.
    if (!lines.length && from === 0 && /^\/.*\/kit\/testlib\/test-isolation-lint\.test\.mjs$/.test(file)) {
      if (status !== 0) throw Error("격리 사전 점검이 실패했습니다.");
      previous = to;
      continue;
    }
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < previous || to < from || to > bytes.length || file.startsWith("/") ||
      !/^[a-zA-Z0-9_.\\/-]+\.test\.(?:js|mjs)$/.test(file)) throw Error("직렬 시험 기록을 확인하세요.");
    const seconds = (ms / 1000).toFixed(1) + "s";
    lines.push(status === 0 ? "── ✓ " + file + " (" + seconds + ") ──"
      : "──── ✗ FAIL " + file + " — " + (signal ?? "exit " + status) + " (" + seconds + ") ────");
    lines.push(bytes.subarray(from, to).toString("utf8"));
    previous = to;
  }
  return lines.join("\n") + "\n";
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [, , log, trace, out] = process.argv;
  writeFileSync(out, serialLog(readFileSync(log), readFileSync(trace, "utf8")), { flag: "wx", mode: 0o600 });
} else if (process.env.LIVELY_BASELINE_SERIAL_LOG && process.argv[1]?.endsWith("/scripts/run-tests.mjs")) {
  const fd = openSync(process.env.LIVELY_BASELINE_SERIAL_LOG, "wx", 0o600);
  delete process.env.LIVELY_BASELINE_SERIAL_LOG;
  if (!fstatSync(1).isFile() || fstatSync(1).ino !== fstatSync(2).ino)
    throw Error("표준 출력과 오류를 같은 파일에 기록하세요.");
  const spawn = child.spawnSync;
  child.spawnSync = function run(command, args, options) {
    const file = args?.at(-1);
    if (command !== process.execPath || !/\.test\.(?:js|mjs)$/.test(file) || options?.stdio !== "inherit")
      return spawn.apply(this, arguments);
    const from = fstatSync(1).size, then = Date.now();
    const result = spawn.apply(this, arguments);
    writeFileSync(fd, JSON.stringify({ file, from, to: fstatSync(1).size, status: result.status,
      signal: result.signal, ms: Date.now() - then }) + "\n");
    return result;
  };
  syncBuiltinESMExports();
}
