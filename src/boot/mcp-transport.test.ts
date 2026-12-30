// /mcp 가 접속할 때 돌려주는 서버 안내문(#6705). 진짜 전송 계층에 HTTP 로 initialize 를 보내 AI가 받는 글을 그대로 본다. DB 는 쓰지 않는다(못 읽으면 기본 도구로 선다).
import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import express from "express";
import { JOB_SHELL_HEADER } from "../agent-jobs/plan.js";
import { MEMORY_NOTE } from "../org/delivery/computer-note.js";

delete process.env.ITEMS_DATABASE_URL;   // 없으면 접속을 시도하지 않는다(#2457)
const { registerMcpTransport } = await import("./mcp-transport.js");

test("셸이 있는 작업에만, 그 도구를 쓸 수 있을 때만 메모리를 늘리는 법을 싣는다", async (t) => {
  let ceiling: string[] | undefined;
  const app = express().use(express.json());
  registerMcpTransport(app, (req, _res, next) => { Object.assign(req, { auth: { token: "t", clientId: "t", scopes: [], extra: { userId: "kim", email: "", scopes: ["memory"], projects: ["*"], toolCeiling: ceiling } } }); next(); });
  const server = app.listen(0, "127.0.0.1"); await new Promise((r) => server.once("listening", r)); t.after(() => server.close());
  const opened = async (headers: Record<string, string>) => {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }) });
    const text = await res.text(), { result } = JSON.parse(text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))!.slice(5));
    assert.ok(result?.serverInfo, text.slice(0, 300)); return result.instructions as string | undefined;
  };
  const shell = { [JOB_SHELL_HEADER]: "1" };
  assert.equal(await opened(shell), MEMORY_NOTE);
  assert.equal(await opened({}), undefined, "표시가 없는 접속(사람의 세션 · 밖의 AI)");
  ceiling = ["knowledge_search"]; assert.equal(await opened(shell), undefined, "그 도구를 쓸 수 없는 작업");
  ceiling = ["knowledge_search", "session_resources"]; assert.equal(await opened(shell), MEMORY_NOTE);
});

test("연결을 열 때 하네스·셸이 정한 설명을 다른 실행 환경과 공유하지 않는다", async t => {
  const flag = process.env.LIVELY_MCP_SESSIONED;
  process.env.LIVELY_MCP_SESSIONED = "1";
  t.after(() => {
    if (flag === undefined) delete process.env.LIVELY_MCP_SESSIONED;
    else process.env.LIVELY_MCP_SESSIONED = flag;
  });
  const app = express().use(express.json());
  registerMcpTransport(app, (req, _res, next) => {
    Object.assign(req, {auth:{token:"t",clientId:"t",scopes:[],extra:{userId:"kim",scopes:["memory"],projects:["*"]}}});
    next();
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise(r => server.once("listening", r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  const headers = { "content-type":"application/json", accept:"application/json, text/event-stream",
    [JOB_SHELL_HEADER]:"1", "x-lively-harness":"claude" };
  const init = await fetch(url, {method:"POST",headers,body:JSON.stringify({
    jsonrpc:"2.0", id:1, method:"initialize", params:{protocolVersion:"2025-06-18",capabilities:{},clientInfo:{name:"t",version:"1"}},
  })});
  await init.text();
  const id = init.headers.get("mcp-session-id");
  assert.ok(id);
  const session = {...headers, "mcp-session-id":id};
  const ping = async (extra: Record<string,string>) => {
    const res = await fetch(url, {method:"POST",headers:{...session,...extra},
      body:JSON.stringify({jsonrpc:"2.0",id:2,method:"ping"})});
    await res.text();
    return res.status;
  };
  try {
    assert.deepEqual(await Promise.all([ping({"x-lively-harness":"codex"}), ping({[JOB_SHELL_HEADER]:"0"})]), [404,404]);
    assert.equal(await ping({"x-lively-harness":"claude-code"}), 200);
  } finally {
    const close = await fetch(url, {method:"DELETE",headers:session});
    await close.body?.cancel();
  }
});
