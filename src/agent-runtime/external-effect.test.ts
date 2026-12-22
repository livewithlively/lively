import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { EventEmitter } from "node:events";
import http from "node:http";
import { Readable } from "node:stream";
import { makeSsrfFetch } from "../net/mcp-ssrf-fetch.js";
import { jobSessionId } from "../agent-jobs/plan.js";
import { itemsPool } from "../db/client.js";
import { runHttpProxyTool } from "../mcp/dynamic-tools.js";
import type { OrgTool } from "../org/store/tools.js";
import { runRefOf } from "../org/store/tokens.js";
import { externalWrite } from "./external-effect.js";
import { currentWorkspaceId } from "./ports.js";

const run = { ws: currentWorkspaceId(), run: "r7" };
const session = jobSessionId(42, "0abcdef1");
const execution = { session, attempt: session };

test("기존 실행·사람·일반 호출은 같은 인수로 반복해도 그대로 보낸다", async () => {
  let sends = 0;
  for (const call of [undefined, { extra: {} }, { run, extra: { requestId: 1 } }]) {
    const invoke = () => externalWrite(call, "post", { text: "same" }, async () => ++sends, () => false);
    const count = sends;
    assert.equal(await invoke(), count + 1);
    assert.equal(await invoke(), count + 2);
  }
  await assert.rejects(externalWrite({run, extra:{}}, "post", {}, async () => { throw Error("기존 예외"); }, Boolean), /기존 예외/);
});

test("실행 토큰에서 시도 정보가 깨졌을 때 일반 토큰으로 바꾸지 않는다", () => {
  assert.deepEqual(runRefOf(run), run);
  for (const attempt of [session, randomUUID()]) {
    const issued = { ...run, execution: { session, attempt } };
    assert.deepEqual(runRefOf(issued), issued);
  }
  for (const invalid of [null, {}, {session, attempt: "job-43-abcabcab"}, {session:"box-1", attempt:session}]) {
    assert.equal(runRefOf({...run, execution: invalid}), null);
  }
  assert.equal(runRefOf({...run, grant: "one", execution}), null);
});

test("호출 번호가 없거나 확인해 줄 실행기가 없으면 외부로 나가지 않는다", async () => {
  let sends = 0;
  for (const extra of [{}, {requestId: 1}, {requestId: "spurious"}, {requestId: {}}]) {
    await assert.rejects(externalWrite({run: {...run, execution}, extra}, "post", {}, async () => ++sends, Boolean), /동작 번호/);
  }
  assert.equal(sends, 0);
});

test("HTTP 쓰기는 이동 토큰을 검사하고 일반 호출과 읽기는 기존 전송 검사를 거친다", async (t) => {
  t.mock.method(itemsPool, "query", async (sql: string) => {
    assert.match(sql, /FROM org_(runtime_config|profile)/);
    return {rows: []};
  });
  // 전송 직전 HTTPS 검사에서 끝나는 주소라 네트워크 연결이 일어나지 않는다.
  const tool = {name: "test_post", url: "http://api.invalid/x", method: "POST", level: "L2"} as OrgTool;
  const call = {run: {...run, execution}, extra: {requestId: 1}};
  await assert.rejects(runHttpProxyTool(tool, {}, null, call), /동작 번호/);
  await assert.rejects(runHttpProxyTool({...tool, level: "L0"}, {}, null, call), /https 전용/);
  await assert.rejects(runHttpProxyTool(tool, {}, null, {...call, run}), /https 전용/);
});

test("외부 MCP 쓰기는 연결 후 쿠키나 인증 갱신으로도 두 번 전송하지 않는다", async (t) => {
  let sent = 0, connected = false;
  t.mock.method(http, "request", (_opts: unknown, receive: (res: unknown) => void) => {
    sent++;
    return Object.assign(new EventEmitter(), { end() {
      receive(Object.assign(Readable.from([]), {statusCode: 403, headers: {"set-cookie": ["session=example"]}}));
    }});
  });
  const post = makeSsrfFetch({allowedInternalHosts: ["127.0.0.1"], singlePost: () => connected});
  const invoke = async () => (await post("http://127.0.0.1/", {method: "POST"})).text();
  await invoke();
  assert.equal(sent, 2, "연결할 때는 기존 쿠키 재시도를 보존한다");
  connected = true;
  await invoke();
  assert.equal(sent, 3);
  await assert.rejects(invoke(), /재전송/);
  assert.equal(sent, 3);
});
