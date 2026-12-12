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
import { probeConversationAt, runningClaude, sameProcess, startInstant, pidAlive, runConvProbe, cursorBinReady, fileHolder, parseLsofF, pickHolder, binVersion, findCodexRollout, boxFromEnvText, boxOfPid } from "./conv-probe.js";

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

// ── B(#6123) — 그 대화를 쥔 프로세스가 도는 라이블리 세션 ──────────────────────────────────
//  B1 리눅스 /proc environ(NUL 구분) · B2 맥 `ps -E -ww`(공백 구분) → 세션 id · B3 꼴이 아닌 값 · 비슷한 이름의 다른 변수 · 없음 → null
//  B4 pid 가 꼴이 아니면 읽지도 않는다 · B5 쥔 프로세스가 있으면 그 세션 id 를 running.box 로 싣는다 · 못 찾으면 칸이 없다 · 도는 게 없으면 묻지 않는다
const BOXID = "box-sangmin-yoon-370e8bc3";
test("B1 · B2 · B3 — 프로세스 env 원문에서 라이블리 세션 id 를 꺼낸다(꼴만 받는다)", () => {
  assert.equal(boxFromEnvText(`PATH=/usr/bin\0LIVELY_SESSION_ID=${BOXID}\0LIVELY_SESSION_KIND=human\0`), BOXID, "B1 리눅스 environ");
  assert.equal(boxFromEnvText(`claude --model opus --effort max LIVELY_GATEWAY_URL=https://x LIVELY_SESSION_ID=${BOXID} PATH=/usr/bin`), BOXID, "B2 맥 ps -E");
  assert.equal(boxFromEnvText("LIVELY_SESSION_ID=box-x"), null, "B3 꼴이 아님");
  assert.equal(boxFromEnvText("LIVELY_SESSION_ID=${LIVELY_SESSION_ID}"), null, "B3 확장 안 된 글자");
  assert.equal(boxFromEnvText(`XLIVELY_SESSION_ID=${BOXID}`), null, "B3 비슷한 이름의 다른 변수");
  assert.equal(boxFromEnvText("PATH=/usr/bin"), null, "B3 없음");
  assert.equal(boxFromEnvText(null), null, "B3 못 읽음");
});

test("B4 — pid 가 꼴이 아니면 env 를 읽지도 않는다", async () => {
  let read = 0;
  const reader = async () => { read++; return `LIVELY_SESSION_ID=${BOXID}`; };
  assert.equal(await boxOfPid(0, reader), null);
  assert.equal(await boxOfPid(-3, reader), null);
  assert.equal(read, 0);
  assert.equal(await boxOfPid(71183, reader), BOXID);
  assert.equal(await boxOfPid(71183, async () => { throw new Error("EPERM"); }), null, "못 읽으면 null");
});

test("B5 ★ — 쥔 프로세스가 라이블리 세션 안에서 돌면 running.box · 못 찾으면 칸 없음 · 도는 게 없으면 묻지 않는다", async () => {
  const w = await world();
  let asked = 0;
  const base = { harness: "claude" as const, convId: CONV, cwd: w.cwd, claudeRoot: w.claudeRoot, coordOf: async () => coord };
  const held = await probeConversationAt({ ...base, running: async () => ({ pid: 71183 }), boxOf: async (pid) => { asked++; return pid === 71183 ? BOXID : null; } });
  assert.deepEqual(held.running, { pid: 71183, box: BOXID });
  const outside = await probeConversationAt({ ...base, running: async () => ({ pid: 4242 }), boxOf: async () => null });
  assert.deepEqual(outside.running, { pid: 4242 }, "라이블리 밖(사람이 터미널에서 직접 연 것) — box 칸이 없다");
  asked = 0;
  const idle = await probeConversationAt({ ...base, running: noRun, boxOf: async () => { asked++; return BOXID; } });
  assert.equal(idle.running, null);
  assert.equal(asked, 0, "도는 프로세스가 없으면 묻지 않는다");
});

test("B6 ★#6163 — Claude 도 폴더 없이 물으면 던지지 않고, 파일 자리는 «모름»(null) · 쥔 프로세스는 잰다(복원의 «아직 돌고 있나»)", async () => {
  const w = await world();
  const r = await probeConversationAt({ harness: "claude", convId: CONV, cwd: "", claudeRoot: w.claudeRoot, coordOf: async () => coord,
    running: async () => ({ pid: 28197 }), boxOf: async () => "box-sangmin-yoon-27d1d2bf" });
  assert.equal(r.present, null, "폴더를 모르면 파일 자리도 모른다");
  assert.deepEqual(r.running, { pid: 28197, box: "box-sangmin-yoon-27d1d2bf" });
  assert.equal(r.cwd, null);
  const idle = await probeConversationAt({ harness: "claude", convId: CONV, cwd: "", claudeRoot: w.claudeRoot, coordOf: async () => coord, running: noRun, boxOf: async () => null });
  assert.equal(idle.running, null);
});

