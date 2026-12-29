// 실제 두 프록시를 같은 임시 홈에서 띄운다. 호출 횟수와 어떤 자격이 도착했는지만 확인한다.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PassThrough } from "node:stream";
import { once } from "node:events";
import { createServer } from "node:http";
import { sandboxEnv } from "../testlib/os-sandbox.mjs";

const home = mkdtempSync(join(tmpdir(), "lively-session-mcp-"));
const root = join(home, ".lively");
const sid = "box-member-12345678";
const sessions = join(root, "session-tokens");
const scope = { sessionId: sid, runId: "session:" + sid, revision: "one", requiredEvents: [], requiredHooks: [] };
const credential = { mcp: "session-one", assetScope: scope };
const calls = [];
let offline = false;
const server = createServer(async (req, res) => {
  let data = "";
  for await (const chunk of req) data += chunk;
  const { id, method } = data ? JSON.parse(data) : {};
  calls.push({ path: req.url, auth: req.headers.authorization, method });
  const result = method === "tools/list" ? { tools: [{ name:"allowed" }] } : { content: [{ type:"text", text:"ok" }] };
  res.writeHead(offline ? 503 : 200, { "content-type":"application/json" });
  res.end(JSON.stringify({ jsonrpc:"2.0", id, result }));
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const gw = "http://127.0.0.1:" + server.address().port;
mkdirSync(sessions, { recursive:true });
writeFileSync(join(root, "token"), "shared");
writeFileSync(join(root, "gateway-url"), gw);
for (const key of Object.keys(process.env)) if (key.startsWith("LIVELY_") || /^(CODEX|CLAUDE)_/.test(key)) delete process.env[key];
Object.assign(process.env, { ...sandboxEnv({ home, tmp: home }), LIVELY_HOST_EFFECTS_TEST_MODE:"sandbox", LIVELY_HOME:home, LIVELY_GATEWAY_URL:gw, LIVELY_SCOPE_WATCH_MS:"0", LIVELY_MCP_WATCH_MS:"60000" });

const { serveMcpGateway } = await import("./lively-mcp-gateway.mjs");
const { serveMcpLocal, registerTool, makeCtx } = await import("./lively-mcp-local.mjs");
registerTool({ name:"local", description:"test", inputSchema:{ type:"object" },
  handler: async (_args,ctx) => { await ctx.api("/test-session"); return "ok"; } });
function serve(start) {
  const input = new PassThrough(), output = new PassThrough();
  const done = start({ input,output });
  let id = 0;
  after(async () => { input.end(); await done; });
  return async (method, params) => {
    const reply = once(output, "data");
    input.write(JSON.stringify({jsonrpc:"2.0",id:++id,method,params}) + "\n");
    const [data] = await reply;
    const msg = JSON.parse(data.toString());
    assert.equal(msg.id,id);
    return msg.result;
  };
}
const remote = serve(serveMcpGateway), local = serve(serveMcpLocal);
after(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  rmSync(home, { recursive:true, force:true });
});
function issue(data = credential, id = sid, dir = root) {
  const file = join(dir,"session-tokens",id+".json");
  if (data === null) rmSync(file, {force:true});
  else writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data));
}
function setup(data = credential) {
  Object.assign(process.env, { LIVELY_SESSION_ID:sid, LIVELY_SESSION_ASSET_FILE:"1", LIVELY_MCP_TOKEN:"wrong-env" });
  delete process.env.LIVELY_ASSET_SCOPE;
  calls.length = 0;
  offline = false;
  issue(data);
}
async function allowed(expected) {
  assert.deepEqual((await remote("tools/list")).tools.map(t => t.name),["allowed"]);
  assert.ok((await local("tools/list")).tools.some(t => t.name === "local"));
  assert.ok(!(await remote("tools/call", {name:"allowed"})).isError);
  assert.ok(!(await local("tools/call", {name:"local"})).isError);
  assert.deepEqual(calls.map(c => c.path),["/mcp","/mcp","/test-session"]);
  assert.ok(calls.every(c => c.auth === "Bearer " + expected));
  calls.length = 0;
}
async function blocked() {
  const gatewayList = await remote("tools/list"), localList = await local("tools/list");
  const gatewayCall = await remote("tools/call",{name:"allowed"});
  const localCall = await local("tools/call",{name:"local"});
  assert.equal(calls.length,0);
  assert.deepEqual(gatewayList.tools,[]);
  assert.deepEqual(localList.tools,[]);
  assert.equal(gatewayCall.isError,true);
  assert.equal(localCall.isError,true);
  await assert.rejects(makeCtx(home).api("/forbidden"));
  assert.equal(calls.length,0);
}

