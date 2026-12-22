import test from "node:test";
import assert from "node:assert/strict";
import { PNG } from "pngjs";
import { agentAvatar } from "./agent-avatar.js";

test("에이전트가 바뀌면 다른 사진, 같은 식별자는 같은 PNG를 받는다", () => {
  const pics = ["liv", "raon", "sales", "ops", "research"].map(agentAvatar);
  assert.equal(new Set(pics).size, pics.length);
  assert.equal(pics[1], agentAvatar("raon"));
  for (const url of pics) {
    assert.match(url, /^data:image\/png;base64,/);
    const img = PNG.sync.read(Buffer.from(url.split(",")[1]!, "base64"));
    assert.equal(img.width, 128);
    assert.equal(img.height, 128);
    assert.ok(url.length < 10000);
  }
});
