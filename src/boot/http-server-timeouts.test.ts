import { strict as assert } from "node:assert";
import test from "node:test";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { applyServerTimeouts, keepAliveMsFromEnv, DEFAULT_KEEPALIVE_MS } from "./http-server-timeouts.js";

const ALB_DEFAULT_IDLE_MS = 60_000;

test("기본 keep-alive 는 ALB 기본 idle timeout 보다 길다", () => {
  const server = createServer();
  applyServerTimeouts(server);
  assert.ok(server.keepAliveTimeout > ALB_DEFAULT_IDLE_MS, `keepAliveTimeout=${server.keepAliveTimeout}`);
  assert.equal(server.requestTimeout, 60 * 60 * 1000);
});

test("LIVELY_HTTP_KEEPALIVE_MS 로 늘릴 수 있고, 잘못된 값이면 기본값을 쓴다", () => {
  assert.equal(keepAliveMsFromEnv({ LIVELY_HTTP_KEEPALIVE_MS: "620000" }), 620_000);
  for (const bad of [undefined, "", "0", "-5", "abc"]) {
    assert.equal(keepAliveMsFromEnv({ LIVELY_HTTP_KEEPALIVE_MS: bad }), DEFAULT_KEEPALIVE_MS, String(bad));
  }
});

test("게이트웨이 서버가 listen 직후 이 설정을 건다", () => {
  const src = readFileSync(new URL("../../src/index.ts", import.meta.url), "utf8");
  assert.match(src, /^applyServerTimeouts\(server\);$/m);
});
