// 복제 기록 복사(#5925) — 원래 대화 파일을 누른 사람의 하네스 자리로 옮기는 IO. 로컬 fs 갈래를 실제 파일로 잰다.
//  (멤버 경계 갈래는 memberWriteFrom · memberMv 를 그대로 부른다 — 업로드가 쓰는 같은 관문이라 여기서 따로 흉내 내지 않는다.)
import { strict as assert } from "node:assert";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { FIND_ROLLOUT_JS, FORK_STAGE_CHUNK, ensureCodexRollout, findCodexRolloutAt, forkHomes, forkSourceChunks, forkStageDir, openLocalForkSource, placeForkCopy, removeForkCopy, stageOnNode, runForkStage, waitForkPlaced, wholeLines, writeForkCopy, type ForkSource, type ForkStageReply } from "./session-fork-copy.js";
import { claudeProjectsDirName } from "./terminal-transcript.js";
import { MEMBER_HOME_BASE, profileConfigDir } from "./profiles.js";
import type { LivelyUser } from "../context.js";

const bufSource = (b: Buffer, opts: { shortAt?: number } = {}): ForkSource => ({
  size: b.length,
  async read(start, end) {
    if (opts.shortAt !== undefined && start >= opts.shortAt) return Buffer.alloc(0);
    return b.subarray(start, Math.min(end, b.length));
  },
});
const tmpDir = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "fork-copy-"));

