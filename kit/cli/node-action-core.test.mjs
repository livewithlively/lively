#!/usr/bin/env node
// 노드 작업 러너 storage.evict@1(#6097) — 사양의 엣지 표(P·R·L·E·V·C·S)를 행마다 하나 이상.
//  가짜 git 이 아니라 **임시 폴더의 진짜 git 저장소**로 돈다 — «gitignored ∩ 파생물» 판정을 실제 `git clean -Xdn` 이 하게.
//  단언은 문구가 아니라 부작용(파일이 남았나 · 지워졌나 · 호출 수)으로 한다.
//  실행: node kit/cli/node-action-core.test.mjs
import test from "node:test";
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { offlineLivelyEnv } from "../testlib/os-sandbox.mjs";

//  POSIX 전용 — 노드 작업은 윈도우에서 내세우지도 돌지도 않는다(lively.mjs cmdNodeAction · agent probeActionCaps). 작업 중 판정에
//   tmux · lsof 가 필요하고, 시험은 심링크 · git clean 출력의 경로 모양에 기댄다.
if (process.platform === "win32") { console.log("skip — 노드 작업은 POSIX 전용"); process.exit(0); }

const HERE = path.dirname(fileURLToPath(import.meta.url));
const nac = await import(pathToFileURL(path.join(HERE, "node-action-core.mjs")));
const core = await import(pathToFileURL(path.join(HERE, "workspace-reclaim-core.mjs")));
const pExec = promisify(execFile);
const GB = 1e9;
const DAY = 86_400_000;

// ── P · R · L : 순수 ─────────────────────────────────────────────────────────
test("[P1] mode 없음·모름 → null", () => {
  assert.equal(nac.normalizeEvictParams({}, 100 * GB), null);
  assert.equal(nac.normalizeEvictParams({ mode: "nuke" }, 100 * GB), null);
});
test("[P2] apply_plan · plan_task_id 없음 → null", () => assert.equal(nac.normalizeEvictParams({ mode: "apply_plan" }, 100 * GB), null));
test("[P3] 100GB 디스크 기본 = 시작 10GB · 목표 20GB(비례)", () => {
  const p = nac.normalizeEvictParams({ mode: "auto" }, 100 * GB);
  assert.equal(p.pressureFreeBytes, 10 * GB); assert.equal(p.targetFreeBytes, 20 * GB);
});
test("[P4] 1TB 디스크 기본 = 시작 20GB · 목표 40GB(상한)", () => {
  const p = nac.normalizeEvictParams({ mode: "auto" }, 1000 * GB);
  assert.equal(p.pressureFreeBytes, 20 * GB); assert.equal(p.targetFreeBytes, 40 * GB);
});
test("[P5] 목표 < 시작 → 목표 = 시작", () => {
  const p = nac.normalizeEvictParams({ mode: "auto", pressure_free_gb: 30, target_free_gb: 10 }, 1000 * GB);
  assert.equal(p.targetFreeBytes, 30 * GB);
});
test("[P6·I11] idle_days 정해 두지 않음 · 범위 밖 → null(회차마다 남은 공간으로) · 1~365 → 그 값", () => {
  assert.equal(nac.normalizeEvictParams({ mode: "auto" }, GB).idleDays, null);
  assert.equal(nac.normalizeEvictParams({ mode: "auto", idle_days: 0 }, GB).idleDays, null);
  assert.equal(nac.normalizeEvictParams({ mode: "auto", idle_days: 400 }, GB).idleDays, null);
  assert.equal(nac.normalizeEvictParams({ mode: "auto", idle_days: 7 }, GB).idleDays, 7);
});

const reflogLine = (sec, msg = "commit: x") => `${"0".repeat(40)} ${"1".repeat(40)} A <a@b.c> ${sec} +0900\t${msg}`;
test("[R1] reflog 여러 줄 → 마지막 줄 시각", () => {
  assert.equal(nac.reflogLastEntryMs([reflogLine(1700000000), reflogLine(1700000500)].join("\n") + "\n"), 1700000500 * 1000);
});
test("[R2] reflog 빈 문자열 → null", () => assert.equal(nac.reflogLastEntryMs(""), null));
test("[R3] reflog 형식 깨짐 → null", () => assert.equal(nac.reflogLastEntryMs("garbage\nmore garbage"), null));

