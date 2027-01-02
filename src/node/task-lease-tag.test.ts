// 판만 읽는 파일(판의 프로그램과 부트 비밀이 든 설정)의 이름과 오래된 잔재 정리 — 행위 1~4.
//  판이 그 파일을 읽고 지우는 것은 work-pane.test(N1 · N12 · N14)가 본다. 여기는 POSIX 전용이다(링크의 시각을 고친다).
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, utimesSync, lutimesSync, rmSync, symlinkSync, lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { taskLeaseFile, LEASE_STALE_MS, localTaskFs, TASK_SWEEP_LEASES_JS, prepareTaskDir } from "./tasks.js";

if (process.platform === "win32") {
  console.log("task-lease-tag.test: skip (win32)");
  process.exit(0);
}

const NAME = "pane.json";
const roots: string[] = [];
const mk = (): string => { const r = mkdtempSync(path.join(tmpdir(), "lease-tag-")); roots.push(r); return r; };
const past = (f: string, ms: number): void => { const t = new Date(Date.now() - ms); utimesSync(f, t, t); };

// 행위 1 — 띄울 때마다 뽑는 값이 다르면 경로가 다르고, 모두 작업 폴더 바로 아래에 있다. 이름이 같으면 함께 뜬 두 판 가운데 하나가 «없음» 으로 죽는다.
{
  const a = taskLeaseFile("/d", NAME, "0123456789abcdef"), b = taskLeaseFile("/d", NAME, "fedcba9876543210");
  assert.notEqual(a, b, "표지가 다른데 경로가 같다");
  for (const p of [a, b]) { assert.equal(path.dirname(p), "/d", "작업 폴더 바로 아래가 아니다"); assert.ok(path.basename(p).startsWith(".lease-"), "정리가 찾는 이름이 아니다"); }
}

// 행위 2 — sweepStaleLeases 는 dir 바로 아래의 오래된 `.lease-` 파일만 지운다.
const DAY = 24 * 3600 * 1000;
function sweepFixture(): { dir: string; old1: string; old2: string; old3: string; fresh: string; prompt: string; nested: string; leaseDir: string; leaseDirInner: string; link: string } {
  const root = mk();
  const dir = path.join(root, "t"); mkdirSync(dir);
  const old1 = path.join(dir, ".lease-X"); writeFileSync(old1, "1");
  const old2 = path.join(dir, `.lease-${"a".repeat(16)}-Y`); writeFileSync(old2, "2");
  //  쓰다 죽은 임시 파일(writeTaskSecret 의 tmp→rename 잔재) — `.lease-` 로 시작하므로 같은 규칙으로 치워져야 한다.
  const old3 = path.join(dir, `.lease-${"b".repeat(16)}-Y.${"c".repeat(24)}.tmp`); writeFileSync(old3, "t");
  const fresh = path.join(dir, ".lease-FRESH"); writeFileSync(fresh, "3");
  const prompt = path.join(dir, "prompt.txt"); writeFileSync(prompt, "p");
  const sub = path.join(dir, "sub"); mkdirSync(sub);
  const nested = path.join(sub, ".lease-NESTED"); writeFileSync(nested, "n");
  const leaseDir = path.join(dir, ".lease-DIR"); mkdirSync(leaseDir);
  const leaseDirInner = path.join(leaseDir, "inner"); writeFileSync(leaseDirInner, "i");
  for (const f of [old1, old2, old3, prompt, nested, leaseDirInner]) past(f, 10 * DAY);
  past(leaseDir, 10 * DAY);
  //  남이 공유 폴더에 심은 `.lease-` 링크 — 링크도 대상도 건드리지 않는다(오래됐어도).
  const link = path.join(dir, ".lease-LINK"); symlinkSync(prompt, link);
  const t = new Date(Date.now() - 10 * DAY); lutimesSync(link, t, t);
  return { dir, old1, old2, old3, fresh, prompt, nested, leaseDir, leaseDirInner, link };
}
{
  const x = sweepFixture();
  const n = await localTaskFs.sweepStaleLeases(x.dir, DAY);
  assert.equal(n, 3, "지운 수가 오래된 `.lease-` 파일 수와 다르다");
  assert.equal(existsSync(x.old1) || existsSync(x.old2) || existsSync(x.old3), false, "오래된 자격 파일·임시 잔재가 안 지워졌다");
  assert.ok(lstatSync(x.link).isSymbolicLink() && existsSync(x.prompt), "오래된 `.lease-` 링크를 지웠다(또는 대상을 지웠다)");
  assert.equal(existsSync(x.fresh), true, "막 쓴 자격 파일이 지워졌다");
  assert.equal(existsSync(x.prompt), true, "`.lease-` 로 시작하지 않는 파일이 지워졌다");
  assert.equal(existsSync(x.nested), true, "하위 디렉터리 안의 파일이 지워졌다");
  assert.equal(existsSync(x.leaseDir) && existsSync(x.leaseDirInner), true, "`.lease-` 로 시작하는 디렉터리가 지워졌다");
  assert.equal(await localTaskFs.sweepStaleLeases(path.join(x.dir, "없는-디렉터리"), DAY), 0, "없는 dir 은 0 이어야 한다");
}

// 행위 3 — TASK_SWEEP_LEASES_JS 도 같은 파일 집합을 지우고 같은 수를 낸다.
{
  const x = sweepFixture();
  const r = spawnSync(process.execPath, ["-e", TASK_SWEEP_LEASES_JS], {
    input: JSON.stringify({ dir: x.dir, olderThanMs: DAY }), encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout), 3, "스크립트가 낸 지운 수가 다르다");
  assert.equal(existsSync(x.old1) || existsSync(x.old2) || existsSync(x.old3), false, "오래된 자격 파일·임시 잔재가 안 지워졌다");
  assert.ok(lstatSync(x.link).isSymbolicLink(), "오래된 `.lease-` 링크를 지웠다");
  assert.equal(
    [x.fresh, x.prompt, x.nested, x.leaseDir, x.leaseDirInner].every((f) => existsSync(f)), true,
    "지우면 안 되는 대상이 지워졌다",
  );
  const none = spawnSync(process.execPath, ["-e", TASK_SWEEP_LEASES_JS], {
    input: JSON.stringify({ dir: path.join(x.dir, "없는-디렉터리"), olderThanMs: DAY }), encoding: "utf8",
  });
  assert.equal(JSON.parse(none.stdout), 0, "없는 dir 은 0 이어야 한다");
}

// 행위 4 — prepareTaskDir 는 같은 작업 폴더의 오래된 `.lease-*` 만 치운다.
{
  const root = mk();
  const baseWs = path.join(root, "base"); const shared = path.join(root, "shared");
  mkdirSync(baseWs); mkdirSync(shared);
  const taskId = 4422;
  const dir = path.join(baseWs, ".lively-task", String(taskId));
  mkdirSync(dir, { recursive: true });
  const old = path.join(dir, `.lease-${NAME}`); writeFileSync(old, "x");
  const fresh = path.join(dir, `.lease-${"c".repeat(16)}-${NAME}`); writeFileSync(fresh, "y");
  past(old, LEASE_STALE_MS + 60_000);
  await prepareTaskDir(baseWs, shared, taskId);
  assert.equal(existsSync(old), false, "오래된 자격 파일이 prepareTaskDir 뒤에도 남았다");
  assert.equal(existsSync(fresh), true, "막 쓴 자격 파일이 prepareTaskDir 에 지워졌다");
}

for (const r of roots) rmSync(r, { recursive: true, force: true });
console.log("task-lease-tag.test: ok");
