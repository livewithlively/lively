import { strict as assert } from "node:assert";
import test from "node:test";
import { type Writable } from "node:stream";
import { readAppFileContent } from "./app-project-file-content.js";

for (const size of [0, 8 * 1024 * 1024, 8 * 1024 * 1024 + 1, 10 * 1024 * 1024 + 1]) {
  test(`app document stream returns all ${size} bytes`, async () => {
    const expected = "a".repeat(size);
    const calls: string[] = [];
    const content = await readAppFileContent({ readTo: async (abs, dest) => {
      calls.push(abs);
      for (let at = 0; at < expected.length; at += 65536) dest.write(Buffer.from(expected.slice(at, at + 65536)));
      dest.end();
    } }, "/project/deck.html");
    assert.deepEqual(calls, ["/project/deck.html"]);
    assert.equal(content, expected);
  });
}

test("UTF8 characters survive byte boundaries", async () => {
  const expected = "a".repeat(65535) + "한글🙂끝";
  const bytes = Buffer.from(expected);
  const content = await readAppFileContent({ readTo: async (_abs, dest) => {
    for (let at = 0; at < bytes.length; at += 65536) dest.write(bytes.subarray(at, at + 65536));
    dest.end();
  } }, "/project/한국어.html");
  assert.equal(content, expected);
});

test("a source read error rejects and closes the destination", async () => {
  const failure = new Error("source disappeared");
  let dest: Writable | undefined;
  await assert.rejects(readAppFileContent({ readTo: async (_abs, output) => {
    dest = output;
    output.write("partial");
    throw failure;
  } }, "/project/missing.html"), failure);
  assert.equal(dest?.destroyed, true);
});