const NOW = 1_800_000_000_000;
const alive = () => true;
test("[L1] 낡은 잠금 — 죽은 pid · 다른 부팅 · 오래됨 · holder 없음", () => {
  const h = { pid: 10, bootAt: 5, taskId: 1, at: NOW - 1000 };
  assert.equal(nac.lockIsStale(h, { now: NOW, bootAt: 5, isAlive: () => false }), true);
  assert.equal(nac.lockIsStale(h, { now: NOW, bootAt: 9, isAlive: alive }), true);   // 2분 넘게 다른 부팅(±1 은 같은 부팅 — L6)
  assert.equal(nac.lockIsStale({ ...h, at: NOW - nac.LOCK_MAX_AGE_MS - 1 }, { now: NOW, bootAt: 5, isAlive: alive }), true);
  assert.equal(nac.lockIsStale(null, { now: NOW, bootAt: 5, isAlive: alive }), true);
});
test("[L2] 살아 있음 · 같은 부팅 · 최근 → 안 낡음", () => {
  assert.equal(nac.lockIsStale({ pid: 10, bootAt: 5, taskId: 1, at: NOW - 1000 }, { now: NOW, bootAt: 5, isAlive: alive }), false);
});
test("[L3·L4·L5] 잠금 — 둘째는 실패 · 낡으면 탈취 · release 는 내 것만", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "na-lock-"));
  const f = path.join(dir, "x.lock");
  try {
    const a = await nac.acquireMachineLock(f, { taskId: 1, now: NOW, pid: 100, bootAt: 5, isAlive: alive });
    assert.equal(a.ok, true);
    const b = await nac.acquireMachineLock(f, { taskId: 2, now: NOW, pid: 200, bootAt: 5, isAlive: alive });
    assert.equal(b.ok, false); assert.equal(b.holder.taskId, 1);
    const c = await nac.acquireMachineLock(f, { taskId: 3, now: NOW, pid: 300, bootAt: 5, isAlive: (pid) => pid !== 100 });
    assert.equal(c.ok, true, "죽은 주인의 잠금은 탈취한다");
    await a.release();   // 이미 남(3)의 잠금이다 — 지우면 안 된다
    assert.equal(JSON.parse(fs.readFileSync(f, "utf8")).taskId, 3);
    await c.release();
    assert.equal(fs.existsSync(f), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ── E · V · C · S : 진짜 git 저장소로 ─────────────────────────────────────────
//  자식 git 은 이 머신의 라이블리 신원·게이트웨이를 물려받지 않는다(offlineLivelyEnv — test-isolation R6).
const GIT_ENV = { ...process.env, ...offlineLivelyEnv(), GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", GIT_OPTIONAL_LOCKS: "0" };
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe", env: GIT_ENV });
const oldSec = (days) => Math.floor((Date.now() - days * DAY) / 1000);

/** 레포 하나: .gitignore(node_modules · dist · .env · cache-x) + 커밋 + 파생물 · 보호 · 미분류 파일. */
function makeRepo(dir, { idleDays = 10, reflogFileFresh = false, trackedNodeModules = false } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  sh(dir, "init", "-q");
  fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules/\ndist/\n.env\ncache-x/\n");
  fs.writeFileSync(path.join(dir, "package-lock.json"), "{}");
  if (trackedNodeModules) { fs.mkdirSync(path.join(dir, "vendor-nm", "node_modules"), { recursive: true }); fs.writeFileSync(path.join(dir, "vendor-nm", "node_modules", "k.js"), "x"); sh(dir, "add", "-f", "vendor-nm"); }
  sh(dir, "add", ".gitignore", "package-lock.json");
  sh(dir, "commit", "-qm", "init");
  fs.mkdirSync(path.join(dir, "node_modules", "pkg"), { recursive: true });
  fs.writeFileSync(path.join(dir, "node_modules", "pkg", "i.js"), "x".repeat(2048));
  fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
  fs.writeFileSync(path.join(dir, "dist", "o.js"), "y".repeat(1024));
  fs.writeFileSync(path.join(dir, ".env"), "SECRET=1");
  fs.mkdirSync(path.join(dir, "cache-x"), { recursive: true });
  fs.writeFileSync(path.join(dir, "cache-x", "c"), "z");
  //  «마지막 사용» 을 과거로 — reflog 내용 · 관리 파일 · 폴더 시각.
  const gitDir = path.join(dir, ".git");
  const t = Date.now() / 1000 - idleDays * 86400;
  fs.writeFileSync(path.join(gitDir, "logs", "HEAD"), reflogLine(oldSec(idleDays)) + "\n");
  for (const f of [path.join(gitDir, "index"), path.join(gitDir, "HEAD")]) fs.utimesSync(f, t, t);
  if (!reflogFileFresh) fs.utimesSync(path.join(gitDir, "logs", "HEAD"), t, t);   // E6: 파일 시각만 방금(정비가 갱신한 꼴)
  fs.utimesSync(dir, t, t);
  return dir;
}

async function fixture(build) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "na-evict-"));
  const root = fs.realpathSync(path.join(base));
  const project = path.join(root, "project");
  fs.mkdirSync(project, { recursive: true });
  const runs = path.join(root, "state", "storage.evict", "runs");
  fs.mkdirSync(runs, { recursive: true });
  const ctx = { root, project, runs, base, calls: { active: 0, plan: [] } };
  build(ctx);
  return ctx;
}

