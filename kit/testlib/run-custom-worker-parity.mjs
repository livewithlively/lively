// 스레드 경로에서 같은 사양 시험을 별도 프로세스로 실행한다.
// 정상 종료와 양수의 단언 수가 함께 있어야 실제 시험을 마쳤다고 본다.
import { spawnSync } from "node:child_process";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { offlineLivelyEnv } from "./os-sandbox.mjs";

export function runWorkerParity(specUrl) {
  const spec = fileURLToPath(specUrl);
  const label = basename(spec, ".test.mjs");
  const r = spawnSync(process.execPath, [spec], {
    env: { ...process.env, ...offlineLivelyEnv(), RUN_CUSTOM_TEST_HOOK_RUNTIME: "worker" },
    encoding: "utf8", timeout: 120_000, killSignal: "SIGKILL",
  });
  const out = `${r.stdout || ""}${r.stderr || ""}`;
  const prefix = `${label} tests: `;
  const summary = out.split(/\r?\n/).find((line) => line.startsWith(prefix));

  if (r.status === 0 && summary && /^[1-9]\d* passed$/.test(summary.slice(prefix.length))) {
    console.log(`ok  스레드로 돌린 ${label} 사양테스트 — ${summary}`);
    return;
  }
  const fails = out.split(/\r?\n/).filter((line) => line.startsWith("FAIL"));
  console.error(fails.length ? fails.join("\n") : out.slice(-2000));
  console.error(`FAIL 스레드로 돌린 ${label} 사양테스트 — status=${r.status} signal=${r.signal} ${summary ?? "(요약 줄 없음)"}`);
  process.exitCode = 1;
}