// ── P — 파일 · 폴더 · 좌표 ────────────────────────────────────────────────────
test("P1 — 파일·폴더·좌표가 있고 도는 프로세스가 없으면 그대로 말한다", async () => {
  const w = await world();
  const seen: string[] = [];
  const r = await probeConversationAt({ harness: "claude", convId: CONV, cwd: w.cwd, claudeRoot: w.claudeRoot,
    coordOf: async (abs) => { seen.push(abs); return coord; }, running: noRun });
  assert.deepEqual(r, { ok: true, present: true, running: null, runningUnknown: false, coord, dirExists: true, cwd: w.cwd, harnessReady: null, harnessNote: null });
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
  const other = await probeConversationAt({ harness: "opencode", convId: CONV, cwd: w.cwd, claudeRoot: w.claudeRoot, coordOf: async () => coord,
    running: async () => ({ pid: 1 }), holder: async () => 1 });
  assert.equal(other.present, null, "P4 규약을 모르는 하네스(#6101 부터 Codex · Cursor 는 안다)");
  assert.equal(other.running, null, "P4 모르는 하네스는 실행 중 판정도 하지 않는다");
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
  //  #6123 — 세션 id 조회는 대역으로 끈다: 이 시험 프로세스가 라이블리 세션 안에서 돌면(맥미니 실측) 진짜 env 의 세션 id 가 붙는다(B5 가 그 축을 잰다).
  const r = await probeConversationAt({ harness: "claude", convId: CONV, cwd: w.cwd, claudeRoot: w.claudeRoot, coordOf: async () => coord, boxOf: async () => null });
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

// ── #6101 — Codex · Cursor (사양 spec.md 엣지 표 F: CX1~CX6 · CU1~CU6) ─────────────────────────────
const CX = "01a2401d-f18f-7cd3-91f8-426491f49cfb";
async function codexWorld(o: { body?: string; cwd?: string } = {}): Promise<{ root: string; codexHome: string; cwd: string; file: string }> {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "conv-probe-codex-"));
  const codexHome = path.join(root, ".codex");
  const cwd = o.cwd ?? path.join(root, "workspace", "project", "5827");
  await fsp.mkdir(cwd, { recursive: true });
  const day = path.join(codexHome, "sessions", "2026", "12", "10");
  await fsp.mkdir(day, { recursive: true });
  await fsp.mkdir(path.join(codexHome, "sessions", "2026", "11", "04"), { recursive: true });   // 다른 날짜 칸(비어 있음)
  const file = path.join(day, `rollout-2026-12-10T20-26-41-${CX}.jsonl`);
  await fsp.writeFile(file, o.body ?? JSON.stringify({ timestamp: "t", type: "session_meta", payload: { id: CX, cwd, base_instructions: { text: "x".repeat(5000) } } }) + "\n");
  return { root, codexHome, cwd, file };
}
const codexProbe = (w: { codexHome: string }, o: Partial<Parameters<typeof probeConversationAt>[0]> = {}) =>
  probeConversationAt({ harness: "codex", convId: CX, cwd: "", claudeRoot: "/없음", codexHome: w.codexHome, coordOf: async () => coord,
    holder: async () => null, boxOf: async () => null, ...o });   // #6123 — 가짜 pid 의 진짜 env 를 읽지 않게(B5 가 그 축을 잰다)

test("CX1 · CX6 — Codex 대화 파일을 날짜 칸에서 찾고, 폴더를 모르면 파일 첫 줄에서 읽는다 · 주면 그대로 쓴다", async () => {
  const w = await codexWorld();
  const seen: string[] = [];
  const r = await codexProbe(w, { coordOf: async (abs) => { seen.push(abs); return coord; } });
  assert.equal(r.present, true, "CX1 있다");
  assert.equal(r.cwd, w.cwd, "CX1 폴더는 rollout 첫 줄 session_meta 의 payload.cwd");
  assert.equal(r.dirExists, true);
  assert.deepEqual(seen, [w.cwd], "그 폴더로 좌표를 묻는다");
  const other = path.join(w.root, "elsewhere");
  await fsp.mkdir(other);
  assert.equal((await codexProbe(w, { cwd: other })).cwd, other, "CX6 게이트웨이가 준 폴더를 쓴다");
});

test("CX2 · CX3 — Codex 대화 파일이 없거나 비었으면 없다", async () => {
  const w = await codexWorld();
  const none = await codexProbe(w, { convId: "01a2401d-0000-0000-0000-000000000000" });
  assert.equal(none.present, false, "CX2");
  assert.equal(none.cwd, null, "CX2 파일이 없으면 폴더도 모른다");
  const empty = await codexWorld({ body: "" });
  assert.equal((await codexProbe(empty)).present, false, "CX3 0바이트");
});