function deps(ctx, over = {}) {
  const ops = core.createReclaim({ exec: (f, a, o = {}) => pExec(f, a, { ...o, env: { ...GIT_ENV, ...(o.env ?? {}) } }) });
  const planReclaim = async (wt, opts) => { ctx.calls.plan.push(wt); return ops.planReclaim(wt, opts); };
  const lines = [];
  return {
    params: { v: 1, mode: "auto", pressure_free_gb: 20, target_free_gb: 40 }, taskId: 77,
    roots: [ctx.project], runsRoot: ctx.runs, runDir: path.join(ctx.runs, "77"),
    lockFile: path.join(ctx.root, "state", "locks", "evict.lock"), reserveFile: path.join(ctx.root, "state", ".reserve"),
    ops: { ...ops, planReclaim }, core,
    gitDirOf: async (wt) => (await pExec("git", ["rev-parse", "--absolute-git-dir"], { cwd: wt, env: GIT_ENV })).stdout.trim(),
    collectActive: async () => { ctx.calls.active++; return []; },
    disk: async () => ({ totalBytes: 1000 * GB, freeBytes: 5 * GB }),   // 압박(시작 20GB 아래)
    emit: (l) => lines.push(l), lines,
    now: () => Date.now(), pid: process.pid, bootAt: 1, isAlive: () => true,
    ...over,
  };
}
const exists = (p) => fs.existsSync(p);
const cleanup = (ctx) => fs.rmSync(ctx.base, { recursive: true, force: true });

test("[E1] 자동 · 남은 공간 ≥ 시작 기준 → no_pressure · 작업 중 판정 0회 · 계획 0회", async () => {
  const ctx = await fixture((c) => makeRepo(path.join(c.project, "1", "repo")));
  try {
    const r = await nac.runStorageEvict(deps(ctx, { disk: async () => ({ totalBytes: 1000 * GB, freeBytes: 50 * GB }) }));
    assert.equal(r.outcome, "no_pressure");
    assert.equal(ctx.calls.active, 0); assert.equal(ctx.calls.plan.length, 0);
    assert.ok(exists(path.join(ctx.project, "1", "repo", "node_modules")));
  } finally { cleanup(ctx); }
});

test("[E2] 스캔 때 작업 중 판정 실패(그 뒤는 성공해도) → activity_unknown · 아무것도 안 지움", async () => {
  const ctx = await fixture((c) => makeRepo(path.join(c.project, "1", "repo")));
  try {
    let n = 0;
    //  첫 판정만 실패 — 빈 목록으로 진행(fail-open)하면 다음 판정이 성공해 지워 버린다. 첫 실패에서 멈춰야 한다.
    const r = await nac.runStorageEvict(deps(ctx, { collectActive: async () => { if (++n === 1) throw new Error("tmux 조회 실패"); return []; } }));
    assert.equal(r.outcome, "activity_unknown");
    assert.ok(exists(path.join(ctx.project, "1", "repo", "node_modules")));
  } finally { cleanup(ctx); }
});

test("[E2b] 지우기 직전 판정 실패 → activity_unknown · 그 뒤는 안 지움", async () => {
  const ctx = await fixture((c) => makeRepo(path.join(c.project, "1", "repo")));
  try {
    let n = 0;
    const r = await nac.runStorageEvict(deps(ctx, { collectActive: async () => { if (++n >= 2) throw new Error("lsof 실패"); return []; } }));
    assert.equal(r.outcome, "activity_unknown");
    assert.ok(exists(path.join(ctx.project, "1", "repo", "node_modules")));
  } finally { cleanup(ctx); }
});

