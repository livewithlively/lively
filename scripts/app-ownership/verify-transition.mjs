// 실제로 빌드한 두 판으로 검증한다. 연결 주소의 시험 DB에는 업무 쿼리를 보내지 않는다.
// ITEMS_DATABASE_URL=... node scripts/app-ownership/verify-transition.mjs <이전 판 루트> [집계 소비자 루트]
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { mkdtemp, realpath, rmdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TestDatabases } from "./test-database.mjs";

const current = await realpath(fileURLToPath(new URL("../../", import.meta.url)));
assert.ok(process.argv[2], "기준판 빌드 폴더를 지정하세요.");
const previous = await realpath(process.argv[2]);
const consumer = process.argv[3] ? await realpath(process.argv[3]) : "";
assert.notEqual(previous, current);
for (const root of [current, previous]) await stat(join(root, "dist/boot/schemas.js"));
if (consumer) {
  await stat(join(consumer, "dist/workspace-metrics.js"));
  await stat(join(consumer, "dist/tenantrls.js"));
}
const scratch = new TestDatabases(process.env.ITEMS_DATABASE_URL);

// 독립 빌드마다 새 프로세스를 띄운다. 외부 연결·실제 앱 폴더·공유 DB 환경변수를 상속하지 않는다.
async function step(db, root, action, fresh, expectedExit = 0) {
  const url = scratch.url(db);
  if (action === "inspect") url.searchParams.set("options", "-c default_transaction_read_only=on");
  const home = await mkdtemp(join(tmpdir(), "lively-transition-"));
  const env = {
    PATH: process.env.PATH, HOME: home, TZ: "UTC", NODE_ENV: "test", ITEMS_DATABASE_URL: url.href,
    TERMINAL_ROOT_APPS: join(home, "apps"), LIVELY_APPS_DIR: join(home, "apps"),
  };
  if (consumer && root === current) env.LIVELY_WORKSPACE_METRICS_READER = scratch.user;
  const release = root === current ? "현재" : "이전";
  const label = [fresh ? "신규" : "기존", release, action].join(" ");
  const entry = new URL("./transition-release.mjs", import.meta.url);
  const worker = fork(entry, [root, action, String(fresh), consumer], {
    cwd: home, env, stdio: ["ignore", "ignore", "inherit", "ipc"], execArgv: [],
  });
  let result;
  worker.on("message", message => { result = message; });
  const code = await new Promise((resolve, reject) => {
    worker.once("error", reject);
    worker.once("close", resolve);
  }).finally(async () => {
    // 이 단계가 방금 만든 빈 시험 폴더만 반납한다. 파일이 생긴 경우에는 보존한다.
    await rmdir(home).catch(e => {
      if (e.code !== "ENOTEMPTY") throw e;
      console.warn("확인할 파일이 남은 시험 폴더", home);
    });
  });
  assert.equal(code, expectedExit, label);
  if (!expectedExit) assert.ok(result, label);
  console.log("확인", label);
  return result;
}

async function exercise(fresh) {
  const origin = await scratch.create();
  const first = fresh ? current : previous;
  const reference = await step(origin, first, "source", fresh);
  const copy = await scratch.create(origin);
  if (!fresh) {
    await step(copy, current, "interrupt", fresh, 86);
    const stopped = await step(copy, previous, "inspect", fresh);
    assert.deepEqual(stopped.legacy, reference.legacy, "중단 직후 기존 정보가 바뀌었습니다.");
    await step(copy, current, "interrupt-isolated", fresh, 88);
    const isolated = await step(copy, previous, "inspect", fresh);
    assert.deepEqual(isolated.legacy, reference.legacy, "웍스별 키 생성 직후 기존 정보가 바뀌었습니다.");
  }
  const upgraded = await step(copy, current, "upgrade", fresh);
  assert.deepEqual(upgraded.legacy, reference.legacy, "기존 정보가 달라졌습니다.");
  assert.deepEqual(upgraded.metrics, reference.metrics, "기준판의 집계가 달라졌습니다.");
  // 저장 직후, 처리 완료를 기록하기 전에 프로세스를 중단한다.
  await step(copy, current, "pending", fresh, 87);
  const rollback = await step(copy, previous, "rollback", fresh);
  assert.deepEqual(rollback, upgraded, "이전 판 복귀 중 변화");
  const resumed = await step(copy, current, "resume", fresh);
  assert.deepEqual(resumed, upgraded, "재전환 중 변화");
  const original = await step(origin, first, "inspect", fresh);
  assert.deepEqual(original, reference, "시험 원본이 변경됐습니다.");
}

await scratch.connect();
try {
  await exercise(false);
  await exercise(true);
  console.log("새 웍스·기존 웍스 전환과 복귀를 검증했습니다." + (consumer ? " 집계도 비교했습니다." : " 소비자 비교는 생략했습니다."));
} finally {
  await scratch.close();
}
