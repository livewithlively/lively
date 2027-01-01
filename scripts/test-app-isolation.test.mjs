import assert from "node:assert/strict";
import test from "node:test";
import net from "node:net";

test("앱 합성 시험은 외부 주소와 운영 계정 연결을 막고 로컬 입구만 사용한다", async () => {
  const calls = [];
  const original = net.Socket.prototype.connect;
  const request = globalThis.fetch;
  try {
    process.env.AWS_PROFILE = "synthetic-only";
    globalThis.fetch = async () => { calls.push("http"); return new Response(); };
    net.Socket.prototype.connect = function () { calls.push("tcp"); return this; };
    await import("./test-app-isolation.mjs");
    assert.equal(Object.hasOwn(process.env,"AWS_PROFILE"),false);
    assert.equal(process.env.AWS_EC2_METADATA_DISABLED,"true");
    await assert.rejects(fetch("https://external.invalid"),/외부/);
    assert.throws(() => new net.Socket().connect({port:443,host:"external.invalid"}),/외부/);
    assert.throws(() => new net.Socket().connect(443,"external.invalid"),/외부/);
    assert.deepEqual(calls,[]);
    await fetch("http://127.0.0.1:12345/test");
    new net.Socket().connect({path:"/tmp/example.sock"});
    new net.Socket().connect(4567,"localhost");
    assert.deepEqual(calls,["http","tcp","tcp"]);
  } finally {
    net.Socket.prototype.connect = original;
    globalThis.fetch = request;
  }
});