test("[E3·E4·E5·E6·E8·E9] 자동 · 압박 — 쉬는 것의 파생물만 지운다", async () => {
  const ctx = await fixture((c) => {
    makeRepo(path.join(c.project, "idle", "repo"));                         // E3 지워질 것
    makeRepo(path.join(c.project, "fresh", "repo"), { idleDays: 0 });       // E4 최근
    makeRepo(path.join(c.project, "busy", "repo"));                         // E5 작업 중
    makeRepo(path.join(c.project, "gcd", "repo"), { reflogFileFresh: true }); // E6 reflog 파일 시각만 방금
    makeRepo(path.join(c.project, "trk", "repo"), { trackedNodeModules: true }); // E8 추적되는 node_modules 디렉터리
  });
  const busy = path.join(ctx.project, "busy", "repo");
  try {
    const d = deps(ctx, { collectActive: async () => { ctx.calls.active++; return [path.join(busy, "src")]; } });
    const r = await nac.runStorageEvict(d);
    assert.equal(r.outcome, "done", JSON.stringify(r));
    const P = (...x) => path.join(ctx.project, ...x);
    // E3
    assert.equal(exists(P("idle", "repo", "node_modules")), false, "쉬는 wt 의 node_modules 는 지워진다");
    assert.equal(exists(P("idle", "repo", "dist")), false);
    // E9 — 보호·미분류는 남는다
    assert.ok(exists(P("idle", "repo", ".env")), ".env 는 보호");
    assert.ok(exists(P("idle", "repo", "cache-x")), "알 수 없는 무시 파일은 미분류로 남는다");
    assert.ok(exists(P("idle", "repo", "package-lock.json")) && exists(P("idle", "repo", ".gitignore")), "추적 파일은 그대로");
    // E4
    assert.ok(exists(P("fresh", "repo", "node_modules")), "최근에 쓴 wt 는 남는다");
    // E5
    assert.ok(exists(P("busy", "repo", "node_modules")), "작업 중 wt 는 남는다");
    assert.equal(ctx.calls.plan.includes(busy), false, "작업 중 wt 엔 계획(git)도 안 부른다");
    // E6
    assert.equal(exists(P("gcd", "repo", "node_modules")), false, "reflog 파일 시각이 아니라 내용으로 본다");
    // E8
    assert.ok(exists(P("trk", "repo", "vendor-nm", "node_modules", "k.js")), "추적되는 node_modules 는 남는다");
    // 기록
    const ev = JSON.parse(fs.readFileSync(path.join(ctx.runs, "77", "evicted.json"), "utf8"));
    assert.ok(ev.evicted.some((e) => e.worktree === P("idle", "repo") && e.removed.includes("node_modules")), JSON.stringify(ev));
    const mk = JSON.parse(fs.readFileSync(P("idle", ".lively", "evictions.json"), "utf8"));
    assert.equal(mk.evictions.at(-1).restore, "npm ci");
    // 결과 줄엔 경로가 없다
    assert.equal(JSON.stringify(r).includes(ctx.project), false, "결과 줄에 경로가 실리면 안 된다");
    assert.equal(JSON.stringify(d.lines).includes(ctx.project), false, "진행 줄에도 경로가 없다");
    assert.ok(r.freed_bytes > 0 && r.skip_counts.active === 1 && r.skip_counts.fresh >= 1, JSON.stringify(r));
    // 휴지통이 비었다
    assert.deepEqual(fs.readdirSync(path.join(ctx.project, nac.TRASH_DIR)), []);
  } finally { cleanup(ctx); }
});

test("[E7] 지우기 직전 작업 중이 되면 남긴다(TOCTOU)", async () => {
  const ctx = await fixture((c) => makeRepo(path.join(c.project, "1", "repo")));
  const wt = path.join(ctx.project, "1", "repo");
  try {
    let n = 0;
    const r = await nac.runStorageEvict(deps(ctx, { collectActive: async () => (++n === 1 ? [] : [wt]) }));
    assert.equal(r.outcome, "done");
    assert.ok(exists(path.join(wt, "node_modules")), "두 번째 판정에서 작업 중 → 남는다");
    assert.ok(n >= 2, "지우기 직전에 다시 물었다");
  } finally { cleanup(ctx); }
});

test("[V1·V2] 미리보기는 계획만 · 그 계획으로 적용하면 계획의 것만 지운다", async () => {
  const ctx = await fixture((c) => { makeRepo(path.join(c.project, "a", "repo")); });
  const wt = path.join(ctx.project, "a", "repo");
  try {
    const pv = await nac.runStorageEvict(deps(ctx, { params: { v: 1, mode: "preview" }, taskId: 10, runDir: path.join(ctx.runs, "10") }));
    assert.equal(pv.outcome, "done");
    assert.ok(exists(path.join(wt, "node_modules")), "미리보기는 지우지 않는다");
    const plan = JSON.parse(fs.readFileSync(path.join(ctx.runs, "10", "plan.json"), "utf8"));
    assert.equal(plan.picks.length, 1);
    // 계획에서 dist 만 남기고 적용(사람이 고른 것만)
    plan.picks[0].rels = plan.picks[0].rels.filter((x) => x.rel.startsWith("dist"));
    fs.writeFileSync(path.join(ctx.runs, "10", "plan.json"), JSON.stringify(plan));
    const ap = await nac.runStorageEvict(deps(ctx, { params: { v: 1, mode: "apply_plan", plan_task_id: 10 }, taskId: 11, runDir: path.join(ctx.runs, "11") }));
    assert.equal(ap.outcome, "done", JSON.stringify(ap));
    assert.equal(exists(path.join(wt, "dist")), false, "계획의 dist 는 지워진다");
    assert.ok(exists(path.join(wt, "node_modules")), "계획에서 뺀 node_modules 는 남는다");
  } finally { cleanup(ctx); }
});