test("CX4 · CX5 — Codex 는 그 대화 파일을 쥔 프로세스로 «열려 있나» 를 잰다 · 못 재면 막지 않는다", async () => {
  const w = await codexWorld();
  const asked: string[] = [];
  const r = await codexProbe(w, { holder: async (f) => { asked.push(f); return 27182; } });
  assert.deepEqual(r.running, { pid: 27182 }, "CX4");
  assert.deepEqual(asked, [w.file], "그 대화 파일을 쥐었나 묻는다");
  assert.equal((await codexProbe(w, { holder: async () => null })).running, null, "CX5 아무도 안 쥠");
  assert.equal((await codexProbe(w, { holder: async () => undefined })).running, null, "CX5 못 잼 — 막지 않는다");
});

test("fileHolder — 실제로 잰다: 아무도 안 쥐면 null · 다른 프로세스가 쥐면 그 pid(macOS lsof · 리눅스 lsof 또는 /proc)", { skip: process.platform === "win32" }, async () => {
  const w = await codexWorld();
  assert.equal(await fileHolder(w.file), null, "아무도 안 쥠(lsof 종료코드 1 · /proc 에도 없음)");
  //  다른 프로세스가 그 파일을 열어 둔 채 잠깐 산다 — 그 pid 가 나와야 한다(부하에 대비해 나올 때까지 잰다).
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, ["-e", `const fs=require("fs");const fd=fs.openSync(${JSON.stringify(w.file)},"r");setTimeout(()=>fs.closeSync(fd),15000)`]);
  try {
    let got: Awaited<ReturnType<typeof fileHolder>> = null;
    for (let i = 0; i < 40 && !(got && got.pid === child.pid); i++) { await new Promise((r) => setTimeout(r, 250)); got = await fileHolder(w.file); }
    assert.equal(got?.pid, child.pid, "쥔 프로세스의 pid");
  } finally { child.kill(); }
});

test("R12 — 쥔 프로세스 고르기: 이 노드 자신 · 색인(Spotlight)·백업은 빼고 첫째 · lsof -Fpc 출력 읽기", () => {
  assert.deepEqual(parseLsofF("p27182\nccodex\np903\ncmdworker_shared\n"), [{ pid: 27182, name: "codex" }, { pid: 903, name: "mdworker_shared" }]);
  assert.deepEqual(parseLsofF(""), [], "아무도 안 쥠");
  assert.deepEqual(pickHolder([{ pid: 903, name: "mdworker_shared" }, { pid: 27182, name: "codex" }]), { pid: 27182, name: "codex" }, "색인 프로세스는 대화를 쥔 것이 아니다");
  assert.equal(pickHolder([{ pid: 903, name: "mds" }]), null, "색인뿐이면 안 열려 있다");
  assert.equal(pickHolder([{ pid: 4242, name: "node" }], 4242), null, "이 노드 자신은 뺀다");
});

test("CX5' · R13 — 못 쟀으면 «모른다» 를 알린다 · 쥔 프로세스의 이름을 싣는다", async () => {
  const w = await codexWorld();
  const unknown = await codexProbe(w, { holder: async () => undefined });
  assert.equal(unknown.running, null, "막지는 않는다");
  assert.equal(unknown.runningUnknown, true, "CX5' 못 쟀다고 알린다(격리 리뷰 지적 — «안 열려 있다» 로 뭉개지 않는다)");
  assert.equal((await codexProbe(w, { holder: async () => null })).runningUnknown, false, "재서 없으면 모르는 게 아니다");
  assert.deepEqual((await codexProbe(w, { holder: async () => ({ pid: 27182, name: "codex" }) })).running, { pid: 27182, name: "codex" }, "R13");
});

test("N5 — Codex 대화 파일은 이름의 대화 id 칸이 통째로 같아야 한다(짧은 id 가 긴 id 의 끝과 맞지 않게)", async () => {
  const w = await codexWorld();
  assert.equal(await findCodexRollout(w.codexHome, "426491f49cfb"), null, "꼬리만 같은 짧은 id");
  assert.equal(await findCodexRollout(w.codexHome, CX), w.file, "정확한 id");
});

test("binVersion — 실제 실행: 판 표시를 읽는다 · 없는 명령은 «없다»(\"\")", async () => {
  assert.match(String(await binVersion(process.execPath)), /^v\d+\./, "node --version");
  assert.equal(await binVersion(path.join(os.tmpdir(), "없는-명령-6101")), "", "없는 명령");
});

