// box-spawn 이 계정이 생기기를 기다리나(#6667) — 매니지드 작업 컨테이너는 뜬 뒤에 안에서 전용 계정을 만든다. 홈 없는 작업은 준비 단계가 없어 이 래퍼가 그보다 먼저 돌 수 있다.
//  종전엔 `id -un` 이 실패하면 곧바로 끝나 판이 흔적 없이 사라졌고, 그 작업은 시작 상한(180초)이 지나서야 실패했다(QA 2026-12-21).
//
//   행  계정                                    기대
//   U1  처음부터 있다                           기다리지 않고 그 계정으로 띄운다(id 한 번 · sleep 0번)
//   U2  세 번째 물음에 생긴다                   그때 띄운다. 이름 자리에 번호를 쓰지 않는다(id 는 이름을 못 찾아도 번호를 낸다)
//   U3  마지막 물음에 생긴다(경계)              띄운다
//   U4  끝내 안 생긴다                          정한 만큼만 기다리고 1 로 끝난다. 까닭을 남기고 명령은 띄우지 않는다
//  실행: node deploy/box-spawn-account-wait.test.mjs   (리눅스 · 맥)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BOX_SPAWN = path.join(path.dirname(fileURLToPath(import.meta.url)), "linux", "box-spawn");
const TRIES = 101;   // 첫 물음 + 0.1초마다 백 번(약 10초)

let pass = 0;
const t = (name, fn) => { try { fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; } pass++; console.log(`ok  ${name}`); };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "box-spawn-account-")), bin = path.join(dir, "bin"), calls = path.join(dir, "calls.log");
fs.mkdirSync(bin);
const stub = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
//  coreutils 의 id 처럼 — 이름을 못 찾으면 표준출력에 번호를 내고 1 로 끝난다.
stub("id", `if [ "$1" = -un ]; then echo id >> "${calls}"; if [ "$(grep -c '^id$' "${calls}")" -ge "$READY_AT" ]; then echo box_job; else echo 200041; echo "id: cannot find name for user ID 200041" >&2; exit 1; fi; else echo 200041; fi`);
stub("sleep", `echo "sleep $1" >> "${calls}"`);
stub("getent", `echo "box_job:x:200041:200041::${dir}:/bin/bash"`);
const envLib = path.join(dir, "session-env.sh");
fs.writeFileSync(envLib, `lvly_session_env() { echo "신원 $1" >> "${calls}"; }\n`);

/** 래퍼를 돌리고 부작용을 모은다 — readyAt = 몇 번째 물음부터 계정이 있나. */
function run(readyAt) {
  fs.writeFileSync(calls, "");
  const r = spawnSync("bash", [BOX_SPAWN, "--cwd", dir, "bash", "-c", `echo 떴다 >> "${calls}"`],
    { env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, LVLY_SESSION_ENV_LIB: envLib, READY_AT: String(readyAt) }, encoding: "utf8", timeout: 60_000 });
  const log = fs.readFileSync(calls, "utf8").trim().split("\n");
  return { status: r.status, stderr: r.stderr, asked: log.filter((x) => x === "id").length, slept: log.filter((x) => x.startsWith("sleep")), who: log.filter((x) => x.startsWith("신원")), ran: log.includes("떴다") };
}

t("U1 계정이 처음부터 있으면 기다리지 않는다", () => {
  const r = run(1);
  assert.deepEqual([r.status, r.ran, r.asked, r.slept.length, r.who], [0, true, 1, 0, ["신원 box_job"]]);
});
t("U2 늦게 생기면 그때 띄운다 — 번호를 이름으로 쓰지 않는다", () => {
  const r = run(3);
  assert.deepEqual([r.status, r.ran, r.asked, r.slept, r.who], [0, true, 3, ["sleep 0.1", "sleep 0.1"], ["신원 box_job"]]);
});
t("U3 마지막 물음에 생겨도 띄운다(경계)", () => {
  const r = run(TRIES);
  assert.deepEqual([r.status, r.ran, r.asked], [0, true, TRIES]);
});
t("U4 끝내 안 생기면 정한 만큼만 기다리고 까닭을 남기고 끝난다", () => {
  const r = run(TRIES + 1);
  assert.deepEqual([r.status, r.ran, r.asked, r.who], [1, false, TRIES, []]);
  assert.match(r.stderr, /200041/);
});
fs.rmSync(dir, { recursive: true, force: true });
console.log(`# ${pass} pass`);
