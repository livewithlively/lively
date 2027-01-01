import assert from "node:assert/strict";
import test from "node:test";
import { saveDocument } from "../src/shell/save-file.mjs";

test("안드로이드 저장은 빈 파일과 여러 조각의 바이트를 보존하고 취소·실패를 구분한다", async (t) => {
  const previous = globalThis.FileReader;
  t.after(() => { if (previous) globalThis.FileReader = previous; else delete globalThis.FileReader; });
  globalThis.FileReader = class {
    async readAsDataURL(blob) {
      this.result = "data:;base64," + Buffer.from(await blob.arrayBuffer()).toString("base64");
      this.onload();
    }
  };
  for (const n of [0, 1, 393216, 1000003]) {
    const bytes = Buffer.alloc(n).map((_, i) => i % 251);
    const file = new File([bytes], "보고서.pdf", { type: "application/pdf" });
    const writes = [];
    const plugin = {
      async choose(info) {
        assert.deepEqual(info, { name: file.name, type: file.type });
        return { id: "picked" };
      },
      async write(part) { writes.push(part); },
    };
    assert.equal(await saveDocument(plugin, file), true);
    assert.ok(writes.every((x, i) => x.id === "picked" && x.last === (i === writes.length - 1) && x.data.length <= 524288));
    assert.deepEqual(Buffer.concat(writes.map((x) => Buffer.from(x.data, "base64"))), bytes);
    assert.equal(await saveDocument({ choose: async () => ({ cancelled: true }) }, file), false);
    let closed;
    await assert.rejects(saveDocument({ ...plugin, write: async () => { throw new Error("쓰기 실패"); },
      cancel: async ({ id }) => { closed = id; } }, file), /쓰기 실패/);
    assert.equal(closed, "picked");
  }
});