const CU = "fd03a22a-0c33-4c18-9f56-a04107378143";
async function cursorWorld(meta: Record<string, unknown> | null, store = "sqlite"): Promise<{ root: string; cursorHome: string; cwd: string; dir: string }> {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "conv-probe-cursor-"));
  const cursorHome = path.join(root, ".cursor");
  const cwd = path.join(root, "workspace", "project", "5675", "cursor-ctx-test");
  await fsp.mkdir(cwd, { recursive: true });
  await fsp.mkdir(path.join(cursorHome, "chats", "e1949465078d1d1ceba5335e20dec2b3"), { recursive: true });   // 다른 해시 칸(이 대화 없음)
  const dir = path.join(cursorHome, "chats", "ccfad14de817701519da228ff20b8651", CU);
  await fsp.mkdir(dir, { recursive: true });
  if (meta) await fsp.writeFile(path.join(dir, "meta.json"), JSON.stringify({ schemaVersion: 1, cwd, hasConversation: true, ...meta }));
  if (store) await fsp.writeFile(path.join(dir, "store.db"), store);
  return { root, cursorHome, cwd, dir };
}
const cursorProbe = (w: { cursorHome: string }, o: Partial<Parameters<typeof probeConversationAt>[0]> = {}) =>
  probeConversationAt({ harness: "cursor", convId: CU, cwd: "", claudeRoot: "/없음", cursorHome: w.cursorHome, coordOf: async () => coord,
    holder: async () => null, cursorReady: async () => ({ ready: true, note: null }), boxOf: async () => null, ...o });   // #6123 — B5 와 같은 까닭

test("CU1 · CU2 · CU3 · CU6 — Cursor 는 chats/<해시>/<대화 id>/meta.json 의 폴더 · store.db 로 판정한다", async () => {
  const w = await cursorWorld({});
  const r = await cursorProbe(w);
  assert.equal(r.present, true, "CU1");
  assert.equal(r.cwd, w.cwd, "CU1 폴더는 meta.json");
  assert.equal(r.harnessReady, true);
  assert.equal((await cursorProbe(await cursorWorld({ hasConversation: false }))).present, false, "CU2 대화가 아직 없다");
  assert.equal((await cursorProbe(await cursorWorld({}, ""))).present, false, "CU3 store.db 없음");
  const rel = await cursorProbe(await cursorWorld({ cwd: "workspace/x" }));
  assert.equal(rel.cwd, null, "CU6 상대 경로 폴더는 폴더로 치지 않는다");
  assert.equal(rel.coord, null);
  assert.equal((await cursorProbe(await cursorWorld(null))).present, false, "meta.json 이 없으면 그 대화가 없다");
});

test("CU7 — Cursor 대화가 이 PC 에 없으면 실행 파일 판정을 하지 않는다(그 판정은 수 초 걸릴 수 있다)", async () => {
  const w = await cursorWorld(null);
  let asked = 0;
  const r = await cursorProbe(w, { cursorReady: async () => { asked++; return { ready: false, note: "x" }; } });
  assert.equal(r.present, false);
  assert.equal(asked, 0, "대화가 없으면 묻지 않는다");
  assert.equal(r.harnessReady, null);
});

test("CU4 — Cursor 는 store.db 를 쥔 프로세스로 «열려 있나» 를 잰다", async () => {
  const w = await cursorWorld({});
  const asked: string[] = [];
  const r = await cursorProbe(w, { holder: async (f) => { asked.push(f); return 4321; } });
  assert.deepEqual(r.running, { pid: 4321 });
  assert.deepEqual(asked, [path.join(w.dir, "store.db")]);
});

test("CU5 — Cursor 실행 파일이 정말 Cursor 인가(agent 가 Grok 이면 거짓 · 날짜 판이면 참 · 없으면 거짓 · 모르는 꼴이면 null)", async () => {
  const at = (out: string | null) => cursorBinReady(async () => out);
  const grok = await at("grok 1.0.60 (01a8e1c591c0) [stable]");
  assert.equal(grok.ready, false, "Grok");
  assert.match(String(grok.note), /grok 1\.0\.60/, "무엇이 뜨는지 말한다");
  assert.equal((await at("2026.10.19-6bbf2c4")).ready, true, "Cursor CLI 날짜 판");
  assert.equal((await at("")).ready, false, "명령 없음");
  assert.equal((await at("1.2.3")).ready, null, "모르는 꼴 — 막지 않는다");
  assert.equal((await at(null)).ready, null, "못 잼 — 막지 않는다");
  const w = await cursorWorld({});
  const r = await cursorProbe(w, { cursorReady: async () => ({ ready: false, note: "agent 명령이 Cursor 가 아니라 «grok» 를 띄워요" }) });
  assert.equal(r.harnessReady, false, "probe 가 판정을 싣는다");
  assert.match(String(r.harnessNote), /grok/);
});
