// codex 대화 파일을 **그 컴퓨터에서** 찾아 범위만 읽는다 — 노드의 대화 읽기 · 빌린 로그인 정리가 쓴다.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readLocalRolloutChunk } from "./codex-rollout-file.js";

test("운영체제 경로 API로 Codex rollout을 찾아 범위만 읽는다 · 대화 id 로 홈 밖 파일을 고를 수 없다", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "lively-codex-rollout-"));
  try {
    const dated = path.join(home, "sessions", "2026", "09", "15");
    mkdirSync(dated, { recursive: true });
    writeFileSync(path.join(dated, "rollout-2026-09-15T00-00-00-thread-other.jsonl"), "다른 대화\n");
    const id = "01a0a3f3-8e21-7b41-a203-8b58dfbca1c5";
    writeFileSync(path.join(dated, `rollout-2026-09-15T00-00-01-${id}.jsonl`), "가나다라마바사\n");

    const stat = await readLocalRolloutChunk(id, 0, 0, home);
    assert.deepEqual({ found: stat.found, size: stat.size, data: stat.data }, { found: true, size: 22, data: "" });
    const part = await readLocalRolloutChunk(id, 3, 6, home);
    assert.equal(Buffer.from(part.data, "base64").toString("utf8"), "나다");
    assert.equal(part.offset, 3);
    assert.equal(part.eof, false);
    assert.equal((await readLocalRolloutChunk("../탈출", 0, 10, home)).found, false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