test("[V3] 계획이 31분 묵음 → plan_stale · 안 지움", async () => {
  const ctx = await fixture((c) => makeRepo(path.join(c.project, "a", "repo")));
  try {
    await nac.runStorageEvict(deps(ctx, { params: { v: 1, mode: "preview" }, taskId: 10, runDir: path.join(ctx.runs, "10") }));
    const later = Date.now() + 31 * 60_000;
    const ap = await nac.runStorageEvict(deps(ctx, { params: { v: 1, mode: "apply_plan", plan_task_id: 10 }, taskId: 11, runDir: path.join(ctx.runs, "11"), now: () => later }));
    assert.equal(ap.outcome, "plan_stale");
    assert.ok(exists(path.join(ctx.project, "a", "repo", "node_modules")));
  } finally { cleanup(ctx); }
});

test("[V4] 다른 실행이 잠금을 쥠 → locked · 안 지움", async () => {
  const ctx = await fixture((c) => makeRepo(path.join(c.project, "a", "repo")));
  try {
    const d = deps(ctx);
    const held = await nac.acquireMachineLock(d.lockFile, { taskId: 5, now: Date.now(), pid: 999999, bootAt: 1, isAlive: () => true });
    assert.equal(held.ok, true);
    const r = await nac.runStorageEvict(d);
    assert.equal(r.outcome, "locked"); assert.equal(r.holder_task, 5);
    assert.ok(exists(path.join(ctx.project, "a", "repo", "node_modules")));
  } finally { cleanup(ctx); }
});

test("[C1] 고른 게 없던 자동 스캔 뒤 디스크가 그대로면 → cached · 계획 0회", async () => {
  const ctx = await fixture((c) => makeRepo(path.join(c.project, "a", "repo"), { idleDays: 0 }));   // 최근 — 고를 게 없다
  try {
    const r1 = await nac.runStorageEvict(deps(ctx));
    assert.equal(r1.outcome, "done"); assert.equal(r1.picked_bytes, 0);
    ctx.calls.plan.length = 0;
    const r2 = await nac.runStorageEvict(deps(ctx, { taskId: 78, runDir: path.join(ctx.runs, "78") }));
    assert.equal(r2.cached, true, JSON.stringify(r2));
    assert.equal(ctx.calls.plan.length, 0);
  } finally { cleanup(ctx); }
});

test("[S1] 예비 파일 — 시작 때 지우고 끝날 때 64MB 로 다시 만든다(넉넉할 때)", async () => {
  const ctx = await fixture((c) => makeRepo(path.join(c.project, "a", "repo"), { idleDays: 0 }));
  try {
    const d = deps(ctx);
    fs.mkdirSync(path.dirname(d.reserveFile), { recursive: true });
    fs.writeFileSync(d.reserveFile, "old");
    let seenAtScan = null;
    const r = await nac.runStorageEvict({ ...d, collectActive: async () => { seenAtScan = exists(d.reserveFile); return []; } });
    assert.equal(r.outcome, "done");
    assert.equal(seenAtScan, false, "판을 도는 동안엔 예비가 없다(그 자리를 쓴다)");
    assert.equal(fs.statSync(d.reserveFile).size, nac.RESERVE_BYTES);
  } finally { cleanup(ctx); }
});

// ── 검토 지적 반영(심링크 · 잠금 · 캐시) ────────────────────────────────────────
test("[E10] 레포 자리가 심링크(루트 밖 실제 저장소) → 그 저장소는 안 건드린다 · 같은 회차의 보통 워크트리는 지운다", async () => {
  const ctx = await fixture((c) => {
    makeRepo(path.join(c.root, "outside", "real"));
    fs.mkdirSync(path.join(c.project, "9"), { recursive: true });
    fs.symlinkSync(path.join(c.root, "outside", "real"), path.join(c.project, "9", "repo"));
    makeRepo(path.join(c.project, "1", "repo"));   // 대조군
  });
  try {
    const r = await nac.runStorageEvict(deps(ctx));
    assert.equal(r.outcome, "done", JSON.stringify(r));
    assert.ok(exists(path.join(ctx.root, "outside", "real", "node_modules")), "루트 밖 실제 저장소의 파생물은 남는다");
    assert.equal(exists(path.join(ctx.project, "1", "repo", "node_modules")), false, "대조군 — 보통 워크트리는 지워진다(회차가 실제로 돌았다)");
  } finally { cleanup(ctx); }
});

