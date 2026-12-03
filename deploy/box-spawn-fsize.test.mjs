//  실행: node deploy/box-spawn-fsize.test.mjs   (리눅스 · 맥. bash 의 ulimit 을 쓴다)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const BOX_SPAWN = path.join(here, "linux", "box-spawn");

let pass = 0;
const t = (name, fn) => { try { fn(); } catch (e) { console.log(`not ok  ${name}`); throw e; } pass++; console.log(`ok  ${name}`); };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "box-spawn-fsize-"));
//  env 계약 라이브러리는 바꿔 끼운다 — 이 시험은 PATH · 토큰 조립이 아니라 rlimit 만 본다.
const envLib = path.join(dir, "session-env.sh");
fs.writeFileSync(envLib, "lvly_session_env() { :; }\n");

//  손주의 soft · hard 를 한 줄로 낸다. 바깥 bash -c 가 자식, 안쪽 bash -c 가 손주다.
const PROBE = ["bash", "-c", `bash -c 'echo "$(ulimit -S -f) $(ulimit -H -f)"'`];

function run(args, env = {}) {
  const r = spawnSync("bash", [BOX_SPAWN, ...args], {
    env: { PATH: process.env.PATH, HOME: dir, LVLY_SESSION_ENV_LIB: envLib, ...env },
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

//  시험을 돌리는 셸의 원래 한도 — 상한을 안 걸었을 때 기대값이다(러너마다 다를 수 있어 고정값으로 박지 않는다).
const baseline = spawnSync("bash", ["-c", `echo "$(ulimit -S -f) $(ulimit -H -f)"`], { encoding: "utf8" }).stdout.trim();
const GB = 1024 * 1024;   // ulimit -f 단위(1024 바이트) 로 본 1GB

t("F1 세션(--cwd) · 20GB — 손주까지 soft · hard 가 20GB 로 내려간다", () => {
  assert.equal(run(["--cwd", dir, ...PROBE], { LIVELY_SESSION_MAX_FILE_GB: "20" }), `${20 * GB} ${20 * GB}`);
});

t("F2 무인자 로그인 셸 세션도 세션이다 — 같은 상한이 걸린다", () => {
  //  무인자면 래퍼가 $SHELL -il 을 띄운다. SHELL 을 탐침 스크립트로 바꿔 그 셸이 본 한도를 잰다.
  const probe = path.join(dir, "probe-shell");
  fs.writeFileSync(probe, `#!/bin/bash\nbash -c 'echo "$(ulimit -S -f) $(ulimit -H -f)"'\n`, { mode: 0o755 });
  assert.equal(run([], { LIVELY_SESSION_MAX_FILE_GB: "3", SHELL: probe }), `${3 * GB} ${3 * GB}`);
});

//  root 는 hard 를 다시 올릴 수 있다 — 러너가 root 면 이 항목은 잴 수 없다(세션은 늘 box_ 계정이라 root 가 아니다).
if (process.getuid?.() !== 0) {
  t("F3 세션 안에서 상한을 다시 올릴 수 없다(hard 가 같이 내려갔다)", () => {
    //  bash 는 hard 를 넘는 soft 요청을 hard 로 깎고 성공으로 끝낸다 — 끝 코드가 아니라 남은 한도를 본다.
    const out = run(["--cwd", dir, "bash", "-c",
      `ulimit -S -f unlimited 2>/dev/null; ulimit -S -f ${2 * GB} 2>/dev/null; ulimit -H -f unlimited 2>/dev/null; echo "$(ulimit -S -f) $(ulimit -H -f)"`],
      { LIVELY_SESSION_MAX_FILE_GB: "1" });
    assert.equal(out, `${GB} ${GB}`, "세션이 상한을 올렸다 — hard 가 안 내려간 것이다");
  });
}

t("F4 env 가 없거나 0 · 잡값이면 걸지 않는다(옛 코어 · 끈 정책 무회귀)", () => {
  assert.equal(run(["--cwd", dir, ...PROBE]), baseline);
  assert.equal(run(["--cwd", dir, ...PROBE], { LIVELY_SESSION_MAX_FILE_GB: "0" }), baseline);
  assert.equal(run(["--cwd", dir, ...PROBE], { LIVELY_SESSION_MAX_FILE_GB: "20;id" }), baseline);
  assert.equal(run(["--cwd", dir, ...PROBE], { LIVELY_SESSION_MAX_FILE_GB: "-5" }), baseline);
});

t("F5 파일 브리지(--cwd 없이 명령)에는 걸지 않는다 — 업로드 · 복사는 큰 파일을 쓰는 게 정상이다", () => {
  assert.equal(run([...PROBE], { LIVELY_SESSION_MAX_FILE_GB: "20" }), baseline);
});

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} passed`);