test("C1 ★여러 덩어리로 끝까지 — 바이트가 그대로 옮겨지고 임시 파일이 남지 않는다", async () => {
  const d = tmpDir();
  try {
    const data = Buffer.from(Array.from({ length: 5000 }, (_, i) => `{"n":${i},"t":"한글 줄 ${i}"}\n`).join(""));
    const file = path.join(d, "projects", "-work-shared-project-1", "conv.jsonl");
    await writeForkCopy(bufSource(data), { osUser: null, file });
    assert.ok(fs.readFileSync(file).equals(data), "🔴 옮긴 내용이 원본과 다르다");
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ["conv.jsonl"], "임시 파일이 남았다");
    //  같은 자리에 다시 복제하면 새 내용으로 바뀐다(먼저 복제해 둔 기록이 있어도).
    const next = Buffer.concat([data, Buffer.from('{"n":"more"}\n')]);
    await writeForkCopy(bufSource(next), { osUser: null, file });
    assert.ok(fs.readFileSync(file).equals(next));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test("C2 ★중간에 끊기면 던지고, 하네스가 찾는 이름으로 반쪽 파일을 남기지 않는다", async () => {
  const d = tmpDir();
  try {
    const data = Buffer.alloc(9 * 1024 * 1024, 0x61);   // 덩어리(4MB) 셋 — 둘째 덩어리에서 끊는다
    const file = path.join(d, "conv.jsonl");
    await assert.rejects(writeForkCopy(bufSource(data, { shortAt: 4 * 1024 * 1024 }), { osUser: null, file }), /끝까지 읽지 못했습니다/);
    assert.equal(fs.existsSync(file), false, "🔴 반쪽 기록이 하네스가 찾는 이름으로 남았다");
    assert.deepEqual(fs.readdirSync(d), [], "임시 파일이 남았다");
    //  앞서 복제해 둔 기록이 그 자리에 있으면, 실패한 복사가 그것을 자르거나 지우지 않는다(임시 파일에 쓰고 옮기는 이유).
    fs.writeFileSync(file, "앞서 복제한 기록\n");
    await assert.rejects(writeForkCopy(bufSource(data, { shortAt: 4 * 1024 * 1024 }), { osUser: null, file }), /끝까지 읽지 못했습니다/);
    assert.equal(fs.existsSync(file) && fs.readFileSync(file, "utf8"), "앞서 복제한 기록\n", "🔴 실패한 복사가 있던 기록을 망가뜨렸다");
    assert.deepEqual(fs.readdirSync(d), ["conv.jsonl"], "임시 파일이 남았다");
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test("C3 덩어리 — 크기만큼 정확히 · 넘치게 온 읽기는 자른다 · 빈 원본은 아무것도 안 낸다", async () => {
  const data = Buffer.from("0123456789");
  const parts: string[] = [];
  for await (const p of forkSourceChunks(bufSource(data), 4)) parts.push(p.toString());
  assert.deepEqual(parts, ["0123", "4567", "89"]);
  const greedy: ForkSource = { size: 6, read: async () => Buffer.from("abcdefghij") };
  const got: string[] = [];
  for await (const p of forkSourceChunks(greedy, 4)) got.push(p.toString());
  assert.equal(got.join(""), "abcdab", "넘친 읽기를 남은 크기로 자른다");
  const none: string[] = [];
  for await (const p of forkSourceChunks(bufSource(Buffer.alloc(0)), 4)) none.push(p.toString());
  assert.deepEqual(none, []);
});

test("C4 ★누른 사람의 뿌리 — createSession 이 그 사람 세션을 띄우는 규칙과 같다", () => {
  const user = { userId: "yoon-sangmin", email: "", scopes: [], projects: [] } as unknown as LivelyUser;
  //  격리(매니지드 포함): 그 계정 홈의 .claude · .codex
  assert.deepEqual(forkHomes(user, "box_yoon-sangmin"), {
    claudeRoot: path.join(MEMBER_HOME_BASE, "box_yoon-sangmin", ".claude"),
    codexHome: path.join(MEMBER_HOME_BASE, "box_yoon-sangmin", ".codex"),
  });
  //  비격리: claude 는 그 사람 프로필(CLAUDE_CONFIG_DIR) — 🔴 공유 홈으로 두면 하네스가 못 찾는다(남의 프로필을 보지 않는다).
  const prev = process.env.LIVELY_MULTIPROFILE;
  try {
    delete process.env.LIVELY_MULTIPROFILE;
    assert.equal(forkHomes(user, null).claudeRoot, profileConfigDir(user));
    process.env.LIVELY_MULTIPROFILE = "0";
    assert.equal(forkHomes(user, null).claudeRoot, path.join(process.env.HOME || os.homedir(), ".claude"), "단일 사용자 스위치면 이 호스트 홈");
    delete process.env.LIVELY_MULTIPROFILE;
    //  #1541 내 PC 노드에서 내가 여는 세션(hostProfile) — CLAUDE_CONFIG_DIR 을 안 주므로 그 PC 의 홈 .claude(🔴 프로필로 두면 하네스가 못 찾는다).
    assert.equal(forkHomes(user, null, true).claudeRoot, path.join(process.env.HOME || os.homedir(), ".claude"), "🔴 hostProfile 인데 멤버 프로필에 둔다");
    assert.equal(forkHomes(user, "box_yoon-sangmin", true).claudeRoot, path.join(MEMBER_HOME_BASE, "box_yoon-sangmin", ".claude"), "격리면 hostProfile 과 무관하게 멤버 홈");
  } finally { if (prev === undefined) delete process.env.LIVELY_MULTIPROFILE; else process.env.LIVELY_MULTIPROFILE = prev; }
  assert.equal(forkHomes(user, null).codexHome, path.join(process.env.HOME || os.homedir(), ".codex"), "codex 는 CODEX_HOME 을 안 주므로 이 호스트 홈");
});

// ── #5925 격리 리뷰 — 게이트웨이 권한으로 주인 자리를 읽을 때 링크로 그 밖의 파일을 끌어오지 않는다 ──
test("C5 ★주인 뿌리 밖을 가리키는 링크는 열지 않는다 — 파일 링크 · 폴더 링크 둘 다", async () => {
  const d = tmpDir();
  try {
    const root = path.join(d, "owner", ".claude", "projects");
    const conv = path.join(root, "-work-p");
    fs.mkdirSync(conv, { recursive: true });
    const secret = path.join(d, "gateway-secret.txt");
    fs.writeFileSync(secret, "TOKEN=게이트웨이만 읽는 값\n");
    //  정상: 뿌리 안의 일반 파일
    fs.writeFileSync(path.join(conv, "ok.jsonl"), '{"a":1}\n');
    const ok = await openLocalForkSource(path.join(conv, "ok.jsonl"), [root]);
    try { assert.equal((await ok.src.read(0, ok.src.size)).toString(), '{"a":1}\n'); } finally { await ok.close(); }
    //  🔴 파일 자체가 뿌리 밖을 가리키는 링크
    fs.symlinkSync(secret, path.join(conv, "evil.jsonl"));
    await assert.rejects(openLocalForkSource(path.join(conv, "evil.jsonl"), [root]), "🔴 링크를 따라 뿌리 밖 파일을 열었다");
    //  🔴 폴더가 뿌리 밖을 가리키는 링크(마지막 마디는 일반 파일)
    fs.mkdirSync(path.join(d, "elsewhere"));
    fs.writeFileSync(path.join(d, "elsewhere", "x.jsonl"), "TOKEN=남의 자격\n");
    fs.symlinkSync(path.join(d, "elsewhere"), path.join(root, "-work-q"));
    await assert.rejects(openLocalForkSource(path.join(root, "-work-q", "x.jsonl"), [root]), /자리 밖/, "🔴 폴더 링크를 따라 뿌리 밖 파일을 열었다");
    //  뿌리 자체가 링크를 거쳐도(맥의 /tmp → /private/tmp 같은) 실경로끼리 비교하므로 정상 파일은 열린다.
    const viaLink = path.join(d, "owner-link");
    fs.symlinkSync(path.join(d, "owner"), viaLink);
    const ok2 = await openLocalForkSource(path.join(viaLink, ".claude", "projects", "-work-p", "ok.jsonl"), [path.join(viaLink, ".claude", "projects")]);
    await ok2.close();
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test("C6 ★마지막 온전한 줄까지만 — 하네스가 쓰는 중인 반쪽 줄을 옮기지 않는다", async () => {
  const full = Buffer.from('{"a":1}\n{"b":2}\n');
  assert.equal((await wholeLines(bufSource(full))).size, full.length, "줄바꿈으로 끝나면 그대로");
  const half = Buffer.from('{"a":1}\n{"b":2}\n{"c":');
  assert.equal((await wholeLines(bufSource(half))).size, 16, "🔴 반쪽 줄까지 옮긴다");
  const none = Buffer.from('{"a":');
  assert.equal((await wholeLines(bufSource(none))).size, none.length, "줄바꿈이 없으면 자를 곳을 모른다 — 그대로");
  assert.equal((await wholeLines(bufSource(Buffer.alloc(0)))).size, 0);
});

test("C7 띄우지 못하면 옮겨 둔 사본을 치운다(없어도 조용히)", async () => {
  const d = tmpDir();
  try {
    const file = path.join(d, "conv.jsonl");
    fs.writeFileSync(file, "x\n");
    await removeForkCopy({ osUser: null, file });
    assert.equal(fs.existsSync(file), false);
    await removeForkCopy({ osUser: null, file });   // 이미 없음 — 던지지 않는다
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

// ── #5925 후속 — 다른 컴퓨터(노드)에서 띄울 때 그 PC 가 기록을 받아 두는 op ──
const CONV = "0199b1a2-1f3e-7c44-9c2a-3b0f5d6e7a8b";
const STAGE = "0123456789abcdef01234567";
async function withHome<T>(fn: (home: string) => Promise<T>): Promise<T> {
  const home = tmpDir();
  const prev = process.env.HOME;
  process.env.HOME = home;
  try { return await fn(home); } finally { if (prev === undefined) delete process.env.HOME; else process.env.HOME = prev; fs.rmSync(home, { recursive: true, force: true }); }
}
const stageUser = { userId: "yoon-sangmin", email: "", scopes: [], projects: [] } as unknown as LivelyUser;
const codexMeta = (extra: Record<string, unknown> = {}) => ({
  stage: STAGE, harness: "codex", convId: CONV, rootKey: "personal", subpath: "", hostProfile: true,
  sourceName: `rollout-2026-11-04T16-45-04-${CONV}.jsonl`, firstLine: null, ...extra,
});
async function sendAll(home: string, data: Buffer, meta: Record<string, unknown> = codexMeta()): Promise<{ file: string; created: boolean }> {
  let off = 0;
  for await (const c of forkSourceChunks({ size: data.length, read: async (a, z) => data.subarray(a, z) }, FORK_STAGE_CHUNK)) {
    await runForkStage(stageUser, { ...meta, offset: off, data: c.toString("base64") }, home);
    off += c.length;
  }
  await runForkStage(stageUser, { ...meta, commit: true, total: data.length }, home);
  return waitForkPlaced(() => runForkStage(stageUser, { ...meta, status: true }, home), { everyMs: 5 });
}

test("C8 ★덩어리로 받아 다 받으면 그 PC 의 하네스 자리에 둔다 — 바이트 그대로 · 받던 조각은 남지 않는다", async () => {
  await withHome(async (home) => {
    const data = Buffer.from(Array.from({ length: 40000 }, (_, i) => `{"n":${i},"t":"한글 ${i}"}\n`).join(""));
    assert.ok(data.length > 2 * FORK_STAGE_CHUNK, "덩어리 셋 이상");
    const r = await sendAll(home, data);
    const want = path.join(home, ".codex", "sessions", "2026", "11", "04", `rollout-2026-11-04T16-45-04-${CONV}.jsonl`);
    assert.equal(r.file, want, "자리는 그 PC 가 셈한다(그 PC 의 홈)");
    assert.equal(r.created, true);
    assert.ok(fs.readFileSync(want).equals(data), "🔴 받은 기록이 원본과 다르다");
    assert.deepEqual(fs.readdirSync(forkStageDir(home)), [], "받던 조각이 남았다");
    //  못 띄웠을 때 — 이번에 새로 만든 사본을 치운다(두기가 끝난 뒤에 온 abort).
    await runForkStage(stageUser, { ...codexMeta(), abort: true }, home);
    assert.equal(fs.existsSync(want), false, "🔴 못 띄운 복제의 사본이 남았다");
  });
});

test("C9 ★순서가 어긋나거나 덜 받으면 두지 않는다 · 표식 모양이 아니면 받지 않는다", async () => {
  await withHome(async (home) => {
    const data = Buffer.alloc(FORK_STAGE_CHUNK * 2 + 10, 0x61);
    const first = data.subarray(0, FORK_STAGE_CHUNK).toString("base64");
    await runForkStage(stageUser, { ...codexMeta(), offset: 0, data: first }, home);
    await assert.rejects(runForkStage(stageUser, { ...codexMeta(), offset: FORK_STAGE_CHUNK * 2, data: first }, home), /순서가 어긋났습니다/, "🔴 건너뛴 덩어리를 이어 붙였다");
    await assert.rejects(runForkStage(stageUser, { ...codexMeta(), commit: true, total: data.length }, home), /크기가 맞지 않습니다/, "🔴 덜 받은 기록을 하네스 자리에 뒀다");
    assert.equal(fs.existsSync(path.join(home, ".codex")), false, "하네스 자리에 아무것도 안 생긴다");
    //  표식이 파일 이름이 된다 — 경로 조각 · 다른 모양은 받지 않는다.
    for (const bad of ["../../x", "", "ABCDEF0123456789abcdef01", "0123"]) {
      await assert.rejects(runForkStage(stageUser, { ...codexMeta({ stage: bad }), offset: 0, data: first }, home), /표식이 잘못되었습니다/, `🔴 표식 ${JSON.stringify(bad)} 을 받았다`);
    }
    //  받다 만 조각은 abort 가 치운다.
    await runForkStage(stageUser, { ...codexMeta(), offset: 0, data: first }, home);
    await runForkStage(stageUser, { ...codexMeta(), abort: true }, home);
    assert.deepEqual(fs.readdirSync(forkStageDir(home)), []);
  });
});

test("C10 받아 둘 폴더가 링크(남의 자리)면 쓰지 않는다", async () => {
  await withHome(async (home) => {
    const elsewhere = path.join(home, "elsewhere");
    fs.mkdirSync(elsewhere);
    fs.mkdirSync(path.join(home, ".lively"), { recursive: true });
    fs.symlinkSync(elsewhere, forkStageDir(home));
    await assert.rejects(runForkStage(stageUser, { ...codexMeta(), offset: 0, data: "YQ==" }, home), /이 프로그램의 것이 아닙니다/, "🔴 링크로 바꿔 둔 폴더에 썼다");
    assert.deepEqual(fs.readdirSync(elsewhere), []);
  });
});

test("C11 ★그 자리에 같은 대화가 이미 있으면 — 더 길거나 같으면 안 건드리고, 못 띄워도 지우지 않는다(남이 지금 쓰는 파일일 수 있다)", async () => {
  await withHome(async (home) => {
    const want = path.join(home, ".codex", "sessions", "2026", "11", "04", `rollout-2026-11-04T16-45-04-${CONV}.jsonl`);
    fs.mkdirSync(path.dirname(want), { recursive: true });
    //  ① 원래 세션이 지금 쓰는 파일(홈을 함께 쓰는 PC) — 방금 읽은 사본보다 길다.
    const live = Buffer.from('{"a":1}\n{"b":2}\n{"c":3}\n');
    fs.writeFileSync(want, live);
    const snap = live.subarray(0, 16);
    const r = await sendAll(home, Buffer.from(snap), codexMeta({ stage: "111111111111111111111111" }));
    assert.equal(r.created, false);
    assert.ok(fs.readFileSync(want).equals(live), "🔴 살아 있는 대화를 더 짧은 사본으로 잘랐다");
    await runForkStage(stageUser, { ...codexMeta({ stage: "111111111111111111111111" }), abort: true }, home);
    assert.ok(fs.existsSync(want) && fs.readFileSync(want).equals(live), "🔴 못 띄웠다고 원래 대화를 지웠다");
    //  ② 전에 복제해 둔 더 짧은 사본 — 새 사본으로 바꾸되(최신), 못 띄워도 지우지는 않는다(전부터 있던 것).
    const longer = Buffer.concat([live, Buffer.from('{"d":4}\n')]);
    const r2 = await sendAll(home, longer, codexMeta({ stage: "222222222222222222222222" }));
    assert.deepEqual([r2.created, fs.readFileSync(want).equals(longer)], [false, true]);
    await runForkStage(stageUser, { ...codexMeta({ stage: "222222222222222222222222" }), abort: true }, home);
    assert.ok(fs.existsSync(want), "🔴 전부터 있던 기록을 지웠다");
  });
  //  중앙 갈래도 같은 규칙(placeForkCopy).
  const d = tmpDir();
  try {
    const file = path.join(d, "conv.jsonl");
    fs.writeFileSync(file, "긴 원래 대화\n두 줄\n");
    assert.deepEqual(await placeForkCopy(bufSource(Buffer.from("긴 원래 대화\n")), { osUser: null, file }), { created: false, wrote: false });
    assert.equal(fs.readFileSync(file, "utf8"), "긴 원래 대화\n두 줄\n");
    const fresh = path.join(d, "new.jsonl");
    assert.deepEqual(await placeForkCopy(bufSource(Buffer.from("x\n")), { osUser: null, file: fresh }), { created: true, wrote: true });
    //  못 재면(권한 · 멤버 중계 실패) «없다» 로 읽지 않는다 — 있던 (남의) 파일을 덮고 «새로 만든 것» 이라며 지우게 된다(리뷰 2차 B).
    const busy = path.join(d, "busy.jsonl");
    fs.writeFileSync(busy, "남의 대화\n");
    const flaky = async () => { throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" }); };
    await assert.rejects(placeForkCopy(bufSource(Buffer.from("x\n긴 사본\n")), { osUser: null, file: busy }, { stat: flaky }), /EACCES/, "🔴 못 잰 자리를 «없다» 로 읽고 덮었다");
    assert.equal(fs.readFileSync(busy, "utf8"), "남의 대화\n");
    //  실제 fs 갈래: 권한 없는 폴더(못 잼)도 던진다.
    const locked = path.join(d, "locked");
    fs.mkdirSync(locked);
    fs.chmodSync(locked, 0o000);
    try {
      if (process.getuid?.() !== 0) await assert.rejects(placeForkCopy(bufSource(Buffer.from("x\n")), { osUser: null, file: path.join(locked, "conv.jsonl") }));
    } finally { fs.chmodSync(locked, 0o700); }
    //  대화 기록이 아닌 것(폴더)이 그 자리에 있으면 «이미 있다» 로 넘기지 않는다.
    const dirAt = path.join(d, "dir.jsonl");
    fs.mkdirSync(dirAt);
    await assert.rejects(placeForkCopy(bufSource(Buffer.from("x\n")), { osUser: null, file: dirAt }), /대화 기록이 아닌 것/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test("C12 ★두기가 도는 중에 abort 가 와도 — 끝난 뒤 새로 만든 사본을 치운다(«실패» 라 해 놓고 사본이 남지 않는다)", async () => {
  await withHome(async (home) => {
    const meta = codexMeta({ stage: "333333333333333333333333" });
    const data = Buffer.alloc(FORK_STAGE_CHUNK + 5, 0x62);
    let off = 0;
    for await (const c of forkSourceChunks({ size: data.length, read: async (a, z) => data.subarray(a, z) }, FORK_STAGE_CHUNK)) {
      await runForkStage(stageUser, { ...meta, offset: off, data: c.toString("base64") }, home); off += c.length;
    }
    const started = await runForkStage(stageUser, { ...meta, commit: true, total: data.length }, home);
    await runForkStage(stageUser, { ...meta, abort: true }, home);   // 게이트웨이가 기다리다 포기
    const end = await waitForkPlaced(() => runForkStage(stageUser, { ...meta, status: true }, home), { everyMs: 5 }).catch(() => null);
    assert.ok(started.state === "running" || started.state === "done");
    assert.ok(end, "두기 자체는 끝난다");
    assert.equal(fs.existsSync(end!.file), false, "🔴 포기한 복제의 사본이 남았다");
  });
});

test("C13 이어 쓸 조각이 링크로 바뀌어 있으면 따라가지 않는다", async () => {
  await withHome(async (home) => {
    const meta = codexMeta({ stage: "444444444444444444444444" });
    await runForkStage(stageUser, { ...meta, offset: 0, data: Buffer.from("ab").toString("base64") }, home);
    const part = path.join(forkStageDir(home), "444444444444444444444444.part");
    const victim = path.join(home, "victim.txt");
    fs.writeFileSync(victim, "ab");
    fs.rmSync(part);
    fs.symlinkSync(victim, part);
    await assert.rejects(runForkStage(stageUser, { ...meta, offset: 2, data: Buffer.from("XX").toString("base64") }, home), /순서가 어긋났습니다/);
    assert.equal(fs.readFileSync(victim, "utf8"), "ab", "🔴 링크를 따라 다른 파일에 덧붙였다");
  });
});

test("C14 ★claude 자리 — 그 PC 의 작업 폴더(루트 + 하위 경로) 칸 · hostProfile 이면 그 PC 홈의 .claude(createSession 과 같은 셈)", async () => {
  await withHome(async (home) => {
    const shared = path.join(home, "ws");
    const prev = process.env.TERMINAL_ROOT_SHARED;
    process.env.TERMINAL_ROOT_SHARED = shared;
    try {
      const meta = { stage: "555555555555555555555555", harness: "claude", convId: CONV, rootKey: "shared", subpath: "project/9999", hostProfile: true, sourceName: null, firstLine: null };
      const r = await sendAll(home, Buffer.from('{"type":"user"}\n'), meta);
      assert.equal(r.file, path.join(home, ".claude", "projects", claudeProjectsDirName(path.join(shared, "project", "9999")), `${CONV}.jsonl`),
        "🔴 그 PC 의 하네스가 찾는 칸이 아니다(작업 폴더 · 설정 폴더가 createSession 과 다르다)");
    } finally { if (prev === undefined) delete process.env.TERMINAL_ROOT_SHARED; else process.env.TERMINAL_ROOT_SHARED = prev; }
  });
});

test("C15 기다리기 — 끝나면 자리 · 실패·모름(다시 켜짐)·끊김·시간 초과는 던진다", async () => {
  const seq = (...rs: Array<ForkStageReply | null>) => { let i = 0; return async () => rs[Math.min(i++, rs.length - 1)]; };
  const fast = { everyMs: 0, sleep: async () => undefined };
  assert.deepEqual(await waitForkPlaced(seq({ ok: true, state: "running" }, { ok: true, state: "done", file: "/f", created: true }), fast), { file: "/f", created: true });
  await assert.rejects(waitForkPlaced(seq({ ok: true, state: "error", error: "디스크 가득" }), fast), /디스크 가득/);
  await assert.rejects(waitForkPlaced(seq({ ok: true, state: "unknown" }), fast), /멈췄습니다/);
  await assert.rejects(waitForkPlaced(seq(null), fast), /멈췄습니다/);
  await assert.rejects(waitForkPlaced(seq({ ok: true, state: "running" }), { ...fast, gone: () => true }), /끊겼습니다/);
  let t = 0;
  await assert.rejects(waitForkPlaced(seq({ ok: true, state: "running" }), { ...fast, limitMs: 10, now: () => (t += 20) }), /너무 오래/);
});

// ── #6302 중앙에서 연 codex 대화 이어 열기 — 그 사람 codex 자리에 그 대화가 있나 · 없으면 중앙 기록으로 되살린다 ─────────────
const CX = "01a2752c-fc1f-7cf1-8e91-3c4afcf1f1e0";
const cxMeta = (id: string): string => JSON.stringify({ timestamp: "2026-12-14T15:30:12.275Z", type: "session_meta", payload: { id, timestamp: "2026-12-14T15:30:12.135Z", cwd: "/w/project/1", originator: "codex-tui", cli_version: "0.172.0" } });
/** 실측 꼴의 rollout 을 홈 아래에 둔다(이름 시각 = 그 컴퓨터 현지 시각 — 여기선 아무 값이면 된다). */
const putRollout = (home: string, day: string, id: string, body = cxMeta(id) + "\n"): string => {
  const f = path.join(home, ".codex", "sessions", "2026", "12", day, `rollout-2026-12-${day}T00-30-12-${id}.jsonl`);
  fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body);
  return f;
};
/** 멤버 경계 스크립트를 이 프로세스의 node 로 돌린다(memberNodeJson 이 그 사람 uid 로 하는 일과 같은 입력 · 같은 출력 규약). */
const runFindJs = (root: string, convId: string): unknown => {
  const r = spawnSync(process.execPath, ["-e", FIND_ROLLOUT_JS], { input: JSON.stringify({ root, convId }), encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr || `exit ${r.status}`);
  return JSON.parse(r.stdout || "null");
};

test("X1 ★그 사람 codex 자리에서 대화 id 로 rollout 을 찾는다 — 날짜 칸을 다 돌고, 이름의 대화 id 칸이 통째로 같아야 한다", async () => {
  const home = tmpDir();
  try {
    const where = { osUser: null, codexHome: path.join(home, ".codex") };
    assert.equal(await findCodexRolloutAt(where, CX), null, "자리가 아예 없으면 «없다»(던지지 않는다)");
    putRollout(home, "13", `ff${CX}`);                                  // 꼬리만 같은 다른 대화
    fs.mkdirSync(path.join(home, ".codex", "sessions", "2026", "12", "x1"), { recursive: true });
    fs.writeFileSync(path.join(home, ".codex", "sessions", "2026", "12", "x1", `rollout-2026-12-15T00-30-12-${CX}.jsonl`), "{}\n");   // 날짜 칸이 아닌 폴더
    assert.equal(await findCodexRolloutAt(where, CX), null, "🔴 다른 대화(꼬리만 같음) · 날짜 칸 밖의 파일을 그 대화로 읽었다");
    const real = putRollout(home, "15", CX);
    assert.equal(await findCodexRolloutAt(where, CX), real);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("X2 ★멤버 경계 스크립트(FIND_ROLLOUT_JS)도 같은 답 — 격리 홈은 게이트웨이가 못 읽어 그 사람 uid 로 찾는다", () => {
  const home = tmpDir();
  try {
    const root = path.join(home, ".codex", "sessions");
    assert.equal(runFindJs(root, CX), null, "뿌리가 없으면 null");
    putRollout(home, "13", `ff${CX}`);
    assert.equal(runFindJs(root, CX), null, "꼬리만 같은 다른 대화는 아니다");
    const real = putRollout(home, "15", CX);
    assert.equal(runFindJs(root, CX), real);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("X3 ★이미 그 자리에 있으면 안 건드린다 — 지금 쓰는 파일일 수 있고, 같은 id 의 rollout 이 둘이면 codex 가 어느 쪽을 이을지 모른다", async () => {
  const home = tmpDir();
  try {
    const where = { osUser: null, codexHome: path.join(home, ".codex") };
    const have = putRollout(home, "15", CX, cxMeta(CX) + "\n" + '{"type":"response_item"}\n');
    const r = await ensureCodexRollout(bufSource(Buffer.from(cxMeta(CX) + "\n")), where, CX, cxMeta(CX));
    assert.deepEqual(r, { file: have, created: false, found: true });
    assert.equal(fs.readFileSync(have, "utf8").split("\n").length, 3, "🔴 있던 대화를 중앙 기록으로 덮었다");
    assert.equal(fs.readdirSync(path.join(home, ".codex", "sessions"), { recursive: true }).filter((n) => String(n).endsWith(".jsonl")).length, 1, "🔴 같은 대화의 사본을 하나 더 만들었다");
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("X4 ★없으면 중앙 기록을 그 자리에 되살린다 — codex 가 찾는 이름(rollout-<시각>-<대화 id>) · 바이트 그대로 · 0600", async () => {
  const home = tmpDir();
  try {
    const where = { osUser: null, codexHome: path.join(home, ".codex") };
    const log = Buffer.from(cxMeta(CX) + "\n" + '{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"안녕"}]}}\n');
    const r = await ensureCodexRollout(bufSource(log), where, CX, cxMeta(CX));
    assert.equal(r.found, false); assert.equal(r.created, true);
    assert.equal(r.file, path.join(home, ".codex", "sessions", "2026", "12", "14", `rollout-2026-12-14T15-30-12-${CX}.jsonl`), "첫 줄 시각으로 이름을 짓는다(forkCopyDest)");
    assert.ok(fs.readFileSync(r.file).equals(log), "🔴 바이트가 다르다");
    assert.equal(fs.statSync(r.file).mode & 0o777, 0o600);
    assert.equal(await findCodexRolloutAt(where, CX), r.file, "되살린 자리를 다시 찾으면 그 파일이다(다음 이어 열기는 안 건드린다)");
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("X5 못 재면(권한 등) «없다» 로 접지 않는다 — 던진다(사본을 만들지 않는다)", async () => {
  if (process.getuid?.() === 0) return;                                 // root 는 권한으로 막을 수 없다
  const home = tmpDir();
  const day = path.dirname(putRollout(home, "15", "other-conv-0001"));
  try {
    fs.chmodSync(day, 0o000);
    const where = { osUser: null, codexHome: path.join(home, ".codex") };
    await assert.rejects(findCodexRolloutAt(where, CX));
    await assert.rejects(ensureCodexRollout(bufSource(Buffer.from("{}\n")), where, CX, cxMeta(CX)));
  } finally { fs.chmodSync(day, 0o700); fs.rmSync(home, { recursive: true, force: true }); }
});

test("X6 복사하는 동안 생긴 Codex 기록을 보존한다", async () => {
  const home = tmpDir();
  try {
    const where = { osUser: null, codexHome: path.join(home, ".codex") };
    const archived = Buffer.from(cxMeta(CX) + "\n");
    let file = "";
    const src = {
      size: archived.length,
      read: async (a: number, z: number) => {
        file = path.join(where.codexHome, "sessions", "2026", "12", "14", `rollout-2026-12-14T15-30-12-${CX}.jsonl`);
        fs.writeFileSync(file, "live record\n");
        return archived.subarray(a, z);
      },
    };
    const result = await ensureCodexRollout(src, where, CX, cxMeta(CX));
    assert.deepEqual(result, { file, created: false, found: true });
    assert.equal(fs.readFileSync(file, "utf8"), "live record\n");
    assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)]);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("C12 ★노드에 두기(stageOnNode) — 다 보낸 뒤 commit, 다 뒀다는 답까지 기다리고, 실패하면 받던 조각을 치운다", async () => {
  const world = (o: { failAt?: string; states?: string[] } = {}) => {
    const log: string[] = [], got: Buffer[] = [], stages = new Set<unknown>(), states = [...(o.states ?? ["running", "done"])];
    const rpc = async (a: Record<string, unknown>): Promise<unknown> => {
      const what = a.data ? "data" : a.commit ? `commit ${a.total}` : a.status ? "status" : "abort";
      log.push(what); stages.add(a.stage);
      if (o.failAt && what.startsWith(o.failAt)) throw new Error("끊김");
      if (a.data) got.push(Buffer.from(String(a.data), "base64"));
      return a.status ? { ok: true, state: states.shift(), file: "/n/conv.jsonl", error: "디스크" } : { ok: true };
    };
    return { log, got, stages, rpc };
  };
  const data = Buffer.alloc(FORK_STAGE_CHUNK + 10, 0x61);
  const ok = world();
  const placed = await stageOnNode(ok.rpc, { convId: "c" }, bufSource(data));
  assert.equal(placed.file, "/n/conv.jsonl");
  assert.deepEqual(ok.log, ["data", "data", `commit ${data.length}`, "status", "status"], "🔴 commit 의 끝을 기다리지 않는다");
  assert.ok(Buffer.concat(ok.got).equals(data));
  await placed.abort();
  assert.equal(ok.log.at(-1), "abort");
  assert.equal(ok.stages.size, 1, "🔴 한 번의 두기가 표(stage)를 둘 쓴다");
  for (const bad of [world({ failAt: "data" }), world({ failAt: "commit" }), world({ states: ["error"] })]) {
    await assert.rejects(stageOnNode(bad.rpc, {}, bufSource(data)));
    assert.equal(bad.log.at(-1), "abort", "🔴 보내다 실패했는데 받던 조각을 남긴다");
  }
});