test("[E11] 프로젝트 폴더 자체가 심링크(루트 밖) → 따라가지 않는다", async () => {
  const ctx = await fixture((c) => {
    makeRepo(path.join(c.root, "outside2", "p", "repo"));
    fs.symlinkSync(path.join(c.root, "outside2", "p"), path.join(c.project, "77"));
  });
  try {
    const r = await nac.runStorageEvict(deps(ctx));
    assert.equal(r.outcome, "done");
    assert.ok(exists(path.join(ctx.root, "outside2", "p", "repo", "node_modules")));
  } finally { cleanup(ctx); }
});

test("[E12] 세션이 심링크 별칭 경로로 들어가 있다 → 작업 중으로 본다", async () => {
  const ctx = await fixture((c) => {
    makeRepo(path.join(c.project, "1", "repo"));
    fs.mkdirSync(path.join(c.project, "1", "repo", "src"), { recursive: true });
    fs.symlinkSync(path.join(c.project, "1", "repo"), path.join(c.root, "alias"));
  });
  try {
    const r = await nac.runStorageEvict(deps(ctx, { collectActive: async () => [path.join(ctx.root, "alias", "src")] }));
    assert.equal(r.outcome, "done");
    assert.ok(exists(path.join(ctx.project, "1", "repo", "node_modules")), "별칭 경로로 들어간 세션도 작업 중이다");
    assert.equal(r.skip_counts.active, 1, JSON.stringify(r.skip_counts));
  } finally { cleanup(ctx); }
});

test("[V5] 미리보기 뒤 워크트리 자리가 심링크로 바뀜(실제는 루트 밖) → 적용이 안 건드린다", async () => {
  const ctx = await fixture((c) => makeRepo(path.join(c.project, "a", "repo")));
  const wt = path.join(ctx.project, "a", "repo");
  try {
    await nac.runStorageEvict(deps(ctx, { params: { v: 1, mode: "preview" }, taskId: 10, runDir: path.join(ctx.runs, "10") }));
    const moved = path.join(ctx.root, "elsewhere");
    fs.renameSync(wt, moved);
    fs.symlinkSync(moved, wt);
    const ap = await nac.runStorageEvict(deps(ctx, { params: { v: 1, mode: "apply_plan", plan_task_id: 10 }, taskId: 11, runDir: path.join(ctx.runs, "11") }));
    assert.equal(ap.outcome, "done", JSON.stringify(ap));
    assert.ok(exists(path.join(moved, "node_modules")), "옮겨 간 실제 저장소의 파생물은 남는다");
    assert.equal(ap.freed_bytes, 0);
  } finally { cleanup(ctx); }
});

test("[L6] 부팅 시각 1분 흔들림은 같은 부팅 · 2분 이상은 재부팅", () => {
  const h = { pid: 10, bootAt: 100, taskId: 1, at: NOW - 1000 };
  assert.equal(nac.lockIsStale(h, { now: NOW, bootAt: 101, isAlive: alive }), false);
  assert.equal(nac.lockIsStale(h, { now: NOW, bootAt: 99, isAlive: alive }), false);
  assert.equal(nac.lockIsStale(h, { now: NOW, bootAt: 102, isAlive: alive }), true);
});