test("이전 대화는 공용 로그인과 나중에 발급된 전용 자격을 순서대로 쓴다", async () => {
  setup(null);
  delete process.env.LIVELY_SESSION_ASSET_FILE;
  delete process.env.LIVELY_MCP_TOKEN;
  await allowed("shared");
  issue({ mcp:"backfill" });
  await allowed("backfill");
});
test("격리 대화는 자격과 범위를 한 파일에서 받고 현재 판만 반영한다", async () => {
  setup();
  await allowed("session-one");
  issue({ ...credential,mcp:"session-two" });
  await allowed("session-two");
  issue(null);
  await blocked();
  issue();
  await allowed("session-one");
});
for (const [description,data] of [
  ["파일이 없음",null], ["손상됨","{"], ["파일이 비어 있음",""], ["일반 대화 파일",{mcp:"legacy"}],
  ["도구 자격이 없음",{assetScope:scope,hook:"hook-only"}], ["도구 자격이 잘못됨",{...credential,mcp:12}],
  ["도구 자격이 공백",{...credential,mcp:" "}], ["다른 대화",{...credential,assetScope:{...scope,sessionId:"other"}}],
  ["실행 번호 누락",{...credential,assetScope:{...scope,runId:""}}],
  ["판 누락",{...credential,assetScope:{...scope,revision:undefined}}],
  ["필수 목록 손상",{...credential,assetScope:{...scope,requiredHooks:["one"]}}],
  ["필수 이벤트 오류",{...credential,assetScope:{...scope,requiredByEvent:{ SessionStart:["one"] }}}],
  ["종류 배열 손상",{...credential,assetScope:{...scope,fileKinds:["other"]}}],
  ["선택 훅 목록 손상",{...credential,assetScope:{...scope,activeHookIds:false}}],
]) {
  test("격리 자격 거절 · "+description,async () => {
    setup(data);
    process.env.LIVELY_ASSET_SCOPE = JSON.stringify(scope);
    await blocked();
  });
}
test("대화 번호가 없거나 64자를 넘으면 거절한다",async () => {
  setup();
  for (const size of [0,64,65]) {
    const id = "s".repeat(size);
    process.env.LIVELY_SESSION_ID = id;
    issue({...credential,assetScope:{...scope,sessionId:id}}, id);
    if (size === 64) await allowed("session-one");
    else await blocked();
  }
});
test("네이티브 대화는 실행 환경에 지정된 자격과 범위를 함께 사용한다",async () => {
  setup({mcp:"stale"});
  delete process.env.LIVELY_SESSION_ASSET_FILE;
  process.env.LIVELY_ASSET_SCOPE=JSON.stringify(scope);
  process.env.LIVELY_MCP_TOKEN="native";
  await allowed("native");
  delete process.env.LIVELY_MCP_TOKEN;
  await blocked();
  process.env.LIVELY_MCP_TOKEN="native";
  process.env.LIVELY_ASSET_SCOPE="{";
  await blocked();
});
test("통신 중단·복구 모두 공용 도구 목록과 혼합하지 않는다",async () => {
  setup();
  const file=join(root,"mcp-tools-cache.json");
  const original=JSON.stringify({ gateway:gw,tools:[{name:"other-tool"}] });
  writeFileSync(file,original);
  offline=true;
  assert.deepEqual((await remote("tools/list")).tools,[]);
  assert.equal(calls.length,1);
  offline=false;
  calls.length=0;
  await allowed("session-one");
  assert.equal(readFileSync(file,"utf8"),original);
});
test("여러 웍스가 연결돼 있어도 선택한 웍스의 자격과 범위만 읽는다",async () => {
  setup();
  const { linkDir,saveWorkspaceLinks } = await import("../hooks/record-scope.mjs");
  const id="b".repeat(24), linked=linkDir(root,id);
  mkdirSync(join(linked,"session-tokens"),{recursive:true});
  writeFileSync(join(linked,"token"),"other-user");
  writeFileSync(join(linked,"gateway-url"),gw);
  saveWorkspaceLinks(root,"sample",[{id:"a".repeat(24),original:true,active:true,gateway:gw},{id,active:true,gateway:gw}]);
  process.env.LIVELY_LINK_KEY=id;
  issue({...credential,mcp:"right-workspace"},sid,linked);
  await allowed("right-workspace");
  issue(null,sid,linked);
  await blocked();
});
