// 기록만 남은 대화를 이 컴퓨터에서 이어 열어도 되나 — 노드가 재는 사실 넷 (#6089). 사양 spec.md 엣지 표 D(P1~P9 · R1~R8 · C1~C3).
//
// 이 표가 지키는 것: 노드는 «있다·없다·모른다» 를 섞지 않는다. 특히 지금 그 대화를 쥔 하네스 프로세스가 있으면 그 사실을 말한다 —
//  신고 당시 원본 대화(69def989)는 맥미니 터미널에서 돌고 있었고, 거기에 `--resume` 을 하나 더 띄우면 한 대화 파일에 두 갈래가 섞인다.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { probeConversationAt, runningClaude, sameProcess, startInstant, pidAlive, runConvProbe } from "./conv-probe.js";

const CONV = "69def989-8dcb-44f6-9679-862edf214ad6";
const enc = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, "-");   // Claude Code 폴더 규약(terminal-transcript.ts 머리말 — 번들에서 읽은 것)

async function world(): Promise<{ root: string; claudeRoot: string; cwd: string; file: string }> {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "conv-probe-"));
  const claudeRoot = path.join(root, ".claude");
  const cwd = path.join(root, "workspace", "project", "5954");
  await fsp.mkdir(cwd, { recursive: true });
  const dir = path.join(claudeRoot, "projects", enc(cwd));
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${CONV}.jsonl`);
  await fsp.writeFile(file, '{"type":"user","cwd":"x"}\n');
  return { root, claudeRoot, cwd, file };
}
const coord = { rootKey: "shared", subpath: "project/5954" };
const noRun = async (): Promise<null> => null;

// ── P — 파일 · 폴더 · 좌표 ────────────────────────────────────────────────────
test("P1 — 파일·폴더·좌표가 있고 도는 프로세스가 없으면 그대로 말한다", async () => {
  const w = await world();
  const seen: string[] = [];
  const r = await probeConversationAt({ harness: "claude", convId: CONV, cwd: w.cwd, claudeRoot: w.claudeRoot,
    coordOf: async (abs) => { seen.push(abs); return coord; }, running: noRun });
  assert.deepEqual(r, { ok: true, present: true, running: null, coord, dirExists: true });
  assert.deepEqual(seen, [w.cwd], "좌표는 그 폴더(절대 경로)로 묻는다");
});

test("P2 · P3 — 파일이 없거나 비었으면 없다", async () => {
  const w = await world();
  const at = (convId: string) => probeConversationAt({ harness: "claude", convId, cwd: w.cwd, claudeRoot: w.claudeRoot, coordOf: async () => coord, running: noRun });
  assert.equal((await at("aaaaaaaa-0000-0000-0000-000000000000")).present, false, "P2");
  await fsp.writeFile(w.file, "");
  assert.equal((await at(CONV)).present, false, "P3 0바이트는 이을 대화가 없다");
});

test("P4 · P5 — 규약을 모르는 하네스 · 200자 넘는 폴더는 «모른다»(null) 다", async () => {
  const w = await world();
  const codex = await probeConversationAt({ harness: "codex", convId: CONV, cwd: w.cwd, claudeRoot: w.claudeRoot, coordOf: async () => coord,
    running: async () => ({ pid: 1 }) });
  assert.equal(codex.present, null, "P4");
  assert.equal(codex.running, null, "P4 claude 가 아니면 실행 기록도 보지 않는다");
  const long = path.join(w.root, "x".repeat(220));
  await fsp.mkdir(long, { recursive: true });
  const r = await probeConversationAt({ harness: "claude", convId: CONV, cwd: long, claudeRoot: w.claudeRoot, coordOf: async () => coord, running: noRun });
  assert.equal(r.present, null, "P5 Claude Code 가 해시 꼬리를 붙이는 길이 — 자리를 모른다");
});

test("P6 · P7 — 대화 id 형식이 아니거나 상대 경로면 던진다(게이트웨이 봉투가 깨졌다)", async () => {
  const w = await world();
  await assert.rejects(probeConversationAt({ harness: "claude", convId: "../../etc/passwd", cwd: w.cwd, claudeRoot: w.claudeRoot, coordOf: async () => coord }), /대화 id/, "P6");
  await assert.rejects(probeConversationAt({ harness: "claude", convId: CONV, cwd: "workspace/project/5954", claudeRoot: w.claudeRoot, coordOf: async () => coord }), /절대 경로/, "P7");
});

test("P8 · P9 — 폴더가 없으면 dirExists 거짓 · 좌표 계산이 던지면 좌표 없음", async () => {
  const w = await world();
  await fsp.rm(w.cwd, { recursive: true });
  const r = await probeConversationAt({ harness: "claude", convId: CONV, cwd: w.cwd, claudeRoot: w.claudeRoot,
    coordOf: async () => { throw new Error("허용되지 않은 루트입니다"); }, running: noRun });
  assert.equal(r.dirExists, false, "P8");
  assert.equal(r.coord, null, "P9");
  assert.equal(r.present, true, "파일은 따로 잰다(폴더가 지워져도 대화 파일은 남는다)");
});

// ── R — 지금 그 대화를 쥔 프로세스 ─────────────────────────────────────────────
async function sessions(claudeRoot: string, files: Record<string, string>): Promise<void> {
  const dir = path.join(claudeRoot, "sessions");
  await fsp.mkdir(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) await fsp.writeFile(path.join(dir, name), body);
}
const rec = (pid: number, sessionId: string, procStart?: string) => JSON.stringify({ pid, sessionId, cwd: "/x", ...(procStart ? { procStart } : {}), status: "busy" });

test("R1 — 실행 기록 폴더가 없으면 모른다(막지 않는다)", async () => {
  const w = await world();
  assert.equal(await runningClaude(w.claudeRoot, CONV), null);
});

test("R2 · R3 · R4 · R5 — 같은 대화 · 살아 있는 pid 만 «열려 있다» 다", async () => {
  const w = await world();
  const live = new Set([4242, 5151]);
  const alive = (pid: number) => live.has(pid);
  await sessions(w.claudeRoot, {
    "9999.json": rec(9999, CONV),                // R3 같은 대화지만 죽은 pid(비정상 종료로 남은 기록)
    "5151.json": rec(5151, "other-conv"),        // R4 다른 대화
    "1234.json": "{깨진",                         // R5 쓰는 중이거나 깨진 기록
    "4242.json": rec(4242, CONV),                // R2
    "4242.abc.key": "비밀 — 읽지 않는다",
  });
  assert.deepEqual(await runningClaude(w.claudeRoot, CONV, { alive, readStart: async () => null }), { pid: 4242 }, "R2·R5");
  await fsp.rm(path.join(w.claudeRoot, "sessions", "4242.json"));
  assert.equal(await runningClaude(w.claudeRoot, CONV, { alive, readStart: async () => null }), null, "R3·R4 남은 것은 죽은 pid · 다른 대화뿐");
});

test("R6 · R7 · R8 — pid 재사용은 시작 시각으로 가른다 · 못 재면 막는 쪽", async () => {
  const w = await world();
  await sessions(w.claudeRoot, { "4242.json": rec(4242, CONV, "Fri Dec 11 06:53:53 2026") });
  const alive = () => true;
  assert.equal(await runningClaude(w.claudeRoot, CONV, { alive, readStart: async () => "Mon Dec 14 01:02:03 2026" }), null, "R6 다른 프로세스가 그 pid 를 쓴다");
  assert.deepEqual(await runningClaude(w.claudeRoot, CONV, { alive, readStart: async () => null }), { pid: 4242 }, "R7 못 재면 같은 프로세스로 본다");
  assert.deepEqual(await runningClaude(w.claudeRoot, CONV, { alive, readStart: async () => "Fri Dec 11  06:53:53 2026 " }), { pid: 4242 }, "R8 공백만 다르면 같다");
  assert.equal(await sameProcess(4242, undefined, async () => "아무거나"), true, "기록에 시작 시각이 없으면 같은 프로세스로 본다");
});

test("R9 · R10 — 기록의 시작 시각 꼴이 바뀌어도 같은 순간이면 같다 · 읽을 수 없으면 막는 쪽(같다)", async () => {
  const lstart = async (): Promise<string> => "Fri Dec 11 06:53:53 2026";   // TZ=UTC ps -o lstart 꼴
  assert.equal(await sameProcess(4242, "2026-12-11T06:53:53.000Z", lstart), true, "R9 ISO 꼴 · 같은 순간");
  assert.equal(await sameProcess(4242, "2026-12-11T06:53:54.900Z", lstart), true, "R9 초 단위 오차 안");
  assert.equal(await sameProcess(4242, "2026-12-11T07:53:53.000Z", lstart), false, "R9 한 시간 다르면 다른 프로세스");
  assert.equal(await sameProcess(4242, "어제 오후", lstart), true, "R10 꼴을 모르면 다른 프로세스라 단정하지 않는다");
  assert.equal(await sameProcess(4242, "Fri Dec 11 06:53:53 2026", async () => "읽을 수 없는 값"), true, "R10' ps 쪽 꼴을 모를 때도");
  assert.equal(startInstant("Fri Dec 11 06:53:53 2026"), Date.UTC(2026, 11, 11, 6, 53, 53), "시간대 표시가 없으면 UTC 로 읽는다");
  assert.equal(startInstant(""), null);
});

test("R11 — 실제 ps 로 이 시험 프로세스를 잰다 · 같은 순간(ISO)은 같고 한 시간 전은 다르다", { skip: process.platform === "win32" }, async () => {
  //  기준값은 ps 를 따로 불러 얻는다(시간대를 UTC 로 고정) — 기본 읽기(psStart)가 시간대를 고정하지 않으면 이 시험 프로세스의
  //   시작 시각이 지역 시간으로 읽혀 KST 에선 9시간 어긋나 빨갛게 된다.
  const out = execFileSync("ps", ["-o", "lstart=", "-p", String(process.pid)], { env: { ...process.env, TZ: "UTC", LC_ALL: "C" } }).toString();
  const t = startInstant(out);
  assert.ok(t !== null, `ps 시작 시각을 읽었다: ${JSON.stringify(out)}`);
  assert.equal(await sameProcess(process.pid, new Date(t as number).toISOString()), true, "같은 순간");
  assert.equal(await sameProcess(process.pid, new Date((t as number) - 3_600_000).toISOString()), false, "한 시간 전은 다른 프로세스");
});

test("pidAlive — 살아 있는 pid 는 참, 끝난 pid 는 거짓(실제 프로세스)", () => {
  assert.equal(pidAlive(process.pid), true);
  const done = spawnSync(process.execPath, ["-e", ""]);
  assert.ok(done.pid && done.pid > 0, "끝난 자식의 pid 를 얻었다");
  assert.equal(pidAlive(done.pid), false);
});

test("probeConversationAt — 기본 실행 판정이 실제로 그 폴더의 기록을 읽는다(배선)", async () => {
  const w = await world();
  await sessions(w.claudeRoot, { [`${process.pid}.json`]: rec(process.pid, CONV) });   // 이 시험 프로세스 = 살아 있는 pid · 시작 시각 기록 없음
  const r = await probeConversationAt({ harness: "claude", convId: CONV, cwd: w.cwd, claudeRoot: w.claudeRoot, coordOf: async () => coord });
  assert.deepEqual(r.running, { pid: process.pid });
});

// ── C — 이 PC 의 세션 좌표(runConvProbe 의 실제 배선) ──────────────────────────
test("C1 · C2 · C3 — 공유 루트 아래는 좌표, 앱 폴더·루트 밖은 좌표 없음 · 하네스 자리는 hostProfile 이면 그 PC 의 ~/.claude", async () => {
  const w = await world();
  const keep = { HOME: process.env.HOME, S: process.env.TERMINAL_ROOT_SHARED, A: process.env.TERMINAL_ROOT_APPS, P: process.env.TERMINAL_ROOT_PERSONAL };
  process.env.HOME = w.root;
  process.env.TERMINAL_ROOT_SHARED = path.join(w.root, "workspace");
  process.env.TERMINAL_ROOT_APPS = path.join(w.root, "apps");
  process.env.TERMINAL_ROOT_PERSONAL = path.join(w.root, "box");
  try {
    const user = { userId: "sangmin-yoon" } as never;
    const r = await runConvProbe(user, { harness: "claude", cwd: w.cwd, convId: CONV, hostProfile: true });
    assert.deepEqual(r.coord, { rootKey: "shared", subpath: "project/5954" }, "C1");
    assert.equal(r.present, true, "hostProfile — 그 PC 의 ~/.claude 에서 찾았다");
    const app = path.join(w.root, "apps", "a1");
    await fsp.mkdir(app, { recursive: true });
    assert.equal((await runConvProbe(user, { harness: "claude", cwd: app, convId: CONV, hostProfile: true })).coord, null, "C2 앱 폴더는 세션을 열지 않는 자리");
    const out = path.join(w.root, "Desktop", "x");
    await fsp.mkdir(out, { recursive: true });
    assert.equal((await runConvProbe(user, { harness: "claude", cwd: out, convId: CONV, hostProfile: true })).coord, null, "C3 루트 밖");
  } finally {
    for (const [k, v] of [["HOME", keep.HOME], ["TERMINAL_ROOT_SHARED", keep.S], ["TERMINAL_ROOT_APPS", keep.A], ["TERMINAL_ROOT_PERSONAL", keep.P]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  }
});