test("[L7] 낡은 잠금을 본 뒤 그 사이 남이 새 잠금으로 탈취했으면 → 치우지 않는다(둘 다 잡지 않는다)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "na-lock7-"));
  const f = path.join(dir, "x.lock");
  try {
    fs.writeFileSync(f, JSON.stringify({ pid: 1, bootAt: 5, taskId: 1, at: NOW }));   // 죽은 주인
    const fresh = JSON.stringify({ pid: 2, bootAt: 5, taskId: 2, at: NOW });
    //  낡음 판정(isAlive) 바로 그 순간 다른 실행이 탈취를 끝냈다고 꾸민다.
    const r = await nac.acquireMachineLock(f, { taskId: 3, now: NOW, pid: 3, bootAt: 5,
      isAlive: (pid) => { if (pid === 1) { fs.writeFileSync(f, fresh); return false; } return true; } });
    assert.equal(r.ok, false, "늦은 쪽은 물러난다");
    assert.equal(fs.readFileSync(f, "utf8"), fresh, "남이 막 잡은 잠금은 그대로");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("[L8] 탈취 표가 살아 있으면 → 물러난다 · 1분 넘게 묵은 표 → 치우고 탈취", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "na-lock8-"));
  const f = path.join(dir, "x.lock");
  try {
    fs.writeFileSync(f, JSON.stringify({ pid: 1, bootAt: 5, taskId: 1, at: NOW }));   // 죽은 주인
    fs.writeFileSync(f + ".takeover", "");
    const a = await nac.acquireMachineLock(f, { taskId: 3, now: NOW, pid: 3, bootAt: 5, isAlive: () => false });
    assert.equal(a.ok, false, "다른 실행이 탈취 중이면 물러난다");
    const old = (Date.now() - 2 * 60_000) / 1000;
    fs.utimesSync(f + ".takeover", old, old);
    const b = await nac.acquireMachineLock(f, { taskId: 4, now: NOW, pid: 4, bootAt: 5, isAlive: (p) => p === 4 });
    assert.equal(b.ok, true, "탈취하다 죽은 실행의 표는 치우고 탈취한다");
    assert.equal(JSON.parse(fs.readFileSync(f, "utf8")).taskId, 4);
    assert.equal(fs.existsSync(f + ".takeover"), false, "탈취 표는 남기지 않는다");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("[C2] 고른 게 없던 까닭에 «작업 중» 이 섞였으면 캐시는 1시간만 — 그 뒤 쉬게 된 워크트리를 지운다", async () => {
  const ctx = await fixture((c) => makeRepo(path.join(c.project, "a", "repo")));
  const wt = path.join(ctx.project, "a", "repo");
  try {
    let t = Date.now();
    const r1 = await nac.runStorageEvict(deps(ctx, { now: () => t, collectActive: async () => [wt] }));
    assert.equal(r1.picked_bytes, 0); assert.equal(r1.skip_counts.active, 1, JSON.stringify(r1));
    t += 61 * 60_000;
    const r2 = await nac.runStorageEvict(deps(ctx, { now: () => t, taskId: 78, runDir: path.join(ctx.runs, "78") }));
    assert.notEqual(r2.cached, true, "1시간 넘으면 다시 훑는다");
    assert.equal(exists(path.join(wt, "node_modules")), false, "쉬게 된 워크트리를 이번에 지운다");
  } finally { cleanup(ctx); }
});

// ── I: 쉬는 기간을 남은 공간으로(#6183 · 대표 2026-12-15 «3일 너무 보수적» → 시작 기준 아래 1일 · 그 절반 아래 6시간) ──
test("[I12] idleDaysFor — 시작 기준 이상 3일 · 아래 1일 · 절반 아래 6시간 · 정확히 절반은 1일", () => {
  assert.equal(nac.idleDaysFor(20 * GB, 20 * GB), 3);
  assert.equal(nac.idleDaysFor(50 * GB, 20 * GB), 3);
  assert.equal(nac.idleDaysFor(19.9 * GB, 20 * GB), 1);
  assert.equal(nac.idleDaysFor(10 * GB, 20 * GB), 1);
  assert.equal(nac.idleDaysFor(9.99 * GB, 20 * GB), 0.25);
  assert.equal(nac.idleDaysFor(0, 20 * GB), 0.25);
});

const diskAt = (freeGb, totalGb = 1000) => async () => ({ totalBytes: totalGb * GB, freeBytes: freeGb * GB });
const nm = (ctx, name) => exists(path.join(ctx.project, name, "repo", "node_modules"));

test("[I1·I2·I9] 남은 15GB(시작 20GB 아래) · 정해 둔 기간 없음 → 1일: 2일 쉰 것은 지우고 12시간 쉰 것은 남긴다 · idle_hours 24", async () => {
  const ctx = await fixture((c) => { makeRepo(path.join(c.project, "d2", "repo"), { idleDays: 2 }); makeRepo(path.join(c.project, "h12", "repo"), { idleDays: 0.5 }); });
  try {
    const r = await nac.runStorageEvict(deps(ctx, { disk: diskAt(15) }));
    assert.equal(r.outcome, "done", JSON.stringify(r));
    assert.equal(nm(ctx, "d2"), false, "2일 쉰 것은 지운다");
    assert.equal(nm(ctx, "h12"), true, "12시간 쉰 것은 남는다");
    assert.equal(r.idle_hours, 24);
  } finally { cleanup(ctx); }
});

test("[I3·I4·I9] 남은 5GB(시작의 절반 아래 · 심각) → 6시간: 12시간 쉰 것은 지우고 3시간 쉰 것은 남긴다 · idle_hours 6", async () => {
  const ctx = await fixture((c) => { makeRepo(path.join(c.project, "h12", "repo"), { idleDays: 0.5 }); makeRepo(path.join(c.project, "h3", "repo"), { idleDays: 0.125 }); });
  try {
    const r = await nac.runStorageEvict(deps(ctx, { disk: diskAt(5) }));
    assert.equal(r.outcome, "done", JSON.stringify(r));
    assert.equal(nm(ctx, "h12"), false, "12시간 쉰 것은 지운다");
    assert.equal(nm(ctx, "h3"), true, "3시간 쉰 것은 남는다");
    assert.equal(r.idle_hours, 6);
  } finally { cleanup(ctx); }
});

test("[I5] 경계 — 남은 정확히 10GB(절반)는 심각이 아니다 → 1일: 12시간 쉰 것은 남는다", async () => {
  const ctx = await fixture((c) => makeRepo(path.join(c.project, "h12", "repo"), { idleDays: 0.5 }));
  try {
    const r = await nac.runStorageEvict(deps(ctx, { disk: diskAt(10) }));
    assert.equal(nm(ctx, "h12"), true);
    assert.equal(r.idle_hours, 24);
  } finally { cleanup(ctx); }
});

test("[I6] 경계 — 남은 정확히 20GB(시작 기준)는 압박이 아니다 → no_pressure", async () => {
  const ctx = await fixture((c) => makeRepo(path.join(c.project, "d2", "repo"), { idleDays: 2 }));
  try {
    const r = await nac.runStorageEvict(deps(ctx, { disk: diskAt(20) }));
    assert.equal(r.outcome, "no_pressure");
    assert.equal(nm(ctx, "d2"), true);
  } finally { cleanup(ctx); }
});

test("[I7·I9] 정해 둔 쉬는 기간(3일)은 심각해도 그대로 — 2일 쉰 것은 남는다 · idle_hours 72", async () => {
  const ctx = await fixture((c) => makeRepo(path.join(c.project, "d2", "repo"), { idleDays: 2 }));
  try {
    const r = await nac.runStorageEvict(deps(ctx, { disk: diskAt(5), params: { v: 1, mode: "auto", pressure_free_gb: 20, target_free_gb: 40, idle_days: 3 } }));
    assert.equal(nm(ctx, "d2"), true);
    assert.equal(r.idle_hours, 72);
  } finally { cleanup(ctx); }
});

test("[I8] 작업 중 워크트리는 심각해도 남는다", async () => {
  const ctx = await fixture((c) => makeRepo(path.join(c.project, "busy", "repo"), { idleDays: 2 }));
  const busy = path.join(ctx.project, "busy", "repo");
  try {
    await nac.runStorageEvict(deps(ctx, { disk: diskAt(5), collectActive: async () => { ctx.calls.active++; return [busy]; } }));
    assert.equal(nm(ctx, "busy"), true);
    assert.equal(ctx.calls.plan.includes(busy), false);
  } finally { cleanup(ctx); }
});

test("[I10] 스캔 캐시 — 앞 회차(1일 · 고른 것 0) 뒤 심각으로 내려가면(변화 1GB 미만) 다시 훑어 6시간으로 고른다", async () => {
  const ctx = await fixture((c) => makeRepo(path.join(c.project, "h12", "repo"), { idleDays: 0.5 }));
  try {
    const r1 = await nac.runStorageEvict(deps(ctx, { disk: diskAt(10.2) }));
    assert.equal(nm(ctx, "h12"), true, "1일 기준에선 남는다");
    assert.equal(r1.idle_hours, 24);
    const r2 = await nac.runStorageEvict(deps(ctx, { disk: diskAt(9.8), taskId: 78, runDir: path.join(ctx.runs, "78") }));
    assert.notEqual(r2.cached, true, "쉬는 기간이 바뀌었으니 캐시를 쓰지 않는다");
    assert.equal(nm(ctx, "h12"), false, "6시간 기준으로 다시 훑어 지운다");
  } finally { cleanup(ctx); }
});

test("[I13] 작은 디스크(총 50GB → 시작 5GB · 절반 2.5GB) · 남은 2GB → 6시간: 12시간 쉰 것은 지운다", async () => {
  const ctx = await fixture((c) => makeRepo(path.join(c.project, "h12", "repo"), { idleDays: 0.5 }));
  try {
    const r = await nac.runStorageEvict(deps(ctx, { disk: diskAt(2, 50), params: { v: 1, mode: "auto" } }));
    assert.equal(r.outcome, "done", JSON.stringify(r));
    assert.equal(nm(ctx, "h12"), false);
    assert.equal(r.idle_hours, 6);
  } finally { cleanup(ctx); }
});

test("[I14] 미리보기 · 압박 없음(남은 50GB) · 정해 둔 기간 없음 → 3일: 2일 쉰 것은 고르지 않는다", async () => {
  const ctx = await fixture((c) => makeRepo(path.join(c.project, "d2", "repo"), { idleDays: 2 }));
  try {
    const r = await nac.runStorageEvict(deps(ctx, { disk: diskAt(50), params: { v: 1, mode: "preview" }, taskId: 10, runDir: path.join(ctx.runs, "10") }));
    assert.equal(r.outcome, "done", JSON.stringify(r));
    const plan = JSON.parse(fs.readFileSync(path.join(ctx.runs, "10", "plan.json"), "utf8"));
    assert.equal(plan.picks.length, 0);
    assert.equal(r.idle_hours, 72);
  } finally { cleanup(ctx); }
});
