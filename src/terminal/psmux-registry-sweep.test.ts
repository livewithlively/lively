// psmux 가 남긴 등록 파일 걷기 (#6728) — 지우는 것은 «라이블리 id 꼴 · 짝 .port 없음 · 한 시간 넘음» 셋이 다 참일 때뿐이다.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PSMUX_LEFTOVER_MIN_AGE_MS, sweepPsmuxRegistry } from "./psmux-registry-sweep.js";

const NOW = Date.UTC(2026, 11, 22);
const OLD = PSMUX_LEFTOVER_MIN_AGE_MS + 1_000;
async function world(files: Record<string, number>): Promise<{ removed: number; left: string[] }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "psmux-sweep-"));
  try {
    for (const [name, age] of Object.entries(files)) {
      fs.writeFileSync(path.join(dir, name), "1:2");
      fs.utimesSync(path.join(dir, name), (NOW - age) / 1000, (NOW - age) / 1000);
    }
    const removed = await sweepPsmuxRegistry({ dir, now: NOW });
    return { removed, left: fs.readdirSync(dir).sort() };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test("★ 끝난 세션이 남긴 .pid·.sid 를 걷는다", async () => {
  assert.deepEqual(await world({ "box-a-0011ffee.pid": OLD, "box-a-0011ffee.sid": OLD }), { removed: 2, left: [] });
});
test("★★ 짝 .port 가 있으면(살아 있는 세션) 아무리 오래돼도 안 건드린다", async () => {
  const files = { "box-a-0011ffee.pid": OLD * 100, "box-a-0011ffee.sid": OLD * 100, "box-a-0011ffee.port": OLD * 100, "box-a-0011ffee.key": OLD * 100 };
  assert.deepEqual(await world(files), { removed: 0, left: Object.keys(files).sort() });
});
test("갓 생긴 파일은 .port 가 아직 없어도 남긴다 — 뜨는 중인 세션일 수 있다", async () => {
  assert.equal((await world({ "box-a-0011ffee.pid": 5_000 })).removed, 0);
});
test("★ 라이블리 id 꼴이 아니면(사람의 세션 · 이름공간 · psmux 자신의 파일) 안 건드린다", async () => {
  const files = { "work.pid": OLD, "work.sid": OLD, "ns__box-a-0011ffee.pid": OLD, "__warm__.pid": OLD, "next_session_id": OLD, "autorename.log": OLD };
  assert.deepEqual(await world(files), { removed: 0, left: Object.keys(files).sort() });
});
test("폴더가 없으면 조용히 0", async () => {
  assert.equal(await sweepPsmuxRegistry({ dir: path.join(os.tmpdir(), "psmux-none", "x") }), 0);
});
