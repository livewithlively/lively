// 노드가 session id로 확인한 실제 하네스 메타만 사용해 로컬 대화 파일을 읽는 계약 (#3870).
import fsp from "node:fs/promises";
import { memberHomes } from "./member-ai.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readLocalSessionTranscriptChunk, storedTranscriptSession } from "./local-chat-transcript.js";

const uuid = "4e2e9a14-34aa-45ca-b061-c8a97465ff0e";

test("종료된 PC 세션은 저장 메타와 대화 id로 프로세스 없이 읽는다", async () => {
  const session = storedTranscriptSession({ harness: "codex", dir: "C:\\Users\\USER\\workspace", owner: "wonjoon-jang" });
  let calls = 0;
  const result = await readLocalSessionTranscriptChunk(session, uuid, 0, 0, {
    readCodex: async (thread, offset, len) => {
      calls++;
      assert.deepEqual([thread, offset, len], [uuid, 0, 0]);
      return { found: true, size: 1234, offset: 0, data: "", eof: false };
    },
  });
  assert.equal(result.size, 1234);
  assert.equal(calls, 1);
});

test("저장 메타 없음·상대 경로·모르는 하네스·소유자 없음은 읽지 않는다", () => {
  for (const raw of [undefined, null, {}, { harness: "codex", dir: "relative", owner: "owner" },
    { harness: "unknown", dir: "/work", owner: "owner" }, { harness: "codex", dir: "/work", owner: "" }]) {
    assert.equal(storedTranscriptSession(raw), null);
  }
});

test("Claude 세션 메타로 찾은 파일을 크기 조회와 제한 청크로 읽는다", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "node-claude-transcript-"));
  const file = path.join(tmp, `${uuid}.jsonl`);
  const raw = Buffer.from(`${JSON.stringify({ type: "user", message: { role: "user", content: "Set model to fable" } })}\n`);
  await fs.writeFile(file, raw);
  let locateCalls = 0;
  const session = { harness: "claude", dir: "/Users/lively/workspace/project/4135", owner: "wonjoon-jang" };
  const deps = {
    locate: async (_io: unknown, ctx: { cwd: string; convId: string; owner: string }) => {
      locateCalls++;
      assert.deepEqual(ctx, { cwd: session.dir, convId: uuid, owner: session.owner });
      return { file, size: raw.length, via: "convention" as const };
    },
  };
  try {
    const stat = await readLocalSessionTranscriptChunk(session, uuid, 0, 0, deps);
    assert.deepEqual(stat, { found: true, size: raw.length, offset: 0, data: "", eof: false });
    const part = await readLocalSessionTranscriptChunk(session, uuid, 4, 11, deps);
    assert.equal(Buffer.from(part.data, "base64").toString(), raw.subarray(4, 15).toString());
    assert.equal(part.offset, 4);
    assert.equal(part.eof, false);
    assert.equal(locateCalls, 2);
  } finally { await fs.rm(tmp, { recursive: true, force: true }); }
});

test("세션 없음·잘못된 Claude UUID는 파일 위치를 묻기 전에 거부한다", async () => {
  let locateCalls = 0;
  const deps = { locate: async () => { locateCalls++; return null; } };
  const missing = await readLocalSessionTranscriptChunk(null, uuid, 0, 0, deps);
  const invalid = await readLocalSessionTranscriptChunk({ harness: "claude", dir: "/w", owner: "wonjoon-jang" }, "../../etc/passwd", 0, 10, deps);
  assert.equal(missing.found, false);
  assert.equal(invalid.found, false);
  assert.equal(locateCalls, 0);
});

test("Codex 세션은 기존 rollout 제한 읽기에 그대로 위임한다", async () => {
  let called = 0;
  const got = await readLocalSessionTranscriptChunk(
    { harness: "codex", dir: "/w", owner: "wonjoon-jang" },
    "01a0a3f3-8e21-7b41-a203-8b58dfbca1c5", 7, 19,
    { readCodex: async (threadId, offset, len) => {
      called++;
      assert.deepEqual([threadId, offset, len], ["01a0a3f3-8e21-7b41-a203-8b58dfbca1c5", 7, 19]);
      return { found: true, size: 20, offset: 7, data: "", eof: false };
    } },
  );
  assert.equal(called, 1);
  assert.equal(got.found, true);
});

test("★여러 사람이 쓰는 컴퓨터 — 그 세션 주인의 Codex 폴더에서도 찾는다(#6520)", async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "codex-homes-")), keep = { p: process.env.LIVELY_PROFILES_ROOT, c: process.env.CODEX_HOME };
  process.env.LIVELY_PROFILES_ROOT = path.join(root, "profiles"); process.env.CODEX_HOME = path.join(root, "computer-owner");
  try {
    const id = "01a0a3f3-8e21-7b41-a203-8b58dfbca1c6", dir = path.join(memberHomes("member-a").codexHome, "sessions", "2026", "12", "24");
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, `rollout-2026-12-24T01-00-00-${id}.jsonl`), "{}\n");
    const ask = (owner: string) => readLocalSessionTranscriptChunk({ harness: "codex", dir: "/w", owner }, id, 0, 0);
    assert.equal((await ask("member-a")).found, true);
    assert.equal((await ask("member-b")).found, false, "남의 폴더는 보지 않는다");
  } finally {
    for (const [k, v] of [["LIVELY_PROFILES_ROOT", keep.p], ["CODEX_HOME", keep.c]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    await fsp.rm(root, { recursive: true, force: true });
  }
});
